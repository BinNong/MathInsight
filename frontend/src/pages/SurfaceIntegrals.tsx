import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { Camera, DataTitle, Layout, PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import { vectorFieldApi, SurfacePreset, SurfaceIntegralData, SurfaceType } from '../services/api'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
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
  PAPER_CARD,
  PLOT_SERIF,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'
import { readViewRange } from '../utils/viewRange'

// ============ 主题配色 ============

/** 把主题色转成半透明版本：用于曲面 / 网格的填充 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** 曲面高度配色：低处纸白，中间赭黄，高处朱砂，顶端靛青 */
const SURFACE_SCALE: [number, string][] = [
  [0, withAlpha(PAPER_CARD, 0.95)],
  [0.3, withAlpha(GAMBOGE, 0.6)],
  [0.62, withAlpha(CINNABAR, 0.8)],
  [1, withAlpha(INDIGO, 0.95)],
]

/** 法向量箭头按 cosθ 着色：向内穿入（靛青）→ 近似相切（墨灰）→ 向外穿出（朱砂） */
const NORMAL_SCALE: [number, string][] = [
  [0, AZURITE],
  [0.5, INK_3],
  [1, CINNABAR],
]

/** 未铺开部分的底色：压得很淡，只留个轮廓 */
const GHOST_SCALE: [number, string][] = [
  [0, withAlpha(INK_3, 0.16)],
  [1, withAlpha(INK_3, 0.16)],
]

// ============ 类型 ============

/** first = 第一类（对面积）；second = 第二类（对坐标 / 通量） */
type IntegralKind = 'first' | 'second'
/** graph = 显式曲面 z = f(x,y)，后端不支持，由页面本地计算 */
type SurfaceKind = SurfaceType | 'graph'
type HalfChoice = 'full' | 'upper' | 'lower'
type GraphShape = 'square' | 'disk'

interface SurfaceIntegralState {
  P: string
  Q: string
  R: string
  integralKind: IntegralKind
  surfaceKind: SurfaceKind
  half: HalfChoice
  orientation: 'outward' | 'inward'
  resolution: number
  surfaceRadius: number
  surfaceA: number
  surfaceB: number
  graphExpression: string
  graphRadius: number
  graphShape: GraphShape
  firstIntegrand: 'field' | 'constant'
  firstConstant: number
  showNormal: boolean
  showField: boolean
}

const DEFAULT_STATE: SurfaceIntegralState = {
  P: 'x',
  Q: 'y',
  R: 'z',
  integralKind: 'second',
  surfaceKind: 'sphere',
  half: 'full',
  orientation: 'outward',
  resolution: 30,
  surfaceRadius: 1,
  surfaceA: 0.5,
  surfaceB: 0.5,
  graphExpression: 'x**2 + y**2',
  graphRadius: 1,
  graphShape: 'square',
  firstIntegrand: 'field',
  firstConstant: 1,
  showNormal: true,
  showField: true,
}

/** 各曲面类型的参数范围（与后端参数方程一致，用于本地梯形积分的步长） */
const SURFACE_RANGES: Record<SurfaceType, { u: [number, number]; v: [number, number] }> = {
  sphere: { u: [0, Math.PI], v: [0, 2 * Math.PI] },
  cylinder: { u: [0, 2 * Math.PI], v: [-1, 1] },
  paraboloid: { u: [0, 2 * Math.PI], v: [0, 1] },
  cone: { u: [0, 2 * Math.PI], v: [0, 1] },
  plane: { u: [-1, 1], v: [-1, 1] },
}

/** 只有球面（按 u 切半球）与圆柱面（按 z 切半柱）能取「上半 / 下半」 */
const HALF_CAPABLE: SurfaceKind[] = ['sphere', 'cylinder']

/** 一轮铺开动画的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 9000

/** 判定「通量为零」的相对阈值 */
const ZERO_TOLERANCE = 1e-9

// ============ 页面内的表达式解析（仅显式曲面 z = f(x,y) 用得到） ============

/**
 * 后端只认球面 / 圆柱面 / 抛物面 / 圆锥面 / 平面这几种参数曲面，
 * 显式曲面 z = f(x,y) 只能由页面本地求值，所以这里带了一个最小的表达式解析器。
 * 支持：数字、x / y / z、pi / e、+ - * / ^、括号，以及常用函数。
 */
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
    if (!operator || operator.kind !== 'op' || (operator.value !== '*' && operator.value !== '/')) {
      return left
    }
    position += 1
    const right = parseTerm()
    return operator.value === '*'
      ? (scope) => left(scope) * right(scope)
      : (scope) => left(scope) / right(scope)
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

// ============ 曲面网格与积分 ============

/** 统一后的曲面采样网格：后端曲面与本地曲面共用同一套下游计算 */
interface SurfaceGrid {
  rows: number
  cols: number
  x: number[][]
  y: number[][]
  z: number[][]
  /** 未定向的叉积 r_u × r_v（已按取向取号） */
  nx: number[][]
  ny: number[][]
  nz: number[][]
  /** 面积元系数 |r_u × r_v| */
  dS: number[][]
  /** 曲面上的向量场分量 */
  Fp: number[][]
  Fq: number[][]
  Fr: number[][]
  /** 通量密度 F·(r_u × r_v)（已按取向取号） */
  flux: number[][]
  uRange: [number, number]
  vRange: [number, number]
  source: string
}

/** 用户自己的三维视角（旋转与缩放后的坐标轴范围） */
interface SceneView {
  x: [number, number]
  y: [number, number]
  z: [number, number]
}

/** 曲面网格：每个坐标是一张二维表，未铺开的部分用 null 表示 */
type GridMatrix = number[][] | Array<Array<number | null>>

/**
 * 一条 trace 的描述。本页有曲面（surface）、法向量锥（cone）与前沿折线（scatter3d）
 * 三种，只写真正用到的字段，避免 any。
 */
interface Trace {
  type?: 'surface' | 'cone' | 'scatter3d'
  x?: number[] | GridMatrix
  y?: number[] | GridMatrix
  z?: number[] | GridMatrix
  u?: number[]
  v?: number[]
  w?: number[]
  color?: number[] | string
  colorscale?: [number, string][]
  cmin?: number
  cmax?: number
  opacity?: number
  showscale?: boolean
  showlegend?: boolean
  hoverinfo?: string
  hovertemplate?: string
  lighting?: { ambient?: number; diffuse?: number; specular?: number; roughness?: number }
  sizemode?: string
  sizeref?: number
  anchor?: string
  mode?: string
  line?: { color?: string; width?: number }
  text?: string[]
  textposition?: string
  textfont?: { family?: string; size?: number; color?: string }
  marker?: { size?: number; color?: string }
}

/**
 * 从 plotly_relayout 事件里读出三维场景的坐标轴范围。
 *
 * 三维图上双击复位会给出 autorange 事件；拖动旋转相机不会改坐标轴范围，
 * 那部分交给 camera.uirevision 保留。
 */
function readSceneView(event: Record<string, unknown>): SceneView | 'reset' | null {
  if (!event) return null
  if (event['scene.xaxis.autorange'] === true) return 'reset'
  const pick = (axis: string): [number, number] | null => {
    const low = event[`scene.${axis}.range[0]`]
    const high = event[`scene.${axis}.range[1]`]
    return typeof low === 'number' && typeof high === 'number' ? [low, high] : null
  }
  const x = pick('xaxis')
  const y = pick('yaxis')
  const z = pick('zaxis')
  if (!x || !y || !z) return null
  return { x, y, z }
}

/**
 * 参与积分的子区域。
 *
 * 行 / 列是网格下标（闭区间），uLower / uUpper / vLower / vUpper 是该区域的
 * 精确参数边界：取半时边界落在赤道 z = 0 上，不会因为网格离散而整体偏移。
 */
interface Region {
  rowStart: number
  rowEnd: number
  colStart: number
  colEnd: number
  uLower: number
  uUpper: number
  vLower: number
  vUpper: number
}

interface IntegralResult {
  area: number
  flux: number
  first: number
  /** 当前模式下的被积函数均值 */
  average: number | null
  /** 法向量与向量场的夹角余弦（按面积加权） */
  cosMean: number | null
  /** 当前模式下的主积分值 */
  integral: number
}

function filledGrid(rows: number, cols: number): number[][] {
  return Array.from({ length: rows }, () => new Array<number>(cols).fill(0))
}

function gridFromBackend(data: SurfaceIntegralData, kind: SurfaceType): SurfaceGrid {
  const { surface, normal, field_on_surface, flux_density } = data
  const rows = Array.isArray(surface?.x) ? surface.x.length : 0
  const cols = rows > 0 && Array.isArray(surface.x[0]) ? surface.x[0].length : 0
  const ranges = SURFACE_RANGES[kind]
  return {
    rows,
    cols,
    x: surface.x ?? [],
    y: surface.y ?? [],
    z: surface.z ?? [],
    nx: normal?.x ?? [],
    ny: normal?.y ?? [],
    nz: normal?.z ?? [],
    // normal.magnitude 在极点等退化点处被后端替换成 1（防除零），当面积元用会多算；
    // 优先用后端返回的真实面积元 dS。
    dS: data.dS ?? normal?.magnitude ?? [],
    Fp: field_on_surface?.P ?? filledGrid(rows, cols),
    Fq: field_on_surface?.Q ?? filledGrid(rows, cols),
    Fr: field_on_surface?.R ?? filledGrid(rows, cols),
    flux: flux_density ?? filledGrid(rows, cols),
    uRange: ranges.u,
    vRange: ranges.v,
    source: '后端计算',
  }
}

/** 显式曲面 z = f(x,y)：后端不支持，这里在页面里本地采样 */
function buildGraphGrid(
  graphExpression: string,
  pExpression: string,
  qExpression: string,
  rExpression: string,
  graphRadius: number,
  orientation: 'outward' | 'inward',
  resolution: number
): { grid: SurfaceGrid } | { error: string } {
  let fn: ExprNode
  let fp: ExprNode
  let fq: ExprNode
  let fr: ExprNode
  try {
    fn = compileExpression(graphExpression)
    fp = compileExpression(pExpression)
    fq = compileExpression(qExpression)
    fr = compileExpression(rExpression)
  } catch (error) {
    return { error: `表达式无法解析：${(error as Error).message}。请使用 x、y、z 与常见函数。` }
  }

  const size = Math.max(8, Math.min(80, Math.round(resolution)))
  const radius = Math.max(0.1, graphRadius)
  const uRange: [number, number] = [-radius, radius]
  const vRange: [number, number] = [-radius, radius]
  const du = (uRange[1] - uRange[0]) / (size - 1)
  const dv = (vRange[1] - vRange[0]) / (size - 1)
  const h = 1e-5 * Math.max(1, radius)

  const x = filledGrid(size, size)
  const y = filledGrid(size, size)
  const z = filledGrid(size, size)
  const nx = filledGrid(size, size)
  const ny = filledGrid(size, size)
  const nz = filledGrid(size, size)
  const dS = filledGrid(size, size)
  const Fp = filledGrid(size, size)
  const Fq = filledGrid(size, size)
  const Fr = filledGrid(size, size)
  const flux = filledGrid(size, size)
  const sign = orientation === 'inward' ? -1 : 1

  for (let i = 0; i < size; i += 1) {
    const u = uRange[0] + i * du
    for (let j = 0; j < size; j += 1) {
      const v = vRange[0] + j * dv
      const scope: EvalScope = { x: u, y: v, z: 0 }
      const value = fn(scope)
      if (!Number.isFinite(value)) {
        return { error: '曲面在定义域内有点处无定义（例如表达式在该点除以了 0）。' }
      }
      scope.z = value
      const fx = (fn({ x: u + h, y: v, z: 0 }) - fn({ x: u - h, y: v, z: 0 })) / (2 * h)
      const fy = (fn({ x: u, y: v + h, z: 0 }) - fn({ x: u, y: v - h, z: 0 })) / (2 * h)
      if (!Number.isFinite(fx) || !Number.isFinite(fy)) {
        return { error: '曲面梯度在定义域内无定义，无法给出法向量。' }
      }
      const px = fp(scope)
      const py = fq(scope)
      const pz = fr(scope)
      if (!Number.isFinite(px) || !Number.isFinite(py) || !Number.isFinite(pz)) {
        return { error: '向量场在曲面上有点处无定义，请检查 P、Q、R 的写法。' }
      }
      // r(u,v) = (u, v, f(u,v))，r_u × r_v = (-f_x, -f_y, 1)
      const cx = -fx
      const cy = -fy
      const cz = 1
      const norm = Math.sqrt(cx * cx + cy * cy + cz * cz)
      x[i][j] = u
      y[i][j] = v
      z[i][j] = value
      nx[i][j] = sign * cx
      ny[i][j] = sign * cy
      nz[i][j] = sign * cz
      dS[i][j] = norm
      Fp[i][j] = px
      Fq[i][j] = py
      Fr[i][j] = pz
      flux[i][j] = sign * (px * cx + py * cy + pz * cz)
    }
  }

  return {
    grid: {
      rows: size,
      cols: size,
      x,
      y,
      z,
      nx,
      ny,
      nz,
      dS,
      Fp,
      Fq,
      Fr,
      flux,
      uRange,
      vRange,
      source: '页面本地计算',
    },
  }
}

/** 圆盘定义域的遮罩：每个格点按其所属小矩形落在圆盘内的比例计权 */
function diskMask(
  rows: number,
  cols: number,
  uRange: [number, number],
  vRange: [number, number],
  radius: number
): number[][] {
  const du = (uRange[1] - uRange[0]) / Math.max(1, rows - 1)
  const dv = (vRange[1] - vRange[0]) / Math.max(1, cols - 1)
  const mask = filledGrid(rows, cols)
  const samples = 4
  for (let i = 0; i < rows; i += 1) {
    const u = uRange[0] + i * du
    for (let j = 0; j < cols; j += 1) {
      const v = vRange[0] + j * dv
      let inside = 0
      for (let a = 0; a < samples; a += 1) {
        const su = u - du / 2 + ((a + 0.5) / samples) * du
        for (let b = 0; b < samples; b += 1) {
          const sv = v - dv / 2 + ((b + 0.5) / samples) * dv
          if (su * su + sv * sv <= radius * radius) inside += 1
        }
      }
      mask[i][j] = inside / (samples * samples)
    }
  }
  return mask
}

/**
 * 上半 / 下半：球面按 u 切（z 的符号），圆柱面按 v 切（z 的符号）。
 *
 * 切分点落在赤道 z = 0 上：取到边界以内的最后一个格点作为区域端点，
 * 端点那一小段用梯形法的部分区间处理，因此积分区间是精确的半张曲面。
 */
function regionFor(kind: SurfaceKind, half: HalfChoice, grid: SurfaceGrid): Region {
  const { rows, cols, uRange, vRange } = grid
  const full: Region = {
    rowStart: 0,
    rowEnd: rows - 1,
    colStart: 0,
    colEnd: cols - 1,
    uLower: uRange[0],
    uUpper: uRange[1],
    vLower: vRange[0],
    vUpper: vRange[1],
  }
  if (half === 'full' || !HALF_CAPABLE.includes(kind) || rows < 2 || cols < 2) return full

  const du = (uRange[1] - uRange[0]) / (rows - 1)
  const dv = (vRange[1] - vRange[0]) / (cols - 1)

  if (kind === 'sphere') {
    const equator = Math.PI / 2
    if (half === 'upper') {
      let last = 0
      for (let i = 0; i < rows; i += 1) {
        if (uRange[0] + i * du <= equator + 1e-12) last = i
      }
      return { ...full, rowEnd: last, uUpper: equator }
    }
    let first = rows - 1
    for (let i = rows - 1; i >= 0; i -= 1) {
      if (uRange[0] + i * du >= equator - 1e-12) first = i
    }
    return { ...full, rowStart: first, uLower: equator }
  }

  if (half === 'upper') {
    let first = cols - 1
    for (let j = cols - 1; j >= 0; j -= 1) {
      if (vRange[0] + j * dv >= -1e-12) first = j
    }
    return { ...full, colStart: first, vLower: 0 }
  }
  let last = 0
  for (let j = 0; j < cols; j += 1) {
    if (vRange[0] + j * dv <= 1e-12) last = j
  }
  return { ...full, colEnd: last, vUpper: 0 }
}

/**
 * 梯形积分的节点权重。
 *
 * 权重按节点的实际位置算，所以抽稀后的粗网格（非均匀间隔）同样成立；
 * 首尾节点还会带上区域边界多出来的那一小段，取半时才不会整体偏移。
 */
function nodeWeights(positions: number[], lower: number, upper: number): number[] {
  const count = positions.length
  const weights = new Array<number>(count).fill(0)
  if (count === 1) {
    weights[0] = Math.max(0, upper - lower)
    return weights
  }
  for (let i = 0; i < count; i += 1) {
    if (i === 0) {
      weights[i] = (positions[1] - positions[0]) / 2 + Math.max(0, positions[0] - lower)
    } else if (i === count - 1) {
      weights[i] =
        (positions[count - 1] - positions[count - 2]) / 2 +
        Math.max(0, upper - positions[count - 1])
    } else {
      weights[i] = (positions[i + 1] - positions[i - 1]) / 2
    }
  }
  return weights
}

/**
 * 在给定行 / 列下标上做梯形积分。
 * 权重与后端的 scipy 梯形法一致，所以整张曲面上的结果可以与后端逐位对齐。
 */
function integrateNodes(
  grid: SurfaceGrid,
  rowIndices: number[],
  colIndices: number[],
  uLower: number,
  uUpper: number,
  vLower: number,
  vUpper: number,
  mask: number[][] | null,
  kind: IntegralKind,
  firstIntegrand: 'field' | 'constant',
  firstConstant: number
): IntegralResult {
  const zero: IntegralResult = {
    area: 0,
    flux: 0,
    first: 0,
    average: null,
    cosMean: null,
    integral: 0,
  }
  if (rowIndices.length < 2 || colIndices.length < 2) return zero

  const duFull = (grid.uRange[1] - grid.uRange[0]) / Math.max(1, grid.rows - 1)
  const dvFull = (grid.vRange[1] - grid.vRange[0]) / Math.max(1, grid.cols - 1)
  const uPositions = rowIndices.map((index) => grid.uRange[0] + index * duFull)
  const vPositions = colIndices.map((index) => grid.vRange[0] + index * dvFull)
  const wu = nodeWeights(uPositions, uLower, uUpper)
  const wv = nodeWeights(vPositions, vLower, vUpper)

  let area = 0
  let flux = 0
  let first = 0
  let cosWeighted = 0
  let cosWeight = 0

  for (let a = 0; a < rowIndices.length; a += 1) {
    const i = rowIndices[a]
    for (let b = 0; b < colIndices.length; b += 1) {
      const j = colIndices[b]
      const weight = wu[a] * wv[b] * (mask ? mask[i][j] : 1)
      if (weight === 0) continue
      const element = grid.dS[i][j]
      area += weight * element

      const px = grid.Fp[i][j]
      const py = grid.Fq[i][j]
      const pz = grid.Fr[i][j]
      flux += weight * grid.flux[i][j]

      const magnitude = Math.sqrt(px * px + py * py + pz * pz)
      const integrandValue = firstIntegrand === 'constant' ? firstConstant : magnitude
      first += weight * integrandValue * element

      // cosθ 用法向量自身的模长，避免退化点（法向量为 0）把均值拉低
      const nMagnitude = Math.sqrt(
        grid.nx[i][j] * grid.nx[i][j] +
          grid.ny[i][j] * grid.ny[i][j] +
          grid.nz[i][j] * grid.nz[i][j]
      )
      if (magnitude > 1e-12 && nMagnitude > 1e-12 && element > 0) {
        const dot = px * grid.nx[i][j] + py * grid.ny[i][j] + pz * grid.nz[i][j]
        const cosine = dot / (magnitude * nMagnitude)
        cosWeighted += weight * element * cosine
        cosWeight += weight * element
      }
    }
  }

  return {
    area,
    flux,
    first,
    // 均值 = 当前模式下被积函数在曲面上的面积加权平均
    average: area > 0 ? (kind === 'second' ? flux / area : first / area) : null,
    cosMean: cosWeight > 0 ? cosWeighted / cosWeight : null,
    integral: kind === 'second' ? flux : first,
  }
}

/** 粗网格（隔点抽稀）上的同一积分，用于估计收敛情况 */
function coarseIndices(indices: number[]): number[] {
  const out: number[] = []
  for (let i = 0; i < indices.length; i += 2) out.push(indices[i])
  if (out[out.length - 1] !== indices[indices.length - 1]) out.push(indices[indices.length - 1])
  return out
}

// ============ 预设 ============

interface VectorFieldPreset {
  id: string
  name: string
  description: string
  P: string
  Q: string
  R: string
}

const VECTOR_FIELD_PRESETS: VectorFieldPreset[] = [
  {
    id: 'radial_3d',
    name: '径向场',
    description: 'F = (x, y, z)：从原点向外发散',
    P: 'x',
    Q: 'y',
    R: 'z',
  },
  {
    id: 'rotation_z',
    name: '绕 z 轴旋转',
    description: 'F = (-y, x, 0)：绕着 z 轴转，不穿过球面',
    P: '-y',
    Q: 'x',
    R: '0',
  },
  {
    id: 'helix',
    name: '螺旋场',
    description: 'F = (-y, x, 1)：一边转一边往上',
    P: '-y',
    Q: 'x',
    R: '1',
  },
  {
    id: 'constant',
    name: '恒定场',
    description: 'F = (1, 1, 1)：处处方向与大小都相同',
    P: '1',
    Q: '1',
    R: '1',
  },
  {
    id: 'vortex',
    name: '涡旋场',
    description: 'F = (-z, 0, x)：绕 x 轴的涡旋',
    P: '-z',
    Q: '0',
    R: 'x',
  },
  {
    id: 'tangent_sphere',
    name: '球面切向场',
    description: 'F = (z, 0, -x)：与球面法向处处垂直',
    P: 'z',
    Q: '0',
    R: '-x',
  },
  {
    id: 'vertical',
    name: '竖直场',
    description: 'F = (0, 0, 1)：只往上吹',
    P: '0',
    Q: '0',
    R: '1',
  },
  {
    id: 'singular',
    name: '奇点场',
    description: 'F = (x, y, z) / r³：原点处无定义',
    P: 'x/(x**2+y**2+z**2)**1.5',
    Q: 'y/(x**2+y**2+z**2)**1.5',
    R: 'z/(x**2+y**2+z**2)**1.5',
  },
]

/** 典型情形：一次设定「向量场 + 曲面 + 取向」，便于比较退化与反例 */
interface ScenarioPreset {
  id: string
  name: string
  description: string
  field: { P: string; Q: string; R: string }
  surfaceKind: SurfaceKind
  orientation: 'outward' | 'inward'
  half: HalfChoice
  radius?: number
  graphExpression?: string
  graphShape?: GraphShape
  integralKind?: IntegralKind
}

const SCENARIO_PRESETS: ScenarioPreset[] = [
  {
    id: 'radial_out',
    name: '径向场 · 球面 · 朝外',
    description: 'F = (x, y, z) 在球面上处处向外穿出',
    field: { P: 'x', Q: 'y', R: 'z' },
    surfaceKind: 'sphere',
    orientation: 'outward',
    half: 'full',
    radius: 1,
  },
  {
    id: 'radial_in',
    name: '径向场 · 球面 · 朝内',
    description: '同一张曲面、同一片向量场，只把法向取反',
    field: { P: 'x', Q: 'y', R: 'z' },
    surfaceKind: 'sphere',
    orientation: 'inward',
    half: 'full',
    radius: 1,
  },
  {
    id: 'tangent_zero',
    name: '反例：处处相切',
    description: 'F = (z, 0, -x) 与球面法向垂直，通量为零',
    field: { P: 'z', Q: '0', R: '-x' },
    surfaceKind: 'sphere',
    orientation: 'outward',
    half: 'full',
    radius: 1,
  },
  {
    id: 'upper_half',
    name: '退化：上半球',
    description: '只取 z ≥ 0 的半个球面',
    field: { P: 'x', Q: 'y', R: 'z' },
    surfaceKind: 'sphere',
    orientation: 'outward',
    half: 'upper',
    radius: 1,
  },
  {
    id: 'flat_disk',
    name: '退化：平面圆盘',
    description: 'z = 0 的单位圆盘，恒定场从侧面穿过',
    field: { P: '1', Q: '0', R: '0' },
    surfaceKind: 'graph',
    orientation: 'outward',
    half: 'full',
    graphExpression: '0',
    graphShape: 'disk',
  },
  {
    id: 'singular_point',
    name: '反例：向量场有奇点',
    description: 'F = (x, y, z)/r³ 在原点无定义，高斯公式不再适用',
    field: {
      P: 'x/(x**2+y**2+z**2)**1.5',
      Q: 'y/(x**2+y**2+z**2)**1.5',
      R: 'z/(x**2+y**2+z**2)**1.5',
    },
    surfaceKind: 'sphere',
    orientation: 'outward',
    half: 'full',
    radius: 1,
  },
]

const DEFAULT_SURFACE_PRESETS: SurfacePreset[] = [
  {
    id: 'sphere',
    name: '球面',
    description: 'x² + y² + z² = r²',
    parametric: {
      x: 'r*sin(u)*cos(v)',
      y: 'r*sin(u)*sin(v)',
      z: 'r*cos(u)',
      u_range: [0, Math.PI],
      v_range: [0, 2 * Math.PI],
      params: { r: 1 },
    },
  },
  {
    id: 'cylinder',
    name: '圆柱面',
    description: 'x² + y² = r²',
    parametric: {
      x: 'r*cos(u)',
      y: 'r*sin(u)',
      z: 'v',
      u_range: [0, 2 * Math.PI],
      v_range: [-1, 1],
      params: { r: 1 },
    },
  },
  {
    id: 'paraboloid',
    name: '抛物面',
    description: 'z = x² + y²',
    parametric: {
      x: 'r*cos(u)',
      y: 'r*sin(u)',
      z: 'r**2',
      u_range: [0, 2 * Math.PI],
      v_range: [0, 1],
      params: { r: 1 },
    },
  },
  {
    id: 'cone',
    name: '圆锥面',
    description: 'z = √(x² + y²)',
    parametric: {
      x: 'r*cos(u)',
      y: 'r*sin(u)',
      z: 'r',
      u_range: [0, 2 * Math.PI],
      v_range: [0, 1],
      params: { r: 1 },
    },
  },
  {
    id: 'plane',
    name: '平面',
    description: 'z = ax + by',
    parametric: {
      x: 'u',
      y: 'v',
      z: '0.5*u + 0.5*v',
      u_range: [-1, 1],
      v_range: [-1, 1],
      params: { a: 0.5, b: 0.5 },
    },
  },
]

const SURFACE_LABELS: Record<SurfaceKind, string> = {
  sphere: '球面',
  cylinder: '圆柱面',
  paraboloid: '抛物面',
  cone: '圆锥面',
  plane: '平面',
  graph: '显式曲面 z = f(x, y)',
}

const HALF_LABELS: Record<HalfChoice, string> = {
  full: '整张曲面',
  upper: '上半部分',
  lower: '下半部分',
}

// ============ 主组件 ============

export default function SurfaceIntegrals() {
  // 分享状态：三个分量表达式、曲面类型、曲面半径与积分类型编码进 URL，
  // 复制链接即可复现这张图。表达式先过本页的解析器校验，不合法回退到默认。
  const { initial: shared, publish: publishShare } = useShareState({
    p: DEFAULT_STATE.P,
    q: DEFAULT_STATE.Q,
    r: DEFAULT_STATE.R,
    surf: DEFAULT_STATE.surfaceKind,
    rad: DEFAULT_STATE.surfaceRadius,
    kind: DEFAULT_STATE.integralKind,
  })
  const SHARED_SURFACES: SurfaceKind[] = [
    'sphere',
    'cylinder',
    'paraboloid',
    'cone',
    'plane',
    'graph',
  ]
  const sharedSurface = (SHARED_SURFACES as string[]).includes(shared.surf)
    ? (shared.surf as SurfaceKind)
    : DEFAULT_STATE.surfaceKind
  const sharedKind = (['first', 'second'] as string[]).includes(shared.kind)
    ? (shared.kind as IntegralKind)
    : DEFAULT_STATE.integralKind
  const sharedState: SurfaceIntegralState = {
    ...DEFAULT_STATE,
    P: isParsableExpression(shared.p) ? shared.p : DEFAULT_STATE.P,
    Q: isParsableExpression(shared.q) ? shared.q : DEFAULT_STATE.Q,
    R: isParsableExpression(shared.r) ? shared.r : DEFAULT_STATE.R,
    surfaceKind: sharedSurface,
    surfaceRadius: Math.min(2.5, Math.max(0.2, shared.rad)),
    integralKind: sharedKind,
  }
  const [state, setState] = useState<SurfaceIntegralState>(sharedState)
  const [backendData, setBackendData] = useState<SurfaceIntegralData | null>(null)
  const [presets, setPresets] = useState<{ surfaces: SurfacePreset[] } | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // 动画：progress 由 requestAnimationFrame 推进，可拖动滑块停在任意位置
  const [isPlaying, setIsPlaying] = useState(false)
  // 默认铺满：打开页面就看到完整曲面与全部读数，按「播放」才从 0 开始演示铺开过程
  const [progress, setProgress] = useState(1)
  const progressRef = useRef(1)
  const [speed, setSpeed] = useState(1)

  // 用户自己的视角：换题目时回到自动定标
  const [sceneView, setSceneView] = useState<SceneView | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      p: state.P,
      q: state.Q,
      r: state.R,
      surf: state.surfaceKind,
      rad: state.surfaceRadius,
      kind: state.integralKind,
    })
  }, [state, publishShare])

  // 预设数据
  useEffect(() => {
    let cancelled = false
    const fetchPresets = async () => {
      try {
        const response = await vectorFieldApi.getSurfacePresets()
        if (!cancelled && response.success && response.surfaces) {
          setPresets({ surfaces: response.surfaces })
        }
      } catch {
        // 预设取不到时用页面内置的兜底列表
      }
    }
    void fetchPresets()
    return () => {
      cancelled = true
    }
  }, [])

  const surfacePresets = useMemo((): SurfacePreset[] => {
    return presets?.surfaces?.length ? presets.surfaces : DEFAULT_SURFACE_PRESETS
  }, [presets])

  const handleStateChange = useCallback(
    <K extends keyof SurfaceIntegralState>(key: K, value: SurfaceIntegralState[K]) => {
      setState((prev) => ({ ...prev, [key]: value }))
    },
    []
  )

  // 取数：显式曲面后端不支持，页面本地算；其余交给后端
  const fetchSurfaceIntegral = useCallback(async () => {
    if (state.surfaceKind === 'graph') {
      setBackendData(null)
      setError(null)
      setLoading(false)
      return
    }
    setLoading(true)
    setError(null)
    try {
      const surfaceParams: Record<string, number> = {}
      if (state.surfaceKind === 'sphere' || state.surfaceKind === 'cylinder') {
        surfaceParams.r = state.surfaceRadius
      } else if (state.surfaceKind === 'plane') {
        surfaceParams.a = state.surfaceA
        surfaceParams.b = state.surfaceB
      }
      const response = await vectorFieldApi.surfaceIntegral({
        P: state.P,
        Q: state.Q,
        R: state.R,
        surface_type: state.surfaceKind,
        surface_params: surfaceParams,
        orientation: state.orientation,
        resolution: state.resolution,
      })
      if (response.success) {
        setBackendData(response)
      } else {
        setBackendData(null)
        setError(
          response.error
            ? `后端计算失败：${response.error}。请检查 P、Q、R 的写法（例如 x**2、sin(y)、sqrt(x**2+y**2)）。`
            : '后端计算失败，请检查向量场表达式与曲面参数。'
        )
      }
    } catch {
      setBackendData(null)
      setError('无法连接到服务器，请确认后端已启动后再试。')
    } finally {
      setLoading(false)
    }
  }, [
    state.P,
    state.Q,
    state.R,
    state.surfaceKind,
    state.surfaceRadius,
    state.surfaceA,
    state.surfaceB,
    state.orientation,
    state.resolution,
  ])

  // 参数变化后重新取数（防抖，避免每敲一个字就发一次请求）
  const requestTimer = useRef<number | null>(null)
  useEffect(() => {
    if (requestTimer.current !== null) window.clearTimeout(requestTimer.current)
    requestTimer.current = window.setTimeout(() => {
      void fetchSurfaceIntegral()
    }, 320)
    return () => {
      if (requestTimer.current !== null) window.clearTimeout(requestTimer.current)
    }
  }, [fetchSurfaceIntegral])

  // 数据换了：回到「铺满」状态，让新曲面直接完整呈现；按播放才从头演示
  useEffect(() => {
    progressRef.current = 1
    setProgress(1)
    setIsPlaying(false)
  }, [backendData, state.surfaceKind, state.graphExpression, state.graphRadius, state.graphShape])

  // 换题目时回到自动定标
  useEffect(() => {
    setSceneView(null)
  }, [
    state.surfaceKind,
    state.surfaceRadius,
    state.surfaceA,
    state.surfaceB,
    state.half,
    state.orientation,
    state.graphRadius,
    state.graphShape,
  ])

  // 铺开动画：按时间推进 progress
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

  const seekProgress = (value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }

  // ============ 曲面与积分 ============

  const graphBuild = useMemo(() => {
    if (state.surfaceKind !== 'graph') return null
    return buildGraphGrid(
      state.graphExpression,
      state.P,
      state.Q,
      state.R,
      state.graphRadius,
      state.orientation,
      state.resolution
    )
  }, [
    state.surfaceKind,
    state.graphExpression,
    state.graphRadius,
    state.P,
    state.Q,
    state.R,
    state.orientation,
    state.resolution,
  ])

  const grid = useMemo((): SurfaceGrid | null => {
    if (state.surfaceKind === 'graph') {
      return graphBuild && 'grid' in graphBuild ? graphBuild.grid : null
    }
    if (!backendData || !backendData.success) return null
    return gridFromBackend(backendData, state.surfaceKind)
  }, [backendData, graphBuild, state.surfaceKind])

  const localError = useMemo(() => {
    if (state.surfaceKind !== 'graph') return null
    if (graphBuild && 'error' in graphBuild) return graphBuild.error
    return null
  }, [graphBuild, state.surfaceKind])

  const region = useMemo((): Region => {
    if (!grid) {
      return {
        rowStart: 0,
        rowEnd: 0,
        colStart: 0,
        colEnd: 0,
        uLower: 0,
        uUpper: 0,
        vLower: 0,
        vUpper: 0,
      }
    }
    return regionFor(state.surfaceKind, state.half, grid)
  }, [grid, state.surfaceKind, state.half])

  const mask = useMemo((): number[][] | null => {
    if (!grid) return null
    if (state.surfaceKind === 'graph' && state.graphShape === 'disk') {
      return diskMask(grid.rows, grid.cols, grid.uRange, grid.vRange, state.graphRadius)
    }
    return null
  }, [grid, state.surfaceKind, state.graphShape, state.graphRadius])

  const rowIndices = useMemo(
    () =>
      Array.from({ length: region.rowEnd - region.rowStart + 1 }, (_, i) => region.rowStart + i),
    [region]
  )
  const colIndices = useMemo(
    () =>
      Array.from({ length: region.colEnd - region.colStart + 1 }, (_, i) => region.colStart + i),
    [region]
  )

  const result = useMemo((): IntegralResult | null => {
    if (!grid) return null
    return integrateNodes(
      grid,
      rowIndices,
      colIndices,
      region.uLower,
      region.uUpper,
      region.vLower,
      region.vUpper,
      mask,
      state.integralKind,
      state.firstIntegrand,
      state.firstConstant
    )
  }, [
    grid,
    rowIndices,
    colIndices,
    region,
    mask,
    state.integralKind,
    state.firstIntegrand,
    state.firstConstant,
  ])

  // 粗网格对照：估计当前网格下的收敛情况
  const convergence = useMemo((): { relative: number; converged: boolean } | null => {
    if (!grid || !result) return null
    const coarseRows = coarseIndices(rowIndices)
    const coarseCols = coarseIndices(colIndices)
    if (coarseRows.length < 2 || coarseCols.length < 2) return null
    const coarse = integrateNodes(
      grid,
      coarseRows,
      coarseCols,
      region.uLower,
      region.uUpper,
      region.vLower,
      region.vUpper,
      mask,
      state.integralKind,
      state.firstIntegrand,
      state.firstConstant
    )
    const scale = Math.max(Math.abs(result.integral), Math.abs(coarse.integral), 1e-9)
    const relative = Math.abs(result.integral - coarse.integral) / scale
    return { relative, converged: relative < 1e-2 }
  }, [
    grid,
    result,
    rowIndices,
    colIndices,
    region,
    mask,
    state.integralKind,
    state.firstIntegrand,
    state.firstConstant,
  ])

  // 动画当前铺到的位置与累计值
  const filledRows = useMemo(() => {
    const span = region.rowEnd - region.rowStart
    return region.rowStart + Math.round(progress * span)
  }, [progress, region])

  const partial = useMemo((): IntegralResult | null => {
    if (!grid) return null
    const rows = rowIndices.filter((index) => index <= filledRows)
    if (rows.length < 2) {
      return {
        area: 0,
        flux: 0,
        first: 0,
        average: null,
        cosMean: null,
        integral: 0,
      }
    }
    const duFull = (grid.uRange[1] - grid.uRange[0]) / Math.max(1, grid.rows - 1)
    return integrateNodes(
      grid,
      rows,
      colIndices,
      region.uLower,
      grid.uRange[0] + rows[rows.length - 1] * duFull,
      region.vLower,
      region.vUpper,
      mask,
      state.integralKind,
      state.firstIntegrand,
      state.firstConstant
    )
  }, [
    grid,
    rowIndices,
    colIndices,
    filledRows,
    region,
    mask,
    state.integralKind,
    state.firstIntegrand,
    state.firstConstant,
  ])

  const filledRatio = useMemo(() => {
    const span = region.rowEnd - region.rowStart + 1
    if (span <= 0) return 0
    return Math.min(1, Math.max(0, (filledRows - region.rowStart + 1) / span))
  }, [filledRows, region])

  // 后端通量与本地重算的对照（未取半、未遮罩时两者应当一致）
  const backendComparison = useMemo((): {
    backend: number
    local: number
    relative: number
  } | null => {
    if (!backendData || !backendData.success || !result) return null
    if (state.half !== 'full' || mask) return null
    const backend = backendData.surface_integral
    const scale = Math.max(Math.abs(backend), Math.abs(result.flux), 1e-9)
    return { backend, local: result.flux, relative: Math.abs(backend - result.flux) / scale }
  }, [backendData, result, state.half, mask])

  // ============ 图上标注 ============

  const statusText = useMemo(() => {
    if (!result) return { text: '不可得', tone: 'bad' as const }
    const value = result.flux
    if (!Number.isFinite(value)) return { text: '不可得', tone: 'bad' as const }
    if (Math.abs(value) <= ZERO_TOLERANCE * Math.max(1, Math.abs(result.area))) {
      return { text: '通量≈0', tone: 'ok' as const }
    }
    return value > 0
      ? { text: '净向外', tone: 'ok' as const }
      : { text: '净向内', tone: 'ok' as const }
  }, [result])

  const convergenceText = useMemo(() => {
    if (!convergence) return { text: '不可得', tone: 'bad' as const }
    if (convergence.relative < 1e-3) {
      return { text: `已收敛（粗网格差 ${fmt(convergence.relative, 6)}）`, tone: 'ok' as const }
    }
    if (convergence.converged) {
      return { text: `基本收敛（粗网格差 ${fmt(convergence.relative, 4)}）`, tone: 'ok' as const }
    }
    return { text: `未收敛（粗网格差 ${fmt(convergence.relative, 3)}）`, tone: 'bad' as const }
  }, [convergence])

  const traces = useMemo((): Trace[] => {
    if (!grid || !result) return []
    const plots: Trace[] = []

    // 未铺开的底面：压得很淡，只交代轮廓
    plots.push({
      type: 'surface',
      x: grid.x,
      y: grid.y,
      z: grid.z,
      colorscale: GHOST_SCALE,
      opacity: 0.55,
      showscale: false,
      showlegend: false,
      hoverinfo: 'skip',
      lighting: { ambient: 0.85, diffuse: 0.4, specular: 0.05, roughness: 0.9 },
    })

    // 已铺开的部分：按高度着色
    const maskedZ: (number | null)[][] = grid.z.map((row, i) =>
      row.map((value, j) => {
        const inRows = i <= filledRows && i >= region.rowStart
        const inCols = j >= region.colStart && j <= region.colEnd
        return inRows && inCols ? value : null
      })
    )
    plots.push({
      type: 'surface',
      x: grid.x,
      y: grid.y,
      z: maskedZ,
      colorscale: SURFACE_SCALE,
      opacity: 0.92,
      showscale: false,
      showlegend: false,
      lighting: { ambient: 0.8, diffuse: 0.55, specular: 0.08, roughness: 0.85 },
      hovertemplate: 'x: %{x:.2f}<br>y: %{y:.2f}<br>z: %{z:.2f}<extra></extra>',
    })

    // 单位法向量箭头：按 cosθ 着色，直观显示「穿出还是穿入」
    if (state.showNormal) {
      const coneX: number[] = []
      const coneY: number[] = []
      const coneZ: number[] = []
      const coneU: number[] = []
      const coneV: number[] = []
      const coneW: number[] = []
      const coneColor: number[] = []
      const step = Math.max(1, Math.floor(Math.min(grid.rows, grid.cols) / 7))
      const length = 0.22
      for (let i = region.rowStart; i <= region.rowEnd; i += step) {
        for (let j = region.colStart; j <= region.colEnd; j += step) {
          const px = grid.x[i]?.[j]
          const py = grid.y[i]?.[j]
          const pz = grid.z[i]?.[j]
          const nx = grid.nx[i]?.[j]
          const ny = grid.ny[i]?.[j]
          const nz = grid.nz[i]?.[j]
          const norm = Math.sqrt(nx * nx + ny * ny + nz * nz)
          if (
            ![px, py, pz, nx, ny, nz].every(
              (value) => typeof value === 'number' && Number.isFinite(value)
            ) ||
            norm < 1e-12
          ) {
            continue
          }
          const fx = grid.Fp[i][j]
          const fy = grid.Fq[i][j]
          const fz = grid.Fr[i][j]
          const magnitude = Math.sqrt(fx * fx + fy * fy + fz * fz)
          const cosine = magnitude > 1e-12 ? (fx * nx + fy * ny + fz * nz) / (magnitude * norm) : 0
          coneX.push(px)
          coneY.push(py)
          coneZ.push(pz)
          coneU.push((nx / norm) * length)
          coneV.push((ny / norm) * length)
          coneW.push((nz / norm) * length)
          coneColor.push(cosine)
        }
      }
      if (coneX.length > 0) {
        plots.push({
          type: 'cone',
          x: coneX,
          y: coneY,
          z: coneZ,
          u: coneU,
          v: coneV,
          w: coneW,
          color: coneColor,
          colorscale: NORMAL_SCALE,
          cmin: -1,
          cmax: 1,
          showscale: false,
          showlegend: false,
          sizemode: 'absolute',
          sizeref: 0.3,
          // 箭头从曲面点往外长：用 tail 锚点，否则锥体朝曲面内部延伸会被挡住
          anchor: 'tail',
          hovertemplate: '法向量 · cosθ = %{color:.2f}<extra></extra>',
        })
      }
    }

    // 曲面上的向量场箭头
    if (state.showField) {
      const coneX: number[] = []
      const coneY: number[] = []
      const coneZ: number[] = []
      const coneU: number[] = []
      const coneV: number[] = []
      const coneW: number[] = []
      const step = Math.max(1, Math.floor(Math.min(grid.rows, grid.cols) / 7))
      const length = 0.18
      for (let i = region.rowStart; i <= region.rowEnd; i += step) {
        for (let j = region.colStart; j <= region.colEnd; j += step) {
          const px = grid.x[i]?.[j]
          const py = grid.y[i]?.[j]
          const pz = grid.z[i]?.[j]
          const fx = grid.Fp[i]?.[j]
          const fy = grid.Fq[i]?.[j]
          const fz = grid.Fr[i]?.[j]
          if (
            ![px, py, pz, fx, fy, fz].every(
              (value) => typeof value === 'number' && Number.isFinite(value)
            )
          ) {
            continue
          }
          const magnitude = Math.sqrt(fx * fx + fy * fy + fz * fz)
          if (magnitude < 1e-9) continue
          coneX.push(px)
          coneY.push(py)
          coneZ.push(pz)
          coneU.push((fx / magnitude) * length)
          coneV.push((fy / magnitude) * length)
          coneW.push((fz / magnitude) * length)
        }
      }
      if (coneX.length > 0) {
        plots.push({
          type: 'cone',
          x: coneX,
          y: coneY,
          z: coneZ,
          u: coneU,
          v: coneV,
          w: coneW,
          color: MALACHITE,
          showscale: false,
          showlegend: false,
          sizemode: 'absolute',
          sizeref: 0.28,
          anchor: 'tail',
          hovertemplate: '向量场 F<extra></extra>',
        })
      }
    }

    // 铺开的前沿：一条线 + 一个法向量标注
    const frontier: number[] = []
    const frontierY: number[] = []
    const frontierZ: number[] = []
    for (let j = region.colStart; j <= region.colEnd; j += 1) {
      frontier.push(grid.x[filledRows]?.[j])
      frontierY.push(grid.y[filledRows]?.[j])
      frontierZ.push(grid.z[filledRows]?.[j])
    }
    if (frontier.every((value) => typeof value === 'number' && Number.isFinite(value))) {
      plots.push({
        type: 'scatter3d',
        mode: 'lines',
        x: frontier,
        y: frontierY,
        z: frontierZ,
        line: { color: CINNABAR, width: 3 },
        showlegend: false,
        hoverinfo: 'skip',
      })

      const mid = Math.floor((region.colStart + region.colEnd) / 2)
      const nx = grid.nx[filledRows]?.[mid] ?? 0
      const ny = grid.ny[filledRows]?.[mid] ?? 0
      const nz = grid.nz[filledRows]?.[mid] ?? 0
      const norm = Math.sqrt(nx * nx + ny * ny + nz * nz)
      // 铺开起点落在球面/圆锥的顶点时法向量无定义（r_u × r_v = 0），此时不标 n̂，避免出现 (0, 0, 0)
      if (norm > 1e-9) {
        plots.push({
          type: 'scatter3d',
          mode: 'markers+text',
          x: [grid.x[filledRows]?.[mid]],
          y: [grid.y[filledRows]?.[mid]],
          z: [grid.z[filledRows]?.[mid]],
          text: [`n̂ = (${fmt(nx / norm, 2)}, ${fmt(ny / norm, 2)}, ${fmt(nz / norm, 2)})`],
          textposition: 'top center',
          textfont: { family: PLOT_SERIF, size: 11, color: INK },
          marker: { size: 6, color: CINNABAR },
          showlegend: false,
          hoverinfo: 'skip',
        })
      }
    }

    return plots
  }, [grid, result, filledRows, region, state.showNormal, state.showField])

  // ============ 布局 ============

  const axisRanges = useMemo(() => {
    if (!grid) {
      return {
        x: [-1.5, 1.5] as [number, number],
        y: [-1.5, 1.5] as [number, number],
        z: [-1.5, 1.5] as [number, number],
      }
    }
    const collect = (values: number[][]) => {
      let min = Number.POSITIVE_INFINITY
      let max = Number.NEGATIVE_INFINITY
      for (let i = region.rowStart; i <= region.rowEnd; i += 1) {
        for (let j = region.colStart; j <= region.colEnd; j += 1) {
          const value = values[i]?.[j]
          if (typeof value === 'number' && Number.isFinite(value)) {
            min = Math.min(min, value)
            max = Math.max(max, value)
          }
        }
      }
      if (!Number.isFinite(min) || !Number.isFinite(max)) return [-1.5, 1.5] as [number, number]
      const pad = Math.max((max - min) * 0.18, 0.25)
      return [min - pad, max + pad] as [number, number]
    }
    return {
      x: collect(grid.x),
      y: collect(grid.y),
      z: collect(grid.z),
    }
  }, [grid, region])

  const annotations = useMemo(() => {
    if (!result) return []
    const formula =
      state.integralKind === 'second'
        ? '∬_S F·n̂ dS'
        : state.firstIntegrand === 'field'
          ? '∬_S |F| dS'
          : '∬_S c dS'
    const averageLabel =
      state.integralKind === 'second' ? '⟨F·n̂⟩' : state.firstIntegrand === 'field' ? '⟨|F|⟩' : '⟨c⟩'
    return [
      {
        ...labelStyle(INK, {
          xref: 'paper',
          yref: 'paper',
          x: 0.01,
          y: 0.99,
          xanchor: 'left',
          yanchor: 'top',
          align: 'left',
        }),
        text: `${formula}<br>面积 A = <b>${fmt(result.area)}</b>，通量 Φ = <b>${fmt(result.flux)}</b>`,
      },
      {
        ...labelStyle(INK_2, {
          xref: 'paper',
          yref: 'paper',
          x: 0.99,
          y: 0.99,
          xanchor: 'right',
          yanchor: 'top',
          align: 'right',
        }),
        text: `${averageLabel} = <b>${fmt(result.average)}</b><br>⟨cosθ⟩ = <b>${fmt(result.cosMean)}</b>`,
      },
      {
        ...labelStyle(CINNABAR, {
          xref: 'paper',
          yref: 'paper',
          x: 0.01,
          y: 0.01,
          xanchor: 'left',
          yanchor: 'bottom',
          align: 'left',
        }),
        text: `已铺开 ${Math.round(filledRatio * 100)}%，累计 = <b>${fmt(partial?.integral ?? null)}</b>`,
      },
    ]
  }, [result, state.integralKind, state.firstIntegrand, filledRatio, partial])

  const layout = useMemo(
    (): Partial<Layout> => ({
      title: {
        text: `曲面积分 · ${SURFACE_LABELS[state.surfaceKind]} · ${
          state.orientation === 'outward'
            ? state.surfaceKind === 'graph'
              ? '上侧'
              : '外法向'
            : state.surfaceKind === 'graph'
              ? '下侧'
              : '内法向'
        }`,
        font: { family: PLOT_SERIF, size: 15, color: INK },
      },
      scene: {
        xaxis: {
          title: 'x' as unknown as Partial<DataTitle>,
          range: sceneView?.x ?? axisRanges.x,
        },
        yaxis: {
          title: 'y' as unknown as Partial<DataTitle>,
          range: sceneView?.y ?? axisRanges.y,
        },
        zaxis: {
          title: 'z' as unknown as Partial<DataTitle>,
          range: sceneView?.z ?? axisRanges.z,
        },
        aspectmode: 'cube',
        // plotly 的 Camera 类型里没有 uirevision，但场景相机确实支持这个字段
        camera: {
          eye: { x: 1.6, y: 1.6, z: 1.1 },
          uirevision: 'surface-camera',
        } as Partial<Camera> & { uirevision?: string },
      },
      margin: { t: 44, r: 16, b: 24, l: 16 },
      showlegend: false,
      // 动画重绘与重新取数时保留用户自己的缩放与相机
      uirevision: `surface-${state.surfaceKind}-${state.surfaceRadius}-${state.surfaceA}-${state.surfaceB}-${state.half}-${state.orientation}-${state.graphRadius}-${state.graphShape}-${state.resolution}`,
      annotations,
    }),
    [state, axisRanges, sceneView, annotations]
  )

  const handleRelayout = (event: PlotRelayoutEvent) => {
    const generic = readViewRange(event as unknown as Record<string, unknown>, null)
    if (generic === 'reset') {
      setSceneView(null)
      return
    }
    const next = readSceneView(event as unknown as Record<string, unknown>)
    if (next === 'reset') {
      setSceneView(null)
      return
    }
    if (next) setSceneView(next)
  }

  // ============ 预设操作 ============

  const applyVectorField = (preset: VectorFieldPreset) => {
    setState((prev) => ({ ...prev, P: preset.P, Q: preset.Q, R: preset.R }))
  }

  const applySurface = (preset: SurfacePreset) => {
    setState((prev) => {
      const next: SurfaceIntegralState = { ...prev, surfaceKind: preset.id as SurfaceKind }
      if (preset.id === 'sphere' || preset.id === 'cylinder') {
        next.surfaceRadius = preset.parametric.params.r ?? 1
      } else if (preset.id === 'plane') {
        next.surfaceA = preset.parametric.params.a ?? 0.5
        next.surfaceB = preset.parametric.params.b ?? 0.5
      }
      next.half = 'full'
      return next
    })
  }

  const applyScenario = (preset: ScenarioPreset) => {
    setState((prev) => ({
      ...prev,
      P: preset.field.P,
      Q: preset.field.Q,
      R: preset.field.R,
      surfaceKind: preset.surfaceKind,
      orientation: preset.orientation,
      half: preset.half,
      surfaceRadius: preset.radius ?? prev.surfaceRadius,
      graphExpression: preset.graphExpression ?? prev.graphExpression,
      graphShape: preset.graphShape ?? prev.graphShape,
      integralKind: preset.integralKind ?? prev.integralKind,
    }))
  }

  // ============ 说明文案 ============

  const surfaceName = useMemo(() => {
    if (state.surfaceKind === 'sphere') return `球面 r = ${fmt(state.surfaceRadius, 2)}`
    if (state.surfaceKind === 'cylinder') return `圆柱面 r = ${fmt(state.surfaceRadius, 2)}`
    if (state.surfaceKind === 'paraboloid') return '抛物面 z = x² + y²'
    if (state.surfaceKind === 'cone') return '圆锥面 z = √(x² + y²)'
    if (state.surfaceKind === 'plane') {
      return `平面 z = ${fmt(state.surfaceA, 2)}x + ${fmt(state.surfaceB, 2)}y`
    }
    return `显式曲面 z = ${state.graphExpression}`
  }, [state])

  const regionLabel = useMemo(() => {
    const halfText = HALF_LABELS[state.half]
    if (state.surfaceKind === 'graph' && state.graphShape === 'disk') {
      return `${halfText} · 圆盘投影半径 ${fmt(state.graphRadius, 2)}`
    }
    return halfText
  }, [state])

  const notes = useMemo((): string[] => {
    const list: string[] = []
    if (grid) {
      list.push(
        `曲面网格、法向量、曲面上的场值与通量密度来自${grid.source}；面积、第一类积分、被积函数均值、夹角余弦与动画累计均由页面本地按梯形法计算。`
      )
    }
    if (backendComparison) {
      list.push(
        `后端通量 ${fmt(backendComparison.backend)}，页面本地重算 ${fmt(
          backendComparison.local
        )}，相对差 ${fmt(backendComparison.relative, 8)}（同一套梯形权重，差异来自浮点舍入）。`
      )
    }
    if (state.half !== 'full') {
      list.push(
        '当前只取了曲面的半边，通量由本地积分在子区域上重算，后端返回的仍是整张曲面的结果。'
      )
    }
    if (state.surfaceKind === 'graph') {
      list.push('显式曲面 z = f(x,y) 后端不支持，网格、法向量与两类积分全部由页面本地计算。')
    }
    if (state.surfaceKind === 'graph' && state.graphShape === 'disk') {
      list.push('圆盘投影按每个格点所属小矩形落在圆内的比例计权，属于近似裁剪。')
    }
    if (convergence && !convergence.converged) {
      list.push(
        `当前网格密度下积分尚未收敛（与粗网格相差 ${fmt(
          convergence.relative,
          3
        )}），请调大「网格密度」再看结果。`
      )
    } else if (convergence) {
      list.push(
        `当前网格与粗网格的结果相差 ${fmt(
          convergence.relative,
          4
        )}，这是数值积分的截断误差；网格越密，这个差越小。`
      )
    }
    if (state.resolution > 45) {
      list.push('网格密度较高，三维重绘与动画可能变慢。')
    }
    if (state.integralKind === 'first' && state.firstIntegrand === 'field') {
      list.push('第一类曲面积分的被积函数取向量场的模长 |F(x,y,z)|，它与曲面的定向无关。')
    }
    if (state.integralKind === 'first' && state.firstIntegrand === 'constant') {
      list.push(
        '第一类曲面积分的被积函数取常数 c，此时 ∬_S c dS = c · 面积，可用来核对面积是否算对。'
      )
    }
    return list
  }, [grid, backendComparison, state, convergence])

  // ============ 读数条 ============

  const renderReadout = () => {
    if (!result) return null
    const averageLabel =
      state.integralKind === 'second' ? '⟨F·n̂⟩' : state.firstIntegrand === 'field' ? '⟨|F|⟩' : '⟨c⟩'
    return (
      <div className="viz-readout" aria-label="曲面积分实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">
            {state.integralKind === 'second'
              ? '第二类曲面积分（通量）'
              : '第一类曲面积分（对面积）'}
          </span>
          <span className="viz-readout-formula">
            {state.integralKind === 'second'
              ? '∬_S F·n̂ dS = ∬_S (P dy dz + Q dz dx + R dx dy)'
              : '∬_S f dS，f = |F(x, y, z)| 或常数 c'}
          </span>
        </div>

        <span className="viz-readout-side" style={{ color: INDIGO }}>
          {SURFACE_LABELS[state.surfaceKind]} · {regionLabel}
        </span>
        <span className="viz-readout-cell">
          面积 A = <b>{fmt(result.area)}</b>
        </span>
        <span className="viz-readout-cell">
          通量 Φ = <b>{fmt(result.flux)}</b>
        </span>
        <span className={'viz-readout-cell ' + statusText.tone}>{statusText.text}</span>

        <span className="viz-readout-side" style={{ color: PURPLE }}>
          被积函数与夹角
        </span>
        <span className="viz-readout-cell">
          {averageLabel} = <b>{fmt(result.average)}</b>
        </span>
        <span className="viz-readout-cell">
          ⟨cosθ⟩ = <b>{fmt(result.cosMean)}</b>
        </span>
        <span className={'viz-readout-cell ' + convergenceText.tone}>{convergenceText.text}</span>
      </div>
    )
  }

  const hasData = Boolean(grid && result)
  const displayError = error ?? localError

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '曲面积分' },
        ]}
        title="曲面积分可视化"
      />

      <VisualizationWorkspace
        moduleId="surface-integral"
        visualizationTitle="曲面积分可视化"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="选择积分类型、曲面、向量场与网格密度"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!hasData}
                >
                  {isPlaying ? '暂停' : '播放铺开动画'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={!hasData}
                >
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
                    onChange={(e) => seekProgress(parseFloat(e.target.value))}
                    disabled={!hasData}
                  />
                </div>
              </div>
            }
          >
            <CollapsibleSection title="积分类型">
              <div className="form-group">
                <label>曲面积分类别</label>
                <select
                  value={state.integralKind}
                  onChange={(e) =>
                    handleStateChange('integralKind', e.target.value as IntegralKind)
                  }
                >
                  <option value="second">第二类（对坐标 / 通量）</option>
                  <option value="first">第一类（对面积）</option>
                </select>
              </div>
              {state.integralKind === 'first' && (
                <>
                  <div className="form-group">
                    <label>第一类被积函数</label>
                    <select
                      value={state.firstIntegrand}
                      onChange={(e) =>
                        handleStateChange('firstIntegrand', e.target.value as 'field' | 'constant')
                      }
                    >
                      <option value="field">场强模长 |F(x, y, z)|</option>
                      <option value="constant">常数 c</option>
                    </select>
                  </div>
                  {state.firstIntegrand === 'constant' && (
                    <div className="form-group">
                      <label>常数 c = {state.firstConstant}</label>
                      <input
                        type="range"
                        min="-2"
                        max="2"
                        step="0.1"
                        value={state.firstConstant}
                        onChange={(e) =>
                          handleStateChange('firstConstant', parseFloat(e.target.value))
                        }
                      />
                    </div>
                  )}
                </>
              )}
            </CollapsibleSection>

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
                <div className="limit-example-chips">
                  {VECTOR_FIELD_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      className={
                        'limit-example-chip ' +
                        (state.P === preset.P && state.Q === preset.Q && state.R === preset.R
                          ? 'active'
                          : '')
                      }
                      onClick={() => applyVectorField(preset)}
                      title={preset.description}
                    >
                      <span className="limit-example-name">{preset.name}</span>
                      <span className="limit-example-desc">{preset.description}</span>
                    </button>
                  ))}
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="曲面">
              <div className="form-group">
                <label>曲面类型</label>
                <select
                  value={state.surfaceKind}
                  onChange={(e) => handleStateChange('surfaceKind', e.target.value as SurfaceKind)}
                >
                  {surfacePresets.map((preset) => (
                    <option key={preset.id} value={preset.id}>
                      {preset.name}
                    </option>
                  ))}
                  <option value="graph">显式曲面 z = f(x, y)</option>
                </select>
              </div>

              {(state.surfaceKind === 'sphere' || state.surfaceKind === 'cylinder') && (
                <div className="form-group">
                  <label>半径 r = {fmt(state.surfaceRadius, 2)}</label>
                  <input
                    type="range"
                    min="0.2"
                    max="2.5"
                    step="0.1"
                    value={state.surfaceRadius}
                    onChange={(e) => handleStateChange('surfaceRadius', parseFloat(e.target.value))}
                  />
                </div>
              )}

              {state.surfaceKind === 'plane' && (
                <>
                  <div className="form-group">
                    <label>系数 a = {fmt(state.surfaceA, 2)}</label>
                    <input
                      type="range"
                      min="-1.5"
                      max="1.5"
                      step="0.1"
                      value={state.surfaceA}
                      onChange={(e) => handleStateChange('surfaceA', parseFloat(e.target.value))}
                    />
                  </div>
                  <div className="form-group">
                    <label>系数 b = {fmt(state.surfaceB, 2)}</label>
                    <input
                      type="range"
                      min="-1.5"
                      max="1.5"
                      step="0.1"
                      value={state.surfaceB}
                      onChange={(e) => handleStateChange('surfaceB', parseFloat(e.target.value))}
                    />
                  </div>
                </>
              )}

              {state.surfaceKind === 'graph' && (
                <>
                  <div className="form-group">
                    <label>曲面 z = f(x, y) =</label>
                    <input
                      type="text"
                      value={state.graphExpression}
                      onChange={(e) => handleStateChange('graphExpression', e.target.value)}
                      placeholder="例如: x**2 + y**2"
                    />
                  </div>
                  <div className="form-group">
                    <label>投影区域形状</label>
                    <select
                      value={state.graphShape}
                      onChange={(e) =>
                        handleStateChange('graphShape', e.target.value as GraphShape)
                      }
                    >
                      <option value="square">方形区域</option>
                      <option value="disk">圆盘区域</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label>投影半径 R = {fmt(state.graphRadius, 2)}</label>
                    <input
                      type="range"
                      min="0.2"
                      max="2.5"
                      step="0.1"
                      value={state.graphRadius}
                      onChange={(e) => handleStateChange('graphRadius', parseFloat(e.target.value))}
                    />
                  </div>
                </>
              )}

              <div className="form-group">
                <label>取哪一部分</label>
                <select
                  value={state.half}
                  onChange={(e) => handleStateChange('half', e.target.value as HalfChoice)}
                  disabled={!HALF_CAPABLE.includes(state.surfaceKind)}
                >
                  <option value="full">整张曲面</option>
                  <option value="upper">上半部分</option>
                  <option value="lower">下半部分</option>
                </select>
                {!HALF_CAPABLE.includes(state.surfaceKind) && (
                  <div className="form-helper">只有球面与圆柱面能取上半 / 下半。</div>
                )}
              </div>

              <div className="form-group">
                <label>法向量方向</label>
                <select
                  value={state.orientation}
                  onChange={(e) =>
                    handleStateChange('orientation', e.target.value as 'outward' | 'inward')
                  }
                >
                  <option value="outward">
                    {state.surfaceKind === 'graph' ? '上侧（法向 z 分量为正）' : '外法向（向外）'}
                  </option>
                  <option value="inward">
                    {state.surfaceKind === 'graph' ? '下侧（法向 z 分量为负）' : '内法向（向内）'}
                  </option>
                </select>
              </div>

              <div className="form-group">
                <label>网格密度 n = {state.resolution}</label>
                <input
                  type="range"
                  min="10"
                  max="60"
                  step="2"
                  value={state.resolution}
                  onChange={(e) => handleStateChange('resolution', parseInt(e.target.value, 10))}
                />
                <div
                  className="form-helper"
                  style={{ display: 'flex', justifyContent: 'space-between' }}
                >
                  <span>10（粗）</span>
                  <span>30</span>
                  <span>60（细）</span>
                </div>
              </div>

              <div className="form-group">
                <label>预设曲面</label>
                <div className="limit-example-chips">
                  {surfacePresets.map((preset) => (
                    <button
                      key={preset.id}
                      className={
                        'limit-example-chip ' + (state.surfaceKind === preset.id ? 'active' : '')
                      }
                      onClick={() => applySurface(preset)}
                      title={preset.description}
                    >
                      <span className="limit-example-name">{preset.name}</span>
                      <span className="limit-example-desc">{preset.description}</span>
                    </button>
                  ))}
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="典型情形与反例">
              <div className="form-group">
                <label>一次设定场、曲面与取向</label>
                <div className="limit-example-chips">
                  {SCENARIO_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      className="limit-example-chip"
                      onClick={() => applyScenario(preset)}
                      title={preset.description}
                    >
                      <span className="limit-example-name">{preset.name}</span>
                      <span className="limit-example-desc">{preset.description}</span>
                    </button>
                  ))}
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="显示选项">
              <div className="form-group">
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input
                    type="checkbox"
                    checked={state.showNormal}
                    onChange={(e) => handleStateChange('showNormal', e.target.checked)}
                  />
                  显示单位法向量
                </label>
              </div>
              <div className="form-group">
                <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                  <input
                    type="checkbox"
                    checked={state.showField}
                    onChange={(e) => handleStateChange('showField', e.target.checked)}
                  />
                  显示曲面上的向量场
                </label>
              </div>
            </CollapsibleSection>
          </ControlPanel>
        }
        visualization={
          <>
            {displayError && <ErrorState message={displayError} />}
            {loading && !hasData && <LoadingState text="正在计算曲面积分..." />}

            {hasData ? (
              <VisualizationCard
                title={surfaceName}
                subtitle={
                  state.integralKind === 'second'
                    ? `∬_S F·n̂ dS = ${fmt(result?.integral ?? null)}；区域：${regionLabel}`
                    : `∬_S f dS = ${fmt(result?.integral ?? null)}；区域：${regionLabel}`
                }
                loading={loading}
                rightAction={
                  <span
                    className={
                      'limit-status-badge ' + (statusText.tone === 'ok' ? 'success' : 'warning')
                    }
                  >
                    {statusText.text}
                  </span>
                }
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={traces as unknown as PlotParams['data']}
                      layout={layout}
                      config={{ responsive: true, scrollZoom: true }}
                      onRelayout={handleRelayout}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                </div>
              </VisualizationCard>
            ) : (
              !loading &&
              !displayError && (
                <div className="empty-state">
                  <div className="empty-state-icon">📐</div>
                  <p>选择曲面与向量场后开始计算曲面积分</p>
                </div>
              )
            )}
          </>
        }
        infoPanels={
          <>
            <div className="info-panel">
              <h4>两类曲面积分的区别</h4>
              <p>
                <strong>第一类（对面积）</strong>：∬_S f(x,y,z) dS，被积函数是标量函数，结果与曲面的
                <strong>定向无关</strong>，把法向反过来数值不变。本页取 f = |F| 或常数 c。
              </p>
              <p>
                <strong>第二类（对坐标 / 通量）</strong>：∬_S P dy dz + Q dz dx + R dx dy = ∬_S F·n̂
                dS，被积函数是向量场与<strong>有向面积元</strong>的点积，与定向有关， 法向取反数值
                <strong>变号</strong>。
              </p>
              {result && (
                <p>
                  当前两种积分：∬_S |F| dS = <b>{fmt(result.first)}</b>，∬_S F·n̂ dS ={' '}
                  <b>{fmt(result.flux)}</b>。
                </p>
              )}
            </div>

            <div className="info-panel">
              <h4>当前状态</h4>
              <p>曲面：{surfaceName}</p>
              <p>区域：{regionLabel}</p>
              <p>
                法向：
                {state.orientation === 'outward'
                  ? state.surfaceKind === 'graph'
                    ? '上侧'
                    : '外法向'
                  : state.surfaceKind === 'graph'
                    ? '下侧'
                    : '内法向'}
              </p>
              <p>
                面积 A = <b>{fmt(result?.area ?? null)}</b>，通量 Φ ={' '}
                <b>{fmt(result?.flux ?? null)}</b>
              </p>
              <p>
                被积函数均值 = <b>{fmt(result?.average ?? null)}</b>，夹角余弦均值 ={' '}
                <b>{fmt(result?.cosMean ?? null)}</b>
              </p>
              <p>
                通量方向：<b>{statusText.text}</b>；网格收敛：<b>{convergenceText.text}</b>
              </p>
            </div>

            <div className="info-panel">
              <h4>颜色与符号约定</h4>
              <p>
                <span
                  className="guide-readout-swatch"
                  style={{ backgroundColor: CINNABAR }}
                  aria-hidden="true"
                />{' '}
                朱砂箭头：法向与向量场同向（向外穿出）
              </p>
              <p>
                <span
                  className="guide-readout-swatch"
                  style={{ backgroundColor: AZURITE }}
                  aria-hidden="true"
                />{' '}
                靛青箭头：法向与向量场反向（向内穿入）
              </p>
              <p>
                <span
                  className="guide-readout-swatch"
                  style={{ backgroundColor: INK_3 }}
                  aria-hidden="true"
                />{' '}
                墨灰箭头：近似相切（cosθ ≈ 0）
              </p>
              <p>
                <span
                  className="guide-readout-swatch"
                  style={{ backgroundColor: MALACHITE }}
                  aria-hidden="true"
                />{' '}
                绿松石箭头：曲面上的向量场 F
              </p>
              <p>朱砂粗线：铺开动画当前扫到的前沿；曲面颜色按高度 z 深浅。</p>
            </div>

            <div className="info-panel">
              <h4>数学公式</h4>
              <div style={{ fontSize: '0.875rem' }}>
                <p>第二类：∬_S F·dS = ∬_S (P dy dz + Q dz dx + R dx dy)</p>
                <p>参数化：dS = |r_u × r_v| du dv，n̂ = (r_u × r_v) / |r_u × r_v|</p>
                <p>第一类：∬_S f dS，f 为标量函数</p>
                <p>显式曲面 z = f(x,y)：dS = √(1 + fₓ² + fᵧ²) dx dy，投影到 xy 平面</p>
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
