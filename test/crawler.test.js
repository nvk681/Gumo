const test = require('node:test')
const assert = require('node:assert/strict')
const Crawler = require('../crawler/crawler.js')
const { page, startSite } = require('./helpers/site.js')

// Runs a crawl and resolves with everything the callbacks reported.
function crawl (config) {
  const pages = []
  const failures = []
  return new Promise((resolve) => {
    const crawler = new Crawler().configure({ maxRequestsPerSecond: 200, maxConcurrentRequests: 5, depth: 3, ...config })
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
  await crawl({ url: site.url(), headers: { Cookie: 'session=secret' } })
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
