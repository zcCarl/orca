import { build } from 'vite'
import tailwind from '@tailwindcss/vite'
import { fileURLToPath } from 'node:url'

const local = (target) => fileURLToPath(new URL(target, import.meta.url))
await build({
  root: local('.'),
  configFile: false,
  envDir: false,
  publicDir: false,
  plugins: [tailwind()],
  resolve: { alias: { '@': local('../../../src/renderer/src') } },
  build: { assetsInlineLimit: 0, sourcemap: false }
})
