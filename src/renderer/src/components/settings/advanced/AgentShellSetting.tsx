import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  useHostSetting,
  useSettingsHostLabel,
  getHostSettingUpdateFailedMessage
} from '../host-scope/use-host-setting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'

export function AgentShellSetting({
  settings,
  updateSettings,
  hostScope
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  hostScope: SettingsHostScope
}) {
  const t = useTranslate()
  const host = useSettingsHostLabel(hostScope.target)
  const { setting, readOnly, update } = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'experimentalAgentShell',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(host, t)
  })
  return (
    <SettingsSwitchRow
      label={t('settings.experimental.agentShell.title', 'Agent command acceleration')}
      description={t(
        'settings.experimental.agentShell.description',
        'Reuse Bash workers on this host for independent commands and batches. New agent processes receive the tools. Restricted sessions allow simple workspace reads; other commands use the agent’s normal approval flow. Requires Bash.'
      )}
      checked={setting.state === 'ready' && setting.value}
      disabled={readOnly || setting.state !== 'ready'}
      onChange={() => {
        if (setting.state === 'ready') {
          void update(!setting.value)
        }
      }}
      ariaLabel={t('settings.experimental.agentShell.title', 'Agent command acceleration')}
    />
  )
}
