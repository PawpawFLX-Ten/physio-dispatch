import { useCallback, useEffect, useImperativeHandle, useRef, useState } from "react"
import { sideLabel } from "@shared/catalog.js"
import { Icon } from "../components/Icon.jsx"
import { actionTitle, motionName } from "./body/movements.js"
import { phaseDirection } from "./body/chains.js"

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
          return active ? <strong key={targetId}>{movement.action.bilateral ? title : motionName(targetId)}</strong> : (
            <button key={targetId} aria-label={`切换到${title}`} onClick={() => onChange({ targetId, side, direction })}>
              {movement.action.bilateral && sideLabel(side)}{motionName(targetId)}
            </button>
          )
        })}
      </div>
    </div>
  )
}

function ChainMuscles({ movement, returning, onChange }) {
  const { action, focus } = movement
  const direction = phaseDirection(action.direction, returning)
  function row(group, role, label) {
    return (
      <div className={`muscle-row ${role}`}>
        <span><Icon name={role === "steady" ? "stable" : role} size={18} />{label}</span>
        <div>
          {Object.keys(group).map((id) => (
            <button type="button" key={id} aria-pressed={focus === id}
              onClick={() => onChange({ focus: focus === id ? null : id })}>{motionName(id)}</button>
          ))}
        </div>
      </div>
    )
  }
  return (
    <div className="muscle-relations chain-relations">
      {row(action.drive, direction, direction === "lengthen" ? "拉长制动" : "缩短驱动")}
      {row(action.steady, "steady", "稳定")}
    </div>
  )
}

// 余弦缓动，两端短暂停留。点模型临时停在当前帧，拖动则一直暂停到主动播放。
export function StretchPanel({ ref, movement, onAmount, existing, onAdd, ready, onChange, suspended }) {
  const [playing, setPlaying] = useState(() => !window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  const [amount, setAmount] = useState(0)
  const [returning, setReturning] = useState(false)
  const held = useRef(false)
  const sliding = useRef(false)
  const previous = useRef(0)
  const elapsed = useRef(0)
  const { targetId, action, direction, linked, options, chain, focus } = movement
  const show = useCallback((value) => {
    if (previous.current === value) return
    const reverse = value < previous.current
    previous.current = value
    setReturning(reverse)
    setAmount(value)
    onAmount(value, reverse)
  }, [onAmount])
  const seek = useCallback((value) => {
    setPlaying(false)
    const time = Math.acos(1 - 2 * value) * duration / Math.PI
    elapsed.current = value < previous.current ? 2 * duration + hold - time : time
    show(value)
  }, [show])
  useImperativeHandle(ref, () => ({
    seek,
    hold: (on) => { held.current = on },
    moving: () => (playing && !suspended) || sliding.current,
  }), [seek, playing, suspended])
  useEffect(() => {
    if (!playing || suspended) {
      onAmount()
      return undefined
    }
    let last = null
    let handle
    function tick(now) {
      if (last !== null && !held.current) elapsed.current += Math.min(now - last, 200)
      last = now
      const cycle = elapsed.current % (2 * (duration + hold))
      const time = cycle > duration + hold ? Math.max(0, 2 * duration + hold - cycle) : Math.min(duration, cycle)
      const value = (1 - Math.cos(Math.PI * time / duration)) / 2
      show(value)
      handle = requestAnimationFrame(tick)
    }
    handle = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(handle)
  }, [playing, suspended, show, onAmount])
  const phase = returning ? 1 : 0
  return (
    <section className="panel motion-panel" aria-label={chain ? "全身联动" : "肌肉演示"}>
      {chain ? (
        <div className="panel-head chain-phase">
          <h2>{action.phases[phase]}</h2>
          <span>{action.drive[focus]?.[phase] ?? action.steady[focus] ?? action.joints[phase]}</span>
        </div>
      ) : (
      <div className="panel-head" title={action.hint}>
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
        <button type="button" className="tool-button add-task" aria-label={existing ? "查看任务" : "加入任务"} disabled={!ready} onClick={onAdd}>
          <Icon name={existing ? "list" : "add"} size={17} />任务
        </button>
      </div>
      )}
      <div className="motion-controls">
        <button type="button" className="tool-button" aria-label={playing ? "暂停" : "播放"} onClick={() => setPlaying(!playing)}>
          <Icon name={playing ? "pause" : "play"} size={33} />
        </button>
        <input type="range" min="0" max="1000" aria-label="演示进度" aria-valuetext={`${Math.round(amount * 100)}%`}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId)
            sliding.current = true
          }}
          onLostPointerCapture={() => { sliding.current = false; onAmount() }}
          value={Math.round(amount * 1000)} onChange={(event) => seek(Number(event.target.value) / 1000)} />
        {!chain && <div className="direction-switch" role="group" aria-label="肌肉变化">
          {Object.entries(directions).map(([id, label]) => (
            <button key={id} className={id} aria-pressed={direction === id} onClick={() => onChange({ direction: id })}>
              <Icon name={id} size={17} />{label}
            </button>
          ))}
        </div>}
      </div>
      {chain ? <ChainMuscles movement={movement} returning={returning} onChange={onChange} /> : (
        <div className="muscle-relations" style={{ "--phase": amount }}>
        <MuscleRow group={linked ? [movement, ...movement.teammates] : [movement]} movement={movement} onChange={onChange} />
        {linked && <MuscleRow group={movement.partners} movement={movement} onChange={onChange} />}
        </div>
      )}
    </section>
  )
}
