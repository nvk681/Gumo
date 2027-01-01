// Resolves a link against a base URL. Returns null when the result is not a valid URL.
function resolveUrl (base, link) {
  return URL.canParse(link, base) ? new URL(link, base).href : null
}

/*
 * Returns a function that removes query parameters such as "fbclid" or "utm_*" from a URL.
 * Everything else in the URL stays exactly as it was.
 */
function createParamFilter (patterns) {
  if (patterns.length === 0) return (url) => url
  const escaped = patterns.map((pattern) => pattern.split('*').map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*'))
  const ignored = new RegExp(`^(${escaped.join('|')})$`)
  const nameOf = (pair) => {
    const name = pair.split('=')[0].replace(/\+/g, ' ')
    try {
      return decodeURIComponent(name)
    } catch {
      return name
    }
  }
  return (url) => {
    const end = url.indexOf('#')
    const start = url.indexOf('?')
    if (start === -1 || (end !== -1 && end < start)) return url
    const pairs = url.slice(start + 1, end === -1 ? undefined : end).split('&')
    const kept = pairs.filter((pair) => !ignored.test(nameOf(pair)))
    if (kept.length === pairs.length) return url
    return url.slice(0, start) + (kept.length > 0 ? `?${kept.join('&')}` : '') + (end === -1 ? '' : url.slice(end))
  }
}

module.exports = { resolveUrl, createParamFilter }
