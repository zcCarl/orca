import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { emptyAgentChannelStats } from '../../../../../../shared/agent-channels/agent-channel-status'
import type { AgentChannelRelayStatus } from '../../../../../../shared/agent-channels/agent-channel-status'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AgentChannelsSection } from './AgentChannelsSection'
import { AgentChannelEditor } from './AgentChannelEditor'

const settings = {
  ...getDefaultSettings('/home/fixture'),
  agentChannels: [
    {
      id: 'primary',
      name: 'Relay A',
      protocol: 'anthropic' as const,
      baseUrl: 'https://relay-a.example.com',
      enabled: true
    },
    {
      id: 'backup',
      name: 'Relay B',
      protocol: 'anthropic' as const,
      baseUrl: 'https://relay-b.example.com',
      enabled: true
    },
    {
      id: 'codex',
      name: 'OpenAI relay',
      protocol: 'openai' as const,
      baseUrl: 'https://relay-c.example.com/v1',
      enabled: true
    }
  ],
  agentChannelRelay: {
    enabled: true,
    port: 15721,
    token: 'fixture-token-0123456789',
    mode: 'failover' as const,
    pinned: { anthropic: 'primary' },
    cooldownSeconds: 60
  }
}

const status: AgentChannelRelayStatus = {
  running: true,
  port: 15721,
  lastServed: { anthropic: 'backup' },
  channels: {
    primary: {
      hasKey: true,
      cooldownUntil: 4_102_444_800_000,
      stats: {
        ...emptyAgentChannelStats(),
        requests: 12,
        successes: 9,
        failures: 3,
        inputTokens: 184_000,
        outputTokens: 12_400,
        totalLatencyMs: 4_500,
        lastError: 'HTTP 529: overloaded'
      }
    },
    backup: {
      hasKey: true,
      stats: {
        ...emptyAgentChannelStats(),
        requests: 3,
        successes: 3,
        failovers: 3,
        inputTokens: 51_000,
        outputTokens: 3_900,
        totalLatencyMs: 1_200
      },
      health: { ok: true, status: 200, latencyMs: 142, checkedAt: 0 }
    },
    codex: { hasKey: false, stats: emptyAgentChannelStats() }
  }
}

export const section = defineFixture({
  width: 760,
  setup: () => {
    Object.assign(window.api, {
      agentChannels: {
        getStatus: async () => status,
        saveKey: async () => status,
        clearKey: async () => status,
        test: async () => status,
        resetStats: async () => status
      }
    })
  },
  render: () => <AgentChannelsSection settings={settings} updateSettings={() => {}} />
})

export const editor = defineFixture({
  width: 640,
  render: () => (
    <AgentChannelEditor
      channel={settings.agentChannels[0]}
      hasKey
      onSave={async () => {}}
      onCancel={() => {}}
    />
  )
})
