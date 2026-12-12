import { useCallback, useEffect, useRef, useState } from "react"
import { parseChangeEvent } from "@shared/events.js"
import { bodyTasks, originId } from "../api.js"
import { openLiveConnection } from "../live-connection.js"

// 连点时立即更新标记，依次提交完整快照。只在前一版确认后，才用它的版本提交下一版。
export function useBodyTasks() {
  const [board, setBoard] = useState(null)
  const [saving, setSaving] = useState(false)
  const [previous, setPrevious] = useState(null)
  const [readError, setReadError] = useState("")
  const [writeError, setWriteError] = useState("")
  const [live, setLive] = useState(true)
  const sync = useRef({ saved: null, sending: false, latest: null, read: 0, missed: false })

  const refresh = useCallback(async () => {
    const state = sync.current
    if (state.sending) {
      state.missed = true
      return
    }
    const read = ++state.read
    try {
      const next = await bodyTasks()
      if (read !== state.read) return
      setReadError("")
      if (state.saved?.version !== next.version) {
        state.saved = next
        state.latest = next.items
        setBoard(next)
        setPrevious(null)
      }
    } catch (err) {
      if (read === state.read) setReadError(err.message)
    }
  }, [])

  useEffect(() => {
    refresh()
    window.addEventListener("online", refresh)
    return () => window.removeEventListener("online", refresh)
  }, [refresh])
  const connected = Boolean(board)
  const cloud = board?.hosting === "cloudflare"
  useEffect(() => {
    if (!connected) return undefined
    const close = openLiveConnection({
      cloud, onState: setLive, onOpen: refresh,
      onMessage: (text) => { if (parseChangeEvent(text)?.origin !== originId) refresh() },
      onAuthLost: () => window.location.reload(),
    })
    const resume = () => { if (!document.hidden) refresh() }
    document.addEventListener("visibilitychange", resume)
    return () => {
      close?.()
      document.removeEventListener("visibilitychange", resume)
    }
  }, [connected, cloud, refresh])

  async function commit(items, undo = false) {
    const state = sync.current
    if (!state.saved) return
    setPrevious(undo ? null : state.latest)
    setWriteError("")
    setReadError("")
    state.latest = items
    setBoard({ ...state.saved, items })
    if (state.sending) return
    state.read++
    state.sending = true
    setSaving(true)
    try {
      for (;;) {
        const snapshot = state.latest
        state.saved = await bodyTasks({ items: snapshot, expectedVersion: state.saved.version })
        if (state.latest === snapshot) break
      }
    } catch (err) {
      setWriteError(err.message)
      setPrevious(null)
      state.missed = true
    } finally {
      state.latest = state.saved.items
      state.sending = false
      setBoard(state.saved)
      setSaving(false)
      if (state.missed) {
        state.missed = false
        refresh()
      }
    }
  }

  return {
    board, commit, saving, live, error: readError || writeError,
    undo: previous && (() => commit(previous, true)),
    retry: () => { setWriteError(""); refresh() },
  }
}
