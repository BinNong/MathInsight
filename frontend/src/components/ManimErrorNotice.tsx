import { explainManimError } from '../utils/manimErrors'

interface ManimErrorNoticeProps {
  /** 后端 / 网络返回的原始报错 */
  error: string | null | undefined
}

/**
 * Manim 失败提示：默认只显示「发生了什么 + 怎么办」，
 * 原始报错折叠在「技术细节」里，不再整段印在界面上。
 */
export default function ManimErrorNotice({ error }: ManimErrorNoticeProps) {
  if (!error) return null
  const { title, advice, detail } = explainManimError(error)

  return (
    <div className="manim-error" role="alert">
      <strong className="manim-error-title">{title}</strong>
      <p className="manim-error-advice">{advice}</p>
      {detail && (
        <details className="manim-error-detail">
          <summary>查看技术细节</summary>
          <pre>{detail}</pre>
        </details>
      )}
    </div>
  )
}
