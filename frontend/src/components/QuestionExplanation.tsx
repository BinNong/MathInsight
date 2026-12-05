import type { BankQuestion } from '../world2d/data/questions'

/**
 * 题库题：除基础字段外，还带可选的讲解字段
 * （steps / keyIdea / pitfall / related / formula，由后端题库 JSON 同步而来）。
 */
export type RichQuestion = BankQuestion

interface Props {
  question: RichQuestion
}

/**
 * 题目解析：结论 → 思路 → 公式 → 分步过程 → 易错点。
 *
 * 过去只有一句 explain，学生看完还是不知道「为什么这一步这样做」，
 * 只能自己去问 AI。现在把题库里已有的分步解析完整展示出来。
 */
export default function QuestionExplanation({ question }: Props) {
  const steps = question.steps ?? []
  const hasDetail = steps.length > 0 || Boolean(question.keyIdea) || Boolean(question.pitfall)

  return (
    <div className="question-explanation">
      <p className="question-explanation-conclusion">{question.explain}</p>

      {question.keyIdea && (
        <p className="question-explanation-key">
          <strong>思路：</strong>
          {question.keyIdea}
        </p>
      )}

      {question.formula && (
        <p className="question-explanation-formula">
          <strong>用到的公式：</strong>
          {question.formula}
        </p>
      )}

      {steps.length > 0 && (
        <div className="question-explanation-steps-wrap">
          <strong>解题过程：</strong>
          <ol className="question-explanation-steps">
            {steps.map((step, index) => (
              <li key={index}>{step}</li>
            ))}
          </ol>
        </div>
      )}

      {question.pitfall && (
        <p className="question-explanation-pitfall">
          <strong>易错点：</strong>
          {question.pitfall}
        </p>
      )}

      {!hasDetail && (
        <p className="question-explanation-hint">
          这道题只有结论解析。想看完整推导，可以点下面的「让 AI 讲解这道题」。
        </p>
      )}
    </div>
  )
}
