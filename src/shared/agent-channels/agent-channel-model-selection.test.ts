import { expect, it } from 'vitest'
import {
  agentChannelModelId,
  agentChannelSelectionSettings,
  parseAgentChannelModelId
} from './agent-channel-model-selection'

it('round trips channel and model identities without collisions or route fallback', () => {
  expect(agentChannelModelId(null, 'gpt-test')).toBe('orca-channel::gpt-test')
  expect(parseAgentChannelModelId('orca-channel:team%2F%E4%B8%80:gpt%3Atest%2Fx')).toEqual({
    channelId: 'team/一',
    model: 'gpt:test/x'
  })
  expect(parseAgentChannelModelId(agentChannelModelId('a:b/%', 'gpt:x/y%'))).toEqual({
    channelId: 'a:b/%',
    model: 'gpt:x/y%'
  })
  expect(parseAgentChannelModelId('gpt-test')).toBeNull()
  expect(() => parseAgentChannelModelId('orca-channel:a:%xy')).toThrow(
    'Invalid channel model selection'
  )
  expect(() => parseAgentChannelModelId('orca-channel:a:b:c')).toThrow(
    'Invalid channel model selection'
  )
  expect(() => agentChannelSelectionSettings('codex', {}, 'orca-channel:deleted:gpt-test')).toThrow(
    'selected channel is unavailable'
  )
})
