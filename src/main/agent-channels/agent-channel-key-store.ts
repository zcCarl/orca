import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import { isRecord } from '../../shared/agent-channels/agent-channel-types'

// One encrypted file holds every channel key as JSON, so keys never enter settings or the renderer.
const store = createEncryptedApiKeyFileStore({
  fileName: 'agent-channel-keys.enc',
  envelopePrefix: 'orca-agent-channel-keys:v1:',
  providerLabel: 'Custom channel',
  logScope: 'agent-channels'
})

let writing = Promise.resolve()
function mutateKeys(action: () => Promise<void>): Promise<void> {
  const next = writing.catch(() => undefined).then(action)
  writing = next
  return next
}

async function readAll(): Promise<Record<string, string>> {
  const raw = await store.read()
  const parsed: unknown = raw ? JSON.parse(raw) : {}
  if (!isRecord(parsed) || Object.values(parsed).some((key) => typeof key !== 'string')) {
    throw new Error('Saved channel keys could not be read. The original file has been preserved.')
  }
  return Object.fromEntries(
    Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
  )
}

async function writeAll(keys: Record<string, string>): Promise<void> {
  await (Object.keys(keys).length === 0 ? store.clear() : store.save(JSON.stringify(keys)))
}

export async function readAgentChannelKey(id: string): Promise<string | null> {
  await writing.catch(() => undefined)
  return (await readAll())[id] ?? null
}

export async function agentChannelKeyIds(): Promise<Set<string>> {
  await writing.catch(() => undefined)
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
  await mutateKeys(async () => writeAll({ ...(await readAll()), [id]: trimmed }))
}

/** Drops keys for removed channels too, when given the ids still saved. */
export async function clearAgentChannelKeys(
  ids: readonly string[] | null,
  keep?: Set<string>
): Promise<void> {
  if (ids?.length === 0 && !keep) {
    return
  }
  await mutateKeys(async () => {
    const current = { ...(await readAll()) }
    for (const id of Object.keys(current)) {
      if ((ids && ids.includes(id)) || (keep && !keep.has(id))) {
        delete current[id]
      }
    }
    await writeAll(current)
  })
}
