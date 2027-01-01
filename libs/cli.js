const fs = require('fs')
const path = require('path')
const { parseArgs } = require('util')
const { version } = require('../package.json')

const HELP = `Usage: gumo --url <site> [options]

Crawl a website, store its pages in Elasticsearch and its link graph in Neo4j.

Options:
  -u, --url <site>      Page to start from (http or https)
  -d, --depth <number>  How many levels of links to follow, 1 to 999 (default: 3)
  -c, --config <file>   JSON file with the same options as configure()
  -h, --help            Show this help
  -v, --version         Show the version

--url and --depth override the config file.

Example:
  npx gumo --url https://example.com --depth 2
`

const SECTIONS = ['crawler', 'elastic', 'neo4j', 'security']

// A mistake in what the user typed: show the message, not a stack trace.
class UsageError extends Error {}

function isObject (value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readConfigFile (file) {
  let text
  try {
    text = fs.readFileSync(path.resolve(file), 'utf8')
  } catch (error) {
    throw new UsageError(`Cannot read config file "${file}" (${error.code})`)
  }
  let config
  try {
    config = JSON.parse(text)
  } catch (error) {
    throw new UsageError(`Config file "${file}" is not valid JSON: ${error.message}`)
  }
  if (!isObject(config)) throw new UsageError(`Config file "${file}" must contain a JSON object`)
  for (const [key, value] of Object.entries(config)) {
    if (!SECTIONS.includes(key)) {
      throw new UsageError(`Unknown section "${key}" in "${file}". Expected: ${SECTIONS.join(', ')}`)
    }
    if (!isObject(value)) throw new UsageError(`"${key}" in "${file}" must be an object`)
  }
  return config
}

function checkUrl (value) {
  if (!value) throw new UsageError('Missing --url. Example: gumo --url https://example.com')
  const url = URL.canParse(value) ? new URL(value) : null
  if (!url || !['http:', 'https:'].includes(url.protocol)) {
    throw new UsageError(`Invalid url "${value}". It must start with http:// or https://`)
  }
  return url.href
}

function checkDepth (value) {
  const depth = Number(value)
  if (!Number.isInteger(depth) || depth < 1 || depth > 999) {
    throw new UsageError(`Invalid depth "${value}". It must be a whole number from 1 to 999`)
  }
  return depth
}

// Turns command line arguments into the object that configure() accepts.
function parse (argv) {
  let values
  try {
    values = parseArgs({
      args: argv,
      options: {
        url: { type: 'string', short: 'u' },
        depth: { type: 'string', short: 'd' },
        config: { type: 'string', short: 'c' },
        help: { type: 'boolean', short: 'h' },
        version: { type: 'boolean', short: 'v' }
      }
    }).values
  } catch (error) {
    throw new UsageError(error.message)
  }
  if (values.help) return { help: true }
  if (values.version) return { version: true }

  const config = values.config === undefined ? {} : readConfigFile(values.config)
  const crawler = { ...config.crawler }
  crawler.url = checkUrl(values.url ?? crawler.url)
  const depth = values.depth ?? crawler.depth
  if (depth !== undefined) crawler.depth = checkDepth(depth)
  return { config: { ...config, crawler } }
}

// Returns the process exit code: 0 success, 1 crawl failed, 2 wrong usage.
async function main (argv, { stdout = process.stdout, stderr = process.stderr, loadGumo = () => require('../gumo.js') } = {}) {
  try {
    const options = parse(argv)
    if (options.help) {
      stdout.write(HELP)
      return 0
    }
    if (options.version) {
      stdout.write(`${version}\n`)
      return 0
    }
    const Gumo = loadGumo()
    const gumo = new Gumo()
    gumo.configure(options.config)
    const { pages, blockedByRobots, stored, errors } = await gumo.insert()
    stdout.write(`Crawled ${pages} pages. Stored ${stored.elasticsearch} in Elasticsearch and ${stored.neo4j} in Neo4j.\n`)
    if (blockedByRobots > 0) stdout.write(`Skipped ${blockedByRobots} pages because of robots.txt.\n`)
    if (errors.length > 0) stderr.write(`${errors.length} problems were reported.\n`)
    // Broken links are normal on a real site. Anything else means data is missing.
    const lostData = errors.some((error) => error.stage !== 'crawl')
    return pages === 0 || lostData ? 1 : 0
  } catch (error) {
    if (error instanceof UsageError) {
      stderr.write(`gumo: ${error.message}\nRun "gumo --help" for usage.\n`)
      return 2
    }
    stderr.write(`gumo: ${error.message || error}\n`)
    return 1
  }
}

module.exports = { main }
