// 第 2 阶段回归测试：安排面板与短时撤销。
// 照上次/吩咐/套模板/移交都登记撤销快照；别人改过、设备使用中、过期都拒绝；
// 新病人只需姓名，定主诉后病症自动命名。
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ClinicStore, todayKey } from "../server/store.js"

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-undo-test-"))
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

function moveToPastDay(store, entryId, day = "2020-01-01") {
  store.state.days[day] = { entries: [structuredClone(store.entryById(entryId))] }
  store.state.days[todayKey()].entries = []
  store.save()
}

test("照上次安排后可短时撤销；别人改过后拒绝自动撤销", (t) => {
  const { store, entryId, patientId } = fixture(t)
  moveToPastDay(store, entryId)
  const result = store.repeatLastDay({ deviceId: "doc", patientId })
  assert.ok(result.undoToken)
  assert.equal(store.todayRecord().entries.length, 1)
  const undone = store.undoLastAction({ deviceId: "doc", token: result.undoToken })
  assert.equal(undone.today.length, 0)
  assert.throws(() => store.undoLastAction({ deviceId: "doc", token: result.undoToken }), /不能撤销/)

  // 撤销后重新照旧，这一版被别人动过 → 版本保护拒绝，绝不猜着回滚。
  const again = store.repeatLastDay({ deviceId: "doc", patientId })
  store.patchItem({ deviceId: "doc", entryId: again.entry.id, itemId: again.entry.items[0].id, patch: { dose: { minutes: 9 } } })
  assert.throws(() => store.undoLastAction({ deviceId: "doc", token: again.undoToken }), /别人刚改过/)
  store.dropEntry({ deviceId: "doc", entryId: again.entry.id })
})

test("吩咐更新现有单可撤销回派发前的内容", (t) => {
  const { store, entryId, patientId } = fixture(t)
  const before = JSON.stringify(store.entryById(entryId).items)
  // 照上次需要“昨天”：先把今天挪到过去再照旧重建，保证有 last。
  moveToPastDay(store, entryId)
  const rebuilt = store.repeatLastDay({ deviceId: "doc", patientId })
  const currentEntryId = rebuilt.entry.id
  const input2 = { deviceId: "doc", patientId, text: "第二项改成7分钟" }
  const preview = store.previewOrder(input2)
  assert.deepEqual(preview.draft.issues, [])
  const dispatched = store.dispatchOrder({ ...input2, token: preview.token })
  assert.equal(dispatched.entry.items[1].dose.minutes, 7)
  assert.notEqual(JSON.stringify(dispatched.entry.items), before)
  const restored = store.undoLastAction({ deviceId: "doc", token: dispatched.undoToken })
  assert.ok(restored.today.find((row) => row.id === currentEntryId))
  assert.equal(store.entryById(currentEntryId).items[1].dose.minutes, 5)
})

test("吩咐新建整单可撤销（drop）；撤销令牌错或过期都拒绝", (t) => {
  const { store, entryId, patientId } = fixture(t)
  moveToPastDay(store, entryId)
  const input = { deviceId: "doc", patientId, text: "照上次" }
  const preview = store.previewOrder(input)
  const dispatched = store.dispatchOrder({ ...input, token: preview.token })
  assert.equal(store.todayRecord().entries.length, 1)
  assert.throws(() => store.undoLastAction({ deviceId: "doc", token: "不对的令牌" }), /不能撤销/)
  store.undoLastAction({ deviceId: "doc", token: dispatched.undoToken })
  assert.equal(store.todayRecord().entries.length, 0)
  // 过期：把登记时间拨回 11 分钟前。
  const again = store.dispatchOrder({ ...input, token: store.previewOrder(input).token })
  const op = store.undoOps.get("doc")
  op.at = Date.now() - 11 * 60_000
  assert.throws(() => store.undoLastAction({ deviceId: "doc", token: again.undoToken }), /时限已过/)
})

test("模板建档可整人撤销；档案被动过则拒绝", (t) => {
  const { store, entryId } = fixture(t)
  const saved = store.saveTemplateFromEntry({ deviceId: "doc", entryId, conditionId: null, name: "膝套" })
  const templateId = saved.templates.at(-1).id
  const created = store.createPatientFromTemplate({ deviceId: "doc", name: "模板阿姨", templateId })
  assert.ok(created.undoToken)
  assert.equal(store.state.patients.filter((person) => person.name === "模板阿姨").length, 1)
  store.undoLastAction({ deviceId: "doc", token: created.undoToken })
  assert.equal(store.state.patients.filter((person) => person.name === "模板阿姨").length, 0)
  assert.ok(!store.todayRecord().entries.some((row) => row.id === created.entry.id))
  // 档案被动过（加了备注）→ 拒绝整人撤销。
  const again = store.createPatientFromTemplate({ deviceId: "doc", name: "模板阿姨", templateId })
  store.setPatientNote({ deviceId: "doc", patientId: again.entry.patientId, note: "动过" })
  assert.throws(() => store.undoLastAction({ deviceId: "doc", token: again.undoToken }), /被用过/)
})

test("套模板可撤销回套用前；套模板建的新病症一起撤掉", (t) => {
  const { store, entryId } = fixture(t)
  const saved = store.saveTemplateFromEntry({ deviceId: "doc", entryId, conditionId: null, name: "膝套" })
  const templateId = saved.templates.at(-1).id
  const patient = store.patient(store.entryById(entryId).patientId)
  const conditionsBefore = patient.conditions.length
  const itemsBefore = store.entryById(entryId).items.length
  const applied = store.applyTemplateToEntry({ deviceId: "doc", entryId, templateId, mode: "condition" })
  assert.ok(applied.undoToken)
  assert.equal(patient.conditions.length, conditionsBefore + 1)
  assert.ok(store.entryById(entryId).items.length > itemsBefore)
  store.undoLastAction({ deviceId: "doc", token: applied.undoToken })
  assert.equal(store.entryById(entryId).items.length, itemsBefore)
  assert.equal(patient.conditions.length, conditionsBefore)
})

test("批量移交可撤销；已被别人改过的项不猜着回滚", (t) => {
  const { store, entryId, aide } = fixture(t)
  const itemId = store.entryById(entryId).items[0].id
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { assigneeId: aide.id } })
  const moved = store.reassignOpen({ deviceId: "doc", fromStaffId: aide.id, toStaffId: store.device("doc") })
  assert.equal(moved.handoff.count, 1)
  assert.ok(moved.undoToken)
  assert.equal(store.entryById(entryId).items[0].assigneeId, store.device("doc"))
  store.undoLastAction({ deviceId: "doc", token: moved.undoToken })
  assert.equal(store.entryById(entryId).items[0].assigneeId, aide.id)
  // 撤销后再移交，被移交的那项随后被完成 → 完成是更新的现场状态，撤销拒绝猜着回滚。
  const again = store.reassignOpen({ deviceId: "doc", fromStaffId: aide.id, toStaffId: store.device("doc") })
  const target = store.entryById(entryId).items[0]
  store.patchItem({ deviceId: "doc", entryId, itemId: target.id, patch: { done: true } })
  assert.throws(() => store.undoLastAction({ deviceId: "doc", token: again.undoToken }), /都已被别人改过/)
})

test("新病人只需姓名；定主诉后病症自动命名", (t) => {
  const { store } = fixture(t)
  const created = store.createPatient({ deviceId: "doc", name: "新病人甲" })
  const entry = created.entry
  const patient = store.patient(entry.patientId)
  assert.equal(patient.conditions[0].name, "新病症")
  store.setChief({ deviceId: "doc", entryId: entry.id, targetId: "knee", side: "left" })
  assert.equal(patient.conditions[0].name, "左膝盖")
  // 显式起过名的病症不会被自动改名。
  const named = store.createPatient({ deviceId: "doc", name: "新病人乙", conditionName: "腰痛" })
  store.setChief({ deviceId: "doc", entryId: named.entry.id, targetId: "lumbar" })
  assert.equal(store.patient(named.entry.patientId).conditions[0].name, "腰痛")
})
