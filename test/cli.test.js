const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { execFile, spawn } = require('node:child_process')
const { promisify } = require('node:util')
const { main } = require('../libs/cli.js')
const { page, startSite } = require('./helpers/site.js')
const { version } = require('../package.json')

// Runs the CLI with a stand-in Gumo that records what it was asked to do.
async function run (argv, insert = async () => ({ pages: 1, stored: { elasticsearch: 1, neo4j: 1 }, errors: [] })) {
  const result = { out: '', err: '', configs: [], inserts: 0 }
  class Gumo {
    configure (config) { result.configs.push(config) }
    insert () { result.inserts++; return insert() }
  }
  result.code = await main(argv, {
    stdout: { write: (text) => { result.out += text } },
    stderr: { write: (text) => { result.err += text } },
    loadGumo: () => Gumo
  })
  return result
}

function configFile (t, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gumo-cli-'))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, 'gumo.json')
  fs.writeFileSync(file, typeof content === 'string' ? content : JSON.stringify(content))
  return file
}

test('--url and --depth reach configure()', async () => {
  const result = await run(['--url', 'https://example.com', '--depth', '2'])
  assert.equal(result.code, 0)
  assert.deepEqual(result.configs, [{ crawler: { url: 'https://example.com/', depth: 2 } }])
  assert.equal(result.inserts, 1)
})

test('--config is used, and flags override it', async (t) => {
  const file = configFile(t, { elastic: { index: 'pages' }, crawler: { url: 'https://a.test', depth: 5, Cookie: 'x=1' } })
  const fromFile = await run(['--config', file])
  assert.deepEqual(fromFile.configs[0], { elastic: { index: 'pages' }, crawler: { url: 'https://a.test/', depth: 5, Cookie: 'x=1' } })
  const overridden = await run(['-c', file, '-u', 'https://b.test', '-d', '1'])
  assert.deepEqual(overridden.configs[0].crawler, { url: 'https://b.test/', depth: 1, Cookie: 'x=1' })
})

test('the security section of a config file is used, and a mistake in it stops the crawl', { timeout: 15000 }, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const args = ['-r', path.join(__dirname, 'helpers', 'preload-fakes.js'), path.join(__dirname, '..', 'bin', 'gumo.js')]
  const crawl = (security) => {
    const file = configFile(t, { security, crawler: { url: site.url(), retries: 0 } })
    return promisify(execFile)(process.execPath, [...args, '--config', file], { cwd: os.tmpdir(), timeout: 8000 })
  }
  assert.match((await crawl({ privateNetworks: 'start-host' })).stdout, /Crawled 1 pages/)
  const requests = site.hits.length
  await assert.rejects(crawl({ privateNetworks: 'block' }), (error) => error.code === 1 && /internal address/.test(error.stderr))
  await assert.rejects(crawl({ privateNetworks: 'blok' }), (error) => error.code === 1 && /privateNetworks must be one of/.test(error.stderr))
  assert.equal(site.hits.length, requests)
})

test('--help and --version print and do not crawl', async () => {
  const help = await run(['--help'])
  assert.equal(help.code, 0)
  assert.match(help.out, /--url.*[\s\S]*--depth[\s\S]*--config/)
  const versionResult = await run(['--version'])
  assert.equal(versionResult.out.trim(), version)
  assert.equal(help.inserts + versionResult.inserts, 0)
})

test('wrong usage gives a clear message and exit code 2', async (t) => {
  const cases = [
    [[], /Missing --url/],
    [['--url', 'example.com'], /Invalid url "example\.com"/],
    [['--url', 'ftp://example.com'], /must start with http/],
    [['--url', 'https://a.test', '--depth', '0'], /Invalid depth "0"/],
    [['--url', 'https://a.test', '--depth', '1.5'], /Invalid depth/],
    [['--url', 'https://a.test', '--depth', 'two'], /Invalid depth "two"/],
    [['--url', 'https://a.test', '--nope'], /--nope/],
    [['--config', 'does-not-exist.json'], /Cannot read config file/],
    [['--config', configFile(t, '{ oops')], /not valid JSON/],
    [['--config', configFile(t, [])], /must contain a JSON object/],
    [['--config', configFile(t, { crawlr: {} })], /Unknown section "crawlr"/],
    [['--config', configFile(t, { crawler: 'x' })], /"crawler".*must be an object/]
  ]
  for (const [argv, message] of cases) {
    const result = await run(argv)
    assert.equal(result.code, 2, argv.join(' '))
    assert.match(result.err, message)
    assert.equal(result.inserts, 0)
  }
})

test('a failed crawl gives exit code 1', async () => {
  const result = await run(['--url', 'https://a.test'], async () => { throw new Error('store is down') })
  assert.equal(result.code, 1)
  assert.match(result.err, /store is down/)
})

test('the published bin file runs', async () => {
  const pkg = require('../package.json')
  const bin = path.join(__dirname, '..', pkg.bin.gumo)
  const { stdout } = await promisify(execFile)(process.execPath, [bin, '--help'])
  assert.match(stdout, /^Usage: gumo/)
})

test('a full crawl prints a summary and exits by itself', { timeout: 10000 }, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/a']), '/a': page('A') })
  const args = ['-r', path.join(__dirname, 'helpers', 'preload-fakes.js'), path.join(__dirname, '..', 'bin', 'gumo.js')]
  const { stdout } = await promisify(execFile)(process.execPath, [...args, '--url', site.url()], { cwd: os.tmpdir(), timeout: 8000 })
  assert.match(stdout, /Crawled 2 pages\. Stored 2 in Elasticsearch and 2 in Neo4j\./)
})

test('exits with 1 when a store failed, but not for a broken link', async () => {
  const summary = { pages: 1, stored: { elasticsearch: 1, neo4j: 1 } }
  const brokenLink = await run(['--url', 'https://a.test'], async () => ({ ...summary, errors: [{ stage: 'crawl', url: 'x', message: 'HTTP 404' }] }))
  assert.equal(brokenLink.code, 0)
  const badStore = await run(['--url', 'https://a.test'], async () => ({ ...summary, errors: [{ stage: 'neo4j', url: null, message: 'refused' }] }))
  assert.equal(badStore.code, 1)
  const nothing = await run(['--url', 'https://a.test'], async () => ({ pages: 0, stored: { elasticsearch: 0, neo4j: 0 }, errors: [] }))
  assert.equal(nothing.code, 1)
})

// Runs the real command with fake stores in a folder of its own. Resolves to { code, out, err }.
function command (t, args, { onStart = () => {}, files = {} } = {}) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'gumo-cli-'))
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), content)
  const child = spawn(process.execPath, ['-r', path.join(__dirname, 'helpers', 'preload-fakes.js'), path.join(__dirname, '..', 'bin', 'gumo.js'), ...args], { cwd })
  const result = { out: '', err: '', cwd }
  child.stdout.on('data', (text) => { result.out += text })
  child.stderr.on('data', (text) => { result.err += text })
  onStart(child)
  return new Promise((resolve) => child.on('close', (code, signal) => resolve({ ...result, code, signal })))
}

const stateOf = (url, ...events) => [{ gumo: 1, url, depth: 2 }, ...events].map((event) => JSON.stringify(event)).join('\n')

test('--resume goes on with the URL and depth of the file', async (t) => {
  const file = configFile(t, stateOf('https://a.test/'))
  assert.deepEqual((await run(['--resume', file])).configs[0].crawler, { stateFile: file, url: 'https://a.test/', depth: 2 })
  assert.deepEqual((await run(['-r', file, '-u', 'https://a.test#top', '-d', '5'])).configs[0].crawler, { stateFile: file, url: 'https://a.test/', depth: 5 })
  const newFile = `${file}.new`
  assert.deepEqual((await run(['-r', newFile, '-u', 'https://a.test'])).configs[0].crawler, { stateFile: newFile, url: 'https://a.test/' })
})

test('--resume with a file that cannot be used gives a clear message and exit code 2', async (t) => {
  const cases = [
    [['-r', configFile(t, stateOf('https://a.test/')), '-u', 'https://b.test'], /belongs to a crawl of https:\/\/a\.test\/, not https:\/\/b\.test\/\. Leave out --url/],
    [['-r', configFile(t, stateOf('https://a.test/', { finished: true }))], /is finished\. Delete the file/],
    [['-r', configFile(t, 'my notes')], /is not a state file of Gumo/],
    [['-r', os.tmpdir()], /Cannot continue/],
    [['-r', path.join(os.tmpdir(), 'gumo-no-such.state')], /Missing --url/]
  ]
  for (const [argv, message] of cases) {
    const result = await run(argv)
    assert.deepEqual([result.code, result.inserts], [2, 0], argv.join(' '))
    assert.match(result.err, message)
  }
})

test('the summary names only the databases that are on', { timeout: 15000 }, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const crawler = { url: site.url(), saveOutputAsJson: 'Yes' }
  const cases = [
    [{ neo4j: false }, 'Crawled 1 pages. Stored 1 in Elasticsearch.\n'],
    [{ elastic: false }, 'Crawled 1 pages. Stored 1 in Neo4j.\n'],
    [{ elastic: false, neo4j: false }, 'Crawled 1 pages.\n']
  ]
  await Promise.all(cases.map(async ([databases, expected]) => {
    const { code, out } = await command(t, ['-c', 'gumo.json'], { files: { 'gumo.json': JSON.stringify({ ...databases, crawler }) } })
    assert.deepEqual([code, out], [0, expected])
  }))
  const fromFolder = await command(t, ['-u', site.url()], { files: { 'config.json': '{"neo4j":false}' } })
  assert.equal(fromFolder.out, 'Crawled 1 pages. Stored 1 in Elasticsearch.\n')
  const result = await run(['-c', configFile(t, { neo4j: true }), '-u', 'https://a.test'])
  assert.match(result.err, /"neo4j".*must be an object/)
})

test('the other numbers and how to go on are printed', async (t) => {
  const file = configFile(t, stateOf('https://a.test/'))
  const summary = { pages: 5, blockedByRobots: 1, stored: { elasticsearch: 1, neo4j: 1 }, errors: [], unchanged: 2, duplicates: 3, notIndexed: 4, stoppedBy: 'maxPages' }
  const { out, code } = await run(['-r', file], async () => summary)
  assert.equal(code, 0)
  for (const part of ['Skipped 1 pages', '2 pages had not changed', '3 pages were copies', '4 pages asked not', `because of maxPages. To go on: npx gumo --resume ${file}`]) assert.ok(out.includes(part), part)
})

test('Ctrl+C once stores what was read, and --resume reads the rest', { timeout: 20000, skip: process.platform === 'win32' && 'Windows has no SIGINT for other processes' }, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/slow']), '/slow': () => {} })
  const stateFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'gumo-cli-')), 'crawl.state')
  t.after(() => fs.rmSync(path.dirname(stateFile), { recursive: true, force: true }))
  const interrupt = async (child) => {
    while (!site.hit('/slow')) await new Promise((resolve) => setTimeout(resolve, 10))
    child.kill('SIGINT')
  }
  const first = await command(t, ['-u', site.url(), '-r', stateFile], { onStart: interrupt })
  assert.equal(first.code, 130)
  assert.match(first.out, /Crawled 1 pages\. Stored 1 in Elasticsearch and 1 in Neo4j\.\nThe crawl ended early because of signal\. To go on/)
  site.routes['/slow'] = page('Slow')
  site.hits.length = 0
  const second = await command(t, ['-r', stateFile])
  assert.equal(second.code, 0)
  assert.deepEqual(site.paths(), ['/slow'])
})

test('the Ctrl+C handler is gone after a crawl, also when insert() throws at once', async () => {
  const before = process.listenerCount('SIGINT')
  await run(['-u', 'https://a.test'])
  await run(['-u', 'https://a.test'], () => { throw new Error('wrong setting') })
  assert.equal(process.listenerCount('SIGINT'), before)
})
