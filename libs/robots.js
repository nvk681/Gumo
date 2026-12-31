// A small robots.txt parser following RFC 9309: https://www.rfc-editor.org/rfc/rfc9309

const MAX_LENGTH = 500 * 1024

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

// Returns a function that tells whether a path may be crawled by the given agent, such as "gumo".
function parseRobots (text, agent) {
  const groups = new Map() // agent name -> rules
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
      if (!groups.has(name)) groups.set(name, [])
    } else if (field === 'allow' || field === 'disallow') {
      readingAgents = false
      const path = encode(value.trim())
      if (path) currentAgents.forEach((name) => groups.get(name).push({ allow: field === 'allow', path }))
    }
  }

  // The longest rule wins, and Allow wins a tie, so the first match in this order decides.
  const rules = (groups.get(agent.toLowerCase()) || groups.get('*') || [])
    .sort((a, b) => b.path.length - a.path.length || b.allow - a.allow)

  return (path) => {
    const rule = rules.find((candidate) => matches(candidate.path, path))
    return rule ? rule.allow : true
  }
}

module.exports = { parseRobots }
