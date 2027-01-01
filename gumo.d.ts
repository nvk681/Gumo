declare class Gumo {
  /** Sets options. Can be called several times. What is left out keeps its value. */
  configure (options?: Gumo.Options): void
  /**
   * Crawls the site. Resolves when everything is written. Problems during the crawl are in `errors`.
   * Throws when the settings make no sense.
   */
  insert (hooks?: Gumo.Hooks): Promise<Gumo.Summary>
}

declare namespace Gumo {
  interface Options {
    crawler?: CrawlerOptions
    /** `false` turns Elasticsearch off. */
    elastic?: ElasticOptions | false
    /** `false` turns Neo4j off. */
    neo4j?: Neo4jOptions | false
    security?: SecurityOptions
    /** Own fields, each with a CSS selector, stored as `extract.<name>`. */
    extract?: Record<string, string | ExtractRule>
  }

  interface ExtractRule {
    selector: string
    /** Read this attribute instead of the text. */
    attr?: string
    /** Return a list of all matches instead of the first one. */
    all?: boolean
  }

  interface CrawlerOptions {
    /** Page to start from. Required before `insert()`. */
    url?: string
    userAgent?: string
    Cookie?: string
    saveOutputAsHtml?: 'Yes' | 'No'
    saveOutputAsJson?: 'Yes' | 'No'
    saveOutputAsMarkdown?: 'Yes' | 'No'
    maxRequestsPerSecond?: number
    maxConcurrentRequests?: number
    /** Milliseconds that one request may take. */
    timeout?: number
    retries?: number
    respectRobotsTxt?: boolean
    whiteList?: string[]
    blackList?: string[]
    defaultEncoding?: string
    depth?: number
    /** 0 means no limit. */
    maxPages?: number
    /** Milliseconds. 0 means no limit. */
    maxDuration?: number
    sitemap?: boolean
    /** Query parameters to remove from addresses, such as `utm_*`. */
    ignoreParams?: string[]
    deduplicate?: boolean
    respectMetaRobots?: boolean
    mainText?: boolean
    /** Needs Elasticsearch. */
    onlyChanged?: boolean
    autoThrottle?: boolean
    /** File that remembers the progress, so that a crawl can go on. */
    stateFile?: string
    /** `browser` runs the scripts of pages. Needs Playwright. */
    render?: 'none' | 'browser'
  }

  interface ElasticOptions {
    url?: string
    index?: string
    apiKey?: string
    user?: string
    password?: string
    pipeline?: string
    attachments?: boolean
    maxAttachmentBytes?: number
    /** `true`, or the name of an inference endpoint. */
    semantic?: boolean | string
    purge?: 'off' | 'report' | 'delete'
    /** 0 to 1. */
    purgeLimit?: number
  }

  interface Neo4jOptions {
    url?: string
    user?: string
    password?: string
  }

  interface SecurityOptions {
    privateNetworks?: 'start-host' | 'block' | 'allow'
    hiddenText?: 'keep' | 'remove' | 'flag'
    savedHtml?: 'original' | 'safe'
    maxPageBytes?: number
  }

  interface Hooks {
    /** Called before a page is stored. The crawl waits when it returns a promise. */
    onPage?: (page: Page, progress: Progress) => unknown
    /** Called for every problem. */
    onError?: (error: CrawlError) => unknown
    /** Ends the crawl. What was read is still stored. */
    signal?: AbortSignal
  }

  interface Progress {
    /** Pages read so far. */
    pages: number
    /** Pages that are queued or on their way. */
    waiting: number
  }

  interface CrawlError {
    /** Where it went wrong, such as `crawl`, `elasticsearch`, `neo4j`, `file`, `onPage`, `page`, `purge` or `state`. */
    stage: string
    url: string | null
    message: string
  }

  /** A page as it is stored in Elasticsearch and in JSON files. */
  interface Page {
    title: string
    link: string
    parent: string
    dump: string
    meta: [{ description?: string, keywords?: string }]
    hash: string
    /** ISO date, like the two others. */
    crawledAt: string
    publishedAt?: string
    modifiedAt?: string
    status?: number
    contentType?: string
    language?: string
    charset?: string
    charsetSource?: 'bom' | 'header' | 'meta' | 'detected' | 'default'
    canonical?: string
    hasHiddenText?: boolean
    headings?: Array<{ level: number, text: string }>
    openGraph?: Partial<Record<'title' | 'type' | 'url' | 'image' | 'description' | 'siteName' | 'locale', string>>
    jsonLd?: unknown[]
    extract?: Record<string, string | string[]>
    mainText?: string
    etag?: string
    lastModified?: string
    links?: string[]
  }

  interface Summary {
    pages: number
    blockedByRobots: number
    stored: { elasticsearch: number, neo4j: number }
    errors: CrawlError[]
    /** Only when the crawl ended early. */
    stoppedBy?: 'maxPages' | 'maxDuration' | 'signal'
    /** Only with `crawler.deduplicate`. */
    duplicates?: number
    /** Only with `crawler.onlyChanged`. */
    unchanged?: number
    /** Only with `crawler.respectMetaRobots`. */
    notIndexed?: number
    /** Only with `elastic.purge`. */
    purge?: { checked: number, gone: string[], removed: { elasticsearch: number, neo4j?: number } }
  }
}

export = Gumo
