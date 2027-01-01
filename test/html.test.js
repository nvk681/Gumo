const test = require('node:test')
const assert = require('node:assert/strict')
const { isHtml, parseHtml } = require('../libs/html.js')

test('reads title, meta tags, text, links and base', () => {
  const html = `<html><head><title>My &amp; page</title><base href="/docs/">
    <meta name="Description" content="About"><meta name="keywords" content="a,b"></head>
    <body><h1>Hello</h1>\n\n <p>world &copy;</p><a href="one">1</a><A HREF='two'>2</A><a href=three>3</a></body></html>`
  const { title, description, keywords, text, links, base } = parseHtml(html)
  assert.deepEqual({ title, description, keywords, text, links, base }, {
    title: 'My & page',
    description: 'About',
    keywords: 'a,b',
    text: 'Hello world © 123',
    links: ['one', 'two', 'three'].map((href) => ({ href, nofollow: false })),
    base: '/docs/'
  })
})

test('meta title and the older key-words tag win', () => {
  const page = parseHtml('<title>T</title><meta name="title" content="M"><meta name="keywords" content="new"><meta name="key-words" content="old">')
  assert.equal(page.title, 'M')
  assert.equal(page.keywords, 'old')
})

test('scripts, styles, comments and SVG titles are not page text or links', () => {
  const page = parseHtml('<title>T</title><style>a{}</style><script>"<a href=/no>"</script><!-- <a href="/no"> --><svg><title>icon</title></svg>ok')
  assert.equal(page.title, 'T')
  assert.equal(page.text, 'ok')
  assert.deepEqual(page.links, [])
})

test('survives broken and deeply nested pages', () => {
  assert.equal(parseHtml('').title, '')
  assert.equal(parseHtml('<p>unclosed <b>tags').text, 'unclosed tags')
  assert.equal(parseHtml('<b>'.repeat(50000) + 'deep').text, 'deep')
})

test('keeps words of separate elements apart, but not parts of one word', () => {
  const text = (html) => parseHtml(html).text
  assert.equal(text('<ul><li>One</li><li>Two</li></ul>'), 'One Two')
  assert.equal(text('<table><tr><td>a</td><td>b</td></tr></table>c<br>d'), 'a b c d')
  assert.equal(text('un<b>believ</b>able'), 'unbelievable')
})

test('recognizes web pages by their content type', () => {
  for (const type of ['text/html', 'Text/HTML; charset=utf-8', 'application/xhtml+xml']) assert.equal(isHtml(type), true, type)
  for (const type of ['text/plain', 'text/htmlx', 'application/pdf', '', null, undefined]) assert.equal(isHtml(type), false, String(type))
})
