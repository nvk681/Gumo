const test = require('node:test')
const assert = require('node:assert/strict')
const { page } = require('./helpers/site.js')
const { openSite } = require('./helpers/crawl-site.js')

const limit = { timeout: 8000 }

// Every page links to two new ones, so a crawl without a limit would go on for long.
function endlessRoutes () {
  const routes = {}
  for (let i = 0; i < 300; i++) routes[i === 0 ? '/' : `/${i}`] = { body: page(`Page ${i}`, [`/${2 * i + 1}`, `/${2 * i + 2}`]), delay: 40 }
  return routes
}

test('maxPages ends the crawl after exactly that many pages', limit, async (t) => {
  for (const maxPages of [1, 7]) {
    const { crawl, site } = await openSite(t, endlessRoutes())
    const { summary, docs } = await crawl({ crawler: { maxPages, depth: 99 } })
    assert.equal(summary.pages, maxPages)
    assert.equal(summary.stoppedBy, 'maxPages')
    assert.equal(Object.keys(docs).length, maxPages)
    assert.equal(site.paths().length, maxPages)
    assert.deepEqual(summary.errors, [])
  }
})

test('maxPages: broken links do not count, and a complete crawl was not stopped', limit, async (t) => {
  const { crawl } = await openSite(t, { '/': page('Home', ['/no1', '/no2', '/no3', '/a']), '/a': page('A') })
  const { summary } = await crawl({ crawler: { maxPages: 2 } })
  assert.equal(summary.pages, 2)
  assert.equal('stoppedBy' in summary, false)
})

test('maxDuration ends the crawl, also while a page does not answer', limit, async (t) => {
  const { crawl } = await openSite(t, { '/': page('Home', ['/slow']), '/slow': () => {} })
  const startedAt = Date.now()
  const { summary } = await crawl({ crawler: { maxDuration: 500 } })
  const took = Date.now() - startedAt
  assert.ok(took >= 450 && took < 3000, `took ${took} ms`)
  assert.equal(summary.stoppedBy, 'maxDuration')
  assert.deepEqual(summary.stored, { elasticsearch: 1, neo4j: 1 })
  assert.deepEqual(summary.errors, [])
})

test('without limits a crawl runs to its end, and no timer keeps the program open', limit, async (t) => {
  const { crawl } = await openSite(t, { '/': page('Home', ['/a']), '/a': page('A') })
  const { summary } = await crawl({ crawler: { maxDuration: 100000 } })
  assert.equal(summary.pages, 2)
  assert.equal('stoppedBy' in summary, false)
  assert.equal(process.getActiveResourcesInfo().filter((name) => name === 'Timeout').length <= 1, true)
})

test('autoThrottle slows down for a site that answers with errors, and only then', limit, async (t) => {
  const names = ['/a', '/b', '/c']
  const routes = { '/': page('Home', names) }
  for (const name of names) routes[name] = { status: 503 }
  const gaps = async (autoThrottle) => {
    const { crawl, site } = await openSite(t, routes)
    await crawl({ crawler: { autoThrottle, maxConcurrentRequests: 1 } })
    const times = site.hits.filter(({ path }) => names.includes(path)).map(({ at }) => at)
    return times.slice(1).map((time, i) => time - times[i])
  }
  const [off, on] = await Promise.all([gaps(false), new Promise((resolve) => setTimeout(resolve, 200)).then(() => gaps(true))])
  assert.ok(Math.max(...off) < 400, `off: ${off}`)
  assert.ok(on[0] >= 900 && on[1] >= 1900, `on: ${on}`)
})
