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
  })

  it('visited 会保留合法模块并过滤未知 id', () => {
    importLearningProgress({
      version: 1,
      recent: [{ id: 'limit', visitedAt: 2 }],
      favorites: [],
      visited: ['limit', 'matrix', 'not-a-module', 'classroom'],
    })
    expect(getLearningProgress().visited.slice().sort()).toEqual(['classroom', 'limit', 'matrix'])
  })

  it('记录最近访问会同步累积 visited 且不重复', () => {
    expect(getLearningProgress().visited).toEqual([])
    recordRecent('limit')
    recordRecent('limit')
    recordRecent('matrix')
    expect(getLearningProgress().visited.slice().sort()).toEqual(['limit', 'matrix'])
    expect(getLearningProgress().recent.map((entry) => entry.id)).toEqual(['matrix', 'limit'])
  })

  it('清空学习记录时 visited 也会清空', () => {
    recordRecent('limit')
    clearProgress()
    expect(getLearningProgress().visited).toEqual([])
  })
})
