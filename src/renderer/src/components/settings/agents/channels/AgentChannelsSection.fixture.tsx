import { getDefaultSettings } from '../../../../../../shared/orca-profiles/constants'
import { emptyAgentChannelStats } from '../../../../../../shared/agent-channels/agent-channel-status'
import type { AgentChannelRelayStatus } from '../../../../../../shared/agent-channels/agent-channel-status'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { AgentChannelsSection } from './AgentChannelsSection'
import { AgentChannelDialog } from './AgentChannelDialog'

const settings = {
  ...getDefaultSettings('/home/fixture'),
  agentChannels: [
    {
      id: 'primary',
      name: 'Relay A',
      protocol: 'anthropic' as const,
      baseUrl: 'https://relay-a.example.com',
      icon: 'deepseek',
      enabled: true
    },
    {
      id: 'backup',
      name: 'Relay B',
      protocol: 'anthropic' as const,
      baseUrl: 'https://relay-b.example.com',
      iconColor: '#6366F1',
      enabled: true
    },
    {
      id: 'codex',
      name: 'OpenAI relay',
      protocol: 'openai' as const,
      baseUrl: 'https://relay-c.example.com/v1',
      icon: 'openrouter',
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

const dialogApi = {
  agentChannels: {
    getStatus: async () => status,
    probeEndpoints: async (urls: string[]) =>
      urls.map((url, index) => ({ url, ok: index !== 2, status: 200, latencyMs: 80 + index * 95 })),
    listModels: async () => ['deepseek-chat', 'deepseek-flash', 'deepseek-reasoner']
  }
}

export const addDialog = defineFixture({
  width: 760,
  setup: () => {
    Object.assign(window.api, dialogApi)
  },
  render: () => (
    <AgentChannelDialog
      channel={{ id: 'new', name: '', protocol: 'anthropic', baseUrl: '', enabled: true }}
      isNew
      hasKey={false}
      onSave={async () => {}}
      onClose={() => {}}
    />
  ),
  interact: () => {
    // The dialog portals to <body>, outside the fixture frame.
    const chip = [...document.querySelectorAll('button')].find((b) => b.textContent === 'DeepSeek')
    chip?.click()
  }
})

export const editDialog = defineFixture({
  width: 760,
  setup: () => {
    Object.assign(window.api, dialogApi)
  },
  render: () => (
    <AgentChannelDialog
      channel={{
        ...settings.agentChannels[0],
        notes: 'Team account',
        websiteUrl: 'https://relay-a.example.com',
        icon: 'zhipu',
        models: { main: 'glm-5.3', haiku: 'glm-5.3-flash' }
      }}
      isNew={false}
      hasKey
      onSave={async () => {}}
      onClose={() => {}}
    />
  )
})
