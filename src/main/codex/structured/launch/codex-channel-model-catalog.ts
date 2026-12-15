import { createHash } from 'node:crypto'
import { mkdir, rename, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { withCliRuntimeOnPathAsync } from '../../../../shared/shell/command-resolution/node-cli-command-async-resolution'

const CHANNEL_PROVIDER = 'model_provider="orca_channel"'
const CONFIG_OPTIONS = new Set(['-c', '--config', '--enable', '--disable'])
const OTHER_VALUE_OPTIONS = new Set(['-m', '--model', '--local-provider'])
const CATALOG_TIMEOUT_MS = 15_000
const catalogs = new Map<string, Promise<string | null>>()

type CatalogLaunch = {
  command: string
  prefixArgs: readonly string[]
  args: readonly string[]
  codexHome: string
  environment: NodeJS.ProcessEnv | undefined
}

/** Responses-lite moves tools into `input`, which compatible channel gateways can't call; send the standard shape. */
export async function codexChannelModelCatalogArgs(launch: CatalogLaunch): Promise<string[]> {
  if (!launch.args.includes(CHANNEL_PROVIDER)) {
    return []
  }
  const configArgs = codexConfigArgs(launch.args)
  const key = createHash('sha256')
    .update(
      JSON.stringify([
        launch.command,
        launch.prefixArgs,
        configArgs,
        launch.codexHome,
        await fingerprint(launch.command),
        await fingerprint(join(launch.codexHome, 'config.toml')),
        await fingerprint(join(launch.codexHome, 'models_cache.json'))
      ])
    )
    .digest('hex')
    .slice(0, 24)
  let catalog = catalogs.get(key)
  if (!catalog) {
    catalog = writeStandardCatalog(launch, configArgs, key).catch((error: unknown) => {
      console.warn('[codex] channel model catalog unavailable', error)
      return null
    })
    catalogs.set(key, catalog)
  }
  const path = await catalog
  return path ? ['-c', `model_catalog_json=${JSON.stringify(path)}`] : []
}

async function writeStandardCatalog(
  launch: CatalogLaunch,
  configArgs: string[],
  key: string
): Promise<string | null> {
  const result = await runProcess({
    program: launch.command,
    args: [...launch.prefixArgs, ...configArgs, 'debug', 'models'],
    env: await withCliRuntimeOnPathAsync(launch.command, {
      ...launch.environment,
      CODEX_HOME: launch.codexHome
    }),
    timeoutMs: CATALOG_TIMEOUT_MS,
    maxOutputBytes: 32 * 1024 * 1024,
    terminationBarrier: true
  })
  if (result.code !== 0 || result.outputTruncated) {
    return null
  }
  const catalog = withoutResponsesLite(JSON.parse(result.stdout))
  if (!catalog) {
    return null
  }
  const dir = join(getAppEnvironment().getPath('userData'), 'codex-channel-model-catalogs')
  await mkdir(dir, { recursive: true })
  const path = join(dir, `${key}.json`)
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(catalog), { mode: 0o600 })
  await rename(temp, path)
  return path
}

/** The catalog with every lite model switched off, or null when nothing would change. */
export function withoutResponsesLite(catalog: unknown): { models: unknown[] } | null {
  if (!isRecord(catalog) || !Array.isArray(catalog.models)) {
    return null
  }
  let changed = false
  const models = catalog.models.map((model: unknown) => {
    if (!isRecord(model) || model.use_responses_lite !== true) {
      return model
    }
    changed = true
    return { ...model, use_responses_lite: false }
  })
  return changed ? { ...catalog, models } : null
}

function codexConfigArgs(args: readonly string[]): string[] {
  const kept: string[] = []
  for (let index = 0; index < args.length; index += 1) {
    const token = args[index]!
    const option = token.startsWith('--') ? token.split('=', 1)[0]! : token.slice(0, 2)
    if (!CONFIG_OPTIONS.has(option)) {
      index += OTHER_VALUE_OPTIONS.has(option) && token === option ? 1 : 0
      continue
    }
    kept.push(token)
    if (token === option && index + 1 < args.length) {
      kept.push(args[++index]!)
    }
  }
  return kept
}

async function fingerprint(path: string): Promise<string | null> {
  const info = await stat(path).catch(() => null)
  return info ? `${info.size}:${info.mtimeMs}` : null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
