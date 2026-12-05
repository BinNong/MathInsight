/**
 * 统一「返回上一步」（3D 数学世界）。
 *
 * 层级栈保存在 store 里：world 为最外层（空栈），dialog / overlay 依次压栈。
 * 一次只退最内层，从里往外逐层退出，绝不直接跳回首页，
 * 也不会把玩家送回出生点 —— 玩家位置与朝向由 store 的模块级引用保持不变。
 */
import { useWorldStore } from '../store'

/** 当前是否有可返回的层（顶部「返回首页」据此决定行为） */
export function hasOpenLayer(): boolean {
  const state = useWorldStore.getState()
  return state.dialogOpen || !!state.overlay
}

/**
 * 执行「返回上一步」；没有可返回的层时返回 false。
 * 落回世界层时重新锁定鼠标。
 */
export function requestBack(): boolean {
  const store = useWorldStore.getState()
  if (!store.dialogOpen && !store.overlay) return false
  store.back()
  const next = useWorldStore.getState()
  if (!next.dialogOpen && !next.overlay) next.lockControls?.()
  return true
}

/** 上一层的名称，用于按钮文案 */
export function previousLayerName(): string {
  const stack = useWorldStore.getState().navStack
  const below = stack.length >= 2 ? stack[stack.length - 2] : null
  if (!below) return '世界'
  return below.kind === 'dialog' ? '数灵对话' : '世界'
}
