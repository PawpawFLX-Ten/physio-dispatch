import { useState } from "react"
import { TODAY_LIMITS, TODAY_NOTE_MAX } from "@shared/today-marks.js"

function stepPain(pain, dir) {
  if (dir > 0) return pain == null ? 0 : Math.min(10, pain + 1)
  if (pain == null) return null
  return pain <= 0 ? null : pain - 1
}

export function TodayMarkEditor({ mark, pending, onSave }) {
  const [pain, setPain] = useState(mark?.pain ?? null)
  const [limits, setLimits] = useState(() => (Array.isArray(mark?.limits) ? [...mark.limits] : []))
  const [note, setNote] = useState(mark?.note || "")

  function toggle(label) {
    setLimits((current) => (
      current.includes(label) ? current.filter((item) => item !== label) : [...current, label]
    ))
  }

  return (
    <div className="today-mark" data-today-mark="">
      <p className="today-mark-label">今天</p>
      <div className="today-mark-step">
        <button type="button" aria-label="疼痛减轻" disabled={pending} onClick={() => setPain((current) => stepPain(current, -1))}>−</button>
        <span className="today-pain-num" role="status" aria-label={pain == null ? "疼痛未记" : `疼痛 ${pain}`}>
          {pain == null ? "—" : pain}
        </span>
        <button type="button" aria-label="疼痛加重" disabled={pending} onClick={() => setPain((current) => stepPain(current, 1))}>+</button>
      </div>
      <div className="today-mark-limits" role="group" aria-label="今天的限制">
        {TODAY_LIMITS.map((label) => {
          const on = limits.includes(label)
          return (
            <button
              key={label}
              type="button"
              className={on ? "is-on" : undefined}
              aria-pressed={on}
              disabled={pending}
              onClick={() => toggle(label)}
            >
              {label}
            </button>
          )
        })}
      </div>
      <label className="field">
        一句话
        <input
          value={note}
          maxLength={TODAY_NOTE_MAX}
          enterKeyHint="done"
          autoComplete="off"
          disabled={pending}
          onChange={(event) => setNote(event.target.value.replace(/[\s\u3000]+/g, "").slice(0, TODAY_NOTE_MAX))}
        />
      </label>
      <button
        type="button"
        className="primary"
        disabled={pending}
        onClick={() => onSave({ pain, limits, note })}
      >
        保存
      </button>
    </div>
  )
}
