import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { NativeChatToolRun } from '../runs/NativeChatToolRun'
import type { CommandRoute } from '../../../../../../shared/native-chat/tools/command-route'
import type { NativeChatBlock } from '../../../../../../shared/native-chat/native-chat-types'

function command(command: string, commandRoute?: CommandRoute, exitCode = 0): NativeChatBlock[] {
  return [
    {
      type: 'tool-call',
      callId: command,
      name: 'shell',
      state: exitCode ? 'failed' : 'completed',
      input: { command },
      commandRoute,
      exitCode,
      durationMs: 124
    },
    {
      type: 'tool-result',
      callId: command,
      output: exitCode ? 'No match' : 'Example output',
      isError: !!exitCode
    }
  ]
}

function Rows() {
  return (
    <div className="native-chat-appearance bg-background p-4">
      <NativeChatToolRun blocks={command('git status --short', 'direct')} expandSignal={false} />
      <NativeChatToolRun blocks={command('Get-Location; Get-Date', 'cold')} expandSignal={false} />
      <NativeChatToolRun
        expandSignal
        blocks={[
          ...command('Get-Content README.md -TotalCount 12', 'read'),
          ...command('Get-ChildItem -File | Sort-Object LastWriteTime -Descending', 'warm'),
          ...command('$MyInvocation.MyCommand.Name', 'incompatible'),
          ...command('rg missing README.md', 'direct', 1),
          ...command('git branch --show-current')
        ]}
      />
    </div>
  )
}
export const desktop = defineFixture({ width: 620, render: () => <Rows /> })
export const narrow = defineFixture({ width: 320, render: () => <Rows /> })

function hover(selector: string) {
  return async (frame: HTMLElement) => {
    frame
      .querySelector(selector)
      ?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await new Promise((resolve) => setTimeout(resolve, 800))
  }
}

export const accelerated = defineFixture({ ...desktop, interact: hover('.lucide-zap') })
export const fallback = defineFixture({ ...desktop, interact: hover('.lucide-undo-2') })
