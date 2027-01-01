// A stand-in Elasticsearch server, so tests can use the real client and its bulk helper.
const http = require('node:http')

/*
 * on maps "METHOD /path" to (body, request) => { status, body }. _bulk is answered here:
 * failItem(source, action) may return { status, error } for a document.
 */
async function startElasticServer (t, { on = {}, failItem = () => null, beforeBulk = async () => {} } = {}) {
  const state = { docs: new Map(), bulks: [], calls: [], on, failItem, beforeBulk }
  const server = http.createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const body = Buffer.concat(chunks).toString()
    const path = req.url.split('?')[0]
    const answer = (status, content) => {
      res.writeHead(status, { 'x-elastic-product': 'Elasticsearch', 'content-type': 'application/json' })
      res.end(req.method === 'HEAD' ? undefined : JSON.stringify(content))
    }
    if (path.endsWith('/_bulk')) {
      const lines = body.trim().split('\n').map((line) => JSON.parse(line))
      const items = []
      state.bulks.push({ bytes: body.length, query: req.url.split('?')[1] })
      if (await state.beforeBulk(req, state.bulks.length) === 'drop') return
      for (let i = 0; i < lines.length; i++) {
        const [[operation, action]] = Object.entries(lines[i])
        const source = operation === 'delete' ? null : lines[++i]
        const failure = state.failItem(source, action)
        if (!failure) operation === 'delete' ? state.docs.delete(action._id) : state.docs.set(action._id, { ...source, _action: action })
        items.push({ [operation]: { _index: action._index, _id: action._id, status: 200, ...failure } })
      }
      return answer(200, { errors: items.some((item) => Object.values(item)[0].status >= 400), items })
    }
    const call = `${req.method} ${path}`
    state.calls.push([call, body && JSON.parse(body)])
    const { status = 200, body: content = {} } = state.on[call]?.(body && JSON.parse(body), req) ??
      (call === 'GET /gumo/_mapping' ? { body: { gumo: { mappings: state.mappings ?? {} } } } : {})
    answer(status, content)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => {
    server.closeAllConnections()
    return new Promise((resolve) => server.close(resolve))
  })
  return Object.assign(state, { url: `http://127.0.0.1:${server.address().port}` })
}

module.exports = { startElasticServer }
