// 第 3 阶段回归：无实际变化的写操作不写盘、不推版本、不广播。
// 重复点完成、重复开始、原样重排、都派给同一个人、原样离开，都应该是空操作；
// 真有改动时照常落盘一次。
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ClinicStore } from "../server/store.js"

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-noop-test-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = new ClinicStore(path.join(dir, "clinic.json"))
  store.load()
  store.setup({ deviceId: "doc", staffName: "主治" })
  store.claim({ deviceId: "aide", staffName: "小李" })
  const view = store.createPatient({ deviceId: "doc", name: "空操作患者", conditionName: "左膝" })
  const entryId = view.entry.id
  store.quickAdd({ deviceId: "doc", entryId, chief: { targetId: "knee", side: "left" }, items: [
    { targetId: "quad", side: "left", technique: "massage", direction: "along", dose: { minutes: 8 } },
    { targetId: "hamstring", side: "left", technique: "release", direction: "along", dose: { minutes: 5 } },
  ] })
  // 先把「新鲜病症」归档、本轮离开答掉、执行安排初始化：后续 no-op 判定从稳定状态开始。
  store.configureWorkflow({ deviceId: "doc", entryId, sequential: false, bedLabel: "" })
  store.leave({ deviceId: "doc", entryId, updateCondition: false })
  store.leave({ deviceId: "doc", entryId, updateCondition: false })
  return { store, entryId, patientId: view.entry.patientId }
}

// save() 成功时会在末尾 emitChange 广播；数它就知道有没有惊动别的手机。
function countSaves(store) {
  let saves = 0
  const original = store.save.bind(store)
  store.save = () => {
    saves += 1
    return original()
  }
  return () => saves
}

test("重复完成、重复开始、改回同一个人：不写盘不推版本", (t) => {
  const { store, entryId } = fixture(t)
  const first = store.entryById(entryId).items[0]
  store.patchItem({ deviceId: "doc", entryId, itemId: first.id, patch: { done: true } })
  const versionAfterDone = store.entryById(entryId).version
  const saves = countSaves(store)

  // 再完成一次（双击、自动重试）：版本不变、不落盘。
  store.patchItem({ deviceId: "doc", entryId, itemId: first.id, patch: { done: true } })
  assert.equal(store.entryById(entryId).version, versionAfterDone)
  assert.equal(saves(), 0)

  // 改回同一个人也是空操作。
  const second = store.entryById(entryId).items[1]
  store.patchItem({ deviceId: "doc", entryId, itemId: second.id, patch: { assigneeId: second.assigneeId || null } })
  assert.equal(store.entryById(entryId).version, versionAfterDone)
  assert.equal(saves(), 0)

  // 真有改动照常写一次。
  store.patchItem({ deviceId: "doc", entryId, itemId: second.id, patch: { dose: { minutes: 6 } } })
  assert.equal(store.entryById(entryId).version, versionAfterDone + 1)
  assert.equal(saves(), 1)
})

test("设备项重复开始不落盘；结束再开始才是真改动", (t) => {
  const { store, entryId } = fixture(t)
  const added = store.addItem({ deviceId: "doc", entryId, targetId: "quad", side: "left", equipmentTypeId: "ultrasound" })
  const itemId = added.entry.items.at(-1).id
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { started: true } })
  const version = store.entryById(entryId).version
  const saves = countSaves(store)
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { started: true } })
  assert.equal(store.entryById(entryId).version, version)
  assert.equal(saves(), 0)
  // 完成前必须先真正开始过：完成后自动释放。
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { done: true } })
  assert.equal(store.entryById(entryId).version, version + 1)
})

test("原样重排、全部派给同一个人：不写盘不推版本", (t) => {
  const { store, entryId } = fixture(t)
  const ids = store.entryById(entryId).items.map((item) => item.id)
  const version = store.entryById(entryId).version
  const saves = countSaves(store)
  store.reorder({ deviceId: "doc", entryId, orderedIds: ids })
  assert.equal(store.entryById(entryId).version, version)
  assert.equal(saves(), 0)

  const me = store.device("doc")
  store.assignAll({ deviceId: "doc", entryId, assigneeId: me })
  const versionAfterAssign = store.entryById(entryId).version
  assert.equal(saves(), 1)
  store.assignAll({ deviceId: "doc", entryId, assigneeId: me })
  assert.equal(store.entryById(entryId).version, versionAfterAssign)
  assert.equal(saves(), 1)
})

test("同位置、同焦点、同备注、同名、同执行安排：都不写盘", (t) => {
  const { store, entryId, patientId } = fixture(t)
  const entry = store.entryById(entryId)
  const conditionId = entry.focusConditionId
  const version = entry.version
  const saves = countSaves(store)

  store.setChief({ deviceId: "doc", entryId, targetId: "knee", side: "left" })
  store.setFocus({ deviceId: "doc", entryId, conditionId })
  store.setPatientNote({ deviceId: "doc", patientId, note: "" })
  store.renamePatient({ deviceId: "doc", patientId, name: "空操作患者" })
  store.configureWorkflow({ deviceId: "doc", entryId, sequential: false, bedLabel: "" })
  assert.equal(store.entryById(entryId).version, version)
  assert.equal(saves(), 0)

  // 更换位置仍是真改动。
  store.setChief({ deviceId: "doc", entryId, targetId: "knee", side: "right" })
  assert.equal(saves(), 1)
  assert.equal(store.entryById(entryId).chiefSide, "right")
})

test("离开病人页没有可写回的内容时不落盘；新鲜病症第一次离开照常归档", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-noop-leave-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = new ClinicStore(path.join(dir, "clinic.json"))
  store.load()
  store.setup({ deviceId: "doc", staffName: "主治" })
  const view = store.createPatient({ deviceId: "doc", name: "离开测试", conditionName: "左膝" })
  const entryId = view.entry.id
  store.quickAdd({ deviceId: "doc", entryId, chief: { targetId: "knee", side: "left" }, items: [
    { targetId: "quad", side: "left", technique: "massage", direction: "along", dose: { minutes: 8 } },
  ] })
  const saves = countSaves(store)
  // 第一次离开：新鲜病症要归档（fresh→false，答过本轮），这是真改动。
  store.leave({ deviceId: "doc", entryId, updateCondition: false })
  assert.equal(saves(), 1)
  // 第二次离开：没有新改动、本轮也答过了，不该再写盘。
  store.leave({ deviceId: "doc", entryId, updateCondition: false })
  assert.equal(saves(), 1)
})

test("没有可移交项时不写盘，也不发放必然失败的撤销令牌", (t) => {
  const { store, entryId } = fixture(t)
  const version = store.entryById(entryId).version
  const saves = countSaves(store)
  const result = store.reassignOpen({ deviceId: "doc", fromStaffId: store.device("aide"), toStaffId: store.device("doc") })
  assert.equal(result.handoff.count, 0)
  assert.equal(result.undoToken, null)
  assert.equal(store.entryById(entryId).version, version)
  assert.equal(saves(), 0)
})

test("删除不存在的项、重复删除：按达成处理，不写盘", (t) => {
  const { store, entryId } = fixture(t)
  const itemId = store.entryById(entryId).items[1].id
  store.removeItem({ deviceId: "doc", entryId, itemId })
  const version = store.entryById(entryId).version
  const saves = countSaves(store)
  store.removeItem({ deviceId: "doc", entryId, itemId })
  assert.equal(store.entryById(entryId).version, version)
  assert.equal(saves(), 0)
})
