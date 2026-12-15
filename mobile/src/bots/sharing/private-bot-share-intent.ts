import { applicationScheme, privateOrigins } from '../../../../src/shared/private-cloud/instance'
import { parseBotShareId } from '../../../../src/shared/skills/sharing/skill-share-link'

// Only canonical links published by this instance can seed a draft. No URL parameters reach Home.
export function privateBotShareIntent(value: string): string | null {
  if (!privateOrigins) {
    return null
  }
  const id = parseBotShareId(value)
  if (!id) {
    return null
  }
  const link = `${privateOrigins.share}/bots/share/${id}`
  return value === `${applicationScheme}://bots/share/${id}` || value === link ? link : null
}

type Receive = (link: string) => boolean
let receive: Receive | null = null
let pending: string | null = null

// Keep only the latest link while Home is mounting, a computer is reconnecting or a draft is open.
function deliver() {
  if (pending && receive?.(pending)) {
    pending = null
    receive = null
  }
}

export function publishBotShareIntent(link: string): void {
  pending = link
  deliver()
}

export function receiveBotShareIntents(accept: Receive): () => void {
  receive = accept
  deliver()
  return () => {
    if (receive === accept) {
      receive = null
    }
  }
}
