/**
 * 数列：通项、前 n 项和、单调性、有界性与极限的直觉。
 *
 * 全部数值计算都在页面内完成，不请求后端接口：
 *   - 通项与递推式由本页自己的白名单解析器读取（词法 + 递归下降，不用 eval）；
 *   - 等差、等比、通项、递推、斐波那契各自生成数列与前 n 项和；
 *   - 单调性由相邻项差分的符号判断；
 *   - 有界性由已算出的有限项做观测判断（不是证明）；
 *   - 极限趋势由末尾若干项的差分与线性拟合判断，结论随数据变化，不写死。
 *
 * 术语：通项 aₙ 是数列的第 n 项，a₁ 是首项，Sₙ = a₁ + … + aₙ 是前 n 项和；
 * 等差数列 aₙ₊₁ − aₙ = d（公差 d），等比数列 aₙ₊₁ / aₙ = q（公比 q）。
 * 有界指存在上界与下界把整条数列夹住：单调有界必有极限，有界振荡则没有极限。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Data, Layout } from 'plotly.js'
import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import {
  AZURITE,
  CINNABAR,
  GAMBOGE,
  INDIGO,
  INK_2,
  INK_3,
  MALACHITE,
  PAPER_CARD,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'
import './ExperimentShared.css'

/* =====================================================
   一、类型与常量
   ===================================================== */

/** 数列类型 */
type SequenceKind = 'arithmetic' | 'geometric' | 'formula' | 'recurrence' | 'fibonacci'

/** 视图模式：散点、前 n 项和、两者叠加 */
type ViewMode = 'scatter' | 'sum' | 'overlay'

/** 一项：项号、取值与到该项为止的部分和 */
interface SequenceTerm {
  n: number
  value: number
  sum: number
}

/** 整条数列的算得结果 */
interface SequenceData {
  terms: SequenceTerm[]
  /** 是否因为数值越界而提前停止 */
  stopped: boolean
  /** 提前停止的原因（中文，直接展示） */
  stopReason: string | null
}

/** 算数列需要的参数 */
interface SequenceParams {
  kind: SequenceKind
  a1: number
  a2: number
  d: number
  q: number
}

/** 一条结论：类型、标签、说明，以及它是否落在“有希望”的那一侧 */
type Verdict = {
  kind: string
  label: string
  detail: string
  good: boolean
  lower?: number | null
  upper?: number | null
  estimate?: number | null
}

/** 单调性的结论 */
type MonotoneInfo = Verdict

/** 有界性的观测结论 */
type BoundedInfo = Verdict & { lower: number | null; upper: number | null }

/** 极限趋势的结论 */
type TrendInfo = Verdict & { estimate: number | null }

/** 项数上限：递推与等比增长很快，页面上限 60 项 */
const MAX_TERMS = 60
const MIN_TERMS = 1

/** 数值保护阈值：绝对值超过它就认为已经溢出，停止计算 */
const OVERFLOW_LIMIT = 1e15

/** 趋近动画一轮的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 6000

/** 黄金比：斐波那契数列相邻项比值的极限 */
const GOLDEN_RATIO = (1 + Math.sqrt(5)) / 2

/** 参数的可输入范围，防止一上来就溢出 */
const PARAM_LIMITS = { a1: 1e6, a2: 1e6, d: 1e4, q: 10 }

/* =====================================================
   二、表达式解析：白名单 + 词法 + 递归下降
   （不使用 eval，也不使用 new Function）
   ===================================================== */

/** 解析错误：消息直接展示给用户 */
class ExprError extends Error {}

/** 允许使用的函数：名字与实现一一对应 */
const ALLOWED_FUNCTIONS: Record<string, (...args: number[]) => number> = {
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
  sign: Math.sign,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  pow: Math.pow,
  max: Math.max,
  min: Math.min,
}

/** 允许使用的常数 */
const ALLOWED_CONSTANTS: Record<string, number> = { pi: Math.PI, e: Math.E }

/** 表达式长度上限 */
const MAX_EXPR_LENGTH = 120

/** 词法单元的类型 */
type TokenKind = 'number' | 'name' | 'op' | 'left' | 'right' | 'comma' | 'end'

/** 一个词法单元 */
interface Token {
  kind: TokenKind
  text: string
  /** 只有数字单元有意义 */
  value: number
}

/** 语法树节点 */
type Node =
  | { kind: 'num'; value: number }
  | { kind: 'var' }
  | { kind: 'neg'; operand: Node }
  | { kind: 'bin'; op: string; left: Node; right: Node }
  | { kind: 'call'; name: string; args: Node[] }

function isDigit(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return code >= 48 && code <= 57
}

function isLetter(ch: string): boolean {
  const code = ch.charCodeAt(0)
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122) || code === 95
}

/** 把字符串切成词法单元；遇到白名单以外的字符立刻报错 */
function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
      i += 1
      continue
    }
    // 数字：允许小数点与科学计数法
    if (isDigit(ch) || (ch === '.' && isDigit(source[i + 1] ?? ''))) {
      const start = i
      while (i < source.length && isDigit(source[i])) i += 1
      if (source[i] === '.') {
        i += 1
        while (i < source.length && isDigit(source[i])) i += 1
      }
      if (source[i] === 'e' || source[i] === 'E') {
        let j = i + 1
        if (source[j] === '+' || source[j] === '-') j += 1
        if (isDigit(source[j] ?? '')) {
          j += 1
          while (j < source.length && isDigit(source[j])) j += 1
          i = j
        }
      }
      const raw = source.slice(start, i)
      const value = Number(raw)
      if (!Number.isFinite(value)) throw new ExprError(`数字「${raw}」无法解析`)
      tokens.push({ kind: 'number', text: raw, value })
      continue
    }
    // 标识符：函数名、常数或变量
    if (isLetter(ch)) {
      const start = i
      while (i < source.length && (isLetter(source[i]) || isDigit(source[i]))) i += 1
      tokens.push({ kind: 'name', text: source.slice(start, i), value: 0 })
      continue
    }
    if ('+-*/^'.includes(ch)) {
      tokens.push({ kind: 'op', text: ch, value: 0 })
      i += 1
      continue
    }
    if (ch === '(' || ch === ')') {
      tokens.push({ kind: ch === '(' ? 'left' : 'right', text: ch, value: 0 })
      i += 1
      continue
    }
    if (ch === ',') {
      tokens.push({ kind: 'comma', text: ch, value: 0 })
      i += 1
      continue
    }
    throw new ExprError(`表达式含有不允许的字符「${ch}」`)
  }
  tokens.push({ kind: 'end', text: '', value: 0 })
  return tokens
}

/** 解析过程中的游标 */
interface ParseState {
  tokens: Token[]
  index: number
}

function peek(state: ParseState): Token {
  return state.tokens[state.index]
}

function advance(state: ParseState): Token {
  const token = state.tokens[state.index]
  state.index += 1
  return token
}

/** 表达式 := 项 { (+ | −) 项 } */
function parseExpression(state: ParseState, variable: string): Node {
  let left = parseTerm(state, variable)
  for (;;) {
    const token = peek(state)
    if (token.kind !== 'op' || (token.text !== '+' && token.text !== '-')) break
    advance(state)
    left = { kind: 'bin', op: token.text, left, right: parseTerm(state, variable) }
  }
  return left
}

/** 项 := 因子 { (× | ÷) 因子 }，其中 × × 连写表示幂 */
function parseTerm(state: ParseState, variable: string): Node {
  let left = parseUnary(state, variable)
  for (;;) {
    const token = peek(state)
    if (token.kind !== 'op' || (token.text !== '*' && token.text !== '/')) break
    advance(state)
    // '**' 连写：当作幂运算，右结合交给 parseUnary 处理
    if (token.text === '*' && peek(state).kind === 'op' && peek(state).text === '*') {
      advance(state)
      left = { kind: 'bin', op: '^', left, right: parseUnary(state, variable) }
      continue
    }
    left = { kind: 'bin', op: token.text, left, right: parseUnary(state, variable) }
  }
  return left
}

/** 因子 := (+ | −) 因子 | 幂 */
function parseUnary(state: ParseState, variable: string): Node {
  const token = peek(state)
  if (token.kind === 'op' && (token.text === '+' || token.text === '-')) {
    advance(state)
    const operand = parseUnary(state, variable)
    return token.text === '-' ? { kind: 'neg', operand } : operand
  }
  return parsePower(state, variable)
}

/** 幂 := 基本量 [ ^ 因子 ]，右结合：2^3^2 = 2^(3^2) */
function parsePower(state: ParseState, variable: string): Node {
  const base = parsePrimary(state, variable)
  const token = peek(state)
  if (token.kind === 'op' && token.text === '^') {
    advance(state)
    return { kind: 'bin', op: '^', left: base, right: parseUnary(state, variable) }
  }
  return base
}

/** 基本量 := 数字 | 标识符 | 标识符(参数表) | ( 表达式 ) */
function parsePrimary(state: ParseState, variable: string): Node {
  const token = peek(state)
  if (token.kind === 'number') {
    advance(state)
    return { kind: 'num', value: token.value }
  }
  if (token.kind === 'left') {
    advance(state)
    const inner = parseExpression(state, variable)
    if (peek(state).kind !== 'right') throw new ExprError('括号没有闭合，缺少「）」')
    advance(state)
    return inner
  }
  if (token.kind === 'name') {
    advance(state)
    const name = token.text
    if (peek(state).kind === 'left') {
      if (!ALLOWED_FUNCTIONS[name]) throw new ExprError(`不支持的函数「${name}」`)
      advance(state)
      const args: Node[] = []
      if (peek(state).kind !== 'right') {
        args.push(parseExpression(state, variable))
        while (peek(state).kind === 'comma') {
          advance(state)
          args.push(parseExpression(state, variable))
        }
      }
      if (peek(state).kind !== 'right') throw new ExprError(`函数「${name}」的括号没有闭合`)
      advance(state)
      if (args.length === 0) throw new ExprError(`函数「${name}」需要参数`)
      if (name === 'pow' && args.length !== 2) {
        throw new ExprError('函数「pow」需要两个参数，例如 pow(2, n)')
      }
      return { kind: 'call', name, args }
    }
    if (name === variable) return { kind: 'var' }
    if (Object.prototype.hasOwnProperty.call(ALLOWED_CONSTANTS, name)) {
      return { kind: 'num', value: ALLOWED_CONSTANTS[name] }
    }
    throw new ExprError(`不支持的符号「${name}」`)
  }
  throw new ExprError('表达式不完整，请检查括号与运算符')
}

/** 求值：把语法树在给定变量取值下算成一个数 */
function evaluateNode(node: Node, variableValue: number): number {
  switch (node.kind) {
    case 'num':
      return node.value
    case 'var':
      return variableValue
    case 'neg':
      return -evaluateNode(node.operand, variableValue)
    case 'bin': {
      const left = evaluateNode(node.left, variableValue)
      const right = evaluateNode(node.right, variableValue)
      if (node.op === '+') return left + right
      if (node.op === '-') return left - right
      if (node.op === '*') return left * right
      if (node.op === '/') return left / right
      return Math.pow(left, right)
    }
    case 'call': {
      const fn = ALLOWED_FUNCTIONS[node.name]
      if (!fn) return NaN
      return fn(...node.args.map((arg) => evaluateNode(arg, variableValue)))
    }
  }
}

/**
 * 把表达式编译成单变量函数。
 * 变量名由调用方指定：通项用 n，递推式用 a（表示上一项的取值）。
 */
function compileExpression(source: string, variable: string): (v: number) => number {
  const text = source.trim()
  if (!text) throw new ExprError('表达式不能为空')
  if (text.length > MAX_EXPR_LENGTH) {
    throw new ExprError(`表达式过长（最多 ${MAX_EXPR_LENGTH} 个字符）`)
  }
  const state: ParseState = { tokens: tokenize(text), index: 0 }
  const node = parseExpression(state, variable)
  if (peek(state).kind !== 'end') {
    throw new ExprError('表达式有多余的部分，请检查括号与运算符')
  }
  return (v: number) => evaluateNode(node, v)
}

/** 表达式能否编译（分享链接的初值校验用） */
function isCompilable(source: string, variable: string): boolean {
  try {
    compileExpression(source, variable)
    return true
  } catch {
    return false
  }
}

/* =====================================================
   三、数列的生成
   ===================================================== */

/**
 * 算出前 count 项。
 * 每一步都检查数值是否还在可表示范围内；越界立刻停止，
 * 并在读数条里说明停在哪里，而不是让页面显示一串 Infinity。
 */
function generateSequence(
  params: SequenceParams,
  count: number,
  formulaFn: ((n: number) => number) | null,
  recurrenceFn: ((a: number) => number) | null
): SequenceData {
  const terms: SequenceTerm[] = []
  let sum = 0
  let geoValue = params.a1
  let previous = params.a1
  let fibPrev = params.a1
  let fibCur = params.a2

  for (let index = 0; index < count; index += 1) {
    const n = index + 1
    let value: number
    if (params.kind === 'arithmetic') {
      value = params.a1 + index * params.d
    } else if (params.kind === 'geometric') {
      value = geoValue
      geoValue = geoValue * params.q
    } else if (params.kind === 'formula') {
      value = formulaFn ? formulaFn(n) : NaN
    } else if (params.kind === 'recurrence') {
      value = index === 0 ? params.a1 : recurrenceFn ? recurrenceFn(previous) : NaN
    } else if (index === 0) {
      value = params.a1
    } else if (index === 1) {
      value = params.a2
    } else {
      value = fibPrev + fibCur
      fibPrev = fibCur
      fibCur = value
    }

    if (!Number.isFinite(value)) {
      return { terms, stopped: true, stopReason: `第 ${n} 项算出了 NaN 或无穷大，已停止计算` }
    }
    if (Math.abs(value) > OVERFLOW_LIMIT) {
      return { terms, stopped: true, stopReason: `第 ${n} 项的绝对值超过 10¹⁵，已停止计算` }
    }
    sum += value
    if (!Number.isFinite(sum) || Math.abs(sum) > OVERFLOW_LIMIT) {
      return { terms, stopped: true, stopReason: `前 ${n} 项和 Sₙ 超出可表示范围，已停止计算` }
    }
    terms.push({ n, value, sum })
    previous = value
  }
  return { terms, stopped: false, stopReason: null }
}

/* =====================================================
   四、由数据得出的判断：单调性、有界性、极限趋势
   ===================================================== */

/** 单调性：由相邻项差分 aₙ₊₁ − aₙ 的符号判断（容差取相邻两项的局部尺度） */
function analyzeMonotonicity(values: number[]): MonotoneInfo {
  if (values.length < 2) {
    return { kind: 'unknown', label: '数据不足', detail: '至少要两项才能判断单调性', good: false }
  }
  let up = 0
  let down = 0
  let flat = 0
  for (let i = 0; i < values.length - 1; i += 1) {
    const delta = values[i + 1] - values[i]
    const tol = 1e-9 * Math.max(1, Math.abs(values[i]), Math.abs(values[i + 1]))
    if (delta > tol) up += 1
    else if (delta < -tol) down += 1
    else flat += 1
  }
  if (up === 0 && down === 0) {
    return {
      kind: 'constant',
      label: '常数列',
      detail: `差分全为 0，恒等于 ${fmt(values[0])}`,
      good: true,
    }
  }
  if (down === 0) {
    const kind = flat === 0 ? 'strict-up' : 'up'
    const label = flat === 0 ? '严格递增' : '单调不减'
    return { kind, label, detail: `${up} 次上升、${flat} 次持平，没有回落`, good: true }
  }
  if (up === 0) {
    const kind = flat === 0 ? 'strict-down' : 'down'
    const label = flat === 0 ? '严格递减' : '单调不增'
    return { kind, label, detail: `${down} 次下降、${flat} 次持平，没有回升`, good: true }
  }
  return {
    kind: 'oscillating',
    label: '摆动（不单调）',
    detail: `上升 ${up} 次、下降 ${down} 次`,
    good: false,
  }
}

/** 最小二乘直线拟合：y = intercept + slope · x */
function leastSquares(xs: number[], ys: number[]): { slope: number; intercept: number } | null {
  const count = Math.min(xs.length, ys.length)
  if (count < 2) return null
  let sumX = 0
  let sumY = 0
  let sumXX = 0
  let sumXY = 0
  for (let i = 0; i < count; i += 1) {
    sumX += xs[i]
    sumY += ys[i]
    sumXX += xs[i] * xs[i]
    sumXY += xs[i] * ys[i]
  }
  const denominator = count * sumXX - sumX * sumX
  if (Math.abs(denominator) < 1e-12) return null
  const slope = (count * sumXY - sumX * sumY) / denominator
  return { slope, intercept: (sumY - slope * sumX) / count }
}

/**
 * 尾部增长的对数-对数斜率：log|aₙ| 对 log n 的斜率。
 * 斜率明显为正说明 |aₙ| 还在按幂律变大（趋于无穷）；接近 0 说明已经趋于有限值。
 */
function tailLogLogSlope(values: number[]): number {
  const tail = values.slice(-Math.min(12, values.length))
  const xs: number[] = []
  const ys: number[] = []
  for (let i = 0; i < tail.length; i += 1) {
    const magnitude = Math.abs(tail[i])
    if (magnitude <= 0) continue
    xs.push(Math.log(i + 1))
    ys.push(Math.log(magnitude))
  }
  if (xs.length < 3) return 0
  const fit = leastSquares(xs, ys)
  return fit ? fit.slope : 0
}

/**
 * 有界性：只对已算出的有限项做观测判断，不是证明。
 *
 * 做法：把末 k 项（k ≤ 10）的最大绝对值与前半段比较。
 * 若尾部没有超过前半段，判为「有界（观测）」；
 * 若超过了，再看尾部是否至少线性增长，或 log|aₙ| 对 log n 的斜率明显为正：
 * 是则判为「无界增长（观测）」，否则说明尾部只是缓慢趋近某个上限，仍记为「有界（观测）」。
 */
function analyzeBoundedness(values: number[]): BoundedInfo {
  if (values.length === 0) {
    return {
      kind: 'unknown',
      label: '数据不足',
      detail: '还没有算出任何一项',
      lower: null,
      upper: null,
      good: false,
    }
  }
  let lower = values[0]
  let upper = values[0]
  for (const value of values) {
    lower = Math.min(lower, value)
    upper = Math.max(upper, value)
  }
  const window = Math.min(10, Math.max(1, values.length - 1))
  const headLength = Math.max(1, values.length - window)
  const headMax = Math.max(...values.slice(0, headLength).map((value) => Math.abs(value)))
  const tailMax = Math.max(...values.slice(values.length - window).map((value) => Math.abs(value)))
  const grew = tailMax > headMax * (1 + 1e-9) + 1e-12

  const range = `[${fmt(lower)}, ${fmt(upper)}]`
  if (!grew) {
    const detail = `已算项都落在 ${range} 里，尾部没有再突破`
    return { kind: 'bounded', label: '有界（观测）', detail, lower, upper, good: true }
  }
  const slope = tailLogLogSlope(values)
  const atLeastLinear = tailMax > headMax * (values.length / headLength) * 0.999
  if (slope > 0.05 || atLeastLinear) {
    const detail = `已算范围 ${range}，尾部最大值 ${fmt(tailMax)} 还在往外走`
    return { kind: 'unbounded', label: '无界增长（观测）', detail, lower, upper, good: false }
  }
  const detail = `已算项都落在 ${range} 里，尾部略增但增速在放缓（斜率 ${fmt(slope, 3)}）`
  return { kind: 'bounded', label: '有界（观测）', detail, lower, upper, good: true }
}

/**
 * 极限趋势：由末尾若干项的差分与线性拟合判断。
 *
 * 1. 全部差分都在容差内 → 常数列，极限就是那个常数；
 * 2. 尾部差分反复变号，且尾部振幅相对整体尺度不可忽略 → 振荡不收敛；
 *    若同时尾部振幅只有起始的一小半 → 振幅在衰减，趋于 0；
 * 3. 尾部线性拟合的相对变化达到 1% → 发散；
 * 4. 其余情况 → 收敛，并给出末尾若干项的均值作为极限的估计值。
 */
function analyzeTrend(values: number[]): TrendInfo {
  const count = values.length
  if (count < 3) {
    return {
      kind: 'insufficient',
      label: '数据不足',
      detail: '至少要 3 项才能判断极限趋势',
      estimate: null,
      good: false,
    }
  }
  const scale = Math.max(1, ...values.map((value) => Math.abs(value)))
  const tol = 1e-9 * scale
  const diffs: number[] = []
  for (let i = 0; i < count - 1; i += 1) diffs.push(values[i + 1] - values[i])
  const maxAbsDiff = Math.max(...diffs.map((value) => Math.abs(value)))

  if (maxAbsDiff <= tol) {
    const constant = values[count - 1]
    const detail = `所有项都等于 ${fmt(constant)}`
    return { kind: 'constant', label: '常数列，极限存在', detail, estimate: constant, good: true }
  }

  const window = Math.min(12, count)
  const tail = values.slice(count - window)
  const tailDiffs: number[] = []
  for (let i = 0; i < tail.length - 1; i += 1) tailDiffs.push(tail[i + 1] - tail[i])
  const tailSpread = Math.max(...tail) - Math.min(...tail)

  let signChanges = 0
  for (let i = 1; i < tailDiffs.length; i += 1) {
    const previous = Math.sign(tailDiffs[i - 1])
    const current = Math.sign(tailDiffs[i])
    if (previous !== 0 && current !== 0 && previous !== current) signChanges += 1
  }

  if (tailSpread / scale > 0.05 && signChanges >= 2) {
    const headMax = Math.max(
      ...values.slice(0, Math.max(1, count - window)).map((v) => Math.abs(v))
    )
    const tailMax = Math.max(...tail.map((value) => Math.abs(value)))
    const amplitudeRatio = headMax > 0 ? tailMax / headMax : 0
    if (amplitudeRatio <= 0.5) {
      const detail = `尾部振幅只剩起始的 ${fmt(amplitudeRatio * 100, 1)}%，趋于 0`
      return { kind: 'decaying', label: '振荡但振幅在衰减', detail, estimate: 0, good: true }
    }
    const detail = `尾部在 ${fmt(Math.min(...tail))} 与 ${fmt(Math.max(...tail))} 之间反复跳动`
    return { kind: 'oscillating', label: '振荡不收敛', detail, estimate: null, good: false }
  }

  const fit = leastSquares(
    tail.map((_, index) => index + 1),
    tail
  )
  const change = fit ? Math.abs(fit.slope) * (window - 1) : 0
  if (change / scale >= 0.01) {
    const direction = fit && fit.slope > 0 ? '增大' : '减小'
    const detail = `尾部每项约${direction} ${fmt(fit ? fit.slope : 0, 4)}，没有稳定趋势`
    return { kind: 'diverging', label: '发散（无界增长）', detail, estimate: null, good: false }
  }

  const sampleSize = Math.min(5, count)
  const recent = values.slice(count - sampleSize)
  const raw = recent.reduce((sum, value) => sum + value, 0) / sampleSize
  const estimate = Math.abs(raw) < 1e-12 ? 0 : raw
  const detail = `末尾 ${sampleSize} 项的均值 ≈ ${fmt(estimate)}（估计值）`
  return { kind: 'converging', label: '收敛', detail, estimate, good: true }
}

/** 等比数列的公比结论：由 |q| 直接判定 */
function geometricConclusion(q: number): { label: string; detail: string; good: boolean } {
  const magnitude = Math.abs(q)
  if (magnitude < 1) {
    return {
      label: `|q| = ${fmt(magnitude, 4)} < 1，收敛到 0`,
      detail: '|aₙ| 越来越小，趋于 0',
      good: true,
    }
  }
  if (Math.abs(magnitude - 1) < 1e-12) {
    if (q > 0) {
      return {
        label: '|q| = 1（q = 1），常数列',
        detail: '数列恒等于首项，极限就是首项',
        good: true,
      }
    }
    return {
      label: '|q| = 1（q = −1），振荡不收敛',
      detail: '在 ±a₁ 之间跳动，有界但没有极限',
      good: false,
    }
  }
  return { label: `|q| = ${fmt(magnitude, 4)} > 1，发散`, detail: '|aₙ| 无限增长', good: false }
}

/* =====================================================
   五、预设：含退化与反例
   ===================================================== */

/** 一个预设 */
interface SequencePreset {
  id: string
  label: string
  description: string
  kind: SequenceKind
  a1: number
  a2: number
  d: number
  q: number
  formula: string
  recurrence: string
  count: number
}

/** 预设的公共部分：只有列出来的字段会被覆盖 */
const PRESET_DEFAULTS = { a1: 1, a2: 1, d: 0, q: 1, formula: 'n', recurrence: 'a/2 + 1', count: 60 }

function preset(
  id: string,
  label: string,
  description: string,
  kind: SequenceKind,
  rest: Partial<SequencePreset>
): SequencePreset {
  return { ...PRESET_DEFAULTS, id, label, description, kind, ...rest }
}

const PRESETS: SequencePreset[] = [
  preset('arith-1', '等差 1, 2, 3, …', 'd = 1：单调增、无界、趋于 +∞', 'arithmetic', { d: 1 }),
  preset('arith-0', '等差 d = 0（退化）', '常数列：报「常数列」', 'arithmetic', {}),
  preset('geo-half', '等比 q = 1/2', '|q| < 1：收敛到 0', 'geometric', { q: 0.5 }),
  preset('geo-two', '等比 q = 2', '|q| > 1：发散', 'geometric', { q: 2 }),
  preset('geo-m1', '等比 q = −1（反例）', '有界但不收敛', 'geometric', { q: -1 }),
  preset('geo-1', '等比 q = 1（退化）', '常数列：极限就是首项', 'geometric', { q: 1 }),
  preset('alt', 'aₙ = (−1)ⁿ（反例）', '有界振荡，无极限', 'formula', { formula: '(-1)**n' }),
  preset('harmonic', 'aₙ = 1/n', '单调减、有界、趋于 0（收敛很慢）', 'formula', { formula: '1/n' }),
  preset('fib', '斐波那契', '发散；相邻项比值趋近黄金比 φ', 'fibonacci', {}),
  preset('rec', '递推 aₙ₊₁ = aₙ/2 + 1', '单调增有界，收敛到不动点 2', 'recurrence', {}),
]

/* =====================================================
   六、类型切换、视图与小工具
   ===================================================== */

const KIND_OPTIONS: { id: SequenceKind; label: string }[] = [
  { id: 'arithmetic', label: '等差数列' },
  { id: 'geometric', label: '等比数列' },
  { id: 'formula', label: '通项自定义' },
  { id: 'recurrence', label: '递推' },
  { id: 'fibonacci', label: '斐波那契' },
]

const VIEW_OPTIONS: { id: ViewMode; label: string }[] = [
  { id: 'scatter', label: '散点 aₙ ~ n' },
  { id: 'sum', label: '前 n 项和 Sₙ' },
  { id: 'overlay', label: '叠加 aₙ 与 Sₙ' },
]

/** 把数值钳制在区间内 */
function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 读取输入框里的数字：空串或非法输入时保留原值 */
function readNumber(raw: string, fallback: number): number {
  const trimmed = raw.trim()
  if (trimmed === '') return fallback
  const value = Number(trimmed)
  return Number.isFinite(value) ? value : fallback
}

/** 页面自建的坐标轴结构：字段名与 Plotly 对齐 */
interface VizAxis {
  autorange: boolean
  range?: [number, number]
  title?: string
  zeroline?: boolean
  showspikes?: boolean
  overlaying?: string
  side?: string
}

/** 页面自建的布局 */
interface VizLayout {
  [key: string]: unknown
  uirevision: string
  xaxis: VizAxis
  yaxis: VizAxis
}

/** 页面自建的标注 */
interface VizAnnotation {
  [key: string]: unknown
  text: string
}

/** 标注的公共样式 */
type LabelStyle = ReturnType<typeof labelStyle>

/** 页面自建的图元 */
interface VizShape {
  [key: string]: unknown
  type: string
}

/** 读取坐标轴范围：返回 null 表示事件里没有这一段范围 */
function readAxisRange(
  event: Record<string, unknown> | null,
  prefix: string
): [number, number] | null {
  if (!event) return null
  const low = event[prefix + '[0]']
  const high = event[prefix + '[1]']
  if (typeof low === 'number' && typeof high === 'number') return [low, high]
  return null
}

/** 散点轨迹的构造：把重复的字段收在一处 */
function makeTrace(
  x: number[],
  y: number[],
  mode: 'lines' | 'markers' | 'lines+markers',
  name: string,
  color: string,
  options: { size?: number; opacity?: number; width?: number; yaxis?: string; ring?: boolean } = {}
): Data {
  const line = options.width === undefined ? undefined : { color, width: options.width }
  const marker = {
    color,
    size: options.size ?? 6,
    line: options.ring ? { color: PAPER_CARD, width: 2 } : undefined,
  }
  return {
    x,
    y,
    type: 'scatter',
    mode,
    name,
    line,
    marker,
    opacity: options.opacity,
    hoverinfo: 'x+y',
    showlegend: false,
    yaxis: options.yaxis,
  }
}

/* =====================================================
   七、页面
   ===================================================== */

export default function Sequences() {
  // 分享状态：数列类型、参数、表达式、项数与视图都编码进 URL，复制链接即可复现。
  // 初值先过一遍本页的校验与钳制，坏链接回退到默认，而不是把页面带进报错态。
  const { initial: shared, publish: publishShare } = useShareState({
    kind: 'arithmetic',
    a1: 1,
    a2: 1,
    d: 1,
    q: 0.5,
    f: '1/n',
    rec: 'a/2 + 1',
    n: 60,
    view: 'scatter',
  })

  const sharedKind: SequenceKind = KIND_OPTIONS.some((option) => option.id === shared.kind)
    ? (shared.kind as SequenceKind)
    : 'arithmetic'
  const sharedView: ViewMode = VIEW_OPTIONS.some((option) => option.id === shared.view)
    ? (shared.view as ViewMode)
    : 'scatter'

  const [kind, setKind] = useState<SequenceKind>(sharedKind)
  const [a1, setA1] = useState(() => clamp(shared.a1, -PARAM_LIMITS.a1, PARAM_LIMITS.a1))
  const [a2, setA2] = useState(() => clamp(shared.a2, -PARAM_LIMITS.a2, PARAM_LIMITS.a2))
  const [d, setD] = useState(() => clamp(shared.d, -PARAM_LIMITS.d, PARAM_LIMITS.d))
  const [q, setQ] = useState(() => clamp(shared.q, -PARAM_LIMITS.q, PARAM_LIMITS.q))
  const [formula, setFormula] = useState(() => (isCompilable(shared.f, 'n') ? shared.f : '1/n'))
  const [recurrence, setRecurrence] = useState(() =>
    isCompilable(shared.rec, 'a') ? shared.rec : 'a/2 + 1'
  )
  const [count, setCount] = useState(() => Math.round(clamp(shared.n, MIN_TERMS, MAX_TERMS)))
  const [viewMode, setViewMode] = useState<ViewMode>(sharedView)

  // 动画：进度 0→1 映射到 n 从 1 走到最后一项
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(1)
  const [animationSpeed, setAnimationSpeed] = useState(1)
  const progressRef = useRef(1)

  // 用户当前的缩放 / 平移视图：重渲染时保留
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)
  // 叠加视图里右侧纵轴（放 Sₙ）的独立范围
  const [secondaryRange, setSecondaryRange] = useState<[number, number] | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({ kind, a1, a2, d, q, f: formula, rec: recurrence, n: count, view: viewMode })
  }, [kind, a1, a2, d, q, formula, recurrence, count, viewMode, publishShare])

  /* ---------- 表达式解析 ---------- */

  const compiledFormula = useMemo(() => {
    if (kind !== 'formula') {
      return { fn: null as ((n: number) => number) | null, error: null as string | null }
    }
    try {
      return { fn: compileExpression(formula, 'n'), error: null }
    } catch (error) {
      const message = error instanceof ExprError ? error.message : '表达式无法解析'
      return { fn: null, error: message }
    }
  }, [kind, formula])

  const compiledRecurrence = useMemo(() => {
    if (kind !== 'recurrence') {
      return { fn: null as ((a: number) => number) | null, error: null as string | null }
    }
    try {
      return { fn: compileExpression(recurrence, 'a'), error: null }
    } catch (error) {
      const message = error instanceof ExprError ? error.message : '递推式无法解析'
      return { fn: null, error: message }
    }
  }, [kind, recurrence])

  /** 解析失败时的回退：仍然画出正确的东西，只是给出提示 */
  const fallbackFormula = useMemo(() => compileExpression('n', 'n'), [])
  const fallbackRecurrence = useMemo(() => compileExpression('a/2 + 1', 'a'), [])
  const formulaFn = compiledFormula.fn ?? fallbackFormula
  const recurrenceFn = compiledRecurrence.fn ?? fallbackRecurrence
  const expressionError = compiledFormula.error ?? compiledRecurrence.error

  /* ---------- 算数列 ---------- */

  const params: SequenceParams = useMemo(() => ({ kind, a1, a2, d, q }), [kind, a1, a2, d, q])
  const sequence = useMemo(
    () => generateSequence(params, count, formulaFn, recurrenceFn),
    [params, count, formulaFn, recurrenceFn]
  )
  const terms = sequence.terms
  const totalTerms = terms.length

  // 换题目时回到自动定标
  useEffect(() => {
    setViewRange(null)
    setSecondaryRange(null)
  }, [kind, a1, a2, d, q, formula, recurrence, count, viewMode])

  // 数据更新时把整条数列摆出来，播放按钮再从头走
  useEffect(() => {
    progressRef.current = 1
    setProgress(1)
    setIsPlaying(false)
  }, [sequence])

  /* ---------- 动画 ---------- */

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

  const togglePlay = useCallback(() => {
    if (totalTerms === 0) return
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }, [isPlaying, totalTerms])

  const resetAnimation = useCallback(() => {
    setIsPlaying(false)
    progressRef.current = 1
    setProgress(1)
  }, [])

  const seek = useCallback((value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }, [])

  /* ---------- 当前显示到第几项 ---------- */

  const visibleCount = Math.min(totalTerms, Math.max(1, Math.round(progress * totalTerms)))
  const visibleTerms = terms.slice(0, visibleCount)
  const futureTerms = terms.slice(visibleCount)
  const currentTerm = visibleTerms.length > 0 ? visibleTerms[visibleTerms.length - 1] : null
  const visibleValues = visibleTerms.map((term) => term.value)

  /* ---------- 由数据得出的判断 ---------- */

  const monotone = useMemo(() => analyzeMonotonicity(visibleValues), [visibleValues])
  const bounded = useMemo(() => analyzeBoundedness(visibleValues), [visibleValues])
  const trend = useMemo(() => analyzeTrend(visibleValues), [visibleValues])
  const geometric = useMemo(() => (kind === 'geometric' ? geometricConclusion(q) : null), [kind, q])

  // 相邻项比值：斐波那契数列的比值趋近黄金比
  const adjacentRatio = useMemo(() => {
    if (visibleValues.length < 2) return null
    const last = visibleValues[visibleValues.length - 1]
    const previous = visibleValues[visibleValues.length - 2]
    if (!Number.isFinite(last) || !Number.isFinite(previous) || previous === 0) return null
    return last / previous
  }, [visibleValues])

  /* ---------- 默认视野：按已算出的项自适应 ---------- */

  const defaultView = useMemo<ViewRange | null>(() => {
    if (terms.length === 0) return null
    const lastN = terms[terms.length - 1].n
    const primary =
      viewMode === 'sum' ? terms.map((term) => term.sum) : terms.map((term) => term.value)
    let minY = Infinity
    let maxY = -Infinity
    for (const value of primary) {
      if (!Number.isFinite(value)) continue
      minY = Math.min(minY, value)
      maxY = Math.max(maxY, value)
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) return null
    const padY = Math.max((maxY - minY) * 0.08, Math.abs(maxY) * 0.02, 0.05)
    return { x: [0.5, lastN + 0.5], y: [minY - padY, maxY + padY] }
  }, [terms, viewMode])

  const secondaryView = useMemo<ViewRange | null>(() => {
    if (terms.length === 0) return null
    const lastN = terms[terms.length - 1].n
    let minY = Infinity
    let maxY = -Infinity
    for (const term of terms) {
      if (!Number.isFinite(term.sum)) continue
      minY = Math.min(minY, term.sum)
      maxY = Math.max(maxY, term.sum)
    }
    if (!Number.isFinite(minY) || !Number.isFinite(maxY)) return null
    const padY = Math.max((maxY - minY) * 0.08, Math.abs(maxY) * 0.02, 0.05)
    return { x: [0.5, lastN + 0.5], y: [minY - padY, maxY + padY] }
  }, [terms])

  /* ---------- 图表数据 ---------- */

  const plotData = useMemo<Data[]>(() => {
    const sx = visibleTerms.map((term) => term.n)
    const sy = visibleTerms.map((term) => term.value)
    const ss = visibleTerms.map((term) => term.sum)
    const fx = futureTerms.map((term) => term.n)
    const fy = futureTerms.map((term) => term.value)
    const fs = futureTerms.map((term) => term.sum)
    const traces: Data[] = []
    if (viewMode !== 'sum') {
      // 还没走到的项：淡化，让用户看到整体走向；已经走过的项画成线
      if (futureTerms.length > 0) {
        traces.push(
          makeTrace(fx, fy, 'markers', '尚未走到的项', CINNABAR, { size: 6, opacity: 0.22 })
        )
      }
      if (visibleTerms.length > 0) {
        traces.push(
          makeTrace(sx, sy, 'lines+markers', 'aₙ', CINNABAR, { size: 7, width: 1.6, opacity: 0.7 })
        )
      }
    }
    if (viewMode !== 'scatter') {
      if (futureTerms.length > 0) {
        traces.push(
          makeTrace(fx, fs, 'lines', '尚未走到的 Sₙ', INDIGO, { width: 1.2, opacity: 0.25 })
        )
      }
      if (visibleTerms.length > 0) {
        const axis = viewMode === 'overlay' ? { yaxis: 'y2' } : {}
        traces.push(
          makeTrace(sx, ss, 'lines+markers', 'Sₙ', INDIGO, { size: 5, width: 2, ...axis })
        )
      }
    }
    // 当前项：标出正在读数的这一项
    if (currentTerm) {
      const isSumView = viewMode === 'sum'
      const value = isSumView ? currentTerm.sum : currentTerm.value
      const axis = viewMode === 'overlay' && !isSumView ? { yaxis: 'y' } : {}
      traces.push(
        makeTrace([currentTerm.n], [value], 'markers', '当前项', AZURITE, {
          size: 13,
          ring: true,
          ...axis,
        })
      )
    }
    return traces
  }, [visibleTerms, futureTerms, currentTerm, viewMode])

  /* ---------- 标注与图元 ---------- */

  const annotations = useMemo<VizAnnotation[]>(() => {
    const list: VizAnnotation[] = []
    const add = (style: LabelStyle, x: number, y: number, text: string) => {
      list.push({ ...style, x, y, text })
    }
    const addPaper = (style: LabelStyle, x: number, y: number, text: string, anchor: string) => {
      list.push({ ...style, xref: 'paper', x, y, text, xanchor: anchor, yanchor: 'bottom' })
    }
    if (currentTerm) {
      const isSumView = viewMode === 'sum'
      const value = isSumView ? currentTerm.sum : currentTerm.value
      add(labelStyle(AZURITE), currentTerm.n, value, (isSumView ? 'Sₙ = ' : 'aₙ = ') + fmt(value))
    }
    // 等比数列 |q| < 1：把极限 0 标出来
    if (kind === 'geometric' && Math.abs(q) < 1) {
      addPaper(labelStyle(GAMBOGE), 0.995, 0, '极限 0', 'right')
    }
    // 斐波那契：相邻项比值趋近黄金比
    if (kind === 'fibonacci' && adjacentRatio !== null) {
      const text = 'aₙ₊₁ / aₙ = ' + fmt(adjacentRatio, 4) + ' → φ ≈ ' + fmt(GOLDEN_RATIO, 4)
      addPaper(labelStyle(PURPLE), 0.005, 1, text, 'left')
    }
    // 观测到的上下界
    if (viewMode !== 'sum' && bounded.lower !== null && bounded.upper !== null) {
      addPaper(labelStyle(MALACHITE), 0.005, bounded.upper, '上界 ≈ ' + fmt(bounded.upper), 'left')
      addPaper(labelStyle(MALACHITE), 0.005, bounded.lower, '下界 ≈ ' + fmt(bounded.lower), 'left')
    }
    // 数值保护提示
    if (sequence.stopped) {
      addPaper(labelStyle(INK_2), 0.5, 1, '数值保护：' + (sequence.stopReason ?? ''), 'center')
    }
    return list
  }, [
    currentTerm,
    viewMode,
    kind,
    q,
    adjacentRatio,
    bounded.lower,
    bounded.upper,
    sequence.stopped,
    sequence.stopReason,
  ])

  const shapes = useMemo<VizShape[]>(() => {
    const list: VizShape[] = []
    const lastN = terms.length > 0 ? terms[terms.length - 1].n : 1
    const addLine = (
      xref: string,
      x0: number,
      x1: number,
      y: number,
      color: string,
      dash: string
    ) => {
      const line = { color, width: 1.4, dash }
      list.push({ type: 'line', xref, yref: 'y', x0, x1, y0: y, y1: y, line })
    }
    if (kind === 'geometric' && Math.abs(q) < 1) {
      addLine('x', 0.5, lastN + 0.5, 0, GAMBOGE, 'dash')
    }
    if (viewMode !== 'sum' && bounded.lower !== null && bounded.upper !== null) {
      addLine('paper', 0, 1, bounded.upper, MALACHITE, 'dot')
      addLine('paper', 0, 1, bounded.lower, MALACHITE, 'dot')
    }
    return list
  }, [kind, q, bounded.lower, bounded.upper, terms, viewMode])

  /* ---------- 布局 ---------- */

  const layout = useMemo<VizLayout>(() => {
    const base: VizLayout = {
      uirevision: ['sequences', kind, viewMode, count, a1, a2, d, q, formula, recurrence].join('|'),
      xaxis: axisWithView(
        { title: 'n', zeroline: false, showspikes: false },
        viewRange?.x ?? defaultView?.x
      ),
      yaxis: axisWithView(
        { title: viewMode === 'sum' ? 'Sₙ' : 'aₙ', zeroline: true, showspikes: false },
        viewRange?.y ?? defaultView?.y
      ),
      showlegend: false,
      hovermode: 'closest',
      dragmode: 'pan',
      autosize: true,
      annotations,
      shapes,
      margin: { t: 28, r: viewMode === 'overlay' ? 62 : 28, b: 46, l: 58 },
    }
    if (viewMode === 'overlay') {
      base.yaxis2 = axisWithView(
        { title: 'Sₙ', overlaying: 'y', side: 'right', zeroline: false, showspikes: false },
        secondaryRange ?? secondaryView?.y
      )
    }
    return base
  }, [
    viewMode,
    kind,
    count,
    a1,
    a2,
    d,
    q,
    formula,
    recurrence,
    viewRange,
    defaultView,
    secondaryRange,
    secondaryView,
    annotations,
    shapes,
  ])

  /* ---------- 文案与图例 ---------- */

  const formulaText = useMemo(() => {
    if (kind === 'arithmetic') return 'aₙ = ' + fmt(a1) + ' + (n − 1)·(' + fmt(d) + ')'
    if (kind === 'geometric') return 'aₙ = ' + fmt(a1) + '·(' + fmt(q) + ')^(n−1)'
    if (kind === 'formula') return 'aₙ = ' + formula
    if (kind === 'recurrence') return 'aₙ₊₁ = ' + recurrence + '，a₁ = ' + fmt(a1)
    return 'aₙ₊₁ = aₙ + aₙ₋₁，a₁ = ' + fmt(a1) + '，a₂ = ' + fmt(a2)
  }, [kind, a1, a2, d, q, formula, recurrence])

  const statusText = useMemo(() => {
    if (expressionError) return '表达式有问题，已回退默认表达式绘图'
    if (sequence.stopped) return sequence.stopReason ?? '数值保护：已停止计算'
    if (trend.kind === 'constant') return '常数列：恒等于 ' + fmt(trend.estimate) + '，极限存在'
    if (trend.kind === 'converging') return '收敛：末尾若干项的均值 ≈ ' + fmt(trend.estimate)
    if (trend.kind === 'decaying') return '振荡但振幅在衰减，趋于 0'
    if (trend.kind === 'oscillating') return '振荡不收敛：在上下界之间反复跳动'
    if (trend.kind === 'diverging') return '发散：末段持续增长，没有有限极限'
    return '数据不足：至少需要 3 项才能判断极限趋势'
  }, [expressionError, sequence.stopReason, sequence.stopped, trend])

  const statusGood =
    !expressionError &&
    !sequence.stopped &&
    (trend.kind === 'constant' || trend.kind === 'converging' || trend.kind === 'decaying')

  const viewLabel = VIEW_OPTIONS.find((item) => item.id === viewMode)?.label ?? ''

  const legendItems = useMemo(() => {
    const items: { color: string; label: string }[] = []
    if (viewMode !== 'sum') items.push({ color: CINNABAR, label: 'aₙ（已显示的项）' })
    if (viewMode !== 'scatter') items.push({ color: INDIGO, label: 'Sₙ（前 n 项和）' })
    items.push({ color: CINNABAR, label: '尚未走到的项' })
    items.push({ color: AZURITE, label: '当前项' })
    if (kind === 'geometric' && Math.abs(q) < 1) items.push({ color: GAMBOGE, label: '极限 0' })
    if (viewMode !== 'sum') items.push({ color: MALACHITE, label: '观测到的上下界' })
    return items
  }, [viewMode, kind, q])

  /* ---------- 读数条 ---------- */

  const renderReadout = () => (
    <div className="viz-readout" aria-label="数列的实时读数">
      <div className="viz-readout-head">
        <span className="viz-readout-title">当前数列</span>
        <span className="viz-readout-formula">
          {formulaText} · 已显示 {visibleCount} / {totalTerms} 项
        </span>
      </div>
      <span className="viz-readout-side">当前项</span>
      <span className="viz-readout-cell">
        {currentTerm ? (
          <>
            n = <b>{currentTerm.n}</b>，aₙ = <b>{fmt(currentTerm.value)}</b>
          </>
        ) : (
          '还没有可显示的项'
        )}
      </span>
      <span className="viz-readout-side">前 n 项和</span>
      <span className="viz-readout-cell">
        {currentTerm ? (
          <>
            Sₙ = <b>{fmt(currentTerm.sum)}</b>
          </>
        ) : (
          '—'
        )}
      </span>
      <span className="viz-readout-side">单调性</span>
      <span className={'viz-readout-cell ' + (monotone.good ? 'ok' : 'bad')}>
        {monotone.label} · {monotone.detail}
      </span>
      <span className="viz-readout-side">有界性</span>
      <span className={'viz-readout-cell ' + (bounded.good ? 'ok' : 'bad')}>
        {bounded.label} · {bounded.detail}
      </span>
      <span className="viz-readout-side">极限趋势</span>
      <span className={'viz-readout-cell ' + (trend.good ? 'ok' : 'bad')}>
        {trend.label} · {trend.detail}
      </span>
      {geometric && (
        <>
          <span className="viz-readout-side">公比 |q|</span>
          <span className={'viz-readout-cell ' + (geometric.good ? 'ok' : 'bad')}>
            {geometric.label} · {geometric.detail}
          </span>
        </>
      )}
      {kind === 'fibonacci' && (
        <>
          <span className="viz-readout-side">相邻项比值</span>
          <span className="viz-readout-cell">
            {adjacentRatio === null ? (
              '暂不可得'
            ) : (
              <>
                aₙ₊₁/aₙ = <b>{fmt(adjacentRatio, 5)}</b>，黄金比 φ ≈ {fmt(GOLDEN_RATIO, 5)}
              </>
            )}
          </span>
        </>
      )}
      {sequence.stopped && (
        <>
          <span className="viz-readout-side">溢出保护</span>
          <span className="viz-readout-cell bad">{sequence.stopReason}</span>
        </>
      )}
    </div>
  )

  /* ---------- 控件 ---------- */

  const applyPreset = useCallback((presetItem: SequencePreset) => {
    setKind(presetItem.kind)
    setA1(presetItem.a1)
    setA2(presetItem.a2)
    setD(presetItem.d)
    setQ(presetItem.q)
    setFormula(presetItem.formula)
    setRecurrence(presetItem.recurrence)
    setCount(presetItem.count)
    setViewRange(null)
    setSecondaryRange(null)
    progressRef.current = 1
    setProgress(1)
    setIsPlaying(false)
  }, [])

  const activePresetId = useMemo(() => {
    const match = PRESETS.find((item) => {
      if (item.kind !== kind) return false
      if (kind === 'arithmetic') return item.a1 === a1 && item.d === d
      if (kind === 'geometric') return item.a1 === a1 && item.q === q
      if (kind === 'formula') return item.formula === formula
      if (kind === 'recurrence') return item.a1 === a1 && item.recurrence === recurrence
      return item.a1 === a1 && item.a2 === a2
    })
    return match ? match.id : ''
  }, [kind, a1, a2, d, q, formula, recurrence])

  /** 数值输入：标签 + 输入框 + 当前值 */
  const numberField = (
    label: string,
    value: number,
    onChange: (value: number) => void,
    limit: number,
    step: number
  ) => (
    <div className="form-group">
      <label>{label}</label>
      <div className="slider-container">
        <input
          type="number"
          step={step}
          value={Number(value.toFixed(6))}
          onChange={(event) => onChange(readNumber(event.target.value, value))}
          style={{ flex: 1 }}
        />
        <span className="slider-value">{fmt(value, 4)}</span>
      </div>
      <small>取值范围 ±{fmt(limit, 0)}</small>
    </div>
  )

  const setA1Clamped = (value: number) => setA1(clamp(value, -PARAM_LIMITS.a1, PARAM_LIMITS.a1))
  const setA2Clamped = (value: number) => setA2(clamp(value, -PARAM_LIMITS.a2, PARAM_LIMITS.a2))
  const setDClamped = (value: number) => setD(clamp(value, -PARAM_LIMITS.d, PARAM_LIMITS.d))
  const setQClamped = (value: number) => setQ(clamp(value, -PARAM_LIMITS.q, PARAM_LIMITS.q))
  const setCountFromSlider = (raw: string) =>
    setCount(Math.round(clamp(parseFloat(raw), MIN_TERMS, MAX_TERMS)))

  return (
    <div className="experiment-page">
      <PageHeader
        title="数列：通项、前 n 项和与极限的直觉"
        backTo="/subject/foundation"
        backLabel="返回预备知识"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '预备知识', path: '/subject/foundation' },
          { label: '数列' },
        ]}
      />

      <p className="experiment-lead">
        数列是一列排好序的数 a₁, a₂, …, aₙ。通项 aₙ 写出每一项怎么来，前 n 项和 Sₙ = a₁ + a₂ + … +
        aₙ 把它们累加起来；单调性与有界性描述数列“往哪走、会不会跑掉”，极限回答“n 越来越大时 aₙ
        靠不靠近某个数”。本页的全部数值都在浏览器里现算：通项与递推式用白名单解析器读取，
        等差、等比、通项、递推与斐波那契各自生成，单调性由相邻项差分判断，有界性由已算出的有限项观测，
        极限趋势由末尾若干项的差分与拟合判断。
      </p>

      <VisualizationWorkspace
        visualizationTitle="数列与前 n 项和"
        controls={
          <ControlPanel
            title="数列设置"
            subtitle="选类型、调参数、看逐项出现"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={totalTerms === 0}
                >
                  {isPlaying ? '暂停' : '播放逐项动画'}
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
                    onChange={(event) => setAnimationSpeed(parseFloat(event.target.value))}
                  />
                </div>
                <div className="limit-scrub-control">
                  <label>显示进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(event) => seek(parseFloat(event.target.value))}
                    disabled={totalTerms === 0}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <div className="form-section-title">数列类型</div>
              <div
                className="nav-tabs"
                role="tablist"
                aria-label="数列类型"
                style={{ marginBottom: 0, gap: 'var(--space-3)' }}
              >
                {KIND_OPTIONS.map((option) => (
                  <button
                    key={option.id}
                    role="tab"
                    type="button"
                    aria-selected={kind === option.id}
                    className={'nav-tab' + (kind === option.id ? ' active' : '')}
                    onClick={() => setKind(option.id)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="form-section">
              {kind === 'arithmetic' && (
                <>
                  {numberField('首项 a₁', a1, setA1Clamped, PARAM_LIMITS.a1, 0.5)}
                  {numberField('公差 d', d, setDClamped, PARAM_LIMITS.d, 0.5)}
                </>
              )}
              {kind === 'geometric' && (
                <>
                  {numberField('首项 a₁', a1, setA1Clamped, PARAM_LIMITS.a1, 0.5)}
                  {numberField('公比 q', q, setQClamped, PARAM_LIMITS.q, 0.1)}
                </>
              )}
              {kind === 'formula' && (
                <div className="form-group">
                  <label>通项 aₙ = f(n)</label>
                  <input
                    type="text"
                    value={formula}
                    onChange={(event) => setFormula(event.target.value)}
                    placeholder="例如: 1/n, (-1)**n, n**2, sin(n)/n"
                  />
                  <small>
                    变量是 n；** 或 ^ 都表示幂。可用
                    sin、cos、tan、exp、log、ln、sqrt、abs、pow、max、min
                  </small>
                  {compiledFormula.error && (
                    <div className="form-helper">
                      表达式有问题：{compiledFormula.error}（已回退到 aₙ = n 绘图）
                    </div>
                  )}
                </div>
              )}
              {kind === 'recurrence' && (
                <>
                  {numberField('首项 a₁', a1, setA1Clamped, PARAM_LIMITS.a1, 0.5)}
                  <div className="form-group">
                    <label>递推式 aₙ₊₁ = f(aₙ)</label>
                    <input
                      type="text"
                      value={recurrence}
                      onChange={(event) => setRecurrence(event.target.value)}
                      placeholder="例如: a/2 + 1, 2*a - 1, a*a"
                    />
                    <small>变量 a 表示上一项的取值；例如 a/2 + 1 表示 aₙ₊₁ = aₙ/2 + 1</small>
                    {compiledRecurrence.error && (
                      <div className="form-helper">
                        递推式有问题：{compiledRecurrence.error}（已回退到 aₙ₊₁ = aₙ/2 + 1 绘图）
                      </div>
                    )}
                  </div>
                </>
              )}
              {kind === 'fibonacci' && (
                <>
                  {numberField('首项 a₁', a1, setA1Clamped, PARAM_LIMITS.a1, 1)}
                  {numberField('第二项 a₂', a2, setA2Clamped, PARAM_LIMITS.a2, 1)}
                </>
              )}
            </div>

            <div className="form-section">
              <div className="form-group">
                <label>视图</label>
                <select
                  value={viewMode}
                  onChange={(event) => setViewMode(event.target.value as ViewMode)}
                >
                  {VIEW_OPTIONS.map((option) => (
                    <option key={option.id} value={option.id}>
                      {option.label}
                    </option>
                  ))}
                </select>
                <small>叠加视图里 aₙ 用左轴、Sₙ 用右轴，两条线不会互相压扁</small>
              </div>
              <div className="form-group">
                <label>项数 n（1 – {MAX_TERMS}）</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min={MIN_TERMS}
                    max={MAX_TERMS}
                    step="1"
                    value={count}
                    onChange={(event) => setCountFromSlider(event.target.value)}
                  />
                  <span className="slider-value">{count}</span>
                </div>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">预设示例（含退化与反例）</div>
              <div className="limit-example-chips">
                {PRESETS.map((presetItem) => (
                  <button
                    key={presetItem.id}
                    className={
                      'limit-example-chip ' + (activePresetId === presetItem.id ? 'active' : '')
                    }
                    onClick={() => applyPreset(presetItem)}
                    title={presetItem.description}
                  >
                    <span className="limit-example-name">{presetItem.label}</span>
                    <span className="limit-example-desc">{presetItem.description}</span>
                  </button>
                ))}
              </div>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {expressionError && (
              <ErrorState
                message={
                  '表达式无法解析，已回退到默认表达式绘图，请检查输入后再试。（' +
                  expressionError +
                  '）'
                }
              />
            )}
            <VisualizationCard
              title="数列与前 n 项和"
              subtitle={formulaText + ' · ' + viewLabel}
              rightAction={
                <span className={'limit-status-badge ' + (statusGood ? 'success' : 'warning')}>
                  {statusText}
                </span>
              }
            >
              <div className="viz-stage">
                {renderReadout()}
                <div
                  style={{
                    display: 'flex',
                    gap: 'var(--space-4)',
                    flexWrap: 'wrap',
                    fontSize: '0.75rem',
                    color: INK_3,
                    padding: '0 var(--space-1)',
                  }}
                >
                  {legendItems.map((item) => (
                    <span key={item.label}>
                      <span style={{ color: item.color }}>●</span> {item.label}
                    </span>
                  ))}
                </div>
                <div className="visualization-plot-wrapper">
                  <Plot
                    data={plotData}
                    layout={layout as unknown as Partial<Layout>}
                    config={{ responsive: true, scrollZoom: true }}
                    onRelayout={(event: unknown) => {
                      const payload =
                        event && typeof event === 'object'
                          ? (event as Record<string, unknown>)
                          : null
                      const next = readViewRange(payload, viewRange)
                      if (next === 'reset') {
                        setViewRange(null)
                        setSecondaryRange(null)
                      } else if (next) {
                        setViewRange(next)
                      }
                      const secondary = readAxisRange(payload, 'yaxis2.range')
                      if (secondary) setSecondaryRange(secondary)
                    }}
                    style={{ width: '100%', height: '100%' }}
                  />
                </div>
              </div>
            </VisualizationCard>
          </>
        }
        infoPanels={
          <>
            <CollapsibleSection title="核心公式与读图" defaultExpanded={true}>
              <p className="info-text">
                等差数列：aₙ₊₁ − aₙ = d（公差 d），aₙ = a₁ + (n − 1)d；等比数列：aₙ₊₁ / aₙ = q
                （公比 q），aₙ = a₁·qⁿ⁻¹；前 n 项和 Sₙ = a₁ + a₂ + … + aₙ，等比数列在 q ≠ 1 时有 Sₙ
                = a₁(1 − qⁿ)/(1 − q)。
              </p>
              <p className="info-text">
                单调性看相邻项差分 aₙ₊₁ − aₙ 的符号：全正为递增，全负为递减，都为 0
                是常数列，时正时负则是摆动。 有界性指存在上界 M 与下界 m 使 m ≤ aₙ ≤
                M；单调且有界的数列一定有极限，有界但振荡的数列则没有极限。
              </p>
              <p className="info-text">
                图上：朱红是数列的项 aₙ，深蓝是前 n 项和
                Sₙ，蓝色大点是当前项，淡色点是还没走到的项， 赭黄虚线是 |q| &lt; 1 时等比数列的极限
                0，石绿点线是观测到的上下界。 叠加视图里 aₙ 走左轴、Sₙ
                走右轴，避免数量级差太多时把其中一条压成直线。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="当前读数与判定方法" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>数列类型</span>
                  <span>{KIND_OPTIONS.find((item) => item.id === kind)?.label}</span>
                </div>
                <div className="info-item">
                  <span>单调性</span>
                  <span>{monotone.label}</span>
                </div>
                <div className="info-item">
                  <span>观测下界</span>
                  <span>{bounded.lower === null ? '—' : fmt(bounded.lower)}</span>
                </div>
                <div className="info-item">
                  <span>观测上界</span>
                  <span>{bounded.upper === null ? '—' : fmt(bounded.upper)}</span>
                </div>
                <div className="info-item">
                  <span>有界性</span>
                  <span>{bounded.label}</span>
                </div>
                <div className="info-item">
                  <span>极限趋势</span>
                  <span>{trend.label}</span>
                </div>
                <div className="info-item">
                  <span>极限估计值</span>
                  <span>{trend.estimate === null ? '不可得' : fmt(trend.estimate)}</span>
                </div>
                {geometric && (
                  <div className="info-item">
                    <span>公比结论</span>
                    <span>{geometric.label}</span>
                  </div>
                )}
                {kind === 'fibonacci' && (
                  <div className="info-item">
                    <span>相邻项比值</span>
                    <span>
                      {adjacentRatio === null ? '暂不可得' : fmt(adjacentRatio, 5)}（φ ≈{' '}
                      {fmt(GOLDEN_RATIO, 5)}）
                    </span>
                  </div>
                )}
              </div>
              <p className="viz-note">
                判定阈值：差分容差取 10⁻⁹·max(1, |aₙ|)；极限趋势看末尾 k ≤ 12
                项，尾部差分反复变号且尾部振幅超过整体尺度的 5%
                时判为振荡，尾部线性拟合的相对变化达到 1% 时判为发散，否则判为收敛并用末尾 5
                项的均值作估计。 收敛得慢的数列（如
                1/n）只能估到当前末尾项的量级，真极限需要更多项或更精细的估计。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="典型例子、退化与反例" defaultExpanded={false}>
              <p className="info-text">
                等差 a₁ = 1、d = 1：单调递增但无界，末段持续增长，没有有限极限。等差 d = 0（退化）：
                数列恒等于 a₁，单调性要报「常数列」，极限也存在——不能因为“差分全为零”就判成发散。
              </p>
              <p className="info-text">
                等比 q = 1/2：|q| &lt; 1，收敛到 0；等比 q = 2：|q| &gt;
                1，发散。这两个是同一族数列里最基本的一对对照。
              </p>
              <p className="info-text">
                等比 q = −1（反例）：数列在 a₁ 与 −a₁
                之间来回跳，它有界（上下界都存在），却没有极限——这说明“有界”与“有极限”是两件事。
                等比 q = 1（退化）：又变成常数列，极限存在。
              </p>
              <p className="info-text">
                aₙ = (−1)ⁿ（反例）：同样是有界振荡、不收敛；与 q = −1
                不同的是它的表达式本身就是通项，可以直接看到奇偶项分别取 −1 与 1。
              </p>
              <p className="info-text">
                aₙ = 1/n：单调递减、有界、趋于 0，是最基本的收敛数列；但收敛很慢，60 项时末尾项还在
                0.017 附近。 斐波那契数列 aₙ₊₁ = aₙ + aₙ₋₁ 则发散，它的相邻项比值 aₙ₊₁/aₙ
                收敛到黄金比 φ ≈ 1.618。 递推 aₙ₊₁ = aₙ/2 + 1 则单调递增且有界，收敛到不动点
                2（把极限代回递推式解 L = L/2 + 1 即得 L = 2）。
              </p>
            </CollapsibleSection>
          </>
        }
      />

      <p className="viz-note">
        方法与局限：① 单调性由相邻项差分 aₙ₊₁ − aₙ 的符号判断，容差 10⁻⁹·max(1, |aₙ|)； ② 有界性只对
        <b>已算出的有限项</b>做观测——把末 k 项（k ≤ 10）的最大绝对值与前半段比较，
        若明显增大且尾部至少线性增长（或 log|aₙ| 对 log n 的斜率大于
        0.05）就记为“无界增长”，否则记为“有界（观测）”。 这只是在这 N 项里没看到界，
        <b>不构成有界性的证明</b>； ③ 极限趋势由末尾 k ≤ 12
        项的差分与线性拟合判断，给出的极限值是末尾若干项的<b>估计值</b>，不是证明； ④
        递推与等比增长很快，页面设有溢出保护：|aₙ| 或 |Sₙ| 超过 10¹⁵ 就停止计算并说明停在哪里； ⑤
        本页只算到 {MAX_TERMS} 项，结论都随项数变化，项数越少判断越粗。
      </p>
    </div>
  )
}
