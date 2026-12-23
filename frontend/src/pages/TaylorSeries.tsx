import { useState, useEffect, useCallback, useRef, useMemo } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotlyHTMLElement, PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import { taylorApi, TaylorRequest, TaylorData, TaylorEvaluateData } from '../services/api/taylor'
import { debounce } from '../utils/timing'
import { isValidFunctionExpression } from '../utils/math'
import { extendDomain } from '../utils/plot'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import RangeInput from '../components/RangeInput'
import {
  AZURITE,
  CINNABAR,
  GAMBOGE,
  INK,
  INK_2,
  INK_3,
  INDIGO,
  MALACHITE,
  PAPER_CARD,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'

/** 预设例子的性质：常规 / 反例（收敛区间外发散） / 退化（余项恒为零） */
type PresetKind = '常规' | '反例' | '退化'

interface Preset {
  label: string
  value: string
  x0: number
  domain: [number, number]
  description: string
  maxOrder: number
  kind: PresetKind
  /** 预选的评估点；缺省时按收敛半径自动挑一个 */
  evalAt?: number
}

/** 一条 trace：只写本页真正用到的字段 */
interface Trace {
  x?: number[]
  y?: Array<number | null>
  type?: 'scatter'
  mode?: 'lines' | 'markers' | 'lines+markers'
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

/** 形状：收敛区间边界与奇点标记 */
type Shape = Record<string, unknown>

/** 布局对象 */
type Layout = Record<string, unknown>

const PRESETS: Preset[] = [
  {
    label: 'sin(x)',
    value: 'sin(x)',
    x0: 0,
    domain: [-6, 6],
    description: '奇函数：只有奇数次幂出现项',
    maxOrder: 7,
    kind: '常规',
    evalAt: 1.5,
  },
  {
    label: 'cos(x)',
    value: 'cos(x)',
    x0: 0,
    domain: [-6, 6],
    description: '偶函数：只有偶数次幂出现项',
    maxOrder: 8,
    kind: '常规',
    evalAt: 1.5,
  },
  {
    label: 'eˣ',
    value: 'exp(x)',
    x0: 0,
    domain: [-3, 3],
    description: '所有阶导数在 0 处均为 1',
    maxOrder: 6,
    kind: '常规',
    evalAt: 1.8,
  },
  {
    label: 'x² 在 x=1',
    value: 'x**2',
    x0: 1,
    domain: [-1, 3],
    description: '退化情形：二次多项式，2 阶泰勒展开即精确，余项恒为 0',
    maxOrder: 4,
    kind: '退化',
    evalAt: 2,
  },
  {
    label: 'x³−2x 在 x=1',
    value: 'x**3-2*x',
    x0: 1,
    domain: [-2, 4],
    description: '退化情形：f 本身就是多项式，3 阶以后余项恒为 0',
    maxOrder: 5,
    kind: '退化',
    evalAt: 2.5,
  },
  {
    label: 'ln(1+x) · 区间内',
    value: 'log(1+x)',
    x0: 0,
    domain: [-0.9, 1.8],
    description: '收敛半径 R=1：|x|<1 时级数收敛到 ln(1+x)',
    maxOrder: 6,
    kind: '常规',
    evalAt: 0.5,
  },
  {
    label: 'ln(1+x) · x>1 发散',
    value: 'log(1+x)',
    x0: 0,
    domain: [-0.9, 2.6],
    description: '反例：x=2 超出收敛半径，部分和不再趋于 ln(3)',
    maxOrder: 10,
    kind: '反例',
    evalAt: 2,
  },
  {
    label: '1/(1-x) · 区间内',
    value: '1/(1-x)',
    x0: 0,
    domain: [-1.5, 0.95],
    description: '几何级数：|x|<1 时部分和趋于 1/(1-x)',
    maxOrder: 8,
    kind: '常规',
    evalAt: 0.5,
  },
  {
    label: '1/(1-x) · |x|>1 发散',
    value: '1/(1-x)',
    x0: 0,
    domain: [-1.5, 2.5],
    description: '反例：x=1.4 超出收敛半径，阶数越高偏得越远（x=1 处有极点）',
    maxOrder: 6,
    kind: '反例',
    evalAt: 1.4,
  },
]

const TAYLOR_EXTEND_RATIO = 0.2

/** 每一阶出现的时间（毫秒）：慢 / 中 / 快 */
const ANIMATION_SPEEDS = [
  { label: '慢', value: 800 },
  { label: '中', value: 400 },
  { label: '快', value: 150 },
]

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/**
 * 稳健的取值范围：用分位数把极点附近的巨大值剔掉，
 * 否则 1/(1-x) 这类函数会把 y 轴撑爆。
 */
function robustRange(values: number[], fallback: [number, number]): [number, number] {
  const finite = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b)
  if (finite.length < 4) return fallback
  const pick = (q: number) =>
    finite[clamp(Math.round(q * (finite.length - 1)), 0, finite.length - 1)]
  let lo = pick(0.03)
  let hi = pick(0.97)
  if (hi - lo < 1e-9) {
    lo = finite[0]
    hi = finite[finite.length - 1]
  }
  const pad = Math.max((hi - lo) * 0.12, 0.05)
  return [lo - pad, hi + pad]
}

/** 评估点的默认值：能算出收敛半径时落在半径内，否则取展开点右侧 1.5 */
function defaultEvalPoint(
  x0: number,
  domain: [number, number],
  radius: number | null,
  singularities: Array<{ x: number }>
): number {
  const [dMin, dMax] = domain
  let offset = radius !== null && radius > 0 ? Math.min(0.6 * radius, 1.5) : 1.5
  offset = Math.max(offset, 0.05)
  let x = x0 + offset
  if (x > dMax - 1e-6) {
    x = x0 - offset
    if (x < dMin + 1e-6) x = x0
  }
  x = clamp(x, dMin + 1e-6, dMax - 1e-6)
  // 别把评估点落在奇点上
  for (const s of singularities) {
    if (Math.abs(s.x - x) < 1e-3) {
      x = s.x > x ? s.x - 0.05 : s.x + 0.05
      break
    }
  }
  return clamp(x, dMin + 1e-6, dMax - 1e-6)
}

/** 默认题目：分享链接的默认值与它保持一致 */
const defaultRequest: TaylorRequest = {
  function: 'sin(x)',
  x0: 0,
  max_order: 5,
  domain_range: [-6, 6],
}

/** 分享链接里数值的兜底范围：输入框没有 min/max，坏链接不该把页面带进极端值 */
const SHARED_ABS_LIMIT = 1e4

export default function TaylorSeries() {
  // 分享状态：函数、展开点、阶数与绘图范围编码进 URL，复制链接即可复现这张图。
  // 链接里的值先过一遍本页的校验与控件范围，坏链接回退到默认而不是把页面带进报错态。
  const { initial: shared, publish: publishShare } = useShareState({
    f: defaultRequest.function,
    x0: defaultRequest.x0,
    n: defaultRequest.max_order ?? 5,
    a: defaultRequest.domain_range[0],
    b: defaultRequest.domain_range[1],
  })
  const sharedFunction = isValidFunctionExpression(shared.f) ? shared.f : defaultRequest.function
  const sharedX0 = clamp(shared.x0, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  // 最大阶数的输入框范围是 [0, 10]
  const sharedMaxOrder = Math.round(clamp(shared.n, 0, 10))
  const sharedA = clamp(shared.a, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  const sharedB = clamp(shared.b, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  // 绘图范围必须左小右大，否则回退到默认区间
  const sharedDomain: [number, number] =
    sharedA < sharedB
      ? [sharedA, sharedB]
      : [defaultRequest.domain_range[0], defaultRequest.domain_range[1]]

  const [request, setRequest] = useState<TaylorRequest>({
    function: sharedFunction,
    x0: sharedX0,
    max_order: sharedMaxOrder,
    domain_range: sharedDomain,
  })
  const [taylorData, setTaylorData] = useState<TaylorData | null>(null)
  const [evalData, setEvalData] = useState<TaylorEvaluateData | null>(null)
  const [showRemainder, setShowRemainder] = useState(false)
  const [showTermContributions, setShowTermContributions] = useState(false)
  const [evalPoint, setEvalPoint] = useState<number | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [currentRange, setCurrentRange] = useState<[number, number]>([-6, 6])
  // 用户当前的缩放 / 平移视图：增删阶数、重新取数都保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      f: request.function,
      x0: request.x0,
      n: request.max_order ?? 5,
      a: request.domain_range[0],
      b: request.domain_range[1],
    })
  }, [request, publishShare])

  // 换题目（函数 / 展开点 / 绘图范围）时回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [request.function, request.x0, request.domain_range])

  const [isUpdating, setIsUpdating] = useState(false)

  // 动画：进度 0→1 驱动逐阶构建，可随时拖动滑块停在任意位置
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(0.5)
  const progressRef = useRef(0.5)
  const [stepMs, setStepMs] = useState(400)
  const plotRef = useRef<PlotlyHTMLElement | null>(null)

  const maxOrder = taylorData?.max_order ?? request.max_order ?? 5

  const applyProgress = useCallback((value: number) => {
    const next = clamp(value, 0, 1)
    progressRef.current = next
    setProgress(next)
  }, [])

  const fetchTaylorData = useCallback(
    async (range?: [number, number], isManual = false) => {
      if (!isValidFunctionExpression(request.function)) {
        if (isManual) setError('请输入有效的函数表达式（包含变量 x）')
        setIsUpdating(false)
        return
      }

      setIsUpdating(true)
      setError(null)
      const activeRange = range || request.domain_range
      const extendedRange = extendDomain(
        activeRange as [number, number],
        TAYLOR_EXTEND_RATIO,
        [-10, 10]
      )

      try {
        const response = await taylorApi.taylor({
          ...request,
          domain_range: extendedRange,
        })
        if (response.success) {
          const data: TaylorData = response.data
          setTaylorData(data)
          setCurrentRange(activeRange as [number, number])
          setEvalPoint((prev) => {
            if (prev !== null) {
              return clamp(prev, activeRange[0] + 1e-6, activeRange[1] - 1e-6)
            }
            return defaultEvalPoint(
              data.x0,
              activeRange as [number, number],
              data.convergence.radius_of_convergence,
              data.convergence.singularities
            )
          })
        } else if (isManual) {
          setError(response.error || '函数表达式无效，请检查语法')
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

  const fetchEvalData = useCallback(
    async (x: number) => {
      if (!taylorData || !isValidFunctionExpression(request.function)) return
      try {
        const response = await taylorApi.evaluate({
          function: request.function,
          x0: request.x0,
          x,
          max_order: request.max_order,
        })
        if (response.success) {
          setEvalData(response.data)
        }
      } catch {
        // 单点评估失败不阻塞主流程
      }
    },
    [taylorData, request.function, request.x0, request.max_order]
  )

  useEffect(() => {
    setLoading(true)
    const timer = window.setTimeout(() => {
      fetchTaylorData(undefined, true)
    }, 200)
    return () => window.clearTimeout(timer)
  }, [fetchTaylorData])

  useEffect(() => {
    if (evalPoint !== null) {
      fetchEvalData(evalPoint)
    }
  }, [evalPoint, fetchEvalData])

  const handleRelayoutCore = useCallback(
    (newXRange: [number, number]) => {
      const currentWidth = currentRange[1] - currentRange[0]
      const newWidth = newXRange[1] - newXRange[0]
      const centerDiff = Math.abs(
        (currentRange[0] + currentRange[1]) / 2 - (newXRange[0] + newXRange[1]) / 2
      )

      if (newWidth > currentWidth * 1.2 || centerDiff > currentWidth * 0.3) {
        fetchTaylorData(newXRange)
      }
    },
    [currentRange, fetchTaylorData]
  )

  const handleRelayout = useMemo(
    () =>
      debounce((event: PlotRelayoutEvent) => {
        if (!event['xaxis.range[0]'] || !event['xaxis.range[1]']) return
        const newXRange: [number, number] = [event['xaxis.range[0]'], event['xaxis.range[1]']]
        handleRelayoutCore(newXRange)
      }, 300),
    [handleRelayoutCore]
  )

  const handleInputChange = (field: keyof TaylorRequest, value: string | number | number[]) => {
    setRequest((prev) => ({ ...prev, [field]: value }))
  }

  const handlePresetClick = (preset: Preset) => {
    setRequest({
      function: preset.value,
      x0: preset.x0,
      max_order: preset.maxOrder,
      domain_range: preset.domain,
    })
    setEvalPoint(preset.evalAt ?? null)
    applyProgress(Math.min(3, preset.maxOrder) / (preset.maxOrder + 1))
    setIsPlaying(false)
  }

  // 动画控制：requestAnimationFrame + 进度（0→1），滑块可以停在任意位置
  useEffect(() => {
    if (!isPlaying) return undefined
    let frame = 0
    let last: number | null = null
    const duration = Math.max(400, stepMs * (maxOrder + 1))

    const tick = (now: number) => {
      if (last !== null) {
        const next = Math.min(1, progressRef.current + (now - last) / duration)
        applyProgress(next)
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
  }, [isPlaying, stepMs, maxOrder, applyProgress])

  const togglePlay = () => {
    if (!taylorData) return
    if (!isPlaying && progressRef.current >= 1) {
      applyProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }

  const resetAnimation = () => {
    setIsPlaying(false)
    applyProgress(0)
  }

  const seek = (value: number) => {
    setIsPlaying(false)
    applyProgress(value)
  }

  /** 跳到第 k 阶：进度 k/(maxOrder+1) 处正好是该阶刚画完 */
  const seekToOrder = (order: number) => {
    setIsPlaying(false)
    applyProgress(clamp(order / (maxOrder + 1), 0, 1))
  }

  // 进度 → 阶数：op 为连续建造位置，第 n 阶在 op∈(n−1, n] 之间淡入
  const op = progress * (maxOrder + 1)
  const alphaOf = useCallback((order: number) => clamp(op - order + 1, 0, 1), [op])
  const currentOrder = clamp(Math.floor(op + 1e-9), 0, maxOrder)

  // 单点评估数据是否与当前评估点同步（避免显示上一处的数值）
  const evalFresh = !!evalData && evalPoint !== null && Math.abs(evalData.x - evalPoint) < 1e-9
  const currentApprox = useMemo(() => {
    if (!evalFresh || !evalData) return null
    return evalData.approximations.find((a) => a.order === currentOrder) ?? null
  }, [evalFresh, evalData, currentOrder])
  const prevApprox = useMemo(() => {
    if (!evalFresh || !evalData || currentOrder === 0) return null
    return evalData.approximations.find((a) => a.order === currentOrder - 1) ?? null
  }, [evalFresh, evalData, currentOrder])

  // 收敛半径与评估点的位置关系
  const radius = taylorData?.convergence.radius_of_convergence ?? null
  const evalDistance = evalPoint !== null && taylorData ? Math.abs(evalPoint - taylorData.x0) : null
  const insideRadius = radius !== null && evalDistance !== null ? evalDistance < radius : null

  // 余项随阶数的变化趋势：只看数据，不写死
  const errorNow = currentApprox?.error ?? null
  const errorPrev = prevApprox?.error ?? null
  const errorTrend: 'down' | 'flat' | 'up' | null =
    errorNow !== null && errorPrev !== null
      ? errorNow < errorPrev * (1 - 1e-9)
        ? 'down'
        : errorNow > errorPrev * (1 + 1e-9)
          ? 'up'
          : 'flat'
      : null

  /**
   * 默认视野：只框住展开点与评估点附近，
   * y 轴用原函数的稳健范围，远处爆掉的多项式不会把画面撑平。
   */
  const defaultView = useMemo(() => {
    if (!taylorData) return null
    const [dMin, dMax] = request.domain_range
    const x0 = taylorData.x0
    const evalX = evalPoint ?? x0
    const span = Math.max(dMax - dMin, 1e-6)
    const half = Math.min(span / 2, Math.max(1.2, 0.6 * Math.abs(evalX - x0) + 1.2))
    let xLo = Math.max(dMin, x0 - half)
    let xHi = Math.min(dMax, x0 + half)
    const pad = Math.max(0.12 * (xHi - xLo), 0.15)
    if (evalX < xLo) xLo = Math.max(dMin, evalX - pad)
    if (evalX > xHi) xHi = Math.min(dMax, evalX + pad)
    if (xHi - xLo < 1e-6) {
      xLo = dMin
      xHi = dMax
    }

    const curve = taylorData.original_curve
    const ys: number[] = []
    for (let i = 0; i < curve.x.length; i += 1) {
      const xv = curve.x[i]
      const yv = curve.y[i]
      if (xv < xLo || xv > xHi) continue
      if (yv === null || yv === undefined || !Number.isFinite(yv)) continue
      ys.push(yv)
    }
    let [yLo, yHi] = robustRange(ys, [x0 - 1, x0 + 1])

    // 评估点上的真值与各阶近似值必须留在画面里，余项线段才不会被裁掉。
    // 但发散时高阶多项式会飞到很远，把所有阶都框进来会把整张图压平：
    // 只收「还没飞远」的近似值（与真值相差不超过原函数跨度的 0.6 倍），
    // 其余留在画外——多项式飞出画面本身就是「发散」最直观的证据。
    if (evalFresh && evalData) {
      const fEval = evalData.f_x !== null && Number.isFinite(evalData.f_x) ? evalData.f_x : null
      if (fEval !== null) {
        yLo = Math.min(yLo, fEval)
        yHi = Math.max(yHi, fEval)
      }
      const center = fEval ?? (yLo + yHi) / 2
      const reach = Math.max(0.6 * (yHi - yLo), 0.5)
      evalData.approximations.forEach((a) => {
        if (!Number.isFinite(a.value)) return
        if (Math.abs(a.value - center) > reach) return
        yLo = Math.min(yLo, a.value)
        yHi = Math.max(yHi, a.value)
      })
    }
    const yPad = Math.max(0.12 * (yHi - yLo), 0.08)
    return {
      x: [xLo, xHi] as [number, number],
      y: [yLo - yPad, yHi + yPad] as [number, number],
    }
  }, [taylorData, request.domain_range, evalPoint, evalFresh, evalData])

  // 绘图数据
  const plotData = useMemo<Trace[]>(() => {
    if (!taylorData) return []

    const traces: Trace[] = []

    // 原函数 f(x)
    traces.push({
      x: taylorData.original_curve.x,
      y: taylorData.original_curve.y,
      type: 'scatter',
      mode: 'lines',
      name: 'f(x) 原函数',
      line: { color: CINNABAR, width: 3 },
      hovertemplate: 'f(%{x:.3f}) = %{y:.4f}<extra></extra>',
    })

    // 展开点
    traces.push({
      x: [taylorData.x0],
      y: [taylorData.f_x0],
      type: 'scatter',
      mode: 'markers',
      name: `展开点 x₀ = ${taylorData.x0}`,
      marker: {
        color: CINNABAR,
        size: 12,
        symbol: 'circle',
        line: { color: PAPER_CARD, width: 2 },
      },
      hovertemplate: `x₀ = ${taylorData.x0}<br>f(x₀) = ${taylorData.f_x0}<extra></extra>`,
    })

    // 泰勒多项式：同一色相，阶数越高越不透明，当前阶加粗
    taylorData.taylor_polynomials.forEach((poly) => {
      const alpha = alphaOf(poly.order)
      if (alpha <= 0) return
      const focused = poly.order === currentOrder
      traces.push({
        x: poly.x,
        y: poly.y,
        type: 'scatter',
        mode: 'lines',
        name: poly.name,
        line: { color: INDIGO, width: focused ? 2.6 : 1.7 },
        opacity: alpha,
        hovertemplate: `${poly.name}(%{x:.3f}) = %{y:.4f}<extra></extra>`,
      })
    })

    // 各项贡献
    if (showTermContributions) {
      taylorData.coefficients.forEach((coeff, idx) => {
        if (coeff.coefficient === null || Math.abs(coeff.coefficient) < 1e-12) return
        const coefficient = coeff.coefficient
        const termY = taylorData.original_curve.x.map(
          (x) => coefficient * (x - taylorData.x0) ** idx
        )
        traces.push({
          x: taylorData.original_curve.x,
          y: termY,
          type: 'scatter',
          mode: 'lines',
          name: `项 ${idx}: ${coeff.term_str}`,
          line: { color: INK_3, width: 1, dash: 'dot' },
          opacity: 0.7,
        })
      })
    }

    // 余项：实际值与理论上的界
    if (showRemainder) {
      const bound = taylorData.remainder_bound.find((r) => r.order === currentOrder)
      if (bound) {
        traces.push({
          x: bound.x,
          y: bound.y,
          type: 'scatter',
          mode: 'lines',
          name: `|R${currentOrder}(x)| 上界`,
          line: { color: GAMBOGE, width: 1.6, dash: 'dash' },
          opacity: 0.85,
        })
      }

      const actual = taylorData.actual_remainder.find((r) => r.order === currentOrder)
      if (actual) {
        traces.push({
          x: actual.x,
          y: actual.y.map((y) => (y !== null ? Math.abs(y) : null)),
          type: 'scatter',
          mode: 'lines',
          name: `实际 |R${currentOrder}(x)|`,
          line: { color: MALACHITE, width: 2.2 },
          opacity: 0.9,
        })
      }
    }

    // 评估点：真值、近似值，以及两者之间的余项竖线段
    const fAtEval = evalFresh ? (evalData?.f_x ?? null) : null
    const tAtEval = currentApprox?.value ?? null
    if (evalPoint !== null && fAtEval !== null && tAtEval !== null) {
      traces.push({
        x: [evalPoint, evalPoint],
        y: [tAtEval, fAtEval],
        type: 'scatter',
        mode: 'lines',
        name: `余项 |f(x) − T${currentOrder}(x)|`,
        line: { color: INK, width: 2.4 },
        hoverinfo: 'skip',
      })
      traces.push({
        x: [evalPoint],
        y: [fAtEval],
        type: 'scatter',
        mode: 'markers',
        name: '真值 f(x)',
        marker: {
          color: CINNABAR,
          size: 11,
          symbol: 'diamond',
          line: { color: PAPER_CARD, width: 1.5 },
        },
        hovertemplate: `f(${fmt(evalPoint)}) = ${fmt(fAtEval)}<extra></extra>`,
      })
      traces.push({
        x: [evalPoint],
        y: [tAtEval],
        type: 'scatter',
        mode: 'markers',
        name: `T${currentOrder}(x)`,
        marker: {
          color: INDIGO,
          size: 11,
          symbol: 'square',
          line: { color: PAPER_CARD, width: 1.5 },
        },
        hovertemplate: `T${currentOrder}(${fmt(evalPoint)}) = ${fmt(tAtEval)}<extra></extra>`,
      })
    }

    return traces
  }, [
    taylorData,
    showRemainder,
    showTermContributions,
    evalPoint,
    evalFresh,
    evalData,
    currentApprox,
    currentOrder,
    alphaOf,
  ])

  // 图上标注：把关键量写成具体数值
  const annotations = useMemo<Annotation[]>(() => {
    if (!taylorData) return []
    const items: Annotation[] = []

    // 评估点靠近右边界时，标注改到点的左侧，否则文字会被图框裁掉
    const effX = viewRange?.x ?? defaultView?.x
    const evalNearRight =
      evalPoint !== null &&
      effX !== undefined &&
      effX[1] - effX[0] > 0 &&
      effX[1] - evalPoint < 0.42 * (effX[1] - effX[0])

    items.push({
      ...labelStyle(CINNABAR),
      x: taylorData.x0,
      y: taylorData.f_x0,
      showarrow: true,
      arrowhead: 0,
      arrowwidth: 1,
      arrowcolor: INK_3,
      ax: -26,
      ay: -30,
      xanchor: 'right',
      yanchor: 'bottom',
      text: `展开点 x₀ = ${fmt(taylorData.x0)}`,
    })

    const fAtEval = evalFresh ? (evalData?.f_x ?? null) : null
    const tAtEval = currentApprox?.value ?? null
    if (evalPoint !== null && fAtEval !== null) {
      items.push({
        ...labelStyle(CINNABAR),
        x: evalPoint,
        y: fAtEval,
        xanchor: evalNearRight ? 'right' : 'left',
        yanchor: 'bottom',
        text: `真值 f(${fmt(evalPoint)}) = ${fmt(fAtEval)}`,
      })
    }
    if (evalPoint !== null && tAtEval !== null) {
      items.push({
        ...labelStyle(INDIGO),
        x: evalPoint,
        y: tAtEval,
        xanchor: evalNearRight ? 'right' : 'left',
        yanchor: 'top',
        text: `T${currentOrder}(${fmt(evalPoint)}) = ${fmt(tAtEval)}`,
      })
    }
    if (evalPoint !== null && fAtEval !== null && tAtEval !== null && errorNow !== null) {
      items.push({
        ...labelStyle(INK_2),
        x: evalPoint,
        y: (fAtEval + tAtEval) / 2,
        showarrow: true,
        arrowhead: 0,
        arrowwidth: 1,
        arrowcolor: INK_2,
        ax: evalNearRight ? -54 : 54,
        ay: 0,
        xanchor: evalNearRight ? 'right' : 'left',
        text: `余项 |f(x) − T${currentOrder}(x)| = ${fmt(errorNow, 4)}`,
      })
    }

    // 收敛区间的两条边界：左边界紫色、右边界蓝色
    if (radius !== null) {
      items.push({
        ...labelStyle(PURPLE),
        xref: 'x',
        yref: 'paper',
        x: taylorData.x0 - radius,
        y: 1,
        xanchor: 'center',
        yanchor: 'bottom',
        text: `左边界 x₀ − R = ${fmt(taylorData.x0 - radius)}`,
      })
      items.push({
        ...labelStyle(AZURITE),
        xref: 'x',
        yref: 'paper',
        x: taylorData.x0 + radius,
        y: 1,
        xanchor: 'center',
        yanchor: 'bottom',
        text: `右边界 x₀ + R = ${fmt(taylorData.x0 + radius)}`,
      })
    }

    return items
  }, [
    taylorData,
    evalPoint,
    evalFresh,
    evalData,
    currentApprox,
    currentOrder,
    errorNow,
    radius,
    viewRange,
    defaultView,
  ])

  const layout = useMemo<Layout>(() => {
    if (!taylorData) return {}

    const shapes: Shape[] = []

    // 收敛区间的左右边界
    if (radius !== null) {
      shapes.push({
        type: 'line',
        x0: taylorData.x0 - radius,
        x1: taylorData.x0 - radius,
        y0: 0,
        y1: 1,
        yref: 'paper',
        line: { color: PURPLE, width: 1.6, dash: 'dash' },
      })
      shapes.push({
        type: 'line',
        x0: taylorData.x0 + radius,
        x1: taylorData.x0 + radius,
        y0: 0,
        y1: 1,
        yref: 'paper',
        line: { color: AZURITE, width: 1.6, dash: 'dash' },
      })
    }

    // 奇点标记
    taylorData.convergence.singularities.forEach((s) => {
      if (s.x >= currentRange[0] && s.x <= currentRange[1]) {
        shapes.push({
          type: 'line',
          x0: s.x,
          x1: s.x,
          y0: 0,
          y1: 1,
          yref: 'paper',
          line: { color: INK_3, width: 1, dash: 'dot' },
        })
      }
    })

    return {
      title: {
        text: `泰勒展开: ${request.function} 在 x₀ = ${taylorData.x0}`,
        font: { size: 15 },
      },
      // uirevision + 受控 range：重取数时保留用户的缩放与平移
      uirevision: `taylor-${request.function}-${request.x0}-${request.max_order}`,
      xaxis: axisWithView(
        { title: { text: 'x' }, zeroline: true, showspikes: false },
        viewRange?.x ?? defaultView?.x
      ),
      yaxis: axisWithView(
        { title: { text: 'y' }, zeroline: true, showspikes: false },
        viewRange?.y ?? defaultView?.y
      ),
      // 页面上方已有「图上是什么」色块说明，图内不再放图例
      showlegend: false,
      hovermode: 'closest',
      dragmode: 'pan',
      margin: { t: 58, r: 24, b: 50, l: 60 },
      autosize: true,
      shapes,
      annotations,
    }
  }, [
    taylorData,
    request.function,
    request.x0,
    request.max_order,
    currentRange,
    viewRange,
    defaultView,
    radius,
    annotations,
  ])

  const getCurrentFormula = (): string => {
    if (!taylorData) return ''
    const poly = taylorData.taylor_polynomials.find((p) => p.order === currentOrder)
    return poly?.formula || ''
  }

  const handleEvalPointChange = (value: number) => {
    const [min, max] = currentRange
    const clamped = Math.max(min, Math.min(max, value))
    setEvalPoint(clamped)
  }

  /** 卡片副标题：把当前状态写成具体数值，不写死结论 */
  const buildSubtitle = (): string => {
    if (!taylorData) return ''
    const parts = [`${request.function} 在 x₀ = ${taylorData.x0} 的第 ${currentOrder} 阶泰勒展开`]
    if (evalPoint !== null) parts.push(`评估点 x = ${fmt(evalPoint)}`)
    if (errorNow !== null) {
      parts.push(`余项 |f(x) − T${currentOrder}(x)| = ${fmt(errorNow, 4)}`)
    }
    if (insideRadius === false) {
      parts.push(`已超出收敛半径 R = ${fmt(radius)}`)
    } else if (insideRadius === true) {
      parts.push('评估点在收敛区间内')
    }
    return parts.join(' · ')
  }

  // 实时读数：阶数 n、x、f(x)、T_n(x)、余项
  const renderReadout = () => {
    if (!taylorData) return null
    const fAtEval = evalFresh ? (evalData?.f_x ?? null) : null
    const tAtEval = currentApprox?.value ?? null
    const bound = currentApprox?.remainder_bound ?? null

    let trendCell = <span className="viz-readout-cell">从第 1 阶开始比较</span>
    if (errorTrend === 'down') {
      trendCell = (
        <span className="viz-readout-cell ok">
          余项随阶数变小 ✓（{fmt(errorPrev, 4)} → {fmt(errorNow, 4)}）
        </span>
      )
    } else if (errorTrend === 'up') {
      trendCell = (
        <span className="viz-readout-cell bad">
          余项反而变大 ✗（{fmt(errorPrev, 4)} → {fmt(errorNow, 4)}）
        </span>
      )
    } else if (errorTrend === 'flat') {
      trendCell = <span className="viz-readout-cell">余项基本持平（{fmt(errorNow, 4)}）</span>
    }

    let radiusCell = <span className="viz-readout-cell">未检出奇点</span>
    if (radius !== null && insideRadius === true) {
      radiusCell = (
        <span className="viz-readout-cell ok">
          收敛半径 R = {fmt(radius)}，|x−x₀| = {fmt(evalDistance)} &lt; R ✓
        </span>
      )
    } else if (radius !== null && insideRadius === false) {
      radiusCell = (
        <span className="viz-readout-cell bad">
          收敛半径 R = {fmt(radius)}，|x−x₀| = {fmt(evalDistance)} ≥ R ✗
        </span>
      )
    }

    return (
      <div className="viz-readout" aria-label="泰勒逼近的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前状态</span>
          <span className="viz-readout-formula">
            f(x) = T{currentOrder}(x) + R{currentOrder}(x)
          </span>
        </div>
        <span className="viz-readout-side" style={{ color: INDIGO }}>
          阶数与取值
        </span>
        <span className="viz-readout-cell">
          阶数 n = <b>{currentOrder}</b>
        </span>
        <span className="viz-readout-cell">
          评估点 x = <b>{fmt(evalPoint)}</b>
        </span>
        <span className="viz-readout-cell">
          真值 f(x) = <b>{fmt(fAtEval)}</b>
        </span>
        <span className="viz-readout-side" style={{ color: MALACHITE }}>
          逼近与余项
        </span>
        <span className="viz-readout-cell">
          T{currentOrder}(x) = <b>{fmt(tAtEval)}</b>
        </span>
        <span className="viz-readout-cell">
          余项 |f−T{currentOrder}| = <b>{fmt(errorNow, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          余项上界 = <b>{fmt(bound, 4)}</b>
        </span>
        <span className="viz-readout-side" style={{ color: PURPLE }}>
          收敛性
        </span>
        {radiusCell}
        {trendCell}
        <span className="viz-readout-cell">
          构建进度 = <b>{Math.round(progress * 100)}%</b>
        </span>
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
          { label: '泰勒公式' },
        ]}
        title="泰勒公式可视化"
      />

      <VisualizationWorkspace
        visualizationTitle="泰勒多项式逼近"
        controls={
          <>
            {error && <ErrorState message={error} />}
            <ControlPanel title="参数设置" subtitle="选择函数、展开点与阶数">
              <div className="form-section">
                <label className="form-label">预设函数</label>
                <div className="preset-group">
                  {PRESETS.map((preset) => (
                    <button
                      key={preset.label}
                      className={`preset-chip ${
                        request.function === preset.value && request.x0 === preset.x0
                          ? 'active'
                          : ''
                      }`}
                      onClick={() => handlePresetClick(preset)}
                      title={preset.description}
                      data-tip={`${preset.description}（${preset.kind}）`}
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
                <p className="form-helper" style={{ marginTop: 'var(--space-2)' }}>
                  预设里含反例（收敛区间外发散）与退化情形（余项恒为 0），可对照观察。
                </p>
              </div>

              <div className="form-group">
                <label>函数 f(x)</label>
                <input
                  type="text"
                  value={request.function}
                  onChange={(e) => handleInputChange('function', e.target.value)}
                  placeholder="例如: sin(x), x**2, exp(x)"
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>展开点 x₀</label>
                  <input
                    type="number"
                    step="0.1"
                    value={request.x0}
                    onChange={(e) => handleInputChange('x0', parseFloat(e.target.value))}
                  />
                </div>
                <div className="form-group">
                  <label>最大阶数</label>
                  <input
                    type="number"
                    min="0"
                    max="10"
                    value={request.max_order}
                    onChange={(e) => {
                      const next = parseInt(e.target.value)
                      handleInputChange('max_order', next)
                      applyProgress(Math.min(3, next) / (next + 1))
                    }}
                  />
                </div>
              </div>

              <div className="form-group">
                <label>绘图范围</label>
                <RangeInput
                  value={request.domain_range}
                  onCommit={(range) => handleInputChange('domain_range', range)}
                />
              </div>

              <div className="form-section">
                <label className="form-label">动画演示</label>
                <div className="form-row">
                  <button
                    className="btn btn-primary"
                    onClick={togglePlay}
                    disabled={!taylorData}
                    style={{
                      flex: 1,
                      background: isPlaying ? 'var(--warning)' : undefined,
                    }}
                  >
                    {isPlaying ? '暂停构建多项式' : '构建多项式'}
                  </button>
                  <select
                    value={stepMs}
                    onChange={(e) => setStepMs(parseInt(e.target.value))}
                    aria-label="构建动画速度"
                    data-tip="构建动画的播放速度：决定 T₀, T₁, T₂ … 一阶阶出现的快慢"
                    style={{ flex: 1 }}
                  >
                    {ANIMATION_SPEEDS.map((s) => (
                      <option key={s.value} value={s.value}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="slider-container" style={{ marginTop: 'var(--space-2)' }}>
                  <span>阶数推进</span>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={!taylorData}
                    data-tip="拖动可停在任意一阶：进度 0→1 对应 T₀ 到 T_max 的逐阶构建"
                    style={{ flex: 1 }}
                  />
                  <span className="slider-value">T{currentOrder}</span>
                </div>
                <div className="form-row" style={{ marginTop: 'var(--space-2)' }}>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={resetAnimation}
                    disabled={!taylorData}
                    style={{ flex: 1 }}
                  >
                    回到起点
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={() => seekToOrder(maxOrder)}
                    disabled={!taylorData}
                    style={{ flex: 1 }}
                  >
                    跳到最高阶
                  </button>
                </div>
                <p className="form-helper" style={{ marginTop: 'var(--space-2)' }}>
                  按阶数逐步展示 T₀, T₁, T₂ … 的构建过程；滑块可停在任意位置。
                </p>
              </div>

              <div className="form-section">
                <label className="form-label">单点评估</label>
                <div className="slider-container">
                  <span>x</span>
                  <input
                    type="range"
                    min={currentRange[0]}
                    max={currentRange[1]}
                    step={(currentRange[1] - currentRange[0]) / 200}
                    value={evalPoint ?? request.x0}
                    data-tip="单点评估：选一个 x，看多项式在该点的值与真实函数值差多少（余项有多大）"
                    onChange={(e) => handleEvalPointChange(parseFloat(e.target.value))}
                  />
                  <span className="slider-value">{evalPoint?.toFixed(2) ?? request.x0}</span>
                </div>
                <input
                  type="number"
                  step="0.01"
                  value={evalPoint ?? ''}
                  data-tip="直接输入评估点 x：看多项式在该点的值与真实函数值差多少"
                  onChange={(e) => handleEvalPointChange(parseFloat(e.target.value))}
                  style={{ marginTop: 'var(--space-2)', width: '100%' }}
                />
              </div>
            </ControlPanel>
          </>
        }
        visualization={
          <>
            {loading && !taylorData && <LoadingState text="正在计算泰勒展开..." />}
            {taylorData && (
              <VisualizationCard
                title="泰勒多项式逼近"
                subtitle={buildSubtitle()}
                loading={isUpdating}
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      ref={plotRef}
                      data={plotData as unknown as PlotParams['data']}
                      layout={layout as unknown as PlotParams['layout']}
                      config={{ responsive: true, scrollZoom: true }}
                      onRelayout={(event: PlotRelayoutEvent) => {
                        const next = readViewRange(
                          event as unknown as Record<string, unknown>,
                          viewRange
                        )
                        if (next === 'reset') setViewRange(null)
                        else if (next) setViewRange(next)
                        handleRelayout(event)
                      }}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                </div>
              </VisualizationCard>
            )}
            {!taylorData && !loading && (
              <div className="empty-state">
                <div className="empty-state-icon">📈</div>
                <p>输入函数并调整参数，开始探索泰勒展开</p>
              </div>
            )}
          </>
        }
        infoPanels={
          taylorData ? (
            <>
              <CollapsibleSection title="阶数选择" defaultExpanded={true}>
                <div className="preset-group" style={{ marginBottom: 'var(--space-3)' }}>
                  {taylorData.taylor_polynomials.map((poly) => (
                    <button
                      key={poly.order}
                      className={`preset-chip ${currentOrder === poly.order ? 'active' : ''}`}
                      onClick={() => seekToOrder(poly.order)}
                      title={`跳到第 ${poly.order} 阶：${poly.formula}`}
                    >
                      {poly.name}
                    </button>
                  ))}
                </div>

                <div className="slider-container" style={{ marginBottom: 'var(--space-3)' }}>
                  <span>当前阶数</span>
                  <input
                    type="range"
                    min="0"
                    max={taylorData.max_order}
                    step="1"
                    value={currentOrder}
                    onChange={(e) => seekToOrder(parseInt(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  <span className="slider-value">T{currentOrder}(x)</span>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 'var(--space-3)' }}>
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
                      checked={showRemainder}
                      onChange={(e) => setShowRemainder(e.target.checked)}
                    />
                    显示余项
                  </label>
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
                      checked={showTermContributions}
                      onChange={(e) => setShowTermContributions(e.target.checked)}
                    />
                    显示各项贡献
                  </label>
                </div>
                <p className="viz-note">
                  读数条给出的是第 {currentOrder} 阶在评估点 x = {fmt(evalPoint)} 处的真实数值；
                  余项随阶数是变小、持平还是变大，都由数据判断。
                </p>
              </CollapsibleSection>

              {getCurrentFormula() && (
                <CollapsibleSection title={`T${currentOrder}(x) 多项式`} defaultExpanded={true}>
                  <div className="formula-display">
                    T<sub>{currentOrder}</sub>(x) = {getCurrentFormula()}
                  </div>
                </CollapsibleSection>
              )}

              {evalFresh && evalData && evalData.f_x !== null && (
                <CollapsibleSection
                  title={`单点逼近评估 (x = ${evalData.x.toFixed(3)})`}
                  defaultExpanded={true}
                >
                  <div className="info-grid" style={{ marginBottom: 'var(--space-3)' }}>
                    <div className="info-item">
                      <span>真实值 f(x)</span>
                      <span style={{ fontWeight: 'bold' }}>{evalData.f_x.toFixed(6)}</span>
                    </div>
                    <div className="info-item">
                      <span>最佳逼近阶数</span>
                      <span style={{ fontWeight: 'bold', color: 'var(--success)' }}>
                        T{evalData.best_order}(x)
                      </span>
                    </div>
                    <div className="info-item">
                      <span>当前阶 n</span>
                      <span style={{ fontWeight: 'bold' }}>T{currentOrder}(x)</span>
                    </div>
                    <div className="info-item">
                      <span>当前阶余项</span>
                      <span style={{ fontWeight: 'bold' }}>
                        {errorNow !== null ? errorNow.toExponential(3) : '—'}
                      </span>
                    </div>
                  </div>

                  <div style={{ overflowX: 'auto' }}>
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>阶数</th>
                          <th>Tₙ(x)</th>
                          <th>实际误差</th>
                          <th>余项上界</th>
                        </tr>
                      </thead>
                      <tbody>
                        {evalData.approximations.map((a) => (
                          <tr key={a.order} className={a.order === currentOrder ? 'highlight' : ''}>
                            <td>T{a.order}(x)</td>
                            <td>{a.value.toFixed(6)}</td>
                            <td
                              style={{
                                color:
                                  a.error !== null && a.error < 0.001
                                    ? 'var(--success)'
                                    : 'var(--warning)',
                              }}
                            >
                              {a.error?.toExponential(3) ?? 'N/A'}
                            </td>
                            <td>{a.remainder_bound?.toExponential(3) ?? '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </CollapsibleSection>
              )}

              <CollapsibleSection title="泰勒系数" defaultExpanded={false}>
                <div style={{ overflowX: 'auto' }}>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>阶数 n</th>
                        <th>f⁽ⁿ⁾(x₀)</th>
                        <th>n!</th>
                        <th>系数 f⁽ⁿ⁾(x₀)/n!</th>
                        <th>项</th>
                      </tr>
                    </thead>
                    <tbody>
                      {taylorData.coefficients.map((c) => (
                        <tr key={c.order}>
                          <td>{c.order}</td>
                          <td>
                            {c.derivative_value !== null ? c.derivative_value.toFixed(4) : '—'}
                          </td>
                          <td>{c.factorial}</td>
                          <td style={{ fontWeight: 'bold' }}>
                            {c.coefficient !== null ? c.coefficient.toFixed(6) : '—'}
                          </td>
                          <td style={{ fontFamily: 'monospace', fontSize: '0.85rem' }}>
                            {c.term_str}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="form-helper" style={{ marginTop: 'var(--space-3)' }}>
                  泰勒公式：f(x) = Σₙ₌₀^∞ f⁽ⁿ⁾(x₀)/n! · (x - x₀)ⁿ
                </p>
              </CollapsibleSection>

              <CollapsibleSection title="收敛性分析" defaultExpanded={false}>
                <div className="info-grid">
                  <div className="info-item">
                    <span>收敛半径 R</span>
                    <span style={{ fontWeight: 'bold' }}>
                      {taylorData.convergence.radius_of_convergence !== null
                        ? taylorData.convergence.radius_of_convergence.toFixed(4)
                        : '∞'}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>展开区间</span>
                    <span>
                      {radius !== null
                        ? `(${fmt(taylorData.x0 - radius)}, ${fmt(taylorData.x0 + radius)})`
                        : '整个实轴'}
                    </span>
                  </div>
                  {taylorData.convergence.nearest_singularity && (
                    <div className="info-item">
                      <span>最近奇点</span>
                      <span style={{ color: 'var(--danger)' }}>
                        x = {taylorData.convergence.nearest_singularity.x.toFixed(4)} (
                        {taylorData.convergence.nearest_singularity.type})
                      </span>
                    </div>
                  )}
                </div>
                <div className="insight-box">{taylorData.convergence.summary}</div>
                {insideRadius === false && (
                  <p className="viz-note">
                    评估点 x = {fmt(evalPoint)} 落在收敛半径 R = {fmt(radius)} 之外，
                    泰勒级数在这里不收敛：阶数越高，部分和离 f(x) 越远，而不是越近。
                  </p>
                )}
                {errorTrend === 'up' && (
                  <p className="viz-note">
                    第 {currentOrder} 阶的余项（{fmt(errorNow, 4)}）比第 {currentOrder - 1} 阶 （
                    {fmt(errorPrev, 4)}）更大——这正是收敛区间外的典型表现。
                  </p>
                )}
                <p className="form-helper" style={{ marginTop: 'var(--space-3)' }}>
                  图中紫色虚线是收敛区间左边界 x₀ − R，蓝色虚线是右边界 x₀ + R； 两线之间级数收敛到
                  f(x)，之外则发散。
                </p>
              </CollapsibleSection>

              <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
                <p>
                  <span style={{ color: CINNABAR }}>●</span> 原函数 f(x) 与展开点 x₀
                  <br />
                  <span style={{ color: INDIGO }}>●</span> 泰勒多项式
                  T₀…Tₙ（同色相，阶数越高越不透明，当前阶加粗）
                  <br />
                  <span style={{ color: INK }}>│</span> 评估点处的余项竖线段：|f(x) − Tₙ(x)|
                  <br />
                  <span style={{ color: MALACHITE }}>●</span> 实际余项 |Rₙ(x)| 曲线
                  <br />
                  <span style={{ color: GAMBOGE }}>┄</span> 余项上界（理论上界）
                  <br />
                  <span style={{ color: PURPLE }}>┄</span> 收敛区间左边界 x₀ − R
                  <br />
                  <span style={{ color: AZURITE }}>┄</span> 收敛区间右边界 x₀ + R
                  <br />
                  <span style={{ color: INK_3 }}>┄</span> 奇点位置
                </p>
              </CollapsibleSection>
            </>
          ) : null
        }
      />
    </div>
  )
}
