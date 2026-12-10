/**
 * 正交化与谱定理交互实验页
 *
 * 两个主题全部在前端本地算，不调用后端：
 *   1. 施密特正交化（Gram–Schmidt）：先减去在已得向量上的投影，再归一化，
 *      逐向量分步演示。向量组线性相关或含零向量时，如实报告「不可得」，
 *      不用假的数字糊弄过去；
 *   2. 实对称矩阵的谱定理：特征值、特征向量、正交对角化 A = QΛQᵀ，
 *      并逐项验证 QᵀQ = I 与 A − QΛQᵀ = 0。矩阵非对称时如实说明谱定理不适用。
 *
 * 图上只画确定的东西：特征向量的符号不唯一（v 与 −v 等价），
 * 所以固定一个可复现的取向约定，并在说明栏里讲清楚。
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
import TabBar from '../components/TabBar'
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

/** 主题（标签页） */
type TabKey = 'schmidt' | 'spectral'

/**
 * 一条曲线的描述。只写本页真正用到的字段，避免 any。
 */
interface Trace {
  x?: number[]
  y?: number[]
  type?: 'scatter'
  mode?: 'lines' | 'markers'
  name?: string
  line?: { color?: string; width?: number; dash?: 'solid' | 'dot' | 'dash' | 'dashdot' }
  marker?: { color?: string; size?: number; symbol?: string }
  fill?: 'toself'
  fillcolor?: string
  opacity?: number
  hoverinfo?: string
  showlegend?: boolean
}

/** 图上标注：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

/** 坐标轴配置：标题、零线、尖刺与视口范围 */
interface AxisSpec {
  title: string
  zeroline: boolean
  showspikes: boolean
  scaleanchor?: string
  scaleratio?: number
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
  autosize: boolean
  annotations: Annotation[]
  margin: { t: number; r: number; b: number; l: number }
}

const TABS: Array<{ key: TabKey; label: string }> = [
  { key: 'schmidt', label: '施密特正交化' },
  { key: 'spectral', label: '实对称矩阵与谱定理' },
]

/** 判定为零的相对阈值 */
const ZERO_TOL = 1e-9

/** 输入坐标 / 矩阵元素允许的范围 */
const INPUT_LIMIT = 10

/** 坐标超出这个倍数就认为「已经退化到没有方向」 */
const DEGENERATE_FACTOR = 1e-9

/** 一轮演示动画的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 6000

/** 单位圆的采样点数 */
const CIRCLE_POINTS = 181

/* =====================================================
   基础向量运算
   ===================================================== */

function dot(a: Vec2, b: Vec2): number {
  return a.x * b.x + a.y * b.y
}

function norm(a: Vec2): number {
  return Math.hypot(a.x, a.y)
}

function scaleVec(a: Vec2, k: number): Vec2 {
  return { x: a.x * k, y: a.y * k }
}

function subVec(a: Vec2, b: Vec2): Vec2 {
  return { x: a.x - b.x, y: a.y - b.y }
}

function unitVec(a: Vec2): Vec2 {
  const n = norm(a)
  return n > 0 ? scaleVec(a, 1 / n) : { x: 0, y: 0 }
}

function vecText(v: Vec2, digits = 3): string {
  return '(' + fmt(v.x, digits) + ', ' + fmt(v.y, digits) + ')'
}

/** 十六进制色值转成带透明度的 rgba，填充块用得上 */
function withAlpha(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/* =====================================================
   施密特正交化
   ===================================================== */

/** 一步正交化的完整记录 */
interface SchStep {
  /** 这一步处理的原向量 */
  vec: Vec2
  /** ‖v‖ */
  normV: number
  /** 投影系数 ⟨v, e_j⟩（j 为已经得到的正交向量） */
  coefs: number[]
  /** 投影向量 c_j e_j */
  projVecs: Vec2[]
  /** 余量 u = v − Σ c_j e_j */
  residual: Vec2
  /** ‖u‖ */
  normU: number
  /** 归一化结果 e = u / ‖u‖；失败时为 null */
  unit: Vec2 | null
  /** 失败原因；成功时为 null */
  failReason: string | null
}

/**
 * 经典施密特正交化（Gram–Schmidt）。
 *
 * u₁ = v₁，e₁ = u₁/‖u₁‖；
 * u_k = v_k − Σ_{j<k} ⟨v_k, e_j⟩ e_j，e_k = u_k/‖u_k‖。
 *
 * 两种退化如实报告：
 *   - 原向量是零向量：无从归一化；
 *   - 减去投影后余量为零：原向量与已得向量线性相关，整个过程在此中断，
 *     之后的正交向量记为「不可得」（教材上施密特正交化只对线性无关向量组进行）。
 */
function gramSchmidt(vecs: Vec2[]): SchStep[] {
  const steps: SchStep[] = []
  const units: Array<Vec2 | null> = []

  for (let k = 0; k < vecs.length; k++) {
    const v = vecs[k]
    const normV = norm(v)
    const coefs: number[] = []
    const projVecs: Vec2[] = []
    let residual: Vec2 = { x: v.x, y: v.y }
    let blocked = false

    for (let j = 0; j < k; j++) {
      const ej = units[j]
      if (!ej) {
        blocked = true
        break
      }
      const c = dot(v, ej)
      coefs.push(c)
      const proj = scaleVec(ej, c)
      projVecs.push(proj)
      residual = subVec(residual, proj)
    }

    if (blocked) {
      // 前一步已经失败，本步没有可用的投影，余量无从谈起
      residual = { x: 0, y: 0 }
    }
    const normU = norm(residual)
    let unit: Vec2 | null = null
    let failReason: string | null = null

    if (blocked) {
      failReason = '前一步已经失败，本步不可得'
    } else if (normV <= ZERO_TOL) {
      failReason = '零向量无法归一化'
    } else if (normU <= DEGENERATE_FACTOR * Math.max(normV, 1)) {
      failReason = '减去投影后余量为零（原向量组线性相关）'
    } else {
      unit = scaleVec(residual, 1 / normU)
    }

    units.push(unit)
    steps.push({ vec: v, normV, coefs, projVecs, residual, normU, unit, failReason })
  }

  return steps
}

/** 一轮动画停在第几步 */
interface SchFrame {
  /** 当前处理的向量序号（0 起） */
  index: number
  /** 0 = 减去投影，1 = 归一化 */
  phase: 0 | 1
  /** 当前阶段内部的进度 0→1 */
  t: number
  /** 已经画出来的投影个数 */
  revealed: number
  /** 正在减的那个投影已经减掉的比例 0→1 */
  frac: number
  /** 当前余量（还没减完投影时的中间状态） */
  residual: Vec2
}

/**
 * 把 0→1 的全局进度映射到「每个向量两个阶段」的分步演示上。
 * 进度铺满（=1）时停在最后一步的终点。
 */
function schmidtFrame(steps: SchStep[], progress: number): SchFrame {
  const count = Math.max(1, steps.length * 2)
  const clamped = Math.min(1, Math.max(0, progress))
  // 每个向量占两个阶段：0 = 减去投影，1 = 归一化
  const scaled = clamped * count
  const phaseIndex = Math.min(count - 1, Math.floor(scaled))
  const index = Math.min(steps.length - 1, Math.floor(phaseIndex / 2))
  const phase: 0 | 1 = phaseIndex % 2 === 0 ? 0 : 1
  const t = clamped >= 1 ? 1 : scaled - phaseIndex
  const step = steps[index]

  if (!step) {
    return { index: 0, phase: 0, t: 0, revealed: 0, frac: 0, residual: { x: 0, y: 0 } }
  }

  const m = step.projVecs.length
  // 投影逐个减掉：已完成 full 个，正在减第 full 个的 frac 部分，
  // 余量因此从原向量 v 连续缩短到 u
  const projScaled = phase === 1 ? m : t * m
  const full = Math.min(m, Math.floor(projScaled))
  const frac = Math.min(1, Math.max(0, projScaled - full))

  let residual: Vec2 = { x: step.vec.x, y: step.vec.y }
  for (let j = 0; j < full; j++) {
    residual = subVec(residual, step.projVecs[j])
  }
  if (frac > 0 && full < m) {
    residual = subVec(residual, scaleVec(step.projVecs[full], frac))
  }
  const revealed = frac > 0 && full < m ? full + 1 : full

  return { index, phase, t, revealed, frac: full < m ? frac : 0, residual }
}

/* =====================================================
   实对称矩阵的特征分解
   ===================================================== */

/** 2×2 矩阵的特征分解结果 */
interface Eigen2 {
  /** 矩阵是否对称（|b − c| 在相对容差内） */
  symmetric: boolean
  /** 特征值是否为实数 */
  real: boolean
  /** 实特征值，按降序；非实时为 null */
  lambda: [number, number] | null
  /** 共轭复特征值 */
  complexPair: { re: number; im: number } | null
  /** 单位特征向量；不可得时为 null */
  q: [Vec2, Vec2] | null
  /** 第二个特征向量不可得（亏根）时为 true */
  defective: boolean
  /** ⟨q₁, q₂⟩ */
  ortho: number | null
  /** ‖QᵀQ − I‖_F */
  qtqError: number | null
  /** ‖A − QΛQᵀ‖_F */
  reconError: number | null
  /** 特征空间维数（重特征值时为 2） */
  eigSpaceDim: number | null
  /** 是否可以正交对角化 */
  orthogonallyDiagonalizable: boolean
  /** 结论说明 */
  reason: string
}

/**
 * 2×2 矩阵 A − λI 的零空间方向（单位向量）。
 * 取模较大的那一行的法向量；整张矩阵为零时返回 null（零空间是整个平面）。
 */
function nullDirection(m00: number, m01: number, m10: number, m11: number): Vec2 | null {
  const r1 = Math.hypot(m00, m01)
  const r2 = Math.hypot(m10, m11)
  if (r1 >= r2 && r1 > 0) return unitVec({ x: -m01, y: m00 })
  if (r2 > 0) return unitVec({ x: -m11, y: m10 })
  return null
}

/** 2×2 矩阵的特征值与特征向量（本地计算） */
function eigen2(m: Mat2): Eigen2 {
  const { a, b, c, d } = m
  const tr = a + d
  const det = a * d - b * c
  const disc = tr * tr - 4 * det
  const scale = Math.max(Math.abs(a), Math.abs(b), Math.abs(c), Math.abs(d), 1)
  const symmetric = Math.abs(b - c) <= 1e-12 * scale
  const tol = 1e-12 * scale

  if (!symmetric) {
    // 非对称：先看特征值是不是实的
    if (disc < -tol) {
      const im = Math.sqrt(-disc) / 2
      return {
        symmetric: false,
        real: false,
        lambda: null,
        complexPair: { re: tr / 2, im },
        q: null,
        defective: false,
        ortho: null,
        qtqError: null,
        reconError: null,
        eigSpaceDim: null,
        orthogonallyDiagonalizable: false,
        reason: '特征值为复数 ' + fmt(tr / 2, 4) + ' ± ' + fmt(im, 4) + 'i，没有实特征向量',
      }
    }

    const s = Math.sqrt(Math.max(disc, 0))
    const l1 = (tr + s) / 2
    const l2 = (tr - s) / 2
    const distinct = Math.abs(l1 - l2) > tol

    if (!distinct) {
      // 重根但矩阵不是 λI：亏根，只有 1 维特征空间，第二个特征向量不可得
      const q1 = nullDirection(a - l1, b, c, d - l1)
      return {
        symmetric: false,
        real: true,
        lambda: [l1, l2],
        complexPair: null,
        q: null,
        defective: true,
        ortho: null,
        qtqError: null,
        reconError: null,
        eigSpaceDim: q1 ? 1 : 2,
        orthogonallyDiagonalizable: false,
        reason: '重根但矩阵不是 λI：特征空间只有 ' + (q1 ? 1 : 2) + ' 维，第二个特征向量不可得',
      }
    }

    const q1 = nullDirection(a - l1, b, c, d - l1)
    const q2 = nullDirection(a - l2, b, c, d - l2)
    const q: [Vec2, Vec2] | null = q1 && q2 ? [q1, q2] : null
    const ortho = q ? dot(q[0], q[1]) : null

    return {
      symmetric: false,
      real: true,
      lambda: [l1, l2],
      complexPair: null,
      q,
      defective: !q,
      ortho,
      qtqError: q ? orthogonalityError(q) : null,
      reconError: q ? reconstructionError(m, q, [l1, l2]) : null,
      eigSpaceDim: q ? 1 : null,
      orthogonallyDiagonalizable: false,
      reason: '矩阵非对称：特征向量互相不垂直，不能正交对角化',
    }
  }

  // 对称：disc = (a − d)² + 4b² ≥ 0，特征值一定是实数
  const s = Math.sqrt(Math.max(disc, 0))
  const l1 = (tr + s) / 2
  const l2 = (tr - s) / 2
  const distinct = Math.abs(l1 - l2) > tol

  if (!distinct) {
    // 对称 + 重特征值 ⟹ A = λI，特征空间是整个平面（维数 2）
    const q: [Vec2, Vec2] = [
      { x: 1, y: 0 },
      { x: 0, y: 1 },
    ]
    return {
      symmetric: true,
      real: true,
      lambda: [l1, l2],
      complexPair: null,
      q,
      defective: false,
      ortho: dot(q[0], q[1]),
      qtqError: orthogonalityError(q),
      reconError: reconstructionError(m, q, [l1, l2]),
      eigSpaceDim: 2,
      orthogonallyDiagonalizable: true,
      reason: '重特征值：A = λI，特征空间是整个平面（维数 2），任意正交基都可以当 Q',
    }
  }

  let q1 = nullDirection(a - l1, b, c, d - l1)
  let q2 = nullDirection(a - l2, b, c, d - l2)
  if (!q1 || !q2) {
    return {
      symmetric: true,
      real: true,
      lambda: [l1, l2],
      complexPair: null,
      q: null,
      defective: true,
      ortho: null,
      qtqError: null,
      reconError: null,
      eigSpaceDim: null,
      orthogonallyDiagonalizable: false,
      reason: '特征向量不可得',
    }
  }

  // 固定取向：q₁ 取上半平面（y > 0，或 y = 0 且 x > 0），q₂ 使 det(Q) = +1
  if (q1.y < -1e-12 || (Math.abs(q1.y) <= 1e-12 && q1.x < 0)) {
    q1 = { x: -q1.x, y: -q1.y }
  }
  if (q1.x * q2.y - q1.y * q2.x < 0) {
    q2 = { x: -q2.x, y: -q2.y }
  }
  const q: [Vec2, Vec2] = [q1, q2]

  return {
    symmetric: true,
    real: true,
    lambda: [l1, l2],
    complexPair: null,
    q,
    defective: false,
    ortho: dot(q[0], q[1]),
    qtqError: orthogonalityError(q),
    reconError: reconstructionError(m, q, [l1, l2]),
    eigSpaceDim: 1,
    orthogonallyDiagonalizable: true,
    reason: '实对称矩阵：特征值为实数，不同特征值的特征向量必然正交',
  }
}

/** ‖QᵀQ − I‖_F */
function orthogonalityError(q: [Vec2, Vec2]): number {
  const off = dot(q[0], q[1])
  const d1 = dot(q[0], q[0]) - 1
  const d2 = dot(q[1], q[1]) - 1
  return Math.sqrt(2 * off * off + d1 * d1 + d2 * d2)
}

/** ‖A − QΛQᵀ‖_F */
function reconstructionError(m: Mat2, q: [Vec2, Vec2], lambda: [number, number]): number {
  const rebuilt = [
    [
      lambda[0] * q[0].x * q[0].x + lambda[1] * q[1].x * q[1].x,
      lambda[0] * q[0].x * q[0].y + lambda[1] * q[1].x * q[1].y,
    ],
    [
      lambda[0] * q[0].y * q[0].x + lambda[1] * q[1].y * q[1].x,
      lambda[0] * q[0].y * q[0].y + lambda[1] * q[1].y * q[1].y,
    ],
  ]
  const original = [
    [m.a, m.b],
    [m.c, m.d],
  ]
  let sum = 0
  for (let i = 0; i < 2; i++) {
    for (let j = 0; j < 2; j++) {
      const diff = rebuilt[i][j] - original[i][j]
      sum += diff * diff
    }
  }
  return Math.sqrt(sum)
}

/** 单位圆上的点 */
function circlePoints(): { x: number[]; y: number[] } {
  const x: number[] = []
  const y: number[] = []
  for (let i = 0; i < CIRCLE_POINTS; i++) {
    const t = (i / (CIRCLE_POINTS - 1)) * 2 * Math.PI
    x.push(Math.cos(t))
    y.push(Math.sin(t))
  }
  return { x, y }
}

/** 单位圆在 A 下的像（椭圆） */
function ellipsePoints(m: Mat2): { x: number[]; y: number[] } {
  const x: number[] = []
  const y: number[] = []
  for (let i = 0; i < CIRCLE_POINTS; i++) {
    const t = (i / (CIRCLE_POINTS - 1)) * 2 * Math.PI
    const c = Math.cos(t)
    const s = Math.sin(t)
    x.push(m.a * c + m.b * s)
    y.push(m.c * c + m.d * s)
  }
  return { x, y }
}

/** 谱定理演示停在哪一步 */
interface SpectralFrame {
  /** 0 = 画 A 的像，1 = 画 q₁，2 = 画 q₂ */
  stage: number
  /** 阶段内部进度 */
  t: number
  /** 椭圆画出来的比例 */
  ellipseT: number
  /** q₁ 画出来的比例 */
  q1T: number
  /** q₂ 画出来的比例 */
  q2T: number
}

function spectralFrame(progress: number): SpectralFrame {
  const count = 3
  const clamped = Math.min(1, Math.max(0, progress))
  const raw = Math.min(count - 1e-9, clamped * count)
  const stage = Math.floor(raw)
  const t = clamped >= 1 ? 1 : raw - stage
  if (stage === 0) return { stage: 0, t, ellipseT: t, q1T: 0, q2T: 0 }
  if (stage === 1) return { stage: 1, t, ellipseT: 1, q1T: t, q2T: 0 }
  return { stage: 2, t, ellipseT: 1, q1T: 1, q2T: t }
}

/* =====================================================
   预设
   ===================================================== */

interface VecPreset {
  key: string
  label: string
  description: string
  count: number
  vectors: Vec2[]
}

const VEC_PRESETS: VecPreset[] = [
  {
    key: 'two',
    label: '经典两向量',
    description: 'v₁=(1,1)、v₂=(1,0)：⟨v₂,e₁⟩=1/√2，减去投影后得到 (−1,1)',
    count: 2,
    vectors: [
      { x: 1, y: 1 },
      { x: 1, y: 0 },
    ],
  },
  {
    key: 'three',
    label: '三向量（必然退化）',
    description: 'v₃=(0,1)=(1,1)−(1,0)：ℝ² 里最多只有 2 个线性无关向量，第三步必然不可得',
    count: 3,
    vectors: [
      { x: 1, y: 1 },
      { x: 1, y: 0 },
      { x: 0, y: 1 },
    ],
  },
  {
    key: 'orthogonal',
    label: '已正交（过程退化）',
    description: 'v₁=(2,0)、v₂=(0,3)：互相正交，投影全为零，过程没有内容',
    count: 2,
    vectors: [
      { x: 2, y: 0 },
      { x: 0, y: 3 },
    ],
  },
  {
    key: 'dependent',
    label: '线性相关（反例）',
    description: 'v₂=2v₁：第二个向量减去投影后是零向量，无法归一化',
    count: 2,
    vectors: [
      { x: 1, y: 0 },
      { x: 2, y: 0 },
    ],
  },
  {
    key: 'zero',
    label: '含零向量（反例）',
    description: 'v₁=(0,0)：零向量没有方向，第一步就不可得',
    count: 2,
    vectors: [
      { x: 0, y: 0 },
      { x: 1, y: 1 },
    ],
  },
  {
    key: 'parallel',
    label: '同向向量（反例）',
    description: 'v₁=(1,1)、v₂=(2,2)：共线，第二个向量落在已得的 e₁ 上',
    count: 2,
    vectors: [
      { x: 1, y: 1 },
      { x: 2, y: 2 },
    ],
  },
]

interface MatPreset {
  key: string
  label: string
  description: string
  matrix: Mat2
}

const MAT_PRESETS: MatPreset[] = [
  {
    key: 'distinct',
    label: '对称且特征值互异',
    description: 'A = [[2,1],[1,3]]：λ₁ = 4、λ₂ = 1，特征向量必然正交',
    matrix: { a: 2, b: 1, c: 1, d: 3 },
  },
  {
    key: 'identity',
    label: '单位矩阵',
    description: 'A = I：λ₁ = λ₂ = 1，任意正交基都是特征向量',
    matrix: { a: 1, b: 0, c: 0, d: 1 },
  },
  {
    key: 'repeated',
    label: '重特征值 λ = 3',
    description: 'A = 3I：特征空间是整个平面（维数 2），Q 不唯一，仍可正交对角化',
    matrix: { a: 3, b: 0, c: 0, d: 3 },
  },
  {
    key: 'zero',
    label: '零矩阵（退化）',
    description: 'A = 0：λ₁ = λ₂ = 0，单位圆被压成一个点',
    matrix: { a: 0, b: 0, c: 0, d: 0 },
  },
  {
    key: 'asym-real',
    label: '非对称但实特征值（反例）',
    description: 'A = [[1,2],[3,4]]：特征值是实的，但特征向量不垂直，谱定理不适用',
    matrix: { a: 1, b: 2, c: 3, d: 4 },
  },
  {
    key: 'asym-complex',
    label: '非对称复特征值（反例）',
    description: 'A = [[0,−1],[1,0]]：特征值 ±i，没有实特征向量，更谈不上正交对角化',
    matrix: { a: 0, b: -1, c: 1, d: 0 },
  },
]

/* =====================================================
   分享状态的编码
   ===================================================== */

const DEFAULT_VECS: Vec2[] = [
  { x: 1, y: 1 },
  { x: 1, y: 0 },
  { x: 0, y: 1 },
]
const DEFAULT_MAT: Mat2 = { a: 2, b: 1, c: 1, d: 3 }

function formatCoord(x: number): string {
  const rounded = Math.round(x * 1000) / 1000
  return String(rounded === 0 ? 0 : rounded)
}

function encodeVectors(vecs: Vec2[]): string {
  return vecs.map((v) => formatCoord(v.x) + ',' + formatCoord(v.y)).join(';')
}

function encodeMatrix(m: Mat2): string {
  return [m.a, m.b, m.c, m.d].map(formatCoord).join(',')
}

function clampCoord(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(INPUT_LIMIT, Math.max(-INPUT_LIMIT, value))
}

/** 解析向量串 "x,y;x,y;x,y"；坏数据回退到 null */
function parseVectors(raw: string): Vec2[] | null {
  const parts = raw.split(';')
  if (parts.length < 2 || parts.length > 3) return null
  const out: Vec2[] = []
  for (const part of parts) {
    const pair = part.split(',')
    if (pair.length !== 2) return null
    const x = Number(pair[0].trim())
    const y = Number(pair[1].trim())
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null
    out.push({ x: clampCoord(x), y: clampCoord(y) })
  }
  return out
}

/** 解析矩阵串 "a,b,c,d"；坏数据回退到 null */
function parseMatrix(raw: string): Mat2 | null {
  const parts = raw.split(',')
  if (parts.length !== 4) return null
  const nums = parts.map((part) => Number(part.trim()))
  if (nums.some((value) => !Number.isFinite(value))) return null
  return {
    a: clampCoord(nums[0]),
    b: clampCoord(nums[1]),
    c: clampCoord(nums[2]),
    d: clampCoord(nums[3]),
  }
}

/* =====================================================
   页面
   ===================================================== */

export default function Orthogonality() {
  // 分享状态：主题、向量组、向量个数与矩阵编码进 URL，复制链接即可复现这张图。
  // 动画进度、播放状态、缩放视图都不进链接——它们不是「题目」的一部分。
  const { initial: shared, publish: publishShare } = useShareState({
    tab: 'schmidt',
    n: 2,
    v: encodeVectors(DEFAULT_VECS),
    m: encodeMatrix(DEFAULT_MAT),
  })

  const sharedTab: TabKey = TABS.some((tab) => tab.key === shared.tab)
    ? (shared.tab as TabKey)
    : 'schmidt'
  const sharedCount = Math.round(Math.min(3, Math.max(2, shared.n)))
  const sharedVectors = parseVectors(String(shared.v)) ?? DEFAULT_VECS
  const sharedMatrix = parseMatrix(String(shared.m)) ?? DEFAULT_MAT

  const [tab, setTab] = useState<TabKey>(sharedTab)
  const [vecCount, setVecCount] = useState(sharedCount)
  const [vectors, setVectors] = useState<Vec2[]>(sharedVectors)
  const [matrix, setMatrix] = useState<Mat2>(sharedMatrix)

  // 动画：进度 0→1，默认铺满（直接看到终态），按播放才从头演示
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(1)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)

  // 用户当前的缩放 / 平移视图：重渲染时保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      tab,
      n: vecCount,
      v: encodeVectors(vectors),
      m: encodeMatrix(matrix),
    })
  }, [tab, vecCount, vectors, matrix, publishShare])

  // 换题目时回到自动定标（新的目标形状需要重新取景）
  useEffect(() => {
    setViewRange(null)
  }, [tab, vecCount, vectors, matrix])

  // 换主题时暂停演示
  useEffect(() => {
    setIsPlaying(false)
  }, [tab])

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

  /** 当前参与正交化的向量（只取前 vecCount 个） */
  const activeVectors = useMemo(() => vectors.slice(0, vecCount), [vectors, vecCount])

  /** 施密特正交化的全部步骤 */
  const steps = useMemo(() => gramSchmidt(activeVectors), [activeVectors])

  /** 当前动画停在哪一步 */
  const schFrame = useMemo(() => schmidtFrame(steps, progress), [steps, progress])

  /** 当前谱定理演示状态 */
  const specFrame = useMemo(() => spectralFrame(progress), [progress])

  /** 特征分解结果 */
  const eigen = useMemo(() => eigen2(matrix), [matrix])

  const handleVectorChange = useCallback((index: number, axis: 'x' | 'y', value: number) => {
    if (!Number.isFinite(value)) return
    setVectors((prev) => {
      const next = prev.map((vec, i) => (i === index ? { ...vec, [axis]: clampCoord(value) } : vec))
      return next
    })
  }, [])

  const handleMatrixChange = useCallback((field: keyof Mat2, value: number) => {
    if (!Number.isFinite(value)) return
    setMatrix((prev) => ({ ...prev, [field]: clampCoord(value) }))
  }, [])

  const applyVecPreset = useCallback((preset: VecPreset) => {
    setVecCount(preset.count)
    setVectors((prev) => {
      const next = prev.slice()
      // 预设只覆盖它真正给出的向量槽，没给出的槽保留用户原来的坐标
      preset.vectors.forEach((vec, index) => {
        if (index < next.length) next[index] = { ...vec }
      })
      return next
    })
  }, [])

  const applyMatPreset = useCallback((preset: MatPreset) => {
    setMatrix({ ...preset.matrix })
  }, [])

  /* ---------- 主题一：施密特正交化的默认视野 ---------- */

  const schDefaultView = useMemo(() => {
    let radius = 1.4
    for (const vec of activeVectors) {
      radius = Math.max(radius, norm(vec) * 1.25)
    }
    for (const step of steps) {
      if (step.unit) radius = Math.max(radius, 1.25)
    }
    return { x: [-radius, radius] as [number, number], y: [-radius, radius] as [number, number] }
  }, [activeVectors, steps])

  /* ---------- 主题二：谱定理的默认视野 ---------- */

  const specDefaultView = useMemo(() => {
    const ellipse = ellipsePoints(matrix)
    let radius = 1.4
    for (let i = 0; i < ellipse.x.length; i++) {
      radius = Math.max(radius, Math.abs(ellipse.x[i]) * 1.2, Math.abs(ellipse.y[i]) * 1.2)
    }
    return { x: [-radius, radius] as [number, number], y: [-radius, radius] as [number, number] }
  }, [matrix])

  /* ---------- 主题一：图上的数据 ---------- */

  const schPlotData = useMemo<Trace[]>(() => {
    const traces: Trace[] = []

    // 单位圆：e_k 都落在这个圆上
    const circle = circlePoints()
    traces.push({
      x: circle.x,
      y: circle.y,
      type: 'scatter',
      mode: 'lines',
      name: '单位圆',
      line: { color: PURPLE, width: 1.3, dash: 'dot' },
      fill: 'toself',
      fillcolor: withAlpha(PURPLE, 0.05),
      hoverinfo: 'skip',
      showlegend: false,
    })

    const current = schFrame.index

    // 原向量：当前正在处理的那个用朱砂，其余用墨色淡化
    activeVectors.forEach((vec, index) => {
      const isCurrent = index === current
      traces.push({
        x: [0, vec.x],
        y: [0, vec.y],
        type: 'scatter',
        mode: 'lines',
        name: 'v' + (index + 1),
        line: {
          color: isCurrent ? CINNABAR : INK_3,
          width: isCurrent ? 2.6 : 1.3,
          dash: isCurrent ? 'solid' : 'dot',
        },
        opacity: isCurrent ? 1 : 0.65,
        hoverinfo: 'skip',
        showlegend: false,
      })
      if (isCurrent) {
        traces.push({
          x: [vec.x],
          y: [vec.y],
          type: 'scatter',
          mode: 'markers',
          name: 'v' + (index + 1) + ' 端点',
          marker: { color: CINNABAR, size: 9, symbol: 'circle' },
          hoverinfo: 'skip',
          showlegend: false,
        })
      }
    })

    // 已经得到的正交向量 e_j：只画已经走过的步骤，
    // 当前这一步的 e_k 要到归一化阶段才从零长出来
    steps.forEach((step, index) => {
      if (!step.unit) return
      if (index > current) return
      const isCurrent = index === current
      if (isCurrent && schFrame.phase !== 1) return
      const shown = isCurrent ? scaleVec(step.unit, schFrame.t) : step.unit
      traces.push({
        x: [0, shown.x],
        y: [0, shown.y],
        type: 'scatter',
        mode: 'lines',
        name: 'e' + (index + 1),
        line: { color: MALACHITE, width: isCurrent ? 3 : 2.2 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      traces.push({
        x: [shown.x],
        y: [shown.y],
        type: 'scatter',
        mode: 'markers',
        name: 'e' + (index + 1) + ' 端点',
        marker: { color: MALACHITE, size: 9, symbol: 'diamond' },
        hoverinfo: 'skip',
        showlegend: false,
      })
    })

    // 当前这一步：投影分量与余量
    const step = steps[current]
    if (step) {
      step.projVecs.slice(0, schFrame.revealed).forEach((proj, index) => {
        // 正在减的那个投影只画已经减掉的那一段，和余量保持一致
        const isPartial = index === schFrame.revealed - 1 && schFrame.frac > 0
        const shown = isPartial ? scaleVec(proj, schFrame.frac) : proj
        traces.push({
          x: [0, shown.x],
          y: [0, shown.y],
          type: 'scatter',
          mode: 'lines',
          name: '投影',
          line: { color: GAMBOGE, width: 2, dash: 'dash' },
          hoverinfo: 'skip',
          showlegend: false,
        })
      })

      const residual = schFrame.residual
      if (norm(residual) > ZERO_TOL) {
        traces.push({
          x: [0, residual.x],
          y: [0, residual.y],
          type: 'scatter',
          mode: 'lines',
          name: '余量 u',
          line: { color: AZURITE, width: 3 },
          hoverinfo: 'skip',
          showlegend: false,
        })
        traces.push({
          x: [residual.x],
          y: [residual.y],
          type: 'scatter',
          mode: 'markers',
          name: '余量端点',
          marker: { color: AZURITE, size: 10, symbol: 'circle' },
          hoverinfo: 'skip',
          showlegend: false,
        })
      }
    }

    return traces
  }, [activeVectors, steps, schFrame])

  const schAnnotations = useMemo<Annotation[]>(() => {
    const list: Annotation[] = []
    const current = schFrame.index
    const step = steps[current]

    list.push({
      ...labelStyle(INK_2),
      xref: 'paper',
      yref: 'paper',
      x: 0.005,
      y: 0.985,
      xanchor: 'left',
      yanchor: 'top',
      text: activeVectors.map((vec, i) => 'v' + (i + 1) + ' = ' + vecText(vec)).join('   '),
    })

    if (step) {
      const stageText =
        schFrame.phase === 0
          ? '第 ' + (current + 1) + ' 步 · 减去投影'
          : '第 ' + (current + 1) + ' 步 · 归一化'
      list.push({
        ...labelStyle(INK),
        xref: 'paper',
        yref: 'paper',
        x: 0.995,
        y: 0.985,
        xanchor: 'right',
        yanchor: 'top',
        text: stageText,
      })

      if (step.failReason) {
        list.push({
          ...labelStyle(CINNABAR),
          xref: 'paper',
          yref: 'paper',
          x: 0.995,
          y: 0.9,
          xanchor: 'right',
          yanchor: 'top',
          text: '不可得：' + step.failReason,
        })
      } else {
        list.push({
          ...labelStyle(AZURITE),
          x: schFrame.residual.x,
          y: schFrame.residual.y,
          xanchor: 'center',
          yanchor: 'bottom',
          text: (schFrame.phase === 1 ? 'u = ' : '剩余 = ') + vecText(schFrame.residual),
        })
      }
    }

    // 标注每个原向量与已经得到的正交向量
    activeVectors.forEach((vec, index) => {
      list.push({
        ...labelStyle(index === current ? CINNABAR : INK_3),
        x: vec.x,
        y: vec.y,
        xanchor: 'center',
        yanchor: 'bottom',
        text: 'v' + (index + 1),
      })
    })
    steps.forEach((stepItem, index) => {
      if (!stepItem.unit) return
      if (index > current) return
      const isCurrent = index === current
      if (isCurrent && schFrame.phase !== 1) return
      const shown = isCurrent ? scaleVec(stepItem.unit, schFrame.t) : stepItem.unit
      list.push({
        ...labelStyle(MALACHITE),
        x: shown.x,
        y: shown.y,
        xanchor: 'center',
        yanchor: 'top',
        text: 'e' + (index + 1),
      })
    })

    return list
  }, [activeVectors, steps, schFrame])

  /* ---------- 主题二：图上的数据 ---------- */

  const specPlotData = useMemo<Trace[]>(() => {
    const traces: Trace[] = []

    // 单位圆
    const circle = circlePoints()
    traces.push({
      x: circle.x,
      y: circle.y,
      type: 'scatter',
      mode: 'lines',
      name: '单位圆',
      line: { color: PURPLE, width: 1.3, dash: 'dot' },
      fill: 'toself',
      fillcolor: withAlpha(PURPLE, 0.05),
      hoverinfo: 'skip',
      showlegend: false,
    })

    // 单位圆在 A 下的像
    const ellipse = ellipsePoints(matrix)
    const shown = Math.max(2, Math.ceil(specFrame.ellipseT * ellipse.x.length))
    traces.push({
      x: ellipse.x.slice(0, shown),
      y: ellipse.y.slice(0, shown),
      type: 'scatter',
      mode: 'lines',
      name: 'A 的像',
      line: { color: INDIGO, width: 2.4 },
      hoverinfo: 'skip',
      showlegend: false,
    })

    const q = eigen.q
    if (q) {
      const q1Shown = scaleVec(q[0], specFrame.q1T)
      const q2Shown = scaleVec(q[1], specFrame.q2T)
      traces.push({
        x: [0, q1Shown.x],
        y: [0, q1Shown.y],
        type: 'scatter',
        mode: 'lines',
        name: 'q₁',
        line: { color: MALACHITE, width: 2.6 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      traces.push({
        x: [0, q2Shown.x],
        y: [0, q2Shown.y],
        type: 'scatter',
        mode: 'lines',
        name: 'q₂',
        line: { color: AZURITE, width: 2.6 },
        hoverinfo: 'skip',
        showlegend: false,
      })

      // A q_i = λ_i q_i：半轴长度就是 |λ_i|
      if (eigen.lambda) {
        const [l1, l2] = eigen.lambda
        traces.push({
          x: [0, l1 * q1Shown.x],
          y: [0, l1 * q1Shown.y],
          type: 'scatter',
          mode: 'lines',
          name: 'Aq₁',
          line: { color: GAMBOGE, width: 2.2, dash: 'dot' },
          hoverinfo: 'skip',
          showlegend: false,
        })
        traces.push({
          x: [0, l2 * q2Shown.x],
          y: [0, l2 * q2Shown.y],
          type: 'scatter',
          mode: 'lines',
          name: 'Aq₂',
          line: { color: GAMBOGE, width: 2, dash: 'dashdot' },
          hoverinfo: 'skip',
          showlegend: false,
        })
      }
    }

    return traces
  }, [matrix, eigen, specFrame])

  const specAnnotations = useMemo<Annotation[]>(() => {
    const list: Annotation[] = []
    const q = eigen.q

    list.push({
      ...labelStyle(INK_2),
      xref: 'paper',
      yref: 'paper',
      x: 0.005,
      y: 0.985,
      xanchor: 'left',
      yanchor: 'top',
      text:
        'A = [[' +
        fmt(matrix.a, 4) +
        ', ' +
        fmt(matrix.b, 4) +
        '], [' +
        fmt(matrix.c, 4) +
        ', ' +
        fmt(matrix.d, 4) +
        ']]',
    })

    list.push({
      ...labelStyle(INK),
      xref: 'paper',
      yref: 'paper',
      x: 0.995,
      y: 0.985,
      xanchor: 'right',
      yanchor: 'top',
      text: eigen.reason,
    })

    if (q && eigen.lambda) {
      const q1Shown = scaleVec(q[0], specFrame.q1T)
      const q2Shown = scaleVec(q[1], specFrame.q2T)
      list.push({
        ...labelStyle(MALACHITE),
        x: q1Shown.x,
        y: q1Shown.y,
        xanchor: 'center',
        yanchor: 'bottom',
        text: 'q₁ = ' + vecText(q[0]),
      })
      list.push({
        ...labelStyle(AZURITE),
        x: q2Shown.x,
        y: q2Shown.y,
        xanchor: 'center',
        yanchor: 'top',
        text: 'q₂ = ' + vecText(q[1]),
      })
      list.push({
        ...labelStyle(GAMBOGE),
        xref: 'paper',
        yref: 'paper',
        x: 0.005,
        y: 0.9,
        xanchor: 'left',
        yanchor: 'top',
        text:
          'λ₁ = ' +
          fmt(eigen.lambda[0], 4) +
          '，λ₂ = ' +
          fmt(eigen.lambda[1], 4) +
          (eigen.symmetric ? '，A = QΛQᵀ' : '，但 A ≠ QΛQᵀ（非对称）'),
      })
    } else if (eigen.complexPair) {
      list.push({
        ...labelStyle(CINNABAR),
        xref: 'paper',
        yref: 'paper',
        x: 0.005,
        y: 0.9,
        xanchor: 'left',
        yanchor: 'top',
        text:
          'λ = ' +
          fmt(eigen.complexPair.re, 4) +
          ' ± ' +
          fmt(eigen.complexPair.im, 4) +
          'i，特征向量不可得',
      })
    }

    return list
  }, [matrix, eigen, specFrame])

  /* ---------- 状态结论：全部由数据判断 ---------- */

  const schFacts = useMemo(() => {
    const failedIndex = steps.findIndex((step) => step.failReason !== null)
    const succeeded = failedIndex === -1
    const units = steps.map((step) => step.unit)
    const pairs: Array<{ i: number; j: number; value: number | null }> = []
    for (let i = 0; i < units.length; i++) {
      for (let j = i + 1; j < units.length; j++) {
        pairs.push({
          i,
          j,
          value: units[i] && units[j] ? dot(units[i] as Vec2, units[j] as Vec2) : null,
        })
      }
    }
    let status: string
    let statusKind: 'success' | 'warning' = 'success'
    if (!succeeded) {
      const step = steps[failedIndex]
      status = '第 ' + (failedIndex + 1) + ' 步不可得：' + (step ? step.failReason : '')
      statusKind = 'warning'
    } else if (activeVectors.length < 2) {
      status = '只有一个向量：正交化没有内容'
      statusKind = 'warning'
    } else {
      status = '得到 ' + units.length + ' 个标准正交向量，两两内积为 0 ✓'
    }
    return { failedIndex, succeeded, units, pairs, status, statusKind }
  }, [steps, activeVectors.length])

  const specFacts = useMemo(() => {
    let status: string
    let statusKind: 'success' | 'warning' = 'success'
    if (!eigen.symmetric) {
      status = eigen.real
        ? '矩阵非对称：谱定理不适用（特征向量不垂直）'
        : '矩阵非对称且特征值为复数：谱定理不适用'
      statusKind = 'warning'
    } else if (!eigen.q || !eigen.lambda) {
      status = '特征向量不可得'
      statusKind = 'warning'
    } else {
      status =
        '实对称矩阵：λ₁ = ' +
        fmt(eigen.lambda[0], 4) +
        '，λ₂ = ' +
        fmt(eigen.lambda[1], 4) +
        '，可正交对角化 ✓'
    }
    return { status, statusKind }
  }, [eigen])

  /* ---------- 读数条 ---------- */

  const renderSchmidtReadout = () => {
    const step = steps[schFrame.index]
    const failed = schFacts.failedIndex !== -1

    return (
      <div className="viz-readout" aria-label="施密特正交化的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">施密特正交化读数</span>
          <span className="viz-readout-formula">u = v − Σ⟨v, eⱼ⟩eⱼ，e = u/‖u‖</span>
        </div>

        <span className="viz-readout-side">当前步骤</span>
        <span className="viz-readout-cell">
          第 <b>{schFrame.index + 1}</b> 步 / 共 {steps.length} 步（
          {schFrame.phase === 0 ? '减去投影' : '归一化'}）
        </span>
        <span className="viz-readout-cell">
          ‖v<sub>{schFrame.index + 1}</sub>‖ = <b>{step ? fmt(step.normV, 4) : '—'}</b>
        </span>
        <span className="viz-readout-cell">
          ‖u<sub>{schFrame.index + 1}</sub>‖ ={' '}
          <b>{step && step.failReason === null ? fmt(step.normU, 4) : '不可得'}</b>
        </span>

        <span className="viz-readout-side">内积与投影</span>
        {step && step.coefs.length > 0 ? (
          <>
            {step.coefs.slice(0, schFrame.revealed).map((coef, index) => (
              <span className="viz-readout-cell" key={'coef-' + index}>
                ⟨v<sub>{schFrame.index + 1}</sub>, e<sub>{index + 1}</sub>⟩ = <b>{fmt(coef, 4)}</b>
              </span>
            ))}
            <span className="viz-readout-cell">
              投影分量 ={' '}
              <b>
                {step.projVecs
                  .slice(0, schFrame.revealed)
                  .map((proj) => vecText(proj, 3))
                  .join(' + ') || '尚未画出'}
              </b>
            </span>
          </>
        ) : (
          <span className="viz-readout-cell">
            {step && step.failReason
              ? '前一步已失败，本步没有可用的投影'
              : '第一个向量不需要投影，直接归一化'}
          </span>
        )}
        <span className={'viz-readout-cell ' + (step && step.failReason ? 'bad' : 'ok')}>
          {step && step.failReason ? <>不可得：{step.failReason} ✗</> : <>余量非零，可以归一化 ✓</>}
        </span>

        <span className="viz-readout-side">正交性验证</span>
        {schFacts.pairs.length > 0 ? (
          schFacts.pairs.map((pair) => (
            <span
              className={
                'viz-readout-cell ' +
                (pair.value === null ? 'bad' : Math.abs(pair.value) < 1e-9 ? 'ok' : 'bad')
              }
              key={'pair-' + pair.i + '-' + pair.j}
            >
              ⟨e<sub>{pair.i + 1}</sub>, e<sub>{pair.j + 1}</sub>⟩ ={' '}
              {pair.value === null ? '不可得' : <b>{fmt(pair.value, 6)}</b>}{' '}
              {pair.value === null ? '✗' : Math.abs(pair.value) < 1e-9 ? '✓' : '✗'}
            </span>
          ))
        ) : (
          <span className="viz-readout-cell">不足两个向量，无法验证两两正交</span>
        )}
        <span className={'viz-readout-cell ' + (failed ? 'bad' : 'ok')}>
          {failed ? '正交化中断：不是标准正交组 ✗' : '得到标准正交组 ✓'}
        </span>
      </div>
    )
  }

  const renderSpectralReadout = () => {
    const lambda = eigen.lambda
    const q = eigen.q
    const orthoOk = eigen.ortho !== null && Math.abs(eigen.ortho) < 1e-9
    const qtqOk = eigen.qtqError !== null && eigen.qtqError < 1e-9
    const reconOk = eigen.reconError !== null && eigen.reconError < 1e-9

    return (
      <div className="viz-readout" aria-label="谱定理的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">谱定理读数</span>
          <span className="viz-readout-formula">A = QΛQᵀ，QᵀQ = I</span>
        </div>

        <span className="viz-readout-side">特征值</span>
        <span className="viz-readout-cell">
          λ₁ = <b>{lambda ? fmt(lambda[0], 4) : eigen.complexPair ? '不可得' : '—'}</b>
        </span>
        <span className="viz-readout-cell">
          λ₂ = <b>{lambda ? fmt(lambda[1], 4) : eigen.complexPair ? '不可得' : '—'}</b>
        </span>
        <span className="viz-readout-cell">
          {eigen.complexPair
            ? 'λ = ' + fmt(eigen.complexPair.re, 4) + ' ± ' + fmt(eigen.complexPair.im, 4) + 'i'
            : 'tr(A) = ' +
              fmt(matrix.a + matrix.d, 4) +
              '，det(A) = ' +
              fmt(matrix.a * matrix.d - matrix.b * matrix.c, 4)}
        </span>

        <span className="viz-readout-side">特征向量</span>
        <span className="viz-readout-cell">
          q₁ = <b>{q ? vecText(q[0], 4) : '不可得'}</b>
        </span>
        <span className="viz-readout-cell">
          q₂ = <b>{q ? vecText(q[1], 4) : '不可得'}</b>
        </span>
        <span className={'viz-readout-cell ' + (orthoOk ? 'ok' : 'bad')}>
          ⟨q₁, q₂⟩ = {eigen.ortho === null ? '不可得' : <b>{fmt(eigen.ortho, 6)}</b>}{' '}
          {orthoOk ? '✓' : '✗'}
        </span>

        <span className="viz-readout-side">正交对角化</span>
        <span className={'viz-readout-cell ' + (qtqOk ? 'ok' : 'bad')}>
          ‖QᵀQ − I‖ = {eigen.qtqError === null ? '不可得' : <b>{fmt(eigen.qtqError, 12)}</b>}{' '}
          {qtqOk ? '✓' : '✗'}
        </span>
        <span className={'viz-readout-cell ' + (reconOk ? 'ok' : 'bad')}>
          ‖A − QΛQᵀ‖ = {eigen.reconError === null ? '不可得' : <b>{fmt(eigen.reconError, 12)}</b>}{' '}
          {reconOk ? '✓' : '✗'}
        </span>
        <span className={'viz-readout-cell ' + (eigen.orthogonallyDiagonalizable ? 'ok' : 'bad')}>
          {eigen.orthogonallyDiagonalizable
            ? '可正交对角化 A = QΛQᵀ ✓'
            : '不可正交对角化：' + eigen.reason + ' ✗'}
        </span>
      </div>
    )
  }

  /* ---------- 图例 ---------- */

  const renderLegend = () => (
    <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
      {tab === 'schmidt' ? (
        <p>
          <span style={{ color: CINNABAR }}>—</span> 当前处理的原向量 v
          <br />
          <span style={{ color: GAMBOGE }}>--</span> 投影分量 cⱼeⱼ = ⟨v, eⱼ⟩eⱼ
          <br />
          <span style={{ color: AZURITE }}>—</span> 余量 u = v − Σcⱼeⱼ（减去投影后的结果）
          <br />
          <span style={{ color: MALACHITE }}>◆</span> 归一化得到的标准正交向量 eⱼ
          <br />
          <span style={{ color: PURPLE }}>◯</span> 单位圆：所有 eⱼ 都落在圆上
          <br />
          <span style={{ color: INK_3 }}>···</span> 尚未轮到处理的原向量（淡化显示）
        </p>
      ) : (
        <p>
          <span style={{ color: PURPLE }}>◯</span> 单位圆：A 的定义域里的参考圆
          <br />
          <span style={{ color: INDIGO }}>—</span> 椭圆：单位圆在 A 下的像
          <br />
          <span style={{ color: MALACHITE }}>—</span> 第一个特征向量 q₁
          <br />
          <span style={{ color: AZURITE }}>—</span> 第二个特征向量 q₂
          <br />
          <span style={{ color: GAMBOGE }}>--</span> Aq = λq：沿特征方向被拉长（缩短）的那条线
          <br />
          <span style={{ color: INK_3 }}>···</span> 尚未演示到的特征向量（此时还没画出来）
        </p>
      )}
    </CollapsibleSection>
  )

  /* ---------- 图表 layout ---------- */

  const layout: PlotLayout =
    tab === 'schmidt'
      ? {
          uirevision: 'ortho-schmidt',
          xaxis: axisWithView(
            { title: 'x', zeroline: true, showspikes: false, scaleanchor: 'y', scaleratio: 1 },
            viewRange?.x ?? schDefaultView.x
          ),
          yaxis: axisWithView(
            { title: 'y', zeroline: true, showspikes: false },
            viewRange?.y ?? schDefaultView.y
          ),
          showlegend: false,
          hovermode: 'closest',
          dragmode: 'pan',
          autosize: true,
          annotations: schAnnotations,
          margin: { t: 24, r: 24, b: 48, l: 56 },
        }
      : {
          uirevision: 'ortho-spectral',
          xaxis: axisWithView(
            { title: 'x', zeroline: true, showspikes: false, scaleanchor: 'y', scaleratio: 1 },
            viewRange?.x ?? specDefaultView.x
          ),
          yaxis: axisWithView(
            { title: 'y', zeroline: true, showspikes: false },
            viewRange?.y ?? specDefaultView.y
          ),
          showlegend: false,
          hovermode: 'closest',
          dragmode: 'pan',
          autosize: true,
          annotations: specAnnotations,
          margin: { t: 24, r: 24, b: 48, l: 56 },
        }

  /* ---------- 卡片副标题 ---------- */

  const schSubtitle = useMemo(() => {
    const parts = activeVectors.map((vec, i) => 'v' + (i + 1) + ' = ' + vecText(vec))
    return (
      parts.join('，') +
      '。' +
      (schFacts.succeeded ? '逐个减去投影再归一化' : '存在退化的向量组，正交化会中断')
    )
  }, [activeVectors, schFacts.succeeded])

  const specSubtitle = useMemo(() => {
    if (eigen.lambda && eigen.q) {
      return (
        'A = [[' +
        fmt(matrix.a, 4) +
        ', ' +
        fmt(matrix.b, 4) +
        '], [' +
        fmt(matrix.c, 4) +
        ', ' +
        fmt(matrix.d, 4) +
        ']]' +
        '：λ₁ = ' +
        fmt(eigen.lambda[0], 4) +
        '，λ₂ = ' +
        fmt(eigen.lambda[1], 4) +
        '。单位圆在 A 下变成椭圆，半轴方向就是特征向量'
      )
    }
    if (eigen.complexPair) {
      return (
        'A 的特征值是复数：λ = ' +
        fmt(eigen.complexPair.re, 4) +
        ' ± ' +
        fmt(eigen.complexPair.im, 4) +
        'i，没有实特征向量'
      )
    }
    return 'A 的特征向量不可得'
  }, [matrix, eigen])

  /* ---------- 渲染 ---------- */

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/linear-algebra"
        backLabel="返回线性代数"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '线性代数', path: '/subject/linear-algebra' },
          { label: '正交化与谱定理可视化' },
        ]}
        title="施密特正交化与实对称矩阵的谱定理"
      />

      <VisualizationWorkspace
        visualizationTitle={tab === 'schmidt' ? '施密特正交化' : '实对称矩阵与谱定理'}
        controls={
          <ControlPanel
            title="参数设置"
            subtitle={tab === 'schmidt' ? '输入 2–3 个平面向量' : '输入 2×2 矩阵 [[a, b], [c, d]]'}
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
                  <label>{tab === 'schmidt' ? '正交化进度' : '谱分解进度'}</label>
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
            <TabBar tabs={TABS} active={tab} onChange={setTab} label="切换主题" />

            {tab === 'schmidt' ? (
              <>
                <div className="form-section">
                  <div className="form-group">
                    <label>向量个数</label>
                    <select
                      value={vecCount}
                      onChange={(e) =>
                        setVecCount(Math.min(3, Math.max(2, parseInt(e.target.value, 10))))
                      }
                    >
                      <option value={2}>2 个向量</option>
                      <option value={3}>3 个向量</option>
                    </select>
                  </div>
                </div>

                <div className="form-section">
                  <div className="form-section-title">向量坐标</div>
                  {vectors.map((vec, index) => (
                    <div
                      className="slider-container"
                      key={'vec-' + index}
                      style={{ marginBottom: 'var(--space-2)' }}
                    >
                      <span style={{ whiteSpace: 'nowrap' }}>v{index + 1}</span>
                      <input
                        type="number"
                        step="0.5"
                        value={vec.x}
                        onChange={(e) => handleVectorChange(index, 'x', parseFloat(e.target.value))}
                        style={{ flex: 1 }}
                      />
                      <input
                        type="number"
                        step="0.5"
                        value={vec.y}
                        onChange={(e) => handleVectorChange(index, 'y', parseFloat(e.target.value))}
                        style={{ flex: 1 }}
                      />
                    </div>
                  ))}
                  <p className="form-helper">
                    坐标范围 ±{INPUT_LIMIT}。超过向量个数的向量不参与计算。
                  </p>
                </div>

                <div className="form-section">
                  <div className="form-section-title">预设示例</div>
                  <div className="limit-example-chips">
                    {VEC_PRESETS.map((preset) => (
                      <button
                        key={preset.key}
                        className={
                          'limit-example-chip ' +
                          (vecCount === preset.count &&
                          preset.vectors.every(
                            (vec, i) => vectors[i].x === vec.x && vectors[i].y === vec.y
                          )
                            ? 'active'
                            : '')
                        }
                        onClick={() => applyVecPreset(preset)}
                        title={preset.description}
                      >
                        <span className="limit-example-name">{preset.label}</span>
                        <span className="limit-example-desc">{preset.description}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            ) : (
              <>
                <div className="form-section">
                  <div className="form-section-title">矩阵元素</div>
                  <div className="form-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
                    {(['a', 'b', 'c', 'd'] as const).map((key) => (
                      <div key={key}>
                        <label className="form-label">
                          {key}
                          {key === 'b' || key === 'c' ? '（对称时相等）' : ''}
                        </label>
                        <input
                          className="form-input"
                          type="number"
                          step="0.5"
                          value={matrix[key]}
                          onChange={(e) => handleMatrixChange(key, parseFloat(e.target.value))}
                        />
                      </div>
                    ))}
                  </div>
                  <button
                    className="btn btn-secondary btn-sm"
                    style={{ marginTop: 'var(--space-2)' }}
                    onClick={() => setMatrix((prev) => ({ ...prev, c: prev.b }))}
                  >
                    令 c = b（恢复对称）
                  </button>
                </div>

                <div className="form-section">
                  <div className="form-section-title">预设矩阵</div>
                  <div className="limit-example-chips">
                    {MAT_PRESETS.map((preset) => (
                      <button
                        key={preset.key}
                        className={
                          'limit-example-chip ' +
                          (matrix.a === preset.matrix.a &&
                          matrix.b === preset.matrix.b &&
                          matrix.c === preset.matrix.c &&
                          matrix.d === preset.matrix.d
                            ? 'active'
                            : '')
                        }
                        onClick={() => applyMatPreset(preset)}
                        title={preset.description}
                      >
                        <span className="limit-example-name">{preset.label}</span>
                        <span className="limit-example-desc">{preset.description}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
          </ControlPanel>
        }
        visualization={
          <VisualizationCard
            title={tab === 'schmidt' ? '施密特正交化过程' : '实对称矩阵的特征方向'}
            subtitle={tab === 'schmidt' ? schSubtitle : specSubtitle}
            rightAction={
              <div className="limit-status-badge-wrapper">
                <span
                  className={
                    'limit-status-badge ' +
                    (tab === 'schmidt' ? schFacts.statusKind : specFacts.statusKind)
                  }
                >
                  {tab === 'schmidt' ? schFacts.status : specFacts.status}
                </span>
              </div>
            }
          >
            <div className="viz-stage">
              {tab === 'schmidt' ? renderSchmidtReadout() : renderSpectralReadout()}
              <div className="visualization-plot-wrapper">
                <Plot
                  data={
                    (tab === 'schmidt'
                      ? schPlotData
                      : specPlotData) as unknown as PlotParams['data']
                  }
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
            {tab === 'schmidt' ? (
              <>
                <CollapsibleSection title="施密特正交化（Gram–Schmidt）" defaultExpanded={true}>
                  <div className="info-grid">
                    <div className="info-item">
                      <span>第一步</span>
                      <span>u₁ = v₁，e₁ = u₁/‖u₁‖</span>
                    </div>
                    <div className="info-item">
                      <span>第 k 步</span>
                      <span>u_k = v_k − Σ_(j&lt;k) ⟨v_k, e_j⟩e_j</span>
                    </div>
                    <div className="info-item">
                      <span>归一化</span>
                      <span>e_k = u_k/‖u_k‖，‖e_k‖ = 1</span>
                    </div>
                    <div className="info-item">
                      <span>结论</span>
                      <span>⟨e_i, e_j⟩ = 0（i ≠ j），即一组标准正交向量</span>
                    </div>
                    <div className="info-item">
                      <span>适用条件</span>
                      <span>向量组线性无关（每个 u_k ≠ 0）</span>
                    </div>
                    <div className="info-item">
                      <span>本例</span>
                      <span>
                        {schFacts.succeeded
                          ? activeVectors.length + ' 个向量全部成功'
                          : '第 ' + (schFacts.failedIndex + 1) + ' 步失败'}
                      </span>
                    </div>
                  </div>
                  <p className="viz-note">
                    施密特正交化把「一组线性无关的向量组」变成「一组标准正交向量」：
                    减去在已得向量上的投影，余下的部分就与已得向量全都垂直；再除以模长就得到单位向量。
                    一旦某个余量是零向量（说明这个向量与前面线性相关）或原向量本身是零向量，
                    这一步就<b>不可得</b>
                    ，正交化在此中断——不是「算出来是零」，而是「这一步没有意义」。
                  </p>
                </CollapsibleSection>

                <CollapsibleSection title="典型例子与反例" defaultExpanded={true}>
                  <div className="info-grid">
                    <div className="info-item">
                      <span>典型例子</span>
                      <span>
                        v₁=(1,1)、v₂=(1,0) ⇒ e₁=(√2/2,
                        √2/2)，⟨v₂,e₁⟩=1/√2，u₂=(−1,1)/2，e₂=(−1,1)/√2
                      </span>
                    </div>
                    <div className="info-item">
                      <span>三个向量</span>
                      <span>ℝ² 里最多只能有 2 个线性无关向量，三个向量必然在第三步退化</span>
                    </div>
                    <div className="info-item">
                      <span>反例一</span>
                      <span>v₁=(1,0)、v₂=(2,0)：u₂=(0,0)，第二步不可得</span>
                    </div>
                    <div className="info-item">
                      <span>反例二</span>
                      <span>v₁=(0,0)：零向量没有方向，第一步不可得</span>
                    </div>
                    <div className="info-item">
                      <span>退化情形</span>
                      <span>v₁=(2,0)、v₂=(0,3)：已正交，投影全为零，过程没有内容</span>
                    </div>
                    <div className="info-item">
                      <span>向量的符号</span>
                      <span>e 与 −e 等价，图上固定一个取向以便复现</span>
                    </div>
                    <div className="info-item">
                      <span>维数</span>
                      <span>本页在平面（ℝ²）上做，3 个向量最多只能正交 3 个</span>
                    </div>
                  </div>
                  <p className="viz-note">
                    线性相关是施密特正交化的「死穴」：向量组线性相关时，至少有一个余量必为零向量。
                    反过来，只要有一步的余量为零，就说明原向量组线性相关——这是判别线性相关的一个实用办法。
                    在平面上最多只能正交化出 2 个向量，所以本页选 3 个向量时第三步必定失败：
                    这不是算法的毛病，而是 ℝ² 的维数决定的。
                  </p>
                </CollapsibleSection>

                <CollapsibleSection title="当前正交化结果" defaultExpanded={true}>
                  <div className="info-grid">
                    {steps.map((step, index) => (
                      <div className="info-item" key={'step-' + index}>
                        <span>
                          第 {index + 1} 步 · v{index + 1}
                        </span>
                        <span>
                          {step.unit
                            ? 'e' +
                              (index + 1) +
                              ' = ' +
                              vecText(step.unit, 4) +
                              '，‖u‖ = ' +
                              fmt(step.normU, 4)
                            : '不可得：' + (step.failReason ?? '')}
                        </span>
                      </div>
                    ))}
                    {schFacts.pairs.map((pair) => (
                      <div className="info-item" key={'pairinfo-' + pair.i + '-' + pair.j}>
                        <span>
                          ⟨e{pair.i + 1}, e{pair.j + 1}⟩
                        </span>
                        <span>
                          {pair.value === null ? '不可得' : fmt(pair.value, 8) + '（应为 0）'}
                        </span>
                      </div>
                    ))}
                  </div>
                  {schFacts.failedIndex !== -1 && (
                    <p className="viz-note">
                      第 {schFacts.failedIndex + 1} 步不可得：
                      {steps[schFacts.failedIndex]?.failReason}。
                      在线性无关的向量组上施密特正交化才成立；这组向量不满足条件，
                      所以后面得到的也不是「标准正交组」。
                    </p>
                  )}
                </CollapsibleSection>

                {renderLegend()}
              </>
            ) : (
              <>
                <CollapsibleSection title="实对称矩阵与谱定理" defaultExpanded={true}>
                  <div className="info-grid">
                    <div className="info-item">
                      <span>定理</span>
                      <span>实对称矩阵 A 存在正交矩阵 Q 与实对角矩阵 Λ，使 A = QΛQᵀ</span>
                    </div>
                    <div className="info-item">
                      <span>推论</span>
                      <span>不同特征值的特征向量互相正交</span>
                    </div>
                    <div className="info-item">
                      <span>Q 的列</span>
                      <span>是单位特征向量，QᵀQ = I</span>
                    </div>
                    <div className="info-item">
                      <span>Λ</span>
                      <span>diag(λ₁, λ₂)，λ 为实特征值</span>
                    </div>
                    <div className="info-item">
                      <span>几何意义</span>
                      <span>单位圆经 A 变成椭圆，半轴方向就是特征向量，半轴长是 |λ|</span>
                    </div>
                    <div className="info-item">
                      <span>本例</span>
                      <span>
                        {eigen.lambda
                          ? 'λ₁ = ' + fmt(eigen.lambda[0], 4) + '，λ₂ = ' + fmt(eigen.lambda[1], 4)
                          : '特征值不可得'}
                      </span>
                    </div>
                  </div>
                  <p className="viz-note">
                    谱定理是「实对称」这一条件下才有的结论：它保证特征值是实数、特征向量存在且互不正交。
                    去掉对称性，谱定理立刻失效——特征值可能是复数（没有实特征向量），
                    即使特征值都是实数，特征向量也不互相垂直，此时 Q 不再是正交矩阵，A = QΛQᵀ
                    也不成立。
                  </p>
                </CollapsibleSection>

                <CollapsibleSection title="典型例子与反例" defaultExpanded={true}>
                  <div className="info-grid">
                    <div className="info-item">
                      <span>典型例子</span>
                      <span>
                        A = [[2,1],[1,3]]：λ₁ = 4、λ₂ = 1，q₁ = (1,1)/√2、q₂ = (1,−1)/√2，⟨q₁,q₂⟩ =
                        0
                      </span>
                    </div>
                    <div className="info-item">
                      <span>重特征值</span>
                      <span>
                        A = λI：特征空间是整个平面（维数 2），任意正交基都可以当 Q，分解不唯一
                      </span>
                    </div>
                    <div className="info-item">
                      <span>单位矩阵</span>
                      <span>A = I：λ₁ = λ₂ = 1，单位圆原封不动</span>
                    </div>
                    <div className="info-item">
                      <span>反例一</span>
                      <span>A = [[1,2],[3,4]]：特征值是实的，但特征向量不垂直，Q 不是正交矩阵</span>
                    </div>
                    <div className="info-item">
                      <span>反例二</span>
                      <span>A = [[0,−1],[1,0]]：特征值 ±i，没有实特征向量</span>
                    </div>
                    <div className="info-item">
                      <span>特征向量的符号</span>
                      <span>v 与 −v 等价，本页固定一个取向以便复现</span>
                    </div>
                  </div>
                  <p className="viz-note">
                    注意「重特征值」在 2×2 的情形下格外特殊：实对称矩阵有重特征值就必然是 λI，
                    于是特征空间维数是 2，Q 可以是任意正交阵——谱定理仍然成立，但分解不唯一。 换成
                    3×3 就会出现「一块二维特征空间 + 一个一维特征空间」的真正重特征值情形。
                  </p>
                </CollapsibleSection>

                <CollapsibleSection title="当前矩阵的分解结果" defaultExpanded={true}>
                  <div className="info-grid">
                    <div className="info-item">
                      <span>矩阵 A</span>
                      <span>
                        [[{fmt(matrix.a, 4)}, {fmt(matrix.b, 4)}], [{fmt(matrix.c, 4)},{' '}
                        {fmt(matrix.d, 4)}]]
                      </span>
                    </div>
                    <div className="info-item">
                      <span>对称性</span>
                      <span>
                        {eigen.symmetric
                          ? '对称（b = c），谱定理适用'
                          : '非对称（b ≠ c），谱定理不适用'}
                      </span>
                    </div>
                    <div className="info-item">
                      <span>特征值</span>
                      <span>
                        {eigen.lambda
                          ? fmt(eigen.lambda[0], 4) + '，' + fmt(eigen.lambda[1], 4)
                          : eigen.complexPair
                            ? '不可得（复数）'
                            : '不可得'}
                      </span>
                    </div>
                    <div className="info-item">
                      <span>特征向量 q₁</span>
                      <span>{eigen.q ? vecText(eigen.q[0], 4) : '不可得'}</span>
                    </div>
                    <div className="info-item">
                      <span>特征向量 q₂</span>
                      <span>{eigen.q ? vecText(eigen.q[1], 4) : '不可得'}</span>
                    </div>
                    <div className="info-item">
                      <span>⟨q₁, q₂⟩</span>
                      <span>
                        {eigen.ortho === null ? '不可得' : fmt(eigen.ortho, 8) + '（应为 0）'}
                      </span>
                    </div>
                    <div className="info-item">
                      <span>‖QᵀQ − I‖</span>
                      <span>{eigen.qtqError === null ? '不可得' : fmt(eigen.qtqError, 12)}</span>
                    </div>
                    <div className="info-item">
                      <span>‖A − QΛQᵀ‖</span>
                      <span>
                        {eigen.reconError === null ? '不可得' : fmt(eigen.reconError, 12)}
                      </span>
                    </div>
                    <div className="info-item">
                      <span>特征空间维数</span>
                      <span>
                        {eigen.eigSpaceDim === null ? '不可得' : String(eigen.eigSpaceDim)}
                      </span>
                    </div>
                    <div className="info-item">
                      <span>可否正交对角化</span>
                      <span>{eigen.orthogonallyDiagonalizable ? '可以 ✓' : '不可以 ✗'}</span>
                    </div>
                  </div>
                  {!eigen.symmetric && (
                    <p className="viz-note">
                      当前矩阵不是对称矩阵：{eigen.reason}。
                      图上仍然画出单位圆与它的像（任何线性变换都把单位圆变成椭圆），
                      但椭圆的半轴方向与特征向量不再一致——这正是谱定理失效时的样子。
                    </p>
                  )}
                  {eigen.symmetric && eigen.eigSpaceDim === 2 && (
                    <p className="viz-note">
                      重特征值：特征空间维数是 2，任意正交基都可以作为 Q，所以 A = QΛQᵀ 不唯一。
                      本页取标准正交基作 Q，验证依然成立。
                    </p>
                  )}
                </CollapsibleSection>

                {renderLegend()}
              </>
            )}
          </>
        }
      />
    </div>
  )
}
