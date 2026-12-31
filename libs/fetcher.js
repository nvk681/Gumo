const { setTimeout: sleep } = require('timers/promises')
const { parseRobots } = require('./robots.js')

const MAX_REDIRECTS = 10
const MAX_RETRY_WAIT = 30000
const REDIRECT_CODES = [301, 302, 303, 307, 308]
const RETRY_CODES = [408, 429, 500, 502, 503, 504]

// How long the server asked us to wait, in milliseconds. Retry-After is in seconds or a date.
function retryAfter (response) {
  const value = response?.headers.get('retry-after')
  if (!value) return 0
  const wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - Date.now()
  return wait > 0 ? wait : 0
}

/*
 * options:
 *   userAgent         sent with every request, the part before "/" is matched in robots.txt
 *   headersFor(url, referer)  headers for one URL, asked again for every redirect
 *   timeout           milliseconds allowed for one attempt
 *   retries           extra attempts after a temporary failure
 *   retryDelay        wait before the first retry, doubled each time
 *   respectRobotsTxt  when false, robots.txt is never requested
 */
function createFetcher (options) {
  const robots = new Map() // origin -> promise of a function (path) => allowed

  // One request with retries. The body is read here so the timeout covers it too.
  async function request (url, headers, isRobots) {
    for (let attempt = 0; ; attempt++) {
      let response = null
      try {
        response = await fetch(url, { redirect: 'manual', headers, signal: AbortSignal.timeout(options.timeout) })
        // Videos and other files are dropped as soon as their headers arrive.
        const shouldRead = isRobots || /^text\//.test(response.headers.get('content-type'))
        const body = shouldRead ? Buffer.from(await response.arrayBuffer()) : null
        if (!shouldRead) await response.body?.cancel()
        if (!RETRY_CODES.includes(response.status) || attempt >= options.retries) return { response, body }
      } catch (error) {
        if (attempt >= options.retries) throw error
      }
      const backoff = options.retryDelay * 2 ** attempt
      await sleep(Math.min(Math.max(backoff, retryAfter(response)), MAX_RETRY_WAIT))
    }
  }

  // Follows redirects one by one. check(url) runs before every request and may throw.
  async function requestFollowing (startUrl, headersFor, { check = async () => {}, isRobots = false } = {}) {
    const visited = []
    let url = startUrl
    while (visited.length <= MAX_REDIRECTS) {
      await check(url)
      const { response, body } = await request(url, headersFor(url), isRobots)
      visited.push(url)
      const location = response.headers.get('location')
      if (!REDIRECT_CODES.includes(response.status) || !location) return { response, body, url, visited }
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
    if (response.status !== 200) return () => true
    return parseRobots(body.toString('utf8'), options.userAgent.split('/')[0])
  }

  async function checkRobots (url) {
    const { origin, pathname, search } = new URL(url)
    if (!robots.has(origin)) robots.set(origin, loadRobots(origin))
    const isAllowed = await robots.get(origin)
    if (!isAllowed(pathname + search)) {
      throw Object.assign(new Error('Blocked by robots.txt'), { code: 'ROBOTS_DISALLOWED' })
    }
  }

  return (url, referer) =>
    requestFollowing(url, (target) => options.headersFor(target, referer), {
      check: options.respectRobotsTxt ? checkRobots : undefined
    })
}

module.exports = { createFetcher }
