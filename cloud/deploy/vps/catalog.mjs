import { createServer } from 'node:http'
import { lstat } from 'node:fs/promises'
import { spawn } from 'node:child_process'
import { resolve, join } from 'node:path'
import { fileURLToPath } from 'node:url'

// Only administrator-exported, public bare repositories. No receive-pack or dumb HTTP.
const route =
  /^\/([a-z0-9][a-z0-9-]{0,63})\/([a-z0-9][a-z0-9._-]{0,95}\.git)\/(info\/refs\?service=git-upload-pack|git-upload-pack)$/
const maxRequest = 4 * 1024 * 1024
async function serve(root, req, res) {
  const match = route.exec(req.url)
  if (!match) return res.writeHead(404).end()
  const [, owner, name, action] = match
  const advertise = action.startsWith('info/')
  if (
    req.method !== (advertise ? 'GET' : 'POST') ||
    (!advertise && req.headers['content-type'] !== 'application/x-git-upload-pack-request')
  )
    return res.writeHead(405).end()
  if (req.headers['content-encoding']) return res.writeHead(415).end()
  const dir = join(root, owner, name)
  if (
    !(await lstat(join(root, owner))).isDirectory() ||
    !(await lstat(dir)).isDirectory() ||
    !(await lstat(join(dir, 'git-daemon-export-ok'))).isFile()
  )
    return res.writeHead(404).end()
  const chunks = []
  let length = 0
  for await (const chunk of req) {
    length += chunk.length
    if (length > maxRequest) return res.writeHead(413).end()
    chunks.push(chunk)
  }
  if (res.destroyed) return
  const child = spawn(
    'git',
    [
      '-c',
      'uploadpack.allowFilter=true',
      '-c',
      'uploadpack.allowReachableSHA1InWant=true',
      '-c',
      'pack.threads=1',
      'upload-pack',
      '--stateless-rpc',
      ...(advertise ? ['--advertise-refs'] : []),
      dir
    ],
    {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore'],
      timeout: 120000,
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_ALLOW_PROTOCOL: '',
        GIT_NO_LAZY_FETCH: '1',
        GIT_TERMINAL_PROMPT: '0'
      }
    }
  )
  res.on('close', () => {
    if (child.exitCode === null) child.kill()
  })
  child.on('error', () => res.destroy())
  child.stdin.on('error', () => {})
  child.on('close', (code) => {
    if (code === 0) res.end()
    else res.destroy()
  })
  res.writeHead(200, {
    'content-type': `application/x-git-upload-pack-${advertise ? 'advertisement' : 'result'}`,
    'cache-control': 'no-store'
  })
  if (advertise) res.write('001e# service=git-upload-pack\n0000')
  child.stdout.pipe(res, { end: false })
  child.stdin.end(Buffer.concat(chunks))
}
export function catalogServer(root) {
  let active = 0
  return createServer({ requestTimeout: 30000, headersTimeout: 10000 }, (req, res) => {
    if (req.url === '/ready') return res.writeHead(200).end()
    if (active >= 8) return res.writeHead(503).end()
    active++
    res.once('close', () => active--)
    serve(root, req, res).catch(() => {
      if (!res.headersSent) res.writeHead(404).end()
      else res.destroy()
    })
  })
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  catalogServer('/srv/catalogs').listen(8080, '0.0.0.0')
