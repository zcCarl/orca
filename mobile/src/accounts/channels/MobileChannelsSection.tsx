import { readChannelState } from './channel-state'
import { ChannelError } from './ChannelError'
import { useCallback, useEffect, useState } from 'react'
import { View } from 'react-native'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { ConfirmModal } from '../../components/sheets/ConfirmModal'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type {
  AgentChannel,
  AgentChannelProtocol,
  AgentChannelSettings
} from '../../../../src/shared/agent-channels/agent-channel-types'
import { createNonSecureContextUuid } from '../../../../src/shared/identifiers/non-secure-context-uuid'
import {
  getChannels,
  updateChannels,
  getChannelStatus,
  saveChannelKey,
  clearChannelKey,
  testChannel,
  resetChannelStats,
  refreshChannelBalance
} from './channel-operations'
import { MobileRelayFields } from './MobileRelayFields'
import { MobileChannelEditor } from './MobileChannelEditor'
import { MobileAgentShellSetting } from './MobileAgentShellSetting'

type Config = ReturnType<typeof getChannels.interpret>
type Status = ReturnType<typeof getChannelStatus.interpret>
export function MobileChannelsSection({
  client,
  connected
}: {
  client: RpcClient | null
  connected: boolean
}) {
  const t = useMobileTranslation()
  const [config, setConfig] = useState<Config | null>(null)
  const [status, setStatus] = useState<Status | null>(null)
  const [editing, setEditing] = useState<AgentChannel | null>(null)
  const [removing, setRemoving] = useState<AgentChannel | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const refresh = useCallback(async () => {
    if (client) {
      const next = await readChannelState(client)
      setConfig(next.config)
      setStatus(next.status)
    }
  }, [client])
  useEffect(() => {
    let active = true
    setConfig(null)
    setEditing(null)
    setError(null)
    if (!client || !connected) {
      return
    }
    void Promise.all([getChannels.request(client), getChannelStatus.request(client)])
      .then(([settings, current]) => {
        if (!active) {
          return
        }
        setConfig(getChannels.interpret(settings))
        setStatus(getChannelStatus.interpret(current))
      })
      .catch((reason: unknown) => {
        if (active) {
          setError(String(reason))
        }
      })
    return () => {
      active = false
    }
  }, [client, connected])
  const perform = async (action: () => Promise<void>) => {
    if (busy || !connected) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
  }
  const update = async (patch: AgentChannelSettings) => {
    if (!client) {
      return
    }
    const response = await updateChannels.request(client, patch, { failWhenDisconnected: true })
    setConfig(updateChannels.interpret(response))
    setStatus(getChannelStatus.interpret(await getChannelStatus.request(client)))
  }
  const add = (protocol: AgentChannelProtocol) =>
    setEditing({ id: createNonSecureContextUuid(), name: '', baseUrl: '', enabled: true, protocol })
  const channels = config?.agentChannels ?? []
  const relay = config?.agentChannelRelay
  const disabled = busy || !connected || editing !== null
  return (
    <View>
      <SectionHeader title={t('channels.title', 'Custom channels')} />
      <ChannelError error={error} />
      {!config || !client || !relay ? (
        <ListGroup>
          <ListRow
            title={t('common.retry', 'Retry')}
            disabled={!connected || busy}
            onPress={() => void perform(refresh)}
          />
        </ListGroup>
      ) : (
        <>
          <ListGroup>
            <ListRow
              title={t('channels.enabled', 'Use custom channels')}
              subtitle={
                status?.error ??
                (status?.running
                  ? t('channels.running', 'Running on this host')
                  : t('channels.stopped', 'Not running'))
              }
              accessory={
                <MobileSwitch
                  value={relay.enabled}
                  disabled={disabled}
                  accessibilityLabel={t('channels.enabled', 'Use custom channels')}
                  onValueChange={(enabled) =>
                    void perform(() => update({ agentChannelRelay: { ...relay, enabled } }))
                  }
                />
              }
            />
            <ListRow
              title={t('channels.mode', 'Switching')}
              value={
                relay.mode === 'manual'
                  ? t('channels.manual', 'Manual')
                  : t('channels.auto', 'Automatic')
              }
              disabled={disabled}
              onPress={() =>
                void perform(() =>
                  update({
                    agentChannelRelay: {
                      ...relay,
                      mode: relay.mode === 'manual' ? 'failover' : 'manual'
                    }
                  })
                )
              }
            />
          </ListGroup>
          <MobileRelayFields
            relay={relay}
            disabled={disabled}
            onSave={(next) => perform(() => update({ agentChannelRelay: next }))}
          />
          {(['anthropic', 'openai'] as const).map((protocol) => (
            <View key={protocol}>
              <SectionHeader
                title={
                  protocol === 'anthropic'
                    ? t('channels.claude', 'Claude Code')
                    : t('channels.codex', 'Codex')
                }
              />
              <ListGroup>
                <ListRow
                  title={t('channels.official', 'Official account')}
                  selected={relay.official?.includes(protocol)}
                  disabled={disabled}
                  onPress={() =>
                    void perform(() =>
                      update({
                        agentChannelRelay: {
                          ...relay,
                          official: [...new Set([...(relay.official ?? []), protocol])]
                        }
                      })
                    )
                  }
                />
                {channels
                  .filter((c) => c.protocol === protocol)
                  .map((channel) => (
                    <ListRow
                      key={channel.id}
                      title={channel.name}
                      subtitle={channel.models?.main ?? channel.baseUrl}
                      selected={
                        !relay.official?.includes(protocol) && relay.pinned[protocol] === channel.id
                      }
                      disabled={disabled}
                      onPress={() =>
                        void perform(() =>
                          update({
                            agentChannelRelay: {
                              ...relay,
                              enabled: true,
                              pinned: { ...relay.pinned, [protocol]: channel.id },
                              official: relay.official?.filter((p) => p !== protocol)
                            }
                          })
                        )
                      }
                    />
                  ))}
                <ListRow
                  title={t('channels.add', 'Add channel')}
                  disabled={disabled || editing !== null}
                  onPress={() => add(protocol)}
                />
              </ListGroup>
            </View>
          ))}
          {channels.map((channel, index) => (
            <View key={channel.id}>
              <SectionHeader title={channel.name} />
              <ListGroup>
                <ListRow
                  title={t('channels.edit', 'Edit channel and models')}
                  navigates
                  disabled={disabled || editing !== null}
                  onPress={() => setEditing(channel)}
                />
                <ListRow
                  title={t('channels.available', 'Enabled')}
                  accessory={
                    <MobileSwitch
                      value={channel.enabled}
                      disabled={disabled}
                      accessibilityLabel={channel.name}
                      onValueChange={(enabled) =>
                        void perform(() =>
                          update({
                            agentChannels: channels.map((c) =>
                              c.id === channel.id ? { ...c, enabled } : c
                            )
                          })
                        )
                      }
                    />
                  }
                />
                <ListRow
                  title={t('channels.test', 'Test connection')}
                  subtitle={
                    status?.channels[channel.id]?.health?.error ??
                    (status?.channels[channel.id]?.health?.ok
                      ? t('channels.healthy', 'Last check succeeded')
                      : undefined)
                  }
                  disabled={disabled}
                  onPress={() =>
                    void perform(async () =>
                      setStatus(
                        testChannel.interpret(
                          await testChannel.request(
                            client,
                            { id: channel.id },
                            { failWhenDisconnected: true }
                          )
                        )
                      )
                    )
                  }
                />
                <ListRow
                  title={t('channels.remaining', 'Remaining balance')}
                  value={String(status?.channels[channel.id]?.balance?.remaining ?? '—')}
                  subtitle={
                    status?.channels[channel.id]?.balance?.error ??
                    status?.channels[channel.id]?.balance?.currency
                  }
                />
                <ListRow
                  title={t('channels.clearKey', 'Clear saved API key')}
                  destructive
                  disabled={disabled || !status?.channels[channel.id]?.hasKey}
                  onPress={() =>
                    void perform(async () =>
                      setStatus(
                        clearChannelKey.interpret(
                          await clearChannelKey.request(
                            client,
                            { id: channel.id },
                            { failWhenDisconnected: true }
                          )
                        )
                      )
                    )
                  }
                />
                <ListRow
                  title={t('channels.requests', 'Requests')}
                  value={String(status?.channels[channel.id]?.stats.requests ?? 0)}
                />
                <ListRow
                  title={t('channels.moveUp', 'Move up')}
                  disabled={disabled || index === 0}
                  onPress={() =>
                    void perform(() => {
                      const next = [...channels]
                      ;[next[index - 1], next[index]] = [next[index], next[index - 1]]
                      return update({ agentChannels: next })
                    })
                  }
                />
                <ListRow
                  title={t('channels.delete', 'Delete channel')}
                  destructive
                  disabled={disabled}
                  onPress={() => setRemoving(channel)}
                />
              </ListGroup>
            </View>
          ))}
          {editing ? (
            <MobileChannelEditor
              key={editing.id}
              client={client}
              channel={editing}
              hasKey={status?.channels[editing.id]?.hasKey === true}
              onCancel={() => setEditing(null)}
              onSave={async (channel, key) => {
                if (key) {
                  saveChannelKey.interpret(
                    await saveChannelKey.request(
                      client,
                      { id: channel.id, key },
                      { failWhenDisconnected: true }
                    )
                  )
                }
                await update({
                  agentChannels: channels.some((c) => c.id === channel.id)
                    ? channels.map((c) => (c.id === channel.id ? channel : c))
                    : [...channels, channel]
                })
                setEditing(null)
              }}
            />
          ) : null}
          <SectionHeader title={t('channels.usage', 'Channel usage')} />
          <ListGroup>
            <ListRow
              title={t('common.refresh', 'Refresh')}
              disabled={disabled}
              onPress={() => void perform(refresh)}
            />
            <ListRow
              title={t('channels.balance', 'Refresh balances')}
              disabled={disabled}
              onPress={() =>
                void perform(async () =>
                  setStatus(
                    refreshChannelBalance.interpret(await refreshChannelBalance.request(client, {}))
                  )
                )
              }
            />
            <ListRow
              title={t('channels.reset', 'Reset statistics')}
              disabled={disabled}
              onPress={() =>
                void perform(async () =>
                  setStatus(
                    resetChannelStats.interpret(await resetChannelStats.request(client, {}))
                  )
                )
              }
            />
          </ListGroup>
        </>
      )}
      <MobileAgentShellSetting client={client} connected={connected} />
      <ConfirmModal
        visible={removing !== null}
        title={t('channels.delete', 'Delete channel')}
        message={removing?.name}
        destructive
        onCancel={() => setRemoving(null)}
        onConfirm={() => {
          const channel = removing
          setRemoving(null)
          if (channel) {
            void perform(() =>
              update({ agentChannels: channels.filter((c) => c.id !== channel.id) })
            )
          }
        }}
      />
    </View>
  )
}
