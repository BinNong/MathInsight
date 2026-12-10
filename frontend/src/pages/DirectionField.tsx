import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Annotations, Data, Layout, PlotMouseEvent, PlotRelayoutEvent } from 'plotly.js'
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
import { parseJsonParam, useShareState } from '../lib/shareState'

/**
 * 一阶常微分方程 y′ = f(x, y) 的方向场与积分曲线。
 *
 * 全部数值计算都在页面内完成：方向场线段、解曲线、等倾线、平衡解都来自
 * 本地确定性 RK4 积分与网格扫描，不请求后端的微分方程接口。
 *
 * 术语约定
 *   方向场（斜率场）：在每个网格点画一段表示该点切线方向的小线段。
 *   积分曲线（解曲线）：从初值 (x₀, y₀) 出发、顺着方向场积分出来的特解。
 *   等倾线（isocline）：满足 f(x, y) = c 的点组成的曲线，c = 0 时是零斜率等倾线。
 *   平衡解：斜率处处为 0 的水平线 y ≡ c，即 f(x, c) ≡ 0。
 */

/* =====================================================
   一、页面内的表达式解析与求值
   ===================================================== */

/** 解析后的右端函数 f(x, y) */
type ExprFn = (x: number, y: number) => number

/** 表达式解析错误：消息直接展示给用户 */
class ExprError extends Error {}

/** 允许使用的函数名与实现，与后端白名单保持一致 */
const FUNCTIONS: Record<string, (v: number) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  asin: Math.asin,
  acos: Math.acos,
  atan: Math.atan,
  sinh: Math.sinh,
  cosh: Math.cosh,
  tanh: Math.tanh,
  exp: Math.exp,
  log: Math.log,
  ln: Math.log,
  sqrt: Math.sqrt,
  abs: Math.abs,
  ceiling: Math.ceil,
  floor: Math.floor,
  sign: Math.sign,
}

const MAX_EXPR_LENGTH = 200
const MAX_EXPR_TOKENS = 160

type Token =
  | { kind: 'number'; text: string; value: number }
  | { kind: 'name'; text: string }
  | { kind: 'operator'; text: string }
  | { kind: 'leftParen'; text: string }
  | { kind: 'rightParen'; text: string }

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
      const text = source.slice(i, j)
      const value = Number(text)
      if (!Number.isFinite(value)) throw new ExprError(`数字「${text}」无法解析`)
      tokens.push({ kind: 'number', text, value })
      i = j
      continue
    }
    if (/[A-Za-z_]/.test(ch)) {
      let j = i
      while (j < source.length && /[A-Za-z0-9_]/.test(source[j])) j += 1
      tokens.push({ kind: 'name', text: source.slice(i, j) })
      i = j
      continue
    }
    if (ch === '(') {
      tokens.push({ kind: 'leftParen', text: ch })
      i += 1
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rightParen', text: ch })
      i += 1
      continue
    }
    if (ch === '*' && source[i + 1] === '*') {
      tokens.push({ kind: 'operator', text: '**' })
      i += 2
      continue
    }
    if ('+-*/^'.includes(ch)) {
      tokens.push({ kind: 'operator', text: ch })
      i += 1
      continue
    }
    throw new ExprError(`无法识别的字符「${ch}」`)
  }
  return tokens
}

/** 递归下降解析：把表达式编译成可直接调用的函数 */
class ExprParser {
  private tokens: Token[]
  private pos = 0

  constructor(tokens: Token[]) {
    this.tokens = tokens
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos]
  }

  private take(): Token | undefined {
    return this.tokens[this.pos++]
  }

  parse(): ExprFn {
    const fn = this.parseExpression()
    const rest = this.peek()
    if (rest) throw new ExprError(`表达式末尾有多余内容「${rest.text}」`)
    return fn
  }

  /** expression := term (('+' | '-') term)* */
  private parseExpression(): ExprFn {
    let left = this.parseTerm()
    for (;;) {
      const token = this.peek()
      if (!token || token.kind !== 'operator' || (token.text !== '+' && token.text !== '-')) break
      this.take()
      const right = this.parseTerm()
      const lhs = left
      left =
        token.text === '+' ? (x, y) => lhs(x, y) + right(x, y) : (x, y) => lhs(x, y) - right(x, y)
    }
    return left
  }

  /** term := unary (('*' | '/') unary | 隐式乘法因子)* */
  private parseTerm(): ExprFn {
    let left = this.parseUnary()
    for (;;) {
      const token = this.peek()
      if (!token) break
      if (token.kind === 'operator' && (token.text === '*' || token.text === '/')) {
        this.take()
        const right = this.parseUnary()
        const lhs = left
        left =
          token.text === '*' ? (x, y) => lhs(x, y) * right(x, y) : (x, y) => lhs(x, y) / right(x, y)
        continue
      }
      // 隐式乘法：2x、3(x+1)、sin(x)cos(x)
      if (token.kind === 'number' || token.kind === 'name' || token.kind === 'leftParen') {
        const right = this.parseUnary()
        const lhs = left
        left = (x, y) => lhs(x, y) * right(x, y)
        continue
      }
      break
    }
    return left
  }

  /** unary := ('-' | '+') unary | power */
  private parseUnary(): ExprFn {
    const token = this.peek()
    if (token && token.kind === 'operator' && token.text === '-') {
      this.take()
      const arg = this.parseUnary()
      return (x, y) => -arg(x, y)
    }
    if (token && token.kind === 'operator' && token.text === '+') {
      this.take()
      return this.parseUnary()
    }
    return this.parsePower()
  }

  /** power := primary (('^' | '**') unary)? */
  private parsePower(): ExprFn {
    const base = this.parsePrimary()
    const token = this.peek()
    if (token && token.kind === 'operator' && (token.text === '^' || token.text === '**')) {
      this.take()
      const exponent = this.parseUnary()
      return (x, y) => Math.pow(base(x, y), exponent(x, y))
    }
    return base
  }

  /** primary := number | name | name '(' expression ')' | '(' expression ')' */
  private parsePrimary(): ExprFn {
    const token = this.take()
    if (!token) throw new ExprError('表达式意外结束')
    if (token.kind === 'number') {
      const value = token.value
      return () => value
    }
    if (token.kind === 'leftParen') {
      const inner = this.parseExpression()
      const close = this.take()
      if (!close || close.kind !== 'rightParen') throw new ExprError('括号没有配对')
      return inner
    }
    if (token.kind === 'name') {
      const name = token.text
      if (name === 'x') return (x) => x
      if (name === 'y') return (_x, y) => y
      if (name === 'pi') return () => Math.PI
      if (name === 'E') return () => Math.E
      const next = this.peek()
      if (next && next.kind === 'leftParen') {
        this.take()
        const arg = this.parseExpression()
        const close = this.take()
        if (!close || close.kind !== 'rightParen')
          throw new ExprError(`函数 ${name} 的括号没有配对`)
        const fn = FUNCTIONS[name]
        if (!fn) throw new ExprError(`暂不支持函数「${name}」`)
        return (x, y) => fn(arg(x, y))
      }
      if (FUNCTIONS[name]) throw new ExprError(`函数 ${name} 需要写成 ${name}(x) 的形式`)
      throw new ExprError(`未知符号「${name}」，可用变量只有 x 与 y`)
    }
    throw new ExprError('表达式结构无法解析')
  }
}

/** 把表达式字符串编译成 f(x, y)；失败时抛出带中文原因的错误 */
function compileExpression(source: string): ExprFn {
  const trimmed = source.trim()
  if (!trimmed) throw new ExprError('请先输入方程右端 f(x, y)')
  if (trimmed.length > MAX_EXPR_LENGTH) {
    throw new ExprError(`表达式过长（最多 ${MAX_EXPR_LENGTH} 个字符）`)
  }
  const tokens = tokenize(trimmed)
  if (tokens.length === 0) throw new ExprError('请先输入方程右端 f(x, y)')
  if (tokens.length > MAX_EXPR_TOKENS) throw new ExprError('表达式过于复杂，请简化后重试')
  return new ExprParser(tokens).parse()
}

/* =====================================================
   二、数值计算：方向场、RK4 解曲线、等倾线、平衡解
   ===================================================== */

/** 数值发散的上限：超过它就认为解已经「爆破」，截断曲线 */
const BLOWUP_LIMIT = 1e5

interface CurvePoint {
  x: number
  y: number
}

interface IntegrationResult {
  points: CurvePoint[]
  /** 是否因数值发散而中断 */
  diverged: boolean
  /** 发散发生前的最后一个合法横坐标 */
  divergedAtX: number | null
}

/** 经典四阶 Runge-Kutta 单步 */
function rk4Step(f: ExprFn, x: number, y: number, h: number): number {
  const k1 = f(x, y)
  const k2 = f(x + h / 2, y + (h * k1) / 2)
  const k3 = f(x + h / 2, y + (h * k2) / 2)
  const k4 = f(x + h, y + h * k3)
  return y + (h / 6) * (k1 + 2 * k2 + 2 * k3 + k4)
}

/**
 * 固定步长积分：从 (x0, y0) 沿 dir 方向走 count 步。
 * 每一步的横坐标严格是 x0 + dir * i * h，便于做步长加倍比较。
 */
function integrate(
  f: ExprFn,
  x0: number,
  y0: number,
  dir: 1 | -1,
  h: number,
  count: number
): IntegrationResult {
  const points: CurvePoint[] = [{ x: x0, y: y0 }]
  let x = x0
  let y = y0
  for (let i = 1; i <= count; i += 1) {
    const yNext = rk4Step(f, x, y, dir * h)
    if (!Number.isFinite(yNext) || Math.abs(yNext) > BLOWUP_LIMIT) {
      return { points, diverged: true, divergedAtX: x }
    }
    x = x0 + dir * i * h
    y = yNext
    points.push({ x, y })
  }
  return { points, diverged: false, divergedAtX: null }
}

interface SolutionCurve {
  index: number
  initial: { x: number; y: number }
  /** 从初值向左积分的部分（x 递减） */
  backward: CurvePoint[]
  /** 从初值向右积分的部分（x 递增） */
  forward: CurvePoint[]
  diverged: boolean
  divergedAtX: number | null
  /** 步长加倍给出的相对误差估计 */
  error: number
}

/** 粗细两步比较：返回相对误差估计 */
function estimateError(coarse: CurvePoint[], fine: CurvePoint[]): number {
  const count = Math.min(coarse.length, Math.floor(fine.length / 2) + 1)
  let maxDiff = 0
  let maxValue = 0
  for (let i = 0; i < count; i += 1) {
    const finePoint = fine[2 * i]
    if (!finePoint) break
    maxDiff = Math.max(maxDiff, Math.abs(coarse[i].y - finePoint.y))
    maxValue = Math.max(maxValue, Math.abs(finePoint.y))
  }
  return maxDiff / (1 + maxValue)
}

interface FieldBand {
  color: string
  label: string
  segments: Array<[number, number, number, number]>
}

/** 按斜率大小给线段分档：颜色编码斜率的正负与陡缓 */
const FIELD_BANDS: Array<{ color: string; label: string }> = [
  { color: INDIGO, label: '陡降（斜率 ≤ −2）' },
  { color: AZURITE, label: '缓降（−2 < 斜率 ≤ −0.5）' },
  { color: INK_3, label: '近水平（|斜率| ≤ 0.5）' },
  { color: GAMBOGE, label: '缓升（0.5 < 斜率 < 2）' },
  { color: CINNABAR, label: '陡升（斜率 ≥ 2）' },
]

function bandOf(slope: number): number {
  if (slope <= -2) return 0
  if (slope <= -0.5) return 1
  if (slope < 0.5) return 2
  if (slope < 2) return 3
  return 4
}

interface FieldResult {
  bands: FieldBand[]
  /** 网格节点：悬停提示与点击放置初值都用它 */
  nodes: Array<{ x: number; y: number }>
  /** 视野内斜率的最大绝对值 */
  maxAbsSlope: number
  /** 斜率无法求值的节点比例 */
  undefinedRatio: number
}

/** 在给定矩形内铺方向场线段 */
function buildField(
  f: ExprFn,
  xRange: [number, number],
  yRange: [number, number],
  density: number
): FieldResult {
  const bands: FieldBand[] = FIELD_BANDS.map((band) => ({ ...band, segments: [] }))
  const nodes: Array<{ x: number; y: number }> = []
  const nx = Math.max(4, density)
  const ny = Math.max(4, density)
  const cellW = (xRange[1] - xRange[0]) / (nx - 1)
  const cellH = (yRange[1] - yRange[0]) / (ny - 1)
  const screenLength = 0.42
  let maxAbsSlope = 0
  let undefinedCount = 0
  let total = 0
  for (let i = 0; i < nx; i += 1) {
    const x = xRange[0] + i * cellW
    for (let j = 0; j < ny; j += 1) {
      const y = yRange[0] + j * cellH
      total += 1
      const slope = f(x, y)
      if (!Number.isFinite(slope)) {
        undefinedCount += 1
        continue
      }
      nodes.push({ x, y })
      maxAbsSlope = Math.max(maxAbsSlope, Math.abs(slope))
      // 在「屏幕等比例」的坐标里归一化方向，保证线段长度一致、视觉斜率正确
      const norm = Math.hypot(1, slope)
      const ux = 1 / norm
      const uy = slope / norm
      const dx = ux * screenLength * cellW
      const dy = uy * screenLength * cellH
      bands[bandOf(slope)].segments.push([x - dx / 2, y - dy / 2, x + dx / 2, y + dy / 2])
    }
  }
  return { bands, nodes, maxAbsSlope, undefinedRatio: total > 0 ? undefinedCount / total : 0 }
}

interface IsoChain {
  xs: number[]
  ys: number[]
}

/**
 * 求一列上 f(x, y) = level 的所有根。
 * 变号根用二分法；相切根（例如 y² = 0 只有 y = 0 一根）靠 |g| 的局部极小
 * 加黄金分割细化得到，否则 y′ = y² 这类方程的零斜率等倾线会被整条漏掉。
 */
function columnRoots(
  f: ExprFn,
  x: number,
  level: number,
  yRange: [number, number],
  rows: number
): number[] {
  const g = (y: number) => f(x, y) - level
  const ys: number[] = []
  const values: number[] = []
  for (let j = 0; j <= rows; j += 1) {
    const y = yRange[0] + (j / rows) * (yRange[1] - yRange[0])
    ys.push(y)
    values.push(g(y))
  }
  let maxAbs = 0
  for (const value of values) {
    if (Number.isFinite(value)) maxAbs = Math.max(maxAbs, Math.abs(value))
  }
  // 整列都等于 level（例如退化场 f ≡ 0）：这一列没有「曲线」可言，跳过
  if (maxAbs <= 1e-12) return []

  const roots: number[] = []
  for (let j = 1; j <= rows; j += 1) {
    const a = values[j - 1]
    const b = values[j]
    if (!Number.isFinite(a) || !Number.isFinite(b)) continue
    if (a === 0) {
      roots.push(ys[j - 1])
      continue
    }
    if (a < 0 !== b < 0) {
      let lo = ys[j - 1]
      let hi = ys[j]
      let flo = a
      for (let k = 0; k < 40; k += 1) {
        const mid = (lo + hi) / 2
        const fmid = g(mid)
        if (!Number.isFinite(fmid)) break
        if (flo < 0 !== fmid < 0) hi = mid
        else {
          lo = mid
          flo = fmid
        }
      }
      roots.push((lo + hi) / 2)
    }
  }

  // 相切根：|g| 的局部极小点，用三分法细化
  const candidates: number[] = []
  for (let j = 1; j < rows; j += 1) {
    const a = values[j - 1]
    const b = values[j]
    const c = values[j + 1]
    if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) continue
    const ab = Math.abs(a)
    const bb = Math.abs(b)
    const cb = Math.abs(c)
    if (!(bb <= ab && bb <= cb)) continue
    if (!(bb < ab || bb < cb)) continue
    if (bb > 0.25 * maxAbs) continue
    candidates.push(j)
  }
  candidates.sort((i, j) => Math.abs(values[i]) - Math.abs(values[j]))
  const tangentTol = 1e-4 * (1 + maxAbs)
  for (const j of candidates.slice(0, 6)) {
    let lo = ys[j - 1]
    let hi = ys[j + 1]
    for (let k = 0; k < 60; k += 1) {
      const m1 = lo + (hi - lo) / 3
      const m2 = hi - (hi - lo) / 3
      const v1 = Math.abs(g(m1))
      const v2 = Math.abs(g(m2))
      if (!Number.isFinite(v1) || !Number.isFinite(v2)) break
      if (v1 < v2) hi = m2
      else lo = m1
    }
    const yStar = (lo + hi) / 2
    const value = Math.abs(g(yStar))
    if (Number.isFinite(value) && value <= tangentTol) roots.push(yStar)
  }

  const sorted = roots.slice().sort((a, b) => a - b)
  const unique: number[] = []
  for (const root of sorted) {
    if (unique.length === 0 || Math.abs(root - unique[unique.length - 1]) > 1e-6) unique.push(root)
  }
  return unique
}

/**
 * 计算等倾线 f(x, y) = level 的轨迹：逐列求根，再把相邻列里靠近的根连起来。
 */
function buildIsocline(
  f: ExprFn,
  level: number,
  xRange: [number, number],
  yRange: [number, number],
  columns = 130,
  rows = 130
): IsoChain[] {
  const rootsPerColumn: number[][] = []
  for (let i = 0; i < columns; i += 1) {
    const x = xRange[0] + (i / (columns - 1)) * (xRange[1] - xRange[0])
    rootsPerColumn.push(columnRoots(f, x, level, yRange, rows))
  }

  const chains: IsoChain[] = []
  let prevRoots: number[] = []
  let prevChainOf: number[] = []
  const maxJump = (yRange[1] - yRange[0]) * 0.5
  for (let i = 0; i < columns; i += 1) {
    const x = xRange[0] + (i / (columns - 1)) * (xRange[1] - xRange[0])
    const roots = rootsPerColumn[i]
    const usedChains = new Set<number>()
    const chainOf: number[] = []
    for (const root of roots) {
      let best = -1
      let bestDistance = Infinity
      for (let k = 0; k < prevRoots.length; k += 1) {
        const chain = prevChainOf[k]
        if (usedChains.has(chain)) continue
        const distance = Math.abs(prevRoots[k] - root)
        if (distance < bestDistance) {
          bestDistance = distance
          best = k
        }
      }
      if (best >= 0 && bestDistance < maxJump) {
        const chain = prevChainOf[best]
        chains[chain].xs.push(x)
        chains[chain].ys.push(root)
        usedChains.add(chain)
        chainOf.push(chain)
      } else {
        chains.push({ xs: [x], ys: [root] })
        chainOf.push(chains.length - 1)
      }
    }
    prevRoots = roots
    prevChainOf = chainOf
  }
  return chains.filter((chain) => chain.xs.length > 1)
}

interface EquilibriumResult {
  /** 平衡解所在的水平线高度 */
  levels: number[]
  /** 整个计算区内斜率恒为 0：任意水平线都是平衡解 */
  degenerate: boolean
}

/**
 * 数值判定平衡解：水平线 y ≡ c 上 f(x, c) 恒为 0。
 *
 * 做法：定义 G(c) = max_x |f(x, c)|，平衡解正是 G 的零点。先在 y 上粗扫
 * G 找局部极小，再用三分法细化；细化后 G 仍接近 0 的才算数。
 * 这样 y′ = y² 这类只有相切根的方程也能被正确认出。
 */
function buildEquilibria(
  f: ExprFn,
  xRange: [number, number],
  yRange: [number, number]
): EquilibriumResult {
  let maxAbsSlope = 0
  for (let i = 0; i <= 40; i += 1) {
    const x = xRange[0] + (i / 40) * (xRange[1] - xRange[0])
    for (let j = 0; j <= 40; j += 1) {
      const y = yRange[0] + (j / 40) * (yRange[1] - yRange[0])
      const value = f(x, y)
      if (Number.isFinite(value)) maxAbsSlope = Math.max(maxAbsSlope, Math.abs(value))
    }
  }
  // 整个计算区里 f ≡ 0：退化场，任意水平线都是平衡解
  if (maxAbsSlope <= 1e-12) return { levels: [], degenerate: true }

  const xs: number[] = []
  for (let i = 0; i <= 24; i += 1) xs.push(xRange[0] + (i / 24) * (xRange[1] - xRange[0]))
  const G = (c: number) => {
    let worst = 0
    for (const x of xs) {
      const value = f(x, c)
      if (!Number.isFinite(value)) return Infinity
      worst = Math.max(worst, Math.abs(value))
    }
    return worst
  }

  const samples = 241
  const cs: number[] = []
  for (let i = 0; i < samples; i += 1) {
    cs.push(yRange[0] + (i / (samples - 1)) * (yRange[1] - yRange[0]))
  }
  const values = cs.map(G)
  const candidates: number[] = []
  for (let i = 1; i < samples - 1; i += 1) {
    if (!(values[i] <= values[i - 1] && values[i] <= values[i + 1])) continue
    if (!(values[i] < values[i - 1] || values[i] < values[i + 1])) continue
    candidates.push(i)
  }
  candidates.sort((a, b) => values[a] - values[b])

  const tolerance = 1e-6 * (1 + maxAbsSlope)
  const levels: number[] = []
  for (const i of candidates.slice(0, 12)) {
    let lo = cs[i - 1]
    let hi = cs[i + 1]
    for (let k = 0; k < 60; k += 1) {
      const m1 = lo + (hi - lo) / 3
      const m2 = hi - (hi - lo) / 3
      const v1 = G(m1)
      const v2 = G(m2)
      if (!Number.isFinite(v1) || !Number.isFinite(v2)) break
      if (v1 < v2) hi = m2
      else lo = m1
    }
    const c = (lo + hi) / 2
    if (G(c) <= tolerance) levels.push(c)
  }
  levels.sort((a, b) => a - b)
  return { levels, degenerate: false }
}

/* =====================================================
   三、预设方程
   ===================================================== */

interface InitialCondition {
  x: number
  y: number
}

interface OdePreset {
  key: string
  name: string
  expr: string
  desc: string
  ics: InitialCondition[]
  xRange: [number, number]
  yRange: [number, number]
}

const PRESETS: OdePreset[] = [
  {
    key: 'linear-decay',
    name: '线性衰减 y′ = x − y',
    expr: 'x - y',
    desc: '一阶线性方程：解由特解 x − 1 与齐次解 Ce⁻ˣ 叠加而成',
    ics: [
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ],
    xRange: [-4, 4],
    yRange: [-3, 3],
  },
  {
    key: 'exp-growth',
    name: '指数增长 y′ = y',
    expr: 'y',
    desc: '可分离变量方程：解是 Ceˣ，注意平衡线 y ≡ 0 的位置',
    ics: [
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ],
    xRange: [-2, 2],
    yRange: [-1.5, 4],
  },
  {
    key: 'logistic',
    name: 'Logistic 增长 y′ = y(1 − y)',
    expr: 'y*(1-y)',
    desc: '自治系统：平衡点出现在 y = 0 与 y = 1，比较两条曲线在同一 x 处的间距',
    ics: [
      { x: 0, y: 0.2 },
      { x: 0, y: 0.8 },
    ],
    xRange: [-1, 6],
    yRange: [-0.3, 1.3],
  },
  {
    key: 'logistic-fast',
    name: '快速 Logistic y′ = 2y(1 − y)',
    expr: '2*y*(1-y)',
    desc: '同一相图但转变更快：对比两个初值在相同 x 处的间距',
    ics: [
      { x: 0, y: 0.2 },
      { x: 0, y: 0.8 },
    ],
    xRange: [-1, 3],
    yRange: [-0.3, 1.3],
  },
  {
    key: 'oscillator',
    name: '振子相图 y′ = y − y³',
    expr: 'y - y**3',
    desc: '三次型相图：平衡线 y ≡ −1, 0, 1；从 y = 0 出发看它往哪边走',
    ics: [
      { x: 0, y: 0.5 },
      { x: 0, y: 1.4 },
    ],
    xRange: [-2, 2],
    yRange: [-1.8, 1.8],
  },
  {
    key: 'parabola',
    name: '抛物线族 y′ = x',
    expr: 'x',
    desc: '斜率只与 x 有关：解是一族抛物线 y = x²/2 + C',
    ics: [
      { x: 0, y: 0 },
      { x: 0, y: 1 },
    ],
    xRange: [-3, 3],
    yRange: [-1, 4.5],
  },
  {
    key: 'separable',
    name: '可分离变量 y′ = xy',
    expr: 'x*y',
    desc: '可分离变量：解是 y = Ce^(x²/2)，关于纵轴对称',
    ics: [
      { x: 0, y: 1 },
      { x: 0, y: -0.6 },
    ],
    xRange: [-2, 2],
    yRange: [-0.2, 3],
  },
  {
    key: 'nonlinear',
    name: '非线性 y′ = x² + y',
    expr: 'x**2 + y',
    desc: '非线性方程：斜率同时依赖 x 与 y，无法拆成可分离变量',
    ics: [{ x: 0, y: 0.5 }],
    xRange: [-2, 2],
    yRange: [-2, 2],
  },
  {
    key: 'blowup',
    name: '反例：有限时间爆破 y′ = y²',
    expr: 'y**2',
    desc: '反例：观察解在有限时间内冲向无穷时，曲线如何被截断',
    ics: [
      { x: 0, y: 1 },
      { x: 0, y: 2 },
    ],
    xRange: [-1, 1.4],
    yRange: [-0.5, 12],
  },
  {
    key: 'degenerate',
    name: '退化场：y′ = 0',
    expr: '0',
    desc: '退化情形：斜率处处为 0，任意水平线都是平衡解',
    ics: [
      { x: 0, y: 1 },
      { x: 0, y: -1 },
    ],
    xRange: [-3, 3],
    yRange: [-2, 2],
  },
  {
    key: 'non-unique',
    name: '反例：奇点解不唯一 y′ = √|y|',
    expr: 'sqrt(abs(y))',
    desc: '反例：y₀ = 0 处不满足 Lipschitz 条件，比较它与另一条解的分离方式',
    ics: [
      { x: 0, y: 0 },
      { x: 0, y: 1 },
    ],
    xRange: [-1, 3],
    yRange: [-0.3, 2],
  },
]

/** 解曲线用色：按初值顺序循环 */
const CURVE_COLORS = [CINNABAR, INDIGO, PURPLE, AZURITE, GAMBOGE, INK]
/** 平衡解水平线 */
const EQUILIBRIUM_COLOR = MALACHITE
/** 等倾线 */
const ISOCLINE_COLOR = INK_2

/** 最多同时显示几条解曲线 */
const MAX_IC_COUNT = 6

/** 默认初值条件：两条解曲线，与页面初始状态一致 */
const DEFAULT_ICS: InitialCondition[] = [
  { x: 0, y: 1 },
  { x: 0, y: -1 },
]
const DEFAULT_ICS_JSON = JSON.stringify(DEFAULT_ICS)

/** 等倾线可选值：与控制面板下拉框一致，none 表示不叠加 */
const ISOCLINE_OPTIONS = ['none', '0', '1', '-1', '2']

/** 初值列表形状守卫：1~MAX_IC_COUNT 条，每条是 {x, y} 两个有限数 */
function isInitialConditionList(value: unknown): value is InitialCondition[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > MAX_IC_COUNT) return false
  return value.every((item) => {
    if (typeof item !== 'object' || item === null) return false
    const record = item as Record<string, unknown>
    if (Object.keys(record).join(',') !== 'x,y') return false
    return (
      typeof record.x === 'number' &&
      Number.isFinite(record.x) &&
      typeof record.y === 'number' &&
      Number.isFinite(record.y)
    )
  })
}

/** 一轮动画时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 7000

interface ViewBox {
  x: [number, number]
  y: [number, number]
}

/** 解点相对平衡解的状态：全部由数值比较得出 */
type ApproachState = 'on' | 'closer' | 'farther' | 'level'

export default function DirectionField() {
  // 分享状态：方程右端、方向场密度、初值列表、等倾线与积分步数编码进 URL，
  // 复制链接即可复现这张图。表达式先过本页的解析器，初值列表用 JSON 传并做形状守卫。
  const { initial: shared, publish: publishShare } = useShareState({
    expr: 'x - y',
    density: 15,
    ics: DEFAULT_ICS_JSON,
    iso: 'none',
    steps: 400,
  })
  let sharedExpr = 'x - y'
  try {
    compileExpression(shared.expr)
    sharedExpr = shared.expr
  } catch {
    sharedExpr = 'x - y'
  }
  const sharedDensity = Math.min(28, Math.max(9, Math.round(shared.density)))
  const sharedIcs = parseJsonParam(shared.ics, DEFAULT_ICS, isInitialConditionList)
  const sharedIso = ISOCLINE_OPTIONS.includes(shared.iso) ? shared.iso : 'none'
  const sharedSteps = Math.min(800, Math.max(100, Math.round(shared.steps / 50) * 50))
  const sharedChanged =
    sharedExpr !== 'x - y' ||
    sharedDensity !== 15 ||
    JSON.stringify(sharedIcs) !== DEFAULT_ICS_JSON ||
    sharedIso !== 'none' ||
    sharedSteps !== 400
  // 参数来自链接时不属于任何预设，与手动改参数后的行为保持一致
  const [presetKey, setPresetKey] = useState<string | null>(sharedChanged ? null : 'linear-decay')
  const [expr, setExpr] = useState<string>(sharedExpr)
  const [density, setDensity] = useState(sharedDensity)
  const [ics, setIcs] = useState<InitialCondition[]>(() => sharedIcs.map((ic) => ({ ...ic })))
  const [activeIndex, setActiveIndex] = useState(0)
  const [isoclineLevel, setIsoclineLevel] = useState<number | null>(
    sharedIso === 'none' ? null : Number(sharedIso)
  )
  const [viewScale, setViewScale] = useState(1)
  const [stepCount, setStepCount] = useState(sharedSteps)

  // 用户当前的缩放 / 平移视图：改数据时保留
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 动画：progress 从 0 走到 1，沿解曲线从初值推进
  const [progress, setProgress] = useState(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(0)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      expr,
      density,
      ics: JSON.stringify(ics),
      iso: isoclineLevel === null ? 'none' : String(isoclineLevel),
      steps: stepCount,
    })
  }, [expr, density, ics, isoclineLevel, stepCount, publishShare])

  const preset = useMemo(() => PRESETS.find((item) => item.key === presetKey) ?? null, [presetKey])

  /** 计算区：预设给出，或由当前初值推算 */
  const window: ViewBox = useMemo(() => {
    const base = preset
      ? { x: preset.xRange, y: preset.yRange }
      : (() => {
          const xs = ics.map((ic) => ic.x)
          const ys = ics.map((ic) => ic.y)
          const minX = Math.min(...xs)
          const maxX = Math.max(...xs)
          const minY = Math.min(...ys)
          const maxY = Math.max(...ys)
          return {
            x: [minX - 3, maxX + 3] as [number, number],
            y: [minY - 3, maxY + 3] as [number, number],
          }
        })()
    const cx = (base.x[0] + base.x[1]) / 2
    const cy = (base.y[0] + base.y[1]) / 2
    const halfX = ((base.x[1] - base.x[0]) / 2) * viewScale
    const halfY = ((base.y[1] - base.y[0]) / 2) * viewScale
    return {
      x: [cx - halfX, cx + halfX],
      y: [cy - halfY, cy + halfY],
    }
  }, [preset, ics, viewScale])

  /** 表达式解析：出错时给出中文原因 */
  const compiled = useMemo(() => {
    try {
      return { fn: compileExpression(expr) as ExprFn | null, error: null as string | null }
    } catch (error) {
      const message = error instanceof ExprError ? error.message : '表达式无法解析，请检查输入'
      return { fn: null as ExprFn | null, error: message }
    }
  }, [expr])

  const f = compiled.fn

  /** 积分步长：把 x 区间等分成 stepCount 段 */
  const stepSize = useMemo(
    () => (window.x[1] - window.x[0]) / Math.max(20, stepCount),
    [window.x, stepCount]
  )

  /** 解曲线：每个初值向前后各积分一次 */
  const curves = useMemo<SolutionCurve[]>(() => {
    if (!f) return []
    const h = stepSize
    const result: SolutionCurve[] = []
    ics.forEach((ic, index) => {
      const forwardCount = Math.max(0, Math.floor((window.x[1] - ic.x) / h + 1e-9))
      const backwardCount = Math.max(0, Math.floor((ic.x - window.x[0]) / h + 1e-9))
      const forward = integrate(f, ic.x, ic.y, 1, h, forwardCount)
      const backward = integrate(f, ic.x, ic.y, -1, h, backwardCount)
      const fineForward = integrate(f, ic.x, ic.y, 1, h / 2, forwardCount * 2)
      const fineBackward = integrate(f, ic.x, ic.y, -1, h / 2, backwardCount * 2)
      const error = Math.max(
        estimateError(forward.points, fineForward.points),
        estimateError(backward.points, fineBackward.points)
      )
      result.push({
        index,
        initial: { ...ic },
        backward: backward.points,
        forward: forward.points,
        diverged: forward.diverged || backward.diverged,
        divergedAtX: forward.diverged ? forward.divergedAtX : backward.divergedAtX,
        error,
      })
    })
    return result
  }, [f, ics, stepSize, window.x])

  /** 默认视野：框住初值附近的解曲线，而不是整个计算区 */
  const defaultView = useMemo<ViewBox | null>(() => {
    if (curves.length === 0) return null
    const yLimit = 2 * (window.y[1] - window.y[0])
    const xLimit = [Math.min(...ics.map((ic) => ic.x)) - 1, Math.max(...ics.map((ic) => ic.x)) + 4]
    const xs: number[] = []
    const ys: number[] = []
    curves.forEach((curve) => {
      const all = [...curve.backward, ...curve.forward]
      all.forEach((point) => {
        if (Math.abs(point.y) > yLimit) return
        if (point.x < xLimit[0] || point.x > xLimit[1]) return
        xs.push(point.x)
        ys.push(point.y)
      })
      xs.push(curve.initial.x)
      ys.push(curve.initial.y)
    })
    if (xs.length === 0) return null
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    const padX = Math.max((maxX - minX) * 0.12, 0.3)
    const padY = Math.max((maxY - minY) * 0.12, 0.3)
    return {
      x: [Math.max(window.x[0], minX - padX), Math.min(window.x[1], maxX + padX)],
      y: [Math.max(window.y[0], minY - padY), Math.min(window.y[1], maxY + padY)],
    }
  }, [curves, window, ics])

  /** 可见范围：用户缩放优先，否则用默认视野 */
  const visibleRange = viewRange ?? defaultView ?? window

  /** 方向场：铺在当前视野上 */
  const field = useMemo(() => {
    if (!f) return null
    return buildField(f, visibleRange.x, visibleRange.y, density)
  }, [f, visibleRange, density])

  /** 等倾线：可选叠加 */
  const isocline = useMemo(() => {
    if (!f || isoclineLevel === null) return null
    return buildIsocline(f, isoclineLevel, visibleRange.x, visibleRange.y)
  }, [f, isoclineLevel, visibleRange])

  /** 平衡解：数值判定斜率恒为 0 的水平线 */
  const equilibria = useMemo(() => {
    if (!f) return null
    return buildEquilibria(f, window.x, window.y)
  }, [f, window])

  /** 当前聚焦的解曲线 */
  const activeCurve = curves.length > 0 ? curves[Math.min(activeIndex, curves.length - 1)] : null

  /** 动画推进到的位置：沿当前曲线的正向部分按比例走 */
  const currentIndex = useMemo(() => {
    if (!activeCurve) return 0
    const last = activeCurve.forward.length - 1
    if (last <= 0) return 0
    return Math.min(last, Math.max(0, Math.round(progress * last)))
  }, [activeCurve, progress])

  const currentPoint = useMemo<CurvePoint | null>(() => {
    if (!activeCurve) return null
    if (activeCurve.forward.length === 0) return { ...activeCurve.initial }
    return activeCurve.forward[currentIndex] ?? null
  }, [activeCurve, currentIndex])

  /** 当前解点处的斜率：直接代入右端函数 */
  const currentSlope = useMemo(() => {
    if (!f || !currentPoint) return null
    const value = f(currentPoint.x, currentPoint.y)
    return Number.isFinite(value) ? value : null
  }, [f, currentPoint])

  /**
   * 解点与平衡解的关系：由「当前斜率的指向」选出目标平衡线，
   * 再比较现在与初值处到它的距离。全部由数值算出，不写死结论。
   */
  const approach = useMemo(() => {
    if (!activeCurve || !currentPoint) return null
    if (equilibria?.degenerate) {
      // 退化场：解本身就是一条水平线，任何时候都落在平衡线上
      return { state: 'on' as ApproachState, distance: 0, level: currentPoint.y }
    }
    if (!equilibria || equilibria.levels.length === 0) return null
    const levels = equilibria.levels
    let target: number | null = null
    if (currentSlope !== null) {
      if (currentSlope > 0) {
        target = levels.find((level) => level > currentPoint.y + 1e-12) ?? null
      } else if (currentSlope < 0) {
        const below = levels.filter((level) => level < currentPoint.y - 1e-12)
        target = below.length > 0 ? below[below.length - 1] : null
      }
    }
    if (target === null) {
      let best = levels[0]
      let bestDistance = Infinity
      for (const level of levels) {
        const distance = Math.abs(level - currentPoint.y)
        if (distance < bestDistance) {
          bestDistance = distance
          best = level
        }
      }
      target = best
    }
    const now = Math.abs(currentPoint.y - target)
    const start = Math.abs(activeCurve.initial.y - target)
    const tolerance = 1e-3 * (1 + Math.abs(target))
    if (now <= tolerance) return { state: 'on' as ApproachState, distance: now, level: target }
    if (now < start - tolerance)
      return { state: 'closer' as ApproachState, distance: now, level: target }
    if (now > start + tolerance)
      return { state: 'farther' as ApproachState, distance: now, level: target }
    return { state: 'level' as ApproachState, distance: now, level: target }
  }, [activeCurve, currentPoint, currentSlope, equilibria])

  /** 数据更新后回到起点 */
  useEffect(() => {
    progressRef.current = 0
    setProgress(0)
    setIsPlaying(false)
  }, [expr, presetKey, ics, stepCount])

  /** 推进动画：按时间驱动 progress */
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

  const togglePlay = () => {
    if (curves.length === 0) return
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

  /** 拖动进度滑块：可以停在任意位置 */
  const seek = (value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }

  const applyPreset = (item: OdePreset) => {
    setPresetKey(item.key)
    setExpr(item.expr)
    setIcs(item.ics.map((ic) => ({ ...ic })))
    setActiveIndex(0)
    setViewRange(null)
  }

  const handleExprChange = (value: string) => {
    setExpr(value)
    const matched = PRESETS.find((item) => item.expr === value.trim())
    setPresetKey(matched ? matched.key : null)
  }

  const setIC = (index: number, axis: 'x' | 'y', value: number) => {
    if (!Number.isFinite(value)) return
    setIcs((prev) => prev.map((ic, i) => (i === index ? { ...ic, [axis]: value } : ic)))
  }

  const addIC = useCallback((point?: InitialCondition) => {
    setIcs((prev) => {
      if (prev.length >= MAX_IC_COUNT) return prev
      const next =
        point ??
        ({
          x: 0,
          y: prev.length === 0 ? 0 : Number((prev[prev.length - 1].y + 1).toFixed(2)),
        } as InitialCondition)
      return [...prev, next]
    })
  }, [])

  const removeIC = (index: number) => {
    setIcs((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)))
    setActiveIndex((prev) => Math.max(0, prev - 1))
  }

  /**
   * 图上数据与「trace 序号 → 含义」的对应关系一次算好，
   * 点击时才能准确知道点到的是哪条解曲线或哪个方向场格点。
   */
  const { plotData, curveTraceIndex, pickerTraceIndex } = useMemo(() => {
    const traces: Data[] = []
    const curveTrace = new Map<number, number>()
    let pickerTrace = -1
    if (!f) return { plotData: traces, curveTraceIndex: curveTrace, pickerTraceIndex: pickerTrace }

    // 方向场格点：透明标记，只用来接收悬停与点击
    if (field && field.nodes.length > 0) {
      pickerTrace = traces.length
      traces.push({
        x: field.nodes.map((node) => node.x),
        y: field.nodes.map((node) => node.y),
        type: 'scatter',
        mode: 'markers',
        marker: { color: 'rgba(0, 0, 0, 0)', size: 10 },
        name: '方向场格点',
        hovertemplate: '格点 (%{x:.3f}, %{y:.3f})<extra></extra>',
        showlegend: false,
      })
    }

    // 方向场线段：每档一条 trace，段与段之间用 null 断开
    field?.bands.forEach((band) => {
      if (band.segments.length === 0) return
      const xs: Array<number | null> = []
      const ys: Array<number | null> = []
      band.segments.forEach(([x0, y0, x1, y1]) => {
        xs.push(x0, x1, null)
        ys.push(y0, y1, null)
      })
      traces.push({
        x: xs,
        y: ys,
        type: 'scatter',
        mode: 'lines',
        line: { color: band.color, width: 1.1 },
        opacity: 0.85,
        name: band.label,
        hoverinfo: 'skip',
        showlegend: false,
      })
    })

    // 等倾线
    isocline?.forEach((chain) => {
      traces.push({
        x: chain.xs,
        y: chain.ys,
        type: 'scatter',
        mode: 'lines',
        line: { color: ISOCLINE_COLOR, width: 1.6, dash: 'dash' },
        name: '等倾线',
        hoverinfo: 'skip',
        showlegend: false,
      })
    })

    // 平衡解：斜率恒为 0 的水平线
    equilibria?.levels.forEach((level) => {
      traces.push({
        x: [visibleRange.x[0], visibleRange.x[1]],
        y: [level, level],
        type: 'scatter',
        mode: 'lines',
        line: { color: EQUILIBRIUM_COLOR, width: 2.2 },
        name: '平衡解',
        hoverinfo: 'skip',
        showlegend: false,
      })
    })

    // 解曲线：整条 + 已经走过的部分
    curves.forEach((curve, index) => {
      const color = CURVE_COLORS[index % CURVE_COLORS.length]
      const backward = [...curve.backward].reverse()
      traces.push({
        x: [...backward.map((p) => p.x), ...curve.forward.map((p) => p.x)],
        y: [...backward.map((p) => p.y), ...curve.forward.map((p) => p.y)],
        type: 'scatter',
        mode: 'lines',
        line: { color, width: 2.4 },
        name: '解曲线 ' + (index + 1),
        hoverinfo: 'x+y',
        showlegend: false,
      })
      curveTrace.set(traces.length - 1, index)
      // 每条曲线按自己的长度比例推进，粗线段表示已经走过的部分
      const traveledCount = Math.min(
        curve.forward.length,
        Math.round(progress * curve.forward.length)
      )
      const traveled = curve.forward.slice(0, Math.max(1, traveledCount))
      if (traveled.length > 1) {
        traces.push({
          x: traveled.map((p) => p.x),
          y: traveled.map((p) => p.y),
          type: 'scatter',
          mode: 'lines',
          line: { color, width: 4 },
          name: '已积分部分 ' + (index + 1),
          hoverinfo: 'skip',
          showlegend: false,
        })
      }
    })

    // 初值点
    if (ics.length > 0) {
      traces.push({
        x: ics.map((ic) => ic.x),
        y: ics.map((ic) => ic.y),
        type: 'scatter',
        mode: 'markers',
        marker: {
          color: ics.map((_, index) => CURVE_COLORS[index % CURVE_COLORS.length]),
          size: 11,
          symbol: 'circle',
          line: { color: INK, width: 1.2 },
        },
        name: '初值',
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    // 当前解点
    if (currentPoint) {
      const color = CURVE_COLORS[(activeCurve?.index ?? 0) % CURVE_COLORS.length]
      traces.push({
        x: [currentPoint.x],
        y: [currentPoint.y],
        type: 'scatter',
        mode: 'markers',
        marker: { color, size: 14, symbol: 'circle', line: { color: INK, width: 2 } },
        name: '当前解点',
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    return { plotData: traces, curveTraceIndex: curveTrace, pickerTraceIndex: pickerTrace }
  }, [
    f,
    field,
    isocline,
    equilibria,
    curves,
    ics,
    currentPoint,
    activeCurve,
    progress,
    visibleRange,
  ])

  /** 点击图形：落在解曲线上就切换聚焦初值，落在方向场格点就放一个新的初值 */
  const handlePlotClick = useCallback(
    (event: PlotMouseEvent) => {
      const points = event?.points
      if (!points || points.length === 0) return
      const point = points[0]
      const curveIndex = curveTraceIndex.get(point.curveNumber)
      if (curveIndex !== undefined) {
        setActiveIndex(curveIndex)
        return
      }
      if (point.curveNumber !== pickerTraceIndex) return
      if (typeof point.x === 'undefined' || typeof point.y === 'undefined') return
      if (ics.length >= MAX_IC_COUNT) return
      // plotly 在散点图上给的坐标就是数字，这里收窄类型以便调用 toFixed
      const px = point.x as number
      const py = point.y as number
      addIC({ x: Number(px.toFixed(4)), y: Number(py.toFixed(4)) })
    },
    [curveTraceIndex, pickerTraceIndex, ics.length, addIC]
  )

  /** 解曲线端点标注：端点跑出视野时，改标在最后一个看得见的点上 */
  const endpointMark = useMemo(() => {
    if (!activeCurve) return null
    const forward = activeCurve.forward
    if (forward.length === 0) return null
    const last = forward[forward.length - 1]
    const inView = (p: CurvePoint) =>
      p.x >= visibleRange.x[0] &&
      p.x <= visibleRange.x[1] &&
      p.y >= visibleRange.y[0] &&
      p.y <= visibleRange.y[1]
    if (inView(last)) {
      return {
        x: last.x,
        y: last.y,
        text: activeCurve.diverged
          ? '爆破前 (' + fmt(last.x, 3) + ', ' + fmt(last.y, 3) + ')'
          : '端点 (' + fmt(last.x, 3) + ', ' + fmt(last.y, 3) + ')',
      }
    }
    let anchor: CurvePoint | null = null
    for (let i = forward.length - 1; i >= 0; i -= 1) {
      if (inView(forward[i])) {
        anchor = forward[i]
        break
      }
    }
    if (!anchor) anchor = forward[0]
    return {
      x: anchor.x,
      y: anchor.y,
      text: activeCurve.diverged
        ? '解在 x ≈ ' + fmt(activeCurve.divergedAtX ?? 0, 4) + ' 处爆破（曲线已截断）'
        : '端点已超出当前视野',
    }
  }, [activeCurve, visibleRange])

  /** 图上标注：初值点、当前解点、解曲线端点 */
  const annotations: Array<Partial<Annotations>> = useMemo(() => {
    const items: Array<Partial<Annotations>> = []
    if (!activeCurve) return items
    const color = CURVE_COLORS[activeCurve.index % CURVE_COLORS.length]
    items.push({
      ...labelStyle(color),
      x: activeCurve.initial.x,
      y: activeCurve.initial.y,
      showarrow: true,
      arrowhead: 0,
      arrowwidth: 1.2,
      arrowcolor: color,
      ax: 0,
      ay: -32,
      xanchor: 'center',
      yanchor: 'bottom',
      text: '初值 (' + fmt(activeCurve.initial.x, 3) + ', ' + fmt(activeCurve.initial.y, 3) + ')',
    })
    if (currentPoint) {
      items.push({
        ...labelStyle(color),
        x: currentPoint.x,
        y: currentPoint.y,
        showarrow: true,
        arrowhead: 0,
        arrowwidth: 1.2,
        arrowcolor: color,
        ax: 0,
        ay: 30,
        xanchor: 'center',
        yanchor: 'top',
        text: '当前解点 (' + fmt(currentPoint.x, 3) + ', ' + fmt(currentPoint.y, 3) + ')',
      })
    }
    if (endpointMark) {
      items.push({
        ...labelStyle(color),
        x: endpointMark.x,
        y: endpointMark.y,
        xanchor: 'left',
        yanchor: 'middle',
        text: endpointMark.text,
      })
    }
    equilibria?.levels.forEach((level) => {
      items.push({
        ...labelStyle(EQUILIBRIUM_COLOR),
        x: visibleRange.x[0],
        y: level,
        xanchor: 'left',
        yanchor: 'bottom',
        text: '平衡解 y ≡ ' + fmt(level, 4),
      })
    })
    return items
  }, [activeCurve, currentPoint, endpointMark, equilibria, visibleRange])

  const layout: Partial<Layout> & { editable?: boolean } = {
    uirevision: 'direction-field-' + expr,
    xaxis: axisWithView(
      { title: { text: 'x' }, zeroline: true, showspikes: false },
      visibleRange.x
    ),
    yaxis: axisWithView(
      { title: { text: 'y' }, zeroline: true, showspikes: false },
      visibleRange.y
    ),
    showlegend: false,
    hovermode: 'closest',
    dragmode: 'pan',
    editable: true,
    autosize: true,
    annotations,
    margin: { t: 24, r: 24, b: 48, l: 56 },
  }

  /** 读数条：方程、初值、当前解点、当前斜率、平衡解 */
  const renderReadout = () => {
    if (!f) return null
    const initial = activeCurve?.initial ?? ics[0]
    return (
      <div className="viz-readout" aria-label="方向场与解曲线实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前解点</span>
          <span className="viz-readout-formula">
            y′ = f(x, y)，积分曲线由页面本地 RK4 数值积分得到
          </span>
        </div>
        <span className="viz-readout-side" style={{ color: INK_2 }}>
          方程
        </span>
        <span className="viz-readout-cell">
          y′ = <b>{expr}</b>
        </span>
        <span className="viz-readout-side" style={{ color: CURVE_COLORS[0] }}>
          当前初值
        </span>
        <span className="viz-readout-cell">
          (x₀, y₀) ={' '}
          <b>
            ({fmt(initial?.x ?? 0, 3)}, {fmt(initial?.y ?? 0, 3)})
          </b>
        </span>
        <span className="viz-readout-side" style={{ color: PURPLE }}>
          当前解点
        </span>
        {currentPoint ? (
          <span className="viz-readout-cell">
            x = <b>{fmt(currentPoint.x, 4)}</b>，y = <b>{fmt(currentPoint.y, 4)}</b>
          </span>
        ) : (
          <span className="viz-readout-cell">当前解点不可得（该初值处积分无法开始）</span>
        )}
        <span className="viz-readout-side" style={{ color: AZURITE }}>
          该点斜率
        </span>
        {currentSlope === null ? (
          <span className="viz-readout-cell">斜率不可得（右端在该点无定义）</span>
        ) : (
          <span className="viz-readout-cell">
            y′ = f(x, y) = <b>{fmt(currentSlope, 4)}</b>
          </span>
        )}
        <span className="viz-readout-side" style={{ color: EQUILIBRIUM_COLOR }}>
          平衡解
        </span>
        {equilibria?.degenerate ? (
          <span className="viz-readout-cell">
            视野内斜率恒为 0，<b>任意水平线</b>都是平衡解
          </span>
        ) : equilibria && equilibria.levels.length > 0 ? (
          <span className="viz-readout-cell">
            y ≡ <b>{equilibria.levels.map((level) => fmt(level, 4)).join('，')}</b>
          </span>
        ) : (
          <span className="viz-readout-cell">视野内未检出平衡解（不可得）</span>
        )}
        <span className="viz-readout-side" style={{ color: MALACHITE }}>
          逼近平衡解
        </span>
        {approach === null ? (
          <span className="viz-readout-cell">不可得（没有可比较的平衡解）</span>
        ) : (
          <span
            className={
              'viz-readout-cell ' +
              (approach.state === 'closer' || approach.state === 'on'
                ? 'ok'
                : approach.state === 'farther'
                  ? 'bad'
                  : '')
            }
          >
            |y − y*| = <b>{fmt(approach.distance, 4)}</b>{' '}
            {approach.state === 'on'
              ? '已落在平衡线附近 ✓'
              : approach.state === 'closer'
                ? '比初值处更近 ✓'
                : approach.state === 'farther'
                  ? '比初值处更远 ✗'
                  : '与初值处持平'}
          </span>
        )}
      </div>
    )
  }

  /** 说明栏里的结论：全部由当前数据算出 */
  const renderNote = () => {
    if (!f) return null
    const parts: string[] = []
    parts.push(
      '积分曲线由页面本地 RK4 数值积分得到，非后端接口：方向场、解曲线、等倾线与平衡解都在浏览器里算出来。'
    )
    if (equilibria?.degenerate) {
      parts.push(
        '当前方程在整个计算区内 f(x, y) 恒等于 0：方向场没有斜率，任何水平线都是平衡解，积分曲线是常数函数。'
      )
    } else if (equilibria && equilibria.levels.length > 0) {
      parts.push(
        '数值扫描在计算区内检出平衡解 y ≡ ' +
          equilibria.levels.map((level) => fmt(level, 4)).join('，') +
          '：这些水平线上 f 的值恒为 0。'
      )
    } else {
      parts.push(
        '数值扫描没有在计算区内检出平衡解（没有斜率恒为 0 的水平线），因此无法判断解是否趋于某条平衡线。'
      )
    }
    if (activeCurve?.diverged) {
      parts.push(
        '当前解在 x ≈ ' +
          fmt(activeCurve.divergedAtX ?? 0, 4) +
          ' 处数值发散（解在有限时间内爆破），曲线已在此之前截断，发散点没有进入图形。'
      )
    }
    const worstError = curves.reduce((worst, curve) => Math.max(worst, curve.error), 0)
    if (worstError > 1e-3) {
      parts.push(
        '步长 h = ' +
          fmt(stepSize, 5) +
          ' 时粗细两步的相对偏差达到 ' +
          fmt(worstError * 100, 3) +
          '%，数值解偏粗，建议调大积分步数。'
      )
    } else if (curves.length > 0) {
      parts.push(
        '步长 h = ' +
          fmt(stepSize, 5) +
          '（把 x 区间等分成 ' +
          stepCount +
          ' 段），粗细两步的相对偏差为 ' +
          fmt(worstError * 100, 3) +
          '%。'
      )
    }
    if (field && field.undefinedRatio > 0.2) {
      parts.push(
        '视野内有 ' +
          fmt(field.undefinedRatio * 100, 1) +
          '% 的网格点上 f 无定义（常出现在开方、对数等函数的定义域之外），这些点没有画出线段。'
      )
    }
    return <p className="viz-note">{parts.join(' ')}</p>
  }

  const statusBadge = useMemo(() => {
    if (!f) return null
    if (activeCurve?.diverged) {
      return { ok: false, text: '解在有限时间内爆破 · 曲线已截断' }
    }
    const worstError = curves.reduce((worst, curve) => Math.max(worst, curve.error), 0)
    if (worstError > 1e-3) {
      return { ok: false, text: '步长偏大 · 数值偏差 ' + fmt(worstError * 100, 2) + '%' }
    }
    if (approach?.state === 'closer' || approach?.state === 'on') {
      return { ok: true, text: '当前解正在靠近平衡解 y ≡ ' + fmt(approach.level, 4) }
    }
    return { ok: true, text: '数值积分正常 · 步长 h = ' + fmt(stepSize, 4) }
  }, [f, activeCurve, curves, approach, stepSize])

  const hasData = Boolean(f) && curves.length > 0

  /** 初值是否落在计算区内 */
  const icOutsideWindow = ics.some(
    (ic) => ic.x < window.x[0] || ic.x > window.x[1] || ic.y < window.y[0] || ic.y > window.y[1]
  )

  return (
    <div className="experiment-page">
      <PageHeader
        title="微分方程 · 方向场与解曲线"
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '方向场与解曲线' },
        ]}
      />
      <p className="experiment-lead">
        一阶微分方程 y′ = f(x, y)
        在每个点都规定了一个斜率。方向场把这些斜率画成小线段；从任意初值出发，解曲线沿着这些线段流动。这就是「积分」的几何图像。全部数值计算都在页面内完成：方向场、解曲线、等倾线与平衡解都由本地固定步长
        RK4 与网格扫描得到。
      </p>

      <VisualizationWorkspace
        visualizationTitle="方向场与积分曲线"
        controls={
          <ControlPanel
            title="方程与初值"
            subtitle="选择预设或输入你自己的方程"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!hasData}
                >
                  {isPlaying ? '暂停' : '播放推进动画'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={!hasData}
                >
                  回到初值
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
                  <label>推进进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.002"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={!hasData}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <h4 className="form-section-title">预设方程</h4>
              <div className="limit-example-chips">
                {PRESETS.map((item) => (
                  <button
                    key={item.key}
                    className={'limit-example-chip ' + (presetKey === item.key ? 'active' : '')}
                    onClick={() => applyPreset(item)}
                    title={item.desc}
                  >
                    <span className="limit-example-name">{item.name}</span>
                    <span className="limit-example-desc">{item.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-group">
              <label>y′ = f(x, y)</label>
              <input
                type="text"
                value={expr}
                onChange={(e) => handleExprChange(e.target.value)}
                placeholder="例如 x - y、y*(1-y)、x**2 + y"
              />
              <small>
                可用变量 x、y 与常用函数（sin、cos、tan、exp、log、ln、sqrt、abs 等）；支持 ** 与 ^
                表示幂
              </small>
              {compiled.error && <div className="form-helper">表达式有问题：{compiled.error}</div>}
            </div>

            <div className="form-group">
              <label>
                方向场密度：{density} × {density}
              </label>
              <input
                type="range"
                min="9"
                max="28"
                step="1"
                value={density}
                onChange={(e) => setDensity(Number(e.target.value))}
              />
            </div>

            <div className="form-group">
              <label>等倾线（isocline）</label>
              <select
                value={isoclineLevel === null ? 'none' : String(isoclineLevel)}
                onChange={(e) =>
                  setIsoclineLevel(e.target.value === 'none' ? null : Number(e.target.value))
                }
              >
                <option value="none">不叠加</option>
                <option value="0">y′ = 0（零斜率等倾线）</option>
                <option value="1">y′ = 1</option>
                <option value="-1">y′ = −1</option>
                <option value="2">y′ = 2</option>
              </select>
              <small>叠加后可以看到斜率取同一数值的所有点连成的曲线</small>
            </div>

            <div className="form-group">
              <label>计算区缩放：{fmt(viewScale, 2)} ×</label>
              <input
                type="range"
                min="0.6"
                max="1.8"
                step="0.2"
                value={viewScale}
                onChange={(e) => setViewScale(parseFloat(e.target.value))}
              />
              <small>
                计算区 x ∈ [{fmt(window.x[0], 2)}, {fmt(window.x[1], 2)}]，y ∈ [
                {fmt(window.y[0], 2)}, {fmt(window.y[1], 2)}]；初值必须落在计算区内
              </small>
            </div>

            <div className="form-group">
              <label>积分步数：{stepCount}</label>
              <input
                type="range"
                min="100"
                max="800"
                step="50"
                value={stepCount}
                onChange={(e) => setStepCount(Number(e.target.value))}
              />
              <small>步长 h = {fmt(stepSize, 5)}；步数越多曲线越细，也越慢</small>
            </div>

            <div className="form-section">
              <h4 className="form-section-title">初值条件 (x₀, y₀)</h4>
              {ics.map((ic, i) => (
                <div className="ic-row" key={i}>
                  <span>初值 {i + 1}</span>
                  <input
                    type="number"
                    step="0.1"
                    value={ic.x}
                    aria-label={`初值${i + 1} x`}
                    onChange={(e) => setIC(i, 'x', parseFloat(e.target.value))}
                  />
                  <input
                    type="number"
                    step="0.1"
                    value={ic.y}
                    aria-label={`初值${i + 1} y`}
                    onChange={(e) => setIC(i, 'y', parseFloat(e.target.value))}
                  />
                  <span style={{ display: 'flex', gap: '4px' }}>
                    <button
                      type="button"
                      onClick={() => setActiveIndex(i)}
                      title="设为当前追踪的解曲线"
                      aria-label={`聚焦初值${i + 1}`}
                      style={{
                        width: 'auto',
                        padding: '0 6px',
                        borderRadius: 'var(--radius-pill)',
                        color: activeIndex === i ? CINNABAR : undefined,
                      }}
                    >
                      ◎
                    </button>
                    <button
                      type="button"
                      onClick={() => removeIC(i)}
                      disabled={ics.length <= 1}
                      aria-label={`删除初值${i + 1}`}
                    >
                      ×
                    </button>
                  </span>
                </div>
              ))}
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => addIC()}
                disabled={ics.length >= MAX_IC_COUNT}
              >
                + 添加初值
              </button>
              <small>也可以直接点击图中的方向场格点，就近放一个新的初值</small>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {compiled.error && <ErrorState message={'方程右端无法使用：' + compiled.error} />}
            {f && curves.length === 0 && (
              <ErrorState message="当前初值无法开始积分，请检查初值是否落在计算区内" />
            )}
            {f && curves.length > 0 && icOutsideWindow && (
              <ErrorState
                message={
                  '有初值落在计算区之外（计算区 x ∈ [' +
                  fmt(window.x[0], 2) +
                  ', ' +
                  fmt(window.x[1], 2) +
                  ']，y ∈ [' +
                  fmt(window.y[0], 2) +
                  ', ' +
                  fmt(window.y[1], 2) +
                  ']），请调整初值或换一个预设'
                }
              />
            )}
            {f && curves.length > 0 && (
              <VisualizationCard
                title={`方向场：y′ = ${expr}`}
                subtitle="方向场给出每一点的斜率，积分曲线是从初值出发、顺着这些斜率积分出来的特解；粗线段是动画已经走过的部分"
                loading={false}
                rightAction={
                  statusBadge ? (
                    <span
                      className={'limit-status-badge ' + (statusBadge.ok ? 'success' : 'warning')}
                    >
                      {statusBadge.text}
                    </span>
                  ) : undefined
                }
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={plotData}
                      layout={layout}
                      config={{ responsive: true, scrollZoom: true }}
                      onClick={handlePlotClick}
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
            )}
            {!f && (
              <div className="empty-state">
                <div className="empty-state-icon">y′</div>
                <p>输入方程右端 f(x, y) 或选择一个预设，开始探索方向场</p>
              </div>
            )}
          </>
        }
        infoPanels={
          f && curves.length > 0 ? (
            <>
              <CollapsibleSection title="如何读方向场" defaultExpanded>
                <p className="info-text">
                  方向场上每个小线段表示：如果解曲线经过该点，它在此处的切线斜率就是 f(x,
                  y)。线段颜色按斜率分档：蓝色系是下降、灰色接近水平、黄色到朱红是上升，越鲜艳表示越陡。把无数个这样的方向连起来，就得到解的走势——即使写不出解析式，也能看出行为。
                </p>
                <p className="info-text">
                  积分曲线是从初值 (x₀, y₀)
                  出发的特解；点一下图里的曲线可以切换当前追踪的那条，粗线段表示动画已经走过的部分。悬停方向场格点会显示该点的坐标，点击可以把它设成新的初值。
                </p>
              </CollapsibleSection>

              <CollapsibleSection title="数值方法与当前状态" defaultExpanded>
                <div className="info-grid">
                  <div className="info-item">
                    <span>方程</span>
                    <span>y′ = {expr}</span>
                  </div>
                  <div className="info-item">
                    <span>积分方法</span>
                    <span>固定步长 RK4（页面本地计算）</span>
                  </div>
                  <div className="info-item">
                    <span>步长 h</span>
                    <span>{fmt(stepSize, 5)}</span>
                  </div>
                  <div className="info-item">
                    <span>积分步数</span>
                    <span>{stepCount}</span>
                  </div>
                  <div className="info-item">
                    <span>当前初值</span>
                    <span>
                      ({fmt(activeCurve?.initial.x ?? 0, 3)}, {fmt(activeCurve?.initial.y ?? 0, 3)})
                    </span>
                  </div>
                  <div className="info-item">
                    <span>当前解点</span>
                    <span>
                      {currentPoint
                        ? '(' + fmt(currentPoint.x, 4) + ', ' + fmt(currentPoint.y, 4) + ')'
                        : '不可得'}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>该点斜率</span>
                    <span>{currentSlope === null ? '不可得' : fmt(currentSlope, 4)}</span>
                  </div>
                  <div className="info-item">
                    <span>平衡解</span>
                    <span>
                      {equilibria?.degenerate
                        ? '任意水平线'
                        : equilibria && equilibria.levels.length > 0
                          ? equilibria.levels.map((level) => 'y ≡ ' + fmt(level, 4)).join('，')
                          : '计算区内未检出'}
                    </span>
                  </div>
                </div>
                {renderNote()}
              </CollapsibleSection>

              <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
                <p>
                  <span style={{ color: INDIGO }}>╱</span> 方向场：陡降（斜率 ≤ −2）
                  <br />
                  <span style={{ color: AZURITE }}>╱</span> 方向场：缓降（−2 &lt; 斜率 ≤ −0.5）
                  <br />
                  <span style={{ color: INK_3 }}>─</span> 方向场：近水平（|斜率| ≤ 0.5）
                  <br />
                  <span style={{ color: GAMBOGE }}>╱</span> 方向场：缓升（0.5 &lt; 斜率 &lt; 2）
                  <br />
                  <span style={{ color: CINNABAR }}>╱</span> 方向场：陡升（斜率 ≥ 2）
                  <br />
                  <span style={{ color: CINNABAR }}>●</span> 解曲线与初值点：颜色按初值顺序循环
                  <br />
                  <span style={{ color: MALACHITE }}>─</span> 平衡解：斜率恒为 0 的水平线
                  <br />
                  <span style={{ color: INK_2 }}>┄</span> 等倾线：斜率取同一数值的点连成的曲线
                </p>
              </CollapsibleSection>
            </>
          ) : null
        }
      />
    </div>
  )
}
