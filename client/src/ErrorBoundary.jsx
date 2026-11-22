// 动态分包（病人页、人体 Three.js）加载失败时的兜底：
// 没有这层，一个 chunk 404/断网会让整棵 React 树卸载。
import { Component } from "react"

export class ErrorBoundary extends Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidCatch(error) {
    // 保留在控制台，方便现场判断是断网、旧缓存还是换版。
    console.error("[clinic] 分包加载失败", error)
  }

  render() {
    if (!this.state.failed) return this.props.children
    return this.props.fallback({ retry: () => window.location.reload() })
  }
}
