import type { CSSProperties } from 'react'
import { useWorldStore } from '../store'
import { WORLD_DESTINATIONS, type WorldDestination } from '../lib/destinations'

/** 开场标题屏：先展示群岛里有什么，再让玩家选一个目的地直接出发 */
export default function Intro() {
  const started = useWorldStore((s) => s.started)

  if (started) return null

  const enter = () => {
    const store = useWorldStore.getState()
    store.setStarted(true)
    store.lockControls?.()
  }

  const enterAt = (dest: WorldDestination) => {
    const store = useWorldStore.getState()
    store.requestTeleport({ x: dest.x, z: dest.z, yaw: dest.yaw })
    store.setStarted(true)
    store.lockControls?.()
  }

  return (
    <div className="world-intro" onClick={(e) => e.stopPropagation()}>
      <div className="world-intro-card world-intro-card--world">
        <div className="world-intro-badge">MathInsight · 3D 数学世界</div>
        <h1 className="world-intro-title">数学宇宙群岛</h1>
        <p className="world-intro-sub">第一人称漫游 · 走进可以行走的数学风景</p>

        <div className="world-intro-facts" aria-label="世界内容概览">
          <span>
            <b>5</b> 座主题浮岛
          </span>
          <span>
            <b>3</b> 个可玩关卡
          </span>
          <span>
            <b>7</b> 个交互实验室传送门
          </span>
        </div>

        <div className="world-intro-levels" role="group" aria-label="选择目的地直接出发">
          {WORLD_DESTINATIONS.map((dest) => (
            <button
              key={dest.id}
              type="button"
              className="world-intro-level"
              style={{ '--lv-color': dest.color } as CSSProperties}
              onClick={() => enterAt(dest)}
            >
              <span className="world-intro-level-icon" aria-hidden="true">
                {dest.icon}
              </span>
              <span className="world-intro-level-copy">
                <strong>{dest.name}</strong>
                <small>{dest.tagline}</small>
                <em>{dest.detail}</em>
              </span>
              <span className="world-intro-level-go">前往 →</span>
            </button>
          ))}
        </div>

        <button className="world-intro-btn" onClick={enter}>
          进入世界，从出生岛出发 →
        </button>

        <div className="world-intro-controls" aria-label="桌面端操作说明">
          <span>WASD / 方向键 移动</span>
          <span>鼠标 / 按住画面拖动 视角</span>
          <span>Shift 冲刺</span>
          <span>空格 跳跃</span>
          <span>E 交互</span>
          <span>Esc 返回上一步</span>
        </div>
        <p className="world-intro-tip">
          即使鼠标锁定不可用也能玩：键盘移动、按住画面拖动转视角。进入后可随时用左上角
          「群岛导航」一键前往任何浮岛，或直接打开 7 个交互实验室。
        </p>
      </div>
    </div>
  )
}
