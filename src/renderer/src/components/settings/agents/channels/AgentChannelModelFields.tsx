import { useAgentChannelsApi } from './agent-channels-api'
import type { AgentChannelsApi } from '../../../../../../preload/api/agent-channels/agent-channels-bridge'
import { useState } from 'react'
import type React from 'react'
import { Boxes, ListRestart } from 'lucide-react'
import type {
  AgentChannel,
  AgentChannelModels
} from '../../../../../../shared/agent-channels/agent-channel-types'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { AgentChannelFormSection } from './AgentChannelFormSection'

type Role = keyof AgentChannelModels

type Props = {
  channel: AgentChannel
  /** A key typed into the form, used before the channel's key is saved. */
  draftKey: string
  onChange: (models: AgentChannelModels) => void
}

async function fetchModels(
  api: AgentChannelsApi,
  channel: AgentChannel,
  key: string,
  done: (models: string[] | null, error?: string) => void
): Promise<void> {
  try {
    done(
      await api.listModels({
        protocol: channel.protocol,
        baseUrl: channel.baseUrl,
        authStyle: channel.authStyle,
        ...(key ? { key } : {}),
        channelId: channel.id
      })
    )
  } catch (error) {
    done(null, error instanceof Error ? error.message : String(error))
  }
}

/** cc-switch's model block: main plus per-family defaults, with the channel's model list as suggestions. */
export function AgentChannelModelFields({ channel, draftKey, onChange }: Props): React.JSX.Element {
  const t = useTranslate()
  const api = useAgentChannelsApi()
  const [available, setAvailable] = useState<string[]>([])
  const [status, setStatus] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const listId = `agent-channel-${channel.id}-models`
  const roles: { role: Role; label: string }[] =
    channel.protocol === 'anthropic'
      ? [
          { role: 'main', label: t('agentChannels.models.main', 'Main model') },
          { role: 'haiku', label: t('agentChannels.models.haiku', 'Haiku default model') },
          { role: 'sonnet', label: t('agentChannels.models.sonnet', 'Sonnet default model') },
          { role: 'opus', label: t('agentChannels.models.opus', 'Opus default model') }
        ]
      : [{ role: 'main', label: t('agentChannels.models.model', 'Model') }]
  const load = (): void => {
    setLoading(true)
    setStatus(null)
    void fetchModels(api, channel, draftKey.trim(), (models, error) => {
      setLoading(false)
      if (models) {
        setAvailable(models)
        setStatus(
          t('agentChannels.models.loaded', '{{count}} models available', { count: models.length })
        )
      } else {
        setStatus(error ?? '')
      }
    })
  }
  return (
    <AgentChannelFormSection
      icon={Boxes}
      title={t('agentChannels.models.title', 'Models')}
      action={
        <Button type="button" variant="ghost" size="xs" disabled={loading} onClick={load}>
          <ListRestart className="size-3" />
          {t('agentChannels.models.fetch', 'Fetch model list')}
        </Button>
      }
    >
      <div className="grid grid-cols-2 gap-3">
        {roles.map(({ role, label }) => (
          <div key={role} className="space-y-1.5">
            <Label htmlFor={`${listId}-${role}`}>{label}</Label>
            <Input
              id={`${listId}-${role}`}
              list={listId}
              value={channel.models?.[role] ?? ''}
              onChange={(e) => onChange({ ...channel.models, [role]: e.target.value })}
              placeholder={t('agentChannels.models.placeholder', 'Optional')}
              spellCheck={false}
              variant="code"
            />
          </div>
        ))}
      </div>
      <datalist id={listId}>
        {available.map((model) => (
          <option key={model} value={model} />
        ))}
      </datalist>
      <p className="text-xs text-muted-foreground">
        {status ??
          (channel.protocol === 'anthropic'
            ? t(
                'agentChannels.models.hint',
                '💡 Empty keeps the model Claude Code asks for. Haiku, Sonnet and Opus requests use their own default.'
              )
            : t('agentChannels.models.hintOpenai', '💡 Empty keeps the model Codex asks for.'))}
      </p>
    </AgentChannelFormSection>
  )
}
