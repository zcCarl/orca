import { Undo2, Zap } from 'lucide-react-native'
import { useCallback } from 'react'
import { Platform, View, type HostInstance } from 'react-native'
import {
  commandFallback,
  commandRouteLabel,
  type CommandRoute
} from '../../../../../../src/shared/native-chat/tools/command-route'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'

export function MobileCommandRouteIcon({
  route,
  size
}: {
  route: CommandRoute
  size: number
}): React.JSX.Element {
  const t = useMobileTranslation()
  const colors = useMobileColors()
  const label = commandRouteLabel(route, t)
  const setWebTitle = useCallback(
    (node: HostInstance | null) => {
      if (node instanceof HTMLElement) {
        node.title = label
      }
    },
    [label]
  )
  const Icon = commandFallback(route) ? Undo2 : Zap
  return (
    <View
      accessibilityRole="image"
      accessibilityLabel={label}
      ref={Platform.OS === 'web' ? setWebTitle : undefined}
    >
      <Icon size={size} color={colors.textPrimary} />
    </View>
  )
}
