import { Undo2, Zap } from 'lucide-react'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { useTranslate } from '@/i18n/use-translate'
import {
  commandFallback,
  commandRouteLabel,
  type CommandRoute
} from '../../../../../../shared/native-chat/tools/command-route'

export function CommandRouteIcon({ route }: { route: CommandRoute }): React.JSX.Element {
  const t = useTranslate()
  const label = commandRouteLabel(route, t)
  const Icon = commandFallback(route) ? Undo2 : Zap
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span
          role="img"
          aria-label={label}
          className="inline-flex shrink-0 items-center text-chat-foreground"
        >
          <Icon aria-hidden className="size-3.5" />
        </span>
      </TooltipTrigger>
      <TooltipContent side="top" sideOffset={4} className="max-w-64">
        {label}
      </TooltipContent>
    </Tooltip>
  )
}
