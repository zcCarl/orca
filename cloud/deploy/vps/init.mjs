import { checkContentBoundary } from './site-boundary.mjs'
import {
  mkdirSync,
  writeFileSync,
  readFileSync,
  existsSync,
  chmodSync,
  chownSync,
  readdirSync
} from 'node:fs'
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { resolve, join, relative, isAbsolute, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

function createPair(kind, savePrivate, savePublic) {
  const { privateKey, publicKey } =
    kind === 'ec'
      ? generateKeyPairSync('ec', { namedCurve: 'P-256' })
      : generateKeyPairSync('ed25519')
  savePrivate(privateKey.export({ type: 'pkcs8', format: 'pem' }))
  savePublic?.(publicKey.export({ type: 'spki', format: 'pem' }))
  return privateKey
}
function certificates(dir, write, openssl) {
  const run = (...args) =>
    execFileSync(openssl, args, { cwd: dir, stdio: 'pipe', windowsHide: true })
  run(
    'req',
    '-new',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-256',
    '-nodes',
    '-keyout',
    'offline/ca.key',
    '-out',
    'offline/ca.pem',
    '-subj',
    '/CN=Orca-Private',
    '-days',
    '3650',
    '-addext',
    'basicConstraints=critical,CA:TRUE'
  )
  for (const name of ['api', 'relay', 'operator', 'push']) {
    write(`${name}/ca.pem`, readFileSync(join(dir, 'offline/ca.pem')))
    run(
      'req',
      '-new',
      '-newkey',
      'ec',
      '-pkeyopt',
      'ec_paramgen_curve:P-256',
      '-nodes',
      '-keyout',
      `${name}/${name}.key`,
      '-out',
      `offline/${name}.csr`,
      '-subj',
      `/CN=${name}`
    )
    write(
      `offline/${name}.ext`,
      `subjectAltName=DNS:${name},IP:127.0.0.1\nextendedKeyUsage=${name === 'operator' ? 'clientAuth' : 'clientAuth,serverAuth'}\nbasicConstraints=CA:FALSE\n`
    )
    run(
      'x509',
      '-req',
      '-in',
      `offline/${name}.csr`,
      '-CA',
      'offline/ca.pem',
      '-CAkey',
      'offline/ca.key',
      '-CAcreateserial',
      '-days',
      '365',
      '-sha256',
      '-extfile',
      `offline/${name}.ext`,
      '-out',
      `${name}/${name}.pem`
    )
    chmodSync(join(dir, name, `${name}.key`), 0o600)
  }
}
export function initialize(dir, domain, content, openssl = 'openssl') {
  for (const value of [domain, content]) {
    if (
      !/^(?=.{1,180}$)(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,63}$/.test(value) ||
      /(^|\.)(?:onorca|orca)\.dev$/.test(value)
    ) {
      throw new Error('Use your own DNS names (no scheme).')
    }
  }
  checkContentBoundary(domain, content)
  if (content === domain || content.endsWith(`.${domain}`) || domain.endsWith(`.${content}`)) {
    throw new Error('Use an isolated content domain.')
  }
  if (/[\r\n$#"']/.test(dir)) {
    throw new Error('Invalid deployment directory')
  }
  if (existsSync(dir)) {
    throw new Error('Refusing to overwrite an existing deployment directory')
  }
  execFileSync(openssl, ['version'], { windowsHide: true, stdio: 'pipe' })
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  for (const folder of [
    'api',
    'relay',
    'offline',
    'operator',
    'public',
    'push',
    'objects',
    'releases',
    'catalogs'
  ]) {
    mkdirSync(join(dir, folder), { mode: 0o700 })
  }
  const write = (name, data) => writeFileSync(join(dir, name), data, { flag: 'wx', mode: 0o600 })
  const random = () => randomBytes(32).toString('base64url')
  const instanceId = `private-${randomBytes(10).toString('hex')}`
  const site = (name) => `https://${name}.${domain}`
  const origins = {
    auth: site('cloud'),
    console: site('cloud'),
    relay: site('relay'),
    push: site('push'),
    connector: site('connect'),
    share: site('share'),
    content: `https://${content}`,
    distribution: site('dist'),
    support: site('cloud'),
    projectOidc: site('oidc')
  }
  const issuer = origins.auth
  const signing = createPair(
    'ed25519',
    (pem) => write('offline/config.key', pem),
    (pem) => {
      write('public/config.pub', pem)
      write('api/config.pub', pem)
    }
  )
  createPair('ec', (pem) => write('api/auth.key', pem))
  createPair('ec', (pem) => write('api/project.key', pem))
  let releaseKey
  createPair(
    'ed25519',
    (pem) => write('offline/release.key', pem),
    (pem) => {
      releaseKey = pem
      write('public/release.pub', pem)
    }
  )
  const payload = Buffer.from(
    JSON.stringify({ schema: 1, revision: 1, instanceId, issuer, origins, releaseKey })
  )
  const bundle = JSON.stringify({
    payload: payload.toString('base64url'),
    signature: sign(null, payload, signing).toString('base64url')
  })
  write('public/instance.json', bundle)
  write('api/instance.json', bundle)
  write('api/encryption.key', random())
  write('offline/backup.key', random())
  const uid = process.getuid?.() || 1000
  write(
    'worker.env',
    '# SMTP_URL and SMTP_FROM belong here, not in the client or API environment.\n'
  )
  write(
    'push.env',
    `ORCA_PUSH_DEPLOYMENT=vps\nORCA_PUSH_APNS_TOPIC=\nORCA_PUSH_FCM_PROJECT_ID=\nGOOGLE_APPLICATION_CREDENTIALS=/run/private/firebase.json\n`
  )
  write(
    'instance.env',
    `COMPOSE_PROJECT_NAME=orca-${instanceId}\nSERVICE_UID=${uid}\nPRIVATE_DOMAIN=${domain}\nCONTENT_DOMAIN=${content}\nPRIVATE_DIR=${dir.replaceAll('\\', '/')}\nPG_ADMIN_PASSWORD=${random()}\nAPI_DB_PASSWORD=${random()}\nRELAY_DB_PASSWORD=${random()}\nPUSH_DB_PASSWORD=${random()}\nASSIGNMENT_KEY=${random()}\n`
  )
  certificates(dir, write, openssl)
  if (process.getuid?.() === 0) {
    for (const name of ['api', 'operator', 'relay', 'push', 'objects', 'releases', 'catalogs']) {
      const folder = join(dir, name)
      for (const file of readdirSync(folder)) {
        chownSync(join(folder, file), uid, uid)
      }
      chownSync(folder, uid, uid)
    }
  }
}
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const [, , dir, domain, content] = process.argv
  if (!dir || !domain || !content) {
    throw new Error('node init.mjs <new-private-directory> <domain> <isolated-content-host>')
  }
  const target = resolve(dir)
  const cloud = resolve(fileURLToPath(new URL('../../', import.meta.url)))
  const parent = resolve(cloud, '..')
  const root = existsSync(join(parent, 'src/shared/private-cloud/deployment.json')) ? parent : cloud
  const inside = relative(root, target)
  if (!isAbsolute(inside) && inside !== '..' && !inside.startsWith(`..${sep}`)) {
    throw new Error('Keep private material outside the repository')
  }
  initialize(target, domain, content, process.env.OPENSSL_BIN)
  console.log(
    'Configuration signing key fingerprint:',
    createHash('sha256')
      .update(readFileSync(join(target, 'public/config.pub'), 'utf8').trim())
      .digest('hex')
  )
  console.log(
    'Created private instance. Store offline/ separately; only distribute public/ to trusted builders.'
  )
}
