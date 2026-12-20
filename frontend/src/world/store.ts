import { create } from 'zustand'
import * as THREE from 'three'

export interface OverlayTarget {
  route: string
  title: string
}

/**
 * 层级帧：world 为最外层（空栈即世界），dialog / overlay 依次压栈。
 * 用于「返回上一步」——浮层 → 对话 → 世界。
 */
export type WorldFrame = { kind: 'dialog' } | { kind: 'overlay'; target: OverlayTarget }

/** 一键前往目的地：世界坐标 x/z 与水平朝向 yaw（0 = 朝北） */
export interface TeleportTarget {
  x: number
  z: number
  yaw?: number
}

interface WorldState {
  started: boolean
  /** 当前渲染的浮层（栈顶为 overlay 时非空） */
  overlay: OverlayTarget | null
  /** 当前渲染的对话（栈顶为 dialog 时为 true） */
  dialogOpen: boolean
  /** 层级栈：栈顶 = 当前所在层 */
  navStack: WorldFrame[]
  /** 数灵对话当前行号（跨浮层往返保留） */
  dialogIndex: number
  /** 待执行的传送请求（开场选目的地 / 群岛导航），由 Player 消费 */
  teleportRequest: TeleportTarget | null
  prompt: string | null
  objective: string
  /** 控制方式提示（鼠标锁定不可用时展示在目标下方，不覆盖关卡目标） */
  controlHint: string | null
  goalReached: boolean
  lockControls: (() => void) | null
  setStarted: (v: boolean) => void
  openOverlay: (t: OverlayTarget) => void
  closeOverlay: () => void
  setDialogOpen: (v: boolean) => void
  setDialogIndex: (i: number) => void
  /** 返回上一步：弹出栈顶一层 */
  back: () => void
  requestTeleport: (target: TeleportTarget) => void
  consumeTeleport: () => TeleportTarget | null
  setPrompt: (p: string | null) => void
  setControlHint: (h: string | null) => void
  setObjective: (o: string) => void
  setGoalReached: (v: boolean) => void
  setLockControls: (fn: (() => void) | null) => void
}

/** 由层级栈推导当前可见的层 */
function syncLayers(stack: WorldFrame[]): { overlay: OverlayTarget | null; dialogOpen: boolean } {
  const top = stack[stack.length - 1]
  if (!top) return { overlay: null, dialogOpen: false }
  if (top.kind === 'overlay') return { overlay: top.target, dialogOpen: false }
  return { overlay: null, dialogOpen: true }
}

export const useWorldStore = create<WorldState>((set, get) => ({
  started: false,
  overlay: null,
  dialogOpen: false,
  navStack: [],
  dialogIndex: 0,
  teleportRequest: null,
  prompt: null,
  controlHint: null,
  objective: '探索群岛：穿过光桥，前往东方的梯度山脉',
  goalReached: false,
  lockControls: null,
  setStarted: (v) => set({ started: v }),
  openOverlay: (t) =>
    set((s) => {
      const stack: WorldFrame[] = [...s.navStack, { kind: 'overlay', target: t }]
      return { navStack: stack, ...syncLayers(stack) }
    }),
  closeOverlay: () =>
    set((s) => {
      const stack: WorldFrame[] = s.navStack.filter((f) => f.kind !== 'overlay')
      return { navStack: stack, ...syncLayers(stack) }
    }),
  setDialogOpen: (v) =>
    set((s) => {
      if (v) {
        // 已经在对话中则不重复压栈；新开对话从第一句开始
        const stack: WorldFrame[] = s.navStack.some((f) => f.kind === 'dialog')
          ? s.navStack
          : [...s.navStack, { kind: 'dialog' }]
        return { navStack: stack, dialogIndex: 0, ...syncLayers(stack) }
      }
      const stack: WorldFrame[] = s.navStack.filter((f) => f.kind !== 'dialog')
      return { navStack: stack, ...syncLayers(stack) }
    }),
  setDialogIndex: (i) => set({ dialogIndex: Math.max(0, i) }),
  back: () =>
    set((s) => {
      if (s.navStack.length === 0) return {}
      const stack: WorldFrame[] = s.navStack.slice(0, -1)
      return { navStack: stack, ...syncLayers(stack) }
    }),
  requestTeleport: (target) => set({ teleportRequest: target }),
  consumeTeleport: () => {
    const target = get().teleportRequest
    if (target) set({ teleportRequest: null })
    return target
  },
  setPrompt: (p) => set({ prompt: p }),
  setControlHint: (h) => set({ controlHint: h }),
  setObjective: (o) => set({ objective: o }),
  setGoalReached: (v) => set({ goalReached: v }),
  setLockControls: (fn) => set({ lockControls: fn }),
}))

/** 出生点 */
export const SPAWN = new THREE.Vector3(0, 2.2, 10)

/** 每帧可变状态（模块级引用，避免触发 React 重渲染） */
export const playerPosition = new THREE.Vector3().copy(SPAWN)

/** 玩家在梯度山脉上的实时读数（HUD 轮询） */
export const playerStats = {
  onMountain: false,
  height: 0,
  gradMag: 0,
}
