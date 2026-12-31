const test = require('node:test')
const assert = require('node:assert/strict')
const { parseHtml } = require('../libs/html.js')

test('reads title, meta tags, text, links and base', () => {
  const html = `<html><head><title>My &amp; page</title><base href="/docs/">
    <meta name="Description" content="About"><meta name="keywords" content="a,b"></head>
    <body><h1>Hello</h1>\n\n <p>world &copy;</p><a href="one">1</a><A HREF='two'>2</A><a href=three>3</a></body></html>`
  assert.deepEqual(parseHtml(html), {
    title: 'My & page',
    description: 'About',
    keywords: 'a,b',
    text: 'Hello world ©123',
    links: ['one', 'two', 'three'],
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
