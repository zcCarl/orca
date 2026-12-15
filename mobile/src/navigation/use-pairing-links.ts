import { privateSkillLink, publishSkillLink } from '../skills/private-skill-link'
import { useEffect } from 'react'
import { useRouter } from 'expo-router'
import * as Linking from 'expo-linking'
import { parseConnectorLinkUrl } from '../../../src/shared/connectors/connector-return-link-url'
import { extractPairingCodeFromUrl } from '../pairing/pairing'
import { consumeInitialLaunchIntent } from './initial-launch-intent'
import { parseBotLinkTarget } from '../bots/bot-link-target'
import {
  privateBotShareIntent,
  publishBotShareIntent
} from '../bots/sharing/private-bot-share-intent'
import { publishBotLink } from '../bots/pending-bot-link'
import { deliverConnectorReturn } from '../bots/connectors/connector-return-link'
import { forwardConnectorReturnToShell } from '../mobile-web-shell/session/shell-connector-returns'

export function usePairingLinks(): void {
  const router = useRouter()
  useEffect(() => {
    let disposed = false
    let receivedLiveUrl = false
    function handleUrl(url: string) {
      if (disposed) {
        return
      }
      const code = extractPairingCodeFromUrl(url)
      if (code) {
        // Replace the camera's unmatched pair route so Back cannot reveal the router error.
        router.replace({ pathname: '/pair-confirm', params: { code } })
        return
      }
      const connectorLink = parseConnectorLinkUrl(url)
      if (connectorLink) {
        if (!deliverConnectorReturn(connectorLink)) {
          forwardConnectorReturnToShell(connectorLink)
        }
        return
      }
      const skill = privateSkillLink(url)
      if (skill) {
        router.dismissTo('/')
        publishSkillLink(skill)
        return
      }
      const share = privateBotShareIntent(url)
      if (share) {
        router.dismissTo('/')
        publishBotShareIntent(share)
        return
      }
      const botLink = parseBotLinkTarget(url)
      if (botLink) {
        // Return to Home; the bot opens from there once a host claims it.
        router.dismissTo('/')
        publishBotLink(botLink)
      }
    }

    const intent = consumeInitialLaunchIntent('pairing-link')
    if (intent) {
      void Linking.getInitialURL()
        .then((url) => {
          if (
            url &&
            !intent.discarded &&
            !(receivedLiveUrl && (privateBotShareIntent(url) || privateSkillLink(url)))
          ) {
            handleUrl(url)
          }
        })
        .catch(() => {})
    }
    const sub = Linking.addEventListener('url', ({ url }) => {
      receivedLiveUrl = true
      handleUrl(url)
    })
    return () => {
      disposed = true
      sub.remove()
    }
  }, [router])
}
