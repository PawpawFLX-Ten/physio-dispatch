// 左滑删除后的撤销快照：把一项完整存下来，插回时派工、完成状态和设备字段都原样回来。
// 设备字段必须一起带：设备类型/机台/动作模板/参数/关联目标丢任何一个，撤销后就不是原来那项。
import { instructionFields } from "./workflow.js"
import { problemViewFields } from "./body-notes.js"

export function itemSnapshot(item) {
  return {
    ...instructionFields(item),
    id: item.id,
    conditionId: item.conditionId,
    sourceItemId: item.sourceItemId ?? null,
    targetId: item.targetId,
    side: item.side || null,
    technique: item.technique,
    direction: item.direction,
    dose: item.dose == null ? item.dose : structuredClone(item.dose),
    equipmentTypeId: item.equipmentTypeId || null,
    equipmentUnitId: item.equipmentUnitId || null,
    exerciseTemplateId: item.exerciseTemplateId || null,
    parameters:
      item.parameters && typeof item.parameters === "object" && !Array.isArray(item.parameters)
        ? structuredClone(item.parameters)
        : {},
    linkedTargets: Array.isArray(item.linkedTargets) ? structuredClone(item.linkedTargets) : [],
    assigneeId: item.assigneeId || null,
    done: Boolean(item.done),
    completedBy: item.completedBy || null,
    completedAt: item.completedAt || null,
    problem: item.problem || "",
    ...problemViewFields(item),
    problemBy: item.problemBy || null,
  }
}
