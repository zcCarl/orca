import type { Session } from 'electron'
import { getProxySessionApplicationReadiness } from './proxy-settings'

/** Hold default-session requests until the newest app-wide proxy transition settles. */
export function installElectronProxyRequestGuard(
  proxySession: Session,
  allowed?: (url: string) => boolean
): void {
  proxySession.webRequest.onBeforeRequest((details, callback) => {
    const readiness = getProxySessionApplicationReadiness(proxySession)
    const answer = (ready: boolean): void =>
      callback(ready && (!allowed || allowed(details.url)) ? {} : { cancel: true })
    if (typeof readiness === 'boolean') {
      answer(readiness)
    } else {
      void readiness.then(answer)
    }
  })
}
