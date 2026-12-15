import assert from 'node:assert/strict'
import { pluginGitEnvironment as production } from '../../../src/main/plugins/installation/plugin-git-environment'
export { pluginGitAllowedProtocols } from '../../../src/main/plugins/installation/plugin-git-environment'

let route: { origin: string; local: string; ca: string } | undefined

export function routeFixtureGit(origin: string, local: string, ca: string) {
  assert.match(local, /^https:\/\/127\.0\.0\.1:\d+$/)
  route = { origin, local, ca }
}

export function pluginGitEnvironment(args: string[]) {
  const command = production(args)
  assert(route)
  assert.equal(command.env.GIT_ALLOW_PROTOCOL, 'https')
  assert(command.args.includes('http.followRedirects=false'))
  for (const arg of args) {
    if (arg.startsWith('https://')) assert.equal(new URL(arg).origin, route.origin)
  }
  delete command.env.GIT_SSL_NO_VERIFY
  command.env.GIT_SSL_CAINFO = route.ca
  command.args.unshift(
    '-c',
    'http.proxy=',
    '-c',
    'http.sslVerify=true',
    '-c',
    `url.${route.local}/.insteadOf=${route.origin}/`
  )
  if (process.platform === 'win32') command.args.unshift('-c', 'http.sslBackend=openssl')
  return command
}
