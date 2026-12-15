import { createRoot } from 'react-dom/client'
import { useCallback, useEffect, useState } from 'react'
import { Dashboard } from './dashboard'
import { Login, Approve } from './access'
import { api, Button, Failure, type User, type Invitation, type Run } from './ui'
import './theme.css'

const token = new URLSearchParams(location.hash.slice(1)).get('invitation') ?? ''
if (token) history.replaceState(null, '', '/console')
const request = new URLSearchParams(location.search).get('request') ?? ''
if (matchMedia('(prefers-color-scheme: dark)').matches)
  document.documentElement.classList.add('dark')
function Console() {
  const [me, set] = useState<User | null>(null),
    [loading, load] = useState(true),
    [busy, count] = useState(0)
  const [invite, offer] = useState<Invitation>(),
    [sso, enable] = useState<string[]>([]),
    [error, warn] = useState('')
  const run: Run = useCallback((work) => {
    warn('')
    count((n) => n + 1)
    void work()
      .catch((e) => {
        if (
          e instanceof Failure &&
          ['sign_in_required', 'recent_sign_in_required'].includes(e.code)
        )
          set(null)
        warn(e instanceof Failure ? e.message : '请求未完成，请检查网络后重试。')
      })
      .finally(() => count((n) => n - 1))
  }, [])
  const reload = useCallback(async () => {
    try {
      set(await api<User>('me'))
    } catch (e) {
      if (!(e instanceof Failure && e.code === 'sign_in_required')) throw e
      set(null)
    }
  }, [])
  useEffect(
    () =>
      run(async () => {
        const config = await api<{ sso: string[] }>('config')
        enable(config.sso)
        if (token) offer(await api<Invitation>('invitation', { token }))
        await reload()
        load(false)
      }),
    [reload, run]
  )
  const props = { me, run, reload, invite, token, sso, request }
  return (
    <>
      {error && (
        <div
          role="alert"
          className="sticky top-0 z-10 mx-auto flex max-w-xl items-center justify-between gap-3 bg-background p-2"
        >
          <span className="error flex-1">{error}</span>
          {loading ? (
            <Button asChild>
              <a href="/console">返回登录</a>
            </Button>
          ) : (
            <Button size="sm" variant="outline" onClick={() => warn('')}>
              关闭
            </Button>
          )}
        </div>
      )}
      <div inert={!!busy} aria-busy={!!busy}>
        {loading ? (
          !error && <article>正在连接私有云…</article>
        ) : !me || invite || (!me.verified && (request || location.search === '?verify=1')) ? (
          <Login {...props} key={me?.uid} />
        ) : request ? (
          <Approve me={me} rid={request} run={run} />
        ) : (
          <Dashboard me={me} run={run} reload={reload} />
        )}
      </div>
    </>
  )
}
createRoot(document.getElementById('console')!).render(<Console />)
