// Used with "node -r" to run the real CLI against fake stores in a child process.
const { createFakeElastic, createFakeNeo4j } = require('./fakes.js')

for (const [name, fake] of [['@elastic/elasticsearch', createFakeElastic()], ['neo4j-driver', createFakeNeo4j()]]) {
  const id = require.resolve(name)
  require.cache[id] = { id, filename: id, loaded: true, exports: fake.module }
}
