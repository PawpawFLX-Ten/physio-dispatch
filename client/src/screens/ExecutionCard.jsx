import { useLayoutEffect, useRef, useState } from "react"
import { directionLabel, doseLabel, techniqueLabel } from "@shared/catalog.js"
import { patientTitle } from "@shared/patients.js"

function textOf(value) {
  return typeof value === "string" ? value.trim() : ""
}

// 手法、方向、剂量沿用原来的一行；缺的不占位。器械仍显示原有摘要。
function executionDetail(task) {
  const equipment = task.technique === "equipment" || Boolean(task.equipmentTypeId)
  if (equipment) return textOf(task.equipmentSummary) || textOf(doseLabel("equipment", task.dose))
  return [techniqueLabel(task.technique), directionLabel(task.direction), doseLabel(task.technique, task.dose)]
    .filter((part) => typeof part === "string" && part.trim())
    .join(" · ")
}

function contentExceedsTwoLines(node) {
  const style = getComputedStyle(node)
  const width = node.clientWidth
  if (!width) return null
  let lineHeight = Number.parseFloat(style.lineHeight)
  if (!Number.isFinite(lineHeight) || lineHeight <= 0) {
    const fontSize = Number.parseFloat(style.fontSize) || 16
    lineHeight = fontSize * 1.6
  }
  const probe = document.createElement("div")
  probe.textContent = node.textContent
  probe.style.position = "fixed"
  probe.style.left = "0"
  probe.style.top = "0"
  probe.style.visibility = "hidden"
  probe.style.pointerEvents = "none"
  probe.style.boxSizing = "border-box"
  probe.style.width = `${width}px`
  probe.style.margin = "0"
  probe.style.padding = "0"
  probe.style.border = "0"
  probe.style.font = style.font
  probe.style.letterSpacing = style.letterSpacing
  probe.style.lineHeight = `${lineHeight}px`
  probe.style.whiteSpace = "pre-wrap"
  probe.style.overflowWrap = "anywhere"
  probe.style.wordBreak = style.wordBreak
  document.body.appendChild(probe)
  try {
    return probe.scrollHeight > lineHeight * 2.5
  } finally {
    probe.remove()
  }
}

function ExecutionInstructions({ text }) {
  const ref = useRef(null)
  const [overflows, setOverflows] = useState(false)
  const [expanded, setExpanded] = useState(false)
  const clamped = overflows && !expanded

  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return undefined
    const measure = () => {
      const tooLong = contentExceedsTwoLines(node)
      if (tooLong === null) return
      setOverflows((current) => (current === tooLong ? current : tooLong))
    }
    measure()
    if (typeof ResizeObserver === "undefined") return undefined
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [text, clamped])

  const copy = (
    <span ref={ref} className={`execution-instructions${clamped ? " is-clamped" : ""}`}>{text}</span>
  )
  if (!overflows) return <p className="execution-instructions-block">{copy}</p>
  return (
    <button
      type="button"
      className="execution-instructions-toggle"
      aria-expanded={expanded}
      onClick={() => setExpanded((open) => !open)}
    >
      {copy}
      <span className="execution-instructions-more">{expanded ? "收起" : "展开全文"}</span>
    </button>
  )
}

export function ExecutionCard({ task, current, busy, busyAction = null, locked = false, problem, onProblemChange, onOpen, onPatch }) {
  const [report, setReport] = useState(false)
  const equipment = task.technique === "equipment" || Boolean(task.equipmentTypeId)
  const started = Boolean(task.startedAt)
  const canExecute = task.canExecute !== false
  const detail = executionDetail(task)
  const position = textOf(task.position)
  const instructions = textOf(task.instructions)
  const caution = textOf(task.caution)
  const todayLine = textOf(task.todayLine)
  const note = textOf(task.note)
  const safeDemo = /^https:\/\//i.test(task.demoUrl || "")
  return (
    <article data-item={task.itemId} className={`execution-card today-my-wrap${current ? " is-current" : ""}${started ? " is-started" : ""}`}>
      <div className="execution-head">
        <p className="execution-status">{current ? "当前步骤 · " : ""}{task.reason || "待执行"}</p>
        <div className="execution-heading">
          <h3>{patientTitle(task.patientName, task.patientTag)}{task.bedLabel ? ` · ${task.bedLabel}` : ""}</h3>
          <button type="button" className="today-gear" onClick={onOpen}>查看整单</button>
        </div>
        <h2 className="execution-target">{task.targetTitle}</h2>
      </div>
      <div className="execution-body">
        {caution ? (
          <p className="execution-caution">
            <span className="execution-caution-label">特别交代</span>
            {caution}
          </p>
        ) : null}
        {todayLine ? <p className="execution-today">{todayLine}</p> : null}
        {detail ? <p className="execution-detail">{detail}</p> : null}
        {position ? <p className="execution-position"><strong>体位：</strong>{position}</p> : null}
        {instructions ? (
          <ExecutionInstructions key={instructions} text={instructions} />
        ) : (
          <p className="execution-instructions-empty">未附详细操作说明；不确定时请先联系{task.supervisorName || "主治"}。</p>
        )}
        {safeDemo ? (
          <a className="secondary execution-demo" href={task.demoUrl} target="_blank" rel="noopener noreferrer">查看主治提供的示范</a>
        ) : null}
        {note ? <p className="execution-note">患者提醒：{note}</p> : null}
        {started ? <p className="execution-started">设备使用中{task.startedByName ? ` · 最初开始：${task.startedByName}` : ""}</p> : null}
      </div>
      <div className="execution-foot">
        <div className="today-my-actions execution-actions">
          {equipment && !started ? (
            <button type="button" className="primary" disabled={busy || locked || !canExecute} onClick={() => onPatch({ started: true })}>
              {busyAction === "start" ? "正在开始…" : "开始设备"}
            </button>
          ) : null}
          <button type="button" className={equipment && !started ? "secondary" : "primary"} disabled={busy || locked || !canExecute || Boolean(equipment && !started)} onClick={() => onPatch({ done: true })}>
            {busyAction === "done" ? "正在完成…" : "完成并下一步"}
          </button>
          {started ? (
            <button type="button" className="secondary" disabled={busy || locked} onClick={() => onPatch({ started: false })}>
              {busyAction === "stop" ? "正在结束…" : "结束设备"}
            </button>
          ) : null}
          <button type="button" className="secondary" disabled={busy || locked} onClick={() => setReport(!report)}>遇到问题</button>
        </div>
        {report ? (
          <form className="execution-report" onSubmit={async (event) => {
            event.preventDefault()
            if (!problem.trim()) return
            const ok = await onPatch({ problem: problem.trim() })
            if (ok) { setReport(false); onProblemChange("") }
          }}>
            <label className="field">请联系{task.supervisorName || "主治"}并说明问题<textarea rows={2} maxLength={500} value={problem} required disabled={busy} onChange={(event) => onProblemChange(event.target.value)} /></label>
            <p className="muted">反馈后暂停此项，不会自动结束设备；如仍在使用，请先处理现场。主治在整单的项目卡中处理后恢复。</p>
            <button type="submit" className="secondary" disabled={busy || locked || !problem.trim()}>{busyAction === "problem" ? "正在反馈…" : "反馈并暂停此项"}</button>
          </form>
        ) : null}
      </div>
    </article>
  )
}
