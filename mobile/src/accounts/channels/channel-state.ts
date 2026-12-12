import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { getChannels, getChannelStatus } from './channel-operations'

export async function readChannelState(client: RpcClient) {
  const [settings, status] = await Promise.all([
    getChannels.request(client),
    getChannelStatus.request(client)
  ])
  return { config: getChannels.interpret(settings), status: getChannelStatus.interpret(status) }
}
