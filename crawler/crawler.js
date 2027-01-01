/* 
  This code is taken from the older version of a npm package that is linked below
  https://www.npmjs.com/package/crawler
  https://github.com/bda-research/node-crawler

  Copyright (c) 2010 Sylvain Zimmer 

  Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

  The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

*/
const { setTimeout: sleep } = require('node:timers/promises')
const { createFetcher } = require('../libs/fetcher.js')
const { decodeHtml } = require('../libs/charset.js')
const { isHtml, parseHtml } = require('../libs/html.js')
const { readRobotsTags } = require('../libs/robots.js')
const { readSitemaps } = require('../libs/sitemap.js')
const { resolveUrl, createParamFilter } = require('../libs/urls.js')
const { defaultSecurity } = require('../libs/config.js')
const { version } = require('../package.json')

function noop () {}

const DEFAULT_DEPTH = 3
const DEFAULT_MAX_CONCURRENT_REQUESTS = 5
const DEFAULT_MAX_REQUESTS_PER_SECOND = 5
const DEFAULT_TIMEOUT = 30000
const DEFAULT_RETRIES = 2
const DEFAULT_RETRY_DELAY = 500
const MAX_CACHED_SCRIPTS = 64 * 1024 * 1024 // bytes
const DEFAULT_USERAGENT = `gumo/${version} (+https://github.com/nvk681/Gumo)`

/*
 * Executor that handles throttling and task processing rate.
 */
function Executor (opts) {
  this.maxRatePerSecond = opts.maxRatePerSecond
  this.onFinished = opts.finished || function () {}
  this.canProceed = opts.canProceed || function () { return true }
  this.queue = []
  this.isStopped = false
  this.timeoutMs = (1 / this.maxRatePerSecond) * 1000
}

Executor.prototype.submit = function (func, context, args, shouldSkip, url) {
  this.queue.push({
    func: func,
    context: context,
    args: args,
    shouldSkip: shouldSkip,
    url: url
  })
}

Executor.prototype.start = function () {
  this._processQueueItem()
}

Executor.prototype.stop = function () {
  this.isStopped = true
}

Executor.prototype._processQueueItem = function () {
  const self = this

  if (this.canProceed()) {
    if (this.queue.length !== 0) {
      const nextExecution = this.queue.shift()
      const shouldSkipNext = (nextExecution.shouldSkip && nextExecution.shouldSkip.call(nextExecution.context))

      if (shouldSkipNext) {
        setTimeout(function () {
          self._processQueueItem()
        })
        return
      } else {
        nextExecution.func.apply(nextExecution.context, nextExecution.args)
      }
    }
  }
  if (this.isStopped) {
    return
  }
  setTimeout(function () {
    self._processQueueItem()
  }, this.timeoutMs)
}

/*
 * Main crawler functionality.
 */
function Crawler () {
  /*
     * Urls that the Crawler has visited, as some pages may be in the middle of a redirect chain, not all the knownUrls will be actually
     * reported in the onSuccess or onFailure callbacks, only the final urls in the corresponding redirect chains
     */
  this.knownUrls = new Set()

  /*
     * Urls that were reported in the onSuccess or onFailure callbacks. this.crawledUrls is a subset of this.knownUrls, and matches it
     * iff there were no redirects while crawling.
     */
  this.crawledUrls = new Set()
  this.depth = DEFAULT_DEPTH
  this.ignoreRelative = false
  this.userAgent = DEFAULT_USERAGENT
  this.headers = {}
  this.whiteList = []
  this.blackList = []
  this.startUrl = null
  this.maxConcurrentRequests = DEFAULT_MAX_CONCURRENT_REQUESTS
  this.maxRequestsPerSecond = DEFAULT_MAX_REQUESTS_PER_SECOND
  this.timeout = DEFAULT_TIMEOUT
  this.retries = DEFAULT_RETRIES
  this.retryDelay = DEFAULT_RETRY_DELAY
  this.respectRobotsTxt = true
  this.defaultEncoding = ''
  this.files = null
  this.maxPages = 0 // 0 means no limit, like for maxDuration
  this.maxDuration = 0
  this.sitemap = false
  this.ignoreParams = []
  this.respectMetaRobots = false
  this.autoThrottle = false
  this.signal = undefined
  this.renderer = null // runs the scripts of pages, see libs/render.js
  this._nextRequestAt = 0 // only used with a renderer
  this._scripts = new Map() // URL -> promise of a script that many pages use
  this._scriptBytes = 0
  this.stoppedBy = null // 'maxPages', 'maxDuration' or 'signal' when the crawl ended early
  this._pageCount = 0
  this.security = defaultSecurity()

  // An empty whiteList allows everything. The blackList always wins.
  this.shouldCrawl = function (url) {
    const matches = (part) => url.includes(part)
    if (this.blackList.some(matches)) return false
    return this.whiteList.length === 0 || this.whiteList.some(matches)
  }
  this.shouldCrawlLinksFrom = function (_url) {
    return true
  }
  // Decides whether a link found on a page is requested at all.
  this.shouldFollowLink = function (_url) {
    return true
  }
  // While this returns true no new requests are started, for example because the pages cannot be stored fast enough.
  this.shouldPause = function () {
    return false
  }
  // Returns { etag, lastModified, links } of an earlier crawl, or null to read the page in full.
  this.getCached = async function (_url) {
    return null
  }
  // Urls that are queued for crawling, for some of them HTTP requests may not yet have been issued
  this._currentUrlsToCrawl = new Set()
  this._concurrentRequestNumber = 0
}

Crawler.prototype.configure = function (options) {
  this.depth = (options && options.depth) || this.depth
  this.depth = Math.max(this.depth, 0)
  this.ignoreRelative = (options && options.ignoreRelative) || this.ignoreRelative
  this.userAgent = (options && options.userAgent) || this.userAgent
  this.headers = (options && options.headers) || this.headers //  accept custom headers
  this.maxConcurrentRequests = (options && options.maxConcurrentRequests) || this.maxConcurrentRequests
  this.maxRequestsPerSecond = (options && options.maxRequestsPerSecond) || this.maxRequestsPerSecond
  // These may be 0 or false, so || would ignore them
  this.timeout = options?.timeout ?? this.timeout
  this.retries = options?.retries ?? this.retries
  this.retryDelay = options?.retryDelay ?? this.retryDelay
  this.respectRobotsTxt = options?.respectRobotsTxt ?? this.respectRobotsTxt
  this.files = options?.files || this.files
  for (const key of ['maxPages', 'maxDuration', 'sitemap', 'ignoreParams', 'respectMetaRobots', 'autoThrottle', 'signal', 'getCached', 'renderer']) {
    this[key] = options?.[key] ?? this[key]
  }
  this.shouldPause = options?.shouldPause || this.shouldPause
  this.defaultEncoding = options?.defaultEncoding || this.defaultEncoding
  this.security = { ...this.security, ...options?.security }
  this.shouldCrawl = (options && options.shouldCrawl) || this.shouldCrawl
  this.shouldCrawlLinksFrom = (options && options.shouldCrawlLinksFrom) || this.shouldCrawlLinksFrom
  this.shouldFollowLink = (options && options.shouldFollowLink) || this.shouldFollowLink
  this.onSuccess = noop
  this.onFailure = noop
  this.onAllFinished = noop
  this.onFound = options?.onFound || noop // called with [{ url, referer, depth }] for every link that is queued
  this.onUnchanged = options?.onUnchanged || noop // called with { url, referer } for a page that did not change
  return this
}

// Requests a page and passes (error, response) to the callback.
Crawler.prototype.request = async function ({ url, referer }, callback) {
  let error = null
  let response = null
  try {
    const cached = await this.getCached(url)
    const result = await this._fetcher.fetchPage(url, referer, cached ? {
      ...(cached.etag && { 'If-None-Match': cached.etag }),
      ...(cached.lastModified && { 'If-Modified-Since': cached.lastModified })
    } : {})
    response = {
      cached,
      statusCode: result.response.status,
      headers: Object.fromEntries(result.response.headers.entries()),
      body: result.body,
      file: result.file, // { body, isTooLarge } of a file that is not a web page, or null
      request: { uri: { href: result.url } },
      redirects: result.visited
    }
    if (this._isTextContent(response)) {
      response.decoded = decodeHtml(response.body, response.headers['content-type'], this.defaultEncoding)
      if (this.renderer && response.statusCode === 200) {
        const { href } = response.request.uri
        response.decoded.text = await this.renderer.render({ url: href, html: response.decoded.text, headers: response.headers },
          (resource, headers, type) => this._loadResource(resource, href, headers, type), this._abort.signal)
      }
    }
  } catch (err) {
    error = err
  }
  // Outside the try block, so an error thrown by the callback is not mistaken for a failed request
  callback(error, response)
}

// Answers a request of the browser. It counts for the rate limit like a page.
Crawler.prototype._loadResource = async function (url, referer, headers, type) {
  if (this.blackList.some((part) => url.includes(part))) throw new Error('In the blackList')
  const load = async () => {
    const interval = 1000 / this.maxRequestsPerSecond
    const turn = Math.max(Date.now(), this._nextRequestAt)
    this._nextRequestAt = turn + interval
    await sleep(turn - Date.now(), undefined, { signal: this._abort.signal })
    return this._fetcher.fetchResource(url, referer, headers)
  }
  if (type !== 'script') return load()
  if (this._scripts.has(url)) return this._scripts.get(url)
  const script = load()
  if (this._scriptBytes < MAX_CACHED_SCRIPTS) {
    this._scripts.set(url, script)
    script.then(({ status, body }) => {
      this._scriptBytes += body.length
      if (status !== 200) this._scripts.delete(url)
    }, () => this._scripts.delete(url))
  }
  return script
}

Crawler.prototype._createExecutor = function () {
  const self = this

  return new Executor({
    maxRatePerSecond: this.maxRequestsPerSecond,
    canProceed: function () {
      // Requests on their way may all turn into pages, so they count too.
      if (self.maxPages > 0 && self._pageCount + self._concurrentRequestNumber >= self.maxPages) return false
      if (self.renderer && Date.now() + 2 < self._nextRequestAt) return false // the timers of Node.js can be a little early
      return self._concurrentRequestNumber < self.maxConcurrentRequests && !self.shouldPause()
    }
  })
}

// Returns a fetcher with the settings of this crawler. The caller has to close it.
Crawler.prototype.openFetcher = function ({ url, whiteList, blackList }) {
  this.whiteList = Array.isArray(whiteList) ? whiteList : []
  this.blackList = Array.isArray(blackList) ? blackList : []
  this.startUrl = url
  this._abort = new AbortController()
  return createFetcher({
    userAgent: this.userAgent,
    headersFor: (url, referer) => this._headersFor(url, referer),
    timeout: this.timeout,
    retries: this.retries,
    retryDelay: this.retryDelay,
    respectRobotsTxt: this.respectRobotsTxt,
    autoThrottle: this.autoThrottle,
    signal: this._abort.signal,
    files: this.files,
    startUrl: url,
    security: this.security
  })
}

Crawler.prototype.crawl = function (configParm, onSuccess, onFailure, onAllFinished) {
  this.workExecutor = this._createExecutor()
  this.workExecutor.start()
  let url = configParm.url
  if (typeof url !== 'string') {
    const options = url

    onSuccess = options.success
    onFailure = options.failure
    onAllFinished = options.finished
    url = options.url
  }
  this.onSuccess = onSuccess
  this.onFailure = onFailure
  this.onAllFinished = onAllFinished
  this._fetcher = this.openFetcher({ ...configParm, url })
  this._withoutParams = createParamFilter(this.ignoreParams)
  if (this.maxDuration > 0) this._timer = setTimeout(() => this.stop('maxDuration'), this.maxDuration)
  this._onAbort = () => this.stop('signal')
  this.signal?.addEventListener('abort', this._onAbort, { once: true })

  this._hold(async () => {
    const { resume } = configParm
    for (const known of resume?.known ?? []) {
      this.knownUrls.add(known)
      this.crawledUrls.add(known)
    }
    if (resume) for (const { url, referer, depth } of resume.pending) this._crawlUrl(url, referer, depth)
    else this._queue([url], null, this.depth)
    if (this.signal?.aborted) this.stop('signal')
  })

  return this
}

// Ends the crawl early. What is queued is dropped, and requests on their way are cancelled.
Crawler.prototype.stop = function (reason) {
  if (this.stoppedBy || this._isFinished) return
  this.stoppedBy = reason
  this._abort.abort()
  for (const { url } of this.workExecutor.queue.splice(0)) this._finishedCrawling(url)
}

// Keeps the crawl from ending while work runs that is not the request of a page.
Crawler.prototype._hold = async function (work) {
  const token = Symbol('work')
  this._currentUrlsToCrawl.add(token)
  try {
    await work()
  } finally {
    this._finishedCrawling(token)
  }
}

Crawler.prototype._finishedCrawling = function (url) {
  this._currentUrlsToCrawl.delete(url)
  if (this._currentUrlsToCrawl.size === 0 && !this._isFinished) {
    this._isFinished = true
    clearTimeout(this._timer)
    this.signal?.removeEventListener('abort', this._onAbort)
    this.onAllFinished && this.onAllFinished([...this.crawledUrls])
    this.workExecutor && this.workExecutor.stop()
    this._fetcher.close()
  }
}

Crawler.prototype._requestUrl = function (options, callback) {
  const self = this
  const url = options.url

  // Do not request a url if it has already been crawled
  if (self._currentUrlsToCrawl.has(url) || self.knownUrls.has(url)) {
    return
  }
  if (self.stoppedBy) return

  self._currentUrlsToCrawl.add(url)
  this.workExecutor.submit(function (options, callback) {
    self._concurrentRequestNumber++
    if (self.renderer) self._nextRequestAt = Math.max(Date.now(), self._nextRequestAt) + 1000 / self.maxRequestsPerSecond
    self.request(options, function (error, response) {
      try {
        callback(error, response)
      } finally {
        self._concurrentRequestNumber--
        self._finishedCrawling(url)
      }
    })
  }, null, [options, callback], function shouldSkip () {
    // The url may have become known while queued, for example as the target of a redirect.
    // It must still be marked as finished, otherwise the crawl never ends.
    const shouldSkipUrl = self.knownUrls.has(url) || !self.shouldCrawl(url)
    if (shouldSkipUrl) {
      self._finishedCrawling(url)
    }
    return shouldSkipUrl
  }, url)
}

/*
 * Builds a new headers object for every request, because requests wait in a queue and must not share one.
 * Custom headers can hold secrets such as cookies, so they only go to the host the crawl started on,
 * and never over plain http when the crawl started on https.
 */
Crawler.prototype._headersFor = function (url, referer) {
  const start = new URL(this.startUrl)
  const target = new URL(url)
  const isTrusted = target.hostname === start.hostname &&
    (target.protocol === start.protocol || target.protocol === 'https:')
  const headers = isTrusted ? { ...this.headers } : {}
  if (!headers.Cookie) delete headers.Cookie
  headers['User-Agent'] = this.userAgent
  if (referer) headers.Referer = referer
  return headers
}

Crawler.prototype._crawlUrl = function (url, referer, depth) {
  if ((depth === 0) || this.knownUrls.has(url)) {
    return
  }

  const self = this

  this._requestUrl({
    url: url,
    referer: referer
  }, function (error, response) {
    if (self.knownUrls.has(url)) {
      // Was already crawled while the request has been processed, no need to call callbacks
      return
    }
    // Cancelled, so it is neither a page nor a failure
    if (self.stoppedBy && error) return
    self.knownUrls.add(url)
    if (response) {
      response.redirects.forEach(function (redirect) {
        self.knownUrls.add(redirect)
      })
    }
    const isTextContent = self._isTextContent(response)
    const decoded = response?.decoded ?? null
    const body = decoded ? decoded.text : '<<...binary content (omitted by js-crawler)...>>'

    if (!error && response.statusCode === 304 && response.cached) {
      self.crawledUrls.add(url)
      self._countPage()
      self.onUnchanged({ url, referer: referer || '' })
      // The page did not change, but the pages it links to may have.
      if (self.shouldCrawlLinksFrom(url) && depth > 1) self._queue(self._allowed(response.cached.links), url, depth - 1)
      self._checkPageLimit()
    } else if (!error && (response.statusCode === 200)) {
      // If no redirects, then response.request.uri.href === url, otherwise last url
      const lastUrlInRedirectChain = self._withoutParams(response.request.uri.href)
      const wasReported = self.crawledUrls.has(lastUrlInRedirectChain)
      if (!wasReported && self.shouldCrawl(lastUrlInRedirectChain)) {
        const html = isTextContent ? parseHtml(body, self.security) : null
        const robotsTags = self.respectMetaRobots
          ? readRobotsTags(html?.robots ?? [], response.headers['x-robots-tag'], self.userAgent.split('/')[0].trim())
          : { noindex: false, nofollow: false }
        const links = html && !robotsTags.nofollow ? self._getAllUrls(lastUrlInRedirectChain, html) : []
        const isStart = !referer && url === self.startUrl
        self._countPage()
        let sitemapIsRead
        const page = {
          isStart,
          noindex: robotsTags.noindex,
          links, // absolute addresses of all links that may be followed, also those to other sites
          // Resolves when the sitemap is read, which is part of the start page. To false when the crawl ended before that
          ready: new Promise((resolve) => { sitemapIsRead = resolve }),
          html: html, // the parsed page, so nobody has to parse it again
          encoding: decoded, // { charset, charsetSource, refused }, or null for a file that is not HTML
          url: lastUrlInRedirectChain,
          status: response.statusCode,
          content: body,
          error: error,
          response: response,
          body: body,
          referer: referer || ''
        }
        self.onSuccess(page)
        self.crawledUrls.add(lastUrlInRedirectChain)
        if (self.shouldCrawlLinksFrom(lastUrlInRedirectChain) && depth > 1) {
          self._queue(self._allowed(links), lastUrlInRedirectChain, depth - 1)
        }
        if (isStart && self.sitemap) {
          self._hold(() => self._readSitemaps(new URL(lastUrlInRedirectChain).origin)).finally(() => sitemapIsRead(!self.stoppedBy))
        } else {
          sitemapIsRead(true)
        }
        self._checkPageLimit()
      }
    } else if (self.onFailure) {
      self.onFailure({
        url: url,
        status: response ? response.statusCode : undefined,
        content: body,
        error: error,
        response: response,
        body: body,
        referer: referer || ''
      })
      self.crawledUrls.add(url)
    }
  })
}

Crawler.prototype._isTextContent = function (response) {
  return Boolean(response && response.headers && isHtml(response.headers['content-type']))
}

// Returns the absolute http(s) links of a page, without duplicates and without #fragments.
Crawler.prototype._getAllUrls = function (pageUrl, html) {
  const baseUrl = (html.base && resolveUrl(pageUrl, html.base)) || pageUrl
  const urls = new Set()
  for (const { href, nofollow } of html.links) {
    if (this.ignoreRelative && !href.includes('://')) continue
    if (nofollow && this.respectMetaRobots) continue
    const url = resolveUrl(baseUrl, href.split('#')[0])
    if (url && /^https?:/.test(url)) urls.add(this._withoutParams(url))
  }
  return [...urls]
}

Crawler.prototype._allowed = function (urls) {
  return urls.filter((url) => this.shouldCrawl(url) && this.shouldFollowLink(url))
}

// Queues the urls that are new.
Crawler.prototype._queue = function (urls, referer, depth) {
  const links = urls.filter((url) => !this.knownUrls.has(url) && !this._currentUrlsToCrawl.has(url))
    .map((url) => ({ url, referer, depth }))
  this.onFound(links)
  for (const link of links) this._crawlUrl(link.url, link.referer, link.depth)
}

// Pages from a sitemap have no page that links to them. They are read even when depth is 1.
Crawler.prototype._readSitemaps = async function (origin) {
  const onError = (url, error) => { if (!this.stoppedBy) this.onFailure({ url, error, referer: '' }) }
  try {
    const listed = (await this._fetcher.sitemapsOf(origin)).filter((url) => URL.canParse(url)).map((url) => new URL(url).href)
    const fetchFile = async (url, maxBytes) => {
      await sleep(1000 / this.maxRequestsPerSecond)
      return this._fetcher.fetchFile(url, maxBytes)
    }
    const urls = await readSitemaps({ origin, listed, fetchFile, onError })
    const pages = urls.filter((url) => URL.canParse(url) && /^https?:/i.test(url)).map((url) => this._withoutParams(new URL(url).href.split('#')[0]))
    this._queue(this._allowed([...new Set(pages)]), null, Math.max(this.depth - 1, 1))
  } catch (error) {
    onError(`${origin}/robots.txt`, error)
  }
}

// How many pages are queued or on their way
Crawler.prototype.waiting = function () {
  return this._currentUrlsToCrawl.size
}

Crawler.prototype._countPage = function () {
  this._pageCount++
}

Crawler.prototype._checkPageLimit = function () {
  // Only the page that was just read is left when the crawl is complete anyway.
  if (this.maxPages > 0 && this._pageCount >= this.maxPages && this._currentUrlsToCrawl.size > 1) this.stop('maxPages')
}

module.exports = Crawler
