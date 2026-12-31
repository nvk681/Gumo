// Example used by "npm run dev". Usage: npm run dev -- https://example.com
const Gumo = require('./gumo.js')

const gumo = new Gumo()
gumo.configure({
  neo4j: { url: 'neo4j://localhost', user: 'neo4j', password: 'gumo123' },
  elastic: { url: 'http://localhost:9200', index: 'gumo' },
  crawler: { url: process.argv[2] || 'https://example.com', depth: 2 }
})
gumo.insert().then((summary) => console.log(summary))
