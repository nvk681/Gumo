const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')
const sanitize = require('sanitize-filename')
const { loadConfig, applyParams, checkConfig } = require('./libs/config.js')
const { mimeType, parseHtml } = require('./libs/html.js')
const { declaredLanguage } = require('./libs/language.js')
const { purge } = require('./libs/purge.js')
const { toSafeHtml } = require('./libs/safeHtml.js')
const { cleanMessage, removeInvisible } = require('./libs/text.js')
const createElasticStore = require('./libs/elasticHandler.js')
const createGraphStore = require('./libs/graphHandler.js')

// Page ids are the MD5 of the URL. It is only an identifier, not used for security.
function md5 (text) {
  return createHash('md5').update(text).digest('hex')
}

const NOT_HTML = { title: '', text: '' }

// Pages that are read but not stored yet may use this much memory. Then the crawl waits for the databases.
const MAX_WAITING_BYTES = 64 * 1024 * 1024
const MAX_WAITING_WRITES = 2000

// Files that elastic.attachments can read
const ATTACHMENT_TYPES = [
  'application/pdf', 'application/rtf', 'text/rtf', 'application/epub+zip',
  'application/msword', 'application/vnd.ms-excel', 'application/vnd.ms-powerpoint',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  'application/vnd.oasis.opendocument.text', 'application/vnd.oasis.opendocument.spreadsheet',
  'application/vnd.oasis.opendocument.presentation'
]

// Turns a crawled page into the record that is saved in both stores.
function readPage (page, security) {
  // null means a file that is not HTML. A custom crawler may not provide page.html at all.
  const html = page.html === null ? NOT_HTML : page.html || parseHtml(page.content, security)
  const headers = page.response?.headers ?? {}
  const contentType = mimeType(headers['content-type'])
  const language = declaredLanguage(html.language, headers['content-language'])
  return {
    title: html.title,
    link: page.url,
    parent: page.referer,
    dump: html.text,
    meta: [{ description: html.description, keywords: html.keywords }],
    hash: md5(page.url),
    ...(contentType && { contentType }),
    ...(language && { language }),
    ...(page.encoding && { charset: page.encoding.charset, charsetSource: page.encoding.charsetSource }),
    ...(html.hasHiddenText !== undefined && { hasHiddenText: html.hasHiddenText })
  }
}

/*
 * The id makes the name unique, because many pages can share a title or have none.
 * Long titles are cut, because most systems allow 255 bytes and one character can take 4.
 */
function fileName ({ title, hash }, type) {
  let start = [...sanitize(removeInvisible(title))].slice(0, 50).join('').trim()
  // Windows treats names such as "aux.txt" as a device, also with a space or a small number in them.
  if (/^(con|prn|aux|nul|com[\d\u00B9\u00B2\u00B3]|lpt[\d\u00B9\u00B2\u00B3])\s*\./i.test(start)) start = ''
  return `${start ? `${start}-` : ''}${hash}.${type}`
}

async function writeFile (type, record, content) {
  const folder = path.join('output', type)
  await fs.promises.mkdir(folder, { recursive: true })
  await fs.promises.writeFile(path.join(folder, fileName(record, type)), content)
}

function gumo () {
  this._config = loadConfig()
  this._isConfigured = false
}

gumo.prototype.configure = function (params) {
  applyParams(this._config, params)
  this._isConfigured = true
}

/*
 * Crawls the site. Resolves when everything is written, with a summary:
 *   { pages, blockedByRobots, stored: { elasticsearch, neo4j }, errors: [{ stage, url, message }] }
 * and, when elastic.purge is on, purge: { checked, gone: [urls], removed: { elasticsearch, neo4j } }.
 * Problems during the crawl end up in errors. They do not reject the promise.
 */
gumo.prototype.insert = function () {
  if (!this._isConfigured) {
    throw new Error('Gumo is not configured to execute the insert command.')
  }
  // A copy, so calling configure() during a crawl does not change it halfway.
  const config = structuredClone(this._config)
  checkConfig(config)
  return run(config)
}

async function run (config) {
  if (config.elasticOptions.semantic) {
    console.error('gumo: elastic.semantic may need a paid Elastic license, and every page is sent to a model that can cost money')
  }
  const summary = { pages: 0, blockedByRobots: 0, stored: { elasticsearch: 0, neo4j: 0 }, errors: [] }

  function report (stage, url, error) {
    // fetch() hides the real reason, such as ECONNREFUSED, in error.cause
    const message = cleanMessage(String(error.cause?.message || error.cause?.code || error.message || error))
    summary.errors.push({ stage, url, message })
    console.error(`gumo: ${stage} error${url ? ` for ${url}` : ''}: ${message}`)
  }

  const stores = [createElasticStore(config), createGraphStore(config)]
  try {
    const connected = await connect(stores, report)
    const savesFiles = config.saveOutputAsHtml === 'Yes' || config.saveOutputAsJson === 'Yes'
    if (connected.length > 0 || savesFiles) {
      await crawl(config, connected, summary, report)
    }
  } finally {
    await Promise.allSettled(stores.map((store) => store.close()))
  }
  return summary
}

// Returns the stores that can be reached. The others are reported once and left out.
async function connect (stores, report) {
  const results = await Promise.all(stores.map(async (store) => {
    try {
      await store.connect()
    } catch (error) {
      report(store.name, null, error)
      return null
    }
    // Setup can fail while writing still works, for example without permission to create an index.
    try {
      await store.prepare()
    } catch (error) {
      report(store.name, null, error)
      if (error.isFatal) return null
    }
    return store
  }))
  return results.filter(Boolean)
}

async function crawl (config, stores, summary, report) {
  const Crawler = require(config.crawler)
  const startHost = new URL(config.url).hostname
  const hosts = new Set([startHost])
  const isOurHost = (url) => hosts.has(new URL(url).hostname)
  const writes = new Set()
  let waitingBytes = 0
  const shouldPause = () => waitingBytes > MAX_WAITING_BYTES || writes.size > MAX_WAITING_WRITES
  const seen = new Map() // URL -> HTTP status, for elastic.purge
  const { attachments, maxAttachmentBytes, purge: purgeMode } = config.elasticOptions

  function track (promise, stage, url, bytes = 0) {
    waitingBytes += bytes
    const write = promise.catch((error) => report(stage, url, error)).finally(() => {
      writes.delete(write)
      waitingBytes -= bytes
    })
    writes.add(write)
  }

  // Many sites redirect example.com to www.example.com or back. That is still the same site.
  function checkStartRedirect (url) {
    const { hostname } = new URL(url)
    if (hosts.has(hostname)) return
    if (hostname === `www.${startHost}` || startHost === `www.${hostname}`) {
      hosts.add(hostname)
    } else {
      report('crawl', config.url, new Error(`Redirects to another site. To crawl that one, start from ${url}`))
    }
  }

  function savePage (page) {
    seen.set(page.url, 200)
    if (page.referer === '') checkStartRedirect(page.url)
    if (!isOurHost(page.url)) return
    const record = readPage(page, config.security)
    summary.pages++
    if (page.encoding?.refused) {
      report('crawl', page.url, new Error(`Encoding ${page.encoding.refused} is not supported by browsers or Gumo, so the text may be unreadable`))
    }
    if (config.saveOutputAsHtml === 'Yes' && page.html !== null) {
      const isSafe = config.security.savedHtml === 'safe'
      const html = isSafe ? toSafeHtml({ ...record, url: page.url, content: page.content }) : page.url + page.content
      track(writeFile('html', record, html), 'file', page.url)
    }
    if (config.saveOutputAsJson === 'Yes') {
      track(writeFile('json', record, JSON.stringify(record)), 'file', page.url)
    }
    const file = page.response?.file
    if (file?.isTooLarge) {
      report('crawl', page.url, new Error(`File is larger than ${maxAttachmentBytes} bytes (elastic.maxAttachmentBytes), so it is stored without its text`))
    }
    const parentHash = record.parent ? md5(record.parent) : null
    const bytes = record.dump.length + (file?.body.length ?? 0)
    for (const store of stores) {
      const saved = store.save({ ...record, parentHash, ...(file && !file.isTooLarge && { file: file.body }) })
      track(saved.then(() => { summary.stored[store.name]++ }), store.name, page.url, bytes)
    }
  }

  await new Promise((resolve) => {
    new Crawler()
      .configure({
        ...config,
        shouldCrawlLinksFrom: isOurHost,
        shouldFollowLink: isOurHost,
        shouldPause,
        files: attachments ? { types: ATTACHMENT_TYPES, maxBytes: maxAttachmentBytes } : null
      })
      .crawl(
        config,
        (page) => {
          try {
            savePage(page)
          } catch (error) {
            report('page', page.url, error)
          }
        },
        ({ url, status, error, response }) => {
          // After a redirect, the status belongs to another page.
          if (status && response.redirects?.length === 1) seen.set(url, status)
          if (error?.code === 'ROBOTS_DISALLOWED') {
            summary.blockedByRobots++
          } else {
            report('crawl', url, error || new Error(`HTTP ${status}`))
          }
        },
        resolve
      )
  })
  for (const store of stores) store.flush?.()
  await Promise.all(writes)

  if (purgeMode === 'off') return
  const origins = new Set([...seen].filter(([url, status]) => status === 200 && isOurHost(url)).map(([url]) => new URL(url).origin))
  const missing = ['elasticsearch', 'neo4j'].filter((name) => !stores.some((store) => store.name === name))
  if (summary.pages === 0 || missing.length > 0) {
    const reason = missing.length > 0 ? `${missing.join(' and ')} cannot be used` : 'no page could be read'
    report('purge', null, new Error(`Deleted pages were not looked for, because ${reason}`))
    return
  }
  try {
    summary.purge = await purge({ config, stores, seen, origins: [...origins], report })
  } catch (error) {
    report('purge', null, error)
  }
}

module.exports = gumo
