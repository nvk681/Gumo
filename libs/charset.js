const { MIMEType, TextDecoder } = require('node:util')
const chardet = require('chardet')

const PRESCAN_BYTES = 1024 // how far browsers look for a <meta charset>
const SAMPLE_BYTES = 64 * 1024 // enough text to recognize an encoding
const SURE = 40 // chardet confidence, of 100, that is enough by itself
const MIN_CONFIDENCE = 15 // enough when it is also far ahead of the second guess
const CLEAR_LEAD = 1.5
const MAX_ERRORS = 0.02 // share of characters that may be broken in an otherwise good page

// Browsers refuse these, partly because they can hide scripts from security checks. So does Gumo.
const REFUSED = /^(utf-?7|(x-)?unicode-1-1-utf-7|utf-?32([bl]e)?|ucs-?4|iso-10646-ucs-4|hz(-gb-2312)?|(cs)?iso-?2022-?(kr|cn|cn-ext))$/i

// Returns a decoder for a charset name, or null when browsers do not know the name.
function decoderFor (charset) {
  try {
    return new TextDecoder(charset.trim())
  } catch {
    return null
  }
}

function fromByteOrderMark (body) {
  const hex = body.subarray(0, 4).toString('hex')
  if (hex === 'fffe0000' || hex === '0000feff') return 'utf-32'
  if (hex.startsWith('efbbbf')) return 'utf-8'
  if (hex.startsWith('feff')) return 'utf-16be'
  if (hex.startsWith('fffe')) return 'utf-16le'
}

function fromHeader (contentType) {
  try {
    return new MIMEType(contentType).params.get('charset')
  } catch {
    return null
  }
}

// Finds <meta charset="...">, <meta http-equiv="Content-Type" content="...; charset=..."> and <?xml encoding="..."?>
function fromPage (body) {
  const start = body.subarray(0, PRESCAN_BYTES).toString('latin1').replace(/<!--.*?(-->|$)/gs, '')
  let charset
  for (const [, tag] of start.matchAll(/<meta[\s/]((?:"[^"]*"|'[^']*'|[^>"'])*)/gi)) {
    const attributes = {}
    for (const [, name, double, single, plain] of tag.matchAll(/([^\s=/"']+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))/g)) {
      attributes[name.toLowerCase()] ??= double ?? single ?? plain
    }
    const content = attributes.content ?? ''
    const isContentType = /^\s*content-type\s*$/i.test(attributes['http-equiv'] ?? '') || /^\s*text\/html\s*;/i.test(content)
    charset = attributes.charset ?? (isContentType ? /charset\s*=\s*["']?\s*([^"'\s;]+)/i.exec(content)?.[1] : undefined)
    if (charset) break
  }
  charset ||= /^\s*<\?xml\s[^>]*?\bencoding\s*=\s*["']([^"']+)["']/i.exec(start)?.[1]
  // We could read the tag as ASCII, so the page cannot be UTF-16, whatever it says.
  if (/^\s*utf-?16/i.test(charset)) return 'utf-8'
  return /^\s*x-user-defined\s*$/i.test(charset) ? 'windows-1252' : charset
}

// The text of a page without tags, scripts and styles, still as bytes. "<" and ">" are never part of another character.
function sampleText (body) {
  const text = body.toString('latin1')
    .replace(/<(script|style)\b.*?(<\/\1|$)/gis, ' ')
    .replace(/<[^>]*>?|&#?\w+;/g, ' ')
    .replace(/\s+/g, ' ')
  const first = text.search(/[\x80-\xFF]/)
  if (first === -1) return body.subarray(0, SAMPLE_BYTES) // only in an attribute, such as alt
  return Buffer.from(text.slice(Math.max(0, first - 1000), first + SAMPLE_BYTES), 'latin1')
}

// Share of the characters outside ASCII that could not be read, from 0 to 1.
function errorRate (text) {
  const all = text.match(/[^\x00-\x7F]/gu)?.length ?? 0 // eslint-disable-line no-control-regex
  return all === 0 ? 0 : text.match(/\uFFFD/g)?.length / all || 0
}

// A mark without a letter before it, or a vowel that is written first without a letter after it
// eslint-disable-next-line no-misleading-character-class
const MISPLACED_THAI = /(?<![\u0E01-\u0E2E\u0E31-\u0E3A\u0E47-\u0E4E])[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]|[\u0E40-\u0E44](?![\u0E01-\u0E2E])/g

/*
 * chardet does not know Thai and takes it for Korean. Thai is easy to recognize: vowels and tone marks
 * are a large part of the text, and each can only follow certain letters.
 */
function isThai (sample) {
  const text = decoderFor('windows-874').decode(sample)
  const thai = text.match(/[\u0E00-\u0E7F]/g)?.length ?? 0
  const other = text.match(/[^\x00-\x7F\u0E00-\u0E7F\u00A0\u2013-\u2026]/g)?.length ?? 0 // eslint-disable-line no-control-regex
  const vowelsAndTones = text.match(/[\u0E30-\u0E3A\u0E40-\u0E4E]/g)?.length ?? 0
  const misplaced = text.match(MISPLACED_THAI)?.length ?? 0
  return thai >= 8 && vowelsAndTones / thai > 0.25 && (other + misplaced) / thai <= MAX_ERRORS
}

function detect (body) {
  const sample = sampleText(body)
  if (isThai(sample)) return 'windows-874'
  const [best, second] = chardet.analyse(sample).filter(({ name }) => {
    const decoder = decoderFor(name)
    return decoder && errorRate(decoder.decode(sample)) <= MAX_ERRORS
  })
  if (!best) return null
  const isClear = best.confidence >= MIN_CONFIDENCE && best.confidence >= CLEAR_LEAD * (second?.confidence ?? 0)
  return best.confidence >= SURE || isClear ? best.name : null
}

/*
 * Turns the bytes of a page into text, in the order browsers use. Returns:
 *   text
 *   charset        the encoding that was used, such as 'shift_jis'
 *   charsetSource  'bom', 'header', 'meta' (also for an XML declaration), 'detected' or 'default'
 *   refused        name of a declared encoding that is not supported on purpose, otherwise undefined
 *
 * defaultEncoding is used for pages that declare nothing, unless they are clearly UTF-8.
 */
function decodeHtml (body, contentType, defaultEncoding = '') {
  let refused
  const result = (charset, charsetSource, text) => {
    const decoder = decoderFor(charset)
    return { text: text ?? decoder.decode(body), charset: decoder.encoding, charsetSource, refused }
  }

  for (const [source, find] of [['bom', fromByteOrderMark], ['header', () => fromHeader(contentType)], ['meta', fromPage]]) {
    const charset = find(body)
    if (!charset) continue
    if (REFUSED.test(charset.trim())) refused ??= charset.trim()
    else if (decoderFor(charset)) return result(charset, source)
  }
  if (refused) return result('utf-8', 'default')

  const text = new TextDecoder().decode(body)
  const isAscii = text.length === body.length && !text.includes('\uFFFD')
  if (!isAscii && errorRate(text) <= MAX_ERRORS) return result('utf-8', 'detected', text)
  if (defaultEncoding) return result(defaultEncoding, 'default')
  // ISO-2022-JP looks like ASCII, but switches to Japanese with an escape code.
  const charset = isAscii ? (/\x1B\$[@B]/.test(text) ? 'iso-2022-jp' : null) : detect(body) // eslint-disable-line no-control-regex
  if (charset) return result(charset, 'detected')
  // Not UTF-8 and not recognized: browsers use windows-1252, which keeps Western European text readable.
  return isAscii ? result('utf-8', 'default', text) : result('windows-1252', 'default')
}

function isKnownCharset (charset) {
  return typeof charset === 'string' && decoderFor(charset) !== null
}

module.exports = { decodeHtml, isKnownCharset }
