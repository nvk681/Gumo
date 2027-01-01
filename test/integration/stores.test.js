// Runs Gumo against real databases. Start them with: docker compose up -d --wait
const test = require('node:test')
const assert = require('node:assert/strict')
const neo4j = require('neo4j-driver')
const { Client } = require('@elastic/elasticsearch')
const Gumo = require('../../gumo.js')
const { page, startSite } = require('../helpers/site.js')

test('stores pages and links, and crawling again does not duplicate them', { timeout: 60000 }, async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/a', '/b']),
    '/a': page('A', ['/b']),
    '/b': page('Old title')
  })
  const index = `gumo-test-${process.pid}`
  const elastic = new Client({ node: 'http://localhost:9200' })
  const driver = neo4j.driver('neo4j://localhost', neo4j.auth.basic('neo4j', 'gumo123'))
  const query = async (cypher) => (await driver.executeQuery(cypher, { site: site.url() })).records
  t.after(async () => {
    await query('MATCH (p:Page) WHERE p.link STARTS WITH $site DETACH DELETE p')
    await elastic.indices.delete({ index, ignore_unavailable: true })
    await driver.close()
    await elastic.close()
  })

  const gumo = new Gumo()
  gumo.configure({ elastic: { index }, crawler: { url: site.url(), maxRequestsPerSecond: 50 } })
  const first = await gumo.insert()
  assert.deepEqual(first, { pages: 3, blockedByRobots: 0, stored: { elasticsearch: 3, neo4j: 3 }, errors: [] })

  site.routes['/b'] = page('New title')
  const second = await gumo.insert()
  assert.deepEqual(second.errors, [])

  await elastic.indices.refresh({ index })
  assert.equal((await elastic.count({ index })).count, 3)

  const titles = await query('MATCH (p:Page) WHERE p.link STARTS WITH $site RETURN p.title AS title ORDER BY title')
  assert.deepEqual(titles.map((record) => record.get('title')), ['A', 'Home', 'New title'])

  const edges = await query('MATCH (a:Page)-[r]->(b:Page) WHERE a.link STARTS WITH $site RETURN type(r) AS type ORDER BY type')
  assert.deepEqual(edges.map((record) => record.get('type')), ['links_from', 'links_from', 'links_to', 'links_to'])
})

test('a page title with Cypher or a script in it is stored as plain text', { timeout: 60000 }, async (t) => {
  const title = "'}) DETACH DELETE n //"
  const text = '{"script":{"source":"ctx.op=\'delete\'"}}'
  const site = await startSite(t, { '/': page('Home', ['/evil']), '/evil': `<title>${title}</title>${text}` })
  const index = `gumo-test-injection-${process.pid}`
  const elastic = new Client({ node: 'http://localhost:9200' })
  const driver = neo4j.driver('neo4j://localhost', neo4j.auth.basic('neo4j', 'gumo123'))
  const query = async (cypher) => (await driver.executeQuery(cypher, { site: site.url() })).records
  t.after(async () => {
    await query('MATCH (p:Page) WHERE p.link STARTS WITH $site DETACH DELETE p')
    await elastic.indices.delete({ index, ignore_unavailable: true })
    await driver.close()
    await elastic.close()
  })

  const gumo = new Gumo()
  gumo.configure({ elastic: { index }, crawler: { url: site.url(), maxRequestsPerSecond: 50 } })
  // Twice, because the second time there is something to delete.
  for (let i = 0; i < 2; i++) assert.deepEqual((await gumo.insert()).errors, [])

  const nodes = await query('MATCH (p:Page) WHERE p.link STARTS WITH $site RETURN p.title AS title ORDER BY title')
  assert.deepEqual(nodes.map((record) => record.get('title')), [title, 'Home'])
  await elastic.indices.refresh({ index })
  const { hits } = await elastic.search({ index, query: { term: { 'link.keyword': site.url('/evil') } } })
  assert.equal((await elastic.count({ index })).count, 2)
  assert.equal(hits.hits[0]._source.title, title)
  assert.equal(hits.hits[0]._source.dump, text)
})

test('with only Neo4j, pages with several addresses are one node with aliases', { timeout: 60000 }, async (t) => {
  const copy = '<title>A</title><link rel="canonical" href="/a">text'
  const site = await startSite(t, { '/': page('Home', ['/a?x=1', '/a?x=2']), '/a?x=1': copy, '/a?x=2': copy })
  const driver = neo4j.driver('neo4j://localhost', neo4j.auth.basic('neo4j', 'gumo123'))
  const query = async (cypher) => (await driver.executeQuery(cypher, { site: site.url() })).records
  t.after(async () => {
    await query('MATCH (p:Page) WHERE p.link STARTS WITH $site DETACH DELETE p')
    await driver.close()
  })
  const gumo = new Gumo()
  gumo.configure({ elastic: false, crawler: { url: site.url(), maxRequestsPerSecond: 50, deduplicate: true } })
  assert.deepEqual(await gumo.insert(), { pages: 3, blockedByRobots: 0, stored: { elasticsearch: 0, neo4j: 2 }, errors: [], duplicates: 1 })
  const nodes = await query('MATCH (p:Page) WHERE p.link STARTS WITH $site RETURN p.link AS link, p.aliases AS aliases ORDER BY link')
  assert.deepEqual(nodes.map((node) => node.get('link')), [site.url('/'), site.url('/a')])
  assert.deepEqual(nodes[1].get('aliases').sort(), [site.url('/a?x=1'), site.url('/a?x=2')])
})
