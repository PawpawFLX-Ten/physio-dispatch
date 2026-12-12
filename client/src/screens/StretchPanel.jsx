import { useEffect, useRef, useState } from "react"
import { sideLabel } from "@shared/catalog.js"
import { Icon } from "../components/Icon.jsx"
import { actionTitle, motionName } from "./body/movements.js"

const directions = { lengthen: "拉长", shorten: "缩短" }
const duration = 3200
const hold = 850

function MuscleRow({ group, movement, onChange }) {
  const direction = group[0].direction
  return (
    <div className={`muscle-row ${direction}`}>
      <span>
        <svg className="muscle-shape" width="36" height="20" viewBox="0 0 36 20" aria-hidden="true">
          <path fill="currentColor" d="M0 9c7 0 9-5 18-5s11 5 18 5v2c-7 0-9 5-18 5S7 11 0 11Z" />
          <path fill="none" stroke="white" opacity=".68" d="M4 10q14-6 28 0M4 10q14 6 28 0" />
        </svg>
        {directions[direction]}
      </span>
      <div>
        {group.map(({ targetId, side }) => {
          const active = targetId === movement.targetId && side === movement.side
          const title = sideLabel(side) + motionName(targetId)
          return active ? <strong key={targetId}>{title}</strong> : (
            <button key={targetId} aria-label={`切换到${title}`} onClick={() => onChange({ targetId, side, direction })}>
              {movement.action.bilateral && sideLabel(side)}{motionName(targetId)}
            </button>
          )
        })}
      </div>
    </div>
  )
}

// 余弦缓动，两端短暂停留。点模型临时停在当前帧，拖动则一直暂停到主动播放。
export function StretchPanel({ movement, onAmount, existing, onAdd, ready, onChange, suspended }) {
  const [playing, setPlaying] = useState(() => !window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  const [amount, setAmount] = useState(0)
  const elapsed = useRef(0)
  const { targetId, action, direction, linked, options } = movement
  useEffect(() => {
    if (!playing || suspended) return undefined
    let last = null
    let previous
    let handle
    function tick(now) {
      if (last !== null) elapsed.current += Math.min(now - last, 100)
      last = now
      const cycle = elapsed.current % (2 * (duration + hold))
      const time = cycle > duration + hold ? Math.max(0, 2 * duration + hold - cycle) : Math.min(duration, cycle)
      const value = (1 - Math.cos(Math.PI * time / duration)) / 2
      if (previous !== value) {
        previous = value
        setAmount(value)
        onAmount(value)
      }
      handle = requestAnimationFrame(tick)
    }
    handle = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(handle)
  }, [playing, suspended, onAmount])
  return (
    <section className="panel motion-panel" aria-label="肌肉演示">
      <div className="panel-head">
        {options.length > 1 ? (
          <label className="topic">
            <strong>{movement.title}</strong><Icon name="down" size={16} />
            <select aria-label="演示动作" value={action.id} onChange={(e) => onChange({ actionId: e.target.value })}>
              {options.map((row) => <option key={row.id} value={row.id}>{actionTitle(row, targetId, direction)}</option>)}
            </select>
          </label>
        ) : <h2>{movement.title}</h2>}
        <button type="button" className="tool-button link-toggle" aria-pressed={linked} onClick={() => onChange({ linked: !linked })}>
          <span />联动
        </button>
        <button type="button" className="tool-button add-task" disabled={!ready} onClick={onAdd}>
          <Icon name={existing ? "list" : "add"} size={17} />{existing ? "查看任务" : "加入任务"}
        </button>
      </div>
      <div className="motion-controls">
        <button type="button" className="tool-button" aria-label={playing ? "暂停" : "播放"} onClick={() => setPlaying(!playing)}>
          <Icon name={playing ? "pause" : "play"} size={33} />
        </button>
        <input type="range" min="0" max="1000" aria-label="演示进度" aria-valuetext={`${Math.round(amount * 100)}%`}
          value={Math.round(amount * 1000)} onChange={(event) => {
            setPlaying(false)
            const value = Number(event.target.value) / 1000
            setAmount(value)
            onAmount(value)
            elapsed.current = Math.acos(1 - 2 * value) * duration / Math.PI
          }} />
        <div className="direction-switch" role="group" aria-label="肌肉变化">
          {Object.entries(directions).map(([id, label]) => (
            <button key={id} className={id} aria-pressed={direction === id} onClick={() => onChange({ direction: id })}>
              <Icon name={id} size={17} />{label}
            </button>
          ))}
        </div>
      </div>
      <div className="muscle-relations" style={{ "--phase": amount }}>
        <MuscleRow group={linked ? [movement, ...movement.teammates] : [movement]} movement={movement} onChange={onChange} />
        {linked && <MuscleRow group={movement.partners} movement={movement} onChange={onChange} />}
      </div>
      <small>动作示意 · {action.hint}</small>
    </section>
  )
}
