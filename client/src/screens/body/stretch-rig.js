import { Box3, FramebufferTexture, Matrix4, Mesh, PlaneGeometry, ShaderMaterial, Vector2, Vector3, Vector4 } from "three"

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

// 对实例的批处理矩阵施加关节旋转，顶点与法线共用同一变换。
// 骨块按中心整体旋转，肌肉按顶点在关节附近渐变。蓝图和用于拾取的原网格始终只读。
const transform = `
#ifdef USE_BATCHING
  if (joint.z != 0.0) {
    vec3 pos = (batchingMatrix * vec4(position, 1.0)).xyz * fit.w + fit.xyz;
    float weight = isBone ? 1.0 : 1.0 - smoothstep(blendBand.x, blendBand.y, pos.y);
    float angle = joint.z * weight;
    float c = cos(angle), s = sin(angle);
    mat3 rot = mat3(1.,0.,0., 0.,c,s, 0.,-s,c);
    vec3 pivot = (vec3(0.,joint.xy) - fit.xyz) / fit.w;
    batchingMatrix = mat4(rot) * batchingMatrix;
    batchingMatrix[3].xyz += pivot - rot * pivot;
  }
#endif
`

export function bindStretchRig(instance, blueprint) {
  const { shift, scale } = blueprint
  const uniform = {
    fit: { value: new Vector4(shift.x, shift.y, shift.z, scale) },
    joint: { value: new Vector3() },
    blendBand: { value: new Vector2() },
  }
  const matrix = new Matrix4()
  const box = new Box3()
  const batches = instance.batchedMeshes.map((mesh) => {
    const { material } = mesh
    const bone = material === instance.boneMat
    material.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, uniform, { isBone: { value: bone } })
      shader.vertexShader = `
        uniform vec4 fit;
        uniform vec3 joint;
        uniform vec2 blendBand;
        uniform bool isBone;
        ${shader.vertexShader.replace("#include <batching_vertex>", `#include <batching_vertex>\n${transform}`)}
      `
    }
    // 此版量化网格以各自的中心为原点。骨块按中心分组，跨关节肌肉按最低点分组。
    const parts = Array.from({ length: mesh.instanceCount }, (_, index) => {
      mesh.getMatrixAt(index, matrix)
      mesh.getBoundingBoxAt(mesh.getGeometryIdAt(index), box).applyMatrix4(matrix)
      const x = matrix.elements[12] * scale + shift.x
      const y = (bone ? matrix.elements[13] : box.min.y) * scale + shift.y
      return { x, y }
    })
    return { mesh, bone, parts }
  })

  function showLayer(movement, side, moving) {
    for (const { mesh, bone, parts } of batches) {
      let visible = false
      parts.forEach(({ x, y }, index) => {
        const sx = side === "right" ? -x : x
        const limb = movement?.arm ? sx > .16 : sx > .01 && sx < .17
        const moves = movement && limb && y < (bone ? movement.joint[0] : movement.blend[1])
        const show = !movement || moving === moves
        mesh.setVisibleAt(index, show)
        visible ||= show
      })
      mesh.visible = visible
      // 转动后的手脚可能在原来的包围盒之外。
      mesh.frustumCulled = mesh.perObjectFrustumCulled = !moving
    }
  }

  // 固定视角下超过九成的三角形是静止的。把半透明背景留在 GPU，
  // 只在旋转、缩放、换侧或换动作时重画；播放和拖进度只重画活动肢段。
  let backdrop = null
  let dirty = true
  function dispose() {
    if (!backdrop) return
    backdrop.layer.removeFromParent()
    backdrop.layer.geometry.dispose()
    backdrop.layer.material.dispose()
    backdrop.texture.dispose()
    backdrop = null
  }
  function render(renderer, scene, camera, movement, side, amount) {
    const joint = uniform.joint.value
    if (!movement) {
      if (backdrop) {
        showLayer(null, null, false)
        dispose()
      }
      joint.z = 0
    } else {
      if (dirty || !backdrop) {
        backdrop?.layer.removeFromParent()
        showLayer(movement, side, false)
        joint.z = 0
        renderer.render(scene, camera)
        const { width, height } = renderer.domElement
        if (!backdrop || backdrop.texture.image.width !== width || backdrop.texture.image.height !== height) {
          dispose()
          backdrop = captureBackground(renderer)
        } else {
          renderer.copyFramebufferToTexture(backdrop.texture)
        }
        scene.add(backdrop.layer)
        showLayer(movement, side, true)
        uniform.blendBand.value.fromArray(movement.blend)
        dirty = false
      }
      joint.set(...movement.joint, movement.angle * amount)
    }
    renderer.render(scene, camera)
  }
  return { render, dispose, invalidate: () => { dirty = true } }
}
