import { useState, useEffect } from 'react'
import { api, Panel, Confirm, Input, Button, fields, date, type Run } from './ui'
const kinds = { 'user-workspace': '用户工作区', bot: 'Bot', 'snapshot-build': '快照构建' }
type Device = { email: string; label: string; sid: string; last_seen: number }
type Grant = Device & {
  gid: string
  project: string
  kind: keyof typeof kinds
  principal: string
  service: string | null
  expires: number
}
type Index = { issuer: string; enabled: boolean; devices: Device[]; grants: Grant[] }
export function ProjectGrants({ orgId, run }: { orgId: string; run: Run }) {
  const [data, set] = useState<Index>()
  const [target, setTarget] = useState('aws')
  const path = 'project-grants?orgId=' + encodeURIComponent(orgId)
  useEffect(() => run(async () => set(await api<Index>(path))), [path, run])
  if (!data?.enabled) return null
  function change(body: object, form?: HTMLFormElement) {
    run(async () => {
      await api('project-grants', { orgId, ...body })
      if (form) {
        form.reset()
        setTarget('aws')
      }
      set(await api<Index>(path))
    })
  }
  return (
    <Panel title="项目身份 · OIDC">
      <div className="space-y-2 break-all">
        <p>
          发行者：{data.issuer} · 组织：{orgId}
        </p>
        <p>
          同一团队、设备会话、项目和主体仅保留一个目标。再次批准会替换原授权。
          撤销后，自建服务在线校验立即拒绝旧令牌；已签发的 AWS 身份令牌可能继续有效，最长 5 分钟。
        </p>
      </div>
      {data.devices.length ? (
        <form
          onSubmit={(e) => {
            e.preventDefault()
            const f = e.currentTarget
            const values = fields(f)
            change({ ...values, days: Number(values.days) }, f)
          }}
        >
          <label className="min-w-0 grid-cols-1">
            已登录设备
            <select className="min-w-0 w-full" name="sessionId" required defaultValue="">
              <option value="" disabled>
                选择会话
              </option>
              {data.devices.map((d) => (
                <option key={d.sid} value={d.sid}>
                  {d.email} · {d.label} · {date(d.last_seen)} · {d.sid.slice(-6)}
                </option>
              ))}
            </select>
          </label>
          <div className="grid gap-3 sm:grid-cols-2">
            <label>
              授权目标
              <select value={target} onChange={(e) => setTarget(e.currentTarget.value)}>
                <option value="aws">AWS STS</option>
                <option value="service">自建服务</option>
              </select>
            </label>
            {target === 'service' && (
              <label>
                服务 ID
                <Input name="serviceId" pattern="[A-Za-z0-9_\-]+" maxLength={128} required />
              </label>
            )}
            <label>
              项目 ID
              <Input name="projectId" pattern="[A-Za-z0-9_\-]+" maxLength={128} required />
            </label>
            <label>
              主体类型
              <select name="principalKind">
                {Object.entries(kinds).map(([key, label]) => (
                  <option value={key} key={key}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label>
              主体 ID
              <Input name="principalId" pattern="[A-Za-z0-9_\-]+" maxLength={128} required />
            </label>
            <label>
              授权天数
              <Input name="days" type="number" min={1} max={30} defaultValue={1} required />
            </label>
          </div>
          <label>
            <input type="checkbox" required />
            我已核对设备、主体和授权目标的信任策略
          </label>
          <Button className="justify-self-start" variant="outline">
            批准项目身份
          </Button>
        </form>
      ) : (
        <p>暂无登录到此团队的设备。</p>
      )}
      {!!data.grants.length && (
        <div className="rows">
          {data.grants.map((g) => (
            <div className="line" key={g.gid}>
              <div className="min-w-0 break-all">
                {g.project} · {kinds[g.kind]} · {g.principal}
                <p>{g.service ? `自建服务 · ${g.service}` : 'AWS STS'}</p>
                <p>
                  {g.email} · {g.label} · {g.sid.slice(-6)} · 到期 {date(g.expires)}
                </p>
              </div>
              <Confirm onConfirm={() => change({ revoke: g.gid })}>撤销授权</Confirm>
            </div>
          ))}
        </div>
      )}
    </Panel>
  )
}
