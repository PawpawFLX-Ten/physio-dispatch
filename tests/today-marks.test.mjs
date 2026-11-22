import test from "node:test"
import assert from "node:assert/strict"
import { normalizeLoadedState } from "../server/helpers.js"
import {
  formatModelOrder,
  painByOrder,
  sanitizeTodayMarks,
  todayListTag,
  todayMarkLine,
} from "../shared/today-marks.js"

test("today mark shape keeps a pain number, one list tag, and one execution line", () => {
  const marks = sanitizeTodayMarks([
    { targetId: "quad", side: "left", pain: 5, limits: ["无力", "疼", "疼"], note: "外展到肩平就痛" },
    { targetId: "neck", side: "left", pain: 2, note: "颈没有左右" },
    { targetId: "lumbar", pain: 1, note: "腰" },
  ])
  assert.deepEqual(marks.map((mark) => mark.targetId), ["quad", "lumbar"])
  assert.equal(todayListTag(marks[0]), "疼 5")
  assert.equal(todayListTag({ pain: null, limits: ["僵", "无力"], note: "只在卡上" }), "僵")
  assert.equal(todayListTag({ pain: null, limits: [], note: "只有一句" }), null)
  assert.equal(todayMarkLine(marks[0]), "今天：疼 5 · 疼 · 无力 · 外展到肩平就痛")
  assert.equal(todayMarkLine({ pain: null, limits: [], note: "" }), null)
  assert.equal(formatModelOrder(3, 5), "③·疼5")
  const orders = painByOrder(
    [{ targetId: "quad", side: "left" }, { targetId: "hamstring", side: "right" }],
    marks,
  )
  assert.deepEqual(orders, { 1: 5 })
})

test("loaded clinic files drop bad today marks and public demo drops all of them", () => {
  const data = {
    staff: [{ id: "s", name: "之" }],
    patients: [{
      id: "p",
      name: "甲",
      conditions: [{
        id: "c",
        name: "膝",
        todayMarks: [{ targetId: "quad", side: "left", pain: 9, note: "不该进病症" }],
        items: [{ targetId: "quad", side: "left", technique: "massage", dose: { minutes: 8 }, pain: 9, limits: ["疼"] }],
      }],
    }],
    days: {
      "2026-11-10": {
        entries: [{
          id: "e",
          patientId: "p",
          items: [{ id: "i", targetId: "quad", side: "left", technique: "massage", pain: 8, limits: ["僵"] }],
          todayMarks: [
            { targetId: "quad", side: "left", pain: 4, note: `痛${"啊".repeat(30)}` },
            { targetId: "missing", side: "left", pain: 1 },
          ],
        }],
      },
    },
  }
  const loaded = normalizeLoadedState(structuredClone(data))
  assert.equal(loaded.days["2026-11-10"].entries[0].todayMarks[0].note.length, 24)
  assert.equal(loaded.days["2026-11-10"].entries[0].items[0].pain, undefined)
  assert.equal(loaded.patients[0].conditions[0].todayMarks, undefined)
  assert.equal(loaded.patients[0].conditions[0].items[0].pain, undefined)
  const demo = normalizeLoadedState(structuredClone(data), "public-demo")
  // 公开演示整段丢掉，字段不留（规范形：有标记才有 todayMarks）。
  assert.equal(demo.days["2026-11-10"].entries[0].todayMarks, undefined)
})

test("sanitizeTodayMarks drops shapes it does not recognize", () => {
  assert.deepEqual(sanitizeTodayMarks("nope"), [])
  assert.deepEqual(sanitizeTodayMarks([{ targetId: "quad", side: "left", pain: true, limits: "僵", note: 3 }]), [])
  assert.deepEqual(sanitizeTodayMarks([{ targetId: "quad", side: "left", pain: 5 }], "public-demo"), [])
})
