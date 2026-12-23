import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotlyHTMLElement, PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import { calculusApi, DerivativeRequest, SecantRequest } from '../services/api'
import { debounce } from '../utils/timing'
import { isValidFunctionExpression } from '../utils/math'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import { extendDomain } from '../utils/plot'
import GuessStepper, { type GuessStep } from '../components/GuessStepper'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import TabBar from '../components/TabBar'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import RangeInput from '../components/RangeInput'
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
import { useShareState } from '../lib/shareState'

interface DerivativeData {
  function_curve: { x: number[]; y: (number | null)[] }
  tangent_line: {
    x: number[]
    y: number[]
    slope: number
    intercept: number
    equation: string
  }
  normal_line: {
    x: number[]
    y: number[]
    slope: number
    equation: string
  }
  point: { x: number; y: number }
  derivative: { value: number; expression: string }
  analysis: {
    differentiable: boolean
    first_derivative: {
      expression: string
      value: number | null
      sign: 'positive' | 'negative' | 'zero'
    }
    second_derivative: {
      expression: string
      value: number | null
      concavity: 'concave_up' | 'concave_down' | 'linear'
    }
    curvature: number
    critical_point: boolean
    local_extrema: 'local_min' | 'local_max' | null
    monotonicity: string
    slope_triangle: {
      x0: number
      y0: number
      x1: number
      y1: number
      x2: number
      y2: number
    } | null
  }
  critical_points: Array<{ x: number; y: number; type: 'local_min' | 'local_max' | 'stationary' }>
  domain_range: number[]
}

interface SecantData {
  function_curve: { x: number[]; y: (number | null)[] }
  point: { x: number; y: number }
  secants: Array<{
    h: number
    x1: number
    f_x1: number
    slope: number
    x: number[]
    y: number[]
  }>
  tangent: { x: number[]; y: number[]; slope: number }
  steps: Array<{ index: number; h: number; slope: number; error: number; description: string }>
  animation: { total_frames: number; h_values: number[]; target_slope: number }
  domain_range: number[]
}

interface LinearApproxData {
  function_curve: { x: number[]; y: (number | null)[] }
  linear_approximation: {
    x: number[]
    y: number[]
    slope: number
    intercept: number
    equation: string
  }
  error_curve: { x: number[]; y: (number | null)[] }
  error_area: { x: number[]; y: (number | null)[] }
  error_estimate: {
    max_second_derivative: number
    error_bound_formula: string
    error_bound_values: number[]
    x_values: number[]
  }
  point: { x: number; y: number }
  analysis: DerivativeData['analysis']
  domain_range: number[]
}

interface HigherDerivativeData {
  function: string
  x0: number
  curves: Array<{
    order: number
    name: string
    expression: string
    value_at_x0: number
    sign_summary: string
    x: number[]
    y: (number | null)[]
  }>
  domain_range: number[]
}

/** 割线模式的一个差商样本：h 为步长，slope 为差商 [f(x₀+h) − f(x₀)] / h */
interface SecantSample {
  h: number
  slope: number
  x1: number
  fX1: number
}

/** 割线模式的数据模型：两侧差商 + 切线斜率 + 退化情形的判定结果 */
interface SecantModel {
  /** h < 0 的一侧，按 |h| 由大到小 */
  left: SecantSample[]
  /** h > 0 的一侧，按 |h| 由大到小 */
  right: SecantSample[]
  /** 切线斜率；不可导或竖直时为 null */
  tangentSlope: number | null
  /** finite：两侧收敛到同一个值；corner：尖点；vertical：差商发散 */
  kind: 'finite' | 'corner' | 'vertical' | 'unknown'
  leftLimit: number | null
  rightLimit: number | null
  hMax: number
  hMin: number
}

interface DerivativeExample {
  name: string
  function: string
  x0: number
  description: string
  domain_range: [number, number]
  /** 打开示例时切换到的模式 */
  mode: 'tangent' | 'secant' | 'linear' | 'higher'
}

/**
 * 一条 trace：plotly 的 Data 是庞大的联合类型，页面里的字面量直接标注满足不了，
 * 这里用本页自己的宽松描述，交给 Plot 组件时统一断言。
 */
interface Trace {
  x?: Array<number | null>
  y?: Array<number | null>
  type?: string
  mode?: string
  name?: string
  fill?: string
  fillcolor?: string
  line?: { color?: string; width?: number; dash?: string }
  marker?: {
    color?: string | string[]
    size?: number
    symbol?: string
    line?: { color?: string; width?: number }
  }
  opacity?: number
  text?: string[]
  hoverinfo?: string
  hovertemplate?: string
  showlegend?: boolean
}

/** 标注与形状：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

/** 布局对象 */
type Layout = Record<string, unknown>

/** 每一侧采样的差商个数：采样越密，动画里插值出来的斜率越贴近真实差商 */
const SECANT_SAMPLE_COUNT = 120
/** h 从 h_max 连续缩小到 h_max · 10^(−SECANT_DECADES) */
const SECANT_DECADES = 4
/** 一轮动画的时长（毫秒），实际时长再除以速度 */
const SECANT_ANIMATION_MS = 9000
/**
 * 差商发散的判据：log|q| 对 log|h| 的回归斜率低于此值，
 * 说明 |q| 随 h → 0 持续增大（切线竖直，导数为无穷）。
 */
const SECANT_DIVERGENCE_TREND = -0.2

const EXAMPLES: DerivativeExample[] = [
  {
    name: '抛物线 x²',
    function: 'x**2',
    x0: 2,
    description: 'f′(2) = 4，切线斜率为正',
    domain_range: [-1, 4],
    mode: 'tangent',
  },
  {
    name: '水平切线 x²',
    function: 'x**2',
    x0: 0,
    description: 'f′(0) = 0，驻点：切线与 x 轴重合',
    domain_range: [-2, 2],
    mode: 'tangent',
  },
  {
    name: '正弦 sin(x)',
    function: 'sin(x)',
    x0: 1.5708,
    description: 'f′(π/2) = 0，水平切线是临界点',
    domain_range: [-3, 3],
    mode: 'tangent',
  },
  {
    name: '立方 x³ − 3x',
    function: 'x**3 - 3*x',
    x0: 1,
    description: 'f′(1) = 0，局部极小值',
    domain_range: [-2, 3],
    mode: 'tangent',
  },
  {
    name: '指数 eˣ',
    function: 'exp(x)',
    x0: 0,
    description: 'f′(0) = 1，函数值与导数值相等',
    domain_range: [-2, 2],
    mode: 'tangent',
  },
  {
    name: '平方根 √x',
    function: 'sqrt(x)',
    x0: 1,
    description: 'f′(1) = 1/2，定义域受限：x < 0 处没有实值',
    domain_range: [0, 3],
    mode: 'tangent',
  },
  {
    name: '反例：不可导 |x|',
    function: 'abs(x)',
    x0: 0,
    description: '右差商 +1、左差商 −1 不相等，x₀ 处不可导',
    domain_range: [-2, 2],
    mode: 'secant',
  },
  {
    name: '反例：竖直切线 x^(2/3)',
    function: 'abs(x)**(2/3)',
    x0: 0,
    description: '差商随 h → 0 持续增大，切线竖直、导数为无穷',
    domain_range: [-1, 2],
    mode: 'secant',
  },
]

const defaultRequest: DerivativeRequest = {
  function: 'x**2',
  x0: 2,
  domain_range: [-1, 4],
}

/** 分享链接里数值的兜底范围：输入框没有 min/max，坏链接不该把页面带进极端值 */
const SHARED_ABS_LIMIT = 1e4

/** 把链接里的数值钳制到 [min, max] */
function clampShared(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

const TABS = [
  { key: 'tangent', label: '切线与法线' },
  { key: 'secant', label: '割线逼近' },
  { key: 'linear', label: '局部线性近似' },
  { key: 'higher', label: '高阶导数' },
]

const STEPS: GuessStep[] = [
  {
    title: '割线斜率',
    description: '在 (x₀, f(x₀)) 附近取一点 (x₀+h, f(x₀+h))，连接两点的直线称为割线。',
    prompt: '如果两点离得越来越近，这条割线会越来越像什么？',
  },
  {
    title: '让 h → 0',
    description: '当 h 越来越小时，割线逐渐贴近曲线在 x₀ 处的局部形状。',
    prompt: 'h 趋近 0 时，割线斜率的极限有几何意义吗？',
  },
  {
    title: '得到切线',
    description: '割线的极限位置就是切线，其斜率即为函数在 x₀ 处的瞬时变化率。',
    prompt: '切线和割线最本质的区别是什么？',
  },
  {
    title: '导数的定义',
    description: "f'(x₀) = lim(h→0) [f(x₀+h) - f(x₀)] / h，表示切线的斜率。",
    prompt: '用自己的话说说：导数衡量的是函数在哪方面的变化？',
  },
]

/**
 * 生成两侧的差商采样点。
 *
 * h 按等比数列从 hMax 递减到 hMin，正负各一份；
 * 动画里的 h 是连续的，采样点越密，插值出来的斜率越接近真实差商。
 */
function buildSecantHValues(x0: number, domain: [number, number]): number[] {
  const [dMin, dMax] = domain
  const width = Math.max(dMax - dMin, 1e-6)
  const roomLeft = x0 - dMin
  const roomRight = dMax - x0
  const room = Math.min(roomLeft > 0 ? roomLeft : Infinity, roomRight > 0 ? roomRight : Infinity)
  const hMax = Math.max(Math.min(width * 0.35, room), width * 1e-4)
  const hMin = hMax * Math.pow(10, -SECANT_DECADES)
  const values: number[] = []
  for (let i = 0; i <= SECANT_SAMPLE_COUNT; i++) {
    const h = Number((hMax * Math.pow(hMin / hMax, i / SECANT_SAMPLE_COUNT)).toFixed(12))
    values.push(h, -h)
  }
  return values
}

/**
 * log|q| 对 log|h| 的最小二乘斜率。
 * 斜率为负说明 |差商| 随 h → 0 增大，即差商在发散。
 */
function secantTrend(samples: SecantSample[]): number | null {
  const pts = samples
    .slice(-12)
    .filter((s) => Number.isFinite(s.slope) && Math.abs(s.slope) > 1e-12)
  if (pts.length < 4) return null
  let sumX = 0
  let sumY = 0
  for (const p of pts) {
    sumX += Math.log(Math.abs(p.h))
    sumY += Math.log(Math.abs(p.slope))
  }
  const mx = sumX / pts.length
  const my = sumY / pts.length
  let num = 0
  let den = 0
  for (const p of pts) {
    const dx = Math.log(Math.abs(p.h)) - mx
    num += dx * (Math.log(Math.abs(p.slope)) - my)
    den += dx * dx
  }
  if (den === 0) return null
  return num / den
}

/** 在 log|h| 空间线性插值差商：动画里的 h 连续变化，采样点是离散的 */
function interpolateSecantSlope(samples: SecantSample[], absH: number): number | null {
  if (samples.length === 0 || !Number.isFinite(absH) || absH <= 0) return null
  const first = samples[0]
  const last = samples[samples.length - 1]
  if (absH >= Math.abs(first.h)) return first.slope
  if (absH <= Math.abs(last.h)) return last.slope
  for (let i = 0; i < samples.length - 1; i++) {
    const a = samples[i]
    const b = samples[i + 1]
    const aAbs = Math.abs(a.h)
    const bAbs = Math.abs(b.h)
    if (absH <= aAbs && absH >= bAbs) {
      const t = (Math.log(absH) - Math.log(aAbs)) / (Math.log(bAbs) - Math.log(aAbs))
      return a.slope + (b.slope - a.slope) * t
    }
  }
  return last.slope
}

/**
 * 把后端返回的割线数据整理成两侧差商 + 切线斜率 + 退化情形判定。
 *
 * 判定只用数据说话：
 * - 两侧差商都有限且几乎相等 → 可导，切线斜率取后端给出的值；
 * - 两侧差商都有限但不等 → 尖点（不可导）；
 * - |差商| 随 h → 0 持续增大 → 切线竖直（导数为无穷）。
 */
function buildSecantModel(secantData: SecantData | null): SecantModel | null {
  if (!secantData) return null
  const toSample = (s: SecantData['secants'][number]): SecantSample => ({
    h: s.h,
    slope: s.slope,
    x1: s.x1,
    fX1: s.f_x1,
  })
  const left = secantData.secants
    .filter((s) => s.h < 0)
    .map(toSample)
    .sort((a, b) => Math.abs(b.h) - Math.abs(a.h))
  const right = secantData.secants
    .filter((s) => s.h > 0)
    .map(toSample)
    .sort((a, b) => Math.abs(b.h) - Math.abs(a.h))

  const hMax = right.length > 0 ? Math.abs(right[0].h) : 0
  const hMin = right.length > 0 ? Math.abs(right[right.length - 1].h) : 0
  const leftLimit = left.length > 0 ? left[left.length - 1].slope : null
  const rightLimit = right.length > 0 ? right[right.length - 1].slope : null
  const backendSlope = secantData.tangent.slope

  const trendLeft = secantTrend(left)
  const trendRight = secantTrend(right)
  const diverging =
    (trendLeft !== null && trendLeft < SECANT_DIVERGENCE_TREND) ||
    (trendRight !== null && trendRight < SECANT_DIVERGENCE_TREND)

  // 容差按 h 的量级给：收敛中的差商在左右两侧本来就有 h 量级的差别
  const limitGap =
    leftLimit !== null && rightLimit !== null ? Math.abs(leftLimit - rightLimit) : Infinity
  const limitTol = Math.max(
    1e-9,
    10 * hMin * (1 + Math.abs(leftLimit ?? 0) + Math.abs(rightLimit ?? 0))
  )

  let kind: SecantModel['kind'] = 'unknown'
  let tangentSlope: number | null = null
  if (diverging) {
    kind = 'vertical'
  } else if (limitGap <= limitTol) {
    kind = 'finite'
    tangentSlope = Number.isFinite(backendSlope)
      ? backendSlope
      : leftLimit !== null && rightLimit !== null
        ? (leftLimit + rightLimit) / 2
        : null
  } else {
    kind = 'corner'
  }

  return { left, right, tangentSlope, kind, leftLimit, rightLimit, hMax, hMin }
}

/**
 * 默认视野：只框住关心的区域（切点附近），而不是被整条数据范围撑开。
 * 用户缩放之后由 viewRange 接管，这里只负责「换题目时回到自动定标」。
 */
function computeDefaultView(
  curves: Array<{ x: number[]; y: (number | null)[] }>,
  x0: number,
  domain: [number, number],
  xHalf: number,
  lines: Array<{ slope: number; intercept: number }> = []
): ViewRange | null {
  const [dMin, dMax] = domain
  const width = Math.max(dMax - dMin, 1e-6)
  const half = Math.min(Math.max(xHalf, width * 1e-3), width)
  const center =
    dMax - half < dMin + half ? (dMin + dMax) / 2 : Math.min(Math.max(x0, dMin + half), dMax - half)
  const xRange: [number, number] = [center - half, center + half]

  let minY = Infinity
  let maxY = -Infinity
  for (const curve of curves) {
    curve.x.forEach((xv, i) => {
      if (xv < xRange[0] || xv > xRange[1]) return
      const yv = curve.y[i]
      if (yv === null || yv === undefined || !Number.isFinite(yv)) return
      if (yv < minY) minY = yv
      if (yv > maxY) maxY = yv
    })
  }
  for (const line of lines) {
    if (!Number.isFinite(line.slope) || !Number.isFinite(line.intercept)) continue
    for (const xv of xRange) {
      const yv = line.slope * xv + line.intercept
      if (!Number.isFinite(yv)) continue
      if (yv < minY) minY = yv
      if (yv > maxY) maxY = yv
    }
  }
  if (!Number.isFinite(minY) || !Number.isFinite(maxY)) {
    return { x: xRange, y: [-1, 1] }
  }
  if (maxY - minY < 1e-9) {
    minY -= 1
    maxY += 1
  }
  const pad = (maxY - minY) * 0.12
  return { x: xRange, y: [minY - pad, maxY + pad] }
}

/** 直线在给定横坐标处的纵坐标 */
function lineY(slope: number, intercept: number, x: number): number {
  return slope * x + intercept
}

export default function DerivativeTangent() {
  // 分享状态：探索模式、函数、求导点与绘图范围编码进 URL，复制链接即可复现这张图。
  // 模式用页面自己的标签列表校验，数值先钳制到安全范围，坏链接回退到默认。
  const { initial: shared, publish: publishShare } = useShareState({
    mode: 'tangent',
    f: defaultRequest.function,
    x0: defaultRequest.x0,
    a: defaultRequest.domain_range[0],
    b: defaultRequest.domain_range[1],
  })
  const sharedMode = TABS.some((tab) => tab.key === shared.mode)
    ? (shared.mode as 'tangent' | 'secant' | 'linear' | 'higher')
    : 'tangent'
  const sharedFunction = isValidFunctionExpression(shared.f) ? shared.f : defaultRequest.function
  const sharedX0 = clampShared(shared.x0, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  const sharedA = clampShared(shared.a, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  const sharedB = clampShared(shared.b, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  // 绘图范围必须左小右大，否则回退到默认区间
  const sharedDomain: [number, number] =
    sharedA < sharedB
      ? [sharedA, sharedB]
      : [defaultRequest.domain_range[0], defaultRequest.domain_range[1]]

  const [activeMode, setActiveMode] = useState<'tangent' | 'secant' | 'linear' | 'higher'>(
    sharedMode
  )
  const [request, setRequest] = useState<DerivativeRequest>({
    function: sharedFunction,
    x0: sharedX0,
    domain_range: sharedDomain,
  })
  const [tangentData, setTangentData] = useState<DerivativeData | null>(null)
  const [secantData, setSecantData] = useState<SecantData | null>(null)
  const [linearData, setLinearData] = useState<LinearApproxData | null>(null)
  const [higherData, setHigherData] = useState<HigherDerivativeData | null>(null)
  const [secantProgress, setSecantProgress] = useState(0)
  const [isSecantPlaying, setIsSecantPlaying] = useState(false)
  const [secantSpeed, setSecantSpeed] = useState(1)
  const secantProgressRef = useRef(0)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [currentRange, setCurrentRange] = useState<[number, number]>([-1, 4])
  const [activeStep, setActiveStep] = useState(0)
  const [magnifierEnabled, setMagnifierEnabled] = useState(false)
  const [magnifierZoom, setMagnifierZoom] = useState(4)
  const [isUpdating, setIsUpdating] = useState(false)
  const [visibleHigherCurves, setVisibleHigherCurves] = useState<Set<number>>(new Set([0, 1, 2]))
  // 用户当前的缩放 / 平移视图：重渲染与重新取数都保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)
  const plotRef = useRef<PlotlyHTMLElement | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      mode: activeMode,
      f: request.function,
      x0: request.x0,
      a: request.domain_range[0],
      b: request.domain_range[1],
    })
  }, [activeMode, request, publishShare])

  const [domainMin, domainMax] = request.domain_range
  const domainRange: [number, number] = [domainMin, domainMax]

  // 差商采样点：函数 / 求导点 / 绘图范围变了就重新生成
  const secantHValues = useMemo(
    () => buildSecantHValues(request.x0, [domainMin, domainMax]),
    [request.x0, domainMin, domainMax]
  )

  const fetchTangentData = useCallback(
    async (range?: [number, number], isManual = false) => {
      if (!isValidFunctionExpression(request.function)) {
        if (isManual) setError('请输入有效的函数表达式（包含变量 x）')
        setIsUpdating(false)
        return
      }

      setIsUpdating(true)
      setError(null)
      const activeRange = range || request.domain_range
      const extendedRange = extendDomain(activeRange as [number, number])
      try {
        const response = await calculusApi.derivative({
          ...request,
          domain_range: extendedRange,
        })
        if (response.success) {
          setTangentData(response.data)
          setCurrentRange(activeRange as [number, number])
        } else {
          if (isManual) setError(response.error || '函数表达式无效，请检查语法')
        }
      } catch {
        if (isManual) setError('无法解析函数表达式，请检查输入')
      } finally {
        setLoading(false)
        setIsUpdating(false)
      }
    },
    [request]
  )

  const fetchSecantData = useCallback(
    async (range?: [number, number], isManual = false) => {
      if (!isValidFunctionExpression(request.function)) {
        if (isManual) setError('请输入有效的函数表达式（包含变量 x）')
        setIsUpdating(false)
        return
      }

      setIsUpdating(true)
      setError(null)
      const activeRange = range || request.domain_range
      const extendedRange = extendDomain(activeRange as [number, number])
      try {
        const secantRequest: SecantRequest = {
          function: request.function,
          x0: request.x0,
          h_values: secantHValues,
          domain_range: extendedRange,
        }
        const response = await calculusApi.secantApproximation(secantRequest)
        if (response.success) {
          setSecantData(response.data)
          setCurrentRange(activeRange as [number, number])
        } else {
          if (isManual) setError(response.error || '函数表达式无效，请检查语法')
        }
      } catch {
        if (isManual) setError('无法解析函数表达式，请检查输入')
      } finally {
        setLoading(false)
        setIsUpdating(false)
      }
    },
    [request, secantHValues]
  )

  const fetchLinearData = useCallback(
    async (range?: [number, number], isManual = false) => {
      if (!isValidFunctionExpression(request.function)) {
        if (isManual) setError('请输入有效的函数表达式（包含变量 x）')
        setIsUpdating(false)
        return
      }

      setIsUpdating(true)
      setError(null)
      const activeRange = range || request.domain_range
      const extendedRange = extendDomain(activeRange as [number, number])
      try {
        const response = await calculusApi.linearApproximation({
          ...request,
          domain_range: extendedRange,
        })
        if (response.success) {
          setLinearData(response.data)
          setCurrentRange(activeRange as [number, number])
        } else {
          if (isManual) setError(response.error || '函数表达式无效，请检查语法')
        }
      } catch {
        if (isManual) setError('无法解析函数表达式，请检查输入')
      } finally {
        setLoading(false)
        setIsUpdating(false)
      }
    },
    [request]
  )

  const fetchHigherData = useCallback(
    async (range?: [number, number], isManual = false) => {
      if (!isValidFunctionExpression(request.function)) {
        if (isManual) setError('请输入有效的函数表达式（包含变量 x）')
        setIsUpdating(false)
        return
      }

      setIsUpdating(true)
      setError(null)
      const activeRange = range || request.domain_range
      const extendedRange = extendDomain(activeRange as [number, number])
      try {
        const response = await calculusApi.higherDerivatives({
          ...request,
          order: 3,
          domain_range: extendedRange,
        })
        if (response.success) {
          setHigherData(response.data)
          setCurrentRange(activeRange as [number, number])
        } else {
          if (isManual) setError(response.error || '函数表达式无效，请检查语法')
        }
      } catch {
        if (isManual) setError('无法解析函数表达式，请检查输入')
      } finally {
        setLoading(false)
        setIsUpdating(false)
      }
    },
    [request]
  )

  useEffect(() => {
    setLoading(true)
    const timer = window.setTimeout(() => {
      switch (activeMode) {
        case 'tangent':
          fetchTangentData(undefined, true)
          break
        case 'secant':
          fetchSecantData(undefined, true)
          break
        case 'linear':
          fetchLinearData(undefined, true)
          break
        case 'higher':
          fetchHigherData(undefined, true)
          break
      }
    }, 200)
    return () => window.clearTimeout(timer)
  }, [activeMode, fetchTangentData, fetchSecantData, fetchLinearData, fetchHigherData])

  // 割线动画：按时间推进进度，h 连续缩小，不做离散跳帧
  useEffect(() => {
    if (!isSecantPlaying) return undefined
    let frame = 0
    let last: number | null = null
    const duration = SECANT_ANIMATION_MS / secantSpeed

    const tick = (now: number) => {
      if (last !== null) {
        const next = Math.min(1, secantProgressRef.current + (now - last) / duration)
        secantProgressRef.current = next
        setSecantProgress(next)
        if (next >= 1) {
          setIsSecantPlaying(false)
          return
        }
      }
      last = now
      frame = requestAnimationFrame(tick)
    }

    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [isSecantPlaying, secantSpeed])

  // 数据切换时重置割线动画
  useEffect(() => {
    secantProgressRef.current = 0
    setSecantProgress(0)
    setIsSecantPlaying(false)
  }, [secantData])

  const handleRelayoutCore = useCallback(
    (newXRange: [number, number], rangeType: 'tangent' | 'secant' | 'linear' | 'higher') => {
      const currentWidth = currentRange[1] - currentRange[0]
      const newWidth = newXRange[1] - newXRange[0]
      const centerDiff = Math.abs(
        (currentRange[0] + currentRange[1]) / 2 - (newXRange[0] + newXRange[1]) / 2
      )

      if (newWidth > currentWidth * 1.2 || centerDiff > currentWidth * 0.3) {
        switch (rangeType) {
          case 'tangent':
            fetchTangentData(newXRange)
            break
          case 'secant':
            fetchSecantData(newXRange)
            break
          case 'linear':
            fetchLinearData(newXRange)
            break
          case 'higher':
            fetchHigherData(newXRange)
            break
        }
      }
    },
    [currentRange, fetchTangentData, fetchSecantData, fetchLinearData, fetchHigherData]
  )

  const handleRelayout = useMemo(
    () =>
      debounce(
        (event: PlotRelayoutEvent, rangeType: 'tangent' | 'secant' | 'linear' | 'higher') => {
          if (!event['xaxis.range[0]'] || !event['xaxis.range[1]']) return
          const newXRange: [number, number] = [event['xaxis.range[0]'], event['xaxis.range[1]']]
          handleRelayoutCore(newXRange, rangeType)
        },
        300
      ),
    [handleRelayoutCore]
  )

  const handleInputChange = (field: keyof DerivativeRequest, value: string | number | number[]) => {
    setRequest((prev) => ({ ...prev, [field]: value }))
  }

  const applyExample = (example: DerivativeExample) => {
    setRequest({
      function: example.function,
      x0: example.x0,
      domain_range: example.domain_range,
    })
    setActiveMode(example.mode)
  }

  const toggleSecantPlay = () => {
    if (!secantModel) return
    if (!isSecantPlaying && secantProgressRef.current >= 1) {
      secantProgressRef.current = 0
      setSecantProgress(0)
    }
    setIsSecantPlaying((prev) => !prev)
  }

  const resetSecantAnimation = () => {
    setIsSecantPlaying(false)
    secantProgressRef.current = 0
    setSecantProgress(0)
  }

  const seekSecant = (value: number) => {
    setIsSecantPlaying(false)
    secantProgressRef.current = value
    setSecantProgress(value)
  }

  const toggleHigherCurve = (order: number) => {
    setVisibleHigherCurves((prev) => {
      const next = new Set(prev)
      if (next.has(order)) {
        next.delete(order)
      } else {
        next.add(order)
      }
      return next
    })
  }

  // 换题目（函数 / 求导点 / 模式 / 绘图范围）时回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [activeMode, request.function, request.x0, domainMin, domainMax])

  // ---------- 割线模式的数据模型 ----------

  const secantModel = useMemo(() => buildSecantModel(secantData), [secantData])

  /** 当前进度对应的 h：连续缩小，从 hMax 到 hMin */
  const currentH = useMemo(() => {
    if (!secantModel || secantModel.hMax <= 0 || secantModel.hMin <= 0) return 0
    return secantModel.hMax * Math.pow(secantModel.hMin / secantModel.hMax, secantProgress)
  }, [secantModel, secantProgress])

  const rightSlope = useMemo(
    () => (secantModel ? interpolateSecantSlope(secantModel.right, currentH) : null),
    [secantModel, currentH]
  )
  const leftSlope = useMemo(
    () => (secantModel ? interpolateSecantSlope(secantModel.left, currentH) : null),
    [secantModel, currentH]
  )

  const secantPoint = secantData?.point ?? null
  const tangentSlope = secantModel?.tangentSlope ?? null

  /** 右割线上的当前点 (x₀+h, f(x₀+h)) */
  const rightPoint = useMemo(() => {
    if (!secantPoint || rightSlope === null) return null
    return { x: secantPoint.x + currentH, y: secantPoint.y + rightSlope * currentH }
  }, [secantPoint, rightSlope, currentH])

  /** 左割线上的当前点 (x₀−h, f(x₀−h)) */
  const leftPoint = useMemo(() => {
    if (!secantPoint || leftSlope === null) return null
    return { x: secantPoint.x - currentH, y: secantPoint.y - leftSlope * currentH }
  }, [secantPoint, leftSlope, currentH])

  const rightError = useMemo(
    () =>
      rightSlope !== null && tangentSlope !== null ? Math.abs(rightSlope - tangentSlope) : null,
    [rightSlope, tangentSlope]
  )
  const leftError = useMemo(
    () => (leftSlope !== null && tangentSlope !== null ? Math.abs(leftSlope - tangentSlope) : null),
    [leftSlope, tangentSlope]
  )

  // ---------- 默认视野 ----------

  const defaultView = useMemo<ViewRange | null>(() => {
    const width = domainMax - domainMin
    if (activeMode === 'secant') {
      if (!secantData || !secantModel || !secantPoint) return null
      const lines: Array<{ slope: number; intercept: number }> = []
      if (tangentSlope !== null) {
        lines.push({
          slope: tangentSlope,
          intercept: secantPoint.y - tangentSlope * secantPoint.x,
        })
      }
      return computeDefaultView(
        [secantData.function_curve],
        secantPoint.x,
        [domainMin, domainMax],
        Math.max(secantModel.hMax * 1.35, width * 1e-3),
        lines
      )
    }
    if (activeMode === 'tangent') {
      if (!tangentData) return null
      const lines: Array<{ slope: number; intercept: number }> = []
      if (Number.isFinite(tangentData.tangent_line.slope)) {
        lines.push({
          slope: tangentData.tangent_line.slope,
          intercept: tangentData.tangent_line.intercept,
        })
      }
      if (Number.isFinite(tangentData.normal_line.slope)) {
        lines.push({
          slope: tangentData.normal_line.slope,
          intercept: tangentData.point.y - tangentData.normal_line.slope * tangentData.point.x,
        })
      }
      return computeDefaultView(
        [tangentData.function_curve],
        tangentData.point.x,
        [domainMin, domainMax],
        width * 0.45,
        lines
      )
    }
    if (activeMode === 'linear') {
      if (!linearData) return null
      const lines: Array<{ slope: number; intercept: number }> = []
      if (Number.isFinite(linearData.linear_approximation.slope)) {
        lines.push({
          slope: linearData.linear_approximation.slope,
          intercept: linearData.linear_approximation.intercept,
        })
      }
      return computeDefaultView(
        [linearData.function_curve],
        linearData.point.x,
        [domainMin, domainMax],
        width * 0.35,
        lines
      )
    }
    if (!higherData) return null
    const visible = higherData.curves.filter((c) => visibleHigherCurves.has(c.order))
    return computeDefaultView(
      visible.map((c) => ({ x: c.x, y: c.y })),
      higherData.x0,
      [domainMin, domainMax],
      width * 0.5
    )
  }, [
    activeMode,
    domainMin,
    domainMax,
    secantData,
    secantModel,
    secantPoint,
    tangentSlope,
    tangentData,
    linearData,
    higherData,
    visibleHigherCurves,
  ])

  /** 用户视图优先：缩放之后不会被自动定标抢回去 */
  const effectiveView = viewRange ?? defaultView

  // ---------- 画图数据 ----------

  /** 直线在绘图范围内的两个端点 */
  const lineTrace = (slope: number, color: string, width: number, dash?: string, name?: string) => {
    if (!Number.isFinite(slope) || !secantPoint) return null
    const [dMin, dMax] = domainRange
    return {
      x: [dMin, dMax],
      y: [
        lineY(slope, secantPoint.y - slope * secantPoint.x, dMin),
        lineY(slope, secantPoint.y - slope * secantPoint.x, dMax),
      ],
      type: 'scatter',
      mode: 'lines',
      name: name ?? '',
      line: { color, width, ...(dash ? { dash } : {}) },
      hoverinfo: 'skip',
      showlegend: false,
    }
  }

  // 切线模式：绘制函数、切线、法线、切点、斜率三角形、临界点
  const tangentPlotData: Trace[] = tangentData
    ? [
        {
          x: tangentData.function_curve.x,
          y: tangentData.function_curve.y,
          type: 'scatter',
          mode: 'lines',
          name: 'f(x)',
          line: { color: CINNABAR, width: 2.5 },
          hovertemplate: 'f(%{x:.3f}) = %{y:.3f}<extra></extra>',
          showlegend: false,
        },
        ...(Number.isFinite(tangentData.tangent_line.slope)
          ? [
              {
                x: tangentData.tangent_line.x,
                y: tangentData.tangent_line.y,
                type: 'scatter',
                mode: 'lines',
                name: '切线',
                line: { color: INDIGO, width: 2.5 },
                hoverinfo: 'name',
                showlegend: false,
              },
            ]
          : []),
        ...(Number.isFinite(tangentData.normal_line.slope)
          ? [
              {
                x: tangentData.normal_line.x,
                y: tangentData.normal_line.y,
                type: 'scatter',
                mode: 'lines',
                name: '法线',
                line: { color: MALACHITE, width: 2, dash: 'dash' },
                hoverinfo: 'name',
                showlegend: false,
              },
            ]
          : []),
        // 斜率三角形
        ...(tangentData.analysis.slope_triangle
          ? [
              {
                x: [
                  tangentData.analysis.slope_triangle.x0,
                  tangentData.analysis.slope_triangle.x1,
                  tangentData.analysis.slope_triangle.x2,
                  tangentData.analysis.slope_triangle.x0,
                ],
                y: [
                  tangentData.analysis.slope_triangle.y0,
                  tangentData.analysis.slope_triangle.y1,
                  tangentData.analysis.slope_triangle.y2,
                  tangentData.analysis.slope_triangle.y0,
                ],
                type: 'scatter',
                mode: 'lines',
                name: '斜率三角形',
                line: { color: GAMBOGE, width: 1.5 },
                fill: 'toself',
                fillcolor: 'rgba(176, 125, 31, 0.12)',
                hoverinfo: 'skip',
                showlegend: false,
              },
            ]
          : []),
        // 临界点
        ...(tangentData.critical_points.length > 0
          ? [
              {
                x: tangentData.critical_points.map((p) => p.x),
                y: tangentData.critical_points.map((p) => p.y),
                type: 'scatter',
                mode: 'markers',
                name: '临界点',
                marker: {
                  color: tangentData.critical_points.map((p) =>
                    p.type === 'local_min' ? MALACHITE : p.type === 'local_max' ? CINNABAR : GAMBOGE
                  ),
                  size: 10,
                  symbol: 'diamond',
                },
                hovertemplate: '%{text}<br>x=%{x:.3f}, y=%{y:.3f}<extra></extra>',
                text: tangentData.critical_points.map((p) =>
                  p.type === 'local_min' ? '局部极小' : p.type === 'local_max' ? '局部极大' : '驻点'
                ),
                showlegend: false,
              },
            ]
          : []),
        {
          x: [tangentData.point.x],
          y: [tangentData.point.y],
          type: 'scatter',
          mode: 'markers',
          name: '切点',
          marker: {
            color: INDIGO,
            size: 14,
            symbol: 'circle',
            line: { color: '#ffffff', width: 2 },
          },
          hovertemplate: '切点 (%{x:.3f}, %{y:.3f})<extra></extra>',
          showlegend: false,
        },
      ]
    : []

  // 割线模式
  const secantPlotData: Trace[] =
    secantData && secantModel && secantPoint
      ? [
          {
            x: secantData.function_curve.x,
            y: secantData.function_curve.y,
            type: 'scatter',
            mode: 'lines',
            name: 'f(x)',
            line: { color: CINNABAR, width: 2.5 },
            hovertemplate: 'f(%{x:.3f}) = %{y:.3f}<extra></extra>',
            showlegend: false,
          },
          // 切线：割线的极限位置
          ...(tangentSlope !== null
            ? [lineTrace(tangentSlope, INDIGO, 2.5, undefined, '切线（h → 0 的极限）')].filter(
                (t) => t !== null
              )
            : []),
          // 左割线（h < 0）
          ...(leftSlope !== null
            ? [lineTrace(leftSlope, PURPLE, 2, undefined, '左割线')].filter((t) => t !== null)
            : []),
          // 右割线（h > 0）
          ...(rightSlope !== null
            ? [lineTrace(rightSlope, AZURITE, 2, undefined, '右割线')].filter((t) => t !== null)
            : []),
          // 斜率三角形：横边是 h，竖边是 f(x₀+h) − f(x₀)
          ...(leftPoint
            ? [
                {
                  x: [secantPoint.x, secantPoint.x, leftPoint.x, secantPoint.x],
                  y: [secantPoint.y, leftPoint.y, leftPoint.y, secantPoint.y],
                  type: 'scatter',
                  mode: 'lines',
                  name: '左斜率三角形',
                  line: { color: PURPLE, width: 1.5 },
                  fill: 'toself',
                  fillcolor: 'rgba(109, 74, 125, 0.12)',
                  hoverinfo: 'skip',
                  showlegend: false,
                },
              ]
            : []),
          ...(rightPoint
            ? [
                {
                  x: [secantPoint.x, secantPoint.x, rightPoint.x, secantPoint.x],
                  y: [secantPoint.y, rightPoint.y, rightPoint.y, secantPoint.y],
                  type: 'scatter',
                  mode: 'lines',
                  name: '右斜率三角形',
                  line: { color: AZURITE, width: 1.5 },
                  fill: 'toself',
                  fillcolor: 'rgba(58, 124, 165, 0.12)',
                  hoverinfo: 'skip',
                  showlegend: false,
                },
              ]
            : []),
          // 切点 (x₀, f(x₀))
          {
            x: [secantPoint.x],
            y: [secantPoint.y],
            type: 'scatter',
            mode: 'markers',
            name: '切点',
            marker: {
              color: CINNABAR,
              size: 14,
              symbol: 'circle',
              line: { color: '#ffffff', width: 2 },
            },
            hovertemplate: '切点 (%{x:.3f}, %{y:.3f})<extra></extra>',
            showlegend: false,
          },
          // 左当前点
          ...(leftPoint
            ? [
                {
                  x: [leftPoint.x],
                  y: [leftPoint.y],
                  type: 'scatter',
                  mode: 'markers',
                  name: 'x₀ − h',
                  marker: {
                    color: PURPLE,
                    size: 11,
                    symbol: 'diamond',
                    line: { color: '#ffffff', width: 2 },
                  },
                  hovertemplate: 'x₀ − h = %{x:.4f}<extra></extra>',
                  showlegend: false,
                },
              ]
            : []),
          // 右当前点
          ...(rightPoint
            ? [
                {
                  x: [rightPoint.x],
                  y: [rightPoint.y],
                  type: 'scatter',
                  mode: 'markers',
                  name: 'x₀ + h',
                  marker: {
                    color: AZURITE,
                    size: 11,
                    symbol: 'diamond',
                    line: { color: '#ffffff', width: 2 },
                  },
                  hovertemplate: 'x₀ + h = %{x:.4f}<extra></extra>',
                  showlegend: false,
                },
              ]
            : []),
        ]
      : []

  // 线性近似模式
  const linearPlotData: Trace[] = linearData
    ? [
        {
          x: linearData.function_curve.x,
          y: linearData.function_curve.y,
          type: 'scatter',
          mode: 'lines',
          name: 'f(x)',
          line: { color: CINNABAR, width: 2.5 },
          hoverinfo: 'name',
          showlegend: false,
        },
        {
          x: linearData.linear_approximation.x,
          y: linearData.linear_approximation.y,
          type: 'scatter',
          mode: 'lines',
          name: '线性近似 L(x)',
          line: { color: INDIGO, width: 2.5, dash: 'dash' },
          hoverinfo: 'name',
          showlegend: false,
        },
        // 误差区域
        ...(linearData.error_area.x.length > 0
          ? [
              {
                x: linearData.error_area.x,
                y: linearData.error_area.y,
                type: 'scatter',
                mode: 'lines',
                name: '误差 f(x)-L(x)',
                fill: 'tozeroy',
                fillcolor: 'rgba(63, 125, 92, 0.12)',
                line: { color: MALACHITE, width: 1 },
                hoverinfo: 'name',
                showlegend: false,
              },
            ]
          : []),
        {
          x: [linearData.point.x],
          y: [linearData.point.y],
          type: 'scatter',
          mode: 'markers',
          name: '切点',
          marker: {
            color: INDIGO,
            size: 14,
            symbol: 'circle',
            line: { color: '#ffffff', width: 2 },
          },
          hoverinfo: 'name',
          showlegend: false,
        },
      ]
    : []

  // 高阶导数模式
  const higherPlotData: Trace[] = higherData
    ? higherData.curves
        .filter((curve) => visibleHigherCurves.has(curve.order))
        .map((curve) => ({
          x: curve.x,
          y: curve.y,
          type: 'scatter',
          mode: 'lines',
          name: curve.name,
          line: {
            color: [CINNABAR, INDIGO, MALACHITE, GAMBOGE][curve.order % 4],
            width: curve.order === 0 ? 2.5 : 2,
          },
          hoverinfo: 'name',
          showlegend: false,
        }))
    : []

  // ---------- 图上标注 ----------

  const annotations: Annotation[] = []

  if (activeMode === 'secant' && secantData && secantModel && secantPoint) {
    const xView = effectiveView?.x ?? [secantPoint.x - 1, secantPoint.x + 1]
    const xTangentLabel = secantPoint.x + 0.32 * (xView[1] - secantPoint.x)
    const xSecantLabel = secantPoint.x + 0.66 * (xView[1] - secantPoint.x)
    const xLeftLabel = secantPoint.x - 0.66 * (secantPoint.x - xView[0])

    if (tangentSlope !== null) {
      annotations.push({
        ...labelStyle(INDIGO),
        x: xTangentLabel,
        y: lineY(tangentSlope, secantPoint.y - tangentSlope * secantPoint.x, xTangentLabel),
        xanchor: 'left',
        yanchor: 'bottom',
        text: '切线斜率 f′(x₀) = ' + fmt(tangentSlope, 4),
      })
    }
    if (rightSlope !== null) {
      annotations.push({
        ...labelStyle(AZURITE),
        x: xSecantLabel,
        y: lineY(rightSlope, secantPoint.y - rightSlope * secantPoint.x, xSecantLabel),
        xanchor: 'left',
        yanchor: 'bottom',
        text: '右割线斜率 = ' + fmt(rightSlope, 4),
      })
    }
    if (leftSlope !== null) {
      annotations.push({
        ...labelStyle(PURPLE),
        x: xLeftLabel,
        y: lineY(leftSlope, secantPoint.y - leftSlope * secantPoint.x, xLeftLabel),
        xanchor: 'right',
        yanchor: 'bottom',
        text: '左割线斜率 = ' + fmt(leftSlope, 4),
      })
    }
    if (rightError !== null) {
      annotations.push({
        ...labelStyle(INK_2),
        x: xSecantLabel,
        y: rightPoint ? rightPoint.y : secantPoint.y,
        xanchor: 'left',
        yanchor: 'top',
        yshift: -2,
        text: '与切线斜率之差 = ' + fmt(rightError, 3),
      })
    }
    annotations.push({
      ...labelStyle(INK_2),
      x: secantPoint.x,
      y: secantPoint.y,
      showarrow: true,
      arrowhead: 0,
      arrowwidth: 1,
      arrowcolor: INK_3,
      ax: -28,
      ay: -34,
      xanchor: 'right',
      yanchor: 'bottom',
      text: '(x₀, f(x₀)) = (' + fmt(secantPoint.x, 3) + ', ' + fmt(secantPoint.y, 3) + ')',
    })
    if (secantModel.kind === 'corner') {
      annotations.push({
        ...labelStyle(INK),
        x: secantPoint.x,
        y: secantPoint.y,
        xanchor: 'center',
        yanchor: 'top',
        yshift: -34,
        text: 'x₀ 处不可导：左右差商不相等',
      })
    }
    if (secantModel.kind === 'vertical') {
      annotations.push({
        ...labelStyle(INK),
        x: secantPoint.x,
        y: secantPoint.y,
        xanchor: 'center',
        yanchor: 'top',
        yshift: -34,
        text: 'x₀ 处切线竖直：差商发散',
      })
    }
  }

  if (activeMode === 'tangent' && tangentData) {
    const { point, tangent_line, analysis } = tangentData
    const xView = effectiveView?.x ?? [point.x - 1, point.x + 1]
    const xLabel = point.x + 0.55 * (xView[1] - point.x)
    if (Number.isFinite(tangent_line.slope)) {
      annotations.push({
        ...labelStyle(INDIGO),
        x: xLabel,
        y: lineY(tangent_line.slope, tangent_line.intercept, xLabel),
        xanchor: 'left',
        yanchor: 'bottom',
        text: '切线斜率 f′(x₀) = ' + fmt(tangent_line.slope, 4),
      })
    }
    const triangle = analysis.slope_triangle
    if (triangle) {
      const rise = triangle.y1 - triangle.y0
      const run = triangle.x1 - triangle.x0
      annotations.push({
        ...labelStyle(GAMBOGE),
        x: (triangle.x1 + triangle.x2) / 2,
        y: triangle.y2,
        xanchor: 'left',
        yanchor: 'top',
        text: 'Δy = ' + fmt(rise, 3) + '，Δx = ' + fmt(run, 3),
      })
    }
    annotations.push({
      ...labelStyle(INK_2),
      x: point.x,
      y: point.y,
      showarrow: true,
      arrowhead: 0,
      arrowwidth: 1,
      arrowcolor: INK_3,
      ax: -28,
      ay: -34,
      xanchor: 'right',
      yanchor: 'bottom',
      text: '切点 (' + fmt(point.x, 3) + ', ' + fmt(point.y, 3) + ')',
    })
    if (!analysis.differentiable) {
      annotations.push({
        ...labelStyle(INK),
        x: point.x,
        y: point.y,
        xanchor: 'center',
        yanchor: 'top',
        yshift: -34,
        text: 'x₀ 处不可导：没有切线',
      })
    }
  }

  if (activeMode === 'linear' && linearData) {
    const { point, linear_approximation } = linearData
    const xView = effectiveView?.x ?? [point.x - 1, point.x + 1]
    const xLabel = point.x + 0.45 * (xView[1] - point.x)
    annotations.push({
      ...labelStyle(INDIGO),
      x: xLabel,
      y: lineY(linear_approximation.slope, linear_approximation.intercept, xLabel),
      xanchor: 'left',
      yanchor: 'bottom',
      text: 'L(x) = ' + linear_approximation.equation,
    })
    annotations.push({
      ...labelStyle(INK_2),
      x: point.x,
      y: point.y,
      showarrow: true,
      arrowhead: 0,
      arrowwidth: 1,
      arrowcolor: INK_3,
      ax: -28,
      ay: -34,
      xanchor: 'right',
      yanchor: 'bottom',
      text: '切点 (' + fmt(point.x, 3) + ', ' + fmt(point.y, 3) + ')',
    })
  }

  if (activeMode === 'higher' && higherData) {
    higherData.curves
      .filter((curve) => visibleHigherCurves.has(curve.order))
      .forEach((curve) => {
        annotations.push({
          ...labelStyle([CINNABAR, INDIGO, MALACHITE, GAMBOGE][curve.order % 4]),
          x: higherData.x0,
          y: curve.value_at_x0,
          xanchor: 'left',
          yanchor: 'middle',
          xshift: 8,
          text: curve.name + ' = ' + fmt(curve.value_at_x0, 4),
        })
      })
  }

  // ---------- 布局 ----------

  const baseLayout: Layout = {
    // uirevision + 受控 range 双保险：数据刷新（割线动画、重新取数）时保留用户的缩放与平移
    uirevision: `derivative-${activeMode}-${request.function}-${request.x0}`,
    xaxis: axisWithView({ title: 'x', zeroline: true, showspikes: false }, effectiveView?.x),
    yaxis: axisWithView({ title: 'f(x)', zeroline: true, showspikes: false }, effectiveView?.y),
    showlegend: false,
    dragmode: 'pan',
    margin: { t: 20, r: 28, b: 48, l: 58 },
    autosize: true,
    annotations,
    shapes:
      activeMode === 'secant' && secantModel?.kind === 'vertical' && secantPoint
        ? [
            {
              type: 'line',
              xref: 'x',
              yref: 'paper',
              x0: secantPoint.x,
              x1: secantPoint.x,
              y0: 0,
              y1: 1,
              line: { color: INDIGO, width: 2, dash: 'dash' },
            },
          ]
        : [],
  }

  const getCurrentPlotData = () => {
    switch (activeMode) {
      case 'tangent':
        return tangentPlotData
      case 'secant':
        return secantPlotData
      case 'linear':
        return linearPlotData
      case 'higher':
        return higherPlotData
      default:
        return []
    }
  }

  const getCurrentLayout = () => baseLayout

  const getMagnifierData = () => {
    if (!linearData && !tangentData) return []
    const data = activeMode === 'linear' ? linearData : tangentData
    if (!data) return []
    const x0 = data.point.x
    const y0 = data.point.y
    const plotData: Trace[] = [
      {
        x: data.function_curve.x,
        y: data.function_curve.y,
        type: 'scatter',
        mode: 'lines',
        line: { color: CINNABAR, width: 2 },
        showlegend: false,
      },
    ]
    if (activeMode === 'linear') {
      plotData.push({
        x: linearData!.linear_approximation.x,
        y: linearData!.linear_approximation.y,
        type: 'scatter',
        mode: 'lines',
        line: { color: INDIGO, width: 2, dash: 'dash' },
        showlegend: false,
      })
    } else {
      plotData.push({
        x: tangentData!.tangent_line.x,
        y: tangentData!.tangent_line.y,
        type: 'scatter',
        mode: 'lines',
        line: { color: INDIGO, width: 2 },
        showlegend: false,
      })
    }
    plotData.push({
      x: [x0],
      y: [y0],
      type: 'scatter',
      mode: 'markers',
      marker: { color: INK, size: 8, symbol: 'circle' },
      showlegend: false,
    })
    return plotData
  }

  const hasData = tangentData || secantData || linearData || higherData

  const renderDefinitionBox = () => (
    <div className="derivative-definition-box">
      <div className="derivative-definition-title">导数的定义</div>
      <p>函数 f 在 x₀ 处的导数定义为切线的斜率：</p>
      <div className="derivative-definition-formula">f'(x₀) = lim(h→0) [f(x₀+h) - f(x₀)] / h</div>
      <p className="derivative-definition-hint">
        几何意义：当割线的两个交点无限靠近时，其极限位置就是切线，导数即为切线斜率。
      </p>
    </div>
  )

  const renderStepper = () => (
    <GuessStepper
      steps={STEPS}
      activeStep={activeStep}
      onStepChange={setActiveStep}
      storageKey="mathinsight-guess-derivative"
      className="derivative-stepper"
    />
  )

  // ---------- 实时读数 ----------

  const renderTangentReadout = () => {
    if (!tangentData) return null
    const { point, derivative, analysis, tangent_line, normal_line } = tangentData
    const finite = Number.isFinite(derivative.value)
    const concavity =
      analysis.second_derivative.concavity === 'concave_up'
        ? '凹向上'
        : analysis.second_derivative.concavity === 'concave_down'
          ? '凹向下'
          : '接近线性'
    return (
      <div className="viz-readout cols-3" aria-label="切点处的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">切点处的数据</span>
          <span className="viz-readout-formula">f′(x₀) = lim(h→0) [f(x₀+h) − f(x₀)] / h</span>
        </div>
        <span className="viz-readout-cell">
          f(x₀) = <b>{fmt(point.y, 4)}</b>
        </span>
        <span className={'viz-readout-cell ' + (finite ? 'ok' : 'bad')}>
          f′(x₀) = <b>{finite ? fmt(derivative.value, 4) : '不存在'}</b>
        </span>
        <span className="viz-readout-cell">
          切线 = <b>{finite ? tangent_line.equation : '不存在'}</b>
        </span>
        <span className="viz-readout-cell">
          单调性 = <b>{analysis.monotonicity}</b>
        </span>
        <span className="viz-readout-cell">
          凹凸性 = <b>{concavity}</b>
        </span>
        <span className="viz-readout-cell">
          法线斜率 ={' '}
          <b>{Number.isFinite(normal_line.slope) ? fmt(normal_line.slope, 4) : '不存在'}</b>
        </span>
      </div>
    )
  }

  const renderSecantReadout = () => {
    if (!secantModel || !secantPoint) return null
    const tangentText =
      tangentSlope !== null
        ? fmt(tangentSlope, 4)
        : secantModel.kind === 'vertical'
          ? '∞（竖直）'
          : '不存在'
    const converged =
      rightError !== null &&
      rightError <= Math.max(1e-6, 0.01 * Math.max(1, Math.abs(tangentSlope ?? 1)))

    const renderCell = (
      key: string,
      label: string,
      color: string,
      slope: number | null,
      error: number | null
    ) => {
      if (secantModel.kind === 'corner') {
        return (
          <Fragment key={key}>
            <span className="viz-readout-side" style={{ color }}>
              {label}
            </span>
            <span className="viz-readout-cell">
              h = <b>{fmt(currentH, 5)}</b>
            </span>
            <span className="viz-readout-cell">
              割线斜率 = <b>{slope !== null ? fmt(slope, 4) : '—'}</b>
            </span>
            <span className="viz-readout-cell bad">
              左右差商之差 ={' '}
              <b>
                {secantModel.leftLimit !== null && secantModel.rightLimit !== null
                  ? fmt(Math.abs(secantModel.leftLimit - secantModel.rightLimit), 4)
                  : '—'}
              </b>{' '}
              ✗
            </span>
          </Fragment>
        )
      }
      if (secantModel.kind === 'vertical') {
        return (
          <Fragment key={key}>
            <span className="viz-readout-side" style={{ color }}>
              {label}
            </span>
            <span className="viz-readout-cell">
              h = <b>{fmt(currentH, 5)}</b>
            </span>
            <span className="viz-readout-cell">
              割线斜率 = <b>{slope !== null ? fmt(slope, 4) : '—'}</b>
            </span>
            <span className="viz-readout-cell bad">差商发散（|q| → ∞）✗</span>
          </Fragment>
        )
      }
      return (
        <Fragment key={key}>
          <span className="viz-readout-side" style={{ color }}>
            {label}
          </span>
          <span className="viz-readout-cell">
            h = <b>{fmt(currentH, 5)}</b>
          </span>
          <span className="viz-readout-cell">
            割线斜率 = <b>{slope !== null ? fmt(slope, 4) : '—'}</b>
          </span>
          <span className={'viz-readout-cell ' + (converged ? 'ok' : '')}>
            与切线之差 = <b>{error !== null ? fmt(error, 3) : '—'}</b>
          </span>
        </Fragment>
      )
    }

    return (
      <div className="viz-readout" aria-label="割线逼近的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">割线逼近</span>
          <span className="viz-readout-formula">
            f′(x₀) = lim(h→0) [f(x₀+h) − f(x₀)] / h · 切线斜率 = {tangentText}
          </span>
        </div>
        {renderCell('right', '右侧 h > 0', AZURITE, rightSlope, rightError)}
        {renderCell('left', '左侧 h < 0', PURPLE, leftSlope, leftError)}
      </div>
    )
  }

  const renderLinearReadout = () => {
    if (!linearData) return null
    const { point, linear_approximation, error_estimate } = linearData
    return (
      <div className="viz-readout cols-3" aria-label="局部线性近似的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">以直代曲</span>
          <span className="viz-readout-formula">L(x) = f(x₀) + f′(x₀) (x − x₀)</span>
        </div>
        <span className="viz-readout-cell">
          f(x₀) = <b>{fmt(point.y, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          L(x₀) = <b>{fmt(point.y, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          斜率 f′(x₀) = <b>{fmt(linear_approximation.slope, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          近似式 = <b>{linear_approximation.equation}</b>
        </span>
        <span className="viz-readout-cell">
          最大 |f″| = <b>{fmt(error_estimate.max_second_derivative, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          误差上界 = <b>{error_estimate.error_bound_formula}</b>
        </span>
      </div>
    )
  }

  const renderHigherReadout = () => {
    if (!higherData) return null
    return (
      <div className="viz-readout cols-3" aria-label="各阶导数的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">各阶导数在 x₀ 处的值</span>
          <span className="viz-readout-formula">f⁽ⁿ⁾(x₀)，n = 0, 1, 2, 3</span>
        </div>
        {higherData.curves.map((curve) => (
          <span className="viz-readout-cell" key={curve.order}>
            {curve.name} = <b>{fmt(curve.value_at_x0, 4)}</b>
          </span>
        ))}
      </div>
    )
  }

  const renderReadout = () => {
    switch (activeMode) {
      case 'tangent':
        return renderTangentReadout()
      case 'secant':
        return renderSecantReadout()
      case 'linear':
        return renderLinearReadout()
      case 'higher':
        return renderHigherReadout()
      default:
        return null
    }
  }

  // ---------- 说明栏 ----------

  const renderTangentAnalysis = () => {
    if (!tangentData) return null
    const { analysis, derivative, point, tangent_line, normal_line } = tangentData
    const badgeVariant = analysis.differentiable
      ? analysis.critical_point
        ? 'warning'
        : 'success'
      : 'error'
    const badgeText = analysis.differentiable
      ? analysis.critical_point
        ? '临界点'
        : '可导'
      : '不可导'

    return (
      <>
        <CollapsibleSection
          title="导数分析"
          variant={badgeVariant}
          rightAction={
            <span className={`derivative-status-badge ${badgeVariant}`}>{badgeText}</span>
          }
        >
          <div className="info-grid">
            <div className="info-item">
              <span>函数</span>
              <span>f(x) = {request.function}</span>
            </div>
            <div className="info-item">
              <span>求导点</span>
              <span>x₀ = {point.x}</span>
            </div>
            <div className="info-item">
              <span>f(x₀)</span>
              <span>{fmt(point.y, 4)}</span>
            </div>
            <div className="info-item">
              <span>f′(x₀)</span>
              <span>{Number.isFinite(derivative.value) ? fmt(derivative.value, 4) : '不存在'}</span>
            </div>
            <div className="info-item">
              <span>导函数</span>
              <span>f′(x) = {derivative.expression}</span>
            </div>
            <div className="info-item">
              <span>切线方程</span>
              <span>{Number.isFinite(tangent_line.slope) ? tangent_line.equation : '不存在'}</span>
            </div>
            <div className="info-item">
              <span>法线斜率</span>
              <span>
                {!Number.isFinite(normal_line.slope) ? '不存在' : fmt(normal_line.slope, 4)}
              </span>
            </div>
            <div className="info-item">
              <span>曲率 κ</span>
              <span>{fmt(analysis.curvature, 4)}</span>
            </div>
          </div>
          {!analysis.differentiable && (
            <p className="viz-note">
              在 x₀ 处左右两侧的差商不相等（或者趋于无穷），导数不存在，曲线没有切线。
              切到「割线逼近」模式可以直接看到两侧差商分别是多少。
            </p>
          )}
        </CollapsibleSection>

        <CollapsibleSection title="函数形态">
          <div className="info-grid">
            <div className="info-item">
              <span>单调性</span>
              <span>{analysis.monotonicity}</span>
            </div>
            <div className="info-item">
              <span>凹凸性</span>
              <span>
                {analysis.second_derivative.concavity === 'concave_up'
                  ? '凹向上（f″ > 0）'
                  : analysis.second_derivative.concavity === 'concave_down'
                    ? '凹向下（f″ < 0）'
                    : '接近线性'}
              </span>
            </div>
            <div className="info-item">
              <span>二阶导数</span>
              <span>f″(x) = {analysis.second_derivative.expression}</span>
            </div>
            <div className="info-item">
              <span>f″(x₀)</span>
              <span>
                {analysis.second_derivative.value !== null
                  ? fmt(analysis.second_derivative.value, 4)
                  : '无定义'}
              </span>
            </div>
            <div className="info-item">
              <span>临界点</span>
              <span>{analysis.critical_point ? '是' : '否'}</span>
            </div>
            <div className="info-item">
              <span>局部极值</span>
              <span>
                {analysis.local_extrema === 'local_min'
                  ? '局部极小值'
                  : analysis.local_extrema === 'local_max'
                    ? '局部极大值'
                    : '无'}
              </span>
            </div>
          </div>
        </CollapsibleSection>

        {tangentData.critical_points.length > 0 && (
          <CollapsibleSection title="可视域内临界点">
            <div className="derivative-critical-list">
              {tangentData.critical_points.map((p, idx) => (
                <div key={idx} className={`derivative-critical-item ${p.type}`}>
                  <span className="derivative-critical-type">
                    {p.type === 'local_min'
                      ? '局部极小'
                      : p.type === 'local_max'
                        ? '局部极大'
                        : '驻点'}
                  </span>
                  <span className="derivative-critical-coord">
                    ({fmt(p.x, 3)}, {fmt(p.y, 3)})
                  </span>
                </div>
              ))}
            </div>
          </CollapsibleSection>
        )}
      </>
    )
  }

  const renderSecantAnalysis = () => {
    if (!secantData || !secantModel) return null
    const tangentText =
      tangentSlope !== null
        ? fmt(tangentSlope, 6)
        : secantModel.kind === 'vertical'
          ? '不存在（差商发散，切线竖直）'
          : '不存在（左右差商不等）'
    return (
      <CollapsibleSection
        title="割线逼近过程"
        variant={
          secantModel.kind === 'finite'
            ? 'success'
            : secantModel.kind === 'unknown'
              ? 'warning'
              : 'error'
        }
      >
        <div className="info-grid">
          <div className="info-item">
            <span>当前 h</span>
            <span>{fmt(currentH, 6)}</span>
          </div>
          <div className="info-item">
            <span>右割线斜率</span>
            <span>{rightSlope !== null ? fmt(rightSlope, 6) : '—'}</span>
          </div>
          <div className="info-item">
            <span>左割线斜率</span>
            <span>{leftSlope !== null ? fmt(leftSlope, 6) : '—'}</span>
          </div>
          <div className="info-item">
            <span>切线斜率（极限）</span>
            <span>{tangentText}</span>
          </div>
          <div className="info-item">
            <span>与切线斜率之差</span>
            <span>{rightError !== null ? fmt(rightError, 3) : '—'}</span>
          </div>
          <div className="info-item">
            <span>h 采样</span>
            <span>每侧 {SECANT_SAMPLE_COUNT} 个（等比）</span>
          </div>
        </div>
        <div className="derivative-step-desc" style={{ marginTop: 'var(--space-3)' }}>
          当 h = {fmt(currentH, 5)} 时，右割线经过 (x₀, f(x₀)) 与 (x₀ + h, f(x₀ + h))， 斜率 ={' '}
          {rightSlope !== null ? fmt(rightSlope, 6) : '—'}； 左割线斜率 ={' '}
          {leftSlope !== null ? fmt(leftSlope, 6) : '—'}。
        </div>
        {secantModel.kind === 'corner' && (
          <p className="viz-note">
            左侧差商趋于 {secantModel.leftLimit !== null ? fmt(secantModel.leftLimit, 4) : '—'}，
            右侧差商趋于 {secantModel.rightLimit !== null ? fmt(secantModel.rightLimit, 4) : '—'}，
            两者不相等，所以差商没有极限，x₀ 处不可导，也就没有切线。
          </p>
        )}
        {secantModel.kind === 'vertical' && (
          <p className="viz-note">
            随着 h → 0，两侧差商的绝对值持续增大（右{' '}
            {rightSlope !== null ? fmt(rightSlope, 3) : '—'}，左{' '}
            {leftSlope !== null ? fmt(leftSlope, 3) : '—'}），差商没有有限的极限。
            这时切线是竖直的，导数为无穷大——这也是一种「不可导」。
          </p>
        )}
        {secantModel.kind === 'finite' && rightError !== null && (
          <p className="viz-note">
            左右两侧的差商收敛到同一个数 {fmt(tangentSlope ?? 0, 6)}， 所以 x₀
            处可导，切线的斜率就是它。
          </p>
        )}
      </CollapsibleSection>
    )
  }

  const renderLinearAnalysis = () => {
    if (!linearData) return null
    return (
      <>
        <CollapsibleSection title="局部线性近似">
          <div className="info-grid">
            <div className="info-item">
              <span>函数</span>
              <span>f(x) = {request.function}</span>
            </div>
            <div className="info-item">
              <span>求导点</span>
              <span>x₀ = {linearData.point.x}</span>
            </div>
            <div className="info-item">
              <span>f(x₀)</span>
              <span>{fmt(linearData.point.y, 4)}</span>
            </div>
            <div className="info-item">
              <span>线性近似</span>
              <span>{linearData.linear_approximation.equation}</span>
            </div>
            <div className="info-item">
              <span>误差上界</span>
              <span>{linearData.error_estimate.error_bound_formula}</span>
            </div>
            <div className="info-item">
              <span>最大 |f″(x)|</span>
              <span>{fmt(linearData.error_estimate.max_second_derivative, 4)}</span>
            </div>
          </div>
          <p className="viz-note">
            当 x 越接近 x₀，线性近似的误差以 (x−x₀)² 的速度减小：余项里有因子 f″(ξ)， 而 f″ 在 x₀
            附近有界，所以误差是二阶小量。
          </p>
        </CollapsibleSection>
      </>
    )
  }

  const renderHigherAnalysis = () => {
    if (!higherData) return null
    return (
      <>
        <CollapsibleSection title="各阶导数在 x₀ 处的值">
          <div className="derivative-higher-grid">
            {higherData.curves.map((curve) => (
              <div
                key={curve.order}
                className={`derivative-higher-card ${visibleHigherCurves.has(curve.order) ? 'active' : ''}`}
                onClick={() => toggleHigherCurve(curve.order)}
              >
                <div className="derivative-higher-name">{curve.name}</div>
                <div className="derivative-higher-value">{fmt(curve.value_at_x0, 4)}</div>
                <div className="derivative-higher-sign">{curve.sign_summary}</div>
              </div>
            ))}
          </div>
        </CollapsibleSection>
        <CollapsibleSection title="提示">
          <p>
            点击上方卡片可显示/隐藏对应阶数的曲线。f′ 的零点对应 f 的极值点；f″ 的符号决定 f
            的凹凸性。
          </p>
        </CollapsibleSection>
      </>
    )
  }

  /** 图上是什么：颜色与图元一一对应，图例不再单独占用画面 */
  const renderLegendSection = () => {
    const items: Array<{ mark: string; color: string; text: string }> =
      activeMode === 'secant'
        ? [
            { mark: '—', color: CINNABAR, text: '原函数 f(x)' },
            { mark: '—', color: INDIGO, text: '切线：割线在 h → 0 时的极限位置' },
            { mark: '—', color: AZURITE, text: '右割线（h > 0）' },
            { mark: '—', color: PURPLE, text: '左割线（h < 0）' },
            { mark: '◆', color: AZURITE, text: '右当前点 (x₀+h, f(x₀+h))' },
            { mark: '◆', color: PURPLE, text: '左当前点 (x₀−h, f(x₀−h))' },
            { mark: '●', color: CINNABAR, text: '切点 (x₀, f(x₀))' },
          ]
        : activeMode === 'tangent'
          ? [
              { mark: '—', color: CINNABAR, text: '原函数 f(x)' },
              { mark: '—', color: INDIGO, text: '切线：斜率等于 f′(x₀)' },
              { mark: '—', color: MALACHITE, text: '法线：过切点且与切线垂直' },
              { mark: '▬', color: GAMBOGE, text: '斜率三角形：竖边 ÷ 横边 = 斜率' },
              { mark: '●', color: INDIGO, text: '切点 (x₀, f(x₀))' },
            ]
          : activeMode === 'linear'
            ? [
                { mark: '—', color: CINNABAR, text: '原函数 f(x)' },
                { mark: '- -', color: INDIGO, text: '线性近似 L(x)' },
                { mark: '▉', color: MALACHITE, text: '误差区域 f(x) − L(x)' },
                { mark: '●', color: INDIGO, text: '切点 (x₀, f(x₀))' },
              ]
            : [
                { mark: '—', color: CINNABAR, text: 'f(x)' },
                { mark: '—', color: INDIGO, text: 'f′(x)' },
                { mark: '—', color: MALACHITE, text: 'f″(x)' },
                { mark: '—', color: GAMBOGE, text: 'f‴(x)' },
              ]
    return (
      <CollapsibleSection title="图上是什么" variant="success">
        <p>
          {items.map((item) => (
            <span key={item.text}>
              <span style={{ color: item.color }}>{item.mark}</span> {item.text}
              <br />
            </span>
          ))}
        </p>
      </CollapsibleSection>
    )
  }

  const getMagnifierLayout = () => {
    if (!linearData && !tangentData) return {}
    const data = activeMode === 'linear' ? linearData : tangentData
    if (!data) return {}
    const x0 = data.point.x
    const y0 = data.point.y
    const dx = 0.6 / magnifierZoom
    const dy = 1.2 / magnifierZoom
    return {
      title: { text: `局部放大 ${magnifierZoom.toFixed(1)}x`, font: { size: 12 } },
      xaxis: { range: [x0 - dx, x0 + dx], zeroline: false, showgrid: true },
      yaxis: { range: [y0 - dy, y0 + dy], zeroline: false, showgrid: true },
      margin: { t: 25, r: 10, b: 30, l: 40 },
      width: 200,
      height: 200,
      showlegend: false,
    }
  }

  // 割线模式的状态徽标：文案由数据判定，不写死
  const secantStatus = useMemo(() => {
    if (!secantModel) return { variant: 'warning' as const, text: '尚未取到割线数据' }
    if (secantModel.kind === 'finite' && tangentSlope !== null) {
      return {
        variant: 'success' as const,
        text:
          '切线斜率 f′(x₀) = ' +
          fmt(tangentSlope, 4) +
          ' · 当前误差 ' +
          (rightError !== null ? fmt(rightError, 3) : '—'),
      }
    }
    if (secantModel.kind === 'corner') {
      return {
        variant: 'error' as const,
        text:
          'x₀ 处不可导：左右差商 ' +
          (secantModel.leftLimit !== null ? fmt(secantModel.leftLimit, 3) : '—') +
          ' 与 ' +
          (secantModel.rightLimit !== null ? fmt(secantModel.rightLimit, 3) : '—') +
          ' 不相等',
      }
    }
    if (secantModel.kind === 'vertical') {
      return { variant: 'error' as const, text: 'x₀ 处切线竖直：差商随 h → 0 持续增大' }
    }
    return { variant: 'warning' as const, text: 'x₀ 处的切线状态无法判定' }
  }, [secantModel, tangentSlope, rightError])

  const cardSubtitle =
    activeMode === 'secant'
      ? '拖动进度滑块或播放动画，看割线斜率如何逼近切线斜率'
      : activeMode === 'tangent'
        ? '图上标出了切点、切线斜率与斜率三角形'
        : activeMode === 'linear'
          ? '图上标出了线性近似式与误差区域'
          : '点击下方卡片可显示/隐藏各阶导数曲线'

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '导数与切线' },
        ]}
        title="导数与切线"
      />

      <VisualizationWorkspace
        visualizationTitle={
          activeMode === 'tangent'
            ? '导数与切线可视化'
            : activeMode === 'secant'
              ? '割线逼近切线'
              : activeMode === 'linear'
                ? '局部线性近似'
                : '高阶导数'
        }
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="调整函数、求导点与探索模式"
            footer={
              activeMode === 'secant' ? (
                <div className="derivative-animation-controls">
                  <button
                    className={`btn btn-primary btn-sm ${isSecantPlaying ? 'btn-active' : ''}`}
                    onClick={toggleSecantPlay}
                    disabled={!secantModel}
                  >
                    {isSecantPlaying ? '暂停' : '播放'}
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={resetSecantAnimation}
                    disabled={!secantModel}
                  >
                    重置
                  </button>
                  <div className="derivative-speed-control">
                    <label>速度</label>
                    <input
                      type="range"
                      min="0.5"
                      max="3"
                      step="0.5"
                      value={secantSpeed}
                      onChange={(e) => setSecantSpeed(parseFloat(e.target.value))}
                    />
                  </div>
                  <div
                    className="derivative-speed-control"
                    style={{ flex: '1 1 160px', minWidth: '140px' }}
                  >
                    <label>h 进度</label>
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.005"
                      value={secantProgress}
                      onChange={(e) => seekSecant(parseFloat(e.target.value))}
                      disabled={!secantModel}
                    />
                  </div>
                </div>
              ) : undefined
            }
          >
            <div className="form-section">
              <div className="form-group">
                <label>函数 f(x)</label>
                <input
                  type="text"
                  value={request.function}
                  onChange={(e) => handleInputChange('function', e.target.value)}
                  placeholder="例如: x**2, sin(x), x**3 - 3*x"
                />
              </div>
              <div className="form-group">
                <label>求导点 x₀</label>
                <input
                  type="number"
                  step="0.1"
                  value={request.x0}
                  onChange={(e) => handleInputChange('x0', parseFloat(e.target.value))}
                />
              </div>
              <div className="form-group">
                <label>绘图范围</label>
                <RangeInput
                  value={request.domain_range}
                  onCommit={(range) => handleInputChange('domain_range', range)}
                />
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">预设示例</div>
              <div className="derivative-example-chips">
                {EXAMPLES.map((example) => (
                  <button
                    key={example.name}
                    className={`derivative-example-chip ${request.function === example.function && request.x0 === example.x0 ? 'active' : ''}`}
                    onClick={() => applyExample(example)}
                    title={example.description}
                  >
                    <span className="derivative-example-name">{example.name}</span>
                    <span className="derivative-example-desc">{example.description}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-section">
              <label
                className="form-label"
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 'var(--space-2)',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={magnifierEnabled}
                  onChange={(e) => setMagnifierEnabled(e.target.checked)}
                />
                启用局部放大镜
              </label>
              {magnifierEnabled && (
                <div className="slider-container" style={{ marginTop: 'var(--space-2)' }}>
                  <input
                    type="range"
                    min="2"
                    max="10"
                    step="0.5"
                    value={magnifierZoom}
                    onChange={(e) => setMagnifierZoom(parseFloat(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  <span className="slider-value">{magnifierZoom.toFixed(1)}x</span>
                </div>
              )}
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {error && <ErrorState message={error} />}
            {loading && !hasData && <LoadingState text="正在计算可视化数据..." />}
            {hasData && (
              <>
                <div className="derivative-tabs-wrapper">
                  <TabBar tabs={TABS} active={activeMode} onChange={setActiveMode} />
                </div>

                <VisualizationCard
                  title={
                    activeMode === 'tangent'
                      ? '导数与切线可视化'
                      : activeMode === 'secant'
                        ? '割线逼近切线'
                        : activeMode === 'linear'
                          ? '局部线性近似'
                          : '高阶导数'
                  }
                  subtitle={cardSubtitle}
                  loading={isUpdating}
                  rightAction={
                    activeMode === 'secant' && secantModel ? (
                      <span className={`derivative-status-badge ${secantStatus.variant}`}>
                        {secantStatus.text}
                      </span>
                    ) : undefined
                  }
                >
                  <div className="viz-stage">
                    {renderReadout()}
                    <div className="visualization-plot-wrapper">
                      <Plot
                        ref={plotRef}
                        data={getCurrentPlotData() as unknown as PlotParams['data']}
                        layout={getCurrentLayout() as unknown as PlotParams['layout']}
                        config={{ responsive: true, scrollZoom: true }}
                        onRelayout={(e: PlotRelayoutEvent) => {
                          const next = readViewRange(
                            e as unknown as Record<string, unknown>,
                            viewRange
                          )
                          if (next === 'reset') setViewRange(null)
                          else if (next) setViewRange(next)
                          handleRelayout(e, activeMode)
                        }}
                        style={{ width: '100%', height: '100%' }}
                      />
                    </div>
                  </div>

                  {magnifierEnabled && (
                    <div className="derivative-magnifier">
                      <Plot
                        data={getMagnifierData() as unknown as PlotParams['data']}
                        layout={getMagnifierLayout() as unknown as PlotParams['layout']}
                        config={{ displayModeBar: false }}
                      />
                    </div>
                  )}
                </VisualizationCard>
              </>
            )}
            {!hasData && !loading && (
              <div className="empty-state">
                <div className="empty-state-icon">📐</div>
                <p>输入函数并选择模式，开始探索导数与切线</p>
              </div>
            )}
          </>
        }
        infoPanels={
          hasData ? (
            <>
              {/* 内容分层：先给探索步骤与实时读数，严格定义放到说明栏最后 */}

              <CollapsibleSection title="探索步骤" defaultExpanded={true}>
                {renderStepper()}
              </CollapsibleSection>

              {activeMode === 'tangent' && renderTangentAnalysis()}
              {activeMode === 'secant' && renderSecantAnalysis()}
              {activeMode === 'linear' && renderLinearAnalysis()}
              {activeMode === 'higher' && renderHigherAnalysis()}

              {renderLegendSection()}

              <CollapsibleSection title="导数的定义（严格版）" defaultExpanded={true}>
                {renderDefinitionBox()}
              </CollapsibleSection>
            </>
          ) : null
        }
      />
    </div>
  )
}
