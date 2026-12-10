/**
 * 定积分的应用
 *
 * 这一页把定积分的几个经典应用放在同一套控件里切换：
 *   1. 平面图形面积  A = ∫|f − g| dx（区间内有交点时自动分段，这是最常见的坑）
 *   2. 旋转体体积    圆盘法 V = π∫f² dx；壳层法 V = 2π∫|x||f| dx
 *   3. 曲线弧长      L = ∫√(1 + f′²) dx（f′ 用中心差分数值求导）
 *   4. 区间平均值    f̄ = (1/(b − a)) ∫f dx（与积分中值定理呼应）
 *   5. 变力做功      W = ∫F(x) dx
 *
 * 后端没有「定积分应用」的专用接口，因此所有数值都在页面里用复合辛普森公式
 * （固定分段数 n）本地算出来，不请求后端；说明栏里如实标注这一点。
 */

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import TabBar from '../components/TabBar'
import ErrorState from '../components/ErrorState'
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
  PLOT_SERIF,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'

/* =========================================================
   零、绘图类型：只写本页真正用到的字段
   ========================================================= */

/**
 * 一条二维 trace 的描述：只写本页真正用到的字段。
 * plotly 的 Data 是庞大的联合类型，页面里的字面量直接标注满足不了，
 * 这里用本页自己的宽松描述，交给 Plot 组件时统一断言。
 */
interface Trace {
  x?: Array<number | null>
  y?: Array<number | null>
  type?: string
  mode?: string
  name?: string
  line?: { color?: string; width?: number; dash?: string }
  fill?: string
  fillcolor?: string
  hoverinfo?: string
  showlegend?: boolean
  yaxis?: string
}

/** 三维旋转体曲面的一条 trace */
interface SurfaceTrace {
  type: 'surface'
  x: number[]
  y: number[]
  z: number[][]
  colorscale: Array<[number, string]>
  showscale: boolean
  opacity: number
  name: string
  hoverinfo: string
  showlegend: boolean
}

/** 标注：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

/* =========================================================
   一、表达式求值：白名单解析器，不用 eval
   ========================================================= */

type Expression = (x: number) => number

class ExpressionError extends Error {}

const ALLOWED_FUNCTIONS: Record<string, (v: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  exp: Math.exp,
  log: Math.log,
  sqrt: Math.sqrt,
  abs: Math.abs,
}

const ALLOWED_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
}

interface Token {
  kind: 'num' | 'id' | 'op'
  text: string
  value?: number
}

function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1
      continue
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(source[i + 1] ?? ''))) {
      let j = i
      while (j < source.length && /[0-9.]/.test(source[j])) j += 1
      const raw = source.slice(i, j)
      const value = Number(raw)
      if (!Number.isFinite(value)) throw new ExpressionError(`无法识别的数字「${raw}」`)
      tokens.push({ kind: 'num', text: raw, value })
      i = j
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i
      while (j < source.length && /[A-Za-z0-9_]/.test(source[j])) j += 1
      tokens.push({ kind: 'id', text: source.slice(i, j) })
      i = j
      continue
    }
    if (ch === '*' && source[i + 1] === '*') {
      tokens.push({ kind: 'op', text: '**' })
      i += 2
      continue
    }
    if (ch === '^') {
      // ^ 视为幂运算，与 ** 等价
      tokens.push({ kind: 'op', text: '**' })
      i += 1
      continue
    }
    if ('+-*/()'.includes(ch)) {
      tokens.push({ kind: 'op', text: ch })
      i += 1
      continue
    }
    throw new ExpressionError(`表达式里含有不允许的字符「${ch}」`)
  }
  return tokens
}

class ExpressionParser {
  private tokens: Token[]

  private pos = 0

  constructor(tokens: Token[]) {
    this.tokens = tokens
  }

  parse(): Expression {
    if (this.tokens.length === 0) throw new ExpressionError('表达式是空的')
    const node = this.parseExpr()
    if (this.pos < this.tokens.length) {
      throw new ExpressionError(`表达式末尾有多余内容「${this.tokens[this.pos].text}」`)
    }
    return node
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos]
  }

  private parseExpr(): Expression {
    let left = this.parseTerm()
    for (;;) {
      const token = this.peek()
      if (!token || token.kind !== 'op' || (token.text !== '+' && token.text !== '-')) break
      this.pos += 1
      const right = this.parseTerm()
      const a = left
      const b = right
      left = token.text === '+' ? (x: number) => a(x) + b(x) : (x: number) => a(x) - b(x)
    }
    return left
  }

  private parseTerm(): Expression {
    let left = this.parseUnary()
    for (;;) {
      const token = this.peek()
      if (!token || token.kind !== 'op' || (token.text !== '*' && token.text !== '/')) break
      this.pos += 1
      const right = this.parseUnary()
      const a = left
      const b = right
      left = token.text === '*' ? (x: number) => a(x) * b(x) : (x: number) => a(x) / b(x)
    }
    return left
  }

  private parseUnary(): Expression {
    const token = this.peek()
    if (token && token.kind === 'op' && (token.text === '-' || token.text === '+')) {
      this.pos += 1
      const operand = this.parseUnary()
      if (token.text === '-') return (x: number) => -operand(x)
      return operand
    }
    return this.parsePower()
  }

  private parsePower(): Expression {
    const base = this.parsePrimary()
    const token = this.peek()
    if (token && token.kind === 'op' && token.text === '**') {
      this.pos += 1
      const exponent = this.parseUnary()
      return (x: number) => Math.pow(base(x), exponent(x))
    }
    return base
  }

  private parsePrimary(): Expression {
    const token = this.tokens[this.pos]
    if (!token) throw new ExpressionError('表达式不完整')
    if (token.kind === 'num') {
      this.pos += 1
      const constant = token.value ?? 0
      return () => constant
    }
    if (token.kind === 'id') {
      this.pos += 1
      const name = token.text.toLowerCase()
      if (name === 'x') return (x: number) => x
      if (name === 'ln') {
        const arg = this.readCallArgument('ln')
        return (x: number) => Math.log(arg(x))
      }
      if (name in ALLOWED_CONSTANTS) {
        const constant = ALLOWED_CONSTANTS[name]
        return () => constant
      }
      if (name in ALLOWED_FUNCTIONS) {
        const fn = ALLOWED_FUNCTIONS[name]
        const arg = this.readCallArgument(token.text)
        return (x: number) => fn(arg(x))
      }
      throw new ExpressionError(
        `未知的函数或符号「${token.text}」，可用函数：${Object.keys(ALLOWED_FUNCTIONS).join('、')}`
      )
    }
    if (token.kind === 'op' && token.text === '(') {
      this.pos += 1
      const inner = this.parseExpr()
      const close = this.tokens[this.pos]
      if (!close || close.kind !== 'op' || close.text !== ')') {
        throw new ExpressionError('括号没有闭合')
      }
      this.pos += 1
      return inner
    }
    throw new ExpressionError(`无法解析的符号「${token.text}」`)
  }

  /** 读出「函数名 ( 实参 )」 */
  private readCallArgument(name: string): Expression {
    const open = this.tokens[this.pos]
    if (!open || open.kind !== 'op' || open.text !== '(') {
      throw new ExpressionError(`函数 ${name} 后面需要一对括号，例如 ${name}(x)`)
    }
    this.pos += 1
    const arg = this.parseExpr()
    const close = this.tokens[this.pos]
    if (!close || close.kind !== 'op' || close.text !== ')') {
      throw new ExpressionError(`函数 ${name} 的括号没有闭合`)
    }
    this.pos += 1
    return arg
  }
}

function compileExpression(source: string): Expression {
  const trimmed = source.trim()
  if (!trimmed) throw new ExpressionError('请输入表达式')
  return new ExpressionParser(tokenize(trimmed)).parse()
}

/** 表达式能否被本页的解析器接受：分享链接里的坏表达式回退到默认，而不是把页面带进报错态 */
function isParsableExpression(source: string): boolean {
  try {
    compileExpression(source)
    return true
  } catch {
    return false
  }
}

/* =========================================================
   二、数值积分：复合辛普森公式（固定分段数）
   ========================================================= */

/** 辛普森公式要求分段数为偶数 */
function evenCount(n: number, min = 2): number {
  let count = Math.max(min, Math.round(n))
  if (count % 2 !== 0) count += 1
  return count
}

/** 复合辛普森公式；被积函数在区间内任一点无定义时返回 null */
function compositeSimpson(
  fn: (x: number) => number,
  a: number,
  b: number,
  n: number
): number | null {
  if (a === b) return 0
  const steps = evenCount(n)
  const h = (b - a) / steps
  const first = fn(a)
  const last = fn(b)
  if (!Number.isFinite(first) || !Number.isFinite(last)) return null
  let sum = first + last
  for (let i = 1; i < steps; i += 1) {
    const value = fn(a + i * h)
    if (!Number.isFinite(value)) return null
    sum += (i % 2 === 1 ? 4 : 2) * value
  }
  return (h / 3) * sum
}

/** 求 f − g 在 [a, b] 内的交点（等距扫描 + 二分细化） */
function findCrossings(
  f: Expression,
  g: Expression,
  a: number,
  b: number,
  samples = 800
): number[] {
  const diff = (x: number) => f(x) - g(x)
  const found: number[] = []
  const h = (b - a) / samples
  let prevX = a
  let prevY = diff(a)
  for (let i = 1; i <= samples; i += 1) {
    const x = a + i * h
    const y = diff(x)
    if (Number.isFinite(prevY) && Number.isFinite(y)) {
      if (prevY === 0) {
        found.push(prevX)
      } else if ((prevY > 0 && y < 0) || (prevY < 0 && y > 0)) {
        let lo = prevX
        let hi = x
        let flo = prevY
        for (let k = 0; k < 60; k += 1) {
          const mid = (lo + hi) / 2
          const fm = diff(mid)
          if (!Number.isFinite(fm)) break
          if ((flo > 0 && fm > 0) || (flo < 0 && fm < 0)) {
            lo = mid
            flo = fm
          } else {
            hi = mid
          }
        }
        found.push((lo + hi) / 2)
      }
    }
    prevX = x
    prevY = y
  }
  // 去掉重复交点（端点处可能被记录两次）
  const unique: number[] = []
  found.forEach((value) => {
    if (unique.every((other) => Math.abs(other - value) > 1e-9)) unique.push(value)
  })
  return unique.sort((p, q) => p - q)
}

/* =========================================================
   三、各个应用的计算
   ========================================================= */

type AppKey = 'area' | 'volume' | 'arclength' | 'average' | 'work'

interface AppCalc {
  ok: boolean
  /** 算不出来时的原因（中文） */
  message: string | null
  /** 主结果 */
  value: number | null
  /** 用 2n 段再算一次的结果，用于判断收敛 */
  value2n: number | null
}

interface AreaCalc extends AppCalc {
  /** 带符号积分 ∫(f − g) */
  signed: number | null
  /** 几何面积（分段取绝对值） */
  area: number | null
  crossings: number[]
  /** 按交点切开的子区间及其带符号积分 */
  segments: { x0: number; x1: number; value: number }[]
}

interface VolumeCalc extends AppCalc {
  axis: 'x' | 'y'
  /** 半径上界，用来定标 */
  radiusMax: number
}

interface ArcCalc extends AppCalc {
  /** 端点处 f′ 不存在（弧长成为反常积分） */
  improper: boolean
  method: 'simpson' | 'polygon'
  /** 被积函数 g(x) = √(1 + f′²) 的采样 */
  nodes: { x: number[]; g: number[] }
  /** 折线法（多边形法）的结果，端点导数无界时用它兜底 */
  polygonLength: number | null
}

interface AverageCalc extends AppCalc {
  integral: number | null
  average: number | null
  /** 积分中值定理给出的 ξ（数值搜索） */
  xi: number | null
}

interface WorkCalc extends AppCalc {
  /** 净做功 ∫F */
  net: number | null
  /** 总做功 ∫|F| */
  total: number | null
}

function computeArea(
  f: Expression | null,
  g: Expression | null,
  lo: number,
  hi: number,
  n: number
): AreaCalc {
  const base: AreaCalc = {
    ok: false,
    message: null,
    value: null,
    value2n: null,
    signed: null,
    area: null,
    crossings: [],
    segments: [],
  }
  if (!f || !g) return { ...base, message: '函数还没解析成功' }
  if (hi - lo <= 1e-12) {
    return { ...base, ok: true, value: 0, area: 0, signed: 0, value2n: 0 }
  }
  const diff = (x: number) => f(x) - g(x)
  // 端点处恰好重合不算交点：它不会把区间切开
  const eps = (hi - lo) * 1e-9
  const crossings = findCrossings(f, g, lo, hi).filter((x) => x > lo + eps && x < hi - eps)
  const bounds = [lo, ...crossings, hi]

  const integrate = (steps: number) => {
    const segments: { x0: number; x1: number; value: number }[] = []
    let signed = 0
    let area = 0
    for (let i = 0; i < bounds.length - 1; i += 1) {
      const value = compositeSimpson(diff, bounds[i], bounds[i + 1], steps)
      if (value === null) return null
      segments.push({ x0: bounds[i], x1: bounds[i + 1], value })
      signed += value
      area += Math.abs(value)
    }
    return { segments, signed, area }
  }

  const main = integrate(n)
  if (!main) {
    return {
      ...base,
      crossings,
      message:
        '被积函数 f − g 在这个区间内有取不到值的地方，积分不可得（试试缩小区间或换一个函数）',
    }
  }
  const doubled = integrate(n * 2)
  return {
    ok: true,
    message: null,
    signed: main.signed,
    area: main.area,
    crossings,
    segments: main.segments,
    value: main.area,
    value2n: doubled ? doubled.area : null,
  }
}

function computeVolume(
  f: Expression | null,
  lo: number,
  hi: number,
  n: number,
  axis: 'x' | 'y'
): VolumeCalc {
  const base: VolumeCalc = {
    ok: false,
    message: null,
    value: null,
    value2n: null,
    axis,
    radiusMax: 0,
  }
  if (!f) return { ...base, message: '函数还没解析成功' }
  if (hi - lo <= 1e-12) {
    return { ...base, ok: true, value: 0, value2n: 0 }
  }
  // 圆盘法：V = π∫f² dx；壳层法：V = 2π∫|x||f| dx（半径取绝对值，跨负半轴才不会抵消）
  const integrand =
    axis === 'x'
      ? (x: number) => Math.PI * f(x) * f(x)
      : (x: number) => 2 * Math.PI * Math.abs(x) * Math.abs(f(x))

  const value = compositeSimpson(integrand, lo, hi, n)
  if (value === null) {
    return { ...base, message: '被积函数在这个区间内有取不到值的地方，体积不可得' }
  }
  const value2n = compositeSimpson(integrand, lo, hi, n * 2)
  let radiusMax = 0
  const samples = 200
  for (let i = 0; i <= samples; i += 1) {
    const x = lo + ((hi - lo) * i) / samples
    const radius = Math.abs(f(x))
    if (Number.isFinite(radius)) radiusMax = Math.max(radiusMax, radius)
    if (axis === 'y') radiusMax = Math.max(radiusMax, Math.abs(x))
  }
  return { ok: true, message: null, value, value2n, axis, radiusMax }
}

function computeArcLength(f: Expression | null, lo: number, hi: number, n: number): ArcCalc {
  const base: ArcCalc = {
    ok: false,
    message: null,
    value: null,
    value2n: null,
    improper: false,
    method: 'simpson',
    nodes: { x: [], g: [] },
    polygonLength: null,
  }
  if (!f) return { ...base, message: '函数还没解析成功' }
  if (hi - lo <= 1e-12) {
    return { ...base, ok: true, value: 0, value2n: 0, polygonLength: 0 }
  }

  const steps = evenCount(n, 40)
  const h = (hi - lo) / steps
  const values: number[] = []
  for (let i = 0; i <= steps; i += 1) {
    const value = f(lo + i * h)
    if (!Number.isFinite(value)) {
      return {
        ...base,
        message: '被积函数在这个区间内有取不到值的地方，弧长不可得（这个区间上函数没有定义）',
      }
    }
    values.push(value)
  }

  // 折线法：弦长之和，本身就是弧长的定义式；端点导数无界时也稳
  let polygon = 0
  for (let i = 0; i < steps; i += 1) {
    polygon += Math.hypot(h, values[i + 1] - values[i])
  }

  // 端点是否在区间外还有定义：没有 ⇒ 端点处 f′ 不存在，弧长是反常积分
  const probe = (x: number) => {
    try {
      const value = f(x)
      return Number.isFinite(value)
    } catch {
      return false
    }
  }
  const outsideLeft = probe(lo - Math.max(h, (hi - lo) * 1e-3))
  const outsideRight = probe(hi + Math.max(h, (hi - lo) * 1e-3))
  const improper = !outsideLeft || !outsideRight

  // f′：内部用中心差分，端点用二阶单侧差分
  const derivative = (i: number): number => {
    if (i === 0) return (-3 * values[0] + 4 * values[1] - values[2]) / (2 * h)
    if (i === steps) {
      return (3 * values[steps] - 4 * values[steps - 1] + values[steps - 2]) / (2 * h)
    }
    return (values[i + 1] - values[i - 1]) / (2 * h)
  }
  const nodeX: number[] = []
  const nodeG: number[] = []
  for (let i = 0; i <= steps; i += 1) {
    const d = derivative(i)
    const g = Math.sqrt(1 + d * d)
    nodeX.push(lo + i * h)
    nodeG.push(Number.isFinite(g) ? g : 0)
  }
  const integrand = (x: number) => {
    const index = Math.round((x - lo) / h)
    const clamped = Math.min(steps, Math.max(0, index))
    return nodeG[clamped]
  }

  const simpsonValue = compositeSimpson(integrand, lo, hi, n)
  // 端点导数不存在时，公式本身在那里失效，用折线法给出稳定的近似
  const value = improper ? polygon : simpsonValue
  const value2n = improper
    ? polygonWithCount(f, lo, hi, steps * 2)
    : compositeSimpson(integrand, lo, hi, n * 2)

  if (value === null) {
    return { ...base, message: '弧长不可得：被积函数 √(1 + f′²) 在这个区间上取不到值' }
  }
  return {
    ok: true,
    message: null,
    value,
    value2n,
    improper,
    method: improper ? 'polygon' : 'simpson',
    nodes: { x: nodeX, g: nodeG },
    polygonLength: polygon,
  }
}

/** 折线法（多边形法）的弦长之和 */
function polygonWithCount(f: Expression, lo: number, hi: number, steps: number): number | null {
  const h = (hi - lo) / steps
  let total = 0
  let prev = f(lo)
  if (!Number.isFinite(prev)) return null
  for (let i = 1; i <= steps; i += 1) {
    const current = f(lo + i * h)
    if (!Number.isFinite(current)) return null
    total += Math.hypot(h, current - prev)
    prev = current
  }
  return total
}

function computeAverage(f: Expression | null, lo: number, hi: number, n: number): AverageCalc {
  const base: AverageCalc = {
    ok: false,
    message: null,
    value: null,
    value2n: null,
    integral: null,
    average: null,
    xi: null,
  }
  if (!f) return { ...base, message: '函数还没解析成功' }
  if (hi - lo <= 1e-12) {
    return { ...base, message: '区间长度为 0，平均值没有定义（不可得）' }
  }
  const integral = compositeSimpson(f, lo, hi, n)
  if (integral === null) {
    return { ...base, message: '被积函数在这个区间内有取不到值的地方，平均值不可得' }
  }
  const average = integral / (hi - lo)
  const integral2n = compositeSimpson(f, lo, hi, n * 2)
  const average2n = integral2n === null ? null : integral2n / (hi - lo)
  return {
    ok: true,
    message: null,
    value: average,
    value2n: average2n,
    integral,
    average,
    xi: findMeanPoint(f, lo, hi, average),
  }
}

/** 积分中值定理：找一个 ξ 使 f(ξ) ≈ 平均值 */
function findMeanPoint(f: Expression, lo: number, hi: number, average: number): number | null {
  const samples = 400
  const h = (hi - lo) / samples
  let prevX = lo
  let prevY = f(lo) - average
  if (!Number.isFinite(prevY)) return null
  for (let i = 1; i <= samples; i += 1) {
    const x = lo + i * h
    const y = f(x) - average
    if (!Number.isFinite(y)) continue
    if (Math.abs(y) < 1e-12) return x
    if ((prevY > 0 && y < 0) || (prevY < 0 && y > 0)) {
      let left = prevX
      let right = x
      let fleft = prevY
      for (let k = 0; k < 60; k += 1) {
        const mid = (left + right) / 2
        const fmid = f(mid) - average
        if (!Number.isFinite(fmid)) break
        if ((fleft > 0 && fmid > 0) || (fleft < 0 && fmid < 0)) {
          left = mid
          fleft = fmid
        } else {
          right = mid
        }
      }
      return (left + right) / 2
    }
    prevX = x
    prevY = y
  }
  return null
}

function computeWork(f: Expression | null, lo: number, hi: number, n: number): WorkCalc {
  const base: WorkCalc = {
    ok: false,
    message: null,
    value: null,
    value2n: null,
    net: null,
    total: null,
  }
  if (!f) return { ...base, message: '函数还没解析成功' }
  if (hi - lo <= 1e-12) {
    return { ...base, ok: true, value: 0, value2n: 0, net: 0, total: 0 }
  }
  const net = compositeSimpson(f, lo, hi, n)
  if (net === null) {
    return { ...base, message: '力函数在这个区间内有取不到值的地方，做功不可得' }
  }
  const total = compositeSimpson((x) => Math.abs(f(x)), lo, hi, n)
  const net2n = compositeSimpson(f, lo, hi, n * 2)
  return {
    ok: true,
    message: null,
    value: net,
    value2n: net2n,
    net,
    total,
  }
}

/* =========================================================
   四、预设
   ========================================================= */

interface Preset {
  id: string
  app: AppKey
  label: string
  description: string
  f: string
  g?: string
  a: number
  b: number
  /** 解析解，用来和数值结果对照 */
  exact?: number
  axis?: 'x' | 'y'
  kind: 'classic' | 'counter' | 'degenerate'
}

const KIND_LABEL: Record<Preset['kind'], string> = {
  classic: '经典',
  counter: '反例',
  degenerate: '退化',
}

const PRESETS: Preset[] = [
  {
    id: 'area-parabola',
    app: 'area',
    label: '抛物线与 x 轴',
    description: '经典：∫₀¹ x² dx = 1/3，面积就是曲线下的那块',
    f: 'x**2',
    g: '0',
    a: 0,
    b: 1,
    exact: 1 / 3,
    kind: 'classic',
  },
  {
    id: 'area-crossing',
    app: 'area',
    label: '两曲线相交',
    description: '反例：x 与 x² 在 x=1 相交，带符号积分只有 −2/3，面积却是 1',
    f: 'x',
    g: 'x**2',
    a: 0,
    b: 2,
    exact: 1,
    kind: 'counter',
  },
  {
    id: 'area-sign',
    app: 'area',
    label: '被积函数变号',
    description: '反例：x²−1 在区间内为负，积分 −4/3，面积取绝对值 4/3',
    f: 'x**2 - 1',
    g: '0',
    a: -1,
    b: 1,
    exact: 4 / 3,
    kind: 'counter',
  },
  {
    id: 'area-sine',
    app: 'area',
    label: '正弦一整周期',
    description: '反例：上下抵消使积分恰好为 0，几何面积却是 4（两段各 2）',
    f: 'sin(x)',
    g: '0',
    a: 0,
    b: 2 * Math.PI,
    exact: 4,
    kind: 'counter',
  },
  {
    id: 'area-degenerate',
    app: 'area',
    label: '区间长度为 0',
    description: '退化：a = b，面积为 0，而平均值与做功都失去了意义',
    f: 'x**2',
    g: '0',
    a: 1,
    b: 1,
    exact: 0,
    kind: 'degenerate',
  },
  {
    id: 'volume-disk',
    app: 'volume',
    label: '绕 x 轴（圆盘法）',
    description: '经典：V = π∫₀^π sin²x dx = π²/2',
    f: 'sin(x)',
    a: 0,
    b: Math.PI,
    exact: (Math.PI * Math.PI) / 2,
    axis: 'x',
    kind: 'classic',
  },
  {
    id: 'volume-sine-full',
    app: 'volume',
    label: '整周期绕 x 轴',
    description: '经典：绕 x 轴旋转 0→2π，V = π∫₀^{2π} sin²x dx = π²',
    f: 'sin(x)',
    a: 0,
    b: 2 * Math.PI,
    exact: Math.PI * Math.PI,
    axis: 'x',
    kind: 'classic',
  },
  {
    id: 'volume-shell',
    app: 'volume',
    label: '绕 y 轴（壳层法）',
    description: '经典：V = 2π∫₀² x·x dx = 16π/3',
    f: 'x',
    a: 0,
    b: 2,
    exact: (16 * Math.PI) / 3,
    axis: 'y',
    kind: 'classic',
  },
  {
    id: 'volume-shell-negative',
    app: 'volume',
    label: '绕 y 轴且跨负半轴',
    description: '反例：半径要取 |x|，否则左右两半会互相抵消掉一部分体积',
    f: 'x',
    a: -2,
    b: 2,
    exact: (32 * Math.PI) / 3,
    axis: 'y',
    kind: 'counter',
  },
  {
    id: 'arc-line',
    app: 'arclength',
    label: '直线段',
    description: '经典：y = x/2 在 [0,4] 上，弧长 4√(1+0.25) = 2√5',
    f: 'x/2',
    a: 0,
    b: 4,
    exact: 2 * Math.sqrt(5),
    kind: 'classic',
  },
  {
    id: 'arc-endpoint',
    app: 'arclength',
    label: '端点处 f′ 不存在',
    description: '退化：√(1−x²) 在 ±1 处 f′ 无界，弧长是反常积分，用折线法近似（真值 π）',
    f: 'sqrt(1-x**2)',
    a: -1,
    b: 1,
    exact: Math.PI,
    kind: 'degenerate',
  },
  {
    id: 'arc-parabola',
    app: 'arclength',
    label: '抛物线弧长',
    description: '经典：y = x² 在 [−1,1] 上，弧长 ≈ 2.9579',
    f: 'x**2',
    a: -1,
    b: 1,
    exact: Math.sqrt(5) + 0.5 * Math.log(2 + Math.sqrt(5)),
    kind: 'classic',
  },
  {
    id: 'avg-parabola',
    app: 'average',
    label: '抛物线的平均值',
    description: '经典：∫₀²x²dx / 2 = 4/3，中值定理保证存在 ξ 使 f(ξ) = 4/3',
    f: 'x**2',
    a: 0,
    b: 2,
    exact: 4 / 3,
    kind: 'classic',
  },
  {
    id: 'avg-sine',
    app: 'average',
    label: '正弦的平均高度',
    description: '经典：∫₀^π sin x dx / π = 2/π，函数值域里确实能找到这个高度',
    f: 'sin(x)',
    a: 0,
    b: Math.PI,
    exact: 2 / Math.PI,
    kind: 'classic',
  },
  {
    id: 'work-monotone',
    app: 'work',
    label: '单调变力',
    description: '经典：F = x² 在 [0,3] 上，W = ∫₀³ x² dx = 9 焦耳',
    f: 'x**2',
    a: 0,
    b: 3,
    exact: 9,
    kind: 'classic',
  },
  {
    id: 'work-reverse',
    app: 'work',
    label: '力的方向反转',
    description: '反例：F = x²−4 先推后拉，净做功 −3，总做功 ∫|F| = 23/3',
    f: 'x**2 - 4',
    a: 0,
    b: 3,
    exact: -3,
    kind: 'counter',
  },
]

/* =========================================================
   五、页面
   ========================================================= */

interface AppMeta {
  key: AppKey
  label: string
  tabLabel: string
  formula: string
  readoutTitle: string
  resultLabel: string
  /** 读数条标题旁的公式 */
  readoutFormula: string
}

const APPS: AppMeta[] = [
  {
    key: 'area',
    label: '平面图形面积',
    tabLabel: '面积',
    formula: 'A = ∫ₐᵇ |f(x) − g(x)| dx（区间内有交点时按交点分段）',
    readoutTitle: '平面图形面积',
    resultLabel: '面积 A',
    readoutFormula: 'A = Σ |∫ₖ f − g dx|，分段点由 f 与 g 的交点决定',
  },
  {
    key: 'volume',
    label: '旋转体体积',
    tabLabel: '旋转体',
    formula: '圆盘法 V = π∫ₐᵇ f² dx；壳层法 V = 2π∫ₐᵇ |x||f| dx',
    readoutTitle: '旋转体体积',
    resultLabel: '体积 V',
    readoutFormula: '圆盘法 V = π∫ f² dx；壳层法 V = 2π∫ |x||f| dx',
  },
  {
    key: 'arclength',
    label: '曲线弧长',
    tabLabel: '弧长',
    formula: 'L = ∫ₐᵇ √(1 + f′(x)²) dx',
    readoutTitle: '曲线弧长',
    resultLabel: '弧长 L',
    readoutFormula: 'L = ∫ √(1 + f′²) dx，f′ 由中心差分数值求导',
  },
  {
    key: 'average',
    label: '区间平均值',
    tabLabel: '平均值',
    formula: 'f̄ = (1 / (b − a)) ∫ₐᵇ f(x) dx',
    readoutTitle: '区间平均值',
    resultLabel: '平均值 f̄',
    readoutFormula: 'f̄ = (1/(b−a)) ∫ f dx，且存在 ξ 使 f(ξ) = f̄',
  },
  {
    key: 'work',
    label: '变力做功',
    tabLabel: '做功',
    formula: 'W = ∫ₐᵇ F(x) dx（沿 x 轴方向的变力）',
    readoutTitle: '变力沿直线做功',
    resultLabel: '净做功 W',
    readoutFormula: 'W = ∫ F(x) dx，∫|F| dx 给出总做功',
  },
]

const APP_TABS = APPS.map((item) => ({ key: item.key, label: item.tabLabel }))

/** 应用类型（标签页）的合法取值：分享链接里的 app 只接受这些值 */
const APP_KEYS: AppKey[] = APPS.map((item) => item.key)

interface FormState {
  app: AppKey
  f: string
  g: string
  a: number
  b: number
  n: number
  axis: 'x' | 'y'
  /** 预设带来的解析解；手动改函数或区间后清空 */
  exact: number | null
}

const DEFAULT_STATE: FormState = {
  app: 'area',
  f: 'x**2',
  g: '0',
  a: 0,
  b: 1,
  n: 200,
  axis: 'x',
  exact: 1 / 3,
}

/** 与解析解比较时的相对容差 */
const EXACT_TOLERANCE = 1e-4
/** 判断「n 与 2n 已经一致」的相对容差 */
const CONVERGENCE_TOLERANCE = 1e-6

const MIN_N = 8
const MAX_N = 2048

/** 调色板里的颜色转成半透明填充色，保证色相只有一个出处 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** 取一段曲线采样，作为填充多边形的上下边界 */
function sampleBand(
  x0: number,
  x1: number,
  upper: (x: number) => number | null,
  lower: (x: number) => number | null,
  steps = 48
): { x: number[]; y: number[] } | null {
  if (!(x1 > x0)) return null
  const xs: number[] = []
  const ups: number[] = []
  const los: number[] = []
  for (let i = 0; i <= steps; i += 1) {
    const x = x0 + ((x1 - x0) * i) / steps
    const u = upper(x)
    const l = lower(x)
    if (u === null || l === null || !Number.isFinite(u) || !Number.isFinite(l)) return null
    xs.push(x)
    ups.push(u)
    los.push(l)
  }
  return {
    x: xs.concat(xs.slice().reverse()),
    y: ups.concat(los.slice().reverse()),
  }
}

/** 旋转体曲面：绕 x 轴时 (x, y, ±√(f(x)²−y²))，绕 y 轴时 (x, y, ±√(f(y)²−x²)) */
function buildRevolutionSurface(
  radiusAt: (t: number) => number,
  t0: number,
  t1: number,
  axis: 'x' | 'y',
  radiusMax: number,
  steps = 34
): { x: number[]; y: number[]; z: number[][] } | null {
  if (!(radiusMax > 0) || !(t1 > t0)) return null
  const ts: number[] = []
  for (let i = 0; i <= steps; i += 1) ts.push(t0 + ((t1 - t0) * i) / steps)
  const vs: number[] = []
  for (let i = 0; i <= steps; i += 1) vs.push(-radiusMax + (2 * radiusMax * i) / steps)
  const z: number[][] = []
  for (let i = 0; i < vs.length; i += 1) {
    const row: number[] = []
    for (let j = 0; j < ts.length; j += 1) {
      const radius = radiusAt(ts[j])
      const r = Number.isFinite(radius) ? Math.abs(radius) : 0
      row.push(Math.sqrt(Math.max(r * r - vs[i] * vs[i], 0)))
    }
    z.push(row)
  }
  if (axis === 'x') return { x: ts, y: vs, z }
  return { x: vs, y: ts, z }
}

const VOLUME_SCALE: Array<[number, string]> = [
  [0, withAlpha(AZURITE, 0.32)],
  [1, withAlpha(INDIGO, 0.92)],
]

function sceneAxis(title: string) {
  return {
    title: { text: title, font: { family: PLOT_SERIF, size: 12.5, color: INK_2 } },
    backgroundcolor: 'rgba(0,0,0,0)',
    gridcolor: 'rgba(28, 26, 23, 0.12)',
    zerolinecolor: 'rgba(28, 26, 23, 0.3)',
    showbackground: false,
  }
}

export default function IntegralApplications() {
  // 分享状态：应用类型、两个表达式、积分区间与旋转轴编码进 URL，复制链接即可复现这张图。
  // 表达式先过一遍本页的解析器，坏链接回退到默认；数值控件没有 min/max，链接里的数只要求有限。
  const { initial: shared, publish: publishShare } = useShareState({
    app: 'area',
    f: 'x**2',
    g: '0',
    a: 0,
    b: 1,
    axis: 'x',
  })
  const [state, setState] = useState<FormState>(() => {
    const app = (APP_KEYS as string[]).includes(shared.app)
      ? (shared.app as AppKey)
      : DEFAULT_STATE.app
    const f = isParsableExpression(shared.f) ? shared.f : DEFAULT_STATE.f
    const g = isParsableExpression(shared.g) ? shared.g : DEFAULT_STATE.g
    const axis = shared.axis === 'y' ? 'y' : DEFAULT_STATE.axis
    // 解析解跟着匹配的预设走：与预设高亮用的是同一套判断
    const preset = PRESETS.find(
      (item) =>
        item.app === app &&
        item.f === f &&
        item.a === shared.a &&
        item.b === shared.b &&
        (item.g === undefined || item.g === g)
    )
    return {
      app,
      f,
      g,
      a: shared.a,
      b: shared.b,
      n: DEFAULT_STATE.n,
      axis,
      exact: preset ? (preset.exact ?? null) : null,
    }
  })
  const [progress, setProgress] = useState(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)
  const progressRef = useRef(1)

  const app = state.app
  const meta = APPS.find((item) => item.key === app) ?? APPS[0]

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      app: state.app,
      f: state.f,
      g: state.g,
      a: state.a,
      b: state.b,
      axis: state.axis,
    })
  }, [state.app, state.f, state.g, state.a, state.b, state.axis, publishShare])

  // 换题目时回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [state.app, state.f, state.g, state.a, state.b])

  // 表达式解析：出错时给出中文提示，不使用 eval
  const compiled = useMemo(() => {
    let f: Expression | null = null
    let g: Expression | null = null
    try {
      f = compileExpression(state.f)
    } catch (error) {
      return {
        f: null,
        g: null,
        error: error instanceof Error ? error.message : '表达式无法解析',
      }
    }
    if (state.app === 'area') {
      try {
        g = compileExpression(state.g)
      } catch (error) {
        return {
          f: null,
          g: null,
          error: error instanceof Error ? error.message : '表达式无法解析',
        }
      }
    }
    return { f, g, error: null as string | null }
  }, [state.f, state.g, state.app])

  const reversed = state.a > state.b
  const lo = Math.min(state.a, state.b)
  const hi = Math.max(state.a, state.b)
  const span = hi - lo
  const degenerate = span <= 1e-12

  // 五个应用的数值结果：与进度无关，只在参数变化时重算
  const calc = useMemo(() => {
    const f = compiled.f
    const g = compiled.g
    return {
      area: computeArea(f, g, lo, hi, state.n),
      volume: computeVolume(f, lo, hi, state.n, state.axis),
      arclength: computeArcLength(f, lo, hi, state.n),
      average: computeAverage(f, lo, hi, state.n),
      work: computeWork(f, lo, hi, state.n),
    }
  }, [compiled, lo, hi, state.n, state.axis])

  // 绘图用的曲线采样
  const curve = useMemo(() => {
    if (!compiled.f)
      return { x: [] as number[], f: [] as (number | null)[], g: [] as (number | null)[] }
    const pad = span * 0.06
    const start = lo - pad
    const end = hi + pad
    const steps = 260
    const xs: number[] = []
    const fv: (number | null)[] = []
    const gv: (number | null)[] = []
    for (let i = 0; i <= steps; i += 1) {
      const x = start + ((end - start) * i) / steps
      xs.push(x)
      const value = compiled.f(x)
      fv.push(Number.isFinite(value) ? value : null)
      if (compiled.g) {
        const other = compiled.g(x)
        gv.push(Number.isFinite(other) ? other : null)
      } else {
        gv.push(null)
      }
    }
    return { x: xs, f: fv, g: gv }
  }, [compiled, lo, hi, span])

  // 默认视野：只框住积分区间，纵轴按区间内曲线高度定标
  const defaultView = useMemo(() => {
    const values: number[] = []
    for (let i = 0; i < curve.x.length; i += 1) {
      const x = curve.x[i]
      if (x < lo || x > hi) continue
      const value = curve.f[i]
      if (value === null) continue
      values.push(value)
      // 面积应用还要看比较曲线 g，避免把它裁到视野外
      const other = curve.g[i]
      if (other !== null && other !== undefined) values.push(other)
    }
    if (values.length === 0) return null
    let low = Math.min(0, ...values)
    let high = Math.max(0, ...values)
    if (app === 'volume') {
      high = Math.max(high, calc.volume.radiusMax)
      low = Math.min(low, -calc.volume.radiusMax)
    }
    const padY = (high - low) * 0.12 || 1
    const padX = span * 0.03
    return {
      x: [lo - padX, hi + padX] as [number, number],
      y: [low - padY, high + padY] as [number, number],
    }
  }, [curve, lo, hi, span, app, calc.volume.radiusMax])

  // 动画：progress 从 0 走到 1，驱动积分区间从 a 扫到 b
  useEffect(() => {
    if (!isPlaying) return undefined
    let handle = 0
    let last: number | null = null
    const duration = 6000 / speed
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

  const togglePlay = useCallback(() => {
    if (!compiled.f) return
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }, [compiled.f, isPlaying])

  const resetAnimation = useCallback(() => {
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }, [])

  const seek = useCallback((value: number) => {
    setIsPlaying(false)
    progressRef.current = Math.min(1, Math.max(0, value))
    setProgress(progressRef.current)
  }, [])

  const update = useCallback((patch: Partial<FormState>, clearExact = true) => {
    setState((prev) => ({
      ...prev,
      ...patch,
      exact: clearExact ? (patch.exact !== undefined ? patch.exact : null) : prev.exact,
    }))
  }, [])

  const applyPreset = useCallback((preset: Preset) => {
    setIsPlaying(false)
    progressRef.current = 1
    setProgress(1)
    setState((prev) => ({
      ...prev,
      app: preset.app,
      f: preset.f,
      g: preset.g ?? prev.g,
      a: preset.a,
      b: preset.b,
      axis: preset.axis ?? prev.axis,
      exact: preset.exact ?? null,
    }))
  }, [])

  const swapInterval = useCallback(() => {
    setState((prev) => ({ ...prev, a: prev.b, b: prev.a, exact: null }))
  }, [])

  // 当前扫描到的位置
  const sweepX = lo + span * progress

  // 当前累计值（扫描到 sweepX 为止）
  const partial = useMemo(() => {
    if (!compiled.f || degenerate) return null
    const x = Math.max(lo, Math.min(hi, sweepX))
    if (x <= lo) return 0
    const steps = evenCount(Math.min(state.n, 400), 40)
    if (app === 'area') {
      if (!compiled.g) return null
      const diff = (t: number) => compiled.f!(t) - compiled.g!(t)
      const bounds = [lo, ...calc.area.crossings.filter((c) => c > lo && c < hi), x]
      let total = 0
      for (let i = 0; i < bounds.length - 1; i += 1) {
        const value = compositeSimpson(diff, bounds[i], bounds[i + 1], steps)
        if (value === null) return null
        total += Math.abs(value)
      }
      return total
    }
    if (app === 'volume') {
      const integrand =
        state.axis === 'x'
          ? (t: number) => Math.PI * compiled.f!(t) * compiled.f!(t)
          : (t: number) => 2 * Math.PI * Math.abs(t) * Math.abs(compiled.f!(t))
      return compositeSimpson(integrand, lo, x, steps)
    }
    if (app === 'arclength') {
      const nodes = calc.arclength.nodes
      if (nodes.x.length === 0) return null
      const step = (hi - lo) / (nodes.x.length - 1)
      const index = Math.min(nodes.x.length - 1, Math.max(0, Math.round((x - lo) / step)))
      // 用折线法累计：与端点导数无界时用的弧长算法保持一致
      let prevY = compiled.f(lo)
      if (!Number.isFinite(prevY)) return null
      let length = 0
      for (let i = 1; i <= index; i += 1) {
        const current = compiled.f(nodes.x[i])
        if (!Number.isFinite(current)) return null
        length += Math.hypot(step, current - prevY)
        prevY = current
      }
      return length
      return length
    }
    if (app === 'average') {
      const integral = compositeSimpson(compiled.f, lo, x, steps)
      if (integral === null) return null
      return integral / (x - lo)
    }
    return compositeSimpson(compiled.f, lo, x, steps)
  }, [
    compiled,
    app,
    state.n,
    state.axis,
    sweepX,
    degenerate,
    calc.area.crossings,
    calc.arclength.nodes,
    lo,
    hi,
  ])

  // 当前应用的计算结果
  const currentCalc = calc[app]
  const currentValue = currentCalc.value
  const currentValue2n = currentCalc.value2n

  // 与解析解的对比
  const exact = state.exact
  const exactDiff = exact !== null && currentValue !== null ? Math.abs(currentValue - exact) : null
  const exactRelative =
    exactDiff !== null && exact !== null ? exactDiff / Math.max(1e-12, Math.abs(exact)) : null
  const exactOk = exactRelative !== null && exactRelative <= EXACT_TOLERANCE

  // 收敛情况：n 与 2n 的相对差
  const convergenceDiff =
    currentValue !== null && currentValue2n !== null
      ? Math.abs(currentValue - currentValue2n) / Math.max(1e-12, Math.abs(currentValue2n))
      : null
  const converged = convergenceDiff !== null && convergenceDiff <= CONVERGENCE_TOLERANCE

  /* ---------------- 图表数据 ---------------- */

  const plotData = useMemo(() => {
    if (!compiled.f || reversed) return [] as Trace[]
    const traces: Trace[] = []
    const fCurve = {
      x: curve.x,
      y: curve.f,
      type: 'scatter',
      mode: 'lines',
      name: 'f(x)',
      line: { color: CINNABAR, width: 3 },
      hoverinfo: 'x+y',
      showlegend: false,
    }

    if (app === 'area' && compiled.g) {
      // 按交点分段，逐段填充 f 与 g 之间的部分（先画阴影，曲线后画，压在阴影上面）
      const bounds = [lo, ...calc.area.crossings.filter((c) => c > lo && c < hi), hi]
      for (let i = 0; i < bounds.length - 1; i += 1) {
        const x0 = bounds[i]
        const x1 = Math.min(bounds[i + 1], sweepX)
        if (x1 <= x0) continue
        const band = sampleBand(x0, x1, compiled.f, compiled.g)
        if (!band) continue
        traces.push({
          x: band.x,
          y: band.y,
          type: 'scatter',
          mode: 'lines',
          fill: 'toself',
          name: '面积',
          line: { color: withAlpha(INDIGO, 0.9), width: 0.8 },
          fillcolor: withAlpha(INDIGO, 0.2),
          hoverinfo: 'skip',
          showlegend: false,
        })
      }
      // 交点竖线与标记
      calc.area.crossings.forEach((c) => {
        traces.push({
          x: [c, c],
          y: [defaultView ? defaultView.y[0] : 0, defaultView ? defaultView.y[1] : 0],
          type: 'scatter',
          mode: 'lines',
          line: { color: withAlpha(PURPLE, 0.65), width: 1.2, dash: 'dash' },
          hoverinfo: 'skip',
          showlegend: false,
        })
      })
      traces.push(fCurve)
      traces.push({
        x: curve.x,
        y: curve.g,
        type: 'scatter',
        mode: 'lines',
        name: 'g(x)',
        line: { color: AZURITE, width: 3 },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    } else if (app === 'volume') {
      traces.push({
        x: curve.x,
        y: curve.f,
        type: 'scatter',
        mode: 'lines',
        name: '旋转区域',
        fill: 'tozeroy',
        line: { color: withAlpha(INDIGO, 0.9), width: 0.6 },
        fillcolor: withAlpha(INDIGO, 0.18),
        hoverinfo: 'skip',
        showlegend: false,
      })
      // 半径线：圆盘法画竖直母线，壳层法画水平母线
      const radiusLines: (number | null)[] = []
      const radiusYs: (number | null)[] = []
      const steps = 40
      for (let i = 0; i <= steps; i += 1) {
        const x = lo + ((Math.min(hi, sweepX) - lo) * i) / steps
        const y = compiled.f(x)
        if (!Number.isFinite(y)) continue
        if (state.axis === 'x') {
          radiusLines.push(x, x, null)
          radiusYs.push(0, y, null)
        } else {
          radiusLines.push(0, x, null)
          radiusYs.push(y, y, null)
        }
      }
      traces.push({
        x: radiusLines,
        y: radiusYs,
        type: 'scatter',
        mode: 'lines',
        line: { color: withAlpha(GAMBOGE, 0.75), width: 1 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      traces.push(fCurve)
    } else if (app === 'arclength') {
      traces.push(fCurve)
      const nodes = calc.arclength.nodes
      if (nodes.x.length > 0) {
        traces.push({
          x: nodes.x,
          y: nodes.g,
          type: 'scatter',
          mode: 'lines',
          name: '√(1+f′²)',
          line: { color: MALACHITE, width: 2 },
          fill: 'tozeroy',
          fillcolor: withAlpha(MALACHITE, 0.18),
          yaxis: 'y2',
          hoverinfo: 'x+y',
          showlegend: false,
        })
      }
    } else if (app === 'average') {
      const average = calc.average.average
      if (average !== null) {
        // 曲线与平均线之间的部分，按上下分色
        const diff = (x: number) => compiled.f!(x) - average
        const crossings = findCrossings(
          (x) => compiled.f!(x),
          () => average,
          lo,
          hi,
          600
        )
        const bounds = [lo, ...crossings.filter((c) => c > lo && c < hi), hi]
        for (let i = 0; i < bounds.length - 1; i += 1) {
          const x0 = bounds[i]
          const x1 = Math.min(bounds[i + 1], sweepX)
          if (x1 <= x0) continue
          const mid = (x0 + x1) / 2
          const above = diff(mid) >= 0
          const band = sampleBand(
            x0,
            x1,
            (x) => (above ? compiled.f!(x) : average),
            (x) => (above ? average : compiled.f!(x))
          )
          if (!band) continue
          traces.push({
            x: band.x,
            y: band.y,
            type: 'scatter',
            mode: 'lines',
            fill: 'toself',
            line: { color: withAlpha(above ? MALACHITE : PURPLE, 0.85), width: 0.8 },
            fillcolor: withAlpha(above ? MALACHITE : PURPLE, 0.18),
            hoverinfo: 'skip',
            showlegend: false,
          })
        }
        // 平均线与曲线压在阴影上面
        traces.push({
          x: [lo, hi],
          y: [average, average],
          type: 'scatter',
          mode: 'lines',
          name: '平均值',
          line: { color: GAMBOGE, width: 2, dash: 'dash' },
          hoverinfo: 'skip',
          showlegend: false,
        })
        traces.push(fCurve)
      }
    } else {
      // 做功：正力与负力分色
      const zeroCrossings = findCrossings(
        (x) => compiled.f!(x),
        () => 0,
        lo,
        hi,
        600
      )
      const bounds = [lo, ...zeroCrossings.filter((c) => c > lo && c < hi), hi]
      for (let i = 0; i < bounds.length - 1; i += 1) {
        const x0 = bounds[i]
        const x1 = Math.min(bounds[i + 1], sweepX)
        if (x1 <= x0) continue
        const mid = (x0 + x1) / 2
        const positive = compiled.f(mid) >= 0
        const band = sampleBand(
          x0,
          x1,
          (x) => (positive ? compiled.f!(x) : 0),
          (x) => (positive ? 0 : compiled.f!(x))
        )
        if (!band) continue
        traces.push({
          x: band.x,
          y: band.y,
          type: 'scatter',
          mode: 'lines',
          fill: 'toself',
          line: { color: withAlpha(positive ? MALACHITE : PURPLE, 0.85), width: 0.8 },
          fillcolor: withAlpha(positive ? MALACHITE : PURPLE, 0.2),
          hoverinfo: 'skip',
          showlegend: false,
        })
      }
      traces.push(fCurve)
    }

    // 当前扫描位置
    if (span > 1e-12 && progress < 1) {
      const bottom = defaultView ? defaultView.y[0] : 0
      const top = defaultView ? defaultView.y[1] : 1
      traces.push({
        x: [sweepX, sweepX],
        y: [bottom, top],
        type: 'scatter',
        mode: 'lines',
        line: { color: INK, width: 1.4 },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }
    return traces
  }, [
    app,
    compiled,
    curve,
    calc,
    lo,
    hi,
    span,
    sweepX,
    progress,
    reversed,
    state.axis,
    defaultView,
  ])

  // 三维旋转体曲面
  const volume3d = useMemo(() => {
    if (app !== 'volume' || !compiled.f || reversed) return null
    const radiusMax = calc.volume.radiusMax
    if (!(radiusMax > 0)) return null
    const surface = buildRevolutionSurface(
      (t) => compiled.f!(t),
      lo,
      Math.max(lo + 1e-6, sweepX),
      state.axis,
      radiusMax
    )
    if (!surface) return null
    const upper: SurfaceTrace = {
      type: 'surface',
      x: surface.x,
      y: surface.y,
      z: surface.z,
      colorscale: VOLUME_SCALE,
      showscale: false,
      opacity: 0.95,
      name: '旋转体',
      hoverinfo: 'skip',
      showlegend: false,
    }
    const lower: SurfaceTrace = {
      ...upper,
      z: surface.z.map((row) => row.map((value) => -value)),
    }
    return [upper, lower]
  }, [app, compiled, calc.volume.radiusMax, lo, sweepX, state.axis, reversed])

  /* ---------------- 图上标注 ---------------- */

  const annotations = useMemo(() => {
    if (!compiled.f || reversed) return [] as Annotation[]
    const items: Annotation[] = []

    // 区间端点
    items.push({
      ...labelStyle(INK_2),
      x: lo,
      y: 0,
      xanchor: 'right',
      yanchor: 'top',
      text: 'a = ' + fmt(lo, 4),
    })
    items.push({
      ...labelStyle(INK_2),
      x: hi,
      y: 0,
      xanchor: 'left',
      yanchor: 'top',
      text: 'b = ' + fmt(hi, 4),
    })

    // 结果数值
    items.push({
      ...labelStyle(GAMBOGE),
      xref: 'paper',
      x: 0.01,
      y: 0.99,
      xanchor: 'left',
      yanchor: 'top',
      text:
        meta.resultLabel +
        ' = ' +
        (currentValue === null ? '不可得' : fmt(currentValue, 5)) +
        (currentValue2n !== null ? '（2n 段：' + fmt(currentValue2n, 5) + '）' : ''),
    })

    if (app === 'area') {
      items.push({
        ...labelStyle(PURPLE),
        xref: 'paper',
        x: 0.01,
        y: 0.92,
        xanchor: 'left',
        yanchor: 'top',
        text:
          '带符号积分 ∫(f−g)dx = ' +
          (calc.area.signed === null ? '不可得' : fmt(calc.area.signed, 5)) +
          '；分段数 ' +
          String(calc.area.segments.length),
      })
      calc.area.crossings.forEach((c) => {
        const y = compiled.f(c)
        items.push({
          ...labelStyle(MALACHITE),
          x: c,
          y: Number.isFinite(y) ? y : 0,
          xanchor: 'center',
          yanchor: 'bottom',
          text: '交点 x = ' + fmt(c, 4),
        })
      })
    } else if (app === 'volume') {
      items.push({
        ...labelStyle(INDIGO),
        xref: 'paper',
        x: 0.01,
        y: 0.92,
        xanchor: 'left',
        yanchor: 'top',
        text:
          (state.axis === 'x' ? '圆盘法 V = π∫f²dx' : '壳层法 V = 2π∫|x||f|dx') +
          '；半径上界 ' +
          fmt(calc.volume.radiusMax, 4),
      })
    } else if (app === 'arclength') {
      items.push({
        ...labelStyle(MALACHITE),
        xref: 'paper',
        x: 0.01,
        y: 0.92,
        xanchor: 'left',
        yanchor: 'top',
        text:
          'L = ∫√(1+f′²)dx；' +
          (calc.arclength.improper ? '端点处 f′ 不存在，用折线法近似' : 'f′ 由中心差分求得'),
      })
    } else if (app === 'average') {
      items.push({
        ...labelStyle(GAMBOGE),
        xref: 'paper',
        x: 0.01,
        y: 0.92,
        xanchor: 'left',
        yanchor: 'top',
        text:
          '∫f dx = ' +
          (calc.average.integral === null ? '不可得' : fmt(calc.average.integral, 5)) +
          '；中值定理给出的 ξ ≈ ' +
          (calc.average.xi === null ? '未找到' : fmt(calc.average.xi, 4)),
      })
    } else {
      items.push({
        ...labelStyle(MALACHITE),
        xref: 'paper',
        x: 0.01,
        y: 0.92,
        xanchor: 'left',
        yanchor: 'top',
        text:
          '净做功 W = ' +
          (calc.work.net === null ? '不可得' : fmt(calc.work.net, 5)) +
          '；总做功 ∫|F|dx = ' +
          (calc.work.total === null ? '不可得' : fmt(calc.work.total, 5)),
      })
    }
    return items
  }, [
    app,
    compiled,
    calc,
    currentValue,
    currentValue2n,
    lo,
    hi,
    meta.resultLabel,
    state.axis,
    reversed,
  ])

  const plotLayout = useMemo(() => {
    const axisBase = {
      title: { text: 'x' },
      zeroline: true,
      showspikes: false,
    }
    const yTitle =
      app === 'arclength' ? 'f(x)' : app === 'volume' ? 'y' : app === 'work' ? 'F(x)' : 'y'
    const layout: Record<string, unknown> = {
      uirevision: `integral-${app}-${state.f}-${state.g}-${state.a}-${state.b}-${state.axis}`,
      xaxis: axisWithView(axisBase, viewRange?.x ?? defaultView?.x),
      yaxis: axisWithView(
        { title: { text: yTitle }, zeroline: true, showspikes: false },
        viewRange?.y ?? defaultView?.y
      ),
      showlegend: false,
      dragmode: 'pan',
      autosize: true,
      annotations,
      margin: { t: 24, r: 24, b: 48, l: 56 },
    }
    if (app === 'arclength') {
      layout.yaxis2 = {
        title: { text: '√(1+f′²)', font: { family: PLOT_SERIF, size: 13.5, color: INK_2 } },
        overlaying: 'y',
        side: 'right',
        zeroline: false,
        showgrid: false,
        automargin: true,
      }
    }
    return layout
  }, [app, state.f, state.g, state.a, state.b, state.axis, viewRange, defaultView, annotations])

  const volume3dLayout = useMemo(() => {
    if (!volume3d) return {}
    const axis = state.axis
    return {
      uirevision: `integral3d-${state.f}-${state.a}-${state.b}-${axis}`,
      showlegend: false,
      autosize: true,
      margin: { t: 16, r: 16, b: 32, l: 32 },
      scene: {
        aspectratio: { x: 1.25, y: 1, z: 0.85 },
        camera: { eye: { x: 1.7, y: 1.55, z: 0.95 } },
        xaxis: sceneAxis(axis === 'x' ? 'x（旋转轴）' : 'x（半径方向）'),
        yaxis: sceneAxis(axis === 'x' ? 'y（半径方向）' : 'y（旋转轴）'),
        zaxis: sceneAxis('z'),
      },
    }
  }, [volume3d, state.f, state.a, state.b, state.axis])

  /* ---------------- 读数条 ---------------- */

  interface ReadoutCell {
    text: string
    tone?: 'ok' | 'bad'
  }
  interface ReadoutRow {
    side: string
    color: string
    cells: ReadoutCell[]
  }

  const readoutRows = useMemo(() => {
    const rows: ReadoutRow[] = []
    const functionName = app === 'work' ? '力函数 F(x)' : '被积函数 f(x)'
    rows.push({
      side: '函数',
      color: CINNABAR,
      cells: [
        { text: functionName + ' = ' + state.f },
        ...(app === 'area' ? [{ text: '比较曲线 g(x) = ' + state.g }] : []),
      ],
    })
    rows.push({
      side: '区间',
      color: INK_2,
      cells: [
        { text: '[a, b] = [' + fmt(state.a, 5) + ', ' + fmt(state.b, 5) + ']' },
        { text: '长度 = ' + fmt(span, 5) },
      ],
    })
    rows.push({
      side: '分段',
      color: INDIGO,
      cells: [{ text: 'n = ' + state.n }, { text: '方法 = 复合辛普森' }],
    })
    rows.push({
      side: '结果',
      color: GAMBOGE,
      cells: [
        {
          text:
            meta.resultLabel + ' = ' + (currentValue === null ? '不可得' : fmt(currentValue, 6)),
        },
      ],
    })
    if (app === 'area') {
      rows[rows.length - 1].cells.push({
        text: '带符号积分 = ' + (calc.area.signed === null ? '不可得' : fmt(calc.area.signed, 6)),
      })
      rows[rows.length - 1].cells.push({
        text: '分段数 = ' + String(calc.area.segments.length),
      })
    }
    if (app === 'volume') {
      rows[rows.length - 1].cells.push({
        text: state.axis === 'x' ? '圆盘法（绕 x 轴）' : '壳层法（绕 y 轴）',
      })
    }
    if (app === 'arclength') {
      rows[rows.length - 1].cells.push({
        text: calc.arclength.improper ? '端点 f′ 不存在 · 折线法' : 'f′ 用中心差分求得',
      })
    }
    if (app === 'average') {
      rows[rows.length - 1].cells.push({
        text:
          '∫f dx = ' + (calc.average.integral === null ? '不可得' : fmt(calc.average.integral, 6)),
      })
      rows[rows.length - 1].cells.push({
        text: 'ξ ≈ ' + (calc.average.xi === null ? '未找到' : fmt(calc.average.xi, 4)),
      })
    }
    if (app === 'work') {
      rows[rows.length - 1].cells.push({
        text: '总做功 ∫|F|dx = ' + (calc.work.total === null ? '不可得' : fmt(calc.work.total, 6)),
      })
    }
    rows.push({
      side: '解析解',
      color: MALACHITE,
      cells:
        exact === null
          ? [{ text: '未提供解析值（改函数或区间后不再可比）' }]
          : [
              { text: '解析值 = ' + fmt(exact, 6) },
              {
                text:
                  '相对偏差 = ' +
                  (exactRelative === null ? '—' : fmt(exactRelative, 3)) +
                  '（容差 ' +
                  fmt(EXACT_TOLERANCE, 0) +
                  '）',
                tone: exactOk ? 'ok' : 'bad',
              },
            ],
    })
    rows.push({
      side: '收敛',
      color: PURPLE,
      cells:
        convergenceDiff === null
          ? [{ text: 'n 与 2n 的结果不可比（算不出）' }]
          : [
              {
                text: '|I(n) − I(2n)| / |I(2n)| = ' + fmt(convergenceDiff, 3),
                tone: converged ? 'ok' : 'bad',
              },
              { text: converged ? '两档分段已一致 ✓' : '两档分段仍有差别 ✗' },
            ],
    })
    rows.push({
      side: '当前',
      color: AZURITE,
      cells: [
        { text: '扫描到 x = ' + fmt(sweepX, 5) },
        {
          text:
            app === 'average'
              ? '当前平均高度 = ' + (partial === null ? '不可得' : fmt(partial, 5))
              : '当前累计 = ' + (partial === null ? '不可得' : fmt(partial, 5)),
        },
      ],
    })
    return rows
  }, [
    app,
    state.f,
    state.g,
    state.a,
    state.b,
    state.n,
    state.axis,
    span,
    sweepX,
    partial,
    currentValue,
    exact,
    exactRelative,
    exactOk,
    convergenceDiff,
    converged,
    calc,
    meta.resultLabel,
  ])

  const renderReadout = () => (
    <div className="viz-readout" aria-label="定积分应用实时读数">
      <div className="viz-readout-head">
        <span className="viz-readout-title">{meta.readoutTitle}</span>
        <span className="viz-readout-formula">{meta.readoutFormula}</span>
      </div>
      {readoutRows.map((row) => (
        <Fragment key={row.side}>
          <span className="viz-readout-side" style={{ color: row.color }}>
            {row.side}
          </span>
          {row.cells.map((cell, index) => (
            <span
              key={row.side + '-' + index}
              className={'viz-readout-cell ' + (cell.tone ? cell.tone : '')}
            >
              {cell.text}
            </span>
          ))}
        </Fragment>
      ))}
    </div>
  )

  const badge = useMemo(() => {
    if (currentValue === null) {
      return { ok: false, text: '数值不可得 · 请检查函数与区间' }
    }
    const parts = [meta.resultLabel + ' = ' + fmt(currentValue, 5)]
    if (exact !== null) {
      parts.push(
        '相对偏差 ' +
          (exactRelative === null ? '—' : fmt(exactRelative, 3)) +
          (exactOk ? ' ✓' : ' ✗')
      )
    }
    if (convergenceDiff !== null) {
      parts.push('n 与 2n 相对差 ' + fmt(convergenceDiff, 3) + (converged ? ' ✓' : ' ✗'))
    }
    return { ok: exact === null ? true : exactOk, text: parts.join(' · ') }
  }, [currentValue, exact, exactRelative, exactOk, convergenceDiff, converged, meta.resultLabel])

  /* ---------------- 说明栏 ---------------- */

  const renderNote = () => {
    const parts: string[] = []
    if (currentValue === null) {
      parts.push(
        currentCalc.message ?? '当前参数下这个量算不出来（不可得）：请检查函数表达式与积分区间。'
      )
    } else {
      parts.push(
        '当前 n = ' +
          state.n +
          '，' +
          meta.resultLabel +
          ' = ' +
          fmt(currentValue, 6) +
          '；用 2n 段再算一次是 ' +
          (currentValue2n === null ? '不可得' : fmt(currentValue2n, 6)) +
          '，两者的相对差是 ' +
          (convergenceDiff === null ? '不可得' : fmt(convergenceDiff, 3)) +
          '。'
      )
    }
    if (app === 'area') {
      const signedAbs = calc.area.signed === null ? null : Math.abs(calc.area.signed)
      const sameAsArea =
        signedAbs !== null &&
        calc.area.area !== null &&
        Math.abs(calc.area.area - signedAbs) <= 1e-9 * Math.max(1, Math.abs(calc.area.area))
      parts.push(
        '带符号积分是 ' +
          (calc.area.signed === null ? '不可得' : fmt(calc.area.signed, 6)) +
          '，几何面积是 ' +
          (calc.area.area === null ? '不可得' : fmt(calc.area.area, 6)) +
          '；' +
          (sameAsArea
            ? '两者相同，说明这一段里没有出现上下抵消。'
            : '两者不相等，说明曲线与比较曲线的上下关系在区间里发生过变化，按交点分段才是对的。')
      )
      parts.push(
        '本次检测到 ' +
          String(calc.area.crossings.length) +
          ' 个交点，曲线被切成 ' +
          String(calc.area.segments.length) +
          ' 段分别积分。'
      )
    }
    if (app === 'volume') {
      const crossesZero = lo < 0 && hi > 0
      parts.push(
        state.axis === 'x'
          ? '圆盘法把每一段看成半径 |f(x)| 的圆盘，体积是 π∫f²dx；被积函数变号不影响结果，因为半径取了绝对值。'
          : '壳层法把每一段看成半径 |x|、高 |f(x)| 的薄壳，体积是 2π∫|x||f|dx；' +
              (crossesZero
                ? '当前区间跨过 0，半径取绝对值才不会被左右两半抵消掉。'
                : '当前区间不跨 0，半径就是 x 本身。')
      )
    }
    if (app === 'arclength') {
      parts.push(
        calc.arclength.improper
          ? '这一段上函数在区间外没有定义，端点处 f′ 不存在，弧长公式在那里失效、成为反常积分；此时改用折线法（多边形法）近似，它本来就是弧长的定义式。'
          : '弧长用复合辛普森公式积 √(1+f′²)，其中 f′ 由中心差分数值求导得到；差分步长与分段数决定了精度，属于数值近似而非解析结果。'
      )
    }
    if (app === 'average') {
      parts.push(
        calc.average.xi === null
          ? '没有在这个区间里找到使 f(ξ) 等于平均值的点（可能是函数在区间内有跳跃）。'
          : '由积分中值定理，存在 ξ ≈ ' +
              fmt(calc.average.xi, 5) +
              ' 使 f(ξ) = ' +
              fmt(calc.average.average ?? 0, 5) +
              '，这个高度在曲线上确实能取到。'
      )
    }
    if (app === 'work') {
      const netAbs = calc.work.net === null ? null : Math.abs(calc.work.net)
      const sameAsTotal =
        netAbs !== null &&
        calc.work.total !== null &&
        Math.abs(calc.work.total - netAbs) <= 1e-9 * Math.max(1, Math.abs(calc.work.total))
      parts.push(
        '净做功是 ∫F dx（正负抵消后的结果），总做功是 ∫|F| dx；' +
          (sameAsTotal
            ? '两者相同，说明力在整个区间里没有换过方向。'
            : '两者不相等，说明力的方向在途中反过。')
      )
    }
    parts.push('数值积分由页面本地计算，非后端接口；分段数 n 越大越精确。')
    return <p className="viz-note">{parts.join(' ')}</p>
  }

  const hasError = Boolean(compiled.error) || reversed
  const errorMessage = compiled.error
    ? '表达式无法解析：' +
      compiled.error +
      '（可用 x、+ − × ÷、** 以及 sin cos tan exp log sqrt abs）'
    : reversed
      ? '积分下限 a 大于上限 b：请把区间改成 [b, a]（可以在下方点「交换 a、b」）'
      : null

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '定积分的应用' },
        ]}
        title="定积分的应用"
      />

      <VisualizationWorkspace
        visualizationTitle={meta.readoutTitle}
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="选择应用并调整函数、区间与分段数"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={hasError}
                >
                  {isPlaying ? '暂停' : '播放扫描动画'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={hasError}
                >
                  复位到 a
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
                  <label>扫描进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.002"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={hasError}
                  />
                </div>
              </div>
            }
          >
            <TabBar
              tabs={APP_TABS}
              active={app}
              onChange={(key) => update({ app: key })}
              label="定积分的应用类型"
            />

            <div className="form-section">
              <div className="form-group">
                <label>{app === 'work' ? '力函数 F(x)' : '被积函数 f(x)'}</label>
                <input
                  type="text"
                  value={state.f}
                  onChange={(e) => update({ f: e.target.value })}
                  placeholder="例如: x**2, sin(x), sqrt(1-x**2)"
                />
              </div>

              {app === 'area' && (
                <div className="form-group">
                  <label>比较曲线 g(x)</label>
                  <input
                    type="text"
                    value={state.g}
                    onChange={(e) => update({ g: e.target.value })}
                    placeholder="例如: 0, x**2"
                  />
                </div>
              )}

              <div className="form-row">
                <div className="form-group">
                  <label>积分下限 a</label>
                  <input
                    type="number"
                    step="0.1"
                    value={state.a}
                    onChange={(e) => update({ a: parseFloat(e.target.value) })}
                  />
                </div>
                <div className="form-group">
                  <label>积分上限 b</label>
                  <input
                    type="number"
                    step="0.1"
                    value={state.b}
                    onChange={(e) => update({ b: parseFloat(e.target.value) })}
                  />
                </div>
              </div>
              <button className="btn btn-secondary btn-sm" onClick={swapInterval} type="button">
                交换 a、b
              </button>

              <div className="form-group">
                <label>分段数 n: {state.n}</label>
                <input
                  type="range"
                  min={MIN_N}
                  max={MAX_N}
                  step="8"
                  value={state.n}
                  onChange={(e) => update({ n: parseInt(e.target.value) }, false)}
                />
                <div
                  className="form-helper"
                  style={{ display: 'flex', justifyContent: 'space-between' }}
                >
                  <span>{MIN_N}</span>
                  <span>1024</span>
                  <span>{MAX_N}</span>
                </div>
              </div>

              {app === 'volume' && (
                <div className="form-group">
                  <label>旋转轴与方法</label>
                  <select
                    value={state.axis}
                    onChange={(e) => update({ axis: e.target.value as 'x' | 'y' })}
                  >
                    <option value="x">绕 x 轴（圆盘法）</option>
                    <option value="y">绕 y 轴（壳层法）</option>
                  </select>
                </div>
              )}
            </div>

            <div className="form-section">
              <label className="form-label">预设示例（含反例与退化情形）</label>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    className={
                      'limit-example-chip ' +
                      (state.app === preset.app &&
                      state.f === preset.f &&
                      state.a === preset.a &&
                      state.b === preset.b &&
                      (preset.g === undefined || state.g === preset.g)
                        ? 'active'
                        : '')
                    }
                    onClick={() => applyPreset(preset)}
                    title={preset.description}
                  >
                    <span className="limit-example-name">
                      {preset.label}
                      <span
                        style={{
                          marginLeft: '0.4rem',
                          color:
                            preset.kind === 'classic'
                              ? INK_3
                              : preset.kind === 'counter'
                                ? CINNABAR
                                : GAMBOGE,
                        }}
                      >
                        [{KIND_LABEL[preset.kind]}]
                      </span>
                    </span>
                    <span className="limit-example-desc">{preset.description}</span>
                  </button>
                ))}
              </div>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {errorMessage && <ErrorState message={errorMessage} />}

            {hasError ? (
              <div className="empty-state" role="status">
                <div className="empty-state-icon">📐</div>
                <p>{errorMessage ?? '参数还不完整'}</p>
                <p>改好之后，积分区间会从 a 扫到 b，面积与体积随之长出来。</p>
              </div>
            ) : (
              <VisualizationCard
                title={meta.readoutTitle}
                subtitle={meta.formula}
                rightAction={
                  <span className={'limit-status-badge ' + (badge.ok ? 'success' : 'warning')}>
                    {badge.text}
                  </span>
                }
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={plotData as unknown as PlotParams['data']}
                      layout={plotLayout as unknown as PlotParams['layout']}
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
                  {app === 'volume' && volume3d && (
                    <div className="visualization-plot-wrapper">
                      <Plot
                        data={volume3d as unknown as PlotParams['data']}
                        layout={volume3dLayout}
                        config={{ responsive: true }}
                        style={{ width: '100%', height: '100%' }}
                      />
                    </div>
                  )}
                </div>
              </VisualizationCard>
            )}
          </>
        }
        infoPanels={
          <>
            <CollapsibleSection title="当前读数与判据" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>应用类型</span>
                  <span>{meta.label}</span>
                </div>
                <div className="info-item">
                  <span>被积函数</span>
                  <span>{state.f}</span>
                </div>
                {app === 'area' && (
                  <div className="info-item">
                    <span>比较曲线</span>
                    <span>{state.g}</span>
                  </div>
                )}
                <div className="info-item">
                  <span>积分区间</span>
                  <span>
                    [{fmt(state.a, 5)}, {fmt(state.b, 5)}]
                  </span>
                </div>
                <div className="info-item">
                  <span>分段数</span>
                  <span>n = {state.n}（复合辛普森）</span>
                </div>
                <div className="info-item">
                  <span>{meta.resultLabel}</span>
                  <span>{currentValue === null ? '不可得' : fmt(currentValue, 6)}</span>
                </div>
                <div className="info-item">
                  <span>2n 段结果</span>
                  <span>{currentValue2n === null ? '不可得' : fmt(currentValue2n, 6)}</span>
                </div>
                <div className="info-item">
                  <span>解析值</span>
                  <span>{exact === null ? '未提供' : fmt(exact, 6)}</span>
                </div>
                <div className="info-item">
                  <span>n 与 2n 相对差</span>
                  <span>{convergenceDiff === null ? '不可得' : fmt(convergenceDiff, 4)}</span>
                </div>
              </div>
              {renderNote()}
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                <span style={{ color: CINNABAR }}>●</span>{' '}
                {app === 'work' ? '力函数 F(x)' : '被积函数 f(x)'}
                <br />
                {app === 'area' && (
                  <>
                    <span style={{ color: AZURITE }}>●</span> 比较曲线 g(x)
                    <br />
                    <span style={{ color: INDIGO }}>▧</span> 阴影：f 与 g 之间的面积（按交点分段
                    填充）
                    <br />
                    <span style={{ color: PURPLE }}>┄</span> 交点处的分割线与带符号积分的数值
                    <br />
                    <span style={{ color: MALACHITE }}>●</span> 交点坐标标注
                    <br />
                  </>
                )}
                {app === 'volume' && (
                  <>
                    <span style={{ color: INDIGO }}>▧</span> 阴影：被旋转的区域（曲线与 x 轴 之间）
                    <br />
                    <span style={{ color: GAMBOGE }}>│</span> 母线：圆盘法画竖直线，壳层法画 水平线
                    <br />
                    <span style={{ color: AZURITE }}>▨</span> 三维曲面：旋转体的表面，随进度
                    沿旋转轴长出来
                    <br />
                  </>
                )}
                {app === 'arclength' && (
                  <>
                    <span style={{ color: MALACHITE }}>▧</span> 右轴曲线：被积函数
                    √(1+f′²)，它下面的面积就是弧长
                    <br />
                  </>
                )}
                {app === 'average' && (
                  <>
                    <span style={{ color: GAMBOGE }}>┄</span> 平均值水平线 f̄
                    <br />
                    <span style={{ color: MALACHITE }}>▧</span> 曲线在平均线以上的部分
                    <br />
                    <span style={{ color: PURPLE }}>▧</span> 曲线在平均线以下的部分（两块面积
                    恰好抵消）
                    <br />
                  </>
                )}
                {app === 'work' && (
                  <>
                    <span style={{ color: MALACHITE }}>▧</span> 力为正时在 x 轴上方的部分（正 做功）
                    <br />
                    <span style={{ color: PURPLE }}>▧</span> 力为负时在 x 轴下方的部分（负做功）
                    <br />
                  </>
                )}
                <span style={{ color: INK }}>│</span> 当前扫描到的位置
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="定积分应用一览" defaultExpanded={false}>
              <p>
                平面图形面积：A = ∫ₐᵇ |f(x) − g(x)| dx。区间内两曲线相交时必须分段，否则
                上下会互相抵消。
                <br />
                旋转体体积：绕 x 轴用圆盘法 V = π∫ₐᵇ f² dx；绕 y 轴用壳层法 V = 2π∫ₐᵇ |x||f(x)| dx。
                <br />
                曲线弧长：L = ∫ₐᵇ √(1 + f′(x)²) dx，f′ 用中心差分数值求导。
                <br />
                区间平均值：f̄ = (1/(b − a)) ∫ₐᵇ f(x) dx，与积分中值定理呼应。
                <br />
                变力做功：W = ∫ₐᵇ F(x) dx（沿 x 轴方向的变力），∫|F|dx 是总做功。
              </p>
              <p className="viz-note">
                数值积分由页面本地计算，非后端接口；分段数 n 越大越精确。弧长的导数用中心差分
                近似，步长与分段数共同决定精度。
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
