const test = require('node:test')
const assert = require('node:assert/strict')
const { page } = require('./helpers/site.js')
const { openSite } = require('./helpers/crawl-site.js')

const limit = { timeout: 8000 }
const onlyChanged = { crawler: { onlyChanged: true } }

// Answers like a server with a cache: 304 when the page is still the one that the request names.
function cached (title, links, { tag = `"${title}"`, date } = {}) {
  return (req, res) => {
    const same = date ? req.headers['if-modified-since'] === date : req.headers['if-none-match'] === tag
    res.writeHead(same ? 304 : 200, { 'content-type': 'text/html', ...(date ? { 'last-modified': date } : { etag: tag }) })
    res.end(same ? undefined : page(title, links))
  }
}

test('onlyChanged: an unchanged page is not stored again, but its links are followed', limit, async (t) => {
  const { crawl, site, elastic, neo4j } = await openSite(t, {
    '/': cached('Home', ['/a']),
    '/a': cached('A', ['/b'], { date: 'Wed, 21 Oct 2026 07:28:00 GMT' }),
    '/b': cached('Old', [])
  })
  const first = await crawl(onlyChanged)
  assert.equal(first.summary.unchanged, 0)
  const [requests, queries] = [elastic.requests.length, neo4j.queries.length]
  site.routes['/b'] = cached('New', [])
  const { summary, docs } = await crawl(onlyChanged)
  assert.deepEqual([summary.pages, summary.unchanged, summary.stored], [3, 2, { elasticsearch: 1, neo4j: 1 }])
  assert.deepEqual(summary.errors, [])
  assert.equal(docs['/b'].title, 'New')
  assert.equal(docs['/'].title, 'Home')
  assert.equal(elastic.requests.length, requests + 1)
  assert.equal(neo4j.queries.length, queries + 2) // the constraint and the page
})

test('onlyChanged off (default): nothing is asked conditionally and nothing extra is stored', limit, async (t) => {
  const { crawl, site } = await openSite(t, { '/': cached('Home', []) })
  await crawl()
  const { docs, summary } = await crawl()
  assert.ok(site.hits.every(({ headers }) => !('if-none-match' in headers)))
  assert.equal(['etag', 'links', 'lastModified'].some((key) => key in docs['/']), false)
  assert.equal('unchanged' in summary, false)
})

test('onlyChanged: a page stored without it, or without a date or tag, is read in full', limit, async (t) => {
  const { crawl } = await openSite(t, { '/': cached('Home', ['/plain']), '/plain': page('Plain') })
  await crawl()
  assert.equal((await crawl(onlyChanged)).summary.unchanged, 0)
  assert.equal((await crawl(onlyChanged)).summary.unchanged, 1)
})

test('onlyChanged: pages that did not change are not taken for deleted ones', limit, async (t) => {
  const { crawl } = await openSite(t, { '/': cached('Home', ['/a']), '/a': cached('A', []) })
  await crawl(onlyChanged)
  const { summary } = await crawl({ ...onlyChanged, elastic: { purge: 'delete', purgeLimit: 1 } })
  assert.deepEqual(summary.purge, { checked: 0, gone: [], removed: { elasticsearch: 0, neo4j: 0 } })
})

test('onlyChanged: a server that answers 304 without being asked is reported', limit, async (t) => {
  const { crawl } = await openSite(t, { '/': page('Home', ['/odd']), '/odd': { status: 304 } })
  const { summary } = await crawl(onlyChanged)
  assert.deepEqual(summary.errors.map(({ message }) => message), ['HTTP 304'])
})

test('onlyChanged: works when Elasticsearch cannot be reached', limit, async (t) => {
  const { crawl, elastic } = await openSite(t, { '/': cached('Home', []) })
  elastic.connectError = new Error('down')
  const { summary } = await crawl(onlyChanged)
  assert.deepEqual([summary.pages, summary.stored.neo4j], [1, 1])
})
