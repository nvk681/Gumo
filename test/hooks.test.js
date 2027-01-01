const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { page } = require('./helpers/site.js')
const { openSite } = require('./helpers/crawl-site.js')
const { waitFor } = require('./helpers/load-gumo.js')

const limit = { timeout: 8000 }
const routes = { '/': page('Home', ['/a', '/b', '/missing']), '/a': page('A'), '/b': page('B') }

test('onPage gets every page and the progress, and the crawl waits for it', limit, async (t) => {
  const { crawl, elastic } = await openSite(t, routes)
  const calls = []
  const { summary } = await crawl({}, {
    onPage: async (record, progress) => {
      await new Promise((resolve) => setTimeout(resolve, 30))
      calls.push([record.title, progress, [...elastic.docs.values()].some((doc) => doc.title === record.title)])
    }
  })
  assert.deepEqual(calls.map(([title]) => title).sort(), ['A', 'B', 'Home'])
  assert.ok(calls.every(([, , isStored]) => !isStored))
  assert.equal(calls[0][1].pages, 1)
  assert.equal(typeof calls[0][1].waiting, 'number')
  assert.equal(summary.stored.elasticsearch, 3)
})

test('an onPage that throws is reported, and the page is still stored', limit, async (t) => {
  const { crawl } = await openSite(t, routes)
  for (const onPage of [() => { throw new Error('oops') }, async () => { throw new Error('oops') }]) {
    const { summary } = await crawl({}, { onPage })
    assert.equal(summary.errors.filter(({ stage, message }) => stage === 'onPage' && message === 'oops').length, 3)
    assert.equal(summary.stored.elasticsearch, 3)
  }
})

test('onError gets every problem, and may throw itself', limit, async (t) => {
  const { crawl, site } = await openSite(t, routes)
  const seen = []
  const { summary } = await crawl({}, { onError: (error) => { seen.push(error); throw new Error('bad hook') } })
  assert.deepEqual(seen, [{ stage: 'crawl', url: site.url('/missing'), message: 'HTTP 404' }])
  assert.deepEqual(summary.errors, seen)
})

test('signal ends the crawl, and what was read is stored', limit, async (t) => {
  const { crawl, site } = await openSite(t, { ...routes, '/b': () => {} })
  const controller = new AbortController()
  const done = crawl({}, { signal: controller.signal })
  await waitFor(() => site.hit('/b') && site.hit('/a') && site.hit('/missing'), 'all requests')
  await new Promise((resolve) => setTimeout(resolve, 50))
  controller.abort()
  const { summary } = await done
  assert.equal(summary.stoppedBy, 'signal')
  assert.equal(summary.stored.elasticsearch, 2)
  assert.equal(summary.errors.length, 1)
})

test('a signal that was aborted before the crawl reads nothing', limit, async (t) => {
  const { crawl, site } = await openSite(t, routes)
  const { summary } = await crawl({}, { signal: AbortSignal.abort() })
  assert.deepEqual([summary.pages, summary.stoppedBy, site.paths()], [0, 'signal', []])
})

test('hooks of the wrong type are refused', async (t) => {
  const { crawl } = await openSite(t, routes)
  await assert.rejects(crawl({}, { onPage: 5 }), /onPage must be a function/)
  await assert.rejects(crawl({}, { onError: 'x' }), /onError must be a function/)
  await assert.rejects(crawl({}, { signal: {} }), /signal must be an AbortSignal/)
})

test('runs with only one database, without an error about the other', limit, async (t) => {
  const { crawl, elastic, neo4j } = await openSite(t, routes)
  const onlyElastic = await crawl({ neo4j: false })
  assert.deepEqual(onlyElastic.summary.stored, { elasticsearch: 3, neo4j: 0 })
  assert.equal(neo4j.drivers.length, 0)
  const clients = elastic.clients.length
  const onlyNeo4j = await crawl({ elastic: false })
  assert.deepEqual(onlyNeo4j.summary.stored, { elasticsearch: 0, neo4j: 3 })
  assert.equal(elastic.clients.length, clients)
  for (const { summary } of [onlyElastic, onlyNeo4j]) assert.deepEqual(summary.errors.map(({ stage }) => stage), ['crawl'])
})

test('runs with only files or only onPage, and refuses to crawl for nothing', limit, async (t) => {
  const { crawl, cwd, site } = await openSite(t, routes)
  const off = { elastic: false, neo4j: false }
  await assert.rejects(crawl(off), /nowhere to put the pages/)
  assert.equal(site.hits.length, 0)
  assert.equal((await crawl({ ...off, crawler: { saveOutputAsJson: 'Yes' } })).summary.pages, 3)
  assert.equal(fs.readdirSync(`${cwd}/output/json`).length, 3)
  assert.equal((await crawl(off, { onPage () {} })).summary.pages, 3)
})

test('a database that was turned off is used again when it gets settings', (t) => {
  const { Gumo } = require('./helpers/load-gumo.js').loadGumo(t, { 'config.json': '{"elastic":false,"neo4j":false}' })
  const gumo = new Gumo()
  assert.deepEqual([gumo._config.useElastic, gumo._config.useNeo4j], [false, false])
  gumo.configure({ elastic: {}, neo4j: {} })
  assert.deepEqual([gumo._config.useElastic, gumo._config.useNeo4j], [true, true])
  gumo.configure({ elastic: false })
  assert.equal(gumo._config.useElastic, false)
})

test('purge with Neo4j turned off removes pages from Elasticsearch', limit, async (t) => {
  const { crawl, site } = await openSite(t, routes)
  await crawl({ neo4j: false })
  delete site.routes['/a']
  const { summary, docs } = await crawl({ neo4j: false, elastic: { purge: 'delete', purgeLimit: 0.5 } })
  assert.deepEqual(summary.purge.removed, { elasticsearch: 1 })
  assert.equal(docs['/a'], undefined)
})

test('wrong values of the new settings are refused before anything is requested', (t) => {
  const { Gumo } = require('./helpers/load-gumo.js').loadGumo(t)
  const refuse = (config, message) => {
    const gumo = new Gumo()
    gumo.configure({ ...config, crawler: { url: 'https://example.com', ...config.crawler } })
    assert.throws(() => gumo.insert(), message, JSON.stringify(config))
  }
  for (const key of ['maxPages', 'maxDuration']) for (const value of [-1, 1.5, '5', NaN, 2 ** 60]) refuse({ crawler: { [key]: value } }, new RegExp(`crawler\\.${key} must be a whole number`))
  for (const key of ['sitemap', 'deduplicate', 'respectMetaRobots', 'mainText', 'onlyChanged', 'autoThrottle']) for (const value of ['Yes', 1]) refuse({ crawler: { [key]: value } }, new RegExp(`crawler\\.${key} must be true or false`))
  for (const value of [[''], [5]]) refuse({ crawler: { ignoreParams: value } }, /ignoreParams must be a list/)
  for (const value of ['utm_*', {}]) refuse({ crawler: { ignoreParams: value } }, /ignoreParams must be a list/)
  refuse({ crawler: { render: 'yes' } }, /crawler\.render must be none or browser/)
  refuse({ crawler: { stateFile: 5 } }, /stateFile must be/)
  refuse({ crawler: { saveOutputAsMarkdown: true } }, /saveOutputAsMarkdown must be "Yes" or "No"/)
  refuse({ elastic: false, crawler: { onlyChanged: true } }, /onlyChanged needs Elasticsearch/)
})

test('crawler.render says how to install Playwright when it is missing', async (t) => {
  const { crawl, site } = await openSite(t, routes)
  const { Module } = require('node:module')
  const load = Module._load
  t.mock.method(Module, '_load', function (name, ...rest) {
    if (name === 'playwright') throw Object.assign(new Error("Cannot find module 'playwright'"), { code: 'MODULE_NOT_FOUND' })
    return load.call(this, name, ...rest)
  })
  await assert.rejects(crawl({ crawler: { render: 'browser' } }), /npm install playwright && npx playwright install chromium/)
  assert.equal(site.hits.length, 0)
})
