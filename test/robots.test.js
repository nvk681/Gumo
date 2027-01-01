const test = require('node:test')
const assert = require('node:assert/strict')
const { parseRobots } = require('../libs/robots.js')

function allowed (text, path) {
  return parseRobots(text, 'gumo').isAllowed(path)
}

test('allows everything when there are no rules', () => {
  assert.equal(allowed('', '/a'), true)
  assert.equal(allowed('User-agent: *\nDisallow:', '/a'), true)
  assert.equal(allowed('<html>not a robots file</html>', '/a'), true)
})

test('follows Disallow and Allow, the longest rule wins', () => {
  const text = 'User-agent: *\nDisallow: /private\nAllow: /private/open'
  assert.equal(allowed(text, '/public'), true)
  assert.equal(allowed(text, '/private/x'), false)
  assert.equal(allowed(text, '/private/open/x'), true)
  assert.equal(allowed('User-agent: *\nDisallow: /a\nAllow: /a', '/a'), true)
})

test('a group for gumo replaces the * group', () => {
  const text = 'User-agent: *\nDisallow: /\n\nUser-agent: other\nUser-agent: Gumo\nDisallow: /no # comment'
  assert.equal(allowed(text, '/yes'), true)
  assert.equal(allowed(text, '/no'), false)
})

test('supports * and $ in rules', () => {
  const text = 'User-agent: *\nDisallow: /*.pdf$\nDisallow: /a/*/z\nDisallow: /*?print='
  assert.equal(allowed(text, '/x/file.pdf'), false)
  assert.equal(allowed(text, '/x/file.pdf?v=1'), true)
  assert.equal(allowed(text, '/a/b/c/z1'), false)
  assert.equal(allowed(text, '/a/z'), true)
  assert.equal(allowed(text, '/page?print=1'), false)
})

test('matches non-English paths', () => {
  assert.equal(allowed('User-agent: *\nDisallow: /蜘蛛', new URL('http://x/蜘蛛').pathname), false)
})

test('a hostile rule cannot slow matching down', () => {
  const start = Date.now()
  allowed(`User-agent: *\nDisallow: /${'*a'.repeat(5000)}b$`, `/${'a'.repeat(5000)}`)
  assert.ok(Date.now() - start < 500)
})

test('reads Crawl-delay for the right agent, in milliseconds', () => {
  const delay = (text) => parseRobots(text, 'gumo').crawlDelay
  assert.equal(delay('User-agent: *\nDisallow: /a'), 0)
  assert.equal(delay('User-agent: *\nCrawl-delay: 2'), 2000)
  assert.equal(delay('User-agent: *\nCrawl-delay: 0.5 # half a second'), 500)
  assert.equal(delay('User-agent: *\nCrawl-delay: 9\n\nUser-agent: gumo\nCrawl-delay: 1'), 1000)
  assert.equal(delay('User-agent: *\nCrawl-delay: 9\n\nUser-agent: gumo\nDisallow: /a'), 0)
  assert.equal(delay('Crawl-delay: 9\nUser-agent: *\nDisallow:'), 0)
})

test('ignores an invalid Crawl-delay and limits an extreme one', () => {
  const delay = (value) => parseRobots(`User-agent: *\nCrawl-delay: ${value}`, 'gumo').crawlDelay
  for (const value of ['', 'soon', '-5', 'NaN', 'Infinity', '1e9']) assert.equal(delay(value), 0, value)
  assert.equal(delay('86400'), 30000)
})
