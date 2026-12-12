import { useEffect, useLayoutEffect, useRef } from "react"
import { targetById, targetTitle } from "@shared/catalog.js"
import { TASK_TYPES } from "@shared/body-tasks.js"
import { useBackLayer } from "../back-layer.js"
import { Icon } from "../components/Icon.jsx"
import { motionName, muscleFor } from "./body/movements.js"
import { chainFor } from "./body/chains.js"

// 宽屏靠近指尖横向展开；手机优先放在上下空间较大的一侧，尖角始终指向点选处。
function place(menu, { x, y }) {
  const { clientWidth: w, clientHeight: h } = menu.parentElement
  const { offsetWidth: width, offsetHeight: height } = menu
  const clamp = (n, max) => Math.max(8, Math.min(max - 8, n))
  const beside = Math.max(x, w - x) > width + 30
  const before = beside ? x > width + 30 && (x < w / 2 || w - x <= width + 30) : y > h / 2
  const left = clamp(beside ? x + (before ? -width - 18 : 18) : x - width / 2, w - width)
  const top = clamp(beside ? y - height / 2 : y + (before ? -height - 18 : 18), h - height - 16)
  menu.dataset.edge = beside ? (before ? "right" : "left") : (before ? "bottom" : "top")
  menu.style.left = `${left}px`
  menu.style.top = `${top}px`
  const tip = beside ? y - top : x - left
  menu.style.setProperty("--tip", `${Math.max(19, Math.min(tip, (beside ? height : width) - 19))}px`)
}

export function MuscleMenu({ spot, item, ready, onClose, onChoose, onEdit, onDelete, onMotion, onChain, onPeel }) {
  const menu = useRef(null)
  const title = targetTitle(spot.targetId, spot.side)
  const muscle = muscleFor(spot.targetId)
  const related = muscle !== spot.targetId || muscle === "shoulder"
  const chain = onChain && chainFor(muscle)
  const peelable = ["muscle", "both"].includes(targetById(spot.targetId).kind)
  useBackLayer(true, onClose)
  useLayoutEffect(() => {
    const el = menu.current
    place(el, spot)
    el.focus({ preventScroll: true })
    const observer = new ResizeObserver(() => place(el, spot))
    observer.observe(el)
    return () => observer.disconnect()
  }, [spot])
  useEffect(() => {
    const outside = (e) => { if (!menu.current?.contains(e.target)) onClose() }
    document.addEventListener("pointerdown", outside, true)
    document.addEventListener("wheel", outside, true)
    window.addEventListener("resize", onClose)
    return () => {
      document.removeEventListener("pointerdown", outside, true)
      document.removeEventListener("wheel", outside, true)
      window.removeEventListener("resize", onClose)
    }
  }, [onClose])
  return (
    <div className="muscle-menu" role="dialog" tabIndex={-1} aria-label={title} ref={menu}>
      <div className="menu-head">
        <strong>{title}</strong>
        {peelable && <button type="button" className="tool-button" aria-label="隐藏这层肌肉" title="隐藏这层肌肉" onClick={onPeel}>
          <Icon name="layers" size={18} />
        </button>}
        {item && <>
          <button type="button" className="tool-button" aria-label="时长与顺序" title="时长与顺序" onClick={onEdit}><Icon name="edit" size={17} /></button>
          <button type="button" className="tool-button danger" aria-label="删除" title="删除任务" onClick={onDelete}><Icon name="trash" size={17} /></button>
        </>}
        <button type="button" className="tool-button" aria-label="关闭" onClick={onClose}><Icon name="close" size={18} /></button>
      </div>
      <div className="task-types" role="group" aria-label={item ? "修改任务" : "添加任务"}>
        {TASK_TYPES.map(({ id, label }) => (
          <button type="button" key={id} aria-pressed={item?.technique === id} disabled={!ready}
            onClick={() => onChoose(id)}>{label}</button>
        ))}
      </div>
      <div className="menu-motion">
        {related && <span>{motionName(muscle)}</span>}
        <button type="button" className="lengthen" aria-label="演示拉长" onClick={() => onMotion("lengthen")}>
          <Icon name="lengthen" size={19} />拉长
        </button>
        <button type="button" className="shorten" aria-label="演示缩短" onClick={() => onMotion("shorten")}>
          <Icon name="shorten" size={19} />缩短
        </button>
        {chain && <button type="button" className="chain-link" aria-label={`全身联动：${chain.name}`} onClick={() => onChain(chain, muscle)}>
          <Icon name="chain" size={16} />{chain.name}
        </button>}
      </div>
    </div>
  )
}
