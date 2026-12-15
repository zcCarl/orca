// Setup service for Telegram one-tap pairing, webhook guard, privacy check, candidate people & disconnect.
import type { Bot } from '../../shared/bot-types'
import {
  BOT_TELEGRAM_LINK_LIMIT,
  extractTelegramBotIdFromToken,
  isValidTelegramBotToken,
  normalizeTelegramUsername,
  type ConnectorTelegramFinishConnectInput,
  type ConnectorTelegramFinishConnectResult,
  type ConnectorTelegramPairingPollResult,
  type ConnectorTelegramPairingStartResult
} from '../../shared/connector-bot-telegram-contract'
import { TelegramApiError } from './telegram-api-types'
import { TelegramBotApiClient } from './telegram-bot-api'
import type { TelegramHostService } from './telegram-host-service'
import { commitTelegramLink, telegramPairingRefusal } from './telegram-link-record'
import type { TelegramPairingClient } from './telegram-pairing-client'
import {
  beginTelegramPairing,
  stopTelegramPairings,
  type PairingLifetime
} from './telegram-pairing-lifetime'

type ActivePairing = {
  lifetime: PairingLifetime
  botId: string
  replaceTelegramBotId?: string
  expiresAt: number
  pendingHandoff?: ConnectorTelegramFinishConnectInput
  pendingWebhook?: ConnectorTelegramFinishConnectInput
  inFlightPoll?: Promise<ConnectorTelegramPairingPollResult>
}

export type UpdateBotFn = (botId: string, updater: (saved: Bot) => Partial<Bot>) => Promise<unknown>
const activePairings = new Map<string, ActivePairing>()

export { stopTelegramPairings as clearActiveTelegramPairings }

export function cancelTelegramPairing(pairingId: string): void {
  activePairings.get(pairingId)?.lifetime.stop()
}

export async function startTelegramPairing(
  client: TelegramPairingClient,
  bot: Pick<Bot, 'id' | 'name' | 'telegramBots'>,
  replaceTelegramBotId?: string,
  now = Date.now()
): Promise<
  { ok: true; value: ConnectorTelegramPairingStartResult } | { ok: false; error: string }
> {
  const refused = telegramPairingRefusal(bot, replaceTelegramBotId)
  if (refused) {
    return { ok: false, error: refused }
  }
  for (const [id, entry] of activePairings.entries()) {
    if (entry.expiresAt + 60_000 < now && !entry.pendingHandoff) {
      cancelTelegramPairing(id)
    }
  }
  const lifetime = beginTelegramPairing()
  if (!lifetime) {
    return { ok: false, error: 'signed_out' }
  }
  let retained = false
  try {
    const res = await client.startPairing(bot.name, lifetime.signal)
    if (!lifetime.current()) {
      return { ok: false, error: 'pairing_expired' }
    }
    if (!res.ok) {
      return res
    }
    const { pairingId, expiresAt } = res.value
    if (activePairings.has(pairingId)) {
      return { ok: false, error: 'pairing_conflict' }
    }
    activePairings.set(pairingId, {
      lifetime,
      botId: bot.id,
      expiresAt,
      ...(replaceTelegramBotId ? { replaceTelegramBotId } : {})
    })
    lifetime.signal.addEventListener('abort', () => activePairings.delete(pairingId), {
      once: true
    })
    retained = true
    return res
  } finally {
    if (!retained) {
      lifetime.stop()
    }
  }
}

type PollPairingParams = {
  pairingClient: TelegramPairingClient
  host: TelegramHostService
  updateBot: UpdateBotFn
  pairingId: string
  apiBaseUrl?: string
  fetchFn?: typeof fetch
  now?: number
}

export function pollTelegramPairing(
  p: PollPairingParams
): Promise<ConnectorTelegramPairingPollResult> {
  const session = activePairings.get(p.pairingId)
  if (
    !session?.lifetime.current() ||
    ((p.now ?? Date.now()) >= session.expiresAt && !session.pendingHandoff)
  ) {
    session?.lifetime.stop()
    return Promise.resolve({ status: 'expired' })
  }
  if (session.inFlightPoll) {
    return session.inFlightPoll
  }
  const run = runPairingPoll(session, p).finally(() => {
    session.inFlightPoll = undefined
  })
  session.inFlightPoll = run
  return run
}

async function runPairingPoll(
  session: ActivePairing,
  p: PollPairingParams
): Promise<ConnectorTelegramPairingPollResult> {
  let input = session.pendingHandoff
  if (!input) {
    const polled = await p.pairingClient.pollPairing(p.pairingId, session.lifetime.signal)
    if (!session.lifetime.current()) {
      return { status: 'expired' }
    }
    if (!polled.ok) {
      return { status: 'error', error: polled.error }
    }
    if (polled.value.status === 'pending') {
      session.expiresAt = polled.value.expiresAt ?? session.expiresAt
      return { status: 'pending', expiresAt: session.expiresAt }
    }
    if (polled.value.status === 'expired') {
      session.lifetime.stop()
      return { status: 'expired' }
    }
    input = {
      botId: session.botId,
      token: polled.value.token,
      botUsername: polled.value.botUsername,
      ownerUserId: polled.value.ownerUserId,
      ownerName: polled.value.ownerName,
      ownerUsername: polled.value.ownerUsername,
      ...(session.replaceTelegramBotId
        ? { replaceTelegramBotId: session.replaceTelegramBotId }
        : {})
    }
    // Cache burned token in memory before local getMe/save so transient errors never orphan the bot.
    session.pendingHandoff = input
  }
  const finished = await finishTelegramConnect({ ...p, input, lifetime: session.lifetime })
  if (!session.lifetime.current()) {
    return { status: 'expired' }
  }
  if (finished.status === 'connected') {
    session.lifetime.stop()
    return finished
  }
  if (finished.status === 'webhook_conflict') {
    session.pendingWebhook = input
    return finished
  }
  if (finished.error === 'unauthorized' || finished.error === 'invalid_token') {
    session.lifetime.stop()
  }
  return { status: 'error', error: finished.error }
}

export async function finishTelegramConnect(p: {
  host: TelegramHostService
  updateBot: UpdateBotFn
  input: ConnectorTelegramFinishConnectInput
  lifetime?: PairingLifetime
  apiBaseUrl?: string
  fetchFn?: typeof fetch
}): Promise<ConnectorTelegramFinishConnectResult> {
  const expired = () => p.lifetime && !p.lifetime.current()
  const stopped = { status: 'auth_error', error: 'pairing_expired' } as const
  const token = p.input.token.trim()
  if (!isValidTelegramBotToken(token) || !extractTelegramBotIdFromToken(token)) {
    return { status: 'auth_error', error: 'invalid_token' }
  }
  const api = new TelegramBotApiClient({ token, apiBaseUrl: p.apiBaseUrl, fetchFn: p.fetchFn })
  let me
  try {
    me = await api.getMe(p.lifetime?.signal)
    if (expired()) {
      return stopped
    }
    const webhook = await api.getWebhookInfo(p.lifetime?.signal)
    if (expired()) {
      return stopped
    }
    if (webhook.url) {
      if (!p.input.clearExistingWebhook) {
        return { status: 'webhook_conflict', webhookUrl: webhook.url }
      }
      await api.deleteWebhook(false, p.lifetime?.signal)
      if (expired()) {
        return stopped
      }
    }
  } catch (error) {
    return {
      status: 'auth_error',
      error:
        error instanceof TelegramApiError && error.kind === 'unauthorized'
          ? 'unauthorized'
          : error instanceof Error
            ? error.message
            : 'connect_failed'
    }
  }
  const telegramBotId = String(me.id)
  const botUsername = normalizeTelegramUsername(me.username ?? p.input.botUsername ?? '')
  const ownerUsername = p.input.ownerUsername
    ? normalizeTelegramUsername(p.input.ownerUsername)
    : undefined
  const cred = {
    telegramBotId,
    botToken: token,
    botUsername,
    botName: me.first_name || undefined,
    botId: p.input.botId,
    ownerUserId: p.input.ownerUserId,
    ownerName: p.input.ownerName,
    ownerUsername,
    canReadAllGroupMessages: me.can_read_all_group_messages,
    canJoinGroups: me.can_join_groups,
    hasTopicsEnabled: me.has_topics_enabled,
    updatedAt: new Date().toISOString()
  }
  const replace =
    p.input.replaceTelegramBotId !== telegramBotId ? p.input.replaceTelegramBotId : undefined
  const status = await commitTelegramLink(p.host, p.updateBot, cred, replace, p.lifetime?.current)
  return status
    ? { status: 'connected', bot: status }
    : { status: 'auth_error', error: BOT_TELEGRAM_LINK_LIMIT }
}

const isFatalTokenError = (err: string): boolean =>
  err === 'unauthorized' || err === 'invalid_token'

export async function clearWebhookAndFinishPairing(p: {
  host: TelegramHostService
  updateBot: UpdateBotFn
  pairingId: string
  apiBaseUrl?: string
  fetchFn?: typeof fetch
}): Promise<ConnectorTelegramFinishConnectResult> {
  const session = activePairings.get(p.pairingId)
  const pending = session?.pendingWebhook
  if (!pending || !session.lifetime.current()) {
    return { status: 'auth_error', error: 'pairing_expired' }
  }
  const res = await finishTelegramConnect({
    ...p,
    lifetime: session.lifetime,
    input: { ...pending, clearExistingWebhook: true }
  })
  if (!session.lifetime.current()) {
    return { status: 'auth_error', error: 'pairing_expired' }
  }
  if (res.status === 'connected' || (res.status === 'auth_error' && isFatalTokenError(res.error))) {
    session.lifetime.stop()
  }
  return res
}

export {
  checkTelegramPrivacy,
  listTelegramCandidatePeople,
  disconnectTelegramBot
} from './telegram-link-management'
