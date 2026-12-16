import {
  switchAgyChannel,
  resolveAntigravityChatAuthConfig,
  AntigravityChatAuthConfigSchema,
  type AntigravityChatAuthConfig
} from '../../shared/agent-accounts/antigravity/antigravity-chat-auth-config'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { agentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import { ANTIGRAVITY_LAUNCH_GATE, antigravityChatSignIn } from './antigravity-chat-account'
import { hasAntigravityChatApiKey } from './antigravity-chat-api-key-store'
import { notifyAntigravityChatAuthChanged } from './antigravity-chat-route'
import {
  assertAntigravityChatAuthPublished,
  publishAntigravityChatAuth
} from './antigravity-chat-auth-publication'

type AuthStore = Pick<RuntimeStore, 'getSettings' | 'updateSettingsAndFlush' | 'updateSettings'>

export function readAntigravityChatAuthConfig(store: AuthStore): AntigravityChatAuthConfig | null {
  const value = store.getSettings().antigravityChatAuth
  assertAntigravityChatAuthPublished(value)
  if (value === undefined) {
    return { method: 'oauth-personal' }
  }
  const parsed = AntigravityChatAuthConfigSchema.safeParse(value)
  return parsed.success ? parsed.data : null
}

export async function applyAntigravityChatAuthConfig(
  store: AuthStore,
  value: unknown,
  stopLiveChats: () => Promise<void>
): Promise<AntigravityChatAuthConfig> {
  const next = { ...resolveAntigravityChatAuthConfig(value) }
  if (
    next.method === 'gemini-api-key' &&
    next.channelUrl &&
    !(await hasAntigravityChatApiKey(next.channelUrl))
  ) {
    throw new Error('Save a dedicated key for this Antigravity channel first.')
  }
  const read = ANTIGRAVITY_LAUNCH_GATE.enter(undefined)
  let unchanged: boolean
  let restoringChannel = false
  try {
    // A malformed saved choice must still be repairable from Account settings.
    const value = store.getSettings().antigravityChatAuth
    assertAntigravityChatAuthPublished(value)
    const previous = AntigravityChatAuthConfigSchema.safeParse(
      value === undefined ? { method: 'oauth-personal' } : value
    )
    restoringChannel =
      previous.success &&
      previous.data.method === 'gemini-api-key' &&
      !!previous.data.channelUrl &&
      JSON.stringify(switchAgyChannel(previous.data)) === JSON.stringify(next)
    unchanged = previous.success && JSON.stringify(previous.data) === JSON.stringify(next)
  } finally {
    read.leave()
  }
  if (unchanged) {
    return next
  }
  if (!store.updateSettingsAndFlush || !store.updateSettings) {
    throw new Error(
      'Antigravity account settings cannot be saved on this host. Update Orca and try again.'
    )
  }
  const flush = store.updateSettingsAndFlush.bind(store)
  const restore = store.updateSettings.bind(store)
  return ANTIGRAVITY_LAUNCH_GATE.run(restoringChannel ? async () => {} : stopLiveChats, () => {
    const previous = store.getSettings().antigravityChatAuth
    return publishAntigravityChatAuth(next, async () => {
      try {
        await flush({ antigravityChatAuth: next }, { notifyListeners: true })
      } catch (error) {
        if (store.getSettings().antigravityChatAuth === next) {
          restore({ antigravityChatAuth: previous })
        }
        throw error
      }
      // Clear stale catalog failures before publishing so subscribers re-read the new method cleanly.
      agentModelCatalogStore.expireAgent('antigravity')
      agentModelCatalogStore.clearAgentUnavailable('antigravity', 'notSignedIn')
      // agy's login and any sign-in under way are agy's, not the method's; surfaces just re-read.
      antigravityChatSignIn.set({ ...antigravityChatSignIn.get().value })
      notifyAntigravityChatAuthChanged()
      return next
    })
  })
}
