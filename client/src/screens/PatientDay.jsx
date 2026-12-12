import { useCallback, useEffect, useMemo, useRef, useState, lazy, Suspense } from "react"
import { api } from "../api.js"
import {
  DIRECTIONS,
  TECHNIQUES,
  allowsChief,
  allowsEquipment,
  allowsWork,
  doseLabel,
  directionLabel,
  hasSides,
  targetById,
  targetTitle,
  techniqueLabel,
} from "@shared/catalog.js"
import { highlightTargets, itemsOnSpot } from "@shared/body-marks.js"
import { findTodayMark, painByOrder, painOrderKeys, parseTodayMark } from "@shared/today-marks.js"
import { PATIENT_CODE_MAX, patientIdentityClash, patientIdentityMessage, patientTitle } from "@shared/patients.js"
import { useBackLayer } from "../back-layer.js"
import { ErrorBoundary } from "../ErrorBoundary.jsx"
import { Icon } from "../components/Icon.jsx"
// 人体舞台单独成包：Three.js 和模型加载逻辑只在真正展开人体时下载；
// 收起人体、只用清单/搜索的患者完全不花这份流量。
const BodyStage = lazy(() =>
  import("./BodyStage.jsx").then((module) => ({ default: module.BodyStage })),
)
import { EquipmentEditor } from "./patient/EquipmentEditor.jsx"
import { EquipmentPicker } from "./patient/EquipmentPicker.jsx"
import { EntryPairings, ListPicker } from "./patient/ListPicker.jsx"
import { DoseControl, PlanList } from "./patient/PlanList.jsx"
import { TodayMarkEditor } from "./patient/TodayMark.jsx"
import { AssessmentEditor, AssessmentMap, AssessmentText, SpotEditor } from "./patient/AssessmentEditor.jsx"
import { BodyBatch, batchAvailable, batchKey } from "./patient/BodyBatch.jsx"
import { InstructionsEditor, WorkflowControls } from "./patient/InstructionsEditor.jsx"
import { Notice, Sheet } from "./patient/ui.jsx"
import {
  blankNotice,
  clockOf,
  conditionText,
  isConflictError,
  isEquipmentItem,
  isPastMidnightError,
  itemSnapshot,
  linkedTargetTitles,
  normalizeQuickOrderSides,
  numeric,
  pastMidnightNotice,
} from "./patient/helpers.js"
import "./patient.css"
import "./body-workspace.css"

const NO_MODEL_PAIN = {}
const NO_FOCUS = []
const EMPTY_SELECTION = { version: null, targets: [] }

export function PatientDay({ entryId, initial, pulse, live = true, onBack, authMode = "", focusItemId = null, onUndoable, undoBar }) {
  const [entry, setEntry] = useState(null)
  const [staff, setStaff] = useState([])
  const [patients, setPatients] = useState([])
  // 常见搭配表：随 entryView 一起来，主清单和加项面板照它出芯片。
  const [pairings, setPairings] = useState({})
  // 名单只有一个人时收起全部派工界面：项目自动记在那人名下（服务端本来就会这么派）。
  const solo = staff.length === 1
  const [templates, setTemplates] = useState([])
  // 设备目录随每次 entryView 下发；选择器和操作卡都直接用服务端这份，避免客户端另存一份真相。
  const [equipmentTypes, setEquipmentTypes] = useState([])
  const [equipmentUnits, setEquipmentUnits] = useState([])
  const [exerciseTemplates, setExerciseTemplates] = useState([])
  const [me, setMe] = useState(null)
  const [notice, setNotice] = useState(blankNotice)
  const [pastMidnight, setPastMidnight] = useState(false)
  const [reselecting, setReselecting] = useState(false)
  const [assignOpen, setAssignOpen] = useState(false)
  const [itemAssignId, setItemAssignId] = useState(null)
  const [activeItemId, setActiveItemId] = useState(null)
  const [copyOpen, setCopyOpen] = useState(false)
  const [copyMode, setCopyMode] = useState("archive")
  const [pending, setPending] = useState(false)
  const [conditionName, setConditionName] = useState("")
  const [copyConditionId, setCopyConditionId] = useState("")
  const [copyPatientId, setCopyPatientId] = useState("")
  const [saveTmplOpen, setSaveTmplOpen] = useState(false)
  const [applyTmplOpen, setApplyTmplOpen] = useState(false)
  const [templateName, setTemplateName] = useState("")
  const [templateShortName, setTemplateShortName] = useState("")
  const [templateSide, setTemplateSide] = useState("")
  const [templateMode, setTemplateMode] = useState("today")
  const [undo, setUndo] = useState(null)
  const [listOpen, setListOpen] = useState(false)
  const [listQuery, setListQuery] = useState("")
  // 说一句的草稿：面板关掉再开仍在（本次页面会话内）。
  const [listQuickText, setListQuickText] = useState("")
  const [noteOpen, setNoteOpen] = useState(false)
  const [noteText, setNoteText] = useState("")
  const [assessmentOpen, setAssessmentOpen] = useState(false)
  const assessmentDraftRef = useRef(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [renameOpen, setRenameOpen] = useState(false)
  const [renameText, setRenameText] = useState("")
  // 就诊编号跟着姓名一起改：同名患者靠它区分。
  const [renameCode, setRenameCode] = useState("")
  const [manageOpen, setManageOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  // 人体不可用（或还没项目）时，也能从更多菜单记主诉今天的疼痛与限制。
  const [markOpen, setMarkOpen] = useState(false)
  const [bodyGroup, setBodyGroup] = useState(null)
  // 查看参与肌肉：正在看的那一项 id，没有则 null。不是弹层。
  const [inspect, setInspect] = useState(null)
  // 手动模式保留原来的点一下直接加项；设备模式先弹选择器，确定设备/模板后才入库。
  const [addMode, setAddMode] = useState("manual")
  const [selection, setSelection] = useState(EMPTY_SELECTION)
  const [assessmentDay, setAssessmentDay] = useState("")
  const [spotTarget, setSpotTarget] = useState(null)
  const [pickedItemId, setPickedItemId] = useState(null)
  const [teachingId, setTeachingId] = useState(null)
  const lowerRef = useRef(null)
  const batchMode = addMode === "batch"
  const assessing = addMode === "assessment" && authMode !== "public-demo"
  const [equipmentTarget, setEquipmentTarget] = useState(null)
  const [replacingItemId, setReplacingItemId] = useState(null)
  // 人体收起是本机偏好：开完单只看清单的人不用每次都等模型。
  const [modelTucked, setTucked] = useState(() => {
    // 明确选择了「直接点人体 / 空白开始」时展开本次空单，不改查看旧单的偏好。
    if (initial?.entry && !initial.entry.chiefSiteId && !initial.entry.items.length) return false
    try {
      return localStorage.getItem("physio-model-tucked") === "1"
    } catch {
      return false
    }
  })
  function setModelTucked(tucked) {
    setTucked(tucked)
    try {
      localStorage.setItem("physio-model-tucked", tucked ? "1" : "0")
    } catch {
      /* 隐私模式存不进去就算了，本次会话内仍然生效 */
    }
  }
  const pendingRef = useRef(false)
  const mountedRef = useRef(true)
  const backLock = useRef(false)
  const tailRef = useRef(Promise.resolve())
  // 项目级草稿：操作说明、设备参数误关项目卡不丢；与最新内容一致时就清掉，不留陈货。
  const instructionDraftsRef = useRef(new Map())
  const equipmentDraftsRef = useRef(new Map())
  const queueDepthRef = useRef(0)
  const staleRef = useRef(false)
  // 同步失败后的自动重试计时器（和提示语「稍后自动重试」对应）。
  const syncRetryRef = useRef(null)
  const entryVersionRef = useRef(0)
  // 病人页自己的响应乱序守卫：与 App 同一套 revision/instanceId。
  const snapMetaRef = useRef({ instanceId: "", revision: 0 })
  const onSelectRef = useRef(() => {})
  const stableSelect = useCallback((targetId, side) => onSelectRef.current(targetId, side), [])
  const publicDemo = authMode === "public-demo"
  const modelPain = useMemo(
    () => (publicDemo ? NO_MODEL_PAIN : painByOrder(entry?.items, entry?.todayMarks)),
    [publicDemo, entry],
  )
  // 疼痛标签只贴在标记真正所属的目标上：关联肌肉共享序号但不共享疼痛数字。
  const modelPainKeys = useMemo(
    () => (publicDemo ? NO_MODEL_PAIN : painOrderKeys(entry?.items, entry?.todayMarks)),
    [publicDemo, entry],
  )
  const assessmentSpots = (assessmentDay
    ? entry?.history.find((row) => row.day === assessmentDay)?.assessment
    : entry?.assessment)?.spots || NO_FOCUS
  const modelItems = useMemo(() => {
    if (!entry || assessing) return NO_FOCUS
    if (!batchMode) return entry.items
    return entry.items.concat(selection.targets.filter((row) => !row.itemId))
  }, [entry, assessing, batchMode, selection])

  // 返回键分层：查看参与肌肉 → 重选模式 → 弹层 → 病人页本体，按一次关一层。
  const anySheet = Boolean(
    assignOpen ||
      spotTarget ||
      itemAssignId ||
      activeItemId ||
      bodyGroup ||
      equipmentTarget ||
      replacingItemId ||
      copyOpen ||
      saveTmplOpen ||
      applyTmplOpen ||
      listOpen ||
      noteOpen ||
      assessmentOpen ||
      historyOpen ||
      renameOpen ||
      manageOpen ||
      moreOpen ||
      markOpen,
  )
  useBackLayer(Boolean(entryId), handleBack)
  useBackLayer(batchMode || assessing, () => switchMode("manual"))
  useBackLayer(anySheet, closeTopSheet)
  useBackLayer(reselecting, () => setReselecting(false))
  // 弹层一开就退出查看；没有关联肌肉的项也不停在查看里。人体只拿下面这份列表。
  const showInspect = Boolean(inspect) && !anySheet
  const inspectFocus = useMemo(() => {
    if (!showInspect) return NO_FOCUS
    const item = entry?.items?.find((row) => row.id === inspect)
    const targets = item ? highlightTargets(item) : NO_FOCUS
    return targets.length ? targets : NO_FOCUS
  }, [showInspect, inspect, entry])
  useEffect(() => {
    if (!inspect) return
    if (anySheet || inspectFocus.length === 0) setInspect(null)
  }, [inspect, anySheet, inspectFocus])
  useBackLayer(inspectFocus.length > 0, () => setInspect(null))

  const applyResult = useCallback((result) => {
    if (!result) return
    // 远程刷新可能晚于本机写操作返回：只接受同一服务实例内更新的 revision，旧快照不覆盖新状态。
    const revision = Number(result.revision)
    const instanceId = typeof result.instanceId === "string" ? result.instanceId : ""
    const current = snapMetaRef.current
    if (instanceId && Number.isFinite(revision)) {
      if (instanceId === current.instanceId && revision < current.revision) return
      snapMetaRef.current = { instanceId, revision }
    }
    if (result.entry) {
      setEntry(result.entry)
      entryVersionRef.current = Number(result.entry.version) || 0
    }
    if (result.staff) setStaff(result.staff)
    if (result.patients) setPatients(result.patients)
    if (result.templates) setTemplates(result.templates)
    if (Array.isArray(result.equipmentTypes)) setEquipmentTypes(result.equipmentTypes)
    if (Array.isArray(result.equipmentUnits)) setEquipmentUnits(result.equipmentUnits)
    if (Array.isArray(result.exerciseTemplates)) setExerciseTemplates(result.exerciseTemplates)
    if (result.pairings) setPairings(result.pairings)
    if (Object.prototype.hasOwnProperty.call(result, "me")) setMe(result.me)
  }, [])

  function withVersion(call) {
    return call(entryVersionRef.current)
  }

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      clearTimeout(syncRetryRef.current)
    }
  }, [])

  useEffect(() => {
    let gone = false
    snapMetaRef.current = { instanceId: "", revision: 0 }
    setReselecting(false)
    setAssignOpen(false)
    setItemAssignId(null)
    setActiveItemId(null)
    setBodyGroup(null)
    setInspect(null)
    setEquipmentTarget(null)
    setReplacingItemId(null)
    setAddMode("manual")
    setSelection(EMPTY_SELECTION)
    setAssessmentDay("")
    setSpotTarget(null)
    setPickedItemId(null)
    setTeachingId(null)
    setCopyOpen(false)
    setSaveTmplOpen(false)
    setApplyTmplOpen(false)
    setListOpen(false)
    setListQuery("")
    setListQuickText("")
    instructionDraftsRef.current = new Map()
    equipmentDraftsRef.current = new Map()
    assessmentDraftRef.current = null
    setAssessmentOpen(false)
    setUndo(null)
    setMoreOpen(false)
    setCopyMode("archive")
    setNotice(blankNotice)
    setPastMidnight(false)
    setRenameOpen(false)
    setManageOpen(false)
    setMarkOpen(false)
    // 待处理直达：带着问题项 id 进来时直接升起那张项目卡（项还在才升）。
    const focusOn = (loaded) => {
      if (focusItemId && loaded?.entry?.items?.some((row) => row.id === focusItemId)) {
        setPickedItemId(focusItemId)
        setActiveItemId(focusItemId)
      }
    }
    // 开单类接口的返回就是这张单的最新视图：带着进来就不再拉第一次。
    if (initial?.entry && initial.entry.id === entryId) {
      applyResult(initial)
      focusOn(initial)
      return undefined
    }
    api
      .entry(entryId)
      .then((result) => {
        if (!gone) {
          applyResult(result)
          focusOn(result)
        }
      })
      .catch((err) => {
        if (!gone) {
          if (isPastMidnightError(err)) {
            setPastMidnight(true)
            setNotice(pastMidnightNotice)
          } else {
            setNotice({ text: err.message || "未能保存", tone: "error" })
          }
        }
      })
    return () => {
      gone = true
    }
  }, [entryId, initial, applyResult, focusItemId])

  // 病人页自己的同步重试：断网时每 5 秒对账一次，恢复后提示自然消失。
  const scheduleSyncRetry = useCallback(function retry() {
    clearTimeout(syncRetryRef.current)
    syncRetryRef.current = setTimeout(() => {
      if (!mountedRef.current) return
      if (pendingRef.current || queueDepthRef.current > 0) {
        retry()
        return
      }
      api
        .entry(entryId)
        .then((result) => {
          if (!mountedRef.current) return
          applyResult(result)
          setNotice(blankNotice)
        })
        .catch((err) => {
          if (!mountedRef.current) return
          if (isPastMidnightError(err)) {
            setPastMidnight(true)
            setNotice(pastMidnightNotice)
            return
          }
          retry()
        })
    }, 5000)
  }, [applyResult, entryId])

  // 初次打开会主动取单，别为此前的推送重复拉同一张单。
  // 带着现成快照进来的，仍须补上分包加载期间的推送。
  const handledPulse = useRef(initial?.entry ? 0 : pulse)
  useEffect(() => {
    if (!pulse || pulse === handledPulse.current) return
    handledPulse.current = pulse
    if (queueDepthRef.current > 0 || pendingRef.current) {
      staleRef.current = true
      return
    }
    if (!mountedRef.current) return
    api
      .entry(entryId)
      .then(applyResult)
      .catch((err) => {
        if (!mountedRef.current) return
        if (isPastMidnightError(err)) {
          setPastMidnight(true)
          setNotice(pastMidnightNotice)
          return
        }
        setNotice({ text: `同步失败：${err instanceof Error ? err.message : "网络不通"}，稍后自动重试`, tone: "error" })
        scheduleSyncRetry()
      })
  }, [pulse, entryId, applyResult, scheduleSyncRetry])

  // 撤销条停 10 秒，过了就沉下去：滑错手后有足够时间反应，又不会一直挂着。
  useEffect(() => {
    if (!undo) return undefined
    const timer = setTimeout(() => setUndo(null), 10_000)
    return () => clearTimeout(timer)
  }, [undo])

  function refreshIfStale() {
    if (!staleRef.current || queueDepthRef.current > 0) return
    if (!mountedRef.current) return
    staleRef.current = false
    api
      .entry(entryId)
      .then((result) => {
        if (mountedRef.current) applyResult(result)
      })
      .catch((err) => {
        if (!mountedRef.current) return
        if (isPastMidnightError(err)) {
          setPastMidnight(true)
          setNotice(pastMidnightNotice)
          return
        }
        scheduleSyncRetry()
      })
  }

  async function reloadEntryKeepNotice() {
    try {
      const latest = await api.entry(entryId)
      if (mountedRef.current) applyResult(latest)
    } catch (err) {
      if (isPastMidnightError(err) && mountedRef.current) {
        setPastMidnight(true)
        setNotice(pastMidnightNotice)
      }
    }
  }

  function enqueue(task) {
    queueDepthRef.current += 1
    const run = tailRef.current.then(task, task)
    tailRef.current = run.then(
      () => {
        queueDepthRef.current = Math.max(0, queueDepthRef.current - 1)
        if (queueDepthRef.current === 0) refreshIfStale()
      },
      () => {
        queueDepthRef.current = Math.max(0, queueDepthRef.current - 1)
        if (queueDepthRef.current === 0) refreshIfStale()
      },
    )
    return run
  }

  function mutate(work, options = {}) {
    return enqueue(async () => {
      if (!mountedRef.current) return false
      pendingRef.current = true
      setPending(true)
      try {
        const result = await work()
        if (!mountedRef.current) return true
        applyResult(result)
        options.onSuccess?.(result)
        setNotice(options.success ? { text: options.success, tone: "ok" } : blankNotice)
        return true
      } catch (err) {
        if (!mountedRef.current) return false
        if (isPastMidnightError(err)) {
          setPastMidnight(true)
          setNotice(pastMidnightNotice)
          return false
        }
        const failText = isConflictError(err)
          ? err.message || "别人刚改过这张单，请重新拉取"
          : options.fail || err?.message || "未能保存"
        setNotice({ text: failText, tone: "error" })
        // 改单失败（尤其重排/冲突）后拉回服务器清单，别停在过期预览上。
        await reloadEntryKeepNotice()
        return false
      } finally {
        pendingRef.current = false
        if (mountedRef.current) setPending(false)
      }
    })
  }

  function markPastMidnight() {
    setPastMidnight(true)
    setNotice(pastMidnightNotice)
  }

  // 草稿与基线一致（没有未保存改动）就删掉；有改动才留，连同打开时的基线一起留。
  function keepInstructionDraft(item, draft) {
    if (!draft) {
      instructionDraftsRef.current.delete(item.id)
      return
    }
    if (JSON.stringify(draft.values) === JSON.stringify(draft.base)) {
      instructionDraftsRef.current.delete(item.id)
      return
    }
    instructionDraftsRef.current.set(item.id, draft)
  }

  function keepEquipmentDraft(itemId, values) {
    if (!values) {
      equipmentDraftsRef.current.delete(itemId)
      return
    }
    equipmentDraftsRef.current.set(itemId, values)
  }

  // 非阻塞离开：返回默认「只改今天」，一次返回就出去；今天确实改过内容时，
  // 给今日单一条被动的「也记回病症」提示，想长期沿用再点，不强制任何人回答存档问题。
  function handleBack() {
    if (pastMidnight) {
      onBack()
      return
    }
    if (backLock.current) return
    backLock.current = true
    return enqueue(async () => {
      if (!mountedRef.current) return
      pendingRef.current = true
      setPending(true)
      try {
        const left = await api.leave(entryId, false)
        if (!mountedRef.current) return
        onBack(left, (left.entry?.offerRemember ?? entry?.leaveAsk)
          ? { remember: { entryId, patientName: patientTitle(left.entry.patientName, left.entry.patientTag) } }
          : undefined)
      } catch (err) {
        if (!mountedRef.current) return
        // 过了零点别再 leave：提示后返回键直接回今日单。
        if (isPastMidnightError(err)) {
          markPastMidnight()
          return
        }
        // 网络断了：非阻塞离开就是一次返回，不在门口把人卡住。
        // 服务器端 leave 只是确认/回写，没送达不会丢已完成的项目状态。
        if (!err?.status) {
          onBack()
          return
        }
        setNotice({ text: "未能保存", tone: "error" })
      } finally {
        pendingRef.current = false
        backLock.current = false
        if (mountedRef.current) setPending(false)
      }
    })
  }

  function switchMode(mode) {
    if (pending || mode === addMode) return
    if (batchMode && selection.targets.length && !window.confirm("放弃这组尚未确认的选择？")) return
    setSelection(EMPTY_SELECTION)
    setAssessmentDay("")
    setSpotTarget(null)
    setInspect(null)
    setReselecting(false)
    setNotice(blankNotice)
    if (mode !== "manual") setTucked(false)
    setAddMode(mode)
    lowerRef.current?.scrollTo(0, 0)
  }

  function toggleBatch(row) {
    if (pending || (selection.targets.length && selection.version !== entry.version)) return
    setNotice(blankNotice)
    setSelection((last) => {
      const other = last.targets.filter((item) => batchKey(item) !== batchKey(row))
      return {
        version: entry.version,
        targets: other.length === last.targets.length ? [...other, row] : other,
      }
    })
  }

  function saveBatch(input) {
    if (pendingRef.current) return
    const text = `已安排 ${input.targets.length} 项`
    return mutate(() => api.applyBodyBatch(entryId, input), {
      onSuccess: (result) => {
        const last = input.targets.at(-1)
        setPickedItemId(last.itemId || result.entry.items.at(-1)?.id)
        setSelection(EMPTY_SELECTION)
        setAddMode("manual")
        lowerRef.current?.scrollTo(0, 0)
        if (result.undoToken) onUndoable?.({ text, entryId, undoToken: result.undoToken })
      },
    })
  }

  function selectedLatest(result) {
    setPickedItemId(result.entry.items.at(-1)?.id)
    lowerRef.current?.scrollTo(0, 0)
  }

  function openItem(itemId, teaching = false) {
    setNotice(blankNotice)
    closeSheets()
    setTeachingId(teaching ? itemId : null)
    setPickedItemId(itemId)
    setActiveItemId(itemId)
  }

  async function onSelect(targetId, side) {
    if (!entry) return
    const target = targetById(targetId)
    const pickedSide = hasSides(target) ? side || null : null
    if (assessing) {
      const spot = { targetId, side: pickedSide }
      if (pending || !parseTodayMark(spot)) return
      if (assessmentDay && !findTodayMark(assessmentSpots, targetId, pickedSide)) {
        setNotice({ text: "这次就诊没有标记该处", tone: "ok" })
        return
      }
      setNotice(blankNotice)
      setSpotTarget(spot)
      return
    }

    // 尚未定主诉的旧单也可以从人体查看已有项目；新增前仍须先定主诉。
    const existing = itemsOnSpot(entry.items, targetId, pickedSide)
    if (reselecting || (!entry.chiefSiteId && !existing.length)) {
      if (!allowsChief(target)) {
        setNotice({ text: "请先点膝盖、腰、肩或颈", tone: "error" })
        return
      }
      const ok = await mutate(() => api.setChief(entryId, targetId, pickedSide))
      if (ok) setReselecting(false)
      return
    }

    if (batchMode) {
      if (!allowsWork(target) || (hasSides(target) && !pickedSide)) {
        setNotice({ text: "多选只用于手动项目，请点肌肉或节点", tone: "error" })
        return
      }
      const matches = entry.items.filter((item) => item.targetId === targetId &&
        (!item.side || item.side === pickedSide) && !isEquipmentItem(item))
      if (matches.length > 1 || (matches.length && !batchAvailable(matches[0]))) {
        setNotice({ text: matches.length > 1 ? "此处有多个项目，请在「已有项目」按序号选择" : "已完成或暂停的项目不能批量修改", tone: "error" })
        return
      }
      toggleBatch({ targetId, side: pickedSide, itemId: matches[0]?.id })
      return
    }

    // 设备模式先于普通下手判断：膝/颈这类 equipmentCapable 主诉区域
    // 也能作为设备作用目标，同一点击不再解释成“重选主诉”。
    if (addMode === "equipment") {
      if (!allowsEquipment(target)) {
        setNotice({ text: "此处没有可选设备或动作，请点其他部位", tone: "error" })
        return
      }
      if (hasSides(target) && !pickedSide) {
        setNotice({ text: "这个部位需要明确的左侧或右侧，请从人体侧面点选", tone: "error" })
        return
      }
      setNotice(blankNotice)
      setReselecting(false)
      closeSheets()
      setEquipmentTarget({ targetId, side: pickedSide })
      return
    }

    if (existing.length) {
      setNotice(blankNotice)
      closeSheets()
      setPickedItemId(existing[0].id)
      setBodyGroup({ targetId, side: pickedSide })
      return
    }
    if (targetId === entry.chiefSiteId) {
      if (hasSides(target) && pickedSide && pickedSide !== (entry.chiefSide || null)) {
        await mutate(() => api.setChief(entryId, targetId, pickedSide))
        return
      }
      setNotice(blankNotice)
      setReselecting(true)
      return
    }

    // 普通下手仍只收 allowsWork；膝/颈不会因为 equipmentCapable 被塞进普通下手网格。
    if (allowsWork(target)) {
      if (hasSides(target) && !pickedSide) {
        setNotice({ text: "这个部位需要明确的左侧或右侧，请从人体侧面点选", tone: "error" })
        return
      }
      await mutate(() => api.addItem(entryId, targetId, pickedSide), { onSuccess: selectedLatest })
    }
  }
  onSelectRef.current = onSelect

  function personLabel(person) {
    return me?.id === person.id ? `${person.name} · 我` : person.name
  }

  function beginInspect(itemId) {
    const item = entry?.items?.find((row) => row.id === itemId)
    if (!highlightTargets(item).length) return
    setNotice(blankNotice)
    closeSheets()
    setTucked(false)
    setReselecting(false)
    setInspect(itemId)
  }

  function closeSheets() {
    if (equipmentTarget) setAddMode("manual")
    setAssignOpen(false)
    setItemAssignId(null)
    setActiveItemId(null)
    setBodyGroup(null)
    setSpotTarget(null)
    setEquipmentTarget(null)
    setReplacingItemId(null)
    setCopyOpen(false)
    setSaveTmplOpen(false)
    setApplyTmplOpen(false)
    setListOpen(false)
    setNoteOpen(false)
    setAssessmentOpen(false)
    setHistoryOpen(false)
    setRenameOpen(false)
    setManageOpen(false)
    setMoreOpen(false)
    setMarkOpen(false)
  }

  function closeEquipmentPicker() {
    // 取消设备选择也回手工模式：下一次点人体按普通加项解释。
    setEquipmentTarget(null)
    setReplacingItemId(null)
    setAddMode("manual")
  }

  function closeTopSheet() {
    // 设备替换叠在项目卡上，单项派工叠在部位组上：返回只撤最上层，保留下层草稿。
    if (equipmentTarget || replacingItemId) {
      closeEquipmentPicker()
      return
    }
    if (itemAssignId) {
      setItemAssignId(null)
      return
    }
    if (activeItemId) {
      setActiveItemId(null)
      return
    }
    if (bodyGroup) {
      setBodyGroup(null)
      return
    }
    // 其余弹层是替换关系（例如更多 → 改姓名），一次只存在一层。
    closeSheets()
  }

  function openListPicker() {
    switchMode("manual")
    setNotice(blankNotice)
    closeSheets()
    setListOpen(true)
  }

  async function submitCondition(event) {
    event.preventDefault()
    const ok = await mutate(() => api.addCondition(entryId, conditionName.trim()))
    if (ok) setConditionName("")
  }

  async function submitCopy() {
    const conditionOk = (entry?.conditionIds || []).includes(copyConditionId)
    if (!conditionOk || !copyPatientId) {
      setNotice({ text: "先选择病症和病人", tone: "error" })
      return
    }
    const fromToday = copyMode === "today"
    const ok = await mutate(
      () => api.copyCondition(copyConditionId, copyPatientId, fromToday ? { fromToday: true } : {}),
      {
        success: fromToday ? "已复制今天这套，派给谁要重新填" : "已复制，派给谁要重新填",
      },
    )
    if (ok) {
      setCopyPatientId("")
      setCopyOpen(false)
    }
  }

  // 左滑去掉之后给反悔的机会：先删，撤销用 restore 把完整快照插回原位。
  function removeWithUndo(itemId) {
    let index, item, afterIds
    function capture(items) {
      index = items.findIndex((row) => row.id === itemId)
      item = index >= 0 ? itemSnapshot(items[index]) : null
      // 撤销校验用：删完之后清单本来的样子，服务端对得上才按原位插回。
      afterIds = items.filter((row) => row.id !== itemId).map((row) => row.id)
    }
    capture(entry?.items || [])
    let removedElsewhere = false
    setUndo(null)
    return mutate(
      () =>
        api.removeItem(entryId, itemId, entry?.version).catch(async (err) => {
          // 撞单（409）先重拉：项还在就自动再删一次；已经没了说明别人删过，也算达成。
          if (!isConflictError(err)) throw err
          const fresh = await api.entry(entryId)
          const stillThere = fresh.entry?.items?.some((row) => row.id === itemId)
          if (!stillThere) {
            removedElsewhere = true
            return fresh
          }
          // 重试删的是最新版：撤销也必须还原这份，不能复活旧剂量、旧派工或旧顺序。
          capture(fresh.entry.items)
          return api.removeItem(entryId, itemId, fresh.entry?.version)
        }),
      { fail: "未能保存" },
    ).then((ok) => {
      if (ok && item && !removedElsewhere) setUndo({ item, index, afterIds })
    })
  }

  function undoRemove() {
    const target = undo
    if (!target) return
    setUndo(null)
    mutate(() => api.restoreItem(entryId, target.index, target.item, target.afterIds), {
      success: "已恢复",
      fail: "未能恢复",
    })
  }

  async function submitTemplate(event) {
    event.preventDefault()
    const conditionId =
      (entry?.conditionIds || []).length === 1 ? entry.conditionIds[0] : entry?.focusConditionId || null
    const ok = await mutate(() => api.saveTemplateFromEntry(entryId, conditionId, templateName.trim(), templateShortName), {
      success: "已存为模板",
    })
    if (ok) {
      setTemplateName("")
      setSaveTmplOpen(false)
    }
  }

  function applyTemplate(templateId) {
    // 服务端的 undoToken 不能丢：病人页里套模板同样可以在 10 分钟内撤销。
    let undoToken = null
    mutate(async () => {
      const result = await api.applyTemplateToEntry(entryId, templateId, { side: templateSide || undefined, mode: templateMode, expectedVersion: entryVersionRef.current })
      undoToken = result.undoToken || null
      return result
    }, { success: "模板已加入今天" }).then((ok) => {
      if (!ok) return
      setApplyTmplOpen(false)
      if (undoToken) onUndoable?.({ text: "已套用模板", entryId, undoToken })
    })
  }

  function addWorkItem(targetId, side) {
    if (!entry?.chiefSiteId) {
      setNotice({ text: "先点要治的地方", tone: "error" })
      return
    }
    mutate(() => api.addItem(entryId, targetId, side), { success: `已加 ${targetTitle(targetId, side)}`, onSuccess: selectedLatest })
  }

  // 「说一句」的解析结果一次入库，面板留着继续说下一句。
  function quickAddParsed(parsed, afterSave) {
    if (parsed.issues?.length || parsed.unknown?.length) {
      setNotice({ text: "还有未确认的内容，请改清楚再提交", tone: "error" })
      return
    }
    // 解析器允许“没说侧别”，但器械项服务端是严格侧别；提交前统一把可侧化项落实成左/右。
    const safeParsed = normalizeQuickOrderSides(parsed, {
      chiefSide: entry?.chiefSide,
      chiefSiteId: entry?.chiefSiteId,
    })
    if (safeParsed.items.length && !safeParsed.chief && !entry?.chiefSiteId) {
      setNotice({ text: "先点要治的地方", tone: "error" })
      return
    }
    // 显式带上整批派工和设备字段；items 里的 equipmentTypeId/parameters 原样交给服务端。
    const payload = {
      chief: safeParsed.chief,
      items: safeParsed.items,
      assigneeId: safeParsed.assigneeId || null,
      expectedVersion: entryVersionRef.current,
    }
    mutate(() => api.quickAdd(entryId, payload), {
      success: safeParsed.items.length ? `已加 ${safeParsed.items.length} 项` : "已记要治的地方",
      onSuccess: safeParsed.items.length ? selectedLatest : undefined,
      fail: "未能保存",
    }).then((ok) => {
      if (ok) afterSave?.()
    })
  }

  // 设备编辑只 patch 当前项的 parameters / equipmentUnitId，不在这里换设备类型或模板。
  function saveActiveEquipmentParameters(parameters) {
    if (!activeItem || !activeEquipment || pending) return
    return mutate(
      () => withVersion((v) => api.patchItem(entryId, activeItem.id, { parameters }, v)),
      { success: "设备参数已保存", fail: "未能保存" },
    )
  }

  function selectActiveEquipmentUnit(equipmentUnitId) {
    if (!activeItem || !activeEquipment || pending) return
    return mutate(
      () => withVersion((v) => api.patchItem(entryId, activeItem.id, { equipmentUnitId }, v)),
      {
        success: equipmentUnitId ? "已切换机台" : "已改为自动分配",
        fail: "未能保存",
      },
    )
  }

  // 开始/结束使用只改当前设备项。409（机台占用/使用中换机）由 mutate 保留错误并 reload 当前单。
  function setActiveEquipmentStarted(started) {
    if (!activeItem || !activeEquipment || pending) return
    return mutate(
      () => withVersion((v) => api.patchItem(entryId, activeItem.id, { started }, v)),
      {
        success: started ? "已开始使用设备" : "已结束使用",
        fail: "未能保存",
      },
    )
  }

  // 设备编辑器里的“更换设备或动作”：保留活动项卡，在上层打开替换模式 Picker。
  function requestEquipmentReplace() {
    if (!activeItem || !activeEquipment || pending) return
    setNotice(blankNotice)
    setReplacingItemId(activeItem.id)
    setEquipmentTarget({ targetId: activeItem.targetId, side: activeItem.side || null })
  }

  // 设备/模板选择完成后只调用一次 addItem；服务端负责默认参数、自动机台和模板关联目标。
  function addEquipmentChoice(extra, label) {
    if (!equipmentTarget || pending) return
    mutate(() => api.addItem(entryId, equipmentTarget.targetId, equipmentTarget.side, extra), {
      onSuccess: selectedLatest,
      success: `已加 ${label || "设备项"}`,
      fail: "未能保存",
    }).then((ok) => {
      // 设备加完自动回手工模式：下一次点人体含义不变，不会又弹一次设备选择。
      if (ok) {
        setEquipmentTarget(null)
        setAddMode("manual")
      }
    })
  }

  // 替换模式：一次 POST replace，成功后同时关闭 Picker 和活动项操作卡；失败留在原地显示错误。
  function replaceEquipmentChoice(extra, label) {
    if (!equipmentTarget || !replacingItemId || pending) return
    const selection = {
      targetId: equipmentTarget.targetId,
      side: equipmentTarget.side,
      ...extra,
    }
    return mutate(
      () => withVersion((v) => api.replaceItem(entryId, replacingItemId, selection, v)),
      { success: `已更换为 ${label || "新设备"}` },
    ).then((ok) => {
      if (!ok) return
      setEquipmentTarget(null)
      setReplacingItemId(null)
      setActiveItemId(null)
      setAddMode("manual")
    })
  }

  async function submitNote(event) {
    event.preventDefault()
    const ok = await mutate(
      async () => {
        await api.setPatientNote(entry.patientId, noteText)
        return api.entry(entryId)
      },
      { success: "备注已存", fail: "未能保存" },
    )
    if (ok) setNoteOpen(false)
  }

  async function saveAssessment(values, expectedVersion) {
    const ok = await mutate(() => api.setAssessment(entryId, values, expectedVersion), {
      success: values.findings.trim() || values.pending.trim() ? "评估笔记已保存" : "评估笔记已清空",
    })
    if (ok) {
      assessmentDraftRef.current = null
      setAssessmentOpen(false)
    }
  }

  async function submitRename(event) {
    event.preventDefault()
    const trimmed = renameText.trim()
    if (!trimmed) {
      setNotice({ text: "请填写病人姓名", tone: "error" })
      return
    }
    // 和服务端同一条规则先在本地过一遍：撞车就当场说清怎么办，不发注定失败的请求。
    const clash = patientIdentityClash(patients, { name: trimmed, code: renameCode, exceptId: entry.patientId })
    if (clash) {
      setNotice({ text: patientIdentityMessage(clash, trimmed, renameCode), tone: "error" })
      return
    }
    const ok = await mutate(
      async () => {
        await api.renamePatient(entry.patientId, trimmed, renameCode.trim())
        return api.entry(entryId)
      },
      { success: "姓名已存", fail: "未能保存" },
    )
    if (ok) setRenameOpen(false)
  }

  function archivePatient() {
    if (!window.confirm(`把「${patientTitle(entry.patientName, entry.patientTag)}」归档？之后不会出现在加入病人列表里，今日单和历史仍保留。`)) {
      return
    }
    mutate(
      async () => {
        await api.setPatientArchived(entry.patientId, true)
        return api.entry(entryId)
      },
      { success: "已归档", fail: "未能保存" },
    ).then((ok) => {
      if (ok) setManageOpen(false)
    })
  }

  function unarchivePatient() {
    mutate(
      async () => {
        await api.setPatientArchived(entry.patientId, false)
        return api.entry(entryId)
      },
      { success: "已取消归档", fail: "未能保存" },
    ).then((ok) => {
      if (ok) setManageOpen(false)
    })
  }

  function removeUnusedCondition(condition) {
    if (!window.confirm(`删除病症「${condition.name}」？只有从没上过任何一天单的病症才能删。`)) {
      return
    }
    mutate(
      async () => {
        await api.deleteCondition(entry.patientId, condition.id)
        return api.entry(entryId)
      },
      { fail: "未能删除" },
    )
  }

  function dropToday() {
    if (pastMidnight) {
      onBack()
      return
    }
    if (!window.confirm(`把「${patientTitle(entry.patientName, entry.patientTag)}」从今日单拿掉？`)) {
      return
    }
    if (backLock.current) return
    backLock.current = true
    return enqueue(async () => {
      if (!mountedRef.current) return
      pendingRef.current = true
      setPending(true)
      try {
        await api.leave(entryId, false)
        // dropEntry 的返回是去掉这张单之后的今日单视图，同样直接带回。
        const dropped = await api.dropEntry(entryId)
        if (!mountedRef.current) return
        onBack(dropped)
      } catch (err) {
        if (!mountedRef.current) return
        if (isPastMidnightError(err)) {
          markPastMidnight()
          return
        }
        setNotice({ text: "未能保存", tone: "error" })
        await reloadEntryKeepNotice()
      } finally {
        pendingRef.current = false
        backLock.current = false
        if (mountedRef.current) setPending(false)
      }
    })
  }

  // 过了零点还在治：把昨天没做完的就地接进今天，不用退出去加入病人里翻找。
  function carryIntoToday() {
    if (!entry && !entryId) return
    if (backLock.current) return
    backLock.current = true
    return enqueue(async () => {
      if (!mountedRef.current) return
      pendingRef.current = true
      setPending(true)
      try {
        // 返回值就是接好后的最新视图，直接带回今日单。
        const carried = await api.carryUnfinished(entry?.patientId, entryId)
        if (!mountedRef.current) return
        onBack(carried)
      } catch (err) {
        if (!mountedRef.current) return
        if (isPastMidnightError(err)) return
        setNotice({ text: err?.message || "未能接进今天", tone: "error" })
      } finally {
        pendingRef.current = false
        backLock.current = false
        if (mountedRef.current) setPending(false)
      }
    })
  }

  // 过了零点：无论有没有加载出 entry，都给退回今日单的出路，不再 leave。
  if (!entry || pastMidnight) {
    return (
      <main className="patient-day">
        <header className="patient-top">
          <button type="button" className="back" onClick={pastMidnight ? onBack : handleBack}>
            返回
          </button>
        </header>
        <p className={notice.text ? "patient-notice is-error" : "patient-status"}>
          {pastMidnight ? pastMidnightNotice.text : notice.text || "正在打开…"}
        </p>
        {pastMidnight ? (
          <button type="button" className="primary patient-carry" disabled={pending} onClick={carryIntoToday}>
            把这张单没做完的接到今天
          </button>
        ) : null}
        {notice.text && pastMidnight && notice.text !== pastMidnightNotice.text ? <p className="patient-notice is-error">{notice.text}</p> : null}
      </main>
    )
  }

  const activeItem = entry.items?.find((item) => item.id === activeItemId) || null
  const pickedItem = entry.items.find((item) => item.id === pickedItemId && !item.done) || entry.items.find((item) => !item.done)
  const assignItem = entry.items?.find((item) => item.id === itemAssignId) || null
  const bodyGroupItems = bodyGroup
    ? itemsOnSpot(entry.items, bodyGroup.targetId, bodyGroup.side)
    : []
  const entryConditions = (entry.conditionIds || [])
    .map((id) => entry.conditions?.find((condition) => condition.id === id))
    .filter(Boolean)
  const names = conditionText(entry)
  const covering =
    assignOpen ||
    Boolean(assignItem) ||
    Boolean(bodyGroup) ||
    Boolean(equipmentTarget) ||
    copyOpen ||
    saveTmplOpen ||
    applyTmplOpen ||
    listOpen ||
    noteOpen ||
    assessmentOpen ||
    historyOpen ||
    renameOpen ||
    manageOpen ||
    moreOpen ||
    markOpen ||
    Boolean(activeItem)
  const activeEquipmentType = activeItem
    ? equipmentTypes.find((type) => type.id === activeItem.equipmentTypeId) || null
    : null
  const activeEquipment = Boolean(activeItem && isEquipmentItem(activeItem))
  const activeLinkedTitles = activeEquipment ? linkedTargetTitles(activeItem) : []
  // 项目卡里也能记今天的疼和限制，不依赖人体点选（设备模式、模型失败时同样可用）。
  // 这里在早退之后，不能再用 hook：直接算，量很小。
  const activeMarkTarget = (() => {
    if (!activeItem) return null
    const parsed = parseTodayMark({ targetId: activeItem.targetId, side: activeItem.side || null })
    return parsed ? { targetId: parsed.targetId, side: parsed.side } : null
  })()
  // 主诉本身的「今天」：还没有治疗项目、或人体加载失败时也能录入。
  const chiefMarkTarget = entry.chiefSiteId
    ? parseTodayMark({ targetId: entry.chiefSiteId, side: entry.chiefSide || null })
    : null
  // 器械参数设备用 schema 表单，不再显示不适用的组次；手工项仍保留分钟剂量。
  const showActiveDose = !activeEquipment || activeEquipmentType?.doseMode === "setsReps"
  const activeEquipmentEditorKey = activeItem
    ? `${activeItem.id}:${activeItem.equipmentTypeId || "legacy"}:${JSON.stringify(activeItem.parameters || {})}`
    : ""
  const chiefTitle = entry.chiefSiteId
    ? targetTitle(entry.chiefSiteId, hasSides(targetById(entry.chiefSiteId)) ? entry.chiefSide : null)
    : ""
  const choosingChief = !assessing && ((!chiefTitle && !entry.items.length) || reselecting)
  const subtitle = [
    entryConditions.length <= 1 && names !== chiefTitle && names !== chiefTitle.replace(/膝盖$/, "膝") && names !== "新病症" && names,
    entry.bedLabel, entry.sequential && "按顺序执行",
  ].filter(Boolean).join(" · ")
  const progress = `${entry.items.filter((row) => row.done).length}/${entry.items.length}`
  const focusName = entryConditions.length
    ? (entryConditions.find((condition) => condition.id === entry.focusConditionId) || entryConditions[0]).name
    : ""
  const firstUndone = (entry.items || []).findIndex((item) => !item.done)
  const unusedConditions = (entry.conditions || []).filter(
    (condition) => !(entry.conditionIds || []).includes(condition.id),
  )
  // 改名会不会和别人撞车（同名必须带不同编号）：用和服务端同一条规则，提交按钮先灰掉。
  const renameClash = renameText.trim()
    ? patientIdentityClash(patients, { name: renameText, code: renameCode, exceptId: entry.patientId })
    : null
  const renameClashText = renameClash ? patientIdentityMessage(renameClash, renameText.trim(), renameCode) : ""
  const inspectNames = []
  {
    const seen = new Set()
    for (const row of inspectFocus) {
      const name = targetTitle(row.targetId, row.side)
      if (!name || seen.has(name)) continue
      seen.add(name)
      inspectNames.push(name)
    }
  }

  return (
    <main className={`patient-day body-workspace${batchMode || assessing ? " is-mapping" : ""}${choosingChief ? " is-choosing" : ""}`}>
      <header className="patient-top">
        <div className="patient-title-line">
          <button type="button" className="back" onClick={batchMode || assessing ? () => switchMode("manual") : reselecting ? () => setReselecting(false) : handleBack}>
            <Icon name="back" size={24} /><span className="sr-only">返回</span>
          </button>
          <h1>{patientTitle(entry.patientName, entry.patientTag)}</h1>
          {subtitle ? <p className="patient-conditions">{subtitle}</p> : null}
          {(chiefTitle || entry.items.length > 0) && !assessing ? (
            <button type="button" className="body-chief" disabled={pending || batchMode}
              onClick={() => { switchMode("manual"); setInspect(null); setTucked(false); setReselecting(!reselecting); lowerRef.current?.scrollTo(0, 0) }}>
              {reselecting ? "取消重选" : chiefTitle ? `要治 ${chiefTitle}` : "选主诉"}
              {!batchMode && !reselecting ? <Icon name="down" size={15} /> : null}
            </button>
          ) : null}
          {!batchMode && !assessing ? (
            <button type="button" className="patient-more" title="更多" aria-haspopup="dialog" disabled={pending}
              onClick={() => { setNotice(blankNotice); closeSheets(); setMoreOpen(true) }}>
              <Icon name="more" size={22} /><span className="sr-only">更多</span>
            </button>
          ) : null}
        </div>
        {live === false ? (
          <p className="patient-offline" role="status">连接断了，正在重连…恢复后自动刷新</p>
        ) : null}
        {entry.archived ? <p className="muted">已归档 · 不会出现在加入病人列表</p> : null}
        {entry.note ? (
          <p className="patient-note" role="note">{`⚠ ${entry.note}`}</p>
        ) : null}
        {entryConditions.length > 1 && !assessing ? (
          <div className="patient-focus">
            {entryConditions.map((condition) => (
              <button
                key={condition.id}
                type="button"
                className={entry.focusConditionId === condition.id ? "patient-chip is-on" : "patient-chip"}
                disabled={pending || (batchMode && selection.targets.length > 0)}
                onClick={() => mutate(() => api.setFocus(entryId, condition.id))}
              >
                {condition.name}
              </button>
            ))}
          </div>
        ) : null}
      </header>

      <div className={["patient-stage", modelTucked ? "is-tucked" : "", inspectNames.length ? "is-inspecting" : ""].filter(Boolean).join(" ")}>
        {modelTucked ? (
          <div className="patient-stage-tucked">
            <span>治疗清单 · 已完成 {progress}</span>
            {/* 收起/展开是纯本地状态，不等保存：开单慢时也要能马上把清单放大。 */}
            <button type="button" className="secondary" onClick={() => setModelTucked(false)}>
              展开人体
            </button>
          </div>
        ) : (
          <>
            {!batchMode && !assessing && !reselecting && entry.items.length > 0 ? (
              <button type="button" className="patient-stage-tuck" disabled={pending && addMode !== "manual"}
                onClick={() => { switchMode("manual"); setInspect(null); setModelTucked(true) }}
                title="收起人体，展开清单" aria-label={`收起人体，展开清单，已完成 ${progress}`}>
                <Icon name="list" size={17} />清单 {progress}
              </button>
            ) : null}
            {/* 人体包尚未下载时给一块和画布同高的占位，避免清单跳动；清单本身照常可操作。 */}
            <ErrorBoundary
              fallback={({ retry }) => (
                <div className="patient-stage-fallback" role="status">
                  <p>人体暂时不可用</p>
                  <p className="muted">清单、搜索和派工照常可用</p>
                  <button type="button" className="secondary" onClick={retry}>重试（重新载入）</button>
                </div>
              )}
            >
              <Suspense
                fallback={(
                  <div className="patient-stage-fallback" role="status">
                    <p>正在加载人体…</p>
                    <p className="muted">清单和搜索可以先用来开单</p>
                  </div>
                )}
              >
                <BodyStage
                  chiefSiteId={assessing ? null : entry.chiefSiteId}
                  chiefSide={entry.chiefSide}
                  items={modelItems}
                  selectedTargets={batchMode ? selection.targets : null}
                  assessmentSpots={assessing ? assessmentSpots : null}
                  painByOrder={inspectNames.length ? NO_MODEL_PAIN : modelPain}
                  painKeyByOrder={inspectNames.length ? NO_MODEL_PAIN : modelPainKeys}
                  highlightTargets={inspectFocus}
                  reselecting={reselecting}
                  onSelect={stableSelect}
                />
              </Suspense>
            </ErrorBoundary>
          </>
        )}
        {inspectNames.length ? (
          <div className="patient-inspect" role="status">
            <p className="patient-inspect-names">{inspectNames.join("、")}</p>
            <button type="button" className="patient-inspect-exit" onClick={() => setInspect(null)}>
              退出
            </button>
          </div>
        ) : null}
      </div>

      <div className="patient-panel">
        {!choosingChief && !modelTucked ? (
          <div className="body-toolbar">
            <div className="patient-mode-switch" role="group" aria-label="人体点选模式">
              {[["manual", "手动"], ["batch", "多选"], ["equipment", "设备"], ["assessment", "评估"]].map(([mode, label]) =>
                mode === "assessment" && publicDemo ? null : (
                  <button key={mode} type="button" className={`patient-mode-btn${addMode === mode ? " is-on" : ""}`}
                    aria-pressed={addMode === mode} disabled={pending || (!entry.chiefSiteId && (mode === "batch" || mode === "equipment"))}
                    onClick={() => switchMode(mode)}>{label}</button>
                ),
              )}
            </div>
          </div>
        ) : null}
        <div className="patient-lower" ref={lowerRef}>
          {!covering && !spotTarget ? <Notice notice={notice} /> : null}
          {batchMode ? (
            <BodyBatch entry={entry} staff={staff} selection={selection} pending={pending}
              onToggle={toggleBatch} onPick={onSelect} onReset={() => setSelection(EMPTY_SELECTION)}
              onSubmit={saveBatch} />
          ) : assessing ? (
            <AssessmentMap entry={entry} day={assessmentDay} spots={assessmentSpots} onPick={onSelect}
              onDay={(day) => { setNotice(blankNotice); setAssessmentDay(day) }}
              onNotes={() => { setNotice(blankNotice); setAssessmentOpen(true) }} />
          ) : (
            <>
              {choosingChief ? (
                <>
                  <div className="chief-prompt">
                    <strong>{reselecting ? "重新选择要治的地方" : "先点要治的地方"}</strong>
                    {!reselecting && !publicDemo ? <button type="button" className="today-gear" disabled={pending} onClick={() => switchMode("assessment")}>评估</button> : null}
                    {!reselecting ? (
                      <button type="button" className="today-gear" disabled={pending} onClick={openListPicker}>
                        <Icon name="search" size={16} />加项
                      </button>
                    ) : null}
                  </div>
                  <div className="chief-shortcuts" aria-label="主诉位置">
                    {["knee", "shoulder", "lumbar", "neck"].flatMap((id) =>
                      (hasSides(targetById(id)) ? ["left", "right"] : [null]).map((side) => (
                        <button type="button" key={`${id}:${side}`} disabled={pending} onClick={() => onSelect(id, side)}>
                          {targetTitle(id, side)}
                        </button>
                      )),
                    )}
                  </div>
                </>
              ) : null}
              {addMode === "equipment" && entry.chiefSiteId ? (
                <p className="patient-hint is-mode">点人体部位，选择设备或动作</p>
              ) : !choosingChief && !entry.items.length && !modelTucked ? (
                <p className="patient-hint">点肌肉加项，或切换「多选」一起安排</p>
              ) : null}
              {!choosingChief && addMode === "manual" ? (
                <>
                  <PlanList
                    items={entry.items || []}
                    currentIndex={firstUndone}
                    pickedId={pickedItem?.id}
                    solo={solo}
                    todayMarks={publicDemo ? [] : entry.todayMarks}
                    inspectId={inspectNames.length ? inspect : null}
                    onInspect={beginInspect}
                    onToggle={(item) =>
                      mutate(() => withVersion((v) => api.patchItem(entryId, item.id, { done: !item.done }, v)), {
                        fail: "未能保存",
                      })
                    }
                    onAssign={(item) => {
                      setNotice(blankNotice)
                      closeSheets()
                      setItemAssignId(item.id)
                    }}
                    onOpen={openItem}
                    onRemove={removeWithUndo}
                    onReorder={(orderedIds) =>
                      mutate(() => withVersion((v) => api.reorder(entryId, orderedIds, v)), { fail: "未能保存" })
                    }
                  />
                  <EntryPairings
                    entry={entry}
                    pairings={pairings}
                    pending={pending}
                    compact
                    onPickWork={addWorkItem}
                    onMore={openListPicker}
                  />
                </>
              ) : null}
            </>
          )}
        </div>
        {!batchMode && !assessing ? (
          <>
            {undo ? (
              <div className="patient-undo" role="status">
                <span>{`已去掉 ${targetTitle(undo.item.targetId, undo.item.side)}`}</span>
                <button type="button" className="patient-undo-btn" disabled={pending} onClick={undoRemove}>
                  撤销
                </button>
              </div>
            ) : undoBar}
            {!choosingChief ? (
              <div className="patient-actions">
                {/* 一个「加项」进面板：顶上是说一句，往下是搜名单，不再分两个按钮。 */}
                <button
                  type="button"
                  className={entry.items.length && !solo ? "secondary" : "primary"}
                  disabled={pending}
                  onClick={openListPicker}
                >
                  <Icon name="add" />加项
                </button>
                {entry.items?.length > 0 && !solo ? (
                  <button
                    type="button"
                    className="primary"
                    disabled={pending}
                    onClick={() => {
                      setNotice(blankNotice)
                      closeSheets()
                      setAssignOpen(true)
                    }}
                  >
                    全部派给
                  </button>
                ) : null}
              </div>
            ) : null}
          </>
        ) : null}
      </div>

      {spotTarget && assessing ? (
        <SpotEditor entry={entry} day={assessmentDay} target={spotTarget} pending={pending} notice={notice}
          onClose={() => setSpotTarget(null)}
          onSave={async (spot, version) => {
            const ok = await mutate(() => api.setAssessmentSpot(entryId, spot, version), { success: "本次评估已更新" })
            if (ok) setSpotTarget(null)
          }} />
      ) : null}

      {moreOpen ? (
        <Sheet title="更多" onClose={() => setMoreOpen(false)}>
          <Notice notice={notice} />
          <div className="patient-options">
            <details>
              <summary>执行安排</summary>
              <WorkflowControls key={entry.id} entry={entry} pending={pending} onSave={(input) => mutate(() => api.configureWorkflow(entryId, { ...input, expectedVersion: entryVersionRef.current }), { success: "执行安排已保存" })} />
            </details>
            {chiefMarkTarget && !publicDemo ? (
              <button type="button" className="secondary" disabled={pending} onClick={() => { setMoreOpen(false); setMarkOpen(true) }}>
                记今天 · {chiefTitle}
              </button>
            ) : null}
            {!publicDemo ? (
              <button
                type="button"
                className="secondary"
                aria-label="评估笔记"
                disabled={pending}
                onClick={() => {
                  setNotice(blankNotice)
                  setMoreOpen(false)
                  setAssessmentOpen(true)
                }}
              >
                评估笔记
                {assessmentDraftRef.current ? <small> · 草稿</small> : null}
              </button>
            ) : null}
            {entry.items?.length > 0 ? (
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => {
                  setMoreOpen(false)
                  setTemplateName(focusName)
                  setTemplateShortName("")
                  setSaveTmplOpen(true)
                }}
              >
                存为模板
              </button>
            ) : null}
            {templates.length ? (
              <button
                type="button"
                className="secondary"
                disabled={pending}
                onClick={() => {
                  setMoreOpen(false)
                  setApplyTmplOpen(true)
                }}
              >
                套用模板
              </button>
            ) : null}
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => {
                setMoreOpen(false)
                setNoteText(entry.note || "")
                setNoteOpen(true)
              }}
            >
              备注
            </button>
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => {
                setMoreOpen(false)
                setHistoryOpen(true)
              }}
            >
              来过几次
            </button>
            <details>
              <summary>再加一条病症</summary>
              <form className="patient-add" onSubmit={submitCondition}>
                <input
                  value={conditionName}
                  onChange={(event) => setConditionName(event.target.value)}
                  placeholder="病症名称"
                  aria-label="病症名称"
                  enterKeyHint="done"
                />
                <button type="submit" className="secondary" disabled={pending}>
                  再加一条病症
                </button>
              </form>
            </details>
            {(entry.conditions || [])
              .filter((condition) => !(entry.conditionIds || []).includes(condition.id) && condition.items?.length)
              .map((condition) => (
                <button
                  key={condition.id}
                  type="button"
                  className="secondary"
                  disabled={pending}
                  onClick={() => mutate(() => api.includeCondition(entryId, condition.id))}
                >
                  {`把「${condition.name}」加入今天`}
                </button>
              ))}
            <button
              type="button"
              className="secondary"
              onClick={() => {
                setMoreOpen(false)
                const ids = entry.conditionIds || []
                if (ids.length === 1) setCopyConditionId(ids[0])
                setCopyMode("archive")
                setCopyOpen(true)
              }}
            >
              复制
            </button>
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => {
                setMoreOpen(false)
                setRenameText(entry.patientName || "")
                setRenameCode(entry.patientCode || "")
                setRenameOpen(true)
              }}
            >
              改姓名
            </button>
            <button
              type="button"
              className="secondary"
              disabled={pending}
              onClick={() => {
                setMoreOpen(false)
                setManageOpen(true)
              }}
            >
              档案
            </button>
            <button type="button" className="secondary patient-remove" disabled={pending} onClick={() => {
              setMoreOpen(false)
              dropToday()
            }}>从今日单拿掉</button>
          </div>
          <button type="button" className="secondary" onClick={() => setMoreOpen(false)}>
            收起
          </button>
        </Sheet>
      ) : null}

      {assignOpen ? (
        <Sheet title="全部派给" onClose={() => setAssignOpen(false)}>
          <Notice notice={notice} />
          {entry.lastAssigneeId ? (
            <div className="patient-stack">
              <button
                type="button"
                className="patient-choice is-last"
                disabled={pending}
                onClick={async () => {
                  const ok = await mutate(
                    () => withVersion((v) => api.assignAll(entryId, entry.lastAssigneeId, v)),
                    { fail: "未能保存" },
                  )
                  if (ok) setAssignOpen(false)
                }}
              >
                {`上次：${entry.lastAssigneeName}（照旧）`}
              </button>
            </div>
          ) : null}
          <div className="patient-stack">
            {staff.map((person) => (
              <button
                type="button"
                key={person.id}
                className="patient-choice"
                disabled={pending}
                onClick={async () => {
                  const ok = await mutate(() => withVersion((v) => api.assignAll(entryId, person.id, v)), {
                    fail: "未能保存",
                  })
                  if (ok) setAssignOpen(false)
                }}
              >
                {personLabel(person)}
              </button>
            ))}
          </div>
        </Sheet>
      ) : null}

      {assignItem ? (
        <Sheet title="派给谁" onClose={() => setItemAssignId(null)}>
          <Notice notice={notice} />
          <p className="patient-label">{targetTitle(assignItem.targetId, assignItem.side)}</p>
          <div className="patient-stack">
            {staff.map((person) => (
              <button
                type="button"
                key={person.id}
                className={assignItem.assigneeId === person.id ? "patient-choice is-on" : "patient-choice"}
                aria-pressed={assignItem.assigneeId === person.id}
                disabled={pending}
                onClick={async () => {
                  if (assignItem.assigneeId === person.id) {
                    setItemAssignId(null)
                    return
                  }
                  const ok = await mutate(
                    () => withVersion((v) => api.patchItem(entryId, assignItem.id, { assigneeId: person.id }, v)),
                    { fail: "未能保存" },
                  )
                  if (ok) setItemAssignId(null)
                }}
              >
                {personLabel(person)}
              </button>
            ))}
          </div>
        </Sheet>
      ) : null}

      {bodyGroup && !assignItem ? (
        <Sheet
          title={targetTitle(bodyGroup.targetId, bodyGroup.side)}
          onClose={() => setBodyGroup(null)}
        >
          <Notice notice={notice} />
          {publicDemo ? null : (
            <details className="patient-instructions-details">
              <summary>记今天 · 给执行者的提醒</summary>
              <TodayMarkEditor
                key={`${bodyGroup.targetId}:${bodyGroup.side || "mid"}`}
                mark={findTodayMark(entry.todayMarks, bodyGroup.targetId, bodyGroup.side)}
                target={{ targetId: bodyGroup.targetId, side: bodyGroup.side || null }}
                pending={pending}
                onSave={(draft) => mutate(
                  () => withVersion((v) => api.setTodayMark(entryId, {
                    targetId: bodyGroup.targetId,
                    side: bodyGroup.side,
                    ...draft,
                  }, v)),
                  { success: "已记下今天", fail: "未能保存" },
                )}
              />
            </details>
          )}
          <div className="patient-stack">
            {bodyGroupItems.map((item) => {
              const equipment = isEquipmentItem(item)
              const linked = linkedTargetTitles(item)
              const detail = equipment
                ? [
                    item.equipmentSummary || "器械",
                    item.exerciseName ? doseLabel("equipment", item.dose) : "",
                    linked.length ? `关联 ${linked.join(" · ")}` : "",
                    item.done ? "已完成" : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")
                : [doseLabel(item.technique, item.dose), item.done ? "已完成" : ""].filter(Boolean).join(" · ")
              return (
                <div key={item.id} className={item.done ? "patient-body-item is-done" : "patient-body-item"}>
                  <button
                    type="button"
                    className="patient-body-item-main"
                    disabled={pending}
                    onClick={() => openItem(item.id)}
                  >
                    <span className="patient-body-item-title">
                      {`${entry.items.indexOf(item) + 1}. ${equipment ? item.exerciseName || item.equipmentTypeName || "器械" : `${techniqueLabel(item.technique)} · ${directionLabel(item.direction)}`}`}
                    </span>
                    <span className="patient-body-item-meta">{detail}</span>
                  </button>
                  <button type="button" className="today-gear" onClick={() => openItem(item.id, true)}>带教</button>
                  {!solo ? (
                    <button
                      type="button"
                      className={item.assigneeId ? "patient-who" : "patient-who is-empty"}
                      disabled={pending}
                      aria-label={item.assigneeName ? `派给 ${item.assigneeName}` : "派给谁"}
                      onClick={() => setItemAssignId(item.id)}
                    >
                      {item.assigneeName || "未派"}
                    </button>
                  ) : null}
                  {batchAvailable(item) ? (
                    <div className="spot-controls">
                      <select aria-label="手法" value={item.technique} disabled={pending}
                        onChange={(event) => {
                          const technique = event.target.value
                          mutate(() => api.patchItem(entryId, item.id, { technique }, entry.version))
                        }}>
                        {TECHNIQUES.filter((t) => t.id !== "equipment").map((t) => <option key={t.id} value={t.id}>{t.label}</option>)}
                      </select>
                      <DoseControl label="分钟" value={numeric(item.dose?.minutes, 1)}
                        minusLabel="减少分钟" plusLabel="增加分钟" pending={pending}
                        onCommit={(delta) => {
                          const minutes = Math.max(1, numeric(item.dose?.minutes, 1) + delta)
                          mutate(() => api.patchItem(entryId, item.id, { dose: { minutes } }, entry.version))
                        }} />
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
          <button
            type="button"
            className="primary"
            disabled={pending}
            onClick={() => {
              // 同一点已经有设备项时，“再加一项”不能悄悄落成 legacy 器械；
              // 改走设备选择器，让类型/机台/参数继续有真实来源。
              if (addMode === "equipment" || bodyGroupItems.some(isEquipmentItem)) {
                setNotice(blankNotice)
                setBodyGroup(null)
                setEquipmentTarget({ targetId: bodyGroup.targetId, side: bodyGroup.side })
                return
              }
              mutate(() => api.addItem(entryId, bodyGroup.targetId, bodyGroup.side), {
                success: "已再加一项",
                fail: "未能保存",
              })
            }}
          >
            再加一项
          </button>
          <button type="button" className="secondary" onClick={() => setBodyGroup(null)}>
            收起
          </button>
        </Sheet>
      ) : null}

      {saveTmplOpen ? (
        <Sheet title="存为模板" onClose={() => setSaveTmplOpen(false)}>
          <Notice notice={notice} />
          <p className="patient-label">{`把「${focusName}」今天这套存成模板，下次新病人一键套用`}</p>
          <form
            className="stack"
            noValidate
            onSubmit={submitTemplate}
          >
            <label className="field">
              模板名称
              <input
                value={templateName}
                autoComplete="off"
                enterKeyHint="done"
                onChange={(event) => setTemplateName(event.target.value)}
              />
            </label>
            <label className="field">方案简称（可选）<input value={templateShortName} maxLength={40} placeholder="例如 A方案" onChange={(event) => setTemplateShortName(event.target.value)} /></label>
            <button className="primary" type="submit" disabled={pending}>存下</button>
          </form>
        </Sheet>
      ) : null}

      {applyTmplOpen ? (
        <Sheet title="套用模板" onClose={() => setApplyTmplOpen(false)}>
          <Notice notice={notice} />
          <p className="muted">这里只添加步骤。整单替换请用「全部患者 → 安排」。</p>
          <label className="field">整套侧别<select value={templateSide} onChange={(event) => setTemplateSide(event.target.value)}><option value="">沿用模板侧别</option><option value="left">左侧</option><option value="right">右侧</option><option value="both">双侧</option></select></label>
          <label className="field">怎么使用<select value={templateMode} onChange={(event) => setTemplateMode(event.target.value)}><option value="today">只加入今天，不新增病症</option><option value="condition">同时新增一条病症</option></select></label>
          <div className="patient-stack">
            {templates.map((template) => (
              <button
                type="button"
                key={template.id}
                className="patient-choice"
                disabled={pending}
                onClick={() => applyTemplate(template.id)}
              >
                {`${template.name} · ${template.itemCount} 项`}
              </button>
            ))}
          </div>
        </Sheet>
      ) : null}

      {markOpen && chiefMarkTarget ? (
        <Sheet title={`${chiefTitle} · 今天`} onClose={() => setMarkOpen(false)}>
          <Notice notice={notice} />
          <TodayMarkEditor
            key={`chief:${entry.chiefSiteId}:${chiefMarkTarget.side || "mid"}`}
            mark={findTodayMark(entry.todayMarks, entry.chiefSiteId, chiefMarkTarget.side)}
            target={{ targetId: entry.chiefSiteId, side: chiefMarkTarget.side }}
            pending={pending}
            onSave={(draft) => mutate(
              () => withVersion((v) => api.setTodayMark(entryId, { targetId: entry.chiefSiteId, side: chiefMarkTarget.side, ...draft }, v)),
              { success: "已记下今天", fail: "未能保存" },
            )}
          />
        </Sheet>
      ) : null}

      {activeItem ? (
        <Sheet title={targetTitle(activeItem.targetId, activeItem.side)} onClose={() => setActiveItemId(null)}>
          <Notice notice={notice} />
          <InstructionsEditor
            key={activeItem.id}
            item={activeItem}
            expanded={teachingId === activeItem.id}
            pending={pending}
            draft={instructionDraftsRef.current.get(activeItem.id)}
            onDraftChange={(values) => keepInstructionDraft(activeItem, values)}
            onSave={(patch) => mutate(() => withVersion((v) => api.patchItem(entryId, activeItem.id, patch, v)), {
              success: patch.problem === "" ? "已恢复执行" : "操作说明已保存",
            })}
          />
          {teachingId !== activeItem.id ? (
            <>
              <p className="patient-label">手法</p>
              <div className="patient-techniques">
                {TECHNIQUES.map((technique) => (
                  <button
                    type="button"
                    key={technique.id}
                    className={activeItem.technique === technique.id ? "patient-choice is-on" : "patient-choice"}
                    aria-pressed={activeItem.technique === technique.id}
                    disabled={pending}
                    onClick={() => {
                      if (activeItem.technique === technique.id) return
                      // 换进/换出器械时剂量会重置成默认组次：明说，别让 12 分钟悄悄变 3组×10次。
                      const crossesEquipment =
                    activeItem.technique === "equipment" || technique.id === "equipment"
                      mutate(
                        () => withVersion((v) => api.patchItem(entryId, activeItem.id, { technique: technique.id }, v)),
                        {
                          fail: "未能保存",
                          ...(crossesEquipment ? { success: "剂量已按新手法重置，看一眼再走" } : {}),
                        },
                      )
                    }}
                  >
                    {technique.label}
                  </button>
                ))}
              </div>
              <p className="patient-label">方向</p>
              <div className="patient-directions">
                {DIRECTIONS.map((direction) => (
                  <button
                    type="button"
                    key={direction.id}
                    className={activeItem.direction === direction.id ? "patient-choice is-on" : "patient-choice"}
                    aria-pressed={activeItem.direction === direction.id}
                    disabled={pending}
                    onClick={() => {
                      if (activeItem.direction === direction.id) return
                      mutate(
                        () => withVersion((v) => api.patchItem(entryId, activeItem.id, { direction: direction.id }, v)),
                        { fail: "未能保存" },
                      )
                    }}
                  >
                    {direction.label}
                  </button>
                ))}
              </div>
              {hasSides(targetById(activeItem.targetId)) ? (
                <>
                  <p className="patient-label">侧别</p>
                  <div className="patient-directions">
                    {["left", "right"].map((side) => (
                      <button
                        type="button"
                        key={side}
                        className={activeItem.side === side ? "patient-choice is-on" : "patient-choice"}
                        aria-pressed={activeItem.side === side}
                        disabled={pending}
                        onClick={() => {
                          if (activeItem.side === side) return
                          mutate(
                            () => withVersion((v) => api.patchItem(entryId, activeItem.id, { side }, v)),
                            { fail: "未能保存" },
                          )
                        }}
                      >
                        {side === "left" ? "左" : "右"}
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
              {showActiveDose ? (
                <>
                  <p className="patient-label">剂量</p>
                  <div className="patient-stack">
                    {activeItem.technique === "equipment" ? (
                      <>
                        <DoseControl
                          label="组"
                          value={numeric(activeItem.dose?.sets, 1)}
                          minusLabel="减少组数"
                          plusLabel="增加组数"
                          pending={pending}
                          onCommit={(delta) => {
                            const sets = numeric(activeItem.dose?.sets, 1)
                            const reps = numeric(activeItem.dose?.reps, 1)
                            const next = Math.max(1, sets + delta)
                            if (next === sets) return
                            mutate(
                              () =>
                                withVersion((v) =>
                                  api.patchItem(entryId, activeItem.id, { dose: { sets: next, reps } }, v),
                                ),
                              { fail: "未能保存" },
                            )
                          }}
                        />
                        <DoseControl
                          label="次"
                          value={numeric(activeItem.dose?.reps, 1)}
                          minusLabel="减少次数"
                          plusLabel="增加次数"
                          pending={pending}
                          onCommit={(delta) => {
                            const sets = numeric(activeItem.dose?.sets, 1)
                            const reps = numeric(activeItem.dose?.reps, 1)
                            const next = Math.max(1, reps + delta)
                            if (next === reps) return
                            mutate(
                              () =>
                                withVersion((v) =>
                                  api.patchItem(entryId, activeItem.id, { dose: { sets, reps: next } }, v),
                                ),
                              { fail: "未能保存" },
                            )
                          }}
                        />
                      </>
                    ) : (
                      <DoseControl
                        label="分钟"
                        value={numeric(activeItem.dose?.minutes, 1)}
                        minusLabel="减少分钟"
                        plusLabel="增加分钟"
                        pending={pending}
                        onCommit={(delta) => {
                          const minutes = numeric(activeItem.dose?.minutes, 1)
                          const next = Math.max(1, minutes + delta)
                          if (next === minutes) return
                          mutate(
                            () => withVersion((v) => api.patchItem(entryId, activeItem.id, { dose: { minutes: next } }, v)),
                            { fail: "未能保存" },
                          )
                        }}
                      />
                    )}
                  </div>
                </>
              ) : (
                <p className="patient-equipment-dose-note">设备参数在下方设置。</p>
              )}
              {!solo ? (
                <>
                  <p className="patient-label">派给谁</p>
                  <div className="patient-stack patient-assignee-options">
                    {staff.map((person) => (
                      <button
                        type="button"
                        key={person.id}
                        className={activeItem.assigneeId === person.id ? "patient-choice is-on" : "patient-choice"}
                        aria-pressed={activeItem.assigneeId === person.id}
                        disabled={pending}
                        onClick={() => {
                          if (activeItem.assigneeId === person.id) return
                          mutate(
                            () => withVersion((v) => api.patchItem(entryId, activeItem.id, { assigneeId: person.id }, v)),
                            { fail: "未能保存" },
                          )
                        }}
                      >
                        {personLabel(person)}
                      </button>
                    ))}
                  </div>
                </>
              ) : null}
              {!publicDemo && activeMarkTarget ? (
                <details
                  className="patient-instructions-details"
                  open={Boolean(findTodayMark(entry.todayMarks, activeMarkTarget.targetId, activeMarkTarget.side)) || undefined}
                >
                  <summary>今天：疼痛与限制</summary>
                  <TodayMarkEditor
                    key={`${activeMarkTarget.targetId}:${activeMarkTarget.side || "mid"}`}
                    mark={findTodayMark(entry.todayMarks, activeMarkTarget.targetId, activeMarkTarget.side)}
                    target={activeMarkTarget}
                    pending={pending}
                    onSave={(draft) => mutate(
                      () => withVersion((v) => api.setTodayMark(entryId, { ...activeMarkTarget, ...draft }, v)),
                      { success: "已记下今天", fail: "未能保存" },
                    )}
                  />
                </details>
              ) : null}
              {activeEquipment ? (
                <EquipmentEditor
                  key={activeEquipmentEditorKey}
                  item={activeItem}
                  type={activeEquipmentType}
                  units={equipmentUnits}
                  linkedTitles={activeLinkedTitles}
                  pending={pending}
                  savedDraft={equipmentDraftsRef.current.get(activeItem.id)}
                  onDraftChange={(values) => keepEquipmentDraft(activeItem.id, values)}
                  onSaveParameters={saveActiveEquipmentParameters}
                  onSelectUnit={selectActiveEquipmentUnit}
                  onSetStarted={setActiveEquipmentStarted}
                  onRequestReplace={requestEquipmentReplace}
                />
              ) : null}
              {!activeItem.startedAt && !activeItem.done && !activeItem.problem ? (
                <button type="button" className="patient-remove" disabled={pending} onClick={() => {
                  setActiveItemId(null)
                  removeWithUndo(activeItem.id)
                }}>移除这一项</button>
              ) : null}
            </>
          ) : null}
          <button type="button" className="secondary" onClick={() => setActiveItemId(null)}>
            收起
          </button>
        </Sheet>
      ) : null}

      {copyOpen ? (
        <Sheet title="复制" onClose={() => setCopyOpen(false)}>
          <Notice notice={notice} />
          <p className="patient-label">复制什么</p>
          <div className="patient-stack">
            <button
              type="button"
              className={copyMode === "archive" ? "patient-choice is-on" : "patient-choice"}
              aria-pressed={copyMode === "archive"}
              onClick={() => setCopyMode("archive")}
            >
              复制病症存档
            </button>
            <button
              type="button"
              className={copyMode === "today" ? "patient-choice is-on" : "patient-choice"}
              aria-pressed={copyMode === "today"}
              onClick={() => setCopyMode("today")}
            >
              复制今天这套
            </button>
          </div>
          {copyMode === "archive" && entry.diverged ? (
            <p className="muted">今天的改动还没写回病症，存档可能不是今天这套。</p>
          ) : null}
          <p className="patient-label">这一张单上的病症</p>
          <div className="patient-stack">
            {entryConditions.map((condition) => (
              <button
                type="button"
                key={condition.id}
                className={copyConditionId === condition.id ? "patient-choice is-on" : "patient-choice"}
                aria-pressed={copyConditionId === condition.id}
                onClick={() => setCopyConditionId(condition.id)}
              >
                {condition.name}
              </button>
            ))}
          </div>
          <p className="patient-label">复制到</p>
          <div className="patient-stack">
            {patients
              .filter((patient) => patient.id !== entry.patientId && !patient.archived)
              .map((patient) => (
                <button
                  type="button"
                  key={patient.id}
                  className={copyPatientId === patient.id ? "patient-choice is-on" : "patient-choice"}
                  aria-pressed={copyPatientId === patient.id}
                  onClick={() => setCopyPatientId(patient.id)}
                >
                  {patientTitle(patient.name, patient.tag)}
                </button>
              ))}
          </div>
          <button type="button" className="primary" disabled={pending} onClick={submitCopy}>
            复制
          </button>
        </Sheet>
      ) : null}

      {listOpen ? (
        <ListPicker
          entry={entry}
          pairings={pairings}
          staff={staff}
          equipmentTypes={equipmentTypes}
          exerciseTemplates={exerciseTemplates}
          pending={pending}
          notice={notice}
          query={listQuery}
          onQuery={setListQuery}
          onPickSite={(targetId, side) => {
            mutate(() => api.setChief(entryId, targetId, side), { success: `要治 ${targetTitle(targetId, side)}` }).then(
              (ok) => {
                if (ok) setReselecting(false)
              },
            )
          }}
          onPickWork={addWorkItem}
          onQuickAdd={quickAddParsed}
          quickText={listQuickText}
          onQuickText={setListQuickText}
          onClose={() => setListOpen(false)}
        />
      ) : null}

      {equipmentTarget ? (
        <EquipmentPicker
          targetId={equipmentTarget.targetId}
          side={equipmentTarget.side}
          equipmentTypes={equipmentTypes}
          equipmentUnits={equipmentUnits}
          exerciseTemplates={exerciseTemplates}
          pending={pending}
          notice={notice}
          mode={replacingItemId ? "replace" : "add"}
          title={replacingItemId ? "更换设备或动作" : "选择设备或动作"}
          onAdd={replacingItemId ? replaceEquipmentChoice : addEquipmentChoice}
          onClose={closeEquipmentPicker}
        />
      ) : null}

      {assessmentOpen && !publicDemo ? (
        <Sheet title="评估笔记" onClose={() => setAssessmentOpen(false)}>
          <Notice notice={notice} />
          <AssessmentEditor
            entry={entry}
            pending={pending}
            draft={assessmentDraftRef.current}
            onDraftChange={(draft) => { assessmentDraftRef.current = draft }}
            onReview={() => setNotice(blankNotice)}
            onSave={saveAssessment}
          />
        </Sheet>
      ) : null}

      {noteOpen ? (
        <Sheet title="备注 / 禁忌" onClose={() => setNoteOpen(false)}>
          <Notice notice={notice} />
          <p className="muted">禁忌和注意事项写在这里，今日单和病人页都会一直红字显示。</p>
          <form className="stack" noValidate onSubmit={submitNote}>
            <label className="field">
              内容
              <textarea
                rows={3}
                value={noteText}
                maxLength={200}
                onChange={(event) => setNoteText(event.target.value)}
              />
            </label>
            <button className="primary" type="submit" disabled={pending}>存下</button>
          </form>
        </Sheet>
      ) : null}

      {renameOpen ? (
        <Sheet title="改姓名" onClose={() => setRenameOpen(false)}>
          <Notice notice={notice} />
          <form className="stack" noValidate onSubmit={submitRename}>
            <label className="field">
              姓名
              <input
                value={renameText}
                autoComplete="off"
                enterKeyHint="done"
                autoFocus
                onChange={(event) => setRenameText(event.target.value)}
              />
            </label>
            <label className="field">
              就诊编号（同名时用来区分）
              <input
                value={renameCode}
                autoComplete="off"
                enterKeyHint="done"
                maxLength={PATIENT_CODE_MAX}
                placeholder="如 0012"
                onChange={(event) => setRenameCode(event.target.value)}
              />
            </label>
            {renameClash ? <p className="error">{renameClashText}</p> : null}
            <button className="primary" type="submit" disabled={pending || Boolean(renameClash)}>
              存下
            </button>
          </form>
        </Sheet>
      ) : null}

      {manageOpen ? (
        <Sheet title="档案" onClose={() => setManageOpen(false)}>
          <Notice notice={notice} />
          <p className="muted">归档不会删档案；历史天数和今日单上的条目仍保留。</p>
          {entry.archived ? (
            <button type="button" className="secondary" disabled={pending} onClick={unarchivePatient}>
              取消归档
            </button>
          ) : (
            <button type="button" className="secondary" disabled={pending} onClick={archivePatient}>
              归档病人
            </button>
          )}
          <h3 className="patient-label">未在今天使用的病症</h3>
          {unusedConditions.length === 0 ? (
            <p className="muted">没有可删的：今天正在用的病症不能删；从没上过单的才可以删。</p>
          ) : (
            <div className="patient-stack">
              {unusedConditions.map((condition) => (
                <div key={condition.id} className="patient-history-row">
                  <p className="patient-history-day">{condition.name}</p>
                  <button
                    type="button"
                    className="secondary"
                    disabled={pending}
                    onClick={() => removeUnusedCondition(condition)}
                  >
                    删除
                  </button>
                </div>
              ))}
            </div>
          )}
        </Sheet>
      ) : null}

      {historyOpen ? (
        <Sheet title="来过几次" onClose={() => setHistoryOpen(false)}>
          <Notice notice={notice} />
          {(entry.history || []).length === 0 ? (
            <p className="muted">还没来过。</p>
          ) : (
            <div className="patient-history">
              {entry.history.map((row) => (
                <div key={row.day} className="patient-history-row">
                  <p className="patient-history-day">
                    {row.isToday ? "今天" : `${row.day.slice(5).replace("-", "月")}日`}
                    <span className="patient-history-count">{`${row.doneCount}/${row.total}`}</span>
                    {row.lastDoneAt ? <span className="patient-history-time">{`完于 ${clockOf(row.lastDoneAt)}`}</span> : null}
                  </p>
                  <p className="patient-history-names">{row.names || "（这天没排项）"}</p>
                  {!publicDemo && row.assessment ? (
                    <details className="patient-history-assessment">
                      <summary>评估笔记</summary>
                      <AssessmentText assessment={row.assessment} />
                    </details>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </Sheet>
      ) : null}
    </main>
  )
}
