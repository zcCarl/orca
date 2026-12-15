import { useEffect, useState } from 'react'
import { api, Panel, Button, Confirm, date, type Run } from './ui'

const kinds = {
  feedback: '用户反馈',
  diagnostics: '诊断报告',
  crash: '崩溃报告',
  connection_diagnostics: '手机连接诊断'
}
const states = { open: '待处理', processing: '处理中', resolved: '已解决' }
const metrics = {
  app_opened: '启动应用',
  workspace_created: '创建工作区',
  agent_started: '启动智能体',
  mobile_session_opened: '打开手机会话'
}
type Ticket = {
  cid: string
  kind: keyof typeof kinds
  state: keyof typeof states
  created: number
  expires: number
  bytes: number
}
type Content = {
  report?: {
    feedback: string
    appVersion: string
    platform: string
    osRelease: string
    arch: string
  }
  images?: { type: string; data: string }[]
  contact?: { githubLogin?: string; githubEmail?: string }
  bundle?: string
}
type Index = {
  cases: Ticket[]
  enabled: boolean
  more: boolean
  usage: { bucket: number; event: keyof typeof metrics; total: number }[]
}
function Detail({ content }: { content: Content }) {
  const { report, contact, images, bundle } = content
  return (
    <div className="space-y-3 break-words">
      {report && (
        <>
          <p>
            {report.appVersion} · {report.platform} · {report.osRelease} · {report.arch}
          </p>
          <div className="whitespace-pre-wrap">{report.feedback}</div>
        </>
      )}
      {contact && (contact.githubLogin || contact.githubEmail) && (
        <p>
          联系信息：{contact.githubLogin} {contact.githubEmail}
        </p>
      )}
      {images?.map((image, i) => (
        <img
          key={i}
          alt={'用户附件 ' + (i + 1)}
          loading="lazy"
          className="max-h-80 max-w-full rounded-md border object-contain"
          src={`data:${image.type};base64,${image.data}`}
        />
      ))}
      {bundle && (
        <details>
          <summary className="cursor-pointer">查看脱敏诊断记录</summary>
          <pre className="mt-2 max-h-80 overflow-auto rounded-md bg-muted p-3 text-xs">
            {bundle}
          </pre>
        </details>
      )}
    </div>
  )
}
export function Support({ run }: { run: Run }) {
  const [offset, page] = useState(0),
    [data, set] = useState<Index>(),
    [selected, show] = useState<{ cid: string; content: Content }>()
  const path = 'admin/support?offset=' + offset
  useEffect(
    () =>
      run(async () => {
        show(undefined)
        set(await api<Index>(path))
      }),
    [run, path]
  )
  function update(cid: string, action: keyof typeof states | 'view' | 'delete') {
    run(async () => {
      const result = await api<{ content: Content }>('admin/support', { cid, action })
      if (action === 'view') {
        show({ cid, content: result.content })
        return
      }
      if (action === 'delete') show(undefined)
      const next = await api<Index>(path)
      set(next)
      if (!next.cases.length && offset) page(offset - 25)
    })
  }
  if (!data) return <p>正在读取工单…</p>
  return (
    <>
      <Panel title="反馈与诊断">
        <p>反馈保留 30 天，诊断和崩溃报告保留 7 天。查看和处理操作会写入审计记录。</p>
        <div className="rows">
          {!data.cases.length && <p>暂无待查看的工单。</p>}
          {data.cases.map((t) => (
            <div key={t.cid} className="space-y-3">
              <div className="line">
                <div>
                  <strong>{kinds[t.kind]}</strong> · {states[t.state]}
                  <p>
                    {date(t.created)} · {Math.ceil(t.bytes / 1024)} KiB
                  </p>
                </div>
                {selected?.cid === t.cid ? (
                  <Button variant="outline" size="sm" onClick={() => show(undefined)}>
                    收起
                  </Button>
                ) : (
                  <Button variant="outline" size="sm" onClick={() => update(t.cid, 'view')}>
                    查看工单
                  </Button>
                )}
              </div>
              {selected?.cid === t.cid && (
                <>
                  <Detail content={selected.content} />
                  <p>自动删除时间：{date(t.expires)}</p>
                  <div className="flex flex-wrap gap-2">
                    {t.state !== 'processing' && (
                      <Button
                        size="sm"
                        variant="outline"
                        onClick={() => update(t.cid, 'processing')}
                      >
                        开始处理
                      </Button>
                    )}
                    {t.state === 'resolved' ? (
                      <Button size="sm" onClick={() => update(t.cid, 'open')}>
                        重新打开
                      </Button>
                    ) : (
                      <Button size="sm" onClick={() => update(t.cid, 'resolved')}>
                        标记已解决
                      </Button>
                    )}
                    <Confirm onConfirm={() => update(t.cid, 'delete')}>删除工单</Confirm>
                  </div>
                </>
              )}
            </div>
          ))}
        </div>
        {(offset > 0 || data.more) && (
          <div className="line">
            <Button variant="outline" disabled={!offset} onClick={() => page(offset - 25)}>
              上一页
            </Button>
            <Button variant="outline" disabled={!data.more} onClick={() => page(offset + 25)}>
              下一页
            </Button>
          </div>
        )}
      </Panel>
      <Panel title="使用统计">
        <p>
          {data.enabled
            ? '只统计主动开启共享的设备。按 UTC 自然日汇总，保留 30 天。'
            : '实例未开启使用统计。'}
        </p>
        {data.usage.length > 0 && (
          <div className="rows">
            {data.usage.map((u) => (
              <div className="line" key={u.bucket + u.event}>
                <span>
                  {new Date(Number(u.bucket)).toISOString().slice(0, 10)} · {metrics[u.event]}
                </span>
                <strong>{u.total}</strong>
              </div>
            ))}
          </div>
        )}
      </Panel>
    </>
  )
}
