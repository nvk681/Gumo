// Reads sitemaps: https://www.sitemaps.org/protocol.html
const { gunzipSync } = require('node:zlib')
const { Parser } = require('htmlparser2')

const MAX_BYTES = 50 * 1024 * 1024 // the limit of the protocol, after unpacking
const MAX_FILES = 1000
const MAX_URLS = 1000000

// Returns the addresses in a sitemap file: { sitemaps, urls }
function parseSitemap (text) {
  const found = { sitemaps: [], urls: [] }
  if (!/^\s*(\uFEFF)?\s*</.test(text)) {
    // A plain text file with one URL on each line
    found.urls = text.split(/[\r\n]+/).map((line) => line.trim()).filter((line) => /^https?:\/\//i.test(line))
    return found
  }
  const parents = []
  let location = null
  const parser = new Parser({
    onopentagname (name) {
      parents.push(name.replace(/^.*:/, '').toLowerCase())
      // <image:loc> has a prefix and another parent, and is not a page
      if (/^([\w-]+:)?loc$/i.test(name) && ['url', 'sitemap'].includes(parents.at(-2)) && !/^(image|video|news):/i.test(name)) location = ''
    },
    ontext (part) {
      if (location !== null) location += part
    },
    onclosetag () {
      parents.pop()
      if (location === null) return
      const list = parents.at(-1) === 'sitemap' ? found.sitemaps : found.urls
      if (location.trim()) list.push(location.trim())
      location = null
    }
  }, { xmlMode: true, decodeEntities: true })
  parser.end(text)
  return found
}

function unpack (body) {
  const isGzip = body[0] === 0x1F && body[1] === 0x8B
  return (isGzip ? gunzipSync(body, { maxOutputLength: MAX_BYTES }) : body).toString('utf8')
}

/*
 * Returns the pages that the sitemaps of a site list.
 *   fetchFile(url, maxBytes)  resolves to { status, body, isTooLarge }
 *   listed                    sitemaps named in robots.txt. Without any, /sitemap.xml is tried
 *   onError(url, error)       called for a sitemap that cannot be read
 */
async function readSitemaps ({ origin, listed, fetchFile, onError }) {
  const isListed = listed.length > 0
  const files = new Set(isListed ? listed : [`${origin}/sitemap.xml`])
  const urls = new Set()
  for (const file of files) { // grows while it runs
    try {
      const { status, body, isTooLarge } = await fetchFile(file, MAX_BYTES)
      // Most sites without a sitemap never said that they have one.
      if (status !== 200 && !isListed && files.size === 1) return []
      if (status !== 200) throw new Error(`Sitemap answers with HTTP ${status}`)
      if (isTooLarge) throw new Error('Sitemap is larger than 50 MB')
      const found = parseSitemap(unpack(body))
      for (const url of found.sitemaps) if (files.size < MAX_FILES && URL.canParse(url, file)) files.add(new URL(url, file).href)
      for (const url of found.urls) if (urls.size < MAX_URLS) urls.add(url)
    } catch (error) {
      onError(file, error)
    }
  }
  return [...urls]
}

module.exports = { parseSitemap, readSitemaps }
