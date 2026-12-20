import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Link } from 'react-router-dom'
import { startGame, type GameHandle } from './engine/loop'
import { hasOpenLayer, subscribeBack, requestBack, useBackLayer, BACK_PRIORITY } from './ui/back'
import { useWorld2DStore } from './store'
import Intro from './ui/Intro'
import Hud from './ui/Hud'
import Dialog from './ui/Dialog'
import Quiz from './ui/Quiz'
import Training from './ui/Training'
import Codex from './ui/Codex'
import ModuleOverlay from './ui/ModuleOverlay'
import './world2d.css'

export default function World2DPage() {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [attempt, setAttempt] = useState(0)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  // 是否有浮层 / 答题 / 对话 / 室内场景：此时顶部链接只做「返回上一步」
  const hasLayer = useSyncExternalStore(subscribeBack, hasOpenLayer, () => false)
  const started = useWorld2DStore((s) => s.started)
  const scene = useWorld2DStore((s) => s.scene)
  // 在修炼馆 / 秘境里按 ESC 或顶部链接，先回到小镇（而不是直接退出整个世界）
  useBackLayer(scene !== 'outdoor', BACK_PRIORITY.scene, () => {
    window.dispatchEvent(new Event('mathinsight:leave-hall'))
  })

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let handle: GameHandle | null = null
    let cancelled = false
    const win = window as unknown as { __world2d?: GameHandle }
    setLoading(true)
    setError(null)

    startGame(canvas)
      .then((game) => {
        if (cancelled) {
          game.stop()
          return
        }
        handle = game
        if (import.meta.env.DEV) win.__world2d = game
      })
      .catch(() => {
        if (!cancelled) setError('游戏素材加载失败，请检查网络后重试。')
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })

    return () => {
      cancelled = true
      if (handle && win.__world2d === handle) delete win.__world2d
      handle?.stop()
    }
  }, [attempt])

  return (
    <div className="world-root world2d-root">
      <canvas ref={canvasRef} className="world2d-canvas" aria-label="微积分大陆游戏画布" />
      <Link
        to="/"
        className={`world2d-home-link${started ? '' : ' is-intro'}`}
        title={hasLayer ? '先返回上一步' : '离开小镇，回到学习工作台'}
        onClick={(e) => {
          // 有浮层 / 答题 / 对话时：先执行「返回上一步」，只有最外层才允许离开小镇
          if (hasLayer) {
            e.preventDefault()
            requestBack()
          }
        }}
      >
        {hasLayer ? '← 返回上一步' : '← 学习工作台'}
      </Link>
      {loading && (
        <div className="world2d-load-status" role="status">
          正在准备数学小镇…
        </div>
      )}
      {error && (
        <div className="world2d-load-error" role="alert">
          <strong>暂时无法进入数学小镇</strong>
          <p>{error}</p>
          <div>
            <button
              type="button"
              className="world-btn primary"
              onClick={() => setAttempt((n) => n + 1)}
            >
              重新加载
            </button>
            <Link to="/" className="world-btn">
              返回首页
            </Link>
          </div>
        </div>
      )}
      <Hud />
      <Intro />
      <Dialog />
      <Quiz />
      <Training />
      <Codex />
      <ModuleOverlay />
    </div>
  )
}
