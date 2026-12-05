import { ReactNode, useId, useState } from 'react'

interface HoverTipProps {
  /** 悬浮时显示的说明文字 */
  tip: string
  /** 触发元素的内容，默认是一个问号角标 */
  children?: ReactNode
  className?: string
  /** 无障碍名称，默认用 tip */
  label?: string
}

/**
 * 悬浮提示：鼠标放上去（或键盘聚焦、触屏点击）就显示它是干什么的。
 *
 * 悬停与聚焦用纯 CSS（:hover / :focus-visible），触屏没有悬停，
 * 所以再补一个点击开关；点击一次显示、再点一次或点别处收起。
 */
export default function HoverTip({ tip, children, className = '', label }: HoverTipProps) {
  const tipId = useId()
  const [pinned, setPinned] = useState(false)

  if (!tip) return null

  return (
    <span
      className={`hover-tip ${pinned ? 'pinned' : ''} ${className}`.trim()}
      tabIndex={0}
      role="button"
      aria-describedby={tipId}
      aria-label={label ?? tip}
      onClick={(event) => {
        event.stopPropagation()
        setPinned((current) => !current)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setPinned((current) => !current)
        }
      }}
      onBlur={() => setPinned(false)}
    >
      {children ?? (
        <span className="hover-tip-badge" aria-hidden="true">
          ?
        </span>
      )}
      <span id={tipId} role="tooltip" className="hover-tip-bubble">
        {tip}
      </span>
    </span>
  )
}
