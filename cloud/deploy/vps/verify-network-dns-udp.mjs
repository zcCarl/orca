import dgram from 'node:dgram'
import dns from 'node:dns'
import promises from 'node:dns/promises'
import { syncBuiltinESMExports } from 'node:module'

function peer(socket, args, method) {
  if (method !== 'send') {
    return args[1]
  }
  try {
    return socket.remoteAddress().address
  } catch (error) {
    if (error.code !== 'ERR_SOCKET_DGRAM_NOT_CONNECTED' && error.code !== 'EBADF') {
      throw error
    }
  }
  return typeof args[2] === 'number' ? args[4] : args[2]
}

export function guardResolversAndDatagrams(observe) {
  const originals = []
  function intercept(owner, name, before) {
    const fn = owner[name]
    if (typeof fn !== 'function') {
      return
    }
    originals.push(() => {
      owner[name] = fn
    })
    owner[name] = new Proxy(fn, {
      apply(target, self, args) {
        before(self, args)
        return Reflect.apply(target, self, args)
      }
    })
  }
  for (const api of [dns, promises]) {
    for (const owner of [api, api.Resolver.prototype]) {
      for (const name of Object.getOwnPropertyNames(owner)) {
        if (/^(?:lookup(?:Service)?|resolve\w*|reverse)$/.test(name)) {
          // Only numeric lookup is local; reverse and explicit resolution can send even for IPs.
          intercept(owner, name, (_, args) => observe('dns', args[0], name === 'lookup'))
        }
      }
    }
    intercept(api, 'setServers', () => observe('dns', undefined, false))
  }
  for (const method of ['connect', 'connectSync', 'send']) {
    intercept(dgram.Socket.prototype, method, (socket, args) =>
      observe('udp', peer(socket, args, method), true)
    )
  }
  syncBuiltinESMExports()
  return () => {
    for (const restore of originals) {
      restore()
    }
    syncBuiltinESMExports()
  }
}
