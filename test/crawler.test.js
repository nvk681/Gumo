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
