import { targetTitle } from "../shared/catalog.js"
import { equipmentUnitName } from "../shared/equipment.js"
import { assessmentOf } from "../shared/workflow.js"
import { assertExpectedVersion, bumpEntryVersion, fail } from "./helpers.js"

export const workflowMethods = {
  setAssessment({ deviceId, entryId, assessment, expectedVersion }) {
    this.requireStaff(deviceId)
    if (this.authMode === "public-demo") fail(403, "公开演示不保存评估笔记")
    const entry = this.entryById(entryId)
    if (!Number.isInteger(expectedVersion)) fail(400, "请重新打开评估笔记")
    assertExpectedVersion(entry, expectedVersion)
    if (![assessment?.findings, assessment?.pending].every((value) => typeof value === "string" && value.length <= 500)) {
      fail(400, "评估笔记每栏最多 500 字")
    }
    const next = assessmentOf(assessment)
    if (JSON.stringify(next) !== JSON.stringify(assessmentOf(entry.assessment))) {
      if (next) entry.assessment = next
      else delete entry.assessment
      bumpEntryVersion(entry)
      this.save()
      this.audit(deviceId, "更新评估笔记", { entryId })
    }
    return this.entryView(deviceId, entryId)
  },

  // “安排”里的执行人按 ID 选择，避免姓名前缀相同或带标点时派错人。
  checkAssignee(assigneeId) {
    if (assigneeId == null || assigneeId === "") return null
    const person = this.state.staff.find((row) => row.id === assigneeId)
    if (!person) fail(400, "找不到执行人，请重新选择")
    return person
  },

  executionState(entry, item) {
    if (item.done) return { state: "done", canExecute: false, reason: "已完成" }
    if (item.problem) return { state: "review", canExecute: false, reason: `需主治处理：${item.problem}` }
    if (item.startedAt) return { state: "in_progress", canExecute: true, reason: "使用中" }
    if (entry.sequential) {
      const at = entry.items.findIndex((row) => row.id === item.id)
      const previous = entry.items.slice(0, at).find((row) => !row.done)
      if (previous) {
        const who = this.state.staff.find((person) => person.id === previous.assigneeId)?.name || "未派工"
        return { state: "waiting_step", canExecute: false, reason: `等前一步：${targetTitle(previous.targetId, previous.side)}（${who}）` }
      }
    }
    if (item.equipmentUnitId) {
      for (const other of this.todayRecord().entries) {
        const occupied = other.items.find((row) => row.id !== item.id && !row.done && row.startedAt && row.equipmentUnitId === item.equipmentUnitId)
        if (occupied) {
          // 点名是谁在用：同名患者带上编号，才知道该去找哪一位。
          const name = this.patientLabel(this.state.patients.find((patient) => patient.id === other.patientId)) || "其他患者"
          return { state: "waiting_equipment", canExecute: false, reason: `等设备：${equipmentUnitName(item.equipmentUnitId)}正在被${name}使用，请先结束` }
        }
      }
    }
    return { state: "ready", canExecute: true, reason: "现在可以做" }
  },

  configureWorkflow({ deviceId, entryId, sequential, bedLabel, expectedVersion }) {
    const staff = this.requireStaff(deviceId)
    const entry = this.entryById(entryId)
    assertExpectedVersion(entry, expectedVersion)
    if (sequential !== undefined && typeof sequential !== "boolean") fail(400, "顺序设置不对")
    const nextSequential = sequential !== undefined ? sequential : Boolean(entry.sequential)
    const nextBedLabel = bedLabel !== undefined ? String(bedLabel || "").trim().slice(0, 60) : (entry.bedLabel || "")
    // 顺序、床位、负责主治都没变：空操作，不写盘也不惊动别人的手机。
    const changed =
      nextSequential !== Boolean(entry.sequential) ||
      nextBedLabel !== (entry.bedLabel || "") ||
      entry.supervisorId !== staff.id
    if (!changed) return this.entryView(deviceId, entryId)
    entry.sequential = nextSequential
    entry.bedLabel = nextBedLabel
    entry.supervisorId = staff.id
    bumpEntryVersion(entry)
    this.save()
    this.audit(deviceId, "改执行安排", { 顺序: entry.sequential, 床位: entry.bedLabel })
    return this.entryView(deviceId, entryId)
  },
}
