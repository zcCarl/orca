import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'
const local = (name) => fileURLToPath(new URL(name, import.meta.url))
const result = await build({
  entryPoints: [local('./package-codec.ts')],
  outfile: local('../../apps/private-api/bundled/codec.cjs'),
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  bundle: true,
  metafile: true,
  legalComments: 'eof'
})
console.log(
  'Packaged archive validation and Markdown codec:',
  Object.keys(result.metafile.inputs).length,
  'modules'
)
