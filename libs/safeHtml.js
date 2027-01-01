const sanitizeHtml = require('sanitize-html')

// Only what is listed here is kept. Scripts, styles, frames, forms, SVG and event handlers are not.
const OPTIONS = {
  allowedTags: (
    'a abbr address article aside b bdi bdo blockquote br caption cite code col colgroup data dd del details dfn div dl dt ' +
    'em figcaption figure footer h1 h2 h3 h4 h5 h6 header hgroup hr i img ins kbd li main mark nav ol p pre q rp rt ruby ' +
    's samp section small span strong sub summary sup table tbody td tfoot th thead time tr u ul var wbr'
  ).split(' '),
  allowedAttributes: {
    '*': ['class', 'dir', 'hidden', 'id', 'lang', 'title', 'aria-*', 'role'],
    a: ['href'],
    col: ['span'],
    colgroup: ['span'],
    data: ['value'],
    img: ['src', 'alt', 'width', 'height'],
    ol: ['start', 'reversed', 'type'],
    td: ['colspan', 'rowspan'],
    th: ['colspan', 'rowspan', 'scope'],
    time: ['datetime']
  },
  allowedSchemes: ['http', 'https', 'mailto', 'tel'],
  // These are left out together with their text.
  nonTextTags: ['script', 'style', 'textarea', 'option', 'noscript', 'template', 'title', 'svg', 'math']
}

// Browsers obey this even when something got past the list above.
const POLICY = "default-src 'none'; img-src http: https:; base-uri 'none'; form-action 'none'"

function escapeHtml (text) {
  return text.replace(/[&<>"]/g, (character) => `&#${character.codePointAt(0)};`)
}

// Returns a page that can be opened in a browser without running anything from the site.
function toSafeHtml ({ url, title, content }) {
  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${POLICY}"><title>${escapeHtml(title)}</title></head>
<body><p>${escapeHtml(url)}</p>
${sanitizeHtml(content, OPTIONS)}
</body></html>
`
}

module.exports = { toSafeHtml }
