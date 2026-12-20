/**
 * 统一「返回上一步」。
 *
 * 小镇里所有可以关闭的层（模块浮层 / 修炼手札 / 答题 / 修炼 / 对话）各自注册一个返回处理，
 * ESC 键、页面上的返回按钮、顶部「← 学习工作台」都走这里：
 * 一次只退最内层，从里往外逐层退出，绝不直接跳回首页或地图出生点。
 */
import { useEffect, useRef } from 'react'

/** 层级优先级：数字大的先退（浮层 → 手札 → 答题 → 修炼 → 对话 → 室内场景） */
export const BACK_PRIORITY = {
  scene: 5,
  dialog: 10,
  training: 20,
  quiz: 30,
  codex: 40,
  overlay: 50,
} as const

export type BackHandler = () => void

interface Entry {
  id: number
  priority: number
  handler: BackHandler
}

let seq = 0
const entries: Entry[] = []
const listeners = new Set<() => void>()

function notify() {
  for (const l of listeners) l()
}

/** 注册一个返回处理，返回注销函数（组件卸载时调用） */
export function registerBack(priority: number, handler: BackHandler): () => void {
  const id = ++seq
  entries.push({ id, priority, handler })
  notify()
  return () => {
    const i = entries.findIndex((e) => e.id === id)
    if (i >= 0) entries.splice(i, 1)
    notify()
  }
}

/** 当前最内层的返回处理（没有可返回的层时返回 null） */
export function topBack(): BackHandler | null {
  if (entries.length === 0) return null
  let best = entries[0]
  for (const e of entries) if (e.priority >= best.priority) best = e
  return best.handler
}

/** 当前是否有可返回的层（顶部链接据此决定「返回上一步」还是「离开小镇」） */
export function hasOpenLayer(): boolean {
  return entries.length > 0
}

/** 执行「返回上一步」；没有可返回的层时返回 false */
export function requestBack(): boolean {
  const h = topBack()
  if (!h) return false
  h()
  return true
}

/** 订阅层级变化（用于顶部链接文案随层级切换） */
export function subscribeBack(fn: () => void): () => void {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}

/**
 * 组件级注册：active 为真时该层才参与「返回上一步」。
 * handler 通过 ref 读取最新状态，避免因闭包过期导致退错层。
 */
export function useBackLayer(active: boolean, priority: number, handler: BackHandler) {
  const ref = useRef(handler)
  ref.current = handler
  useEffect(() => {
    if (!active) return
    return registerBack(priority, () => ref.current())
  }, [active, priority])
}

// ESC = 返回上一步（全局唯一入口）
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Escape') return
    if (requestBack()) e.preventDefault()
  })
}
