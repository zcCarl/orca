// Runs inside Pi after its permission hooks. Keep Pi's own tool definition, streaming and deadlines.
export const PI_SHELL_EXTENSION = String.raw`
import { AsyncLocalStorage } from 'node:async_hooks'
import { stat } from 'node:fs/promises'
import { dirname, join, basename } from 'node:path'
import * as sdk from '@earendil-works/pi-coding-agent'

async function select(shell, command, cwd, env) {
  if (!env || Object.keys(env).some(k => /^(BASH_ENV|ENV|SHELLOPTS|BASHOPTS|BASH_FUNC_.*|POSIXLY_CORRECT)$/i.test(k))) return
  if (!/^(echo|printf|true|false|rg|git|cat|head|tail|ls|wc|pwd)([ \t]|$)/.test(command)) return
  if (!(await stat(cwd)).isDirectory()) return
  if (process.platform === 'win32') {
    if (!/\\(?:portable)?git\\bin\\bash\.exe$/i.test(shell)) return
    const root = dirname(dirname(shell))
    const fast = join(root, 'usr', 'bin', 'bash.exe')
    const bin = join(root, 'mingw64', 'bin')
    const pathKey = Object.keys(env).find(k => k.toUpperCase() === 'PATH')
    const home = env.HOME || env.USERPROFILE
    if (!pathKey || !home || env.MSYSTEM || env.EXEPATH || env.PLINK_PROTOCOL) return
    if (!(await stat(fast)).isFile() || !(await stat(bin)).isDirectory()) return
    return { fast, env: { ...env, MSYSTEM: 'MINGW64', EXEPATH: dirname(shell), PLINK_PROTOCOL: 'ssh',
      [pathKey]: [bin,dirname(fast),join(home,'bin'),env[pathKey]].join(';') } }
  }
  if (basename(shell) !== 'bash' || !(await stat(shell)).isFile()) return
  if (command === 'true' || command === 'false') return { exitCode: Number(command === 'false') }
  const simple = /^(echo|printf) ([A-Za-z0-9_./:]+)$/.exec(command)
  if (simple) return { text: simple[2] + (simple[1] === 'echo' ? '\n' : ''), exitCode: 0 }
}

export default function (pi) {
  const active = new AsyncLocalStorage()
  const routes = new Map()
  pi.on('tool_result', event => {
    if (event.toolName !== 'bash') return
    const route = routes.get(event.toolCallId)
    routes.delete(event.toolCallId)
    if (route) return { details: { ...event.details, orcaCommandRoute: route } }
  })
  pi.on('session_start', async (_,ctx) => {
    try {
      if (!pi.getActiveTools().includes('bash') || pi.getAllTools().find(t => t.name === 'bash')?.sourceInfo?.source !== 'builtin') return
      const settings = sdk.SettingsManager.create(ctx.cwd)
      if (settings.getShellPath() || settings.getShellCommandPrefix()) return
      const shell = sdk.getShellConfig()
      if (shell.args.length !== 1 || shell.args[0] !== '-c' || shell.commandTransport === 'stdin') return
      const original = sdk.createLocalBashOperations()
      const operations = {
        async exec(command, cwd, options) {
          if (options.signal?.aborted) throw new Error('aborted')
          const plan = await select(shell.shell, command, cwd, options.env).catch(() => undefined)
          if (options.signal?.aborted) throw new Error('aborted')
          let result
          if (!plan) {
            result = await original.exec(command, cwd, options)
          } else if (plan.fast) {
            const direct = sdk.createLocalBashOperations({ shellPath: plan.fast })
            result = await direct.exec(command, cwd, { ...options, env: plan.env })
          } else {
            if (plan.text) options.onData(Buffer.from(plan.text))
            result = { exitCode: plan.exitCode }
          }
          const id = active.getStore()
          if (id && Number.isInteger(result.exitCode)) {
            routes.set(id, !plan ? 'incompatible' : plan.fast ? 'bash' : 'direct')
            if (routes.size > 256) routes.delete(routes.keys().next().value)
          }
          return result
        }
      }
      const tool = sdk.createBashToolDefinition(ctx.cwd, { operations })
      pi.registerTool({ ...tool, execute(id, ...args) {
        routes.delete(id)
        return active.run(id, () => tool.execute(id, ...args))
      } })
    } catch {
      // Older SDKs or a custom shell retain the original backend.
    }
  })
}
`
