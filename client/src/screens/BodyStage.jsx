import { useEffect, useImperativeHandle, useRef, useState } from "react"
import {
  Color, DirectionalLight, Group, HemisphereLight, OrthographicCamera, Raycaster, Scene, Vector2, Vector3, WebGLRenderer,
} from "three"
import { CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js"
import { targetById, targetTitle } from "@shared/catalog.js"
import { BODY_FILES, OCCLUDED_TARGETS } from "@shared/body-map.js"
import { BODY_BYTES } from "@shared/body-assets.js"
import { markKey } from "@shared/body-marks.js"
import { taskKey } from "@shared/body-tasks.js"
import { chooseBodyHit } from "@shared/body-pick.js"
import { Icon } from "../components/Icon.jsx"
import { frame, placeLabels } from "./body/focus.js"
import { MUSCLE, roundPoint } from "./body/presentation.js"
import { phaseDirection } from "./body/chains.js"
import { bindGestures } from "./body/gestures.js"
import { bindStretchRig } from "./body/stretch-rig.js"
import { instantiateBodyBlueprint } from "./body/model-instance.js"
import { downloadSnapshot, listenToDownloads, loadBodyBlueprint } from "./body/model-source.js"
import "./body.css"

const DEFAULT_VIEW = {}
const clamp = (value, min, max) => Math.max(min, Math.min(max, value))
const colors = { lengthen: new Color(0xff762b), shorten: new Color(0x009e8b), steady: new Color(0x508ee8) }
const resting = new Color(MUSCLE)

function paint(instance, { items, selected, mapping, movement }, layers) {
  const highlights = []
  const labels = new Map(items.map((item, i) => [taskKey(item), { ...item, index: i }]))
  const deep = OCCLUDED_TARGETS.has(selected?.split(":")[0])
  const actors = new Map(movement?.actors.map((actor) => [taskKey(actor), actor]))
  const primary = movement && !movement.chain && taskKey(movement)
  function dim(material, faint) {
    material.transparent = Boolean(faint)
    material.opacity = faint ? .13 : 1
    material.depthWrite = !faint
  }
  dim(instance.boneMat, Boolean(mapping || deep || movement))
  for (const marker of instance.markers) {
    const { id, material, markerMesh } = marker
    const key = markKey(id, marker.side)
    const item = labels.get(key)
    const active = key === selected
    const actor = marker.tissue === "muscle" && actors.get(key)
    const label = instance.labelAnchors.get(key)
    const hidden = layers.has(key)
    material.visible = !(hidden && marker.tissue === "muscle")
    // 虚拟点只在选中后显示；膝部拾取体始终透明。
    if (markerMesh) markerMesh.visible = !movement && (Boolean(item) || Boolean(marker.invisible && !mapping))
    if (!marker.invisible) {
      const featured = actor && (movement.chain ? !movement.focus || movement.focus === id : key === primary)
      const support = movement?.chain && actor?.direction === "steady" && !movement.focus
      const faint = movement ? !featured || support : mapping ? (!item || (selected && !active)) : deep && !active
      dim(material, faint)
      if (mapping && item && selected && !active) material.opacity = deep ? .18 : .38
      let color = marker.base
      if (movement) {
        if (actor) {
          highlights.push({ material, direction: actor.direction })
          if (support) material.opacity = .58
          else if (!featured) material.opacity = movement.chain ? .28 : actor.direction === movement.direction ? .43 : .72
        } else if (movement.chain || marker.side === movement.side) material.opacity = .23
      } else if (item || active) {
        if (mapping) color = active ? 0xf57b25 : 0x08978a
        else color = item?.done ? 0x63a99b : active ? 0x165ae2 : 0x4886df
      }
      material.color.setHex(color)
    }
    if (!label) continue
    label.visible = Boolean(item && !movement && !hidden)
    if (!label.visible) continue
    label.element.textContent = mapping ? String.fromCharCode(65 + item.index) : String(item.index + 1)
    label.element.dataset.key = key
    label.element.className = ["body-stage-label", mapping && "is-map", active && "is-active", item.done && "is-done"].filter(Boolean).join(" ")
  }
  return highlights
}

function setUpStage(view, props, notify) {
  let stopped = false
  let renderer, labelRenderer, observer, instance, stretch, frameId, gestures
  let needsResize = true
  const unlisten = []
  const scene = new Scene()
  const figure = new Group()
  const camera = new OrthographicCamera(-1, 1, 1, -1, .01, 20)
  camera.position.z = 5
  const size = new Vector2()
  const center = new Vector3()
  let zoom = 1
  let panY = 0
  let amount = 0
  let returning = false
  let highlights = []
  const layers = new Map()
  let facing = ""
  let pose = DEFAULT_VIEW
  let previousView = null
  let whole = false
  let transition = null
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)")

  function dispose() {
    if (stopped) return
    stopped = true
    cancelAnimationFrame(frameId)
    observer?.disconnect()
    for (const off of unlisten) off()
    gestures?.dispose()
    stretch?.dispose()
    instance?.dispose()
    renderer?.dispose()
    view.replaceChildren()
    for (const key of ["ready", "picks", "camera", "bounds", "amount"]) delete view.dataset[key]
  }

  function fail(error) {
    if (stopped) return
    dispose()
    view.dataset.error = String(error?.message || error)
    notify.phase("failed")
  }

  function recordCamera() {
    gestures?.invalidate()
    const { x, y } = camera.position
    view.dataset.camera = JSON.stringify({ x, y, yaw: figure.rotation.y, span: camera.top * 2 })
  }

  function draw() {
    if (stopped || frameId != null || !size.y) return
    frameId = requestAnimationFrame((now) => {
      frameId = null
      if (stopped) return
      try {
        // 更改缓冲区大小和绘制放在同一帧，避免切换模式时闪空。
        if (needsResize) {
          renderer.setSize(size.x, size.y, false)
          labelRenderer.setSize(size.x, size.y)
          needsResize = false
        }
        if (!instance) return
        if (transition) {
          const { start, from, to, sweep } = transition
          const t = clamp((now - start) / 320, 0, 1)
          const blend = t * t * (3 - 2 * t)
          figure.rotation.y = t === 1 ? to.yaw : from.yaw + sweep * blend
          camera.position.lerpVectors(from.position, to.position, blend)
          camera.updateMatrixWorld()
          const height = from.span + (to.span - from.span) * blend
          frame(camera, size.x, size.y, { height, width: 0 }, 1)
          recordCamera()
          stretch.invalidate()
          if (t < 1) draw()
          else transition = null
        }
        const { movement } = props.current
        for (const { material, direction } of highlights) {
          const role = phaseDirection(direction, movement?.chain && returning)
          material.color.copy(colors[role])
          if (direction !== "steady") material.color.lerp(resting, .25 * (1 - amount))
        }
        const fast = Boolean(transition || gestures.moving() || (movement?.chain && props.current.player.current?.moving()))
        stretch.render(renderer, scene, camera, movement, amount, fast)
        gestures.render(movement, amount, camera, figure.rotation.y, size)
        labelRenderer.domElement.hidden = Boolean(movement)
        if (!movement) {
          labelRenderer.render(scene, camera)
          placeLabels(instance.labelAnchors, camera, size.x, size.y)
        }
        if (!view.dataset.ready) {
          view.dataset.ready = "1"
          notify.phase("ready")
        }
      } catch (error) { fail(error) }
    })
  }

  function turn(yaw) {
    if (stopped) return
    if (transition) {
      transition = null
      frame(camera, size.x, size.y, pose, zoom)
    }
    figure.rotation.y = Math.atan2(Math.sin(yaw), Math.cos(yaw))
    const face = Math.cos(yaw) > .96 ? "front" : Math.cos(yaw) < -.96 ? "back" : ""
    if (face !== facing) {
      facing = face
      notify.facing(face)
    }
    center.set(pose.x || 0, pose.y ?? .84, pose.z || 0).applyQuaternion(figure.quaternion)
    camera.position.set(center.x, center.y + panY, 5)
    camera.updateMatrixWorld()
    stretch?.invalidate()
    recordCamera()
    draw()
  }

  function setZoom(value) {
    zoom = clamp(value, pose.height ? .45 : 1, 4)
    if (zoom <= 1) panY = 0
    if (size.y) frame(camera, size.x, size.y, pose, zoom)
    turn(figure.rotation.y)
  }
  const snapshot = () => ({ span: camera.top * 2, position: camera.position.clone(), yaw: figure.rotation.y })
  function applyView(next, yaw, scale = 1, offset = 0, ease = false) {
    const from = ease && instance && !reducedMotion.matches && snapshot()
    pose = next
    zoom = scale
    panY = offset
    if (size.y) frame(camera, size.x, size.y, pose, zoom)
    turn(yaw)
    // 沿较短的方向转到关节，并同步改变正交取景；触摸旋转、缩放会立即接管。
    if (from) {
      const to = snapshot()
      const delta = to.yaw - from.yaw
      const sweep = Math.atan2(Math.sin(delta), Math.cos(delta))
      transition = { from, to, sweep, start: performance.now() }
    }
  }
  function reset() {
    if (layers.size) restore(true)
    const next = props.current.pose || DEFAULT_VIEW
    whole = false
    notify.whole(false)
    applyView(next, next.yaw || 0, 1, 0, Boolean(props.current.movement))
  }
  function changeView() {
    if (layers.size) restore(true)
    if (props.current.movement) {
      previousView ??= { pose, yaw: figure.rotation.y, zoom, panY }
      if (whole && !props.current.movement.chain) return showWhole(props.current.pose.yaw)
    } else if (previousView) {
      const saved = previousView
      previousView = null
      whole = false
      notify.whole(false)
      if (saved.pose === (props.current.pose || DEFAULT_VIEW)) {
        applyView(saved.pose, saved.yaw, saved.zoom, saved.panY, true)
        return
      }
    }
    reset()
  }
  function showWhole(yaw) {
    whole = true
    notify.whole(true)
    const { action, side } = props.current.movement
    // 侧举或抬腿时给伸出的肢体留出空间。
    const sign = side === "left" ? 1 : -1
    const offset = { shoulder: .22, "hip-side": .13 }[action.id] || 0
    const z = { knee: -.15, hip: .28 }[action.id] || 0
    applyView({ height: 1.9, width: offset || z ? 1.31 : 1.12, x: offset * sign, z }, yaw, 1, 0, true)
  }
  function toggleWhole() {
    if (whole) reset()
    else showWhole(figure.rotation.y)
  }
  function resize() {
    const { clientWidth: w, clientHeight: h } = view
    if (stopped || w < 2 || h < 2 || (size.x === w && size.y === h)) return
    size.set(w, h)
    needsResize = true
    // 清单和演示面板高度不同。切换后首个 ResizeObserver 通知可能落在转场中途，
    // 此时只更新终点视野，不能把中间帧当成用户手动指定的观察角度。
    if (transition) {
      frame(camera, w, h, pose, zoom)
      transition.to.span = camera.top * 2
      draw()
    } else setZoom(zoom)
  }

  const raycaster = new Raycaster()
  function hitAt(x, y, musclesOnly = false) {
    const current = props.current
    if (!instance) return
    const { labelAnchors, pickMeshes } = instance
    const rect = view.getBoundingClientRect()
    const point = { x: x - rect.left, y: y - rect.top }
    const pointer = new Vector2(point.x / rect.width * 2 - 1, 1 - point.y / rect.height * 2)
    const select = (targetId, side) => ({ targetId, side, ...point })
    if (current.movement) {
      const hit = stretch.pick(renderer, scene, camera, pointer, musclesOnly)
      return hit && select(hit.targetId, hit.side)
    }
    // 标签和肌肉用同一个入口，背面或深层也能直接点。
    for (const [key, label] of labelAnchors) {
      if (musclesOnly) break
      if (!label.visible || label.element.style.visibility === "hidden") continue
      const box = label.element.getBoundingClientRect()
      if (!box.width || x < box.left - 4 || x > box.right + 4 || y < box.top - 4 || y > box.bottom + 4) continue
      const [id, side] = key.split(":")
      return select(id, side === "mid" ? null : side)
    }
    figure.updateWorldMatrix(true, true)
    raycaster.setFromCamera(pointer, camera)
    const active = pickMeshes.filter((mesh) => {
      const { targetId, side } = mesh.userData
      if (!mesh.visible || !mesh.material.visible) return false
      if (musclesOnly) return mesh.userData.tissue === "muscle"
      return !current.mapping || labelAnchors.get(markKey(targetId, side))?.visible
    })
    const hits = raycaster.intersectObjects(active, false)
    // 透视时，点可见的深层肌肉要命中它本身，不能误加覆盖它的浅层任务。
    if (instance.boneMat.transparent && current.selected) {
      const focused = hits.find(({ object: { userData } }) => markKey(userData.targetId, userData.side) === current.selected)
      if (focused) {
        const { targetId, side } = focused.object.userData
        return select(targetId, side)
      }
    }
    const surface = current.mapping ? null : raycaster.intersectObjects(instance.batchedMeshes.filter((mesh) => !mesh.userData.targetId), false)[0]
    const ranked = hits.filter((hit) => !surface || hit.distance <= surface.distance + .001).map((hit) => {
      const { targetId, side } = hit.object.userData
      return { targetId, side, kind: targetById(targetId).kind, distance: hit.distance }
    })
    const chosen = chooseBodyHit(ranked)
    if (chosen) return select(chosen.targetId, chosen.side)
    if (musclesOnly || (!surface && !hits.length)) return
    let nearest = null
    let distance = 14
    for (const [key, label] of labelAnchors) {
      if (layers.has(key) || (current.mapping && !label.visible)) continue
      const pt = label.position.clone().applyMatrix4(figure.matrixWorld).project(camera)
      const delta = Math.hypot((pointer.x - pt.x) * rect.width / 2, (pointer.y - pt.y) * rect.height / 2)
      if (delta < distance) {
        distance = delta
        nearest = key
      }
    }
    if (nearest) {
      const [id, side] = nearest.split(":")
      return select(id, side === "mid" ? null : side)
    }
  }

  function updateLayers() {
    notify.layers([...layers.values()])
    stretch.invalidate()
    update()
  }
  function peel(spot) {
    if (!spot || !instance) return
    const key = taskKey(spot)
    if (!instance.markers.some((m) => m.tissue === "muscle" && markKey(m.id, m.side) === key)) return
    layers.set(key, spot)
    updateLayers()
  }
  function restore(all) {
    if (all) layers.clear()
    else layers.delete([...layers.keys()].at(-1))
    updateLayers()
  }

  function listen(target, type, fn) {
    target.addEventListener(type, fn)
    unlisten.push(() => target.removeEventListener(type, fn))
  }
  function update() {
    if (!instance || stopped) return
    highlights = paint(instance, props.current, layers)
    draw()
  }
  function animate(value = amount, reverse = returning) {
    amount = value
    returning = reverse
    if (!stretch || stopped) return
    if (props.current.movement) view.dataset.amount = amount.toFixed(3)
    else delete view.dataset.amount
    draw()
  }
  async function start() {
    delete view.dataset.error
    renderer = new WebGLRenderer({ antialias: true, alpha: true })
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75))
    labelRenderer = new CSS2DRenderer()
    Object.assign(labelRenderer.domElement.style, { position: "absolute", inset: "0", pointerEvents: "none" })
    view.append(renderer.domElement, labelRenderer.domElement)
    listen(renderer.domElement, "webglcontextlost", (event) => {
      event.preventDefault()
      fail(new Error("WebGL context lost"))
    })
    scene.add(figure, new HemisphereLight(0xffffff, 0xd2deed, 1.28))
    const sun = new DirectionalLight(0xffffff, 1.65)
    sun.position.set(.65, 1.3, 1.4)
    const fill = new DirectionalLight(0xe4edff, .8)
    fill.position.set(-.9, .4, -.8)
    scene.add(sun, fill)
    gestures = bindGestures(view, props, listen, {
      draw,
      state: () => ({ yaw: figure.rotation.y, panY, zoom, amount }),
      zoom: setZoom,
      rotate: (start, dx, dy) => {
        if (zoom > 1) panY = clamp(start.panY + dy * camera.top * 2 / size.y, -center.y, 1.68 - center.y)
        turn(start.yaw + dx * .009)
      },
      pick: (x, y) => {
        const spot = hitAt(x, y)
        if (spot) props.current.onPick(spot)
      },
      peel: (x, y) => peel(hitAt(x, y, true)),
    })
    observer = new ResizeObserver(resize)
    observer.observe(view)
    resize()
    reset()
    const blueprint = await loadBodyBlueprint((n) => { if (!stopped) notify.progress(n) })
    if (stopped) return
    instance = instantiateBodyBlueprint(blueprint, figure)
    stretch = bindStretchRig(instance, blueprint)
    view.dataset.picks = JSON.stringify(blueprint.picks)
    view.dataset.bounds = JSON.stringify({ min: roundPoint(blueprint.bounds.min), max: roundPoint(blueprint.bounds.max) })
    update()
    animate()
  }
  start().catch(fail)
  return { dispose, reset, changeView, toggleWhole, turn, zoom: (factor) => setZoom(zoom * factor), update, animate, peel, restore }
}

export function BodyStage(props) {
  const view = useRef(null)
  const stage = useRef(null)
  const current = useRef(props)
  current.current = props
  const [phase, setPhase] = useState("loading")
  const [attempt, setAttempt] = useState(0)
  const [facing, setFacing] = useState("front")
  const [whole, setWhole] = useState(false)
  const [layers, setLayers] = useState([])
  const last = layers.at(-1)
  const [progress, setProgress] = useState(0)
  const [download, setDownload] = useState(downloadSnapshot)
  useEffect(() => {
    const scene = setUpStage(view.current, current, { phase: setPhase, facing: setFacing, progress: setProgress, whole: setWhole, layers: setLayers })
    stage.current = scene
    let timer
    const stop = listenToDownloads(() => {
      timer ||= setTimeout(() => { timer = null; setDownload(downloadSnapshot()) }, 180)
    })
    return () => {
      stop()
      clearTimeout(timer)
      scene.dispose()
    }
  }, [attempt])
  useEffect(() => { stage.current.changeView() }, [props.pose])
  useEffect(() => { stage.current.update() }, [props.items, props.selected, props.mapping, props.movement])
  useEffect(() => { stage.current.animate(0, false) }, [props.movement?.key])
  useImperativeHandle(props.ref, () => ({
    animate: (value, returning) => stage.current?.animate(value, returning),
    peel: (spot) => stage.current?.peel(spot),
  }), [])

  return (
    <section className="body-stage" aria-label="三维人体">
      <div className="body-stage-view" ref={view} />
      {phase === "ready" ? (
        <>
          {props.movement && !props.movement.chain && (
            <button className="scope-switch" onClick={() => stage.current.toggleWhole()}>
              <Icon name="fit" size={16} />{whole ? "局部" : "全身"}
            </button>
          )}
          {last ? (
            <div className="layer-tools">
              <button type="button" aria-label="恢复上一层" onClick={() => stage.current.restore(false)}>
                <Icon name="undo" size={17} />{targetTitle(last.targetId, last.side)}
              </button>
              {layers.length > 1 && <button type="button" aria-label="恢复全部肌肉" onClick={() => stage.current.restore(true)}>
                <Icon name="layers" size={18} />{layers.length}
              </button>}
            </div>
          ) : props.movement && <span className="drag-hint">拖动蓝点</span>}
          <div className="body-stage-actions">
            <div>
              <button type="button" aria-pressed={facing === "front"} onClick={() => stage.current.turn(0)}>正面</button>
              <button type="button" aria-pressed={facing === "back"} onClick={() => stage.current.turn(Math.PI)}>背面</button>
            </div>
            <div>
              <button type="button" aria-label="放大" onClick={() => stage.current.zoom(1.3)}><Icon name="add" /></button>
              <button type="button" aria-label="复位" onClick={() => stage.current.reset()}><Icon name="fit" size={18} /></button>
              <button type="button" aria-label="缩小" onClick={() => stage.current.zoom(1 / 1.3)}><Icon name="minus" /></button>
            </div>
          </div>
          <p className="body-stage-credit">BodyParts3D © Database Center for Life Science · CC BY 4.0</p>
          {props.children}
        </>
      ) : phase === "failed" ? (
        <div className="stage-message">
          <span>人体暂时不可用，可按名称添加任务</span>
          <button type="button" className="secondary" onClick={() => {
            setPhase("loading")
            setLayers([])
            setProgress(0)
            setAttempt((n) => n + 1)
          }}>重试</button>
        </div>
      ) : (
        <div className="stage-message" role="status">
          <span>{download.retrying ? "网络较慢，正在重试" : `正在加载人体 ${progress}/${BODY_FILES.length}`}</span>
          <progress max={BODY_BYTES} value={download.received} />
        </div>
      )}
    </section>
  )
}
