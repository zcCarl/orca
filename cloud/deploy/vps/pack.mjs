import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, lstatSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { create, list } from 'tar'
import { parse } from 'yaml'

const cwd = fileURLToPath(new URL('../../', import.meta.url))
if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  await pack()
}

async function pack() {
  const output = resolve(process.argv[2] ?? join(cwd, 'dist', 'orca-private-vps.tgz'))
  if (!output.endsWith('.tgz') || existsSync(output) || existsSync(`${output}.sha256`)) {
    throw new Error('Choose a new .tgz output')
  }
  const config = parse(readFileSync(join(cwd, 'deploy/vps/compose.yaml'), 'utf8'), { merge: true })
  for (const [name, service] of Object.entries(config.services)) {
    if (service.ports) {
      throw new Error(`Unexpected base ports: ${name}`)
    }
    if (
      service.build &&
      !existsSync(resolve(cwd, 'deploy/vps', service.build.context, service.build.dockerfile))
    ) {
      throw new Error(`missing Dockerfile ${name}`)
    }
  }
  const pins = JSON.parse(readFileSync(join(cwd, 'deploy/vps/images.test.json'), 'utf8'))
  for (const service of Object.values(config.services)) {
    if (!service.build) {
      continue
    }
    const path = resolve(cwd, 'deploy/vps', service.build.context, service.build.dockerfile)
    const stages = [...readFileSync(path, 'utf8').matchAll(/^FROM (\S+)/gm)]
    if (!stages.length || stages.some(([, image]) => image !== pins.node)) {
      throw new Error('Unexpected base image')
    }
  }
  const shared = parse(readFileSync(join(cwd, 'deploy/vps/compose.shared.yaml'), 'utf8'))
  if (Object.keys(shared.services).join() !== 'edge' || shared.services.edge.ports) {
    throw new Error('Shared mode must not publish ports')
  }
  for (const entry of [
    'deploy/vps/build-site-parser.mjs',
    'deploy/vps/build-codec.mjs',
    'apps/private-console/build.mjs'
  ]) {
    execFileSync(process.execPath, [entry], {
      cwd,
      windowsHide: true,
      env: { ...process.env, ORCA_BACKGROUND_LAUNCH: '1' },
      stdio: 'inherit'
    })
  }
  const files = packageFiles()
  await writeArchive(output, files)
}

export function packageFiles() {
  const files = [
    '.dockerignore',
    'package.json',
    'pnpm-lock.yaml',
    'pnpm-workspace.yaml',
    'tsconfig.base.json',
    'patches/picomatch@4.0.7.patch',
    'apps/private-api/bundled/codec.cjs'
  ]
  for (const script of [
    'Caddyfile',
    '.env.example',
    'catalog.mjs',
    'stage-catalogs.mjs',
    'catalog.Dockerfile',
    'compose.yaml',
    'compose.shared.yaml',
    'compose.dedicated.yaml',
    'ingress.mjs',
    'images.test.json',
    'roles.sql',
    'init.mjs',
    'site-boundary.mjs',
    'dist/site-parser.cjs',
    'dist/site-parser.LICENSE',
    'verify-local-images.mjs',
    'client.mjs',
    'sign-instance.mjs',
    'activate-release.mjs',
    'ops.mjs',
    'monitor.mjs',
    'preflight.mjs',
    'operator.mjs',
    'project-authorizer.mjs',
    'backup.mjs',
    'physical.mjs',
    'README.md'
  ]) {
    files.push(`deploy/vps/${script}`)
  }
  function collect(dir, include) {
    for (const name of readdirSync(join(cwd, dir))) {
      const path = `${dir}/${name}`,
        stat = lstatSync(join(cwd, path))
      if (stat.isDirectory() && !['test-fixtures', 'testing', '__fixtures__'].includes(name)) {
        collect(path, include)
      } else if (
        stat.isFile() &&
        include.test(name) &&
        !/[.](test|test-fixture|spec)[.]/.test(name)
      ) {
        files.push(path)
      }
    }
  }
  collect('apps/private-console/dist', /\.(html|js|woff2|css)$/)
  for (const pkg of [
    'apps/private-api',
    'apps/relay',
    'apps/push',
    'packages/cloud-database',
    'packages/postgres-schema',
    'packages/push-contract',
    'packages/relay-contract',
    'packages/connector-contract'
  ]) {
    for (const file of [
      'tsconfig.json',
      'tsconfig.build.json',
      'package.json',
      ...(pkg.startsWith('apps/') ? ['Dockerfile'] : [])
    ]) {
      files.push(`${pkg}/${file}`)
    }
    collect(`${pkg}/src`, /\.(ts|json)$/)
  }
  for (const file of files) {
    if (
      !lstatSync(join(cwd, file)).isFile() ||
      /(^|\/)(node_modules|\.env|\.git|secrets|data)(\/|$)|\.(key|pem|p8|env|sqlite|log)$/i.test(
        file
      )
    ) {
      throw new Error(`Invalid package entry ${file}`)
    }
  }
  return files.sort()
}

async function writeArchive(output, files) {
  mkdirSync(dirname(output), { recursive: true })
  await create({ file: output, cwd, gzip: true, portable: true, noMtime: true, mode: 0o600 }, files)
  const remaining = new Set(files)
  await list({
    file: output,
    onReadEntry: (entry) => {
      if (!remaining.delete(entry.path)) {
        throw new Error('Unexpected entry')
      }
    }
  })
  if (remaining.size) {
    throw new Error('Missing files in package')
  }
  const sha = createHash('sha256').update(readFileSync(output)).digest('hex')
  writeFileSync(`${output}.sha256`, `${sha}  ${basename(output)}\n`, { flag: 'wx' })
  console.log('Verified archive:', output, 'files:', files.length, 'sha256:', sha)
}
