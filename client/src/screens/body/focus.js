import { Vector3 } from "three"
import { markKey } from "@shared/body-marks.js"
import { BODY_CAMERA } from "@shared/body-map.js"

const posterior = new Set([
  "lumbar", "hamstring", "glute", "glute-med", "soleus", "gastroc", "chengshan", "piriformis",
  "popliteus", "tib-posterior", "fdl", "trapezius", "erector-spinae", "levator-scap", "rhomboid",
  "supraspinatus", "infraspinatus", "teres-minor", "teres-major", "triceps-brachii", "forearm-extensors",
])
const lateral = new Set(["itband", "shoulder", "fibularis", "serratus", "glute-med", "obliquus-externus"])

// 转动时镜头跟随患者那一侧的真实网格中心，不依赖点击时的屏幕坐标。
export function focusPose(anchors, { chiefSiteId: id, chiefSide: side, initialView }) {
  const center = anchors.get(markKey(id, side))?.position.clone()
    || anchors.get(markKey(id, "left"))?.position.clone()
    || new Vector3(0, BODY_CAMERA.y, 0)
  if (!side) center.x = 0
  const yaw = (posterior.has(id) ? Math.PI : 0) + (lateral.has(id) ? (side === "left" ? -1 : 1) : 0)
  const distance = ["knee", "neck", "plantar", "chengshan", "popliteus", "shoulder"].includes(id) ? 0.68 : 1.08
  return { center, yaw: initialView?.yaw ?? yaw, distance: initialView?.distance ?? distance }
}

// 前后两块肌肉投影可能重合（如股四头肌与腘绳肌）。把序号放在人体两侧，
// 同侧从上到下排开，用引线指回原锚点。拖动时只计算投影，不逐个量 DOM。
export function placeLabels(anchors, camera, width, height) {
  const columns = [[], []]
  const point = new Vector3()
  for (const label of anchors.values()) {
    if (!label.visible) continue
    point.setFromMatrixPosition(label.matrixWorld).project(camera)
    const { element } = label
    const outside = Math.abs(point.x) > 1 || Math.abs(point.y) > 1
    element.style.visibility = outside ? "hidden" : ""
    if (outside) continue
    const x = (1 + point.x) * width / 2
    const y = (1 - point.y) * height / 2
    columns[point.x > 0 ? 1 : 0].push({ element, x, y })
  }
  const short = window.innerHeight <= 610
  for (const [side, rows] of columns.entries()) {
    if (!rows.length) continue
    const gap = Math.min(34, (height - 50) / Math.max(1, rows.length - 1))
    rows.sort((a, b) => a.y - b.y)
    let top = 18
    for (const row of rows) {
      row.center = Math.max(top, row.y)
      top = row.center + gap
    }
    let bottom = height - 32
    for (const row of rows.reverse()) {
      const { element, x, y } = row
      const cy = Math.min(bottom, row.center)
      bottom = cy - gap
      // 给右边的视角按钮和上方「收起人体」留出位置。
      const right = width - (short && cy > height - 124 ? 118 : cy < 66 ? 108 : 82)
      const offset = Math.min(80, width * 0.22)
      const cx = side
        ? Math.min(right, Math.max(width / 2 + offset, x + 38))
        : Math.max(short && cy < 66 ? 98 : 30, Math.min(width / 2 - offset, x - 38))
      element.style.translate = `${cx - x}px ${cy - y}px`
      element.style.setProperty("--lead-length", `${Math.hypot(x - cx, y - cy)}px`)
      element.style.setProperty("--lead-angle", `${Math.atan2(y - cy, x - cx)}rad`)
    }
  }
}

export function drawAnnotation(svg, annotation, figure, camera, view) {
  if (!svg) return
  const project = (point) => {
    const v = new Vector3(point.x, point.y, point.z).applyMatrix4(figure.matrixWorld).project(camera)
    return { x: (1 + v.x) * view.clientWidth / 2, y: (1 - v.y) * view.clientHeight / 2 }
  }
  svg.style.display = annotation?.point ? "" : "none"
  if (!annotation?.point) return
  const start = project(annotation.point)
  const [ring, arrow] = svg.children
  ring.setAttribute("cx", start.x)
  ring.setAttribute("cy", start.y)
  arrow.style.display = "none"
  if (!annotation.end) return
  const end = project(annotation.end)
  const dx = end.x - start.x
  const dy = end.y - start.y
  const length = Math.hypot(dx, dy)
  if (length < 10) return
  arrow.style.display = ""
  arrow.setAttribute("transform", `translate(${start.x} ${start.y}) rotate(${Math.atan2(dy, dx) * 180 / Math.PI})`)
  arrow.setAttribute("d", `M 0 0 H ${length} l -10 -6 m 10 6 l -10 6`)
}
