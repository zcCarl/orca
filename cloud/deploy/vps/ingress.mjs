import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'

const socket = 'bind unix//run/orca-edge/http.sock|0660'

export function edgeOverlay(values, instance) {
  const { PRIVATE_EDGE_MODE: mode, PRIVATE_SOCKET_DIR: dir, PRIVATE_PROXY_GID: group } = values
  if (mode === 'dedicated' && !dir && !group) {
    return 'compose.dedicated.yaml'
  }
  if (mode !== 'shared') {
    throw new Error('Select PRIVATE_EDGE_MODE explicitly; dedicated must not have socket settings')
  }
  const id = /^[1-9]\d{0,8}$/
  if (process.platform !== 'linux' || !id.test(group) || !id.test(values.SERVICE_UID)) {
    throw new Error('Shared ingress requires Linux and non-root proxy GID and service UID')
  }
  if (
    !dir ||
    !/^\/[A-Za-z0-9_./-]+$/.test(dir) ||
    resolve(dir) !== dir ||
    basename(dir) !== values.COMPOSE_PROJECT_NAME ||
    dir.length > 95 ||
    realpathSync(dir) !== dir ||
    realpathSync(instance) === dir ||
    dir.startsWith(`${realpathSync(instance)}${sep}`)
  ) {
    throw new Error('Use a separate real socket directory named after the Compose project')
  }
  const stat = lstatSync(dir)
  if (
    !stat.isDirectory() ||
    stat.uid !== Number(values.SERVICE_UID) ||
    stat.gid !== Number(group) ||
    (stat.mode & 0o7777) !== 0o710
  ) {
    throw new Error('Socket directory must be 0710 with service owner and trusted proxy group')
  }
  for (const file of readdirSync(dir)) {
    const entry = lstatSync(join(dir, file))
    if (
      file !== 'http.sock' ||
      !entry.isSocket() ||
      entry.uid !== stat.uid ||
      entry.gid !== stat.gid ||
      (entry.mode & 0o777) !== 0o660
    ) {
      throw new Error('Unexpected entry in socket directory; do not reuse a service directory')
    }
  }
  return 'compose.shared.yaml'
}

export function verifyCompose(config, values) {
  const shared = values.PRIVATE_EDGE_MODE === 'shared'
  if (!shared && values.PRIVATE_EDGE_MODE !== 'dedicated') {
    throw new Error('Invalid ingress mode')
  }
  if (config.name !== values.COMPOSE_PROJECT_NAME) {
    throw new Error('Unexpected Compose project')
  }
  for (const [name, service] of Object.entries(config.services)) {
    if (
      service.network_mode === 'host' ||
      service.privileged ||
      ((shared || name !== 'edge') && service.ports?.length)
    ) {
      throw new Error('Unexpected port publication or host access')
    }
  }
  const edge = config.services.edge
  const env = edge.environment
  if (shared) {
    const mount = edge.volumes.find((v) => v.target === '/run/orca-edge')
    if (
      env.PRIVATE_SITE_SCHEME !== 'http://' ||
      env.PRIVATE_EDGE_BIND !== socket ||
      env.PRIVATE_EDGE_SOURCE !== 'socket_source' ||
      mount?.type !== 'bind' ||
      mount.source !== values.PRIVATE_SOCKET_DIR ||
      mount.bind?.create_host_path ||
      edge.user !== `${values.SERVICE_UID}:${values.PRIVATE_PROXY_GID}`
    ) {
      throw new Error('Shared ingress must only serve the private Unix socket')
    }
  } else {
    const bindings = edge.ports.map((p) => `${p.published}:${p.target}/${p.protocol}`).sort()
    if (
      env.PRIVATE_SITE_SCHEME !== 'https://' ||
      env.PRIVATE_EDGE_BIND ||
      bindings.join() !== '443:443/tcp,443:443/udp,80:80/tcp'
    ) {
      throw new Error('Unexpected dedicated listener configuration')
    }
  }
}
