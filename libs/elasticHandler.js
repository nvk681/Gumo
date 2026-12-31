const { Client } = require('@elastic/elasticsearch')

function alreadyExists (error) {
  return error.meta?.body?.error?.type === 'resource_already_exists_exception'
}

module.exports = function createElasticStore (config) {
  const client = new Client({ node: config.elastic })

  return {
    name: 'elasticsearch',
    connect: async () => {
      try {
        await client.ping()
      } catch (error) {
        // 403 means the server answered but this user may not ping. Writing can still be allowed.
        if (error.meta?.statusCode !== 403) throw error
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
