import { usageChannelLabel } from './usage-channel-label'
import type { UsageChannel } from '../../../../shared/agent-usage/analytics/usage-channel'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import { Button } from '../ui/button'
import { formatCost, formatTokens } from './usage-formatters'

type Metrics = {
  inputTokens: number
  outputTokens: number
  estimatedCostUsd: number | null
  hasUnpricedModels: boolean
} & (
  | { cachedInputTokens: number; totalTokens: number; events: number }
  | { cacheReadTokens: number; cacheWriteTokens: number; turns: number }
)
type Report = { channel: UsageChannel; summary: Metrics }
function total(s: Metrics): number {
  return 'totalTokens' in s
    ? s.totalTokens
    : s.inputTokens + s.outputTokens + s.cacheReadTokens + s.cacheWriteTokens
}

export function UsageChannelTable({
  reports,
  selected,
  onSelect,
  overview = false
}: {
  reports?: Report[]
  selected?: string
  onSelect?: (key: string) => void
  overview?: boolean
}): React.JSX.Element | null {
  const t = useTranslate(),
    locale = useIntlLocale()
  if (!reports?.length) {
    return null
  }
  const rows = [...reports].sort((a, b) => total(b.summary) - total(a.summary))
  const label = t('channelUsage.title', 'Usage by channel')
  return (
    <section className="min-w-0 rounded-lg border border-border/60 bg-card/40 p-4">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold text-foreground">{label}</h4>
        {onSelect && (
          <Button
            size="sm"
            variant={!selected ? 'secondary' : 'ghost'}
            aria-pressed={!selected}
            onClick={() => onSelect('')}
          >
            {t('channelUsage.all', 'All channels')}
          </Button>
        )}
      </div>
      <div className="scrollbar-sleek mt-2 overflow-x-auto">
        <table
          className="w-full whitespace-nowrap text-right text-sm tabular-nums"
          aria-label={label}
        >
          <thead className="border-b border-border/60 text-xs text-muted-foreground">
            <tr>
              {[
                t('channelUsage.channel', 'Channel'),
                t('channelUsage.calls', 'Events'),
                t('auto.components.stats.UsageOverviewPane.3887b94ce5', 'Total tokens'),
                t('channelUsage.cached', 'Cache reads'),
                t('channelUsage.output', 'Output'),
                t('auto.components.stats.UsageOverviewPane.0eaf937335', 'Est. cost')
              ].map((heading, i) => (
                <th
                  key={heading}
                  className={i === 0 ? 'py-2 text-left font-medium' : 'py-2 pl-4 font-medium'}
                >
                  {heading}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ channel, summary: s }) => {
              const provider = 'events' in s ? 'Codex' : 'Claude'
              const name = usageChannelLabel(channel, t)
              const duplicate = rows.some(
                (r) => r.channel.key !== channel.key && usageChannelLabel(r.channel, t) === name
              )
              const text = (
                <span className="flex items-center gap-2">
                  {overview && <span className="text-xs text-muted-foreground">{provider}</span>}
                  <span className="max-w-44 truncate">{name}</span>
                  {duplicate && (
                    <span className="text-xs text-muted-foreground">
                      {channel.key.slice(8, 16)}
                    </span>
                  )}
                  {channel.fromSelection && <span aria-hidden>*</span>}
                </span>
              )
              return (
                <tr
                  className="border-b border-border/40 last:border-b-0"
                  key={`${provider}:${channel.key}`}
                >
                  <td className="py-1 text-left">
                    {onSelect ? (
                      <Button
                        variant={selected === channel.key ? 'secondary' : 'ghost'}
                        size="sm"
                        aria-pressed={selected === channel.key}
                        onClick={() => onSelect(selected === channel.key ? '' : channel.key)}
                      >
                        {text}
                      </Button>
                    ) : (
                      text
                    )}
                  </td>
                  <td className="py-2 pl-4 text-muted-foreground">
                    {('events' in s ? s.events : s.turns).toLocaleString(locale)}
                  </td>
                  <td className="py-2 pl-4 font-medium">{formatTokens(total(s), locale)}</td>
                  <td className="py-2 pl-4">
                    {formatTokens('events' in s ? s.cachedInputTokens : s.cacheReadTokens, locale)}
                  </td>
                  <td className="py-2 pl-4">{formatTokens(s.outputTokens, locale)}</td>
                  <td className="py-2 pl-4">
                    {s.hasUnpricedModels && s.estimatedCostUsd !== null ? '≥ ' : ''}
                    {formatCost(s.estimatedCostUsd)}
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      <div className="mt-2 space-y-1 text-xs text-muted-foreground">
        {overview && (
          <p>{t('channelUsage.scope', 'Each agent uses its own scope and date range.')}</p>
        )}
        {rows.some((row) => row.channel.fromSelection) && (
          <p>
            {t(
              'channelUsage.history',
              '* Includes past usage attributed by a locked channel selection.'
            )}
          </p>
        )}
        {rows.some((row) => row.channel.key === 'unknown') && (
          <p>
            {t(
              'channelUsage.missing',
              'Unattributed usage has no reliable channel record and is included in totals.'
            )}
          </p>
        )}
      </div>
    </section>
  )
}
