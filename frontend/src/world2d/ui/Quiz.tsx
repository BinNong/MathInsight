import { useEffect, useRef, useState } from 'react'
import { useWorld2DStore } from '../store'
import { useBackLayer, BACK_PRIORITY } from './back'

const QUIZ_SECONDS = 10

/** 大招「Σ 级数风暴」答题蓄力：答对完美施法，答错/超时威力减半；可随时取消（不施法、不扣灵感） */
export default function Quiz() {
  const quiz = useWorld2DStore((s) => s.quiz)
  const setQuiz = useWorld2DStore((s) => s.setQuiz)
  const [left, setLeft] = useState(QUIZ_SECONDS)
  const [picked, setPicked] = useState<number | null>(null)
  const [cancelled, setCancelled] = useState(false)
  const doneRef = useRef(false)
  const finishRef = useRef<(idx: number) => void>(() => {})

  /** 取消答题：不施法、不扣灵感 */
  const cancelRef = useRef<() => void>(() => {})
  cancelRef.current = () => {
    if (doneRef.current) return
    doneRef.current = true
    setCancelled(true)
    setTimeout(() => {
      quiz?.resolve(false, true)
      setQuiz(null)
    }, 150)
  }
  // ESC = 返回上一步（取消本题）
  useBackLayer(!!quiz, BACK_PRIORITY.quiz, () => cancelRef.current())

  useEffect(() => {
    if (!quiz) return
    setLeft(QUIZ_SECONDS)
    setPicked(null)
    setCancelled(false)
    doneRef.current = false
    finishRef.current = (idx: number) => {
      if (doneRef.current) return
      doneRef.current = true
      setPicked(idx)
      // 稍作停顿展示对错，再关闭并结算
      setTimeout(() => {
        quiz.resolve(idx === quiz.answer)
        setQuiz(null)
      }, 450)
    }
    const t0 = Date.now()
    const timer = setInterval(() => {
      const remain = QUIZ_SECONDS - (Date.now() - t0) / 1000
      setLeft(Math.max(0, remain))
      if (remain <= 0) finishRef.current(-1)
    }, 100)
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') return // 交给全局「返回上一步」
      const n = ['Digit1', 'Digit2', 'Digit3', 'Digit4'].indexOf(e.code)
      if (n >= 0) finishRef.current(n)
    }
    window.addEventListener('keydown', onKey)
    return () => {
      clearInterval(timer)
      window.removeEventListener('keydown', onKey)
    }
  }, [quiz, setQuiz])

  if (!quiz) return null

  return (
    <div className="world2d-quiz-wrap">
      <div className="world2d-quiz">
        <div className="world2d-quiz-head">
          <span className="world2d-quiz-badge">
            {quiz.kind === 'trial' ? '秘境试炼 · 波间顿悟' : 'Σ 级数风暴 · 灵感凝聚'}
          </span>
          <span className={`world2d-quiz-timer${left <= 3 ? ' urgent' : ''}`}>
            {left.toFixed(1)}s
          </span>
          <button
            type="button"
            className="world2d-x"
            aria-label="取消本题"
            title="取消本题（ESC）：不施法、不扣灵感"
            onClick={() => cancelRef.current()}
          >
            ✕
          </button>
        </div>
        <div className="world2d-quiz-timer-track">
          <div
            className="world2d-quiz-timer-fill"
            style={{ width: `${(left / QUIZ_SECONDS) * 100}%` }}
          />
        </div>
        <p className="world2d-quiz-q">{quiz.q}</p>
        <div className="world2d-quiz-options">
          {quiz.options.map((opt, i) => {
            let cls = 'world2d-quiz-opt'
            if (picked !== null && !cancelled) {
              if (i === quiz.answer) cls += ' right'
              else if (i === picked) cls += ' wrong'
            }
            return (
              <button
                key={i}
                className={cls}
                disabled={picked !== null}
                onClick={() => finishRef.current(i)}
              >
                <span className="world2d-quiz-opt-key">{i + 1}</span>
                {opt}
              </button>
            )
          })}
        </div>
        {cancelled ? (
          <p className="world2d-quiz-tip">已取消 · 灵感未消耗</p>
        ) : (
          <p className="world2d-quiz-tip">
            {quiz.kind === 'trial'
              ? '答对：全部恢复并获得顿悟 · 答错/超时：恢复一半生命'
              : '答对：满威力风暴 · 答错/超时：威力减半（按 1-4 快捷作答）'}
            {' · '}
            <button
              type="button"
              className="world2d-inline-btn"
              onClick={() => cancelRef.current()}
            >
              取消本题
            </button>
          </p>
        )}
      </div>
    </div>
  )
}
