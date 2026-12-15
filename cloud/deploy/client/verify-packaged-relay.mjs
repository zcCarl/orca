import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { connect } from 'node:net'
import { join } from 'node:path'
import { createServer as tlsServer } from 'node:tls'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import { WebSocket } from 'ws'
import { grantListener } from '../../apps/private-api/dist/grants.js'
import { startRelayProcess } from '../vps/verify-relay-process.mjs'

const loop = '127.0.0.1'
async function listen(server, cleanups) {
  const clients = new Set()
  server.on('connection', (socket) => {
    clients.add(socket)
    socket.once('close', () => clients.delete(socket))
  })
  server.listen(0, loop)
  await once(server, 'listening')
  cleanups.push(async () => {
    const closed = once(server, 'close')
    server.close()
    for (const socket of clients) socket.destroy()
    await closed
  })
  return server.address().port
}

export async function serveRelay({ dir, apiDir, service, pg, instance, key, ca, cleanups }) {
  const grants = await listen(grantListener(apiDir, service.db), cleanups)
  const jwks = await listen(
    createServer((req, res) => {
      if (req.url !== '/.well-known/jwks.json') return res.writeHead(404).end()
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify(service.keys.jwks))
    }),
    cleanups
  )
  const relay = instance.origins.relay
  const env = {
    ORCA_RELAY_ROLE: 'combined',
    DATABASE_URL: pg?.relay,
    ORCA_RELAY_DEPLOYMENT: 'vps',
    ORCA_RELAY_DATA_DIR: join(dir, 'relay'),
    ORCA_RELAY_VPS_TLS_DIR: join(dir, 'relay'),
    ORCA_RELAY_GRANTS_URL: `https://${loop}:${grants}/grants`,
    ORCA_RELAY_PUBLIC_URL: relay,
    ORCA_RELAY_CELL_URL: relay,
    ORCA_RELAY_AUTH_ISSUER: service.issuer,
    ORCA_RELAY_JWKS_URL: `http://${loop}:${jwks}/.well-known/jwks.json`,
    ORCA_RELAY_ASSIGNMENT_SIGNING_KEY: randomBytes(32).toString('base64url')
  }
  let current = await startRelayProcess(env, cleanups)
  const gateway = tlsServer({ key: readFileSync(key), cert: readFileSync(ca) }, (client) => {
    if (!current || client.servername !== new URL(relay).hostname) return client.destroy()
    const upstream = connect(Number(new URL(current.endpoint).port), loop)
    for (const [from, to] of [
      [client, upstream],
      [upstream, client]
    ]) {
      from.on('error', () => from.destroy())
      from.once('close', () => to.destroy())
      from.pipe(to)
    }
  })
  const port = await listen(gateway, cleanups)
  return {
    port,
    ca: readFileSync(ca),
    async restart() {
      const old = current
      current = null
      await old.stopRelay()
      current = await startRelayProcess(env, cleanups)
    }
  }
}

export async function phoneClient(scratch, instance, gateway) {
  const root = fileURLToPath(new URL('../../../', import.meta.url))
  const outfile = join(scratch, 'mobile-peer-' + randomUUID() + '.cjs')
  await build({
    platform: 'node',
    format: 'cjs',
    bundle: true,
    outfile,
    stdin: {
      resolveDir: root,
      contents: `
      export {parsePairingCode as mobile} from './mobile/src/pairing/pairing'
      export {parseWebPairingInput as web} from './src/renderer/src/web/pairing/web-pairing'
      export {parsePairingCode as desktop} from './src/shared/remote-runtime/pairing/pairing'
      export {redactEphemeralVmRecipeDiagnosticText as redact} from './src/shared/remote-runtime/ephemeral-vm-recipes/ephemeral-vm-recipe-diagnostic-redaction'
      export {connectRelayRpcClient} from './src/shared/remote-runtime/relay/client/relay-rpc-client'
      export {NODE_RELAY_CLIENT_PLATFORM} from './src/shared/remote-runtime/relay/client/node/node-relay-client-platform'
      export {mintRelayCredential} from './src/shared/remote-runtime/relay/relay-credential-hash'
      export {installRelayResumeCredential,confirmRelayResume} from './src/shared/remote-runtime/relay/client/relay-resume-credential'
    `
    },
    plugins: [
      {
        name: 'isolated-peer',
        setup(b) {
          b.onLoad({ filter: /private-cloud[\\/]deployment\.json$/ }, () => ({
            loader: 'json',
            contents: JSON.stringify(instance)
          }))
        }
      }
    ]
  })
  const app = createRequire(import.meta.url)(outfile)
  const relay = instance.origins.relay
  const platform = {
    ...app.NODE_RELAY_CLIENT_PLATFORM,
    createSocket(url, events, headers) {
      const target = new URL(url)
      assert.ok(
        target.origin === relay.replace('https:', 'wss:') &&
          target.pathname.startsWith('/v1/connect/')
      )
      const socket = new WebSocket('wss://' + loop + ':' + gateway.port + target.pathname, {
        servername: target.hostname,
        ca: gateway.ca,
        headers: { ...headers, host: target.host },
        perMessageDeflate: false
      })
      socket.on('open', events.onOpen)
      socket.on('message', (bytes, binary) => events.onMessage(binary ? bytes : bytes.toString()))
      socket.on('error', events.onError)
      socket.on('close', (code, reason) => events.onClose(code, reason.toString()))
      return socket
    }
  }
  let offer, pending, version
  async function dial(kind) {
    const closed = Promise.withResolvers()
    const link = app.connectRelayRpcClient(
      {
        platform,
        endpoint: offer.relay,
        credential: kind === 'invite' ? offer.relay.inviteToken : pending.token,
        expectedCredentialKind: kind,
        expectedResumeVersion: version,
        authCredential: { kind: 'token', deviceToken: offer.deviceToken },
        desktopPublicKeyB64: offer.publicKeyB64,
        requestTimeoutMs: 7000
      },
      { onClosed: () => closed.resolve() }
    )
    try {
      const status = await link.sendRequest('host.platform', {})
      assert.ok(
        status.ok && status.result.platform === process.platform && link.getTranscriptHashB64(),
        'Missing encrypted host reply'
      )
      return { link, closed: closed.promise }
    } catch (error) {
      link.close()
      throw error
    }
  }
  return {
    async pair(url) {
      const expected = 'orca-' + instance.namespace + ':'
      assert.equal(new URL(url).protocol, expected)
      offer = app.mobile(url)
      assert.ok(
        offer?.scope === 'mobile' &&
          offer.relay?.cellUrl === relay &&
          offer.relay?.directorUrl === relay,
        'Invalid mobile offer'
      )
      assert.ok(app.redact(url).endsWith('[redacted]'))
      for (const parse of [app.mobile, app.web, app.desktop]) {
        assert.ok(parse(url)?.deviceToken === offer.deviceToken, 'Pairing link mismatch')
        assert.ok(
          !parse(url.replace(expected, 'orca:')) &&
            !parse(url.replace(expected, 'orca-0000000000000000:')),
          'Foreign link accepted'
        )
      }
      const client = await dial('invite')
      try {
        pending = { ...app.mintRelayCredential(randomBytes), reqId: randomUUID() }
        const result = await app.installRelayResumeCredential(client.link, pending)
        version = result.installed.currentVersion
        assert.equal(result.installed.authorizationMode, 'relay-basis')
        assert.equal(result.relay.relayHostId, offer.relay.relayHostId)
      } finally {
        client.link.close()
      }
      console.log(
        'OK: private pairing link / mobile, desktop and web / Relay E2EE / committed resume'
      )
      return offer.pairedDeviceId
    },
    async resume() {
      for (let i = 0; i < 18; i++) {
        let client
        try {
          client = await dial('resume')
          await app.confirmRelayResume(client.link, randomUUID(), offer.relay.relayHostId)
          return client
        } catch {
          client?.link.close()
          if (i === 17) throw new Error('Relay resume not confirmed')
          await delay(700)
        }
      }
    },
    async refused(expectedCode) {
      try {
        const live = await dial('resume')
        live.link.close()
      } catch (error) {
        if (error.message !== 'relay_outer_' + expectedCode)
          throw new Error('Expected explicit relay refusal ' + expectedCode)
        console.log('Resume refused', error.message)
        return
      }
      throw new Error('Revoked connection was accepted')
    }
  }
}
