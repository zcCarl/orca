import { privateCloud } from '../../../src/shared/private-cloud/instance'
import type { PhoneSkillReviewRequest } from '../../../src/shared/rpc-contract/skills/skills-share-params'
import {
  PhoneSkillReviewResult,
  PhoneSkillInstallResult
} from '../../../src/shared/skills/sharing/phone-skill-share'
import { parseSkillShareId } from '../../../src/shared/skills/sharing/skill-share-link'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { privateSkillLink } from './private-skill-link'

const review = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'skills.share.review',
    method: 'skills.share.review',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('skill-share-review', PhoneSkillReviewResult)
  })
)
const install = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'skills.share.install',
    method: 'skills.share.install',
    acceptance: 'require-result-or-throw-message',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant('skill-share-install', PhoneSkillInstallResult)
  })
)

export async function reviewSkillLink(
  client: RpcClient,
  link: string,
  destination: PhoneSkillReviewRequest['destination']
) {
  const shareId = parseSkillShareId(privateSkillLink(link.trim()) ?? '')
  if (!privateCloud || !shareId) {
    return { status: 'unavailable' as const }
  }
  return review.interpret(
    await review.request(
      client,
      { namespace: privateCloud.namespace, shareId, destination },
      { failWhenDisconnected: true, responseTimeoutMs: 60000 }
    )
  )
}

export async function installReviewedSkills(
  client: RpcClient,
  reviewId: string,
  selectedSkillIds: string[]
) {
  return install.interpret(
    await install.request(
      client,
      { reviewId, selectedSkillIds },
      { failWhenDisconnected: true, responseTimeoutMs: 180000 }
    )
  )
}
