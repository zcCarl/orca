import { useState } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Checkbox } from '../../../ui/checkbox'
import { Input } from '../../../ui/input'
import { createNonSecureContextUuid as uuid } from '../../../../../../shared/identifiers/non-secure-context-uuid'
import {
  AGENT_CHANNEL_PROTOCOLS,
  normalizeAgentChannelBaseUrl,
  type AgentChannel,
  type AgentChannelProtocol
} from '../../../../../../shared/agent-channels/agent-channel-types'
import { channelKeyId } from '../../../../../../shared/agent-channels/channel-provider'
import { useAgentChannelsApi } from './agent-channels-api'

export const protocolNames = {
  anthropic: 'Claude · Anthropic',
  openai: 'Codex · OpenAI Responses',
  gemini: 'AGY · Gemini v1beta'
}

function endpoint(value: string) {
  const base = normalizeAgentChannelBaseUrl(value)
  if (!base) {
    return null
  }
  const url = new URL(base)
  return !url.username &&
    !url.password &&
    !url.search &&
    !url.hash &&
    (url.protocol === 'https:' || ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname))
    ? base
    : null
}
function draftFor(protocol: AgentChannelProtocol, rows: AgentChannel[]) {
  const row = rows.find((c) => c.protocol === protocol)
  return {
    protocol,
    row,
    enabled: !!row?.enabled,
    url: row?.provider?.ownUrl ? row.baseUrl : '',
    key: '',
    inherit: !row?.provider?.override,
    map: JSON.stringify(row?.modelMap ?? {}),
    test: row?.testModel ?? ''
  }
}
export function ProviderEditor({
  rows,
  save,
  close
}: {
  rows: AgentChannel[]
  save: (next: AgentChannel[]) => Promise<void>
  close: () => void
}) {
  const t = useTranslate(),
    api = useAgentChannelsApi(),
    first = rows[0]
  const [name, setName] = useState(first?.name ?? ''),
    [url, setUrl] = useState(first?.provider?.baseUrl ?? ''),
    [key, setKey] = useState('')
  const [drafts, setDrafts] = useState(() => AGENT_CHANNEL_PROTOCOLS.map((p) => draftFor(p, rows)))
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false)
  async function submit() {
    setError('')
    const invalid = t(
      'agentChannels.provider.invalid',
      'Check the provider name, HTTPS or loopback URL, keys and JSON model mappings. A different origin requires its own key.'
    )
    try {
      const baseUrl = endpoint(url),
        id = first?.provider?.id ?? uuid(),
        revision = key.trim() ? uuid() : (first?.provider?.revision ?? uuid())
      if (!name.trim() || !baseUrl || !drafts.some((d) => d.enabled)) {
        throw new Error(invalid)
      }
      const keys = new Map<string, string>()
      const next: AgentChannel[] = []
      for (const d of drafts) {
        if (!d.enabled && !d.row) {
          continue
        }
        const target = d.url.trim() ? endpoint(d.url) : baseUrl
        if (!target) {
          throw new Error(invalid)
        }
        const own = !d.inherit || !!d.key.trim()
        if (!own && new URL(target).origin !== new URL(baseUrl).origin) {
          throw new Error(invalid)
        }
        const override = own ? (d.key.trim() ? uuid() : d.row?.provider?.override) : undefined
        if (own && !override) {
          throw new Error(invalid)
        }
        const map = JSON.parse(d.map.trim() || '{}')
        if (
          !map ||
          typeof map !== 'object' ||
          Array.isArray(map) ||
          Object.entries(map).some(([k, v]) => !k.trim() || typeof v !== 'string' || !v.trim())
        ) {
          throw new Error(invalid)
        }
        const row: AgentChannel = {
          ...d.row,
          id: d.row?.id ?? uuid(),
          name: name.trim(),
          protocol: d.protocol,
          enabled: d.enabled,
          baseUrl: target,
          provider: { id, revision, baseUrl, override, ownUrl: !!d.url.trim() },
          modelMap: map,
          testModel: d.test.trim() || undefined
        }
        const secret = (own ? d.key : key).trim(),
          slot = channelKeyId(row)
        if (secret) {
          keys.set(slot, secret)
        } else if (!rows.some((c) => channelKeyId(c) === slot)) {
          throw new Error(invalid)
        }
        next.push(row)
      }
      const affected = next.map((c) => `${protocolNames[c.protocol]} · ${c.baseUrl}`).join('\n')
      if (
        !window.confirm(
          `${t(
            'agentChannels.provider.confirm',
            'Save changes to the following routes? Shared credentials apply only to the selected provider.'
          )}\n${affected}`
        )
      ) {
        return
      }
      setBusy(true)
      for (const [slot, value] of keys) {
        await api.saveKey(slot, value)
      }
      await save(next)
      close()
    } catch {
      setError(invalid)
    } finally {
      setBusy(false)
    }
  }
  return (
    <fieldset disabled={busy} className="space-y-3 rounded-lg border p-3 text-sm">
      <Input
        placeholder={t('agentChannels.provider.name', 'Provider name')}
        value={name}
        onChange={(e) => setName(e.target.value)}
      />
      <div className="grid grid-cols-2 gap-2">
        <Input
          placeholder={t('agentChannels.provider.example', 'https://gateway.example.com')}
          value={url}
          onChange={(e) => setUrl(e.target.value)}
        />
        <Input
          autoComplete="new-password"
          type="password"
          placeholder={t('agentChannels.provider.secret', 'Shared key · blank keeps saved key')}
          value={key}
          onChange={(e) => setKey(e.target.value)}
        />
      </div>
      {drafts.map((d) => {
        const patch = (v: Partial<typeof d>) =>
          setDrafts((all) => all.map((x) => (x.protocol === d.protocol ? { ...x, ...v } : x)))
        return (
          <div className="space-y-2 border-t pt-3" key={d.protocol}>
            <label className="flex items-center gap-2 font-medium">
              <Checkbox
                checked={d.enabled}
                onCheckedChange={(v) => patch({ enabled: v === true })}
              />
              {protocolNames[d.protocol]}
            </label>
            {(d.enabled || d.row) && (
              <>
                <div className="grid grid-cols-2 gap-2">
                  <Input
                    placeholder={t('agentChannels.provider.url', 'Inherit provider URL')}
                    value={d.url}
                    onChange={(e) => patch({ url: e.target.value })}
                  />
                  <label className="flex items-center gap-2">
                    <Checkbox
                      checked={d.inherit}
                      onCheckedChange={(v) => patch({ inherit: v === true, key: '' })}
                    />
                    {t('agentChannels.provider.inherit', 'Use shared key')}
                  </label>
                </div>
                {!d.inherit && (
                  <Input
                    type="password"
                    autoComplete="new-password"
                    placeholder={t(
                      'agentChannels.provider.own',
                      'Separate key · blank keeps saved key'
                    )}
                    value={d.key}
                    onChange={(e) => patch({ key: e.target.value })}
                  />
                )}
                <div className="grid grid-cols-2 gap-2">
                  <label>
                    {t('agentChannels.provider.map', 'Model map · JSON')}
                    <Input value={d.map} onChange={(e) => patch({ map: e.target.value })} />
                  </label>
                  <label>
                    {t('agentChannels.provider.test', 'Test model')}
                    <Input value={d.test} onChange={(e) => patch({ test: e.target.value })} />
                  </label>
                </div>
              </>
            )}
          </div>
        )
      })}
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      <div className="flex gap-2">
        <Button size="sm" onClick={() => void submit()}>
          {t('agentChannels.provider.save', 'Save provider')}
        </Button>
        <Button size="sm" variant="outline" onClick={close}>
          {t('agentChannels.provider.cancel', 'Cancel')}
        </Button>
      </div>
    </fieldset>
  )
}
