import { createHmac } from 'node:crypto'
import {
  redactWebhookKeys,
  webhookBodyFits,
  WebhookEnvelopeSchema,
  type WebhookAdapterId,
  type WebhookEnvelopeBody
} from '@orca-cloud/connector-contract'
import { equal, minute, requireThat } from '../core.js'

export function authentic(adapter: WebhookAdapterId, secret: string, raw: Buffer, h: Headers) {
  const header = (name: string) => h.get(name) ?? ''
  const match = (value: string, expected: string) =>
    value.split(',').some((v) => equal(v.trim(), expected))
  const mac = (prefix = '') => createHmac('sha256', secret).update(prefix).update(raw).digest('hex')
  const fresh = (value: string) =>
    /^\d+$/.test(value) && Math.abs(Date.now() - Number(value) * 1000) <= 5 * minute
  switch (adapter) {
    case 'github':
      return equal(header('x-hub-signature-256'), 'sha256=' + mac())
    case 'sentry':
      return equal(header('sentry-hook-signature'), mac())
    case 'linear': {
      if (!equal(header('linear-signature'), mac())) return false
      const time = JSON.parse(raw.toString())?.webhookTimestamp
      return typeof time === 'number' && Math.abs(Date.now() - time) <= minute
    }
    case 'pagerduty':
      return match(header('x-pagerduty-signature'), 'v1=' + mac())
    case 'stripe': {
      const sig = header('stripe-signature'),
        time =
          sig
            .split(',')
            .map((v) => v.trim())
            .find((v) => v.startsWith('t='))
            ?.slice(2) ?? ''
      return fresh(time) && match(sig, 'v1=' + mac(time + '.'))
    }
    case 'standard': {
      const time = header('webhook-timestamp'),
        event = header('webhook-id')
      if (!event || !fresh(time)) return false
      const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64')
      if (!key.length) return false
      const sig = createHmac('sha256', key).update(`${event}.${time}.`).update(raw).digest('base64')
      return header('webhook-signature')
        .split(/\s+/)
        .some((v) => equal(v, 'v1,' + sig))
    }
  }
}
const privateHeader =
  /auth|bearer|password|token|credential|secret|key|signature|cookie|^host$|proxy|forwarded|real-ip|private-source|^cf-|^via$|^x-original-|^x-rewrite-/i
export function envelope(raw: Buffer, h: Headers) {
  const headers: Record<string, string> = Object.create(null)
  for (const [name, value] of h)
    if (!privateHeader.test(name)) headers[name] = redactWebhookKeys(value).slice(0, 1024)
  const type = headers['content-type']?.split(';')[0]?.trim().toLowerCase() ?? ''
  const value = redactWebhookKeys(raw.toString('utf8'))
  let body: WebhookEnvelopeBody
  if (type === 'application/json' || type.endsWith('+json')) {
    const data = JSON.parse(value)
    requireThat(webhookBodyFits(data), 400, 'body_too_deep')
    body = { kind: 'json', value: JSON.parse(redactWebhookKeys(JSON.stringify(data))) }
  } else if (type === 'application/x-www-form-urlencoded') {
    const form: Record<string, string | string[]> = Object.create(null)
    for (const [key, v] of new URLSearchParams(value)) {
      const name = redactWebhookKeys(key),
        clean = redactWebhookKeys(v),
        prior = form[name]
      if (Array.isArray(prior)) prior.push(clean)
      else form[name] = prior === undefined ? clean : [prior, clean]
    }
    body = { kind: 'form', value: form }
  } else body = { kind: 'text', value }
  return WebhookEnvelopeSchema.parse({
    receivedAt: Date.now(),
    headers,
    contentType: headers['content-type'] ?? null,
    body,
    truncated: false
  })
}
