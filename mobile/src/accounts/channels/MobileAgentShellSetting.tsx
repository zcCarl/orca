import { useEffect, useState } from 'react'
import * as z from 'zod'
import { ListGroup, ListRow, SectionHeader } from '../../components/list/ListGroup'
import { MobileSwitch } from '../../components/controls/MobileSwitch'
import { useMobileTranslation } from '../../i18n/use-mobile-translation'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'
const read = rpcResultVariant('value', z.object({ enabled: z.boolean() }))
const get = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-shell.get',
    method: 'settings.agentShell.get',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read
  })
)
const update = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'agent-shell.update',
    method: 'settings.agentShell.update',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read
  })
)
export function MobileAgentShellSetting({
  client,
  connected
}: {
  client: RpcClient | null
  connected: boolean
}) {
  const t = useMobileTranslation()
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let live = true
    setEnabled(null)
    if (client && connected) {
      void get
        .request(client)
        .then((reply) => {
          if (live) {
            setEnabled(get.interpret(reply).enabled)
          }
        })
        .catch((reason: unknown) => {
          if (live) {
            setError(String(reason))
          }
        })
    }
    return () => {
      live = false
    }
  }, [client, connected])
  const change = async (value: boolean) => {
    if (!client) {
      return
    }
    setBusy(true)
    setError(null)
    try {
      setEnabled(
        update.interpret(
          await update.request(client, { enabled: value }, { failWhenDisconnected: true })
        ).enabled
      )
    } catch (reason) {
      setError(String(reason))
    } finally {
      setBusy(false)
    }
  }
  const title = t('channels.shell', 'Agent command acceleration')
  return (
    <>
      <SectionHeader title={t('channels.experimental', 'Experimental')} />
      <ListGroup>
        <ListRow
          title={title}
          subtitle={
            error ??
            t(
              'channels.shellHint',
              'Reuse Bash workers on this host. Applies to new agent processes; restricted commands retain the normal approval flow.'
            )
          }
          accessory={
            <MobileSwitch
              value={enabled === true}
              disabled={!connected || enabled === null || busy}
              accessibilityLabel={title}
              onValueChange={(value) => void change(value)}
            />
          }
        />
      </ListGroup>
    </>
  )
}
