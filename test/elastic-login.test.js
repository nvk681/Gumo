// Uses the real Elasticsearch client against a small stand-in server.
const test = require('node:test')
const assert = require('node:assert/strict')
const http = require('node:http')
const createElasticStore = require('../libs/elasticHandler.js')

async function startElastic (t, status) {
  const logins = []
  const server = http.createServer((req, res) => {
    logins.push(req.headers.authorization)
    res.writeHead(status, { 'x-elastic-product': 'Elasticsearch', 'content-type': 'application/json' })
    res.end(req.method === 'HEAD' ? undefined : '{}')
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => server.close(resolve)))
  return { logins, url: `http://127.0.0.1:${server.address().port}` }
}

const none = { apiKey: '', user: '', password: '' }

test('sends an API key or a user name and password', async (t) => {
  const elastic = await startElastic(t, 200)
  for (const login of [none, { ...none, apiKey: 'abc' }, { ...none, user: 'u', password: 'p' }]) {
    const store = createElasticStore({ elastic: elastic.url, elasticAuth: login, index: 'gumo', elasticOptions: {} })
    await store.connect()
    await store.close()
  }
  assert.deepEqual(elastic.logins, [undefined, 'ApiKey abc', `Basic ${Buffer.from('u:p').toString('base64')}`])
})

test('a refused login gives a clear message without the secret', async (t) => {
  const elastic = await startElastic(t, 401)
  for (const [login, word] of [[none, 'required'], [{ ...none, apiKey: 'top-secret' }, 'failed'], [{ ...none, user: 'u', password: 'top-secret' }, 'failed']]) {
    const store = createElasticStore({ elastic: elastic.url, elasticAuth: login, index: 'gumo', elasticOptions: {} })
    const error = await store.connect().then(() => null, (e) => e)
    await store.close()
    assert.match(error.message, new RegExp(`login ${word} \\(HTTP 401\\)`))
    assert.doesNotMatch(require('node:util').inspect(error, { depth: 2 }), /top-secret/)
  }
})
