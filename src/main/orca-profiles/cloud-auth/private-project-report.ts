import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { ProjectReportRequest } from '../../../shared/rpc-contract/projects/project-runtime-params'
import { privateCloud, privateInstanceExpired } from '../../../shared/private-cloud/instance'
import { buildProjectOidcSubject } from '../../../shared/project/cloud/project-cloud-oidc-contract'
import { mainSessionFetch } from '../../network/main-session-fetch'
import { PrivateInstanceDeadline } from '../../startup/private-instance-deadline'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import { readCloudSession } from '../cloud-session/profile-cloud-session-owner'
import { runWithFreshOrcaCloudSession } from '../cloud-session/profile-cloud-session-refresh'
import { getOrcaCloudAuthConfig } from './profile-cloud-auth-config'
import { OrcaCloudRequestError } from './profile-cloud-client'

const id = lazyZodSchema(() => z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/))
const issued = lazyZodSchema(() =>
  z.object({
    id_token: z
      .string()
      .max(4096)
      .regex(/^[\w-]+\.[\w-]+\.[\w-]+$/),
    expires_at: z.number().int()
  })
)
const report = lazyZodSchema(() =>
  z.object({
    projectId: id,
    status: z.enum(['pending', 'running', 'complete', 'failed'])
  })
)

async function readResult(response: Response, expected: string, login: boolean): Promise<unknown> {
  if (
    response.redirected ||
    (response.url && response.url !== expected) ||
    !response.ok ||
    !response.headers.get('content-type')?.toLowerCase().startsWith('application/json') ||
    !response.body
  ) {
    await response.body?.cancel().catch(() => {})
    if (
      login &&
      !response.redirected &&
      (!response.url || response.url === expected) &&
      response.status === 401
    ) {
      throw new OrcaCloudRequestError(401)
    }
    throw new Error('project_request_refused')
  }
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  try {
    for (;;) {
      const chunk = await reader.read()
      if (chunk.done) {
        break
      }
      size += chunk.value.byteLength
      if (size > 8192) {
        throw new Error('project_response_too_large')
      }
      chunks.push(chunk.value)
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } finally {
    await reader.cancel().catch(() => {})
  }
}

export async function readPrivateProjectReport(
  userDataPath: string,
  input: z.infer<typeof ProjectReportRequest>
): Promise<z.infer<typeof report>> {
  const request = ProjectReportRequest.parse(input)
  const instance = privateCloud
  const services = instance?.projectReports
  if (
    !instance ||
    privateInstanceExpired() ||
    !services ||
    !Object.hasOwn(services, request.serviceId)
  ) {
    throw new Error('project_service_not_configured')
  }
  const config = getOrcaCloudAuthConfig()
  if (!config.configured || config.config.apiBaseUrl !== instance.origins.auth) {
    throw new Error('project_auth_unavailable')
  }
  const active = ensureActiveOrcaProfile(userDataPath)
  const cloud = active.profile.cloud
  if (!cloud?.activeOrgId) {
    throw new Error('project_organization_required')
  }
  const scope = { ...request, orgId: id.parse(cloud.activeOrgId) }
  const controller = new AbortController()
  const deadline = new PrivateInstanceDeadline(() => controller.abort())
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)])
  const check = (accessToken: string) => {
    signal.throwIfAborted()
    const current = ensureActiveOrcaProfile(userDataPath).profile
    if (
      privateCloud !== instance ||
      privateInstanceExpired() ||
      current.id !== active.profile.id ||
      current.cloud?.userId !== cloud.userId ||
      current.cloud?.cloudProfileId !== cloud.cloudProfileId ||
      current.cloud?.activeOrgId !== scope.orgId
    ) {
      throw new Error('project_context_changed')
    }
    const stored = readCloudSession(current.id, userDataPath)
    if (
      stored.status !== 'found' ||
      stored.session.accessToken !== accessToken ||
      stored.session.expiresAt <= Date.now()
    ) {
      throw new Error('project_session_changed')
    }
  }
  deadline.arm()
  try {
    const result = await runWithFreshOrcaCloudSession(
      config.config,
      active,
      userDataPath,
      async (session) => {
        check(session.accessToken)
        const url = `${instance.origins.auth}/v1/desktop/project/identity`
        const response = await mainSessionFetch(url, {
          method: 'POST',
          redirect: 'error',
          signal,
          headers: {
            'content-type': 'application/json',
            authorization: `Bearer ${session.accessToken}`
          },
          body: JSON.stringify(scope)
        })
        const identity = issued.parse(await readResult(response, url, true))
        check(session.accessToken)
        const claims: unknown = JSON.parse(
          Buffer.from(identity.id_token.split('.')[1]!, 'base64url').toString('utf8')
        )
        const expected = z
          .object({
            iss: z.literal(instance.origins.projectOidc),
            aud: z.literal(`${instance.origins.projectOidc}/v1/project/${scope.serviceId}`),
            sub: z.literal(buildProjectOidcSubject(scope)),
            org_id: z.literal(scope.orgId),
            project_id: z.literal(scope.projectId),
            principal_id: z.literal(scope.principalId),
            principal_kind: z.literal(scope.principalKind),
            grant_id: id,
            iat: z.number().int(),
            exp: z.number().int()
          })
          .parse(claims)
        if (
          expected.exp * 1000 !== identity.expires_at ||
          expected.exp <= expected.iat ||
          expected.exp - expected.iat > 300 ||
          expected.iat * 1000 > Date.now() + 30000 ||
          identity.expires_at <= Date.now()
        ) {
          throw new Error('project_identity_expired')
        }
        const target = `${services[scope.serviceId]}/report`
        const answer = await mainSessionFetch(target, {
          method: 'GET',
          redirect: 'error',
          signal,
          headers: { authorization: `Bearer ${identity.id_token}` }
        })
        const value = report.parse(await readResult(answer, target, false))
        check(session.accessToken)
        if (value.projectId !== scope.projectId || identity.expires_at <= Date.now()) {
          throw new Error('project_report_mismatch')
        }
        return value
      }
    )
    if (result.status !== 'ok') {
      throw new Error('project_auth_unavailable')
    }
    return result.value
  } catch {
    throw new Error('project_report_unavailable')
  } finally {
    deadline.cancel()
    controller.abort()
  }
}
