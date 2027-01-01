/*
 * Remembers the progress of a crawl in a file, so that it can go on after a crash or Ctrl+C.
 * Every line is one event, and lines are only ever added. A page counts as done after it was stored,
 * so a page that was lost on the way is simply read again.
 */
const fs = require('node:fs')

const FORMAT = 1

function readEvents (file) {
  let text
  try {
    text = fs.readFileSync(file, 'utf8')
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
  if (text.trim() === '') return []
  const events = text.split('\n').map((line) => {
    try {
      return JSON.parse(line)
    } catch {
      return null // the last line may be cut off by a crash
    }
  }).filter(Boolean)
  if (events[0]?.gumo !== FORMAT) throw new Error(`${file} is not a state file of Gumo`)
  return events
}

// Returns { url, depth, isFinished } of a state file, or null when there is none.
function peekState (file) {
  const events = readEvents(file)
  return events.length === 0 ? null : { url: events[0].url, depth: events[0].depth, isFinished: events.some((event) => event.finished) }
}

function openState (file, { url, depth }) {
  const events = readEvents(file)
  const add = (event) => fs.appendFileSync(file, `${JSON.stringify(event)}\n`)
  if (events.length === 0) {
    add({ gumo: FORMAT, url, depth })
  } else {
    if (events[0].url !== url) throw new Error(`${file} belongs to a crawl of ${events[0].url}`)
    if (events.some((event) => event.finished)) throw new Error(`The crawl in ${file} is finished. Delete the file to start again`)
    fs.appendFileSync(file, '\n') // in case the last line is cut off
  }

  const known = new Set()
  const pending = new Map()
  const hosts = []
  const statuses = []
  const duplicates = []
  for (const event of events) {
    for (const [url, referer, depth] of event.found ?? []) if (!pending.has(url)) pending.set(url, { url, referer, depth })
    for (const url of event.done ?? []) known.add(url)
    if (event.status) statuses.push([event.done[0], event.status])
    if (event.duplicate) duplicates.push(event.duplicate)
    if (event.host) hosts.push(event.host)
  }
  for (const url of known) pending.delete(url)

  return {
    // null for a new crawl
    resume: events.length > 1 ? { pending: [...pending.values()], known: [...known], hosts, statuses, duplicates } : null,
    found: (links) => { if (links.length > 0) add({ found: links.map(({ url, referer, depth }) => [url, referer, depth]) }) },
    // The status belongs to the first address. The others are redirects to it.
    done: (urls, { status, duplicate } = {}) => add({ done: urls, status, duplicate }),
    host: (host) => add({ host }),
    finish: () => add({ finished: true })
  }
}

module.exports = { openState, peekState }
