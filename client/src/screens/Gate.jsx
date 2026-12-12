import { useRef, useState } from "react"
import { api } from "../api.js"
import { Icon } from "../components/Icon.jsx"
import "./gate.css"

export function Gate({ snap, onChange }) {
  const pending = useRef(false)
  const [staffName, setStaffName] = useState("")
  const [error, setError] = useState("")
  const staff = snap.staff || []

  async function run(task) {
    if (pending.current) return
    pending.current = true
    setError("")
    try {
      const next = await task()
      onChange(next)
    } catch (err) {
      setError(err instanceof Error ? err.message : "未能保存")
    } finally {
      pending.current = false
    }
  }

  if (snap.stage === "whoami") {
    return (
      <main className="screen gate">
        <h1>今天你是谁</h1>
        <p className="muted">选择自己的名字，这台设备会记住你的选择。</p>
        <div className="gate-names">
          {staff.map((person) => (
            <button
              key={person.id}
              type="button"
              className="name-btn"
              onClick={() => run(() => api.claim({ staffId: person.id }))}
            >
              <span>{person.name}</span><Icon name="next" size={17} />
            </button>
          ))}
        </div>
        <details className="gate-new">
          <summary>名单里没有我</summary>
          <form
            className="stack gate-form"
            noValidate
            onSubmit={(event) => {
              event.preventDefault()
              run(() => api.claim({ staffName }))
            }}
          >
            <label className="field">
              新名字
              <input
                value={staffName}
                autoComplete="off"
                enterKeyHint="done"
                onChange={(event) => setStaffName(event.target.value)}
              />
            </label>
            <div className="dock">
              <button className="primary" type="submit">添加并进入</button>
            </div>
          </form>
        </details>
        {error ? <p className="error" role="alert">{error}</p> : null}
      </main>
    )
  }

  return (
    <main className="screen gate">
      <h1>治疗室</h1>
      <p className="muted">第一台手机写下自己的名字。关掉页面后仍会记住这台手机。</p>
      <form
        className="stack gate-form"
        noValidate
        onSubmit={(event) => {
          event.preventDefault()
          run(() => api.setup(staffName))
        }}
      >
        <label className="field">
          我的名字
          <input
            value={staffName}
            autoComplete="off"
            enterKeyHint="done"
            onChange={(event) => setStaffName(event.target.value)}
          />
        </label>
        <div className="dock">
          {error ? <p className="error" role="alert">{error}</p> : null}
          <button className="primary" type="submit">进入治疗室</button>
        </div>
      </form>
    </main>
  )
}
