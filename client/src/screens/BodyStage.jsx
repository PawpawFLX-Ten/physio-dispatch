// 预览人体使用 BodyParts3D 网格。正式小程序用同一批 glb，改由 xr-frame 加载。
import { useEffect, useRef, useState } from "react"
import {
  DirectionalLight,
  Group,
  HemisphereLight,
  PerspectiveCamera,
  Raycaster,
  Scene,
  Vector2,
  Vector3,
  WebGLRenderer,
} from "three"
import { CSS2DRenderer } from "three/examples/jsm/renderers/CSS2DRenderer.js"
import { hasSides, targetById } from "@shared/catalog.js"
import { BODY_CAMERA, BODY_FILES, OCCLUDED_TARGETS } from "@shared/body-map.js"
import { BODY_BYTES } from "@shared/body-assets.js"
import { VIEW_NEAR, VIEW_FAR } from "@shared/body-notes.js"
import { Icon } from "../components/Icon.jsx"
import { drawAnnotation, focusPose, placeLabels } from "./body/focus.js"
import { chooseBodyHit } from "@shared/body-pick.js"
import {
  buildMarkState,
  highlightMarkKeys,
  markKey,
  ordersFor,
  resolvePaintRole,
} from "@shared/body-marks.js"
import {
  hexForRole,
  oppositeSide,
  painLabelKeys,
  paintOrderLabel,
  roundPoint,
  sideOf,
} from "./body/presentation.js"
import { instantiateBodyBlueprint } from "./body/model-instance.js"
import {
  downloadSnapshot,
  listenToDownloads,
  loadBodyBlueprint,
} from "./body/model-source.js"
import "./body.css"

const DRAG_PX = 8
const MIN_Z = 1.7

function megabytes(bytes) {
  return (bytes / 1048576).toFixed(1)
}

export function BodyStage({
  chiefSiteId, chiefSide, items, painByOrder, painKeyByOrder = null, highlightTargets = null,
  reselecting, onSelect, readOnly = false, initialView, onPose, onPin, annotation,
  selectedTargets, assessmentSpots,
}) {
  const viewRef = useRef(null)
  const propsRef = useRef(null)
  const overlayRef = useRef(null)
  const resetRef = useRef(null)
  const paintRef = useRef(() => {})
  const yawRef = useRef(null)
  const zoomRef = useRef(null)
  const [phase, setPhase] = useState("loading")
  const [facing, setFacing] = useState("front")
  const [progress, setProgress] = useState(0)
  const [download, setDownload] = useState(downloadSnapshot)
  // 加载失败后整段初始化重来一遍的计数器（挂进大 effect 的依赖）。
  const [attempt, setAttempt] = useState(0)

  propsRef.current = {
    chiefSiteId, chiefSide, items, painByOrder, painKeyByOrder, highlightTargets, onSelect, readOnly,
    initialView, onPose, onPin, annotation, selectedTargets, assessmentSpots,
  }

  useEffect(() => {
    const view = viewRef.current
    if (!view) return undefined

    let mounted = true
    let stopped = false
    let released = false
    let frameId = null
    const unlisten = []
    let renderer = null
    let labelRenderer = null
    let resizeObserver = null
    let modelInstance = null

    function listen(target, type, fn) {
      target.addEventListener(type, fn)
      unlisten.push(() => target.removeEventListener(type, fn))
    }

    function release() {
      if (released) return
      released = true
      stopped = true
      if (frameId !== null) cancelAnimationFrame(frameId)
      resizeObserver?.disconnect()
      for (const off of unlisten) off()
      unlisten.length = 0
      yawRef.current = null
      zoomRef.current = null
      resetRef.current = null
      paintRef.current = () => {}
      if (view.dataset) {
        delete view.dataset.ready
        delete view.dataset.picks
        delete view.dataset.camera
        delete view.dataset.meshes
        delete view.dataset.bounds
      }
      // 只销毁本次挂载的资源；共享蓝图及其几何会继续服务下一次进入。
      modelInstance?.dispose()
      modelInstance = null
      try {
        labelRenderer?.domElement.remove()
      } catch {
        /* 标签层已经不在页面上 */
      }
      labelRenderer = null
      if (renderer) {
        try {
          renderer.dispose()
          renderer.domElement.remove()
        } catch {
          /* 上下文已经没了 */
        }
        renderer = null
      }
    }

    function fail() {
      release()
      if (mounted) setPhase("failed")
    }

    const markers = []
    const pickMeshes = []
    // 透视时被调淡的材质（点选要避开）+ 目标→材质映射（吸附时按目标查），随 applyMarks 重建。
    const dimmedMaterials = new Set()
    const materialByTarget = new Map()
    let pickAnchors = {}

    async function loadBody(figure, invalidate) {
      const blueprint = await loadBodyBlueprint((loaded) => {
        if (mounted) setProgress(loaded)
      })
      if (stopped) return

      const instance = instantiateBodyBlueprint(blueprint, figure)
      modelInstance = instance
      const { boneMat, muscleMat, labelAnchors } = instance
      markers.push(...instance.markers)
      pickMeshes.push(...instance.pickMeshes)

      function applyMarks() {
        const current = propsRef.current
        const state = buildMarkState({
          chiefSiteId: current.chiefSiteId,
          chiefSide: current.chiefSide,
          items: current.items,
        })
        // 空列表 = 正常上色。有列表时只把这些目标留在原来的角色色，其余降到透视那一档。
        const focusKeys = highlightMarkKeys(current.highlightTargets)
        const selected = highlightMarkKeys(current.selectedTargets)
        const notes = new Map(current.assessmentSpots?.map((spot) => [markKey(spot.targetId, spot.side), spot]))
        const focusing = focusKeys.size > 0
        // 查看时不叠疼痛数字，退出后照旧。不另画一套带序号的肌肉标签。
        const painKeys = focusing ? null : painLabelKeys(markers, state, current.painByOrder, current.painKeyByOrder)
        for (const entry of markers) {
          const role = resolvePaintRole(entry.id, entry.side, state)
          entry.material.color.setHex(hexForRole(role, entry.base))
          const order = ordersFor(entry.id, entry.side, state)
          const key = markKey(entry.id, entry.side)
          const label = labelAnchors.get(key)
          const spot = notes.get(key)
          const paused = order.some((n) => current.items[n - 1]?.problem && !current.items[n - 1]?.done)
          if (selected.has(key)) entry.material.color.setHex(0x008578)
          else if (paused || spot) entry.material.color.setHex(0xc54433)
          if (!label) continue
          // 教学只用颜色区分目标与关联肌肉，关联列表的索引不是医嘱步骤号。
          label.visible = !current.readOnly && (order.length > 0 || Boolean(spot))
          if (spot) {
            label.element.className = "body-stage-label is-review"
            label.element.textContent = `${spot.pain != null ? `疼${spot.pain}` : "记"}${spot.pending ? " ?" : ""}`
            continue
          }
          if (label.visible) {
            paintOrderLabel(
              label,
              order,
              role,
              focusing ? null : current.painByOrder,
              Boolean(painKeys?.has(markKey(entry.id, entry.side))),
              current.painKeyByOrder,
              markKey(entry.id, entry.side),
            )
            label.element.classList.toggle("is-selected", selected.has(key))
            label.element.classList.toggle("is-review", paused)
            if (paused) label.element.append(" !")
          } else {
            label.element.replaceChildren()
          }
        }
        // 深层肌肉被浅层盖住：单子上出现这类目标时自动「透视」，
        // 无关的组调淡，颜色和序号才看得见。不需要任何人按开关。
        const markedIds = new Set([state.chiefSiteId])
        for (const key of state.byKey.keys()) markedIds.add(String(key).split(":")[0])
        markedIds.delete(null)
        const xray = !current.selectedTargets && !focusing && [...markedIds].some((id) => OCCLUDED_TARGETS.has(id))
        dimmedMaterials.clear()
        materialByTarget.clear()
        for (const entry of markers) materialByTarget.set(entry.id, entry.material)
        const dim = (material, marked) => {
          if (material.opacity === 0) return // 隐形拾取球不参与透视
          const faint = (focusing || xray) && !marked
          material.transparent = faint
          material.opacity = faint ? 0.12 : 1
          material.depthWrite = !faint
          if (faint) dimmedMaterials.add(material)
        }
        for (const entry of markers) {
          const marked = focusing ? focusKeys.has(markKey(entry.id, entry.side)) : markedIds.has(entry.id)
          dim(entry.material, marked)
        }
        dim(boneMat, false)
        dim(muscleMat, false)
        invalidate()
      }

      paintRef.current = applyMarks
      applyMarks()
      resetRef.current?.()

      pickAnchors = blueprint.picks
      view.dataset.picks = JSON.stringify(pickAnchors)
      view.dataset.camera = JSON.stringify(BODY_CAMERA)
      // 调试/自检钩子：件数和最终包围盒。归一化出过 NaN（整屏空白）的事故就靠这两个值兜住。
      view.dataset.meshes = String(instance.pickMeshes.length + instance.contextMeshCount)
      view.dataset.bounds = blueprint.bounds.isEmpty()
        ? ""
        : JSON.stringify({ min: roundPoint(blueprint.bounds.min), max: roundPoint(blueprint.bounds.max) })
      view.dataset.ready = "1"
      if (mounted) setPhase("ready")
    }

    try {
      const scene = new Scene()
      const camera = new PerspectiveCamera(BODY_CAMERA.fov, 1, 0.05, 30)
      camera.position.set(BODY_CAMERA.x, BODY_CAMERA.y, BODY_CAMERA.z)
      camera.lookAt(0, BODY_CAMERA.lookY, 0)

      const size = new Vector2()
      // setSize 会清空 WebGL 缓冲。等到实际绘制时一起改尺寸，避免切换工具时闪空一帧。
      let needsResize = true
      // 一帧内的标记、旋转、缩放和尺寸变化合并绘制；静止时不再申请下一帧。
      function invalidate() {
        if (stopped || frameId !== null) return
        frameId = requestAnimationFrame(() => {
          frameId = null
          if (stopped) return
          try {
            if (needsResize) {
              renderer.setSize(size.x, size.y, false)
              labelRenderer.setSize(size.x, size.y)
              needsResize = false
            }
            renderer.render(scene, camera)
            labelRenderer.render(scene, camera)
            if (!modelInstance) return
            if (propsRef.current.readOnly) drawAnnotation(overlayRef.current, propsRef.current.annotation, figure, camera, view)
            else placeLabels(modelInstance.labelAnchors, camera, size.x, size.y)
          } catch {
            fail()
          }
        })
      }

      // 背景留给 CSS，画布和加载态共用同一套深浅色。
      renderer = new WebGLRenderer({ antialias: true, alpha: true })
      if (!renderer.getContext()) throw new Error("webgl")
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.5))
      renderer.domElement.style.display = "block"
      renderer.domElement.style.width = "100%"
      renderer.domElement.style.height = "100%"

      labelRenderer = new CSS2DRenderer()
      Object.assign(labelRenderer.domElement.style, {
        position: "absolute",
        left: "0",
        top: "0",
        pointerEvents: "none",
      })
      view.append(renderer.domElement, labelRenderer.domElement)

      scene.add(new HemisphereLight(0xffffff, 0xcbd5e5, 1.05))
      const sun = new DirectionalLight(0xffffff, 1.55)
      sun.position.set(0.6, 1.6, 1.3)
      scene.add(sun)
      const fill = new DirectionalLight(0xe4edff, 0.75)
      fill.position.set(-0.9, 0.4, -0.8)
      scene.add(fill)

      const figure = new Group()
      scene.add(figure)
      let camZ = BODY_CAMERA.z
      let focusCenter = null
      let lastFacing
      function updatePose(yaw) {
        figure.rotation.y = Math.atan2(Math.sin(yaw), Math.cos(yaw))
        const nextFacing = Math.cos(yaw) > .95 ? "front" : Math.cos(yaw) < -.95 ? "back" : ""
        if (nextFacing !== lastFacing) {
          lastFacing = nextFacing
          setFacing(nextFacing)
        }
        if (focusCenter) {
          camera.position.copy(focusCenter).applyQuaternion(figure.quaternion)
          camera.position.z += camZ
          propsRef.current.onPose?.({ yaw: figure.rotation.y, distance: camZ })
        } else {
          camera.position.z = camZ
          if (camZ >= BODY_CAMERA.z) camera.position.y = BODY_CAMERA.y
        }
        camera.updateMatrixWorld()
        invalidate()
      }
      yawRef.current = updatePose
      resetRef.current = () => {
        if (!propsRef.current.readOnly) return updatePose(0)
        if (!modelInstance) return
        const pose = focusPose(modelInstance.labelAnchors, propsRef.current)
        focusCenter = pose.center
        camZ = pose.distance
        updatePose(pose.yaw)
      }
      function setZoom(z) {
        camZ = Math.min(VIEW_FAR, Math.max(focusCenter ? VIEW_NEAR : MIN_Z, z))
        updatePose(figure.rotation.y)
      }
      zoomRef.current = (delta) => setZoom(camZ + delta * (focusCenter ? Math.min(1, camZ * 0.62) : 1))

      const pointer = new Vector2()
      const raycaster = new Raycaster()
      const pointers = new Set()
      const pointerPos = new Map()
      let drag = null
      let pinch = null

      function pick(clientX, clientY) {
        // 查看参与肌肉时点模型不派工、不点亮、不开弹层。转动和缩放仍走原来的拖拽。
        const current = propsRef.current
        if (!current.onPin && (current.readOnly || highlightMarkKeys(current.highlightTargets).size > 0)) return
        const rect = renderer.domElement.getBoundingClientRect()
        if (rect.width < 1 || rect.height < 1) return
        // 序号也能点：深层和背侧的标记不会被表面的另一块肌肉截走。
        if (!current.onPin && modelInstance) {
          for (const [key, label] of modelInstance.labelAnchors) {
            if (!label.visible || label.element.style.visibility === "hidden") continue
            const box = label.element.getBoundingClientRect()
            if (!box.width || clientX < box.left || clientX > box.right || clientY < box.top || clientY > box.bottom) continue
            const [id, side] = key.split(":")
            current.onSelect?.(id, side === "mid" ? null : side)
            return
          }
        }
        pointer.x = ((clientX - rect.left) / rect.width) * 2 - 1
        pointer.y = -((clientY - rect.top) / rect.height) * 2 + 1
        figure.updateWorldMatrix(true, true)
        raycaster.setFromCamera(pointer, camera)
        // 透视开着时被调淡的组不参与点选：看得见谁就点得中谁，别让幽灵一样的浅层截走射线。
        const active = pickMeshes.filter((mesh) => !dimmedMaterials.has(mesh.material))
        if (current.onPin) {
          // 先取高亮网格（深层也能标），其次取可见的周围组织；空白不能写成坐标。
          const hit = raycaster.intersectObjects(active.filter((mesh) => mesh.material.opacity > 0), false)[0]
            || raycaster.intersectObject(figure, true).find((row) => row.object.material.opacity > 0)
          current.onPin(hit ? roundPoint(figure.worldToLocal(hit.point.clone())) : null)
          return
        }
        const ranked = raycaster.intersectObjects(active, false).map((hit) => {
          const targetId = hit.object.userData.targetId
          return {
            hit,
            targetId,
            kind: targetById(targetId)?.kind || "muscle",
            distance: hit.distance,
          }
        })
        let chosen = chooseBodyHit(ranked)
        if (chosen) {
          // 隔骨不算：身体最近的命中若在这条选项之前且是上下文（肋骨挡着、打到的是身后的脊椎），
          // 这次直点作废走吸附——点哪儿就是哪儿，别隔着胸腔选到腰。被调淡的组两边都不算。
          const surface = raycaster.intersectObject(figure, true)[0]
          if (
            surface &&
            surface.object !== chosen.hit.object &&
            surface.distance < chosen.hit.distance - 1e-3 &&
            !pickMeshes.includes(surface.object)
          ) {
            chosen = null
          }
        }
        if (!chosen && raycaster.intersectObject(figure, true).length > 0) {
          chosen = snapToNearest(clientX, clientY)
        }
        const id = chosen?.targetId
        if (!id) return
        const side = chosen.hit
          ? chosen.hit.object.userData.side ?? sideOf(chosen.hit.point, id)
          : chosen.side ?? null
        propsRef.current.onSelect?.(id, side)
      }

      // 锚点吸附：把各目标的锚点（左右各算一次）投影到屏幕，找点按位置最近的。
      function snapToNearest(clientX, clientY) {
        const rect = renderer.domElement.getBoundingClientRect()
        const v = new Vector3()
        let best = null
        // 锚点存在 figure 局部坐标里；背面视图旋转过，投影前必须带入当前人体矩阵。
        figure.updateWorldMatrix(true, false)
        for (const [id, pick] of Object.entries(pickAnchors)) {
          if (dimmedMaterials.has(materialByTarget.get(id))) continue
          const target = targetById(id)
          if (!target) continue
          const baseSide = hasSides(target) ? pick.side || sideOf(pick, id) : null
          // 原始锚点和镜像点各自带明确患者侧；镜像侧只由原始侧取反得到。
          const spots = baseSide
            ? [
                { x: pick.x, y: pick.y, z: pick.z, side: baseSide },
                { x: -pick.x, y: pick.y, z: pick.z, side: oppositeSide(baseSide) },
              ]
            : [{ x: pick.x, y: pick.y, z: pick.z, side: null }]
          for (const spot of spots) {
            v.set(spot.x, spot.y, spot.z).applyMatrix4(figure.matrixWorld).project(camera)
            if (v.z < -1 || v.z > 1) continue
            const sx = rect.left + rect.width * (0.5 + v.x / 2)
            const sy = rect.top + rect.height * (0.5 - v.y / 2)
            const dist = Math.hypot(sx - clientX, sy - clientY)
            if (dist >= 14 || (best && dist >= best.dist)) continue
            best = { dist, targetId: id, side: spot.side }
          }
        }
        return best ? { targetId: best.targetId, hit: null, side: best.side } : null
      }

      function onDown(event) {
        if (event.pointerType === "mouse" && event.button !== 0) return
        pointers.add(event.pointerId)
        pointerPos.set(event.pointerId, { x: event.clientX, y: event.clientY })
        if (pointers.size >= 2) {
          drag = null
          const pts = [...pointerPos.values()]
          pinch = {
            dist: Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y),
            z: camZ,
          }
          return
        }
        drag = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          lastX: event.clientX,
          lastY: event.clientY,
          turned: false,
        }
        try {
          view.setPointerCapture(event.pointerId)
        } catch {
          /* 捕获失败时仍按移动距离判断 */
        }
      }

      function onMove(event) {
        if (pointerPos.has(event.pointerId)) {
          pointerPos.set(event.pointerId, { x: event.clientX, y: event.clientY })
        }
        if (pinch && pointerPos.size >= 2) {
          const pts = [...pointerPos.values()]
          const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y)
          if (pinch.dist > 8 && dist > 8) setZoom(pinch.z * (pinch.dist / dist))
          return
        }
        if (!drag || event.pointerId !== drag.id || pointers.size > 1) return
        const dist = Math.hypot(event.clientX - drag.x, event.clientY - drag.y)
        if (dist > DRAG_PX) {
          drag.turned = true
          if (!focusCenter && camZ < BODY_CAMERA.z) {
            camera.position.y = Math.min(1.55, Math.max(0.08, camera.position.y + (event.clientY - drag.lastY) * camZ * 0.61 / view.clientHeight))
          }
          updatePose(figure.rotation.y + (event.clientX - drag.lastX) * 0.008)
        }
        drag.lastX = event.clientX
        drag.lastY = event.clientY
      }

      function onUp(event) {
        pointers.delete(event.pointerId)
        pointerPos.delete(event.pointerId)
        if (pointerPos.size < 2) pinch = null
        if (!drag || drag.id !== event.pointerId) return
        const dist = Math.hypot(event.clientX - drag.x, event.clientY - drag.y)
        const turned = drag.turned
        drag = null
        if (turned || dist > DRAG_PX || pointers.size > 0) return
        if (dist < DRAG_PX) pick(event.clientX, event.clientY)
      }

      function onCancel(event) {
        pointers.delete(event.pointerId)
        pointerPos.delete(event.pointerId)
        if (pointerPos.size < 2) pinch = null
        if (drag?.id === event.pointerId) drag = null
      }

      listen(view, "pointerdown", onDown)
      listen(view, "pointermove", onMove)
      listen(view, "pointerup", onUp)
      listen(view, "pointercancel", onCancel)
      let contextLostRetried = false
      listen(renderer.domElement, "webglcontextlost", (event) => {
        event.preventDefault()
        fail()
        // 上下文丢失多半能自己恢复：自动重建一次，别让人手点「重试」；
        // 接连丢就不再硬试，交给手动重试。
        if (!contextLostRetried && mounted) {
          contextLostRetried = true
          window.setTimeout(() => {
            if (!mounted) return
            setPhase("loading")
            setProgress(0)
            setAttempt((n) => n + 1)
          }, 800)
        }
      })

      function resize() {
        const width = view.clientWidth
        const height = view.clientHeight
        if (width < 2 || height < 2 || !renderer || !labelRenderer) return
        if (size.x === width && size.y === height) return
        size.set(width, height)
        camera.aspect = width / height
        camera.updateProjectionMatrix()
        needsResize = true
        invalidate()
      }

      resizeObserver = new ResizeObserver(resize)
      resizeObserver.observe(view)
      resize()

      // 下载进度 0.2 秒刷一次：快网上每个数据块都 setState 太频繁。
      let downloadTimer = 0
      const syncDownload = () => {
        if (downloadTimer) return
        downloadTimer = window.setTimeout(() => {
          downloadTimer = 0
          if (mounted) setDownload(downloadSnapshot())
        }, 200)
      }
      const offDownload = listenToDownloads(syncDownload)
      unlisten.push(() => {
        offDownload()
        window.clearTimeout(downloadTimer)
      })
      syncDownload()
      loadBody(figure, invalidate).catch((err) => {
        // 加载失败的具体原因挂到节点上：真机上没法开 devtools，还能从 dataset 里看出来。
        try {
          view.dataset.error = String(err?.message || err)
        } catch {
          /* dataset 不可用就算了 */
        }
        fail()
      })
    } catch {
      fail()
    }

    return () => {
      mounted = false
      release()
    }
  }, [attempt])

  useEffect(() => {
    paintRef.current()
  }, [chiefSiteId, chiefSide, items, painByOrder, painKeyByOrder, highlightTargets, readOnly, annotation, selectedTargets, assessmentSpots])

  return (
    <section className={phase === "failed" ? "body-stage is-failed" : "body-stage"}>
      <div className="body-stage-view" ref={viewRef} />
      {readOnly ? (
        <svg className="body-annotation" ref={overlayRef} aria-hidden="true" style={{ visibility: phase === "ready" ? "visible" : "hidden" }}>
          <circle r="13" />
          <path />
        </svg>
      ) : null}
      {reselecting && phase === "ready" ? <p className="body-stage-hint">再点一个地方，改要治的位置</p> : null}
      {phase === "ready" ? (
        <div className="body-stage-actions">
          <div className="body-view-group">
            <button type="button" aria-pressed={facing === "front"} onClick={() => yawRef.current?.(0)}>正面</button>
            <button type="button" aria-pressed={facing === "back"} onClick={() => yawRef.current?.(Math.PI)}>背面</button>
          </div>
          {readOnly ? <button type="button" onClick={() => resetRef.current?.()}><Icon name="reset" size={17} /> 复位</button> : null}
          <div className="body-view-group">
            <button type="button" title="靠近" aria-label="靠近" onClick={() => zoomRef.current?.(-0.35)}><Icon name="add" /></button>
            <button type="button" title="远离" aria-label="远离" onClick={() => zoomRef.current?.(0.35)}><Icon name="minus" /></button>
          </div>
        </div>
      ) : null}
      {phase === "ready" ? (
        <p className="body-stage-credit">BodyParts3D，© Database Center for Life Science，CC BY 4.0</p>
      ) : null}
      {phase === "loading" ? (
        <p className="body-stage-fail">
          <span>
            {`正在加载人体 ${progress}/${BODY_FILES.length}`}
            {download.received > 0 || download.retrying ? (
              <>
                <br />
                <small>
                  {`已下载 ${megabytes(download.received)} / ${megabytes(BODY_BYTES)} MB`}
                  {download.retrying ? " · 网络较慢，正在自动重试" : ""}
                </small>
              </>
            ) : null}
          </span>
        </p>
      ) : null}
      {phase === "failed" ? (
        <>
          <p className="body-stage-fail">模型没有加载出来</p>
          <div className="body-stage-actions">
            <button
              type="button"
              onClick={() => {
                setPhase("loading")
                setProgress(0)
                setAttempt((n) => n + 1)
              }}
            >
              重试
            </button>
          </div>
        </>
      ) : null}
    </section>
  )
}
