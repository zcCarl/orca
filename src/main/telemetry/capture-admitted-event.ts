import type { track as trackEvent } from './client'
import type * as events from '../../shared/telemetry/telemetry-event-classification'
import type { Store } from '../persistence/loading-store/store'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import { validate } from './validator'
import { noteTelemetryEventQueued } from './event-sampling'
import * as protectedMilestones from './protected-milestones'
import { rollUpPickerAccept } from './picker-accept-rollup'
import {
  saveDashboardActiveDay,
  shouldSkipPersistedDashboardActiveDay,
  type resolveTrackedDashboardActive
} from './agent-dashboard-active-days'
export function captureAdmittedEvent<N extends events.EventName>(input: {
  name: N
  props: events.EventProps<N>
  settings: GlobalSettings
  storeRef: Store
  now: number
  withinBudget: boolean
  milestoneDay: ReturnType<typeof protectedMilestones.observationDay>
  dashboardActive: ReturnType<typeof resolveTrackedDashboardActive>
  sampleRate: number
  track: typeof trackEvent
  enqueueCapture: (name: events.EventName, props: Readonly<Record<string, unknown>>) => void
}) {
  const {
    name,
    props,
    settings,
    storeRef,
    now,
    withinBudget,
    milestoneDay,
    dashboardActive,
    sampleRate,
    track,
    enqueueCapture
  } = input
  // Validate schemas, exact keys, enums and bounded strings at one entry point.
  const result = validate(name, props)
  if (!result.ok) {
    return false
  }
  if (milestoneDay !== null) {
    protectedMilestones.record(name, result.props, settings, milestoneDay)
  }
  if (!withinBudget) {
    return false
  }
  if (
    dashboardActive &&
    shouldSkipPersistedDashboardActiveDay(settings, dashboardActive.surface, dashboardActive.day)
  ) {
    return false
  }
  const mainOwnedProps =
    name === 'app_opened'
      ? {
          agent_dashboard_enabled: settings.experimentalAgentDashboardPopout === true,
          bun_aot_runtime_enabled: settings.experimentalBunAotRuntime === true
        }
      : sampleRate < 1
        ? { sample_rate: sampleRate }
        : {}

  if (name === 'native_chat_picker_item_accepted') {
    return rollUpPickerAccept(result.props, now, storeRef, track)
  }
  enqueueCapture(name, { ...result.props, ...mainOwnedProps })
  noteTelemetryEventQueued(name, result.props, now, storeRef)
  if (dashboardActive) {
    saveDashboardActiveDay(storeRef, settings, dashboardActive.surface, dashboardActive.day)
  }
  return true
}
