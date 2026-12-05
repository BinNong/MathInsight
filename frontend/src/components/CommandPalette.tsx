import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import { useNavigate } from 'react-router-dom'
import {
  getSubjectById,
  LEARNING_MODULES,
  MODULE_CATEGORY_LABELS,
  SUBJECTS,
} from '../data/subjects'
import { usePaletteStore } from '../stores/paletteStore'
import SpecimenFigure from './SpecimenFigure'
import './CommandPalette.css'

/**
 * 全局快速导航
 *
 * ⌘K / Ctrl+K 在任何页面打开；输入关键词过滤，方向键选择，回车跳转。
 * 列表里的每一项都带着对应的数学标本，所以它同时是一份可搜索的"标本索引"。
 */

interface Entry {
  id: string
  label: string
  hint: string
  to: string
  group: string
  keywords: string
  /** 标本图 id；没有则不显示 */
  figure?: string
}

const QUICK_ENTRIES: Entry[] = [
  {
    id: 'review',
    label: '今日复习',
    hint: '按遗忘曲线把到期的题捡回来',
    to: '/practice?mode=review',
    group: '快捷入口',
    keywords: '复习 遗忘曲线 到期 错题',
  },
  {
    id: 'practice',
    label: '题库练习',
    hint: '微积分、线性代数与概率统计的结构化题库',
    to: '/practice',
    group: '快捷入口',
    keywords: '练习 题库 刷题 题目',
  },
  {
    id: 'hotspots',
    label: '数说热点',
    hint: '新闻里的数学',
    to: '/hotspots',
    group: '快捷入口',
    keywords: '热点 新闻 数学文化',
  },
]

const SUBJECT_FIGURES: Record<string, string> = {
  calculus: 'calculus',
  'linear-algebra': 'matrix',
  probability: 'clt',
}

const ENTRIES: Entry[] = [
  ...QUICK_ENTRIES,
  ...SUBJECTS.map((subject) => ({
    id: `subject-${subject.id}`,
    label: subject.name,
    hint: subject.description,
    to: `/subject/${subject.id}`,
    group: '学科路径',
    keywords: `${subject.englishName} ${subject.formula}`,
    figure: SUBJECT_FIGURES[subject.id],
  })),
  ...LEARNING_MODULES.map((module) => ({
    id: module.id,
    label: module.name,
    hint: module.description,
    to: module.path,
    group:
      module.subject === 'general'
        ? MODULE_CATEGORY_LABELS[module.category]
        : (getSubjectById(module.subject)?.name ?? '模块'),
    keywords: [...module.keywords, module.icon].join(' '),
    figure: module.id,
  })),
]

/** 名称前缀 > 名称包含 > 关键词 > 简介 */
function score(entry: Entry, query: string): number {
  const label = entry.label.toLocaleLowerCase()
  if (label.startsWith(query)) return 4
  if (label.includes(query)) return 3
  if (entry.keywords.toLocaleLowerCase().includes(query)) return 2
  if (entry.hint.toLocaleLowerCase().includes(query)) return 1
  return 0
}

export default function CommandPalette() {
  const isOpen = usePaletteStore((state) => state.isOpen)
  const close = usePaletteStore((state) => state.close)
  const toggle = usePaletteStore((state) => state.toggle)
  const navigate = useNavigate()

  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLUListElement>(null)
  const restoreRef = useRef<HTMLElement | null>(null)
  const listId = useId()

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        toggle()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [toggle])

  useEffect(() => {
    if (isOpen) {
      restoreRef.current = document.activeElement as HTMLElement | null
      setQuery('')
      setActive(0)
      requestAnimationFrame(() => inputRef.current?.focus())
    } else {
      restoreRef.current?.focus?.()
    }
  }, [isOpen])

  const results = useMemo(() => {
    const normalized = query.trim().toLocaleLowerCase()
    if (!normalized) return ENTRIES
    return ENTRIES.map((entry, order) => ({ entry, order, score: score(entry, normalized) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score || a.order - b.order)
      .map((item) => item.entry)
  }, [query])

  // 当前项滚入可视区
  useEffect(() => {
    if (!isOpen) return
    listRef.current
      ?.querySelector<HTMLElement>('[data-active="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [active, isOpen])

  const go = (entry: Entry | undefined) => {
    if (!entry) return
    close()
    navigate(entry.to)
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActive((index) => (results.length ? (index + 1) % results.length : 0))
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActive((index) => (results.length ? (index - 1 + results.length) % results.length : 0))
    } else if (event.key === 'Enter') {
      event.preventDefault()
      go(results[active])
    } else if (event.key === 'Escape') {
      event.preventDefault()
      close()
    } else if (event.key === 'Tab') {
      // 对话框里只有输入框一个可聚焦元素，焦点留在框内
      event.preventDefault()
    }
  }

  if (!isOpen) return null

  const grouped = query.trim() === ''

  return (
    <div className="palette-backdrop" onMouseDown={close}>
      <div
        className="palette"
        role="dialog"
        aria-modal="true"
        aria-label="快速导航"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="palette-input-row">
          <svg
            className="palette-search-icon"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            aria-hidden="true"
          >
            <circle cx="11" cy="11" r="6.5" />
            <path d="m16 16 4 4" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls={listId}
            aria-activedescendant={results[active] ? `${listId}-${results[active].id}` : undefined}
            aria-label="搜索模块、学科或工具"
            placeholder="搜索模块、学科或工具…"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value)
              setActive(0)
            }}
            onKeyDown={handleKeyDown}
            autoComplete="off"
            spellCheck={false}
          />
          <kbd>Esc</kbd>
        </div>

        <ul ref={listRef} id={listId} className="palette-list" role="listbox" aria-label="搜索结果">
          {results.length === 0 ? (
            <li className="palette-empty" role="presentation">
              没有找到与「{query.trim()}」相关的内容
            </li>
          ) : (
            results.map((entry, index) => {
              const showGroup = grouped && (index === 0 || results[index - 1].group !== entry.group)
              return (
                <li key={entry.id} role="presentation">
                  {showGroup && (
                    <div className="palette-group-title" aria-hidden="true">
                      {entry.group}
                    </div>
                  )}
                  <div
                    id={`${listId}-${entry.id}`}
                    role="option"
                    aria-selected={index === active}
                    data-active={index === active}
                    className="palette-item"
                    onMouseEnter={() => setActive(index)}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => go(entry)}
                  >
                    {/* 没有标本的条目也占一格，保证文字对齐 */}
                    <span
                      className={`specimen palette-figure${entry.figure ? '' : ' palette-figure--empty'}`}
                    >
                      {entry.figure && <SpecimenFigure kind={entry.figure} />}
                    </span>
                    <span className="palette-copy">
                      <strong>{entry.label}</strong>
                      <span>{entry.hint}</span>
                    </span>
                    {!grouped && <span className="palette-group">{entry.group}</span>}
                  </div>
                </li>
              )
            })
          )}
        </ul>

        <div className="palette-foot" aria-hidden="true">
          <span>
            <kbd>↑</kbd>
            <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>↵</kbd> 打开
          </span>
          <span>
            <kbd>Esc</kbd> 关闭
          </span>
        </div>
      </div>
    </div>
  )
}
