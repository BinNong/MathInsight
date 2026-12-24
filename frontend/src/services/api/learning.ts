import { client } from './client'

export type LearningEventKind = 'attempt' | 'module_visit'

export interface LearningEventPayload {
  kind: LearningEventKind
  ref_id: string
  topic_id?: string
  correct?: boolean
  source?: string
}

export interface TopicMasteryEntry {
  topic_id: string
  label: string
  answered: number
  correct: number
  accuracy: number
  weighted_accuracy: number
  confidence: number
  score: number
  level: number
  weak: boolean
  last_attempt_at: string | null
}

export interface LearningMastery {
  topics: TopicMasteryEntry[]
  summary: {
    answered: number
    correct: number
    accuracy: number | null
    topics_practiced: number
    weak_topic_ids: string[]
    half_life_days: number
  }
  generated_at: string
}

export interface AdaptiveQuestion {
  id: string
  topic: string
  difficulty: 1 | 2 | 3
  q: string
  options: string[]
  answer: number
  explain: string
  steps?: string[]
  keyIdea?: string
  pitfall?: string
  related?: string[]
  formula?: string
}

export interface AdaptiveFocusTopic {
  topic_id: string
  label: string
  score: number
  status: 'new' | 'weak' | 'steady'
}

export interface AdaptivePracticeItem {
  id: string
  topic: string
  topic_label: string
  difficulty: number
  expected_accuracy: number
  reason: string
  question: AdaptiveQuestion
}

export interface AdaptivePractice {
  target_accuracy: number
  target_band: number[]
  limit: number
  offset: number
  focus_topics: AdaptiveFocusTopic[]
  items: AdaptivePracticeItem[]
  generated_at: string
  /** 未登录或接口不可用时由本地掌握度生成的选题 */
  source?: 'local'
}

export const learningApi = {
  async recordEvents(events: LearningEventPayload[]): Promise<{ stored: number }> {
    const response = await client.post('/learning/events', { events })
    return response.data.data
  },

  async getMastery(): Promise<LearningMastery> {
    const response = await client.get('/learning/mastery')
    return response.data.data
  },

  async getAdaptive(
    params: {
      limit?: number
      target?: number
      offset?: number
    } = {}
  ): Promise<AdaptivePractice> {
    const response = await client.get('/learning/adaptive', { params })
    return response.data.data
  },
}
