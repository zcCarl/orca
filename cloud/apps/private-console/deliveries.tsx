import { useEffect, useState } from 'react'
import { api, Panel, Input, Confirm, date, type Run } from './ui'
type Row = {
  operation: string
  source: string
  name: string
  oid: string
  state: 'uncertain' | 'failed'
  attempts: number
  created: number
  canRetry: boolean
}
const path = 'admin/deliveries'
export function Deliveries({ run }: { run: Run }) {
  const [rows, set] = useState<Row[]>([])
  const [ids, change] = useState<Record<string, string>>({})
  useEffect(() => run(async () => set((await api<{ rows: Row[] }>(path)).rows)), [run])
  function resolve({ operation, state, attempts }: Row, action: string) {
    run(async () => {
      await api(path, {
        operation,
        state,
        attempts,
        action,
        messageId: action === 'confirm' ? ids[operation]?.trim() : undefined
      })
      set((await api<{ rows: Row[] }>(path)).rows)
    })
  }
  if (!rows.length) return null
  return (
    <Panel title="待核对的平台回复">
      <p>先在平台核实结果。结果不明时暂停同一会话的后续发送，不自动重发。放弃后将清除待发正文。</p>
      <div className="rows">
        {rows.map((row) => (
          <div key={row.operation} className="space-y-2 break-all">
            <strong>
              {row.source} · {row.name} · {row.state === 'uncertain' ? '结果不明' : '发送失败'}
            </strong>
            <p>
              {date(row.created)} · 已尝试 {row.attempts} 次 · 组织 {row.oid}
            </p>
            <code className="block">{row.operation}</code>
            {row.state === 'uncertain' && (
              <label>
                已在平台找到的消息 ID
                <Input
                  maxLength={256}
                  value={ids[row.operation] ?? ''}
                  onChange={(e) => change({ ...ids, [row.operation]: e.target.value })}
                />
              </label>
            )}
            <div className="flex flex-wrap gap-2">
              {row.canRetry && <Confirm onConfirm={() => resolve(row, 'retry')}>重新排队</Confirm>}
              {row.state === 'uncertain' && ids[row.operation]?.trim() && (
                <Confirm onConfirm={() => resolve(row, 'confirm')}>已送达</Confirm>
              )}
              <Confirm onConfirm={() => resolve(row, 'discard')}>放弃发送</Confirm>
            </div>
          </div>
        ))}
      </div>
    </Panel>
  )
}
