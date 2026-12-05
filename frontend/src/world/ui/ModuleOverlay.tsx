import { useEffect, useRef } from 'react'
import { useWorldStore } from '../store'
import { previousLayerName, requestBack } from './back'

/** 现有 2D 可视化模块的 iframe 浮层：演示流程不离开 3D 世界 */
export default function ModuleOverlay() {
  const overlay = useWorldStore((s) => s.overlay)
  const frameRef = useRef<HTMLIFrameElement>(null)

  useEffect(() => {
    if (!overlay) return
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== 'Escape' || e.defaultPrevented) return
      e.preventDefault()
      requestBack()
    }

    const frame = frameRef.current
    let attached: Window | null = null
    const attach = () => {
      const win = frame?.contentWindow ?? null
      if (attached === win) return
      attached?.removeEventListener('keydown', onKey)
      attached = win
      attached?.addEventListener('keydown', onKey)
    }

    window.addEventListener('keydown', onKey)
    attach()
    frame?.addEventListener('load', attach)
    return () => {
      window.removeEventListener('keydown', onKey)
      frame?.removeEventListener('load', attach)
      attached?.removeEventListener('keydown', onKey)
    }
  }, [overlay])

  if (!overlay) return null

  return (
    <div className="world-overlay" onClick={(e) => e.stopPropagation()}>
      <div className="world-overlay-bar">
        <span className="world-overlay-title">◈ {overlay.title}</span>
        <div className="world-overlay-actions">
          <span className="world-overlay-hint">上一层：{previousLayerName()}</span>
          <button
            className="world-btn primary"
            onClick={requestBack}
            title={`返回${previousLayerName()}`}
          >
            ← 返回上一步（ESC）
          </button>
        </div>
      </div>
      <iframe
        ref={frameRef}
        className="world-overlay-frame"
        src={`/mathinsight${overlay.route}`}
        title={overlay.title}
      />
    </div>
  )
}
