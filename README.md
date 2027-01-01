# 🕸️Gumo

*"Gumo" (蜘蛛) is Japanese for "spider".*

[![npm version](https://badge.fury.io/js/gumo.svg)](//npmjs.com/package/gumo) [![CI](https://github.com/nvk681/Gumo/actions/workflows/ci.yml/badge.svg)](https://github.com/nvk681/Gumo/actions/workflows/ci.yml) [![MIT license](https://img.shields.io/badge/License-MIT-blue.svg)](https://gumo.mit-license.org/)

## Overview 👓

A web-crawler (get it?) and scraper that extracts data from a family of nested dynamic webpages with added enhancements to assist in knowledge mining applications. Written in NodeJS.

Gumo reads the HTML that the server sends. Pages that are built by JavaScript look empty to it, unless you turn on [a browser](#pages-built-by-javascript).

## Release history

Gumo was first published on GitHub in April 2021.
It was first published on [npm](https://www.npmjs.com/package/gumo) on 21 April 2021 and can be installed with `npm i gumo`.

| Version | npm publish date | Summary |
| --- | --- | --- |
| 1.0.0–1.0.4 | 2021-04-21 | Initial npm release and same-day updates. |
| 1.0.6 | 2021-04-26 | Added support for configuring the crawler and its stores from code. |
| 1.0.7 | 2022-07-27 | Updated remaining references from Kumo to Gumo. |
| 2.0.1 | 2026-02-18 | Modernization release requiring Node.js `>=24.0.0`, with updated Elasticsearch and Neo4j clients. |
| 2.0.2 | 2026-11-24 | Corrected the author's surname spelling in package metadata and license. |
| 3.0.0 | 2026-12-31 | Command line, robots.txt support, gentler defaults, and fixes for the link graph and a cookie leak. |
| 3.1.0 | not published yet | Elasticsearch login, custom User-Agent, `Crawl-delay`, other character sets, no more overwritten files, search in many languages, security settings, and many ways to crawl: limits, resuming, sitemaps, own fields, Markdown and JavaScript pages. |

## Table of Contents 📖

- [🕸️Gumo](#️gumo)
  - [Overview 👓](#overview-)
  - [Release history](#release-history)
  - [Table of Contents 📖](#table-of-contents-)
  - [Features 🌟](#features-)
  - [Requirements 📋](#requirements-)
- [Installation 🏗️](#installation-️)
  - [Usage 👨‍💻](#usage-)
  - [Development 🛠️](#development-)
  - [Configuration ⚙️](#configuration-️)
  - [More ways to crawl 🧭](#more-ways-to-crawl-)
    - [Limits and going on](#limits-and-going-on)
    - [Duplicates](#duplicates)
    - [Your own fields](#your-own-fields)
    - [Main text and Markdown](#main-text-and-markdown)
    - [Crawling again](#crawling-again)
    - [Following and stopping a crawl](#following-and-stopping-a-crawl)
    - [One database, or none](#one-database-or-none)
    - [Pages built by JavaScript](#pages-built-by-javascript)
    - [TypeScript](#typescript)
  - [Security 🔒](#security-)
  - [ElasticSearch ⚡](#elasticsearch-)
    - [Page data](#page-data)
    - [Languages](#languages)
    - [Files](#files)
    - [Search by meaning](#search-by-meaning)
    - [Deleted pages](#deleted-pages)
    - [Encodings](#encodings)
    - [Logging in](#logging-in)
  - [GraphDB ☋](#graphdb-)
    - [Nodes](#nodes)
    - [Relationships](#relationships)
  - [Changelog](#changelog)
  - [Roadmap](#roadmap)

## Features 🌟

- Crawl from the [command line](#usage-) or from code.
- Follow and store the pages on the hostname you start from. Links to other hosts, including subdomains, are not requested. If the start URL redirects between `example.com` and `www.example.com`, both count as the same site.
- Refuse to be sent into your [internal network](#security-) by a crawled site, and optionally remove hidden text and scripts.
- Respect robots.txt including `Crawl-delay`, limit the request rate, and retry temporary failures.
- Scrape meta-tags and body text from every HTML page, in any character set that browsers support. Other files, such as PDFs, are stored with their URL only, or [with their text](#files).
- Stop at a limit and [go on later](#limits-and-going-on), read sitemaps, and skip [duplicates](#duplicates) and [unchanged pages](#crawling-again).
- Pick out [your own fields](#your-own-fields), the [main text, or Markdown](#main-text-and-markdown) for AI models.
- Store entire sitemap in a GraphDB (currently supports Neo4J).
- Store page content in ElasticSearch for easy full-text lookup.
- Use the same page URL hash as the Elasticsearch document ID and the Neo4j page node’s `pid`.

## Requirements 📋

- **Node.js** 24 or newer. Tested on 24 and 26, the current LTS.
- **Elasticsearch** 9.
- **Neo4j** 4.4 or newer.

No databases yet? The repository has a `docker-compose.yml` that starts both for development: `docker compose up -d --wait`.

## Installation 🏗️

[![NPM](https://nodei.co/npm/gumo.png?mini=true)](https://nodei.co/npm/gumo/)

```bash
npm install gumo
```

## Usage 👨‍💻

Only crawl sites you own or are allowed to crawl.

From the command line:

```bash
npx gumo --url https://www.example.com --depth 2
```

| Option | Description |
| --- | --- |
| `-u`, `--url` | Page to start from |
| `-d`, `--depth` | How many levels of links to follow, 1 to 999 (default: 3) |
| `-c`, `--config` | JSON file with the same options as `configure()` below |
| `-r`, `--resume` | Save the progress in this file, and [go on](#limits-and-going-on) from there next time |
| `-h`, `--help` | Show help |
| `-v`, `--version` | Show the version |

The exit code is 0 when everything was stored, 1 when nothing was crawled or something could not be stored, 2 for wrong usage, and 130 after Ctrl+C. Broken links are reported but do not change the exit code.

From code:

```js
// 1: import the module
const gumo = require('gumo')

// 2: instantiate the crawler
let cron = new gumo()

// 3: call the configure method and pass the configuration options
cron.configure({
    'neo4j': { // replace with your details or remove if not required
        'url' : 'neo4j://localhost',
        'user' : 'neo4j',
        'password' : 'gumo123'
    },
    'elastic': { // replace with your details or remove if not required
        'url' : 'http://localhost:9200',
        'index' : 'gumo' // must be lowercase
    },
    'crawler': {
        'url': 'https://www.example.com',
    }
});

// 4: start crawling
cron.insert().then((summary) => {
    console.log(summary)
    // {
    //   pages: 12, blockedByRobots: 1,
    //   stored: { elasticsearch: 12, neo4j: 12 },
    //   errors: [{ stage: 'crawl', url: 'https://www.example.com/old', message: 'HTTP 404' }]
    // }
})
```

`insert()` resolves when both databases have finished writing. Problems during the crawl are listed in `errors` and do not reject the promise. If one database cannot be reached, the other one is still filled.

**Note:** The config params passed to `cron.configure` above are the default values. See [Configuration](#configuration-️) for all options.

When using Gumo as a dependency (e.g. `require('gumo')` with no `config.json` in your project), in-package defaults are used; pass your Elasticsearch, Neo4j, and crawler settings via `configure()` before calling `insert()`.

### Development 🛠️

| Script   | Description                          |
| -------- | ------------------------------------ |
| `npm run dev -- <url>` | Crawl a site with the example in `index.js`. |
| `npm run lint` | Run [ESLint](https://eslint.org/) on the project (see `eslint.config.js`). |
| `npm test`    | Run the tests with Node's built-in runner. They use a local test site and in-memory stores, so no databases are needed. |
| `npm run test:types` | Check the TypeScript types. |
| `npm run test:browser` | Test `crawler.render` with a real browser, see [CONTRIBUTING.md](CONTRIBUTING.md). |
| `npm run test:integration` | Run Gumo against real databases. Start them first with `docker compose up -d --wait`. |

CI runs on [GitHub Actions](https://github.com/nvk681/Gumo/actions) with Node 24 and 26. See [CONTRIBUTING.md](CONTRIBUTING.md) to get started.

## Configuration ⚙️

The behavior of the crawler can be customized by passing a custom configuration object to the `configure()` method. The following are the attributes which can be configured:

| Attribute ( * - Mandatory )                    | Type          | Accepted Values  | Description                                                                                | Default Value           | Default Behavior                                                         |
| :---------------------------- | :------------ | :--------------- | :----------------------------------------------------------------------------------------- | :---------------------- | :----------------------------------------------------------------------- |
| * crawler.url                   | string        |                  | Base URL to start scanning from                                                            | "" (empty string)       | Module is disabled                                                       |                                                                          |
| crawler.userAgent             | string        |                  | Name sent with every request. The part before the first `/` is matched in robots.txt       | "" (empty string)       | `gumo/<version> (+https://github.com/nvk681/Gumo)` is sent               |
| crawler.Cookie                | string        |                  | Cookie string to be sent to the start host only (useful for pages that require auth)       | "" (empty string)       | Cookies will not be attached to the requests                             |
| crawler.saveOutputAsHtml      | string        | "Yes"/"No"       | Whether or not to store scraped content as HTML files in the output/html/ directory, named `<title>-<hash>.html`        | "No"                    | Saving output as HTML files is disabled                                  |
| crawler.saveOutputAsJson      | string        | "Yes"/"No"       | Whether or not to store scraped content as JSON files in the output/json/ directory, named `<title>-<hash>.json`        | "No"                    | Saving output as JSON files is disabled                                  |
| crawler.maxRequestsPerSecond  | int           | above 0 | The maximum number of requests to be sent to the target in one second                      | 5                       |                                                                          |
| crawler.maxConcurrentRequests | int           | above 0 | The maximum number of concurrent connections to be created with the host at any given time | 5                       |                                                                          |
| crawler.timeout               | int           | milliseconds     | How long one request may take                                                              | 30000                   |                                                                          |
| crawler.retries               | int           | 0 or more        | Extra attempts after a network error, a timeout, or status 408, 429, 500, 502, 503 or 504  | 2                       |                                                                          |
| crawler.respectRobotsTxt      | boolean       | true/false       | Whether to skip pages that robots.txt disallows, and wait as long as its `Crawl-delay` asks (at most 30 seconds)                          | true                    | Disallowed pages are skipped and counted in `blockedByRobots`            |
| crawler.whiteList             | Array(string) |                  | If populated, only these URLs will be traversed                                            | [] (empty array)        | All URLs with the same hostname as the "url" attribute will be traversed |
| crawler.blackList             | Array(string) |                  | If populated, these URLs will ignored                                                      | [] (empty array)        |                                                                          |
| crawler.defaultEncoding       | string        | such as "shift_jis" | Encoding of pages that do not say which one they use. Set it when you know the site and its text comes out garbled | "" (empty string) | The encoding is detected |
| crawler.maxPages | int | 0 or more | End the crawl after this many pages, see [Limits](#limits-and-going-on) | 0 | No limit |
| crawler.maxDuration | int | milliseconds | End the crawl after this time | 0 | No limit |
| crawler.stateFile | string |  | File that remembers the progress, to [go on](#limits-and-going-on) after a stop or a crash | "" (empty string) | Nothing is remembered |
| crawler.autoThrottle | boolean | true/false | Wait longer between requests when the site answers slowly or with errors, up to 30 seconds | false | Only the limits above apply |
| crawler.sitemap | boolean | true/false | Also crawl the pages in the sitemaps that robots.txt names, or in `/sitemap.xml` | false | Only links are followed |
| crawler.ignoreParams | Array(string) | such as ["utm_*", "fbclid"] | Query parameters to remove from every link. `*` stands for anything. See [Duplicates](#duplicates) | [] (empty array) | Links are requested as they are |
| crawler.deduplicate | boolean | true/false | Store a page with several addresses once, see [Duplicates](#duplicates) | false | Each address is a page |
| crawler.respectMetaRobots | boolean | true/false | Do not store pages marked `noindex`, and do not follow links marked `nofollow`. Reads `<meta name="robots">`, `rel="nofollow"` and the `X-Robots-Tag` header | false | These marks are ignored |
| crawler.onlyChanged | boolean | true/false | Skip pages that did not change since the last crawl, see [Crawling again](#crawling-again) | false | Every page is read in full |
| crawler.mainText | boolean | true/false | Also store `mainText`: the text without menus and footers, see [Main text](#main-text-and-markdown) | false | No such field |
| crawler.saveOutputAsMarkdown | string | "Yes"/"No" | Save the main text of each page as Markdown in output/markdown/ | "No" | No Markdown files |
| crawler.render | string | "none", "browser" | Run the scripts of pages in a browser, see [Pages built by JavaScript](#pages-built-by-javascript) | "none" | Pages are read as the server sends them |
| crawler.depth                 | int           | range: 1 to 999  | Depth up to which nested hyperlinks will be followed                                       | 3                       |                                                                          |
| * elastic.url                   | string        |                  | URI of the ElasticSearch instance to connect to                                            | "http://localhost:9200" |                                                                          |
| * elastic.index                 | string        |                  | The name of the ElasticSearch index to store results in                                    | "gumo"                  |                                                                          |
| elastic.apiKey                | string        |                  | API key for an ElasticSearch server with security turned on. Wins over user and password   | "" (empty string)       | No login is sent                                                         |
| elastic.user                  | string        |                  | ElasticSearch username                                                                     | "" (empty string)       | No login is sent                                                         |
| elastic.password              | string        |                  | ElasticSearch password                                                                     | "" (empty string)       |                                                                          |
| elastic.pipeline              | string        |                  | Name of your own ingest pipeline, which every page goes through                            | "" (empty string)       | No pipeline is used                                                      |
| elastic.attachments           | boolean       | true/false       | Read the text of PDF, Word, Excel, PowerPoint and similar files, see [Files](#files)       | false                   | Files are stored with their URL only                                     |
| elastic.maxAttachmentBytes    | int           | above 0          | Largest file to read. Larger files are reported and stored without text                    | 10485760 (10 MB)        |                                                                          |
| elastic.semantic              | boolean or string | true/false, or the name of an inference endpoint | Add a field for [search by meaning](#search-by-meaning). Can need a paid license and cost money | false | No such field |
| elastic.purge                 | string        | "off", "report", "delete" | What to do with stored pages that the site has [deleted](#deleted-pages)          | "off"                   | They stay in the databases                                               |
| elastic.purgeLimit            | number        | 0 to 1           | Delete nothing when more than this share of the pages of the site would go                 | 0.2 (20%)               |                                                                          |
| * neo4j.url                     | string        |                  | The URI of a running Neo4J instance (uses the Bolt driver to connect)                      | "neo4j://localhost"     |                                                                          |
| * neo4j.user                    | string        |                  | Neo4J server username                                                                      | "neo4j"                 |                                                                          |
| * neo4j.password                | string        |                  | Neo4J server password                                                                      | "gumo123"               |                                                                          |
| extract.\<name\> | string or object | a CSS selector | [Your own fields](#your-own-fields) | | No extra fields |
| security.privateNetworks      | string        | "start-host", "block", "allow" | Which internal addresses may be requested, see [Security](#security-)          | "start-host"            | Only the host you start from may be internal                             |
| security.hiddenText           | string        | "keep", "remove", "flag" | What to do with text that visitors cannot see                                       | "keep"                  | Hidden text is stored like other text                                    |
| security.savedHtml            | string        | "original", "safe" | Whether files from `saveOutputAsHtml` keep the scripts of the site                        | "original"              | Files are saved as received                                              |
| security.maxPageBytes         | int           | above 0          | Largest page to read, in bytes after unpacking. Larger pages are reported as an error      | 16777216 (16 MB)        |                                                                          |

## More ways to crawl 🧭

Everything here is off until you turn it on.

### Limits and going on

`maxPages` and `maxDuration` end a crawl early. What was read is still stored, and `summary.stoppedBy` says why it ended. Pages on their way when the time is over are dropped.

With a state file, a crawl goes on after a limit, a crash or Ctrl+C:

```bash
npx gumo --url https://www.example.com --resume crawl.state
npx gumo --resume crawl.state
```

A page counts as done only after it was stored everywhere. Pages that could not be stored or did not answer are read again. Ctrl+C once stores what was read, twice quits at once. Delete the file to start from the beginning. The limits count from zero each time.

### Duplicates

- `ignoreParams: ['utm_*', 'fbclid']` removes tracking parameters, so `/a?utm_source=x` and `/a` are requested once.
- `deduplicate: true` stores a page once when it names another address of the same site in `<link rel="canonical">`, or when two addresses differ only after the `?` and title and text are exactly the same. Pages that only look alike are never merged. The other addresses are in `aliases`, in both databases, and `summary.duplicates` counts them.

A canonical address that is the start page is ignored on other pages, because many sites set it by mistake.

### Your own fields

`extract` is a section of its own. Each field has a [CSS selector](https://developer.mozilla.org/en-US/docs/Web/CSS/CSS_selectors), and is stored as `extract.<name>`:

```js
cron.configure({
    'crawler': { 'url': 'https://www.example.com' },
    'extract': {
        'price': '.price', // the text of the first match
        'images': { 'selector': 'img', 'attr': 'src', 'all': true } // a list
    }
})
```

Addresses in `href` and `src` are made absolute. A field without a match is left out, or is an empty list with `all`.

### Main text and Markdown

`mainText: true` and `saveOutputAsMarkdown: 'Yes'` use `<main>` or a single `<article>` when the page has one. Otherwise they leave out menus, footers, cookie banners and lists of links. That is a guess, so the whole text stays in `dump`.

Markdown files are handy for AI models. Read about [hidden text](#security-) first.

### Crawling again

`onlyChanged: true` asks the site whether a page changed since it was stored, with the `ETag` or `Last-Modified` header. An unchanged page is not stored again, and its links are still followed. It needs Elasticsearch. The first crawl with it reads everything.

Unchanged pages are not passed to `onPage` and not written to Neo4j or files. After you change what is stored, such as `extract`, do one crawl without `onlyChanged`.

### Following and stopping a crawl

```js
const controller = new AbortController()
cron.insert({
    onPage: async (page, { pages, waiting }) => console.log(pages, page.title), // before the page is stored
    onError: ({ stage, url, message }) => console.warn(stage, url, message),
    signal: controller.signal // controller.abort() ends the crawl and stores what was read
})
```

The crawl waits while `onPage` works. Do not change the page there.

### One database, or none

`elastic: false` or `neo4j: false` turns a database off. With both off, turn on files or pass `onPage`.

### Pages built by JavaScript

`render: 'browser'` opens each page in Chromium and reads it after its scripts ran. It needs [Playwright](https://playwright.dev), which is large and therefore not installed with Gumo:

```bash
npm install playwright && npx playwright install chromium
```

- It is much slower. Turn it on only when pages look empty without it.
- Scripts and the data they ask for count for the rate limit, and follow robots.txt, `blackList` and `security`. They may come from other sites, such as a CDN.
- Images, styles, fonts, frames, popups and everything except GET requests are blocked. A page that loads its text with POST stays incomplete.
- A page is read when it has asked for nothing for half a second, or after `crawler.timeout`.
- Saved HTML files contain the page after its scripts ran.
- With `onlyChanged`, new data behind an unchanged page is not noticed.

### TypeScript

Types come with the package: `import Gumo from 'gumo'`.

## Security 🔒

A crawled site is a stranger, and it decides what Gumo downloads next. These settings go in their own section. A wrong value throws an error instead of being ignored.

```js
cron.configure({
    'security': {
        'privateNetworks': 'block',
        'hiddenText': 'remove',
        'savedHtml': 'safe'
    },
    'crawler': { 'url': 'https://www.example.com' }
})
```

**Internal addresses (`privateNetworks`).** A site can redirect to `http://localhost:9200` or to the metadata address of a cloud server, and so read what only your computer can reach. Gumo checks the address of every connection, including redirects, retries and robots.txt.

| Value | Use it when |
| --- | --- |
| `start-host` | You crawl public sites, `localhost` or an intranet. Only the host and port you start from may be internal. |
| `block` | Other people choose the start URL, for example in a web service. |
| `allow` | You crawl an intranet with several hosts or ports, and trust it. Nothing is checked. |

Behind a proxy (`NODE_USE_ENV_PROXY=1`) the proxy makes the connection, so Gumo can only check names that your computer can look up. Block internal addresses in the proxy too.

**Hidden text (`hiddenText`).** Hidden text is a common way to give instructions to an AI model that reads the page. `remove` leaves it out. `flag` keeps it and adds `hasHiddenText` (true or false) to each web page in Elasticsearch and in JSON files. Both look at `hidden`, `aria-hidden="true"`, `display:none` and `visibility:hidden` in a `style` attribute, `<template>`, `<noscript>` and invisible characters. Links in hidden elements are still followed.

This lowers the risk but cannot remove it. Visible text can contain instructions too, and styles in `<style>` or CSS files are not read. Never let an AI model act on crawled text without limits.

**Saved files (`savedHtml`).** An original page runs the site's JavaScript when you open it. `safe` removes scripts, event handlers, `javascript:` links, styles, frames and forms. Images are still loaded from the site.

**Showing stored text in your app.** Titles and text in Elasticsearch and Neo4j are stored exactly as the site wrote them, such as `<script>alert(1)</script>`. Escape them before you put them in a page. Most frameworks do this for you, but not `innerHTML`.

## ElasticSearch ⚡

Page content is stored with the URL and a hash. The index is set via the `elastic.index` config (or `config.json`). If the index does not exist, it is created. Gumo uses the official `@elastic/elasticsearch` client; each page is indexed with **id** = hash and **document** = the page object (no separate type field). Pages are sent in batches, so the last ones appear up to a second later.

### Page data

Besides the URL, title and text, each page is stored with these fields when it has them:

| Field | Meaning |
| --- | --- |
| `status`, `contentType`, `crawledAt` | HTTP status, type of the file, and when it was read |
| `canonical` | The address that the page names as its main one |
| `aliases` | Other addresses of the same page, with `crawler.deduplicate` |
| `headings` | `[{ level, text }]`, up to 200 |
| `openGraph` | `title`, `type`, `url`, `image`, `description`, `siteName` and `locale` |
| `jsonLd` | Structured data, up to 20 blocks. Search in it with names such as `jsonLd.@type` |
| `publishedAt`, `modifiedAt` | From `article:published_time` and `article:modified_time`, or from JSON-LD |
| `extract`, `mainText` | See [More ways to crawl](#more-ways-to-crawl-) |

An index from an older version of Gumo does not get `openGraph`, `headings` and `jsonLd`.

### Languages

Each page is stored with its `language`, such as `de`. It comes from `<html lang>`, then from the `Content-Language` header, and then from the language model that is part of Elasticsearch (`lang_ident_model_1`). Without that model, the language of such pages stays empty.

In an index that Gumo 3.1 or newer creates, the text is also stored in a field for its language, such as `content.de`, so a search for `haus` finds `Häuser`. The field `dump` contains the text of every page. Search in all of them:

```json
{
  "query": {
    "multi_match": { "query": "haus", "fields": ["title", "dump", "content.*"] }
  }
}
```

Chinese, Japanese, Korean, Thai, Khmer, Lao and Burmese use the [ICU plugin](https://www.elastic.co/docs/reference/elasticsearch/plugins/analysis-icu) when it is installed before the index is created. Without it, the first four use the built-in analyzers.

**Moving from an older index.** Gumo never changes the layout of an existing index, and keeps writing to it without the language fields. To get them without downtime:

1. Crawl into a new index, for example `elastic.index: 'gumo-2'`. Your app keeps using `gumo`.
2. Check the new index, and back up the old one if you may still need it.
3. Replace the old index with an [alias](https://www.elastic.co/docs/manage-data/data-store/aliases) of the same name. This happens in one step, and **deletes the old index**:

   ```json
   POST _aliases
   { "actions": [
     { "remove_index": { "index": "gumo" } },
     { "add": { "index": "gumo-2", "alias": "gumo" } }
   ] }
   ```

Your app and Gumo can go on using the name `gumo`. Next time, an alias can move without deleting anything: `remove` it from one index and `add` it to the other.

### Files

`elastic.attachments: true` downloads PDF, Word, Excel, PowerPoint, OpenDocument, RTF and EPUB files and lets Elasticsearch read up to 1,000,000 characters of their text into `dump`. The file itself is not stored. A file that cannot be read, such as an encrypted one, has the reason in `attachmentError`. Gumo creates a pipeline named `gumo-attachments` for this, which needs the right to manage ingest pipelines.

### Search by meaning

`elastic.semantic: true` adds the field `semantic` of the type [`semantic_text`](https://www.elastic.co/docs/reference/elasticsearch/mapping-reference/semantic-text), so a search for "cheap flights" can also find "low-cost airlines". It needs a new index. **It may need a paid Elastic license, and every page is sent to a model, which can cost money.** Gumo tries the model once before the crawl, and stores nothing in Elasticsearch when that fails.

The default model can change between versions of Elasticsearch. To choose one, pass the name of an [inference endpoint](https://www.elastic.co/docs/api/doc/elasticsearch/group/endpoint-inference) instead of `true`.

### Deleted pages

A page that the site deletes stays in your databases, unless you turn on `elastic.purge`. After the crawl, Gumo asks the site for every stored page that it did not come across. A page counts as deleted only when it answers 404 or 410 itself. Errors, timeouts, redirects, robots.txt rules, a smaller depth and `blackList` never delete anything.

- `'report'` lists the pages in the result: `summary.purge.gone`.
- `'delete'` also removes them from Elasticsearch and Neo4j. Start with `report` to see what would go.

Nothing is deleted when the start page cannot be read, when one of the databases cannot be reached, or when more than 20% of the pages would go. Raise `elastic.purgeLimit` if that many pages really are gone. With a large index and a small crawl, this sends one request for each page that was not crawled.

### Encodings

Gumo reads every encoding in the [standard for browsers](https://encoding.spec.whatwg.org/). It looks at the byte order mark, the `Content-Type` header, the `<meta>` tag or XML declaration, and then at the text itself. Each page is stored with:

| Field | Example | Meaning |
| --- | --- | --- |
| `charset` | `shift_jis` | The encoding that was used |
| `charsetSource` | `detected` | `bom`, `header`, `meta`, `detected` (found from the text) or `default` (not recognized, or plain ASCII) |

Detection is a guess. In our measurement with Wikipedia text in 24 combinations of language and encoding, it was right for 93% of the samples of 200 characters, but only for about 74% of those with 20. Polish, Czech and Lithuanian are the weakest. If text is garbled, search for `charsetSource: detected` and set `crawler.defaultEncoding`.

UTF-7, UTF-32, HZ-GB-2312, ISO-2022-CN and ISO-2022-KR are not supported, as in browsers, partly because they can hide scripts from security checks. Such pages are listed in `errors`.

### Logging in

Elasticsearch has security turned on by default. Pass an API key, or a user name and password. Keep them out of your code:

```js
cron.configure({
    'elastic': {
        'url': 'https://localhost:9200',
        'apiKey': process.env.ELASTIC_API_KEY
    },
    'crawler': { 'url': 'https://www.example.com' }
})
```

A new Elasticsearch server uses its own certificate, which Node.js does not trust yet. Point Node.js to it: `NODE_EXTRA_CA_CERTS=/path/to/http_ca.crt node app.js`.

## GraphDB ☋

The sitemap of all the traversed pages is stored in a convenient graph. The following structure of nodes and relationships is followed:

### Nodes

- **Label**: Page
- **Properties**:

| Property Name | Type   | Description                                                                                                 |
| :------------ | :----- | :---------------------------------------------------------------------------------------------------------- |
| pid           | String | UID generated by the crawler which can be used to uniquely identify a page across ElasticSearch and GraphDB |
| link          | String | URL of the current page                                                                                     |
| parent        | String | URL of the page from which the current page was accessed (typically only used while creating relationships) |
| title         | String | Page title as it appears in the page header                                                                 |
| aliases       | List   | Other addresses of the page, with `crawler.deduplicate`                                                     |

### Relationships

| Name       | Direction                | Condition         |
| :--------- | :----------------------- | :---------------- |
| links_to   | (a)-[r1:links_to]->(b)   | a.link = b.parent |
| links_from | (b)-[r2:links_from]->(a) | a.link = b.parent |

Each page is linked to the page where Gumo first found it, so the graph shows how the site was discovered, not every link on it.

Gumo 2 created duplicate relationships when a site was crawled more than once. Gumo 3 does not add more, but it does not remove old ones. To remove them, back up your data and run:

```cypher
MATCH (a:Page)-[r:links_to|links_from]->(b:Page)
WITH a, b, type(r) AS type, collect(r) AS links
UNWIND links[1..] AS extra
DELETE extra
```

## Changelog

See [CHANGELOG.md](CHANGELOG.md) for upgrade notes and the [release history](#release-history) for npm publish dates.

## Roadmap

- [ ] Add automated cross-store integrity checks for Elasticsearch and Neo4j.

- [x] Make it executable from CLI
- [x] Enable to send config parameters while invoking the gumo
- [x] CI (GitHub Actions, lint + test)
- [x] Write more tests
