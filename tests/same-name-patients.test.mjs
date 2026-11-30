// 同名患者识别：「姓名 + 编号」是档案身份。两位同名患者各自建档、派工、完成，
// 今日单、任务卡、按人/按设备、病人页、审计和设备冲突提示都能区分；旧档案不带编号照常可用。
import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { ClinicStore, todayKey } from "../server/store.js"
import { DurableClinicStore } from "../cloudflare/storage.js"
import { matchRoute } from "../cloudflare/routes.js"
import { PATIENT_CODE_MAX, patientIdentityClash, patientIdentityMessage, patientTagMap, patientTitle } from "../shared/patients.js"

function openStore(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-same-name-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const store = new ClinicStore(path.join(dir, "clinic.json"))
  store.load()
  store.setup({ deviceId: "doc", staffName: "主治" })
  store.claim({ deviceId: "aide", staffName: "小李" })
  return store
}

// 同名双 patientId 的标准场景：张伟 0012 与张伟 0037，各有一项股四头肌按摩，都派给小李。
function twoZhangWei(t) {
  const store = openStore(t)
  const first = store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "左膝", code: "0012" })
  const second = store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "右膝", code: "0037" })
  const aide = store.device("aide")
  const items = [first, second].map((view) => {
    const entryId = view.entry.id
    store.setChief({ deviceId: "doc", entryId, targetId: "knee", side: "left" })
    return store.addItem({ deviceId: "doc", entryId, targetId: "quad", side: "left", assigneeId: aide }).entry.items[0]
  })
  return { store, first, second, aide, items }
}

function auditLines(store) {
  return fs.readFileSync(store.auditFile, "utf8").trim().split("\n").map((line) => JSON.parse(line))
}

// 和 cloudflare.test.mjs 同一份内存 SQLite 夹具：exec 必须立即执行语句，
// 存储层对写语句的返回值不感兴趣，惰性求值会让写入悄悄丢失。
function cloudStorage(t) {
  const db = new DatabaseSync(":memory:")
  t.after(() => db.close())
  return {
    sql: { exec(query, ...bindings) {
      if (query.includes("CREATE TABLE")) { db.exec(query); return { toArray: () => [] } }
      const rows = db.prepare(query).all(...bindings).map((row) => ({ ...row }))
      return { toArray: () => rows }
    } },
    transactionSync(callback) {
      db.exec("BEGIN")
      try { const value = callback(); db.exec("COMMIT"); return value } catch (error) { db.exec("ROLLBACK"); throw error }
    },
  }
}

// ---- 规则本体（前后端共用） ----

test("身份规则：已有同名档案时，新来的必须带编号且不能和同名任何一位重复", () => {
  const patients = [
    { id: "p1", name: "张伟", code: "0012" },
    { id: "p2", name: "张伟", code: "0037" },
    { id: "p3", name: "李叔" },
  ]
  // 和同名的某一位编号相同：不行。
  assert.equal(patientIdentityClash(patients, { name: "张伟", code: "0012" }).id, "p1")
  assert.equal(patientIdentityClash(patients, { name: "张伟", code: "0037" }).id, "p2")
  // 同名的另一位：编号不同就是另一个人。
  assert.equal(patientIdentityClash(patients, { name: "张伟", code: "0051" }), null)
  // 已有同名档案（哪怕都带了编号）：不填编号也不行。
  const clash = patientIdentityClash(patients, { name: "张伟" })
  assert.equal(clash.id, "p1")
  assert.match(patientIdentityMessage(clash, "张伟", ""), /已有叫张伟的病人.*请填写编号区分/)
  assert.match(patientIdentityMessage(patients[0], "张伟", "0012"), /已有编号 0012 的张伟，请核对是不是同一位/)
  // 没编号的「李叔」不能再建第二位；别的名字可以不带编号。
  assert.ok(patientIdentityClash(patients, { name: "李叔" }))
  assert.equal(patientIdentityClash(patients, { name: "王阿姨" }), null)
  // 编号归一化后再比：首尾空白不算差异；非字符串按没编号，同样被当成没填。
  assert.ok(patientIdentityClash(patients, { name: " 张伟 ", code: " 0012 " }))
  assert.ok(patientIdentityClash(patients, { name: "张伟", code: 12 }))
  // 改名时排除自己：改成原样不算撞车；但把自己改成没编号时，同名的另一位还在，仍然不行。
  assert.equal(patientIdentityClash(patients, { name: "张伟", code: "0012", exceptId: "p1" }), null)
  assert.equal(patientIdentityClash(patients, { name: "张伟", exceptId: "p1" }).id, "p2")
})

test("展示标识：名字不重名时只有编号才显示；重名时每一位都带标识且互不相同", () => {
  const id = (head) => `${head}0000-4000-8000-000000000000`
  const tags = patientTagMap([
    { id: id("aaaa"), name: "张伟" },
    { id: id("bbbb"), name: "张伟" },
    { id: id("cccc"), name: "张伟", code: "0037" },
    { id: id("dddd"), name: "李叔" },
    { id: id("eeee"), name: "王阿姨", code: "0008" },
  ])
  assert.equal(tags.get(id("aaaa")), "档案aaaa")
  assert.equal(tags.get(id("bbbb")), "档案bbbb")
  assert.equal(tags.get(id("cccc")), "0037")
  assert.equal(tags.has(id("dddd")), false)
  assert.equal(tags.get(id("eeee")), "0008")
  // 导入留下的「同名同编号」旧档案：编号后面缀档案尾号，两条仍然分得开。
  const duplicated = patientTagMap([
    { id: id("ffff"), name: "张伟", code: "0012" },
    { id: id("aaaa"), name: "张伟", code: "0012" },
  ])
  assert.equal(duplicated.get(id("ffff")), "0012·ffff")
  assert.equal(duplicated.get(id("aaaa")), "0012·aaaa")
  // 一位有编号、一位没编号：有编号的用编号，没编号的也带档案尾号，看的人才知道有同名患者。
  const mixed = patientTagMap([
    { id: id("aaaa"), name: "张伟" },
    { id: id("bbbb"), name: "张伟", code: "0037" },
  ])
  assert.equal(mixed.get(id("aaaa")), "档案aaaa")
  assert.equal(mixed.get(id("bbbb")), "0037")
  // 档案尾号撞上了就加长（4 位 → 6 位 → …），不会出现两条一样的标识。
  const collided = patientTagMap([
    { id: id("aaaa"), name: "张伟" },
    { id: "aaaa1111-0000-4000-8000-000000000009", name: "张伟" },
  ])
  assert.equal(collided.get(id("aaaa")), "档案aaaa")
  assert.equal(collided.get("aaaa1111-0000-4000-8000-000000000009"), "档案aaaa11")
  assert.equal(patientTitle("张伟", "0012"), "张伟（0012）")
  assert.equal(patientTitle("张伟", ""), "张伟")
})

// ---- 建档 ----

test("两位同名患者分别建档：不同 patientId，档案只在有编号时带 code 字段", (t) => {
  const store = openStore(t)
  const first = store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "左膝", code: "0012" })
  const second = store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "右膝", code: "0037" })
  assert.notEqual(first.entry.patientId, second.entry.patientId)
  assert.equal(store.state.patients.length, 2)
  assert.equal(store.patient(first.entry.patientId).code, "0012")
  assert.equal(store.patient(second.entry.patientId).code, "0037")
  assert.equal(first.entry.patientCode, "0012")
  assert.equal(first.entry.patientTag, "0012")
  // 编号归一化：去空白、超长截断。
  const padded = store.createPatient({ deviceId: "doc", name: "王阿姨", code: `  ${"9".repeat(40)}  ` })
  assert.equal(store.patient(padded.entry.patientId).code, "9".repeat(PATIENT_CODE_MAX))
  // 没填编号的档案不带字段：旧档案导出前后一个样。
  const plain = store.createPatient({ deviceId: "doc", name: "李叔", code: "   " })
  assert.equal(Object.hasOwn(store.patient(plain.entry.patientId), "code"), false)
  assert.equal(plain.entry.patientTag, "")
})

test("已有同名档案时不填编号、或编号和同名的重复，都拒绝并说明怎么处理", (t) => {
  const store = openStore(t)
  store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "左膝", code: "0012" })
  assert.throws(() => store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "右膝" }), /请填写编号区分/)
  assert.throws(
    () => store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "右膝", code: "0012" }),
    /已有编号 0012 的张伟，请核对是不是同一位/,
  )
  // 已经有一位没编号的张伟：第二位必须带编号。
  store.createPatient({ deviceId: "doc", name: "李叔" })
  assert.throws(() => store.createPatient({ deviceId: "aide", name: "李叔" }), /请填写编号区分/)
  assert.equal(store.state.patients.filter((person) => person.name === "张伟").length, 1)
  assert.equal(store.state.patients.filter((person) => person.name === "李叔").length, 1)
  // 归档的档案同样占着身份：历史和今日单上的名字要对得上人。
  const li = store.state.patients.find((person) => person.name === "李叔")
  store.setPatientArchived({ deviceId: "doc", patientId: li.id, archived: true })
  assert.throws(() => store.createPatient({ deviceId: "aide", name: "李叔" }), /请填写编号区分/)
  // 事务里失败不留半个人、不占「今天」。
  const count = store.state.patients.length
  const entries = store.todayRecord().entries.length
  assert.throws(
    () => store.run(() => {
      store.createPatient({ deviceId: "doc", name: "赵叔", code: "0001" })
      return store.createPatient({ deviceId: "doc", name: "张伟" })
    }, { mutating: true }),
    /请填写编号区分/,
  )
  assert.equal(store.state.patients.length, count)
  assert.equal(store.todayRecord().entries.length, entries)
})

test("重复提交仍幂等：同姓名同编号的第二次返回同一条；带编号的另一位才算新意图", (t) => {
  const store = openStore(t)
  const first = store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "左膝", code: "0012" })
  const again = store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "左膝", code: "0012" })
  assert.equal(again.entry.id, first.entry.id)
  assert.equal(store.state.patients.length, 1)
  const second = store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "左膝", code: "0037" })
  const secondAgain = store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "左膝", code: "0037" })
  assert.notEqual(second.entry.id, first.entry.id)
  assert.equal(secondAgain.entry.id, second.entry.id)
  assert.equal(store.state.patients.length, 2)
  // 被拒绝的请求不进幂等缓存：同样的内容再发还是拒绝，换成新编号才新建。
  const rejected = { deviceId: "doc", name: "张伟", conditionName: "腰", code: "0012" }
  assert.throws(() => store.createPatient(rejected), /请核对是不是同一位/)
  assert.throws(() => store.createPatient(rejected), /请核对是不是同一位/)
  store.createPatient({ ...rejected, code: "0051" })
  assert.equal(store.state.patients.length, 3)
})

test("模板建档走同一套规则，也幂等", (t) => {
  const store = openStore(t)
  const source = store.createPatient({ deviceId: "doc", name: "模板阿姨", conditionName: "左膝" })
  store.setChief({ deviceId: "doc", entryId: source.entry.id, targetId: "knee", side: "left" })
  store.addItem({ deviceId: "doc", entryId: source.entry.id, targetId: "quad", side: "left" })
  const saved = store.saveTemplateFromEntry({ deviceId: "doc", entryId: source.entry.id, conditionId: null, name: "膝套" })
  const templateId = saved.templates.at(-1).id
  const first = store.createPatientFromTemplate({ deviceId: "doc", name: "张伟", templateId, code: "0012" })
  assert.equal(store.patient(first.entry.patientId).code, "0012")
  // 完全相同的重试返回同一条（这是幂等，不是撞车）。
  assert.equal(store.createPatientFromTemplate({ deviceId: "doc", name: "张伟", templateId, code: "0012" }).entry.id, first.entry.id)
  assert.throws(() => store.createPatientFromTemplate({ deviceId: "doc", name: "张伟", templateId }), /请填写编号区分/)
  // 换了侧别就是新请求：编号和同名的重复，拒绝。
  assert.throws(
    () => store.createPatientFromTemplate({ deviceId: "doc", name: "张伟", templateId, code: "0012", side: "right" }),
    /请核对是不是同一位/,
  )
  const second = store.createPatientFromTemplate({ deviceId: "doc", name: "张伟", templateId, code: "0037" })
  assert.notEqual(second.entry.patientId, first.entry.patientId)
  assert.equal(store.state.patients.filter((person) => person.name === "张伟").length, 2)
  // 撤销条文案点名到具体的人；撤销只收走这一位。
  assert.ok(store.undoOps.get("doc").label.includes("张伟（0037）"))
  store.undoLastAction({ deviceId: "doc", token: second.undoToken })
  assert.equal(store.state.patients.filter((person) => person.name === "张伟").length, 1)
  assert.equal(store.state.patients.find((person) => person.name === "张伟").code, "0012")
})

// ---- 派工、完成与各视图 ----

test("两位同名患者分别派工、完成：各页面的任务都带可区分的标识，完成状态互不影响", (t) => {
  const { store, first, second, items } = twoZhangWei(t)
  const today = store.view("doc").today
  assert.deepEqual(today.map((row) => row.patientTag).sort(), ["0012", "0037"])
  assert.equal(today.find((row) => row.patientId === first.entry.patientId).patientCode, "0012")

  // 执行卡（小李的「我的任务」）：两张卡的病人名字相同，标识不同。
  const tasks = store.view("aide").myTasks
  assert.equal(tasks.length, 2)
  assert.ok(tasks.every((task) => task.patientName === "张伟"))
  assert.deepEqual(tasks.map((task) => patientTitle(task.patientName, task.patientTag)).sort(), ["张伟（0012）", "张伟（0037）"])

  // 按人分组里的患者行也带标识。
  const staffRows = store.view("doc").todayByStaff.flatMap((group) => group.patients)
  assert.deepEqual(staffRows.map((row) => row.patientTag).sort(), ["0012", "0037"])

  // 完成 0012 那一位：0037 的项原样未完成，计数各算各的。
  const done = store.patchItem({ deviceId: "aide", entryId: first.entry.id, itemId: items[0].id, patch: { done: true } })
  assert.equal(done.entry.items[0].done, true)
  assert.equal(done.entry.patientTag, "0012")
  assert.equal(done.entry.patientCode, "0012")
  assert.equal(store.entryView("aide", second.entry.id).entry.items[0].done, false)
  const after = store.view("aide")
  assert.deepEqual(after.myTasks.map((task) => [task.patientTag, task.done]).sort(), [["0012", true], ["0037", false]])
  assert.deepEqual(after.today.map((row) => [row.patientTag, row.doneCount]).sort(), [["0012", 1], ["0037", 0]])
  // 各自的来诊次数、历史互不串。
  assert.ok(after.today.every((row) => row.visitCount === 1))
  assert.equal(store.visitHistory(first.entry.patientId).length, 1)
  assert.equal(store.visitHistory(second.entry.patientId).length, 1)
})

test("设备冲突提示点名到同名里的哪一位；按设备视图带标识", (t) => {
  const store = openStore(t)
  const first = store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "左膝", code: "0012" })
  const second = store.createPatient({ deviceId: "doc", name: "张伟", conditionName: "左膝", code: "0037" })
  const add = (view, unitId) => {
    store.setChief({ deviceId: "doc", entryId: view.entry.id, targetId: "knee", side: "left" })
    return store.addItem({
      deviceId: "doc", entryId: view.entry.id, targetId: "quad", side: "left", equipmentTypeId: "ultrasound", equipmentUnitId: unitId,
    }).entry.items[0]
  }
  const firstItem = add(first, "ultrasound-1")
  const secondItem = add(second, "ultrasound-1")
  const thirdItem = add(second, "ultrasound-2")
  store.patchItem({ deviceId: "doc", entryId: first.entry.id, itemId: firstItem.id, patch: { started: true } })

  const waiting = store.entryView("doc", second.entry.id).entry.items.find((row) => row.id === secondItem.id)
  assert.equal(waiting.canExecute, false)
  assert.match(waiting.reason, /等设备：.*正在被张伟（0012）使用/)
  // 直接开始同一台也会被拒，提示同样带编号。
  assert.throws(
    () => store.patchItem({ deviceId: "doc", entryId: second.entry.id, itemId: secondItem.id, patch: { started: true } }),
    /张伟（0012）使用/,
  )
  // 换到占用中的机台并同时开始：走机台冲突这条提示。
  assert.throws(
    () => store.patchItem({
      deviceId: "doc", entryId: second.entry.id, itemId: thirdItem.id, patch: { equipmentUnitId: "ultrasound-1", started: true },
    }),
    (error) => error.status === 409 && /正在被张伟（0012）使用/.test(error.message),
  )
  const equipmentTasks = store.view("doc").todayByEquipment.flatMap((group) => group.items)
  assert.deepEqual(equipmentTasks.map((task) => task.patientTag).sort(), ["0012", "0037", "0037"])
})

test("审计记录能对应到同名里的具体患者", (t) => {
  const { store, first, second } = twoZhangWei(t)
  store.dropEntry({ deviceId: "doc", entryId: second.entry.id })
  const lines = auditLines(store)
  assert.ok(lines.some((line) => line.action === "新建病人" && line.病人 === "张伟（0012）" && line.编号 === "0012"))
  assert.ok(lines.some((line) => line.action === "点选一项" && line.位置 === "左股四头肌"))
  assert.ok(lines.some((line) => line.action === "从今天拿掉" && line.病人 === "张伟（0037）"))
  // 患者列表同时给出编号原值和展示标识，新建同名患者时能提示已占用的编号。
  const rows = store.patientList()
  assert.ok(rows.every((row) => typeof row.code === "string" && typeof row.tag === "string"))
  assert.equal(rows.find((row) => row.id === first.entry.patientId).code, "0012")
})

// ---- 改名 / 改编号 ----

test("改名不再一律拒绝重名：编号能区分就允许；撞车才拒绝；只传姓名时保留原编号", (t) => {
  const store = openStore(t)
  store.createPatient({ deviceId: "doc", name: "张伟", code: "0012" })
  const li = store.createPatient({ deviceId: "doc", name: "李叔", code: "0003" })
  // 李叔改成张伟：编号不同，就是另一位张伟；编号不动。
  const renamed = store.renamePatient({ deviceId: "doc", patientId: li.entry.patientId, name: "张伟" })
  assert.equal(store.patient(li.entry.patientId).name, "张伟")
  assert.equal(store.patient(li.entry.patientId).code, "0003")
  assert.deepEqual(renamed.today.map((row) => row.patientTag).sort(), ["0003", "0012"])
  // 改成同名的同编号：拒绝，档案不变。
  assert.throws(
    () => store.renamePatient({ deviceId: "doc", patientId: li.entry.patientId, name: "张伟", code: "0012" }),
    /请核对是不是同一位/,
  )
  assert.equal(store.patient(li.entry.patientId).code, "0003")
  // 两位都没编号时仍然不能改成同一个名字，提示去填编号；带上编号就能改。
  const plain = store.createPatient({ deviceId: "doc", name: "王阿姨" })
  store.createPatient({ deviceId: "doc", name: "赵叔" })
  assert.throws(
    () => store.renamePatient({ deviceId: "doc", patientId: plain.entry.patientId, name: "赵叔" }),
    /请填写编号区分/,
  )
  store.renamePatient({ deviceId: "doc", patientId: plain.entry.patientId, name: "赵叔", code: "0007" })
  assert.equal(store.patient(plain.entry.patientId).code, "0007")
  assert.equal(store.state.patients.filter((person) => person.name === "赵叔").length, 2)
  // 审计里原名、新名都带标识。
  const rename = auditLines(store).filter((line) => line.action === "改姓名")
  assert.deepEqual(rename.map((line) => [line.原名, line.新名, line.编号]), [
    ["李叔（0003）", "张伟（0003）", "0003"],
    ["王阿姨", "赵叔（0007）", "0007"],
  ])
})

test("补填、清空编号与空操作：没变化不写盘；同名之间不能清编号，也不能改成撞车", (t) => {
  const store = openStore(t)
  const first = store.createPatient({ deviceId: "doc", name: "张伟" })
  const second = store.createPatient({ deviceId: "doc", name: "李叔" })
  const file = store.file
  let writes = 0
  store.subscribe(() => { writes += 1 })
  // 同名同编号（含都没编号）再提交一次：空操作，不写盘不广播。
  const before = fs.statSync(file).mtimeMs
  store.renamePatient({ deviceId: "doc", patientId: first.entry.patientId, name: "张伟" })
  store.renamePatient({ deviceId: "doc", patientId: first.entry.patientId, name: " 张伟 ", code: "" })
  assert.equal(writes, 0)
  assert.equal(fs.statSync(file).mtimeMs, before)
  // 补编号。
  store.renamePatient({ deviceId: "doc", patientId: first.entry.patientId, name: "张伟", code: "0012" })
  assert.equal(writes, 1)
  assert.equal(store.patient(first.entry.patientId).code, "0012")
  // 李叔改成张伟 0012 不行；改成张伟 0037 可以。
  assert.throws(
    () => store.renamePatient({ deviceId: "doc", patientId: second.entry.patientId, name: "张伟", code: "0012" }),
    /请核对是不是同一位/,
  )
  store.renamePatient({ deviceId: "doc", patientId: second.entry.patientId, name: "张伟", code: "0037" })
  // 同名之间不能把编号清掉（谁清都不行），档案保持原样、不写盘。
  assert.throws(
    () => store.renamePatient({ deviceId: "doc", patientId: second.entry.patientId, name: "张伟", code: null }),
    /请填写编号区分/,
  )
  assert.throws(
    () => store.renamePatient({ deviceId: "doc", patientId: first.entry.patientId, name: "张伟", code: "" }),
    /请填写编号区分/,
  )
  assert.equal(writes, 2)
  assert.equal(store.patient(first.entry.patientId).code, "0012")
  assert.equal(store.patient(second.entry.patientId).code, "0037")
  assert.deepEqual(store.patientList().map((row) => row.tag).sort(), ["0012", "0037"])
  // 不重名的患者可以随时清掉自己的编号。
  store.renamePatient({ deviceId: "doc", patientId: second.entry.patientId, name: "李叔", code: "" })
  assert.equal(Object.hasOwn(store.patient(second.entry.patientId), "code"), false)
  assert.deepEqual(store.patientList().map((row) => row.tag).sort(), ["", "0012"])
})

// ---- 导入、重载与旧档案兼容 ----

test("导入保留编号并归一化；导出再导入是规范形；同名旧档案在视图里仍分得开", (t) => {
  const store = openStore(t)
  const data = {
    staff: [{ id: "s1", name: "主治" }],
    patients: [
      { id: "ffff0000-0000-4000-8000-000000000001", name: "张伟", code: " 0012 ", conditions: [] },
      { id: "aaaa0000-0000-4000-8000-000000000002", name: "张伟", code: 37, conditions: [] },
      { id: "cccc0000-0000-4000-8000-000000000003", name: "张伟", code: "0012", conditions: [] },
      { id: "dddd0000-0000-4000-8000-000000000004", name: "李叔", conditions: [] },
    ],
    templates: [],
    days: {},
  }
  store.importData({ deviceId: "doc", data })
  assert.equal(store.patient("ffff0000-0000-4000-8000-000000000001").code, "0012")
  // 数字编号不是合法形状：按没编号处理，档案不丢。
  assert.equal(Object.hasOwn(store.patient("aaaa0000-0000-4000-8000-000000000002"), "code"), false)
  assert.equal(Object.hasOwn(store.patient("dddd0000-0000-4000-8000-000000000004"), "code"), false)
  // 导入不替人做唯一性判断（宁可保数据），但展示上三条张伟都分得开。
  const listed = store.patientList().map((row) => [row.id, row.code, row.tag])
  assert.deepEqual(listed.sort((left, right) => (left[0] < right[0] ? -1 : 1)), [
    ["aaaa0000-0000-4000-8000-000000000002", "", "档案aaaa"],
    ["cccc0000-0000-4000-8000-000000000003", "0012", "0012·cccc"],
    ["dddd0000-0000-4000-8000-000000000004", "", ""],
    ["ffff0000-0000-4000-8000-000000000001", "0012", "0012·ffff"],
  ])
  // 导入别的治疗室的文件后这台手机要重新认身份（既有规则），认完再导出。
  assert.throws(() => store.exportData("doc"), (error) => error.status === 401)
  store.claim({ deviceId: "doc", staffId: "s1" })
  const exported = store.exportData("doc")
  assert.equal(Object.hasOwn(exported.patients[1], "code"), false)
  assert.equal(exported.patients[0].code, "0012")
})

test("旧数据文件里的一对同名档案（都没编号）：读盘后照常打开，用档案尾号区分，补编号后换成编号", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-same-name-legacy-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, "clinic.json")
  const a = "aaaa0001-0000-4000-8000-000000000001"
  const b = "bbbb0002-0000-4000-8000-000000000002"
  const entry = (id, patientId, conditionId, side) => ({
    id, patientId, conditionIds: [conditionId], focusConditionId: conditionId,
    chiefSiteId: "knee", chiefSide: side, sequential: false, version: 0,
    items: [{ id: `i-${id}`, conditionId, targetId: "quad", side, technique: "massage", direction: "along", dose: { minutes: 8 }, done: false }],
  })
  // 模拟旧版本写出的档案：两位都没编号的同名患者各自上过今天的单；其中一位带着数字形状的「编号」。
  fs.writeFileSync(file, JSON.stringify({
    staff: [{ id: "s1", name: "主治" }],
    devices: { doc: "s1" },
    patients: [
      { id: a, name: "张伟", conditions: [{ id: "c1", name: "左膝", chiefSiteId: "knee", chiefSide: "left", fresh: false, items: [] }] },
      { id: b, name: "张伟", code: 12, conditions: [{ id: "c2", name: "右膝", chiefSiteId: "knee", chiefSide: "right", fresh: false, items: [] }] },
    ],
    templates: [],
    days: { [todayKey()]: { entries: [entry("e1", a, "c1", "left"), entry("e2", b, "c2", "right")] } },
    lastExportAt: null,
    pairings: null,
  }))
  const store = new ClinicStore(file)
  store.load()
  // 读盘只做形状扶正：两条都在，数字编号按没编号处理。
  assert.equal(store.state.patients.length, 2)
  assert.equal(store.state.patients.some((person) => Object.hasOwn(person, "code")), false)
  const view = store.view("doc")
  assert.deepEqual(view.today.map((row) => row.patientTag).sort(), ["档案aaaa", "档案bbbb"])
  assert.deepEqual(
    view.myTasks.map((task) => patientTitle(task.patientName, task.patientTag)).sort(),
    ["张伟（档案aaaa）", "张伟（档案bbbb）"],
  )
  // 老档案照样能操作：给其中一位补上编号后它显示编号，另一位仍带档案尾号；改完重载编号还在。
  store.renamePatient({ deviceId: "doc", patientId: b, name: "张伟", code: "0037" })
  assert.deepEqual(store.view("doc").patients.map((row) => row.tag).sort(), ["0037", "档案aaaa"])
  store.load()
  assert.equal(store.patient(b).code, "0037")
  assert.equal(store.view("doc").today.find((row) => row.patientId === b).patientTag, "0037")
})

test("云版：编号随患者记录落库，失败的写入整体回滚，重建对象后标识不变", (t) => {
  const disk = cloudStorage(t)
  const store = new DurableClinicStore(disk)
  const run = (handler) => JSON.parse(store.run(handler, { mutating: true, deviceId: "doc" }).body)
  run(() => store.setup({ deviceId: "doc", staffName: "主治" }))
  const first = run(() => store.createPatient({ deviceId: "doc", name: "张伟", code: "0012" }))
  const second = run(() => store.createPatient({ deviceId: "doc", name: "张伟", code: "0037" }))
  assert.notEqual(first.entry.patientId, second.entry.patientId)
  assert.equal(first.entry.patientTag, "0012")
  assert.throws(() => run(() => store.createPatient({ deviceId: "doc", name: "张伟" })), /请填写编号区分/)
  assert.equal(store.state.patients.length, 2)
  const revived = new DurableClinicStore(disk)
  assert.equal(revived.view("doc").stage, "ready")
  assert.deepEqual(revived.view("doc").patients.map((row) => [row.code, row.tag]).sort(), [["0012", "0012"], ["0037", "0037"]])
  // 云端路由把请求体原样交给同一个方法：编号不会被适配层丢掉。
  const route = matchRoute("POST", "/api/patients/abc/rename")
  let received = null
  route.handle({ renamePatient: (body) => { received = body; return {} } }, { patientId: "abc", name: "张伟", code: "0037" })
  assert.equal(received.patientId, "abc")
  assert.equal(received.code, "0037")
})
