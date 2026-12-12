import { dragPaths, grabLimb, handleAt, projectPaths } from "./kinematics.js"

const DRAG_PX = 8
const HOLD_MS = 480

// 同一指针只能完成一次操作：轻点、长按、拖动或捏合。蓝点只作提示，不遮挡网格拾取。
export function bindGestures(view, props, listen, controls) {
  const svg = (name) => document.createElementNS("http://www.w3.org/2000/svg", name)
  const guide = svg("svg")
  guide.classList.add("motion-guide")
  guide.setAttribute("aria-hidden", "true")
  const ring = document.createElement("div")
  ring.className = "peel-ring"
  ring.hidden = true
  view.append(guide, ring)
  let key, paths, screen, handles
  let changed = true
  function render(movement, amount, camera, yaw, size) {
    if (key !== movement?.key) {
      key = movement?.key
      paths = movement ? dragPaths(movement) : []
      guide.replaceChildren()
      handles = paths.map(() => {
        const line = svg("polyline")
        const handle = svg("circle")
        handle.setAttribute("r", "8")
        guide.append(line, handle)
        return { line, handle }
      })
      changed = true
    }
    if (!paths?.length) return
    if (changed) {
      screen = projectPaths(paths, camera, yaw, size)
      const together = screen.length === 2 && key !== "reach" && Math.abs(screen[0][0].tip.x - screen[1][0].tip.x) < 45
      handles.forEach(({ line, handle }, i) => {
        line.style.display = handle.style.display = together && i === (Math.sin(yaw) > 0 ? 0 : 1) ? "none" : ""
        line.setAttribute("points", screen[i].map(({ tip }) => `${tip.x.toFixed(1)},${tip.y.toFixed(1)}`).join(" "))
      })
      changed = false
    }
    handles.forEach(({ handle }, i) => {
      const p = handleAt(screen[i], amount)
      handle.setAttribute("cx", p.x)
      handle.setAttribute("cy", p.y)
    })
  }

  const pointers = new Map()
  let drag, pinch, tap, timer
  const distance = () => {
    const [a, b] = pointers.values()
    return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY)
  }
  function cancelHold() {
    clearTimeout(timer)
    ring.hidden = true
  }
  function release() {
    cancelHold()
    guide.classList.remove("grabbing")
    props.current.player.current?.hold(false)
    if (drag?.moved || pinch) controls.draw()
    drag = null
  }
  listen(view, "contextmenu", (event) => event.preventDefault())
  listen(view, "pointerdown", (event) => {
    if (event.pointerType === "mouse" && event.button !== 0) return
    tap = null
    pointers.set(event.pointerId, event)
    try { view.setPointerCapture(event.pointerId) } catch { /* 仍按移动距离判断 */ }
    const state = controls.state()
    if (pointers.size > 1) {
      release()
      pinch = { start: distance(), zoom: state.zoom }
      return
    }
    const { clientX: x, clientY: y } = event
    const rect = view.getBoundingClientRect()
    const point = { x: x - rect.left, y: y - rect.top }
    const player = props.current.player.current
    player?.hold(true)
    const seek = player && screen && key === props.current.movement?.key && grabLimb(screen, state.amount, point)
    drag = { x, y, seek, state, player }
    ring.style.left = `${point.x}px`
    ring.style.top = `${point.y}px`
    ring.hidden = false
    timer = setTimeout(() => {
      ring.hidden = true
      drag.held = true
      controls.peel(x, y)
    }, HOLD_MS)
  })
  listen(view, "pointermove", (event) => {
    if (!pointers.has(event.pointerId)) return
    pointers.set(event.pointerId, event)
    if (pointers.size >= 2 && pinch?.start > 8) return controls.zoom(pinch.zoom * distance() / pinch.start)
    if (!drag || drag.held) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < DRAG_PX) return
    if (!drag.moved) {
      cancelHold()
      drag.moved = true
      if (drag.seek) guide.classList.add("grabbing")
      else drag.player?.hold(false)
    }
    if (drag.seek) drag.player.seek(drag.seek(dx, dy))
    else controls.rotate(drag.state, dx, dy)
  })
  function end(event) {
    if (!pointers.delete(event.pointerId)) return
    if (event.type === "pointerup" && drag && !drag.moved && !drag.held &&
        Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < DRAG_PX) {
      tap = { x: event.clientX, y: event.clientY }
    }
    release()
    if (pointers.size < 2) pinch = null
  }
  listen(view, "pointerup", end)
  listen(view, "pointercancel", end)
  listen(view, "lostpointercapture", end)
  listen(view, "click", () => {
    if (tap) controls.pick(tap.x, tap.y)
    tap = null
  })
  listen(view, "wheel", (event) => {
    event.preventDefault()
    controls.zoom(controls.state().zoom * Math.exp(-event.deltaY * .0015))
  })
  return { render, moving: () => Boolean(drag?.moved || pinch), invalidate: () => { changed = true }, dispose: release }
}
