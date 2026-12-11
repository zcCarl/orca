import { useState } from 'react'
import type React from 'react'
import {
  ChevronDown,
  ChevronRight,
  IdCard,
  LayoutGrid,
  Plug,
  SlidersHorizontal
} from 'lucide-react'
import {
  defaultAgentChannelAuthStyle,
  normalizeAgentChannelBaseUrl,
  type AgentChannel
} from '../../../../../../shared/agent-channels/agent-channel-types'
import {
  agentChannelPresets,
  applyAgentChannelPreset,
  type AgentChannelPreset
} from '../../../../../../shared/agent-channels/agent-channel-presets'
import { Button } from '../../../ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '../../../ui/dialog'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { Textarea } from '../../../ui/textarea'
import { SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import { AgentChannelPresetPicker } from './AgentChannelPresetPicker'
import { AgentChannelFormSection } from './AgentChannelFormSection'
import { AgentChannelIcon } from './AgentChannelIcon'
import { AgentChannelApiKeyField } from './AgentChannelApiKeyField'
import { AgentChannelEndpointField } from './AgentChannelEndpointField'
import { AgentChannelModelFields } from './AgentChannelModelFields'
import { formatModelMap, parseModelMap } from './agent-channel-model-map'

type Props = {
  channel: AgentChannel
  isNew: boolean
  hasKey: boolean
  onSave: (channel: AgentChannel, key: string | null) => Promise<void>
  onClose: () => void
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

/** Add or edit a channel the way cc-switch's provider form works: preset, key, address, models. */
export function AgentChannelDialog(props: Props): React.JSX.Element {
  const t = useTranslate()
  const [draft, setDraft] = useState<AgentChannel>(props.channel)
  const [key, setKey] = useState('')
  const [preset, setPreset] = useState<AgentChannelPreset | null>(null)
  const [modelMap, setModelMap] = useState(formatModelMap(props.channel.modelMap))
  const [advanced, setAdvanced] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const anthropic = draft.protocol === 'anthropic'
  const idPrefix = `agent-channel-${draft.id}`
  const update = (patch: Partial<AgentChannel>): void => setDraft((d) => ({ ...d, ...patch }))
  const candidates =
    preset?.endpoints ??
    agentChannelPresets(draft.protocol).find((p) => p.baseUrl === draft.baseUrl)?.endpoints ??
    []

  const save = async (): Promise<void> => {
    const baseUrl = normalizeAgentChannelBaseUrl(draft.baseUrl)
    if (!draft.name.trim()) {
      setError(t('agentChannels.editor.nameRequired', 'Enter a provider name'))
      return
    }
    if (!baseUrl) {
      setError(t('agentChannels.editor.invalidUrl', 'Enter a valid http(s) base URL'))
      return
    }
    if (!props.hasKey && !key.trim()) {
      setError(t('agentChannels.editor.keyRequired', 'Enter the API key for this channel'))
      return
    }
    setSaving(true)
    setError(null)
    const map = parseModelMap(modelMap)
    const models = Object.fromEntries(
      Object.entries(draft.models ?? {}).filter(([, v]) => typeof v === 'string' && v.trim())
    )
    const failure = await settle(
      props.onSave(
        {
          ...draft,
          name: draft.name.trim(),
          baseUrl,
          modelMap: map,
          models: Object.keys(models).length ? models : undefined,
          testModel: draft.testModel?.trim() || undefined,
          notes: draft.notes?.trim() || undefined
        },
        key.trim() || null
      )
    )
    setSaving(false)
    if (failure) {
      setError(failure)
    }
  }

  const title = props.isNew
    ? anthropic
      ? t('agentChannels.dialog.addClaude', 'Add Claude Code provider')
      : t('agentChannels.dialog.addCodex', 'Add Codex provider')
    : t('agentChannels.dialog.edit', 'Edit provider')

  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : props.onClose())}>
      <DialogContent scrollable className="sm:max-w-2xl">
        <DialogHeader>
          <div className="flex items-center gap-3">
            {draft.name || draft.icon ? (
              <AgentChannelIcon
                name={draft.name}
                icon={draft.icon}
                color={draft.iconColor}
                className="size-9 rounded-lg p-1.5 text-base"
              />
            ) : (
              <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Plug className="size-4" />
              </span>
            )}
            <div className="min-w-0 space-y-1">
              <DialogTitle>{title}</DialogTitle>
              <DialogDescription>
                {anthropic
                  ? t('agentChannels.dialog.claudeApi', 'Anthropic Messages API')
                  : t('agentChannels.dialog.codexApi', 'OpenAI Responses API')}
              </DialogDescription>
            </div>
          </div>
        </DialogHeader>
        <div className="space-y-5">
          {props.isNew ? (
            <AgentChannelFormSection
              icon={LayoutGrid}
              title={t('agentChannels.preset.title', 'Preset providers')}
            >
              <AgentChannelPresetPicker
                protocol={draft.protocol}
                selected={preset?.name ?? null}
                onSelect={(next) => {
                  setPreset(next)
                  setDraft((d) =>
                    next
                      ? applyAgentChannelPreset(d, next)
                      : {
                          ...d,
                          name: '',
                          baseUrl: '',
                          websiteUrl: undefined,
                          apiKeyUrl: undefined,
                          icon: undefined,
                          iconColor: undefined,
                          models: undefined,
                          authStyle: defaultAgentChannelAuthStyle(d.protocol)
                        }
                  )
                }}
              />
            </AgentChannelFormSection>
          ) : null}
          <AgentChannelFormSection
            icon={IdCard}
            title={t('agentChannels.section.basics', 'Basics')}
          >
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-name`}>
                  {t('agentChannels.editor.name', 'Provider name')} *
                </Label>
                <Input
                  id={`${idPrefix}-name`}
                  value={draft.name}
                  onChange={(e) => update({ name: e.target.value })}
                  placeholder={t('agentChannels.editor.namePlaceholder', 'e.g. My relay')}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor={`${idPrefix}-notes`}>
                  {t('agentChannels.editor.notes', 'Notes')}
                </Label>
                <Input
                  id={`${idPrefix}-notes`}
                  value={draft.notes ?? ''}
                  onChange={(e) => update({ notes: e.target.value })}
                  placeholder={t('agentChannels.editor.notesPlaceholder', 'e.g. company account')}
                />
              </div>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor={`${idPrefix}-site`}>
                {t('agentChannels.editor.website', 'Website')}
              </Label>
              <Input
                id={`${idPrefix}-site`}
                value={draft.websiteUrl ?? ''}
                onChange={(e) => update({ websiteUrl: e.target.value })}
                placeholder={t(
                  'agentChannels.editor.websitePlaceholder',
                  'https://example.com (optional)'
                )}
                spellCheck={false}
              />
            </div>
          </AgentChannelFormSection>
          <AgentChannelFormSection
            icon={Plug}
            title={t('agentChannels.section.connection', 'Connection')}
          >
            <AgentChannelApiKeyField
              id={`${idPrefix}-key`}
              value={key}
              onChange={setKey}
              hasSavedKey={props.hasKey}
              getKeyUrl={draft.apiKeyUrl ?? draft.websiteUrl}
            />
            <AgentChannelEndpointField
              id={`${idPrefix}-url`}
              value={draft.baseUrl}
              onChange={(baseUrl) => update({ baseUrl })}
              candidates={candidates}
              placeholder={
                anthropic
                  ? t('agentChannels.endpoint.placeholderClaude', 'https://your-api-endpoint.com')
                  : t('agentChannels.endpoint.placeholderCodex', 'https://your-api-endpoint.com/v1')
              }
              hint={
                anthropic
                  ? t(
                      'agentChannels.endpoint.hintClaude',
                      '💡 An address compatible with the Claude API, without a trailing slash.'
                    )
                  : t(
                      'agentChannels.endpoint.hintCodex',
                      '💡 An address compatible with the OpenAI Responses API, usually ending in /v1.'
                    )
              }
            />
            {anthropic ? (
              <div className="space-y-1.5">
                <Label>{t('agentChannels.editor.authStyle', 'Auth field')}</Label>
                <SettingsSegmentedControl
                  value={draft.authStyle ?? defaultAgentChannelAuthStyle(draft.protocol)}
                  onChange={(authStyle) => update({ authStyle })}
                  size="sm"
                  options={[
                    {
                      value: 'bearer',
                      label: t('agentChannels.editor.authBearer', 'ANTHROPIC_AUTH_TOKEN (default)')
                    },
                    {
                      value: 'x-api-key',
                      label: t('agentChannels.editor.authApiKey', 'ANTHROPIC_API_KEY')
                    },
                    { value: 'both', label: t('agentChannels.editor.authBoth', 'Both') }
                  ]}
                />
                <p className="text-xs text-muted-foreground">
                  {t(
                    'agentChannels.editor.authHint',
                    'AUTH_TOKEN is sent as a Bearer token and API_KEY as x-api-key; use what your provider documents.'
                  )}
                </p>
              </div>
            ) : null}
          </AgentChannelFormSection>
          <AgentChannelModelFields
            channel={draft}
            draftKey={key}
            onChange={(models) => update({ models })}
          />
          <section className="space-y-3 border-t border-border/60 pt-4">
            <Button
              type="button"
              variant="ghost"
              size="xs"
              aria-expanded={advanced}
              onClick={() => setAdvanced(!advanced)}
            >
              {advanced ? <ChevronDown /> : <ChevronRight />}
              <SlidersHorizontal />
              {t('agentChannels.editor.advanced', 'Advanced')}
            </Button>
            {advanced ? (
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1.5">
                  <Label htmlFor={`${idPrefix}-test-model`}>
                    {t('agentChannels.editor.testModel', 'Health check model')}
                  </Label>
                  <Input
                    id={`${idPrefix}-test-model`}
                    value={draft.testModel ?? ''}
                    onChange={(e) => update({ testModel: e.target.value })}
                    placeholder={t(
                      'agentChannels.editor.testModelPlaceholder',
                      'Empty: list models only'
                    )}
                    spellCheck={false}
                    variant="code"
                  />
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor={`${idPrefix}-model-map`}>
                    {t('agentChannels.editor.modelMap', 'Exact model mapping')}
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
            ) : null}
          </section>
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={props.onClose} disabled={saving}>
            {t('agentChannels.editor.cancel', 'Cancel')}
          </Button>
          <Button type="button" onClick={() => void save()} disabled={saving}>
            {t('agentChannels.editor.save', 'Save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
