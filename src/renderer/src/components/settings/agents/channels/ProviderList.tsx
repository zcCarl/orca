import { ProviderEditor, protocolNames } from './ProviderEditor'
import {
  preferProvider,
  providerUsage
} from '../../../../../../shared/agent-channels/channel-provider'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Plus } from 'lucide-react'
import type {
  AgentChannel,
  AgentChannelRelaySettings
} from '../../../../../../shared/agent-channels/agent-channel-types'
import type { AgentChannelRelayStatus } from '../../../../../../shared/agent-channels/agent-channel-status'
export function ProviderList({
  provider,
  setProvider,
  groups,
  status,
  relay,
  updateRelay,
  saveProvider
}: {
  provider: AgentChannel[] | null
  setProvider: (rows: AgentChannel[] | null) => void
  groups: Map<string, AgentChannel[]>
  status: AgentChannelRelayStatus | null
  relay: AgentChannelRelaySettings
  updateRelay: (patch: Partial<AgentChannelRelaySettings>) => void
  saveProvider: (rows: AgentChannel[]) => Promise<void>
}) {
  const t = useTranslate()
  return (
    <div className="space-y-3 py-3">
      <div className="flex items-center justify-between">
        <p className="text-sm font-medium">{t('agentChannels.provider.title', 'Providers')}</p>
        <Button size="sm" variant="outline" disabled={!!provider} onClick={() => setProvider([])}>
          <Plus className="size-3.5" />
          {t('agentChannels.provider.add', 'Add provider')}
        </Button>
      </div>
      {provider && (
        <ProviderEditor rows={provider} close={() => setProvider(null)} save={saveProvider} />
      )}
      {[...groups].map(([id, rows]) => {
        const usage = providerUsage(rows, status)
        const amounts = [...usage.balances].map(([unit, v]) => `${v.toFixed(2)} ${unit}`)
        if (usage.unknown) {
          amounts.push(t('agentChannels.provider.unknown', 'Unknown'))
        }
        return (
          <div key={id} className="space-y-2 rounded-lg border p-3 text-sm wrap-anywhere">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <strong>{rows[0]?.name}</strong>
              <div className="flex flex-wrap gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={!!provider}
                  onClick={() => setProvider(rows)}
                >
                  {t('agentChannels.provider.edit', 'Edit provider')}
                </Button>
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!rows.some((r) => r.enabled)}
                  onClick={() => {
                    if (
                      window.confirm(
                        `${t(
                          'agentChannels.provider.switch',
                          'Change preferred routes for these agents? Locked chats stay on their current channels.'
                        )}\n${rows
                          .filter((r) => r.enabled)
                          .map((r) => protocolNames[r.protocol])
                          .join(', ')}`
                      )
                    ) {
                      updateRelay(preferProvider(relay, rows))
                    }
                  }}
                >
                  {t('agentChannels.provider.prefer', 'Prefer for enabled agents')}
                </Button>
              </div>
            </div>
            <p>
              {usage.tokens} {t('agentChannels.provider.tokens', 'tokens')} ·{' '}
              {t('agentChannels.provider.balance', 'Remaining')} {amounts.join(' + ')}
            </p>
            {rows.map((row) => {
              const stats = status?.channels[row.id]?.stats
              return (
                <div
                  key={row.id}
                  className="flex flex-wrap justify-between text-xs text-muted-foreground"
                >
                  <span>
                    {protocolNames[row.protocol]} · {row.baseUrl}
                  </span>
                  <span>
                    {stats ? stats.inputTokens + stats.outputTokens : '—'}{' '}
                    {t('agentChannels.provider.tokens', 'tokens')}
                  </span>
                </div>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}
