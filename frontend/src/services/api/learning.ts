import { client } from './client'

export type LearningEventKind = 'attempt' | 'module_visit'

export interface LearningEventPayload {
  kind: LearningEventKind
  ref_id: string
  topic_id?: string
  correct?: boolean
  source?: string
}

export const learningApi = {
  async recordEvents(events: LearningEventPayload[]): Promise<{ stored: number }> {
    const response = await client.post('/learning/events', { events })
    return response.data.data
  },
}
