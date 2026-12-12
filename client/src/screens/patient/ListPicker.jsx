// 常见搭配由主清单和加项面板共用；面板另含说一句、搜肌肉和全部目标点选。
import { useMemo, useRef } from "react"
import { TARGETS, allowsChief, allowsWork, doseLabel, hasSides, targetById, techniqueLabel, targetTitle } from "@shared/catalog.js"
import { parseQuickOrder } from "@shared/quick-order.js"
import { matchesInitials } from "../../pinyin.js"
import { PairingChips } from "../../PairingChips.jsx"
import {
  equipmentItemSummary,
  isEquipmentItem,
  normalizeQuickOrderSides,
} from "./helpers.js"
import { ChoiceButton, Notice, Sheet } from "./ui.jsx"

export function EntryPairings({ entry, pairings, pending, onPickWork, compact = false, onMore }) {
  const pairingIds = pairings?.[entry?.chiefSiteId] || []
  // 腰/颈主诉本身无可侧化；旧服务端字段里可能残留上一次的 chiefSide，芯片必须以“无侧”呈现。
  const pairingSide = hasSides(targetById(entry?.chiefSiteId)) ? entry?.chiefSide : null
  const addedSpots = useMemo(
    () => new Set((entry?.items || []).map((item) => `${item.targetId}:${item.side || ""}`)),
    [entry],
  )
  if (!entry?.chiefSiteId || !pairingIds.length) return null

  // 主页面最多四枚；无主诉侧时一枚靶点会拆成左右两枚，因此先少取一半。
  const visibleIds = compact ? pairingIds.slice(0, pairingSide ? 4 : 2) : pairingIds
  const chips = (
    <PairingChips
      ids={visibleIds}
      side={pairingSide}
      added={addedSpots}
      disabled={pending}
      splitSides
      onPick={onPickWork}
    />
  )
  if (!compact) {
    return (
      <div className="patient-pairing-block">
        <p className="patient-label">常见搭配</p>
        {chips}
      </div>
    )
  }
  return (
    <details key={`${entry.id}:${entry.chiefSiteId}`} className="patient-pairings" open>
      <summary>
        常见搭配 <span className="patient-pairing-count">{`${pairingIds.length} 项`}</span>
      </summary>
      <div className="patient-pairing-content">
        {chips}
        {visibleIds.length < pairingIds.length ? (
          <button type="button" className="patient-pairing-more" disabled={pending} onClick={onMore}>
            更多搭配
          </button>
        ) : null}
      </div>
    </details>
  )
}

export function ListPicker({
  entry,
  pairings,
  staff = [],
  equipmentTypes = [],
  exerciseTemplates = [],
  pending,
  notice,
  query,
  onQuery,
  onPickSite,
  onPickWork,
  onQuickAdd,
  // 说一句的草稿由父层保管：误关面板、点遮罩都不丢，重开继续说。
  quickText = "",
  onQuickText,
  onClose,
}) {
  const setQuickText = (value) => onQuickText?.(value)
  const sheetSearchRef = useRef(null)
  const parsed = useMemo(
    () =>
      normalizeQuickOrderSides(parseQuickOrder(quickText, { staff, equipment: equipmentTypes }), {
        chiefSide: entry?.chiefSide,
        chiefSiteId: entry?.chiefSiteId,
      }),
    [quickText, staff, equipmentTypes, entry?.chiefSide, entry?.chiefSiteId],
  )
  const hasSomething = Boolean(parsed.chief) || parsed.items.length > 0
  const parsedAssigneeName =
    parsed.assigneeName || staff.find((person) => person.id === parsed.assigneeId)?.name || ""
  const needSite = !entry?.chiefSiteId
  const sites = useMemo(
    () => TARGETS.filter((target) => allowsChief(target) && matchesInitials(query, target.name)),
    [query],
  )
  const works = useMemo(
    () => TARGETS.filter((target) => allowsWork(target) && matchesInitials(query, target.name)),
    [query],
  )
  const sideTags = (target) => (hasSides(target) ? ["left", "right"] : [null])
  return (
    <Sheet title="加项" onClose={onClose}>
      <Notice notice={notice} />
      {/* 包成表单：键盘上的完成/回车直接入库，语音说完不用再腾手点按钮。 */}
      <form
        className="patient-quick"
        onSubmit={(event) => {
          event.preventDefault()
          if (pending || !hasSomething || parsed.issues?.length || parsed.unknown.length) return
          onQuickAdd(parsed, () => setQuickText(""))
        }}

      >
        <input
          className="patient-search patient-quick-input"
          type="text"
          value={quickText}
          // 新单还没定主诉时才自动弹键盘（说一句是主路）；已定主诉的加项走搭配芯片更快，
          // 键盘别把它们挡住，要说一句点一下输入框就行。
          autoFocus={needSite}
          placeholder="说一句，如：左膝 股四头按摩8分钟"
          aria-label="说一句加项"
          enterKeyHint="done"
          autoComplete="off"
          onChange={(event) => setQuickText(event.target.value)}
        />
        {quickText.trim() ? (
          <div className="patient-quick-preview">
            {parsed.chief ? (
              <p className="patient-quick-chief">{`要治 ${targetTitle(parsed.chief.targetId, parsed.chief.side)}`}</p>
            ) : null}
            {parsedAssigneeName ? (
              <p className="patient-quick-assignee">{`派给 ${parsedAssigneeName}`}</p>
            ) : null}
            {parsed.items.length ? (
              <ol className="patient-quick-items">
                {parsed.items.map((item, index) => {
                  const equipment = isEquipmentItem(item)
                  const detail = equipment
                    ? equipmentItemSummary(item, equipmentTypes, exerciseTemplates)
                    : techniqueLabel(item.technique)
                  // 设备参数已由 summary 展示；只在真有组次时补剂量，避免冲击波/超声出现“0组×0次”。
                  const dose = equipment
                    ? item.dose?.sets || item.dose?.reps
                      ? doseLabel("equipment", item.dose)
                      : ""
                    : doseLabel(item.technique, item.dose)
                  return (
                    <li key={index}>
                      {[targetTitle(item.targetId, item.side), detail, dose, item.assigneeName ? `给${item.assigneeName}` : ""].filter(Boolean).join(" · ")}
                    </li>
                  )
                })}
              </ol>
            ) : null}
            {parsed.unknown.length ? (
              <p className="patient-quick-unknown">
                {"没认出来（点一下去搜）："}
                {parsed.unknown.map((word) => (
                  <button
                    key={word}
                    type="button"
                    className="patient-quick-word"
                    onClick={() => {
                      onQuery(word)
                      sheetSearchRef.current?.focus()
                    }}
                  >
                    {word}
                  </button>
                ))}
              </p>
            ) : null}
            {parsed.issues?.map((issue) => <p key={issue} className="error">{issue}</p>)}
            {parsed.omitted?.map((phrase) => <p key={phrase} className="muted">已排除：{phrase}（不会删除已有项；改单请用首页「安排」）</p>)}
            <button
              type="submit"
              className="primary"
              disabled={pending || !hasSomething || Boolean(parsed.issues?.length) || parsed.unknown.length > 0}
            >
              {parsed.items.length ? `加 ${parsed.items.length} 项` : "只记要治的地方"}
            </button>
          </div>
        ) : null}
      </form>
      <EntryPairings
        entry={entry}
        pairings={pairings}
        pending={pending}
        onPickWork={onPickWork}
      />
      <input
        ref={sheetSearchRef}
        className="patient-search"
        type="search"
        value={query}
        placeholder="或搜肌肉名点选，可输拼音首字母"
        aria-label="搜肌肉"
        onChange={(event) => onQuery(event.target.value)}
      />
      {needSite ? (
        <>
          <p className="patient-label">先点要治的地方</p>
          <div className="patient-grid">
            {sites.flatMap((target) =>
              sideTags(target).map((side) => (
                <ChoiceButton
                  key={`${target.id}:${side || "mid"}`}
                  target={target}
                  side={side}
                  pending={pending}
                  onPick={onPickSite}
                />
              )),
            )}
          </div>
        </>
      ) : null}
      <p className="patient-label">{needSite ? "下手项（可选）" : "下手项"}</p>
      <div className="patient-grid">
        {works.flatMap((target) =>
          sideTags(target).map((side) => (
            <ChoiceButton
              key={`${target.id}:${side || "mid"}`}
              target={target}
              side={side}
              pending={pending}
              onPick={onPickWork}
            />
          )),
        )}
      </div>
      <button type="button" className="secondary" onClick={onClose}>
        收起
      </button>
    </Sheet>
  )
}
