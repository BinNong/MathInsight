import { useState } from 'react'
import QuestionExplanation, { type RichQuestion } from './QuestionExplanation'

interface Props {
  /** 错题之后推荐的相似题（已按相关度排好序） */
  questions: RichQuestion[]
  /** 作答回调：把结果写进掌握度与复习计划 */
  onAnswered?: (question: RichQuestion, correct: boolean) => void
}

/**
 * 错题巩固：答错后立刻给出同知识点的相似题，可以直接在卡片里作答并看解析。
 *
 * 过去答错只能看一句解析，没有额外的题来验证是否真的弄懂。
 */
export default function SimilarPractice({ questions, onAnswered }: Props) {
  const [picked, setPicked] = useState<Record<string, number>>({})

  if (questions.length === 0) return null

  return (
    <div className="similar-practice">
      <div className="similar-practice-head">
        <strong>巩固练习</strong>
        <span>同知识点的相似题，做完再看解析，确认是真的弄懂了</span>
      </div>

      {questions.map((question) => {
        const choice = picked[question.id]
        const answered = choice !== undefined
        return (
          <div key={question.id} className="similar-practice-card">
            <div className="similar-practice-meta">
              <span className="similar-practice-id">{question.id}</span>
              <span>难度 {question.difficulty}</span>
            </div>
            <p className="similar-practice-text">{question.q}</p>
            <div className="similar-practice-options">
              {question.options.map((option, index) => {
                let cls = 'similar-practice-option'
                if (answered) {
                  if (index === question.answer) cls += ' right'
                  else if (index === choice) cls += ' wrong'
                }
                return (
                  <button
                    key={index}
                    type="button"
                    className={cls}
                    disabled={answered}
                    onClick={() => {
                      setPicked((current) => ({ ...current, [question.id]: index }))
                      onAnswered?.(question, index === question.answer)
                    }}
                  >
                    <span className="similar-practice-key">{index + 1}</span>
                    {option}
                  </button>
                )
              })}
            </div>
            {answered && (
              <div
                className={`similar-practice-feedback ${choice === question.answer ? 'ok' : 'bad'}`}
              >
                <strong>{choice === question.answer ? '回答正确' : '回答有误'}</strong>
                <QuestionExplanation question={question} />
              </div>
            )}
          </div>
        )
      })}
    </div>
  )
}
