import { agentChannelLaunchArgs } from '../../shared/agent-channels/agent-channel-launch'
import { agentChannelModelId } from '../../shared/agent-channels/agent-channel-model-selection'
import { structuredAgentLaunchEnv } from '../runtime/agent-session/environment/structured-agent-launch-env'
import { codexStructuredLaunchArgs } from '../codex/structured/launch/codex-structured-launch-args'
import { afterEach, describe, expect, it } from 'vitest'
import { AgentChannelRelay } from './agent-channel-relay'
import {
  agentChannelRelayEnv,
  mapAgentChannelModel,
  type AgentChannelSettings
} from '../../shared/agent-channels/agent-channel-types'

const TOKEN = 'local-relay-token-0123456789'
const PORT = 15791

function settings(): AgentChannelSettings {
  return {
    agentChannels: [
      { id: 'a', name: 'A', protocol: 'anthropic', baseUrl: 'https://a.test', enabled: true },
      {
        id: 'b',
        name: 'B',
        protocol: 'anthropic',
        baseUrl: 'https://b.test/v1',
        enabled: true,
        authStyle: 'x-api-key',
        modelMap: { 'claude-x': 'relay-x' }
      }
    ],
    agentChannelRelay: {
      enabled: true,
      port: PORT,
      token: TOKEN,
      mode: 'failover',
      pinned: {},
      cooldownSeconds: 60
    }
  }
}

const sse = [
  'event: message_start',
  'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":5,"output_tokens":1}}}',
  '',
  'event: message_delta',
  'data: {"type":"message_delta","usage":{"output_tokens":7}}',
  '',
  ''
].join('\n')

let relay: AgentChannelRelay | null = null
afterEach(async () => {
  await relay?.stop()
  relay = null
})

function post(token: string): Promise<Response> {
  return fetch(`http://127.0.0.1:${PORT}/anthropic/v1/messages`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ model: 'claude-x', stream: true })
  })
}

describe('mapAgentChannelModel', () => {
  it('maps Claude families to role models, falls back to main, and lets exact mappings win', () => {
    const channel = {
      models: { main: 'glm-main', haiku: 'glm-fast' },
      modelMap: { 'claude-sonnet-5-5': 'exact-sonnet' }
    }
    expect(mapAgentChannelModel('claude-haiku-5-5', channel)).toBe('glm-fast')
    expect(mapAgentChannelModel('claude-opus-5-5', channel)).toBe('glm-main')
    expect(mapAgentChannelModel('claude-sonnet-5-5', channel)).toBe('exact-sonnet')
    expect(mapAgentChannelModel('gpt-6', { models: { main: 'relay-gpt' } })).toBe('gpt-6')
    expect(mapAgentChannelModel('claude-haiku-5-5', {})).toBe('claude-haiku-5-5')
  })
})

describe('agentChannelRelayEnv', () => {
  it('routes an agent through the relay unless it is switched to its official account', () => {
    const routed = settings()
    expect(agentChannelRelayEnv('claude', routed, false)).toEqual({
      ANTHROPIC_BASE_URL: `http://127.0.0.1:${PORT}/anthropic`,
      ANTHROPIC_AUTH_TOKEN: TOKEN,
      ANTHROPIC_API_KEY: TOKEN,
      CLAUDE_CODE_OAUTH_TOKEN: ''
    })
    const official = settings()
    official.agentChannelRelay = { ...official.agentChannelRelay!, official: ['anthropic'] }
    expect(agentChannelRelayEnv('claude', official, false)).toEqual({})
    expect(agentChannelRelayEnv('claude', routed, true)).toEqual({})
  })
})

describe('AgentChannelRelay', () => {
  it('pins a named route and never sends its request or credentials to a fallback channel', async () => {
    const calls: { url: string; key: string | null }[] = []
    relay = new AgentChannelRelay({
      fetch: async (url, init) => {
        calls.push({ url, key: new Headers(init.headers).get('x-api-key') })
        return new Response('unavailable', { status: 503 })
      },
      readKey: async (id) => `key-${id}`,
      keyIds: async () => new Set(['a', 'b'])
    })
    const configured = settings()
    configured.agentChannelRelay!.official = ['anthropic']
    await relay.apply(configured)
    const env = agentChannelRelayEnv(
      'claude',
      configured,
      false,
      agentChannelModelId('b', 'claude-x')
    )
    expect(env.ANTHROPIC_BASE_URL).toBe(`http://127.0.0.1:${PORT}/anthropic/channel/b`)
    const response = await fetch(`${env.ANTHROPIC_BASE_URL}/v1/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${TOKEN}` },
      body: '{}'
    })
    expect(response.status).toBe(503)
    await response.text()
    expect(calls).toEqual([{ url: 'https://b.test/v1/messages', key: 'key-b' }])
    const missing = await fetch(`http://127.0.0.1:${PORT}/anthropic/channel/deleted/v1/models`, {
      headers: { authorization: `Bearer ${TOKEN}` }
    })
    expect(missing.status).toBe(503)
    await missing.text()
    expect(calls).toHaveLength(1)
    expect(
      agentChannelRelayEnv('claude', configured, false, agentChannelModelId(null, 'claude-x'))
    ).toEqual({})
  })
  it('rejects requests without the local token and never calls upstream', async () => {
    const calls: string[] = []
    relay = new AgentChannelRelay({
      fetch: async (url) => {
        calls.push(url)
        return new Response('{}')
      },
      readKey: async (id) => `key-${id}`,
      keyIds: async () => new Set(['a', 'b'])
    })
    await relay.apply(settings())
    const response = await post('wrong-token-0123456789abc')
    expect(response.status).toBe(401)
    expect(calls).toEqual([])
  })

  it('fails over on 5xx, swaps upstream auth and model, counts usage, then skips the cooling channel', async () => {
    let now = 1_000_000
    const calls: { url: string; headers: Record<string, string>; body: string }[] = []
    relay = new AgentChannelRelay({
      now: () => now,
      fetch: async (url, init) => {
        calls.push({
          url,
          headers: Object.fromEntries(new Headers(init.headers).entries()),
          body: init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : ''
        })
        return url.startsWith('https://a.test')
          ? new Response('overloaded', { status: 529 })
          : new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
      },
      readKey: async (id) => `key-${id}`,
      keyIds: async () => new Set(['a', 'b'])
    })
    await relay.apply(settings())

    const response = await post(TOKEN)
    expect(response.status).toBe(200)
    expect(await response.text()).toBe(sse)

    expect(calls.map((c) => c.url)).toEqual([
      'https://a.test/v1/messages',
      'https://b.test/v1/messages'
    ])
    expect(calls[0].headers['x-api-key']).toBe('key-a')
    expect(calls[0].headers.authorization).toBe('Bearer key-a')
    expect(calls[1].headers['x-api-key']).toBe('key-b')
    expect(calls[1].headers.authorization).toBeUndefined()
    expect(JSON.parse(calls[1].body).model).toBe('relay-x')
    expect(JSON.stringify(calls)).not.toContain(TOKEN)

    const status = await relay.status()
    expect(status.channels.a.cooldownUntil).toBe(now + 60_000)
    expect(status.channels.a.stats.failures).toBe(1)
    expect(status.channels.b.stats).toMatchObject({
      successes: 1,
      failovers: 1,
      inputTokens: 15,
      outputTokens: 7
    })
    expect(status.lastServed.anthropic).toBe('b')

    calls.length = 0
    await (await post(TOKEN)).text()
    expect(calls.map((c) => c.url)).toEqual(['https://b.test/v1/messages'])

    now += 61_000
    calls.length = 0
    await (await post(TOKEN)).text()
    expect(calls[0].url).toBe('https://a.test/v1/messages')
  })
})

it('routes a selected Codex model through Responses with channel auth despite account overrides', async () => {
  const configured = settings()
  configured.agentChannels = [
    {
      id: 'codex',
      name: 'Codex test',
      protocol: 'openai',
      enabled: true,
      baseUrl: 'https://channel.test/v1',
      models: { main: 'default-model' }
    }
  ]
  const env = structuredAgentLaunchEnv('codex', configured, {
    OPENAI_API_KEY: 'account-key',
    OPENAI_BASE_URL: 'https://account.test'
  })
  const args = codexStructuredLaunchArgs(agentChannelLaunchArgs('codex', configured))
  expect(args).toContain('model_provider="orca_channel"')
  expect(args).toContain('model_providers.orca_channel.requires_openai_auth=false')
  let upstream: { url: string; auth: string | null; model: string } | undefined
  relay = new AgentChannelRelay({
    fetch: async (url, init) => {
      const body =
        init.body instanceof Uint8Array ? new TextDecoder().decode(init.body) : String(init.body)
      upstream = {
        url,
        auth: new Headers(init.headers).get('authorization'),
        model: JSON.parse(body).model
      }
      return Response.json({ id: 'response', output: [] })
    },
    readKey: async () => 'upstream-key',
    keyIds: async () => new Set(['codex'])
  })
  await relay.apply(configured)
  const response = await fetch(`${env.OPENAI_BASE_URL}/responses`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.OPENAI_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'selected-model', input: 'hello' })
  })
  expect(response.status).toBe(200)
  await response.text()
  expect(upstream).toEqual({
    url: 'https://channel.test/v1/responses',
    auth: 'Bearer upstream-key',
    model: 'selected-model'
  })
})
