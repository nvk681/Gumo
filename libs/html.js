const { Parser } = require('htmlparser2')

// Elements that browsers show on their own line or in their own cell.
// Without a space around them, <li>One</li><li>Two</li> would be read as "OneTwo".
const SEPARATE_TEXT = new Set((
  'address article aside blockquote body br button caption dd details dialog div dl dt fieldset figcaption ' +
  'figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr legend li main menu nav ol optgroup option p pre ' +
  'section select summary table tbody td textarea tfoot th thead tr ul'
).split(' '))

const NOT_BODY_TEXT = new Set(['script', 'style', 'title'])

// Tells from a Content-Type header whether the response is a web page.
function isHtml (contentType) {
  return /^\s*(text\/html|application\/xhtml\+xml)\s*(;|$)/i.test(contentType ?? '')
}

/*
 * Reads everything Gumo needs from a page in one pass, without building a document tree.
 * That keeps memory low, and deeply nested pages cannot slow it down or overflow the stack.
 */
function parseHtml (html) {
  const links = []
  const meta = {}
  const titleParts = []
  const textParts = []
  let base = null
  let titleCount = 0
  let skipping = null // the script, style or title element we are inside of

  const parser = new Parser({
    onopentag (name, attributes) {
      if (SEPARATE_TEXT.has(name)) textParts.push(' ')
      if (name === 'a' && attributes.href !== undefined) links.push(attributes.href)
      if (name === 'base' && base === null && attributes.href) base = attributes.href
      if (name === 'meta' && attributes.name && attributes.content !== undefined) {
        meta[attributes.name.toLowerCase()] ??= attributes.content
      }
      if (name === 'title') titleCount++
      if (NOT_BODY_TEXT.has(name)) skipping ??= name
    },
    ontext (text) {
      if (skipping === null) textParts.push(text)
      // Only the first title is the page title. SVG images can contain more of them.
      else if (skipping === 'title' && titleCount === 1) titleParts.push(text)
    },
    onclosetag (name) {
      if (SEPARATE_TEXT.has(name)) textParts.push(' ')
      if (name === skipping) skipping = null
    }
  })
  parser.end(html)

  return {
    title: meta.title || titleParts.join(''),
    description: meta.description,
    keywords: meta['key-words'] ?? meta.keywords,
    text: textParts.join('').replace(/\s+/g, ' ').trim(),
    links,
    base
  }
}

module.exports = { isHtml, parseHtml }
