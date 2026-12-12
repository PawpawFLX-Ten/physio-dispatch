import { emptyState, id } from "./helpers.js"
import { stateMethods } from "./state.js"
import { authMethods } from "./auth.js"
import { viewMethods } from "./views.js"
import { entryMethods } from "./entries.js"
import { templateMethods } from "./templates.js"
import { pairingMethods } from "./pairings.js"
import { workflowMethods } from "./workflow.js"
import { orderCommandMethods } from "./order-commands.js"

export class ClinicCore {
  constructor() {
    this.state = emptyState()
    this.listeners = new Set()
    this.byPatient = new Map()
    this.indexedDays = ""
    // 每次写操作推进的单调版本号 + 本进程实例标识：客户端据此丢弃迟到的旧快照。
    this.revision = 0
    this.instanceId = id()
    // 新建病人/模板建档的短窗口幂等缓存（内存即可：只挡同进程内的超时重试）。
    this.recentCreates = new Map()
    // 每台设备最近一次批量操作的短时撤销快照（照旧/派发/套模板/移交），10 分钟有效。
    this.undoOps = new Map()
  }

  // 登记一次可撤销的批量操作；同一设备只保留最新一次（新操作覆盖旧的）。
  registerUndo(deviceId, op) {
    const token = id()
    this.undoOps.set(deviceId, { ...op, token, at: Date.now() })
    return token
  }

  subscribe(listener) {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  emitChange() {
    for (const listener of this.listeners) {
      try { listener() } catch { /* 通知失败不影响已保存的数据 */ }
    }
  }

  // 局域网版的事务边界：业务改动 + 落盘要么都成，要么内存也回到操作前，
  // 广播（emitChange 在 save 末尾）只在真正写成功后发出。
  // 云端 DurableClinicStore 用自己的 storage.transactionSync 实现覆盖这一份。
  run(handler, { mutating = false } = {}) {
    if (!mutating) return { body: handler(), changed: false, sequence: 0, by: "" }
    const before = structuredClone(this.state)
    const previousRevision = this.revision
    try {
      // 与云端相同：业务内用提交前的版本判断客户端是否可以复用目录，
      // 成功后再给返回的视图盖上新版本。
      let body = handler()
      this.revision = previousRevision + 1
      if (body?.stage) body = { ...body, revision: this.revision }
      return { body, changed: true, sequence: 0, by: "" }
    } catch (error) {
      this.state = before
      this.revision = previousRevision
      this.rebuildDayIndex()
      throw error
    }
  }

  save() { throw new Error("未配置持久化适配器") }
  audit() { throw new Error("未配置审计适配器") }
}

Object.assign(ClinicCore.prototype, stateMethods, authMethods, viewMethods, entryMethods, templateMethods, pairingMethods, workflowMethods, orderCommandMethods)
