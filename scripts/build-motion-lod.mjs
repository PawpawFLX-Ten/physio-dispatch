// 仅导出运动时要画的三角形索引，位置、法线、左右侧和拾取仍复用原 GLB。
import { readFile, writeFile } from "node:fs/promises"
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js"
import { MeshoptSimplifier } from "meshoptimizer/simplifier"
import { BODY_FILES } from "../shared/body-map.js"
import { buildBodyBlueprint } from "../client/src/screens/body/model-blueprint.js"

const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
const models = await Promise.all(BODY_FILES.map(async (file) => {
  const bytes = await readFile(new URL(`../client/public/body/${file}`, import.meta.url))
  const { scene } = await loader.parseAsync(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), "")
  return { file, scene }
}))
const { contextGroups, pickGroups } = buildBodyBlueprint(models)
const chunks = []
let before = 0
let after = 0
await MeshoptSimplifier.ready
for (const group of [...contextGroups, ...pickGroups]) {
  for (const { geometry } of group.pieces) {
    const p = geometry.attributes.position
    const vertices = new Float32Array(p.count * 3)
    for (let i = 0; i < p.count; i++) {
      vertices[i * 3] = p.getX(i)
      vertices[i * 3 + 1] = p.getY(i)
      vertices[i * 3 + 2] = p.getZ(i)
    }
    const src = new Uint32Array(geometry.index.array)
    const target = Math.max(24, Math.round(src.length / 3 * (group.tissue === "bone" ? .018 : .035)))
    const [indices] = MeshoptSimplifier.simplify(src, vertices, 3, target * 3, .055, ["Permissive", "Prune", "RegularizeLight"])
    if (!indices.length || p.count > 65535 || indices.length > 65535) throw new Error(`无法生成运动索引：${group.targetId}`)
    const chunk = new Uint16Array(2 + indices.length)
    chunk.set([p.count, indices.length])
    chunk.set(indices, 2)
    chunks.push(Buffer.from(chunk.buffer))
    before += src.length / 3
    after += indices.length / 3
  }
}
const data = Buffer.concat(chunks)
await writeFile(new URL("../client/src/screens/body/motion-lod.bin", import.meta.url), data)
console.log(`全身动画：${before} → ${after} 个三角形，索引 ${data.length} 字节`)
