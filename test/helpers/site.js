// A tiny website on localhost. Tests crawl this, never the internet.
const http = require('node:http')

// Build an HTML page with a title and some links.
function page (title, links = []) {
  const anchors = links.map((href) => `<a href="${href}">${href}</a>`).join('\n')
  return `<html><head><title>${title}</title></head><body>${title}\n${anchors}</body></html>`
}

/*
 * routes maps a path to one of:
 *   'some html'                          200, text/html
 *   { status, headers, body, delay }     custom response (delay in ms)
 *   (req, res, hitNumber) => {}          full control
 * Unknown paths return 404. Every request is recorded in site.hits.
 */
async function startSite (t, routes) {
  const hits = []
  const server = http.createServer((req, res) => {
    hits.push({ path: req.url, headers: req.headers, at: Date.now() })
    const route = routes[req.url]
    if (typeof route === 'function') {
      return route(req, res, hits.filter((hit) => hit.path === req.url).length)
    }
    if (route === undefined) {
      res.writeHead(404, { 'content-type': 'text/html' })
      return res.end('not found')
    }
    const { status = 200, headers = {}, body = '', delay = 0 } =
      typeof route === 'string' ? { body: route } : route
    setTimeout(() => {
      res.writeHead(status, { 'content-type': 'text/html', ...headers })
      res.end(body)
    }, delay)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })

  const { port } = server.address()
  return {
    hits,
    routes,
    port,
    url: (path = '/') => `http://127.0.0.1:${port}${path}`,
    // Same server under a different hostname, to act as "another site".
    otherHostUrl: (path = '/') => `http://localhost:${port}${path}`,
    // robots.txt is left out, because every crawl asks for it.
    paths: () => hits.map((hit) => hit.path).filter((path) => path !== '/robots.txt'),
    hit: (path) => hits.find((hit) => hit.path === path)
  }
}

module.exports = { page, startSite }
