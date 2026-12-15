import type { ReactNode } from 'react'
import { View } from 'react-native'
import { themedStyleSheet, useThemedStyles } from '../../theme/themed-styles'
import { useSoftKeyboard } from '../../platform/keyboard/keyboard-occlusion'
import { AgentSpinnerActiveContext } from '../../agents/presentation/agent-spinner-visibility'
export function HomeTabPane(props: {
  visible: boolean
  spinnerActive: boolean
  children: ReactNode
}) {
  const styles = useThemedStyles(stylesSheet)
  return (
    <View style={props.visible ? styles.fill : styles.hidden}>
      <AgentSpinnerActiveContext value={props.spinnerActive}>
        {props.children}
      </AgentSpinnerActiveContext>
    </View>
  )
}

// The keyboard covers the tab bar, so it steps out and a tab's bottom search bar sits right on the keyboard.
export function HomeTabBarUnderKeyboard(props: { focused: boolean; children: ReactNode }) {
  const styles = useThemedStyles(stylesSheet)
  const keyboardUp = useSoftKeyboard().visible
  // Hidden, not unmounted, so its badges don't replay their entrance; a keyboard above Home leaves it be.
  return <View style={props.focused && keyboardUp && styles.hidden}>{props.children}</View>
}

const stylesSheet = themedStyleSheet(() => ({ fill: { flex: 1 }, hidden: { display: 'none' } }))
