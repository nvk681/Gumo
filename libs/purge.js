// Finds pages from earlier crawls that the site has deleted, and removes them from both databases.
const { setTimeout: sleep } = require('node:timers/promises')
const Crawler = require('../crawler/crawler.js')

const GONE = [404, 410]

/*
 * Asks the site for every stored page that this crawl did not see. Only an answer of 404 or 410 from the page
 * itself counts. After a redirect, an error or a timeout, or when robots.txt or blackList forbids it, the page stays.
 *
 *   seen      Map of the URLs of this crawl to their HTTP status
 *   origins   sites to look at, such as https://example.com
 *   stores    the connected stores, Elasticsearch among them
 * Returns { checked, gone: [urls], removed: { elasticsearch, neo4j } }
 */
async function purge ({ config, signal, stores, seen, origins, report }) {
  const { purge: mode, purgeLimit } = config.elasticOptions
  const result = { checked: 0, gone: [], removed: Object.fromEntries(stores.map(({ name }) => [name, 0])) }
  const elastic = stores.find(({ storedPages }) => storedPages)

  const stored = []
  for await (const page of elastic.storedPages(origins)) stored.push(page)

  const crawler = new Crawler().configure({ ...config, signal: undefined })
  const fetcher = crawler.openFetcher(config)
  const gone = []
  try {
    for (const page of stored) {
      if (signal?.aborted) return result
      let status = seen.get(page.link)
      if (status === undefined && crawler.shouldCrawl(page.link)) {
        result.checked++
        await sleep(1000 / config.maxRequestsPerSecond)
        status = await fetcher.fetchPage(page.link).then(
          ({ response, visited }) => visited.length === 1 ? response.status : undefined,
          () => undefined
        )
      }
      if (GONE.includes(status)) gone.push(page)
    }
  } finally {
    fetcher.close()
  }
  result.gone = gone.map(({ link }) => link)
  if (mode !== 'delete' || gone.length === 0) return result

  if (gone.length > stored.length * purgeLimit) {
    const percent = (share) => `${Number((share * 100).toFixed(1))}%`
    report('purge', null, new Error(`${gone.length} of ${stored.length} stored pages are gone (${percent(gone.length / stored.length)}), ` +
      `which is more than elastic.purgeLimit allows (${percent(purgeLimit)}). Nothing was deleted`))
    return result
  }
  // Elasticsearch last: when Neo4j fails, the next crawl still finds the pages there and tries again.
  for (const store of [...stores.filter((store) => store !== elastic), elastic]) {
    result.removed[store.name] = await store.remove(gone)
  }
  return result
}

module.exports = { purge }
