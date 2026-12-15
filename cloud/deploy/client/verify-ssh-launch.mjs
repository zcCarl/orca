import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { basename } from 'node:path'

// Only for the disposable offline Linux test container, never an operator's SSH configuration.
export function hostLauncher(ssh, node, args, options) {
  if (!ssh) return spawn(node, args, options)
  if (
    process.platform !== 'linux' ||
    !existsSync('/run/orca-test/isolated') ||
    !options.cwd.startsWith('/home/ubuntu/private-account-')
  ) {
    throw new Error('Isolated SSH test container required')
  }
  const server = args.some((arg) => basename(arg) === 'orcad-server.js')
  const child = spawn(
    '/usr/bin/ssh',
    [
      '-F',
      '/dev/null',
      '-T',
      '-o',
      'BatchMode=yes',
      '-o',
      'IdentitiesOnly=yes',
      '-o',
      'IdentityAgent=none',
      '-o',
      'StrictHostKeyChecking=yes',
      '-o',
      'UserKnownHostsFile=/run/orca-test/known_hosts',
      '-o',
      'ConnectTimeout=6',
      '-i',
      '/run/orca-test/client',
      '-p',
      '22446',
      'ubuntu@127.0.0.1',
      '/work/tools/node-v24.22.3-linux-x64/bin/node /work/verify/cloud/deploy/client/verify-ssh-child.mjs'
    ],
    {
      ...options,
      env: { PATH: '/usr/bin:/bin', HOME: '/home/ubuntu', ORCA_BACKGROUND_LAUNCH: '1' },
      stdio: ['pipe', 'pipe', 'pipe']
    }
  )
  child.stdin.on('error', () => {})
  child.stdin.write(
    JSON.stringify({ node, args, env: options.env, cwd: options.cwd, server }) + '\n'
  )
  if (!server) child.stdin.end()
  return child
}
