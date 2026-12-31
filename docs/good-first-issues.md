# Drafts: good first issues

Ready to paste into GitHub. Label each one `good first issue`. Delete this file once they are created.

## 1. Pages with the same title overwrite each other's output files

With `saveOutputAsHtml` or `saveOutputAsJson`, the file name is only the page title (`writeFile` in `gumo.js`). Two pages called "Home" end up in one file, and a page without a title is saved as `.html`.

**Done when:** every page gets its own file, for example by adding part of the page hash to the name, and a test crawls two pages with the same title.

## 2. Read pages that are not UTF-8

`_getDecodedBody` in `crawler/crawler.js` treats `Content-Encoding` as a character set, so pages in encodings such as Shift_JIS or ISO-8859-1 are stored garbled.

**Done when:** the charset in the `Content-Type` header is used (`TextDecoder` is built into Node.js), unknown charsets fall back to UTF-8, and a test covers an ISO-8859-1 page.

## 3. Add a `crawler.userAgent` option

The crawler supports `userAgent`, but `configure()` and `config.json` have no way to set it. Site owners like to see who is crawling them.

**Done when:** `configure({ crawler: { userAgent: 'my-bot/1.0' } })` is sent with every request, the part before `/` is used for robots.txt, and the README lists the option.

## 4. Support logging in to Elasticsearch

Gumo only accepts an Elasticsearch URL (`libs/elasticHandler.js`). Servers with security turned on, which is the default, need an API key or a username and password.

**Done when:** `configure({ elastic: { apiKey } })` is passed to the client as `auth`, keys never appear in logs, and a test checks the client options.

## 5. Respect `Crawl-delay` in robots.txt

Some sites ask crawlers to wait a number of seconds between requests. `libs/robots.js` ignores that line.

**Done when:** a `Crawl-delay` larger than the configured delay slows the crawl down, invalid or extreme values are handled, and a test measures the time between two requests.
