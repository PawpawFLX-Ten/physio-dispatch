// 发布前审查回归：主路径、口令正向限定、撤销闭环、今日标记关联规则、模板主诉保护。
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ClinicStore } from "../server/store.js"
import { buildOrderDraft } from "../shared/order-command.js"
import { EQUIPMENT_TYPES } from "../shared/equipment.js"
import { findItemTodayMark, painOrderKeys } from "../shared/today-marks.js"
import { itemSnapshot } from "../shared/item-snapshot.js"

const staff = [{ id: "li", name: "小李" }, { id: "wang", name: "小王" }]
const options = { staff, equipment: EQUIPMENT_TYPES }
const baseItems = () => [
  { id: "0", targetId: "quad", side: "left", technique: "massage", direction: "along", dose: { minutes: 8 } },
  { id: "1", targetId: "hamstring", side: "left", technique: "release", direction: "along", dose: { minutes: 5 } },
]

function draftOf(text, items = baseItems(), extra = {}) {
  return buildOrderDraft(text, {
    current: { chiefSiteId: "knee", chiefSide: "left", sequential: false, items },
    ...options,
    ...extra,
  })
}

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-review2-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = new ClinicStore(path.join(dir, "clinic.json"))
  store.load()
  store.setup({ deviceId: "doc", staffName: "主治" })
  store.claim({ deviceId: "aide", staffName: "小李" })
  const view = store.createPatient({ deviceId: "doc", name: "测试患者", conditionName: "左膝" })
  const entryId = view.entry.id
  store.quickAdd({ deviceId: "doc", entryId, chief: { targetId: "knee", side: "left" }, items: [
    { targetId: "quad", side: "left", technique: "massage", direction: "along", dose: { minutes: 8 } },
    { targetId: "hamstring", side: "left", technique: "release", direction: "along", dose: { minutes: 5 } },
  ] })
  return { store, entryId, patientId: view.entry.patientId }
}

// ---- 口令正向限定 ----

test("纯改派只认「目标短语 + 派给某人」；夹带手法/时长/未知词不被吞掉", () => {
  const pure = draftOf("股四头肌交给小李")
  assert.deepEqual(pure.issues, [])
  assert.equal(pure.items.length, 2)
  assert.equal(pure.items[0].assigneeId, "li")
  assert.ok(pure.changes.some((line) => line.includes("改派")))

  // 多目标改派是合法的，不该报「同名项目不止一项」。
  const multi = draftOf("股四头肌和腘绳肌交给小李")
  assert.deepEqual(multi.issues, [])
  assert.equal(multi.items.length, 2)
  assert.ok(multi.items.every((item) => item.assigneeId === "li"))
  assert.ok(multi.changes.some((line) => line.includes("改派 2 项")))

  // 夹带手法：不能被当成纯改派吞掉；结果要么正常加项，要么明确阻断。
  for (const text of ["股四头肌推拿交给小李", "股四头肌半个钟头交给小李"]) {
    const draft = draftOf(text)
    const silentlyReassigned = draft.issues.length === 0
      && draft.items.length === 2
      && draft.items[0].assigneeId === "li"
      && !draft.changes.some((line) => line.includes("新增"))
    assert.equal(silentlyReassigned, false, text)
  }
  // 未知词必须阻断。
  assert.ok(draftOf("股四头肌随便交给小李").issues.length)
  // 同一句点名两个执行者：不猜谁做哪项，明确阻断（“和小王”这种也会落进没认出来）。
  assert.ok(draftOf("股四头肌交给小李交给小王").issues.some((line) => line.includes("多个执行者")))
  assert.ok(draftOf("股四头肌交给小李和小王").issues.length)
})

test("同名歧义只在同目标多项且没说左右时阻断", () => {
  const bothSides = [
    { id: "0", targetId: "quad", side: "left", technique: "massage", direction: "along", dose: { minutes: 8 } },
    { id: "1", targetId: "quad", side: "right", technique: "massage", direction: "along", dose: { minutes: 8 } },
  ]
  const ambiguous = draftOf("股四头肌交给小李", bothSides)
  assert.ok(ambiguous.issues.some((line) => line.includes("同名项目不止一项")))
  const explicit = draftOf("左股四头肌交给小李", bothSides)
  assert.deepEqual(explicit.issues, [])
  assert.equal(explicit.items[0].assigneeId, "li")
  assert.equal(explicit.items[1].assigneeId, undefined)
})

// ---- 撤销闭环 ----

test("撤销恢复整单字段，并清掉幂等令牌；保存失败时令牌不消费", (t) => {
  const { store, entryId } = fixture(t)
  store.configureWorkflow({ deviceId: "doc", entryId, sequential: false, bedLabel: "3号床" })
  store.leave({ deviceId: "doc", entryId, updateCondition: false })
  store.setTodayMark({ deviceId: "doc", entryId, targetId: "quad", side: "left", pain: 5, limits: ["僵"], note: "测试" })
  const before = structuredClone(store.entryById(entryId))
  const preview = store.previewOrder({ deviceId: "doc", patientId: before.patientId, text: "第二项改成7分钟" })
  const dispatched = store.dispatchOrder({ deviceId: "doc", patientId: before.patientId, text: "第二项改成7分钟", token: preview.token })
  assert.equal(store.entryById(entryId).lastCommandToken, preview.token)

  // 保存失败：业务回滚（生产路径由 store.run 提供事务），撤销令牌仍可用，重试能成功。
  const save = store.save
  store.save = () => { throw new Error("模拟磁盘满") }
  assert.throws(
    () => store.run(() => store.undoLastAction({ deviceId: "doc", token: dispatched.undoToken }), { mutating: true }),
    /磁盘满/,
  )
  store.save = save
  assert.equal(store.entryById(entryId).items[1].dose.minutes, 7)
  store.undoLastAction({ deviceId: "doc", token: dispatched.undoToken })

  const restored = store.entryById(entryId)
  assert.equal(restored.items[1].dose.minutes, 5)
  assert.equal(restored.supervisorId, before.supervisorId)
  assert.equal(restored.divergedAcked, before.divergedAcked)
  assert.equal(restored.bedLabel, "3号床")
  assert.deepEqual(restored.todayMarks, before.todayMarks)
  assert.equal(restored.lastCommandToken, undefined)
})

test("接收人已开始设备时拒绝撤销移交", (t) => {
  const { store, entryId } = fixture(t)
  const me = store.device("doc")
  const aide = store.device("aide")
  const added = store.addItem({ deviceId: "doc", entryId, targetId: "quad", side: "left", equipmentTypeId: "ultrasound" })
  const itemId = added.entry.items.at(-1).id
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { assigneeId: aide } })
  const moved = store.reassignOpen({ deviceId: "doc", fromStaffId: aide, toStaffId: me })
  assert.ok(moved.undoToken)
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { started: true } })
  assert.throws(() => store.undoLastAction({ deviceId: "doc", token: moved.undoToken }), /先结束使用/)
})

test("移交撤销保存失败后重试仍恢复派工并推进条目版本", (t) => {
  const { store, entryId } = fixture(t)
  const me = store.device("doc")
  const aide = store.device("aide")
  const itemId = store.entryById(entryId).items[0].id
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { assigneeId: aide } })
  const moved = store.reassignOpen({ deviceId: "doc", fromStaffId: aide, toStaffId: me })
  const movedVersion = store.entryById(entryId).version

  const save = store.save
  store.save = () => { throw new Error("模拟磁盘满") }
  assert.throws(
    () => store.run(() => store.undoLastAction({ deviceId: "doc", token: moved.undoToken }), { mutating: true }),
    /磁盘满/,
  )
  store.save = save
  assert.equal(store.entryById(entryId).items[0].assigneeId, me)
  assert.equal(store.entryById(entryId).version, movedVersion)

  store.undoLastAction({ deviceId: "doc", token: moved.undoToken })
  assert.equal(store.entryById(entryId).items[0].assigneeId, aide)
  assert.equal(store.entryById(entryId).version, movedVersion + 1)
})

test("删除快照保留设备类型、机台、动作模板和参数", () => {
  const snapshot = itemSnapshot({
    id: "x",
    targetId: "quad",
    side: "left",
    technique: "equipment",
    direction: "along",
    dose: { sets: 3, reps: 10 },
    equipmentTypeId: "ultrasound",
    equipmentUnitId: "ultrasound-1",
    exerciseTemplateId: null,
    parameters: { intensity: 1.5, mode: "pulsed" },
    linkedTargets: [{ targetId: "hamstring", side: "left" }],
    assigneeId: "li",
    done: false,
  })
  assert.equal(snapshot.equipmentTypeId, "ultrasound")
  assert.equal(snapshot.equipmentUnitId, "ultrasound-1")
  assert.deepEqual(snapshot.parameters, { intensity: 1.5, mode: "pulsed" })
  assert.deepEqual(snapshot.linkedTargets, [{ targetId: "hamstring", side: "left" }])
})

test("删除后撤销完整恢复操作说明与暂停反馈，不能把待处理项变回可执行", (t) => {
  const { store, entryId } = fixture(t)
  const itemId = store.entryById(entryId).items[0].id
  const instructions = {
    position: "仰卧",
    instructions: "核对侧别后按主治安排操作",
    caution: "不确定时联系主治",
    demoUrl: "https://example.com/demo",
  }
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: instructions })
  const paused = store.patchItem({ deviceId: "aide", entryId, itemId, patch: { problem: "请确认体位" } })
  const snapshot = itemSnapshot(paused.entry.items[0])
  const removed = store.removeItem({ deviceId: "doc", entryId, itemId, expectedVersion: paused.entry.version })
  const restored = store.restoreItem({
    deviceId: "doc", entryId, index: 0, item: snapshot,
    afterIds: removed.entry.items.map((row) => row.id),
  }).entry.items[0]
  for (const [key, value] of Object.entries(instructions)) assert.equal(restored[key], value)
  assert.equal(restored.problem, "请确认体位")
  assert.equal(restored.problemBy, store.device("aide"))
  assert.equal(restored.canExecute, false)
  assert.match(restored.reason, /需主治处理/)
  // 重启后仍保留说明和暂停状态。
  store.load()
  const loaded = store.entryView("doc", entryId).entry.items[0]
  assert.equal(loaded.caution, instructions.caution)
  assert.equal(loaded.problem, restored.problem)
  assert.equal(loaded.canExecute, false)
})

// ---- 今日标记关联规则 ----

test("只在关联目标上的标记，执行卡也能看到；疼痛数字不串到关联肌肉", () => {
  const items = [{
    targetId: "quad",
    side: "left",
    linkedTargets: [{ targetId: "hamstring", side: "left" }],
  }]
  const marks = [{ targetId: "hamstring", side: "left", pain: 6, limits: ["僵"], note: "膝后紧" }]
  const found = findItemTodayMark(marks, items[0])
  assert.equal(found.targetId, "hamstring")
  // 关联目标有标记时，序号 1 的疼痛仍归 hamstring，不冒充 quad。
  assert.deepEqual(painOrderKeys(items, marks), {})
  const primaryMarks = [{ targetId: "quad", side: "left", pain: 5, limits: [], note: "" }]
  assert.deepEqual(painOrderKeys(items, primaryMarks), { 1: "quad:left" })
})

test("改项目侧别时把今天标记迁到新侧；新侧已有标记则保留新侧", (t) => {
  const { store, entryId } = fixture(t)
  const itemId = store.entryById(entryId).items[0].id
  store.setTodayMark({ deviceId: "doc", entryId, targetId: "quad", side: "left", pain: 5, limits: ["僵"], note: "左" })
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { side: "right" } })
  const marks = store.entryById(entryId).todayMarks
  assert.equal(marks.length, 1)
  assert.equal(marks[0].side, "right")
  assert.equal(marks[0].pain, 5)
  // 新侧已有自己的标记：迁移不覆盖新侧。
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { side: "left" } })
  store.setTodayMark({ deviceId: "doc", entryId, targetId: "quad", side: "right", pain: 8, limits: [], note: "右" })
  store.setTodayMark({ deviceId: "doc", entryId, targetId: "quad", side: "left", pain: 5, limits: [], note: "左" })
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { side: "right" } })
  const after = store.entryById(entryId).todayMarks.filter((mark) => mark.targetId === "quad")
  assert.equal(after.length, 1)
  assert.equal(after[0].side, "right")
  assert.equal(after[0].pain, 8)
})

test("两台手机先后编辑同一条今日标记：旧编辑器保存被 409 拦住", (t) => {
  const { store, entryId } = fixture(t)
  store.setTodayMark({ deviceId: "doc", entryId, targetId: "quad", side: "left", pain: 5, limits: [], note: "" })
  const baseline = { targetId: "quad", side: "left", pain: 5, limits: [], note: "" }
  // 另一台先改成 7。
  store.setTodayMark({ deviceId: "aide", entryId, targetId: "quad", side: "left", pain: 7, limits: [], note: "", expectedMark: baseline })
  assert.throws(
    () => store.setTodayMark({ deviceId: "doc", entryId, targetId: "quad", side: "left", pain: 6, limits: [], note: "", expectedMark: baseline }),
    /已被别人更新/,
  )
  assert.equal(store.entryById(entryId).todayMarks[0].pain, 7)
})

// ---- 模板与主诉 ----

test("只加入今天的模板不覆盖当前主诉", (t) => {
  const { store, entryId } = fixture(t)
  const saved = store.saveTemplateFromEntry({ deviceId: "doc", entryId, conditionId: null, name: "肩套" })
  const templateId = saved.templates.at(-1).id
  // 把模板主诉改成肩，再套到膝盖的单上：今日主诉必须还是膝。
  const template = store.templateById(templateId)
  template.chiefSiteId = "shoulder"
  template.chiefSide = "left"
  template.items = [{ id: "t1", targetId: "supraspinatus", side: "left", technique: "massage", direction: "along", dose: { minutes: 8 } }]
  store.applyTemplateToEntry({ deviceId: "doc", entryId, templateId, mode: "today" })
  assert.equal(store.entryById(entryId).chiefSiteId, "knee")
  assert.equal(store.entryById(entryId).chiefSide, "left")
})

// ---- 响应乱序守卫 ----

test("视图带单调 revision 与实例标识", (t) => {
  const { store } = fixture(t)
  const a = store.view("doc")
  assert.ok(Number.isInteger(a.revision))
  assert.equal(typeof a.instanceId, "string")
  assert.ok(a.instanceId.length > 0)
  store.run(() => {
    const view = store.view("doc")
    return view
  }, { mutating: true })
  const b = store.view("doc")
  assert.ok(b.revision > a.revision)
})
