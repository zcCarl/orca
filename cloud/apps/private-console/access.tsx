import { useEffect, useState } from 'react'
import { ShieldCheck } from 'lucide-react'
import QRCode from 'qrcode'
import {
  api,
  Brand,
  Button,
  Input,
  CopyValue,
  fields,
  type User,
  type Run,
  type Invitation
} from './ui'

function Enroll({ secret, email }: { secret: string; email: string }) {
  const [image, set] = useState('')
  useEffect(() => {
    void QRCode.toDataURL(
      `otpauth://totp/Orca:${encodeURIComponent(email)}?secret=${secret}&issuer=Orca`,
      { width: 196, margin: 2 }
    ).then(set)
  }, [secret, email])
  return (
    <div>
      <p>用身份验证器扫描下方二维码，或手动输入密钥。不要将密钥发送给他人。</p>
      {image && <img className="mx-auto" src={image} alt="管理员动态口令配置" />}
      <code className="block select-all">{secret}</code>
    </div>
  )
}
export type LoginProps = {
  me: User | null
  run: Run
  reload: () => Promise<void>
  token: string
  invite?: Invitation
  sso: string[]
  request: string
}
export function Login({ me, run, reload, token, invite, sso, request }: LoginProps) {
  const [forgot, setForgot] = useState(false),
    [sent, setSent] = useState(false)
  const accept =
    invite?.kind === 'join' && invite.exists && me?.email === invite.email && me.verified
  const create = !!invite && (invite.kind !== 'join' || !invite.exists)
  const title = forgot
    ? '找回密码'
    : invite?.kind === 'bootstrap'
      ? '初始化实例管理员'
      : invite?.kind === 'reset'
        ? '设置新密码'
        : invite
          ? `加入 ${invite.team}`
          : me
            ? '重新验证身份'
            : '登录私有云'
  return (
    <article>
      <Brand />
      <section>
        <header>
          <h1>{title}</h1>
        </header>
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const { email, password, otp } = fields(e.currentTarget)
            run(async () => {
              if (forgot) {
                await api('reset', { email })
                setSent(true)
                return
              }
              if (create || accept) {
                await api('accept', { token, password, otp: otp || undefined })
                location.replace('/console')
                return
              }
              await api('login', { email, password, otp: otp || undefined })
              await reload()
            })
          }}
        >
          {invite?.kind === 'join' && (
            <p>
              {accept
                ? '确认加入此团队后，团队策略将应用于你的账号。'
                : create
                  ? '首次加入，请为此邮箱设置密码。'
                  : '请先以受邀账号登录，再确认加入。'}
            </p>
          )}
          <label>
            邮箱
            <Input
              name="email"
              type="email"
              required
              autoComplete="username"
              defaultValue={invite?.email ?? me?.email}
              readOnly={!!invite}
            />
          </label>
          {!accept && !forgot && (
            <>
              <label>
                {create ? '设置密码（至少 12 个字符）' : '密码'}
                <Input
                  name="password"
                  type="password"
                  minLength={12}
                  maxLength={256}
                  required
                  autoComplete={create ? 'new-password' : 'current-password'}
                />
              </label>
              {invite?.secret && <Enroll secret={invite.secret} email={invite.email} />}
              {(!create || invite?.kind !== 'join') && (
                <label>
                  动态验证码{!invite?.secret && '（若已开启）'}
                  <Input
                    name="otp"
                    autoComplete="one-time-code"
                    inputMode="numeric"
                    pattern="[0-9]{6}"
                    maxLength={6}
                    required={!!invite?.secret}
                  />
                </label>
              )}
            </>
          )}
          {sent && forgot && (
            <p role="status">若账号存在，重置链接将发往此邮箱。链接 30 分钟内有效。</p>
          )}
          <Button type="submit" disabled={forgot && sent}>
            {forgot ? '发送重置链接' : accept ? '确认加入' : create ? '设置并登录' : '登录'}
          </Button>
          {!create && !accept && (
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setSent(false)
                setForgot(!forgot)
              }}
            >
              {forgot ? '返回登录' : '忘记密码？'}
            </Button>
          )}
          {!invite &&
            !forgot &&
            sso.map((domain) => (
              <Button key={domain} variant="outline" asChild>
                <a
                  href={
                    '/v1/web/sso/start?domain=' +
                    domain +
                    (request ? '&request=' + encodeURIComponent(request) : '')
                  }
                >
                  {domain} 单点登录
                </a>
              </Button>
            ))}
          {me && !invite && !request && (
            <Button
              type="button"
              variant="outline"
              onClick={() =>
                run(async () => {
                  await api('logout', {})
                  location.replace('/console')
                })
              }
            >
              退出登录
            </Button>
          )}
        </form>
      </section>
      <p className="break-all text-center text-xs">{location.host}</p>
    </article>
  )
}
type RequestInfo = {
  label: string
  platform?: string
  remote: boolean
  userCode?: string
  previousEmail?: string
  linkedBotNames?: string[]
}
export function Approve({ rid, me, run }: { rid: string; me: User; run: Run }) {
  const [info, set] = useState<RequestInfo>(),
    [result, setResult] = useState(''),
    [code, setCode] = useState('')
  useEffect(
    () => run(async () => set(await api<RequestInfo>('request?id=' + encodeURIComponent(rid)))),
    [rid, run]
  )
  function submit(allow: boolean) {
    run(async () => {
      const answer = await api<{ redirect?: string }>('approve', { rid, allow })
      if (answer.redirect) {
        const target = new URL(answer.redirect)
        if (
          target.origin === location.origin &&
          target.pathname === '/v1/desktop/auth/server-sign-in/code'
        ) {
          if (allow) setCode(target.href)
        } else if (
          target.protocol === 'http:' &&
          target.hostname === '127.0.0.1' &&
          target.pathname === '/auth/callback'
        ) {
          location.replace(target.href)
          return
        } else throw new Error('invalid_redirect')
      }
      setResult(allow ? '已批准登录' : '已拒绝登录')
    })
  }
  return (
    <article>
      <Brand />
      <section>
        <header>
          <h1>{result || '确认设备登录'}</h1>
          <ShieldCheck />
        </header>
        {result ? (
          <div className="space-y-4">
            {code ? (
              <>
                <p>仅将下方一次性回调地址粘贴到刚才发起登录的终端。</p>
                <CopyValue value={code} />
              </>
            ) : (
              <p>可以关闭此页面，返回发起登录的设备。</p>
            )}
            <Button variant="outline" asChild>
              <a href="/console">前往控制台</a>
            </Button>
          </div>
        ) : (
          info && (
            <div className="space-y-4">
              <p>
                使用 <strong className="break-all text-foreground">{me.email}</strong> 登录
                {info.remote ? '远程主机' : '桌面端'}：
              </p>
              <h2 className="break-all">
                {info.label} {info.platform}
              </h2>
              {info.previousEmail && (
                <p>
                  将替换 {info.previousEmail} 的授权。关联 Bot：
                  {info.linkedBotNames?.join('、') || '无'}
                </p>
              )}
              {info.userCode && (
                <>
                  <code className="block text-center text-xl tracking-widest">{info.userCode}</code>
                  <p>检查设备上显示的短码是否完全一致。</p>
                </>
              )}
              <p>仅批准你本人刚发起的请求。登录后，该设备将能以你的身份访问私有云。</p>
              <div className="flex gap-3">
                <Button className="flex-1" variant="outline" onClick={() => submit(false)}>
                  拒绝
                </Button>
                <Button className="flex-1" onClick={() => submit(true)}>
                  确认登录
                </Button>
              </div>
              <Button
                variant="ghost"
                onClick={() =>
                  run(async () => {
                    await api('logout', {})
                    location.reload()
                  })
                }
              >
                换一个账号
              </Button>
            </div>
          )
        )}
      </section>
    </article>
  )
}
