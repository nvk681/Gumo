/*
 * Keeps a crawled site from sending Gumo to addresses inside the user's own network (SSRF).
 * The check runs on the addresses a connection is really made to, so neither a redirect, an
 * unusual spelling of an address nor a DNS answer that changes later gets around it.
 */
const dns = require('node:dns')
const net = require('node:net')
const undici = require('undici')

// https://www.iana.org/assignments/iana-ipv4-special-registry and multicast
const INTERNAL_IPV4 = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
  ['168.63.129.16', 32] // looks public, but is the internal platform address of Azure
]
// IPv4 addresses written as IPv6: IPv4-mapped and NAT64
const IPV4_IN_IPV6 = ['::ffff:', '64:ff9b::']
// Only 2000::/3 is public. https://www.iana.org/assignments/iana-ipv6-special-registry lists the exceptions in it.
const PUBLIC_IPV6 = [['2000::', 3], ...IPV4_IN_IPV6.map((prefix) => [`${prefix}0.0.0.0`, 96])]
const INTERNAL_IPV6 = [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]

const internal = new net.BlockList()
const publicIpv6 = new net.BlockList()
for (const [address, prefix] of INTERNAL_IPV4) {
  internal.addSubnet(address, prefix, 'ipv4')
  for (const start of IPV4_IN_IPV6) internal.addSubnet(start + address, 96 + prefix, 'ipv6')
}
for (const [address, prefix] of INTERNAL_IPV6) internal.addSubnet(address, prefix, 'ipv6')
for (const [address, prefix] of PUBLIC_IPV6) publicIpv6.addSubnet(address, prefix, 'ipv6')

// Anything that is not clearly a public address counts as internal.
function isInternalAddress (address) {
  const family = net.isIP(address)
  if (family === 4) return internal.check(address, 'ipv4')
  if (family === 6) return !publicIpv6.check(address, 'ipv6') || internal.check(address, 'ipv6')
  return true
}

function lookupAll (hostname) {
  return new Promise((resolve, reject) => {
    dns.lookup(hostname, { all: true }, (error, addresses) => error ? reject(error) : resolve(addresses))
  })
}

// Node.js sends its own fetch() through a proxy only when asked to.
function usesProxy (env) {
  const isOn = env.NODE_USE_ENV_PROXY === '1' ||
    [...process.execArgv, env.NODE_OPTIONS ?? ''].some((option) => option.includes('--use-env-proxy'))
  return isOn && ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy'].some((name) => env[name])
}

/*
 * Returns { fetch, close, addressesFor }. fetch rejects with the code PRIVATE_NETWORK when an address is refused.
 *   privateNetworks  'allow'       no checks
 *                    'block'       no internal address at all
 *                    'start-host'  internal addresses only for the host and port of startUrl
 */
function createSender ({ privateNetworks, startUrl, env = process.env }) {
  if (privateNetworks === 'allow') {
    return { fetch: (url, options) => globalThis.fetch(url, options), close: () => {} }
  }

  const start = new URL(startUrl)
  const portOf = ({ port, protocol }) => Number(port) || (protocol === 'https:' ? 443 : 80)
  const startPort = portOf(start)
  // With or without www is one site for Gumo, and so are http and https on their usual ports.
  const startHosts = [start.hostname, `www.${start.hostname}`, start.hostname.replace(/^www\./, '')]
  const startPorts = [80, 443].includes(startPort) ? [80, 443] : [startPort]
  let startIsInternal = null // decided by the first DNS answer for the start host

  function refuse (hostname, addresses) {
    const which = hostname === addresses[0]?.address ? '' : ` (${addresses[0]?.address})`
    return Object.assign(
      new Error(`${hostname} is an internal address${which}. security.privateNetworks does not allow it`),
      { code: 'PRIVATE_NETWORK' }
    )
  }

  // The addresses of a host that may be connected to. Throws when there are none.
  async function addressesFor (hostname, port) {
    const host = hostname.replace(/^\[|\]$/g, '')
    const family = net.isIP(host)
    const addresses = family ? [{ address: host, family }] : await lookupAll(host)
    const open = addresses.filter(({ address }) => !isInternalAddress(address))
    if (privateNetworks === 'start-host' && startHosts.includes(hostname) && startPorts.includes(Number(port))) {
      // A public site must not turn into an internal one when its DNS answer changes during the crawl.
      // Its www name follows the same decision, because the site also controls where that points.
      if (hostname === start.hostname) startIsInternal ??= open.length === 0
      if (startIsInternal) return addresses
    }
    if (open.length === 0) throw refuse(host, addresses)
    return open
  }

  if (usesProxy(env)) {
    // The proxy makes the connection, so this is the best that can be checked from here.
    return {
      addressesFor,
      close: () => {},
      fetch: async (url, options) => {
        const target = new URL(url)
        await addressesFor(target.hostname, portOf(target)).catch((error) => {
          // Often only the proxy can look up names.
          if (error.code === 'PRIVATE_NETWORK') throw error
        })
        return globalThis.fetch(url, options)
      }
    }
  }

  // Looks the host up once, then gives the connection exactly the addresses that passed the check.
  function connect (options, callback) {
    addressesFor(options.hostname, options.port || portOf(options)).then((addresses) => {
      const connectTo = undici.buildConnector({
        allowH2: false,
        lookup: (_hostname, { all }, done) =>
          all ? done(null, addresses) : done(null, addresses[0].address, addresses[0].family)
      })
      connectTo(options, callback)
    }, (error) => callback(error, null))
  }

  const dispatcher = new undici.Agent({ connect })
  return {
    addressesFor,
    close: () => dispatcher.destroy(),
    // undici's own fetch, because the one in Node.js 24 cannot use a dispatcher of undici 8.
    fetch: async (url, options) => {
      try {
        return await undici.fetch(url, { ...options, dispatcher })
      } catch (error) {
        throw error.cause?.code === 'PRIVATE_NETWORK' ? error.cause : error
      }
    }
  }
}

module.exports = { createSender, isInternalAddress }
