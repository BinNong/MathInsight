import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import Plot from '../components/Plot'
import type { Annotations, Data, DataTitle, Layout, PlotRelayoutEvent } from 'plotly.js'
import {
  probabilityApi,
  DistributionSimulateRequest,
  DistributionResultData,
  DistributionPreset,
  DistributionType,
} from '../services/api'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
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
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { parseJsonParam, useShareState } from '../lib/shareState'

/* ==========================================================================
 * 一、通用小工具
 * ========================================================================== */

/** 调色板里的颜色转成半透明填充色，保证色相只有一个出处 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/**
 * Lanczos 近似：ln Γ(z)。
 * 二项分布的组合数与泊松分布的阶乘都很大，直接求幂会溢出，
 * 先取对数再比较，最后用 exp 还原。
 */
const LANCZOS = [
  0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
  -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
  1.5056327351493116e-7,
]

function logGamma(z: number): number {
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z))
  const zz = z - 1
  let x = LANCZOS[0]
  for (let i = 1; i < LANCZOS.length; i++) x += LANCZOS[i] / (zz + i)
  const t = zz + 7.5
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(x)
}

/* ==========================================================================
 * 二、分布模型：理论分布 + 分箱
 *
 * 说明：后端返回的 theoretical_curve 是在「本次样本的取值范围」上取样的，
 * 离散分布会被截断（例如二项分布只画到样本里出现过的最大命中次数），
 * 退化情形（p = 0 或 1）也会取错位置。这里按分布的数学定义在页面上重新计算
 * 理论概率质量 / 密度，区间取自定义的完整支撑集，柱子和曲线必然对齐。
 * 后端返回的 theoretical（均值、方差）仍作为 μ、σ 的权威来源。
 * ========================================================================== */

type TheoryFn = (x: number) => number

/** 理论概率质量（离散分布）或概率密度（连续分布） */
function buildTheory(distribution: DistributionType, params: Record<string, number>): TheoryFn {
  switch (distribution) {
    case 'bernoulli': {
      const p = params.p ?? 0.5
      return (x) => (Math.round(x) === 1 ? p : 1 - p)
    }
    case 'binomial': {
      const n = Math.max(1, Math.round(params.n ?? 10))
      const p = params.p ?? 0.5
      return (x) => {
        const k = Math.round(x)
        if (k < 0 || k > n) return 0
        if (p <= 0) return k === 0 ? 1 : 0
        if (p >= 1) return k === n ? 1 : 0
        const logC = logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1)
        return Math.exp(logC + k * Math.log(p) + (n - k) * Math.log(1 - p))
      }
    }
    case 'poisson': {
      const lam = Math.max(1e-9, params.lam ?? 1)
      return (x) => {
        const k = Math.round(x)
        if (k < 0) return 0
        return Math.exp(-lam + k * Math.log(lam) - logGamma(k + 1))
      }
    }
    case 'uniform_discrete': {
      const lo = Math.round(params.min_val ?? 1)
      const hi = Math.round(params.max_val ?? 6)
      const p = 1 / Math.max(1, hi - lo + 1)
      return (x) => (Math.round(x) >= lo && Math.round(x) <= hi ? p : 0)
    }
    case 'uniform_continuous': {
      const a = params.a ?? 0
      const b = params.b ?? 1
      const p = 1 / Math.max(1e-12, b - a)
      return (x) => (x >= a && x <= b ? p : 0)
    }
    case 'exponential': {
      const lam = Math.max(1e-9, params.lam ?? 1)
      return (x) => (x >= 0 ? lam * Math.exp(-lam * x) : 0)
    }
    case 'normal': {
      const mu = params.mu ?? 0
      const sigma = Math.max(1e-9, params.sigma ?? 1)
      const peak = 1 / (sigma * Math.sqrt(2 * Math.PI))
      return (x) => {
        const d = x - mu
        return peak * Math.exp(-(d * d) / (2 * sigma * sigma))
      }
    }
    default:
      return () => 0
  }
}

/** 连续分布的分箱数 */
const CONTINUOUS_BINS = 40

interface BinSpec {
  /** 每个箱的中心（离散分布就是整数取值） */
  centers: number[]
  /** 箱边界，长度比 centers 多 1 */
  edges: number[]
  /** 箱宽 */
  width: number
  discrete: boolean
}

function makeDiscreteBins(centers: number[]): BinSpec {
  const last = centers.length > 0 ? centers[centers.length - 1] : 0
  return {
    centers,
    edges: [...centers.map((c) => c - 0.5), last + 0.5],
    width: 1,
    discrete: true,
  }
}

function makeContinuousBins(lo: number, hi: number): BinSpec {
  const safeHi = hi > lo ? hi : lo + 1
  const width = (safeHi - lo) / CONTINUOUS_BINS
  const edges = Array.from({ length: CONTINUOUS_BINS + 1 }, (_, i) => lo + i * width)
  const centers = edges.slice(0, CONTINUOUS_BINS).map((e) => e + width / 2)
  return { centers, edges, width, discrete: false }
}

/** 按分布的完整支撑集分箱；连续分布还要保证样本全部落在箱内 */
function buildBins(
  distribution: DistributionType,
  params: Record<string, number>,
  samples: number[]
): BinSpec {
  let minSample = Infinity
  let maxSample = -Infinity
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]
    if (!Number.isFinite(v)) continue
    if (v < minSample) minSample = v
    if (v > maxSample) maxSample = v
  }
  if (!Number.isFinite(minSample)) {
    minSample = 0
    maxSample = 1
  }

  switch (distribution) {
    case 'bernoulli':
      // 退化情形也要对：伯努利只有 0 与 1 两个取值
      return makeDiscreteBins([0, 1])
    case 'binomial': {
      const n = Math.max(1, Math.round(params.n ?? 10))
      const centers: number[] = []
      for (let k = 0; k <= n; k++) centers.push(k)
      return makeDiscreteBins(centers)
    }
    case 'poisson': {
      const lam = Math.max(1e-9, params.lam ?? 1)
      // 理论支撑集：λ + 5σ 之外几乎不可能出现；再保证样本都装得下
      const tail = Math.ceil(lam + 5 * Math.sqrt(lam))
      const observed = Math.max(0, Math.ceil(maxSample))
      const top = Math.max(tail, observed)
      const centers: number[] = []
      for (let k = 0; k <= top; k++) centers.push(k)
      return makeDiscreteBins(centers)
    }
    case 'uniform_discrete': {
      const lo = Math.round(params.min_val ?? 1)
      const hi = Math.max(lo, Math.round(params.max_val ?? 6))
      const centers: number[] = []
      for (let k = lo; k <= hi; k++) centers.push(k)
      return makeDiscreteBins(centers)
    }
    case 'uniform_continuous': {
      const a = params.a ?? 0
      const b = params.b ?? 1
      return makeContinuousBins(Math.min(a, minSample), Math.max(b, maxSample))
    }
    case 'normal': {
      const mu = params.mu ?? 0
      const sigma = Math.max(1e-9, params.sigma ?? 1)
      const lo = Math.min(mu - 4.5 * sigma, minSample)
      const hi = Math.max(mu + 4.5 * sigma, maxSample)
      return makeContinuousBins(lo, hi)
    }
    case 'exponential': {
      const lam = Math.max(1e-9, params.lam ?? 1)
      // 指数分布的右尾：取到 8/λ（尾巴上的概率已经小于 10⁻⁴）
      const hi = Math.max(maxSample * 1.03, 8 / lam)
      return makeContinuousBins(0, hi)
    }
    default:
      return makeContinuousBins(minSample, maxSample)
  }
}

/** 样本值落在哪个箱 */
function binIndexOf(value: number, spec: BinSpec): number {
  const last = spec.centers.length - 1
  if (last < 0) return 0
  const idx = Math.floor((value - spec.edges[0]) / spec.width)
  return Math.min(last, Math.max(0, idx))
}

/* ==========================================================================
 * 三、预设示例：经典情形 + 退化情形
 * ========================================================================== */

interface DistPreset {
  id: string
  name: string
  description: string
  distribution: DistributionType
  params: Record<string, number>
  sampleSize?: number
  /** 该预设要说明的退化性质 */
  note?: string
}

const PRESETS: DistPreset[] = [
  {
    id: 'binomial-classic',
    name: 'B(20, 0.5)',
    description: '经典：关于 n/2 对称的柱状分布',
    distribution: 'binomial',
    params: { n: 20, p: 0.5 },
  },
  {
    id: 'binomial-to-poisson',
    name: 'B(100, 0.05)',
    description: '退化：n 很大、p 很小，逼近泊松分布',
    distribution: 'binomial',
    params: { n: 100, p: 0.05 },
    note:
      'n = 100、p = 0.05 时 np = 5，试验次数很多而成功概率很小，' +
      '二项分布 B(100, 0.05) 与泊松分布 P(5) 的形状几乎重合——这就是二项分布的泊松近似。',
  },
  {
    id: 'binomial-bernoulli',
    name: 'B(1, 0.5)',
    description: '退化：n = 1 时退化成伯努利分布',
    distribution: 'binomial',
    params: { n: 1, p: 0.5 },
    note:
      'n = 1 时二项分布退化为伯努利分布：X 只可能取 0 或 1，' +
      '两个取值的概率分别是 1 − p 与 p，分布图上只有两根柱子。',
  },
  {
    id: 'poisson-classic',
    name: 'P(4)',
    description: '经典：从 0 开始、右侧递减的整数柱',
    distribution: 'poisson',
    params: { lam: 4 },
  },
  {
    id: 'normal-classic',
    name: 'N(0, 1)',
    description: '经典：钟形曲线，关于 μ 对称',
    distribution: 'normal',
    params: { mu: 0, sigma: 1 },
  },
  {
    id: 'normal-narrow',
    name: 'N(0, 0.05)',
    description: '极端：σ 很小，曲线又高又窄',
    distribution: 'normal',
    params: { mu: 0, sigma: 0.05 },
    note:
      'σ = 0.05 时曲线变得又高又窄：99.7% 的取值都落在 μ ± 3σ = ±0.15 之内。' +
      '这时同样多的样本会挤在极窄的一段横轴上，柱子的抽样波动看起来比 σ = 1 时更明显。',
  },
  {
    id: 'normal-wide',
    name: 'N(0, 10)',
    description: '极端：σ 很大，曲线又矮又宽',
    distribution: 'normal',
    params: { mu: 0, sigma: 10 },
    note:
      'σ = 10 时曲线被压得很矮：绝大部分取值散落在 μ ± 30 之内，' +
      '于是密度峰值只有 N(0, 1) 的十分之一，柱子也跟着变矮。',
  },
  {
    id: 'exponential-classic',
    name: 'Exp(1)',
    description: '经典：从 0 开始指数衰减',
    distribution: 'exponential',
    params: { lam: 1 },
  },
  {
    id: 'exponential-tail',
    name: 'Exp(0.2)',
    description: '退化：λ 很小，尾巴拖得很长',
    distribution: 'exponential',
    params: { lam: 0.2 },
    note:
      'λ = 0.2 时均值与标准差都是 1/λ = 5，分布的右尾被拉到很长：' +
      '虽然 P(X > 20) 只有约 1.8%，但图上仍能看到一条长长的尾巴。' +
      '指数分布只有右尾，左侧在 0 处被截断。',
  },
]

const DIST_NAMES: Record<DistributionType, string> = {
  bernoulli: '伯努利分布',
  binomial: '二项分布',
  poisson: '泊松分布',
  uniform_discrete: '离散均匀分布',
  uniform_continuous: '连续均匀分布',
  exponential: '指数分布',
  normal: '正态分布',
}

const PARAM_LABELS: Record<string, string> = {
  p: '成功概率 p',
  n: '试验次数 n',
  lam: 'λ',
  mu: '均值 μ',
  sigma: '标准差 σ',
  min_val: '最小值',
  max_val: '最大值',
  a: '下限 a',
  b: '上限 b',
}

/**
 * 参数表守卫：只接受「值都是有限数字」的对象。
 * 各分布的键不一样，键是否属于该分布在套用时再判断。
 */
function isNumberValueRecord(value: unknown): value is Record<string, number> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  const keys = Object.keys(record)
  if (keys.length === 0) return false
  return keys.every((key) => typeof record[key] === 'number' && Number.isFinite(record[key]))
}

/** 某个分布的默认参数表（键的顺序与控件里的一致） */
function defaultParamsOf(preset: DistributionPreset): Record<string, number> {
  const defaults: Record<string, number> = {}
  Object.entries(preset.params).forEach(([key, config]) => {
    defaults[key] = config.default
  })
  return defaults
}

/**
 * 把链接里的参数表套到某个分布上：
 * 只取该分布认识的键，并钳制到控件的取值范围内，其余用预设默认值。
 */
function applySharedParams(
  preset: DistributionPreset,
  raw: Record<string, number>
): Record<string, number> {
  const next: Record<string, number> = {}
  Object.entries(preset.params).forEach(([key, config]) => {
    const value = raw[key]
    next[key] =
      typeof value === 'number' && Number.isFinite(value)
        ? Math.min(config.max, Math.max(config.min, value))
        : config.default
  })
  return next
}

/** 参数表是否逐项相同（忽略键的顺序） */
function sameParams(a: Record<string, number>, b: Record<string, number>): boolean {
  const keys = Object.keys(a)
  if (keys.length !== Object.keys(b).length) return false
  return keys.every((key) => Object.prototype.hasOwnProperty.call(b, key) && a[key] === b[key])
}

/** 样本容量钳制到控件允许的范围 */
function clampSampleSize(value: number): number {
  if (!Number.isFinite(value)) return 5000
  return Math.min(50000, Math.max(100, Math.round(value)))
}

/**
 * 从链接里的分享状态还原「分布 + 参数 + 样本量」。
 * 链接里的值优先于后端预设列表；认不出的分布、越界的数值都回退到默认值。
 */
function resolveSharedDistribution(
  list: DistributionPreset[],
  shared: { d: string; size: number; preset: string },
  sharedParams: Record<string, number>
): {
  target: DistributionPreset
  params: Record<string, number>
  sampleSize: number
  activePresetId: string | null
} {
  const sampleSize = clampSampleSize(shared.size)
  const raw = sharedParams
  const hasParams = Object.keys(raw).length > 0

  // 链接里点名的本地预设优先；没点名时按「分布 + 参数完全一致」反查一个
  const named = PRESETS.find((item) => item.id === shared.preset) ?? null
  const matched =
    named ??
    (hasParams
      ? (PRESETS.find((item) => item.distribution === shared.d && sameParams(item.params, raw)) ??
        null)
      : null)

  const wanted = matched ? matched.distribution : shared.d
  const target = list.find((item) => item.id === wanted) ?? list[0]

  // 预设的参数可能超出控件范围（如 σ = 0.05），与预设完全一致时按预设原样还原
  const params =
    matched && (!hasParams || sameParams(matched.params, raw))
      ? { ...matched.params }
      : applySharedParams(target, raw)

  // 预设状态必须与参数一致：参数对不上就不高亮任何示例
  const activePresetId = matched && sameParams(matched.params, params) ? matched.id : null
  return { target, params, sampleSize, activePresetId }
}

/** 一轮「样本长出来」动画的时长（毫秒） */
const ANIMATION_DURATION_MS = 9000

/* ==========================================================================
 * 四、页面
 * ========================================================================== */

export default function ProbabilityDistributions() {
  // 分享状态：分布类型、参数表与样本容量编码进 URL，复制链接即可复现这张图。
  // 默认值就是页面的初始状态（后端预设的第一个分布 + 它的默认参数 + 样本容量 5000），
  // 但它要等预设到位才知道，所以先放在 ref 里，预设回来后再补上。
  const shareDefaultsRef = useRef<{ d: string; p: string; size: number; preset: string }>({
    d: '',
    p: '',
    size: 5000,
    preset: '',
  })
  const { initial: shared, publish: publishShare } = useShareState(shareDefaultsRef.current)
  const sharedParams = useMemo(
    () => parseJsonParam(shared.p, {} as Record<string, number>, isNumberValueRecord),
    [shared.p]
  )
  const [presets, setPresets] = useState<DistributionPreset[]>([])
  const [currentPreset, setCurrentPreset] = useState<DistributionPreset | null>(null)
  const [params, setParams] = useState<Record<string, number>>({})
  const [sampleSize, setSampleSize] = useState(5000)
  /** 当前命中的本地预设（用于高亮与退化提示） */
  const [activePresetId, setActivePresetId] = useState<string | null>(null)

  const [data, setData] = useState<DistributionResultData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const hasInitializedRef = useRef(false)

  // 动画：progress 从 0 走到 1，决定已用样本数 k
  const [progress, setProgress] = useState(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)
  // 用户当前的缩放 / 平移视图
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  const handlePresetChange = useCallback((preset: DistributionPreset) => {
    setCurrentPreset(preset)
    const defaults: Record<string, number> = {}
    Object.entries(preset.params).forEach(([key, config]) => {
      defaults[key] = config.default
    })
    setParams(defaults)
    setActivePresetId(null)
  }, [])

  // 加载分布预设
  useEffect(() => {
    if (hasInitializedRef.current) return
    hasInitializedRef.current = true

    probabilityApi.getDistributionPresets().then((response) => {
      if (response.success && response.data?.distributions) {
        const list = response.data.distributions
        setPresets(list)
        if (list.length > 0 && !currentPreset) {
          // 页面初始状态就是后端预设的第一个：拿它当默认值，默认状态下的链接保持干净
          shareDefaultsRef.current.d = list[0].id
          shareDefaultsRef.current.p = JSON.stringify(defaultParamsOf(list[0]))
          // 链接里的值优先于后端预设：分布、参数、样本容量都以链接为准
          const restored = resolveSharedDistribution(list, shared, sharedParams)
          setCurrentPreset(restored.target)
          setParams(restored.params)
          setSampleSize(restored.sampleSize)
          // 高亮与否由参数决定：参数与某个示例一致才亮它，否则不高亮任何示例
          setActivePresetId(restored.activePresetId)
        }
      }
    })
  }, [currentPreset, shared, sharedParams])

  const updateParam = (key: string, value: number) => {
    setParams((prev) => ({ ...prev, [key]: value }))
  }

  /**
   * 取数。参数可以显式传入，这样换分布、点预设时不会用到旧的状态。
   */
  const generate = useCallback(
    async (target?: {
      distribution: DistributionType
      params: Record<string, number>
      sampleSize: number
    }) => {
      const distribution = target?.distribution ?? currentPreset?.id
      const useParams = target?.params ?? params
      const size = target?.sampleSize ?? sampleSize
      if (!distribution) return

      setLoading(true)
      setError(null)

      try {
        const request: DistributionSimulateRequest = {
          distribution,
          params: useParams,
          sample_size: size,
        }

        const response = await probabilityApi.simulateDistribution(request)

        if (response.success) {
          setData(response.data)
        } else {
          setError(response.error || '模拟失败')
        }
      } catch {
        setError('无法连接到服务器')
      } finally {
        setLoading(false)
      }
    },
    [currentPreset, params, sampleSize]
  )

  // 初始自动生成一次。用 ref 把这件事限定成「只做一次」：
  // 否则请求失败时（data 仍为空、loading 变回 false）这个 effect 会反复重试。
  const autoGeneratedRef = useRef(false)
  useEffect(() => {
    if (!currentPreset || autoGeneratedRef.current) return
    autoGeneratedRef.current = true
    void generate()
  }, [currentPreset, generate])

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    // 预设还没到位时分布与参数都是空的，这时写会把链接里的值抹掉
    if (!currentPreset) return
    publishShare({
      d: currentPreset.id,
      p: JSON.stringify(params),
      size: sampleSize,
      preset: activePresetId ?? '',
    })
  }, [currentPreset, params, sampleSize, activePresetId, publishShare])

  // 换分布 / 换参数时回到自动定标
  const paramsKey = JSON.stringify(params)
  useEffect(() => {
    setViewRange(null)
  }, [currentPreset?.id, paramsKey])

  // 新一批样本到手：动画回到起点（先给最终结果，再让用户按播放看它长出来）
  useEffect(() => {
    progressRef.current = 1
    setProgress(1)
    setIsPlaying(false)
  }, [data])

  // 采样动画：按时间推进 progress，已用样本数 k 随之增加
  useEffect(() => {
    if (!isPlaying) return undefined
    let handle = 0
    let last: number | null = null
    const duration = ANIMATION_DURATION_MS / speed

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
  }, [isPlaying, speed])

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

  /**
   * 分布模型：分箱、理论曲线、每个样本落在哪个箱。
   * 全部由后端返回的 samples 与 params 推出，不依赖当前播放进度。
   */
  const model = useMemo(() => {
    if (!data) return null
    const samples = data.samples ?? []
    const N = samples.length
    if (N === 0) return null

    const usedParams = data.params ?? {}
    const spec = buildBins(data.distribution, usedParams, samples)
    const theory = buildTheory(data.distribution, usedParams)
    const theoryAtCenters = spec.centers.map((c) => theory(c))

    // 理论曲线：连续分布用更细的网格画，曲线才平滑
    let theoryTraceX = spec.centers
    let theoryTraceY = theoryAtCenters
    if (!spec.discrete) {
      const lo = spec.edges[0]
      const hi = spec.edges[spec.edges.length - 1]
      const steps = 240
      const grid: number[] = []
      const values: number[] = []
      for (let i = 0; i <= steps; i++) {
        const x = lo + ((hi - lo) * i) / steps
        grid.push(x)
        values.push(theory(x))
      }
      theoryTraceX = grid
      theoryTraceY = values
    }

    // 每个样本落在哪个箱
    const binOf = new Int32Array(N)
    for (let i = 0; i < N; i++) {
      binOf[i] = binIndexOf(samples[i], spec)
    }

    // 动画的起点：样本太少时柱子抖得厉害，从 kMin 开始更贴近真实效果
    const theoryPeak = theoryAtCenters.reduce((m, v) => Math.max(m, v), 0)
    const maxBinProb = theoryAtCenters.reduce(
      (m, v) => Math.max(m, v * (spec.discrete ? 1 : spec.width)),
      0
    )
    let kMin = Math.max(1, Math.ceil(N * 0.02))
    if (maxBinProb > 0) kMin = Math.max(kMin, Math.ceil(8 / maxBinProb))
    kMin = Math.min(Math.max(kMin, 1), Math.max(1, Math.floor(N / 4)))
    kMin = Math.min(Math.max(kMin, 1), N)

    // 前缀直方图的最高柱：用来把纵轴定在动画全程都不会被切顶的高度
    const counts = new Float64Array(spec.centers.length)
    let maxCount = 0
    let peak = 0
    const norm = spec.discrete ? 1 : 1 / spec.width
    for (let i = 0; i < N; i++) {
      const c = binOf[i]
      counts[c] += 1
      if (counts[c] > maxCount) maxCount = counts[c]
      const k = i + 1
      if (k >= kMin) {
        const value = (maxCount / k) * norm
        if (value > peak) peak = value
      }
    }

    const yMax = Math.max(theoryPeak, peak, 1e-9) * 1.06

    return {
      N,
      spec,
      theoryAtCenters,
      theoryTraceX,
      theoryTraceY,
      binOf,
      kMin,
      yMax,
      theoryPeak,
      samples,
    }
  }, [data])

  /** 当前进度对应的已用样本数 */
  const currentK = useMemo(() => {
    if (!model) return 0
    const { N, kMin } = model
    const k = Math.round(kMin + progress * (N - kMin))
    return Math.min(N, Math.max(kMin, k))
  }, [model, progress])

  /**
   * 前缀样本的直方图与统计量。
   * 向前播放时增量累加，往回拖时从头重算。
   */
  const prefixCacheRef = useRef<{
    k: number
    counts: Float64Array
    sum: number
    sumSq: number
  } | null>(null)

  const prefix = useMemo(() => {
    if (!model) return null
    const { spec, binOf, samples, N } = model
    const k = Math.min(N, Math.max(1, currentK))

    let counts: Float64Array
    let sum = 0
    let sumSq = 0
    const cache = prefixCacheRef.current
    if (cache && cache.k <= k && cache.counts.length === spec.centers.length) {
      counts = Float64Array.from(cache.counts)
      sum = cache.sum
      sumSq = cache.sumSq
      for (let i = cache.k; i < k; i++) {
        const v = samples[i]
        counts[binOf[i]] += 1
        sum += v
        sumSq += v * v
      }
    } else {
      counts = new Float64Array(spec.centers.length)
      for (let i = 0; i < k; i++) {
        const v = samples[i]
        counts[binOf[i]] += 1
        sum += v
        sumSq += v * v
      }
    }
    prefixCacheRef.current = { k, counts, sum, sumSq }

    const norm = spec.discrete ? 1 / k : 1 / (k * spec.width)
    const values = Array.from(counts, (c) => c * norm)

    const mean = sum / k
    const variance = k > 1 ? Math.max(0, (sumSq - k * mean * mean) / (k - 1)) : 0

    return { k, values, mean, variance }
  }, [model, currentK])

  /** 理论值：μ 与 σ 取后端给的理论统计量 */
  const mu = data?.theoretical.mean ?? 0
  const varianceTheory = data?.theoretical.variance ?? 0
  const sigma = Math.sqrt(Math.max(0, varianceTheory))

  /** 样本直方图与理论曲线的偏离：总变差距离 DTV = ½ Σ |p̂ − p| */
  const deviation = useMemo(() => {
    if (!model || !prefix) return null
    const { spec, theoryAtCenters } = model
    let sum = 0
    for (let i = 0; i < spec.centers.length; i++) {
      sum += Math.abs(prefix.values[i] - theoryAtCenters[i]) * (spec.discrete ? 1 : spec.width)
    }
    return sum / 2
  }, [model, prefix])

  /** 判据：样本均值是否落在理论均值的 2 倍标准误之内 */
  const standardError = useMemo(() => {
    if (!model || !prefix || sigma <= 0) return 0
    return sigma / Math.sqrt(Math.max(1, prefix.k))
  }, [model, prefix, sigma])

  const meanGap = model && prefix ? Math.abs(prefix.mean - mu) : 0
  const meanTolerance = 2 * standardError
  const meanOk = model && prefix ? meanGap <= meanTolerance : false

  /**
   * 判据：样本方差是否与理论方差一致。
   * 样本方差 s² 的标准差约为 σ²·√(2/(k−1))，取两倍作为容差。
   */
  const varianceGap = model && prefix ? Math.abs(prefix.variance - varianceTheory) : 0
  const varianceTolerance =
    model && prefix && prefix.k > 1 ? 2 * varianceTheory * Math.sqrt(2 / (prefix.k - 1)) : null
  const varianceOk =
    model && prefix && varianceTolerance !== null ? varianceGap <= varianceTolerance : null

  /** 总变差距离的判据阈值：小于它就算「贴得住」 */
  const FIT_THRESHOLD = 0.05
  const fitOk = deviation !== null && deviation <= FIT_THRESHOLD

  /** 参数是否已经改动但还没重新取数 */
  const paramsDirty = useMemo(() => {
    if (!data) return false
    const used = data.params ?? {}
    const keys = new Set([...Object.keys(used), ...Object.keys(params)])
    for (const key of keys) {
      if ((used[key] ?? NaN) !== (params[key] ?? NaN)) return true
    }
    return false
  }, [data, params])

  const paramText = useMemo(() => {
    const source = data?.params ?? params
    const cfg = currentPreset?.params
    return Object.entries(source)
      .map(([key, value]) => {
        const label = cfg?.[key]?.label ?? PARAM_LABELS[key] ?? key
        return `${label} = ${fmt(value, 3)}`
      })
      .join('，')
  }, [data, params, currentPreset])

  const distributionName = data
    ? (DIST_NAMES[data.distribution] ?? data.distribution)
    : (currentPreset?.name ?? '—')

  const plotData: Data[] = useMemo(() => {
    if (!model || !prefix) return []
    const { spec, theoryTraceX, theoryTraceY } = model
    return [
      // 样本直方图：柱子随动画一根根长出来
      {
        x: spec.centers,
        y: prefix.values,
        type: 'bar',
        name: '样本直方图',
        width: spec.width * (spec.discrete ? 0.92 : 1),
        marker: {
          color: withAlpha(INDIGO, 0.42),
          line: { color: withAlpha(INDIGO, 0.85), width: spec.discrete ? 0.8 : 0 },
        },
        hovertemplate: 'x = %{x}<br>样本频率 %{y:.5f}<extra>样本直方图</extra>',
        showlegend: false,
      },
      // 理论分布曲线（主对象）
      {
        x: theoryTraceX,
        y: theoryTraceY,
        type: 'scatter',
        mode: spec.discrete ? 'lines+markers' : 'lines',
        name: '理论分布',
        line: { color: CINNABAR, width: 2.5 },
        marker: { color: CINNABAR, size: 6 },
        hovertemplate: 'x = %{x}<br>理论 %{y:.5f}<extra>理论分布</extra>',
        showlegend: false,
      },
    ]
  }, [model, prefix])

  /** 默认视野：只框住分布真正有取值的区间，不被个别离群样本撑开 */
  const defaultView = useMemo(() => {
    if (!model) return null
    const { spec, yMax } = model
    const x0 = spec.edges[0]
    const x1 = spec.edges[spec.edges.length - 1]
    const span = x1 - x0
    const pad = span > 0 ? span * 0.01 : 0.5
    return {
      x: [x0 - pad, x1 + pad] as [number, number],
      y: [0, yMax] as [number, number],
    }
  }, [model])

  /** 图上标注：把 μ、σ 与当前参数的具体数值写出来 */
  const annotations: Array<Partial<Annotations>> = useMemo(() => {
    if (!model || !prefix || !defaultView) return []
    const x0 = defaultView.x[0]
    const x1 = defaultView.x[1]
    const xSpan = x1 - x0
    const edge = 0.02 * xSpan
    const sigmaLo = mu - sigma
    const sigmaHi = mu + sigma
    // 标准差区间太窄时，两个端点标注会叠在一起，改成一条合并标注
    const narrow = sigma > 0 && sigmaHi - sigmaLo < xSpan * 0.28
    // 贴着画面边缘的标注改成向内展开，免得被裁掉
    const inwardAnchor = (value: number) =>
      value <= x0 + 0.25 * xSpan ? 'left' : value >= x1 - 0.25 * xSpan ? 'right' : 'center'

    const items: Array<Partial<Annotations>> = [
      // 当前已用样本数：放在右上角，避开分布主体
      {
        ...labelStyle(INK_2),
        xref: 'paper',
        yref: 'paper',
        x: 0.995,
        y: 0.995,
        xanchor: 'right',
        yanchor: 'top',
        text: '已用样本 k = ' + prefix.k + ' / ' + model.N,
      },
      // 理论均值
      {
        ...labelStyle(MALACHITE),
        xref: 'x',
        yref: 'paper',
        x: mu,
        y: 0.995,
        xanchor: inwardAnchor(mu),
        yanchor: 'top',
        text: 'μ = ' + fmt(mu, 4) + '（理论均值）',
      },
      // 样本均值
      {
        ...labelStyle(GAMBOGE),
        xref: 'x',
        yref: 'paper',
        x: prefix.mean,
        y: 0.005,
        xanchor: inwardAnchor(prefix.mean),
        yanchor: 'bottom',
        text: 'x̄ = ' + fmt(prefix.mean, 4) + '（样本均值）',
      },
    ]

    if (sigma > 0) {
      if (narrow) {
        items.push({
          ...labelStyle(PURPLE),
          xref: 'x',
          yref: 'paper',
          x: (sigmaLo + sigmaHi) / 2,
          y: 0.12,
          xanchor: 'center',
          yanchor: 'bottom',
          text: 'σ = ' + fmt(sigma, 4),
        })
      } else {
        const loAtEdge = sigmaLo <= x0 + edge
        const hiAtEdge = sigmaHi >= x1 - edge
        items.push({
          ...labelStyle(PURPLE),
          xref: 'x',
          yref: 'paper',
          x: sigmaLo,
          y: loAtEdge ? 0.12 : 0.005,
          xanchor: loAtEdge ? 'left' : 'right',
          yanchor: 'bottom',
          text: 'μ − σ = ' + fmt(sigmaLo, 4),
        })
        items.push({
          ...labelStyle(AZURITE),
          xref: 'x',
          yref: 'paper',
          x: sigmaHi,
          y: hiAtEdge ? 0.12 : 0.005,
          xanchor: hiAtEdge ? 'right' : 'left',
          yanchor: 'bottom',
          text: 'μ + σ = ' + fmt(sigmaHi, 4),
        })
      }
    }
    return items
  }, [model, prefix, defaultView, mu, sigma])

  const layout: Partial<Layout> & { editable?: boolean } = model
    ? {
        // uirevision：换分布 / 换参数才重新定标，单纯换一批样本保留用户的缩放
        uirevision: 'dist-' + (data?.distribution ?? '') + '-' + JSON.stringify(data?.params ?? {}),
        xaxis: axisWithView(
          {
            title: '取值 x' as unknown as Partial<DataTitle>,
            zeroline: true,
            showspikes: false,
          },
          viewRange?.x ?? defaultView?.x
        ),
        yaxis: axisWithView(
          {
            title: '频率（离散）/ 概率密度（连续）' as unknown as Partial<DataTitle>,
            zeroline: true,
            showspikes: false,
          },
          viewRange?.y ?? defaultView?.y
        ),
        showlegend: false,
        bargap: 0,
        hovermode: 'closest',
        dragmode: 'pan',
        editable: false,
        autosize: true,
        annotations,
        shapes: [
          // μ ± σ 标准差区间
          {
            type: 'rect',
            xref: 'x',
            yref: 'paper',
            x0: mu - sigma,
            x1: mu + sigma,
            y0: 0,
            y1: 1,
            fillcolor: withAlpha(MALACHITE, 0.08),
            line: { color: withAlpha(INK_3, 0.55), width: 1, dash: 'dot' },
          },
          // 理论均值
          {
            type: 'line',
            xref: 'x',
            yref: 'paper',
            x0: mu,
            x1: mu,
            y0: 0,
            y1: 1,
            line: { color: MALACHITE, width: 1.6 },
          },
          // 样本均值
          {
            type: 'line',
            xref: 'x',
            yref: 'paper',
            x0: prefix?.mean ?? mu,
            x1: prefix?.mean ?? mu,
            y0: 0,
            y1: 1,
            line: { color: GAMBOGE, width: 1.6, dash: 'dash' },
          },
          // 标准差区间的两个端点
          {
            type: 'line',
            xref: 'x',
            yref: 'paper',
            x0: mu - sigma,
            x1: mu - sigma,
            y0: 0.06,
            y1: 0.14,
            line: { color: PURPLE, width: 2.5 },
          },
          {
            type: 'line',
            xref: 'x',
            yref: 'paper',
            x0: mu + sigma,
            x1: mu + sigma,
            y0: 0.06,
            y1: 0.14,
            line: { color: AZURITE, width: 2.5 },
          },
        ],
        margin: { t: 28, r: 24, b: 48, l: 64 },
      }
    : {}

  /** 读数条：把定义里的量写成当前状态的具体数值 */
  const renderReadout = () => {
    if (!model || !prefix) return null
    return (
      <div className="viz-readout" aria-label="概率分布实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前状态</span>
          <span className="viz-readout-formula">
            样本均值 → 理论均值；DTV ≤ {FIT_THRESHOLD} 视为贴合
          </span>
        </div>

        <span className="viz-readout-side" style={{ color: CINNABAR }}>
          分布
        </span>
        <span className="viz-readout-cell">
          类型：<b>{distributionName}</b>
        </span>
        <span className="viz-readout-cell">
          参数：<b>{paramText}</b>
        </span>
        <span className="viz-readout-cell">
          样本量 k = <b>{prefix.k}</b> / {model.N}
        </span>

        <span className="viz-readout-side" style={{ color: MALACHITE }}>
          理论
        </span>
        <span className="viz-readout-cell">
          均值 μ = <b>{fmt(mu, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          方差 σ² = <b>{fmt(varianceTheory, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          标准差 σ = <b>{fmt(sigma, 4)}</b>
        </span>

        <span className="viz-readout-side" style={{ color: INDIGO }}>
          样本
        </span>
        <span className="viz-readout-cell">
          均值 x̄ = <b>{fmt(prefix.mean, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          方差 s² = <b>{fmt(prefix.variance, 4)}</b>
        </span>
        <span
          className={'viz-readout-cell ' + (varianceOk === null ? '' : varianceOk ? 'ok' : 'bad')}
        >
          {varianceTolerance === null ? (
            '样本量不足，无法判定方差'
          ) : (
            <>
              |s² − σ²| = <b>{fmt(varianceGap, 4)}</b>（容差 <b>{fmt(varianceTolerance, 4)}</b>）{' '}
              {varianceOk ? '✓' : '✗'}
            </>
          )}
        </span>

        <span className="viz-readout-side" style={{ color: GAMBOGE }}>
          偏离
        </span>
        <span className="viz-readout-cell">
          |x̄ − μ| = <b>{fmt(meanGap, 4)}</b>（容差 2σ/√k = <b>{fmt(meanTolerance, 4)}</b>）
        </span>
        <span className={'viz-readout-cell ' + (meanOk ? 'ok' : 'bad')}>
          {meanOk ? '样本均值与理论一致 ✓' : '样本均值偏离理论 ✗'}
        </span>
        <span className={'viz-readout-cell ' + (fitOk ? 'ok' : 'bad')}>
          DTV = <b>{deviation === null ? '—' : fmt(deviation, 4)}</b> {fitOk ? '✓' : '✗'}
        </span>
      </div>
    )
  }

  /** 说明栏里的提示：结论都由当前数据算出 */
  const renderNote = () => {
    if (!model || !prefix) return null
    const parts: string[] = []
    if (meanOk) {
      parts.push(
        `样本均值 x̄ = ${fmt(prefix.mean, 4)} 与理论均值 μ = ${fmt(mu, 4)} 相差 ${fmt(
          meanGap,
          4
        )}，落在 2σ/√k = ${fmt(meanTolerance, 4)} 之内：这一批样本与理论一致。`
      )
    } else {
      parts.push(
        `样本均值 x̄ = ${fmt(prefix.mean, 4)} 与理论均值 μ = ${fmt(mu, 4)} 相差 ${fmt(
          meanGap,
          4
        )}，超过了 2σ/√k = ${fmt(
          meanTolerance,
          4
        )}：样本量还不够，或者参数刚改过、图上仍是上一批样本。`
      )
    }
    parts.push(
      `样本量每翻一倍，样本均值围绕 μ 抖动的尺度 σ/√k 就缩小到原来的 1/√2；` +
        `当前 k = ${prefix.k} 时这条尺度是 ${fmt(standardError, 4)}。`
    )
    if (varianceTolerance !== null) {
      parts.push(
        `样本方差 s² = ${fmt(prefix.variance, 4)} 与理论方差 σ² = ${fmt(
          varianceTheory,
          4
        )} 相差 ${fmt(varianceGap, 4)}，容差 2σ²√(2/(k−1)) = ${fmt(varianceTolerance, 4)}：` +
          `${varianceOk ? '方差也与理论一致' : '方差还偏离理论，样本量不够或参数刚改过'}。`
      )
    }
    if (deviation !== null) {
      parts.push(
        deviation <= FIT_THRESHOLD
          ? `直方图与理论曲线的总变差距离 DTV = ${fmt(deviation, 4)}，两者已经贴得很近。`
          : `直方图与理论曲线的总变差距离 DTV = ${fmt(
              deviation,
              4
            )}，还没贴合；样本量增大后它会继续变小。`
      )
    }
    return <p className="viz-note">{parts.join(' ')}</p>
  }

  const badge = useMemo(() => {
    if (!model || !prefix) return null
    return {
      ok: meanOk,
      text:
        '均值偏差 ' +
        fmt(meanGap, 3) +
        '（容差 ' +
        fmt(meanTolerance, 3) +
        '）' +
        (meanOk ? ' ✓' : ' ✗') +
        ' · DTV ' +
        fmt(deviation ?? 0, 3),
    }
  }, [model, prefix, meanGap, meanTolerance, meanOk, deviation])

  const activePreset = PRESETS.find((p) => p.id === activePresetId) ?? null

  const applyLocalPreset = (preset: DistPreset) => {
    setActivePresetId(preset.id)
    const matched = presets.find((p) => p.id === preset.distribution)
    if (matched) setCurrentPreset(matched)
    setParams(preset.params)
    const size = preset.sampleSize ?? sampleSize
    setSampleSize(size)
    void generate({
      distribution: preset.distribution,
      params: preset.params,
      sampleSize: size,
    })
  }

  const formatNumber = (value: number) => {
    if (Number.isInteger(value)) return value.toString()
    return value.toFixed(4)
  }

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/probability"
        backLabel="返回概率论"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '概率论与数理统计', path: '/subject/probability' },
          { label: '常见概率分布' },
        ]}
        title="常见概率分布"
      />

      <VisualizationWorkspace
        visualizationTitle="概率分布可视化"
        controls={
          <ControlPanel
            title="分布参数"
            subtitle="选择分布并调整参数"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!data}
                >
                  {isPlaying ? '暂停' : '播放采样动画'}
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
                    value={speed}
                    onChange={(e) => setSpeed(parseFloat(e.target.value))}
                  />
                </div>
                <div className="limit-scrub-control">
                  <label>采样进度</label>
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
            <div className="form-section">
              <h4 className="form-section-title">分布类型</h4>
              <select
                className="form-select"
                value={currentPreset?.id || ''}
                onChange={(e) => {
                  const preset = presets.find((p) => p.id === e.target.value)
                  if (!preset) return
                  handlePresetChange(preset)
                  const defaults: Record<string, number> = {}
                  Object.entries(preset.params).forEach(([key, config]) => {
                    defaults[key] = config.default
                  })
                  void generate({
                    distribution: preset.id,
                    params: defaults,
                    sampleSize,
                  })
                }}
              >
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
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

            {currentPreset && (
              <div className="form-section">
                <h4 className="form-section-title">参数</h4>
                {Object.entries(currentPreset.params).map(([key, config]) => (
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
                ))}
                {paramsDirty && (
                  <p className="form-helper">参数已改动，点「生成样本」刷新图上的数据。</p>
                )}
              </div>
            )}

            <div className="form-section">
              <h4 className="form-section-title">样本设置</h4>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>样本容量</label>
                <input
                  type="number"
                  min="100"
                  max="50000"
                  step="100"
                  value={sampleSize}
                  onChange={(e) => setSampleSize(parseInt(e.target.value) || 100)}
                />
                <div className="slider-container">
                  <input
                    type="range"
                    min="1000"
                    max="20000"
                    step="1000"
                    value={sampleSize}
                    onChange={(e) => setSampleSize(parseInt(e.target.value))}
                    style={{ flex: 1 }}
                  />
                  <span className="slider-value">{sampleSize}</span>
                </div>
              </div>
            </div>

            <div className="form-section">
              <h4 className="form-section-title">预设示例</h4>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    className={
                      'limit-example-chip ' + (activePresetId === preset.id ? 'active' : '')
                    }
                    onClick={() => applyLocalPreset(preset)}
                    title={preset.description}
                  >
                    <span className="limit-example-name">{preset.name}</span>
                    <span className="limit-example-desc">{preset.description}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="button-stack">
              <button
                className="btn btn-primary"
                onClick={() => void generate()}
                disabled={loading || !currentPreset}
              >
                {loading ? '计算中...' : '生成样本'}
              </button>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {error && <ErrorState message={error} />}
            {loading && !data && <LoadingState text="正在生成..." />}
            {data && model && prefix && (
              <VisualizationCard
                title="分布图"
                subtitle={
                  distributionName +
                  '（' +
                  paramText +
                  '）：已用样本 k = ' +
                  prefix.k +
                  ' / ' +
                  model.N +
                  '，样本均值 x̄ = ' +
                  fmt(prefix.mean, 4) +
                  '，理论均值 μ = ' +
                  fmt(mu, 4)
                }
                loading={loading}
                rightAction={
                  badge ? (
                    <span className={'limit-status-badge ' + (badge.ok ? 'success' : 'warning')}>
                      {badge.text}
                    </span>
                  ) : undefined
                }
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={plotData}
                      layout={layout}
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
            {(!data || !model || !prefix) && !loading && (
              <div className="empty-state">
                <div className="empty-state-icon">📊</div>
                <p>
                  {data
                    ? '这一批样本没有可用数据，请重新点「生成样本」。'
                    : '选择分布并点击「生成样本」，开始观察分布的形状'}
                </p>
              </div>
            )}
          </>
        }
        infoPanels={
          <>
            {data && model && prefix && (
              <CollapsibleSection title="当前读数与判据" defaultExpanded={true}>
                <div className="info-grid">
                  <div className="info-item">
                    <span>分布类型</span>
                    <span>{distributionName}</span>
                  </div>
                  <div className="info-item">
                    <span>参数</span>
                    <span>{paramText}</span>
                  </div>
                  <div className="info-item">
                    <span>已用样本 / 总样本</span>
                    <span>
                      {prefix.k} / {model.N}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>理论均值 μ</span>
                    <span>{formatNumber(mu)}</span>
                  </div>
                  <div className="info-item">
                    <span>理论方差 σ²</span>
                    <span>{formatNumber(varianceTheory)}</span>
                  </div>
                  <div className="info-item">
                    <span>理论标准差 σ</span>
                    <span>{formatNumber(sigma)}</span>
                  </div>
                  <div className="info-item">
                    <span>样本均值 x̄</span>
                    <span>{formatNumber(prefix.mean)}</span>
                  </div>
                  <div className="info-item">
                    <span>样本方差 s²</span>
                    <span>{formatNumber(prefix.variance)}</span>
                  </div>
                  <div className="info-item">
                    <span>|x̄ − μ|</span>
                    <span>{formatNumber(meanGap)}</span>
                  </div>
                  <div className="info-item">
                    <span>2σ/√k（容差）</span>
                    <span>{formatNumber(meanTolerance)}</span>
                  </div>
                  <div className="info-item">
                    <span>|s² − σ²|</span>
                    <span>{formatNumber(varianceGap)}</span>
                  </div>
                  <div className="info-item">
                    <span>2σ²√(2/(k−1))（方差容差）</span>
                    <span>
                      {varianceTolerance === null ? '不可用' : formatNumber(varianceTolerance)}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>总变差距离 DTV</span>
                    <span>{deviation === null ? '—' : formatNumber(deviation)}</span>
                  </div>
                  <div className="info-item">
                    <span>整批样本中位数</span>
                    <span>{formatNumber(data.statistics.median)}</span>
                  </div>
                </div>
                {renderNote()}
                {activePreset?.note && <p className="viz-note">{activePreset.note}</p>}
                <p>
                  柱子的高度是「当前已用样本里落在这个区间的比例」（连续分布按箱宽折算成密度），
                  红线是按分布公式算出的理论概率质量 / 密度。
                  拖动左下角的「采样进度」滑块可以把样本停在任意时刻，
                  看直方图怎样一步步贴近理论曲线。
                </p>
              </CollapsibleSection>
            )}

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                <span style={{ color: CINNABAR }}>—</span> 理论分布曲线：按公式算出的概率质量
                （离散）或概率密度（连续）
                <br />
                <span style={{ color: INDIGO }}>▮</span> 样本直方图：已用样本在各区间的频率，
                随采样进度一根根长出来
                <br />
                <span style={{ color: MALACHITE }}>│</span> 理论均值 μ 与它两侧的标准差区间 μ ± σ
                <br />
                <span style={{ color: GAMBOGE }}>┄</span> 样本均值 x̄：当前这批样本的平均值
                <br />
                <span style={{ color: PURPLE }}>┿</span> 标准差区间的左端点 μ − σ
                <br />
                <span style={{ color: AZURITE }}>┿</span> 标准差区间的右端点 μ + σ
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="分布说明" defaultExpanded={false}>
              {currentPreset ? (
                <p style={{ fontSize: '0.875rem', lineHeight: 1.6 }}>
                  <strong>{currentPreset.name}</strong>
                  <br />
                  {currentPreset.description}
                  <br />
                  <br />
                  类型：{currentPreset.type === 'discrete' ? '离散分布' : '连续分布'}
                </p>
              ) : (
                <p className="text-secondary">选择一种分布查看说明</p>
              )}
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
