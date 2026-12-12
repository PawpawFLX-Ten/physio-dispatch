// BodyParts3D 原始姿势为直立、掌心向前。坐标与模型归一化后的身高 1.68 m 对应。
// joint = 关节的 y / z 坐标，blend = 跨关节软组织从随动到固定的高度区间。
// 这里的角度仅控制示意动画，不是关节活动度测量值或处方。
export const MOVEMENTS = [
  {
    targetId: "quad", title: "屈膝", detail: "小腿向后转动，大腿前侧的股四头肌被拉长。",
    joint: [.438, -.032], blend: [.36, .52], angle: 1.73,
    view: { y: .55, z: -.16, height: 1.24, width: .98, yaw: -1.32 },
  },
  {
    targetId: "hamstring", title: "直膝屈髋", detail: "膝关节保持伸直，髋部屈曲，大腿后侧的腘绳肌被拉长。",
    joint: [.867, -.033], blend: [.69, .83], angle: -1.02,
    view: { y: .62, z: .28, height: 1.47, width: 1.24, yaw: -1.86 },
  },
  {
    targetId: "triceps-brachii", title: "屈肘", detail: "前臂绕肘关节屈曲，上臂后侧的肱三头肌被拉长。",
    joint: [1.095, -.04], blend: [1.04, 1.17], angle: -1.95, arm: true,
    view: { y: 1.065, z: .12, height: .99, width: .88, yaw: -1.87 },
  },
  {
    targetId: "forearm-extensors", title: "屈腕", detail: "手掌向前臂掌侧弯曲，前臂背侧的伸肌群被拉长。",
    joint: [.855, -.009], blend: [.805, .91], angle: -1.05, arm: true,
    view: { y: .91, z: .045, height: .67, width: .55, yaw: -1.94 },
  },
  {
    targetId: "forearm-flexors", title: "伸腕", detail: "手背向前臂背侧弯曲，前臂掌侧的屈肌群被拉长。",
    joint: [.855, -.009], blend: [.805, .91], angle: .98, arm: true,
    view: { y: .91, z: -.07, height: .67, width: .55, yaw: -1.18 },
  },
]
