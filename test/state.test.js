const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { page } = require('./helpers/site.js')
const { openSite } = require('./helpers/crawl-site.js')
const { waitFor } = require('./helpers/load-gumo.js')

const limit = { timeout: 8000 }
const stateFile = 'crawl.state'
const events = (cwd) => fs.readFileSync(path.join(cwd, stateFile), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))
const one = { maxConcurrentRequests: 1, stateFile }

test('a crawl that was ended early goes on where it stopped, and reads no page twice', limit, async (t) => {
  const { crawl, site, cwd } = await openSite(t, { '/': page('Home', ['/a', '/b', '/c']), '/a': page('A', ['/a1']), '/b': page('B'), '/c': page('C'), '/a1': page('A1') })
  const first = await crawl({ crawler: { ...one, maxPages: 2 } })
  assert.equal(first.summary.stoppedBy, 'maxPages')
  assert.equal(events(cwd).some((event) => event.finished), false)
  const second = await crawl({ crawler: one })
  assert.equal(second.summary.pages, 3)
  assert.deepEqual(site.paths().sort(), ['/', '/a', '/a1', '/b', '/c'])
  assert.equal(second.docs['/a1'].parent, site.url('/a'))
  assert.equal(events(cwd).at(-1).finished, true)
  await assert.rejects(crawl({ crawler: one }), /is finished\. Delete the file/)
})

test('a page that could not be stored is read again, and so is one that never answered', limit, async (t) => {
  const { crawl, site, elastic } = await openSite(t, { '/': page('Home', ['/full', '/dead', '/gone', '/last']), '/full': page('Full'), '/dead': (req) => req.socket.destroy(), '/last': page('Last') })
  elastic.failOn = (doc) => doc.title === 'Full' ? new Error('disk full') : null
  const first = await crawl({ crawler: { ...one, maxPages: 2 } })
  assert.equal(first.docs['/full'], undefined)
  elastic.failOn = () => null
  site.hits.length = 0
  const second = await crawl({ crawler: one })
  assert.ok(second.docs['/full'])
  assert.deepEqual(site.paths().sort(), ['/dead', '/full', '/gone', '/last'])
})

test('a file that a crash cut off in the middle of a line can still be used', limit, async (t) => {
  const { crawl, cwd, site } = await openSite(t, { '/': page('Home', ['/a', '/b', '/c']), '/a': page('A'), '/b': page('B'), '/c': page('C') })
  await crawl({ crawler: { ...one, maxPages: 2 } })
  const file = path.join(cwd, stateFile)
  fs.appendFileSync(file, '{"done":["http')
  await crawl({ crawler: { ...one, maxPages: 1 } })
  await crawl({ crawler: one })
  assert.deepEqual(site.paths(), ['/', '/a', '/b', '/c'])
})

test('refuses the file of another crawl and a file that is not from Gumo, and changes neither', limit, async (t) => {
  const { crawl, cwd, site } = await openSite(t, { '/': page('Home', ['/a']), '/a': page('A') })
  await crawl({ crawler: { ...one, maxPages: 1 } })
  const before = fs.readFileSync(path.join(cwd, stateFile), 'utf8')
  await assert.rejects(crawl({ crawler: { ...one, url: site.url('/a') } }), /belongs to a crawl of/)
  assert.equal(fs.readFileSync(path.join(cwd, stateFile), 'utf8'), before)
  fs.writeFileSync(path.join(cwd, 'notes.txt'), 'my notes\n')
  await assert.rejects(crawl({ crawler: { ...one, stateFile: 'notes.txt' } }), /is not a state file of Gumo/)
  assert.equal(fs.readFileSync(path.join(cwd, 'notes.txt'), 'utf8'), 'my notes\n')
})

test('the sitemap is read after going on, when the crawl stopped before it was', limit, async (t) => {
  let isSlow = true
  const { crawl, site } = await openSite(t, (site) => ({
    '/': page('Home'),
    '/lonely': page('Lonely'),
    '/sitemap.xml': (req, res) => { if (!isSlow) { res.writeHead(200, { 'content-type': 'text/plain' }); res.end(site.url('/lonely')) } }
  }))
  const controller = new AbortController()
  const first = crawl({ crawler: { ...one, sitemap: true } }, { signal: controller.signal })
  await waitFor(() => site.hit('/sitemap.xml'), 'the sitemap')
  controller.abort()
  assert.deepEqual((await first).summary.errors, [])
  isSlow = false
  const second = await crawl({ crawler: { ...one, sitemap: true } })
  assert.ok(second.docs['/lonely'])
})

test('duplicates from before the stop are still known', limit, async (t) => {
  const copy = '<title>A</title><link rel="canonical" href="/a">text'
  const { crawl, elastic, site } = await openSite(t, { '/': page('Home', ['/a?x=1', '/a?x=2', '/s?1', '/s?2']), '/a?x=1': copy, '/a?x=2': copy, '/s?1': '<title>S</title>s', '/s?2': '<title>S</title>s' })
  const crawler = { ...one, deduplicate: true }
  await crawl({ crawler: { ...crawler, maxPages: 2 } })
  const written = elastic.requests.length
  const { summary, docs } = await crawl({ crawler: { ...crawler } })
  assert.equal(summary.duplicates, 2)
  assert.deepEqual(Object.keys(docs).sort(), ['/', '/a', '/s?1'])
  assert.equal(elastic.requests.slice(written).filter(({ operation }) => operation.index).length, 1)
  assert.deepEqual(docs['/a'].aliases.sort(), [site.url('/a?x=1'), site.url('/a?x=2')])
})

test('purge after going on does not ask again for pages from before the stop', limit, async (t) => {
  const { crawl, site } = await openSite(t, { '/': page('Home', ['/a', '/b', '/c']), '/a': page('A'), '/b': page('B'), '/c': page('C') })
  await crawl()
  delete site.routes['/a']
  const setup = (maxPages) => ({ elastic: { purge: 'delete', purgeLimit: 0.5 }, crawler: { ...one, maxPages } })
  const stopped = await crawl(setup(2))
  assert.match(stopped.summary.errors.at(-1).message, /ended early by maxPages/)
  assert.ok(stopped.docs['/a'])
  site.hits.length = 0
  const { summary, docs } = await crawl(setup(0))
  assert.deepEqual(site.paths(), ['/c'])
  assert.deepEqual(summary.purge, { checked: 0, gone: [site.url('/a')], removed: { elasticsearch: 1, neo4j: 1 } })
  assert.equal(docs['/a'], undefined)
})
