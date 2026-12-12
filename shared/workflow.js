import { assessmentSpotsOf, bodyViewOf } from "./body-notes.js"

// 操作说明是主治录入的内容；不由程序推断临床操作或参数。
export function instructionFields(item = {}) {
  const text = (key, max = 1000) => typeof item[key] === "string" ? item[key].trim().slice(0, max) : ""
  const teachingView = bodyViewOf(item.teachingView, item)
  return {
    ...(teachingView ? { teachingView } : {}),
    position: text("position", 120),
    instructions: text("instructions"),
    rationale: text("rationale", 500),
    caution: text("caution", 500),
    demoUrl: /^https:\/\//i.test(text("demoUrl", 1000)) ? text("demoUrl", 1000) : "",
  }
}

// 文字里可能在讲对侧，不能用字符串替换自动改动主治原话。
export function sideReminder(item) {
  const opposite = item.side === "left" ? "右" : item.side === "right" ? "左" : ""
  if (!opposite) return ""
  for (const text of [item.position, item.instructions, item.rationale, item.caution]) {
    if (typeof text !== "string" || !text.includes(opposite)) continue
    for (const line of text.split(/[。；\n]/)) {
      const at = line.replace(/左右/g, "  ").indexOf(opposite)
      if (at < 0) continue
      // 只摘录相关短句，长段带教仍留在弹层中。
      const excerpt = `${at > 14 ? "…" : ""}${line.slice(Math.max(0, at - 14), at + 22).trim()}${line.length > at + 22 ? "…" : ""}`
      return `请核对侧别，说明中提到${opposite}侧：「${excerpt}」`
    }
  }
  return ""
}

// 评估属于一次到院，不能通过模板或“照上次”变成给执行者的交代。
export function assessmentOf(value, authMode) {
  if (authMode === "public-demo") return null
  const field = (key) => typeof value?.[key] === "string" ? value[key].trim().slice(0, 500) : ""
  const findings = field("findings")
  const pending = field("pending")
  const spots = assessmentSpotsOf(value?.spots)
  if (spots.length) return { findings, pending, spots }
  return findings || pending ? { findings, pending } : null
}

export function remapPlanSide(plan, side) {
  if (!["left", "right", "both"].includes(side)) return structuredClone(plan)
  const original = plan.chiefSide
  const sides = side === "both" ? ["left", "right"] : [side]
  const lateral = (id) => id !== "lumbar" && id !== "neck"
  return {
    ...structuredClone(plan),
    chiefSide: lateral(plan.chiefSiteId) && side !== "both" ? side : null,
    items: (plan.items || []).flatMap((item) => {
      // 有明确主诉侧的混合方案保留对侧关系；无主诉侧时显式把所有侧化项换为所选侧。
      const relative = (value, chosen) => original && value && value !== original
        ? chosen === "left" ? "right" : "left"
        : chosen
      return (lateral(item.targetId) ? sides : [null]).map((chosen, index) => {
        const mappedSide = chosen ? relative(item.side, chosen) : null
        const copy = structuredClone(item)
        // 肌肉左右不是镜像网格。换侧后回退到自动定位，不能沿用另一侧的手绘箭头。
        if (mappedSide !== (item.side || null)) {
          delete copy.teachingView
          delete copy.problemView
        }
        return {
          ...copy,
          ...(index > 0 && item.id ? { id: `${item.id}:side:${chosen}`, sourceItemId: null } : {}),
          side: mappedSide,
          linkedTargets: (item.linkedTargets || []).map((link) => ({
            ...link,
            side: lateral(link.targetId) ? relative(link.side, chosen || sides[0]) : null,
          })),
        }
      })
    }),
  }
}
