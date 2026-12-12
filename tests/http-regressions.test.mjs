// 覆盖真实 HTTP 适配层：直接测 ClinicStore 无法发现路由漏传版本号。
import test from "node:test"
import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { once } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import net from "node:net"
import { fileURLToPath } from "node:url"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

// 起一套一次性的真实服务：独立端口、临时数据目录，不碰 data/ 里的真实档案。
async function startClinic(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-http-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const reservation = net.createServer()
  reservation.listen(0, "127.0.0.1")
  await once(reservation, "listening")
  const port = reservation.address().port
  await new Promise((resolve) => reservation.close(resolve))
  const server = spawn(process.execPath, ["server/index.js"], {
    cwd: root,
    env: {
      ...process.env, HOST: "127.0.0.1", PORT: String(port),
      DATA_DIR: dir, DIST_DIR: path.join(dir, "dist"),
      TLS_KEY: "", TLS_CERT: "", BACKUP_MIRROR_DIR: "",
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  const stopped = once(server, "exit")
  t.after(async () => {
    server.kill()
    await stopped
  })
  await once(server.stdout, "data", { signal: AbortSignal.timeout(5000) })
  const base = `http://127.0.0.1:${port}`
  async function request(route, body, method = "POST", status = 200) {
    const response = await fetch(`${base}${route}`, {
      method, headers: { "Content-Type": "application/json" },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(5000),
    })
    const result = await response.json()
    assert.equal(response.status, status, `${method} ${route}: ${result.error || "响应状态不符"}`)
    return result
  }
  return request
}

test("人体任务图可直接使用，拒绝旧版本、重复位置、错误侧别与错误关联", async (t) => {
  const request = await startClinic(t)
  const path = "/api/body-tasks"
  const empty = await request(path, null, "GET")
  assert.equal(empty.version, null)
  const row = { targetId: "quad", side: "left", technique: "stretch", seconds: 20, done: false, conditionId: "knee" }
  const saved = await request(path, { items: [{ ...row, assigneeId: "ignored" }], expectedVersion: empty.version }, "PUT")
  assert.deepEqual(saved.items, [row])
  assert.equal((await request("/api/session?deviceId=fresh", null, "GET")).stage, "setup")
  await request(path, { items: [], expectedVersion: empty.version }, "PUT", 409)
  for (const items of [[row, row], [{ ...row, side: null }], [{ ...row, seconds: -2 }], [{ ...row, conditionId: "cuff" }]]) {
    await request(path, { items, expectedVersion: saved.version }, "PUT", 400)
  }
  assert.deepEqual((await request(path, null, "GET")).items, [row])
  const cleared = await request(path, { items: [], expectedVersion: saved.version }, "PUT")
  assert.notEqual(cleared.version, null)
  await request(path, { items: [row], expectedVersion: empty.version }, "PUT", 409)
})

test("局域网 HTTP 删除必须拒绝另一台手机修改后的旧版本", { timeout: 15000 }, async (t) => {
  const request = await startClinic(t)
  await request("/api/setup", { deviceId: "doc", staffName: "主治" })
  await request("/api/claim", { deviceId: "aide", staffName: "小李" })
  const created = await request("/api/patients", { deviceId: "doc", name: "模拟患者" })
  const route = `/api/entries/${created.entry.id}`
  await request(`${route}/chief`, { deviceId: "doc", targetId: "knee", side: "left" })
  const added = await request(`${route}/items`, { deviceId: "doc", targetId: "quad", side: "left" })
  const itemId = added.entry.items[0].id
  const edited = await request(`${route}/items/${itemId}`, {
    deviceId: "aide", expectedVersion: added.entry.version, patch: { dose: { minutes: 12 } },
  }, "PATCH")
  await request(`${route}/items/${itemId}`, {
    deviceId: "doc", expectedVersion: added.entry.version,
  }, "DELETE", 409)
  const fresh = await request(`${route}?deviceId=doc`, null, "GET")
  assert.equal(fresh.entry.items[0].dose.minutes, 12)
  assert.equal(fresh.entry.version, edited.entry.version)
  // 新版本可以删，query 中的设备身份仍可使用。
  const removed = await request(`${route}/items/${itemId}?deviceId=doc`, {
    expectedVersion: fresh.entry.version,
  }, "DELETE")
  assert.equal(removed.entry.items.length, 0)
})

test("执行按钮只回传今日队列；并发改了档案时必须回全量，旧客户端仍能获得整张单", async (t) => {
  const request = await startClinic(t)
  const deviceId = "doc"
  await request("/api/setup", { deviceId, staffName: "主治" })
  const first = await request("/api/patients", { deviceId, name: "模拟甲" })
  const route = `/api/entries/${first.entry.id}`
  await request(`${route}/chief`, { deviceId, targetId: "knee", side: "left" })
  const added = await request(`${route}/items`, { deviceId, targetId: "quad", side: "left" })
  const base = (snap) => ({ instanceId: snap.instanceId, date: snap.date, revision: snap.revision, staffId: snap.me.id })
  const itemRoute = `${route}/items/${added.entry.items[0].id}`
  // 只读预览不应让刚加载的目录失效。
  await request("/api/orders/preview", { deviceId, patientId: first.entry.patientId, text: "第一项改成5分钟" })
  const compact = await request(itemRoute, { deviceId, todayBase: base(added), patch: { done: true } }, "PATCH")
  assert.equal(compact.todayOnly, true)
  for (const field of ["entry", "patients", "templates", "equipmentTypes", "pairings"]) assert.equal(field in compact, false)
  assert.equal(compact.myTasks[0].done, true)
  assert.equal(compact.today[0].doneCount, 1)
  assert.equal(compact.todayByStaff[0].done, 1)
  assert.ok(compact.revision > added.revision)
  await request("/api/patients", { deviceId, name: "模拟乙" })
  const full = await request(itemRoute, { deviceId, todayBase: base(compact), patch: { done: false } }, "PATCH")
  assert.equal(full.patients.length, 2)
  assert.equal(full.myTasks[0].done, false)
  assert.equal("entry" in full, false)
  const legacy = await request(itemRoute, { deviceId, patch: { done: true } }, "PATCH")
  assert.equal(legacy.entry.items[0].done, true)
  assert.equal(legacy.patients.length, 2)
})

test("局域网 HTTP 同名患者：路由不丢编号，撞车返回 400，任务卡和病人页带可区分的标识", { timeout: 15000 }, async (t) => {
  const request = await startClinic(t)
  await request("/api/setup", { deviceId: "doc", staffName: "主治" })
  const aide = (await request("/api/claim", { deviceId: "aide", staffName: "小李" })).me
  const first = await request("/api/patients", { deviceId: "doc", name: "张伟", conditionName: "左膝", code: "0012" })
  const second = await request("/api/patients", { deviceId: "doc", name: "张伟", conditionName: "右膝", code: "0037" })
  assert.notEqual(first.entry.patientId, second.entry.patientId)
  assert.equal(first.entry.patientTag, "0012")
  assert.equal(second.entry.patientTag, "0037")
  // 已有同名：不填编号、或编号和同名的重复，都是 400 并带一句能照着做的话。
  const missing = await request("/api/patients", { deviceId: "aide", name: "张伟", conditionName: "腰" }, "POST", 400)
  assert.match(missing.error, /请填写编号区分/)
  const repeated = await request("/api/patients", { deviceId: "aide", name: "张伟", conditionName: "腰", code: "0037" }, "POST", 400)
  assert.match(repeated.error, /请核对是不是同一位/)
  // 两位各派一项给小李：执行卡上的病人名字相同、标识不同。
  for (const view of [first, second]) {
    const route = `/api/entries/${view.entry.id}`
    await request(`${route}/chief`, { deviceId: "doc", targetId: "knee", side: "left" })
    await request(`${route}/items`, { deviceId: "doc", targetId: "quad", side: "left", assigneeId: aide.id })
  }
  const session = await request("/api/session?deviceId=aide", null, "GET")
  assert.deepEqual(session.myTasks.map((task) => [task.patientName, task.patientTag]).sort(), [["张伟", "0012"], ["张伟", "0037"]])
  assert.deepEqual(session.today.map((row) => row.patientTag).sort(), ["0012", "0037"])
  const detail = await request(`/api/entries/${second.entry.id}?deviceId=aide`, null, "GET")
  assert.equal(detail.entry.patientTag, "0037")
  assert.equal(detail.entry.patientCode, "0037")
  // 改名接口同样收编号：李叔改成另一位张伟；撞车的被 400 拦住。
  const li = await request("/api/patients", { deviceId: "doc", name: "李叔", code: "0003" })
  const renamed = await request(`/api/patients/${li.entry.patientId}/rename`, { deviceId: "doc", name: "张伟" })
  assert.deepEqual(renamed.today.map((row) => row.patientTag).sort(), ["0003", "0012", "0037"])
  await request(`/api/patients/${li.entry.patientId}/rename`, { deviceId: "doc", name: "张伟", code: "0012" }, "POST", 400)
  // 编号落盘：另一位治疗师重新拉取，标识保持不变。
  const again = await request("/api/session?deviceId=aide", null, "GET")
  assert.equal(again.patients.find((row) => row.id === second.entry.patientId).code, "0037")
})
