const { Parser } = require('htmlparser2')
const { removeInvisible, hasInvisibleMessage } = require('./text.js')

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

// Returns the type from a Content-Type header without its parameters, such as "application/pdf".
function mimeType (contentType) {
  return (contentType ?? '').split(';')[0].trim().toLowerCase()
}

// Returns the value a browser would use for a property in a style attribute, or undefined.
function readStyle (style, property) {
  let value
  let isImportant = false
  for (const declaration of style.replace(/\/\*.*?(\*\/|$)/gs, '').toLowerCase().split(';')) {
    const [name, ...rest] = declaration.split(':')
    if (name.trim() !== property) continue
    const important = /!\s*important\s*$/.test(declaration)
    if (isImportant && !important) continue
    value = rest.join(':').replace(/!\s*important\s*$/, '').trim()
    isImportant = important
  }
  return value
}

/*
 * Keeps track of whether the current text can be seen. Styles in CSS files are not known here.
 * Call open and close for every element.
 */
function createVisibility () {
  const parents = []
  let now = { isHidden: false, isInvisible: false }
  return {
    isVisible: () => !now.isHidden && !now.isInvisible,
    open (name, attributes) {
      parents.push(now)
      const { style } = attributes
      const isHidden = now.isHidden || name === 'template' || name === 'noscript' || attributes.hidden !== undefined ||
        attributes['aria-hidden']?.trim().toLowerCase() === 'true' ||
        (style !== undefined && readStyle(style, 'display') === 'none')
      // Unlike display, an element inside can make itself visible again.
      const visibility = style === undefined ? undefined : readStyle(style, 'visibility')
      const isInvisible = visibility === undefined ? now.isInvisible : ['hidden', 'collapse'].includes(visibility)
      if (isHidden !== now.isHidden || isInvisible !== now.isInvisible) now = { isHidden, isInvisible }
    },
    close () { now = parents.pop() ?? now }
  }
}

/*
 * Reads everything Gumo needs from a page in one pass, without building a document tree.
 * That keeps memory low, and deeply nested pages cannot slow it down or overflow the stack.
 *
 * hiddenText says what to do with text that visitors cannot see:
 *   'keep'    treat it like any other text
 *   'remove'  leave it out
 *   'flag'    keep it, and tell in hasHiddenText whether there was any
 */
function parseHtml (html, { hiddenText = 'keep' } = {}) {
  const links = []
  const meta = {}
  const titleParts = []
  const textParts = []
  let base = null
  let language // from <html lang>
  let titleCount = 0
  const visibility = hiddenText === 'keep' ? null : createVisibility()
  let hasHiddenText = false
  let skipping = null // the script, style or title element we are inside of

  const parser = new Parser({
    onopentag (name, attributes) {
      visibility?.open(name, attributes)
      if (SEPARATE_TEXT.has(name)) textParts.push(' ')
      if (name === 'a' && attributes.href !== undefined) links.push(attributes.href)
      if (name === 'base' && base === null && attributes.href) base = attributes.href
      if (name === 'meta' && attributes.name && attributes.content !== undefined) {
        meta[attributes.name.toLowerCase()] ??= attributes.content
      }
      if (name === 'html') language ||= attributes.lang || attributes['xml:lang']
      if (name === 'title') titleCount++
      if (NOT_BODY_TEXT.has(name)) skipping ??= name
    },
    ontext (text) {
      if (skipping === null) {
        if (visibility && !visibility.isVisible()) {
          hasHiddenText ||= /\S/.test(text)
          if (hiddenText === 'remove') return
        }
        textParts.push(text)
      } else if (skipping === 'title' && titleCount === 1) {
        // Only the first title is the page title. SVG images can contain more of them.
        titleParts.push(text)
      }
    },
    onclosetag (name) {
      visibility?.close()
      if (SEPARATE_TEXT.has(name)) textParts.push(' ')
      if (name === skipping) skipping = null
    }
  })
  parser.end(html)

  const page = {
    title: meta.title || titleParts.join(''),
    description: meta.description,
    keywords: meta['key-words'] ?? meta.keywords,
    text: textParts.join('').replace(/\s+/g, ' ').trim(),
    links,
    base,
    ...(language && { language })
  }
  if (hiddenText === 'keep') return page

  for (const key of ['title', 'description', 'keywords', 'text']) {
    if (page[key] === undefined) continue
    if (hiddenText === 'remove') page[key] = removeInvisible(page[key])
    else hasHiddenText ||= hasInvisibleMessage(page[key])
  }
  return hiddenText === 'flag' ? { ...page, hasHiddenText } : page
}

module.exports = { isHtml, mimeType, parseHtml }
