import {
  SKILL_CLOUD_UNCODED_ERROR,
  SkillCloudRequestError
} from '../../skills/cloud/skill-cloud-request-error'
import { BOT_SHARE_ERRORS } from '../../../shared/bots/bot-share-errors'
const SIZE_REFUSALS = new Set([
  'skill_package_compressed_size_limit',
  'skill_package_expanded_size_limit',
  'skill_package_total_size_limit',
  'skill_package_storage_quota_exceeded'
])

/** The refusals the owner can act on, as share codes; anything else stays as the cloud sent it. */
export function botShareCloudRefusal(error: unknown): unknown {
  if (!(error instanceof SkillCloudRequestError)) {
    return error
  }
  // Every bot route names its 404s, so an unnamed one is a cloud without bot routes registered.
  if (
    error.code === 'skill_package_bot_sharing_disabled' ||
    (error.statusCode === 404 && error.code === SKILL_CLOUD_UNCODED_ERROR)
  ) {
    return new Error(BOT_SHARE_ERRORS.unavailable)
  }
  if (error.code === 'skill_package_bot_avatar_invalid') {
    return new Error(BOT_SHARE_ERRORS.avatarRefused)
  }
  return SIZE_REFUSALS.has(error.code) ? new Error(BOT_SHARE_ERRORS.tooLarge) : error
}
