import type { StructuredAgentSessionDispatchInput } from '../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'
import { expect, it } from 'vitest'
import { createAgentChannelSessionAdapter } from './agent-channel-session-adapter'
import type {
  StructuredAgentAdapterContext,
  StructuredAgentRuntimeAdapter
} from '../runtime/agent-session/installation/structured-agent-runtime-registration-types'
import type { StructuredAgentSessionAcquireInput } from '../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import {
  agentChannelRelayEnv,
  type AgentChannelSettings
} from '../../shared/agent-channels/agent-channel-types'

it.each(['codex', 'claude'] as const)(
  'keeps %s immutable choices on their acquired channel and requires a restart across channels',
  async (agent) => {
    const protocol = agent === 'codex' ? 'openai' : 'anthropic'
    const settings: AgentChannelSettings = {
      agentChannels: ['a', 'b'].map((id) => ({
        id,
        name: id,
        protocol,
        baseUrl: `https://${id}.test`,
        enabled: true
      })),
      agentChannelRelay: {
        enabled: true,
        port: 15721,
        token: 'fixture-relay-token',
        mode: 'failover',
        pinned: {},
        cooldownSeconds: 0
      }
    }
    let environment: Record<string, string> = {}
    let nativeModel: string | undefined
    let dispatched = 0
    const adapter = createAgentChannelSessionAdapter(
      agent,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only record lookup and settings are used by this adapter boundary.
      {
        deps: { resolveAgentCommandSettings: () => settings },
        store: { getRecord: () => ({ options: { model: 'orca-channel:b:same-model' } }) },
        deliverLifecycle: () => {}
      } as unknown as StructuredAgentAdapterContext,
      () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: This provider implements every operation exercised by the routing invariant.
        ({
          acquire: async (input: StructuredAgentSessionAcquireInput) => {
            environment = agentChannelRelayEnv(
              agent,
              settings,
              false,
              input.channelSelection?.model
            )
            nativeModel = input.options?.model
            return { acquisitionGeneration: 'fixture', process: {} }
          },
          open: async () => ({ reportedOptions: { model: nativeModel } }),
          dispatch: async (input: StructuredAgentSessionDispatchInput) => {
            dispatched++
            return { state: 'admitted', ranOptions: input.executionOptions }
          },
          canSetOptionWhileIdle: () => true,
          closeAll: async () => {}
        }) as unknown as StructuredAgentRuntimeAdapter
    )
    const acquire = (model: string, fence: number) =>
      adapter.acquire({
        identity: {
          sessionId: 'session',
          workspaceId: 'folder',
          hostId: 'remote-host',
          agent,
          providerHandle: null
        },
        fence,
        spawnToken: 'token',
        options: { model }
      })
    const send = (model: string) =>
      adapter.dispatch({
        sessionId: 'session',
        fence: 1,
        clientMessageId: 'message',
        body: { kind: 'message', role: 'user', blocks: [] },
        executionOptions: { model }
      })
    await acquire('orca-channel:a:same-model', 1)
    expect(nativeModel).toBe('same-model')
    expect(environment[agent === 'codex' ? 'OPENAI_BASE_URL' : 'ANTHROPIC_BASE_URL']).toContain(
      '/channel/a'
    )
    const next = {
      sessionId: 'session',
      fence: 1,
      executionOptions: { model: 'orca-channel:b:same-model' }
    }
    expect(adapter.requiresModelTransitionRestart?.(next)).toBe(true)
    expect(
      adapter.canSetOptionWhileIdle?.({
        sessionId: 'session',
        fence: 1,
        key: 'model',
        value: 'orca-channel:b:same-model'
      })
    ).toBe(false)
    await expect(send('orca-channel:b:same-model')).rejects.toThrow('needs a new connection')
    expect(dispatched).toBe(0)
    expect(await send('orca-channel:a:same-model')).toEqual({
      state: 'admitted',
      ranOptions: { model: 'orca-channel:a:same-model' }
    })
    await acquire('orca-channel:b:same-model', 2)
    if (agent === 'codex') {
      const defaults = { sessionId: 'session', fence: 2, executionOptions: {} }
      expect(adapter.requiresModelTransitionRestart?.(defaults)).toBe(true)
      settings.agentChannelRelay!.pinned.openai = 'b'
      expect(adapter.requiresModelTransitionRestart?.(defaults)).toBe(true)
    }
    expect(environment[agent === 'codex' ? 'OPENAI_BASE_URL' : 'ANTHROPIC_BASE_URL']).toContain(
      '/channel/b'
    )
    expect(adapter.requiresModelTransitionRestart?.({ ...next, fence: 2 })).toBe(false)
    expect(
      adapter.requiresModelTransitionRestart?.({
        ...next,
        fence: 2,
        executionOptions: { model: 'orca-channel::same-model' }
      })
    ).toBe(true)
    await acquire('same-model', 3)
    const endpoint = agent === 'codex' ? 'OPENAI_BASE_URL' : 'ANTHROPIC_BASE_URL'
    expect(environment[endpoint]).toBe(
      agent === 'codex' ? 'http://127.0.0.1:15721/openai/v1' : 'http://127.0.0.1:15721/anthropic'
    )
    settings.agentChannelRelay!.pinned[protocol] = 'a'
    expect(
      adapter.requiresModelTransitionRestart?.({
        ...next,
        fence: 3,
        executionOptions: { model: 'same-model' }
      })
    ).toBe(false)
    expect(await send('same-model')).toMatchObject({
      ranOptions: { model: 'orca-channel:%40orca-preferred:same-model' }
    })
    await acquire('orca-channel::same-model', 4)
    expect(environment).toEqual({})
    expect(await send('orca-channel::same-model')).toEqual({
      state: 'admitted',
      ranOptions: { model: 'orca-channel::same-model' }
    })
  }
)
