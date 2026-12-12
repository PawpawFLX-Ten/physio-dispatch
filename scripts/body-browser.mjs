/* global document, innerWidth, requestAnimationFrame */
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import fs from "node:fs"
import net from "node:net"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import assert from "node:assert/strict"
import { chromium } from "playwright-core"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

export const button = (page, name) => page.getByRole("button", { name, exact: true })
export const ready = (page) => page.locator('.body-stage-view[data-ready="1"]').waitFor({ timeout: 30000 })

export async function drawn(page) {
  await page.evaluate(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolve)))))
}

export async function shot(page, dir, file) {
  await drawn(page)
  const overflow = await page.evaluate(() => {
    const elements = document.querySelectorAll(".workspace, .panel, .panel-head, .task-row, .task-sheet, .workspace-header, .muscle-menu, .muscle-row")
    return [document.documentElement.scrollWidth > innerWidth ? "页面" : "", ...Array.from(elements)
      .filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => el.className)].filter(Boolean)
  })
  assert.deepEqual(overflow, [], `${file} 横向溢出: ${overflow}`)
  await page.screenshot({ path: path.join(dir, `${file}.png`) })
}

// 使用真实画布手势，按正交投影计算屏幕坐标；不直接调用组件回调。
export async function musclePoint(page, target, side = "left") {
  await drawn(page)
  return page.locator(".body-stage-view").evaluate((view, { target, side }) => {
    const point = JSON.parse(view.dataset.picks)[target]
    const camera = JSON.parse(view.dataset.camera)
    const rect = view.getBoundingClientRect()
    const scale = rect.height / camera.span
    const px = point.x * (side === "right" ? -1 : 1) * Math.cos(camera.yaw) + point.z * Math.sin(camera.yaw)
    return { x: rect.left + rect.width / 2 + (px - camera.x) * scale, y: rect.top + rect.height / 2 - (point.y - camera.y) * scale }
  }, { target, side })
}

export async function tapMuscle(page, target, side) {
  const { x, y } = await musclePoint(page, target, side)
  await page.touchscreen.tap(x, y)
}

export async function touchInput(page) {
  const cdp = await page.context().newCDPSession(page)
  return (type, ...touchPoints) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints })
}

export async function runBrowser(name, test) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `body-${name}-`))
  const dataDir = path.join(dir, "data")
  const dist = path.join(dir, "dist")
  const build = spawnSync(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), "build", "--config", "client/vite.config.js", "--outDir", dist, "--emptyOutDir"], { cwd: root, stdio: "inherit" })
  assert.equal(build.status, 0)
  const reservation = net.createServer()
  reservation.listen(0, "127.0.0.1")
  await once(reservation, "listening")
  const port = reservation.address().port
  await new Promise((resolve) => reservation.close(resolve))
  const base = `http://127.0.0.1:${port}`
  const server = spawn(process.execPath, ["server/index.js"], {
    cwd: root, stdio: ["ignore", "pipe", "inherit"],
    env: { ...process.env, DATA_DIR: dataDir, DIST_DIR: dist, HOST: "127.0.0.1", PORT: String(port), TLS_KEY: "", TLS_CERT: "", BACKUP_MIRROR_DIR: "" },
  })
  const stopped = once(server, "exit")
  let browser
  try {
    await once(server.stdout, "data", { signal: AbortSignal.timeout(10000) })
    browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) })
    const errors = []
    async function phone(options = {}, prepare) {
      const page = await browser.newPage({
        viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, serviceWorkers: "block", ...options,
      })
      page.setDefaultTimeout(12000)
      page.on("pageerror", (error) => errors.push(error.message))
      page.on("console", (message) => {
        if (/THREE\.WebGLProgram: Shader Error|GL_INVALID_|GL_OUT_OF_MEMORY/.test(message.text())) errors.push(message.text())
      })
      page.on("request", (request) => {
        if (/\/api\/(setup|claim|staff|session|patients|entries|today)\b/.test(request.url())) errors.push(`页面不应访问 ${request.url()}`)
      })
      await prepare?.(page)
      await page.goto(base)
      await page.getByRole("heading", { name: "任务清单" }).waitFor()
      return page
    }
    const load = async () => (await fetch(`${base}/api/body-tasks`)).json()
    await test({ phone, base, load, dir })
    assert.deepEqual(errors, [])
    console.log(`${name.toUpperCase()}_E2E_OK：${dir}`)
  } finally {
    await browser?.close()
    server.kill()
    await stopped
    for (const target of [dist, dataDir]) fs.rmSync(target, { recursive: true, force: true })
  }
}
