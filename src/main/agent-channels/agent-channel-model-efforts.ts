import {
  CLAUDE_SESSION_OPTION_CATALOG,
  CODEX_SESSION_OPTION_CATALOG
} from '../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-claude-codex'
import type { AgentSessionModelOption } from '../../shared/agent-session/options/model-catalog/agent-session-model-option'
import {
  isRecord,
  mapAgentChannelModel,
  type AgentChannel
} from '../../shared/agent-channels/agent-channel-types'

type Menu = Pick<
  AgentSessionModelOption,
  'efforts' | 'effortsKnown' | 'defaultEffort' | 'chatEfforts'
>

function advertisedMenu(row: Record<string, unknown>, allowed: Menu['efforts']): Menu | undefined {
  if (
    row.supportsEffort === false ||
    row.supportsReasoningEffort === false ||
    row.supports_effort === false ||
    row.supports_reasoning_effort === false
  ) {
    return { efforts: [] }
  }
  const levels =
    row.supportedReasoningEfforts ??
    row.supported_reasoning_efforts ??
    row.supportedEffortLevels ??
    row.supported_effort_levels ??
    row.reasoning_efforts ??
    row.reasoningEfforts
  if (!Array.isArray(levels)) {
    return undefined
  }
  const values = new Set(
    levels.map((level) =>
      isRecord(level)
        ? (level.reasoningEffort ??
          level.reasoning_effort ??
          level.effort ??
          level.value ??
          level.id)
        : level
    )
  )
  const efforts = allowed.filter(({ value }) => values.has(value))
  const preferred =
    row.defaultReasoningEffort ??
    row.default_reasoning_effort ??
    row.defaultEffort ??
    row.default_effort
  return {
    efforts,
    ...(typeof preferred === 'string' && efforts.some(({ value }) => value === preferred)
      ? { defaultEffort: preferred }
      : {})
  }
}

export function channelModelEfforts(
  channel: AgentChannel,
  id: string,
  rows: ReadonlyMap<string, Record<string, unknown>>,
  official: readonly AgentSessionModelOption[]
): Menu {
  const target = mapAgentChannelModel(id, channel)
  const claude = channel.protocol === 'anthropic'
  const seed = claude ? CLAUDE_SESSION_OPTION_CATALOG : CODEX_SESSION_OPTION_CATALOG
  const unknown = seed.unknownModelOptions?.find((option) => option.id === 'effort')?.kind
  const fallback = unknown?.type === 'select' ? unknown.choices : []
  const advertised =
    advertisedMenu(rows.get(target) ?? {}, fallback) ?? advertisedMenu(rows.get(id) ?? {}, fallback)
  if (advertised) {
    return advertised
  }
  const matched =
    official.find((model) => model.id === target) ??
    official.find((model) => model.resolvedModel === target)
  if (matched && (matched.effortsKnown !== false || matched.efforts.length)) {
    return {
      efforts: matched.efforts,
      ...(matched.chatEfforts ? { chatEfforts: matched.chatEfforts } : {}),
      ...(matched.effortsKnown === false ? { effortsKnown: false } : {})
    }
  }
  const family = claude
    ? /^claude-(opus|sonnet|haiku|fable)(?:-|\[|$)/i.exec(target)?.[1]?.toLowerCase()
    : undefined
  const builtin = seed.models.find((model) => model.id === (family ?? target))
  const kind = builtin?.options.find((option) => option.id === 'effort')?.kind
  // ID-only listings can offer the CLI's controls without claiming a verified default.
  return {
    efforts: kind?.type === 'select' ? kind.choices : builtin ? [] : fallback,
    effortsKnown: false
  }
}
