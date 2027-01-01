const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const { page } = require('./helpers/site.js')
const { openSite } = require('./helpers/crawl-site.js')
const { readContent, toMarkdownFile } = require('../libs/content.js')

const limit = { timeout: 8000 }
const url = 'https://a.test/dir/page'
const read = (html, options, base) => readContent(html, url, base, options)
const markdown = (html) => read(`<main>${html}</main>`, { wantsMarkdown: true }).markdown
const mainText = (html) => read(html, { wantsMainText: true }).mainText

test('extract: text, attributes, lists and absolute addresses', () => {
  const html = '<p class="price"> 5 <b>EUR</b><script>x</script></p><p class="price">6</p><img src="a.png"><img src="/b.png"><img alt="x"><i data-id="7"></i>'
  const { extract } = read(html, {
    extract: {
      price: '.price', prices: { selector: '.price', all: true }, id: { selector: 'i', attr: 'data-id' },
      images: { selector: 'img', attr: 'src', all: true }, none: '.none', noneAll: { selector: '.none', all: true }
    }
  })
  assert.deepEqual(extract, { price: '5 EUR', prices: ['5 EUR', '6'], id: '7', images: ['https://a.test/dir/a.png', 'https://a.test/b.png'], noneAll: [] })
  assert.deepEqual(read('<img src="a.png">', { extract: { i: { selector: 'img', attr: 'src' } } }, '/base/').extract, { i: 'https://a.test/base/a.png' })
})

test('extract: reaches the stored page, and wrong rules are refused', limit, async (t) => {
  const { crawl, site } = await openSite(t, { '/': '<b class="p">5</b>' })
  assert.deepEqual((await crawl({ extract: { price: '.p' } })).docs['/'].extract, { price: '5' })
  const requests = site.hits.length
  for (const [extract, message] of [
    ['x', /must be an object/], [{ a: '' }, /needs a CSS selector/], [{ a: 5 }, /needs a CSS selector/], [{ a: null }, /needs a CSS selector/],
    [{ a: 'p[' }, /extract\.a/], [{ a: ':nope(x)' }, /extract\.a/], [{ 'a.b': 'p' }, /must not contain a dot/], [{ _a: 'p' }, /must not contain a dot or start/],
    [{ a: { selector: 'p', attr: 5 } }, /attr/], [{ a: { selector: 'p', all: 'yes' } }, /all/], [{ a: { selector: 'p', al: true } }, /unknown setting al/]
  ]) await assert.rejects(crawl({ extract }), message, JSON.stringify(extract))
  assert.equal(site.hits.length, requests)
})

test('mainText: leaves out menus, footers and lists of links', () => {
  const text = 'The story goes on and on about spiders. '.repeat(5)
  const extras = '<header>Logo</header><nav>Menu</nav><div class="cookie-banner">Cookies?</div><ul><li><a>One</a><li><a>Two</a><li><a>Three</a></ul>'
  const expected = text.trim()
  assert.equal(mainText(`${extras}<div><p>${text}</p></div><footer>Imprint</footer>`), expected)
  assert.equal(mainText(`${extras}<main><p>${text}</p><aside>Ad</aside></main><p>outside</p>`), expected)
  assert.equal(mainText(`${extras}<article><header>Title</header><p>${text}</p></article>`), `Title ${expected}`)
  assert.equal(mainText('<article>A</article><article>B</article>'), 'A B')
  assert.equal(mainText('<main></main><p>Only here</p>'), 'Only here')
  assert.equal(mainText(''), '')
})

test('mainText: text with many links and a page inside an element named menu is kept', () => {
  assert.equal(mainText('<body class="has-menu"><div id="menu"><p>All the text there is</p></div></body>'), 'All the text there is')
  assert.equal(mainText('<p>x</p><ul><li><a>One</a><li><a>Two</a><li><a>Three</a></ul>'), 'x One Two Three')
})

test('hidden text is left out of fields, main text and Markdown with hiddenText: remove', () => {
  const html = '<main><p class="p">Shown<span style="display:none">secret</span></p><p hidden>secret</p></main>'
  const options = { extract: { p: '.p' }, wantsMainText: true, wantsMarkdown: true }
  assert.deepEqual(read(html, { ...options, hiddenText: 'remove' }), { extract: { p: 'Shown' }, mainText: 'Shown', markdown: 'Shown' })
  assert.match(read(html, { ...options, hiddenText: 'keep' }).mainText, /secret/)
})

test('Markdown: every kind of element', () => {
  const cases = [
    ['<h1>One</h1><h2>Two <b>x</b></h2><p>a<br>b</p>', '# One\n\n## Two **x**\n\na\nb'],
    ['<p>a <b> bold </b>c <i>it</i> <code>x`y</code></p>', 'a **bold** c *it* ``x`y``'],
    ['<a href="/x(1)">A [link]</a> <a href="javascript:x">js</a>', '[A \\[link\\]](https://a.test/x%281%29) js'],
    ['<img src="i.png" alt="An *image*"><img src="data:image/png;base64,x">', '![An \\*image\\*](https://a.test/dir/i.png)'],
    ['<ul><li>a<li>b<ol start="3"><li>c<li>d</ol></ul>', '- a\n- b\n  3. c\n  4. d'],
    ['<pre><code class="language-js">if (a) {\n  b\n}\n</code></pre>', '```js\nif (a) {\n  b\n}\n```'],
    ['<pre>```</pre>', '````\n```\n````'],
    ['<blockquote><p>a</p><p>b</p></blockquote><hr>', '> a\n>\n> b\n\n---'],
    ['<table><tr><th>a<th>b|c<tr><td>1</table>', '| a | b\\|c |\n| --- | --- |\n| 1 |  |'],
    ['<span><div>a</div><div>b</div></span>', 'a\n\nb'],
    ['<script>x</script><style>y</style><p>z</p>', 'z']
  ]
  for (const [html, expected] of cases) assert.equal(markdown(html), expected, html)
})

test('Markdown: text of the page cannot pass for formatting', () => {
  assert.equal(markdown('<p># no</p><p>1. no</p><p>- no</p><p>&gt; no</p><p>*a* _b_ a_b `c` &lt;b&gt;</p>'),
    '\\# no\n\n1\\. no\n\n\\- no\n\n\\> no\n\n\\*a\\* \\_b\\_ a_b \\`c\\` \\<b>')
  assert.equal(toMarkdownFile({ title: 'a"\n---\nb', link: url }, 'x'), `---\ntitle: "a\\"\\n---\\nb"\nurl: "${url}"\n---\n\nx\n`)
})

test('very deep or broken pages neither crash nor hang', { timeout: 20000 }, () => {
  const all = { extract: { b: 'b', d: { selector: 'div div', all: true } }, wantsMainText: true, wantsMarkdown: true, hiddenText: 'remove' }
  for (const tag of ['b', 'div', 'span', 'ul><li', 'blockquote', 'table><tr><td']) {
    const startedAt = Date.now()
    const result = read(`<${tag}>`.repeat(3000) + 'deep', all)
    assert.match(result.markdown, /deep/, tag)
    assert.ok(Date.now() - startedAt < 3000, `${tag} took ${Date.now() - startedAt} ms`)
  }
  // As deep as in Chrome. Without a limit, a selector such as "div div" looks at every parent of every element.
  const { extract } = read('<div>'.repeat(20000) + 'deep', { extract: { all: { selector: 'div', all: true }, none: 'main div' } })
  assert.equal(extract.all.length, 511)
  const wide = '<ul>' + '<li><a href="/x">link</a> text</li>'.repeat(20000) + '</ul>'
  const startedAt = Date.now()
  read(wide, all)
  assert.ok(Date.now() - startedAt < 3000, `wide took ${Date.now() - startedAt} ms`)
})

test('saveOutputAsMarkdown and mainText end up where the README says', limit, async (t) => {
  const { crawl, site, cwd } = await openSite(t, { '/': `<html lang="en">${page('Home')}<nav>Menu</nav>`, '/f.pdf': { headers: { 'content-type': 'application/pdf' }, body: 'x' } })
  const { docs } = await crawl({ crawler: { saveOutputAsMarkdown: 'Yes', mainText: true } })
  const [name] = fs.readdirSync(`${cwd}/output/markdown`)
  assert.match(name, /^Home-[0-9a-f]{32}\.md$/)
  assert.equal(fs.readFileSync(`${cwd}/output/markdown/${name}`, 'utf8'), `---\ntitle: "Home"\nurl: "${site.url()}"\nlanguage: "en"\n---\n\nHome\n`)
  assert.equal(docs['/'].mainText, 'Home')
  assert.equal('markdown' in docs['/'], false)
  await crawl({ crawler: { url: site.url('/f.pdf'), saveOutputAsMarkdown: 'Yes', mainText: true } })
  assert.equal(fs.readdirSync(`${cwd}/output/markdown`).length, 1)
})
