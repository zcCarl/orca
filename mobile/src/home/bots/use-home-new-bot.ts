import { useFocusEffect } from 'expo-router'
import { useCallback, useState } from 'react'
import { receiveBotShareIntents } from '../../bots/sharing/private-bot-share-intent'

export function useHomeNewBot(canCreate: boolean, showBots: () => void, blocked = false) {
  const [newBot, setNewBot] = useState<{ link?: string } | null>(null)
  const openNewBot = useCallback(() => setNewBot({}), [])
  const closeNewBot = useCallback(() => setNewBot(null), [])
  useFocusEffect(
    useCallback(() => {
      if (newBot || blocked) {
        return undefined
      }
      return receiveBotShareIntents((link) => {
        showBots()
        if (!canCreate) {
          return false
        }
        setNewBot({ link })
        return true
      })
    }, [canCreate, newBot, showBots, blocked])
  )
  return { newBot, openNewBot, closeNewBot }
}
