import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react"
import { targetTitle } from "@shared/catalog.js"
import { CONDITIONS, conditionSpots, taskKey, taskLabel } from "@shared/body-tasks.js"
import { useBodyTasks } from "./hooks/useBodyTasks.js"
import { useBackLayer } from "./back-layer.js"
import { ErrorBoundary } from "./ErrorBoundary.jsx"
import { Icon } from "./components/Icon.jsx"
import { ConditionPicker, Sides, TargetPicker, TaskEditor } from "./screens/TaskSheets.jsx"
import { MuscleMenu } from "./screens/MuscleMenu.jsx"
import { StretchPanel } from "./screens/StretchPanel.jsx"
import { CHAINS, chainMotion } from "./screens/body/chains.js"
import { MUSCLES, motionFor, motionName, muscleFor } from "./screens/body/movements.js"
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
        <h2 aria-label="任务清单">任务</h2>
        {!!items.length && <span className="task-count">{items.filter((item) => item.done).length}/{items.length}</span>}
        <div className="panel-tools">
          {saving && <span className="saving" role="status">保存中</span>}
          {undo && <button className="tool-button" aria-label="撤销" title="撤销" onClick={undo}><Icon name="undo" size={18} /></button>}
          {!!items.length && <button className="tool-button" aria-label="清空任务" title="清空任务" onClick={onClear}><Icon name="trash" size={18} /></button>}
          <button className="tool-button add-task" aria-label="按名称添加" onClick={onSearch}><Icon name="search" size={17} /> 找部位</button>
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
        <div className="empty-tasks">轻点肌肉选择 · 长按看深层</div>
      )}
    </section>
  )
}

function ConditionPanel({ spots, items, selected, onSelect, onAdd, ready }) {
  const list = useRevealSelection(spots, selected)
  return (
    <section className="panel condition-panel">
      <div className="panel-head">
        <h2>相关部位</h2>
        <small>仅示解剖关联</small>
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
                <Icon name={added ? "check" : "add"} size={19} />
              </button>
            </div>
          )
        })}
      </div>
    </section>
  )
}

function sideView(view, side) {
  const sign = side === "left" ? 1 : -1
  return { ...view, yaw: view.yaw * sign, x: sign * (view.x ?? .08) }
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
  const [quick, setQuick] = useState(null)
  const [condition, setCondition] = useState(null)
  const [movement, setMovement] = useState(null)
  const [side, setSide] = useState("left")
  const [selection, setSelection] = useState(null)
  const [focus, setFocus] = useState(null)
  const [taskPose, setTaskPose] = useState(null)
  const rig = useRef(null)
  const player = useRef(null)
  const animate = useCallback((amount, returning) => rig.current?.animate(amount, returning), [])
  const selected = items.find((item) => taskKey(item) === selection)
  const quickItem = quick && items.find((item) => taskKey(item) === taskKey(quick))
  const spots = useMemo(() => condition ? conditionSpots(condition, side) : EMPTY, [condition, side])
  const mapPose = useMemo(() => condition && sideView(condition.view, side), [condition, side])
  const view = movement?.action.view
  const yaw = movement?.yaw
  const activeSide = movement?.chain ? "left" : movement?.side ?? side
  const motionPose = useMemo(() => view && sideView({ ...view, yaw }, activeSide), [view, yaw, activeSide])
  const dismiss = useCallback(() => setQuick(null), [])
  function showCondition(next) {
    setFocus(null)
    setSheet(null)
    setCondition(next)
  }
  function closeCondition() {
    setCondition(null)
    setTaskPose(selected ? taskView(selected) : null)
  }
  function preview(spot, direction = "lengthen") {
    dismiss()
    setSheet(null)
    setMovement(motionFor(muscleFor(spot.targetId), spot.side || activeSide, direction, movement?.action.id, movement?.linked))
  }
  function showChain(action, focus) {
    dismiss()
    setMovement(chainMotion(action, focus))
  }
  function updateMotion(change) {
    if (movement.chain) return showChain(movement.action, change.focus)
    const { targetId, side, direction, actionId, linked } = { ...movement, actionId: movement.action.id, ...change }
    setMovement(motionFor(targetId, side, direction, actionId, linked))
  }
  useBackLayer(Boolean(condition), closeCondition)
  useBackLayer(Boolean(movement), () => setMovement(null))

  function locate(item) {
    setSelection(taskKey(item))
    if (item.side) setSide(item.side)
    setTaskPose(taskView(item))
  }
  function add(spot, { type = "mark", source = null, stay = false } = {}) {
    if (!board) return
    const key = taskKey(spot)
    const found = items.find((item) => taskKey(item) === key)
    setSheet(null)
    if (!found) {
      const item = { targetId: spot.targetId, side: spot.side, technique: type, done: false, seconds: null, conditionId: source }
      commit([...items, item])
    }
    if (!stay) locate(spot)
    else setSelection(key)
  }
  function pick(spot) {
    if (condition && !movement) setFocus(taskKey(spot))
    setQuick(spot)
  }
  function choose(type) {
    dismiss()
    if (quick.side && !condition) setSide(quick.side)
    if (movement) {
      setMovement(null)
      setCondition(null)
    }
    if (quickItem) {
      if (quickItem.technique !== type) commit(items.map((row) => row === quickItem ? { ...row, technique: type } : row))
      if (movement) locate(quickItem)
      else setSelection(taskKey(quickItem))
    } else {
      add(quick, { type, source: condition && !movement ? condition.id : null, stay: !movement })
    }
  }
  function remove(item) {
    commit(items.filter((row) => taskKey(row) !== taskKey(item)))
    dismiss()
    setSheet(null)
    if (taskKey(item) === selection) setSelection(null)
  }
  function edit(item, index) {
    const next = items.filter((row) => taskKey(row) !== taskKey(item))
    next.splice(index, 0, item)
    if (JSON.stringify(next) !== JSON.stringify(items)) commit(next)
    if (!condition && !movement) locate(item)
    setSheet(null)
  }
  const demo = board?.authMode === "public-demo"
  const mode = movement ? "motion" : condition ? "condition" : "tasks"
  const fromMap = movement && condition
  return (
    <main className={`workspace mode-${mode}${!items.length ? " is-empty" : ""}`}>
      {demo && <aside className="public-demo-banner">公开演示 · 共享可编辑，仅用虚构数据</aside>}
      <header className="workspace-header">
        {!condition && !movement ? (
          <>
            <h1>人体任务图</h1>
            <button className="tool-button" aria-label="常见病症" onClick={() => setSheet("conditions")}><Icon name="book" size={18} />病症</button>
            <button className="tool-button" aria-label="肌肉演示" onClick={() => preview(selected || { targetId: "quad" },
              selected?.technique === "exercise" ? "shorten" : "lengthen")}><Icon name="play" size={18} />肌肉</button>
            <button className="tool-button" onClick={() => showChain(CHAINS[0])}><Icon name="chain" size={18} />全身联动</button>
          </>
        ) : movement?.chain ? (
          <>
            <button className="tool-button back" aria-label={fromMap ? "返回病症" : "返回任务"} onClick={() => setMovement(null)}>
              <Icon name="back" />{fromMap ? "病症" : "任务"}
            </button>
            <div className="side-switch chain-switch" role="group" aria-label="全身联动">
              {CHAINS.map((action) => (
                <button key={action.id} aria-pressed={movement.action === action} onClick={() => showChain(action)}>{action.name}</button>
              ))}
            </div>
          </>
        ) : (
          <>
            <button type="button" className="tool-button back" onClick={movement ? () => setMovement(null) : closeCondition}
              aria-label={fromMap ? "返回病症" : "返回任务"}><Icon name="back" />{fromMap ? "病症" : "任务"}</button>
            <label className="topic">
              <strong>{movement ? motionName(movement.targetId) : condition.name.split("（")[0]}</strong><Icon name="down" size={16} />
              {movement ? (
                <select aria-label="演示肌肉" value={movement.targetId} onChange={(e) => updateMotion({ targetId: e.target.value, actionId: null })}>
                  {MUSCLES.map(({ id }) => <option key={id} value={id}>{motionName(id)}</option>)}
                </select>
              ) : (
                <select aria-label="常见病症" value={condition.id} onChange={(e) => showCondition(CONDITIONS.find((row) => row.id === e.target.value))}>
                  {CONDITIONS.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
                </select>
              )}
            </label>
            <Sides side={activeSide} onChange={(value) => {
              if (movement) updateMotion({ side: value })
              else { setSide(value); setFocus(null) }
            }} />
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
              selected={quick ? taskKey(quick) : condition ? focus : selected && selection} pose={motionPose || mapPose || taskPose}
              onPick={pick} movement={movement} player={player}>
              {quick && <MuscleMenu spot={quick} item={quickItem} ready={Boolean(board)} onClose={dismiss}
                onChoose={choose} onMotion={(direction) => preview(quick, direction)}
                onPeel={() => { rig.current.peel(quick); dismiss() }} onChain={movement?.chain ? null : showChain}
                onEdit={() => { dismiss(); setSheet({ edit: quickItem }) }} onDelete={() => remove(quickItem)} />}
            </BodyStage>
          </Suspense>
        </ErrorBoundary>
        {movement ? (
          <StretchPanel key={movement.key} ref={player} movement={movement} onChange={updateMotion} onAmount={animate} ready={Boolean(board)}
            suspended={Boolean(quick || sheet)} existing={items.some((item) => taskKey(item) === taskKey(movement))}
            onAdd={() => {
              setMovement(null)
              setCondition(null)
              const source = spots.some((spot) => taskKey(spot) === taskKey(movement)) ? condition.id : null
              add(movement, { type: movement.direction === "shorten" ? "exercise" : "stretch", source })
            }} />
        ) : condition ? (
          <ConditionPanel key={condition.id} spots={spots} items={items} selected={focus} onSelect={setFocus} ready={Boolean(board)}
            onAdd={(spot) => { add(spot, { source: condition.id, stay: true }); setFocus(taskKey(spot)) }} />
        ) : !board ? (
          <div className="panel empty-tasks">{error ? "暂时无法读取任务" : "正在读取任务…"}</div>
        ) : (
          <TaskList items={items} selected={selection} saving={saving} undo={undo} onSearch={() => setSheet("search")}
            onSelect={locate} onEdit={(item) => setSheet({ edit: item })}
            onToggle={(item) => commit(items.map((row) => row === item ? { ...row, done: !row.done } : row))}
            onClear={() => { if (window.confirm(`清空全部 ${items.length} 项任务？其他设备也会同步清空。`)) commit([]) }} />
        )}
      </div>
      {sheet === "conditions" && <ConditionPicker onPick={showCondition} onClose={() => setSheet(null)} />}
      {sheet === "search" && <TargetPicker items={items} initialSide={side} onPick={add} onClose={() => setSheet(null)} />}
      {sheet?.edit && (
        <TaskEditor item={sheet.edit} items={items} onClose={() => setSheet(null)} onSave={edit}
          onRemove={() => remove(sheet.edit)}
          onPreview={(technique) => preview(sheet.edit, technique === "exercise" ? "shorten" : "lengthen")} />
      )}
    </main>
  )
}
