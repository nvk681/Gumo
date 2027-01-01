const neo4j = require('neo4j-driver')

// IF NOT EXISTS keeps this safe to run on every crawl.
const CREATE_CONSTRAINT =
  'CREATE CONSTRAINT page_link_unique IF NOT EXISTS FOR (n:Page) REQUIRE n.link IS UNIQUE'

// MERGE on link alone, so crawling a page again updates its node instead of creating a second one.
const SAVE_PAGE = `
  MERGE (b:Page {link: $link})
  SET b.pid = $hash, b.parent = $parent, b.title = $title`

// The parent may not be written yet. MERGE creates it if needed, and its own write fills in the rest.
const SAVE_PAGE_WITH_PARENT = `${SAVE_PAGE}
  MERGE (a:Page {link: $parent})
  SET a.pid = $parentHash
  MERGE (a)-[:links_to]->(b)
  MERGE (b)-[:links_from]->(a)`

// The other addresses of pages that are stored once
const SET_ALIASES = `
  UNWIND $pages AS page
  MATCH (p:Page {link: page.link})
  SET p.aliases = page.aliases`

// Removes pages together with their links.
const REMOVE_PAGES = `
  MATCH (p:Page) WHERE p.link IN $links
  DETACH DELETE p`

module.exports = function createGraphStore (config) {
  const { user, password } = config.neo4j.auth
  const driver = neo4j.driver(config.neo4j.url, neo4j.auth.basic(user, password))

  async function write (cypher, params) {
    const session = driver.session()
    try {
      return await session.executeWrite((tx) => tx.run(cypher, params))
    } finally {
      await session.close()
    }
  }

  return {
    name: 'neo4j',
    connect: () => driver.verifyConnectivity(),
    prepare: () => write(CREATE_CONSTRAINT),
    save: ({ link, hash, parent, parentHash, title }) =>
      write(parent ? SAVE_PAGE_WITH_PARENT : SAVE_PAGE, { link, hash, parent, parentHash, title }),
    setAliases: (pages) => write(SET_ALIASES, { pages: pages.map(({ link, aliases }) => ({ link, aliases })) }),
    remove: async (pages) => {
      const result = await write(REMOVE_PAGES, { links: pages.map(({ link }) => link) })
      return result.summary.counters.updates().nodesDeleted
    },
    close: () => driver.close()
  }
}
