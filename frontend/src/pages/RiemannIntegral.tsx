import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { Data, PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import { integrationApi, RiemannSumRequest, RiemannSumData, ConvergenceData } from '../services/api'

import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import TabBar from '../components/TabBar'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'

import { isValidFunctionExpression } from '../utils/math'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import { AZURITE, CINNABAR, GAMBOGE, INDIGO, INK_3, MALACHITE, PURPLE } from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'

type MethodKey = 'left' | 'right' | 'midpoint' | 'random'

/** 一帧的全部数据：当前方法的矩形 + 左右端点和（上下界） */
interface FrameData {
  n: number
  current: RiemannSumData
  lower: RiemannSumData
  upper: RiemannSumData
}

interface MethodSummary {
  key: string
  label: string
  color: string
  error: number | null
  order: number | null
}

/** 标注：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

const defaultRequest: RiemannSumRequest = {
  function: 'x**2',
  a: 0,
  b: 1,
  n: 32,
  method: 'midpoint',
}

/** 分享链接里数值的兜底范围：输入框没有 min/max，坏链接不该把页面带进极端值 */
const SHARED_ABS_LIMIT = 1e4

/** 把链接里的数值钳制到 [min, max] */
function clampShared(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 分割方法 */
const METHODS: { key: MethodKey; label: string; description: string }[] = [
  {
    key: 'left',
    label: '左端点',
    description: '取每个小区间左端点的高度，对应下和（单调增时偏小）',
  },
  {
    key: 'right',
    label: '右端点',
    description: '取每个小区间右端点的高度，对应上和（单调增时偏大）',
  },
  {
    key: 'midpoint',
    label: '中点',
    description: '取每个小区间中点的高度，误差阶最高',
  },
  {
    key: 'random',
    label: '随机',
    description: '在每个小区间内随机取点，用来看结果是否依赖取点方式',
  },
]

interface Preset {
  label: string
  value: string
  a: number
  b: number
  description: string
}

/** 预设示例：经典情形 + 反例 / 退化情形 */
const PRESETS: Preset[] = [
  {
    label: 'x²',
    value: 'x**2',
    a: 0,
    b: 1,
    description: '经典：连续光滑，左/右端点一阶收敛、中点二阶',
  },
  {
    label: 'sin(x)',
    value: 'sin(x)',
    a: 0,
    b: Math.PI,
    description: '经典：先升后降，下和与上和从两侧夹逼',
  },
  {
    label: 'e^x',
    value: 'exp(x)',
    a: 0,
    b: 1,
    description: '经典：单调递增，左端点和偏小、右端点和偏大',
  },
  {
    label: '√x',
    value: 'sqrt(x)',
    a: 0,
    b: 1,
    description: '端点处导数无穷：细分之后仍然收敛得偏慢',
  },
  {
    label: '|x|/x（反例）',
    value: 'abs(x)/x',
    a: -1,
    b: 1,
    description: '跳跃间断点：误差只按 1/n 下降，细分也快不起来',
  },
  {
    label: '1/x（退化）',
    value: '1/x',
    a: -1,
    b: 1,
    description: '广义积分不存在：没有精确值，也就没有误差',
  },
  {
    label: '1/√x（退化）',
    value: '1/sqrt(x)',
    a: 0,
    b: 1,
    description: '端点奇点：只能慢速逼近，误差约按 1/√n 下降',
  },
]

/** 误差收敛图里的五种方法与配色 */
const CONVERGENCE_METHODS: { key: string; label: string; color: string }[] = [
  { key: 'left', label: '左端点', color: PURPLE },
  { key: 'right', label: '右端点', color: AZURITE },
  { key: 'midpoint', label: '中点', color: MALACHITE },
  { key: 'trapezoid', label: '梯形法', color: GAMBOGE },
  { key: 'simpson', label: '辛普森法', color: INDIGO },
]

const TABS = [
  { key: 'riemann', label: '黎曼和可视化' },
  { key: 'convergence', label: '误差收敛对比' },
]

/** 一轮细分动画的基准时长（毫秒），实际时长还要按 n 与速度缩放 */
const ANIMATION_BASE_MS = 2200
const ANIMATION_PER_N_MS = 80

/** 调色板里的颜色转成半透明填充色，保证色相只有一个出处 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** 把一组矩形的高度画成台阶线（上下和的外形） */
function buildStepLine(data: RiemannSumData): { x: number[]; y: number[] } {
  const { x_left, x_right, height } = data.rectangles
  const x: number[] = []
  const y: number[] = []
  for (let i = 0; i < height.length; i++) {
    x.push(x_left[i], x_right[i])
    y.push(height[i], height[i])
  }
  return { x, y }
}

export default function RiemannIntegral() {
  // 分享状态：标签页、函数、积分区间、分割数与取点方式编码进 URL，复制链接即可复现这张图。
  // 枚举用页面自己的选项列表校验，数值先钳制到安全范围，坏链接回退到默认。
  const { initial: shared, publish: publishShare } = useShareState({
    tab: 'riemann',
    f: defaultRequest.function,
    a: defaultRequest.a,
    b: defaultRequest.b,
    n: defaultRequest.n,
    m: defaultRequest.method,
  })
  const sharedTab = TABS.some((tab) => tab.key === shared.tab)
    ? (shared.tab as 'riemann' | 'convergence')
    : 'riemann'
  const sharedFunction = isValidFunctionExpression(shared.f) ? shared.f : defaultRequest.function
  const sharedMethod = METHODS.some((method) => method.key === shared.m)
    ? (shared.m as MethodKey)
    : defaultRequest.method
  const sharedA = clampShared(shared.a, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  const sharedB = clampShared(shared.b, -SHARED_ABS_LIMIT, SHARED_ABS_LIMIT)
  // 积分区间必须左小右大，否则回退到默认区间
  const sharedInterval: [number, number] =
    sharedA < sharedB ? [sharedA, sharedB] : [defaultRequest.a, defaultRequest.b]
  // 最大分割数的滑块范围是 [2, 200]
  const sharedN = Math.round(clampShared(shared.n, 2, 200))

  const [activeTab, setActiveTab] = useState<'riemann' | 'convergence'>(sharedTab)
  const [request, setRequest] = useState<RiemannSumRequest>({
    function: sharedFunction,
    a: sharedInterval[0],
    b: sharedInterval[1],
    n: sharedN,
    method: sharedMethod,
  })
  // 用户当前的缩放 / 平移视图：改分割数 / 方法时保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  const [frame, setFrame] = useState<FrameData | null>(null)
  const [convergenceData, setConvergenceData] = useState<ConvergenceData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isUpdating, setIsUpdating] = useState(false)
  const plotRef = useRef<unknown>(null)

  // 细分动画：progress 从 0 走到 1，n 由它取整得到
  const [progress, setProgress] = useState(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)
  // 取数串行化：动画与拖动滑块时只保留最后一次请求
  const fetchingRef = useRef(false)
  const pendingNRef = useRef<number | null>(null)
  const convIdRef = useRef(0)
  // 取数期间用户可能改函数 / 区间：循环里每次都读最新的参数，避免用旧题目的数据
  const requestRef = useRef(request)
  requestRef.current = request

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      tab: activeTab,
      f: request.function,
      a: request.a,
      b: request.b,
      n: request.n,
      m: request.method,
    })
  }, [activeTab, request, publishShare])

  // 换题目（函数 / 积分区间）时回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [request.function, request.a, request.b])

  const maxN = Math.max(1, Math.round(request.n))
  /** 当前分割数：progress 取整，保证 n 始终是整数 */
  const currentN = useMemo(() => {
    const span = Math.max(1, maxN - 1)
    return Math.min(maxN, Math.max(1, Math.round(progress * span) + 1))
  }, [progress, maxN])

  const fetchFrame = useCallback(async (n: number) => {
    pendingNRef.current = n
    if (fetchingRef.current) return
    fetchingRef.current = true
    setIsUpdating(true)
    try {
      while (pendingNRef.current !== null) {
        const target = pendingNRef.current
        pendingNRef.current = null

        const { function: fn, a, b, method } = requestRef.current
        if (!isValidFunctionExpression(fn)) {
          setError('请输入有效的函数表达式（包含变量 x）')
          break
        }

        const padding = (b - a) * 0.2
        const domainRange = [Math.min(a, b) - padding, Math.max(a, b) + padding]
        // 上下和始终要算，才能给出「上界 − 下界」这个可积判据
        const methods: MethodKey[] =
          method === 'left' || method === 'right' ? ['left', 'right'] : ['left', 'right', method]

        const responses = await Promise.all(
          methods.map((m) =>
            integrationApi.riemannSum({
              function: fn,
              a,
              b,
              n: target,
              method: m,
              domain_range: domainRange,
            })
          )
        )

        const byMethod = new Map<MethodKey, RiemannSumData>()
        responses.forEach((res, index) => {
          const payload = res as { success?: boolean; data?: RiemannSumData }
          if (payload && payload.success && payload.data) {
            byMethod.set(methods[index], payload.data)
          }
        })
        const currentData = byMethod.get(method) ?? byMethod.get('left') ?? byMethod.get('right')
        if (!currentData) {
          setError('无法计算该区间的黎曼和，请检查函数表达式')
          break
        }
        setFrame({
          n: target,
          current: currentData,
          lower: byMethod.get('left') ?? currentData,
          upper: byMethod.get('right') ?? currentData,
        })
        setError(null)
      }
    } catch {
      setError('无法计算黎曼和，请检查函数表达式或稍后重试')
    } finally {
      fetchingRef.current = false
      setIsUpdating(false)
      setLoading(false)
    }
  }, [])

  const fetchConvergence = useCallback(async () => {
    const { function: fn, a, b } = requestRef.current
    if (!isValidFunctionExpression(fn)) {
      setError('请输入有效的函数表达式（包含变量 x）')
      setLoading(false)
      return
    }
    const id = ++convIdRef.current
    setIsUpdating(true)
    setError(null)
    const padding = (b - a) * 0.2
    const domainRange = [Math.min(a, b) - padding, Math.max(a, b) + padding]
    try {
      const response = await integrationApi.convergence({
        function: fn,
        a,
        b,
        n_values: [4, 8, 16, 32, 64, 128, 256],
        domain_range: domainRange,
      })
      if (id !== convIdRef.current) return
      const payload = response as { success?: boolean; data?: ConvergenceData }
      if (payload && payload.success && payload.data) {
        setConvergenceData(payload.data)
      } else {
        setError('无法计算误差收敛数据，请检查函数表达式')
      }
    } catch {
      setError('无法计算误差收敛数据，请检查函数表达式')
    } finally {
      if (id === convIdRef.current) {
        setIsUpdating(false)
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    if (activeTab !== 'riemann') return undefined
    setLoading(true)
    void fetchFrame(currentN)
    return undefined
  }, [activeTab, currentN, request.function, request.a, request.b, request.method, fetchFrame])

  useEffect(() => {
    if (activeTab !== 'convergence') return undefined
    setLoading(true)
    void fetchConvergence()
    return undefined
  }, [activeTab, request.function, request.a, request.b, fetchConvergence])

  // 细分动画：按时间推进 progress，n 随之取整变大
  useEffect(() => {
    if (!isPlaying) return undefined
    let handle = 0
    let last: number | null = null
    const duration = Math.max(2500, ANIMATION_BASE_MS + maxN * ANIMATION_PER_N_MS) / speed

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
      handle = requestAnimationFrame(tick)
    }

    handle = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(handle)
  }, [isPlaying, speed, maxN])

  const handleInputChange = (field: keyof RiemannSumRequest, value: string | number | boolean) => {
    setRequest((prev) => ({ ...prev, [field]: value }))
  }

  const applyPreset = (preset: Preset) => {
    setRequest((prev) => ({ ...prev, function: preset.value, a: preset.a, b: preset.b }))
  }

  const togglePlay = () => {
    if (!frame) return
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

  /** 拖动滑块直接定位到某个分割数（n 取整） */
  const seekToN = (n: number) => {
    setIsPlaying(false)
    const clamped = Math.min(maxN, Math.max(1, Math.round(n)))
    progressRef.current = maxN > 1 ? (clamped - 1) / (maxN - 1) : 1
    setProgress(progressRef.current)
  }

  const getMethodLabel = (method: string) => {
    const m = METHODS.find((item) => item.key === method)
    return m ? m.label : method
  }

  const current = frame?.current ?? null
  const dx = current ? (current.interval.b - current.interval.a) / current.n : 0
  const sn = current?.approximation ?? null
  const exact = current?.exact_value ?? null
  const absError = current?.error ?? null
  const lowerSum = frame?.lower.approximation ?? null
  const upperSum = frame?.upper.approximation ?? null
  const gap = lowerSum !== null && upperSum !== null ? Math.abs(upperSum - lowerSum) : null
  // 判定阈值按精确值的量级缩放，避免固定 10⁻³ 对大数值失真
  const tolerance = exact !== null ? 1e-3 * Math.max(1, Math.abs(exact)) : 1e-3
  const errorOk = absError !== null && absError <= tolerance
  const gapOk = gap !== null && gap <= tolerance

  // 默认视野：只看积分区间本身，并按曲线的高度定标，不被整段数据的范围拉扁
  const defaultView = useMemo(() => {
    if (!current) return null
    const a = current.interval.a
    const b = current.interval.b
    const values: number[] = []
    const curve = current.function_curve
    for (let i = 0; i < curve.x.length; i++) {
      const x = curve.x[i]
      const y = curve.y[i]
      if (y === null || y === undefined || !Number.isFinite(y)) continue
      if (x < a || x > b) continue
      values.push(y)
    }
    if (values.length === 0) return null
    const sorted = [...values].sort((p, q) => p - q)
    const pick = (p: number) =>
      sorted[Math.min(sorted.length - 1, Math.max(0, Math.round(p * (sorted.length - 1))))]
    const heights = current.rectangles.height.filter((h) => Number.isFinite(h))
    let lo = Math.min(0, pick(0.02))
    let hi = Math.max(0, pick(0.98))
    if (heights.length > 0) {
      // 尖峰函数（如 1/x）会把纵轴拉爆，矩形部分允许超出可见范围
      const cap = 2 * Math.max(hi - lo, 1e-9)
      lo = Math.min(lo, Math.max(Math.min(...heights), lo - cap))
      hi = Math.max(hi, Math.min(Math.max(...heights), hi + cap))
    }
    const padY = (hi - lo) * 0.1 || 1
    const padX = (b - a) * 0.03
    return {
      x: [a - padX, b + padX] as [number, number],
      y: [lo - padY, hi + padY] as [number, number],
    }
  }, [current])

  const riemannPlotData: Data[] = useMemo(() => {
    if (!current || !frame) return []
    const rect = current.rectangles
    const lowerStep = buildStepLine(frame.lower)
    const upperStep = buildStepLine(frame.upper)
    return [
      // 主曲线：被积函数
      {
        x: current.function_curve.x,
        y: current.function_curve.y,
        type: 'scatter',
        mode: 'lines',
        name: 'f(x)',
        line: { color: CINNABAR, width: 3 },
        hoverinfo: 'x+y',
        showlegend: false,
      },
      // 下界：左端点和
      {
        x: lowerStep.x,
        y: lowerStep.y,
        type: 'scatter',
        mode: 'lines',
        name: '左端点和（下界）',
        line: { color: PURPLE, width: 1.8, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      },
      // 上界：右端点和
      {
        x: upperStep.x,
        y: upperStep.y,
        type: 'scatter',
        mode: 'lines',
        name: '右端点和（上界）',
        line: { color: AZURITE, width: 1.8, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      },
      // 当前方法的黎曼矩形
      {
        x: rect.x_left,
        y: rect.height,
        type: 'bar',
        name: '黎曼矩形',
        marker: {
          color: withAlpha(INDIGO, 0.24),
          line: { color: withAlpha(INDIGO, 0.9), width: 0.8 },
        },
        width: dx,
        hovertemplate: '高度 %{y:.4f} · 面积 %{customdata:.6f}<extra></extra>',
        customdata: rect.height.map((h) => h * dx),
      },
      // 分区边界
      {
        x: current.rect_lines.x,
        y: current.rect_lines.y,
        type: 'scatter',
        mode: 'lines',
        name: '分区边界',
        line: { color: INK_3, width: 1 },
        opacity: 0.35,
        hoverinfo: 'skip',
        showlegend: false,
      },
    ]
  }, [current, frame, dx])

  // 图上标注：把 Δx、S_n、上下界、精确值写成具体数字
  const annotations: Annotation[] = useMemo(() => {
    if (!current || !frame) return []
    const rect = current.rectangles
    const firstMid = rect.x_mid.length > 0 ? rect.x_mid[0] : current.interval.a
    const firstHeight = rect.height.length > 0 ? rect.height[0] : 0

    // 上下和差距最大的小区间：两个包络标注放在这里，不会互相压住
    const lowerHeights = frame.lower.rectangles.height
    const upperHeights = frame.upper.rectangles.height
    const count = Math.min(lowerHeights.length, upperHeights.length)
    let gapIndex = 0
    let gapMax = -Infinity
    for (let i = 0; i < count; i++) {
      const d = upperHeights[i] - lowerHeights[i]
      if (d > gapMax) {
        gapMax = d
        gapIndex = i
      }
    }
    const markX = frame.lower.rectangles.x_mid[gapIndex] ?? current.interval.a

    const items: Annotation[] = [
      {
        ...labelStyle(MALACHITE),
        x: firstMid,
        y: firstHeight,
        showarrow: true,
        arrowhead: 0,
        arrowwidth: 1,
        arrowcolor: MALACHITE,
        ax: 0,
        ay: -28,
        xanchor: 'center',
        yanchor: 'bottom',
        text: 'Δx = ' + fmt(dx, 4),
      },
      {
        ...labelStyle(INDIGO),
        xref: 'paper',
        x: 0.01,
        y: 0.99,
        xanchor: 'left',
        yanchor: 'top',
        text: 'S_n = ' + fmt(sn, 5),
      },
      {
        ...labelStyle(PURPLE),
        x: markX,
        y: lowerHeights[gapIndex] ?? 0,
        xanchor: 'center',
        yanchor: 'top',
        text: '下界（左端点和）= ' + fmt(lowerSum, 4),
      },
      {
        ...labelStyle(AZURITE),
        x: markX,
        y: upperHeights[gapIndex] ?? 0,
        xanchor: 'center',
        yanchor: 'bottom',
        text: '上界（右端点和）= ' + fmt(upperSum, 4),
      },
    ]

    if (exact !== null) {
      const mean = exact / (current.interval.b - current.interval.a)
      items.push({
        ...labelStyle(GAMBOGE),
        x: current.interval.b,
        y: mean,
        xanchor: 'right',
        yanchor: 'bottom',
        text: '精确值 I = ' + fmt(exact, 5) + '（平均高度 ' + fmt(mean, 4) + '）',
      })
    }
    return items
  }, [current, frame, dx, sn, exact, lowerSum, upperSum])

  const riemannLayout: Record<string, unknown> = current
    ? {
        // uirevision + 受控 range：改分割数 / 方法时保留用户的缩放与平移
        uirevision: `riemann-${request.function}-${request.a}-${request.b}`,
        xaxis: axisWithView(
          { title: { text: 'x' }, zeroline: true, showspikes: false },
          viewRange?.x ?? defaultView?.x
        ),
        yaxis: axisWithView(
          { title: { text: 'f(x)' }, zeroline: true, showspikes: false },
          viewRange?.y ?? defaultView?.y
        ),
        showlegend: false,
        dragmode: 'pan',
        editable: true,
        autosize: true,
        annotations,
        shapes:
          exact === null
            ? []
            : [
                {
                  type: 'line',
                  xref: 'x',
                  yref: 'y',
                  x0: current.interval.a,
                  x1: current.interval.b,
                  y0: exact / (current.interval.b - current.interval.a),
                  y1: exact / (current.interval.b - current.interval.a),
                  line: { color: GAMBOGE, width: 1.5, dash: 'dash' },
                },
              ],
        margin: { t: 24, r: 24, b: 48, l: 56 },
      }
    : {}

  // 收敛数据：只统计可用的（误差非空且为正）的点
  const convergenceSummary: MethodSummary[] = useMemo(() => {
    if (!convergenceData) return []
    return CONVERGENCE_METHODS.map((m) => {
      const result = convergenceData.methods[m.key]
      const errors = (result?.errors ?? []).filter(
        (e): e is { n: number; error: number } => e.error !== null && e.error !== undefined
      )
      const positive = errors.filter((e) => e.error > 0)
      const last = errors.length > 0 ? errors[errors.length - 1] : null
      const lastPositive = positive.length > 0 ? positive[positive.length - 1] : null
      const prevPositive = positive.length > 1 ? positive[positive.length - 2] : null
      let order: number | null = null
      if (prevPositive && lastPositive && lastPositive.n > prevPositive.n) {
        order =
          Math.log(prevPositive.error / lastPositive.error) /
          Math.log(lastPositive.n / prevPositive.n)
      }
      return {
        key: m.key,
        label: m.label,
        color: m.color,
        error: last ? last.error : null,
        order,
      }
    })
  }, [convergenceData])

  const convergencePlotData: Data[] = useMemo(() => {
    if (!convergenceData) return []
    const traces: Data[] = []
    for (const m of CONVERGENCE_METHODS) {
      const result = convergenceData.methods[m.key]
      if (!result) continue
      const points = result.errors.filter(
        (e): e is { n: number; error: number } => e.error !== null && e.error > 0
      )
      if (points.length === 0) continue
      traces.push({
        x: points.map((p) => p.n),
        y: points.map((p) => p.error),
        type: 'scatter',
        mode: 'lines+markers',
        name: m.label,
        line: { color: m.color, width: 2 },
        marker: { size: 6 },
      })
    }
    return traces
  }, [convergenceData])

  const convergenceLayout: Record<string, unknown> = convergenceData
    ? {
        uirevision: `convergence-${request.function}-${request.a}-${request.b}`,
        title: { text: '数值积分误差收敛（对数坐标）', font: { size: 16 } },
        xaxis: {
          title: { text: '分割数 n' },
          type: 'log',
          zeroline: true,
          showspikes: false,
        },
        yaxis: {
          title: { text: '误差 |近似值 − 精确值|' },
          type: 'log',
          zeroline: true,
          showspikes: false,
        },
        showlegend: true,
        legend: { x: 0.02, y: 0.98 },
        margin: { t: 48, r: 24, b: 48, l: 64 },
        autosize: true,
      }
    : {}

  /** 黎曼和读数条：n、Δx、S_n、精确值、误差，全部来自当前这一帧的数据 */
  const renderReadout = () => {
    if (!current) return null
    return (
      <div className="viz-readout" aria-label="黎曼和实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前分割</span>
          <span className="viz-readout-formula">S_n = Σᵢ f(ξᵢ)·Δx ，n → ∞ 时趋于 ∫ₐᵇ f(x) dx</span>
        </div>
        <span className="viz-readout-side" style={{ color: INDIGO }}>
          分割
        </span>
        <span className="viz-readout-cell">
          n = <b>{current.n}</b>
        </span>
        <span className="viz-readout-cell">
          Δx = <b>{fmt(dx, 5)}</b>
        </span>
        <span className="viz-readout-cell">
          方法：<b>{getMethodLabel(current.method)}</b>
        </span>
        <span className="viz-readout-side" style={{ color: PURPLE }}>
          上下和
        </span>
        <span className="viz-readout-cell">
          下界（左端点）= <b>{fmt(lowerSum, 5)}</b>
        </span>
        <span className="viz-readout-cell">
          上界（右端点）= <b>{fmt(upperSum, 5)}</b>
        </span>
        <span className={'viz-readout-cell ' + (gapOk ? 'ok' : 'bad')}>
          上界 − 下界 = <b>{fmt(gap, 5)}</b> {gapOk ? '✓' : '✗'}
        </span>
        <span className="viz-readout-side" style={{ color: CINNABAR }}>
          结果
        </span>
        <span className="viz-readout-cell">
          S_n = <b>{fmt(sn, 5)}</b>
        </span>
        <span className="viz-readout-cell">
          精确值 = <b>{exact === null ? '—' : fmt(exact, 5)}</b>
        </span>
        {exact === null ? (
          <span className="viz-readout-cell">误差不可用（没有精确值可比）</span>
        ) : (
          <span className={'viz-readout-cell ' + (errorOk ? 'ok' : 'bad')}>
            误差 = <b>{fmt(absError, 3)}</b> {errorOk ? '✓' : '✗'}
          </span>
        )}
      </div>
    )
  }

  /** 收敛读数条：每种方法的最终误差与由数据算出的收敛阶 */
  const renderConvergenceReadout = () => {
    if (!convergenceData) return null
    return (
      <div className="viz-readout cols-3" aria-label="误差收敛实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">误差收敛</span>
          <span className="viz-readout-formula">
            收敛阶 = log(E(n₁)/E(n₂)) / log(n₂/n₁)，由最后两个有效误差点算出
          </span>
        </div>
        {convergenceSummary.map((m) => (
          <Fragment key={m.key}>
            <span className="viz-readout-side" style={{ color: m.color }}>
              {m.label}
            </span>
            <span className={'viz-readout-cell ' + (m.error === 0 ? 'ok' : '')}>
              误差 = <b>{m.error === null ? '—' : fmt(m.error, 3)}</b>
            </span>
            {m.order !== null ? (
              <span className="viz-readout-cell ok">
                收敛阶 ≈ <b>{m.order.toFixed(2)}</b> ✓
              </span>
            ) : m.error === 0 ? (
              <span className="viz-readout-cell">收敛阶不可估计（误差恒为 0）</span>
            ) : (
              <span className="viz-readout-cell bad">收敛阶 ≈ — ✗</span>
            )}
          </Fragment>
        ))}
      </div>
    )
  }

  /** 说明栏里的提示：结论都由当前数据算出，不写死 */
  const renderRiemannNote = () => {
    if (!current) return null
    const parts: string[] = []
    if (exact === null) {
      parts.push(
        '这个区间上求不出精确值：可能是广义积分（例如 1/x 在 [-1,1] 上）或积分本身不收敛，所以没有「误差」可谈；读数条里的精确值与误差显示为 —。'
      )
    } else {
      parts.push(
        `当前 n = ${current.n}、Δx = ${fmt(dx, 5)}，S_n = ${fmt(sn, 5)}，与精确值 ${fmt(
          exact,
          5
        )} 相差 ${fmt(absError, 3)}。`
      )
      if (absError === 0 && gap !== null && gap > tolerance) {
        parts.push(
          '误差恰好为 0，但上界与下界还差着一截，说明这是对称抵消的巧合，并不能证明这个函数处处连续。'
        )
      }
    }
    if (gap !== null) {
      parts.push(
        `上界与下界相差 ${fmt(gap, 5)}；这个差值趋于 0 是黎曼可积的判据，差值下降得越慢（如只按 1/n），逼近就越发吃力。`
      )
    }
    return <p className="viz-note">{parts.join(' ')}</p>
  }

  const renderConvergenceNote = () => {
    if (!convergenceData) return null
    if (convergenceData.exact_value === null) {
      return (
        <p className="viz-note">
          该函数在此区间上求不出精确值（例如 1/x 在 [-1,1] 上是发散的广义积分），误差没有定义，
          因此画不出收敛曲线；切回黎曼和视图仍可观察近似值随 n 的变化。
        </p>
      )
    }
    const withOrder = convergenceSummary.filter((m) => m.order !== null)
    if (withOrder.length === 0) {
      return <p className="viz-note">误差数据不足，无法估计收敛阶。</p>
    }
    const fastest = withOrder.reduce(
      (best, m) => (best === null || (m.order ?? 0) > (best.order ?? 0) ? m : best),
      null as MethodSummary | null
    )
    const slowest = withOrder.reduce(
      (worst, m) => (worst === null || (m.order ?? 0) < (worst.order ?? 0) ? m : worst),
      null as MethodSummary | null
    )
    const hasZeroError = convergenceSummary.some((m) => m.error === 0)
    return (
      <p className="viz-note">
        按最后两个有效误差点算，收敛最快的是「{fastest?.label}」（约{' '}
        {(fastest?.order ?? 0).toFixed(2)} 阶），最慢的是「{slowest?.label}」（约{' '}
        {(slowest?.order ?? 0).toFixed(2)} 阶）；阶数越小说明细分越吃力。
        {hasZeroError ? '误差恒为 0 的方法无法出现在对数坐标里，请以上面的读数为准。' : ''}
      </p>
    )
  }

  const riemannBadge = useMemo(() => {
    if (!current) return null
    if (exact === null) {
      return { ok: false, text: '精确值不可得 · 误差无法计算' }
    }
    if (absError === null) {
      return { ok: false, text: '误差不可用' }
    }
    return {
      ok: errorOk,
      text: `S_n = ${fmt(sn, 4)} · 误差 ${fmt(absError, 3)}`,
    }
  }, [current, exact, absError, sn, errorOk])

  const convergenceBadge = useMemo(() => {
    if (!convergenceData) return null
    if (convergenceData.exact_value === null) {
      return { ok: false, text: '精确值不可得 · 无法比较误差' }
    }
    const withOrder = convergenceSummary.filter((m) => m.order !== null)
    if (withOrder.length === 0) {
      return { ok: false, text: '误差数据不足 · 无法判断收敛阶' }
    }
    const fastest = withOrder.reduce(
      (best, m) => (best === null || (m.order ?? 0) > (best.order ?? 0) ? m : best),
      null as MethodSummary | null
    )
    return {
      ok: true,
      text: `收敛最快：${fastest?.label}（约 ${(fastest?.order ?? 0).toFixed(2)} 阶）`,
    }
  }, [convergenceData, convergenceSummary])

  const hasChart = activeTab === 'riemann' ? Boolean(current) : Boolean(convergenceData)

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '黎曼积分' },
        ]}
        title="黎曼积分可视化"
      />

      <VisualizationWorkspace
        visualizationTitle={activeTab === 'riemann' ? '黎曼和可视化' : '误差收敛对比'}
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="调整函数、区间与分割方式"
            footer={
              activeTab === 'riemann' ? (
                <div className="limit-animation-controls">
                  <button
                    className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                    onClick={togglePlay}
                    disabled={!current}
                  >
                    {isPlaying ? '暂停' : '播放细分动画'}
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={resetAnimation}
                    disabled={!current}
                  >
                    回到 n=1
                  </button>
                  <div className="limit-speed-control">
                    <label>速度</label>
                    <input
                      type="range"
                      min="0.5"
                      max="3"
                      step="0.5"
                      value={speed}
                      onChange={(e) => setSpeed(parseFloat(e.target.value))}
                    />
                  </div>
                  <div className="limit-scrub-control">
                    <label>分割数 n</label>
                    <input
                      type="range"
                      min="1"
                      max={maxN}
                      step="1"
                      value={currentN}
                      onChange={(e) => seekToN(parseInt(e.target.value))}
                      disabled={!current}
                    />
                  </div>
                </div>
              ) : undefined
            }
          >
            <TabBar tabs={TABS} active={activeTab} onChange={setActiveTab} />

            <div className="form-section">
              <div className="form-group">
                <label>被积函数 f(x)</label>
                <input
                  type="text"
                  value={request.function}
                  onChange={(e) => handleInputChange('function', e.target.value)}
                  placeholder="例如: x**2, sin(x), abs(x)/x"
                />
              </div>

              <div className="form-row">
                <div className="form-group">
                  <label>积分下限 a</label>
                  <input
                    type="number"
                    step="0.1"
                    value={request.a}
                    onChange={(e) => handleInputChange('a', parseFloat(e.target.value))}
                  />
                </div>
                <div className="form-group">
                  <label>积分上限 b</label>
                  <input
                    type="number"
                    step="0.1"
                    value={request.b}
                    onChange={(e) => handleInputChange('b', parseFloat(e.target.value))}
                  />
                </div>
              </div>
            </div>

            <div className="form-section">
              <label className="form-label">预设示例</label>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.value}
                    className={
                      'limit-example-chip ' +
                      (request.function === preset.value &&
                      request.a === preset.a &&
                      request.b === preset.b
                        ? 'active'
                        : '')
                    }
                    onClick={() => applyPreset(preset)}
                    title={preset.description}
                  >
                    <span className="limit-example-name">{preset.label}</span>
                    <span className="limit-example-desc">{preset.description}</span>
                  </button>
                ))}
              </div>
            </div>

            {activeTab === 'riemann' && (
              <div className="form-section">
                <div className="form-group">
                  <label>分割方法</label>
                  <select
                    value={request.method}
                    onChange={(e) => handleInputChange('method', e.target.value)}
                  >
                    {METHODS.map((m) => (
                      <option key={m.key} value={m.key}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="form-group">
                  <label>最大分割数 n: {request.n}</label>
                  <input
                    type="range"
                    min="2"
                    max="200"
                    step="1"
                    value={request.n}
                    onChange={(e) => handleInputChange('n', parseInt(e.target.value))}
                  />
                  <div
                    className="form-helper"
                    style={{ display: 'flex', justifyContent: 'space-between' }}
                  >
                    <span>2</span>
                    <span>100</span>
                    <span>200</span>
                  </div>
                </div>
              </div>
            )}
          </ControlPanel>
        }
        visualization={
          <>
            {error && <ErrorState message={error} />}
            {loading && !current && !convergenceData && (
              <LoadingState text="正在计算可视化数据..." />
            )}

            {activeTab === 'riemann' && current && (
              <VisualizationCard
                title="黎曼和可视化"
                subtitle={`∫${current.interval.a}^${current.interval.b} ${current.function} dx：用${getMethodLabel(
                  current.method
                )}法取 n = ${current.n} 个小矩形，步长 Δx = ${fmt(dx, 4)}`}
                loading={isUpdating && !isPlaying}
                rightAction={
                  riemannBadge ? (
                    <span
                      className={'limit-status-badge ' + (riemannBadge.ok ? 'success' : 'warning')}
                    >
                      {riemannBadge.text}
                    </span>
                  ) : undefined
                }
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      ref={plotRef}
                      data={riemannPlotData}
                      layout={riemannLayout as unknown as PlotParams['layout']}
                      config={{ responsive: true, scrollZoom: true }}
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
            )}

            {activeTab === 'convergence' && convergenceData && (
              <VisualizationCard
                title="误差收敛对比"
                subtitle="对数坐标图中，曲线的斜率表示收敛阶数"
                loading={isUpdating}
                rightAction={
                  convergenceBadge ? (
                    <span
                      className={
                        'limit-status-badge ' + (convergenceBadge.ok ? 'success' : 'warning')
                      }
                    >
                      {convergenceBadge.text}
                    </span>
                  ) : undefined
                }
              >
                <div className="viz-stage">
                  {renderConvergenceReadout()}
                  <div className="visualization-plot-wrapper">
                    {convergenceData.exact_value === null ? (
                      <div className="empty-state" role="status">
                        <div className="empty-state-icon">📈</div>
                        <p>该函数在此区间上无法求出精确值，误差没有定义，因此画不出收敛曲线。</p>
                        <p>可切回黎曼和视图，观察近似值随分割数的变化。</p>
                      </div>
                    ) : convergencePlotData.length > 0 ? (
                      <Plot
                        ref={plotRef}
                        data={convergencePlotData}
                        layout={convergenceLayout as unknown as PlotParams['layout']}
                        config={{ responsive: true, scrollZoom: true }}
                        style={{ width: '100%', height: '100%' }}
                      />
                    ) : (
                      <div className="empty-state" role="status">
                        <div className="empty-state-icon">📉</div>
                        <p>该函数在这个区间上的误差恒为 0，对数坐标画不出曲线。</p>
                        <p>请以上方读数条中的误差与收敛阶为准。</p>
                      </div>
                    )}
                  </div>
                </div>
              </VisualizationCard>
            )}

            {!hasChart && !loading && (
              <div className="empty-state">
                <div className="empty-state-icon">📊</div>
                <p>输入被积函数并调整参数，开始探索黎曼积分</p>
              </div>
            )}
          </>
        }
        infoPanels={
          activeTab === 'riemann' && current ? (
            <>
              <CollapsibleSection title="当前读数与判据" defaultExpanded={true}>
                <div className="info-grid">
                  <div className="info-item">
                    <span>函数</span>
                    <span>f(x) = {current.function}</span>
                  </div>
                  <div className="info-item">
                    <span>积分区间</span>
                    <span>
                      [{current.interval.a}, {current.interval.b}]
                    </span>
                  </div>
                  <div className="info-item">
                    <span>分割数</span>
                    <span>n = {current.n}</span>
                  </div>
                  <div className="info-item">
                    <span>步长</span>
                    <span>Δx = {fmt(dx, 5)}</span>
                  </div>
                  <div className="info-item">
                    <span>取样方法</span>
                    <span>{getMethodLabel(current.method)}</span>
                  </div>
                  <div className="info-item">
                    <span>黎曼和 S_n</span>
                    <span>{fmt(sn, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>精确值</span>
                    <span>{exact === null ? '无法求出' : fmt(exact, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>绝对误差</span>
                    <span>{absError === null ? '不可用' : fmt(absError, 3)}</span>
                  </div>
                  <div className="info-item">
                    <span>下界（左端点和）</span>
                    <span>{fmt(lowerSum, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>上界（右端点和）</span>
                    <span>{fmt(upperSum, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>上界 − 下界</span>
                    <span>{fmt(gap, 6)}</span>
                  </div>
                </div>
                {renderRiemannNote()}
                <p>
                  分割方法说明：{METHODS.find((m) => m.key === request.method)?.description}。
                  图上方的读数条与这张表里的数字都来自当前这一帧的实际计算结果。
                </p>
              </CollapsibleSection>

              <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
                <p>
                  <span style={{ color: CINNABAR }}>●</span> 函数曲线 f(x)（主曲线）
                  <br />
                  <span style={{ color: INDIGO }}>▮</span> 黎曼矩形：当前方法的 n 个小矩形，宽度
                  Δx，面积之和就是 S_n
                  <br />
                  <span style={{ color: PURPLE }}>┄</span> 下界：左端点和
                  <br />
                  <span style={{ color: AZURITE }}>┄</span> 上界：右端点和
                  <br />
                  <span style={{ color: GAMBOGE }}>┄</span>{' '}
                  精确值对应的平均高度线：这条线下的面积等于 ∫ f dx
                  <br />
                  <span style={{ color: MALACHITE }}>↕</span> Δx 与 S_n 的数值标注
                  <br />
                  <span style={{ color: INK_3 }}>│</span> 分区边界
                </p>
              </CollapsibleSection>
            </>
          ) : activeTab === 'convergence' && convergenceData ? (
            <CollapsibleSection title="误差收敛分析" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>函数</span>
                  <span>f(x) = {convergenceData.function}</span>
                </div>
                <div className="info-item">
                  <span>积分区间</span>
                  <span>
                    [{convergenceData.interval.a}, {convergenceData.interval.b}]
                  </span>
                </div>
                <div className="info-item">
                  <span>精确值</span>
                  <span>
                    {convergenceData.exact_value === null
                      ? '无法求出（误差不可定义）'
                      : fmt(convergenceData.exact_value, 6)}
                  </span>
                </div>
                <div className="info-item">
                  <span>分割数取值</span>
                  <span>{convergenceData.n_values.join(', ')}</span>
                </div>
              </div>
              <ul style={{ margin: 'var(--space-3) 0 0 var(--space-4)' }}>
                {convergenceSummary.map((m) => (
                  <li key={m.key}>
                    <span style={{ color: m.color }}>●</span> {m.label}：最终误差{' '}
                    {m.error === null ? '不可用' : fmt(m.error, 3)}，收敛阶{' '}
                    {m.order === null ? '无法估计' : '≈ ' + m.order.toFixed(2)}
                  </li>
                ))}
              </ul>
              {renderConvergenceNote()}
            </CollapsibleSection>
          ) : null
        }
      />
    </div>
  )
}
