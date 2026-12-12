import { hasSides, TECHNIQUES, targetById } from "./catalog.js"
import { markKey } from "./body-marks.js"

// 点位置只创建标记。手法和时间由使用者设置，病症图不生成治疗参数。
export const TASK_TYPES = [
  { id: "mark", label: "标记" },
  ...TECHNIQUES.filter(({ id }) => id !== "equipment"),
  { id: "exercise", label: "训练" },
]

export function taskKey(item) {
  return markKey(item.targetId, item.side)
}

export function taskLabel(item) {
  const type = TASK_TYPES.find(({ id }) => id === item.technique).label
  if (!item.seconds) return type
  const minutes = Math.floor(item.seconds / 60)
  const seconds = item.seconds % 60
  return `${type} · ${minutes ? `${minutes} 分钟` : ""}${seconds ? `${seconds} 秒` : ""}`
}

// 仅表示解剖位置与功能联系。镜头以 1.68 m 的标准化模型为基准。
export const CONDITIONS = [
  {
    id: "neck", name: "颈肩痛", view: { y: 1.36, height: .72, width: .53, yaw: Math.PI },
    targets: [["trapezius", "连接颈背和肩带"], ["levator-scap", "连接上颈椎和肩胛骨"], ["rhomboid", "连接胸椎和肩胛骨内侧缘"]],
  },
  {
    id: "cuff", name: "肩袖相关肩痛", view: { x: .105, y: 1.32, height: .54, width: .42, yaw: Math.PI },
    targets: [
      ["supraspinatus", "参与肩外展"], ["infraspinatus", "参与肩外旋"],
      ["teres-minor", "位于冈下肌下方，参与肩外旋"], ["subscapularis", "位于肩胛骨前面，参与肩内旋"],
    ],
  },
  {
    id: "elbow", name: "肘外侧痛（网球肘）", view: { x: .2, y: .99, height: .7, width: .45, yaw: Math.PI },
    targets: [["forearm-extensors", "部分肌腱起于肱骨外上髁"], ["brachioradialis", "位于前臂外侧，参与屈肘"]],
  },
  {
    id: "back", name: "腰痛", view: { y: 1.06, height: 1.12, yaw: Math.PI },
    targets: [["lumbar", "腰椎与腰段竖脊肌"], ["glute", "连接骨盆和股骨，参与伸髋"], ["iliopsoas", "跨过髋关节，腰大肌连接腰椎"]],
  },
  {
    id: "hip", name: "髋外侧痛", view: { y: .85, height: .8, width: .61, yaw: -2.25 },
    targets: [["glute-med", "肌腱附着于股骨大转子"], ["glute", "覆盖髋部后外侧"], ["itband", "沿大腿外侧向下延伸"]],
  },
  {
    id: "knee", name: "髌股疼痛（膝前痛）", view: { y: .66, height: 1.1, yaw: 0 },
    targets: [["knee", "髌骨与股骨前方的关节区"], ["quad", "经髌骨传递伸膝力量"], ["glute-med", "参与负重时的骨盆和股骨控制"]],
  },
  {
    id: "achilles", name: "跟腱痛", view: { y: .25, height: .69, width: .47, yaw: -2.62 },
    targets: [["gastroc", "跨膝和踝，汇入跟腱"], ["soleus", "位于腓肠肌深面，汇入跟腱"]],
  },
  {
    id: "heel", name: "足底跟痛", view: { y: .25, height: .68, width: .48, yaw: -2.25 },
    targets: [["plantar", "足底区域标记"], ["soleus", "经跟腱连接跟骨"], ["gastroc", "参与踝跖屈，跨膝和踝"]],
  },
]

export function conditionSpots(condition, side) {
  return condition.targets.map(([targetId, detail]) => ({
    targetId, side: hasSides(targetById(targetId)) ? side : null, detail,
  }))
}
