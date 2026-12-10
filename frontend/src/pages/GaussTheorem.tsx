/**
 * 高斯散度定理（Divergence theorem）可视化
 *
 * 左场景：闭合曲面 S 上的通量 ∬_S F·n̂ dS（外法向可叠加显示，通量质点沿法向穿出并累加）
 * 右场景：区域 V 内散度的三重积分 ∭_V div F dV（按半径逐层填出并累加）
 *
 * 数值来源：
 *   - 球面 / 圆柱体 / 立方体：通量与三重积分取后端 /vector-field/gauss-theorem
 *   - 长方体（一般形状）、椭球面、退化平面：后端不支持，由页面本地确定性求积给出
 *   - 曲面网格、外法向、通量密度、散度取值范围、奇点判定：全部由页面本地计算
 */

import { useEffect, useMemo, useRef, useState } from 'react'
import type { Camera, Layout, PlotData, Scene, SceneAxis } from 'plotly.js'
import Plot from '../components/Plot'
import { vectorFieldApi, GaussSolidPreset, GaussTheoremData, SolidType } from '../services/api'
import PageHeader from '../components/PageHeader'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import CollapsibleSection from '../components/CollapsibleSection'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import {
  AZURITE,
  CINNABAR,
  GAMBOGE,
  INDIGO,
  INK,
  INK_2,
  INK_3,
  MALACHITE,
  PLOT_SERIF,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'

// ============ 常量 ============

/** 一轮铺开动画的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 9000

/** 判定「两式一致」的相对容差 */
const MATCH_TOLERANCE = 1e-3

/** 网格密度上限：三维重绘与体积分都随它变慢 */
const MAX_RESOLUTION = 40

/** 体积分网格上限（体积分是三维的，比曲面网格更贵） */
const MAX_VOLUME_RESOLUTION = 36

/** 曲面上每个方向分成的绘制块数（决定通量质点与法向箭头的疏密） */
const DRAWN_GRID = 14

/** 体积点云的绘制块数 */
const DRAWN_VOLUME_GRID = 9

/** 判定「区域内部有奇点」的场强倍率 */
const SINGULARITY_RATIO = 1e3

// ============ 类型 ============

type SolidKind = 'sphere' | 'cylinder' | 'box' | 'ellipsoid' | 'plane'
type Orientation = 'outward' | 'inward'
type Singularity = 'none' | 'blowup' | 'undefined'

/**
 * plotly 的 Data 类型只描述二维 trace，三维 trace 另有 scene / u / v / w 等字段，
 * 这里在 PlotData 基础上补齐本页用到的三维字段（不改运行时取值）。
 */
type Trace3D = Partial<PlotData> & {
  scene?: string
  u?: number[]
  v?: number[]
  w?: number[]
  color?: string
  sizemode?: 'scaled' | 'absolute'
  sizeref?: number
}

/** plotly 的 Camera 类型没有声明 uirevision，而本页用它锁住用户旋转之后的视角 */
type PageCamera = Partial<Camera> & { uirevision?: string }
type PageScene = Partial<Scene> & { camera?: PageCamera }
type PageLayout = Omit<Partial<Layout>, 'scene' | 'scene2'> & {
  scene?: PageScene
  scene2?: PageScene
}

interface GaussState {
  P: string
  Q: string
  R: string
  solidKind: SolidKind
  resolution: number
  radius: number
  height: number
  boxX: number
  boxY: number
  boxZ: number
  ellipsoidA: number
  ellipsoidB: number
  ellipsoidC: number
  planeRadius: number
  planeZ: number
  orientation: Orientation
  showSurface: boolean
  showNormals: boolean
  showParticles: boolean
  showVolume: boolean
}

interface SolidParams {
  radius: number
  height: number
  boxX: number
  boxY: number
  boxZ: number
  ellipsoidA: number
  ellipsoidB: number
  ellipsoidC: number
  planeRadius: number
  planeZ: number
}

const DEFAULT_STATE: GaussState = {
  P: 'x',
  Q: 'y',
  R: 'z',
  solidKind: 'sphere',
  resolution: 25,
  radius: 1,
  height: 2,
  boxX: 1,
  boxY: 1,
  boxZ: 1,
  ellipsoidA: 1,
  ellipsoidB: 0.8,
  ellipsoidC: 0.6,
  planeRadius: 1,
  planeZ: 0,
  orientation: 'outward',
  showSurface: true,
  showNormals: true,
  showParticles: true,
  showVolume: true,
}

// ============ 预设 ============

interface FieldPreset {
  id: string
  name: string
  description: string
  P: string
  Q: string
  R: string
}

const FIELD_PRESETS: FieldPreset[] = [
  {
    id: 'radial',
    name: '径向场 F=(x,y,z)',
    description: 'div F = 3，处处向外冒（源）',
    P: 'x',
    Q: 'y',
    R: 'z',
  },
  {
    id: 'constant',
    name: '恒定场 F=(1,1,1)',
    description: 'div F = 0，净通量为 0',
    P: '1',
    Q: '1',
    R: '1',
  },
  {
    id: 'rotation',
    name: '旋转场 F=(-y,x,0)',
    description: '无源场：div F ≡ 0，通量必为 0',
    P: '-y',
    Q: 'x',
    R: '0',
  },
  {
    id: 'source',
    name: '平面源场 F=(x,y,0)',
    description: 'div F = 2，只在 z 方向没有变化',
    P: 'x',
    Q: 'y',
    R: '0',
  },
  {
    id: 'vortex',
    name: '涡旋场 F=(-z,0,x)',
    description: 'div F = 1',
    P: '-z',
    Q: '0',
    R: 'x',
  },
  {
    id: 'inverse_square',
    name: '反平方场 F=r/r³',
    description: '原点在区域内部无定义：高斯公式不适用',
    P: 'x/(x**2+y**2+z**2)**1.5',
    Q: 'y/(x**2+y**2+z**2)**1.5',
    R: 'z/(x**2+y**2+z**2)**1.5',
  },
]

interface SolidPreset {
  id: string
  name: string
  description: string
  kind: SolidKind
}

const SOLID_PRESETS: SolidPreset[] = [
  { id: 'sphere', name: '球面', description: '半径 r 的球体', kind: 'sphere' },
  { id: 'cylinder', name: '圆柱面', description: '半径 r、高 h 的圆柱', kind: 'cylinder' },
  { id: 'box', name: '长方体', description: '半边长 a、b、c 的盒子', kind: 'box' },
  { id: 'ellipsoid', name: '椭球面', description: '半轴 a、b、c 的椭球', kind: 'ellipsoid' },
  { id: 'plane', name: '退化：平面', description: '一张圆盘，没有内部体积', kind: 'plane' },
]

interface Scenario {
  id: string
  name: string
  description: string
  patch: Partial<GaussState>
}

const SCENARIOS: Scenario[] = [
  {
    id: 'standard',
    name: '标准验证：球面 + 径向场',
    description: 'Φ = 4πr³，Ψ = 4πr³，两式应当相等',
    patch: { P: 'x', Q: 'y', R: 'z', solidKind: 'sphere', radius: 1, orientation: 'outward' },
  },
  {
    id: 'sourceless',
    name: '退化：无源场',
    description: 'div F ≡ 0 ⇒ 通量与体积分同时为 0',
    patch: { P: '-y', Q: 'x', R: '0', solidKind: 'sphere', radius: 1, orientation: 'outward' },
  },
  {
    id: 'singular',
    name: '反例：区域内部有奇点',
    description: 'F = r/r³ 在原点无定义，高斯公式不成立',
    patch: {
      P: 'x/(x**2+y**2+z**2)**1.5',
      Q: 'y/(x**2+y**2+z**2)**1.5',
      R: 'z/(x**2+y**2+z**2)**1.5',
      solidKind: 'sphere',
      radius: 1,
      orientation: 'outward',
    },
  },
  {
    id: 'inward',
    name: '退化：外法向取反',
    description: '通量整体变号，与三重积分不再相等',
    patch: { P: 'x', Q: 'y', R: 'z', solidKind: 'sphere', radius: 1, orientation: 'inward' },
  },
  {
    id: 'degenerate',
    name: '退化：曲面退化成平面',
    description: '没有内部体积，Ψ = 0 而 Φ ≠ 0',
    patch: { P: '0', Q: '0', R: '1', solidKind: 'plane', planeRadius: 1, planeZ: 0 },
  },
  {
    id: 'box',
    name: '长方体：F=(x,y,z)',
    description: 'Φ = Ψ = 3V，与形状无关只与体积有关',
    patch: {
      P: 'x',
      Q: 'y',
      R: 'z',
      solidKind: 'box',
      boxX: 1,
      boxY: 0.6,
      boxZ: 0.8,
      orientation: 'outward',
    },
  },
]

const SOLID_LABELS: Record<SolidKind, string> = {
  sphere: '球面',
  cylinder: '圆柱面',
  box: '长方体',
  ellipsoid: '椭球面',
  plane: '平面（退化）',
}

// ============ 颜色与格式化 ============

/** 由主题色派生带透明度的颜色（页面里不另写死一套 hex） */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** 算不出来的量显示「不可得」，不打叉也不写 0 */
function show(value: number | null | undefined, digits = 4): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '不可得'
  return fmt(value, digits)
}

// ============ 页面内的表达式解析（后端不支持的形状要靠它本地求值） ============

type EvalScope = { x: number; y: number; z: number }
type ExprNode = (scope: EvalScope) => number

const EXPR_FUNCTIONS: Record<string, (a: number, b: number) => number> = {
  sin: (a) => Math.sin(a),
  cos: (a) => Math.cos(a),
  tan: (a) => Math.tan(a),
  asin: (a) => Math.asin(a),
  acos: (a) => Math.acos(a),
  atan: (a) => Math.atan(a),
  sinh: (a) => Math.sinh(a),
  cosh: (a) => Math.cosh(a),
  tanh: (a) => Math.tanh(a),
  exp: (a) => Math.exp(a),
  log: (a) => Math.log(a),
  ln: (a) => Math.log(a),
  sqrt: (a) => Math.sqrt(a),
  cbrt: (a) => Math.cbrt(a),
  abs: (a) => Math.abs(a),
  sign: (a) => Math.sign(a),
  floor: (a) => Math.floor(a),
  ceil: (a) => Math.ceil(a),
  atan2: (a, b) => Math.atan2(a, b),
  pow: (a, b) => Math.pow(a, b),
  min: (a, b) => Math.min(a, b),
  max: (a, b) => Math.max(a, b),
}

interface ExprToken {
  kind: 'num' | 'ident' | 'op'
  value: string
}

function tokenizeExpression(source: string): ExprToken[] {
  const tokens: ExprToken[] = []
  let index = 0
  while (index < source.length) {
    const char = source[index]
    if (char === ' ' || char === '\t' || char === '\n') {
      index += 1
      continue
    }
    if (/[0-9.]/.test(char)) {
      let end = index
      while (end < source.length && /[0-9.]/.test(source[end])) end += 1
      const raw = source.slice(index, end)
      if (!Number.isFinite(Number(raw))) throw new Error(`数字「${raw}」无法识别`)
      tokens.push({ kind: 'num', value: raw })
      index = end
      continue
    }
    if (/[A-Za-z_]/.test(char)) {
      let end = index
      while (end < source.length && /[A-Za-z0-9_]/.test(source[end])) end += 1
      tokens.push({ kind: 'ident', value: source.slice(index, end) })
      index = end
      continue
    }
    if (char === '*' && source[index + 1] === '*') {
      tokens.push({ kind: 'op', value: '^' })
      index += 2
      continue
    }
    if ('+-*/^(),'.includes(char)) {
      tokens.push({ kind: 'op', value: char })
      index += 1
      continue
    }
    throw new Error(`无法识别的字符「${char}」`)
  }
  return tokens
}

/** 把表达式编译成一棵求值树；语法错误时抛出中文提示 */
function compileExpression(source: string): ExprNode {
  const trimmed = source.trim()
  if (!trimmed) throw new Error('表达式不能为空')
  const tokens = tokenizeExpression(trimmed)
  let position = 0

  const peek = (): ExprToken | undefined => tokens[position]
  const eat = (value: string) => {
    const token = tokens[position]
    if (!token || token.value !== value) throw new Error(`表达式缺少「${value}」`)
    position += 1
  }
  /** 省略乘号的情况：2x、2(x+1)、x y */
  const canStartImplicit = (token: ExprToken | undefined): boolean => {
    if (!token) return false
    if (token.kind === 'num') return true
    if (token.kind === 'op') return token.value === '('
    if (token.kind === 'ident') {
      const name = token.value.toLowerCase()
      return name !== 'pi' && name !== 'e'
    }
    return false
  }

  const parseExpression = (): ExprNode => {
    const left = parseTerm()
    const operator = peek()
    if (!operator || operator.kind !== 'op' || (operator.value !== '+' && operator.value !== '-')) {
      return left
    }
    position += 1
    const right = parseExpression()
    return operator.value === '+'
      ? (scope) => left(scope) + right(scope)
      : (scope) => left(scope) - right(scope)
  }

  const parseTerm = (): ExprNode => {
    const left = parseFactor()
    const operator = peek()
    if (operator && operator.kind === 'op' && (operator.value === '*' || operator.value === '/')) {
      position += 1
      const right = parseTerm()
      return operator.value === '*'
        ? (scope) => left(scope) * right(scope)
        : (scope) => left(scope) / right(scope)
    }
    if (canStartImplicit(operator)) {
      const right = parseTerm()
      return (scope) => left(scope) * right(scope)
    }
    return left
  }

  const parseFactor = (): ExprNode => {
    const base = parseUnary()
    const operator = peek()
    if (!operator || operator.kind !== 'op' || operator.value !== '^') return base
    position += 1
    const exponent = parseFactor()
    return (scope) => Math.pow(base(scope), exponent(scope))
  }

  const parseUnary = (): ExprNode => {
    const operator = peek()
    if (!operator || operator.kind !== 'op' || (operator.value !== '-' && operator.value !== '+')) {
      return parsePrimary()
    }
    position += 1
    const value = parseUnary()
    return operator.value === '-' ? (scope) => -value(scope) : value
  }

  const parsePrimary = (): ExprNode => {
    const token = peek()
    if (!token) throw new Error('表达式不完整')
    if (token.kind === 'num') {
      position += 1
      const value = Number(token.value)
      return () => value
    }
    if (token.kind === 'op' && token.value === '(') {
      position += 1
      const inner = parseExpression()
      eat(')')
      return inner
    }
    if (token.kind === 'ident') {
      position += 1
      const name = token.value
      const lowered = name.toLowerCase()
      const next = peek()
      if (next && next.kind === 'op' && next.value === '(') {
        position += 1
        const args: ExprNode[] = []
        const closing = peek()
        if (!closing || closing.value !== ')') {
          args.push(parseExpression())
          while (peek() && peek()?.kind === 'op' && peek()?.value === ',') {
            position += 1
            args.push(parseExpression())
          }
        }
        eat(')')
        const fn = EXPR_FUNCTIONS[lowered]
        if (!fn) throw new Error(`不支持的函数「${name}」`)
        const first = args[0]
        const second = args[1]
        if (!first) throw new Error(`函数「${name}」缺少参数`)
        return (scope) => fn(first(scope), second ? second(scope) : 0)
      }
      if (lowered === 'pi') return () => Math.PI
      if (lowered === 'e') return () => Math.E
      if (lowered === 'x') return (scope) => scope.x
      if (lowered === 'y') return (scope) => scope.y
      if (lowered === 'z') return (scope) => scope.z
      throw new Error(`未知的变量「${name}」`)
    }
    throw new Error('表达式无法解析')
  }

  const node = parseExpression()
  if (position !== tokens.length) throw new Error('表达式有多余的内容')
  return node
}

/** 表达式能否被本页的解析器编译：用来校验分享链接里的向量场写法 */
function isParsableExpression(source: string): boolean {
  try {
    compileExpression(source)
    return true
  } catch {
    return false
  }
}

// ============ 数值工具 ============

/** 一维采样点与梯形权重（端点半个步长） */
function axis(n: number, a: number, b: number): { values: number[]; weights: number[] } {
  const values: number[] = []
  const weights: number[] = []
  const h = (b - a) / Math.max(1, n - 1)
  for (let i = 0; i < n; i++) {
    values.push(a + i * h)
    weights.push(i === 0 || i === n - 1 ? h / 2 : h)
  }
  return { values, weights }
}

/** 中心差分求散度：∂P/∂x + ∂Q/∂y + ∂R/∂z */
function divergenceAt(
  fp: ExprNode,
  fq: ExprNode,
  fr: ExprNode,
  x: number,
  y: number,
  z: number,
  h: number
): number {
  const dPdx = (fp({ x: x + h, y, z }) - fp({ x: x - h, y, z })) / (2 * h)
  const dQdy = (fq({ x, y: y + h, z }) - fq({ x, y: y - h, z })) / (2 * h)
  const dRdz = (fr({ x, y, z: z + h }) - fr({ x, y, z: z - h })) / (2 * h)
  return dPdx + dQdy + dRdz
}

function fieldMagnitude(
  fp: ExprNode,
  fq: ExprNode,
  fr: ExprNode,
  x: number,
  y: number,
  z: number
): number {
  const p = fp({ x, y, z })
  const q = fq({ x, y, z })
  const r = fr({ x, y, z })
  return Math.hypot(p, q, r)
}

// ============ 闭合曲面的局部模型 ============

interface FaceSampler {
  name: string
  rows: number
  cols: number
  rowWeights: number[]
  colWeights: number[]
  /** 曲面上的点（网格） */
  grid: { x: number[][]; y: number[][]; z: number[][] }
  point: (i: number, j: number) => [number, number, number]
  /** 未定向的单位法向 */
  normal: (i: number, j: number) => [number, number, number]
  /** 面积元系数 */
  area: (i: number, j: number) => number
  /** 铺开顺序的键（0 → 1） */
  sweep: (i: number, j: number) => number
}

interface VolumeSampler {
  rows: number
  cols: number
  depth: number
  rowWeights: number[]
  colWeights: number[]
  depthWeights: number[]
  point: (i: number, j: number, k: number) => [number, number, number]
  /** 体积元的雅可比因子 */
  jacobian: (i: number, j: number, k: number) => number
  /** 归一化半径：中心 0，边界 1 */
  radius: (x: number, y: number, z: number) => number
}

interface DrawnCell {
  x: number
  y: number
  z: number
  nx: number
  ny: number
  nz: number
  /** 通量密度 F·n̂ */
  flux: number
  /** 该块对应的面积分权重 */
  weight: number
  /** 铺开顺序键 */
  key: number
  /** 铺开时刻（0 → 1） */
  release: number
}

interface DrawnVolumeSample {
  x: number
  y: number
  z: number
  /** 该块内的散度均值 */
  div: number
  /** 该块对应的体积权重 */
  weight: number
  /** 归一化半径（块内最大） */
  radius: number
}

interface LocalModel {
  faces: FaceSampler[]
  /** 本地求积得到的通量 */
  flux: number
  /** 本地求积得到的三重积分 */
  volumeIntegral: number
  /** 区域体积 */
  volume: number
  /** 区域内部散度的取值范围 */
  divergenceRange: [number, number] | null
  maxInteriorField: number
  maxBoundaryField: number
  singularity: Singularity
  cells: DrawnCell[]
  volumeSamples: DrawnVolumeSample[]
  scale: number
  bounds: { x: [number, number]; y: [number, number]; z: [number, number] }
}

function buildFaces(kind: SolidKind, p: SolidParams, n: number): FaceSampler[] {
  const makeGrid = (
    rows: number,
    cols: number,
    point: (i: number, j: number) => [number, number, number]
  ) => {
    const x: number[][] = []
    const y: number[][] = []
    const z: number[][] = []
    for (let i = 0; i < rows; i++) {
      const rowX: number[] = []
      const rowY: number[] = []
      const rowZ: number[] = []
      for (let j = 0; j < cols; j++) {
        const [px, py, pz] = point(i, j)
        rowX.push(px)
        rowY.push(py)
        rowZ.push(pz)
      }
      x.push(rowX)
      y.push(rowY)
      z.push(rowZ)
    }
    return { x, y, z }
  }

  if (kind === 'sphere' || kind === 'ellipsoid') {
    const a = kind === 'sphere' ? p.radius : p.ellipsoidA
    const b = kind === 'sphere' ? p.radius : p.ellipsoidB
    const c = kind === 'sphere' ? p.radius : p.ellipsoidC
    const u = axis(n, 0, Math.PI)
    const v = axis(n, 0, 2 * Math.PI)
    const point = (i: number, j: number): [number, number, number] => {
      const su = Math.sin(u.values[i])
      return [
        a * su * Math.cos(v.values[j]),
        b * su * Math.sin(v.values[j]),
        c * Math.cos(u.values[i]),
      ]
    }
    return [
      {
        name: kind === 'sphere' ? '球面' : '椭球面',
        rows: n,
        cols: n,
        rowWeights: u.weights,
        colWeights: v.weights,
        grid: makeGrid(n, n, point),
        point,
        normal: (i, j) => {
          const su = Math.sin(u.values[i])
          const cu = Math.cos(u.values[i])
          const cv = Math.cos(v.values[j])
          const sv = Math.sin(v.values[j])
          if (kind === 'sphere') return [su * cv, su * sv, cu]
          // 椭球面：法向 ∝ (x/a², y/b², z/c²)
          const nx = (a * su * cv) / (a * a)
          const ny = (b * su * sv) / (b * b)
          const nz = (c * cu) / (c * c)
          const norm = Math.hypot(nx, ny, nz) || 1
          return [nx / norm, ny / norm, nz / norm]
        },
        area: (i, j) => {
          if (kind === 'sphere') return p.radius * p.radius * Math.sin(u.values[i])
          // 椭球面：|r_u × r_v| = a·b·c·sin u·√((cos u cos v/a)² + (cos u sin v/b)² + (sin u/c)²)
          const cu = Math.cos(u.values[i])
          const su = Math.sin(u.values[i])
          const cv = Math.cos(v.values[j])
          const sv = Math.sin(v.values[j])
          const factor = Math.sqrt(
            (su * cv) ** 2 / (a * a) + (su * sv) ** 2 / (b * b) + (cu * cu) / (c * c)
          )
          return a * b * c * su * factor
        },
        sweep: (i) => i / Math.max(1, n - 1),
      },
    ]
  }

  if (kind === 'cylinder') {
    const h = p.height
    const sideZ = axis(n, -h / 2, h / 2)
    const sideU = axis(n, 0, 2 * Math.PI)
    const sidePoint = (i: number, j: number): [number, number, number] => [
      p.radius * Math.cos(sideU.values[i]),
      p.radius * Math.sin(sideU.values[i]),
      sideZ.values[j],
    ]
    const diskRho = axis(n, 0, p.radius)
    const diskTheta = axis(n, 0, 2 * Math.PI)
    const diskPoint =
      (top: boolean) =>
      (i: number, j: number): [number, number, number] => [
        diskRho.values[i] * Math.cos(diskTheta.values[j]),
        diskRho.values[i] * Math.sin(diskTheta.values[j]),
        top ? h / 2 : -h / 2,
      ]
    const topPoint = diskPoint(true)
    const bottomPoint = diskPoint(false)
    return [
      {
        name: '圆柱侧面',
        rows: n,
        cols: n,
        rowWeights: sideU.weights,
        colWeights: sideZ.weights,
        grid: makeGrid(n, n, sidePoint),
        point: sidePoint,
        normal: (i) => [Math.cos(sideU.values[i]), Math.sin(sideU.values[i]), 0],
        area: () => p.radius,
        sweep: (_i, j) => 0.1 + 0.8 * (j / Math.max(1, n - 1)),
      },
      {
        name: '顶面',
        rows: n,
        cols: n,
        rowWeights: diskRho.weights,
        colWeights: diskTheta.weights,
        grid: makeGrid(n, n, topPoint),
        point: topPoint,
        normal: () => [0, 0, 1],
        area: (i) => diskRho.values[i],
        sweep: () => 1,
      },
      {
        name: '底面',
        rows: n,
        cols: n,
        rowWeights: diskRho.weights,
        colWeights: diskTheta.weights,
        grid: makeGrid(n, n, bottomPoint),
        point: bottomPoint,
        normal: () => [0, 0, -1],
        area: (i) => diskRho.values[i],
        sweep: () => 0,
      },
    ]
  }

  if (kind === 'box') {
    const faces: FaceSampler[] = []
    const specs: Array<{
      name: string
      fixed: (u: number, v: number) => [number, number, number]
      normal: [number, number, number]
      uRange: [number, number]
      vRange: [number, number]
    }> = [
      {
        name: '面 x = +a',
        fixed: (u, v) => [p.boxX, u, v],
        normal: [1, 0, 0],
        uRange: [-p.boxY, p.boxY],
        vRange: [-p.boxZ, p.boxZ],
      },
      {
        name: '面 x = −a',
        fixed: (u, v) => [-p.boxX, u, v],
        normal: [-1, 0, 0],
        uRange: [-p.boxY, p.boxY],
        vRange: [-p.boxZ, p.boxZ],
      },
      {
        name: '面 y = +b',
        fixed: (u, v) => [u, p.boxY, v],
        normal: [0, 1, 0],
        uRange: [-p.boxX, p.boxX],
        vRange: [-p.boxZ, p.boxZ],
      },
      {
        name: '面 y = −b',
        fixed: (u, v) => [u, -p.boxY, v],
        normal: [0, -1, 0],
        uRange: [-p.boxX, p.boxX],
        vRange: [-p.boxZ, p.boxZ],
      },
      {
        name: '面 z = +c',
        fixed: (u, v) => [u, v, p.boxZ],
        normal: [0, 0, 1],
        uRange: [-p.boxX, p.boxX],
        vRange: [-p.boxY, p.boxY],
      },
      {
        name: '面 z = −c',
        fixed: (u, v) => [u, v, -p.boxZ],
        normal: [0, 0, -1],
        uRange: [-p.boxX, p.boxX],
        vRange: [-p.boxY, p.boxY],
      },
    ]
    specs.forEach((spec, index) => {
      const u = axis(n, spec.uRange[0], spec.uRange[1])
      const v = axis(n, spec.vRange[0], spec.vRange[1])
      const point = (i: number, j: number): [number, number, number] =>
        spec.fixed(u.values[i], v.values[j])
      faces.push({
        name: spec.name,
        rows: n,
        cols: n,
        rowWeights: u.weights,
        colWeights: v.weights,
        grid: makeGrid(n, n, point),
        point,
        normal: () => spec.normal,
        area: () => 1,
        sweep: (i) => (index + i / Math.max(1, n - 1)) / specs.length,
      })
    })
    return faces
  }

  // 退化：一张平面圆盘
  const rho = axis(n, 0, p.planeRadius)
  const theta = axis(n, 0, 2 * Math.PI)
  const point = (i: number, j: number): [number, number, number] => [
    rho.values[i] * Math.cos(theta.values[j]),
    rho.values[i] * Math.sin(theta.values[j]),
    p.planeZ,
  ]
  return [
    {
      name: '平面圆盘',
      rows: n,
      cols: n,
      rowWeights: rho.weights,
      colWeights: theta.weights,
      grid: makeGrid(n, n, point),
      point,
      normal: () => [0, 0, 1],
      area: (i) => rho.values[i],
      sweep: (i) => rho.values[i] / Math.max(1e-9, p.planeRadius),
    },
  ]
}

function buildVolumeSampler(kind: SolidKind, p: SolidParams, m: number): VolumeSampler | null {
  if (kind === 'plane') return null

  if (kind === 'sphere' || kind === 'ellipsoid') {
    const a = kind === 'sphere' ? p.radius : p.ellipsoidA
    const b = kind === 'sphere' ? p.radius : p.ellipsoidB
    const c = kind === 'sphere' ? p.radius : p.ellipsoidC
    const rho = axis(m, 0, 1)
    const phi = axis(m, 0, Math.PI)
    const theta = axis(m, 0, 2 * Math.PI)
    return {
      rows: m,
      cols: m,
      depth: m,
      rowWeights: rho.weights,
      colWeights: phi.weights,
      depthWeights: theta.weights,
      point: (i, j, k) => {
        const s = rho.values[i]
        return [
          a * s * Math.sin(phi.values[j]) * Math.cos(theta.values[k]),
          b * s * Math.sin(phi.values[j]) * Math.sin(theta.values[k]),
          c * s * Math.cos(phi.values[j]),
        ]
      },
      jacobian: (i, j) => {
        const s = rho.values[i]
        // 由单位球按 (a, b, c) 仿射伸缩得到，体积元的雅可比带 a·b·c
        return a * b * c * s * s * Math.sin(phi.values[j])
      },
      radius: (x, y, z) => Math.sqrt((x / a) ** 2 + (y / b) ** 2 + (z / c) ** 2),
    }
  }

  if (kind === 'cylinder') {
    const rho = axis(m, 0, p.radius)
    const theta = axis(m, 0, 2 * Math.PI)
    const zAxis = axis(m, -p.height / 2, p.height / 2)
    return {
      rows: m,
      cols: m,
      depth: m,
      rowWeights: rho.weights,
      colWeights: theta.weights,
      depthWeights: zAxis.weights,
      point: (i, j, k) => [
        rho.values[i] * Math.cos(theta.values[j]),
        rho.values[i] * Math.sin(theta.values[j]),
        zAxis.values[k],
      ],
      jacobian: (i) => rho.values[i],
      radius: (x, _y, z) =>
        Math.min(1, Math.sqrt((x / p.radius) ** 2 + (z / (p.height / 2)) ** 2) / Math.SQRT2),
    }
  }

  // 长方体
  const xAxis = axis(m, -p.boxX, p.boxX)
  const yAxis = axis(m, -p.boxY, p.boxY)
  const zAxis = axis(m, -p.boxZ, p.boxZ)
  return {
    rows: m,
    cols: m,
    depth: m,
    rowWeights: xAxis.weights,
    colWeights: yAxis.weights,
    depthWeights: zAxis.weights,
    point: (i, j, k) => [xAxis.values[i], yAxis.values[j], zAxis.values[k]],
    jacobian: () => 1,
    radius: (x, y, z) => Math.max(Math.abs(x) / p.boxX, Math.abs(y) / p.boxY, Math.abs(z) / p.boxZ),
  }
}

/** 区域体积（解析值，用于说明栏） */
function regionVolume(kind: SolidKind, p: SolidParams): number {
  if (kind === 'sphere') return (4 / 3) * Math.PI * p.radius ** 3
  if (kind === 'cylinder') return Math.PI * p.radius * p.radius * p.height
  if (kind === 'box') return 8 * p.boxX * p.boxY * p.boxZ
  if (kind === 'ellipsoid') return (4 / 3) * Math.PI * p.ellipsoidA * p.ellipsoidB * p.ellipsoidC
  return 0
}

/** 点是否在区域内部（用于奇点探针） */
function isInside(kind: SolidKind, p: SolidParams, x: number, y: number, z: number): boolean {
  if (kind === 'sphere') return x * x + y * y + z * z <= p.radius * p.radius + 1e-12
  if (kind === 'ellipsoid') {
    return (x / p.ellipsoidA) ** 2 + (y / p.ellipsoidB) ** 2 + (z / p.ellipsoidC) ** 2 <= 1 + 1e-12
  }
  if (kind === 'cylinder') {
    return x * x + y * y <= p.radius * p.radius + 1e-12 && Math.abs(z) <= p.height / 2 + 1e-12
  }
  if (kind === 'box') {
    return (
      Math.abs(x) <= p.boxX + 1e-12 &&
      Math.abs(y) <= p.boxY + 1e-12 &&
      Math.abs(z) <= p.boxZ + 1e-12
    )
  }
  return Math.abs(z - p.planeZ) <= 1e-12 && x * x + y * y <= p.planeRadius * p.planeRadius + 1e-12
}

/** 页面本地的确定性求积：曲面积分 + 三重积分 + 散度范围 + 奇点判定 */
function buildLocalModel(
  kind: SolidKind,
  params: SolidParams,
  resolution: number,
  orientation: Orientation,
  fp: ExprNode,
  fq: ExprNode,
  fr: ExprNode
): LocalModel {
  const n = Math.max(8, Math.min(Math.round(resolution), MAX_RESOLUTION))
  const sign = orientation === 'inward' ? -1 : 1
  const faces = buildFaces(kind, params, n)
  const cells: DrawnCell[] = []
  let maxBoundaryField = 0

  for (const face of faces) {
    const stride = Math.max(1, Math.ceil(n / DRAWN_GRID))
    for (let bi = 0; bi * stride < face.rows; bi++) {
      for (let bj = 0; bj * stride < face.cols; bj++) {
        let sumW = 0
        let sumWX = 0
        let sumWY = 0
        let sumWZ = 0
        let sumNX = 0
        let sumNY = 0
        let sumNZ = 0
        let sumFW = 0
        let sumKey = 0
        const iEnd = Math.min((bi + 1) * stride, face.rows)
        const jEnd = Math.min((bj + 1) * stride, face.cols)
        for (let i = bi * stride; i < iEnd; i++) {
          for (let j = bj * stride; j < jEnd; j++) {
            const w = face.rowWeights[i] * face.colWeights[j] * face.area(i, j)
            if (!(w > 0)) continue
            const [px, py, pz] = face.point(i, j)
            const [nx0, ny0, nz0] = face.normal(i, j)
            const nx = sign * nx0
            const ny = sign * ny0
            const nz = sign * nz0
            const p = fp({ x: px, y: py, z: pz })
            const q = fq({ x: px, y: py, z: pz })
            const r = fr({ x: px, y: py, z: pz })
            const magnitude = Math.hypot(p, q, r)
            if (Number.isFinite(magnitude)) maxBoundaryField = Math.max(maxBoundaryField, magnitude)
            const density = p * nx + q * ny + r * nz
            sumW += w
            sumWX += w * px
            sumWY += w * py
            sumWZ += w * pz
            sumNX += w * nx
            sumNY += w * ny
            sumNZ += w * nz
            sumFW += w * (Number.isFinite(density) ? density : 0)
            sumKey += w * face.sweep(i, j)
          }
        }
        if (!(sumW > 0)) continue
        const norm = Math.hypot(sumNX / sumW, sumNY / sumW, sumNZ / sumW) || 1
        cells.push({
          x: sumWX / sumW,
          y: sumWY / sumW,
          z: sumWZ / sumW,
          nx: sumNX / sumW / norm,
          ny: sumNY / sumW / norm,
          nz: sumNZ / sumW / norm,
          flux: sumFW / sumW,
          weight: sumW,
          key: sumKey / sumW,
          release: 0,
        })
      }
    }
  }

  // 铺开顺序：按 sweep 键排序后依次释放
  const ordered = [...cells].sort((a, b) => a.key - b.key)
  ordered.forEach((cell, index) => {
    cell.release = ordered.length > 1 ? index / (ordered.length - 1) : 0
  })

  const flux = cells.reduce((total, cell) => total + cell.flux * cell.weight, 0)

  // 体积积分
  const volume = buildVolumeSampler(kind, params, Math.max(8, Math.min(n, MAX_VOLUME_RESOLUTION)))
  const samples: DrawnVolumeSample[] = []
  let volumeIntegral = 0
  let divergenceMin = Number.POSITIVE_INFINITY
  let divergenceMax = Number.NEGATIVE_INFINITY
  let maxInteriorField = 0
  let hasNonFinite = false

  if (volume) {
    const m = volume.rows
    const h = 1e-4 * Math.max(1, Math.max(params.radius, params.boxX, params.ellipsoidA))
    const stride = Math.max(1, Math.ceil(m / DRAWN_VOLUME_GRID))
    for (let bi = 0; bi * stride < volume.rows; bi++) {
      for (let bj = 0; bj * stride < volume.cols; bj++) {
        for (let bk = 0; bk * stride < volume.depth; bk++) {
          let sumW = 0
          let sumWX = 0
          let sumWY = 0
          let sumWZ = 0
          let sumDivW = 0
          let maxRadius = 0
          const iEnd = Math.min((bi + 1) * stride, volume.rows)
          const jEnd = Math.min((bj + 1) * stride, volume.cols)
          const kEnd = Math.min((bk + 1) * stride, volume.depth)
          for (let i = bi * stride; i < iEnd; i++) {
            for (let j = bj * stride; j < jEnd; j++) {
              for (let k = bk * stride; k < kEnd; k++) {
                const w =
                  volume.rowWeights[i] *
                  volume.colWeights[j] *
                  volume.depthWeights[k] *
                  volume.jacobian(i, j, k)
                if (!(w > 0)) continue
                const [x, y, z] = volume.point(i, j, k)
                const div = divergenceAt(fp, fq, fr, x, y, z, h)
                const magnitude = fieldMagnitude(fp, fq, fr, x, y, z)
                if (!Number.isFinite(div) || !Number.isFinite(magnitude)) hasNonFinite = true
                if (Number.isFinite(div)) {
                  divergenceMin = Math.min(divergenceMin, div)
                  divergenceMax = Math.max(divergenceMax, div)
                }
                if (Number.isFinite(magnitude))
                  maxInteriorField = Math.max(maxInteriorField, magnitude)
                sumW += w
                sumWX += w * x
                sumWY += w * y
                sumWZ += w * z
                sumDivW += w * (Number.isFinite(div) ? div : 0)
                maxRadius = Math.max(maxRadius, volume.radius(x, y, z))
              }
            }
          }
          if (!(sumW > 0)) continue
          samples.push({
            x: sumWX / sumW,
            y: sumWY / sumW,
            z: sumWZ / sumW,
            div: sumDivW / sumW,
            weight: sumW,
            radius: Math.min(1, maxRadius),
          })
        }
      }
    }
    volumeIntegral = samples.reduce((total, sample) => total + sample.div * sample.weight, 0)
  }

  // 奇点探针：原点附近若场无定义或发散，则区域内部存在奇点
  let singularity: Singularity = 'none'
  const probes: Array<[number, number, number]> = [[0, 0, 0]]
  for (const delta of [1e-3, 1e-5]) {
    probes.push(
      [delta, 0, 0],
      [-delta, 0, 0],
      [0, delta, 0],
      [0, -delta, 0],
      [0, 0, delta],
      [0, 0, -delta]
    )
  }
  for (const [px, py, pz] of probes) {
    if (!isInside(kind, params, px, py, pz)) continue
    const p = fp({ x: px, y: py, z: pz })
    const q = fq({ x: px, y: py, z: pz })
    const r = fr({ x: px, y: py, z: pz })
    if (!Number.isFinite(p) || !Number.isFinite(q) || !Number.isFinite(r)) {
      singularity = 'undefined'
      break
    }
    const magnitude = Math.hypot(p, q, r)
    if (
      maxBoundaryField > 1e-9 &&
      magnitude > SINGULARITY_RATIO * maxBoundaryField &&
      singularity === 'none'
    ) {
      singularity = 'blowup'
    }
  }
  if (singularity === 'none' && hasNonFinite) singularity = 'undefined'
  if (
    singularity === 'none' &&
    maxBoundaryField > 1e-9 &&
    maxInteriorField > SINGULARITY_RATIO * maxBoundaryField
  ) {
    singularity = 'blowup'
  }

  // 视野：只框住关心区域
  let minX = Number.POSITIVE_INFINITY
  let maxX = Number.NEGATIVE_INFINITY
  let minY = Number.POSITIVE_INFINITY
  let maxY = Number.NEGATIVE_INFINITY
  let minZ = Number.POSITIVE_INFINITY
  let maxZ = Number.NEGATIVE_INFINITY
  for (const cell of cells) {
    minX = Math.min(minX, cell.x)
    maxX = Math.max(maxX, cell.x)
    minY = Math.min(minY, cell.y)
    maxY = Math.max(maxY, cell.y)
    minZ = Math.min(minZ, cell.z)
    maxZ = Math.max(maxZ, cell.z)
  }
  for (const sample of samples) {
    minX = Math.min(minX, sample.x)
    maxX = Math.max(maxX, sample.x)
    minY = Math.min(minY, sample.y)
    maxY = Math.max(maxY, sample.y)
    minZ = Math.min(minZ, sample.z)
    maxZ = Math.max(maxZ, sample.z)
  }
  if (!Number.isFinite(minX)) {
    minX = -1
    maxX = 1
    minY = -1
    maxY = 1
    minZ = -1
    maxZ = 1
  }
  const pad = Math.max((maxX - minX) * 0.12, (maxY - minY) * 0.12, (maxZ - minZ) * 0.12, 0.08)
  const scale = Math.max(maxX - minX, maxY - minY, maxZ - minZ, 0.2)

  return {
    faces,
    flux,
    volumeIntegral,
    volume: regionVolume(kind, params),
    divergenceRange:
      Number.isFinite(divergenceMin) && Number.isFinite(divergenceMax)
        ? [divergenceMin, divergenceMax]
        : null,
    maxInteriorField,
    maxBoundaryField,
    singularity,
    cells,
    volumeSamples: samples,
    scale,
    bounds: {
      x: [minX - pad, maxX + pad],
      y: [minY - pad, maxY + pad],
      z: [minZ - pad, maxZ + pad],
    },
  }
}

// ============ 后端支持范围 ============

interface BackendSpec {
  solid_type: SolidType
  solid_params: Record<string, number>
  label: string
}

/** 后端只支持球体、圆柱体与立方体；其余形状由页面本地求积 */
function backendSpecFor(kind: SolidKind, params: SolidParams): BackendSpec | null {
  if (kind === 'sphere') {
    return { solid_type: 'sphere', solid_params: { r: params.radius }, label: '球体' }
  }
  if (kind === 'cylinder') {
    return {
      solid_type: 'cylinder',
      solid_params: { r: params.radius, h: params.height },
      label: '圆柱体',
    }
  }
  if (kind === 'box') {
    const same =
      Math.abs(params.boxX - params.boxY) < 1e-9 && Math.abs(params.boxY - params.boxZ) < 1e-9
    if (same) {
      return { solid_type: 'cube', solid_params: { half: params.boxX }, label: '立方体' }
    }
  }
  return null
}

// ============ 主组件 ============

export default function GaussTheorem() {
  // 分享状态：三个分量表达式、立体类型、立体半径与网格密度编码进 URL，
  // 复制链接即可复现这张图。只分享可编辑的 state：applied 照页面自己的防抖自动跟上，
  // 计算逻辑不受影响。
  const { initial: shared, publish: publishShare } = useShareState({
    p: DEFAULT_STATE.P,
    q: DEFAULT_STATE.Q,
    r: DEFAULT_STATE.R,
    solid: DEFAULT_STATE.solidKind,
    rad: DEFAULT_STATE.radius,
    res: DEFAULT_STATE.resolution,
  })
  const SHARED_SOLIDS: SolidKind[] = ['sphere', 'cylinder', 'box', 'ellipsoid', 'plane']
  const sharedSolid = (SHARED_SOLIDS as string[]).includes(shared.solid)
    ? (shared.solid as SolidKind)
    : DEFAULT_STATE.solidKind
  const sharedState: GaussState = {
    ...DEFAULT_STATE,
    P: isParsableExpression(shared.p) ? shared.p : DEFAULT_STATE.P,
    Q: isParsableExpression(shared.q) ? shared.q : DEFAULT_STATE.Q,
    R: isParsableExpression(shared.r) ? shared.r : DEFAULT_STATE.R,
    solidKind: sharedSolid,
    // 半径上限随立体类型走：球面 3、圆柱 2
    radius: Math.min(sharedSolid === 'cylinder' ? 2 : 3, Math.max(0.1, shared.rad)),
    resolution: Math.round(Math.min(MAX_RESOLUTION, Math.max(10, shared.res))),
  }
  const [state, setState] = useState<GaussState>(sharedState)
  const [applied, setApplied] = useState<GaussState>(sharedState)
  const [local, setLocal] = useState<LocalModel | null>(null)
  const [localError, setLocalError] = useState<string | null>(null)
  const [backend, setBackend] = useState<GaussTheoremData | null>(null)
  const [backendError, setBackendError] = useState<string | null>(null)
  const [divergenceExpression, setDivergenceExpression] = useState<string | null>(null)
  const [presets, setPresets] = useState<GaussSolidPreset[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [convergence, setConvergence] = useState<{ flux: number; volume: number } | null>(null)

  // 动画状态
  // 默认铺满：打开页面就看到全部通量质点与散度分布，按「播放」才从头演示
  const [progress, setProgress] = useState(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      p: state.P,
      q: state.Q,
      r: state.R,
      solid: state.solidKind,
      rad: state.radius,
      res: state.resolution,
    })
  }, [state, publishShare])

  // 输入停顿后再计算，避免每敲一个字就重算
  useEffect(() => {
    const timer = window.setTimeout(() => setApplied(state), 350)
    return () => window.clearTimeout(timer)
  }, [state])

  // 后端预设立体
  useEffect(() => {
    let cancelled = false
    const fetchPresets = async () => {
      try {
        const response = await vectorFieldApi.getGaussPresets()
        if (!cancelled && response.success && response.solids) setPresets(response.solids)
      } catch {
        if (!cancelled) setPresets(null)
      }
    }
    fetchPresets()
    return () => {
      cancelled = true
    }
  }, [])

  // 重新计算：本地求积 + 后端校验
  useEffect(() => {
    let cancelled = false
    setLoading(true)

    const run = async () => {
      let fp: ExprNode
      let fq: ExprNode
      let fr: ExprNode
      try {
        fp = compileExpression(applied.P)
        fq = compileExpression(applied.Q)
        fr = compileExpression(applied.R)
      } catch (error) {
        if (!cancelled) {
          setLocal(null)
          setConvergence(null)
          setBackend(null)
          setLocalError(
            `表达式无法解析：${(error as Error).message}。请只使用 x、y、z 与常见函数，乘法写成 * ，幂写成 ** 。`
          )
          setLoading(false)
        }
        return
      }

      // 先让界面画出「计算中」，再做重活
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      if (cancelled) return

      const params: SolidParams = {
        radius: applied.radius,
        height: applied.height,
        boxX: applied.boxX,
        boxY: applied.boxY,
        boxZ: applied.boxZ,
        ellipsoidA: applied.ellipsoidA,
        ellipsoidB: applied.ellipsoidB,
        ellipsoidC: applied.ellipsoidC,
        planeRadius: applied.planeRadius,
        planeZ: applied.planeZ,
      }

      const model = buildLocalModel(
        applied.solidKind,
        params,
        applied.resolution,
        applied.orientation,
        fp,
        fq,
        fr
      )
      const coarse = buildLocalModel(
        applied.solidKind,
        params,
        Math.max(8, Math.floor(applied.resolution / 2)),
        applied.orientation,
        fp,
        fq,
        fr
      )

      // 后端：只有后端支持的形状才请求
      const spec = backendSpecFor(applied.solidKind, params)
      let backendData: GaussTheoremData | null = null
      let backendMessage: string | null = null
      if (spec) {
        try {
          const response = await vectorFieldApi.gaussTheorem({
            P: applied.P,
            Q: applied.Q,
            R: applied.R,
            solid_type: spec.solid_type,
            solid_params: spec.solid_params,
            resolution: applied.resolution,
          })
          if (response.success) backendData = response
          else backendMessage = response.error || '后端计算失败'
        } catch {
          backendMessage = '无法连接到服务器'
        }
      }

      // 后端给出的散度表达式（与立体无关，任何场都能取）
      let expression: string | null = null
      try {
        const response = await vectorFieldApi.curlDivergence3d({
          P: applied.P,
          Q: applied.Q,
          R: applied.R,
        })
        if (response.success) expression = response.divergence.expression
      } catch {
        expression = null
      }

      if (cancelled) return
      setLocal(model)
      setLocalError(null)
      setBackend(backendData)
      setBackendError(backendMessage)
      setDivergenceExpression(expression)
      setConvergence({
        flux: Math.abs(coarse.flux - model.flux) / (Math.abs(model.flux) + 1e-12),
        volume:
          Math.abs(coarse.volumeIntegral - model.volumeIntegral) /
          (Math.abs(model.volumeIntegral) + 1e-12),
      })
      setLoading(false)
    }

    run()
    return () => {
      cancelled = true
    }
  }, [applied])

  // 数据变化时回到「铺满」状态，让新场景直接完整呈现；按播放才从头演示
  useEffect(() => {
    progressRef.current = 1
    setProgress(1)
    setIsPlaying(false)
  }, [local])

  // 动画：requestAnimationFrame 推进进度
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

  const handleStateChange = <K extends keyof GaussState>(key: K, value: GaussState[K]) => {
    setState((prev) => ({ ...prev, [key]: value }))
  }

  const applyField = (preset: FieldPreset) => {
    setState((prev) => ({ ...prev, P: preset.P, Q: preset.Q, R: preset.R }))
  }

  const applySolidKind = (kind: SolidKind) => {
    setState((prev) => ({ ...prev, solidKind: kind }))
  }

  const applyBackendSolid = (preset: GaussSolidPreset) => {
    setState((prev) => {
      const next = { ...prev }
      if (preset.type === 'sphere') {
        next.solidKind = 'sphere'
        next.radius = preset.params.r ?? 1
      } else if (preset.type === 'cube') {
        next.solidKind = 'box'
        const half = preset.params.half ?? 1
        next.boxX = half
        next.boxY = half
        next.boxZ = half
      } else if (preset.type === 'cylinder') {
        next.solidKind = 'cylinder'
        next.radius = preset.params.r ?? 1
        next.height = preset.params.h ?? 2
      }
      return next
    })
  }

  const applyScenario = (scenario: Scenario) => {
    setState((prev) => ({ ...prev, ...scenario.patch }))
  }

  const togglePlay = () => {
    if (!local) return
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

  // ============ 数值汇总 ============

  const backendSpec = useMemo(
    () =>
      backendSpecFor(applied.solidKind, {
        radius: applied.radius,
        height: applied.height,
        boxX: applied.boxX,
        boxY: applied.boxY,
        boxZ: applied.boxZ,
        ellipsoidA: applied.ellipsoidA,
        ellipsoidB: applied.ellipsoidB,
        ellipsoidC: applied.ellipsoidC,
        planeRadius: applied.planeRadius,
        planeZ: applied.planeZ,
      }),
    [applied]
  )

  /** 主数值：后端支持就用后端，否则用页面本地求积 */
  const baseFlux = backend?.gauss_theorem.surface_integral.value ?? local?.flux ?? null
  const baseVolumeIntegral =
    backend?.gauss_theorem.volume_integral.value ?? local?.volumeIntegral ?? null
  const orientationSign = applied.orientation === 'inward' ? -1 : 1
  const flux = baseFlux === null ? null : orientationSign * baseFlux
  const volumeIntegral = baseVolumeIntegral
  const difference =
    flux === null || volumeIntegral === null ? null : Math.abs(flux - volumeIntegral)
  const relativeDifference =
    difference === null || flux === null || volumeIntegral === null
      ? null
      : difference / (Math.abs(flux) + Math.abs(volumeIntegral) + 1e-12)

  /** 状态文案完全由数据决定 */
  const status = useMemo(() => {
    if (!local) {
      return { text: '不可得', tone: 'bad' as const }
    }
    if (local.singularity !== 'none') {
      return {
        text:
          local.singularity === 'undefined'
            ? '区域内部场无定义：高斯公式不适用'
            : '区域内部场发散：高斯公式不适用',
        tone: 'bad' as const,
      }
    }
    if (applied.solidKind === 'plane') {
      return { text: '曲面退化为平面：无内部体积，高斯公式不适用', tone: 'bad' as const }
    }
    if (
      flux === null ||
      volumeIntegral === null ||
      !Number.isFinite(flux) ||
      !Number.isFinite(volumeIntegral)
    ) {
      return { text: '不可得（数值发散）', tone: 'bad' as const }
    }
    if (relativeDifference !== null && relativeDifference <= MATCH_TOLERANCE) {
      return { text: `两式一致（相对差 ${fmt(relativeDifference, 5)}）`, tone: 'ok' as const }
    }
    // 差异若与网格截断误差同量级，那是算得不够准，不是定理被推翻
    const truncation = convergence ? Math.max(convergence.flux, convergence.volume) : null
    if (
      truncation !== null &&
      relativeDifference !== null &&
      truncation >= relativeDifference * 0.5
    ) {
      return {
        text: `差异与网格截断误差同量级（${fmt(truncation, 3)}）：请调大网格密度`,
        tone: 'bad' as const,
      }
    }
    return {
      text: `两式不一致：差 ${show(difference, 4)}（相对差 ${show(relativeDifference, 5)}）`,
      tone: 'bad' as const,
    }
  }, [local, applied.solidKind, flux, volumeIntegral, difference, relativeDifference, convergence])

  const singularityText = useMemo(() => {
    if (!local) return '不可得'
    if (local.singularity === 'undefined') return '有（场在区域内无定义）'
    if (local.singularity === 'blowup') return '有（场在区域内发散）'
    return '无'
  }, [local])

  const divergenceRangeText = useMemo(() => {
    if (!local || !local.divergenceRange) return '不可得'
    return `[${fmt(local.divergenceRange[0], 3)}, ${fmt(local.divergenceRange[1], 3)}]`
  }, [local])

  // ============ 动画累计 ============

  const accumulated = useMemo(() => {
    if (!local) return null
    let fluxSum = 0
    for (const cell of local.cells) {
      if (progress >= cell.release) fluxSum += cell.flux * cell.weight
    }
    let volumeSum = 0
    for (const sample of local.volumeSamples) {
      if (progress >= sample.radius) volumeSum += sample.div * sample.weight
    }
    return { flux: fluxSum, volume: volumeSum }
  }, [local, progress])

  // ============ 图表数据 ============

  const traces = useMemo((): Trace3D[] => {
    if (!local) return []
    const list: Trace3D[] = []
    const drawingStride = Math.max(1, Math.floor(local.faces[0]?.rows / 12 || 1))

    const faceTrace = (face: FaceSampler, scene: string, opacity: number) => {
      const x: number[][] = []
      const y: number[][] = []
      const z: number[][] = []
      for (let i = 0; i < face.grid.x.length; i += drawingStride) {
        x.push(face.grid.x[i].filter((_value, j) => j % drawingStride === 0))
        y.push(face.grid.y[i].filter((_value, j) => j % drawingStride === 0))
        z.push(face.grid.z[i].filter((_value, j) => j % drawingStride === 0))
      }
      list.push({
        type: 'surface',
        x,
        y,
        z,
        colorscale: [
          [0, GAMBOGE],
          [1, GAMBOGE],
        ],
        showscale: false,
        opacity,
        hoverinfo: 'none',
        scene,
        name: face.name,
      })
    }

    // 左场景：闭合曲面 S
    if (state.showSurface) {
      for (const face of local.faces) faceTrace(face, 'scene', 0.26)
    }

    // 右场景：同一个区域的轮廓
    if (state.showVolume) {
      for (const face of local.faces) faceTrace(face, 'scene2', 0.12)
    }

    // 左场景：外法向
    if (state.showNormals && state.showSurface) {
      const arrowLength = local.scale * 0.16
      const arrowX: number[] = []
      const arrowY: number[] = []
      const arrowZ: number[] = []
      const arrowU: number[] = []
      const arrowV: number[] = []
      const arrowW: number[] = []
      const stride = Math.max(1, Math.ceil(local.cells.length / 90))
      local.cells.forEach((cell, index) => {
        if (index % stride !== 0) return
        arrowX.push(cell.x)
        arrowY.push(cell.y)
        arrowZ.push(cell.z)
        arrowU.push(cell.nx * arrowLength)
        arrowV.push(cell.ny * arrowLength)
        arrowW.push(cell.nz * arrowLength)
      })
      list.push({
        type: 'cone',
        x: arrowX,
        y: arrowY,
        z: arrowZ,
        u: arrowU,
        v: arrowV,
        w: arrowW,
        sizemode: 'scaled',
        sizeref: 1,
        color: applied.orientation === 'outward' ? CINNABAR : INDIGO,
        showscale: false,
        hoverinfo: 'none',
        scene: 'scene',
        name: applied.orientation === 'outward' ? '外法向' : '内法向（取反）',
      })
    }

    // 左场景：沿外法向穿出的通量质点
    if (state.showParticles && state.showSurface) {
      const travel = local.scale * 0.42
      const px: number[] = []
      const py: number[] = []
      const pz: number[] = []
      const colors: string[] = []
      const sizes: number[] = []
      for (const cell of local.cells) {
        if (progress < cell.release) continue
        const span = Math.max(1e-6, 1 - cell.release)
        const t = Math.min(1, (progress - cell.release) / span)
        const d = travel * t
        px.push(cell.x + cell.nx * d)
        py.push(cell.y + cell.ny * d)
        pz.push(cell.z + cell.nz * d)
        colors.push(cell.flux >= 0 ? CINNABAR : INDIGO)
        sizes.push(3 + Math.min(4, Math.abs(cell.flux) * 1.2))
      }
      list.push({
        type: 'scatter3d',
        mode: 'markers',
        x: px,
        y: py,
        z: pz,
        marker: { color: colors, size: sizes, opacity: 0.9 },
        hoverinfo: 'skip',
        scene: 'scene',
        name: '通量质点',
      })
    }

    // 右场景：区域内部散度分布
    if (state.showVolume) {
      const vx: number[] = []
      const vy: number[] = []
      const vz: number[] = []
      const colors: string[] = []
      const sizes: number[] = []
      for (const sample of local.volumeSamples) {
        if (progress < sample.radius) continue
        vx.push(sample.x)
        vy.push(sample.y)
        vz.push(sample.z)
        colors.push(sample.div > 1e-9 ? CINNABAR : sample.div < -1e-9 ? AZURITE : MALACHITE)
        sizes.push(3 + Math.min(4, Math.abs(sample.div) * 1.5))
      }
      list.push({
        type: 'scatter3d',
        mode: 'markers',
        x: vx,
        y: vy,
        z: vz,
        marker: { color: colors, size: sizes, opacity: 0.75 },
        hoverinfo: 'skip',
        scene: 'scene2',
        name: '散度分布',
      })
    }

    // 图上标注：把关键数值直接写在场景里
    const labelColor = applied.orientation === 'outward' ? INK : INK_2
    const topZ = local.bounds.z[1]
    list.push({
      type: 'scatter3d',
      mode: 'text',
      x: [0],
      y: [0],
      z: [topZ],
      text: [`闭合曲面 S · 通量 Φ = ${show(flux)}`],
      textfont: { family: PLOT_SERIF, size: 12, color: labelColor },
      hoverinfo: 'skip',
      scene: 'scene',
      name: '通量标注',
    })
    list.push({
      type: 'scatter3d',
      mode: 'text',
      x: [0],
      y: [0],
      z: [topZ],
      text: [`区域 V · 三重积分 Ψ = ${show(volumeIntegral)}`],
      textfont: { family: PLOT_SERIF, size: 12, color: labelColor },
      hoverinfo: 'skip',
      scene: 'scene2',
      name: '体积分标注',
    })

    // 取一个通量密度最大的点，把 F·n̂ 写在图上
    const strongest = local.cells.reduce<DrawnCell | null>(
      (best, cell) => (best === null || Math.abs(cell.flux) > Math.abs(best.flux) ? cell : best),
      null
    )
    if (strongest) {
      list.push({
        type: 'scatter3d',
        mode: 'text',
        x: [strongest.x + strongest.nx * local.scale * 0.2],
        y: [strongest.y + strongest.ny * local.scale * 0.2],
        z: [strongest.z + strongest.nz * local.scale * 0.2],
        text: [`F·n̂ = ${fmt(strongest.flux, 3)}`],
        textfont: { family: PLOT_SERIF, size: 11, color: INK_2 },
        hoverinfo: 'skip',
        scene: 'scene',
        name: '通量密度标注',
      })
    }

    // 散度最大的采样点，标出散度值
    const strongestDiv = local.volumeSamples.reduce<DrawnVolumeSample | null>(
      (best, sample) =>
        best === null || Math.abs(sample.div) > Math.abs(best.div) ? sample : best,
      null
    )
    if (strongestDiv) {
      list.push({
        type: 'scatter3d',
        mode: 'text',
        x: [strongestDiv.x],
        y: [strongestDiv.y],
        z: [strongestDiv.z],
        text: [`div F = ${fmt(strongestDiv.div, 3)}`],
        textfont: { family: PLOT_SERIF, size: 11, color: INK_2 },
        hoverinfo: 'skip',
        scene: 'scene2',
        name: '散度标注',
      })
    }

    return list
  }, [
    local,
    progress,
    state.showSurface,
    state.showNormals,
    state.showParticles,
    state.showVolume,
    applied.orientation,
    flux,
    volumeIntegral,
  ])

  // ============ 图表布局 ============

  const layout = useMemo((): PageLayout => {
    const bounds = local?.bounds ?? { x: [-1, 1], y: [-1, 1], z: [-1, 1] }
    const scale = local?.scale ?? 1
    const eye = { x: 1.5 * scale, y: -1.7 * scale, z: 1.05 * scale }
    const axisConfig = (title: string): Partial<SceneAxis> => ({
      title: { text: title, font: { family: PLOT_SERIF, size: 13.5, color: INK_2 }, standoff: 10 },
      backgroundcolor: withAlpha(INK, 0),
      gridcolor: withAlpha(INK, 0.12),
      zerolinecolor: withAlpha(INK, 0.3),
      linecolor: INK_2,
      linewidth: 1,
      ticks: 'outside',
      ticklen: 4,
      tickwidth: 1,
      tickcolor: INK_2,
      tickfont: { family: PLOT_SERIF, size: 11.5, color: INK_3 },
      range: title === 'x' ? bounds.x : title === 'y' ? bounds.y : bounds.z,
    })
    const sceneBase = {
      xaxis: axisConfig('x'),
      yaxis: axisConfig('y'),
      zaxis: axisConfig('z'),
      aspectmode: 'data' as const,
      camera: {
        eye,
        // 用户旋转 / 缩放之后，重绘与重新取数都保留
        uirevision: `gauss-${applied.solidKind}`,
      },
    }
    return {
      showlegend: false,
      margin: { t: 34, r: 12, b: 12, l: 12 },
      scene: { ...sceneBase, domain: { x: [0, 0.47], y: [0, 1] } },
      scene2: { ...sceneBase, domain: { x: [0.53, 1], y: [0, 1] } },
      annotations: [
        {
          ...labelStyle(INK_2, {
            xref: 'paper',
            yref: 'paper',
            x: 0.235,
            y: 0.995,
            xanchor: 'center',
            yanchor: 'top',
          }),
          text: '左：闭合曲面积分（通量）',
        },
        {
          ...labelStyle(INK_2, {
            xref: 'paper',
            yref: 'paper',
            x: 0.765,
            y: 0.995,
            xanchor: 'center',
            yanchor: 'top',
          }),
          text: '右：三重积分（散度）',
        },
        {
          ...labelStyle(INK, {
            xref: 'paper',
            yref: 'paper',
            x: 0.5,
            y: 0.005,
            xanchor: 'center',
            yanchor: 'bottom',
          }),
          text: `Φ − Ψ = ${show(difference)} · 相对差 ${show(relativeDifference, 5)}`,
        },
      ],
    }
  }, [local, applied.solidKind, difference, relativeDifference])

  // ============ 说明与提示 ============

  const notes = useMemo((): string[] => {
    const list: string[] = []
    if (!local) return list
    if (backend) {
      list.push(`通量与三重积分取后端 /vector-field/gauss-theorem 的${backend.solid.name}结果；`)
    } else if (backendSpec) {
      list.push(
        `后端 ${backendSpec.label} 计算未成功（${backendError ?? '未知原因'}），当前数值改用页面本地求积给出。`
      )
    } else {
      list.push(
        '后端只支持球体、圆柱体与立方体；当前形状的通量与三重积分由页面本地确定性求积给出。'
      )
    }
    list.push(
      '曲面网格、外法向、通量密度、散度取值范围与奇点判定全部由页面本地计算：散度用中心差分，积分用梯形法。'
    )
    if (backend && local) {
      const localGap = Math.abs(local.flux - backend.gauss_theorem.surface_integral.value)
      list.push(
        `本地求积的通量为 ${show(local.flux)}，与后端的 ${show(
          backend.gauss_theorem.surface_integral.value
        )} 相差 ${show(localGap, 6)}（两者的求积网格不同，差值来自截断误差）。`
      )
    }
    if (applied.orientation === 'inward') {
      list.push(
        '法向已取反：通量整体变号（后端返回的是外法向结果，页面按 −Φ 处理），三重积分不受影响。'
      )
    }
    if (applied.solidKind === 'plane') {
      list.push('平面圆盘没有内部体积：三重积分恒为 0，而通量一般不为 0，这时高斯公式并不适用。')
    }
    if (local.singularity !== 'none') {
      list.push(
        '在区域内部探到奇点：向量场在那里没有定义或数值发散，散度不满足连续性要求，高斯公式在这类区域上不成立。'
      )
    }
    if (convergence) {
      const worst = Math.max(convergence.flux, convergence.volume)
      if (worst > MATCH_TOLERANCE) {
        list.push(
          `当前网格密度下积分尚未收敛（与粗网格相差 ${fmt(worst, 3)}），请调大「网格密度」再看结果。`
        )
      } else {
        list.push(
          `当前网格与粗网格的结果相差 ${fmt(worst, 4)}，这是数值积分的截断误差；网格越密，这个差越小。`
        )
      }
    }
    if (applied.resolution > 32) {
      list.push('网格密度较高，三维重绘与体积分会变慢。')
    }
    return list
  }, [
    local,
    backend,
    backendError,
    backendSpec,
    applied.orientation,
    applied.solidKind,
    applied.resolution,
    convergence,
  ])

  // 后端失败不影响页面：本地求积仍然出数，后端的问题在说明栏里如实写出
  const displayError = localError

  // ============ 读数条 ============

  const renderReadout = () => {
    if (!local) return null
    return (
      <div className="viz-readout" aria-label="高斯定理实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">高斯散度定理 · 左侧通量 / 右侧体积分</span>
          <span className="viz-readout-formula">∬_S F·n̂ dS = ∭_V div F dV</span>
        </div>

        <span className="viz-readout-side" style={{ color: INDIGO }}>
          左侧闭合曲面积分
        </span>
        <span className="viz-readout-cell">
          通量 Φ = <b>{show(flux)}</b>
        </span>
        <span className="viz-readout-cell">
          三重积分 Ψ = <b>{show(volumeIntegral)}</b>
        </span>
        <span className={'viz-readout-cell ' + status.tone}>{status.text}</span>

        <span className="viz-readout-side" style={{ color: PURPLE }}>
          场与区域
        </span>
        <span className="viz-readout-cell">
          F = ({applied.P}, {applied.Q}, {applied.R})
        </span>
        <span className="viz-readout-cell">
          {SOLID_LABELS[applied.solidKind]} · 进度 {fmt(progress, 2)}
        </span>
        <span className="viz-readout-cell">散度范围 {divergenceRangeText}</span>

        <span className="viz-readout-side" style={{ color: MALACHITE }}>
          累计与判定
        </span>
        <span className="viz-readout-cell">
          累计通量 Φ(p) = <b>{show(accumulated?.flux ?? null)}</b>
        </span>
        <span className="viz-readout-cell">
          累计体积分 Ψ(p) = <b>{show(accumulated?.volume ?? null)}</b>
        </span>
        <span className="viz-readout-cell">奇点：{singularityText}</span>
      </div>
    )
  }

  // ============ 控件 ============

  const animationControls = (
    <div className="limit-animation-controls">
      <button
        className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
        onClick={togglePlay}
        disabled={!local}
      >
        {isPlaying ? '暂停' : '播放铺开动画'}
      </button>
      <button className="btn btn-secondary btn-sm" onClick={resetAnimation} disabled={!local}>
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
        <label>铺开进度</label>
        <input
          type="range"
          min="0"
          max="1"
          step="0.005"
          value={progress}
          onChange={(e) => seek(parseFloat(e.target.value))}
          disabled={!local}
        />
      </div>
    </div>
  )

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '高斯定理' },
        ]}
        title="高斯散度定理验证"
      />

      <VisualizationWorkspace
        moduleId="gauss-theorem"
        visualizationTitle="高斯散度定理可视化"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="选择闭合曲面、向量场、取向与网格密度"
            footer={animationControls}
          >
            <CollapsibleSection title="向量场">
              <div className="form-group">
                <label>P(x, y, z) =</label>
                <input
                  type="text"
                  value={state.P}
                  onChange={(e) => handleStateChange('P', e.target.value)}
                  placeholder="例如: x"
                />
              </div>
              <div className="form-group">
                <label>Q(x, y, z) =</label>
                <input
                  type="text"
                  value={state.Q}
                  onChange={(e) => handleStateChange('Q', e.target.value)}
                  placeholder="例如: y"
                />
              </div>
              <div className="form-group">
                <label>R(x, y, z) =</label>
                <input
                  type="text"
                  value={state.R}
                  onChange={(e) => handleStateChange('R', e.target.value)}
                  placeholder="例如: z"
                />
              </div>
              <div className="form-group">
                <label>预设向量场</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                  {FIELD_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      className="btn btn-secondary"
                      onClick={() => applyField(preset)}
                      style={{ fontSize: '0.75rem', padding: '0.4rem 0.75rem' }}
                      title={preset.description}
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="闭合曲面与区域">
              <div className="form-group">
                <label>曲面类型</label>
                <select
                  value={state.solidKind}
                  onChange={(e) => handleStateChange('solidKind', e.target.value as SolidKind)}
                >
                  {SOLID_PRESETS.map((preset) => (
                    <option key={preset.id} value={preset.kind}>
                      {preset.name}（{preset.description}）
                    </option>
                  ))}
                </select>
              </div>

              {state.solidKind === 'sphere' && (
                <div className="form-group">
                  <label>半径 r</label>
                  <input
                    type="number"
                    step="0.1"
                    min="0.1"
                    max="3"
                    value={state.radius}
                    onChange={(e) => handleStateChange('radius', parseFloat(e.target.value) || 1)}
                  />
                </div>
              )}

              {state.solidKind === 'cylinder' && (
                <>
                  <div className="form-group">
                    <label>半径 r</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="2"
                      value={state.radius}
                      onChange={(e) => handleStateChange('radius', parseFloat(e.target.value) || 1)}
                    />
                  </div>
                  <div className="form-group">
                    <label>高度 h</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.5"
                      max="4"
                      value={state.height}
                      onChange={(e) => handleStateChange('height', parseFloat(e.target.value) || 2)}
                    />
                  </div>
                </>
              )}

              {state.solidKind === 'box' && (
                <>
                  <div className="form-group">
                    <label>半边长 a</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="2"
                      value={state.boxX}
                      onChange={(e) => handleStateChange('boxX', parseFloat(e.target.value) || 1)}
                    />
                  </div>
                  <div className="form-group">
                    <label>半边长 b</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="2"
                      value={state.boxY}
                      onChange={(e) => handleStateChange('boxY', parseFloat(e.target.value) || 1)}
                    />
                  </div>
                  <div className="form-group">
                    <label>半边长 c</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="2"
                      value={state.boxZ}
                      onChange={(e) => handleStateChange('boxZ', parseFloat(e.target.value) || 1)}
                    />
                  </div>
                </>
              )}

              {state.solidKind === 'ellipsoid' && (
                <>
                  <div className="form-group">
                    <label>半轴 a</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="2"
                      value={state.ellipsoidA}
                      onChange={(e) =>
                        handleStateChange('ellipsoidA', parseFloat(e.target.value) || 1)
                      }
                    />
                  </div>
                  <div className="form-group">
                    <label>半轴 b</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="2"
                      value={state.ellipsoidB}
                      onChange={(e) =>
                        handleStateChange('ellipsoidB', parseFloat(e.target.value) || 1)
                      }
                    />
                  </div>
                  <div className="form-group">
                    <label>半轴 c</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="2"
                      value={state.ellipsoidC}
                      onChange={(e) =>
                        handleStateChange('ellipsoidC', parseFloat(e.target.value) || 1)
                      }
                    />
                  </div>
                </>
              )}

              {state.solidKind === 'plane' && (
                <>
                  <div className="form-group">
                    <label>圆盘半径</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      max="3"
                      value={state.planeRadius}
                      onChange={(e) =>
                        handleStateChange('planeRadius', parseFloat(e.target.value) || 1)
                      }
                    />
                  </div>
                  <div className="form-group">
                    <label>平面高度 z</label>
                    <input
                      type="number"
                      step="0.1"
                      min="-2"
                      max="2"
                      value={state.planeZ}
                      onChange={(e) => handleStateChange('planeZ', parseFloat(e.target.value) || 0)}
                    />
                  </div>
                </>
              )}

              <div className="form-group">
                <label>法向方向</label>
                <select
                  value={state.orientation}
                  onChange={(e) => handleStateChange('orientation', e.target.value as Orientation)}
                >
                  <option value="outward">外法向（默认）</option>
                  <option value="inward">内法向（取反，通量变号）</option>
                </select>
              </div>

              <div className="form-group">
                <label>网格密度</label>
                <input
                  type="range"
                  min="10"
                  max={MAX_RESOLUTION}
                  step="1"
                  value={state.resolution}
                  onChange={(e) => handleStateChange('resolution', parseInt(e.target.value, 10))}
                />
              </div>

              <div className="form-group">
                <label>预设立体</label>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                  {SOLID_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      className={
                        'btn ' + (state.solidKind === preset.kind ? 'btn-primary' : 'btn-secondary')
                      }
                      onClick={() => applySolidKind(preset.kind)}
                      style={{ fontSize: '0.75rem', padding: '0.4rem 0.75rem' }}
                      title={preset.description}
                    >
                      {preset.name}
                    </button>
                  ))}
                </div>
              </div>

              {presets && presets.length > 0 && (
                <div className="form-group">
                  <label>后端预设立体</label>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem' }}>
                    {presets.map((preset) => (
                      <button
                        key={preset.id}
                        className="btn btn-secondary"
                        onClick={() => applyBackendSolid(preset)}
                        style={{ fontSize: '0.75rem', padding: '0.4rem 0.75rem' }}
                        title={preset.description}
                      >
                        {preset.name}
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="显示选项">
              <div className="form-group">
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input
                    type="checkbox"
                    checked={state.showSurface}
                    onChange={(e) => handleStateChange('showSurface', e.target.checked)}
                  />
                  显示闭合曲面
                </label>
              </div>
              <div className="form-group">
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input
                    type="checkbox"
                    checked={state.showNormals}
                    onChange={(e) => handleStateChange('showNormals', e.target.checked)}
                  />
                  显示外法向
                </label>
              </div>
              <div className="form-group">
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input
                    type="checkbox"
                    checked={state.showParticles}
                    onChange={(e) => handleStateChange('showParticles', e.target.checked)}
                  />
                  显示通量质点
                </label>
              </div>
              <div className="form-group">
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input
                    type="checkbox"
                    checked={state.showVolume}
                    onChange={(e) => handleStateChange('showVolume', e.target.checked)}
                  />
                  显示区域散度分布
                </label>
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="典型情形">
              <div className="form-group">
                <label>一次设定场与曲面</label>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {SCENARIOS.map((scenario) => (
                    <button
                      key={scenario.id}
                      className="btn btn-secondary"
                      onClick={() => applyScenario(scenario)}
                      style={{ fontSize: '0.75rem', padding: '0.4rem 0.75rem', textAlign: 'left' }}
                      title={scenario.description}
                    >
                      {scenario.name}
                    </button>
                  ))}
                </div>
              </div>
            </CollapsibleSection>
          </ControlPanel>
        }
        visualization={
          <>
            {displayError && (
              <div style={{ marginBottom: '1rem' }}>
                <ErrorState message={displayError} />
              </div>
            )}
            {loading && !local && <LoadingState text="正在计算高斯定理数据..." />}
            {local ? (
              <VisualizationCard
                title={`${SOLID_LABELS[applied.solidKind]} · F = (${applied.P}, ${applied.Q}, ${applied.R})`}
                subtitle={`∬_S F·n̂ dS = ${show(flux)}；∭_V div F dV = ${show(volumeIntegral)}`}
                loading={loading}
                rightAction={
                  <span
                    className={
                      'limit-status-badge ' + (status.tone === 'ok' ? 'success' : 'warning')
                    }
                  >
                    {status.text}
                  </span>
                }
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={traces}
                      layout={layout}
                      config={{ responsive: true, scrollZoom: true }}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                </div>
              </VisualizationCard>
            ) : (
              !loading &&
              !displayError && (
                <div className="empty-state">
                  <div className="empty-state-icon">∯</div>
                  <p>输入向量场并选择闭合曲面后开始验证高斯散度定理</p>
                </div>
              )
            )}
          </>
        }
        infoPanels={
          <>
            <div className="info-panel">
              <h4>高斯散度定理</h4>
              <div className="info-item">
                <span>闭合曲面积分（通量 Φ）</span>
                <span>{show(flux)}</span>
              </div>
              <div className="info-item">
                <span>三重积分（Ψ）</span>
                <span>{show(volumeIntegral)}</span>
              </div>
              <div className="info-item">
                <span>两者之差</span>
                <span>{show(difference)}</span>
              </div>
              <div className="info-item">
                <span>相对差</span>
                <span>{show(relativeDifference, 5)}</span>
              </div>
              <div className="info-item">
                <span>判定</span>
                <span>{status.text}</span>
              </div>
              <p className="viz-note">
                判定由实际数值得出：相对差 ≤ {fmt(MATCH_TOLERANCE, 3)}{' '}
                记为两式一致；区域内出现奇点、或曲面退化为没有内部体积的平面时，高斯公式并不适用。
              </p>
            </div>

            <div className="info-panel">
              <h4>散度</h4>
              <div className="info-item">
                <span>div(F) =</span>
                <span style={{ fontFamily: 'monospace', fontSize: '0.85rem' }}>
                  {divergenceExpression ?? '不可得'}
                </span>
              </div>
              <div className="info-item">
                <span>区域内的取值范围</span>
                <span>{divergenceRangeText}</span>
              </div>
              <p className="viz-note">
                散度表达式来自后端
                /vector-field/curl-divergence-3d；区域内的取值范围由页面本地用中心差分逐点采样得到（不是解析结果）。
              </p>
            </div>

            <div className="info-panel">
              <h4>区域与曲面</h4>
              <div className="info-item">
                <span>曲面类型</span>
                <span>{SOLID_LABELS[applied.solidKind]}</span>
              </div>
              <div className="info-item">
                <span>区域体积</span>
                <span>{show(local?.volume ?? null, 4)}</span>
              </div>
              <div className="info-item">
                <span>法向</span>
                <span>{applied.orientation === 'outward' ? '外法向' : '内法向（取反）'}</span>
              </div>
              <div className="info-item">
                <span>区域内部奇点</span>
                <span>{singularityText}</span>
              </div>
              <p className="viz-note">
                闭合曲面 S 包围区域 V。左侧画的是 S 上的通量，右侧画的是 V
                内散度的分布；两侧都随「铺开进度」逐步累加，末值应当分别等于上面的 Φ 与 Ψ。
              </p>
            </div>

            <div className="info-panel">
              <h4>数学公式</h4>
              <div style={{ fontSize: '0.875rem', fontFamily: 'monospace' }}>
                <p style={{ marginBottom: '0.5rem' }}>∬_S F·dS = ∭_V div(F) dV</p>
                <p style={{ fontSize: '0.75rem', color: 'var(--text-secondary)' }}>
                  其中 div(F) = ∂P/∂x + ∂Q/∂y + ∂R/∂z
                </p>
              </div>
            </div>

            <div className="info-panel">
              <h4>物理解释</h4>
              <div style={{ fontSize: '0.875rem', color: 'var(--text-secondary)' }}>
                <p>• 左边：向量场穿过闭合曲面的净通量</p>
                <p style={{ marginTop: '0.25rem' }}>• 右边：向量场在体积内的「源」强度总和</p>
                <p style={{ marginTop: '0.25rem' }}>• 若 div(F) &gt; 0，该点为「源」</p>
                <p style={{ marginTop: '0.25rem' }}>• 若 div(F) &lt; 0，该点为「汇」</p>
                <p style={{ marginTop: '0.25rem' }}>• 若 div(F) = 0，则无源无汇</p>
              </div>
            </div>

            {notes.map((note) => (
              <p className="viz-note" key={note}>
                {note}
              </p>
            ))}
          </>
        }
      />
    </div>
  )
}
