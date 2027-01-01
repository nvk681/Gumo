/*
 * In-memory stand-ins for the Elasticsearch and Neo4j clients.
 *
 * The Neo4j fake understands only the small part of Cypher that Gumo uses and
 * throws on anything else. It follows two real rules that matter here:
 *   - MERGE matches on every property inside its braces, otherwise it creates
 *   - a second node with the same link breaks the uniqueness constraint
 */
const { setTimeout: sleep } = require('node:timers/promises')

function createFakeElastic () {
  const store = { docs: new Map(), requests: [], indices: new Map(), languages: null, clients: [], failOn: () => null, createError: null, connectError: null, delay: 0, closed: 0 }

  class Client {
    constructor (options) {
      store.clients.push(options)
      this.indices = {
        exists: async ({ index }) => store.indices.has(index),
        getMapping: async ({ index }) => ({ [index]: { mappings: store.indices.get(index) } }),
        create: async ({ index, mappings = {} }) => {
          if (store.createError) throw store.createError
          if (index !== index.toLowerCase()) throw new Error('invalid_index_name_exception')
          if (store.indices.has(index)) {
            const error = new Error('resource_already_exists_exception')
            error.meta = { statusCode: 400, body: { error: { type: 'resource_already_exists_exception' } } }
            throw error
          }
          store.indices.set(index, mappings)
          return { acknowledged: true }
        }
      }
    }

    async ping () { if (store.connectError) throw store.connectError }

    ingest = { putPipeline: async () => ({ acknowledged: true }), getPipeline: async () => ({}) }

    ml = {
      inferTrainedModel: async ({ docs }) => {
        if (!store.languages) throw new Error('no such model')
        return { inference_results: docs.map(({ text }) => store.languages(text)) }
      }
    }

    helpers = {
      bulk: async ({ datasource, onDocument, onSuccess, onDrop, pipeline }) => {
        await sleep(store.delay)
        for (const entry of datasource) {
          const result = onDocument(entry)
          const [operation, document] = Array.isArray(result) ? result : [result]
          store.requests.push({ operation, document, pipeline })
          if (operation.update) {
            const stored = store.docs.get(operation.update._id)
            if (stored) Object.assign(stored, document.doc)
            else onDrop({ status: 404, error: { reason: 'document missing' }, operation, document })
            continue
          }
          if (operation.delete) {
            store.docs.delete(operation.delete._id)
            continue
          }
          const { _index: index, _id } = operation.index
          const error = store.failOn(document)
          if (error) onDrop({ status: 400, error: { reason: error.message }, operation, document })
          else {
            store.docs.set(_id, { index, ...structuredClone(document) })
            onSuccess({ result: { index: { _id } }, document })
          }
        }
      },
      scrollSearch: async function * ({ query }) {
        const origins = query.bool.should.map(({ prefix }) => prefix['link.keyword'])
        const hits = [...store.docs].filter(([, doc]) => origins.some((origin) => doc.link.startsWith(origin)))
        yield { body: { hits: { hits: hits.map(([_id, _source]) => ({ _index: _source.index, _id, _source })) } } }
      }
    }

    async get ({ id }) {
      if (!store.docs.has(id)) throw new Error('not found')
      return { _source: store.docs.get(id) }
    }

    async close () { store.closed++ }
  }

  return { store, module: { Client } }
}

function createFakeNeo4j () {
  const store = { nodes: [], queries: [], edges: [], drivers: [], closed: 0, openSessions: 0, delay: () => 0, failOn: () => null, connectError: null }

  function addNode (props) {
    if (store.nodes.some((node) => node.link === props.link)) {
      throw new Error('ConstraintValidationFailed: link already exists')
    }
    store.nodes.push(props)
    return props
  }

  // "pid: $hash, link: $link" -> { pid: params.hash, link: params.link }
  function readProps (text, params) {
    return Object.fromEntries(text.split(',').map((pair) => {
      const [key, param] = pair.split(':').map((part) => part.trim())
      return [key, params[param.slice(1)]]
    }))
  }

  function runCypher (cypher, params) {
    const query = cypher.replace(/\s+/g, ' ').trim()
    if (query.startsWith('CREATE CONSTRAINT')) return
    if (query.startsWith('UNWIND $pages AS page')) {
      for (const { link, aliases } of params.pages) Object.assign(store.nodes.find((node) => node.link === link) ?? {}, { aliases })
      return
    }
    if (query === 'MATCH (p:Page) WHERE p.link IN $links DETACH DELETE p') {
      const before = store.nodes.length
      store.nodes = store.nodes.filter((node) => !params.links.includes(node.link))
      store.edges = store.edges.filter((edge) => ![edge.from, edge.to].some((link) => params.links.includes(link)))
      return before - store.nodes.length
    }
    const vars = {}
    const clauses = query.split(/ (?=(?:MATCH|MERGE|CREATE|SET|WHERE) )/)
    let matched = true
    for (const clause of clauses) {
      if (!matched) return
      let m
      if (/^MATCH \(a:Page\), \(b:Page\)$/.test(clause)) continue
      if ((m = /^WHERE b\.link = \$(\w+) AND a\.link = \$(\w+)$/.exec(clause))) {
        vars.b = store.nodes.find((node) => node.link === params[m[1]])
        vars.a = store.nodes.find((node) => node.link === params[m[2]])
        matched = Boolean(vars.a && vars.b)
      } else if ((m = /^MERGE \((\w*):Page ?\{(.+)\}\)$/.exec(clause))) {
        const props = readProps(m[2], params)
        const found = store.nodes.find((node) => Object.keys(props).every((key) => node[key] === props[key]))
        vars[m[1]] = found || addNode(props)
      } else if ((m = /^SET (.+)$/.exec(clause))) {
        for (const part of m[1].split(',')) {
          const [, name, key, param] = /^\s*(\w+)\.(\w+) = \$(\w+)\s*$/.exec(part)
          vars[name][key] = params[param]
        }
      } else if ((m = /^(CREATE|MERGE) (\(\w+\)-\[.+)$/.exec(clause))) {
        for (const [, from, type, to] of m[2].matchAll(/\((\w+)\)-\[\w*:(\w+)\]->\((\w+)\)/g)) {
          const edge = { from: vars[from].link, type, to: vars[to].link }
          const exists = store.edges.some((e) => e.from === edge.from && e.type === type && e.to === edge.to)
          if (m[1] === 'CREATE' || !exists) store.edges.push(edge)
        }
      } else {
        throw new Error(`Fake Neo4j does not understand: ${clause}`)
      }
    }
  }

  const tx = {
    run: async (cypher, params = {}) => {
      store.queries.push(cypher)
      await sleep(store.delay(cypher, params))
      const error = store.failOn(cypher, params)
      if (error) throw error
      const nodesDeleted = runCypher(cypher, params) ?? 0
      return { records: [], summary: { counters: { updates: () => ({ nodesDeleted }) } } }
    }
  }

  const neo4j = {
    auth: { basic: (user, password) => ({ user, password }) },
    driver: (url, auth) => {
      store.drivers.push({ url, auth })
      return {
        session: () => {
          store.openSessions++
          return {
            writeTransaction: (work) => work(tx),
            executeWrite: (work) => work(tx),
            close: async () => { store.openSessions-- }
          }
        },
        verifyConnectivity: async () => { if (store.connectError) throw store.connectError },
        close: async () => { store.closed++ }
      }
    }
  }

  return { store, module: neo4j }
}

module.exports = { createFakeElastic, createFakeNeo4j }
