/* global localStorage, document, window */
// 工作流专项：独立临时构建和模拟数据，双手机、窄屏、预览与执行闭环。
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import net from "node:net"
import { fileURLToPath } from "node:url"
import { chromium } from "playwright-core"
import { ClinicStore, todayKey } from "../server/store.js"
import { parseQuickOrder } from "../shared/quick-order.js"

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "clinic-workflow-e2e-"))
const dataDir = path.join(dir, "data")
const dist = path.join(dir, "dist")
let browser
let server
let stopped

try {
  const build = spawnSync(process.execPath, [path.join(root, "node_modules/vite/bin/vite.js"), "build", "--config", "client/vite.config.js", "--outDir", dist], { cwd: root, stdio: "inherit" })
  if (build.status !== 0) throw new Error("专项构建失败")
  const store = new ClinicStore(path.join(dataDir, "clinic.json"))
  store.load()
  store.setup({ deviceId: "doc", staffName: "主治" })
  const aide = store.claim({ deviceId: "aide", staffName: "小李" }).me
  const previous = store.createPatient({ deviceId: "doc", name: "复用测试患者", conditionName: "左膝" }).entry
  store.quickAdd({ deviceId: "doc", entryId: previous.id, ...parseQuickOrder("左膝，股四头肌松解8分钟，然后腘绳肌松解8分钟，然后比目鱼肌牵伸5分钟") })
  const firstId = store.entryById(previous.id).items[0].id
  store.patchItem({ deviceId: "doc", entryId: previous.id, itemId: firstId, patch: {
    position: "主治指定体位", instructions: "核对患者及左侧，再按主治示范操作。", caution: "不确定时先联系主治",
    rationale: "学习核对侧别和步骤", demoUrl: "https://example.org/teaching",
  } })
  store.configureWorkflow({ deviceId: "doc", entryId: previous.id, sequential: true })
  store.leave({ deviceId: "doc", entryId: previous.id, updateCondition: true })
  store.saveTemplateFromEntry({ deviceId: "doc", entryId: previous.id, name: "复用方案", shortName: "A方案" })
  store.state.days["2020-01-01"] = { entries: [structuredClone(store.entryById(previous.id))] }
  store.state.days[todayKey()].entries = []
  const waiting = store.createPatient({ deviceId: "doc", name: "顺序测试患者", conditionName: "左膝" }).entry
  store.quickAdd({ deviceId: "doc", entryId: waiting.id, ...parseQuickOrder("左膝，股四头肌按摩8分钟，然后腘绳肌松解5分钟") })
  const waitingItems = store.entryById(waiting.id).items
  store.patchItem({ deviceId: "doc", entryId: waiting.id, itemId: waitingItems[1].id, patch: { assigneeId: aide.id, caution: "后续项也要先核对禁忌" } })
  store.setPatientNote({ deviceId: "doc", patientId: waiting.patientId, note: "后续摘要保留患者提醒" })
  store.setTodayMark({ deviceId: "doc", entryId: waiting.id, targetId: waitingItems[1].targetId, side: waitingItems[1].side, pain: 6, limits: ["僵"], note: "治疗后复查" })
  store.configureWorkflow({ deviceId: "doc", entryId: waiting.id, sequential: true, bedLabel: "3号床" })
  const templated = store.createPatient({ deviceId: "doc", name: "模板测试患者", conditionName: "右膝" }).entry
  store.dropEntry({ deviceId: "doc", entryId: templated.id })
  store.save()

  const reservation = net.createServer()
  reservation.listen(0, "127.0.0.1")
  await once(reservation, "listening")
  const port = reservation.address().port
  await new Promise((resolve) => reservation.close(resolve))
  const base = `http://127.0.0.1:${port}`
  server = spawn(process.execPath, ["server/index.js"], {
    cwd: root,
    env: { ...process.env, DATA_DIR: dataDir, DIST_DIR: dist, HOST: "127.0.0.1", PORT: String(port), TLS_KEY: "", TLS_CERT: "", BACKUP_MIRROR_DIR: "" },
    stdio: ["ignore", "pipe", "inherit"],
  })
  stopped = once(server, "exit")
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("临时服务启动超时")), 15000)
    server.stdout.on("data", () => { clearTimeout(timer); resolve() })
    server.once("error", (error) => { clearTimeout(timer); reject(error) })
    server.once("exit", () => { clearTimeout(timer); reject(new Error("临时服务提前退出")) })
  })
  browser = await chromium.launch({ headless: true, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : {}) })
  const errors = []
  async function phone(deviceId) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "light" })
    await context.addInitScript((id) => localStorage.setItem("physio-device-id", id), deviceId)
    const page = await context.newPage()
    page.on("pageerror", (error) => errors.push(error.message))
    await page.goto(base)
    await page.getByRole("heading", { name: "今日单", exact: true }).waitFor()
    return page
  }
  async function request(route, body = {}, method = "POST") {
    const response = await fetch(`${base}${route}`, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify({ deviceId: "doc", ...body }) })
    const data = await response.json()
    if (!response.ok) throw new Error(JSON.stringify(data))
    return data
  }
  const clinic = () => JSON.parse(fs.readFileSync(path.join(dataDir, "clinic.json")))
  const todays = () => clinic().days[todayKey()].entries
  async function command(page, name, text) {
    await page.getByRole("button", { name: "安排", exact: true }).click()
    // 面板保留草稿：上次选过的患者、口令和预览重开时都还在。
    const row = page.locator(".today-command-patient:not(.is-new)").filter({ hasText: name })
    if (await row.count()) await row.click()
    else await page.getByRole("button", { name: "换病人", exact: true }).waitFor()
    const edit = page.getByRole("button", { name: /调整方案/, expanded: false })
    if (await edit.isVisible()) await edit.click()
    await page.getByRole("textbox", { name: "输入吩咐" }).fill(text)
    const previewBtn = page.getByRole("button", { name: "预览安排", exact: true })
    if (await previewBtn.count()) {
      await previewBtn.click()
      await page.getByRole("button", { name: "确认派发", exact: true }).waitFor()
    }
  }
  const doc = await phone("doc")
  await doc.getByRole("tab", { name: "全部患者", selected: true }).waitFor()
  await doc.getByRole("button", { name: "安排", exact: true }).click()
  await doc.locator(".today-command-patient").filter({ hasText: "复用测试患者" }).click()
  await doc.getByLabel("派给", { exact: true }).selectOption(aide.id)
  await doc.screenshot({ path: path.join(dir, "arrange-quick.png") })
  await doc.getByRole("button", { name: /调整方案/ }).click()
  if (!(await doc.getByRole("checkbox", { name: "按顺序执行" }).isChecked())) throw new Error("复诊未显示上次的顺序设置")
  await doc.getByRole("button", { name: "接上次未完成", exact: true }).click()
  const undoQuick = doc.locator(".today-last-action")
  await undoQuick.waitFor()
  const carried = todays().find((entry) => entry.patientId === previous.patientId)
  if (!carried.sequential || carried.items.length !== 3 || carried.items.some((item) => item.assigneeId !== aide.id)) throw new Error("一键接续丢失派工或顺序")
  await undoQuick.getByRole("button", { name: "撤销" }).click()
  await undoQuick.waitFor({ state: "detached" })
  console.log("0 复诊点选执行人、一键接未完并撤销：通过")
  const text = "照上次，第二项改成五分钟，最后一项今天不做，交给小李"
  await command(doc, "复用测试患者", text)
  if (todays().some((entry) => entry.patientId === previous.patientId)) throw new Error("预览写入了今日单")
  await doc.getByRole("button", { name: "收起", exact: true }).click()
  if (todays().some((entry) => entry.patientId === previous.patientId)) throw new Error("取消草稿写入了今日单")
  await command(doc, "复用测试患者", text)
  await doc.getByRole("button", { name: "确认派发", exact: true }).click()
  await doc.locator(".today-command-sheet").waitFor({ state: "detached" })
  await doc.locator(".today-last-action").waitFor()
  if (await doc.locator(".today-command-notice").count()) throw new Error("安排成功同时显示了重复提示")
  const dispatched = todays().find((entry) => entry.patientId === previous.patientId)
  if (dispatched.items.length !== 2 || dispatched.items[1].dose.minutes !== 5) throw new Error("复用与改动落库不对")
  console.log("1 草稿只读、取消无副作用、照旧加改动一次派发、成功提示不重复：通过")

  const aidePage = await phone("aide")
  await aidePage.getByRole("tab", { name: /我的任务/, selected: true }).waitFor()
  if (await aidePage.getByRole("button", { name: "安排", exact: true }).count()) throw new Error("待办页仍有底部派工栏")
  const first = aidePage.locator(`.execution-card[data-item="${dispatched.items[0].id}"]`)
  await first.getByText("主治指定体位", { exact: false }).waitFor()
  await first.getByText("特别交代：不确定时先联系主治").waitFor()
  await aidePage.screenshot({ path: path.join(dir, "task-with-teaching.png") })
  await first.getByRole("button", { name: "为什么" }).click()
  const lesson = aidePage.getByRole("dialog")
  await lesson.getByText("学习核对侧别和步骤").waitFor()
  await aidePage.keyboard.press("Escape")
  await first.getByRole("button", { name: "怎么做" }).click()
  await lesson.getByText("核对患者及左侧，再按主治示范操作。").waitFor()
  if (await lesson.getByRole("link").getAttribute("href") !== "https://example.org/teaching") throw new Error("示范链接错误")
  await lesson.getByRole("button", { name: "关闭" }).click()
  const loadedModel = await aidePage.evaluate(() => window.performance.getEntriesByType("resource").some((row) => /\/body\/|\/assets\/BodyStage-/.test(row.name)))
  if (loadedModel) throw new Error("文字带教不应预加载人体")
  await first.getByRole("button", { name: "看位置" }).click()
  await lesson.getByText("左股四头肌", { exact: true }).waitFor()
  await lesson.getByRole("button", { name: "靠近", exact: true }).click()
  await lesson.locator("canvas").click()
  await aidePage.screenshot({ path: path.join(dir, "task-location.png") })
  await aidePage.keyboard.press("Escape")
  await lesson.waitFor({ state: "detached" })
  if (todays().find((entry) => entry.id === dispatched.id).version !== dispatched.version) throw new Error("查看位置修改了患者单")
  console.log("1b 实习生默认待办、常驻交代、文字带教、按需打开只读人体：通过")
  // 等待中的后续任务压成摘要行：先确认它显示等待原因，展开后验证按钮确实禁用。
  const blockedLater = aidePage.locator(`.today-my-later[data-item="${waitingItems[1].id}"]`)
  await blockedLater.getByText("等前一步", { exact: false }).waitFor()
  await blockedLater.getByText("特别交代：后续项也要先核对禁忌", { exact: true }).waitFor()
  await blockedLater.getByText("今天：疼 6 · 僵 · 治疗后复查", { exact: true }).waitFor()
  await blockedLater.getByText("患者提醒：后续摘要保留患者提醒", { exact: true }).waitFor()
  await blockedLater.click()
  const blocked = aidePage.locator(`.execution-card[data-item="${waitingItems[1].id}"]`)
  if (!(await blocked.getByRole("button", { name: "完成并下一步", exact: true }).isDisabled())) throw new Error("跨人前序未完成却可执行")
  const completion = aidePage.waitForResponse((res) => res.request().method() === "PATCH" && res.url().endsWith(`/items/${dispatched.items[0].id}`))
  await first.getByRole("button", { name: "完成并下一步", exact: true }).click()
  const update = await (await completion).json()
  if (!update.todayOnly || update.patients || update.entry) throw new Error("正常完成任务仍传输全量档案")
  await first.waitFor({ state: "detached" })
  await aidePage.getByRole("tab", { name: "全部患者", exact: true }).click()
  await aidePage.getByRole("button", { name: "安排", exact: true }).click()
  await aidePage.locator(".today-command-patient").filter({ hasText: "模板测试患者" }).waitFor()
  await aidePage.getByRole("button", { name: "收起", exact: true }).click()
  await aidePage.getByRole("tab", { name: /我的任务/ }).click()
  await request(`/api/entries/${waiting.id}/items/${waitingItems[0].id}`, { patch: { done: true } }, "PATCH")
  await aidePage.waitForFunction((id) => {
    const card = document.querySelector(`.execution-card[data-item="${id}"]`)
    return card && [...card.querySelectorAll("button")].some((button) => button.textContent === "完成并下一步" && !button.disabled)
  }, waitingItems[1].id)
  console.log("2 新人卡完整说明、后续安全摘要、跨人等待、完成后自动推进：通过")

  await blocked.getByRole("button", { name: "遇到问题", exact: true }).click()
  const feedbackDraft = "请主治再确认体位"
  await blocked.getByRole("textbox").fill(feedbackDraft)
  await aidePage.getByRole("tab", { name: "全部患者", exact: true }).click()
  await aidePage.getByRole("tab", { name: /我的任务/ }).click()
  await blocked.getByRole("button", { name: "遇到问题", exact: true }).click()
  if (await blocked.getByRole("textbox").inputValue() !== feedbackDraft) throw new Error("切换视图丢失了反馈草稿")
  await blocked.getByRole("button", { name: "反馈并暂停此项", exact: true }).click()
  await blocked.getByText("需主治处理：请主治再确认体位", { exact: false }).waitFor()
  await doc.locator(".today-row").filter({ hasText: "顺序测试患者" }).click()
  await doc.locator(`[data-item="${waitingItems[1].id}"] .patient-row-copy`).click()
  await doc.getByRole("button", { name: "已处理，恢复执行", exact: true }).click()
  await doc.getByRole("button", { name: "已处理，恢复执行", exact: true }).waitFor({ state: "detached" })
  console.log("3 反馈草稿跨视图保留、问题反馈暂停、主治处理恢复：通过")
  const teachingPurpose = "先说出本次需要复核的内容"
  const teaching = doc.locator(".patient-teaching")
  if (!(await teaching.evaluate((node) => node.open))) await teaching.locator("summary").click()
  await teaching.getByLabel("为什么做").fill(teachingPurpose)
  await teaching.getByRole("button", { name: "保存操作说明" }).click()
  await teaching.getByRole("button", { name: "说明已保存" }).waitFor()
  await doc.getByRole("button", { name: "收起", exact: true }).click()
  await doc.getByRole("button", { name: "更多", exact: true }).click()
  await doc.getByRole("button", { name: "评估笔记" }).click()
  const findings = "演示检查记录，不是任务"
  await doc.getByLabel("检查发现").fill(findings)
  await doc.getByLabel("待确认").fill("演示待确认内容")
  await doc.keyboard.press("Escape")
  await doc.getByRole("button", { name: "更多", exact: true }).click()
  await doc.getByRole("button", { name: "评估笔记" }).click()
  await request(`/api/entries/${waiting.id}/assessment`, {
    deviceId: "aide", expectedVersion: todays().find((row) => row.id === waiting.id).version,
    assessment: { findings: "另一台的最新记录", pending: "" },
  })
  await doc.locator(".patient-assessment-review").getByText(/另一台的最新记录/).waitFor()
  if (await doc.getByLabel("检查发现").inputValue() !== findings) throw new Error("误关或并发同步时丢失评估草稿")
  if (!(await doc.getByRole("button", { name: "保存评估笔记" }).isDisabled())) throw new Error("未复核就能覆盖别人的笔记")
  await doc.getByRole("button", { name: "已核对，继续编辑草稿" }).click()
  await doc.getByRole("button", { name: "保存评估笔记" }).click()
  await doc.getByText("评估笔记已保存", { exact: true }).waitFor()
  await doc.getByRole("button", { name: "更多", exact: true }).click()
  await doc.getByRole("button", { name: "来过几次", exact: true }).click()
  await doc.locator(".patient-history-assessment summary").click()
  await doc.locator(".patient-history-assessment").getByText(findings, { exact: false }).waitFor()
  const assistantSession = await (await fetch(`${base}/api/session?deviceId=aide`)).json()
  if (JSON.stringify(assistantSession).includes(findings)) throw new Error("本次评估内容泄漏到待办")
  if (!assistantSession.myTasks.some((task) => task.rationale === teachingPurpose)) throw new Error("带教原因没有送达实习生")
  console.log("3b 带教内容随任务下发，评估笔记仅进入本次记录和历史：通过")
  await doc.keyboard.press("Escape")
  await doc.getByRole("button", { name: "返回", exact: true }).click()
  if (await doc.getByRole("button", { name: "留在今天", exact: true }).isVisible()) await doc.getByRole("button", { name: "留在今天", exact: true }).click()
  await doc.getByRole("heading", { name: "今日单", exact: true }).waitFor()

  await doc.getByRole("button", { name: "安排", exact: true }).click()
  await doc.locator(".today-command-patient:not(.is-new)").filter({ hasText: "模板测试患者" }).click()
  await doc.getByRole("button", { name: "A方案", exact: true }).click()
  await doc.getByLabel("派给", { exact: true }).selectOption(aide.id)
  await doc.getByLabel("整套侧别").selectOption("right")
  await doc.getByRole("button", { name: "预览安排", exact: true }).click()
  await doc.locator(".command-draft-items").getByText("右股四头肌", { exact: true }).waitFor()
  await doc.locator(".command-draft-items").getByText(/请核对侧别.*左侧/).waitFor()
  await doc.screenshot({ path: path.join(dir, "template-preview.png"), fullPage: true })
  await doc.getByRole("button", { name: "确认派发", exact: true }).click()
  await doc.locator(".today-command-sheet").waitFor({ state: "detached" })
  const templateEntry = todays().find((entry) => entry.patientId === templated.patientId)
  if (templateEntry.items.some((item) => item.side !== "right")) throw new Error("整套换侧失败")
  if (templateEntry.items.some((item) => item.assigneeId !== aide.id)) throw new Error("点选执行人派工失败")
  const sideTask = aidePage.locator(`[data-item="${templateEntry.items[0].id}"]`)
  if (await sideTask.evaluate((node) => node.classList.contains("today-my-later"))) await sideTask.click()
  await sideTask.getByText(/请核对侧别.*左侧/).waitFor()
  if (clinic().patients.find((patient) => patient.id === templated.patientId).conditions.length !== 1) throw new Error("套方案新增了病症")
  console.log("4 方案简称、整套换侧、操作说明继承且不增加诊断：通过")

  // 本机 SSE 事件会被过滤：在病人页撤销必须主动同步独立的 entry 状态。
  await doc.locator(".today-last-action").getByRole("button", { name: "打开", exact: true }).click()
  await doc.locator(".patient-items").waitFor()
  await doc.locator(".today-last-action").getByRole("button", { name: "撤销", exact: true }).click()
  await doc.getByRole("heading", { name: "今日单", exact: true }).waitFor()
  if (todays().some((entry) => entry.patientId === templated.patientId)) throw new Error("病人页撤销新建单后仍在今天")
  await command(doc, "模板测试患者", "套用A方案")
  await doc.getByRole("button", { name: "确认派发", exact: true }).click()
  await doc.locator(".today-command-sheet").waitFor({ state: "detached" })
  await command(doc, "模板测试患者", "第二项改成7分钟")
  await doc.getByRole("button", { name: "确认派发", exact: true }).click()
  await doc.locator(".today-command-sheet").waitFor({ state: "detached" })
  await doc.locator(".today-last-action").getByRole("button", { name: "打开", exact: true }).click()
  await doc.locator(".patient-meta").filter({ hasText: "7 分钟" }).waitFor()
  await doc.locator(".today-last-action").getByRole("button", { name: "撤销", exact: true }).click()
  await doc.waitForFunction(() => ![...document.querySelectorAll(".patient-meta")].some((node) => node.textContent.includes("7 分钟")))
  const restoredEntry = todays().find((entry) => entry.patientId === templated.patientId)
  if (restoredEntry.items[1].dose.minutes !== 8) throw new Error("撤销后没有恢复原剂量")
  console.log("4b 病人页撤销新单会返回，撤销修改会立即显示恢复后的内容：通过")

  // 第一次 DELETE 送达前另一台改变项目；自动重试后撤销必须恢复新剂量和新暂停状态。
  const deletedId = restoredEntry.items[0].id
  let deletes = 0
  const deleteRoute = `**/api/entries/${restoredEntry.id}/items/${deletedId}?*`
  await doc.route(deleteRoute, async (route) => {
    if (route.request().method() === "DELETE" && deletes++ === 0) {
      await request(`/api/entries/${restoredEntry.id}/items/${deletedId}`, {
        deviceId: "aide", patch: { dose: { minutes: 12 }, problem: "请确认最新体位" },
      }, "PATCH")
    }
    await route.continue()
  })
  const tuck = doc.getByRole("button", { name: /收起人体，展开清单/ })
  if (await tuck.isVisible()) await tuck.click()
  const row = doc.locator(`[data-item="${deletedId}"] .patient-row-copy`)
  await row.scrollIntoViewIfNeeded()
  const box = await row.boundingBox()
  const touch = await doc.context().newCDPSession(doc)
  const x = box.x + box.width - 20
  const y = box.y + Math.min(box.height / 2, 24)
  await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] })
  for (const dx of [30, 70, 110, 150]) {
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x - dx, y }] })
  }
  await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] })
  await touch.detach()
  await doc.locator(".patient-undo-btn").click()
  await doc.locator(".patient-meta").filter({ hasText: "12 分钟" }).waitFor()
  if (deletes !== 2) throw new Error(`没有经历旧版本冲突和自动重试：${deletes}`)
  const restoredItem = todays().find((entry) => entry.patientId === templated.patientId).items[0]
  if (restoredItem.dose.minutes !== 12 || restoredItem.problem !== "请确认最新体位") throw new Error("撤销复活了冲突前的旧项目")
  await doc.unroute(deleteRoute)
  await doc.getByRole("button", { name: "返回", exact: true }).click()
  await doc.getByRole("heading", { name: "今日单", exact: true }).waitFor()
  console.log("4c 触屏左滑、并发删除重试、撤销保留最新剂量与暂停反馈：通过")

  await command(doc, "复用测试患者", "腘绳肌超声脉冲模式8分钟")
  if (!(await doc.getByRole("button", { name: "确认派发", exact: true }).isDisabled())) throw new Error("未知参数竟可派发")
  await doc.getByRole("button", { name: "收起", exact: true }).click()
  await aidePage.screenshot({ path: path.join(dir, "execution-light.png"), fullPage: true })
  await aidePage.emulateMedia({ colorScheme: "dark" })
  await aidePage.screenshot({ path: path.join(dir, "execution-dark.png"), fullPage: true })
  const overflow = await aidePage.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  if (overflow) throw new Error("390px 手机横向溢出")
  const buttonHeight = await aidePage.locator(".execution-actions button").first().evaluate((button) => button.getBoundingClientRect().height)
  if (buttonHeight < 44 || buttonHeight > 80) throw new Error(`执行按钮高度不适合手机：${buttonHeight}`)
  if (errors.length) throw new Error(errors.join("\n"))
  console.log("5 歧义阻断、390px 浅深色、无页面异常：通过")

  // 同名患者：安排里输入已有名字仍能新建，下一位用编号区分；不填或填重的当场拦住。
  const arrangeSearch = doc.getByRole("searchbox", { name: "搜病人或输入新病人姓名" })
  const newButton = doc.locator(".today-command-patient.is-new")
  const blankStart = doc.getByRole("button", { name: "空白开始，进去点选", exact: true })
  async function backToToday(page) {
    await page.getByRole("button", { name: "返回", exact: true }).click()
    if (await page.getByRole("button", { name: "留在今天", exact: true }).isVisible()) await page.getByRole("button", { name: "留在今天", exact: true }).click()
    await page.getByRole("heading", { name: "今日单", exact: true }).waitFor()
  }
  async function searchPatients(name) {
    await doc.getByRole("button", { name: "安排", exact: true }).click()
    await doc.locator(".today-command-sheet").waitFor()
    // 面板常驻：上一步可能停在选中的病人上，先换人回到搜索。
    const change = doc.getByRole("button", { name: "换病人", exact: true })
    if (await change.isVisible()) await change.click()
    await arrangeSearch.fill(name)
  }
  const zhouOf = (code) => clinic().patients.find((patient) => patient.name === "周杰" && patient.code === code)
  await searchPatients("周杰")
  if ((await newButton.textContent()).includes("已有")) throw new Error("没有同名患者却提示同名")
  await newButton.click()
  if (await doc.getByLabel("就诊编号").getAttribute("aria-required")) throw new Error("不重名时编号不该是必填")
  await doc.getByLabel("就诊编号").fill("0001")
  await blankStart.click()
  await doc.getByRole("heading", { name: "周杰（0001）", exact: true }).waitFor()
  await backToToday(doc)
  await searchPatients("周杰")
  if (!(await newButton.textContent()).includes("已有 1 位同名患者")) throw new Error("同名时没有新建入口或提示")
  await doc.locator(".today-command-patient:not(.is-new)").filter({ hasText: "周杰（0001）" }).waitFor()
  await doc.screenshot({ path: path.join(dir, "same-name-search.png"), fullPage: true })
  await newButton.click()
  const codeField = doc.getByLabel("就诊编号")
  if ((await codeField.getAttribute("aria-required")) !== "true") throw new Error("同名时编号必须是必填")
  await blankStart.click()
  await doc.getByRole("alert").filter({ hasText: "请填写编号区分" }).waitFor()
  await codeField.fill("0001")
  await blankStart.click()
  await doc.getByRole("alert").filter({ hasText: "已有编号 0001 的周杰" }).waitFor()
  if (clinic().patients.filter((patient) => patient.name === "周杰").length !== 1) throw new Error("被拒绝的建档落了库")
  // 320px 窄屏：同名提示、必填说明和报错同时出现，面板不能横向溢出。
  await doc.screenshot({ path: path.join(dir, "same-name-required.png"), fullPage: true })
  await doc.setViewportSize({ width: 320, height: 568 })
  const arrangeOverflow = await doc.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)
  const sheetOverflow = await doc.locator(".today-command-sheet").evaluate((node) => node.scrollWidth > node.clientWidth + 1)
  await doc.screenshot({ path: path.join(dir, "same-name-required-320.png"), fullPage: true })
  await doc.setViewportSize({ width: 390, height: 844 })
  if (arrangeOverflow || sheetOverflow) throw new Error(`320px 安排面板横向溢出：页面 ${arrangeOverflow}，面板 ${sheetOverflow}`)
  await codeField.fill("0002")
  await blankStart.click()
  await doc.getByRole("heading", { name: "周杰（0002）", exact: true }).waitFor()
  if (!zhouOf("0001") || !zhouOf("0002") || zhouOf("0001").id === zhouOf("0002").id) throw new Error("同名患者没有按编号分开建档")
  console.log("6a 同名可新建、不填或填重编号当场拦住、两位各自成档：通过")

  // 按编号搜得到人，且不会串到同名的另一位；今日单两行都带编号。
  await backToToday(doc)
  await searchPatients("0002")
  await doc.locator(".today-command-patient:not(.is-new)").filter({ hasText: "周杰（0002）" }).waitFor()
  if (await doc.locator(".today-command-patient:not(.is-new)").filter({ hasText: "周杰（0001）" }).count()) throw new Error("按编号搜索串到了同名的另一位")
  await doc.getByRole("button", { name: "收起", exact: true }).click()
  await doc.locator(".today-row").filter({ hasText: "周杰（0001）" }).waitFor()
  await doc.locator(".today-row").filter({ hasText: "周杰（0002）" }).waitFor()
  console.log("6b 按编号搜索只命中本人、今日单两行都带编号：通过")

  // 两位各派一项给小李：任务卡上名字相同、编号不同；完成一位不影响另一位。
  const zhouItems = []
  for (const code of ["0001", "0002"]) {
    const route = `/api/entries/${todays().find((row) => row.patientId === zhouOf(code).id).id}`
    await request(`${route}/chief`, { targetId: "knee", side: "left" })
    zhouItems.push((await request(`${route}/items`, { targetId: "quad", side: "left", assigneeId: aide.id })).entry.items[0].id)
  }
  await aidePage.getByRole("tab", { name: /我的任务/ }).click()
  const firstCard = aidePage.locator(`[data-item="${zhouItems[0]}"]`)
  const secondCard = aidePage.locator(`[data-item="${zhouItems[1]}"]`)
  await firstCard.filter({ hasText: "周杰（0001）" }).waitFor()
  await secondCard.filter({ hasText: "周杰（0002）" }).waitFor()
  await aidePage.screenshot({ path: path.join(dir, "same-name-tasks.png"), fullPage: true })
  // 后续任务默认压成摘要行：点开再看完整执行卡。
  if (await aidePage.locator(`.today-my-later[data-item="${zhouItems[0]}"]`).count()) await firstCard.click()
  await aidePage.locator(`.execution-card[data-item="${zhouItems[0]}"]`).getByRole("heading", { name: "周杰（0001）", exact: true }).waitFor()
  await aidePage.locator(`.execution-card[data-item="${zhouItems[0]}"]`).getByRole("button", { name: "完成并下一步", exact: true }).click()
  await aidePage.locator(`[data-item="${zhouItems[0]}"]`).waitFor({ state: "detached" })
  await secondCard.filter({ hasText: "周杰（0002）" }).waitFor()
  const afterDone = todays().flatMap((row) => row.items)
  if (!afterDone.find((item) => item.id === zhouItems[0]).done) throw new Error("完成没有落库")
  if (afterDone.find((item) => item.id === zhouItems[1]).done) throw new Error("完成一位同名患者影响了另一位")
  console.log("6c 任务卡按编号区分、完成一位不影响另一位：通过")

  // 改名表单能补编号：改成已有名字时先拦住，填上编号就放行。
  await doc.locator(".today-row").filter({ hasText: "模板测试患者" }).click()
  await doc.getByRole("heading", { name: "模板测试患者", exact: true }).waitFor()
  // 这位有暂停项：点行会按「待处理直达」先打开项目卡，先把卡收起。
  const closeCard = doc.getByRole("button", { name: "收起", exact: true })
  if (await closeCard.isVisible()) await closeCard.click()
  await doc.getByRole("button", { name: "更多", exact: true }).click()
  await doc.getByRole("button", { name: "改姓名", exact: true }).click()
  const renameName = doc.getByLabel("姓名", { exact: true })
  const renameCode = doc.getByLabel("就诊编号")
  if ((await renameCode.inputValue()) !== "") throw new Error("没编号的档案改姓名时编号应预填为空")
  await renameName.fill("周杰")
  await doc.getByText("已有叫周杰的病人；如果是另一位同名患者，请填写编号区分", { exact: true }).waitFor()
  if (!(await doc.getByRole("button", { name: "存下", exact: true }).isDisabled())) throw new Error("同名撞车时还能存")
  await renameCode.fill("0003")
  await doc.getByRole("button", { name: "存下", exact: true }).click()
  await doc.getByRole("heading", { name: "周杰（0003）", exact: true }).waitFor()
  if (zhouOf("0003")?.id !== templated.patientId) throw new Error("改名没有落到原来那份档案上")
  await doc.getByRole("button", { name: "更多", exact: true }).click()
  await doc.getByRole("button", { name: "改姓名", exact: true }).click()
  if ((await doc.getByLabel("就诊编号").inputValue()) !== "0003") throw new Error("重开改姓名没有带出已存的编号")
  await doc.screenshot({ path: path.join(dir, "same-name-rename.png"), fullPage: true })
  console.log("6d 改名表单带出编号、同名撞车拦住、补编号后放行：通过")
  if (errors.length) throw new Error(errors.join("\n"))
  console.log(`WORKFLOW_E2E_OK（临时截图：${dir}）`)
} finally {
  await browser?.close()
  if (server) {
    server.kill()
    await stopped
  }
  // 截图留在临时目录便于检查；患者数据和构建产物无需保留。
  fs.rmSync(dataDir, { recursive: true, force: true })
  fs.rmSync(dist, { recursive: true, force: true })
}
