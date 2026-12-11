import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import { isRecord } from '../../shared/agent-channels/agent-channel-types'

// One encrypted file holds every channel key as JSON, so keys never enter settings or the renderer.
const store = createEncryptedApiKeyFileStore({
  fileName: 'agent-channel-keys.enc',
  envelopePrefix: 'orca-agent-channel-keys:v1:',
  providerLabel: 'Custom channel',
  logScope: 'agent-channels'
})

let cache: Record<string, string> | null = null

async function readAll(): Promise<Record<string, string>> {
  if (cache) {
    return cache
  }
  let parsed: unknown = {}
  try {
    const raw = await store.read()
    parsed = raw ? JSON.parse(raw) : {}
  } catch (error) {
    // Sealed by another Orca profile or machine: those keys cannot be used here, so start empty and let a re-save overwrite.
    console.warn('[agent-channels] saved channel keys are unreadable here', error)
    parsed = {}
  }
  const entries = isRecord(parsed)
    ? Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string')
    : []
  cache = Object.fromEntries(entries)
  return cache
}

async function writeAll(keys: Record<string, string>): Promise<void> {
  cache = null
  await (Object.keys(keys).length === 0 ? store.clear() : store.save(JSON.stringify(keys)))
  cache = keys
}

export async function readAgentChannelKey(id: string): Promise<string | null> {
  return (await readAll())[id] ?? null
}

export async function agentChannelKeyIds(): Promise<Set<string>> {
  return new Set(Object.keys(await readAll()))
}

export async function saveAgentChannelKey(id: string, key: unknown): Promise<void> {
  if (typeof id !== 'string' || !id || typeof key !== 'string') {
    throw new Error('Channel key must be a string')
  }
  const trimmed = key.trim()
  if (!trimmed || /[\r\n]/.test(trimmed)) {
    throw new Error('Channel key must be a single non-empty line')
  }
  await writeAll({ ...(await readAll()), [id]: trimmed })
}

/** Drops keys for removed channels too, when given the ids still saved. */
export async function clearAgentChannelKeys(
  ids: readonly string[] | null,
  keep?: Set<string>
): Promise<void> {
  const current = { ...(await readAll()) }
  for (const id of Object.keys(current)) {
    if ((ids && ids.includes(id)) || (keep && !keep.has(id))) {
      delete current[id]
    }
  }
  await writeAll(current)
}
