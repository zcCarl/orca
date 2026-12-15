import { once } from 'node:events'
import { checkNetworkAudit, finishNetworkAudit } from './verify-network-guard.mjs'
import { reconcileCellAdmissionAtStartup } from '../../apps/relay/dist/cell/admission/cell-admission-startup.js'
import { RelayAssignmentStore } from '../../apps/relay/dist/assignment/assignment-store.js'
import { loadRelayConfig } from '../../apps/relay/dist/config.js'
import { openRelayDatabase } from '../../apps/relay/dist/database/database.js'
import { createRelayServer } from '../../apps/relay/dist/relay-server.js'
import { operatorListener } from '../../apps/relay/dist/authentication/vps-operator.js'

if (!process.send || !process.connected) throw new Error('Expected isolated test IPC')
process.once('disconnect', () => process.exit(1))
const [env] = await once(process, 'message')
const config = loadRelayConfig(env)
if (!config.vps || config.role !== 'combined') throw new Error('Expected combined VPS Relay')
const db = await openRelayDatabase({ dataDir: config.dataDir, databaseUrl: config.databaseUrl })
await reconcileCellAdmissionAtStartup(config, new RelayAssignmentStore(db))
const runtime = createRelayServer(config, db)
const { server, observability } = runtime
const operator = operatorListener(env.ORCA_RELAY_VPS_TLS_DIR, config, runtime)
operator.listen(0, '127.0.0.1')
await once(operator, 'listening')
const sockets = new Set()
server.on('connection', (socket) => {
  sockets.add(socket)
  socket.once('close', () => sockets.delete(socket))
})
server.listen(0, '127.0.0.1')
await once(server, 'listening')
const command = once(process, 'message')
process.send({
  pid: process.pid,
  port: server.address().port,
  operatorPort: operator.address().port
})
const [action] = await command
if (action !== 'stop') throw new Error('Unexpected test command')
await new Promise((resolve) => operator.close(resolve))
const closed = once(server, 'close')
server.close()
for (const socket of sockets) socket.destroy()
await closed
await observability.stop()
await db.close()
const report = finishNetworkAudit()
process.send({ report }, (error) => {
  checkNetworkAudit(report)
  process.exit(error ? 1 : 0)
})
