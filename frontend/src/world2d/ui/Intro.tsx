import { useWorld2DStore } from '../store'
import { useEasyStore } from '../settings'

/** 开场标题屏：三步上手（大白话）+ 玩法选择 + 可展开的完整按键（老玩家） */
export default function Intro() {
  const started = useWorld2DStore((s) => s.started)
  const setStarted = useWorld2DStore((s) => s.setStarted)
  const easy = useEasyStore((s) => s.easy)
  const setEasy = useEasyStore((s) => s.setEasy)

  if (started) return null

  return (
    <div className="world-intro">
      <div className="world-intro-card world-intro-card-guide">
        <div className="world-intro-badge">MathInsight</div>
        <h1 className="world-intro-title">微积分大陆</h1>
        <p className="world-intro-sub">走进三间修炼馆答题精进微积分，用数学咒术击退混沌兽</p>

        <ol className="world-intro-steps">
          <li>
            <b>点一下地面</b>
            <span>角色会自己走过去（键盘 WASD / 方向键也一样能用）</span>
          </li>
          <li>
            <b>走到门口或导师跟前</b>
            <span>屏幕下方会出现一个大按钮，点它就能进门 / 对话</span>
          </li>
          <li>
            <b>答完题</b>
            <span>点「下一步」按钮，它会带你去下一个目标</span>
          </li>
        </ol>

        <div className="world-intro-modes" role="group" aria-label="玩法选择">
          <button
            type="button"
            className={`world-intro-mode${easy ? '' : ' on'}`}
            aria-pressed={!easy}
            onClick={() => setEasy(false)}
          >
            <b>⚔ 完整玩法</b>
            <span>保留战斗、技能与全部快捷键</span>
          </button>
          <button
            type="button"
            className={`world-intro-mode easy${easy ? ' on' : ''}`}
            aria-pressed={easy}
            onClick={() => setEasy(true)}
          >
            <b>🟢 轻松上手（新手推荐）</b>
            <span>隐藏战斗技能栏，怪物不主动伤人，专心做题</span>
          </button>
        </div>

        <button className="world-intro-btn" onClick={() => setStarted(true)}>
          进入大陆 →
        </button>

        <details className="world-intro-details">
          <summary>老玩家：展开完整按键</summary>
          <div className="world-intro-controls">
            <span>WASD / 方向键 移动</span>
            <span>Shift 奔跑</span>
            <span>E 对话 / 进屋 / 传送门</span>
            <span>J 剑斩</span>
            <span>K ∫ 冲击波</span>
            <span>L ⟦M⟧ 牢笼</span>
            <span>U Σ 大招（答题蓄力）</span>
            <span>Tab 修炼手札</span>
            <span>ESC 返回上一步</span>
            <span>鼠标左键点地面 自动走过去</span>
            <span>鼠标右键 挥剑</span>
          </div>
        </details>

        <p className="world-intro-tip">
          酒馆/农舍/法师小屋是三大修炼馆：进屋找导师答题赢灵感 · 森林里击败混沌兽收集知识点
        </p>
      </div>
    </div>
  )
}
