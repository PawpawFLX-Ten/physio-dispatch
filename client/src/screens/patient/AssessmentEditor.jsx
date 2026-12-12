import { useState } from "react"
import { targetTitle } from "@shared/catalog.js"
import { markKey } from "@shared/body-marks.js"
import { assessmentSpotOf, SPOT_RANGES } from "@shared/body-notes.js"
import { PainAndLimits } from "./TodayMark.jsx"
import { SpotPicker } from "./BodyBatch.jsx"
import { Notice, Sheet } from "./ui.jsx"

const fields = [["findings", "检查发现"], ["pending", "待确认"]]

function spotTitle(spot) {
  return [targetTitle(spot.targetId, spot.side), spot.pain != null && `疼 ${spot.pain}`, spot.range, ...spot.limits].filter(Boolean).join(" · ")
}

function SpotText({ spot }) {
  return (
    <span className="spot-text">
      <strong>{spotTitle(spot)}</strong>
      {fields.map(([key, label]) => spot[key] ? <span key={key}>{label}：{spot[key]}</span> : null)}
    </span>
  )
}

export function AssessmentMap({ entry, day, onDay, spots, onPick, onNotes }) {
  const history = entry.history.filter((visit) => !visit.isToday && visit.assessment?.spots?.length)
  return (
    <div className="assessment-map">
      <div className="body-batch-heading">
        {history.length ? (
          <select aria-label="查看评估日期" value={day} onChange={(e) => onDay(e.target.value)}>
            <option value="">本次评估</option>
            {history.map((visit) => <option key={visit.day} value={visit.day}>{visit.day}</option>)}
          </select>
        ) : <strong>本次评估</strong>}
        {!day ? <SpotPicker onPick={onPick} /> : null}
        <button type="button" onClick={day ? () => onDay("") : onNotes}>{day ? "回本次" : "整单笔记"}</button>
      </div>
      <p>{day ? "历史记录 · 只读" : "点人体记录检查结果，可标多处。仅留在本次就诊。"}</p>
      {spots.map((spot) => (
        <button className="row-btn" type="button" key={markKey(spot.targetId, spot.side)} onClick={() => onPick(spot.targetId, spot.side)}>
          <SpotText spot={spot} />
        </button>
      ))}
    </div>
  )
}

export function SpotEditor({ entry, target, day, pending, onClose, onSave, notice }) {
  const matches = (row) => row.targetId === target.targetId && row.side === target.side
  const current = entry.assessment?.spots?.find(matches)
  const [version, setVersion] = useState(entry.version)
  const [pain, setPain] = useState(current?.pain ?? null)
  const [limits, setLimits] = useState(current?.limits || [])
  const [range, setRange] = useState(current?.range || "")
  const [findings, setFindings] = useState(current?.findings || "")
  const [question, setQuestion] = useState(current?.pending || "")
  const conflict = version !== entry.version
  const draft = { ...target, pain, limits, range, findings, pending: question }
  const previous = entry.history.flatMap((visit) => {
    const spot = !visit.isToday && visit.assessment?.spots?.find(matches)
    return spot ? [{ day: visit.day, spot }] : []
  })
  return (
    <Sheet title={`${targetTitle(target.targetId, target.side)} · 评估`} onClose={onClose}>
      <Notice notice={notice} />
      {day ? (
        <div className="spot-history">{day}{previous.filter((row) => row.day === day).map((row) => <SpotText key={row.day} spot={row.spot} />)}</div>
      ) : (
        <form className="today-mark" onSubmit={(event) => {
          event.preventDefault()
          if (!pending && !conflict && assessmentSpotOf(draft)) onSave(draft, version)
        }}>
          {conflict ? (
            <div className="patient-assessment-review">
              <p>本次记录已更新，请对照最新记录核对草稿。</p>
              {current ? <SpotText spot={current} /> : <p>此处暂无记录</p>}
              <button type="button" className="secondary" onClick={() => setVersion(entry.version)}>已核对，继续编辑</button>
            </div>
          ) : null}
          {previous.length ? (
            <details className="spot-history">
              <summary>同一部位 · 上次 {previous[0].day}{previous[0].spot.pain != null ? ` · 疼 ${previous[0].spot.pain}` : ""}</summary>
              {previous.map((row) => <div key={row.day}>{row.day}<SpotText spot={row.spot} /></div>)}
            </details>
          ) : null}
          <PainAndLimits title="疼痛与限制" pain={pain} setPain={setPain} limits={limits} setLimits={setLimits} pending={pending} />
          <div className="today-mark-limits" role="group" aria-label="范围">
            {SPOT_RANGES.map((label) => <button key={label} type="button" disabled={pending} aria-pressed={range === label}
              className={range === label ? "is-on" : ""} onClick={() => setRange(range === label ? "" : label)}>{label}</button>)}
          </div>
          <label className="field">检查发现<textarea rows={2} maxLength={500} disabled={pending} value={findings} onChange={(event) => setFindings(event.target.value)} /></label>
          <label className="field">待确认<textarea rows={2} maxLength={500} disabled={pending} value={question} onChange={(event) => setQuestion(event.target.value)} /></label>
          <button className="primary" type="submit" disabled={pending || conflict || !assessmentSpotOf(draft)}>保存此处评估</button>
          {current ? <button className="secondary" type="button" disabled={pending || conflict} onClick={() => {
            if (window.confirm("清除此处的本次评估？")) onSave({ ...target, findings: "", pending: "", pain: null, range: "", limits: [] }, version)
          }}>清除此处评估</button> : null}
        </form>
      )}
      <button type="button" className="secondary" onClick={onClose}>收起</button>
    </Sheet>
  )
}

export function AssessmentText({ assessment }) {
  if (!assessment) return <p className="muted">未填写评估笔记</p>
  return (
    <div className="patient-assessment-text">
      {assessment.spots?.map((spot) => <SpotText key={markKey(spot.targetId, spot.side)} spot={spot} />)}
      {fields.map(([key, label]) => assessment[key] ? (
        <p key={key}><strong>{label}：</strong>{assessment[key]}</p>
      ) : null)}
    </div>
  )
}

export function AssessmentEditor({ entry, pending, draft, onDraftChange, onReview, onSave }) {
  // 第一次输入后锁定当时的单据版本；同步刷新和重开弹层都不能把草稿自动升到新版本。
  const [editing, setEditing] = useState(draft)
  const latest = entry.assessment || { findings: "", pending: "" }
  const values = editing?.values ?? latest
  const expectedVersion = editing?.expectedVersion ?? entry.version
  const conflict = expectedVersion !== entry.version

  function update(next, version = expectedVersion) {
    const changed = fields.some(([key]) => next[key] !== latest[key])
    const nextDraft = changed ? { values: next, expectedVersion: version } : null
    setEditing(nextDraft)
    onDraftChange(nextDraft)
  }

  return (
    <form className="stack patient-assessment" onSubmit={(event) => {
      event.preventDefault()
      if (editing && !pending && !conflict) onSave(values, expectedVersion)
    }}>
      <p className="muted">仅属本次记录，不派给执行者。共享身份可见。</p>
      {conflict ? (
        <div className="patient-assessment-review">
          <p role="status">本次记录已更新。请对照最新笔记核对下方草稿。</p>
          <AssessmentText assessment={entry.assessment} />
          <button type="button" className="secondary" disabled={pending} onClick={() => {
            update(values, entry.version)
            onReview()
          }}>已核对，继续编辑草稿</button>
          <button type="button" className="secondary" disabled={pending} onClick={() => {
            if (!window.confirm("载入最新笔记会替换未保存的草稿，继续？")) return
            update(latest, entry.version)
            onReview()
          }}>载入最新笔记</button>
        </div>
      ) : null}
      {fields.map(([key, label]) => (
        <label className="field" key={key}>
          {label}
          <textarea
            value={values[key]}
            rows={3}
            maxLength={500}
            disabled={pending}
            onChange={(event) => update({ ...values, [key]: event.target.value })}
          />
        </label>
      ))}
      <button className="primary" type="submit" disabled={pending || conflict || !editing}>保存评估笔记</button>
    </form>
  )
}
