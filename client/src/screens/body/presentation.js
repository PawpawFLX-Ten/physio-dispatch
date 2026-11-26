import { hasSides, targetById } from "../../../../shared/catalog.js"
import { markKey, ordersFor } from "../../../../shared/body-marks.js"
import { formatModelOrder, painForOrder, TODAY_MODEL_LABEL_CAP } from "../../../../shared/today-marks.js"

// 要治的地方：暖橙。下手：冷色深蓝——橙/蓝是色相加明度双分离，
// 红绿色弱的眼睛也能分清「哪里要治」和「哪里下手」，不再共用绿系。
export const CHIEF = 0xe08a4a
const WORK = 0x2e5fa3
const WORK_DONE = 0x9aabc4
export const BONE = 0xeadccb
export const MUSCLE = 0xa24b38
const NODE = 0x2f5f73

// BodyParts3D 正面朝观察者：x<0 是患者右侧，x>0 是患者左侧。
export function sideOf(point, targetId) {
  if (!hasSides(targetById(targetId))) return null
  return point.x < 0 ? "right" : "left"
}

export function oppositeSide(side) {
  if (side === "left") return "right"
  if (side === "right") return "left"
  return null
}

export function restingColor(targetId, tissue) {
  const target = targetById(targetId)
  if (!target) return tissue === "bone" ? BONE : MUSCLE
  if (target.kind === "node") return NODE
  if (target.kind === "site" && tissue === "bone") return 0xd7a07a
  if (tissue === "bone") return BONE
  return MUSCLE
}

export function hexForRole(role, baseHex) {
  if (role === "chief") return CHIEF
  if (role === "work") return WORK
  if (role === "workDone") return WORK_DONE
  return baseHex
}

export function roundPoint(vector) {
  return {
    x: Number(vector.x.toFixed(4)),
    y: Number(vector.y.toFixed(4)),
    z: Number(vector.z.toFixed(4)),
  }
}

export function painLabelKeys(markers, state, painMap, painKeys) {
  const ranked = []
  for (const entry of markers) {
    const key = markKey(entry.id, entry.side)
    const order = ordersFor(entry.id, entry.side, state)
    let rank = null
    for (const n of order) {
      // 只认「疼痛标记真正属于这个目标」的序号；关联肌肉共享的序号不算。
      if (painKeys?.[n] !== key) continue
      if (painForOrder(painMap, n) == null) continue
      rank = rank == null ? n : Math.min(rank, n)
    }
    if (rank == null) continue
    ranked.push({ key, rank })
  }
  ranked.sort((a, b) => a.rank - b.rank || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const keys = new Set()
  for (const row of ranked) {
    if (keys.size >= TODAY_MODEL_LABEL_CAP) break
    keys.add(row.key)
  }
  return keys
}

export function paintOrderLabel(label, order, role, painMap, allowPain, painKeys, markerKey) {
  const nodes = []
  let anyPain = false
  order.forEach((n, index) => {
    if (index) nodes.push(document.createTextNode(" "))
    const pain = allowPain && painKeys?.[n] === markerKey ? painForOrder(painMap, n) : null
    if (pain == null) {
      nodes.push(document.createTextNode(String(n)))
    } else {
      const span = document.createElement("span")
      span.className = "body-pain-num"
      span.textContent = formatModelOrder(n, pain)
      nodes.push(span)
      anyPain = true
    }
  })
  label.element.replaceChildren(...nodes)
  label.element.className = ["body-stage-label", role === "workDone" ? "is-done" : "", anyPain ? "has-pain" : ""]
    .filter(Boolean)
    .join(" ")
}
