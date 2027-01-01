const fs = require('fs')
const path = require('path')
const { createHash } = require('crypto')
const sanitize = require('sanitize-filename')
const { loadConfig, applyParams } = require('./libs/config.js')
const { parseHtml } = require('./libs/html.js')
const createElasticStore = require('./libs/elasticHandler.js')
const createGraphStore = require('./libs/graphHandler.js')

// Page ids are the MD5 of the URL. It is only an identifier, not used for security.
function md5 (text) {
  return createHash('md5').update(text).digest('hex')
}

// Turns a crawled page into the record that is saved in both stores.
function readPage (page) {
  // A custom crawler may not provide page.html
  const html = page.html || parseHtml(page.content)
  return {
    title: html.title,
    link: page.url,
    parent: page.referer,
    dump: html.text,
    meta: [{ description: html.description, keywords: html.keywords }],
    hash: md5(page.url)
  }
}

async function writeFile (type, record, content) {
  const folder = path.join('output', type)
  await fs.promises.mkdir(folder, { recursive: true })
  const base = sanitize(record.title || '').trim()
  const suffix = record.hash.slice(0, 8)
  const fileName = base ? `${base}-${suffix}.${type}` : `${suffix}.${type}`
  await fs.promises.writeFile(path.join(folder, fileName), content)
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
 * Problems during the crawl end up in errors. They do not reject the promise.
 */
gumo.prototype.insert = function () {
  if (!this._isConfigured) {
    throw new Error('Gumo is not configured to execute the insert command.')
  }
  if (typeof this._config.url !== 'string' || this._config.url.length === 0) {
    throw new Error('crawler.url cannot be empty.')
  }
  if (!URL.canParse(this._config.url)) {
    throw new Error(`crawler.url is not a valid URL: ${this._config.url}`)
  }
  // A copy, so calling configure() during a crawl does not change it halfway.
  return run(structuredClone(this._config))
}

async function run (config) {
  const summary = { pages: 0, blockedByRobots: 0, stored: { elasticsearch: 0, neo4j: 0 }, errors: [] }

  function report (stage, url, error) {
    // fetch() hides the real reason, such as ECONNREFUSED, in error.cause
    const message = error.cause?.message || error.cause?.code || error.message || String(error)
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
    await store.prepare().catch((error) => report(store.name, null, error))
    return store
  }))
  return results.filter(Boolean)
}

async function crawl (config, stores, summary, report) {
  const Crawler = require(config.crawler)
  const startHost = new URL(config.url).hostname
  const isStartHost = (url) => new URL(url).hostname === startHost
  const writes = new Set()

  function track (promise, stage, url) {
    const write = promise.catch((error) => report(stage, url, error)).finally(() => writes.delete(write))
    writes.add(write)
  }

  function savePage (page) {
    if (!isStartHost(page.url)) return
    const record = readPage(page)
    summary.pages++
    if (config.saveOutputAsHtml === 'Yes') {
      track(writeFile('html', record, page.url + page.content), 'file', page.url)
    }
    if (config.saveOutputAsJson === 'Yes') {
      track(writeFile('json', record, JSON.stringify(record)), 'file', page.url)
    }
    const parentHash = record.parent ? md5(record.parent) : null
    for (const store of stores) {
      track(store.save({ ...record, parentHash }).then(() => { summary.stored[store.name]++ }), store.name, page.url)
    }
  }

  await new Promise((resolve) => {
    new Crawler()
      .configure({ ...config, shouldCrawlLinksFrom: isStartHost })
      .crawl(
        config,
        (page) => {
          try {
            savePage(page)
          } catch (error) {
            report('page', page.url, error)
          }
        },
        ({ url, status, error }) => {
          if (error?.code === 'ROBOTS_DISALLOWED') {
            summary.blockedByRobots++
          } else {
            report('crawl', url, error || new Error(`HTTP ${status}`))
          }
        },
        resolve
      )
  })
  await Promise.all(writes)
}

module.exports = gumo
