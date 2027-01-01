/* 
  This code is taken from the older version of a npm package that is linked below
  https://www.npmjs.com/package/crawler
  https://github.com/bda-research/node-crawler

  Copyright (c) 2010 Sylvain Zimmer 

  Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:

  The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

  THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

*/
const { createFetcher } = require('../libs/fetcher.js')
const { decodeHtml } = require('../libs/charset.js')
const { isHtml, parseHtml } = require('../libs/html.js')
const { defaultSecurity } = require('../libs/config.js')
const { version } = require('../package.json')

function noop () {}

// Resolves a link against a base URL. Returns null when the result is not a valid URL.
function resolveUrl (base, link) {
  return URL.canParse(link, base) ? new URL(link, base).href : null
}

const DEFAULT_DEPTH = 3
const DEFAULT_MAX_CONCURRENT_REQUESTS = 5
const DEFAULT_MAX_REQUESTS_PER_SECOND = 5
const DEFAULT_TIMEOUT = 30000
const DEFAULT_RETRIES = 2
const DEFAULT_RETRY_DELAY = 500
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

Executor.prototype.submit = function (func, context, args, shouldSkip) {
  this.queue.push({
    func: func,
    context: context,
    args: args,
    shouldSkip: shouldSkip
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
  this.shouldPause = options?.shouldPause || this.shouldPause
  this.defaultEncoding = options?.defaultEncoding || this.defaultEncoding
  this.security = { ...this.security, ...options?.security }
  this.shouldCrawl = (options && options.shouldCrawl) || this.shouldCrawl
  this.shouldCrawlLinksFrom = (options && options.shouldCrawlLinksFrom) || this.shouldCrawlLinksFrom
  this.shouldFollowLink = (options && options.shouldFollowLink) || this.shouldFollowLink
  this.onSuccess = noop
  this.onFailure = noop
  this.onAllFinished = noop
  return this
}

// Requests a page and passes (error, response) to the callback.
Crawler.prototype.request = async function ({ url, referer }, callback) {
  let error = null
  let response = null
  try {
    const result = await this._fetcher.fetchPage(url, referer)
    response = {
      statusCode: result.response.status,
      headers: Object.fromEntries(result.response.headers.entries()),
      body: result.body,
      file: result.file, // { body, isTooLarge } of a file that is not a web page, or null
      request: { uri: { href: result.url } },
      redirects: result.visited
    }
  } catch (err) {
    error = err
  }
  // Outside the try block, so an error thrown by the callback is not mistaken for a failed request
  callback(error, response)
}

Crawler.prototype._createExecutor = function () {
  const self = this

  return new Executor({
    maxRatePerSecond: this.maxRequestsPerSecond,
    canProceed: function () {
      return self._concurrentRequestNumber < self.maxConcurrentRequests && !self.shouldPause()
    }
  })
}

// Returns a fetcher with the settings of this crawler. The caller has to close it.
Crawler.prototype.openFetcher = function ({ url, whiteList, blackList }) {
  this.whiteList = Array.isArray(whiteList) ? whiteList : []
  this.blackList = Array.isArray(blackList) ? blackList : []
  this.startUrl = url
  return createFetcher({
    userAgent: this.userAgent,
    headersFor: (url, referer) => this._headersFor(url, referer),
    timeout: this.timeout,
    retries: this.retries,
    retryDelay: this.retryDelay,
    respectRobotsTxt: this.respectRobotsTxt,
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
  this._crawlUrl(url, null, this.depth)

  return this
}

Crawler.prototype._finishedCrawling = function (url) {
  this._currentUrlsToCrawl.delete(url)
  if (this._currentUrlsToCrawl.size === 0) {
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

  self._currentUrlsToCrawl.add(url)
  this.workExecutor.submit(function (options, callback) {
    self._concurrentRequestNumber++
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
  })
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
    self.knownUrls.add(url)
    if (response) {
      response.redirects.forEach(function (redirect) {
        self.knownUrls.add(redirect)
      })
    }
    const isTextContent = self._isTextContent(response)
    const decoded = isTextContent ? decodeHtml(response.body, response.headers['content-type'], self.defaultEncoding) : null
    const body = decoded ? decoded.text : '<<...binary content (omitted by js-crawler)...>>'

    if (!error && (response.statusCode === 200)) {
      // If no redirects, then response.request.uri.href === url, otherwise last url
      const lastUrlInRedirectChain = response.request.uri.href
      const wasReported = self.crawledUrls.has(lastUrlInRedirectChain)
      if (!wasReported && self.shouldCrawl(lastUrlInRedirectChain)) {
        const html = isTextContent ? parseHtml(body, self.security) : null
        self.onSuccess({
          html: html, // the parsed page, so nobody has to parse it again
          encoding: decoded, // { charset, charsetSource, refused }, or null for a file that is not HTML
          url: lastUrlInRedirectChain,
          status: response.statusCode,
          content: body,
          error: error,
          response: response,
          body: body,
          referer: referer || ''
        })
        self.crawledUrls.add(lastUrlInRedirectChain)
        if (self.shouldCrawlLinksFrom(lastUrlInRedirectChain) && depth > 1 && isTextContent) {
          self._crawlUrls(self._getAllUrls(lastUrlInRedirectChain, html), lastUrlInRedirectChain, depth - 1)
        }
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
  for (const link of html.links) {
    if (this.ignoreRelative && !link.includes('://')) continue
    const url = resolveUrl(baseUrl, link.split('#')[0])
    if (url && /^https?:/.test(url) && this.shouldCrawl(url) && this.shouldFollowLink(url)) urls.add(url)
  }
  return [...urls]
}

Crawler.prototype._crawlUrls = function (urls, referer, depth) {
  const self = this
  urls.forEach(function (url) {
    self._crawlUrl(url, referer, depth)
  })
}

module.exports = Crawler
