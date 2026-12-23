import { describe, expect, it } from 'vitest'
import {
  CONCEPT_TOPICS,
  TOPIC_CONCEPTS,
  TOPIC_ROUTES,
  conceptMastery,
  dueReviewItems,
  topicMastery,
  weakTopics,
} from './learning'
import { QUESTION_BANK, TOPICS } from '../world2d/data/questions'
import type { TopicProgress } from './masteryMerge'
import type { ReviewEntry } from '../stores/reviewStore'

describe('题库与知识图谱映射', () => {
  it('29 个主题均映射到概念与可视化页面', () => {
    expect(TOPICS).toHaveLength(29)
    const ids = TOPICS.map((t) => t.id).sort()
    expect(Object.keys(TOPIC_CONCEPTS).sort()).toEqual(ids)
    expect(Object.keys(TOPIC_ROUTES).sort()).toEqual(ids)
    for (const id of ids) {
      expect(TOPIC_CONCEPTS[id].length, id).toBeGreaterThan(0)
      expect(TOPIC_ROUTES[id], id).toMatch(/^\//)
    }
  })

  it('题库 600 题全部归属已知主题，且题号唯一', () => {
    const topicIds = new Set(TOPICS.map((t) => t.id))
    const ids = new Set<string>()
    for (const q of QUESTION_BANK) {
      expect(topicIds.has(q.topic), `${q.id} 的主题 ${q.topic}`).toBe(true)
      expect(ids.has(q.id), `重复题号 ${q.id}`).toBe(false)
      ids.add(q.id)
      expect(q.options.length, q.id).toBeGreaterThan(1)
      expect(q.answer, q.id).toBeGreaterThanOrEqual(0)
      expect(q.answer, q.id).toBeLessThan(q.options.length)
    }
    expect(QUESTION_BANK).toHaveLength(600)
  })

  it('反向索引 CONCEPT_TOPICS 与 TOPIC_CONCEPTS 一致', () => {
    for (const [topic, concepts] of Object.entries(TOPIC_CONCEPTS)) {
      for (const concept of concepts) {
        expect(CONCEPT_TOPICS[concept], `${concept} <- ${topic}`).toContain(topic)
      }
    }
    for (const [concept, topics] of Object.entries(CONCEPT_TOPICS)) {
      for (const topic of topics) {
        expect(TOPIC_CONCEPTS[topic]).toContain(concept)
      }
    }
  })
})

describe('掌握度聚合与薄弱点诊断', () => {
  it('conceptMastery 聚合多个主题并对错题去重', () => {
    const topics: Record<string, TopicProgress> = {
      'limit-calc': { answered: 4, correct: 3, wrong: ['q1'] },
      'deriv-app': { answered: 2, correct: 1, wrong: ['q1', 'q2'] },
    }
    // lhopital 同时映射到 limit-calc 与 deriv-app
    const result = conceptMastery('lhopital', topics)
    expect(result.answered).toBe(6)
    expect(result.correct).toBe(4)
    expect(result.wrong).toBe(2)
    expect(result.accuracy).toBeCloseTo(4 / 6)
    expect(result.level).toBe(2)
  })

  it('topicMastery 对未作答主题返回零值', () => {
    expect(topicMastery('not-answered', {})).toEqual({
      level: 0,
      answered: 0,
      correct: 0,
      wrong: 0,
      accuracy: 0,
    })
  })

  it('weakTopics 只挑作答不少于 2 题且正确率低于 70% 的主题并排序', () => {
    const [t1, t2, t3, t4] = TOPICS
    const topics: Record<string, TopicProgress> = {
      [t1.id]: { answered: 5, correct: 2, wrong: ['a', 'b', 'c'] },
      [t2.id]: { answered: 4, correct: 2, wrong: ['x', 'y'] },
      [t3.id]: { answered: 1, correct: 0, wrong: ['z'] },
      [t4.id]: { answered: 4, correct: 4, wrong: [] },
    }
    const weak = weakTopics(topics)
    expect(weak.map((item) => item.topic.id)).toEqual([t1.id, t2.id])
    expect(weak[0].route).toBe(TOPIC_ROUTES[t1.id])
    expect(weakTopics(topics, 1)).toHaveLength(1)
    expect(weakTopics(topics, 1)[0].topic.id).toBe(t1.id)
  })
})

describe('今日复习队列', () => {
  it('包含错题、当天新错题与到期题，不包含未到期题和新题', () => {
    const [q1, q2, q3, q4] = QUESTION_BANK
    const now = 1_000_000
    const entry = (overrides: Partial<ReviewEntry>): ReviewEntry => ({
      streak: 1,
      dueAt: now + 1000,
      correct: 1,
      wrong: 0,
      lastReviewed: now - 1000,
      ...overrides,
    })
    const topics: Record<string, TopicProgress> = {
      [q1.topic]: { answered: 1, correct: 0, wrong: [q1.id] },
    }
    const entries: Record<string, ReviewEntry> = {
      [q2.id]: entry({ streak: 0, dueAt: now + 1000, correct: 0, wrong: 1 }),
      [q3.id]: entry({ streak: 2, dueAt: now, correct: 2 }),
      [q4.id]: entry({ streak: 2, dueAt: now + 1000, correct: 2 }),
    }
    const due = dueReviewItems(topics, entries, now).map((item) => item.q.id)
    expect(due).toEqual(expect.arrayContaining([q1.id, q2.id, q3.id]))
    expect(due).not.toContain(q4.id)
    expect(due).toHaveLength(3)
  })
})
