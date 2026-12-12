import { useEffect, useMemo, useRef, useState } from "react"
import { api, getDeviceId } from "../api.js"
import { matchesInitials } from "../pinyin.js"
import { patientTitle } from "@shared/patients.js"
import { sideReminder } from "@shared/workflow.js"
import { AccessibleSheet } from "../components/AccessibleSheet.jsx"
import { EmptyPlan, Icon } from "../components/Icon.jsx"
import { ArrangeSheet } from "./ArrangeSheet.jsx"
import { SettingsSheet } from "./SettingsSheet.jsx"
import { TodayHandoffSheet } from "./TodayHandoffSheet.jsx"
import { ExecutionCard } from "./ExecutionCard.jsx"
import { PULL_LIMIT, usePullToRefresh } from "../hooks/usePullToRefresh.js"
import { useBackLayer } from "../back-layer.js"
import "./today.css"
import "./today-home.css"

function myTaskKey(task) {
  return task?.itemId || task?.id || `${task?.entryId}:${task?.order}`
}

// 共用手机时每个人各记一份，不沿用之前整台手机共用的视图。
function todayViewKey(staffId) {
  return `physio-today-view:${getDeviceId()}:${staffId}`
}

function storedTodayView(snap) {
  const staffId = snap.me?.id
  const multi = !snap.solo && snap.staff?.length > 1
  if (!staffId) return "all"
  try {
    const value = localStorage.getItem(todayViewKey(staffId))
    if (value === "all" || value === "mine" || value === "equipment" || (multi && value === "staff")) return value
  } catch {
    // 浏览器禁用存储时，仍按名单给出初始视图。
  }
  return multi && snap.staff[0].id !== staffId ? "mine" : "all"
}

// 撞单自动重试的安全阀：设备任务必须已开始使用；这一项的工作内容
// （剂量/手法/侧别/设备/参数）被别人改过就停手，让用户看清楚再完成。
function canAutoComplete(item, knownSig) {
  if (!item || item.done || item.canExecute === false) return false
  if ((item.technique === "equipment" || item.equipmentTypeId) && !item.startedAt) return false
  if (knownSig != null && item.workSig != null && item.workSig !== knownSig) return false
  return true
}

function patchAction(patch) {
  if (patch.started === true) return "start"
  if (patch.started === false) return "stop"
  if (patch.done === true) return "done"
  if (typeof patch.problem === "string") return "problem"
  return "save"
}

// 患者名字给人看的写法：重名或填了编号的带标识（张伟（0012）），各视图同一份。
function titleOf(row) {
  return patientTitle(row.patientName, row.patientTag)
}

const pendingActionText = {
  start: "正在开始设备",
  stop: "正在结束设备",
  done: "正在完成",
  problem: "正在反馈",
  save: "正在保存",
}

function dayLabel(day) {
  const date = new Date(`${day}T12:00:00`)
  if (!Number.isFinite(date.getTime())) return day
  return `${date.getMonth() + 1}月${date.getDate()}日 周${"日一二三四五六"[date.getDay()]}`
}

export function Today({ snap, undoBar, live, syncPhase, syncNotice, rememberHint, onRememberDone, onUndoable, onRefresh, onSnap, onOpen }) {
  const today = useMemo(() => snap.today || [], [snap.today])
  const [banner, setBanner] = useState("")
  const [error, setError] = useState("")
  const [settings, setSettings] = useState(false)
  const [addingStaff, setAddingStaff] = useState(false)
  const [staffName, setStaffName] = useState("")
  // 「安排」是加入病人和吩咐合并后的唯一入口；面板常驻（hidden），误关草稿不丢。
  const [arrangeOpen, setArrangeOpen] = useState(false)
  const [commandNotice, setCommandNotice] = useState("")
  const [handoffGroup, setHandoffGroup] = useState(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const [view, setView] = useState(() => storedTodayView(snap))
  const staffCount = snap.staff?.length || 0
  const mineOnly = view === "mine"
  const staffView = view === "staff" && staffCount > 1
  const equipmentView = view === "equipment"
  const extraView = staffView ? "按人" : equipmentView ? "按设备" : ""
  // 我的任务队列：手动展开过的后续任务（当前项和使用中设备项默认展开，不用记）。
  const [expandedKeys, setExpandedKeys] = useState(() => new Set())
  // 草稿跟着任务走：收起卡片或临时切视图不会清掉还没提交的反馈。
  const [feedbackDrafts, setFeedbackDrafts] = useState({})
  const prevMineCount = useRef(null)
  // ref 当同步守卫拦双击，state 让按钮变灰看得见。
  const pendingRef = useRef(false)
  const [pending, setPending] = useState(false)
  const { ref: scrollRef, pull, refreshing } = usePullToRefresh({
    enabled: !arrangeOpen && !settings && !handoffGroup && !moreOpen && !addingStaff,
    onRefresh,
    onSuccess: () => {
      setBanner("")
      setError("")
    },
    onFail: (err) => setBanner(err instanceof Error ? err.message : "未能保存"),
  })

  // 返回键 / Escape 关弹层，而不是退出应用。
  useBackLayer(arrangeOpen || settings || Boolean(handoffGroup) || moreOpen || addingStaff, () => {
    if (addingStaff) {
      setAddingStaff(false)
      setError("")
      return
    }
    setMoreOpen(false)
    setArrangeOpen(false)
    setSettings(false)
    setHandoffGroup(null)
  })

  // 批量操作的「打开/撤销」提示条由 App 统一展示（点打开进病人页也不丢），这里只上报。

  useEffect(() => {
    if (!commandNotice) return undefined
    const timer = window.setTimeout(() => setCommandNotice(""), 4000)
    return () => window.clearTimeout(timer)
  }, [commandNotice])

  // 非阻塞「也记回病症」：离开病人页后今天的改动没写回档案时，给 20 秒的被动提示。
  useEffect(() => {
    if (!rememberHint) return undefined
    const timer = window.setTimeout(() => onRememberDone?.(), 20_000)
    return () => window.clearTimeout(timer)
  }, [rememberHint, onRememberDone])

  function rememberCondition() {
    const hint = rememberHint
    if (!hint || pendingRef.current) return
    pendingRef.current = true
    setPending(true)
    setError("")
    Promise.resolve(api.leave(hint.entryId, true))
      .then((next) => {
        onRememberDone?.()
        onSnap(next)
        setCommandNotice(`已把${hint.patientName}今天的改动记回病症`)
      })
      .catch((err) => setError(err instanceof Error ? err.message : "未能保存"))
      .finally(() => {
        pendingRef.current = false
        setPending(false)
      })
  }

  async function run(task) {
    if (pendingRef.current) return
    pendingRef.current = true
    setPending(true)
    setError("")
    try {
      await task()
    } catch (err) {
      setError(err instanceof Error ? err.message : "未能保存")
    } finally {
      pendingRef.current = false
      setPending(false)
    }
  }

  // 一个病人一天只有一条单：预构成 Map，避免每行都 today.find 一遍。
  const todayByPatient = useMemo(() => {
    const map = new Map()
    for (const item of today) {
      if (item.patientId && !map.has(item.patientId)) map.set(item.patientId, item)
    }
    return map
  }, [today])

  const byStaff = snap.todayByStaff || []
  const availableStaff = staffView ? snap.staff.filter((person) => !byStaff.some((group) => group.staffId === person.id && group.total)) : []
  const byEquipment = snap.todayByEquipment || []
  const myTasks = Array.isArray(snap.myTasks) ? snap.myTasks : null
  const myOpenTasks = useMemo(() => {
    if (!Array.isArray(snap.myTasks)) return []
    return snap.myTasks
      .filter((task) => !task.done)
      .sort((left, right) => Number(Boolean(right.startedAt)) - Number(Boolean(left.startedAt)) || Number(right.canExecute !== false) - Number(left.canExecute !== false) || (left.order ?? 0) - (right.order ?? 0))
  }, [snap.myTasks])
  const myCompletedCount = myTasks ? myTasks.filter((task) => task.done).length : 0
  // 第一个真正可执行的任务：当前卡按它展开（使用中设备出问题后也能自动露出下一条）。
  const firstExecutableIndex = myOpenTasks.findIndex((task) => task.canExecute !== false)

  // 病人多时今日单也能搜（和加入病人一个习惯：汉字/拼音首字母都行），人少时不占地方。
  const [todayQuery, setTodayQuery] = useState("")
  const filteredToday = useMemo(() => {
    // 需要主治处理的患者排在最前面，反馈和处理入口留在同一行。
    const shownToday = mineOnly ? today.filter((entry) => (entry.mineTotal || 0) > 0)
      : [...today].sort((a, b) => Number(Boolean(b.firstProblemItemId)) - Number(Boolean(a.firstProblemItemId)))
    const q = todayQuery.trim()
    if (!q) return shownToday
    return shownToday.filter(
      (entry) =>
        matchesInitials(q, entry.patientName) || matchesInitials(q, entry.patientCode) ||
        (entry.conditionNames || []).some((conditionName) => matchesInitials(q, conditionName)),
    )
  }, [today, mineOnly, todayQuery])

  // 有新活派给自己就震一下（第一次加载不震）。单人治疗室所有项都算自己的，
  // 自己刚加的项不该震，只有多人才提醒。
  const multi = snap.solo !== true
  const mineCount = today.reduce((sum, entry) => sum + (entry.mineTotal || 0) - (entry.mineDone || 0), 0)
  useEffect(() => {
    if (!multi) {
      prevMineCount.current = null
      return
    }
    if (prevMineCount.current != null && mineCount > prevMineCount.current) {
      if (typeof navigator.vibrate === "function") {
        navigator.vibrate(60)
      } else {
        // iOS / 微信里没有震动：亮一条短横幅兜底，几秒后自己收掉。
        setBanner(`有新活派给你，共 ${mineCount} 项`)
        window.setTimeout(() => setBanner(""), 4000)
      }
    }
    prevMineCount.current = mineCount
  }, [mineCount, multi])

  // 前序完成、设备释放让原本等待的任务变成可执行：复用震动/横幅提醒一次，
  // 不用人反复抬头看队列。自己完成后解锁下一项是预期内的，不提醒（多人时才震）。
  const prevOpenKeys = useRef(null)
  const prevExecKeys = useRef(null)
  useEffect(() => {
    const openKeys = new Set(myOpenTasks.map(myTaskKey))
    const execKeys = new Set(myOpenTasks.filter((task) => task.canExecute !== false).map(myTaskKey))
    const beforeOpen = prevOpenKeys.current
    const beforeExec = prevExecKeys.current
    prevOpenKeys.current = openKeys
    prevExecKeys.current = execKeys
    if (!multi || !beforeOpen || !beforeExec) return
    const unlocked = [...execKeys].some((key) => !beforeExec.has(key) && beforeOpen.has(key))
    if (!unlocked) return
    if (typeof navigator.vibrate === "function") {
      navigator.vibrate(60)
    } else {
      setBanner("有任务可以做了")
      window.setTimeout(() => setBanner(""), 4000)
    }
  }, [myOpenTasks, multi])

  // 行内完成共用一把写锁；等待时所有完成按钮都明确禁用，不做看似可点的假动作。
  const [busyEntryId, setBusyEntryId] = useState(null)
  const busyEntryRef = useRef(null)
  const [busyTaskId, setBusyTaskId] = useState(null)
  const [busyAction, setBusyAction] = useState(null)
  const busyTaskRef = useRef(false)
  function completeMine(entry) {
    if (!entry.mineNextId || busyEntryRef.current) return
    busyEntryRef.current = entry.id
    setBusyEntryId(entry.id)
    setError("")
    Promise.resolve(api.patchItem(entry.id, entry.mineNextId, { done: true }, entry.version, snap))
      .then((next) => {
        onSnap(next)
      })
      .catch(async (err) => {
        // 409 多半是两台手机同时动了同一张单：重拉一遍，这项还开着、还归自己、
        // 而且内容没被别人改过（别人把 8 分钟改成 20 分钟就不能替用户完成）才自动再试一次。
        try {
          const fresh = await api.entry(entry.id)
          const item = fresh.entry?.items?.find((row) => row.id === entry.mineNextId)
          if (canAutoComplete(item, entry.mineNextSig) && (!multi || item.assigneeId === snap.me?.id)) {
            const next = await api.patchItem(entry.id, entry.mineNextId, { done: true }, fresh.entry?.version, snap)
            onSnap(next)
            return
          }
        } catch {
          /* 重拉也失败：按原来的错误报 */
        }
        await onRefresh().catch(() => {})
        setError(err instanceof Error ? err.message : "未能保存")
      })
      .finally(() => {
        busyEntryRef.current = null
        setBusyEntryId(null)
      })
  }

  // 我的任务队列：完成/开始/结束都走同一条 PATCH。
  async function patchMyTask(task, patch) {
    const key = myTaskKey(task)
    const itemId = task?.itemId || task?.id
    if (!task?.entryId || !itemId || busyTaskRef.current) return false
    busyTaskRef.current = true
    setBusyTaskId(key)
    setBusyAction(patchAction(patch))
    setError("")
    try {
      const next = await api.patchItem(task.entryId, itemId, patch, task.entryVersion, snap)
      onSnap(next)
      return true
    } catch (err) {
      const starting = patch.started === true
      if (err?.status === 409 && patch.done === true) {
        // 撞单先重拉：同一项还开着、内容没被别人改过才自动重试一次；否则按原错误常驻显示。
        try {
          const fresh = await api.entry(task.entryId)
          const item = fresh.entry?.items?.find((row) => row.id === itemId)
          if (canAutoComplete(item, task.workSig) && (snap.solo || item.assigneeId === snap.me?.id)) {
            const next = await api.patchItem(task.entryId, itemId, patch, fresh.entry?.version, snap)
            onSnap(next)
            return true
          }
        } catch {
          /* 重拉也失败：落到下面统一报错 */
        }
        await onRefresh().catch(() => {})
        setError(err instanceof Error ? err.message : "未能保存")
      } else if (starting && err?.status === 409) {
        setError(err?.message || "设备已被别人占用，请稍后刷新再试")
        await onRefresh().catch(() => {})
      } else {
        await onRefresh().catch(() => {})
        setError(err instanceof Error ? err.message : "未能保存")
      }
    } finally {
      busyTaskRef.current = false
      setBusyTaskId(null)
      setBusyAction(null)
    }
    return false
  }


  const shown = Math.min(pull, PULL_LIMIT)
  const hint = refreshing ? "正在刷新" : pull > 56 ? "松开刷新" : "下拉刷新"
  const myOpenCount = myTasks !== null ? myOpenTasks.length : mineCount
  const total = today.reduce((count, entry) => count + entry.total, 0)
  const done = today.reduce((count, entry) => count + entry.doneCount, 0)

  function addStaff(event) {
    event.preventDefault()
    const name = staffName.trim()
    if (!name) return
    run(async () => {
      const next = await api.addStaff(name)
      onSnap(next)
      setAddingStaff(false)
      setStaffName("")
      setCommandNotice(`已添加${name}，现在可以派工`)
    })
  }

  function selectTodayView(nextView) {
    setMoreOpen(false)
    setView(nextView)
    scrollRef.current?.scrollTo(0, 0)
    try {
      if (snap.me?.id) localStorage.setItem(todayViewKey(snap.me.id), nextView)
    } catch {
      // 无法持久化时本次切换仍然生效。
    }
  }

  // 完成时刻只看时分：交班单上「完于 14:05」比完整时间戳好读。
  function timeLabel(iso) {
    const at = Date.parse(iso)
    if (!Number.isFinite(at)) return ""
    return new Date(at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false })
  }

  // 微信内置浏览器调不起系统打印：别放一个点了没反应的按钮。
  const canPrint = !/MicroMessenger/i.test(navigator.userAgent)

  // 有撤销条时只保留下一步操作；旧服务端没有撤销标识时才用本地成功提示兜底。
  function handleArrangeAction(action) {
    const hasUndoBar = Boolean(onUndoable && action?.undoToken)
    onUndoable?.(action || null)
    setCommandNotice(hasUndoBar ? "" : action?.text || "")
  }

  function finishHandoff(result) {
    setHandoffGroup(null)
    const count = result?.handoff?.count ?? 0
    const hasUndoBar = Boolean(onUndoable && result?.undoToken)
    onUndoable?.(result?.undoToken
      ? { text: `已移交 ${count} 项`, undoToken: result.undoToken }
      : null)
    setCommandNotice(hasUndoBar ? "" : `已移交 ${count} 项`)
  }

  return (
    <main className="screen today">
      {/* 打印时只出这一块：一页纸的交班单 */}
      <div className="print-sheet" aria-hidden="true">
        <h1>{`治疗室今日单 · ${snap.date}`}</h1>
        {byStaff.length === 0 ? (
          <p>今天还没有病人</p>
        ) : (
          byStaff.map((group) => (
            <section key={group.staffId || "none"} className="print-section">
              <h2>{`${group.name}（${group.done}/${group.total}）`}</h2>
              <ul>
                {group.patients.map((row) => (
                  <li key={row.entryId}>
                    {`${titleOf(row)} ${row.done}/${row.total}`}
                    {row.lastDoneAt ? `完于 ${timeLabel(row.lastDoneAt)}` : ""}
                    {row.done < row.total ? " □ 未完" : ""}
                    {row.note ? ` ⚠ ${row.note}` : ""}
                  </li>
                ))}
              </ul>
            </section>
          ))
        )}
      </div>
      <header className="today-home-head">
        <div className="today-home-title">
          <h1>今日单</h1>
          <time dateTime={snap.date}>{dayLabel(snap.date)}</time>
          <span className="today-home-name" title={snap.me?.name}>{snap.me?.name}</span>
          <button type="button" className="today-gear" title="设置" aria-haspopup="dialog" onClick={() => setSettings(true)}>
            <Icon name="settings" size={21} /><span className="sr-only">设置</span>
          </button>
        </div>
        <div className="today-home-nav">
          <div className="today-tabs" role="tablist" aria-label="今日单视图">
            <button
              type="button"
              role="tab"
              aria-selected={!mineOnly && !extraView}
              className={!mineOnly && !extraView ? "today-tab is-on" : "today-tab"}
              onClick={() => selectTodayView("all")}
            >
              全部患者
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={mineOnly}
              className={mineOnly ? "today-tab is-on" : "today-tab"}
              onClick={() => selectTodayView("mine")}
            >
              我的任务 {myOpenCount ? <span className="today-home-count">{myOpenCount}</span> : null}
            </button>
          </div>
          <button
            type="button"
            className={extraView ? "today-home-more is-on" : "today-home-more"}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            aria-label="更多"
            aria-description={extraView ? `当前${extraView}查看` : undefined}
            onClick={() => setMoreOpen(true)}
          >
            {extraView ? <>{extraView}<Icon name="down" size={16} /></> : <><Icon name="more" size={22} /><span className="sr-only">更多</span></>}
          </button>
        </div>
        <div className="today-home-status">
          {error && !arrangeOpen && !settings && !handoffGroup && !addingStaff ? (
            <p className="error today-error" role="alert">{error}</p>
          ) : null}
          {live === false ? (
            <p className="today-offline" role="status">连接断了，正在重连…恢复后自动刷新</p>
          ) : null}
          {banner ? <p className="error today-error" role="status">{banner}</p> : null}
          {commandNotice ? <p className="today-command-notice" role="status">{commandNotice}</p> : null}
          {syncNotice ? (
            <p className={syncPhase === "failed" ? "today-changedby is-failed" : "sr-only"} role="status">{syncNotice}</p>
          ) : null}
        </div>
      </header>
      <div className="today-scroll" ref={scrollRef}>
        <div className="pull-label" style={{ height: shown }} aria-live="polite">
          {shown > 0 ? hint : ""}
        </div>
        <div className="today-shift" style={shown ? { transform: `translateY(${shown}px)` } : undefined}>
          {equipmentView ? (
            byEquipment.length === 0 ? (
              <p className="today-empty">今天还没有设备任务</p>
            ) : (
              byEquipment.map((group) => {
                const tasks = Array.isArray(group.items) ? group.items : group.tasks || []
                const done = Number.isFinite(group.doneCount)
                  ? group.doneCount
                  : Number.isFinite(group.done)
                    ? group.done
                    : tasks.filter((task) => task.done).length
                const total = Number.isFinite(group.total) ? group.total : tasks.length
                const baseTitle =
                  group.name ||
                  [group.equipmentTypeName, group.equipmentUnitName].filter(Boolean).join(" · ") ||
                  "器械"
                // 正常契约里 name 已含机台；若服务端只给类型名，再补上 unit，避免设备重名。
                const title = group.equipmentUnitName && !baseTitle.includes(group.equipmentUnitName)
                  ? `${baseTitle} · ${group.equipmentUnitName}`
                  : baseTitle
                const openCount = Number.isFinite(group.openCount)
                  ? group.openCount
                  : tasks.filter((task) => !task.done).length
                const queuedCount = Number.isFinite(group.queuedCount)
                  ? group.queuedCount
                  : Math.max(0, openCount - 1)
                const openTasks = tasks.filter((task) => !task.done)
                const hasStartedTask = openTasks.some((task) => task.startedAt || task.startedBy || task.started)
                const derivedStatus = tasks.length === 0
                  ? "available"
                  : openCount > 0
                    ? hasStartedTask ? "in_use" : "occupied"
                    : "done"
                const status = ["available", "done", "occupied", "in_use"].includes(group.status)
                  ? group.status
                  : derivedStatus
                const statusText = status === "in_use"
                  ? "使用中"
                  : status === "occupied"
                    ? queuedCount > 0 ? `排队 ${queuedCount} 项` : "当前"
                    : status === "done" ? "今日完成" : "空闲"
                const currentTask = status === "in_use"
                  ? group.activeTask || group.currentTask || openTasks.find((task) => task.startedAt || task.startedBy || task.started) || openTasks[0] || null
                  : status === "occupied"
                    ? group.currentTask || openTasks[0] || null
                    : null
                const currentKey = currentTask?.itemId || `${currentTask?.entryId}:${currentTask?.order}`
                const currentLabel = status === "in_use" ? "使用中：" : "当前："
                const currentQueue = status === "in_use" && queuedCount > 0 ? ` · 排队 ${queuedCount} 项` : ""
                const statusClass = status === "in_use" ? "in-use" : status
                return (
                  <section key={group.key || group.equipmentUnitId || group.equipmentTypeId} className="today-group today-equipment-group">
                    <h2 className="today-group-title today-equipment-title">
                      <span className="today-equipment-group-name">{title}</span>
                      <span className="today-equipment-meta">
                        {group.shared ? <span className="today-equipment-shared">共享</span> : null}
                        <span className={`today-equipment-badge is-${statusClass}${status === "occupied" && queuedCount > 0 ? " is-queued" : ""}`}>
                          {statusText}
                        </span>
                        <span className="today-group-count">{`${done}/${total}`}</span>
                      </span>
                    </h2>
                    {currentTask ? (
                      <p className="today-equipment-current">
                        <span className="today-equipment-current-label">{currentLabel}</span>
                        {[titleOf(currentTask), currentTask.assigneeName, currentTask.targetTitle]
                          .filter(Boolean)
                          .join(" · ")}
                        {currentQueue}
                      </p>
                    ) : null}
                    {tasks.length === 0 ? (
                      <p className="today-equipment-idle">
                        <span className="today-equipment-idle-dot" aria-hidden="true" />
                        空闲
                      </p>
                    ) : (
                      <div className="today-list today-equipment-list">
                        {tasks.map((task) => {
                          const taskKey = task.itemId || `${task.entryId}:${task.order}`
                          const isCurrent = (status === "occupied" || status === "in_use") && currentKey === taskKey
                          const taskStarted = Boolean(task.startedAt || task.startedBy || task.started)
                          return (
                            <button
                              key={taskKey}
                              type="button"
                              className={isCurrent ? "row-btn today-equipment-task is-current" : "row-btn today-equipment-task"}
                              onClick={() => onOpen(task.entryId)}
                            >
                              <span className="today-equipment-order" aria-label={`顺序 ${task.order}`}>
                                {task.order ?? "·"}
                              </span>
                              <span className="today-equipment-body">
                                <span className="today-equipment-patient">{titleOf(task)}</span>
                                {task.targetTitle ? <span className="today-equipment-target">{task.targetTitle}</span> : null}
                                <span className="today-equipment-summary">{task.equipmentSummary || title}</span>
                                {task.linkedTargetTitles?.length ? (
                                  <span className="today-equipment-linked">{task.linkedTargetTitles.join("、")}</span>
                                ) : null}
                              </span>
                              <span className="today-equipment-status">
                                <span className={task.assigneeName ? "today-equipment-assignee" : "today-equipment-assignee is-unassigned"}>
                                  {task.assigneeName || "未派"}
                                </span>
                                <span className={task.done ? "today-equipment-state is-done" : taskStarted ? "today-equipment-state is-in-use" : "today-equipment-state"}>
                                  {task.done ? "已完成" : taskStarted ? "使用中" : "未完成"}
                                </span>
                              </span>
                            </button>
                          )
                        })}
                      </div>
                    )}
                  </section>
                )
              })
            )
          ) : mineOnly && myTasks !== null ? (
            <section className="today-my-queue" aria-label="我的任务">
              {myOpenTasks.length ? (
                <div className="todo-progress">
                  <span>今日进度</span>
                  <progress aria-label="我的完成进度" value={myCompletedCount} max={myTasks.length} />
                  <span>已完成 {myCompletedCount}/{myTasks.length}</span>
                </div>
              ) : null}
              {/* 保存期间队列共用一把写锁：其他按钮明确禁用，并说清在等什么。 */}
              {busyTaskId ? <p className="today-my-saving" role="status">{`${pendingActionText[busyAction] || pendingActionText.save}，其他操作稍候…`}</p> : null}
              {myOpenTasks.length ? (
                <div className="today-my-list">
                  {myOpenTasks.map((task, myIndex) => {
                    const key = myTaskKey(task)
                    const busy = busyTaskId === key
                    const locked = Boolean(busyTaskId) && !busy
                    const inUse = Boolean(task.startedAt)
                    // 当前项按「第一个真正可执行的任务」算：使用中设备出问题后，
                    // 后面那条可执行任务也会自动展开，而不是永远压在摘要里。
                    const isCurrent = myIndex === firstExecutableIndex
                    // 默认只完整展开「当前可执行项 + 使用中的设备项」；后续任务压成一行摘要，
                    // 点开再看完整内容，避免整屏执行卡造成的长滚动。
                    if (!isCurrent && !inUse && !expandedKeys.has(key)) {
                      const reminder = sideReminder(task)
                      return (
                        <button
                          key={key}
                          type="button"
                          className="row-btn today-my-later"
                          data-item={task.itemId}
                          aria-expanded={false}
                          onClick={() => setExpandedKeys((current) => new Set(current).add(key))}
                        >
                          <span className="today-my-later-order">{myIndex + 1}</span>
                          <span className="today-my-later-body">
                            <span className="today-my-later-heading">
                              <strong>{titleOf(task)}</strong>
                              <span className="today-my-later-target">{task.targetTitle}</span>
                            </span>
                            {task.equipmentSummary ? <span className="today-my-later-target">{task.equipmentSummary}</span> : null}
                            {reminder ? <span className="today-my-later-safety">{reminder}</span> : null}
                            {task.todayLine ? <span className="today-my-later-safety">{task.todayLine}</span> : null}
                            {task.caution ? <span className="today-my-later-safety">{`特别交代：${task.caution}`}</span> : null}
                            {task.note ? <span className="today-my-later-safety">{`患者提醒：${task.note}`}</span> : null}
                            {task.reason && (task.reason !== "现在可以做" || task.canExecute === false) ? (
                              <span className="today-my-later-reason">{task.reason}</span>
                            ) : null}
                          </span>
                          <Icon name="next" size={16} />
                        </button>
                      )
                    }
                    return (
                      <div key={key} className="today-my-expanded">
                        <ExecutionCard
                          task={task}
                          current={isCurrent}
                          busy={busy}
                          busyAction={busy ? busyAction : null}
                          locked={locked}
                          problem={feedbackDrafts[key]}
                          onProblemChange={(value) => setFeedbackDrafts((current) => ({ ...current, [key]: value }))}
                          onCollapse={!isCurrent && !inUse ? () => setExpandedKeys((current) => {
                            const next = new Set(current)
                            next.delete(key)
                            return next
                          }) : undefined}
                          onOpen={() => onOpen(task.entryId)}
                          onPatch={(patch) => patchMyTask(task, patch)}
                        />
                      </div>
                    )
                  })}
                </div>
              ) : (
                <div className="today-empty">
                  <EmptyPlan complete={myCompletedCount > 0} />
                  <p>{myTasks.length ? "我的任务都完成了" : multi ? "今天还没有派给你的任务" : "今天还没有任务"}</p>
                  {myCompletedCount ? <span>{`已完成 ${myCompletedCount} 项`}</span> : null}
                  <button type="button" className="today-gear" onClick={() => selectTodayView("all")}>查看全部患者</button>
                </div>
              )}
            </section>
          ) : staffView ? (
            <div className="team-overview">
              {byStaff.filter((group) => group.total).map((group) => {
                const open = Number.isFinite(group.open)
                  ? group.open
                  : Math.max(0, Number(group.total || 0) - Number(group.done || 0))
                return (
                  <section key={group.staffId || "none"} className="today-group">
                    <h2 className="today-group-title today-staff-title">
                      <span>{group.name}</span>
                      <span className="today-staff-meta">
                        <span className="today-group-count">
                          {`${group.done}/${group.total}`}
                          {group.minutes ? ` · 剩约${group.minutes}分钟` : ""}
                        </span>
                        {staffCount > 1 && group.staffId && open > 0 ? (
                          <button
                            type="button"
                            className="today-handoff-btn"
                            onClick={() => setHandoffGroup(group)}
                          >
                            {`移交 ${open} 项`}
                          </button>
                        ) : null}
                      </span>
                    </h2>
                    <div className="today-list">
                      {group.patients.map((row) => (
                        <button
                          key={row.entryId}
                          type="button"
                          className="row-btn today-row"
                          onClick={() => onOpen(row.entryId)}
                        >
                          <span className="today-name">{titleOf(row)}</span>
                          <span className="today-count">{`${row.done}/${row.total}`}</span>
                        </button>
                      ))}
                    </div>
                  </section>
                )
              })}
              {availableStaff.map((person) => (
                <div className="today-group-title" key={person.id}>
                  <span>{person.name}</span><span className="today-group-count">空闲</span>
                </div>
              ))}
            </div>
          ) : (
            <div className="today-list today-patient-list">
              {today.length ? (
                <div className="today-summary">
                  <span>{today.length} 位患者</span>
                  <span>{total && done === total && today.every((entry) => entry.total) ? "今日已全部完成" : `${total - done} 项待做`}</span>
                </div>
              ) : null}
              {today.length >= 8 || todayQuery ? (
                <input
                  className="today-search today-filter"
                  type="search"
                  value={todayQuery}
                  placeholder="搜今天的病人，可输编号或拼音首字母"
                  aria-label="搜今天的病人"
                  onChange={(event) => setTodayQuery(event.target.value)}
                />
              ) : null}
              {filteredToday.length === 0 ? (
                <div className="today-empty">
                  {!todayQuery.trim() ? <EmptyPlan /> : null}
                  <p>{todayQuery.trim() ? "没搜到这位病人" : mineOnly ? "还没有派给你的项" : "今天还没有病人"}</p>
                  {todayQuery.trim() ? (
                    <button type="button" className="secondary today-clear-search" onClick={() => setTodayQuery("")}>
                      清除搜索
                    </button>
                  ) : !mineOnly ? <span>点下方「安排」新建患者或安排复诊</span> : null}
                </div>
              ) : filteredToday.map((entry) => {
                // 单人治疗室在「全部」里仍直接显示行内完成：所有项都算自己的。
                const inline = mineOnly || !multi
                const showComplete = inline && entry.mineNextId
                const detail = [
                  entry.conditionNames?.filter((name) => name !== "新病症").join("、"),
                  showComplete && entry.mineNextName && `当前：${entry.mineNextName}`,
                ].filter(Boolean).join(" · ")
                return (
                  <div key={entry.id} className="today-row-wrap">
                    <button
                      type="button"
                      className={`row-btn today-row${entry.firstProblemItemId ? " dispatch-review" : ""}`}
                      onClick={() => onOpen(todayByPatient.get(entry.patientId)?.id || entry.id, undefined, entry.firstProblemItemId || undefined)}
                    >
                      <span className="today-patient-heading">
                        <span className="today-name">{titleOf(entry)}</span>
                        {entry.visitCount > 1 ? <span className="today-visit">{`第${entry.visitCount}次`}</span> : null}
                      </span>
                      <span className={`today-count${entry.total && entry.total === entry.doneCount ? " is-done" : ""}`}>
                        {!entry.total ? "点人体开单" : inline ? `${entry.mineDone}/${entry.mineTotal}` : `${entry.doneCount}/${entry.total}`}
                      </span>
                      {showComplete ? null : <Icon name="next" size={17} />}
                      {detail ? <span className="today-conditions">{detail}</span> : null}
                      {entry.needsReview ? <span className="today-note today-review"><Icon name="flag" size={15} /> {entry.needsReview} 项反馈待处理</span> : null}
                      {entry.note ? <span className="today-note">提醒：{entry.note}</span> : null}
                      {showComplete && entry.mineNextTodayLine ? (
                        <span className="today-today-line">{entry.mineNextTodayLine}</span>
                      ) : null}
                    </button>
                    {showComplete ? (
                      <button
                        type="button"
                        className="today-complete"
                        disabled={Boolean(busyEntryId)}
                        onClick={() => completeMine(entry)}
                      >
                        {busyEntryId === entry.id ? "正在完成…" : "完成"}
                      </button>
                    ) : null}
                  </div>
                )
              })}
            </div>
          )}
        </div>
      </div>
      {undoBar || (rememberHint && !mineOnly ? (
        <div className="today-remember" role="status">
          <span>{`${rememberHint.patientName}的改动只记在今天`}</span>
          <span className="today-remember-actions">
            <button type="button" className="today-gear" disabled={pending} onClick={rememberCondition}>也记回病症</button>
            <button type="button" className="today-gear" onClick={() => onRememberDone?.()}>不用</button>
          </span>
        </div>
      ) : null)}
      {!mineOnly ? (
        <footer className="dispatch-today">
          {staffCount > 1 && !staffView ? (
            <button className="team-load" type="button" onClick={() => selectTodayView("staff")} aria-label="按人查看剩余工作量">
              <Icon name="team" />团队 · {staffCount} 人
            </button>
          ) : (
            <button className="team-invite" type="button" aria-haspopup="dialog" onClick={() => { setError(""); setAddingStaff(true) }}>
              <Icon name="invite" />添加实习生
            </button>
          )}
          <button className="primary" type="button" aria-haspopup="dialog" aria-expanded={arrangeOpen} onClick={() => setArrangeOpen(true)}>
            <Icon name="add" size={22} />安排
          </button>
        </footer>
      ) : null}
      {addingStaff ? (
        <AccessibleSheet title="添加实习生" backdropClassName="sheet-back" className="sheet team-sheet"
          handleClassName="sheet-handle" onClose={() => { setAddingStaff(false); setError("") }}>
          <form className="stack" onSubmit={addStaff}>
            <p>添加到共用名单后，可直接派工。本机仍是{snap.me.name}。</p>
            <label className="field">实习生或治疗师姓名
              <input required maxLength={30} autoComplete="off" value={staffName} disabled={pending}
                onChange={(event) => setStaffName(event.target.value)} placeholder="输入对方的名字" />
            </label>
            <p>对方用手机打开本站，选择自己的名字，即可在「我的任务」接单。</p>
            {error ? <p className="error" role="alert">{error}</p> : null}
            <button type="submit" className="primary" disabled={pending || !staffName.trim()}>{pending ? "添加中…" : "添加到名单"}</button>
            <button type="button" className="today-gear" onClick={() => { setAddingStaff(false); setError("") }}>取消</button>
          </form>
        </AccessibleSheet>
      ) : null}
      {moreOpen ? (
        <AccessibleSheet
          title="更多"
          backdropClassName="sheet-back"
          className="sheet today-home-options"
          handleClassName="sheet-handle"
          onClose={() => setMoreOpen(false)}
        >
          {staffCount > 1 ? (
            <button type="button" className="row-btn" aria-pressed={staffView} onClick={() => selectTodayView("staff")}>按人</button>
          ) : null}
          <button type="button" className="row-btn" aria-pressed={equipmentView} onClick={() => selectTodayView("equipment")}>按设备</button>
          {canPrint ? (
            <button type="button" className="row-btn" onClick={() => {
              setMoreOpen(false)
              window.print()
            }}>打印</button>
          ) : null}
          <button type="button" className="today-gear" onClick={() => setMoreOpen(false)}>收起</button>
        </AccessibleSheet>
      ) : null}
      <ArrangeSheet
        snap={snap}
        hidden={!arrangeOpen}
        onClose={() => setArrangeOpen(false)}
        onSnap={onSnap}
        onOpen={onOpen}
        onAction={handleArrangeAction}
        onReconcile={onRefresh}
      />
      {handoffGroup ? (
        <TodayHandoffSheet
          snap={snap}
          group={handoffGroup}
          onClose={() => setHandoffGroup(null)}
          onSnap={onSnap}
          onDone={finishHandoff}
        />
      ) : null}
      {settings ? (
        <SettingsSheet
          snap={snap}
          pending={pending}
          error={error}
          run={run}
          onRefresh={onRefresh}
          onClose={() => setSettings(false)}
        />
      ) : null}
    </main>
  )
}
