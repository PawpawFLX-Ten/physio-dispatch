import { hasSides, targetById } from "./catalog.js"
import { parseTodayMark, todayMarkKey } from "./today-marks.js"

// 只存模型局部坐标和镜头，不存截图、设备尺寸或任意渲染数据。
export const VIEW_NEAR = 0.38
export const VIEW_FAR = 4.8
const within = (n, low, high) => Number.isFinite(n) && n >= low && n <= high
const round = (n) => Number(n.toFixed(4))

function modelPoint(point) {
  if (!within(point?.x, -1, 1) || !within(point.y, -0.2, 2) || !within(point.z, -1, 1)) return null
  return { x: round(point.x), y: round(point.y), z: round(point.z) }
}

export function bodyViewOf(view, item) {
  if (!view || !within(view.yaw, -Math.PI - 0.001, Math.PI + 0.001) || !within(view.distance, VIEW_NEAR, VIEW_FAR)) return null
  const target = targetById(view.targetId)
  const side = view.side ?? null
  if (!target || (hasSides(target) ? !["left", "right"].includes(side) : side !== null)) return null
  if (item?.targetId && (view.targetId !== item.targetId || side !== (item.side ?? null))) return null
  const point = modelPoint(view.point)
  const end = modelPoint(view.end)
  if ((view.point != null && !point) || (view.end != null && (!end || !point))) return null
  return {
    targetId: target.id, side, yaw: round(view.yaw), distance: round(view.distance),
    ...(point ? { point } : {}), ...(end ? { end } : {}),
  }
}

export function problemViewFields(item) {
  const view = item.problem && bodyViewOf(item.problemView, item)
  return view?.point ? { problemView: view } : {}
}

// 评估可以标在没有开项目的部位。与任务上可见的今日提醒分开存放。
export const SPOT_RANGES = ["局部", "整片", "向周围延伸"]
export const MAX_SPOTS = 64

export function assessmentSpotOf(raw) {
  const mark = parseTodayMark(raw)
  if (!mark) return null
  const { targetId, side, pain, limits } = mark
  const text = (key) => typeof raw[key] === "string" ? raw[key].trim().slice(0, 500) : ""
  const findings = text("findings")
  const pending = text("pending")
  const range = SPOT_RANGES.includes(raw.range) ? raw.range : ""
  if (pain === null && !limits.length && !findings && !pending && !range) return null
  return { targetId, side, pain, limits, range, findings, pending }
}

export function assessmentSpotsOf(rows) {
  const byKey = new Map()
  if (Array.isArray(rows)) for (const row of rows) {
    const spot = assessmentSpotOf(row)
    if (spot) byKey.set(todayMarkKey(spot.targetId, spot.side), spot)
    if (byKey.size === MAX_SPOTS) break
  }
  return [...byKey.values()]
}
