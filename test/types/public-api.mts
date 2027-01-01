// Checked by "npm run test:types". Never runs. Every @ts-expect-error fails the check when TypeScript accepts the line.
import Gumo from '../../gumo.js'

const gumo = new Gumo()
gumo.configure()
gumo.configure({
  crawler: { url: 'https://example.com', maxPages: 5, ignoreParams: ['utm_*'], render: 'browser', saveOutputAsMarkdown: 'Yes' },
  elastic: { index: 'pages', semantic: 'my-endpoint', purge: 'report' },
  neo4j: false,
  security: { privateNetworks: 'block' },
  extract: { price: '.price', images: { selector: 'img', attr: 'src', all: true } }
})

const options: Gumo.Options = { elastic: false, neo4j: { user: 'neo4j' } }
gumo.configure(options)

const controller = new AbortController()
const summary: Gumo.Summary = await gumo.insert({
  onPage: async (page, { pages }) => { const text: string = page.dump + page.headings?.[0]?.text + pages; return text },
  onError: ({ stage, url }) => { const where: string | null = url ?? stage; return where },
  signal: controller.signal
})
const gone: string[] = summary.purge?.gone ?? []
const count: number = summary.stored.neo4j + gone.length + (summary.duplicates ?? 0)
if (summary.stoppedBy === 'signal') controller.abort(count)

// @ts-expect-error
gumo.configure({ crawler: { maxPage: 5 } })
// @ts-expect-error
gumo.configure({ crawler: { sitemap: 'Yes' } })
// @ts-expect-error
gumo.configure({ elastic: true })
// @ts-expect-error
gumo.configure({ security: { hiddenText: 'delete' } })
// @ts-expect-error
gumo.configure({ extract: { price: { attr: 'href' } } })
// @ts-expect-error
gumo.insert({ onPage: 5 })
// @ts-expect-error
summary.pages.length
