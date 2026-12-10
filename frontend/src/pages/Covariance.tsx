/**
 * 协方差与相关系数可视化
 *
 * 一条主线：把「两个变量一起变化」量化成两个数——协方差 Cov(X,Y) 与相关系数 ρ，
 * 并让它们随样本一起变化。
 *
 * 页面做的事：
 *   - 二维散点呈现样本（预设生成 + 可拖动个别点 + 可调样本量与随机种子）；
 *   - 以均值点 (x̄, ȳ) 为中心画 1σ 协方差椭圆与两条主轴，解释 |ρ| 如何把椭圆压扁；
 *   - 画回归方向参考线（最小二乘斜率 b = Cov/D(X)），以及 X+Y、X−Y 两个方向上的
 *     投影线段，把 D(X±Y) = D(X) + D(Y) ± 2Cov 这个恒等式画出来；
 *   - 读数条写出样本协方差、ρ、D(X)、D(Y)、D(X+Y)、D(X−Y)，并逐项核对恒等式；
 *   - 动画让样本点逐个揭示，统计量随样本量增大而稳定下来的过程一目了然。
 *
 * 全部计算在本地完成，不调用后端。
 *
 * 说明：下面这一段「纯计算核心」不依赖 React，整段可以原样抽到独立文件里跑数值核对。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import { parseJsonParam, useShareState } from '../lib/shareState'
import { fmt, labelStyle } from '../lib/plotAnnotations'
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
import { clamp, mulberry32, standardNormal } from '../utils/stats'

/* ===== 绘图类型：只写本页真正用到的字段 ===== */

/**
 * 一条 trace 的描述：只写本页真正用到的字段。
 * plotly 的 Data 是庞大的联合类型，页面里的字面量直接标注满足不了，
 * 这里用本页自己的宽松描述，交给 Plot 组件时统一断言。
 */
interface Trace {
  x?: Array<number | null>
  y?: Array<number | null>
  type?: string
  mode?: string
  name?: string
  line?: { color?: string; width?: number; dash?: string }
  marker?: {
    color?: string
    size?: number
    symbol?: string
    line?: { color?: string; width?: number }
  }
  fill?: string
  fillcolor?: string
  hoverinfo?: string
  showlegend?: boolean
}

/** 标注：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

/** Plotly 内部 API：坐标轴自带 p2d / d2p，用于像素↔数据换算 */
interface PlotlyAxisInternal {
  d2p: (value: number) => number
  p2d: (value: number) => number
  _offset: number
}

/** 图表节点的内部完整布局：只取本页用到的两个坐标轴 */
interface PlotlyFullLayout {
  xaxis: PlotlyAxisInternal
  yaxis: PlotlyAxisInternal
}

/* ===== 纯计算核心开始 ===== */

/** 生成模型 */
export type CovModel = 'normal' | 'quadratic' | 'outlier'

export interface CovSample {
  xs: number[]
  ys: number[]
}

/** 离群点预设里刻意插入的异常点：位置固定，便于复现与讲评 */
const OUTLIER_X = -3.4
export const OUTLIER_Y = 3.6

/**
 * 按模型生成一批样本。
 *
 * normal    ：X ~ N(0,1)，Z ~ N(0,1) 与 X 独立，Y = ρ₀·X + √(1−ρ₀²)·Z，总体 ρ = ρ₀；
 *             ρ₀ = ±1 时根号项为 0，样本严格落在一条直线上（椭圆退化成线段）。
 * quadratic ：X ~ U(−1,1)，Y = X²。总体上 E(XY) = 0（不相关），但 Y 由 X 唯一决定。
 * outlier   ：在 normal 的基础上多插一个远离主体的点，用来看相关系数如何被单个点带偏。
 */
function generateCovSample(model: CovModel, n: number, seed: number, rho: number): CovSample {
  const rng = mulberry32(seed)
  const xs: number[] = []
  const ys: number[] = []

  if (model === 'quadratic') {
    for (let i = 0; i < n; i++) {
      const x = -1 + 2 * rng()
      xs.push(x)
      ys.push(x * x)
    }
    return { xs, ys }
  }

  const base = model === 'outlier' ? Math.max(2, n - 1) : n
  const k = Math.sqrt(Math.max(0, 1 - rho * rho))
  for (let i = 0; i < base; i++) {
    const x = standardNormal(rng)
    const z = standardNormal(rng)
    xs.push(x)
    ys.push(rho * x + k * z)
  }
  if (model === 'outlier') {
    xs.push(OUTLIER_X)
    ys.push(OUTLIER_Y)
  }
  return { xs, ys }
}

export interface CovStats {
  n: number
  meanX: number | null
  meanY: number | null
  /** D(X) = Sxx，方差口径为 1/(n−1)（与 numpy.cov 默认一致） */
  varX: number | null
  varY: number | null
  /** 样本协方差 Sxy */
  cov: number | null
  /** 相关系数 ρ；当 D(X)=0 或 D(Y)=0 时无定义 */
  rho: number | null
  /** D(X+Y)：由 X+Y 的样本直接算出，而不是用恒等式反推 */
  varSum: number | null
  /** D(X−Y)：同上 */
  varDiff: number | null
  /** D(X+Y) − (D(X)+D(Y)+2Cov)，用于核对恒等式 */
  sumResidual: number | null
  /** D(X−Y) − (D(X)+D(Y)−2Cov) */
  diffResidual: number | null
  /** 最小二乘斜率 b = Cov/D(X) */
  slope: number | null
  /** 线性拟合的决定系数（= ρ²） */
  r2Linear: number | null
  /** 二次拟合的决定系数：用来识别「ρ≈0 却有非线性依赖」 */
  r2Quadratic: number | null
}

function emptyStats(n: number): CovStats {
  return {
    n,
    meanX: null,
    meanY: null,
    varX: null,
    varY: null,
    cov: null,
    rho: null,
    varSum: null,
    varDiff: null,
    sumResidual: null,
    diffResidual: null,
    slope: null,
    r2Linear: null,
    r2Quadratic: null,
  }
}

/**
 * 样本统计量。口径统一为 1/(n−1)（与 numpy.cov / numpy.corrcoef 默认一致），
 * 因此 D(X±Y) = D(X) + D(Y) ± 2Cov 在数值上也成立，误差只来自浮点舍入。
 */
function computeCovStats(xs: number[], ys: number[]): CovStats {
  const n = Math.min(xs.length, ys.length)
  if (n < 2) return emptyStats(n)

  let mx = 0
  let my = 0
  for (let i = 0; i < n; i++) {
    mx += xs[i]
    my += ys[i]
  }
  mx /= n
  my /= n

  let sxx = 0
  let syy = 0
  let sxy = 0
  const sumMean = mx + my
  const diffMean = mx - my
  let sSum = 0
  let sDiff = 0
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx
    const dy = ys[i] - my
    sxx += dx * dx
    syy += dy * dy
    sxy += dx * dy
    const su = xs[i] + ys[i] - sumMean
    const sd = xs[i] - ys[i] - diffMean
    sSum += su * su
    sDiff += sd * sd
  }

  const d = n - 1
  const varX = sxx / d
  const varY = syy / d
  const cov = sxy / d
  const varSum = sSum / d
  const varDiff = sDiff / d
  const rho = varX > 0 && varY > 0 ? cov / Math.sqrt(varX * varY) : null
  const slope = varX > 0 ? cov / varX : null

  return {
    n,
    meanX: mx,
    meanY: my,
    varX,
    varY,
    cov,
    rho,
    varSum,
    varDiff,
    sumResidual: varSum - (varX + varY + 2 * cov),
    diffResidual: varDiff - (varX + varY - 2 * cov),
    slope,
    r2Linear: rho === null ? null : rho * rho,
    r2Quadratic: quadraticR2(xs, ys),
  }
}

/**
 * 最小二乘二次拟合 y ≈ a + b·u + c·u²（u 为中心化后的 x）的决定系数 R²。
 *
 * 用途：线性相关系数只看得出线性关系。二次拟合的 R² 远大于 ρ² 时，
 * 说明数据里藏着非线性的依赖——这正是「不相关但不独立」的判据。
 */
function quadraticR2(xs: number[], ys: number[]): number | null {
  const n = Math.min(xs.length, ys.length)
  if (n < 4) return null

  let mx = 0
  let my = 0
  for (let i = 0; i < n; i++) {
    mx += xs[i]
    my += ys[i]
  }
  mx /= n
  my /= n

  let s0 = 0
  let s1 = 0
  let s2 = 0
  let s3 = 0
  let s4 = 0
  let t0 = 0
  let t1 = 0
  let t2 = 0
  for (let i = 0; i < n; i++) {
    const u = xs[i] - mx
    const v = ys[i] - my
    const u2 = u * u
    s0 += 1
    s1 += u
    s2 += u2
    s3 += u2 * u
    s4 += u2 * u2
    t0 += v
    t1 += u * v
    t2 += u2 * v
  }

  // 解 3×3 正规方程（高斯消元 + 部分主元）
  const m = [
    [s0, s1, s2, t0],
    [s1, s2, s3, t1],
    [s2, s3, s4, t2],
  ]
  for (let col = 0; col < 3; col++) {
    let piv = col
    for (let r = col + 1; r < 3; r++) {
      if (Math.abs(m[r][col]) > Math.abs(m[piv][col])) piv = r
    }
    if (Math.abs(m[piv][col]) < 1e-12) return null
    if (piv !== col) {
      const tmp = m[col]
      m[col] = m[piv]
      m[piv] = tmp
    }
    for (let r = 0; r < 3; r++) {
      if (r === col) continue
      const factor = m[r][col] / m[col][col]
      for (let c = col; c < 4; c++) m[r][c] -= factor * m[col][c]
    }
  }

  const a = m[0][3] / m[0][0]
  const b = m[1][3] / m[1][1]
  const c = m[2][3] / m[2][2]

  let sse = 0
  let sst = 0
  for (let i = 0; i < n; i++) {
    const u = xs[i] - mx
    const pred = a + b * u + c * u * u
    const err = ys[i] - my - pred
    sse += err * err
    sst += (ys[i] - my) * (ys[i] - my)
  }
  if (sst <= 0) return null
  const r2 = 1 - sse / sst
  if (!Number.isFinite(r2)) return null
  return r2 < 0 ? 0 : r2 > 1 ? 1 : r2
}

export interface CovEllipse {
  /** 长轴与 x 轴的夹角（弧度） */
  angle: number
  /** 长半轴、短半轴（k 倍标准差） */
  major: number
  minor: number
  /** 椭圆上的点，闭合回路 */
  points: [number, number][]
}

/**
 * 由样本协方差阵得到 1σ 协方差椭圆：半轴长是协方差阵特征值的平方根，
 * 方向是特征向量。|ρ| 越接近 1，椭圆越扁；ρ = ±1 时短半轴为 0，退化成一条线段。
 */
function covarianceEllipse(stats: CovStats, k = 1): CovEllipse | null {
  const { varX, varY, cov, meanX, meanY } = stats
  if (varX === null || varY === null || cov === null || meanX === null || meanY === null) {
    return null
  }
  const diff = varX - varY
  const angle = 0.5 * Math.atan2(2 * cov, diff)
  const disc = Math.sqrt((diff / 2) * (diff / 2) + cov * cov)
  const l1 = (varX + varY) / 2 + disc
  const l2 = Math.max(0, (varX + varY) / 2 - disc)
  const major = Math.sqrt(l1) * k
  const minor = Math.sqrt(l2) * k
  const cos = Math.cos(angle)
  const sin = Math.sin(angle)
  const points: [number, number][] = []
  const steps = 72
  for (let i = 0; i <= steps; i++) {
    const t = (2 * Math.PI * i) / steps
    const u = major * Math.cos(t)
    const v = minor * Math.sin(t)
    points.push([meanX + u * cos - v * sin, meanY + u * sin + v * cos])
  }
  return { angle, major, minor, points }
}

/* ===== 纯计算核心结束 ===== */

/** 调色板里的颜色转成半透明填充色，保证色相只有一个出处 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')'
}

interface Preset {
  id: string
  label: string
  desc: string
  model: CovModel
  /** 目标相关系数；quadratic 模型不由 ρ₀ 控制 */
  rho?: number
}

const PRESETS: Preset[] = [
  {
    id: 'perfect_pos',
    label: '完全正相关 ρ = 1',
    desc: 'Y = X：样本落在一条直线上，椭圆退化成线段',
    model: 'normal',
    rho: 1,
  },
  {
    id: 'perfect_neg',
    label: '完全负相关 ρ = −1',
    desc: 'Y = −X：同一条直线，方向相反',
    model: 'normal',
    rho: -1,
  },
  {
    id: 'independent',
    label: '独立样本 ρ ≈ 0',
    desc: 'X 与 Y 独立抽样，ρ 在 0 附近随机波动',
    model: 'normal',
    rho: 0,
  },
  {
    id: 'nonlinear',
    label: '抛物线模型：不相关但不独立',
    desc: 'X ~ U(−1,1)、Y = X²：ρ ≈ 0 却有确定函数关系',
    model: 'quadratic',
  },
  {
    id: 'outlier',
    label: '离群点模型：一个点带偏 ρ',
    desc: '主体高度相关，一个远处的点把 ρ 明显带偏',
    model: 'outlier',
    rho: 0.9,
  },
]

/** 动画一轮的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 8000

/** 核对恒等式时允许的相对误差 */
const IDENTITY_TOLERANCE = 1e-9

/** 判定「ρ 接近 0」的阈值 */
const RHO_NEAR_ZERO = 0.12

/** 判定「非线性依赖显著」的阈值：二次拟合比线性拟合多解释这么多方差 */
const CURVE_GAIN = 0.25

const MODEL_LABELS: Record<CovModel, string> = {
  normal: '正态模型',
  quadratic: '抛物线模型',
  outlier: '离群点模型',
}

/** 分享链接里被拖动过的点：{点序号: [x, y]} */
type MovedPoints = Record<string, [number, number]>

/** 形状守卫：只接受「序号 → [x, y]」的有限数字记录 */
function isValidMoved(value: unknown): value is MovedPoints {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  for (const [key, point] of Object.entries(value as Record<string, unknown>)) {
    if (!/^\d+$/.test(key)) return false
    if (!Array.isArray(point) || point.length !== 2) return false
    if (!point.every((v) => typeof v === 'number' && Number.isFinite(v))) return false
  }
  return true
}

/** 数字或「不可得」 */
function show(value: number | null, digits = 4): string {
  return value === null ? '不可得' : fmt(value, digits)
}

export default function Covariance() {
  // 分享状态：模型、目标相关、样本量、随机种子与被拖动的点编码进 URL。
  // 动画进度、播放状态、缩放视图不进链接——它们不是「这张图」本身。
  const { initial: shared, publish: publishShare } = useShareState({
    mod: 'normal',
    rh: 0.6,
    n: 120,
    sd: 20240917,
    mv: '{}',
  })

  const initialModel: CovModel = (['normal', 'quadratic', 'outlier'] as const).includes(
    shared.mod as CovModel
  )
    ? (shared.mod as CovModel)
    : 'normal'
  const initialRho = clamp(shared.rh, -1, 1)
  const initialN = Math.round(clamp(shared.n, 20, 400))
  const initialSeed = Math.round(clamp(shared.sd, 0, 99999999))
  const initialMoved = parseJsonParam(shared.mv, {} as MovedPoints, isValidMoved)

  const [model, setModel] = useState<CovModel>(initialModel)
  const [targetRho, setTargetRho] = useState(initialRho)
  const [sampleSize, setSampleSize] = useState(initialN)
  const [seed, setSeed] = useState(initialSeed)
  const [moved, setMoved] = useState<MovedPoints>(initialMoved)
  // 拖动过程中的实时位置：只在本页内存活，松开鼠标后才写进 moved（进而进链接）
  const [dragPos, setDragPos] = useState<{ index: number; x: number; y: number } | null>(null)

  const [progress, setProgress] = useState(1)
  const progressRef = useRef(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [animationSpeed, setAnimationSpeed] = useState(1)

  const [viewRange, setViewRange] = useState<ViewRange | null>(null)
  const [dragIndex, setDragIndex] = useState<number | null>(null)

  // 拖动需要访问图表节点与当前样本，用 ref 承接，避免监听器反复重绑
  const graphDivRef = useRef<HTMLElement | null>(null)
  const dragIndexRef = useRef<number | null>(null)
  const dragPosRef = useRef<{ index: number; x: number; y: number } | null>(null)
  const sampleRef = useRef<CovSample>({ xs: [], ys: [] })
  const revealedRef = useRef(0)
  const viewRef = useRef<ViewRange | null>(null)
  const wrapperRef = useRef<HTMLDivElement | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      mod: model,
      rh: targetRho,
      n: sampleSize,
      sd: seed,
      mv: JSON.stringify(moved),
    })
  }, [model, targetRho, sampleSize, seed, moved, publishShare])

  // 换样本（模型 / 目标相关 / 样本量 / 种子）后旧的手动拖动不再对应新的点，清掉
  const genKey = model + '|' + sampleSize + '|' + seed + '|' + targetRho
  const lastGenKey = useRef(genKey)
  useEffect(() => {
    if (lastGenKey.current === genKey) return
    lastGenKey.current = genKey
    setMoved({})
    setDragPos(null)
    dragPosRef.current = null
    setViewRange(null)
  }, [genKey])

  const baseSample = useMemo(
    () => generateCovSample(model, sampleSize, seed, targetRho),
    [model, sampleSize, seed, targetRho]
  )

  // 把手动拖动覆盖到生成的样本上
  const sample = useMemo(() => {
    const xs = baseSample.xs.slice()
    const ys = baseSample.ys.slice()
    for (const [key, point] of Object.entries(moved)) {
      const index = Number(key)
      if (Number.isInteger(index) && index >= 0 && index < xs.length) {
        xs[index] = point[0]
        ys[index] = point[1]
      }
    }
    if (dragPos && dragPos.index >= 0 && dragPos.index < xs.length) {
      xs[dragPos.index] = dragPos.x
      ys[dragPos.index] = dragPos.y
    }
    return { xs, ys }
  }, [baseSample, moved, dragPos])

  // 动画：progress 从 0 走到 1，样本点逐个揭示
  useEffect(() => {
    if (!isPlaying) return undefined
    let frame = 0
    let last: number | null = null
    const duration = ANIMATION_DURATION_MS / animationSpeed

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
  }, [isPlaying, animationSpeed])

  // 换样本时回到「铺满」的静态状态，避免半截样本与新数据混在一起
  const resetToFull = useCallback(() => {
    setIsPlaying(false)
    progressRef.current = 1
    setProgress(1)
  }, [])

  const applyPreset = (preset: Preset) => {
    setModel(preset.model)
    // 抛物线模型不由 ρ₀ 控制，目标相关取 0 占位，避免滑块显示陈旧值
    setTargetRho(preset.rho !== undefined ? preset.rho : 0)
    resetToFull()
    setViewRange(null)
  }

  const isPresetActive = (preset: Preset) => {
    if (preset.model !== model) return false
    if (preset.rho === undefined) return true
    return Math.abs(targetRho - preset.rho) < 1e-9
  }

  const togglePlay = () => {
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }

  const seek = (value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }

  // 已揭示的样本点个数（进度 1 时铺满）
  const revealedCount = Math.max(0, Math.min(sampleSize, Math.round(progress * sampleSize)))
  const revealedXs = useMemo(() => sample.xs.slice(0, revealedCount), [sample, revealedCount])
  const revealedYs = useMemo(() => sample.ys.slice(0, revealedCount), [sample, revealedCount])

  const stats = useMemo(() => computeCovStats(revealedXs, revealedYs), [revealedXs, revealedYs])
  const ellipse = useMemo(() => covarianceEllipse(stats, 1), [stats])

  // 默认视野只框住数据区域
  const defaultView = useMemo(() => {
    if (baseSample.xs.length === 0) return null
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (let i = 0; i < baseSample.xs.length; i++) {
      minX = Math.min(minX, baseSample.xs[i])
      maxX = Math.max(maxX, baseSample.xs[i])
      minY = Math.min(minY, baseSample.ys[i])
      maxY = Math.max(maxY, baseSample.ys[i])
    }
    const padX = Math.max((maxX - minX) * 0.08, 0.4)
    const padY = Math.max((maxY - minY) * 0.08, 0.4)
    return {
      x: [minX - padX, maxX + padX] as [number, number],
      y: [minY - padY, maxY + padY] as [number, number],
    }
  }, [baseSample])

  const activeView = viewRange ?? defaultView

  // 事件回调要读最新的样本与视图，这里用 ref 承接，避免监听器反复重绑
  useEffect(() => {
    sampleRef.current = sample
    revealedRef.current = revealedCount
    viewRef.current = activeView
  }, [sample, revealedCount, activeView])

  /** 从图表节点读出像素↔数据的换算（Plotly 内部 API：坐标轴自带 p2d / d2p） */
  const axisOf = useCallback(() => {
    const gd = graphDivRef.current
    if (!gd) return null
    const full = (gd as unknown as { _fullLayout?: PlotlyFullLayout })._fullLayout
    if (!full || !full.xaxis || !full.yaxis) return null
    if (typeof full.xaxis.d2p !== 'function' || typeof full.xaxis.p2d !== 'function') {
      return null
    }
    return full
  }, [])

  // 拖动：鼠标按下时找最近的一个样本点，按住即可移动
  const findNearestPoint = useCallback(
    (px: number, py: number): number => {
      const full = axisOf()
      if (!full) return -1
      const xs = sampleRef.current.xs
      const ys = sampleRef.current.ys
      const revealed = revealedRef.current
      let best = -1
      let bestDistance = 14
      for (let i = 0; i < Math.min(revealed, xs.length); i++) {
        const sx = full.xaxis.d2p(xs[i]) + full.xaxis._offset
        const sy = full.yaxis.d2p(ys[i]) + full.yaxis._offset
        const distance = Math.hypot(sx - px, sy - py)
        if (distance < bestDistance) {
          bestDistance = distance
          best = i
        }
      }
      return best
    },
    [axisOf]
  )

  // 捕获阶段监听：命中样本点时拦下事件，不让 Plotly 同时开始缩放/平移拖动
  useEffect(() => {
    const element = wrapperRef.current
    if (!element) return undefined
    const onMouseDown = (event: MouseEvent) => {
      const gd = graphDivRef.current
      if (!gd) return
      const rect = gd.getBoundingClientRect()
      const index = findNearestPoint(event.clientX - rect.left, event.clientY - rect.top)
      if (index < 0) return
      event.preventDefault()
      event.stopPropagation()
      dragIndexRef.current = index
      setDragIndex(index)
    }
    element.addEventListener('mousedown', onMouseDown, true)
    return () => element.removeEventListener('mousedown', onMouseDown, true)
  }, [findNearestPoint])

  useEffect(() => {
    const onMove = (event: MouseEvent) => {
      const index = dragIndexRef.current
      if (index === null) return
      const gd = graphDivRef.current
      const view = viewRef.current
      const full = axisOf()
      if (!gd || !view || !full) return
      const rect = gd.getBoundingClientRect()
      const px = event.clientX - rect.left - full.xaxis._offset
      const py = event.clientY - rect.top - full.yaxis._offset
      const x = clamp(full.xaxis.p2d(px), view.x[0], view.x[1])
      const y = clamp(full.yaxis.p2d(py), view.y[0], view.y[1])
      const next = { index, x, y }
      dragPosRef.current = next
      setDragPos(next)
    }
    const onUp = () => {
      // 松开鼠标才把位置写进 moved：拖动过程不触发分享链接重写
      const last = dragPosRef.current
      if (last) {
        setMoved((prev) => ({ ...prev, [String(last.index)]: [last.x, last.y] }))
      }
      dragPosRef.current = null
      setDragPos(null)
      dragIndexRef.current = null
      setDragIndex(null)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
    return () => {
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
  }, [axisOf])

  // X+Y 与 X−Y 两个方向上的投影长度：把恒等式画出来
  const directionSegments = useMemo(() => {
    const { meanX, meanY, varSum, varDiff } = stats
    if (meanX === null || meanY === null || varSum === null || varDiff === null) return null
    const s = Math.SQRT1_2
    const halfSum = Math.sqrt(Math.max(0, varSum / 2))
    const halfDiff = Math.sqrt(Math.max(0, varDiff / 2))
    return {
      sum: {
        x0: meanX - halfSum * s,
        y0: meanY - halfSum * s,
        x1: meanX + halfSum * s,
        y1: meanY + halfSum * s,
        length: halfSum * Math.SQRT2,
      },
      diff: {
        x0: meanX - halfDiff * s,
        y0: meanY + halfDiff * s,
        x1: meanX + halfDiff * s,
        y1: meanY - halfDiff * s,
        length: halfDiff * Math.SQRT2,
      },
    }
  }, [stats])

  const plotData: Trace[] = useMemo(() => {
    const traces: Trace[] = []
    const xs = sample.xs
    const ys = sample.ys

    // 尚未揭示的点：淡色显示，让整体形状先有个印象
    if (revealedCount < xs.length) {
      traces.push({
        x: xs.slice(revealedCount),
        y: ys.slice(revealedCount),
        type: 'scatter',
        mode: 'markers',
        name: '尚未揭示',
        marker: { color: withAlpha(CINNABAR, 0.22), size: 6 },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    // 已揭示的样本点
    traces.push({
      x: revealedXs,
      y: revealedYs,
      type: 'scatter',
      mode: 'markers',
      name: '样本点',
      marker: { color: CINNABAR, size: 7 },
      hoverinfo: 'x+y',
      showlegend: false,
    })

    // 被拖动过的点与离群点模型里那个异常点：单独标出来
    const marked: number[] = []
    for (const key of Object.keys(moved)) {
      const index = Number(key)
      if (index >= 0 && index < revealedCount) marked.push(index)
    }
    if (dragPos && dragPos.index >= 0 && dragPos.index < revealedCount) {
      marked.push(dragPos.index)
    }
    if (model === 'outlier' && sampleSize - 1 < revealedCount) {
      marked.push(sampleSize - 1)
    }
    if (marked.length > 0) {
      traces.push({
        x: marked.map((index) => xs[index]),
        y: marked.map((index) => ys[index]),
        type: 'scatter',
        mode: 'markers',
        name: '被拖动 / 离群点',
        marker: {
          color: INDIGO,
          size: 12,
          symbol: 'diamond-open',
          line: { color: INDIGO, width: 2 },
        },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    // 1σ 协方差椭圆
    if (ellipse) {
      traces.push({
        x: ellipse.points.map((point) => point[0]),
        y: ellipse.points.map((point) => point[1]),
        type: 'scatter',
        mode: 'lines',
        name: '1σ 协方差椭圆',
        line: { color: MALACHITE, width: 1.5 },
        fill: 'toself',
        fillcolor: withAlpha(MALACHITE, 0.12),
        hoverinfo: 'skip',
        showlegend: false,
      })

      // 长轴与短轴
      const cos = Math.cos(ellipse.angle)
      const sin = Math.sin(ellipse.angle)
      const meanX = stats.meanX as number
      const meanY = stats.meanY as number
      traces.push({
        x: [
          meanX - ellipse.major * cos,
          meanX + ellipse.major * cos,
          null,
          meanX - ellipse.minor * sin,
          meanX + ellipse.minor * sin,
        ],
        y: [
          meanY - ellipse.major * sin,
          meanY + ellipse.major * sin,
          null,
          meanY + ellipse.minor * cos,
          meanY - ellipse.minor * cos,
        ],
        type: 'scatter',
        mode: 'lines',
        name: '主轴',
        line: { color: MALACHITE, width: 1, dash: 'dot' },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 回归方向参考线：最小二乘直线
    if (stats.slope !== null && stats.meanX !== null && stats.meanY !== null && activeView) {
      const x0 = activeView.x[0]
      const x1 = activeView.x[1]
      traces.push({
        x: [x0, x1],
        y: [
          stats.meanY + stats.slope * (x0 - stats.meanX),
          stats.meanY + stats.slope * (x1 - stats.meanX),
        ],
        type: 'scatter',
        mode: 'lines',
        name: '回归方向',
        line: { color: GAMBOGE, width: 2, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // X+Y 与 X−Y 方向的投影线段
    if (directionSegments) {
      traces.push({
        x: [directionSegments.sum.x0, directionSegments.sum.x1],
        y: [directionSegments.sum.y0, directionSegments.sum.y1],
        type: 'scatter',
        mode: 'lines',
        name: 'X+Y 方向',
        line: { color: PURPLE, width: 3 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      traces.push({
        x: [directionSegments.diff.x0, directionSegments.diff.x1],
        y: [directionSegments.diff.y0, directionSegments.diff.y1],
        type: 'scatter',
        mode: 'lines',
        name: 'X−Y 方向',
        line: { color: PURPLE, width: 3, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 均值点 (x̄, ȳ)
    if (stats.meanX !== null && stats.meanY !== null) {
      traces.push({
        x: [stats.meanX],
        y: [stats.meanY],
        type: 'scatter',
        mode: 'markers',
        name: '均值点',
        marker: { color: AZURITE, size: 14, symbol: 'diamond' },
        hoverinfo: 'name+x+y',
        showlegend: false,
      })
    }

    return traces
  }, [
    sample,
    revealedXs,
    revealedYs,
    revealedCount,
    ellipse,
    stats,
    moved,
    dragPos,
    model,
    activeView,
    directionSegments,
    sampleSize,
  ])

  const annotations: Annotation[] = useMemo(() => {
    const notes: Annotation[] = []
    if (stats.meanX !== null && stats.meanY !== null) {
      notes.push({
        ...labelStyle(AZURITE),
        x: stats.meanX,
        y: stats.meanY,
        xanchor: 'center',
        yanchor: 'bottom',
        text: '(' + fmt(stats.meanX, 2) + ', ' + fmt(stats.meanY, 2) + ')',
      })
    }
    if (ellipse && stats.meanX !== null && stats.meanY !== null) {
      const cos = Math.cos(ellipse.angle)
      const sin = Math.sin(ellipse.angle)
      notes.push({
        ...labelStyle(MALACHITE),
        x: stats.meanX + ellipse.major * cos,
        y: stats.meanY + ellipse.major * sin,
        xanchor: 'left',
        yanchor: 'middle',
        text: '1σ 协方差椭圆',
      })
    }
    const meanX = stats.meanX
    const meanY = stats.meanY
    const slope = stats.slope
    if (slope !== null && meanX !== null && meanY !== null && activeView) {
      const x = activeView.x[1]
      const y = meanY + slope * (x - meanX)
      notes.push({
        ...labelStyle(GAMBOGE),
        x,
        y,
        xanchor: 'right',
        yanchor: 'bottom',
        text: '回归方向 b = ' + fmt(slope, 3),
      })
    }
    if (directionSegments) {
      notes.push({
        ...labelStyle(PURPLE),
        x: directionSegments.sum.x1,
        y: directionSegments.sum.y1,
        xanchor: 'left',
        yanchor: 'bottom',
        text: 'X+Y 方向：' + fmt(directionSegments.sum.length, 3),
      })
      notes.push({
        ...labelStyle(PURPLE),
        x: directionSegments.diff.x1,
        y: directionSegments.diff.y1,
        xanchor: 'left',
        yanchor: 'top',
        text: 'X−Y 方向：' + fmt(directionSegments.diff.length, 3),
      })
    }
    return notes
  }, [stats, ellipse, directionSegments, activeView])

  const layout: Record<string, unknown> = {
    uirevision: 'cov-' + model + '-' + sampleSize + '-' + seed + '-' + targetRho,
    xaxis: axisWithView(
      { title: 'X', zeroline: true, showspikes: false },
      viewRange?.x ?? defaultView?.x
    ),
    yaxis: axisWithView(
      { title: 'Y', zeroline: true, showspikes: false },
      viewRange?.y ?? defaultView?.y
    ),
    showlegend: false,
    hovermode: 'closest',
    dragmode: 'zoom',
    autosize: true,
    annotations,
    margin: { t: 24, r: 24, b: 48, l: 56 },
  }

  // 恒等式核对：残差足够小才算通过
  const identityOk = (residual: number | null, scale: number) => {
    if (residual === null) return false
    return Math.abs(residual) <= IDENTITY_TOLERANCE * Math.max(1, scale)
  }

  const renderReadout = () => {
    const sumScale =
      stats.varX !== null && stats.varY !== null && stats.cov !== null
        ? Math.abs(stats.varX + stats.varY + 2 * stats.cov)
        : 1
    const diffScale =
      stats.varX !== null && stats.varY !== null && stats.cov !== null
        ? Math.abs(stats.varX + stats.varY - 2 * stats.cov)
        : 1

    return (
      <div className="viz-readout cols-3" aria-label="协方差与相关系数的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">协方差与相关系数</span>
          <span className="viz-readout-formula">
            Cov(X,Y) = E(XY) − E(X)E(Y) · ρ = Cov/(σ_X σ_Y)
          </span>
        </div>
        <span className="viz-readout-side" style={{ color: AZURITE }}>
          已显示 {revealedCount} / {sampleSize} 点
        </span>
        <span className="viz-readout-cell">
          Cov(X,Y) = <b>{show(stats.cov)}</b>
        </span>
        <span className="viz-readout-cell">
          ρ = <b>{show(stats.rho)}</b>
        </span>
        <span className="viz-readout-cell">
          D(X) = <b>{show(stats.varX)}</b>
        </span>
        <span className="viz-readout-cell">
          D(Y) = <b>{show(stats.varY)}</b>
        </span>
        <span className="viz-readout-cell">
          D(X+Y) = <b>{show(stats.varSum)}</b>
        </span>
        <span className="viz-readout-cell">
          D(X−Y) = <b>{show(stats.varDiff)}</b>
        </span>
        <span
          className={
            'viz-readout-cell ' +
            (stats.sumResidual === null
              ? ''
              : identityOk(stats.sumResidual, sumScale)
                ? 'ok'
                : 'bad')
          }
        >
          {stats.sumResidual === null ? (
            'D(X+Y) = D(X)+D(Y)+2Cov：不可得'
          ) : (
            <>
              D(X+Y)=D(X)+D(Y)+2Cov：差 {fmt(stats.sumResidual, 3)}{' '}
              {identityOk(stats.sumResidual, sumScale) ? '✓' : '✗'}
            </>
          )}
        </span>
        <span
          className={
            'viz-readout-cell ' +
            (stats.diffResidual === null
              ? ''
              : identityOk(stats.diffResidual, diffScale)
                ? 'ok'
                : 'bad')
          }
        >
          {stats.diffResidual === null ? (
            'D(X−Y) = D(X)+D(Y)−2Cov：不可得'
          ) : (
            <>
              D(X−Y)=D(X)+D(Y)−2Cov：差 {fmt(stats.diffResidual, 3)}{' '}
              {identityOk(stats.diffResidual, diffScale) ? '✓' : '✗'}
            </>
          )}
        </span>
      </div>
    )
  }

  // 状态结论全部由数据算出：不用写死的判断
  const status = useMemo(() => {
    if (stats.rho === null) {
      return {
        tone: 'warning' as const,
        text: '样本点数不足 2 个或方差为零，ρ 与协方差不可得',
      }
    }
    const rho = stats.rho
    const curveGain =
      stats.r2Quadratic !== null && stats.r2Linear !== null
        ? stats.r2Quadratic - stats.r2Linear
        : null

    const gap = Math.abs(rho - targetRho)

    if (model === 'quadratic') {
      // 抛物线模型：线性相关弱不等于独立，靠二次拟合的 R² 判断有没有非线性依赖
      if (curveGain !== null && curveGain > CURVE_GAIN) {
        return {
          tone: 'warning' as const,
          text:
            'ρ = ' +
            fmt(rho, 3) +
            '（|ρ| 很小），二次拟合 R² = ' +
            fmt(stats.r2Quadratic, 3) +
            '：存在非线性依赖',
        }
      }
      return {
        tone: 'warning' as const,
        text: 'ρ = ' + fmt(rho, 3) + '，二次拟合 R² = ' + fmt(stats.r2Quadratic, 3),
      }
    }

    if (model === 'outlier') {
      // 离群点模型：样本 ρ 与目标 ρ₀ 差得越远，说明单个远点的影响越大
      if (gap > 0.08) {
        return {
          tone: 'warning' as const,
          text:
            '样本 ρ = ' +
            fmt(rho, 3) +
            '，目标 ρ₀ = ' +
            fmt(targetRho, 3) +
            '，相差 ' +
            fmt(gap, 3) +
            '：单个远点足以带偏相关系数',
        }
      }
      return {
        tone: 'success' as const,
        text: '样本 ρ = ' + fmt(rho, 3) + ' 与目标 ρ₀ = ' + fmt(targetRho, 3) + ' 接近',
      }
    }
    if (gap < 0.08) {
      return {
        tone: 'success' as const,
        text: '样本 ρ = ' + fmt(rho, 3) + ' 与目标 ρ₀ = ' + fmt(targetRho, 3) + ' 吻合',
      }
    }
    return {
      tone: 'warning' as const,
      text:
        '样本 ρ = ' +
        fmt(rho, 3) +
        '，目标 ρ₀ = ' +
        fmt(targetRho, 3) +
        '，相差 ' +
        fmt(gap, 3) +
        '：有限样本的抽样波动',
    }
  }, [stats, model, targetRho])

  // 依赖判定：由 ρ 与二次拟合 R² 一起判断，不写死
  const dependenceVerdict = useMemo(() => {
    if (stats.rho === null) return '不可判定：ρ 无定义'
    const abs = Math.abs(stats.rho)
    const curveGain =
      stats.r2Quadratic !== null && stats.r2Linear !== null
        ? stats.r2Quadratic - stats.r2Linear
        : null
    if (curveGain !== null && curveGain > CURVE_GAIN && abs < RHO_NEAR_ZERO + 0.2) {
      return (
        'ρ ≈ 0，但二次拟合比线性拟合多解释了 ' + fmt(curveGain, 3) + ' 的方差：存在明显的非线性依赖'
      )
    }
    if (abs >= 0.8) return '几乎完全线性相关'
    if (abs >= 0.5) return '中等程度的线性相关'
    if (abs >= RHO_NEAR_ZERO) return '弱线性相关'
    return '线性相关很弱：|ρ| 很小，但仅凭 ρ 接近 0 不能断定独立'
  }, [stats])

  const modelLaw = useMemo(() => {
    if (model === 'quadratic') {
      return 'X ~ U(−1,1)，Y = X²。目标相关系数不可得：这一模型不由 ρ₀ 控制。'
    }
    if (model === 'outlier') {
      return (
        'X ~ N(0,1)，Z ~ N(0,1) 独立，Y = ρ₀·X + √(1−ρ₀²)·Z（ρ₀ = ' +
        fmt(targetRho, 2) +
        '），并额外插入异常点 (' +
        fmt(OUTLIER_X, 1) +
        ', ' +
        fmt(OUTLIER_Y, 1) +
        ')'
      )
    }
    return 'X ~ N(0,1)，Z ~ N(0,1) 独立，Y = ρ₀·X + √(1−ρ₀²)·Z（ρ₀ = ' + fmt(targetRho, 2) + '）'
  }, [model, targetRho])

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/probability"
        backLabel="返回概率论与数理统计"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '概率论与数理统计', path: '/subject/probability' },
          { label: '协方差与相关系数' },
        ]}
        title="协方差与相关系数可视化"
      />

      <VisualizationWorkspace
        visualizationTitle="协方差与相关系数可视化"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="选择预设、调节目标相关与样本量"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                >
                  {isPlaying ? '暂停' : '播放演示'}
                </button>
                <button className="btn btn-secondary btn-sm" onClick={resetToFull}>
                  铺满
                </button>
                <div className="limit-speed-control">
                  <label>速度</label>
                  <input
                    type="range"
                    min="0.5"
                    max="3"
                    step="0.5"
                    value={animationSpeed}
                    onChange={(e) => setAnimationSpeed(parseFloat(e.target.value))}
                  />
                </div>
                <div className="limit-scrub-control">
                  <label>揭示进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <div className="form-section-title">预设示例</div>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    className={'limit-example-chip ' + (isPresetActive(preset) ? 'active' : '')}
                    onClick={() => applyPreset(preset)}
                    title={preset.desc}
                  >
                    <span className="limit-example-name">{preset.label}</span>
                    <span className="limit-example-desc">{preset.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">模型参数</div>
              <div className="form-group">
                <label>目标相关系数 ρ₀</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="-1"
                    max="1"
                    step="0.05"
                    value={targetRho}
                    disabled={model === 'quadratic'}
                    onChange={(e) => {
                      setTargetRho(parseFloat(e.target.value))
                      resetToFull()
                    }}
                  />
                  <span className="slider-value">{fmt(targetRho, 2)}</span>
                </div>
              </div>

              <div className="form-group">
                <label>样本量 n</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="20"
                    max="400"
                    step="10"
                    value={sampleSize}
                    onChange={(e) => {
                      setSampleSize(parseInt(e.target.value, 10))
                      resetToFull()
                    }}
                  />
                  <span className="slider-value">{sampleSize}</span>
                </div>
              </div>

              <div className="form-group">
                <label>随机种子</label>
                <div className="slider-container">
                  <input
                    type="number"
                    min="0"
                    step="1"
                    value={seed}
                    onChange={(e) => {
                      const parsed = parseInt(e.target.value, 10)
                      if (Number.isFinite(parsed)) {
                        setSeed(clamp(parsed, 0, 99999999))
                        resetToFull()
                      }
                    }}
                    style={{ flex: 1 }}
                  />
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => {
                      setSeed((current) => (current + 1) % 1000000)
                      resetToFull()
                    }}
                    title="换一个随机种子，重新抽样"
                  >
                    换一批
                  </button>
                </div>
              </div>

              <div className="form-group">
                <label>手动调整</label>
                <div className="slider-container">
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => setMoved({})}
                    disabled={Object.keys(moved).length === 0}
                    title="丢弃所有手动拖动，恢复原始样本"
                  >
                    复位所有拖动
                  </button>
                  <span className="slider-value" style={{ color: INK }}>
                    {dragIndex !== null
                      ? '拖动中 #' + (dragIndex + 1)
                      : '共 ' + Object.keys(moved).length + ' 个点被拖动'}
                  </span>
                </div>
              </div>
            </div>
          </ControlPanel>
        }
        visualization={
          <VisualizationCard
            title="协方差与相关系数可视化"
            subtitle={
              MODEL_LABELS[model] +
              '：样本协方差 ' +
              show(stats.cov) +
              '，相关系数 ρ = ' +
              show(stats.rho)
            }
            rightAction={
              <div className="limit-status-badge-wrapper">
                <span className={'limit-status-badge ' + status.tone}>{status.text}</span>
              </div>
            }
          >
            <div className="viz-stage">
              {renderReadout()}
              <div
                className="visualization-plot-wrapper"
                ref={wrapperRef}
                data-testid="covariance-plot-wrapper"
              >
                <Plot
                  data={plotData as unknown as PlotParams['data']}
                  layout={layout as unknown as PlotParams['layout']}
                  config={{ responsive: true, scrollZoom: true }}
                  onInitialized={(_figure, div) => {
                    graphDivRef.current = div as HTMLElement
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
        infoPanels={
          <>
            <CollapsibleSection title="核心公式与结论" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>协方差的定义</span>
                  <span>Cov(X,Y) = E(XY) − E(X)E(Y)</span>
                </div>
                <div className="info-item">
                  <span>相关系数</span>
                  <span>ρ = Cov(X,Y)/(σ_X σ_Y)</span>
                </div>
                <div className="info-item">
                  <span>取值范围</span>
                  <span>|ρ| ≤ 1，ρ = ±1 时取等号</span>
                </div>
                <div className="info-item">
                  <span>方差恒等式</span>
                  <span>D(X±Y) = D(X) + D(Y) ± 2Cov</span>
                </div>
              </div>
              <p className="viz-note">
                独立 ⇒ 不相关：若 X 与 Y 独立，则 Cov(X,Y) = E(XY) − E(X)E(Y) = E(X)E(Y) − E(X)E(Y)
                = 0，所以 ρ = 0。反过来不成立——ρ = 0 只说明没有线性关系，
                变量之间仍可能存在别的函数依赖（如预设里的 Y = X²）。另外，相关不等于因果： ρ ≠ 0
                只说明两个量一起变化，不能说明谁引起了谁。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="当前判读" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>模型</span>
                  <span>{MODEL_LABELS[model]}</span>
                </div>
                <div className="info-item">
                  <span>生成方式</span>
                  <span style={{ fontSize: '0.8125rem' }}>{modelLaw}</span>
                </div>
                <div className="info-item">
                  <span>样本量</span>
                  <span>
                    {revealedCount} / {sampleSize}
                  </span>
                </div>
                <div className="info-item">
                  <span>x̄</span>
                  <span>{show(stats.meanX)}</span>
                </div>
                <div className="info-item">
                  <span>ȳ</span>
                  <span>{show(stats.meanY)}</span>
                </div>
                <div className="info-item">
                  <span>Cov(X,Y)</span>
                  <span>{show(stats.cov)}</span>
                </div>
                <div className="info-item">
                  <span>ρ</span>
                  <span>{show(stats.rho)}</span>
                </div>
                <div className="info-item">
                  <span>目标 ρ₀</span>
                  <span>{model === 'quadratic' ? '不可得' : fmt(targetRho, 3)}</span>
                </div>
                <div className="info-item">
                  <span>D(X)</span>
                  <span>{show(stats.varX)}</span>
                </div>
                <div className="info-item">
                  <span>D(Y)</span>
                  <span>{show(stats.varY)}</span>
                </div>
                <div className="info-item">
                  <span>D(X+Y)</span>
                  <span>{show(stats.varSum)}</span>
                </div>
                <div className="info-item">
                  <span>D(X−Y)</span>
                  <span>{show(stats.varDiff)}</span>
                </div>
                <div className="info-item">
                  <span>回归斜率 b</span>
                  <span>{show(stats.slope, 3)}</span>
                </div>
                <div className="info-item">
                  <span>线性拟合 R²</span>
                  <span>{show(stats.r2Linear, 3)}</span>
                </div>
                <div className="info-item">
                  <span>二次拟合 R²</span>
                  <span>{show(stats.r2Quadratic, 3)}</span>
                </div>
              </div>
              <p className="viz-note">依赖判定：{dependenceVerdict}。</p>
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                <span style={{ color: CINNABAR }}>●</span> 样本点（已揭示）；淡色是尚未揭示的点
                <br />
                <span style={{ color: INDIGO }}>◇</span>{' '}
                被手动拖动过的点，以及离群点模型里那个异常点
                <br />
                <span style={{ color: AZURITE }}>◆</span> 均值点 (x̄, ȳ)：椭圆与回归线都以它为中心
                <br />
                <span style={{ color: MALACHITE }}>◯</span> 1σ 协方差椭圆；点线是它的长轴与短轴
                <br />
                <span style={{ color: GAMBOGE }}>—</span> 回归方向参考线：最小二乘直线，斜率 b =
                Cov/D(X)
                <br />
                <span style={{ color: PURPLE }}>▬</span> 沿 (1,1) 与 (1,−1) 方向的投影线段：
                它们的平方长度的一半正是 D(X+Y)/2 与 D(X−Y)/2
                <br />
                <span style={{ color: INK_3 }}>·</span> 标注文本用墨色
                <span style={{ color: INK }}>INK</span> 与次级墨色
                <span style={{ color: INK_2 }}>INK_2</span>
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="怎么玩" defaultExpanded={false}>
              <p>
                1. 直接在图上按住某个样本点拖动：协方差、ρ、椭圆与回归线会同时变化——
                离群点模型里试着把那个菱形点拖回主体附近，看 ρ 怎么跳回去。
                <br />
                2. 拖动「目标相关系数 ρ₀」重新抽样：观察有限样本下样本 ρ 与目标值的偏差，
                样本量越小波动越大。
                <br />
                3. 点「播放演示」让样本点逐个出现：看统计量如何随样本量增大而稳定下来。
                <br />
                4. 双击图表可以回到默认视野；拖动进度滑块可以停在任意一个样本量上。
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
