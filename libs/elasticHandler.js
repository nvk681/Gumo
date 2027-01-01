const { Client } = require('@elastic/elasticsearch')

function alreadyExists (error) {
  return error.meta?.body?.error?.type === 'resource_already_exists_exception'
}

// An API key wins over a user name and password. Returns undefined for a server without security.
function readAuth ({ apiKey, user, password }) {
  if (apiKey) return { apiKey }
  if (user) return { username: user, password }
}

module.exports = function createElasticStore (config) {
  const auth = readAuth(config.elasticAuth)
  const client = new Client({ node: config.elastic, ...(auth && { auth }) })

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
    prepare: async () => {
      try {
        await client.indices.create({ index: config.index })
      } catch (error) {
        if (!alreadyExists(error)) throw error
      }
    },
    save: ({ parentHash: _parentHash, ...document }) =>
      client.index({ index: config.index, id: document.hash, document }),
    close: () => client.close()
  }
}
