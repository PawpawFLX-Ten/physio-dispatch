import { Vector3 } from "three"

// 正交镜头：旋转、横竖屏切换只改变视野，不会拉长或压扁人体。全身时双手也要在画面内。
export function frame(camera, width, height, view, zoom) {
  const aspect = width / height
  const span = Math.max(view.height ?? 1.82, (view.width ?? .81) / aspect) / zoom
  camera.top = span / 2
  camera.bottom = -camera.top
  camera.right = camera.top * aspect
  camera.left = -camera.right
  camera.updateProjectionMatrix()
}

// 序号和引线共用真实网格锚点。两边分别排开，给画布底部的转向和缩放留出位置。
export function placeLabels(anchors, camera, width, height) {
  const columns = [[], []]
  const point = new Vector3()
  for (const label of anchors.values()) {
    if (!label.visible) continue
    point.setFromMatrixPosition(label.matrixWorld).project(camera)
    const { element } = label
    const outside = Math.abs(point.x) > 1 || Math.abs(point.y) > 1
    element.style.visibility = outside ? "hidden" : ""
    if (outside) continue
    const x = (1 + point.x) * width / 2
    const y = (1 - point.y) * height / 2
    columns[point.x > 0 ? 1 : 0].push({ element, x, y })
  }
  for (const [side, rows] of columns.entries()) {
    if (!rows.length) continue
    // 长清单优先留下当前项和未完成项；再密会互相遮挡，无法点中。
    const capacity = Math.max(1, 1 + Math.floor((height - 46) / 35))
    if (rows.length > capacity) {
      const priority = ({ element }) => element.classList.contains("is-active") ? 0 : element.classList.contains("is-done") ? 2 : 1
      rows.sort((a, b) => priority(a) - priority(b))
      for (const row of rows.splice(capacity)) row.element.style.visibility = "hidden"
    }
    const gap = Math.min(37, (height - 46) / Math.max(1, rows.length - 1))
    rows.sort((a, b) => a.y - b.y)
    let top = 21
    for (const row of rows) {
      row.center = Math.max(top, row.y)
      top = row.center + gap
    }
    let bottom = height - 24
    for (const { element, x, y, center } of rows.reverse()) {
      const cy = Math.min(bottom, center)
      bottom = cy - gap
      const edge = cy > height - (side ? 148 : 108) ? 80 : 27
      const offset = Math.min(height * .24, width * .31)
      const cx = side
        ? Math.min(width - edge, Math.max(width / 2 + offset, x + 38))
        : Math.max(edge, Math.min(width / 2 - offset, x - 38))
      element.style.translate = `${cx - x}px ${cy - y}px`
      element.style.setProperty("--lead-length", `${Math.hypot(x - cx, y - cy)}px`)
      element.style.setProperty("--lead-angle", `${Math.atan2(y - cy, x - cx)}rad`)
    }
  }
}
