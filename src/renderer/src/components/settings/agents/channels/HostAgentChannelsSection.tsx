import { useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import type { AgentChannelSettings } from '../../../../../../shared/agent-channels/agent-channel-types'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { useTranslate } from '@/i18n/use-translate'
import type { SettingsHostScope } from '../../host-scope/settings-host-scope'
import { AntigravityChannelSettings } from '../../../provider-accounts/AntigravityChannelSettings'
import { AgentChannelsSection } from './AgentChannelsSection'
import { AgentChannelsApiContext, createHostAgentChannelsApi } from './agent-channels-api'

export function HostAgentChannelsSection({ hostScope }: { hostScope: SettingsHostScope }) {
  const t = useTranslate()
  const environmentId =
    hostScope.target.kind === 'environment' ? hostScope.target.environmentId : null
  const target = useMemo<SettingsHostScope['target']>(
    () => (environmentId ? { kind: 'environment', environmentId } : { kind: 'local' }),
    [environmentId]
  )
  const owner = environmentId ?? 'local'
  const [loaded, setLoaded] = useState<{ owner: string; settings: AgentChannelSettings } | null>(
    null
  )
  const [error, setError] = useState<string | null>(null)
  const api = useMemo(() => createHostAgentChannelsApi(target), [target])
  useEffect(() => {
    let live = true
    setError(null)
    if (hostScope.available === false) {
      setError(t('agentChannels.hostUnavailable', 'This host is unavailable.'))
      return
    }
    void callRuntimeRpc<AgentChannelSettings>(target, 'settings.agentChannels.get')
      .then((settings) => {
        if (live) {
          setLoaded({ owner, settings })
        }
      })
      .catch((reason: unknown) => {
        if (live) {
          setError(String(reason))
        }
      })
    return () => {
      live = false
    }
  }, [owner, target, hostScope.available, t])
  if (error) {
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        {error}
      </p>
    )
  }
  if (loaded?.owner !== owner) {
    return (
      <p className="text-sm text-muted-foreground">
        {t('agentChannels.loading', 'Loading custom channels…')}
      </p>
    )
  }
  const updateSettings = async (updates: Partial<GlobalSettings>) => {
    try {
      const settings = await callRuntimeRpc<AgentChannelSettings>(
        target,
        'settings.agentChannels.update',
        updates
      )
      setLoaded({ owner, settings })
    } catch (reason) {
      toast.error(String(reason))
      throw reason
    }
  }
  return (
    <AgentChannelsApiContext value={api}>
      <AntigravityChannelSettings key={`${owner}legacy`} owner={target} />
      <AgentChannelsSection
        key={owner}
        settings={loaded.settings}
        updateSettings={updateSettings}
      />
    </AgentChannelsApiContext>
  )
}
