const test = require('node:test')
const assert = require('node:assert/strict')
const { gzipSync } = require('node:zlib')
const Crawler = require('../crawler/crawler.js')
const { page, startSite } = require('./helpers/site.js')

// Runs a crawl and resolves with everything the callbacks reported.
function crawl (config) {
  const pages = []
  const failures = []
  return new Promise((resolve) => {
    const crawler = new Crawler().configure({ maxRequestsPerSecond: 200, maxConcurrentRequests: 5, depth: 3, retries: 0, ...config })
    crawler.crawl(config, (p) => pages.push(p), (f) => failures.push(f), (urls) => resolve({ pages, failures, urls }))
  })
}

test('follows links and reports every page once', async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/a', '/b', '/a']),
    '/a': page('A', ['/', '/b']),
    '/b': page('B')
  })
  const { pages, failures } = await crawl({ url: site.url() })
  assert.deepEqual(pages.map((p) => p.url).sort(), [site.url('/'), site.url('/a'), site.url('/b')])
  assert.deepEqual(site.paths().sort(), ['/', '/a', '/b'])
  assert.equal(failures.length, 0)
})

test('decodes HTML using the Content-Type charset rather than Content-Encoding', async (t) => {
  const html = page('Caf\u00e9')
  const latin1 = Buffer.from(html, 'latin1')
  const site = await startSite(t, {
    '/': {
      headers: { 'content-type': 'text/html; charset=ISO-8859-1' },
      body: latin1
    }
  })
  const { pages, failures } = await crawl({ url: site.url() })
  assert.equal(failures.length, 0)
  assert.equal(pages.length, 1)
  assert.equal(pages[0].body, html)
  assert.equal(pages[0].html.title, 'Caf\u00e9')
})

test('honors a quoted, case-insensitive charset even when the response is compressed', async (t) => {
  const html = page('Caf\u00e9')
  const site = await startSite(t, {
    '/': {
      headers: { 'content-type': 'text/html; Charset="ISO-8859-1"', 'content-encoding': 'gzip' },
      body: gzipSync(Buffer.from(html, 'latin1'))
    }
  })
  const { pages, failures } = await crawl({ url: site.url() })
  assert.equal(failures.length, 0)
  assert.equal(pages[0].body, html)
  assert.equal(pages[0].html.title, 'Caf\u00e9')
})

test('decodes an HTML page in Shift_JIS', async (t) => {
  const title = '\u65e5\u672c\u8a9e'
  const bytes = Buffer.concat([
    Buffer.from('<title>'), Buffer.from([0x93, 0xfa, 0x96, 0x7b, 0x8c, 0xea]), Buffer.from('</title>')
  ])
  const site = await startSite(t, {
    '/': { headers: { 'content-type': 'text/html; charset=Shift_JIS' }, body: bytes }
  })
  const { pages, failures } = await crawl({ url: site.url() })
  assert.equal(failures.length, 0)
  assert.equal(pages[0].html.title, title)
})

test('falls back to UTF-8 for missing or unknown charsets', async (t) => {
  const html = page('Caf\u00e9')
  const site = await startSite(t, {
    '/': { headers: { 'content-type': 'text/html' }, body: Buffer.from(html) },
    '/unknown': { headers: { 'content-type': 'text/html; charset=not-an-encoding' }, body: Buffer.from(html) }
  })
  for (const path of ['/', '/unknown']) {
    const { pages, failures } = await crawl({ url: site.url(path) })
    assert.equal(failures.length, 0)
    assert.equal(pages[0].body, html)
    assert.equal(pages[0].html.title, 'Caf\u00e9')
  }
})

test('stops at the configured depth', async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/1']),
    '/1': page('One', ['/2']),
    '/2': page('Two')
  })
  await crawl({ url: site.url(), depth: 2 })
  assert.deepEqual(site.paths(), ['/', '/1'])
})

test('reports the page that linked to each page', async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/a']), '/a': page('A') })
  const { pages } = await crawl({ url: site.url() })
  const referers = Object.fromEntries(pages.map((p) => [p.url, p.referer]))
  assert.equal(referers[site.url('/')], '')
  assert.equal(referers[site.url('/a')], site.url('/'))
})

test('reports a 404 as a failure', async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/missing']) })
  const { pages, failures } = await crawl({ url: site.url() })
  assert.equal(pages.length, 1)
  assert.equal(failures.length, 1)
  assert.equal(failures[0].status, 404)
  assert.equal(failures[0].url, site.url('/missing'))
})

test('reports a connection error as a failure', async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/broken']),
    '/broken': (req) => req.socket.destroy()
  })
  const { failures } = await crawl({ url: site.url() })
  assert.equal(failures.length, 1)
  assert.ok(failures[0].error instanceof Error)
  assert.equal(failures[0].status, undefined)
})

test('reports the final URL after a redirect', async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/old']),
    '/old': { status: 302, headers: { location: '/new' } },
    '/new': page('New')
  })
  const { pages } = await crawl({ url: site.url() })
  assert.deepEqual(pages.map((p) => p.url), [site.url('/'), site.url('/new')])
})

test('whiteList and blackList limit which URLs are requested', async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/keep/1', '/keep/private', '/other']),
    '/keep/1': page('Keep'),
    '/keep/private': page('Private'),
    '/other': page('Other')
  })
  await crawl({ url: site.url(), blackList: ['private', '/other'] })
  assert.deepEqual(site.paths(), ['/', '/keep/1'])
})

test('ignores commented-out links, mailto links and fragments', async (t) => {
  const site = await startSite(t, {
    '/': '<!-- <a href="/hidden">x</a> --><a href="mailto:a@example.com">m</a><a href="/a#one">1</a><a href="/a#two">2</a>',
    '/a': page('A')
  })
  await crawl({ url: site.url() })
  assert.deepEqual(site.paths(), ['/', '/a'])
})

test('resolves links against <base href>', async (t) => {
  const site = await startSite(t, {
    '/': '<base href="/docs/"><a href="intro">intro</a>',
    '/docs/intro': page('Intro')
  })
  await crawl({ url: site.url() })
  assert.deepEqual(site.paths(), ['/', '/docs/intro'])
})

test('each request gets its own Referer, and the first has none', async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/a', '/b']),
    '/a': page('A', ['/a1']),
    '/b': page('B', ['/b1']),
    '/a1': page('A1'),
    '/b1': page('B1')
  })
  // A slow rate leaves requests waiting in the queue, where they used to be overwritten.
  await crawl({ url: site.url(), maxRequestsPerSecond: 30 })
  assert.equal(site.hit('/').headers.referer, undefined)
  assert.equal(site.hit('/a').headers.referer, site.url('/'))
  assert.equal(site.hit('/b').headers.referer, site.url('/'))
  assert.equal(site.hit('/a1').headers.referer, site.url('/a'))
  assert.equal(site.hit('/b1').headers.referer, site.url('/b'))
})

test('custom headers such as Cookie are only sent to the start host', async (t) => {
  const site = await startSite(t, { '/a': page('A'), '/away': page('Away') })
  site.routes['/'] = page('Home', ['/a', site.otherHostUrl('/away')])
  await crawl({ url: site.url(), headers: { Cookie: 'session=secret' }, security: { privateNetworks: 'allow' } })
  assert.equal(site.hit('/').headers.cookie, 'session=secret')
  assert.equal(site.hit('/a').headers.cookie, 'session=secret')
  assert.equal(site.hit('/away').headers.cookie, undefined)
})

test('finishes when a queued URL was already reached through a redirect', { timeout: 3000 }, async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/old', '/new']),
    '/old': { status: 302, headers: { location: '/new' } },
    '/new': page('New')
  })
  const { pages } = await crawl({ url: site.url(), maxRequestsPerSecond: 20 })
  assert.deepEqual(pages.map((p) => p.url), [site.url('/'), site.url('/new')])
})

test('skips links that are not valid URLs', async (t) => {
  const site = await startSite(t, { '/': page('Home', ['http://', 'http://[bad', '/a']), '/a': page('A') })
  const { pages } = await crawl({ url: site.url() })
  assert.deepEqual(pages.map((p) => p.url), [site.url('/'), site.url('/a')])
})

test('two crawls at once keep their own settings', async (t) => {
  const routes = { '/': page('Home', ['/a', '/b']), '/a': page('A'), '/b': page('B') }
  const one = await startSite(t, routes)
  const two = await startSite(t, routes)
  await Promise.all([
    crawl({ url: one.url(), blackList: ['/a'] }),
    crawl({ url: two.url(), blackList: ['/b'] })
  ])
  assert.deepEqual(one.paths(), ['/', '/b'])
  assert.deepEqual(two.paths(), ['/', '/a'])
})

test('reports a page once even when a redirect leads back to it', async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/new', '/old']),
    '/new': page('New'),
    '/old': { status: 302, headers: { location: '/new' } }
  })
  const { pages } = await crawl({ url: site.url(), maxRequestsPerSecond: 30 })
  assert.deepEqual(pages.map((p) => p.url), [site.url('/'), site.url('/new')])
})

const robots = (body, status = 200) => ({ status, headers: { 'content-type': 'text/plain' }, body })

test('robots.txt: blocked pages are not requested', async (t) => {
  const site = await startSite(t, {
    '/robots.txt': robots('User-agent: *\nDisallow: /private'),
    '/': page('Home', ['/private/1', '/a']),
    '/a': page('A')
  })
  const { failures } = await crawl({ url: site.url() })
  assert.deepEqual(site.paths(), ['/', '/a'])
  assert.equal(failures[0].error.code, 'ROBOTS_DISALLOWED')
  assert.equal(site.hits.filter((hit) => hit.path === '/robots.txt').length, 1)
})

test('robots.txt: a redirect into a blocked page is not followed', async (t) => {
  const site = await startSite(t, {
    '/robots.txt': robots('User-agent: *\nDisallow: /private'),
    '/': page('Home', ['/go']),
    '/go': { status: 302, headers: { location: '/private' } },
    '/private': page('Private')
  })
  await crawl({ url: site.url() })
  assert.deepEqual(site.paths(), ['/', '/go'])
})

test('robots.txt: a server error blocks the site, a 404 does not', async (t) => {
  const broken = await startSite(t, { '/robots.txt': robots('', 500), '/': page('Home') })
  const { pages, failures } = await crawl({ url: broken.url() })
  assert.equal(pages.length, 0)
  assert.match(failures[0].error.message, /Cannot read robots\.txt: HTTP 500/)
  const missing = await startSite(t, { '/': page('Home') })
  assert.equal((await crawl({ url: missing.url() })).pages.length, 1)
})

test('robots.txt: can be turned off', async (t) => {
  const site = await startSite(t, { '/robots.txt': robots('User-agent: *\nDisallow: /'), '/': page('Home') })
  const { pages } = await crawl({ url: site.url(), respectRobotsTxt: false })
  assert.equal(pages.length, 1)
  assert.equal(site.hit('/robots.txt'), undefined)
})

test('robots.txt: cookies are not sent with the robots.txt request', async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  await crawl({ url: site.url(), headers: { Cookie: 'session=secret' } })
  assert.equal(site.hit('/robots.txt').headers.cookie, undefined)
})

test('a redirect to another host does not receive the cookie', async (t) => {
  const site = await startSite(t, { '/away': page('Away') })
  site.routes['/'] = { status: 302, headers: { location: site.otherHostUrl('/away') } }
  await crawl({ url: site.url(), headers: { Cookie: 'session=secret' }, security: { privateNetworks: 'allow' } })
  assert.equal(site.hit('/').headers.cookie, 'session=secret')
  assert.equal(site.hit('/away').headers.cookie, undefined)
})

test('gives up on a redirect loop', async (t) => {
  const site = await startSite(t, { '/': { status: 302, headers: { location: '/' } } })
  const { failures } = await crawl({ url: site.url(), maxRequestsPerSecond: 200 })
  assert.match(failures[0].error.message, /Too many redirects/)
})

test('a page that never answers times out', { timeout: 3000 }, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/stuck']), '/stuck': () => {} })
  const { pages, failures } = await crawl({ url: site.url(), timeout: 100 })
  assert.equal(pages.length, 1)
  assert.equal(failures[0].error.name, 'TimeoutError')
})

test('retries temporary failures and then succeeds', async (t) => {
  const site = await startSite(t, {
    '/': (req, res, hitNumber) => {
      if (hitNumber === 1) return req.socket.destroy()
      res.writeHead(hitNumber === 2 ? 503 : 200, { 'content-type': 'text/html', 'retry-after': '0' })
      res.end(page('Home'))
    }
  })
  const { pages, failures } = await crawl({ url: site.url(), retries: 2, retryDelay: 1 })
  assert.equal(pages.length, 1)
  assert.equal(failures.length, 0)
  assert.equal(site.paths().length, 3)
})

test('stops retrying after the limit and never retries a 404', async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/busy', '/missing']),
    '/busy': { status: 503 }
  })
  const { failures } = await crawl({ url: site.url(), retries: 2, retryDelay: 1 })
  assert.deepEqual(failures.map((f) => f.status).sort(), [404, 503])
  assert.equal(site.paths().filter((path) => path === '/busy').length, 3)
  assert.equal(site.paths().filter((path) => path === '/missing').length, 1)
})

test('waits as long as Retry-After asks', async (t) => {
  const site = await startSite(t, {
    '/': (req, res, hitNumber) => {
      res.writeHead(hitNumber === 1 ? 429 : 200, { 'content-type': 'text/html', 'retry-after': '1' })
      res.end(page('Home'))
    }
  })
  await crawl({ url: site.url(), retries: 1, retryDelay: 1 })
  const [first, second] = site.hits.filter((hit) => hit.path === '/')
  assert.ok(second.at - first.at >= 950)
})

test('decodes &amp; in links', async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/list?a=1&amp;b=2']), '/list?a=1&b=2': page('List') })
  const { pages } = await crawl({ url: site.url() })
  assert.equal(pages.length, 2)
})

test('does not download files that are not HTML', { timeout: 3000 }, async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/video']),
    '/video': (req, res) => {
      res.writeHead(200, { 'content-type': 'video/mp4' })
      res.write('first bytes') // and then never ends
    }
  })
  const { pages } = await crawl({ url: site.url() })
  assert.equal(pages.length, 2)
  assert.match(pages[1].content, /binary content/)
})

test('robots.txt: is obeyed whatever its content type', async (t) => {
  const site = await startSite(t, {
    '/robots.txt': { headers: { 'content-type': 'application/octet-stream' }, body: 'User-agent: *\nDisallow: /a' },
    '/': page('Home', ['/a']),
    '/a': page('A')
  })
  await crawl({ url: site.url() })
  assert.deepEqual(site.paths(), ['/'])
})

test('a redirect to something that is not a web page fails with a clear message', async (t) => {
  const site = await startSite(t, { '/': { status: 302, headers: { location: 'mailto:a@example.com' } } })
  const { failures } = await crawl({ url: site.url() })
  assert.match(failures[0].error.message, /Invalid redirect to mailto:/)
})

test('robots.txt: Crawl-delay spaces out requests, also for retries', { timeout: 5000 }, async (t) => {
  const site = await startSite(t, {
    '/robots.txt': robots('User-agent: *\nCrawl-delay: 0.3'),
    '/': page('Home', ['/a', '/b']),
    '/a': { status: 503 },
    '/b': page('B')
  })
  await crawl({ url: site.url(), retries: 1, retryDelay: 1 })
  const times = site.hits.filter((hit) => hit.path !== '/robots.txt').map((hit) => hit.at)
  assert.equal(times.length, 4)
  for (let i = 1; i < times.length; i++) {
    const gap = times[i] - times[i - 1]
    assert.ok(gap >= 270, `only ${gap} ms between requests ${i} and ${i + 1}`)
  }
})

test('robots.txt: Crawl-delay is ignored when robots.txt is turned off', { timeout: 3000 }, async (t) => {
  const site = await startSite(t, {
    '/robots.txt': robots('User-agent: *\nCrawl-delay: 20'),
    '/': page('Home', ['/a']),
    '/a': page('A')
  })
  const { pages } = await crawl({ url: site.url(), respectRobotsTxt: false })
  assert.equal(pages.length, 2)
})

test('gives up on a page that never stops sending, without retrying', { timeout: 10000 }, async (t) => {
  const site = await startSite(t, {
    '/': (req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      const chunk = Buffer.alloc(1024 * 1024, 'a')
      const send = () => { while (!res.destroyed && res.write(chunk)); }
      res.on('drain', send)
      send()
    }
  })
  const { pages, failures } = await crawl({ url: site.url(), retries: 2, retryDelay: 1 })
  assert.equal(pages.length, 0)
  assert.match(failures[0].error.message, /larger than 16 MB/)
  assert.deepEqual(site.paths(), ['/'])
})

test('reads XHTML pages and follows their links', async (t) => {
  const site = await startSite(t, {
    '/': { headers: { 'content-type': 'application/xhtml+xml' }, body: page('Home', ['/a']) },
    '/a': page('A')
  })
  const { pages } = await crawl({ url: site.url() })
  assert.deepEqual(pages.map((p) => p.html.title), ['Home', 'A'])
})
