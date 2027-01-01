const { MIMEType, TextDecoder } = require('node:util')

const PRESCAN_BYTES = 1024 // how far browsers look for a <meta charset>

function fromByteOrderMark (body) {
  if (body[0] === 0xEF && body[1] === 0xBB && body[2] === 0xBF) return 'utf-8'
  if (body[0] === 0xFE && body[1] === 0xFF) return 'utf-16be'
  if (body[0] === 0xFF && body[1] === 0xFE) return 'utf-16le'
}

function fromHeader (contentType) {
  try {
    return new MIMEType(contentType).params.get('charset')
  } catch {
    return null
  }
}

// Finds <meta charset="..."> and <meta http-equiv="Content-Type" content="...; charset=...">
function fromMeta (body) {
  const start = body.subarray(0, PRESCAN_BYTES).toString('latin1')
  const charset = /<meta[^>]+\bcharset\s*=\s*["']?\s*([^"'\s;>/]+)/i.exec(start)?.[1]
  // We could read the tag as ASCII, so the page cannot be UTF-16, whatever it says.
  return /^utf-?16/i.test(charset) ? 'utf-8' : charset
}

// Turns the bytes of a page into text, in the order browsers use. Unknown charsets are skipped.
function decodeHtml (body, contentType) {
  for (const find of [fromByteOrderMark, () => fromHeader(contentType), fromMeta]) {
    const charset = find(body)
    if (!charset) continue
    try {
      return new TextDecoder(charset).decode(body)
    } catch {
      // Not a charset we know, so try the next place.
    }
  }
  return new TextDecoder().decode(body)
}

module.exports = { decodeHtml }
