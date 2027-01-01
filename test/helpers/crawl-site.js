// Crawls a local test site with the fake stores and returns everything that a test may want to look at.
const { startSite } = require('./site.js')
const { loadGumo } = require('./load-gumo.js')

const fast = { maxRequestsPerSecond: 200, maxConcurrentRequests: 5, retries: 0 }

/*
 * routes: see startSite. They may also be a function that gets the site, to use its address in a page.
 * Returns { site, crawl, ...loadGumo() }. crawl(config, hooks) can be called several times and resolves to
 * { summary, docs }, where docs maps the path of each stored page to its document.
 */
async function openSite (t, routes) {
  const site = await startSite(t, {})
  Object.assign(site.routes, typeof routes === 'function' ? routes(site) : routes)
  const loaded = loadGumo(t)
  async function crawl ({ crawler, ...config } = {}, hooks) {
    const gumo = new loaded.Gumo()
    gumo.configure({ ...config, crawler: { url: site.url(), ...fast, ...crawler } })
    const summary = await gumo.insert(hooks)
    return { summary, docs: docsOf(loaded.elastic) }
  }
  return { site, crawl, ...loaded }
}

function docsOf (elastic) {
  return Object.fromEntries([...elastic.docs.values()].map((doc) => {
    const { pathname, search } = new URL(doc.link)
    return [pathname + search, doc]
  }))
}

module.exports = { fast, openSite, docsOf }
