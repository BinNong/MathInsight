/**
 * 线性方程组与高斯消元可视化
 *
 * 后端没有线性方程组接口，本页的消元、秩判定与解的结构全部在浏览器里算出来：
 * 双精度浮点的高斯-约旦消元，带主元选取与数值容差，同一组数据永远得到
 * 同一组消元步骤（没有随机成分）。
 *
 * 页面分成两栏：左边是增广矩阵的表格视图（可编辑，随消元步骤高亮主元与
 * 被消去的行），右边是几何视图——二元时画直线族与交点，三元时画平面族与
 * 交线。
 */

import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties } from 'react'
import type { PlotParams } from 'react-plotly.js'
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
  PAPER_CARD,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { parseJsonParam, useShareState } from '../lib/shareState'

/** 增广矩阵：m 行 × (n+1) 列，最后一列是常数项 b */
type AugmentedMatrix = number[][]

/** 方程组规模的可选值：2~4 个方程、2~4 个未知数 */
const SIZE_OPTIONS = [2, 3, 4]

/** 判定为零的绝对容差：小于它就当作 0 */
const ZERO_TOL = 1e-10

/** 消元动画里每一步的时长（毫秒），实际时长再除以速度 */
const STEP_DURATION_MS = 1100

/** 方程直线 / 平面的配色循环：m ≤ 4，颜色互不相同；解集固定用朱砂色 */
const EQUATION_COLORS = [INDIGO, MALACHITE, AZURITE, PURPLE]

/** 几何视图里解集连线的半长 */
const SOLUTION_SPAN = 6

/** 不可得的量统一显示这个字样 */
const UNAVAILABLE = '不可得'

type StepKind = 'swap' | 'scale' | 'add'

interface EliminationStep {
  kind: StepKind
  /** 步骤说明，例如「R₂ ← R₂ − 2R₁」 */
  text: string
  /** 一句话解释这一步在做什么 */
  detail: string
  /** 该步完成之后的增广矩阵 */
  matrix: AugmentedMatrix
  /** 主元所在行 / 列（0 起） */
  pivotRow: number | null
  pivotCol: number | null
  /** 正在被消去的行 */
  targetRow: number | null
  /** 提供主元的行 */
  sourceRow: number | null
}

type SolutionKind = 'unique' | 'infinite' | 'none'

interface SystemAnalysis {
  steps: EliminationStep[]
  /** 行最简形 */
  final: AugmentedMatrix
  /** 主元所在的列（0 起，升序） */
  pivotCols: number[]
  /** r(A)：系数矩阵的秩 */
  rankA: number
  /** r(A|b)：增广矩阵的秩 */
  rankAug: number
  kind: SolutionKind
  /** 是否出现矛盾方程 */
  inconsistent: boolean
  /** 矛盾行所在的行号（0 起） */
  contradictionRow: number | null
  /** 唯一解（kind === 'unique' 时有值） */
  solution: number[] | null
  /** 特解（kind === 'infinite' 时有值） */
  particular: number[] | null
  /** 基础解系（kind === 'infinite' 时有值） */
  basis: number[][]
  /** 自由未知量个数 */
  freeCount: number
}

interface Equation {
  coeffs: number[]
  b: number
}

interface SystemPreset {
  key: string
  label: string
  description: string
  coeffs: number[][]
  rhs: number[]
}

interface SceneView {
  x: [number, number]
  y: [number, number]
  z: [number, number]
}

/**
 * 预设方程组：除了常规情形，还必须包含反例与退化情形——
 * 矛盾方程（无解）、成比例的方程（无穷多解）、全零行、系数矩阵全为零、
 * 秩亏、需要交换行、需要缩放主元。
 */
const PRESETS: SystemPreset[] = [
  {
    key: 'unique-2',
    label: '唯一解（二元）',
    description: '两个方程两个未知数：两条直线交于一点，解唯一',
    coeffs: [
      [1, 1],
      [1, -1],
    ],
    rhs: [3, 1],
  },
  {
    key: 'unique-3',
    label: '唯一解（三元）',
    description: '三个平面交于一点，系数矩阵满秩',
    coeffs: [
      [1, 1, 1],
      [0, 1, -1],
      [1, 0, 1],
    ],
    rhs: [6, -1, 4],
  },
  {
    key: 'homogeneous',
    label: '齐次方程组',
    description: '右端全为 0：系数矩阵可逆时只有零解',
    coeffs: [
      [1, 1, 1],
      [1, -1, 0],
      [0, 1, -1],
    ],
    rhs: [0, 0, 0],
  },
  {
    key: 'inconsistent',
    label: '无解（矛盾）',
    description: 'x+y=1 与 x+y=2 互相矛盾：r(A) < r(A|b)',
    coeffs: [
      [1, 1],
      [1, 1],
    ],
    rhs: [1, 2],
  },
  {
    key: 'infinite-2',
    label: '无穷多解（二元）',
    description: '两方程成比例：解是一条直线 x+y=2',
    coeffs: [
      [1, 1],
      [2, 2],
    ],
    rhs: [2, 4],
  },
  {
    key: 'infinite-3',
    label: '无穷多解（三元）',
    description: '三个未知数只被两个独立方程约束：解是一条空间直线',
    coeffs: [
      [1, 1, 1],
      [0, 1, -1],
    ],
    rhs: [3, 1],
  },
  {
    key: 'parallel-planes',
    label: '无解（平行平面）',
    description: '两个平面平行且不重合：三维里的矛盾方程',
    coeffs: [
      [1, 1, 1],
      [2, 2, 2],
    ],
    rhs: [3, 7],
  },
  {
    key: 'zero-row',
    label: '退化（全零行）',
    description: '第二个方程整行是 0：冗余方程 0=0，解集仍是一条直线',
    coeffs: [
      [1, 2],
      [0, 0],
    ],
    rhs: [5, 0],
  },
  {
    key: 'all-zero',
    label: '系数全为零',
    description: '整组方程都是 0=0：任意未知数都是解',
    coeffs: [
      [0, 0],
      [0, 0],
    ],
    rhs: [0, 0],
  },
  {
    key: 'rank-deficient',
    label: '秩亏（行重复）',
    description: '三行两个未知数，其中一行是另一行的倍数：仍然唯一解',
    coeffs: [
      [1, 1],
      [2, 2],
      [1, 2],
    ],
    rhs: [3, 6, 5],
  },
  {
    key: 'need-swap',
    label: '需要交换行',
    description: '首行主元为 0：先交换两行才能继续消元',
    coeffs: [
      [0, 1],
      [1, 1],
    ],
    rhs: [1, 3],
  },
  {
    key: 'need-scale',
    label: '需要缩放主元',
    description: '主元不是 1：行最简形要靠 R₁ ← R₁ ÷ 2 归一',
    coeffs: [
      [2, 0],
      [0, 1],
    ],
    rhs: [2, 1],
  },
]

/** 十六进制色值转成带透明度的 rgba，表格高亮用得上 */
function withAlpha(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function cloneMatrix(matrix: AugmentedMatrix): AugmentedMatrix {
  return matrix.map((row) => row.slice())
}

/** 描述一次「某行加上另一行的若干倍」 */
function describeAdd(target: number, source: number, factor: number): string {
  const coefficient = fmt(Math.abs(factor), 4)
  if (factor < 0) {
    return `R${target} ← R${target} + ${coefficient}R${source}`
  }
  return `R${target} ← R${target} − ${coefficient}R${source}`
}

/** 系数部分是否整行都是 0 */
function isZeroCoefficientRow(row: number[], n: number): boolean {
  for (let j = 0; j < n; j++) {
    if (Math.abs(row[j] ?? 0) > ZERO_TOL) return false
  }
  return true
}

/**
 * 高斯-约旦消元。
 *
 * 分两段：先把系数矩阵消成阶梯形（只消主元下方），再回代消去主元上方并把
 * 主元归一，得到行最简形。每一次初等行变换都记一步，页面据此做动画。
 * 主元选取：当前列在当前行是 0 时，从下面找绝对值最大的非零元素换上来；
 * 找不到就说明这一列是自由未知量列。
 */
function analyzeSystem(input: AugmentedMatrix): SystemAnalysis {
  const m = input.length
  const n = (input[0]?.length ?? 1) - 1
  const matrix = cloneMatrix(input)
  const steps: EliminationStep[] = []
  const pivotCols: number[] = []
  const pivotRows: number[] = []
  let row = 0

  const snapshot = () => cloneMatrix(matrix)

  // 第一段：向前消元，得到阶梯形
  for (let col = 0; col < n && row < m; col++) {
    const currentAbs = Math.abs(matrix[row][col])
    if (currentAbs <= ZERO_TOL) {
      // 当前行在这一列不能作主元：找下面绝对值最大的那一行换上来
      let candidate = -1
      let bestAbs = ZERO_TOL
      for (let r = row + 1; r < m; r++) {
        const value = Math.abs(matrix[r][col])
        if (value > bestAbs) {
          bestAbs = value
          candidate = r
        }
      }
      if (candidate === -1) {
        // 整列都是 0：这一列对应自由未知量
        continue
      }
      const temp = matrix[candidate]
      matrix[candidate] = matrix[row]
      matrix[row] = temp
      steps.push({
        kind: 'swap',
        text: `R${row + 1} ↔ R${candidate + 1}`,
        detail: `第 ${row + 1} 行第 ${col + 1} 列的主元为 0，交换两行使其非零`,
        matrix: snapshot(),
        pivotRow: row,
        pivotCol: col,
        targetRow: candidate,
        sourceRow: row,
      })
    }

    const pivot = matrix[row][col]
    for (let r = row + 1; r < m; r++) {
      const factor = matrix[r][col] / pivot
      if (Math.abs(factor) <= ZERO_TOL) continue
      for (let j = 0; j <= n; j++) {
        matrix[r][j] -= factor * matrix[row][j]
      }
      matrix[r][col] = 0
      steps.push({
        kind: 'add',
        text: describeAdd(r + 1, row + 1, factor),
        detail: `用第 ${row + 1} 行消去第 ${r + 1} 行第 ${col + 1} 列`,
        matrix: snapshot(),
        pivotRow: row,
        pivotCol: col,
        targetRow: r,
        sourceRow: row,
      })
    }
    pivotCols.push(col)
    pivotRows.push(row)
    row += 1
  }

  // 第二段：回代，消去主元上方的元素
  for (let k = pivotRows.length - 1; k >= 0; k--) {
    const pivotRow = pivotRows[k]
    const pivotCol = pivotCols[k]
    const pivot = matrix[pivotRow][pivotCol]
    if (Math.abs(pivot) <= ZERO_TOL) continue
    for (let r = pivotRow - 1; r >= 0; r--) {
      const factor = matrix[r][pivotCol] / pivot
      if (Math.abs(factor) <= ZERO_TOL) continue
      for (let j = 0; j <= n; j++) {
        matrix[r][j] -= factor * matrix[pivotRow][j]
      }
      matrix[r][pivotCol] = 0
      steps.push({
        kind: 'add',
        text: describeAdd(r + 1, pivotRow + 1, factor),
        detail: `回代：消去第 ${r + 1} 行第 ${pivotCol + 1} 列`,
        matrix: snapshot(),
        pivotRow,
        pivotCol,
        targetRow: r,
        sourceRow: pivotRow,
      })
    }
  }

  // 第三段：主元归一，得到行最简形
  for (let k = 0; k < pivotRows.length; k++) {
    const pivotRow = pivotRows[k]
    const pivotCol = pivotCols[k]
    const pivot = matrix[pivotRow][pivotCol]
    if (Math.abs(pivot - 1) <= ZERO_TOL) continue
    for (let j = 0; j <= n; j++) {
      matrix[pivotRow][j] /= pivot
    }
    matrix[pivotRow][pivotCol] = 1
    steps.push({
      kind: 'scale',
      text: `R${pivotRow + 1} ← R${pivotRow + 1} ÷ ${fmt(pivot, 4)}`,
      detail: `第 ${pivotCol + 1} 列的主元归一，行最简形要求主元为 1`,
      matrix: snapshot(),
      pivotRow,
      pivotCol,
      targetRow: pivotRow,
      sourceRow: pivotRow,
    })
  }

  // 秩与解的结构：全部由上面的消元结果判定，不写死
  const rankA = pivotCols.length
  let contradictionRow: number | null = null
  for (let r = 0; r < m; r++) {
    if (isZeroCoefficientRow(matrix[r], n) && Math.abs(matrix[r][n]) > ZERO_TOL) {
      contradictionRow = r
      break
    }
  }
  const inconsistent = contradictionRow !== null
  const rankAug = rankA + (inconsistent ? 1 : 0)

  const freeCols: number[] = []
  for (let j = 0; j < n; j++) {
    if (!pivotCols.includes(j)) freeCols.push(j)
  }

  let kind: SolutionKind
  if (rankA < rankAug) {
    kind = 'none'
  } else if (rankA === n) {
    kind = 'unique'
  } else {
    kind = 'infinite'
  }

  let solution: number[] | null = null
  let particular: number[] | null = null
  let basis: number[][] = []

  if (kind === 'unique') {
    solution = new Array(n).fill(0)
    for (let k = 0; k < pivotRows.length; k++) {
      solution[pivotCols[k]] = matrix[pivotRows[k]][n]
    }
  } else if (kind === 'infinite') {
    particular = new Array(n).fill(0)
    for (let k = 0; k < pivotRows.length; k++) {
      particular[pivotCols[k]] = matrix[pivotRows[k]][n]
    }
    basis = freeCols.map((freeCol) => {
      const vector = new Array(n).fill(0)
      vector[freeCol] = 1
      for (let k = 0; k < pivotRows.length; k++) {
        vector[pivotCols[k]] = -matrix[pivotRows[k]][freeCol]
      }
      return vector
    })
  }

  return {
    steps,
    final: matrix,
    pivotCols,
    rankA,
    rankAug,
    kind,
    inconsistent,
    contradictionRow,
    solution,
    particular,
    basis,
    freeCount: n - rankA,
  }
}

/** 解的类型对应的中文说法 */
function solutionKindText(kind: SolutionKind): string {
  if (kind === 'unique') return '唯一解'
  if (kind === 'infinite') return '无穷多解'
  return '无解'
}

/** 解的类型判定依据：r(A) 与 r(A|b) 的比较 */
function solutionReason(analysis: SystemAnalysis, n: number): string {
  if (analysis.rankA < analysis.rankAug) {
    return `r(A) = ${analysis.rankA} < r(A|b) = ${analysis.rankAug}：系数矩阵与增广矩阵不同秩，方程组矛盾，无解`
  }
  if (analysis.rankA === n) {
    return `r(A) = r(A|b) = ${analysis.rankA} = n = ${n}：每个未知数都有主元，解唯一`
  }
  return `r(A) = r(A|b) = ${analysis.rankA} < n = ${n}：有 ${n - analysis.rankA} 个自由未知量，解有无穷多个`
}

/** 把向量写成 (a, b) 的形式 */
function formatVector(vector: number[] | null): string {
  if (!vector) return UNAVAILABLE
  return `(${vector.map((value) => fmt(value, 4)).join(', ')})`
}

/** 把增广矩阵写成一行文字，贴在图上：R₁ = [1 0 | 2]；R₂ = [0 1 | 1] */
function formatMatrixText(matrix: AugmentedMatrix, n: number): string {
  return matrix
    .map((row, index) => {
      const coefficients = row
        .slice(0, n)
        .map((value) => fmt(value, 3))
        .join(' ')
      const constant = fmt(row[n] ?? 0, 3)
      return 'R' + (index + 1) + ' = [' + coefficients + ' | ' + constant + ']'
    })
    .join(' ； ')
}

/** 二维直线：过最近点、方向为法向量的垂线 */
function buildLine2D(
  a1: number,
  a2: number,
  b: number,
  halfLength: number
): { x: number[]; y: number[]; labelX: number; labelY: number } | null {
  const norm2 = a1 * a1 + a2 * a2
  if (norm2 <= ZERO_TOL) return null
  const norm = Math.sqrt(norm2)
  const px = (b * a1) / norm2
  const py = (b * a2) / norm2
  const dx = (-a2 / norm) * halfLength
  const dy = (a1 / norm) * halfLength
  return {
    x: [px - dx, px + dx],
    y: [py - dy, py + dy],
    labelX: px + dx * 0.72,
    labelY: py + dy * 0.72,
  }
}

function normalize3(v: { x: number; y: number; z: number }) {
  const length = Math.hypot(v.x, v.y, v.z)
  if (length <= ZERO_TOL) return { x: 1, y: 0, z: 0 }
  return { x: v.x / length, y: v.y / length, z: v.z / length }
}

function cross3(a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  }
}

/** 三维平面：用法向量张成一张网格线框 */
function buildPlane3D(
  a1: number,
  a2: number,
  a3: number,
  b: number,
  halfSize: number,
  divisions: number
): { x: (number | null)[]; y: (number | null)[]; z: (number | null)[] } | null {
  const norm = Math.hypot(a1, a2, a3)
  if (norm <= ZERO_TOL) return null
  const n = { x: a1 / norm, y: a2 / norm, z: a3 / norm }
  const p0 = {
    x: (b * a1) / (norm * norm),
    y: (b * a2) / (norm * norm),
    z: (b * a3) / (norm * norm),
  }
  const seed = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 }
  const u = normalize3(cross3(seed, n))
  const v = cross3(n, u)

  const xs: (number | null)[] = []
  const ys: (number | null)[] = []
  const zs: (number | null)[] = []
  const push = (s: number, t: number) => {
    xs.push(p0.x + s * u.x * halfSize + t * v.x * halfSize)
    ys.push(p0.y + s * u.y * halfSize + t * v.y * halfSize)
    zs.push(p0.z + s * u.z * halfSize + t * v.z * halfSize)
  }
  for (let i = 0; i <= divisions; i++) {
    const s = -1 + (2 * i) / divisions
    for (let j = 0; j <= divisions; j++) {
      push(s, -1 + (2 * j) / divisions)
    }
    xs.push(null)
    ys.push(null)
    zs.push(null)
  }
  for (let j = 0; j <= divisions; j++) {
    const t = -1 + (2 * j) / divisions
    for (let i = 0; i <= divisions; i++) {
      push(-1 + (2 * i) / divisions, t)
    }
    xs.push(null)
    ys.push(null)
    zs.push(null)
  }
  return { x: xs, y: ys, z: zs }
}

/** 二元情形的默认视野：只框住所有直线与解点 */
function computeView2D(
  equations: Equation[],
  extraPoints: number[][]
): { view: { x: [number, number]; y: [number, number] }; half: number } {
  const centers: number[][] = []
  for (const eq of equations) {
    const a1 = eq.coeffs[0] ?? 0
    const a2 = eq.coeffs[1] ?? 0
    const norm2 = a1 * a1 + a2 * a2
    if (norm2 <= ZERO_TOL) continue
    centers.push([(eq.b * a1) / norm2, (eq.b * a2) / norm2])
  }
  let extent = 1
  for (const center of centers) {
    extent = Math.max(extent, Math.abs(center[0]), Math.abs(center[1]))
  }
  const half = Math.max(3, extent * 1.5)
  const xs: number[] = []
  const ys: number[] = []
  for (const eq of equations) {
    const a1 = eq.coeffs[0] ?? 0
    const a2 = eq.coeffs[1] ?? 0
    const norm2 = a1 * a1 + a2 * a2
    if (norm2 <= ZERO_TOL) continue
    const norm = Math.sqrt(norm2)
    const px = (eq.b * a1) / norm2
    const py = (eq.b * a2) / norm2
    const dx = (-a2 / norm) * half
    const dy = (a1 / norm) * half
    xs.push(px - dx, px + dx)
    ys.push(py - dy, py + dy)
  }
  for (const point of extraPoints) {
    xs.push(point[0])
    ys.push(point[1])
  }
  if (xs.length === 0) {
    return { view: { x: [-5, 5], y: [-5, 5] }, half }
  }
  let minX = Math.min(...xs)
  let maxX = Math.max(...xs)
  let minY = Math.min(...ys)
  let maxY = Math.max(...ys)
  const padX = Math.max(0.5, (maxX - minX) * 0.08)
  const padY = Math.max(0.5, (maxY - minY) * 0.08)
  minX -= padX
  maxX += padX
  minY -= padY
  maxY += padY
  if (maxX - minX < 4) {
    const center = (minX + maxX) / 2
    minX = center - 2
    maxX = center + 2
  }
  if (maxY - minY < 4) {
    const center = (minY + maxY) / 2
    minY = center - 2
    maxY = center + 2
  }
  return { view: { x: [minX, maxX], y: [minY, maxY] }, half }
}

/** 三元情形的默认视野：只框住所有平面与解点 */
function computeView3D(
  equations: Equation[],
  extraPoints: number[][]
): { view: SceneView; half: number } {
  const centers: number[][] = []
  for (const eq of equations) {
    const a1 = eq.coeffs[0] ?? 0
    const a2 = eq.coeffs[1] ?? 0
    const a3 = eq.coeffs[2] ?? 0
    const norm2 = a1 * a1 + a2 * a2 + a3 * a3
    if (norm2 <= ZERO_TOL) continue
    centers.push([(eq.b * a1) / norm2, (eq.b * a2) / norm2, (eq.b * a3) / norm2])
  }
  let extent = 1
  for (const center of centers) {
    extent = Math.max(extent, Math.abs(center[0]), Math.abs(center[1]), Math.abs(center[2]))
  }
  const half = Math.max(2.5, extent * 1.4)
  const xs: number[] = []
  const ys: number[] = []
  const zs: number[] = []
  for (const eq of equations) {
    const a1 = eq.coeffs[0] ?? 0
    const a2 = eq.coeffs[1] ?? 0
    const a3 = eq.coeffs[2] ?? 0
    const norm = Math.hypot(a1, a2, a3)
    if (norm <= ZERO_TOL) continue
    const n = { x: a1 / norm, y: a2 / norm, z: a3 / norm }
    const p0 = {
      x: (eq.b * a1) / (norm * norm),
      y: (eq.b * a2) / (norm * norm),
      z: (eq.b * a3) / (norm * norm),
    }
    const seed = Math.abs(n.x) < 0.9 ? { x: 1, y: 0, z: 0 } : { x: 0, y: 1, z: 0 }
    const u = normalize3(cross3(seed, n))
    const v = cross3(n, u)
    for (const s of [-1, 1]) {
      for (const t of [-1, 1]) {
        xs.push(p0.x + s * u.x * half + t * v.x * half)
        ys.push(p0.y + s * u.y * half + t * v.y * half)
        zs.push(p0.z + s * u.z * half + t * v.z * half)
      }
    }
  }
  for (const point of extraPoints) {
    xs.push(point[0])
    ys.push(point[1])
    zs.push(point[2])
  }
  if (xs.length === 0) {
    return { view: { x: [-4, 4], y: [-4, 4], z: [-4, 4] }, half }
  }
  let minX = Math.min(...xs)
  let maxX = Math.max(...xs)
  let minY = Math.min(...ys)
  let maxY = Math.max(...ys)
  let minZ = Math.min(...zs)
  let maxZ = Math.max(...zs)
  const pad = 0.6
  minX -= pad
  maxX += pad
  minY -= pad
  maxY += pad
  minZ -= pad
  maxZ += pad
  if (maxX - minX < 4) {
    const center = (minX + maxX) / 2
    minX = center - 2
    maxX = center + 2
  }
  if (maxY - minY < 4) {
    const center = (minY + maxY) / 2
    minY = center - 2
    maxY = center + 2
  }
  if (maxZ - minZ < 4) {
    const center = (minZ + maxZ) / 2
    minZ = center - 2
    maxZ = center + 2
  }
  return { view: { x: [minX, maxX], y: [minY, maxY], z: [minZ, maxZ] }, half }
}

/** 三维场景里读用户当前的坐标轴范围（plotly_relayout 的事件名与二维不同） */
function readSceneRange(
  event: Record<string, unknown> | null | undefined,
  previous: SceneView | null
): SceneView | 'reset' | null {
  if (!event) return null
  if (event['scene.xaxis.autorange'] === true) return 'reset'
  const x0 = event['scene.xaxis.range[0]']
  const x1 = event['scene.xaxis.range[1]']
  const y0 = event['scene.yaxis.range[0]']
  const y1 = event['scene.yaxis.range[1]']
  const z0 = event['scene.zaxis.range[0]']
  const z1 = event['scene.zaxis.range[1]']
  if (typeof x0 !== 'number' || typeof x1 !== 'number') return null
  if (typeof y0 !== 'number' || typeof y1 !== 'number') return null
  if (typeof z0 !== 'number' || typeof z1 !== 'number') {
    return previous ? { x: [x0, x1], y: [y0, y1], z: previous.z } : null
  }
  return { x: [x0, x1], y: [y0, y1], z: [z0, z1] }
}

/** 窄屏时把两栏改成上下排列 */
function useIsNarrow(): boolean {
  const [isNarrow, setIsNarrow] = useState(false)
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return undefined
    const query = window.matchMedia('(max-width: 900px)')
    const update = () => setIsNarrow(query.matches)
    update()
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return isNarrow
}

const MATRIX_TABLE_STYLE: CSSProperties = {
  borderCollapse: 'collapse',
  width: '100%',
  fontSize: '0.78rem',
  fontVariantNumeric: 'tabular-nums',
  fontFamily: "'SFMono-Regular', Consolas, monospace",
}

const MATRIX_HEADER_STYLE: CSSProperties = {
  border: '1px solid var(--rule-light)',
  background: 'var(--bg-secondary)',
  padding: '3px 5px',
  textAlign: 'center',
  fontFamily: 'var(--font-serif)',
  fontWeight: 600,
  color: 'var(--ink-2)',
  whiteSpace: 'nowrap',
}

const MATRIX_CELL_STYLE: CSSProperties = {
  border: '1px solid var(--rule-light)',
  padding: '3px 6px',
  textAlign: 'right',
  color: 'var(--ink)',
  whiteSpace: 'nowrap',
}

const MATRIX_INPUT_STYLE: CSSProperties = {
  width: '100%',
  minWidth: 0,
  border: 'none',
  background: 'transparent',
  textAlign: 'right',
  fontFamily: "'SFMono-Regular', Consolas, monospace",
  fontSize: '0.78rem',
  color: 'var(--ink)',
  padding: '2px 1px',
}

/** 分享链接里的默认方程组：与页面初始状态一致（第一个预设） */
const DEFAULT_COEFFS: number[][] = PRESETS[0].coeffs
const DEFAULT_RHS: number[] = PRESETS[0].rhs
const DEFAULT_COEFFS_JSON = JSON.stringify(DEFAULT_COEFFS)
const DEFAULT_RHS_JSON = JSON.stringify(DEFAULT_RHS)

/** 系数矩阵形状守卫：m × n，m 与 n 都取页面允许的规模，每个元素是有限数 */
function isCoefficientMatrix(value: unknown): value is number[][] {
  if (!Array.isArray(value) || !SIZE_OPTIONS.includes(value.length)) return false
  const first = value[0]
  if (!Array.isArray(first) || !SIZE_OPTIONS.includes(first.length)) return false
  return value.every(
    (row) =>
      Array.isArray(row) &&
      row.length === first.length &&
      row.every((cell) => typeof cell === 'number' && Number.isFinite(cell))
  )
}

/** 右端项形状守卫：长度与系数矩阵的行数一致，每个元素是有限数 */
function isRhsVector(value: unknown, rows: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === rows &&
    value.every((cell) => typeof cell === 'number' && Number.isFinite(cell))
  )
}

/** 从分享参数还原方程组：矩阵与右端必须成对合法（行数一致），否则整套回退默认 */
function parseSharedSystem(
  rawMatrix: string,
  rawRhs: string
): { coeffs: number[][]; rhs: number[] } {
  const matrix = parseJsonParam(rawMatrix, DEFAULT_COEFFS, isCoefficientMatrix)
  const vector = parseJsonParam(rawRhs, DEFAULT_RHS, (value: unknown): value is number[] =>
    isRhsVector(value, matrix.length)
  )
  if (vector.length !== matrix.length) {
    return { coeffs: DEFAULT_COEFFS.map((row) => row.slice()), rhs: DEFAULT_RHS.slice() }
  }
  return { coeffs: matrix, rhs: vector }
}

export default function LinearSystems() {
  // 分享状态：系数矩阵、右端项与「对照原始方程」开关编码进 URL，
  // 复制链接即可复现这张图。矩阵与右端用 JSON 传并做形状守卫，形状不符整套回退默认。
  const { initial: shared, publish: publishShare } = useShareState({
    A: DEFAULT_COEFFS_JSON,
    b: DEFAULT_RHS_JSON,
    orig: true,
  })
  const sharedSystem = parseSharedSystem(shared.A, shared.b)
  const sharedChanged =
    JSON.stringify(sharedSystem.coeffs) !== DEFAULT_COEFFS_JSON ||
    JSON.stringify(sharedSystem.rhs) !== DEFAULT_RHS_JSON ||
    shared.orig !== true
  const [coeffs, setCoeffs] = useState<number[][]>(() =>
    sharedSystem.coeffs.map((row) => row.slice())
  )
  const [rhs, setRhs] = useState<number[]>(() => sharedSystem.rhs.slice())
  // 参数来自链接时不属于任何预设，与手动改方程后的行为保持一致
  const [activePreset, setActivePreset] = useState<string>(sharedChanged ? '' : PRESETS[0].key)
  const [showOriginal, setShowOriginal] = useState(shared.orig)

  // 消元动画
  const [progress, setProgress] = useState(1)
  const progressRef = useRef(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)

  // 用户当前的缩放 / 平移视图
  const [view2d, setView2d] = useState<ViewRange | null>(null)
  const [view3d, setView3d] = useState<SceneView | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      A: JSON.stringify(coeffs),
      b: JSON.stringify(rhs),
      orig: showOriginal,
    })
  }, [coeffs, rhs, showOriginal, publishShare])

  const isNarrow = useIsNarrow()

  const m = coeffs.length
  const n = coeffs[0]?.length ?? 0

  /** 当前的增广矩阵（系数 + 右端） */
  const augmented = useMemo<AugmentedMatrix>(
    () => coeffs.map((row, index) => [...row, rhs[index] ?? 0]),
    [coeffs, rhs]
  )

  const systemKey = useMemo(
    () => `${m}x${n}:${coeffs.flat().join(',')}|${rhs.join(',')}`,
    [coeffs, rhs, m, n]
  )

  const analysis = useMemo(() => analyzeSystem(augmented), [augmented])

  const stepCount = analysis.steps.length

  /** 已经执行了几步（0 = 还没开始） */
  const appliedSteps = useMemo(
    () => Math.min(stepCount, Math.max(0, Math.floor(progress * stepCount + 1e-9))),
    [progress, stepCount]
  )

  /** 当前这一步之后的增广矩阵 */
  const currentMatrix = useMemo<AugmentedMatrix>(() => {
    if (appliedSteps === 0) return cloneMatrix(augmented)
    return cloneMatrix(analysis.steps[appliedSteps - 1].matrix)
  }, [augmented, analysis.steps, appliedSteps])

  const currentStep = appliedSteps > 0 ? analysis.steps[appliedSteps - 1] : null

  // 换题目时回到自动定标
  useEffect(() => {
    setView2d(null)
    setView3d(null)
    progressRef.current = 1
    setProgress(1)
    setIsPlaying(false)
  }, [systemKey])

  // 消元动画：按时间推进进度
  useEffect(() => {
    if (!isPlaying) return undefined
    let frame = 0
    let last: number | null = null
    const duration = Math.max(400, STEP_DURATION_MS * stepCount) / speed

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
  }, [isPlaying, speed, stepCount])

  const togglePlay = useCallback(() => {
    if (stepCount === 0) return
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((previous) => !previous)
  }, [stepCount, isPlaying])

  const seek = useCallback((value: number) => {
    setIsPlaying(false)
    const clamped = Math.min(1, Math.max(0, value))
    progressRef.current = clamped
    setProgress(clamped)
  }, [])

  const seekToStep = useCallback(
    (index: number) => {
      if (stepCount === 0) return
      seek(index / stepCount)
    },
    [seek, stepCount]
  )

  const resetAnimation = useCallback(() => {
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }, [])

  const applyPreset = (preset: SystemPreset) => {
    setActivePreset(preset.key)
    setCoeffs(preset.coeffs.map((row) => row.slice()))
    setRhs(preset.rhs.slice())
  }

  /** 改方程个数：多出来的行补 0，少掉的行直接去掉 */
  const changeEquationCount = (nextM: number) => {
    setActivePreset('')
    setCoeffs((previous) => {
      const next: number[][] = []
      for (let i = 0; i < nextM; i++) {
        const source = previous[i]
        next.push(source ? source.slice() : new Array(n).fill(0))
      }
      return next
    })
    setRhs((previous) => {
      const next: number[] = []
      for (let i = 0; i < nextM; i++) {
        next.push(previous[i] ?? 0)
      }
      return next
    })
  }

  /** 改未知数个数：系数列左移或截断，右端 b 单独保存，不会错位 */
  const changeVariableCount = (nextN: number) => {
    setActivePreset('')
    setCoeffs((previous) =>
      previous.map((row) => {
        const next: number[] = []
        for (let j = 0; j < nextN; j++) {
          next.push(row[j] ?? 0)
        }
        return next
      })
    )
  }

  const updateCoefficient = (rowIndex: number, colIndex: number, raw: string) => {
    const value = parseFloat(raw)
    setActivePreset('')
    setCoeffs((previous) =>
      previous.map((row, i) =>
        i === rowIndex
          ? row.map((cell, j) => (j === colIndex ? (Number.isFinite(value) ? value : 0) : cell))
          : row
      )
    )
  }

  const updateRhs = (rowIndex: number, raw: string) => {
    const value = parseFloat(raw)
    setActivePreset('')
    setRhs((previous) =>
      previous.map((cell, i) => (i === rowIndex ? (Number.isFinite(value) ? value : 0) : cell))
    )
  }

  // 当前矩阵里的方程（几何视图用）
  const currentEquations = useMemo<Equation[]>(
    () => currentMatrix.map((row) => ({ coeffs: row.slice(0, n), b: row[n] ?? 0 })),
    [currentMatrix, n]
  )
  const originalEquations = useMemo<Equation[]>(
    () => augmented.map((row) => ({ coeffs: row.slice(0, n), b: row[n] ?? 0 })),
    [augmented, n]
  )

  /** 解集上的点：唯一解是交点，无穷多解是特解 */
  const solutionPoints = useMemo<number[][]>(() => {
    if (analysis.kind === 'unique' && analysis.solution) return [analysis.solution]
    if (analysis.kind === 'infinite' && analysis.particular) return [analysis.particular]
    return []
  }, [analysis.kind, analysis.solution, analysis.particular])

  const view2dResult = useMemo(
    () => computeView2D(currentEquations, solutionPoints),
    [currentEquations, solutionPoints]
  )
  const view3dResult = useMemo(
    () => computeView3D(currentEquations, solutionPoints),
    [currentEquations, solutionPoints]
  )

  /** 二元时的几何图：直线族 + 解集 */
  const plot2d = useMemo(() => {
    const traces: unknown[] = []
    const annotations: unknown[] = []

    if (showOriginal) {
      originalEquations.forEach((eq) => {
        const line = buildLine2D(eq.coeffs[0] ?? 0, eq.coeffs[1] ?? 0, eq.b, view2dResult.half)
        if (!line) return
        traces.push({
          x: line.x,
          y: line.y,
          type: 'scatter',
          mode: 'lines',
          line: { color: INK_3, width: 1, dash: 'dot' },
          opacity: 0.55,
          hoverinfo: 'skip',
          showlegend: false,
        })
      })
    }

    currentEquations.forEach((eq, index) => {
      const color = EQUATION_COLORS[index % EQUATION_COLORS.length]
      const isPivotRow = currentStep?.pivotRow === index
      const isTargetRow = currentStep?.targetRow === index
      const line = buildLine2D(eq.coeffs[0] ?? 0, eq.coeffs[1] ?? 0, eq.b, view2dResult.half)
      if (!line) {
        annotations.push({
          ...labelStyle(CINNABAR),
          x: 0.02,
          y: 0.94 - index * 0.06,
          xref: 'paper',
          yref: 'paper',
          xanchor: 'left',
          yanchor: 'top',
          text:
            '第 ' +
            (index + 1) +
            ' 个方程退化为 0 = ' +
            fmt(eq.b, 3) +
            (Math.abs(eq.b) > ZERO_TOL ? '（矛盾方程）' : '（冗余方程，不提供新约束）'),
        })
        return
      }
      traces.push({
        x: line.x,
        y: line.y,
        type: 'scatter',
        mode: 'lines',
        line: {
          color,
          width: isPivotRow ? 3.4 : isTargetRow ? 2.8 : 1.9,
          dash: isTargetRow ? 'dot' : 'solid',
        },
        opacity: 0.92,
        hoverinfo: 'skip',
        showlegend: false,
      })
      annotations.push({
        ...labelStyle(color),
        x: line.labelX,
        y: line.labelY,
        xanchor: 'center',
        yanchor: 'bottom',
        text: '方程 ' + (index + 1),
      })
    })

    if (analysis.kind === 'unique' && analysis.solution) {
      const s = analysis.solution
      traces.push({
        x: [s[0]],
        y: [s[1]],
        type: 'scatter',
        mode: 'markers',
        marker: { size: 13, color: CINNABAR, line: { color: PAPER_CARD, width: 1.6 } },
        hovertemplate: '解 = (' + fmt(s[0], 4) + ', ' + fmt(s[1], 4) + ')<extra></extra>',
        showlegend: false,
      })
      annotations.push({
        ...labelStyle(CINNABAR),
        x: s[0],
        y: s[1],
        xanchor: 'left',
        yanchor: 'bottom',
        text: '解 (' + fmt(s[0], 4) + ', ' + fmt(s[1], 4) + ')',
      })
    }

    if (analysis.kind === 'infinite' && analysis.particular) {
      const p = analysis.particular
      if (analysis.basis.length === 1) {
        const v = analysis.basis[0]
        traces.push({
          x: [p[0] - v[0] * SOLUTION_SPAN, p[0] + v[0] * SOLUTION_SPAN],
          y: [p[1] - v[1] * SOLUTION_SPAN, p[1] + v[1] * SOLUTION_SPAN],
          type: 'scatter',
          mode: 'lines',
          line: { color: CINNABAR, width: 3 },
          hoverinfo: 'skip',
          showlegend: false,
        })
        annotations.push({
          ...labelStyle(CINNABAR),
          x: p[0] + v[0] * SOLUTION_SPAN * 0.6,
          y: p[1] + v[1] * SOLUTION_SPAN * 0.6,
          xanchor: 'center',
          yanchor: 'bottom',
          text: '解集：一条直线',
        })
        annotations.push({
          ...labelStyle(GAMBOGE),
          x: p[0] + v[0] * SOLUTION_SPAN * 0.25,
          y: p[1] + v[1] * SOLUTION_SPAN * 0.25,
          xanchor: 'center',
          yanchor: 'top',
          text: '基础解系 η = (' + fmt(v[0], 4) + ', ' + fmt(v[1], 4) + ')',
        })
      } else {
        annotations.push({
          ...labelStyle(CINNABAR),
          x: p[0],
          y: p[1],
          xanchor: 'left',
          yanchor: 'bottom',
          text: '任意未知数都是解',
        })
      }
      traces.push({
        x: [p[0]],
        y: [p[1]],
        type: 'scatter',
        mode: 'markers',
        marker: { size: 11, color: GAMBOGE, line: { color: PAPER_CARD, width: 1.4 } },
        hovertemplate: '特解 = (' + fmt(p[0], 4) + ', ' + fmt(p[1], 4) + ')<extra></extra>',
        showlegend: false,
      })
      annotations.push({
        ...labelStyle(GAMBOGE),
        x: p[0],
        y: p[1],
        xanchor: 'right',
        yanchor: 'top',
        text: '特解 (' + fmt(p[0], 4) + ', ' + fmt(p[1], 4) + ')',
      })
    }

    annotations.push({
      ...labelStyle(INK),
      xref: 'paper',
      yref: 'paper',
      x: 0.005,
      y: 0.99,
      xanchor: 'left',
      yanchor: 'top',
      text: currentStep
        ? '第 ' + appliedSteps + ' 步：' + currentStep.text
        : '初始增广矩阵（尚未开始消元）',
    })

    return { traces, annotations }
  }, [
    showOriginal,
    originalEquations,
    currentEquations,
    view2dResult.half,
    analysis.kind,
    analysis.solution,
    analysis.particular,
    analysis.basis,
    currentStep,
    appliedSteps,
  ])

  /** 三元时的几何图：平面族 + 解集 */
  const plot3d = useMemo(() => {
    const traces: unknown[] = []
    const annotations: unknown[] = []

    if (showOriginal) {
      originalEquations.forEach((eq) => {
        const plane = buildPlane3D(
          eq.coeffs[0] ?? 0,
          eq.coeffs[1] ?? 0,
          eq.coeffs[2] ?? 0,
          eq.b,
          view3dResult.half,
          4
        )
        if (!plane) return
        traces.push({
          x: plane.x,
          y: plane.y,
          z: plane.z,
          type: 'scatter3d',
          mode: 'lines',
          line: { color: INK_3, width: 1 },
          opacity: 0.25,
          hoverinfo: 'skip',
          showlegend: false,
        })
      })
    }

    currentEquations.forEach((eq, index) => {
      const color = EQUATION_COLORS[index % EQUATION_COLORS.length]
      const isPivotRow = currentStep?.pivotRow === index
      const isTargetRow = currentStep?.targetRow === index
      const plane = buildPlane3D(
        eq.coeffs[0] ?? 0,
        eq.coeffs[1] ?? 0,
        eq.coeffs[2] ?? 0,
        eq.b,
        view3dResult.half,
        8
      )
      if (!plane) {
        annotations.push({
          ...labelStyle(CINNABAR),
          x: 0,
          y: 0,
          z: 0,
          xanchor: 'center',
          yanchor: 'bottom',
          text:
            '第 ' +
            (index + 1) +
            ' 个方程退化为 0 = ' +
            fmt(eq.b, 3) +
            (Math.abs(eq.b) > ZERO_TOL ? '（矛盾方程）' : '（冗余方程，不提供新约束）'),
        })
        return
      }
      traces.push({
        x: plane.x,
        y: plane.y,
        z: plane.z,
        type: 'scatter3d',
        mode: 'lines',
        line: { color, width: isPivotRow ? 6 : isTargetRow ? 5 : 3 },
        opacity: isTargetRow ? 0.5 : 0.75,
        hoverinfo: 'skip',
        showlegend: false,
      })
    })

    if (analysis.kind === 'unique' && analysis.solution) {
      const s = analysis.solution
      traces.push({
        x: [s[0]],
        y: [s[1]],
        z: [s[2]],
        type: 'scatter3d',
        mode: 'markers',
        marker: { size: 7, color: CINNABAR },
        hovertemplate:
          '解 = (' + fmt(s[0], 4) + ', ' + fmt(s[1], 4) + ', ' + fmt(s[2], 4) + ')<extra></extra>',
        showlegend: false,
      })
      annotations.push({
        ...labelStyle(CINNABAR),
        x: s[0],
        y: s[1],
        z: s[2],
        xanchor: 'left',
        yanchor: 'bottom',
        text: '解 (' + fmt(s[0], 4) + ', ' + fmt(s[1], 4) + ', ' + fmt(s[2], 4) + ')',
      })
    }

    if (analysis.kind === 'infinite' && analysis.particular) {
      const p = analysis.particular
      if (analysis.basis.length === 1) {
        const v = analysis.basis[0]
        traces.push({
          x: [p[0] - v[0] * SOLUTION_SPAN, p[0] + v[0] * SOLUTION_SPAN],
          y: [p[1] - v[1] * SOLUTION_SPAN, p[1] + v[1] * SOLUTION_SPAN],
          z: [p[2] - v[2] * SOLUTION_SPAN, p[2] + v[2] * SOLUTION_SPAN],
          type: 'scatter3d',
          mode: 'lines',
          line: { color: CINNABAR, width: 8 },
          hoverinfo: 'skip',
          showlegend: false,
        })
        annotations.push({
          ...labelStyle(CINNABAR),
          x: p[0] + v[0] * SOLUTION_SPAN * 0.6,
          y: p[1] + v[1] * SOLUTION_SPAN * 0.6,
          z: p[2] + v[2] * SOLUTION_SPAN * 0.6,
          xanchor: 'center',
          yanchor: 'bottom',
          text: '解集：一条直线',
        })
      } else if (analysis.basis.length >= 2) {
        const v1 = analysis.basis[0]
        const v2 = analysis.basis[1]
        const xs: (number | null)[] = []
        const ys: (number | null)[] = []
        const zs: (number | null)[] = []
        const divisions = 8
        const half = view3dResult.half
        const push = (s: number, t: number) => {
          xs.push(p[0] + s * v1[0] * half + t * v2[0] * half)
          ys.push(p[1] + s * v1[1] * half + t * v2[1] * half)
          zs.push(p[2] + s * v1[2] * half + t * v2[2] * half)
        }
        for (let i = 0; i <= divisions; i++) {
          const s = -1 + (2 * i) / divisions
          for (let j = 0; j <= divisions; j++) {
            push(s, -1 + (2 * j) / divisions)
          }
          xs.push(null)
          ys.push(null)
          zs.push(null)
        }
        for (let j = 0; j <= divisions; j++) {
          const t = -1 + (2 * j) / divisions
          for (let i = 0; i <= divisions; i++) {
            push(-1 + (2 * i) / divisions, t)
          }
          xs.push(null)
          ys.push(null)
          zs.push(null)
        }
        traces.push({
          x: xs,
          y: ys,
          z: zs,
          type: 'scatter3d',
          mode: 'lines',
          line: { color: CINNABAR, width: 4 },
          opacity: 0.85,
          hoverinfo: 'skip',
          showlegend: false,
        })
        annotations.push({
          ...labelStyle(CINNABAR),
          x: p[0],
          y: p[1],
          z: p[2],
          xanchor: 'left',
          yanchor: 'bottom',
          text: '解集：一个平面',
        })
      }
      traces.push({
        x: [p[0]],
        y: [p[1]],
        z: [p[2]],
        type: 'scatter3d',
        mode: 'markers',
        marker: { size: 6, color: GAMBOGE },
        hovertemplate:
          '特解 = (' +
          fmt(p[0], 4) +
          ', ' +
          fmt(p[1], 4) +
          ', ' +
          fmt(p[2], 4) +
          ')<extra></extra>',
        showlegend: false,
      })
      annotations.push({
        ...labelStyle(GAMBOGE),
        x: p[0],
        y: p[1],
        z: p[2],
        xanchor: 'right',
        yanchor: 'top',
        text: '特解',
      })
    }

    return { traces, annotations }
  }, [
    showOriginal,
    originalEquations,
    currentEquations,
    view3dResult.half,
    analysis.kind,
    analysis.solution,
    analysis.particular,
    analysis.basis,
    currentStep,
  ])

  const layout2d = useMemo(() => {
    return {
      uirevision: 'ls-' + systemKey,
      xaxis: axisWithView(
        { title: 'x₁', zeroline: true, showspikes: false, scaleanchor: 'y', scaleratio: 1 },
        view2d?.x ?? view2dResult.view.x
      ),
      yaxis: axisWithView(
        { title: 'x₂', zeroline: true, showspikes: false },
        view2d?.y ?? view2dResult.view.y
      ),
      showlegend: false,
      hovermode: 'closest',
      dragmode: 'pan',
      editable: false,
      autosize: true,
      annotations: [
        ...plot2d.annotations,
        {
          ...labelStyle(INK_2),
          xref: 'paper',
          yref: 'paper',
          x: 0.995,
          y: 0.99,
          xanchor: 'right',
          yanchor: 'top',
          text: formatMatrixText(currentMatrix, n),
        },
      ],
      margin: { t: 24, r: 24, b: 48, l: 56 },
    }
  }, [systemKey, view2d, view2dResult.view, plot2d.annotations, currentMatrix, n])

  const layout3d = useMemo(() => {
    return {
      uirevision: 'ls-' + systemKey,
      scene: {
        xaxis: { title: 'x₁', range: view3d?.x ?? view3dResult.view.x },
        yaxis: { title: 'x₂', range: view3d?.y ?? view3dResult.view.y },
        zaxis: { title: 'x₃', range: view3d?.z ?? view3dResult.view.z },
        aspectmode: 'cube',
        camera: { eye: { x: 1.5, y: 1.5, z: 1.05 } },
        annotations: plot3d.annotations,
      },
      annotations: [
        {
          ...labelStyle(INK_2),
          xref: 'paper',
          yref: 'paper',
          x: 0.99,
          y: 0.99,
          xanchor: 'right',
          yanchor: 'top',
          text: formatMatrixText(currentMatrix, n),
        },
      ],
      showlegend: false,
      margin: { t: 12, r: 12, b: 12, l: 12 },
    }
  }, [systemKey, view3d, view3dResult.view, plot3d.annotations, currentMatrix, n])

  const activePresetInfo = useMemo(
    () => PRESETS.find((preset) => preset.key === activePreset) ?? null,
    [activePreset]
  )

  /** 读数条：规模、秩、解的类型、自由未知量与当前步骤 */
  const renderReadout = () => {
    const kindText = solutionKindText(analysis.kind)
    const isBad = analysis.kind === 'none'
    const stepText = currentStep
      ? '第 ' + appliedSteps + ' / ' + stepCount + ' 步：' + currentStep.text
      : stepCount === 0
        ? '初始增广矩阵（无需消元，已经是行最简形）'
        : '初始增广矩阵（尚未开始消元）'
    return (
      <div className="viz-readout" aria-label="线性方程组的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">方程组读数</span>
          <span className="viz-readout-formula">
            m = {m} 个方程，n = {n} 个未知量 · {stepText}
          </span>
        </div>

        <span className="viz-readout-side">规模</span>
        <span className="viz-readout-cell">
          方程个数 m = <b>{m}</b>
        </span>
        <span className="viz-readout-cell">
          未知数个数 n = <b>{n}</b>
        </span>
        <span className="viz-readout-cell">
          增广矩阵{' '}
          <b>
            {m}×{n + 1}
          </b>
        </span>

        <span className="viz-readout-side">秩</span>
        <span className="viz-readout-cell">
          r(A) = <b>{analysis.rankA}</b>
        </span>
        <span className="viz-readout-cell">
          r(A|b) = <b>{analysis.rankAug}</b>
        </span>
        <span className={'viz-readout-cell ' + (isBad ? 'bad' : 'ok')}>{kindText}</span>

        <span className="viz-readout-side">解</span>
        <span className="viz-readout-cell">
          自由未知量 = <b>{analysis.freeCount}</b> 个
        </span>
        <span className="viz-readout-cell">
          {analysis.kind === 'unique'
            ? '解 x = ' + formatVector(analysis.solution)
            : analysis.kind === 'infinite'
              ? '特解 ' + formatVector(analysis.particular)
              : '矛盾方程：0 = ' +
                fmt(
                  analysis.contradictionRow !== null
                    ? analysis.final[analysis.contradictionRow][n]
                    : 0,
                  4
                )}
        </span>
        <span className="viz-readout-cell">
          {analysis.kind === 'none'
            ? '解集：' + UNAVAILABLE
            : analysis.kind === 'infinite'
              ? '基础解系 ' + analysis.basis.length + ' 个向量'
              : '基础解系：无（自由未知量 0 个）'}
        </span>

        <span className="viz-readout-side">当前步骤</span>
        <span className="viz-readout-cell">
          第 <b>{appliedSteps}</b> / {stepCount} 步
        </span>
        <span className="viz-readout-cell">{currentStep ? currentStep.text : '尚未开始消元'}</span>
        <span className={'viz-readout-cell ' + (currentStep?.kind === 'swap' ? 'ok' : '')}>
          {currentStep ? currentStep.detail : '把增广矩阵消成行最简形'}
        </span>
      </div>
    )
  }

  /** 表格里的单元格样式：标出主元、被消去的行与自由未知量列 */
  const cellStyle = (rowIndex: number, colIndex: number): CSSProperties => {
    const style: CSSProperties = { ...MATRIX_CELL_STYLE }
    if (currentStep && colIndex === currentStep.pivotCol && rowIndex === currentStep.pivotRow) {
      return {
        ...style,
        background: withAlpha(CINNABAR, 0.26),
        border: '1px solid ' + CINNABAR,
        color: CINNABAR,
        fontWeight: 700,
      }
    }
    if (currentStep && rowIndex === currentStep.sourceRow) {
      return { ...style, background: withAlpha(INDIGO, 0.12) }
    }
    if (currentStep && rowIndex === currentStep.targetRow) {
      return { ...style, background: withAlpha(GAMBOGE, 0.16) }
    }
    if (colIndex === n) {
      return { ...style, background: withAlpha(AZURITE, 0.1) }
    }
    if (!analysis.pivotCols.includes(colIndex) && colIndex < n) {
      return { ...style, background: withAlpha(PURPLE, 0.09), color: INK_2 }
    }
    return style
  }

  /** 方程组写成数学式子 */
  const systemText = useMemo(() => {
    const rows = coeffs.map((row, index) => {
      const terms = row
        .map((value, j) => {
          if (Math.abs(value) <= ZERO_TOL) return null
          const sign = value < 0 ? '−' : '+'
          const magnitude = fmt(Math.abs(value), 4)
          const variable = 'x' + String.fromCharCode(0x2081 + j)
          return `${sign} ${magnitude}${variable}`
        })
        .filter((text): text is string => text !== null)
      const left = terms.length === 0 ? '0' : terms.join(' ').replace(/^\+ /, '')
      return left + ' = ' + fmt(rhs[index] ?? 0, 4)
    })
    return rows.join('；')
  }, [coeffs, rhs])

  const geometryUnavailable = n >= 4

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/linear-algebra"
        backLabel="返回线性代数"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '线性代数', path: '/subject/linear-algebra' },
          { label: '线性方程组与高斯消元' },
        ]}
        title="线性方程组与高斯消元"
      />

      <VisualizationWorkspace
        visualizationTitle="线性方程组与高斯消元"
        controls={
          <ControlPanel
            title="方程组设置"
            subtitle="增广矩阵 [A|b]：左边是系数矩阵 A，最后一列是常数项 b"
            footer={
              <div>
                <div className="slider-container" style={{ marginBottom: 'var(--space-2)' }}>
                  <button
                    className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                    onClick={togglePlay}
                    disabled={stepCount === 0}
                  >
                    {isPlaying ? '暂停' : '播放消元'}
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={resetAnimation}
                    disabled={stepCount === 0}
                  >
                    回到起点
                  </button>
                  <span
                    style={{
                      fontSize: '0.75rem',
                      color: 'var(--text-muted)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    速度
                  </span>
                  <input
                    type="range"
                    min="0.5"
                    max="3"
                    step="0.5"
                    value={speed}
                    onChange={(e) => setSpeed(parseFloat(e.target.value))}
                    style={{ flex: 1, minWidth: '70px' }}
                    aria-label="速度"
                  />
                  <span className="slider-value">{speed}×</span>
                </div>
                <div className="slider-container">
                  <span
                    style={{
                      fontSize: '0.75rem',
                      color: 'var(--text-muted)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    消元进度
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step={0.005}
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={stepCount === 0}
                    style={{ flex: 1, minWidth: '90px' }}
                    aria-label="消元进度"
                  />
                  <span className="slider-value">{fmt(progress, 2)}</span>
                </div>
              </div>
            }
          >
            <div className="form-section">
              <h4 className="form-section-title">规模</h4>
              <div className="form-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <div>
                  <label className="form-label" data-tip="方程的个数：增广矩阵的行数">
                    方程个数 m
                  </label>
                  <select
                    className="form-select"
                    value={m}
                    onChange={(e) => changeEquationCount(parseInt(e.target.value, 10))}
                    aria-label="方程个数"
                  >
                    {SIZE_OPTIONS.map((size) => (
                      <option key={size} value={size}>
                        {size} 个
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="form-label" data-tip="未知数的个数：系数矩阵的列数">
                    未知数个数 n
                  </label>
                  <select
                    className="form-select"
                    value={n}
                    onChange={(e) => changeVariableCount(parseInt(e.target.value, 10))}
                    aria-label="未知数个数"
                  >
                    {SIZE_OPTIONS.map((size) => (
                      <option key={size} value={size}>
                        {size} 个
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <p className="form-helper">改变规模后，原有数值会尽量保留，多出来的格子补 0。</p>
            </div>

            <div className="form-section">
              <h4 className="form-section-title">预设方程组</h4>
              <div className="preset-group">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    className={'preset-chip ' + (activePreset === preset.key ? 'active' : '')}
                    onClick={() => applyPreset(preset)}
                    title={preset.description}
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
              {activePresetInfo && <p className="form-helper">{activePresetInfo.description}</p>}
            </div>

            <div className="form-section">
              <h4 className="form-section-title">显示选项</h4>
              <label className="form-label" data-tip="用浅色虚线画出消元之前的原始方程，方便对照">
                <input
                  type="checkbox"
                  checked={showOriginal}
                  onChange={(e) => setShowOriginal(e.target.checked)}
                />
                对照原始方程
              </label>
            </div>

            <div className="form-section">
              <h4 className="form-section-title">当前方程组</h4>
              <p className="form-helper" style={{ lineHeight: 1.8 }}>
                {systemText}
              </p>
            </div>
          </ControlPanel>
        }
        visualization={
          <VisualizationCard
            title="线性方程组与高斯消元"
            subtitle={
              (activePresetInfo ? activePresetInfo.description + '；' : '') +
              'r(A) = ' +
              analysis.rankA +
              '，r(A|b) = ' +
              analysis.rankAug +
              '，' +
              solutionKindText(analysis.kind) +
              '。拖动消元进度看每一步初等行变换'
            }
          >
            <div className="viz-stage">
              {renderReadout()}
              <div
                className="visualization-plot-wrapper"
                style={{
                  display: 'grid',
                  gridTemplateColumns: isNarrow
                    ? 'minmax(0, 1fr)'
                    : 'minmax(250px, 330px) minmax(0, 1fr)',
                  gridTemplateRows: isNarrow ? 'auto minmax(260px, 1fr)' : 'minmax(0, 1fr)',
                  gap: 'var(--space-3)',
                  overflow: 'hidden',
                }}
              >
                {/* 左：增广矩阵表格视图 + 消元步骤 */}
                <div
                  style={{
                    overflow: 'auto',
                    minWidth: 0,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 'var(--space-3)',
                    paddingRight: '2px',
                  }}
                >
                  <div>
                    <div
                      style={{
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        color: 'var(--text-muted)',
                        letterSpacing: '0.06em',
                        marginBottom: 'var(--space-2)',
                      }}
                    >
                      增广矩阵 [A|b]（可直接编辑）
                    </div>
                    <table style={MATRIX_TABLE_STYLE}>
                      <thead>
                        <tr>
                          <th style={MATRIX_HEADER_STYLE}></th>
                          {coeffs[0]?.map((_, j) => (
                            <th key={j} style={MATRIX_HEADER_STYLE}>
                              x{j + 1}
                            </th>
                          ))}
                          <th
                            style={{
                              ...MATRIX_HEADER_STYLE,
                              borderLeft: '2px solid var(--rule-strong)',
                            }}
                          >
                            b
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {coeffs.map((row, i) => (
                          <tr key={i}>
                            <th style={MATRIX_HEADER_STYLE}>R{i + 1}</th>
                            {row.map((value, j) => (
                              <td key={j} style={MATRIX_CELL_STYLE}>
                                <input
                                  type="number"
                                  step="0.5"
                                  value={value}
                                  onChange={(e) => updateCoefficient(i, j, e.target.value)}
                                  style={MATRIX_INPUT_STYLE}
                                  aria-label={'第 ' + (i + 1) + ' 行第 ' + (j + 1) + ' 列系数'}
                                />
                              </td>
                            ))}
                            <td
                              style={{
                                ...MATRIX_CELL_STYLE,
                                borderLeft: '2px solid var(--rule-strong)',
                              }}
                            >
                              <input
                                type="number"
                                step="0.5"
                                value={rhs[i] ?? 0}
                                onChange={(e) => updateRhs(i, e.target.value)}
                                style={MATRIX_INPUT_STYLE}
                                aria-label={'第 ' + (i + 1) + ' 行常数项'}
                              />
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>

                  <div>
                    <div
                      style={{
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        color: 'var(--text-muted)',
                        letterSpacing: '0.06em',
                        marginBottom: 'var(--space-2)',
                      }}
                    >
                      当前步的矩阵（{appliedSteps} / {stepCount} 步）
                    </div>
                    <table style={MATRIX_TABLE_STYLE}>
                      <thead>
                        <tr>
                          <th style={MATRIX_HEADER_STYLE}></th>
                          {coeffs[0]?.map((_, j) => (
                            <th key={j} style={MATRIX_HEADER_STYLE}>
                              x{j + 1}
                            </th>
                          ))}
                          <th
                            style={{
                              ...MATRIX_HEADER_STYLE,
                              borderLeft: '2px solid var(--rule-strong)',
                            }}
                          >
                            b
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {currentMatrix.map((row, i) => (
                          <tr key={i}>
                            <th style={MATRIX_HEADER_STYLE}>R{i + 1}</th>
                            {row.map((value, j) => (
                              <td key={j} style={cellStyle(i, j)}>
                                {fmt(value, 3)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <p className="form-helper" style={{ lineHeight: 1.7 }}>
                      朱砂底 = 主元；蓝底 = 提供主元的行；黄底 = 正在被消去的行；紫底 =
                      自由未知量列。
                    </p>
                  </div>

                  <div>
                    <div
                      style={{
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        color: 'var(--text-muted)',
                        letterSpacing: '0.06em',
                        marginBottom: 'var(--space-2)',
                      }}
                    >
                      消元步骤（点一步就跳到那一步）
                    </div>
                    {stepCount === 0 ? (
                      <p className="form-helper">当前增广矩阵已经是行最简形，不需要消元。</p>
                    ) : (
                      <ol style={{ margin: 0, padding: 0, listStyle: 'none' }}>
                        {analysis.steps.map((step, index) => (
                          <li key={index} style={{ marginBottom: '4px' }}>
                            <button
                              type="button"
                              onClick={() => seekToStep(index + 1)}
                              style={{
                                width: '100%',
                                textAlign: 'left',
                                padding: '5px 8px',
                                borderRadius: 'var(--radius-md)',
                                border:
                                  index + 1 === appliedSteps
                                    ? '1px solid ' + CINNABAR
                                    : '1px solid var(--rule-light)',
                                background:
                                  index + 1 === appliedSteps
                                    ? withAlpha(CINNABAR, 0.1)
                                    : 'var(--surface-elevated)',
                                color: 'var(--text-secondary)',
                                fontSize: '0.76rem',
                                cursor: 'pointer',
                                fontFamily: "'SFMono-Regular', Consolas, monospace",
                              }}
                            >
                              {index + 1}. {step.text}
                            </button>
                          </li>
                        ))}
                      </ol>
                    )}
                  </div>
                </div>

                {/* 右：几何视图 */}
                <div style={{ position: 'relative', minWidth: 0, minHeight: 0 }}>
                  {geometryUnavailable ? (
                    <div className="empty-state">
                      <div className="empty-state-icon">📐</div>
                      <p>
                        {n} 个未知量的方程组没有二维 / 三维几何视图，几何解释：{UNAVAILABLE}。
                        左侧的代数计算依然完整可用。
                      </p>
                    </div>
                  ) : n === 2 ? (
                    <Plot
                      data={plot2d.traces as unknown as PlotParams['data']}
                      layout={layout2d as PlotParams['layout']}
                      config={{ responsive: true, scrollZoom: true }}
                      onRelayout={(event: Record<string, unknown>) => {
                        const next = readViewRange(event, view2d)
                        if (next === 'reset') setView2d(null)
                        else if (next) setView2d(next)
                      }}
                      style={{ width: '100%', height: '100%' }}
                    />
                  ) : (
                    <Plot
                      data={plot3d.traces as unknown as PlotParams['data']}
                      layout={layout3d as PlotParams['layout']}
                      config={{ responsive: true, scrollZoom: true }}
                      onRelayout={(event: Record<string, unknown>) => {
                        const next = readSceneRange(event, view3d)
                        if (next === 'reset') setView3d(null)
                        else if (next) setView3d(next)
                      }}
                      style={{ width: '100%', height: '100%' }}
                    />
                  )}
                </div>
              </div>
            </div>
          </VisualizationCard>
        }
        infoPanels={
          <>
            <CollapsibleSection title="图例说明" defaultExpanded={true} variant="success">
              <p style={{ lineHeight: 2 }}>
                <span style={{ color: INDIGO }}>—</span>{' '}
                当前消元状态下的方程直线（二元）或平面（三元）， 每个方程一种颜色
                <br />
                <span style={{ color: INK_3 }}>···</span> 消元之前的原始方程（浅色虚线，用来对照）
                <br />
                <span style={{ color: CINNABAR }}>—</span> 解集：唯一解的交点，或无穷多解的直线 /
                平面
                <br />
                <span style={{ color: GAMBOGE }}>●</span> 特解：无穷多解时取的一个具体解
                <br />
                <span style={{ color: PURPLE }}>▨</span> 表格里的自由未知量列（没有主元的列）
              </p>
              <div className="info-grid" style={{ marginTop: 'var(--space-2)' }}>
                <div className="info-item">
                  <span>主元</span>
                  <span>阶梯形中每行最左边的非零元素</span>
                </div>
                <div className="info-item">
                  <span>自由未知量</span>
                  <span>没有主元的列对应的未知数</span>
                </div>
                <div className="info-item">
                  <span>主元行</span>
                  <span>提供主元的那一行</span>
                </div>
                <div className="info-item">
                  <span>被消去的行</span>
                  <span>正在被减去主元行的倍数的那一行</span>
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="方程组与秩" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>方程个数 m</span>
                  <span>{m}</span>
                </div>
                <div className="info-item">
                  <span>未知数个数 n</span>
                  <span>{n}</span>
                </div>
                <div className="info-item">
                  <span>r(A)</span>
                  <span>{analysis.rankA}</span>
                </div>
                <div className="info-item">
                  <span>r(A|b)</span>
                  <span>{analysis.rankAug}</span>
                </div>
                <div className="info-item">
                  <span>解的类型</span>
                  <span>{solutionKindText(analysis.kind)}</span>
                </div>
                <div className="info-item">
                  <span>自由未知量个数</span>
                  <span>{analysis.freeCount}</span>
                </div>
              </div>
              <p className="viz-note">{solutionReason(analysis, n)}</p>
            </CollapsibleSection>

            <CollapsibleSection title="解的结构" defaultExpanded={true}>
              {analysis.kind === 'unique' && (
                <>
                  <div className="info-grid">
                    <div className="info-item">
                      <span>唯一解</span>
                      <span>x = {formatVector(analysis.solution)}</span>
                    </div>
                  </div>
                  <p className="viz-note">
                    每个未知数都有主元，行最简形里主元列的系数就是解：x
                    {analysis.solution?.map((value, index) => (
                      <span key={index}>
                        {' '}
                        {index + 1} = {fmt(value, 4)}
                      </span>
                    ))}
                    。几何上，这条直线与那条直线的交点就是它。
                  </p>
                </>
              )}
              {analysis.kind === 'infinite' && (
                <>
                  <div className="info-grid">
                    <div className="info-item">
                      <span>特解</span>
                      <span>x₀ = {formatVector(analysis.particular)}</span>
                    </div>
                    {analysis.basis.map((vector, index) => (
                      <div key={index} className="info-item">
                        <span>基础解系 η{index + 1}</span>
                        <span>{formatVector(vector)}</span>
                      </div>
                    ))}
                  </div>
                  <p className="viz-note">
                    通解：x = x₀ + t₁η₁ +
                    {analysis.basis.length > 1
                      ? ' + … + t' + analysis.basis.length + 'η' + analysis.basis.length
                      : ''}
                    ，t 取任意实数。自由未知量共 {analysis.freeCount} 个，几何上解集是一条直线
                    {analysis.basis.length > 1 ? '（或一个平面）' : ''}。
                  </p>
                </>
              )}
              {analysis.kind === 'none' && (
                <>
                  <div className="info-grid">
                    <div className="info-item">
                      <span>矛盾方程</span>
                      <span>
                        0 =
                        {analysis.contradictionRow !== null
                          ? fmt(analysis.final[analysis.contradictionRow][n], 4)
                          : '—'}
                      </span>
                    </div>
                    <div className="info-item">
                      <span>特解 / 通解</span>
                      <span>{UNAVAILABLE}</span>
                    </div>
                  </div>
                  <p className="viz-note">
                    消元后出现「0 = 非零数」这样的矛盾方程，方程组无解。几何上：直线互相平行但不重合
                    （三元时是平行平面），没有公共交点。
                  </p>
                </>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="初等行变换与消元过程" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>交换两行</span>
                  <span>Rᵢ ↔ Rⱼ</span>
                </div>
                <div className="info-item">
                  <span>某行乘非零数</span>
                  <span>Rᵢ ← c·Rᵢ（c ≠ 0）</span>
                </div>
                <div className="info-item">
                  <span>某行加另一行的倍数</span>
                  <span>Rᵢ ← Rᵢ + c·Rⱼ</span>
                </div>
                <div className="info-item">
                  <span>阶梯形</span>
                  <span>主元逐列右移，每列主元下方全为 0</span>
                </div>
                <div className="info-item">
                  <span>行最简形</span>
                  <span>每个主元为 1，主元列中其余元素为 0</span>
                </div>
                <div className="info-item">
                  <span>秩</span>
                  <span>阶梯形中非零行的行数</span>
                </div>
              </div>
              <p className="viz-note">
                本页的消元、秩判定与解都由页面本地计算（双精度浮点的高斯-约旦消元，带主元选取与
                1e-10 的数值容差），非后端接口；相同输入永远得到相同的消元步骤。
              </p>
              <p className="viz-note">
                初等行变换不改变方程组的解集，所以「换成另一组等价的方程」之后，解的位置没有变——
                右边几何图里的解集始终指向同一个点（或同一条直线）。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="几何解释" defaultExpanded={false}>
              <div className="info-grid">
                <div className="info-item">
                  <span>二元</span>
                  <span>每个方程是一条直线，解是这些直线的公共交点</span>
                </div>
                <div className="info-item">
                  <span>三元</span>
                  <span>每个方程是一个平面，解是这些平面的公共交点或交线</span>
                </div>
                <div className="info-item">
                  <span>四元</span>
                  <span>几何视图：{UNAVAILABLE}（四维空间没有直观的平面图）</span>
                </div>
              </div>
              <p className="viz-note">
                消元把方程逐步换成等价的、更好解的形式：几何上就是把这些直线 / 平面不断「掰」成
                更容易看出交点的样子。
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
