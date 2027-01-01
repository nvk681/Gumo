/*
 * Runs the scripts of a page in Chromium, for sites that build their pages in the browser.
 *
 * The browser has no network of its own. Every request is taken from it and given to load(), which goes through the
 * fetcher of Gumo, so the rules for internal addresses, robots.txt and the rate limit apply. Redirects are followed there
 * too, because Playwright does not show the target of a redirect again: https://playwright.dev/docs/network
 */
const { setTimeout: sleep } = require('node:timers/promises')

const NEEDED = ['script', 'xhr', 'fetch'] // images, styles and fonts do not change the text
const QUIET_TIME = 500 // milliseconds without a request until a page counts as finished
const CLOSE_TIME = 5000

// A second wall behind the interception: no names can be looked up, and everything goes to a proxy that is not there.
const LAUNCH = {
  headless: true,
  chromiumSandbox: true,
  handleSIGINT: false, // Ctrl+C has to store what was read first
  proxy: { server: 'http://127.0.0.1:9', bypass: '<-loopback>' },
  args: ['--host-resolver-rules=MAP * ~NOTFOUND', '--force-webrtc-ip-handling-policy=disable_non_proxied_udp', '--disable-quic']
}

// The body is unpacked already, and cookies of the site stay out of the browser.
const DROPPED_RESPONSE_HEADERS = ['content-encoding', 'content-length', 'transfer-encoding', 'connection', 'set-cookie', 'content-disposition']
// Gumo sends its own name, cookies and referrer.
const DROPPED_REQUEST_HEADERS = /^(user-agent|cookie|host|referer|connection|content-length|accept-encoding|if-.*|range|sec-.*|proxy-.*|:.*)$/i

const without = (headers, isDropped) => Object.fromEntries(Object.entries(headers).filter(([name]) => !isDropped(name.toLowerCase())))

// Throws when Playwright is not installed. It is large, so it does not come with Gumo.
function loadPlaywright () {
  try {
    return require('playwright')
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error
    throw new Error('crawler.render: \'browser\' needs Playwright. Install it with: npm install playwright && npx playwright install chromium', { cause: error })
  }
}

// Returns { render, close }. Rejects when the browser cannot be started.
async function openRenderer ({ timeout, maxPageBytes }) {
  const { chromium } = loadPlaywright()
  const browser = await chromium.launch(LAUNCH).catch((error) => {
    const isMissing = /Executable doesn't exist/.test(error.message)
    const reason = isMissing ? 'Chromium is not installed. Run: npx playwright install chromium' : error.message.split('\n')[0]
    throw new Error(`The browser for crawler.render cannot be started. ${reason}`, { cause: error })
  })

  /*
   * Returns the HTML of a page after its scripts ran.
   *   page    { url, html, headers } as the server sent it
   *   load    (url, headers, type) => { status, headers, body }, or throws for a request that is not allowed
   *   signal  an AbortSignal that ends the work
   */
  async function render ({ url, html, headers = {} }, load, signal) {
    let open = 0
    let lastChange = Date.now()
    let isServed = false
    let isClosed = false
    let queue = Promise.resolve()
    const context = await browser.newContext({ serviceWorkers: 'block', acceptDownloads: false })
    const close = () => {
      isClosed = true
      // A page with an endless loop can keep the context from closing. Then it goes away with the browser.
      return Promise.race([context.close().catch(() => {}), sleep(CLOSE_TIME, undefined, { ref: false })])
    }

    async function answer (route, page) {
      const request = route.request()
      const type = request.resourceType()
      if (type === 'document') {
        // Only the page itself. Frames, popups and scripts that go to another page are not followed.
        const isPage = !isServed && request.frame() === page.mainFrame()
        if (!isPage) return route.abort('aborted') // any other reason would show an error page instead
        isServed = true
        const policy = headers['content-security-policy']
        return route.fulfill({ status: 200, headers: { 'content-type': 'text/html; charset=utf-8', ...(policy && { 'content-security-policy': policy }) }, body: html })
      }
      if (request.method() !== 'GET' || !NEEDED.includes(type) || !/^https?:/.test(request.url())) return route.abort('blockedbyclient')
      // One at a time, so a page never has more connections open than the one it counts for.
      const answered = queue.then(() => {
        if (isClosed) throw new Error('The page was closed')
        return load(request.url(), without(request.headers(), (name) => DROPPED_REQUEST_HEADERS.test(name)), type)
      })
      queue = answered.catch(() => {})
      const response = await answered
      // Playwright allows every other site by itself, so the rule of browsers is checked here.
      const allowed = response.headers['access-control-allow-origin']
      const { origin } = new URL(url)
      if (type !== 'script' && new URL(request.url()).origin !== origin && !['*', origin].includes(allowed)) return route.abort('accessdenied')
      return route.fulfill({
        status: response.status,
        headers: without(response.headers, (name) => DROPPED_RESPONSE_HEADERS.includes(name)),
        body: response.body
      })
    }

    async function work () {
      await context.routeWebSocket(/.*/, (socket) => socket.close())
      await context.addInitScript(() => {
        for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'WebTransport']) delete globalThis[name]
      })
      const page = await context.newPage()
      context.on('page', (popup) => popup.close().catch(() => {}))
      await context.route(/.*/, async (route) => {
        open++
        try {
          await answer(route, page)
        } catch {
          await route.abort('failed').catch(() => {})
        } finally {
          open--
          lastChange = Date.now()
        }
      })
      const end = Date.now() + timeout
      // A page that keeps on loading is read as it is when the time is over.
      await page.goto(url, { waitUntil: 'domcontentloaded', timeout }).catch((error) => {
        if (error.name !== 'TimeoutError') throw error
      })
      while (Date.now() < end && (open > 0 || Date.now() - lastChange < QUIET_TIME)) await sleep(50)
      const content = await page.content()
      if (Buffer.byteLength(content) > maxPageBytes) throw new Error(`Page is larger than ${maxPageBytes} bytes after its scripts ran (security.maxPageBytes)`)
      return content
    }

    const stop = new AbortController()
    try {
      return await Promise.race([
        work(),
        sleep(timeout + CLOSE_TIME, undefined, { signal: AbortSignal.any([stop.signal, ...(signal ? [signal] : [])]) })
          .then(() => { throw new Error(`The scripts of the page did not finish within ${timeout} ms`) })
      ])
    } finally {
      stop.abort()
      await close()
    }
  }

  return { render, close: () => browser.close() }
}

module.exports = { loadPlaywright, openRenderer }
