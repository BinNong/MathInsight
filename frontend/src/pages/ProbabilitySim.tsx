import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import { probabilityApi, LLNSimulateRequest, LLNResultData } from '../services/api'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import TabBar from '../components/TabBar'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import {
  AZURITE,
  CINNABAR,
  GAMBOGE,
  INDIGO,
  INK_2,
  INK_3,
  MALACHITE,
  PAPER_CARD,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'

/**
 * 大数定律可视化
 *
 * 一条主线：样本均值 X̄ₙ 随试验次数 n 的变化。
 * 页面把「n 增大」做成可播放的动画（requestAnimationFrame 驱动 progress），
 * 并用进度滑块让用户能停在任意 n 上；图上标出期望值、当前样本均值、
 * 当前样本量与偏差 |X̄ₙ − E[X]|，读数条把同一组数字再写一遍。
 *
 * 分布族覆盖经典情形与反例：
 *   - 有界分布（硬币 / 骰子 / 连续均匀）：方差小，收敛快
 *   - 正态、指数：经典连续分布
 *   - 大方差分布（U(0,100)）：同样的 n，偏差大得多，收敛极慢
 *   - 柯西分布：E[X] 不存在，辛钦大数定律的前提不成立（反例）
 */

/** 实验类型：后两种是连续分布 */
type ExperimentType = 'coin' | 'dice' | 'uniform' | 'exponential' | 'normal' | 'cauchy'

/** 虚线样式 */
type DashStyle = 'solid' | 'dot' | 'dash' | 'longdash' | 'dashdot'

/** 一条 trace 的描述：只写本页真正用到的字段 */
interface Trace {
  x?: Array<number | null>
  y?: Array<number | null>
  type?: 'scatter' | 'bar'
  mode?: 'lines' | 'markers' | 'lines+markers'
  name?: string
  width?: number
  fill?: 'toself' | 'tonexty'
  fillcolor?: string
  line?: { color?: string; width?: number; dash?: DashStyle }
  marker?: {
    color?: string
    size?: number
    symbol?: string
    line?: { color?: string; width?: number }
  }
  hoverinfo?: string
  showlegend?: boolean
}

/** 图上标注：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

/** 全部参数放在一起，切换类型时只重置该类型用到的那几个 */
interface AllParams {
  p: number
  minVal: number
  maxVal: number
  a: number
  b: number
  lam: number
  mu: number
  sigma: number
  x0: number
  gamma: number
}

const DEFAULT_PARAMS: AllParams = {
  p: 0.5,
  minVal: 1,
  maxVal: 6,
  a: 0,
  b: 1,
  lam: 1,
  mu: 0,
  sigma: 1,
  x0: 0,
  gamma: 1,
}

/** 每种分布的默认参数（切回该类型时恢复） */
const TYPE_DEFAULTS: Record<ExperimentType, Partial<AllParams>> = {
  coin: { p: 0.5 },
  dice: { minVal: 1, maxVal: 6 },
  uniform: { a: 0, b: 1 },
  exponential: { lam: 1 },
  normal: { mu: 0, sigma: 1 },
  cauchy: { x0: 0, gamma: 1 },
}

const EXPERIMENT_TABS = [
  { key: 'coin', label: '抛硬币' },
  { key: 'dice', label: '掷骰子' },
  { key: 'uniform', label: '连续均匀' },
  { key: 'exponential', label: '指数分布' },
  { key: 'normal', label: '正态分布' },
  { key: 'cauchy', label: '柯西（反例）' },
]

/** 预设示例：经典情形 + 反例 / 退化情形 */
interface Preset {
  key: string
  label: string
  description: string
  type: ExperimentType
  params: Partial<AllParams>
  sampleSize?: number
}

const PRESETS: Preset[] = [
  {
    key: 'coin_fair',
    label: '公平硬币 p=0.5',
    description: '经典：E[X]=0.5、方差 0.25，样本均值很快贴住 0.5',
    type: 'coin',
    params: { p: 0.5 },
  },
  {
    key: 'coin_biased',
    label: '偏心硬币 p=0.7',
    description: '经典：均值贴住 0.7 而不是 0.5',
    type: 'coin',
    params: { p: 0.7 },
  },
  {
    key: 'dice_std',
    label: '标准骰子 1–6',
    description: '有界离散均匀：E[X]=3.5，收敛快',
    type: 'dice',
    params: { minVal: 1, maxVal: 6 },
  },
  {
    key: 'uniform_01',
    label: '均匀分布 U(0,1)',
    description: '有界连续分布：E[X]=0.5，收敛快',
    type: 'uniform',
    params: { a: 0, b: 1 },
  },
  {
    key: 'normal_std',
    label: '正态分布 N(0,1)',
    description: '经典连续分布：偏差按 1/√n 缩小',
    type: 'normal',
    params: { mu: 0, sigma: 1 },
  },
  {
    key: 'exponential',
    label: '指数分布 λ=1',
    description: '右偏长尾：E[X]=1、方差 1，比正态慢一些',
    type: 'exponential',
    params: { lam: 1 },
  },
  {
    key: 'uniform_wide',
    label: '均匀分布 U(0,100)',
    description: '退化：大方差 σ²≈833，同样的 n 偏差大得多，收敛极慢',
    type: 'uniform',
    params: { a: 0, b: 100 },
  },
  {
    key: 'cauchy',
    label: '柯西分布（反例）',
    description: '反例：E[X] 不存在，辛钦大数定律的前提不成立',
    type: 'cauchy',
    params: { x0: 0, gamma: 1 },
  },
]

/** 一次模拟的结果：原始样本 + 累积均值 + 理论期望与方差 */
interface ExperimentData {
  type: ExperimentType
  samples: number[]
  cumulativeMeans: number[]
  /** 理论期望；柯西分布为 null（期望不存在） */
  expected: number | null
  /** 理论方差；柯西分布为 null */
  variance: number | null
  label: string
}

/** 一轮动画的基准时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 8000

/** 置信带用的正态近似分位数 */
const Z95 = 1.96

/** 调色板里的颜色转成半透明填充色，保证色相只有一个出处 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/**
 * 可复现的伪随机数发生器（mulberry32）。
 *
 * 只用于后端尚未提供的柯西分布：固定种子 + 同样的公式，
 * 保证同一组参数每次得到同一批样本，便于课堂上对照讲解。
 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 离散均匀分布的方差：((max-min+1)² − 1) / 12 */
function discreteUniformVariance(minVal: number, maxVal: number): number {
  const m = maxVal - minVal + 1
  return (m * m - 1) / 12
}

/** 各分布的理论参数；柯西分布的期望与方差都不存在 */
function theoreticalMoments(
  type: ExperimentType,
  params: AllParams
): { expected: number | null; variance: number | null; label: string } {
  switch (type) {
    case 'coin':
      return {
        expected: params.p,
        variance: params.p * (1 - params.p),
        label: `伯努利分布（p = ${params.p}）`,
      }
    case 'dice':
      return {
        expected: (params.minVal + params.maxVal) / 2,
        variance: discreteUniformVariance(params.minVal, params.maxVal),
        label: `离散均匀分布（${params.minVal}–${params.maxVal}）`,
      }
    case 'uniform':
      return {
        expected: (params.a + params.b) / 2,
        variance: (params.b - params.a) ** 2 / 12,
        label: `连续均匀分布 U(${params.a}, ${params.b})`,
      }
    case 'exponential':
      return {
        expected: 1 / params.lam,
        variance: 1 / (params.lam * params.lam),
        label: `指数分布（λ = ${params.lam}）`,
      }
    case 'normal':
      return {
        expected: params.mu,
        variance: params.sigma * params.sigma,
        label: `正态分布 N(${params.mu}, ${params.sigma}²)`,
      }
    case 'cauchy':
    default:
      // 柯西分布：∫|x|f(x)dx 发散，期望与方差都不存在
      return {
        expected: null,
        variance: null,
        label: `柯西分布（x₀ = ${params.x0}, γ = ${params.gamma}）`,
      }
  }
}

/** 连续分布的密度函数（用于直方图上的理论曲线） */
function densityAt(type: ExperimentType, params: AllParams, x: number): number {
  switch (type) {
    case 'uniform':
      return params.b > params.a && x >= params.a && x <= params.b ? 1 / (params.b - params.a) : 0
    case 'exponential':
      return x < 0 ? 0 : params.lam * Math.exp(-params.lam * x)
    case 'normal': {
      const s = params.sigma
      if (s <= 0) return 0
      const z = (x - params.mu) / s
      return Math.exp(-0.5 * z * z) / (s * Math.sqrt(2 * Math.PI))
    }
    case 'cauchy': {
      const g = params.gamma
      if (g <= 0) return 0
      return g / (Math.PI * ((x - params.x0) ** 2 + g * g))
    }
    default:
      return 0
  }
}

/** 连续分布直方图的取样窗口：覆盖绝大部分概率质量 */
function densityWindow(type: ExperimentType, params: AllParams): [number, number] {
  switch (type) {
    case 'uniform':
      return params.b > params.a ? [params.a, params.b] : [params.a, params.a + 1]
    case 'exponential':
      return params.lam > 0 ? [0, 5 / params.lam] : [0, 5]
    case 'normal':
      return params.sigma > 0
        ? [params.mu - 4 * params.sigma, params.mu + 4 * params.sigma]
        : [params.mu - 4, params.mu + 4]
    case 'cauchy':
      return params.gamma > 0
        ? [params.x0 - 6 * params.gamma, params.x0 + 6 * params.gamma]
        : [params.x0 - 6, params.x0 + 6]
    default:
      return [0, 1]
  }
}

export default function ProbabilitySim() {
  // 实验配置
  // 分享状态：实验类型、样本量与随机种子编码进 URL，复制链接即可复现这条收敛曲线。
  // 各实验自己的分布参数不进链接：不同类型的参数集不一样，坏链接容易拼出无效组合。
  const { initial: shared, publish: publishShare } = useShareState({
    exp: 'coin',
    n: 200,
    seed: 42,
  })
  const sharedExp: ExperimentType = (Object.keys(TYPE_DEFAULTS) as ExperimentType[]).includes(
    shared.exp as ExperimentType
  )
    ? (shared.exp as ExperimentType)
    : 'coin'
  const [experimentType, setExperimentType] = useState<ExperimentType>(sharedExp)
  const [params, setParams] = useState<AllParams>(() => ({
    ...DEFAULT_PARAMS,
    ...TYPE_DEFAULTS[sharedExp],
  }))
  const [sampleSize, setSampleSize] = useState(() =>
    Math.round(Math.min(10000, Math.max(50, shared.n)))
  )
  const [seed, setSeed] = useState(() => Math.round(Math.min(1000000, Math.max(0, shared.seed))))
  const [animationSpeed, setAnimationSpeed] = useState(1)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({ exp: experimentType, n: sampleSize, seed })
  }, [experimentType, sampleSize, seed, publishShare])

  // 实验状态
  const [data, setData] = useState<ExperimentData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [showAdvanced, setShowAdvanced] = useState(false)

  // 动画状态：progress 从 0 走到 1，已用样本数随之增加
  const [progress, setProgress] = useState(0)
  const progressRef = useRef(0)
  const [isPlaying, setIsPlaying] = useState(false)

  // 用户当前的缩放 / 平移视图：换分布或换参数时保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  const requestIdRef = useRef(0)

  const moments = useMemo(
    () => theoreticalMoments(experimentType, params),
    [experimentType, params]
  )

  /**
   * 换分布 / 换参数时回到自动定标。
   * 只换随机种子（换一批样本）时保留用户当前的缩放。
   */
  const fitKey = JSON.stringify({ experimentType, params, sampleSize })
  useEffect(() => {
    setViewRange(null)
  }, [fitKey])

  /** 取一批样本：硬币 / 骰子走大数定律接口，其余走通用分布接口 */
  const fetchData = useCallback(async () => {
    const requestId = ++requestIdRef.current
    setLoading(true)
    setError(null)

    try {
      let next: ExperimentData | null = null

      if (experimentType === 'coin' || experimentType === 'dice') {
        const request: LLNSimulateRequest = {
          experiment_type: experimentType,
          sample_size: sampleSize,
          seed,
        }
        if (experimentType === 'coin') {
          request.p = params.p
        } else {
          request.min_val = params.minVal
          request.max_val = params.maxVal
        }
        const response = await probabilityApi.simulateLLN(request)
        if (requestId !== requestIdRef.current) return
        if (response.success) {
          const payload = response.data as LLNResultData
          next = {
            type: experimentType,
            samples: payload.samples,
            cumulativeMeans: payload.cumulative_means,
            expected: payload.expected_value,
            variance: moments.variance,
            label: moments.label,
          }
        } else {
          setError(response.error || '模拟失败')
        }
      } else if (experimentType === 'cauchy') {
        // 后端暂未提供柯西分布：本地用固定种子的抽样器生成
        const rand = mulberry32(seed)
        const samples: number[] = []
        const cumulativeMeans: number[] = []
        let total = 0
        for (let i = 0; i < sampleSize; i++) {
          const u = rand()
          const value = params.x0 + params.gamma * Math.tan(Math.PI * (u - 0.5))
          samples.push(value)
          total += value
          cumulativeMeans.push(total / (i + 1))
        }
        next = {
          type: experimentType,
          samples,
          cumulativeMeans,
          expected: moments.expected,
          variance: moments.variance,
          label: moments.label,
        }
      } else {
        const distribution =
          experimentType === 'uniform'
            ? 'uniform_continuous'
            : experimentType === 'exponential'
              ? 'exponential'
              : 'normal'
        const distributionParams: Record<string, number> =
          experimentType === 'uniform'
            ? { a: params.a, b: params.b }
            : experimentType === 'exponential'
              ? { lam: params.lam }
              : { mu: params.mu, sigma: params.sigma }
        const response = await probabilityApi.simulateDistribution({
          distribution,
          params: distributionParams,
          sample_size: sampleSize,
          seed,
        })
        if (requestId !== requestIdRef.current) return
        if (response.success) {
          const payload = response.data
          const samples = payload.samples as number[]
          const cumulativeMeans: number[] = []
          let total = 0
          for (let i = 0; i < samples.length; i++) {
            total += samples[i]
            cumulativeMeans.push(total / (i + 1))
          }
          next = {
            type: experimentType,
            samples,
            cumulativeMeans,
            expected: payload.theoretical.mean,
            variance: payload.theoretical.variance,
            label: moments.label,
          }
        } else {
          setError(response.error || '模拟失败')
        }
      }

      if (next) setData(next)
    } catch {
      if (requestId === requestIdRef.current) setError('无法连接到服务器，请稍后重试')
    } finally {
      if (requestId === requestIdRef.current) setLoading(false)
    }
  }, [experimentType, params, sampleSize, seed, moments])

  // 配置一变就重新取一批样本（防抖，避免拖动滑块时连续请求）
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void fetchData()
    }, 250)
    return () => window.clearTimeout(timer)
  }, [fetchData])

  useEffect(() => {
    return () => {
      requestIdRef.current += 1
    }
  }, [])

  // 新一批样本到手：动画从 n = 1 开始重放
  useEffect(() => {
    if (!data) return
    progressRef.current = 0
    setProgress(0)
    setIsPlaying(true)
  }, [data])

  // 采样动画：按时间推进 progress，已用样本数 k 随之增加
  useEffect(() => {
    if (!isPlaying) return undefined
    let handle = 0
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
      handle = requestAnimationFrame(tick)
    }

    handle = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(handle)
  }, [isPlaying, animationSpeed])

  const total = data ? data.cumulativeMeans.length : 0
  /** 当前已用样本数：progress 映射到整数 n，始终至少为 1 */
  const shown = total > 0 ? Math.min(total, Math.max(1, Math.round(progress * total))) : 0

  const currentMean = data && shown > 0 ? data.cumulativeMeans[shown - 1] : null
  const lastSample = data && shown > 0 ? data.samples[shown - 1] : null
  const expected = data ? data.expected : null
  const sigma = data && data.variance !== null ? Math.sqrt(data.variance) : null

  /** 偏差 |X̄ₙ − E[X]|：期望不存在时无定义 */
  const deviation =
    currentMean !== null && expected !== null ? Math.abs(currentMean - expected) : null
  /** 95% 近似带的半宽 μ ± 1.96σ/√n */
  const bandHalf =
    expected !== null && sigma !== null && shown > 0 ? (Z95 * sigma) / Math.sqrt(shown) : null
  const inBand = deviation !== null && bandHalf !== null ? deviation <= bandHalf : null

  /**
   * 收敛判据：比较前 1/4 与后 1/4 段样本的平均偏差。
   * 结论由数据算出，不写死「已收敛」这类说法。
   */
  const verdict = useMemo(() => {
    if (!data || shown < 8) return null
    if (expected === null) {
      return {
        tone: 'warning' as const,
        badge: 'E[X] 不存在 · 大数定律不适用',
        text:
          '该分布的期望 E[X] 不存在（柯西分布），辛钦大数定律的前提不成立：' +
          '样本均值没有「期望」可以收敛到，谈不上收敛速度。',
      }
    }
    const quarter = Math.max(1, Math.floor(shown / 4))
    const deviations = data.cumulativeMeans
      .slice(0, shown)
      .map((value) => Math.abs(value - expected))
    const early = deviations.slice(0, quarter).reduce((sum, value) => sum + value, 0) / quarter
    const late = deviations.slice(-quarter).reduce((sum, value) => sum + value, 0) / quarter
    const shrinking = late < early
    return {
      tone: shrinking ? ('success' as const) : ('warning' as const),
      badge: shrinking ? '样本均值向 E[X] 靠拢 ✓' : '偏差没有系统缩小 ✗',
      text: shrinking
        ? `偏差在缩小：前 1/4 段平均偏差 ${fmt(early, 4)} → 后 1/4 段平均偏差 ${fmt(late, 4)}。`
        : `偏差没有系统性缩小：前 1/4 段平均偏差 ${fmt(early, 4)} → 后 1/4 段平均偏差 ${fmt(late, 4)}。`,
    }
  }, [data, shown, expected])

  /** 默认视野：横轴只框住用到的样本量，纵轴框住关心的那一段 */
  const defaultView = useMemo(() => {
    if (!data || total === 0) return null
    const means = data.cumulativeMeans
    const center = expected !== null ? expected : median(means)
    const deviations = means.map((value) => Math.abs(value - center)).sort((a, b) => a - b)
    const q90 = deviations[Math.min(deviations.length - 1, Math.floor(0.9 * deviations.length))]
    // 置信带在 n = 1 处最宽（±1.96σ），画整条带子就必须能装下它
    let half = Math.max(q90, expected !== null && sigma !== null ? Z95 * sigma : 0)
    // 用分位数而不是极值定标：重尾分布的个别跳变不该把整张图撑开
    // 但全为常数时仍要留出可见的高度
    if (half < 1e-6) {
      let lo = means[0]
      let hi = means[0]
      for (const value of means) {
        if (value < lo) lo = value
        if (value > hi) hi = value
      }
      half = Math.max(hi - lo, 1e-3)
    }
    return {
      x: [0, total] as [number, number],
      y: [center - 1.2 * half, center + 1.2 * half] as [number, number],
    }
  }, [data, total, expected, sigma])

  // 切分布时恢复该分布的默认参数
  const changeType = (next: ExperimentType) => {
    setExperimentType(next)
    setParams((prev) => ({ ...prev, ...TYPE_DEFAULTS[next] }))
  }

  const applyPreset = (preset: Preset) => {
    setExperimentType(preset.type)
    setParams((prev) => ({ ...prev, ...TYPE_DEFAULTS[preset.type], ...preset.params }))
    if (preset.sampleSize) setSampleSize(preset.sampleSize)
  }

  const updateParam = (key: keyof AllParams, value: number) => {
    setParams((prev) => ({ ...prev, [key]: value }))
  }

  const togglePlay = () => {
    if (!data) return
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

  const handleStart = () => {
    if (!data) {
      void fetchData()
      return
    }
    // 换一批样本：种子 +1 即可得到另一批同分布的随机数
    setSeed((prev) => prev + 1)
  }

  const clearResult = () => {
    requestIdRef.current += 1
    setLoading(false)
    setError(null)
    setData(null)
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }

  const handleRelayout = (event: PlotRelayoutEvent) => {
    const next = readViewRange(event as unknown as Record<string, unknown>, viewRange)
    if (next === 'reset') setViewRange(null)
    else if (next) setViewRange(next)
  }

  /** 主图数据 */
  const plotData: Trace[] = []
  if (data && total > 0) {
    const xs = Array.from({ length: total }, (_, i) => i + 1)

    if (expected !== null && sigma !== null) {
      const upper = xs.map((x) => expected + (Z95 * sigma) / Math.sqrt(x))
      const lower = xs.map((x) => expected - (Z95 * sigma) / Math.sqrt(x))
      // 置信带的两条边：用 PURPLE / AZURITE 区分上下两侧
      plotData.push({
        x: xs,
        y: upper,
        type: 'scatter',
        mode: 'lines',
        line: { color: PURPLE, width: 1.5, dash: 'dot' },
        name: '95% 带上沿',
        hoverinfo: 'skip',
        showlegend: false,
      })
      plotData.push({
        x: xs,
        y: lower,
        type: 'scatter',
        mode: 'lines',
        line: { color: AZURITE, width: 1.5, dash: 'dot' },
        fill: 'tonexty',
        fillcolor: withAlpha(MALACHITE, 0.12),
        name: '95% 带下沿',
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    if (expected !== null) {
      plotData.push({
        x: [1, total],
        y: [expected, expected],
        type: 'scatter',
        mode: 'lines',
        line: { color: INDIGO, width: 1.8, dash: 'dash' },
        name: '期望 E[X]',
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 样本均值曲线：主对象，只画到当前样本量
    plotData.push({
      x: xs.slice(0, shown),
      y: data.cumulativeMeans.slice(0, shown),
      type: 'scatter',
      mode: 'lines',
      line: { color: CINNABAR, width: 2.5 },
      name: '样本均值 X̄ₙ',
      hoverinfo: 'x+y',
      showlegend: false,
    })

    if (currentMean !== null) {
      // 当前样本均值
      plotData.push({
        x: [shown],
        y: [currentMean],
        type: 'scatter',
        mode: 'markers',
        marker: { color: CINNABAR, size: 12, line: { color: PAPER_CARD, width: 2 } },
        name: '当前样本均值',
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    if (currentMean !== null && expected !== null) {
      // 偏差：当前均值到期望线的一段竖线
      plotData.push({
        x: [shown, shown],
        y: [expected, currentMean],
        type: 'scatter',
        mode: 'lines',
        line: { color: GAMBOGE, width: 2.5 },
        name: '偏差',
        hoverinfo: 'skip',
        showlegend: false,
      })
    }
  }

  /** 图上标注：关键量写成具体数值 */
  const annotations: Annotation[] = []
  if (data && currentMean !== null) {
    if (expected !== null) {
      annotations.push({
        ...labelStyle(INDIGO),
        xref: 'paper',
        x: 0.995,
        y: expected,
        xanchor: 'right',
        yanchor: 'middle',
        text: 'E[X] = ' + fmt(expected),
      })
    } else {
      annotations.push({
        ...labelStyle(INK_2),
        xref: 'paper',
        yref: 'paper',
        x: 0.995,
        y: 0.98,
        xanchor: 'right',
        yanchor: 'top',
        text: 'E[X] 不存在',
      })
    }

    // 标注挂在当前点的左上方；n 还很小时改挂右侧，避免顶出画布
    const labelOnLeft = shown > total * 0.25
    annotations.push({
      ...labelStyle(CINNABAR),
      x: shown,
      y: currentMean,
      showarrow: true,
      arrowhead: 0,
      arrowwidth: 1.2,
      arrowcolor: INK_3,
      ax: labelOnLeft ? -46 : 46,
      ay: -40,
      xanchor: labelOnLeft ? 'right' : 'left',
      yanchor: 'bottom',
      text: `n = ${shown} · X̄ₙ = ${fmt(currentMean, 4)}`,
    })

    if (deviation !== null) {
      // 偏差标注挂在竖线旁；n 快到样本上限时改挂左侧，避免顶出画布
      const labelOnLeft = shown > total * 0.75
      annotations.push({
        ...labelStyle(GAMBOGE),
        x: shown,
        y: ((expected as number) + currentMean) / 2,
        xanchor: labelOnLeft ? 'right' : 'left',
        xshift: labelOnLeft ? -8 : 8,
        yanchor: 'middle',
        text: '|X̄ₙ − E[X]| = ' + fmt(deviation, 4),
      })
    }
  }

  const layout = data
    ? {
        // uirevision：动画与重绘时保留用户的缩放与平移；换「题目」时重新定标
        uirevision: 'lln-' + fitKey,
        xaxis: axisWithView(
          { title: '试验次数 n', showspikes: false, zeroline: false },
          viewRange?.x ?? defaultView?.x
        ),
        yaxis: axisWithView(
          { title: '样本均值 X̄ₙ', showspikes: false, zeroline: false },
          viewRange?.y ?? defaultView?.y
        ),
        showlegend: false,
        hovermode: 'closest',
        dragmode: 'pan',
        autosize: true,
        annotations,
        margin: { t: 26, r: 26, b: 48, l: 62 },
      }
    : {}

  /** 样本分布直方图：经验频率 + 理论曲线 */
  const distribution = useMemo(() => {
    if (!data || shown === 0) return null
    const visible = data.samples.slice(0, shown)

    if (data.type === 'coin' || data.type === 'dice') {
      const values: number[] = []
      if (data.type === 'coin') {
        values.push(0, 1)
      } else if (params.maxVal > params.minVal) {
        for (let v = params.minVal; v <= params.maxVal; v++) values.push(v)
      } else {
        values.push(params.minVal)
      }
      const counts = new Map<number, number>()
      visible.forEach((value) => counts.set(value, (counts.get(value) ?? 0) + 1))
      return {
        discrete: true,
        width: 0.8,
        x: values,
        y: values.map((value) => (counts.get(value) ?? 0) / visible.length),
        theoryX: values,
        theoryY: values.map((value) =>
          data.type === 'coin' ? (value === 1 ? params.p : 1 - params.p) : 1 / values.length
        ),
      }
    }

    const bins = 24
    const [lo, hi] = densityWindow(data.type, params)
    const width = (hi - lo) / bins
    const counts = new Array(bins).fill(0)
    visible.forEach((value) => {
      const index = Math.floor((value - lo) / width)
      if (index >= 0 && index < bins) counts[index] += 1
    })
    const x: number[] = []
    const y: number[] = []
    const theoryX: number[] = []
    const theoryY: number[] = []
    for (let i = 0; i < bins; i++) {
      const center = lo + (i + 0.5) * width
      x.push(center)
      y.push(counts[i] / visible.length)
      theoryX.push(center)
      // 理论曲线乘以组宽，两边才是同一个量（每组的概率质量）
      theoryY.push(densityAt(data.type, params, center) * width)
    }
    return { discrete: false, width, x, y, theoryX, theoryY }
  }, [data, shown, params])

  /** 读数条：把定义里的条件写成当前状态的具体数值 */
  const renderReadout = () => {
    if (!data) return null
    const bandText =
      bandHalf === null ? '不适用（E[X] 不存在）' : inBand ? '落在 95% 带内 ✓' : '落在 95% 带外 ✗'
    const bandClass = bandHalf === null ? '' : inBand ? ' ok' : ' bad'
    return (
      <div className="viz-readout" aria-label="样本均值实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前读数</span>
          <span className="viz-readout-formula">
            {expected !== null
              ? 'X̄ₙ = (X₁ + ⋯ + Xₙ) / n，n → ∞ 时 X̄ₙ → E[X] = μ'
              : 'X̄ₙ = (X₁ + ⋯ + Xₙ) / n，但该分布 E[X] 不存在'}
          </span>
        </div>
        <span className="viz-readout-side">当前</span>
        <span className="viz-readout-cell">
          n = <b>{shown}</b> / {total}
        </span>
        <span className="viz-readout-cell">
          样本均值 X̄ₙ = <b>{currentMean === null ? '—' : fmt(currentMean, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          期望 E[X] = <b>{expected === null ? '不存在' : fmt(expected, 4)}</b>
        </span>
        <span className="viz-readout-side">偏差</span>
        <span className="viz-readout-cell">
          |X̄ₙ − E[X]| = <b>{deviation === null ? '不适用' : fmt(deviation, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          95% 近似带 = <b>{bandHalf === null ? '不适用' : '±' + fmt(bandHalf, 4)}</b>
        </span>
        <span className={'viz-readout-cell' + bandClass}>{bandText}</span>
      </div>
    )
  }

  const subtitle = data
    ? expected !== null
      ? `${data.label}：E[X] = ${fmt(expected)}，样本均值 X̄ₙ 随试验次数 n 向它靠拢`
      : `${data.label}：E[X] 不存在，辛钦大数定律的前提不成立`
    : '样本均值随试验次数的变化'

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/probability"
        backLabel="返回概率论"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '概率论与数理统计', path: '/subject/probability' },
          { label: '大数定律' },
        ]}
        title="大数定律可视化"
      />

      <VisualizationWorkspace
        visualizationTitle="收敛曲线"
        controls={
          <ControlPanel
            title="实验参数"
            subtitle="选择实验类型并调整参数"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!data}
                >
                  {isPlaying ? '暂停' : '播放'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={!data}
                >
                  重置动画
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
                  <span className="slider-value">{animationSpeed}×</span>
                </div>
                <div className="limit-scrub-control">
                  <label>样本量进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step={Math.max(0.0005, 1 / Math.max(1, total))}
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={!data}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <h4 className="form-section-title">快速预设</h4>
              <div className="preset-group">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    className="preset-chip"
                    onClick={() => applyPreset(preset)}
                    title={preset.description}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              <p className="form-helper" style={{ marginTop: 'var(--space-2)' }}>
                预设里既有收敛很快的有界分布，也有方差很大的慢收敛情形，以及期望不存在的柯西分布（反例）。
              </p>
            </div>

            <div className="form-section">
              <h4 className="form-section-title">实验类型</h4>
              <TabBar
                tabs={EXPERIMENT_TABS}
                active={experimentType}
                onChange={(key) => changeType(key as ExperimentType)}
              />

              {experimentType === 'coin' && (
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>正面概率 p</label>
                  <input
                    type="number"
                    min="0"
                    max="1"
                    step="0.1"
                    value={params.p}
                    onChange={(e) => updateParam('p', parseFloat(e.target.value) || 0)}
                  />
                  <div className="slider-container">
                    <input
                      type="range"
                      min="0"
                      max="1"
                      step="0.05"
                      value={params.p}
                      onChange={(e) => updateParam('p', parseFloat(e.target.value))}
                      style={{ flex: 1 }}
                    />
                    <span className="slider-value">{params.p.toFixed(2)}</span>
                  </div>
                </div>
              )}

              {experimentType === 'dice' && (
                <div className="form-row" style={{ marginBottom: 0 }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>最小值</label>
                    <input
                      type="number"
                      value={params.minVal}
                      onChange={(e) => updateParam('minVal', parseInt(e.target.value) || 1)}
                    />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>最大值</label>
                    <input
                      type="number"
                      value={params.maxVal}
                      onChange={(e) => updateParam('maxVal', parseInt(e.target.value) || 6)}
                    />
                  </div>
                </div>
              )}

              {experimentType === 'uniform' && (
                <div className="form-row" style={{ marginBottom: 0 }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>下限 a</label>
                    <input
                      type="number"
                      value={params.a}
                      onChange={(e) => updateParam('a', parseFloat(e.target.value) || 0)}
                    />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>上限 b</label>
                    <input
                      type="number"
                      value={params.b}
                      onChange={(e) => updateParam('b', parseFloat(e.target.value) || 1)}
                    />
                  </div>
                </div>
              )}

              {experimentType === 'exponential' && (
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>参数 λ</label>
                  <input
                    type="number"
                    step="0.1"
                    value={params.lam}
                    onChange={(e) => updateParam('lam', parseFloat(e.target.value) || 1)}
                  />
                </div>
              )}

              {experimentType === 'normal' && (
                <div className="form-row" style={{ marginBottom: 0 }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>均值 μ</label>
                    <input
                      type="number"
                      step="0.5"
                      value={params.mu}
                      onChange={(e) => updateParam('mu', parseFloat(e.target.value) || 0)}
                    />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>标准差 σ</label>
                    <input
                      type="number"
                      step="0.5"
                      value={params.sigma}
                      onChange={(e) => updateParam('sigma', parseFloat(e.target.value) || 1)}
                    />
                  </div>
                </div>
              )}

              {experimentType === 'cauchy' && (
                <>
                  <div className="form-row" style={{ marginBottom: 0 }}>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label>位置参数 x₀</label>
                      <input
                        type="number"
                        step="0.5"
                        value={params.x0}
                        onChange={(e) => updateParam('x0', parseFloat(e.target.value) || 0)}
                      />
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label>尺度参数 γ</label>
                      <input
                        type="number"
                        step="0.5"
                        value={params.gamma}
                        onChange={(e) => updateParam('gamma', parseFloat(e.target.value) || 1)}
                      />
                    </div>
                  </div>
                  <p className="form-helper" style={{ marginTop: 'var(--space-2)' }}>
                    柯西分布的数学期望不存在，因此「样本均值收敛到期望」这句话在这里没有意义。
                  </p>
                </>
              )}
            </div>

            <div className="form-section">
              <button
                className="btn btn-ghost btn-sm"
                onClick={() => setShowAdvanced(!showAdvanced)}
              >
                {showAdvanced ? '收起' : '展开'}高级选项 ▾
              </button>
              {showAdvanced && (
                <div className="form-row" style={{ marginTop: 'var(--space-4)' }}>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>样本数量</label>
                    <input
                      type="number"
                      min="50"
                      max="10000"
                      step="50"
                      value={sampleSize}
                      onChange={(e) => setSampleSize(parseInt(e.target.value) || 50)}
                    />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>随机种子</label>
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={seed}
                      onChange={(e) => setSeed(parseInt(e.target.value) || 0)}
                    />
                  </div>
                </div>
              )}
            </div>

            <div className="button-stack">
              <button className="btn btn-primary" onClick={handleStart} disabled={loading}>
                {loading ? '加载中...' : data ? '换一批样本' : '开始模拟'}
              </button>
              <button className="btn btn-secondary" onClick={clearResult}>
                清空结果
              </button>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {error && <ErrorState message={error} />}
            {loading && !data && <LoadingState text="正在模拟..." />}
            <VisualizationCard
              title="收敛曲线"
              subtitle={subtitle}
              loading={loading && data !== null}
              rightAction={
                verdict ? (
                  <span className={'limit-status-badge ' + verdict.tone}>{verdict.badge}</span>
                ) : null
              }
            >
              {data ? (
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={plotData as unknown as PlotParams['data']}
                      layout={layout as unknown as PlotParams['layout']}
                      config={{ responsive: true, scrollZoom: true }}
                      onRelayout={handleRelayout}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                </div>
              ) : (
                <div className="empty-state h-full">
                  <div className="empty-state-icon">📈</div>
                  <p>选择分布与参数，观察样本均值如何向期望靠拢</p>
                </div>
              )}
            </VisualizationCard>
          </>
        }
        infoPanels={
          <>
            <CollapsibleSection title="实验过程" defaultExpanded={true}>
              <div className="experiment-stage">
                {lastSample === null ? (
                  <p className="text-secondary">等待模拟开始…</p>
                ) : experimentType === 'coin' ? (
                  <div className="experiment-result">
                    <div className={'experiment-coin ' + (lastSample === 1 ? 'heads' : 'tails')}>
                      {lastSample === 1 ? '正' : '反'}
                    </div>
                    <p className="text-secondary">第 {shown} 次抛掷</p>
                  </div>
                ) : experimentType === 'dice' ? (
                  <div className="experiment-result">
                    <div className="experiment-dice">{lastSample}</div>
                    <p className="text-secondary">第 {shown} 次掷骰子</p>
                  </div>
                ) : (
                  <div className="experiment-result">
                    <div className="experiment-dice">{fmt(lastSample, 3)}</div>
                    <p className="text-secondary">第 {shown} 个样本</p>
                  </div>
                )}
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="样本分布" defaultExpanded={true}>
              {distribution ? (
                <div style={{ position: 'relative', height: '260px' }}>
                  <Plot
                    data={
                      [
                        {
                          x: distribution.x,
                          y: distribution.y,
                          type: 'bar',
                          width: distribution.width,
                          marker: { color: MALACHITE },
                          name: '经验频率',
                          showlegend: false,
                        },
                        {
                          x: distribution.theoryX,
                          y: distribution.theoryY,
                          type: 'scatter',
                          mode: 'lines+markers',
                          line: { color: INDIGO, width: 1.8 },
                          marker: { color: INDIGO, size: 5, symbol: 'diamond' },
                          name: distribution.discrete ? '理论概率' : '理论密度',
                          showlegend: false,
                        },
                      ] as unknown as PlotParams['data']
                    }
                    layout={
                      {
                        autosize: true,
                        xaxis: {
                          title:
                            experimentType === 'coin'
                              ? '结果 (0=反面, 1=正面)'
                              : experimentType === 'dice'
                                ? '点数'
                                : '取值',
                        },
                        yaxis: { title: '频率' },
                        showlegend: false,
                        margin: { t: 20, r: 20, b: 40, l: 50 },
                      } as unknown as PlotParams['layout']
                    }
                    config={{ responsive: true, displayModeBar: false }}
                    style={{ width: '100%', height: '100%' }}
                  />
                </div>
              ) : (
                <div className="empty-state">等待模拟开始…</div>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="当前统计" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>样本数</span>
                  <span>
                    {shown} / {total}
                  </span>
                </div>
                <div className="info-item">
                  <span>当前均值</span>
                  <span>{currentMean === null ? '—' : fmt(currentMean, 4)}</span>
                </div>
                <div className="info-item">
                  <span>理论期望</span>
                  <span>{expected === null ? '不存在' : fmt(expected, 4)}</span>
                </div>
                <div className="info-item">
                  <span>偏差</span>
                  <span>{deviation === null ? '不适用' : fmt(deviation, 4)}</span>
                </div>
              </div>
              {verdict && (
                <>
                  <p className="text-secondary" style={{ marginTop: 'var(--space-3)' }}>
                    {verdict.text}
                  </p>
                  {experimentType === 'cauchy' && (
                    <p className="viz-note">
                      柯西分布是重尾分布：n 个样本的平均仍服从柯西分布 Cauchy(0,
                      γ/n)，所以它确实会向 0 收缩，但永远保持重尾， 而且它自己的期望依然不存在——用
                      X̄ₙ 估计 E[X] 在这里没有定义。
                    </p>
                  )}
                  {experimentType !== 'cauchy' && bandHalf !== null && (
                    <p className="viz-note">
                      95% 近似带 μ ± 1.96σ/√n 来自中心极限定理的正态近似， n 较小时只能当参考；它随
                      n 增大而变窄，正好用来量度「收敛有多快」。
                    </p>
                  )}
                </>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="大数定律说明" defaultExpanded={false}>
              <p style={{ fontSize: '0.875rem', lineHeight: 1.7 }}>
                <strong>辛钦大数定律</strong>：设 X₁, X₂, … 独立同分布，且
                <strong> E[X₁] = μ 有限</strong>，则样本均值 X̄ₙ = (X₁ + ⋯ + Xₙ)/n 依概率收敛于 μ。
                <br />
                <br />
                <span style={{ color: CINNABAR }}>—</span> 朱砂色曲线：样本均值 X̄ₙ 随试验次数 n
                的变化
                <br />
                <span style={{ color: INDIGO }}>--</span> 靛蓝虚线：理论期望 E[X] = μ
                <br />
                <span style={{ color: PURPLE }}>--</span> 紫色点线：95% 近似带上沿 μ + 1.96σ/√n
                <br />
                <span style={{ color: AZURITE }}>--</span> 蓝色点线：95% 近似带下沿 μ − 1.96σ/√n
                <br />
                <span style={{ color: GAMBOGE }}>|</span> 赭色竖线：当前偏差 |X̄ₙ − μ|
                <br />
                <span style={{ color: MALACHITE }}>■</span> 绿色柱：样本的经验频率
              </p>
              <p className="viz-note">
                条件「E[X₁] 有限」不是可以省略的细节：换成柯西分布，期望不存在，
                辛钦大数定律的前提就不成立。切换到「柯西（反例）」预设可以看到这一情形。
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}

/** 取中位数（默认视野在期望不存在时以中位数为中心） */
function median(values: number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid]
}
