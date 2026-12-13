import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { isCodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { readRecord, readString } from '../../app-server/codex-item-field-readers'
import { codexThreadIsActive } from '../../app-server/codex-structured-thread-facts'

type Connection = Pick<CodexAppServerConnection, 'request'>

export function incompatibleCodexProvider(error: unknown, requested?: string): string | null {
  if (
    !isCodexAppServerRequestError(error) ||
    error.method !== 'thread/resume' ||
    error.code !== -32600
  ) {
    return null
  }
  const data = readRecord(error.data)
  const message = (error.providerDiagnostic?.text ?? error.message).replace(
    /^codex app-server thread\/resume failed: /,
    ''
  )
  const change =
    /^(?:failed to load configuration: )?Cannot change this thread's model provider from `([^`]+)` to `([^`]+)` on resume\.?$/.exec(
      message
    )
  if (change) {
    return change[2] === requested && change[1] !== requested ? change[1]! : null
  }
  const missing =
    data.type === 'modelProviderNotConfigured'
      ? readString(data, 'modelProvider')
      : /^This chat uses model provider “([^”]+)”, which is no longer configured\. Restore this provider’s configuration to continue\.$/.exec(
          message
        )?.[1]
  // Removing the last Orca channel leaves the launch unqualified. Respect Codex's own default.
  return missing &&
    missing !== requested &&
    (requested || missing === 'orca_channel' || missing === 'custom')
    ? missing
    : null
}

export function checkCodexProvider(reply: unknown, requested?: string): void {
  const result = readRecord(reply)
  const thread = readRecord(result.thread)
  if (
    requested &&
    [result.modelProvider, thread.modelProvider].some(
      (value) => value != null && value !== requested
    )
  ) {
    throw new Error('Codex opened the thread on a different model provider')
  }
}

/** Reattach only to collect existing work. The kept process can still point at another relay URL. */
export async function keptCodexRouteChanged(
  connection: Connection,
  launch: { cwd: string; modelProvider?: string; env?: Record<string, string> },
  actual: unknown
): Promise<boolean> {
  if (launch.modelProvider !== 'orca_channel') {
    return launch.modelProvider ? actual !== launch.modelProvider : actual === 'orca_channel'
  }
  const expected = launch.env?.OPENAI_BASE_URL
  if (!expected || actual !== 'orca_channel') {
    return true
  }
  const reply = await connection
    .request('config/read', { cwd: launch.cwd }, { timeoutMs: 3000 })
    .catch(() => null)
  const config = readRecord(readRecord(reply).config)
  const providers = readRecord(config.model_providers)
  return readRecord(providers.orca_channel).base_url !== expected
}

/** Forking preserves Codex's compacted context and roles without submitting historical prompts. */
export async function continueCodexThread(
  connection: Connection,
  params: { threadId: string; modelProvider?: string; cwd: string },
  previous: string,
  timeoutMs: number | null | undefined,
  signal?: AbortSignal
): Promise<unknown> {
  const request = async (method: string, input: Record<string, unknown>) => {
    throwIfSignalAborted(signal)
    const reply = await connection.request(method, input, { timeoutMs })
    throwIfSignalAborted(signal)
    return readRecord(reply)
  }
  const latest = async (threadId: string) => {
    const page = await request('thread/turns/list', {
      threadId,
      limit: 1,
      sortDirection: 'desc',
      itemsView: 'summary'
    })
    const turn = readRecord(Array.isArray(page.data) ? page.data[0] : null)
    if (
      !readString(turn, 'id') ||
      !['completed', 'interrupted', 'failed'].includes(String(turn.status))
    ) {
      throw new Error('Codex could not confirm a settled conversation to continue')
    }
    return turn.id
  }
  let provider = params.modelProvider
  if (!provider) {
    const { config } = await request('config/read', { cwd: params.cwd })
    const configured = readRecord(config).model_provider
    provider =
      configured === null ? 'openai' : typeof configured === 'string' ? configured : undefined
    if (!provider || provider === previous) {
      throw new Error('Codex could not resolve a new default model provider')
    }
  }
  const lastTurn = await latest(params.threadId)
  const fork = await request('thread/fork', {
    ...params,
    modelProvider: provider,
    threadSource: 'user',
    excludeTurns: true,
    deferGoalContinuation: true
  })
  const thread = readRecord(fork.thread)
  const id = readString(thread, 'id')
  checkCodexProvider(fork, provider)
  if (
    !id ||
    id === params.threadId ||
    thread.forkedFromId !== params.threadId ||
    (fork.modelProvider ?? thread.modelProvider) !== provider ||
    thread.ephemeral === true ||
    codexThreadIsActive(thread) ||
    (await latest(id)) !== lastTurn
  ) {
    throw new Error('Codex could not confirm the continuation of the saved conversation')
  }
  return fork
}
