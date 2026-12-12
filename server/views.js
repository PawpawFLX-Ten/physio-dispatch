// 读侧：把 state 投影成各页面要的样子。
import { sideLabel, targetById, targetTitle } from "../shared/catalog.js"
import {
  EQUIPMENT_TYPES,
  EQUIPMENT_UNITS,
  equipmentCatalogSnapshot,
  equipmentSummaryForItem,
  equipmentTypeById,
  equipmentUnitName,
  exerciseTemplateName,
} from "../shared/equipment.js"
import { mergedPairings } from "../shared/pairings.js"
import { patientCodeOf, patientTagMap, patientTitle } from "../shared/patients.js"
import { findItemTodayMark, sanitizeTodayMarks, todayMarkLine } from "../shared/today-marks.js"
import { entryVersion, fail, todayKey, workSignature } from "./helpers.js"
import { assessmentOf, instructionFields } from "../shared/workflow.js"
import { problemViewFields } from "../shared/body-notes.js"

export const viewMethods = {
  view(deviceId, { todayOnly = false, tags = null } = {}) {
    const stage = this.stage(deviceId)
    const meId = this.device(deviceId)
    const base = {
      stage,
      staff: this.state.staff.map(({ id: staffId, name }) => ({ id: staffId, name })),
      me: this.state.staff.find((item) => item.id === meId) || null,
      date: todayKey(),
      // 响应乱序守卫：同一实例内 revision 只增不减，客户端丢弃迟到的旧快照。
      revision: Number.isFinite(Number(this.revision)) ? Number(this.revision) : 0,
      instanceId: typeof this.instanceId === "string" ? this.instanceId : "",
    }
    if (base.stage !== "ready") return base
    tags ??= this.patientTags()
    const board = {
      ...base,
      // 单人治疗室的界面差异（收起派工、行内完成口径）以服务端这份为准，别三处各算各的。
      solo: this.state.staff.length === 1,
      today: this.todayList(meId, tags),
      myTasks: this.myTasks(meId, tags),
      todayByStaff: this.todayByStaff(tags),
      todayByEquipment: this.todayByEquipment(tags),
      // 局域网版：最近一份自动备份的时间；云端没有本地备份目录，返回 null（备份面板单独列）。
      backup: typeof this.backupHealth === "function" ? this.backupHealth() : null,
    }
    if (todayOnly) return { ...board, todayOnly: true }
    return {
      ...board,
      ...equipmentCatalogSnapshot(),
      patients: this.patientList(tags),
      templates: this.templateList(),
      lastExportAt: typeof this.state.lastExportAt === "string" ? this.state.lastExportAt : null,
      // 常见搭配：设置里改过的覆盖默认，加项面板照这张表出芯片。
      pairings: mergedPairings(this.state.pairings),
    }
  },

  // 同名患者靠标识区分：这次视图里每位患者的展示标识（编号；重名且没编号时退回档案尾号）。
  // 一份视图的各个列表共用同一张表，避免重复扫描全档案。
  patientTags() {
    return patientTagMap(this.state.patients)
  },

  // 给人看的患者名字：有标识时带在括号里。审计、撤销条、设备冲突提示都走这一份。
  patientLabel(patient, tags = null) {
    if (!patient) return ""
    return patientTitle(patient.name, (tags || this.patientTags()).get(patient.id))
  },

  templateList() {
    return this.state.templates.map((template) => ({
      id: template.id,
      name: template.name,
      shortName: template.shortName || "",
      sequential: Boolean(template.sequential),
      chiefSide: template.chiefSide || null,
      itemCount: template.items.length,
    }))
  },

  patientList(tags = this.patientTags()) {
    const lastDays = this.patientLastDays()
    const prevDays = this.patientLastDays(true)
    return [...this.state.patients]
      .map((patient) => {
        let lastSummary = ""
        let hasUnfinishedPrev = false
        let prevSequential = false
        let prevReview = 0
        const prevDay = prevDays.get(patient.id)
        if (prevDay) {
          const entry = this.state.days[prevDay].entries.find((row) => row.patientId === patient.id)
          if (entry) {
            lastSummary = entry.items.map((item) => targetTitle(item.targetId, item.side || null)).join("、")
            hasUnfinishedPrev = entry.items.some((item) => !item.done)
            prevSequential = Boolean(entry.sequential)
            prevReview = entry.items.filter((item) => !item.done && item.problem).length
          }
        }
        return {
          id: patient.id,
          name: patient.name,
          // 就诊编号原值 + 展示标识：新建同名患者时要拿已占用的编号来提示。
          code: patientCodeOf(patient),
          tag: tags.get(patient.id) || "",
          archived: Boolean(patient.archived),
          conditions: patient.conditions.map((condition) => ({
            id: condition.id,
            name: condition.name,
            itemCount: condition.items.length,
            fresh: condition.fresh,
          })),
          lastDay: lastDays.get(patient.id) || null,
          prevDay: prevDay || null,
          lastSummary,
          hasUnfinishedPrev,
          ...(prevSequential ? { prevSequential } : {}),
          ...(prevReview ? { prevReview } : {}),
          note: patient.note || "",
        }
      })
      .sort((left, right) => {
        if (Boolean(left.lastDay) !== Boolean(right.lastDay)) return left.lastDay ? -1 : 1
        if (left.lastDay !== right.lastDay) return left.lastDay < right.lastDay ? 1 : -1
        return left.name.localeCompare(right.name, "zh-Hans-CN")
      })
  },

  // 来过几次：每次的日子、做了什么、完成几项，最近的排前面。
  visitHistory(patientId, limit = 12) {
    this.ensureDayIndex()
    const today = todayKey()
    const rows = []
    for (const { day, entryId } of this.byPatient.get(patientId) || []) {
      const entry = this.state.days[day]?.entries?.find((row) => row.id === entryId)
      if (!entry) continue
      const assessment = assessmentOf(entry.assessment, this.authMode)
      rows.push({
        day,
        ...(assessment ? { assessment } : {}),
        isToday: day === today,
        names: entry.items.map((item) => targetTitle(item.targetId, item.side || null)).join("、"),
        doneCount: entry.items.filter((item) => item.done).length,
        total: entry.items.length,
        // 这一天最后一项完成的时刻（没有完成项就是空）：交班时知道干到几点。
        lastDoneAt: entry.items.reduce((best, item) => {
          if (!item.done || typeof item.completedAt !== "string") return best
          return !best || item.completedAt > best ? item.completedAt : best
        }, null),
      })
    }
    return rows.sort((left, right) => (left.day < right.day ? 1 : -1)).slice(0, limit)
  },

  // 每个病人最近一次出现在哪天。excludeToday 时只看今天以前的，给「照上次的单」用。
  patientLastDays(excludeToday = false) {
    this.ensureDayIndex()
    const today = todayKey()
    const map = new Map()
    for (const [patientId, visits] of this.byPatient) {
      let best = null
      for (const visit of visits) {
        if (excludeToday && visit.day >= today) continue
        if (!best || visit.day > best) best = visit.day
      }
      if (best != null) map.set(patientId, best)
    }
    return map
  },

  // 读侧拿今天：只看不建，免得每个只是开过 App 的日子都在档案里留下一个空天。
  todayRecord() {
    return this.state.days[todayKey()] || { entries: [] }
  },

  // 写侧拿今天：没有就建。
  day() {
    const key = todayKey()
    if (!this.state.days[key]) this.state.days[key] = { entries: [] }
    return this.state.days[key]
  },

  todayList(meId, tags = this.patientTags()) {
    // 跳过「条目还在、病人没了」的孤儿，避免整间屋子 view() 打不开。
    return this.todayRecord()
      .entries.map((entry) => this.entrySummary(entry, meId, tags))
      .filter(Boolean)
  },

  // 我的任务：跨病人把今天所有属于当前员工的项按真实工作顺序摊平。
  // done 项也保留，由前端决定“待办/已完”如何排序；单人房不依赖派工字段。
  myTasks(meId, tags = this.patientTags()) {
    if (!meId) return []
    const solo = this.state.staff.length === 1
    const tasks = []
    let order = 0
    for (const entry of this.todayRecord().entries || []) {
      const patient = this.state.patients.find((item) => item.id === entry.patientId)
      const marks = sanitizeTodayMarks(entry.todayMarks, this.authMode)
      for (const [index, item] of (entry.items || []).entries()) {
        order += 1
        if (!patient) continue
        if (!solo && item.assigneeId !== meId) continue
        const assignee = this.state.staff.find((person) => person.id === item.assigneeId)
        const starter = this.state.staff.find((person) => person.id === item.startedBy)
        const type = equipmentTypeById(item.equipmentTypeId)
        const linkedTargets = Array.isArray(item.linkedTargets) ? structuredClone(item.linkedTargets) : []
        tasks.push({
          ...this.executionState(entry, item),
          // 完成撞单自动重试前用这个比内容：别人改过剂量/手法就不再盲目替用户完成。
          workSig: workSignature(item),
          ...instructionFields(item),
          stepNumber: index + 1,
          stepCount: entry.items.length,
          problem: item.problem || "",
          ...problemViewFields(item),
          bedLabel: entry.bedLabel || "",
          supervisorName: this.state.staff.find((person) => person.id === entry.supervisorId)?.name || "主治",
          itemId: item.id,
          entryId: entry.id,
          entryVersion: entryVersion(entry),
          patientId: patient.id,
          patientName: patient.name,
          // 同名患者靠这两个字段区分：编号原值 + 展示标识（执行卡直接显示）。
          patientCode: patientCodeOf(patient),
          patientTag: tags.get(patient.id) || "",
          note: patient.note || "",
          order,
          targetId: item.targetId,
          targetTitle: targetTitle(item.targetId, item.side || null),
          todayLine: todayMarkLine(findItemTodayMark(marks, item)),
          side: item.side || null,
          technique: item.technique,
          direction: item.direction,
          dose:
            item.dose && typeof item.dose === "object" && !Array.isArray(item.dose)
              ? structuredClone(item.dose)
              : {},
          equipmentTypeId: item.equipmentTypeId || null,
          equipmentTypeName: type?.name || "",
          equipmentUnitId: item.equipmentUnitId || null,
          equipmentUnitName: equipmentUnitName(item.equipmentUnitId),
          equipmentSummary: equipmentSummaryForItem(item),
          exerciseName: exerciseTemplateName(item.exerciseTemplateId),
          parameters:
            item.parameters && typeof item.parameters === "object" && !Array.isArray(item.parameters)
              ? structuredClone(item.parameters)
              : {},
          linkedTargets,
          linkedTargetTitles: linkedTargets.map((link) => targetTitle(link.targetId, link.side || null)).filter(Boolean),
          assigneeId: item.assigneeId || null,
          assigneeName: assignee?.name || "",
          done: Boolean(item.done),
          completedAt: item.completedAt || null,
          startedAt: item.startedAt || null,
          startedBy: item.startedBy || null,
          startedByName: starter?.name || "",
          started: Boolean(item.startedAt && item.startedBy),
        })
      }
    }
    return tasks
  },

  entrySummary(entry, meId, knownTags = null) {
    const patient = this.state.patients.find((item) => item.id === entry.patientId)
    if (!patient) return null
    const tags = knownTags || this.patientTags()
    const done = entry.items.filter((item) => item.done).length
    const marks = sanitizeTodayMarks(entry.todayMarks, this.authMode)
    // 单人治疗室所有活都是「我的」：档案带出来还没派工的项也能行内完成。
    const solo = this.state.staff.length === 1
    const mine = meId ? entry.items.filter((item) => solo || item.assigneeId === meId) : []
    // 设备没开始就不算「下一项可完成」：行内按钮不能提供一个必然被服务端拒绝的动作。
    const inlineCompletable = (item) => {
      if (item.done) return false
      if ((item.technique === "equipment" || item.equipmentTypeId) && !item.startedAt) return false
      return this.executionState(entry, item).canExecute
    }
    const mineNext = mine.find(inlineCompletable) || null
    return {
      id: entry.id,
      patientId: patient.id,
      patientName: patient.name,
      patientCode: patientCodeOf(patient),
      patientTag: tags.get(patient.id) || "",
      conditionIds: [...entry.conditionIds],
      conditionNames: entry.conditionIds.map((conditionId) => this.condition(patient, conditionId)?.name).filter(Boolean),
      doneCount: done,
      total: entry.items.length,
      mineTotal: mine.length,
      mineDone: mine.filter((item) => item.done).length,
      mineNextId: mineNext?.id || null,
      mineNextName: mineNext ? targetTitle(mineNext.targetId, mineNext.side || null) : "",
      // 单人/行内完成也要看到「今天」的一句话和疼痛，不能只在大卡里显示。
      mineNextTodayLine: mineNext ? todayMarkLine(findItemTodayMark(marks, mineNext)) : null,
      mineNextSig: mineNext ? workSignature(mineNext) : null,
      // 吩咐面板换人时按这张单自己的顺序设置初始化，不悄悄把并行单改成顺序执行。
      sequential: Boolean(entry.sequential),
      equipmentCount: entry.items.filter((item) => item.technique === "equipment" || item.equipmentTypeId).length,
      // 来过几天就是第几次：直接从索引数，不用任何人手工记疗程次数。
      visitCount: this.visitCountOf(patient.id),
      version: entryVersion(entry),
      note: patient.note || "",
      needsReview: entry.items.filter((item) => !item.done && item.problem).length,
      // 待处理直达：点「N 项需主治处理」直接落到具体项目卡，不用进了病人页再找。
      firstProblemItemId: entry.items.find((item) => !item.done && item.problem)?.id || null,
    }
  },

  visitCountOf(patientId) {
    this.ensureDayIndex()
    const days = new Set()
    for (const visit of this.byPatient.get(patientId) || []) days.add(visit.day)
    return days.size
  },

  // 主治一眼看谁手里多少活：按人分桶，未派的单独一桶。
  todayByStaff(tags = this.patientTags()) {
    const groups = new Map()
    const bucketOf = (assigneeId) => {
      const person = assigneeId ? this.state.staff.find((row) => row.id === assigneeId) : null
      const key = person?.id || "none"
      if (!groups.has(key)) {
        groups.set(key, { staffId: person?.id || null, name: person?.name || "未派", done: 0, total: 0, minutes: 0, patients: new Map() })
      }
      return groups.get(key)
    }
    for (const entry of this.todayRecord().entries) {
      const patient = this.state.patients.find((item) => item.id === entry.patientId)
      if (!patient) continue
      for (const item of entry.items) {
        const bucket = bucketOf(item.assigneeId)
        bucket.total += 1
        if (item.done) bucket.done += 1
        // 没做完的分钟数顺手累加：主治看「还剩多少活」不用再心算（器械按组次计，不折分钟）。
        else if (Number(item.dose?.minutes) > 0) bucket.minutes += Math.round(item.dose.minutes)
        const row = bucket.patients.get(entry.patientId) || {
          entryId: entry.id,
          patientName: patient.name,
          patientCode: patientCodeOf(patient),
          patientTag: tags.get(patient.id) || "",
          note: patient.note || "",
          done: 0,
          total: 0,
          lastDoneAt: null,
        }
        row.total += 1
        if (item.done) {
          row.done += 1
          // 这位病人最后一项完成的时刻：交班单上印「完于几点」。
          if (typeof item.completedAt === "string" && (!row.lastDoneAt || item.completedAt > row.lastDoneAt)) {
            row.lastDoneAt = item.completedAt
          }
        }
        bucket.patients.set(entry.patientId, row)
      }
    }
    const unassigned = groups.get("none")
    if (unassigned) groups.delete("none")
    const list = [...groups.values()]
    if (unassigned) list.push(unassigned)
    for (const group of list) {
      group.patients = [...group.patients.values()]
      group.open = group.total - group.done
    }
    return list
  },

  // 今日设备视图：按“设备类型 + 具体机台”分桶，但组内保留全局工作顺序。
  // 旧 technique:"equipment" 但没有类型的数据归到 type=null 的“器械”桶，照样可读。
  todayByEquipment(tags = this.patientTags()) {
    // 先为所有设备类型/机台建桶：完全空闲的设备也要在“按设备”里可见。
    const groups = new Map()
    for (const type of EQUIPMENT_TYPES) {
      const units = EQUIPMENT_UNITS.filter((unit) => unit.equipmentTypeId === type.id).sort(
        (left, right) => left.order - right.order,
      )
      const rows = type.requiresUnit ? units : [{ id: null, name: "", order: 0 }]
      for (const unit of rows) {
        const key = `${type.id}:${unit.id || "none"}`
        groups.set(key, {
          key,
          equipmentTypeId: type.id,
          equipmentTypeName: type.name,
          equipmentUnitId: unit.id || null,
          equipmentUnitName: unit.name || "",
          name: [type.name, unit.name].filter(Boolean).join(" · "),
          shared: !type.requiresUnit,
          done: 0,
          total: 0,
          tasks: [],
        })
      }
    }

    let order = 0
    for (const entry of this.todayRecord().entries || []) {
      const patient = this.state.patients.find((item) => item.id === entry.patientId)
      if (!patient) continue
      for (const item of entry.items || []) {
        order += 1
        const type = equipmentTypeById(item.equipmentTypeId)
        const isEquipment = item.technique === "equipment" || Boolean(type)
        if (!isEquipment) continue
        const typeName = type?.name || "器械"
        const unitName = equipmentUnitName(item.equipmentUnitId)
        const key = `${type?.id || "legacy"}:${item.equipmentUnitId || "none"}`
        if (!groups.has(key)) {
          groups.set(key, {
            key,
            equipmentTypeId: type?.id || null,
            equipmentTypeName: typeName,
            equipmentUnitId: typeof item.equipmentUnitId === "string" ? item.equipmentUnitId : null,
            equipmentUnitName: unitName,
            name: [typeName, unitName].filter(Boolean).join(" · "),
            shared: Boolean(type && !type.requiresUnit),
            done: 0,
            total: 0,
            tasks: [],
          })
        }
        const group = groups.get(key)
        const assignee = this.state.staff.find((person) => person.id === item.assigneeId)
        const starter = this.state.staff.find((person) => person.id === item.startedBy)
        const task = {
          order,
          entryId: entry.id,
          itemId: item.id,
          patientId: patient.id,
          patientName: patient.name,
          patientCode: patientCodeOf(patient),
          patientTag: tags.get(patient.id) || "",
          assigneeId: item.assigneeId || null,
          assigneeName: assignee?.name || "",
          done: Boolean(item.done),
          completedAt: item.completedAt || null,
          startedAt: item.startedAt || null,
          startedBy: item.startedBy || null,
          startedByName: starter?.name || "",
          started: Boolean(item.startedAt && item.startedBy),
          equipmentTypeId: type?.id || null,
          equipmentTypeName: typeName,
          equipmentUnitId: typeof item.equipmentUnitId === "string" ? item.equipmentUnitId : null,
          equipmentUnitName: unitName,
          equipmentSummary: equipmentSummaryForItem(item),
          targetTitle: targetTitle(item.targetId, item.side || null),
          linkedTargetTitles: (Array.isArray(item.linkedTargets) ? item.linkedTargets : [])
            .map((link) => targetTitle(link.targetId, link.side || null))
            .filter(Boolean),
        }
        group.tasks.push(task)
        group.total += 1
        if (item.done) group.done += 1
      }
    }

    return [...groups.values()].map((group) => {
      group.tasks.sort((left, right) => left.order - right.order)
      const openTasks = group.tasks.filter((task) => !task.done)
      const activeTask = openTasks.find((task) => task.startedAt) || null
      // 真在用的机台优先展示开始者；没有 started 时仍按队列第一项做软占用提示。
      const currentTask = activeTask || openTasks[0] || null
      return {
        ...group,
        doneCount: group.done,
        openCount: openTasks.length,
        queuedCount: Math.max(0, openTasks.length - 1),
        activeTask,
        currentTask,
        status:
          activeTask
            ? "in_use"
            : group.total === 0
              ? "available"
              : openTasks.length === 0
                ? "done"
                : "occupied",
        items: group.tasks,
      }
    })
  },

  patient(patientId) {
    const patient = this.state.patients.find((item) => item.id === patientId)
    if (!patient) fail(404, "找不到这个病人")
    return patient
  },

  condition(patient, conditionId) {
    return patient.conditions.find((item) => item.id === conditionId) || null
  },

  entryById(entryId) {
    const entry = this.todayRecord().entries.find((item) => item.id === entryId)
    if (entry) return entry
    const today = todayKey()
    for (const [key, day] of Object.entries(this.state.days)) {
      if (key === today) continue
      if (day?.entries?.some((item) => item.id === entryId)) fail(404, "这张单已经过了零点")
    }
    fail(404, "今天没有这张单")
  },

  presentItem(item) {
    const target = targetById(item.targetId)
    const assignee = this.state.staff.find((person) => person.id === item.assigneeId)
    const closer = this.state.staff.find((person) => person.id === item.completedBy)
    const type = equipmentTypeById(item.equipmentTypeId)
    const starter = this.state.staff.find((person) => person.id === item.startedBy)
    const linkedTargets = Array.isArray(item.linkedTargets) ? structuredClone(item.linkedTargets) : []
    return {
      ...item,
      side: item.side || null,
      parameters:
        item.parameters && typeof item.parameters === "object" && !Array.isArray(item.parameters)
          ? structuredClone(item.parameters)
          : {},
      linkedTargets,
      targetName: target?.name || item.targetId,
      targetKind: target?.kind || "muscle",
      equipmentTypeName: type?.name || "",
      equipmentUnitName: equipmentUnitName(item.equipmentUnitId),
      exerciseName: exerciseTemplateName(item.exerciseTemplateId),
      equipmentSummary: equipmentSummaryForItem(item),
      equipmentDoseMode: type?.doseMode || null,
      linkedTargetTitles: linkedTargets.map((link) => targetTitle(link.targetId, link.side || null)).filter(Boolean),
      sideLabel: sideLabel(item.side || null),
      assigneeName: assignee?.name || "",
      completedBy: item.completedBy || null,
      completedAt: item.completedAt || null,
      completedByName: closer?.name || "",
      startedAt: item.startedAt || null,
      startedBy: item.startedBy || null,
      startedByName: starter?.name || "",
      started: Boolean(item.startedAt && item.startedBy),
    }
  },

  entryView(deviceId, entryId) {
    this.requireStaff(deviceId)
    const entry = this.entryById(entryId)
    const patient = this.patient(entry.patientId)
    const lastAssignee = this.state.staff.find((person) => person.id === patient.lastAssigneeId) || null
    const assessment = assessmentOf(entry.assessment, this.authMode)
    const tags = this.patientTags()
    const diverged = this.diverged(entry)
    return {
      ...this.view(deviceId, { tags }),
      entry: {
        id: entry.id,
        patientId: patient.id,
        patientName: patient.name,
        patientCode: patientCodeOf(patient),
        patientTag: tags.get(patient.id) || "",
        archived: Boolean(patient.archived),
        note: patient.note || "",
        lastAssigneeId: lastAssignee?.id || null,
        lastAssigneeName: lastAssignee?.name || "",
        conditionIds: entry.conditionIds,
        conditions: patient.conditions.map((condition) => ({
          id: condition.id,
          name: condition.name,
          chiefSiteId: condition.chiefSiteId,
          chiefSide: condition.chiefSide || null,
          fresh: condition.fresh,
          items: condition.items,
        })),
        chiefSiteId: entry.chiefSiteId,
        chiefSide: entry.chiefSide || null,
        focusConditionId: entry.focusConditionId,
        history: this.visitHistory(patient.id),
        ...(assessment ? { assessment } : {}),
        diverged,
        // 离开时问不问「记回病症」：改过、且这轮还没答过才问。
        leaveAsk: diverged && !entry.divergedAcked,
        version: entryVersion(entry),
        todayMarks: sanitizeTodayMarks(entry.todayMarks, this.authMode),
        items: entry.items.map((item) => ({ ...this.presentItem(item), ...this.executionState(entry, item), workSig: workSignature(item) })),
        sequential: Boolean(entry.sequential),
        bedLabel: entry.bedLabel || "",
        supervisorId: entry.supervisorId || null,
      },
    }
  },

  diverged(entry) {
    const patient = this.patient(entry.patientId)
    return entry.conditionIds.some((conditionId) => {
      const condition = this.condition(patient, conditionId)
      if (!condition || condition.fresh) return false
      if (Boolean(condition.sequential) !== Boolean(entry.sequential)) return true
      if (
        entry.conditionIds.length === 1 &&
        (condition.chiefSiteId !== entry.chiefSiteId || (condition.chiefSide || null) !== (entry.chiefSide || null))
      ) {
        return true
      }
      const saved = condition.items.map(workSignature)
      const current = entry.items.filter((item) => item.conditionId === conditionId).map(workSignature)
      return JSON.stringify(saved) !== JSON.stringify(current)
    })
  },
}
