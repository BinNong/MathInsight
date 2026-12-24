import { useSyncExternalStore } from 'react'
import { getModuleById } from '../data/subjects'

export const LEARNING_PROGRESS_STORAGE_KEY = 'mathinsight.learning-progress'
export const LEARNING_PROGRESS_VERSION = 1

const MAX_RECENT_MODULES = 6

interface RecentModule {
  id: string
  visitedAt: number
}

interface LearningProgress {
  version: number
  recent: RecentModule[]
  favorites: string[]
  /** 曾经打开过的全部模块（不截断，供班级任务完成判定使用） */
  visited: string[]
  /** 各模块最近一次访问时间戳（毫秒）；旧数据中时间未知的记录记为 1 */
  visitedAt: Record<string, number>
}

const EMPTY_PROGRESS: LearningProgress = {
  version: LEARNING_PROGRESS_VERSION,
  recent: [],
  favorites: [],
  visited: [],
  visitedAt: {},
}

const listeners = new Set<() => void>()
let snapshot: LearningProgress | undefined

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isValidModuleId(value: unknown): value is string {
  return typeof value === 'string' && getModuleById(value) !== undefined
}

function parseProgress(serialized: string | null): LearningProgress {
  if (!serialized) return EMPTY_PROGRESS

  try {
    const value: unknown = JSON.parse(serialized)
    if (!isRecord(value) || value.version !== LEARNING_PROGRESS_VERSION) {
      return EMPTY_PROGRESS
    }

    const favorites = Array.isArray(value.favorites)
      ? Array.from(new Set(value.favorites.filter(isValidModuleId)))
      : []

    const recent: RecentModule[] = []
    if (Array.isArray(value.recent)) {
      const validEntries = value.recent
        .filter(
          (entry): entry is Record<string, unknown> =>
            isRecord(entry) &&
            isValidModuleId(entry.id) &&
            typeof entry.visitedAt === 'number' &&
            Number.isFinite(entry.visitedAt) &&
            entry.visitedAt > 0
        )
        .map((entry) => ({ id: entry.id as string, visitedAt: entry.visitedAt as number }))
        .sort((a, b) => b.visitedAt - a.visitedAt)

      const seen = new Set<string>()
      for (const entry of validEntries) {
        if (!seen.has(entry.id)) {
          seen.add(entry.id)
          recent.push(entry)
        }
      }
    }

    const visited = Array.isArray(value.visited)
      ? Array.from(new Set(value.visited.filter(isValidModuleId)))
      : []
    const visitedAt: Record<string, number> = {}
    if (isRecord(value.visitedAt)) {
      for (const [id, ts] of Object.entries(value.visitedAt)) {
        if (isValidModuleId(id) && typeof ts === 'number' && Number.isFinite(ts) && ts > 0) {
          visitedAt[id] = ts
        }
      }
    }
    for (const entry of recent) {
      const prev = visitedAt[entry.id]
      if (prev === undefined || entry.visitedAt > prev) {
        visitedAt[entry.id] = entry.visitedAt
      }
    }
    // 兼容旧数据：只有 recent 没有 visited 时，用最近访问过的模块兜底；
    // 旧数据里访问时间未知的模块记为 1，新布置的任务不会把它误判为已访问
    const mergedVisited = Array.from(new Set([...visited, ...recent.map((entry) => entry.id)]))
    for (const id of mergedVisited) {
      if (!(id in visitedAt)) {
        visitedAt[id] = 1
      }
    }

    return {
      version: LEARNING_PROGRESS_VERSION,
      recent: recent.slice(0, MAX_RECENT_MODULES),
      favorites,
      visited: mergedVisited,
      visitedAt,
    }
  } catch {
    return EMPTY_PROGRESS
  }
}

function readStoredProgress(): LearningProgress {
  if (typeof window === 'undefined') return EMPTY_PROGRESS

  try {
    return parseProgress(window.localStorage.getItem(LEARNING_PROGRESS_STORAGE_KEY))
  } catch {
    return EMPTY_PROGRESS
  }
}

function getSnapshot(): LearningProgress {
  snapshot ??= readStoredProgress()
  return snapshot
}

function getServerSnapshot(): LearningProgress {
  return EMPTY_PROGRESS
}

function notifyListeners() {
  listeners.forEach((listener) => listener())
}

function handleStorage(event: StorageEvent) {
  if (event.key !== null && event.key !== LEARNING_PROGRESS_STORAGE_KEY) return
  snapshot = parseProgress(event.newValue)
  notifyListeners()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (listeners.size === 1 && typeof window !== 'undefined') {
    window.addEventListener('storage', handleStorage)
  }

  return () => {
    listeners.delete(listener)
    if (listeners.size === 0 && typeof window !== 'undefined') {
      window.removeEventListener('storage', handleStorage)
    }
  }
}

function commitProgress(next: LearningProgress) {
  snapshot = next
  try {
    window.localStorage.setItem(LEARNING_PROGRESS_STORAGE_KEY, JSON.stringify(next))
  } catch {
    // In-memory progress still works when storage is unavailable.
  }
  notifyListeners()
  window.dispatchEvent(new Event('mathinsight:progress-changed'))
}

export function recordRecent(moduleId: string) {
  if (!isValidModuleId(moduleId)) return

  const current = getSnapshot()
  const now = Date.now()
  const recent = [
    { id: moduleId, visitedAt: now },
    ...current.recent.filter((entry) => entry.id !== moduleId),
  ].slice(0, MAX_RECENT_MODULES)
  const visited = current.visited.includes(moduleId)
    ? current.visited
    : [...current.visited, moduleId]
  const visitedAt = { ...current.visitedAt, [moduleId]: now }

  commitProgress({ ...current, recent, visited, visitedAt })
}

export function toggleFavorite(moduleId: string) {
  if (!isValidModuleId(moduleId)) return

  const current = getSnapshot()
  const favorites = current.favorites.includes(moduleId)
    ? current.favorites.filter((id) => id !== moduleId)
    : [...current.favorites, moduleId]

  commitProgress({ ...current, favorites })
}

export function clearProgress() {
  snapshot = EMPTY_PROGRESS
  try {
    window.localStorage.removeItem(LEARNING_PROGRESS_STORAGE_KEY)
  } catch {
    // Clearing the in-memory state is still useful without storage access.
  }
  notifyListeners()
  window.dispatchEvent(new Event('mathinsight:progress-changed'))
}

/** 读取当前进度快照（供云端同步使用） */
export function getLearningProgress(): LearningProgress {
  return getSnapshot()
}

/** 导入服务端进度（先校验），用于登录后合并。返回是否成功。 */
export function importLearningProgress(value: unknown): boolean {
  if (!isRecord(value) || value.version !== LEARNING_PROGRESS_VERSION) return false
  const parsed = parseProgress(JSON.stringify(value))
  snapshot = parsed
  try {
    window.localStorage.setItem(LEARNING_PROGRESS_STORAGE_KEY, JSON.stringify(parsed))
  } catch {
    // 内存态仍可用
  }
  notifyListeners()
  return true
}

export function useLearningProgress() {
  const progress = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot)

  return {
    recent: progress.recent,
    favorites: progress.favorites,
    visited: progress.visited,
    recordRecent,
    toggleFavorite,
    clearProgress,
  }
}
