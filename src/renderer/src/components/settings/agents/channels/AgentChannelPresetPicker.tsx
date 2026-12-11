import { useState } from 'react'
import type React from 'react'
import { PencilLine, Search } from 'lucide-react'
import {
  AGENT_CHANNEL_PRESET_CATEGORIES,
  agentChannelPresets,
  type AgentChannelPreset,
  type AgentChannelPresetCategory
} from '../../../../../../shared/agent-channels/agent-channel-presets'
import type { AgentChannelProtocol } from '../../../../../../shared/agent-channels/agent-channel-types'
import { cn } from '@/lib/class-names'
import { Input } from '../../../ui/input'
import { SettingsSegmentedControl } from '../../form-controls/SettingsFormControls'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { AgentChannelIcon } from './AgentChannelIcon'

type Filter = 'all' | AgentChannelPresetCategory

function categoryLabel(category: AgentChannelPresetCategory, t: Translate): string {
  switch (category) {
    case 'cn_official':
      return t('agentChannels.preset.category.cnOfficial', 'Model vendors')
    case 'aggregator':
      return t('agentChannels.preset.category.aggregator', 'Aggregators')
    case 'third_party':
      return t('agentChannels.preset.category.thirdParty', 'Third-party relays')
    case 'cloud':
      return t('agentChannels.preset.category.cloud', 'Cloud providers')
    case 'local':
      return t('agentChannels.preset.category.local', 'Local models')
  }
}

type TileProps = {
  label: string
  icon: React.ReactNode
  active: boolean
  title?: string
  onClick: () => void
}

function PresetTile({ label, icon, active, title, onClick }: TileProps): React.JSX.Element {
  return (
    <button
      type="button"
      aria-pressed={active}
      data-current={active || undefined}
      title={title ?? label}
      onClick={onClick}
      className={cn(
        'flex h-9 min-w-0 items-center gap-2 rounded-md border px-2 text-left text-sm transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none',
        active ? 'border-ring bg-accent font-medium' : 'border-border/60'
      )}
    >
      {icon}
      <span className="truncate">{label}</span>
    </button>
  )
}

type Props = {
  protocol: AgentChannelProtocol
  selected: string | null
  onSelect: (preset: AgentChannelPreset | null) => void
}

/** cc-switch-style preset grid: pick a provider and only the API key is left to fill. */
export function AgentChannelPresetPicker({
  protocol,
  selected,
  onSelect
}: Props): React.JSX.Element {
  const t = useTranslate()
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const all = agentChannelPresets(protocol)
  const needle = query.trim().toLowerCase()
  const presets = all.filter(
    (preset) =>
      (filter === 'all' || preset.category === filter) &&
      (!needle ||
        preset.name.toLowerCase().includes(needle) ||
        preset.baseUrl.toLowerCase().includes(needle))
  )
  const categories = AGENT_CHANNEL_PRESET_CATEGORIES.filter((category) =>
    all.some((preset) => preset.category === category)
  )
  return (
    <div className="space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        {categories.length > 1 ? (
          <SettingsSegmentedControl
            value={filter}
            onChange={setFilter}
            size="sm"
            options={[
              { value: 'all', label: t('agentChannels.preset.category.all', 'All') },
              ...categories.map((category) => ({
                value: category,
                label: categoryLabel(category, t)
              }))
            ]}
          />
        ) : (
          <span />
        )}
        <div className="relative w-48">
          <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={t('agentChannels.preset.search', 'Search providers')}
            density="compact"
            inset="leadingIcon"
            aria-label={t('agentChannels.preset.search', 'Search providers')}
          />
        </div>
      </div>
      <div className="scrollbar-sleek grid max-h-[13.5rem] grid-cols-4 gap-1.5 overflow-y-auto pr-1">
        <PresetTile
          label={t('agentChannels.preset.custom', 'Custom')}
          icon={
            <span className="flex size-5 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
              <PencilLine className="size-3.5" />
            </span>
          }
          active={selected === null}
          onClick={() => onSelect(null)}
        />
        {presets.map((preset) => (
          <PresetTile
            key={preset.name}
            label={preset.name}
            title={`${preset.name} · ${preset.baseUrl}`}
            icon={
              <AgentChannelIcon name={preset.name} icon={preset.icon} color={preset.iconColor} />
            }
            active={selected === preset.name}
            onClick={() => onSelect(preset)}
          />
        ))}
      </div>
      <p className="text-xs text-muted-foreground">
        {selected
          ? t(
              'agentChannels.preset.presetHint',
              '💡 Only the API key is needed; the address is preset.'
            )
          : t(
              'agentChannels.preset.customHint',
              '💡 Custom channels need every required field filled in.'
            )}
      </p>
    </div>
  )
}
