import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { formatDueAt, useReviewStore } from './reviewStore'

const MINUTE = 60 * 1000
const DAY = 24 * 60 * MINUTE
const NOW = new Date('2026-12-20T10:00:00+08:00').getTime()

describe('间隔复习（SM-2 简化版）', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    localStorage.clear()
    useReviewStore.setState({ entries: {} })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('答错重置档位并安排 10 分钟后复习', () => {
    const entry = useReviewStore.getState().record('q1', false)
    expect(entry).toMatchObject({
      streak: 0,
      dueAt: NOW + 10 * MINUTE,
      correct: 0,
      wrong: 1,
      lastReviewed: NOW,
    })
  })

  it('连续答对按 1/3/7/16/35 天递增并封顶', () => {
    const intervals = [1, 3, 7, 16, 35]
    let time = NOW
    for (const [index, days] of intervals.entries()) {
      vi.setSystemTime(time)
      const entry = useReviewStore.getState().record('q1', true)
      expect(entry.streak).toBe(index + 1)
      expect(entry.dueAt).toBe(time + days * DAY)
      time += 60 * MINUTE
    }
    vi.setSystemTime(time)
    const capped = useReviewStore.getState().record('q1', true)
    expect(capped.streak).toBe(5)
    expect(capped.dueAt).toBe(time + 35 * DAY)
    expect(capped.correct).toBe(6)
    expect(capped.wrong).toBe(0)
  })

  it('答错清空连续答对次数但保留累计计数', () => {
    useReviewStore.getState().record('q1', true)
    useReviewStore.getState().record('q1', true)
    vi.setSystemTime(NOW + 5000)
    const entry = useReviewStore.getState().record('q1', false)
    expect(entry.streak).toBe(0)
    expect(entry.correct).toBe(2)
    expect(entry.wrong).toBe(1)
    expect(entry.dueAt).toBe(NOW + 5000 + 10 * MINUTE)
  })

  it('dueQuestions 只挑出未作答或已到期的题', () => {
    useReviewStore.setState({
      entries: {
        wrong: { streak: 0, dueAt: NOW + DAY, correct: 0, wrong: 1, lastReviewed: NOW },
        due: { streak: 2, dueAt: NOW, correct: 2, wrong: 0, lastReviewed: NOW - DAY },
        future: { streak: 3, dueAt: NOW + DAY, correct: 3, wrong: 0, lastReviewed: NOW },
      },
    })
    expect(useReviewStore.getState().dueQuestions(['new', 'wrong', 'due', 'future'], NOW)).toEqual([
      'new',
      'wrong',
      'due',
    ])
  })

  it('formatDueAt 输出人类可读时间', () => {
    expect(formatDueAt(NOW)).toBe('现在该复习')
    expect(formatDueAt(NOW + 5 * MINUTE)).toBe('5 分钟后')
    expect(formatDueAt(NOW + 2 * 60 * MINUTE)).toBe('2 小时后')
    expect(formatDueAt(NOW + 3 * DAY)).toBe('3 天后')
  })
})
