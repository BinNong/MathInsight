import {
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from 'react'
import { Link, useNavigationType } from 'react-router-dom'
import {
  getModulesForSubject,
  getModuleById,
  getSubjectById,
  LEARNING_MODULES,
  MODULE_CATEGORY_LABELS,
  SUBJECTS,
  type LearningModule,
  type ModuleCategory,
  type SubjectId,
} from '../data/subjects'
import { useLearningProgress } from '../hooks/useLearningProgress'
import TangentEnvelope from '../components/TangentEnvelope'
import SpecimenFigure from '../components/SpecimenFigure'
import MathBeautyPulse from '../components/MathBeautyPulse'
import { usePaletteStore } from '../stores/paletteStore'
import { renderLatex } from '../utils/latex'
import { dueReviewItems, weakTopics, useMasteryTopics, type WeakTopic } from '../services/learning'
import { MASTERY_LABEL } from '../world2d/store'
import { useAuthStore } from '../stores/authStore'
import { useReviewStore } from '../stores/reviewStore'
import {
  studyStreak,
  todayAnswered,
  useStudyLogStore,
  weekAnswered,
  WEEKLY_GOAL,
} from '../stores/studyLogStore'
import './Home.css'

type ModuleFilter = 'all' | ModuleCategory | SubjectId

const MODULE_FILTERS: readonly { id: ModuleFilter; label: string }[] = [
  { id: 'all', label: '全部模块' },
  { id: 'experiment', label: '交互实验' },
  { id: 'calculus', label: '微积分' },
  { id: 'linear-algebra', label: '线性代数' },
  { id: 'probability', label: '概率统计' },
  { id: 'tool', label: '学习工具' },
  { id: 'world', label: '数学世界' },
]

const HOME_VIEW_KEY = 'mathinsight-home-view'

/** 首屏底部的概念走马灯：把整座数学世界一眼铺开 */
const HERO_MARQUEE = [
  'ε–δ 极限',
  '导数与切线',
  '泰勒级数',
  '黎曼积分',
  '矩阵变换',
  '特征值与特征向量',
  '概率分布',
  '中心极限定理',
  '向量场与线积分',
  '格林公式',
  '高斯散度定理',
  '2D 数学小镇',
  '3D 数学群岛',
  'AI 解题助手',
  '知识图谱',
] as const

interface HomeViewSnapshot {
  query: string
  filter: ModuleFilter
  favoritesOnly: boolean
  scrollY: number
}

/** 读取离开首页时的筛选条件与滚动位置，用于浏览器「返回上一步」时原样恢复 */
function readHomeView(): HomeViewSnapshot | null {
  try {
    const raw = sessionStorage.getItem(HOME_VIEW_KEY)
    if (!raw) return null
    const data = JSON.parse(raw) as Partial<HomeViewSnapshot>
    const filters = new Set<string>(MODULE_FILTERS.map((item) => item.id))
    return {
      query: typeof data.query === 'string' ? data.query : '',
      filter:
        typeof data.filter === 'string' && filters.has(data.filter)
          ? (data.filter as ModuleFilter)
          : 'all',
      favoritesOnly: data.favoritesOnly === true,
      scrollY: typeof data.scrollY === 'number' && Number.isFinite(data.scrollY) ? data.scrollY : 0,
    }
  } catch {
    return null
  }
}

function writeHomeView(snapshot: HomeViewSnapshot) {
  try {
    sessionStorage.setItem(HOME_VIEW_KEY, JSON.stringify(snapshot))
  } catch {
    /* 隐私模式下 sessionStorage 可能不可用，忽略即可 */
  }
}

function SearchIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="11" cy="11" r="6.5" />
      <path d="m16 16 4 4" strokeLinecap="round" />
    </svg>
  )
}

function ClockIcon() {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7v5l3.5 2" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  )
}

/** 滚动进入视口时从 0 计数到目标值，像数据被"测"出来 */
function CountUp({ value, className }: { value: number; className?: string }) {
  const ref = useRef<HTMLElement>(null)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const pad = (n: number) => String(n).padStart(2, '0')
    if (reduce) {
      el.textContent = pad(value)
      return
    }

    let raf = 0
    let started = false
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0].isIntersecting || started) return
        started = true
        observer.disconnect()
        const duration = 1200
        const start = performance.now()
        const tick = (now: number) => {
          const p = Math.min(1, (now - start) / duration)
          const eased = 1 - Math.pow(1 - p, 3)
          el.textContent = pad(Math.round(value * eased))
          if (p < 1) raf = requestAnimationFrame(tick)
        }
        raf = requestAnimationFrame(tick)
      },
      { threshold: 0.4 }
    )
    observer.observe(el)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(raf)
    }
  }, [value])

  return (
    <dd ref={ref as Ref<HTMLElement>} className={className}>
      00
    </dd>
  )
}

/** 2D 数学小镇的像素场景：小人巡游、答题气泡、飘云 —— 全部内联自包含 */
function World2DScene() {
  const base = import.meta.env.BASE_URL
  return (
    <span className="w2d-scene" aria-hidden="true">
      <span className="w2d-clouds" style={{ backgroundImage: `url(${base}textures/cloud.png)` }} />
      <span className="w2d-ground" />
      <span className="w2d-bubble">?</span>
      <span className="w2d-spark w2d-spark-a">✦</span>
      <span className="w2d-spark w2d-spark-b">+</span>
      <span
        className="w2d-hero"
        style={{ backgroundImage: `url(${base}assets/world2d/pixel/hero/walk-side.png)` }}
      />
    </span>
  )
}

function FavoriteIcon({ filled }: { filled: boolean }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill={filled ? 'currentColor' : 'none'}
      stroke="currentColor"
      strokeWidth="1.7"
      aria-hidden="true"
    >
      <path
        d="m12 3.7 2.5 5.1 5.7.8-4.1 4 1 5.7-5.1-2.7-5.1 2.7 1-5.7-4.1-4 5.7-.8L12 3.7Z"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function FavoriteButton({
  module,
  favorite,
  onToggle,
}: {
  module: LearningModule
  favorite: boolean
  onToggle: (moduleId: string) => void
}) {
  return (
    <button
      type="button"
      className={`favorite-button ${favorite ? 'is-favorite' : ''}`}
      aria-label={`${favorite ? '取消收藏' : '收藏'}：${module.name}`}
      aria-pressed={favorite}
      title={favorite ? '取消收藏' : '收藏模块'}
      onClick={() => onToggle(module.id)}
    >
      <FavoriteIcon filled={favorite} />
    </button>
  )
}

/** 学科卡上的标本：学科的"代表图形" */
const SUBJECT_FIGURES: Record<SubjectId, string> = {
  foundation: 'foundation',
  calculus: 'calculus',
  'linear-algebra': 'matrix',
  probability: 'clt',
}

/** 模块卡片：上方是数学标本，下方是题名与说明 */
function ModuleCard({
  module,
  favorite,
  explored,
  onToggleFavorite,
}: {
  module: LearningModule
  favorite: boolean
  explored: boolean
  onToggleFavorite: (moduleId: string) => void
}) {
  return (
    <article
      className="learning-module-card module-result"
      data-module-id={module.id}
      data-category={module.category}
    >
      <Link to={module.path} className="learning-module-link">
        <div className="specimen">
          {module.id === 'world-2d' ? <World2DScene /> : <SpecimenFigure kind={module.id} />}
        </div>
        <div className="learning-module-body">
          <div className="learning-module-meta">
            <span className={`learning-module-category subject-${module.subject}`}>
              {getModuleSubjectLabel(module)}
            </span>
            {explored && <span className="learning-module-explored">✓ 已探索</span>}
          </div>
          <h3>{module.name}</h3>
          <p>{module.description}</p>
          <span className="learning-module-action">
            打开模块 <span aria-hidden="true">↗</span>
          </span>
        </div>
      </Link>
      <FavoriteButton module={module} favorite={favorite} onToggle={onToggleFavorite} />
    </article>
  )
}

function SectionHeading({
  eyebrow,
  title,
  description,
  id,
}: {
  eyebrow: string
  title: string
  description: string
  id: string
}) {
  return (
    <div className="section-heading">
      <p className="section-eyebrow">{eyebrow}</p>
      <h2 id={id}>{title}</h2>
      <p className="section-description">{description}</p>
    </div>
  )
}

function getModuleSubjectLabel(module: LearningModule): string {
  if (module.subject === 'general') return MODULE_CATEGORY_LABELS[module.category]
  return getSubjectById(module.subject)?.name ?? MODULE_CATEGORY_LABELS[module.category]
}

/** 滚动进入视口时给元素加 is-visible，做客观的依次显影 */
function useScrollReveal() {
  const rootRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const root = rootRef.current
    if (!root) return
    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const targets = Array.from(root.querySelectorAll<HTMLElement>('.reveal'))
    if (reduce || !('IntersectionObserver' in window)) return
    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible')
            observer.unobserve(entry.target)
          }
        })
      },
      { threshold: 0.06, rootMargin: '0px 0px -30px 0px' }
    )
    targets.forEach((el) => observer.observe(el))
    // 标记后才启用隐藏态，避免无 JS / 首屏闪烁
    root.classList.add('reveal-ready')
    return () => {
      observer.disconnect()
      root.classList.remove('reveal-ready')
    }
  }, [])
  return rootRef
}

function greetingForHour(hour: number): string {
  if (hour < 6) return '夜深了'
  if (hour < 12) return '早上好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

interface TodayAction {
  index: string
  label: string
  value: string
  detail: string
  to: string
  cta: string
}

interface TodaySectionProps {
  weak: WeakTopic[]
  latestModule?: LearningModule
  dueCount: number
  hasAnswered: boolean
}

/** 今日学习：把复习、薄弱点、上次进度与本周目标收拢成一条可执行路径 */
function TodaySection({ weak, latestModule, dueCount, hasAnswered }: TodaySectionProps) {
  const user = useAuthStore((s) => s.user)
  const days = useStudyLogStore((s) => s.days)

  const today = todayAnswered(days)
  const week = weekAnswered(days)
  const streak = studyStreak(days)
  const weekPct = Math.min(100, Math.round((week / WEEKLY_GOAL) * 100))

  const now = new Date()
  const greeting = greetingForHour(now.getHours())
  const dateLabel = now.toLocaleDateString('zh-CN', {
    month: 'long',
    day: 'numeric',
    weekday: 'long',
  })

  let status = '从一次拖动开始，建立你的第一个数学直觉。'
  if (dueCount > 0) {
    status = `有 ${dueCount} 道题到了复习时间，先花几分钟把它们捡回来。`
  } else if (weak.length > 0) {
    status = `复习已清空，接下来补一补「${weak[0].topic.name}」。`
  } else if (today > 0) {
    status = `今天已经练了 ${today} 题，保持这个节奏。`
  } else if (latestModule) {
    status = `上次停在「${latestModule.name}」，今天接着往下看。`
  }

  const actions: TodayAction[] =
    dueCount > 0
      ? [
          {
            index: '01',
            label: '到期复习',
            value: `${dueCount} 道`,
            detail: '按遗忘曲线，今天该回看这些题',
            to: '/practice?mode=review',
            cta: '开始复习',
          },
        ]
      : hasAnswered
        ? [
            {
              index: '01',
              label: '今日练习',
              value: '已清空',
              detail: '没有到期题，做几道新题保持手感',
              to: '/practice',
              cta: '做几道新题',
            },
          ]
        : [
            {
              index: '01',
              label: '第一题',
              value: '5 分钟',
              detail: '用一道极限题，建立你的学习起点',
              to: '/practice?topic=limit-calc',
              cta: '开始练习',
            },
          ]

  actions.push(
    weak.length > 0
      ? {
          index: '02',
          label: '薄弱知识点',
          value: `${weak.length} 个`,
          detail: `${weak[0].topic.name} · 正确率 ${Math.round(weak[0].mastery.accuracy * 100)}%`,
          to: `/practice?topic=${weak[0].topic.id}`,
          cta: '针对性练习',
        }
      : {
          index: '02',
          label: '核心实验',
          value: 'ε-δ',
          detail: '拖动 ε 与 δ，看见极限如何被夹住',
          to: '/limit',
          cta: '打开实验',
        }
  )

  actions.push(
    latestModule
      ? {
          index: '03',
          label: '继续上次',
          value: latestModule.name,
          detail: latestModule.description,
          to: latestModule.path,
          cta: '接着探索',
        }
      : {
          index: '03',
          label: '知识地图',
          value: '全部概念',
          detail: '看清概念之间的前置关系与掌握度',
          to: '/knowledge-map',
          cta: '查看图谱',
        }
  )

  return (
    <section className="today-section reveal" aria-labelledby="today-title">
      <div className="today-head">
        <div>
          <p className="today-eyebrow">
            § 00 — 今日学习 <span aria-hidden="true">/</span> {dateLabel}
          </p>
          <h2 className="today-title" id="today-title">
            {greeting}，{user?.username ?? '同学'}
          </h2>
          <p className="today-status">{status}</p>
        </div>
        <div className="today-streak" title="连续学习天数">
          <span className="today-streak-num">{streak > 0 ? streak : '新'}</span>
          <span className="today-streak-label">
            {streak > 0 ? '天' : '今天'}
            <br />
            {streak > 0 ? '连续学习' : '开始记录'}
          </span>
        </div>
      </div>

      <div className="today-actions">
        {actions.map((action, i) => (
          <Link
            key={action.index}
            to={action.to}
            className={`today-card${i === 0 ? ' today-card--primary' : ''}`}
          >
            <span className="today-card-index">{action.index}</span>
            <span className="today-card-label">{action.label}</span>
            <strong className="today-card-value">{action.value}</strong>
            <p className="today-card-detail">{action.detail}</p>
            <span className="today-card-cta">
              {action.cta} <span aria-hidden="true">→</span>
            </span>
          </Link>
        ))}
      </div>

      <div className="today-goal">
        <div className="today-goal-head">
          <span>本周目标</span>
          <strong>
            {week}
            <small> / {WEEKLY_GOAL} 题</small>
          </strong>
        </div>
        <div
          className="today-goal-bar"
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={WEEKLY_GOAL}
          aria-valuenow={Math.min(week, WEEKLY_GOAL)}
          aria-label="本周练习进度"
        >
          <span style={{ width: `${weekPct}%` }} />
        </div>
        <p className="today-goal-note">
          今天已练 {today} 题{week >= WEEKLY_GOAL ? ' · 本周目标已达成' : ''}
        </p>
      </div>
    </section>
  )
}

function Home() {
  const rootRef = useScrollReveal()
  const stageRef = useRef<HTMLElement>(null)
  const navigationType = useNavigationType()

  // 指针聚光：让首屏的极光跟着鼠标轻微游走（触屏与“减少动态效果”下保持静止）
  const handleStagePointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const stage = stageRef.current
    if (!stage || event.pointerType === 'touch') return
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return
    const rect = stage.getBoundingClientRect()
    if (rect.width === 0 || rect.height === 0) return
    const x = ((event.clientX - rect.left) / rect.width) * 100
    const y = ((event.clientY - rect.top) / rect.height) * 100
    stage.style.setProperty('--spot-x', `${x.toFixed(1)}%`)
    stage.style.setProperty('--spot-y', `${y.toFixed(1)}%`)
  }
  // 仅当通过浏览器 / 页面「返回上一步」（POP）回到首页时，恢复离开前的筛选与滚动位置
  const restoreRef = useRef<HomeViewSnapshot | null>(
    navigationType === 'POP' ? readHomeView() : null
  )
  const [query, setQuery] = useState(() => restoreRef.current?.query ?? '')
  const [filter, setFilter] = useState<ModuleFilter>(() => restoreRef.current?.filter ?? 'all')
  const [favoritesOnly, setFavoritesOnly] = useState(
    () => restoreRef.current?.favoritesOnly ?? false
  )
  const scrollYRef = useRef(restoreRef.current?.scrollY ?? 0)
  const viewStateRef = useRef({ query, filter, favoritesOnly })
  viewStateRef.current = { query, filter, favoritesOnly }
  const { recent, favorites, toggleFavorite, clearProgress } = useLearningProgress()
  const openPalette = usePaletteStore((state) => state.open)
  const masteryTopics = useMasteryTopics()
  const reviewEntries = useReviewStore((s) => s.entries)
  const weak = useMemo(() => weakTopics(masteryTopics, 3), [masteryTopics])
  const dueCount = useMemo(
    () => dueReviewItems(masteryTopics, reviewEntries).length,
    [masteryTopics, reviewEntries]
  )
  const hasAnswered = useMemo(
    () => Object.values(masteryTopics).some((topic) => topic.answered > 0),
    [masteryTopics]
  )
  const experimentCount = LEARNING_MODULES.filter((m) => m.category === 'experiment').length

  // 离开首页时记住筛选与滚动位置；返回时由下方 effect 还原
  useEffect(() => {
    writeHomeView({ ...viewStateRef.current, scrollY: scrollYRef.current })
  }, [query, filter, favoritesOnly])

  useEffect(() => {
    let raf = 0
    const persist = () => {
      raf = 0
      scrollYRef.current = window.scrollY
      writeHomeView({ ...viewStateRef.current, scrollY: scrollYRef.current })
    }
    const onScroll = () => {
      if (!raf) raf = requestAnimationFrame(persist)
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    return () => {
      window.removeEventListener('scroll', onScroll)
      if (raf) cancelAnimationFrame(raf)
    }
  }, [])

  useEffect(() => {
    const snapshot = restoreRef.current
    if (navigationType !== 'POP' || !snapshot) return
    restoreRef.current = null
    // 等 RouteEffects 的回到顶部先执行，再把位置还原到离开时的滚动处
    const id = requestAnimationFrame(() => {
      window.scrollTo({ top: snapshot.scrollY, left: 0, behavior: 'auto' })
      scrollYRef.current = snapshot.scrollY
    })
    return () => cancelAnimationFrame(id)
  }, [navigationType])

  const favoriteSet = useMemo(() => new Set(favorites), [favorites])
  const recentSet = useMemo(() => new Set(recent.map((entry) => entry.id)), [recent])
  const recentModules = useMemo(
    () =>
      recent
        .map((entry) => getModuleById(entry.id))
        .filter((module): module is LearningModule => module !== undefined),
    [recent]
  )
  const latestModule = recentModules[0]

  const filteredModules = useMemo(() => {
    const normalizedQuery = query.trim().toLocaleLowerCase()

    return LEARNING_MODULES.filter((module) => {
      const matchesFilter =
        filter === 'all' || module.category === filter || module.subject === filter
      if (!matchesFilter || (favoritesOnly && !favoriteSet.has(module.id))) return false
      if (!normalizedQuery) return true

      const searchText = [
        module.name,
        module.description,
        module.icon,
        getModuleSubjectLabel(module),
        MODULE_CATEGORY_LABELS[module.category],
        ...module.keywords,
      ]
        .join(' ')
        .toLocaleLowerCase()
      return searchText.includes(normalizedQuery)
    })
  }, [favoriteSet, favoritesOnly, filter, query])

  const experimentResults = filteredModules.filter((module) => module.category === 'experiment')
  const featureResults = filteredModules.filter((module) => module.category !== 'experiment')
  const hasProgress = recent.length > 0 || favorites.length > 0

  const resetFilters = () => {
    setQuery('')
    setFilter('all')
    setFavoritesOnly(false)
  }

  const handleClearProgress = () => {
    clearProgress()
    setFavoritesOnly(false)
  }

  return (
    <div className="home-container" id="home-top" ref={rootRef}>
      <section className="home-stage" ref={stageRef} onPointerMove={handleStagePointerMove}>
        <div className="home-stage-backdrop" aria-hidden="true">
          <span className="home-stage-orb home-stage-orb--ember" />
          <span className="home-stage-orb home-stage-orb--jade" />
          <span className="home-stage-orb home-stage-orb--azure" />
          <span className="home-stage-grid" />
          <span className="home-stage-spot" />
          <span className="home-stage-glyph home-stage-glyph--a">∫</span>
          <span className="home-stage-glyph home-stage-glyph--b">∑</span>
          <span className="home-stage-glyph home-stage-glyph--c">lim</span>
        </div>

        <div className="home-content home-stage-inner">
          <nav className="home-topbar" aria-label="首页导航">
            <Link to="/" className="home-brand" aria-label="MathInsight 首页">
              <span className="home-brand-mark" aria-hidden="true">
                ƒ
              </span>
              <span>MathInsight</span>
            </Link>
            <div className="home-nav-links">
              <a href="#subjects">学科路径</a>
              <a href="#learning-modules">全部模块</a>
              <Link to="/classroom">班级教学</Link>
              <Link to="/hotspots">数说热点</Link>
            </div>
            <button
              type="button"
              className="quick-search-button home-search-button"
              onClick={openPalette}
            >
              <SearchIcon />
              <span>搜索模块</span>
              <kbd>⌘K</kbd>
            </button>
            <span className="home-local-label">
              <span aria-hidden="true" /> 学习进度已云端同步
            </span>
          </nav>

          <header className="home-header">
            <div className="home-hero-copy">
              <p className="home-eyebrow">
                <span className="home-eyebrow-dot" aria-hidden="true" />
                INTERACTIVE MATHEMATICS
                <em>交互数学实验室</em>
              </p>
              <h1 className="home-title">
                Math<span className="home-title-accent">Insight</span>
              </h1>
              <p className="home-subtitle">高等数学智能教学助手</p>
              <p className="home-motto">
                从一次拖动、一个参数开始，让抽象的公式成为眼前可探索的数学世界。
              </p>
              <div className="home-hero-actions">
                {dueCount > 0 ? (
                  <Link to="/practice?mode=review" className="home-primary-action">
                    开始今日复习（{dueCount}） <span aria-hidden="true">→</span>
                  </Link>
                ) : (
                  <a href="#learning-modules" className="home-primary-action">
                    开始探索 <span aria-hidden="true">→</span>
                  </a>
                )}
                {latestModule ? (
                  <a href="#continue-learning" className="home-secondary-action">
                    继续最近学习
                  </a>
                ) : (
                  <Link to="/subject/calculus" className="home-secondary-action">
                    从微积分开始
                  </Link>
                )}
                <Link
                  to="/hotspots"
                  className="home-secondary-action"
                  title="数说热点 · 新闻里的数学"
                >
                  数说热点 <span aria-hidden="true">↗</span>
                </Link>
              </div>
              <div className="home-hero-note">
                <span>{experimentCount} 个交互实验</span>
                <span aria-hidden="true">·</span>
                <span>云端同步学习进度，随时继续</span>
              </div>
            </div>

            <div className="home-hero-figure">
              <span className="home-figure-chip home-figure-chip--top" aria-hidden="true">
                LIVE · 实时演算
              </span>
              <div className="home-hero-figure-frame">
                <TangentEnvelope />
              </div>
              <span className="home-figure-chip home-figure-chip--bottom" aria-hidden="true">
                切线族 → 包络线
              </span>
            </div>
          </header>

          <div className="home-marquee" aria-hidden="true">
            <div className="home-marquee-track">
              {[...HERO_MARQUEE, ...HERO_MARQUEE].map((item, index) => (
                <span key={`${item}-${index}`}>{item}</span>
              ))}
            </div>
          </div>
        </div>
      </section>

      <div className="home-content home-body">
        <TodaySection
          weak={weak}
          latestModule={latestModule}
          dueCount={dueCount}
          hasAnswered={hasAnswered}
        />

        <dl className="home-stats reveal" aria-label="学习内容概览">
          <div>
            <dt>学科方向</dt>
            <CountUp value={SUBJECTS.length} />
          </div>
          <div>
            <dt>交互实验</dt>
            <CountUp value={experimentCount} />
          </div>
          <div>
            <dt>学习模块</dt>
            <CountUp value={LEARNING_MODULES.length} />
          </div>
          <div className="home-stats-note">
            <dt>学习方式</dt>
            <dd>探索 · 观察 · 理解</dd>
          </div>
        </dl>

        <MathBeautyPulse />

        <section className="subjects-section reveal" id="subjects" aria-labelledby="subjects-title">
          <SectionHeading
            eyebrow="§ 01 — 学科路径"
            title="选择一个方向，开始建立直觉"
            description="沿着学科组织实验，也可以直接进入下方任意模块。每一步都由你掌控。"
            id="subjects-title"
          />
          <div className="subject-cards">
            {SUBJECTS.map((subject) => {
              const modules = getModulesForSubject(subject.id)
              return (
                <Link
                  key={subject.id}
                  to={`/subject/${subject.id}`}
                  className="subject-card visible"
                  style={{ '--subject-color': subject.color } as CSSProperties}
                >
                  <div className="specimen subject-specimen">
                    <SpecimenFigure kind={SUBJECT_FIGURES[subject.id]} />
                  </div>
                  <div className="card-content">
                    <div className="card-header">
                      <h2 className="card-title">{subject.name}</h2>
                      <span className="card-subtitle">{subject.englishName}</span>
                      <span className="subject-count">
                        {String(modules.length).padStart(2, '0')} 个实验
                      </span>
                    </div>
                    <div
                      className="card-formula"
                      dangerouslySetInnerHTML={{ __html: renderLatex(subject.formulaTex) }}
                    />
                    <p className="card-description">{subject.description}</p>
                    <div className="card-modules">
                      {modules.slice(0, 4).map((module) => (
                        <span key={module.id} className="module-tag">
                          {module.name}
                        </span>
                      ))}
                      {modules.length > 4 && (
                        <span className="module-tag module-tag-more">
                          +{modules.length - 4} 更多
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="subject-card-footer">
                    <span>进入学科</span>
                    <span className="card-arrow" aria-hidden="true">
                      →
                    </span>
                  </div>
                </Link>
              )
            })}
          </div>
        </section>

        <section
          className="continue-section reveal"
          id="continue-learning"
          aria-labelledby="continue-title"
        >
          <div className="section-heading-row">
            <SectionHeading
              eyebrow="§ 02 — 学习连续性"
              title="继续学习"
              description="最近打开与收藏的模块会自动同步到账号，换设备也能接着探索。"
              id="continue-title"
            />
            {hasProgress && (
              <button type="button" className="clear-progress-button" onClick={handleClearProgress}>
                清除学习记录
              </button>
            )}
          </div>

          {latestModule ? (
            <div className="continue-layout">
              <Link to={latestModule.path} className="continue-primary">
                <span className="continue-label">
                  <ClockIcon /> 上次学习
                </span>
                <div className="specimen continue-specimen">
                  {latestModule.id === 'world-2d' ? (
                    <World2DScene />
                  ) : (
                    <SpecimenFigure kind={latestModule.id} />
                  )}
                </div>
                <strong>{latestModule.name}</strong>
                <p>{latestModule.description}</p>
                <span className="continue-action">
                  继续这个模块 <span aria-hidden="true">→</span>
                </span>
              </Link>
              <div className="recent-panel">
                <div className="recent-panel-header">
                  <h3>最近学习</h3>
                  <span>{recentModules.length} 个模块</span>
                </div>
                <div className="recent-list">
                  {recentModules.slice(0, 4).map((module, index) => (
                    <Link to={module.path} className="recent-item" key={module.id}>
                      <span className="recent-item-icon" aria-hidden="true">
                        {module.icon}
                      </span>
                      <span className="recent-item-copy">
                        <strong>{module.name}</strong>
                        <span>{index === 0 ? '最近打开' : getModuleSubjectLabel(module)}</span>
                      </span>
                      <span className="recent-item-arrow" aria-hidden="true">
                        →
                      </span>
                    </Link>
                  ))}
                </div>
              </div>
            </div>
          ) : (
            <div className="continue-empty">
              <span className="continue-empty-icon">
                <ClockIcon />
              </span>
              <div>
                <h3>你的学习足迹会在这里汇聚</h3>
                <p>打开任意模块后，就能从这里快速返回，不必重新寻找。</p>
              </div>
              <a href="#learning-modules">
                挑选第一个模块 <span aria-hidden="true">↓</span>
              </a>
            </div>
          )}
        </section>

        <section className="diagnostic-section reveal" aria-labelledby="diagnostic-title">
          <div className="section-heading-row">
            <SectionHeading
              eyebrow="§ 03 — 学习诊断"
              title="薄弱知识点"
              description="根据 2D 数学小镇的答题记录自动识别，点击即可回到对应实验或进入题库练习。"
              id="diagnostic-title"
            />
            <Link to="/world-2d" className="diagnostic-link">
              去小镇修炼 →
            </Link>
          </div>
          {weak.length > 0 ? (
            <div className="diagnostic-grid">
              {weak.map((item) => (
                <div key={item.topic.id} className="diagnostic-card">
                  <div className="diagnostic-card-head">
                    <strong>{item.topic.name}</strong>
                    <span className="diagnostic-level">{MASTERY_LABEL[item.mastery.level]}</span>
                  </div>
                  <div className="diagnostic-rate">
                    <span>正确率</span>
                    <div className="diagnostic-bar">
                      <span style={{ width: `${Math.round(item.mastery.accuracy * 100)}%` }} />
                    </div>
                    <strong>{Math.round(item.mastery.accuracy * 100)}%</strong>
                  </div>
                  <p>
                    已答 {item.mastery.answered} 题 · 错题 {item.mastery.wrong} 道
                  </p>
                  <div className="diagnostic-actions">
                    <Link to={`/practice?topic=${item.topic.id}`}>题库练习</Link>
                    <Link to={item.route}>看可视化</Link>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="diagnostic-empty">
              <p>还没有足够的答题数据来判断薄弱点。</p>
              <p>去 2D 数学小镇修炼几组题，或在题库练习里答几道，诊断会自动出现在这里。</p>
              <Link to="/practice">去题库练习 →</Link>
            </div>
          )}
        </section>

        <section
          className="modules-explorer reveal"
          id="learning-modules"
          aria-labelledby="modules-title"
        >
          <SectionHeading
            eyebrow="§ 04 — 模块探索"
            title="找到此刻想弄懂的问题"
            description="按名称、概念或关键词搜索全部实验与工具，用收藏搭建自己的学习清单。"
            id="modules-title"
          />

          <div className="module-toolbar">
            <div className="module-search">
              <SearchIcon />
              <label className="sr-only" htmlFor="learning-module-search">
                搜索学习模块
              </label>
              <input
                id="learning-module-search"
                type="search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="搜索极限、矩阵、概率或学习工具…"
                autoComplete="off"
                spellCheck={false}
              />
              {query && (
                <button type="button" aria-label="清空搜索" onClick={() => setQuery('')}>
                  ×
                </button>
              )}
            </div>
            <button
              type="button"
              className={`favorite-filter ${favoritesOnly ? 'active' : ''}`}
              aria-pressed={favoritesOnly}
              onClick={() => setFavoritesOnly((current) => !current)}
            >
              <FavoriteIcon filled={favoritesOnly} />
              只看收藏
              <span className="favorite-filter-count">{favorites.length}</span>
            </button>
          </div>

          <div className="module-filter-row" role="group" aria-label="模块分类筛选">
            {MODULE_FILTERS.map((item) => (
              <button
                type="button"
                key={item.id}
                className={filter === item.id ? 'active' : ''}
                aria-pressed={filter === item.id}
                onClick={() => setFilter(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>

          <p className="module-results-summary" role="status">
            找到 <strong>{filteredModules.length}</strong> 个模块
            {query && <span>，关键词“{query.trim()}”</span>}
          </p>

          {filteredModules.length === 0 ? (
            <div className="module-empty-state">
              <span className="module-empty-icon">
                <SearchIcon />
              </span>
              <h3>没有找到匹配的模块</h3>
              <p>
                {favoritesOnly
                  ? '收藏清单中暂时没有符合当前条件的内容，可以重置筛选后再看看。'
                  : '试试更短的关键词，或切换学科与模块分类。'}
              </p>
              <button type="button" onClick={resetFilters}>
                重置筛选
              </button>
            </div>
          ) : (
            <>
              {experimentResults.length > 0 && (
                <div className="module-result-group">
                  <div className="module-group-heading">
                    <h3>交互实验</h3>
                    <span>{experimentResults.length} 个模块</span>
                  </div>
                  <div className="learning-modules-grid">
                    {experimentResults.map((module) => (
                      <ModuleCard
                        key={module.id}
                        module={module}
                        favorite={favoriteSet.has(module.id)}
                        explored={recentSet.has(module.id)}
                        onToggleFavorite={toggleFavorite}
                      />
                    ))}
                  </div>
                </div>
              )}

              {featureResults.length > 0 && (
                <div className="module-result-group home-feature-section">
                  <div className="module-group-heading">
                    <h3>学习工具与数学世界</h3>
                    <span>{featureResults.length} 个入口</span>
                  </div>
                  <div className="learning-modules-grid">
                    {featureResults.map((module) => (
                      <ModuleCard
                        key={module.id}
                        module={module}
                        favorite={favoriteSet.has(module.id)}
                        explored={recentSet.has(module.id)}
                        onToggleFavorite={toggleFavorite}
                      />
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </section>

        <footer className="home-footer">
          <Link to="/">MathInsight</Link>
          <p>
            <em>Mathematics, the queen of the sciences.</em> — 让抽象数学变得可见、可感、可知
          </p>
          <a href="#home-top">回到顶部 ↑</a>
        </footer>
      </div>
    </div>
  )
}

export default Home
