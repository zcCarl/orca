import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { compileInstance } from './client.mjs'

const digest = (bytes) => createHash('sha256').update(bytes).digest('hex')
const listing = 'orca-marketplace.json'
const key = 'instance.multipass-recipes'
const packageRepo = 'instance/multipass-recipes.git'
const manifest = 'orca-plugin.json'
const recipe = 'recipes/ubuntu-lts.json'

function inputFile(root, name) {
  const path = join(root, name)
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.size > 1024 * 1024) throw new Error(`Invalid catalog file: ${name}`)
  return readFileSync(path)
}

function directory(root, allowed) {
  if (!lstatSync(root).isDirectory() || readdirSync(root).some((name) => !allowed.includes(name))) {
    throw new Error('Unexpected entry in private launch plugin')
  }
}

function plan(launch, pub, pin, app) {
  const instance = compileInstance(pub, pin, app)
  if (!lstatSync(launch).isDirectory()) throw new Error('Expected launch directory')
  const plugin = join(launch, key)
  directory(plugin, [manifest, 'recipes', 'README.md', 'LICENSE', 'LICENSE.md'])
  directory(join(plugin, 'recipes'), ['ubuntu-lts.json'])
  const catalog = inputFile(launch, listing)
  const index = JSON.parse(catalog)
  const files = { [manifest]: inputFile(plugin, manifest), [recipe]: inputFile(plugin, recipe) }
  for (const name of readdirSync(plugin).sort()) {
    if (name !== manifest && name !== 'recipes') files[name] = inputFile(plugin, name)
  }
  const meta = JSON.parse(files[manifest])
  const entry = index.plugins?.[0]
  const url = `${instance.origins.distribution}/${packageRepo}`
  if (
    index.owner !== 'catalog' ||
    !Array.isArray(index.plugins) ||
    index.plugins.length !== 1 ||
    entry?.id !== key ||
    entry.source?.kind !== 'git' ||
    entry.source.url !== url ||
    entry.source.path !== undefined ||
    !/^v\d+\.\d+\.\d+$/.test(entry.source.ref) ||
    entry.source.ref !== `v${meta.version}` ||
    meta.repository !== url ||
    `${meta.publisher}.${meta.id}` !== key ||
    meta.contributes?.vmRecipes?.[0]?.path !== recipe
  ) {
    throw new Error('Private launch catalog does not match instance or recipe')
  }
  JSON.parse(files[recipe])
  const community = Buffer.from(
    JSON.stringify({ name: 'Community', owner: 'catalog', plugins: [] }) + '\n'
  )
  const repos = [
    { name: packageRepo, tag: entry.source.ref, files },
    { name: 'catalog/official.git', files: { [listing]: catalog } },
    { name: 'catalog/community.git', files: { [listing]: community } }
  ]
  const review = {
    schema: 1,
    instance: instance.namespace,
    revision: instance.revision,
    app,
    origin: instance.origins.distribution,
    repositories: repos.map(({ name, tag, files }) => ({
      name,
      tag,
      files: Object.entries(files).map(([path, bytes]) => ({
        path,
        size: bytes.length,
        sha256: digest(bytes)
      }))
    }))
  }
  return { repos, review, sha256: digest(JSON.stringify(review)) }
}

function createRepository(root, { name, tag, files }) {
  const cwd = join(root, name)
  mkdirSync(cwd, { recursive: true })
  const git = (args, input) =>
    execFileSync('git', args, {
      input,
      cwd,
      windowsHide: true,
      timeout: 15000,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH,
        SystemRoot: process.env.SystemRoot,
        GIT_CONFIG_NOSYSTEM: '1',
        GIT_CONFIG_GLOBAL: '/dev/null',
        GIT_ALLOW_PROTOCOL: '',
        GIT_TERMINAL_PROMPT: '0',
        GIT_AUTHOR_NAME: 'Private Catalog',
        GIT_AUTHOR_EMAIL: 'catalog@example.invalid',
        GIT_COMMITTER_NAME: 'Private Catalog',
        GIT_COMMITTER_EMAIL: 'catalog@example.invalid',
        GIT_AUTHOR_DATE: '2000-01-01T00:00:00Z',
        GIT_COMMITTER_DATE: '2000-01-01T00:00:00Z'
      }
    }).trim()
  git(['init', '--bare', '--quiet', '--template=', '.'])
  git(['symbolic-ref', 'HEAD', 'refs/heads/main'])
  for (const [path, bytes] of Object.entries(files)) {
    const blob = git(['hash-object', '-w', '--stdin'], bytes)
    git(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`])
  }
  const tree = git(['write-tree'])
  const commit = git(['commit-tree', tree, '-m', `Private catalog seed: ${name}`])
  git(['update-ref', 'refs/heads/main', commit])
  if (tag) git(['update-ref', `refs/tags/${tag}`, commit])
  git(['fsck', '--strict', '--no-progress'])
  return commit
}

export function prepareCatalogs(launch, pub, pin, app, approval, output) {
  const { repos, review, sha256 } = plan(launch, pub, pin, app)
  if (approval === undefined && output === undefined) return { review, sha256 }
  if (approval !== sha256 || !output)
    throw new Error('Require reviewed catalog digest and new directory')
  mkdirSync(output, { mode: 0o700 })
  const commits = Object.fromEntries(
    repos.map((repo) => [repo.name, createRepository(output, repo)])
  )
  const receipt = { review, sha256, commits }
  writeFileSync(join(output, 'review.json'), JSON.stringify(receipt, null, 2) + '\n', {
    flag: 'wx',
    mode: 0o600
  })
  return receipt
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2)
  if (![4, 6].includes(args.length))
    throw new Error(
      'node stage-catalogs.mjs <launch> <public> <pin> <app> [<approved-sha256> <new-stage>]'
    )
  console.log(JSON.stringify(prepareCatalogs(...args), null, 2))
}
