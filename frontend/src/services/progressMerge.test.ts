import { describe, expect, it } from 'vitest'
import {
  deriveTopic,
  mergeMasteryStates,
  mergeTopic,
  mergeTopicWithAggregate,
  recordAnswer,
  type MasteryState,
} from './masteryMerge'
import {
  dayKey,
  mergeStudyDays,
  studyDaysFromReview,
  studyStreak,
  todayAnswered,
  weekAnswered,
} from '../stores/studyLogStore'

function makeState(overrides: Partial<MasteryState> = {}): MasteryState {
  return {
    topics: {},
    sessions: 0,
    bestStreak: 0,
    trialBest: 0,
    maxMpBonus: 0,
    maxHpBonus: 0,
    mastered: [],
    adept: [],
    ...overrides,
  }
}

describe('掌握度逐题合并', () => {
  it('recordAnswer 记录作答并派生计数，不修改入参', () => {
    const first = recordAnswer(undefined, 'q1', false, 100)
    expect(first).toMatchObject({ answered: 1, correct: 0, wrong: ['q1'] })
    expect(first.questions?.q1).toMatchObject({
      attempts: 1,
      correct: 0,
      lastCorrect: false,
      lastAt: 100,
    })
    const second = recordAnswer(first, 'q1', true, 200)
    expect(second).toMatchObject({ answered: 2, correct: 1, wrong: [] })
    // 原对象保持不变
    expect(first.answered).toBe(1)
    expect(first.wrong).toEqual(['q1'])
  })

  it('合并同一题时次数取大、最近结果取时间较新者，且幂等', () => {
    const local = recordAnswer(recordAnswer(undefined, 'q1', true, 100), 'q1', true, 150)
    const remote = recordAnswer(
      recordAnswer(recordAnswer(undefined, 'q1', false, 120), 'q1', true, 130),
      'q1',
      false,
      300
    )
    const merged = mergeTopic(local, remote)
    expect(merged.answered).toBe(3)
    expect(merged.correct).toBe(2)
    expect(merged.wrong).toEqual(['q1'])
    expect(merged.questions?.q1).toMatchObject({
      attempts: 3,
      correct: 2,
      lastCorrect: false,
      lastAt: 300,
    })
    expect(mergeTopic(merged, merged)).toEqual(merged)
  })

  it('deriveTopic 在旧快照仍有未解决错题时压低正确数', () => {
    const derived = deriveTopic({ answered: 3, correct: 3, wrong: ['old'] }, {})
    expect(derived).toEqual({ answered: 3, correct: 2, wrong: ['old'] })
  })

  it('mergeTopicWithAggregate 不与旧版聚合数据叠加，只取下限', () => {
    const local = recordAnswer(recordAnswer(undefined, 'q1', true, 100), 'q1', true, 150)
    const merged = mergeTopicWithAggregate(local, {
      answered: 5,
      correct: 5,
      wrong: ['legacy-x'],
    })
    expect(merged.answered).toBe(5)
    expect(merged.correct).toBe(4)
    expect(merged.wrong).toEqual(expect.arrayContaining(['legacy-x']))
    expect(merged.questions?.q1?.attempts).toBe(2)
  })

  it('mergeMasteryStates 标量取大、列表取并集、主题逐题合并', () => {
    const local = makeState({
      topics: { series: recordAnswer(undefined, 's1', true, 100) },
      sessions: 3,
      bestStreak: 4,
      mastered: ['series'],
    })
    const remote = makeState({
      topics: { series: recordAnswer(undefined, 's2', false, 200) },
      sessions: 5,
      trialBest: 2,
      adept: ['taylor'],
    })
    const merged = mergeMasteryStates(local, remote)
    expect(merged.sessions).toBe(5)
    expect(merged.bestStreak).toBe(4)
    expect(merged.trialBest).toBe(2)
    expect(merged.mastered).toEqual(['series'])
    expect(merged.adept).toEqual(['taylor'])
    expect(Object.keys(merged.topics.series.questions ?? {}).sort()).toEqual(['s1', 's2'])
    expect(merged.topics.series.answered).toBe(2)
  })
})

describe('学习日志合并与统计', () => {
  const at = (year: number, month: number, day: number, hour = 10) =>
    new Date(year, month - 1, day, hour).getTime()

  it('mergeStudyDays 同一天取较大值，避免多设备重复上报膨胀', () => {
    const merged = mergeStudyDays(
      {
        '2026-12-20': { answered: 5, correct: 4 },
        '2026-12-19': { answered: 1, correct: 1 },
      },
      {
        '2026-12-20': { answered: 3, correct: 2 },
        '2026-12-18': { answered: 2, correct: 1 },
      }
    )
    expect(merged).toEqual({
      '2026-12-20': { answered: 5, correct: 4 },
      '2026-12-19': { answered: 1, correct: 1 },
      '2026-12-18': { answered: 2, correct: 1 },
    })
  })

  it('今日未练时连续学习天数从昨天起算', () => {
    const now = at(2026, 12, 20, 9)
    const days = {
      [dayKey(at(2026, 12, 19, 20))]: { answered: 2, correct: 1 },
      [dayKey(at(2026, 12, 18, 20))]: { answered: 1, correct: 1 },
      [dayKey(at(2026, 12, 17, 20))]: { answered: 3, correct: 2 },
    }
    expect(todayAnswered(days, now)).toBe(0)
    expect(studyStreak(days, now)).toBe(3)
    expect(studyStreak({ ...days, [dayKey(now)]: { answered: 1, correct: 1 } }, now)).toBe(4)
  })

  it('weekAnswered 只统计本周一以来的练习量', () => {
    // 2026-12-20 是周日，本周一为 2026-12-14
    const now = at(2026, 12, 20, 12)
    const days = {
      [dayKey(at(2026, 12, 13, 12))]: { answered: 10, correct: 5 },
      [dayKey(at(2026, 12, 14, 12))]: { answered: 2, correct: 2 },
      [dayKey(at(2026, 12, 20, 8))]: { answered: 3, correct: 1 },
    }
    expect(weekAnswered(days, now)).toBe(5)
  })

  it('studyDaysFromReview 按最近复习日期回填练习量且正确数保持 0', () => {
    const day1 = at(2026, 12, 18, 9)
    const day2 = at(2026, 12, 19, 9)
    const days = studyDaysFromReview({
      q1: { lastReviewed: day1 },
      q2: { lastReviewed: day1 },
      q3: { lastReviewed: day2 },
      q4: {},
    })
    expect(days[dayKey(day1)]).toEqual({ answered: 2, correct: 0 })
    expect(days[dayKey(day2)]).toEqual({ answered: 1, correct: 0 })
  })
})
