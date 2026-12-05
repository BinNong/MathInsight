import { useEffect } from 'react'
import { useWorldStore } from '../store'
import { previousLayerName, requestBack } from './back'

const LINES = [
  '欢迎来到数学宇宙群岛。我是「数灵」，你的数学向导。',
  '东方是梯度山脉——那里的地面本身就是函数 z = f(x, y)。跟着发光的最速下降流线，走到谷底的光柱吧。',
  '西方是矩阵岛。站上装置按 E 切换矩阵，你会看到整个空间被拉伸、旋转，甚至坍缩成平面（那就是奇异矩阵）。',
  '南方的概率之岛正在下骰子雨。落在地上的每一枚骰子，都会堆成真实的分布直方图。',
  '每座岛上的光环通往对应的交互实验室，随时可以深入探索。祝你在数学宇宙里玩得开心。',
]

/** 「数灵」对话面板：可回看上一句，Esc 退回上一层 */
export default function Dialog() {
  const open = useWorldStore((s) => s.dialogOpen)
  const idx = useWorldStore((s) => s.dialogIndex)
  const setDialogIndex = useWorldStore((s) => s.setDialogIndex)
  const openOverlay = useWorldStore((s) => s.openOverlay)

  useEffect(() => {
    if (!open) return
    const onKey = (e: KeyboardEvent) => {
      if (e.code === 'Escape') {
        e.preventDefault()
        requestBack()
        return
      }
      if (e.code === 'ArrowLeft') {
        e.preventDefault()
        const state = useWorldStore.getState()
        state.setDialogIndex(Math.max(0, state.dialogIndex - 1))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [open])

  if (!open) return null

  // 打开浮层时保留对话层级，返回后可回到当前这句
  const goto = (route: string, title: string) => {
    openOverlay({ route, title })
  }

  const last = idx === LINES.length - 1

  return (
    <div className="world-dialog-wrap" onClick={(e) => e.stopPropagation()}>
      <div className="world-dialog" role="dialog" aria-label="数灵对话">
        <div className="world-dialog-head">
          <div className="world-dialog-name">✦ 数灵 · 数学导师</div>
          <div className="world-dialog-step">
            {idx + 1} / {LINES.length}
          </div>
        </div>
        <p className="world-dialog-text">{LINES[idx]}</p>
        <div className="world-dialog-actions">
          <button
            className="world-btn"
            onClick={() => setDialogIndex(Math.max(0, idx - 1))}
            disabled={idx === 0}
          >
            ← 上一步
          </button>
          {!last ? (
            <button className="world-btn primary" onClick={() => setDialogIndex(idx + 1)}>
              继续 ▾
            </button>
          ) : (
            <>
              <button className="world-btn primary" onClick={requestBack}>
                继续探索
              </button>
              <button className="world-btn" onClick={() => goto('/solver', 'AI 解题导师')}>
                向 AI 解题导师提问
              </button>
              <button className="world-btn" onClick={() => goto('/knowledge-map', '知识星图')}>
                查看知识星图
              </button>
            </>
          )}
        </div>
        <div className="world-dialog-hint">← 键：上一句 · Esc：返回{previousLayerName()}</div>
      </div>
    </div>
  )
}
