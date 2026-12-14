import assert from 'node:assert/strict'
import { get } from 'node:https'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function operatorChecks(root, authPort, relayPort) {
  const read = (site, role = 'operator', status = 200) =>
    new Promise((resolve, reject) => {
      const file = (name) => readFileSync(join(root, role, name))
      const api = site === 'api'
      const req = get(
        {
          host: '127.0.0.1',
          port: api ? authPort : relayPort(),
          servername: site,
          ca: file('ca.pem'),
          key: file(role + '.key'),
          cert: file(role + '.pem'),
          path: api ? '/auth-status' : '/status',
          agent: false,
          signal: AbortSignal.timeout(8000)
        },
        (res) => {
          const chunks = []
          res.on('error', reject)
          res.on('data', (chunk) => chunks.push(chunk))
          res.on('end', () => {
            try {
              assert.equal(res.statusCode, status)
              assert.equal(res.headers['cache-control'], 'no-store')
              const data = JSON.parse(Buffer.concat(chunks).toString())
              if (status === 403) assert.deepEqual(data, {})
              resolve(data)
            } catch (error) {
              reject(error)
            }
          })
        }
      )
      req.on('error', reject)
    })
  return {
    async checkAuthentication() {
      await read('api', 'relay', 403)
      const auth = await read('api')
      assert.deepEqual(Object.keys(auth).sort(), ['login', 'refresh'])
      for (const entry of Object.values(auth)) {
        assert.deepEqual(Object.keys(entry).sort(), ['failures', 'requests'])
        assert.ok(entry.requests > entry.failures && entry.failures > 0)
      }
      console.log(
        'OK: internal operator mTLS / login and refresh successes and refusals / Relay certificate excluded'
      )
    },
    async checkServing() {
      await read('relay', 'api', 403)
      const state = await read('relay')
      assert.equal(state.draining, false)
      assert.ok(state.controls >= 1 && state.splices >= 1)
      assert.ok(state.assignments.requests > state.assignments.failures)
      assert.ok(Number.isSafeInteger(state.recentReconnects))
      return state.assignments
    },
    async checkRejected(previous) {
      const { assignments } = await read('relay')
      assert.equal(assignments.requests, (previous?.requests ?? 0) + 1)
      assert.equal(assignments.failures, (previous?.failures ?? 0) + 1)
      if (previous) assert.equal(assignments.startedAt, previous.startedAt)
      else
        console.log(
          'OK: operator mTLS / live controls and splices / assignment success, refusal and restart counters / API certificate excluded'
        )
    }
  }
}
