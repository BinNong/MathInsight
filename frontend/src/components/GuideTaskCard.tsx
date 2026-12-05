import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import HoverTip from './HoverTip'
import { renderLatex, createMarkup } from '../utils/latex'
import {
  getModuleGuide,
  type GuideDefinition,
  type GuideReadout,
  type ModuleGuide,
} from '../data/moduleGuides'
import './guide.css'

const STORAGE_PREFIX = 'mathinsight:guide:'

interface StoredGuideState {
  done: string[]
  collapsed: boolean
}

function readState(moduleId: string): StoredGuideState {
  if (typeof window === 'undefined') return { done: [], collapsed: false }
  try {
    const raw = window.localStorage.getItem(`${STORAGE_PREFIX}${moduleId}`)
    if (!raw) return { done: [], collapsed: false }
    const parsed = JSON.parse(raw) as Partial<StoredGuideState>
    return {
      done: Array.isArray(parsed.done) ? parsed.done.filter((id) => typeof id === 'string') : [],
      collapsed: parsed.collapsed === true,
    }
  } catch {
    return { done: [], collapsed: false }
  }
}

function writeState(moduleId: string, state: StoredGuideState) {
  if (typeof window === 'undefined') return
  try {
    window.localStorage.setItem(`${STORAGE_PREFIX}${moduleId}`, JSON.stringify(state))
  } catch {
    // 隐私模式下 localStorage 可能不可写：引导本身不依赖持久化
  }
}

interface GuideTaskCardProps {
  guide: ModuleGuide
}

/**
 * 新手引导任务卡：页面最上方，先给任务方向，再谈公式。
 *
 * 解决三件事：
 * 1. 零基础不知道该干什么 —— 给出可勾选的具体任务
 * 2. 前置知识没有提示 —— 前置知识做成可悬浮查看的标签，能跳去补
 * 3. 文字太偏严谨定义 —— 先用大白话讲清楚图上在发生什么
 */
export default function GuideTaskCard({ guide }: GuideTaskCardProps) {
  const [state, setState] = useState<StoredGuideState>(() => readState(guide.moduleId))
  const [hydrated, setHydrated] = useState(false)

  // 切换模块时读取各自的进度
  useEffect(() => {
    setState(readState(guide.moduleId))
    setHydrated(true)
  }, [guide.moduleId])

  useEffect(() => {
    if (!hydrated) return
    writeState(guide.moduleId, state)
  }, [guide.moduleId, state, hydrated])

  const toggleTask = useCallback((taskId: string) => {
    setState((current) => ({
      ...current,
      done: current.done.includes(taskId)
        ? current.done.filter((id) => id !== taskId)
        : [...current.done, taskId],
    }))
  }, [])

  const doneCount = useMemo(
    () => guide.tasks.filter((task) => state.done.includes(task.id)).length,
    [guide.tasks, state.done]
  )
  const allDone = doneCount === guide.tasks.length && guide.tasks.length > 0

  if (state.collapsed) {
    return (
      <section className="guide-card collapsed" aria-label="新手引导">
        <button
          type="button"
          className="guide-card-toggle"
          onClick={() => setState((current) => ({ ...current, collapsed: false }))}
          aria-expanded={false}
        >
          <span className="guide-badge">新手引导</span>
          <span className="guide-collapsed-text">
            已完成 {doneCount}/{guide.tasks.length} 个任务
            {allDone ? ' · 全部完成' : ''}
          </span>
          <span className="guide-toggle-hint">展开</span>
        </button>
      </section>
    )
  }

  return (
    <section className="guide-card" aria-label="新手引导">
      <header className="guide-card-header">
        <div className="guide-card-title-row">
          <span className="guide-badge">新手引导</span>
          <h2 className="guide-card-title">先做这几件事，再看公式</h2>
          <span className="guide-progress" aria-live="polite">
            已完成 {doneCount}/{guide.tasks.length}
          </span>
          <button
            type="button"
            className="guide-card-toggle"
            onClick={() => setState((current) => ({ ...current, collapsed: true }))}
            aria-expanded={true}
          >
            收起
          </button>
        </div>
        <p className="guide-headline">{guide.headline}</p>
      </header>

      <div className="guide-card-body">
        <div className="guide-intro">
          {guide.plainIntro.map((paragraph, index) => (
            <p key={index}>{paragraph}</p>
          ))}
        </div>

        {guide.prerequisites.length > 0 && (
          <div className="guide-block">
            <div className="guide-block-label">
              前置知识
              <HoverTip tip="这些是看懂本实验需要的基础。鼠标放在标签上可以看它是什么；带链接的可以点进去补。" />
            </div>
            <ul className="guide-prereq-list">
              {guide.prerequisites.map((item) => (
                <li key={item.name} className="guide-prereq">
                  <HoverTip tip={item.tip} label={`${item.name}：${item.tip}`}>
                    <span className="guide-prereq-name">{item.name}</span>
                  </HoverTip>
                  {item.path && (
                    <Link className="guide-prereq-link" to={item.path}>
                      {item.pathLabel ?? '去补这块'}
                    </Link>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <div className="guide-block">
          <div className="guide-block-label">
            任务卡
            <HoverTip tip="按顺序做，每做完一项就勾上。右侧的「?」会告诉你怎么操作、看到什么算对。" />
          </div>
          <ol className="guide-task-list">
            {guide.tasks.map((task, index) => {
              const done = state.done.includes(task.id)
              return (
                <li key={task.id} className={`guide-task ${done ? 'done' : ''}`}>
                  <label className="guide-task-main">
                    <input type="checkbox" checked={done} onChange={() => toggleTask(task.id)} />
                    <span className="guide-task-index" aria-hidden="true">
                      {index + 1}
                    </span>
                    <span className="guide-task-text">{task.text}</span>
                  </label>
                  <HoverTip tip={task.hint} label={`提示：${task.hint}`} />
                </li>
              )
            })}
          </ol>
        </div>
      </div>
    </section>
  )
}

/** 按模块 id 取引导内容并渲染；没有登记引导的模块不渲染任何东西 */
export function ModuleGuideCard({ moduleId }: { moduleId: string }) {
  const guide = getModuleGuide(moduleId)
  return guide ? <GuideTaskCard guide={guide} /> : null
}

/** 图上元素说明条：把图例颜色和文字对应起来，鼠标放上去说明它是什么 */
export function GuideReadouts({ readouts }: { readouts: GuideReadout[] }) {
  if (readouts.length === 0) return null
  return (
    <div className="guide-readouts" aria-label="图上元素说明">
      <span className="guide-readouts-label">图上是什么</span>
      <ul className="guide-readouts-list">
        {readouts.map((item) => (
          <li key={item.label} className="guide-readout">
            <HoverTip tip={item.meaning} label={`${item.label}：${item.meaning}`}>
              <span
                className="guide-readout-swatch"
                style={item.color ? { backgroundColor: item.color } : undefined}
                aria-hidden="true"
              />
              <span className="guide-readout-name">{item.label}</span>
            </HoverTip>
          </li>
        ))}
      </ul>
    </div>
  )
}

/** 严格定义：固定放在说明栏最后，先有直觉再看公式 */
export function GuideDefinitionSection({ definition }: { definition: GuideDefinition }) {
  return (
    <details className="guide-definition">
      <summary className="guide-definition-summary">
        <span className="guide-definition-title">{definition.title}</span>
        <span className="guide-definition-hint">选读 · 做完任务后再看</span>
      </summary>
      <div className="guide-definition-body">
        {definition.lines.map((line, index) => (
          <p key={index}>{line}</p>
        ))}
        {definition.formulas?.map((formula, index) => {
          const html = renderLatex(formula, { displayMode: true })
          return html ? (
            <div
              key={index}
              className="guide-definition-formula"
              dangerouslySetInnerHTML={createMarkup(html)}
            />
          ) : null
        })}
        {definition.note && <p className="guide-definition-note">{definition.note}</p>}
      </div>
    </details>
  )
}
