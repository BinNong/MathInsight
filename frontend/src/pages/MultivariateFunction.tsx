import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import {
  multivariateApi,
  ComputeSurfaceData,
  GradientDescentRequest,
  Preset,
} from '../services/api'
import PageHeader from '../components/PageHeader'
import { GuideReadouts, ModuleGuideCard } from '../components/GuideTaskCard'
import ControlTips from '../components/ControlTips'
import { getModuleGuide } from '../data/moduleGuides'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import {
  AZURITE,
  CINNABAR,
  GAMBOGE,
  INDIGO,
  INK,
  INK_2,
  INK_3,
  MALACHITE,
  PAPER_CARD,
  PLOT_SERIF,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import {
  copyShareUrl,
  parseJsonParam,
  useShareState,
  useShareUrlAvailable,
} from '../lib/shareState'

/**
 * 一条 plotly trace 的描述。只写本页真正用到的字段，避免 any。
 * 三维图上 x / y / z 是网格（二维数组），二维图上是一维数列。
 */
type Coord = number[] | number[][] | Array<number | null> | Array<Array<number | null>>

interface Trace {
  x?: Coord
  y?: Coord
  z?: Coord
  type?: 'surface' | 'scatter3d' | 'contour' | 'scatter'
  mode?: 'lines' | 'markers' | 'lines+markers'
  name?: string
  line?: { color?: string; width?: number; dash?: string; opacity?: number }
  marker?: {
    color?: string
    size?: number
    symbol?: string
    opacity?: number
    line?: { color?: string; width?: number }
  }
  colorscale?: [number, string][]
  colorbar?: {
    title?: { text?: string; font?: { family?: string; size?: number; color?: string } }
    len?: number
    thickness?: number
    outlinewidth?: number
    tickfont?: { family?: string; size?: number; color?: string }
  }
  ncontours?: number
  contours?: {
    showlabels?: boolean
    labelfont?: { family?: string; size?: number; color?: string }
  }
  fill?: 'toself'
  fillcolor?: string
  opacity?: number
  hoverinfo?: string
  hovertemplate?: string
  showscale?: boolean
  showlegend?: boolean
}

/** 图上标注：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

interface MultivariateState {
  function: string
  xRange: [number, number]
  yRange: [number, number]
  pointX: number
  pointY: number
  resolution: number
  contourLevels: number
  showGradient: boolean
  showTangentPlane: boolean
}

const DEFAULT_STATE: MultivariateState = {
  function: 'x**2 + y**2',
  xRange: [-3, 3],
  yRange: [-3, 3],
  pointX: 1,
  pointY: 1,
  resolution: 50,
  contourLevels: 20,
  showGradient: true,
  showTangentPlane: true,
}

/** 分享链接里的取值范围：x 与 y 各一段闭区间 */
interface RangePair {
  x: [number, number]
  y: [number, number]
}

const DEFAULT_RANGES: RangePair = { x: [-3, 3], y: [-3, 3] }
const DEFAULT_RANGES_JSON = JSON.stringify(DEFAULT_RANGES)

/** 范围形状守卫：两段二元数值数组，形状不符一律回退默认 */
function isRangePair(value: unknown): value is RangePair {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  if (Object.keys(record).join(',') !== 'x,y') return false
  const isPair = (pair: unknown): pair is [number, number] =>
    Array.isArray(pair) &&
    pair.length === 2 &&
    pair.every((item) => typeof item === 'number' && Number.isFinite(item))
  return isPair(record.x) && isPair(record.y)
}

/**
 * 二元函数表达式的基础校验：只允许数字、运算符、变量与常用函数名。
 * 真正的解析在后端（sympy），这里只挡掉明显不是函数的坏链接。
 */
function isValidFunctionExpression(expr: string): boolean {
  if (!expr || expr.trim().length === 0) return false
  const cleaned = expr.trim().replace(/\s+/g, '')
  if (!/^[0-9+\-*/()^.,a-zA-Z_]+$/.test(cleaned)) return false
  return /x/.test(cleaned) || /y/.test(cleaned)
}

/** 梯度下降的一步：后端按 x ← x − η ∇f 更新，这里给出这一轮的具体数字 */
interface DescentPoint {
  x: number
  y: number
  z: number
  /** 该点处的梯度分量（由相邻两步的位置差反推，等于后端实际使用的梯度） */
  gx: number
  gy: number
}

interface DescentResult {
  success: boolean
  path: { x: number[]; y: number[]; z: number[] }
  values: number[]
  start_point: { x: number; y: number; z: number }
  end_point: { x: number; y: number; z: number }
  converged: boolean
}

interface DescentPreset {
  name: string
  function: string
  pointX: number
  pointY: number
  learningRate: number
  description: string
}

/**
 * 梯度下降的教学预设。
 *
 * 不只放「正常收敛」的情形，还放了几种退化 / 反例：
 * 梯度为零停在鞍点、函数无下界一路下滑、步长过大来回震荡。
 */
const DESCENT_PRESETS: DescentPreset[] = [
  {
    name: '碗形 · 收敛到极小点',
    function: 'x**2 + y**2',
    pointX: 2,
    pointY: 2,
    learningRate: 0.1,
    description: '标准情形：每步沿 −∇f 走，函数值单调下降，收敛到 (0, 0)。',
  },
  {
    name: '鞍点 · 梯度为零原地停住',
    function: 'x**2 - y**2',
    pointX: 0,
    pointY: 0,
    learningRate: 0.1,
    description: '反例：∇f(0,0) = (0,0)，迭代一步也走不动，可 (0,0) 是鞍点不是极值。',
  },
  {
    name: '鞍点 · 沿谷底一路下滑',
    function: 'x**2 - y**2',
    pointX: 1,
    pointY: 1,
    learningRate: 0.01,
    description: '反例：函数在 y 方向没有下界，梯度下降会一直降下去，永远停不下来。',
  },
  {
    name: '步长过大 · 两点之间震荡',
    function: 'x**2 + y**2',
    pointX: 2,
    pointY: 0,
    learningRate: 1,
    description: '反例：η = 1 太大，每步越过谷底再弹回来，函数值一直不下降。',
  },
  {
    name: '双曲面 xy · 停在鞍线',
    function: 'x*y',
    pointX: 1,
    pointY: 1,
    learningRate: 0.3,
    description: '反例：沿 y = x 下降时 f ≡ 0，梯度为零后停住，而该点仍是鞍点。',
  },
  {
    name: '细长椭圆 · 收敛很慢',
    function: 'x**2 + 100*y**2',
    pointX: 1,
    pointY: 1,
    learningRate: 0.005,
    description: '病态地形：等高线狭长，梯度下降只能沿着长轴慢慢爬。',
  },
]

/** 一轮动画的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 8000

/** 把主题色转成半透明版本：用于曲面 / 等高线的填充 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** 曲面高度配色：低处纸白，中间赭黄，高处朱砂，顶端靛青 */
const SURFACE_SCALE: [number, string][] = [
  [0, withAlpha(PAPER_CARD, 0.95)],
  [0.3, withAlpha(GAMBOGE, 0.6)],
  [0.62, withAlpha(CINNABAR, 0.8)],
  [1, withAlpha(INDIGO, 0.95)],
]

/** 等高线填充：整体压得很淡，把位置让给下降轨迹 */
const CONTOUR_SCALE: [number, string][] = [
  [0, withAlpha(MALACHITE, 0.1)],
  [0.4, withAlpha(GAMBOGE, 0.14)],
  [0.72, withAlpha(CINNABAR, 0.16)],
  [1, withAlpha(INDIGO, 0.18)],
]

/** 在递增数组里定位 v 所在的区间下标 */
function locateIndex(values: number[], v: number): number {
  const last = values.length - 1
  if (last <= 0) return 0
  if (v <= values[0]) return 0
  if (v >= values[last]) return last - 1
  let lo = 0
  let hi = last
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (values[mid] <= v) lo = mid
    else hi = mid
  }
  return lo
}

/** 在曲面网格上做双线性插值，取 (x, y) 处的函数值；缺点或非有限值返回 NaN */
function sampleGridZ(
  grid: { x: number[][]; y: number[][]; z: (number | null)[][] },
  px: number,
  py: number
): number {
  const xs = grid.x[0]
  const ys = grid.y.map((row) => row[0])
  const z = grid.z
  if (!xs?.length || !ys?.length || !z?.length) return NaN
  const j = locateIndex(xs, px)
  const i = locateIndex(ys, py)
  const j2 = Math.min(j + 1, xs.length - 1)
  const i2 = Math.min(i + 1, ys.length - 1)
  const z00 = z[i]?.[j]
  const z01 = z[i]?.[j2]
  const z10 = z[i2]?.[j]
  const z11 = z[i2]?.[j2]
  if (z00 == null || z01 == null || z10 == null || z11 == null) return NaN
  const dx = xs[j2] - xs[j]
  const dy = ys[i2] - ys[i]
  const tx = dx === 0 ? 0 : (px - xs[j]) / dx
  const ty = dy === 0 ? 0 : (py - ys[i]) / dy
  const top = z00 + (z01 - z00) * tx
  const bottom = z10 + (z11 - z10) * tx
  return top + (bottom - top) * ty
}

type StationaryKind = 'min' | 'max' | 'saddle' | 'flat' | 'unknown'

/**
 * 用网格采样判断驻点类型：比较八个方向上的函数值。
 * 周围都比它高 → 极小；都比它低 → 极大；有升有降 → 鞍点。
 */
function classifyStationary(
  grid: { x: number[][]; y: number[][]; z: (number | null)[][] },
  px: number,
  py: number,
  f0: number,
  h: number
): { kind: StationaryKind; samples: number[] } {
  const dirs: [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [1, 1],
    [1, -1],
    [-1, 1],
    [-1, -1],
  ]
  const tol = 1e-9 * Math.max(1, Math.abs(f0))
  let higher = 0
  let lower = 0
  const samples: number[] = []
  for (const [dx, dy] of dirs) {
    const value = sampleGridZ(grid, px + dx * h, py + dy * h)
    if (!Number.isFinite(value)) return { kind: 'unknown', samples }
    samples.push(value)
    const diff = value - f0
    if (Math.abs(diff) <= tol) continue
    if (diff > 0) higher += 1
    else lower += 1
  }
  if (higher > 0 && lower > 0) return { kind: 'saddle', samples }
  if (higher > 0) return { kind: 'min', samples }
  if (lower > 0) return { kind: 'max', samples }
  return { kind: 'flat', samples }
}

const KIND_TEXT: Record<StationaryKind, string> = {
  min: '局部极小点',
  max: '局部极大点',
  saddle: '鞍点（不是极值）',
  flat: '平坦方向上的驻点',
  unknown: '无法判定',
}

export default function MultivariateFunction() {
  const guide = getModuleGuide('multivariate')
  // 分享状态：函数、观察点、取值范围与两个显示开关编码进 URL，复制链接即可复现这张图。
  // 范围是二维数组，用 JSON 传并做形状守卫，形状不符回退默认。
  const { initial: shared, publish: publishShare } = useShareState({
    f: 'x**2 + y**2',
    px: 1,
    py: 1,
    rng: DEFAULT_RANGES_JSON,
    grad: true,
    tan: true,
  })
  const [state, setState] = useState<MultivariateState>(() => {
    const ranges = parseJsonParam(shared.rng, DEFAULT_RANGES, isRangePair)
    return {
      ...DEFAULT_STATE,
      function: isValidFunctionExpression(shared.f) ? shared.f : DEFAULT_STATE.function,
      xRange: [ranges.x[0], ranges.x[1]] as [number, number],
      yRange: [ranges.y[0], ranges.y[1]] as [number, number],
      pointX: shared.px,
      pointY: shared.py,
      showGradient: shared.grad,
      showTangentPlane: shared.tan,
    }
  })
  const [data, setData] = useState<ComputeSurfaceData | null>(null)
  const [presets, setPresets] = useState<Preset[]>([])
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 梯度下降：参数、路径与播放状态
  const [learningRate, setLearningRate] = useState(0.1)
  const [descentSteps, setDescentSteps] = useState(40)
  const [descent, setDescent] = useState<DescentResult | null>(null)
  const [descentError, setDescentError] = useState<string | null>(null)
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [animationSpeed, setAnimationSpeed] = useState(1)
  const progressRef = useRef(0)
  // 用户当前的缩放 / 平移视图：重新渲染与重新取数都保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 复制链接：这一页没有 VisualizationWorkspace，外壳不给按钮，页面自己补一个
  const shareAvailable = useShareUrlAvailable()
  const [copyState, setCopyState] = useState<'idle' | 'ok' | 'fail'>('idle')
  const copyTimer = useRef<number | null>(null)

  const handleCopyLink = useCallback(async () => {
    const copied = await copyShareUrl()
    setCopyState(copied ? 'ok' : 'fail')
    if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    copyTimer.current = window.setTimeout(() => setCopyState('idle'), 2000)
  }, [])

  useEffect(() => {
    return () => {
      if (copyTimer.current !== null) window.clearTimeout(copyTimer.current)
    }
  }, [])

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      f: state.function,
      px: state.pointX,
      py: state.pointY,
      rng: JSON.stringify({ x: state.xRange, y: state.yRange }),
      grad: state.showGradient,
      tan: state.showTangentPlane,
    })
  }, [
    state.function,
    state.pointX,
    state.pointY,
    state.xRange,
    state.yRange,
    state.showGradient,
    state.showTangentPlane,
    publishShare,
  ])

  // 获取预设函数
  useEffect(() => {
    let active = true
    multivariateApi
      .getPresets()
      .then((response) => {
        if (active) setPresets(response.presets)
      })
      .catch(() => {
        if (active) setError('预设加载失败，请检查服务连接')
      })
    return () => {
      active = false
    }
  }, [])

  // 获取可视化数据
  const fetchData = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const response = await multivariateApi.compute({
        function: state.function,
        x_range: state.xRange,
        y_range: state.yRange,
        point_x: state.pointX,
        point_y: state.pointY,
        resolution: state.resolution,
        contour_levels: state.contourLevels,
        show_gradient: state.showGradient,
        show_tangent_plane: state.showTangentPlane,
      })
      if (response.success) {
        setData(response)
      } else {
        setError('计算失败，请检查函数与参数')
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : '无法连接到服务器')
    } finally {
      setLoading(false)
    }
  }, [state])

  useEffect(() => {
    fetchData()
  }, [fetchData])

  // 换题目（函数 / 观察点 / 范围）时回到自动定标
  const xMin = state.xRange[0]
  const xMax = state.xRange[1]
  const yMin = state.yRange[0]
  const yMax = state.yRange[1]
  useEffect(() => {
    setViewRange(null)
  }, [state.function, state.pointX, state.pointY, xMin, xMax, yMin, yMax])

  // 取梯度下降路径：多取一步，用来反推最后一点的梯度
  useEffect(() => {
    let active = true
    setDescentError(null)
    // 换函数 / 起点 / 步长时先清空旧路径，避免图上出现别的题目的轨迹
    setDescent(null)
    const request: GradientDescentRequest = {
      function: state.function,
      start_x: state.pointX,
      start_y: state.pointY,
      learning_rate: learningRate,
      steps: descentSteps + 1,
    }
    multivariateApi
      .gradientDescent(request)
      .then((response) => {
        if (!active) return
        const payload = (response?.data ?? null) as DescentResult | null
        if (!payload || !payload.success || !payload.path) {
          setDescent(null)
          setDescentError('梯度下降路径计算失败，请检查函数表达式')
          return
        }
        setDescent(payload)
      })
      .catch(() => {
        if (!active) return
        setDescent(null)
        setDescentError('无法计算梯度下降路径，请检查函数表达式')
      })
    return () => {
      active = false
    }
  }, [state.function, state.pointX, state.pointY, learningRate, descentSteps])

  // 动画：按时间推进进度，进度再映射到迭代步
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

  // 路径更新时回到起点
  useEffect(() => {
    progressRef.current = 0
    setProgress(0)
    setIsPlaying(false)
  }, [descent])

  const handleStateChange = <K extends keyof MultivariateState>(
    key: K,
    value: MultivariateState[K]
  ) => {
    setState((prev) => ({ ...prev, [key]: value }))
  }

  const applyPreset = (func: string) => {
    setState((prev) => ({ ...prev, function: func }))
  }

  const applyDescentPreset = (preset: DescentPreset) => {
    setLearningRate(preset.learningRate)
    setState((prev) => ({
      ...prev,
      function: preset.function,
      pointX: preset.pointX,
      pointY: preset.pointY,
    }))
  }

  const togglePlay = () => {
    if (displayPoints.length === 0) return
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }

  const resetAnimation = () => {
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }

  const seek = (value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }

  /**
   * 路径点 + 每一点的梯度。
   *
   * 后端按 x_{k+1} = x_k − η ∇f(x_k) 更新，所以 ∇f(x_k) = (x_k − x_{k+1}) / η：
   * 由此反推出的梯度就是后端实际用的那个梯度，不是另算的近似值。
   */
  const displayPoints = useMemo<DescentPoint[]>(() => {
    if (!descent?.path) return []
    const { x, y, z } = descent.path
    const n = Math.min(x.length, y.length, z.length)
    const limit = Math.min(n, descentSteps + 1)
    const points: DescentPoint[] = []
    for (let i = 0; i < limit; i++) {
      const gx = i + 1 < n && learningRate > 0 ? (x[i] - x[i + 1]) / learningRate : 0
      const gy = i + 1 < n && learningRate > 0 ? (y[i] - y[i + 1]) / learningRate : 0
      points.push({ x: x[i], y: y[i], z: z[i], gx, gy })
    }
    return points
  }, [descent, descentSteps, learningRate])

  const currentIndex = useMemo(() => {
    if (displayPoints.length === 0) return -1
    return Math.min(Math.round(progress * (displayPoints.length - 1)), displayPoints.length - 1)
  }, [progress, displayPoints])

  const currentPoint = currentIndex >= 0 ? displayPoints[currentIndex] : null
  const currentGradientMag = currentPoint ? Math.hypot(currentPoint.gx, currentPoint.gy) : 0

  /** 梯度场里的最大模长：用来让箭头长度真实反映坡度 */
  const fieldMaxMag = useMemo(() => {
    if (!data?.gradient) return 0
    let max = 0
    const { magnitude } = data.gradient
    for (const row of magnitude) {
      for (const value of row) {
        if (Number.isFinite(value) && value > max) max = value
      }
    }
    return max
  }, [data])

  const pathMaxMag = useMemo(() => {
    let max = 0
    for (const point of displayPoints) {
      const mag = Math.hypot(point.gx, point.gy)
      if (mag > max) max = mag
    }
    return max
  }, [displayPoints])

  /** 箭头长度的参照系：优先用梯度场，其次用路径本身 */
  const arrowReference = fieldMaxMag > 0 ? fieldMaxMag : pathMaxMag

  /** 终点的驻点类型：用曲面网格采样判断 */
  const terminalKind = useMemo(() => {
    if (!data?.surface || displayPoints.length < 2) return null
    const last = displayPoints[displayPoints.length - 1]
    const cell = (state.xRange[1] - state.xRange[0]) / Math.max(1, state.resolution - 1)
    const h = Math.max(2 * cell, 0.12)
    const inside =
      last.x >= state.xRange[0] &&
      last.x <= state.xRange[1] &&
      last.y >= state.yRange[0] &&
      last.y <= state.yRange[1]
    if (!inside) return null
    return classifyStationary(data.surface, last.x, last.y, last.z, h)
  }, [data, displayPoints, state.xRange, state.yRange, state.resolution])

  /**
   * 收敛状态：全部由数据判断，不写死「已找到极小值」。
   */
  const descentStatus = useMemo(() => {
    if (displayPoints.length < 2) return null
    const first = displayPoints[0]
    const last = displayPoints[displayPoints.length - 1]
    const prev = displayPoints[displayPoints.length - 2]
    const gStart = Math.hypot(first.gx, first.gy)
    const gLast = Math.hypot(last.gx, last.gy)
    const totalDrop = first.z - last.z
    const lastMove = Math.hypot(last.x - prev.x, last.y - prev.y)
    const lastDelta = Math.abs(last.z - prev.z)
    // 判定尺度：函数值本身的量级，避免把「下降很慢」误判成「已经停住」
    const fScale = Math.max(1, Math.abs(first.z), Math.abs(last.z))
    const stalled = lastDelta <= 1e-6 * fScale
    const gradTol = Math.max(1e-12, 1e-3 * gStart)
    // 相邻两步的位移方向相反 → 在两点之间来回震荡
    let flips = 0
    for (let i = 2; i < displayPoints.length; i++) {
      const ax = displayPoints[i - 1].x - displayPoints[i - 2].x
      const ay = displayPoints[i - 1].y - displayPoints[i - 2].y
      const bx = displayPoints[i].x - displayPoints[i - 1].x
      const by = displayPoints[i].y - displayPoints[i - 1].y
      if (ax * bx + ay * by < -1e-12) flips += 1
    }
    const escaped =
      last.x < state.xRange[0] ||
      last.x > state.xRange[1] ||
      last.y < state.yRange[0] ||
      last.y > state.yRange[1]

    let tone: 'success' | 'warning' = 'warning'
    let text = ''
    let note = ''

    if (!Number.isFinite(last.z) || Math.abs(last.z) > 1e12) {
      text = '数值发散：函数值已经溢出'
      note = '迭代把函数值带到极大或无界的位置，梯度下降在这里失效了。'
    } else if (flips >= 3) {
      text = '步长偏大：迭代在两点之间来回震荡，尚未收敛'
      note = '每一步都越过谷底再弹回来，函数值一直不下降。步长需要调小。'
    } else if (stalled && gLast <= gradTol) {
      const kind = terminalKind?.kind ?? 'unknown'
      if (kind === 'min') {
        tone = 'success'
        text = '已停在局部极小点（∇f ≈ 0）'
        note = '终点附近八个方向的取值都比它高，可以确认是局部极小点。'
      } else if (kind === 'max') {
        text = '停在局部极大点（∇f ≈ 0）'
        note = '终点附近八个方向的取值都比它低，这里是局部极大点。'
      } else if (kind === 'saddle') {
        text = '停在鞍点：∇f ≈ 0，但该点不是极值'
        note =
          '终点附近有方向取值更高、也有方向取值更低，说明这是鞍点。梯度为零让迭代停住，' +
          '可「停住」并不等于「找到了极值」——这正是梯度下降的局限。'
      } else {
        text = '停在驻点：∇f ≈ 0（附近取值几乎不变）'
        note = '梯度已经为零，迭代不再移动；从网格采样看附近取值几乎一样，无法判定极值类型。'
      }
    } else if (escaped) {
      text = '已走出图外：函数在这个方向没有下界'
      note = '迭代一路把函数值往下带，路径离开了绘图范围。梯度下降不会自己停下来。'
    } else if (totalDrop > 1e-9) {
      text = `仍在下降：本次共下降 ${fmt(totalDrop)}，尚未停住`
      note = '终点梯度还不为零，可以继续迭代，或增大步长。'
    } else {
      text = '函数值不再下降，但梯度仍不为零'
      note = '这一步没有让函数值变小，而梯度也没有归零，说明当前的步长与地形不匹配。'
    }

    return { text, tone, note, gStart, gLast, totalDrop, lastMove, flips }
  }, [displayPoints, terminalKind, state.xRange, state.yRange])

  /** 默认视野：只框住下降轨迹附近，不被整片数据范围撑开 */
  const defaultView = useMemo(() => {
    if (displayPoints.length === 0) return null
    const xs = displayPoints.map((point) => point.x)
    const ys = displayPoints.map((point) => point.y)
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    const span = Math.max(maxX - minX, maxY - minY, 0.8) * 1.3
    const [rx0, rx1] = state.xRange
    const [ry0, ry1] = state.yRange
    // 把窗口挪进数据范围内；窗口比整个范围还大时直接用整个范围
    const clamp = (lo: number, hi: number, min: number, max: number): [number, number] => {
      if (hi - lo >= max - min) return [min, max]
      let a = lo
      let b = hi
      if (b > max) {
        a -= b - max
        b = max
      }
      if (a < min) {
        b += min - a
        a = min
      }
      return [a, b]
    }
    const [x0, x1] = clamp(cx - span / 2, cx + span / 2, rx0, rx1)
    const [y0, y1] = clamp(cy - span / 2, cy + span / 2, ry0, ry1)
    return { x: [x0, x1] as [number, number], y: [y0, y1] as [number, number] }
  }, [displayPoints, state.xRange, state.yRange])

  // 构建 3D 曲面图数据
  const build3DData = (): Trace[] => {
    if (!data || !data.surface) return []

    const plots: Trace[] = []

    // 3D 曲面
    plots.push({
      type: 'surface',
      x: data.surface.x,
      y: data.surface.y,
      z: data.surface.z,
      colorscale: SURFACE_SCALE,
      colorbar: {
        title: { text: 'z = f(x,y)', font: { family: PLOT_SERIF, size: 12, color: INK_2 } },
        len: 0.55,
        thickness: 12,
        outlinewidth: 0,
        tickfont: { family: PLOT_SERIF, size: 11, color: INK_2 },
      },
      hovertemplate: 'x: %{x:.2f}<br>y: %{y:.2f}<br>z: %{z:.2f}<extra></extra>',
      showscale: true,
      name: '曲面 z = f(x, y)',
      showlegend: false,
    })

    // 梯度场（3D 带箭头的向量）：箭头长度正比于坡度
    if (state.showGradient && data.gradient) {
      const { x, y, u, v, magnitude } = data.gradient
      const lineX: (number | null)[] = []
      const lineY: (number | null)[] = []
      const lineZ: (number | null)[] = []

      // 稀疏采样：每隔2个点取一个，分布更广
      const skip = 2
      const maxMag = fieldMaxMag

      for (let i = 0; i < x.length; i += skip) {
        for (let j = 0; j < x[i].length; j += skip) {
          const px = x[i][j]
          const py = y[i][j]
          const pu = u[i][j]
          const pv = v[i][j]
          const mag = magnitude[i][j]
          const pz = data.surface.z[i]?.[j] ?? 0

          if (Number.isFinite(mag) && mag > 1e-6 && maxMag > 0) {
            const dirLen = Math.hypot(pu, pv)
            if (dirLen < 1e-9) continue
            const ux = pu / dirLen
            const uy = pv / dirLen
            const len = 0.55 * (mag / maxMag)
            const endX = px + ux * len
            const endY = py + uy * len
            const zOffset = 0.12 // z方向抬起，使箭头更明显
            const endZ = pz + zOffset

            // 主线段
            lineX.push(px, endX, null)
            lineY.push(py, endY, null)
            lineZ.push(pz, endZ, null)

            // 箭头头部
            const angle = Math.atan2(uy, ux)
            const headSize = 0.06
            const headAngle1 = angle + Math.PI * 0.85
            const headAngle2 = angle - Math.PI * 0.85

            lineX.push(endX, endX + headSize * Math.cos(headAngle1), null)
            lineY.push(endY, endY + headSize * Math.sin(headAngle1), null)
            lineZ.push(endZ, endZ, null)

            lineX.push(endX, endX + headSize * Math.cos(headAngle2), null)
            lineY.push(endY, endY + headSize * Math.sin(headAngle2), null)
            lineZ.push(endZ, endZ, null)
          }
        }
      }

      if (lineX.length > 0) {
        plots.push({
          type: 'scatter3d',
          mode: 'lines',
          x: lineX,
          y: lineY,
          z: lineZ,
          line: {
            color: MALACHITE,
            width: 2.5,
          },
          name: '梯度场',
          hoverinfo: 'skip',
          showlegend: false,
        })
      }
    }

    // 切平面
    if (state.showTangentPlane && data.tangent_plane) {
      plots.push({
        type: 'surface',
        x: data.tangent_plane.x,
        y: data.tangent_plane.y,
        z: data.tangent_plane.z,
        colorscale: [
          [0, withAlpha(GAMBOGE, 0.28)],
          [1, withAlpha(GAMBOGE, 0.28)],
        ],
        showscale: false,
        opacity: 0.6,
        name: '切平面',
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 观察点（也是梯度下降的起点）
    if (data.point) {
      plots.push({
        type: 'scatter3d',
        mode: 'markers',
        x: [data.point.x],
        y: [data.point.y],
        z: [data.point.z],
        marker: { size: 7, color: CINNABAR },
        name: '观察点',
        hovertemplate: `观察点 x: ${fmt(data.point.x)}<br>y: ${fmt(data.point.y)}<br>z: ${fmt(data.point.z)}<extra></extra>`,
        showlegend: false,
      })

      // 观察点处的梯度方向（上升最快的方向）
      if (data.partial_derivatives) {
        const { df_dx, df_dy } = data.partial_derivatives
        const mag = Math.hypot(df_dx, df_dy)
        if (mag > 1e-9) {
          const scale = 0.6
          plots.push({
            type: 'scatter3d',
            mode: 'lines',
            x: [data.point.x, data.point.x + (df_dx / mag) * scale],
            y: [data.point.y, data.point.y + (df_dy / mag) * scale],
            z: [data.point.z, data.point.z + 0.35],
            line: { color: INDIGO, width: 4 },
            name: '梯度方向',
            hovertemplate: '梯度方向（函数增长最快）<extra></extra>',
            showlegend: false,
          })
        }
      }
    }

    // 下降轨迹（贴在曲面上的三维折线）与当前迭代点
    if (displayPoints.length > 1) {
      plots.push({
        type: 'scatter3d',
        mode: 'lines',
        x: displayPoints.map((point) => point.x),
        y: displayPoints.map((point) => point.y),
        z: displayPoints.map((point) => point.z),
        line: { color: CINNABAR, width: 4 },
        name: '下降轨迹',
        hoverinfo: 'x+y+z',
        showlegend: false,
      })
    }
    if (currentPoint) {
      plots.push({
        type: 'scatter3d',
        mode: 'markers',
        x: [currentPoint.x],
        y: [currentPoint.y],
        z: [currentPoint.z],
        marker: {
          size: 9,
          color: CINNABAR,
          symbol: 'circle',
          line: { color: PAPER_CARD, width: 2 },
        },
        name: '当前迭代点',
        hovertemplate: `第 ${currentIndex} 步<br>x: ${fmt(currentPoint.x)}<br>y: ${fmt(currentPoint.y)}<br>z: ${fmt(currentPoint.z)}<extra></extra>`,
        showlegend: false,
      })
    }

    return plots
  }

  // 构建等高线图数据
  const buildContourData = (): Trace[] => {
    if (!data || !data.contour) return []

    const plots: Trace[] = []

    // 等高线：墨色细线 + 直接标出每条线的 z 值
    plots.push({
      type: 'contour',
      x: data.contour.x[0],
      y: data.contour.y.map((row) => row[0]),
      z: data.contour.z,
      ncontours: state.contourLevels,
      colorscale: CONTOUR_SCALE,
      line: { color: withAlpha(INK_3, 0.9), width: 1 },
      contours: {
        showlabels: true,
        labelfont: { family: PLOT_SERIF, size: 10, color: INK_2 },
      },
      showscale: false,
      hovertemplate: 'x: %{x:.2f}<br>y: %{y:.2f}<br>z: %{z:.2f}<extra></extra>',
      name: '等高线',
      showlegend: false,
    })

    // 梯度场（带箭头的向量）：箭头长度正比于坡度
    if (state.showGradient && data.gradient) {
      const { x, y, u, v, magnitude } = data.gradient

      const lineX: (number | null)[] = []
      const lineY: (number | null)[] = []

      // 稀疏采样：每隔2个点取一个，避免箭头过密
      const skip = 2
      const maxMag = fieldMaxMag

      for (let i = 0; i < x.length; i += skip) {
        for (let j = 0; j < x[i].length; j += skip) {
          const px = x[i][j]
          const py = y[i][j]
          const pu = u[i][j]
          const pv = v[i][j]
          const mag = magnitude[i][j]

          if (Number.isFinite(mag) && mag > 1e-6 && maxMag > 0) {
            const dirLen = Math.hypot(pu, pv)
            if (dirLen < 1e-9) continue
            const ux = pu / dirLen
            const uy = pv / dirLen
            const len = 0.55 * (mag / maxMag)
            const endX = px + ux * len
            const endY = py + uy * len

            // 线段
            lineX.push(px, endX, null)
            lineY.push(py, endY, null)

            // 箭头头部
            const angle = Math.atan2(uy, ux)
            const headSize = 0.06
            const headAngle1 = angle + Math.PI * 0.85
            const headAngle2 = angle - Math.PI * 0.85

            lineX.push(endX, endX + headSize * Math.cos(headAngle1), null)
            lineY.push(endY, endY + headSize * Math.sin(headAngle1), null)
            lineX.push(endX, endX + headSize * Math.cos(headAngle2), null)
            lineY.push(endY, endY + headSize * Math.sin(headAngle2), null)
          }
        }
      }

      if (lineX.length > 0) {
        plots.push({
          type: 'scatter',
          mode: 'lines',
          x: lineX,
          y: lineY,
          line: { color: MALACHITE, width: 1.8 },
          name: '梯度场',
          hoverinfo: 'skip',
          showlegend: false,
        })
      }
    }

    // 还没有路径时，先把观察点画出来
    if (displayPoints.length === 0 && data.point) {
      plots.push({
        type: 'scatter',
        mode: 'markers',
        x: [data.point.x],
        y: [data.point.y],
        marker: { size: 12, color: CINNABAR, symbol: 'circle-open', line: { width: 3 } },
        name: '观察点',
        hovertemplate: `x: ${fmt(data.point.x)}<br>y: ${fmt(data.point.y)}<extra></extra>`,
        showlegend: false,
      })
    }

    // 下降轨迹：未走到的部分虚线，已经走过的部分实线
    if (displayPoints.length > 1) {
      const remaining = displayPoints.slice(currentIndex < 0 ? 0 : currentIndex)
      if (remaining.length > 1) {
        plots.push({
          type: 'scatter',
          mode: 'lines',
          x: remaining.map((point) => point.x),
          y: remaining.map((point) => point.y),
          line: { color: withAlpha(INK_3, 0.9), width: 1.4, dash: 'dot' },
          name: '尚未走到的路径',
          hoverinfo: 'x+y',
          showlegend: false,
        })
      }
      const walked = displayPoints.slice(0, currentIndex + 1)
      if (walked.length > 1) {
        plots.push({
          type: 'scatter',
          mode: 'lines',
          x: walked.map((point) => point.x),
          y: walked.map((point) => point.y),
          line: { color: CINNABAR, width: 2.6 },
          name: '已经走过的下降轨迹',
          hoverinfo: 'x+y',
          showlegend: false,
        })
      }
      plots.push({
        type: 'scatter',
        mode: 'markers',
        x: displayPoints.map((point) => point.x),
        y: displayPoints.map((point) => point.y),
        marker: { color: CINNABAR, size: 4, opacity: 0.45 },
        name: '迭代点',
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 起点（观察点）
    if (displayPoints.length > 1) {
      const first = displayPoints[0]
      plots.push({
        type: 'scatter',
        mode: 'markers',
        x: [first.x],
        y: [first.y],
        marker: {
          size: 12,
          color: 'rgba(0,0,0,0)',
          symbol: 'circle-open',
          line: { color: CINNABAR, width: 2.5 },
        },
        name: '起点',
        hovertemplate: `起点 x: ${fmt(first.x)}<br>y: ${fmt(first.y)}<extra></extra>`,
        showlegend: false,
      })
    }

    // 当前迭代点与两个方向：+∇f（上坡最快）与 −∇f（实际下降方向）
    if (currentPoint) {
      const mag = Math.hypot(currentPoint.gx, currentPoint.gy)
      const ux = mag > 1e-9 ? currentPoint.gx / mag : 0
      const uy = mag > 1e-9 ? currentPoint.gy / mag : 0
      const len = arrowReference > 0 ? Math.min(0.9, (0.6 * mag) / arrowReference) : 0

      if (len > 1e-4) {
        const headSize = 0.08
        const angle = Math.atan2(uy, ux)
        const headAngle1 = angle + Math.PI * 0.85
        const headAngle2 = angle - Math.PI * 0.85
        for (const sign of [1, -1]) {
          const endX = currentPoint.x + sign * ux * len
          const endY = currentPoint.y + sign * uy * len
          plots.push({
            type: 'scatter',
            mode: 'lines',
            x: [
              currentPoint.x,
              endX,
              null,
              endX,
              endX + headSize * Math.cos(headAngle1),
              null,
              endX,
              endX + headSize * Math.cos(headAngle2),
            ],
            y: [
              currentPoint.y,
              endY,
              null,
              endY,
              endY + headSize * Math.sin(headAngle1),
              null,
              endY,
              endY + headSize * Math.sin(headAngle2),
            ],
            line: { color: sign > 0 ? PURPLE : AZURITE, width: 3 },
            name: sign > 0 ? '梯度方向 ∇f' : '下降方向 −∇f',
            hoverinfo: 'skip',
            showlegend: false,
          })
        }
      }

      plots.push({
        type: 'scatter',
        mode: 'markers',
        x: [currentPoint.x],
        y: [currentPoint.y],
        marker: {
          size: 13,
          color: CINNABAR,
          symbol: 'circle',
          line: { color: PAPER_CARD, width: 2 },
        },
        name: '当前迭代点',
        hovertemplate: `第 ${currentIndex} 步<br>x: ${fmt(currentPoint.x)}<br>y: ${fmt(currentPoint.y)}<br>z: ${fmt(currentPoint.z)}<extra></extra>`,
        showlegend: false,
      })
    }

    return plots
  }

  // 2D 图上的标注：把关键量的具体数值写清楚
  const buildContourAnnotations = (): Annotation[] => {
    if (!data) return []
    const annotations: Annotation[] = []
    if (displayPoints.length < 2) return annotations

    const first = displayPoints[0]
    const last = displayPoints[displayPoints.length - 1]

    annotations.push({
      ...labelStyle(INK_2),
      x: first.x,
      y: first.y,
      xanchor: 'center',
      yanchor: 'top',
      ay: -14,
      text: `起点 (${fmt(first.x)}, ${fmt(first.y)})`,
    })

    if (currentPoint) {
      const mag = Math.hypot(currentPoint.gx, currentPoint.gy)
      const ux = mag > 1e-9 ? currentPoint.gx / mag : 0
      const uy = mag > 1e-9 ? currentPoint.gy / mag : 0
      const len = arrowReference > 0 ? Math.min(0.9, (0.6 * mag) / arrowReference) : 0

      annotations.push({
        ...labelStyle(CINNABAR, {
          showarrow: true,
          arrowhead: 0,
          arrowwidth: 1.2,
          arrowcolor: CINNABAR,
          ax: -72,
          ay: -52,
          align: 'left',
        }),
        x: currentPoint.x,
        y: currentPoint.y,
        xanchor: 'center',
        yanchor: 'middle',
        text: `第 ${currentIndex} 步<br>x = ${fmt(currentPoint.x)}, y = ${fmt(currentPoint.y)}<br>f(x, y) = ${fmt(currentPoint.z)}`,
      })

      if (len > 1e-4) {
        annotations.push({
          ...labelStyle(PURPLE),
          x: currentPoint.x + ux * len,
          y: currentPoint.y + uy * len,
          xanchor: 'left',
          yanchor: 'bottom',
          text: `∇f = (${fmt(currentPoint.gx)}, ${fmt(currentPoint.gy)})\n|∇f| = ${fmt(mag)}`,
        })
        annotations.push({
          ...labelStyle(AZURITE),
          x: currentPoint.x - ux * len,
          y: currentPoint.y - uy * len,
          xanchor: 'right',
          yanchor: 'top',
          text: `−∇f = (${fmt(-currentPoint.gx)}, ${fmt(-currentPoint.gy)})`,
        })
      } else {
        // 梯度为零：没有方向可画，直接把零向量写在图上
        annotations.push({
          ...labelStyle(PURPLE, {
            showarrow: true,
            arrowhead: 0,
            arrowwidth: 1,
            arrowcolor: PURPLE,
            ax: 78,
            ay: -34,
            align: 'left',
          }),
          x: currentPoint.x,
          y: currentPoint.y,
          xanchor: 'center',
          yanchor: 'middle',
          text: `∇f = (${fmt(currentPoint.gx)}, ${fmt(currentPoint.gy)})\n|∇f| = ${fmt(mag)}\n梯度为零：没有方向可走`,
        })
      }
    }

    annotations.push({
      ...labelStyle(INK_2),
      x: last.x,
      y: last.y,
      xanchor: 'center',
      yanchor: 'top',
      ay: -12,
      text: `终点 (${fmt(last.x)}, ${fmt(last.y)})`,
    })

    if (descentStatus && terminalKind?.kind === 'saddle') {
      annotations.push({
        ...labelStyle(INK),
        x: last.x,
        y: last.y,
        xanchor: 'left',
        yanchor: 'top',
        ax: 16,
        ay: 22,
        showarrow: true,
        arrowhead: 0,
        arrowwidth: 1,
        arrowcolor: INK_3,
        align: 'left',
        text: '∇f = 0，迭代停住：<br>但这里是鞍点，不是极值',
      })
    }

    return annotations
  }

  // 3D 布局
  const layout3D = {
    title: {
      text: `3D 曲面图: z = ${state.function}`,
      font: { size: 14 },
    },
    scene: {
      xaxis: { title: 'x', range: state.xRange },
      yaxis: { title: 'y', range: state.yRange },
      zaxis: { title: 'z' },
      camera: {
        eye: { x: 1.5, y: 1.5, z: 1.2 },
      },
    },
    margin: { t: 50, r: 20, b: 50, l: 50 },
    showlegend: false,
    annotations: currentPoint
      ? [
          {
            ...labelStyle(INK_2, {
              xref: 'paper',
              yref: 'paper',
              x: 0.01,
              y: 0.99,
              xanchor: 'left',
              yanchor: 'top',
              align: 'left',
            }),
            text:
              `第 ${currentIndex} 步  x = ${fmt(currentPoint.x)}, y = ${fmt(currentPoint.y)}` +
              `\n f(x, y) = ${fmt(currentPoint.z)}` +
              `\n ∇f = (${fmt(currentPoint.gx)}, ${fmt(currentPoint.gy)})` +
              `\n |∇f| = ${fmt(currentGradientMag)}`,
          },
        ]
      : [],
  }

  // 2D 等高线布局
  const layout2D = {
    title: {
      text: `等高线图: z = ${state.function}`,
      font: { size: 14 },
      y: 0.98,
      x: 0.02,
      xanchor: 'left',
    },
    // uirevision：动画重绘与重新取数时保留用户自己的缩放与平移
    uirevision: `mv-${state.function}-${state.xRange[0]}-${state.xRange[1]}-${state.yRange[0]}-${state.yRange[1]}`,
    xaxis: axisWithView(
      { title: 'x', zeroline: true, showspikes: false },
      viewRange?.x ?? defaultView?.x
    ),
    // y 轴与 x 轴等比例锁定：等高线里的圆才不会被拉成椭圆
    yaxis: axisWithView(
      { title: 'y', zeroline: true, showspikes: false, scaleanchor: 'x', scaleratio: 1 },
      viewRange?.y ?? defaultView?.y
    ),
    hovermode: 'closest',
    margin: { t: 50, r: 50, b: 50, l: 50 },
    showlegend: false,
    annotations: buildContourAnnotations(),
  }

  /** 实时读数：把梯度下降的定义写成当前这一步的具体数值 */
  const renderReadout = () => {
    if (!data) return null
    const pd = data.partial_derivatives
    const point = data.point
    const obsMag = pd ? Math.hypot(pd.df_dx, pd.df_dy) : 0
    const prev = currentIndex > 0 ? displayPoints[currentIndex - 1] : null
    const stepDrop = prev && currentPoint ? prev.z - currentPoint.z : 0
    const fullDrop =
      currentIndex > 0 && displayPoints.length > 1
        ? displayPoints[currentIndex - 1].z - displayPoints[currentIndex].z
        : 0
    const totalDrop =
      displayPoints.length > 1 ? displayPoints[0].z - displayPoints[displayPoints.length - 1].z : 0

    return (
      <div className="viz-readout" aria-label="梯度下降实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">
            {currentPoint
              ? `梯度下降 · 第 ${currentIndex} / ${displayPoints.length - 1} 步`
              : '观察点读数'}
          </span>
          <span className="viz-readout-formula">
            {'x_{k+1} = x_k − η ∇f(x_k)，η = ' + learningRate}
          </span>
        </div>

        <span className="viz-readout-side" style={{ color: CINNABAR }}>
          观察点
        </span>
        <span className="viz-readout-cell">
          x = <b>{point ? fmt(point.x) : '—'}</b>，y = <b>{point ? fmt(point.y) : '—'}</b>
        </span>
        <span className="viz-readout-cell">
          f(x, y) = <b>{point ? fmt(point.z) : '—'}</b>
        </span>
        <span className="viz-readout-cell">
          |∇f| = <b>{fmt(obsMag)}</b>
        </span>

        {currentPoint && (
          <>
            <span className="viz-readout-side" style={{ color: INDIGO }}>
              当前迭代
            </span>
            <span className="viz-readout-cell">
              x = <b>{fmt(currentPoint.x)}</b>，y = <b>{fmt(currentPoint.y)}</b>
            </span>
            <span className="viz-readout-cell">
              f(x, y) = <b>{fmt(currentPoint.z)}</b>
            </span>
            <span className="viz-readout-cell">
              步长 η = <b>{learningRate}</b>
            </span>

            <span className="viz-readout-side" style={{ color: PURPLE }}>
              梯度
            </span>
            <span className="viz-readout-cell">
              ∂f/∂x = <b>{fmt(currentPoint.gx)}</b>
            </span>
            <span className="viz-readout-cell">
              ∂f/∂y = <b>{fmt(currentPoint.gy)}</b>
            </span>
            <span className="viz-readout-cell">
              |∇f| = <b>{fmt(currentGradientMag)}</b>
            </span>

            <span className="viz-readout-side" style={{ color: AZURITE }}>
              本轮下降
            </span>
            <span className={'viz-readout-cell ' + (stepDrop > 1e-12 ? 'ok' : 'bad')}>
              已下降 Δf = <b>{fmt(stepDrop)}</b> {stepDrop > 1e-12 ? '✓' : '✗'}
            </span>
            <span className="viz-readout-cell">
              整步 Δf = <b>{fmt(fullDrop)}</b>
            </span>
            <span className="viz-readout-cell">
              累计下降 = <b>{fmt(totalDrop)}</b>
            </span>
          </>
        )}
      </div>
    )
  }

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '多元函数可视化' },
        ]}
        title="多元函数可视化"
      />

      {/* 新手引导任务卡：先给任务方向与前置知识，再进入交互 */}
      <ModuleGuideCard moduleId="multivariate" />

      <div className="content-card" style={{ margin: '2rem auto', maxWidth: '1600px' }}>
        <div className="card-header">
          <h2>多元函数可视化</h2>
          <p>输入二元函数 z = f(x, y)，观察 3D 曲面图和等高线图，并播放梯度下降的每一步</p>
          {shareAvailable && (
            <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: '0.5rem' }}>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={handleCopyLink}
                title="把当前参数状态编码进链接，复制后别人打开即可复现这张图"
              >
                {copyState === 'ok'
                  ? '✓ 链接已复制'
                  : copyState === 'fail'
                    ? '复制失败，请手动复制地址栏'
                    : '🔗 复制链接'}
              </button>
            </div>
          )}
        </div>

        {/* 控制面板 */}
        <ControlTips tips={guide?.controlTips}>
          <div
            style={{
              background: 'var(--background)',
              borderRadius: '8px',
              padding: '1rem',
              marginBottom: '1rem',
            }}
          >
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: '1rem',
              }}
            >
              {/* 函数输入 */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>f(x, y) =</label>
                <input
                  type="text"
                  value={state.function}
                  onChange={(e) => handleStateChange('function', e.target.value)}
                  placeholder="例如: x**2 + y**2"
                />
              </div>

              {/* 观察点坐标 */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>观察点 x</label>
                <input
                  type="number"
                  step="0.1"
                  value={state.pointX}
                  onChange={(e) => handleStateChange('pointX', parseFloat(e.target.value) || 0)}
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>观察点 y</label>
                <input
                  type="number"
                  step="0.1"
                  value={state.pointY}
                  onChange={(e) => handleStateChange('pointY', parseFloat(e.target.value) || 0)}
                />
              </div>

              {/* 学习率 */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>学习率 η</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="0.001"
                    max="1"
                    step="0.001"
                    value={learningRate}
                    onChange={(e) => setLearningRate(parseFloat(e.target.value))}
                    data-tip="步长：每一步沿 −∇f 走多远。太大会在谷底两侧震荡，太小收敛很慢。"
                  />
                  <span className="slider-value">{learningRate.toFixed(3)}</span>
                </div>
              </div>

              {/* 迭代步数 */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>迭代步数</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="5"
                    max="60"
                    step="5"
                    value={descentSteps}
                    onChange={(e) => setDescentSteps(parseInt(e.target.value, 10))}
                    data-tip="一共迭代多少步。步数不够时，路径可能还没走到驻点。"
                  />
                  <span className="slider-value">{descentSteps}</span>
                </div>
              </div>

              {/* x 范围 */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>x 范围</label>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <input
                    type="number"
                    step="0.5"
                    value={state.xRange[0]}
                    onChange={(e) =>
                      handleStateChange('xRange', [
                        parseFloat(e.target.value) || -3,
                        state.xRange[1],
                      ])
                    }
                  />
                  <span style={{ alignSelf: 'center' }}>~</span>
                  <input
                    type="number"
                    step="0.5"
                    value={state.xRange[1]}
                    onChange={(e) =>
                      handleStateChange('xRange', [
                        state.xRange[0],
                        parseFloat(e.target.value) || 3,
                      ])
                    }
                  />
                </div>
              </div>

              {/* y 范围 */}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>y 范围</label>
                <div style={{ display: 'flex', gap: '0.5rem' }}>
                  <input
                    type="number"
                    step="0.5"
                    value={state.yRange[0]}
                    onChange={(e) =>
                      handleStateChange('yRange', [
                        parseFloat(e.target.value) || -3,
                        state.yRange[1],
                      ])
                    }
                  />
                  <span style={{ alignSelf: 'center' }}>~</span>
                  <input
                    type="number"
                    step="0.5"
                    value={state.yRange[1]}
                    onChange={(e) =>
                      handleStateChange('yRange', [
                        state.yRange[0],
                        parseFloat(e.target.value) || 3,
                      ])
                    }
                  />
                </div>
              </div>
            </div>

            {/* 预设函数 */}
            <div style={{ marginTop: '1rem' }}>
              <label
                style={{
                  fontSize: '0.875rem',
                  color: 'var(--text-secondary)',
                  marginBottom: '0.5rem',
                  display: 'block',
                }}
              >
                预设函数
              </label>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                {presets.map((preset, idx) => (
                  <button
                    key={idx}
                    className="btn btn-secondary"
                    onClick={() => applyPreset(preset.function)}
                    style={{ fontSize: '0.75rem', padding: '0.4rem 0.75rem' }}
                    title={preset.description}
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
            </div>

            {/* 梯度下降预设：含起点与步长，带反例 */}
            <div style={{ marginTop: '1rem' }}>
              <label
                style={{
                  fontSize: '0.875rem',
                  color: 'var(--text-secondary)',
                  marginBottom: '0.5rem',
                  display: 'block',
                }}
              >
                梯度下降预设（函数 + 起点 + 步长）
              </label>
              <div className="limit-example-chips">
                {DESCENT_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    className={
                      'limit-example-chip ' +
                      (state.function === preset.function &&
                      state.pointX === preset.pointX &&
                      state.pointY === preset.pointY &&
                      learningRate === preset.learningRate
                        ? 'active'
                        : '')
                    }
                    onClick={() => applyDescentPreset(preset)}
                  >
                    <span className="limit-example-name">{preset.name}</span>
                    <span className="limit-example-desc">{preset.description}</span>
                  </button>
                ))}
              </div>
            </div>

            {/* 显示选项 */}
            <div style={{ marginTop: '1rem', display: 'flex', gap: '1.5rem', flexWrap: 'wrap' }}>
              <label
                style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}
              >
                <input
                  type="checkbox"
                  checked={state.showGradient}
                  onChange={(e) => handleStateChange('showGradient', e.target.checked)}
                />
                显示梯度场
              </label>
              <label
                style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}
              >
                <input
                  type="checkbox"
                  checked={state.showTangentPlane}
                  onChange={(e) => handleStateChange('showTangentPlane', e.target.checked)}
                />
                显示切平面
              </label>
            </div>

            {/* 动画控制 */}
            <div style={{ marginTop: '1rem' }}>
              <div className="form-section-title">梯度下降动画</div>
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={displayPoints.length === 0}
                >
                  {isPlaying ? '暂停' : '播放下降动画'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={displayPoints.length === 0}
                >
                  重置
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
                  <label>迭代进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={displayPoints.length === 0}
                  />
                </div>
              </div>
            </div>
          </div>
        </ControlTips>

        {/* 图上元素说明：把图例颜色和文字对应起来 */}
        <GuideReadouts readouts={guide?.readouts ?? []} />

        {/* 错误信息 */}
        {error && (
          <div style={{ marginBottom: '1rem' }}>
            <ErrorState message={error} />
          </div>
        )}
        {descentError && (
          <div style={{ marginBottom: '1rem' }}>
            <ErrorState message={descentError} />
          </div>
        )}

        {/* 可视化区域：读数条在上，3D 曲面与等高线并排 */}
        {loading && !data && <LoadingState text="正在计算曲面数据..." />}

        {data && data.success && (
          <div style={{ position: 'relative', height: 'min(78vh, 760px)', margin: '1rem 0' }}>
            <div className="viz-stage">
              {renderReadout()}
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))',
                  gridAutoRows: 'minmax(0, 1fr)',
                  gap: 'var(--space-2)',
                  flex: 1,
                  minHeight: 0,
                }}
              >
                <div className="visualization-plot-wrapper">
                  <Plot
                    data={build3DData() as unknown as PlotParams['data']}
                    layout={layout3D as unknown as PlotParams['layout']}
                    config={{ responsive: true, scrollZoom: true, displayModeBar: true }}
                    style={{ width: '100%', height: '100%' }}
                  />
                </div>
                <div className="visualization-plot-wrapper">
                  <Plot
                    data={buildContourData() as unknown as PlotParams['data']}
                    layout={layout2D as unknown as PlotParams['layout']}
                    config={{ responsive: true, scrollZoom: true, displayModeBar: true }}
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
            </div>
          </div>
        )}

        {!data && !loading && (
          <div className="empty-state">
            <div className="empty-state-icon">📈</div>
            <p>输入二元函数并调整参数，开始探索曲面与梯度下降</p>
          </div>
        )}

        {/* 偏导数信息 */}
        {data && data.partial_derivatives && (
          <div
            className="info-panel"
            style={{
              marginTop: '1rem',
              background: withAlpha(INDIGO, 0.05),
              borderColor: withAlpha(INDIGO, 0.2),
            }}
          >
            <h4>偏导数信息（观察点）</h4>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: '1rem',
              }}
            >
              <div className="info-item">
                <span>∂f/∂x</span>
                <span>{fmt(data.partial_derivatives.df_dx)}</span>
              </div>
              <div className="info-item">
                <span>∂f/∂y</span>
                <span>{fmt(data.partial_derivatives.df_dy)}</span>
              </div>
              <div className="info-item">
                <span>函数值 f(x,y)</span>
                <span>{data.point ? fmt(data.point.z) : '-'}</span>
              </div>
              <div className="info-item">
                <span>梯度模长</span>
                <span>
                  {fmt(
                    Math.sqrt(
                      data.partial_derivatives.df_dx ** 2 + data.partial_derivatives.df_dy ** 2
                    )
                  )}
                </span>
              </div>
            </div>
            <p
              style={{ fontSize: '0.875rem', marginTop: '0.5rem', color: 'var(--text-secondary)' }}
            >
              偏导数表达式: ∂f/∂x = {data.partial_derivatives.df_dx_expr}, ∂f/∂y ={' '}
              {data.partial_derivatives.df_dy_expr}
            </p>
          </div>
        )}

        {/* 切平面方程 */}
        {data && data.tangent_plane && (
          <div
            className="info-panel"
            style={{
              marginTop: '1rem',
              background: withAlpha(GAMBOGE, 0.05),
              borderColor: withAlpha(GAMBOGE, 0.2),
            }}
          >
            <h4>切平面方程</h4>
            <p style={{ fontFamily: 'monospace', fontSize: '1rem' }}>
              {data.tangent_plane.equation}
            </p>
          </div>
        )}

        {/* 梯度下降诊断 */}
        {descentStatus && (
          <div
            className="info-panel"
            style={{
              marginTop: '1rem',
              background: withAlpha(CINNABAR, 0.05),
              borderColor: withAlpha(CINNABAR, 0.2),
            }}
          >
            <h4>梯度下降诊断</h4>
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
                gap: '1rem',
              }}
            >
              <div className="info-item">
                <span>状态</span>
                <span>{descentStatus.text}</span>
              </div>
              <div className="info-item">
                <span>起点梯度模长</span>
                <span>{fmt(descentStatus.gStart)}</span>
              </div>
              <div className="info-item">
                <span>终点梯度模长</span>
                <span>{fmt(descentStatus.gLast)}</span>
              </div>
              <div className="info-item">
                <span>函数值总变化</span>
                <span>
                  {descentStatus.totalDrop >= 0 ? '下降 ' : '上升 '}
                  {fmt(Math.abs(descentStatus.totalDrop))}
                </span>
              </div>
              <div className="info-item">
                <span>末步位移</span>
                <span>{fmt(descentStatus.lastMove)}</span>
              </div>
              <div className="info-item">
                <span>终点类型</span>
                <span>{terminalKind ? KIND_TEXT[terminalKind.kind] : '无法判定'}</span>
              </div>
            </div>
            <p className="viz-note">{descentStatus.note}</p>
          </div>
        )}

        {/* 图例说明 */}
        <div className="info-panel" style={{ marginTop: '1rem' }}>
          <h4>图例说明</h4>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))',
              gap: '0.5rem',
              fontSize: '0.875rem',
            }}
          >
            <p>
              <span style={{ color: CINNABAR }}>●</span> 当前迭代点与下降轨迹（朱砂）
              <br />
              <span style={{ color: INDIGO }}>→</span> 观察点处的梯度方向（靛青，上升最快）
              <br />
              <span style={{ color: GAMBOGE }}>■</span> 切平面（赭黄，半透明）
              <br />
              <span style={{ color: MALACHITE }}>→</span> 梯度场（石绿，箭头越长坡越陡）
            </p>
            <p>
              <span style={{ color: PURPLE }}>→</span> 当前点的 ∇f（上坡最快方向）
              <br />
              <span style={{ color: AZURITE }}>→</span> 当前点的 −∇f（实际迭代方向）
              <br />
              <span style={{ color: INK_3 }}>┄</span> 尚未走到的路径（虚线）
              <br />
              <span style={{ color: INK_2 }}>—</span> 等高线（线上直接标出 z 的数值）
            </p>
          </div>
        </div>
      </div>
    </div>
  )
}
