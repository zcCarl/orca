import assert from 'node:assert/strict'
import { id } from '../../apps/private-api/dist/core.js'
import { flushConnector } from '../../apps/private-api/dist/connector/replies.js'

export async function verifyLinearPosts({ service, call, root, token, rotated }) {
  const original = service.connectRequest
  const calls = []
  const issueId = id()
  const comment = { v: 1, postId: id(), issue: 'DEV-123', text: 'Synthetic comment' }
  const post = (change = {}, expected = 204) =>
    call(root + '/linear/comments', 'POST', { ...comment, ...change }, token, expected)
  service.connectRequest = async (url, init) => {
    if (url.href !== 'https://api.linear.app/graphql') return original(url, init)
    assert(init.headers.get('authorization') === 'Bearer ' + rotated)
    const { query, variables } = JSON.parse(init.body)
    calls.push(variables)
    if (query.includes('query Issue')) return Response.json({ data: { issue: { id: issueId } } })
    assert(query.includes('commentCreate'))
    return Response.json({ data: { commentCreate: { success: true, comment: { id: id() } } } })
  }
  try {
    await Promise.all([post(), post()])
    await post({ issue: 'DEV-124' }, 409)
    await post({ text: 'different' }, 409)
    await Promise.all([flushConnector(service), flushConnector(service)])
    await post()
    await flushConnector(service)
    assert.deepEqual(calls, [{ id: 'DEV-123' }, { issue: issueId, body: 'Synthetic comment' }])
    console.log(
      'OK: Linear concurrent comments / issue resolution / changed issue and text rejected / no duplicate write'
    )
  } finally {
    service.connectRequest = original
  }
}
