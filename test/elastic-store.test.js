// The Elasticsearch store with the real client, against a stand-in server.
const test = require('node:test')
const assert = require('node:assert/strict')
const createElasticStore = require('../libs/elasticHandler.js')
const { createLayout } = require('../libs/elasticSchema.js')
const { startElasticServer } = require('./helpers/elastic-server.js')

const limit = { timeout: 15000 }
const error = (status, type, reason) => ({ status, body: { status, error: { type, reason } } })
const pageOf = (id, more) => ({ hash: `h${id}`, link: `https://a.test/${id}`, title: `T${id}`, dump: `text ${id}`, ...more })

async function open (t, server, elasticOptions = {}) {
  const store = createElasticStore({
    elastic: server.url, elasticAuth: {}, index: 'gumo', elasticOptions
  }, { retryWait: 10 })
  t.after(() => store.close())
  return store
}

// Saves pages at once and returns { stored: [ids], errors: { id: message } }
async function saveAll (store, pages) {
  const result = { stored: [], errors: {} }
  const writes = pages.map((page) => store.save(page).then(
    () => result.stored.push(page.hash), (e) => { result.errors[page.hash] = e.message }))
  store.flush()
  await Promise.all(writes)
  return result
}

test('many pages go out in few requests', limit, async (t) => {
  const server = await startElasticServer(t)
  const store = await open(t, server)
  const { stored, errors } = await saveAll(store, Array.from({ length: 1200 }, (_, i) => pageOf(i)))
  assert.equal(stored.length, 1200)
  assert.deepEqual(errors, {})
  assert.equal(server.docs.size, 1200)
  assert.equal(server.bulks.length, 3)
})

test('a batch that is not full is sent after a moment', limit, async (t) => {
  const server = await startElasticServer(t)
  const store = await open(t, server)
  await store.save(pageOf(1)) // without flush()
  assert.equal(server.docs.size, 1)
})

test('a rejected page is reported with the reason, the others are stored', limit, async (t) => {
  const server = await startElasticServer(t, {
    failItem: ({ title }) => title === 'T2' ? { status: 400, error: { type: 'x', reason: 'failed to parse', caused_by: { reason: 'bad date' } } } : null
  })
  const { stored, errors } = await saveAll(await open(t, server), [1, 2, 3].map((i) => pageOf(i)))
  assert.deepEqual(stored, ['h1', 'h3'])
  assert.deepEqual(errors, { h2: 'failed to parse: bad date' })
})

test('a busy server is asked again, and a page it never takes is reported', limit, async (t) => {
  let refusals = 0
  const server = await startElasticServer(t, {
    failItem: ({ title }) => (title === 'T1' && refusals++ < 2) || title === 'T2' ? { status: 429, error: { reason: 'busy' } } : null
  })
  const { stored, errors } = await saveAll(await open(t, server), [1, 2, 3].map((i) => pageOf(i)))
  assert.deepEqual(stored, ['h3', 'h1'])
  assert.deepEqual(errors, { h2: 'Rejected by Elasticsearch (HTTP 429)' })
})

test('when a request fails as a whole, exactly its pages are reported and later ones are still stored', limit, async (t) => {
  let isDown = false
  const server = await startElasticServer(t, {
    // The first batch arrives in part, then the server goes away.
    failItem: ({ title }) => {
      if (title !== 'T1') return null
      isDown = true
      return { status: 429 }
    },
    beforeBulk: async (req) => {
      if (isDown) { req.socket.destroy(); return 'drop' }
    }
  })
  const store = await open(t, server)
  const first = await saveAll(store, [1, 2, 3].map((i) => pageOf(i)))
  assert.deepEqual(first.stored, ['h2', 'h3']) // accepted before the failure, so they count
  assert.deepEqual(Object.keys(first.errors), ['h1'])
  isDown = false
  assert.deepEqual((await saveAll(store, [pageOf(4)])).stored, ['h4'])
  assert.deepEqual([...server.docs.keys()].sort(), ['h2', 'h3', 'h4'])
})

test('the same page twice in a row gets two answers', limit, async (t) => {
  const server = await startElasticServer(t)
  const { stored } = await saveAll(await open(t, server), [pageOf(1), pageOf(1, { title: 'new' })])
  assert.deepEqual(stored, ['h1', 'h1'])
})

test('languages: text goes into the field of its language, detected when the page does not say', limit, async (t) => {
  const server = await startElasticServer(t, {
    on: {
      'POST /_ml/trained_models/lang_ident_model_1/_infer': ({ docs }) => ({
        body: { inference_results: docs.map(({ text }) => JSON.parse(text.match(/\[.*\]/)[0])).map(([predicted_value, prediction_probability]) => ({ predicted_value, prediction_probability })) }
      })
    }
  })
  server.mappings = createLayout({ withIcu: false, semantic: false }).mappings
  const store = await open(t, server)
  await store.prepare()
  const long = (...result) => `A text long enough to tell ${JSON.stringify(result)}`
  await saveAll(store, [
    pageOf(1, { language: 'de' }), pageOf(2, { dump: long('ru', 0.9) }), pageOf(3, { dump: long('iw', 0.9) }), pageOf(4, { dump: long('en', 0.2) }),
    pageOf(5, { dump: long('ja-Latn', 0.9) }), pageOf(6, { dump: long('zxx', 0.9) }), pageOf(7, { dump: 'short' })
  ])
  const found = [...server.docs.values()].map(({ language, content }) => [language, Object.keys(content ?? {})])
  assert.deepEqual(found, [['de', ['de']], ['ru', ['ru']], ['he', []], [undefined, []], [undefined, []], [undefined, []], [undefined, []]])
  assert.equal(server.docs.get('h1').content.de, 'text 1')
  assert.equal(server.docs.get('h1').dump, 'text 1')
})

test('languages: a server without the model is asked only once', limit, async (t) => {
  const call = 'POST /_ml/trained_models/lang_ident_model_1/_infer'
  const server = await startElasticServer(t, { on: { [call]: () => error(404, 'resource_not_found_exception', 'none') } })
  const store = await open(t, server)
  for (const id of [1, 2]) assert.deepEqual((await saveAll(store, [pageOf(id, { dump: 'a text that is long enough' })])).stored, [`h${id}`])
  assert.equal(server.calls.filter(([name]) => name === call).length, 1)
})

test('a new index uses ICU when the server has it, and the built-in analyzers when not', limit, async (t) => {
  for (const hasIcu of [true, false]) {
    const server = await startElasticServer(t, {
      on: {
        'HEAD /gumo': () => ({ status: 404 }),
        'PUT /gumo': (body) => body.settings && !hasIcu
          ? error(400, 'illegal_argument_exception', 'Custom Analyzer [gumo_icu] failed to find tokenizer under name [icu_tokenizer]')
          : { body: { acknowledged: true } }
      }
    })
    await (await open(t, server)).prepare()
    const created = server.calls.filter(([name]) => name === 'PUT /gumo').at(-1)[1]
    assert.equal(created.mappings.properties.content.properties.ja.analyzer, hasIcu ? 'gumo_icu' : 'cjk')
    assert.equal(created.mappings.properties.link.type, 'keyword')
    assert.equal(created.mappings.properties.link.fields.keyword.type, 'keyword') // the name searches use today
  }
})

test('an existing index or alias is never changed, and gets no language fields', limit, async (t) => {
  for (const on of [{}, {
    'HEAD /gumo': () => error(403, 'security_exception', 'no'),
    'PUT /gumo': () => error(400, 'invalid_index_name_exception', 'Invalid index name [gumo], already exists as alias')
  }, {
    'HEAD /gumo': () => error(403, 'security_exception', 'no'),
    'PUT /gumo': () => error(400, 'resource_already_exists_exception', 'exists')
  }]) {
    const server = await startElasticServer(t, { on })
    const store = await open(t, server)
    await store.prepare()
    await saveAll(store, [pageOf(1, { language: 'de' })])
    assert.equal('content' in server.docs.get('h1'), false)
    assert.ok(!server.calls.some(([name]) => /^(PUT|POST|DELETE) \/gumo\/./.test(name)))
  }
})

test('an index that refuses unknown fields only gets the ones it knows', limit, async (t) => {
  const server = await startElasticServer(t)
  server.mappings = { dynamic: 'strict', properties: { title: {}, link: {}, dump: {} } }
  const store = await open(t, server)
  await store.prepare()
  await saveAll(store, [pageOf(1, { charset: 'utf-8', language: 'de' })])
  assert.deepEqual(Object.keys(server.docs.get('h1')).sort(), ['_action', 'dump', 'link', 'title'])
})

test('pipeline: is used for every page, and a missing one is reported before the crawl', limit, async (t) => {
  const server = await startElasticServer(t)
  const store = await open(t, server, { pipeline: 'mine' })
  await store.prepare()
  await saveAll(store, [pageOf(1)])
  assert.match(server.bulks[0].query, /pipeline=mine/)
  const empty = await startElasticServer(t, { on: { 'GET /_ingest/pipeline/mine': () => ({ status: 404 }) } })
  await assert.rejects((await open(t, empty, { pipeline: 'mine' })).prepare(), { isFatal: true, message: 'elastic.pipeline "mine" does not exist' })
})

test('attachments: files go through their own pipeline, which calls the one of the user', limit, async (t) => {
  for (const pipeline of ['', 'mine']) {
    const server = await startElasticServer(t)
    const store = await open(t, server, { attachments: true, pipeline })
    await store.prepare()
    await saveAll(store, [pageOf(1), pageOf(2, { dump: '', file: Buffer.from('%PDF') })])
    const [name, body] = server.calls.find(([name]) => name.startsWith('PUT /_ingest/pipeline/gumo-attachments'))
    assert.equal(body.processors[0].attachment.remove_binary, true)
    assert.deepEqual(body.processors.filter((p) => p.pipeline).map((p) => p.pipeline.name), pipeline ? ['mine'] : [])
    assert.equal(server.docs.get('h1')._action.pipeline, undefined)
    assert.equal(server.docs.get('h2')._action.pipeline, name.split('/').at(-1))
    assert.equal(server.docs.get('h2').data, Buffer.from('%PDF').toString('base64'))
    assert.equal('file' in server.docs.get('h2'), false)
  }
})

test('attachments: without the right to create a pipeline, pages are stored without the file', limit, async (t) => {
  const server = await startElasticServer(t, { on: { 'PUT /_ingest/pipeline/gumo-attachments': () => error(403, 'security_exception', 'not allowed') } })
  const store = await open(t, server, { attachments: true })
  await assert.rejects(store.prepare(), (e) => !e.isFatal && /elastic\.attachments is off/.test(e.message))
  assert.deepEqual((await saveAll(store, [pageOf(1, { file: Buffer.from('x') })])).stored, ['h1'])
  assert.equal('data' in server.docs.get('h1'), false)
})

test('semantic: is tried out before the crawl, and a new index that cannot work is removed again', limit, async (t) => {
  let created = false
  const license = { 'POST /_inference/default': () => error(403, 'security_exception', 'current license is non-compliant for [inference]') }
  const on = {
    'HEAD /gumo': () => ({ status: created ? 200 : 404 }),
    'PUT /gumo': (body) => { created = body; return { body: { acknowledged: true } } },
    'GET /gumo/_mapping': () => ({ body: { gumo: { mappings: { properties: { semantic: { type: 'semantic_text', inference_id: 'default' } } } } } })
  }
  const working = await startElasticServer(t, { on })
  await (await open(t, working, { semantic: true })).prepare()
  assert.equal(created.mappings.properties.dump.copy_to, 'semantic')
  assert.ok(working.calls.some(([name]) => name === 'POST /_inference/default'))

  created = false
  const basic = await startElasticServer(t, { on: { ...on, ...license } })
  await assert.rejects((await open(t, basic, { semantic: true })).prepare(), (e) => e.isFatal && /license is non-compliant/.test(e.message))
  assert.ok(basic.calls.some(([name]) => name === 'DELETE /gumo'))

  const existing = await startElasticServer(t, { on: license })
  await assert.rejects((await open(t, existing, { semantic: true })).prepare(), (e) => e.isFatal && /needs a new index/.test(e.message))
  assert.ok(!existing.calls.some(([name]) => name.startsWith('DELETE')))
})
