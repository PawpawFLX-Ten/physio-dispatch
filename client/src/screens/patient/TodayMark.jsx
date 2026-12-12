import { useState } from "react"
import { TODAY_LIMITS, TODAY_NOTE_MAX } from "@shared/today-marks.js"

const PAIN_VALUES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]

export function TodayMarkEditor({ mark, target, pending, onSave }) {
  const [pain, setPain] = useState(mark?.pain ?? null)
  const [limits, setLimits] = useState(() => (Array.isArray(mark?.limits) ? [...mark.limits] : []))
  const [note, setNote] = useState(mark?.note || "")
  // 这条标记属于哪个目标：由父层显式传入（新建第一条时 mark 还是 null）。
  const identity = target || (mark ? { targetId: mark.targetId, side: mark.side ?? null } : null)
  // 打开编辑器时的基线：另一台手机同时改了这条，保存前会被服务端拦下并提示载入最新。
  const [baseline, setBaseline] = useState(() => (mark && identity
    ? { ...identity, pain: mark.pain, limits: [...(mark.limits || [])], note: mark.note || "" }
    : null))

  return (
    <div className="today-mark" data-today-mark="">
      <PainAndLimits pain={pain} setPain={setPain} limits={limits} setLimits={setLimits} pending={pending} />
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
        onClick={async () => {
          const ok = await onSave({ pain, limits, note, expectedMark: baseline })
          if (ok) setBaseline(identity ? { ...identity, pain, limits: [...limits], note } : null)
        }}
      >
        保存
      </button>
    </div>
  )
}

export function PainAndLimits({ pain, setPain, limits, setLimits, pending, title = "今天" }) {
  function toggle(label) {
    setLimits((current) => (
      current.includes(label) ? current.filter((item) => item !== label) : [...current, label]
    ))
  }

  return (
    <>
      <div className="today-mark-head">
        <p className="today-mark-label">{title}</p>
        {/* 数字直接点选：疼 5 就点 5，不用连按五次加号。再点当前数字可清掉。 */}
        <button
          type="button"
          className={pain == null ? "today-mark-clear is-on" : "today-mark-clear"}
          aria-pressed={pain == null}
          disabled={pending}
          onClick={() => setPain(null)}
        >
          不计疼痛
        </button>
      </div>
      <div className="today-mark-pain" role="group" aria-label="今天的疼痛 0 到 10">
        {PAIN_VALUES.map((value) => {
          const on = pain === value
          return (
            <button
              key={value}
              type="button"
              className={on ? "is-on" : undefined}
              aria-pressed={on}
              aria-label={`疼痛 ${value}`}
              disabled={pending}
              onClick={() => setPain(on ? null : value)}
            >
              {value}
            </button>
          )
        })}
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
    </>
  )
}
