import { describe, expect, it } from 'vitest'
import { queryAgentChannelBalance } from './agent-channel-balance'
import type { FetchLike } from './agent-channel-health'

function recorder(body: unknown): { fetch: FetchLike; urls: string[] } {
  const urls: string[] = []
  return {
    urls,
    fetch: async (url) => {
      urls.push(url)
      return new Response(JSON.stringify(body), { status: 200 })
    }
  }
}

describe('queryAgentChannelBalance', () => {
  it('sends the key only to the vendor API or the channel origin', async () => {
    const deepseek = recorder({
      balance_infos: [
        { currency: 'USD', total_balance: '0.00' },
        { currency: 'CNY', total_balance: '12.5' }
      ]
    })
    const result = await queryAgentChannelBalance(
      'https://api.deepseek.com/anthropic',
      'sk',
      deepseek.fetch,
      () => 1
    )
    expect(deepseek.urls).toEqual(['https://api.deepseek.com/user/balance'])
    expect(result).toMatchObject({ ok: true, remaining: 12.5, currency: 'CNY' })

    // A look-alike host is a generic relay: its own origin, never the vendor's API.
    const relay = recorder({ code: true, data: { user_quota: { total_available: 1_000_000 } } })
    const relayResult = await queryAgentChannelBalance(
      'https://api.deepseek.com.evil.test/v1',
      'sk',
      relay.fetch,
      () => 1
    )
    expect(relay.urls).toEqual(['https://api.deepseek.com.evil.test/api/usage/token/'])
    expect(relayResult).toMatchObject({ ok: true, remaining: 2, currency: 'USD' })

    // Plain-http vendor hosts are not trusted with the key on the vendor's API either.
    const plain = recorder({})
    await queryAgentChannelBalance('http://openrouter.ai', 'sk', plain.fetch, () => 1)
    expect(plain.urls).toEqual(['http://openrouter.ai/api/usage/token/'])
  })

  it('falls back to Sub2API key usage when the new-api route is missing', async () => {
    const urls: string[] = []
    const fetch: FetchLike = async (url) => {
      urls.push(url)
      return url.endsWith('/v1/usage')
        ? new Response(
            JSON.stringify({
              mode: 'quota_limited',
              quota: { limit: 50, used: 12.5, remaining: 37.5 }
            })
          )
        : new Response('missing', { status: 404 })
    }
    const result = await queryAgentChannelBalance('https://relay.test', 'sk', fetch, () => 1)
    expect(urls).toEqual(['https://relay.test/api/usage/token/', 'https://relay.test/v1/usage'])
    expect(result).toMatchObject({
      ok: true,
      remaining: 37.5,
      total: 50,
      used: 12.5,
      currency: 'USD'
    })
  })
})
