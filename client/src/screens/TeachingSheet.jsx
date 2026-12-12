import { lazy, Suspense, useRef, useState } from "react"
import { highlightTargets } from "@shared/body-marks.js"
import { directionLabel, hasSides, targetById, targetTitle } from "@shared/catalog.js"
import { bodyViewOf } from "@shared/body-notes.js"
import { sideReminder } from "@shared/workflow.js"
import { useBackLayer } from "../back-layer.js"
import { AccessibleSheet } from "../components/AccessibleSheet.jsx"
import { Icon } from "../components/Icon.jsx"
import { ErrorBoundary } from "../ErrorBoundary.jsx"

function demoLink(value) {
  if (!value) return ""
  try {
    const url = new URL(value)
    return url.protocol === "https:" ? url.href : ""
  } catch {
    return ""
  }
}

function LocationModel({ task, linked, ...props }) {
  // 分包失败后重试时也重建 lazy，避开上次缓存的拒绝结果，不重载任务页。
  const [BodyStage] = useState(() => lazy(() =>
    import("./BodyStage.jsx").then((module) => ({ default: module.BodyStage })),
  ))
  return (
    <Suspense fallback={<p className="execution-model-status" role="status">正在加载人体…</p>}>
      <BodyStage
        readOnly
        chiefSiteId={task.targetId}
        chiefSide={task.side}
        items={linked}
        highlightTargets={[task, ...linked]}
        {...props}
      />
    </Suspense>
  )
}

function LocationView({ task, view, onSave, feedback, onClose, pending }) {
  const [attempt, setAttempt] = useState(0)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState("")
  const [pin, setPin] = useState(view?.point ? { point: view.point, end: view.end } : null)
  const pose = useRef(null)
  const reminder = sideReminder(task)
  const linked = highlightTargets(task).filter((row) =>
    targetById(row.targetId) && (row.targetId !== task.targetId || row.side !== task.side),
  )
  function mark(point) {
    if (!point) return setError("请点人体上的位置")
    setError("")
    setPin((old) => !feedback && old?.point && !old.end ? { ...old, end: point } : { point })
  }
  async function save() {
    if (pending || !pose.current) return
    const draft = bodyViewOf({ ...pose.current, ...pin, targetId: task.targetId, side: task.side }, task)
    if (!draft) return setError("请重新核对部位和侧别")
    const ok = await onSave(draft)
    if (ok === false) return setError("未保存，请关闭定位并核对最新项目")
    onClose()
  }
  return (
    <>
      <div className="location-caption">
        <p className="execution-model-target">{targetTitle(task.targetId, task.side)}</p>
        {task.direction && task.technique !== "equipment" ? <span>{directionLabel(task.direction)}</span> : null}
      </div>
      {reminder ? <p className="execution-reminder">{reminder}</p> : null}
      {linked.length ? (
        <p className="execution-model-linked">关联肌肉：{linked.map((row) => targetTitle(row.targetId, row.side)).join("、")}</p>
      ) : null}
      <ErrorBoundary key={attempt} fallback={() => (
        <div className="execution-model-status" role="status">
          人体暂时不可用
          <button type="button" className="secondary" onClick={() => setAttempt((n) => n + 1)}>重试</button>
        </div>
      )}>
        <LocationModel
          task={task} linked={linked} initialView={view} annotation={pin}
          onPose={(next) => { pose.current = next; setReady(true) }}
          onPin={onSave ? mark : undefined}
        />
      </ErrorBoundary>
      {onSave ? (
        <>
          <p className="location-hint">{feedback ? "点人体标出疑问，随反馈发给主治。" : "拖动调整视角。点一下圈位置，再点一下画方向。"}</p>
          {error ? <p className="error" role="alert">{error}</p> : null}
          <div className="location-controls">
            {pin ? <button type="button" className="secondary" onClick={() => setPin(null)}>重标</button> : null}
            <button type="button" className="primary" disabled={!ready || pending || (feedback && !pin?.point)} onClick={save}>
              {feedback ? "附上位置" : "保存视角和说明"}
            </button>
          </div>
        </>
      ) : feedback ? <p className="execution-reminder">执行者反馈：{task.problem}</p> : (
        <>
          {view ? <p className="location-hint">{view.point ? "主治标注 · 复位可回到原视角" : "主治保存的视角"}</p> : null}
          {task.caution ? <p className="execution-reminder">特别交代：{task.caution}</p> : null}
          {task.position ? <p>体位：{task.position}</p> : null}
          {task.instructions ? <p className="execution-instructions">{task.instructions}</p> : null}
          {task.rationale ? <details><summary>为什么</summary><p>{task.rationale}</p></details> : null}
        </>
      )}
    </>
  )
}

function TeachingTool({ title, icon, children, disabled }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  useBackLayer(open, close)
  return (
    <>
      <button type="button" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>
        {icon ? <Icon name={icon} size={18} /> : null}{title}
      </button>
      {open ? (
        <AccessibleSheet
          portal
          title={title}
          onClose={close}
          backdropClassName="sheet-back"
          className="sheet execution-teaching"
          handleClassName="sheet-handle"
        >
          <button type="button" className="today-gear execution-close" onClick={close}><Icon name="close" /><span className="sr-only">关闭</span></button>
          <div className="execution-lesson">{typeof children === "function" ? children(close) : children}</div>
        </AccessibleSheet>
      ) : null}
    </>
  )
}

export function LocationTool({ title, task, view, onSave, feedback = false, pending = false }) {
  const target = targetById(task.targetId)
  if (!target || (onSave && hasSides(target) && !task.side)) return null
  const initial = bodyViewOf(view, task)
  return (
    <TeachingTool title={title} icon="pin" disabled={pending} key={`${task.targetId}:${task.side}`}>
      {(close) => <LocationView task={task} view={initial} onSave={onSave} feedback={feedback} onClose={close} pending={pending} />}
    </TeachingTool>
  )
}

export function TeachingTools({ task, fields, reminder }) {
  const demo = demoLink(fields.demoUrl)
  const location = targetById(task.targetId)
  if (!location && !fields.instructions && !demo && !fields.rationale) return null
  return (
    <div className="execution-tools">
      {location ? <LocationTool title="看位置" task={task} view={fields.teachingView} /> : null}
      {fields.instructions || demo ? (
        <TeachingTool title="怎么做" icon="book">
          <strong>{task.targetTitle}</strong>
          {reminder ? <p className="execution-reminder">{reminder}</p> : null}
          {fields.position ? <p>体位：{fields.position}</p> : null}
          {fields.instructions ? <p className="execution-instructions">{fields.instructions}</p> : null}
          {demo ? <a className="secondary execution-demo" href={demo} target="_blank" rel="noopener noreferrer">查看主治提供的示范</a> : null}
        </TeachingTool>
      ) : null}
      {fields.rationale ? (
        <TeachingTool title="为什么" icon="help">
          <strong>{task.targetTitle}</strong>
          {reminder ? <p className="execution-reminder">{reminder}</p> : null}
          <p className="execution-rationale">{fields.rationale}</p>
        </TeachingTool>
      ) : null}
    </div>
  )
}
