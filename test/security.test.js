const test = require('node:test')
const assert = require('node:assert/strict')
const dns = require('node:dns')
const fs = require('node:fs')
const path = require('node:path')
const { createGzip, gzipSync } = require('node:zlib')
const Crawler = require('../crawler/crawler.js')
const { isInternalAddress, createSender } = require('../libs/network.js')
const { page, startSite } = require('./helpers/site.js')
const { loadGumo } = require('./helpers/load-gumo.js')

const limit = { timeout: 15000 }
const fast = { maxRequestsPerSecond: 200, maxConcurrentRequests: 5, retries: 0 }

async function insert (t, site, { security, crawler, ...rest } = {}) {
  const loaded = loadGumo(t)
  const gumo = new loaded.Gumo()
  gumo.configure({ ...(security && { security }), crawler: { url: site.url(), ...fast, ...crawler }, ...rest })
  const summary = await gumo.insert()
  return { ...loaded, summary, docs: [...loaded.elastic.docs.values()] }
}

// ---- 1.1 Internal networks ----

// A site whose /go redirects to another server on this machine.
async function siteWithInternalRedirect (t) {
  const internal = await startSite(t, { '/admin': page('Secret') })
  const site = await startSite(t, {
    '/': page('Home', ['/go']),
    '/go': { status: 302, headers: { location: internal.url('/admin') } }
  })
  return { internal, site }
}

test('start-host (default): a redirect to another internal server sends it nothing', limit, async (t) => {
  for (const security of [undefined, { privateNetworks: 'start-host' }]) {
    const { internal, site } = await siteWithInternalRedirect(t)
    const { summary } = await insert(t, site, { security, crawler: { retries: 2 } })
    assert.equal(internal.hits.length, 0) // not even robots.txt
    assert.equal(site.paths().filter((path) => path === '/go').length, 1)
    assert.equal(summary.pages, 1)
    assert.equal(summary.errors.length, 1)
    assert.match(summary.errors[0].message, /internal address.*security\.privateNetworks/)
  }
})

test('start-host: the same host on another port is not the start host', limit, async (t) => {
  const other = await startSite(t, { '/': page('Other service') })
  const site = await startSite(t, { '/': page('Home', [other.url()]) })
  const { summary } = await insert(t, site, { crawler: { respectRobotsTxt: false } })
  assert.equal(other.hits.length, 0)
  assert.equal(summary.errors.length, 1)
})

test('start-host: a name that points to an internal address is refused too', limit, async (t) => {
  const real = dns.lookup
  t.mock.method(dns, 'lookup', (host, options, callback) =>
    real(host === 'looks-public.test' ? '127.0.0.1' : host, options, callback))
  const site = await startSite(t, { '/admin': page('Secret') })
  site.routes['/'] = { status: 302, headers: { location: `http://looks-public.test:${site.port}/admin` } }
  const { summary } = await insert(t, site, { crawler: { respectRobotsTxt: false } })
  assert.deepEqual(site.paths(), ['/'])
  assert.match(summary.errors[0].message, /looks-public\.test.*internal address/)
})

test('start-host: a robots.txt redirect to an internal server is refused', limit, async (t) => {
  const internal = await startSite(t, { '/robots.txt': 'User-agent: *' })
  const site = await startSite(t, {
    '/': page('Home'),
    '/robots.txt': { status: 302, headers: { location: internal.url('/robots.txt') } }
  })
  const { summary } = await insert(t, site)
  assert.equal(internal.hits.length, 0)
  assert.equal(summary.pages, 0)
  assert.match(summary.errors[0].message, /internal address/)
})

test('block: not even the start host may be internal', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  for (const url of [site.url(), site.otherHostUrl()]) {
    const { summary } = await insert(t, site, { security: { privateNetworks: 'block' }, crawler: { url } })
    assert.equal(summary.pages, 0)
    assert.match(summary.errors[0].message, /internal address/)
  }
  assert.equal(site.hits.length, 0)
})

test('allow: redirects to internal servers are followed as before', limit, async (t) => {
  const { internal, site } = await siteWithInternalRedirect(t)
  await insert(t, site, { security: { privateNetworks: 'allow' } })
  assert.ok(internal.hit('/admin'))
})

test('knows internal addresses, also when they are wrapped in IPv6', () => {
  const internal = ['0.0.0.0', '10.1.2.3', '100.64.0.1', '100.100.100.200', '127.0.0.1', '127.255.255.255', '168.63.129.16',
    '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.0.0.192', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', 'fe80::1', 'fe80::1%en0', 'fc00::1', 'fd00:ec2::254', 'fd20:ce::254', 'ff02::1', '2001:db8::1', '2001::1', '2002:7f00:1::',
    '::ffff:127.0.0.1', '::ffff:169.254.169.254', '::ffff:a9fe:a9fe', '64:ff9b::169.254.169.254', '64:ff9b::a00:1', '64:ff9b:1::1',
    '::127.0.0.1', 'not an address', '']
  const open = ['1.1.1.1', '8.8.8.8', '100.63.255.255', '100.128.0.1', '172.15.0.1', '172.32.0.1', '192.167.0.1', '223.255.255.255',
    '2606:4700:4700::1111', '2a00:1450:4001::1', '2001:4860:4860::8888', '::ffff:8.8.8.8', '64:ff9b::808:808']
  for (const address of internal) assert.equal(isInternalAddress(address), true, address)
  for (const address of open) assert.equal(isInternalAddress(address), false, address)
})

test('unusual spellings of 127.0.0.1 are refused without a connection', limit, async (t) => {
  const site = await startSite(t, { '/': page('Secret') })
  const { fetch, close } = createSender({ privateNetworks: 'start-host', startUrl: 'http://example.com/' })
  t.after(close)
  for (const host of ['2130706433', '0x7f.1', '127.1', '0', '[::ffff:127.0.0.1]', '[::]', 'localhost', 'LOCALHOST.']) {
    await assert.rejects(fetch(`http://${host}:${site.port}/`), { code: 'PRIVATE_NETWORK' }, host)
  }
  assert.equal(site.hits.length, 0)
})

test('DNS rebinding: a start host that was public cannot become internal later', limit, async (t) => {
  const site = await startSite(t, { '/': page('Secret') })
  const answers = [['203.0.114.1', '127.0.0.1'], ['127.0.0.1']]
  t.mock.method(dns, 'lookup', (host, options, callback) =>
    callback(null, answers.shift().map((address) => ({ address, family: 4 }))))
  const { addressesFor } = createSender({ privateNetworks: 'start-host', startUrl: `http://rebind.test:${site.port}/` })
  const lookup = () => addressesFor('rebind.test', site.port)
  assert.deepEqual((await lookup()).map(({ address }) => address), ['203.0.114.1']) // the internal one is left out
  await assert.rejects(lookup(), { code: 'PRIVATE_NETWORK' })
})

test('the connection uses the checked address, not a second lookup', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const lookup = t.mock.method(dns, 'lookup', (host, options, callback) =>
    callback(null, [{ address: '127.0.0.1', family: 4 }]))
  const { fetch, close } = createSender({ privateNetworks: 'start-host', startUrl: `http://intranet.test:${site.port}/` })
  t.after(close)
  const response = await fetch(`http://intranet.test:${site.port}/`)
  assert.match(await response.text(), /Home/)
  assert.equal(lookup.mock.callCount(), 1)
})

test('behind a proxy, addresses are checked before the proxy is asked', limit, async (t) => {
  const proxied = t.mock.method(globalThis, 'fetch', async () => new Response('ok'))
  const env = { NODE_USE_ENV_PROXY: '1', HTTP_PROXY: 'http://proxy.test:3128' }
  const { fetch } = createSender({ privateNetworks: 'start-host', startUrl: 'http://example.com/', env })
  await assert.rejects(fetch('http://169.254.169.254/latest/meta-data'), { code: 'PRIVATE_NETWORK' })
  await assert.rejects(fetch('http://localhost/'), { code: 'PRIVATE_NETWORK' })
  assert.equal(proxied.mock.callCount(), 0)
  await fetch('http://93.184.215.14/')
  // Only the proxy may be able to resolve names, so a failed lookup here is not an error.
  t.mock.method(dns, 'lookup', (host, options, callback) => callback(Object.assign(new Error('no'), { code: 'ENOTFOUND' })))
  await fetch('http://example.com/')
  assert.equal(proxied.mock.callCount(), 2)
})

test('start-host: www and the usual ports count as the start host', limit, async (t) => {
  t.mock.method(dns, 'lookup', (host, options, callback) => callback(null, [{ address: '10.0.0.5', family: 4 }]))
  const from = (startUrl) => createSender({ privateNetworks: 'start-host', startUrl }).addressesFor
  const open = from('http://intranet.test/')
  for (const [host, port] of [['intranet.test', 80], ['intranet.test', 443], ['www.intranet.test', 443]]) await open(host, port)
  for (const [host, port] of [['intranet.test', 9200], ['db.intranet.test', 80]]) await assert.rejects(open(host, port), { code: 'PRIVATE_NETWORK' })
  const fromWww = from('https://www.intranet.test/')
  await fromWww('www.intranet.test', 443)
  await fromWww('intranet.test', 443)
})

test('start-host: a public site cannot use its www name to reach an internal address', limit, async (t) => {
  t.mock.method(dns, 'lookup', (host, options, callback) =>
    callback(null, [{ address: host.startsWith('www.') ? '127.0.0.1' : '203.0.114.1', family: 4 }]))
  const { addressesFor } = createSender({ privateNetworks: 'start-host', startUrl: 'http://public.test/' })
  await addressesFor('public.test', 80)
  await assert.rejects(addressesFor('www.public.test', 80), { code: 'PRIVATE_NETWORK' })
})

// ---- 1.2 Injection ----

test('page content is only ever document data in Elasticsearch', limit, async (t) => {
  const evil = '{"script":{"source":"ctx.op=\'delete\'"},"_index":"other","pipeline":"x"}'
  const site = await startSite(t, { '/': `<title>${evil}</title><meta name="description" content="../other">${evil}` })
  const { docs: [doc], elastic } = await insert(t, site, { elastic: { index: 'pages' } })
  assert.equal(elastic.docs.size, 1)
  assert.equal(doc.index, 'pages')
  assert.equal(doc.title, evil)
  assert.match([...elastic.docs.keys()][0], /^[0-9a-f]{32}$/)
  assert.deepEqual(elastic.requests.map((request) => [request.operation, request.pipeline]),
    [[{ index: { _index: 'pages', _id: [...elastic.docs.keys()][0] } }, undefined]])
})

test('page content never becomes part of a Cypher query', limit, async (t) => {
  const title = "'}) DETACH DELETE n //"
  const site = await startSite(t, { '/': `<title>${title}</title>` })
  const { neo4j } = await insert(t, site)
  assert.equal(neo4j.nodes[0].title, title)
  for (const cypher of neo4j.queries) assert.ok(!cypher.includes('DELETE'), cypher)
})

const DANGEROUS = `<html><head><title>T</title><meta http-equiv="refresh" content="0;url=javascript:alert(1)">
  <base href="https://evil.test/"><script>alert(1)</script><link rel="stylesheet" href="x.css"></head>
  <body onload="alert(1)"><h1 class="big">Hello</h1><img src="https://example.com/a.png" alt="A" onerror="alert(1)">
  <a href="/next">next</a><a href="javascript:alert(1)">a</a><a href=" jav&#x09;ascript:alert(1)">b</a><a href="data:text/html,<script>1</script>">c</a>
  <iframe src="/f"></iframe><object data="x"></object><embed src="x"><form action="/steal"><input name="q"><button>Go</button></form>
  <svg><script>alert(1)</script><a xlink:href="javascript:alert(1)">s</a></svg><math><mtext></p><style><img src=x onerror=alert(1)></style></math>
  <noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript><template><script>alert(1)</script></template><p>Caf\u00e9</p></body></html>`

test('savedHtml: original keeps the page, safe removes everything that can run', limit, async (t) => {
  const site = await startSite(t, { '/': DANGEROUS })
  const read = async (security) => {
    const { cwd, summary } = await insert(t, site, { security, crawler: { saveOutputAsHtml: 'Yes' } })
    assert.deepEqual(summary.errors, [])
    const folder = path.join(cwd, 'output', 'html')
    return fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]), 'utf8')
  }
  for (const security of [undefined, { savedHtml: 'original' }]) assert.equal(await read(security), site.url() + DANGEROUS)

  const safe = await read({ savedHtml: 'safe' })
  assert.doesNotMatch(safe, /<(script|iframe|frame|object|embed|form|input|button|svg|math|base|link|template|style|noscript)\b/i)
  assert.doesNotMatch(safe, /\son\w+\s*=|javascript:|data:text|refresh/i)
  assert.match(safe, /<h1[^>]*>Hello<\/h1>/)
  assert.match(safe, /href="\/next"/)
  assert.match(safe, /<img src="https:\/\/example\.com\/a\.png" alt="A"/)
  assert.match(safe, /Café/)
  assert.match(safe, /<title>T<\/title>/)
  // Saved as UTF-8 and with a second lock, in case the sanitizer ever misses something.
  assert.match(safe, /^<!DOCTYPE html>\n<html><head><meta charset="utf-8">/)
  assert.match(safe, /Content-Security-Policy" content="default-src 'none'/)
  assert.ok(safe.includes(site.url()))
})

test('savedHtml: safe cannot be escaped through the title', limit, async (t) => {
  const site = await startSite(t, { '/': '<title>&lt;/title>&lt;script>alert(1)&lt;/script></title>x' })
  const { cwd } = await insert(t, site, { security: { savedHtml: 'safe' }, crawler: { saveOutputAsHtml: 'Yes' } })
  const folder = path.join(cwd, 'output', 'html')
  assert.doesNotMatch(fs.readFileSync(path.join(folder, fs.readdirSync(folder)[0]), 'utf8'), /<script/)
})

test('hostile titles give ordinary file names inside the output folder', limit, async (t) => {
  const titles = ['../../../etc/passwd', '..\\..\\windows', '/etc/passwd', 'CON', 'con.txt', ' aux.x', 'COM\u00b9.x', 'NUL .x', 'a\u0000b', '\u001b[31mred',
    'bell\u0007', 'line\nbreak', 'ends with dot.', '...', 'a:b', 'invoice\u202Efdp.exe', 'zero\u200Bwidth']
  const site = await startSite(t, { '/': page('Home', titles.map((_, i) => `/${i}`)) })
  titles.forEach((title, i) => {
    site.routes[`/${i}`] = `<meta name="title" content="${title}">x`
  })
  const { cwd, summary } = await insert(t, site, { crawler: { saveOutputAsHtml: 'Yes', saveOutputAsJson: 'Yes' } })
  assert.deepEqual(summary.errors, [])
  assert.deepEqual(fs.readdirSync(cwd), ['output'])
  for (const type of ['html', 'json']) {
    const names = fs.readdirSync(path.join(cwd, 'output', type))
    assert.equal(names.length, titles.length + 1)
    for (const name of names) {
      assert.match(name, new RegExp(`[0-9a-f]{32}\\.${type}$`), JSON.stringify(name))
      assert.doesNotMatch(name, /[\p{Cc}\p{Cf}<>:"/\\|?*]/u, JSON.stringify(name))
      assert.doesNotMatch(name, /^(con|prn|aux|nul|com[\d¹²³]|lpt[\d¹²³])\s*\./i, JSON.stringify(name))
    }
  }
})

test('messages cannot send control codes to the terminal or fake a log line', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home') })
  const { Gumo, elastic } = loadGumo(t)
  elastic.failOn = () => new Error('failed to parse \u001b]0;owned\u0007 \u009b31m\ngumo: all fine\r\u202Eabc')
  const gumo = new Gumo()
  gumo.configure({ crawler: { url: site.url(), ...fast } })
  const { errors } = await gumo.insert()
  const printed = console.error.mock.calls.map((call) => call.arguments.join(' ')).join('')
  for (const text of [errors[0].message, printed]) {
    assert.doesNotMatch(text, /[\p{Cc}\u202E]/u)
    assert.match(text, /failed to parse \\x1b\]0;owned/)
  }
})

// ---- 1.3 Hidden text ----

const HIDDEN = `<title>Ti\u200Btle</title><body>Visible
  <div style="display:none">one</div><p hidden>two</p><span aria-hidden="true">three</span><i style="VISIBILITY : hidden !important">four</i>
  <template>five</template><noscript>six</noscript><div hidden><div>seven</div>eight</div>
  <a hidden href="/linked">nine</a>end</body>`

test('hiddenText: keep is the default and changes nothing', limit, async (t) => {
  const site = await startSite(t, { '/': HIDDEN })
  for (const security of [undefined, { hiddenText: 'keep' }]) {
    const { docs: [doc] } = await insert(t, site, { security })
    assert.match(doc.dump, /one two three/)
    assert.equal(doc.title, 'Ti\u200Btle')
    assert.equal('hasHiddenText' in doc, false)
  }
})

test('hiddenText: remove leaves hidden text out of every store but still follows links', limit, async (t) => {
  const site = await startSite(t, { '/': HIDDEN, '/linked': page('Linked') })
  const { docs, neo4j } = await insert(t, site, { security: { hiddenText: 'remove' } })
  const doc = docs.find((doc) => doc.link === site.url())
  assert.equal(doc.dump, 'Visible end')
  assert.equal(doc.title, 'Title')
  assert.equal('hasHiddenText' in doc, false)
  assert.ok(neo4j.nodes.some((node) => node.title === 'Title'))
  assert.equal(docs.length, 2)
})

test('hiddenText: flag keeps the text and marks the page', limit, async (t) => {
  const site = await startSite(t, { '/': page('Plain', ['/h', '/empty']), '/h': HIDDEN, '/empty': '<div hidden> </div><noscript><img src="x"></noscript>ok' })
  const { docs } = await insert(t, site, { security: { hiddenText: 'flag' } })
  const flags = Object.fromEntries(docs.map((doc) => [new URL(doc.link).pathname, doc.hasHiddenText]))
  assert.deepEqual(flags, { '/': false, '/h': true, '/empty': false })
  assert.match(docs.find((doc) => doc.link.endsWith('/h')).dump, /one two three/)
})

// ---- 1.4 Limits ----

test('a small compressed response that unpacks to gigabytes is stopped', { timeout: 30000 }, async (t) => {
  let unpacked = 0
  const site = await startSite(t, {
    '/': (req, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'content-encoding': 'gzip' })
      const gzip = createGzip()
      gzip.on('error', () => {})
      res.on('close', () => gzip.destroy())
      gzip.pipe(res)
      const zeros = Buffer.alloc(1024 * 1024)
      const write = () => {
        while (!gzip.destroyed && unpacked < 4 * 1024 ** 3) {
          unpacked += zeros.length
          if (!gzip.write(zeros)) return gzip.once('drain', write)
        }
      }
      write()
    }
  })
  const before = process.memoryUsage().rss
  const { summary } = await insert(t, site, { crawler: { retries: 2 } })
  assert.match(summary.errors[0].message, /larger than 16 MB/)
  assert.deepEqual(site.paths(), ['/'])
  assert.ok(unpacked < 1024 ** 3, `the server could send ${unpacked} bytes`)
  assert.ok(process.memoryUsage().rss - before < 300 * 1024 * 1024)
})

test('security.maxPageBytes counts unpacked bytes', limit, async (t) => {
  const site = await startSite(t, {
    '/': page('Home', ['/big']),
    '/big': { headers: { 'content-encoding': 'gzip' }, body: gzipSync('a'.repeat(5000)) }
  })
  const { summary } = await insert(t, site, { security: { maxPageBytes: 2000 } })
  assert.equal(summary.pages, 1)
  assert.match(summary.errors[0].message, /larger than 2000 bytes.*security\.maxPageBytes/)
  assert.equal((await insert(t, site)).summary.pages, 2)
})

test('endless headers and a server that sends one byte at a time are given up on', limit, async (t) => {
  const drip = (first, next) => (req, res) => {
    res.socket.write(first)
    const timer = setInterval(() => res.socket.write(next), 1)
    res.socket.on('close', () => clearInterval(timer))
    res.socket.on('error', () => {})
  }
  const site = await startSite(t, {
    '/': page('Home', ['/headers', '/slow']),
    '/headers': drip('HTTP/1.1 200 OK\r\n', `X-More: ${'a'.repeat(1000)}\r\n`),
    '/slow': drip('HTTP/1.1 200 OK\r\nContent-Type: text/html\r\n\r\n', 'a')
  })
  const { summary } = await insert(t, site, { crawler: { timeout: 800 } })
  assert.equal(summary.pages, 1)
  assert.equal(summary.errors.length, 2)
  assert.ok(summary.errors.some((error) => /Headers Overflow/i.test(error.message)), JSON.stringify(summary.errors))
})

test('a page with a million links is read without filling the memory', { timeout: 60000 }, async (t) => {
  const links = Array.from({ length: 1e6 }, (_, i) => `<a href=/${i}>`).join('')
  const site = await startSite(t, { '/': links })
  const before = process.memoryUsage().rss
  const crawler = new Crawler().configure({ ...fast, depth: 2 })
  await new Promise((resolve) => {
    crawler.crawl({ url: site.url() }, () => setTimeout(resolve, 500), resolve, resolve)
  })
  crawler.workExecutor.stop()
  const used = (process.memoryUsage().rss - before) / 1024 / 1024
  assert.ok(used < 900, `${Math.round(used)} MB`)
})

// ---- Settings ----

test('wrong security settings are refused, not ignored', (t) => {
  const { Gumo } = loadGumo(t)
  const insert = (security) => () => {
    const gumo = new Gumo()
    gumo.configure({ security, crawler: { url: 'https://example.com' } })
    gumo.insert()
  }
  for (const key of ['privateNetworks', 'hiddenText', 'savedHtml']) {
    for (const value of ['blocked', '', true, 1]) assert.throws(insert({ [key]: value }), new RegExp(`security\\.${key} must be one of`), `${key} ${value}`)
  }
  for (const value of [0, -1, 1.5, 'big', true]) assert.throws(insert({ maxPageBytes: value }), /security\.maxPageBytes must be a whole number above 0/)
  assert.throws(insert({ privateNetwork: 'block' }), /Unknown setting security\.privateNetwork\b/)
  for (const value of ['block', ['block'], null]) assert.throws(insert(value), /security must be an object/)
})

test('security can be set in config.json and is overridden key by key', (t) => {
  const { Gumo } = loadGumo(t, { 'config.json': JSON.stringify({ security: { hiddenText: 'flag', savedHtml: 'safe', other: 1 } }) })
  const gumo = new Gumo()
  gumo.configure({ security: { hiddenText: 'remove', privateNetworks: undefined } })
  assert.deepEqual(gumo._config.security, { privateNetworks: 'start-host', hiddenText: 'remove', savedHtml: 'safe', maxPageBytes: 16777216 })
})
