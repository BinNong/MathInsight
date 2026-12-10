import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import Plot from '../components/Plot'
import type { Data, PlotRelayoutEvent } from 'plotly.js'
import {
  probabilityApi,
  CLTSimulateRequest,
  CLTResultData,
  DistributionType,
  DistributionPreset,
  DistributionResultData,
} from '../services/api'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import { useShareState } from '../lib/shareState'
import CollapsibleSection from '../components/CollapsibleSection'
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
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'

const DISTRIBUTION_OPTIONS: { key: DistributionType; label: string }[] = [
  { key: 'bernoulli', label: '伯努利分布' },
  { key: 'uniform_discrete', label: '离散均匀分布' },
  { key: 'uniform_continuous', label: '连续均匀分布' },
  { key: 'exponential', label: '指数分布' },
  { key: 'normal', label: '正态分布' },
  { key: 'poisson', label: '泊松分布' },
  { key: 'binomial', label: '二项分布' },
]

const DEFAULT_PRESETS: Record<DistributionType, Record<string, number>> = {
  bernoulli: { p: 0.5 },
  binomial: { n: 20, p: 0.5 },
  poisson: { lam: 3 },
  uniform_discrete: { min_val: 1, max_val: 6 },
  uniform_continuous: { a: 0, b: 1 },
  exponential: { lam: 1 },
  normal: { mu: 0, sigma: 1 },
}

/** 后端一次模拟允许的最大样本总量 */
const MAX_TOTAL_SAMPLES = 2_000_000

/** 直方图分箱数，与后端 numpy.histogram 保持一致 */
const BIN_COUNT = 30

/** 走完一遍动画的基准时长（毫秒），实际时长按重复次数缩放、再除以速度 */
const ANIMATION_BASE_MS = 9000

/**
 * 正态性判定的阈值。
 *
 * 用偏度 γ₁ 与超额峰度 γ₂（正态分布两者都为 0）衡量"离正态有多远"，
 * 分两个尺度：
 * - 幅度阈值 SHAPE_OK_LIMIT：偏离小于它，看起来就与正态难分；
 * - 标准误阈值：把偏离换算成"几个标准误"，判断这个偏离在统计上是否站得住
 *   （样本少时不会因为估计噪声而误判，离散总体也不会被自身的不连续性放大）。
 * 不用 KS 距离，是因为离散总体（伯努利、二项）的样本均值落在格点上，
 * KS 距离会被这种不连续性放大，误判成"不服从正态"。
 */
const SHAPE_OK_LIMIT = 0.25
const SHAPE_OK_Z_LIMIT = 2
const SHAPE_BAD_LIMIT = 4

/**
 * 预设示例：既有经典情形，也刻意包含反例与退化情形。
 * n=1 时样本均值就是总体本身；偏斜总体在小 n 时明显不服从正态。
 */
interface CLTExample {
  name: string
  description: string
  distribution: DistributionType
  params: Record<string, number>
  sampleSize: number
  numSamples: number
}

/** 一次模拟所用的全部参数 */
interface SimulationConfig {
  distribution: DistributionType
  params: Record<string, number>
  sampleSize: number
  numSamples: number
}

const EXAMPLES: CLTExample[] = [
  {
    name: '经典：伯努利 n=30',
    description: '离散总体，n=30 时已经接近钟形',
    distribution: 'bernoulli',
    params: { p: 0.5 },
    sampleSize: 30,
    numSamples: 2000,
  },
  {
    name: '经典：均匀 n=30',
    description: '对称连续总体，收敛最快的一类',
    distribution: 'uniform_continuous',
    params: { a: 0, b: 1 },
    sampleSize: 30,
    numSamples: 2000,
  },
  {
    name: '反例：n=1 伯努利',
    description: '每组只抽 1 个数，样本均值分布就是原分布，绝不是正态',
    distribution: 'bernoulli',
    params: { p: 0.5 },
    sampleSize: 1,
    numSamples: 2000,
  },
  {
    name: '反例：指数 λ=0.5，n=3',
    description: '总体强偏斜，小样本时样本均值仍明显右偏',
    distribution: 'exponential',
    params: { lam: 0.5 },
    sampleSize: 3,
    numSamples: 2000,
  },
  {
    name: '长尾：指数 λ=0.2，n=10',
    description: '尾部远厚于正态，样本均值收敛明显更慢',
    distribution: 'exponential',
    params: { lam: 0.2 },
    sampleSize: 10,
    numSamples: 2000,
  },
  {
    name: '大样本：指数 λ=0.5，n=100',
    description: '同一个偏斜总体，n 提到 100 才真正接近正态',
    distribution: 'exponential',
    params: { lam: 0.5 },
    sampleSize: 100,
    numSamples: 2000,
  },
  {
    name: '对照：正态总体 n=5',
    description: '总体本身是正态，任意 n 下样本均值都服从正态',
    distribution: 'normal',
    params: { mu: 0, sigma: 1 },
    sampleSize: 5,
    numSamples: 2000,
  },
]

/** 把色板常量转成半透明填充色，避免在页面里另写十六进制色值 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** 分位数（arr 需已升序排序） */
function quantile(sorted: number[], q: number): number {
  if (sorted.length === 0) return Number.NaN
  const pos = (sorted.length - 1) * q
  const base = Math.floor(pos)
  const rest = pos - base
  const next = sorted[base + 1]
  return next !== undefined ? sorted[base] + rest * (next - sorted[base]) : sorted[base]
}

/** 已排序数组中小于 k 的元素个数（二分） */
function countBelow(list: number[], k: number): number {
  let lo = 0
  let hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (list[mid] < k) lo = mid + 1
    else hi = mid
  }
  return lo
}

export default function CentralLimitTheorem() {
  // 分享状态：分布类型、样本量与抽样次数编码进 URL，复制链接即可复现这张直方图。
  // 分布参数不进链接：不同分布的参数集不同，坏链接容易拼出无效组合。
  const { initial: shared, publish: publishShare } = useShareState({
    dist: 'bernoulli',
    n: 30,
    m: 2000,
  })
  const sharedDist: DistributionType = (
    Object.keys(DEFAULT_PRESETS) as DistributionType[]
  ).includes(shared.dist as DistributionType)
    ? (shared.dist as DistributionType)
    : 'bernoulli'
  const [distribution, setDistribution] = useState<DistributionType>(sharedDist)
  const [params, setParams] = useState<Record<string, number>>(() => ({
    ...DEFAULT_PRESETS[sharedDist],
  }))
  const [sampleSize, setSampleSize] = useState(() =>
    Math.round(Math.min(10000, Math.max(1, shared.n)))
  )
  const [numSamples, setNumSamples] = useState(() =>
    Math.round(Math.min(50000, Math.max(100, shared.m)))
  )
  const [animationSpeed, setAnimationSpeed] = useState(1)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({ dist: distribution, n: sampleSize, m: numSamples })
  }, [distribution, sampleSize, numSamples, publishShare])
  const [presets, setPresets] = useState<DistributionPreset[]>([])

  const [data, setData] = useState<CLTResultData | null>(null)
  const [population, setPopulation] = useState<DistributionResultData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 动画状态：进度 0→1 决定已完成多少次重复抽样
  const [progress, setProgress] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const progressRef = useRef(0)

  // 用户当前的缩放 / 平移视图：重渲染与重新取数都保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  const requestIdRef = useRef(0)

  // 加载分布预设
  useEffect(() => {
    probabilityApi
      .getDistributionPresets()
      .then((response) => {
        if (response.success && response.data?.distributions) {
          setPresets(response.data.distributions)
        }
      })
      .catch(() => {
        // 预设拉取失败不影响主实验，参数仍可手动调整
      })
  }, [])

  // 总体分布：与当前基础分布、参数同步，供右侧说明栏对照。
  // 参数用滑块拖动时会连续变化，这里防抖后再请求，避免频繁打后端。
  const populationTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (populationTimerRef.current) clearTimeout(populationTimerRef.current)
    populationTimerRef.current = setTimeout(async () => {
      try {
        const response = await probabilityApi.simulateDistribution({
          distribution,
          params,
          sample_size: 2000,
          seed: 7,
        })
        if (response.success) setPopulation(response.data)
      } catch {
        setPopulation(null)
      }
    }, 400)
    return () => {
      if (populationTimerRef.current) clearTimeout(populationTimerRef.current)
    }
  }, [distribution, params])

  // 换题目（分布 / 参数 / 样本量）时回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [distribution, params, sampleSize, numSamples])

  const handleDistributionChange = (key: DistributionType) => {
    setDistribution(key)
    setParams({ ...DEFAULT_PRESETS[key] })
  }

  const updateParam = (key: string, value: number) => {
    setParams((prev) => ({ ...prev, [key]: value }))
  }

  const startSimulation = useCallback(
    async (overrides?: Partial<SimulationConfig>) => {
      const config: SimulationConfig = {
        distribution: overrides?.distribution ?? distribution,
        params: overrides?.params ?? params,
        sampleSize: overrides?.sampleSize ?? sampleSize,
        numSamples: overrides?.numSamples ?? numSamples,
      }
      const requestId = ++requestIdRef.current
      if (config.sampleSize * config.numSamples > MAX_TOTAL_SAMPLES) {
        setError(
          `样本容量 × 重复次数不能超过 ${MAX_TOTAL_SAMPLES.toLocaleString('en-US')}，请调小其中一项`
        )
        return
      }
      setData(null)
      setLoading(true)
      setError(null)
      progressRef.current = 0
      setProgress(0)
      setIsPlaying(false)

      try {
        const request: CLTSimulateRequest = {
          distribution: config.distribution,
          params: config.params,
          sample_size: config.sampleSize,
          num_samples: config.numSamples,
        }

        const response = await probabilityApi.simulateCLT(request)
        if (requestId !== requestIdRef.current) return

        if (response.success) {
          setData(response.data)
          // 拿到数据后自动播放一遍：直方图随重复抽样一根根长出来
          setIsPlaying(true)
        } else {
          setError(response.error || '模拟失败')
        }
      } catch {
        if (requestId === requestIdRef.current) setError('无法连接到服务器')
      } finally {
        if (requestId === requestIdRef.current) setLoading(false)
      }
    },
    [distribution, params, sampleSize, numSamples]
  )

  // 打开页面就先跑一次：其它实验页都是自动出图，这里不留空白的主图区
  useEffect(() => {
    void startSimulation()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 动画：按时间推进进度，requestAnimationFrame 驱动
  useEffect(() => {
    if (!isPlaying || !data) return undefined
    let frame = 0
    let last: number | null = null
    const total = Math.max(1, data.sample_means.length)
    const duration =
      Math.min(30000, Math.max(4000, (ANIMATION_BASE_MS * total) / 2000)) / animationSpeed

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
  }, [isPlaying, animationSpeed, data])

  useEffect(() => {
    return () => {
      requestIdRef.current += 1
    }
  }, [])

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

  /** 手动定位：拖动滑块停在任意一次重复抽样的位置 */
  const seek = (value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }

  const reset = () => {
    requestIdRef.current += 1
    setLoading(false)
    setError(null)
    setData(null)
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }

  /** 套用预设示例：改参数并立刻跑一遍，让示例自己说明问题 */
  const applyExample = (example: CLTExample) => {
    const config: SimulationConfig = {
      distribution: example.distribution,
      params: { ...example.params },
      sampleSize: example.sampleSize,
      numSamples: example.numSamples,
    }
    setDistribution(config.distribution)
    setParams(config.params)
    setSampleSize(config.sampleSize)
    setNumSamples(config.numSamples)
    void startSimulation(config)
  }

  const totalMeans = data ? data.sample_means.length : 0
  const revealedCount = data ? Math.min(totalMeans, Math.round(progress * totalMeans)) : 0

  /**
   * 分箱：按完整数据的取值范围固定分箱，动画过程中柱子不会跳动。
   * 每个分箱记录落在其中的样本序号（升序），已完成的次数用二分查出。
   */
  const bins = useMemo(() => {
    if (!data || data.sample_means.length === 0) return null
    const means = data.sample_means
    let min = Infinity
    let max = -Infinity
    for (const v of means) {
      if (v < min) min = v
      if (v > max) max = v
    }
    const span = max - min
    const width = span > 1e-12 ? span / BIN_COUNT : 1
    const indexLists: number[][] = Array.from({ length: BIN_COUNT }, () => [])
    for (let i = 0; i < means.length; i++) {
      let b = span > 1e-12 ? Math.floor((means[i] - min) / width) : 0
      if (b < 0) b = 0
      if (b >= BIN_COUNT) b = BIN_COUNT - 1
      indexLists[b].push(i)
    }
    const edges: number[] = []
    const centers: number[] = []
    for (let b = 0; b < BIN_COUNT; b++) {
      edges.push(min + b * width)
      centers.push(min + (b + 0.5) * width)
    }
    return { min, max, span, width, edges, centers, indexLists }
  }, [data])

  /** 各分箱已完成的样本个数 */
  const revealedCounts = useMemo(() => {
    if (!bins) return null
    return bins.indexLists.map((list) => countBelow(list, revealedCount))
  }, [bins, revealedCount])

  /**
   * 已完成部分的统计量：均值、标准差、偏度 γ₁、超额峰度 γ₂。
   * γ₂ = m₄/m₂² − 3，正态分布为 0；离散总体的样本均值偏度小但峰度明显偏低。
   */
  const stats = useMemo(() => {
    if (!data || revealedCount === 0) return null
    const means = data.sample_means
    let sum = 0
    for (let i = 0; i < revealedCount; i++) sum += means[i]
    const mean = sum / revealedCount
    let m2 = 0
    let m3 = 0
    let m4 = 0
    for (let i = 0; i < revealedCount; i++) {
      const d = means[i] - mean
      const d2 = d * d
      m2 += d2
      m3 += d2 * d
      m4 += d2 * d2
    }
    m2 /= revealedCount
    m3 /= revealedCount
    m4 /= revealedCount
    const std = Math.sqrt(m2)
    const skew = m2 > 1e-24 ? m3 / Math.pow(m2, 1.5) : 0
    const excess = m2 > 1e-24 ? m4 / (m2 * m2) - 3 : 0
    // 正态样本下这两个统计量的标准误约为 sqrt(6/k)、sqrt(24/k)，
    // 除掉标准误后得到"偏离正态多少个标准误"，可与样本量无关地比较。
    // 已完成的样本还没有离散度时（m₂≈0）标准误无从谈起，留给判定环节处理。
    const spread = m2 > 1e-24
    const skewZ = spread ? skew / Math.sqrt(6 / revealedCount) : 0
    const excessZ = spread ? excess / Math.sqrt(24 / revealedCount) : 0
    return {
      mean,
      std,
      skew,
      excess,
      skewZ,
      excessZ,
      spread,
      count: revealedCount,
    }
  }, [data, revealedCount])

  const theoreticalMean = data ? data.theoretical.mean : 0
  const theoreticalStd = data ? Math.sqrt(Math.max(0, data.theoretical.variance)) : 0
  const standardError = data ? data.normal_curve.std : 0

  /**
   * 默认视野：只看样本均值集中的那块区域。
   * 用分位数而不是极值，避免个别远离总体的样本把画面撑开。
   */
  const defaultView = useMemo((): { x: [number, number] } | undefined => {
    if (!data || !bins) return undefined
    const sorted = data.sample_means.slice().sort((a, b) => a - b)
    const qLow = quantile(sorted, 0.002)
    const qHigh = quantile(sorted, 0.998)
    // 带上 ±3.2 个标准误，保证理论正态曲线的核心部分始终在画面里
    const band = standardError > 0 ? 3.2 * standardError : 0
    const xLo = Math.min(qLow, theoreticalMean - band)
    const xHi = Math.max(qHigh, theoreticalMean + band)
    const margin = (xHi - xLo) * 0.08 || 0.5
    return { x: [xLo - margin, xHi + margin] }
  }, [data, bins, standardError, theoreticalMean])

  /** 纵轴上限按完整数据定，动画过程中刻度不跳动 */
  const defaultYRange = useMemo((): [number, number] | undefined => {
    if (!data || !bins) return undefined
    const total = Math.max(1, data.sample_means.length)
    let peak = 0
    for (const list of bins.indexLists) {
      const density = list.length / total / bins.width
      if (density > peak) peak = density
    }
    for (const y of data.normal_curve.y) {
      if (y > peak) peak = y
    }
    return [0, peak > 0 ? peak * 1.18 : 1]
  }, [data, bins])

  /** 样本均值直方图：柱子随完成的重复次数逐根长高 */
  const buildMeansHistogram = (): Partial<Data> | null => {
    if (!data || !bins || !revealedCounts) return null
    const total = Math.max(1, data.sample_means.length)
    const counts = revealedCounts
    const y = counts.map((c) => c / total / bins.width)
    const customdata = bins.edges.map((left, b) => [left, left + bins.width, counts[b]])
    return {
      x: bins.centers,
      y,
      type: 'bar',
      name: '样本均值分布',
      width: bins.width * 0.94,
      marker: { color: CINNABAR },
      opacity: 0.86,
      customdata,
      hovertemplate:
        '区间 [%{customdata[0]:.4g}, %{customdata[1]:.4g})<br>已完成 %{customdata[2]} 次' +
        '<br>频率密度 %{y:.4g}<extra></extra>',
    }
  }

  /** 理论正态曲线 N(μ, σ²/n)：动画一开始就在，作为柱子要追上的目标 */
  const buildNormalCurve = (): Partial<Data> | null => {
    if (!data) return null
    return {
      x: data.normal_curve.x,
      y: data.normal_curve.y,
      type: 'scatter',
      mode: 'lines',
      name: '理论正态近似 N(μ, σ²/n)',
      line: { color: INDIGO, width: 2 },
      hoverinfo: 'skip',
    }
  }

  const plotData = [buildMeansHistogram(), buildNormalCurve()].filter(Boolean) as Partial<Data>[]

  /** 图上标注：把关键量的具体数值写出来 */
  const annotations = useMemo(() => {
    if (!data || !bins) return []
    const items: Record<string, unknown>[] = []

    items.push({
      ...labelStyle(CINNABAR, {
        xref: 'paper',
        yref: 'paper',
        x: 0.01,
        y: 0.99,
        xanchor: 'left',
        yanchor: 'top',
      }),
      text: '样本均值直方图（随重复抽样逐根长出）',
    })

    items.push({
      ...labelStyle(INK_3, {
        xref: 'paper',
        yref: 'paper',
        x: 0.01,
        y: 0.9,
        xanchor: 'left',
        yanchor: 'top',
      }),
      text: `n = ${data.sample_size} · 已完成 ${revealedCount} / ${totalMeans} 次`,
    })

    items.push({
      ...labelStyle(INDIGO, {
        xref: 'paper',
        yref: 'paper',
        x: 0.99,
        y: 0.99,
        xanchor: 'right',
        yanchor: 'top',
      }),
      text: '理论正态曲线 N(μ, σ²/n)',
    })

    if (stats) {
      items.push({
        ...labelStyle(PURPLE, {
          xref: 'x',
          yref: 'paper',
          x: stats.mean,
          y: 0.76,
          xshift: 8,
          xanchor: 'left',
          yanchor: 'middle',
        }),
        text: `经验均值 x̄ = ${fmt(stats.mean, 4)}`,
      })
      items.push({
        ...labelStyle(AZURITE, {
          xref: 'x',
          yref: 'paper',
          x: theoreticalMean,
          y: 0.76,
          xshift: -8,
          xanchor: 'right',
          yanchor: 'middle',
        }),
        text: `理论均值 μ = ${fmt(theoreticalMean, 4)}`,
      })
    }

    if (standardError > 0) {
      items.push({
        ...labelStyle(GAMBOGE, {
          xref: 'x',
          yref: 'paper',
          x: theoreticalMean + standardError,
          y: 0.58,
          xanchor: 'right',
          yanchor: 'middle',
        }),
        text: `μ ± σ/√n = ±${fmt(standardError, 4)}`,
      })
    }

    return items
  }, [data, bins, stats, revealedCount, totalMeans, theoreticalMean, standardError])

  /** 图上的参考线与理论区间 */
  const shapes = useMemo(() => {
    if (!data) return []
    const items: Record<string, unknown>[] = []
    if (standardError > 0) {
      items.push({
        type: 'rect',
        xref: 'x',
        yref: 'paper',
        x0: theoreticalMean - standardError,
        x1: theoreticalMean + standardError,
        y0: 0,
        y1: 1,
        fillcolor: withAlpha(GAMBOGE, 0.12),
        line: { width: 0 },
        layer: 'below',
      })
      items.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: theoreticalMean - standardError,
        x1: theoreticalMean - standardError,
        y0: 0,
        y1: 1,
        line: { color: GAMBOGE, width: 1, dash: 'dot' },
      })
      items.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: theoreticalMean + standardError,
        x1: theoreticalMean + standardError,
        y0: 0,
        y1: 1,
        line: { color: GAMBOGE, width: 1, dash: 'dot' },
      })
    }
    items.push({
      type: 'line',
      xref: 'x',
      yref: 'paper',
      x0: theoreticalMean,
      x1: theoreticalMean,
      y0: 0,
      y1: 1,
      line: { color: AZURITE, width: 1.5, dash: 'dash' },
    })
    if (stats) {
      items.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: stats.mean,
        x1: stats.mean,
        y0: 0,
        y1: 1,
        line: { color: PURPLE, width: 1.5, dash: 'dash' },
      })
    }
    return items
  }, [data, stats, theoreticalMean, standardError])

  const layout = useMemo(
    () => ({
      autosize: true,
      margin: { t: 34, r: 28, b: 46, l: 58 },
      showlegend: false,
      hovermode: 'closest',
      uirevision: `clt-${distribution}-${sampleSize}-${JSON.stringify(params)}`,
      xaxis: axisWithView(
        { title: '样本均值 X̄', zeroline: true, showspikes: false },
        viewRange?.x ?? defaultView?.x
      ),
      yaxis: axisWithView(
        { title: '频率密度', zeroline: true, showspikes: false },
        viewRange?.y ?? defaultYRange
      ),
      shapes,
      annotations,
    }),
    [distribution, sampleSize, params, viewRange, defaultView, defaultYRange, shapes, annotations]
  )

  /**
   * 结论判定：全部由数据算出，不写死。
   * 偏度 γ₁ 与超额峰度 γ₂ 都以 0 为正态的基准，任一偏离过大就不是正态。
   */
  const verdict = useMemo(() => {
    if (!stats) return null
    // 两个尺度一起看：
    //  rawDev —— 偏离的"幅度"，回答"看起来像不像正态"；
    //  zDev   —— 换算成标准误个数，回答"这个偏离是不是真的"（样本少时不误判，
    //            离散总体也不会被自身的不连续性放大）。
    const rawDev = Math.max(Math.abs(stats.skew), Math.abs(stats.excess))
    const zDev = Math.max(Math.abs(stats.skewZ), Math.abs(stats.excessZ))
    let level: 'ok' | 'warn' | 'bad'
    let text: string
    if (theoreticalStd === 0) {
      // 总体没有变异，样本均值恒等于常数：是退化分布，不是正态
      level = 'bad'
      text = '总体无变异（σ = 0），样本均值恒为常数，不是正态分布'
    } else if (!stats.spread) {
      // 已完成的样本恰好都相同：还看不出形状
      level = 'warn'
      text = `已完成 ${stats.count} 次，但样本还没有离散度，看不出形状`
    } else if (stats.count < 30) {
      level = 'warn'
      text = `已完成 ${stats.count} 次，样本太少，还看不出形状`
    } else if (zDev > SHAPE_BAD_LIMIT && rawDev > SHAPE_OK_LIMIT) {
      // 幅度够大、且这个幅度在统计上站得住，才敢说"明显不是正态"
      level = 'bad'
      text = `明显偏离正态（偏度 ${fmt(stats.skew, 2)}，超额峰度 ${fmt(stats.excess, 2)}）`
    } else if (rawDev <= SHAPE_OK_LIMIT && zDev <= SHAPE_OK_Z_LIMIT) {
      level = 'ok'
      text = `接近正态（偏度 ${fmt(stats.skew, 2)}，超额峰度 ${fmt(stats.excess, 2)}）`
    } else {
      level = 'warn'
      text = `已有钟形但仍偏斜（偏度 ${fmt(stats.skew, 2)}，超额峰度 ${fmt(stats.excess, 2)}）`
    }
    return { level, text, deviation: zDev, rawDev }
  }, [stats, theoreticalStd])

  // 渲染参数输入
  const renderParamInputs = () => {
    const preset = presets.find((p) => p.id === distribution)
    if (!preset) return null

    return Object.entries(preset.params).map(([key, config]) => (
      <div className="form-group" key={key}>
        <label>{config.label}</label>
        <input
          type="number"
          min={config.min}
          max={config.max}
          step={config.step}
          value={params[key] ?? config.default}
          onChange={(e) => updateParam(key, parseFloat(e.target.value) || 0)}
        />
        <div className="slider-container">
          <input
            type="range"
            min={config.min}
            max={config.max}
            step={config.step}
            value={params[key] ?? config.default}
            onChange={(e) => updateParam(key, parseFloat(e.target.value))}
            style={{ flex: 1 }}
          />
          <span className="slider-value">
            {(params[key] ?? config.default).toFixed(config.step < 1 ? 2 : 0)}
          </span>
        </div>
      </div>
    ))
  }

  const currentPreset = presets.find((p) => p.id === distribution)

  /** 实时读数条：把中心极限定理的结论写成当前的具体数值 */
  const renderReadout = () => {
    if (!data) return null
    const k = revealedCount
    const hasStats = stats !== null

    const meanError = hasStats ? Math.abs(stats.mean - theoreticalMean) : Number.NaN
    // k 个样本均值的平均，其标准差是 σ/√(nk)，据此给 3σ 容差
    const meanTolerance = 3 * (standardError / Math.sqrt(Math.max(1, k)))
    const meanOk = hasStats && meanError <= meanTolerance

    const stdRelError =
      hasStats && standardError > 0 ? Math.abs(stats.std - standardError) / standardError : 0
    // 样本标准差自身的标准误差约为 σ/√(2k)
    const stdTolerance = standardError > 0 ? 3 / Math.sqrt(2 * Math.max(1, k)) : 0
    const stdOk = hasStats && standardError > 0 && stdRelError <= stdTolerance

    const verdictClass =
      verdict === null ? '' : verdict.level === 'ok' ? 'ok' : verdict.level === 'bad' ? 'bad' : ''

    // 统计量还没算出来时不标 ✓ / ✗，免得给出假的判定
    const meanCellClass = hasStats
      ? 'viz-readout-cell ' + (meanOk ? 'ok' : 'bad')
      : 'viz-readout-cell'
    const stdCellClass = hasStats
      ? 'viz-readout-cell ' + (stdOk ? 'ok' : 'bad')
      : 'viz-readout-cell'

    return (
      <div className="viz-readout" aria-label="样本均值分布的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">样本均值的抽样分布</span>
          <span className="viz-readout-formula">(X̄ − μ)/(σ/√n) → N(0,1)</span>
        </div>

        <span className="viz-readout-side" style={{ color: INK_2 }}>
          抽样
        </span>
        <span className="viz-readout-cell">
          n = <b>{data.sample_size}</b>（每样本容量）
        </span>
        <span className="viz-readout-cell">
          已完成 <b>{k}</b> / {totalMeans} 次
        </span>
        <span className="viz-readout-cell">
          偏度 γ₁ = <b>{hasStats ? fmt(stats.skew, 3) : '—'}</b>
        </span>

        <span className="viz-readout-side" style={{ color: PURPLE }}>
          均值
        </span>
        <span className="viz-readout-cell">
          经验 x̄ = <b>{hasStats ? fmt(stats.mean, 4) : '—'}</b>
        </span>
        <span className="viz-readout-cell">
          理论 μ = <b>{fmt(theoreticalMean, 4)}</b>
        </span>
        <span className={meanCellClass}>
          |x̄ − μ| = <b>{hasStats ? fmt(meanError, 4) : '—'}</b> {meanOk ? '≤' : '>'} 3σ/√(nk) ={' '}
          {fmt(meanTolerance, 4)} {meanOk ? '✓' : '✗'}
        </span>

        <span className="viz-readout-side" style={{ color: PURPLE }}>
          标准差
        </span>
        <span className="viz-readout-cell">
          经验 s = <b>{hasStats ? fmt(stats.std, 4) : '—'}</b>
        </span>
        <span className="viz-readout-cell">
          理论 σ/√n = <b>{fmt(standardError, 4)}</b>
        </span>
        <span className={stdCellClass}>
          相对偏差 <b>{hasStats ? fmt(stdRelError * 100, 1) : '—'}%</b> {stdOk ? '≤' : '>'}{' '}
          {fmt(stdTolerance * 100, 1)}%（3 个标准误） {stdOk ? '✓' : '✗'}
        </span>

        <span className="viz-readout-side" style={{ color: INK_2 }}>
          正态性
        </span>
        <span className="viz-readout-cell">
          超额峰度 γ₂ = <b>{hasStats ? fmt(stats.excess, 3) : '—'}</b>
        </span>
        <span className="viz-readout-cell">
          偏离幅度 <b>{verdict ? fmt(verdict.rawDev, 2) : '—'}</b>（
          {verdict ? fmt(verdict.deviation, 1) : '—'} 个标准误）
        </span>
        <span className={'viz-readout-cell ' + verdictClass}>
          {verdict ? verdict.text : '尚未开始抽样'}
        </span>
      </div>
    )
  }

  /** 总体分布直方图：说明栏里的对照图 */
  const buildPopulationTrace = (): Partial<Data> | null => {
    if (!population) return null
    return {
      x: population.histogram.x,
      y: population.histogram.y,
      type: 'bar',
      name: '总体分布',
      marker: { color: MALACHITE },
      opacity: 0.85,
    }
  }

  const buildPopulationCurve = (): Partial<Data> | null => {
    if (!population) return null
    return {
      x: population.theoretical_curve.x,
      y: population.theoretical_curve.y,
      type: 'scatter',
      // 离散分布的曲线是概率质量函数，加标记点才看得出是"点"而不是连续曲线
      mode: 'lines+markers',
      name: '总体理论曲线',
      line: { color: INDIGO, width: 2 },
      marker: { color: INDIGO, size: 5 },
    }
  }

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/probability"
        backLabel="返回概率论"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '概率论与数理统计', path: '/subject/probability' },
          { label: '中心极限定理' },
        ]}
        title="中心极限定理"
      />

      <VisualizationWorkspace
        visualizationTitle="样本均值的分布"
        controls={
          <ControlPanel
            title="实验参数"
            subtitle="选择基础分布并调整抽样参数"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!data}
                >
                  {isPlaying ? '暂停' : '播放动画'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={!data}
                >
                  重置
                </button>
                <div className="limit-speed-control">
                  <label>动画速度</label>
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
                  <label>抽样进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.002"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={!data}
                  />
                </div>
              </div>
            }
          >
            <fieldset className="experiment-config" style={{ border: 0, minInlineSize: 0 }}>
              <div className="form-section">
                <h4 className="form-section-title">基础分布</h4>
                <select
                  className="form-select"
                  value={distribution}
                  onChange={(e) => handleDistributionChange(e.target.value as DistributionType)}
                >
                  {DISTRIBUTION_OPTIONS.map((opt) => (
                    <option key={opt.key} value={opt.key}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                {currentPreset && (
                  <p
                    className="text-secondary"
                    style={{ fontSize: '0.875rem', marginTop: 'var(--space-2)' }}
                  >
                    {currentPreset.description}
                  </p>
                )}
              </div>

              <div className="form-section">
                <h4 className="form-section-title">分布参数</h4>
                {renderParamInputs()}
              </div>

              <div className="form-section">
                <h4 className="form-section-title">抽样参数</h4>
                <div className="form-group">
                  <label>每样本容量 n</label>
                  <input
                    type="number"
                    min={1}
                    max={10000}
                    step={1}
                    value={sampleSize}
                    onChange={(e) => setSampleSize(parseInt(e.target.value) || 1)}
                  />
                  <div className="slider-container">
                    <input
                      type="range"
                      min={1}
                      max={200}
                      step={1}
                      value={sampleSize}
                      onChange={(e) => setSampleSize(parseInt(e.target.value))}
                      style={{ flex: 1 }}
                    />
                    <span className="slider-value">{sampleSize}</span>
                  </div>
                </div>

                <div className="form-group">
                  <label>重复抽样次数</label>
                  <input
                    type="number"
                    min={100}
                    max={50000}
                    step={100}
                    value={numSamples}
                    onChange={(e) => setNumSamples(parseInt(e.target.value) || 100)}
                  />
                  <div className="slider-container">
                    <input
                      type="range"
                      min={500}
                      max={10000}
                      step={500}
                      value={numSamples}
                      onChange={(e) => setNumSamples(parseInt(e.target.value))}
                      style={{ flex: 1 }}
                    />
                    <span className="slider-value">{numSamples}</span>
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
                        (distribution === example.distribution &&
                        sampleSize === example.sampleSize &&
                        JSON.stringify(params) === JSON.stringify(example.params)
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
            </fieldset>

            <div className="button-stack">
              <button
                className="btn btn-primary"
                onClick={() => void startSimulation()}
                disabled={loading}
              >
                {loading ? '计算中...' : data ? '重新模拟' : '开始模拟'}
              </button>
              <button className="btn btn-secondary" onClick={reset}>
                重置并修改参数
              </button>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {error && <ErrorState message={error} />}
            {loading && !data && <LoadingState text="正在模拟..." />}
            <VisualizationCard
              title="样本均值分布"
              subtitle="重复抽样：直方图随样本一次次累积，逼近理论正态曲线"
              rightAction={
                verdict ? (
                  <div className="limit-status-badge-wrapper">
                    <span
                      className={
                        'limit-status-badge ' + (verdict.level === 'ok' ? 'success' : 'warning')
                      }
                    >
                      {verdict.text}
                    </span>
                  </div>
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
              ) : (
                <div className="empty-state h-full">
                  <div className="empty-state-icon">📈</div>
                  <p>点击"开始模拟"运行实验</p>
                </div>
              )}
            </VisualizationCard>
          </>
        }
        infoPanels={
          <>
            <CollapsibleSection title="总体分布" defaultExpanded={true}>
              {population ? (
                <div style={{ position: 'relative', height: '240px' }}>
                  <Plot
                    data={
                      [buildPopulationTrace(), buildPopulationCurve()].filter(
                        Boolean
                      ) as unknown as PlotParams['data']
                    }
                    layout={
                      {
                        autosize: true,
                        xaxis: { title: '取值' },
                        yaxis: { title: '概率（密度）' },
                        showlegend: false,
                        margin: { t: 20, r: 20, b: 40, l: 50 },
                      } as unknown as PlotParams['layout']
                    }
                    config={{ responsive: true, displayModeBar: false }}
                    style={{ width: '100%', height: '100%' }}
                  />
                  <p
                    style={{
                      fontSize: '0.8125rem',
                      marginTop: 8,
                      color: INK,
                      lineHeight: 1.7,
                    }}
                  >
                    总体均值 μ = {fmt(population.theoretical.mean, 4)}，标准差 σ ={' '}
                    {fmt(Math.sqrt(Math.max(0, population.theoretical.variance)), 4)}
                    。这是总体本身的形状；主图画的是样本均值的分布，两者之差正是中心极限定理要说明的事。
                  </p>
                </div>
              ) : (
                <div className="empty-state">总体分布暂不可用</div>
              )}
            </CollapsibleSection>

            {data && (
              <CollapsibleSection title="统计量" defaultExpanded={true}>
                <div className="info-grid">
                  <div className="info-item">
                    <span>已完成重复次数</span>
                    <span>
                      {revealedCount} / {totalMeans}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>每样本容量 n</span>
                    <span>{data.sample_size}</span>
                  </div>
                  <div className="info-item">
                    <span>样本均值分布的均值</span>
                    <span>{stats ? fmt(stats.mean, 4) : '—'}</span>
                  </div>
                  <div className="info-item">
                    <span>样本均值分布的标准差</span>
                    <span>{stats ? fmt(stats.std, 4) : '—'}</span>
                  </div>
                  <div className="info-item">
                    <span>理论均值 μ</span>
                    <span>{fmt(theoreticalMean, 4)}</span>
                  </div>
                  <div className="info-item">
                    <span>理论标准差 σ/√n</span>
                    <span>{fmt(standardError, 4)}</span>
                  </div>
                  <div className="info-item">
                    <span>总体标准差 σ</span>
                    <span>{fmt(theoreticalStd, 4)}</span>
                  </div>
                  <div className="info-item">
                    <span>偏度 γ₁</span>
                    <span>{stats ? fmt(stats.skew, 3) : '—'}</span>
                  </div>
                  <div className="info-item">
                    <span>超额峰度 γ₂</span>
                    <span>{stats ? fmt(stats.excess, 3) : '—'}</span>
                  </div>
                </div>
                {verdict && verdict.level === 'bad' && (
                  <p className="viz-note">
                    {data.sample_size === 1
                      ? 'n = 1 时每次抽样只取一个数，样本均值的分布就是总体分布本身。总体不是正态时，它当然也不是正态——定理里的"n 足够大"缺一不可。'
                      : '样本均值的分布与正态的差别仍然明显：要么总体偏斜得太厉害，要么 n 还太小。加大 n 或换一个对称的总体再看看。'}
                  </p>
                )}
                {verdict && verdict.level === 'warn' && (
                  <p className="viz-note">
                    目前的结论还不稳定：完成的重复次数太少，样本均值分布的形状仍在跳动。继续播放动画，看它是否稳定下来。
                  </p>
                )}
              </CollapsibleSection>
            )}

            <CollapsibleSection title="中心极限定理说明" defaultExpanded={false}>
              <p style={{ fontSize: '0.875rem', lineHeight: 1.6 }}>
                <strong>中心极限定理（CLT）</strong>指出：无论总体服从什么分布，当样本容量
                <em>n</em> 足够大时，样本均值的分布将近似服从正态分布
                <code>N(μ, σ²/n)</code>。
                <br />
                <br />
                调整"每样本容量"和"重复抽样次数"，观察直方图如何一根根长成钟形。
              </p>
              <p style={{ fontSize: '0.875rem', lineHeight: 1.6 }}>
                注意定理的前提：总体必须有<strong>有限的均值与方差</strong>。左侧的预设示例里，n=1
                的情形说明"总体是什么分布，样本均值就是什么分布"；指数分布这类尾部远厚于正态的总体则收敛得慢得多。
              </p>
              <p className="viz-note">
                真正的重尾分布（如柯西分布）方差不存在，中心极限定理对它根本不适用；本实验可选的分布里没有这一类，
                所以用尾部较厚的指数分布（λ=0.2）来演示"重尾收敛慢"这一现象。
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
