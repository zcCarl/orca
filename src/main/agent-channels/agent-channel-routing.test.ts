import { expect, it } from 'vitest'
import { AgentChannelRelay } from './agent-channel-relay'
import {
  agentChannelRelayEnv,
  type AgentChannelSettings
} from '../../shared/agent-channels/agent-channel-types'
import {
  agentChannelModelId,
  PREFERRED_CHANNEL
} from '../../shared/agent-channels/agent-channel-model-selection'

function settings(preferred: string): AgentChannelSettings {
  return {
    agentChannels: ['main', 'fast'].map((id) => ({
      id,
      name: id,
      enabled: true,
      protocol: 'openai',
      baseUrl: `https://${id}.test`,
      models: { main: 'shared' }
    })),
    agentChannelRelay: {
      enabled: true,
      pinned: { openai: preferred },
      port: 15793,
      token: 'local-route-fixture',
      mode: 'failover',
      cooldownSeconds: 60
    }
  }
}

function post(channel: string, model = 'shared') {
  const env = agentChannelRelayEnv(
    'codex',
    settings('main'),
    false,
    agentChannelModelId(channel, model)
  )
  return fetch(`${env.OPENAI_BASE_URL}/responses`, {
    method: 'POST',
    headers: { authorization: `Bearer ${env.OPENAI_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ model })
  })
}

it('keeps a stream on its original channel while new requests follow the preference without overriding a lock', async () => {
  const stream = new TransformStream<Uint8Array, Uint8Array>()
  const writer = stream.writable.getWriter()
  const calls: string[] = []
  const relay = new AgentChannelRelay({
    readKey: async (id) => `fixture-${id}`,
    keyIds: async () => new Set(['main', 'fast']),
    fetch: async (url, init) => {
      const id = new URL(url).hostname.split('.')[0]
      calls.push(`${id} ${new Headers(init.headers).get('authorization')}`)
      return calls.length === 1 ? new Response(stream.readable) : new Response(id)
    }
  })
  try {
    await relay.apply(settings('main'))
    const pending = post(PREFERRED_CHANNEL)
    await writer.write(new TextEncoder().encode('before'))
    const reply = await pending
    await relay.apply(settings('fast'))
    expect(await (await post(PREFERRED_CHANNEL)).text()).toBe('fast')
    expect(await (await post('main')).text()).toBe('main')
    await writer.write(new TextEncoder().encode('after'))
    await writer.close()
    expect(await reply.text()).toBe('beforeafter')
    expect(calls).toEqual([
      'main Bearer fixture-main',
      'fast Bearer fixture-fast',
      'main Bearer fixture-main'
    ])
  } finally {
    await relay.dispose()
  }
})

it('skips incompatible gateways without sending chat data, then isolates ambiguous failures and model rejections', async () => {
  const calls: string[] = []
  let reject = 'none'
  const relay = new AgentChannelRelay({
    readKey: async () => 'fixture',
    keyIds: async () => new Set(['main', 'fast']),
    fetch: async (url, init) => {
      const id = new URL(url).hostname.split('.')[0]
      calls.push(`${init.method} ${id}`)
      if (init.method === 'GET') {
        return Response.json({ data: [{ id: id === 'fast' ? 'small' : 'large' }] })
      }
      if (id === 'fast' && reject === 'model') {
        return Response.json({ error: { code: 'model_not_found' } }, { status: 400 })
      }
      if (id === 'fast' && reject === 'unknown') {
        throw new Error('connection reset after submission')
      }
      return new Response(id)
    }
  })
  try {
    await relay.apply(settings('fast'))
    expect(await (await post(PREFERRED_CHANNEL, 'large')).text()).toBe('main')
    expect(calls.splice(0)).toEqual(['GET fast', 'GET main', 'POST main'])
    reject = 'model'
    expect(await (await post(PREFERRED_CHANNEL)).text()).toBe('main')
    expect(calls.splice(0)).toEqual(['POST fast', 'POST main'])
    reject = 'unknown'
    const response = await post(PREFERRED_CHANNEL)
    expect(response.status).toBe(502)
    await response.text()
    expect(calls).toEqual(['POST fast'])
  } finally {
    await relay.dispose()
  }
})
