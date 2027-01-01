const fs = require('fs')
const path = require('path')

const { isKnownCharset } = require('./charset.js')
const { checkRule } = require('./content.js')

const builtInCrawler = path.join(__dirname, '..', 'crawler', 'crawler.js')

function isObject (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

// The accepted values, with the default first.
const SECURITY_CHOICES = {
  privateNetworks: ['start-host', 'block', 'allow'],
  hiddenText: ['keep', 'remove', 'flag'],
  savedHtml: ['original', 'safe']
}

function defaultSecurity () {
  return {
    ...Object.fromEntries(Object.entries(SECURITY_CHOICES).map(([key, [first]]) => [key, first])),
    maxPageBytes: 16 * 1024 * 1024
  }
}

// Settings of crawler that are true or false
const SWITCHES = ['sitemap', 'deduplicate', 'respectMetaRobots', 'mainText', 'onlyChanged', 'autoThrottle']
const MAX_TIMER = 2 ** 31 - 1 // the longest time a timer of Node.js can wait, about 24 days

const PURGE_MODES = ['off', 'report', 'delete']

// Settings of elastic in configure(), except the address, the index and the login.
function defaultElasticOptions () {
  return {
    pipeline: '',
    semantic: false, // true, or the name of an inference endpoint
    attachments: false,
    maxAttachmentBytes: 10 * 1024 * 1024,
    purge: PURGE_MODES[0],
    purgeLimit: 0.2
  }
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
    defaultEncoding: '', // empty means detect it
    saveOutputAsMarkdown: 'No',
    render: 'none', // 'browser' runs the scripts of pages with Playwright
    maxPages: 0, // 0 means no limit
    maxDuration: 0, // milliseconds, 0 means no limit
    sitemap: false,
    ignoreParams: [],
    deduplicate: false,
    respectMetaRobots: false,
    mainText: false,
    onlyChanged: false,
    autoThrottle: false,
    stateFile: '',
    extract: {},
    useElastic: true,
    useNeo4j: true,
    elastic: 'http://localhost:9200',
    elasticAuth: { apiKey: '', user: '', password: '' },
    elasticOptions: defaultElasticOptions(),
    neo4j: { url: 'neo4j://localhost', auth: { user: 'neo4j', password: 'gumo123' } },
    index: 'gumo',
    security: defaultSecurity()
  }
}

// Copies the settings Gumo knows from source, skipping any with the wrong type.
function merge (config, source) {
  for (const [key, current] of Object.entries(config)) {
    const value = source[key]
    if (Array.isArray(current)) {
      if (Array.isArray(value)) config[key] = value
    } else if (key === 'extract') {
      if (isObject(value)) config.extract = value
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
  // The same way to turn a database off as in configure()
  if (file.elastic === false) config.useElastic = false
  if (file.neo4j === false) config.useNeo4j = false
  const crawler = path.resolve(process.cwd(), config.crawler)
  config.crawler = fs.existsSync(crawler) ? crawler : builtInCrawler
  return config
}

/*
 * Applies the object passed to configure(). Empty values keep the current setting.
 * Only in security they do not, so that checkConfig can refuse a mistake there.
 */
function applyParams (config, params) {
  if (!isObject(params)) return
  if (isObject(params.security)) {
    const given = Object.entries(params.security).filter(([, value]) => value !== undefined)
    config.security = { ...config.security, ...Object.fromEntries(given) }
  } else if (params.security !== undefined) {
    config.security = params.security
  }
  const { neo4j, elastic, crawler, extract } = params
  if (extract !== undefined) config.extract = extract
  if (neo4j === false) config.useNeo4j = false
  if (elastic === false) config.useElastic = false
  if (isObject(neo4j)) {
    config.useNeo4j = true
    config.neo4j.url = neo4j.url || config.neo4j.url
    config.neo4j.auth.user = neo4j.user || config.neo4j.auth.user
    config.neo4j.auth.password = neo4j.password || config.neo4j.auth.password
  }
  if (isObject(elastic)) {
    config.useElastic = true
    config.elastic = elastic.url || config.elastic
    config.index = elastic.index || config.index
    for (const key of ['apiKey', 'user', 'password']) {
      config.elasticAuth[key] = elastic[key] || config.elasticAuth[key]
    }
    // false and 0 are real choices here, and checkConfig looks at the rest
    for (const key of Object.keys(config.elasticOptions)) {
      config.elasticOptions[key] = elastic[key] ?? config.elasticOptions[key]
    }
  }
  if (isObject(crawler)) {
    for (const key of ['url', 'userAgent', 'saveOutputAsHtml', 'saveOutputAsJson', 'maxRequestsPerSecond', 'maxConcurrentRequests', 'depth', 'defaultEncoding']) {
      config[key] = crawler[key] || config[key]
    }
    // 0 and false are real choices here
    for (const key of ['timeout', 'retries', 'respectRobotsTxt', 'maxPages', 'maxDuration', 'saveOutputAsMarkdown', 'render', 'stateFile', 'ignoreParams', ...SWITCHES]) {
      config[key] = crawler[key] ?? config[key]
    }
    for (const key of ['whiteList', 'blackList']) {
      if (Array.isArray(crawler[key])) config[key] = crawler[key]
    }
    config.headers.Cookie = crawler.Cookie || config.headers.Cookie
  }
}

// A mistake here must never silently mean less protection.
function checkSecurity (security) {
  if (!isObject(security)) throw new Error('security must be an object, such as { privateNetworks: \'block\' }')
  for (const [key, value] of Object.entries(security)) {
    const choices = SECURITY_CHOICES[key]
    if (choices && !choices.includes(value)) {
      throw new Error(`security.${key} must be one of ${choices.join(', ')}, not ${value}`)
    }
    if (!choices && key !== 'maxPageBytes') throw new Error(`Unknown setting security.${key}`)
  }
  if (!Number.isSafeInteger(security.maxPageBytes) || security.maxPageBytes <= 0) {
    throw new Error(`security.maxPageBytes must be a whole number above 0, not ${security.maxPageBytes}`)
  }
}

function checkElastic ({ pipeline, semantic, attachments, maxAttachmentBytes, purge, purgeLimit }) {
  const check = (isValid, text) => { if (!isValid) throw new Error(`elastic.${text}`) }
  check(typeof pipeline === 'string', `pipeline must be the name of an ingest pipeline, not ${pipeline}`)
  check(typeof semantic === 'boolean' || (typeof semantic === 'string' && semantic), `semantic must be true, false or the name of an inference endpoint, not ${semantic}`)
  check(typeof attachments === 'boolean', `attachments must be true or false, not ${attachments}`)
  check(Number.isSafeInteger(maxAttachmentBytes) && maxAttachmentBytes > 0, `maxAttachmentBytes must be a whole number above 0, not ${maxAttachmentBytes}`)
  check(PURGE_MODES.includes(purge), `purge must be one of ${PURGE_MODES.join(', ')}, not ${purge}`)
  check(typeof purgeLimit === 'number' && purgeLimit >= 0 && purgeLimit <= 1, `purgeLimit must be a number from 0 to 1, not ${purgeLimit}`)
}

function checkExtract (extract) {
  if (!isObject(extract)) throw new Error('extract must be an object, such as { price: \'.price\' }')
  for (const [name, rule] of Object.entries(extract)) {
    // Elasticsearch reads a dot as a field inside another one.
    if (!/^[^\s._][^.]*$/.test(name)) throw new Error(`extract.${name} is not a usable name. It must not contain a dot or start with _`)
    try {
      checkRule(rule)
    } catch (error) {
      throw new Error(`extract.${name} ${error.message}`, { cause: error })
    }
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
  for (const key of ['maxPages', 'maxDuration']) {
    const max = key === 'maxDuration' ? MAX_TIMER : Number.MAX_SAFE_INTEGER
    if (!Number.isInteger(config[key]) || config[key] < 0 || config[key] > max) {
      throw new Error(`crawler.${key} must be a whole number from 0 (no limit) to ${max}, not ${config[key]}`)
    }
  }
  for (const key of SWITCHES) {
    if (typeof config[key] !== 'boolean') throw new Error(`crawler.${key} must be true or false, not ${config[key]}`)
  }
  if (!['Yes', 'No'].includes(config.saveOutputAsMarkdown)) throw new Error(`crawler.saveOutputAsMarkdown must be "Yes" or "No", not ${config.saveOutputAsMarkdown}`)
  if (!['none', 'browser'].includes(config.render)) throw new Error(`crawler.render must be none or browser, not ${config.render}`)
  if (typeof config.stateFile !== 'string') throw new Error(`crawler.stateFile must be the name of a file, not ${config.stateFile}`)
  if (!Array.isArray(config.ignoreParams) || !config.ignoreParams.every((name) => typeof name === 'string' && name !== '')) {
    throw new Error('crawler.ignoreParams must be a list of names, such as [\'utm_*\', \'fbclid\']')
  }
  if (config.onlyChanged && !config.useElastic) throw new Error('crawler.onlyChanged needs Elasticsearch, where the last version is stored')
  if (config.elasticOptions.purge !== 'off' && !config.useElastic) throw new Error('elastic.purge needs Elasticsearch')
  checkExtract(config.extract)
  if (config.defaultEncoding && !isKnownCharset(config.defaultEncoding)) {
    throw new Error(`crawler.defaultEncoding is not an encoding that browsers know: ${config.defaultEncoding}`)
  }
  checkElastic(config.elasticOptions)
  checkSecurity(config.security)
}

module.exports = { defaultSecurity, loadConfig, applyParams, checkConfig }
