const test = require('node:test')
const assert = require('node:assert/strict')
const { page, startSite } = require('./helpers/site.js')
const { loadGumo, waitFor } = require('./helpers/load-gumo.js')

const fast = { maxRequestsPerSecond: 200, maxConcurrentRequests: 5 }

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
