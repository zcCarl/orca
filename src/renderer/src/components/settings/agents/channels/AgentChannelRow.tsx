import type React from 'react'
import { ArrowDown, ArrowUp, Pencil, Pin, Trash2, Zap } from 'lucide-react'
import type { AgentChannel } from '../../../../../../shared/agent-channels/agent-channel-types'
import type { AgentChannelRuntimeState } from '../../../../../../shared/agent-channels/agent-channel-status'
import { Badge } from '../../../ui/badge'
import { Button } from '../../../ui/button'
import { Switch } from '../../../ui/switch'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { AgentChannelIcon } from './AgentChannelIcon'
import { agentChannelBalanceLabel } from '../../../status-bar/channels/agent-channel-balance-label'

function formatTokens(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(1)}M`
  }
  return value >= 1000 ? `${(value / 1000).toFixed(1)}k` : String(value)
}

function statsLine(state: AgentChannelRuntimeState | undefined, t: Translate): string | null {
  const s = state?.stats
  if (!s || s.requests === 0) {
    return null
  }
  const served = s.requests - s.failures
  return [
    t('agentChannels.stats.requests', '{{count}} requests', { count: s.requests }),
    t('agentChannels.stats.failures', '{{count}} failed', { count: s.failures }),
    t('agentChannels.stats.tokens', '↑{{input}} ↓{{output}} tokens', {
      input: formatTokens(s.inputTokens),
      output: formatTokens(s.outputTokens)
    }),
    ...(served > 0
      ? [
          t('agentChannels.stats.latency', 'avg {{ms}} ms', {
            ms: Math.round(s.totalLatencyMs / served)
          })
        ]
      : [])
  ].join(' · ')
}

type Props = {
  channel: AgentChannel
  position: number
  count: number
  state: AgentChannelRuntimeState | undefined
  preferred: boolean
  serving: boolean
  testing: boolean
  onTogglePreferred: () => void
  onTest: () => void
  onMove: (direction: -1 | 1) => void
  onEdit: () => void
  onDelete: () => void
  onEnabledChange: (enabled: boolean) => void
}

export function AgentChannelRow(props: Props): React.JSX.Element {
  const t = useTranslate()
  const { channel, state } = props
  const health = state?.health
  const line = statsLine(state, t)
  const balance = agentChannelBalanceLabel(state?.balance)
  const iconButton = (
    label: string,
    icon: React.ReactNode,
    onClick: () => void,
    disabled = false
  ): React.ReactNode => (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      disabled={disabled}
      onClick={onClick}
    >
      {icon}
    </Button>
  )
  return (
    <div className="flex flex-wrap items-start justify-between gap-3 rounded-md border border-border/60 px-3 py-2.5">
      <div className="flex min-w-0 flex-1 basis-52 items-start gap-3">
        <AgentChannelIcon
          name={channel.name}
          icon={channel.icon}
          color={channel.iconColor}
          className="mt-0.5 size-8 rounded-lg p-1.5 text-sm"
        />
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs text-muted-foreground">{props.position + 1}.</span>
            <span className="truncate text-sm font-medium">{channel.name}</span>
            {channel.notes ? (
              <span className="truncate text-xs text-muted-foreground">{channel.notes}</span>
            ) : null}
            {props.preferred ? (
              <Badge variant="secondary">{t('agentChannels.badge.preferred', 'Preferred')}</Badge>
            ) : null}
            {props.serving ? (
              <Badge variant="outline">{t('channelUsage.served', 'Last successful relay')}</Badge>
            ) : null}
            {state?.cooldownUntil ? (
              <Badge variant="outline">{t('agentChannels.badge.cooling', 'Cooling down')}</Badge>
            ) : null}
            {state && !state.hasKey ? (
              <Badge variant="destructive">{t('agentChannels.badge.noKey', 'No key')}</Badge>
            ) : null}
          </div>
          <p className="truncate font-mono text-xs text-muted-foreground">{channel.baseUrl}</p>
          {health ? (
            <p className={health.ok ? 'text-xs text-muted-foreground' : 'text-xs text-destructive'}>
              {health.ok
                ? t('agentChannels.health.ok', 'Reachable · {{ms}} ms', {
                    ms: health.latencyMs ?? 0
                  })
                : t('agentChannels.health.failed', 'Check failed{{status}}: {{error}}', {
                    status: health.status ? ` (HTTP ${health.status})` : '',
                    error: health.error ?? ''
                  })}
            </p>
          ) : null}
          {balance ? (
            <p className="text-xs text-muted-foreground">
              {t('agentChannels.balance.left', 'Balance {{amount}}', { amount: balance })}
            </p>
          ) : null}
          {line ? <p className="text-xs text-muted-foreground">{line}</p> : null}
          {state?.stats.lastError ? (
            <p className="truncate text-xs text-muted-foreground" title={state.stats.lastError}>
              {t('agentChannels.stats.lastError', 'Last error: {{error}}', {
                error: state.stats.lastError
              })}
            </p>
          ) : null}
        </div>
      </div>
      <div className="flex flex-wrap items-center gap-0.5">
        {iconButton(
          t('agentChannels.action.prefer', 'Make preferred'),
          <Pin className={props.preferred ? 'size-3.5 fill-current' : 'size-3.5'} />,
          props.onTogglePreferred
        )}
        {iconButton(
          t('agentChannels.action.test', 'Test'),
          <Zap className="size-3.5" />,
          props.onTest,
          props.testing
        )}
        {iconButton(
          t('agentChannels.action.up', 'Move up'),
          <ArrowUp className="size-3.5" />,
          () => props.onMove(-1),
          props.position === 0
        )}
        {iconButton(
          t('agentChannels.action.down', 'Move down'),
          <ArrowDown className="size-3.5" />,
          () => props.onMove(1),
          props.position === props.count - 1
        )}
        {iconButton(
          t('agentChannels.action.edit', 'Edit'),
          <Pencil className="size-3.5" />,
          props.onEdit
        )}
        {iconButton(
          t('agentChannels.action.delete', 'Delete'),
          <Trash2 className="size-3.5" />,
          props.onDelete
        )}
        <Switch
          checked={channel.enabled}
          aria-label={t('agentChannels.action.enabled', 'Enabled')}
          onCheckedChange={props.onEnabledChange}
        />
      </div>
    </div>
  )
}
