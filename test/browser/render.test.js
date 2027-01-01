/*
 * crawler.render with a real browser. Needs: npm install --no-save playwright && npx playwright install chromium
 * GUMO_TEST_CHANNEL=chrome uses the Chrome that is installed instead.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const dgram = require('node:dgram')
const net = require('node:net')
const playwright = require('playwright')
const { page } = require('../helpers/site.js')
const { openSite } = require('../helpers/crawl-site.js')
const { waitFor } = require('../helpers/load-gumo.js')

if (process.env.GUMO_TEST_CHANNEL) {
  const launch = playwright.chromium.launch.bind(playwright.chromium)
  playwright.chromium.launch = (options) => launch({ ...options, channel: process.env.GUMO_TEST_CHANNEL })
}

const limit = { timeout: 60000 }
const script = (body) => ({ headers: { 'content-type': 'text/javascript' }, body })
const json = (value, headers) => ({ headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify(value) })
const render = { render: 'browser', timeout: 5000 }

test('stores what scripts add to a page, and follows links that they add', limit, async (t) => {
  const { crawl, site } = await openSite(t, {
    '/': '<title>Empty</title><div id="app"></div><script src="/app.js"></script>',
    '/app.js': script('fetch("/data").then((r) => r.json()).then(({ text }) => { document.title = "Full"; app.innerHTML = `<p>${text}</p><a href="/next">x</a>` })'),
    '/data': json({ text: 'Grüße 蜘蛛' }),
    '/next': '<title>Next</title><script src="/app.js"></script><div id="app">'
  })
  const { docs, summary } = await crawl({ crawler: { ...render, Cookie: 'a=1', userAgent: 'my-bot/1' } })
  assert.deepEqual(summary.errors, [])
  assert.equal(docs['/'].title, 'Full')
  assert.match(docs['/'].dump, /^Grüße 蜘蛛 x$/)
  assert.ok(docs['/next'])
  assert.equal(site.paths().filter((path) => path === '/app.js').length, 1, 'scripts are requested once')
  for (const { headers } of site.hits.filter(({ path }) => path !== '/robots.txt')) assert.deepEqual([headers['user-agent'], headers.cookie], ['my-bot/1', 'a=1'])
})

test('off (default): scripts do not run', limit, async (t) => {
  const { crawl, site } = await openSite(t, { '/': '<title>A</title><script src="/app.js"></script>', '/app.js': script('document.title = "B"') })
  assert.equal((await crawl()).docs['/'].title, 'A')
  assert.deepEqual(site.paths(), ['/'])
})

test('the browser requests nothing that Gumo would not: images, other methods, frames, robots.txt, blackList', limit, async (t) => {
  const { crawl, site } = await openSite(t, {
    '/robots.txt': { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /private' },
    '/': `<link rel="stylesheet" href="/s.css"><link rel="icon" href="/icon.png"><link rel="prefetch" href="/pre"><img src="/i.png"><video src="/v.mp4"></video><iframe src="/frame"></iframe>
      <script>
        const ask = (path, options) => fetch(path, options).then(() => "ok", () => "no")
        navigator.sendBeacon('/beacon', 'x')
        new EventSource('/events')
        window.open('/popup')
        Promise.all([ask('/post', { method: 'POST', body: 'x' }), ask('/private/x'), ask('/tracker.js'), ask('/fine')]).then((all) => { document.title = all.join() })
      </script>`,
    '/fine': json({})
  })
  const { docs } = await crawl({ crawler: { ...render, blackList: ['tracker'] } })
  assert.equal(docs['/'].title, 'no,no,no,ok')
  assert.deepEqual(site.paths().sort(), ['/', '/fine'])
})

test('a script that goes to another page does not change which page is stored', limit, async (t) => {
  const { crawl, site } = await openSite(t, { '/': '<title>A</title>text<script>location.href = "/b"</script>', '/b': page('B') })
  const { docs } = await crawl({ crawler: render })
  assert.equal(docs['/'].title, 'A')
  assert.deepEqual(site.paths(), ['/'])
})

test('internal addresses stay closed, also through a redirect, a socket or UDP', limit, async (t) => {
  let contacts = 0
  const tcp = net.createServer((socket) => { contacts++; socket.destroy() })
  const udp = dgram.createSocket('udp4').on('message', () => contacts++)
  await new Promise((resolve) => tcp.listen(0, '127.0.0.1', resolve))
  await new Promise((resolve) => udp.bind(0, '127.0.0.1', resolve))
  t.after(() => { tcp.close(); udp.close() })
  const inner = `127.0.0.1:${tcp.address().port}`
  const udpInner = `127.0.0.1:${udp.address().port}`
  const { crawl } = await openSite(t, {
    '/': `<title>A</title><link rel="preconnect" href="http://${inner}"><link rel="dns-prefetch" href="http://${inner}"><script>
      const attack = async () => {
        const tries = [() => fetch('http://${inner}/'), () => fetch('/jump'), () => new WebSocket('ws://${inner}/')]
        for (const go of tries) try { await go() } catch {}
        try {
          const peer = new RTCPeerConnection({ iceServers: [{ urls: 'stun:${udpInner}' }] })
          peer.createDataChannel('x'); await peer.setLocalDescription()
        } catch {}
        try { await new WebTransport('https://${udpInner}/').ready } catch {}
      }
      const worker = new Worker(URL.createObjectURL(new Blob(['(' + attack + ')()'])))
      const frame = document.createElement('iframe'); document.documentElement.append(frame)
      frame.contentWindow.eval('(' + attack + ')()')
      attack().then(() => { document.title = 'done' })
    </script>`,
    '/jump': { status: 302, headers: { location: `http://${inner}/` } }
  })
  const { docs } = await crawl({ crawler: render })
  assert.equal(docs['/'].title, 'done')
  await new Promise((resolve) => setTimeout(resolve, 1000))
  assert.equal(contacts, 0)
})

test('requests of the browser count for the rate limit and wait for each other', limit, async (t) => {
  let open = 0
  let most = 0
  const slow = (req, res) => {
    most = Math.max(most, ++open)
    setTimeout(() => { open--; res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}') }, 50)
  }
  const routes = { '/': '<script>for (let i = 0; i < 8; i++) fetch("/d" + i)</script><a href="/a">a</a>', '/a': page('A') }
  for (let i = 0; i < 8; i++) routes[`/d${i}`] = slow
  const { crawl, site } = await openSite(t, routes)
  await crawl({ crawler: { ...render, maxRequestsPerSecond: 10, maxConcurrentRequests: 1 } })
  const times = site.hits.filter(({ path }) => path !== '/robots.txt').map(({ at }) => at)
  assert.equal(times.length, 10)
  assert.equal(most, 1)
  const gaps = times.slice(1).map((time, i) => time - times[i])
  assert.ok(Math.min(...gaps) >= 70 && (times.at(-1) - times[0]) / 9 >= 95, `gaps: ${gaps}`)
})

test('a page that never finishes loading is stored as it is, and an endless loop is an error', { timeout: 90000 }, async (t) => {
  const { crawl } = await openSite(t, {
    '/': '<title>Busy</title><a href="/loop">x</a><script>setInterval(() => fetch("/poll"), 100)</script>',
    '/poll': json({}),
    '/loop': '<title>Loop</title><script>while (true) {}</script>'
  })
  const startedAt = Date.now()
  const { docs, summary } = await crawl({ crawler: { ...render, timeout: 2000 } })
  assert.ok(docs['/'])
  assert.equal(docs['/loop'], undefined)
  assert.match(summary.errors[0].message, /did not finish within 2000 ms/)
  assert.ok(Date.now() - startedAt < 30000, `${Date.now() - startedAt} ms`)
})

test('signal ends a crawl while a page is rendered', limit, async (t) => {
  const { crawl, site } = await openSite(t, { '/': '<script>setInterval(() => fetch("/poll"), 100)</script>', '/poll': json({}) })
  const controller = new AbortController()
  const done = crawl({ crawler: { ...render, timeout: 30000 } }, { signal: controller.signal })
  await waitFor(() => site.hit('/poll'), 'a request of the page', 15000)
  controller.abort()
  const startedAt = Date.now()
  const { summary } = await done
  assert.deepEqual([summary.stoppedBy, summary.errors], ['signal', []])
  assert.ok(Date.now() - startedAt < 8000)
})

test('data from another origin follows the rules of browsers, and a Content-Security-Policy is kept', limit, async (t) => {
  const { crawl } = await openSite(t, (site) => ({
    '/': { headers: { 'content-security-policy': "script-src 'nonce-x'" }, body: `<title>A</title><script nonce="x">
      Promise.all(['/open', '/closed'].map((path) => fetch('${site.otherHostUrl()}'.slice(0, -1) + path).then(() => 'ok', () => 'no'))).then((all) => { document.title = all.join() })
      </script><script>document.title = 'not allowed'; document.body.append('injected')</script>` },
    '/open': json({}, { 'access-control-allow-origin': '*' }),
    '/closed': json({})
  }))
  const { docs } = await crawl({ crawler: render, security: { privateNetworks: 'allow' } })
  assert.equal(docs['/'].title, 'ok,no')
  assert.doesNotMatch(docs['/'].dump, /injected/)
})
