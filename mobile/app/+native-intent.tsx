// usePairingLinks owns a connect trip's "Open Orca" return and every orca://bot link; app/ has no route
// for either, so Expo Router would land on Unmatched Route after usePairingLinks already went Home.
import { privateSkillLink } from '../src/skills/private-skill-link'
import { privateBotShareIntent } from '../src/bots/sharing/private-bot-share-intent'
import { parseBotLinkTarget } from '../src/bots/bot-link-target'
import { isConnectorReturnLink } from '../src/bots/connectors/connector-return-link'

export function redirectSystemPath({ path }: { path: string | null }): string | null {
  return path !== null &&
    (isConnectorReturnLink(path) ||
      parseBotLinkTarget(path) !== null ||
      privateSkillLink(path) !== null ||
      privateBotShareIntent(path) !== null)
    ? null
    : path
}
