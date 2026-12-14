import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const output = fileURLToPath(new URL('./dist/', import.meta.url))
const parser = require.resolve('tldts')
const core = require.resolve('tldts-core', { paths: [dirname(parser)] })
const version = JSON.parse(readFileSync(new URL('../../../package.json', import.meta.url)))
  .devDependencies.tldts
const notices = [parser, core].map((entry) => {
  const dir = join(dirname(entry), '../..')
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json')))
  if (pkg.version !== version) {
    throw new Error('Unexpected public suffix dependency version')
  }
  return `${pkg.name} ${pkg.version}\n${readFileSync(join(dir, 'LICENSE'), 'utf8')}`
})
mkdirSync(output, { recursive: true })
copyFileSync(join(dirname(parser), '../index.cjs.min.js'), join(output, 'site-parser.cjs'))
writeFileSync(join(output, 'site-parser.LICENSE'), notices.join('\n'))
console.log('Packaged offline registration check:', version)
