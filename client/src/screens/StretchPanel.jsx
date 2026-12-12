import { useEffect, useRef, useState } from "react"
import { targetTitle } from "@shared/catalog.js"
import { Icon } from "../components/Icon.jsx"

// 匀速时间轴经余弦缓入缓出：静止 → 牵伸 → 静止。拖动时暂停，继续时从该位置往前。
export function StretchPanel({ movement, side, onAmount, existing, onAdd, ready }) {
  const [playing, setPlaying] = useState(() => !window.matchMedia("(prefers-reduced-motion: reduce)").matches)
  const [amount, setAmount] = useState(0)
  const elapsed = useRef(0)
  useEffect(() => {
    if (!playing) return undefined
    let last = null
    let handle
    function tick(now) {
      if (last !== null) elapsed.current += Math.min(now - last, 100)
      last = now
      const value = (1 - Math.cos(Math.PI * elapsed.current / 3600)) / 2
      setAmount(value)
      onAmount(value)
      handle = requestAnimationFrame(tick)
    }
    handle = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(handle)
  }, [playing, onAmount])
  return (
    <section className="panel motion-panel" aria-label="牵伸演示">
      <div className="panel-head">
        <h2>{targetTitle(movement.targetId, side)} · {movement.title}</h2>
        <button type="button" className="tool-button add-task" disabled={!ready} onClick={onAdd}>
          <Icon name={existing ? "list" : "add"} size={17} />{existing ? "查看任务" : "加入任务"}
        </button>
      </div>
      <div className="motion-controls">
        <button type="button" className="tool-button" aria-label={playing ? "暂停" : "播放"} onClick={() => setPlaying(!playing)}>
          <Icon name={playing ? "pause" : "play"} size={33} />
        </button>
        <span>起始</span>
        <input type="range" min="0" max="1000" aria-label="牵伸进度" aria-valuetext={`${Math.round(amount * 100)}%`}
          value={Math.round(amount * 1000)} onChange={(event) => {
            setPlaying(false)
            const value = Number(event.target.value) / 1000
            setAmount(value)
            onAmount(value)
            elapsed.current = Math.acos(1 - 2 * value) * 3600 / Math.PI
          }} />
        <span>牵伸</span>
      </div>
      <p>{movement.detail}</p>
      <small>关节运动示意 · 不代表实际肌纤维形变</small>
    </section>
  )
}
