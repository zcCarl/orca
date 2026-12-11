import { useState } from 'react'
import type React from 'react'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Textarea } from '../../../ui/textarea'
import { SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import {
  defaultAgentChannelAuthStyle,
  normalizeAgentChannelBaseUrl,
  type AgentChannel,
  type AgentChannelAuthStyle
} from '../../../../../../shared/agent-channels/agent-channel-types'

export function formatModelMap(map: AgentChannel['modelMap']): string {
  return Object.entries(map ?? {})
    .map(([from, to]) => `${from}=${to}`)
    .join('\n')
}

export function parseModelMap(text: string): Record<string, string> | undefined {
  const entries = text
    .split(/\r?\n/)
    .map((line) => line.split('='))
    .filter((parts) => parts.length >= 2 && parts[0].trim() && parts.slice(1).join('=').trim())
    .map((parts) => [parts[0].trim(), parts.slice(1).join('=').trim()] as const)
  return entries.length ? Object.fromEntries(entries) : undefined
}

/** The error message a save failed with, or null. */
async function settle(work: Promise<void>): Promise<string | null> {
  try {
    await work
    return null
  } catch (caught) {
    return caught instanceof Error ? caught.message : String(caught)
  }
}

type Props = {
  channel: AgentChannel
  hasKey: boolean
  onSave: (channel: AgentChannel, key: string | null) => Promise<void>
  onCancel: () => void
}

export function AgentChannelEditor({
  channel,
  hasKey,
  onSave,
  onCancel
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [name, setName] = useState(channel.name)
  const [baseUrl, setBaseUrl] = useState(channel.baseUrl)
  const [key, setKey] = useState('')
  const [authStyle, setAuthStyle] = useState<AgentChannelAuthStyle>(
    channel.authStyle ?? defaultAgentChannelAuthStyle(channel.protocol)
  )
  const [testModel, setTestModel] = useState(channel.testModel ?? '')
  const [modelMap, setModelMap] = useState(formatModelMap(channel.modelMap))
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const idPrefix = `agent-channel-${channel.id}`

  const save = async (): Promise<void> => {
    const url = normalizeAgentChannelBaseUrl(baseUrl)
    if (!url) {
      setError(t('agentChannels.editor.invalidUrl', 'Enter a valid http(s) base URL'))
      return
    }
    if (!hasKey && !key.trim()) {
      setError(t('agentChannels.editor.keyRequired', 'Enter the API key for this channel'))
      return
    }
    setSaving(true)
    setError(null)
    const map = parseModelMap(modelMap)
    const failure = await settle(
      onSave(
        {
          id: channel.id,
          name: name.trim() || url,
          protocol: channel.protocol,
          baseUrl: url,
          enabled: channel.enabled,
          authStyle,
          ...(map ? { modelMap: map } : {}),
          ...(testModel.trim() ? { testModel: testModel.trim() } : {})
        },
        key.trim() ? key.trim() : null
      )
    )
    setSaving(false)
    if (failure) {
      setError(failure)
    }
  }

  const urlHint =
    channel.protocol === 'anthropic' ? 'https://relay.example.com' : 'https://relay.example.com/v1'

  return (
    <div className="space-y-3 rounded-md border border-border/60 bg-muted/20 px-3 py-3">
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-name`}>{t('agentChannels.editor.name', 'Name')}</Label>
          <Input
            id={`${idPrefix}-name`}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t('agentChannels.editor.namePlaceholder', 'My relay')}
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-url`}>{t('agentChannels.editor.baseUrl', 'Base URL')}</Label>
          <Input
            id={`${idPrefix}-url`}
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder={urlHint}
            autoCapitalize="none"
            autoCorrect="off"
            autoComplete="off"
            spellCheck={false}
            variant="code"
          />
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${idPrefix}-key`}>{t('agentChannels.editor.apiKey', 'API key')}</Label>
        <Input
          id={`${idPrefix}-key`}
          type="password"
          value={key}
          onChange={(e) => setKey(e.target.value)}
          placeholder={
            hasKey
              ? t('agentChannels.editor.keyKept', 'Saved. Leave empty to keep it')
              : t('agentChannels.editor.keyPlaceholder', 'sk-...')
          }
          autoComplete="off"
          spellCheck={false}
          variant="code"
        />
        <p className="text-xs text-muted-foreground">
          {t(
            'agentChannels.editor.keyHint',
            'Stored encrypted on this computer. Agents only ever see Orca’s local relay token.'
          )}
        </p>
      </div>
      <div className="space-y-1.5">
        <Label>{t('agentChannels.editor.authStyle', 'Authentication header')}</Label>
        <SettingsSegmentedControl
          value={authStyle}
          onChange={setAuthStyle}
          size="sm"
          options={[
            { value: 'both', label: t('agentChannels.editor.authBoth', 'Both') },
            { value: 'x-api-key', label: t('agentChannels.editor.authApiKey', 'x-api-key') },
            { value: 'bearer', label: t('agentChannels.editor.authBearer', 'Bearer') }
          ]}
        />
      </div>
      <div className="grid grid-cols-2 gap-3">
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-test-model`}>
            {t('agentChannels.editor.testModel', 'Health check model')}
          </Label>
          <Input
            id={`${idPrefix}-test-model`}
            value={testModel}
            onChange={(e) => setTestModel(e.target.value)}
            placeholder={t('agentChannels.editor.testModelPlaceholder', 'Empty: list models only')}
            spellCheck={false}
            variant="code"
          />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${idPrefix}-model-map`}>
            {t('agentChannels.editor.modelMap', 'Model mapping')}
          </Label>
          <Textarea
            id={`${idPrefix}-model-map`}
            value={modelMap}
            onChange={(e) => setModelMap(e.target.value)}
            placeholder={t(
              'agentChannels.editor.modelMapPlaceholder',
              'claude-sonnet-4-5=relay-sonnet\n*=default-model'
            )}
            rows={2}
            spellCheck={false}
            variant="code"
          />
        </div>
      </div>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
          {t('agentChannels.editor.cancel', 'Cancel')}
        </Button>
        <Button type="button" size="sm" onClick={() => void save()} disabled={saving}>
          {t('agentChannels.editor.save', 'Save')}
        </Button>
      </div>
    </div>
  )
}
