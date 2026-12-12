import { useState } from "react"

const fields = [["findings", "检查发现"], ["pending", "待确认"]]

export function AssessmentText({ assessment }) {
  if (!assessment) return <p className="muted">未填写评估笔记</p>
  return (
    <div className="patient-assessment-text">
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
