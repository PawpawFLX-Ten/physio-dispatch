// 以动作阶段描述负重时的主要作用。肌肉拉长也能主动制动，稳定肌不推断长度。
// drive 的两段文字分别用于去程和回程；双侧同名肌肉作为一组观察。
export const CHAINS = [
  {
    id: "squat", name: "深蹲", phases: ["下蹲", "起身"], direction: "lengthen",
    joints: ["屈髋 · 屈膝 · 踝背屈", "伸髋 · 伸膝 · 踝回位"],
    drive: {
      quad: ["股四头肌控制屈膝速度", "股四头肌伸直膝关节"],
      glute: ["臀大肌控制屈髋速度", "臀大肌伸髋，带动骨盆上升"],
      soleus: ["比目鱼肌控制小腿前倾", "比目鱼肌带动小腿回正"],
    },
    steady: {
      "glute-med": "臀中肌帮助控制股骨和骨盆",
      "erector-spinae": "竖脊肌抵抗躯干前屈",
      "obliquus-externus": "腹外斜肌协助稳定躯干",
    },
    view: { x: 0, y: .84, z: .16, height: 1.91, width: 1.36, yaw: -1.14 },
  },
  {
    id: "hinge", name: "髋铰链", phases: ["前倾", "回正"], direction: "lengthen",
    joints: ["髋后移 · 屈髋 · 微屈膝", "伸髋 · 伸膝 · 躯干回正"],
    drive: {
      hamstring: ["腘绳肌随屈髋拉长，控制前倾", "腘绳肌协助伸髋"],
      glute: ["臀大肌控制屈髋速度", "臀大肌伸髋，带动躯干回正"],
    },
    steady: {
      "erector-spinae": "竖脊肌帮助保持脊柱姿态",
      "obliquus-externus": "腹外斜肌协助稳定躯干",
      "glute-med": "臀中肌帮助保持骨盆平衡",
    },
    view: { x: 0, y: .84, z: .14, height: 1.91, width: 1.24, yaw: -1.98 },
  },
  {
    id: "reach", name: "双臂上举", phases: ["上举", "下放"], direction: "shorten",
    joints: ["肩外展 · 肩胛上旋 · 胸椎微伸", "肩内收 · 肩胛下旋 · 胸椎回位"],
    drive: {
      shoulder: ["三角肌中束带动上臂外展", "三角肌控制上臂下放"],
      serratus: ["前锯肌带动肩胛骨上旋", "前锯肌控制肩胛骨回落"],
      trapezius: ["斜方肌上、下束协助肩胛上旋", "斜方肌协助控制肩胛下旋"],
    },
    steady: {
      infraspinatus: "冈下肌帮助稳定肱骨头",
      subscapularis: "肩胛下肌与冈下肌协同稳定肩关节",
      "obliquus-externus": "腹外斜肌帮助限制腰部过伸",
    },
    view: { x: 0, y: 1.02, height: 2.23, width: 1.68, yaw: -.4 },
  },
]

export function chainFor(targetId) {
  return CHAINS.find((action) => action.drive[targetId] || action.steady[targetId])
}

export function chainMotion(action, focus = null) {
  const actors = []
  for (const side of ["left", "right"]) {
    for (const targetId of Object.keys(action.drive)) actors.push({ targetId, side, direction: action.direction })
    for (const targetId of Object.keys(action.steady)) actors.push({ targetId, side, direction: "steady" })
  }
  return { chain: true, key: action.id, action, actors, focus, yaw: action.view.yaw }
}

export function phaseDirection(direction, returning) {
  if (!returning || direction === "steady") return direction
  return direction === "lengthen" ? "shorten" : "lengthen"
}
