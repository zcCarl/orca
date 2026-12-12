import { useState } from 'react'
import { View, Text } from 'react-native'
import type { AgentChannelRelaySettings } from '../../../../src/shared/agent-channels/agent-channel-types'
import { TextField } from '../../components/composer-input/TextField'
import { ListRow } from '../../components/list/ListGroup'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'

export function MobileRelayFields(props: {
  relay: AgentChannelRelaySettings
  disabled: boolean
  onSave: (relay: AgentChannelRelaySettings) => Promise<void>
}) {
  const t = useMobileTranslation()
  return <RelayFields key={`${props.relay.port}:${props.relay.cooldownSeconds}`} {...props} t={t} />
}
function RelayFields({
  relay,
  disabled,
  onSave,
  t
}: Parameters<typeof MobileRelayFields>[0] & { t: ReturnType<typeof useMobileTranslation> }) {
  const [port, setPort] = useState(String(relay.port))
  const [cooldown, setCooldown] = useState(String(relay.cooldownSeconds))
  const valid =
    Number.isInteger(Number(port)) &&
    Number(port) >= 1024 &&
    Number(port) <= 65535 &&
    Number.isInteger(Number(cooldown)) &&
    Number(cooldown) >= 0 &&
    Number(cooldown) <= 86400
  return (
    <View>
      <Text>
        {t(
          'channels.restart',
          'Changes apply on this host. Restart an existing agent to change provider or model defaults.'
        )}
      </Text>
      <TextField
        label={t('channels.port', 'Relay port')}
        value={port}
        onChangeText={setPort}
        editable={!disabled}
        keyboardType="number-pad"
      />
      <TextField
        label={t('channels.cooldown', 'Cooldown after failure (seconds)')}
        value={cooldown}
        onChangeText={setCooldown}
        editable={!disabled}
        keyboardType="number-pad"
      />
      <ListRow
        title={t('channels.saveRelay', 'Save relay settings')}
        disabled={
          disabled ||
          !valid ||
          (port === String(relay.port) && cooldown === String(relay.cooldownSeconds))
        }
        onPress={() =>
          void onSave({ ...relay, port: Number(port), cooldownSeconds: Number(cooldown) })
        }
      />
    </View>
  )
}
