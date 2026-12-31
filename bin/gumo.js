#!/usr/bin/env node
const { main } = require('../libs/cli.js')

main(process.argv.slice(2)).then((exitCode) => { process.exitCode = exitCode })
