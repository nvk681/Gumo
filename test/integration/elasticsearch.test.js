/*
 * The Elasticsearch store on a real server. ELASTIC_URL chooses the server, and ELASTIC_ICU=1 says
 * that it has the ICU plugin. Start the servers as CONTRIBUTING.md describes.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const { Client } = require('@elastic/elasticsearch')
const createElasticStore = require('../../libs/elasticHandler.js')
const { page, startSite } = require('../helpers/site.js')
const Gumo = require('../../gumo.js')

const url = process.env.ELASTIC_URL || 'http://localhost:9200'
const hasIcu = process.env.ELASTIC_ICU === '1'
const limit = { timeout: 120000 }
const elastic = new Client({ node: url })
test.after(() => elastic.close())

let count = 0
function newIndex (t) {
  const index = `gumo-test-${process.pid}-${count++}`
  t.after(() => elastic.indices.delete({ index, ignore_unavailable: true }))
  return index
}

async function openStore (t, index, elasticOptions = {}) {
  const store = createElasticStore({ elastic: url, elasticAuth: {}, index, elasticOptions }, { retryWait: 100 })
  t.after(() => store.close())
  await store.connect()
  await store.prepare()
  return store
}

const pageOf = (id, more) => ({ hash: `h${id}`, link: `https://a.test/${id}`, parent: '', title: '', dump: '', meta: [{}], ...more })

async function saveAll (store, pages) {
  const errors = []
  const writes = pages.map((page) => store.save(page).catch((error) => errors.push(`${page.link}: ${error.message}`)))
  store.flush()
  await Promise.all(writes)
  return errors
}

// language: [text, search words that appear in the text in another form or inside a longer run, words of another text]
const TEXTS = {
  en: ['The children were running through the old houses near the river.', 'house run', 'mountain'],
  de: ['Die Kinder spielten gestern in den alten Häusern am Fluss.', 'haus kind', 'berg'],
  ar: ['زار الطلاب المكتبات القديمة في المدينة وقرأوا الكتب.', 'مكتبة', 'جبل'],
  hi: ['बच्चे कल पुराने घरों के पास खेल रहे थे और किताबें पढ़ रहे थे।', 'किताब', 'पहाड़'],
  ru: ['Вчера дети играли в старых домах возле реки и читали книги.', 'книга дом', 'гора'],
  zh: ['昨天孩子们在河边的老房子里读书。', '孩子', '山脉'],
  ja: ['昨日、子供たちは川の近くの古い家で本を読みました。', '子供', '山脈'],
  ko: ['어제 아이들이 강가의 오래된 집에서 책을 읽었습니다.', '아이들이', '산맥'],
  th: ['เมื่อวานนี้เด็กๆ อ่านหนังสือในบ้านเก่าริมแม่น้ำ', 'หนังสือ', 'ภูเขา']
}

test('finds pages in nine languages', limit, async (t) => {
  const index = newIndex(t)
  const store = await openStore(t, index)
  assert.deepEqual(await saveAll(store, Object.entries(TEXTS).map(([language, [dump]]) => pageOf(language, { language, dump }))), [])
  await elastic.indices.refresh({ index })
  const search = async (query) => {
    const { hits } = await elastic.search({ index, query: { multi_match: { query, fields: ['title', 'dump', 'content.*'], operator: 'and', lenient: true } } })
    return hits.hits.map((hit) => hit._source.language)
  }
  for (const [language, [, words, other]] of Object.entries(TEXTS)) {
    assert.deepEqual(await search(words), [language], `${language}: ${words}`)
    assert.deepEqual(await search(other), [], `${language}: ${other}`)
  }
  const mapping = Object.values(await elastic.indices.getMapping({ index }))[0].mappings
  assert.equal(mapping.properties.content.properties.ja.analyzer, hasIcu ? 'gumo_icu' : 'cjk')
  t.diagnostic(`Japanese analyzer: ${mapping.properties.content.properties.ja.analyzer}`)
})

test('detects the language with the model of Elasticsearch', limit, async (t) => {
  const { trained_model_configs: [model] } = await elastic.ml.getTrainedModels({ model_id: 'lang_ident_model_1' })
  t.diagnostic(`lang_ident_model_1 needs the license level "${model.license_level}"`)
  const index = newIndex(t)
  const store = await openStore(t, index)
  assert.deepEqual(await saveAll(store, Object.entries(TEXTS).map(([language, [dump]]) => pageOf(language, { dump }))), [])
  for (const language of Object.keys(TEXTS)) {
    const { _source: source } = await elastic.get({ index, id: `h${language}` })
    assert.equal(source.language, language)
    assert.deepEqual(Object.keys(source.content), [language])
  }
})

test('very long and strange values are accepted, and a refused page is named', limit, async (t) => {
  const index = newIndex(t)
  const store = await openStore(t, index)
  const errors = await saveAll(store, [
    pageOf(1, { link: `https://a.test/${'a'.repeat(100000)}`, title: '蜘'.repeat(50000), dump: 'x'.repeat(5000000) }),
    pageOf(2, { dump: '日'.repeat(200000), language: 'ja' }),
    pageOf(3, { dump: '\u0000\uFFFF\uD800 ok', language: 'th' }),
    pageOf(4, { title: { not: 'text' } })
  ])
  assert.equal(errors.length, 1)
  assert.match(errors[0], /^https:\/\/a\.test\/4: .*title/)
  await elastic.indices.refresh({ index })
  assert.equal((await elastic.count({ index })).count, 3)
})

test('an index made by an earlier version keeps its layout and still takes pages', limit, async (t) => {
  const index = newIndex(t)
  await elastic.indices.create({ index })
  await elastic.index({ index, id: 'old', document: { title: 'Old', link: 'https://a.test/old', dump: 'old text' }, refresh: true })
  const before = Object.values(await elastic.indices.getMapping({ index }))[0].mappings.properties
  const store = await openStore(t, index)
  assert.deepEqual(await saveAll(store, [pageOf(1, { title: 'New', dump: 'neue Häuser', language: 'de', charset: 'utf-8' })]), [])
  const after = Object.values(await elastic.indices.getMapping({ index }))[0].mappings.properties
  for (const field of Object.keys(before)) assert.deepEqual(after[field], before[field])
  assert.equal('content' in after, false)
})

test('moving to a new index with an alias, as described in the README', limit, async (t) => {
  const [old, next, alias] = [newIndex(t), newIndex(t), `gumo-test-alias-${process.pid}`]
  await elastic.indices.create({ index: old, aliases: { [alias]: {} } })
  // Gumo can write through the alias, before and after the move.
  assert.deepEqual(await saveAll(await openStore(t, alias), [pageOf(1)]), [])
  await saveAll(await openStore(t, next), [pageOf(1), pageOf(2)])
  await elastic.indices.updateAliases({ actions: [{ remove: { index: old, alias } }, { add: { index: next, alias } }] })
  assert.deepEqual(await saveAll(await openStore(t, alias), [pageOf(3, { language: 'de', dump: 'Haus' })]), [])
  await elastic.indices.refresh({ index: next })
  assert.equal((await elastic.count({ index: alias })).count, 3)
  assert.equal((await elastic.get({ index: next, id: 'h3' }))._source.content.de, 'Haus')
})

// The smallest PDF that says "Hello Gumo"
function createPdf (text) {
  const stream = `BT /F1 24 Tf 20 100 Td (${text}) Tj ET`
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 200] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'
  ]
  let pdf = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const offset = pdf.length
    pdf += `${i + 1} 0 obj\n${object}\nendobj\n`
    return offset
  })
  const start = pdf.length
  pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.map((offset) => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')}`
  return Buffer.from(`${pdf}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`)
}

test('reads the text of files, also together with a pipeline of the user', limit, async (t) => {
  const id = `gumo-test-pipeline-${process.pid}`
  await elastic.ingest.putPipeline({ id, processors: [{ set: { field: 'mine', value: 'yes' } }] })
  t.after(() => elastic.ingest.deletePipeline({ id }))
  for (const pipeline of ['', id]) {
    const index = newIndex(t)
    const store = await openStore(t, index, { attachments: true, pipeline })
    const errors = await saveAll(store, [pageOf(1, { file: createPdf('Hello Gumo') }), pageOf(2, { file: Buffer.from('%PDF-1.4 broken') }), pageOf(3, { dump: 'page' })])
    assert.deepEqual(errors, [])
    const [good, broken, normal] = await Promise.all([1, 2, 3].map(async (n) => (await elastic.get({ index, id: `h${n}` }))._source))
    assert.equal(good.dump.trim(), 'Hello Gumo')
    for (const source of [good, broken, normal]) {
      assert.equal('data' in source || 'attachment' in source, false)
      assert.equal(source.mine, pipeline ? 'yes' : undefined)
    }
    assert.ok(broken.attachmentError, JSON.stringify(broken))
  }
})

test('semantic search is refused before the crawl when the license does not allow it', limit, async (t) => {
  const index = newIndex(t)
  const error = await openStore(t, index, { semantic: true }).then(() => null, (error) => error)
  t.diagnostic(`Elasticsearch says: ${error?.message}`)
  assert.equal(error?.isFatal, true)
  assert.equal(await elastic.indices.exists({ index }), false)
})

test('deleted pages are removed from both databases', limit, async (t) => {
  const site = await startSite(t, { '/': page('Home', ['/a', '/b', '/c', '/d', '/e']) })
  for (const name of ['a', 'b', 'c', 'd', 'e']) site.routes[`/${name}`] = page(name)
  const index = newIndex(t)
  const crawl = (options) => {
    const gumo = new Gumo()
    gumo.configure({ elastic: { url, index, ...options }, crawler: { url: site.url(), maxRequestsPerSecond: 50, retries: 0 } })
    return gumo.insert()
  }
  assert.deepEqual((await crawl()).errors, [])
  await elastic.indices.refresh({ index })
  delete site.routes['/a']
  const { purge } = await crawl({ purge: 'delete' })
  assert.deepEqual(purge, { checked: 0, gone: [site.url('/a')], removed: { elasticsearch: 1, neo4j: 1 } })
  await elastic.indices.refresh({ index })
  assert.equal((await elastic.count({ index })).count, 5)
})

test('writing in batches: measured against one request per page', limit, async (t) => {
  const pages = Array.from({ length: 3000 }, (_, i) => pageOf(i, { title: `Page ${i}`, dump: `${i} lorem ipsum dolor sit amet `.repeat(100), language: 'en' }))
  const single = newIndex(t)
  await elastic.indices.create({ index: single })
  let start = performance.now()
  // As before: five pages at a time, like the default of five requests at once
  const queue = [...pages]
  await Promise.all(Array.from({ length: 5 }, async () => {
    for (let document = queue.pop(); document; document = queue.pop()) await elastic.index({ index: single, id: document.hash, document })
  }))
  const before = performance.now() - start
  const store = await openStore(t, newIndex(t))
  start = performance.now()
  assert.deepEqual(await saveAll(store, pages), [])
  const after = performance.now() - start
  t.diagnostic(`3000 pages: ${Math.round(before)} ms with one request per page, ${Math.round(after)} ms in batches`)
  assert.ok(after < before)
})
