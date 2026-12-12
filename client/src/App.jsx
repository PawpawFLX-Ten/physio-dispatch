import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { targetTitle, targetById } from "@shared/catalog.js"
import { CONDITIONS, conditionSpots, taskKey, taskLabel } from "@shared/body-tasks.js"
import { useBodyTasks } from "./hooks/useBodyTasks.js"
import { useBackLayer } from "./back-layer.js"
import { ErrorBoundary } from "./ErrorBoundary.jsx"
import { Icon } from "./components/Icon.jsx"
import { ConditionPicker, Sides, TargetPicker, TaskEditor } from "./screens/TaskSheets.jsx"
import { StretchPanel } from "./screens/StretchPanel.jsx"
import { MOVEMENTS } from "./screens/body/movements.js"
import { taskView } from "./screens/body/presentation.js"

const BodyStage = lazy(() => import("./screens/BodyStage.jsx").then(({ BodyStage }) => ({ default: BodyStage })))
const EMPTY = []

// 仅在选中位置改变或重排时跟随；勾选其他任务不把正在看的列表拉回去。
function useRevealSelection(items, selected) {
  const list = useRef(null)
  const index = items.findIndex((item) => taskKey(item) === selected)
  useEffect(() => {
    list.current?.children[index]?.scrollIntoView({ block: "nearest" })
  }, [selected, index])
  return list
}

function TaskList({ items, selected, saving, undo, onSearch, onSelect, onEdit, onToggle, onClear }) {
  const list = useRevealSelection(items, selected)
  return (
    <section className="panel task-panel" aria-label="任务清单">
      <div className="panel-head">
        <h2>任务清单</h2>
        {!!items.length && <span className="task-count">{items.filter((item) => item.done).length}/{items.length}</span>}
        <div className="panel-tools">
          {saving && <span className="saving" role="status">保存中</span>}
          {undo && <button className="tool-button" aria-label="撤销" title="撤销" onClick={undo}><Icon name="undo" size={18} /></button>}
          {!!items.length && <button className="tool-button" aria-label="清空任务" title="清空任务" onClick={onClear}><Icon name="trash" size={18} /></button>}
          <button className="tool-button add-task" onClick={onSearch}><Icon name="search" size={17} /> 按名称添加</button>
        </div>
      </div>
      {items.length ? (
        <ol className="task-list" ref={list}>
          {items.map((item, index) => {
            const key = taskKey(item)
            const title = targetTitle(item.targetId, item.side)
            const from = CONDITIONS.find((entry) => entry.id === item.conditionId)
            return (
              <li className={`task-row${item.done ? " done" : ""}`} key={key} aria-current={selected === key}>
                <button className="select-task" onClick={() => onSelect(item)} aria-label={`定位${title}`}>
                  <span className="task-number">{index + 1}</span>
                  <span className="task-text">
                    <strong>{title}</strong>
                    <small>{taskLabel(item)}{from && ` · ${from.name}`}</small>
                  </span>
                </button>
                <button className="tool-button" aria-label={`编辑${title}`} onClick={() => onEdit(item)}><Icon name="edit" size={18} /></button>
                <button className="tool-button" aria-label={`${item.done ? "取消完成" : "完成"}${title}`} onClick={() => onToggle(item)}>
                  <span className="task-check">{item.done && <Icon name="check" size={16} />}</span>
                </button>
              </li>
            )
          })}
        </ol>
      ) : (
        <div className="empty-tasks">
          <strong>点人体，添加第一项任务</strong>
          <span>拖动旋转 · 双指缩放</span>
        </div>
      )}
    </section>
  )
}

function ConditionPanel({ spots, items, selected, onSelect, onAdd, ready }) {
  const list = useRevealSelection(spots, selected)
  return (
    <section className="panel condition-panel">
      <div className="panel-head">
        <h2>相关部位 · {spots.length}</h2>
        <small>解剖关联，不作诊断</small>
      </div>
      <div className="condition-rows" ref={list}>
        {spots.map((spot, i) => {
          const key = taskKey(spot)
          const title = targetTitle(spot.targetId, spot.side)
          const added = items.some((item) => taskKey(item) === key)
          return (
            <div key={key} className="task-row" aria-current={selected === key}>
              <button type="button" className="select-task" aria-label={`定位${title}`} onClick={() => onSelect(key)}>
                <span className="task-number">{String.fromCharCode(65 + i)}</span>
                <span className="task-text"><strong>{title}</strong><small>{spot.detail}</small></span>
              </button>
              <button type="button" className={`tool-button${added ? " added" : ""}`} disabled={!ready || added}
                aria-label={`${added ? "已添加" : "添加"}${title}任务`} onClick={() => onAdd(spot)}>
                <Icon name={added ? "check" : "add"} size={16} /> {added ? "已添加" : "任务"}
              </button>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function useSystemTheme() {
  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)")
    const apply = () => {
      document.documentElement.dataset.theme = media.matches ? "dark" : "light"
      document.querySelector('meta[name="theme-color"]').content = media.matches ? "#192436" : "#ffffff"
    }
    apply()
    media.addEventListener("change", apply)
    return () => media.removeEventListener("change", apply)
  }, [])
}

export default function App() {
  useSystemTheme()
  const { board, commit, saving, undo, error, live, retry } = useBodyTasks()
  const items = board?.items ?? EMPTY
  const [sheet, setSheet] = useState(null)
  const [tool, setTool] = useState(null)
  const [side, setSide] = useState("left")
  const [selection, setSelection] = useState(null)
  const [focus, setFocus] = useState(null)
  const [taskPose, setTaskPose] = useState(null)
  const rig = useRef(null)
  const animate = useCallback((amount) => rig.current?.animate(amount), [])
  const condition = tool?.condition
  const movement = tool?.movement
  const selected = items.find((item) => taskKey(item) === selection)
  const spots = useMemo(() => condition ? conditionSpots(condition, side) : EMPTY, [condition, side])
  const pose = useMemo(() => {
    if (!tool) return taskPose
    const view = (condition || movement).view
    const sign = side === "left" ? 1 : -1
    return { ...view, yaw: view.yaw * sign, x: sign * (view.x ?? (movement?.arm ? .23 : .08)) }
  }, [condition, movement, tool, side, taskPose])
  function explore(next) {
    setFocus(null)
    setSheet(null)
    setTool(next)
  }
  function closeTool() {
    setTool(null)
    setTaskPose(selected ? taskView(selected) : null)
  }
  useBackLayer(Boolean(tool), closeTool)

  function locate(item) {
    setSelection(taskKey(item))
    if (item.side) setSide(item.side)
    setTaskPose(taskView(item))
  }
  function add(spot, { fromModel = false, type = "mark", source = null } = {}) {
    if (!board) return
    const key = taskKey(spot)
    const found = items.find((item) => taskKey(item) === key)
    setSheet(null)
    if (found) {
      if (fromModel) setSheet({ edit: found })
      else locate(found)
    } else {
      const item = { targetId: spot.targetId, side: spot.side, technique: type, done: false, seconds: null, conditionId: source }
      commit([...items, item])
      if (!fromModel && !source) locate(item)
    }
    if (spot.side) setSide(spot.side)
    setSelection(key)
  }
  function pick(targetId, pickedSide) {
    if (condition) setFocus(taskKey({ targetId, side: pickedSide }))
    else add({ targetId, side: pickedSide }, { fromModel: true })
  }
  function edit(item, index) {
    const next = items.filter((row) => taskKey(row) !== taskKey(item))
    next.splice(index, 0, item)
    if (JSON.stringify(next) !== JSON.stringify(items)) commit(next)
    locate(item)
    setSheet(null)
  }
  const motionTarget = movement && { targetId: movement.targetId, side }
  const preview = MOVEMENTS.find((entry) => entry.targetId === sheet?.edit?.targetId)
  const demo = board?.authMode === "public-demo"
  const mode = condition ? "condition" : movement ? "motion" : "tasks"
  return (
    <main className={`workspace mode-${mode}${!items.length ? " is-empty" : ""}`}>
      {demo && <aside className="public-demo-banner">公开演示 · 所有人可查看和修改，仅限虚构数据</aside>}
      <header className="workspace-header">
        {!tool ? (
          <>
            <h1>人体任务图</h1>
            <button className="tool-button" onClick={() => setSheet("conditions")}><Icon name="book" size={18} />常见病症</button>
            <button className="tool-button" onClick={() => {
              const current = MOVEMENTS.find((entry) => entry.targetId === selected?.targetId)
              if (current) setSide(selected.side)
              explore({ movement: current || MOVEMENTS[0] })
            }}><Icon name="play" size={18} />牵伸演示</button>
          </>
        ) : (
          <>
            <button type="button" className="tool-button back" onClick={closeTool} aria-label="返回任务"><Icon name="back" />任务</button>
            <label className="topic">
              <strong>{condition?.name.split("（")[0] ?? targetById(movement.targetId).name}</strong><Icon name="down" size={16} />
              {condition ? (
                <select aria-label="常见病症" value={condition.id} onChange={(e) => explore({ condition: CONDITIONS.find((row) => row.id === e.target.value) })}>
                  {CONDITIONS.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
              ) : (
                <select aria-label="牵伸部位" value={movement.targetId} onChange={(e) => explore({ movement: MOVEMENTS.find((row) => row.targetId === e.target.value) })}>
                  {MOVEMENTS.map((row) => <option key={row.targetId} value={row.targetId}>{targetById(row.targetId).name}</option>)}
                </select>
              )}
            </label>
            <Sides side={side} onChange={(value) => { setSide(value); setFocus(null) }} />
          </>
        )}
      </header>
      {(error || !live) && (
        <div role="alert" className="connection">
          {error || "实时连接中断，正在重连"}
          <button className="tool-button" onClick={retry}>重新读取</button>
        </div>
      )}
      <div className="workspace-content">
        <ErrorBoundary fallback={({ retry }) => (
          <div className="stage-message">人体暂时不可用，可按名称添加任务<button className="secondary" onClick={retry}>重试</button></div>
        )}>
          <Suspense fallback={<div className="stage-message">正在打开人体…</div>}>
            <BodyStage ref={rig} items={condition ? spots : items} mapping={Boolean(condition)}
              selected={condition ? focus : selection} pose={pose} onPick={pick} movement={movement} side={side} />
          </Suspense>
        </ErrorBoundary>
        {movement ? (
          <StretchPanel key={taskKey(motionTarget)} movement={movement} side={side} onAmount={animate} ready={Boolean(board)}
            existing={items.some((item) => taskKey(item) === taskKey(motionTarget))}
            onAdd={() => { closeTool(); add(motionTarget, { type: "stretch" }) }} />
        ) : condition ? (
          <ConditionPanel key={condition.id} spots={spots} items={items} selected={focus} onSelect={setFocus} ready={Boolean(board)}
            onAdd={(spot) => { add(spot, { source: condition.id }); setFocus(taskKey(spot)) }} />
        ) : !board ? (
          <div className="panel empty-tasks">{error ? "暂时无法读取任务" : "正在读取任务…"}</div>
        ) : (
          <TaskList items={items} selected={selection} saving={saving} undo={undo} onSearch={() => setSheet("search")}
            onSelect={locate} onEdit={(item) => setSheet({ edit: item })}
            onToggle={(item) => commit(items.map((row) => row === item ? { ...row, done: !row.done } : row))}
            onClear={() => { if (window.confirm(`清空全部 ${items.length} 项任务？其他设备也会同步清空。`)) commit([]) }} />
        )}
      </div>
      {sheet === "conditions" && <ConditionPicker onPick={(entry) => explore({ condition: entry })} onClose={() => setSheet(null)} />}
      {sheet === "search" && <TargetPicker items={items} initialSide={side} onPick={add} onClose={() => setSheet(null)} />}
      {sheet?.edit && (
        <TaskEditor item={sheet.edit} items={items} onClose={() => setSheet(null)} onSave={edit}
          onRemove={() => { commit(items.filter((row) => taskKey(row) !== taskKey(sheet.edit))); setSheet(null) }}
          onPreview={preview && (() => { setSide(sheet.edit.side); explore({ movement: preview }) })} />
      )}
    </main>
  )
}
