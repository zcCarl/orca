import { ProviderList } from './ProviderList'
import { useAgentChannelsApi } from './agent-channels-api'
import type { AgentChannelsApi } from '../../../../../../preload/api/agent-channels/agent-channels-bridge'
import { useEffect, useState } from 'react'
import type React from 'react'
import { Plus, RotateCcw, Zap } from 'lucide-react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  AGENT_CHANNEL_PROTOCOLS,
  DEFAULT_AGENT_CHANNEL_COOLDOWN_SECONDS,
  DEFAULT_AGENT_CHANNEL_RELAY_PORT,
  agentChannelRelayOrigin,
  type AgentChannel,
  type AgentChannelSettings,
  type AgentChannelProtocol,
  type AgentChannelRelaySettings
} from '../../../../../../shared/agent-channels/agent-channel-types'
import type { AgentChannelRelayStatus } from '../../../../../../shared/agent-channels/agent-channel-status'
import { createNonSecureContextUuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import { installWindowVisibilityInterval } from '@/lib/window-activity/window-visibility-interval'
import { Button } from '../../../ui/button'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import {
  NumberField,
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../../form-controls/SettingsFormControls'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { AgentChannelDialog } from './AgentChannelDialog'
import { AgentChannelRow } from './AgentChannelRow'

type Props = {
  settings: AgentChannelSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

const PROTOCOL_LABEL: Record<AgentChannelProtocol, string> = {
  anthropic: 'Anthropic · Claude Code',
  openai: 'OpenAI Responses · Codex',
  gemini: 'Gemini · AGY'
}

function relayOf(settings: AgentChannelSettings): AgentChannelRelaySettings {
  return (
    settings.agentChannelRelay ?? {
      enabled: false,
      port: DEFAULT_AGENT_CHANNEL_RELAY_PORT,
      // Empty: the main process mints the relay token when this is first saved.
      token: '',
      mode: 'failover',
      pinned: {},
      cooldownSeconds: DEFAULT_AGENT_CHANNEL_COOLDOWN_SECONDS
    }
  )
}

async function runChannelTests(
  api: AgentChannelsApi,
  ids: readonly string[],
  setStatus: (status: AgentChannelRelayStatus) => void
): Promise<void> {
  for (const id of ids) {
    setStatus(await api.test(id))
  }
}

function relayStateText(
  relay: AgentChannelRelaySettings,
  status: AgentChannelRelayStatus | null,
  t: Translate
): string {
  if (!relay.enabled) {
    return t('agentChannels.relay.off', 'Off. Agents use their own configuration.')
  }
  if (status?.running) {
    return t('agentChannels.relay.running', 'Running at {{origin}}', {
      origin: agentChannelRelayOrigin(relay)
    })
  }
  return status?.error
    ? t('agentChannels.relay.error', 'Not running: {{error}}', { error: status.error })
    : t('agentChannels.relay.starting', 'Starting…')
}

export function AgentChannelsSection({ settings, updateSettings }: Props): React.JSX.Element {
  const t = useTranslate()
  const api = useAgentChannelsApi()
  const channels = settings.agentChannels ?? []
  const relay = relayOf(settings)
  const [status, setStatus] = useState<AgentChannelRelayStatus | null>(null)
  const [editing, setEditing] = useState<AgentChannel | null>(null)
  const [provider, setProvider] = useState<AgentChannel[] | null>(null)
  const groups = new Map<string, AgentChannel[]>()
  for (const row of channels) {
    if (row.provider) {
      const id = row.provider.id
      groups.set(id, [...(groups.get(id) ?? []), row])
    }
  }
  async function saveProvider(next: AgentChannel[]) {
    const existing = new Map(next.map((row) => [row.id, row]))
    const merged = channels.map((row) => existing.get(row.id) ?? row)
    await updateSettings({
      agentChannels: [...merged, ...next.filter((row) => !channels.some((c) => c.id === row.id))],
      ...(!settings.agentChannelRelay ? { agentChannelRelay: relay } : {})
    })
    setStatus(await api.getStatus())
  }
  const [testing, setTesting] = useState(false)

  useEffect(
    () =>
      installWindowVisibilityInterval({
        intervalMs: 3000,
        slowWhileUnfocused: true,
        run: () => {
          void api
            .getStatus()
            .then(setStatus)
            .catch(() => undefined)
        }
      }),
    [api]
  )

  const updateRelay = (patch: Partial<AgentChannelRelaySettings>): void => {
    void updateSettings({ agentChannelRelay: { ...relay, ...patch } })
  }
  const saveChannels = async (next: AgentChannel[]): Promise<void> => {
    await updateSettings({ agentChannels: next })
  }

  const saveEdited = async (channel: AgentChannel, key: string | null): Promise<void> => {
    const old = channels.find((c) => c.id === channel.id)
    if (old && new URL(old.baseUrl).origin !== new URL(channel.baseUrl).origin) {
      throw new Error(
        t('agentChannels.provider.newOrigin', 'Add a new channel to use a different origin.')
      )
    }
    if (key) {
      setStatus(await api.saveKey(channel.id, key))
    }
    const exists = channels.some((c) => c.id === channel.id)
    await saveChannels(
      exists ? channels.map((c) => (c.id === channel.id ? channel : c)) : [...channels, channel]
    )
    if (!settings.agentChannelRelay) {
      updateRelay({})
    }
    setEditing(null)
  }

  const move = (channel: AgentChannel, direction: -1 | 1): void => {
    const same = channels.filter((c) => c.protocol === channel.protocol)
    const target = same[same.indexOf(channel) + direction]
    if (!target) {
      return
    }
    const next = [...channels]
    const a = next.indexOf(channel)
    const b = next.indexOf(target)
    ;[next[a], next[b]] = [next[b], next[a]]
    saveChannels(next)
  }

  const remove = (channel: AgentChannel): void => {
    const question = t(
      'agentChannels.confirmDelete',
      'Delete channel “{{name}}” and its saved key?',
      {
        name: channel.name
      }
    )
    if (!window.confirm(question)) {
      return
    }
    saveChannels(channels.filter((c) => c.id !== channel.id))
    if (relay.pinned[channel.protocol] === channel.id) {
      updateRelay({ pinned: { ...relay.pinned, [channel.protocol]: undefined } })
    }
  }

  const test = (ids: readonly string[]): void => {
    setTesting(true)
    void runChannelTests(api, ids, setStatus)
      .catch((error) => toast.error(error instanceof Error ? error.message : String(error)))
      .then(() => setTesting(false))
  }

  const renderChannel = (channel: AgentChannel, index: number, count: number): React.ReactNode => (
    <AgentChannelRow
      key={channel.id}
      channel={channel}
      position={index}
      count={count}
      state={status?.channels[channel.id]}
      preferred={relay.pinned[channel.protocol] === channel.id}
      serving={status?.lastServed[channel.protocol] === channel.id}
      testing={testing}
      onTogglePreferred={() =>
        updateRelay({
          pinned: {
            ...relay.pinned,
            [channel.protocol]:
              relay.pinned[channel.protocol] === channel.id ? undefined : channel.id
          }
        })
      }
      onTest={() => test([channel.id])}
      onMove={(direction) => move(channel, direction)}
      onEdit={() =>
        channel.provider ? setProvider(groups.get(channel.provider.id) ?? []) : setEditing(channel)
      }
      onDelete={() => remove(channel)}
      onEnabledChange={(enabled) =>
        saveChannels(channels.map((c) => (c.id === channel.id ? { ...c, enabled } : c)))
      }
    />
  )

  return (
    <>
      <SettingsGroup
        title={t('agentChannels.title', 'Custom channels')}
        description={t(
          'agentChannels.description',
          'Choose “Follow preferred channel” in the model menu to switch on the next request. Choosing a named channel locks that chat to it. Replies in progress continue on their original channel.'
        )}
      >
        <SettingsSwitchRow
          label={t('agentChannels.relay.enable', 'Use custom channels')}
          description={relayStateText(relay, status, t)}
          checked={relay.enabled}
          onChange={() => updateRelay({ enabled: !relay.enabled })}
          ariaLabel={t('agentChannels.relay.enable', 'Use custom channels')}
        />
        <SettingsRow
          label={t('agentChannels.mode.label', 'Switching')}
          description={
            relay.mode === 'failover'
              ? t(
                  'agentChannels.mode.failoverHint',
                  'Try the preferred channel first. If it cannot serve the model or rejects a request, try a compatible channel before any reply starts.'
                )
              : t(
                  'agentChannels.mode.manualHint',
                  'Use only the preferred channel (or the first one).'
                )
          }
          control={
            <SettingsSegmentedControl
              value={relay.mode}
              onChange={(mode) => updateRelay({ mode })}
              size="sm"
              options={[
                { value: 'failover', label: t('agentChannels.mode.failover', 'Automatic') },
                { value: 'manual', label: t('agentChannels.mode.manual', 'Manual') }
              ]}
            />
          }
        />
        <NumberField
          label={t('agentChannels.cooldown.label', 'Cooldown after failure')}
          description={t(
            'agentChannels.cooldown.hint',
            'Seconds a failing channel is skipped. Authentication errors wait 10× longer.'
          )}
          value={relay.cooldownSeconds}
          defaultValue={DEFAULT_AGENT_CHANNEL_COOLDOWN_SECONDS}
          min={0}
          max={86400}
          integer
          onChange={(cooldownSeconds) => updateRelay({ cooldownSeconds })}
        />
        <NumberField
          label={t('agentChannels.port.label', 'Relay port')}
          description={t(
            'agentChannels.port.hint',
            'Local port on 127.0.0.1. Agents started before a port change keep the old address.'
          )}
          value={relay.port}
          defaultValue={DEFAULT_AGENT_CHANNEL_RELAY_PORT}
          min={1024}
          max={65535}
          integer
          onChange={(port) => updateRelay({ port })}
        />
        <ProviderList
          provider={provider}
          setProvider={setProvider}
          groups={groups}
          status={status}
          relay={relay}
          updateRelay={updateRelay}
          saveProvider={saveProvider}
        />
        {AGENT_CHANNEL_PROTOCOLS.map((protocol) => {
          const list = channels.filter((c) => c.protocol === protocol)
          return (
            <div key={protocol} className="space-y-2 py-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-medium">{PROTOCOL_LABEL[protocol]}</p>
                {protocol !== 'gemini' && (
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    disabled={editing !== null || !!provider}
                    onClick={() =>
                      setEditing({
                        id: createNonSecureContextUuid(),
                        name: '',
                        protocol,
                        baseUrl: '',
                        enabled: true
                      })
                    }
                  >
                    <Plus className="size-3.5" />
                    {t('agentChannels.add', 'Add channel')}
                  </Button>
                )}
              </div>
              <SettingsSegmentedControl
                value={relay.official?.includes(protocol) ? 'official' : 'channel'}
                onChange={(value) =>
                  updateRelay({
                    official:
                      value === 'official'
                        ? [...new Set([...(relay.official ?? []), protocol])]
                        : (relay.official ?? []).filter((p) => p !== protocol)
                  })
                }
                size="sm"
                options={[
                  {
                    value: 'official',
                    label: t('agentChannels.statusBar.official', 'Official account')
                  },
                  { value: 'channel', label: t('agentChannels.title', 'Custom channels') }
                ]}
              />
              {list.length === 0 ? (
                <p className="text-xs text-muted-foreground">
                  {t('agentChannels.empty', 'No channels yet.')}
                </p>
              ) : null}
              {list.map((channel, index) => renderChannel(channel, index, list.length))}
            </div>
          )
        })}
        <div className="flex flex-wrap items-center justify-between gap-2 py-3">
          <p className="text-xs text-muted-foreground">
            {t(
              'agentChannels.footer',
              'Applies to conversations running on the selected host, including conversations opened from your phone.'
            )}
          </p>
          <div className="flex shrink-0 gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={testing || channels.length === 0}
              onClick={() => test(channels.filter((c) => c.enabled).map((c) => c.id))}
            >
              <Zap className="size-3.5" />
              {t('agentChannels.testAll', 'Test all')}
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void api.resetStats().then(setStatus)}
            >
              <RotateCcw className="size-3.5" />
              {t('agentChannels.resetStats', 'Reset stats')}
            </Button>
          </div>
        </div>
      </SettingsGroup>
      {editing ? (
        <AgentChannelDialog
          key={editing.id}
          channel={editing}
          isNew={!channels.some((c) => c.id === editing.id)}
          hasKey={status?.channels[editing.id]?.hasKey ?? false}
          onSave={saveEdited}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  )
}
