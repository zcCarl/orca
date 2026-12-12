import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { createServer, type Server } from 'node:http'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js'
import * as z from 'zod'
import type { SessionShellService } from './session-shell-service'

const command = lazyZodSchema(() =>
  z
    .string()
    .min(1)
    .max(16 * 1024)
    .refine((s) => !s.includes('\0'))
)
const cwd = lazyZodSchema(() => z.string().min(1).max(4096).optional())

export class ShellMcpServer {
  private closed = false
  private server?: Server
  private opening?: Promise<string>
  private readonly calls = new Set<AbortController>()

  constructor(private readonly service: SessionShellService) {}

  origin(): Promise<string> {
    if (this.closed) {
      return Promise.reject(new Error('Shell endpoint is closed'))
    }
    return (this.opening ??= new Promise((resolve, reject) => {
      const server = createServer((req, res) => {
        if (this.closed || this.calls.size >= 64) {
          res.writeHead(503).end()
          return
        }
        if (req.method !== 'POST') {
          res.writeHead(405).end()
          return
        }
        const token = req.headers.authorization?.replace(/^Bearer /, '') ?? ''
        if (req.url !== '/mcp' || !this.service.authorized(token)) {
          res.writeHead(403).end()
          return
        }
        const address = server.address()
        if (
          req.headers.origin ||
          !address ||
          typeof address === 'string' ||
          req.headers.host !== `127.0.0.1:${address.port}`
        ) {
          res.writeHead(403).end()
          return
        }
        const controller = new AbortController()
        this.calls.add(controller)
        const mcp = new McpServer({ name: 'orca-agent-shell', version: '1.0.0' })
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
          enableJsonResponse: true
        })
        const run = async (
          cmds: string[],
          dir: string | undefined,
          timeoutMs: number,
          maxBytes: number,
          signal: AbortSignal
        ) => {
          const result = await this.service.run(
            token,
            { cmds, cwd: dir, timeoutMs, maxBytes },
            AbortSignal.any([signal, controller.signal])
          )
          return {
            content: [{ type: 'text' as const, text: JSON.stringify(result) }],
            isError: result.results.some((r) => r.exitCode !== 0 || !!r.error || r.timedOut)
          }
        }
        mcp.registerTool(
          'shell_run',
          {
            description:
              'Run a non-interactive Bash command on this session host. Each command starts in its own subshell and cwd. Restricted sessions allow only simple workspace reads; use the native tool for other commands and approvals. Truncated output includes a host-local outputFile: read it without repeating the command.',
            inputSchema: {
              cmd: command,
              cwd,
              timeout_ms: z.number().int().min(1).max(600000).optional(),
              max_output_bytes: z.number().int().min(1).max(131072).optional()
            }
          },
          (args, extra) =>
            run(
              [args.cmd],
              args.cwd,
              args.timeout_ms ?? 30000,
              args.max_output_bytes ?? 8800,
              extra.signal
            )
        )
        mcp.registerTool(
          'shell_batch',
          {
            description:
              'Run up to 16 independent Bash commands in one cwd on the session host, with four workers. Results preserve input order. Commands have a 30 second timeout and the batch has 45 seconds including queueing. Use shell_run when one command depends on another. The combined inline output budget is 8800 bytes.',
            inputSchema: { cmds: z.array(command).min(1).max(16), cwd }
          },
          (args, extra) => run(args.cmds, args.cwd, 30000, 8800, extra.signal)
        )
        res.on('close', () => {
          if (!res.writableFinished) {
            controller.abort()
          }
          this.calls.delete(controller)
          void transport.close()
          void mcp.close()
        })
        void mcp
          .connect(transport)
          .then(async () => {
            const chunks: Buffer[] = []
            let bytes = 0
            for await (const chunk of req) {
              bytes += chunk.length
              if (bytes > 300_000) {
                res.writeHead(413).end()
                return
              }
              chunks.push(Buffer.from(chunk))
            }
            let body: unknown
            try {
              body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
            } catch {
              res.writeHead(400).end()
              return
            }
            await transport.handleRequest(req, res, body)
          })
          .catch(() => {
            if (!res.headersSent) {
              res.writeHead(500)
            }
            res.end()
          })
      })
      this.server = server
      server.requestTimeout = 15_000
      server.headersTimeout = 10_000
      server.once('error', reject)
      server.listen(0, '127.0.0.1', () => {
        const address = server.address()
        if (!address || typeof address === 'string') {
          return reject(new Error('Shell endpoint did not bind'))
        }
        resolve(`http://127.0.0.1:${address.port}/mcp`)
      })
    }))
  }

  async close(): Promise<void> {
    this.closed = true
    await this.opening?.catch(() => undefined)
    for (const call of this.calls) {
      call.abort()
    }
    await this.service.close()
    this.server?.closeAllConnections()
    await new Promise<void>((resolve) =>
      this.server ? this.server.close(() => resolve()) : resolve()
    )
  }
}
