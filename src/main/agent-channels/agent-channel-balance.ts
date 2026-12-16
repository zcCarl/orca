// Balance endpoints follow cc-switch's balance service (MIT, https://github.com/farion1231/cc-switch).
import { isRecord } from '../../shared/agent-channels/agent-channel-types'
import type { AgentChannelBalance } from '../../shared/agent-channels/agent-channel-status'
import type { FetchLike } from './agent-channel-health'

type Reading = Omit<AgentChannelBalance, 'ok' | 'checkedAt' | 'error'>
type Query = { url: string; auth?: 'bearer' | 'raw'; parse: (body: unknown) => Reading | null }

function num(value: unknown): number | undefined {
  const parsed = typeof value === 'string' ? Number(value) : value
  return typeof parsed === 'number' && Number.isFinite(parsed) ? parsed : undefined
}

function field(body: unknown, ...path: string[]): unknown {
  let node = body
  for (const key of path) {
    node = isRecord(node) ? node[key] : undefined
  }
  return node
}

function remaining(value: unknown, currency: string): Reading | null {
  const amount = num(value)
  return amount === undefined ? null : { remaining: amount, currency }
}

/** DeepSeek and Xiaomi MiMo list one wallet per currency; show the one with money in it. */
function wallets(body: unknown, pick: (info: unknown) => number | undefined): Reading | null {
  const infos = field(body, 'balance_infos')
  if (!Array.isArray(infos)) {
    return null
  }
  const rows = infos.flatMap((info) => {
    const amount = pick(info)
    const currency = field(info, 'currency')
    return amount === undefined ? [] : [{ remaining: amount, currency: String(currency ?? 'CNY') }]
  })
  return rows.find((row) => row.remaining > 0) ?? rows[0] ?? null
}

// new-api / one-api quota units per currency unit.
const NEW_API_QUOTA_PER_UNIT = 500_000

function newApiToken(body: unknown, currency: string): Reading | null {
  if (field(body, 'code') !== true) {
    return null
  }
  const wallet = num(field(body, 'data', 'user_quota', 'total_available'))
  if (wallet !== undefined) {
    return { remaining: wallet / NEW_API_QUOTA_PER_UNIT, currency }
  }
  if (field(body, 'data', 'unlimited_quota') === false) {
    const left = num(field(body, 'data', 'total_available'))
    const granted = num(field(body, 'data', 'total_granted'))
    return left === undefined
      ? null
      : {
          remaining: left / NEW_API_QUOTA_PER_UNIT,
          ...(granted === undefined ? {} : { total: granted / NEW_API_QUOTA_PER_UNIT }),
          currency
        }
  }
  return null
}

/** Sub2API's key usage (/v1/usage), the endpoint its own "key usage" page reads; amounts in USD. */
function sub2apiUsage(body: unknown): Reading | null {
  if (field(body, 'isValid') === false) {
    return null
  }
  const quotaLeft = num(field(body, 'quota', 'remaining'))
  if (field(body, 'mode') === 'quota_limited' && quotaLeft !== undefined) {
    const limit = num(field(body, 'quota', 'limit'))
    const used = num(field(body, 'quota', 'used'))
    return {
      remaining: quotaLeft,
      ...(limit === undefined ? {} : { total: limit }),
      ...(used === undefined ? {} : { used }),
      currency: 'USD'
    }
  }
  const left = num(field(body, 'remaining')) ?? num(field(body, 'balance'))
  return left === undefined ? null : { remaining: left, currency: 'USD' }
}

function hostOf(baseUrl: string): { host: string; origin: string; https: boolean } | null {
  try {
    const url = new URL(baseUrl)
    return {
      host: url.hostname.toLowerCase(),
      origin: url.origin,
      https: url.protocol === 'https:'
    }
  } catch {
    return null
  }
}

const is = (host: string, ...names: string[]): boolean =>
  names.some((name) => host === name || host.endsWith(`.${name}`))

/** The vendor balance endpoint for a known host; keys only go to that vendor's own HTTPS API. */
function vendorQuery(baseUrl: string): Query | null {
  const parsed = hostOf(baseUrl)
  if (!parsed?.https) {
    return null
  }
  const { host, origin } = parsed
  if (is(host, 'api.deepseek.com')) {
    return {
      url: 'https://api.deepseek.com/user/balance',
      parse: (b) => wallets(b, (info) => num(field(info, 'total_balance')))
    }
  }
  if (is(host, 'api.stepfun.com', 'api.stepfun.ai')) {
    return {
      url: `https://${host}/v1/accounts`,
      parse: (b) => remaining(field(b, 'balance'), 'CNY')
    }
  }
  if (is(host, 'api.siliconflow.cn', 'api.siliconflow.com')) {
    const currency = host.endsWith('.cn') ? 'CNY' : 'USD'
    return {
      url: `https://${host}/v1/user/info`,
      parse: (b) => remaining(field(b, 'data', 'totalBalance'), currency)
    }
  }
  if (is(host, 'openrouter.ai')) {
    return {
      url: 'https://openrouter.ai/api/v1/credits',
      parse: (b) => {
        const total = num(field(b, 'data', 'total_credits'))
        const used = num(field(b, 'data', 'total_usage'))
        return total === undefined || used === undefined
          ? null
          : { remaining: total - used, total, used, currency: 'USD' }
      }
    }
  }
  if (is(host, 'api.novita.ai')) {
    return {
      url: 'https://api.novita.ai/v3/user/balance',
      // Novita amounts are in 0.0001 USD.
      parse: (b) => {
        const amount = num(field(b, 'availableBalance'))
        return amount === undefined ? null : { remaining: amount / 10_000, currency: 'USD' }
      }
    }
  }
  if (is(host, 'api.xiaomimimo.com')) {
    return {
      url: 'https://api.xiaomimimo.com/v1/platform/balance',
      parse: (b) =>
        wallets(b, (info) => {
          const total = num(field(info, 'total_available'))
          return total === undefined ? undefined : total - (num(field(info, 'frozen_balance')) ?? 0)
        })
    }
  }
  if (is(host, 'open.bigmodel.cn', 'api.z.ai')) {
    return {
      url: `https://${is(host, 'open.bigmodel.cn') ? 'open.bigmodel.cn' : 'api.z.ai'}/api/biz/account/query-customer-account-report`,
      auth: 'raw',
      parse: (b) =>
        remaining(
          field(b, 'data', 'availableBalance') ?? field(b, 'data', 'balance'),
          is(host, 'open.bigmodel.cn') ? 'CNY' : 'USD'
        )
    }
  }
  if (is(host, '88api.ai', '88api.net')) {
    return { url: `${origin}/api/usage/token/`, parse: (b) => newApiToken(b, 'CNY') }
  }
  return null
}

class MissingRoute extends Error {}

async function readJson(query: Query, key: string, fetch: FetchLike): Promise<unknown> {
  const response = await fetch(query.url, {
    redirect: 'error',
    method: 'GET',
    headers: {
      authorization: query.auth === 'raw' ? key : `Bearer ${key}`,
      accept: 'application/json'
    },
    signal: AbortSignal.timeout(15_000)
  })
  if (response.status === 404) {
    await response.body?.cancel().catch(() => undefined)
    throw new MissingRoute()
  }
  if (response.status === 401 || response.status === 403) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`HTTP ${response.status}: the key was rejected`)
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => undefined)
    throw new Error(`HTTP ${response.status}`)
  }
  return response.json()
}

/**
 * The channel's remaining balance: a vendor's own balance API when the host is known, otherwise
 * the key-usage routes relays expose on their own origin (new-api/one-api, then Sub2API).
 */
export async function queryAgentChannelBalance(
  baseUrl: string,
  key: string,
  fetch: FetchLike,
  now: () => number
): Promise<AgentChannelBalance> {
  const origin = hostOf(baseUrl)?.origin
  const vendor = vendorQuery(baseUrl)
  const queries: Query[] = vendor
    ? [vendor]
    : origin
      ? [
          { url: `${origin}/api/usage/token/`, parse: (b) => newApiToken(b, 'USD') },
          { url: `${origin}/v1/usage`, parse: sub2apiUsage }
        ]
      : []
  if (!queries.length) {
    return { ok: false, checkedAt: now(), error: 'Invalid base URL' }
  }
  for (const query of queries) {
    try {
      const reading = query.parse(await readJson(query, key, fetch))
      return reading
        ? { ok: true, checkedAt: now(), ...reading }
        : { ok: false, checkedAt: now(), error: 'This provider does not report a balance' }
    } catch (error) {
      if (error instanceof MissingRoute) {
        continue
      }
      return {
        ok: false,
        checkedAt: now(),
        error: error instanceof Error ? error.message : String(error)
      }
    }
  }
  return { ok: false, checkedAt: now(), error: 'This provider does not report a balance' }
}
