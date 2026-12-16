import React, { useEffect, useState } from 'react'
import { Network, RefreshCw, Settings2, UserRound } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { useAppStore } from '../../../store/index'
import {
  AGENT_CHANNEL_PROTOCOLS,
  orderAgentChannelCandidates,
  DEFAULT_AGENT_CHANNEL_COOLDOWN_SECONDS,
  DEFAULT_AGENT_CHANNEL_RELAY_PORT,
  type AgentChannel,
  type AgentChannelProtocol,
  type AgentChannelRelaySettings
} from '../../../../../shared/agent-channels/agent-channel-types'
import type { AgentChannelRelayStatus } from '../../../../../shared/agent-channels/agent-channel-status'
import { AccountSwitchRowItem } from '../accounts/AccountSwitchRowItem'
import { AgentChannelIcon } from '../../settings/agents/channels/AgentChannelIcon'
import { agentChannelBalanceLabel } from './agent-channel-balance-label'

function agentLabel(protocol: AgentChannelProtocol, t: Translate): string {
  if (protocol === 'gemini') {
    return 'AGY'
  }
  return protocol === 'anthropic'
    ? t('agentChannels.statusBar.claude', 'Claude Code')
    : t('agentChannels.statusBar.codex', 'Codex')
}

/** The channel a protocol's requests go to first, or null when it uses the official account. */
function activeChannel(
  channels: readonly AgentChannel[],
  relay: AgentChannelRelaySettings | undefined,
  protocol: AgentChannelProtocol
): AgentChannel | null {
  if (!relay?.enabled || relay.official?.includes(protocol)) {
    return null
  }
  return orderAgentChannelCandidates(channels, relay, protocol)[0] ?? null
}

const OfficialIcon = (): React.JSX.Element => (
  <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
    <UserRound className="size-3.5" />
  </span>
)

/** Status-bar chip for custom channels: the one in use, its balance, and a picker like the account switcher. */
export function StatusBarChannelMenu(): React.JSX.Element | null {
  const t = useTranslate()
  const settings = useAppStore((s) => s.settings)
  const updateSettings = useAppStore((s) => s.updateSettings)
  const openSettingsTarget = useAppStore((s) => s.openSettingsTarget)
  const openSettingsPage = useAppStore((s) => s.openSettingsPage)
  const [status, setStatus] = useState<AgentChannelRelayStatus | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const channels = (settings?.agentChannels ?? []).filter((channel) => channel.enabled)
  const hasChannels = channels.length > 0

  useEffect(() => {
    if (!hasChannels) {
      return undefined
    }
    return installWindowVisibilityInterval({
      intervalMs: 30_000,
      slowWhileUnfocused: true,
      run: () => {
        void window.api.agentChannels
          .getStatus()
          .then(setStatus)
          .catch(() => undefined)
      }
    })
  }, [hasChannels])

  if (!settings || !hasChannels) {
    return null
  }
  const relay = settings.agentChannelRelay
  const protocols = AGENT_CHANNEL_PROTOCOLS.filter((protocol) =>
    channels.some((channel) => channel.protocol === protocol)
  )
  const select = (protocol: AgentChannelProtocol, channelId: string | null): void => {
    const base: AgentChannelRelaySettings = relay ?? {
      enabled: false,
      port: DEFAULT_AGENT_CHANNEL_RELAY_PORT,
      token: '',
      mode: 'failover',
      pinned: {},
      cooldownSeconds: DEFAULT_AGENT_CHANNEL_COOLDOWN_SECONDS
    }
    const official = (base.official ?? []).filter((p) => p !== protocol)
    void updateSettings({
      agentChannelRelay: channelId
        ? { ...base, enabled: true, pinned: { ...base.pinned, [protocol]: channelId }, official }
        : { ...base, official: [...official, protocol] }
    })
  }
  const refresh = (): void => {
    setRefreshing(true)
    void window.api.agentChannels
      .refreshBalance()
      .then(setStatus)
      .catch(() => undefined)
      .finally(() => setRefreshing(false))
  }
  const openSettings = (): void => {
    openSettingsTarget({
      pane: 'accounts',
      hostScope: { kind: 'local' },
      repoId: null,
      sectionId: 'agent-channels'
    })
    openSettingsPage()
  }

  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className="inline-flex min-w-6 items-center gap-3 overflow-hidden rounded px-1 py-0.5 hover:bg-accent"
          aria-label={t('agentChannels.statusBar.menu', 'Custom channels')}
        >
          <Network className="size-3.5 shrink-0 md:hidden" aria-hidden="true" />
          {protocols.map((protocol) => {
            const channel = activeChannel(channels, relay, protocol)
            const balance = channel
              ? agentChannelBalanceLabel(status?.channels[channel.id]?.balance)
              : null
            return (
              <span key={protocol} className="hidden min-w-0 items-center gap-1.5 md:inline-flex">
                {channel ? (
                  <AgentChannelIcon
                    name={channel.name}
                    icon={channel.icon}
                    color={channel.iconColor}
                    className="size-3.5 rounded-sm p-0 text-3xs"
                  />
                ) : null}
                <span className="text-muted-foreground">{agentLabel(protocol, t)}</span>
                <span className="max-w-28 truncate">
                  {channel?.name ?? t('agentChannels.statusBar.official', 'Official account')}
                </span>
                {balance ? <span className="text-muted-foreground">{balance}</span> : null}
              </span>
            )
          })}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={8}
        collisionPadding={{ top: 8, bottom: 32, left: 8, right: 8 }}
        variant="picker"
        className="w-[360px] max-w-[calc(100vw-1rem)]"
      >
        {protocols.map((protocol, index) => {
          const current = activeChannel(channels, relay, protocol)
          const last = channels.find(
            (c) => c.protocol === protocol && c.id === status?.lastServed[protocol]
          )
          return (
            <div key={protocol} className="pb-1">
              {index > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuLabel>
                <span className="flex items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{agentLabel(protocol, t)}</span>
                  <span className="shrink-0">
                    {t('agentChannels.statusBar.balance', 'Balance')}
                  </span>
                </span>
              </DropdownMenuLabel>
              <div className="px-2 pb-1 text-xs text-muted-foreground">
                <div className="truncate">
                  {t('channelUsage.preferred', 'Preferred')} ·{' '}
                  {current?.name ?? t('agentChannels.statusBar.official', 'Official account')}
                </div>
                {last && (
                  <div className="truncate">
                    {t('channelUsage.served', 'Last successful relay')} · {last.name}
                  </div>
                )}
              </div>
              <AccountSwitchRowItem
                label={t('agentChannels.statusBar.official', 'Official account')}
                detail={t('agentChannels.statusBar.officialDetail', 'Accounts signed in to Orca')}
                active={current === null}
                icon={<OfficialIcon />}
                onSelect={() => select(protocol, null)}
              />
              {channels
                .filter((channel) => channel.protocol === protocol)
                .map((channel) => {
                  const balance = status?.channels[channel.id]?.balance
                  const label = agentChannelBalanceLabel(balance)
                  return (
                    <AccountSwitchRowItem
                      key={channel.id}
                      label={channel.name}
                      detail={channel.notes ?? channel.baseUrl.replace(/^https?:\/\//, '')}
                      active={current?.id === channel.id}
                      icon={
                        <AgentChannelIcon
                          name={channel.name}
                          icon={channel.icon}
                          color={channel.iconColor}
                        />
                      }
                      onSelect={() => select(protocol, channel.id)}
                    >
                      <span
                        className={
                          label ? 'block text-right' : 'block text-right text-muted-foreground'
                        }
                        title={balance?.error}
                      >
                        {label ?? (balance ? t('agentChannels.statusBar.noBalance', 'n/a') : '…')}
                      </span>
                    </AccountSwitchRowItem>
                  )
                })}
            </div>
          )
        })}
        <p className="px-2 pb-1 text-2xs text-muted-foreground">
          {t(
            'agentChannels.statusBar.hint',
            'Switching between channels applies at once. Moving to or from the official account applies to sessions started after the switch.'
          )}
        </p>
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={refreshing}
          onSelect={(event) => {
            event.preventDefault()
            refresh()
          }}
        >
          <RefreshCw className="size-3.5" />
          {t('agentChannels.statusBar.refresh', 'Refresh balances')}
        </DropdownMenuItem>
        <DropdownMenuItem onSelect={openSettings}>
          <Settings2 className="size-3.5" />
          {t('agentChannels.statusBar.manage', 'Manage channels…')}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
