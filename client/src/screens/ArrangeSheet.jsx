import { useMemo, useRef, useState } from "react"
import { createPortal } from "react-dom"
import { directionLabel, doseLabel, targetTitle, techniqueLabel } from "@shared/catalog.js"
import { PATIENT_CODE_MAX, patientIdentityClash, patientIdentityMessage, patientTitle } from "@shared/patients.js"
import { api } from "../api.js"
import { matchesInitials } from "../pinyin.js"
import "./today.css"

// 「安排」是加入病人和吩咐合并后的唯一入口：
// 顶部一个框既搜已有患者也输新名字；选中后照上次、接未完、方案、说变化都在同一面板。
// 直接动作（照旧/接未完）直接完成并给「打开/撤销」；自由口令仍走预览→确认。
// 组件常驻（hidden 时返回 null）：误关草稿不丢，重开继续。
export function ArrangeSheet({ snap, hidden, onClose, onSnap, onOpen, onAction, onReconcile }) {
  const [query, setQuery] = useState("")
  const [selectedId, setSelectedId] = useState(null)
  const [newName, setNewName] = useState(null)
  const [text, setText] = useState("")
  const [side, setSide] = useState("")
  // sequential=null 表示「沿用原单的顺序设置」：不显式勾选就不改写并行单。
  const [sequential, setSequential] = useState(null)
  const [preview, setPreview] = useState(null)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState("")
  const [checked, setChecked] = useState([])
  const [extraOpen, setExtraOpen] = useState(false)
  const [conditionName, setConditionName] = useState("")
  // 新病人的就诊编号：已有同名患者时必须填，服务端按同一条规则再校验一次。
  const [patientCode, setPatientCode] = useState("")
  const busy = useRef(false)
  const inputRef = useRef(null)

  const todayByPatient = useMemo(() => new Map((snap.today || []).map((entry) => [entry.patientId, entry])), [snap.today])
  const selected = useMemo(
    () => (selectedId ? (snap.patients || []).find((patient) => patient.id === selectedId) || null : null),
    [selectedId, snap.patients],
  )
  const selectedEntry = selected ? todayByPatient.get(selected.id) || null : null

  const patients = useMemo(() => {
    const list = (snap.patients || [])
      .filter((patient) => !patient.archived || todayByPatient.has(patient.id))
      .map((patient) => ({ ...patient, inToday: todayByPatient.has(patient.id) }))
    const matched = list.filter((patient) =>
      matchesInitials(query, patient.name) || matchesInitials(query, patient.code) ||
      patient.conditions.some((condition) => matchesInitials(query, condition.name)))
    // 空白时只给最近来过的几位，不渲染完整长名单；搜不到再谈新建。
    const scoped = query.trim() ? matched : matched.slice(0, 6)
    return scoped.sort((left, right) => Number(right.inToday) - Number(left.inToday))
  }, [snap.patients, todayByPatient, query])

  function change(setter, value) {
    setter(value)
    setPreview(null)
    setError("")
  }

  // 换病人就是换一套上下文：上一人的侧别、顺序选择和草稿都不带过去。
  function switchPatient() {
    setSelectedId(null)
    setNewName(null)
    setPreview(null)
    setText("")
    setSide("")
    setSequential(null)
    setChecked([])
    setExtraOpen(false)
    setPatientCode("")
    setError("")
  }

  function done(result, message) {
    onSnap(result)
    onAction({
      text: message,
      entryId: result.entry?.id || null,
      patientName: result.entry?.patientName || "",
      undoToken: result.undoToken || null,
    })
    switchPatient()
    setQuery("")
    setConditionName("")
    onClose()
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
      // 网络失败/超时可能已经把请求送达：主动拉一次服务器真实状态，别停在猜测里。
      if (!err?.status) Promise.resolve(onReconcile?.()).catch(() => {})
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  // 直接动作：照上次的单 / 接昨天未完成。只有「完全原样复制」才允许一键完成；
  // 一旦设置了侧别、顺序或输入了口令，就必须走预览或明确提示，绝不静默忽略。
  const modifiers = Boolean(side) || sequential !== null || Boolean(text.trim()) || Boolean(preview)

  // 患者名字给人看的写法：重名或填了编号的带标识（张伟（0012））。
  const titleOf = (patient) => patientTitle(patient.name, patient.tag)
  // 建档前按服务端同一条规则预检：能当场说清怎么改，不用等一个 400 再回来。
  function identityError(patientName, code) {
    const clash = patientIdentityClash(snap.patients || [], { name: patientName, code })
    return clash ? patientIdentityMessage(clash, patientName, code) : ""
  }

  function selectPatient(patient) {
    setSelectedId(patient.id)
    setNewName(null)
    setPreview(null)
    setText("")
    setSide("")
    setSequential(null)
    setExtraOpen(false)
    setChecked(patient.conditions.map((condition) => condition.id))
    setError("")
  }

  function previewText(value) {
    if (!selected) return
    run(async () => {
      setText(value)
      setPreview(await api.previewOrder({
        patientId: selected.id,
        text: value,
        side: side || undefined,
        sequential: sequential ?? undefined,
      }))
    })
  }

  function repeatLast(patient) {
    if (text.trim()) {
      setError("已经输入了口令：请先预览你写的安排；要一键照旧请先清空口令")
      return
    }
    // 侧别/顺序有设置：带进预览，不再丢掉这些选择直接照旧。
    if (modifiers) {
      previewText("照上次")
      return
    }
    run(async () => {
      const result = await api.repeatLastDay(patient.id)
      done(result, `已安排${titleOf(patient)}（照上次）`)
    })
  }

  function carryUnfinished(patient) {
    if (modifiers) {
      setError("接昨天未完成只按原单接入，不支持整套侧别/顺序或新口令；请先清空这些设置，或用吩咐预览")
      return
    }
    run(async () => {
      const result = await api.carryUnfinished(patient.id)
      done(result, `已把${titleOf(patient)}昨天未完成接进今天`)
    })
  }

  function joinSelected(patient) {
    const onToday = new Set((todayByPatient.get(patient.id)?.conditionIds) || [])
    const ids = checked.filter((id) => patient.conditions.some((condition) => condition.id === id && !onToday.has(id)))
    if (!ids.length) {
      setError("请勾选要加进今天的病症")
      return
    }
    run(async () => {
      const result = await api.addExisting(patient.id, ids)
      done(result, `已把${ids.length}条病症加进${titleOf(patient)}的今天`)
    })
  }

  // 新病人从模板开始：姓名只输一次，选方案即建档入今天。
  function createFromTemplate(patientName, template) {
    const problem = identityError(patientName, patientCode)
    if (problem) {
      setError(problem)
      return
    }
    run(async () => {
      const result = await api.createPatientFromTemplate(patientName, template.id, side || undefined, patientCode.trim() || undefined)
      done(result, `已从「${template.name}」为${patientTitle(result.entry.patientName, result.entry.patientTag)}开单`)
    })
  }

  function createBlank(patientName) {
    const problem = identityError(patientName, patientCode)
    if (problem) {
      setError(problem)
      return
    }
    run(async () => {
      const result = await api.createPatient(patientName, conditionName.trim(), patientCode.trim() || undefined)
      // 空白开始需要进病人页定要治的地方，直接打开。
      const title = patientTitle(result.entry.patientName, result.entry.patientTag)
      onAction({
        text: `已建档${title}`,
        entryId: result.entry.id,
        patientName: title,
        undoToken: result.undoToken || null,
      })
      onSnap(result)
      switchPatient()
      setQuery("")
      setConditionName("")
      onOpen(result.entry.id, result)
    })
  }

  async function submit(event) {
    event.preventDefault()
    if (busy.current || !selected || !text.trim()) return
    busy.current = true
    setPending(true)
    setError("")
    const input = { patientId: selected.id, text: text.trim(), side: side || undefined, sequential: sequential ?? undefined }
    try {
      if (!preview) {
        inputRef.current?.blur()
        setPreview(await api.previewOrder(input))
      } else if (!preview.draft.issues.length) {
        const result = await api.dispatchOrder({ ...input, token: preview.token })
        const count = result.entry.items.length
        done(result, selectedEntry
          ? `已吩咐 ${count} 项（${titleOf(selected)}）`
          : `已加入今日并吩咐 ${count} 项（${titleOf(selected)}）`)
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "未能保存")
      if (err?.status === 409) setPreview(null)
    } finally {
      busy.current = false
      setPending(false)
    }
  }

  if (hidden) return null

  const trimmed = query.trim()
  // 同名也能新建：下一位用就诊编号区分（「新建」入口不再因为搜到同名档案而消失）。
  const canCreate = Boolean(trimmed) && !newName
  const templates = snap.templates || []
  const unjoined = selected
    ? selected.conditions.filter((condition) => !(selectedEntry?.conditionIds || []).includes(condition.id))
    : []
  // 已有的同名档案：新建时列出它们已占的编号，编号字段随之变成必填。
  const namesakes = newName
    ? (snap.patients || []).filter((patient) => patient.name === newName)
    : []
  const namesakeHint = namesakes.map((patient) => patient.code || "未填编号").join("、")
  const existingNamesakes = (snap.patients || []).filter((patient) => patient.name === trimmed).length

  return createPortal(
    <div className="sheet-back" onClick={pending ? undefined : onClose} role="presentation">
      <div className="sheet today-command-sheet" role="dialog" aria-modal="true" aria-labelledby="arrange-title" onClick={(event) => event.stopPropagation()}>
        <div className="sheet-handle" />
        <div className="today-command-heading">
          <div>
            <h2 id="arrange-title">安排</h2>
            <p className="today-command-hint">搜病人或输新名字。照上次、接未完、方案、说变化都在这里。</p>
          </div>
          <button type="button" className="today-gear" disabled={pending} onClick={onClose}>收起</button>
        </div>
        {error ? <p className="error" role="alert">{error}</p> : null}

        {!selected && !newName ? (
          <>
            <input
              className="today-search"
              type="search"
              aria-label="搜病人或输入新病人姓名"
              placeholder="搜病人 / 输新名字，可输编号或拼音首字母"
              autoFocus
              value={query}
              onChange={(event) => { setQuery(event.target.value); setError("") }}
            />
            <div className="today-command-patients">
              {patients.map((patient) => (
                <button key={patient.id} type="button" className="row-btn today-command-patient" onClick={() => selectPatient(patient)}>
                  <span><strong>{titleOf(patient)}</strong><span className="today-command-patient-conditions">{patient.conditions.map((condition) => condition.name).join("、")}</span></span>
                  <span className="today-command-patient-state">{patient.inToday ? "已在今天" : "未加入今天"}</span>
                </button>
              ))}
              {canCreate ? (
                <button type="button" className="row-btn today-command-patient is-new" onClick={() => { setNewName(trimmed); setQuery(""); setPatientCode(""); setError("") }}>
                  <span>
                    <strong>{`新建：${trimmed}`}</strong>
                    <span className="today-command-patient-conditions">
                      {existingNamesakes ? `已有 ${existingNamesakes} 位同名患者：下一位用编号区分` : "新病人只输名字，选方案或进去点选"}
                    </span>
                  </span>
                </button>
              ) : null}
              {!patients.length && !canCreate ? <p className="muted">还没有病人档案，输入姓名即可新建。</p> : null}
            </div>
          </>
        ) : null}

        {newName ? (
          <section className="arrange-new">
            <div className="today-command-selected">
              <strong>{`新病人：${newName}`}</strong>
              <button type="button" className="secondary" disabled={pending} onClick={switchPatient}>换人</button>
            </div>
            <label className="field">病症名称（可留空）
              <input
                value={conditionName}
                placeholder="定要治的地方后自动命名，如「左膝」"
                disabled={pending}
                onChange={(event) => setConditionName(event.target.value)}
              />
            </label>
            <label className="field">{namesakes.length ? "就诊编号（已有同名患者，必须填）" : "就诊编号（可选）"}
              <input
                value={patientCode}
                maxLength={PATIENT_CODE_MAX}
                autoComplete="off"
                enterKeyHint="done"
                aria-required={namesakes.length ? "true" : undefined}
                placeholder={namesakes.length ? "填病历号或门诊号后几位，和已有的区分开" : "有同名患者时用来区分，如 0012"}
                disabled={pending}
                onChange={(event) => { setPatientCode(event.target.value); setError("") }}
              />
            </label>
            {namesakes.length ? (
              <p className="muted" role="status">{`已有叫${newName}的病人（${namesakeHint}）：请给这一位填一个不同的编号。`}</p>
            ) : null}
            <div className="command-shortcuts">
              {templates.map((template) => (
                <button key={template.id} type="button" className="secondary" disabled={pending} onClick={() => createFromTemplate(newName, template)}>{`从「${template.shortName || template.name}」开始`}</button>
              ))}
              <button type="button" className="secondary" disabled={pending} onClick={() => createBlank(newName)}>空白开始，进去点选</button>
            </div>
            <label className="field">整套侧别（只对方案生效）
              <select value={side} disabled={pending} onChange={(event) => setSide(event.target.value)}>
                <option value="">沿用方案</option><option value="left">左侧</option><option value="right">右侧</option><option value="both">双侧</option>
              </select>
            </label>
          </section>
        ) : null}

        {selected ? (
          <form onSubmit={submit}>
            <div className="today-command-selected">
              <strong>{titleOf(selected)}</strong>
              <span className="muted">{selectedEntry ? `已在今天 ${selectedEntry.doneCount}/${selectedEntry.total}` : "未加入今天"}</span>
              <button type="button" className="secondary" disabled={pending} onClick={switchPatient}>换病人</button>
            </div>
            {selected.note ? <p className="error">{`⚠ ${selected.note}`}</p> : null}
            {/* 老病人按病症加入：所有患者都列出还没加入今天的病症，勾选顺序就是治疗顺序。 */}
            {selected.conditions.length === 0 ? (
              <p className="error">这个病人还没有病症</p>
            ) : unjoined.length ? (
              <div className="arrange-conditions">
                <p className="patient-label">{selectedEntry ? "加病症" : "选择今天要做的病症"}</p>
                {(!selectedEntry || extraOpen) ? (
                  <div className="check-list">
                    {unjoined.map((condition) => (
                      <label key={condition.id} className="check-row">
                        <input
                          type="checkbox"
                          checked={checked.includes(condition.id)}
                          onChange={() => setChecked((current) => (current.includes(condition.id) ? current.filter((id) => id !== condition.id) : [...current, condition.id]))}
                        />
                        <span>{condition.name}</span>
                      </label>
                    ))}
                    <button type="button" className="primary" disabled={pending} onClick={() => joinSelected(selected)}>
                      {selectedEntry ? "加入这张单" : "加入今天"}
                    </button>
                  </div>
                ) : (
                  <button type="button" className="secondary" disabled={pending} onClick={() => change(setExtraOpen, true)}>
                    {`加${unjoined.length}条病症`}
                  </button>
                )}
              </div>
            ) : (
              <p className="muted">这位患者的病症都已经在今天这张单上。</p>
            )}
            {/* 直接动作只在完全原样复制时出现；有侧别/顺序/口令时转预览或明确提示。 */}
            <div className="command-shortcuts">
              {!selectedEntry && selected.prevDay ? (
                <button type="button" className={modifiers ? "secondary" : "primary"} disabled={pending} onClick={() => repeatLast(selected)}>
                  {modifiers ? "照上次（按当前设置预览）" : `照上次的单（${selected.prevDay.slice(5).replace("-", "月")}日）`}
                </button>
              ) : null}
              {!selectedEntry && selected.hasUnfinishedPrev && selected.prevDay ? (
                <button type="button" className="secondary" disabled={pending || modifiers} onClick={() => carryUnfinished(selected)}>
                  {`接昨天未完成（${selected.prevDay.slice(5).replace("-", "月")}日）`}
                </button>
              ) : null}
            </div>
            {modifiers && !text.trim() ? (
              <p className="muted">已设置侧别或顺序：照上次会带这些设置进入预览，确认后才派发。</p>
            ) : null}
            {modifiers && text.trim() ? (
              <p className="muted">已输入口令：直接预览你写的安排即可；要一键照旧请先清空口令。</p>
            ) : null}
            <p className="patient-label">说变化（口令）</p>
            <div className="command-shortcuts">
              <button type="button" className="secondary" disabled={pending} onClick={() => change(setText, "照上次")}>照上次</button>
              {templates.map((template) => (
                <button key={template.id} type="button" className="secondary" disabled={pending} onClick={() => change(setText, `套用${template.shortName || template.name}`)}>{template.shortName || template.name}</button>
              ))}
            </div>
            <textarea ref={inputRef} className="today-search today-command-input" value={text} disabled={pending} aria-label="输入吩咐" placeholder="照上次，第二项改成5分钟，最后一项今天不做，交给小李" rows={3} onChange={(event) => change(setText, event.target.value)} />
            <p className="muted">可用手机键盘的话筒输入。支持第几项、去掉、改时长/手法/侧别、移到第一/最后、分步派工。</p>
            <label className="field">整套侧别
              <select value={side} disabled={pending} onChange={(event) => change(setSide, event.target.value)}>
                <option value="">沿用原侧别</option><option value="left">左侧</option><option value="right">右侧</option><option value="both">双侧</option>
              </select>
            </label>
            <label className="workflow-check" title="不勾选时沿用这张单/上次安排自己的顺序设置"><input type="checkbox" checked={sequential ?? (preview ? Boolean(preview.draft.sequential) : selectedEntry?.sequential === true)} disabled={pending} onChange={(event) => change(setSequential, event.target.checked)} />按顺序执行，前一步完成后才能做下一步</label>
            {preview ? (
              <div className="today-command-preview" aria-live="polite">
                <h3>{preview.draft.sourceLabel}</h3>
                <p>{`要治 ${targetTitle(preview.draft.chiefSiteId, preview.draft.chiefSide)}`}</p>
                <ul>{preview.draft.changes.map((line, index) => <li key={index}>{line}</li>)}</ul>
                {preview.draft.issues.length ? <div className="error" role="alert"><strong>以下内容待确认，暂不派发：</strong><ul>{preview.draft.issues.map((line) => <li key={line}>{line}</li>)}</ul></div> : null}
                <ol className="command-draft-items">
                  {preview.draft.items.map((item, index) => (
                    <li key={`${item.id}:${index}`}>
                      <strong>{targetTitle(item.targetId, item.side)}</strong>
                      <p>{item.equipmentSummary || [techniqueLabel(item.technique), directionLabel(item.direction), doseLabel(item.technique, item.dose)].join(" · ")}</p>
                      <p>{`执行：${snap.staff.find((person) => person.id === item.assigneeId)?.name || "未派工"}`}</p>
                      {item.position ? <p>体位：{item.position}</p> : null}
                      {item.instructions ? <p>{item.instructions}</p> : null}
                      {item.caution ? <p className="error">{item.caution}</p> : null}
                      <small className="muted">{item.provenance || "沿用今天"}</small>
                    </li>
                  ))}
                </ol>
                <p className="muted">未明确说出的参数会在上方完整列出，请核对；程序不作治疗建议。</p>
                <p className="muted">{`执行顺序：${preview.draft.sequential ? "按顺序执行，前一步完成后才能做下一步" : "可并行，现场可自行安排先后"}`}</p>
                {side ? <p className="muted">整套换侧只映射结构化部位；操作说明文字里的左右也请核对。</p> : null}
              </div>
            ) : null}
            <button type="submit" className="primary today-command-submit" disabled={pending || !text.trim() || Boolean(preview?.draft.issues.length)}>{pending ? "正在处理…" : preview ? "确认派发" : "预览安排"}</button>
          </form>
        ) : null}
      </div>
    </div>, document.body,
  )
}
