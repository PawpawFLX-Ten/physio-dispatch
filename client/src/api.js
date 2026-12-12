// crypto.randomUUID 是安全上下文（https / localhost）才有的；
// 局域网 http 或微信内置浏览器里是 undefined，得退回 getRandomValues 自己拼。
function uuid() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID()
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    bytes[6] = (bytes[6] & 0x0f) | 0x40
    bytes[8] = (bytes[8] & 0x3f) | 0x80
    const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, "0")).join("")
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`
  }
  return `dev-${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`
}

export function getDeviceId() {
  const forced = new URLSearchParams(window.location.search).get("device")
  const key = forced ? `physio-device-id:${forced}` : "physio-device-id"
  let id = localStorage.getItem(key) || sessionStorage.getItem(key)
  if (!id) {
    id = uuid()
    localStorage.setItem(key, id)
  } else if (!localStorage.getItem(key)) {
    localStorage.setItem(key, id)
  }
  return id
}

// 局域网 Wi-Fi 抖动会让 fetch 挂住：不设上限的话按钮会永久灰着。
// 普通请求 10 秒足够（超时多半是网络真断了，别让按钮灰半分钟）；
// 导入导出要搬整间治疗室的数据，各给自己的宽限。
const REQUEST_TIMEOUT_MS = 10_000
const EXPORT_TIMEOUT_MS = 60_000
const IMPORT_TIMEOUT_MS = 120_000

// 计时器要一直看护到响应体读完：只等响应头的话，体读到一半停住按钮会永久等待。
async function readText(response) {
  try {
    return await response.text()
  } catch {
    throw new Error("网络中断，数据没传完")
  }
}

function parseJsonText(text, fallback) {
  try {
    const data = JSON.parse(text)
    return data && typeof data === "object" ? data : fallback
  } catch {
    return fallback
  }
}

// 错误响应不一定是 JSON（反向代理、Access 登录页、网关 502 都可能是 HTML/纯文本）。
// 先读文本再判断：401 必须先走登录恢复，不能被“解析失败”挡在前面。
async function throwResponseError(response, fallbackMessage = "未能保存") {
  const text = await readText(response)
  const data = parseJsonText(text, null)
  handleAuthLoss(response.status)
  const fallback = response.status === 401
    ? "请重新登录"
    : response.status === 413
      ? "发过去的内容太大"
      : fallbackMessage
  const error = new Error(data?.error || fallback)
  error.status = response.status
  throw error
}

async function request(path, { method = "GET", body, timeout = REQUEST_TIMEOUT_MS } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeout)
  try {
    let response
    try {
      response = await fetch(path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify({ ...body, deviceId: getDeviceId() }) : undefined,
        signal: controller.signal,
      })
    } catch (err) {
      if (err?.name === "AbortError") throw new Error("网络太慢或已断开，稍后再试")
      throw new Error("网络不通，稍后再试")
    }
    if (!response.ok) await throwResponseError(response)
    const text = await readText(response)
    const data = parseJsonText(text, null)
    // HTTP 200 但内容损坏不是成功：返回空对象会让按钮假报“已保存”。
    if (!data) throw new Error("服务器返回的数据不完整，请重试")
    return data
  } finally {
    clearTimeout(timer)
  }
}

function withDevice(path) {
  const mark = path.includes("?") ? "&" : "?"
  return `${path}${mark}deviceId=${encodeURIComponent(getDeviceId())}`
}

// 云端 401（口令/Access 会话过期）统一进登录恢复：刷新页面回到登录，
// 不让界面停在「正在重连」或反复报错里。局域网的 401 是「先选身份」的正常流程，不刷新。
let cloudSession = false
let loginRecovering = false
export function noteSession(snapshot) {
  cloudSession = snapshot?.hosting === "cloudflare"
}

function handleAuthLoss(status) {
  if (status !== 401 || !cloudSession || loginRecovering) return
  loginRecovering = true
  window.location.reload()
}

export const api = {
  cloudBackups: () => request(withDevice("/api/cloud/backups")),
  cloudBackup: (backupId) => request(withDevice(`/api/cloud/backups/${encodeURIComponent(backupId)}`)),
  restoreCloudBackup: (backupId, expectedSequence) => request(`/api/cloud/backups/${encodeURIComponent(backupId)}/restore`, { method: "POST", body: { expectedSequence } }),
  session: () => request(withDevice("/api/session")),
  setup: (staffName) => request("/api/setup", { method: "POST", body: { staffName } }),
  claim: (body) => request("/api/claim", { method: "POST", body }),
  addStaff: (staffName) => request("/api/staff", { method: "POST", body: { staffName } }),
  // code 是就诊编号：同名患者靠它区分，可留空（已有同名时服务端会要求填）。
  createPatient: (name, conditionName, code) => request("/api/patients", { method: "POST", body: { name, conditionName, code } }),
  createPatientFromTemplate: (name, templateId, side, code, assigneeId) =>
    request("/api/patients/from-template", { method: "POST", body: { name, templateId, side, code, assigneeId } }),
  saveTemplateFromEntry: (entryId, conditionId, name, shortName) =>
    request("/api/templates", { method: "POST", body: { entryId, conditionId, name, shortName } }),
  // DELETE 也把 deviceId 放进 query：个别代理会剥掉 DELETE 的 body。
  deleteTemplate: (templateId) => request(withDevice(`/api/templates/${templateId}`), { method: "DELETE", body: {} }),
  applyTemplateToEntry: (entryId, templateId, extra = {}) =>
    request(`/api/entries/${entryId}/apply-template`, { method: "POST", body: { templateId, ...extra } }),
  previewOrder: (input) => request("/api/orders/preview", { method: "POST", body: input }),
  dispatchOrder: (input) => request("/api/orders/dispatch", { method: "POST", body: input }),
  configureWorkflow: (entryId, input) => request(`/api/entries/${entryId}/workflow`, { method: "POST", body: input }),
  setAssessment: (entryId, assessment, expectedVersion) =>
    request(`/api/entries/${entryId}/assessment`, { method: "POST", body: { assessment, expectedVersion } }),
  setAssessmentSpot: (entryId, spot, expectedVersion) =>
    request(`/api/entries/${entryId}/assessment`, { method: "POST", body: { spot, expectedVersion } }),
  applyBodyBatch: (entryId, body) => request(`/api/entries/${entryId}/body-batch`, { method: "POST", body }),
  // 常见搭配：整张表一次存下，覆盖默认。
  savePairings: (pairings) => request("/api/pairings", { method: "POST", body: { pairings } }),
  quickAdd: (entryId, parsed) =>
    request(`/api/entries/${entryId}/quick-add`, { method: "POST", body: parsed }),
  repeatLastDay: (patientId, assigneeId) =>
    request("/api/today/entries/repeat-last", { method: "POST", body: { patientId, assigneeId } }),
  carryUnfinished: (patientId, entryId, assigneeId) =>
    request("/api/today/entries/carry-unfinished", {
      method: "POST",
      body: { patientId, entryId, assigneeId },
    }),
  setPatientNote: (patientId, note) =>
    request(`/api/patients/${patientId}/note`, { method: "POST", body: { note } }),
  // 改姓名时一并提交编号；不传 code 表示保持原编号，传空串表示清掉。
  renamePatient: (patientId, name, code) =>
    request(`/api/patients/${patientId}/rename`, { method: "POST", body: { name, ...(code === undefined ? {} : { code }) } }),
  setPatientArchived: (patientId, archived) =>
    request(`/api/patients/${patientId}/archive`, { method: "POST", body: { archived } }),
  deleteCondition: (patientId, conditionId) =>
    request(withDevice(`/api/patients/${patientId}/conditions/${conditionId}`), { method: "DELETE", body: {} }),
  addExisting: (patientId, conditionIds, assigneeId) => request("/api/today/entries", { method: "POST", body: { patientId, conditionIds, assigneeId } }),
  entry: (id) => request(withDevice(`/api/entries/${id}`)),
  addCondition: (id, name) => request(`/api/entries/${id}/conditions`, { method: "POST", body: { name } }),
  setChief: (id, targetId, side) => request(`/api/entries/${id}/chief`, { method: "POST", body: { targetId, side } }),
  addItem: (id, targetId, side, extra = {}) =>
    request(`/api/entries/${id}/items`, { method: "POST", body: { targetId, side, ...extra } }),
  replaceItem: (id, itemId, selection, expectedVersion) =>
    request(`/api/entries/${id}/items/${itemId}/replace`, {
      method: "POST",
      body: { ...selection, ...(expectedVersion != null ? { expectedVersion } : {}) },
    }),
  patchItem: (id, itemId, patch, expectedVersion, snap) =>
    request(`/api/entries/${id}/items/${itemId}`, {
      method: "PATCH",
      body: {
        patch, expectedVersion,
        todayBase: snap ? { instanceId: snap.instanceId, revision: snap.revision, date: snap.date, staffId: snap.me?.id } : undefined,
      },
    }),
  setTodayMark: (id, mark, expectedVersion) =>
    request(`/api/entries/${id}/today-mark`, {
      method: "POST",
      body: { ...mark, ...(expectedVersion != null ? { expectedVersion } : {}) },
    }),
  removeItem: (id, itemId, expectedVersion) =>
    request(withDevice(`/api/entries/${id}/items/${itemId}`), {
      method: "DELETE",
      body: { ...(expectedVersion != null ? { expectedVersion } : {}) },
    }),
  // 撤销删除：把删除前的完整项快照插回原位（含派工与完成）。
  // afterIds 是删完之后清单本来的样子：服务端对得上才让按原位插回。
  restoreItem: (id, index, item, afterIds) =>
    request(`/api/entries/${id}/items/restore`, {
      method: "POST",
      body: { index, item, ...(Array.isArray(afterIds) ? { afterIds } : {}) },
    }),
  reorder: (id, orderedIds, expectedVersion) =>
    request(`/api/entries/${id}/reorder`, {
      method: "POST",
      body: { orderedIds, ...(expectedVersion != null ? { expectedVersion } : {}) },
    }),
  assignAll: (id, assigneeId, expectedVersion) =>
    request(`/api/entries/${id}/assign-all`, {
      method: "POST",
      body: { assigneeId, ...(expectedVersion != null ? { expectedVersion } : {}) },
    }),
  // 交接负责人，保留真实设备占用。
  reassignOpen: (fromStaffId, toStaffId) =>
    request("/api/today/reassign-open", { method: "POST", body: { fromStaffId, toStaffId } }),
  // 撤销本机最近一次批量操作（照旧/吩咐/套模板/移交），10 分钟内有效。
  undoToday: (token) => request("/api/today/undo", { method: "POST", body: { token } }),
  includeCondition: (id, conditionId) => request(`/api/entries/${id}/include`, { method: "POST", body: { conditionId } }),
  setFocus: (id, conditionId) => request(`/api/entries/${id}/focus`, { method: "POST", body: { conditionId } }),
  dropEntry: (id) => request(`/api/entries/${id}/drop`, { method: "POST", body: {} }),
  leave: (id, updateCondition) => request(`/api/entries/${id}/leave`, { method: "POST", body: { updateCondition } }),
  // fromToday: true 时复制今日单这套（不复制派工和完成）；不传则仍复制病症存档。
  copyCondition: (conditionId, targetPatientId, options = {}) =>
    request(`/api/conditions/${conditionId}/copy`, {
      method: "POST",
      body: {
        targetPatientId,
        ...(options.fromToday ? { fromToday: true } : {}),
      },
    }),
  // 导出走 GET 附件下载；失败时接口返回 JSON 错误。
  exportClinic: async () => {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), EXPORT_TIMEOUT_MS)
    try {
      let response
      try {
        response = await fetch(withDevice("/api/data/export"), { signal: controller.signal })
      } catch (err) {
        if (err?.name === "AbortError") throw new Error("导出超时，请重试")
        throw new Error("网络不通，稍后再试")
      }
      if (!response.ok) await throwResponseError(response, "导不出")
      const text = await readText(response)
      const data = parseJsonText(text, null)
      if (!data) throw new Error("导出的数据不完整，请重试")
      return data
    } finally {
      clearTimeout(timer)
    }
  },
  // deviceId 也在 URL 上带一份：服务端解析大请求体之前就先认身份。
  importClinic: (data) =>
    request(withDevice("/api/data/import"), { method: "POST", body: { data }, timeout: IMPORT_TIMEOUT_MS }),
}
