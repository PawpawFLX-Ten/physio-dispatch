import { hasSides, targetById } from "../../../../shared/catalog.js"

export const BONE = 0xf2efea
export const MUSCLE = 0xa5b7ce

// BodyParts3D 正面朝观察者：x<0 是人体右侧，x>0 是人体左侧。
export function sideOf(point, targetId) {
  if (!hasSides(targetById(targetId))) return null
  return point.x < 0 ? "right" : "left"
}

export function restingColor(targetId, tissue) {
  const target = targetById(targetId)
  if (target?.kind === "node") return 0x6486a3
  if (target?.kind === "site" && tissue === "bone") return 0xf2d2af
  return tissue === "bone" ? BONE : MUSCLE
}

export function roundPoint(vector) {
  return {
    x: Number(vector.x.toFixed(4)),
    y: Number(vector.y.toFixed(4)),
    z: Number(vector.z.toFixed(4)),
  }
}

const posterior = new Set([
  "lumbar", "hamstring", "glute", "glute-med", "soleus", "gastroc", "chengshan", "piriformis",
  "popliteus", "tib-posterior", "fdl", "trapezius", "erector-spinae", "levator-scap", "rhomboid",
  "supraspinatus", "infraspinatus", "teres-minor", "teres-major", "triceps-brachii", "forearm-extensors",
])
const lateral = new Set(["itband", "shoulder", "fibularis", "serratus", "glute-med", "obliquus-externus"])

export function taskView({ targetId, side }) {
  const back = posterior.has(targetId)
  const angle = (side === "left" ? -1 : 1) * .92
  const yaw = (back ? Math.PI : 0) + (lateral.has(targetId) ? (back ? -angle : angle) : 0)
  return { yaw }
}
