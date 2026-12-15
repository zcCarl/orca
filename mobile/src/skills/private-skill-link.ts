import {
  applicationScheme,
  privateCloud,
  privateInstanceExpired
} from '../../../src/shared/private-cloud/instance'
import { parseSkillShareId } from '../../../src/shared/skills/sharing/skill-share-link'

export function privateSkillLink(value: string): string | null {
  if (!privateCloud || privateInstanceExpired()) {
    return null
  }
  const id = parseSkillShareId(value)
  if (!id) {
    return null
  }
  const link = `${privateCloud.origins.share}/skills/share/${id}`
  return value === `${applicationScheme}://skills/share/${id}` || value === link ? link : null
}

let pending: string | null = null
let listener: ((link: string) => void) | null = null
function deliver() {
  if (pending && listener) {
    const open = listener
    const link = pending
    pending = null
    listener = null
    open(link)
  }
}
export function publishSkillLink(link: string) {
  pending = privateSkillLink(link)
  deliver()
}
export function receiveSkillLink(open: (link: string) => void) {
  listener = open
  deliver()
  return () => {
    if (listener === open) {
      listener = null
    }
  }
}
