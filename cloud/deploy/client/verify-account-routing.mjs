import { appendFileSync, readFileSync } from 'node:fs'
import { connect } from 'node:tls'
import tls from 'node:tls'
import { syncBuiltinESMExports } from 'node:module'
import { Agent, setGlobalDispatcher } from 'undici'
import { networkObservations } from '../vps/verify-network-guard.mjs'

const { PRIVATE_TEST_NETWORK: log, PRIVATE_TEST_CA: cert, PRIVATE_TEST_PORT: port } = process.env
if (!log || !cert || !port || !/^\d+$/.test(port)) {
  throw new Error('Missing synthetic host routing')
}
const count = (event) => appendFileSync(log, `${event}\n`, { mode: 0o600 })
networkObservations.subscribe(count)
const ca = readFileSync(cert)
const relayPort = Number(process.env.PRIVATE_TEST_RELAY_PORT)
const relayHost = 'relay.build.test'
const dial = connect
if (relayPort) {
  tls.connect = function (options, ...rest) {
    if (options?.host === relayHost && Number(options.port) === 443) {
      count('private-relay')
      return dial(
        { ...options, host: '127.0.0.1', port: relayPort, servername: relayHost, ca },
        ...rest
      )
    }
    return dial(options, ...rest)
  }
  syncBuiltinESMExports()
}
setGlobalDispatcher(
  new Agent({
    connect(options, next) {
      if (
        options.protocol !== 'https:' ||
        (options.hostname !== 'auth.build.test' &&
          !(relayPort && options.hostname === relayHost)) ||
        (options.port && String(options.port) !== '443')
      ) {
        count(
          options.hostname === 'distribution.build.test'
            ? 'distribution-offline'
            : 'unexpected-origin'
        )
        next(new Error('Synthetic private origin unavailable'), null)
        return
      }
      const relay = options.hostname === relayHost
      count(relay ? 'private-relay' : 'private-api')
      const socket = dial({
        host: '127.0.0.1',
        port: relay ? relayPort : Number(port),
        servername: options.hostname,
        ca
      })
      const fail = (error) => next(error, null)
      socket.once('error', fail)
      socket.once('secureConnect', () => {
        socket.off('error', fail)
        next(null, socket)
      })
    }
  })
)
