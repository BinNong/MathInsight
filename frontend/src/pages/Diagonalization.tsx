/**
 * 相似对角化交互实验页
 *
 * A = PΛP⁻¹，全部数值在前端本地算：
 *   1. 由 tr A、det A 求 2×2 的特征值（判别式 Δ = tr² − 4det）；
 *   2. 对每个实特征值解 (A − λI)v = 0 的零空间，得到特征向量方向；
 *   3. 「是否存在两个线性无关的特征向量」决定能否对角化：
 *      特征值互异 → 必然可对角化；重特征值 → 看几何重数；复特征值 → 实数域内不可；
 *   4. P 取特征向量为列，Λ = diag(λ₁, λ₂)，P⁻¹ 用 2×2 伴随矩阵公式算，
 *      再验证 A − PΛP⁻¹ ≈ 0。
 *
 * 两种模式：
 *   几何：网格与单位圆在 A 下的像；特征向量方向上 A 就是「拉伸 λ 倍」；
 *   幂：  Aⁿ = PΛⁿP⁻¹ 与 λ₁ⁿ、λ₂ⁿ 的关系（只对可对角化矩阵有效）。
 *
 * 特征向量的符号不唯一（v 与 −v 等价），所以图上只画方向线。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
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
import { useShareState } from '../lib/shareState'

/** 二维向量 */
interface Vec2 {
  x: number
  y: number
}

/** 2×2 矩阵 [[a, b], [c, d]] */
interface Mat2 {
  a: number
  b: number
  c: number
  d: number
}

/** 复数（特征值可能是复共轭对） */
interface Complex2 {
  re: number
  im: number
}

/** 演示模式：几何（网格的像）/ 幂（Aⁿ） */
type DiagMode = 'geom' | 'power'

/** 虚线样式 */
type DashStyle = 'solid' | 'dot' | 'dash' | 'longdash' | 'dashdot'

/** 一条 trace 的描述：只写本页真正用到的字段 */
interface Trace {
  x?: Array<number | null>
  y?: Array<number | null>
  type?: 'scatter'
  mode?: 'lines' | 'markers' | 'lines+markers'
  name?: string
  fill?: 'toself' | 'tonexty'
  fillcolor?: string
  line?: { color?: string; width?: number; dash?: DashStyle }
  marker?: {
    color?: string
    size?: number
    symbol?: string
    line?: { color?: string; width?: number }
  }
  hovertemplate?: string
  hoverinfo?: string
  showlegend?: boolean
}

/** 图上标注：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

/** 一次特征分析的完整结果 */
interface EigenAnalysis {
  /** 迹 tr A */
  trace: number
  /** 行列式 det A */
  det: number
  /** 判别式 Δ = tr² − 4det */
  disc: number
  /** 特征值 λ₁ */
  lambda1: Complex2
  /** 特征值 λ₂ */
  lambda2: Complex2
  /** 特征值是否都是实数 */
  spectrumReal: boolean
  /** 是否可对角化（依据：是否存在两个线性无关的实特征向量） */
  diagonalizable: boolean
  /** 判定理由 */
  reason: string
  /** 短理由（读数条里用） */
  shortReason: string
  /** 第一个特征向量（复特征值时为 null） */
  v1: Vec2 | null
  /** 第二个特征向量（复特征值或只有一个特征方向时为 null） */
  v2: Vec2 | null
  /** P：特征向量为列 */
  P: Mat2 | null
  /** Λ = diag(λ₁, λ₂) */
  Lambda: Mat2 | null
  /** P⁻¹ */
  Pinv: Mat2 | null
  /** ‖A − PΛP⁻¹‖_F */
  residual: number | null
  /** 特征向量的自校验残差 max‖Av − λv‖ */
  eigenResidual: number | null
  /** P 是否为正交矩阵 */
  orthogonal: boolean
  /** 几何重数（线性无关特征向量的个数） */
  geometricMultiplicity: number
}

/** 判定「零」的相对容差 */
const TOL = 1e-10

/** 一轮演示动画的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 6500

/** 网格的分划线位置（正方形 [-1, 1]² 上的横竖线） */
const GRID_LINES = [-1, -0.5, 0, 0.5, 1]

/** 单位圆的采样点数 */
const CIRCLE_POINTS = 121

/** 特征方向线的画线长度 */
const EIGEN_LINE_LENGTH = 1.6

/** 幂次上限 */
const MAX_POWER = 12

/** 十六进制色值转成带透明度的 rgba，填充块用得上 */
function withAlpha(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function identityMat(): Mat2 {
  return { a: 1, b: 0, c: 0, d: 1 }
}

function matMul(x: Mat2, y: Mat2): Mat2 {
  return {
    a: x.a * y.a + x.b * y.c,
    b: x.a * y.b + x.b * y.d,
    c: x.c * y.a + x.d * y.c,
    d: x.c * y.b + x.d * y.d,
  }
}

function matAdd(x: Mat2, y: Mat2): Mat2 {
  return { a: x.a + y.a, b: x.b + y.b, c: x.c + y.c, d: x.d + y.d }
}

function matScale(x: Mat2, k: number): Mat2 {
  return { a: x.a * k, b: x.b * k, c: x.c * k, d: x.d * k }
}

function matSub(x: Mat2, y: Mat2): Mat2 {
  return { a: x.a - y.a, b: x.b - y.b, c: x.c - y.c, d: x.d - y.d }
}

function matApply(m: Mat2, v: Vec2): Vec2 {
  return { x: m.a * v.x + m.b * v.y, y: m.c * v.x + m.d * v.y }
}

function matTrace(m: Mat2): number {
  return m.a + m.d
}

function matDet(m: Mat2): number {
  return m.a * m.d - m.b * m.c
}

function matFrobenius(m: Mat2): number {
  return Math.hypot(m.a, m.b, m.c, m.d)
}

/** 2×2 矩阵的秩 */
function matRank(m: Mat2): number {
  const scale = Math.max(Math.abs(m.a), Math.abs(m.b), Math.abs(m.c), Math.abs(m.d), 1)
  if (Math.abs(m.a) + Math.abs(m.b) + Math.abs(m.c) + Math.abs(m.d) < TOL * scale) return 0
  if (Math.abs(matDet(m)) < TOL * scale * scale) return 1
  return 2
}

/** 矩阵的幂：二分幂算法，与 numpy.linalg.matrix_power 一致 */
function matPow(m: Mat2, exponent: number): Mat2 {
  let result = identityMat()
  let base = m
  let e = Math.max(0, Math.trunc(exponent))
  while (e > 0) {
    if (e & 1) result = matMul(result, base)
    base = matMul(base, base)
    e >>= 1
  }
  return result
}

/** 复数的整数次幂（极坐标形式） */
function complexPow(c: Complex2, exponent: number): Complex2 {
  const r = Math.hypot(c.re, c.im)
  if (r === 0) return { re: 0, im: 0 }
  const theta = Math.atan2(c.im, c.re)
  const rk = Math.pow(r, exponent)
  return { re: rk * Math.cos(exponent * theta), im: rk * Math.sin(exponent * theta) }
}

/**
 * 求实特征值 λ 对应的零空间方向。
 *
 * 2×2 矩阵的行 (p, q) 的零向量是 (−q, p)；两行在 λ 是特征值时彼此相关，
 * 所以任取一行都成立；取范数较大的那行可以避开数值上的病态。
 * 返回 null 表示 A − λI ≈ 0，即 A = λI，此时整个平面都是特征空间。
 */
function nullVector(m: Mat2, lambda: number): Vec2 | null {
  const p = m.a - lambda
  const q = m.b
  const r = m.c
  const s = m.d - lambda
  const n1 = Math.hypot(p, q)
  const n2 = Math.hypot(r, s)
  if (Math.max(n1, n2) < TOL) return null
  const raw = n1 >= n2 ? { x: -q, y: p } : { x: -s, y: r }
  const len = Math.hypot(raw.x, raw.y)
  if (len < TOL) return null
  const u = { x: raw.x / len, y: raw.y / len }
  // 符号约定：首个非零分量为正
  if (u.x < -1e-12 || (Math.abs(u.x) <= 1e-12 && u.y < 0)) {
    return { x: -u.x, y: -u.y }
  }
  return u
}

/** 由两个特征向量与两个特征值拼出 P、Λ、P⁻¹ 并做残差验证 */
function buildDecomposition(
  m: Mat2,
  v1: Vec2,
  v2: Vec2,
  l1: number,
  l2: number
): {
  P: Mat2 | null
  Lambda: Mat2 | null
  Pinv: Mat2 | null
  residual: number | null
  orthogonal: boolean
} {
  const P: Mat2 = { a: v1.x, b: v2.x, c: v1.y, d: v2.y }
  const detP = matDet(P)
  const scale = Math.max(Math.abs(P.a), Math.abs(P.b), Math.abs(P.c), Math.abs(P.d), 1)
  if (Math.abs(detP) < TOL * scale) {
    // 两个特征向量几乎共线：P 不可逆，分解不存在
    return { P: null, Lambda: null, Pinv: null, residual: null, orthogonal: false }
  }
  const Lambda: Mat2 = { a: l1, b: 0, c: 0, d: l2 }
  const Pinv: Mat2 = {
    a: P.d / detP,
    b: -P.b / detP,
    c: -P.c / detP,
    d: P.a / detP,
  }
  const rebuilt = matMul(matMul(P, Lambda), Pinv)
  const residual = matFrobenius(matSub(m, rebuilt))
  // 正交性：PᵀP 是否等于单位阵
  const p00 = P.a * P.a + P.c * P.c
  const p01 = P.a * P.b + P.c * P.d
  const p11 = P.b * P.b + P.d * P.d
  const orthogonal = Math.abs(p00 - 1) < 1e-9 && Math.abs(p01) < 1e-9 && Math.abs(p11 - 1) < 1e-9
  return { P, Lambda, Pinv, residual, orthogonal }
}

/**
 * 由矩阵本身求出特征值、特征向量与可对角化信息。
 *
 * 判定完全由数据给出：先看判别式，再看零空间维数（几何重数）。
 */
function analyzeEigen(m: Mat2): EigenAnalysis {
  const trace = matTrace(m)
  const det = matDet(m)
  const disc = trace * trace - 4 * det
  const scale = Math.max(Math.abs(m.a), Math.abs(m.b), Math.abs(m.c), Math.abs(m.d), 1)
  const discTol = TOL * scale * scale

  const base = {
    trace,
    det,
    disc,
    P: null as Mat2 | null,
    Lambda: null as Mat2 | null,
    Pinv: null as Mat2 | null,
    residual: null as number | null,
    orthogonal: false,
  }

  // 一对复共轭根：实数域内没有实特征向量
  if (disc < -discTol) {
    const re = trace / 2
    const im = Math.sqrt(-disc) / 2
    return {
      ...base,
      lambda1: { re, im },
      lambda2: { re, im: -im },
      spectrumReal: false,
      diagonalizable: false,
      reason:
        '特征值是一对复共轭根（判别式 Δ < 0）：实数域内没有实特征向量，因此不能对角化' +
        '（在复数域内可以对角化，本页只讨论实数域）。',
      shortReason: '复共轭根：实数域内不可',
      v1: null,
      v2: null,
      eigenResidual: null,
      geometricMultiplicity: 0,
    }
  }

  // 特征值互异：两个特征向量必然线性无关
  if (disc > discTol) {
    const l1 = (trace + Math.sqrt(disc)) / 2
    const l2 = (trace - Math.sqrt(disc)) / 2
    const v1 = nullVector(m, l1)
    const v2 = nullVector(m, l2)
    if (!v1 || !v2) {
      return {
        ...base,
        lambda1: { re: l1, im: 0 },
        lambda2: { re: l2, im: 0 },
        spectrumReal: true,
        diagonalizable: false,
        reason: '特征向量求解失败（数值上零空间为空），按不可对角化处理。',
        shortReason: '特征向量不可得',
        v1: null,
        v2: null,
        eigenResidual: null,
        geometricMultiplicity: 0,
      }
    }
    const dec = buildDecomposition(m, v1, v2, l1, l2)
    const eigenResidual = Math.max(vecResidual(m, v1, l1), vecResidual(m, v2, l2))
    return {
      ...base,
      ...dec,
      lambda1: { re: l1, im: 0 },
      lambda2: { re: l2, im: 0 },
      spectrumReal: true,
      diagonalizable: dec.P !== null,
      reason: '两个互不相同的实特征值（Δ > 0）：它们的特征向量必然线性无关，所以一定可对角化。',
      shortReason: '特征值互异：必然可对角化',
      v1,
      v2,
      eigenResidual,
      geometricMultiplicity: 2,
    }
  }

  // 重特征值：能不能对角化只看几何重数
  const lambda = trace / 2
  const v = nullVector(m, lambda)
  if (v === null) {
    // A = λI：整个平面都是特征空间
    const e1: Vec2 = { x: 1, y: 0 }
    const e2: Vec2 = { x: 0, y: 1 }
    const dec = buildDecomposition(m, e1, e2, lambda, lambda)
    return {
      ...base,
      ...dec,
      lambda1: { re: lambda, im: 0 },
      lambda2: { re: lambda, im: 0 },
      spectrumReal: true,
      diagonalizable: dec.P !== null,
      reason:
        '特征值二重 λ = ' +
        fmt(lambda, 4) +
        '，但零空间的维数是 2（A = λI），几何重数 2，因此仍然可以对角化。',
      shortReason: '重特征值但几何重数 2：可对角化',
      v1: e1,
      v2: e2,
      eigenResidual: vecResidual(m, e1, lambda),
      geometricMultiplicity: 2,
    }
  }
  return {
    ...base,
    lambda1: { re: lambda, im: 0 },
    lambda2: { re: lambda, im: 0 },
    spectrumReal: true,
    diagonalizable: false,
    reason:
      '重特征值 λ = ' +
      fmt(lambda, 4) +
      '，但零空间只有一维（几何重数 1），找不到两个线性无关的特征向量，因此不可对角化。',
    shortReason: '重特征值且只有一个特征方向',
    v1: v,
    v2: null,
    eigenResidual: vecResidual(m, v, lambda),
    geometricMultiplicity: 1,
  }
}

/** 特征向量的自校验：‖Av − λv‖ */
function vecResidual(m: Mat2, v: Vec2, lambda: number): number {
  const av = matApply(m, v)
  return Math.hypot(av.x - lambda * v.x, av.y - lambda * v.y)
}

/** 矩阵写成可读文本 */
function matText(m: Mat2): string {
  return '[[' + fmt(m.a, 4) + ', ' + fmt(m.b, 4) + '], [' + fmt(m.c, 4) + ', ' + fmt(m.d, 4) + ']]'
}

/** 向量写成可读文本 */
function vecText(v: Vec2): string {
  return '(' + fmt(v.x, 4) + ', ' + fmt(v.y, 4) + ')'
}

/** 复数写成 a ± bi */
function formatComplex(c: Complex2): string {
  if (Math.abs(c.im) < 1e-9) return fmt(c.re, 4)
  return fmt(c.re, 4) + ' ± ' + fmt(Math.abs(c.im), 4) + 'i'
}

/** 特征多项式：λ² − (tr A)λ + det A = 0 */
function charPolyText(tr: number, det: number): string {
  const trText = fmt(tr, 4)
  const detText = fmt(det, 4)
  let text = 'λ²'
  if (trText !== '0') {
    text += trText.startsWith('-') ? ` + ${trText.slice(1)}λ` : ` − ${trText}λ`
  }
  if (detText !== '0') {
    text += detText.startsWith('-') ? ` − ${detText.slice(1)}` : ` + ${detText}`
  }
  return text + ' = 0'
}

/** 预设矩阵：附一句说明，让人一眼看出它代表哪一类 */
interface PresetExample {
  key: string
  label: string
  description: string
  matrix: Mat2
}

const PRESET_GROUPS: Array<{ title: string; items: PresetExample[] }> = [
  {
    title: '典型例子',
    items: [
      {
        key: 'distinct',
        label: '特征值互异',
        description: 'A = [[2, 1], [0, 3]]：λ₁ = 3，λ₂ = 2，特征向量必然线性无关 → 一定可对角化',
        matrix: { a: 2, b: 1, c: 0, d: 3 },
      },
      {
        key: 'symmetric',
        label: '实对称矩阵',
        description: 'A = [[2, 1], [1, 2]]：λ = 3, 1，特征向量正交 → 可正交对角化（PᵀP = I）',
        matrix: { a: 2, b: 1, c: 1, d: 2 },
      },
      {
        key: 'projection',
        label: '投影矩阵',
        description: 'A = [[1, 0], [0, 0]]：λ = 1, 0，把整个平面压到一条轴上',
        matrix: { a: 1, b: 0, c: 0, d: 0 },
      },
      {
        key: 'unit',
        label: '单位矩阵',
        description: 'A = I：λ = 1, 1，几何重数 2，A 本身就是对角矩阵',
        matrix: { a: 1, b: 0, c: 0, d: 1 },
      },
    ],
  },
  {
    title: '反例与退化',
    items: [
      {
        key: 'jordan',
        label: '不可对角化（Jordan 块）',
        description: 'A = [[1, 1], [0, 1]]：重特征值 λ = 1 却只有一个特征方向 → 不可对角化',
        matrix: { a: 1, b: 1, c: 0, d: 1 },
      },
      {
        key: 'scalar',
        label: '重特征值仍可对角化',
        description: 'A = 2I：λ = 2 二重但几何重数 2 → 仍可对角化（说明「互异」只是充分条件）',
        matrix: { a: 2, b: 0, c: 0, d: 2 },
      },
      {
        key: 'complex',
        label: '复特征值',
        description: 'A = [[0, −1], [1, 0]]：λ = ±i，实数域内没有实特征向量 → 不可对角化',
        matrix: { a: 0, b: -1, c: 1, d: 0 },
      },
      {
        key: 'nilpotent',
        label: '幂零矩阵',
        description: 'A = [[0, 1], [0, 0]]：λ = 0, 0 但 A ≠ 0 → 不可对角化，且 A² = 0',
        matrix: { a: 0, b: 1, c: 0, d: 0 },
      },
      {
        key: 'zero',
        label: '零矩阵（完全退化）',
        description: 'A = 0：λ = 0, 0，特征空间是整个平面，Aⁿ = 0（n ≥ 1）',
        matrix: { a: 0, b: 0, c: 0, d: 0 },
      },
    ],
  },
]

export default function Diagonalization() {
  // 分享状态：矩阵四个元素、演示模式与幂次编码进 URL，复制链接即可复现这张图。
  // 初值先过一遍本页的校验与控件范围，坏链接回退到默认而不是把页面带进报错态。
  const { initial: shared, publish: publishShare } = useShareState({
    a: 2,
    b: 1,
    c: 0,
    d: 3,
    m: 0,
    n: 6,
  })
  const clampEntry = (value: number): number =>
    Number.isFinite(value) ? Math.min(10, Math.max(-10, value)) : 0

  const [matrix, setMatrix] = useState<Mat2>({
    a: clampEntry(shared.a),
    b: clampEntry(shared.b),
    c: clampEntry(shared.c),
    d: clampEntry(shared.d),
  })
  const [mode, setMode] = useState<DiagMode>(shared.m === 1 ? 'power' : 'geom')
  const [powerN, setPowerN] = useState(() => Math.round(Math.min(MAX_POWER, Math.max(1, shared.n))))

  // 动画：进度 0→1，默认铺满（直接看到终态），按播放才从头演示
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(1)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)

  // 用户当前的缩放 / 平移视图：重渲染时保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 矩阵来自链接时不属于任何预设
  const [activePreset, setActivePreset] = useState<string>('distinct')

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      a: matrix.a,
      b: matrix.b,
      c: matrix.c,
      d: matrix.d,
      m: mode === 'power' ? 1 : 0,
      n: powerN,
    })
  }, [matrix, mode, powerN, publishShare])

  // 换矩阵或换模式时回到自动定标（两种模式的坐标系含义不同）
  useEffect(() => {
    setViewRange(null)
  }, [matrix, mode])

  // 换矩阵时暂停演示并回到终态
  useEffect(() => {
    setIsPlaying(false)
    progressRef.current = 1
    setProgress(1)
  }, [matrix])

  // 演示动画：按时间推进进度
  useEffect(() => {
    if (!isPlaying) return undefined
    let frame = 0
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
      frame = requestAnimationFrame(tick)
    }

    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [isPlaying, speed])

  const togglePlay = useCallback(() => {
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }, [isPlaying])

  const resetAnimation = useCallback(() => {
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }, [])

  const seek = useCallback((value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }, [])

  const handleMatrixChange = useCallback((field: keyof Mat2, value: number) => {
    if (!Number.isFinite(value)) return
    setActivePreset('')
    setMatrix((prev) => ({ ...prev, [field]: value }))
  }, [])

  const applyPreset = useCallback((preset: PresetExample) => {
    setActivePreset(preset.key)
    setMatrix(preset.matrix)
  }, [])

  /** 特征分析结果 */
  const analysis = useMemo(() => analyzeEigen(matrix), [matrix])

  /** 相似对照矩阵 B = S A S⁻¹（S 取固定的单位上三角阵，恒可逆） */
  const similarPair = useMemo(() => {
    const S: Mat2 = { a: 1, b: 1, c: 0, d: 1 }
    const Sinv: Mat2 = { a: 1, b: -1, c: 0, d: 1 }
    const B = matMul(matMul(S, matrix), Sinv)
    return { S, B, analysisB: analyzeEigen(B) }
  }, [matrix])

  /** 当前进度下的中间矩阵 A(t) = (1 − t)I + tA */
  const currentMatrix = useMemo(() => {
    const t = progress
    return matAdd(matScale(identityMat(), 1 - t), matScale(matrix, t))
  }, [matrix, progress])

  /** 几何模式：当前进度下两个特征方向上的伸缩倍数 */
  const stretch = useMemo(() => {
    const t = progress
    const s1 = analysis.v1 && analysis.spectrumReal ? 1 - t + t * analysis.lambda1.re : null
    const s2 = analysis.v2 && analysis.spectrumReal ? 1 - t + t * analysis.lambda2.re : null
    return { s1, s2 }
  }, [analysis, progress])

  /** 幂模式：当前进度对应的幂次 k */
  const currentK = useMemo(
    () => Math.min(powerN, Math.round(progress * powerN)),
    [progress, powerN]
  )

  /** 幂模式：A^k、Λ^k 以及两者的残差 */
  const powerData = useMemo(() => {
    const k = currentK
    const Ak = matPow(matrix, k)
    const lam1k = complexPow(analysis.lambda1, k)
    const lam2k = complexPow(analysis.lambda2, k)
    const norm = matFrobenius(Ak)
    let residual: number | null = null
    if (analysis.P && analysis.Lambda && analysis.Pinv) {
      const LambdaK: Mat2 = { a: lam1k.re, b: 0, c: 0, d: lam2k.re }
      residual = matFrobenius(matSub(Ak, matMul(matMul(analysis.P, LambdaK), analysis.Pinv)))
    }
    // 相对残差：n 大时 Aᵏ 的量级也会变大，绝对值不如相对值说明问题
    const relativeResidual = residual === null ? null : residual / Math.max(norm, 1e-300)
    return { Ak, lam1k, lam2k, norm, residual, relativeResidual }
  }, [matrix, currentK, analysis])

  /** 幂次 n（控件里的目标幂次）处的残差：说明栏用，与动画进度无关 */
  const powerResidualAtN = useMemo<number | null>(() => {
    if (!analysis.P || !analysis.Pinv || !analysis.spectrumReal) return null
    const l1 = complexPow(analysis.lambda1, powerN)
    const l2 = complexPow(analysis.lambda2, powerN)
    const LambdaK: Mat2 = { a: l1.re, b: 0, c: 0, d: l2.re }
    const Ak = matPow(matrix, powerN)
    return matFrobenius(matSub(Ak, matMul(matMul(analysis.P, LambdaK), analysis.Pinv)))
  }, [matrix, powerN, analysis])

  /**
   * 幂模式的对数增长曲线：‖A^k‖ 与 |λ₁|^k、|λ₂|^k。
   * 可对角化时 ‖A^k‖ 与 max|λ|^k 同阶；Jordan 块这类不可对角化的矩阵会多出多项式因子。
   */
  const growth = useMemo(() => {
    const mod1 = Math.hypot(analysis.lambda1.re, analysis.lambda1.im)
    const mod2 = Math.hypot(analysis.lambda2.re, analysis.lambda2.im)
    const x: number[] = []
    const normRaw: number[] = []
    const l1Raw: number[] = []
    const l2Raw: number[] = []
    for (let k = 0; k <= powerN; k++) {
      x.push(k)
      normRaw.push(matFrobenius(matPow(matrix, k)))
      l1Raw.push(Math.pow(mod1, k))
      l2Raw.push(Math.pow(mod2, k))
    }
    const finite: number[] = []
    for (const value of [...normRaw, ...l1Raw, ...l2Raw]) {
      if (value > 0) finite.push(Math.log10(value))
    }
    const floor = finite.length > 0 ? Math.min(...finite) - 1 : -1
    const convert = (value: number) => (value > 0 ? Math.log10(value) : floor)
    const normY = normRaw.map(convert)
    const l1Y = l1Raw.map(convert)
    const l2Y = l2Raw.map(convert)
    const yMin = Math.min(...normY, ...l1Y, ...l2Y)
    const yMax = Math.max(...normY, ...l1Y, ...l2Y)
    const hasZero =
      normRaw.some((v) => v === 0) || l1Raw.some((v) => v === 0) || l2Raw.some((v) => v === 0)
    return { x, normY, l1Y, l2Y, yMin, yMax, hasZero, floor }
  }, [matrix, powerN, analysis])

  /**
   * 默认视野：
   * 几何模式框住原网格、单位圆与像；幂模式框住整条增长曲线。
   * 只用静态量计算，动画全程不会跳动。
   */
  const defaultView = useMemo<ViewRange | null>(() => {
    if (mode === 'power') {
      return {
        x: [0, powerN] as [number, number],
        y: [growth.yMin - 0.4, growth.yMax + 0.4] as [number, number],
      }
    }
    const corners: Vec2[] = [
      { x: -1, y: -1 },
      { x: 1, y: -1 },
      { x: 1, y: 1 },
      { x: -1, y: 1 },
    ]
    let maxRadius = 1
    for (const corner of corners) {
      const image = matApply(matrix, corner)
      maxRadius = Math.max(maxRadius, Math.hypot(image.x, image.y))
    }
    if (analysis.v1)
      maxRadius = Math.max(maxRadius, Math.abs(analysis.lambda1.re) * EIGEN_LINE_LENGTH * 0.6)
    if (analysis.v2)
      maxRadius = Math.max(maxRadius, Math.abs(analysis.lambda2.re) * EIGEN_LINE_LENGTH * 0.6)
    const half = Math.max(1.45, maxRadius * 1.12)
    return { x: [-half, half] as [number, number], y: [-half, half] as [number, number] }
  }, [mode, matrix, powerN, growth, analysis])

  /** 图上的数据 */
  const plotData = useMemo(() => {
    const traces: Trace[] = []

    if (mode === 'geom') {
      // 原网格（参照）
      const gx: Array<number | null> = []
      const gy: Array<number | null> = []
      for (const k of GRID_LINES) {
        gx.push(k, k, null)
        gy.push(-1, 1, null)
        gx.push(-1, 1, null)
        gy.push(k, k, null)
      }
      traces.push({
        x: gx,
        y: gy,
        type: 'scatter',
        mode: 'lines',
        name: '原网格',
        line: { color: INK_3, width: 1, dash: 'dot' },
        hoverinfo: 'skip',
        showlegend: false,
      })

      // A(t) 下的网格像
      const ix: Array<number | null> = []
      const iy: Array<number | null> = []
      for (const k of GRID_LINES) {
        const p1 = matApply(currentMatrix, { x: k, y: -1 })
        const p2 = matApply(currentMatrix, { x: k, y: 1 })
        ix.push(p1.x, p2.x, null)
        iy.push(p1.y, p2.y, null)
        const p3 = matApply(currentMatrix, { x: -1, y: k })
        const p4 = matApply(currentMatrix, { x: 1, y: k })
        ix.push(p3.x, p4.x, null)
        iy.push(p3.y, p4.y, null)
      }
      traces.push({
        x: ix,
        y: iy,
        type: 'scatter',
        mode: 'lines',
        name: '网格的像',
        line: { color: CINNABAR, width: 1.7 },
        hoverinfo: 'skip',
        showlegend: false,
      })

      // 单位圆与它的像
      const cx: number[] = []
      const cy: number[] = []
      const ex: number[] = []
      const ey: number[] = []
      for (let i = 0; i < CIRCLE_POINTS; i++) {
        const theta = (i / (CIRCLE_POINTS - 1)) * 2 * Math.PI
        const x = Math.cos(theta)
        const y = Math.sin(theta)
        cx.push(x)
        cy.push(y)
        const image = matApply(currentMatrix, { x, y })
        ex.push(image.x)
        ey.push(image.y)
      }
      traces.push({
        x: cx,
        y: cy,
        type: 'scatter',
        mode: 'lines',
        name: '单位圆',
        line: { color: INDIGO, width: 1.2, dash: 'dot' },
        hoverinfo: 'skip',
        showlegend: false,
      })
      traces.push({
        x: ex,
        y: ey,
        type: 'scatter',
        mode: 'lines',
        name: '圆的像',
        line: { color: AZURITE, width: 2 },
        fill: 'toself',
        fillcolor: withAlpha(AZURITE, 0.08),
        hoverinfo: 'skip',
        showlegend: false,
      })

      // 特征方向与它们的像
      const eigenPairs: Array<{ v: Vec2; color: string; index: number }> = []
      if (analysis.v1) eigenPairs.push({ v: analysis.v1, color: MALACHITE, index: 1 })
      if (analysis.v2) eigenPairs.push({ v: analysis.v2, color: GAMBOGE, index: 2 })
      for (const pair of eigenPairs) {
        traces.push({
          x: [-pair.v.x * EIGEN_LINE_LENGTH, pair.v.x * EIGEN_LINE_LENGTH],
          y: [-pair.v.y * EIGEN_LINE_LENGTH, pair.v.y * EIGEN_LINE_LENGTH],
          type: 'scatter',
          mode: 'lines',
          name: 'v' + pair.index,
          line: { color: pair.color, width: 1.4, dash: 'dash' },
          hoverinfo: 'skip',
          showlegend: false,
        })
        const image = matApply(currentMatrix, pair.v)
        traces.push({
          x: [0, image.x],
          y: [0, image.y],
          type: 'scatter',
          mode: 'lines+markers',
          name: 'Av' + pair.index,
          line: { color: pair.color, width: 3 },
          marker: { color: pair.color, size: 8 },
          hoverinfo: 'skip',
          showlegend: false,
        })
      }
      return traces
    }

    // 幂模式：‖A^k‖ 与 |λ|^k 的对数增长
    traces.push({
      x: growth.x,
      y: growth.l1Y,
      type: 'scatter',
      mode: 'lines',
      name: '|λ₁|ᵏ',
      line: { color: MALACHITE, width: 1.8, dash: 'dash' },
      hovertemplate: 'k = %{x}<br>|λ₁|ᵏ = 10^{%{y:.2f}}<extra></extra>',
      showlegend: false,
    })
    traces.push({
      x: growth.x,
      y: growth.l2Y,
      type: 'scatter',
      mode: 'lines',
      name: '|λ₂|ᵏ',
      line: { color: GAMBOGE, width: 1.8, dash: 'dashdot' },
      hovertemplate: 'k = %{x}<br>|λ₂|ᵏ = 10^{%{y:.2f}}<extra></extra>',
      showlegend: false,
    })
    traces.push({
      x: growth.x,
      y: growth.normY,
      type: 'scatter',
      mode: 'lines+markers',
      name: '‖Aᵏ‖',
      line: { color: CINNABAR, width: 2.6 },
      marker: { color: CINNABAR, size: 6 },
      hovertemplate: 'k = %{x}<br>log₁₀‖Aᵏ‖ = %{y:.3f}<extra></extra>',
      showlegend: false,
    })
    traces.push({
      x: [currentK],
      y: [growth.normY[currentK]],
      type: 'scatter',
      mode: 'markers',
      name: '当前 k',
      marker: {
        color: AZURITE,
        size: 13,
        symbol: 'circle',
        line: { color: '#ffffff', width: 2 },
      },
      hovertemplate: 'k = %{x}<br>log₁₀‖Aᵏ‖ = %{y:.3f}<extra></extra>',
      showlegend: false,
    })
    return traces
  }, [mode, analysis, currentMatrix, growth, currentK])

  /** 图上标注 */
  const annotations = useMemo<Annotation[]>(() => {
    const list: Annotation[] = []

    if (mode === 'geom') {
      list.push({
        ...labelStyle(INK_2),
        xref: 'paper',
        yref: 'paper',
        x: 0.005,
        y: 0.985,
        xanchor: 'left',
        yanchor: 'top',
        text: 'A(t) = (1 − t)I + tA，t = ' + fmt(progress, 2),
      })
      list.push({
        ...labelStyle(INK),
        xref: 'paper',
        yref: 'paper',
        x: 0.995,
        y: 0.985,
        xanchor: 'right',
        yanchor: 'top',
        text: 'A = ' + matText(matrix),
      })
      if (analysis.v1 && stretch.s1 !== null) {
        const image = matApply(currentMatrix, analysis.v1)
        list.push({
          ...labelStyle(MALACHITE),
          x: image.x,
          y: image.y,
          xanchor: 'center',
          yanchor: 'bottom',
          text: 'Av₁ = ' + fmt(stretch.s1, 3) + ' v₁',
        })
        list.push({
          ...labelStyle(MALACHITE),
          x: analysis.v1.x * EIGEN_LINE_LENGTH,
          y: analysis.v1.y * EIGEN_LINE_LENGTH,
          xanchor: 'center',
          yanchor: 'bottom',
          text: 'v₁',
        })
      }
      if (analysis.v2 && stretch.s2 !== null) {
        const image = matApply(currentMatrix, analysis.v2)
        list.push({
          ...labelStyle(GAMBOGE),
          x: image.x,
          y: image.y,
          xanchor: 'center',
          yanchor: 'bottom',
          text: 'Av₂ = ' + fmt(stretch.s2, 3) + ' v₂',
        })
        list.push({
          ...labelStyle(GAMBOGE),
          x: analysis.v2.x * EIGEN_LINE_LENGTH,
          y: analysis.v2.y * EIGEN_LINE_LENGTH,
          xanchor: 'center',
          yanchor: 'bottom',
          text: 'v₂',
        })
      }
      if (!analysis.v2 && analysis.v1) {
        list.push({
          ...labelStyle(PURPLE),
          xref: 'paper',
          yref: 'paper',
          x: 0.995,
          y: 0.9,
          xanchor: 'right',
          yanchor: 'top',
          text: '只有一个特征方向：不可对角化',
        })
      }
      if (!analysis.spectrumReal) {
        list.push({
          ...labelStyle(PURPLE),
          xref: 'paper',
          yref: 'paper',
          x: 0.995,
          y: 0.9,
          xanchor: 'right',
          yanchor: 'top',
          text: '特征值是复共轭根：没有实特征方向',
        })
      }
      return list
    }

    list.push({
      ...labelStyle(INK_2),
      xref: 'paper',
      yref: 'paper',
      x: 0.005,
      y: 0.985,
      xanchor: 'left',
      yanchor: 'top',
      text: 'Aᵏ = ' + matText(powerData.Ak) + '，k = ' + currentK,
    })
    list.push({
      ...labelStyle(INK),
      xref: 'paper',
      yref: 'paper',
      x: 0.995,
      y: 0.985,
      xanchor: 'right',
      yanchor: 'top',
      text: '‖Aᵏ‖ = ' + fmt(powerData.norm, 4),
    })
    list.push({
      ...labelStyle(AZURITE),
      x: currentK,
      y: growth.normY[currentK],
      xanchor: 'center',
      yanchor: 'top',
      text: 'k = ' + currentK,
    })
    return list
  }, [mode, matrix, analysis, currentMatrix, stretch, progress, growth, powerData, currentK])

  const layout = {
    // uirevision：动画与重渲染时保留用户自己的缩放
    uirevision: 'diag-' + [matrix.a, matrix.b, matrix.c, matrix.d].join('_') + '-' + mode,
    xaxis: axisWithView(
      mode === 'power'
        ? { title: 'k（幂次）', zeroline: false, showspikes: false, dtick: 1 }
        : {
            title: 'x',
            zeroline: true,
            showspikes: false,
            scaleanchor: 'y',
            scaleratio: 1,
            constrain: 'domain',
          },
      viewRange?.x ?? defaultView?.x
    ),
    yaxis: axisWithView(
      mode === 'power'
        ? { title: 'log₁₀ 量级', zeroline: false, showspikes: false }
        : { title: 'y', zeroline: true, showspikes: false },
      viewRange?.y ?? defaultView?.y
    ),
    showlegend: false,
    hovermode: 'closest',
    dragmode: 'pan',
    autosize: true,
    annotations,
    margin: { t: 24, r: 28, b: 48, l: 60 },
  }

  /** 结论全部由数据判断，不写死 */
  const facts = useMemo(() => {
    const lambdaSum = analysis.spectrumReal ? analysis.lambda1.re + analysis.lambda2.re : Number.NaN
    const lambdaProduct = analysis.spectrumReal
      ? analysis.lambda1.re * analysis.lambda2.re
      : Number.NaN
    const scale = Math.max(Math.abs(analysis.trace), Math.abs(analysis.det), 1)
    const traceMatch = analysis.spectrumReal && Math.abs(analysis.trace - lambdaSum) < 1e-8 * scale
    const detMatch = analysis.spectrumReal && Math.abs(analysis.det - lambdaProduct) < 1e-8 * scale
    const residualOk =
      analysis.residual !== null && analysis.residual < 1e-8 * Math.max(matFrobenius(matrix), 1)

    let status: string
    let statusKind: 'success' | 'warning' = 'success'
    if (!analysis.spectrumReal) {
      status = '不可对角化：特征值为复共轭根（实数域内没有实特征向量）'
      statusKind = 'warning'
    } else if (!analysis.diagonalizable) {
      status =
        '不可对角化：重特征值 λ = ' +
        fmt(analysis.lambda1.re, 4) +
        '，几何重数只有 ' +
        analysis.geometricMultiplicity
      statusKind = 'warning'
    } else if (analysis.orthogonal) {
      status = '可对角化：并且可正交对角化（PᵀP = I）'
      statusKind = 'success'
    } else {
      status = '可对角化：找到两个线性无关的特征向量'
      statusKind = 'success'
    }

    return { lambdaSum, lambdaProduct, traceMatch, detMatch, residualOk, status, statusKind }
  }, [analysis, matrix])

  /** 相似矩阵的不变量对照 */
  const invariants = useMemo(() => {
    const a = analysis
    const b = similarPair.analysisB
    const scale = Math.max(Math.abs(a.trace), Math.abs(a.det), 1)
    const same = (x: number, y: number) => Math.abs(x - y) < 1e-8 * scale
    return {
      charPoly: charPolyText(a.trace, a.det) === charPolyText(b.trace, b.det),
      trace: same(a.trace, b.trace),
      det: same(a.det, b.det),
      rank: matRank(matrix) === matRank(similarPair.B),
      eigen:
        a.spectrumReal &&
        b.spectrumReal &&
        same(a.lambda1.re, b.lambda1.re) &&
        same(a.lambda2.re, b.lambda2.re),
    }
  }, [analysis, similarPair, matrix])

  /** 读数条：把分解的关键量写成当前状态的具体数值 */
  const renderReadout = () => {
    const lambdaText1 = formatComplex(analysis.lambda1)
    const lambdaText2 = formatComplex(analysis.lambda2)
    const residualCell = analysis.residual === null ? '不可得' : fmt(analysis.residual, 8)

    return (
      <div className="viz-readout" aria-label="相似对角化的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">相似对角化 A = PΛP⁻¹</span>
          <span className="viz-readout-formula">
            Λ = diag(λ₁, λ₂)；可对角化 ⇔ 存在两个线性无关的特征向量
          </span>
        </div>

        <span className="viz-readout-side">特征值</span>
        <span className="viz-readout-cell">
          λ₁ = <b>{lambdaText1}</b>
        </span>
        <span className="viz-readout-cell">
          λ₂ = <b>{lambdaText2}</b>
        </span>
        <span className={'viz-readout-cell ' + (analysis.spectrumReal ? 'ok' : 'bad')}>
          {analysis.spectrumReal
            ? '实特征值，Δ = ' + fmt(analysis.disc, 4) + ' ✓'
            : '复共轭根，Δ = ' + fmt(analysis.disc, 4) + ' ✗'}
        </span>

        <span className="viz-readout-side">迹与行列式</span>
        <span className="viz-readout-cell">
          tr A = <b>{fmt(analysis.trace, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          det A = <b>{fmt(analysis.det, 4)}</b>
        </span>
        <span
          className={
            'viz-readout-cell ' +
            (facts.traceMatch && facts.detMatch ? 'ok' : analysis.spectrumReal ? 'bad' : '')
          }
        >
          {analysis.spectrumReal ? (
            <>
              tr = λ₁+λ₂ = {fmt(facts.lambdaSum, 4)}、det = λ₁λ₂ = {fmt(facts.lambdaProduct, 4)}{' '}
              {facts.traceMatch && facts.detMatch ? '✓' : '✗'}
            </>
          ) : (
            '复特征值：迹与行列式的和、积关系在实数域不适用'
          )}
        </span>

        <span className="viz-readout-side">可对角化</span>
        <span className={'viz-readout-cell ' + (analysis.diagonalizable ? 'ok' : 'bad')}>
          {analysis.diagonalizable ? '可对角化 ✓' : '不可对角化 ✗'}
        </span>
        <span className="viz-readout-cell">
          几何重数 = <b>{analysis.geometricMultiplicity}</b>
        </span>
        <span className="viz-readout-cell">{analysis.shortReason}</span>

        <span className="viz-readout-side">分解验证</span>
        <span className={'viz-readout-cell ' + (facts.residualOk ? 'ok' : 'bad')}>
          ‖A − PΛP⁻¹‖ = <b>{residualCell}</b>
        </span>
        <span className={'viz-readout-cell ' + (analysis.orthogonal ? 'ok' : '')}>
          {analysis.P
            ? analysis.orthogonal
              ? 'PᵀP = I：可正交对角化 ✓'
              : 'P 不正交：相似但非正交对角化'
            : 'P、P⁻¹ 不可得'}
        </span>
        <span className="viz-readout-cell">
          {analysis.eigenResidual === null
            ? '特征向量不可得'
            : '‖Av − λv‖ = ' + fmt(analysis.eigenResidual, 8)}
        </span>

        {mode === 'geom' ? (
          <>
            <span className="viz-readout-side">几何演示</span>
            <span className="viz-readout-cell">
              t = <b>{fmt(progress, 3)}</b>
            </span>
            <span className="viz-readout-cell">
              Av₁ = <b>{stretch.s1 === null ? '不可得' : fmt(stretch.s1, 4)}</b> v₁
            </span>
            <span className="viz-readout-cell">
              Av₂ = <b>{stretch.s2 === null ? '不可得' : fmt(stretch.s2, 4)}</b> v₂
            </span>
          </>
        ) : (
          <>
            <span className="viz-readout-side">矩阵的幂</span>
            <span className="viz-readout-cell">
              k = <b>{currentK}</b>，n = <b>{powerN}</b>
            </span>
            <span className="viz-readout-cell">
              λ₁ᵏ = <b>{formatComplex(powerData.lam1k)}</b>
            </span>
            <span className="viz-readout-cell">
              λ₂ᵏ = <b>{formatComplex(powerData.lam2k)}</b>
            </span>
            <span className="viz-readout-side">幂的验证</span>
            <span className="viz-readout-cell">
              ‖Aᵏ‖ = <b>{fmt(powerData.norm, 4)}</b>
            </span>
            <span
              className={
                'viz-readout-cell ' +
                (powerData.residual !== null &&
                powerData.residual < 1e-6 * Math.max(powerData.norm, 1)
                  ? 'ok'
                  : 'bad')
              }
            >
              {powerData.residual === null
                ? '‖Aᵏ − PΛᵏP⁻¹‖ 不可得'
                : '‖Aᵏ − PΛᵏP⁻¹‖ = ' + fmt(powerData.residual, 8)}
            </span>
            <span className="viz-readout-cell">
              {analysis.diagonalizable ? 'Aᵏ = PΛᵏP⁻¹ 成立' : 'A 不可对角化：Aᵏ = PΛᵏP⁻¹ 不适用'}
            </span>
          </>
        )}
      </div>
    )
  }

  const cardSubtitle = useMemo(() => {
    const preset = PRESET_GROUPS.flatMap((group) => group.items).find(
      (item) => item.key === activePreset
    )
    const prefix = preset ? preset.description + '；' : ''
    return (
      prefix +
      'λ₁ = ' +
      formatComplex(analysis.lambda1) +
      '，λ₂ = ' +
      formatComplex(analysis.lambda2) +
      '，' +
      (analysis.diagonalizable ? '可对角化' : '不可对角化') +
      '。' +
      (mode === 'geom'
        ? '网格与单位圆在 A 下的像，以及两个特征方向上的伸缩'
        : 'Aᵏ = PΛᵏP⁻¹ 与 λ₁ᵏ、λ₂ᵏ 的关系')
    )
  }, [analysis, mode, activePreset])

  const activePresetExample = useMemo(
    () =>
      PRESET_GROUPS.flatMap((group) => group.items).find((item) => item.key === activePreset) ??
      null,
    [activePreset]
  )

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/linear-algebra"
        backLabel="返回线性代数"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '线性代数', path: '/subject/linear-algebra' },
          { label: '相似对角化可视化' },
        ]}
        title="相似对角化（A = PΛP⁻¹）可视化"
      />

      <VisualizationWorkspace
        visualizationTitle="相似对角化 A = PΛP⁻¹"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="输入矩阵 [[a, b], [c, d]]"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                >
                  {isPlaying ? '暂停' : '播放演示'}
                </button>
                <button className="btn btn-secondary btn-sm" onClick={resetAnimation}>
                  回到起点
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
                  <label>{mode === 'geom' ? '变形进度' : '幂次推进'}</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <div className="form-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
                {(['a', 'b', 'c', 'd'] as const).map((key) => (
                  <div key={key}>
                    <label className="form-label">{key}</label>
                    <input
                      className="form-input"
                      type="number"
                      step="0.1"
                      value={matrix[key]}
                      onChange={(e) => handleMatrixChange(key, parseFloat(e.target.value))}
                    />
                  </div>
                ))}
              </div>
            </div>

            <div className="form-section">
              {(['a', 'b', 'c', 'd'] as const).map((key) => (
                <div className="slider-container" key={key}>
                  <span>{key}</span>
                  <input
                    type="range"
                    min="-5"
                    max="5"
                    step="0.1"
                    value={matrix[key]}
                    onChange={(e) => handleMatrixChange(key, parseFloat(e.target.value))}
                  />
                  <span className="slider-value">{fmt(matrix[key], 2)}</span>
                </div>
              ))}
            </div>

            <div className="form-section">
              <div className="form-section-title">演示模式</div>
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-secondary btn-sm ' + (mode === 'geom' ? 'btn-active' : '')}
                  onClick={() => setMode('geom')}
                  title="几何：画出特征向量方向与网格在 A 下的像"
                >
                  几何演示
                </button>
                <button
                  className={'btn btn-secondary btn-sm ' + (mode === 'power' ? 'btn-active' : '')}
                  onClick={() => setMode('power')}
                  title="幂：用对角化计算 Aⁿ，并与 λ₁ⁿ、λ₂ⁿ 对照"
                >
                  矩阵的幂
                </button>
              </div>
              <p className="form-helper">
                {mode === 'geom'
                  ? '几何演示：A(t) = (1 − t)I + tA，网格连续变形到 A 的像。'
                  : '矩阵的幂：Aᵏ = PΛᵏP⁻¹ 只在可对角化时成立（右侧会显示实际残差）。'}
              </p>
            </div>

            {mode === 'power' && (
              <div className="form-section">
                <div className="form-section-title">幂次 n</div>
                <div className="slider-container">
                  <input
                    type="range"
                    min="1"
                    max={MAX_POWER}
                    step="1"
                    value={powerN}
                    onChange={(e) => setPowerN(parseInt(e.target.value, 10))}
                  />
                  <span className="slider-value">n = {powerN}</span>
                </div>
              </div>
            )}

            <div className="form-section">
              <div className="form-section-title">预设矩阵</div>
              {PRESET_GROUPS.map((group) => (
                <div key={group.title} style={{ marginBottom: 'var(--space-3)' }}>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      color: 'var(--text-muted)',
                      marginBottom: 'var(--space-1)',
                    }}
                  >
                    {group.title}
                  </div>
                  <div className="limit-example-chips">
                    {group.items.map((preset) => (
                      <button
                        key={preset.key}
                        className={
                          'limit-example-chip ' + (activePreset === preset.key ? 'active' : '')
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
              ))}
              {activePresetExample && (
                <p className="form-helper">{activePresetExample.description}</p>
              )}
            </div>
          </ControlPanel>
        }
        visualization={
          <VisualizationCard
            title="相似对角化可视化"
            subtitle={cardSubtitle}
            rightAction={
              <div className="limit-status-badge-wrapper">
                <span className={'limit-status-badge ' + facts.statusKind}>{facts.status}</span>
              </div>
            }
          >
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
          </VisualizationCard>
        }
        infoPanels={
          <>
            <CollapsibleSection title="相似对角化 A = PΛP⁻¹" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>定义</span>
                  <span>存在可逆矩阵 P 与对角阵 Λ，使 A = PΛP⁻¹</span>
                </div>
                <div className="info-item">
                  <span>充要条件</span>
                  <span>A 有 n 个线性无关的特征向量</span>
                </div>
                <div className="info-item">
                  <span>充分条件</span>
                  <span>特征值互不相同（n 个不同特征值 ⇒ n 个线性无关特征向量）</span>
                </div>
                <div className="info-item">
                  <span>充要条件不是「互异」</span>
                  <span>互异只是充分条件：重特征值也可能可对角化（A = 2I 的几何重数是 2）</span>
                </div>
                <div className="info-item">
                  <span>本例的 P</span>
                  <span>{analysis.P ? matText(analysis.P) : '不可得（A 不可对角化）'}</span>
                </div>
                <div className="info-item">
                  <span>本例的 Λ</span>
                  <span>
                    {analysis.Lambda
                      ? matText(analysis.Lambda)
                      : '不可得（实数域内不存在这样的 P、Λ）'}
                  </span>
                </div>
                <div className="info-item">
                  <span>本例的 P⁻¹</span>
                  <span>{analysis.Pinv ? matText(analysis.Pinv) : '不可得（A 不可对角化）'}</span>
                </div>
                <div className="info-item">
                  <span>验证</span>
                  <span>
                    ‖A − PΛP⁻¹‖_F ={' '}
                    {analysis.residual === null ? '不可得' : fmt(analysis.residual, 8)}
                  </span>
                </div>
                <div className="info-item">
                  <span>特征向量</span>
                  <span>
                    {analysis.v1 ? 'v₁ = ' + vecText(analysis.v1) : 'v₁ 不可得'}
                    {analysis.v2 ? '，v₂ = ' + vecText(analysis.v2) : '，v₂ 不可得'}
                  </span>
                </div>
                <div className="info-item">
                  <span>特征多项式</span>
                  <span>{charPolyText(analysis.trace, analysis.det)}</span>
                </div>
              </div>
              <p className="viz-note">
                充要条件是「n 个线性无关的特征向量」。「特征值互不相同」只是充分条件，不是必要条件：
                取 A = 2I，特征值 2 二重，却有 e₁、e₂ 两个线性无关的特征向量，仍然可对角化； 而 A =
                [[1, 1], [0, 1]] 的特征值同样二重，却只有一个特征方向，不能对角化。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="几何：特征向量基下 A 只做伸缩" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>特征方向的定义</span>
                  <span>Av = λv：v 被 A 送到与自身平行的射线上，长度乘以 λ</span>
                </div>
                <div className="info-item">
                  <span>特征向量基</span>
                  <span>
                    取 {analysis.v1 && analysis.v2 ? 'v₁、v₂ 为基' : '能找到的特征向量为基'}，A
                    在这组基下的矩阵就是 Λ = diag(λ₁, λ₂)
                  </span>
                </div>
                <div className="info-item">
                  <span>几何含义</span>
                  <span>在特征向量基下，A 就是沿两轴各拉伸 λ 倍（λ 为负时反向翻转）</span>
                </div>
                <div className="info-item">
                  <span>单位圆的像</span>
                  <span>半轴长恰好是 |λ₁|、|λ₂|，半轴方向就是两个特征方向</span>
                </div>
                <div className="info-item">
                  <span>本例的伸缩倍数</span>
                  <span>
                    Av₁ = {stretch.s1 === null ? '不可得' : fmt(stretch.s1, 4)} v₁，Av₂ ={' '}
                    {stretch.s2 === null ? '不可得' : fmt(stretch.s2, 4)} v₂
                  </span>
                </div>
                <div className="info-item">
                  <span>正交性</span>
                  <span>
                    {analysis.P
                      ? analysis.orthogonal
                        ? 'PᵀP = I：两个特征向量正交，可以正交对角化'
                        : 'PᵀP ≠ I：特征向量不共线，P 不是正交矩阵'
                      : '不可得'}
                  </span>
                </div>
              </div>
              <p className="viz-note">
                特征向量的方向唯一，符号不唯一（v 与 −v 等价），所以图上只画方向线。
                若矩阵是实对称矩阵，实对称矩阵不同特征值的特征向量必然正交，此时 P 是正交阵，
                分解写成 A = PΛPᵀ，称为正交对角化。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="用对角化计算 Aⁿ" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>公式</span>
                  <span>Aⁿ = (PΛP⁻¹)ⁿ = PΛⁿP⁻¹（仅当 A 可对角化）</span>
                </div>
                <div className="info-item">
                  <span>Λⁿ</span>
                  <span>diag(λ₁ⁿ, λ₂ⁿ)：对角阵的幂就是对角元各自取幂</span>
                </div>
                <div className="info-item">
                  <span>本例 Aⁿ</span>
                  <span>{matText(matPow(matrix, powerN))}</span>
                </div>
                <div className="info-item">
                  <span>本例 λ₁ⁿ / λ₂ⁿ</span>
                  <span>
                    {formatComplex(complexPow(analysis.lambda1, powerN))} /{' '}
                    {formatComplex(complexPow(analysis.lambda2, powerN))}
                  </span>
                </div>
                <div className="info-item">
                  <span>两者残差</span>
                  <span>
                    {analysis.diagonalizable && powerResidualAtN !== null ? (
                      <>
                        ‖Aⁿ − PΛⁿP⁻¹‖_F = {fmt(powerResidualAtN, 8)}，相对{' '}
                        {fmt(
                          powerResidualAtN / Math.max(matFrobenius(matPow(matrix, powerN)), 1e-300),
                          4
                        )}
                      </>
                    ) : (
                      '不可得：A 不可对角化，Aⁿ = PΛⁿP⁻¹ 不成立'
                    )}
                  </span>
                </div>
                <div className="info-item">
                  <span>增长率</span>
                  <span>可对角化时 ‖Aᵏ‖ 与 max|λ|ᵏ 同阶；不可对角化时多出多项式因子</span>
                </div>
              </div>
              {growth.hasZero && (
                <p className="viz-note">
                  幂模式的纵轴取对数：值为 0 的点（例如 λ = 0 时 λᵏ ≡ 0）无法取对数，
                  这些点统一画在坐标轴的下限处，不代表它们真的等于下限那个数。
                </p>
              )}
              <p className="viz-note">
                反例：A = [[1, 1], [0, 1]] 不可对角化，它的幂是 Aⁿ = [[1, n], [0, 1]]，随 n
                线性增长；而特征值恒为 1，|λ|ⁿ ≡ 1。 可见「用对角化算
                Aⁿ」这一步对不可对角化的矩阵根本不适用。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="相似矩阵的不变量" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>对照矩阵</span>
                  <span>
                    B = S A S⁻¹ = {matText(similarPair.B)}（S = {matText(similarPair.S)}）
                  </span>
                </div>
                <div className="info-item">
                  <span>特征多项式相同</span>
                  <span>
                    {charPolyText(analysis.trace, analysis.det)} 与{' '}
                    {charPolyText(similarPair.analysisB.trace, similarPair.analysisB.det)}{' '}
                    {invariants.charPoly ? '✓' : '✗'}
                  </span>
                </div>
                <div className="info-item">
                  <span>特征值相同</span>
                  <span>
                    A：{formatComplex(analysis.lambda1)}，{formatComplex(analysis.lambda2)}；B：
                    {formatComplex(similarPair.analysisB.lambda1)}，
                    {formatComplex(similarPair.analysisB.lambda2)} {invariants.eigen ? '✓' : '✗'}
                  </span>
                </div>
                <div className="info-item">
                  <span>迹相同</span>
                  <span>
                    {fmt(analysis.trace, 4)} 与 {fmt(similarPair.analysisB.trace, 4)}{' '}
                    {invariants.trace ? '✓' : '✗'}
                  </span>
                </div>
                <div className="info-item">
                  <span>行列式相同</span>
                  <span>
                    {fmt(analysis.det, 4)} 与 {fmt(similarPair.analysisB.det, 4)}{' '}
                    {invariants.det ? '✓' : '✗'}
                  </span>
                </div>
                <div className="info-item">
                  <span>秩相同</span>
                  <span>
                    r(A) = {matRank(matrix)} 与 r(B) = {matRank(similarPair.B)}{' '}
                    {invariants.rank ? '✓' : '✗'}
                  </span>
                </div>
              </div>
              <p className="viz-note">
                相似矩阵 A = P⁻¹BP 的特征多项式、特征值、迹、行列式、秩都相同； 但 P
                本身不唯一，因此 A = PΛP⁻¹ 里的 P、Λ 在重特征值时可能有多种取法。 上面的 B 由固定的
                S = [[1, 1], [0, 1]] 生成，可以直接对照着看。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="当前矩阵的完整数据" defaultExpanded={false}>
              <div className="info-grid">
                <div className="info-item">
                  <span>A</span>
                  <span>{matText(matrix)}</span>
                </div>
                <div className="info-item">
                  <span>tr A / det A</span>
                  <span>
                    {fmt(analysis.trace, 4)} / {fmt(analysis.det, 4)}
                  </span>
                </div>
                <div className="info-item">
                  <span>判别式 Δ</span>
                  <span>{fmt(analysis.disc, 6)}</span>
                </div>
                <div className="info-item">
                  <span>λ₁ / λ₂</span>
                  <span>
                    {formatComplex(analysis.lambda1)} / {formatComplex(analysis.lambda2)}
                  </span>
                </div>
                <div className="info-item">
                  <span>几何重数</span>
                  <span>{analysis.geometricMultiplicity}</span>
                </div>
                <div className="info-item">
                  <span>P</span>
                  <span>{analysis.P ? matText(analysis.P) : '不可得'}</span>
                </div>
                <div className="info-item">
                  <span>Λ</span>
                  <span>{analysis.Lambda ? matText(analysis.Lambda) : '不可得'}</span>
                </div>
                <div className="info-item">
                  <span>P⁻¹</span>
                  <span>{analysis.Pinv ? matText(analysis.Pinv) : '不可得'}</span>
                </div>
                <div className="info-item">
                  <span>‖A − PΛP⁻¹‖_F</span>
                  <span>{analysis.residual === null ? '不可得' : fmt(analysis.residual, 8)}</span>
                </div>
                <div className="info-item">
                  <span>判定</span>
                  <span>{analysis.reason}</span>
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                <span style={{ color: INK_3 }}>┈</span> 原网格与单位圆（参照）
                <br />
                <span style={{ color: CINNABAR }}>━</span> 网格在 A 下的像 / ‖Aᵏ‖ 的增长曲线
                <br />
                <span style={{ color: INDIGO }}>┈</span> 单位圆
                <br />
                <span style={{ color: AZURITE }}>━</span> 圆的像（半轴长 = |λ|）/ 当前幂次 k
                <br />
                <span style={{ color: MALACHITE }}>━</span> 特征方向 v₁ 与它的像 Av₁
                <br />
                <span style={{ color: GAMBOGE }}>━</span> 特征方向 v₂ 与它的像 Av₂
                <br />
                <span style={{ color: PURPLE }}>━</span> 需要注意的情形（只有一个特征方向 /
                复特征值）
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
