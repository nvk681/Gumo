# Changelog

## [3.1.0] - not published yet

### Added

- Log in to Elasticsearch with `elastic.apiKey`, or `elastic.user` and `elastic.password` ([#8]). A refused login gives a clear message.
- `crawler.userAgent` sets the name sent to sites and matched in robots.txt ([#7]).
- `Crawl-delay` in robots.txt is respected, up to 30 seconds ([#9]).
- XHTML pages are read like HTML pages.
- `language` and `contentType` are stored with every page. In new indexes, text is also stored in a field for its language, such as `content.de`, so that searches find other forms of a word.
- `elastic.attachments` reads the text of PDF, Word and similar files.
- `elastic.purge` reports or removes pages that the site has deleted.
- `elastic.pipeline` sends pages through your own ingest pipeline.
- `elastic.semantic` adds a field for search by meaning.
- The encoding of a page is detected when the page does not declare it, such as Shift_JIS or windows-1251. `crawler.defaultEncoding` sets it by hand.
- `charset` and `charsetSource` are stored with every page, so wrong guesses can be found.
- Encodings that browsers refuse, such as UTF-7, are listed in `errors`.
- `security.privateNetworks` decides which internal addresses may be requested: `start-host`, `block` or `allow`.
- `security.hiddenText` can `remove` or `flag` text that visitors cannot see.
- `security.savedHtml: 'safe'` removes scripts, frames and forms from saved HTML files.
- `security.maxPageBytes` changes the 16 MB page limit.

- `crawler.maxPages` and `crawler.maxDuration` end a crawl early. `summary.stoppedBy` says why.
- `crawler.stateFile` and `--resume` let a crawl go on after a limit, a crash or Ctrl+C.
- `crawler.sitemap` also crawls the pages in the sitemaps of the site.
- `crawler.ignoreParams` removes tracking parameters such as `utm_*` from links.
- `crawler.deduplicate` stores a page with several addresses once, and keeps the others in `aliases`.
- `crawler.respectMetaRobots` respects `noindex` and `nofollow`.
- `crawler.onlyChanged` skips pages that did not change since the last crawl.
- `crawler.autoThrottle` slows down when a site struggles.
- `crawler.render: 'browser'` runs the scripts of pages, with Playwright installed by you.
- `crawler.mainText` and `crawler.saveOutputAsMarkdown` store the text without menus and footers.
- `extract` stores your own fields, chosen with CSS selectors.
- Each page is stored with its status, time, canonical address, headings, Open Graph, JSON-LD and dates.
- `insert({ onPage, onError, signal })` follows a crawl and stops it.
- `elastic: false` and `neo4j: false` turn a database off.
- TypeScript types.

### Changed

- For custom crawlers: `page.html.links` is a list of `{ href, nofollow }` instead of strings.
- Ctrl+C on the command line stores what was read before it quits, and exits with code 130. Press it twice to quit at once.
- **Internal addresses are refused, except the host and port you start from.** This also applies to links to another port, such as from `localhost:3000` to `localhost:8080`. Set `security.privateNetworks: 'allow'` to crawl them as before.
- New indexes get a fixed layout instead of one that Elasticsearch guesses. Existing indexes are not changed.
- Pages are sent to Elasticsearch in batches, which is much faster. The crawl waits when a database is too slow, so the memory stays limited.
- **Saved files have new names:** `<title>-<hash>.html` and `.json`, where the hash is the page id used in both databases ([#5]).
- **Links to other sites are no longer requested.** Gumo downloaded those pages and then threw them away. Broken links to other sites are therefore no longer listed in `errors`.
- `insert()` throws an error for settings that make no sense, such as `maxRequestsPerSecond: -1`, which used to turn the rate limit off.
- Pages larger than 16 MB are reported as an error instead of filling the memory.

### Fixed

- **Security:** a crawled site could redirect Gumo to servers on your computer or internal network.
- **Security:** text from a site could send control codes to the terminal through error messages.
- On Windows, some titles such as ` aux.txt` gave file names that cannot be used.
- Pages with the same title overwrote each other's saved files, and a very long title could not be saved at all ([#5], also fixed by [@alessiocapelli9-max] in [#11]).
- Pages that are not UTF-8 were stored garbled. The charset now comes from the byte order mark, the `Content-Type` header or the page's `<meta>` tag, like in browsers ([#6], started by [@mydraa] in [#10]).
- Words in neighbouring elements were joined, so `<li>One</li><li>Two</li>` was stored as `OneTwo` and could not be searched.
- A start URL such as `https://example.com` was crawled and stored twice, with and without the last `/`. The copy without it stays in your databases until you delete it.
- Nothing was stored when the start URL redirected between `example.com` and `www.example.com`. A redirect to another site is now reported.
- PDFs and other files were stored with a placeholder as their text.

[3.1.0]: https://github.com/nvk681/Gumo/compare/v3.0.0...v3.1.0
[#5]: https://github.com/nvk681/Gumo/issues/5
[#6]: https://github.com/nvk681/Gumo/issues/6
[#7]: https://github.com/nvk681/Gumo/issues/7
[#8]: https://github.com/nvk681/Gumo/issues/8
[#9]: https://github.com/nvk681/Gumo/issues/9
[#10]: https://github.com/nvk681/Gumo/pull/10
[#11]: https://github.com/nvk681/Gumo/pull/11
[@alessiocapelli9-max]: https://github.com/alessiocapelli9-max
[@mydraa]: https://github.com/mydraa

## [3.0.0] - 2026-12-31

### Breaking

- **Slower by default:** 5 requests per second and 5 at a time, instead of 5000. Set `maxRequestsPerSecond` and `maxConcurrentRequests` to change it.
- **robots.txt is respected.** Set `crawler.respectRobotsTxt: false` to turn it off for sites you own.
- **Elasticsearch 9:** the client is now version 9, which needs an Elasticsearch 9 server. Stay on Gumo 2 if you run Elasticsearch 8.
- **Neo4j 4.4 or newer:** the driver is now version 6.
- **Link following uses the exact hostname** of the start URL, not a text match. A crawl that starts at `/docs/` now also follows links on the rest of that host.
- The User-Agent is now `gumo/<version>` instead of `crawler/js-crawler`.
- Page text no longer contains the contents of `<script>`, `<style>` and `<noscript>` markup.
- Each `new gumo()` has its own settings. Before, all instances shared them, so call `configure()` on each one.
- `insert()` throws `Error` objects instead of strings, and full responses are no longer printed to the console.

### Added

- Command line: `npx gumo --url <site>` with `--depth`, `--config` and `--help` ([#1]).
- `insert()` returns a promise that resolves when both stores have finished, with counts and a list of errors. It closes its connections, so your program can exit.
- Timeouts (`crawler.timeout`) and retries (`crawler.retries`), including support for `Retry-After`.
- Tests with the built-in `node:test` runner ([#3]), and a CI job that uses real databases.
- `docker-compose.yml`, `CONTRIBUTING.md`, and issue and pull request templates.
- Tested on Node.js 24 and 26. Node.js 24 is still the minimum.

### Fixed

- **Security:** the configured `Cookie` was sent to every external site a page linked to. Custom headers now only go to the start host.
- A crawl never finished when a queued page was also reached through a redirect.
- The `Referer` header was often wrong, and was the text `null` on the first request.
- Links in Neo4j were lost when a page was written before its parent, and duplicated when crawling again.
- Crawling a page again failed in Neo4j when its title had changed.
- `saveOutputAsHtml` and `saveOutputAsJson` crashed when the `output` folder did not exist.
- A `config.json` from another tool, or a copy of Gumo's own file, could stop Gumo from loading.
- Links containing `&amp;` pointed to the wrong page.
- The standard `keywords` meta tag is now read. Only `key-words` was before.
- The README example used `myIndex`, which Elasticsearch rejects because index names must be lowercase.

### Changed

- Pages are read in one pass with `htmlparser2`. Files that are not HTML are no longer downloaded in full.
- Removed `cheerio`, `events`, `get-json`, `html2json`, `js-crawler` and `md5`. Page ids did not change.

[3.0.0]: https://github.com/nvk681/Gumo/compare/v2.0.2...v3.0.0
[#1]: https://github.com/nvk681/Gumo/issues/1
[#3]: https://github.com/nvk681/Gumo/issues/3

## [2.0.2] - 2026-11-24

### Fixed

- Corrected the author's surname spelling (Nuthalapati) in `package.json` contributors and `LICENSE`.

[2.0.2]: https://github.com/nvk681/Gumo/compare/09fc4ff...v2.0.2

## [2.0.1] - 2026-02-18

### Changed

- README: Neo4j 4.0+ requirement, Elasticsearch section (current client API), note on using as a dependency without `config.json`, and Changelog link.
- In-code comment clarifying that default config is only used when `config.json` is missing.

[2.0.1]: https://github.com/nvk681/Gumo/compare/v1.0.7...09fc4ff

## 2.0.0 - never released

This version was not published to npm or tagged. Its changes were released in 2.0.1.

### Breaking

- **Node.js:** Requires Node.js >= 24.0.0 (LTS). See `.nvmrc` and `engines` in `package.json`.
- **Elasticsearch client:** Replaced deprecated `elasticsearch@14` with `@elastic/elasticsearch@^8`. Index API now uses `document` (no `type` or stringified `body`).
- **Neo4j:** Upgraded `neo4j-driver` from `^4` to `^5`. Constraint syntax updated to Neo4j 4.0+ (`FOR ... REQUIRE ... IS UNIQUE`).

### Added

- Config can be omitted: if `config.json` is not found in the current directory, in-package defaults are used so `require('gumo')` works when used as a dependency.
- ESLint 9 + flat config; `npm run lint`.
- CI (GitHub Actions) on Node 24; `package-lock.json` for reproducible installs.

### Changed

- **Crawler:** Replaced deprecated `request` with Node built-in `fetch()`. Replaced `underscore` with native JS (no new dependencies).
- **Publish:** `package.json` `files` field limits the npm tarball to `gumo.js`, `crawler/`, `libs/`, and `config.json`.

### Fixed

- Neo4j transaction callbacks now return the `tx.run()` promise so writes complete correctly.
- Crawler works when run without a `config.json` in CWD (uses inline defaults).

