import { defineFixture } from '../../component-fixtures/component-fixture'
import { UsageChannelTable } from './UsageChannelTable'

const base = {
  events: 126,
  inputTokens: 3250000,
  outputTokens: 48000,
  cachedInputTokens: 2610000,
  totalTokens: 3298000,
  estimatedCostUsd: 3.64,
  hasUnpricedModels: false
}
const reports = [
  { channel: { key: 'channel:a', name: '主力', fromSelection: true }, summary: base },
  {
    channel: { key: 'channel:b', name: '极速版' },
    summary: {
      ...base,
      events: 48,
      inputTokens: 845000,
      cachedInputTokens: 632400,
      totalTokens: 860200,
      outputTokens: 15200,
      estimatedCostUsd: 1.08
    }
  },
  {
    channel: { key: 'official' },
    summary: {
      ...base,
      events: 9,
      inputTokens: 145000,
      cachedInputTokens: 75000,
      totalTokens: 148600,
      outputTokens: 3600,
      estimatedCostUsd: 0.42
    }
  },
  {
    channel: { key: 'unknown' },
    summary: {
      ...base,
      events: 1,
      inputTokens: 2100,
      cachedInputTokens: 0,
      totalTokens: 2320,
      outputTokens: 220,
      estimatedCostUsd: null
    }
  }
]
export const filtered = defineFixture({
  width: 720,
  render: () => <UsageChannelTable reports={reports} selected="channel:b" onSelect={() => {}} />
})
export const overview = defineFixture({
  width: 680,
  render: () => (
    <UsageChannelTable
      overview
      reports={[
        ...reports,
        {
          channel: { key: 'channel:c', name: 'Claude Plus' },
          summary: {
            turns: 15,
            inputTokens: 72000,
            cacheReadTokens: 184200,
            cacheWriteTokens: 3600,
            outputTokens: 1200,
            estimatedCostUsd: 1.07,
            hasUnpricedModels: false
          }
        }
      ]}
    />
  )
})
export const narrow = defineFixture({ ...filtered, width: 360 })
