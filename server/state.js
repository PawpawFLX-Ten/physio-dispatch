// 与持久化介质无关的历史索引、导入导出；局域网和 Cloudflare 共用。
import { bodyTaskItems, fail, id, sanitizeState } from "./helpers.js"

export const stateMethods = {
  bodyTaskView() {
    const { items, version } = this.state.bodyTasks || { items: [], version: null }
    return { stage: "body", items, version }
  },

  saveBodyTasks({ items, expectedVersion } = {}) {
    if (expectedVersion !== (this.state.bodyTasks?.version ?? null)) fail(409, "清单已在别处修改，请核对后重试")
    const next = bodyTaskItems(items)
    this.state.bodyTasks = { version: id(), items: next }
    this.save()
    this.audit("", "更新人体任务图", { 项数: next.length })
    return this.bodyTaskView()
  },

  rebuildDayIndex() {
    this.byPatient = new Map()
    for (const [day, record] of Object.entries(this.state.days || {})) {
      for (const entry of record?.entries || []) {
        if (!entry?.patientId) continue
        const list = this.byPatient.get(entry.patientId) || []
        list.push({ day, entryId: entry.id })
        this.byPatient.set(entry.patientId, list)
      }
    }
    this.indexedDays = this.daysSignature()
  },

  daysSignature() {
    return Object.entries(this.state.days || {}).map(([day, record]) => `${day}:${record?.entries?.length || 0}`).join("|")
  },

  ensureDayIndex() {
    if (this.indexedDays !== this.daysSignature()) this.rebuildDayIndex()
  },

  exportData(deviceId) {
    this.requireStaff(deviceId)
    this.state.lastExportAt = new Date().toISOString()
    this.save()
    this.audit(deviceId, "导出数据")
    return structuredClone(this.state)
  },

  // internal: true 仅供恢复云端自家备份用；公开演示禁止导入整份档案，
  // 防止把真实本地数据误导入公开可查的演示站。
  importData({ deviceId, data }, { internal = false } = {}) {
    const staff = this.requireStaff(deviceId)
    if (this.authMode === "public-demo" && !internal) {
      fail(403, "公开演示不能导入数据：患者姓名会公开可见。真实资料请用受保护的站点")
    }
    const next = sanitizeState(data, this.authMode)
    if (next.staff.some((person) => person.id === staff.id)) next.devices[deviceId] = staff.id
    const prev = this.state
    this.state = next
    this.rebuildDayIndex()
    try {
      const result = this.view(deviceId)
      this.save()
      this.audit(deviceId, "导入数据", { 病人: next.patients.length, 名单: next.staff.length })
      return result
    } catch (error) {
      this.state = prev
      this.rebuildDayIndex()
      throw error
    }
  },
}
