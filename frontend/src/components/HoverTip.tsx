import { ReactNode, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'

interface HoverTipProps {
  /** 悬浮时显示的说明文字 */
  tip: string
  /** 触发元素的内容，默认是一个问号角标 */
  children?: ReactNode
  className?: string
  /** 无障碍名称，默认用 tip */
  label?: string
}

const MAX_WIDTH = 320
const MARGIN = 12

/**
 * 悬浮提示：鼠标放上去（或键盘聚焦、触屏点击）就显示它是干什么的。
 *
 * 提示气泡用 position: fixed 定位、且只在打开时才渲染：
 * 早先用「绝对定位 + visibility: hidden」实现，隐藏的气泡仍然参与布局，
 * 在窄屏上会把文档撑宽，出现横向滚动条。
 */
export default function HoverTip({ tip, children, className = '', label }: HoverTipProps) {
  const tipId = useId()
  const triggerRef = useRef<HTMLSpanElement>(null)
  const pointerTypeRef = useRef<string>('mouse')
  const [open, setOpen] = useState(false)
  const [coords, setCoords] = useState<{ left: number; top: number; width: number } | null>(null)

  const place = useCallback(() => {
    const el = triggerRef.current
    if (!el) return
    const rect = el.getBoundingClientRect()
    const width = Math.min(MAX_WIDTH, window.innerWidth - MARGIN * 2)
    const left = Math.max(
      MARGIN,
      Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - MARGIN)
    )
    setCoords({ left, top: rect.top - 8, width })
  }, [])

  useLayoutEffect(() => {
    if (open) place()
  }, [open, place])

  useEffect(() => {
    if (!open) return undefined
    const onChange = () => place()
    window.addEventListener('scroll', onChange, true)
    window.addEventListener('resize', onChange)
    return () => {
      window.removeEventListener('scroll', onChange, true)
      window.removeEventListener('resize', onChange)
    }
  }, [open, place])

  if (!tip) return null

  return (
    <span
      ref={triggerRef}
      className={`hover-tip ${open ? 'open' : ''} ${className}`.trim()}
      tabIndex={0}
      role="button"
      aria-describedby={open ? tipId : undefined}
      aria-label={label ?? tip}
      onPointerEnter={(event) => {
        pointerTypeRef.current = event.pointerType
        if (event.pointerType === 'mouse') setOpen(true)
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === 'mouse') setOpen(false)
      }}
      onFocus={() => setOpen(true)}
      onBlur={() => setOpen(false)}
      onClick={(event) => {
        event.stopPropagation()
        // 鼠标悬停已经打开提示，鼠标点击不再切换；触屏点击才做开关
        if (pointerTypeRef.current !== 'mouse') setOpen((current) => !current)
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault()
          setOpen((current) => !current)
        }
      }}
    >
      {children ?? (
        <span className="hover-tip-badge" aria-hidden="true">
          ?
        </span>
      )}
      {open && coords && (
        <span
          id={tipId}
          role="tooltip"
          className="hover-tip-bubble"
          style={{ left: `${coords.left}px`, top: `${coords.top}px`, width: `${coords.width}px` }}
        >
          {tip}
        </span>
      )}
    </span>
  )
}
