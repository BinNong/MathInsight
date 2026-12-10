import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotlyHTMLElement, PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import { calculusApi, EpsilonDeltaRequest } from '../services/api'
import { debounce } from '../utils/timing'
import { isValidFunctionExpression } from '../utils/math'
import { extendDomain } from '../utils/plot'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import GuessStepper, { type GuessStep } from '../components/GuessStepper'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import { AZURITE, CINNABAR, GAMBOGE, INK, INK_2, INK_3, MALACHITE, PURPLE } from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'

/**
 * 一条曲线的描述。只写本页真正用到的字段，避免 any。
 */
interface Trace {
  x?: Array<number | null>
  y?: Array<number | null>
  type?: 'scatter'
  mode?: 'lines' | 'markers'
  name?: string
  line?: { color?: string; width?: number; dash?: string; opacity?: number }
  marker?: {
    color?: string
    size?: number
    symbol?: string
    opacity?: number | number[]
    line?: { color?: string; width?: number }
  }
  fill?: 'toself'
  fillcolor?: string
  opacity?: number
  hoverinfo?: string
  showlegend?: boolean
}

/** 图上标注与形状：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>
type Shape = Record<string, unknown>

/** 坐标轴配置：标题、零线、尖刺与视口范围 */
interface AxisSpec {
  title: string
  zeroline: boolean
  showspikes: boolean
  autorange: boolean
  range?: [number, number]
}

/** 本页的图表布局：字段名与 plotly 的 layout 对齐 */
interface PlotLayout {
  uirevision: string
  xaxis: AxisSpec
  yaxis: AxisSpec
  showlegend: boolean
  hovermode: string
  dragmode: string
  editable: boolean
  autosize: boolean
  annotations: Annotation[]
  shapes: Shape[]
  margin: { t: number; r: number; b: number; l: number }
}

interface ApproachPoint {
  x: number
  y: number
  side: string
}

interface EpsilonDeltaData {
  function_curve: { x: number[]; y: (number | null)[] }
  epsilon_band: {
    x: number[]
    upper_y: number[]
    lower_y: number[]
    fill_y: number[]
    y_upper: number
    y_lower: number
  }
  delta_band: {
    x_left: number
    x_right: number
    x_range: number[]
    y_range: number[]
    fill_x: number[]
  }
  limit_point: {
    x0: number
    L: number
    f_x0: number | null
    defined: boolean
  }
  delta_values: {
    delta: number
    epsilon: number
    f_left: number | null
    f_right: number | null
  }
  verification: {
    valid: boolean
    samples: number
    satisfied: number
    max_deviation: number
    violations: Array<{ x: number; y: number; deviation: number }>
  }
  side_limits: {
    left: number | null
    right: number | null
    two_sided: number | null
    exists: boolean
  }
  approach_points: ApproachPoint[]
  domain_range: number[]
  definition_state: {
    x0: number
    L: number
    epsilon: number
    delta: number
    x0_defined: boolean
  }
}

interface LimitExample {
  name: string
  function: string
  x0: number
  L: number
  description: string
  /** 绘图范围，缺省为 x₀ ± 2 */
  range?: [number, number]
}

const EXAMPLES: LimitExample[] = [
  {
    name: 'x² → 4',
    function: 'x**2',
    x0: 2,
    L: 4,
    description: '连续函数：极限值就等于函数值',
  },
  {
    name: 'sin(x)/x → 1',
    function: 'sin(x)/x',
    x0: 0,
    L: 1,
    description: '可去间断点：x₀ 处无定义，极限照样存在',
  },
  {
    name: '(x²−4)/(x−2) → 4',
    function: '(x**2-4)/(x-2)',
    x0: 2,
    L: 4,
    description: '0/0 型：约分之后极限存在',
  },
  {
    name: 'x·sin(1/x) → 0',
    function: 'x*sin(1/x)',
    x0: 0,
    L: 0,
    description: '震荡但振幅被 x 压住，极限存在',
  },
  {
    name: 'sin(1/x) 极限不存在',
    function: 'sin(1/x)',
    x0: 0,
    L: 0,
    description: '无限震荡：δ 再小，曲线也会摆到 ±1',
  },
  {
    name: '(1−cos x)/x² → ½',
    function: '(1-cos(x))/x**2',
    x0: 0,
    L: 0.5,
    description: '0/0 型：两个重要极限之一',
  },
  {
    name: '√x → 1',
    function: 'sqrt(x)',
    x0: 1,
    L: 1,
    description: '定义域受限：x < 0 时函数无定义',
    range: [-1, 3],
  },
  {
    name: '|x|/x 跳跃',
    function: 'abs(x)/x',
    x0: 0,
    L: 0,
    description: '左极限 −1、右极限 +1，极限不存在',
  },
  {
    name: '1/x 极限不存在',
    function: '1/x',
    x0: 0,
    L: 0,
    description: '左右两侧一正一负，δ 永远找不到',
  },
]

const defaultRequest: EpsilonDeltaRequest = {
  function: 'x**2',
  x0: 2,
  L: 4,
  epsilon: 0.5,
  domain_range: [-1, 5],
}

/** 分享链接里数值的兜底范围：输入框没有 min/max，坏链接不该把页面带进极端值 */
const SHARED_ABS_LIMIT = 1e4

/** 把链接里的数值钳制到 [min, max] */
function clampShared(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 趋近动画一轮的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 7000

const STEPS: GuessStep[] = [
  {
    title: '极限表达式',
    description: 'lim(x→x₀) f(x) = L 表示：当 x 无限接近 x₀ 时，f(x) 无限接近 L。',
    prompt: '在你看来，"无限接近"和"等于"有什么不同？',
  },
  {
    title: '设定误差 ε',
    description: 'ε 是我们允许的 f(x) 与 L 之间的误差范围。在图上表现为 L 上下方的水平带。',
    prompt: '如果要把误差限制在 0.1 以内，你觉得图上应该出现什么样的区域？',
  },
  {
    title: '找到 δ',
    description:
      '系统自动寻找一个 δ，使得只要 x 落在 x₀ 两侧宽为 2δ 的区间内，f(x) 就落在 ε 带内。两条带子交出的方框是「目标框」。',
    prompt: 'ε 变小时，x 的允许范围 δ 应该变大还是变小？',
  },
  {
    title: '动画验证',
    description:
      '播放动画，观察 x 从两侧趋近 x₀ 时，对应的 f(x) 是否始终落在 ε 带内。图上方读数条会实时给出两个距离。',
    prompt: '猜一猜：x 从左侧和右侧接近时，f(x) 会不会以同样方式进入 ε 带？',
  },
]

/**
 * 从 plotly 的 relayout 事件里取一个数值字段。
 *
 * 事件的类型只声明了坐标轴字段，ε / δ 带的边界（shapes）要按 key 另取，
 * 这里统一转成 number，取不到就返回 undefined。
 */
function relayoutNumber(event: PlotRelayoutEvent, key: string): number | undefined {
  const value = (event as unknown as Record<string, unknown>)[key]
  return value === undefined ? undefined : (value as number)
}

/** 卡片副标题：把当前极限写成一句话；极限不存在时不写等号 */
function limitSentence(func: string, x0: number, L: number, exists: boolean): string {
  return (
    'lim(x→' +
    fmt(x0, 4) +
    ') ' +
    func +
    (exists ? ' = ' + fmt(L, 4) : ' 不存在') +
    ' · 拖动黄色 ε 带改变误差范围（δ 自动重算），拖动绿色 δ 带自己试探 δ 是否可行'
  )
}

export default function EpsilonDeltaLimit() {
  // 分享状态：函数、极限点、极限值、ε 与绘图范围编码进 URL，复制链接即可复现这张图。
  // 链接里的值先过一遍本页的校验与控件范围，坏链接回退到默认而不是把页面带进报错态。
  const { initial: shared, publish: publishShare } = useShareState({
    f: defaultRequest.function,
    x0: defaultRequest.x0,
    L: defaultRequest.L,
    eps: defaultRequest.epsilon,
    a: defaultRequest.domain_range[0],
    b: defaultRequest.domain_range[1],
  })
  const sharedFunction = isValidFunctionExpression(shared.f) ? shared.f : defaultRequest.function
  const sharedX0 = clampShared(shared.x0, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  const sharedL = clampShared(shared.L, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  // ε 的滑块范围是 [0.05, 2]，链接里的值要落在同一区间
  const sharedEpsilon = clampShared(shared.eps, 0.05, 2)
  const sharedA = clampShared(shared.a, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  const sharedB = clampShared(shared.b, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  // 绘图范围必须左小右大，否则回退到默认区间
  const sharedDomain: [number, number] =
    sharedA < sharedB
      ? [sharedA, sharedB]
      : [defaultRequest.domain_range[0], defaultRequest.domain_range[1]]

  const [request, setRequest] = useState<EpsilonDeltaRequest>({
    function: sharedFunction,
    x0: sharedX0,
    L: sharedL,
    epsilon: sharedEpsilon,
    domain_range: sharedDomain,
  })
  const [data, setData] = useState<EpsilonDeltaData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [currentRange, setCurrentRange] = useState<[number, number]>([-1, 5])
  const plotRef = useRef<PlotlyHTMLElement | null>(null)
  const [isUpdating, setIsUpdating] = useState(false)
  const [isComputingLimit, setIsComputingLimit] = useState(false)
  const isManualLRef = useRef(false)

  // 教学交互状态
  const [activeStep, setActiveStep] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [animationSpeed, setAnimationSpeed] = useState(1)
  const progressRef = useRef(0)

  // L3 直接操作：学生手动拖选的 δ（null 表示用系统计算值）
  const [manualDelta, setManualDelta] = useState<number | null>(null)
  const [deltaCheck, setDeltaCheck] = useState<{
    valid: boolean
    samples: number
    satisfied: number
    max_deviation: number
    violations: Array<{ x: number; y: number; deviation: number }>
  } | null>(null)
  const [deltaChecking, setDeltaChecking] = useState(false)
  // 用户当前的缩放 / 平移视图：重渲染与重新取数都保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      f: request.function,
      x0: request.x0,
      L: request.L,
      eps: request.epsilon,
      a: request.domain_range[0],
      b: request.domain_range[1],
    })
  }, [request, publishShare])

  // 换题目（函数 / 极限点 / 极限值 / 绘图范围）时回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [request.function, request.x0, request.L, request.domain_range[0], request.domain_range[1]])

  const fetchData = useCallback(
    async (range?: [number, number], isManual = false) => {
      if (!isValidFunctionExpression(request.function)) {
        if (isManual) {
          setError('请输入有效的函数表达式（包含变量 x）')
        }
        setIsUpdating(false)
        return
      }

      setIsUpdating(true)
      setError(null)
      const activeRange = range || request.domain_range
      const extendedRange = extendDomain(activeRange as [number, number])
      try {
        const response = await calculusApi.epsilonDelta({
          ...request,
          domain_range: extendedRange,
        })
        if (response.success) {
          setData(response.data)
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

  const autoComputeLimit = useCallback(
    debounce(async () => {
      if (!isValidFunctionExpression(request.function)) return
      if (isManualLRef.current) return

      setIsComputingLimit(true)
      try {
        const response = await calculusApi.computeLimit(request.function, request.x0)
        if (response.success) {
          setRequest((prev) => ({ ...prev, L: response.data.L }))
        }
      } catch (err) {
        // 计算失败时忽略，不显示错误
      } finally {
        setIsComputingLimit(false)
      }
    }, 500),
    [request.function, request.x0]
  )

  useEffect(() => {
    setLoading(true)
    autoComputeLimit()
  }, [])

  useEffect(() => {
    autoComputeLimit()
  }, [request.function, request.x0])

  useEffect(() => {
    setLoading(true)
    fetchData(undefined, true)
  }, [request.function, request.x0, request.L, request.epsilon])

  // 趋近动画：按时间推进进度，两侧同时向 x₀ 靠近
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

  // 数据更新时回到起点
  useEffect(() => {
    progressRef.current = 0
    setProgress(0)
    setIsPlaying(false)
  }, [data])

  const handleRelayoutCore = useCallback(
    (newXRange: [number, number]) => {
      const currentWidth = currentRange[1] - currentRange[0]
      const newWidth = newXRange[1] - newXRange[0]
      const centerDiff = Math.abs(
        (currentRange[0] + currentRange[1]) / 2 - (newXRange[0] + newXRange[1]) / 2
      )

      if (newWidth > currentWidth * 1.2 || centerDiff > currentWidth * 0.3) {
        fetchData(newXRange)
      }
    },
    [currentRange, fetchData]
  )

  // 验证学生手动拖选的 δ
  const verifyManualDelta = useCallback(
    async (delta: number) => {
      if (!data || delta <= 0) return
      setDeltaChecking(true)
      try {
        const response = await calculusApi.verifyDelta({
          function: request.function,
          x0: request.x0,
          L: request.L,
          epsilon: request.epsilon,
          domain_range: request.domain_range,
          delta,
        })
        if (response.success) setDeltaCheck(response.data)
      } catch {
        setDeltaCheck(null)
      } finally {
        setDeltaChecking(false)
      }
    },
    [data, request]
  )

  // 重置为系统计算的 δ
  const resetDelta = () => {
    setManualDelta(null)
    setDeltaCheck(null)
  }

  const handleRelayout = useCallback(
    debounce((event: PlotRelayoutEvent) => {
      // 图元拖拽：ε 带上/下边界（shape 0）与 δ 带左/右边界（shape 1）
      const epsY0 = relayoutNumber(event, 'shapes[0].y0')
      const epsY1 = relayoutNumber(event, 'shapes[0].y1')
      if (epsY0 !== undefined || epsY1 !== undefined) {
        // 取偏离 L 较远的一侧作为新 ε，保持 ε 带关于 L 对称
        const y0 = epsY0 ?? (data ? data.epsilon_band.y_lower : request.L - request.epsilon)
        const y1 = epsY1 ?? (data ? data.epsilon_band.y_upper : request.L + request.epsilon)
        const newEpsilon = Math.max(0.001, Math.abs(y0 - request.L), Math.abs(y1 - request.L))
        if (Math.abs(newEpsilon - request.epsilon) > 1e-4) {
          setManualDelta(null)
          setDeltaCheck(null)
          setRequest((prev) => ({ ...prev, epsilon: Number(newEpsilon.toFixed(4)) }))
        }
        return
      }

      const dX0 = relayoutNumber(event, 'shapes[1].x0')
      const dX1 = relayoutNumber(event, 'shapes[1].x1')
      if (dX0 !== undefined || dX1 !== undefined) {
        const xLeft = dX0 ?? (data ? data.delta_band.x_left : request.x0 - 0.5)
        const xRight = dX1 ?? (data ? data.delta_band.x_right : request.x0 + 0.5)
        const delta = Math.max(0.001, Math.abs(xLeft - request.x0), Math.abs(xRight - request.x0))
        if (Math.abs(delta - (manualDelta ?? data?.delta_values.delta ?? 0)) > 1e-4) {
          setManualDelta(Number(delta.toFixed(4)))
          verifyManualDelta(delta)
        }
        return
      }

      if (!event['xaxis.range[0]'] || !event['xaxis.range[1]']) return
      const newXRange: [number, number] = [event['xaxis.range[0]'], event['xaxis.range[1]']]
      handleRelayoutCore(newXRange)
    }, 200),
    [handleRelayoutCore, data, request, manualDelta, verifyManualDelta]
  )

  const handleInputChange = (field: keyof EpsilonDeltaRequest, value: string | number) => {
    if (field === 'L') {
      isManualLRef.current = true
    }
    // 手改函数或极限点后，极限值重新交给系统计算
    if (field === 'function' || field === 'x0') {
      isManualLRef.current = false
    }
    setRequest((prev) => ({ ...prev, [field]: value }))
  }

  const resetToAutoCompute = () => {
    isManualLRef.current = false
    autoComputeLimit()
  }

  const applyExample = (example: LimitExample) => {
    isManualLRef.current = true
    setRequest((prev) => ({
      ...prev,
      function: example.function,
      x0: example.x0,
      L: example.L,
      domain_range: example.range ?? [example.x0 - 2, example.x0 + 2],
    }))
  }

  const togglePlay = () => {
    if (!data || data.approach_points.length === 0) return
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

  // 趋近点按侧拆分，两侧同时推进：左、右各有一个点在走
  const leftPoints = useMemo(
    () => (data ? data.approach_points.filter((p) => p.side === 'left') : []),
    [data]
  )
  const rightPoints = useMemo(
    () => (data ? data.approach_points.filter((p) => p.side === 'right') : []),
    [data]
  )

  const indexFor = (points: ApproachPoint[]) =>
    points.length === 0 ? -1 : Math.round(progress * (points.length - 1))

  const leftIndex = indexFor(leftPoints)
  const rightIndex = indexFor(rightPoints)
  const leftCurrent = leftIndex >= 0 ? leftPoints[leftIndex] : null
  const rightCurrent = rightIndex >= 0 ? rightPoints[rightIndex] : null
  const leftTrail = leftIndex >= 0 ? leftPoints.slice(0, leftIndex + 1) : []
  const rightTrail = rightIndex >= 0 ? rightPoints.slice(0, rightIndex + 1) : []

  // 图上实际生效的 δ 与 ε：手动拖选优先
  const activeDelta = manualDelta ?? data?.delta_values.delta ?? 0
  const activeEpsilon = request.epsilon
  const deltaLeft = request.x0 - activeDelta
  const deltaRight = request.x0 + activeDelta
  const manualDeltaValid = manualDelta === null ? null : (deltaCheck?.valid ?? null)

  // 分割函数曲线：δ 区间内加粗，区间外淡化
  const functionCurveSegments = useMemo(() => {
    if (!data) return null
    const inBandX: number[] = []
    const inBandY: number[] = []
    const outBandX: number[] = []
    const outBandY: number[] = []
    data.function_curve.x.forEach((xv, i) => {
      const yv = data.function_curve.y[i]
      if (yv === null || yv === undefined) return
      if (xv >= deltaLeft && xv <= deltaRight) {
        inBandX.push(xv)
        inBandY.push(yv)
        outBandX.push(NaN)
        outBandY.push(NaN)
      } else {
        outBandX.push(xv)
        outBandY.push(yv)
        inBandX.push(NaN)
        inBandY.push(NaN)
      }
    })
    return { inBand: { x: inBandX, y: inBandY }, outBand: { x: outBandX, y: outBandY } }
  }, [data, deltaLeft, deltaRight])

  // 默认视野：只看 x₀ 与 L 附近，否则整条曲线会把 ε 带压成一条线。
  // 视野按「题目」定，不随 ε 连续缩放——ε 调小时带子要肉眼可见地变窄。
  const defaultView = useMemo(() => {
    if (!data) return null
    const [dMin, dMax] = data.domain_range
    const x0 = data.limit_point.x0
    const L = data.limit_point.L
    const roomX = Math.max(Math.min(x0 - dMin, dMax - x0), 1e-6)
    const xHalf = Math.min(Math.max(3 * data.delta_values.delta, 1), roomX)
    const yHalf = Math.max(2.2 * request.epsilon, 1.5)
    return {
      x: [x0 - xHalf, x0 + xHalf] as [number, number],
      y: [L - yHalf, L + yHalf] as [number, number],
    }
  }, [data, request.epsilon])

  // 左右极限不等时，在 x₀ 两侧各画一条短横线标出各自的极限。
  // 长度按默认视野取，保证标记与标注都落在画面内。
  const sideLimitMarks = useMemo(() => {
    if (!data || !defaultView) return []
    const { left, right } = data.side_limits
    if (left === null || right === null || Math.abs(left - right) < 1e-6) return []
    const x0 = data.limit_point.x0
    const span = (defaultView.x[1] - defaultView.x[0]) * 0.22
    return [
      {
        key: 'left',
        label: '左极限 ' + fmt(left),
        color: PURPLE,
        x0: x0 - span,
        x1: x0,
        labelX: x0 - span / 2,
        y: left,
      },
      {
        key: 'right',
        label: '右极限 ' + fmt(right),
        color: AZURITE,
        x0: x0,
        x1: x0 + span,
        labelX: x0 + span / 2,
        y: right,
      },
    ]
  }, [data, defaultView])

  const yUpper = data?.epsilon_band.y_upper ?? request.L + request.epsilon
  const yLower = data?.epsilon_band.y_lower ?? request.L - request.epsilon
  const limitL = data?.limit_point.L ?? request.L

  const trailOpacity = (trail: ApproachPoint[]) =>
    trail.map((_, i) => 0.18 + 0.62 * (i / Math.max(1, trail.length - 1)))

  const plotData: Trace[] = data
    ? [
        // 目标框：δ 带与 ε 带的交集，曲线必须待在里面
        {
          x: [deltaLeft, deltaRight, deltaRight, deltaLeft, deltaLeft],
          y: [yLower, yLower, yUpper, yUpper, yLower],
          type: 'scatter',
          mode: 'lines',
          fill: 'toself',
          fillcolor: 'rgba(28, 26, 23, 0.05)',
          line: { color: INK_3, width: 1.5, dash: 'dot' },
          name: '目标框',
          hoverinfo: 'skip',
          showlegend: false,
        },
        // δ 区间外函数曲线（淡化）
        {
          x: functionCurveSegments?.outBand.x,
          y: functionCurveSegments?.outBand.y,
          type: 'scatter',
          mode: 'lines',
          name: 'f(x)',
          line: { color: CINNABAR, width: 2, opacity: 0.55 },
          hoverinfo: 'name+x+y',
          showlegend: false,
        },
        // δ 区间内函数曲线（加粗）
        {
          x: functionCurveSegments?.inBand.x,
          y: functionCurveSegments?.inBand.y,
          type: 'scatter',
          mode: 'lines',
          name: 'δ 区间内的 f(x)',
          line: { color: CINNABAR, width: 3.5 },
          hoverinfo: 'name+x+y',
          showlegend: false,
        },
        // ε 带上限
        {
          x: data.epsilon_band.x,
          y: data.epsilon_band.upper_y,
          type: 'scatter',
          mode: 'lines',
          name: 'L + ε',
          line: { color: GAMBOGE, width: 2, dash: 'dash' },
          hoverinfo: 'y',
          showlegend: false,
        },
        // ε 带下限
        {
          x: data.epsilon_band.x,
          y: data.epsilon_band.lower_y,
          type: 'scatter',
          mode: 'lines',
          name: 'L − ε',
          line: { color: GAMBOGE, width: 2, dash: 'dash' },
          hoverinfo: 'y',
          showlegend: false,
        },
        // 左右极限标记
        ...sideLimitMarks.map((mark): Trace => ({
          x: [mark.x0, mark.x1],
          y: [mark.y, mark.y],
          type: 'scatter',
          mode: 'lines',
          name: mark.label,
          line: { color: mark.color, width: 2, dash: 'dash' },
          hoverinfo: 'name+y',
          showlegend: false,
        })),
        // 趋近轨迹：左侧
        {
          x: leftTrail.map((p) => p.x),
          y: leftTrail.map((p) => p.y),
          type: 'scatter',
          mode: 'markers',
          name: '左侧趋近轨迹',
          marker: { color: PURPLE, size: 5, opacity: trailOpacity(leftTrail) },
          hoverinfo: 'x+y',
          showlegend: false,
        },
        // 趋近轨迹：右侧
        {
          x: rightTrail.map((p) => p.x),
          y: rightTrail.map((p) => p.y),
          type: 'scatter',
          mode: 'markers',
          name: '右侧趋近轨迹',
          marker: { color: AZURITE, size: 5, opacity: trailOpacity(rightTrail) },
          hoverinfo: 'x+y',
          showlegend: false,
        },
        // 当前点 → (x, L) → (x₀, L)：两段直角边分别是 |f(x)−L| 与 |x−x₀|
        ...[
          { point: leftCurrent, color: PURPLE },
          { point: rightCurrent, color: AZURITE },
        ]
          .filter((item) => item.point !== null)
          .map((item): Trace => ({
            x: [item.point!.x, item.point!.x, data.limit_point.x0],
            y: [item.point!.y, limitL, limitL],
            type: 'scatter',
            mode: 'lines',
            name: '到极限点的两条直角边',
            line: { color: item.color, width: 1.5, dash: 'dot' },
            hoverinfo: 'skip',
            showlegend: false,
          })),
        // 当前趋近点：左侧
        ...(leftCurrent
          ? ([
              {
                x: [leftCurrent.x],
                y: [leftCurrent.y],
                type: 'scatter',
                mode: 'markers',
                name: '左侧当前点',
                marker: {
                  color: PURPLE,
                  size: 13,
                  symbol: 'circle',
                  line: { color: '#ffffff', width: 2 },
                },
                hoverinfo: 'name+x+y',
                showlegend: false,
              },
            ] satisfies Trace[])
          : []),
        // 当前趋近点：右侧
        ...(rightCurrent
          ? ([
              {
                x: [rightCurrent.x],
                y: [rightCurrent.y],
                type: 'scatter',
                mode: 'markers',
                name: '右侧当前点',
                marker: {
                  color: AZURITE,
                  size: 13,
                  symbol: 'circle',
                  line: { color: '#ffffff', width: 2 },
                },
                hoverinfo: 'name+x+y',
                showlegend: false,
              },
            ] satisfies Trace[])
          : []),
        // 极限点
        {
          x: [data.limit_point.x0],
          y: [data.limit_point.defined ? data.limit_point.f_x0 : data.limit_point.L],
          type: 'scatter',
          mode: 'markers',
          name: data.limit_point.defined ? '极限点 (x₀, f(x₀))' : '极限点 (x₀ 无定义)',
          marker: {
            color: data.limit_point.defined ? CINNABAR : '#fbfaf5',
            size: 14,
            symbol: 'circle',
            line: data.limit_point.defined
              ? { color: '#ffffff', width: 2 }
              : { color: CINNABAR, width: 2.5 },
          },
          hoverinfo: 'name+x+y',
          showlegend: false,
        },
        // 手动 δ 的反例点（学生选的 δ 不满足 ε 时标出）
        ...(manualDelta && deltaCheck && deltaCheck.violations.length > 0
          ? ([
              {
                x: deltaCheck.violations.map((v) => v.x),
                y: deltaCheck.violations.map((v) => v.y),
                type: 'scatter',
                mode: 'markers',
                name: '反例点（跑出 ε 带）',
                marker: {
                  color: INK,
                  size: 12,
                  symbol: 'x',
                  line: { color: '#ffffff', width: 1 },
                },
                showlegend: false,
                hoverinfo: 'name+x+y',
              },
            ] satisfies Trace[])
          : []),
      ]
    : []

  const annotations: Annotation[] = data
    ? [
        {
          ...labelStyle(GAMBOGE),
          xref: 'paper',
          x: 0.995,
          y: yUpper,
          xanchor: 'right',
          yanchor: 'bottom',
          text: 'L + ε = ' + fmt(yUpper),
        },
        {
          ...labelStyle(GAMBOGE),
          xref: 'paper',
          x: 0.995,
          y: yLower,
          xanchor: 'right',
          yanchor: 'top',
          text: 'L − ε = ' + fmt(yLower),
        },
        {
          ...labelStyle(MALACHITE),
          xref: 'x',
          yref: 'paper',
          x: deltaLeft,
          y: 0.01,
          xanchor: 'right',
          yanchor: 'bottom',
          text: 'x₀ − δ = ' + fmt(deltaLeft),
        },
        {
          ...labelStyle(MALACHITE),
          xref: 'x',
          yref: 'paper',
          x: deltaRight,
          y: 0.01,
          xanchor: 'left',
          yanchor: 'bottom',
          text: 'x₀ + δ = ' + fmt(deltaRight),
        },
        {
          ...labelStyle(INK_2),
          x: data.limit_point.x0,
          y: limitL,
          showarrow: true,
          arrowhead: 0,
          arrowwidth: 1,
          arrowcolor: INK_3,
          ax: -24,
          ay: -30,
          xanchor: 'right',
          yanchor: 'bottom',
          text: !data.side_limits.exists
            ? 'x₀ 处极限不存在'
            : data.limit_point.defined
              ? '极限点 (' + fmt(data.limit_point.x0) + ', ' + fmt(limitL) + ')'
              : 'x₀ 处无定义，极限仍是 ' + fmt(limitL),
        },
        ...sideLimitMarks.map((mark) => ({
          ...labelStyle(mark.color),
          x: mark.labelX,
          y: mark.y,
          xanchor: 'center',
          yanchor: 'bottom',
          text: mark.label,
        })),
      ]
    : []

  const layout: Partial<PlotLayout> = data
    ? {
        // uirevision：拖动 ε / δ 带或重新取数时保留用户的缩放与平移，
        // 换函数 / 极限点 / 极限值时才重新自动定标
        uirevision: 'limit-' + request.function + '-' + request.x0 + '-' + request.L,
        xaxis: axisWithView(
          { title: 'x', zeroline: true, showspikes: false },
          viewRange?.x ?? defaultView?.x
        ),
        yaxis: axisWithView(
          { title: 'f(x)', zeroline: true, showspikes: false },
          viewRange?.y ?? defaultView?.y
        ),
        showlegend: false,
        hovermode: 'closest',
        dragmode: 'pan',
        editable: true,
        autosize: true,
        annotations,
        shapes: [
          // ε 带填充（可上下拖动边界）
          {
            type: 'rect',
            xref: 'paper',
            yref: 'y',
            x0: 0,
            y0: yLower,
            x1: 1,
            y1: yUpper,
            fillcolor: 'rgba(176, 125, 31, 0.10)',
            line: { color: 'rgba(176, 125, 31, 0.55)', width: 1 },
          },
          // δ 带填充（可左右拖动边界）
          {
            type: 'rect',
            xref: 'x',
            yref: 'paper',
            x0: deltaLeft,
            y0: 0,
            x1: deltaRight,
            y1: 1,
            fillcolor:
              manualDeltaValid === false
                ? 'rgba(28, 26, 23, 0.10)'
                : manualDeltaValid === true
                  ? 'rgba(63, 125, 92, 0.16)'
                  : 'rgba(63, 125, 92, 0.08)',
            line: {
              color:
                manualDeltaValid === false
                  ? INK_2
                  : manualDeltaValid === true
                    ? MALACHITE
                    : 'rgba(63, 125, 92, 0.45)',
              width: manualDeltaValid === null ? 1 : 1.5,
              dash: manualDeltaValid === false ? 'dash' : 'solid',
            },
          },
        ],
        margin: { t: 24, r: 24, b: 48, l: 56 },
      }
    : {}

  const renderStepper = () => (
    <GuessStepper
      steps={STEPS}
      activeStep={activeStep}
      onStepChange={setActiveStep}
      storageKey="mathinsight-guess-epsilon-delta"
      className="limit-stepper"
    />
  )

  const renderDefinitionBox = () => (
    <div className="limit-definition-box">
      <div className="limit-definition-title">ε-δ 极限定义</div>
      <p>
        若 <strong>lim(x→x₀) f(x) = L</strong>，则对任意 ε &gt; 0，存在 δ &gt; 0，使得
      </p>
      <div className="limit-definition-formula">
        0 &lt; |x - x₀| &lt; δ {'\u21d2'} |f(x) - L| &lt; ε
      </div>
      <p className="limit-definition-hint">
        几何意义：只要 x 足够靠近 x₀（在绿色 δ 带内），f(x) 就会落在黄色 ε
        带内。两条带子交出的方框里，曲线不能有任何一点跑出去。
      </p>
    </div>
  )

  // 实时读数：把定义里的两个不等式写成当前点的具体数值
  const renderReadout = () => {
    if (!data) return null
    const x0 = data.limit_point.x0
    const rows = [
      { key: 'left', label: '左侧趋近', color: PURPLE, point: leftCurrent },
      { key: 'right', label: '右侧趋近', color: AZURITE, point: rightCurrent },
    ]
    return (
      <div className="viz-readout" aria-label="当前趋近点的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前点</span>
          <span className="viz-readout-formula">0 &lt; |x − x₀| &lt; δ ⇒ |f(x) − L| &lt; ε</span>
        </div>
        {rows.map((row) => {
          if (!row.point) return null
          const dx = Math.abs(row.point.x - x0)
          const dy = Math.abs(row.point.y - limitL)
          const inDelta = dx < activeDelta
          const inEpsilon = dy < activeEpsilon
          return (
            <Fragment key={row.key}>
              <span className="viz-readout-side" style={{ color: row.color }}>
                {row.label}
              </span>
              <span className="viz-readout-cell">
                x = <b>{fmt(row.point.x)}</b>，f(x) = <b>{fmt(row.point.y)}</b>
              </span>
              <span className={'viz-readout-cell ' + (inDelta ? 'ok' : 'bad')}>
                |x − x₀| = <b>{fmt(dx)}</b> {inDelta ? '<' : '≥'} δ = {fmt(activeDelta)}{' '}
                {inDelta ? '✓' : '✗'}
              </span>
              <span className={'viz-readout-cell ' + (inEpsilon ? 'ok' : 'bad')}>
                |f(x) − L| = <b>{fmt(dy)}</b> {inEpsilon ? '<' : '≥'} ε = {fmt(activeEpsilon)}{' '}
                {inEpsilon ? '✓' : '✗'}
              </span>
            </Fragment>
          )
        })}
      </div>
    )
  }

  const systemDeltaValid = data?.verification.valid ?? false

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: 'ε-δ 极限可视化' },
        ]}
        title="ε-δ 极限可视化"
      />

      <VisualizationWorkspace
        visualizationTitle="ε-δ 极限定义可视化"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="调整函数、极限点与 ε 值"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!data || data.approach_points.length === 0}
                >
                  {isPlaying ? '暂停' : '播放趋近动画'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={!data}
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
                  <label>趋近进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={!data}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <div className="form-group">
                <label>函数 f(x)</label>
                <input
                  type="text"
                  value={request.function}
                  onChange={(e) => handleInputChange('function', e.target.value)}
                  placeholder="例如: x**2, sin(x), x**3 - x"
                />
              </div>

              <div className="form-group">
                <label>极限点 x₀</label>
                <input
                  type="number"
                  step="0.1"
                  value={request.x0}
                  onChange={(e) => handleInputChange('x0', parseFloat(e.target.value))}
                />
              </div>

              <div className="form-group">
                <label>
                  极限值 L
                  {isComputingLimit && (
                    <span
                      className="form-helper"
                      style={{ display: 'inline', marginLeft: '0.5rem' }}
                    >
                      (计算中...)
                    </span>
                  )}
                </label>
                <div className="slider-container">
                  <input
                    type="number"
                    step="0.1"
                    value={request.L}
                    onChange={(e) => handleInputChange('L', parseFloat(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  {isManualLRef.current && (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={resetToAutoCompute}
                      title="恢复自动计算"
                    >
                      自动
                    </button>
                  )}
                </div>
              </div>

              <div className="form-group">
                <label>ε 值</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="0.05"
                    max="2"
                    step="0.05"
                    value={request.epsilon}
                    onChange={(e) => handleInputChange('epsilon', parseFloat(e.target.value))}
                  />
                  <span className="slider-value">{request.epsilon}</span>
                </div>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">预设示例</div>
              <div className="limit-example-chips">
                {EXAMPLES.map((example) => (
                  <button
                    key={example.name}
                    className={
                      'limit-example-chip ' +
                      (request.function === example.function && request.x0 === example.x0
                        ? 'active'
                        : '')
                    }
                    onClick={() => applyExample(example)}
                    title={example.description}
                  >
                    <span className="limit-example-name">{example.name}</span>
                    <span className="limit-example-desc">{example.description}</span>
                  </button>
                ))}
              </div>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {error && <ErrorState message={error} />}
            {loading && !data && <LoadingState text="正在计算可视化数据..." />}
            {data && (
              <VisualizationCard
                title="ε-δ 极限定义可视化"
                subtitle={limitSentence(
                  request.function,
                  request.x0,
                  limitL,
                  data.side_limits.exists
                )}
                loading={isUpdating}
                rightAction={
                  <div className="limit-status-badge-wrapper">
                    {manualDelta !== null ? (
                      <>
                        <span
                          className={
                            'limit-status-badge ' + (deltaCheck?.valid ? 'success' : 'warning')
                          }
                        >
                          {deltaChecking
                            ? '验证中…'
                            : deltaCheck?.valid
                              ? '你选的 δ=' + manualDelta + ' ✓'
                              : '你选的 δ=' + manualDelta + ' ✗ 有反例'}
                        </span>
                        <button className="limit-reset-delta" onClick={resetDelta}>
                          用系统 δ
                        </button>
                      </>
                    ) : (
                      <span
                        className={
                          'limit-status-badge ' + (systemDeltaValid ? 'success' : 'warning')
                        }
                      >
                        {systemDeltaValid
                          ? '系统 δ = ' + fmt(data.delta_values.delta) + ' · 区间内全部满足'
                          : '找不到满足条件的 δ · 极限可能不存在或 L 不对'}
                      </span>
                    )}
                  </div>
                }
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
            {!data && !loading && (
              <div className="empty-state">
                <div className="empty-state-icon">📈</div>
                <p>输入函数并调整参数，开始探索 ε-δ 极限</p>
              </div>
            )}
          </>
        }
        infoPanels={
          data ? (
            <>
              {/* 内容分层：先给探索步骤与实时读数，严格定义放到说明栏最后 */}

              <CollapsibleSection title="探索步骤" defaultExpanded={true}>
                {renderStepper()}
              </CollapsibleSection>

              <CollapsibleSection title="当前参数与验证" defaultExpanded={true}>
                <div className="info-grid">
                  <div className="info-item">
                    <span>函数</span>
                    <span>f(x) = {request.function}</span>
                  </div>
                  <div className="info-item">
                    <span>极限点 x₀</span>
                    <span>{request.x0}</span>
                  </div>
                  <div className="info-item">
                    <span>极限值 L</span>
                    <span>{request.L}</span>
                  </div>
                  <div className="info-item">
                    <span>ε</span>
                    <span>{request.epsilon}</span>
                  </div>
                  <div className="info-item">
                    <span>计算得到的 δ</span>
                    <span>{data.delta_values.delta.toFixed(4)}</span>
                  </div>
                  <div className="info-item">
                    <span>验证采样</span>
                    <span>
                      {data.verification.satisfied}/{data.verification.samples} 满足 |f(x)-L|&lt;ε
                    </span>
                  </div>
                  <div className="info-item">
                    <span>最大偏差</span>
                    <span>{data.verification.max_deviation.toFixed(4)}</span>
                  </div>
                  <div className="info-item">
                    <span>f(x₀)</span>
                    <span>
                      {data.limit_point.defined ? data.limit_point.f_x0?.toFixed(4) : '无定义'}
                    </span>
                  </div>
                </div>
                {!data.verification.valid && (
                  <p className="viz-note">
                    在 x₀ 附近，f(x) 总会跑到离 L 超过 ε 的地方，所以没有任何 δ 能满足条件。
                    这说明该点极限不存在，或者你填的 L 不是极限值。
                  </p>
                )}
              </CollapsibleSection>

              <CollapsibleSection
                title="极限分析"
                defaultExpanded={true}
                variant={data.side_limits.exists ? 'success' : 'warning'}
              >
                <div className="info-grid">
                  <div className="info-item">
                    <span>左极限</span>
                    <span>
                      {data.side_limits.left !== null ? data.side_limits.left.toFixed(4) : '不存在'}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>右极限</span>
                    <span>
                      {data.side_limits.right !== null
                        ? data.side_limits.right.toFixed(4)
                        : '不存在'}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>双侧极限</span>
                    <span>
                      {data.side_limits.exists && data.side_limits.two_sided !== null
                        ? data.side_limits.two_sided.toFixed(4)
                        : '不存在'}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>x₀ 处定义</span>
                    <span>{data.limit_point.defined ? '有定义' : '无定义'}</span>
                  </div>
                </div>
                {sideLimitMarks.length > 0 && (
                  <p className="viz-note">
                    图上 x₀ 两侧的短横线标出了左右极限：{sideLimitMarks[0].label}、
                    {sideLimitMarks[1].label}。两者不相等，所以双侧极限不存在。
                  </p>
                )}
              </CollapsibleSection>

              <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
                <p>
                  <span style={{ color: CINNABAR }}>●</span> 函数曲线 f(x)，δ 区间内加粗、区间外淡化
                  <br />
                  <span style={{ color: GAMBOGE }}>▬</span> ε 带：y = L ± ε 范围内的水平带
                  <br />
                  <span style={{ color: MALACHITE }}>▮</span> δ 带：x = x₀ ± δ 范围内的垂直带
                  <br />
                  <span style={{ color: INK_3 }}>┄</span> 目标框：两条带的交集，曲线必须待在里面
                  <br />
                  <span style={{ color: PURPLE }}>●</span> 左侧趋近点 &nbsp;
                  <span style={{ color: AZURITE }}>●</span> 右侧趋近点
                  <br />
                  <span style={{ color: INK }}>✕</span> 反例点：手动选的 δ 太大时跑出 ε 带的点
                </p>
              </CollapsibleSection>

              <CollapsibleSection title="ε-δ 定义（严格版）" defaultExpanded={true}>
                {renderDefinitionBox()}
              </CollapsibleSection>
            </>
          ) : null
        }
      />
    </div>
  )
}
