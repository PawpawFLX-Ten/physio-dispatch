import test from "node:test"
import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { Box3, BoxGeometry, Group, Mesh, Object3D, Scene, Vector3 } from "three"
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js"
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js"
import {
  buildBodyBlueprint,
  createBodyBlueprintLoader,
} from "../client/src/screens/body/model-blueprint.js"
import { instantiateBodyBlueprint } from "../client/src/screens/body/model-instance.js"
import { motionGeometries } from "../client/src/screens/body/motion-lod.js"
import { ACTIONS, actionsFor, muscleFor, motionFor } from "../client/src/screens/body/movements.js"
import { CHAINS, chainMotion, phaseDirection } from "../client/src/screens/body/chains.js"
import { chainPose, dragPaths, grabLimb, projectPaths } from "../client/src/screens/body/kinematics.js"
import { TARGETS } from "../shared/catalog.js"
import { BODY_FILES } from "../shared/body-map.js"

test("所有可点位置都有肌肉演示，切换联动主角仍是同一个动作和同一组肌肉", () => {
  const actorSet = (motion) => motion.actors.map((row) => `${row.targetId}:${row.side}:${row.direction}`).sort()
  for (const { id, kind } of TARGETS) {
    const muscle = muscleFor(id)
    if (kind === "muscle") assert.equal(muscle, id)
    if (kind === "site" || kind === "node") assert.notEqual(muscle, id)
    const actions = actionsFor(muscle)
    assert.ok(actions.length > 0, id)
    for (const { id: actionId } of actions) {
      for (const direction of ["lengthen", "shorten"]) {
        const motion = motionFor(muscle, "right", direction, actionId)
        assert.ok(motion.partners.length, `${muscle} 缺少反向肌群`)
        for (const partner of motion.partners) {
          assert.notEqual(partner.direction, direction)
          const switched = motionFor(partner.targetId, partner.side, partner.direction, actionId)
          assert.equal(switched.action.id, actionId)
          assert.deepEqual(actorSet(switched), actorSet(motion))
        }
      }
    }
  }
})

test("跨关节的腘绳肌按所选动作联动，伸膝从屈膝位回到中立位", () => {
  const hip = motionFor("hamstring", "left", "lengthen")
  assert.equal(hip.title, "直膝屈髋")
  assert.deepEqual(hip.partners, [{ targetId: "iliopsoas", side: "left", direction: "shorten" }])
  const knee = motionFor("hamstring", "left", "lengthen", "knee")
  assert.equal(knee.title, "伸膝")
  assert.deepEqual(knee.partners, [{ targetId: "quad", side: "left", direction: "shorten" }])
  assert.equal(knee.range[1], 0)
  assert.deepEqual(knee.range, [...motionFor("quad", "left", "lengthen").range].reverse())
})

test("颈侧屈联动对侧，单独查看只高亮所点肌肉", () => {
  const neck = motionFor("scm", "left", "shorten")
  assert.deepEqual(neck.partners[0], { targetId: "scm", side: "right", direction: "lengthen" })
  const solo = motionFor("scm", "left", "shorten", "neck", false)
  assert.deepEqual(solo.actors, [{ targetId: "scm", side: "left", direction: "shorten" }])
  assert.deepEqual(solo.range, neck.range)
})

test("全身联动：双侧参与，起身时制动转为驱动，稳定肌不被标成缩短", () => {
  for (const action of CHAINS) {
    const { actors } = chainMotion(action)
    for (const { targetId, side, direction } of actors) {
      assert.ok(actionsFor(targetId).length)
      assert.ok(actors.some((a) => a.targetId === targetId && a.side !== side && a.direction === direction))
      assert.equal(phaseDirection(direction, true) === direction, direction === "steady")
    }
  }
  const squat = chainMotion(CHAINS.find((row) => row.id === "squat"))
  const quad = squat.actors.find((a) => a.targetId === "quad")
  assert.equal(quad.direction, "lengthen")
  assert.equal(phaseDirection(quad.direction, true), "shorten")
  assert.equal(squat.actors.find((a) => a.targetId === "erector-spinae").direction, "steady")
})

test("多关节运动全程踝不离地、各肢段共用关节中心，左右手对称", () => {
  for (const { id } of CHAINS) {
    for (const t of [0, .25, .5, .75, 1]) {
      const pose = chainPose(id, t)
      const pt = (part, ...xyz) => new Vector3(...xyz).applyMatrix4(pose[part])
      const ankle = new Vector3(.072, .069, -.028)
      assert.ok(ankle.distanceTo(ankle.clone().applyMatrix4(pose.shin)) < 1e-7)
      for (const [a, b, ...pivot] of [
        ["shin", "thigh", .08, .438, -.032], ["thigh", "trunk", .085, .867, -.033],
        ["leftBlade", "leftArm", .158, 1.355, -.034], ["rightBlade", "rightArm", -.158, 1.355, -.034],
      ]) assert.ok(pt(a, ...pivot).distanceTo(pt(b, ...pivot)) < 1e-7, `${id} ${a} ${b}`)
      const left = pt("leftArm", .255, .855, -.009)
      const right = pt("rightArm", -.255, .855, -.009)
      assert.ok(left.distanceTo(right.setX(-right.x)) < 1e-7)
      if (t === 1 && id === "reach") assert.ok(left.y > 1.68)
      if (t === 1 && id === "squat") assert.ok(pt("trunk", .085, .867, -.033).y < .6)
      if (t === 1 && id === "hinge") assert.ok(pt("chest", 0, 1.35, 0).z > .2)
    }
  }
})

test("左右镜像后的抓取点随真实轨迹前进和回退，空白处不接管手势", () => {
  const size = { x: 390, y: 566 }
  for (const action of ACTIONS) {
    for (const side of ["left", "right"]) {
      for (const direction of ["lengthen", "shorten"]) {
        const m = motionFor(action.shorten[0], side, direction, action.id)
        const top = Math.max(action.view.height, action.view.width * size.y / size.x) / 2
        const paths = projectPaths(dragPaths(m), { top, position: new Vector3() }, m.yaw * (side === "left" ? 1 : -1), size)
        const start = paths[0][0].tip, end = paths[0].at(-1).tip
        assert.equal(grabLimb(paths, 0, { x: -5000, y: -5000 }), null)
        assert.ok(grabLimb(paths, 0, start)(end.x - start.x, end.y - start.y) > .95, m.key)
        assert.ok(grabLimb(paths, 1, end)(start.x - end.x, start.y - end.y) < .05, m.key)
      }
    }
  }
})

function namedBox(name, x) {
  const geometry = new BoxGeometry(0.2, 1, 0.2)
  geometry.translate(x, 0, 0)
  const mesh = new Mesh(geometry)
  mesh.name = name
  return mesh
}

function modelWithPairs() {
  const scene = new Scene()
  const root = new Group()
  root.position.set(0.0123456789, 2.987654321, 0.234567891)
  root.scale.setScalar(0.50123456789)
  root.rotation.y = 0.123456789
  scene.add(root)
  const meshes = [
    namedBox("spine-trunk:quadriceps:isa:Q1", -0.3),
    namedBox("spine-trunk:quadriceps:isa:Q2", -0.1),
  ]
  root.add(...meshes)
  return { file: "knee.glb", scene, geometries: meshes.map((mesh) => mesh.geometry) }
}

function assertPoint(actual, expected) {
  assert.ok(Math.abs(actual.x - expected.x) < 1e-9, `${actual.x} != ${expected.x}`)
  assert.ok(Math.abs(actual.y - expected.y) < 1e-9, `${actual.y} != ${expected.y}`)
  assert.ok(Math.abs(actual.z - expected.z) < 1e-9, `${actual.z} != ${expected.z}`)
}

function trackDisposal(geometry, disposed) {
  geometry.dispose = () => disposed.push(geometry)
}

test("blueprint loader coalesces the same BODY_VERSION and isolates other versions", async () => {
  let release
  const gate = new Promise((resolve) => { release = resolve })
  const loads = []
  const builds = []
  const load = createBodyBlueprintLoader(async (version) => {
    loads.push(version)
    await gate
    return { version }
  }, {
    build: (models) => {
      builds.push(models.version)
      return models
    },
  })

  const first = load("v1")
  const sameFlight = load("v1")
  const otherVersion = load("v2")
  assert.strictEqual(first, sameFlight)
  assert.notStrictEqual(first, otherVersion)
  release()
  assert.deepEqual(await Promise.all([first, sameFlight, otherVersion]), [
    { version: "v1" },
    { version: "v1" },
    { version: "v2" },
  ])
  assert.deepEqual(loads.sort(), ["v1", "v2"])
  assert.deepEqual(builds.sort(), ["v1", "v2"])
  assert.strictEqual(load("v1"), first)
})

test("a rejected blueprint is evicted so a later mount can retry", async () => {
  let builds = 0
  const load = createBodyBlueprintLoader(async () => [], {
    build: () => {
      builds += 1
      if (builds === 1) throw new Error("normalize failed")
      return { ready: true }
    },
  })
  const first = load("v1")
  const sameFlight = load("v1")
  assert.strictEqual(first, sameFlight)
  const settled = await Promise.allSettled([first, sameFlight])
  assert.deepEqual(settled.map((result) => result.status), ["rejected", "rejected"])

  const retry = load("v1")
  assert.notStrictEqual(retry, first)
  assert.deepEqual(await retry, { ready: true })
  assert.equal(builds, 2)
})

test("cached normalization merges once and preserves measured bounds, picks and label anchors", async () => {
  const fixture = modelWithPairs()
  let merges = 0
  let builds = 0
  const load = createBodyBlueprintLoader(async () => [fixture], {
    build: (models) => {
      builds += 1
      return buildBodyBlueprint(models, {
        merge: (...args) => {
          merges += 1
          return mergeGeometries(...args)
        },
      })
    },
  })
  const [first, second] = await Promise.all([load("v1"), load("v1")])
  assert.strictEqual(first, second)
  assert.equal(builds, 1)
  assert.equal(merges, 1)
  assert.equal(first.pickGroups[0].pieces.length, 1)

  const figure = new Group()
  const instance = instantiateBodyBlueprint(first, figure, { createLabel: () => new Object3D() })
  figure.updateMatrixWorld(true)
  const measured = new Box3().setFromObject(figure)
  assertPoint(first.bounds.min, measured.min)
  assertPoint(first.bounds.max, measured.max)
  assert.ok(first.picks.quad)
  assert.ok(first.picks.itband)
  assert.ok(first.labelAnchors.has("quad:right"))
  const itband = first.customMarkers.find((marker) => marker.id === "itband")
  assert.ok(first.labelAnchors.has(`itband:${itband.side || "mid"}`))
  assert.equal(instance.contextMeshCount, 0)
  instance.dispose()
  assert.equal(merges, 1)
})

test("运动索引匹配实际人体分包，拖动减面，停下恢复全部原始网格", async () => {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const bytes = async (path) => new Uint8Array(await readFile(new URL(`../client/${path}`, import.meta.url))).buffer
  const models = await Promise.all(BODY_FILES.map(async (file) => {
    const { scene } = await loader.parseAsync(await bytes(`public/body/${file}`), "")
    return { file, scene }
  }))
  const blueprint = buildBodyBlueprint(models)
  const indices = await bytes("src/screens/body/motion-lod.bin")
  assert.equal(motionGeometries(blueprint, indices.slice(0, 32)), null)
  const motion = motionGeometries(blueprint, indices)
  assert.ok(motion, "请用 node scripts/build-motion-lod.mjs 重新生成运动索引")
  const instance = instantiateBodyBlueprint({ ...blueprint, motion }, new Group(), { createLabel: () => new Object3D() })
  const ranges = () => instance.batchedMeshes.flatMap((mesh) =>
    Array.from({ length: mesh.instanceCount }, (_, i) => mesh.getGeometryRangeAt(mesh.getGeometryIdAt(i))))
  const original = ranges()
  const count = (rows) => rows.reduce((n, row) => n + row.indexCount, 0)
  instance.setMotionDetail(true)
  const moving = ranges()
  assert.ok(moving.every((row) => row.indexCount > 0))
  assert.ok(count(moving) < count(original) / 10)
  instance.setMotionDetail(false)
  assert.deepEqual(ranges(), original)
  instance.dispose()
})

test("cached bounds include the actual tessellated marker surface", () => {
  const scene = new Scene()
  const root = new Group()
  scene.add(root)
  root.add(namedBox("spine-trunk:gastrocnemius:isa:G1", 0.2))
  const blueprint = buildBodyBlueprint([{ file: "knee.glb", scene }])
  const figure = new Group()
  const instance = instantiateBodyBlueprint(blueprint, figure, { createLabel: () => new Object3D() })
  figure.updateMatrixWorld(true)
  const measured = new Box3().setFromObject(figure)
  assertPoint(blueprint.bounds.min, measured.min)
  assertPoint(blueprint.bounds.max, measured.max)
  assert.ok(blueprint.picks.chengshan)
  instance.dispose()
})

test("mount disposal owns batches and materials but never disposes shared geometry", () => {
  const fixture = modelWithPairs()
  const blueprint = buildBodyBlueprint([fixture])
  const shared = new Set([
    ...fixture.geometries,
    ...blueprint.pickGroups.flatMap((group) => group.pieces.map((piece) => piece.geometry)),
  ])
  const disposedShared = []
  for (const geometry of shared) trackDisposal(geometry, disposedShared)

  const first = instantiateBodyBlueprint(blueprint, new Group(), { createLabel: () => new Object3D() })
  const second = instantiateBodyBlueprint(blueprint, new Group(), { createLabel: () => new Object3D() })
  const firstBatch = first.batchedMeshes[0]
  const secondBatch = second.batchedMeshes[0]
  assert.notStrictEqual(firstBatch, secondBatch)
  assert.notStrictEqual(firstBatch.geometry, secondBatch.geometry)
  assert.notStrictEqual(first.markers[0].material, second.markers[0].material)
  assert.notStrictEqual(first.labelAnchors.get("quad:right"), second.labelAnchors.get("quad:right"))
  let batchDisposals = 0
  let materialDisposals = 0
  const disposeBatch = firstBatch.dispose.bind(firstBatch)
  firstBatch.dispose = () => {
    batchDisposals += 1
    disposeBatch()
  }
  const disposeMaterial = first.markers[0].material.dispose.bind(first.markers[0].material)
  first.markers[0].material.dispose = () => {
    materialDisposals += 1
    disposeMaterial()
  }

  first.dispose()
  first.dispose()
  assert.equal(batchDisposals, 1)
  assert.equal(materialDisposals, 1)
  assert.deepEqual(disposedShared, [])
  assert.ok(secondBatch.geometry.getAttribute("position").count > 0)
  second.dispose()
  assert.deepEqual(disposedShared, [])
})

test("failed normalization cleans only newly merged geometry, not parsed GLTF inputs", () => {
  const scene = new Scene()
  const root = new Group()
  scene.add(root)
  const meshes = [
    namedBox("spine-trunk:quadriceps:isa:Q1", -0.3),
    namedBox("spine-trunk:quadriceps:isa:Q2", -0.1),
    namedBox("spine-trunk:gastrocnemius:isa:G1", 0.1),
    namedBox("spine-trunk:gastrocnemius:isa:G2", 0.3),
  ]
  root.add(...meshes)
  const disposedInputs = []
  for (const mesh of meshes) trackDisposal(mesh.geometry, disposedInputs)
  const partial = new BoxGeometry()
  const disposedPartial = []
  trackDisposal(partial, disposedPartial)
  let merges = 0

  assert.throws(() => buildBodyBlueprint([{ file: "knee.glb", scene }], {
    merge: () => {
      merges += 1
      if (merges === 1) return partial
      throw new Error("second merge failed")
    },
  }), /second merge failed/)
  assert.deepEqual(disposedPartial, [partial])
  assert.deepEqual(disposedInputs, [])
})
