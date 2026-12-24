import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import PageHeader from '../components/PageHeader'
import QuestionExplanation, { type RichQuestion } from '../components/QuestionExplanation'
import SimilarPractice from '../components/SimilarPractice'
import { MASTERY_LABEL, useMasteryStore } from '../world2d/store'
import {
  QUESTION_BANK,
  TOPICS,
  relatedQuestions,
  type BankQuestion,
} from '../world2d/data/questions'
import { formatDueAt, useReviewStore } from '../stores/reviewStore'
import { useStudyLogStore } from '../stores/studyLogStore'
import {
  TOPIC_EXTRA_ROUTES,
  TOPIC_ROUTES,
  adaptiveLocalQuestions,
  dueReviewItems,
  topicMastery,
  useMasteryTopics,
  type ConceptMastery,
} from '../services/learning'
import { recordAttemptEvent } from '../services/learningEvents'
import { useAuthStore } from '../stores/authStore'
import { learningApi, type AdaptivePractice } from '../services/api/learning'
import './PracticePage.css'

const DIFFICULTY_LABEL = ['', '基础', '进阶', '挑战']

const SUBJECT_GROUPS = [
  { id: 'foundation', name: '预备知识', halls: ['foundation'] },
  {
    id: 'calculus',
    name: '微积分',
    halls: ['limit', 'derivative', 'integral', 'calculus-advanced'],
  },
  { id: 'linear-algebra', name: '线性代数', halls: ['linear-algebra'] },
  { id: 'probability', name: '概率统计', halls: ['probability'] },
] as const

type PracticeMode = 'normal' | 'review' | 'adaptive'

interface PracticeEntry {
  q: BankQuestion
  topicId: string
  reason?: string
  expectedAccuracy?: number
}

export default function PracticePage() {
  const navigate = useNavigate()
  const [params, setParams] = useSearchParams()
  const rawMode = params.get('mode')
  const mode: PracticeMode =
    rawMode === 'review' ? 'review' : rawMode === 'adaptive' ? 'adaptive' : 'normal'
  const topicId = params.get('topic') || TOPICS[0].id
  const topics = useMasteryTopics()
  const record = useMasteryStore((s) => s.record)
  const reviewEntries = useReviewStore((s) => s.entries)
  const reviewRecord = useReviewStore((s) => s.record)
  const logAnswer = useStudyLogStore((s) => s.record)

  const [currentId, setCurrentId] = useState<string | null>(null)
  const [picked, setPicked] = useState<number | null>(null)
  // 答过的题冻结显示：复习模式下答对会立刻移出队列，避免反馈跳到别的题
  const [answered, setAnswered] = useState<PracticeEntry | null>(null)
  const [session, setSession] = useState({ answered: 0, correct: 0 })
  const [adaptive, setAdaptive] = useState<AdaptivePractice | null>(null)
  const [adaptiveLoading, setAdaptiveLoading] = useState(false)
  const [adaptiveOffset, setAdaptiveOffset] = useState(0)
  const token = useAuthStore((s) => s.token)

  const topic = TOPICS.find((t) => t.id === topicId) || TOPICS[0]

  // 复习模式：错题 + 已作答且到期题，跨全部知识点
  const reviewQueue = useMemo(() => dueReviewItems(topics, reviewEntries), [topics, reviewEntries])

  useEffect(() => {
    if (mode !== 'adaptive') return
    let cancelled = false
    setAdaptiveLoading(true)
    const loadAdaptive = async () => {
      try {
        if (!token) throw new Error('offline')
        const data = await learningApi.getAdaptive({
          limit: 10,
          target: 0.8,
          offset: adaptiveOffset,
        })
        if (cancelled) return
        setAdaptive(data)
        setCurrentId(null)
        setPicked(null)
        setAnswered(null)
        return
      } catch {
        // 未登录或接口不可用时，回退到本地掌握度选题
      }
      if (cancelled) return
      const local = adaptiveLocalQuestions(
        useMasteryStore.getState().topics,
        useReviewStore.getState().entries,
        10,
        0.8,
        adaptiveOffset
      )
      setAdaptive({
        target_accuracy: 0.8,
        target_band: [0.75, 0.85],
        limit: 10,
        offset: adaptiveOffset,
        focus_topics: [],
        items: local.map((item) => ({
          id: item.q.id,
          topic: item.topicId,
          topic_label: TOPICS.find((t) => t.id === item.topicId)?.name ?? item.topicId,
          difficulty: item.q.difficulty,
          expected_accuracy: item.expectedAccuracy,
          reason: item.reason,
          question: item.q,
        })),
        generated_at: new Date().toISOString(),
        source: 'local',
      })
      setCurrentId(null)
      setPicked(null)
      setAnswered(null)
    }
    void loadAdaptive().finally(() => {
      if (!cancelled) setAdaptiveLoading(false)
    })
    return () => {
      cancelled = true
    }
  }, [mode, adaptiveOffset, token])

  const questions: PracticeEntry[] = useMemo(() => {
    if (mode === 'review') return reviewQueue.map(({ q, topicId }) => ({ q, topicId }))
    if (mode === 'adaptive') {
      return (adaptive?.items ?? []).map((item) => ({
        q: item.question as BankQuestion,
        topicId: item.topic,
        reason: item.reason,
        expectedAccuracy: item.expected_accuracy,
      }))
    }
    return QUESTION_BANK.filter((q) => q.topic === topic.id).map((q) => ({
      q,
      topicId: q.topic,
    }))
  }, [mode, reviewQueue, topic.id, adaptive])
  const queueCurrent = questions.find((it) => it.q.id === currentId) || questions[0]
  // 答题后冻结题目，防止复习模式下该题移出队列导致反馈错位
  const current = picked !== null && answered ? answered : queueCurrent
  const mastery: ConceptMastery = topicMastery(topic.id, topics)
  const jumpRef = useRef<HTMLInputElement>(null)

  const selectTopic = (id: string) => {
    const next = new URLSearchParams(params)
    next.set('topic', id)
    next.delete('mode')
    setParams(next)
    setCurrentId(null)
    setPicked(null)
    setAnswered(null)
    setSession({ answered: 0, correct: 0 })
  }

  const switchMode = (nextMode: PracticeMode) => {
    const next = new URLSearchParams(params)
    if (nextMode === 'review') next.set('mode', 'review')
    else if (nextMode === 'adaptive') next.set('mode', 'adaptive')
    else next.delete('mode')
    setParams(next)
    setCurrentId(null)
    setPicked(null)
    setAnswered(null)
    setSession({ answered: 0, correct: 0 })
  }

  const refreshAdaptive = () => {
    setCurrentId(null)
    setPicked(null)
    setAnswered(null)
    setAdaptiveOffset((value) => value + 1)
  }

  const answer = (index: number) => {
    if (picked !== null || !current) return
    const correct = index === current.q.answer
    record(current.topicId, current.q.id, correct, 0)
    recordAttemptEvent(
      current.topicId,
      current.q.id,
      correct,
      mode === 'review' ? 'review' : mode === 'adaptive' ? 'adaptive' : 'practice'
    )
    reviewRecord(current.q.id, correct)
    logAnswer(correct)
    setAnswered(current)
    setPicked(index)
    setSession((s) => ({ answered: s.answered + 1, correct: s.correct + (correct ? 1 : 0) }))
  }

  const next = () => {
    if (!current || questions.length === 0) return
    const idx = questions.findIndex((it) => it.q.id === current.q.id)
    const nextItem = questions[(idx + 1) % questions.length]
    setCurrentId(nextItem?.q.id ?? null)
    setPicked(null)
    setAnswered(null)
  }

  const handleJump = (event: FormEvent) => {
    event.preventDefault()
    const value = jumpRef.current?.value.trim().toLowerCase() || ''
    const found = questions.find((it) => it.q.id === value)
    if (found) {
      setCurrentId(found.q.id)
      setPicked(null)
      setAnswered(null)
    }
  }

  const totalQuestions = QUESTION_BANK.length

  // 答错后的巩固题：优先用题库标注的相似题，其次取同知识点里其它题
  const similarQuestions = useMemo(() => {
    if (!current || picked === null || picked === current.q.answer) return []
    return relatedQuestions(current.q, 3)
  }, [current, picked])

  /** 把一道题交给 AI 解题助手讲解（本地引擎也能解，不需要额外配置） */
  const askAi = (question: BankQuestion) => {
    navigate('/solver', {
      state: { problem: `请讲解这道题，并说明每一步为什么这样做：${question.q}` },
    })
  }
  const reviewDue = reviewQueue.length
  const targetLow = Math.round((adaptive?.target_band[0] ?? 0.75) * 100)
  const targetHigh = Math.round((adaptive?.target_band[1] ?? 0.85) * 100)
  const wrongCount = useMemo(
    () => Object.values(topics).reduce((sum, p) => sum + p.wrong.length, 0),
    [topics]
  )

  return (
    <div className="practice-page">
      <PageHeader backTo="/" backLabel="返回学习工作台" title="题库练习" />

      <p className="practice-lead">
        {totalQuestions}{' '}
        道结构化题目，覆盖微积分、线性代数与概率统计。答题结果写入掌握度并云端同步；错题会自动进入复习队列，按间隔重复安排下次复习。
      </p>

      <div className="practice-mode-switch" role="tablist" aria-label="练习模式">
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'normal'}
          className={`practice-mode-btn${mode === 'normal' ? ' active' : ''}`}
          onClick={() => switchMode('normal')}
        >
          知识点练习
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'adaptive'}
          className={`practice-mode-btn${mode === 'adaptive' ? ' active' : ''}`}
          onClick={() => switchMode('adaptive')}
        >
          自适应练习
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={mode === 'review'}
          className={`practice-mode-btn${mode === 'review' ? ' active' : ''}`}
          onClick={() => switchMode('review')}
        >
          错题复习 {reviewDue > 0 && <span className="practice-mode-badge">{reviewDue}</span>}
        </button>
      </div>

      {mode === 'adaptive' ? (
        <div className="practice-adaptive-hint">
          <p>
            {`按你的掌握度与题目难度动态组题，目标正确率 ${targetLow}%–${targetHigh}%`}
            {adaptive && adaptive.focus_topics.length > 0 && (
              <> · 重点：{adaptive.focus_topics.map((topic) => topic.label).join('、')}</>
            )}
            {adaptive?.source === 'local' && <> · 离线模式（基于本机记录）</>}
          </p>
          <button
            type="button"
            className="practice-adaptive-refresh"
            onClick={refreshAdaptive}
            disabled={adaptiveLoading}
          >
            {adaptiveLoading ? '正在选题…' : '换一组题'}
          </button>
        </div>
      ) : mode === 'normal' ? (
        <div className="practice-topics" role="tablist" aria-label="知识点">
          {SUBJECT_GROUPS.map((group) => (
            <div className="practice-topic-group" key={group.id}>
              <span className="practice-hall-name">{group.name}</span>
              {TOPICS.filter((t) => group.halls.includes(t.hall as never)).map((t) => {
                const m = topicMastery(t.id, topics)
                return (
                  <button
                    key={t.id}
                    type="button"
                    role="tab"
                    aria-selected={t.id === topic.id}
                    className={`practice-topic${t.id === topic.id ? ' active' : ''}`}
                    onClick={() => selectTopic(t.id)}
                  >
                    {t.name}
                    <span className={`practice-topic-lv lv${m.level}`}>
                      {MASTERY_LABEL[m.level]}
                    </span>
                  </button>
                )
              })}
            </div>
          ))}
        </div>
      ) : (
        <p className="practice-review-hint">
          以下是你的错题与到期复习题（共 {reviewDue}{' '}
          道），按间隔重复算法安排。答对后间隔逐次拉长，答错则当天重新排队。
        </p>
      )}

      <div className="practice-layout">
        <section className="practice-card">
          <div className="practice-card-head">
            <div>
              <h2>
                {mode === 'review' ? '错题复习' : mode === 'adaptive' ? '自适应练习' : topic.name}
              </h2>
              <p>
                {mode === 'review'
                  ? '温故而知新，把错题变成真正掌握的知识'
                  : mode === 'adaptive'
                    ? '把每次练习放在最需要的知识点与难度上'
                    : topic.desc}
              </p>
              {mode === 'normal' && (TOPIC_ROUTES[topic.id] || TOPIC_EXTRA_ROUTES[topic.id]) && (
                <div className="practice-viz-links">
                  {TOPIC_ROUTES[topic.id] && (
                    <Link className="btn btn-ghost btn-sm" to={TOPIC_ROUTES[topic.id]}>
                      去看「{topic.name}」的可视化 →
                    </Link>
                  )}
                  {(TOPIC_EXTRA_ROUTES[topic.id] ?? []).map((extra) => (
                    <Link key={extra.route} className="btn btn-ghost btn-sm" to={extra.route}>
                      去看「{extra.label}」的可视化 →
                    </Link>
                  ))}
                </div>
              )}
            </div>
            <div className="practice-mastery">
              <span>
                {mode === 'review' ? '待复习' : mode === 'adaptive' ? '目标正确率' : '掌握度'}
              </span>
              <strong>
                {mode === 'review'
                  ? `${reviewDue} 题`
                  : mode === 'adaptive'
                    ? `${Math.round((adaptive?.target_accuracy ?? 0.8) * 100)}%`
                    : MASTERY_LABEL[mastery.level]}
              </strong>
              <small>
                {mode === 'review'
                  ? `累计错题 ${wrongCount} 道`
                  : mode === 'adaptive'
                    ? `共 ${questions.length} 题${adaptive?.source === 'local' ? ' · 本地' : ''}`
                    : `${mastery.correct}/${mastery.answered} 正确 · ${mastery.wrong} 道错题`}
              </small>
            </div>
          </div>

          {current ? (
            <>
              <div className="practice-q-meta">
                <span className="practice-q-id">{current.q.id}</span>
                <span>难度 {DIFFICULTY_LABEL[current.q.difficulty]}</span>
                {mode === 'adaptive' && current.reason && (
                  <span className="practice-q-reason">{current.reason}</span>
                )}
                {mode === 'adaptive' && current.expectedAccuracy !== undefined && (
                  <span>预计正确率 {Math.round(current.expectedAccuracy * 100)}%</span>
                )}
                <span>
                  {mode !== 'normal' ? TOPICS.find((t) => t.id === current.topicId)?.name : ''}
                </span>
                <span>
                  第 {questions.findIndex((it) => it.q.id === current.q.id) + 1} /{' '}
                  {questions.length} 题
                </span>
                <form className="practice-jump" onSubmit={handleJump}>
                  <input ref={jumpRef} name="jump" placeholder="跳到题号" aria-label="跳转到题目" />
                  <button type="submit">跳转</button>
                </form>
              </div>

              <p className="practice-q-text">{current.q.q}</p>

              <div className="practice-options">
                {current.q.options.map((opt, i) => {
                  let cls = 'practice-option'
                  if (picked !== null) {
                    if (i === current.q.answer) cls += ' right'
                    else if (i === picked) cls += ' wrong'
                  }
                  return (
                    <button
                      key={i}
                      type="button"
                      className={cls}
                      disabled={picked !== null}
                      onClick={() => answer(i)}
                    >
                      <span className="practice-option-key">{i + 1}</span>
                      {opt}
                    </button>
                  )
                })}
              </div>

              {picked !== null && (
                <div
                  className={`practice-feedback ${picked === current.q.answer ? 'ok' : 'bad'}`}
                  role="status"
                >
                  <strong>{picked === current.q.answer ? '回答正确' : '回答有误'}</strong>
                  <QuestionExplanation question={current.q as RichQuestion} />
                  {picked === current.q.answer && (
                    <p className="practice-next-due">
                      下次复习：{formatDueAt(reviewEntries[current.q.id]?.dueAt ?? Date.now())}
                    </p>
                  )}
                  {picked !== current.q.answer && (
                    <SimilarPractice
                      questions={similarQuestions}
                      onAnswered={(question, correct) => {
                        record(question.topic, question.id, correct, 0)
                        recordAttemptEvent(question.topic, question.id, correct, 'similar')
                        reviewRecord(question.id, correct)
                        logAnswer(correct)
                      }}
                    />
                  )}
                  <div className="practice-feedback-actions">
                    {picked !== current.q.answer && TOPIC_ROUTES[current.topicId] && (
                      <Link className="btn btn-ghost btn-sm" to={TOPIC_ROUTES[current.topicId]}>
                        回到可视化补一补 →
                      </Link>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      onClick={() => askAi(current.q)}
                    >
                      让 AI 讲解这道题
                    </button>
                    <button type="button" className="practice-next" onClick={next}>
                      下一题 →
                    </button>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="practice-empty">
              <p>
                {mode === 'review'
                  ? '太棒了，当前没有需要复习的题目！'
                  : mode === 'adaptive'
                    ? adaptiveLoading
                      ? '正在根据你的掌握度生成自适应练习…'
                      : '暂时没有可推荐的题目，先去做知识点练习吧。'
                    : '这个知识点暂时没有题目。'}
              </p>
              {mode !== 'normal' && !adaptiveLoading && (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => switchMode('normal')}
                >
                  去做知识点练习
                </button>
              )}
            </div>
          )}
        </section>

        <aside className="practice-side">
          <div className="practice-side-card">
            <h3>本次练习</h3>
            <p className="practice-session">
              已答 <strong>{session.answered}</strong> 题 · 正确 <strong>{session.correct}</strong>{' '}
              题
            </p>
            {session.answered > 0 && (
              <p className="practice-session-rate">
                正确率 {Math.round((session.correct / session.answered) * 100)}%
              </p>
            )}
          </div>
          <div className="practice-side-card">
            <h3>
              {mode === 'review' ? '复习队列' : mode === 'adaptive' ? '推荐题目' : '题目列表'}
            </h3>
            <div className="practice-q-list">
              {questions.map(({ q, reason }) => {
                const wrong = Object.values(topics).some((p) => p.wrong.includes(q.id))
                const active = q.id === current?.q.id
                const entry = reviewEntries[q.id]
                return (
                  <button
                    key={q.id}
                    type="button"
                    className={`practice-q-link${active ? ' active' : ''}${wrong ? ' wrong' : ''}`}
                    onClick={() => {
                      setCurrentId(q.id)
                      setPicked(null)
                      setAnswered(null)
                    }}
                  >
                    <span>{q.id}</span>
                    <small>
                      {mode === 'adaptive' && reason
                        ? reason
                        : entry
                          ? `Lv${entry.streak} · ${formatDueAt(entry.dueAt)}`
                          : `难度 ${q.difficulty}`}
                    </small>
                  </button>
                )
              })}
            </div>
          </div>
          <p className="practice-note">答题记录与复习计划已云端同步，换设备也能继续学习。</p>
        </aside>
      </div>
    </div>
  )
}
