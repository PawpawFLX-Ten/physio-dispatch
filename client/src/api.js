// 仅标识这一页发出的同步事件，刷新即换新；不与员工、账号或设备绑定。
export const originId = crypto.getRandomValues(new Uint32Array(4)).join("-")

export async function bodyTasks(update) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 12000)
  try {
    const response = await fetch(`/api/body-tasks?deviceId=${originId}`, {
      signal: controller.signal,
      method: update ? "PUT" : "GET",
      cache: "no-store",
      headers: update ? { "Content-Type": "application/json" } : {},
      body: update ? JSON.stringify(update) : undefined,
    })
    if (response.status === 401) window.location.reload()
    const data = await response.json()
    if (!response.ok || data.stage !== "body" || !Array.isArray(data.items)) {
      throw new Error(data.error || "无法读取任务清单")
    }
    return data
  } catch (error) {
    if (controller.signal.aborted || error instanceof TypeError || error instanceof SyntaxError) {
      throw new Error(update ? "保存未确认，请核对清单" : "连接失败，请检查网络")
    }
    throw error
  } finally {
    clearTimeout(timer)
  }
}
