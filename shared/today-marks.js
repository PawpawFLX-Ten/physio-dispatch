// 今天的疼和限制：只属于当天这一单上的要治目标，左右分开。
// 服务端清洗、病人页、清单、执行卡、模型序号都用这里的形状，不要另写一套枚举。
import { hasSides, targetById } from "./catalog.js"

export const TODAY_LIMITS = ["疼", "僵", "无力", "不稳"]
export const TODAY_NOTE_MAX = 24
export const TODAY_MODEL_LABEL_CAP = 4

const CIRCLED = "①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳"

export function todayMarkKey(targetId, side) {
  const normalized = side === "left" || side === "right" ? side : "mid"
  return `${targetId}:${normalized}`
}

function cleanPain(value) {
  if (value == null || value === "") return null
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10) return null
  return value
}

function cleanLimits(value) {
  if (!Array.isArray(value)) return []
  const picked = new Set()
  for (const item of value) {
    if (typeof item === "string" && TODAY_LIMITS.includes(item)) picked.add(item)
  }
  return TODAY_LIMITS.filter((label) => picked.has(label))
}

// 去空白再截到 24 字。空格、换行和全角空格都不留下。
export function cleanTodayNote(value) {
  if (typeof value !== "string") return ""
  return value.replace(/[\s\u3000]+/g, "").slice(0, TODAY_NOTE_MAX)
}

function readSide(raw) {
  if (!raw || !Object.prototype.hasOwnProperty.call(raw, "side") || raw.side == null) return null
  if (raw.side === "left" || raw.side === "right") return raw.side
  return undefined
}

/**
 * 认得出的一条标记。目标不在目录里、侧别和这个目标对不上，整条丢掉。
 * 疼痛、限制、一句话各自洗：洗完什么都没有就是空标记，调用方不保存。
 * @returns {{ targetId: string, side: "left"|"right"|null, pain: number|null, limits: string[], note: string, empty: boolean } | null}
 */
export function parseTodayMark(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  if (typeof raw.targetId !== "string") return null
  const target = targetById(raw.targetId)
  if (!target) return null
  const side = readSide(raw)
  if (side === undefined) return null
  if (hasSides(target)) {
    if (side !== "left" && side !== "right") return null
  } else if (side) {
    return null
  }
  const pain = cleanPain(raw.pain)
  const limits = cleanLimits(raw.limits)
  const note = cleanTodayNote(raw.note)
  return {
    targetId: target.id,
    side,
    pain,
    limits,
    note,
    empty: pain == null && limits.length === 0 && note === "",
  }
}

function storedMark(parsed) {
  return {
    targetId: parsed.targetId,
    side: parsed.side,
    pain: parsed.pain,
    limits: parsed.limits,
    note: parsed.note,
  }
}

// 公开演示沿用 authMode === "public-demo"：整段丢掉，不另造开关。
export function sanitizeTodayMarks(raw, authMode) {
  if (authMode === "public-demo") return []
  if (!Array.isArray(raw)) return []
  const byKey = new Map()
  for (const row of raw) {
    const parsed = parseTodayMark(row)
    if (!parsed) continue
    const key = todayMarkKey(parsed.targetId, parsed.side)
    if (parsed.empty) byKey.delete(key)
    else byKey.set(key, storedMark(parsed))
  }
  return [...byKey.values()]
}

// 落盘的规范形：一条标记都没有就不留 todayMarks 字段。
// 新建的单、清掉最后一条的单、重启重载的单只有都这样，导出数据才前后完全一致
// （否则重启会被补一个空数组，云端重启一致性检查当场失败）。
export function canonicalTodayMarks(raw, authMode) {
  const marks = sanitizeTodayMarks(raw, authMode)
  return marks.length ? marks : undefined
}

export function findTodayMark(marks, targetId, side) {
  if (!Array.isArray(marks) || !targetId) return null
  const key = todayMarkKey(targetId, side)
  return marks.find((mark) => mark && todayMarkKey(mark.targetId, mark.side) === key) || null
}

// 一项的「今天」：主目标优先；只在关联目标上记的疼痛，执行卡和清单也要看得到。
export function findItemTodayMark(marks, item) {
  const primary = findTodayMark(marks, item?.targetId, item?.side)
  if (primary) return primary
  if (!Array.isArray(item?.linkedTargets)) return null
  for (const link of item.linkedTargets) {
    const mark = findTodayMark(marks, link?.targetId, link?.side)
    if (mark) return mark
  }
  return null
}

// 清单每行至多一个小标签：有数字就只显示「疼 N」，否则只显示一个限制词。
export function todayListTag(mark) {
  if (!mark) return null
  if (mark.pain != null) return `疼 ${mark.pain}`
  if (Array.isArray(mark.limits) && mark.limits.length) return mark.limits[0]
  return null
}

// 执行卡只收这一行，或 null。组件不再认识清洗规则。
export function todayMarkLine(mark) {
  if (!mark) return null
  const parts = []
  if (mark.pain != null) parts.push(`疼 ${mark.pain}`)
  if (Array.isArray(mark.limits)) parts.push(...mark.limits)
  if (mark.note) parts.push(mark.note)
  if (!parts.length) return null
  return `今天：${parts.join(" · ")}`
}

export function painForOrder(map, order) {
  if (!map || typeof map !== "object") return null
  const value = map[order]
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > 10) return null
  return value
}

// 人体只拿「这个序号要不要附疼痛数字」。没有序号的目标不会出现在这里。
export function painByOrder(items, marks) {
  const out = {}
  const list = Array.isArray(items) ? items : []
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    if (!item?.targetId) continue
    const mark = findTodayMark(marks, item.targetId, item.side)
    if (!mark || mark.pain == null) continue
    out[index + 1] = mark.pain
  }
  return out
}

export function formatModelOrder(order, pain) {
  const glyph = order >= 1 && order <= CIRCLED.length ? CIRCLED[order - 1] : String(order)
  return `${glyph}·疼${pain}`
}

// 序号 → 疼痛标记真正所属的目标键。人体上有关联肌肉时，关联部位虽然共享这个序号，
// 但不能因此显示主目标的疼痛数字（否则会把真正疼的部位挤出标签上限）。
export function painOrderKeys(items, marks) {
  const out = {}
  const list = Array.isArray(items) ? items : []
  for (let index = 0; index < list.length; index += 1) {
    const item = list[index]
    if (!item?.targetId) continue
    const mark = findTodayMark(marks, item.targetId, item.side)
    if (!mark || mark.pain == null) continue
    out[index + 1] = todayMarkKey(item.targetId, item.side)
  }
  return out
}

// 病症项、模板项上如果混进了这些字段，洗掉，避免写进可复用档案。
export function withoutTodayMarkFields(record) {
  if (!record || typeof record !== "object" || Array.isArray(record)) return record
  const next = { ...record }
  delete next.todayMarks
  delete next.pain
  delete next.limits
  return next
}
