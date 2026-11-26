import { useEffect, useId, useRef } from "react"
import { createPortal } from "react-dom"
import { focusElement, trapTabFocus } from "./sheet-focus.js"
import "./AccessibleSheet.css"

const layers = []
let scrollLocks = 0
let savedScrollStyles = null

function lockPageScroll() {
  const body = document.body
  const root = document.documentElement
  if (scrollLocks === 0) {
    savedScrollStyles = { body: body.style.overflow, root: root.style.overflow }
    body.style.overflow = "hidden"
    root.style.overflow = "hidden"
  }
  scrollLocks += 1
  let released = false
  return () => {
    if (released) return
    released = true
    scrollLocks -= 1
    if (scrollLocks > 0) return
    body.style.overflow = savedScrollStyles.body
    root.style.overflow = savedScrollStyles.root
    savedScrollStyles = null
  }
}

function captureReturnFocus() {
  const direct = document.activeElement
  const parent = layers.at(-1)
  const insideParent = Boolean(parent?.dialog?.contains(direct))
  return {
    direct,
    fallback: insideParent ? parent.returnFocus.fallback || parent.returnFocus.direct : direct,
  }
}

export function AccessibleSheet({
  title,
  titleId,
  children,
  onClose,
  backdropClassName,
  className,
  handleClassName,
  portal = false,
}) {
  const generatedTitleId = useId()
  const dialogRef = useRef(null)
  const closeRef = useRef(onClose)
  const returnFocusRef = useRef(null)
  const layerRef = useRef(null)
  closeRef.current = onClose
  if (!returnFocusRef.current) returnFocusRef.current = captureReturnFocus()
  if (!layerRef.current) layerRef.current = { dialog: null, returnFocus: returnFocusRef.current }

  useEffect(() => {
    const dialog = dialogRef.current
    const layer = layerRef.current
    if (!dialog || !layer) return undefined
    layer.dialog = dialog
    const descendantIndex = layers.findIndex((candidate) => dialog.contains(candidate.dialog))
    if (descendantIndex < 0) layers.push(layer)
    else layers.splice(descendantIndex, 0, layer)
    const unlockScroll = lockPageScroll()

    // React 的 autoFocus 已在提交时运行；只有焦点还在弹层外时才聚焦容器，避免多余地弹软键盘。
    if (!dialog.contains(document.activeElement)) focusElement(dialog)

    function onKeyDown(event) {
      if (layers.at(-1) !== layer || event.defaultPrevented || event.isComposing) return
      if (event.key === "Escape") {
        if (!closeRef.current) return
        event.preventDefault()
        // useBackLayer 也监听 Escape；这里已经关闭顶层弹层，不能同一次按键再关一层。
        event.stopImmediatePropagation()
        closeRef.current()
        return
      }
      if (event.key === "Tab") trapTabFocus(event, dialog)
    }

    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      const index = layers.indexOf(layer)
      const wasTop = index === layers.length - 1
      if (index >= 0) layers.splice(index, 1)
      layer.dialog = null
      unlockScroll()
      if (!wasTop) return

      // 同帧换弹层时，新弹层的 autoFocus 优先，不能被旧弹层的恢复焦点覆盖。
      const active = document.activeElement
      if (active?.isConnected && active !== document.body && active !== document.documentElement && !dialog.contains(active)) return

      const nextLayer = layers.at(-1)
      const { direct, fallback } = layer.returnFocus
      let target = direct?.isConnected ? direct : fallback
      if (nextLayer?.dialog && target && !nextLayer.dialog.contains(target)) target = null
      if (!focusElement(target) && nextLayer?.dialog && !nextLayer.dialog.contains(document.activeElement)) {
        focusElement(nextLayer.dialog)
      }
    }
  }, [])

  const headingId = titleId || `sheet-title-${generatedTitleId}`
  const content = (
    <div
      className={`${backdropClassName || ""} accessible-sheet-backdrop`.trim()}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose?.()
      }}
      role="presentation"
    >
      <div
        ref={dialogRef}
        className={`${className || ""} accessible-sheet`.trim()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={title ? headingId : undefined}
        aria-label={title ? undefined : "请选择"}
        tabIndex={-1}
      >
        <div className={handleClassName} aria-hidden="true" />
        {title ? <h2 id={headingId}>{title}</h2> : null}
        {children}
      </div>
    </div>
  )
  return portal ? createPortal(content, document.body) : content
}
