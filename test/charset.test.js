const test = require('node:test')
const assert = require('node:assert/strict')
const { decodeHtml } = require('../libs/charset.js')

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
