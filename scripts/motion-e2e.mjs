/* global document, Image, OffscreenCanvas */
import assert from "node:assert/strict"
import { button, drawn, ready, runBrowser, shot, tapMuscle } from "./body-browser.mjs"
import { ACTIONS, MUSCLES } from "../client/src/screens/body/movements.js"

// 取抬腿后偏离直立大腿的真实橙色像素。用原姿势的射线会点空或选中另一块组织。
async function tapRaisedLeg(page, canvas) {
  const img = (await canvas.screenshot()).toString("base64")
  const [x, y] = await page.evaluate(async (src) => {
    const image = new Image()
    image.src = `data:image/png;base64,${src}`
    await image.decode()
    const { width, height } = image
    const ctx = new OffscreenCanvas(width, height).getContext("2d")
    ctx.drawImage(image, 0, 0)
    const pixels = ctx.getImageData(0, 0, width, height).data
    const candidates = []
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width * .54; x++) {
        const i = (y * width + x) * 4
        if (pixels[i] > 140 && pixels[i] > pixels[i + 1] * 1.6 && pixels[i + 2] < 100) candidates.push([x, y])
      }
    }
    if (candidates.length < 60) throw new Error("屈髋后未见高亮的腘绳肌")
    const [px, py] = candidates[Math.floor(candidates.length / 2)]
    const rect = document.querySelector("canvas").getBoundingClientRect()
    return [rect.left + px / width * rect.width, rect.top + py / height * rect.height]
  }, img)
  await page.touchscreen.tap(x, y)
}

await runBrowser("motion", async ({ phone, load, dir }) => {
  const page = await phone({ reducedMotion: "reduce" })
  await ready(page)
  const click = (name) => button(page, name).click()
  const muscle = page.getByLabel("演示肌肉")
  const camera = () => page.locator(".body-stage-view").getAttribute("data-camera")
  await click("放大")
  const original = await camera()
  await tapMuscle(page, "quad")
  await click("演示拉长")
  await button(page, "播放").waitFor()
  assert.equal(await muscle.inputValue(), "quad")
  assert.equal(await muscle.locator("option").count(), MUSCLES.length)
  const canvas = page.locator(".body-stage-view canvas")
  const slider = page.getByRole("slider")
  const pose = async (key) => {
    await slider.press(key)
    await slider.blur()
    await drawn(page)
    return canvas.screenshot()
  }
  await pose("End")
  await shot(page, dir, "quad")
  await click("全身")
  assert.equal(await slider.inputValue(), "1000")
  await shot(page, dir, "whole")
  await click("局部")
  await click("切换到左腘绳肌")
  assert.equal(await muscle.inputValue(), "hamstring")
  assert.equal(await slider.inputValue(), "1000")
  await page.getByRole("button", { name: "缩短", pressed: true }).waitFor()
  await page.getByLabel("演示动作").selectOption("hip")
  await click("拉长")
  await click("联动")
  await pose("End")
  assert.equal(await page.locator(".muscle-row").count(), 1)
  await tapRaisedLeg(page, canvas)
  await page.getByRole("dialog", { name: "左腘绳肌" }).waitFor()
  await shot(page, dir, "moving-pick")
  await click("演示缩短")
  await button(page, "联动").click()
  await page.getByRole("button", { name: "切换到左髂腰肌" }).waitFor()
  await click("返回任务")
  await drawn(page)
  assert.equal(await camera(), original, "返回后恢复全身工作区原视角")
  await click("肌肉演示")
  console.log("1 肌肉弹出菜单、全身与局部、联动切换、跨关节切换、点变形后的肌肉：通过")

  for (const row of ACTIONS) {
    const target = row.shorten[0]
    await muscle.selectOption(target)
    if (await page.getByLabel("演示动作").count()) await page.getByLabel("演示动作").selectOption(row.id)
    await click("缩短")
    const initial = await pose("Home")
    const extended = await pose("End")
    assert(!initial.equals(extended), `${row.names[0]} 画布无变化`)
    await shot(page, dir, row.id)
    assert(initial.equals(await pose("Home")), `${row.names[0]} 复位后网格不一致`)
    await click("拉长")
    const reverse = await pose("Home")
    assert(!reverse.equals(await pose("End")), `${row.names[1]} 画布无变化`)
    await shot(page, dir, `${row.id}-reverse`)
  }
  assert.equal((await load()).version, null)
  console.log(`2 减少动态效果、${ACTIONS.length} 组正反动作画布变化、拖动与无损复位：通过`)
  await muscle.selectOption("quad")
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
  await button(page, "肌肉演示").click()
  await button(page, "查看任务").click()
  await button(page, "编辑右股四头肌").click()
  await page.getByLabel("时长", { exact: true }).fill("30")
  await button(page, "保存并查看肌肉演示").click()
  await click("缩短")
  await button(page, "查看任务").click()
  await page.locator(".saving").waitFor({ state: "detached" })
  assert.deepEqual((await load()).items.map((item) => [item.side, item.seconds]), [["right", 30]])
  await click("肌肉演示")
  await muscle.selectOption("biceps-brachii")
  await click("缩短")
  await click("加入任务")
  await button(page, "编辑右肱二头肌").waitFor()
  await page.locator(".saving").waitFor({ state: "detached" })
  assert.deepEqual((await load()).items.map((item) => item.technique), ["stretch", "exercise"])
  console.log("3 播放、暂停、换侧、加入牵伸或训练任务、保留已有任务与时长：通过")

  await page.emulateMedia({ reducedMotion: "no-preference" })
  await click("肌肉演示")
  await page.waitForFunction(() => Number(document.querySelector('input[type="range"]').value) > 120)
  await click("暂停")
  assert.ok(JSON.parse(await camera()).yaw > 1.4, "面板高度变化不应中断自动转向右臂的侧面视角")
  await click("返回任务")
  await drawn(page)
  await page.waitForFunction(() => Math.abs(JSON.parse(document.querySelector(".body-stage-view").dataset.camera).yaw) < .001)
  console.log("4 自动播放、切换布局时完成转场并返回正面：通过")
})
