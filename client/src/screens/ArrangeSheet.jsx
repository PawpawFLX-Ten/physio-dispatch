import { useEffect, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { directionLabel, doseLabel, targetTitle, techniqueLabel } from "@shared/catalog.js"
import { PATIENT_CODE_MAX, patientIdentityClash, patientIdentityMessage, patientTitle } from "@shared/patients.js"
import { sideReminder } from "@shared/workflow.js"
import { api } from "../api.js"
import { Icon } from "../components/Icon.jsx"
import { matchesInitials } from "../pinyin.js"
import "./today.css"
import "./arrange.css"

const titleOf = (patient) => patientTitle(patient.name, patient.tag)

// 只在找人时搜索。档案已按最近来访排序，空查询拿够六位就停。
function PatientSearch({ snap, query, setQuery, selectPatient, create, openBody, pending }) {
  const trimmed = query.trim()
  const today = new Set(snap.today.map((entry) => entry.patientId))
  const patients = []
  let namesakes = 0
  for (const patient of snap.patients) {
    if (trimmed && patient.name === trimmed) namesakes++
    if (patient.archived && !today.has(patient.id)) continue
    if (trimmed && !matchesInitials(trimmed, patient.name) && !matchesInitials(trimmed, patient.code) &&
      !patient.conditions.some((condition) => matchesInitials(trimmed, condition.name))) continue
    patients.push(patient)
    if (!trimmed && patients.length === 6) break
  }
  patients.sort((a, b) => Number(today.has(b.id)) - Number(today.has(a.id)))

  return (
    <>
      <div className="arrange-search">
        <Icon name="search" />
        <input
          className="today-search today-command-search"
          type="search"
          aria-label="搜病人或输入新病人姓名"
          placeholder="输入姓名新建，或搜索姓名、编号、拼音"
          autoFocus
          disabled={pending}
          value={query}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>
      <div className="today-command-patients">
        {!trimmed && patients.length ? <p className="muted">最近就诊</p> : null}
        {patients.map((patient) => (
          <button key={patient.id} type="button" className="row-btn today-command-patient" disabled={pending} onClick={() => selectPatient(patient)}>
            <span className="today-command-patient-main">
              <strong>{titleOf(patient)}</strong>
              <span className="today-command-patient-conditions">{patient.conditions.map((condition) => condition.name).join("、")}</span>
            </span>
            {today.has(patient.id) ? <span className="today-command-patient-state is-today">已在今天</span> : null}
            <Icon name="next" size={17} />
          </button>
        ))}
        {trimmed ? (
          <div className="arrange-create">
            <button type="button" className="row-btn today-command-patient is-new" disabled={pending} onClick={() => create(trimmed)}>
              <span>
                <strong>{`新建：${trimmed}`}</strong>
                <span className="today-command-patient-conditions">
                  {namesakes ? `已有 ${namesakes} 位同名患者，请用编号区分` : "补充资料或选模板"}
                </span>
              </span>
              <Icon name="next" size={17} />
            </button>
            {!namesakes ? (
              <button type="button" className="primary" disabled={pending} onClick={() => openBody(trimmed)}>
                {pending ? "开单中…" : "直接点人体"}
              </button>
            ) : null}
          </div>
        ) : null}
        {!patients.length && !trimmed ? <p className="muted">新患者只需姓名，接着就能点人体开单。</p> : null}
      </div>
    </>
  )
}

function Templates({ templates, pending, onPick, creating }) {
  const [expanded, setExpanded] = useState(false)
  if (!templates.length) return null
  return (
    <div className="arrange-templates">
      {(expanded ? templates : templates.slice(0, 3)).map((template) => {
        const name = template.shortName || template.name
        return (
          <button key={template.id} type="button" className="secondary" disabled={pending} onClick={() => onPick(template)}>
            {creating ? `从「${name}」开始` : name}
          </button>
        )
      })}
      {templates.length > 3 ? (
        <button type="button" className="today-gear" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "收起模板" : "更多模板"}
        </button>
      ) : null}
    </div>
  )
}

function OrderPreview({ draft, staff, patient, entry }) {
  const changes = draft.changes.filter((line) => line !== draft.sourceLabel)
  const chief = draft.chiefSiteId && targetTitle(draft.chiefSiteId, draft.chiefSide)
  const replacing = entry?.total > 0 && draft.base !== "current"
  return (
    <section className="today-command-preview" aria-live="polite">
      <h3>{[titleOf(patient), chief, `${draft.items.length} 项`, draft.sequential ? "按顺序" : "可并行"].filter(Boolean).join(" · ")}</h3>
      <p className="muted">{[draft.sourceLabel, ...changes, replacing && "替换今日单"].filter(Boolean).join(" · ")}</p>
      {draft.issues.length ? (
        <div className="error" role="alert">
          <strong>请修改后再派发</strong>
          {draft.issues.map((line) => <p key={line}>{line}</p>)}
        </div>
      ) : null}
      <ol className="command-draft-items">
        {draft.items.map((item, index) => {
          const reminder = sideReminder(item)
          const person = staff.find((row) => row.id === item.assigneeId)
          const added = entry && draft.base === "current" && !draft.originalIds?.includes(item.id)
          const summary = item.equipmentSummary || [
            techniqueLabel(item.technique), directionLabel(item.direction), doseLabel(item.technique, item.dose),
          ].filter(Boolean).join(" · ")
          return (
            <li key={`${item.id}:${index}`}>
              <div className="arrange-item-heading">
                <strong>{targetTitle(item.targetId, item.side)}</strong>
                {item.done ? <small>已完成</small> : item.startedAt ? <small>执行中</small> : added ? <small>新增</small> : null}
                <span>{`执行：${person?.name || "未派工"}`}</span>
              </div>
              <p>{[summary, item.position].filter(Boolean).join(" · ")}</p>
              {item.problem ? <p className="error">暂停待处理：{item.problem}</p> : null}
              {item.caution ? <p className="error">特别交代：{item.caution}</p> : null}
              {reminder ? <p className="error">{reminder}</p> : null}
              {item.instructions || item.rationale ? (
                <details>
                  <summary>带教说明</summary>
                  {item.instructions ? <p>操作要点：{item.instructions}</p> : null}
                  {item.rationale ? <p>为什么做：{item.rationale}</p> : null}
                </details>
              ) : null}
            </li>
          )
        })}
      </ol>
    </section>
  )
}

// 常驻保存草稿，只有换人或保存成功才清空。
export function ArrangeSheet({ snap, hidden, onClose, onSnap, onOpen, onAction, onReconcile }) {
  const [query, setQuery] = useState("")
  const [selectedId, setSelectedId] = useState(null)
  const [newName, setNewName] = useState(null)
  const [text, setText] = useState("")
  const [side, setSide] = useState("")
  const [assigneeId, setAssigneeId] = useState(undefined)
  // null 沿用原单的顺序；显式取消勾选才改为并行。
  const [sequential, setSequential] = useState(null)
  const [preview, setPreview] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [checked, setChecked] = useState([])
  const [extraOpen, setExtraOpen] = useState(false)
  const [editRepeat, setEditRepeat] = useState(false)
  const [conditionName, setConditionName] = useState("")
  const [patientCode, setPatientCode] = useState("")
  const busy = useRef(false)
  const inputRef = useRef(null)
  const sheetRef = useRef(null)

  useEffect(() => {
    if (sheetRef.current) sheetRef.current.scrollTop = 0
  }, [selectedId, newName])

  // 长预览从第一项开始核对；确认按钮排在最后，不悬浮盖住项目。
  useEffect(() => {
    const sheet = sheetRef.current
    if (!sheet) return
    if (error) sheet.querySelector("[role=alert]")?.scrollIntoView({ block: "nearest" })
    else if (preview) sheet.querySelector(".today-command-preview")?.scrollIntoView({ block: "start" })
  }, [error, preview, hidden])

  if (hidden) return null

  const selected = selectedId && snap.patients.find((patient) => patient.id === selectedId)
  const selectedEntry = selected && snap.today.find((entry) => entry.patientId === selected.id)
  const namesakes = newName ? snap.patients.filter((patient) => patient.name === newName) : []
  const templates = snap.templates || []
  const unjoined = selected ? selected.conditions.filter((condition) => !selectedEntry?.conditionIds?.includes(condition.id)) : []
  const joining = unjoined.filter((condition) => checked.includes(condition.id))
  const hasJoinItems = joining.some((condition) => condition.itemCount > 0)
  const canRepeat = !selectedEntry && selected?.prevDay && selected.lastSummary !== ""
  const hasTemplateItems = templates.some((template) => template.itemCount > 0)
  const canAssign = canRepeat || hasJoinItems || hasTemplateItems || text.trim()
  const modifiers = Boolean(side || text.trim() || preview) || sequential !== null
  const chosenTemplate = text.startsWith("套用") && templates.find((row) => `套用${row.shortName || row.name}` === text)
  const usingLast = (canRepeat && !text.trim()) || /照上次|照旧/.test(text)
  const sourceSequential = chosenTemplate?.sequential ?? (usingLast ? selected?.prevSequential : selectedEntry?.sequential)

  function change(setter, value) {
    setter(value)
    setPreview(null)
    setError("")
  }

  function resetOrder() {
    change(setText, "")
    setSide("")
    setSequential(null)
  }

  function switchPatient(patient = null) {
    resetOrder()
    setSelectedId(patient?.id || null)
    setNewName(null)
    setAssigneeId(undefined)
    setChecked(patient ? patient.conditions.map((condition) => condition.id) : [])
    setExtraOpen(false)
    setEditRepeat(false)
    setPatientCode("")
    setConditionName("")
  }

  function done(result, message, open = false) {
    onSnap(result)
    onAction({
      text: message,
      entryId: result.entry?.id || null,
      patientName: result.entry ? patientTitle(result.entry.patientName, result.entry.patientTag) : "",
      undoToken: result.undoToken || null,
    })
    switchPatient()
    setQuery("")
    if (open) onOpen(result.entry.id, result)
    else onClose()
  }

  async function run(task) {
    if (busy.current) return
    busy.current = true
    setPending(true)
    setError("")
    try {
      await task()
    } catch (err) {
      setError(err instanceof Error ? err.message : "未能保存")
      if (err?.status === 409) setPreview(null)
      if (!err?.status) Promise.resolve(onReconcile?.()).catch(() => {})
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  function orderInput(value) {
    return { patientId: selected.id, text: value, side: side || undefined, sequential: sequential ?? undefined, assigneeId }
  }

  function submit(event) {
    event.preventDefault()
    if (!text.trim() || preview?.draft.issues.length) return
    run(async () => {
      const input = orderInput(text.trim())
      if (!preview) {
        inputRef.current?.blur()
        setPreview(await api.previewOrder(input))
        return
      }
      const result = await api.dispatchOrder({ ...input, token: preview.token })
      const count = result.entry.items.length
      done(result, selectedEntry
        ? `已吩咐 ${count} 项（${titleOf(selected)}）`
        : `已加入今日并吩咐 ${count} 项（${titleOf(selected)}）`)
    })
  }

  // 只改执行人仍然一键加入；调整侧别/顺序必须先预览，口令不能被覆盖。
  function repeatLast() {
    if (text.trim()) return
    run(async () => {
      if (modifiers) {
        setText("照上次")
        setPreview(await api.previewOrder(orderInput("照上次")))
        return
      }
      const result = await api.repeatLastDay(selected.id, assigneeId)
      done(result, `已安排${titleOf(selected)}（照上次）`)
    })
  }

  function carryUnfinished() {
    if (modifiers) return
    run(async () => {
      const result = await api.carryUnfinished(selected.id, undefined, assigneeId)
      done(result, `已把${titleOf(selected)}上次未完成的项目接进今天`)
    })
  }

  function joinSelected() {
    // 勾选顺序就是加入顺序；过滤掉另一台已加入的病症。
    const ids = checked.filter((id) => joining.some((condition) => condition.id === id))
    if (!ids.length || modifiers) return
    run(async () => {
      const result = await api.addExisting(selected.id, ids, hasJoinItems ? assigneeId : undefined)
      done(result, `已把${ids.length}条病症加进${titleOf(selected)}的今天`)
    })
  }

  function createPatient(template, name = newName) {
    const code = patientCode.trim() || undefined
    const clash = patientIdentityClash(snap.patients, { name, code })
    if (clash) {
      setError(patientIdentityMessage(clash, name, code))
      return
    }
    run(async () => {
      const result = template
        ? await api.createPatientFromTemplate(name, template.id, side || undefined, code, template.itemCount ? assigneeId : undefined)
        : await api.createPatient(name, conditionName.trim(), code)
      const title = patientTitle(result.entry.patientName, result.entry.patientTag)
      done(result, template ? `已从「${template.name}」为${title}开单` : `已建档${title}`, !template)
    })
  }

  const assigneeField = (assigneeId || (canAssign && !snap.solo && snap.staff.length > 1)) ? (
    <label className="field arrange-assignee">
      <span>派给{newName ? "（仅模板）" : selectedEntry ? "（仅新增项目）" : ""}</span>
      <select aria-label="派给" value={assigneeId || ""} disabled={pending} onChange={(event) => change(setAssigneeId, event.target.value || undefined)}>
        <option value="">{canRepeat ? "照旧时沿用" : "可选"}</option>
        {assigneeId && !snap.staff.some((person) => person.id === assigneeId) ? <option value={assigneeId} disabled>请重新选人</option> : null}
        {snap.staff.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
      </select>
    </label>
  ) : null
  const sideField = (
    <label className="field arrange-side">
      整套侧别
      <select value={side} disabled={pending} onChange={(event) => change(setSide, event.target.value)}>
        <option value="">{newName ? "沿用模板" : "沿用原侧别"}</option>
        <option value="left">左侧</option>
        <option value="right">右侧</option>
        <option value="both">双侧</option>
      </select>
    </label>
  )

  return createPortal(
    <div className="sheet-back" onClick={pending ? undefined : onClose} role="presentation">
      <div ref={sheetRef} className="sheet today-command-sheet arrange-sheet" role="dialog" aria-modal="true" aria-labelledby="arrange-title" onClick={(event) => event.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="today-command-heading">
          <div>
            <h2 id="arrange-title">{selected ? titleOf(selected) : newName ? `新患者：${newName}` : "安排患者"}</h2>
            {selected ? (
              <p className="muted">{selectedEntry ? `已在今天 ${selectedEntry.doneCount}/${selectedEntry.total}` : `未加入今天${canRepeat ? ` · 上次 ${selected.prevDay}` : ""}`}</p>
            ) : null}
          </div>
          {selected || newName ? <button type="button" className="today-gear" disabled={pending} onClick={() => switchPatient()}>换病人</button> : null}
          <button type="button" className="today-gear arrange-close" disabled={pending} onClick={onClose}>
            <Icon name="close" /><span className="sr-only">收起</span>
          </button>
        </div>
        {error ? <p className="error" role="alert">{error}</p> : null}
        {!selected && !newName ? (
          <PatientSearch snap={snap} query={query} setQuery={setQuery} selectPatient={switchPatient} create={setNewName}
            pending={pending} openBody={(name) => createPatient(null, name)} />
        ) : null}

        {newName ? (
          <section className="arrange-new">
            <label className="field arrange-line">
              {namesakes.length ? "就诊编号（必填）" : "就诊编号"}
              <input
                value={patientCode}
                maxLength={PATIENT_CODE_MAX}
                autoComplete="off"
                enterKeyHint="done"
                aria-required={namesakes.length ? "true" : undefined}
                placeholder={namesakes.length ? "请填不同的编号" : "可选，如 0012"}
                disabled={pending}
                onChange={(event) => change(setPatientCode, event.target.value)}
              />
            </label>
            {namesakes.length ? <p className="muted" role="status">同名患者：{namesakes.map((patient) => patient.code || "未填编号").join("、")}</p> : null}
            <label className="field arrange-line">病症名称
              <input value={conditionName} placeholder="可选，如左膝" disabled={pending} onChange={(event) => setConditionName(event.target.value)} />
            </label>
            <button type="button" className="primary" disabled={pending} onClick={() => createPatient()}>空白开始，进去点选</button>
            {templates.length ? (
              <details className="arrange-block">
                <summary>从模板开始</summary>
                <div className="arrange-options">
                  {hasTemplateItems ? assigneeField : null}
                  {sideField}
                </div>
                <Templates templates={templates} pending={pending} onPick={createPatient} creating />
              </details>
            ) : null}
          </section>
        ) : null}

        {selected ? (
          <form className="today-command-form" onSubmit={submit}>
            {selected.note ? <p className="error">患者提醒：{selected.note}</p> : null}
            {canRepeat && !text.trim() ? (
              <>
                <p className="arrange-last-plan">{selected.lastSummary}</p>
                {selected.prevReview ? <p className="error">上次还有 {selected.prevReview} 项反馈待处理，接入后仍暂停。</p> : null}
              </>
            ) : null}
            {assigneeField}
            {canRepeat && !text.trim() ? (
              <div className="arrange-quick">
                <button type="button" className="primary" disabled={pending} onClick={repeatLast}>
                  {modifiers ? "照上次 · 预览" : "照上次的单"}
                </button>
                {selected.hasUnfinishedPrev ? (
                  <button type="button" className="secondary" disabled={pending || modifiers} onClick={carryUnfinished}>接上次未完成</button>
                ) : null}
              </div>
            ) : null}
            {canRepeat && !modifiers ? (
              <button type="button" className="arrange-edit" disabled={pending} aria-expanded={editRepeat}
                onClick={() => setEditRepeat(!editRepeat)}>
                调整方案{templates.length ? "或套用模板" : ""}<Icon name="down" size={17} />
              </button>
            ) : null}
            {!canRepeat || editRepeat || modifiers ? (
              <div className="arrange-block">
                <div className="arrange-label">
                  <label htmlFor="arrange-input">{canRepeat ? "调整方案" : "一句话安排"}</label>
                  {modifiers ? <button type="button" className="today-gear" disabled={pending} onClick={resetOrder}>重置变化</button> : null}
                </div>
                <textarea
                  id="arrange-input" ref={inputRef} className="today-search today-command-input" value={text}
                  disabled={pending} aria-label="输入吩咐" rows={2}
                  placeholder={canRepeat ? "照上次，第二项改成5分钟" : selectedEntry ? "第二项改成5分钟" : "左膝，股四头肌按摩8分钟"}
                  onChange={(event) => change(setText, event.target.value)}
                />
                <Templates templates={templates} pending={pending} onPick={(template) => change(setText, `套用${template.shortName || template.name}`)} />
                <div className="arrange-options">
                  {sideField}
                  <label className="workflow-check" title="前一步完成后才能做下一步">
                    <input
                      type="checkbox" checked={sequential ?? preview?.draft.sequential ?? Boolean(sourceSequential)}
                      disabled={pending} onChange={(event) => change(setSequential, event.target.checked)}
                    />
                    按顺序执行
                  </label>
                </div>
                {preview ? <OrderPreview draft={preview.draft} staff={snap.staff} patient={selected} entry={selectedEntry} /> : null}
                {text.trim() ? (
                  <button type="submit" className="primary today-command-submit" disabled={pending || Boolean(preview?.draft.issues.length)}>
                    {pending ? "正在处理…" : preview ? "确认派发" : "预览安排"}
                  </button>
                ) : null}
              </div>
            ) : null}
            {!selected.conditions.length ? <p className="error">这个病人还没有病症</p> : null}
            {unjoined.length && !modifiers ? (
              <div className="arrange-block arrange-conditions">
                {canRepeat || selectedEntry ? (
                  <button type="button" className="today-gear" disabled={pending} aria-expanded={extraOpen} onClick={() => setExtraOpen(!extraOpen)}>
                    {extraOpen ? "收起病症" : selectedEntry ? `加${unjoined.length}条病症` : "按病症加入"}
                  </button>
                ) : <strong>选择今天要做的病症</strong>}
                {(!canRepeat && !selectedEntry) || extraOpen ? (
                  <div className="check-list">
                    {unjoined.map((condition) => (
                      <label key={condition.id} className="check-row">
                        <input
                          type="checkbox" disabled={pending} checked={checked.includes(condition.id)}
                          onChange={() => change(setChecked, checked.includes(condition.id) ? checked.filter((id) => id !== condition.id) : [...checked, condition.id])}
                        />
                        <span>{condition.name}</span>
                        <small>{condition.itemCount} 项</small>
                      </label>
                    ))}
                    {assigneeId && joining.length > 0 && !hasJoinItems ? <p className="muted">所选病症没有项目，不派工。</p> : null}
                    <button type="button" className="secondary" disabled={pending || !joining.length} onClick={joinSelected}>
                      {selectedEntry ? "加入这张单" : "加入今天"}
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </form>
        ) : null}
      </div>
    </div>, document.body,
  )
}
