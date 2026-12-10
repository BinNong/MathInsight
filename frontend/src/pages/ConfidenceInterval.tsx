/**
 * 置信区间（参数估计与置信区间）交互实验页。
 *
 * 全部计算在页面内完成，不调用后端：
 * - 临界值用 ../utils/stats 里的正态 / t / 卡方分位数；
 * - 重复抽样用固定种子的 mulberry32 + Box–Muller，同一组参数结果完全可复现；
 * - 覆盖率由「区间是否含真值」逐条判断得到，结论一律由数据比较推出。
 *
 * 页面要讲清的一件事：置信水平是「重复抽样下区间的覆盖率」，
 * 不是「参数有 95% 的概率落在这一个已经算出的区间内」。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import './ExperimentShared.css'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import {
  chiSquareCdf,
  chiSquareQuantile,
  clamp,
  inverseNormalCdf,
  logGamma,
  mulberry32,
  normalCdf,
  standardNormal,
  tCdf,
  tQuantile,
} from '../utils/stats'
import { isNumberRecord, parseJsonParam, useShareState } from '../lib/shareState'
import {
  AZURITE,
  CINNABAR,
  GAMBOGE,
  INDIGO,
  INK_3,
  MALACHITE,
  PAPER_CARD,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'

/* ============================================================
 * 类型与常量
 * ============================================================ */

/** 四种估计目标：均值（σ 已知 / σ 未知 / σ 未知却误用 z）、方差、比例 */
export type CiKind = 'mean-z' | 'mean-t' | 'mean-t-z' | 'variance' | 'proportion'

/** 总体参数：均值 μ、标准差 σ、比例 p（按情形取用其中一部分） */
export interface CiPopulation {
  mu: number
  sigma: number
  p: number
}

export interface CiParams {
  kind: CiKind
  /** 置信水平 1 − α */
  conf: number
  /** 样本量 */
  n: number
  /** 重复抽样次数 */
  m: number
  /** 随机种子 */
  seed: number
  pop: CiPopulation
}

/** 一次重复抽样得到的一个区间 */
export interface CiRepeat {
  /** 点估计（x̄ / p̂ / s²） */
  estimate: number
  /** 区间下端 */
  lo: number
  /** 区间上端 */
  hi: number
  /** 区间是否含真值 */
  covered: boolean
  /** 对照区间（仅 mean-t-z：把 z 换成 t 之后的正确区间） */
  shadowLo?: number
  shadowHi?: number
  shadowCovered?: boolean
}

/** 对照方案（误用 z 时给出正确 t 区间的宽度与覆盖率） */
interface CiComparison {
  label: string
  width: number | null
  theoretical: number | null
}

export interface CiModel {
  ok: boolean
  issues: string[]
  notes: string[]
  kindLabel: string
  formula: string
  truthLabel: string
  truth: number | null
  criticalText: string
  repeats: CiRepeat[]
  /** 平均区间宽度 */
  avgWidth: number | null
  /** 由公式算出的理论宽度 */
  theoreticalWidth: number | null
  /** 精确理论覆盖率 */
  theoreticalCoverage: number | null
  comparison: CiComparison | null
  /** 默认视野（只框住关心的区域） */
  view: [number, number]
}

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
  line?: { color?: string; width?: number; dash?: DashStyle; shape?: string }
  marker?: {
    color?: string | string[]
    size?: number | number[]
    symbol?: string
    line?: { color?: string; width?: number }
  }
  customdata?: unknown[]
  hovertemplate?: string
  hoverinfo?: string
  showlegend?: boolean
}

/** 图上标注与形状：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>
type Shape = Record<string, unknown>

const CI_KINDS: CiKind[] = ['mean-z', 'mean-t', 'mean-t-z', 'variance', 'proportion']
const CI_CONF_LEVELS = [0.9, 0.95, 0.99]
const CI_DEFAULT_POP: CiPopulation = { mu: 100, sigma: 15, p: 0.3 }
const CI_DEFAULT_SEED = 20240917

/** 经验覆盖率至少要这么多次重复抽样才拿来比较 */
const MIN_REPEATS_FOR_COVERAGE = 10

/** 把色板常量转成半透明色，避免在页面里另写十六进制色值 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/* ============================================================
 * 抽样与区间
 * ============================================================ */

/** 抽 n 个正态样本，返回样本均值与样本方差（自由度 n − 1） */
function drawNormalSample(
  rng: () => number,
  n: number,
  mu: number,
  sigma: number
): { mean: number; variance: number } {
  let sum = 0
  const values: number[] = []
  for (let i = 0; i < n; i++) {
    const value = mu + sigma * standardNormal(rng)
    values.push(value)
    sum += value
  }
  const mean = sum / n
  let ss = 0
  for (const value of values) {
    const d = value - mean
    ss += d * d
  }
  return { mean, variance: ss / (n - 1) }
}

/** 抽 n 次伯努利试验，返回成功次数 */
function drawBinomialCount(rng: () => number, n: number, p: number): number {
  let successes = 0
  for (let i = 0; i < n; i++) {
    if (rng() < p) successes++
  }
  return successes
}

/**
 * 给定样本量下的理论区间宽度（由公式算出，不依赖抽样）。
 * 用来在说明栏里展示「宽度随 n 怎么变」。
 */
function theoreticalWidthFor(
  kind: CiKind,
  conf: number,
  n: number,
  pop: CiPopulation
): number | null {
  const alpha = 1 - conf
  const zc = inverseNormalCdf(1 - alpha / 2)
  if (kind === 'mean-z') return (2 * zc * pop.sigma) / Math.sqrt(n)
  if (kind === 'mean-t') {
    if (n < 2) return null
    const tc = tQuantile(1 - alpha / 2, n - 1)
    // 期望样本标准差 E[s] ≈ σ，这里用 σ 近似
    return (2 * tc * pop.sigma) / Math.sqrt(n)
  }
  if (kind === 'mean-t-z') {
    // 图上画的是误用 z 分位数的区间，理论宽度也要跟着用 z
    return (2 * zc * pop.sigma) / Math.sqrt(n)
  }
  if (kind === 'variance') {
    if (n < 2) return null
    const df = n - 1
    const chiLo = chiSquareQuantile(alpha / 2, df)
    const chiHi = chiSquareQuantile(1 - alpha / 2, df)
    return df * pop.sigma * pop.sigma * (1 / chiLo - 1 / chiHi)
  }
  // 比例：Wald 区间在 p 处的近似宽度
  return 2 * zc * Math.sqrt((pop.p * (1 - pop.p)) / n)
}

/**
 * 构造整页的统计模型：抽样、算区间、统计覆盖率。
 * 参数不合法时给出中文提示，并把算不出来的量留成 null（页面显示「不可得」）。
 */
function buildCiModel(params: CiParams): CiModel {
  const { kind, conf, n, m, seed, pop } = params
  const issues: string[] = []
  const notes: string[] = []
  const alpha = 1 - conf
  const zc = inverseNormalCdf(1 - alpha / 2)
  const rng = mulberry32(seed)

  let kindLabel = ''
  let formula = ''
  let truthLabel = ''
  let truth: number | null = null
  let criticalText = '不可得'
  let theoreticalCoverage: number | null = null
  let comparison: CiComparison | null = null
  const repeats: CiRepeat[] = []

  if (kind === 'mean-z' || kind === 'mean-t' || kind === 'mean-t-z') {
    truthLabel = 'μ'
    truth = pop.mu
    kindLabel =
      kind === 'mean-z'
        ? '正态总体均值 · σ 已知（z 区间）'
        : kind === 'mean-t'
          ? '正态总体均值 · σ 未知（t 区间）'
          : '正态总体均值 · σ 未知却用 z 分位数（错误做法）'
    formula =
      kind === 'mean-z'
        ? 'x̄ ± z_{α/2} · σ / √n'
        : kind === 'mean-t'
          ? 'x̄ ± t_{α/2, n−1} · s / √n'
          : 'x̄ ± z_{α/2} · s / √n（应把 z 换成 t）'

    if (!Number.isFinite(pop.mu)) issues.push('总体均值 μ 必须是有限数字')
    if (!Number.isFinite(pop.sigma) || pop.sigma <= 0)
      issues.push('总体标准差 σ 必须为正数（当前 ≤ 0），无法抽样')
    if (!Number.isInteger(n) || n < 1) issues.push('样本量 n 必须是正整数')
    if ((kind === 'mean-t' || kind === 'mean-t-z') && n < 2)
      issues.push('t 区间需要自由度 df = n − 1 ≥ 1，当前 n = ' + n + '，临界值与区间都不可得')
    if (kind === 'mean-z') {
      criticalText = 'z_{α/2} = ' + fmt(zc, 4)
      theoreticalCoverage = 2 * normalCdf(zc) - 1
      notes.push('总体需为正态（或 n 较大时由中心极限定理近似），且 σ 已知且不随样本变化。')
    }
    // t 分位数只在自由度足够时才有意义；n = 1 时留给「不可得」分支处理
    const tc = n >= 2 ? tQuantile(1 - alpha / 2, n - 1) : null
    if (kind === 'mean-t' && tc !== null) {
      criticalText = 't_{α/2, ' + (n - 1) + '} = ' + fmt(tc, 4)
      theoreticalCoverage = 2 * tCdf(tc, n - 1) - 1
      notes.push('总体需为正态；σ 未知时用样本标准差 s 代替，自由度 df = n − 1。')
    }
    if (kind === 'mean-t-z' && tc !== null) {
      criticalText = 'z_{α/2} = ' + fmt(zc, 4) + '（误用）'
      // 用 z 分位数配 s 时，区间是否含真值等价于 |t_{n−1}| ≤ z_{α/2}，可精确算出覆盖率
      theoreticalCoverage = 2 * tCdf(zc, n - 1) - 1
      comparison = {
        label: '若改用 t 分位数（正确做法）',
        width: null,
        theoretical: 2 * tCdf(tc, n - 1) - 1,
      }
      notes.push(
        'σ 未知时 t 分位数总比 z 分位数大，这里用 z 配 s 得到的区间偏窄，覆盖率必然低于名义水平。'
      )
    }

    if (issues.length === 0) {
      // 临界值：σ 已知用 z，σ 未知用 t；误用 z 的情形才拿 z 去配 s
      const crit = kind === 'mean-t' && tc !== null ? tc : zc
      for (let i = 0; i < m; i++) {
        const sample = drawNormalSample(rng, n, pop.mu, pop.sigma)
        const se = Math.sqrt(sample.variance / n)
        const half = kind === 'mean-z' ? (zc * pop.sigma) / Math.sqrt(n) : crit * se
        const lo = sample.mean - half
        const hi = sample.mean + half
        const covered = lo <= pop.mu && pop.mu <= hi
        const entry: CiRepeat = { estimate: sample.mean, lo, hi, covered }
        if (kind === 'mean-t-z' && tc !== null) {
          const goodHalf = (tc * Math.sqrt(sample.variance)) / Math.sqrt(n)
          const gLo = sample.mean - goodHalf
          const gHi = sample.mean + goodHalf
          entry.shadowLo = gLo
          entry.shadowHi = gHi
          entry.shadowCovered = gLo <= pop.mu && pop.mu <= gHi
        }
        repeats.push(entry)
      }
      if (kind === 'mean-t-z' && tc !== null) {
        const goodWidths = repeats
          .filter((item) => item.shadowLo !== undefined && item.shadowHi !== undefined)
          .map((item) => (item.shadowHi as number) - (item.shadowLo as number))
        comparison = {
          label: '若改用 t 分位数（正确做法）',
          width:
            goodWidths.length > 0
              ? goodWidths.reduce((a, b) => a + b, 0) / goodWidths.length
              : null,
          theoretical: 2 * tCdf(tc, n - 1) - 1,
        }
      }
    }
  } else if (kind === 'variance') {
    truthLabel = 'σ²'
    truth = pop.sigma * pop.sigma
    kindLabel = '正态总体方差 σ²（χ² 区间）'
    formula = '[(n−1)s² / χ²_{1−α/2}, (n−1)s² / χ²_{α/2}]'
    if (!Number.isFinite(pop.sigma) || pop.sigma <= 0)
      issues.push('总体标准差 σ 必须为正数（当前 ≤ 0），方差与区间都不可得')
    if (!Number.isInteger(n) || n < 2)
      issues.push('χ² 区间需要自由度 df = n − 1 ≥ 1，当前 n = ' + n + '，区间不可得')

    if (issues.length === 0) {
      const df = n - 1
      const chiLo = chiSquareQuantile(alpha / 2, df)
      const chiHi = chiSquareQuantile(1 - alpha / 2, df)
      criticalText = 'χ²_{α/2} = ' + fmt(chiLo, 4) + '，χ²_{1−α/2} = ' + fmt(chiHi, 4)
      theoreticalCoverage = chiSquareCdf(chiHi, df) - chiSquareCdf(chiLo, df)
      for (let i = 0; i < m; i++) {
        const sample = drawNormalSample(rng, n, pop.mu, pop.sigma)
        const s2 = sample.variance
        const lo = (df * s2) / chiHi
        const hi = (df * s2) / chiLo
        repeats.push({ estimate: s2, lo, hi, covered: lo <= truth && truth <= hi })
      }
      notes.push('总体需为正态；区间由样本方差 s² 构造，对 σ² 而言是精确区间。')
    }
  } else {
    truthLabel = 'p'
    truth = pop.p
    kindLabel = '大样本比例 p（z 区间，Wald）'
    formula = 'p̂ ± z_{α/2} · √(p̂(1 − p̂) / n)'
    if (!Number.isFinite(pop.p) || pop.p <= 0 || pop.p >= 1)
      issues.push('总体比例 p 必须落在 (0, 1) 开区间内，当前取值算不出区间')
    if (!Number.isInteger(n) || n < 1) issues.push('样本量 n 必须是正整数')

    if (issues.length === 0) {
      criticalText = 'z_{α/2} = ' + fmt(zc, 4)
      let outside = 0
      for (let i = 0; i < m; i++) {
        const successes = drawBinomialCount(rng, n, pop.p)
        const phat = successes / n
        const se = Math.sqrt((phat * (1 - phat)) / n)
        const lo = phat - zc * se
        const hi = phat + zc * se
        if (lo < 0 || hi > 1) outside++
        repeats.push({ estimate: phat, lo, hi, covered: lo <= pop.p && pop.p <= hi })
      }
      // Wald 区间的精确覆盖率：把每个可能的成功次数的概率加起来
      let exact = 0
      for (let k = 0; k <= n; k++) {
        const phat = k / n
        const se = Math.sqrt((phat * (1 - phat)) / n)
        const lo = phat - zc * se
        const hi = phat + zc * se
        if (pop.p < lo || pop.p > hi) continue
        const logChoose = logGamma(n + 1) - logGamma(k + 1) - logGamma(n - k + 1)
        const logP = logChoose + k * Math.log(pop.p) + (n - k) * Math.log(1 - pop.p)
        exact += Math.exp(logP)
      }
      theoreticalCoverage = exact
      if (n * pop.p < 10 || n * (1 - pop.p) < 10) {
        notes.push(
          '当前 n·p = ' +
            fmt(n * pop.p, 3) +
            '、n·(1−p) = ' +
            fmt(n * (1 - pop.p), 3) +
            ' 偏小，正态近似不可靠，Wald 区间的理论覆盖率本身就低于名义水平。'
        )
      } else {
        notes.push(
          'n·p = ' +
            fmt(n * pop.p, 3) +
            '、n·(1−p) = ' +
            fmt(n * (1 - pop.p), 3) +
            '，正态近似可用，Wald 区间的理论覆盖率接近名义水平。'
        )
      }
      if (outside > 0) {
        notes.push('重复抽样中有 ' + outside + ' 条区间越出了 [0, 1]（Wald 区间的常见缺陷）。')
      }
    }
  }

  const widths = repeats.map((item) => item.hi - item.lo)
  const avgWidth = widths.length > 0 ? widths.reduce((a, b) => a + b, 0) / widths.length : null

  // 默认视野：只框住「真值附近」这一段，别让个别很宽的区间把画面撑开
  const endpoints: number[] = []
  for (const item of repeats) {
    endpoints.push(item.lo, item.hi)
    if (item.shadowLo !== undefined && item.shadowHi !== undefined) {
      endpoints.push(item.shadowLo, item.shadowHi)
    }
  }
  if (truth !== null) endpoints.push(truth)
  let view: [number, number] = [0, 1]
  if (endpoints.length > 0) {
    endpoints.sort((a, b) => a - b)
    const pick = (p: number) =>
      endpoints[Math.min(endpoints.length - 1, Math.max(0, Math.round(p * (endpoints.length - 1))))]
    let lo = pick(0.02)
    let hi = pick(0.98)
    if (truth !== null) {
      lo = Math.min(lo, truth)
      hi = Math.max(hi, truth)
    }
    const pad = hi - lo > 0 ? (hi - lo) * 0.08 : Math.max(1e-6, Math.abs(truth ?? 1) * 0.05)
    view = [lo - pad, hi + pad]
  }

  const ok = issues.length === 0

  return {
    ok,
    issues,
    notes,
    kindLabel,
    formula,
    truthLabel,
    truth,
    // 参数不合法时这些量一律不可得，不能留着半个数误导读者
    criticalText: ok ? criticalText : '不可得',
    repeats: ok ? repeats : [],
    avgWidth: ok ? avgWidth : null,
    theoreticalWidth: ok ? theoreticalWidthFor(kind, conf, n, pop) : null,
    theoreticalCoverage: ok ? theoreticalCoverage : null,
    comparison: ok ? comparison : null,
    view: ok ? view : [0, 1],
  }
}

/* ============================================================
 * 预设（含反例与退化情形）
 * ============================================================ */

interface CiPreset {
  id: string
  name: string
  description: string
  params: Partial<CiParams>
}

const CI_PRESETS: CiPreset[] = [
  {
    id: 'mean-z',
    name: '典型 · 均值 z 区间',
    description: 'μ = 100, σ = 15, n = 25：σ 已知时的标准做法',
    params: { kind: 'mean-z', conf: 0.95, n: 25, m: 80, pop: { mu: 100, sigma: 15, p: 0.3 } },
  },
  {
    id: 'mean-t',
    name: '典型 · 均值 t 区间（小样本）',
    description: 'n = 8：σ 未知，t 分位数比 z 大，区间明显更宽',
    params: { kind: 'mean-t', conf: 0.95, n: 8, m: 80, pop: { mu: 100, sigma: 15, p: 0.3 } },
  },
  {
    id: 'wrong-z',
    name: '反例 · σ 未知却用 z 分位数',
    description: '同一批样本对比 t 区间与误用 z 的区间宽度与覆盖率',
    params: { kind: 'mean-t-z', conf: 0.95, n: 8, m: 80, pop: { mu: 100, sigma: 15, p: 0.3 } },
  },
  {
    id: 'misread',
    name: '反例 · 把 95% 读成参数的概率',
    description: '只抽 1 次：一条区间并不携带「参数有 95% 概率在内」的信息',
    params: { kind: 'mean-t', conf: 0.95, n: 30, m: 1, pop: { mu: 100, sigma: 15, p: 0.3 } },
  },
  {
    id: 'variance',
    name: '典型 · 方差 χ² 区间',
    description: 'σ² = 225（σ = 15）, n = 20：区间对 σ² 是精确的',
    params: { kind: 'variance', conf: 0.95, n: 20, m: 80, pop: { mu: 100, sigma: 15, p: 0.3 } },
  },
  {
    id: 'proportion',
    name: '典型 · 大样本比例 z 区间',
    description: 'p = 0.3, n = 100：Wald 区间的适用条件',
    params: { kind: 'proportion', conf: 0.95, n: 100, m: 80, pop: { mu: 100, sigma: 15, p: 0.3 } },
  },
  {
    id: 'small-n',
    name: '反例 · 样本量过小导致覆盖率偏低',
    description: 'p = 0.5, n = 10：Wald 区间的理论覆盖率远低于 95%',
    params: { kind: 'proportion', conf: 0.95, n: 10, m: 120, pop: { mu: 100, sigma: 15, p: 0.5 } },
  },
  {
    id: 'degenerate',
    name: '退化 · n = 1（t 区间不可得）',
    description: '自由度 n − 1 = 0：临界值、覆盖率与区间都不可得',
    params: { kind: 'mean-t', conf: 0.95, n: 1, m: 80, pop: { mu: 100, sigma: 15, p: 0.3 } },
  },
]

/* ============================================================
 * 页面
 * ============================================================ */

export default function ConfidenceInterval() {
  // 分享状态：情形、置信水平、样本量、重复次数、种子与总体参数编码进 URL，
  // 复制链接即可复现同一张图。动画进度、播放状态、缩放都不进链接。
  const { initial: shared, publish: publishShare } = useShareState({
    kind: 'mean-z',
    conf: 0.95,
    n: 25,
    m: 80,
    seed: CI_DEFAULT_SEED,
    pop: JSON.stringify(CI_DEFAULT_POP),
  })

  const sharedKind = (CI_KINDS as string[]).includes(shared.kind)
    ? (shared.kind as CiKind)
    : 'mean-z'
  const sharedConf = CI_CONF_LEVELS.includes(shared.conf) ? shared.conf : 0.95
  const sharedN = Math.round(clamp(shared.n, 1, 200))
  const sharedM = Math.round(clamp(shared.m, 1, 200))
  const sharedSeed = Math.round(clamp(shared.seed, 0, 999999999))
  const sharedPop = parseJsonParam(shared.pop, CI_DEFAULT_POP, isNumberRecord(CI_DEFAULT_POP))
  const sanitizedPop: CiPopulation = {
    mu: Number.isFinite(sharedPop.mu) ? sharedPop.mu : CI_DEFAULT_POP.mu,
    sigma:
      Number.isFinite(sharedPop.sigma) && sharedPop.sigma > 0
        ? sharedPop.sigma
        : CI_DEFAULT_POP.sigma,
    p:
      Number.isFinite(sharedPop.p) && sharedPop.p > 0 && sharedPop.p < 1
        ? sharedPop.p
        : CI_DEFAULT_POP.p,
  }
  const sharedChanged =
    sharedKind !== 'mean-z' ||
    sharedConf !== 0.95 ||
    sharedN !== 25 ||
    sharedM !== 80 ||
    sharedSeed !== CI_DEFAULT_SEED ||
    sanitizedPop.mu !== CI_DEFAULT_POP.mu ||
    sanitizedPop.sigma !== CI_DEFAULT_POP.sigma ||
    sanitizedPop.p !== CI_DEFAULT_POP.p

  const [kind, setKind] = useState<CiKind>(sharedKind)
  const [conf, setConf] = useState(sharedConf)
  const [n, setN] = useState(sharedN)
  const [m, setM] = useState(sharedM)
  const [seed, setSeed] = useState(sharedSeed)
  const [pop, setPop] = useState<CiPopulation>(sanitizedPop)
  const [activePreset, setActivePreset] = useState<string>(sharedChanged ? '' : 'mean-z')
  const [animationSpeed, setAnimationSpeed] = useState(1)
  // 动画进度：0→1 决定已经画出了多少条区间；默认铺满，按播放才从头演示
  const [progress, setProgress] = useState(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const progressRef = useRef(1)
  // 用户当前的缩放 / 平移视图：重渲染时保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  const params = useMemo<CiParams>(
    () => ({ kind, conf, n, m, seed, pop }),
    [kind, conf, n, m, seed, pop]
  )
  const model = useMemo(() => buildCiModel(params), [params])

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      kind,
      conf,
      n,
      m,
      seed,
      pop: JSON.stringify(pop),
    })
  }, [kind, conf, n, m, seed, pop, publishShare])

  // 换估计目标或真值时回到自动定标；只改 n / 置信水平时保留用户的缩放
  useEffect(() => {
    setViewRange(null)
  }, [kind, pop.mu])

  // 抽样动画：requestAnimationFrame 按时间推进进度
  useEffect(() => {
    if (!isPlaying) return undefined
    let frame = 0
    let last: number | null = null
    const duration = 6000 / animationSpeed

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

  const togglePlay = () => {
    if (!model.ok || model.repeats.length === 0) return
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }

  const showAll = () => {
    setIsPlaying(false)
    progressRef.current = 1
    setProgress(1)
  }

  /** 手动定位：拖动滑块把抽样停在任意时刻 */
  const seek = useCallback((value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }, [])

  const applyPreset = (preset: CiPreset) => {
    setKind(preset.params.kind ?? kind)
    setConf(preset.params.conf ?? conf)
    setN(preset.params.n ?? n)
    setM(preset.params.m ?? m)
    setSeed(preset.params.seed ?? seed)
    setPop(preset.params.pop ?? pop)
    setActivePreset(preset.id)
  }

  const updatePop = (key: keyof CiPopulation, value: number) => {
    setActivePreset('')
    setPop((prev) => ({ ...prev, [key]: value }))
  }

  const revealedCount = Math.round(progress * model.repeats.length)
  const revealed = model.repeats.slice(0, revealedCount)
  const lastRepeat = revealed.length > 0 ? revealed[revealed.length - 1] : null
  const coveredCount = revealed.filter((item) => item.covered).length
  const uncoveredCount = revealed.length - coveredCount
  // 经验覆盖率按已画出的区间统计：播放途中读数条反映的是当前图上的实际情况
  const empirical =
    revealed.length >= MIN_REPEATS_FOR_COVERAGE ? coveredCount / revealed.length : null
  // 对照方案（正确 t 区间）的经验覆盖率
  const shadowCovered = revealed.filter((item) => item.shadowCovered === true).length
  const comparisonEmpirical =
    revealed.length >= MIN_REPEATS_FOR_COVERAGE ? shadowCovered / revealed.length : null

  /* ---------------- 图上的数据 ---------------- */

  const plotData = useMemo(() => {
    const traces: Trace[] = []

    // 把带行号的区间拼成一条折线：每条区间是两点，之间用 null 断开
    const segment = (items: { item: CiRepeat; row: number }[]) => {
      const x: (number | null)[] = []
      const y: (number | null)[] = []
      items.forEach(({ item, row }) => {
        x.push(item.lo, item.hi, null)
        y.push(row, row, null)
      })
      return { x, y }
    }

    const coveredRows = revealed
      .map((item, row) => ({ item, row }))
      .filter(({ item }) => item.covered)
    const missedRows = revealed
      .map((item, row) => ({ item, row }))
      .filter(({ item }) => !item.covered)
    const coveredSeg = segment(coveredRows)
    const missedSeg = segment(missedRows)

    traces.push({
      type: 'scatter',
      mode: 'lines',
      x: coveredSeg.x,
      y: coveredSeg.y,
      line: { color: MALACHITE, width: 7, shape: 'linear' },
      hovertemplate: '区间 [%{x}]<extra>覆盖真值</extra>',
      showlegend: false,
    })
    traces.push({
      type: 'scatter',
      mode: 'lines',
      x: missedSeg.x,
      y: missedSeg.y,
      line: { color: CINNABAR, width: 7, shape: 'linear' },
      hovertemplate: '区间 [%{x}]<extra>未覆盖真值</extra>',
      showlegend: false,
    })

    // 误用 z 时，把正确的 t 区间画成一条细的「影子线」：它总比粗线更宽，两端露出来
    const shadowRows = revealed
      .map((item, row) => ({ item, row }))
      .filter(
        ({ item }) =>
          item.shadowLo !== undefined &&
          item.shadowHi !== undefined &&
          Number.isFinite(item.shadowLo) &&
          Number.isFinite(item.shadowHi)
      )
    if (shadowRows.length > 0) {
      const sx: (number | null)[] = []
      const sy: (number | null)[] = []
      shadowRows.forEach(({ item, row }) => {
        sx.push(item.shadowLo as number, item.shadowHi as number, null)
        sy.push(row, row, null)
      })
      traces.push({
        type: 'scatter',
        mode: 'lines',
        x: sx,
        y: sy,
        line: { color: PURPLE, width: 2, dash: 'dot' },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 点估计（x̄ / p̂ / s²）
    traces.push({
      type: 'scatter',
      mode: 'markers',
      x: revealed.map((item) => item.estimate),
      y: revealed.map((_item, index) => index),
      marker: {
        size: 5,
        color: revealed.map((item) => (item.covered ? INK_3 : CINNABAR)),
        line: { color: withAlpha(PAPER_CARD, 0.9), width: 0.8 },
      },
      customdata: revealed.map((item) => [
        item.lo,
        item.hi,
        item.covered ? '覆盖真值' : '未覆盖真值',
      ]),
      hovertemplate:
        '第 %{y} 次抽样<br>点估计 %{x:.4f}<br>区间 [%{customdata[0]:.4f}, %{customdata[1]:.4f}]<br>%{customdata[2]}<extra></extra>',
      showlegend: false,
    })

    return traces
  }, [revealed])

  const annotations = useMemo<Annotation[]>(() => {
    if (!model.ok || model.truth === null) return []
    return [
      {
        ...labelStyle(GAMBOGE, { xanchor: 'center', yanchor: 'top' }),
        x: model.truth,
        y: 0.99,
        xref: 'x',
        yref: 'paper',
        text: '真值 ' + model.truthLabel + ' = ' + fmt(model.truth, 4),
      },
    ]
  }, [model])

  const layout = useMemo(() => {
    const shapes: Shape[] = []
    if (model.ok && model.truth !== null) {
      shapes.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: model.truth,
        x1: model.truth,
        y0: 0,
        y1: 1,
        line: { color: GAMBOGE, width: 2, dash: 'dash' },
      })
    }
    const axisTitle =
      model.truthLabel === 'μ'
        ? '总体均值 μ'
        : model.truthLabel === 'σ²'
          ? '总体方差 σ²'
          : '总体比例 p'
    return {
      uirevision: 'confidence-' + kind,
      xaxis: axisWithView(
        { title: axisTitle, zeroline: false, showspikes: false },
        viewRange?.x ?? model.view
      ),
      yaxis: axisWithView(
        { title: '重复抽样序号', zeroline: false, showspikes: false, dtick: 10 },
        viewRange?.y ?? [-0.5, Math.max(1, model.repeats.length - 0.5)]
      ),
      showlegend: false,
      hovermode: 'closest',
      dragmode: 'pan',
      editable: false,
      autosize: true,
      annotations,
      shapes,
      margin: { t: 20, r: 28, b: 48, l: 60 },
    }
  }, [model, viewRange, annotations, kind])

  /* ---------------- 文案（全部由数据推出） ---------------- */

  const mcStandardError =
    empirical === null ? null : Math.sqrt((conf * (1 - conf)) / revealed.length)

  const coverageVerdict = useMemo(() => {
    if (!model.ok) return { level: '' as '' | 'ok' | 'bad', text: '参数不合法，覆盖率不可得' }
    if (empirical === null) {
      return {
        level: '' as '' | 'ok' | 'bad',
        text:
          '已画出的重复抽样只有 ' +
          revealed.length +
          ' 次（少于 ' +
          MIN_REPEATS_FOR_COVERAGE +
          ' 次），经验覆盖率不可得',
      }
    }
    const se = Math.sqrt((conf * (1 - conf)) / revealed.length)
    const deficit = conf - empirical
    if (model.theoreticalCoverage !== null && model.theoreticalCoverage < conf - 0.005) {
      return {
        level: 'bad' as const,
        text:
          '经验覆盖率 ' +
          fmt(empirical, 4) +
          ' 明显低于名义水平 ' +
          fmt(conf, 4) +
          '；理论覆盖率本来就只有 ' +
          fmt(model.theoreticalCoverage, 4) +
          '，是方法本身偏窄，不是抽样波动',
      }
    }
    if (deficit > 2 * se) {
      return {
        level: 'bad' as const,
        text:
          '经验覆盖率 ' +
          fmt(empirical, 4) +
          ' 明显低于名义水平 ' +
          fmt(conf, 4) +
          '（有限次抽样的标准误约 ±' +
          fmt(se, 4) +
          '，这个差距超出了随机波动）',
      }
    }
    if (deficit < -2 * se) {
      return {
        level: 'ok' as const,
        text:
          '经验覆盖率 ' +
          fmt(empirical, 4) +
          ' 高于名义水平 ' +
          fmt(conf, 4) +
          '，属于有限次抽样的随机波动',
      }
    }
    return {
      level: 'ok' as const,
      text:
        '经验覆盖率 ' +
        fmt(empirical, 4) +
        ' 与名义水平 ' +
        fmt(conf, 4) +
        ' 相容（有限次抽样的标准误约 ±' +
        fmt(se, 4) +
        '）',
    }
  }, [model, conf, revealed.length, empirical])

  const interpretationText = useMemo(() => {
    if (!model.ok) {
      return '当前参数下无法构造区间：' + model.issues.join('；') + '。请调整参数后再看结论。'
    }
    const parts: string[] = []
    parts.push(
      '「' +
        fmt(conf, 3) +
        ' 置信区间」说的是：把同样大小的样本反复抽取、反复构造区间，大约有 ' +
        fmt(conf * 100, 4) +
        '% 的区间会盖住真值（这里是 ' +
        model.truthLabel +
        ' = ' +
        fmt(model.truth, 4) +
        '）。'
    )
    parts.push(
      '它不是「参数有 ' +
        fmt(conf * 100, 4) +
        '% 的概率落在这一个已经算出的区间内」——参数是固定的常数，区间是随机的；' +
        '样本抽完后，参数要么在区间里，要么不在，没有概率可言。'
    )
    if (empirical !== null) {
      parts.push(
        '本图已画出的 ' +
          revealed.length +
          ' 次重复抽样里，有 ' +
          coveredCount +
          ' 条盖住了真值、' +
          uncoveredCount +
          ' 条没盖住，经验覆盖率 ' +
          fmt(empirical, 4) +
          '。'
      )
    } else {
      parts.push('本图已画出的重复抽样只有 ' + revealed.length + ' 次，经验覆盖率不可得。')
    }
    return parts.join(' ')
  }, [model, conf, revealed.length, empirical, coveredCount, uncoveredCount])

  const widthText = useMemo(() => {
    if (!model.ok) return '不可得'
    if (model.avgWidth === null) return '不可得'
    const rows: { label: string; value: string }[] = []
    const factors = [1, 2, 4]
    for (const factor of factors) {
      const nn = n * factor
      const width = theoreticalWidthFor(kind, conf, nn, pop)
      rows.push({
        label: 'n = ' + nn,
        value: width === null ? '不可得' : fmt(width, 4),
      })
    }
    return rows.map((row) => row.label + ' → 理论宽度 ' + row.value).join('；')
  }, [model, kind, conf, n, pop])

  /* ---------------- 读数条 ---------------- */

  const renderReadout = () => (
    <div className="viz-readout" aria-label="置信区间实时读数">
      <div className="viz-readout-head">
        <span className="viz-readout-title">{model.kindLabel}</span>
        <span className="viz-readout-formula">{model.formula}</span>
      </div>

      <span className="viz-readout-side" style={{ color: INDIGO }}>
        设定
      </span>
      <span className="viz-readout-cell">
        置信水平 1 − α = <b>{fmt(conf, 4)}</b>（α = {fmt(1 - conf, 4)}）
      </span>
      <span className="viz-readout-cell">
        样本量 n = <b>{n}</b>，重复抽样 m = <b>{m}</b>
      </span>
      <span className="viz-readout-cell">
        真值 {model.truthLabel} = <b>{model.truth === null ? '不可得' : fmt(model.truth, 4)}</b>
      </span>

      <span className="viz-readout-side" style={{ color: AZURITE }}>
        临界值
      </span>
      <span className="viz-readout-cell">{model.criticalText}</span>
      <span className="viz-readout-cell">
        名义覆盖率 = <b>{fmt(conf, 4)}</b>
      </span>
      <span className="viz-readout-cell">
        理论覆盖率 ={' '}
        <b>{model.theoreticalCoverage === null ? '不可得' : fmt(model.theoreticalCoverage, 4)}</b>
      </span>

      <span className="viz-readout-side" style={{ color: MALACHITE }}>
        区间
      </span>
      <span className="viz-readout-cell">
        平均宽度 = <b>{model.avgWidth === null ? '不可得' : fmt(model.avgWidth, 4)}</b>
      </span>
      <span className="viz-readout-cell">
        理论宽度 ={' '}
        <b>{model.theoreticalWidth === null ? '不可得' : fmt(model.theoreticalWidth, 4)}</b>
      </span>
      <span className="viz-readout-cell">
        {lastRepeat ? (
          <>
            第 {revealedCount} 次：[{fmt(lastRepeat.lo, 4)}, {fmt(lastRepeat.hi, 4)}]{' '}
            {lastRepeat.covered ? '覆盖真值 ✓' : '未覆盖真值 ✗'}
          </>
        ) : (
          '还没有画出区间'
        )}
      </span>

      <span className="viz-readout-side" style={{ color: CINNABAR }}>
        覆盖率
      </span>
      <span
        className={
          'viz-readout-cell ' + (coverageVerdict.level === '' ? '' : coverageVerdict.level)
        }
      >
        经验覆盖率 = <b>{empirical === null ? '不可得' : fmt(empirical, 4)}</b>
      </span>
      <span className="viz-readout-cell">
        未覆盖条数 = <b>{revealed.length === 0 ? '不可得' : uncoveredCount}</b> /{' '}
        {revealed.length === 0 ? '不可得' : revealed.length}
      </span>
      <span
        className={
          'viz-readout-cell ' + (coverageVerdict.level === '' ? '' : coverageVerdict.level)
        }
      >
        {coverageVerdict.text}
      </span>

      {model.comparison ? (
        <>
          <span className="viz-readout-side" style={{ color: PURPLE }}>
            对照
          </span>
          <span className="viz-readout-cell">{model.comparison.label}</span>
          <span className="viz-readout-cell">
            平均宽度 ={' '}
            <b>{model.comparison.width === null ? '不可得' : fmt(model.comparison.width, 4)}</b>
          </span>
          <span className="viz-readout-cell">
            覆盖率 = 经验{' '}
            <b>{comparisonEmpirical === null ? '不可得' : fmt(comparisonEmpirical, 4)}</b> / 理论{' '}
            <b>{fmt(model.comparison.theoretical, 4)}</b>
          </span>
        </>
      ) : null}
    </div>
  )

  /* ---------------- 控件 ---------------- */

  const renderControls = () => {
    const numberField = (
      label: string,
      value: number,
      step: number,
      onChange: (value: number) => void,
      hint?: string
    ) => (
      <div className="form-group">
        <label>{label}</label>
        <input
          type="number"
          step={step}
          value={Number.isFinite(value) ? value : ''}
          onChange={(e) => onChange(Number(e.target.value))}
        />
        {hint && <span className="form-helper">{hint}</span>}
      </div>
    )

    return (
      <>
        <div className="form-section">
          <h4 className="form-section-title">例子（含反例与退化情形）</h4>
          <div className="limit-example-chips">
            {CI_PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={'limit-example-chip' + (activePreset === preset.id ? ' active' : '')}
                title={preset.description}
                onClick={() => applyPreset(preset)}
              >
                <span className="limit-example-name">{preset.name}</span>
                <span className="limit-example-desc">{preset.description}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="form-group">
          <label>估计目标</label>
          <select
            className="form-select"
            value={kind}
            onChange={(e) => {
              setKind(e.target.value as CiKind)
              setActivePreset('')
            }}
          >
            <option value="mean-z">均值 μ · σ 已知（z 区间）</option>
            <option value="mean-t">均值 μ · σ 未知（t 区间）</option>
            <option value="mean-t-z">均值 μ · σ 未知却用 z（反例）</option>
            <option value="variance">方差 σ²（χ² 区间）</option>
            <option value="proportion">比例 p · 大样本（z 区间）</option>
          </select>
        </div>

        <div className="form-section">
          <h4 className="form-section-title">置信水平 1 − α</h4>
          <div className="preset-chips">
            {CI_CONF_LEVELS.map((level) => (
              <button
                key={level}
                type="button"
                className={'preset-chip' + (conf === level ? ' active' : '')}
                onClick={() => {
                  setConf(level)
                  setActivePreset('')
                }}
              >
                {level}
              </button>
            ))}
          </div>
          <span className="form-helper">
            置信水平是重复抽样下区间的覆盖率；水平越高，区间越宽。
          </span>
        </div>

        <div className="form-section">
          <h4 className="form-section-title">参数</h4>

          {numberField(
            '样本量 n',
            n,
            1,
            (v) => {
              setActivePreset('')
              setN(Math.round(clamp(v, 1, 200)))
            },
            't 区间与 χ² 区间需要 n ≥ 2'
          )}

          <div className="form-group">
            <label>重复抽样次数 m</label>
            <div className="slider-container">
              <input
                type="range"
                min="1"
                max="200"
                step="1"
                value={m}
                onChange={(e) => {
                  setActivePreset('')
                  setM(parseInt(e.target.value, 10))
                }}
              />
              <span className="slider-value">{m}</span>
            </div>
          </div>

          {numberField(
            '随机种子 seed',
            seed,
            1,
            (v) => {
              setActivePreset('')
              setSeed(Math.round(clamp(v, 0, 999999999)))
            },
            '同一种子下抽样结果完全可复现'
          )}

          {kind === 'mean-z' || kind === 'mean-t' || kind === 'mean-t-z' ? (
            <>
              {numberField('总体均值 μ（真值）', pop.mu, 1, (v) => updatePop('mu', v))}
              {numberField(
                '总体标准差 σ',
                pop.sigma,
                0.5,
                (v) => updatePop('sigma', Math.max(0.001, v)),
                '必须为正数'
              )}
            </>
          ) : null}

          {kind === 'variance' ? (
            <>
              {numberField(
                '总体标准差 σ',
                pop.sigma,
                0.5,
                (v) => updatePop('sigma', Math.max(0.001, v)),
                '真值方差为 σ²'
              )}
              {numberField('总体均值 μ（只影响抽样）', pop.mu, 1, (v) => updatePop('mu', v))}
            </>
          ) : null}

          {kind === 'proportion' ? (
            <>
              {numberField(
                '总体比例 p（真值）',
                pop.p,
                0.01,
                (v) => updatePop('p', clamp(v, 0.001, 0.999)),
                '必须落在 (0, 1) 内'
              )}
              <span className="form-helper">
                n·p = {fmt(n * pop.p, 3)}，n·(1−p) = {fmt(n * (1 - pop.p), 3)}
                ；两者都应足够大，否则正态近似不可靠。
              </span>
            </>
          ) : null}
        </div>
      </>
    )
  }

  /* ---------------- 页面 ---------------- */

  const coverageBadgeText =
    '经验覆盖率 ' +
    (empirical === null ? '不可得' : fmt(empirical * 100, 4) + '%') +
    ' · 名义 ' +
    fmt(conf * 100, 4) +
    '%'

  const badge = !model.ok ? (
    <span className="limit-status-badge warning">参数不合法，区间不可得</span>
  ) : coverageVerdict.level === 'bad' ? (
    <span className="limit-status-badge warning">{coverageBadgeText}</span>
  ) : (
    <span className="limit-status-badge success">{coverageBadgeText}</span>
  )

  const subtitle = model.ok
    ? '每一条横线是一次抽样得到的区间：绿色盖住了真值 ' +
      model.truthLabel +
      '，朱砂色没盖住；虚线是真值所在位置'
    : '参数不合法，无法构造区间'

  return (
    <div className="experiment-page">
      <PageHeader
        title="数理统计 · 参数估计与置信区间"
        backTo="/subject/probability"
        backLabel="返回概率统计"
      />
      <p className="experiment-lead">
        样本只能给出估计量，真正的参数是未知的。置信区间把估计量和它的抽样误差打包成一个区间： 「有
        95% 的把握说参数落在这个区间里」。这句话的准确含义不是「参数有 95% 的概率在此区间内」，
        而是「用同样方法反复抽样，大约 95% 的区间会盖住真值」。本页把 m 次重复抽样画在图上，
        让这句话变成看得见的覆盖率。
      </p>

      <VisualizationWorkspace
        visualizationTitle="重复抽样下的置信区间"
        controls={
          <ControlPanel
            title="区间设定"
            subtitle="估计目标、置信水平与抽样参数"
            footer={
              <div className="limit-animation-controls">
                <button
                  type="button"
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!model.ok || model.repeats.length === 0}
                >
                  {isPlaying ? '暂停' : '播放抽样'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={showAll}
                  disabled={!model.ok}
                >
                  显示全部
                </button>
                <div className="limit-speed-control">
                  <label>速度</label>
                  <input
                    type="range"
                    min="0.5"
                    max="3"
                    step="0.5"
                    value={animationSpeed}
                    onChange={(e) => setAnimationSpeed(Number(e.target.value))}
                  />
                </div>
                <div className="limit-scrub-control">
                  <label>抽样进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.002"
                    value={progress}
                    onChange={(e) => seek(Number(e.target.value))}
                    disabled={!model.ok}
                  />
                </div>
              </div>
            }
          >
            {renderControls()}
          </ControlPanel>
        }
        visualization={
          <VisualizationCard title={model.kindLabel} subtitle={subtitle} rightAction={badge}>
            <div className="viz-stage">
              {renderReadout()}
              <div className="visualization-plot-wrapper">
                {model.ok ? (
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
                ) : (
                  <ErrorState message={model.issues.join('；')} />
                )}
              </div>
            </div>
          </VisualizationCard>
        }
        infoPanels={
          <>
            <CollapsibleSection title="置信水平到底说了什么" defaultExpanded>
              <p className="info-text conclusion-text">{interpretationText}</p>
              <div className="info-grid">
                <div className="info-item">
                  <span>名义置信水平</span>
                  <span>{fmt(conf, 4)}</span>
                </div>
                <div className="info-item">
                  <span>理论覆盖率（由公式精确算出）</span>
                  <span>
                    {model.theoreticalCoverage === null
                      ? '不可得'
                      : fmt(model.theoreticalCoverage, 4)}
                  </span>
                </div>
                <div className="info-item">
                  <span>经验覆盖率（已画出的 {revealed.length} 次）</span>
                  <span>{empirical === null ? '不可得' : fmt(empirical, 4)}</span>
                </div>
                <div className="info-item">
                  <span>经验覆盖率的抽样标准误</span>
                  <span>{mcStandardError === null ? '不可得' : '±' + fmt(mcStandardError, 4)}</span>
                </div>
                <div className="info-item">
                  <span>未覆盖条数</span>
                  <span>
                    {revealed.length === 0 ? '不可得' : uncoveredCount + ' / ' + revealed.length}
                  </span>
                </div>
                <div className="info-item">
                  <span>参数落在本区间内的概率</span>
                  <span>不可得（参数是固定常数，概率属于区间而不是参数）</span>
                </div>
              </div>
              <p className="viz-note">
                常见误读：「95% 置信区间」= 「参数有 95% 的概率落在这个区间内」。 参数（如总体均值
                μ）是客观存在的常数，不做随机抽样；随机的是区间。
                所以固定样本后只能说「区间含真值」或「不含真值」，谈概率就必须回到「重复抽样」这个层面。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="区间宽度与样本量、置信水平" defaultExpanded>
              <p className="info-text">
                区间宽度由两部分决定：临界值（置信水平越高越宽）与标准误（样本量越大越窄）。
                均值情形的宽度约与 1/√n 成反比，样本量翻两番，宽度只缩到原来的一半左右； 置信水平从
                95% 提到 99%，临界值从 1.96 涨到 2.58，区间随之变宽。
              </p>
              <div className="info-grid">
                <div className="info-item">
                  <span>本图平均宽度</span>
                  <span>{model.avgWidth === null ? '不可得' : fmt(model.avgWidth, 4)}</span>
                </div>
                <div className="info-item">
                  <span>本图理论宽度</span>
                  <span>
                    {model.theoreticalWidth === null ? '不可得' : fmt(model.theoreticalWidth, 4)}
                  </span>
                </div>
                <div className="info-item">
                  <span>宽度随样本量的变化</span>
                  <span>{widthText}</span>
                </div>
                <div className="info-item">
                  <span>临界值</span>
                  <span>{model.criticalText}</span>
                </div>
              </div>
              <p className="viz-note">
                「更窄」不等于「更准」：区间变窄是因为抽样次数变多、标准误变小，
                而不是我们对参数的认识变精确了。区间宽度是估计精度的指标，
                它同时受置信水平与样本量影响，比较两组区间时必须把这两者说清楚。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="适用条件与公式" defaultExpanded>
              <p className="info-text">
                当前公式：<b>{model.formula}</b>。估计目标：{model.kindLabel}。
              </p>
              <div className="info-grid">
                <div className="info-item">
                  <span>临界值</span>
                  <span>{model.criticalText}</span>
                </div>
                <div className="info-item">
                  <span>理论覆盖率</span>
                  <span>
                    {model.theoreticalCoverage === null
                      ? '不可得'
                      : fmt(model.theoreticalCoverage, 4)}
                  </span>
                </div>
              </div>
              {model.notes.map((note) => (
                <p className="viz-note" key={note}>
                  {note}
                </p>
              ))}
              {model.comparison ? (
                <>
                  <p className="info-text">
                    {model.comparison.label}：平均宽度{' '}
                    {model.comparison.width === null ? '不可得' : fmt(model.comparison.width, 4)}{' '}
                    ，理论覆盖率{' '}
                    {model.comparison.theoretical === null
                      ? '不可得'
                      : fmt(model.comparison.theoretical, 4)}{' '}
                    ；本页画的是误用 z 分位数的版本，紫色虚线是同一批样本用 t 分位数得到的正确区间，
                    它在两端都更宽。
                  </p>
                  <p className="viz-note">
                    σ 未知时用 z 分位数是典型的「公式记错」：t 分位数在自由度有限时总比 z 大，
                    把它换成 z 就等于把区间缩窄，代价是覆盖率低于名义水平。
                  </p>
                </>
              ) : null}
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                <span style={{ color: MALACHITE }}>▬</span> 区间盖住了真值
                <br />
                <span style={{ color: CINNABAR }}>▬</span> 区间没盖住真值
                <br />
                <span style={{ color: GAMBOGE }}>┆</span> 真值所在位置（{model.truthLabel}）
                <br />
                <span style={{ color: INK_3 }}>●</span> 点估计（x̄ / p̂ / s²）
                <br />
                <span style={{ color: PURPLE }}>┄</span> 对照：正确做法得到的区间
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="怎么用这个实验" defaultExpanded={false}>
              <p className="info-text">
                1）先点「播放抽样」，看一条条区间是怎样随机地偏离真值的； 2）把 n
                调大，区间会同时变窄、同时更靠近真值，但仍有约 {fmt((1 - conf) * 100, 4)}%
                的次数盖不住； 3）把置信水平从 0.95 调到 0.99，区间变宽，盖住真值的次数变多；
                4）用左边的预设逐个看反例：误读 95%、σ 未知却用 z、样本量过小、n = 1 的退化情形。
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
