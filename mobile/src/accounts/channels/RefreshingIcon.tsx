import { ActivityIndicator } from 'react-native'
export function RefreshingIcon({ color }: { color?: string }) {
  return <ActivityIndicator size="small" color={color} />
}
