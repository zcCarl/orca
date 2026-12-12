import { Text } from 'react-native'
import { useThemedStyles } from '../../theme/themed-styles'
import { stylesSheet } from '../mobile-accounts-screen-styles'
export function ChannelError({ error }: { error: string | null }) {
  const styles = useThemedStyles(stylesSheet)
  return error ? (
    <Text accessibilityRole="alert" style={styles.groupNote}>
      {error}
    </Text>
  ) : null
}
