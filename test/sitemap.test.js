const test = require('node:test')
const assert = require('node:assert/strict')
const { gzipSync } = require('node:zlib')
const { page } = require('./helpers/site.js')
const { openSite } = require('./helpers/crawl-site.js')
const { parseSitemap, readSitemaps } = require('../libs/sitemap.js')

const limit = { timeout: 8000 }
const xml = (body) => ({ headers: { 'content-type': 'application/xml' }, body })
const urlset = (...urls) => `<?xml version="1.0"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((url) => `<url><loc>${url}</loc></url>`).join('')}</urlset>`
const index = (...urls) => `<sitemapindex>${urls.map((url) => `<sitemap><loc> ${url} </loc></sitemap>`).join('')}</sitemapindex>`
const robots = (body) => ({ headers: { 'content-type': 'text/plain' }, body })

test('reads the addresses of pages and of other sitemaps', () => {
  const found = parseSitemap(`\uFEFF<?xml version="1.0"?>
    <urlset xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
      <url><loc>https://a.test/?a=1&amp;b=2</loc><image:image><image:loc>https://a.test/i.png</image:loc></image:image></url>
      <url><loc><![CDATA[https://a.test/cdata]]></loc></url><url><loc> </loc></url>
    </urlset>`)
  assert.deepEqual(found, { sitemaps: [], urls: ['https://a.test/?a=1&b=2', 'https://a.test/cdata'] })
  assert.deepEqual(parseSitemap(index('https://a.test/1.xml')), { sitemaps: ['https://a.test/1.xml'], urls: [] })
  assert.deepEqual(parseSitemap('https://a.test/1\r\nhttps://a.test/2\nnot a url\n').urls, ['https://a.test/1', 'https://a.test/2'])
  assert.deepEqual(parseSitemap('<sm:urlset><sm:url><sm:loc>https://a.test/p</sm:loc></sm:url></sm:urlset>').urls, ['https://a.test/p'])
  for (const broken of ['', '<', '<urlset><url><loc>', '</loc></loc>', '{"a":1}']) assert.deepEqual(parseSitemap(broken), { sitemaps: [], urls: [] })
})

test('sitemaps that name each other are read once', limit, async () => {
  const files = { 'https://a.test/sitemap.xml': index('https://a.test/b.xml'), 'https://a.test/b.xml': index('https://a.test/sitemap.xml', '/relative.xml'), 'https://a.test/relative.xml': urlset('https://a.test/p') }
  const asked = []
  const urls = await readSitemaps({
    origin: 'https://a.test',
    listed: [],
    onError: assert.fail,
    fetchFile: async (url) => { asked.push(url); return { status: 200, body: Buffer.from(files[url]), isTooLarge: false } }
  })
  assert.deepEqual(urls, ['https://a.test/p'])
  assert.deepEqual(asked, Object.keys(files))
})

test('off (default): no sitemap is requested', limit, async (t) => {
  const { crawl, site } = await openSite(t, (site) => ({ '/': page('Home'), '/sitemap.xml': xml(urlset(site.url('/lonely'))), '/lonely': page('Lonely') }))
  await crawl()
  assert.deepEqual(site.paths(), ['/'])
})

test('finds pages that nothing links to, also through an index, gzip and robots.txt', limit, async (t) => {
  const { crawl, site } = await openSite(t, (site) => ({
    '/robots.txt': robots(`User-agent: *\nDisallow: /secret\nSitemap: ${site.url('/index.xml')}\nsitemap: ${site.url('/list.txt')}`),
    '/': page('Home', ['/a']),
    '/index.xml': xml(index(site.url('/one.xml'), site.url('/two.xml.gz'))),
    '/one.xml': xml(urlset(site.url('/a'), site.url('/b#part'), site.otherHostUrl('/away'))),
    '/two.xml.gz': { headers: { 'content-type': 'application/gzip' }, body: gzipSync(urlset(site.url('/c'), site.url('/secret'))) },
    '/list.txt': { headers: { 'content-type': 'text/plain' }, body: site.url('/d') },
    '/a': page('A'), '/b': page('B'), '/c': page('C'), '/d': page('D', ['/deeper']), '/deeper': page('Deeper')
  }))
  const { summary, docs } = await crawl({ crawler: { sitemap: true } })
  assert.deepEqual(summary.errors, [])
  assert.equal(summary.blockedByRobots, 1)
  assert.deepEqual(Object.keys(docs).sort(), ['/', '/a', '/b', '/c', '/d', '/deeper'])
  assert.equal(docs['/b'].parent, '')
  assert.equal(site.hits.some(({ path }) => path === '/sitemap.xml' || path === '/away'), false)
})

test('reads /sitemap.xml when robots.txt names none, and does not complain when there is none', limit, async (t) => {
  const { crawl, site } = await openSite(t, (site) => ({ '/': page('Home'), '/sitemap.xml': xml(urlset(site.url('/lonely'))), '/lonely': page('Lonely') }))
  const first = await crawl({ crawler: { sitemap: true, depth: 1 } })
  assert.deepEqual(Object.keys(first.docs).sort(), ['/', '/lonely'])
  delete site.routes['/sitemap.xml']
  assert.deepEqual((await crawl({ crawler: { sitemap: true } })).summary.errors, [])
})

test('a listed sitemap that cannot be read is reported, and the others are still used', limit, async (t) => {
  const { crawl } = await openSite(t, (site) => ({
    '/robots.txt': robots(['/missing.xml', '/broken.gz', '/good.xml'].map((path) => `Sitemap: ${site.url(path)}`).join('\n')),
    '/': page('Home'),
    '/broken.gz': { body: Buffer.from([0x1F, 0x8B, 1, 2, 3]) },
    '/good.xml': xml(urlset(site.url('/a'))),
    '/a': page('A')
  }))
  const { summary, docs } = await crawl({ crawler: { sitemap: true } })
  assert.deepEqual(summary.errors.map(({ url }) => new URL(url).pathname), ['/missing.xml', '/broken.gz'])
  assert.match(summary.errors[0].message, /HTTP 404/)
  assert.ok(docs['/a'])
})

test('a small sitemap that unpacks to more than 50 MB is refused', limit, async (t) => {
  const bomb = gzipSync(Buffer.alloc(60 * 1024 * 1024, ' '))
  const { crawl } = await openSite(t, { '/': page('Home'), '/sitemap.xml': { headers: { 'content-type': 'application/gzip' }, body: bomb } })
  const { summary } = await crawl({ crawler: { sitemap: true } })
  assert.equal(summary.errors.length, 1)
  assert.equal(summary.pages, 1)
})

test('pages of the start page that the sitemap lists too are requested once', limit, async (t) => {
  const { crawl, site } = await openSite(t, (site) => ({ '/': page('Home', ['/a']), '/a': page('A'), '/sitemap.xml': xml(urlset(site.url(), site.url('/a'))) }))
  await crawl({ crawler: { sitemap: true } })
  assert.deepEqual(site.paths().sort(), ['/', '/a', '/sitemap.xml'])
})
