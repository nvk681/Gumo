const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')
const sanitize = require('sanitize-filename')
const { loadConfig, applyParams, checkConfig } = require('./libs/config.js')
const { mimeType, parseHtml } = require('./libs/html.js')
const { readContent, toMarkdownFile } = require('./libs/content.js')
const { createDuplicates } = require('./libs/duplicates.js')
const { declaredLanguage } = require('./libs/language.js')
const { purge } = require('./libs/purge.js')
const { loadPlaywright, openRenderer } = require('./libs/render.js')
const { toSafeHtml } = require('./libs/safeHtml.js')
const { openState } = require('./libs/state.js')
const { cleanMessage, removeInvisible } = require('./libs/text.js')
const { resolveUrl } = require('./libs/urls.js')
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

const whenSet = (values) => Object.fromEntries(Object.entries(values).filter(([, value]) => value !== undefined && value !== ''))

// Turns a crawled page into the record that is saved.
function readPage (page, html, config) {
  const headers = page.response?.headers ?? {}
  const canonical = html.canonical && resolveUrl(page.url, html.canonical)
  const content = html === NOT_HTML
    ? {}
    : readContent(page.content, page.url, html.base, {
      extract: config.extract,
      wantsMainText: config.mainText,
      wantsMarkdown: config.saveOutputAsMarkdown === 'Yes',
      hiddenText: config.security.hiddenText
    })
  const { markdown, ...fields } = content
  const record = {
    title: html.title,
    link: page.url,
    parent: page.referer,
    dump: html.text,
    meta: [{ description: html.description, keywords: html.keywords }],
    hash: md5(page.url),
    crawledAt: new Date().toISOString(),
    ...whenSet({
      status: page.status,
      contentType: mimeType(headers['content-type']),
      language: declaredLanguage(html.language, headers['content-language']),
      charset: page.encoding?.charset,
      charsetSource: page.encoding?.charsetSource,
      canonical: /^https?:/.test(canonical ?? '') ? canonical : undefined,
      publishedAt: html.publishedAt,
      modifiedAt: html.modifiedAt,
      hasHiddenText: html.hasHiddenText
    }),
    ...(html.headings?.length > 0 && { headings: html.headings }),
    ...(html.jsonLd?.length > 0 && { jsonLd: html.jsonLd }),
    ...(Object.keys(html.openGraph ?? {}).length > 0 && { openGraph: html.openGraph }),
    ...fields,
    // What the next crawl needs to ask only for changes
    ...(config.onlyChanged && whenSet({ etag: headers.etag, lastModified: headers['last-modified'], links: page.links }))
  }
  return { record, markdown }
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
  await fs.promises.writeFile(path.join(folder, fileName(record, type === 'markdown' ? 'md' : type)), content)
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
 *
 * hooks, all optional:
 *   onPage(page, { pages, waiting })  called before a page is stored. The crawl waits when it returns a promise
 *   onError({ stage, url, message })  called for every problem
 *   signal                            an AbortSignal that ends the crawl. What was read is still stored
 */
gumo.prototype.insert = function (hooks = {}) {
  if (!this._isConfigured) {
    throw new Error('Gumo is not configured to execute the insert command.')
  }
  // A copy, so calling configure() during a crawl does not change it halfway.
  const config = structuredClone(this._config)
  checkConfig(config)
  checkHooks(hooks)
  if (!config.useElastic && !config.useNeo4j && !savesFiles(config) && !hooks.onPage) {
    throw new Error('There is nowhere to put the pages: both databases are off. Turn on a crawler.saveOutputAs... setting or pass onPage')
  }
  if (config.render === 'browser') loadPlaywright() // says at once when it is missing
  return run(config, hooks)
}

function savesFiles (config) {
  return [config.saveOutputAsHtml, config.saveOutputAsJson, config.saveOutputAsMarkdown].includes('Yes')
}

function checkHooks ({ onPage, onError, signal }) {
  for (const [name, hook] of Object.entries({ onPage, onError })) {
    if (hook !== undefined && typeof hook !== 'function') throw new Error(`${name} must be a function`)
  }
  if (signal !== undefined && !(signal instanceof AbortSignal)) throw new Error('signal must be an AbortSignal')
}

async function run (config, hooks) {
  if (config.elasticOptions.semantic) {
    console.error('gumo: elastic.semantic may need a paid Elastic license, and every page is sent to a model that can cost money')
  }
  const summary = { pages: 0, blockedByRobots: 0, stored: { elasticsearch: 0, neo4j: 0 }, errors: [] }

  function report (stage, url, error) {
    // fetch() hides the real reason, such as ECONNREFUSED, in error.cause
    const message = cleanMessage(String(error.cause?.message || error.cause?.code || error.message || error))
    summary.errors.push({ stage, url, message })
    console.error(`gumo: ${stage} error${url ? ` for ${url}` : ''}: ${message}`)
    try {
      hooks.onError?.({ stage, url, message })
    } catch (hookError) {
      console.error(`gumo: onError failed: ${cleanMessage(String(hookError))}`)
    }
  }

  const renderer = config.render === 'browser' ? await openRenderer({ timeout: config.timeout, maxPageBytes: config.security.maxPageBytes }) : null
  const stores = [config.useElastic && createElasticStore(config), config.useNeo4j && createGraphStore(config)].filter(Boolean)
  try {
    const connected = await connect(stores, report)
    if (connected.length > 0 || savesFiles(config) || hooks.onPage) {
      await crawl(config, { ...hooks, renderer }, connected, summary, report)
    }
  } finally {
    await Promise.allSettled([...stores, ...(renderer ? [renderer] : [])].map((opened) => opened.close()))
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

async function crawl (config, hooks, stores, summary, report) {
  const Crawler = require(config.crawler)
  const startHost = new URL(config.url).hostname
  const hosts = new Set([startHost])
  const isOurHost = (url) => hosts.has(new URL(url).hostname)
  const writes = new Set()
  const state = config.stateFile ? openState(config.stateFile, config) : null
  state?.resume?.hosts.forEach((host) => hosts.add(host))
  const duplicates = config.deduplicate ? createDuplicates(isOurHost, state?.resume?.duplicates) : null
  const elastic = stores.find(({ getCached }) => getCached)
  if (duplicates) summary.duplicates = 0
  if (config.onlyChanged) summary.unchanged = 0
  if (config.respectMetaRobots) summary.notIndexed = 0
  let waitingBytes = 0
  const shouldPause = () => waitingBytes > MAX_WAITING_BYTES || writes.size > MAX_WAITING_WRITES
  const seen = new Map(state?.resume?.statuses) // URL -> HTTP status, for elastic.purge
  const { attachments, maxAttachmentBytes, purge: purgeMode } = config.elasticOptions

  let onSettled = () => {} // called after every write

  // Resolves to whether it worked, and never rejects.
  function track (promise, stage, url, bytes = 0) {
    waitingBytes += bytes
    const write = promise.then(() => true, (error) => {
      report(stage, url, error)
      return false
    }).finally(() => {
      writes.delete(write)
      waitingBytes -= bytes
      onSettled()
    })
    writes.add(write)
    return write
  }

  // Many sites redirect example.com to www.example.com or back. That is still the same site.
  function checkStartRedirect (url) {
    const { hostname } = new URL(url)
    if (hosts.has(hostname)) return
    if (hostname === `www.${startHost}` || startHost === `www.${hostname}`) {
      hosts.add(hostname)
      state?.host(hostname)
    } else {
      report('crawl', config.url, new Error(`Redirects to another site. To crawl that one, start from ${url}`))
    }
  }

  // Writes a page to every place. Resolves to whether all of it worked.
  async function store (page, record, markdown) {
    if (hooks.onPage) {
      const progress = { pages: summary.pages, waiting: crawler.waiting?.() ?? 0 }
      await track(Promise.resolve().then(() => hooks.onPage({ ...record }, progress)), 'onPage', page.url)
    }
    const results = []
    const isHtmlPage = page.html !== null
    if (config.saveOutputAsHtml === 'Yes' && isHtmlPage) {
      const isSafe = config.security.savedHtml === 'safe'
      const html = isSafe ? toSafeHtml({ ...record, url: page.url, content: page.content }) : page.url + page.content
      results.push(track(writeFile('html', record, html), 'file', page.url))
    }
    if (config.saveOutputAsJson === 'Yes') {
      results.push(track(writeFile('json', record, JSON.stringify(record)), 'file', page.url))
    }
    if (markdown !== undefined) {
      results.push(track(writeFile('markdown', record, toMarkdownFile(record, markdown)), 'file', page.url))
    }
    const file = page.response?.file
    if (file?.isTooLarge) {
      report('crawl', page.url, new Error(`File is larger than ${maxAttachmentBytes} bytes (elastic.maxAttachmentBytes), so it is stored without its text`))
    }
    const parentHash = record.parent ? md5(record.parent) : null
    const bytes = record.dump.length + (file?.body.length ?? 0)
    for (const store of stores) {
      const saved = store.save({ ...record, parentHash, ...(file && !file.isTooLarge && { file: file.body }) })
      results.push(track(saved.then(() => { summary.stored[store.name]++ }), store.name, page.url, bytes))
    }
    return (await Promise.all(results)).every(Boolean)
  }

  // Resolves to whether the page is finished, so that a resumed crawl can leave it out, and what to remember about it.
  async function savePage (page) {
    seen.set(page.url, 200)
    if (page.isStart ?? page.referer === '') checkStartRedirect(page.url)
    if (!isOurHost(page.url)) return { isDone: true }
    summary.pages++
    if (page.encoding?.refused) {
      report('crawl', page.url, new Error(`Encoding ${page.encoding.refused} is not supported by browsers or Gumo, so the text may be unreadable`))
    }
    if (page.noindex) {
      summary.notIndexed++
      return { isDone: true }
    }
    // null means a file that is not HTML. A custom crawler may not provide page.html at all.
    const html = page.html === null ? NOT_HTML : page.html || parseHtml(page.content, config.security)
    const { record, markdown } = readPage(page, html, config)
    if (!duplicates) return { isDone: await store(page, record, markdown) }
    const { address, remember } = duplicates.check(record)
    record.link = address
    record.hash = md5(address)
    const { isCopy, isStored } = await duplicates.storeOnce(address, () => {
      record.parent = duplicates.addressOf(record.parent)
      return store(page, record, markdown)
    })
    if (isCopy) summary.duplicates++
    return { isDone: isStored, duplicate: remember }
  }

  // Runs the work for one page and remembers in the state file that it is done. ready is what the page has to wait for.
  function finish (url, urls, ready, work) {
    const done = (async () => {
      let result = { isDone: false }
      try {
        result = await work()
      } catch (error) {
        report('page', url, error)
      }
      const isReady = (await ready) ?? true
      if (result.isDone && isReady) state?.done([...new Set([url, ...urls])], { status: 200, duplicate: result.duplicate })
    })()
    track(done, 'state', url)
  }

  const crawler = new Crawler()
  await new Promise((resolve) => {
    crawler
      .configure({
        ...config,
        shouldCrawlLinksFrom: isOurHost,
        shouldFollowLink: isOurHost,
        shouldPause,
        signal: hooks.signal,
        renderer: hooks.renderer,
        getCached: config.onlyChanged && elastic ? (url) => elastic.getCached(md5(url)) : undefined,
        onFound: state ? (links) => state.found(links) : undefined,
        onUnchanged: ({ url }) => {
          seen.set(url, 200)
          summary.pages++
          summary.unchanged++
          finish(url, [], null, async () => ({ isDone: true }))
        },
        files: attachments ? { types: ATTACHMENT_TYPES, maxBytes: maxAttachmentBytes } : null
      })
      .crawl(
        { ...config, resume: state?.resume },
        (page) => finish(page.url, page.response?.redirects ?? [], page.ready, () => savePage(page)),
        ({ url, status, error, response }) => {
          // After a redirect, the status belongs to another page.
          const ownStatus = response?.redirects?.length === 1 ? status : undefined
          if (ownStatus) seen.set(url, ownStatus)
          // A page that did not answer at all is tried again when the crawl is resumed.
          if (status || error?.code === 'ROBOTS_DISALLOWED') state?.done([url], { status: ownStatus })
          if (error?.code === 'ROBOTS_DISALLOWED') {
            summary.blockedByRobots++
          } else {
            report('crawl', url, error || new Error(`HTTP ${status}`))
          }
        },
        resolve
      )
  })
  // Work can start more work, such as a page that waits for onPage before it is stored.
  while (writes.size > 0) {
    for (const store of stores) store.flush?.()
    await new Promise((resolve) => { onSettled = resolve })
  }
  const aliases = duplicates?.aliases().map((page) => ({ ...page, hash: md5(page.link) })) ?? []
  if (aliases.length > 0) await Promise.all(stores.map((store) => track(store.setAliases(aliases), store.name, null)))
  if (crawler.stoppedBy) summary.stoppedBy = crawler.stoppedBy
  else state?.finish()

  if (purgeMode === 'off') return
  const origins = new Set([...seen].filter(([url, status]) => status === 200 && isOurHost(url)).map(([url]) => new URL(url).origin))
  const wanted = ['elasticsearch', ...(config.useNeo4j ? ['neo4j'] : [])]
  const missing = wanted.filter((name) => !stores.some((store) => store.name === name))
  if (origins.size === 0 || missing.length > 0 || summary.stoppedBy) {
    const reason = missing.length > 0
      ? `${missing.join(' and ')} cannot be used`
      : summary.stoppedBy ? `the crawl was ended early by ${summary.stoppedBy}` : 'no page could be read'
    report('purge', null, new Error(`Deleted pages were not looked for, because ${reason}`))
    return
  }
  try {
    summary.purge = await purge({ config, signal: hooks.signal, stores, seen, origins: [...origins], report })
  } catch (error) {
    report('purge', null, error)
  }
}

module.exports = gumo
