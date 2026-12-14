import { Shares } from './shares'
import { ProjectGrants } from './projects'
import { Deliveries } from './deliveries'
import { Support } from './support'
import { useState, useEffect } from 'react'
import { LogOut, Monitor, Users, ShieldCheck, Plus, Inbox, Share2 } from 'lucide-react'
import {
  api,
  Brand,
  Button,
  Input,
  Panel,
  Confirm,
  CopyValue,
  date,
  fields,
  roles,
  type Role,
  type Team,
  type User,
  type Run
} from './ui'

type Props = { me: User; run: Run; reload: () => Promise<void> }
type Roster = {
  members: { email: string; userId: string; role: Role }[]
  pendingInvites: { email: string; role: Role; createdAt: number }[]
  reports: { email: string; last_seen: string; report: string }[]
}
function RoleOptions() {
  return Object.entries(roles).map(([v, name]) => (
    <option key={v} value={v}>
      {name}
    </option>
  ))
}
function Organization({ team, me, run, reload }: Props & { team: Team }) {
  const [roster, set] = useState<Roster>(),
    [link, setLink] = useState('')
  const path = `orgs/${encodeURIComponent(team.orgId)}/`,
    owner = me.verified && team.role === 'owner',
    manage = me.verified && team.role !== 'member'
  useEffect(() => {
    let live = true
    run(async () => {
      const data = await api<Roster>(path + 'members')
      if (live) set(data)
    })
    return () => {
      live = false
    }
  }, [run, path, me])
  function change(action: string, values: object) {
    run(async () => {
      const data = await api<{ url?: string }>(path + action, values)
      setLink(data.url ?? '')
      await reload()
    })
  }
  return (
    <>
      <Panel title={`${team.name} · ${roles[team.role]}`}>
        {manage && (
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const f = e.currentTarget
              change('invites', { role: 'member', ...fields(f) })
              f.reset()
            }}
          >
            <label>
              邀请成员
              <Input type="email" name="email" placeholder="name@example.com" required />
            </label>
            <div className="line">
              {owner && (
                <select name="role" aria-label="受邀角色">
                  <RoleOptions />
                </select>
              )}
              <Button>
                <Plus />
                生成邀请
              </Button>
            </div>
            {link && (
              <>
                <p>邀请已加入邮件队列。也可以私下发送此链接，3 天内有效。</p>
                <CopyValue value={link} />
              </>
            )}
          </form>
        )}
        <div className="rows">
          {roster?.members.map((m) => (
            <div className="line" key={m.userId}>
              <div>
                {m.email}
                {m.userId === me.uid && '（我）'}
                <p>{roles[m.role]}</p>
              </div>
              {owner && (
                <form
                  className="flex! items-center gap-2!"
                  onSubmit={(e) => {
                    e.preventDefault()
                    change('members/role', { userId: m.userId, ...fields(e.currentTarget) })
                  }}
                >
                  <select
                    name="role"
                    aria-label={'更改 ' + m.email + ' 的角色'}
                    defaultValue={m.role}
                  >
                    <RoleOptions />
                  </select>
                  <Button size="sm" variant="outline">
                    保存
                  </Button>
                </form>
              )}
              {me.verified && (m.userId === me.uid || owner || (manage && m.role === 'member')) && (
                <Confirm onConfirm={() => change('members/remove', { userId: m.userId })}>
                  {m.userId === me.uid ? '退出' : '移除'}
                </Confirm>
              )}
            </div>
          ))}
        </div>
      </Panel>
      {!!roster?.pendingInvites.length && (
        <Panel title="待接受的邀请">
          <div className="rows">
            {roster.pendingInvites.map((i) => (
              <div className="line" key={i.email}>
                <div>
                  {i.email} · {roles[i.role]}
                  <p>{date(i.createdAt)}</p>
                </div>
                {me.verified && (owner || i.role === 'member') && (
                  <Confirm onConfirm={() => change('invites/revoke', { email: i.email })}>
                    撤销
                  </Confirm>
                )}
              </div>
            ))}
          </div>
        </Panel>
      )}
      {owner && (
        <Panel title="团队策略">
          <form
            onSubmit={(e) => {
              e.preventDefault()
              const v = fields(e.currentTarget)
              change('policy', {
                relay: !!v.relay,
                report: !!v.report,
                plugins: {
                  curated: !!v.curated,
                  community: !!v.community,
                  memberSources: !!v.memberSources
                }
              })
            }}
          >
            <label>
              <input type="checkbox" name="relay" defaultChecked={team.relay} />
              允许通过 Relay 远程连接
            </label>
            <p>关闭时将断开团队成员正在使用的中继连接；本地和直连不受影响。</p>
            <label>
              <input type="checkbox" name="curated" defaultChecked={team.plugins.curated} />
              允许实例精选插件目录
            </label>
            <label>
              <input type="checkbox" name="community" defaultChecked={team.plugins.community} />
              允许实例社区插件目录
            </label>
            <label>
              <input
                type="checkbox"
                name="memberSources"
                defaultChecked={team.plugins.memberSources}
              />
              允许成员添加实例内的其他插件目录
            </label>
            <p>同时加入多个团队时，所有团队都允许的来源才可用。</p>
            <label>
              <input type="checkbox" name="report" defaultChecked={team.report} />
              收集设备名称、系统、版本和更新状态
            </label>
            <Button className="justify-self-start" variant="outline">
              保存策略
            </Button>
          </form>
        </Panel>
      )}
      {owner && <ProjectGrants orgId={team.orgId} run={run} />}
      {team.report && manage && (
        <Panel title="设备报告">
          <div className="rows">
            {roster?.reports.map((r, i) => (
              <div key={i} className="break-all">
                {r.email} · {date(r.last_seen)}
                <p>{r.report}</p>
              </div>
            ))}
            {!roster?.reports.length && <p>尚无设备报告。</p>}
          </div>
        </Panel>
      )}
    </>
  )
}
type PushHosts = {
  enabled: boolean
  hosts?: { host: string; state: string; updated: string; devices: string }[]
}
function PushPanel({ run }: Pick<Props, 'run'>) {
  const [data, set] = useState<PushHosts>()
  useEffect(() => run(async () => set(await api<PushHosts>('admin/push'))), [run])
  if (!data?.enabled) return null
  return (
    <Panel title="推送主机">
      <div className="rows">
        <p>请与本人的设备核对主机标识，撤销将同时清除注册设备与待发通知。</p>
        {data.hosts?.map((h) => (
          <div className="line" key={h.host}>
            <div>
              {h.host}
              <p>
                {h.state === 'approved' ? '已批准' : h.state === 'pending' ? '待批准' : '已撤销'} ·{' '}
                {h.devices} 台设备 · {date(h.updated)}
              </p>
            </div>
            <Confirm
              onConfirm={() =>
                run(async () => {
                  await api('admin/push', { host: h.host, allow: h.state !== 'approved' })
                  set(await api('admin/push'))
                })
              }
            >
              {h.state === 'approved' ? '撤销推送' : '批准推送'}
            </Confirm>
          </div>
        ))}
      </div>
    </Panel>
  )
}
type Audit = {
  users: {
    uid: string
    email: string
    disabled: number
    devices: string
    admin: number
    lark: number
  }[]
  events: { action: string; actor: string; subject: string; at_ms: string }[]
  pendingMail: number
}
function Admin({ run }: Props) {
  const [data, set] = useState<Audit>()
  useEffect(() => run(async () => set(await api<Audit>('admin'))), [run])
  if (!data) return <p>正在读取实例状态…</p>
  const labels = new Map(data.users.map((u) => [u.uid, u.email]))
  return (
    <>
      <Panel title={`账号 · ${data.users.length}　待发邮件 · ${data.pendingMail}`}>
        <div className="rows">
          <p>飞书权限按账号生效，客户端下次刷新权限时读取。停用账号会清除授权。</p>
          {data.users.map((u) => (
            <div className="line" key={u.uid}>
              <div>
                {u.email}
                <p>
                  {u.admin ? '实例管理员' : u.disabled ? '已停用' : '已启用'} · {u.devices} 个会话
                </p>
              </div>
              {!u.disabled && (
                <Confirm
                  key={u.lark}
                  onConfirm={() =>
                    run(async () => {
                      await api('admin/lark', { uid: u.uid, allow: !u.lark })
                      set(await api('admin'))
                    })
                  }
                >
                  {u.lark ? '撤销飞书权限' : '允许飞书'}
                </Confirm>
              )}
              {!u.admin && (
                <Confirm
                  onConfirm={() =>
                    run(async () => {
                      await api('admin/account', { uid: u.uid, disabled: !u.disabled })
                      set(await api('admin'))
                    })
                  }
                >
                  {u.disabled ? '启用' : '停用'}
                </Confirm>
              )}
            </div>
          ))}
        </div>
      </Panel>
      <PushPanel run={run} />
      <Deliveries run={run} />
      <Panel title="最近 100 条审计记录">
        <div className="rows">
          {data.events.map((a, i) => (
            <div key={i} className="break-all">
              <strong>{a.action}</strong> · <time>{date(a.at_ms)}</time>
              <p>
                {labels.get(a.actor) ?? a.actor} → {labels.get(a.subject) ?? a.subject}
              </p>
            </div>
          ))}
        </div>
      </Panel>
    </>
  )
}
function Devices({ me, run, reload }: Props) {
  return (
    <Panel title="设备与授权">
      <div className="rows">
        {me.sessions.length === 0 && <p>还没有已授权的桌面端或远程主机。</p>}
        {me.sessions.map((s) => (
          <div className="line" key={s.sid + s.hid}>
            <div>
              {s.label}
              <p>
                最近活动 {date(s.last_seen)}
                {s.hid && ` · Relay ${s.hid}`}
              </p>
            </div>
            {me.verified && (
              <Confirm
                onConfirm={() =>
                  run(async () => {
                    await api('revoke', { sid: s.sid })
                    await reload()
                  })
                }
              >
                吊销
              </Confirm>
            )}
          </div>
        ))}
      </div>
      {me.verified && me.sso && (
        <div className="line">
          <span>{me.sso.domain} 单点登录</span>
          {me.sso.linked ? (
            <Confirm
              onConfirm={() =>
                run(async () => {
                  await api('sso/unlink', {})
                  await reload()
                })
              }
            >
              解除绑定
            </Confirm>
          ) : (
            <Button asChild variant="outline">
              <a href={'/v1/web/sso/start?link=yes&domain=' + me.sso.domain}>绑定组织账号</a>
            </Button>
          )}
        </div>
      )}
      {me.verified && (
        <div className="line">
          <p>包括当前浏览器、其他设备和中继连接。</p>
          <Confirm
            onConfirm={() =>
              run(async () => {
                await api('revoke', { all: true })
                location.replace('/console')
              })
            }
          >
            退出所有设备
          </Confirm>
        </div>
      )}
    </Panel>
  )
}
export function Dashboard(props: Props) {
  const { me, run, reload } = props
  const [tab, set] = useState('devices')
  const team = me.teams.find((t) => t.orgId === tab)
  const nav = (key: string, label: string, Icon: typeof Users) => (
    <Button
      key={key}
      variant={tab === key ? 'secondary' : 'ghost'}
      className="justify-start"
      onClick={() => set(key)}
    >
      <Icon />
      <span className="truncate">{label}</span>
    </Button>
  )
  return (
    <>
      <header className="border-b bg-background">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-3 px-4 py-3">
          <Brand />
          <span className="ml-auto truncate">{me.email}</span>
          <Button
            variant="ghost"
            size="sm"
            onClick={() =>
              run(async () => {
                await api('logout', {})
                location.replace('/console')
              })
            }
          >
            <LogOut />
            退出
          </Button>
        </div>
      </header>
      <main className="mx-auto grid max-w-5xl gap-6 px-4 py-6 md:grid-cols-[13rem_minmax(0,1fr)]">
        <nav className="flex flex-wrap gap-1 md:flex-col">
          <p className="w-full break-all px-3 pb-2 text-xs">{location.host}</p>
          {nav('devices', '设备与授权', Monitor)}
          {me.verified && nav('shares', '我的分享', Share2)}
          {me.admin && me.verified && (
            <>
              {nav('admin', '实例管理', ShieldCheck)}
              {nav('support', '反馈与诊断', Inbox)}
            </>
          )}
          <p className="w-full px-3 pt-3 text-xs">我的团队</p>
          {me.teams.map((t) => nav(t.orgId, t.name, Users))}
          {me.admin && me.verified && nav('new', '新建团队', Plus)}
        </nav>
        <div className="min-w-0 space-y-4">
          {!me.verified && (
            <Panel title="只读会话">
              <div className="line">
                <p>如需管理设备、团队或实例，请重新验证身份。</p>
                <Button asChild variant="outline">
                  <a href="/console?verify=1">重新验证</a>
                </Button>
              </div>
            </Panel>
          )}
          <div className="space-y-4">
            {tab === 'shares' && me.verified ? (
              <Shares run={run} />
            ) : tab === 'support' && me.admin && me.verified ? (
              <Support run={run} />
            ) : team ? (
              <Organization {...props} team={team} key={team.orgId} />
            ) : tab === 'new' && me.admin ? (
              <Panel title="新建团队">
                <form
                  onSubmit={(e) => {
                    e.preventDefault()
                    const v = fields(e.currentTarget)
                    run(async () => {
                      const { orgId } = await api<{ orgId: string }>('teams', v)
                      await reload()
                      set(orgId)
                    })
                  }}
                >
                  <label>
                    团队名称
                    <Input name="name" required maxLength={128} />
                  </label>
                  <Button className="justify-self-start">创建团队</Button>
                </form>
              </Panel>
            ) : tab === 'admin' && me.admin ? (
              <Admin {...props} />
            ) : (
              <Devices {...props} />
            )}
          </div>
        </div>
      </main>
    </>
  )
}
