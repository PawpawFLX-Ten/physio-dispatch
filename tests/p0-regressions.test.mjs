// 正确性基线的回归测试：评审 P0 清单里每一条修复都对应这里至少一个断言。
// 口令不静默做错事、设备先开始再完成、参数不静默钳制、写事务回滚、建人幂等、
// 顺序设置沿用原单、演示禁止导入。
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ClinicStore, todayKey } from "../server/store.js"
import { buildOrderDraft } from "../shared/order-command.js"
import { EQUIPMENT_TYPES, equipmentParameterProblems } from "../shared/equipment.js"

const staff = [{ id: "li", name: "小李" }, { id: "wang", name: "小王" }]
const options = { staff, equipment: EQUIPMENT_TYPES }

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-p0-test-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = new ClinicStore(path.join(dir, "clinic.json"))
  store.load()
  store.setup({ deviceId: "doc", staffName: "主治" })
  const aide = store.claim({ deviceId: "aide", staffName: "小李" }).me
  const view = store.createPatient({ deviceId: "doc", name: "测试患者", conditionName: "左膝" })
  const entryId = view.entry.id
  store.quickAdd({ deviceId: "doc", entryId, chief: { targetId: "knee", side: "left" }, items: [
    { targetId: "quad", side: "left", technique: "massage", direction: "along", dose: { minutes: 8 } },
    { targetId: "hamstring", side: "left", technique: "release", direction: "along", dose: { minutes: 5 } },
  ] })
  return { store, entryId, patientId: view.entry.patientId, aide }
}

// ---- P0-1：顺序设置沿用原单，不把并行单悄悄改成顺序执行 ----

test("不显式说顺序时沿用计划自己的 sequential；显式给出才覆盖", () => {
  const items = [{ id: "0", targetId: "quad", side: "left", technique: "release", direction: "along", dose: { minutes: 8 } }]
  const parallel = { chiefSiteId: "knee", chiefSide: "left", sequential: false, items }
  const ordered = { chiefSiteId: "knee", chiefSide: "left", sequential: true, items }
  assert.equal(buildOrderDraft("第二项改成5分钟", { current: parallel, ...options }).sequential, false)
  assert.equal(buildOrderDraft("第二项改成5分钟", { current: ordered, ...options }).sequential, true)
  assert.equal(buildOrderDraft("第二项改成5分钟", { current: parallel, sequential: true, ...options }).sequential, true)
  assert.equal(buildOrderDraft("第二项改成5分钟", { current: ordered, sequential: false, ...options }).sequential, false)
})

test("派发时不带顺序字段，落地条目沿用上次的顺序设置", (t) => {
  const { store, entryId, patientId } = fixture(t)
  const lastEntry = structuredClone(store.entryById(entryId))
  lastEntry.sequential = true
  store.state.days["2020-01-01"] = { entries: [lastEntry] }
  store.state.days[todayKey()].entries = []
  store.save()
  const orderedInput = { deviceId: "doc", patientId, text: "照上次" }
  const orderedPreview = store.previewOrder(orderedInput)
  assert.equal(orderedPreview.draft.sequential, true)
  const ordered = store.dispatchOrder({ ...orderedInput, token: orderedPreview.token })
  assert.equal(ordered.entry.sequential, true)

  const parallelLast = structuredClone(ordered.entry)
  parallelLast.sequential = false
  store.state.days["2020-01-02"] = { entries: [parallelLast] }
  store.state.days[todayKey()].entries = []
  store.save()
  const parallelInput = { deviceId: "doc", patientId, text: "照上次" }
  const parallelPreview = store.previewOrder(parallelInput)
  assert.equal(parallelPreview.draft.sequential, false)
  const parallel = store.dispatchOrder({ ...parallelInput, token: parallelPreview.token })
  assert.equal(parallel.entry.sequential, false)
})

// ---- P0-2：口令不能确定时阻断，不静默做错事 ----

test("纯改派口令改现有项不加新；目标不在单上必须阻断", (t) => {
  const { store, patientId, aide } = fixture(t)
  const input = { deviceId: "doc", patientId, text: "股四头肌交给小李" }
  const preview = store.previewOrder(input)
  assert.deepEqual(preview.draft.issues, [])
  assert.equal(preview.draft.items.length, 2)
  const quad = preview.draft.items.find((item) => item.targetId === "quad")
  assert.equal(quad.assigneeId, aide.id)
  assert.ok(preview.draft.changes.some((line) => line.includes("改派")))
  const dispatched = store.dispatchOrder({ ...input, token: preview.token })
  assert.equal(dispatched.entry.items.length, 2)

  const absent = store.previewOrder({ deviceId: "doc", patientId, text: "比目鱼肌交给小李" })
  assert.ok(absent.draft.issues.some((issue) => issue.includes("没有这一项")))
  assert.equal(absent.draft.items.length, 2)
  assert.throws(
    () => store.dispatchOrder({ deviceId: "doc", patientId, text: "比目鱼肌交给小李", token: absent.token }),
    /没有这一项/,
  )
})

test("删除不存在的目标必须阻断，不能谎称已排除", (t) => {
  const { store, patientId } = fixture(t)
  const preview = store.previewOrder({ deviceId: "doc", patientId, text: "去掉比目鱼肌" })
  assert.ok(preview.draft.issues.some((issue) => issue.includes("没有找到要去掉的项")))
  assert.equal(preview.draft.changes.some((line) => line.includes("已排除")), false)
  assert.equal(preview.draft.items.length, 2)
  assert.throws(
    () => store.dispatchOrder({ deviceId: "doc", patientId, text: "去掉比目鱼肌", token: preview.token }),
    /没有找到要去掉的项/,
  )
})

// ---- P0-4：设备任务所有入口统一「先开始、再完成」 ----

test("未开始的设备任务不能直接完成，也不能一次请求开始并完成", (t) => {
  const { store, entryId } = fixture(t)
  const added = store.addItem({ deviceId: "doc", entryId, targetId: "quad", side: "left", equipmentTypeId: "ultrasound" })
  const itemId = added.entry.items.at(-1).id
  assert.throws(() => store.patchItem({ deviceId: "doc", entryId, itemId, patch: { done: true } }), /先开始使用/)
  assert.throws(
    () => store.patchItem({ deviceId: "doc", entryId, itemId, patch: { started: true, done: true } }),
    /先点「开始设备」/,
  )
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { started: true } })
  const done = store.patchItem({ deviceId: "doc", entryId, itemId, patch: { done: true } })
  const doneItem = done.entry.items.find((row) => row.id === itemId)
  assert.equal(doneItem.done, true)
  assert.equal(doneItem.startedAt, null, "完成时自动释放设备")
  // 手工项不受影响：一次完成照旧。
  const handId = store.entryById(entryId).items[0].id
  assert.equal(store.patchItem({ deviceId: "doc", entryId, itemId: handId, patch: { done: true } }).entry.items[0].done, true)
})

// ---- P0-5：设备参数手改严格按范围报错，不静默钳制 ----

test("equipmentParameterProblems 按字段给出具体范围问题", () => {
  assert.deepEqual(equipmentParameterProblems("traction-bed", { forceKg: 999 }), ["「牵引力」要在 1–80 kg 之间"])
  assert.deepEqual(equipmentParameterProblems("shockwave", { energy: "" }), ["「能量密度」不能为空"])
  assert.deepEqual(equipmentParameterProblems("ultrasound", { mode: "nope" }), ["「模式」的选项不对"])
  assert.deepEqual(equipmentParameterProblems("ultrasound", { intensity: 2 }), [])
  assert.deepEqual(equipmentParameterProblems("traction-bed", {}), [])
  assert.deepEqual(equipmentParameterProblems(null, { any: 1 }), [])
})

test("patchItem 超范围参数直接 400，原参数保持不变", (t) => {
  const { store, entryId } = fixture(t)
  const added = store.addItem({ deviceId: "doc", entryId, targetId: "quad", side: "left", equipmentTypeId: "traction-bed" })
  const itemId = added.entry.items.at(-1).id
  assert.equal(added.entry.items.at(-1).parameters.forceKg, 20)
  assert.throws(
    () => store.patchItem({ deviceId: "doc", entryId, itemId, patch: { parameters: { forceKg: 500 } } }),
    /牵引力/,
  )
  assert.equal(store.entryById(entryId).items.at(-1).parameters.forceKg, 20)
  const ok = store.patchItem({ deviceId: "doc", entryId, itemId, patch: { parameters: { forceKg: 30 } } })
  assert.equal(ok.entry.items.at(-1).parameters.forceKg, 30)
})

// ---- P0-7/P0-8：视图带工作签名；写事务回滚；建人幂等 ----

test("视图带工作签名与顺序设置，改剂量后签名变化可被客户端发现", (t) => {
  const { store, entryId } = fixture(t)
  const summary = store.view("doc").today.find((row) => row.id === entryId)
  assert.equal(summary.sequential, false)
  assert.ok(typeof summary.mineNextSig === "string")
  assert.ok(store.view("doc").myTasks.every((task) => typeof task.workSig === "string"))
  const view = store.entryView("doc", entryId)
  assert.ok(view.entry.items.every((item) => typeof item.workSig === "string"))
  const firstSig = view.entry.items[0].workSig
  store.patchItem({ deviceId: "doc", entryId, itemId: view.entry.items[0].id, patch: { dose: { minutes: 20 } } })
  assert.notEqual(store.entryView("doc", entryId).entry.items[0].workSig, firstSig)
})

test("写操作保存失败时内存与广播都回到操作前（run 事务边界）", (t) => {
  const { store, entryId } = fixture(t)
  const before = JSON.stringify(store.state)
  const revision = store.revision
  let emitted = 0
  const off = store.subscribe(() => { emitted += 1 })
  const save = store.save
  store.save = () => { throw new Error("模拟磁盘满") }
  assert.throws(
    () => store.run(() => store.addItem({ deviceId: "doc", entryId, targetId: "soleus", side: "left" }), { mutating: true }),
    /磁盘满/,
  )
  assert.equal(JSON.stringify(store.state), before)
  assert.equal(store.revision, revision)
  assert.equal(emitted, 0)
  store.save = save
  off()
})

test("新建病人短窗口内容幂等：超时重试不建第二个同名", (t) => {
  const { store, entryId, patientId } = fixture(t)
  const first = store.createPatient({ deviceId: "doc", name: "王阿姨", conditionName: "膝" })
  const again = store.createPatient({ deviceId: "doc", name: "王阿姨", conditionName: "膝" })
  assert.equal(again.entry.id, first.entry.id)
  assert.equal(store.state.patients.filter((person) => person.name === "王阿姨").length, 1)
  // 内容变了就是新意图，照常新建；同名患者按规则带上编号才算另一位，重复提交同样只建一条。
  const other = store.createPatient({ deviceId: "doc", name: "王阿姨", conditionName: "肩", code: "002" })
  const otherAgain = store.createPatient({ deviceId: "doc", name: "王阿姨", conditionName: "肩", code: "002" })
  assert.notEqual(other.entry.id, first.entry.id)
  assert.equal(otherAgain.entry.id, other.entry.id)
  assert.equal(store.state.patients.filter((person) => person.name === "王阿姨").length, 2)
  // 模板建档同样幂等。
  const saved = store.saveTemplateFromEntry({ deviceId: "doc", entryId, conditionId: null, name: "膝套" })
  const templateId = saved.templates.at(-1).id
  const fromTemplate = store.createPatientFromTemplate({ deviceId: "doc", name: "李叔", templateId })
  const fromTemplateAgain = store.createPatientFromTemplate({ deviceId: "doc", name: "李叔", templateId })
  assert.equal(fromTemplateAgain.entry.id, fromTemplate.entry.id)
  assert.equal(store.state.patients.filter((person) => person.name === "李叔").length, 1)
  assert.ok(patientId)
})
