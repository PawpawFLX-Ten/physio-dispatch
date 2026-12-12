import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { ClinicStore, todayKey } from "../server/store.js"
import { parseQuickOrder } from "../shared/quick-order.js"
import { buildOrderDraft } from "../shared/order-command.js"
import { remapPlanSide, sideReminder } from "../shared/workflow.js"
import { EQUIPMENT_TYPES } from "../shared/equipment.js"

const staff = [{ id: "li", name: "小李" }, { id: "wang", name: "小王" }]
const options = { staff, equipment: EQUIPMENT_TYPES }
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-order-test-"))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = path.join(dir, "clinic.json")
  const store = new ClinicStore(file)
  store.load()
  store.setup({ deviceId: "doc", staffName: "主治" })
  const aide = store.claim({ deviceId: "aide", staffName: "小李" }).me
  const view = store.createPatient({ deviceId: "doc", name: "测试患者", conditionName: "左膝" })
  const entryId = view.entry.id
  store.quickAdd({ deviceId: "doc", entryId, ...parseQuickOrder("左膝，股四头肌按摩8分钟，然后腘绳肌松解5分钟") })
  return { store, entryId, patientId: view.entry.patientId, aide, file }
}

test("自然口令：共同手法剂量、否定排除、分步派工、纠正不猜", () => {
  const group = parseQuickOrder("左膝，股四头肌和腘绳肌各松解5分钟", options)
  assert.deepEqual(group.items.map((item) => [item.technique, item.dose.minutes]), [["release", 5], ["release", 5]])
  const negative = parseQuickOrder("左膝，今天不做股四头肌，只做腘绳肌松解5分钟", options)
  assert.deepEqual(negative.items.map((item) => item.targetId), ["hamstring"])
  const assigned = parseQuickOrder("左膝，股四头肌按摩8分钟给小李，然后腘绳肌松解5分钟给小王", options)
  assert.deepEqual(assigned.items.map((item) => item.assigneeId), ["li", "wang"])
  assert.equal(assigned.assigneeId, null)
  for (const text of ["不按摩股四头肌", "股四头肌不对改成右侧", "照上次，去掉第二项"]) {
    assert.ok(parseQuickOrder(text, options).issues.length, text)
  }
  assert.ok(parseQuickOrder("腘绳肌EMS8分钟", options).unknown.includes("EMS"))
  assert.ok(parseQuickOrder("股四头肌今天不做", options).issues.length)
  assert.ok(parseQuickOrder("股四头肌按摩一分钟半", options).unknown.includes("半"))
  assert.ok(parseQuickOrder("股四头肌轻按摩5分钟", options).unknown.includes("轻"))
  assert.ok(parseQuickOrder("左膝不做股四头肌只做腘绳肌", options).issues.length)
  const prefix = parseQuickOrder("左膝，股四头肌按摩8分钟，然后松解腘绳肌5分钟", options)
  assert.deepEqual(prefix.items.map((item) => [item.technique, item.dose.minutes]), [["massage", 8], ["release", 5]])
  const twoSides = parseQuickOrder("左股四头肌和右腘绳肌各松解5分钟", options)
  assert.deepEqual(twoSides.items.map((item) => [item.side, item.technique, item.dose.minutes]), [["left", "release", 5], ["right", "release", 5]])
})

test("草稿：照旧后按序号修改、排除末项、整体派工", () => {
  const items = ["quad", "hamstring", "soleus"].map((targetId, index) => ({ id: String(index), targetId, side: "left", technique: "release", dose: { minutes: 8 }, direction: "along" }))
  const draft = buildOrderDraft("照上次，第二项改成五分钟，最后一项今天不做，交给小李", {
    last: { chiefSiteId: "knee", chiefSide: "left", items }, lastDate: "2026-11-01", ...options,
  })
  assert.deepEqual(draft.issues, [])
  assert.equal(draft.items.length, 2)
  assert.equal(draft.items[1].dose.minutes, 5)
  assert.ok(draft.items.every((item) => item.assigneeId === "li"))
  const moved = buildOrderDraft("第二项移到第一项", { current: { items }, ...options })
  assert.equal(moved.items[0].targetId, "hamstring")
})

test("预览只读、派发一次写入、重复确认幂等", (t) => {
  const { store, entryId, patientId, aide, file } = fixture(t)
  // 模拟已有档案、尚未加入今天。
  store.state.days[todayKey()].entries = []
  store.save()
  const before = fs.readFileSync(file, "utf8")
  const input = { deviceId: "doc", patientId, text: "左膝，股四头肌和腘绳肌各松解5分钟，交给小李", sequential: true }
  const preview = store.previewOrder(input)
  assert.deepEqual(preview.draft.issues, [])
  assert.equal(fs.readFileSync(file, "utf8"), before)
  assert.equal(store.todayRecord().entries.length, 0)
  const result = store.dispatchOrder({ ...input, token: preview.token })
  assert.notEqual(result.entry.id, entryId)
  assert.equal(result.entry.items.length, 2)
  assert.ok(result.entry.items.every((item) => item.assigneeId === aide.id))
  assert.equal(result.entry.sequential, true)
  const after = fs.readFileSync(file, "utf8")
  assert.equal(store.dispatchOrder({ ...input, token: preview.token }).entry.id, result.entry.id)
  assert.equal(fs.readFileSync(file, "utf8"), after)
})

test("不理解的口令整单拒绝，预览后他人改动必须重新预览", (t) => {
  const { store, entryId, patientId } = fixture(t)
  const input = { deviceId: "doc", patientId, text: "第二项改成5分钟" }
  const preview = store.previewOrder(input)
  assert.deepEqual(preview.draft.issues, [])
  store.patchItem({ deviceId: "doc", entryId, itemId: store.entryById(entryId).items[0].id, patch: { dose: { minutes: 6 } } })
  const before = JSON.stringify(store.state)
  assert.throws(() => store.dispatchOrder({ ...input, token: preview.token }), /重新预览/)
  assert.equal(JSON.stringify(store.state), before)
  for (const text of ["第二项改成股四头肌松解5分钟", "交给小李除了第二项", "不照上次", "第二项今天不做但保留", "第二项移到第一项之后", "第二项改成三组十次"]) {
    assert.ok(store.previewOrder({ ...input, text }).draft.issues.length, text)
  }
  const bad = { ...input, text: "股四头肌松解5分钟，随便做点别的" }
  const blocked = store.previewOrder(bad)
  assert.ok(blocked.draft.issues.length)
  assert.throws(() => store.dispatchOrder({ ...bad, token: blocked.token }), /没认出来|没识别/)
  assert.equal(JSON.stringify(store.state), before)
})

test("照上次保留说明、重置完成；已开始的今天不能整单覆盖", (t) => {
  const { store, entryId, patientId } = fixture(t)
  const entry = store.entryById(entryId)
  entry.items[0].instructions = "主治录入的步骤"
  entry.items[0].done = true
  store.state.days["2020-01-01"] = { entries: [structuredClone(entry)] }
  store.state.days[todayKey()].entries = []
  store.save()
  const input = { deviceId: "doc", patientId, text: "照上次，第二项改成5分钟，交给小李" }
  const preview = store.previewOrder(input)
  assert.deepEqual(preview.draft.issues, [])
  const dispatched = store.dispatchOrder({ ...input, token: preview.token })
  assert.equal(dispatched.entry.items[0].instructions, "主治录入的步骤")
  assert.ok(dispatched.entry.items.every((item) => !item.done))
  store.patchItem({ deviceId: "doc", entryId: dispatched.entry.id, itemId: dispatched.entry.items[0].id, patch: { done: true } })
  assert.ok(store.previewOrder(input).draft.issues.some((issue) => issue.includes("已开始")))
})

test("模板简称、说明及整套换侧（关联目标、对侧关系、双侧）", (t) => {
  const { store, entryId, patientId } = fixture(t)
  const itemId = store.entryById(entryId).items[0].id
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { position: "测试体位", instructions: "测试步骤", caution: "测试提醒", demoUrl: "https://example.org/demo" } })
  const templates = store.saveTemplateFromEntry({ deviceId: "doc", entryId, name: "测试方案", shortName: "A方案" }).templates
  const template = store.templateById(templates.at(-1).id)
  const count = store.patient(patientId).conditions.length
  const input = { deviceId: "doc", patientId, text: "套用A方案，交给小李", side: "right", sequential: true }
  const preview = store.previewOrder(input)
  assert.deepEqual(preview.draft.issues, [])
  const dispatched = store.dispatchOrder({ ...input, token: preview.token })
  assert.ok(dispatched.entry.items.every((item) => item.side === "right"))
  assert.ok(dispatched.entry.items.every((item) => item.assigneeId === store.device("aide")))
  assert.equal(dispatched.entry.items[0].instructions, "测试步骤")
  assert.equal(store.patient(patientId).conditions.length, count)
  assert.equal(template.items[0].side, "left")
  const mixed = remapPlanSide({ chiefSide: "left", items: [{ targetId: "quad", side: "left", linkedTargets: [{ targetId: "hamstring", side: "right" }] }] }, "right")
  assert.equal(mixed.items[0].side, "right")
  assert.equal(mixed.items[0].linkedTargets[0].side, "left")
  assert.equal(remapPlanSide(template, "both").items.length, template.items.length * 2)
})

test("整套侧别选择优先于口述；双侧不会重复任务 ID", (t) => {
  const { store, patientId } = fixture(t)
  const input = { deviceId: "doc", patientId, text: "左膝，股四头肌松解5分钟", side: "right" }
  const right = store.previewOrder(input)
  assert.deepEqual(right.draft.issues, [])
  assert.equal(right.draft.chiefSide, "right")
  assert.ok(right.draft.items.every((item) => item.side === "right"))
  const bothInput = { ...input, text: "交给小李", side: "both" }
  const both = store.previewOrder(bothInput)
  const result = store.dispatchOrder({ ...bothInput, token: both.token })
  assert.equal(result.entry.items.length, 4)
  assert.equal(new Set(result.entry.items.map((item) => item.id)).size, 4)
})

test("指定只做不会把原有同名步骤重复追加", (t) => {
  const { store, patientId } = fixture(t)
  const input = { deviceId: "doc", patientId, text: "今天不做股四头肌，只做腘绳肌松解5分钟" }
  const preview = store.previewOrder(input)
  assert.deepEqual(preview.draft.issues, [])
  const result = store.dispatchOrder({ ...input, token: preview.token })
  assert.deepEqual(result.entry.items.map((item) => item.targetId), ["hamstring"])
})

test("派发保存失败回滚整单内存，原磁盘数据不变", (t) => {
  const { store, patientId, file } = fixture(t)
  const input = { deviceId: "doc", patientId, text: "第二项改成6分钟" }
  const preview = store.previewOrder(input)
  const before = JSON.stringify(store.state)
  const disk = fs.readFileSync(file, "utf8")
  const save = store.save
  store.save = () => { throw new Error("模拟磁盘满") }
  assert.throws(() => store.dispatchOrder({ ...input, token: preview.token }), /磁盘满/)
  assert.equal(JSON.stringify(store.state), before)
  assert.equal(fs.readFileSync(file, "utf8"), disk)
  store.save = save
})

test("多人编辑说明按字段快照防止过期文本覆盖，即使界面版本已同步", (t) => {
  const { store, entryId } = fixture(t)
  const itemId = store.entryById(entryId).items[0].id
  const baseline = { position: "", instructions: "", caution: "", demoUrl: "" }
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { instructions: "另一位主治刚写的", expectedInstructions: baseline } })
  assert.throws(() => store.patchItem({ deviceId: "aide", entryId, itemId, expectedVersion: store.entryById(entryId).version, patch: { instructions: "旧表单的文字", expectedInstructions: baseline } }), /说明已被别人更新/)
  assert.equal(store.entryById(entryId).items[0].instructions, "另一位主治刚写的")
})

test("人体多选：新旧混合一次提交、顺序不乱、撤销还原，冲突及中途失败不落半单", (t) => {
  const { store, entryId, file, aide } = fixture(t)
  const deviceId = "doc"
  const before = structuredClone(store.entryById(entryId))
  const [first, second] = before.items
  const targets = [{ targetId: "soleus", side: "right" }, { itemId: first.id }, { targetId: "gastroc", side: "left" }]
  const input = { deviceId, entryId, targets, expectedVersion: before.version, technique: "stretch", direction: "inward", minutes: 7, assigneeId: aide.id }
  const disk = fs.readFileSync(file, "utf8")
  for (const invalid of [
    { targets: [...targets, { itemId: "missing" }] }, { targets: [...targets, targets[0]] },
    { targets: [...targets, { targetId: "knee", side: "left" }] }, { targets: [...targets, targets[1]] },
    { expectedVersion: before.version - 1 }, { minutes: -1 }, { technique: "equipment" }, { assigneeId: "已离开" },
  ]) {
    assert.throws(() => store.applyBodyBatch({ ...input, ...invalid }))
    assert.deepEqual(store.entryById(entryId), before)
  }
  assert.equal(fs.readFileSync(file, "utf8"), disk)
  const { entry, undoToken } = store.applyBodyBatch(input)
  assert.equal(entry.version, before.version + 1)
  assert.deepEqual(entry.items.map((item) => item.targetId), ["quad", "hamstring", "soleus", "gastroc"])
  assert.deepEqual(store.entryById(entryId).items[1], second)
  assert.equal(entry.items[0].id, first.id)
  const tasks = store.view("aide").myTasks
  assert.deepEqual(tasks.map((task) => task.targetTitle), ["左股四头肌", "右比目鱼肌", "左腓肠肌"])
  assert.ok(tasks.every((task) => task.technique === "stretch" && task.direction === "inward" && task.dose.minutes === 7))
  assert.throws(() => store.applyBodyBatch(input), { status: 409 })
  store.undoLastAction({ deviceId, token: undoToken })
  assert.deepEqual(store.entryById(entryId).items, before.items)
  const after = store.patchItem({ deviceId, entryId, itemId: second.id, patch: { problem: "复核" } })
  assert.throws(() => store.applyBodyBatch({ ...input, expectedVersion: after.entry.version, targets: [...targets, { itemId: second.id }] }), /暂停/)
  assert.equal(store.entryById(entryId).items[0].dose.minutes, first.dose.minutes)
})

test("设备后切回手动不会继承机台或组次；人体多选跳过设备、已完成项目", (t) => {
  const { store, entryId, aide } = fixture(t)
  const input = { deviceId: "doc", entryId }
  const { entry } = store.addItem({ ...input, targetId: "knee", side: "left", equipmentTypeId: "ultrasound", assigneeId: aide.id })
  const device = entry.items.at(-1)
  const manual = store.addItem({ ...input, targetId: "gastroc", side: "right" }).entry.items.at(-1)
  assert.equal(manual.technique, "massage")
  assert.deepEqual(manual.dose, { minutes: 8 })
  assert.equal(manual.assigneeId, aide.id)
  assert.equal(manual.equipmentTypeId, null)
  const completed = entry.items[0].id
  const { entry: updated } = store.patchItem({ ...input, itemId: completed, patch: { done: true } })
  const draft = { ...input, expectedVersion: updated.version, minutes: 7 }
  for (const itemId of [completed, device.id]) {
    assert.throws(() => store.applyBodyBatch({ ...draft, targets: [{ itemId: manual.id }, { itemId }] }), { status: 409 })
  }
  const { entry: saved } = store.applyBodyBatch({ ...draft, targets: [{ targetId: "soleus", side: "left" }] })
  assert.deepEqual(saved.items.at(-2), manual)
  assert.equal(saved.items.at(-1).assigneeId, store.view("doc").me.id)
  assert.equal(saved.items.at(-1).dose.minutes, 7)
})

test("带教视角和疑问标记分开保存，换侧不复用坐标，模板不带执行反馈", (t) => {
  const { store, entryId, file, aide } = fixture(t)
  const deviceId = "doc"
  const itemId = store.entryById(entryId).items[0].id
  const point = { x: 0.12, y: 0.7, z: 0.09 }
  const teachingView = { targetId: "quad", side: "left", yaw: 0.4, distance: 0.85, point, end: { ...point, y: 0.64 } }
  const problemView = { ...teachingView, point: { ...point, x: 0.08 } }
  delete problemView.end
  const input = { deviceId, entryId, itemId }
  for (const invalid of [{ yaw: NaN }, { side: "right" }, { targetId: "hamstring" }, { point: { x: 99 } }]) {
    assert.throws(() => store.patchItem({ ...input, patch: { teachingView: { ...teachingView, ...invalid } } }), { status: 400 })
  }
  store.patchItem({ ...input, patch: { teachingView, assigneeId: aide.id } })
  assert.deepEqual(store.view("aide").myTasks[0].teachingView, teachingView)
  assert.throws(() => store.patchItem({ ...input, patch: { expectedInstructions: {}, teachingView: null } }), /说明已被别人更新/)
  store.patchItem({ ...input, deviceId: "aide", patch: { problem: "请复核位置", problemView } })
  const templateId = store.saveTemplateFromEntry({ deviceId, entryId, name: "定位" }).templates[0].id
  const reloaded = new ClinicStore(file)
  reloaded.load()
  const task = reloaded.view("aide").myTasks[0]
  assert.deepEqual(task.problemView, problemView)
  assert.deepEqual(task.teachingView, teachingView)
  assert.equal(task.canExecute, false)
  const same = reloaded.createPatientFromTemplate({ deviceId, name: "同侧", templateId }).entry.items[0]
  assert.deepEqual(same.teachingView, teachingView)
  assert.equal(same.problemView, undefined)
  const other = reloaded.createPatientFromTemplate({ deviceId, name: "换侧", templateId, side: "right" }).entry.items[0]
  assert.equal(other.teachingView, undefined)
  const resumed = reloaded.patchItem({ ...input, patch: { problem: "" } }).entry.items[0]
  assert.equal(resumed.problemView, undefined)
  assert.deepEqual(resumed.teachingView, teachingView)
  assert.equal(reloaded.patchItem({ ...input, patch: { side: "right" } }).entry.items[0].teachingView, undefined)
})

test("分部位评估独立于主诉和任务：多处、同侧修改、清除一处，旧版笔记不覆盖位置", (t) => {
  const { store, entryId, file, patientId } = fixture(t)
  const initial = structuredClone(store.entryById(entryId))
  const deviceId = "doc"
  const input = { deviceId, entryId }
  const version = () => store.entryById(entryId).version
  const spot = { targetId: "shoulder", side: "right", pain: 0, range: "局部", limits: ["僵"], findings: "右肩记录", pending: "肩部待复核" }
  const left = { ...spot, side: "left", pain: 6, findings: "左肩记录" }
  const record = (value) => store.setAssessment({ ...input, expectedVersion: version(), spot: value }).entry
  record(spot)
  assert.throws(() => store.setAssessment({ ...input, expectedVersion: initial.version, spot: left }), { status: 409 })
  assert.throws(() => record({ ...left, side: null }), { status: 400 })
  assert.deepEqual(record(left).assessment.spots, [spot, left])
  const note = { findings: "整单笔记", pending: "" }
  assert.deepEqual(store.setAssessment({ ...input, expectedVersion: version(), assessment: note }).entry.assessment.spots, [spot, left])
  const cleared = record({ ...left, pain: null, range: "", limits: [], findings: "", pending: "" })
  assert.deepEqual(cleared.assessment, { ...note, spots: [spot] })
  assert.equal(cleared.chiefSiteId, initial.chiefSiteId)
  assert.deepEqual(store.entryById(entryId).items, initial.items)
  assert.doesNotMatch(JSON.stringify(store.view("aide")), /肩部待复核/)
  const reloaded = new ClinicStore(file)
  reloaded.load()
  reloaded.state.days["2020-01-01"] = reloaded.state.days[todayKey()]
  delete reloaded.state.days[todayKey()]
  const visit = reloaded.repeatLastDay({ deviceId, patientId }).entry
  assert.equal(visit.assessment, undefined)
  assert.deepEqual(visit.history.find((row) => !row.isToday).assessment.spots, [spot])
  reloaded.authMode = "public-demo"
  assert.throws(() => reloaded.setAssessment({ deviceId, entryId: visit.id, expectedVersion: visit.version, spot }), { status: 403 })
  assert.doesNotMatch(JSON.stringify(reloaded.entryView(deviceId, visit.id)), /肩部待复核/)
})

test("模板建档直接派给实习生，带教目的、步骤和异侧原句一起到达执行卡", (t) => {
  const { store, entryId, aide, file } = fixture(t)
  const itemId = store.entryById(entryId).items[0].id
  const rationale = "本次练习核对左右与动作顺序"
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { rationale, instructions: "核对左侧。等老师示范。" } })
  const templateId = store.saveTemplateFromEntry({ deviceId: "doc", entryId, name: "带教方案" }).templates[0].id
  const input = { deviceId: "doc", name: "模拟乙", templateId, side: "right", assigneeId: aide.id }
  assert.throws(() => store.createPatientFromTemplate({ ...input, assigneeId: "已离职" }), /执行人/)
  const created = store.createPatientFromTemplate(input)
  const restored = new ClinicStore(file)
  restored.load()
  const tasks = restored.view("aide").myTasks
  assert.deepEqual(tasks.map((task) => [task.stepNumber, task.stepCount, task.supervisorName]), [[1, 2, "主治"], [2, 2, "主治"]])
  assert.equal(tasks[0].rationale, rationale)
  assert.equal(tasks[0].targetTitle, "右股四头肌")
  assert.match(sideReminder(tasks[0]), /核对左侧/)
  assert.equal(sideReminder({ ...tasks[0], side: "left" }), "")
  store.undoLastAction({ deviceId: "doc", token: created.undoToken })
  assert.equal(store.view("aide").myTasks.length, 0)
})

test("点选执行人只给新增项派工，换人需重新预览，口头和点选冲突不落库", (t) => {
  const { store, patientId, entryId, aide } = fixture(t)
  const before = structuredClone(store.entryById(entryId).items)
  const input = { deviceId: "doc", patientId, text: "比目鱼肌牵伸5分钟", assigneeId: aide.id }
  const preview = store.previewOrder(input)
  assert.deepEqual(preview.draft.issues, [])
  assert.throws(() => store.dispatchOrder({ ...input, assigneeId: store.device("doc"), token: preview.token }), /重新预览/)
  const conflict = { ...input, text: `${input.text}给主治` }
  const blocked = store.previewOrder(conflict)
  assert.throws(() => store.dispatchOrder({ ...conflict, token: blocked.token }), /执行人/)
  assert.deepEqual(store.entryById(entryId).items, before)
  const result = store.dispatchOrder({ ...input, token: preview.token })
  assert.deepEqual(result.entry.items.map((row) => row.assigneeId), [...before.map((row) => row.assigneeId), aide.id])
  assert.equal(store.view("aide").myTasks.at(-1).stepNumber, 3)
})

test("从病症档案安排，点选执行人只影响本次加入的项目", (t) => {
  const { store, patientId, entryId, aide } = fixture(t)
  const deviceId = "doc"
  store.addCondition({ deviceId, entryId, name: "复习" })
  store.quickAdd({ deviceId, entryId, ...parseQuickOrder("左膝，比目鱼肌牵伸5分钟") })
  store.leave({ deviceId, entryId, updateCondition: true })
  store.dropEntry({ deviceId, entryId })
  const [first, second] = store.patient(patientId).conditions
  const added = store.addExisting({ deviceId, patientId, conditionIds: [first.id], assigneeId: aide.id })
  assert.deepEqual(added.entry.items.map((item) => item.assigneeId), [aide.id, aide.id])
  const next = store.addExisting({ deviceId, patientId, conditionIds: [second.id], assigneeId: store.device(deviceId) })
  assert.deepEqual(next.entry.items.map((item) => item.assigneeId), [aide.id, aide.id, store.device(deviceId)])
  assert.equal(store.view("aide").myTasks.length, 2)
  assert.equal(store.view(deviceId).myTasks[0].targetId, "soleus")
})

test("未处理的反馈跨日继续暂停，照旧、接未完和口令派工一致", (t) => {
  const { store, patientId, entryId, aide } = fixture(t)
  const [first, second] = store.entryById(entryId).items
  store.patchItem({ deviceId: "doc", entryId, itemId: first.id, patch: { done: true } })
  store.patchItem({ deviceId: "doc", entryId, itemId: second.id, patch: { problem: "等待主治核对", rationale: "示范后复述" } })
  store.state.days["2020-01-01"] = store.state.days[todayKey()]
  delete store.state.days[todayKey()]
  const input = { deviceId: "doc", patientId, assigneeId: aide.id }
  const command = { ...input, text: "照上次" }
  assert.equal(store.view("doc").patients[0].prevReview, 1)
  for (const create of [
    () => store.carryUnfinished(input),
    () => store.repeatLastDay(input),
    () => store.dispatchOrder({ ...command, token: store.previewOrder(command).token }),
  ]) {
    const { entry, undoToken } = create()
    const task = store.view("aide").myTasks.at(-1)
    assert.equal(task.rationale, "示范后复述")
    assert.equal(task.canExecute, false)
    assert.equal(task.problem, "等待主治核对")
    assert.equal(entry.items.at(-1).problemBy, store.device("doc"))
    assert.throws(() => store.patchItem({ deviceId: "aide", entryId: entry.id, itemId: task.itemId, patch: { done: true } }), /需主治处理/)
    store.undoLastAction({ deviceId: "doc", token: undoToken })
  }
})

test("评估仅留在当次就诊和历史，不进待办、模板、复用或公开演示", (t) => {
  const { store, entryId, patientId, aide, file } = fixture(t)
  const assessment = { findings: "本次检查记录甲", pending: "待确认记录乙" }
  const expectedVersion = store.entryById(entryId).version
  const input = { deviceId: "doc", entryId, assessment, expectedVersion }
  const saved = store.setAssessment(input)
  assert.deepEqual(saved.entry.assessment, assessment)
  assert.throws(() => store.setAssessment({ ...input, assessment: { findings: "", pending: "" } }), { status: 409 })
  store.saveTemplateFromEntry({ deviceId: "doc", entryId, name: "不带评估" })
  store.importData({ deviceId: "doc", data: store.exportData("doc") })
  const reloaded = new ClinicStore(file)
  reloaded.load()
  reloaded.state.days["2020-01-01"] = reloaded.state.days[todayKey()]
  delete reloaded.state.days[todayKey()]
  const next = reloaded.repeatLastDay({ deviceId: "doc", patientId, assigneeId: aide.id })
  assert.equal(next.entry.assessment, undefined)
  assert.deepEqual(next.entry.history.find((row) => !row.isToday).assessment, assessment)
  assert.doesNotMatch(JSON.stringify([reloaded.view("aide"), reloaded.state.templates, next.entry.items]), /本次检查记录甲|待确认记录乙/)
  const current = { ...input, entryId: next.entry.id, expectedVersion: next.entry.version }
  const written = reloaded.setAssessment(current)
  const cleared = reloaded.setAssessment({ ...current, expectedVersion: written.entry.version, assessment: { findings: " ", pending: "" } })
  assert.equal(cleared.entry.assessment, undefined)
  assert.equal(cleared.entry.history.find((row) => row.isToday).assessment, undefined)
  const demo = new ClinicStore(file)
  demo.authMode = "public-demo"
  demo.load()
  assert.doesNotMatch(JSON.stringify(demo.state), /本次检查记录甲|待确认记录乙/)
  assert.throws(() => demo.setAssessment({ ...input, entryId: next.entry.id }), { status: 403 })
})

test("说明、顺序、床位和异常反馈经历保存、导出导入仍在", (t) => {
  const { store, entryId, file } = fixture(t)
  const itemId = store.entryById(entryId).items[0].id
  store.configureWorkflow({ deviceId: "doc", entryId, sequential: true, bedLabel: "3号床" })
  store.patchItem({ deviceId: "doc", entryId, itemId, patch: { instructions: "第一步\n第二步", problem: "请主治复核" } })
  const exported = store.exportData("doc")
  store.importData({ deviceId: "doc", data: exported })
  const reloaded = new ClinicStore(file)
  reloaded.load()
  const entry = reloaded.entryView("doc", entryId).entry
  assert.equal(entry.sequential, true)
  assert.equal(entry.bedLabel, "3号床")
  assert.equal(entry.items[0].instructions, "第一步\n第二步")
  assert.equal(entry.items[0].state, "review")
})

test("顺序在服务端执行；问题暂停、解除后继续；旧单不强制顺序", (t) => {
  const { store, entryId } = fixture(t)
  const [first, second] = store.entryById(entryId).items
  assert.equal(store.executionState(store.entryById(entryId), second).canExecute, true)
  store.configureWorkflow({ deviceId: "doc", entryId, sequential: true })
  assert.throws(() => store.patchItem({ deviceId: "aide", entryId, itemId: second.id, patch: { done: true } }), /等前一步/)
  store.patchItem({ deviceId: "aide", entryId, itemId: first.id, patch: { problem: "不确定摆位" } })
  assert.throws(() => store.patchItem({ deviceId: "aide", entryId, itemId: first.id, patch: { done: true } }), /需主治处理/)
  store.patchItem({ deviceId: "doc", entryId, itemId: first.id, patch: { problem: "" } })
  store.patchItem({ deviceId: "doc", entryId, itemId: first.id, patch: { done: true } })
  assert.equal(store.executionState(store.entryById(entryId), second).canExecute, true)
})

test("交接不释放真实设备锁，仍占用直到显式结束；使用中不能删单", (t) => {
  const { store, entryId, aide } = fixture(t)
  const result = store.addItem({ deviceId: "aide", entryId, targetId: "quad", side: "left", equipmentTypeId: "ultrasound" })
  const item = result.entry.items.at(-1)
  store.patchItem({ deviceId: "aide", entryId, itemId: item.id, patch: { started: true } })
  const startedAt = store.entryById(entryId).items.at(-1).startedAt
  store.reassignOpen({ deviceId: "doc", fromStaffId: aide.id, toStaffId: store.device("doc") })
  assert.equal(store.entryById(entryId).items.at(-1).startedAt, startedAt)
  assert.throws(() => store.removeItem({ deviceId: "doc", entryId, itemId: item.id }), /仍在使用/)
  assert.throws(() => store.dropEntry({ deviceId: "doc", entryId }), /仍在使用/)
  store.patchItem({ deviceId: "doc", entryId, itemId: item.id, patch: { started: false } })
  assert.equal(store.entryById(entryId).items.at(-1).startedAt, null)
})
