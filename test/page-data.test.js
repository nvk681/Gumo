const test = require('node:test')
const assert = require('node:assert/strict')
const { page } = require('./helpers/site.js')
const { openSite } = require('./helpers/crawl-site.js')
const { parseHtml } = require('../libs/html.js')
const { readRobotsTags } = require('../libs/robots.js')

const limit = { timeout: 8000 }

test('reads robots tags and the X-Robots-Tag header', () => {
  const meta = (content, name = 'robots') => [{ name, content }]
  const cases = [
    [[], undefined, false, false],
    [meta('noindex'), undefined, true, false],
    [meta('index, NOFOLLOW'), undefined, false, true],
    [meta('none'), undefined, true, true],
    [meta('noindex', 'gumo'), undefined, true, false],
    [meta('noindex', 'googlebot'), undefined, false, false],
    [meta('noindexing, max-snippet:-1'), undefined, false, false],
    [[], 'noindex, nofollow', true, true],
    [[], 'googlebot: noindex, nofollow', false, false],
    [[], 'googlebot: noindex, gumo: nofollow', false, true],
    [[], 'Gumo: none', true, true],
    [[], 'unavailable_after: 25 Jun 2010 15:00:00 PST, noindex', true, false],
    [[], 'max-snippet: 5, nofollow', false, true]
  ]
  for (const [tags, header, noindex, nofollow] of cases) assert.deepEqual(readRobotsTags(tags, header, 'Gumo'), { noindex, nofollow }, JSON.stringify([tags, header]))
})

const tagged = {
  '/': page('Home', ['/noindex', '/nofollow', '/header', '/rel']),
  '/noindex': `<meta name="robots" content="noindex">${page('No', ['/from-noindex'])}`,
  '/nofollow': `<meta name="robots" content="nofollow">${page('Nofollow', ['/from-nofollow'])}`,
  '/header': { headers: { 'x-robots-tag': 'noindex, nofollow' }, body: page('Header', ['/from-header']) },
  '/rel': '<a rel="external nofollow" href="/from-rel">x</a><a rel="nofollower" href="/followed">y</a>',
  '/from-noindex': page('1'), '/from-nofollow': page('2'), '/from-header': page('3'), '/from-rel': page('4'), '/followed': page('5')
}

test('respectMetaRobots off (default): tags change nothing', limit, async (t) => {
  const { crawl } = await openSite(t, tagged)
  const { docs, summary } = await crawl()
  assert.equal(Object.keys(docs).length, 10)
  assert.equal('notIndexed' in summary, false)
})

test('respectMetaRobots: noindex is not stored, nofollow is not followed', limit, async (t) => {
  const { crawl, site, cwd } = await openSite(t, tagged)
  const { docs, summary } = await crawl({ crawler: { respectMetaRobots: true, saveOutputAsJson: 'Yes' } })
  assert.deepEqual(Object.keys(docs).sort(), ['/', '/followed', '/from-noindex', '/nofollow', '/rel'])
  assert.equal(summary.notIndexed, 2)
  assert.equal(summary.pages, 7)
  for (const path of ['/from-nofollow', '/from-header', '/from-rel']) assert.equal(site.hit(path), undefined, path)
  assert.equal(require('node:fs').readdirSync(`${cwd}/output/json`).length, 5)
})

test('stores status, time, canonical address, Open Graph, JSON-LD, headings and dates', limit, async (t) => {
  const { crawl, site } = await openSite(t, {
    '/': `<link rel="stylesheet canonical" href="/main"><link rel="canonical" href="/second">
      <meta property="og:title" content="OG"><meta property="og:title" content="Later"><meta property="og:image" content="/i.png">
      <meta property="og:constructor" content="x"><meta property="article:published_time" content="2026-01-02T03:04:05+01:00">
      <script type="application/ld+json">{"@type":"Article","dateModified":"2026-02-03","name":"<b>"}</script>
      <script type="application/ld+json">{ broken</script><script type="application/ld+json">5</script>
      <h1>One <b>bold</b></h1><h2> </h2><h3>Three</h3>`
  })
  const before = Date.now()
  const doc = (await crawl()).docs['/']
  assert.equal(doc.status, 200)
  assert.ok(Date.parse(doc.crawledAt) >= before && Date.parse(doc.crawledAt) <= Date.now())
  assert.equal(doc.canonical, site.url('/main'))
  assert.deepEqual(doc.openGraph, { title: 'OG', image: '/i.png' })
  assert.deepEqual(doc.jsonLd, [{ '@type': 'Article', dateModified: '2026-02-03', name: '<b>' }])
  assert.deepEqual(doc.headings, [{ level: 1, text: 'One bold' }, { level: 3, text: 'Three' }])
  assert.equal(doc.publishedAt, '2026-01-02T02:04:05.000Z')
  assert.equal(doc.modifiedAt, '2026-02-03T00:00:00.000Z')
})

test('a page without such data has no empty fields for it', limit, async (t) => {
  const doc = (await (await openSite(t, { '/': 'plain' })).crawl()).docs['/']
  assert.deepEqual(Object.keys(doc).sort(), ['charset', 'charsetSource', 'contentType', 'crawledAt', 'dump', 'hash', 'index', 'link', 'meta', 'parent', 'status', 'title'])
})

test('hostile page data is limited', () => {
  const ld = (value) => `<script type="application/ld+json">${value}</script>`
  assert.deepEqual(parseHtml(ld('[' .repeat(5000) + ']'.repeat(5000))).jsonLd, [])
  assert.equal(parseHtml(ld('['.repeat(15) + ']'.repeat(15))).jsonLd.length, 1)
  assert.deepEqual(parseHtml(ld('['.repeat(16) + ']'.repeat(16))).jsonLd, [])
  assert.deepEqual(parseHtml(ld(JSON.stringify({ a: 'x'.repeat(200000) }))).jsonLd, [])
  assert.equal(parseHtml(ld('{"a":1}').repeat(500)).jsonLd.length, 20)
  assert.equal(parseHtml('<h2>x</h2>'.repeat(1000)).headings.length, 200)
  assert.equal(parseHtml(`<h2>${'x'.repeat(9999)}</h2>`).headings[0].text.length, 500)
  assert.equal(parseHtml('<meta property="article:published_time" content="soon">').publishedAt, undefined)
  assert.equal(parseHtml('<meta property="article:published_time" content="999999-99-99">').publishedAt, undefined)
  const proto = parseHtml(ld('{"__proto__":{"polluted":1}}'))
  assert.equal({}.polluted, undefined)
  assert.equal(proto.jsonLd.length, 1)
})

test('hidden text is also removed from headings, Open Graph and JSON-LD', () => {
  const html = '<h1>a\u200Bb<span hidden>secret</span></h1><meta property="og:title" content="a\u200Bb"><script type="application/ld+json">{"name":"a\u200Bb"}</script>'
  const { headings, openGraph, jsonLd } = parseHtml(html, { hiddenText: 'remove' })
  assert.deepEqual([headings[0].text, openGraph.title, jsonLd[0].name], ['ab', 'ab', 'ab'])
})
