import assert from 'node:assert/strict'
import { id, locked } from '../../apps/private-api/dist/core.js'
import { preserveLegacyPosts } from '../../apps/private-api/dist/connector/platform-store.js'
import { opKey } from '../../apps/private-api/dist/connector/queue.js'
import { flushConnector } from '../../apps/private-api/dist/connector/replies.js'

export async function verifySlackPosts({
  service,
  call,
  root,
  token,
  hello,
  say,
  team,
  secondTeam,
  primary,
  secondary,
  reinstallPrimary,
  uninstall
}) {
  const post = (body, expected = 204) => call(root + '/posts', 'POST', body, token, expected)
  const message = (text, teamId) => ({ v: 1, postId: id(), channelId: 'C1', text, teamId })
  const first = message('first', team),
    second = message('second', secondTeam)
  const fallback = message('default', undefined)
  const sent = []
  const original = service.connectRequest
  const workspaces = hello.bots[0].sharedAppWorkspaces
  service.connectRequest = async (url, init) => {
    if (url.href !== 'https://slack.com/api/chat.postMessage') return original(url, init)
    const header = init.headers.get('authorization')
    const workspace =
      header === 'Bearer ' + primary ? team : header === 'Bearer ' + secondary ? secondTeam : null
    assert(workspace)
    const { channel, text } = JSON.parse(init.body)
    sent.push([workspace, channel, text])
    return Response.json({ ok: true, ts: '177.' + sent.length })
  }
  const flush = () => Promise.all([flushConnector(service), flushConnector(service)])
  try {
    hello.bots[0].sharedAppWorkspaces = [
      ...workspaces,
      { source: 'slack', workspaceId: secondTeam, members: [] }
    ]
    await say()
    await Promise.all([post(first), post(second), post(first), post(second)])
    await post({ ...first, teamId: secondTeam }, 409)
    await post({ ...first, channelId: 'C2' }, 409)
    await post({ ...first, text: 'changed' }, 409)
    await post({ ...first, turnFor: 'someone_else' }, 409)
    await flush()
    assert.deepEqual(
      sent.sort(),
      [
        [team, 'C1', 'first'],
        [secondTeam, 'C1', 'second']
      ].sort()
    )
    await post(first)
    await post({ ...first, turnFor: 'owner' })
    await post(second)
    await post(fallback)
    await flush()
    assert.equal(sent.length, 3)
    assert.deepEqual(sent[2], [team, 'C1', 'default'])
    const legacy = message('before upgrade', team)
    await post(legacy)
    await flush()
    assert.deepEqual(sent.pop(), [team, 'C1', 'before upgrade'])
    await locked(service.db, async (tx) => {
      const [install] = await tx.query(
        'SELECT host,iid FROM cn_installs WHERE source=? AND workspace=?',
        ['slack', team]
      )
      const operation = opKey(install.host, install.iid, 'post:' + legacy.postId)
      const removed = await tx.query(
        'DELETE FROM cn_bot_posts WHERE operation=? RETURNING post_key',
        [operation]
      )
      assert.equal(removed.length, 1)
      await preserveLegacyPosts(tx)
      await preserveLegacyPosts(tx)
      assert.equal(
        (await tx.query('SELECT 1 FROM cn_legacy_posts WHERE operation=?', [operation])).length,
        1
      )
    })
    await post(legacy, 409)
    const oldDefault = message('queued before uninstall', undefined)
    await post(oldDefault)
    await uninstall(team, 200)
    await post({ ...legacy, teamId: undefined }, 409)
    await post(fallback, 409)
    await post(oldDefault, 409)
    const newDefault = message('new default', undefined)
    await post(newDefault)
    await flush()
    assert.deepEqual(sent.slice(3), [[secondTeam, 'C1', 'new default']])
    await reinstallPrimary()
    await post(legacy, 409)
    await post(first, 409)
    await post({ ...oldDefault, teamId: team }, 409)
    await post(newDefault)
    const pending = message('cancel', secondTeam)
    await post(pending)
    await uninstall(secondTeam, 200)
    await post({ ...pending, teamId: undefined }, 409)
    await post({ ...second, teamId: undefined }, 409)
    await post(newDefault, 409)
    await post(fallback, 409)
    await post(message('survivor', team))
    await flush()
    assert.deepEqual(sent.slice(4), [[team, 'C1', 'survivor']])
    console.log(
      'OK: Slack simultaneous posts / isolated grants / conflicting retries refused / default workspace switch / pending cancellation / reinstall'
    )
  } finally {
    service.connectRequest = original
    hello.bots[0].sharedAppWorkspaces = workspaces
    await say()
  }
}
