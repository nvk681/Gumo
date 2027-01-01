const { createHash } = require('node:crypto')
const { Client } = require('@elastic/elasticsearch')
const { createLayout, createAttachmentPipeline } = require('./elasticSchema.js')
const { readLanguage } = require('./language.js')

const BATCH_BYTES = 5 * 1000 * 1000
const BATCH_PAGES = 500
const BATCH_WAIT = 1000 // milliseconds until a batch that is not full is sent
const MAX_BATCHES = 2 // sent at the same time
const LANGUAGE_MODEL = 'lang_ident_model_1'
const LANGUAGE_SAMPLE = 2000 // characters
const MIN_LANGUAGE_BYTES = 24 // not characters, because 8 Chinese characters say as much as a long English line
const MIN_PROBABILITY = 0.5

const errorType = (error) => error.meta?.body?.error?.type
// The message of the client sometimes names only the type.
const reasonOf = (error) => error.meta?.body?.error?.reason ?? error.message

function alreadyExists (error) {
  return errorType(error) === 'resource_already_exists_exception' ||
    (errorType(error) === 'invalid_index_name_exception' && /exists as alias/.test(reasonOf(error)))
}

// An API key wins over a user name and password. Returns undefined for a server without security.
function readAuth ({ apiKey, user, password }) {
  if (apiKey) return { apiKey }
  if (user) return { username: user, password }
}

// isFatal: nothing can be stored as asked, so this store is left out of the crawl.
function setupError (message, reason) {
  return Object.assign(new Error(message), { isFatal: true, reason })
}

function rejection ({ status, error }) {
  const reasons = [error?.reason, error?.caused_by?.reason].filter(Boolean)
  return new Error(reasons.length > 0 ? reasons.join(': ') : `Rejected by Elasticsearch (HTTP ${status})`)
}

module.exports = function createElasticStore (config, { retryWait = 5000 } = {}) {
  const auth = readAuth(config.elasticAuth)
  const client = new Client({ node: config.elastic, ...(auth && { auth }) })
  const { pipeline, semantic, attachments } = config.elasticOptions
  const index = config.index

  let languageFields = new Set() // languages that have their own field in this index
  let hasLayout = false
  let knownFields = null // only these fields may be sent, null means all
  let canDetectLanguage = true
  let attachmentPipeline = null

  // ---- Setup ----

  async function indexExists () {
    try {
      return await client.indices.exists({ index })
    } catch {
      return false // not allowed to ask. Creating it then tells whether it exists
    }
  }

  // Uses the ICU plugin when it is installed. Trying is the only way to know without extra rights.
  async function createIndex () {
    try {
      await client.indices.create({ index, ...createLayout({ withIcu: true, semantic }) })
    } catch (error) {
      if (!/icu/i.test(JSON.stringify(error.meta?.body?.error ?? ''))) throw error
      await client.indices.create({ index, ...createLayout({ withIcu: false, semantic }) })
    }
  }

  // Returns false when the index existed already.
  async function ensureIndex () {
    if (await indexExists()) return false
    try {
      await createIndex()
      return true
    } catch (error) {
      if (alreadyExists(error)) return false
      throw error
    }
  }

  // An alias can stand for several indexes, so a feature counts only when all of them have it.
  async function readMappings () {
    try {
      return Object.values(await client.indices.getMapping({ index })).map(({ mappings }) => mappings)
    } catch {
      return [] // not allowed to read it
    }
  }

  async function checkSemantic (mappings, isNew) {
    const field = mappings[0]?.properties?.semantic
    if (field?.type !== 'semantic_text') {
      throw setupError(`elastic.semantic needs a new index, because "${index}" has no semantic field and Gumo does not change it. Set another elastic.index`)
    }
    try {
      await client.inference.inference({ inference_id: field.inference_id, input: 'test' }, { requestTimeout: 120000, maxRetries: 0 })
    } catch (error) {
      // Without this, the next crawl would find an index that accepts no pages.
      if (isNew) await client.indices.delete({ index }).catch(() => {})
      throw setupError(`elastic.semantic does not work on this server: ${reasonOf(error)}`, error)
    }
  }

  async function checkPipeline () {
    try {
      await client.ingest.getPipeline({ id: pipeline })
    } catch (error) {
      if (error.meta?.statusCode === 404) throw setupError(`elastic.pipeline "${pipeline}" does not exist`)
    }
  }

  async function createPipeline () {
    // Each user pipeline needs its own, because the one of Gumo calls it.
    const id = pipeline ? `gumo-attachments-${createHash('md5').update(pipeline).digest('hex').slice(0, 8)}` : 'gumo-attachments'
    try {
      await client.ingest.putPipeline({ id, ...createAttachmentPipeline(pipeline) })
      attachmentPipeline = id
    } catch (error) {
      // The pages themselves can still be stored.
      throw Object.assign(new Error(`elastic.attachments is off, because its pipeline cannot be created: ${reasonOf(error)}`), { reason: error })
    }
  }

  async function prepare () {
    if (pipeline) await checkPipeline()
    const isNew = await ensureIndex()
    const mappings = await readMappings()
    const fieldsOf = ({ _meta, properties }) => _meta?.gumo ? Object.keys(properties?.content?.properties ?? {}) : []
    const [first = [], ...others] = mappings.map(fieldsOf)
    hasLayout = mappings.length > 0 && mappings.every(({ _meta }) => _meta?.gumo)
    languageFields = new Set(first.filter((language) => others.every((fields) => fields.includes(language))))
    // An index that refuses unknown fields gets only the ones it knows.
    const strict = mappings.find(({ dynamic }) => dynamic === 'strict')
    knownFields = strict ? new Set(Object.keys(strict.properties ?? {})) : null
    if (semantic) await checkSemantic(mappings, isNew)
    if (attachments) await createPipeline()
  }

  // ---- Writing ----

  let batch = []
  let batchBytes = 0
  let timer = null
  const waiting = [] // full batches
  let sending = 0

  // Fills in the language of pages that do not declare it. Works without the model, then it stays unknown.
  async function detectLanguages (entries) {
    const unknown = entries.filter(({ document }) => !document.language && Buffer.byteLength(document.dump) >= MIN_LANGUAGE_BYTES)
    if (!canDetectLanguage || unknown.length === 0) return
    try {
      const { inference_results: results } = await client.ml.inferTrainedModel({
        model_id: LANGUAGE_MODEL,
        docs: unknown.map(({ document }) => ({ text: document.dump.slice(0, LANGUAGE_SAMPLE) })),
        timeout: '30s'
      })
      results.forEach(({ predicted_value: code, prediction_probability: probability }, i) => {
        // Codes such as ja-Latn mean Japanese in Latin letters, which the Japanese analyzer cannot read.
        if (probability < MIN_PROBABILITY || /-Latn$/.test(code)) return
        unknown[i].document.language = readLanguage(code)
      })
    } catch {
      canDetectLanguage = false
    }
  }

  // What is sent for one page
  function toSource (document) {
    const { file, ...source } = document
    if (source.language === undefined) delete source.language
    // The general field keeps every text. Only texts in a language with its own analyzer are stored a second time.
    if (source.dump && languageFields.has(source.language)) {
      source.content = { [source.language]: source.dump }
    }
    // An older index would guess a type for these from the first page, and refuse later pages that differ.
    if (!hasLayout) for (const key of ['openGraph', 'headings', 'jsonLd']) delete source[key]
    if (knownFields) for (const key of Object.keys(source)) if (!knownFields.has(key)) delete source[key]
    if (file && attachmentPipeline) source.data = file.toString('base64')
    return source
  }

  /*
   * One run of the bulk helper for each batch. When a whole request fails, the helper forgets the documents
   * that it did not send, so this keeps its own list and reports every page.
   */
  async function send (entries) {
    const open = new Map(entries.map((entry) => [entry.document.hash, entry])) // pages without an answer yet
    const settle = (id, how, error) => {
      open.get(id)?.[how](error)
      open.delete(id)
    }
    try {
      await detectLanguages(entries)
      await client.helpers.bulk({
        datasource: entries,
        onDocument: ({ document }) => {
          const usesFile = document.file && attachmentPipeline
          return [
            { index: { _index: index, _id: document.hash, ...(usesFile && { pipeline: attachmentPipeline }) } },
            toSource(document)
          ]
        },
        onSuccess: ({ result }) => settle(result.index._id, 'resolve'),
        onDrop: (dropped) => settle(dropped.operation.index._id, 'reject', rejection(dropped)),
        flushBytes: BATCH_BYTES,
        concurrency: 1,
        wait: retryWait,
        ...(pipeline && { pipeline })
      })
    } catch (error) {
      for (const id of open.keys()) settle(id, 'reject', error)
    }
    // Never expected, but a page without an answer would keep insert() waiting for ever.
    for (const id of open.keys()) settle(id, 'reject', new Error('Elasticsearch did not answer for this page'))
  }

  function sendNext () {
    while (sending < MAX_BATCHES && waiting.length > 0) {
      sending++
      send(waiting.shift()).finally(() => {
        sending--
        sendNext()
      })
    }
  }

  function flush () {
    clearTimeout(timer)
    timer = null
    if (batch.length === 0) return
    waiting.push(batch)
    batch = []
    batchBytes = 0
    sendNext()
  }

  // Resolves when Elasticsearch has accepted the page, and rejects when it has not.
  function save ({ parentHash: _parentHash, ...document }) {
    return new Promise((resolve, reject) => {
      if (batch.some((entry) => entry.document.hash === document.hash)) flush()
      batch.push({ document, resolve, reject })
      batchBytes += document.dump.length + (document.file?.length ?? 0)
      if (batch.length >= BATCH_PAGES || batchBytes >= BATCH_BYTES) flush()
      else timer ??= setTimeout(flush, BATCH_WAIT)
    })
  }

  // ---- Pages from earlier crawls ----

  // What is needed to ask a site whether a page changed. null when the page has to be read in full.
  async function getCached (hash) {
    try {
      const { _source: { etag, lastModified, links } } = await client.get({ index, id: hash, _source_includes: ['etag', 'lastModified', 'links'] })
      return links && (etag || lastModified) ? { etag, lastModified, links: [links].flat() } : null
    } catch {
      return null
    }
  }

  // Adds other addresses to stored pages: [{ hash, aliases }]
  async function setAliases (pages) {
    const errors = []
    await client.helpers.bulk({
      datasource: pages,
      onDocument: ({ hash, aliases }) => [{ update: { _index: index, _id: hash } }, { doc: { aliases } }],
      onDrop: (dropped) => errors.push(rejection(dropped)),
      wait: retryWait
    })
    if (errors.length > 0) throw errors[0]
  }

  // All stored pages of the given origins, such as https://example.com, as { index, id, link }
  async function * storedPages (origins) {
    const scroll = client.helpers.scrollSearch({
      index,
      size: 1000,
      _source: ['link'],
      query: { bool: { should: origins.map((origin) => ({ prefix: { 'link.keyword': `${origin}/` } })), minimum_should_match: 1 } }
    })
    for await (const { body } of scroll) {
      for (const { _index, _id: id, _source: { link } } of body.hits.hits) yield { index: _index, id, link }
    }
  }

  // Returns how many were removed.
  async function remove (pages) {
    let failed = 0
    await client.helpers.bulk({
      datasource: pages,
      onDocument: (page) => ({ delete: { _index: page.index, _id: page.id } }),
      onDrop: ({ status }) => { if (status !== 404) failed++ },
      wait: retryWait
    })
    return pages.length - failed
  }

  return {
    name: 'elasticsearch',
    connect: async () => {
      try {
        await client.ping()
      } catch (error) {
        // 403 means the server answered but this user may not ping. Writing can still be allowed.
        if (error.meta?.statusCode === 403) return
        if (error.meta?.statusCode === 401) {
          error.message = `login ${auth ? 'failed' : 'required'} (HTTP 401). Check elastic.apiKey, or elastic.user and elastic.password`
        }
        throw error
      }
    },
    prepare,
    save,
    flush,
    getCached,
    setAliases,
    storedPages,
    remove,
    close: () => client.close()
  }
}
