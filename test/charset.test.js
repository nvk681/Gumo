const test = require('node:test')
const assert = require('node:assert/strict')
const charset = require('../libs/charset.js')
const { singleByte, multiByte, undeclared } = require('./helpers/encodings.json')

const { decodeHtml: decode } = charset
const decodeHtml = (...args) => decode(...args).text

const latin1 = (text) => Buffer.from(text, 'latin1')

test('uses the charset in the header before the one in the page', () => {
  assert.equal(decodeHtml(latin1('<meta charset="utf-8">é'), 'text/html; charset=ISO-8859-1'), '<meta charset="utf-8">é')
})

test('uses the charset in the page when the header has none or an unknown one', () => {
  const pages = ['<meta charset=windows-1252>é', '<meta http-equiv="Content-Type" content="text/html; charset=iso-8859-1">é']
  for (const text of pages) {
    for (const type of ['text/html', 'text/html; charset=nonsense', 'not a type']) {
      assert.equal(decodeHtml(latin1(text), type), text)
    }
  }
})

test('a byte order mark wins and is removed', () => {
  assert.equal(decodeHtml(Buffer.from('\uFEFFé'), 'text/html; charset=ISO-8859-1'), 'é')
  assert.equal(decodeHtml(Buffer.from('\uFEFFé', 'utf16le'), 'text/html'), 'é')
})

test('falls back to UTF-8', () => {
  assert.equal(decodeHtml(Buffer.from('é'), 'text/html'), 'é')
  assert.equal(decodeHtml(Buffer.from('<meta charset="nonsense">é'), undefined), '<meta charset="nonsense">é')
  assert.equal(decodeHtml(Buffer.from('<meta charset="utf-16">é'), 'text/html'), '<meta charset="utf-16">é')
  assert.equal(decodeHtml(Buffer.alloc(0), 'text/html'), '')
})

// encodings.json: the tables of the standard (encoding.spec.whatwg.org/indexes.json), and text encoded with Python.
const STANDARD = [...Object.keys(singleByte), ...Object.keys(multiByte)]

test('covers every encoding in the standard', () => {
  assert.equal(STANDARD.length, 39) // all 40, without "replacement", which means refused
})

for (const [name, table] of Object.entries(singleByte)) {
  test(`${name}: every byte is read as the standard says`, () => {
    const bytes = Buffer.from(Array.from({ length: 128 }, (_, i) => 128 + i))
    assert.deepEqual(decode(bytes, `text/html; charset=${name}`), { text: table, charset: name, charsetSource: 'header', refused: undefined })
    if (name === 'x-user-defined') return // means windows-1252 in a <meta>
    const tag = `<meta charset="${name}">`
    const page = decode(Buffer.concat([Buffer.from(tag), bytes]), 'text/html')
    assert.equal(page.text, tag + table)
    assert.equal(page.charsetSource, 'meta')
  })
}

for (const [name, { text, base64 }] of Object.entries(multiByte)) {
  test(`${name}: declared in the header or the page`, () => {
    const bytes = Buffer.from(base64, 'base64')
    assert.deepEqual(decode(bytes, `text/html; charset=${name}`), { text, charset: name, charsetSource: 'header', refused: undefined })
    if (name.startsWith('utf-16')) return // a readable <meta> proves that the page is not UTF-16
    for (const tag of [`<meta charset=${name}>`, `<?xml version="1.0" encoding="${name}"?>`]) {
      const page = decode(Buffer.concat([Buffer.from(tag), bytes]), 'text/html')
      assert.deepEqual([page.text, page.charset, page.charsetSource], [tag + text, name, 'meta'])
    }
  })
}

const html = (base64) => Buffer.concat([Buffer.from('<html><head><title>Page</title><script>var a = "x"</script></head><body class="main"><p>'), Buffer.from(base64, 'base64'), Buffer.from('</p></body></html>')])

// A sentence of 10 to 20 characters is too short for these. Western text is still read correctly by the fallback.
const TOO_SHORT = ['gb18030', 'big5', 'windows-1252']
for (const [name, [short, medium]] of Object.entries(undeclared)) {
  test(`${name}: recognized when the page declares nothing`, () => {
    const page = decode(html(medium.base64), 'text/html')
    assert.deepEqual([page.charset, page.charsetSource], [name, 'detected'])
    assert.ok(page.text.includes(medium.text))
    const small = decode(html(short.base64), 'text/html')
    assert.equal(small.charsetSource, TOO_SHORT.includes(name) ? 'default' : 'detected')
    assert.equal(small.text.includes(short.text), !['gb18030', 'big5'].includes(name))
  })
}

test('a guess never overrides a declaration, and defaultEncoding only fills a gap', () => {
  const russian = html(undeclared['windows-1251'][1].base64)
  const read = (...args) => { const { charset, charsetSource } = decode(...args); return [charset, charsetSource] }
  assert.deepEqual(read(russian, 'text/html; charset=koi8-r'), ['koi8-r', 'header'])
  assert.deepEqual(read(russian, 'text/html; charset=utf-8'), ['utf-8', 'header'])
  assert.deepEqual(read(russian, 'text/html', 'iso-8859-5'), ['iso-8859-5', 'default'])
  assert.deepEqual(read(russian, 'text/html; charset=koi8-r', 'iso-8859-5'), ['koi8-r', 'header'])
  assert.deepEqual(read(Buffer.from('Ünï 日本'), 'text/html', 'iso-8859-5'), ['utf-8', 'detected'])
  assert.deepEqual(read(Buffer.from('plain'), 'text/html'), ['utf-8', 'default'])
  assert.deepEqual(read(Buffer.from('\uFEFFx'), 'text/html; charset=koi8-r'), ['utf-8', 'bom'])
})

test('UTF-8 with a broken character is still UTF-8', () => {
  const body = Buffer.concat([Buffer.from('Добро пожаловать на наш сайт. '.repeat(5)), Buffer.from([0xC3]), Buffer.from(' ok')])
  const page = decode(body, 'text/html')
  assert.deepEqual([page.charset, page.charsetSource], ['utf-8', 'detected'])
})

test('reads the meta tag like browsers do', () => {
  const source = (text) => { const { charset, charsetSource } = decode(Buffer.from(text), 'text/html'); return `${charset} ${charsetSource}` }
  assert.equal(source('<!-- <meta charset="koi8-r"> --><p>a'), 'utf-8 default')
  assert.equal(source('<!-- <meta charset="koi8-r"> --><meta charset="big5">'), 'big5 meta')
  assert.equal(source('<meta name="description" content="charset=koi8-r">'), 'utf-8 default')
  assert.equal(source('<META CONTENT="text/html; charset=koi8-r" HTTP-EQUIV=content-type>'), 'koi8-r meta')
  assert.equal(source('<meta name="a" content="x > y"><meta charset = \'big5\'/>'), 'big5 meta')
  assert.equal(source('<meta charset="x-user-defined">'), 'windows-1252 meta')
  assert.equal(source(' '.repeat(1100) + '<meta charset="koi8-r">'), 'utf-8 default')
})

test('encodings that browsers refuse are named, not guessed', () => {
  for (const name of ['utf-7', 'UTF-32', 'utf-32le', 'hz-gb-2312', 'iso-2022-kr', 'csISO2022KR', 'iso-2022-cn']) {
    for (const [body, type] of [['+ADw-script+AD4-', `text/html; charset=${name}`], [`<meta charset="${name}">a`, 'text/html']]) {
      const page = decode(Buffer.from(body), type)
      assert.deepEqual([page.refused, page.charset, page.charsetSource, page.text], [name, 'utf-8', 'default', body])
    }
  }
  assert.equal(decode(Buffer.from('fffe000041000000', 'hex'), 'text/html').refused, 'utf-32')
  assert.equal(decode(Buffer.from('+ADw-script+AD4-'), 'text/html').text, '+ADw-script+AD4-')
})

test('a hostile page cannot make decoding slow', { timeout: 20000 }, () => {
  const size = 4 * 1024 * 1024
  for (const part of ['<meta ', '<script', '<', '<!--', '&', '\x1B$B', "<meta a='", '<?xml ']) {
    decode(Buffer.from(part.repeat(size / part.length) + '\xE9', 'latin1'), 'text/html')
  }
  decode(Buffer.alloc(size, 0xE9), 'text/html')
  decode(Buffer.from(Array.from({ length: size }, (_, i) => (i * 7919) % 256)), 'text/html')
})
