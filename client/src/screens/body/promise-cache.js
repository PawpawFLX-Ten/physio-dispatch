export function createPromiseCache() {
  const entries = new Map()

  return function getOrCreate(key, factory) {
    const cached = entries.get(key)
    if (cached) return cached
    const pending = Promise.resolve().then(factory)
    entries.set(key, pending)
    pending.catch(() => {
      // 只淘汰自己那次失败，不能误删后来重试放进来的新 Promise。
      if (entries.get(key) === pending) entries.delete(key)
    })
    return pending
  }
}
