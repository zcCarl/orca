import { useState } from 'react'
import { View, Text } from 'react-native'
import { TextField } from '../../components/composer-input/TextField'
import { ListGroup, ListRow } from '../../components/list/ListGroup'
import { SheetPrimaryButton } from '../../components/sheets/SheetPrimaryButton'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import { useThemedStyles, themedStyleSheet } from '../../theme/themed-styles'
import { spacing, type } from '../../theme/mobile-theme'
import {
  normalizeAgentChannelBaseUrl,
  type AgentChannel
} from '../../../../src/shared/agent-channels/agent-channel-types'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { listChannelModels, probeChannelEndpoints } from './channel-operations'

export function MobileChannelEditor({
  channel,
  hasKey,
  client,
  onSave,
  onCancel
}: {
  channel: AgentChannel
  hasKey: boolean
  client: RpcClient
  onSave: (channel: AgentChannel, key: string) => Promise<void>
  onCancel: () => void
}) {
  const t = useMobileTranslation()
  const styles = useThemedStyles(styleSheet)
  const [draft, setDraft] = useState(channel)
  const [key, setKey] = useState('')
  const [mapping, setMapping] = useState(JSON.stringify(channel.modelMap ?? {}, null, 2))
  const [endpointStatus, setEndpointStatus] = useState('')
  const [models, setModels] = useState<string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const perform = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
  }
  const field = (label: string, value: string, change: (value: string) => void, secret = false) => (
    <TextField
      label={label}
      value={value}
      onChangeText={change}
      secureTextEntry={secret}
      autoCapitalize="none"
      autoCorrect={false}
      editable={!busy}
    />
  )
  const save = () =>
    perform(async () => {
      const baseUrl = normalizeAgentChannelBaseUrl(draft.baseUrl)
      if (!draft.name.trim() || !baseUrl || (!hasKey && !key.trim())) {
        throw new Error(t('channels.required', 'Enter a name, valid URL and API key.'))
      }
      const parsed: unknown = JSON.parse(mapping)
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        Array.isArray(parsed) ||
        Object.values(parsed).some((v) => typeof v !== 'string')
      ) {
        throw new Error(
          t('channels.mappingError', 'Model mapping must be a JSON object with string values.')
        )
      }
      const modelMap = Object.fromEntries(Object.entries(parsed).filter(([from, to]) => from && to))
      await onSave({ ...draft, name: draft.name.trim(), baseUrl, modelMap }, key.trim())
      setKey('')
    })
  return (
    <View style={styles.form}>
      {field(t('channels.name', 'Name'), draft.name, (name) => setDraft({ ...draft, name }))}
      {field(t('channels.url', 'Base URL'), draft.baseUrl, (baseUrl) =>
        setDraft({ ...draft, baseUrl })
      )}
      {field(
        hasKey ? t('channels.keepKey', 'API key (leave empty to keep)') : 'API key',
        key,
        setKey,
        true
      )}
      <ListGroup>
        <ListRow
          title={t('channels.probe', 'Check endpoint latency')}
          subtitle={endpointStatus}
          disabled={busy}
          onPress={() =>
            void perform(async () => {
              const results = probeChannelEndpoints.interpret(
                await probeChannelEndpoints.request(client, { urls: [draft.baseUrl] })
              )
              const result = results[0]
              setEndpointStatus(
                result?.ok
                  ? `${result.latencyMs} ms`
                  : (result?.error ?? t('channels.invalidUrl', 'Enter a valid URL.'))
              )
            })
          }
        />
        <ListRow
          title={t('channels.auth', 'Authentication')}
          value={draft.authStyle ?? (draft.protocol === 'anthropic' ? 'both' : 'bearer')}
          disabled={busy}
          onPress={() =>
            setDraft({
              ...draft,
              authStyle:
                draft.authStyle === 'bearer'
                  ? 'x-api-key'
                  : draft.authStyle === 'x-api-key'
                    ? 'both'
                    : 'bearer'
            })
          }
        />
        <ListRow
          title={t('channels.fetchModels', 'Fetch models')}
          busy={busy}
          onPress={() =>
            void perform(async () => {
              const response = await listChannelModels.request(client, {
                protocol: draft.protocol,
                baseUrl: draft.baseUrl,
                authStyle: draft.authStyle,
                channelId: draft.id,
                ...(key ? { key } : {})
              })
              setModels(listChannelModels.interpret(response))
            })
          }
        />
      </ListGroup>
      {(draft.protocol === 'anthropic'
        ? (['main', 'haiku', 'sonnet', 'opus'] as const)
        : (['main'] as const)
      ).map((role) => (
        <View key={role}>
          {field(
            role === 'main' ? t('channels.model', 'Default model') : role,
            draft.models?.[role] ?? '',
            (model) => setDraft({ ...draft, models: { ...draft.models, [role]: model } })
          )}
        </View>
      ))}
      {models.length ? (
        <ListGroup>
          {models.map((model) => (
            <ListRow
              key={model}
              title={model}
              selected={draft.models?.main === model}
              onPress={() => setDraft({ ...draft, models: { ...draft.models, main: model } })}
            />
          ))}
        </ListGroup>
      ) : null}
      {field(
        t('channels.testModel', 'Health check model (optional)'),
        draft.testModel ?? '',
        (testModel) => setDraft({ ...draft, testModel })
      )}
      {field(t('channels.modelMap', 'Exact model mapping (JSON)'), mapping, setMapping)}
      {field(t('channels.website', 'Website'), draft.websiteUrl ?? '', (websiteUrl) =>
        setDraft({ ...draft, websiteUrl })
      )}
      {field(t('channels.notes', 'Notes'), draft.notes ?? '', (notes) =>
        setDraft({ ...draft, notes })
      )}
      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}
      <SheetPrimaryButton
        label={t('common.save', 'Save')}
        busy={busy}
        onPress={() => void save()}
      />
      <ListRow title={t('common.cancel', 'Cancel')} disabled={busy} onPress={onCancel} />
    </View>
  )
}
const styleSheet = themedStyleSheet((colors) => ({
  form: { gap: spacing.md, paddingVertical: spacing.md },
  error: { ...type.footnote, color: colors.textSecondary }
}))
