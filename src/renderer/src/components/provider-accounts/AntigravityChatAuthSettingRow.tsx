import type { ReactNode } from 'react'
import { Label } from '../ui/label'

/** Label on the left, its control on the right. */
export function AntigravityChatAuthSettingRow(props: {
  htmlFor: string
  label: string
  children: ReactNode
}): React.JSX.Element {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 [&>:last-child]:min-w-0 [&>:last-child]:max-w-56">
      <div className="min-w-0 text-sm font-medium">
        <Label htmlFor={props.htmlFor}>{props.label}</Label>
      </div>
      {props.children}
    </div>
  )
}
