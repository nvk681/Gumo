const { setTimeout: sleep } = require('timers/promises')
const { isHtml, mimeType } = require('./html.js')
const { createSender } = require('./network.js')
const { parseRobots } = require('./robots.js')

const MAX_REDIRECTS = 10
const MAX_RETRY_WAIT = 30000
const MAX_ROBOTS_BYTES = 512 * 1024
const MAX_THROTTLE = 30000
const MIN_THROTTLE_AFTER_ERROR = 1000
const NO_ROBOTS = { isAllowed: () => true, crawlDelay: 0, sitemaps: [] }
const REDIRECT_CODES = [301, 302, 303, 307, 308]
const RETRY_CODES = [408, 429, 500, 502, 503, 504]

// How long the server asked us to wait, in milliseconds. Retry-After is in seconds or a date.
function retryAfter (response) {
  const value = response?.headers.get('retry-after')
  if (!value) return 0
  const wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return wait > 0 ? wait : 0
}

function formatBytes (bytes) {
  return bytes >= 1024 * 1024 ? `${Number((bytes / 1024 / 1024).toFixed(1))} MB` : `${bytes} bytes`
}

/*
 * Reads at most limit bytes, so one huge or endless response cannot fill the memory.
 * Returns the body and whether there was more.
 */
async function readBody (response, limit) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body ?? []) {
    chunks.push(chunk)
    size += chunk.length
    if (size > limit) break // this also cancels the download
  }
  return { body: Buffer.concat(chunks).subarray(0, limit), isTooLarge: size > limit }
}

/*
 * options:
 *   userAgent         sent with every request, the part before the first "/" is matched in robots.txt
 *   headersFor(url, referer)  headers for one URL, asked again for every redirect
 *   timeout           milliseconds allowed for one attempt
 *   retries           extra attempts after a temporary failure
 *   retryDelay        wait before the first retry, doubled each time
 *   respectRobotsTxt  when false, robots.txt is never requested
 *   autoThrottle      wait longer between requests when the site answers slowly or with errors
 *   signal            an AbortSignal that ends every request, or undefined
 *   files             { types, maxBytes } of files that are downloaded although they are no web pages, or null
 *   startUrl          where the crawl starts
 *   security          { privateNetworks, maxPageBytes }
 */
function createFetcher (options) {
  const { privateNetworks, maxPageBytes } = options.security
  const sender = createSender({ privateNetworks, startUrl: options.startUrl })
  const robots = new Map() // origin -> promise of what parseRobots returns
  const nextRequestAt = new Map() // origin -> earliest time of the next request, when it asks for a delay

  const throttle = new Map() // origin -> milliseconds to wait, with autoThrottle
  const pause = (time) => sleep(time, undefined, { signal: options.signal })

  /*
   * Aims for one request at a time: wait as long as an answer takes. A busy site gets twice as long after
   * every error, and only slowly less when it recovers.
   */
  function adjustThrottle (url, latency, isBusy) {
    if (!options.autoThrottle) return
    const { origin } = new URL(url)
    const current = throttle.get(origin) ?? 0
    const next = isBusy ? Math.max(current * 2, MIN_THROTTLE_AFTER_ERROR) : (current + latency) / 2
    throttle.set(origin, Math.min(next, MAX_THROTTLE))
    // The very next request has to wait already, not only the one after it.
    if (isBusy) nextRequestAt.set(origin, Math.max(nextRequestAt.get(origin) ?? 0, Date.now() + throttle.get(origin)))
  }

  // Waits until the site allows another request. Requests at the same time each reserve their own moment.
  async function waitForTurn (url, crawlDelay) {
    const { origin } = new URL(url)
    const delay = Math.max(crawlDelay, throttle.get(origin) ?? 0)
    if (!delay) return
    const now = Date.now()
    const turn = Math.max(now, nextRequestAt.get(origin) ?? 0)
    nextRequestAt.set(origin, turn + delay)
    if (turn > now) await pause(turn - now)
  }

  // One request with retries. The body is read here so the timeout covers it too.
  async function request (url, headers, { maxBytes, crawlDelay }) {
    for (let attempt = 0; ; attempt++) {
      let response = null
      let tooLarge = false
      await waitForTurn(url, crawlDelay)
      const startedAt = Date.now()
      try {
        const timeout = AbortSignal.timeout(options.timeout)
        response = await sender.fetch(url, { redirect: 'manual', headers, signal: options.signal ? AbortSignal.any([timeout, options.signal]) : timeout })
        adjustThrottle(url, Date.now() - startedAt, RETRY_CODES.includes(response.status))
        // Videos and other files are dropped as soon as their headers arrive.
        let body = null
        let file = null
        const type = response.headers.get('content-type')
        if (maxBytes) {
          file = await readBody(response, maxBytes)
        } else if (isHtml(type)) {
          const result = await readBody(response, maxPageBytes)
          body = result.body
          tooLarge = result.isTooLarge
        } else if (response.status === 200 && options.files?.types.includes(mimeType(type))) {
          file = await readBody(response, options.files.maxBytes)
        } else {
          await response.body?.cancel()
        }
        if (tooLarge) throw new Error(`Page is larger than ${formatBytes(maxPageBytes)} (security.maxPageBytes)`)
        if (!RETRY_CODES.includes(response.status) || attempt >= options.retries) return { response, body, file }
      } catch (error) {
        if (!response) adjustThrottle(url, 0, true)
        if (options.signal?.aborted || tooLarge || error.code === 'PRIVATE_NETWORK' || attempt >= options.retries) throw error
      }
      const backoff = options.retryDelay * 2 ** attempt
      await pause(Math.min(Math.max(backoff, retryAfter(response)), MAX_RETRY_WAIT))
    }
  }

  // Follows redirects one by one. With maxBytes, a file of any type is read up to that size. check(url) runs before every request and may throw. It returns the crawl delay.
  async function requestFollowing (startUrl, headersFor, { check = async () => 0, maxBytes = 0 } = {}) {
    const visited = []
    let url = startUrl
    while (visited.length <= MAX_REDIRECTS) {
      const crawlDelay = await check(url)
      const { response, body, file } = await request(url, headersFor(url), { maxBytes, crawlDelay })
      visited.push(url)
      const location = response.headers.get('location')
      if (!REDIRECT_CODES.includes(response.status) || !location) return { response, body, file, url, visited }
      const next = URL.canParse(location, url) ? new URL(location, url) : null
      if (!next || !/^https?:$/.test(next.protocol)) throw new Error(`Invalid redirect to ${location}`)
      next.hash = ''
      url = next.href
    }
    throw new Error(`Too many redirects from ${startUrl}`)
  }

  // The standard says: when robots.txt cannot be read, crawl nothing. So this throws, and the page fails
  // with the real reason. A missing robots.txt (any 4xx) means everything is allowed.
  async function loadRobots (origin) {
    const headers = { 'User-Agent': options.userAgent }
    const { response, file } = await requestFollowing(`${origin}/robots.txt`, () => headers, { maxBytes: MAX_ROBOTS_BYTES })
    if (response.status >= 500) throw new Error(`Cannot read robots.txt: HTTP ${response.status}`)
    if (response.status !== 200) return NO_ROBOTS
    return parseRobots(file.body.toString('utf8'), options.userAgent.split('/')[0].trim())
  }

  function robotsOf (origin) {
    if (!robots.has(origin)) robots.set(origin, loadRobots(origin))
    return robots.get(origin)
  }

  async function checkRobots (url) {
    const { origin, pathname, search } = new URL(url)
    const { isAllowed, crawlDelay } = await robotsOf(origin)
    if (!isAllowed(pathname + search)) {
      throw Object.assign(new Error('Blocked by robots.txt'), { code: 'ROBOTS_DISALLOWED' })
    }
    return crawlDelay
  }

  const check = options.respectRobotsTxt ? checkRobots : undefined
  return {
    // extraHeaders are only sent to url itself, not to the target of a redirect.
    fetchPage: (url, referer, extraHeaders = {}) =>
      requestFollowing(url, (target) => ({ ...options.headersFor(target, referer), ...(target === url && extraHeaders) }), { check }),
    // Something that a page needs in the browser. Its own headers are not passed on after a redirect.
    fetchResource: async (url, referer, extraHeaders) => {
      const { response, file } = await requestFollowing(url,
        (target) => ({ ...(target === url && extraHeaders), ...options.headersFor(target, referer) }), { check, maxBytes: maxPageBytes })
      if (file.isTooLarge) throw new Error(`File is larger than ${formatBytes(maxPageBytes)} (security.maxPageBytes)`)
      return { status: response.status, headers: Object.fromEntries(response.headers.entries()), body: file.body }
    },
    fetchFile: async (url, maxBytes) => {
      const { response, file } = await requestFollowing(url, (target) => options.headersFor(target), { check, maxBytes })
      return { status: response.status, ...file }
    },
    sitemapsOf: async (origin) => options.respectRobotsTxt ? (await robotsOf(origin)).sitemaps : [],
    close: () => sender.close()
  }
}

module.exports = { createFetcher }
