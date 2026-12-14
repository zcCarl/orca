import { channelReports, channelSpend } from '../usage/rollups/channel-reports'
import { getFilteredDaily } from './codex-usage-scope-filters'
import { codexOpenCodeTokenDays } from '../usage/reporting/token-usage/agent-token-usage'
import { join } from 'node:path'
import type {
  CodexUsageBreakdownKind,
  CodexUsageBreakdownRow,
  CodexUsageDailyPoint,
  CodexUsageRange,
  CodexUsageScope,
  CodexUsageSessionRow,
  CodexUsageSnapshot,
  CodexUsageSummary
} from '../../shared/agent-usage/analytics/codex-usage-types'
import type { AutomationRunUsage } from '../../shared/automations/history/automation-run'
import type { UsageStoreHost } from '../usage/usage-store-host'
import type { CodexUsagePersistedState } from './types'
import type { UsageTodayTotals } from '../usage/provider-lifecycle/usage-provider-store-contract'
import { formatLocalDay } from '../usage/reporting/range-query/usage-calendar-range'
import { dailyRowsFrom } from '../usage/reporting/range-query/usage-scope-filters'
import type { AutomationUsageInput } from '../../shared/backend/backend-service-contract'
import { CODEX_USAGE_SCHEMA_VERSION, codexUsageProvider } from './codex-usage-provider'
import { resolveCodexAutomationRunUsage } from './codex-automation-run-attribution'
import { buildRecentSessions } from './codex-usage-session-rows'
import {
  buildBreakdown,
  buildDaily,
  buildSummary,
  priceCodexDailyRows
} from './codex-usage-rollup-projections'
import { UsageProviderStoreLifecycle } from '../usage/provider-lifecycle/usage-provider-store-lifecycle'
import { splitUsageCacheFileViaWorker } from '../usage/scan-worker/usage-scan-worker-spawn'

const SCHEMA_VERSION = CODEX_USAGE_SCHEMA_VERSION

function getDefaultState(): CodexUsagePersistedState {
  return {
    schemaVersion: SCHEMA_VERSION,
    worktreeFingerprint: null,
    processedFiles: [],
    sessions: [],
    dailyAggregates: [],
    scanState: {
      enabled: false,
      lastScanStartedAt: null,
      lastScanCompletedAt: null,
      lastScanError: null
    }
  }
}

export function normalizePersistedState(state: CodexUsagePersistedState): CodexUsagePersistedState {
  if (state.schemaVersion !== SCHEMA_VERSION) {
    // Rebuild incompatible projections while preserving the user's tracking preference.
    const defaults = getDefaultState()
    return {
      ...defaults,
      scanState: {
        ...defaults.scanState,
        enabled: state.scanState?.enabled ?? defaults.scanState.enabled
      }
    }
  }
  return {
    ...state,
    sessions: state.sessions.map((session) => ({
      ...session,
      locationModelBreakdown: session.locationModelBreakdown ?? []
    }))
  }
}

export class CodexUsageStore extends UsageProviderStoreLifecycle<
  'processedFiles',
  CodexUsagePersistedState,
  'hasAnyCodexData'
> {
  constructor(host: UsageStoreHost) {
    super(host, {
      tokenUsage: {
        provider: 'codex',
        selectDays: (state) => codexOpenCodeTokenDays(state.dailyAggregates)
      },
      logTag: '[codex-usage]',
      resolveCacheFile: () => join(host.userDataPath, 'orca-codex-usage.json'),
      createDefaultState: getDefaultState,
      normalizeState: normalizePersistedState,
      sourceKey: 'processedFiles',
      dataPresenceKey: 'hasAnyCodexData',
      scan: codexUsageProvider.scan,
      splitCacheFile: splitUsageCacheFileViaWorker
    })
  }

  getSnapshot(
    scope: CodexUsageScope,
    range: CodexUsageRange,
    recentSessionLimit = 10
  ): CodexUsageSnapshot {
    const project = (state: CodexUsagePersistedState) => ({
      summary: buildSummary(state, scope, range),
      daily: buildDaily(state, scope, range),
      modelBreakdown: buildBreakdown(state, scope, range, 'model'),
      projectBreakdown: buildBreakdown(state, scope, range, 'project')
    })
    const report = project(this.state)
    const recentSessions = buildRecentSessions(this.state, scope, range, recentSessionLimit)
    report.summary.channelReports = channelReports(
      getFilteredDaily(this.state, scope, range),
      recentSessions,
      recentSessionLimit,
      (dailyAggregates) => project({ ...this.state, dailyAggregates, sessions: [] }),
      (rows, base) => {
        const result = {
          ...base,
          events: 0,
          inputTokens: 0,
          outputTokens: 0,
          cachedInputTokens: 0,
          reasoningOutputTokens: 0,
          totalTokens: 0,
          hasInferredPricing: false
        }
        for (const row of rows) {
          result.events += row.eventCount
          result.inputTokens += row.inputTokens
          result.outputTokens += row.outputTokens
          result.cachedInputTokens += row.cachedInputTokens
          result.reasoningOutputTokens += row.reasoningOutputTokens
          result.totalTokens += row.totalTokens
          result.hasInferredPricing ||= row.hasInferredPricing
        }
        return result
      }
    )
    return { scanState: this.getScanState(), ...report, recentSessions }
  }

  async getSummary(scope: CodexUsageScope, range: CodexUsageRange): Promise<CodexUsageSummary> {
    await this.refresh(false)
    return buildSummary(this.state, scope, range)
  }

  /** Today's spend for the status bar: reads only today's day-sorted rows, never sessions. */
  async getTodayTotals(): Promise<UsageTodayTotals | null> {
    await this.refresh(false)
    // Tracking may turn off while the refresh scan runs.
    if (!this.state.scanState.enabled) {
      return null
    }
    const day = formatLocalDay(new Date())
    const rows = dailyRowsFrom(this.state.dailyAggregates, day)
    const countTokens = (row: (typeof rows)[number]): number => row.totalTokens
    const tokens = rows.reduce((sum, row) => sum + countTokens(row), 0)
    const channels = channelSpend(rows, countTokens, priceCodexDailyRows)
    return { day, tokens, ...priceCodexDailyRows(rows), ...(channels && { channels }) }
  }

  async getDaily(scope: CodexUsageScope, range: CodexUsageRange): Promise<CodexUsageDailyPoint[]> {
    await this.refresh(false)
    return buildDaily(this.state, scope, range)
  }

  async getBreakdown(
    scope: CodexUsageScope,
    range: CodexUsageRange,
    kind: CodexUsageBreakdownKind
  ): Promise<CodexUsageBreakdownRow[]> {
    await this.refresh(false)
    return buildBreakdown(this.state, scope, range, kind)
  }

  async getRecentSessions(
    scope: CodexUsageScope,
    range: CodexUsageRange,
    limit = 12
  ): Promise<CodexUsageSessionRow[]> {
    await this.refresh(false)
    return buildRecentSessions(this.state, scope, range, limit)
  }

  async getAutomationRunUsage(input: AutomationUsageInput): Promise<AutomationRunUsage> {
    await this.whenLoaded()
    return resolveCodexAutomationRunUsage(input, {
      getState: () => this.state,
      refresh: (force) => this.refresh(force),
      isScanning: () => this.getScanState().isScanning
    })
  }
}
