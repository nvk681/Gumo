// The types are written by hand, so this keeps them in step with the real settings and results.
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { openSite } = require('./helpers/crawl-site.js')
const { loadGumo } = require('./helpers/load-gumo.js')

const source = fs.readFileSync(path.join(__dirname, '..', 'gumo.d.ts'), 'utf8')
const keysOf = (name) => {
  const [, body] = new RegExp(`interface ${name} \\{\\n(.*?)\\n  \\}`, 's').exec(source)
  return [...body.matchAll(/^ {4}(\w+)\??:/gm)].map(([, key]) => key).sort()
}

test('the types name every setting, and no other', (t) => {
  const { Gumo } = loadGumo(t)
  const { _config: config } = new Gumo()
  const notInCrawler = ['crawler', 'headers', 'extract', 'useElastic', 'useNeo4j', 'elastic', 'elasticAuth', 'elasticOptions', 'neo4j', 'index', 'security']
  assert.deepEqual(keysOf('CrawlerOptions'), [...Object.keys(config).filter((key) => !notInCrawler.includes(key)), 'Cookie'].sort())
  assert.deepEqual(keysOf('ElasticOptions'), ['url', 'index', ...Object.keys(config.elasticAuth), ...Object.keys(config.elasticOptions)].sort())
  assert.deepEqual(keysOf('SecurityOptions'), Object.keys(config.security).sort())
})

test('the README explains every setting', () => {
  const readme = fs.readFileSync(path.join(__dirname, '..', 'README.md'), 'utf8')
  for (const [name, section] of [['CrawlerOptions', 'crawler'], ['ElasticOptions', 'elastic'], ['Neo4jOptions', 'neo4j'], ['SecurityOptions', 'security']]) {
    for (const key of keysOf(name)) assert.ok(new RegExp(`^\\| (\\* )?${section}\\.${key} `, 'm').test(readme), `${section}.${key} is missing`)
  }
})

test('the types name every field of a page and of the summary', { timeout: 8000 }, async (t) => {
  const { crawl, site } = await openSite(t, {
    '/': {
      headers: { 'content-type': 'text/html', etag: '"1"', 'last-modified': 'Wed, 21 Oct 2026 07:28:00 GMT' },
      body: `<html lang="en"><title>A</title><link rel="canonical" href="/"><meta property="og:title" content="x">
        <meta property="article:published_time" content="2026-01-01"><meta property="article:modified_time" content="2026-01-01">
        <script type="application/ld+json">{"a":1}</script><h1 class="a">x</h1>`
    }
  })
  let page
  const { summary } = await crawl({
    extract: { a: '.a' },
    security: { hiddenText: 'flag' },
    elastic: { purge: 'report' },
    crawler: { mainText: true, onlyChanged: true, deduplicate: true, respectMetaRobots: true }
  }, { onPage: (record) => { page = record } })
  assert.equal(page.link, site.url())
  assert.deepEqual(Object.keys(page).sort(), keysOf('Page'))
  assert.deepEqual([...Object.keys(summary), 'stoppedBy'].sort(), keysOf('Summary'))
})
