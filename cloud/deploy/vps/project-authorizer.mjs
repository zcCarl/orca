async function readDecision(response) {
  const chunks = []
  let size = 0
  for await (const chunk of response.body) {
    size += chunk.byteLength
    if (size > 4096) throw new Error('project_decision_too_large')
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks)))
}

// Construct once from operator policy, never from an incoming token or request body.
export function projectAuthorizer(policy, send = fetch) {
  const { issuer, orgId, projectId, principalKind, principalId, serviceId } = policy
  const url = new URL(issuer)
  if (
    url.protocol !== 'https:' ||
    url.origin !== issuer ||
    !['user-workspace', 'bot', 'snapshot-build'].includes(principalKind) ||
    ![orgId, projectId, principalId, serviceId].every(
      (s) => typeof s === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(s)
    )
  ) {
    throw new Error('invalid_project_policy')
  }
  const subject = `org:${orgId}:project:${projectId}:principal:${principalKind}:${principalId}`
  const endpoint = issuer + '/v1/project/verify'
  const body = JSON.stringify({ orgId, projectId, principalKind, principalId, serviceId })
  return async function authorize(authorization) {
    if (
      typeof authorization !== 'string' ||
      authorization.length > 4103 ||
      !/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/.test(authorization)
    )
      return false
    try {
      const response = await send(endpoint, {
        method: 'POST',
        body,
        headers: { authorization, 'content-type': 'application/json' },
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
        credentials: 'omit',
        cache: 'no-store'
      })
      if (
        response.status !== 200 ||
        response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !==
          'application/json' ||
        response.redirected ||
        (response.url && response.url !== endpoint)
      ) {
        await response.body?.cancel()
        return false
      }
      const result = await readDecision(response)
      return (
        result.active === true &&
        result.issuer === issuer &&
        result.subject === subject &&
        result.audience === issuer + '/v1/project/' + serviceId &&
        Number.isSafeInteger(result.expiresAt) &&
        result.expiresAt > Date.now() &&
        result.expiresAt <= Date.now() + 300_000
      )
    } catch {
      return false
    }
  }
}
