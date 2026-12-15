import { useCallback, useState } from 'react'
import { useFocusEffect } from 'expo-router'
import { privateCloud } from '../../../src/shared/private-cloud/instance'
import { receiveSkillLink } from './private-skill-link'

export function useHomeSkillShare(available: boolean) {
  const [draft, setDraft] = useState<{ link: string; hostId?: string } | null>(null)
  const open = useCallback((hostId: string) => setDraft({ link: '', hostId }), [])
  useFocusEffect(
    useCallback(() => {
      if (!privateCloud || !available || draft) {
        return undefined
      }
      return receiveSkillLink((link) => setDraft({ link }))
    }, [available, draft])
  )
  return { draft, open: privateCloud ? open : undefined, close: () => setDraft(null) }
}
