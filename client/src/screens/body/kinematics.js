import { Matrix4, Vector3 } from "three"

const ankle = [.072, .069, -.028]
const knee = [0, .438, -.032]
const hip = [0, .867, -.033]
const shoulder = [.158, 1.355, -.034]
const elbow = [.21, 1.095, -.04]
const wrist = [.255, .855, -.009]
const palm = [.26, .769, .046]
const toes = [.124, .018, .094]
const sidePoint = ([x, y, z], sign) => new Vector3(x * sign, y, z)

// 所有矩阵都从同一站立位出发。固定足底，由远端向近端串联，关节两侧共用同一支点。
function rotate(parent, pivot, angle, lateral = 0) {
  const p = sidePoint(pivot, lateral || 1)
  const m = new Matrix4()
  if (lateral) m.makeRotationZ(angle * lateral)
  else m.makeRotationX(angle)
  m.setPosition(p.sub(p.clone().applyMatrix4(m)))
  return m.premultiply(parent)
}

export function chainPose(id, t) {
  const squat = id === "squat"
  const reach = id === "reach"
  const floor = new Matrix4()
  const shin = rotate(floor, ankle, (reach ? 0 : squat ? .49 : .045) * t)
  const thigh = rotate(shin, knee, (reach ? 0 : squat ? -1.71 : -.41) * t)
  const trunk = rotate(thigh, hip, (reach ? 0 : squat ? 1.85 : 1.31) * t)
  const chest = reach ? rotate(trunk, [0, 1.12, -.055], -.065 * t) : trunk
  const pose = { shin, thigh, trunk, chest }
  for (const side of ["left", "right"]) {
    const sign = side === "left" ? 1 : -1
    // 上举时肩胛先后参与上旋，肱骨绕随肩胛移动的肩关节中心转动。
    const blade = reach ? rotate(chest, [.105, 1.335, -.06], .78 * t * (.6 + .4 * t), sign) : chest
    pose[`${side}Blade`] = blade
    pose[`${side}Arm`] = reach
      ? rotate(blade, shoulder, 1.91 * t, sign)
      : rotate(chest, shoulder, (squat ? -1.93 : -.945) * t)
  }
  return pose
}

// 屏幕拖动和局部关节的顶点着色器使用同一组轴、旋转中心和位移。
export function jointSetup({ action, side }) {
  const sign = side === "left" ? 1 : -1
  const axis = action.axis === "z" ? new Vector3(0, 0, sign)
    : action.id === "shoulder-turn" ? new Vector3(-.2, Math.sqrt(.96) * sign, 0)
      : action.axis === "y" ? new Vector3(0, sign, 0) : new Vector3(1, 0, 0)
  return { sign, axis, origin: sidePoint(action.pivot, sign) }
}

const tips = {
  knee: ankle, hip: ankle, "hip-side": ankle,
  "hip-turn": toes, ankle: toes, elbow: wrist, wrist: palm, shoulder: wrist, "shoulder-turn": wrist,
  scapula: shoulder, neck: [0, 1.595, -.015], trunk: [0, 1.386, -.04],
}

function segments(movement, t) {
  const { action } = movement
  if (movement.chain) {
    const pose = chainPose(action.id, t)
    return [1, -1].map((sign) => {
      if (action.id === "reach") {
        const arm = sign === 1 ? pose.leftArm : pose.rightArm
        return [sidePoint(shoulder, sign).applyMatrix4(arm), sidePoint(wrist, sign).applyMatrix4(arm)]
      }
      const pelvis = sidePoint([.085, ...hip.slice(1)], sign).applyMatrix4(pose.trunk)
      const top = sidePoint(shoulder, sign).applyMatrix4(pose.chest)
      return action.id === "squat" ? [top, pelvis] : [pelvis, top]
    })
  }
  const { sign, axis, origin } = jointSetup(movement)
  const [start, end] = movement.range
  const angle = start + (end - start) * t
  const tip = sidePoint(tips[action.id], sign)
  if (action.id === "shoulder-turn") {
    const base = sidePoint(elbow, sign)
    tip.applyMatrix4(rotate(new Matrix4(), elbow, -1.46))
    return [ [base, tip].map((p) => p.sub(origin).applyAxisAngle(axis, angle).add(origin)) ]
  }
  if (action.axis === "slide") tip.add(new Vector3(.38 * sign, 0, 1).multiplyScalar(angle))
  else tip.sub(origin).applyAxisAngle(axis, angle).add(origin)
  return [[origin, tip]]
}

// 采样真实运动轨迹，再按当前相机投影。旋转人体或左右换侧后拖动方向自然跟随。
const STEPS = 48
export function dragPaths(movement) {
  const paths = []
  for (let i = 0; i <= STEPS; i++) {
    segments(movement, i / STEPS).forEach(([base, tip], j) => {
      paths[j] ??= []
      paths[j].push({ base, tip })
    })
  }
  return paths
}

export function projectPaths(paths, camera, yaw, size) {
  const scale = size.y / (2 * camera.top)
  const c = Math.cos(yaw)
  const s = Math.sin(yaw)
  const screen = ({ x, y, z }) => ({
    x: size.x / 2 + (x * c + z * s - camera.position.x) * scale,
    y: size.y / 2 - (y - camera.position.y) * scale,
  })
  return paths.map((path) => path.map(({ base, tip }) => ({ base: screen(base), tip: screen(tip) })))
}

function between(a, b, t) {
  return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t }
}

function onSegment(p, a, b) {
  const x = b.x - a.x, y = b.y - a.y
  const t = ((p.x - a.x) * x + (p.y - a.y) * y) / (x * x + y * y || 1)
  return Math.min(1, Math.max(0, t))
}

function sample(path, t) {
  const i = Math.min(STEPS - 1, Math.floor(t * STEPS))
  const f = t * STEPS - i
  return { base: between(path[i].base, path[i + 1].base, f), tip: between(path[i].tip, path[i + 1].tip, f) }
}

export function handleAt(path, t) {
  return sample(path, t).tip
}

// 可抓住整段肢体。沿所抓位置的弧线反求进度，保留落指偏移，避免接管时姿势跳变。
export function grabLimb(paths, t, point) {
  let best = 30
  let track
  for (const path of paths) {
    const { base, tip } = sample(path, t)
    const u = onSegment(point, base, tip)
    const hit = between(base, tip, u)
    const dist = Math.hypot(point.x - hit.x, point.y - hit.y)
    if (dist > best) continue
    best = dist
    track = path.map((row) => between(row.base, row.tip, Math.max(.26, u)))
  }
  if (!track) return null
  const first = track[0], last = track[STEPS]
  const distance = Math.hypot(last.x - first.x, last.y - first.y)
  // 正对旋转轴或肩胛滑动等短行程，要留足手指微调的余量。
  if (distance < 14) {
    if (distance < 4) return (_, dy) => Math.max(0, Math.min(1, t - dy / 100))
    return (dx, dy) => Math.max(0, Math.min(1, t + (dx * (last.x - first.x) + dy * (last.y - first.y)) / (32 * distance)))
  }
  const i = Math.min(STEPS - 1, Math.floor(t * STEPS))
  const start = between(track[i], track[i + 1], t * STEPS - i)
  let previous = t
  return (dx, dy) => {
    const p = { x: start.x + dx, y: start.y + dy }
    let min = Infinity
    let next = previous
    for (let i = 0; i < STEPS; i++) {
      const f = onSegment(p, track[i], track[i + 1])
      const q = between(track[i], track[i + 1], f)
      const value = (i + f) / STEPS
      const score = Math.hypot(q.x - p.x, q.y - p.y) + 3 * Math.abs(value - previous)
      if (score < min) {
        min = score
        next = value
      }
    }
    previous = next
    return next
  }
}
