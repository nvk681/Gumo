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
const { version } = require('../package.json')

function noop () {}

function contains (listOrObj, value) {
  if (Array.isArray(listOrObj)) return listOrObj.includes(value)
  return Object.prototype.hasOwnProperty.call(listOrObj, value)
}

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
  this.knownUrls = {}

  /*
     * Urls that were reported in the onSuccess or onFailure callbacks. this.crawledUrls is a subset of this.knownUrls, and matches it
     * iff there were no redirects while crawling.
     */
  this.crawledUrls = []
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

  // An empty whiteList allows everything. The blackList always wins.
  this.shouldCrawl = function (url) {
    const matches = (part) => url.includes(part)
    if (this.blackList.some(matches)) return false
    return this.whiteList.length === 0 || this.whiteList.some(matches)
  }
  this.shouldCrawlLinksFrom = function (_url) {
    return true
  }
  // Urls that are queued for crawling, for some of them HTTP requests may not yet have been issued
  this._currentUrlsToCrawl = []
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
  this.shouldCrawl = (options && options.shouldCrawl) || this.shouldCrawl
  this.shouldCrawlLinksFrom = (options && options.shouldCrawlLinksFrom) || this.shouldCrawlLinksFrom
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
    const result = await this._fetch(url, referer)
    response = {
      statusCode: result.response.status,
      headers: Object.fromEntries(result.response.headers.entries()),
      body: result.body,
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
      return self._concurrentRequestNumber < self.maxConcurrentRequests
    }
  })
}

Crawler.prototype.crawl = function (configParm, onSuccess, onFailure, onAllFinished) {
  this.workExecutor = this._createExecutor()
  this.workExecutor.start()
  let url = configParm.url
  this.whiteList = Array.isArray(configParm.whiteList) ? configParm.whiteList : []
  this.blackList = Array.isArray(configParm.blackList) ? configParm.blackList : []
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
  this.startUrl = url
  this._fetch = createFetcher({
    userAgent: this.userAgent,
    headersFor: (url, referer) => this._headersFor(url, referer),
    timeout: this.timeout,
    retries: this.retries,
    retryDelay: this.retryDelay,
    respectRobotsTxt: this.respectRobotsTxt
  })
  this._crawlUrl(url, null, this.depth)

  return this
}

Crawler.prototype._startedCrawling = function (url) {
  if (this._currentUrlsToCrawl.indexOf(url) < 0) {
    this._currentUrlsToCrawl.push(url)
  }
}

Crawler.prototype._finishedCrawling = function (url) {
  const indexOfUrl = this._currentUrlsToCrawl.indexOf(url)

  this._currentUrlsToCrawl.splice(indexOfUrl, 1)
  if (this._currentUrlsToCrawl.length === 0) {
    this.onAllFinished && this.onAllFinished(this.crawledUrls)
    this.workExecutor && this.workExecutor.stop()
  }
}

Crawler.prototype._requestUrl = function (options, callback) {
  const self = this
  const url = options.url

  // Do not request a url if it has already been crawled
  if (contains(self._currentUrlsToCrawl, url) || contains(self.knownUrls, url)) {
    return
  }

  self._startedCrawling(url)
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
    const shouldSkipUrl = contains(self.knownUrls, url) || !self.shouldCrawl(url)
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
  if ((depth === 0) || this.knownUrls[url]) {
    return
  }

  const self = this

  this._requestUrl({
    url: url,
    referer: referer
  }, function (error, response) {
    if (self.knownUrls[url]) {
      // Was already crawled while the request has been processed, no need to call callbacks
      return
    }
    self.knownUrls[url] = true
    if (response) {
      response.redirects.forEach(function (redirect) {
        self.knownUrls[redirect] = true
      })
    }
    const isTextContent = self._isTextContent(response)
    const body = isTextContent ? self._getDecodedBody(response) : '<<...binary content (omitted by js-crawler)...>>'

    if (!error && (response.statusCode === 200)) {
      // If no redirects, then response.request.uri.href === url, otherwise last url
      const lastUrlInRedirectChain = response.request.uri.href
      const wasReported = self.crawledUrls.includes(lastUrlInRedirectChain)
      if (!wasReported && self.shouldCrawl(lastUrlInRedirectChain)) {
        self.onSuccess({
          url: lastUrlInRedirectChain,
          status: response.statusCode,
          content: body,
          error: error,
          response: response,
          body: body,
          referer: referer || ''
        })
        self.knownUrls[lastUrlInRedirectChain] = true
        self.crawledUrls.push(lastUrlInRedirectChain)
        if (self.shouldCrawlLinksFrom(lastUrlInRedirectChain) && depth > 1 && isTextContent) {
          self._crawlUrls(self._getAllUrls(lastUrlInRedirectChain, body), lastUrlInRedirectChain, depth - 1)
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
      self.crawledUrls.push(url)
    }
  })
}

Crawler.prototype._isTextContent = function (response) {
  return Boolean(response && response.headers && response.headers['content-type'] &&
        response.headers['content-type'].match(/^text\/html.*$/))
}

Crawler.prototype._getDecodedBody = function (response) {
  const defaultEncoding = 'utf8'
  let encoding = defaultEncoding

  if (response.headers['content-encoding']) {
    encoding = response.headers['content-encoding']
  }
  let decodedBody
  try {
    decodedBody = response.body.toString(encoding)
  } catch {
    decodedBody = response.body.toString(defaultEncoding)
  }
  return decodedBody
}

Crawler.prototype._stripComments = function (str) {
  return str.replace(/<!--.*?-->/g, '')
}

Crawler.prototype._getBaseUrl = function (defaultBaseUrl, body) {
  /*
     * Resolving the base url following
     * the algorithm from https://www.w3.org/TR/html5/document-metadata.html#the-base-element
     */
  const baseUrlRegex = /<base href="(.*?)">/
  const baseUrlInPage = body.match(baseUrlRegex)
  if (!baseUrlInPage) {
    return defaultBaseUrl
  }

  return resolveUrl(defaultBaseUrl, baseUrlInPage[1]) || defaultBaseUrl
}

Crawler.prototype._isLinkProtocolSupported = function (link) {
  return /^https?:/.test(link)
}

Crawler.prototype._getAllUrls = function (defaultBaseUrl, body) {
  const self = this
  body = this._stripComments(body)
  const baseUrl = this._getBaseUrl(defaultBaseUrl, body)
  const linksRegex = self.ignoreRelative ? /<a[^>]+?href=["'].*?:\/\/.*?["']/gmi : /<a[^>]+?href=["'].*?["']/gmi
  const links = body.match(linksRegex) || []

  const mapped = links.map(function (link) {
    const match = /href=["'](.*?)[#"']/i.exec(link)
    return resolveUrl(baseUrl, match[1])
  })
  const uniq = [...new Set(mapped)]
  return uniq.filter(function (link) {
    return link && self._isLinkProtocolSupported(link) && self.shouldCrawl(link)
  })
}

Crawler.prototype._crawlUrls = function (urls, referer, depth) {
  const self = this
  urls.forEach(function (url) {
    self._crawlUrl(url, referer, depth)
  })
}

module.exports = Crawler
