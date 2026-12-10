import { useEffect, useMemo, useRef, useState } from 'react'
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
  PAPER_CARD,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'
import './ExperimentShared.css'

/**
 * 马尔可夫链可视化
 *
 * 两条主线：
 *   1. 状态转移图：节点 + 带概率标注的箭头，箭头粗细随一步转移概率变化；
 *   2. 分布随步数演化：π(k) = π(0)·P^k 的三条曲线，动画推进时高亮当前步。
 *
 * 页面自己算数值（矩阵乘法、矩阵幂、高斯消元求平稳分布），不调用后端。
 *
 * 教学要点（都写在说明栏里，结论由数据判断而不是写死）：
 *   - 无记忆性：X_{n+1} 只依赖 X_n，与更早的历史无关；
 *   - n 步转移矩阵是 P^n = P·P·…·P（矩阵乘积），不是逐元素幂；
 *   - 周期链没有极限分布（分布沿周期振荡），这是「有平稳分布却不收敛」的反例。
 */

/* ===== 绘图类型：只写本页真正用到的字段 ===== */

/**
 * 一条 trace 的描述：只写本页真正用到的字段。
 * plotly 的 Data 是庞大的联合类型，页面里的字面量直接标注满足不了，
 * 这里用本页自己的宽松描述，交给 Plot 组件时统一断言。
 */
interface Trace {
  x?: Array<number | null>
  y?: Array<number | null>
  type?: string
  mode?: string
  name?: string
  line?: { color?: string; width?: number }
  marker?: {
    color?: string | string[]
    size?: number | number[]
    line?: { color?: string; width?: number }
  }
  fill?: string
  fillcolor?: string
  hoverinfo?: string
  showlegend?: boolean
  text?: string[]
  textposition?: string
  textfont?: { color?: string; size?: number }
}

/** 标注与形状：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>
type Shape = Record<string, unknown>

/* ===== 纯计算内核开始（与界面无关，可单独取出做数值校验） ===== */

type Matrix = number[][]
type Vector = number[]

/** 判定实数的容差 */
const EPS = 1e-12
/** 收敛判据：相邻两步分布的 L1 变化量阈值 */
const CONVERGE_TOL = 1e-9
/** 判断收敛时观察的步数上限 */
const CONVERGE_HORIZON = 1000
/** 计算周期时观察的步数上限 */
const PERIOD_HORIZON = 60

/** 矩阵乘法：a(m×k) · b(k×n)，是矩阵乘积而非逐元素相乘 */
function matMul(a: Matrix, b: Matrix): Matrix {
  const m = a.length
  const k = b.length
  const n = b[0].length
  const out: Matrix = []
  for (let i = 0; i < m; i++) {
    const row: number[] = []
    for (let j = 0; j < n; j++) {
      let sum = 0
      for (let t = 0; t < k; t++) sum += a[i][t] * b[t][j]
      row.push(sum)
    }
    out.push(row)
  }
  return out
}

/** 单位矩阵 */
function identity(n: number): Matrix {
  const out: Matrix = []
  for (let i = 0; i < n; i++) {
    const row: number[] = []
    for (let j = 0; j < n; j++) row.push(i === j ? 1 : 0)
    out.push(row)
  }
  return out
}

/**
 * 矩阵幂 P^n。
 *
 * 二进制快速幂，结果等价于 n 个 P 的矩阵连乘 P·P·…·P（n 个），
 * 绝不是逐元素幂（P_ij ^ n）——两者在数学上是完全不同的东西。
 */
function matPow(p: Matrix, n: number): Matrix {
  let result = identity(p.length)
  let base = p.map((row) => row.slice())
  let e = n
  while (e > 0) {
    if (e % 2 === 1) result = matMul(result, base)
    base = matMul(base, base)
    e = Math.floor(e / 2)
  }
  return result
}

/** 行向量乘矩阵：π·P */
function vecMul(v: Vector, p: Matrix): Vector {
  const m = p.length
  const n = p[0].length
  const out: number[] = []
  for (let j = 0; j < n; j++) {
    let sum = 0
    for (let i = 0; i < m; i++) sum += v[i] * p[i][j]
    out.push(sum)
  }
  return out
}

/** 分布演化：π(k) = π(0)·P^k，返回 k = 0…steps 的全部分布 */
function distributionSequence(p: Matrix, v0: Vector, steps: number): Vector[] {
  const seq: Vector[] = [v0.slice()]
  let cur = v0.slice()
  for (let k = 1; k <= steps; k++) {
    cur = vecMul(cur, p)
    seq.push(cur)
  }
  return seq
}

/** 两个分布的 L1 距离 */
function l1Distance(a: Vector, b: Vector): number {
  let sum = 0
  for (let i = 0; i < a.length; i++) sum += Math.abs(a[i] - b[i])
  return sum
}

/**
 * 高斯–约旦消元求矩阵的零空间基。
 * 返回的向量个数即零空间维数；维数 > 1 表示解不唯一。
 */
function nullspaceBasis(a: Matrix): Vector[] {
  const m = a.length
  const n = a[0].length
  const aug: Matrix = a.map((row) => row.slice())
  const pivotCols: number[] = []
  let row = 0
  for (let col = 0; col < n && row < m; col++) {
    let best = row
    for (let r = row + 1; r < m; r++) {
      if (Math.abs(aug[r][col]) > Math.abs(aug[best][col])) best = r
    }
    if (Math.abs(aug[best][col]) < EPS) continue
    const tmp = aug[row]
    aug[row] = aug[best]
    aug[best] = tmp
    const pivot = aug[row][col]
    for (let c = 0; c < n; c++) aug[row][c] /= pivot
    for (let r = 0; r < m; r++) {
      if (r === row) continue
      const factor = aug[r][col]
      if (factor === 0) continue
      for (let c = 0; c < n; c++) aug[r][c] -= factor * aug[row][c]
    }
    pivotCols.push(col)
    row++
  }
  const freeCols: number[] = []
  for (let c = 0; c < n; c++) if (!pivotCols.includes(c)) freeCols.push(c)
  const basis: Vector[] = []
  for (const free of freeCols) {
    const v: number[] = new Array(n).fill(0)
    v[free] = 1
    for (let i = 0; i < pivotCols.length; i++) v[pivotCols[i]] = -aug[i][free]
    basis.push(v)
  }
  return basis
}

/**
 * 求平稳分布：解 πP = π 且 Σπ_i = 1。
 *
 * 写成齐次方程组 (Pᵀ − I)πᵀ = 0，取零空间的一维基再归一化。
 * 零空间维数 > 1（多个闭合类）时平稳分布不唯一，返回 null。
 */
function stationaryDistribution(p: Matrix): { value: Vector | null; reason: string } {
  const m = p.length
  const a: Matrix = []
  for (let i = 0; i < m; i++) {
    const row: number[] = []
    for (let j = 0; j < m; j++) row.push(p[j][i] - (i === j ? 1 : 0))
    a.push(row)
  }
  const basis = nullspaceBasis(a)
  if (basis.length === 0) return { value: null, reason: '不存在平稳分布' }
  if (basis.length > 1) {
    return { value: null, reason: '平稳分布不唯一（存在 ' + basis.length + ' 个闭合类）' }
  }
  const v = basis[0]
  const sum = v.reduce((acc, x) => acc + x, 0)
  if (Math.abs(sum) < EPS) return { value: null, reason: '平稳分布无概率意义' }
  const scaled = v.map((x) => x / sum)
  if (scaled.some((x) => x < -1e-9)) return { value: null, reason: '平稳分布含负分量' }
  const clipped = scaled.map((x) => (x < 0 ? 0 : x))
  const total = clipped.reduce((acc, x) => acc + x, 0)
  return { value: clipped.map((x) => x / total), reason: '' }
}

/** 可达性矩阵：reach[i][j] 表示从 i 出发能否到达 j */
function reachableMatrix(p: Matrix): boolean[][] {
  const m = p.length
  const reach: boolean[][] = []
  for (let i = 0; i < m; i++) {
    const visited = new Array(m).fill(false)
    const queue: number[] = [i]
    visited[i] = true
    while (queue.length > 0) {
      const u = queue.shift() as number
      for (let v = 0; v < m; v++) {
        if (p[u][v] > EPS && !visited[v]) {
          visited[v] = true
          queue.push(v)
        }
      }
    }
    reach.push(visited)
  }
  return reach
}

/** 通信类：互相可达的状态属于同一类 */
function communicatingClasses(reach: boolean[][]): number[][] {
  const m = reach.length
  const used = new Array(m).fill(false)
  const classes: number[][] = []
  for (let i = 0; i < m; i++) {
    if (used[i]) continue
    const cls: number[] = []
    for (let j = 0; j < m; j++) {
      if (reach[i][j] && reach[j][i]) {
        cls.push(j)
        used[j] = true
      }
    }
    classes.push(cls)
  }
  return classes
}

/** 类是否闭合（闭合类里的状态出不去） */
function isClosedClass(p: Matrix, cls: number[]): boolean {
  for (const u of cls) {
    for (let v = 0; v < p.length; v++) {
      if (p[u][v] > EPS && !cls.includes(v)) return false
    }
  }
  return true
}

/** 周期：返回时刻集合的最大公因数（不可约链才谈得上周期） */
function computePeriod(p: Matrix): number | null {
  const m = p.length
  let power = identity(m)
  let g = 0
  for (let n = 1; n <= PERIOD_HORIZON; n++) {
    power = matMul(power, p)
    for (let i = 0; i < m; i++) {
      if (power[i][i] > EPS) {
        g = gcd(g, n)
      }
    }
  }
  return g > 0 ? g : null
}

function gcd(a: number, b: number): number {
  let x = Math.abs(a)
  let y = Math.abs(b)
  while (y > 0) {
    const t = x % y
    x = y
    y = t
  }
  return x
}

interface ChainAnalysis {
  /** 平稳分布（唯一时才有）；否则为 null */
  stationary: Vector | null
  /** 平稳分布为什么算不出来 */
  stationaryNote: string
  /** 极限分布（链收敛时才有） */
  limit: Vector | null
  /** 是否收敛 */
  converged: boolean
  /** 末段相邻两步分布的 L1 变化量 */
  delta: number
  /** ‖π_∞ − π*‖₁ */
  distance: number | null
  /** 通信类 */
  classes: number[][]
  /** 闭合类个数 */
  closedClasses: number
  /** 是否不可约 */
  irreducible: boolean
  /** 周期（不可约时才有） */
  period: number | null
  /** 每个状态的性质：暂态 / 常返态 / 吸收态 */
  kinds: string[]
}

/** 链的整体分析：收敛性、平稳分布、极限分布、结构判读 */
function analyzeChain(p: Matrix, v0: Vector): ChainAnalysis {
  const seq = distributionSequence(p, v0, CONVERGE_HORIZON)
  const tail = Math.min(60, CONVERGE_HORIZON)
  let delta = 0
  for (let i = CONVERGE_HORIZON - tail + 1; i <= CONVERGE_HORIZON; i++) {
    delta = Math.max(delta, l1Distance(seq[i], seq[i - 1]))
  }
  const converged = delta < CONVERGE_TOL
  const limit = converged ? seq[CONVERGE_HORIZON].map((v) => (v < 0 ? 0 : v)) : null
  const stat = stationaryDistribution(p)
  const reach = reachableMatrix(p)
  const classes = communicatingClasses(reach)
  const closed = classes.filter((cls) => isClosedClass(p, cls))
  const irreducible = classes.length === 1
  const period = irreducible ? computePeriod(p) : null
  const kinds = p.map((row, i) => {
    const inClosed = closed.some((cls) => cls.includes(i))
    if (!inClosed) return '暂态'
    if (Math.abs(row[i] - 1) < 1e-9) return '吸收态'
    return '常返态'
  })
  const distance = limit && stat.value ? l1Distance(limit, stat.value) : null
  return {
    stationary: stat.value,
    stationaryNote: stat.reason,
    limit,
    converged,
    delta,
    distance,
    classes,
    closedClasses: closed.length,
    irreducible,
    period,
    kinds,
  }
}

/* ===== 纯计算内核结束 ===== */

/** 状态数只能是 2 或 3 */
type StateCount = 2 | 3

interface Preset {
  id: string
  name: string
  desc: string
  states: StateCount
  matrix: Matrix
  init: Vector
}

const DEFAULT_MATRIX_3: Matrix = [
  [0.5, 0.3, 0.2],
  [0.1, 0.6, 0.3],
  [0.2, 0.2, 0.6],
]
const DEFAULT_MATRIX_2: Matrix = [
  [0.7, 0.3],
  [0.4, 0.6],
]
const DEFAULT_INIT_3: Vector = [1, 0, 0]
const DEFAULT_INIT_2: Vector = [1, 0]

/**
 * 预设示例：经典情形 + 反例 + 退化情形。
 *
 * - 不可约非周期链：唯一平稳分布，分布收敛；
 * - 吸收链：状态 1 是暂态，极限分布依赖初始分布；
 * - 周期链：周期为 2，分布来回振荡，没有极限分布；
 * - 一步到均匀：退化情形，一步之后分布与初值无关；
 * - 非法输入：行和不为 1，页面会明确提示并拒绝应用。
 */
const PRESETS: Preset[] = [
  {
    id: 'irreducible',
    name: '不可约非周期链',
    desc: '3 状态互相可达且有自环：分布收敛到唯一平稳分布',
    states: 3,
    matrix: DEFAULT_MATRIX_3,
    init: DEFAULT_INIT_3,
  },
  {
    id: 'absorbing',
    name: '吸收链（状态 1 暂态）',
    desc: '状态 1 是暂态、2 与 3 是吸收态：极限分布依赖初始分布',
    states: 3,
    matrix: [
      [0.5, 0.3, 0.2],
      [0, 1, 0],
      [0, 0, 1],
    ],
    init: DEFAULT_INIT_3,
  },
  {
    id: 'periodic',
    name: '周期链（不收敛）',
    desc: '反例：周期为 2，分布来回振荡，没有极限分布',
    states: 2,
    matrix: [
      [0, 1],
      [1, 0],
    ],
    init: DEFAULT_INIT_2,
  },
  {
    id: 'uniform',
    name: '一步到均匀（退化）',
    desc: '退化情形：走一步之后分布与初始分布无关，恒为均匀分布',
    states: 3,
    matrix: [
      [1 / 3, 1 / 3, 1 / 3],
      [1 / 3, 1 / 3, 1 / 3],
      [1 / 3, 1 / 3, 1 / 3],
    ],
    init: DEFAULT_INIT_3,
  },
  {
    id: 'two-state',
    name: '两状态基本链',
    desc: '最简情形：带自环的两状态链，收敛到唯一平稳分布',
    states: 2,
    matrix: DEFAULT_MATRIX_2,
    init: [0.5, 0.5],
  },
  {
    id: 'illegal',
    name: '非法输入（行和 ≠ 1）',
    desc: '反例：第 1 行之和为 1.1，不是概率向量，页面会拒绝应用',
    states: 2,
    matrix: [
      [0.6, 0.5],
      [0.4, 0.5],
    ],
    init: DEFAULT_INIT_2,
  },
]

/** 动画一轮的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 6000
/** 步数上限 */
const MAX_STEPS = 60
const MIN_STEPS = 2

/** 状态颜色：前两个状态固定用朱砂与靛蓝，第三个用石绿 */
function stateColors(m: number): string[] {
  if (m === 2) return [CINNABAR, INDIGO]
  return [CINNABAR, INDIGO, MALACHITE]
}

/** 节点坐标：2 状态左右排开，3 状态排成三角形 */
function nodePositions(m: number): Array<[number, number]> {
  if (m === 2) {
    return [
      [-0.95, 0],
      [0.95, 0],
    ]
  }
  return [
    [0, 1.02],
    [-0.92, -0.6],
    [0.92, -0.6],
  ]
}

/** 矩阵是否每一行都是概率向量 */
function matrixProblem(p: Matrix): string {
  for (let i = 0; i < p.length; i++) {
    for (let j = 0; j < p.length; j++) {
      const v = p[i][j]
      if (!Number.isFinite(v)) return '第 ' + (i + 1) + ' 行第 ' + (j + 1) + ' 列不是有限数'
      if (v < -1e-9 || v > 1 + 1e-9) {
        return 'p' + (i + 1) + (j + 1) + ' = ' + v + ' 不在 [0,1] 内'
      }
    }
    const sum = p[i].reduce((acc, v) => acc + (Number.isFinite(v) ? v : 0), 0)
    if (Math.abs(sum - 1) > 1e-6) {
      return '第 ' + (i + 1) + ' 行之和为 ' + fmt(sum, 4) + '，必须是 1（每行是概率向量）'
    }
  }
  return ''
}

/** 初始分布的合法性：非负、有限、总和为正 */
function initProblem(v: Vector): string {
  for (let i = 0; i < v.length; i++) {
    if (!Number.isFinite(v[i])) return '初始分布含有非有限数'
    if (v[i] < -1e-9 || v[i] > 1 + 1e-9) {
      return '初始分布第 ' + (i + 1) + ' 项 ' + fmt(v[i], 4) + ' 不在 [0,1] 内'
    }
  }
  const sum = v.reduce((acc, x) => acc + (Number.isFinite(x) ? x : 0), 0)
  if (sum <= 0) return '初始分布之和必须为正'
  return ''
}

/** 把非负分布归一化 */
function normalize(v: Vector): Vector {
  const sum = v.reduce((acc, x) => acc + (Number.isFinite(x) ? x : 0), 0)
  if (sum <= 0) return v.slice()
  return v.map((x) => (Number.isFinite(x) ? x / sum : 0))
}

/** 矩阵编码成 "a,b,c;d,e,f" */
function encodeMatrix(p: Matrix): string {
  return p
    .map((row) =>
      row.map((v) => (Number.isFinite(v) ? String(Math.round(v * 1e6) / 1e6) : 'NaN')).join(',')
    )
    .join(';')
}

/** 向量编码成 "1,0,0" */
function encodeVector(v: Vector): string {
  return v.map((x) => (Number.isFinite(x) ? String(Math.round(x * 1e6) / 1e6) : 'NaN')).join(',')
}

/** 解析矩阵，形状不对就返回 null */
function decodeMatrix(text: string): Matrix | null {
  const rows = text.split(';').map((row) => row.split(',').map((token) => Number(token.trim())))
  if (rows.length < 2 || rows.length > 3) return null
  if (rows.some((row) => row.length !== rows.length)) return null
  if (rows.some((row) => row.some((v) => !Number.isFinite(v)))) return null
  return rows
}

/** 解析向量，长度不对就返回 null */
function decodeVector(text: string): Vector | null {
  const parts = text.split(',').map((token) => Number(token.trim()))
  if (parts.length < 2 || parts.length > 3) return null
  if (parts.some((v) => !Number.isFinite(v))) return null
  return parts
}

/** 分享链接里的初值：逐项校验，坏链接回退到默认而不是把页面带进报错态 */
function buildBootstrap(shared: { m: number; P: string; d: string; n: number }): {
  states: StateCount
  matrix: Matrix
  init: Vector
  steps: number
} {
  const states: StateCount = shared.m === 2 ? 2 : 3
  const decoded = decodeMatrix(shared.P)
  const matrix =
    decoded && decoded.length === states && matrixProblem(decoded) === ''
      ? decoded
      : states === 2
        ? DEFAULT_MATRIX_2.map((row) => row.slice())
        : DEFAULT_MATRIX_3.map((row) => row.slice())
  const decodedInit = decodeVector(shared.d)
  const init =
    decodedInit && decodedInit.length === states && initProblem(decodedInit) === ''
      ? normalize(decodedInit)
      : states === 2
        ? DEFAULT_INIT_2.slice()
        : DEFAULT_INIT_3.slice()
  const steps = Math.round(Math.min(MAX_STEPS, Math.max(MIN_STEPS, shared.n)))
  return { states, matrix, init, steps }
}

export default function MarkovChain() {
  // 分享状态：转移矩阵、初始分布、状态数与最大步数编码进 URL。
  // 动画进度、播放状态、缩放与悬停都不进链接。
  const { initial: shared, publish: publishShare } = useShareState({
    m: 3,
    P: encodeMatrix(DEFAULT_MATRIX_3),
    d: encodeVector(DEFAULT_INIT_3),
    n: 20,
  })
  const [boot] = useState(() => buildBootstrap(shared))

  const [stateCount, setStateCount] = useState<StateCount>(boot.states)
  // 草稿矩阵与初始分布：正在编辑的内容
  const [draftMatrix, setDraftMatrix] = useState<Matrix>(boot.matrix)
  const [draftInit, setDraftInit] = useState<Vector>(boot.init)
  // 已应用的矩阵与初始分布：图上真正在用的（永远是合法的）
  const [appliedMatrix, setAppliedMatrix] = useState<Matrix>(boot.matrix)
  const [appliedInit, setAppliedInit] = useState<Vector>(boot.init)
  const [maxSteps, setMaxSteps] = useState(boot.steps)

  // 动画：progress 从 0 走到 1，对应步数从 0 走到 maxSteps；默认铺满
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(1)
  const progressRef = useRef(1)
  const [animationSpeed, setAnimationSpeed] = useState(1)
  const [distView, setDistView] = useState<ViewRange | null>(null)

  const matrixIssue = matrixProblem(draftMatrix)
  const initIssue = initProblem(draftInit)

  // 草稿合法才应用；不合法就保持上一个合法矩阵不动
  useEffect(() => {
    if (matrixIssue === '') setAppliedMatrix(draftMatrix.map((row) => row.slice()))
  }, [draftMatrix, matrixIssue])

  useEffect(() => {
    if (initIssue === '') setAppliedInit(normalize(draftInit))
  }, [draftInit, initIssue])

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      m: stateCount,
      P: encodeMatrix(appliedMatrix),
      d: encodeVector(appliedInit),
      n: maxSteps,
    })
  }, [stateCount, appliedMatrix, appliedInit, maxSteps, publishShare])

  // 换了矩阵或步数就回到自动定标
  useEffect(() => {
    setDistView(null)
  }, [appliedMatrix, appliedInit, maxSteps])

  // 逐步推进的动画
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
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }

  const resetAnimation = () => {
    setIsPlaying(false)
    progressRef.current = 1
    setProgress(1)
  }

  const seek = (value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }

  const m = appliedMatrix.length
  const colors = stateColors(m)

  // 分布演化：π(k) = π(0)·P^k
  const sequence = useMemo(
    () => distributionSequence(appliedMatrix, appliedInit, maxSteps),
    [appliedMatrix, appliedInit, maxSteps]
  )
  const step = Math.min(maxSteps, Math.max(0, Math.round(progress * maxSteps)))
  const current = sequence[step]

  // 链的结构与收敛性分析
  const analysis = useMemo(
    () => analyzeChain(appliedMatrix, appliedInit),
    [appliedMatrix, appliedInit]
  )

  // n 步转移矩阵 P^step
  const powerMatrix = useMemo(() => matPow(appliedMatrix, step), [appliedMatrix, step])

  // 读数里展示的 P^step 元素：从当前概率最大的状态出发，下一步最可能去向
  const dominant = current.indexOf(Math.max(...current))
  const nextRow = powerMatrix[dominant] ?? []
  const nextBest = nextRow.indexOf(Math.max(...nextRow, 0))
  const powerElement = nextRow[nextBest] ?? null

  // 默认视野：只框住关心的区域（分布图 y 轴贴着概率上沿，状态图只框节点）
  const defaultDistView = useMemo(() => {
    let peak = 0
    for (const dist of sequence) {
      for (const v of dist) peak = Math.max(peak, v)
    }
    return {
      x: [0, maxSteps] as [number, number],
      y: [0, Math.max(0.35, Math.min(1, peak * 1.15))] as [number, number],
    }
  }, [sequence, maxSteps])

  const defaultGraphView = useMemo(() => {
    const pos = nodePositions(m)
    const xs = pos.map((q) => q[0])
    const ys = pos.map((q) => q[1])
    return {
      x: [Math.min(...xs) - 0.62, Math.max(...xs) + 0.62] as [number, number],
      y: [Math.min(...ys) - 0.62, Math.max(...ys) + 0.62] as [number, number],
    }
  }, [m])

  // 状态转移图：边（带概率标注、线宽随概率变化）+ 节点（大小随当前概率）
  const graph = useMemo(() => {
    const data: Trace[] = []
    const annotations: Annotation[] = []
    const pos = nodePositions(m)
    const centroid = pos.reduce(
      (acc, q) => [acc[0] + q[0] / m, acc[1] + q[1] / m] as [number, number],
      [0, 0] as [number, number]
    )

    for (let i = 0; i < m; i++) {
      for (let j = 0; j < m; j++) {
        const p = appliedMatrix[i][j]
        if (!(p > EPS)) continue
        const color = colors[i]
        const width = 1 + 5 * p
        const a = pos[i]
        const b = pos[j]

        if (i === j) {
          // 自环：绕到节点外侧画一段圆弧
          const ox = a[0] - centroid[0]
          const oy = a[1] - centroid[1]
          const len = Math.hypot(ox, oy) || 1
          const theta = Math.atan2(oy / len, ox / len)
          const radius = 0.42
          const span = (70 * Math.PI) / 180
          const points: Array<[number, number]> = []
          for (let t = 0; t <= 24; t++) {
            const angle = theta - span + (2 * span * t) / 24
            points.push([a[0] + radius * Math.cos(angle), a[1] + radius * Math.sin(angle)])
          }
          data.push({
            x: points.map((q) => q[0]),
            y: points.map((q) => q[1]),
            type: 'scatter',
            mode: 'lines',
            line: { color, width },
            hoverinfo: 'skip',
            showlegend: false,
          })
          const tip = points[points.length - 1]
          const tangent = theta + span
          const tx = -Math.sin(tangent)
          const ty = Math.cos(tangent)
          const size = 0.13
          const base: [number, number] = [tip[0] - tx * size, tip[1] - ty * size]
          const nx = -ty
          const ny = tx
          data.push({
            x: [tip[0], base[0] + nx * size * 0.45, base[0] - nx * size * 0.45],
            y: [tip[1], base[1] + ny * size * 0.45, base[1] - ny * size * 0.45],
            type: 'scatter',
            mode: 'lines',
            fill: 'toself',
            fillcolor: color,
            line: { color, width: 0.5 },
            hoverinfo: 'skip',
            showlegend: false,
          })
          annotations.push({
            ...labelStyle(color),
            x: a[0] + (ox / len) * (radius + 0.2),
            y: a[1] + (oy / len) * (radius + 0.2),
            text: fmt(p),
            xanchor: 'center',
            yanchor: 'middle',
          })
          continue
        }

        // 普通转移：直线 + 箭头；双向转移用垂直方向错开
        const dx = b[0] - a[0]
        const dy = b[1] - a[1]
        const len = Math.hypot(dx, dy) || 1
        const ux = dx / len
        const uy = dy / len
        const px = -uy
        const py = ux
        const both = appliedMatrix[j][i] > EPS
        const offset = both ? 0.17 : 0
        const trim = 0.22
        const from: [number, number] = [
          a[0] + ux * trim + px * offset,
          a[1] + uy * trim + py * offset,
        ]
        const to: [number, number] = [
          b[0] - ux * trim + px * offset,
          b[1] - uy * trim + py * offset,
        ]
        data.push({
          x: [from[0], to[0]],
          y: [from[1], to[1]],
          type: 'scatter',
          mode: 'lines',
          line: { color, width },
          hoverinfo: 'skip',
          showlegend: false,
        })
        const size = 0.15
        const base: [number, number] = [to[0] - ux * size, to[1] - uy * size]
        data.push({
          x: [to[0], base[0] + px * size * 0.45, base[0] - px * size * 0.45],
          y: [to[1], base[1] + py * size * 0.45, base[1] - py * size * 0.45],
          type: 'scatter',
          mode: 'lines',
          fill: 'toself',
          fillcolor: color,
          line: { color, width: 0.5 },
          hoverinfo: 'skip',
          showlegend: false,
        })
        annotations.push({
          ...labelStyle(color),
          x: (from[0] + to[0]) / 2 + px * 0.17,
          y: (from[1] + to[1]) / 2 + py * 0.17,
          text: fmt(p),
          xanchor: 'center',
          yanchor: 'middle',
        })
      }
    }

    // 节点：圆点大小随当前步的概率，直观显示质量堆在哪里
    data.push({
      x: pos.map((q) => q[0]),
      y: pos.map((q) => q[1]),
      type: 'scatter',
      mode: 'markers+text',
      text: pos.map((_, i) => '状态 ' + (i + 1) + ' · π=' + fmt(current[i])),
      textposition: 'bottom center',
      textfont: { color: INK, size: 11 },
      marker: {
        size: pos.map((_, i) => 26 + 32 * current[i]),
        color: pos.map((_, i) => colors[i]),
        line: { color: PAPER_CARD, width: 2 },
      },
      hoverinfo: 'skip',
      showlegend: false,
    })

    return { data, annotations }
  }, [appliedMatrix, current, colors, m])

  // 分布演化图：每个状态一条曲线，当前步高亮
  const distData = useMemo(() => {
    const data: Trace[] = []
    const steps = sequence.map((_, i) => i)
    for (let i = 0; i < m; i++) {
      data.push({
        x: steps,
        y: sequence.map((dist) => dist[i]),
        type: 'scatter',
        mode: 'lines',
        line: { color: colors[i], width: 1.8 },
        hoverinfo: 'x+y',
        showlegend: false,
      })
      data.push({
        x: [step],
        y: [current[i]],
        type: 'scatter',
        mode: 'markers',
        marker: { color: colors[i], size: 11, line: { color: PAPER_CARD, width: 1.5 } },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }
    return data
  }, [sequence, current, colors, m, step])

  const distShapes = useMemo(() => {
    const shapes: Shape[] = [
      {
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: step,
        x1: step,
        y0: 0,
        y1: 1,
        line: { color: AZURITE, width: 1.5, dash: 'dot' },
      },
    ]
    if (analysis.stationary) {
      for (let i = 0; i < m; i++) {
        shapes.push({
          type: 'line',
          xref: 'x',
          yref: 'y',
          x0: 0,
          x1: maxSteps,
          y0: analysis.stationary[i],
          y1: analysis.stationary[i],
          line: { color: PURPLE, width: 1, dash: 'dot' },
        })
      }
    }
    if (analysis.limit) {
      const differs = !analysis.stationary || l1Distance(analysis.limit, analysis.stationary) > 1e-6
      if (differs) {
        for (let i = 0; i < m; i++) {
          shapes.push({
            type: 'line',
            xref: 'x',
            yref: 'y',
            x0: 0,
            x1: maxSteps,
            y0: analysis.limit[i],
            y1: analysis.limit[i],
            line: { color: GAMBOGE, width: 1, dash: 'dot' },
          })
        }
      }
    }
    return shapes
  }, [analysis, m, maxSteps, step])

  const graphLayout: Record<string, unknown> = {
    uirevision: 'markov-graph',
    title: { text: '状态转移图', font: { size: 13 } },
    margin: { t: 34, r: 12, b: 12, l: 12 },
    xaxis: axisWithView({ visible: false, fixedrange: true, zeroline: false }, defaultGraphView.x),
    yaxis: axisWithView({ visible: false, fixedrange: true, zeroline: false }, defaultGraphView.y),
    showlegend: false,
    hovermode: false,
    dragmode: false,
    autosize: true,
    annotations: graph.annotations,
  }

  const distLayout: Record<string, unknown> = {
    uirevision: 'markov-dist',
    title: { text: '分布随步数演化', font: { size: 13 } },
    margin: { t: 34, r: 20, b: 46, l: 56 },
    xaxis: axisWithView(
      { title: '步数 k', dtick: 1, zeroline: false, showspikes: false },
      distView?.x ?? defaultDistView.x
    ),
    yaxis: axisWithView(
      { title: '概率 πᵢ(k)', zeroline: true, showspikes: false },
      distView?.y ?? defaultDistView.y
    ),
    showlegend: false,
    hovermode: 'closest',
    dragmode: 'pan',
    autosize: true,
    shapes: distShapes,
  }

  // 读数条：把定义与结论写成当前状态的具体数值
  const renderReadout = () => {
    const distText = current.map((v) => fmt(v)).join(', ')
    const stationaryText = analysis.stationary
      ? '(' + analysis.stationary.map((v) => fmt(v)).join(', ') + ')'
      : '不可得（' + analysis.stationaryNote + '）'
    const limitText = analysis.limit
      ? '(' + analysis.limit.map((v) => fmt(v)).join(', ') + ')'
      : '不可得（分布不收敛）'
    return (
      <div className="viz-readout" aria-label="马尔可夫链实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前读数</span>
          <span className="viz-readout-formula">
            π(k+1) = π(k)P，π(k) = π(0)P^k（P^k 是 k 个 P 的矩阵连乘）
          </span>
        </div>
        <span className="viz-readout-side" style={{ color: AZURITE }}>
          当前步数
        </span>
        <span className="viz-readout-cell">
          k = <b>{step}</b> / {maxSteps}
        </span>
        <span className="viz-readout-side">当前分布</span>
        <span className="viz-readout-cell">
          π(k) = <b>({distText})</b>
        </span>
        <span className="viz-readout-side">P^k 元素</span>
        <span className="viz-readout-cell">
          (P^k)'
          {dominant + 1}→{nextBest + 1} ={' '}
          <b>{powerElement === null ? '不可得' : fmt(powerElement)}</b>
        </span>
        <span className="viz-readout-side">平稳分布 π*</span>
        <span className={'viz-readout-cell ' + (analysis.stationary ? 'ok' : 'bad')}>
          {stationaryText}
        </span>
        <span className="viz-readout-side">极限分布</span>
        <span className={'viz-readout-cell ' + (analysis.limit ? 'ok' : 'bad')}>{limitText}</span>
        <span className="viz-readout-side">分布变化量</span>
        <span className={'viz-readout-cell ' + (analysis.converged ? 'ok' : 'bad')}>
          Δ = <b>{fmt(analysis.delta)}</b> {analysis.converged ? '&lt;' : '≥'} {fmt(CONVERGE_TOL)}{' '}
          {analysis.converged ? '✓' : '✗'}
        </span>
        <span className="viz-readout-side">是否收敛</span>
        <span className={'viz-readout-cell ' + (analysis.converged ? 'ok' : 'bad')}>
          {analysis.converged ? '已收敛到极限分布 ✓' : '不收敛：分布持续振荡 ✗'}
        </span>
      </div>
    )
  }

  // 控制面板里的矩阵编辑
  const setCell = (i: number, j: number, raw: string) => {
    const value = raw.trim() === '' ? NaN : Number(raw)
    setDraftMatrix((prev) =>
      prev.map((row, r) => row.map((v, c) => (r === i && c === j ? value : v)))
    )
  }

  const setInitValue = (i: number, raw: string) => {
    const value = raw.trim() === '' ? NaN : Number(raw)
    setDraftInit((prev) => prev.map((v, idx) => (idx === i ? value : v)))
  }

  const applyPreset = (preset: Preset) => {
    setStateCount(preset.states)
    setDraftMatrix(preset.matrix.map((row) => row.slice()))
    setDraftInit(preset.init.slice())
    setIsPlaying(false)
    progressRef.current = 1
    setProgress(1)
  }

  const changeStateCount = (next: StateCount) => {
    setStateCount(next)
    setDraftMatrix(
      next === 2
        ? DEFAULT_MATRIX_2.map((row) => row.slice())
        : DEFAULT_MATRIX_3.map((row) => row.slice())
    )
    setDraftInit(next === 2 ? DEFAULT_INIT_2.slice() : DEFAULT_INIT_3.slice())
    setIsPlaying(false)
    progressRef.current = 1
    setProgress(1)
  }

  const activePresetId =
    PRESETS.find(
      (preset) =>
        encodeMatrix(preset.matrix) === encodeMatrix(draftMatrix) &&
        encodeVector(preset.init) === encodeVector(draftInit)
    )?.id ?? ''
  const rowSums = draftMatrix.map((row) =>
    row.reduce((acc, v) => acc + (Number.isFinite(v) ? v : 0), 0)
  )
  const initSum = draftInit.reduce((acc, v) => acc + (Number.isFinite(v) ? v : 0), 0)
  const initNormalized = normalize(draftInit)

  // 说明栏里的结论：全部由数据判断，不写死
  const notes: string[] = []
  if (matrixIssue !== '') {
    notes.push(
      '当前编辑的矩阵不合法（' +
        matrixIssue +
        '）。页面已拒绝应用，图中仍然是上一个合法矩阵：概率向量要求每个元素在 [0,1] 内且每行之和为 1。'
    )
  }
  if (initIssue !== '') {
    notes.push('当前编辑的初始分布不合法（' + initIssue + '），已拒绝应用，仍使用上一个合法初值。')
  }
  if (!analysis.irreducible) {
    notes.push(
      '这条链不是不可约的：状态被分成 ' +
        analysis.classes.length +
        ' 个互不通信的类（闭合类 ' +
        analysis.closedClasses +
        ' 个）。不可约是「有唯一平稳分布且分布收敛」的必要前提。'
    )
  }
  if (analysis.period !== null && analysis.period > 1) {
    notes.push(
      '周期 d = ' +
        analysis.period +
        '：分布沿周期振荡，没有极限分布。平稳分布 π* 依然存在，但 π(k) 不会趋向它——这是「有平稳分布却不收敛」的典型反例。'
    )
  }
  if (analysis.closedClasses > 1) {
    notes.push(
      '有 ' +
        analysis.closedClasses +
        ' 个闭合类：最终质量按吸收概率分配到各闭合类，因此极限分布依赖初始分布。'
    )
  }
  if (analysis.converged && analysis.stationary && analysis.distance !== null) {
    notes.push(
      '分布已稳定：末段相邻两步的 L1 变化量 Δ = ' +
        fmt(analysis.delta) +
        '，与平稳分布的距离 ‖π(k) − π*‖₁ = ' +
        fmt(analysis.distance) +
        '。'
    )
  }
  if (!analysis.converged) {
    notes.push(
      '在 ' +
        CONVERGE_HORIZON +
        ' 步内分布始终没有稳定（末段变化量 Δ = ' +
        fmt(analysis.delta) +
        '），因此极限分布不可得。'
    )
  }

  const statusText = (() => {
    if (matrixIssue !== '') return '矩阵不合法：' + matrixIssue + '（已拒绝应用）'
    if (!analysis.converged) {
      return analysis.period !== null && analysis.period > 1
        ? '周期链：周期 d = ' + analysis.period + '，分布不收敛'
        : '不收敛：分布变化量 Δ = ' + fmt(analysis.delta)
    }
    return '已收敛：π(k) → (' + analysis.limit!.map((v) => fmt(v)).join(', ') + ')'
  })()

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/probability"
        backLabel="返回概率论"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '概率论与数理统计', path: '/subject/probability' },
          { label: '马尔可夫链可视化' },
        ]}
        title="马尔可夫链（状态转移与分布演化）"
      />

      <VisualizationWorkspace
        visualizationTitle="马尔可夫链可视化"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="调整转移矩阵、初始分布与步数"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                >
                  {isPlaying ? '暂停' : '播放逐步动画'}
                </button>
                <button className="btn btn-secondary btn-sm" onClick={resetAnimation}>
                  重置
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
                </div>
                <div className="limit-scrub-control">
                  <label>步数进度</label>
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
              <div className="form-group">
                <label>状态个数</label>
                <select
                  value={stateCount}
                  onChange={(e) => changeStateCount(parseInt(e.target.value, 10) as StateCount)}
                >
                  <option value={2}>2 个状态</option>
                  <option value={3}>3 个状态</option>
                </select>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">转移矩阵 P</div>
              <p style={{ fontSize: '0.75rem', color: INK_3, margin: '0 0 var(--space-2)' }}>
                第 i 行第 j 列 = 从状态 i 一步走到状态 j 的概率；每行必须是概率向量（元素 ∈ [0,1]，
                行和 = 1）。
              </p>
              <div
                className="matrix-input-grid"
                style={{ gridTemplateColumns: 'repeat(' + m + ', 1fr)' }}
              >
                {draftMatrix.map((row, i) =>
                  row.map((value, j) => (
                    <input
                      key={i + '-' + j}
                      type="number"
                      step="0.05"
                      min="0"
                      max="1"
                      value={Number.isFinite(value) ? value : ''}
                      aria-label={'p' + (i + 1) + (j + 1)}
                      onChange={(e) => setCell(i, j, e.target.value)}
                    />
                  ))
                )}
              </div>
              <div
                style={{
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 2,
                  marginTop: 'var(--space-2)',
                }}
              >
                {rowSums.map((sum, i) => (
                  <span
                    key={i}
                    style={{
                      fontSize: '0.75rem',
                      color: Math.abs(sum - 1) <= 1e-6 ? MALACHITE : CINNABAR,
                      fontVariantNumeric: 'tabular-nums',
                    }}
                  >
                    第 {i + 1} 行之和 = {fmt(sum, 4)}
                    {Math.abs(sum - 1) <= 1e-6 ? ' ✓' : ' ✗'}
                  </span>
                ))}
              </div>
              {matrixIssue !== '' && (
                <p className="viz-note">
                  {matrixIssue}：已拒绝应用该矩阵，图上仍然是上一个合法矩阵（
                  {appliedMatrix.length} × {appliedMatrix.length}）。
                </p>
              )}
            </div>

            <div className="form-section">
              <div className="form-section-title">初始分布 π(0)</div>
              <div
                className="matrix-input-grid"
                style={{ gridTemplateColumns: 'repeat(' + m + ', 1fr)' }}
              >
                {draftInit.map((value, i) => (
                  <input
                    key={i}
                    type="number"
                    step="0.05"
                    min="0"
                    max="1"
                    value={Number.isFinite(value) ? value : ''}
                    aria-label={'pi0-' + (i + 1)}
                    onChange={(e) => setInitValue(i, e.target.value)}
                  />
                ))}
              </div>
              <div
                style={{
                  display: 'flex',
                  gap: 'var(--space-2)',
                  marginTop: 'var(--space-2)',
                  alignItems: 'center',
                }}
              >
                <span
                  style={{
                    fontSize: '0.75rem',
                    color: initIssue === '' ? MALACHITE : CINNABAR,
                    fontVariantNumeric: 'tabular-nums',
                  }}
                >
                  原始之和 {fmt(initSum, 4)}，归一化后 π(0) = (
                  {initNormalized.map((v) => fmt(v)).join(', ')})
                </span>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setDraftInit(draftInit.map(() => 1 / m))}
                >
                  均匀
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={() => setDraftInit(draftInit.map((_, i) => (i === 0 ? 1 : 0)))}
                >
                  集中在状态 1
                </button>
              </div>
              {initIssue !== '' && <p className="viz-note">{initIssue}：已拒绝应用该初始分布。</p>}
            </div>

            <div className="form-section">
              <div className="form-group">
                <label>最大步数</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min={MIN_STEPS}
                    max={MAX_STEPS}
                    step="1"
                    value={maxSteps}
                    onChange={(e) => setMaxSteps(parseInt(e.target.value, 10))}
                  />
                  <span className="slider-value">{maxSteps}</span>
                </div>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">预设示例</div>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    className={
                      'limit-example-chip ' + (activePresetId === preset.id ? 'active' : '')
                    }
                    onClick={() => applyPreset(preset)}
                    title={preset.desc}
                  >
                    <span className="limit-example-name">{preset.name}</span>
                    <span className="limit-example-desc">{preset.desc}</span>
                  </button>
                ))}
              </div>
            </div>
          </ControlPanel>
        }
        visualization={
          <VisualizationCard
            title="马尔可夫链可视化"
            subtitle={
              '转移矩阵 P（' +
              m +
              ' × ' +
              m +
              '）· 初始分布 π(0) · 第 ' +
              step +
              ' 步的分布 π(k) = π(0)P^k'
            }
            rightAction={
              <div className="limit-status-badge-wrapper">
                <span
                  className={
                    'limit-status-badge ' +
                    (matrixIssue === '' && analysis.converged ? 'success' : 'warning')
                  }
                >
                  {statusText}
                </span>
              </div>
            }
          >
            <div className="viz-stage">
              {renderReadout()}
              <div className="visualization-plot-wrapper">
                <div
                  style={{
                    display: 'flex',
                    gap: 'var(--space-2)',
                    width: '100%',
                    height: '100%',
                  }}
                >
                  <div style={{ position: 'relative', flex: '0 0 34%', minWidth: 0 }}>
                    <Plot
                      data={graph.data as unknown as PlotParams['data']}
                      layout={graphLayout as unknown as PlotParams['layout']}
                      config={{ responsive: true, scrollZoom: false, displayModeBar: false }}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                  <div style={{ position: 'relative', flex: '1 1 auto', minWidth: 0 }}>
                    <Plot
                      data={distData as unknown as PlotParams['data']}
                      layout={distLayout as unknown as PlotParams['layout']}
                      config={{ responsive: true, scrollZoom: true }}
                      onRelayout={(event: PlotRelayoutEvent) => {
                        const next = readViewRange(
                          event as unknown as Record<string, unknown>,
                          distView
                        )
                        if (next === 'reset') setDistView(null)
                        else if (next) setDistView(next)
                      }}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                </div>
              </div>
            </div>
          </VisualizationCard>
        }
        infoPanels={
          <>
            <CollapsibleSection title="核心公式" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>无记忆性</span>
                  <span>{'P(X_{k+1}=j | X_k=i) = p_ij'}</span>
                </div>
                <div className="info-item">
                  <span>n 步转移矩阵</span>
                  <span>P^n = P·P·…·P（n 个 P）</span>
                </div>
                <div className="info-item">
                  <span>分布递推</span>
                  <span>π(k+1) = π(k)P</span>
                </div>
                <div className="info-item">
                  <span>平稳分布</span>
                  <span>π* = π*P，且 Σπ*_i = 1</span>
                </div>
                <div className="info-item">
                  <span>收敛判据</span>
                  <span>Δ = ‖π(k+1) − π(k)‖₁ &lt; {fmt(CONVERGE_TOL)}</span>
                </div>
                <div className="info-item">
                  <span>当前 P^k 元素</span>
                  <span>
                    (P^k)'
                    {dominant + 1}→{nextBest + 1} ={' '}
                    {powerElement === null ? '不可得' : fmt(powerElement)}
                  </span>
                </div>
              </div>
              {notes.map((note, index) => (
                <p className="viz-note" key={index}>
                  {note}
                </p>
              ))}
            </CollapsibleSection>

            <CollapsibleSection title="链的结构判读" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>状态个数</span>
                  <span>{m}</span>
                </div>
                <div className="info-item">
                  <span>是否不可约</span>
                  <span>{analysis.irreducible ? '是（唯一平稳分布）' : '否'}</span>
                </div>
                <div className="info-item">
                  <span>闭合类个数</span>
                  <span>{analysis.closedClasses}</span>
                </div>
                <div className="info-item">
                  <span>周期 d</span>
                  <span>{analysis.period === null ? '不可得（非不可约链）' : analysis.period}</span>
                </div>
                <div className="info-item">
                  <span>状态性质</span>
                  <span>{analysis.kinds.join('；')}</span>
                </div>
                <div className="info-item">
                  <span>平稳分布 π*</span>
                  <span>
                    {analysis.stationary
                      ? '(' + analysis.stationary.map((v) => fmt(v)).join(', ') + ')'
                      : '不可得（' + analysis.stationaryNote + '）'}
                  </span>
                </div>
                <div className="info-item">
                  <span>极限分布</span>
                  <span>
                    {analysis.limit
                      ? '(' + analysis.limit.map((v) => fmt(v)).join(', ') + ')'
                      : '不可得（链不收敛）'}
                  </span>
                </div>
                <div className="info-item">
                  <span>与 π* 的距离</span>
                  <span>
                    {analysis.distance === null
                      ? '不可得'
                      : '‖π(k) − π*‖₁ = ' + fmt(analysis.distance)}
                  </span>
                </div>
              </div>
              <p className="viz-note">
                平稳分布用高斯消元解 π*P = π、Σπ*_i = 1 得到；零空间维数大于 1
                说明有多个闭合类，平稳分布不唯一，此时显示「不可得」。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                {colors.map((color, i) => (
                  <span key={i} style={{ color }}>
                    ●
                  </span>
                ))}{' '}
                状态 1 … 状态 {m}；圆点大小 = 当前步的概率 π(k)
                <br />
                <span style={{ color: INK_2 }}>→</span> 箭头：一步转移，线宽随概率 p_ij
                增大，箭头旁数字即 p_ij
                <br />
                <span style={{ color: AZURITE }}>┆</span> 竖直虚线：动画当前所在步数 k
                <br />
                <span style={{ color: PURPLE }}>┄</span> 点线：平稳分布 π*（唯一时才有）
                <br />
                <span style={{ color: GAMBOGE }}>┄</span> 点线：极限分布 π∞（与 π* 不同时才画）
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="预设与反例" defaultExpanded={false}>
              <p className="info-text">
                {PRESETS.map((preset) => (
                  <span key={preset.id}>
                    <b>{preset.name}</b>：{preset.desc}
                    <br />
                  </span>
                ))}
              </p>
              <p className="viz-note">
                「周期链」用来否定「有平稳分布就一定会收敛」；「吸收链」说明极限分布依赖初始分布；
                「非法输入」演示概率向量必须行和为 1，页面会明确提示并拒绝应用。
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
