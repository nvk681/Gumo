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
  const store = { docs: new Map(), requests: [], indices: new Set(), clients: [], failOn: () => null, createError: null, connectError: null, delay: 0, closed: 0 }

  class Client {
    constructor (options) {
      store.clients.push(options)
      this.indices = {
        create: async ({ index }) => {
          if (store.createError) throw store.createError
          if (index !== index.toLowerCase()) throw new Error('invalid_index_name_exception')
          if (store.indices.has(index)) {
            const error = new Error('resource_already_exists_exception')
            error.meta = { statusCode: 400, body: { error: { type: 'resource_already_exists_exception' } } }
            throw error
          }
          store.indices.add(index)
          return { acknowledged: true }
        }
      }
    }

    async ping () { if (store.connectError) throw store.connectError }

    async index (request) {
      const { index, id, document } = request
      store.requests.push(request)
      await sleep(store.delay)
      const error = store.failOn(document)
      if (error) throw error
      store.docs.set(id, { index, ...document })
      return { result: 'created' }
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
      runCypher(cypher, params)
      return { records: [] }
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
