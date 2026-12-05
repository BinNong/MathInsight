/**
 * 2D 小镇玩家偏好：轻松模式（新手友好）开关，持久化到 localStorage。
 */
import { create } from 'zustand'
import { persist } from 'zustand/middleware'

export const EASY_MODE_KEY = 'mathinsight-world2d-easy-mode'

interface EasyState {
  /** 轻松模式：隐藏战斗技能栏、怪物不主动伤人 */
  easy: boolean
  setEasy: (v: boolean) => void
}

export const useEasyStore = create<EasyState>()(
  persist(
    (set) => ({
      easy: false,
      setEasy: (v) => set({ easy: v }),
    }),
    { name: EASY_MODE_KEY }
  )
)
