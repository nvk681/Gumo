// Loads a fresh copy of gumo.js wired to the fake stores, from an empty folder.
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { createFakeElastic, createFakeNeo4j } = require('./fakes.js')

const root = path.join(__dirname, '..', '..')

function fakeModule (name, exports) {
  const id = require.resolve(name)
  require.cache[id] = { id, filename: id, loaded: true, exports }
}

// files: optional { 'config.json': '...' } to create in the working folder first.
function loadGumo (t, files = {}) {
  const previousCwd = process.cwd()
  const cwd = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gumo-test-')))
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(cwd, name), content)
  process.chdir(cwd)
  t.after(() => {
    process.chdir(previousCwd)
    fs.rmSync(cwd, { recursive: true, force: true })
  })

  const elastic = createFakeElastic()
  const neo4j = createFakeNeo4j()
  fakeModule('@elastic/elasticsearch', elastic.module)
  fakeModule('neo4j-driver', neo4j.module)
  for (const file of Object.keys(require.cache)) {
    const isOurs = file.startsWith(root) && !file.includes('node_modules') && !file.includes(`${path.sep}test${path.sep}`)
    if (isOurs) delete require.cache[file]
  }
  t.mock.method(console, 'log', () => {})
  t.mock.method(console, 'error', () => {})

  return { Gumo: require('../../gumo.js'), elastic: elastic.store, neo4j: neo4j.store, cwd }
}

async function waitFor (check, message = 'condition', timeout = 3000) {
  const end = Date.now() + timeout
  while (!check()) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${message}`)
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
}

module.exports = { loadGumo, waitFor }
