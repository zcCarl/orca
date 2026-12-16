import type React from 'react'
import { ExternalLink } from 'lucide-react'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { useTranslate } from '@/i18n/use-translate'
import { openAppHttpLink } from '@/lib/browser/navigation/app-http-link-open'

type Props = {
  id: string
  value: string
  onChange: (value: string) => void
  hasSavedKey: boolean
  /** Where the provider hands out keys, shown as "Get API key ↗". */
  getKeyUrl?: string
}

export function AgentChannelApiKeyField(props: Props): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={props.id}>
          {t('agentChannels.editor.apiKey', 'Channel API key')}
          {props.hasSavedKey ? null : ' *'}
        </Label>
        {props.getKeyUrl ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={(event) => openAppHttpLink(props.getKeyUrl ?? '', { event })}
          >
            {t('agentChannels.editor.getKey', 'Get API key')}
            <ExternalLink className="size-3" />
          </Button>
        ) : null}
      </div>
      <div className="relative">
        <Input
          id={props.id}
          type="password"
          value={props.value}
          onChange={(e) => props.onChange(e.target.value)}
          placeholder={
            props.hasSavedKey
              ? t('agentChannels.editor.keyKept', 'Saved. Leave empty to keep it')
              : t('agentChannels.editor.keyPlaceholder', 'sk-...')
          }
          autoComplete="off"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          variant="code"
        />
      </div>
      <p className="text-xs text-muted-foreground">
        {t(
          'agentChannels.editor.keyHint',
          'Stored encrypted on this computer. Agents only ever see Orca’s local relay token.'
        )}
      </p>
    </div>
  )
}
