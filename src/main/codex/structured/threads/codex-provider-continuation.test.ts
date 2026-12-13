import { expect, it } from 'vitest'
import { CodexAppServerRequestError } from '../../app-server/codex-app-server-request-error'
import { chat, THREAD, turn } from './codex-thread-catch-up-contract-test-fixture'
import { openCodexThread } from './codex-structured-thread-open'
import { keptCodexRouteChanged } from './codex-provider-continuation'

it('distinguishes kept servers even when both channels use the same model provider', async () => {
  const connection = {
    request: async () => ({
      config: { model_providers: { orca_channel: { base_url: 'http://localhost/channel/a/v1' } } }
    })
  }
  const launch = {
    cwd: '/work',
    modelProvider: 'orca_channel',
    env: { OPENAI_BASE_URL: 'http://localhost/channel/b/v1' }
  }
  expect(await keptCodexRouteChanged(connection, launch, 'orca_channel')).toBe(true)
  launch.env.OPENAI_BASE_URL = 'http://localhost/channel/a/v1'
  expect(await keptCodexRouteChanged(connection, launch, 'orca_channel')).toBe(false)
})

it('leaves the old handle resumable when an open is cancelled after fork and before verification', async () => {
  const controller = new AbortController()
  const connection = {
    async request(method: string) {
      if (method === 'thread/resume') {
        throw new CodexAppServerRequestError(method, -32600, 'unconfigured', undefined, {
          type: 'modelProviderNotConfigured',
          modelProvider: 'orca_channel'
        })
      }
      if (method === 'thread/turns/list') {
        return { data: [{ id: 'one', status: 'completed' }] }
      }
      controller.abort(new Error('stopped'))
      return { thread: { id: 'fork', forkedFromId: 'parent', modelProvider: 'openai' } }
    }
  }
  const launch = { cwd: '/work', resumeThreadId: 'parent', modelProvider: 'openai' }
  await expect(openCodexThread(connection, launch, null, controller.signal)).rejects.toThrow(
    'stopped'
  )
  await expect(openCodexThread(connection, launch, null)).resolves.toMatchObject({
    continuedFrom: 'parent',
    threadId: 'fork'
  })
})

it('repairs a missing answer across native forks without duplicating inherited rows after restart', async () => {
  const session = await chat({ now: 1_700_000_000_000 })
  const first = turn(1)
  await session.open([
    {
      ...first,
      items: [{ type: 'userMessage', id: 'u-1', content: [{ type: 'text', text: 'ask 1' }] }]
    }
  ])
  await session.reopen()
  await session.open([first, turn(2)], { threadId: 'fork-b', historyThreadIds: [THREAD] })
  await session.reopen()
  await session.open([first, turn(2), turn(3)], {
    threadId: 'fork-c',
    historyThreadIds: [THREAD, 'fork-b']
  })
  expect((await session.texts()).filter((text) => !text.startsWith('('))).toEqual([
    'user:ask 1',
    'assistant:answer 1',
    'user:ask 2',
    'assistant:answer 2',
    'user:ask 3',
    'assistant:answer 3'
  ])
})

it('never accepts another conversation, wrong provider or truncated history as a continuation', async () => {
  const refusal = new CodexAppServerRequestError(
    'thread/resume',
    -32600,
    "failed to load configuration: Cannot change this thread's model provider from `custom` to `openai` on resume."
  )
  const open = (forkedFromId: string, modelProvider: string, last: string, error = refusal) =>
    openCodexThread(
      {
        async request(method, params) {
          if (method === 'thread/resume') {
            throw error
          }
          if (method === 'thread/turns/list') {
            return {
              data: [{ id: params?.threadId === 'old' ? 'last' : last, status: 'completed' }]
            }
          }
          return { thread: { id: 'child', forkedFromId, modelProvider } }
        }
      },
      { cwd: '/work', resumeThreadId: 'old', modelProvider: 'openai' },
      null
    )
  await expect(open('old', 'openai', 'last')).resolves.toMatchObject({
    threadId: 'child',
    continuedFrom: 'old'
  })
  await expect(open('other', 'openai', 'last')).rejects.toThrow('continuation')
  await expect(open('old', 'custom', 'last')).rejects.toThrow('different model provider')
  await expect(open('old', 'openai', 'first')).rejects.toThrow('continuation')
  const unrelated = new CodexAppServerRequestError(
    'thread/resume',
    -32600,
    'failed to load configuration: invalid model provider'
  )
  await expect(open('old', 'openai', 'last', unrelated)).rejects.toBe(unrelated)
})
