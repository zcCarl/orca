import { useAgentChannelsApi } from './agent-channels-api'
import type { AgentChannelsApi } from '../../../../../../preload/api/agent-channels/agent-channels-bridge'
import { useState } from 'react'
import type React from 'react'
import { Check, Gauge, Plus } from 'lucide-react'
import { normalizeAgentChannelBaseUrl } from '../../../../../../shared/agent-channels/agent-channel-types'
import type { AgentChannelEndpointProbe } from '../../../../../../shared/agent-channels/agent-channel-status'
import { Button } from '../../../ui/button'
import { Input } from '../../../ui/input'
import { Label } from '../../../ui/label'
import { useTranslate } from '@/i18n/use-translate'

type Props = {
  id: string
  value: string
  onChange: (value: string) => void
  /** Alternative addresses from the preset; the speed test also includes the current one. */
  candidates: readonly string[]
  hint: string
  placeholder: string
}

async function probe(
  api: AgentChannelsApi,
  urls: readonly string[],
  done: (results: AgentChannelEndpointProbe[]) => void
): Promise<void> {
  try {
    done(await api.probeEndpoints([...urls]))
  } catch {
    done(urls.map((url) => ({ url, ok: false })))
  }
}

/** Request address plus cc-switch's "manage and speed test" list of candidate endpoints. */
export function AgentChannelEndpointField(props: Props): React.JSX.Element {
  const t = useTranslate()
  const api = useAgentChannelsApi()
  const [open, setOpen] = useState(false)
  const [extra, setExtra] = useState<string[]>([])
  const [draft, setDraft] = useState('')
  const [results, setResults] = useState<Record<string, AgentChannelEndpointProbe>>({})
  const [testing, setTesting] = useState(false)
  const current = normalizeAgentChannelBaseUrl(props.value)
  const urls = [...new Set([...(current ? [current] : []), ...props.candidates, ...extra])]
  const runTest = (): void => {
    setTesting(true)
    void probe(api, urls, (list) => {
      setResults(Object.fromEntries(list.map((r) => [r.url, r])))
      setTesting(false)
    })
  }
  const addDraft = (): void => {
    const url = normalizeAgentChannelBaseUrl(draft)
    if (url) {
      setExtra((list) => [...list, url])
      setDraft('')
    }
  }
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={props.id}>{t('agentChannels.editor.baseUrl', 'Request URL')} *</Label>
        <Button type="button" variant="ghost" size="xs" onClick={() => setOpen(!open)}>
          <Gauge className="size-3" />
          {t('agentChannels.endpoint.manage', 'Manage & speed test')}
        </Button>
      </div>
      <Input
        id={props.id}
        value={props.value}
        onChange={(e) => props.onChange(e.target.value)}
        placeholder={props.placeholder}
        autoCapitalize="none"
        autoCorrect="off"
        autoComplete="off"
        spellCheck={false}
        variant="code"
      />
      <p className="text-xs text-muted-foreground">{props.hint}</p>
      {open ? (
        <div className="space-y-2 rounded-md border border-border/60 bg-muted/20 p-2">
          {urls.map((url) => {
            const result = results[url]
            const selected = url === current
            return (
              <button
                key={url}
                type="button"
                onClick={() => props.onChange(url)}
                className="flex w-full items-center justify-between gap-2 rounded-sm px-2 py-1 text-left hover:bg-accent"
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <Check
                    className={selected ? 'size-3.5 shrink-0' : 'size-3.5 shrink-0 opacity-0'}
                  />
                  <span className="truncate font-mono text-xs">{url}</span>
                </span>
                <span
                  className={
                    result && !result.ok
                      ? 'shrink-0 text-xs text-destructive'
                      : 'shrink-0 text-xs text-muted-foreground'
                  }
                >
                  {result
                    ? result.ok
                      ? t('agentChannels.endpoint.latency', '{{ms}} ms', {
                          ms: result.latencyMs ?? 0
                        })
                      : t('agentChannels.endpoint.unreachable', 'Unreachable')
                    : ''}
                </span>
              </button>
            )
          })}
          <div className="flex items-center gap-2">
            <Input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault()
                  addDraft()
                }
              }}
              placeholder={t('agentChannels.endpoint.add', 'Add another address')}
              density="compact"
              spellCheck={false}
            />
            <Button
              type="button"
              variant="outline"
              size="icon-sm"
              aria-label={t('agentChannels.endpoint.add', 'Add another address')}
              onClick={addDraft}
            >
              <Plus />
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={testing || urls.length === 0}
              onClick={runTest}
            >
              {t('agentChannels.endpoint.test', 'Speed test')}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}
