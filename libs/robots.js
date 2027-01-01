// A small robots.txt parser following RFC 9309: https://www.rfc-editor.org/rfc/rfc9309

const MAX_LENGTH = 500 * 1024
const MAX_CRAWL_DELAY = 30000

// Rules may contain raw characters such as "é", while URL paths are always percent-encoded.
function encode (path) {
  return path.replace(/[^\x20-\x7E]+/g, encodeURIComponent)
}

/*
 * Checks a path against a rule where * means anything and a final $ means the end.
 * Uses plain text search, not a RegExp, so a hostile rule cannot make it slow.
 */
function matches (rule, path) {
  const mustEnd = rule.endsWith('$')
  const [first, ...parts] = (mustEnd ? rule.slice(0, -1) : rule).split('*')
  if (!path.startsWith(first)) return false
  let position = first.length
  const last = mustEnd ? parts.pop() : undefined
  for (const part of parts) {
    const found = path.indexOf(part, position)
    if (found === -1) return false
    position = found + part.length
  }
  if (!mustEnd) return true
  if (last === undefined) return position === path.length
  return path.endsWith(last) && path.length - last.length >= position
}

// Crawl-delay is in seconds and may be a fraction. Returns milliseconds, or 0 when it makes no sense.
function readDelay (value) {
  return /^(\d+\.?\d*|\.\d+)$/.test(value) ? Math.min(Number(value) * 1000, MAX_CRAWL_DELAY) : 0
}

/*
 * Reads the rules for the given agent, such as "gumo". Returns:
 *   isAllowed(path)  whether a path may be crawled
 *   crawlDelay       milliseconds to wait between requests, 0 when the site does not ask for it
 *   sitemaps         addresses of the sitemaps it lists
 */
function parseRobots (text, agent) {
  const groups = new Map() // agent name -> { rules, crawlDelay }
  const sitemaps = [] // not part of any group
  let currentAgents = []
  let readingAgents = false

  for (const line of text.slice(0, MAX_LENGTH).split(/\r\n|\r|\n/)) {
    const [, key, value] = /^\s*([a-z-]+)\s*:\s*([^#]*)/i.exec(line) || []
    if (!key) continue
    const field = key.toLowerCase()
    if (field === 'user-agent') {
      if (!readingAgents) currentAgents = []
      readingAgents = true
      const name = value.trim().toLowerCase()
      currentAgents.push(name)
      if (!groups.has(name)) groups.set(name, { rules: [], crawlDelay: 0 })
    } else if (field === 'allow' || field === 'disallow') {
      readingAgents = false
      const path = encode(value.trim())
      if (path) currentAgents.forEach((name) => groups.get(name).rules.push({ allow: field === 'allow', path }))
    } else if (field === 'sitemap') {
      if (value.trim()) sitemaps.push(value.trim())
    } else if (field === 'crawl-delay') {
      readingAgents = false
      const delay = readDelay(value.trim())
      for (const name of currentAgents) {
        const group = groups.get(name)
        group.crawlDelay = Math.max(group.crawlDelay, delay)
      }
    }
  }

  // The longest rule wins, and Allow wins a tie, so the first match in this order decides.
  const { rules, crawlDelay } = groups.get(agent.toLowerCase()) || groups.get('*') || { rules: [], crawlDelay: 0 }
  rules.sort((a, b) => b.path.length - a.path.length || b.allow - a.allow)

  function isAllowed (path) {
    const rule = rules.find((candidate) => matches(candidate.path, path))
    return rule ? rule.allow : true
  }
  return { isAllowed, crawlDelay, sitemaps }
}

// Directives of a robots tag that have a value after a colon, unlike "googlebot: noindex"
const WITH_VALUE = ['unavailable_after', 'max-snippet', 'max-image-preview', 'max-video-preview']

/*
 * Reads the robots tags of a page. https://developers.google.com/search/docs/crawling-indexing/robots-meta-tag
 *   tags    [{ name, content }] of <meta name="robots"> and <meta name="<agent>">
 *   header  the X-Robots-Tag header, several of them joined with a comma
 * Returns { noindex, nofollow }
 */
function readRobotsTags (tags, header, agent) {
  const names = ['robots', agent.toLowerCase()]
  const directives = tags.filter(({ name }) => names.includes(name.toLowerCase())).flatMap(({ content }) => content.split(','))
  let isForUs = true
  for (const part of (header ?? '').split(',')) {
    const [, name, rest] = /^\s*([\w-]+)\s*:(.*)$/.exec(part) ?? []
    if (name && !WITH_VALUE.includes(name.toLowerCase())) isForUs = names.includes(name.toLowerCase())
    if (isForUs) directives.push(name && !WITH_VALUE.includes(name.toLowerCase()) ? rest : part)
  }
  const has = (...words) => directives.some((directive) => words.includes(directive.trim().toLowerCase()))
  return { noindex: has('noindex', 'none'), nofollow: has('nofollow', 'none') }
}

module.exports = { parseRobots, readRobotsTags }
