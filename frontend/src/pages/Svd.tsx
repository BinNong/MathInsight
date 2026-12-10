/**
 * 奇异值分解（SVD）交互实验页
 *
 * A = U Σ Vᵀ，全部数值在前端本地算：
 *   1. 用 Jacobi 迭代做 AᵀA（对称正定）的特征分解，得到特征值 λ₁ ≥ λ₂ ≥ 0；
 *   2. 奇异值 σᵢ = √λᵢ（算术平方根），按非增排列，必非负；
 *   3. 右奇异向量 vᵢ 是 AᵀA 的特征向量，左奇异向量 uᵢ = A vᵢ / σᵢ；
 *      σᵢ = 0 的方向没有信息，取另一个方向的正交补。
 *
 * 奇异向量的符号不唯一（vᵢ 与 −vᵢ 都是），所以图上只画方向线，不依赖符号约定。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { Annotations, DataTitle, Layout, PlotRelayoutEvent } from 'plotly.js'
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

/**
 * 一条曲线的描述。只写本页真正用到的字段，避免 any。
 */
interface Trace {
  x?: number[]
  y?: number[]
  type?: 'scatter'
  mode?: 'lines' | 'markers' | 'lines+markers'
  name?: string
  line?: { color?: string; width?: number; dash?: 'solid' | 'dot' | 'dash' | 'dashdot' }
  marker?: { color?: string; size?: number }
  fill?: 'toself'
  fillcolor?: string
  opacity?: number
  hoverinfo?: string
  hovertemplate?: string
  showlegend?: boolean
}

/** 一次奇异值分解的完整结果 */
interface Svd2 {
  /** 奇异值：非负、非增 */
  sigma: [number, number]
  /** AᵀA 的特征值：非负、非增 */
  lambda: [number, number]
  /** 右奇异向量（列向量，单位向量） */
  v: [Vec2, Vec2]
  /** 左奇异向量（列向量，单位向量） */
  u: [Vec2, Vec2]
  /** 秩：非零奇异值的个数 */
  rank: number
  /** Frobenius 范数 */
  frobenius: number
  /** 条件数 σ₁/σ₂；σ₂ = 0 时为 null（不可得） */
  condition: number | null
  /** 重构误差 ‖A − UΣVᵀ‖_F */
  residual: number
  /** A 是否为零矩阵（此时奇异方向完全不可得） */
  isZero: boolean
}

/** 演示方式 */
type SvdMode = 'all' | 'step'

/** 单位圆 / 椭圆的采样点数 */
const ELLIPSE_POINTS = 181

/** 奇异向量方向线的画线长度 */
const RAY_LENGTH = 1.5

/** 判定为「零」的相对阈值 */
const ZERO_TOLERANCE = 1e-9

/** 一轮演示动画的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 6000

/** 十六进制色值转成带透明度的 rgba，填充块用得上 */
function withAlpha(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function applyMat(m: Mat2, v: Vec2): Vec2 {
  return { x: m.a * v.x + m.b * v.y, y: m.c * v.x + m.d * v.y }
}

function normVec(v: Vec2): number {
  return Math.hypot(v.x, v.y)
}

function normalizeVec(v: Vec2): Vec2 {
  const n = normVec(v)
  return n > 1e-12 ? { x: v.x / n, y: v.y / n } : { x: 1, y: 0 }
}

function rotateVec(v: Vec2, angle: number): Vec2 {
  const c = Math.cos(angle)
  const s = Math.sin(angle)
  return { x: c * v.x - s * v.y, y: s * v.x + c * v.y }
}

function detVec(a: Vec2, b: Vec2): number {
  return a.x * b.y - a.y * b.x
}

function clamp01(t: number): number {
  return Math.min(1, Math.max(0, t))
}

/**
 * 对称矩阵的 Jacobi 特征分解。
 *
 * 反复挑出绝对值最大的非对角元做一次平面旋转，把非对角元压到 0；
 * 累积的旋转矩阵 Q 的列就是特征向量。
 */
function jacobiEigenSymmetric(input: number[][]): { values: number[]; vectors: number[][] } {
  const n = input.length
  const a = input.map((row) => row.slice())
  const q: number[][] = Array.from({ length: n }, (_, i) =>
    Array.from({ length: n }, (_, j) => (i === j ? 1 : 0))
  )

  for (let iter = 0; iter < 64; iter++) {
    let p = 0
    let qIdx = 1
    let maxOff = 0
    for (let i = 0; i < n; i++) {
      for (let j = i + 1; j < n; j++) {
        if (Math.abs(a[i][j]) > maxOff) {
          maxOff = Math.abs(a[i][j])
          p = i
          qIdx = j
        }
      }
    }
    const diagScale = Math.max(...a.map((row, i) => Math.abs(row[i])), 1)
    if (maxOff <= 1e-15 * diagScale) break

    // 旋转角：把 a[p][qIdx] 压成 0
    const phi = 0.5 * Math.atan2(2 * a[p][qIdx], a[p][p] - a[qIdx][qIdx])
    const c = Math.cos(phi)
    const s = Math.sin(phi)

    const app = a[p][p]
    const aqq = a[qIdx][qIdx]
    const apq = a[p][qIdx]
    a[p][p] = c * c * app + 2 * c * s * apq + s * s * aqq
    a[qIdx][qIdx] = s * s * app - 2 * c * s * apq + c * c * aqq
    a[p][qIdx] = 0
    a[qIdx][p] = 0

    for (let k = 0; k < n; k++) {
      if (k === p || k === qIdx) continue
      const akp = a[k][p]
      const akq = a[k][qIdx]
      a[k][p] = c * akp + s * akq
      a[p][k] = a[k][p]
      a[k][qIdx] = -s * akp + c * akq
      a[qIdx][k] = a[k][qIdx]
    }

    for (let k = 0; k < n; k++) {
      const qkp = q[k][p]
      const qkq = q[k][qIdx]
      q[k][p] = c * qkp + s * qkq
      q[k][qIdx] = -s * qkp + c * qkq
    }
  }

  return { values: a.map((row, i) => row[i]), vectors: q }
}

/** 2×2 矩阵的奇异值分解（本地计算） */
function svd2(m: Mat2): Svd2 {
  // AᵀA = [[a²+c², ab+cd], [ab+cd, b²+d²]]
  const b11 = m.a * m.a + m.c * m.c
  const b12 = m.a * m.b + m.c * m.d
  const b22 = m.b * m.b + m.d * m.d
  const { values, vectors } = jacobiEigenSymmetric([
    [b11, b12],
    [b12, b22],
  ])

  // 特征值非增排列
  const first = values[0] >= values[1] ? 0 : 1
  const second = 1 - first
  const lambda: [number, number] = [values[first], values[second]]
  // 奇异值 = 特征值的算术平方根，必非负
  const sigma: [number, number] = [
    Math.sqrt(Math.max(lambda[0], 0)),
    Math.sqrt(Math.max(lambda[1], 0)),
  ]

  // 右奇异向量：先规范，再固定 det[v₁ v₂] = +1（符号不唯一，取一种约定即可）
  let v1 = normalizeVec({ x: vectors[0][first], y: vectors[1][first] })
  if (v1.x < -1e-12 || (Math.abs(v1.x) <= 1e-12 && v1.y < 0)) {
    v1 = { x: -v1.x, y: -v1.y }
  }
  let v2 = { x: vectors[0][second], y: vectors[1][second] }
  const proj = v1.x * v2.x + v1.y * v2.y
  v2 = normalizeVec({ x: v2.x - proj * v1.x, y: v2.y - proj * v1.y })
  if (detVec(v1, v2) < 0) {
    v2 = { x: -v2.x, y: -v2.y }
  }
  const v: [Vec2, Vec2] = [v1, v2]

  const tol = ZERO_TOLERANCE * Math.max(sigma[0], 1)
  const u: [Vec2, Vec2] = [
    { x: 1, y: 0 },
    { x: 0, y: 1 },
  ]
  // 左奇异向量：U = A·V·Σ⁻¹
  if (sigma[0] > tol) u[0] = normalizeVec(applyMat(m, v[0]))
  if (sigma[1] > tol) u[1] = normalizeVec(applyMat(m, v[1]))
  // σ = 0 的方向没有信息：取另一个方向的正交补
  if (sigma[1] <= tol && sigma[0] > tol) {
    u[1] = { x: -u[0].y, y: u[0].x }
  }

  const rank = sigma.filter((value) => value > tol).length
  const frobenius = Math.sqrt(m.a * m.a + m.b * m.b + m.c * m.c + m.d * m.d)
  const condition = sigma[1] > tol ? sigma[0] / sigma[1] : null

  // 重构误差 ‖A − UΣVᵀ‖_F：U、V 的第 k 列分别是 u[k]、v[k]
  let residual = 0
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      let rebuilt = 0
      for (let k = 0; k < 2; k++) {
        const uik = i === 0 ? u[k].x : u[k].y
        const vkj = j === 0 ? v[k].x : v[k].y
        rebuilt += sigma[k] * uik * vkj
      }
      const original = i === 0 ? (j === 0 ? m.a : m.b) : j === 0 ? m.c : m.d
      residual += (rebuilt - original) * (rebuilt - original)
    }
  }

  return {
    sigma,
    lambda,
    v,
    u,
    rank,
    frobenius,
    condition,
    residual: Math.sqrt(residual),
    isZero: sigma[0] <= tol,
  }
}

/** A 的特征值（可能是复数） */
function eigenvalues2(m: Mat2): Array<{ re: number; im: number }> {
  const tr = m.a + m.d
  const det = m.a * m.d - m.b * m.c
  const disc = tr * tr - 4 * det
  if (disc >= 0) {
    const s = Math.sqrt(disc)
    return [
      { re: (tr + s) / 2, im: 0 },
      { re: (tr - s) / 2, im: 0 },
    ]
  }
  const s = Math.sqrt(-disc) / 2
  return [
    { re: tr / 2, im: s },
    { re: tr / 2, im: -s },
  ]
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
function formatComplex(re: number, im: number): string {
  if (Math.abs(im) < 1e-9) return fmt(re, 4)
  return fmt(re, 4) + ' ± ' + fmt(Math.abs(im), 4) + 'i'
}

/** 椭圆（由两个生成向量张成）的采样点 */
function ellipsePoints(f1: Vec2, f2: Vec2): { x: number[]; y: number[] } {
  const x: number[] = []
  const y: number[] = []
  for (let i = 0; i < ELLIPSE_POINTS; i++) {
    const t = (i / (ELLIPSE_POINTS - 1)) * 2 * Math.PI
    const c = Math.cos(t)
    const s = Math.sin(t)
    x.push(f1.x * c + f2.x * s)
    y.push(f1.y * c + f2.y * s)
  }
  return { x, y }
}

/** 演示到某一步时，单位圆被映射成的两个生成向量 */
interface Frame {
  /** 单位圆像的第一根半轴 */
  f1: Vec2
  /** 单位圆像的第二根半轴 */
  f2: Vec2
  /** 当前处于第几步：0 = 整体变换，1/2/3 = 分步演示的三步 */
  stage: number
  /** 当前这一步的说明 */
  stageText: string
}

/**
 * 计算当前进度下的椭圆生成向量。
 *
 * 整体变换：A(t) = (1 − t)I + tA，生成向量从 e₁、e₂ 连续变到 Ae₁、Ae₂。
 * 分步演示：先旋转 Vᵀ（把右奇异向量转到坐标轴），再沿坐标轴缩放 Σ，
 * 最后旋转 U（把椭圆转到位）。三步的终态都精确等于 A 的像。
 */
function computeFrame(m: Mat2, s: Svd2, mode: SvdMode, progress: number): Frame {
  if (mode === 'all') {
    const t = clamp01(progress)
    const a1 = applyMat(m, { x: 1, y: 0 })
    const a2 = applyMat(m, { x: 0, y: 1 })
    return {
      f1: { x: 1 - t + t * a1.x, y: t * a1.y },
      f2: { x: t * a2.x, y: 1 - t + t * a2.y },
      stage: 0,
      stageText: '整体变换：A(t) = (1 − t)I + tA，t = ' + fmt(t, 2),
    }
  }

  const thetaV = Math.atan2(s.v[0].y, s.v[0].x)
  const thetaU = Math.atan2(s.u[0].y, s.u[0].x)

  if (progress < 1 / 3) {
    const t = progress * 3
    const angle = -thetaV * t
    return {
      f1: rotateVec(s.v[0], angle),
      f2: rotateVec(s.v[1], angle),
      stage: 1,
      stageText: '第 1 步 · 旋转 Vᵀ：右奇异向量转到坐标轴，t = ' + fmt(t, 2),
    }
  }

  if (progress < 2 / 3) {
    const t = (progress - 1 / 3) * 3
    return {
      f1: { x: 1 - t + t * s.sigma[0], y: 0 },
      f2: { x: 0, y: 1 - t + t * s.sigma[1] },
      stage: 2,
      stageText: '第 2 步 · 缩放 Σ：长度变成奇异值 σ₁、σ₂，t = ' + fmt(t, 2),
    }
  }

  const t = (progress - 2 / 3) * 3
  const angle = thetaU * t
  return {
    f1: { x: Math.cos(angle) * s.sigma[0], y: Math.sin(angle) * s.sigma[0] },
    f2: { x: -Math.sin(angle) * s.sigma[1], y: Math.cos(angle) * s.sigma[1] },
    stage: 3,
    stageText: '第 3 步 · 旋转 U：把椭圆转到最终方向，t = ' + fmt(t, 2),
  }
}

/** 预设矩阵：附一句说明，让人一眼看出它代表哪一类变换 */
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
        key: 'identity',
        label: '单位矩阵',
        description: 'σ₁ = σ₂ = 1：任何方向长度都不变，像还是单位圆',
        matrix: { a: 1, b: 0, c: 0, d: 1 },
      },
      {
        key: 'diag',
        label: '对角缩放',
        description: 'σ₁ = 2，σ₂ = 0.5：两个方向一个拉长、一个压扁',
        matrix: { a: 2, b: 0, c: 0, d: 0.5 },
      },
      {
        key: 'shear',
        label: '剪切',
        description: 'σ₁ ≈ 1.618，σ₂ ≈ 0.618：特征值是 1、1，奇异值却不同',
        matrix: { a: 1, b: 1, c: 0, d: 1 },
      },
      {
        key: 'rotate30',
        label: '旋转 30°',
        description: 'σ₁ = σ₂ = 1：纯旋转把圆转成圆，方向全被打乱',
        matrix: {
          a: Math.cos(Math.PI / 6),
          b: -Math.sin(Math.PI / 6),
          c: Math.sin(Math.PI / 6),
          d: Math.cos(Math.PI / 6),
        },
      },
    ],
  },
  {
    title: '反例与退化',
    items: [
      {
        key: 'rank1',
        label: '秩亏（压成一条线）',
        description: 'σ₂ = 0：像退化成线段，秩 r(A) = 1，条件数不可得',
        matrix: { a: 1, b: 2, c: 2, d: 4 },
      },
      {
        key: 'nilpotent',
        label: '幂零矩阵（反例）',
        description: '特征值 0、0，但 σ₁ = 1、σ₂ = 0：奇异值不是 A 的特征值',
        matrix: { a: 0, b: 1, c: 0, d: 0 },
      },
      {
        key: 'reflect',
        label: '反射（反例）',
        description: '特征值 1、−1，奇异值却是 1、1：Σ 的对角元必须非负',
        matrix: { a: 1, b: 0, c: 0, d: -1 },
      },
      {
        key: 'illcond',
        label: '病态矩阵',
        description: 'σ₁ = 1，σ₂ = 0.001：条件数 1000，接近奇异',
        matrix: { a: 1, b: 0, c: 0, d: 0.001 },
      },
      {
        key: 'zero',
        label: '零矩阵（完全退化）',
        description: 'σ₁ = σ₂ = 0：像缩成一个点，奇异方向完全不可得',
        matrix: { a: 0, b: 0, c: 0, d: 0 },
      },
    ],
  },
]

export default function Svd() {
  // 分享状态：矩阵四个元素与演示方式编码进 URL，复制链接即可复现这张图。
  // 数值先钳制到控件能承受的范围，坏链接不会把图撑爆。
  const { initial: shared, publish: publishShare } = useShareState({
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    m: 0,
  })
  const clampEntry = (value: number): number =>
    Number.isFinite(value) ? Math.min(10, Math.max(-10, value)) : 0

  const [matrix, setMatrix] = useState<Mat2>({
    a: clampEntry(shared.a),
    b: clampEntry(shared.b),
    c: clampEntry(shared.c),
    d: clampEntry(shared.d),
  })
  const [mode, setMode] = useState<SvdMode>(shared.m === 1 ? 'step' : 'all')

  // 动画：进度 0→1，默认铺满（直接看到终态），按播放才从头演示
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(1)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)

  // 用户当前的缩放 / 平移视图：重渲染时保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 矩阵来自链接时不属于任何预设
  const [activePreset, setActivePreset] = useState<string>('')

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      a: matrix.a,
      b: matrix.b,
      c: matrix.c,
      d: matrix.d,
      m: mode === 'step' ? 1 : 0,
    })
  }, [matrix, mode, publishShare])

  // 换矩阵时回到自动定标（新的目标形状需要重新取景）
  useEffect(() => {
    setViewRange(null)
  }, [matrix])

  // 换矩阵时暂停演示
  useEffect(() => {
    setIsPlaying(false)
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

  /** 奇异值分解结果 */
  const svd = useMemo(() => svd2(matrix), [matrix])

  /** 当前进度下的椭圆生成向量 */
  const frame = useMemo(
    () => computeFrame(matrix, svd, mode, progress),
    [matrix, svd, mode, progress]
  )

  /** A 自身的特征值（与奇异值对照） */
  const eig = useMemo(() => eigenvalues2(matrix), [matrix])

  /**
   * 默认视野：只框住单位圆、像的椭圆与半轴箭头，中心固定在原点。
   * 只用静态量（奇异值）计算，动画全程不会跳动。
   */
  const sigma1 = svd.sigma[0]
  const sigma2 = svd.sigma[1]
  const defaultView = useMemo(() => {
    const half = Math.max(1, sigma1, sigma2, RAY_LENGTH) * 1.15
    const h = Math.max(half, 1.7)
    return { x: [-h, h] as [number, number], y: [-h, h] as [number, number] }
  }, [sigma1, sigma2])

  /** 图上的数据：单位圆、当前椭圆、终态椭圆、奇异向量方向与半轴 */
  const plotData = useMemo<Trace[]>(() => {
    const traces: Trace[] = []

    // 原单位圆
    const unit = ellipsePoints({ x: 1, y: 0 }, { x: 0, y: 1 })
    traces.push({
      x: unit.x,
      y: unit.y,
      type: 'scatter',
      mode: 'lines',
      name: '原单位圆',
      line: { color: PURPLE, width: 1.6, dash: 'dot' },
      fill: 'toself',
      fillcolor: withAlpha(PURPLE, 0.05),
      hoverinfo: 'skip',
      showlegend: false,
    })

    // 终态椭圆：A(单位圆)
    if (progress < 0.995) {
      const target = ellipsePoints(
        applyMat(matrix, { x: 1, y: 0 }),
        applyMat(matrix, { x: 0, y: 1 })
      )
      traces.push({
        x: target.x,
        y: target.y,
        type: 'scatter',
        mode: 'lines',
        name: '终态椭圆',
        line: { color: AZURITE, width: 1.8, dash: 'dot' },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 分步演示：Σ 之后的轴对齐椭圆（U 只是把它转个方向）
    if (mode === 'step') {
      const mid = ellipsePoints({ x: svd.sigma[0], y: 0 }, { x: 0, y: svd.sigma[1] })
      traces.push({
        x: mid.x,
        y: mid.y,
        type: 'scatter',
        mode: 'lines',
        name: 'Σ 之后的椭圆',
        line: { color: INK_3, width: 1.2, dash: 'dot' },
        opacity: 0.6,
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 当前像：由两个生成向量张成的椭圆
    const current = ellipsePoints(frame.f1, frame.f2)
    traces.push({
      x: current.x,
      y: current.y,
      type: 'scatter',
      mode: 'lines',
      name: '当前的像',
      line: { color: CINNABAR, width: 2.6 },
      fill: 'toself',
      fillcolor: withAlpha(CINNABAR, 0.1),
      hovertemplate: 'x = %{x:.3f}<br>y = %{y:.3f}<extra></extra>',
      showlegend: false,
    })

    if (!svd.isZero) {
      // 右奇异向量方向线（源空间）：只画方向，符号不唯一
      traces.push({
        x: [-svd.v[0].x * RAY_LENGTH, svd.v[0].x * RAY_LENGTH],
        y: [-svd.v[0].y * RAY_LENGTH, svd.v[0].y * RAY_LENGTH],
        type: 'scatter',
        mode: 'lines',
        name: 'v₁',
        line: { color: GAMBOGE, width: 2, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      })
      traces.push({
        x: [-svd.v[1].x * RAY_LENGTH, svd.v[1].x * RAY_LENGTH],
        y: [-svd.v[1].y * RAY_LENGTH, svd.v[1].y * RAY_LENGTH],
        type: 'scatter',
        mode: 'lines',
        name: 'v₂',
        line: { color: GAMBOGE, width: 1.8, dash: 'dashdot' },
        hoverinfo: 'skip',
        showlegend: false,
      })

      // 左奇异向量方向线（目标空间）
      traces.push({
        x: [-svd.u[0].x * RAY_LENGTH, svd.u[0].x * RAY_LENGTH],
        y: [-svd.u[0].y * RAY_LENGTH, svd.u[0].y * RAY_LENGTH],
        type: 'scatter',
        mode: 'lines',
        name: 'u₁',
        line: { color: INDIGO, width: 1.8, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      })
      traces.push({
        x: [-svd.u[1].x * RAY_LENGTH, svd.u[1].x * RAY_LENGTH],
        y: [-svd.u[1].y * RAY_LENGTH, svd.u[1].y * RAY_LENGTH],
        type: 'scatter',
        mode: 'lines',
        name: 'u₂',
        line: { color: INDIGO, width: 1.6, dash: 'dashdot' },
        hoverinfo: 'skip',
        showlegend: false,
      })

      // 半轴箭头：长度就是奇异值
      traces.push({
        x: [0, svd.sigma[0] * svd.u[0].x],
        y: [0, svd.sigma[0] * svd.u[0].y],
        type: 'scatter',
        mode: 'lines+markers',
        name: 'σ₁ 半轴',
        line: { color: INDIGO, width: 3 },
        marker: { color: INDIGO, size: 9 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      traces.push({
        x: [0, svd.sigma[1] * svd.u[1].x],
        y: [0, svd.sigma[1] * svd.u[1].y],
        type: 'scatter',
        mode: 'lines+markers',
        name: 'σ₂ 半轴',
        line: { color: INDIGO, width: 2.2 },
        marker: { color: INDIGO, size: 8 },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 分步演示里被追踪的两个生成向量
    if (mode === 'step') {
      traces.push({
        x: [0, frame.f1.x],
        y: [0, frame.f1.y],
        type: 'scatter',
        mode: 'lines+markers',
        name: 'f₁',
        line: { color: MALACHITE, width: 2.4 },
        marker: { color: MALACHITE, size: 8 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      traces.push({
        x: [0, frame.f2.x],
        y: [0, frame.f2.y],
        type: 'scatter',
        mode: 'lines+markers',
        name: 'f₂',
        line: { color: MALACHITE, width: 1.8, dash: 'dot' },
        marker: { color: MALACHITE, size: 7 },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    return traces
  }, [matrix, svd, frame, mode, progress])

  /** 图上标注：把分解里的关键量写成具体数值 */
  const annotations = useMemo<Array<Partial<Annotations>>>(() => {
    const list: Array<Partial<Annotations>> = []

    // 左上角：当前矩阵
    list.push({
      ...labelStyle(INK_2),
      xref: 'paper',
      yref: 'paper',
      x: 0.005,
      y: 0.985,
      xanchor: 'left',
      yanchor: 'top',
      text: 'A = ' + matText(matrix),
    })

    // 右上角：当前进度与阶段
    list.push({
      ...labelStyle(INK),
      xref: 'paper',
      yref: 'paper',
      x: 0.995,
      y: 0.985,
      xanchor: 'right',
      yanchor: 'top',
      text: frame.stageText,
    })

    if (!svd.isZero) {
      // 关键关系：A v₁ = σ₁ u₁
      const av1 = applyMat(matrix, svd.v[0])
      list.push({
        ...labelStyle(INK_2),
        xref: 'paper',
        yref: 'paper',
        x: 0.995,
        y: 0.9,
        xanchor: 'right',
        yanchor: 'top',
        text: 'A v₁ = σ₁ u₁ = ' + vecText(av1),
      })

      // 半轴端点：写出奇异值
      list.push({
        ...labelStyle(INDIGO),
        x: svd.sigma[0] * svd.u[0].x,
        y: svd.sigma[0] * svd.u[0].y,
        xanchor: 'center',
        yanchor: 'bottom',
        text: 'σ₁ = ' + fmt(svd.sigma[0], 4),
      })
      if (svd.sigma[1] > ZERO_TOLERANCE) {
        list.push({
          ...labelStyle(INDIGO),
          x: svd.sigma[1] * svd.u[1].x,
          y: svd.sigma[1] * svd.u[1].y,
          xanchor: 'center',
          yanchor: 'bottom',
          text: 'σ₂ = ' + fmt(svd.sigma[1], 4),
        })
      }

      // 奇异向量的方向标签
      list.push({
        ...labelStyle(GAMBOGE),
        x: svd.v[0].x * RAY_LENGTH,
        y: svd.v[0].y * RAY_LENGTH,
        xanchor: 'center',
        yanchor: 'bottom',
        text: 'v₁',
      })
      list.push({
        ...labelStyle(GAMBOGE),
        x: svd.v[1].x * RAY_LENGTH,
        y: svd.v[1].y * RAY_LENGTH,
        xanchor: 'center',
        yanchor: 'bottom',
        text: 'v₂',
      })
      list.push({
        ...labelStyle(INDIGO),
        x: svd.u[0].x * RAY_LENGTH,
        y: svd.u[0].y * RAY_LENGTH,
        xanchor: 'center',
        yanchor: 'top',
        text: 'u₁',
      })
      list.push({
        ...labelStyle(INDIGO),
        x: svd.u[1].x * RAY_LENGTH,
        y: svd.u[1].y * RAY_LENGTH,
        xanchor: 'center',
        yanchor: 'top',
        text: 'u₂',
      })
    }

    return list
  }, [matrix, svd, frame])

  const layout: Partial<Layout> = {
    // uirevision：动画与重渲染时保留用户自己的缩放
    uirevision: 'svd-' + [matrix.a, matrix.b, matrix.c, matrix.d].join('_'),
    xaxis: axisWithView(
      {
        title: 'x' as unknown as Partial<DataTitle>,
        zeroline: true,
        showspikes: false,
        scaleanchor: 'y' as const,
        scaleratio: 1,
      },
      viewRange?.x ?? defaultView.x
    ),
    yaxis: axisWithView(
      { title: 'y' as unknown as Partial<DataTitle>, zeroline: true, showspikes: false },
      viewRange?.y ?? defaultView.y
    ),
    showlegend: false,
    hovermode: 'closest',
    dragmode: 'pan',
    autosize: true,
    annotations,
    margin: { t: 24, r: 24, b: 48, l: 56 },
  }

  /** 结论全部由数据判断，不写死 */
  const facts = useMemo(() => {
    const tol = ZERO_TOLERANCE * Math.max(svd.sigma[0], 1)
    const isotropic = Math.abs(svd.sigma[0] - svd.sigma[1]) <= tol * Math.max(svd.sigma[0], 1)
    const rankDeficient = svd.rank < 2
    const illConditioned = svd.condition !== null && svd.condition >= 100
    const symmetric = Math.abs(matrix.b - matrix.c) <= 1e-12
    const allRealEigen = eig.every((value) => Math.abs(value.im) < 1e-9)
    const psd = symmetric && allRealEigen && eig.every((value) => value.re >= -tol)
    const eigModuli = eig.map((value) => Math.hypot(value.re, value.im)).sort((x, y) => y - x)
    const moduliMatch =
      Math.abs(eigModuli[0] - svd.sigma[0]) <= tol * Math.max(svd.sigma[0], 1) &&
      Math.abs(eigModuli[1] - svd.sigma[1]) <= tol * Math.max(svd.sigma[0], 1)

    let status: string
    let statusKind: 'success' | 'warning' = 'success'
    if (svd.isZero) {
      status = '零矩阵：σ₁ = σ₂ = 0，像缩成一个点，奇异方向不可得'
      statusKind = 'warning'
    } else if (rankDeficient) {
      status = '秩亏：σ₂ = 0，r(A) = ' + svd.rank + '，条件数不可得'
      statusKind = 'warning'
    } else if (illConditioned) {
      status = '病态：条件数 σ₁/σ₂ = ' + fmt(svd.condition ?? 0, 4) + '，接近奇异'
      statusKind = 'warning'
    } else if (isotropic) {
      status = '各向同性：σ₁ = σ₂ = ' + fmt(svd.sigma[0], 4) + '，单位圆的像仍是圆'
      statusKind = 'success'
    } else {
      status = '满秩：条件数 σ₁/σ₂ = ' + fmt(svd.condition ?? 0, 4)
      statusKind = 'success'
    }

    return {
      tol,
      isotropic,
      rankDeficient,
      illConditioned,
      psd,
      eigModuli,
      moduliMatch,
      status,
      statusKind,
    }
  }, [svd, eig, matrix])

  /** 读数条：把分解的关键量写成当前状态的具体数值 */
  const renderReadout = () => {
    const av1 = applyMat(matrix, svd.v[0])
    const directionText = svd.isZero
      ? '零矩阵：奇异方向不可得'
      : svd.rank === 1
        ? 'v₂ 取自零空间（只要求 v₂ ⟂ v₁，取法不唯一）'
        : 'v₁ ⟂ v₂，方向唯一到符号'

    return (
      <div className="viz-readout" aria-label="奇异值分解的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">奇异值读数</span>
          <span className="viz-readout-formula">A = U Σ Vᵀ，σ₁ ≥ σ₂ ≥ 0（σᵢ = √λᵢ(AᵀA)）</span>
        </div>

        <span className="viz-readout-side">奇异值</span>
        <span className="viz-readout-cell">
          σ₁ = <b>{fmt(svd.sigma[0], 4)}</b>
        </span>
        <span className="viz-readout-cell">
          σ₂ = <b>{fmt(svd.sigma[1], 4)}</b>
        </span>
        <span className="viz-readout-cell ok">Σ 对角元非负且降序 ✓</span>

        <span className="viz-readout-side">秩与范数</span>
        <span className="viz-readout-cell">
          r(A) = <b>{svd.rank}</b>
        </span>
        <span className="viz-readout-cell">
          ‖A‖_F = <b>{fmt(svd.frobenius, 4)}</b>
        </span>
        <span
          className={
            'viz-readout-cell ' +
            (Math.abs(svd.frobenius ** 2 - (svd.sigma[0] ** 2 + svd.sigma[1] ** 2)) <=
            facts.tol * Math.max(svd.frobenius ** 2, 1)
              ? 'ok'
              : 'bad')
          }
        >
          ‖A‖_F² = σ₁² + σ₂² ✓
        </span>

        <span className="viz-readout-side">稳定性</span>
        <span className={'viz-readout-cell ' + (svd.condition === null ? 'bad' : 'ok')}>
          条件数 σ₁/σ₂ ={' '}
          {svd.condition === null ? (
            '不可得'
          ) : (
            <>
              <b>{fmt(svd.condition, 4)}</b>
            </>
          )}
        </span>
        <span className="viz-readout-cell">
          λ_max(AᵀA) = <b>{fmt(svd.lambda[0], 4)}</b>
        </span>
        <span className={'viz-readout-cell ' + (svd.rank === 2 ? 'ok' : 'bad')}>
          {svd.rank === 2 ? 'A 可逆：σ₂ > 0' : 'A 不可逆：σ₂ = 0'}
        </span>

        <span className="viz-readout-side">分解验证</span>
        <span className="viz-readout-cell">
          A v₁ = <b>{vecText(av1)}</b>
        </span>
        <span className="viz-readout-cell">
          ‖A − UΣVᵀ‖_F = <b>{fmt(svd.residual, 6)}</b>
        </span>
        <span className="viz-readout-cell">{directionText}</span>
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
      'σ₁ = ' +
      fmt(svd.sigma[0], 4) +
      '，σ₂ = ' +
      fmt(svd.sigma[1], 4) +
      '，r(A) = ' +
      svd.rank +
      '，条件数 ' +
      (svd.condition === null ? '不可得' : fmt(svd.condition, 4)) +
      '。单位圆经 A 变换后变成椭圆，半轴长就是奇异值'
    )
  }, [svd, activePreset])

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
          { label: '奇异值分解可视化' },
        ]}
        title="奇异值分解（SVD）可视化"
      />

      <VisualizationWorkspace
        visualizationTitle="奇异值分解 A = UΣVᵀ"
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
                  <label>演示进度</label>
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
              <div className="form-section-title">演示方式</div>
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-secondary btn-sm ' + (mode === 'all' ? 'btn-active' : '')}
                  onClick={() => setMode('all')}
                  title="整体变换：单位圆连续长成 A 的像"
                >
                  整体变换
                </button>
                <button
                  className={'btn btn-secondary btn-sm ' + (mode === 'step' ? 'btn-active' : '')}
                  onClick={() => setMode('step')}
                  title="分步演示：先转 Vᵀ，再缩放 Σ，最后转 U"
                >
                  分步演示
                </button>
              </div>
              <p className="form-helper">
                {mode === 'all'
                  ? '整体变换：A(t) = (1 − t)I + tA，椭圆从单位圆连续长到终态。'
                  : '分步演示：第 1 步旋转 Vᵀ，第 2 步沿坐标轴缩放 Σ，第 3 步旋转 U。'}
              </p>
            </div>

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
            title="奇异值分解可视化"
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
        }
        infoPanels={
          <>
            <CollapsibleSection title="奇异值分解 A = UΣVᵀ" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>分解</span>
                  <span>A = U Σ Vᵀ</span>
                </div>
                <div className="info-item">
                  <span>U 与 V</span>
                  <span>正交矩阵：UᵀU = VᵀV = I，Vᵀ 是 V 的转置</span>
                </div>
                <div className="info-item">
                  <span>Σ</span>
                  <span>diag(σ₁, σ₂)，σ₁ ≥ σ₂ ≥ 0</span>
                </div>
                <div className="info-item">
                  <span>σ 的来历</span>
                  <span>σᵢ = √λᵢ(AᵀA)：AᵀA 特征值的算术平方根</span>
                </div>
                <div className="info-item">
                  <span>几何意义</span>
                  <span>单位圆经 A 变成椭圆，半轴长 = σ₁、σ₂</span>
                </div>
                <div className="info-item">
                  <span>本例</span>
                  <span>
                    σ₁ = {fmt(svd.sigma[0], 4)}，σ₂ = {fmt(svd.sigma[1], 4)}，r(A) = {svd.rank}
                  </span>
                </div>
              </div>
              <p className="viz-note">
                奇异值不是 A 的特征值：它是 AᵀA 的特征值的算术平方根，所以恒为非负数。 Σ
                的对角元必须非负、且按非增顺序排列（σ₁ ≥ σ₂ ≥ 0）——否则同一个 A
                会有无穷多种「分解」， 失去唯一性可言。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="特征值 vs 奇异值（对照）" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>A 的特征值</span>
                  <span>
                    {formatComplex(eig[0].re, eig[0].im)}，{formatComplex(eig[1].re, eig[1].im)}
                  </span>
                </div>
                <div className="info-item">
                  <span>特征值的模 |λ|</span>
                  <span>
                    {fmt(facts.eigModuli[0], 4)}，{fmt(facts.eigModuli[1], 4)}
                  </span>
                </div>
                <div className="info-item">
                  <span>AᵀA 的特征值</span>
                  <span>
                    {fmt(svd.lambda[0], 4)}，{fmt(svd.lambda[1], 4)}
                  </span>
                </div>
                <div className="info-item">
                  <span>奇异值 σ</span>
                  <span>
                    {fmt(svd.sigma[0], 4)}，{fmt(svd.sigma[1], 4)}
                  </span>
                </div>
                <div className="info-item">
                  <span>σ 与 λ(A) 相同吗</span>
                  <span>
                    {facts.psd
                      ? '此处相同：A 对称且半正定，σ 就是 A 的特征值'
                      : '此处不同：σ 来自 AᵀA，不等于 A 的特征值'}
                  </span>
                </div>
                <div className="info-item">
                  <span>|λ(A)| 与 σ 相同吗</span>
                  <span>
                    {facts.moduliMatch
                      ? '模相同（这不代表特征值本身相同）'
                      : '模也不同：连长度都对不上'}
                  </span>
                </div>
              </div>
              <p className="viz-note">
                反例一：取 A = [[0, 1], [0, 0]]（幂零矩阵），它的特征值是 0 与 0， 但 AᵀA 的特征值是
                1 与 0，所以 σ₁ = 1、σ₂ = 0。 反例二：A = diag(1, −1)（反射）的特征值是 1 与
                −1，奇异值却是 1 与 1——负号被平方抹掉了。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="当前矩阵的分解结果" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>U（左奇异向量为列）</span>
                  <span>
                    {matText({ a: svd.u[0].x, b: svd.u[1].x, c: svd.u[0].y, d: svd.u[1].y })}
                  </span>
                </div>
                <div className="info-item">
                  <span>Σ</span>
                  <span>{matText({ a: svd.sigma[0], b: 0, c: 0, d: svd.sigma[1] })}</span>
                </div>
                <div className="info-item">
                  <span>V（右奇异向量为列）</span>
                  <span>
                    {matText({ a: svd.v[0].x, b: svd.v[1].x, c: svd.v[0].y, d: svd.v[1].y })}
                  </span>
                </div>
                <div className="info-item">
                  <span>Vᵀ</span>
                  <span>
                    {matText({ a: svd.v[0].x, b: svd.v[0].y, c: svd.v[1].x, d: svd.v[1].y })}
                  </span>
                </div>
                <div className="info-item">
                  <span>v₁ / u₁</span>
                  <span>
                    {vecText(svd.v[0])} / {vecText(svd.u[0])}
                  </span>
                </div>
                <div className="info-item">
                  <span>v₂ / u₂</span>
                  <span>
                    {vecText(svd.v[1])} / {vecText(svd.u[1])}
                  </span>
                </div>
                <div className="info-item">
                  <span>Frobenius 范数</span>
                  <span>‖A‖_F = {fmt(svd.frobenius, 4)}</span>
                </div>
                <div className="info-item">
                  <span>条件数 σ₁/σ₂</span>
                  <span>{svd.condition === null ? '不可得（σ₂ = 0）' : fmt(svd.condition, 4)}</span>
                </div>
                <div className="info-item">
                  <span>重构误差</span>
                  <span>‖A − UΣVᵀ‖_F = {fmt(svd.residual, 6)}</span>
                </div>
                <div className="info-item">
                  <span>向量的符号</span>
                  <span>不唯一：vᵢ 与 −vᵢ 等价，图上只画方向线</span>
                </div>
              </div>
              {svd.isZero && (
                <p className="viz-note">
                  A = 0：σ₁ = σ₂ = 0，单位圆的像缩成一个点，奇异向量的方向完全不可得，
                  条件数也无从定义（记作「不可得」）。
                </p>
              )}
              {svd.rank === 1 && !svd.isZero && (
                <p className="viz-note">
                  σ₂ = 0：右奇异向量 v₂ 只需落在 A 的零空间里（与 v₁ 正交即可，取法不唯一），
                  它的像恒为 0；条件数 σ₁/σ₂ 没有定义，记作「不可得」。
                </p>
              )}
              {facts.isotropic && !svd.isZero && (
                <p className="viz-note">
                  σ₁ = σ₂：两个奇异值相等，单位圆的像仍是圆。这种情况下 SVD 不唯一——
                  正交地旋转一对奇异向量，得到的分解同样正确。
                </p>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="分步演示：三步在做什么" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>第 1 步</span>
                  <span>
                    旋转 Vᵀ：把右奇异向量 v₁、v₂ 转到坐标轴上（此时像还是单位圆）
                    {frame.stage === 1 ? '　← 当前' : ''}
                  </span>
                </div>
                <div className="info-item">
                  <span>第 2 步</span>
                  <span>
                    沿坐标轴缩放 Σ：长度变成 σ₁、σ₂（像变成轴对齐的椭圆）
                    {frame.stage === 2 ? '　← 当前' : ''}
                  </span>
                </div>
                <div className="info-item">
                  <span>第 3 步</span>
                  <span>
                    旋转 U：把椭圆转到最终方向，得到 A 的像
                    {frame.stage === 3 ? '　← 当前' : ''}
                  </span>
                </div>
                <div className="info-item">
                  <span>当前</span>
                  <span>{frame.stageText}</span>
                </div>
              </div>
              <p className="viz-note">
                三步合起来就是 A = UΣVᵀ：Vᵀ 先把「主方向」摆正，Σ 负责拉伸，U 再把结果摆到最终位置。
                正交变换不改变长度，所以只有 Σ 这一步真正改变长度——被拉长的倍数正是奇异值。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="图上是什么" defaultExpanded={true} variant="success">
              <p>
                <span style={{ color: PURPLE }}>◯</span> 原单位圆：变换前的起点，半径 1
                <br />
                <span style={{ color: CINNABAR }}>◯</span> 当前的像：单位圆在 A
                下的像（椭圆），半轴长就是奇异值
                <br />
                <span style={{ color: AZURITE }}>◯</span> 终态椭圆：A(单位圆)，动画的终点
                <br />
                <span style={{ color: GAMBOGE }}>--</span> 右奇异向量 v₁ /
                v₂：源空间里被拉伸的方向（只画方向，符号不唯一）
                <br />
                <span style={{ color: INDIGO }}>—</span> 左奇异向量 u₁ / u₂，以及长度等于 σ
                的半轴箭头
                <br />
                <span style={{ color: MALACHITE }}>—</span> 分步演示里被追踪的两个生成向量 f₁、f₂
                <br />
                <span style={{ color: INK_3 }}>···</span> 分步演示：Σ 之后的轴对齐椭圆（U
                只是把它转个方向）
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
