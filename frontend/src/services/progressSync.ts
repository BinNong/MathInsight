/**
 * 学习进度云端同步
 *
 * - 登录/启动后拉取服务端数据，与本地 localStorage 合并（本地优先保留更"新"的部分）
 * - 本地变更后防抖上报；离线或失败时静默保留本地数据，下次登录再补传
 * - localStorage 仍是离线缓存与首屏数据源，服务端是跨设备真相
 */
import { useAuthStore } from '../stores/authStore'
import { mergeMasteryStates, mergeWithAggregateState, type MasteryState } from './masteryMerge'
import { useMasteryStore } from '../world2d/store'
import { useReviewStore, type ReviewEntry } from '../stores/reviewStore'
import {
  mergeStudyDays,
  studyDaysFromReview,
  useStudyLogStore,
  type DayStat,
} from '../stores/studyLogStore'
import { authApi, CloudProgress } from './api/auth'
import {
  getLearningProgress,
  importLearningProgress,
  LEARNING_PROGRESS_VERSION,
} from '../hooks/useLearningProgress'

const PUSH_DEBOUNCE_MS = 1200
/**
 * 掌握度快照结构版本。
 * 2 = 带 legacy 快照 + 逐题记录。远端缺少该标记说明是旧版前端写的聚合数据，
 * 合并时不能与本地逐题记录叠加（否则重复计数），见 mergeWithAggregateState。
 */
const MASTERY_SCHEMA_VERSION = 2

let pushTimer: ReturnType<typeof setTimeout> | null = null
let pulling = false

function readLocalMastery(): MasteryState | null {
  const s = useMasteryStore.getState()
  return {
    topics: s.topics,
    sessions: s.sessions,
    bestStreak: s.bestStreak,
    trialBest: s.trialBest,
    maxMpBonus: s.maxMpBonus,
    maxHpBonus: s.maxHpBonus,
    mastered: s.mastered,
    adept: s.adept,
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function safeParse<T>(raw: string | undefined | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

function snapshotPayload(): { mastery: string; progress: string; review: string } | null {
  const localMastery = readLocalMastery()
  if (!localMastery) return null
  // Zustand persist 把 state 包在 {state, version} 里
  const mastery = JSON.stringify({
    state: localMastery,
    version: 0,
    schema: MASTERY_SCHEMA_VERSION,
  })
  const progress = JSON.stringify(getLearningProgress())
  const review = JSON.stringify({
    entries: useReviewStore.getState().entries,
    log: useStudyLogStore.getState().days,
  })
  return { mastery, progress, review }
}

/** 防抖上报当前本地数据；force 用于拉取合并后跳过 pulling 守卫 */
export function schedulePush(force = false) {
  if (!useAuthStore.getState().token || (pulling && !force)) return
  if (pushTimer) clearTimeout(pushTimer)
  pushTimer = setTimeout(async () => {
    pushTimer = null
    const payload = snapshotPayload()
    if (!payload || !useAuthStore.getState().token) return
    try {
      await authApi.saveProgress(payload.mastery, payload.progress, payload.review)
    } catch {
      // 离线/失败：保留本地，下次登录或变更会重试
    }
  }, PUSH_DEBOUNCE_MS)
}

/** 学习日志首次启用时，用已有复习记录补一份历史练习量 */
function seedStudyLogIfEmpty() {
  if (Object.keys(useStudyLogStore.getState().days).length > 0) return
  const seeded = studyDaysFromReview(useReviewStore.getState().entries)
  if (Object.keys(seeded).length > 0) {
    useStudyLogStore.setState({ days: seeded })
  }
}

/** 拉取并与本地合并；应在登录后调用 */
export async function pullAndMerge(): Promise<void> {
  if (!useAuthStore.getState().token || pulling) return
  pulling = true
  try {
    const cloud: CloudProgress | null = await authApi.getProgress()
    if (!cloud) {
      // 首次使用：把本地已有数据作为初始版本推上去
      seedStudyLogIfEmpty()
      schedulePush(true)
      return
    }
    const parsedMastery = safeParse<{ state?: MasteryState; schema?: number }>(cloud.mastery)
    const remoteMastery = parsedMastery?.state ?? null
    const localMastery = readLocalMastery()
    if (remoteMastery && localMastery) {
      // 远端带 schema 标记 → 逐题合并（次数按题取大、最近结果取较新者，派生值同源）；
      // 远端无标记（旧版前端写的聚合数据）→ 只取下限，不与本地逐题记录叠加。
      const merged =
        parsedMastery?.schema === MASTERY_SCHEMA_VERSION
          ? mergeMasteryStates(localMastery, remoteMastery)
          : mergeWithAggregateState(localMastery, remoteMastery)
      useMasteryStore.setState(merged)
    }
    const remoteProgress = safeParse<Record<string, unknown>>(cloud.progress)
    if (remoteProgress && remoteProgress.version === LEARNING_PROGRESS_VERSION) {
      const localProgress = getLearningProgress()
      const remoteFavorites = Array.isArray(remoteProgress.favorites)
        ? (remoteProgress.favorites as unknown[]).filter(
            (id): id is string => typeof id === 'string'
          )
        : []
      const remoteRecent = Array.isArray(remoteProgress.recent)
        ? (remoteProgress.recent as Array<{ id: string; visitedAt: number }>)
        : []
      const remoteVisited = Array.isArray(remoteProgress.visited)
        ? (remoteProgress.visited as unknown[]).filter((id): id is string => typeof id === 'string')
        : []
      // 近期访问与时间取并集后按时间排序，收藏取并集；
      // visited 取并集并兼容旧数据（旧版的 recent 也视为访问过），供班级任务完成判定；
      // visitedAt 取各模块最近一次访问时间（毫秒），任务按「布置后是否访问」判定完成
      const mergedVisitedAt: Record<string, number> = {}
      const mergeVisitedAt = (source: unknown) => {
        if (!isRecord(source)) return
        for (const [id, ts] of Object.entries(source)) {
          if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) continue
          const prev = mergedVisitedAt[id]
          if (prev === undefined || ts > prev) mergedVisitedAt[id] = ts
        }
      }
      mergeVisitedAt(localProgress.visitedAt)
      mergeVisitedAt(remoteProgress.visitedAt)
      for (const entry of [...localProgress.recent, ...remoteRecent]) {
        if (!entry || typeof entry.id !== 'string' || typeof entry.visitedAt !== 'number') continue
        const prev = mergedVisitedAt[entry.id]
        if (prev === undefined || entry.visitedAt > prev)
          mergedVisitedAt[entry.id] = entry.visitedAt
      }
      const mergedProgress = {
        version: LEARNING_PROGRESS_VERSION,
        favorites: Array.from(new Set([...localProgress.favorites, ...remoteFavorites])),
        recent: [...localProgress.recent, ...remoteRecent]
          .sort((a, b) => b.visitedAt - a.visitedAt)
          .slice(0, 6),
        visited: Array.from(
          new Set([
            ...localProgress.visited,
            ...remoteVisited,
            ...localProgress.recent.map((entry) => entry.id),
            ...remoteRecent.map((entry) => entry.id),
          ])
        ),
        visitedAt: mergedVisitedAt,
      }
      importLearningProgress(mergedProgress)
    }
    // 复习计划合并：同一题取复习次数更多、到期更晚的（保留更落后的计划不丢）
    // review 现在存 { entries, log }；旧版本是直接的 entries 映射，两种都要兼容
    const remoteReviewRaw = safeParse<Record<string, unknown>>(cloud.review ?? null)
    if (remoteReviewRaw) {
      const wrapped =
        typeof remoteReviewRaw.entries === 'object' && remoteReviewRaw.entries !== null
      const remoteReview = (wrapped ? remoteReviewRaw.entries : remoteReviewRaw) as Record<
        string,
        ReviewEntry
      >
      const localReview = useReviewStore.getState().entries
      const mergedReview: Record<string, ReviewEntry> = { ...localReview }
      Object.entries(remoteReview).forEach(([id, remote]) => {
        const local = mergedReview[id]
        if (!local || remote.correct + remote.wrong > local.correct + local.wrong) {
          mergedReview[id] = remote
        }
      })
      useReviewStore.setState({ entries: mergedReview })

      const remoteLog = wrapped
        ? (remoteReviewRaw.log as Record<string, DayStat> | undefined)
        : undefined
      if (remoteLog && typeof remoteLog === 'object') {
        useStudyLogStore.setState({
          days: mergeStudyDays(useStudyLogStore.getState().days, remoteLog),
        })
      }
    }
    seedStudyLogIfEmpty()
    // 合并结果再次上报，保证服务端拿到最新全量
    schedulePush(true)
  } catch {
    // 拉取失败不影响本地使用
  } finally {
    pulling = false
  }
}
