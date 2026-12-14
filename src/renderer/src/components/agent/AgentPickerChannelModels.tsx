import { PREFERRED_CHANNEL } from '../../../../shared/agent-channels/agent-channel-model-selection'
import { agentChannelModelGroups } from '../../../../shared/agent-channels/agent-channel-model-groups'
import { CommandGroup } from '@/components/ui/command'
import { useTranslate } from '@/i18n/use-translate'
import { AgentPickerModelRow } from './AgentPickerModelRow'
import { AgentPickerLegacyModelsToggle } from './AgentPickerLegacyModelsToggle'
import type { agentLaunchSetupModelRows } from './agent-launch-setup-option-rows'

export function AgentPickerChannelModels({
  rows,
  currentModel,
  browsing,
  modelInArguments,
  disabled,
  searching,
  expanded,
  toggle,
  pick
}: {
  rows: ReturnType<typeof agentLaunchSetupModelRows>
  currentModel?: string
  browsing: boolean
  modelInArguments: boolean
  disabled?: boolean
  searching: boolean
  expanded: boolean
  toggle: () => void
  pick: (model: string) => void
}) {
  const t = useTranslate()
  return (
    <>
      {agentChannelModelGroups([...rows.rows, ...rows.legacyRows]).map((group) => (
        <CommandGroup
          key={group.key}
          heading={
            group.channel
              ? group.channel.id === null
                ? t('agentPicker.officialChannel', 'Official channel')
                : group.channel.id === PREFERRED_CHANNEL
                  ? t('agentPicker.preferredChannel', 'Follow preferred channel')
                  : group.channel.name
              : undefined
          }
        >
          {group.models.map((model) => (
            <AgentPickerModelRow
              key={model.id}
              value={model.id}
              label={model.label}
              detail={model.channel ? undefined : rows.details.get(model.id)}
              legacy={searching && model.legacy}
              current={
                !browsing && (model.unlisted || (currentModel === model.id && !modelInArguments))
              }
              disabled={disabled}
              onSelect={() => {
                if (browsing || !model.unlisted) {
                  pick(model.id)
                }
              }}
            />
          ))}
        </CommandGroup>
      ))}
      <CommandGroup>
        <AgentPickerLegacyModelsToggle
          total={rows.legacyCount}
          expanded={expanded}
          disabled={disabled}
          selection="palette"
          onToggle={toggle}
        />
      </CommandGroup>
    </>
  )
}
