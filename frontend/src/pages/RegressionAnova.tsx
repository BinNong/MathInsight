/**
 * 回归分析与方差分析可视化（一元线性回归 + 单因素方差分析）
 *
 * 全部计算在页面内完成，不调用后端：
 *   - 一元线性回归：最小二乘直线 ŷ = a + b x，残差竖线，均值点 (x̄, ȳ)，
 *     r、r² = SSR/SST、SSR/SSE/SST，斜率的 t 值与 p 值；
 *   - 单因素方差分析：组间平方和 SSB、组内平方和 SSW、自由度、MSB/MSW、
 *     F = MSB/MSW、p 值与 F 临界值；
 *   - 分布函数与分位数直接用 utils/stats 里的 tCdf / fCdf / fQuantile，
 *     已与 scipy 的 linregress / f_oneway / f.ppf 逐项核对。
 *
 * 两种主题各有一套动画：
 *   - 回归：数据点逐个加入，最小二乘直线跟着移动，直观看到估计量如何稳定下来；
 *   - 方差分析：把每个点收拢到本组均值，剩下的就是组间差异。
 * 进度默认铺满（progress = 1），点「播放」才从头演示；进度条可随时拖动。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import TabBar from '../components/TabBar'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import { fCdf, fQuantile, tCdf } from '../utils/stats'
import {
  AZURITE,
  CINNABAR,
  GAMBOGE,
  INDIGO,
  INK,
  INK_2,
  INK_3,
  MALACHITE,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { parseJsonParam, useShareState } from '../lib/shareState'

/* ============================================================
 * 纯计算区
 * 这一段不依赖 React 与后端；验证脚本会单独抽出来与 scipy 对照。
 * ============================================================ */

// ==== PURE-MATH-START ====

/** 回归用的一条观测 */
interface DataPoint {
  x: number
  y: number
}

/** 回归预设 */
interface RegPreset {
  key: string
  label: string
  description: string
  points: DataPoint[]
}

/** 方差分析预设：三组数据 */
interface AnovaPreset {
  key: string
  label: string
  description: string
  groups: number[][]
}

/** 一次回归的全部统计量；算不出来的量一律为 null（页面上显示「不可得」） */
interface RegressionStats {
  n: number
  meanX: number | null
  meanY: number | null
  sxx: number
  sxy: number
  syy: number
  /** 斜率 b */
  slope: number | null
  /** 截距 a */
  intercept: number | null
  /** 相关系数 r */
  r: number | null
  /** 决定系数 r² = SSR/SST */
  r2: number | null
  /** 回归平方和 SSR */
  ssr: number | null
  /** 残差平方和 SSE */
  sse: number | null
  /** 总平方和 SST */
  sst: number | null
  /** 残差均方 MSE = SSE/(n-2) */
  mse: number | null
  /** 斜率的标准误 SE(b) = √(MSE/Sxx) */
  seSlope: number | null
  /** 斜率的 t 统计量 */
  tStat: number | null
  /** 斜率的 p 值（双侧） */
  pValue: number | null
  /** 自由度 n-2 */
  df: number | null
  /** 为什么某些量不可得 */
  issue: string | null
}

/** 一次方差分析的全部统计量 */
interface AnovaStats {
  k: number
  n: number
  groupMeans: number[]
  grandMean: number | null
  /** 组间平方和 SSB */
  ssb: number | null
  /** 组内平方和 SSW */
  ssw: number | null
  /** 总平方和 SST = SSB + SSW */
  sst: number | null
  /** 组间自由度 k-1 */
  dfBetween: number | null
  /** 组内自由度 n-k */
  dfWithin: number | null
  msb: number | null
  msw: number | null
  /** F = MSB/MSW */
  fStat: number | null
  /** p 值（上尾） */
  pValue: number | null
  /** F 临界值 F_{1-α}(dfB, dfW) */
  fCrit: number | null
  /** 各组样本方差（组内样本量 < 2 时为 null） */
  groupVariances: (number | null)[]
  /** 组内方差最大 / 最小之比 */
  varianceRatio: number | null
  issue: string | null
}

/** 判定残差平方和是否为 0 的阈值：小于它就当作「完美拟合」 */
const SSE_ZERO_TOL = 1e-12

/** 求和 */
function sum(values: number[]): number {
  let total = 0
  for (const value of values) total += value
  return total
}

/** 求均值 */
function mean(values: number[]): number {
  return values.length === 0 ? Number.NaN : sum(values) / values.length
}

/** 保留三位小数的数值（用于生成新观测） */
function round3(value: number): number {
  return Number(value.toFixed(3))
}

/**
 * 一元线性回归的最小二乘统计量。
 *
 *   b = Sxy/Sxx，a = ȳ - b x̄，SSR = Σ(ŷ-ȳ)²，SSE = Σ(y-ŷ)²，SST = Σ(y-ȳ)²
 *   r = Sxy/√(Sxx·Syy)，r² = SSR/SST
 *   t = b/SE(b)，SE(b) = √(MSE/Sxx)，MSE = SSE/(n-2)，df = n-2
 */
function computeRegression(points: DataPoint[]): RegressionStats {
  const n = points.length
  const base: RegressionStats = {
    n,
    meanX: null,
    meanY: null,
    sxx: 0,
    sxy: 0,
    syy: 0,
    slope: null,
    intercept: null,
    r: null,
    r2: null,
    ssr: null,
    sse: null,
    sst: null,
    mse: null,
    seSlope: null,
    tStat: null,
    pValue: null,
    df: null,
    issue: null,
  }

  if (n < 2) {
    return { ...base, issue: '至少要 2 个数据点才能定一条直线' }
  }

  const meanX = mean(points.map((point) => point.x))
  const meanY = mean(points.map((point) => point.y))
  let sxx = 0
  let sxy = 0
  let syy = 0
  for (const point of points) {
    const dx = point.x - meanX
    const dy = point.y - meanY
    sxx += dx * dx
    sxy += dx * dy
    syy += dy * dy
  }

  if (sxx <= 0) {
    return {
      ...base,
      meanX,
      meanY,
      sxx,
      sxy,
      syy,
      issue: '所有 x 相同，斜率无法确定',
    }
  }

  const slope = sxy / sxx
  const intercept = meanY - slope * meanX

  // 直接按残差累加，避免用 SSR = SST - SSE 时的抵消误差
  let sse = 0
  let ssr = 0
  for (const point of points) {
    const fitted = intercept + slope * point.x
    const residual = point.y - fitted
    sse += residual * residual
    const centered = fitted - meanY
    ssr += centered * centered
  }
  const sst = syy

  const r = sst > 0 ? sxy / Math.sqrt(sxx * sst) : null
  const r2 = sst > 0 ? ssr / sst : null
  const df = n - 2

  const stats: RegressionStats = {
    ...base,
    meanX,
    meanY,
    sxx,
    sxy,
    syy,
    slope,
    intercept,
    r,
    r2,
    ssr,
    sse,
    sst,
    df,
  }

  if (df <= 0) {
    return { ...stats, issue: '自由度 n-2 = 0，t 检验不可用' }
  }

  const mse = sse / df
  if (mse <= SSE_ZERO_TOL * Math.max(1, sst)) {
    // 完美拟合：误差方差估计为 0，t 统计量发散，p 值为 0
    return {
      ...stats,
      mse: 0,
      seSlope: 0,
      tStat: slope > 0 ? Number.POSITIVE_INFINITY : Number.NEGATIVE_INFINITY,
      pValue: 0,
      issue: '残差平方和为 0：误差方差无法估计，t 值发散、p = 0',
    }
  }

  const seSlope = Math.sqrt(mse / sxx)
  const tStat = slope / seSlope
  // 双侧 p 值 = 2·P(T < −|t|)，与 tCdf 的定义一致
  const pValue = 2 * tCdf(-Math.abs(tStat), df)
  return { ...stats, mse, seSlope, tStat, pValue, issue: null }
}

/**
 * 单因素方差分析的统计量。
 *
 *   SSB = Σ n_j(ȳ_j - ȳ)²，SSW = Σ_j Σ_i (y_ij - ȳ_j)²，SST = SSB + SSW
 *   dfB = k-1，dfW = n-k，MSB = SSB/dfB，MSW = SSW/dfW，F = MSB/MSW
 */
function computeAnova(groups: number[][], alpha: number): AnovaStats {
  const k = groups.length
  const n = groups.reduce((total, group) => total + group.length, 0)
  const groupMeans = groups.map((group) => (group.length ? mean(group) : Number.NaN))
  const all: number[] = []
  for (const group of groups) all.push(...group)

  const base: AnovaStats = {
    k,
    n,
    groupMeans,
    grandMean: null,
    ssb: null,
    ssw: null,
    sst: null,
    dfBetween: null,
    dfWithin: null,
    msb: null,
    msw: null,
    fStat: null,
    pValue: null,
    fCrit: null,
    groupVariances: [],
    varianceRatio: null,
    issue: null,
  }

  if (groups.some((group) => group.length === 0)) {
    return { ...base, issue: '存在没有观测的组，无法计算' }
  }
  if (k < 2) {
    return { ...base, issue: '至少要 2 组才能作方差分析' }
  }

  const grandMean = mean(all)

  let ssb = 0
  let ssw = 0
  const groupVariances: (number | null)[] = []
  groups.forEach((group, index) => {
    const groupMean = groupMeans[index]
    ssb += group.length * (groupMean - grandMean) * (groupMean - grandMean)
    let within = 0
    for (const value of group) {
      const deviation = value - groupMean
      within += deviation * deviation
    }
    ssw += within
    groupVariances.push(group.length >= 2 ? within / (group.length - 1) : null)
  })

  const dfBetween = k - 1
  const dfWithin = n - k
  const stats: AnovaStats = {
    ...base,
    grandMean,
    ssb,
    ssw,
    sst: ssb + ssw,
    dfBetween,
    dfWithin,
    groupVariances,
  }

  if (dfBetween <= 0 || dfWithin <= 0) {
    return { ...stats, issue: '自由度不足（需要 n > k），F 检验不可用' }
  }

  const msb = ssb / dfBetween
  const msw = ssw / dfWithin
  const fCrit = fQuantile(1 - alpha, dfBetween, dfWithin)

  if (msw <= 0) {
    return {
      ...stats,
      msb,
      msw,
      fCrit,
      issue: '组内平方和为 0：各组内没有波动，F 与 p 不可得',
    }
  }

  const fStat = msb / msw
  // 上尾概率 P(F > f) = 1 − F(f)
  const pValue = 1 - fCdf(fStat, dfBetween, dfWithin)

  const known = groupVariances.filter((value): value is number => value !== null && value > 0)
  const varianceRatio =
    known.length === groupVariances.length && known.length > 0
      ? Math.max(...known) / Math.min(...known)
      : null

  return {
    ...stats,
    msb,
    msw,
    fStat,
    pValue,
    fCrit,
    varianceRatio,
    issue: null,
  }
}

/** 回归预设：含完全线性、强相关但非线性、离群点、样本量极小、完全负相关 */
const REG_PRESETS: RegPreset[] = [
  {
    key: 'linear',
    label: '完全线性（r² = 1）',
    description: '所有点恰好落在同一条直线上，残差平方和为 0',
    points: [
      { x: 1, y: 3 },
      { x: 2, y: 5 },
      { x: 3, y: 7 },
      { x: 4, y: 9 },
      { x: 5, y: 11 },
      { x: 6, y: 13 },
      { x: 7, y: 15 },
      { x: 8, y: 17 },
    ],
  },
  {
    key: 'curve',
    label: '相关强但非线性',
    description: '相关系数很高，关系却是弯的：线性模型并不合适，且相关不等于因果',
    points: [
      { x: 1, y: 1.2 },
      { x: 2, y: 2.1 },
      { x: 3, y: 3.4 },
      { x: 4, y: 5.4 },
      { x: 5, y: 8.3 },
      { x: 6, y: 12.4 },
      { x: 7, y: 17.8 },
      { x: 8, y: 24.6 },
      { x: 9, y: 33.1 },
    ],
  },
  {
    key: 'outlier',
    label: '离群点拉偏直线',
    description: '一个远离主体的观测把最小二乘直线拽歪，斜率与 r 都被带偏',
    points: [
      { x: 1, y: 3.2 },
      { x: 2, y: 5.1 },
      { x: 3, y: 6.8 },
      { x: 4, y: 9.3 },
      { x: 5, y: 10.6 },
      { x: 6, y: 13.1 },
      { x: 7, y: 14.9 },
      { x: 8, y: 30.2 },
    ],
  },
  {
    key: 'tiny',
    label: '样本量极小 n = 2',
    description: '两个点必然确定一条直线：r² = 1，但自由度 n-2 = 0，t 检验不可用',
    points: [
      { x: 1, y: 2.4 },
      { x: 5, y: 11.2 },
    ],
  },
  {
    key: 'negative',
    label: '完全负相关',
    description: '斜率为负、r = -1：直线照样穿过均值点 (x̄, ȳ)',
    points: [
      { x: 1, y: 11 },
      { x: 2, y: 9 },
      { x: 3, y: 7 },
      { x: 4, y: 5 },
      { x: 5, y: 3 },
      { x: 6, y: 1 },
    ],
  },
]

/** 方差分析预设：含显著差异、几乎相同、组内方差不齐、样本量极小、样本量不等 */
const ANOVA_PRESETS: AnovaPreset[] = [
  {
    key: 'distinct',
    label: '三组均值明显不同',
    description: '组间差异远大于组内波动：F 很大，p 很小',
    groups: [
      [10, 12, 11, 13, 12],
      [20, 18, 22, 21, 19],
      [30, 32, 28, 31, 33],
    ],
  },
  {
    key: 'same',
    label: '三组几乎相同',
    description: '组间差异淹没在组内波动里：F 很小，不能拒绝原假设',
    groups: [
      [10, 12, 11, 13],
      [11, 13, 10, 12],
      [12, 10, 13, 11],
    ],
  },
  {
    key: 'hetero',
    label: '组内方差差异极大',
    description: '各组波动幅度相差悬殊：同方差前提不满足，经典 F 检验不可靠',
    groups: [
      [20, 20, 21, 20, 19],
      [10, 30, 50, 20, 40],
      [22, 21, 23, 22, 21],
    ],
  },
  {
    key: 'tiny',
    label: '样本量极小（每组 1 个）',
    description: '组内平方和为 0、组内自由度为 0：F 与 p 都不可得',
    groups: [[12], [18], [25]],
  },
  {
    key: 'unbalanced',
    label: '各组样本量不等',
    description: '不平衡设计：组均值仍可比，但方差的稳健性变差',
    groups: [
      [10, 12, 11],
      [20, 21, 19, 22, 20, 23, 18],
      [30, 31, 29, 33],
    ],
  },
]

// ==== PURE-MATH-END ====

/* ============================================================
   绘图类型
   ============================================================ */

/** 虚线样式 */
type DashStyle = 'solid' | 'dot' | 'dash' | 'longdash' | 'dashdot'

/** 一条 trace 的描述：只写本页真正用到的字段 */
interface Trace {
  x?: Array<number | null>
  y?: Array<number | null>
  type?: 'scatter'
  mode?: 'lines' | 'markers' | 'lines+markers'
  name?: string
  text?: string[]
  line?: { color?: string; width?: number; dash?: DashStyle }
  marker?: {
    color?: string
    size?: number | number[]
    symbol?: string
    opacity?: number
  }
  hoverinfo?: string
  showlegend?: boolean
}

/** 图上标注：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

/** 可选的显著性水平 */
const ALPHA_LEVELS = [0.01, 0.05, 0.1]

/** 方差分析的三组标签与配色 */
const GROUP_LABELS = ['A', 'B', 'C']
const GROUP_COLORS = [CINNABAR, INDIGO, MALACHITE]

/** 回归动画走完一遍的时长（毫秒），实际时长再除以速度 */
const REG_ANIMATION_MS = 6000
/** 方差分析动画走完一遍的时长 */
const ANOVA_ANIMATION_MS = 6000

/** 抓住数据点的像素半径 */
const GRAB_RADIUS_PX = 14

/** 数值展示：null 一律显示「不可得」，无穷显示 ±∞ */
function show(value: number | null | undefined, digits = 4): string {
  if (value === null || value === undefined) return '不可得'
  if (value === Number.POSITIVE_INFINITY) return '+∞'
  if (value === Number.NEGATIVE_INFINITY) return '−∞'
  return fmt(value, digits)
}

/** 判断分享参数里的回归点集是否合法 */
function isPointPairList(value: unknown): value is number[][] {
  if (!Array.isArray(value)) return false
  if (value.length < 2 || value.length > 24) return false
  return value.every(
    (pair) =>
      Array.isArray(pair) &&
      pair.length === 2 &&
      pair.every((item) => typeof item === 'number' && Number.isFinite(item))
  )
}

/** 判断分享参数里的方差分析数据是否合法 */
function isGroupList(value: unknown): value is number[][] {
  if (!Array.isArray(value) || value.length !== 3) return false
  return value.every(
    (group) =>
      Array.isArray(group) &&
      group.length >= 1 &&
      group.length <= 12 &&
      group.every((item) => typeof item === 'number' && Number.isFinite(item))
  )
}

/**
 * 进度动画：requestAnimationFrame 驱动 progress 从 0 走到 1。
 * 默认 progress = 1（铺满），点播放才从 0 重来。
 */
function useProgressAnimation(durationMs: number) {
  const [progress, setProgress] = useState(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)

  useEffect(() => {
    if (!isPlaying) return undefined
    let frame = 0
    let last: number | null = null
    const duration = durationMs / speed

    const tick = (now: number) => {
      if (last !== null) {
        const next = Math.min(1, progressRef.current + (now - last) / duration)
        progressRef.current = next
        setProgress(next)
        if (next >= 1) {
          setIsPlaying(false)
          return
        }
      }
      last = now
      frame = requestAnimationFrame(tick)
    }

    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [isPlaying, speed, durationMs])

  const play = useCallback(() => {
    if (progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying(true)
  }, [])

  const reset = useCallback(() => {
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }, [])

  const seek = useCallback((value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }, [])

  return { progress, isPlaying, speed, setSpeed, play, reset, seek }
}

export default function RegressionAnova() {
  /* ---------------- 分享状态 ---------------- */
  // 分享的是「决定图形」的四件事：当前主题、回归数据、方差分析数据、显著性水平。
  // 动画进度、播放状态、缩放与悬停都不进链接。
  const { initial: shared, publish: publishShare } = useShareState({
    tab: 'reg',
    ds: 'linear',
    pt: '',
    ag: 'distinct',
    gv: '',
    al: 0.05,
  })

  const sharedTab = shared.tab === 'anova' ? 'anova' : 'reg'
  const sharedAlpha = ALPHA_LEVELS.includes(shared.al) ? shared.al : 0.05
  const sharedPoints = parseJsonParam<number[][] | null>(shared.pt, null, isPointPairList)
  const sharedGroups = parseJsonParam<number[][] | null>(shared.gv, null, isGroupList)
  const sharedRegPreset = REG_PRESETS.find((preset) => preset.key === shared.ds) ?? REG_PRESETS[0]
  const sharedAnovaPreset =
    ANOVA_PRESETS.find((preset) => preset.key === shared.ag) ?? ANOVA_PRESETS[0]

  const [tab, setTab] = useState<'reg' | 'anova'>(sharedTab)
  const [alpha, setAlpha] = useState(sharedAlpha)
  const [points, setPoints] = useState<DataPoint[]>(() =>
    sharedPoints
      ? sharedPoints.map((pair) => ({ x: pair[0], y: pair[1] }))
      : sharedRegPreset.points.map((point) => ({ ...point }))
  )
  const [groups, setGroups] = useState<number[][]>(() =>
    sharedGroups
      ? sharedGroups.map((group) => [...group])
      : sharedAnovaPreset.groups.map((group) => [...group])
  )
  const [regPresetKey, setRegPresetKey] = useState<string>(() =>
    sharedPoints ? '' : sharedRegPreset.key
  )
  const [anovaPresetKey, setAnovaPresetKey] = useState<string>(() =>
    sharedGroups ? '' : sharedAnovaPreset.key
  )

  /** 选中的数据点序号（回归） */
  const [selectedIndex, setSelectedIndex] = useState<number | null>(null)
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  const regAnimation = useProgressAnimation(REG_ANIMATION_MS)
  const anovaAnimation = useProgressAnimation(ANOVA_ANIMATION_MS)

  /* ---------------- 参数回写 ---------------- */
  // 数据变了就同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      tab,
      ds: regPresetKey || 'linear',
      pt: regPresetKey ? '' : JSON.stringify(points.map((point) => [point.x, point.y])),
      ag: anovaPresetKey || 'distinct',
      gv: anovaPresetKey ? '' : JSON.stringify(groups),
      al: alpha,
    })
  }, [tab, regPresetKey, points, anovaPresetKey, groups, alpha, publishShare])

  // 换主题时回到默认视野
  useEffect(() => {
    setViewRange(null)
    setSelectedIndex(null)
  }, [tab])

  /* ---------------- 回归统计 ---------------- */
  // 动画只揭示前若干个点，直线与所有读数都跟着已加入的点走
  const revealedCount = Math.min(
    points.length,
    Math.max(0, Math.round(regAnimation.progress * points.length))
  )
  const revealedPoints = useMemo(() => points.slice(0, revealedCount), [points, revealedCount])
  const regStats = useMemo(() => computeRegression(revealedPoints), [revealedPoints])

  /** 回归默认视野：框住全部数据与拟合直线（用全部点，动画揭示时不缩放） */
  const regDefaultView = useMemo<ViewRange | null>(() => {
    if (points.length === 0) return null
    const xs = points.map((point) => point.x)
    const ys = points.map((point) => point.y)
    if (regStats.slope !== null && regStats.intercept !== null) {
      for (const x of xs) ys.push(regStats.intercept + regStats.slope * x)
    }
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    const padX = (maxX - minX) * 0.12 || 1
    const padY = (maxY - minY) * 0.15 || 1
    return {
      x: [minX - padX, maxX + padX],
      y: [minY - padY, maxY + padY],
    }
  }, [points, regStats.slope, regStats.intercept])

  /* ---------------- 方差分析统计 ---------------- */
  const anovaStats = useMemo(() => computeAnova(groups, alpha), [groups, alpha])

  /** 方差分析默认视野：框住三组数据与总均值 */
  const anovaDefaultView = useMemo<ViewRange | null>(() => {
    const all: number[] = []
    for (const group of groups) all.push(...group)
    if (all.length === 0) return null
    const minY = Math.min(...all)
    const maxY = Math.max(...all)
    const padY = (maxY - minY) * 0.18 || 1
    return {
      x: [-0.5, GROUP_LABELS.length - 0.5],
      y: [minY - padY, maxY + padY],
    }
  }, [groups])

  /* ---------------- 拖动数据点 ---------------- */
  const graphDivRef = useRef<(HTMLElement & { _fullLayout?: unknown }) | null>(null)
  const pointsRef = useRef(points)
  pointsRef.current = points
  const draggingRef = useRef<number | null>(null)
  // 拖动过程中要固定视野，否则默认视野随数据变化会让点跟着跳
  const defaultViewRef = useRef<ViewRange | null>(regDefaultView)
  defaultViewRef.current = regDefaultView
  const viewRangeRef = useRef<ViewRange | null>(viewRange)
  viewRangeRef.current = viewRange

  useEffect(() => {
    const element = graphDivRef.current
    if (!element || tab !== 'reg') return undefined

    const axes = () => {
      const layout = element._fullLayout as
        | {
            xaxis?: {
              _offset?: number
              p2d?: (px: number) => number
              d2p?: (v: number) => number
            }
            yaxis?: {
              _offset?: number
              p2d?: (px: number) => number
              d2p?: (v: number) => number
            }
          }
        | undefined
      return { x: layout?.xaxis, y: layout?.yaxis }
    }

    /** 屏幕像素 → 数据坐标 */
    const toData = (clientX: number, clientY: number) => {
      const { x: xa, y: ya } = axes()
      if (!xa || !ya || typeof xa.p2d !== 'function' || typeof ya.p2d !== 'function') {
        return null
      }
      const rect = element.getBoundingClientRect()
      const x = xa.p2d(clientX - rect.left - (xa._offset ?? 0))
      const y = ya.p2d(clientY - rect.top - (ya._offset ?? 0))
      if (!Number.isFinite(x) || !Number.isFinite(y)) return null
      return { x, y }
    }

    /** 找到离指针最近的数据点 */
    const nearestIndex = (clientX: number, clientY: number) => {
      const { x: xa, y: ya } = axes()
      if (!xa || !ya || typeof xa.d2p !== 'function' || typeof ya.d2p !== 'function') {
        return -1
      }
      const rect = element.getBoundingClientRect()
      const px = clientX - rect.left
      const py = clientY - rect.top
      let best = -1
      let bestDistance = GRAB_RADIUS_PX * GRAB_RADIUS_PX
      pointsRef.current.forEach((point, index) => {
        const pointX = (xa._offset ?? 0) + xa.d2p!(point.x)
        const pointY = (ya._offset ?? 0) + ya.d2p!(point.y)
        const distance = (pointX - px) * (pointX - px) + (pointY - py) * (pointY - py)
        if (distance < bestDistance) {
          bestDistance = distance
          best = index
        }
      })
      return best
    }

    const handleDown = (event: MouseEvent) => {
      if (event.button !== 0) return
      const index = nearestIndex(event.clientX, event.clientY)
      if (index < 0) return
      // 抓住数据点时拦下 Plotly 自己的平移，否则会一边拖点一边拖图
      event.preventDefault()
      event.stopPropagation()
      draggingRef.current = index
      setSelectedIndex(index)
      // 固定视野：拖动过程中默认视野跟着数据变会让点跳位
      if (!viewRangeRef.current && defaultViewRef.current) {
        setViewRange(defaultViewRef.current)
      }
    }

    const handleMove = (event: MouseEvent) => {
      const index = draggingRef.current
      if (index === null) return
      const target = toData(event.clientX, event.clientY)
      if (!target) return
      setPoints((current) =>
        current.map((point, i) => (i === index ? { x: target.x, y: target.y } : point))
      )
    }

    const handleUp = () => {
      draggingRef.current = null
    }

    element.addEventListener('mousedown', handleDown, true)
    window.addEventListener('mousemove', handleMove)
    window.addEventListener('mouseup', handleUp)
    return () => {
      element.removeEventListener('mousedown', handleDown, true)
      window.removeEventListener('mousemove', handleMove)
      window.removeEventListener('mouseup', handleUp)
    }
  }, [tab])

  /* ---------------- 回归绘图数据 ---------------- */
  const regTrace: Trace[] = []
  if (tab === 'reg') {
    // 已加入的点
    regTrace.push({
      x: revealedPoints.map((point) => point.x),
      y: revealedPoints.map((point) => point.y),
      type: 'scatter',
      mode: 'markers',
      name: '观测值',
      marker: {
        color: CINNABAR,
        size: revealedPoints.map((_, index) => (index === selectedIndex ? 15 : 10)),
      },
      text: revealedPoints.map((point) => `x = ${fmt(point.x, 3)}，y = ${fmt(point.y, 3)}`),
      hoverinfo: 'text',
      showlegend: false,
    })
    // 还没加入的点（淡化）
    if (revealedCount < points.length) {
      regTrace.push({
        x: points.slice(revealedCount).map((point) => point.x),
        y: points.slice(revealedCount).map((point) => point.y),
        type: 'scatter',
        mode: 'markers',
        name: '待加入',
        marker: { color: INK_3, size: 7, opacity: 0.35 },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }
    // 最小二乘直线与残差竖线
    if (regStats.slope !== null && regStats.intercept !== null && revealedPoints.length >= 2) {
      const x0 = Math.min(...revealedPoints.map((point) => point.x))
      const x1 = Math.max(...revealedPoints.map((point) => point.x))
      regTrace.push({
        x: [x0, x1],
        y: [regStats.intercept + regStats.slope * x0, regStats.intercept + regStats.slope * x1],
        type: 'scatter',
        mode: 'lines',
        name: '最小二乘直线',
        line: { color: INDIGO, width: 2.5 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      const residualX: (number | null)[] = []
      const residualY: (number | null)[] = []
      for (const point of revealedPoints) {
        const fitted = regStats.intercept + regStats.slope * point.x
        residualX.push(point.x, point.x, null)
        residualY.push(point.y, fitted, null)
      }
      regTrace.push({
        x: residualX,
        y: residualY,
        type: 'scatter',
        mode: 'lines',
        name: '残差',
        line: { color: GAMBOGE, width: 1.5 },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }
    // 均值点 (x̄, ȳ)：回归直线必过这一点
    if (regStats.meanX !== null && regStats.meanY !== null) {
      regTrace.push({
        x: [regStats.meanX],
        y: [regStats.meanY],
        type: 'scatter',
        mode: 'markers',
        name: '均值点',
        marker: { color: MALACHITE, size: 13, symbol: 'diamond' },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }
  }

  const regAnnotations: Annotation[] = []
  if (tab === 'reg') {
    if (regStats.slope !== null && regStats.intercept !== null) {
      regAnnotations.push({
        ...labelStyle(INDIGO),
        xref: 'paper',
        x: 0.99,
        y: 0.97,
        xanchor: 'right',
        yanchor: 'top',
        text: `ŷ = ${fmt(regStats.intercept, 3)} + ${fmt(regStats.slope, 3)} x`,
      })
    }
    if (regStats.meanX !== null && regStats.meanY !== null) {
      regAnnotations.push({
        ...labelStyle(MALACHITE),
        x: regStats.meanX,
        y: regStats.meanY,
        xanchor: 'left',
        yanchor: 'bottom',
        text: `(x̄, ȳ) = (${fmt(regStats.meanX, 3)}, ${fmt(regStats.meanY, 3)})`,
      })
    }
  }

  const regLayout = {
    uirevision: 'reg-' + tab,
    xaxis: axisWithView(
      { title: 'x', zeroline: false, showspikes: false },
      viewRange?.x ?? regDefaultView?.x
    ),
    yaxis: axisWithView(
      { title: 'y', zeroline: true, showspikes: false },
      viewRange?.y ?? regDefaultView?.y
    ),
    showlegend: false,
    hovermode: 'closest',
    dragmode: 'pan',
    autosize: true,
    annotations: regAnnotations,
    margin: { t: 28, r: 28, b: 52, l: 64 },
  }

  /* ---------------- 方差分析绘图数据 ---------------- */
  const anovaTrace: Trace[] = []
  const anovaAnnotations: Annotation[] = []
  if (tab === 'anova') {
    const collapse = anovaAnimation.progress
    const grandMean = anovaStats.grandMean ?? 0

    groups.forEach((group, gi) => {
      const color = GROUP_COLORS[gi]
      const groupMean = anovaStats.groupMeans[gi]
      if (!Number.isFinite(groupMean)) return
      const jitter = group.map((_, index) =>
        group.length === 1 ? 0 : (index - (group.length - 1) / 2) * 0.055
      )
      const xs = group.map((_, index) => gi + jitter[index])

      // 原始观测位置（浅色），永远可见，用来显示组内离差
      anovaTrace.push({
        x: xs,
        y: group,
        type: 'scatter',
        mode: 'markers',
        name: `组 ${GROUP_LABELS[gi]}（原始）`,
        marker: { color: INK_3, size: 9, symbol: 'circle-open', opacity: 0.8 },
        text: group.map((value) => `组 ${GROUP_LABELS[gi]}：${fmt(value, 3)}`),
        hoverinfo: 'text',
        showlegend: false,
      })
      // 动画中的点：随进度收拢到本组均值
      anovaTrace.push({
        x: xs,
        y: group.map((value) => groupMean + (value - groupMean) * (1 - collapse)),
        type: 'scatter',
        mode: 'markers',
        name: `组 ${GROUP_LABELS[gi]}`,
        marker: { color, size: 11 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      // 组内离差：原始点 → 本组均值
      const devX: (number | null)[] = []
      const devY: (number | null)[] = []
      group.forEach((value, index) => {
        devX.push(xs[index], xs[index], null)
        devY.push(value, groupMean, null)
      })
      anovaTrace.push({
        x: devX,
        y: devY,
        type: 'scatter',
        mode: 'lines',
        name: '组内离差',
        line: { color: GAMBOGE, width: 1.4 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      // 组均值线
      anovaTrace.push({
        x: [gi - 0.3, gi + 0.3],
        y: [groupMean, groupMean],
        type: 'scatter',
        mode: 'lines',
        name: `组 ${GROUP_LABELS[gi]} 均值`,
        line: { color, width: 3 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      // 组间差异：组均值 → 总均值
      anovaTrace.push({
        x: [gi + 0.34, gi + 0.34],
        y: [groupMean, grandMean],
        type: 'scatter',
        mode: 'lines',
        name: '组间差异',
        line: { color: PURPLE, width: 2 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      anovaAnnotations.push({
        ...labelStyle(color),
        x: gi - 0.32,
        y: groupMean,
        xanchor: 'right',
        yanchor: 'middle',
        text: `ȳ${GROUP_LABELS[gi]} = ${fmt(groupMean, 3)}`,
      })
    })

    // 总均值线
    if (anovaStats.grandMean !== null) {
      anovaTrace.push({
        x: [-0.45, GROUP_LABELS.length - 0.55],
        y: [grandMean, grandMean],
        type: 'scatter',
        mode: 'lines',
        name: '总均值',
        line: { color: INK_2, width: 2, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      })
      anovaAnnotations.push({
        ...labelStyle(INK),
        xref: 'paper',
        x: 0.99,
        y: grandMean,
        xanchor: 'right',
        yanchor: 'bottom',
        text: `总均值 ȳ = ${fmt(grandMean, 3)}`,
      })
    }
  }

  const anovaLayout = {
    uirevision: 'anova-' + tab,
    xaxis: axisWithView(
      {
        title: '组',
        tickmode: 'array',
        tickvals: GROUP_LABELS.map((_, index) => index),
        ticktext: GROUP_LABELS.map((label) => `组 ${label}`),
        zeroline: false,
        showspikes: false,
      },
      viewRange?.x ?? anovaDefaultView?.x
    ),
    yaxis: axisWithView(
      { title: '观测值', zeroline: true, showspikes: false },
      viewRange?.y ?? anovaDefaultView?.y
    ),
    showlegend: false,
    hovermode: 'closest',
    dragmode: 'pan',
    autosize: true,
    annotations: anovaAnnotations,
    margin: { t: 28, r: 28, b: 52, l: 64 },
  }

  const plotData = tab === 'reg' ? regTrace : anovaTrace
  const plotLayout = tab === 'reg' ? regLayout : anovaLayout

  /* ---------------- 交互处理 ---------------- */
  const applyRegPreset = (preset: RegPreset) => {
    setPoints(preset.points.map((point) => ({ ...point })))
    setRegPresetKey(preset.key)
    setSelectedIndex(null)
    setViewRange(null)
    regAnimation.seek(1)
  }

  const applyAnovaPreset = (preset: AnovaPreset) => {
    const next = preset.groups.map((group) => [...group])
    setGroups(next)
    setGroupDrafts(next.map((group) => group.join(', ')))
    setAnovaPresetKey(preset.key)
    setViewRange(null)
    anovaAnimation.seek(1)
  }

  const addPoint = () => {
    setPoints((current) => {
      if (current.length === 0) return [{ x: 0, y: 0 }]
      const centerX = mean(current.map((point) => point.x))
      const centerY = mean(current.map((point) => point.y))
      return [...current, { x: centerX, y: centerY }]
    })
    setRegPresetKey('')
    regAnimation.seek(1)
  }

  const removePoint = () => {
    setPoints((current) => {
      if (current.length <= 2) return current
      const index = selectedIndex ?? current.length - 1
      return current.filter((_, i) => i !== index)
    })
    setSelectedIndex(null)
    setRegPresetKey('')
    regAnimation.seek(1)
  }

  /** 方差分析：三组数据的文本草稿（逗号分隔） */
  const [groupDrafts, setGroupDrafts] = useState<string[]>(() =>
    groups.map((group) => group.join(', '))
  )
  const [groupError, setGroupError] = useState<string | null>(null)

  const commitGroup = (index: number, text: string) => {
    const parts = text
      .split(/[,，;；\s]+/)
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
    const values = parts.map((part) => Number(part))
    if (
      values.length === 0 ||
      values.length > 12 ||
      values.some((value) => !Number.isFinite(value))
    ) {
      setGroupError(`第 ${index + 1} 组的数值无效：请填 1–12 个有限数字，用逗号分隔`)
      setGroupDrafts((current) =>
        current.map((draft, i) => (i === index ? groups[i].join(', ') : draft))
      )
      return
    }
    setGroupError(null)
    setGroups((current) => current.map((group, i) => (i === index ? values : group)))
    setGroupDrafts((current) =>
      current.map((draft, i) => (i === index ? values.join(', ') : draft))
    )
    setAnovaPresetKey('')
  }

  const addObservation = (index: number) => {
    setGroups((current) =>
      current.map((group, i) => {
        if (i !== index || group.length >= 12) return group
        return [...group, round3(mean(group))]
      })
    )
    setGroupDrafts((current) =>
      current.map((draft, i) =>
        i === index ? groups[i].concat(round3(mean(groups[i]))).join(', ') : draft
      )
    )
    setAnovaPresetKey('')
  }

  const removeObservation = (index: number) => {
    setGroups((current) =>
      current.map((group, i) => (i === index && group.length > 1 ? group.slice(0, -1) : group))
    )
    setGroupDrafts((current) =>
      current.map((draft, i) => (i === index ? groups[i].slice(0, -1).join(', ') : draft))
    )
    setAnovaPresetKey('')
  }

  /* ---------------- 状态文案（全部由数据判断） ---------------- */
  const regStatus = (() => {
    if (regStats.n < 2) return '数据点不足，先加入数据或点播放'
    if (regStats.r2 === null) return 'y 没有变异，相关系数不可得'
    const parts = [`r² = ${fmt(regStats.r2, 4)}`]
    if (regStats.r2 >= 0.9) parts.push('线性关系很强')
    else if (regStats.r2 >= 0.6) parts.push('线性关系中等')
    else if (regStats.r2 >= 0.3) parts.push('线性关系偏弱')
    else parts.push('线性关系很弱')
    if (regStats.pValue !== null && regStats.pValue < alpha) {
      parts.push(`斜率显著（p = ${fmt(regStats.pValue, 4)} < α = ${alpha}）`)
    } else if (regStats.pValue !== null) {
      parts.push(`斜率不显著（p = ${fmt(regStats.pValue, 4)}）`)
    } else {
      parts.push(regStats.issue ?? 't 检验不可得')
    }
    return parts.join(' · ')
  })()

  const anovaStatus = (() => {
    if (anovaStats.issue) return anovaStats.issue
    if (anovaStats.fStat === null || anovaStats.pValue === null) return 'F 检验不可得'
    const reject = anovaStats.fStat > (anovaStats.fCrit ?? Number.POSITIVE_INFINITY)
    const parts = [
      `F = ${fmt(anovaStats.fStat, 4)}`,
      `p = ${fmt(anovaStats.pValue, 4)}`,
      reject ? '拒绝 H₀：三组均值存在显著差异' : '不拒绝 H₀：尚不能认为三组均值不同',
    ]
    if (anovaStats.varianceRatio !== null && anovaStats.varianceRatio > 9) {
      parts.push('组内方差不齐，同方差前提不满足')
    }
    return parts.join(' · ')
  })()

  /* ---------------- 读数条 ---------------- */
  const renderRegReadout = () => {
    const reject = regStats.pValue !== null && regStats.pValue < alpha
    return (
      <div className="viz-readout" aria-label="回归实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前样本的最小二乘回归</span>
          <span className="viz-readout-formula">
            ŷ = a + b x，b = Sxy/Sxx，a = ȳ − b x̄，r² = SSR/SST
          </span>
        </div>

        <span className="viz-readout-side" style={{ color: INDIGO }}>
          回归系数
        </span>
        <span className="viz-readout-cell">
          斜率 b = <b>{show(regStats.slope)}</b>
        </span>
        <span className="viz-readout-cell">
          截距 a = <b>{show(regStats.intercept)}</b>
        </span>
        <span className="viz-readout-cell">
          r = <b>{show(regStats.r, 4)}</b>
        </span>

        <span className="viz-readout-side" style={{ color: GAMBOGE }}>
          平方和
        </span>
        <span className="viz-readout-cell">
          r² = SSR/SST = <b>{show(regStats.r2)}</b>
        </span>
        <span className="viz-readout-cell">
          SSR = <b>{show(regStats.ssr)}</b>
        </span>
        <span className="viz-readout-cell">
          SSE = <b>{show(regStats.sse)}</b>
        </span>

        <span className="viz-readout-side" style={{ color: MALACHITE }}>
          误差
        </span>
        <span className="viz-readout-cell">
          SST = <b>{show(regStats.sst)}</b>
        </span>
        <span className="viz-readout-cell">
          MSE = <b>{show(regStats.mse)}</b>
        </span>
        <span className="viz-readout-cell">
          SE(b) = <b>{show(regStats.seSlope)}</b>
        </span>

        <span className="viz-readout-side" style={{ color: CINNABAR }}>
          显著性
        </span>
        <span className="viz-readout-cell">
          t = <b>{show(regStats.tStat)}</b>
        </span>
        <span className="viz-readout-cell">
          p = <b>{show(regStats.pValue)}</b>
        </span>
        <span
          className={'viz-readout-cell ' + (regStats.pValue === null ? '' : reject ? 'ok' : 'bad')}
        >
          {regStats.pValue === null
            ? (regStats.issue ?? 't 检验不可得')
            : reject
              ? `斜率显著（p < α = ${alpha}）✓`
              : `斜率不显著（p ≥ α = ${alpha}）✗`}
        </span>

        <span className="viz-readout-side" style={{ color: AZURITE }}>
          样本
        </span>
        <span className="viz-readout-cell">
          已加入 <b>{regStats.n}</b> / {points.length} 个点
        </span>
        <span className="viz-readout-cell">
          (x̄, ȳ) ={' '}
          <b>
            {show(regStats.meanX, 3)}, {show(regStats.meanY, 3)}
          </b>
        </span>
        <span className="viz-readout-cell">
          自由度 df = <b>{regStats.df ?? '不可得'}</b>
        </span>
      </div>
    )
  }

  const renderAnovaReadout = () => {
    const reject =
      anovaStats.fStat !== null && anovaStats.fCrit !== null && anovaStats.fStat > anovaStats.fCrit
    const hetero = anovaStats.varianceRatio !== null && anovaStats.varianceRatio > 9
    return (
      <div className="viz-readout" aria-label="方差分析实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">单因素方差分析（H₀：μ₁ = μ₂ = μ₃）</span>
          <span className="viz-readout-formula">F = MSB/MSW = (SSB/(k−1))/(SSW/(n−k))</span>
        </div>

        <span className="viz-readout-side" style={{ color: CINNABAR }}>
          组间
        </span>
        <span className="viz-readout-cell">
          SSB = <b>{show(anovaStats.ssb)}</b>
        </span>
        <span className="viz-readout-cell">
          df = <b>{anovaStats.dfBetween ?? '不可得'}</b>
        </span>
        <span className="viz-readout-cell">
          MSB = <b>{show(anovaStats.msb)}</b>
        </span>

        <span className="viz-readout-side" style={{ color: INDIGO }}>
          组内
        </span>
        <span className="viz-readout-cell">
          SSW = <b>{show(anovaStats.ssw)}</b>
        </span>
        <span className="viz-readout-cell">
          df = <b>{anovaStats.dfWithin ?? '不可得'}</b>
        </span>
        <span className="viz-readout-cell">
          MSW = <b>{show(anovaStats.msw)}</b>
        </span>

        <span className="viz-readout-side" style={{ color: MALACHITE }}>
          统计量
        </span>
        <span className="viz-readout-cell">
          F = <b>{show(anovaStats.fStat)}</b>
        </span>
        <span className="viz-readout-cell">
          p = <b>{show(anovaStats.pValue)}</b>
        </span>
        <span className="viz-readout-cell">
          F<sub>临界</sub> = <b>{show(anovaStats.fCrit, 4)}</b>
        </span>

        <span className="viz-readout-side" style={{ color: GAMBOGE }}>
          判定
        </span>
        <span
          className={'viz-readout-cell ' + (anovaStats.fStat === null ? '' : reject ? 'ok' : 'bad')}
        >
          {anovaStats.issue
            ? anovaStats.issue
            : reject
              ? 'F > F 临界，拒绝 H₀ ✓'
              : 'F ≤ F 临界，不拒绝 H₀ ✗'}
        </span>
        <span className="viz-readout-cell">
          k = <b>{anovaStats.k}</b> 组，n = <b>{anovaStats.n}</b> 个观测
        </span>
        <span className={'viz-readout-cell ' + (hetero ? 'bad' : '')}>
          组内方差比 ={' '}
          <b>{anovaStats.varianceRatio === null ? '不可得' : fmt(anovaStats.varianceRatio, 3)}</b>
          {hetero ? '（方差不齐）' : ''}
        </span>

        <span className="viz-readout-side" style={{ color: PURPLE }}>
          组均值
        </span>
        <span className="viz-readout-cell">
          ȳ<sub>A</sub> = <b>{show(anovaStats.groupMeans[0], 3)}</b>
        </span>
        <span className="viz-readout-cell">
          ȳ<sub>B</sub> = <b>{show(anovaStats.groupMeans[1], 3)}</b>
        </span>
        <span className="viz-readout-cell">
          ȳ<sub>C</sub> = <b>{show(anovaStats.groupMeans[2], 3)}</b>
        </span>
      </div>
    )
  }

  /* ---------------- 控制面板 ---------------- */
  const tabBar = (
    <TabBar
      tabs={[
        { key: 'reg', label: '一元线性回归' },
        { key: 'anova', label: '单因素方差分析' },
      ]}
      active={tab}
      onChange={(key) => setTab(key as 'reg' | 'anova')}
      label="切换主题"
    />
  )

  const renderControls = () => {
    if (tab === 'reg') {
      return (
        <ControlPanel
          title="回归实验"
          subtitle="调整数据点，看最小二乘直线与拟合优度"
          footer={
            <div className="limit-animation-controls">
              <button
                className={'btn btn-primary btn-sm ' + (regAnimation.isPlaying ? 'btn-active' : '')}
                onClick={regAnimation.play}
              >
                {regAnimation.isPlaying ? '暂停' : '播放：逐点加入'}
              </button>
              <button className="btn btn-secondary btn-sm" onClick={regAnimation.reset}>
                重置
              </button>
              <div className="limit-speed-control">
                <label>速度</label>
                <input
                  type="range"
                  min="0.5"
                  max="3"
                  step="0.5"
                  value={regAnimation.speed}
                  onChange={(event) => regAnimation.setSpeed(parseFloat(event.target.value))}
                />
              </div>
              <div className="limit-scrub-control">
                <label>加入进度</label>
                <input
                  type="range"
                  min="0"
                  max="1"
                  step="0.005"
                  value={regAnimation.progress}
                  onChange={(event) => regAnimation.seek(parseFloat(event.target.value))}
                />
              </div>
            </div>
          }
        >
          {tabBar}

          <div className="form-section">
            <h4 className="form-section-title">预设数据集</h4>
            <div className="limit-example-chips">
              {REG_PRESETS.map((preset) => (
                <button
                  key={preset.key}
                  className={'limit-example-chip ' + (regPresetKey === preset.key ? 'active' : '')}
                  onClick={() => applyRegPreset(preset)}
                  title={preset.description}
                >
                  <span className="limit-example-name">{preset.label}</span>
                  <span className="limit-example-desc">{preset.description}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="form-section">
            <h4 className="form-section-title">数据点</h4>
            <div className="form-group">
              <label>当前点数</label>
              <div className="slider-container">
                <span className="slider-value">{points.length} 个</span>
              </div>
            </div>
            <div className="limit-animation-controls">
              <button className="btn btn-secondary btn-sm" onClick={addPoint}>
                ＋ 增加数据点
              </button>
              <button
                className="btn btn-secondary btn-sm"
                onClick={removePoint}
                disabled={points.length <= 2}
              >
                － 删除选中点
              </button>
            </div>
            <p className="form-helper">
              直接在图上拖动任意一个数据点即可改变数据；新点从样本中心出发，拖到你想放的位置。
              {selectedIndex !== null && ` 当前选中第 ${selectedIndex + 1} 个点。`}
            </p>
          </div>

          <div className="form-section">
            <h4 className="form-section-title">显著性水平 α</h4>
            <div className="form-group">
              <select value={alpha} onChange={(event) => setAlpha(Number(event.target.value))}>
                {ALPHA_LEVELS.map((level) => (
                  <option key={level} value={level}>
                    α = {level}
                  </option>
                ))}
              </select>
            </div>
          </div>
        </ControlPanel>
      )
    }

    return (
      <ControlPanel
        title="方差分析实验"
        subtitle="改三组数据，看 F 检验的结论怎么变"
        footer={
          <div className="limit-animation-controls">
            <button
              className={'btn btn-primary btn-sm ' + (anovaAnimation.isPlaying ? 'btn-active' : '')}
              onClick={anovaAnimation.play}
            >
              {anovaAnimation.isPlaying ? '暂停' : '播放：收拢到组均值'}
            </button>
            <button className="btn btn-secondary btn-sm" onClick={anovaAnimation.reset}>
              重置
            </button>
            <div className="limit-speed-control">
              <label>速度</label>
              <input
                type="range"
                min="0.5"
                max="3"
                step="0.5"
                value={anovaAnimation.speed}
                onChange={(event) => anovaAnimation.setSpeed(parseFloat(event.target.value))}
              />
            </div>
            <div className="limit-scrub-control">
              <label>收拢进度</label>
              <input
                type="range"
                min="0"
                max="1"
                step="0.005"
                value={anovaAnimation.progress}
                onChange={(event) => anovaAnimation.seek(parseFloat(event.target.value))}
              />
            </div>
          </div>
        }
      >
        {tabBar}

        <div className="form-section">
          <h4 className="form-section-title">预设数据集</h4>
          <div className="limit-example-chips">
            {ANOVA_PRESETS.map((preset) => (
              <button
                key={preset.key}
                className={'limit-example-chip ' + (anovaPresetKey === preset.key ? 'active' : '')}
                onClick={() => applyAnovaPreset(preset)}
                title={preset.description}
              >
                <span className="limit-example-name">{preset.label}</span>
                <span className="limit-example-desc">{preset.description}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="form-section">
          <h4 className="form-section-title">三组数据</h4>
          {groups.map((group, index) => (
            <div className="form-group" key={GROUP_LABELS[index]}>
              <label>
                <span style={{ color: GROUP_COLORS[index] }}>组 {GROUP_LABELS[index]}</span>
                （逗号分隔）
              </label>
              <input
                type="text"
                value={groupDrafts[index] ?? ''}
                onChange={(event) =>
                  setGroupDrafts((current) =>
                    current.map((draft, i) => (i === index ? event.target.value : draft))
                  )
                }
                onBlur={(event) => commitGroup(index, event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') commitGroup(index, event.currentTarget.value)
                }}
              />
              <div className="limit-animation-controls">
                <span className="slider-value">n = {group.length}</span>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => addObservation(index)}
                  disabled={group.length >= 12}
                >
                  ＋1 观测
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => removeObservation(index)}
                  disabled={group.length <= 1}
                >
                  －1 观测
                </button>
              </div>
            </div>
          ))}
          {groupError && (
            <p className="viz-note" role="alert">
              {groupError}
            </p>
          )}
        </div>

        <div className="form-section">
          <h4 className="form-section-title">显著性水平 α</h4>
          <div className="form-group">
            <select value={alpha} onChange={(event) => setAlpha(Number(event.target.value))}>
              {ALPHA_LEVELS.map((level) => (
                <option key={level} value={level}>
                  α = {level}
                </option>
              ))}
            </select>
          </div>
        </div>
      </ControlPanel>
    )
  }

  /* ---------------- 说明栏 ---------------- */
  const renderInfoPanels = () => (
    <>
      <CollapsibleSection title="核心公式与判定" defaultExpanded={true}>
        {tab === 'reg' ? (
          <div>
            <div className="info-grid">
              <div className="info-item">
                <span>斜率</span>
                <span>b = Sxy / Sxx</span>
              </div>
              <div className="info-item">
                <span>截距</span>
                <span>a = ȳ − b x̄</span>
              </div>
              <div className="info-item">
                <span>相关系数</span>
                <span>r = Sxy / √(Sxx·Syy)</span>
              </div>
              <div className="info-item">
                <span>决定系数</span>
                <span>r² = SSR / SST</span>
              </div>
              <div className="info-item">
                <span>平方和分解</span>
                <span>SST = SSR + SSE</span>
              </div>
              <div className="info-item">
                <span>斜率检验</span>
                <span>t = b / √(MSE/Sxx)，df = n − 2</span>
              </div>
            </div>
            <p className="viz-note">
              最小二乘直线必过样本中心点 (x̄, ȳ)：把 x = x̄ 代入 ŷ = a + b x 得 ŷ = ȳ。
              图上的绿色菱形就是这个点，拖动任意数据点时它会跟着移动。 一元线性回归的整体 F
              检验与斜率的 t 检验等价：F = t²。
            </p>
            <p className="viz-note">
              决定系数 r² 只说明「线性模型解释了 y 的多少变异」：r 很大也可能来自一条弯曲的
              关系（相关不等于因果，更不能当作因果证据）；r² = 1 只说明这批点恰好共线，
              此时残差平方和为 0，误差方差无法估计，t 值发散、p = 0。
            </p>
          </div>
        ) : (
          <div>
            <div className="info-grid">
              <div className="info-item">
                <span>组间平方和</span>
                <span>SSB = Σ n_j(ȳ_j − ȳ)²</span>
              </div>
              <div className="info-item">
                <span>组内平方和</span>
                <span>SSW = Σ_j Σ_i (y_ij − ȳ_j)²</span>
              </div>
              <div className="info-item">
                <span>自由度</span>
                <span>dfB = k − 1，dfW = n − k</span>
              </div>
              <div className="info-item">
                <span>均方</span>
                <span>MSB = SSB/dfB，MSW = SSW/dfW</span>
              </div>
              <div className="info-item">
                <span>统计量</span>
                <span>F = MSB / MSW ~ F(dfB, dfW)</span>
              </div>
              <div className="info-item">
                <span>判定</span>
                <span>F &gt; F(1−α; dfB, dfW) 或 p &lt; α 则拒绝 H₀</span>
              </div>
            </div>
            <p className="viz-note">
              动画把每个点收拢到本组均值：组内波动（SSW）被抹平，剩下的组与组之间的距离 就是 SSB。F
              是「组间差异 ÷ 组内波动」的比值，组内波动越大，F 越小。 读数条里的 SSB、SSW 与 F
              始终按原始数据计算，不随动画改变。
            </p>
            <p className="viz-note">
              前提：各组观测相互独立、近似正态、且各组方差相等。当最大 / 最小组内方差
              明显偏大时（例如大于 9），同方差前提就站不住脚，经典 F 检验的结论不可靠， 应改用 Welch
              检验或 Kruskal–Wallis 秩和检验；样本量太小时 F 检验的功效很低。
            </p>
          </div>
        )}
      </CollapsibleSection>

      <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
        <p>
          {tab === 'reg' ? (
            <>
              <span style={{ color: CINNABAR }}>●</span> 已加入的观测点
              <br />
              <span style={{ color: INK_3 }}>○</span> 还没加入的点（动画进度未满时可见）
              <br />
              <span style={{ color: INDIGO }}>—</span> 最小二乘回归直线 ŷ = a + b x
              <br />
              <span style={{ color: GAMBOGE }}>│</span> 残差：观测值到直线的竖直线段
              <br />
              <span style={{ color: MALACHITE }}>◆</span> 均值点 (x̄, ȳ)，回归直线必过此点
            </>
          ) : (
            <>
              <span style={{ color: INK_3 }}>○</span> 原始观测位置（显示组内离差）
              <br />
              <span style={{ color: CINNABAR }}>●</span> 组 A 的点（动画中收拢到本组均值）
              <br />
              <span style={{ color: INDIGO }}>●</span> 组 B 的点
              <br />
              <span style={{ color: MALACHITE }}>●</span> 组 C 的点
              <br />
              <span style={{ color: GAMBOGE }}>│</span> 组内离差：观测值 → 本组均值
              <br />
              <span style={{ color: PURPLE }}>│</span> 组间差异：本组均值 → 总均值
              <br />
              <span style={{ color: INK_2 }}>--</span> 总均值 ȳ
            </>
          )}
        </p>
      </CollapsibleSection>

      <CollapsibleSection title="怎么用这一页" defaultExpanded={false}>
        <p className="viz-note">
          左侧改参数，图和读数条立刻跟着变；「复制链接」可以把当前状态（主题、数据、α）
          编码进网址，发给别人就能复现同一张图。动画进度、缩放与悬停不写进链接。
        </p>
        <p className="viz-note">
          所有数值都在浏览器里现算，不请求后端：回归用最小二乘闭式解，方差分析用 F
          分布的上尾概率与分位数；数值方法与 scipy.stats.linregress / f_oneway / f.ppf
          逐项核对一致。
        </p>
      </CollapsibleSection>
    </>
  )

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/probability"
        backLabel="返回概率论与数理统计"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '概率论与数理统计', path: '/subject/probability' },
          { label: '回归与方差分析' },
        ]}
        title="一元线性回归与单因素方差分析"
      />

      <VisualizationWorkspace
        visualizationTitle={tab === 'reg' ? '一元线性回归可视化' : '单因素方差分析可视化'}
        controls={renderControls()}
        visualization={
          <VisualizationCard
            title={tab === 'reg' ? '最小二乘回归直线与残差' : '组间差异与组内波动'}
            subtitle={
              tab === 'reg'
                ? '回归直线必过均值点 (x̄, ȳ)；拖动数据点即可改变拟合结果'
                : '把每个点收拢到本组均值，剩下的就是组间差异（SSB）'
            }
            rightAction={
              <div className="limit-status-badge-wrapper">
                <span
                  className={
                    'limit-status-badge ' +
                    (tab === 'reg'
                      ? regStats.issue
                        ? 'warning'
                        : 'success'
                      : anovaStats.issue
                        ? 'warning'
                        : anovaStats.fStat !== null &&
                            anovaStats.fCrit !== null &&
                            anovaStats.fStat > anovaStats.fCrit
                          ? 'success'
                          : 'warning')
                  }
                >
                  {tab === 'reg' ? regStatus : anovaStatus}
                </span>
              </div>
            }
          >
            <div className="viz-stage">
              {tab === 'reg' ? renderRegReadout() : renderAnovaReadout()}
              <div className="visualization-plot-wrapper">
                <Plot
                  data={plotData as unknown as PlotParams['data']}
                  layout={plotLayout as unknown as PlotParams['layout']}
                  config={{ responsive: true, scrollZoom: true }}
                  onInitialized={(_figure, div) => {
                    graphDivRef.current = div as HTMLElement & { _fullLayout?: unknown }
                  }}
                  onRelayout={(event: PlotRelayoutEvent) => {
                    const next = readViewRange(
                      event as unknown as Record<string, unknown>,
                      viewRange
                    )
                    if (next === 'reset') setViewRange(null)
                    else if (next) setViewRange(next)
                  }}
                  style={{ width: '100%', height: '100%' }}
                />
              </div>
            </div>
          </VisualizationCard>
        }
        infoPanels={renderInfoPanels()}
      />
    </div>
  )
}
