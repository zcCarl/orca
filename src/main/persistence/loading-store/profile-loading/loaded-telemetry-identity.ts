import { pinnedInstance } from '../../../../shared/private-cloud/instance'
import { randomUUID } from 'node:crypto'
import {
  isTelemetryInstallId,
  parseOnboardingAgentSurfaceCohort,
  type OnboardingAgentSurfaceCohort
} from '../../../../shared/telemetry/telemetry-settings-types'
import type { PersistedState } from '../../../../shared/orca-profiles/persisted-state-types'
import type { StoreRuntimeState } from '../store-runtime-state'
export function migrateTelemetryIdentity(
  runtime: Pick<StoreRuntimeState, 'loadNeedsSave'>,
  state: PersistedState,
  fileExistedOnLoad: boolean,
  assignOnboardingAgentSurfaceCohort?: () => OnboardingAgentSurfaceCohort
): PersistedState {
  let existing = state.settings?.telemetry
  if (pinnedInstance && existing && existing.privateConsentNamespace !== pinnedInstance.namespace) {
    existing = { ...existing, optedIn: false, privateConsentNamespace: pinnedInstance.namespace }
    state = { ...state, settings: { ...state.settings, telemetry: existing } }
    runtime.loadNeedsSave = true
  }
  const installId = existing?.installId
  const validId = isTelemetryInstallId(installId)
  const inherited = parseOnboardingAgentSurfaceCohort(existing?.onboardingAgentSurfaceCohort)
  // Partial telemetry blocks still require migration unless all invariants hold.
  if (
    typeof existing?.existedBeforeTelemetryRelease === 'boolean' &&
    validId &&
    existing.onboardingAgentSurfaceCohort === inherited &&
    (existing.optedIn === true || existing.optedIn === false || existing.optedIn === null)
  ) {
    return state
  }
  const resolvedExistedBefore =
    typeof existing?.existedBeforeTelemetryRelease === 'boolean'
      ? existing.existedBeforeTelemetryRelease
      : fileExistedOnLoad
  runtime.loadNeedsSave = true
  return {
    ...state,
    settings: {
      ...state.settings,
      telemetry: {
        ...existing,
        ...(pinnedInstance ? { privateConsentNamespace: pinnedInstance.namespace } : {}),
        existedBeforeTelemetryRelease: resolvedExistedBefore,
        // Preserve explicit true, false and null; only absence uses the cohort default.
        optedIn:
          existing?.optedIn === true || existing?.optedIn === false || existing?.optedIn === null
            ? existing.optedIn
            : pinnedInstance
              ? false
              : resolvedExistedBefore
                ? null
                : true,
        installId: validId ? installId : randomUUID(),
        onboardingAgentSurfaceCohort: validId
          ? inherited
          : fileExistedOnLoad
            ? undefined
            : assignOnboardingAgentSurfaceCohort?.()
      }
    }
  }
}
