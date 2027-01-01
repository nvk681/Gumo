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
 *
 * known  what remember() returned for the pages of an earlier run, when a crawl goes on
 */
function createDuplicates (isOurHost, known = []) {
  const stored = new Map() // address -> true, or a promise of whether it could be stored
  const sameContent = new Map() // address without query and hash of the content -> stored address
  const mainAddress = new Map() // other address -> stored address

  for (const { link, address, content } of known) {
    stored.set(address, true)
    if (content) sameContent.set(content, address)
    if (link !== address) mainAddress.set(link, address)
  }

  function findAddress ({ link, canonical }, content) {
    const target = canonical && resolveUrl(link, canonical)?.split('#')[0]
    if (target && target !== link && /^https?:/.test(target) && isOurHost(target) && !isWrongHomepage(target, link)) {
      return mainAddress.get(target) ?? target
    }
    if (!content) return link
    if (!sameContent.has(content)) sameContent.set(content, link)
    return sameContent.get(content)
  }

  return {
    // Returns the address to store a page under, and what to remember about it when a crawl may go on later.
    check (record) {
      const { link, title, dump } = record
      const content = dump && createHash('sha256').update(JSON.stringify([link.split('?')[0], title, dump])).digest('hex').slice(0, 32)
      const address = findAddress(record, content)
      if (address !== link) mainAddress.set(link, address)
      return { address, remember: { link, address, ...(content && { content }) } }
    },
    /*
     * Calls store() unless another page was stored under this address. While that is still being tried, this waits,
     * so a page is not lost when storing its first copy fails. Resolves to { isCopy, isStored }.
     */
    async storeOnce (address, store) {
      while (stored.has(address)) if (await stored.get(address)) return { isCopy: true, isStored: true }
      const write = store()
      stored.set(address, write)
      const isStored = await write
      if (isStored) stored.set(address, true)
      else stored.delete(address)
      return { isCopy: false, isStored }
    },
    addressOf: (link) => mainAddress.get(link) ?? link,
    // All stored pages with more than one address: [{ link, aliases }]
    aliases () {
      const groups = new Map()
      for (const [other, link] of mainAddress) if (stored.has(link)) groups.set(link, [...(groups.get(link) ?? []), other])
      return [...groups].map(([link, aliases]) => ({ link, aliases }))
    }
  }
}

module.exports = { createDuplicates }
