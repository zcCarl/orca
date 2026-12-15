import { useState, useEffect, type ReactNode } from 'react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Cloud, Copy, Check } from 'lucide-react'
export { Button, Input }
export type Role = 'member' | 'admin' | 'owner'
export const roles: Record<Role, string> = { member: '成员', admin: '管理员', owner: '所有者' }
export type Team = {
  name: string
  orgId: string
  role: Role
  relay: boolean
  report: boolean
  plugins: { curated: boolean; community: boolean; memberSources: boolean }
}
export type User = {
  email: string
  uid: string
  admin: boolean
  sso?: { domain: string; linked: boolean }
  instance: string
  verified: boolean
  teams: Team[]
  sessions: { sid: string; label: string; last_seen: string; hid: string | null }[]
}
export type Invitation = {
  kind: 'bootstrap' | 'join' | 'reset'
  email: string
  team?: string
  secret?: string
  exists: boolean
}
export type Run = (work: () => Promise<void>) => void
const messages: Record<string, string> = {
  share_moved: '分享已变更，请刷新后再试。',
  share_not_found: '分享已撤销或已过期。',
  invalid_login: '邮箱或密码不正确。',
  invalid_mfa: '请输入有效且未使用过的动态验证码。',
  sign_in_required: '请先登录。',
  recent_sign_in_required: '请重新登录以确认身份。',
  last_owner: '请先指定另一位团队所有者。',
  already_member: '该账号已经是团队成员。',
  wrong_invitee: '请使用邀请指定的邮箱登录。',
  request_expired: '授权请求已结束，请从设备重新发起。',
  invitation_invalid: '链接已过期或已被使用，请重新申请。',
  rate_limited: '请求过于频繁，请稍后再试。',
  admin_required: '需要管理员权限。',
  invalid_request: '请检查输入的内容。',
  sso_failed: '单点登录失败，请检查账号与组织的身份提供方。'
}
export class Failure extends Error {
  constructor(readonly code: string) {
    super(messages[code] ?? '操作未完成，请稍后再试。')
  }
}
export async function api<T = unknown>(path: string, body?: object): Promise<T> {
  const response = await fetch(`/v1/web/${path}`, {
    method: body ? 'POST' : 'GET',
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(15000)
  })
  const data = await response.json()
  if (!response.ok) throw new Failure(data.error)
  return data
}
export const date = (value: string | number) =>
  new Date(Number(value)).toLocaleString('zh-CN', { hour12: false })
export function Brand() {
  return (
    <div className="flex items-center gap-2">
      <span className="rounded-lg bg-primary p-1.5 text-primary-foreground">
        <Cloud size={18} />
      </span>
      <strong>Orca</strong>
      <span className="text-muted-foreground">私有云</span>
    </div>
  )
}
export function CopyValue({ value }: { value: string }) {
  const [copied, set] = useState(false)
  return (
    <div className="space-y-2">
      <code className="block select-all">{value}</code>
      <Button
        type="button"
        size="sm"
        variant="outline"
        onClick={() =>
          void navigator.clipboard?.writeText(value).then(
            () => set(true),
            () => set(false)
          )
        }
      >
        {copied ? (
          <>
            <Check />
            已复制
          </>
        ) : (
          <>
            <Copy />
            复制
          </>
        )}
      </Button>
    </div>
  )
}
export function Confirm({ children, onConfirm }: { children: ReactNode; onConfirm: () => void }) {
  const [ready, set] = useState(false)
  useEffect(() => {
    if (ready) {
      const timer = setTimeout(() => set(false), 6000)
      return () => clearTimeout(timer)
    }
  }, [ready])
  return (
    <Button
      type="button"
      size="sm"
      variant={ready ? 'destructive' : 'outline'}
      onClick={() => {
        if (ready) onConfirm()
        set(!ready)
      }}
    >
      {ready ? '确认' : ''}
      {children}
    </Button>
  )
}
export function Panel({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section>
      <header>
        <h2>{title}</h2>
      </header>
      {children}
    </section>
  )
}
export function fields(form: HTMLFormElement) {
  return Object.fromEntries(new FormData(form).entries()) as Record<string, string>
}
