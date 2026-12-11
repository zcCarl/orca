import type React from 'react'
import type { LucideIcon } from 'lucide-react'

type Props = {
  icon: LucideIcon
  title: string
  /** A small action on the heading's right, e.g. "Fetch model list". */
  action?: React.ReactNode
  children: React.ReactNode
}

/** One titled block of the channel dialog, ruled off from the block above. */
export function AgentChannelFormSection({
  icon: Icon,
  title,
  action,
  children
}: Props): React.JSX.Element {
  return (
    <section className="space-y-3 border-t border-border/60 pt-4 first:border-t-0 first:pt-0">
      <div className="flex min-h-6 items-center justify-between gap-2">
        <h3 className="flex items-center gap-2 text-sm font-semibold">
          <Icon className="size-4 text-muted-foreground" />
          {title}
        </h3>
        {action}
      </div>
      {children}
    </section>
  )
}
