import { beforeEach, describe, expect, it } from 'vitest'
import {
  clearProgress,
  getLearningProgress,
  importLearningProgress,
  recordRecent,
} from './useLearningProgress'

describe('学习进度：访问模块记录（visited）', () => {
  beforeEach(() => {
    localStorage.clear()
    importLearningProgress({ version: 1, recent: [], favorites: [], visited: [] })
  })

  it('旧数据没有 visited 时用 recent 中的模块兜底', () => {
    expect(
      importLearningProgress({
        version: 1,
        recent: [{ id: 'limit', visitedAt: 2 }],
        favorites: ['matrix'],
      })
    ).toBe(true)
    const progress = getLearningProgress()
    expect(progress.recent.map((entry) => entry.id)).toEqual(['limit'])
    expect(progress.favorites).toEqual(['matrix'])
    expect(progress.visited).toEqual(['limit'])
    expect(progress.visitedAt).toEqual({ limit: 2 })
  })

  it('visited 会保留合法模块并过滤未知 id', () => {
    importLearningProgress({
      version: 1,
      recent: [{ id: 'limit', visitedAt: 2 }],
      favorites: [],
      visited: ['limit', 'matrix', 'not-a-module', 'classroom'],
    })
    const progress = getLearningProgress()
    expect(progress.visited.slice().sort()).toEqual(['classroom', 'limit', 'matrix'])
    // recent 中的模块保留真实访问时间，其余旧数据记为 1
    expect(progress.visitedAt).toEqual({ limit: 2, matrix: 1, classroom: 1 })
  })

  it('记录最近访问会同步累积 visited 且不重复', () => {
    expect(getLearningProgress().visited).toEqual([])
    recordRecent('limit')
    const firstVisit = getLearningProgress().visitedAt.limit
    recordRecent('limit')
    recordRecent('matrix')
    const progress = getLearningProgress()
    expect(progress.visited.slice().sort()).toEqual(['limit', 'matrix'])
    expect(progress.recent.map((entry) => entry.id)).toEqual(['matrix', 'limit'])
    expect(progress.visitedAt.limit).toBeGreaterThanOrEqual(firstVisit)
    expect(progress.visitedAt.matrix).toBeGreaterThan(0)
  })

  it('visitedAt 只接受合法时间戳，非法值会被忽略并回退到 1', () => {
    importLearningProgress({
      version: 1,
      recent: [],
      favorites: [],
      visited: ['limit', 'matrix'],
      visitedAt: { limit: 1700000000000, matrix: 'bad', unknown: 123 },
    })
    expect(getLearningProgress().visitedAt).toEqual({
      limit: 1700000000000,
      matrix: 1,
    })
  })

  it('清空学习记录时 visited 与 visitedAt 也会清空', () => {
    recordRecent('limit')
    clearProgress()
    expect(getLearningProgress().visited).toEqual([])
    expect(getLearningProgress().visitedAt).toEqual({})
  })
})
