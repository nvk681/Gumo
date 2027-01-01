const { createHash } = require('node:crypto')
const { resolveUrl } = require('./urls.js')

// Many sites name their start page as the canonical address of every page by mistake. That would lose the pages.
function isWrongHomepage (canonical, url) {
  const { pathname } = new URL(url)
  return new URL(canonical).pathname === '/' && pathname !== '/' && !/^\/(index|default|home)(\.\w+)?\/?$/i.test(pathname)
}

/*
 * Finds pages that were stored already under another address. Two pages are the same when
 *   - a page names another address of the same site as its canonical one, or
 *   - their addresses differ only after the "?" and their title and text are exactly equal.
 * Pages that only look alike are never merged.
 */
function createDuplicates (isOurHost) {
  const stored = new Set()
  const sameContent = new Map() // address without query and hash of the content -> stored address
  const mainAddress = new Map() // other address -> stored address

  function findAddress ({ link, canonical, title, dump }) {
    const target = canonical && resolveUrl(link, canonical)?.split('#')[0]
    if (target && target !== link && /^https?:/.test(target) && isOurHost(target) && !isWrongHomepage(target, link)) {
      return mainAddress.get(target) ?? target
    }
    if (!dump) return link
    const key = createHash('sha256').update(JSON.stringify([link.split('?')[0], title, dump])).digest('hex')
    if (!sameContent.has(key)) sameContent.set(key, link)
    return sameContent.get(key)
  }

  return {
    // Returns the address to store a page under, and whether that was done already.
    check (record) {
      const address = findAddress(record)
      if (address !== record.link) mainAddress.set(record.link, address)
      const isStored = stored.has(address)
      stored.add(address)
      return { address, isStored }
    },
    addressOf: (link) => mainAddress.get(link) ?? link,
    // All stored pages with more than one address: [{ link, aliases }]
    aliases () {
      const groups = new Map()
      for (const [other, link] of mainAddress) groups.set(link, [...(groups.get(link) ?? []), other])
      return [...groups].map(([link, aliases]) => ({ link, aliases }))
    }
  }
}

module.exports = { createDuplicates }
