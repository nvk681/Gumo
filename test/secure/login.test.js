/*
 * Logs in to a real Elasticsearch with security and HTTPS on. CONTRIBUTING.md shows how to start one.
 * Needs NODE_EXTRA_CA_CERTS, because the server uses its own certificate.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { Client } = require('@elastic/elasticsearch')
const Gumo = require('../../gumo.js')
const { page, startSite } = require('../helpers/site.js')

const url = 'https://localhost:9201'
const login = { user: 'elastic', password: 'gumo-test-only' }
const index = `gumo-login-${process.pid}`
const admin = new Client({ node: url, auth: { username: login.user, password: login.password } })
const limit = { timeout: 60000 }

test.after(async () => {
  await admin.indices.delete({ index: `${index}-password,${index}-key`, ignore_unavailable: true })
  await admin.close()
})

async function crawl (t, elastic) {
  const site = await startSite(t, { '/': page('Home', ['/a']), '/a': page('A') })
  const gumo = new Gumo()
  // Neo4j is not part of this test, so its errors are left out.
  gumo.configure({
    elastic: { url, ...elastic },
    neo4j: { url: 'bolt://127.0.0.1:1' },
    crawler: { url: site.url(), maxRequestsPerSecond: 50 }
  })
  const { stored, errors } = await gumo.insert()
  return { stored: stored.elasticsearch, errors: errors.filter((error) => error.stage !== 'neo4j') }
}

async function count (name) {
  await admin.indices.refresh({ index: name })
  return (await admin.count({ index: name })).count
}

test('stores pages with a user name and password', limit, async (t) => {
  assert.deepEqual(await crawl(t, { ...login, index: `${index}-password` }), { stored: 2, errors: [] })
  assert.equal(await count(`${index}-password`), 2)
})

test('stores pages with an API key that may only write to its own index', limit, async (t) => {
  const key = await admin.security.createApiKey({
    name: index,
    expiration: '1h',
    role_descriptors: { writer: { indices: [{ names: [`${index}-key`], privileges: ['create_index', 'write'] }] } }
  })
  t.after(() => admin.security.invalidateApiKey({ ids: [key.id] }))
  assert.deepEqual(await crawl(t, { apiKey: key.encoded, index: `${index}-key` }), { stored: 2, errors: [] })
  assert.equal(await count(`${index}-key`), 2)
})

test('a missing or wrong login is reported clearly', limit, async (t) => {
  for (const [elastic, message] of [[{}, /login required/], [{ user: 'elastic', password: 'wrong-one' }, /login failed/]]) {
    const { stored, errors } = await crawl(t, { ...elastic, index: `${index}-none` })
    assert.equal(stored, 0)
    assert.equal(errors.length, 1)
    assert.match(errors[0].message, message)
    assert.doesNotMatch(errors[0].message, /wrong-one/)
  }
})
