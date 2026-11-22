// 今日单怎么映回人体：哪一侧、治哪/下手、做完变淡。判断放这儿，别只写在 three 回调里。
import { hasSides, targetById } from "./catalog.js"

const SIDES = ["left", "right"]

export function markKey(targetId, side) {
  return `${targetId}:${side || "mid"}`
}

function keysForTarget(targetId, side) {
  if (!targetId) return []
  const target = targetById(targetId)
  // 旧数据可能没有侧别：可侧化目标两边都亮，腰/颈仍落中键。
  if (hasSides(target)) {
    if (side === "left" || side === "right") return [markKey(targetId, side)]
    return SIDES.map((each) => markKey(targetId, each))
  }
  // 未知目标保留显式侧别；目录里没有左右概念的腰/颈永远落 mid。
  if (!target && (side === "left" || side === "right")) return [markKey(targetId, side)]
  return [markKey(targetId, null)]
}

/**
 * 一项对应模型上哪些键：主目标永远在前；linkedTargets 只补充关联键，
 * 不改变这一项在主目标序号里的位置。
 */
export function keysForItem(item) {
  if (!item?.targetId) return []
  const keys = []
  const add = (targetId, side) => {
    for (const key of keysForTarget(targetId, side)) {
      if (!keys.includes(key)) keys.push(key)
    }
  }
  add(item.targetId, item.side)
  if (Array.isArray(item.linkedTargets)) {
    for (const linked of item.linkedTargets) add(linked?.targetId, linked?.side)
  }
  return keys
}

/**
 * 这一项要在人体上突出的目标。只读该项已经记下的 linkedTargets，不查动作模板。
 * 空数组 = 没有关联肌肉：不出现「看参与肌肉」，人体保持正常上色。
 * 第一期不分主要/辅助，顺序就是关联数组里的顺序。
 * @returns {{ targetId: string, side: "left"|"right"|null }[]}
 */
export function highlightTargets(item) {
  if (!Array.isArray(item?.linkedTargets)) return []
  const targets = []
  const seen = new Set()
  for (const row of item.linkedTargets) {
    const targetId = typeof row?.targetId === "string" ? row.targetId : ""
    if (!targetId) continue
    const side = row?.side === "left" || row?.side === "right" ? row.side : null
    const key = `${targetId}:${side || ""}`
    if (seen.has(key)) continue
    seen.add(key)
    targets.push({ targetId, side })
  }
  return targets
}

/** 突出列表落到模型键上。空列表表示不加这层上色。缺侧别时左右都算，腰颈落 mid。 */
export function highlightMarkKeys(targets) {
  const keys = new Set()
  if (!Array.isArray(targets)) return keys
  for (const row of targets) {
    for (const key of keysForTarget(row?.targetId, row?.side)) keys.add(key)
  }
  return keys
}

/**
 * @param {{ chiefSiteId?: string|null, chiefSide?: string|null, items?: object[] }} input
 * @returns {{
 *   byKey: Map<string, { orders: number[], allDone: boolean }>,
 *   chiefSiteId: string|null,
 *   chiefSide: string|null,
 * }}
 */
export function buildMarkState({ chiefSiteId = null, chiefSide = null, items = [] } = {}) {
  const byKey = new Map()
  const list = Array.isArray(items) ? items : []
  list.forEach((item, index) => {
    if (!item?.targetId) return
    for (const key of keysForItem(item)) {
      const row = byKey.get(key) || { orders: [], allDone: true }
      row.orders.push(index + 1)
      if (!item.done) row.allDone = false
      byKey.set(key, row)
    }
  })
  return {
    byKey,
    chiefSiteId: chiefSiteId || null,
    chiefSide: chiefSide || null,
  }
}

/**
 * 这块网格该怎么上色。
 * - work / workDone：下手项（同一侧还有未完成就按 work）
 * - chief：要治的地方，更轻
 * - base：未点到
 * @returns {'base'|'chief'|'work'|'workDone'}
 */
export function resolvePaintRole(targetId, side, state) {
  if (!state) return "base"
  const row = state.byKey.get(markKey(targetId, side))
  if (row?.orders.length) return row.allDone ? "workDone" : "work"
  const isChief =
    Boolean(state.chiefSiteId) &&
    targetId === state.chiefSiteId &&
    (!state.chiefSide || !side || side === state.chiefSide)
  if (isChief) return "chief"
  return "base"
}

export function ordersFor(targetId, side, state) {
  if (!state) return []
  return state.byKey.get(markKey(targetId, side))?.orders || []
}

/** 点选时：这块肉（含左右）上已有的项。旧数据的空侧别按 wildcard 处理。 */
export function itemsOnSpot(items, targetId, side) {
  const list = Array.isArray(items) ? items : []
  const want = side || null
  const matches = (markTargetId, markSide) => {
    if (markTargetId !== targetId) return false
    if (!markSide) return true
    return markSide === want
  }
  return list.filter((item) => {
    if (!item?.targetId) return false
    if (matches(item.targetId, item.side)) return true
    return Array.isArray(item.linkedTargets)
      && item.linkedTargets.some((linked) => matches(linked?.targetId, linked?.side))
  })
}
