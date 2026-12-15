const { lstatSync, readFileSync, realpathSync, renameSync, writeFileSync } = require('node:fs')
const { join, resolve } = require('node:path')
const {
  hashPackagedPluginTree,
  verifyPackagedPluginResources
} = require('./verify-packaged-plugin-resources.cjs')

const launchSource = resolve(__dirname, '../../../../resources/plugins/launch')
const indexName = 'bundled-plugins.json'
const marketplaceName = 'orca-marketplace.json'
const manifestName = 'orca-plugin.json'

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function replaceJson(path, value) {
  // Replace the directory entry rather than mutating an electron-builder hard link.
  const temp = `${path}.private.tmp`
  writeFileSync(temp, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx' })
  renameSync(temp, path)
}

function preparePrivatePluginResources(resourcesDir, origin) {
  const url = new URL(origin)
  if (
    url.protocol !== 'https:' ||
    url.origin !== origin ||
    url.hostname.endsWith('.') ||
    /(^|\.)(?:onorca|orca)\.dev$/i.test(url.hostname)
  ) {
    throw new Error('Invalid private plugin distribution origin')
  }
  const root = join(resourcesDir, 'plugins', 'launch')
  if (realpathSync(root) === realpathSync(launchSource) || !lstatSync(root).isDirectory()) {
    throw new Error('Expected an isolated packaged plugin directory')
  }
  if (hashPackagedPluginTree(root) !== hashPackagedPluginTree(launchSource)) {
    throw new Error('Packaged launch resources differ from reviewed source')
  }
  verifyPackagedPluginResources(resourcesDir)
  const index = readJson(join(root, indexName))
  const marketplace = readJson(join(root, marketplaceName))
  marketplace.name = 'Orca Private Plugins'
  marketplace.owner = 'catalog'
  for (const plugin of marketplace.plugins) {
    if (
      plugin.id !== 'stablyai.orca-multipass-recipes' ||
      plugin.source.kind !== 'git' ||
      plugin.source.url !== 'https://github.com/stablyai/orca-multipass-recipes.git'
    ) {
      throw new Error('Unmapped private launch marketplace source')
    }
    const dir = join(root, plugin.id)
    const manifest = readJson(join(dir, manifestName))
    if (
      `${manifest.publisher}.${manifest.id}` !== plugin.id ||
      `v${manifest.version}` !== plugin.source.ref
    ) {
      throw new Error('Unexpected launch marketplace identity or version')
    }
    // A private mirror cannot claim the upstream reserved publisher or orca- prefix.
    manifest.publisher = 'instance'
    manifest.id = 'multipass-recipes'
    plugin.id = `${manifest.publisher}.${manifest.id}`
    plugin.source.url = `${origin}/instance/multipass-recipes.git`
    plugin.categories = plugin.categories.filter((category) => category !== 'official')
    manifest.repository = plugin.source.url
    replaceJson(join(dir, manifestName), manifest)
    renameSync(dir, join(root, plugin.id))
  }
  for (const entry of index.plugins) {
    if (entry.path !== entry.pluginKey || !/^stablyai\.orca-[a-z0-9-]+$/.test(entry.path)) {
      throw new Error('Unexpected private bundled plugin path')
    }
    const dir = join(root, entry.path)
    const manifest = readJson(join(dir, manifestName))
    delete manifest.repository
    replaceJson(join(dir, manifestName), manifest)
    entry.contentHash = hashPackagedPluginTree(dir)
  }
  replaceJson(join(root, marketplaceName), marketplace)
  replaceJson(join(root, indexName), index)
  verifyPackagedPluginResources(resourcesDir)
}

module.exports = { preparePrivatePluginResources }
