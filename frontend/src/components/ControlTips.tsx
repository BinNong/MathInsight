import { ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { findControlTip } from '../data/moduleGuides'

interface ControlTipsProps {
  /** 控件标签关键词 → 悬浮提示 */
  tips?: Record<string, string>
  children: ReactNode
  className?: string
}

interface TipState {
  text: string
  x: number
  y: number
  placement: 'top' | 'bottom'
}

const TIP_MAX_WIDTH = 300

/** 找出控件对应的标签文字 */
function readLabel(target: HTMLElement): string {
  // 按钮没有标签：用按钮自己的文字去匹配
  if (target.tagName === 'BUTTON') return (target.textContent ?? '').trim().slice(0, 24)
  const field = target.closest('.form-group')
  const fieldLabel = field?.querySelector('label')?.textContent
  if (fieldLabel?.trim()) return fieldLabel
  const wrapping = target.closest('label')?.textContent
  if (wrapping?.trim()) return wrapping
  const previous = target.previousElementSibling
  if (
    previous &&
    (previous.tagName === 'LABEL' ||
      (previous.tagName === 'SPAN' &&
        previous.parentElement?.classList.contains('slider-container')))
  ) {
    const text = previous.textContent
    if (text?.trim()) return text
  }
  const aria = target.getAttribute('aria-label')
  if (aria?.trim()) return aria
  // 最后退回所在分区的标题（例如「分布类型」「基础分布」）
  const sectionTitle = target
    .closest('.form-section')
    ?.querySelector('.form-section-title')?.textContent
  return sectionTitle?.trim() ?? ''
}

/**
 * 给控件区加悬浮提示：鼠标停在控件或它的标签上，就显示这个控件是干什么的。
 *
 * 用事件委托实现，而不是去改 16 个实验页的每一处 <label>：
 * 页面只要在引导数据里登记 controlTips，控件就会自动带上提示。
 * 控件没有登记提示时什么都不显示，行为与原来完全一致。
 */
export default function ControlTips({ tips, children, className }: ControlTipsProps) {
  const [tip, setTip] = useState<TipState | null>(null)
  const containerRef = useRef<HTMLDivElement>(null)

  const resolveTip = useCallback(
    (target: HTMLElement): string | undefined => {
      const explicit =
        target.closest('[data-tip]')?.getAttribute('data-tip') ??
        target.previousElementSibling?.getAttribute('data-tip')
      if (explicit) return explicit
      if (!tips) return undefined
      // 标签的写法各页面不统一：.form-group 里的 label、包住控件的 label、
      // 紧挨着的兄弟 label、slider 里的 span、aria-label 都认
      const label = readLabel(target)
      return label ? findControlTip(tips, label) : undefined
    },
    [tips]
  )

  const show = useCallback(
    (target: HTMLElement) => {
      const text = resolveTip(target)
      if (!text) {
        setTip(null)
        return
      }
      const rect = target.getBoundingClientRect()
      const spaceBelow = window.innerHeight - rect.bottom
      const placement = spaceBelow < 96 ? 'top' : 'bottom'
      const x = Math.max(8, Math.min(rect.left, window.innerWidth - TIP_MAX_WIDTH - 8))
      const y = placement === 'bottom' ? rect.bottom + 8 : rect.top - 8
      setTip({ text, x, y, placement })
    },
    [resolveTip]
  )

  const handleOver = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    const control = target.closest('input, select, textarea, button, label, [data-tip]')
    if (control instanceof HTMLElement) show(control)
    else setTip(null)
  }

  const handleFocus = (event: React.FocusEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.matches('input, select, textarea, button, [data-tip]')) show(target)
  }

  // 页面或侧栏滚动时提示会留在旧位置：捕获阶段监听所有滚动，把它收起来
  useEffect(() => {
    if (!tip) return undefined
    const hide = () => setTip(null)
    window.addEventListener('scroll', hide, true)
    return () => window.removeEventListener('scroll', hide, true)
  }, [tip])

  return (
    <div
      ref={containerRef}
      className={className}
      onMouseOver={handleOver}
      onMouseLeave={() => setTip(null)}
      onFocus={handleFocus}
      onBlur={() => setTip(null)}
    >
      {children}
      {tip && (
        <div
          className={`control-tip ${tip.placement}`}
          role="tooltip"
          style={{ left: `${tip.x}px`, top: `${tip.y}px`, maxWidth: `${TIP_MAX_WIDTH}px` }}
        >
          {tip.text}
        </div>
      )}
    </div>
  )
}
