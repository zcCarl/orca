import { useRef, useState } from 'react'
import { View, Text } from 'react-native'
import { privateShareExample } from '../../../src/shared/private-cloud/instance'
import { parseWorkspaceKey } from '../../../src/shared/workspace/identity/workspace-scope'
import type { PhoneSkillReviewRequest } from '../../../src/shared/rpc-contract/skills/skills-share-params'
import type {
  PhoneSkillReview,
  PhoneSkillOutcome
} from '../../../src/shared/skills/sharing/phone-skill-share'
import type { HostProfile } from '../host-catalog/host-profile'
import type { HostWorktreeInfo } from '../worktree/catalog/home-worktree-info'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { BottomDrawer } from '../components/bottom-drawer/BottomDrawer'
import { ListGroup, ListRow } from '../components/list/ListGroup'
import { TextField } from '../components/composer-input/TextField'
import { SheetHeader } from '../components/nav-bar/SheetHeader'
import { SheetPrimaryButton } from '../components/sheets/SheetPrimaryButton'
import { SettingsNote } from '../settings/settings-screen-frame'
import { themedStyleSheet, useThemedStyles } from '../theme/themed-styles'
import { spacing, type } from '../theme/mobile-theme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { privateSkillLink } from './private-skill-link'
import { reviewSkillLink, installReviewedSkills } from './skill-share-operations'
import { skillShareLabels } from './skill-share-labels'

type Target = { key: string; label: string; destination: PhoneSkillReviewRequest['destination'] }
function targets(info: HostWorktreeInfo | undefined, global: string): Target[] {
  const result: Target[] = [{ key: 'global', label: global, destination: { scope: 'global' } }]
  for (const row of info?.rows ?? []) {
    if (row.isArchived || (row.hostId && row.hostId !== 'local')) {
      continue
    }
    const scope = parseWorkspaceKey(row.worktreeId)
    if (row.workspaceKind === 'folder-workspace' && scope?.type !== 'folder') {
      continue
    }
    const destination =
      scope?.type === 'folder'
        ? { folderWorkspaceId: scope.folderWorkspaceId }
        : { worktreeId: scope?.worktreeId ?? row.worktreeId }
    result.push({
      key: `workspace:${row.worktreeId}`,
      label: `${row.repo} · ${row.displayName || row.branch || row.path}`,
      destination: { scope: 'workspace', ...destination }
    })
  }
  return result
}

type Props = {
  initial: { link: string; hostId?: string }
  hosts: readonly HostProfile[]
  info: Record<string, HostWorktreeInfo>
  clientOf: (hostId: string) => RpcClient | null
  onClose: () => void
}

export function SkillShareSheet({ initial, hosts, info, clientOf, onClose }: Props) {
  const t = useMobileTranslation()
  const labels = skillShareLabels(t)
  const styles = useThemedStyles(sheet)
  const [link, setLink] = useState(initial.link)
  const [hostId, select] = useState(initial.hostId ?? (hosts.length === 1 ? hosts[0].id : null))
  const [targetKey, setTarget] = useState<string | null>(null)
  const [review, setReview] = useState<PhoneSkillReview | null>(null)
  const [selected, setSelected] = useState<string[]>([])
  const [result, setResult] = useState<PhoneSkillOutcome | null>(null)
  const [visible, setVisible] = useState(true)
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const host = hosts.find((h) => h.id === hostId)
  const client = host ? clientOf(host.id) : null
  const scopes = targets(
    host ? info[host.id] : undefined,
    t('skillShare.global', 'All workspaces on this computer')
  )
  const target = host && scopes.find((item) => item.key === targetKey)
  const complete = result?.status === 'result'
  const valid = privateSkillLink(link.trim())
  const reset = () => {
    setReview(null)
    setSelected([])
    setResult(null)
  }
  async function submit() {
    if (!client || !target || !valid || lock.current) {
      return
    }
    lock.current = true
    setBusy(true)
    try {
      if (review) {
        const outcome = await installReviewedSkills(client, review.reviewId, selected)
        setResult(outcome)
        setReview(null)
      } else {
        const preview = await reviewSkillLink(client, valid, target.destination)
        if (preview.status === 'ready') {
          reset()
          setReview(preview)
        } else {
          setResult(preview)
        }
      }
    } catch {
      setResult({ status: 'failed' })
      setReview(null)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }
  const close = () => {
    if (!lock.current) {
      setVisible(false)
    }
  }
  return (
    <BottomDrawer
      visible={visible}
      dismissible={!busy}
      onClose={close}
      onAfterClose={onClose}
      scrollResetKey={review?.reviewId ?? result?.status ?? 'paste'}
    >
      <SheetHeader title={t('skillShare.open', 'Install shared skills')} onClose={close} />
      <View style={styles.content}>
        {complete ? (
          <>
            <SettingsNote>
              {host?.name} · {target?.label}
            </SettingsNote>
            <ListGroup>
              {result.skills.map((skill) => (
                <ListRow key={skill.name} title={skill.name} subtitle={labels[skill.status]} />
              ))}
            </ListGroup>
            <SheetPrimaryButton label={t('common.done', 'Done')} onPress={close} />
          </>
        ) : review ? (
          <>
            <Text style={styles.title}>
              {review.name} · {review.versionId}
            </Text>
            <SettingsNote>
              {host && target ? `${host.name} · ${target.label}` : labels.unavailable}
            </SettingsNote>
            <Text style={styles.text} selectable>
              {review.description}
            </Text>
            <Text style={styles.meta} selectable>
              {t('skillShare.archive', '{{size}} bytes · SHA-256 {{digest}}', {
                size: review.compressedBytes,
                digest: review.archiveSha256
              })}
            </Text>
            <SettingsNote alert>
              {t(
                'skillShare.warning',
                'Skills can change agent behavior and include executable files. Select only skills you trust. Local edits will not be overwritten.'
              )}
            </SettingsNote>
            {review.skills.map((skill) => {
              const picked = selected.includes(skill.id)
              return (
                <ListGroup key={skill.id}>
                  <ListRow
                    title={skill.name}
                    subtitle={labels[skill.currentState]}
                    selected={picked}
                    checked={picked}
                    accessibilityRole="checkbox"
                    disabled={busy}
                    onPress={() =>
                      setSelected((ids) =>
                        ids.includes(skill.id)
                          ? ids.filter((id) => id !== skill.id)
                          : [...ids, skill.id]
                      )
                    }
                    detail={
                      <View>
                        <Text style={styles.text}>{skill.description}</Text>
                        {skill.files.map((file) => (
                          <Text
                            key={file.path}
                            style={
                              file.executable || file.classification === 'binary'
                                ? styles.risk
                                : styles.meta
                            }
                          >
                            {file.path} ·{' '}
                            {t('skillShare.bytes', '{{size}} bytes', { size: file.size })} ·{' '}
                            {file.classification === 'binary' ? labels.binary : labels.text}
                            {file.executable ? ` · ${labels.executable}` : ''}
                          </Text>
                        ))}
                      </View>
                    }
                  />
                </ListGroup>
              )
            })}
            <ListGroup>
              <ListRow
                title={t('skillShare.change', 'Change link or destination')}
                disabled={busy}
                onPress={reset}
              />
            </ListGroup>
            <SheetPrimaryButton
              label={t('skillShare.install', 'Install selected ({{total}})', {
                total: selected.length
              })}
              busy={busy}
              disabled={!client || !target || !valid || !selected.length}
              onPress={() => void submit()}
            />
          </>
        ) : (
          <>
            {result && <SettingsNote error>{labels[result.status]}</SettingsNote>}
            <TextField
              value={link}
              editable={!busy}
              onChangeText={(value) => {
                setLink(value)
                reset()
              }}
              placeholder={privateShareExample('skills') ?? ''}
              accessibilityLabel={t('skillShare.link', 'Skill share link')}
              autoCapitalize="none"
              autoCorrect={false}
              keyboardType="url"
            />
            {link.trim() && !valid ? (
              <SettingsNote error>
                {t('skillShare.invalid', 'Paste a skill link from this instance.')}
              </SettingsNote>
            ) : null}
            <SettingsNote>
              {t('skillShare.choose', 'Choose a connected computer and an installation scope.')}
            </SettingsNote>
            <ListGroup>
              {hosts.map((h) => (
                <ListRow
                  key={h.id}
                  title={h.name}
                  selected={hostId === h.id}
                  disabled={busy}
                  onPress={() => {
                    select(h.id)
                    setTarget(null)
                    reset()
                  }}
                />
              ))}
            </ListGroup>
            {host && (
              <ListGroup>
                {scopes.map((scope) => (
                  <ListRow
                    key={scope.key}
                    title={scope.label}
                    selected={targetKey === scope.key}
                    disabled={busy}
                    onPress={() => {
                      setTarget(scope.key)
                      reset()
                    }}
                  />
                ))}
              </ListGroup>
            )}
            <SheetPrimaryButton
              label={t('skillShare.preview', 'Review skills')}
              disabled={!client || !target || !valid}
              busy={busy}
              onPress={() => void submit()}
            />
          </>
        )}
      </View>
    </BottomDrawer>
  )
}
const sheet = themedStyleSheet((colors) => ({
  content: { gap: spacing.md },
  title: { ...type.detailTitle, color: colors.textPrimary },
  text: { ...type.body, color: colors.textSecondary },
  meta: { ...type.meta, color: colors.textSecondary },
  risk: { ...type.meta, color: colors.statusRed }
}))
