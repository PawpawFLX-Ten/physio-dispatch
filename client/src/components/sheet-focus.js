const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type=\"hidden\"])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[contenteditable=\"true\"]",
  "[tabindex]",
].join(",")

export function focusableElements(dialog) {
  if (!dialog) return []
  return Array.from(dialog.querySelectorAll(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      !element.hidden &&
      element.tabIndex >= 0 &&
      element.getAttribute("aria-hidden") !== "true" &&
      element.getClientRects().length > 0,
  )
}

export function focusElement(element) {
  if (!element?.isConnected || typeof element.focus !== "function") return false
  try {
    element.focus({ preventScroll: true })
  } catch {
    element.focus()
  }
  return true
}

export function trapTabFocus(event, dialog, activeElement = globalThis.document?.activeElement) {
  const items = focusableElements(dialog)
  const first = items[0] || dialog
  const last = items.at(-1) || dialog
  const inside = Boolean(activeElement && dialog?.contains(activeElement))
  let destination = null

  if (!items.length) destination = dialog
  else if (event.shiftKey && (activeElement === first || activeElement === dialog || !inside)) destination = last
  else if (!event.shiftKey && (activeElement === last || activeElement === dialog || !inside)) destination = first
  if (!destination) return false

  event.preventDefault()
  focusElement(destination)
  return true
}
