import { useEffect, useState } from 'react'
import { api, Button, Input, Panel, Confirm, CopyValue, date, fields, type Run } from './ui'
const audiences = { private: '仅自己', team: '当前团队', public: '任何持链接的人' }
type Link = {
  link: string
  url: string
  pin: string | null
  audience: keyof typeof audiences
  expires: number
  updated: number
  canonical: boolean
}
type Package = {
  packageId: string
  name: string
  kind: 'skill' | 'bot'
  team: string | null
  profile: string
  current: string
  versions: { id: string; created: number; hash: string }[]
  links: Link[]
}
type Change = (body: object) => void
function Editor({ pkg, link, change }: { pkg: Package; link?: Link; change: Change }) {
  const [request] = useState(() => crypto.randomUUID())
  const [audience, set] = useState(link?.audience ?? 'private')
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault()
        const v = fields(e.currentTarget)
        const action = link
          ? { action: 'change', link: link.link, expected: link.updated }
          : { action: 'create', packageId: pkg.packageId, request }
        change({ ...action, audience, days: Number(v.days), pin: v.pin || null })
      }}
    >
      <div className="grid gap-3 sm:grid-cols-2">
        <label>
          可访问范围
          <select value={audience} onChange={(e) => set(e.target.value as Link['audience'])}>
            <option value="private">仅自己</option>
            {pkg.team && <option value="team">团队 · {pkg.team}</option>}
            <option value="public">任何持链接的人</option>
          </select>
        </label>
        <label>
          从现在起有效天数
          <Input
            type="number"
            name="days"
            required
            min={1}
            max={365}
            defaultValue={
              link ? Math.max(1, Math.ceil((link.expires - Date.now()) / 86400000)) : 30
            }
          />
        </label>
      </div>
      <label>
        安装版本
        <select name="pin" defaultValue={link ? (link.pin ?? '') : pkg.current}>
          {pkg.kind === 'skill' && <option value="">跟随最新版（后续更新自动可见）</option>}
          {pkg.versions.map((v) => (
            <option value={v.id} key={v.id}>
              {date(v.created)} · {v.hash.slice(0, 12)}
              {v.id === pkg.current ? ' · 最新' : ''}
            </option>
          ))}
        </select>
      </label>
      {audience === 'public' && (
        <label>
          <input type="checkbox" required />
          确认允许匿名下载，已检查发布内容和版本
        </label>
      )}
      <Button className="justify-self-start" variant="outline">
        {link ? '保存权限和有效期' : '创建独立链接'}
      </Button>
    </form>
  )
}
export function Shares({ run }: { run: Run }) {
  const [data, set] = useState<{ packages: Package[] }>()
  const reload = async () => set(await api<{ packages: Package[] }>('sharing'))
  useEffect(() => run(reload), [run])
  const change: Change = (body) =>
    run(async () => {
      await api('sharing', body)
      await reload()
    })
  return (
    <>
      <Panel title="我的分享">
        <p>
          桌面端新建链接默认仅自己可用。修改权限会使未使用的下载凭证失效，已下载的副本无法收回。不同受众请创建独立链接。
        </p>
        {data?.packages.length === 0 && <p>还没有发布过 Skill 或 Bot。</p>}
      </Panel>
      {data?.packages.map((pkg) => (
        <Panel key={pkg.packageId} title={`${pkg.kind === 'bot' ? 'Bot' : 'Skill'} · ${pkg.name}`}>
          <p>
            {pkg.team ?? '个人'} · Profile {pkg.profile.slice(-8)} · {pkg.versions.length} 个版本
          </p>
          <div className="rows">
            {pkg.links.map((link) => (
              <div className="space-y-3" key={link.link + link.updated}>
                <div className="line">
                  <div>
                    {audiences[link.audience]}
                    {link.canonical ? ' · 主链接' : ''}
                    <p>到期 {date(link.expires)}</p>
                  </div>
                  <Confirm
                    onConfirm={() =>
                      change({ action: 'revoke', link: link.link, expected: link.updated })
                    }
                  >
                    撤销链接
                  </Confirm>
                </div>
                <CopyValue value={link.url} />
                <details>
                  <summary>调整权限、版本与有效期</summary>
                  <Editor pkg={pkg} link={link} change={change} />
                </details>
              </div>
            ))}
          </div>
          <details key={pkg.links.length}>
            <summary>创建独立链接</summary>
            <Editor pkg={pkg} change={change} />
          </details>
        </Panel>
      ))}
    </>
  )
}
