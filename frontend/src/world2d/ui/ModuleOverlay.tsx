import { useWorld2DStore } from '../store'
import { useBackLayer, BACK_PRIORITY } from './back'

/** 现有交互实验模块的 iframe 浮层：不离开 2D 世界 */
export default function ModuleOverlay() {
  const overlay = useWorld2DStore((s) => s.overlay)
  const closeOverlay = useWorld2DStore((s) => s.closeOverlay)

  // ESC = 返回上一步（关闭浮层，玩家仍在原来的位置）
  useBackLayer(!!overlay, BACK_PRIORITY.overlay, () => closeOverlay())

  if (!overlay) return null

  return (
    <div className="world-overlay">
      <div className="world-overlay-bar">
        <span className="world-overlay-title">◈ {overlay.title}</span>
        <button className="world-btn primary" onClick={closeOverlay}>
          返回上一步（ESC）
        </button>
      </div>
      <iframe
        className="world-overlay-frame"
        src={`/mathinsight${overlay.route}`}
        title={overlay.title}
      />
    </div>
  )
}
