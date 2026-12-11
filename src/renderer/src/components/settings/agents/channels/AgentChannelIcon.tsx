import type React from 'react'
import { cn } from '@/lib/class-names'
// Provider logos from cc-switch (MIT, https://github.com/farion1231/cc-switch): bundled static SVG, no scripts.
import presetIcons from './agent-channel-preset-icons.json'

const ICONS: Readonly<Record<string, string>> = presetIcons

type Props = {
  name: string
  icon?: string
  /** Brand color for the letter badge when there is no logo. */
  color?: string
  className?: string
}

/** The provider's logo, or a letter badge in its brand color. */
export function AgentChannelIcon({ name, icon, color, className }: Props): React.JSX.Element {
  const svg = icon ? ICONS[icon] : undefined
  const box = 'flex size-5 shrink-0 items-center justify-center overflow-hidden rounded-md'
  if (svg) {
    return (
      <span
        aria-hidden
        className={cn(box, 'bg-muted/60 p-0.5 text-foreground', className)}
        dangerouslySetInnerHTML={{ __html: svg }}
      />
    )
  }
  const letter = Array.from(name.trim())[0]?.toUpperCase() ?? '?'
  return (
    <span
      aria-hidden
      className={cn(
        box,
        'text-xs font-semibold',
        color ? 'text-foreground' : 'bg-muted text-muted-foreground',
        className
      )}
      style={
        color
          ? { backgroundColor: `color-mix(in srgb, ${color} 24%, var(--background))` }
          : undefined
      }
    >
      {letter}
    </span>
  )
}
