import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js"
import { MeshoptDecoder } from "three/examples/jsm/libs/meshopt_decoder.module.js"
import { BODY_FILES } from "../../../../shared/body-map.js"
import { BODY_VERSION } from "../../../../shared/body-assets.js"
import { createLimiter, downloadBytes } from "../../../../shared/body-download.js"
import { createBodyBlueprintLoader } from "./model-blueprint.js"
import { createPromiseCache } from "./promise-cache.js"

const gltfCache = createPromiseCache()
const sharedLoader = new GLTFLoader()
// 模型用 meshopt + 量化（KHR_mesh_quantization）压的：解码器是纯 JS 随包走。
sharedLoader.setMeshoptDecoder(MeshoptDecoder)
// 字节自己下（卡死会断开重下，GLTFLoader 自带的下载做不到），同时最多下 4 个。
const downloadSlot = createLimiter(4)
// 下载跨挂载继续跑，离开病人页再回来，进度接着显示。
const downloadState = new Map()
const downloadListeners = new Set()

function reportDownload(file, patch) {
  if (patch) downloadState.set(file, { ...downloadState.get(file), ...patch })
  else downloadState.delete(file)
  for (const listener of downloadListeners) listener()
}

export function downloadSnapshot() {
  let received = 0
  let retrying = false
  for (const state of downloadState.values()) {
    received += state.received || 0
    if (state.retrying && !state.done) retrying = true
  }
  return { received, retrying }
}

export function listenToDownloads(listener) {
  downloadListeners.add(listener)
  return () => downloadListeners.delete(listener)
}

function loadBodyFile(file, version) {
  return gltfCache(`${version}:${file}`, () =>
    downloadSlot(() =>
      downloadBytes(`/body/${file}?v=${version}`, {
        onProgress: (received) => reportDownload(file, { received }),
        // 重下从头开始，已收的字节不算数。
        onRetry: () => reportDownload(file, { received: 0, retrying: true }),
      }),
    )
      .then((buffer) => {
        reportDownload(file, { done: true })
        return sharedLoader.parseAsync(buffer, "/body/")
      })
      .catch((error) => {
        reportDownload(file, null)
        throw error
      }),
  )
}

const loadBlueprint = createBodyBlueprintLoader(async (version) => {
  const models = await Promise.all(BODY_FILES.map(async (file) => {
    const gltf = await loadBodyFile(file, version)
    return { file, scene: gltf.scene }
  }))
  return models
})

export function loadBodyBlueprint(onProgress) {
  const pending = loadBlueprint(BODY_VERSION)
  // 蓝图本身同航共享；每个挂载仍各自观察文件完成数，后进页面不会卡在 0/15。
  let loaded = 0
  for (const file of BODY_FILES) {
    loadBodyFile(file, BODY_VERSION).then(() => {
      loaded += 1
      onProgress?.(loaded)
    }, () => {})
  }
  return pending
}
