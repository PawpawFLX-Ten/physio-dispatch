// 治疗室派工的 service worker：
// - 人体、哈希资源、图标长期复用；应用壳单独按版本清理，更新时不重下人体
// - 页面本身网络优先，网络不通时明确回退到上次缓存的应用壳
// - /api 永远直连，失败就让页面明明白白报「未能保存」，绝不把没存上的操作当成功
// 旧版把应用壳和资源都放进这个名字；保留名字并在激活时只清应用壳，已下载的人体才不会丢。
const RESOURCE_CACHE = "physio-dispatch-v1"
const SHELL_CACHE = "physio-dispatch-shell-v1"
const SHELL_PREFIX = "physio-dispatch-shell-"
const SHELL_URL = "/"

function immutableResource(url) {
  return /^\/(?:body|draco|icons|assets)\//.test(url.pathname)
}

function apiRequest(url) {
  return url.pathname === "/api" || url.pathname.startsWith("/api/")
}

async function readCache(name, request) {
  try {
    const cache = await caches.open(name)
    return await cache.match(request)
  } catch {
    return null
  }
}

async function writeCache(name, request, response) {
  try {
    const copy = response.clone()
    const cache = await caches.open(name)
    await cache.put(request, copy)
  } catch {
    // 配额满、隐私模式或写入中断都不能吃掉已经拿到的网络响应。
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      // 只预取应用壳；人体模型仍在真正展开时下载。
      .then((cache) => cache.addAll([SHELL_URL]))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys()
      await Promise.all(
        keys
          .filter((key) => key.startsWith(SHELL_PREFIX) && key !== SHELL_CACHE)
          .map((key) => caches.delete(key)),
      )

      // 迁移旧版混合缓存：删掉旧页面和普通静态响应，保留人体、图标和哈希资源。
      const resources = await caches.open(RESOURCE_CACHE)
      const requests = await resources.keys()
      await Promise.all(
        requests
          .filter((request) => {
            const url = new URL(request.url)
            return url.origin === self.location.origin && !immutableResource(url)
          })
          .map((request) => resources.delete(request)),
      )
      await self.clients.claim()
    })(),
  )
})

function resourceResponse(event) {
  const request = event.request
  let write = Promise.resolve()
  const response = (async () => {
    // 人体下载卡住后的 reload 必须真正回网络，不能被 SW 里的旧副本再次挡住。
    const cached = request.cache === "reload" || request.cache === "no-store"
      ? null
      : await readCache(RESOURCE_CACHE, request)
    if (cached) return cached
    const fetched = await fetch(request)
    if (fetched.ok && request.cache !== "no-store") write = writeCache(RESOURCE_CACHE, request, fetched)
    return fetched
  })()
  // 缓存后台收尾，不拖住模型响应体的流式读取；写入失败已由 writeCache 接住。
  event.waitUntil(response.then(() => write))
  return response
}

async function navigationResponse(request) {
  try {
    const response = await fetch(request)
    if (response.ok && response.headers.get("content-type")?.includes("text/html")) {
      await writeCache(SHELL_CACHE, SHELL_URL, response)
    }
    return response
  } catch {
    const cached = await readCache(SHELL_CACHE, SHELL_URL)
    if (cached) return cached
    return new Response("当前离线，且没有可用的应用缓存。请联网后重试。", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
    })
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request
  if (request.method !== "GET") return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || apiRequest(url)) return

  if (request.mode === "navigate") {
    event.respondWith(navigationResponse(request))
    return
  }
  if (immutableResource(url)) {
    event.respondWith(resourceResponse(event))
  }
  // 其他请求直接走网络；尤其不能把缺失的 JS/CSS 回退成首页 HTML。
})

// 本机任务提醒：点击通知时优先聚焦已打开的派工页面，没有就新开。
self.addEventListener("notificationclick", (event) => {
  event.notification.close()
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((list) => {
      const hit = list.find((client) => new URL(client.url).origin === self.location.origin)
      if (hit) return hit.focus()
      return self.clients.openWindow("/")
    }),
  )
})
