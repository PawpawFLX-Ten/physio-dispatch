import { BatchedMesh, Group, Mesh, MeshStandardMaterial, SphereGeometry } from "three"
import { CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js"
import { BONE, MUSCLE, restingColor } from "./presentation.js"

function createDomLabel() {
  const badge = document.createElement("div")
  badge.className = "body-stage-label"
  return new CSS2DObject(badge)
}

// 每次挂载拥有这里创建的批缓冲、材质、穴位球和标签；蓝图中的输入几何始终只读共享。
export function instantiateBodyBlueprint(blueprint, figure, { createLabel = createDomLabel } = {}) {
  const geometries = new Set()
  const materials = new Set()
  const batchedMeshes = []
  const levels = []
  const markers = []
  const pickMeshes = []
  const labelAnchors = new Map()
  let disposed = false

  function dispose() {
    if (disposed) return
    disposed = true
    for (const geometry of geometries) geometry.dispose()
    for (const material of materials) material.dispose()
    for (const batched of batchedMeshes) batched.dispose()
    geometries.clear()
    materials.clear()
    batchedMeshes.length = 0
  }

  function trackMaterial(material) {
    materials.add(material)
    return material
  }

  try {
    const rig = new Group()
    const content = new Group()
    rig.add(content)
    rig.scale.setScalar(blueprint.scale)
    rig.position.copy(blueprint.shift)
    const boneMat = trackMaterial(new MeshStandardMaterial({ color: BONE, roughness: 0.72, metalness: 0.02 }))
    const muscleMat = trackMaterial(new MeshStandardMaterial({ color: MUSCLE, roughness: 0.58, metalness: 0.02 }))
    let contextMeshCount = 0

    function mountGroup(group, material, base) {
      if (!group.pieces.length) return
      const reduced = blueprint.motion ? group.pieces.map(({ geometry }) => blueprint.motion.get(geometry)) : []
      const batched = new BatchedMesh(
        group.pieces.length,
        group.vertexCount + reduced.reduce((sum, g) => sum + g.attributes.position.count, 0),
        Math.max(group.indexCount, 1) + reduced.reduce((sum, g) => sum + g.index.count, 0),
        material,
      )
      for (const piece of group.pieces) {
        const geometryId = batched.addGeometry(piece.geometry)
        const instanceId = batched.addInstance(geometryId)
        batched.setMatrixAt(instanceId, piece.matrix)
        if (reduced.length) {
          const motionId = batched.addGeometry(reduced[instanceId])
          levels.push({ batched, instanceId, geometryId, motionId })
        }
      }
      batched.computeBoundingSphere()
      batched.userData.targetId = group.targetId
      batched.userData.side = group.side
      batched.userData.tissue = group.tissue
      content.add(batched)
      batchedMeshes.push(batched)
      if (group.targetId) {
        pickMeshes.push(batched)
        markers.push({ id: group.targetId, material, base, side: group.side, tissue: group.tissue })
      } else {
        contextMeshCount += 1
      }
    }

    for (const group of blueprint.contextGroups) {
      mountGroup(group, group.tissue === "bone" ? boneMat : muscleMat, null)
    }
    for (const group of blueprint.pickGroups) {
      const base = restingColor(group.targetId, group.tissue)
      const material = trackMaterial(new MeshStandardMaterial({ color: base, roughness: 0.62, metalness: 0.02 }))
      mountGroup(group, material, base)
    }
    figure.add(rig)

    for (const marker of blueprint.customMarkers) {
      const geometry = new SphereGeometry(marker.radius, marker.invisible ? 16 : 18, marker.invisible ? 12 : 14)
      geometries.add(geometry)
      const base = restingColor(marker.id, marker.invisible ? "bone" : "node")
      const material = trackMaterial(new MeshStandardMaterial(marker.invisible
        ? { transparent: true, opacity: 0, depthWrite: false }
        : { color: base, roughness: 0.45, metalness: 0.02 }))
      const mesh = new Mesh(geometry, material)
      mesh.position.copy(marker.point)
      mesh.userData.targetId = marker.id
      mesh.userData.side = marker.side
      figure.add(mesh)
      pickMeshes.push(mesh)
      markers.push({ id: marker.id, material, base, side: marker.side, markerMesh: mesh, invisible: marker.invisible })
    }

    for (const [key, anchor] of blueprint.labelAnchors) {
      const label = createLabel(key, anchor)
      label.position.copy(anchor)
      label.visible = false
      figure.add(label)
      labelAnchors.set(key, label)
    }

    function setMotionDetail(moving) {
      for (const { batched, instanceId, geometryId, motionId } of levels) {
        batched.setGeometryIdAt(instanceId, moving ? motionId : geometryId)
      }
    }
    return { boneMat, muscleMat, markers, pickMeshes, labelAnchors, contextMeshCount, batchedMeshes, setMotionDetail, dispose }
  } catch (error) {
    dispose()
    throw error
  }
}
