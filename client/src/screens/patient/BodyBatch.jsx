import { useState } from "react"
import { DIRECTIONS, TARGETS, TECHNIQUES, allowsWork, hasSides, targetTitle, techniqueLabel } from "@shared/catalog.js"
import { markKey } from "@shared/body-marks.js"
import { Icon } from "../../components/Icon.jsx"

export function SpotPicker({ onPick, workOnly = false, disabled }) {
  return (
    <select
      aria-label="按名称选部位" value="" disabled={disabled}
      onChange={(event) => {
        const [id, side] = event.target.value.split(":")
        if (id) onPick(id, side === "mid" ? null : side)
      }}
    >
      <option value="" disabled>按名称选</option>
      {TARGETS.filter((target) => !workOnly || allowsWork(target)).flatMap((target) =>
        (hasSides(target) ? ["left", "right"] : [null]).map((side) => {
          const key = markKey(target.id, side)
          return <option key={key} value={key}>{targetTitle(target.id, side)}</option>
        }),
      )}
    </select>
  )
}

export function batchKey(row) {
  return row.itemId || markKey(row.targetId, row.side)
}

export function batchAvailable(row) {
  return !row.problem && !row.done && !row.startedAt && !row.equipmentTypeId && row.technique !== "equipment"
}

export function BodyBatch({ entry, staff, selection, pending, onToggle, onPick, onReset, onSubmit }) {
  const [technique, setTechnique] = useState("")
  const [direction, setDirection] = useState("")
  const [minutes, setMinutes] = useState("")
  const [assigneeId, setAssigneeId] = useState("")
  const [showItems, setShowItems] = useState(false)
  const picks = selection.targets
  const changed = picks.length > 0 && selection.version !== entry.version
  const added = picks.filter((row) => !row.itemId).length
  const existing = picks.length - added
  const selectedIds = new Set(picks.map((row) => row.itemId))
  const choosingExisting = showItems && entry.items.some(batchAvailable)
  const canSubmit = !pending && !changed && !choosingExisting && picks.length > 0 && (added || technique || direction || minutes || assigneeId)
  return (
    <form className="body-batch" onSubmit={(event) => {
      event.preventDefault()
      if (!canSubmit) return
      onSubmit({
        expectedVersion: selection.version, targets: picks,
        technique: technique || undefined, direction: direction || undefined,
        minutes: minutes ? Number(minutes) : undefined, assigneeId: assigneeId || undefined,
      })
    }}>
      <div className="body-batch-heading">
        <strong>{picks.length ? `已选 ${picks.length} 项` : "点选肌肉"}</strong>
        {entry.items.some(batchAvailable) ? (
          <button type="button" disabled={pending || changed} aria-expanded={choosingExisting}
            onClick={() => setShowItems(!showItems)}>{choosingExisting ? "收起清单" : "已有项目"}</button>
        ) : null}
        <SpotPicker onPick={onPick} workOnly disabled={pending || changed} />
      </div>
      {changed ? (
        <div className="error" role="alert">清单已更新，请核对后重新点选。<button type="button" onClick={onReset}>重新选择</button></div>
      ) : null}
      {choosingExisting ? (
        <div className="body-batch-existing">
          {entry.items.map((item, i) => batchAvailable(item) ? (
            <button type="button" key={item.id} aria-pressed={selectedIds.has(item.id)} disabled={pending || changed}
              onClick={() => { onToggle({ itemId: item.id, targetId: item.targetId, side: item.side }); setShowItems(false) }}>
              {`${i + 1}. ${targetTitle(item.targetId, item.side)} · ${techniqueLabel(item.technique)} ${item.dose.minutes} 分钟 · ${item.assigneeName || "未派"}`}
            </button>
          ) : null)}
        </div>
      ) : picks.length ? (
        <>
          <div className="body-batch-picks">
            {picks.map((row) => (
              <button type="button" key={batchKey(row)} onClick={() => onToggle(row)} disabled={pending || changed}>
                {row.itemId ? `第${entry.items.findIndex((x) => x.id === row.itemId) + 1}项 ` : null}
                {targetTitle(row.targetId, row.side)} <Icon name="close" size={14} />
              </button>
            ))}
          </div>
          <div className="body-batch-fields">
            <label>手法
              <select aria-label="手法" value={technique || (existing ? "" : "massage")} disabled={pending} onChange={(e) => setTechnique(e.target.value)}>
                {existing ? <option value="">不修改</option> : null}
                {TECHNIQUES.filter((t) => t.id !== "equipment").map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
              </select>
            </label>
            <label>方向
              <select aria-label="方向" value={direction || (existing ? "" : "along")} disabled={pending} onChange={(e) => setDirection(e.target.value)}>
                {existing ? <option value="">不修改</option> : null}
                {DIRECTIONS.map((d) => <option key={d.id} value={d.id}>{d.label}</option>)}
              </select>
            </label>
            <label>每项分钟
              <input type="number" inputMode="numeric" min="1" max="240" step="1" value={minutes} placeholder={existing ? "不修改" : "8"}
                disabled={pending} onChange={(e) => setMinutes(e.target.value)} />
            </label>
          </div>
          {added > 0 && existing > 0 ? (
            <p className="body-batch-note">未指定时，原项不变。新项默认按摩、沿肌纤维、8 分钟，派给自己。</p>
          ) : null}
          <div className="body-batch-commit">
            {staff.length > 1 ? (
              <select aria-label="批量派给" value={assigneeId} disabled={pending} onChange={(e) => setAssigneeId(e.target.value)}>
                <option value="">{existing ? "保留原派工" : "派给自己"}</option>
                {staff.map((person) => <option key={person.id} value={person.id}>派给 {person.name}</option>)}
              </select>
            ) : null}
            <button className="primary" type="submit" disabled={!canSubmit}>
              {pending ? "保存中…" : staff.length > 1 ? "确认派工" : "确认安排"}
            </button>
          </div>
        </>
      ) : <p>在人体上连续点选，再点一次可取消。选好后统一设置手法和执行人。</p>}
    </form>
  )
}
