// 浏览器端到端回归：自己起一套一次性环境（临时数据目录 + 打包前端 + 独立端口），
// 不碰 data/ 里的真实档案，也不需要另开开发服务或带调试端口的浏览器。
// 前提：本机有 Chromium（Playwright 缓存或系统浏览器；可用 CHROME_PATH 指定）。
import { spawn, spawnSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"

// import.meta.url 的 pathname 带中文时是 URL 编码过的，必须 fileURLToPath 还原。
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const PORT = Number(process.env.E2E_PORT || 8178)
const BASE = `http://127.0.0.1:${PORT}`

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function buildClient() {
  if (process.env.SKIP_BUILD === "1") return
  // 打包到独立的 dist-e2e，不碰线上正在服务的 client/dist。
  const viteBin = path.join(root, "node_modules", "vite", "bin", "vite.js")
  const result = spawnSync(
    process.execPath,
    [viteBin, "build", "--config", "client/vite.config.js", "--outDir", "dist-e2e"],
    { cwd: root, stdio: "inherit" },
  )
  if (result.status !== 0) throw new Error("前端打包失败，先解决 build 再跑 UI 回归")
}

async function startServer(dataDir) {
  const server = spawn(process.execPath, ["server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: dataDir,
      PORT: String(PORT),
      HOST: "127.0.0.1",
      DIST_DIR: path.join(root, "client", "dist-e2e"),
    },
    stdio: ["ignore", "pipe", "pipe"],
  })
  server.stdout.on("data", () => {})
  server.stderr.on("data", (chunk) => process.stderr.write(`[clinic-e2e] ${chunk}`))
  for (let i = 0; i < 80; i += 1) {
    try {
      const response = await fetch(`${BASE}/api/health`)
      if (response.ok) return server
    } catch {
      /* 还没起来，接着等 */
    }
    await sleep(250)
  }
  server.kill()
  throw new Error("临时服务没起来")
}

async function launchBrowser() {
  const direct = await chromium.launch({ headless: true }).catch(() => null)
  if (direct) return direct
  const candidates = [
    process.env.CHROME_PATH,
    ...fs
      .readdirSync(path.join(os.homedir(), ".cache", "ms-playwright"))
      .filter((name) => /^chromium-\d+$/.test(name))
      .sort()
      .reverse()
      .map((name) => path.join(os.homedir(), ".cache", "ms-playwright", name, "chrome-linux", "chrome")),
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
  ].filter(Boolean)
  for (const executablePath of candidates) {
    if (!fs.existsSync(executablePath)) continue
    try {
      return await chromium.launch({ headless: true, executablePath })
    } catch {
      /* 这个起不来，试下一个 */
    }
  }
  throw new Error("找不到能用的 Chromium：装一份 Playwright 浏览器（npx playwright install chromium）或设 CHROME_PATH")
}

buildClient()
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-ui-e2e-"))
const server = await startServer(dataDir)
const browser = await launchBrowser()
let soloServer = null

async function context() {
  const ctx = await browser.newContext({ viewport: { width: 430, height: 932 }, deviceScaleFactor: 1 })
  const page = await ctx.newPage()
  return { ctx, page }
}

async function evaluate(page, expression) {
  return page.evaluate(expression)
}

async function text(page) {
  return evaluate(page, "document.body ? document.body.innerText : ''")
}

async function waitText(page, includes, timeout = 8000) {
  const start = Date.now()
  let latest = ""
  while (Date.now() - start < timeout) {
    latest = await text(page)
    if (includes.every((part) => latest.includes(part))) return latest
    await sleep(150)
  }
  throw new Error(`等待超时，想看到 ${includes.join(" / ")}，页面是：\n${latest}`)
}

async function run(page, expression) {
  return evaluate(page, `(() => { ${expression} })()`)
}

async function fill(page, label, value) {
  await run(page, `
    const label = [...document.querySelectorAll("label")].find((node) => node.textContent.includes(${JSON.stringify(label)}))
    const input = label?.querySelector("input")
    if (!input) throw new Error("找不到字段 ${label}")
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
    set.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event("input", { bubbles: true }))
  `)
}

// 安排面板顶部的搜索框不带 label，按 aria-label 找。
async function fillAria(page, label, value) {
  await run(page, `
    const input = document.querySelector('input[aria-label=${JSON.stringify(label)}]')
    if (!input) throw new Error("找不到字段 ${label}")
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
    set.call(input, ${JSON.stringify(value)})
    input.dispatchEvent(new Event("input", { bubbles: true }))
  `)
}

async function clickButton(page, name) {
  const clicked = await run(page, `
    const name = ${JSON.stringify(name)}
    const buttons = [...document.querySelectorAll("button")]
    const exact = buttons.find((node) => node.textContent.trim().replace(/\\s+/g, " ") === name)
    const row = buttons.find((node) => node.classList.contains("row-btn") && node.textContent.replace(/\\s+/g, "").includes(name))
    const button = exact || row
    if (!button) return false
    button.click()
    return true
  `)
  if (!clicked) throw new Error(`找不到按钮 ${name}`)
}

async function shot(page, file) {
  await page.screenshot({ path: file })
}

async function waitReady(page) {
  const start = Date.now()
  let latest = ""
  while (Date.now() - start < 30000) {
    latest = await run(page, `return document.querySelector(".body-stage-view")?.dataset.ready || ""`)
    if (latest === "1") return
    await sleep(200)
  }
  const pageText = await text(page)
  throw new Error(`人体模型没有准备好：\n${pageText.slice(0, 400)}`)
}

async function tapBody(page, name, yaw, nudgeY = 0) {
  // picks 每个目标只给一个确定性锚点；可侧化目标优先患者左侧。BodyParts3D
  // 正面 x>0 是患者左侧，因此正 x 锚点对应的清单侧别是「左」。
  await run(page, `
    const view = document.querySelector(".body-stage-view")
    const canvas = view?.querySelector("canvas")
    if (!view || !canvas || view.dataset.ready !== "1") throw new Error("人体还没出来")
    const picks = JSON.parse(view.dataset.picks)
    const camera = JSON.parse(view.dataset.camera)
    const target = picks[${JSON.stringify(name)}]
    if (!target) throw new Error("没有可点的位置：" + ${JSON.stringify(name)} + " " + view.dataset.picks)
    const yaw = ${yaw}
    const cos = Math.cos(yaw)
    const sin = Math.sin(yaw)
    const x = target.x * cos + target.z * sin
    const z = -target.x * sin + target.z * cos
    const y = target.y
    const rect = canvas.getBoundingClientRect()
    const tan = Math.tan((camera.fov * Math.PI) / 180 / 2)
    const aspect = rect.width / rect.height
    const depth = camera.z - z
    const ndcX = x / (depth * tan * aspect)
    const ndcY = (y - camera.lookY) / (depth * tan)
    const clientX = rect.left + ((ndcX + 1) / 2) * rect.width
    const clientY = rect.top + ((1 - ndcY) / 2) * rect.height + ${nudgeY}
    view.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX, clientY, pointerId: 1, button: 0 }))
    view.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX, clientY, pointerId: 1, button: 0 }))
  `)
}

try {
  const doctor = await context()
  await doctor.page.goto(`${BASE}/?device=1`, { waitUntil: "load" })
  await waitText(doctor.page, ["进入治疗室", "我的名字"])
  await fill(doctor.page, "我的名字", "之之")
  await clickButton(doctor.page, "进入治疗室")
  await waitText(doctor.page, ["今日单", "之之"])
  await shot(doctor.page, "/tmp/physio-today.png")
  console.log("1 建立名字：通过")

  const aide = await context()
  await aide.page.goto(`${BASE}/?device=2`, { waitUntil: "load" })
  // 单人名单：自动认领为「之之」，不问身份直接进今日单。
  await waitText(aide.page, ["今日单", "之之"])
  // 要当第二个名字：设置 → 我是谁 → 新名字。
  await clickButton(aide.page, "设置")
  await waitText(aide.page, ["我是谁"])
  await aide.page.locator(".settings-identity summary").click()
  await fill(aide.page, "新名字", "小李")
  await clickButton(aide.page, "加名字并切换")
  await waitText(aide.page, ["今日单", "小李"])
  console.log("1b 单人免选身份直接进；加第二个名字走设置：通过")

  await clickButton(doctor.page, "安排")
  await waitText(doctor.page, ["安排患者"])
  await fillAria(doctor.page, "搜病人或输入新病人姓名", "王阿姨")
  await clickButton(doctor.page, "新建：王阿姨")
  await fill(doctor.page, "病症名称", "右膝疼痛")
  await clickButton(doctor.page, "空白开始，进去点选")
  await waitText(doctor.page, ["王阿姨", "先点要治的地方"])
  await waitReady(doctor.page)
  // 模型就绪后布局还在稳定（画布尺寸、字体），等一等再按锚点投影点击。
  await sleep(800)
  for (let attempt = 0; attempt < 3; attempt += 1) {
    await tapBody(doctor.page, "knee", 0)
    await sleep(300)
    // 膝盖点位点出来可能带左右（要治 右膝盖）：认「要治」+「膝盖」就行。
    const chiefOk = await run(
      doctor.page,
      `const text = document.body.innerText; return text.includes("要治") && text.includes("膝盖")`,
    )
    if (chiefOk) break
  }
  await clickButton(doctor.page, "背面")
  await sleep(400)
  // 承山标记球已外移缩小，点选时若穴位挡在肌肉正前方会认后面的肌肉；
  // 比目鱼肌从背后看被腓肠肌盖着，往脚踝方向让一让（比目鱼肌在远端露出）。
  for (const [name, nudgeY] of [["hamstring", 0], ["soleus", 26], ["plantar", 0], ["lumbar", 0]]) {
    await tapBody(doctor.page, name, Math.PI, nudgeY)
    await sleep(250)
  }
  await waitText(doctor.page, ["膝盖", "腘绳肌", "比目鱼肌", "足底", "腰"])
  const listOrder = await run(doctor.page, `return [...document.querySelectorAll(".patient-target")].map((node) => node.textContent).join(">")`)
  if (listOrder !== "左腘绳肌>左比目鱼肌>左足底>腰") throw new Error(`清单顺序不对：${listOrder}`)
  let labels = ""
  for (let attempt = 0; attempt < 20; attempt += 1) {
    labels = await run(doctor.page, `return [...document.querySelectorAll(".body-stage-label")].map((node) => node.textContent).filter(Boolean).sort().join(",")`)
    if (labels === "1,2,3,4") break
    await sleep(100)
  }
  if (labels !== "1,2,3,4") throw new Error(`人体序号不对：${labels}`)
  await shot(doctor.page, "/tmp/physio-body.png")
  console.log("3 点选顺序出现在清单和人体：通过")

  // 「全部派给」应在主操作栏（加项旁），不在「更多」里才找得到。
  const assignAllInActions = await run(doctor.page, `
    const actions = document.querySelector(".patient-actions")
    return Boolean(actions && [...actions.querySelectorAll("button")].some((b) => b.textContent.trim() === "全部派给"))
  `)
  if (!assignAllInActions) throw new Error("主操作栏没有「全部派给」")

  // 行内派工：点「未派」只弹出名单。
  const whoClicked = await run(doctor.page, `
    const who = document.querySelector(".patient-who")
    if (!who) return false
    who.click()
    return true
  `)
  if (!whoClicked) throw new Error("找不到行内派给按钮")
  await waitText(doctor.page, ["派给谁", "小李"])
  await clickButton(doctor.page, "小李")
  await waitText(doctor.page, ["小李"])
  console.log("3b 行内派工：通过")

  // 点已标记肌肉：弹出该部位上的组，而不是再加一项。
  await tapBody(doctor.page, "hamstring", Math.PI, 0)
  await sleep(400)
  await waitText(doctor.page, ["腘绳肌", "再加一项"])
  const groupOk = await run(doctor.page, `
    return Boolean(document.querySelector(".patient-body-item") && document.body.innerText.includes("再加一项"))
  `)
  if (!groupOk) throw new Error("点已标记肌肉没有出组")
  await clickButton(doctor.page, "收起")
  console.log("3c 点已标记肌肉出组：通过")

  // 主清单直接露出常见搭配：不先开「加项」，点一下入库；区域可收起，更多仍进原面板。
  await waitText(doctor.page, ["常见搭配", "股四头肌"])
  const pairingWithoutSheet = await run(doctor.page, `return !document.querySelector(".patient-shade")`)
  if (!pairingWithoutSheet) throw new Error("常见搭配仍要先打开加项面板")
  const compactPairingCount = await run(
    doctor.page,
    `return document.querySelectorAll(".patient-pairings .pairing-chip").length`,
  )
  if (!compactPairingCount || compactPairingCount > 4) throw new Error(`主清单搭配芯片不够紧凑：${compactPairingCount}`)
  await run(doctor.page, `document.querySelector(".patient-pairings summary").click()`)
  const pairingCollapsed = await run(
    doctor.page,
    `const area = document.querySelector(".patient-pairings"); return Boolean(area && !area.open)`,
  )
  if (!pairingCollapsed) throw new Error("常见搭配不能收起")
  await run(doctor.page, `document.querySelector(".patient-pairings summary").click()`)
  const chipClicked = await run(doctor.page, `
    const chip = [...document.querySelectorAll(".patient-pairings .pairing-chip")].find((b) => b.textContent.includes("股四头肌"))
    if (!chip) return false
    chip.click()
    return true
  `)
  if (!chipClicked) throw new Error("主清单里没有股四头肌芯片")
  await sleep(400)
  // 芯片自己也叫股四头肌，得分清：看治疗单行里是不是真多了一项。
  let quadOnList = false
  for (let attempt = 0; attempt < 20 && !quadOnList; attempt += 1) {
    quadOnList = await run(
      doctor.page,
      `return [...document.querySelectorAll(".patient-target")].some((node) => node.textContent.includes("股四头肌"))`,
    )
    if (!quadOnList) await sleep(100)
  }
  if (!quadOnList) throw new Error("点主清单芯片没有把股四头肌加进治疗单")
  await clickButton(doctor.page, "更多搭配")
  await waitText(doctor.page, ["常见搭配", "髂胫束"])
  const fullPairingCount = await run(
    doctor.page,
    `return document.querySelectorAll(".patient-sheet .patient-pairing-block .pairing-chip").length`,
  )
  if (fullPairingCount <= compactPairingCount) throw new Error("更多搭配没有进入完整的原加项面板")
  await clickButton(doctor.page, "收起")
  console.log("3d 主清单常见搭配直选、折叠和更多搭配：通过")

  await clickButton(doctor.page, "返回")
  await waitText(doctor.page, ["今日单", "王阿姨"])
  await clickButton(doctor.page, "王阿姨")
  await waitText(doctor.page, ["腘绳肌", "按摩", "沿肌纤维", "8 分钟"])
  await clickButton(doctor.page, "全部派给")
  // 清单上已有一个项目派给了小李；只点弹层内的姓名，避免误开行内改派。
  const assignAll = doctor.page.getByRole("dialog", { name: "全部派给" })
  await assignAll.getByRole("button", { name: "小李", exact: true }).click()
  await assignAll.waitFor({ state: "detached" })
  const assigned = await doctor.page.locator(".patient-who").allTextContents()
  if (assigned.length !== 5 || assigned.some((who) => !who.includes("小李"))) throw new Error(`整单派工没有生效：${assigned}`)
  await clickButton(doctor.page, "完成")
  await waitText(doctor.page, ["已完成"])
  const bodyTaps = await run(doctor.page, `return document.body.innerText.includes("先点要治的地方")`)
  if (bodyTaps) throw new Error("老病人仍要求先点人体")
  await clickButton(doctor.page, "返回")
  await waitText(doctor.page, ["今日单"])
  console.log("2 老病人一次派完并完成：通过")

  await aide.page.goto(`${BASE}/?device=2`, { waitUntil: "load" })
  await waitText(aide.page, ["今日单", "王阿姨"])
  // 助手首次进入的是执行队列，拖动排序要从全部患者进入。
  await aide.page.getByRole("tab", { name: /我的任务/, selected: true }).waitFor()
  await aide.page.getByRole("tab", { name: "全部患者", exact: true }).click()
  await clickButton(aide.page, "王阿姨")
  await waitText(aide.page, ["腘绳肌", "比目鱼肌"])
  await run(aide.page, `
    const handle = document.querySelector(".patient-handle")
    const row = handle.closest("[data-item]")
    const height = row.getBoundingClientRect().height
    const rect = handle.getBoundingClientRect()
    const startX = rect.left + 8
    const startY = rect.top + 8
    handle.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, clientX: startX, clientY: startY, pointerId: 7, button: 0, buttons: 1 }))
    window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: startX, clientY: startY + height + 8, pointerId: 7, button: 0, buttons: 1 }))
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, clientX: startX, clientY: startY + height + 8, pointerId: 7, button: 0 }))
  `)
  await sleep(400)
  await clickButton(aide.page, "返回")
  // 非阻塞离开：一次返回直接回今日单，档案问题变成被动提示条。
  await waitText(aide.page, ["今日单", "只记在今天"])
  await clickButton(aide.page, "不用")
  await clickButton(doctor.page, "王阿姨")
  await waitText(doctor.page, ["比目鱼肌", "腘绳肌"])
  const doctorOrder = await run(doctor.page, `return [...document.querySelectorAll(".patient-target")].map((node) => node.textContent).join(">")`)
  if (!doctorOrder.startsWith("左比目鱼肌>左腘绳肌")) throw new Error(`两台顺序不一致：${doctorOrder}`)
  const clinic = JSON.parse(fs.readFileSync(path.join(dataDir, "clinic.json")))
  const savedPatient = clinic.patients.find((patient) => patient.name === "王阿姨")
  const savedOrder = savedPatient.conditions[0].items.map((item) => item.targetId)
  // 新鲜病症第一次离开病人页时静默归档当天这套（含 3d 芯片加的股四头肌），
  // 之后派工/完成/拖动都不再写回。
  if (savedOrder.join(">") !== "hamstring>soleus>plantar>lumbar>quad") {
    throw new Error(`病症被改写了：${savedOrder.join(">")}`)
  }
  if (savedPatient.conditions[0].items.some((item) => item.assigneeId || item.done)) {
    throw new Error("派给谁或完成写进了病症")
  }
  const todayEntry = Object.values(clinic.days)[0].entries.find((entry) => entry.patientId === savedPatient.id)
  const todayOrder = todayEntry.items.map((item) => item.targetId)
  if (todayOrder[0] !== "soleus" || todayOrder[1] !== "hamstring") {
    throw new Error(`今天的单没有新顺序：${todayOrder.join(">")}`)
  }
  console.log("4 另一台看到新顺序：", doctorOrder)
  console.log("5 派发和完成不写回，不更新则病症保持旧顺序：通过")

  // 助手离开时已答过这一轮：没有新改动时返回不再出现「记回病症」提示。
  await clickButton(doctor.page, "返回")
  await waitText(doctor.page, ["今日单"])
  // 改了新内容（说一句加一项）后提示重新点亮；点「也记回病症」就把今天这套写回档案。
  await clickButton(doctor.page, "王阿姨")
  await waitText(doctor.page, ["比目鱼肌"])
  await clickButton(doctor.page, "加项")
  await run(doctor.page, `
    const input = document.querySelector(".patient-quick-input")
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
    set.call(input, "小腿肚按摩6分钟")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  `)
  await sleep(300)
  await clickButton(doctor.page, "加 1 项")
  await waitText(doctor.page, ["腓肠肌"])
  await clickButton(doctor.page, "收起")
  await clickButton(doctor.page, "返回")
  await waitText(doctor.page, ["只记在今天"])
  await clickButton(doctor.page, "也记回病症")
  await waitText(doctor.page, ["已把王阿姨今天的改动记回病症"])
  await sleep(300)
  {
    const clinic = JSON.parse(fs.readFileSync(path.join(dataDir, "clinic.json")))
    const saved = clinic.patients.find((patient) => patient.name === "王阿姨")
    const order = saved.conditions[0].items.map((item) => item.targetId)
    if (!order.includes("gastroc")) throw new Error(`记回病症没写入新加的小腿肚：${order.join(">")}`)
  }
  console.log("5b 非阻塞记回病症：默认只改今天，明确点过才写回档案：通过")

  await clickButton(doctor.page, "安排")
  await fillAria(doctor.page, "搜病人或输入新病人姓名", "李叔")
  await clickButton(doctor.page, "新建：李叔")
  await fill(doctor.page, "病症名称", "腰紧")
  await clickButton(doctor.page, "空白开始，进去点选")
  await waitText(doctor.page, ["李叔", "加项"])
  console.log("6a 无项时主路径露出加项（面板里说一句自动聚焦）：通过")
  await clickButton(doctor.page, "返回")
  await waitText(doctor.page, ["今日单", "李叔"])
  await clickButton(doctor.page, "王阿姨")
  await waitText(doctor.page, ["比目鱼肌"])
  // 复制等次要操作收在「更多」里：先展开（等「档案」出现），再点「复制」。
  await clickButton(doctor.page, "更多")
  await waitText(doctor.page, ["档案"])
  await clickButton(doctor.page, "复制")
  await waitText(doctor.page, ["复制到"])
  await clickButton(doctor.page, "李叔")
  await clickButton(doctor.page, "复制")
  await waitText(doctor.page, ["已复制，派给谁要重新填"])
  // 这一轮的问询在 5b 已经答过：复制不碰今天的单，返回不再问。
  await clickButton(doctor.page, "返回")
  await waitText(doctor.page, ["今日单", "李叔"])
  await clickButton(doctor.page, "李叔")
  await waitText(doctor.page, ["李叔"])
  // 复制来的病症不在今天单上：「把…加入今天」的入口也收在「更多」里。
  await clickButton(doctor.page, "更多")
  await waitText(doctor.page, ["把「右膝疼痛」加入今天"])
  await clickButton(doctor.page, "把「右膝疼痛」加入今天")
  await waitText(doctor.page, ["腘绳肌", "未派"])
  console.log("6 复制后派给谁为空：通过")

  const broken = await context()
  await broken.ctx.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...args) {
      if (String(type).includes("webgl")) return null
      return original.call(this, type, ...args)
    }
  })
  await broken.page.goto(`${BASE}/?device=3`, { waitUntil: "load" })
  await waitText(broken.page, ["今天你是谁"])
  await clickButton(broken.page, "之之")
  await waitText(broken.page, ["今日单"])
  await clickButton(broken.page, "李叔")
  await waitText(broken.page, ["模型没有加载出来", "腘绳肌"])
  await clickButton(broken.page, "完成")
  await waitText(broken.page, ["已完成", "模型没有加载出来"])
  console.log("7 模型失败时清单仍能完成：通过")

  // 8 单人治疗室免选身份：第二台手机打开不问「今天你是谁」，直接就是今日单。
  const soloDir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-ui-e2e-solo-"))
  const soloPort = PORT + 1
  soloServer = spawn(process.execPath, ["server/index.js"], {
    cwd: root,
    env: {
      ...process.env,
      DATA_DIR: soloDir,
      PORT: String(soloPort),
      HOST: "127.0.0.1",
      DIST_DIR: path.join(root, "client", "dist-e2e"),
    },
    stdio: "ignore",
  })
  const soloBase = `http://127.0.0.1:${soloPort}`
  for (let i = 0; i < 80; i += 1) {
    try {
      if ((await fetch(`${soloBase}/api/health`)).ok) break
    } catch {
      /* 还没起来 */
    }
    await sleep(250)
  }
  const soloDoctor = await context()
  await soloDoctor.page.goto(`${soloBase}/?device=9`, { waitUntil: "load" })
  await waitText(soloDoctor.page, ["进入治疗室", "我的名字"])
  await fill(soloDoctor.page, "我的名字", "独立医生")
  await clickButton(soloDoctor.page, "进入治疗室")
  await waitText(soloDoctor.page, ["今日单", "独立医生"])
  const shots = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-body-views-"))
  const screenshot = (page, name) => shot(page, path.join(shots, `${name}.png`))
  await screenshot(soloDoctor.page, "home-empty")
  // 加个病人和一项：单人时派工界面收起，项目自动记在唯一的人名下。
  await run(soloDoctor.page, `localStorage.setItem("physio-model-tucked", "1")`)
  await clickButton(soloDoctor.page, "安排")
  await waitText(soloDoctor.page, ["安排患者"])
  await fillAria(soloDoctor.page, "搜病人或输入新病人姓名", "赵阿姨")
  await screenshot(soloDoctor.page, "arrange-create")
  await soloDoctor.page.getByRole("button", { name: "直接点人体" }).click()
  await waitText(soloDoctor.page, ["赵阿姨", "先点要治的地方"])
  await waitReady(soloDoctor.page)
  await screenshot(soloDoctor.page, "body-empty")
  await clickButton(soloDoctor.page, "加项")
  await run(soloDoctor.page, `
    const input = document.querySelector(".patient-quick-input")
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
    set.call(input, "右腰 臀部松解8分钟")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  `)
  await sleep(300)
  await clickButton(soloDoctor.page, "加 1 项")
  await waitText(soloDoctor.page, ["松解", "8 分钟"])
  await soloDoctor.page.locator(".patient-sheet").getByRole("button", { name: "收起", exact: true }).click()
  // 收起人体：清单占满工作区，主诉仍保留在标题栏；展开即回。
  await soloDoctor.page.getByRole("button", { name: /收起人体，展开清单/ }).click()
  if (!(await run(soloDoctor.page, `return Boolean(document.querySelector(".patient-stage-tucked"))`))) {
    throw new Error("收起人体后没有出现横幅")
  }
  await clickButton(soloDoctor.page, "展开人体")
  let expanded = false
  for (let attempt = 0; attempt < 20 && !expanded; attempt += 1) {
    expanded = await run(soloDoctor.page, `return Boolean(document.querySelector(".patient-stage-tuck"))`)
    if (!expanded) {
      await clickButton(soloDoctor.page, "展开人体").catch(() => {})
      await sleep(150)
    }
  }
  if (!expanded) throw new Error("展开人体没有恢复模型区")
  const soloUiHidden = await run(
    soloDoctor.page,
    `const text = document.body.innerText; return !text.includes("全部派给") && !text.includes("未派")`,
  )
  if (!soloUiHidden) throw new Error("单人时病人页还露着派工界面")
  const soloClinic = JSON.parse(fs.readFileSync(path.join(soloDir, "clinic.json")))
  const soloStaff = soloClinic.staff[0]
  const soloEntry = Object.values(soloClinic.days)[0].entries[0]
  if (soloEntry.items.some((item) => item.assigneeId !== soloStaff.id)) {
    throw new Error("单人模式下加项没有自动派给唯一的人")
  }
  const soloSecond = await context()
  await soloSecond.page.goto(`${soloBase}/?device=10`, { waitUntil: "load" })
  await waitText(soloSecond.page, ["今日单", "赵阿姨"])
  const secondSees = await run(
    soloSecond.page,
    `const text = document.body.innerText; return !text.includes("今天你是谁") && !text.includes("派给我的") && !text.includes("按人")`,
  )
  if (!secondSees) throw new Error("单人时还在问身份或露出派工标签")
  console.log("8 单人免选身份 + 派工界面自动收起：通过")

  // 单人转团队，另一个标签独立认领。真实 WebGL 点选、标注和反馈在同一张单上往返。
  const doc = soloDoctor.page
  const intern = await soloDoctor.ctx.newPage()
  soloDoctor.ctx.setDefaultTimeout(10000)
  const button = (root, name) => root.getByRole("button", { name, exact: true })
  const entryNow = () => Object.values(JSON.parse(fs.readFileSync(path.join(soloDir, "clinic.json"))).days)[0].entries[0]
  const modal = (page) => page.locator(".execution-teaching")
  async function markModel(page, arrow = false) {
    const model = modal(page)
    await model.locator('[data-ready="1"]').waitFor()
    const canvas = model.locator("canvas")
    const rect = await canvas.boundingBox()
    await canvas.click({ position: { x: rect.width / 2, y: rect.height / 2 } })
    await model.locator(".body-annotation circle[cx]").waitFor()
    if (arrow) {
      await canvas.click({ position: { x: rect.width / 2, y: rect.height / 2 + 35 } })
      await model.locator(".body-annotation path[d]").waitFor()
    }
  }
  await button(doc, "返回").click()
  await button(doc, "添加实习生").click()
  await doc.getByLabel("实习生或治疗师姓名").fill("小周")
  await button(doc, "添加到名单").click()
  await doc.locator(".team-load").filter({ hasText: "2 人" }).click()
  await doc.locator(".team-overview").getByText("小周", { exact: true }).waitFor()
  await doc.getByRole("tab", { name: "全部患者", exact: true }).click()
  if (await doc.locator(".today-home-name").innerText() !== "独立医生") throw new Error("添加实习生切换了本机身份")
  await intern.goto(`${soloBase}/?device=intern`)
  await button(intern, "小周").click()
  await intern.getByRole("tab", { name: /我的任务/, selected: true }).waitFor()
  await doc.locator(".today-row").filter({ hasText: "赵阿姨" }).click()
  await waitReady(doc)
  await button(doc, "多选").click()
  await button(doc, "背面").click()
  await tapBody(doc, "hamstring", Math.PI)
  await doc.locator(".body-batch-picks").filter({ hasText: "左腘绳肌" }).waitFor()
  await button(doc, "正面").click()
  await tapBody(doc, "quad", 0)
  await doc.locator(".body-batch-picks").filter({ hasText: "左股四头肌" }).waitFor()
  const labelsInBatch = doc.locator(".body-stage-label.is-selected")
  await labelsInBatch.nth(1).waitFor()
  const [backLabel, frontLabel] = await Promise.all([/^2$/, /^3$/].map((hasText) => labelsInBatch.filter({ hasText }).boundingBox()))
  if (Math.abs(backLabel.y - frontLabel.y) < backLabel.height && Math.abs(backLabel.x - frontLabel.x) < backLabel.width) {
    throw new Error("前后肌肉序号互相遮挡")
  }
  await doc.mouse.click(backLabel.x + backLabel.width / 2, backLabel.y + backLabel.height / 2)
  await doc.locator(".body-batch-picks").filter({ hasText: "左腘绳肌" }).waitFor({ state: "detached" })
  await doc.locator(".body-batch-picks").filter({ hasText: "左股四头肌" }).waitFor()
  await doc.locator(".body-batch-picks button").click()
  await button(doc, "背面").click()
  await tapBody(doc, "hamstring", Math.PI)
  await button(doc, "正面").click()
  await tapBody(doc, "quad", 0)
  if (entryNow().items.length !== 1) throw new Error("多选确认前写入了项目")
  await doc.getByLabel("手法", { exact: true }).selectOption("release")
  await doc.getByLabel("每项分钟").fill("6")
  await doc.getByLabel("批量派给").selectOption({ label: "派给 小周" })
  await screenshot(doc, "body-batch")
  await button(doc, "确认派工").click()
  await doc.locator(".body-picked").filter({ hasText: "左股四头肌" }).waitFor()
  await intern.locator(".execution-card.is-current").filter({ hasText: "左腘绳肌" }).waitFor()
  await intern.locator(".today-my-later").filter({ hasText: "左股四头肌" }).waitFor()
  const batch = entryNow()
  if (batch.items.length !== 3 || batch.items[1].dose.minutes !== 6 || batch.items[2].assigneeId !== batch.items[1].assigneeId) throw new Error("批量派工落库错误")
  await button(doc.locator(".today-last-action"), "知道了").click()
  await screenshot(doc, "body-plan")
  await button(doc.locator(".body-picked"), "带教").click()
  await doc.getByLabel("操作要点").fill("先核对左侧与标注位置，等老师示范。")
  await doc.getByLabel("为什么做").fill("练习辨认左右与方向")
  await button(doc, "在人体上标位置").click()
  await markModel(doc, true)
  await button(modal(doc), "保存视角和说明").click()
  await modal(doc).waitFor({ state: "detached" })
  await button(doc, "说明已保存").waitFor()
  if (!entryNow().items[2].teachingView?.end) throw new Error("带教箭头没有入库")
  await button(doc, "收起").click()
  await button(doc, "评估").click()
  await tapBody(doc, "quad", 0)
  await doc.getByRole("dialog", { name: "左股四头肌 · 评估" }).waitFor()
  await button(doc, "疼痛 4").click()
  await button(doc, "局部").click()
  await doc.getByLabel("待确认").fill("模拟评估·复查")
  await button(doc, "保存此处评估").click()
  await doc.locator(".assessment-map").filter({ hasText: "模拟评估·复查" }).waitFor()
  await doc.locator(".body-stage-label.is-review").filter({ hasText: "疼4" }).waitFor()
  await screenshot(doc, "assessment-map")
  if (entryNow().items.length !== 3 || (await text(intern)).includes("模拟评估")) throw new Error("评估混入任务")
  await button(doc, "手动").click()
  await button(doc, "返回").click()
  await doc.locator(".team-load").waitFor()
  await screenshot(doc, "doctor-home")
  await button(intern, "完成并下一步").click()
  await intern.locator(".execution-card.is-current").filter({ hasText: "左股四头肌" }).waitFor()
  await screenshot(intern, "intern-todo")
  await button(intern, "看位置").click()
  await modal(intern).locator(".body-annotation path[d]").waitFor()
  await screenshot(intern, "intern-position")
  await button(modal(intern), "关闭").click()
  await button(intern, "遇到问题").click()
  await intern.locator(".execution-report textarea").fill("请核对我圈的位置")
  await button(intern, "标出疑问位置").click()
  await markModel(intern)
  await button(modal(intern), "附上位置").click()
  await button(intern, "反馈并暂停此项").click()
  await doc.locator(".dispatch-review").waitFor()
  await screenshot(doc, "doctor-review")
  await doc.locator(".dispatch-review").click()
  await button(doc, "查看疑问位置").click()
  await modal(doc).locator(".body-annotation circle[cx]").waitFor()
  await screenshot(doc, "feedback-location")
  await button(modal(doc), "关闭").click()
  await button(doc, "已处理，恢复执行").click()
  await intern.locator(".execution-card.is-current").filter({ hasText: "左股四头肌" }).waitFor()
  const restored = entryNow().items[2]
  if (restored.problemView || restored.problem || !restored.teachingView?.end) throw new Error("恢复执行未正确分离带教和疑问位置")
  await button(doc, "收起").click()
  await doc.setViewportSize({ width: 320, height: 568 })
  await doc.emulateMedia({ colorScheme: "dark" })
  await button(doc, "多选").click()
  await doc.getByLabel("按名称选部位").selectOption("piriformis:right")
  await doc.locator(".body-batch-picks").filter({ hasText: "右梨状肌" }).waitFor()
  await screenshot(doc, "narrow-dark")
  if (await doc.locator(".body-batch, .patient-lower, .body-toolbar").evaluateAll((nodes) => nodes.some((el) => el.scrollWidth > el.clientWidth + 1))) throw new Error("320px 多选界面横向溢出")
  const confirmBox = await button(doc, "确认派工").boundingBox()
  if (!confirmBox || confirmBox.y + confirmBox.height > 568) throw new Error("窄屏需要滑动才能看到确认派工按钮")
  console.log(`8b 人体多选、带教视角与箭头、分部位评估、双端反馈恢复、窄屏：通过（截图：${shots}）`)

  // 分包失败兜底：人体 chunk 被拦截时，病人页只替换模型区，清单/搜索照常可用。
  const brokenBody = await browser.newContext({
    viewport: { width: 430, height: 932 },
    storageState: await doctor.ctx.storageState(),
    // 禁用 SW：否则分包请求由 service worker 代取，Playwright 的路由拦截不到。
    serviceWorkers: "block",
  })
  await brokenBody.route("**/assets/BodyStage-*.js", (route) => route.abort())
  const brokenBodyPage = await brokenBody.newPage()
  await brokenBodyPage.goto(`${BASE}/?device=1`, { waitUntil: "load" })
  await waitText(brokenBodyPage, ["今日单"])
  await clickButton(brokenBodyPage, "王阿姨")
  await waitText(brokenBodyPage, ["人体暂时不可用", "清单、搜索和派工照常可用", "常见搭配"])
  const pairingAvailableWithoutBody = await run(
    brokenBodyPage,
    `return Boolean(document.querySelector(".patient-pairings .pairing-chip:not(:disabled)"))`,
  )
  if (!pairingAvailableWithoutBody) throw new Error("人体分包失败后主清单搭配不可用")
  await clickButton(brokenBodyPage, "加项")
  await waitText(brokenBodyPage, ["常见搭配"])
  await brokenBody.close()
  console.log("9 人体分包失败只替换模型区，清单照常可用：通过")

  // 病人页 chunk 失败：应用不白屏，能重新载入或回今日单。
  const brokenEntry = await browser.newContext({
    viewport: { width: 430, height: 932 },
    storageState: await doctor.ctx.storageState(),
    serviceWorkers: "block",
  })
  await brokenEntry.route("**/assets/PatientDay-*.js", (route) => route.abort())
  const brokenEntryPage = await brokenEntry.newPage()
  await brokenEntryPage.goto(`${BASE}/?device=1`, { waitUntil: "load" })
  await waitText(brokenEntryPage, ["今日单"])
  await clickButton(brokenEntryPage, "王阿姨")
  await waitText(brokenEntryPage, ["病人页没加载成功", "回今日单"])
  await clickButton(brokenEntryPage, "回今日单")
  await waitText(brokenEntryPage, ["今日单", "王阿姨"])
  await brokenEntry.close()
  console.log("10 病人页分包失败有兜底并可返回今日单：通过")

  // 嵌套弹层返回：设备替换叠在项目卡上；每次返回只撤一层，未保存参数不能丢。
  await doctor.page.goto(`${BASE}/?device=1`, { waitUntil: "load" })
  await waitText(doctor.page, ["今日单"])
  await clickButton(doctor.page, "安排")
  await waitText(doctor.page, ["安排患者"])
  await fillAria(doctor.page, "搜病人或输入新病人姓名", "返回测试")
  await clickButton(doctor.page, "新建：返回测试")
  await fill(doctor.page, "病症名称", "左膝")
  await clickButton(doctor.page, "空白开始，进去点选")
  await waitText(doctor.page, ["返回测试", "先点要治的地方"])
  await clickButton(doctor.page, "加项")
  await run(doctor.page, `
    const input = document.querySelector(".patient-quick-input")
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set
    set.call(input, "左膝 左股四头肌超声8分钟")
    input.dispatchEvent(new Event("input", { bubbles: true }))
  `)
  await waitText(doctor.page, ["超声", "时长 8 分钟", "加 1 项"])
  await clickButton(doctor.page, "加 1 项")
  await waitText(doctor.page, ["左股四头肌", "超声 1 号机"])
  await clickButton(doctor.page, "收起")

  // 替换式弹层不能因逐层返回修复而重新打开已经被替换的「更多」。
  await clickButton(doctor.page, "更多")
  await waitText(doctor.page, ["执行安排", "改姓名"])
  await clickButton(doctor.page, "改姓名")
  await doctor.page.waitForFunction(`document.querySelector(".patient-sheet h2")?.textContent === "改姓名"`)
  await sleep(200)
  await run(doctor.page, "history.back()")
  await doctor.page.waitForFunction(`document.querySelector(".patient-day") && !document.querySelector(".patient-sheet")`)
  await sleep(200)
  console.log("11a 更多到改姓名是替换关系，返回不会重开更多：通过")

  const equipmentRowOpened = await run(doctor.page, `
    const main = document.querySelector(".patient-row-main")
    if (!main) return false
    const rect = main.getBoundingClientRect()
    const point = { clientX: rect.left + 20, clientY: rect.top + 20, pointerId: 71, button: 0 }
    main.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, ...point }))
    window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, ...point }))
    return true
  `)
  if (!equipmentRowOpened) throw new Error("找不到设备项目卡对应的治疗行")
  await waitText(doctor.page, ["设备信息", "更换设备或动作"])
  await fill(doctor.page, "强度", "1.5")
  const equipmentDraftReady = await run(doctor.page, `
    const field = [...document.querySelectorAll(".patient-equipment-field")].find((node) => node.textContent.includes("强度"))
    return field?.querySelector("input")?.value === "1.5"
  `)
  if (!equipmentDraftReady) throw new Error("设备参数草稿没有写入")
  const replaceButton = doctor.page.getByRole("button", { name: "更换设备或动作", exact: true })
  if (await replaceButton.isDisabled()) throw new Error("设备未开始也未完成，但更换按钮仍被禁用")
  // 真实点击会先 pointerdown，清掉 PlanList 打开项目卡后用于吞掉配套 click 的 armed 标记。
  await replaceButton.click()
  await doctor.page.waitForFunction(`[...document.querySelectorAll(".patient-sheet h2")].some((node) => node.textContent === "更换设备或动作")`)
  await sleep(200)

  await run(doctor.page, "history.back()")
  await doctor.page.waitForFunction(`(() => {
    const sheets = [...document.querySelectorAll(".patient-sheet")]
    const strength = [...document.querySelectorAll(".patient-equipment-field")]
      .find((node) => node.textContent.includes("强度"))
      ?.querySelector("input")
    return sheets.length === 1
      && sheets[0].querySelector("h2")?.textContent.includes("股四头肌")
      && strength?.value === "1.5"
  })()`, undefined, { timeout: 8000 })
  await sleep(200)
  await run(doctor.page, "history.back()")
  await doctor.page.waitForFunction(`document.querySelector(".patient-day") && !document.querySelector(".patient-sheet")`)
  await sleep(200)
  await run(doctor.page, "history.back()")
  await doctor.page.waitForFunction(`!document.querySelector(".patient-day")`)
  await waitText(doctor.page, ["今日单"])
  console.log("11b 返回依次关闭设备选择器、项目卡、病人页，参数草稿保留：通过")

  console.log("UI_E2E_OK")
  fs.rmSync(dataDir, { recursive: true, force: true })
  fs.rmSync(soloDir, { recursive: true, force: true })
} finally {
  await browser.close().catch(() => {})
  server.kill()
  soloServer?.kill()
}
