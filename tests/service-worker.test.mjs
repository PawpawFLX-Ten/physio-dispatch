import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { fileURLToPath } from "node:url"

const ORIGIN = "https://clinic.test"
const RESOURCE_CACHE = "physio-dispatch-v1"
const SHELL_CACHE = "physio-dispatch-shell-v1"
const source = fs.readFileSync(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "../client/public/sw.js"),
  "utf8",
)

function absolute(input) {
  return new URL(input, ORIGIN).href
}

function html(body = "app shell") {
  return new Response(body, { headers: { "Content-Type": "text/html; charset=utf-8" } })
}

class MemoryCache {
  constructor(storage, name) {
    this.storage = storage
    this.name = name
    this.entries = new Map()
  }

  key(input) {
    const request = input instanceof Request ? input : new Request(absolute(input))
    return `${request.method} ${request.url}`
  }

  async match(input) {
    const hit = this.entries.get(this.key(input))
    return hit ? hit.response.clone() : undefined
  }

  async put(input, response) {
    if (this.storage.failedPuts.has(this.name)) throw new Error("quota exceeded")
    const request = input instanceof Request ? input : new Request(absolute(input))
    this.entries.set(this.key(request), { request: request.clone(), response: response.clone() })
  }

  async addAll(inputs) {
    for (const input of inputs) {
      const request = new Request(absolute(input))
      const response = await this.storage.fetch(request)
      if (!response.ok) throw new Error(`precache failed: ${response.status}`)
      await this.put(request, response)
    }
  }

  async keys() {
    return [...this.entries.values()].map(({ request }) => request.clone())
  }

  async delete(input) {
    return this.entries.delete(this.key(input))
  }
}

class MemoryCaches {
  constructor() {
    this.stores = new Map()
    this.failedPuts = new Set()
    this.fetch = async () => {
      throw new Error("fetch is not configured")
    }
  }

  async open(name) {
    if (!this.stores.has(name)) this.stores.set(name, new MemoryCache(this, name))
    return this.stores.get(name)
  }

  async keys() {
    return [...this.stores.keys()]
  }

  async delete(name) {
    return this.stores.delete(name)
  }

  async seed(name, input, response) {
    const cache = await this.open(name)
    await cache.put(input, response)
  }

  async match(name, input) {
    const cache = await this.open(name)
    return cache.match(input)
  }
}

function createWorker(fetchImpl) {
  const listeners = new Map()
  const caches = new MemoryCaches()
  const calls = []
  const state = { claimed: 0, skipped: 0 }
  let network = fetchImpl
  const trackedFetch = async (request) => {
    calls.push(request.url)
    return network(request)
  }
  caches.fetch = trackedFetch
  const self = {
    location: new URL(ORIGIN),
    addEventListener(type, listener) {
      listeners.set(type, listener)
    },
    async skipWaiting() {
      state.skipped += 1
    },
    clients: {
      async claim() {
        state.claimed += 1
      },
      async matchAll() {
        return []
      },
      async openWindow() {},
    },
  }
  vm.runInNewContext(source, { self, caches, fetch: trackedFetch, URL, Request, Response }, { filename: "sw.js" })

  async function lifecycle(type) {
    const pending = []
    listeners.get(type)({ waitUntil: (promise) => pending.push(Promise.resolve(promise)) })
    await Promise.all(pending)
  }

  return {
    caches,
    calls,
    state,
    setNetwork(next) {
      network = next
    },
    install: () => lifecycle("install"),
    activate: () => lifecycle("activate"),
    async fetch(input, init) {
      const requestInit = { ...init }
      delete requestInit.mode
      const request = input instanceof Request ? input : new Request(absolute(input), requestInit)
      if (init?.mode) Object.defineProperty(request, "mode", { value: init.mode })
      let responsePromise = null
      const pending = []
      listeners.get("fetch")({
        request,
        respondWith(response) {
          responsePromise = Promise.resolve(response)
        },
        waitUntil(promise) {
          pending.push(Promise.resolve(promise))
        },
      })
      if (!responsePromise) return { handled: false, response: null }
      const response = await responsePromise
      return { handled: true, response, done: Promise.all(pending) }
    },
  }
}

test("install precaches only the shell and activation preserves long-lived resources", async () => {
  const worker = createWorker(async () => html("new shell"))
  await worker.caches.seed(RESOURCE_CACHE, "/", html("old shell"))
  await worker.caches.seed(RESOURCE_CACHE, "/manifest.webmanifest", new Response("{}"))
  await worker.caches.seed(RESOURCE_CACHE, "/body/arm.glb?v=old", new Response("old model"))
  await worker.caches.seed(RESOURCE_CACHE, "/assets/index-oldhash.js", new Response("old hash"))
  await worker.caches.seed(RESOURCE_CACHE, "/icons/icon-192.png", new Response("old icon"))
  await worker.caches.seed("physio-dispatch-shell-v0", "/", html("obsolete shell"))
  await worker.caches.seed("another-application", "/", html("unrelated"))

  await worker.install()
  assert.deepEqual(worker.calls, [absolute("/")])
  assert.equal(worker.state.skipped, 1)
  await worker.activate()
  assert.equal(worker.state.claimed, 1)
  assert.equal(await worker.caches.match(RESOURCE_CACHE, "/"), undefined)
  assert.equal(await worker.caches.match(RESOURCE_CACHE, "/manifest.webmanifest"), undefined)
  assert.equal(await (await worker.caches.match(RESOURCE_CACHE, "/body/arm.glb?v=old")).text(), "old model")
  assert.equal(await (await worker.caches.match(RESOURCE_CACHE, "/assets/index-oldhash.js")).text(), "old hash")
  assert.equal(await (await worker.caches.match(RESOURCE_CACHE, "/icons/icon-192.png")).text(), "old icon")
  assert.deepEqual(await worker.caches.keys(), [RESOURCE_CACHE, "another-application", SHELL_CACHE])
  assert.equal(await (await worker.caches.match("another-application", "/")).text(), "unrelated")
})

test("immutable resource matching keeps versioned URLs separate and reuses each exact response", async () => {
  let downloads = 0
  const worker = createWorker(async (request) => {
    downloads += 1
    return new Response(`model ${new URL(request.url).searchParams.get("v")}`)
  })
  await worker.caches.seed(RESOURCE_CACHE, "/body/arm.glb?v=one", new Response("model one"))

  const one = await worker.fetch("/body/arm.glb?v=one")
  assert.equal(await one.response.text(), "model one")
  assert.equal(downloads, 0)
  const two = await worker.fetch("/body/arm.glb?v=two")
  assert.equal(await two.response.text(), "model two")
  assert.equal(downloads, 1)
  assert.equal(await (await worker.fetch("/body/arm.glb?v=two")).response.text(), "model two")
  assert.equal(downloads, 1)
})

test("reload retries bypass a stale service-worker model response and replace it", async () => {
  let downloads = 0
  const worker = createWorker(async () => {
    downloads += 1
    return new Response("fresh model")
  })
  await worker.caches.seed(RESOURCE_CACHE, "/body/arm.glb?v=one", new Response("stale model"))

  const retried = await worker.fetch(absolute("/body/arm.glb?v=one"), { cache: "reload" })
  assert.equal(await retried.response.text(), "fresh model")
  assert.equal(downloads, 1)
  assert.equal(await (await worker.fetch("/body/arm.glb?v=one")).response.text(), "fresh model")
  assert.equal(downloads, 1)
})

test("cache.put failures never swallow immutable or navigation network responses", async () => {
  const worker = createWorker(async (request) => (
    request.mode === "navigate" ? html("online shell") : new Response("new asset")
  ))
  worker.caches.failedPuts.add(RESOURCE_CACHE)
  worker.caches.failedPuts.add(SHELL_CACHE)

  const asset = await worker.fetch("/assets/index-newhash.js")
  assert.equal(asset.response.status, 200)
  assert.equal(await asset.response.text(), "new asset")
  await asset.done
  const navigation = await worker.fetch("/", { mode: "navigate" })
  assert.equal(navigation.response.status, 200)
  assert.equal(await navigation.response.text(), "online shell")
  await navigation.done
})

test("immutable responses do not wait for background cache writes", async () => {
  const worker = createWorker(async () => new Response("streamed asset"))
  const cache = await worker.caches.open(RESOURCE_CACHE)
  const put = cache.put.bind(cache)
  let markStarted
  let release
  const started = new Promise((resolve) => { markStarted = resolve })
  const blocked = new Promise((resolve) => { release = resolve })
  cache.put = async (...args) => {
    markStarted()
    await blocked
    return put(...args)
  }

  const pending = worker.fetch("/assets/index-stream.js")
  let responded = false
  pending.then(() => { responded = true })
  try {
    await started
    await new Promise((resolve) => setTimeout(resolve, 0))
    assert.equal(responded, true)
  } finally {
    release()
  }
  const result = await pending
  await result.done
  assert.equal(await result.response.text(), "streamed asset")
})

test("API reads and writes bypass the service worker even when a matching cache entry exists", async () => {
  let networkCalls = 0
  const worker = createWorker(async () => {
    networkCalls += 1
    throw new Error("must not fetch through the worker")
  })
  await worker.caches.seed(RESOURCE_CACHE, "/api/session?deviceId=old", new Response("stale API"))

  for (const [url, init] of [
    ["/api", undefined],
    ["/api/session?deviceId=old", undefined],
    ["/api/orders/dispatch", { method: "POST", body: "{}" }],
    ["/api/entries/entry/items/item", { method: "PATCH", body: "{}" }],
  ]) {
    const result = await worker.fetch(url, init)
    assert.equal(result.handled, false)
    assert.equal(result.response, null)
  }
  assert.equal(networkCalls, 0)
})

test("navigation has an explicit cached-shell and last-resort offline fallback", async () => {
  const worker = createWorker(async () => html("cached online shell"))
  const online = await worker.fetch("/", { mode: "navigate" })
  assert.equal(await online.response.text(), "cached online shell")
  worker.setNetwork(async () => {
    throw new Error("offline")
  })

  const offline = await worker.fetch("/patients/one?from=today", { mode: "navigate" })
  assert.equal(offline.response.status, 200)
  assert.equal(await offline.response.text(), "cached online shell")
  const ordinaryResource = await worker.fetch("/manifest.webmanifest")
  assert.equal(ordinaryResource.handled, false)

  const emptyWorker = createWorker(async () => {
    throw new Error("offline")
  })
  const missingCache = await emptyWorker.fetch("/", { mode: "navigate" })
  assert.equal(missingCache.response.status, 503)
  assert.equal(missingCache.response.headers.get("cache-control"), "no-store")
  assert.match(await missingCache.response.text(), /当前离线/)
})
