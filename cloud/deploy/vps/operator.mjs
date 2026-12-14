import { request } from 'node:https'
import { readFileSync } from 'node:fs'
const command = process.argv[2]
if (!['status', 'drain', 'auth-status'].includes(command))
  throw new Error('expected status, auth-status or drain')
const read = (name) => readFileSync('/run/operator/' + name)
const req = request(
  command === 'auth-status' ? 'https://api:8443/auth-status' : `https://relay:8443/${command}`,
  {
    method: command === 'drain' ? 'POST' : 'GET',
    ca: read('ca.pem'),
    cert: read('operator.pem'),
    key: read('operator.key'),
    signal: AbortSignal.timeout(12000)
  },
  (res) => {
    if (res.statusCode !== 200) {
      res.resume()
      process.exitCode = 1
      return
    }
    res.pipe(process.stdout)
  }
)
req.on('error', () => {
  console.error('operator request failed')
  process.exitCode = 1
})
req.end()
