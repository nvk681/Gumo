// The analyzer of Elasticsearch for each language. Other languages are searched through the general field "dump".
const ANALYZERS = {
  ar: 'arabic', bg: 'bulgarian', bn: 'bengali', ca: 'catalan', ckb: 'sorani', cs: 'czech', da: 'danish', de: 'german',
  el: 'greek', en: 'english', es: 'spanish', et: 'estonian', eu: 'basque', fa: 'persian', fi: 'finnish', fr: 'french',
  ga: 'irish', gl: 'galician', hi: 'hindi', hu: 'hungarian', hy: 'armenian', id: 'indonesian', it: 'italian', lt: 'lithuanian',
  lv: 'latvian', nl: 'dutch', no: 'norwegian', pt: 'portuguese', ro: 'romanian', ru: 'russian', sr: 'serbian', sv: 'swedish',
  tr: 'turkish', ja: 'cjk', ko: 'cjk', zh: 'cjk', th: 'thai'
}

// Languages that are better split into words by the ICU plugin. The last three have no analyzer without it.
const ICU_LANGUAGES = ['ja', 'ko', 'zh', 'th', 'km', 'lo', 'my']

// Turns "de-AT", "DE_de" or the old "iw" into the short code "de" or "he". Returns undefined for anything else.
function readLanguage (tag) {
  try {
    const { language } = new Intl.Locale(String(tag).trim().replace(/_/g, '-'))
    if (['und', 'zxx', 'mul'].includes(language)) return undefined
    return ['nb', 'nn'].includes(language) ? 'no' : language
  } catch {
    return undefined
  }
}

// The language a page says it is in: <html lang>, then the Content-Language header when that names only one.
function declaredLanguage (htmlLang, header) {
  return (htmlLang && readLanguage(htmlLang)) || (header && !header.includes(',') ? readLanguage(header) : undefined)
}

module.exports = { ANALYZERS, ICU_LANGUAGES, readLanguage, declaredLanguage }
