// 返回键分层的行为验证：需要 dev 环境（vite 5173 + api 8787）和 BiDi 浏览器：
//   node scripts/back-button-check.mjs
// 环境要求与 ui-e2e.mjs 相同：BIDI=ws://127.0.0.1:9222/session，数据目录可重复跑。


const wsUrl = process.env.BIDI || "ws://127.0.0.1:9222/session"
const base = process.env.APP || "http://127.0.0.1:5173"
const api = process.env.API || "http://127.0.0.1:8787"
const device = "backcheck"

const socket = new WebSocket(wsUrl)
const pending = new Map()
let nextId = 1

function send(method, params = {}) {
  const id = nextId++
  socket.send(JSON.stringify({ id, method, params }))
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject, method })
  })
}

socket.addEventListener("message", (event) => {
  const message = JSON.parse(event.data)
  if (!message.id) return
  const waiter = pending.get(message.id)
  if (!waiter) return
  pending.delete(message.id)
  if (message.error) waiter.reject(new Error(`${waiter.method}: ${JSON.stringify(message.error)}`))
  else waiter.resolve(message.result)
})

await new Promise((resolve, reject) => {
  socket.addEventListener("open", resolve)
  socket.addEventListener("error", reject)
})

await send("session.new", { capabilities: { alwaysMatch: { acceptInsecureCerts: true } } })

const tab = await send("browsingContext.create", { type: "tab" })
const ctx = tab.context
// 无论成败都把 BiDi 会话关掉，免得残留会话卡死下一次运行。
try {
  await main()
} finally {
  socket.close()
}

async function main() {
try {
  await send("browsingContext.setViewport", {
    context: ctx,
    viewport: { width: 430, height: 932, devicePixelRatio: 1 },
  })
} catch {
  /* 视口接口不可用时沿用窗口尺寸 */
}

async function evaluate(expression) {
  const result = await send("script.evaluate", {
    expression,
    target: { context: ctx },
    awaitPromise: true,
  })
  const remote = result.result || result
  if (remote.type === "exception" || result.exceptionDetails) {
    throw new Error(JSON.stringify(result.exceptionDetails || remote))
  }
  return remote.value ?? remote
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

const text = () => evaluate("document.body ? document.body.innerText : ''")
const run = (code) => evaluate(`(() => { ${code} })()`)

async function waitCond(label, check, timeout = 8000) {
  const start = Date.now()
  let latest = ""
  while (Date.now() - start < timeout) {
    latest = await text()
    if (await check(latest)) return latest
    await sleep(150)
  }
  throw new Error(`等待超时：${label}。页面是：\n${latest.slice(0, 400)}`)
}

async function clickButton(name) {
  const clicked = await run(`
    const name = ${JSON.stringify(name)}
    const buttons = [...document.querySelectorAll("button")]
    const exact = buttons.find((node) => node.textContent.trim().replace(/\\s+/g, " ") === name)
    const row = buttons.find((node) => node.classList.contains("row-btn") && node.textContent.replace(/\\s+/g, "").includes(name))
    const button = exact || row
    if (!button) return "MISS:" + buttons.slice(0, 25).map((node) => node.textContent.trim().replace(/\\s+/g, " ")).join("|")
    button.focus()
    button.click()
    return true
  `)
  if (clicked !== true) throw new Error(`找不到按钮 ${name}。页面按钮有：${clicked}`)
}

async function openTreatmentItem(itemId) {
  const opened = await run(`
    const row = [...document.querySelectorAll("[data-item]")]
      .find((node) => node.dataset.item === ${JSON.stringify(itemId)})
    const main = row?.querySelector(".patient-row-main")
    if (!main) return false
    const rect = main.getBoundingClientRect()
    const point = { clientX: rect.left + 20, clientY: rect.top + 20, pointerId: 83, button: 0 }
    main.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, ...point }))
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, ...point }))
    main.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 }))
    return true
  `)
  if (!opened) throw new Error(`找不到治疗项目：${itemId}`)
}

async function checkSheetKeyboard(label, selector) {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const ready = await run(`return document.activeElement === document.querySelector(${JSON.stringify(selector)})`)
    if (ready) break
    await sleep(150)
  }
  const raw = await run(`
    const dialog = document.querySelector(${JSON.stringify(selector)})
    if (!dialog) return JSON.stringify({ missing: true })
    const titleId = dialog.getAttribute("aria-labelledby")
    const items = [...dialog.querySelectorAll("button:not([disabled]), input:not([disabled]):not([type=hidden]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]")]
      .filter((node) => node !== dialog && node.tabIndex >= 0 && node.getClientRects().length > 0)
    const initialFocus = document.activeElement === dialog
    const first = items[0]
    const last = items.at(-1)
    let forward = false
    let backward = false
    if (first && last) {
      last.focus()
      last.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }))
      forward = document.activeElement === first
      first.focus()
      first.dispatchEvent(new KeyboardEvent("keydown", { key: "Tab", shiftKey: true, bubbles: true, cancelable: true }))
      backward = document.activeElement === last
    }
    return JSON.stringify({
      labelled: Boolean(titleId && document.getElementById(titleId)?.textContent.trim()),
      modal: dialog.getAttribute("aria-modal") === "true",
      locked: document.body.style.overflow === "hidden" && document.documentElement.style.overflow === "hidden",
      initialFocus,
      forward,
      backward,
    })
  `)
  const result = JSON.parse(raw)
  for (const key of ["labelled", "modal", "locked", "initialFocus", "forward", "backward"]) {
    if (!result[key]) throw new Error(`${label} 的弹层检查失败：${key}。${raw}`)
  }
}

async function checkFocusRestored(label, buttonName) {
  let active = ""
  let overflow = ""
  for (let attempt = 0; attempt < 10; attempt += 1) {
    active = await run("return document.activeElement?.textContent.trim() || ''")
    overflow = await run("return document.body.style.overflow + '/' + document.documentElement.style.overflow")
    if (active === buttonName && !overflow.includes("hidden")) return
    await sleep(150)
  }
  if (active !== buttonName) throw new Error(`${label} 后应聚焦「${buttonName}」，实际在「${active}」`)
  throw new Error(`${label} 后页面滚动锁没有解除：${overflow}`)
}

async function post(path, body) {
  const response = await fetch(api + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ deviceId: device, ...body }),
  })
  const data = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(`${path}: ${data.error || response.status}`)
  return data
}

// ---- 造数：先拿到浏览器真实 deviceId（?device= 只是独立的存储槽，值仍是随机 UUID）----
await send("browsingContext.navigate", { context: ctx, url: `${base}/?device=${device}`, wait: "complete" })
let devId = ""
for (let attempt = 0; attempt < 20 && !devId; attempt += 1) {
  devId = await run(
    `return localStorage.getItem('physio-device-id:${device}') || localStorage.getItem('physio-device-id') || ""`,
  )
  if (devId) break
  await sleep(150)
}
if (!devId) throw new Error("拿不到浏览器的 deviceId")
await post("/api/setup", { deviceId: devId, staffName: "甲" }).catch(async () => {
  await post("/api/claim", { deviceId: devId, staffName: "甲" })
})

const stamp = Date.now() % 10000
const patientName = `测试${stamp}`
const patient = await post("/api/patients", { deviceId: devId, name: patientName, conditionName: "膝盖" })
const entryId = patient.entry.id
await post(`/api/entries/${entryId}/chief`, { deviceId: devId, targetId: "knee" })
await post(`/api/entries/${entryId}/items`, { deviceId: devId, targetId: "hamstring" })
await post(`/api/entries/${entryId}/items`, { deviceId: devId, targetId: "quad", side: "left", equipmentTypeId: "ultrasound" })
await post(`/api/entries/${entryId}/leave`, { deviceId: devId, updateCondition: true })
const rejoined = await post("/api/today/entries", { deviceId: devId, patientId: patient.entry.patientId })
const cleanEntryId = rejoined.entry.id
const equipmentItemId = rejoined.entry.items.find((item) => item.equipmentTypeId === "ultrasound")?.id
if (!equipmentItemId) throw new Error("嵌套返回检查需要一项未开始的超声任务")

await send("browsingContext.navigate", { context: ctx, url: `${base}/?device=${device}`, wait: "complete" })
await waitCond("今日单出现", (t) => t.includes("今日单") && t.includes(patientName))

// 1. 今日单没有弹层时，不该有我们的哨兵
const bareState = await run("return JSON.stringify(history.state && history.state.physioLayer ? 'sentinel' : 'none')")
if (bareState !== '"none"') throw new Error(`无弹层时不该有哨兵：${bareState}`)
console.log("1 底层无哨兵：通过")

// 2. 返回键关「安排」弹层，而不是退出
await clickButton("安排")
await waitCond("弹层打开", () => run("return Boolean(document.querySelector('.today-command-sheet'))"))
// 文本出现到 effect 推哨兵之间有毫秒级窗口，稍等再断言
let sheetState = "none"
for (let attempt = 0; attempt < 10 && sheetState !== '"sentinel"'; attempt += 1) {
  sheetState = await run("return JSON.stringify(history.state && history.state.physioLayer ? 'sentinel' : 'none')")
  if (sheetState === '"sentinel"') break
  await sleep(150)
}
if (sheetState !== '"sentinel"') throw new Error("弹层打开应有哨兵")
await run("history.back()")
await waitCond("返回关掉弹层", () => run("return !document.querySelector('.today-command-sheet')"))
console.log("2 返回键关弹层：通过")

// 3. Escape 也走同一层
await clickButton("安排")
await waitCond("弹层再开", () => run("return Boolean(document.querySelector('.today-command-sheet'))"))
await run("window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))")
await waitCond("Escape 关弹层", () => run("return !document.querySelector('.today-command-sheet')"))
console.log("3 Escape 关弹层：通过")

// 4. 病人页里：先关「加项」，再返回今日单
await clickButton(patientName)
await waitCond("病人页打开", () => run("return Boolean(document.querySelector('.patient-day .patient-items'))"))
await clickButton("更多")
await waitCond("更多弹层", () => run("return document.querySelector('.patient-sheet h2')?.textContent === '更多'"))
await clickButton("改姓名")
await waitCond("改名弹层", () => run("return document.querySelector('.patient-sheet h2')?.textContent === '改姓名'"))
const renameFocus = await run(`
  const dialog = document.querySelector('.patient-sheet')
  return JSON.stringify({
    inputFocused: document.activeElement?.tagName === 'INPUT' && dialog.contains(document.activeElement),
    draftKept: document.activeElement?.value === ${JSON.stringify(patientName)},
  })
`)
if (!JSON.parse(renameFocus).inputFocused || !JSON.parse(renameFocus).draftKept) {
  throw new Error(`切换弹层后自动聚焦或姓名草稿异常：${renameFocus}`)
}
await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))")
await waitCond("Escape 只关改名弹层", () => run("return !document.querySelector('.patient-sheet')"))
await checkFocusRestored("改名弹层关闭", "更多")

await clickButton("加项")
await waitCond("加项弹层", () => run("return document.querySelector('.patient-sheet h2')?.textContent === '加项'"))
await checkSheetKeyboard("加项", ".patient-sheet")
await run("history.back()")
await waitCond("返回关加项弹层", () => run("return !document.querySelector('.patient-sheet') && Boolean(document.querySelector('.patient-day .patient-items'))"))
await checkFocusRestored("加项弹层关闭", "加项")
await run("history.back()")
await waitCond("返回今日单（无分歧直接走）", (t) => t.includes("安排") || t.includes("记回病症"))
const afterBack = await text()
if (afterBack.includes("记回病症")) {
  await clickButton("留在今天")
  await waitCond("留在今天后回今日单", (t) => t.includes("今日单"))
}
console.log("4 病人页两层返回：通过")

// 5. 项目卡 → 更换设备或动作：真实返回键第一次只关选择器，第二次才关项目卡。
await waitCond("病人回到今日单列表", (t) => t.includes("安排") && t.includes(patientName))
await clickButton(patientName)
await waitCond("病人页再开", () => run("return Boolean(document.querySelector('.patient-day .patient-items'))"))
await openTreatmentItem(equipmentItemId)
await waitCond("设备项目卡打开", () => run(`
  const sheets = [...document.querySelectorAll(".patient-sheet")]
  return sheets.length === 1 && Boolean(sheets[0].querySelector(".patient-equipment-replace-btn"))
`))
await clickButton("更换设备或动作")
await waitCond("替换选择器与项目卡同时打开", () => run(`
  const sheets = [...document.querySelectorAll(".patient-sheet")]
  return sheets.length === 2 && sheets.at(-1).querySelector("h2")?.textContent === "更换设备或动作"
`))
await run("history.back()")
await waitCond("第一次返回只关替换选择器", () => run(`
  const sheets = [...document.querySelectorAll(".patient-sheet")]
  return sheets.length === 1
    && sheets[0].querySelector("h2")?.textContent !== "更换设备或动作"
    && Boolean(sheets[0].querySelector(".patient-equipment-replace-btn"))
`))
const nestedLock = await run("return document.body.style.overflow + '/' + document.documentElement.style.overflow")
if (nestedLock !== "hidden/hidden") throw new Error(`项目卡仍在时不该解除滚动锁：${nestedLock}`)
await run("history.back()")
await waitCond("第二次返回只关项目卡", () => run(`
  return document.querySelectorAll(".patient-sheet").length === 0 && Boolean(document.querySelector(".patient-day"))
`))
const afterNestedLock = await run("return document.body.style.overflow + '/' + document.documentElement.style.overflow")
if (afterNestedLock.includes("hidden")) throw new Error(`项目卡关闭后滚动锁没有解除：${afterNestedLock}`)
console.log("5 设备替换嵌套弹层的两次返回分层：通过")

// 6. 有分歧时：一次返回就回今日单，「也记回病症」是非阻塞提示，不把人拦在病人页。
await post(`/api/entries/${cleanEntryId}/items`, { deviceId: devId, targetId: "quad", side: "left" })
await run("history.back()")
await waitCond("返回今日单并出现记回提示", () => run(`
  return Boolean(document.querySelector(".today .today-remember"))
    && !document.querySelector(".patient-day")
`))
await clickButton("不用")
await waitCond("只记今天并关掉提示", () => run(`
  return Boolean(document.querySelector(".today"))
    && !document.querySelector(".today-remember")
    && !document.querySelector(".patient-day")
`))
console.log("6 分歧后的非阻塞记回提示：通过")

// 7. 设置页复用同一基元：标题关联、容器初始焦点、双向 Tab 圈、Escape 和焦点/滚动恢复。
await clickButton("设置")
await waitCond("设置弹层", () => run("return document.querySelector('.sheet-back .sheet h2')?.textContent === '设置'"))
await checkSheetKeyboard("设置", ".sheet-back .sheet")
await run("document.activeElement.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))")
await waitCond("Escape 关设置", () => run("return !document.querySelector('.sheet-back .sheet')"))
await checkFocusRestored("设置弹层关闭", "设置")
console.log("7 设置与病人弹层的键盘可访问性：通过")

console.log("BACK_BUTTON_OK")
}
