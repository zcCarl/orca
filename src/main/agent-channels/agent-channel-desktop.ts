import { app, ipcMain, net } from 'electron'
import type { Store } from '../persistence/loading-store/store'
import { agentChannelService, setAgentChannelFetch } from './agent-channel-service'

export function startAgentChannelService(store: Store): void {
  setAgentChannelFetch((url, init) => net.fetch(url, init))
  const service = agentChannelService(store)
  const methods = [
    'getStatus',
    'saveKey',
    'clearKey',
    'test',
    'resetStats',
    'refreshBalance',
    'probeEndpoints',
    'listModels'
  ] as const
  for (const name of methods) {
    ipcMain.handle(`agentChannels:${name}`, (_event, ...args: unknown[]) =>
      Reflect.apply(service[name], service, args)
    )
  }
  app.once('will-quit', () => {
    void service.close()
  })
}
