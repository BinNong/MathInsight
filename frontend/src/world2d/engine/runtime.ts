/**
 * 运行时桥：把 loop 内部的几个动作暴露给 React UI（HUD 的大按钮），
 * 避免把函数塞进 zustand 造成无谓重渲染。
 */
export interface World2DRuntime {
  /** 自动寻路到世界坐标（瓦片）；interact 为真时到达后自动触发交互 */
  walkTo: (x: number, y: number, opts?: { interact?: boolean }) => void
  /** 立即与最近的交互物（门 / 导师 / 传送门）互动 */
  interact: () => void
  /** 玩家当前坐标（瓦片） */
  playerPos: () => { x: number; y: number }
  /** 当前场景 */
  scene: () => string
}

let runtime: World2DRuntime | null = null

export function setRuntime(r: World2DRuntime | null) {
  runtime = r
}

export function getRuntime(): World2DRuntime | null {
  return runtime
}
