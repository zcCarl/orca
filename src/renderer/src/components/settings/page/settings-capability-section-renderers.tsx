import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs'
import { HostAgentChannelsSection } from '../agents/channels/HostAgentChannelsSection'
import { AccountsPane } from '../accounts/AccountsPane'
import { getProviderAccountsOwnerKey } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { AgentsPane } from '../agents/AgentsPane'
import { AgentDefaultSurfaceSection } from '../agents/surfaces/AgentDefaultSurfaceSection'
import { ComputerUsePane } from '../computer-use/ComputerUsePane'
import { LinearAgentSkillPane } from '../skills/linear/LinearAgentSkillPane'
import { OrchestrationPane } from '../orchestration/OrchestrationPane'
import { VoicePane } from '../voice/VoicePane'
import { SettingsSection } from '../section-layout/SettingsSection'
import { McpServersSettings } from '../mcp-servers/McpServersSettings'
import { SettingsHostScopeUnavailableNotice } from '../host-scope/SettingsHostScopePicker'
import { LOCAL_SETTINGS_HOST_SCOPE } from '../host-scope/settings-host-scope'
import { wslHostDistroForTarget } from '@/runtime/provider-accounts/ownership/wsl-host-account-owner'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getSettingsHostServerName, type SettingsRenderContext } from './settings-render-context'

export function renderAgentsSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, terminal, view } = context
  return (
    <SettingsSection
      id="agents"
      title={t('auto.components.settings.Settings.8afa676615', 'Agents')}
      description={t(
        'auto.components.settings.Settings.ec1ba547f7',
        'Manage AI agents, set a default, and customize commands.'
      )}
      searchEntries={navigation.getSectionSearchEntries('agents')}
    >
      {view.isSectionMounted('agents') ? (
        <div className="space-y-8">
          {/* A web page's server is set from a desktop; its caption names "this computer". */}
          {model.showDesktopOnlySettings || model.settingsHostScope.target.kind === 'local' ? (
            <AgentDefaultSurfaceSection
              key={runtimeTargetEnvironmentId(model.settingsHostScope.target) ?? 'local'}
              settings={model.settings}
              hostScope={model.settingsHostScope}
            />
          ) : null}
          <AgentsPane
            settings={model.settings}
            updateSettings={model.updateSettings}
            hostScope={model.settingsHostScope}
            showDeleteAgentHistory
            wslSupportedPlatform={terminal.localWslSupportedPlatform}
            wslAvailable={terminal.localWindowsRuntimeCapabilities.wslAvailable}
            wslDistros={terminal.localWindowsRuntimeCapabilities.wslDistros}
            wslCapabilitiesLoading={terminal.localWindowsRuntimeCapabilities.isLoading}
          />
        </div>
      ) : null}
    </SettingsSection>
  )
}

export function renderMcpServersSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="mcp-servers"
      title={t('settings.mcpServers.title', 'MCP servers')}
      description={t(
        'settings.mcpServers.description',
        'Servers your agents can use. Changes apply to new sessions.'
      )}
      searchEntries={navigation.getSectionSearchEntries('mcp-servers')}
      // A server's page draws its own header: its logo, name and address.
      hideHeader={model.mcpServerSubPage !== null}
    >
      {!view.isSectionMounted('mcp-servers') ? null : !model.settingsHostScope.available ? (
        <SettingsHostScopeUnavailableNotice />
      ) : (
        <McpServersSettings
          key={runtimeTargetEnvironmentId(model.settingsHostScope.target) ?? 'local'}
          target={model.settingsHostScope.target}
          subPage={model.mcpServerSubPage}
          onSubPage={model.setMcpServerSubPage}
        />
      )}
    </SettingsSection>
  )
}

export function renderAccountsSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, terminal, view } = context
  const wslHostDistro = wslHostDistroForTarget(
    model.settingsHostScope.target,
    model.runtimeEnvironments
  )
  return (
    <SettingsSection
      id="accounts"
      title={t('auto.components.settings.Settings.4198aae333', 'AI accounts & channels')}
      description={t(
        'auto.components.settings.Settings.21f09426ea',
        'Sign in, switch accounts and check plan usage. Usage-only credentials are never used to route requests.'
      )}
      searchEntries={navigation.getSectionSearchEntries('accounts')}
    >
      {!view.isSectionMounted('accounts') ? null : !model.settingsHostScope.available ? (
        <SettingsHostScopeUnavailableNotice />
      ) : (
        <Tabs
          value={model.showChannels ? 'channels' : 'accounts'}
          onValueChange={(value) => model.setShowChannels(value === 'channels')}
          className="min-w-0"
        >
          <TabsList className="max-w-full group-data-[orientation=horizontal]/tabs:h-auto">
            <TabsTrigger className="whitespace-normal" value="accounts">
              {t('agentChannels.accountsTab', 'Accounts & usage')}
            </TabsTrigger>
            <TabsTrigger className="whitespace-normal" value="channels">
              {t('agentChannels.title', 'Custom channels')}
            </TabsTrigger>
          </TabsList>
          <TabsContent value="accounts" className="min-w-0">
            <div id="accounts-usage">
              {wslHostDistro ? (
                // A WSL host's orcad has no account services; this desktop owns its distro's accounts.
                <AccountsPane
                  key={wslHostDistro ?? getProviderAccountsOwnerKey(model.settingsHostScope.target)}
                  nativeAccounts={model.nativeAccounts}
                  onAccountLocationChange={model.releaseNativeAccounts}
                  settings={model.settings}
                  updateSettings={model.updateSettings}
                  updateSettingsOrThrow={model.updateSettingsOrThrow}
                  hostScope={LOCAL_SETTINGS_HOST_SCOPE}
                  wslHostDistro={wslHostDistro}
                  wslSupportedPlatform={terminal.localWslSupportedPlatform}
                  wslAvailable={terminal.localWindowsRuntimeCapabilities.wslAvailable}
                  wslDistros={terminal.localWindowsRuntimeCapabilities.wslDistros}
                  wslCapabilitiesLoading={terminal.localWindowsRuntimeCapabilities.isLoading}
                />
              ) : (
                <AccountsPane
                  key={wslHostDistro ?? getProviderAccountsOwnerKey(model.settingsHostScope.target)}
                  nativeAccounts={model.nativeAccounts}
                  onAccountLocationChange={model.releaseNativeAccounts}
                  settings={model.settings}
                  updateSettings={model.updateSettings}
                  updateSettingsOrThrow={model.updateSettingsOrThrow}
                  hostScope={model.settingsHostScope}
                  wslSupportedPlatform={terminal.runtimeWslSupportedPlatform}
                  wslAvailable={terminal.windowsTerminalCapabilities.wslAvailable}
                  wslDistros={terminal.windowsTerminalCapabilities.wslDistros}
                  wslCapabilitiesLoading={terminal.windowsTerminalCapabilities.isLoading}
                  accountOwnerPlatform={terminal.windowsTerminalCapabilities.hostPlatform}
                />
              )}
            </div>
          </TabsContent>
          <TabsContent value="channels" className="min-w-0">
            <div id="agent-channels" className="space-y-4">
              <p className="text-sm text-muted-foreground">
                {t(
                  'agentChannels.scope',
                  'Set third-party URLs, channel keys, model mappings and routing separately from direct sign-in.'
                )}
              </p>
              <HostAgentChannelsSection hostScope={model.settingsHostScope} />
            </div>
          </TabsContent>
        </Tabs>
      )}
    </SettingsSection>
  )
}

export function renderOrchestrationSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element {
  const { model, navigation, view } = context
  return (
    <SettingsSection
      id="orchestration"
      title={t('auto.components.settings.Settings.00c3a7950d', 'Orchestration')}
      description={t(
        'auto.components.settings.Settings.475980f53d',
        'Coordinate multiple coding agents through Orca.'
      )}
      searchEntries={navigation.getSectionSearchEntries('orchestration')}
    >
      {view.isSectionMounted('orchestration') ? (
        <OrchestrationPane
          hostScope={model.settingsHostScope}
          settings={model.settings}
          updateSettings={model.updateSettings}
        />
      ) : null}
    </SettingsSection>
  )
}

export function renderLinearSettingsSection(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { model, navigation, view } = context
  return model.linearConnected ? (
    <SettingsSection
      id="linear"
      title={t('auto.components.settings.Settings.linearTitle', 'Linear')}
      description={t(
        'auto.components.settings.Settings.linearDescription',
        'How Linear works in Orca, setup checklist, agent skill, and example prompts.'
      )}
      searchEntries={navigation.getSectionSearchEntries('linear')}
    >
      {view.isSectionMounted('linear') ? <LinearAgentSkillPane /> : null}
    </SettingsSection>
  ) : null
}

export function renderDesktopCapabilitySettingsSections(
  context: SettingsRenderContext,
  t: Translate = translate
): React.JSX.Element | null {
  const { model, navigation, view } = context
  const serverName = getSettingsHostServerName(model, t)
  return model.showDesktopOnlySettings ? (
    <>
      <SettingsSection
        id="computer-use"
        title={t('auto.components.settings.Settings.3f3e11cb5d', 'Computer use')}
        description={t(
          'auto.components.settings.Settings.7118953f14',
          'Enable agents to control any app on your computer.'
        )}
        searchEntries={navigation.getSectionSearchEntries('computer-use')}
      >
        {view.isSectionMounted('computer-use') ? <ComputerUsePane /> : null}
      </SettingsSection>

      <SettingsSection
        id="voice"
        title={t('auto.components.settings.Settings.5063bb47a5', 'Voice')}
        description={
          serverName === null
            ? t('components.settings.voice.pageDescription', 'Talk instead of typing in any pane.')
            : t(
                'components.settings.voice.localOnlyNotice',
                'Talk instead of typing in any pane. These settings apply to this computer only; {{host}} keeps its own.',
                { host: serverName }
              )
        }
        searchEntries={navigation.getSectionSearchEntries('voice')}
      >
        {view.isSectionMounted('voice') ? (
          <VoicePane
            settings={model.settings}
            updateSettings={model.updateSettings}
            writeSourceControlAiSettings={context.interactions.writeSourceControlAiSettingsOrThrow}
          />
        ) : null}
      </SettingsSection>
    </>
  ) : null
}
