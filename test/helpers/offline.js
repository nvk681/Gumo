// Loaded before every test file by "npm test". Makes a test fail instead of contacting the internet.
const dns = require('node:dns')
const net = require('node:net')

const refuse = (host) => Object.assign(new Error(`Tests must not contact ${host}`), { code: 'TEST_OFFLINE' })
const isLocal = (host) => host === undefined || /^(localhost\.?|127\..+|::1|0\.0\.0\.0)$/i.test(host)

const lookup = dns.lookup
dns.lookup = (host, options, callback = options) =>
  isLocal(host) ? lookup(host, options, callback) : process.nextTick(callback, refuse(host))

const { connect } = net.Socket.prototype
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0]
  const host = options?.host ?? (typeof args[1] === 'string' ? args[1] : undefined)
  // A name is fine here: it still has to pass a lookup, which a test may have replaced.
  if (net.isIP(host) && !isLocal(host)) return this.destroy(refuse(host))
  return connect.apply(this, args)
}
