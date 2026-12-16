import { expect, it, vi } from 'vitest'
import {
  resolveAntigravityChatAuthConfig,
  switchAgyChannel
} from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { scrubAgyOrcaHomeEnvironment } from './antigravity-agy-orca-home-environment'
import { antigravityChatAuthEnvironment } from './antigravity-chat-auth-environment'

vi.mock('./antigravity-chat-api-key-store', () => ({
  readAntigravityChatApiKey: async (url?: string) =>
    url === 'https://channel.example' ? 'channel-key' : url ? null : 'personal-key'
}))

it('binds a custom Gemini channel to its own key and refuses fallback to personal credentials', async () => {
  const shell = {
    AGY_LLM_GATEWAY_URL: 'https://other.example',
    GOOGLE_GEMINI_BASE_URL: 'https://other.example',
    GEMINI_API_KEY: 'shell-key',
    GOOGLE_API_KEY: 'other-key'
  }
  const auth = resolveAntigravityChatAuthConfig({
    method: 'gemini-api-key',
    channelUrl: 'https://channel.example'
  })
  const env = { ...shell }
  scrubAgyOrcaHomeEnvironment(env, shell, auth)
  expect(env).toEqual({})
  expect(await antigravityChatAuthEnvironment(auth, env)).toEqual({
    GEMINI_API_KEY: 'channel-key',
    GOOGLE_GEMINI_BASE_URL: 'https://channel.example'
  })
  await expect(
    antigravityChatAuthEnvironment(
      { method: 'gemini-api-key', channelUrl: 'https://missing.example' },
      shell
    )
  ).rejects.toThrow('channel key unavailable')
  expect(await antigravityChatAuthEnvironment({ method: 'gemini-api-key' }, {})).toEqual({
    GEMINI_API_KEY: 'personal-key'
  })
})

it('rejects insecure origins and paths that could change the Gemini route', () => {
  for (const channelUrl of [
    'http://remote.example',
    'https://user@host',
    'https://host/v1',
    'https://host?key=x'
  ]) {
    expect(() =>
      resolveAntigravityChatAuthConfig({ method: 'gemini-api-key', channelUrl })
    ).toThrow()
  }
})

it('restores the original account after switching between channels', () => {
  const account = { method: 'oauth-business', gcpProject: 'project', gcpLocation: 'us' } as const
  const first = switchAgyChannel(account, 'https://a.example')
  const second = switchAgyChannel(first, 'http://127.0.0.1:5000')
  expect(switchAgyChannel(second)).toEqual(account)
})
