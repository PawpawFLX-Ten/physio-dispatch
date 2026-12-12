import { TARGETS } from "../../../../shared/catalog.js"

// 约定：动作正向时 shorten 组缩短，lengthen 组拉长。反向交换两组。
// 同一块肌肉可跨多个关节，联动必须从当前动作求出，不能只按肌肉名配对。
// pivot 为等比归一化后的左侧关节中心（米）；range 是示意动作的起止弧度。
// 肘、膝等从屈曲位开始演示伸直，避免把中立位向后掰成过伸。
export const ACTIONS = [
  {
    id: "knee", names: ["屈膝", "伸膝"], shorten: ["hamstring", "sartorius", "popliteus"], lengthen: ["quad"],
    hint: "大腿前后侧围绕膝关节反向变化",
    pivot: [.08, .438, -.032], blend: [.36, .52], range: [0, 1.73],
    view: { x: .08, y: .55, z: -.16, height: 1.24, width: .96, yaw: -1.35 },
  },
  {
    id: "hip", names: ["直膝屈髋", "伸髋回位"], shorten: ["iliopsoas"], lengthen: ["hamstring", "glute"],
    hint: "保持膝伸直，臀肌群以臀大肌为主",
    pivot: [.085, .867, -.033], blend: [.78, .9], range: [0, -1.02],
    view: { x: .08, y: .62, z: .28, height: 1.47, width: 1.24, yaw: -1.86 },
  },
  {
    id: "elbow", names: ["屈肘", "伸肘"], shorten: ["biceps-brachii", "brachioradialis"], lengthen: ["triceps-brachii"],
    hint: "前臂绕肘转动，肱桡肌协助屈肘",
    pivot: [.21, 1.095, -.04], blend: [1.04, 1.17], range: [0, -1.95],
    view: { x: .21, y: 1.065, z: .12, height: .99, width: .83, yaw: -1.78 },
  },
  {
    id: "wrist", names: ["屈腕", "伸腕"], shorten: ["forearm-flexors"], lengthen: ["forearm-extensors"],
    hint: "手绕腕关节向掌侧或手背侧转动",
    pivot: [.255, .855, -.009], blend: [.805, .91], range: [0, -1.05], reverse: [0, .98],
    view: { x: .25, y: .91, z: .012, height: .67, width: .57, yaw: -1.74 },
  },
  {
    id: "ankle", names: ["踝背屈", "踝跖屈"], shorten: ["tib-anterior", "edl"],
    lengthen: ["gastroc", "soleus", "tib-posterior", "fibularis", "fdl"],
    hint: "脚背靠近或远离小腿，膝保持伸直",
    pivot: [.072, .069, -.028], blend: [.045, .14], range: [0, -.32], reverse: [0, .54],
    view: { x: .07, y: .21, z: .012, height: .65, width: .44, yaw: -1.32 },
  },
  {
    id: "hip-side", names: ["髋外展", "髋内收"], shorten: ["glute-med"], lengthen: ["adductors"],
    hint: "大腿向外打开或向身体中线靠拢",
    pivot: [.085, .867, -.033], axis: "z", blend: [.72, .91], range: [0, .63],
    view: { x: .23, y: .61, height: 1.35, width: 1.02, yaw: -2.82 },
  },
  {
    id: "shoulder", names: ["肩外展", "肩内收"], shorten: ["shoulder", "supraspinatus"],
    lengthen: ["pectoralis-major", "teres-major"],
    hint: "上臂侧举或回落，以三角肌中束为主",
    pivot: [.158, 1.355, -.034], axis: "z", blend: [.095, .205], range: [0, 1.22],
    view: { x: .36, y: 1.14, height: 1.22, width: 1.15, yaw: -.36 },
  },
  {
    id: "shoulder-turn", names: ["肩外旋", "肩内旋"], shorten: ["infraspinatus", "teres-minor"], lengthen: ["subscapularis"],
    hint: "保持屈肘，上臂转动带动前臂摆动",
    pivot: [.158, 1.355, -.034], axis: "y", blend: [.085, .18], range: [0, .82], reverse: [0, -.62],
    view: { x: .21, y: 1.255, z: .065, height: .8, width: .77, yaw: -2.9 },
  },
  {
    id: "hip-turn", names: ["髋外旋", "髋内旋"], shorten: ["piriformis"], lengthen: ["glute-med"],
    hint: "髋伸直时，臀中肌前部参与内旋",
    pivot: [.085, .867, -.033], axis: "y", blend: [.75, .93], range: [0, .64], reverse: [0, -.39],
    view: { x: .085, y: .64, height: 1.32, width: .87, yaw: -2.7 },
  },
  {
    id: "scapula", names: ["肩胛前伸", "肩胛后缩"], shorten: ["serratus", "pectoralis-minor"], lengthen: ["rhomboid", "trapezius"],
    hint: "肩胛骨沿胸廓移动，斜方肌以中束为主",
    pivot: [.14, 1.34, -.04], axis: "slide", blend: [.02, .145], range: [0, .053], reverse: [0, -.035],
    view: { x: .105, y: 1.31, height: .72, width: .56, yaw: -2.3 },
  },
  {
    id: "neck", names: ["颈部同侧屈", "颈部对侧屈"], shorten: ["scm", "levator-scap"], bilateral: true,
    hint: "肩带固定，头颈向一侧倾斜",
    pivot: [0, 1.415, -.043], axis: "z", blend: [1.4, 1.51], range: [0, -.33], reverse: [0, .33],
    view: { x: 0, y: 1.47, height: .54, width: .435, yaw: -.36 },
  },
  {
    id: "trunk", names: ["躯干同侧屈", "躯干对侧屈"], shorten: ["obliquus-externus", "erector-spinae"], bilateral: true,
    hint: "骨盆固定，躯干向一侧弯曲",
    pivot: [0, .98, -.035], axis: "z", blend: [.91, 1.21], range: [0, -.19], reverse: [0, .19],
    view: { x: 0, y: 1.21, height: 1.15, width: .92, yaw: -.54 },
  },
]

export function actionsFor(targetId) {
  return ACTIONS.filter((row) => row.shorten.includes(targetId) || row.lengthen?.includes(targetId))
}

export const MUSCLES = TARGETS.filter(({ id }) => actionsFor(id).length)

// 部位和定位点可跳到相关肌肉，但不把关节、穴位或髂胫束画成会收缩的肌肉。
const nearby = { knee: "quad", lumbar: "erector-spinae", neck: "scm", plantar: "soleus", chengshan: "gastroc", itband: "glute-med" }
export const muscleFor = (id) => nearby[id] ?? id

const customYaw = { "erector-spinae": -2.87, "levator-scap": -2.87, "teres-major": -2.87, "pectoralis-minor": -.53, subscapularis: -.25 }

export function actionTitle(action, targetId, direction) {
  return action.names[(direction === "shorten") === action.shorten.includes(targetId) ? 0 : 1]
}

export function motionFor(targetId, side, direction = "lengthen", actionId, linked = true) {
  const options = actionsFor(targetId)
  const preferred = targetId === "hamstring" && direction === "lengthen" ? "hip" : null
  const action = options.find((row) => row.id === actionId) || options.find((row) => row.id === preferred) || options[0]
  const primaryShortens = action.shorten.includes(targetId)
  const forward = (direction === "shorten") === primaryShortens
  const range = forward ? action.range : action.reverse ?? [...action.range].reverse()
  const same = primaryShortens ? action.shorten : action.lengthen
  const opposite = action.bilateral ? same : primaryShortens ? action.lengthen : action.shorten
  const otherSide = side === "left" ? "right" : "left"
  const partners = opposite.map((id) => ({
    targetId: id, side: action.bilateral ? otherSide : side,
    direction: direction === "shorten" ? "lengthen" : "shorten",
  }))
  const teammates = same.filter((id) => id !== targetId).map((id) => ({ targetId: id, side, direction }))
  const yaw = customYaw[targetId] ?? action.view.yaw
  const actors = [{ targetId, side, direction }]
  if (linked) actors.push(...partners, ...teammates)
  const key = action.bilateral ? `${action.id}:${forward ? side : otherSide}` : `${action.id}:${side}:${forward}`
  return { key, targetId, side, direction, action, options, forward, range, title: actionTitle(action, targetId, direction), yaw, partners, teammates, actors, linked }
}

export function motionName(id) {
  if (id === "shoulder") return "三角肌"
  return MUSCLES.find((muscle) => muscle.id === id).name
}
