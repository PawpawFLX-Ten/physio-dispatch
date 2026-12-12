import { useRef, useState } from "react"
import { instructionFields, sideReminder } from "@shared/workflow.js"
import { LocationTool } from "../TeachingSheet.jsx"

const teachingFields = [
  ["rationale", "为什么做", "这一步的目的", 500, 2],
  ["position", "体位", "如何摆位", 120],
  ["instructions", "操作要点", "步骤与完成标准", 1000, 3],
  ["demoUrl", "示范链接（HTTPS）", "https://…", 1000],
  ["caution", "特别交代", "注意事项、何时暂停", 500, 2],
]

// 操作说明草稿由父层按项目保管：误关项目卡不丢，重开继续。
// 草稿同时保存「打开时的基线」：别人中途改了说明，重开也还能提示冲突，不会静默覆盖。
export function InstructionsEditor({ item, pending, onSave, draft, onDraftChange, expanded = false }) {
  const [values, setValues] = useState(() => ({ ...instructionFields(item), ...(draft?.values || {}) }))
  const [baseline, setBaseline] = useState(() => draft?.base || instructionFields(item))
  const [saved, setSaved] = useState(false)
  const [resumeDraft] = useState(Boolean(draft))
  const latest = instructionFields(item)
  const conflict = JSON.stringify(latest) !== JSON.stringify(baseline)
  const dirty = JSON.stringify(values) !== JSON.stringify(baseline)
  const reminder = sideReminder({ side: item.side, ...values })
  const status = item.problem ? "有反馈" : conflict ? "有更新" : reminder ? "核对侧别"
    : dirty ? "草稿" : Object.values(latest).some(Boolean) ? "已填写" : ""
  // 保存请求期间继续输入时，成功后不能把后来打的字当成已保存清掉草稿。
  const valuesRef = useRef(values)
  valuesRef.current = values
  function changeValues(next) {
    setSaved(false)
    setValues(next)
    onDraftChange?.({ values: next, base: baseline })
  }
  async function save(submitted) {
    if (pending || conflict) return false
    const before = values
    const ok = await onSave({ ...submitted, expectedInstructions: baseline })
    if (!ok) return false
    const base = instructionFields(submitted)
    setBaseline(base)
    // 保存期间又改了：保留新草稿（基线换成刚保存的版本），不清空。
    if (valuesRef.current === before) {
      setSaved(true)
      setValues(base)
      onDraftChange?.(null)
    } else {
      onDraftChange?.({ values: valuesRef.current, base })
    }
    return true
  }

  function loadLatest() {
    if (dirty && !window.confirm("载入最新说明会替换本框未保存的文字，继续？")) return
    setValues(latest)
    setBaseline(latest)
    setSaved(false)
    onDraftChange?.(null)
  }

  return (
    <details className="patient-instructions-details patient-teaching" open={Boolean(item.problem) || resumeDraft || expanded}>
      <summary>
        <span>带教 · 操作说明</span>
        {status ? <small className={item.problem || reminder || conflict ? "error" : ""}>{status}</small> : null}
      </summary>
      <form className="instruction-editor" onSubmit={(event) => { event.preventDefault(); save(values) }}>
        {item.problem ? (
          <div className="error">
            <p>执行者反馈：{item.problem}</p>
            {item.problemView ? <div className="location-controls"><LocationTool title="查看疑问位置" task={item} view={item.problemView} feedback /></div> : null}
            <button type="button" className="secondary" disabled={pending} onClick={() => onSave({ problem: "" })}>
              已处理，恢复执行
            </button>
          </div>
        ) : null}
        {conflict ? (
          <div className="error">
            <p>其他人更新了说明，请载入最新说明后再保存。</p>
            <button type="button" className="secondary" disabled={pending} onClick={loadLatest}>载入最新说明</button>
          </div>
        ) : null}
        <p className="muted">给执行者看，存为模板后可复用。</p>
        <div className="location-controls">
          <LocationTool
            title={values.teachingView ? "调整人体标注" : "在人体上标位置"}
            task={item} view={values.teachingView} pending={pending || conflict}
            onSave={(teachingView) => save({ ...values, teachingView })}
          />
          {values.teachingView ? (
            <button type="button" disabled={pending || conflict} onClick={() => changeValues({ ...values, teachingView: null })}>
              移除标注
            </button>
          ) : null}
        </div>
        {teachingFields.map(([key, label, placeholder, maxLength, rows]) => {
          const props = {
            value: values[key], placeholder, maxLength,
            onChange: (event) => changeValues({ ...values, [key]: event.target.value }),
          }
          return (
            <label key={key} className="field">
              {label}
              {rows ? <textarea rows={rows} {...props} /> : <input type={key === "demoUrl" ? "url" : "text"} {...props} />}
            </label>
          )
        })}
        {reminder ? <p className="error" role="status">{reminder}</p> : null}
        <button type="submit" className="primary" disabled={pending || conflict}>
          {saved && !conflict ? "说明已保存" : "保存操作说明"}
        </button>
      </form>
    </details>
  )
}

export function WorkflowControls({ entry, pending, onSave }) {
  return (
    <form className="instruction-editor" onSubmit={(event) => {
      event.preventDefault()
      onSave({ bedLabel: new FormData(event.currentTarget).get("bedLabel") })
    }}>
      <h3>执行安排</h3>
      <label className="workflow-check"><input type="checkbox" checked={entry.sequential} disabled={pending} onChange={(event) => onSave({ sequential: event.target.checked })} />按顺序执行（前一步完成后再做下一步）</label>
      <label className="field">床位 / 现场位置<input name="bedLabel" defaultValue={entry.bedLabel} maxLength={60} placeholder="例如 3 号床" /></label>
      <button type="submit" className="secondary" disabled={pending}>保存位置</button>
    </form>
  )
}
