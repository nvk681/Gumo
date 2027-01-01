const test = require('node:test')
const assert = require('node:assert/strict')
const { page, startSite } = require('./helpers/site.js')
const { loadGumo } = require('./helpers/load-gumo.js')

const limit = { timeout: 8000 }
const crawler = { maxRequestsPerSecond: 200, retries: 0, timeout: 300 }

// Crawls a site with ten pages, then lets change() alter the site and crawls again with the given settings.
async function crawlTwice (t, change, elastic, { more = {}, before = () => {} } = {}) {
  const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i']
  const site = await startSite(t, { '/': page('Home', names.map((name) => `/${name}`)) })
  for (const name of names) site.routes[`/${name}`] = page(name)
  const loaded = loadGumo(t)
  const crawl = (options, extra) => {
    const gumo = new loaded.Gumo()
    gumo.configure({ elastic: options, crawler: { url: site.url(), ...crawler, ...extra } })
    return gumo.insert()
  }
  const first = await crawl({})
  assert.equal(first.pages, 10)
  assert.equal('purge' in first, false)
  change(site)
  before(loaded)
  const summary = await crawl(elastic, more)
  const paths = (links) => links.map((link) => new URL(link).pathname).sort()
  return {
    site,
    summary,
    gone: paths(summary.purge?.gone ?? []),
    docs: paths([...loaded.elastic.docs.values()].map((doc) => doc.link)),
    nodes: paths(loaded.neo4j.nodes.map((node) => node.link))
  }
}
const removeA = (site) => { delete site.routes['/a'] }
const unlinkA = (site) => { site.routes['/'] = page('Home', ['/b']); delete site.routes['/a'] }

test('off (default): deleted pages stay, as before', limit, async (t) => {
  const { docs, summary } = await crawlTwice(t, removeA, {})
  assert.ok(docs.includes('/a'))
  assert.equal('purge' in summary, false)
})

test('report: names deleted pages and removes nothing', limit, async (t) => {
  const { gone, docs, nodes, summary } = await crawlTwice(t, removeA, { purge: 'report' })
  assert.deepEqual(gone, ['/a'])
  assert.equal(docs.length, 10)
  assert.equal(nodes.length, 10)
  assert.deepEqual(summary.purge.removed, { elasticsearch: 0, neo4j: 0 })
})

test('delete: removes them from both databases, also when nothing links to them any more', limit, async (t) => {
  for (const change of [removeA, unlinkA, (site) => { site.routes['/a'] = { status: 410 } }]) {
    const { gone, docs, nodes, summary } = await crawlTwice(t, change, { purge: 'delete' })
    assert.deepEqual(gone, ['/a'])
    assert.equal(docs.length, 9)
    assert.equal(nodes.length, 9)
    assert.deepEqual(summary.purge.removed, { elasticsearch: 1, neo4j: 1 })
  }
})

test('delete: keeps every page that is not clearly gone', limit, async (t) => {
  const { gone, docs, site } = await crawlTwice(t, (site) => {
    site.routes['/'] = page('Home', ['/h']) // the others are no longer linked
    site.routes['/a'] = { status: 500 }
    site.routes['/b'] = { status: 503 }
    site.routes['/c'] = () => {} // never answers
    site.routes['/d'] = { status: 403 }
    site.routes['/e'] = { status: 302, headers: { location: '/missing' } } // the target is gone, not the page
    site.routes['/f'] = (req) => req.socket.destroy()
    site.routes['/robots.txt'] = { headers: { 'content-type': 'text/plain' }, body: 'User-agent: *\nDisallow: /g' }
    delete site.routes['/g']
  }, { purge: 'delete', purgeLimit: 1 })
  assert.deepEqual(gone, [])
  assert.equal(docs.length, 10)
  assert.ok(site.hit('/i'))
})

test('delete: a smaller depth or a list of allowed pages removes nothing', limit, async (t) => {
  for (const more of [{ depth: 1 }, { blackList: ['/a', '/b'] }]) {
    const { docs, gone } = await crawlTwice(t, () => {}, { purge: 'delete', purgeLimit: 1 }, { more })
    assert.deepEqual(gone, [])
    assert.equal(docs.length, 10)
  }
})

test('delete: never when the start page cannot be read', limit, async (t) => {
  const { docs, summary } = await crawlTwice(t, (site) => { for (const path of Object.keys(site.routes)) delete site.routes[path] }, { purge: 'delete', purgeLimit: 1 })
  assert.equal(docs.length, 10)
  assert.match(summary.errors.at(-1).message, /not looked for, because no page could be read/)
})

test('delete: refuses when too many pages would go, unless the limit is raised', limit, async (t) => {
  const removeThree = (site) => { for (const path of ['/a', '/b', '/c']) delete site.routes[path] }
  const refused = await crawlTwice(t, removeThree, { purge: 'delete' })
  assert.equal(refused.docs.length, 10)
  assert.equal(refused.nodes.length, 10)
  assert.match(refused.summary.errors.at(-1).message, /3 of 10 stored pages are gone \(30%\).*purgeLimit allows \(20%\)/)
  const allowed = await crawlTwice(t, removeThree, { purge: 'delete', purgeLimit: 0.3 })
  assert.equal(allowed.docs.length, 7)
})

test('delete: nothing when Neo4j cannot be reached or fails, so both stay in step', limit, async (t) => {
  const offline = await crawlTwice(t, removeA, { purge: 'delete' }, { before: ({ neo4j }) => { neo4j.connectError = new Error('down') } })
  assert.equal(offline.docs.length, 10)
  assert.match(offline.summary.errors.at(-1).message, /because neo4j cannot be used/)
  const failing = await crawlTwice(t, removeA, { purge: 'delete' }, { before: ({ neo4j }) => { neo4j.failOn = (cypher) => cypher.includes('DELETE') ? new Error('locked') : null } })
  assert.equal(failing.docs.length, 10)
  assert.match(failing.summary.errors.at(-1).message, /locked/)
})

test('pages of other sites in the same index are not touched', limit, async (t) => {
  const { docs } = await crawlTwice(t, removeA, { purge: 'delete' }, {
    before: ({ elastic }) => {
      for (const link of ['http://127.0.0.1:1/a', 'https://other.test/a']) elastic.docs.set(link, { index: 'gumo', link })
    }
  })
  assert.equal(docs.filter((path) => path === '/a').length, 2)
})
