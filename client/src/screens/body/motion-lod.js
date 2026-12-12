import { BufferAttribute, BufferGeometry } from "three"

// 每段记录为：原顶点数、索引数、原顶点编号。只提取索引实际引用的位置和法线，
// 将小网格一起放进原来的批缓冲，切换精度时不重传到 GPU。
export function motionGeometries(blueprint, buffer) {
  if (!buffer || buffer.byteLength % 2) return null
  const data = new Uint16Array(buffer)
  const geometries = new Map()
  let offset = 0
  for (const group of [...blueprint.contextGroups, ...blueprint.pickGroups]) {
    for (const { geometry } of group.pieces) {
      const count = data[offset++]
      const length = data[offset++]
      if (count !== geometry.attributes.position.count || !length || length % 3 || offset + length > data.length) return null
      const vertices = []
      const ids = new Uint16Array(count)
      const index = new Uint16Array(length)
      for (let i = 0; i < length; i++) {
        const src = data[offset++]
        if (src >= count) return null
        if (!ids[src]) ids[src] = vertices.push(src)
        index[i] = ids[src] - 1
      }
      const result = new BufferGeometry()
      result.setIndex(new BufferAttribute(index, 1))
      for (const [name, src] of Object.entries(geometry.attributes)) {
        const dst = new BufferAttribute(new src.array.constructor(vertices.length * src.itemSize), src.itemSize, src.normalized)
        for (const [i, v] of vertices.entries()) {
          for (let j = 0; j < src.itemSize; j++) dst.setComponent(i, j, src.getComponent(v, j))
        }
        result.setAttribute(name, dst)
      }
      geometries.set(geometry, result)
    }
  }
  return offset === data.length ? geometries : null
}
