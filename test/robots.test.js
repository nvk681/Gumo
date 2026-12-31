const test = require('node:test')
const assert = require('node:assert/strict')
const { parseRobots } = require('../libs/robots.js')

function allowed (text, path) {
  return parseRobots(text, 'gumo')(path)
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
