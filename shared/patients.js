// 同名患者靠「编号」区分。建档、改名、搜索和各页面的展示标识共用这一份规则，
// 界面提示和服务端校验不会各说各话。
export const PATIENT_CODE_MAX = 20

// 编号规范形：去首尾空白、限长；没填就是空串。存档里「没有编号就不带 code 字段」，
// 旧档案不加字段、导出前后一致。
export function normalizePatientCode(code) {
  return typeof code === "string" ? code.trim().slice(0, PATIENT_CODE_MAX) : ""
}

export function patientCodeOf(patient) {
  return normalizePatientCode(patient?.code)
}

// 唯一性规则的本体：只要已经有同名档案，新来的就必须带编号，且不能和同名任何一位重复。
// （都没编号的同名两条现场没法核对；已有同名的还不填编号，等于绕开这套区分。）
// exceptId 用来排除正在改名的那一位；归档档案也算，历史和今日单上的名字同样要对得上人。
export function patientIdentityClash(patients, { name, code, exceptId = null } = {}) {
  const targetName = String(name ?? "").trim()
  const targetCode = normalizePatientCode(code)
  for (const patient of patients || []) {
    if (!patient || patient.id === exceptId || String(patient.name ?? "").trim() !== targetName) continue
    if (!targetCode || patientCodeOf(patient) === targetCode) return patient
  }
  return null
}

export function patientIdentityMessage(clash, name, code) {
  if (!clash) return ""
  const trimmed = normalizePatientCode(code)
  return trimmed
    ? `已有编号 ${trimmed} 的${String(name ?? "").trim()}，请核对是不是同一位`
    : `已有叫${String(name ?? "").trim()}的病人；如果是另一位同名患者，请填写编号区分`
}

// 同一组里取互不重复的档案尾号：默认 4 位，撞上了就加长。
function archiveTail(id, taken) {
  const hex = String(id ?? "").replace(/[^0-9a-z]/gi, "").toLowerCase()
  for (let size = 4; size <= hex.length; size += 2) {
    const tail = hex.slice(0, size)
    if (!taken.has(tail)) {
      taken.add(tail)
      return tail
    }
  }
  return hex
}

// 每位患者的展示标识（patientId → 标识）：
// - 名字唯一：有编号显示编号，没编号就不带标识；
// - 名字重名：每一位都带标识，让看到的人知道有同名患者——有编号用编号，
//   编号在同名里也重复（导入留下的旧档案）再缀档案尾号；没编号的直接用「档案尾号」。
// 结果保证同名患者之间显示出来的标识互不相同。
export function patientTagMap(patients) {
  const byName = new Map()
  for (const patient of patients || []) {
    if (!patient || typeof patient.id !== "string" || !patient.id) continue
    const name = String(patient.name ?? "").trim()
    const list = byName.get(name) || []
    list.push(patient)
    byName.set(name, list)
  }
  const tags = new Map()
  for (const list of byName.values()) {
    if (list.length === 1) {
      const code = patientCodeOf(list[0])
      if (code) tags.set(list[0].id, code)
      continue
    }
    const codeCount = new Map()
    for (const patient of list) {
      const code = patientCodeOf(patient)
      codeCount.set(code, (codeCount.get(code) || 0) + 1)
    }
    const taken = new Set()
    for (const patient of list) {
      const code = patientCodeOf(patient)
      if (code && codeCount.get(code) === 1) tags.set(patient.id, code)
      else tags.set(patient.id, `${code ? `${code}·` : "档案"}${archiveTail(patient.id, taken)}`)
    }
  }
  return tags
}

// 给人看的名字：有标识时带在括号里，任务卡、交班单、确认框都用这一个写法。
export function patientTitle(name, tag) {
  const text = typeof tag === "string" ? tag.trim() : ""
  return text ? `${name}（${text}）` : name
}
