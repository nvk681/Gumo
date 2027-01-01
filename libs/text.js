/*
 * Characters nobody can see. They can carry hidden instructions for an AI model, but some are
 * needed: joiners in Persian, Hindi and family emoji, and the styles of emoji and Chinese characters.
 */
const JOINING_SCRIPTS = [
  'Arabic', 'Syriac', 'Mandaic', 'Nko', 'Mongolian', 'Devanagari', 'Bengali', 'Gurmukhi', 'Gujarati', 'Oriya',
  'Tamil', 'Telugu', 'Kannada', 'Malayalam', 'Sinhala', 'Khmer', 'Myanmar', 'Tibetan', 'Balinese', 'Javanese'
].map((script) => `\\p{Script_Extensions=${script}}`).join('')

// One needed character at a time, right after something visible, so runs of them are still removed.
const NEEDED = [
  `(?<=[${JOINING_SCRIPTS}])[\\u200C\\u200D]`,
  '(?<=[\\p{Extended_Pictographic}\\p{Emoji_Modifier}\\uFE0F])\\u200D(?=\\p{Extended_Pictographic})',
  '(?<=[\\p{Emoji}\\p{Sm}\\p{Script=Han}])[\\uFE00-\\uFE0F]',
  '(?<=\\p{Script=Han})[\\u{E0100}-\\u{E01EF}]',
  '(?<=\\p{Script=Mongolian})[\\u180B-\\u180F]',
  // The flags of England, Scotland and Wales are written with invisible letters.
  '(?<=\\u{1F3F4})\\u{E0067}\\u{E0062}(?:\\u{E0065}\\u{E006E}\\u{E0067}|\\u{E0073}\\u{E0063}\\u{E0074}|\\u{E0077}\\u{E006C}\\u{E0073})\\u{E007F}'
].join('|')
const INVISIBLE = '[\\p{Default_Ignorable_Code_Point}\\uFFF9-\\uFFFB\\x00-\\x08\\x0E-\\x1F\\x7F-\\x84\\x86-\\x9F]'

const needed = () => new RegExp(NEEDED, 'gu')
const neededOrInvisible = new RegExp(`(${NEEDED})|${INVISIBLE}`, 'gu')
// Single soft hyphens and direction marks are normal. Invisible letters or long runs are not.
const smuggled = new RegExp(`[\\u{E0000}-\\u{E007F}]|${INVISIBLE}{4,}`, 'u')

function removeInvisible (text) {
  return text.replace(neededOrInvisible, (_match, keep) => keep ?? '')
}

// Tells whether a text contains invisible characters that look like a hidden message.
function hasInvisibleMessage (text) {
  return smuggled.test(text) && smuggled.test(text.replace(needed(), ''))
}

// Makes a message safe to print: text from a site cannot control the terminal or start a new log line.
function cleanMessage (message) {
  return message
    .replace(/[\r\n\u2028\u2029]+/g, ' ')
    .replace(/[\p{Cc}\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, (character) =>
      `\\x${character.codePointAt(0).toString(16).padStart(2, '0')}`)
}

module.exports = { removeInvisible, hasInvisibleMessage, cleanMessage }
