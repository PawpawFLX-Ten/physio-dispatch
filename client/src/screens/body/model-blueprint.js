import { Box3, Matrix4, SphereGeometry, Vector3 } from "three"
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js"
import { hasSides, targetById, TARGETS } from "../../../../shared/catalog.js"
import { meshSlug, resolveMesh } from "../../../../shared/body-map.js"
import { markKey } from "../../../../shared/body-marks.js"
import { createPromiseCache } from "./promise-cache.js"
import { roundPoint, sideOf } from "./presentation.js"

const FOOT = /calcaneus|talus|navicular|cuboid|cuneiform|metatarsal|toe|sesamoid/

function unionBox(boxes) {
  const box = new Box3()
  for (const part of boxes) box.union(part)
  return box
}

function liftBox(box, scale, shift) {
  box.min.multiplyScalar(scale).add(shift)
  box.max.multiplyScalar(scale).add(shift)
  return box
}

function addAnchor(anchors, id, side, point) {
  const key = markKey(id, side)
  const points = anchors.get(key) || []
  points.push(point)
  anchors.set(key, points)
}

function prepareGroup(group, ownedGeometries, merge) {
  const pieces = []
  for (const bucket of group.buckets.values()) {
    const merged = bucket.geometries.length > 1 ? merge(bucket.geometries, false) : null
    // 只有 merge 新返回的几何归蓝图所有；原始 GLTF 几何仍归解析缓存所有。
    if (merged) ownedGeometries.add(merged)
    for (const geometry of merged ? [merged] : bucket.geometries) {
      pieces.push({ geometry, matrix: bucket.matrix })
    }
  }
  let vertexCount = 0
  let indexCount = 0
  for (const piece of pieces) {
    vertexCount += piece.geometry.getAttribute("position").count
    const index = piece.geometry.getIndex()
    indexCount += index ? index.count : 0
  }
  return {
    targetId: group.targetId,
    tissue: group.tissue,
    side: group.side,
    boxes: group.boxes,
    pieces,
    vertexCount,
    indexCount,
  }
}

function measureGroups(groups) {
  const measured = new Box3()
  for (const group of groups) {
    for (const piece of group.pieces) {
      const geometry = piece.geometry
      if (!geometry.boundingBox) geometry.computeBoundingBox()
      // BatchedMesh 的实例矩阵存在 Float32 纹理里；沿用同样的精度才能复现旧测量结果。
      const batchMatrix = new Matrix4().fromArray(piece.matrix.elements.map((value) => Math.fround(value)))
      measured.union(geometry.boundingBox.clone().applyMatrix4(batchMatrix))
    }
  }
  return measured
}

function buildPicks(anchors) {
  const byId = new Map()
  for (const [key, points] of anchors) {
    const id = String(key).split(":")[0]
    const list = byId.get(id) || []
    list.push(...points)
    byId.set(id, list)
  }
  const picks = {}
  // 可侧化目标优先取患者左侧，并保留锚点自己的患者侧别；镜像吸附据此取对侧。
  for (const { id } of TARGETS) {
    const points = byId.get(id)
    if (!points?.length) continue
    const target = targetById(id)
    const anchorSide = hasSides(target)
      ? anchors.has(markKey(id, "left"))
        ? "left"
        : anchors.has(markKey(id, "right"))
          ? "right"
          : sideOf(points[0], id)
      : null
    const sidePoints = anchorSide ? anchors.get(markKey(id, anchorSide)) : null
    const used = sidePoints?.length ? sidePoints : points
    const anchor = new Vector3()
    for (const point of used) anchor.add(point)
    anchor.multiplyScalar(1 / used.length)
    picks[id] = { ...roundPoint(anchor), side: anchorSide }
  }
  return picks
}

// 返回的蓝图跨挂载只读：几何、矩阵、包围盒和锚点都不能交给实例销毁或改写。
export function buildBodyBlueprint(models, { merge = mergeGeometries } = {}) {
  const ownedGeometries = new Set()
  try {
    const pickGroups = new Map()
    const contextGroups = new Map()
    const footBoxes = []
    for (const { file, scene: sourceScene } of models) {
      // 只在建蓝图时克隆一次，避免 traverse/updateMatrixWorld 改动解析缓存里的场景。
      const scene = sourceScene.clone(true)
      const meshes = []
      scene.traverse((obj) => {
        if (obj.isMesh) meshes.push(obj)
      })
      scene.updateMatrixWorld(true)
      // 根节点带着 Y-up 旋转和 0.001 缩放，网格节点自身都是恒等（构建时已烤进根）。
      const bakeRoot = scene.children.length === 1 ? scene.children[0].matrixWorld : null
      for (const mesh of meshes) {
        const name = mesh.userData.name || mesh.name || ""
        const decision = resolveMesh(name, file)
        if (decision.kind === "hide") continue
        const box = new Box3().setFromObject(mesh)
        if (FOOT.test(meshSlug(name))) footBoxes.push(box.clone())
        const matrix = bakeRoot && mesh.matrixWorld.equals(bakeRoot) ? bakeRoot.clone() : mesh.matrixWorld.clone()
        const matrixKey = matrix.elements.join(",")
        const map = decision.kind === "pick" ? pickGroups : contextGroups
        const side = decision.kind === "pick" ? sideOf(box.getCenter(new Vector3()), decision.targetId) : null
        const groupKey = decision.kind === "pick"
          ? `${decision.targetId}|${decision.tissue}|${side || "mid"}`
          : decision.tissue
        const group = map.get(groupKey) || {
          targetId: decision.kind === "pick" ? decision.targetId : null,
          tissue: decision.tissue,
          side,
          buckets: new Map(),
          boxes: [],
        }
        const bucket = group.buckets.get(matrixKey) || { matrix, geometries: [] }
        bucket.geometries.push(mesh.geometry)
        group.buckets.set(matrixKey, bucket)
        group.boxes.push(box)
        map.set(groupKey, group)
      }
    }

    // 同变换先合并一次；之后每次挂载只把这些只读件复制进自己的 BatchedMesh。
    const preparedPicks = [...pickGroups.values()].map((group) => prepareGroup(group, ownedGeometries, merge))
    const preparedContext = [...contextGroups.values()].map((group) => prepareGroup(group, ownedGeometries, merge))
    const measured = measureGroups([...preparedPicks, ...preparedContext])
    const height = measured.getSize(new Vector3()).y || 1
    const scale = 1.68 / height
    const fitted = measured.clone()
    fitted.min.multiplyScalar(scale)
    fitted.max.multiplyScalar(scale)
    const fittedValues = [fitted.min.x, fitted.min.y, fitted.min.z, fitted.max.x, fitted.max.y, fitted.max.z]
    const shift = new Vector3()
    if (fittedValues.every(Number.isFinite)) {
      shift.set(
        -(fitted.min.x + fitted.max.x) / 2,
        -fitted.min.y,
        -(fitted.min.z + fitted.max.z) / 2,
      )
    }

    const anchors = new Map()
    for (const group of preparedPicks) {
      group.boxes = group.boxes.map((box) => liftBox(box, scale, shift))
      for (const box of group.boxes) addAnchor(anchors, group.targetId, group.side, box.getCenter(new Vector3()))
    }
    for (const box of footBoxes) liftBox(box, scale, shift)

    const customMarkers = []
    const groupsOf = (id) => preparedPicks.filter((group) => group.targetId === id)
    const addCustomMarker = (id, point, radius, options = {}) => {
      const side = sideOf(point, id)
      customMarkers.push({ id, side, point, radius, ...options })
      addAnchor(anchors, id, side, point.clone())
    }
    for (const group of groupsOf("gastroc")) {
      const box = unionBox(group.boxes)
      const point = box.getCenter(new Vector3())
      const size = box.getSize(new Vector3())
      // 承山贴在腓肠肌下段外侧、再往后挪一点，避免挡在比目鱼肌中心射线上。
      point.y = box.min.y + size.y * 0.18
      point.x = point.x >= 0 ? box.max.x + 0.012 : box.min.x - 0.012
      point.z = box.min.z - 0.05
      addCustomMarker("chengshan", point, 0.014)
    }
    for (const group of groupsOf("quad")) {
      const box = unionBox(group.boxes)
      const point = box.getCenter(new Vector3())
      point.x = point.x >= 0 ? box.max.x + 0.02 : box.min.x - 0.02
      addCustomMarker("itband", point, 0.028)
    }
    const footBySide = new Map()
    for (const box of footBoxes) {
      const side = sideOf(box.getCenter(new Vector3()), "plantar")
      const union = footBySide.get(side) || new Box3()
      union.union(box)
      footBySide.set(side, union)
    }
    for (const box of footBySide.values()) {
      const point = box.getCenter(new Vector3())
      point.y = box.min.y + 0.02
      addCustomMarker("plantar", point, 0.03)
    }
    for (const group of groupsOf("knee")) {
      const point = unionBox(group.boxes).getCenter(new Vector3())
      addCustomMarker("knee", point, 0.055, { invisible: true })
    }

    const labelAnchors = new Map()
    for (const [key, points] of anchors) {
      const anchor = new Vector3()
      for (const point of points) anchor.add(point)
      anchor.multiplyScalar(1 / points.length)
      anchor.y += 0.03
      labelAnchors.set(key, anchor)
    }

    const bounds = measured.clone()
    bounds.min.multiplyScalar(scale).add(shift)
    bounds.max.multiplyScalar(scale).add(shift)
    for (const marker of customMarkers) {
      const geometry = new SphereGeometry(marker.radius, marker.invisible ? 16 : 18, marker.invisible ? 12 : 14)
      geometry.computeBoundingBox()
      bounds.union(geometry.boundingBox.clone().translate(marker.point))
      geometry.dispose()
    }

    return {
      pickGroups: preparedPicks,
      contextGroups: preparedContext,
      customMarkers,
      labelAnchors,
      picks: buildPicks(anchors),
      scale,
      shift,
      bounds,
    }
  } catch (error) {
    // 半成品不会进入缓存；仅清掉这次新建的合并几何，绝不 dispose GLTF 原几何。
    for (const geometry of ownedGeometries) geometry.dispose()
    throw error
  }
}

export function createBodyBlueprintLoader(loadModels, { build = buildBodyBlueprint } = {}) {
  const getOrCreate = createPromiseCache()
  return (version) => getOrCreate(version, async () => build(await loadModels(version)))
}
