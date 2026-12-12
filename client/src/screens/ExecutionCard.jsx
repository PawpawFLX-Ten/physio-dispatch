import { useState } from "react"
import { directionLabel, doseLabel, techniqueLabel } from "@shared/catalog.js"
import { patientTitle } from "@shared/patients.js"
import { instructionFields, sideReminder } from "@shared/workflow.js"
import { Icon } from "../components/Icon.jsx"
import { LocationTool, TeachingTools } from "./TeachingSheet.jsx"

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

export function ExecutionCard(props) {
  const { task } = props
  // 切换任务时关掉教学和反馈，反馈文字仍由队列按项目保存。
  return <ExecutionTask key={`${task.entryId}:${task.itemId || task.id || task.order}`} {...props} />
}

function ExecutionTask({ task, current, busy, busyAction = null, locked = false, problem, onProblemChange, onOpen, onPatch, onCollapse }) {
  const [report, setReport] = useState(false)
  const feedback = problem?.text || ""
  const problemView = problem?.view
  const equipment = task.technique === "equipment" || Boolean(task.equipmentTypeId)
  const started = Boolean(task.startedAt)
  const paused = task.state === "review" || Boolean(task.problem)
  const canExecute = task.canExecute !== false && !paused
  const needsStart = equipment && !started
  const detail = executionDetail(task)
  const fields = instructionFields(task)
  const reminder = sideReminder(task)
  const todayLine = textOf(task.todayLine)
  const note = textOf(task.note)
  const reason = task.reason || (paused ? `需主治处理：${task.problem}` : "待执行")
  return (
    <article data-item={task.itemId} className={`execution-card today-my-wrap${current ? " is-current" : ""}${started ? " is-started" : ""}`}>
      <div className="execution-head">
        <div className="execution-heading">
          <h3>
            <button type="button" className="execution-patient" title="查看整单" onClick={onOpen}>
              {patientTitle(task.patientName, task.patientTag || task.patientCode)}
            </button>
          </h3>
          {task.bedLabel ? <span className="execution-bed">{task.bedLabel}</span> : null}
          {task.stepNumber > 0 && task.stepCount > 0 ? (
            <span className="execution-step">第 {task.stepNumber}/{task.stepCount} 步</span>
          ) : null}
          {onCollapse ? <button type="button" className="today-gear execution-collapse" onClick={onCollapse} aria-expanded="true">收起</button> : null}
        </div>
        <div className="execution-status">
          {started ? (
            <span className="execution-started">设备使用中{task.startedByName ? ` · 最初开始：${task.startedByName}` : ""}</span>
          ) : null}
          {(started && reason === "使用中") || (current && !equipment && canExecute && reason === "现在可以做") ? null : (
            <span className={paused ? "execution-paused" : ""}>{paused ? "已暂停 · " : ""}{reason}</span>
          )}
        </div>
      </div>
      <div className="execution-body">
        <h2 className="execution-target">{task.targetTitle}</h2>
        {detail ? <p className="execution-detail">{detail}</p> : null}
        {fields.position ? <p className="execution-position"><strong>体位：</strong>{fields.position}</p> : null}
      </div>
      {fields.caution || reminder || todayLine || note ? (
        <div className="execution-notices">
          {reminder ? <p className="execution-reminder">{reminder}</p> : null}
          {fields.caution ? <p className="execution-caution">特别交代：{fields.caution}</p> : null}
          {todayLine ? <p className="execution-today">{todayLine}</p> : null}
          {note ? <p className="execution-note">患者提醒：{note}</p> : null}
        </div>
      ) : null}
      <TeachingTools task={task} fields={fields} reminder={reminder} />
      <div className="execution-foot">
        <div className={`today-my-actions execution-actions${equipment || started ? " has-device" : ""}`}>
          {needsStart ? (
            <button type="button" className="primary" disabled={busy || locked || !canExecute} onClick={() => onPatch({ started: true })}>
              {busyAction === "start" ? "正在开始…" : "开始设备"}
            </button>
          ) : null}
          <button type="button" className={needsStart ? "secondary" : "primary"} disabled={busy || locked || !canExecute || needsStart} onClick={() => onPatch({ done: true })}>
            {busyAction === "done" ? "正在完成…" : <><Icon name="check" size={19} />完成并下一步</>}
          </button>
          {started ? (
            <button type="button" className="secondary" disabled={busy || locked} onClick={() => onPatch({ started: false })}>
              {busyAction === "stop" ? "正在结束…" : "结束设备"}
            </button>
          ) : null}
          <button type="button" className="secondary" aria-expanded={report} disabled={busy || locked} onClick={() => setReport(!report)}><Icon name="flag" size={17} />遇到问题</button>
        </div>
        {report ? (
          <form className="execution-report" onSubmit={async (event) => {
            event.preventDefault()
            if (busy || locked || !feedback.trim()) return
            const ok = await onPatch({ problem: feedback.trim(), problemView })
            if (ok) { setReport(false); onProblemChange(null) }
          }}>
            <label className="field">请联系{task.supervisorName || "主治"}并说明问题<textarea rows={2} maxLength={500} value={feedback} required disabled={busy || locked} onChange={(event) => onProblemChange({ text: event.target.value, view: problemView })} /></label>
            <div className="location-controls">
              <LocationTool
                title={problemView ? "已附位置 · 调整" : "标出疑问位置"} task={task}
                view={problemView || (task.teachingView && { ...task.teachingView, point: null, end: null })}
                feedback pending={busy || locked} onSave={(view) => onProblemChange({ text: feedback, view })}
              />
              {problemView ? <button type="button" onClick={() => onProblemChange({ text: feedback })}>移除位置</button> : null}
            </div>
            <p className="muted">反馈后暂停此项，主治处理后恢复。{started ? "设备不会自动结束，请先处理现场。" : ""}</p>
            <button type="submit" className="secondary" disabled={busy || locked || !feedback.trim()}>{busyAction === "problem" ? "正在反馈…" : "反馈并暂停此项"}</button>
          </form>
        ) : null}
      </div>
    </article>
  )
}
