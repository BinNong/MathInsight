import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Data } from 'plotly.js'
import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import './ExperimentShared.css'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import { isNumberRecord, parseJsonParam, useShareState } from '../lib/shareState'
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

/* ============================================================
 * 假设检验：全部计算在页面内完成
 *
 * 后端只提供分布模拟接口（lln / clt / distribution），没有假设检验接口，
 * 所以抽样分布、拒绝域、临界值、p 值、两类错误与功效都在这里算：
 *   - 特殊函数（正态 / t / 卡方）用标准数值算法；
 *   - 重复抽样用固定种子的伪随机数（mulberry32），同一组参数结果完全一致；
 *   - 所有结论都由「统计量 vs 临界值」「p 值 vs α」的实际比较推出。
 * ============================================================ */

/** 重复抽样的固定种子：同一参数下每次打开结果一致 */
const SAMPLE_SEED = 20240917

/** 一次实验重复抽样的次数（动画逐个揭示） */
const REPEAT_COUNT = 240

/** 抽样分布曲线的采样点数 */
const CURVE_POINTS = 260

/** 抽样动画走完一遍的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 6000

/** p 值与 α 的边界容差：用来识别「p 恰好等于 α」的边界情形 */
const BOUNDARY_TOL = 1e-6

/** 可选的显著性水平 */
const ALPHA_LEVELS = [0.001, 0.01, 0.05, 0.1]

type TestKind = 'z' | 't' | 'proportion' | 'variance'
type Tail = 'two' | 'left' | 'right'

interface MeanParams {
  mu0: number
  xbar: number
  sigma: number
  n: number
  muTrue: number
}

interface PropParams {
  p0: number
  phat: number
  n: number
  pTrue: number
}

interface VarParams {
  sigma0Sq: number
  s2: number
  n: number
  sigmaTrueSq: number
}

interface TestParams {
  kind: TestKind
  tail: Tail
  alpha: number
  mean: MeanParams
  prop: PropParams
  variance: VarParams
}

/** 拒绝域的一段（观测单位；边界可以是 ±∞） */
interface Region {
  from: number
  to: number
}

/** 一次重复抽样得到的样本统计量 */
interface Repeat {
  value: number
  /** 纵向抖动比例：让散点沿密度曲线散开，不叠在一条线上 */
  jitter: number
  /** 是否落在拒绝域里 */
  inReject: boolean
}

interface TestModel {
  ok: boolean
  issues: string[]
  /** 显著性水平 */
  alpha: number
  kindLabel: string
  statLabel: string
  statFormula: string
  axisLabel: string
  obsLabel: string
  centerLabel: string
  trueLabel: string
  /** 假设值（μ₀ / p₀ / σ₀²） */
  center: number
  /** 真实总体的取值（μ₁ / p₁ / σ₁²），用来算功效 */
  trueCenter: number
  /** 样本统计量（x̄ / p̂ / s²） */
  observed: number
  se: number | null
  statistic: number | null
  /** 临界值（观测单位） */
  critical: number[]
  /** 临界值（检验统计量单位） */
  criticalStat: number[]
  rejectRegions: Region[]
  pValue: number | null
  /** 是否拒绝 H₀（由统计量与临界值的比较推出） */
  reject: boolean | null
  /** p 值与 α 是否落在边界容差内 */
  boundary: boolean
  ci: [number | null, number | null] | null
  /** 第一类错误（弃真）概率 */
  alphaError: number | null
  /** 第二类错误（取伪）概率 */
  betaError: number | null
  /** 功效 1 − β */
  power: number | null
  /** 假设与备择的文字表述 */
  hypothesisText: string
  /** 默认视野：只框住关心区域 */
  view: [number, number]
  grid: number[]
  h0: number[]
  h1: number[]
  h0Peak: number
  h1Peak: number
}

/* ============================================================
 * 特殊函数与分布函数
 * ============================================================ */

/** Lanczos 近似的 log Γ(x) */
function logGamma(z: number): number {
  const c = [
    0.99999999999980993, 676.5203681218851, -1259.1392167224028, 771.32342877765313,
    -176.61502916214059, 12.507343278686905, -0.13857109526572012, 9.9843695780195716e-6,
    1.5056327351493116e-7,
  ]
  if (z < 0.5) return Math.log(Math.PI / Math.sin(Math.PI * z)) - logGamma(1 - z)
  const zz = z - 1
  let sum = c[0]
  for (let i = 1; i < 9; i++) sum += c[i] / (zz + i)
  const t = zz + 7.5
  return 0.5 * Math.log(2 * Math.PI) + (zz + 0.5) * Math.log(t) - t + Math.log(sum)
}

/** 正则化下不完全伽马函数 P(a, x) */
function gammaP(a: number, x: number): number {
  if (!(x > 0)) return 0
  const FPMIN = 1e-300
  if (x < a + 1) {
    let ap = a
    let sum = 1 / a
    let del = sum
    for (let i = 0; i < 800; i++) {
      ap += 1
      del *= x / ap
      sum += del
      if (Math.abs(del) < Math.abs(sum) * 1e-16) break
    }
    return sum * Math.exp(-x + a * Math.log(x) - logGamma(a))
  }
  let b = x + 1 - a
  let c = 1 / FPMIN
  let d = 1 / b
  let h = d
  for (let i = 1; i <= 800; i++) {
    const an = -i * (i - a)
    b += 2
    d = an * d + b
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = b + an / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 1e-16) break
  }
  // 连分数算的是上不完全伽马 Q(a, x) = 1 − P(a, x)，取补才得到 P
  return 1 - Math.exp(-x + a * Math.log(x) - logGamma(a)) * h
}

/** 正则化不完全贝塔函数 I_x(a, b) */
function betaInc(a: number, b: number, x: number): number {
  if (x <= 0) return 0
  if (x >= 1) return 1
  const bt = Math.exp(
    logGamma(a + b) - logGamma(a) - logGamma(b) + a * Math.log(x) + b * Math.log(1 - x)
  )
  if (x < (a + 1) / (a + b + 2)) return (bt * betaCf(a, b, x)) / a
  return 1 - (bt * betaCf(b, a, 1 - x)) / b
}

/** 不完全贝塔函数的连分数展开 */
function betaCf(a: number, b: number, x: number): number {
  const FPMIN = 1e-300
  const qab = a + b
  const qap = a + 1
  const qam = a - 1
  let c = 1
  let d = 1 - (qab * x) / qap
  if (Math.abs(d) < FPMIN) d = FPMIN
  d = 1 / d
  let h = d
  for (let m = 1; m <= 500; m++) {
    const m2 = 2 * m
    let aa = (m * (b - m) * x) / ((qam + m2) * (a + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    h *= d * c
    aa = (-(a + m) * (qab + m) * x) / ((a + m2) * (qap + m2))
    d = 1 + aa * d
    if (Math.abs(d) < FPMIN) d = FPMIN
    c = 1 + aa / c
    if (Math.abs(c) < FPMIN) c = FPMIN
    d = 1 / d
    const del = d * c
    h *= del
    if (Math.abs(del - 1) < 1e-16) break
  }
  return h
}

/** 正态分布的累积分布函数 Φ(z) */
function normalCdf(z: number): number {
  if (!Number.isFinite(z)) return z > 0 ? 1 : 0
  const p = gammaP(0.5, (z * z) / 2)
  return z >= 0 ? 0.5 * (1 + p) : 0.5 * (1 - p)
}

/** 正态分布的密度 */
function normalPdf(x: number, mu: number, sigma: number): number {
  if (!(sigma > 0)) return 0
  const z = (x - mu) / sigma
  return Math.exp((-z * z) / 2) / (sigma * Math.sqrt(2 * Math.PI))
}

/** 标准正态分布的分位数（Acklam 近似 + 一步 Halley 修正） */
function inverseNormalCdf(p: number): number {
  if (p <= 0) return -Infinity
  if (p >= 1) return Infinity
  const a = [
    -3.969683028665376e1, 2.209460984245205e2, -2.759285104469687e2, 1.38357751867269e2,
    -3.066479806614716e1, 2.506628277459239,
  ]
  const b = [
    -5.447609879822406e1, 1.615858368580409e2, -1.556989798598866e2, 6.680131188771972e1,
    -1.328068155288572e1,
  ]
  const c = [
    -7.784894002430293e-3, -3.223964580411365e-1, -2.400758277161838, -2.549732539343734,
    4.374664141464968, 2.938163982698783,
  ]
  const d = [
    7.784695709041462e-3, 3.224671290700398e-1, 2.445134137142996, 3.754408661907416,
  ]
  const pLow = 0.02425
  let x: number
  if (p < pLow) {
    const q = Math.sqrt(-2 * Math.log(p))
    x =
      (((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  } else if (p <= 1 - pLow) {
    const q = p - 0.5
    const r = q * q
    x =
      ((((((a[0] * r + a[1]) * r + a[2]) * r + a[3]) * r + a[4]) * r + a[5]) * q) /
      (((((b[0] * r + b[1]) * r + b[2]) * r + b[3]) * r + b[4]) * r + 1)
  } else {
    const q = Math.sqrt(-2 * Math.log(1 - p))
    x =
      -(((((c[0] * q + c[1]) * q + c[2]) * q + c[3]) * q + c[4]) * q + c[5]) /
      ((((d[0] * q + d[1]) * q + d[2]) * q + d[3]) * q + 1)
  }
  // 一步 Halley 修正，把精度提到接近双精度
  const e = normalCdf(x) - p
  const u = e * Math.sqrt(2 * Math.PI) * Math.exp((x * x) / 2)
  return x - u / (1 + (x * u) / 2)
}

/** t 分布的累积分布函数 */
function tCdf(t: number, df: number): number {
  if (!Number.isFinite(t)) return t > 0 ? 1 : 0
  const x = df / (df + t * t)
  const ib = betaInc(df / 2, 0.5, x)
  return t > 0 ? 1 - 0.5 * ib : 0.5 * ib
}

/** t 分布的分位数（二分法） */
function tQuantile(p: number, df: number): number {
  if (p <= 0) return -Infinity
  if (p >= 1) return Infinity
  const upper = p >= 0.5
  const target = upper ? p : 1 - p
  let lo = 0
  let hi = 400
  for (let i = 0; i < 120; i++) {
    const mid = (lo + hi) / 2
    if (tCdf(mid, df) < target) lo = mid
    else hi = mid
  }
  const q = (lo + hi) / 2
  return upper ? q : -q
}

/** 卡方分布的累积分布函数 */
function chiSquareCdf(x: number, df: number): number {
  if (x <= 0) return 0
  return gammaP(df / 2, x / 2)
}

/** 卡方分布的密度 */
function chiSquarePdf(x: number, df: number): number {
  if (x <= 0) return 0
  const half = df / 2
  return Math.pow(x, half - 1) * Math.exp(-x / 2) / (Math.pow(2, half) * Math.exp(logGamma(half)))
}

/** 卡方分布的分位数（二分法） */
function chiSquareQuantile(p: number, df: number): number {
  if (p <= 0) return 0
  if (p >= 1) return Infinity
  let lo = 0
  let hi = Math.max(200, df * 40)
  for (let i = 0; i < 200; i++) {
    const mid = (lo + hi) / 2
    if (chiSquareCdf(mid, df) < p) lo = mid
    else hi = mid
  }
  return (lo + hi) / 2
}

/* ============================================================
 * 固定种子的伪随机抽样
 * ============================================================ */

/** mulberry32：32 位状态的确定性伪随机数发生器 */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 标准正态随机数（Box–Muller） */
function standardNormal(rng: () => number): number {
  let u = 0
  let v = 0
  while (u <= 1e-12) u = rng()
  while (v <= 1e-12) v = rng()
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v)
}

/** 把色板常量转成半透明填充色，避免在页面里另写十六进制色值 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo
  return Math.min(hi, Math.max(lo, value))
}

function tailLabel(tail: Tail): string {
  if (tail === 'two') return '双侧'
  if (tail === 'left') return '左侧'
  return '右侧'
}

/* ============================================================
 * 检验模型
 * ============================================================ */

/**
 * 按当前参数算出完整的检验模型。
 *
 * 任何一个参数不合法（样本量太小、标准差不为正、比例不满足正态近似条件……）
 * 都会给出中文提示，并且把算不出来的量留成 null（页面上显示「不可得」）。
 */
function buildModel(params: TestParams): TestModel {
  const { kind, tail, alpha } = params
  const issues: string[] = []

  let kindLabel = ''
  let statLabel = ''
  let statFormula = ''
  let axisLabel = ''
  let obsLabel = ''
  let centerLabel = ''
  let trueLabel = ''
  let paramSymbol = ''
  let center = 0
  let trueCenter = 0
  let observed = 0
  let se: number | null = null
  let statistic: number | null = null
  let critical: number[] = []
  let criticalStat: number[] = []
  let rejectRegions: Region[] = []
  let pValue: number | null = null
  let reject: boolean | null = null
  let ci: [number | null, number | null] | null = null
  let betaError: number | null = null
  let density0: (x: number) => number = () => 0
  let density1: (x: number) => number = () => 0
  let scale = 1

  if (kind === 'z' || kind === 't') {
    const { mu0, xbar, sigma, n, muTrue } = params.mean
    kindLabel =
      kind === 'z'
        ? '单正态总体均值检验（σ 已知，z 检验）'
        : '单正态总体均值检验（σ 未知，t 检验）'
    statLabel = kind === 'z' ? 'z' : 't'
    statFormula =
      kind === 'z' ? 'z = (x̄ − μ₀) / (σ / √n)' : 't = (x̄ − μ₀) / (s / √n)，df = n − 1'
    axisLabel = '样本均值 x̄'
    obsLabel = 'x̄'
    centerLabel = 'μ₀'
    trueLabel = 'μ₁'
    paramSymbol = 'μ'
    center = mu0
    trueCenter = muTrue
    observed = xbar

    if (!Number.isFinite(mu0)) issues.push('假设均值 μ₀ 必须是有限数字')
    if (!Number.isFinite(xbar)) issues.push('样本均值 x̄ 必须是有限数字')
    if (!Number.isFinite(sigma) || sigma <= 0)
      issues.push('标准差必须为正数（当前 ≤ 0），标准误 σ/√n 算不出来')
    if (!Number.isInteger(n) || n < 1) issues.push('样本量 n 必须是正整数')
    if (kind === 't' && n < 2)
      issues.push('t 检验至少需要 2 个样本（自由度 df = n − 1 ≥ 1），当前 n = 1，检验统计量不可得')

    if (issues.length === 0) {
      const seValue = sigma / Math.sqrt(n)
      const df = n - 1
      const quantile = (p: number) => (kind === 'z' ? inverseNormalCdf(p) : tQuantile(p, df))
      const cdf = (t: number) => (kind === 'z' ? normalCdf(t) : tCdf(t, df))
      se = seValue
      statistic = (xbar - mu0) / seValue
      const stat = statistic

      if (tail === 'two') {
        const cHi = quantile(1 - alpha / 2)
        const cLo = -cHi
        criticalStat = [cLo, cHi]
        critical = [mu0 + cLo * seValue, mu0 + cHi * seValue]
        rejectRegions = [
          { from: -Infinity, to: critical[0] },
          { from: critical[1], to: Infinity },
        ]
        pValue = 2 * (1 - cdf(Math.abs(stat)))
        const tol = 1e-9 * Math.max(1, Math.abs(cHi))
        reject = stat <= cLo + tol || stat >= cHi - tol
        ci = [xbar - cHi * seValue, xbar + cHi * seValue]
      } else if (tail === 'left') {
        const c = -quantile(1 - alpha)
        criticalStat = [c]
        critical = [mu0 + c * seValue]
        rejectRegions = [{ from: -Infinity, to: critical[0] }]
        pValue = cdf(stat)
        const tol = 1e-9 * Math.max(1, Math.abs(c))
        reject = stat <= c + tol
        ci = [xbar - quantile(1 - alpha) * seValue, null]
      } else {
        const c = quantile(1 - alpha)
        criticalStat = [c]
        critical = [mu0 + c * seValue]
        rejectRegions = [{ from: critical[0], to: Infinity }]
        pValue = 1 - cdf(stat)
        const tol = 1e-9 * Math.max(1, Math.abs(c))
        reject = stat >= c - tol
        ci = [null, xbar + quantile(1 - alpha) * seValue] as [number | null, number | null]
      }

      // 备择总体下统计量的位置 δ：功效 = P(统计量越过拒绝域 | 真实参数)
      const delta = (muTrue - mu0) / seValue
      if (tail === 'two') {
        betaError = normalCdf(criticalStat[1] - delta) - normalCdf(criticalStat[0] - delta)
      } else if (tail === 'left') {
        betaError = 1 - normalCdf(criticalStat[0] - delta)
      } else {
        betaError = normalCdf(criticalStat[0] - delta)
      }

      density0 = (x) => normalPdf(x, mu0, seValue)
      density1 = (x) => normalPdf(x, muTrue, seValue)
      scale = seValue
    }
  } else if (kind === 'proportion') {
    const { p0, phat, n, pTrue } = params.prop
    kindLabel = '单总体比例检验（正态近似 z 检验）'
    statLabel = 'z'
    statFormula = 'z = (p̂ − p₀) / √(p₀(1 − p₀) / n)'
    axisLabel = '样本比例 p̂'
    obsLabel = 'p̂'
    centerLabel = 'p₀'
    trueLabel = 'p₁'
    paramSymbol = 'p'
    center = p0
    trueCenter = pTrue
    observed = phat

    if (!Number.isFinite(p0) || p0 <= 0 || p0 >= 1) issues.push('假设比例 p₀ 必须落在 (0, 1) 内')
    if (!Number.isFinite(phat) || phat < 0 || phat > 1)
      issues.push('样本比例 p̂ 必须落在 [0, 1] 内')
    if (!Number.isFinite(pTrue) || pTrue <= 0 || pTrue >= 1)
      issues.push('真实总体比例 p₁ 必须落在 (0, 1) 内')
    if (!Number.isInteger(n) || n < 1) issues.push('样本量 n 必须是正整数')
    if (Number.isFinite(p0) && Number.isInteger(n) && n >= 1 && (n * p0 < 5 || n * (1 - p0) < 5))
      issues.push(
        `比例检验用正态近似需要 n·p₀ ≥ 5 且 n(1 − p₀) ≥ 5，当前 n·p₀ = ${fmt(n * p0, 3)}、n(1 − p₀) = ${fmt(n * (1 - p0), 3)}`
      )

    if (issues.length === 0) {
      const seValue = Math.sqrt((p0 * (1 - p0)) / n)
      const seTrue = Math.sqrt((pTrue * (1 - pTrue)) / n)
      se = seValue
      statistic = (phat - p0) / seValue
      const stat = statistic

      if (tail === 'two') {
        const cHi = inverseNormalCdf(1 - alpha / 2)
        const cLo = -cHi
        criticalStat = [cLo, cHi]
        critical = [p0 + cLo * seValue, p0 + cHi * seValue]
        rejectRegions = [
          { from: -Infinity, to: critical[0] },
          { from: critical[1], to: Infinity },
        ]
        pValue = 2 * (1 - normalCdf(Math.abs(stat)))
        const tol = 1e-9 * Math.max(1, Math.abs(cHi))
        reject = stat <= cLo + tol || stat >= cHi - tol
        ci = [phat - cHi * seValue, phat + cHi * seValue]
      } else if (tail === 'left') {
        const c = -inverseNormalCdf(1 - alpha)
        criticalStat = [c]
        critical = [p0 + c * seValue]
        rejectRegions = [{ from: -Infinity, to: critical[0] }]
        pValue = normalCdf(stat)
        const tol = 1e-9 * Math.max(1, Math.abs(c))
        reject = stat <= c + tol
        ci = [phat - inverseNormalCdf(1 - alpha) * seValue, null]
      } else {
        const c = inverseNormalCdf(1 - alpha)
        criticalStat = [c]
        critical = [p0 + c * seValue]
        rejectRegions = [{ from: critical[0], to: Infinity }]
        pValue = 1 - normalCdf(stat)
        const tol = 1e-9 * Math.max(1, Math.abs(c))
        reject = stat >= c - tol
        ci = [null, phat + inverseNormalCdf(1 - alpha) * seValue] as [number | null, number | null]
      }

      const delta = (pTrue - p0) / seTrue
      if (tail === 'two') {
        betaError = normalCdf(criticalStat[1] - delta) - normalCdf(criticalStat[0] - delta)
      } else if (tail === 'left') {
        betaError = 1 - normalCdf(criticalStat[0] - delta)
      } else {
        betaError = normalCdf(criticalStat[0] - delta)
      }

      density0 = (x) => normalPdf(x, p0, seValue)
      density1 = (x) => normalPdf(x, pTrue, seTrue)
      scale = seValue
    }
  } else {
    const { sigma0Sq, s2, n, sigmaTrueSq } = params.variance
    kindLabel = '单正态总体方差检验（χ² 检验）'
    statLabel = 'χ²'
    statFormula = 'χ² = (n − 1)s² / σ₀²，df = n − 1'
    axisLabel = '样本方差 s²'
    obsLabel = 's²'
    centerLabel = 'σ₀²'
    trueLabel = 'σ₁²'
    paramSymbol = 'σ²'
    center = sigma0Sq
    trueCenter = sigmaTrueSq
    observed = s2

    if (!Number.isFinite(sigma0Sq) || sigma0Sq <= 0) issues.push('假设方差 σ₀² 必须为正数')
    if (!Number.isFinite(s2) || s2 <= 0) issues.push('样本方差 s² 必须为正数')
    if (!Number.isFinite(sigmaTrueSq) || sigmaTrueSq <= 0)
      issues.push('真实总体方差 σ₁² 必须为正数')
    if (!Number.isInteger(n) || n < 2)
      issues.push('χ² 检验至少需要 2 个样本（自由度 df = n − 1 ≥ 1），当前 n 过小，检验不可得')

    if (issues.length === 0) {
      const df = n - 1
      const u = (df * s2) / sigma0Sq
      statistic = u

      if (tail === 'two') {
        const cLoU = chiSquareQuantile(alpha / 2, df)
        const cHiU = chiSquareQuantile(1 - alpha / 2, df)
        criticalStat = [cLoU, cHiU]
        critical = [(sigma0Sq * cLoU) / df, (sigma0Sq * cHiU) / df]
        rejectRegions = [
          { from: -Infinity, to: critical[0] },
          { from: critical[1], to: Infinity },
        ]
        // 双侧 p 值取较小一侧尾概率的两倍：与等尾拒绝域完全一致（u 恰在临界值上时 p = α）
        pValue = Math.min(1, 2 * Math.min(chiSquareCdf(u, df), 1 - chiSquareCdf(u, df)))
        const tol = 1e-9 * Math.max(1, Math.abs(cHiU))
        reject = u <= cLoU + tol || u >= cHiU - tol
        ci = [(df * s2) / cHiU, (df * s2) / cLoU]
      } else if (tail === 'left') {
        const cHiU = chiSquareQuantile(1 - alpha, df)
        criticalStat = [cHiU]
        critical = [(sigma0Sq * cHiU) / df]
        rejectRegions = [{ from: critical[0], to: Infinity }]
        pValue = 1 - chiSquareCdf(u, df)
        const tol = 1e-9 * Math.max(1, Math.abs(cHiU))
        reject = u >= cHiU - tol
        ci = [(df * s2) / cHiU, null]
      } else {
        const cLoU = chiSquareQuantile(alpha, df)
        criticalStat = [cLoU]
        critical = [(sigma0Sq * cLoU) / df]
        rejectRegions = [{ from: -Infinity, to: critical[0] }]
        pValue = chiSquareCdf(u, df)
        const tol = 1e-9 * Math.max(1, Math.abs(cLoU))
        reject = u <= cLoU + tol
        ci = [null, (df * s2) / cLoU] as [number | null, number | null]
      }

      // 真实方差下：(df)s²/σ₁² ~ χ²(df)，于是检验统计量整体按 λ = σ₁²/σ₀² 缩放
      const lambda = sigmaTrueSq / sigma0Sq
      if (tail === 'two') {
        betaError =
          chiSquareCdf(criticalStat[1] / lambda, df) - chiSquareCdf(criticalStat[0] / lambda, df)
      } else if (tail === 'left') {
        betaError = chiSquareCdf(criticalStat[0] / lambda, df)
      } else {
        betaError = 1 - chiSquareCdf(criticalStat[0] / lambda, df)
      }

      density0 = (x) => chiSquarePdf((df * x) / sigma0Sq, df) * (df / sigma0Sq)
      density1 = (x) => chiSquarePdf((df * x) / sigmaTrueSq, df) * (df / sigmaTrueSq)
      scale = sigma0Sq * 0.8
    }
  }

  const ok = issues.length === 0
  const boundary = ok && pValue !== null && Math.abs(pValue - alpha) <= BOUNDARY_TOL

  // 默认视野：只框住关心区域（拒绝域边界、样本统计量、真实总体取值）
  let view: [number, number] = [0, 1]
  let grid: number[] = []
  let h0: number[] = []
  let h1: number[] = []
  let h0Peak = 1
  let h1Peak = 1

  if (ok) {
    const padFactor = kind === 'variance' ? 1.2 : 1.6
    const spanFactor = kind === 'variance' ? 2.2 : 3.2
    const trueForView = clamp(trueCenter, center - 5 * scale, center + 5 * scale)
    const candidates = [center, observed, trueForView, ...critical].filter((v) =>
      Number.isFinite(v)
    )
    let lo = Math.min(...candidates)
    let hi = Math.max(...candidates)
    lo = Math.min(lo - padFactor * scale, center - spanFactor * scale)
    hi = Math.max(hi + padFactor * scale, center + spanFactor * scale)
    // 样本方差不可能为负，视野不要框到负数区间
    if (kind === 'variance') lo = Math.max(0, lo)
    if (!Number.isFinite(lo) || !Number.isFinite(hi) || hi <= lo) {
      lo = center - 1
      hi = center + 1
    }
    view = [lo, hi]
    grid = Array.from({ length: CURVE_POINTS }, (_, i) => lo + ((hi - lo) * i) / (CURVE_POINTS - 1))
    h0 = grid.map(density0)
    h1 = grid.map(density1)
    h0Peak = Math.max(...h0)
    h1Peak = Math.max(...h1)
  }

  const hypothesisText =
    `H₀: ${paramSymbol} = ${fmt(center, 4)}；H₁: ${paramSymbol} ${tail === 'two' ? '≠' : tail === 'left' ? '<' : '>'} ${fmt(center, 4)}`

  return {
    ok,
    issues,
    alpha,
    kindLabel,
    statLabel,
    statFormula,
    axisLabel,
    obsLabel,
    centerLabel,
    trueLabel,
    center,
    trueCenter,
    observed,
    se,
    statistic,
    critical,
    criticalStat,
    rejectRegions,
    pValue,
    reject,
    boundary,
    ci,
    alphaError: ok ? alpha : null,
    betaError,
    power: betaError === null ? null : 1 - betaError,
    hypothesisText,
    view,
    grid,
    h0,
    h1,
    h0Peak,
    h1Peak,
  }
}

/**
 * 在 H₀ 下重复抽样，得到样本统计量的一串取值。
 *
 * 固定种子 → 同一组参数下每次结果完全一致；这些点用来估计「第一类错误
 * 概率」的经验值，也给动画提供可逐个揭示的内容。
 */
function buildRepeats(params: TestParams, rejectRegions: Region[]): Repeat[] {
  const rng = mulberry32(SAMPLE_SEED)
  const out: Repeat[] = []
  const { kind } = params

  if (kind === 'z' || kind === 't') {
    const { mu0, sigma, n } = params.mean
    const seValue = sigma / Math.sqrt(n)
    for (let i = 0; i < REPEAT_COUNT; i++) {
      out.push({
        value: mu0 + seValue * standardNormal(rng),
        jitter: 0.12 + 0.78 * rng(),
        inReject: false,
      })
    }
  } else if (kind === 'proportion') {
    const { p0, n } = params.prop
    const seValue = Math.sqrt((p0 * (1 - p0)) / n)
    for (let i = 0; i < REPEAT_COUNT; i++) {
      out.push({
        value: p0 + seValue * standardNormal(rng),
        jitter: 0.12 + 0.78 * rng(),
        inReject: false,
      })
    }
  } else {
    const { sigma0Sq, n } = params.variance
    const df = n - 1
    for (let i = 0; i < REPEAT_COUNT; i++) {
      let sum = 0
      for (let j = 0; j < df; j++) {
        const z = standardNormal(rng)
        sum += z * z
      }
      out.push({
        value: (sigma0Sq * sum) / df,
        jitter: 0.12 + 0.78 * rng(),
        inReject: false,
      })
    }
  }

  for (const item of out) {
    item.inReject = rejectRegions.some((region) => item.value > region.from && item.value < region.to)
  }
  return out
}

/* ============================================================
 * 预设
 * ============================================================ */

const DEFAULT_MEAN: MeanParams = { mu0: 100, xbar: 103, sigma: 15, n: 100, muTrue: 103 }
const DEFAULT_PROP: PropParams = { p0: 0.1, phat: 0.13, n: 64, pTrue: 0.13 }
const DEFAULT_VAR: VarParams = { sigma0Sq: 16, s2: 40, n: 30, sigmaTrueSq: 25 }

interface Preset {
  id: string
  name: string
  description: string
  kind: TestKind
  tail: Tail
  alpha: number
  mean?: Partial<MeanParams>
  prop?: Partial<PropParams>
  variance?: Partial<VarParams>
}

/**
 * 预设刻意包含反例与退化情形：
 * 第一类错误、α 过小几乎拒不掉、p 值恰好等于 α 的边界、功效太低导致漏检、
 * n = 1 时自由度不足。
 */
const PRESETS: Preset[] = [
  {
    id: 'iq',
    name: '经典：IQ 均值',
    description: 'σ 已知、n = 100，样本均值偏离假设值 3 分',
    kind: 'z',
    tail: 'two',
    alpha: 0.05,
    mean: { mu0: 100, xbar: 103, sigma: 15, n: 100, muTrue: 103 },
  },
  {
    id: 'type1',
    name: '反例：第一类错误',
    description: '真实均值就等于假设均值（μ₁ = μ₀），H₀ 其实成立',
    kind: 'z',
    tail: 'two',
    alpha: 0.05,
    mean: { mu0: 100, xbar: 103, sigma: 15, n: 100, muTrue: 100 },
  },
  {
    id: 'alpha-small',
    name: '反例：α = 0.001',
    description: '显著性水平取到 0.001，同样的数据几乎不可能被拒绝',
    kind: 'z',
    tail: 'two',
    alpha: 0.001,
    mean: { mu0: 100, xbar: 103, sigma: 15, n: 100, muTrue: 103 },
  },
  {
    id: 'boundary',
    name: '边界：p 值 = α',
    description: '样本统计量恰好落在临界值上，p 值与 α 相等',
    kind: 'z',
    tail: 'two',
    alpha: 0.05,
    mean: {
      mu0: 100,
      xbar: 100 + inverseNormalCdf(0.975) * 3,
      sigma: 15,
      n: 25,
      muTrue: 100,
    },
  },
  {
    id: 'low-power',
    name: '反例：功效太低漏检',
    description: '真实均值是 103，但 n 只有 4，检验几乎不可能发现它',
    kind: 'z',
    tail: 'right',
    alpha: 0.05,
    mean: { mu0: 100, xbar: 103, sigma: 15, n: 4, muTrue: 103 },
  },
  {
    id: 't-small',
    name: '小样本 t 检验',
    description: 'n = 12、σ 未知，用 t 检验（df = 11）',
    kind: 't',
    tail: 'two',
    alpha: 0.05,
    mean: { mu0: 100, xbar: 106, sigma: 8, n: 12, muTrue: 106 },
  },
  {
    id: 'n1',
    name: '退化：n = 1',
    description: 't 检验需要 df = n − 1 ≥ 1，n = 1 时检验统计量不可得',
    kind: 't',
    tail: 'two',
    alpha: 0.05,
    mean: { mu0: 100, xbar: 100, sigma: 15, n: 1, muTrue: 100 },
  },
  {
    id: 'proportion',
    name: '比例：转化率 13%',
    description: 'p₀ = 10%，观测比例 13%，样本量 64',
    kind: 'proportion',
    tail: 'right',
    alpha: 0.05,
    prop: { p0: 0.1, phat: 0.13, n: 64, pTrue: 0.13 },
  },
  {
    id: 'variance',
    name: '方差：s² = 40',
    description: '假设 σ₀² = 16，样本方差 40，样本量 30',
    kind: 'variance',
    tail: 'two',
    alpha: 0.05,
    variance: { sigma0Sq: 16, s2: 40, n: 30, sigmaTrueSq: 25 },
  },
]

/* ============================================================
 * 页面
 * ============================================================ */

export default function HypothesisTesting() {
  // 分享状态：检验类型、尾型、显著性水平与三组样本参数编码进 URL，
  // 复制链接即可复现同一张检验图。数值对象用 JSON 传，形状不符一律回退默认。
  const { initial: shared, publish: publishShare } = useShareState({
    kind: 'z',
    tail: 'two',
    alpha: 0.05,
    mean: JSON.stringify(DEFAULT_MEAN),
    prop: JSON.stringify(DEFAULT_PROP),
    varc: JSON.stringify(DEFAULT_VAR),
  })
  const SHARED_KINDS: TestKind[] = ['z', 't', 'proportion', 'variance']
  const SHARED_TAILS: Tail[] = ['two', 'left', 'right']
  const sharedKind = (SHARED_KINDS as string[]).includes(shared.kind)
    ? (shared.kind as TestKind)
    : 'z'
  const sharedTail = (SHARED_TAILS as string[]).includes(shared.tail)
    ? (shared.tail as Tail)
    : 'two'
  const sharedAlpha = Math.min(0.5, Math.max(0.001, shared.alpha))
  const sharedMean = parseJsonParam(shared.mean, DEFAULT_MEAN, isNumberRecord(DEFAULT_MEAN))
  const sharedProp = parseJsonParam(shared.prop, DEFAULT_PROP, isNumberRecord(DEFAULT_PROP))
  const sharedVar = parseJsonParam(shared.varc, DEFAULT_VAR, isNumberRecord(DEFAULT_VAR))
  const sharedChanged =
    sharedKind !== 'z' ||
    sharedTail !== 'two' ||
    sharedAlpha !== 0.05 ||
    sharedMean !== DEFAULT_MEAN ||
    sharedProp !== DEFAULT_PROP ||
    sharedVar !== DEFAULT_VAR
  const [kind, setKind] = useState<TestKind>(sharedKind)
  const [tail, setTail] = useState<Tail>(sharedTail)
  const [alpha, setAlpha] = useState(sharedAlpha)
  const [meanCase, setMeanCase] = useState<MeanParams>(sharedMean)
  const [propCase, setPropCase] = useState<PropParams>(sharedProp)
  const [varCase, setVarCase] = useState<VarParams>(sharedVar)
  // 参数来自链接时不属于任何预设，与手动改参数后的行为保持一致
  const [activePreset, setActivePreset] = useState<string>(sharedChanged ? '' : 'iq')

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      kind,
      tail,
      alpha,
      mean: JSON.stringify(meanCase),
      prop: JSON.stringify(propCase),
      varc: JSON.stringify(varCase),
    })
  }, [kind, tail, alpha, meanCase, propCase, varCase, publishShare])
  const [animationSpeed, setAnimationSpeed] = useState(1)

  // 动画状态：progress 0→1 决定揭示了多少次重复抽样
  const [progress, setProgress] = useState(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const progressRef = useRef(1)

  // 用户当前的缩放 / 平移视图：重渲染时保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  const params = useMemo<TestParams>(
    () => ({ kind, tail, alpha, mean: meanCase, prop: propCase, variance: varCase }),
    [kind, tail, alpha, meanCase, propCase, varCase]
  )

  const model = useMemo(() => buildModel(params), [params])

  const repeats = useMemo(
    () => (model.ok ? buildRepeats(params, model.rejectRegions) : []),
    [params, model]
  )

  // 真实总体取值的滑动范围：跟着假设值与波动大小走
  const muTrueRange = useMemo(() => {
    const span = Math.max(Math.abs(meanCase.sigma), 1e-6) * 3
    return { lo: meanCase.mu0 - span, hi: meanCase.mu0 + span }
  }, [meanCase.mu0, meanCase.sigma])

  const pTrueRange = useMemo(() => {
    const lo = Math.max(0.002, propCase.p0 - 0.3)
    const hi = Math.min(0.998, propCase.p0 + 0.3)
    return { lo, hi }
  }, [propCase.p0])

  const varTrueRange = useMemo(() => {
    const lo = varCase.sigma0Sq * 0.15
    const hi = varCase.sigma0Sq * 3
    return { lo, hi }
  }, [varCase.sigma0Sq])

  // 范围变化后把真实取值夹回区间内，避免滑块与数字对不上
  useEffect(() => {
    setMeanCase((prev) => ({ ...prev, muTrue: clamp(prev.muTrue, muTrueRange.lo, muTrueRange.hi) }))
  }, [muTrueRange.lo, muTrueRange.hi])

  useEffect(() => {
    setPropCase((prev) => ({ ...prev, pTrue: clamp(prev.pTrue, pTrueRange.lo, pTrueRange.hi) }))
  }, [pTrueRange.lo, pTrueRange.hi])

  useEffect(() => {
    setVarCase((prev) => ({
      ...prev,
      sigmaTrueSq: clamp(prev.sigmaTrueSq, varTrueRange.lo, varTrueRange.hi),
    }))
  }, [varTrueRange.lo, varTrueRange.hi])

  // 换参数时：回到默认视野，动画回到起点
  useEffect(() => {
    setViewRange(null)
    progressRef.current = 1
    setProgress(1)
    setIsPlaying(false)
  }, [params])

  // 抽样动画：requestAnimationFrame 按时间推进进度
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

  const togglePlay = () => {
    if (!model.ok) return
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

  /** 手动定位：拖动滑块把抽样停在任意时刻 */
  const seek = useCallback((value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }, [])

  const applyPreset = (preset: Preset) => {
    setKind(preset.kind)
    setTail(preset.tail)
    setAlpha(preset.alpha)
    setMeanCase({ ...DEFAULT_MEAN, ...(preset.mean ?? {}) })
    setPropCase({ ...DEFAULT_PROP, ...(preset.prop ?? {}) })
    setVarCase({ ...DEFAULT_VAR, ...(preset.variance ?? {}) })
    setActivePreset(preset.id)
  }

  const updateMean = (key: keyof MeanParams, value: number) => {
    setActivePreset('')
    setMeanCase((prev) => ({ ...prev, [key]: value }))
  }
  const updateProp = (key: keyof PropParams, value: number) => {
    setActivePreset('')
    setPropCase((prev) => ({ ...prev, [key]: value }))
  }
  const updateVar = (key: keyof VarParams, value: number) => {
    setActivePreset('')
    setVarCase((prev) => ({ ...prev, [key]: value }))
  }

  const revealedCount = Math.round(progress * repeats.length)
  const revealedRepeats = repeats.slice(0, revealedCount)
  const rejectedCount = revealedRepeats.filter((item) => item.inReject).length
  const empiricalAlpha = revealedCount > 0 ? rejectedCount / revealedCount : null

  /* ---------------- 图上的数据 ---------------- */

  const plotData = useMemo<Data[]>(() => {
    if (!model.ok) return []
    const traces: Data[] = []

    const inReject = (x: number) =>
      model.rejectRegions.some((region) => x > region.from && x < region.to)

    // H₁ 曲线在接受域下的面积 = 第二类错误 β
    const acceptX: number[] = []
    const acceptY: number[] = []
    // H₁ 曲线在拒绝域下的面积 = 功效 1 − β
    const powerX: number[] = []
    const powerY: number[] = []
    model.grid.forEach((x, i) => {
      const y = model.h1[i]
      if (inReject(x)) {
        powerX.push(x)
        powerY.push(y)
        acceptX.push(NaN)
        acceptY.push(NaN)
      } else {
        acceptX.push(x)
        acceptY.push(y)
        powerX.push(NaN)
        powerY.push(NaN)
      }
    })

    traces.push({
      type: 'scatter',
      mode: 'lines',
      x: acceptX,
      y: acceptY,
      fill: 'tozeroy',
      fillcolor: withAlpha(MALACHITE, 0.22),
      line: { color: withAlpha(MALACHITE, 0.22), width: 0 },
      hoverinfo: 'skip',
      showlegend: false,
    })
    traces.push({
      type: 'scatter',
      mode: 'lines',
      x: powerX,
      y: powerY,
      fill: 'tozeroy',
      fillcolor: withAlpha(PURPLE, 0.3),
      line: { color: withAlpha(PURPLE, 0.3), width: 0 },
      hoverinfo: 'skip',
      showlegend: false,
    })

    // H₀ 下重复抽样得到的样本统计量
    const shown = repeats.slice(0, revealedCount)
    if (shown.length > 0) {
      traces.push({
        type: 'scatter',
        mode: 'markers',
        x: shown.map((item) => item.value),
        y: shown.map((item) => {
          const index = model.grid.findIndex((x) => x >= item.value)
          const density = index >= 0 ? model.h0[index] : 0
          return density * item.jitter
        }),
        marker: { color: withAlpha(INK_3, 0.55), size: 5 },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // H₀ 与 H₁ 的抽样分布
    traces.push({
      type: 'scatter',
      mode: 'lines',
      x: model.grid,
      y: model.h0,
      line: { color: INDIGO, width: 2 },
      hovertemplate: 'H₀ 密度 %{y:.4f}<extra></extra>',
      showlegend: false,
    })
    traces.push({
      type: 'scatter',
      mode: 'lines',
      x: model.grid,
      y: model.h1,
      line: { color: PURPLE, width: 2, dash: 'dash' },
      hovertemplate: '真实总体下的密度 %{y:.4f}<extra></extra>',
      showlegend: false,
    })

    // 样本统计量的落点
    const observedIndex = model.grid.findIndex((x) => x >= model.observed)
    const observedY = observedIndex >= 0 ? model.h0[observedIndex] : 0
    traces.push({
      type: 'scatter',
      mode: 'markers',
      x: [model.observed],
      y: [observedY],
      marker: { color: GAMBOGE, size: 11, symbol: 'circle', line: { color: INK, width: 1 } },
      hovertemplate: '样本统计量 %{x:.4f}<extra></extra>',
      showlegend: false,
    })

    return traces
  }, [model, repeats, revealedCount])

  const annotations = useMemo<any[]>(() => {
    if (!model.ok) return []
    const items: any[] = []
    const axisLo = viewRange?.x[0] ?? model.view[0]
    const axisHi = viewRange?.x[1] ?? model.view[1]
    const span = axisHi - axisLo

    const anchorFor = (x: number) => {
      if (x < axisLo + span * 0.18) return 'left'
      if (x > axisHi - span * 0.18) return 'right'
      return 'center'
    }

    // 临界值
    model.critical.forEach((value, index) => {
      items.push({
        x: value,
        y: 0.97,
        xref: 'x',
        yref: 'paper',
        text:
          model.critical.length > 1
            ? `临界值 ${index === 0 ? 'c₁' : 'c₂'} = ${fmt(value, 4)}`
            : `临界值 c = ${fmt(value, 4)}`,
        ...labelStyle(CINNABAR, { xanchor: anchorFor(value), yanchor: 'top' }),
      })
    })

    // 样本统计量落点
    items.push({
      x: model.observed,
      y: 0.87,
      xref: 'x',
      yref: 'paper',
      text: `样本 ${model.obsLabel} = ${fmt(model.observed, 4)}`,
      ...labelStyle(GAMBOGE, { xanchor: anchorFor(model.observed), yanchor: 'top' }),
    })

    // p 值
    items.push({
      x: model.observed,
      y: 0.78,
      xref: 'x',
      yref: 'paper',
      text: `p = ${model.pValue === null ? '不可得' : fmt(model.pValue, 4)}`,
      ...labelStyle(INK, { xanchor: anchorFor(model.observed), yanchor: 'top' }),
    })

    // 拒绝域与接受域
    model.rejectRegions.forEach((region) => {
      const from = Math.max(region.from, axisLo)
      const to = Math.min(region.to, axisHi)
      if (to <= from) return
      items.push({
        x: (from + to) / 2,
        y: 0.13,
        xref: 'x',
        yref: 'paper',
        text: `拒绝域（α = ${model.alpha}）`,
        ...labelStyle(CINNABAR, { xanchor: 'center', yanchor: 'bottom' }),
      })
    })

    // 接受域 = 拒绝域的补集：双侧时是两条临界值之间，单侧时是一侧的无穷区间
    let acceptFrom = -Infinity
    let acceptTo = Infinity
    if (model.rejectRegions.length >= 2) {
      acceptFrom = model.rejectRegions[0].to
      acceptTo = model.rejectRegions[model.rejectRegions.length - 1].from
    } else if (model.rejectRegions.length === 1) {
      const region = model.rejectRegions[0]
      if (region.from === -Infinity) acceptFrom = region.to
      else acceptTo = region.from
    }
    const labelFrom = Math.max(acceptFrom, axisLo)
    const labelTo = Math.min(acceptTo, axisHi)
    if (labelTo > labelFrom && model.betaError !== null) {
      items.push({
        x: (labelFrom + labelTo) / 2,
        y: 0.13,
        xref: 'x',
        yref: 'paper',
        text: `接受域（β = ${fmt(model.betaError, 4)}）`,
        ...labelStyle(MALACHITE, { xanchor: 'center', yanchor: 'bottom' }),
      })
    }

    // 置信区间
    if (model.ci) {
      const ciLo = model.ci[0] === null ? axisLo : model.ci[0]
      const ciHi = model.ci[1] === null ? axisHi : model.ci[1]
      items.push({
        x: (ciLo + ciHi) / 2,
        y: 0.04,
        xref: 'x',
        yref: 'paper',
        text: `1 − α 置信区间`,
        ...labelStyle(INK_2, { xanchor: 'center', yanchor: 'bottom' }),
      })
    }

    // 两条密度曲线的名字
    items.push({
      x: model.center,
      y: model.h0Peak * 1.04,
      xref: 'x',
      yref: 'y',
      text: 'H₀ 下的抽样分布',
      ...labelStyle(INDIGO, { xanchor: 'center', yanchor: 'bottom' }),
    })
    if (model.trueCenter >= axisLo && model.trueCenter <= axisHi) {
      items.push({
        x: model.trueCenter,
        y: model.h1Peak * 1.04,
        xref: 'x',
        yref: 'y',
        text: `真实 ${model.trueLabel} 下的抽样分布`,
        ...labelStyle(PURPLE, { xanchor: 'center', yanchor: 'bottom' }),
      })
    }

    return items
  }, [model, viewRange])

  const layout: any = useMemo(() => {
    if (!model.ok) return {}
    const axisLo = viewRange?.x[0] ?? model.view[0]
    const axisHi = viewRange?.x[1] ?? model.view[1]
    const peak = Math.max(model.h0Peak, model.h1Peak, 1e-9)
    const shapes: any[] = []

    // 拒绝域
    model.rejectRegions.forEach((region) => {
      const from = Math.max(region.from, axisLo)
      const to = Math.min(region.to, axisHi)
      if (to <= from) return
      shapes.push({
        type: 'rect',
        xref: 'x',
        yref: 'paper',
        x0: from,
        x1: to,
        y0: 0,
        y1: 1,
        fillcolor: withAlpha(CINNABAR, 0.12),
        line: { width: 0 },
        layer: 'below',
      })
    })

    // 临界值
    model.critical.forEach((value) => {
      shapes.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: value,
        x1: value,
        y0: 0,
        y1: 1,
        line: { color: CINNABAR, width: 1.5, dash: 'dash' },
      })
    })

    // 假设值中心线
    shapes.push({
      type: 'line',
      xref: 'x',
      yref: 'paper',
      x0: model.center,
      x1: model.center,
      y0: 0,
      y1: 1,
      line: { color: withAlpha(INK_3, 0.8), width: 1.2, dash: 'dot' },
    })

    // 样本统计量
    shapes.push({
      type: 'line',
      xref: 'x',
      yref: 'paper',
      x0: model.observed,
      x1: model.observed,
      y0: 0,
      y1: 1,
      line: { color: GAMBOGE, width: 2 },
    })

    // 置信区间
    if (model.ci) {
      const ciLo = model.ci[0] === null ? axisLo : model.ci[0]
      const ciHi = model.ci[1] === null ? axisHi : model.ci[1]
      shapes.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: ciLo,
        x1: ciHi,
        y0: 0.015,
        y1: 0.015,
        line: { color: AZURITE, width: 5 },
      })
    }

    return {
      // uirevision：同一类检验内保留用户的缩放
      uirevision: 'hypothesis-' + params.kind,
      xaxis: axisWithView(
        { title: model.axisLabel, zeroline: false, showspikes: false },
        viewRange?.x ?? model.view
      ),
      yaxis: axisWithView(
        { title: '概率密度', zeroline: false, showspikes: false },
        viewRange?.y ?? [0, peak * 1.28]
      ),
      showlegend: false,
      hovermode: 'closest',
      dragmode: 'pan',
      editable: false,
      autosize: true,
      annotations,
      shapes,
      margin: { t: 16, r: 24, b: 48, l: 64 },
    }
  }, [model, viewRange, annotations, params.kind])

  /* ---------------- 文案 ---------------- */

  const criticalText = useMemo(() => {
    if (!model.ok || model.critical.length === 0) return '不可得'
    return model.critical.map((value) => fmt(value, 4)).join(' / ')
  }, [model])

  const statText = model.statistic === null ? '不可得' : fmt(model.statistic, 4)
  const pText = model.pValue === null ? '不可得' : fmt(model.pValue, 4)
  const seText = model.se === null ? '不可得' : fmt(model.se, 4)

  const ciText = useMemo(() => {
    if (!model.ok || !model.ci) return '不可得'
    const [lo, hi] = model.ci
    const left = lo === null ? '−∞' : fmt(lo, 4)
    const right = hi === null ? '+∞' : fmt(hi, 4)
    return `[${left}, ${right}]`
  }, [model])

  const conclusionText = useMemo(() => {
    if (!model.ok) {
      return `当前参数下检验无法计算：${model.issues.join('；')}。请调整参数后再看结论。`
    }
    const parts: string[] = []
    const stat = model.statistic === null ? '不可得' : fmt(model.statistic, 4)
    const p = model.pValue === null ? '不可得' : fmt(model.pValue, 4)
    const pLeAlpha = model.pValue !== null && model.pValue <= model.alpha

    if (model.reject) {
      if (pLeAlpha) {
        parts.push(
          `${model.statLabel} = ${stat} 越过临界值 ${criticalText}，落入拒绝域；p = ${p} ≤ α = ${model.alpha}，因此拒绝 H₀（${model.hypothesisText}）。`
        )
      } else {
        parts.push(
          `${model.statLabel} = ${stat} 越过临界值 ${criticalText}，落入拒绝域；此时 p = ${p} 与 α = ${model.alpha} 只差浮点误差，属于边界情形，仍按拒绝域的构造拒绝 H₀。`
        )
      }
    } else if (pLeAlpha) {
      parts.push(
        `${model.statLabel} = ${stat} 未越过临界值 ${criticalText}；p = ${p} 与 α = ${model.alpha} 落在浮点误差的边界上，按临界值判断不拒绝 H₀。`
      )
    } else {
      parts.push(
        `${model.statLabel} = ${stat} 未越过临界值 ${criticalText}，落在接受域内；p = ${p} > α = ${model.alpha}，因此不拒绝 H₀（${model.hypothesisText}）。`
      )
    }

    if (model.boundary) {
      parts.push('注意：p 值与 α 几乎相等，属于边界情形，结论对四舍五入极其敏感。')
    }

    const sameTruth = Math.abs(model.trueCenter - model.center) <= 1e-9 * Math.max(1, Math.abs(model.center))
    if (sameTruth && model.reject) {
      parts.push(
        `此时真实总体的 ${model.centerLabel.replace('₀', '')} 与假设值相同，H₀ 其实成立，却仍然被拒绝 —— 这正是一次第一类错误（弃真）。`
      )
    }
    if (!sameTruth && !model.reject) {
      parts.push(
        `此时真实总体的取值与假设值不同（H₀ 为假），却没有被拒绝 —— 这是一次第二类错误（取伪 / 漏检）。`
      )
    }

    return parts.join(' ')
  }, [model, criticalText])

  const kindNote = useMemo(() => {
    if (params.kind === 'z') {
      return 'z 检验要求总体近似正态且标准差 σ 已知；标准误 SE = σ/√n，统计量 z = (x̄ − μ₀)/SE 在 H₀ 下服从标准正态分布。'
    }
    if (params.kind === 't') {
      return 't 检验用于 σ 未知（用样本标准差 s 代替）的小样本情形；统计量 t = (x̄ − μ₀)/(s/√n) 在 H₀ 下服从自由度 df = n − 1 的 t 分布，样本量越小临界值越大。功效按备择总体下的正态近似计算（自由度较大时与精确值很接近）。'
    }
    if (params.kind === 'proportion') {
      return '比例检验用正态近似：要求 n·p₀ ≥ 5 且 n(1 − p₀) ≥ 5，此时 p̂ 近似服从 N(p₀, p₀(1 − p₀)/n)，统计量 z = (p̂ − p₀)/√(p₀(1 − p₀)/n)。'
    }
    return '方差检验要求总体近似正态；(n − 1)s²/σ₀² 在 H₀ 下服从自由度 df = n − 1 的卡方分布。'
  }, [params.kind])

  /* ---------------- 读数条 ---------------- */

  const renderReadout = () => (
    <div className="viz-readout" aria-label="假设检验实时读数">
      <div className="viz-readout-head">
        <span className="viz-readout-title">当前检验</span>
        <span className="viz-readout-formula">{model.statFormula}</span>
      </div>

      <span className="viz-readout-side" style={{ color: INDIGO }}>
        设定
      </span>
      <span className="viz-readout-cell">
        检验：<b>{model.kindLabel.split('（')[0]}</b>
      </span>
      <span className="viz-readout-cell">
        {tailLabel(params.tail)}检验，样本量 n ={' '}
        <b>
          {params.kind === 'proportion'
            ? propCase.n
            : params.kind === 'variance'
              ? varCase.n
              : meanCase.n}
        </b>
      </span>
      <span className="viz-readout-cell">
        显著性水平 α = <b>{alpha}</b>
      </span>

      <span className="viz-readout-side" style={{ color: AZURITE }}>
        统计量
      </span>
      <span className="viz-readout-cell">
        样本 {model.obsLabel} = <b>{fmt(model.observed, 4)}</b>
      </span>
      <span className="viz-readout-cell">
        {model.statLabel} = <b>{statText}</b>
      </span>
      <span className="viz-readout-cell">
        标准误 = <b>{seText}</b>
      </span>

      <span className="viz-readout-side" style={{ color: CINNABAR }}>
        判定
      </span>
      <span className="viz-readout-cell">
        临界值 = <b>{criticalText}</b>
      </span>
      <span className="viz-readout-cell">
        p 值 = <b>{pText}</b>
      </span>
      <span className={'viz-readout-cell ' + (model.reject === null ? '' : model.reject ? 'bad' : 'ok')}>
        {model.reject === null
          ? '参数不合法，判定不可得'
          : model.reject
            ? '统计量落入拒绝域'
            : '统计量落在接受域'}
      </span>

      <span className="viz-readout-side" style={{ color: MALACHITE }}>
        两类错误
      </span>
      <span className="viz-readout-cell">
        第一类错误 α = <b>{model.alphaError === null ? '不可得' : fmt(model.alphaError, 4)}</b>
      </span>
      <span className="viz-readout-cell">
        第二类错误 β = <b>{model.betaError === null ? '不可得' : fmt(model.betaError, 4)}</b>
      </span>
      <span className="viz-readout-cell">
        功效 1 − β = <b>{model.power === null ? '不可得' : fmt(model.power, 4)}</b>
      </span>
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
          <div className="preset-chips">
            {PRESETS.map((preset) => (
              <button
                key={preset.id}
                type="button"
                className={'preset-chip' + (activePreset === preset.id ? ' active' : '')}
                title={preset.description}
                onClick={() => applyPreset(preset)}
              >
                {preset.name}
              </button>
            ))}
          </div>
        </div>

        <div className="form-group">
          <label>检验类型</label>
          <select
            className="form-select"
            value={params.kind}
            onChange={(e) => {
              setKind(e.target.value as TestKind)
              setActivePreset('')
            }}
          >
            <option value="z">均值检验 z（σ 已知）</option>
            <option value="t">均值检验 t（σ 未知）</option>
            <option value="proportion">比例检验（p̂ 与 p₀）</option>
            <option value="variance">方差检验（s² 与 σ₀²）</option>
          </select>
        </div>

        <div className="form-group">
          <label>备择假设方向</label>
          <select
            className="form-select"
            value={params.tail}
            onChange={(e) => {
              setTail(e.target.value as Tail)
              setActivePreset('')
            }}
          >
            <option value="two">双侧：参数 ≠ 假设值</option>
            <option value="left">左侧：参数 &lt; 假设值</option>
            <option value="right">右侧：参数 &gt; 假设值</option>
          </select>
        </div>

        <div className="form-section">
          <h4 className="form-section-title">显著性水平 α</h4>
          <div className="preset-chips">
            {ALPHA_LEVELS.map((level) => (
              <button
                key={level}
                type="button"
                className={'preset-chip' + (alpha === level ? ' active' : '')}
                onClick={() => {
                  setAlpha(level)
                  setActivePreset('')
                }}
              >
                α = {level}
              </button>
            ))}
          </div>
          <span className="form-helper">
            α 是「H₀ 成立却仍被拒绝」的概率上限；α 越小越难拒绝，也越难发现真实差异。
          </span>
        </div>

        <div className="form-section">
          <h4 className="form-section-title">参数</h4>

          {params.kind === 'z' || params.kind === 't' ? (
            <>
              {numberField('假设均值 μ₀', meanCase.mu0, 0.5, (v) => updateMean('mu0', v))}
              {numberField('样本均值 x̄', meanCase.xbar, 0.5, (v) => updateMean('xbar', v))}
              {numberField(
                params.kind === 'z' ? '标准差 σ（已知）' : '样本标准差 s（σ 的估计）',
                meanCase.sigma,
                0.5,
                (v) => updateMean('sigma', v),
                '必须为正数，否则标准误算不出来'
              )}
              {numberField('样本量 n', meanCase.n, 1, (v) => updateMean('n', v), 't 检验需要 n ≥ 2')}
              <div className="form-group">
                <label>
                  真实总体均值 μ₁：{fmt(meanCase.muTrue, 3)}
                </label>
                <input
                  type="range"
                  min={muTrueRange.lo}
                  max={muTrueRange.hi}
                  step={(muTrueRange.hi - muTrueRange.lo) / 240}
                  value={clamp(meanCase.muTrue, muTrueRange.lo, muTrueRange.hi)}
                  onChange={(e) => updateMean('muTrue', Number(e.target.value))}
                />
                <span className="form-helper">拖动它看功效怎么变：μ₁ = μ₀ 时 H₀ 成立，μ₁ 离得越远越容易查出差异。</span>
              </div>
            </>
          ) : null}

          {params.kind === 'proportion' ? (
            <>
              {numberField('假设比例 p₀', propCase.p0, 0.01, (v) => updateProp('p0', v), '必须落在 (0, 1) 内')}
              {numberField('样本比例 p̂', propCase.phat, 0.01, (v) => updateProp('phat', v), '成功次数 k = ' + Math.round(propCase.phat * propCase.n))}
              {numberField('样本量 n', propCase.n, 1, (v) => updateProp('n', v), '需满足 n·p₀ ≥ 5 且 n(1 − p₀) ≥ 5')}
              <div className="form-group">
                <label>
                  真实总体比例 p₁：{fmt(propCase.pTrue, 3)}
                </label>
                <input
                  type="range"
                  min={pTrueRange.lo}
                  max={pTrueRange.hi}
                  step={(pTrueRange.hi - pTrueRange.lo) / 200}
                  value={clamp(propCase.pTrue, pTrueRange.lo, pTrueRange.hi)}
                  onChange={(e) => updateProp('pTrue', Number(e.target.value))}
                />
              </div>
            </>
          ) : null}

          {params.kind === 'variance' ? (
            <>
              {numberField('假设方差 σ₀²', varCase.sigma0Sq, 1, (v) => updateVar('sigma0Sq', v), '必须为正数')}
              {numberField('样本方差 s²', varCase.s2, 1, (v) => updateVar('s2', v), '必须为正数')}
              {numberField('样本量 n', varCase.n, 1, (v) => updateVar('n', v), '自由度 df = n − 1')}
              <div className="form-group">
                <label>
                  真实总体方差 σ₁²：{fmt(varCase.sigmaTrueSq, 3)}
                </label>
                <input
                  type="range"
                  min={varTrueRange.lo}
                  max={varTrueRange.hi}
                  step={(varTrueRange.hi - varTrueRange.lo) / 200}
                  value={clamp(varCase.sigmaTrueSq, varTrueRange.lo, varTrueRange.hi)}
                  onChange={(e) => updateVar('sigmaTrueSq', Number(e.target.value))}
                />
              </div>
            </>
          ) : null}
        </div>
      </>
    )
  }

  /* ---------------- 页面 ---------------- */

  const badge = !model.ok ? null : model.reject ? (
    <span className="limit-status-badge warning">统计量落入拒绝域</span>
  ) : (
    <span className="limit-status-badge success">统计量落在接受域</span>
  )

  return (
    <div className="experiment-page">
      <PageHeader title="数理统计 · 假设检验" backTo="/subject/probability" backLabel="返回概率统计" />
      <p className="experiment-lead">
        一个样本均值偏离了假设值，这算不算「显著」？假设检验用抽样分布回答这个问题：如果原假设成立，看到当前结果的概率有多大（p 值）？
        p 值与显著性水平 α 比较，就决定了统计量是否落进拒绝域。图上同时画出 H₀ 与真实总体下的两条抽样分布，
        于是第一类错误（弃真）α、第二类错误（取伪）β 与功效 1−β 都能一眼看出来。
      </p>

      <VisualizationWorkspace
        visualizationTitle="抽样分布、拒绝域与功效"
        controls={
          <ControlPanel
            title="检验设定"
            subtitle="均值 / 比例 / 方差检验"
            footer={
              <div className="limit-animation-controls">
                <button
                  type="button"
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!model.ok}
                >
                  {isPlaying ? '暂停' : '播放抽样'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={!model.ok}
                >
                  复位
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
          <VisualizationCard
            title={`${model.kindLabel} · ${tailLabel(params.tail)}检验`}
            subtitle="实线是原假设 H₀ 成立时样本统计量的抽样分布，虚线是真实总体下的分布；朱砂色是拒绝域"
            rightAction={badge ?? undefined}
          >
            <div className="viz-stage">
              {renderReadout()}
              <div className="visualization-plot-wrapper">
                {model.ok ? (
                  <Plot
                    data={plotData}
                    layout={layout}
                    config={{ responsive: true, scrollZoom: true }}
                    onRelayout={(event: any) => {
                      const next = readViewRange(event, viewRange)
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
            <CollapsibleSection title="检验结论" defaultExpanded>
              <p className="info-text conclusion-text">{conclusionText}</p>
              <div className="info-grid">
                <div className="info-item">
                  <span>检验统计量 {model.statLabel}</span>
                  <span>{statText}</span>
                </div>
                <div className="info-item">
                  <span>p 值</span>
                  <span>{pText}</span>
                </div>
                <div className="info-item">
                  <span>临界值</span>
                  <span>{criticalText}</span>
                </div>
                <div className="info-item">
                  <span>标准误</span>
                  <span>{seText}</span>
                </div>
                <div className="info-item">
                  <span>1 − α 置信区间</span>
                  <span>{ciText}</span>
                </div>
                <div className="info-item">
                  <span>重复抽样</span>
                  <span>
                    {model.ok ? `${revealedCount} / ${repeats.length} 次` : '不可得'}
                  </span>
                </div>
              </div>
              <p className="viz-note">
                结论由「统计量与临界值」「p 值与 α」两次实际比较得出，图中朱砂色阴影就是由同一个 α 画出的拒绝域；
                样本统计量落在阴影里就拒绝 H₀，落在阴影外就不拒绝 H₀。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="两类错误与功效" defaultExpanded>
              <p className="info-text">
                第一类错误（弃真）是「H₀ 其实成立，却被拒绝」；第二类错误（取伪）是「H₀ 其实不成立，却被放过」。
                拒绝域的面积被设计成恰好等于 α，所以第一类错误的概率就是 α；
                而 β 取决于真实参数离假设值有多远，功效 1 − β 就是「真的存在差异时能查出来的概率」。
              </p>
              <div className="info-grid">
                <div className="info-item">
                  <span>第一类错误（弃真）α</span>
                  <span>{model.alphaError === null ? '不可得' : fmt(model.alphaError, 4)}</span>
                </div>
                <div className="info-item">
                  <span>第二类错误（取伪）β</span>
                  <span>{model.betaError === null ? '不可得' : fmt(model.betaError, 4)}</span>
                </div>
                <div className="info-item">
                  <span>功效 1 − β</span>
                  <span>{model.power === null ? '不可得' : fmt(model.power, 4)}</span>
                </div>
                <div className="info-item">
                  <span>
                    真实总体 {model.trueLabel}
                  </span>
                  <span>{fmt(model.trueCenter, 4)}</span>
                </div>
                <div className="info-item">
                  <span>经验第一类错误率</span>
                  <span>
                    {empiricalAlpha === null ? '不可得' : fmt(empiricalAlpha, 4)}{' '}
                    （{rejectedCount} / {revealedCount} 次落入拒绝域）
                  </span>
                </div>
                <div className="info-item">
                  <span>假设与备择</span>
                  <span>{model.hypothesisText}</span>
                </div>
              </div>
              <p className="viz-note">
                拖动左侧「真实总体 {model.trueLabel}」滑块：真实取值离假设值越远，紫色区域（功效）越大、绿色区域（β）越小；
                把真实取值调回假设值，功效就降到 α 附近——那就是第一类错误的来源。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="如何解读 p 值">
              <p className="info-text">
                p 值不是「原假设为真的概率」，而是「假设原假设成立时，出现当前这样极端（或更极端）结果的概率」。
                p 值很小说明当前数据在原假设下很不可能出现，于是我们拒绝原假设；p 值不小只说明「证据不够」，
                不等于证明了原假设成立。p 值与 α 几乎相等时结论极其脆弱，属于边界情形。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="检验前提与数据来源">
              <p className="info-text">{kindNote}</p>
              <p className="info-text">
                图上的灰色散点是页面在 H₀ 下做的 {REPEAT_COUNT} 次重复抽样，用来直观看到「有多少比例的抽样会落进拒绝域」；
                这也正是第一类错误 α 的经验来源。散点位置随参数变化，但同一组参数下每次打开完全一致。
              </p>
              <p className="viz-note">
                数据由页面本地固定种子抽样生成（seed = {SAMPLE_SEED}），非后端接口：后端只提供分布模拟接口，没有假设检验接口，
                抽样分布、拒绝域、p 值与功效都在本页内按标准数值算法算出。
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
