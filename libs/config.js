const fs = require('fs')
const path = require('path')

const builtInCrawler = path.join(__dirname, '..', 'crawler', 'crawler.js')

function isObject (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function defaultConfig () {
  return {
    url: '',
    crawler: builtInCrawler,
    userAgent: '', // empty means gumo/<version>
    headers: { Cookie: '' },
    saveOutputAsHtml: 'No',
    saveOutputAsJson: 'No',
    maxRequestsPerSecond: 5,
    maxConcurrentRequests: 5,
    timeout: 30000,
    retries: 2,
    respectRobotsTxt: true,
    whiteList: [],
    blackList: [],
    depth: 3,
    elastic: 'http://localhost:9200',
    elasticAuth: { apiKey: '', user: '', password: '' },
    neo4j: { url: 'neo4j://localhost', auth: { user: 'neo4j', password: 'gumo123' } },
    index: 'gumo'
  }
}

// Copies the settings Gumo knows from source, skipping any with the wrong type.
function merge (config, source) {
  for (const [key, current] of Object.entries(config)) {
    const value = source[key]
    if (Array.isArray(current)) {
      if (Array.isArray(value)) config[key] = value
    } else if (key === 'headers') {
      if (isObject(value)) config.headers = { ...current, ...value }
    } else if (isObject(current)) {
      if (isObject(value)) merge(current, value)
    } else if (typeof value === typeof current) {
      config[key] = value
    }
  }
  return config
}

/*
 * Starts from the defaults and adds config.json from the working folder when there is one.
 * That file may belong to another tool, so anything that does not fit is ignored.
 */
function loadConfig () {
  const config = defaultConfig()
  let file
  try {
    file = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'config.json'), 'utf8'))
  } catch {
    return config
  }
  if (!isObject(file)) return config
  merge(config, file)
  const crawler = path.resolve(process.cwd(), config.crawler)
  config.crawler = fs.existsSync(crawler) ? crawler : builtInCrawler
  return config
}

// Applies the object passed to configure(). Empty values keep the current setting.
function applyParams (config, params) {
  if (!isObject(params)) return
  const { neo4j, elastic, crawler } = params
  if (isObject(neo4j)) {
    config.neo4j.url = neo4j.url || config.neo4j.url
    config.neo4j.auth.user = neo4j.user || config.neo4j.auth.user
    config.neo4j.auth.password = neo4j.password || config.neo4j.auth.password
  }
  if (isObject(elastic)) {
    config.elastic = elastic.url || config.elastic
    config.index = elastic.index || config.index
    for (const key of ['apiKey', 'user', 'password']) {
      config.elasticAuth[key] = elastic[key] || config.elasticAuth[key]
    }
  }
  if (isObject(crawler)) {
    for (const key of ['url', 'userAgent', 'saveOutputAsHtml', 'saveOutputAsJson', 'maxRequestsPerSecond', 'maxConcurrentRequests', 'depth']) {
      config[key] = crawler[key] || config[key]
    }
    // 0 and false are real choices here
    for (const key of ['timeout', 'retries', 'respectRobotsTxt']) {
      config[key] = crawler[key] ?? config[key]
    }
    for (const key of ['whiteList', 'blackList']) {
      if (Array.isArray(crawler[key])) config[key] = crawler[key]
    }
    config.headers.Cookie = crawler.Cookie || config.headers.Cookie
  }
}

/*
 * Checks the settings before a crawl and throws an Error that says what to change.
 * A rate limit that is not a number would otherwise mean no limit at all.
 */
function checkConfig (config) {
  if (typeof config.url !== 'string' || config.url.length === 0) {
    throw new Error('crawler.url cannot be empty.')
  }
  const url = URL.canParse(config.url) ? new URL(config.url) : null
  if (!url || !/^https?:$/.test(url.protocol)) {
    throw new Error(`crawler.url is not a valid URL: ${config.url}. It must start with http:// or https://`)
  }
  // The same spelling that links get, so https://example.com and https://example.com/ are one page.
  url.hash = ''
  config.url = url.href

  for (const key of ['maxRequestsPerSecond', 'maxConcurrentRequests', 'timeout', 'depth', 'retries']) {
    const value = Number(config[key])
    const isValid = key === 'retries' ? value >= 0 : value > 0
    if (!isValid) {
      throw new Error(`crawler.${key} must be a number ${key === 'retries' ? 'of 0 or more' : 'above 0'}, not ${config[key]}`)
    }
    config[key] = value
  }
}

module.exports = { loadConfig, applyParams, checkConfig }
