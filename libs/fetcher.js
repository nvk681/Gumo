const { setTimeout: sleep } = require('timers/promises')
const { isHtml, mimeType } = require('./html.js')
const { createSender } = require('./network.js')
const { parseRobots } = require('./robots.js')

const MAX_REDIRECTS = 10
const MAX_RETRY_WAIT = 30000
const MAX_ROBOTS_BYTES = 512 * 1024
const NO_ROBOTS = { isAllowed: () => true, crawlDelay: 0 }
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
 *   files             { types, maxBytes } of files that are downloaded although they are no web pages, or null
 *   startUrl          where the crawl starts
 *   security          { privateNetworks, maxPageBytes }
 */
function createFetcher (options) {
  const { privateNetworks, maxPageBytes } = options.security
  const sender = createSender({ privateNetworks, startUrl: options.startUrl })
  const robots = new Map() // origin -> promise of what parseRobots returns
  const nextRequestAt = new Map() // origin -> earliest time of the next request, when it asks for a delay

  // Waits until the site allows another request. Requests at the same time each reserve their own moment.
  async function waitForTurn (url, crawlDelay) {
    if (!crawlDelay) return
    const { origin } = new URL(url)
    const now = Date.now()
    const turn = Math.max(now, nextRequestAt.get(origin) ?? 0)
    nextRequestAt.set(origin, turn + crawlDelay)
    if (turn > now) await sleep(turn - now)
  }

  // One request with retries. The body is read here so the timeout covers it too.
  async function request (url, headers, { isRobots, crawlDelay }) {
    for (let attempt = 0; ; attempt++) {
      let response = null
      let tooLarge = false
      await waitForTurn(url, crawlDelay)
      try {
        response = await sender.fetch(url, { redirect: 'manual', headers, signal: AbortSignal.timeout(options.timeout) })
        // Videos and other files are dropped as soon as their headers arrive.
        let body = null
        let file = null
        const type = response.headers.get('content-type')
        if (isRobots || isHtml(type)) {
          const result = await readBody(response, isRobots ? MAX_ROBOTS_BYTES : maxPageBytes)
          body = result.body
          tooLarge = result.isTooLarge && !isRobots
        } else if (response.status === 200 && options.files?.types.includes(mimeType(type))) {
          file = await readBody(response, options.files.maxBytes)
        } else {
          await response.body?.cancel()
        }
        if (tooLarge) throw new Error(`Page is larger than ${formatBytes(maxPageBytes)} (security.maxPageBytes)`)
        if (!RETRY_CODES.includes(response.status) || attempt >= options.retries) return { response, body, file }
      } catch (error) {
        if (tooLarge || error.code === 'PRIVATE_NETWORK' || attempt >= options.retries) throw error
      }
      const backoff = options.retryDelay * 2 ** attempt
      await sleep(Math.min(Math.max(backoff, retryAfter(response)), MAX_RETRY_WAIT))
    }
  }

  // Follows redirects one by one. check(url) runs before every request and may throw. It returns the crawl delay.
  async function requestFollowing (startUrl, headersFor, { check = async () => 0, isRobots = false } = {}) {
    const visited = []
    let url = startUrl
    while (visited.length <= MAX_REDIRECTS) {
      const crawlDelay = await check(url)
      const { response, body, file } = await request(url, headersFor(url), { isRobots, crawlDelay })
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
    const { response, body } = await requestFollowing(`${origin}/robots.txt`, () => headers, { isRobots: true })
    if (response.status >= 500) throw new Error(`Cannot read robots.txt: HTTP ${response.status}`)
    if (response.status !== 200) return NO_ROBOTS
    return parseRobots(body.toString('utf8'), options.userAgent.split('/')[0].trim())
  }

  async function checkRobots (url) {
    const { origin, pathname, search } = new URL(url)
    if (!robots.has(origin)) robots.set(origin, loadRobots(origin))
    const { isAllowed, crawlDelay } = await robots.get(origin)
    if (!isAllowed(pathname + search)) {
      throw Object.assign(new Error('Blocked by robots.txt'), { code: 'ROBOTS_DISALLOWED' })
    }
    return crawlDelay
  }

  return {
    fetchPage: (url, referer) =>
      requestFollowing(url, (target) => options.headersFor(target, referer), {
        check: options.respectRobotsTxt ? checkRobots : undefined
      }),
    close: () => sender.close()
  }
}

module.exports = { createFetcher }
