import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react"
import { api, getDeviceId, noteSession } from "./api.js"
import { parseChangeEvent } from "@shared/events.js"
import { openLiveConnection } from "./live-connection.js"
import { ErrorBoundary } from "./ErrorBoundary.jsx"
import { Gate } from "./screens/Gate.jsx"
import { Today } from "./screens/Today.jsx"

// 病人页拖着 three.js 和 3D 模型，懒加载后今日单首屏不用等它们。
const PatientDay = lazy(() =>
  import("./screens/PatientDay.jsx").then((module) => ({ default: module.PatientDay })),
)
const UNDO_WINDOW_MS = 10 * 60_000

export default function App() {
  const [snap, setSnap] = useState(null)
  const [entryId, setEntryId] = useState(null)
  // 打开病人页时带着的初始数据（开单类接口的返回就是完整视图）：省掉进页后的第一次拉取。
  const [entryInitial, setEntryInitial] = useState(null)
  // 待处理直达：进病人页时直接升起某个问题项的项目卡。
  const [entryFocusId, setEntryFocusId] = useState(null)
  // 非阻塞「也记回病症」：离开病人页时今天的改动没记回档案，回到今日单后给一次被动提示。
  const [rememberHint, setRememberHint] = useState(null)
  // 批量操作的撤销条提升到 App：点「打开」进病人页、Today 卸载后仍然保留入口。
  // 期限与服务端一致：10 分钟。
  const [lastAction, setLastAction] = useState(null)
  const [undoPending, setUndoPending] = useState(false)
  const [undoError, setUndoError] = useState("")
  const [error, setError] = useState("")
  const [pulse, setPulse] = useState(0)
  // 同步三态：syncing=正在拉别人的改动，updated=已更新（几秒后自收），failed=失败自动重试。
  const [syncNotice, setSyncNotice] = useState("")
  const [syncPhase, setSyncPhase] = useState("idle")
  const syncBy = useRef("")
  const syncTimer = useRef(null)
  const syncRetry = useRef(null)
  // 是否有一条看得见的同步横幅挂着（正在同步/失败），决定成功后要不要亮「已更新」。
  const syncActiveRef = useRef(false)
  const syncPendingRef = useRef(false)
  // 实时连接断了要让用的人知道（列表停在旧数据不是「没活派给我」）。
  const [live, setLive] = useState(true)
  // 深色模式跟随系统：自动换、没有开关（昏暗的治疗室里不刺眼）。
  const [dark, setDark] = useState(() => Boolean(window.matchMedia?.("(prefers-color-scheme: dark)").matches))
  useEffect(() => {
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)")
    if (!mq) return undefined
    const apply = () => setDark(mq.matches)
    mq.addEventListener("change", apply)
    return () => mq.removeEventListener("change", apply)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? "dark" : "light"
    document.querySelector('meta[name="theme-color"]')?.setAttribute("content", dark ? "#192436" : "#ffffff")
  }, [dark])

  // 同一时刻只允许一个刷新在途：推送连发时合并成一次，期间的新事件结束后再补拉，
  // 旧响应永远没有机会盖掉新数据。
  const refreshGate = useRef({ inflight: null, again: false })
  // 跨请求乱序守卫：远程刷新可能比本机写操作更晚返回；只接受同一服务实例内更新的 revision。
  const snapMetaRef = useRef({ instanceId: "", revision: 0 })

  const acceptSnapshot = useCallback((next) => {
    if (!next || next.stage !== "ready") return next
    const revision = Number(next.revision)
    const instanceId = typeof next.instanceId === "string" ? next.instanceId : ""
    const current = snapMetaRef.current
    if (instanceId && Number.isFinite(revision) && instanceId === current.instanceId && revision < current.revision) {
      return null
    }
    if (instanceId && Number.isFinite(revision)) {
      snapMetaRef.current = { instanceId, revision, date: next.date, staffId: next.me?.id }
    }
    return next
  }, [])

  const refresh = useCallback(() => {
    const gate = refreshGate.current
    if (gate.inflight) {
      gate.again = true
      return gate.inflight
    }
    const cycle = (async () => {
      try {
        for (;;) {
          gate.again = false
          const next = acceptSnapshot(await api.session())
          if (next) {
            noteSession(next)
            setSnap(next)
            setError("")
          }
          if (!gate.again) return next
        }
      } finally {
        gate.inflight = null
      }
    })()
    gate.inflight = cycle
    return cycle
  }, [acceptSnapshot])

  // 今日单执行按钮可只刷新当日队列。目录只在服务端确认版本匹配后复用。
  const applySnap = useCallback((next) => {
    const current = snapMetaRef.current
    if (next?.todayOnly && (current.instanceId !== next.instanceId || current.staffId !== next.me?.id ||
      current.date !== next.date || next.revision > current.revision + 1)) {
      refresh().catch((err) => setError(err.message))
      return
    }
    const accepted = acceptSnapshot(next)
    if (accepted && accepted.stage === "ready") {
      noteSession(accepted)
      // 开单响应附带的整单（含历史、笔记）只给病人页，不放进首页缓存。
      const { todayOnly, entry: _entry, undoToken: _token, ...board } = accepted
      setSnap(todayOnly ? (previous) => ({ ...previous, ...board }) : board)
    }
  }, [acceptSnapshot, refresh])

  // 任何入口（安排面板、移交、病人页套模板）登记可撤销动作，由 App 统一展示。
  function handleUndoable(action) {
    setUndoError("")
    setLastAction(action?.undoToken ? action : null)
  }

  function undoAction() {
    const action = lastAction
    if (!action?.undoToken || undoPending) return
    setUndoPending(true)
    setUndoError("")
    Promise.resolve(api.undoToday(action.undoToken))
      .then((next) => {
        applySnap(next)
        setLastAction(null)
        // 本机事件会被实时连接过滤；病人页还有独立状态，撤销后要主动对账。
        if (entryId) {
          if (next.today?.some((entry) => entry.id === entryId)) {
            setPulse((n) => n + 1)
          } else {
            setEntryId(null)
            setEntryInitial(null)
            setEntryFocusId(null)
          }
        }
      })
      .catch((err) => {
        // 失败或超时都主动对账一次：不让界面停在「以为撤销了」的旧状态。
        setUndoError(err instanceof Error ? err.message : "未能撤销")
        refresh().catch(() => {})
      })
      .finally(() => setUndoPending(false))
  }

  // 撤销条 10 分钟后自动收起，与服务器端撤销期限一致。
  useEffect(() => {
    if (!lastAction) return undefined
    const timer = window.setTimeout(() => setLastAction(null), UNDO_WINDOW_MS)
    return () => window.clearTimeout(timer)
  }, [lastAction])

  // 只有开单端空闲时预取编辑器；人体包和模型都在实际看位置/展开人体时加载。
  const prefetchEditor = snap?.stage === "ready" && snap.me?.id === snap.staff[0]?.id
  useEffect(() => {
    if (!prefetchEditor || navigator.connection?.saveData) return undefined
    let cancelled = false
    const idle = window.requestIdleCallback || ((fn) => window.setTimeout(fn, 1500))
    const handle = idle(() => {
      if (cancelled) return
      import("./screens/PatientDay.jsx").catch(() => {})
    })
    return () => {
      cancelled = true
      if (typeof window.cancelIdleCallback === "function" && typeof handle === "number") {
        window.cancelIdleCallback(handle)
      }
    }
  }, [prefetchEditor])

  useEffect(() => {
    refresh().catch((err) => setError(err.message))
  }, [refresh])

  // 首屏打不开（开店时 Wi-Fi 还没起来是常事）：5 秒自动再试一次，别停成死屏。
  useEffect(() => {
    if (!error || snap) return undefined
    const timer = setTimeout(() => {
      setError("")
      refresh().catch((err) => setError(err.message))
    }, 5000)
    return () => clearTimeout(timer)
  }, [error, snap, refresh])

  // 单人治疗室不用挑身份：名单里只有一个人时自动认领，打开就是今日单。
  // 挑选界面只留给多人治疗室；第一台手机建名字的流程不受影响。
  const autoClaimId = snap?.stage === "whoami" && snap.staff?.length === 1 ? snap.staff[0].id : null
  useEffect(() => {
    if (!autoClaimId) return undefined
    let cancelled = false
    api
      .claim({ staffId: autoClaimId })
      .then((next) => {
        if (!cancelled) applySnap(next)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [autoClaimId, applySnap])

  // 别的手机一改，服务器推一条过来：停在今日单就刷新列表，开着病人页由病人页自己拉。
  // 每次连接成功（含第一次）都补拉一次：首屏 session 返回后到首连建立前的改动不能漏掉。
  const connected = Boolean(snap)
  const cloud = snap?.hosting === "cloudflare"
  useEffect(() => {
    if (!connected) return undefined
    let debounce
    const close = openLiveConnection({ cloud, onMessage: (raw) => {
      // 自己改的数据服务器会带上 origin，应用返回值时已经拿到了最新状态，不用再拉一遍。
      const payload = parseChangeEvent(raw)
      if (payload?.origin && payload.origin === getDeviceId()) return
      // 先亮「正在同步」，拉到了才说「已更新」；拉不到要说失败，不能装作已同步。
      syncBy.current = payload?.by || syncBy.current
      syncPendingRef.current = true
      syncActiveRef.current = true
      setSyncPhase("syncing")
      setSyncNotice(syncBy.current ? `${syncBy.current} 刚改过，正在同步…` : "正在同步…")
      clearTimeout(syncTimer.current)
      clearTimeout(syncRetry.current)
      clearTimeout(debounce)
      debounce = setTimeout(() => setPulse((n) => n + 1), 400)
    }, onState: setLive, onOpen: () => {
      // 首连与断线重连都补拉：宁可多重一次，也不停在旧数据上。
      setPulse((n) => n + 1)
    }, onAuthLost: () => {
      // 云端口令/Access 会话过期：刷新页面走统一登录恢复，不留在「正在重连」里打转。
      if (snap?.hosting === "cloudflare") window.location.reload()
    } })
    return () => {
      clearTimeout(debounce)
      close?.()
    }
  }, [connected, cloud, snap?.hosting])

  // 同步结果三态展示：updated 几秒自收；failed 挂着并自动重试，好了自然替换。
  // 回前台这类没有推送伴随的刷新则安静收场，不弹无意义的「已更新」。
  function showSyncResult(ok) {
    clearTimeout(syncTimer.current)
    clearTimeout(syncRetry.current)
    if (ok) {
      const visible = syncPendingRef.current || syncActiveRef.current
      syncPendingRef.current = false
      if (!visible) return
      syncActiveRef.current = true
      setSyncPhase("updated")
      setSyncNotice(syncBy.current ? `${syncBy.current} 刚改过，已更新` : "已更新")
      syncBy.current = ""
      syncTimer.current = setTimeout(() => {
        syncActiveRef.current = false
        setSyncPhase("idle")
        setSyncNotice("")
      }, 4000)
      return
    }
    syncActiveRef.current = true
    setSyncPhase("failed")
    setSyncNotice("同步失败，正在自动重试")
    syncRetry.current = setTimeout(() => setPulse((n) => n + 1), 5000)
  }

  const lastBoardPulse = useRef(0)
  useEffect(() => {
    if (!pulse || lastBoardPulse.current === pulse) return
    if (entryId) {
      // 病人页自己拉自己的单；它的失败提示由病人页负责。
      setSyncPhase("idle")
      setSyncNotice("")
      return
    }
    lastBoardPulse.current = pulse
    refresh().then(() => showSyncResult(true)).catch(() => showSyncResult(false))
  }, [pulse, entryId, refresh])

  // 今日任务角标 + 本地通知：PWA 装在主屏时能显示未完成数；页面在后台但没被系统杀掉时，
  // 新任务仍可发出本机通知。真正的锁屏推送受局域网 HTTP/系统省电限制，不做虚假承诺。
  const myOpenCount =
    snap?.stage === "ready" && Array.isArray(snap.myTasks)
      ? snap.myTasks.filter((task) => !task.done).length
      : 0
  const previousOpenCount = useRef(null)
  useEffect(() => {
    document.title = myOpenCount ? `(${myOpenCount}) 治疗室派工` : "治疗室派工"
    try {
      if (myOpenCount && typeof navigator.setAppBadge === "function") navigator.setAppBadge(myOpenCount).catch(() => {})
      else if (!myOpenCount && typeof navigator.clearAppBadge === "function") navigator.clearAppBadge().catch(() => {})
    } catch {
      /* 不支持 Badging API 的浏览器忽略 */
    }
    const previous = previousOpenCount.current
    previousOpenCount.current = myOpenCount
    if (
      previous != null &&
      myOpenCount > previous &&
      document.visibilityState === "hidden" &&
      typeof window.Notification === "function" &&
      window.Notification.permission === "granted"
    ) {
      const body = `你有 ${myOpenCount} 项未完成`
      const options = {
        body,
        tag: "clinic-tasks",
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
      }
      // Service Worker 通知在已安装 PWA/部分手机上比页面 Notification 更稳；
      // 注册还没就绪时退回页面通知，两者失败都不阻塞治疗流程。
      if (navigator.serviceWorker?.controller) {
        navigator.serviceWorker.ready
          .then((registration) => registration.showNotification("治疗室有新任务", options))
          .catch(() => {
            try {
              new window.Notification("治疗室有新任务", options)
            } catch {
              /* 系统不支持就保持页面内提示 */
            }
          })
      } else {
        try {
          new window.Notification("治疗室有新任务", options)
        } catch {
          /* iOS/微信可能只允许 Service Worker 通知：不阻塞主流程 */
        }
      }
    }
  }, [myOpenCount])

  // 微信里切走或手机锁屏时页面会被挂起，SSE 可能悄悄断掉：
  // 回到前台就当收到一次推送，别等心跳慢慢补。
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") setPulse((n) => n + 1)
    }
    document.addEventListener("visibilitychange", onVisible)
    return () => document.removeEventListener("visibilitychange", onVisible)
  }, [])

  // 卸载时收掉同步横幅的定时器。
  useEffect(() => () => {
    clearTimeout(syncTimer.current)
    clearTimeout(syncRetry.current)
  }, [])

  const demoNotice = snap?.authMode === "public-demo" ? (
    <aside className="public-demo-banner" role="status">
      <strong>公开演示 · 无登录保护</strong>
      <span>仅限虚构数据，所有人均可查看和修改</span>
    </aside>
  ) : null

  if (error && !snap) {
    return (
      <main className="screen">
        <p className="error">{error}</p>
        <button
          type="button"
          className="primary screen-retry"
          onClick={() => {
            setError("")
            refresh().catch((err) => setError(err.message))
          }}
        >
          再试一次
        </button>
      </main>
    )
  }
  if (!snap) return <main className="screen"><p>正在打开治疗室…</p></main>
  if (snap.stage !== "ready") return <>{demoNotice}<Gate snap={snap} onChange={applySnap} /></>

  // 撤销条在今日单和病人页都可见：点「打开」跳病人页后入口不丢。
  const undoBar = lastAction ? (
    <div className="today-last-action" role="status">
      <span>{undoError || lastAction.text}</span>
      <span className="today-remember-actions">
        {lastAction.entryId && lastAction.entryId !== entryId ? (
          <button
            type="button"
            className="today-gear"
            disabled={undoPending}
            onClick={() => {
              setEntryInitial(null)
              setEntryFocusId(null)
              setEntryId(lastAction.entryId)
            }}
          >
            打开
          </button>
        ) : null}
        {lastAction.undoToken ? (
          <button type="button" className="today-gear" disabled={undoPending} onClick={undoAction}>
            {undoPending ? "撤销中…" : "撤销"}
          </button>
        ) : null}
        <button
          type="button"
          className="today-gear"
          disabled={undoPending}
          onClick={() => {
            setLastAction(null)
            setUndoError("")
          }}
        >
          知道了
        </button>
      </span>
    </div>
  ) : null

  if (entryId) {
    return (
      <>
      {demoNotice}
      <ErrorBoundary
        key={entryId}
        fallback={({ retry }) => (
          <main className="screen">
            <p className="error">病人页没加载成功，可能是网络中断或版本更新。</p>
            <button type="button" className="primary screen-retry" onClick={retry}>重新载入</button>
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setEntryId(null)
                setEntryInitial(null)
                setEntryFocusId(null)
              }}
            >
              回今日单
            </button>
          </main>
        )}
      >
        <Suspense fallback={<main className="screen"><p>正在打开病人页…</p></main>}>
          <PatientDay
            undoBar={undoBar}
            entryId={entryId}
            initial={entryInitial}
            focusItemId={entryFocusId}
            pulse={pulse}
            live={live}
            authMode={snap.authMode}
            onUndoable={handleUndoable}
            onBack={(result, meta) => {
              setEntryId(null)
              setEntryInitial(null)
              setEntryFocusId(null)
              if (meta?.remember) setRememberHint(meta.remember)
              // 返回路径上的 leave/drop 返回值就是最新视图；拿不到（如过了零点）再拉一次。
              if (result && result.stage === "ready") applySnap(result)
              else refresh().catch((err) => setError(err.message))
            }}
          />
        </Suspense>
      </ErrorBoundary>
      </>
    )
  }
  return <>{demoNotice}<Today key={snap.me?.id} snap={snap} undoBar={undoBar} live={live} syncPhase={syncPhase} syncNotice={syncNotice} rememberHint={rememberHint} onRememberDone={() => setRememberHint(null)} onUndoable={handleUndoable} onRefresh={refresh} onSnap={applySnap} onOpen={(id, initial, focusId) => {
    setEntryId(id)
    setEntryInitial(initial || null)
    setEntryFocusId(focusId || null)
  }} /></>
}
