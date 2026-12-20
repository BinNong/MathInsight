import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import { recordAnswer, type TopicProgress } from '../services/masteryMerge'
import type { HudSnapshot, QuizQuestion } from './engine/combat'
import type { TrialStatus } from './engine/trial'
import type { HallId } from './data/questions'

export interface OverlayTarget {
  route: string
  title: string
}

export interface QuizState extends QuizQuestion {
  kind: 'ult' | 'trial'
  /** 答题回调：correct = 是否答对；cancelled = 玩家取消（不施法、不扣灵感） */
  resolve: (correct: boolean, cancelled?: boolean) => void
}

/** HUD「下一步」引导目标（世界瓦片坐标） */
export interface GuideTarget {
  /** 按钮文案，如「带我去极限酒馆」 */
  label: string
  x: number
  y: number
}

/** 靠近可交互物时 HUD 弹出的「大按钮」 */
export interface InteractButton {
  /** 按钮文案，如「进入 极限酒馆」 */
  label: string
  kind: 'npc' | 'portal' | 'door'
}

/** 修炼结算奖励（Training UI → store → loop 应用到 combat） */
export interface TrainingReward {
  mp: number
  score: number
  buffSec: number
}

interface World2DState {
  started: boolean
  /** 当前场景：outdoor / 修炼馆 / dungeon（用于「返回上一步」逐层退出） */
  scene: string
  overlay: OverlayTarget | null
  dialogNpc: string | null
  prompt: string | null
  objective: string
  quiz: QuizState | null
  combatHud: HudSnapshot | null
  trialStatus: TrialStatus | null
  trialStartRequest: number
  /** 修炼答题（打开时冻结世界） */
  training: { hall: HallId } | null
  /** 修炼奖励待应用（loop 消费后置空） */
  trainingReward: TrainingReward | null
  /** 修炼手札面板 */
  codex: boolean
  /** HUD「下一步该做什么」的引导目标 */
  guide: GuideTarget | null
  /** HUD 大号交互按钮（靠近门 / 导师 / 传送门时出现） */
  interactButton: InteractButton | null
  setStarted: (v: boolean) => void
  setScene: (scene: string) => void
  openOverlay: (t: OverlayTarget) => void
  closeOverlay: () => void
  setDialogNpc: (id: string | null) => void
  setPrompt: (p: string | null) => void
  setObjective: (o: string) => void
  setQuiz: (q: QuizState | null) => void
  setCombatHud: (h: HudSnapshot) => void
  setTrialStatus: (s: TrialStatus | null) => void
  requestTrialStart: () => void
  setTraining: (t: { hall: HallId } | null) => void
  setTrainingReward: (r: TrainingReward | null) => void
  setCodex: (v: boolean) => void
  setGuide: (g: GuideTarget | null) => void
  setInteractButton: (b: InteractButton | null) => void
}

export const useWorld2DStore = create<World2DState>((set) => ({
  started: false,
  scene: 'outdoor',
  overlay: null,
  dialogNpc: null,
  prompt: null,
  objective: '探索微积分大陆：拜访导师、进屋答题修炼，当心森林里的混沌兽',
  quiz: null,
  combatHud: null,
  trialStatus: null,
  trialStartRequest: 0,
  training: null,
  trainingReward: null,
  codex: false,
  guide: null,
  interactButton: null,
  setStarted: (v) => set({ started: v }),
  setScene: (scene) => set({ scene }),
  openOverlay: (t) => set({ overlay: t }),
  closeOverlay: () => set({ overlay: null }),
  setDialogNpc: (id) => set({ dialogNpc: id }),
  setPrompt: (p) => set({ prompt: p }),
  setObjective: (o) => set({ objective: o }),
  setQuiz: (q) => set({ quiz: q }),
  setCombatHud: (h) => set({ combatHud: h }),
  setTrialStatus: (s) => set({ trialStatus: s }),
  requestTrialStart: () => set((s) => ({ trialStartRequest: s.trialStartRequest + 1 })),
  setTraining: (t) => set({ training: t }),
  setTrainingReward: (r) => set({ trainingReward: r }),
  setCodex: (v) => set({ codex: v }),
  setGuide: (g) => set({ guide: g }),
  setInteractButton: (b) => set({ interactButton: b }),
}))

// ------------------------------------------------------------------
// 修炼掌握度（localStorage 持久化）
// ------------------------------------------------------------------

// 主题进度的数据结构与合并语义统一放在 services/masteryMerge（纯函数、零依赖），
// 这里只做类型再导出，保持既有 import 路径不变。
export type { TopicProgress, QuestionRecord } from '../services/masteryMerge'

interface MasteryState {
  topics: Record<string, TopicProgress>
  sessions: number
  bestStreak: number
  /** 秘境已肃清的最高波次 */
  trialBest: number
  /** 精通（lv3）奖励：每个知识点首次精通 +10 灵感上限 */
  maxMpBonus: number
  /** 熟练（lv2）+10 / 精通（lv3）再 +10：生命上限加成 */
  maxHpBonus: number
  /** 已发放过精通奖励的知识点 */
  mastered: string[]
  /** 已发放过熟练奖励的知识点 */
  adept: string[]
  /** 记录一题作答；返回该知识点是否「首次熟练/首次精通」 */
  record: (
    topicId: string,
    questionId: string,
    correct: boolean,
    streak: number
  ) => { newlyAdept: boolean; newlyMastered: boolean }
  /** 更新并返回最佳纪录；wave=0 时只读 */
  recordTrialBest: (wave: number) => number
  finishSession: () => void
  reset: () => void
}

export const useMasteryStore = create<MasteryState>()(
  persist(
    (set, get) => ({
      topics: {},
      sessions: 0,
      bestStreak: 0,
      trialBest: 0,
      maxMpBonus: 0,
      maxHpBonus: 0,
      mastered: [],
      adept: [],
      record: (topicId, questionId, correct, streak) => {
        const s = get()
        // 逐题记录 + 派生计数：answered/correct/wrong 始终同源，
        // 跨设备合并（services/masteryMerge）才能既不丢数据也不自相矛盾
        const next = recordAnswer(s.topics[topicId], questionId, correct, Date.now())
        const lv = masteryLevel(next)
        const newlyMastered = lv === 3 && !s.mastered.includes(topicId)
        const newlyAdept = lv >= 2 && !s.adept.includes(topicId)
        set({
          topics: { ...s.topics, [topicId]: next },
          bestStreak: Math.max(s.bestStreak, streak),
          maxMpBonus: s.maxMpBonus + (newlyMastered ? 10 : 0),
          maxHpBonus: s.maxHpBonus + (newlyAdept ? 10 : 0) + (newlyMastered ? 10 : 0),
          mastered: newlyMastered ? [...s.mastered, topicId] : s.mastered,
          adept: newlyAdept ? [...s.adept, topicId] : s.adept,
        })
        return { newlyAdept, newlyMastered }
      },
      recordTrialBest: (wave) => {
        const best = Math.max(get().trialBest, wave)
        if (best !== get().trialBest) set({ trialBest: best })
        return best
      },
      finishSession: () => set((s) => ({ sessions: s.sessions + 1 })),
      reset: () =>
        set({
          topics: {},
          sessions: 0,
          bestStreak: 0,
          trialBest: 0,
          maxMpBonus: 0,
          maxHpBonus: 0,
          mastered: [],
          adept: [],
        }),
    }),
    { name: 'mathinsight-calc-mastery' }
  )
)

/** 掌握度等级：0 未修炼 / 1 初窥 / 2 熟练 / 3 精通 */
export function masteryLevel(p: TopicProgress | undefined): 0 | 1 | 2 | 3 {
  if (!p || p.answered === 0) return 0
  const acc = p.correct / p.answered
  if (p.answered >= 6 && acc >= 0.85) return 3
  if (p.answered >= 4 && acc >= 0.6) return 2
  return 1
}

export const MASTERY_LABEL = ['未修炼', '初窥', '熟练', '精通'] as const
