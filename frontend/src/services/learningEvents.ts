import { useAuthStore } from '../stores/authStore'
import { learningApi } from './api/learning'

/** 记录一次逐题作答事件（fire-and-forget，失败静默忽略，不影响答题流程） */
export function recordAttemptEvent(
  topicId: string,
  questionId: string,
  correct: boolean,
  source = 'practice'
): void {
  if (!useAuthStore.getState().token) return
  void learningApi
    .recordEvents([{ kind: 'attempt', topic_id: topicId, ref_id: questionId, correct, source }])
    .catch(() => {
      // 埋点失败静默忽略，不打断学习流程
    })
}
