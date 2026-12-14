import { randomBytes } from 'node:crypto'
import { createServer, type Server } from 'node:net'
import type { CommandRoute } from '../../shared/native-chat/tools/command-route'

const generations = new Map<string, symbol>()
const launches = new Map<string, { server: Server; pending: Map<string, CommandRoute> }>()
const key = (thread: string, call: string) => JSON.stringify([thread, call])

export function closeCommandReceipts(session: string): void {
  const launch = launches.get(session)
  generations.delete(session)
  launches.delete(session)
  launch?.server.close()
}

/** One observer per adapter launch. No command, output, cwd or process environment crosses the pipe. */
export function prepareCommandRoutes(session: string): () => Promise<Record<string, string>> {
  closeCommandReceipts(session)
  const generation = Symbol()
  generations.set(session, generation)
  return async () => {
    if (generations.get(session) !== generation) {
      return {}
    }
    return observeCommandRoutes(session)
  }
}

async function observeCommandRoutes(session: string): Promise<Record<string, string>> {
  const channel = randomBytes(16).toString('hex')
  const pending = new Map<string, CommandRoute>()
  const server = createServer((socket) => {
    socket.setTimeout(1000, () => socket.destroy())
    socket.on('error', () => socket.destroy())
    socket.setEncoding('utf8')
    let line = ''
    socket.on('data', (chunk) => {
      line += chunk.toString()
      if (line.length > 1050) {
        socket.destroy()
        return
      }
      if (!line.includes('\n')) {
        return
      }
      const match = /^([^\t\r\n]{1,512})\t([^\t\r\n]{1,512})\t([a-z]+)\n$/.exec(line)
      const [, thread, call, route] = match ?? []
      if (
        thread &&
        call &&
        (route === 'direct' ||
          route === 'read' ||
          route === 'warm' ||
          route === 'cold' ||
          route === 'incompatible')
      ) {
        pending.set(key(thread, call), route)
        if (pending.size > 512) {
          pending.delete(pending.keys().next().value!)
        }
      }
      socket.pause()
      socket.end('1', () => socket.destroy())
    })
  })
  server.maxConnections = 128
  launches.set(session, { server, pending })
  return new Promise((resolve) => {
    server.on('error', () => {
      if (launches.get(session)?.server === server) {
        closeCommandReceipts(session)
      }
      resolve({})
    })
    server.once('close', () => resolve({}))
    server.listen(`\\\\.\\pipe\\orca-command-route-${channel}`, () => {
      server.unref()
      resolve({ ORCA_COMMAND_ROUTE_CHANNEL: channel })
    })
  })
}

export function takeCommandRoute(
  session: string,
  thread: string,
  call: string
): CommandRoute | undefined {
  const pending = launches.get(session)?.pending
  const id = key(thread, call)
  const route = pending?.get(id)
  pending?.delete(id)
  return route
}
