import { useEffect, useState } from 'react'
import { playerStats, useWorldStore } from '../store'
import { WORLD_DESTINATIONS, WORLD_PORTALS } from '../lib/destinations'

/** 游戏 HUD：准星、目标、交互提示、梯度读数、通关横幅与「群岛导航」 */
export default function Hud() {
  const started = useWorldStore((s) => s.started)
  const overlay = useWorldStore((s) => s.overlay)
  const dialogOpen = useWorldStore((s) => s.dialogOpen)
  const prompt = useWorldStore((s) => s.prompt)
  const objective = useWorldStore((s) => s.objective)
  const controlHint = useWorldStore((s) => s.controlHint)
  const goalReached = useWorldStore((s) => s.goalReached)
  const [stats, setStats] = useState({ onMountain: false, height: 0, gradMag: 0 })
  const [locked, setLocked] = useState(false)
  const [navOpen, setNavOpen] = useState(false)

  useEffect(() => {
    const id = setInterval(() => {
      setStats({
        onMountain: playerStats.onMountain,
        height: playerStats.height,
        gradMag: playerStats.gradMag,
      })
    }, 150)
    return () => clearInterval(id)
  }, [])

  useEffect(() => {
    const update = () => setLocked(document.pointerLockElement != null)
    update()
    document.addEventListener('pointerlockchange', update)
    return () => document.removeEventListener('pointerlockchange', update)
  }, [])

  useEffect(() => {
    if (overlay || dialogOpen) setNavOpen(false)
  }, [overlay, dialogOpen])

  if (!started || overlay || dialogOpen) return null

  const teleportTo = (x: number, z: number, yaw: number) => {
    useWorldStore.getState().requestTeleport({ x, z, yaw })
    setNavOpen(false)
  }

  return (
    <div className="world-hud">
      <div className="world-crosshair">+</div>
      <div className="world-objective">{objective}</div>
      {controlHint && !locked && (
        <div className="world-control-hint" role="status">
          {controlHint}
        </div>
      )}

      <div className="world-nav">
        <button
          type="button"
          className="world-nav-toggle"
          aria-expanded={navOpen}
          aria-controls="world-nav-panel"
          onClick={() => setNavOpen((open) => !open)}
        >
          {navOpen ? '✕ 收起导航' : '🧭 群岛导航'}
        </button>
        {navOpen && (
          <div id="world-nav-panel" className="world-nav-panel">
            <p className="world-nav-heading">一键前往浮岛</p>
            <div className="world-nav-list">
              {WORLD_DESTINATIONS.map((dest) => (
                <button
                  key={dest.id}
                  type="button"
                  className="world-nav-item"
                  onClick={() => teleportTo(dest.x, dest.z, dest.yaw)}
                >
                  <span className="world-nav-icon" style={{ color: dest.color }} aria-hidden="true">
                    {dest.icon}
                  </span>
                  <span className="world-nav-copy">
                    <strong>{dest.name}</strong>
                    <small>{dest.tagline}</small>
                  </span>
                </button>
              ))}
            </div>
            <p className="world-nav-heading">直接打开实验室</p>
            <div className="world-nav-labs">
              {WORLD_PORTALS.map((portal) => (
                <button
                  key={portal.route}
                  type="button"
                  className="world-nav-lab"
                  style={{ borderColor: `${portal.color}88`, color: portal.color }}
                  onClick={() => {
                    useWorldStore.getState().openOverlay({
                      route: portal.route,
                      title: portal.title,
                    })
                    setNavOpen(false)
                  }}
                >
                  {portal.title.replace(/实验室$/, '')}
                </button>
              ))}
            </div>
            <p className="world-nav-tip">也可以走近发光光环自动进入实验室；Esc 随时返回上一步。</p>
          </div>
        )}
      </div>

      {prompt && <div className="world-prompt">{prompt}</div>}
      {stats.onMountain && (
        <div className="world-stats">
          <div>f(x, y) = {stats.height.toFixed(2)}</div>
          <div>|∇f| = {stats.gradMag.toFixed(2)}</div>
        </div>
      )}
      {goalReached && <div className="world-banner">🏆 梯度山脉 · 已通关</div>}
      <div className="world-hint">
        {locked
          ? 'WASD 移动 · 鼠标视角 · Shift 冲刺 · 空格跳跃 · E 交互 · Esc 释放鼠标'
          : 'WASD / 方向键移动 · 按住画面拖动转视角 · Shift 冲刺 · 空格跳跃 · E 交互 · Esc 返回上一步'}
      </div>
    </div>
  )
}
