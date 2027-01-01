const test = require('node:test')
const assert = require('node:assert/strict')
const { createHash } = require('node:crypto')
const { page } = require('./helpers/site.js')
const { openSite } = require('./helpers/crawl-site.js')
const { createDuplicates } = require('../libs/duplicates.js')
const { createParamFilter } = require('../libs/urls.js')

const limit = { timeout: 8000 }
const withCanonical = (title, href, text = title) => `<title>${title}</title><link rel="canonical" href="${href}">${text}`

test('removes only the named parameters, and leaves the rest of the address as it was', () => {
  const clean = createParamFilter(['utm_*', 'fbclid', 'a.b'])
  const cases = {
    'https://a.test/?utm_source=x': 'https://a.test/',
    'https://a.test/p?a=1&utm_source=x&b=%20&fbclid=2#top': 'https://a.test/p?a=1&b=%20#top',
    'https://a.test/?UTM_source=x&my_utm_x=1&fbclid2=1&aXb=1': 'https://a.test/?UTM_source=x&my_utm_x=1&fbclid2=1&aXb=1',
    'https://a.test/?utm%5Fid=1&a.b': 'https://a.test/',
    'https://a.test/?%=1': 'https://a.test/?%=1',
    'https://a.test/#?utm_source=x': 'https://a.test/#?utm_source=x',
    'https://a.test/?': 'https://a.test/?'
  }
  for (const [url, expected] of Object.entries(cases)) assert.equal(clean(url), expected)
  assert.equal(createParamFilter([])('https://a.test/?fbclid=1'), 'https://a.test/?fbclid=1')
})

test('ignoreParams: an address with tracking parameters is requested and stored once', limit, async (t) => {
  const routes = { '/': page('Home', ['/a?utm_source=x', '/a?utm_source=y', '/a', '/a?id=1&fbclid=2']), '/a': page('A'), '/a?id=1': page('A1') }
  for (const path of ['/a?utm_source=x', '/a?utm_source=y', '/a?id=1&fbclid=2']) routes[path] = page('tracked')
  const { crawl, site } = await openSite(t, routes)
  const { docs } = await crawl({ crawler: { ignoreParams: ['utm_*', 'fbclid'] } })
  assert.deepEqual(Object.keys(docs).sort(), ['/', '/a', '/a?id=1'])
  assert.deepEqual(site.paths().sort(), ['/', '/a', '/a?id=1'])
})

test('deduplicate off (default): every address is its own page', limit, async (t) => {
  const { crawl } = await openSite(t, { '/': page('Home', ['/a', '/a?x=1']), '/a': withCanonical('A', '/a'), '/a?x=1': withCanonical('A', '/a') })
  const { docs, summary } = await crawl()
  assert.deepEqual(Object.keys(docs).sort(), ['/', '/a', '/a?x=1'])
  assert.equal('duplicates' in summary, false)
})

test('deduplicate: pages with the same canonical address are stored once, with the others as aliases', limit, async (t) => {
  const { crawl, site, neo4j } = await openSite(t, {
    '/': page('Home', ['/a?x=1', '/a?x=2', '/a']),
    '/a?x=1': withCanonical('A', '/a', '<a href="/child">one</a>'),
    '/a?x=2': withCanonical('A', '/a#part', 'two'),
    '/a': withCanonical('A', '/a', 'three'),
    '/child': page('Child')
  })
  const { docs, summary } = await crawl({ crawler: { deduplicate: true, maxConcurrentRequests: 1 } })
  assert.deepEqual(Object.keys(docs).sort(), ['/', '/a', '/child'])
  assert.equal(summary.duplicates, 2)
  assert.deepEqual(docs['/a'].aliases.sort(), [site.url('/a?x=1'), site.url('/a?x=2')])
  assert.equal(docs['/a'].hash, createHash('md5').update(site.url('/a')).digest('hex'))
  // The child was found on an address that is not stored, so it is linked to the one that is.
  assert.equal(docs['/child'].parent, site.url('/a'))
  assert.deepEqual(neo4j.nodes.map(({ link }) => new URL(link).pathname + new URL(link).search).sort(), ['/', '/a', '/child'])
  assert.deepEqual(neo4j.nodes.find(({ link }) => link === site.url('/a')).aliases.sort(), [site.url('/a?x=1'), site.url('/a?x=2')])
})

test('deduplicate: the same text is merged only when the addresses differ after the "?"', limit, async (t) => {
  const { crawl } = await openSite(t, {
    '/': page('Home', ['/a?s=1', '/a?s=2', '/a?s=3', '/b', '/c']),
    '/a?s=1': '<title>A</title>same', '/a?s=2': '<title>A</title>same', '/a?s=3': '<title>A</title>same!',
    '/b': '<title>A</title>same', '/c': '<title>A</title>same'
  })
  const { docs, summary } = await crawl({ crawler: { deduplicate: true, maxConcurrentRequests: 1 } })
  assert.deepEqual(Object.keys(docs).sort(), ['/', '/a?s=1', '/a?s=3', '/b', '/c'])
  assert.equal(summary.duplicates, 1)
})

test('deduplicate: a canonical address on another site, or the start page by mistake, is ignored', () => {
  const duplicates = createDuplicates((url) => new URL(url).hostname === 'a.test')
  const check = (link, canonical) => duplicates.check({ link, canonical, title: link, dump: link }).address
  assert.equal(check('https://a.test/x', 'https://b.test/x'), 'https://a.test/x')
  assert.equal(check('https://a.test/y', 'https://a.test/'), 'https://a.test/y')
  assert.equal(check('https://a.test/index.html', '/'), 'https://a.test/')
  assert.equal(check('https://a.test/?ref=1', '/'), 'https://a.test/')
  assert.equal(check('https://a.test/z', 'javascript:alert(1)'), 'https://a.test/z')
  assert.equal(check('https://a.test/w', 'http://['), 'https://a.test/w')
})

test('deduplicate: pages without text, such as images, are never merged', limit, async (t) => {
  const image = { headers: { 'content-type': 'image/png' }, body: 'x' }
  const { crawl } = await openSite(t, { '/': page('Home', ['/i?n=1', '/i?n=2']), '/i?n=1': image, '/i?n=2': image })
  assert.equal(Object.keys((await crawl({ crawler: { deduplicate: true } })).docs).length, 3)
})

test('deduplicate: when storing a page fails, its next copy is stored', limit, async (t) => {
  const { crawl, elastic } = await openSite(t, {
    '/': page('Home', ['/a?x=1', '/a?x=2']),
    '/a?x=1': withCanonical('First', '/a'),
    '/a?x=2': { body: withCanonical('Second', '/a'), delay: 50 }
  })
  elastic.failOn = (doc) => doc.title === 'First' ? new Error('disk full') : null
  const { docs, summary } = await crawl({ crawler: { deduplicate: true } })
  assert.equal(summary.errors.length, 1)
  assert.equal(docs['/a']?.title, 'Second')
  assert.equal(summary.duplicates, 0)
})
