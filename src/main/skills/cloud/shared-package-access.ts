import { privateInstanceExpired, privateOrigins } from '../../../shared/private-cloud/instance'
import type { SkillCloudOperation } from '../../../shared/skills/sharing/skill-cloud-contract'
import { SkillCloudRequestError } from './skill-cloud-request-error'

export async function readSharedPackage<T>(
  origin: string,
  read: (apiUrl: string, token?: string) => Promise<T>,
  authenticate: (run: (token: string, url: string) => Promise<T>) => Promise<SkillCloudOperation<T>>
): Promise<SkillCloudOperation<T>> {
  try {
    return { status: 'ok', value: await read(origin) }
  } catch (error) {
    if (
      !privateOrigins ||
      origin !== privateOrigins.share ||
      privateInstanceExpired() ||
      !(error instanceof SkillCloudRequestError) ||
      error.statusCode !== 401 ||
      error.code !== 'share_sign_in_required'
    ) {
      throw error
    }
    return authenticate((token, url) => {
      if (url !== origin || privateInstanceExpired()) {
        throw new Error('share_instance_mismatch')
      }
      return read(url, token)
    })
  }
}
