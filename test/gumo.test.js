const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { page, startSite } = require('./helpers/site.js')
const { loadGumo, waitFor } = require('./helpers/load-gumo.js')

const fast = { maxRequestsPerSecond: 200, maxConcurrentRequests: 5, retries: 0 }

test('insert() before configure() is an error', (t) => {
  const { Gumo } = loadGumo(t)
  assert.throws(() => new Gumo().insert(), (error) => /not configured/.test(error.message || error))
})

test('insert() without a crawler url is an error', (t) => {
  const { Gumo } = loadGumo(t)
  const gumo = new Gumo()
  gumo.configure({})
  assert.throws(() => gumo.insert(), (error) => /crawler\.url cannot be empty/.test(error.message || error))
})

test('stores each page in Elasticsearch and Neo4j under the same id', async (t) => {
  const site = await startSite(t, {
    '/': '<head><title>Home</title><meta name="description" content="A site"></head><body>Hello\n\n   world</body>'
  })
  const { Gumo, elastic, neo4j } = loadGumo(t)
  const gumo = new Gumo()
  gumo.configure({ elastic: { index: 'pages' }, crawler: { url: site.url(), ...fast } })
  gumo.insert()
  await waitFor(() => elastic.docs.size === 1 && neo4j.nodes.length === 1, 'both stores')

  const [[id, doc]] = elastic.docs
  assert.equal(doc.index, 'pages')
  assert.equal(doc.title, 'Home')
  assert.equal(doc.link, site.url())
  assert.equal(doc.dump, 'Hello world')
  assert.equal(doc.meta[0].description, 'A site')
  assert.equal(neo4j.nodes[0].pid, id)
  assert.equal(neo4j.nodes[0].link, site.url())
})

test('does not store pages from another host', async (t) => {
  const site = await startSite(t, { '/away': page('Away'), '/last': page('Last') })
  site.routes['/'] = page('Home', [site.otherHostUrl('/away'), '/last'])
  const { Gumo, elastic } = loadGumo(t)
  const gumo = new Gumo()
  gumo.configure({ crawler: { url: site.url(), ...fast } })
  gumo.insert()
  await waitFor(() => elastic.docs.size === 2, 'two documents')
  const links = [...elastic.docs.values()].map((doc) => doc.link).sort()
  assert.deepEqual(links, [site.url('/'), site.url('/last')])
})

test('passes the configured connection settings to both clients', async (t) => {
  const { Gumo, elastic, neo4j } = loadGumo(t)
  const site = await startSite(t, { '/': page('Home') })
  const gumo = new Gumo()
  gumo.configure({
    neo4j: { url: 'neo4j://graph.test', user: 'alice', password: 'test-only' },
    elastic: { url: 'http://search.test:9200' },
    crawler: { url: site.url(), ...fast }
  })
  gumo.insert()
  await waitFor(() => neo4j.nodes.length === 1, 'a node')
  assert.equal(elastic.clients[0].node, 'http://search.test:9200')
  assert.deepEqual(neo4j.drivers[0], { url: 'neo4j://graph.test', auth: { user: 'alice', password: 'test-only' } })
})

// Crawls a site once with a configured Gumo and returns the summary.
function crawlOnce (gumo, site, crawler = {}, security = {}) {
  gumo.configure({ security, crawler: { url: site.url(), ...fast, ...crawler } })
  return gumo.insert()
}

const limit = { timeout: 4000 }

// Uses the built-in fetch, which a test can replace, and allows redirects to another name of this machine.
const allow = { privateNetworks: 'allow' }

test('insert() resolves with a summary after both stores finish writing', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/a', '/missing']), '/a': page('A') })
  const { Gumo, elastic, neo4j } = loadGumo(t)
  elastic.delay = 50
  neo4j.delay = () => 50
  const summary = await crawlOnce(new Gumo(), site)
  assert.equal(elastic.docs.size, 2)
  assert.equal(neo4j.nodes.length, 2)
  assert.equal(summary.pages, 2)
  assert.deepEqual(summary.stored, { elasticsearch: 2, neo4j: 2 })
  assert.deepEqual(summary.errors, [{ stage: 'crawl', url: site.url('/missing'), message: 'HTTP 404' }])
})

test('closes connections when the crawl is done', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo, elastic, neo4j } = loadGumo(t)
  await crawlOnce(new Gumo(), site)
  assert.equal(neo4j.openSessions, 0)
  assert.equal(neo4j.closed, neo4j.drivers.length)
  assert.equal(elastic.closed, elastic.clients.length)
})

test('keeps the edge when the parent is written after the child', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/a']), '/a': page('A') })
  const { Gumo, neo4j } = loadGumo(t)
  neo4j.delay = (cypher, params) => params.link === site.url('/') ? 200 : 0
  await crawlOnce(new Gumo(), site)
  assert.deepEqual(neo4j.edges, [
    { from: site.url('/'), type: 'links_to', to: site.url('/a') },
    { from: site.url('/a'), type: 'links_from', to: site.url('/') }
  ])
  assert.deepEqual(neo4j.nodes.map((node) => node.title).sort(), ['A', 'Home'])
})

test('crawling again updates pages and does not duplicate edges', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/a']), '/a': page('Old title') })
  const { Gumo, neo4j } = loadGumo(t)
  const gumo = new Gumo()
  await crawlOnce(gumo, site)
  site.routes['/a'] = page('New title')
  const summary = await crawlOnce(gumo, site)
  assert.deepEqual(summary.errors, [])
  assert.equal(neo4j.edges.length, 2)
  assert.deepEqual(neo4j.nodes.map((node) => node.title).sort(), ['Home', 'New title'])
})

test('does not follow links on another site that mentions the start url', limit, async (t) => {
  const site = await startSite(t, { '/deep': page('Deep') })
  const lookalike = '/?next=' + site.url()
  site.routes['/'] = page('Home', [site.otherHostUrl(lookalike)])
  site.routes[lookalike] = page('Other', ['/deep'])
  const { Gumo } = loadGumo(t)
  await crawlOnce(new Gumo(), site)
  assert.deepEqual(site.paths(), ['/'])
})

test('follows links on the whole host when starting from a sub-path', limit, async (t) => {
  const site = await startSite(t, {
    '/docs/': page('Docs', ['/blog']),
    '/blog': page('Blog', ['/blog/1']),
    '/blog/1': page('Post')
  })
  const { Gumo } = loadGumo(t)
  await crawlOnce(new Gumo(), site, { url: site.url('/docs/') })
  assert.deepEqual(site.paths(), ['/docs/', '/blog', '/blog/1'])
})

test('saves HTML and JSON files, creating the folders', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo, cwd } = loadGumo(t)
  await crawlOnce(new Gumo(), site, { saveOutputAsHtml: 'Yes', saveOutputAsJson: 'Yes' })
  const [html] = fs.readdirSync(path.join(cwd, 'output/html'))
  const [json] = fs.readdirSync(path.join(cwd, 'output/json'))
  assert.match(html, /^Home-[0-9a-f]{32}\.html$/)
  assert.match(fs.readFileSync(path.join(cwd, 'output/html', html), 'utf8'), /<title>Home/)
  const record = JSON.parse(fs.readFileSync(path.join(cwd, 'output/json', json), 'utf8'))
  assert.equal(record.link, site.url())
  assert.equal(json, `Home-${record.hash}.json`)
})

test('pages with the same title or no title get distinct output files', limit, async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/other-home', '/untitled']),
    '/other-home': page('Home'),
    '/untitled': '<body>No title here</body>'
  })
  const { Gumo, cwd } = loadGumo(t)
  await crawlOnce(new Gumo(), site, { saveOutputAsHtml: 'Yes', saveOutputAsJson: 'Yes' })

  const htmlFiles = fs.readdirSync(path.join(cwd, 'output/html')).sort()
  const jsonFiles = fs.readdirSync(path.join(cwd, 'output/json')).sort()
  assert.equal(htmlFiles.length, 3)
  assert.equal(jsonFiles.length, 3)
  assert.ok(htmlFiles.every((name) => name !== '.html'))
  assert.ok(jsonFiles.every((name) => name !== '.json'))

  const savedLinks = jsonFiles
    .map((name) => JSON.parse(fs.readFileSync(path.join(cwd, 'output/json', name), 'utf8')).link)
    .sort()
  assert.deepEqual(savedLinks, [site.url('/'), site.url('/other-home'), site.url('/untitled')])
})

test('a failed file write is reported and does not crash', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo, elastic } = loadGumo(t, { output: 'a file where the folder should be' })
  const summary = await crawlOnce(new Gumo(), site, { saveOutputAsHtml: 'Yes' })
  assert.equal(summary.errors[0].stage, 'file')
  assert.equal(elastic.docs.size, 1)
})

test('one failed write is reported and the other pages are still stored', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/a']), '/a': page('A') })
  const { Gumo, elastic, neo4j } = loadGumo(t)
  elastic.failOn = (doc) => doc.title === 'A' ? new Error('disk full') : null
  const summary = await crawlOnce(new Gumo(), site)
  assert.deepEqual(summary.stored, { elasticsearch: 1, neo4j: 2 })
  assert.deepEqual(summary.errors, [{ stage: 'elasticsearch', url: site.url('/a'), message: 'disk full' }])
  assert.equal(neo4j.nodes.length, 2)
})

test('an unreachable store is reported once and the other one still works', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/a']), '/a': page('A') })
  const { Gumo, elastic, neo4j } = loadGumo(t)
  neo4j.connectError = new Error('connection refused')
  const summary = await crawlOnce(new Gumo(), site)
  assert.deepEqual(summary.errors, [{ stage: 'neo4j', url: null, message: 'connection refused' }])
  assert.equal(elastic.docs.size, 2)
  assert.equal(neo4j.closed, 1)
})

test('does not crawl when there is nowhere to save pages', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo, elastic, neo4j } = loadGumo(t)
  neo4j.connectError = new Error('connection refused')
  elastic.connectError = new Error('connection refused')
  const summary = await crawlOnce(new Gumo(), site)
  assert.equal(site.hits.length, 0)
  assert.equal(summary.pages, 0)
  assert.equal(summary.errors.length, 2)
})

test('an existing index is not an error', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo, elastic } = loadGumo(t)
  elastic.indices.set('gumo', {})
  const summary = await crawlOnce(new Gumo(), site)
  assert.deepEqual(summary.errors, [])
})

test('two instances do not share settings', limit, async (t) => {
  const one = await startSite(t, { '/': page('One') })
  const two = await startSite(t, { '/': page('Two') })
  const { Gumo, elastic } = loadGumo(t)
  const a = new Gumo()
  const b = new Gumo()
  a.configure({ elastic: { index: 'one' }, crawler: { url: one.url(), ...fast } })
  b.configure({ elastic: { index: 'two' }, crawler: { url: two.url(), ...fast } })
  await Promise.all([a.insert(), b.insert()])
  assert.deepEqual([...elastic.docs.values()].map((doc) => [doc.index, doc.title]).sort(), [['one', 'One'], ['two', 'Two']])
})

test('config.json: its settings are used', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo, elastic, neo4j } = loadGumo(t, {
    'config.json': JSON.stringify({
      url: site.url(),
      crawler: './crawler/crawler.js',
      headers: { Cookie: 'a=1' },
      index: 'from-file',
      neo4j: { url: 'neo4j://file.test', auth: { user: 'u', password: 'p' } }
    })
  })
  const gumo = new Gumo()
  gumo.configure()
  await gumo.insert()
  assert.equal([...elastic.docs.values()][0].index, 'from-file')
  assert.equal(neo4j.drivers[0].url, 'neo4j://file.test')
  assert.equal(site.hit('/').headers.cookie, 'a=1')
})

test('config.json: one that belongs to another tool does not break Gumo', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo } = loadGumo(t, { 'config.json': '{"name":"my-app","crawler":{"bot":true},"headers":"x","neo4j":null}' })
  const summary = await crawlOnce(new Gumo(), site)
  assert.equal(summary.pages, 1)
})

test('keeps writing when the index cannot be created', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo, elastic } = loadGumo(t)
  elastic.createError = new Error('not allowed to create indices')
  const summary = await crawlOnce(new Gumo(), site)
  assert.equal(elastic.docs.size, 1)
  assert.deepEqual(summary.errors, [{ stage: 'elasticsearch', url: null, message: 'not allowed to create indices' }])
})

test('an Elasticsearch user without cluster rights can still write', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo, elastic } = loadGumo(t)
  elastic.connectError = Object.assign(new Error('forbidden'), { meta: { statusCode: 403 } })
  const summary = await crawlOnce(new Gumo(), site)
  assert.equal(summary.stored.elasticsearch, 1)
})

test('does not send an empty Cookie header', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo } = loadGumo(t)
  await crawlOnce(new Gumo(), site)
  assert.equal('cookie' in site.hit('/').headers, false)
})

test('network errors say what went wrong', limit, async (t) => {
  const { Gumo } = loadGumo(t)
  const gumo = new Gumo()
  gumo.configure({ crawler: { url: 'http://127.0.0.1:1/', ...fast } })
  const summary = await gumo.insert()
  assert.equal(summary.pages, 0)
  assert.doesNotMatch(summary.errors[0].message, /^fetch failed$/)
})

test('the defaults are gentle, and falsy settings are respected', (t) => {
  const { Gumo } = loadGumo(t)
  const gumo = new Gumo()
  gumo.configure({})
  const { maxRequestsPerSecond, maxConcurrentRequests, timeout, retries, respectRobotsTxt } = gumo._config
  assert.deepEqual({ maxRequestsPerSecond, maxConcurrentRequests, timeout, retries, respectRobotsTxt },
    { maxRequestsPerSecond: 5, maxConcurrentRequests: 5, timeout: 30000, retries: 2, respectRobotsTxt: true })
  gumo.configure({ crawler: { retries: 0, respectRobotsTxt: false } })
  assert.equal(gumo._config.retries, 0)
  assert.equal(gumo._config.respectRobotsTxt, false)
})

test('config.json in the package matches the built-in defaults', (t) => {
  const { Gumo } = loadGumo(t)
  const { crawler: _path, ...defaults } = new Gumo()._config
  const { crawler: _file, ...file } = require('../config.json')
  assert.deepEqual(file, defaults)
})

test('pages blocked by robots.txt are counted, not reported as errors', limit, async (t) => {
  const site = await startSite(t, {
    '/robots.txt': { headers: { 'content-type': 'text/plain' }, body: 'User-agent: gumo\nDisallow: /no' },
    '/': page('Home', ['/no'])
  })
  const { Gumo } = loadGumo(t)
  const summary = await crawlOnce(new Gumo(), site)
  assert.equal(summary.blockedByRobots, 1)
  assert.deepEqual(summary.errors, [])
  assert.match(site.hit('/').headers['user-agent'], /^gumo\/\d/)
})

test('page ids stay the same as in earlier versions', limit, async (t) => {
  const { Gumo, elastic } = loadGumo(t)
  t.mock.method(globalThis, 'fetch', async (url) => url.endsWith('robots.txt')
    ? new Response('', { status: 404 })
    : new Response(page('Home'), { headers: { 'content-type': 'text/html' } }))
  await crawlOnce(new Gumo(), { url: () => 'https://example.com/' }, {}, allow)
  assert.deepEqual([...elastic.docs.keys()], ['182ccedb33a9e03fbf1079b209da1a31'])
})

test('pages with the same title, no title or a very long title each get their own file', limit, async (t) => {
  const long = '蜘'.repeat(400)
  const site = await startSite(t, {
    '/': page('Home', ['/a', '/b', '/c', '/d']),
    '/a': page('Home'),
    '/b': page(''),
    '/c': page(''),
    '/d': page(long)
  })
  const { Gumo, cwd } = loadGumo(t)
  const summary = await crawlOnce(new Gumo(), site, { saveOutputAsHtml: 'Yes', saveOutputAsJson: 'Yes' })
  assert.deepEqual(summary.errors, [])
  for (const type of ['html', 'json']) {
    const files = fs.readdirSync(path.join(cwd, 'output', type))
    assert.equal(files.length, 5)
    assert.equal(files.filter((name) => name.startsWith('Home-')).length, 2)
    assert.equal(files.filter((name) => /^[0-9a-f]{32}\./.test(name)).length, 2)
  }
})

test('crawler.userAgent is sent with every request and used for robots.txt', limit, async (t) => {
  const site = await startSite(t, {
    '/robots.txt': { headers: { 'content-type': 'text/plain' }, body: 'User-agent: gumo\nDisallow: /\n\nUser-agent: my-bot\nDisallow: /no' },
    '/': page('Home', ['/a', '/no']),
    '/a': page('A')
  })
  const { Gumo } = loadGumo(t)
  const summary = await crawlOnce(new Gumo(), site, { userAgent: 'my-bot/1.0' })
  assert.equal(summary.pages, 2)
  assert.equal(summary.blockedByRobots, 1)
  assert.deepEqual(site.hits.map((hit) => hit.headers['user-agent']), ['my-bot/1.0', 'my-bot/1.0', 'my-bot/1.0'])
})

test('passes Elasticsearch logins to the client, and nothing when there is none', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo, elastic } = loadGumo(t)
  for (const login of [{}, { apiKey: 'key' }, { user: 'u', password: 'p' }, { apiKey: 'key', user: 'u', password: 'p' }]) {
    const gumo = new Gumo()
    gumo.configure({ elastic: login })
    await crawlOnce(gumo, site)
  }
  assert.deepEqual(elastic.clients.map((options) => options.auth),
    [undefined, { apiKey: 'key' }, { username: 'u', password: 'p' }, { apiKey: 'key' }])
  assert.equal('auth' in elastic.clients[0], false)
})

test('a start URL without a slash at the end is the same page as the one with it', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/']) })
  const { Gumo, elastic } = loadGumo(t)
  await crawlOnce(new Gumo(), site, { url: `${site.url('')}#top` })
  assert.deepEqual([...elastic.docs.values()].map((doc) => doc.link), [site.url('/')])
  assert.deepEqual(site.paths(), ['/'])
})

test('does not request pages on other sites', limit, async (t) => {
  const site = await startSite(t, { '/away': page('Away') })
  site.routes['/'] = page('Home', [site.otherHostUrl('/away'), site.otherHostUrl('/broken')])
  const { Gumo } = loadGumo(t)
  const summary = await crawlOnce(new Gumo(), site)
  assert.deepEqual(site.paths(), ['/'])
  assert.deepEqual(summary.errors, [])
})

for (const [from, to] of [['example.com', 'www.example.com'], ['www.example.com', 'example.com']]) {
  test(`follows a start URL that redirects from ${from} to ${to}`, limit, async (t) => {
    const pages = { [`https://${to}/`]: page('Home', ['/a']), [`https://${to}/a`]: page('A') }
    const { Gumo, elastic } = loadGumo(t)
    const seen = []
    t.mock.method(globalThis, 'fetch', async (url, { headers }) => {
      seen.push([url, headers.Cookie])
      if (url === `https://${from}/`) return new Response(null, { status: 301, headers: { location: `https://${to}/` } })
      return new Response(pages[url] ?? '', { status: pages[url] ? 200 : 404, headers: { 'content-type': 'text/html' } })
    })
    const summary = await crawlOnce(new Gumo(), { url: () => `https://${from}` }, { Cookie: 'a=1' }, allow)
    assert.deepEqual(summary.errors, [])
    assert.deepEqual([...elastic.docs.values()].map((doc) => doc.link), [`https://${to}/`, `https://${to}/a`])
    // The cookie was given for one host, so it stays there.
    assert.deepEqual(seen.filter(([, cookie]) => cookie).map(([url]) => url), [`https://${from}/`])
  })
}

test('says so when the start URL redirects to another site', limit, async (t) => {
  const site = await startSite(t, { '/x': page('Away') })
  site.routes['/'] = { status: 301, headers: { location: site.otherHostUrl('/x') } }
  const { Gumo } = loadGumo(t)
  const summary = await crawlOnce(new Gumo(), site, {}, allow)
  assert.equal(summary.pages, 0)
  assert.match(summary.errors[0].message, /Redirects to another site.*localhost/)
})

test('files that are not HTML are stored without text, and not saved as HTML', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/f.pdf']), '/f.pdf': { headers: { 'content-type': 'application/pdf' }, body: '%PDF' } })
  const { Gumo, elastic, cwd } = loadGumo(t)
  const summary = await crawlOnce(new Gumo(), site, { saveOutputAsHtml: 'Yes' })
  assert.deepEqual(summary.stored, { elasticsearch: 2, neo4j: 2 })
  const file = [...elastic.docs.values()].find((doc) => doc.link === site.url('/f.pdf'))
  assert.equal(file.dump, '')
  assert.equal(fs.readdirSync(path.join(cwd, 'output/html')).length, 1)
})

test('settings that make no sense are refused before anything is requested', (t) => {
  const { Gumo } = loadGumo(t)
  const insert = (crawler) => () => {
    const gumo = new Gumo()
    gumo.configure({ crawler: { url: 'https://example.com', ...crawler } })
    gumo.insert()
  }
  assert.throws(insert({ url: 'localhost:3000' }), /must start with http/)
  assert.throws(insert({ url: 'ftp://example.com' }), /must start with http/)
  for (const key of ['maxRequestsPerSecond', 'maxConcurrentRequests', 'timeout', 'depth', 'retries']) {
    assert.throws(insert({ [key]: -1 }), new RegExp(`crawler.${key} must be a number`))
    assert.throws(insert({ [key]: 'fast' }), new RegExp(`crawler.${key} must be a number`))
  }
  assert.throws(insert({ timeout: 0 }), /crawler.timeout must be a number above 0/)
})

test('stores the encoding of a page and where it came from', limit, async (t) => {
  const { undeclared } = require('./helpers/encodings.json')
  const [, { text, base64 }] = undeclared['windows-1251']
  const site = await startSite(t, {
    '/': page('Home', ['/ru', '/kr', '/f.pdf']),
    '/ru': { body: Buffer.from(base64, 'base64') },
    '/kr': { headers: { 'content-type': 'text/html; charset=iso-2022-kr' }, body: 'x' },
    '/f.pdf': { headers: { 'content-type': 'application/pdf' }, body: '%PDF' }
  })
  const { Gumo, elastic } = loadGumo(t)
  const summary = await crawlOnce(new Gumo(), site)
  const docs = Object.fromEntries([...elastic.docs.values()].map((doc) => [new URL(doc.link).pathname, doc]))
  assert.equal(docs['/ru'].dump, text)
  assert.deepEqual([docs['/ru'].charset, docs['/ru'].charsetSource], ['windows-1251', 'detected'])
  assert.deepEqual([docs['/'].charset, docs['/'].charsetSource], ['utf-8', 'default'])
  assert.equal('charset' in docs['/f.pdf'], false)
  assert.equal(summary.errors.length, 1)
  assert.match(summary.errors[0].message, /iso-2022-kr is not supported/)

  const { Gumo: Again, elastic: second } = loadGumo(t)
  await crawlOnce(new Again(), site, { url: site.url('/ru'), defaultEncoding: 'KOI8-R' })
  assert.deepEqual([...second.docs.values()].map((doc) => [doc.charset, doc.charsetSource]), [['koi8-r', 'default']])
})

test('an unknown defaultEncoding is refused', (t) => {
  const { Gumo } = loadGumo(t)
  for (const defaultEncoding of ['klingon', 'utf-7', 5]) {
    const gumo = new Gumo()
    gumo.configure({ crawler: { url: 'https://example.com', defaultEncoding } })
    assert.throws(() => gumo.insert(), /defaultEncoding is not an encoding/)
  }
})

test('stores the declared language and the type of each page', limit, async (t) => {
  const site = await startSite(t, {
    '/': `<html lang="de-AT">${page('Home', ['/header', '/both', '/many', '/bad', '/f.pdf'])}`,
    '/header': { headers: { 'content-language': 'pt_BR', 'content-type': 'Text/HTML; charset=utf-8' }, body: 'x' },
    '/both': { headers: { 'content-language': 'fr' }, body: '<html lang="nb">x' },
    '/many': { headers: { 'content-language': 'fr, de' }, body: 'x' },
    '/bad': '<html lang="not a language">x',
    '/f.pdf': { headers: { 'content-type': 'application/pdf' }, body: '%PDF' }
  })
  const { Gumo, elastic } = loadGumo(t)
  await crawlOnce(new Gumo(), site)
  const docs = Object.fromEntries([...elastic.docs.values()].map((doc) => [new URL(doc.link).pathname, [doc.language, doc.contentType]]))
  assert.deepEqual(docs, {
    '/': ['de', 'text/html'], '/header': ['pt', 'text/html'], '/both': ['no', 'text/html'], '/many': [undefined, 'text/html'],
    '/bad': [undefined, 'text/html'], '/f.pdf': [undefined, 'application/pdf']
  })
})

test('attachments: files are downloaded only when asked, and not when too large', limit, async (t) => {
  const pdf = { headers: { 'content-type': 'application/pdf' } }
  const site = await startSite(t, {
    '/': page('Home', ['/small.pdf', '/big.pdf', '/video']),
    '/small.pdf': { ...pdf, body: '%PDF small' },
    '/big.pdf': { ...pdf, body: '%PDF'.repeat(100) },
    '/video': { headers: { 'content-type': 'video/mp4' }, body: 'movie' }
  })
  for (const attachments of [false, true]) {
    const { Gumo, elastic } = loadGumo(t)
    const gumo = new Gumo()
    gumo.configure({ elastic: { attachments, maxAttachmentBytes: 100 } })
    const summary = await crawlOnce(gumo, site)
    assert.equal(summary.stored.elasticsearch, 4)
    const data = Object.fromEntries([...elastic.docs.values()].map((doc) => [new URL(doc.link).pathname, doc.data]))
    assert.deepEqual(data, { '/': undefined, '/big.pdf': undefined, '/video': undefined, '/small.pdf': attachments ? Buffer.from('%PDF small').toString('base64') : undefined })
    assert.deepEqual(summary.errors.map((error) => error.message), attachments ? ['File is larger than 100 bytes (elastic.maxAttachmentBytes), so it is stored without its text'] : [])
  }
})

test('the crawl waits while the databases are too slow, so the memory stays limited', { timeout: 20000 }, async (t) => {
  const size = 4 * 1024 * 1024
  const names = Array.from({ length: 60 }, (_, i) => `/${i}`)
  const site = await startSite(t, { '/': page('Home', names) })
  for (const name of names) site.routes[name] = `<title>${name}</title>${'a'.repeat(size)}`
  const { Gumo, elastic } = loadGumo(t)
  let release
  const blocked = new Promise((resolve) => { release = resolve })
  const { Client } = require('@elastic/elasticsearch')
  t.mock.method(Client.prototype, 'ping', async function () {
    const { bulk } = this.helpers
    this.helpers.bulk = async (options) => { await blocked; return bulk(options) }
  })
  const done = crawlOnce(new Gumo(), site)
  await new Promise((resolve) => setTimeout(resolve, 3000))
  const read = site.paths().length
  assert.ok(read < 30, `${read} pages of 4 MB were read while nothing could be stored`)
  release()
  const summary = await done
  assert.equal(summary.stored.elasticsearch, 61)
  assert.equal(elastic.docs.size, 61)
})

test('wrong elastic settings are refused before anything is requested', (t) => {
  const { Gumo } = loadGumo(t)
  for (const [key, ...values] of [['pipeline', 1], ['semantic', 'x'.slice(1), 1], ['attachments', 'Yes'], ['maxAttachmentBytes', 0, 1.5], ['purge', 'yes', true], ['purgeLimit', 20, -1, '0.2']]) {
    for (const value of values) {
      const gumo = new Gumo()
      gumo.configure({ elastic: { [key]: value }, crawler: { url: 'https://example.com' } })
      assert.throws(() => gumo.insert(), new RegExp(`elastic\\.${key} must be`), `${key} ${value}`)
    }
  }
})

test('semantic search comes with a warning about license and cost', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo } = loadGumo(t)
  const gumo = new Gumo()
  gumo.configure({ elastic: { semantic: true } })
  await crawlOnce(gumo, site)
  assert.match(console.error.mock.calls[0].arguments[0], /license.*cost money/)
})
