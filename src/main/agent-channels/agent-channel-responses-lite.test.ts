import { describe, expect, it } from 'vitest'
import { standardResponsesRequest } from './agent-channel-responses-lite'

const exec = { type: 'custom', name: 'exec', format: { type: 'text' } }
const wait = { type: 'function', name: 'wait', parameters: {} }
const clock = { type: 'namespace', name: 'clock', tools: [{ type: 'function', name: 'sleep' }] }
const developer = { type: 'message', role: 'developer', content: [] }

describe('standardResponsesRequest', () => {
  it('lifts lite tools to top-level callable tools and drops the lite header', () => {
    const headers = { 'x-openai-internal-codex-responses-lite': 'true', originator: 'codex' }
    const body = Buffer.from(
      JSON.stringify({
        model: 'gpt-6.3-astra',
        input: [
          {
            type: 'additional_tools',
            role: 'developer',
            tools: [{ type: 'namespace', name: 'functions', tools: [exec, wait] }, clock]
          },
          developer
        ]
      })
    )

    const result = JSON.parse(standardResponsesRequest(body, headers)!.toString('utf8'))

    expect(result).toEqual({
      model: 'gpt-6.3-astra',
      input: [developer],
      tools: [exec, wait, clock]
    })
    expect(headers).toEqual({ originator: 'codex' })
  })

  it('leaves standard requests untouched', () => {
    const headers = { originator: 'codex' }
    const body = Buffer.from(JSON.stringify({ input: [developer], tools: [exec] }))

    expect(standardResponsesRequest(body, headers)).toBeNull()
    expect(headers).toEqual({ originator: 'codex' })
  })
})
