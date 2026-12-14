import type { UsageChannel } from '../../../../shared/agent-usage/analytics/usage-channel'
import type { Translate } from '@/i18n/use-translate'

export function usageChannelLabel(channel: UsageChannel, t: Translate): string {
  if (channel.key === 'unknown') {
    return t('channelUsage.unknown', 'Unattributed')
  }
  if (channel.key === 'official') {
    return t('agentChannels.statusBar.official', 'Official account')
  }
  return channel.name || channel.key.slice(8, 16)
}
