# Contributing to Gumo

Thanks for helping. Bug reports, documentation fixes and small pull requests are all welcome.
New here? Look for issues labelled [good first issue](https://github.com/nvk681/Gumo/labels/good%20first%20issue).

## Set up

You need Node.js 24 or newer. The repository uses Node 26 (`nvm use`).

```bash
git clone https://github.com/nvk681/Gumo.git
cd Gumo
npm ci
npm run lint
npm test
npm run test:types
```

`npm test` needs no databases. It crawls a small site on your own machine and uses in-memory stores. A test that tries to reach the internet fails.

## Try it with real databases

You need Docker.

```bash
docker compose up -d --wait
npm run test:integration
npm run dev -- https://example.com
docker compose down --volumes
```

To test with the ICU plugin for Asian languages:

```bash
docker compose --profile icu up -d --wait elasticsearch-icu neo4j
ELASTIC_URL=http://localhost:9202 ELASTIC_ICU=1 node --test test/integration/elasticsearch.test.js
```

To test logging in to an Elasticsearch server with security turned on:

```bash
docker compose --profile secure up -d --wait elasticsearch-secure
docker compose --profile secure cp elasticsearch-secure:/usr/share/elasticsearch/config/certs/http_ca.crt .
NODE_EXTRA_CA_CERTS=./http_ca.crt npm run test:secure
docker compose --profile secure down --volumes
```

Only crawl sites you own or are allowed to crawl.

To test `crawler.render` with a real browser:

```bash
npm install --prefix ../gumo-playwright playwright
../gumo-playwright/node_modules/.bin/playwright install chromium
NODE_PATH=../gumo-playwright/node_modules npm run test:browser
```

## Where things are

| Path | What it does |
| --- | --- |
| `gumo.js`, `gumo.d.ts` | Public API: `configure()` and `insert()`, and its TypeScript types |
| `bin/gumo.js`, `libs/cli.js` | The `gumo` command |
| `crawler/crawler.js` | Queue, rate limit and link following. Contains third-party code, so keep its license header. |
| `libs/fetcher.js` | Requests, timeouts, retries, redirects |
| `libs/robots.js` | robots.txt rules, and robots tags in pages |
| `libs/sitemap.js` | Reads sitemaps |
| `libs/state.js` | The file that lets a crawl go on later |
| `libs/urls.js`, `libs/duplicates.js` | Tracking parameters, and pages with several addresses |
| `libs/render.js` | Runs the scripts of pages in a browser |
| `libs/charset.js` | Turns the bytes of a page into text |
| `libs/html.js` | Reads title, text, links and other data from a page |
| `libs/content.js` | Own fields, main text and Markdown |
| `libs/network.js` | Refuses connections to internal addresses |
| `libs/text.js` | Invisible characters, and messages that are safe to print |
| `libs/safeHtml.js` | Removes scripts from saved HTML files |
| `libs/elasticHandler.js`, `libs/graphHandler.js` | Save pages to Elasticsearch and Neo4j |
| `libs/elasticSchema.js`, `libs/language.js` | Layout of a new index, and the analyzer of each language |
| `libs/purge.js` | Finds and removes pages that the site has deleted |
| `libs/config.js` | Defaults and `config.json` |
| `test/helpers/` | Local test site and fake stores |

## Pull requests

- Keep each pull request to one change.
- For a bug, first add a test that fails, then fix it.
- `npm run lint` and `npm test` must pass on Node 24 and 26. GitHub Actions checks both.
- Avoid new dependencies when Node.js already has what you need.
- Do not break `configure()` or `insert()` without discussing it in an issue first.
- Add a line to `CHANGELOG.md` when users will notice the change.
