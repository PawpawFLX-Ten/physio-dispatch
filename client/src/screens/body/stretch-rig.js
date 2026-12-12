import {
  Box3, FramebufferTexture, Matrix4, Mesh, MeshBasicMaterial, PlaneGeometry, ShaderMaterial,
  Vector2, Vector3, Vector4, WebGLRenderTarget,
} from "three"
import { chainPose, jointSetup } from "./kinematics.js"

// 默认帧缓冲已经完成色彩转换与透明混合，原样回放 RGBA，避免再次转成 sRGB。
function captureBackground(renderer) {
  const { width, height } = renderer.domElement
  const texture = new FramebufferTexture(width, height)
  renderer.copyFramebufferToTexture(texture)
  const layer = new Mesh(new PlaneGeometry(2, 2), new ShaderMaterial({
    uniforms: { snapshot: { value: texture } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0., 1.); }",
    fragmentShader: "uniform sampler2D snapshot; varying vec2 vUv; void main() { gl_FragColor = texture2D(snapshot, vUv); }",
    depthTest: false, depthWrite: false,
  }))
  layer.frustumCulled = false
  layer.renderOrder = -1
  return { layer, texture }
}

// 关节附近只有软组织做混合，独立骨块按烘焙后的中心选取一个刚体矩阵。
const skin = `
uniform mat4 shin, thigh, trunk, chest, leftBlade, rightBlade, leftArm, rightArm;
uniform bool chain;
uniform int region;
mat4 blendParts(mat4 a, mat4 b, float t) { return a * (1. - t) + b * t; }
mat4 segment(vec3 pos, vec3 center) {
  float x = abs(center.x), y = center.y;
  mat4 arm = center.x > 0. ? leftArm : rightArm;
  mat4 blade = center.x > 0. ? leftBlade : rightBlade;
  if (isBone) {
    if (x > .16 && y > .6) return arm;
    if (y < .1) return mat4(1.);
    if (y < .44) return shin;
    if (y < .8) return thigh;
    if (y < 1.12) return trunk;
    if (x > .096 && y > 1.30 && y < 1.34) return blade;
    if (x > .073 && y > 1.37 && y < 1.39)
      return blendParts(chest, blade, smoothstep(.01, .15, abs(pos.x)));
    return chest;
  }
  if (region == 1) {
    mat4 lower = blendParts(mat4(1.), shin, smoothstep(.045, .139, pos.y));
    mat4 leg = blendParts(lower, thigh, smoothstep(.358, .521, pos.y));
    return blendParts(leg, trunk, smoothstep(.765, .93, pos.y));
  }
  if (region == 2) return arm;
  if (region == 3) {
    mat4 girdle = blendParts(chest, blade, smoothstep(.032, .133, abs(pos.x)));
    return blendParts(girdle, arm, smoothstep(.147, .211, abs(pos.x)));
  }
  if (region == 4) return blendParts(chest, blade, smoothstep(.025, .123, abs(pos.x)));
  // 前锯肌起于肋骨，仅肩胛骨内侧缘附近随肩胛上旋。
  if (region == 5) return blendParts(chest, blade, smoothstep(1.17, 1.34, pos.y) * (1. - smoothstep(-.11, -.036, pos.z)));
  return blendParts(trunk, chest, smoothstep(1.01, 1.23, pos.y));
}
`

// 在归一化的身体坐标内旋转，左右侧共用一套关节定义。肌腹中段随动作轻微收窄或鼓起，
// 两端逐渐回到原网格；不把骨骼或整条肢体拉伸。只是示意，并非肌纤维长度计算。
const transform = `
#ifdef USE_BATCHING
  if (animated) {
    vec3 pos = (batchingMatrix * vec4(position, 1.0)).xyz * fit.w + fit.xyz;
    float t = dot(abs(pos), ramp.xyz);
    float weight = ramp.w == 0.0 ? 1.0 : smoothstep(blendBand.x, blendBand.y, t);
    if (ramp.w < 0.) weight = 1. - weight;
    if (belly.w != 0.) {
      vec3 rel = pos - belly.xyz;
      float u = dot(rel, fiber.xyz) / fiber.w;
      float section = max(0., 1. - u*u);
      vec3 axial = fiber.xyz * (u * fiber.w);
      vec3 delta = (rel - 1.43 * axial) * (belly.w * phase * section);
      batchingMatrix[3].xyz += delta / fit.w;
    }
    if (chain) {
      mat4 part = segment(pos, batchingMatrix[3].xyz * fit.w + fit.xyz);
      batchingMatrix = part * batchingMatrix;
    } else {
    // 肩旋转先将肘固定在屈曲位，前臂作为可见的转向参照。
    if (bentElbow && ramp.w == 0.) {
      float bendWeight = isBone ? step(batchingMatrix[3].y * fit.w + fit.y, 1.095)
                               : 1. - smoothstep(1.04, 1.17, pos.y);
      float b = -1.46 * bendWeight;
      mat3 bend = mat3(1.,0.,0., 0.,cos(b),sin(b), 0.,-sin(b),cos(b));
      vec3 elbow = (vec3(.21 * sign(origin.x),1.095,-.04) - fit.xyz) / fit.w;
      batchingMatrix = mat4(bend) * batchingMatrix;
      batchingMatrix[3].xyz += elbow - bend * elbow;
    }
    float angle = axis.w * weight;
    float c = cos(angle), s = sin(angle);
    vec3 a = axis.xyz;
    mat3 rot = mat3(c) + (1.-c)*outerProduct(a,a) +
      s * mat3(0.,a.z,-a.y, -a.z,0.,a.x, a.y,-a.x,0.);
    vec3 pivot = (origin - fit.xyz) / fit.w;
    batchingMatrix = mat4(rot) * batchingMatrix;
    batchingMatrix[3].xyz += pivot - rot * pivot + slide * weight / fit.w;
    }
  }
#endif
`

const ARM = new Set(["biceps-brachii", "triceps-brachii", "brachioradialis", "forearm-flexors", "forearm-extensors"])
const SHOULDER = new Set(["shoulder", "supraspinatus", "infraspinatus", "subscapularis", "teres-major", "teres-minor", "pectoralis-major"])
const SCAPULA = new Set([...SHOULDER, "trapezius", "levator-scap", "rhomboid", "serratus", "pectoralis-minor"])
const LEG = new Set(["quad", "hamstring", "adductors", "sartorius", "popliteus", "gastroc", "soleus",
  "tib-anterior", "tib-posterior", "fdl", "edl", "fibularis", "knee", "glute-med", "glute", "iliopsoas", "piriformis"])

// 骨块按中心筛选，跨关节组织按包围盒筛选。返回各顶点的渐变方向或刚性随动。
function bandFor({ x, y, min, max }, { targetId: id, side, tissue }, { action, side: activeSide }) {
  const bone = tissue === "bone"
  const sx = x * (activeSide === "left" ? 1 : -1)
  const arm = id ? ARM.has(id) : sx > .16 && y > .6
  const [low, high] = action.blend
  if (action.id === "trunk") {
    if (id ? ARM.has(id) : Math.abs(x) > .16 && y > .6) return "rigid"
    if (bone) return y > action.pivot[1] ? "rigid" : null
    return max > low ? "up" : null
  }
  if (action.id === "neck") {
    if (bone) return y > action.pivot[1] ? "rigid" : null
    return max > low ? "up" : null
  }
  if (side ? side !== activeSide : sx < .008) return null
  if (["shoulder", "shoulder-turn", "scapula"].includes(action.id)) {
    if (arm) return "rigid"
    if (action.id === "scapula") {
      if (!id && y > 1.27 && y < 1.41 && sx > .073) return "rigid"
      return SCAPULA.has(id) ? "out" : null
    }
    return SHOULDER.has(id) ? "out" : null
  }
  const upper = action.id === "elbow" || action.id === "wrist"
  if (upper ? !arm : id ? !LEG.has(id) : sx >= .17) return null
  if (bone) return y < (action.id === "wrist" ? .88 : action.pivot[1]) ? "rigid" : null
  return min < high ? "down" : null
}

const RAMPS = { rigid: [0, 0, 0, 0], down: [0, 1, 0, -1], up: [0, 1, 0, 1], out: [1, 0, 0, 1] }

export function bindStretchRig(instance, blueprint) {
  const { shift, scale } = blueprint
  const fit = new Matrix4().makeScale(scale, scale, scale).setPosition(shift)
  const inverse = fit.clone().invert()
  const uniform = {
    fit: { value: new Vector4(shift.x, shift.y, shift.z, scale) },
    origin: { value: new Vector3() },
    axis: { value: new Vector4(1, 0, 0, 0) },
    slide: { value: new Vector3() },
    blendBand: { value: new Vector2() },
    animated: { value: false },
    bentElbow: { value: false },
    phase: { value: 0 },
    chain: { value: false },
  }
  for (const key of Object.keys(chainPose("squat", 0))) uniform[key] = { value: new Matrix4() }
  const matrix = new Matrix4()
  const box = new Box3()
  const batches = instance.batchedMeshes.map((mesh) => {
    const { material } = mesh
    const id = mesh.userData.targetId
    const local = {
      ramp: { value: new Vector4() }, belly: { value: new Vector4() }, fiber: { value: new Vector4() },
      isBone: { value: mesh.userData.tissue === "bone" },
      region: { value: LEG.has(id) ? 1 : ARM.has(id) ? 2 : SHOULDER.has(id) ? 3 : id === "serratus" ? 5 : SCAPULA.has(id) ? 4 : 0 },
    }
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniform, local)
      shader.vertexShader = `
        uniform vec4 fit, axis, ramp, belly, fiber;
        uniform vec3 origin, slide;
        uniform vec2 blendBand;
        uniform float phase;
        uniform bool animated, bentElbow, isBone;
        ${skin}
        ${shader.vertexShader.replace("#include <batching_vertex>", `#include <batching_vertex>\n${transform}`)}
      `
    }
    const bounds = new Box3()
    const parts = Array.from({ length: mesh.instanceCount }, (_, index) => {
      mesh.getMatrixAt(index, matrix)
      mesh.getBoundingBoxAt(mesh.getGeometryIdAt(index), box).applyMatrix4(matrix)
      box.min.multiplyScalar(scale).add(shift)
      box.max.multiplyScalar(scale).add(shift)
      bounds.union(box)
      const { x, y } = box.getCenter(new Vector3())
      return { x, y, min: box.min.y, max: box.max.y }
    })
    const center = bounds.getCenter(new Vector3())
    const size = bounds.getSize(new Vector3())
    const across = size.x > size.y
    local.belly.value.set(center.x, center.y, center.z, 0)
    local.fiber.value.set(across ? 1 : 0, across ? 0 : 1, 0, Math.max(.01, size.x, size.y) / 2)
    return { mesh, material, parts, local }
  })

  function prepare(movement) {
    const { action, actors, chain } = movement
    uniform.chain.value = Boolean(chain)
    if (!chain) {
      const { origin, axis } = jointSetup(movement)
      uniform.origin.value.copy(origin)
      uniform.bentElbow.value = action.id === "shoulder-turn"
      uniform.blendBand.value.fromArray(action.blend)
      uniform.axis.value.set(axis.x, axis.y, axis.z, 0)
    }
    for (const batch of batches) {
      const { mesh, parts, local } = batch
      const { targetId, side: partSide, tissue } = mesh.userData
      const actor = tissue === "muscle" && actors.find((item) => item.targetId === targetId && item.side === partSide)
      batch.actor = Boolean(actor)
      const bulge = chain ? .09 : .16
      local.belly.value.w = !actor || actor.direction === "steady" ? 0 : actor.direction === "shorten" ? bulge : -bulge
      for (const part of parts) {
        if (chain) {
          part.moving = action.id === "reach" ? part.max > 1 || ARM.has(targetId) || (tissue === "bone" && Math.abs(part.x) > .16 && part.y > .6)
            : tissue !== "bone" || part.y > .1
          continue
        }
        const band = bandFor(part, mesh.userData, movement)
        part.moving = !!(band || actor)
        if (part.moving) local.ramp.value.fromArray(RAMPS[band || "down"])
      }
    }
  }

  function positionFor(movement, amount) {
    if (movement.chain) {
      const pose = chainPose(movement.action.id, amount)
      for (const [key, transform] of Object.entries(pose)) {
        uniform[key].value.multiplyMatrices(inverse, transform).multiply(fit)
      }
      uniform.phase.value = amount
      return
    }
    const [start, end] = movement.range
    const position = start + (end - start) * amount
    const sliding = movement.action.axis === "slide"
    const slide = sliding ? position : 0
    uniform.slide.value.set(slide * (movement.side === "left" ? .38 : -.38), 0, slide)
    uniform.axis.value.w = sliding ? 0 : position
    uniform.phase.value = movement.action.reverse || movement.forward ? amount : amount - 1
  }

  function showLayer(moving) {
    uniform.animated.value = moving === true
    // 同一材质分两次绘制，活动肢体的骨性轮廓比静止的对侧更清晰。
    if (moving != null) instance.boneMat.opacity = moving ? .36 : .11
    for (const { mesh, parts } of batches) {
      let visible = false
      parts.forEach((part, index) => {
        const show = moving == null || moving === part.moving
        mesh.setVisibleAt(index, show)
        visible ||= show
      })
      mesh.visible = visible
      // 转动后的手脚可能在原来的包围盒之外。
      mesh.frustumCulled = mesh.perObjectFrustumCulled = !moving
    }
  }

  // 把半透明背景留在 GPU，只在换视角或动作时重画；播放和拖进度只重画活动肢段。
  let backdrop = null
  let lastMotion = null
  let lightweight = false
  let dirty = true
  function dropBackdrop() {
    if (!backdrop) return
    backdrop.layer.removeFromParent()
    backdrop.layer.geometry.dispose()
    backdrop.layer.material.dispose()
    backdrop.texture.dispose()
    backdrop = null
  }
  function render(renderer, scene, camera, movement, amount, fast) {
    if (lightweight !== fast) {
      lightweight = fast
      instance.setMotionDetail(fast)
      dirty = true
    }
    if (movement !== lastMotion) {
      lastMotion = movement
      if (movement) prepare(movement)
      dirty = true
    }
    if (!movement) {
      if (backdrop) {
        showLayer(null)
        dropBackdrop()
      }
    } else {
      if (dirty || !backdrop) {
        backdrop?.layer.removeFromParent()
        showLayer(false)
        renderer.render(scene, camera)
        const { width, height } = renderer.domElement
        if (!backdrop || backdrop.texture.image.width !== width || backdrop.texture.image.height !== height) {
          dropBackdrop()
          backdrop = captureBackground(renderer)
        } else {
          renderer.copyFramebufferToTexture(backdrop.texture)
        }
        scene.add(backdrop.layer)
        showLayer(true)
        dirty = false
      }
      positionFor(movement, amount)
    }
    renderer.render(scene, camera)
  }
  // 普通射线只认识静止网格。演示中按需渲染指尖下的一个像素，用同一顶点变换辨认肌肉。
  const pixel = new Uint8Array(4)
  const target = new WebGLRenderTarget(1, 1)
  function pick(renderer, scene, camera, pointer, musclesOnly = false) {
    if (!backdrop) return null
    const eye = camera.clone()
    const { width, height } = renderer.domElement
    eye.setViewOffset(width, height, Math.floor((pointer.x + 1) * width / 2), Math.floor((1 - pointer.y) * height / 2), 1, 1)
    const previous = renderer.autoClear
    try {
      backdrop.layer.visible = false
      for (const [i, batch] of batches.entries()) {
        if (!batch.pick) {
          batch.pick = new MeshBasicMaterial()
          batch.pick.color.setRGB((i + 1) / 255, 0, 0)
          batch.pick.onBeforeCompile = batch.material.onBeforeCompile
        }
        batch.mesh.material = batch.pick
      }
      renderer.setRenderTarget(target)
      renderer.autoClear = false
      renderer.clear()
      // 透视中的高亮肌群优先于覆盖它的半透明组织，尤其是肩袖和小腿深层。
      for (const pass of ["static", "moving", "actors", "primary"]) {
        showLayer(pass !== "static")
        for (const { mesh, actor, material } of batches) {
          if (!material.visible || !mesh.userData.targetId || (musclesOnly && mesh.userData.tissue !== "muscle") ||
              (pass === "actors" && !actor) ||
              (pass === "primary" && material.transparent)) mesh.visible = false
        }
        renderer.clearDepth()
        renderer.render(scene, eye)
      }
      renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel)
      return batches[pixel[0] - 1]?.mesh.userData
    } finally {
      renderer.setRenderTarget(null)
      renderer.autoClear = previous
      for (const { mesh, material } of batches) mesh.material = material
      backdrop.layer.visible = true
      showLayer(true)
    }
  }
  function dispose() {
    dropBackdrop()
    for (const batch of batches) batch.pick?.dispose()
    target.dispose()
  }
  return { render, pick, dispose, invalidate: () => { dirty = true } }
}
