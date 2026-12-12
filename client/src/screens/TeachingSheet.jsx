import { lazy, Suspense, useState } from "react"
import { highlightTargets } from "@shared/body-marks.js"
import { targetById, targetTitle } from "@shared/catalog.js"
import { useBackLayer } from "../back-layer.js"
import { AccessibleSheet } from "../components/AccessibleSheet.jsx"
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

function LocationModel({ task, linked }) {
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
      />
    </Suspense>
  )
}

function LocationView({ task }) {
  const [attempt, setAttempt] = useState(0)
  const linked = highlightTargets(task).filter((row) =>
    targetById(row.targetId) && (row.targetId !== task.targetId || row.side !== task.side),
  )
  return (
    <>
      <p className="execution-model-target">{task.targetTitle}</p>
      {linked.length ? (
        <p className="execution-model-linked">关联肌肉：{linked.map((row) => targetTitle(row.targetId, row.side)).join("、")}</p>
      ) : null}
      <ErrorBoundary key={attempt} fallback={() => (
        <div className="execution-model-status" role="status">
          人体暂时不可用
          <button type="button" className="secondary" onClick={() => setAttempt((n) => n + 1)}>重试</button>
        </div>
      )}>
        <LocationModel task={task} linked={linked} />
      </ErrorBoundary>
    </>
  )
}

function TeachingTool({ title, children }) {
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  useBackLayer(open, close)
  return (
    <>
      <button type="button" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen(true)}>{title}</button>
      {open ? (
        <AccessibleSheet
          portal
          title={title}
          onClose={close}
          backdropClassName="sheet-back"
          className="sheet execution-teaching"
          handleClassName="sheet-handle"
        >
          <button type="button" className="today-gear execution-close" onClick={close}>关闭</button>
          <div className="execution-lesson">{children}</div>
        </AccessibleSheet>
      ) : null}
    </>
  )
}

export function TeachingTools({ task, fields, reminder }) {
  const demo = demoLink(fields.demoUrl)
  const location = targetById(task.targetId)
  if (!location && !fields.instructions && !demo && !fields.rationale) return null
  return (
    <div className="execution-tools">
      {location ? (
        <TeachingTool title="看位置">
          <LocationView task={task} />
        </TeachingTool>
      ) : null}
      {fields.instructions || demo ? (
        <TeachingTool title="怎么做">
          <strong>{task.targetTitle}</strong>
          {reminder ? <p className="execution-reminder">{reminder}</p> : null}
          {fields.position ? <p>体位：{fields.position}</p> : null}
          {fields.instructions ? <p className="execution-instructions">{fields.instructions}</p> : null}
          {demo ? <a className="secondary execution-demo" href={demo} target="_blank" rel="noopener noreferrer">查看主治提供的示范</a> : null}
        </TeachingTool>
      ) : null}
      {fields.rationale ? (
        <TeachingTool title="为什么">
          <strong>{task.targetTitle}</strong>
          {reminder ? <p className="execution-reminder">{reminder}</p> : null}
          <p className="execution-rationale">{fields.rationale}</p>
        </TeachingTool>
      ) : null}
    </div>
  )
}
