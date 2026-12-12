import { useRef, useState } from "react"
import { TARGETS, hasSides, targetTitle } from "@shared/catalog.js"
import { CONDITIONS, TASK_TYPES, taskKey } from "@shared/body-tasks.js"
import { AccessibleSheet } from "../components/AccessibleSheet.jsx"
import { Icon } from "../components/Icon.jsx"
import { useBackLayer } from "../back-layer.js"
import { matchesInitials } from "../pinyin.js"

export function Sides({ side, onChange }) {
  return (
    <div className="side-switch" role="group" aria-label="身体侧别">
      {["left", "right"].map((value, i) => (
        <button key={value} type="button" aria-pressed={side === value} onClick={() => onChange(value)}>
          {i === 0 ? "左侧" : "右侧"}
        </button>
      ))}
    </div>
  )
}

function Sheet({ title, onClose, children }) {
  useBackLayer(true, onClose)
  return (
    <AccessibleSheet title={title} onClose={onClose} backdropClassName="task-backdrop" className="task-sheet">
      <button type="button" className="tool-button close-sheet" aria-label="关闭" onClick={onClose}><Icon name="close" /></button>
      {children}
    </AccessibleSheet>
  )
}

export function TargetPicker({ initialSide, items, onPick, onClose }) {
  const [query, setQuery] = useState("")
  const [side, setSide] = useState(initialSide)
  const results = TARGETS.filter(({ name }) => matchesInitials(query, name))
  return (
    <Sheet title="按名称添加" onClose={onClose}>
      <div className="target-search">
        <input type="search" aria-label="搜索部位" placeholder="部位或拼音首字母" value={query}
          onChange={(event) => setQuery(event.target.value)} />
        <Sides side={side} onChange={setSide} />
      </div>
      <div className="picker-list">
        {results.map((target) => {
          const spot = { targetId: target.id, side: hasSides(target) ? side : null }
          const index = items.findIndex((item) => taskKey(item) === taskKey(spot))
          return (
            <button type="button" key={target.id} onClick={() => onPick(spot)}>
              {targetTitle(spot.targetId, spot.side)}
              {index >= 0 ? <small>任务 {index + 1}</small> : <Icon name="add" size={18} />}
            </button>
          )
        })}
        {!results.length && <p className="muted">没有匹配的部位</p>}
      </div>
    </Sheet>
  )
}

export function ConditionPicker({ onPick, onClose }) {
  return (
    <Sheet title="常见病症" onClose={onClose}>
      <p className="muted">选择一个主题，查看相关部位在人体上的位置。</p>
      <div className="picker-list">
        {CONDITIONS.map((condition) => (
          <button type="button" key={condition.id} onClick={() => onPick(condition)}>
            {condition.name} <Icon name="next" size={17} />
          </button>
        ))}
      </div>
    </Sheet>
  )
}

export function TaskEditor({ item, items, onClose, onSave, onRemove, onPreview }) {
  const [technique, setTechnique] = useState(item.technique)
  const [unit, setUnit] = useState((item.seconds && item.seconds % 60) || (!item.seconds && item.technique === "stretch") ? 1 : 60)
  const [value, setValue] = useState(item.seconds ? String(item.seconds / unit) : "")
  const index = items.findIndex((row) => taskKey(row) === taskKey(item))
  const [position, setPosition] = useState(index)
  // 旧草稿里的顺序也必须仍然有效，不能在对端重排后用旧位置覆盖。
  const initial = useRef(JSON.stringify(items))
  const changed = initial.current !== JSON.stringify(items)
  const seconds = value ? Number(value) * unit : null
  const edited = technique !== item.technique || seconds !== item.seconds || position !== index
  const title = targetTitle(item.targetId, item.side)
  return (
    <Sheet title={title} onClose={onClose}>
      {changed ? <p className="error" role="alert">任务已被修改或删除，请关闭后重新打开。</p> : (
        <form className="editor" onSubmit={(event) => {
          event.preventDefault()
          onSave({ ...item, technique, seconds }, position)
        }}>
          <fieldset>
            <legend>任务类型</legend>
            <div className="task-types">
              {TASK_TYPES.map((type) => (
                <button type="button" key={type.id} aria-pressed={technique === type.id} onClick={() => {
                  setTechnique(type.id)
                  if (!value) setUnit(type.id === "stretch" ? 1 : 60)
                }}>{type.label}</button>
              ))}
            </div>
          </fieldset>
          <div className="edit-row">
            <label htmlFor="duration">时长</label>
            <input id="duration" type="number" inputMode="numeric" placeholder="可不填" min="1" max={7200 / unit}
              value={value} onChange={(e) => setValue(e.target.value)} />
            <select aria-label="时长单位" value={unit} onChange={(e) => setUnit(Number(e.target.value))}>
              <option value={60}>分钟</option><option value={1}>秒</option>
            </select>
          </div>
          {items.length > 1 && (
            <div className="edit-row">
              <span>顺序</span>
              <button type="button" className="tool-button" disabled={!position} aria-label="上移" onClick={() => setPosition(position - 1)}><Icon name="up" /></button>
              <span>第 {position + 1} 项</span>
              <button type="button" className="tool-button" disabled={position >= items.length - 1} aria-label="下移" onClick={() => setPosition(position + 1)}><Icon name="moveDown" /></button>
            </div>
          )}
          {onPreview && (
            <button className="tool-button preview-link" type="button" onClick={(event) => {
              if (edited) {
                if (!event.currentTarget.form.reportValidity()) return
                onSave({ ...item, technique, seconds }, position)
              }
              onPreview(technique)
            }}><Icon name="play" /> {edited ? "保存并查看肌肉演示" : "查看肌肉演示"}</button>
          )}
          <div className="editor-actions">
            <button type="button" className="tool-button danger" onClick={onRemove}><Icon name="trash" size={17} /> 删除</button>
            <button className="primary" type="submit">保存任务</button>
          </div>
        </form>
      )}
    </Sheet>
  )
}
