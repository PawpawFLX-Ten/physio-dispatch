/* global document */
import assert from "node:assert/strict"
import { button, drawn, ready, runBrowser, shot } from "./body-browser.mjs"
import { MOVEMENTS } from "../client/src/screens/body/movements.js"

await runBrowser("motion", async ({ phone, load, dir }) => {
  const page = await phone({ reducedMotion: "reduce" })
  await ready(page)
  await button(page, "牵伸演示").click()
  await button(page, "播放").waitFor()
  const canvas = page.locator(".body-stage-view canvas")
  const slider = page.getByRole("slider")
  const pose = async (key) => {
    await slider.press(key)
    await slider.blur()
    await drawn(page)
    return canvas.screenshot()
  }
  for (const row of MOVEMENTS) {
    await page.getByLabel("牵伸部位").selectOption(row.targetId)
    const initial = await pose("Home")
    const extended = await pose("End")
    assert(!initial.equals(extended), `${row.title} 转动关节后画布无变化`)
    await shot(page, dir, row.targetId)
    assert(initial.equals(await pose("Home")), `${row.title} 复位后网格不一致`)
  }
  assert.equal((await load()).version, null)
  console.log("1 减少动态效果、五组真实画布变化、拖动与无损复位：通过")
  await page.getByLabel("牵伸部位").selectOption("quad")
  await button(page, "右侧").click()
  await button(page, "播放").click()
  await page.waitForFunction(() => Number(document.querySelector('main input[type="range"]').value) > 40)
  await button(page, "暂停").click()
  const paused = await slider.inputValue()
  await drawn(page)
  assert.equal(await slider.inputValue(), paused)
  await page.setViewportSize({ width: 320, height: 568 })
  await page.emulateMedia({ colorScheme: "dark" })
  await pose("End")
  await shot(page, dir, "right-dark")
  await button(page, "加入任务").click()
  await button(page, "编辑右股四头肌").waitFor()
  await page.locator(".saving").waitFor({ state: "detached" })
  assert.equal((await load()).items[0].technique, "stretch")
  await button(page, "牵伸演示").click()
  await button(page, "查看任务").click()
  await button(page, "编辑右股四头肌").click()
  await page.getByLabel("时长", { exact: true }).fill("30")
  await button(page, "保存并查看牵伸演示").click()
  await button(page, "查看任务").click()
  await page.locator(".saving").waitFor({ state: "detached" })
  assert.deepEqual((await load()).items.map((item) => [item.side, item.seconds]), [["right", 30]])
  console.log("2 播放、暂停、换侧、加入任务和带时长返回演示：通过")
})
