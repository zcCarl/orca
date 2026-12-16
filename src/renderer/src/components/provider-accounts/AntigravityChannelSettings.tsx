import { useEffect, useState } from 'react'
import { refreshAntigravityChatAuthDetection } from '@/runtime/provider-accounts/sign-in/antigravity-chat-auth-detection'
import { useTranslate } from '@/i18n/use-translate'
import { callAntigravityChatAuthConfig } from '@/runtime/provider-accounts/sign-in/runtime-antigravity-accounts-client'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import {
  switchAgyChannel,
  type AntigravityChatAuthConfig
} from '../../../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import { Button } from '../ui/button'

export function AntigravityChannelSettings({ owner }: { owner: RuntimeClientTarget }) {
  const t = useTranslate()
  const [config, setConfig] = useState<AntigravityChatAuthConfig | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const active = config?.method === 'gemini-api-key' ? config.channelUrl : undefined
  useEffect(() => {
    let live = true
    void callAntigravityChatAuthConfig(owner).then(
      (next) => {
        if (live) {
          setConfig(next)
          setFailed(!next)
        }
      },
      () => live && setFailed(true)
    )
    return () => {
      live = false
    }
  }, [owner])

  async function apply() {
    setBusy(true)
    setFailed(false)
    try {
      const current = await callAntigravityChatAuthConfig(owner)
      if (!current || JSON.stringify(current) !== JSON.stringify(config)) {
        setConfig(current)
        setFailed(true)
        return
      }
      const next = await callAntigravityChatAuthConfig(owner, switchAgyChannel(current, undefined))
      setConfig(next)
      void refreshAntigravityChatAuthDetection(owner, { force: true })
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }

  if (!active) {
    return null
  }
  return (
    <div className="space-y-2 py-3">
      <p className="break-all text-sm">
        {t('agentChannels.agy.active', 'Active channel: {{origin}}', { origin: active })}
      </p>
      <Button variant="outline" size="sm" disabled={busy} onClick={() => void apply()}>
        {t('agentChannels.agy.disable', 'Restore previous sign-in')}
      </Button>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {t('agentChannels.agy.error', 'Could not restore sign-in.')}
        </p>
      )}
    </div>
  )
}
