import { useEffect, useMemo, useRef, useState } from 'react'
import type { Annotations, Data, PlotRelayoutEvent, Shape } from 'plotly.js'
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
 * 二阶常系数线性微分方程 y″ + a·y′ + b·y = f(x) 的交互实验页。
 *
 * 全部计算都在页面内完成，不请求后端接口：
 *   - 特征方程 r² + a·r + b = 0 的根按判别式 Δ = a² − 4b 分三种情形；
 *   - 齐次通解给出解析式，以及两个基本解 y₁、y₂ 及其一阶、二阶导数；
 *   - 特解用待定系数法：先识别右端的形式（常数 / 多项式 / 指数 / 三角），
 *     再按「与齐次解是否共振」决定试探函数要不要乘 x（或 x²）；
 *   - 给定初值后由 Wronskian 行列式解出两个常数，得到满足初值的解曲线；
 *   - 右端形式无法套用待定系数法时，退回页面内的 RK4 数值积分，
 *     特解一栏如实标记为「不可得」。
 *
 * 术语约定
 *   特征方程：r² + ar + b = 0。
 *   齐次通解：y_h = C₁y₁ + C₂y₂。
 *   特解：满足方程的一个解 y_p；通解 = 齐次通解 + 一个特解。
 *   共振：试探函数与齐次解重复，此时必须把试探函数乘上 x 的适当幂次。
 */

/* =====================================================
   一、右端表达式的编译与结构识别
   ===================================================== */

/** 编译后的右端函数 f(x) */
type XFn = (x: number) => number

/** 表达式解析错误：消息直接展示给用户 */
class ExprError extends Error {}

/** 允许使用的函数名与实现 */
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
  sign: Math.sign,
  floor: Math.floor,
  ceiling: Math.ceil,
}

const MAX_EXPR_LENGTH = 120

/** 允许出现在表达式里的标识符：变量 x、自然常数 e 与上面的函数名 */
const ALLOWED_NAMES = new Set<string>(['x', 'e', 'E', ...Object.keys(FUNCTIONS)])

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

function isLetter(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z')
}

/** 白名单字符：数字、字母、下划线、四则运算、幂、括号、小数点与空白 */
function isAllowedChar(ch: string): boolean {
  const code = ch.charCodeAt(0)
  if (code <= 32) return true
  if (isDigit(ch)) return true
  if (isLetter(ch)) return true
  return (
    ch === '_' ||
    ch === '+' ||
    ch === '-' ||
    ch === '*' ||
    ch === '/' ||
    ch === '^' ||
    ch === '(' ||
    ch === ')' ||
    ch === '.'
  )
}

/** 扫描一个数字字面量（含小数与科学计数法） */
function scanNumber(text: string, start: number): { value: number; length: number } | null {
  let i = start
  let seenDot = false
  let seenDigit = false
  while (i < text.length) {
    const ch = text[i]
    if (isDigit(ch)) {
      seenDigit = true
      i += 1
      continue
    }
    if (ch === '.' && !seenDot) {
      seenDot = true
      i += 1
      continue
    }
    break
  }
  if (!seenDigit) return null
  if (i < text.length && (text[i] === 'e' || text[i] === 'E')) {
    let k = i + 1
    if (k < text.length && (text[k] === '+' || text[k] === '-')) k += 1
    let digits = 0
    while (k < text.length && isDigit(text[k])) {
      k += 1
      digits += 1
    }
    if (digits > 0) i = k
  }
  const raw = text.slice(start, i)
  const value = Number(raw)
  if (!Number.isFinite(value)) throw new ExprError('数字「' + raw + '」无法解析')
  return { value, length: i - start }
}

/** 取出文本里的所有标识符，用于白名单检查 */
function extractIdentifiers(text: string): string[] {
  const names: string[] = []
  let i = 0
  while (i < text.length) {
    const ch = text[i]
    if (isLetter(ch) || ch === '_') {
      let j = i
      while (j < text.length && (isLetter(text[j]) || isDigit(text[j]) || text[j] === '_')) {
        j += 1
      }
      const token = text.slice(i, j)
      // 科学计数法里的 e 不算标识符
      const previous = i > 0 ? text[i - 1] : ''
      const isExponent = (token[0] === 'e' || token[0] === 'E') && isDigit(previous)
      if (!isExponent) names.push(token)
      i = j
      continue
    }
    i += 1
  }
  return names
}

/**
 * 把右端表达式编译成 f(x)。
 *
 * 先做字符白名单与标识符白名单检查，再用 Function 构造可调用对象；
 * 构造后立刻试算一次，确认能求出有限值，否则按「无法求值」处理。
 */
function compileExpression(source: string): XFn {
  const text = source.trim()
  if (!text) throw new ExprError('请输入右端 f(x)')
  if (text.length > MAX_EXPR_LENGTH) {
    throw new ExprError('表达式过长（最多 ' + MAX_EXPR_LENGTH + ' 个字符）')
  }
  for (let i = 0; i < text.length; i += 1) {
    if (!isAllowedChar(text[i])) {
      throw new ExprError('表达式含有不允许的字符「' + text[i] + '」')
    }
  }
  for (const name of extractIdentifiers(text)) {
    if (!ALLOWED_NAMES.has(name)) throw new ExprError('未知符号「' + name + '」')
  }
  const body = text.replace(/\^/g, '**')
  const keys = Object.keys(FUNCTIONS)
  const values = Object.values(FUNCTIONS)
  let raw: (...args: unknown[]) => number
  try {
    raw = new Function('x', 'e', 'E', ...keys, '"use strict"; return (' + body + ');') as (
      ...args: unknown[]
    ) => number
  } catch {
    throw new ExprError('表达式结构无法解析')
  }
  const fn: XFn = (x: number) => raw(x, Math.E, Math.E, ...values)
  let probe: number
  try {
    probe = fn(0.123)
  } catch {
    throw new ExprError('表达式在该取值处无法求值')
  }
  if (typeof probe !== 'number' || !Number.isFinite(probe)) {
    throw new ExprError('表达式在该取值处无法求值（结果不是有限数）')
  }
  return fn
}

/* ---------- 右端形式的结构识别（待定系数法用） ---------- */

type Token =
  | { kind: 'num'; value: number }
  | { kind: 'name'; text: string }
  | { kind: 'op'; text: string }
  | { kind: 'lparen' }
  | { kind: 'rparen' }

/** 待定系数法能处理的因子 */
type Factor =
  | { kind: 'num'; value: number }
  | { kind: 'x' }
  | { kind: 'xpow'; exponent: number }
  | { kind: 'call'; name: 'exp' | 'cos' | 'sin'; rate: number }

interface Product {
  sign: number
  factors: Factor[]
}

function tokenizeForce(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    const code = ch.charCodeAt(0)
    if (code <= 32) {
      i += 1
      continue
    }
    if (isDigit(ch) || ch === '.') {
      const scanned = scanNumber(source, i)
      if (!scanned) throw new ExprError('数字「' + ch + '」无法解析')
      tokens.push({ kind: 'num', value: scanned.value })
      i += scanned.length
      continue
    }
    if (isLetter(ch) || ch === '_') {
      let j = i
      while (
        j < source.length &&
        (isLetter(source[j]) || isDigit(source[j]) || source[j] === '_')
      ) {
        j += 1
      }
      tokens.push({ kind: 'name', text: source.slice(i, j) })
      i = j
      continue
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen' })
      i += 1
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen' })
      i += 1
      continue
    }
    if (ch === '*' && source[i + 1] === '*') {
      tokens.push({ kind: 'op', text: '**' })
      i += 2
      continue
    }
    if ('+-*/^'.includes(ch)) {
      tokens.push({ kind: 'op', text: ch })
      i += 1
      continue
    }
    throw new ExprError('无法识别的字符「' + ch + '」')
  }
  return tokens
}

/** 递归下降解析：把右端拆成「带符号的乘积」列表 */
class ForceParser {
  private tokens: Token[]
  private pos = 0

  constructor(tokens: Token[]) {
    this.tokens = tokens
  }

  private peek(): Token | undefined {
    return this.tokens[this.pos]
  }

  private take(): Token | undefined {
    const token = this.tokens[this.pos]
    this.pos += 1
    return token
  }

  parse(): Product[] {
    const products = this.parseSum()
    if (this.peek()) throw new ExprError('表达式末尾有多余内容')
    return products
  }

  /** sum := product (('+' | '-') product)* */
  private parseSum(): Product[] {
    const products: Product[] = [this.parseProduct()]
    for (;;) {
      const token = this.peek()
      if (!token || token.kind !== 'op' || (token.text !== '+' && token.text !== '-')) break
      this.take()
      const next = this.parseProduct()
      if (token.text === '-') next.sign = -next.sign
      products.push(next)
    }
    return products
  }

  /** product := unary (('*' | '/')? unary)* —— 允许省略乘号 */
  private parseProduct(): Product {
    const factors: Factor[] = [this.parseUnary()]
    for (;;) {
      const token = this.peek()
      if (!token) break
      if (token.kind === 'op' && token.text === '*') {
        this.take()
        factors.push(this.parseUnary())
        continue
      }
      if (token.kind === 'op' && token.text === '/') {
        throw new ExprError('右端暂不支持除法')
      }
      if (token.kind === 'name' || token.kind === 'lparen') {
        factors.push(this.parseUnary())
        continue
      }
      break
    }
    return { sign: 1, factors }
  }

  /** unary := ('-' | '+') unary | primary */
  private parseUnary(): Factor {
    const token = this.peek()
    if (token && token.kind === 'op' && (token.text === '-' || token.text === '+')) {
      this.take()
      const inner = this.parseUnary()
      if (token.text === '-') {
        if (inner.kind === 'num') return { kind: 'num', value: -inner.value }
        throw new ExprError('负号只能作用在数字前')
      }
      return inner
    }
    return this.parsePrimary()
  }

  /** primary := number | x ['**' number] | name '(' kx ')' | '(' sum ')' */
  private parsePrimary(): Factor {
    const token = this.take()
    if (!token) throw new ExprError('表达式意外结束')
    if (token.kind === 'num') return { kind: 'num', value: token.value }
    if (token.kind === 'lparen') {
      const inner = this.parseSum()
      const close = this.take()
      if (!close || close.kind !== 'rparen') throw new ExprError('括号没有配对')
      if (inner.length !== 1 || inner[0].factors.length !== 1) {
        throw new ExprError('括号内暂不支持多个项')
      }
      return inner[0].factors[0]
    }
    if (token.kind === 'name') {
      if (token.text === 'x') {
        const op = this.peek()
        if (op && op.kind === 'op' && op.text === '**') {
          this.take()
          const exponent = this.take()
          if (!exponent || exponent.kind !== 'num') throw new ExprError('幂次必须是整数常数')
          if (!Number.isInteger(exponent.value) || exponent.value < 0 || exponent.value > 5) {
            throw new ExprError('幂次只支持 0~5 的整数')
          }
          return { kind: 'xpow', exponent: exponent.value }
        }
        return { kind: 'x' }
      }
      if (token.text === 'exp' || token.text === 'cos' || token.text === 'sin') {
        const open = this.take()
        if (!open || open.kind !== 'lparen') {
          throw new ExprError('函数 ' + token.text + ' 需要写成 ' + token.text + '(...) 的形式')
        }
        const rate = this.parseRate()
        const close = this.take()
        if (!close || close.kind !== 'rparen') {
          throw new ExprError('函数 ' + token.text + ' 的括号没有配对')
        }
        return { kind: 'call', name: token.text, rate }
      }
      throw new ExprError('未知符号「' + token.text + '」')
    }
    throw new ExprError('表达式结构无法解析')
  }

  /** 函数参数：只接受 k·x 这样的线性式，即 exp(2x)、cos(x) 这类 */
  private parseRate(): number {
    const products = this.parseSum()
    if (products.length !== 1) throw new ExprError('函数参数只能是 k·x 这样的线性式')
    let rate = 1
    let seenX = false
    for (const factor of products[0].factors) {
      if (factor.kind === 'num') {
        rate *= factor.value
        continue
      }
      if (factor.kind === 'x') {
        seenX = true
        continue
      }
      if (factor.kind === 'xpow' && factor.exponent === 1) {
        seenX = true
        continue
      }
      throw new ExprError('函数参数只能是 k·x 这样的线性式')
    }
    if (!seenX) throw new ExprError('函数参数里需要出现 x，例如 cos(2*x)')
    return products[0].sign * rate
  }
}

/** 右端形式的识别结果 */
interface ForceModel {
  /** 是否能用待定系数法处理 */
  supported: boolean
  /** 不支持时的原因 */
  reason: string
  /** 多项式部分：下标即幂次 */
  poly: number[]
  /** 指数部分：A·e^{kx} */
  exps: Array<{ coef: number; k: number }>
  /** 三角部分：A·cos(ωx) + B·sin(ωx) */
  trigs: Array<{ omega: number; cosCoef: number; sinCoef: number }>
  /** 右端是否恒为零 */
  isZero: boolean
}

/**
 * 把右端表达式识别成待定系数法能处理的几种形式之和。
 *
 * 支持：常数、多项式（系数为常数、幂次 ≤ 5）、A·e^{kx}、A·cos(ωx)+B·sin(ωx)。
 * 识别不出来的形式不抛错，而是标记为「不支持」，由调用方退回数值解。
 */
function parseForceModel(source: string): ForceModel {
  const empty: ForceModel = {
    supported: false,
    reason: '',
    poly: [],
    exps: [],
    trigs: [],
    isZero: false,
  }
  let products: Product[]
  try {
    products = new ForceParser(tokenizeForce(source)).parse()
  } catch (error) {
    return {
      ...empty,
      reason: error instanceof ExprError ? error.message : '右端结构无法解析',
    }
  }

  const poly: number[] = []
  const exps: Array<{ coef: number; k: number }> = []
  const trigs: Array<{ omega: number; cosCoef: number; sinCoef: number }> = []
  const putPoly = (power: number, coef: number) => {
    while (poly.length <= power) poly.push(0)
    poly[power] += coef
  }

  for (const product of products) {
    let coef = product.sign
    let rest = product.factors
    if (rest.length > 1 && rest[0].kind === 'num') {
      coef *= rest[0].value
      rest = rest.slice(1)
    }
    if (rest.length !== 1) {
      return { ...empty, reason: '右端含有多个因子的乘积，待定系数法暂不支持' }
    }
    const factor = rest[0]
    if (factor.kind === 'num') {
      putPoly(0, coef * factor.value)
      continue
    }
    if (factor.kind === 'x') {
      putPoly(1, coef)
      continue
    }
    if (factor.kind === 'xpow') {
      putPoly(factor.exponent, coef)
      continue
    }
    if (factor.name === 'exp') {
      exps.push({ coef, k: factor.rate })
      continue
    }
    // cos(kx) 关于 k 是偶函数，sin(kx) 关于 k 是奇函数：分别折算到同一个 ω
    const omega = Math.abs(factor.rate)
    let found = trigs.find((item) => Math.abs(item.omega - omega) < 1e-12)
    if (!found) {
      found = { omega, cosCoef: 0, sinCoef: 0 }
      trigs.push(found)
    }
    if (factor.name === 'cos') found.cosCoef += coef
    else found.sinCoef += coef * (factor.rate < 0 ? -1 : 1)
  }

  const isZero =
    poly.every((c) => c === 0) &&
    exps.length === 0 &&
    trigs.every((t) => t.cosCoef === 0 && t.sinCoef === 0)
  return { supported: true, reason: '', poly, exps, trigs, isZero }
}

/* =====================================================
   二、齐次解
   ===================================================== */

interface Homogeneous {
  /** 判别式 Δ = a² − 4b */
  delta: number
  /** 根型 */
  type: 'distinct' | 'repeated' | 'complex'
  typeText: string
  /** 两个不同实根 */
  r1: number
  r2: number
  /** 重根 */
  r: number
  /** 共轭复根 α ± iβ */
  alpha: number
  beta: number
  /** 两个基本解及其导数 */
  y1: XFn
  y1p: XFn
  y1pp: XFn
  y2: XFn
  y2p: XFn
  y2pp: XFn
  /** 齐次通解的文字形式 */
  formula: string
  /** 根的文字形式 */
  rootsText: string
  /** 根的实部范围：用来定计算区间 */
  minReal: number
  maxReal: number
}

/** 特征多项式 χ(r) = r² + ar + b */
function characteristic(a: number, b: number, r: number): number {
  return r * r + a * r + b
}

/** 根为 0 的重数：b ≠ 0 时为 0；b = 0 且 a ≠ 0 时为 1；a = b = 0 时为 2 */
function zeroMultiplicity(a: number, b: number): number {
  if (Math.abs(b) > 1e-12) return 0
  if (Math.abs(a) > 1e-12) return 1
  return 2
}

/** 数字的显示形式：1 省略系数，−1 只留负号 */
function formatCoefficient(value: number): string {
  if (Math.abs(value - 1) < 1e-12) return ''
  if (Math.abs(value + 1) < 1e-12) return '−'
  return fmt(value, 4)
}

/** 排版用的数字：把 ASCII 负号换成排版减号 */
function typographic(value: number, digits = 4): string {
  return fmt(value, digits).replace('-', '−')
}

/** 指数里的 x 因子：k = 1 写成 x，否则写成 kx */
function formatRate(rate: number): string {
  if (Math.abs(rate - 1) < 1e-12) return 'x'
  return typographic(rate, 4) + 'x'
}

/** 按判别式给齐次解定根型并写出基本解 */
function analyzeHomogeneous(a: number, b: number): Homogeneous {
  const delta = a * a - 4 * b
  const scale = Math.max(1, Math.abs(a * a) + Math.abs(4 * b))
  const tolerance = 1e-12 * scale

  if (delta > tolerance) {
    const root = Math.sqrt(delta)
    const r1 = (-a + root) / 2
    const r2 = (-a - root) / 2
    return {
      delta,
      type: 'distinct',
      typeText: '两个不同实根',
      r1,
      r2,
      r: r1,
      alpha: 0,
      beta: 0,
      y1: (x) => Math.exp(r1 * x),
      y1p: (x) => r1 * Math.exp(r1 * x),
      y1pp: (x) => r1 * r1 * Math.exp(r1 * x),
      y2: (x) => Math.exp(r2 * x),
      y2p: (x) => r2 * Math.exp(r2 * x),
      y2pp: (x) => r2 * r2 * Math.exp(r2 * x),
      formula: 'C₁e^{' + formatRate(r1) + '} + C₂e^{' + formatRate(r2) + '}',
      rootsText: 'r₁ = ' + typographic(r1, 4) + '，r₂ = ' + typographic(r2, 4),
      minReal: Math.min(r1, r2),
      maxReal: Math.max(r1, r2),
    }
  }

  if (delta < -tolerance) {
    const alpha = -a / 2
    const beta = Math.sqrt(-delta) / 2
    const real = alpha * alpha - beta * beta
    return {
      delta,
      type: 'complex',
      typeText: '共轭复根',
      r1: alpha,
      r2: alpha,
      r: alpha,
      alpha,
      beta,
      y1: (x) => Math.exp(alpha * x) * Math.cos(beta * x),
      y1p: (x) => Math.exp(alpha * x) * (alpha * Math.cos(beta * x) - beta * Math.sin(beta * x)),
      y1pp: (x) =>
        Math.exp(alpha * x) * (real * Math.cos(beta * x) - 2 * alpha * beta * Math.sin(beta * x)),
      y2: (x) => Math.exp(alpha * x) * Math.sin(beta * x),
      y2p: (x) => Math.exp(alpha * x) * (alpha * Math.sin(beta * x) + beta * Math.cos(beta * x)),
      y2pp: (x) =>
        Math.exp(alpha * x) * (real * Math.sin(beta * x) + 2 * alpha * beta * Math.cos(beta * x)),
      formula:
        'e^{' +
        formatRate(alpha) +
        '}(C₁cos ' +
        formatRate(beta) +
        ' + C₂sin ' +
        formatRate(beta) +
        ')',
      rootsText:
        'α = ' +
        typographic(alpha, 4) +
        '，β = ' +
        typographic(beta, 4) +
        '（即 ' +
        typographic(alpha, 4) +
        ' ± ' +
        typographic(beta, 4) +
        'i）',
      minReal: alpha,
      maxReal: alpha,
    }
  }

  const r = -a / 2
  return {
    delta,
    type: 'repeated',
    typeText: '二重根（重根）',
    r1: r,
    r2: r,
    r,
    alpha: r,
    beta: 0,
    y1: (x) => Math.exp(r * x),
    y1p: (x) => r * Math.exp(r * x),
    y1pp: (x) => r * r * Math.exp(r * x),
    y2: (x) => x * Math.exp(r * x),
    y2p: (x) => (1 + r * x) * Math.exp(r * x),
    y2pp: (x) => (2 * r + r * r * x) * Math.exp(r * x),
    formula: '(C₁ + C₂x)e^{' + formatRate(r) + '}',
    rootsText: 'r = ' + typographic(r, 4) + '（二重根）',
    minReal: r,
    maxReal: r,
  }
}

/* =====================================================
   三、特解：待定系数法
   ===================================================== */

/** 特解的一个组成部分（多项式项 / 指数项 / 三角项各算一项） */
interface ParticularPart {
  /** 类型的文字标签 */
  label: string
  /** 试探函数的形式 */
  trial: string
  /** 是否与齐次解共振（试探函数必须乘 x） */
  resonant: boolean
  /** 特解的具体写法 */
  formula: string
  value: (x: number) => number
  derivative: (x: number) => number
  second: (x: number) => number
}

interface Particular {
  /** 是否求出了特解 */
  available: boolean
  /** 求不出时的原因 */
  reason: string
  parts: ParticularPart[]
  /** 特解合成的写法 */
  formula: string
  /** 试探函数合起来的写法 */
  trial: string
  /** 类型标签，如「多项式型」「指数型」 */
  typeText: string
  /** 是否与齐次解共振 */
  resonant: boolean
}

/** 解一个小型线性方程组（高斯消去 + 部分选主元）；奇异时返回 null */
function solveLinearSystem(matrix: number[][], rhs: number[]): number[] | null {
  const n = rhs.length
  const rows = matrix.map((row) => row.slice())
  const values = rhs.slice()
  for (let col = 0; col < n; col += 1) {
    let pivot = col
    for (let row = col + 1; row < n; row += 1) {
      if (Math.abs(rows[row][col]) > Math.abs(rows[pivot][col])) pivot = row
    }
    if (Math.abs(rows[pivot][col]) < 1e-12) return null
    const swapRow = rows[col]
    rows[col] = rows[pivot]
    rows[pivot] = swapRow
    const swapValue = values[col]
    values[col] = values[pivot]
    values[pivot] = swapValue
    for (let row = 0; row < n; row += 1) {
      if (row === col) continue
      const factor = rows[row][col] / rows[col][col]
      if (factor === 0) continue
      for (let k = col; k < n; k += 1) rows[row][k] -= factor * rows[col][k]
      values[row] -= factor * values[col]
    }
  }
  return values.map((value, index) => value / rows[index][index])
}

/**
 * 多项式右端的特解。
 *
 * 试探函数取 x^m·(A₀ + A₁x + … + Aₙxⁿ)，其中 m 是特征根 0 的重数：
 *   b ≠ 0 时 m = 0（不共振）；
 *   b = 0 且 a ≠ 0 时 m = 1（常数 1 已是齐次解，试探函数必须乘 x）；
 *   a = b = 0 时 m = 2（1 与 x 都是齐次解，试探函数必须乘 x²）。
 * 系数由比较 x 的各次幂得到，用高斯消去解出。
 */
function buildPolynomialParticular(a: number, b: number, poly: number[]): ParticularPart | null {
  let degree = poly.length - 1
  while (degree > 0 && Math.abs(poly[degree]) < 1e-12) degree -= 1
  if (degree < 0 || Math.abs(poly[degree]) < 1e-12) return null

  const m = zeroMultiplicity(a, b)
  const size = degree + 1
  const matrix: number[][] = []
  const rhs: number[] = []
  for (let j = 0; j < size; j += 1) {
    const row: number[] = []
    for (let k = 0; k < size; k += 1) {
      const power = m + k
      let coefficient = 0
      if (power >= 2 && j === power - 2) coefficient += power * (power - 1)
      if (power >= 1 && j === power - 1) coefficient += a * power
      if (j === power) coefficient += b
      row.push(coefficient)
    }
    matrix.push(row)
    rhs.push(poly[j] ?? 0)
  }
  const solution = solveLinearSystem(matrix, rhs)
  if (!solution) return null

  const terms: Array<{ power: number; coef: number }> = []
  for (let k = 0; k < size; k += 1) {
    if (Math.abs(solution[k]) < 1e-12) continue
    terms.push({ power: m + k, coef: solution[k] })
  }
  if (terms.length === 0) return null
  terms.sort((left, right) => right.power - left.power)

  const value = (x: number) =>
    terms.reduce((sum, term) => sum + term.coef * Math.pow(x, term.power), 0)
  // 常数项（幂次 0）的导数为 0：要单独跳过，否则 x = 0 处会出现 0 × ∞ = NaN
  const derivative = (x: number) =>
    terms.reduce(
      (sum, term) =>
        term.power === 0 ? sum : sum + term.coef * term.power * Math.pow(x, term.power - 1),
      0
    )
  const second = (x: number) =>
    terms.reduce(
      (sum, term) =>
        term.power < 2
          ? sum
          : sum + term.coef * term.power * (term.power - 1) * Math.pow(x, term.power - 2),
      0
    )

  const powerText = (power: number) => (power === 0 ? '' : power === 1 ? 'x' : 'x^' + power)
  const pieces = terms.map((term) => {
    const sign = term.coef < 0 ? ' − ' : ' + '
    const magnitude = Math.abs(term.coef)
    const head = Math.abs(magnitude - 1) < 1e-12 ? '' : fmt(magnitude, 4)
    const body = powerText(term.power)
    return sign + head + body
  })
  const leading = terms[0]
  const leadingSign = leading.coef < 0 ? '−' : ''
  const leadingHead =
    Math.abs(Math.abs(leading.coef) - 1) < 1e-12 ? '' : fmt(Math.abs(leading.coef), 4)
  const formula =
    'y_p = ' + leadingSign + leadingHead + powerText(leading.power) + pieces.slice(1).join('')
  const xPrefix = m === 1 ? 'x·' : m === 2 ? 'x²·' : ''
  const trial =
    m > 0
      ? xPrefix + '(A₀ + A₁x + … + A' + degree + 'x^' + degree + ')'
      : 'A₀ + A₁x + … + A' + degree + 'x^' + degree

  return {
    label: '多项式型',
    trial,
    resonant: m > 0,
    formula,
    value,
    derivative,
    second,
  }
}

/**
 * 指数型与三角型右端的特解：统一写成 Re(C·x^m·e^{rx})。
 *
 *   r = k（实数）  → C·e^{kx}，对应 A·e^{kx}；
 *   r = iω（纯虚） → Re(C·e^{iωx})，对应 A·cos(ωx) + B·sin(ωx)。
 *
 * m 是 r 作为特征根的重数：m = 0 不共振，m ≥ 1 时试探函数必须乘 x^m。
 */
function buildComplexParticular(
  a: number,
  b: number,
  kr: number,
  ki: number,
  rr: number,
  ri: number,
  real: boolean
): ParticularPart | null {
  // χ(r) = r² + ar + b
  const chiRe = rr * rr - ri * ri + a * rr + b
  const chiIm = 2 * rr * ri + a * ri
  const scale = Math.max(1, Math.abs(chiRe) + Math.abs(chiIm))
  const tolerance = 1e-12 * scale

  let m = 0
  let cr = 0
  let ci = 0
  if (Math.abs(chiRe) > tolerance || Math.abs(chiIm) > tolerance) {
    // 不共振：C = forcing / χ(r)
    const denom = chiRe * chiRe + chiIm * chiIm
    cr = (kr * chiRe + ki * chiIm) / denom
    ci = (ki * chiRe - kr * chiIm) / denom
  } else {
    // 共振：r 是特征根，试探函数要乘 x
    const derivRe = 2 * rr + a
    const derivIm = 2 * ri
    if (Math.abs(derivRe) > tolerance || Math.abs(derivIm) > tolerance) {
      m = 1
      const denom = derivRe * derivRe + derivIm * derivIm
      cr = (kr * derivRe + ki * derivIm) / denom
      ci = (ki * derivRe - kr * derivIm) / denom
    } else {
      // 二重根：试探函数要乘 x²
      m = 2
      cr = kr / 2
      ci = ki / 2
    }
  }

  const evaluate = (x: number) => {
    const theta = ri * x
    const cos = Math.cos(theta)
    const sin = Math.sin(theta)
    const magnitude = Math.exp(rr * x)
    const a1 = cr * cos - ci * sin
    const b1 = cr * sin + ci * cos
    // x 的幂次要按 m 的取值单独给出：m = 0 时 x⁻¹ 在 x = 0 处是无穷大
    const xr = m === 0 ? 1 : Math.pow(x, m)
    const xr1 = m === 0 ? 0 : m === 1 ? 1 : Math.pow(x, m - 1)
    const xr2 = m < 2 ? 0 : m === 2 ? 1 : Math.pow(x, m - 2)
    // W = m·x^(m-1) + r·x^m
    const wr = m * xr1 + rr * xr
    const wi = ri * xr
    // W2 = m(m-1)·x^(m-2) + 2m·r·x^(m-1) + r²·x^m
    const w2r = m * (m - 1) * xr2 + 2 * m * rr * xr1 + (rr * rr - ri * ri) * xr
    const w2i = 2 * m * ri * xr1 + 2 * rr * ri * xr
    return {
      value: xr * magnitude * a1,
      derivative: magnitude * (a1 * wr - b1 * wi),
      second: magnitude * (a1 * w2r - b1 * w2i),
    }
  }

  const xFactor = m === 1 ? 'x·' : m === 2 ? 'x²·' : ''
  const trial = real
    ? xFactor + 'C·e^{' + formatRate(rr) + '}'
    : xFactor + '(A·cos(' + formatRate(ri) + ') + B·sin(' + formatRate(ri) + '))'
  // 带符号的系数：绝对值为 1 时省略数字，负号用排版减号
  const signed = (value: number): string => {
    if (Math.abs(value) < 1e-12) return ''
    const magnitude = Math.abs(value)
    const head = Math.abs(magnitude - 1) < 1e-12 ? '' : fmt(magnitude, 4)
    return (value < 0 ? '−' : '') + head
  }
  let formula: string
  if (real) {
    const magnitude = Math.abs(cr)
    const head = Math.abs(magnitude - 1) < 1e-12 ? '' : fmt(magnitude, 4)
    formula = 'y_p = ' + (cr < 0 ? '−' : '') + xFactor + head + 'e^{' + formatRate(rr) + '}'
  } else {
    const pieces: string[] = []
    const cosPart = signed(cr)
    const sinPart = signed(-ci)
    if (cosPart) pieces.push(cosPart + 'cos(' + formatRate(ri) + ')')
    if (sinPart) pieces.push(sinPart + 'sin(' + formatRate(ri) + ')')
    formula = 'y_p = ' + xFactor + (pieces.length > 0 ? pieces.join(' + ') : '0')
  }

  return {
    label: real ? '指数型' : '三角型',
    trial,
    resonant: m > 0,
    formula,
    value: (x) => evaluate(x).value,
    derivative: (x) => evaluate(x).derivative,
    second: (x) => evaluate(x).second,
  }
}

/** 指数右端 A·e^{kx} 的特解 */
function buildExponentialParticular(
  a: number,
  b: number,
  coef: number,
  k: number
): ParticularPart | null {
  return buildComplexParticular(a, b, coef, 0, k, 0, true)
}

/** 三角右端 A·cos(ωx) + B·sin(ωx) 的特解 */
function buildTrigParticular(
  a: number,
  b: number,
  cosCoef: number,
  sinCoef: number,
  omega: number
): ParticularPart | null {
  // Re[(A − iB)·e^{iωx}] = A·cos(ωx) + B·sin(ωx)
  return buildComplexParticular(a, b, cosCoef, -sinCoef, 0, omega, false)
}

/** 把右端的各部分分别求出特解，再线性相加 */
function buildParticular(a: number, b: number, model: ForceModel): Particular {
  const empty: Particular = {
    available: false,
    reason: model.supported ? '右端恒等于 0，方程是齐次的' : model.reason,
    parts: [],
    formula: '',
    trial: '',
    typeText: '',
    resonant: false,
  }
  if (!model.supported) return empty
  if (model.isZero) {
    return {
      ...empty,
      available: true,
      reason: '',
      formula: 'y_p = 0',
      trial: '不需要特解',
      typeText: '齐次方程（f ≡ 0）',
    }
  }

  const parts: ParticularPart[] = []
  const polyPart = buildPolynomialParticular(a, b, model.poly)
  if (polyPart) parts.push(polyPart)
  model.exps.forEach((item) => {
    const part = buildExponentialParticular(a, b, item.coef, item.k)
    if (part) parts.push(part)
  })
  model.trigs.forEach((item) => {
    const part = buildTrigParticular(a, b, item.cosCoef, item.sinCoef, item.omega)
    if (part) parts.push(part)
  })
  if (parts.length === 0) return empty

  const labels: string[] = []
  parts.forEach((part) => {
    if (!labels.includes(part.label)) labels.push(part.label)
  })
  const resonant = parts.some((part) => part.resonant)

  return {
    available: true,
    reason: '',
    parts,
    formula: parts.map((part) => part.formula).join(' + '),
    trial: parts.map((part) => part.trial).join(' + '),
    typeText: labels.join(' + '),
    resonant,
  }
}

/* =====================================================
   四、数值兜底：右端形式不认识时的 RK4 积分
   ===================================================== */

/** 数值发散的上限：超过它就认为解已经「爆掉」，曲线截断 */
const BLOWUP_LIMIT = 1e7

interface CurvePoint {
  x: number
  y: number
  v: number
}

/**
 * 对方程组 y′ = v，v′ = f(x) − a·v − b·y 做一步 RK4。
 * 右端只依赖 x，所以直接用 f(x)。
 */
function rk4Step(
  a: number,
  b: number,
  f: XFn,
  x: number,
  y: number,
  v: number,
  h: number
): { y: number; v: number } {
  const k1y = v
  const k1v = f(x) - a * v - b * y
  const k2y = v + (h / 2) * k1v
  const k2v = f(x + h / 2) - a * k2y - b * (y + (h / 2) * k1y)
  const k3y = v + (h / 2) * k2v
  const k3v = f(x + h / 2) - a * k3y - b * (y + (h / 2) * k2y)
  const k4y = v + h * k3v
  const k4v = f(x + h) - a * k4y - b * (y + h * k3y)
  return {
    y: y + (h / 6) * (k1y + 2 * k2y + 2 * k3y + k4y),
    v: v + (h / 6) * (k1v + 2 * k2v + 2 * k3v + k4v),
  }
}

/** 从 (x₀, y₀, v₀) 出发向前后各积分一次，得到一条数值解曲线 */
function integrateNumeric(
  a: number,
  b: number,
  f: XFn,
  x0: number,
  y0: number,
  v0: number,
  xMin: number,
  xMax: number,
  steps: number
): { points: CurvePoint[]; diverged: boolean } {
  const h = (xMax - xMin) / Math.max(40, steps)
  const points: CurvePoint[] = []
  let diverged = false

  const run = (direction: 1 | -1) => {
    let x = x0
    let y = y0
    let v = v0
    for (let i = 0; i <= steps + 4; i += 1) {
      const nextX = x + direction * h
      if (direction > 0 ? nextX > xMax + 1e-9 : nextX < xMin - 1e-9) break
      const next = rk4Step(a, b, f, x, y, v, direction * h)
      if (!Number.isFinite(next.y) || !Number.isFinite(next.v) || Math.abs(next.y) > BLOWUP_LIMIT) {
        diverged = true
        break
      }
      x = nextX
      y = next.y
      v = next.v
      points.push({ x, y, v })
    }
  }

  run(1)
  run(-1)
  points.sort((p, q) => p.x - q.x)
  return { points, diverged }
}

/* =====================================================
   五、预设与初值
   ===================================================== */

interface InitialCondition {
  /** 初值点横坐标 */
  x0: number
  /** 初值 y(x₀) */
  y0: number
  /** 初值斜率 y′(x₀) */
  v0: number
}

interface OdePreset {
  key: string
  name: string
  a: number
  b: number
  f: string
  ics: InitialCondition[]
  desc: string
}

const PRESETS: OdePreset[] = [
  {
    key: 'distinct-real',
    name: '两个不同实根',
    a: 1,
    b: -2,
    f: '1',
    ics: [
      { x0: 0, y0: 1, v0: 0 },
      { x0: 0, y0: 0, v0: 1 },
    ],
    desc: 'Δ = 9 > 0：r = 1 与 r = −2，一支指数增长、一支指数衰减',
  },
  {
    key: 'repeated-root',
    name: '重根（别漏掉 x·e^{rx}）',
    a: 2,
    b: 1,
    f: '0',
    ics: [
      { x0: 0, y0: 1, v0: 0 },
      { x0: 0, y0: 0, v0: 1 },
    ],
    desc: 'Δ = 0：r = −1，通解是 (C₁ + C₂x)e^{−x}，漏掉 x·e^{−x} 是最常见的错误',
  },
  {
    key: 'complex-decay',
    name: '共轭复根 · 衰减振荡',
    a: 2,
    b: 5,
    f: '0',
    ics: [
      { x0: 0, y0: 1, v0: 0 },
      { x0: 0, y0: 0, v0: 1 },
    ],
    desc: 'Δ = −16：α = −1、β = 2，通解 e^{−x}(C₁cos 2x + C₂sin 2x) 是衰减振荡',
  },
  {
    key: 'complex-growth',
    name: '共轭复根 · 振荡增长',
    a: -2,
    b: 5,
    f: '0',
    ics: [
      { x0: 0, y0: 1, v0: 0 },
      { x0: 0, y0: 0, v0: 1 },
    ],
    desc: 'Δ = −16：α = 1、β = 2，通解 e^{x}(C₁cos 2x + C₂sin 2x) 振幅不断增大',
  },
  {
    key: 'resonance-exp',
    name: '非齐次共振（指数）',
    a: -3,
    b: 2,
    f: 'exp(x)',
    ics: [
      { x0: 0, y0: 0, v0: 0 },
      { x0: 0, y0: 1, v0: 0 },
    ],
    desc: 'λ = 1 恰是特征根：特解形式必须乘 x，得 y_p = −x·e^{x}',
  },
  {
    key: 'resonance-trig',
    name: '非齐次共振（三角）',
    a: 0,
    b: 1,
    f: 'cos(x)',
    ics: [
      { x0: 0, y0: 0, v0: 0 },
      { x0: 0, y0: 1, v0: 0 },
    ],
    desc: '±i 恰是特征根：特解形式必须乘 x，得 y_p = (x/2)·sin x',
  },
  {
    key: 'counterexample',
    name: '反例陷阱 · 常数右端遇零根',
    a: 1,
    b: 0,
    f: '1',
    ics: [
      { x0: 0, y0: 0, v0: 0 },
      { x0: 0, y0: 1, v0: 0 },
    ],
    desc: 'b = 0 时常数 1 已是齐次解：取常数试探函数解不出方程，必须改用 x',
  },
  {
    key: 'degenerate',
    name: '退化 · a = b = 0',
    a: 0,
    b: 0,
    f: 'x**2',
    ics: [
      { x0: 0, y0: 0, v0: 0 },
      { x0: 0, y0: 1, v0: 0 },
    ],
    desc: '退化为 y″ = f(x)：特征根 0 是二重根，通解退化成 C₁ + C₂x',
  },
  {
    key: 'poly-forcing',
    name: '多项式右端',
    a: 1,
    b: 1,
    f: 'x**2',
    ics: [
      { x0: 0, y0: 0, v0: 0 },
      { x0: 0, y0: 1, v0: 0 },
    ],
    desc: '待定系数法的标准情形：设 y_p = Ax² + Bx + C 代回比较系数',
  },
  {
    key: 'unsupported',
    name: '不可得 · 无法套用待定系数法',
    a: 1,
    b: 2,
    f: 'x**2*sin(x)',
    ics: [
      { x0: 0, y0: 1, v0: 0 },
      { x0: 0, y0: 0, v0: 1 },
    ],
    desc: '多项式与三角函数的乘积不属于待定系数法能处理的右端：特解不可得，改用数值积分',
  },
]

const DEFAULT_ICS: InitialCondition[] = PRESETS[0].ics
const DEFAULT_ICS_JSON = JSON.stringify(DEFAULT_ICS)

/** 初值列表形状守卫：1~5 条，每条是 {x0, y0, v0} 三个有限数 */
function isInitialConditionList(value: unknown): value is InitialCondition[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 5) return false
  return value.every((item) => {
    if (typeof item !== 'object' || item === null) return false
    const record = item as Record<string, unknown>
    if (Object.keys(record).join(',') !== 'x0,y0,v0') return false
    return (
      typeof record.x0 === 'number' &&
      Number.isFinite(record.x0) &&
      typeof record.y0 === 'number' &&
      Number.isFinite(record.y0) &&
      typeof record.v0 === 'number' &&
      Number.isFinite(record.v0)
    )
  })
}

/** 解曲线用色：按初值顺序循环 */
const CURVE_COLORS = [CINNABAR, INDIGO, PURPLE, AZURITE, GAMBOGE, INK_2]
/** 特解曲线 */
const PARTICULAR_COLOR = MALACHITE

/** 一轮动画时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 7000

/** 「初值变化」动画里初值扫过的幅度 */
const INITIAL_SWEEP = 1

type ViewMode = 'curve' | 'phase'
type AnimationMode = 'scan' | 'initial'

/* =====================================================
   六、组件
   ===================================================== */

/** 系数输入的取值范围 */
const COEF_MIN = -20
const COEF_MAX = 20

/** 初值输入的取值范围 */
const IC_LIMIT = 50

/** 解析解曲线的采样点数 */
const CURVE_POINTS = 420

/** 数值积分的步数 */
const NUMERIC_STEPS = 900

/** 系数钳制：越界或非法一律拉回范围 */
function clampCoefficient(value: number): number {
  if (!Number.isFinite(value)) return 0
  const rounded = Math.round(value * 1000) / 1000
  return Math.min(COEF_MAX, Math.max(COEF_MIN, rounded))
}

/** 初值钳制 */
function clampInitialValue(value: number): number {
  if (!Number.isFinite(value)) return 0
  const rounded = Math.round(value * 1000) / 1000
  return Math.min(IC_LIMIT, Math.max(-IC_LIMIT, rounded))
}

/** 系数项的文字：y″ + y′ − 2·y = f(x) */
function coefficientTerm(value: number, symbol: string): string {
  if (Math.abs(value) < 1e-12) return ''
  const magnitude = Math.abs(value)
  const head = formatCoefficient(magnitude)
  return (value > 0 ? ' + ' : ' − ') + (head === '' ? symbol : head + '·' + symbol)
}

/** 说明栏里对三种根型与通解结构的统一说法 */
const HOMOGENEOUS_GUIDE =
  '通解 = 齐次通解 + 一个特解。齐次通解由特征方程 r² + ar + b = 0 的根决定：' +
  '两个不同实根时 y_h = C₁e^{r₁x} + C₂e^{r₂x}；' +
  '重根 r 时必须补上 x·e^{rx}，写成 (C₁ + C₂x)e^{rx}；' +
  '共轭复根 α ± iβ 时写成 e^{αx}(C₁cos βx + C₂sin βx)。' +
  '非齐次方程用待定系数法求特解 y_p：若试探函数与齐次解重复（共振），试探函数必须乘上 x 的适当幂次。'

/** 常见错误清单 */
const COMMON_MISTAKES = [
  '1. 重根只写 C·e^{rx}，漏掉 x·e^{rx}：两个线性无关的解只差常数倍，解空间不满秩，初值条件不一定能定出解。',
  '2. 共轭复根写成 C₁e^{(α+iβ)x} + C₂e^{(α−iβ)x}：结果不错，但实数解的标准写法是 e^{αx}(C₁cos βx + C₂sin βx)。',
  '3. 非齐次方程直接照抄齐次通解：漏掉特解 y_p，代回原方程不成立。',
  '4. 共振时不乘 x：试探函数与齐次解重复，代回方程恒等于零，系数解不出来。',
]

/** 分位数：默认视野用它框住「关心区域」，不被指数增长的一端撑开 */
function percentile(sorted: number[], ratio: number): number {
  if (sorted.length === 0) return 0
  const position = (sorted.length - 1) * ratio
  const low = Math.floor(position)
  const high = Math.ceil(position)
  if (low === high) return sorted[low]
  return sorted[low] + (sorted[high] - sorted[low]) * (position - low)
}

/** 一条解曲线 */
interface SolutionCurve {
  ic: InitialCondition
  points: CurvePoint[]
  c1: number | null
  c2: number | null
  /** 是否退化成数值积分 */
  numeric: boolean
  diverged: boolean
  /** 解析解可以直接求值；数值解只能用采样点 */
  evaluate: ((x: number) => { y: number; v: number }) | null
}

/** 用初值解出齐次解的两个常数 C₁、C₂（Wronskian 行列式） */
function solveConstants(
  homogeneous: Homogeneous,
  ic: InitialCondition,
  particularValue: number,
  particularDerivative: number
): { c1: number; c2: number } | null {
  const det =
    homogeneous.y1(ic.x0) * homogeneous.y2p(ic.x0) - homogeneous.y2(ic.x0) * homogeneous.y1p(ic.x0)
  if (!Number.isFinite(det) || Math.abs(det) < 1e-12) return null
  const rhs1 = ic.y0 - particularValue
  const rhs2 = ic.v0 - particularDerivative
  const c1 = (rhs1 * homogeneous.y2p(ic.x0) - homogeneous.y2(ic.x0) * rhs2) / det
  const c2 = (homogeneous.y1(ic.x0) * rhs2 - rhs1 * homogeneous.y1p(ic.x0)) / det
  if (!Number.isFinite(c1) || !Number.isFinite(c2)) return null
  return { c1, c2 }
}

/** 在曲线上取某个 x 处的值；解析解直接求值，数值解取最近的采样点 */
function sampleAt(curve: SolutionCurve, x: number): { y: number | null; v: number | null } {
  if (curve.evaluate) {
    const result = curve.evaluate(x)
    if (!Number.isFinite(result.y)) return { y: null, v: null }
    return { y: result.y, v: Number.isFinite(result.v) ? result.v : null }
  }
  if (curve.points.length === 0) return { y: null, v: null }
  let best = curve.points[0]
  let bestDistance = Math.abs(best.x - x)
  for (const point of curve.points) {
    const distance = Math.abs(point.x - x)
    if (distance < bestDistance) {
      best = point
      bestDistance = distance
    }
  }
  return { y: best.y, v: best.v }
}

export default function SecondOrderOde() {
  // 分享状态：只编码决定图形的关键量（系数、右端、初值、视图），
  // 动画进度、播放状态、缩放与悬停都不进链接。
  const { initial: shared, publish: publishShare } = useShareState({
    a: PRESETS[0].a,
    b: PRESETS[0].b,
    f: PRESETS[0].f,
    ics: DEFAULT_ICS_JSON,
    mode: 'curve',
  })

  const [a, setA] = useState(() => clampCoefficient(shared.a))
  const [b, setB] = useState(() => clampCoefficient(shared.b))
  const [fText, setFText] = useState(() => (shared.f.trim() === '' ? PRESETS[0].f : shared.f))
  const [ics, setIcs] = useState<InitialCondition[]>(() =>
    parseJsonParam(shared.ics, DEFAULT_ICS, isInitialConditionList)
  )
  const [viewMode, setViewMode] = useState<ViewMode>(() =>
    shared.mode === 'phase' ? 'phase' : 'curve'
  )
  const [activeIndex, setActiveIndex] = useState(0)
  const [animationMode, setAnimationMode] = useState<AnimationMode>('scan')
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 动画：进度默认铺满（1），按播放才从头演示
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(1)
  const progressRef = useRef(1)
  const [animationSpeed, setAnimationSpeed] = useState(1)

  const homogeneous = useMemo(() => analyzeHomogeneous(a, b), [a, b])

  // 右端表达式：编译失败时回退到默认右端，并在界面上给出提示
  const force = useMemo(() => {
    try {
      return { ok: true, fn: compileExpression(fText), error: '' }
    } catch (error) {
      return {
        ok: false,
        fn: (_x: number) => 1,
        error: error instanceof ExprError ? error.message : '右端表达式无法解析',
      }
    }
  }, [fText])

  const effectiveF = force.ok ? fText.trim() : '1'
  const model = useMemo(() => parseForceModel(effectiveF), [effectiveF])
  const particular = useMemo(() => buildParticular(a, b, model), [a, b, model])

  const particularValue = useMemo(() => {
    if (!particular.available) return null
    const parts = particular.parts
    return (x: number) => parts.reduce((sum, part) => sum + part.value(x), 0)
  }, [particular])

  const particularDerivative = useMemo(() => {
    if (!particular.available) return null
    const parts = particular.parts
    return (x: number) => parts.reduce((sum, part) => sum + part.derivative(x), 0)
  }, [particular])

  const equationText =
    'y″' +
    coefficientTerm(a, 'y′') +
    coefficientTerm(b, 'y') +
    ' = ' +
    (effectiveF === '' ? '0' : effectiveF)

  // 计算区间：以初值点为锚点，指数增长的一端按 e 的量级截断
  const domain = useMemo(() => {
    const anchor = ics.length > 0 ? Math.min(...ics.map((ic) => ic.x0)) : 0
    const growthRight = Math.max(homogeneous.maxReal, 0)
    const growthLeft = Math.max(-homogeneous.minReal, 0)
    let xMin = anchor - 2.5
    let xMax = anchor + 5
    if (homogeneous.type === 'complex') {
      const period = (2 * Math.PI) / Math.max(homogeneous.beta, 1e-6)
      xMax = Math.max(xMax, anchor + Math.min(period * 2.2, 24))
    }
    if (growthLeft > 0.05) xMin = Math.max(xMin, anchor - Math.log(1e3) / growthLeft)
    if (growthRight > 0.05) xMax = Math.min(xMax, anchor + Math.log(1e3) / growthRight)
    if (xMax - xMin < 1.5) {
      const middle = (xMin + xMax) / 2
      xMin = middle - 0.75
      xMax = middle + 0.75
    }
    return { xMin, xMax }
  }, [homogeneous, ics])

  // 解曲线：可识别右端走解析解，否则退回 RK4 数值积分
  const solutions = useMemo<SolutionCurve[]>(() => {
    const result: SolutionCurve[] = []
    for (let index = 0; index < ics.length; index += 1) {
      const base = ics[index]
      const swept =
        index === activeIndex && animationMode === 'initial'
          ? base.y0 - INITIAL_SWEEP * (1 - progress)
          : base.y0
      const ic: InitialCondition = { x0: base.x0, y0: swept, v0: base.v0 }
      if (particular.available) {
        const yp = particularValue ?? (() => 0)
        const ypp = particularDerivative ?? (() => 0)
        const constants = solveConstants(homogeneous, ic, yp(ic.x0), ypp(ic.x0))
        if (!constants) {
          result.push({
            ic,
            points: [],
            c1: null,
            c2: null,
            numeric: false,
            diverged: true,
            evaluate: null,
          })
          continue
        }
        const { c1, c2 } = constants
        const points: CurvePoint[] = []
        let diverged = false
        for (let i = 0; i < CURVE_POINTS; i += 1) {
          const x = domain.xMin + (i / (CURVE_POINTS - 1)) * (domain.xMax - domain.xMin)
          const y = c1 * homogeneous.y1(x) + c2 * homogeneous.y2(x) + yp(x)
          const v = c1 * homogeneous.y1p(x) + c2 * homogeneous.y2p(x) + ypp(x)
          if (!Number.isFinite(y) || !Number.isFinite(v) || Math.abs(y) > BLOWUP_LIMIT) {
            diverged = true
            break
          }
          points.push({ x, y, v })
        }
        result.push({
          ic,
          points,
          c1,
          c2,
          numeric: false,
          diverged,
          evaluate: (x: number) => ({
            y: c1 * homogeneous.y1(x) + c2 * homogeneous.y2(x) + yp(x),
            v: c1 * homogeneous.y1p(x) + c2 * homogeneous.y2p(x) + ypp(x),
          }),
        })
      } else {
        const numeric = integrateNumeric(
          a,
          b,
          force.fn,
          ic.x0,
          ic.y0,
          ic.v0,
          domain.xMin,
          domain.xMax,
          NUMERIC_STEPS
        )
        result.push({
          ic,
          points: numeric.points,
          c1: null,
          c2: null,
          numeric: true,
          diverged: numeric.diverged,
          evaluate: null,
        })
      }
    }
    return result
  }, [
    a,
    b,
    ics,
    activeIndex,
    animationMode,
    progress,
    homogeneous,
    particular,
    particularValue,
    particularDerivative,
    force.fn,
    domain,
  ])

  const activeCurve = solutions[activeIndex] ?? null

  // 动画扫描位置：沿 x 推进时随进度移动；初值变化时固定在区间末端
  const frontX =
    animationMode === 'scan' ? domain.xMin + progress * (domain.xMax - domain.xMin) : domain.xMax
  const frontSample = activeCurve ? sampleAt(activeCurve, frontX) : { y: null, v: null }

  // 默认视野：只框住关心区域，用分位数挡掉指数增长的一端
  const defaultView = useMemo(() => {
    const ys: number[] = []
    const vs: number[] = []
    for (const curve of solutions) {
      for (const point of curve.points) {
        if (Number.isFinite(point.y)) ys.push(point.y)
        if (Number.isFinite(point.v)) vs.push(point.v)
      }
    }
    const rangeOf = (values: number[]): [number, number] => {
      if (values.length === 0) return [-1, 1]
      const sorted = values.slice().sort((left, right) => left - right)
      let low = percentile(sorted, 0.08)
      let high = percentile(sorted, 0.92)
      let span = high - low
      if (!(span > 0)) {
        low = Math.min(low, 0)
        high = Math.max(high, 0)
        span = high - low
      }
      if (!(span > 0)) {
        low = -1
        high = 1
        span = 2
      }
      const pad = span * 0.18
      return [low - pad, high + pad]
    }
    if (viewMode === 'phase') {
      return { x: rangeOf(ys), y: rangeOf(vs) }
    }
    return { x: [domain.xMin, domain.xMax] as [number, number], y: rangeOf(ys) }
  }, [solutions, viewMode, domain])

  // 参数变化时回到自动定标，并把动画进度铺满
  useEffect(() => {
    setViewRange(null)
    progressRef.current = 1
    setProgress(1)
    setIsPlaying(false)
  }, [a, b, fText, ics, animationMode])

  // 参数写进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      a,
      b,
      f: fText,
      ics: JSON.stringify(ics),
      mode: viewMode,
    })
  }, [a, b, fText, ics, viewMode, publishShare])

  // 动画：requestAnimationFrame 驱动 progress 从 0 走到 1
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
    setIsPlaying((previous) => !previous)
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

  const updateIc = (index: number, patch: Partial<InitialCondition>) => {
    setIcs((previous) =>
      previous.map((item, i) =>
        i === index ? { x0: item.x0, y0: item.y0, v0: item.v0, ...patch } : item
      )
    )
  }

  const removeIc = (index: number) => {
    setIcs((previous) => previous.filter((_item, i) => i !== index))
    // 删掉一组初值后，当前初值的下标要跟着收进来
    setActiveIndex((previous) => Math.max(0, Math.min(previous, ics.length - 2)))
  }

  const addIc = () => {
    setIcs((previous) => (previous.length >= 5 ? previous : [...previous, { x0: 0, y0: 0, v0: 1 }]))
  }

  const applyPreset = (preset: OdePreset) => {
    setA(clampCoefficient(preset.a))
    setB(clampCoefficient(preset.b))
    setFText(preset.f)
    setIcs(preset.ics.map((item) => ({ x0: item.x0, y0: item.y0, v0: item.v0 })))
    setActiveIndex(0)
  }

  const activePresetKey = useMemo(() => {
    const current = JSON.stringify(ics)
    const preset = PRESETS.find(
      (item) =>
        item.a === a && item.b === b && item.f === fText && JSON.stringify(item.ics) === current
    )
    return preset ? preset.key : ''
  }, [a, b, fText, ics])

  /* ---------- 图表数据 ---------- */

  const plotData: Data[] = []
  const annotations: Array<Partial<Annotations>> = []
  const shapes: Array<Partial<Shape>> = []

  if (viewMode === 'phase') {
    // 相图：横轴 y，纵轴 y′
    shapes.push({
      type: 'line',
      xref: 'x',
      yref: 'y',
      x0: defaultView.x[0],
      x1: defaultView.x[1],
      y0: 0,
      y1: 0,
      line: { color: INK_3, width: 1, dash: 'dot' },
    })
    shapes.push({
      type: 'line',
      xref: 'x',
      yref: 'y',
      x0: 0,
      x1: 0,
      y0: defaultView.y[0],
      y1: defaultView.y[1],
      line: { color: INK_3, width: 1, dash: 'dot' },
    })
    solutions.forEach((curve, index) => {
      const color = CURVE_COLORS[index % CURVE_COLORS.length]
      const active = index === activeIndex
      plotData.push({
        x: curve.points.map((point) => point.y),
        y: curve.points.map((point) => point.v),
        type: 'scatter',
        mode: 'lines+markers',
        name: '相轨迹 ' + (index + 1),
        line: { color, width: active ? 2.2 : 1.3, dash: active ? 'solid' : 'dot' },
        marker: { color, size: 3 },
        opacity: active ? 1 : 0.5,
        hoverinfo: 'x+y',
        showlegend: false,
      })
      plotData.push({
        x: [curve.ic.y0],
        y: [curve.ic.v0],
        type: 'scatter',
        mode: 'markers',
        name: '初值点 ' + (index + 1),
        marker: { color, size: active ? 12 : 8, symbol: 'circle' },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    })
    if (model.isZero) {
      plotData.push({
        x: [0],
        y: [0],
        type: 'scatter',
        mode: 'markers',
        name: '平衡点',
        marker: { color: INK, size: 10, symbol: 'x' },
        hoverinfo: 'skip',
        showlegend: false,
      })
      annotations.push({
        ...labelStyle(INK_2),
        x: 0,
        y: 0,
        xanchor: 'left',
        yanchor: 'bottom',
        text: '平衡点 (0, 0)',
      })
    }
  } else {
    // 解曲线：先画特解，再画各组初值对应的解
    if (particular.available && !model.isZero && particularValue) {
      const xs: number[] = []
      const ys: number[] = []
      for (let i = 0; i < CURVE_POINTS; i += 1) {
        const x = domain.xMin + (i / (CURVE_POINTS - 1)) * (domain.xMax - domain.xMin)
        const y = particularValue(x)
        if (!Number.isFinite(y)) break
        xs.push(x)
        ys.push(y)
      }
      plotData.push({
        x: xs,
        y: ys,
        type: 'scatter',
        mode: 'lines',
        name: '特解 y_p',
        line: { color: PARTICULAR_COLOR, width: 1.6, dash: 'dot' },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }
    solutions.forEach((curve, index) => {
      const color = CURVE_COLORS[index % CURVE_COLORS.length]
      const active = index === activeIndex
      plotData.push({
        x: curve.points.map((point) => point.x),
        y: curve.points.map((point) => point.y),
        type: 'scatter',
        mode: 'lines',
        name: '解 ' + (index + 1),
        line: { color, width: active ? 2.4 : 1.4, dash: active ? 'solid' : 'dot' },
        opacity: active ? 1 : 0.55,
        hoverinfo: 'x+y',
        showlegend: false,
      })
      plotData.push({
        x: [curve.ic.x0],
        y: [curve.ic.y0],
        type: 'scatter',
        mode: 'markers',
        name: '初值点 ' + (index + 1),
        marker: { color, size: active ? 12 : 8, symbol: 'circle' },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    })
    if (activeCurve) {
      annotations.push({
        ...labelStyle(AZURITE),
        x: activeCurve.ic.x0,
        y: activeCurve.ic.y0,
        xanchor: 'left',
        yanchor: 'bottom',
        text: '初值 (' + fmt(activeCurve.ic.x0, 3) + ', ' + fmt(activeCurve.ic.y0, 3) + ')',
      })
    }
    if (animationMode === 'scan' && frontSample.y !== null) {
      shapes.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: frontX,
        x1: frontX,
        y0: 0,
        y1: 1,
        line: { color: GAMBOGE, width: 1.5, dash: 'dot' },
      })
      plotData.push({
        x: [frontX],
        y: [frontSample.y],
        type: 'scatter',
        mode: 'markers',
        name: '扫描点',
        marker: { color: GAMBOGE, size: 11, symbol: 'circle' },
        hoverinfo: 'x+y',
        showlegend: false,
      })
      annotations.push({
        ...labelStyle(INK),
        x: frontX,
        y: frontSample.y,
        xanchor: 'left',
        yanchor: 'bottom',
        text: 'x = ' + fmt(frontX, 3),
      })
    }
  }

  const layout = {
    uirevision: 'second-order-ode-' + viewMode,
    xaxis: axisWithView(
      {
        title: { text: viewMode === 'phase' ? 'y' : 'x' },
        zeroline: viewMode === 'phase',
        showspikes: false,
      },
      viewRange?.x ?? defaultView.x
    ),
    yaxis: axisWithView(
      {
        title: { text: viewMode === 'phase' ? 'y′' : 'y' },
        zeroline: true,
        showspikes: false,
      },
      viewRange?.y ?? defaultView.y
    ),
    showlegend: false,
    hovermode: 'closest' as const,
    dragmode: 'pan' as const,
    autosize: true,
    annotations,
    shapes,
    margin: { t: 28, r: 28, b: 52, l: 64 },
  }

  /* ---------- 读数条 ---------- */

  const particularCell = particular.available
    ? particular.resonant
      ? '特解 ' + particular.typeText + ' · 共振（试探函数须乘 x 的幂次）'
      : '特解 ' + particular.typeText + ' · 不共振'
    : '特解 不可得'

  const statusText = !force.ok
    ? '右端表达式无效：' + force.error + '，已回退到 f(x) ≡ 1'
    : !particular.available
      ? '右端无法套用待定系数法：特解不可得，解曲线改用 RK4 数值积分'
      : particular.resonant
        ? '右端与齐次解共振：特解的试探函数必须乘上 x 的适当幂次'
        : '通解 = 齐次通解 + 一个特解；当前曲线由初值唯一确定'

  const statusVariant =
    !force.ok || !particular.available || particular.resonant ? 'warning' : 'success'

  const rootCheck =
    homogeneous.type === 'complex'
      ? '复根：χ(α ± iβ) = 0（实系数下没有实根）'
      : 'χ(r₁) = ' +
        fmt(characteristic(a, b, homogeneous.r1), 6) +
        '，χ(r₂) = ' +
        fmt(characteristic(a, b, homogeneous.r2), 6)

  const readout = (
    <div className="viz-readout" aria-label="当前方程的实时读数">
      <div className="viz-readout-head">
        <span className="viz-readout-title">二阶常系数线性方程</span>
        <span className="viz-readout-formula">{equationText}</span>
      </div>
      <span className="viz-readout-side" style={{ color: AZURITE }}>
        Δ = {fmt(homogeneous.delta, 4)} · {homogeneous.typeText}
      </span>
      <span className="viz-readout-cell">特征根 {homogeneous.rootsText}</span>
      <span className="viz-readout-cell">齐次通解 {homogeneous.formula}</span>
      <span
        className={
          'viz-readout-cell ' + (particular.available && !particular.resonant ? 'ok' : 'bad')
        }
      >
        {particularCell}
      </span>
      <span className="viz-readout-cell">
        当前初值 x₀ = {fmt(activeCurve ? activeCurve.ic.x0 : 0, 3)}，y₀ ={' '}
        {fmt(activeCurve ? activeCurve.ic.y0 : 0, 3)}，v₀ ={' '}
        {fmt(activeCurve ? activeCurve.ic.v0 : 0, 3)}
      </span>
      <span className={'viz-readout-cell ' + (frontSample.y === null ? 'bad' : 'ok')}>
        {frontSample.y === null
          ? '末端值不可得'
          : '末端 x = ' +
            fmt(frontX, 3) +
            '：y = ' +
            fmt(frontSample.y, 4) +
            '，y′ = ' +
            fmt(frontSample.v, 4)}
      </span>
    </div>
  )

  return (
    <div className="experiment-page">
      <PageHeader
        title="二阶常系数线性微分方程"
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '二阶常系数线性微分方程' },
        ]}
      />
      <p className="experiment-lead">
        方程 y″ + a·y′ + b·y = f(x) 的解法只有两步：先用特征方程 r² + ar + b = 0
        写出齐次通解，再用待定系数法补上一个特解。改变 a、b 会切换特征根的类型（两个不同实根 / 重根
        / 共轭复根），改变右端 f(x) 会引出共振——这时候试探函数必须乘上 x 的适当幂次。
        下面的曲线由初值唯一确定，动画演示解曲线怎样随 x 推进、随初值变化而移动。
      </p>

      <VisualizationWorkspace
        visualizationTitle="二阶常系数线性微分方程的解"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="调整系数、右端与初值"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                >
                  {isPlaying ? '暂停' : '播放动画'}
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
                  <label>动画进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(event) => seek(parseFloat(event.target.value))}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <div className="form-section-title">方程</div>
              <div className="form-group">
                <label>系数 a（y′ 的系数）</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min={COEF_MIN}
                    max={COEF_MAX}
                    step="0.1"
                    value={a}
                    onChange={(event) => setA(clampCoefficient(parseFloat(event.target.value)))}
                  />
                  <span className="slider-value">{fmt(a, 4)}</span>
                </div>
              </div>
              <div className="form-group">
                <label>系数 b（y 的系数）</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min={COEF_MIN}
                    max={COEF_MAX}
                    step="0.1"
                    value={b}
                    onChange={(event) => setB(clampCoefficient(parseFloat(event.target.value)))}
                  />
                  <span className="slider-value">{fmt(b, 4)}</span>
                </div>
              </div>
              <div className="form-group">
                <label>右端 f(x)</label>
                <input
                  type="text"
                  value={fText}
                  onChange={(event) => setFText(event.target.value)}
                  placeholder="例如: 1, x**2, exp(x), cos(2*x)"
                />
              </div>
              <div className="form-group">
                <label>当前方程</label>
                <p className="info-text">{equationText}</p>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">视图与动画</div>
              <div className="preset-chips">
                <button
                  className={
                    'btn btn-secondary btn-sm ' + (viewMode === 'curve' ? 'btn-active' : '')
                  }
                  onClick={() => setViewMode('curve')}
                >
                  解曲线 y(x)
                </button>
                <button
                  className={
                    'btn btn-secondary btn-sm ' + (viewMode === 'phase' ? 'btn-active' : '')
                  }
                  onClick={() => setViewMode('phase')}
                >
                  相图 (y, y′)
                </button>
              </div>
              <div className="preset-chips" style={{ marginTop: 'var(--space-2)' }}>
                <button
                  className={
                    'btn btn-secondary btn-sm ' + (animationMode === 'scan' ? 'btn-active' : '')
                  }
                  onClick={() => setAnimationMode('scan')}
                  title="让初值点沿 x 推进，观察解曲线上的点怎样移动"
                >
                  初值点沿 x 推进
                </button>
                <button
                  className={
                    'btn btn-secondary btn-sm ' + (animationMode === 'initial' ? 'btn-active' : '')
                  }
                  onClick={() => setAnimationMode('initial')}
                  title="改变初值 y(x₀)，观察整条解曲线怎样上下移动"
                >
                  初值变化
                </button>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">初值（1~5 组）</div>
              <div className="ic-row" style={{ gridTemplateColumns: 'repeat(3, 1fr) auto' }}>
                <span>x₀</span>
                <span>y₀</span>
                <span>v₀</span>
                <span />
              </div>
              {ics.map((ic, index) => (
                <div
                  className="ic-row"
                  key={index}
                  style={{ gridTemplateColumns: 'repeat(3, 1fr) auto' }}
                >
                  <input
                    type="number"
                    step="0.1"
                    value={ic.x0}
                    title="初值点的横坐标 x₀"
                    onChange={(event) =>
                      updateIc(index, {
                        x0: clampInitialValue(parseFloat(event.target.value)),
                      })
                    }
                  />
                  <input
                    type="number"
                    step="0.1"
                    value={ic.y0}
                    title="初值 y(x₀)"
                    onChange={(event) =>
                      updateIc(index, {
                        y0: clampInitialValue(parseFloat(event.target.value)),
                      })
                    }
                  />
                  <input
                    type="number"
                    step="0.1"
                    value={ic.v0}
                    title="初值 y′(x₀)"
                    onChange={(event) =>
                      updateIc(index, {
                        v0: clampInitialValue(parseFloat(event.target.value)),
                      })
                    }
                  />
                  <button
                    type="button"
                    onClick={() => removeIc(index)}
                    disabled={ics.length <= 1}
                    title="删除这组初值"
                  >
                    ×
                  </button>
                </div>
              ))}
              <div className="preset-chips" style={{ marginTop: 'var(--space-2)' }}>
                {ics.map((_ic, index) => (
                  <button
                    key={index}
                    className={
                      'btn btn-ghost btn-sm ' + (index === activeIndex ? 'btn-active' : '')
                    }
                    onClick={() => setActiveIndex(index)}
                    title="设为当前初值"
                  >
                    第 {index + 1} 组
                  </button>
                ))}
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={addIc}
                  disabled={ics.length >= 5}
                >
                  添加一组
                </button>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">预设示例</div>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    className={
                      'limit-example-chip ' + (activePresetKey === preset.key ? 'active' : '')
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
          <>
            {force.error && (
              <ErrorState message={'右端表达式无效：' + force.error + '（已回退到 f(x) ≡ 1）'} />
            )}
            <VisualizationCard
              title="解曲线与读数"
              subtitle={
                equationText +
                ' ｜ ' +
                homogeneous.typeText +
                ' ｜ ' +
                (particular.available
                  ? particular.resonant
                    ? '共振，试探函数乘 x'
                    : '不共振'
                  : '特解不可得，改用数值积分')
              }
              rightAction={
                <div className="limit-status-badge-wrapper">
                  <span className={'limit-status-badge ' + statusVariant}>{statusText}</span>
                </div>
              }
            >
              <div className="viz-stage">
                {readout}
                <div className="visualization-plot-wrapper">
                  <Plot
                    data={plotData}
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
          </>
        }
        infoPanels={
          <>
            <CollapsibleSection title="核心公式" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>方程</span>
                  <span>{equationText}</span>
                </div>
                <div className="info-item">
                  <span>特征方程</span>
                  <span>
                    r² + {fmt(a, 4)}r + {fmt(b, 4)} = 0
                  </span>
                </div>
                <div className="info-item">
                  <span>判别式 Δ</span>
                  <span>
                    {fmt(homogeneous.delta, 6)}（{homogeneous.typeText}）
                  </span>
                </div>
                <div className="info-item">
                  <span>齐次通解</span>
                  <span>y_h = {homogeneous.formula}</span>
                </div>
                <div className="info-item">
                  <span>特解</span>
                  <span>
                    {particular.available ? particular.formula : '不可得：' + particular.reason}
                  </span>
                </div>
                <div className="info-item">
                  <span>通解</span>
                  <span>y = C₁y₁ + C₂y₂ + y_p</span>
                </div>
              </div>
              <p className="viz-note">{HOMOGENEOUS_GUIDE}</p>
            </CollapsibleSection>

            <CollapsibleSection title="当前初值下的解" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>初值</span>
                  <span>
                    x₀ = {fmt(activeCurve ? activeCurve.ic.x0 : 0, 4)}，y₀ ={' '}
                    {fmt(activeCurve ? activeCurve.ic.y0 : 0, 4)}，v₀ ={' '}
                    {fmt(activeCurve ? activeCurve.ic.v0 : 0, 4)}
                  </span>
                </div>
                <div className="info-item">
                  <span>C₁</span>
                  <span>
                    {activeCurve && activeCurve.c1 !== null ? fmt(activeCurve.c1, 6) : '不可得'}
                  </span>
                </div>
                <div className="info-item">
                  <span>C₂</span>
                  <span>
                    {activeCurve && activeCurve.c2 !== null ? fmt(activeCurve.c2, 6) : '不可得'}
                  </span>
                </div>
                <div className="info-item">
                  <span>解法</span>
                  <span>
                    {activeCurve && activeCurve.numeric
                      ? 'RK4 数值积分（特解不可得）'
                      : '解析解：齐次通解 + 特解'}
                  </span>
                </div>
                <div className="info-item">
                  <span>特征方程自检</span>
                  <span>{rootCheck}</span>
                </div>
                <div className="info-item">
                  <span>末端值</span>
                  <span>
                    {frontSample.y === null
                      ? '不可得'
                      : 'x = ' +
                        fmt(frontX, 4) +
                        '：y = ' +
                        fmt(frontSample.y, 6) +
                        '，y′ = ' +
                        fmt(frontSample.v, 6)}
                  </span>
                </div>
              </div>
              {particular.resonant && (
                <p className="viz-note">
                  当前的右端与齐次解共振：试探函数应取 {particular.trial}
                  ——与齐次解重复的部分必须乘上 x 的适当幂次，否则代回方程恒等于零、系数解不出来。
                </p>
              )}
              {!particular.available && (
                <p className="viz-note">
                  当前的右端形式无法套用待定系数法（{particular.reason}），
                  所以特解一栏显示「不可得」；曲线改由页面内的 RK4 数值积分给出，
                  数值解只保证在初值点取到给定初值。
                </p>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                <span style={{ color: CURVE_COLORS[0] }}>—</span> 第 1 组初值对应的解曲线
                （当前初值用加粗实线，其余用淡虚线）
                <br />
                <span style={{ color: CURVE_COLORS[1] }}>—</span> 第 2
                组初值对应的解曲线；后面的几组依次换色
                <br />
                <span style={{ color: PARTICULAR_COLOR }}>┄</span> 特解 y_p：非齐次部分的贡献，通解
                = 齐次通解 + y_p
                <br />
                <span style={{ color: GAMBOGE }}>┆●</span> 动画扫描位置：初值点沿 x
                推进时，解曲线上的点随之移动
                <br />
                <span style={{ color: INK_3 }}>┄</span> 相图里的 y = 0 与 y′ = 0 参考线
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="常见错误" defaultExpanded={false} variant="warning">
              <p className="info-text">
                {COMMON_MISTAKES.map((item, index) => (
                  <span key={item}>
                    {item}
                    {index < COMMON_MISTAKES.length - 1 ? <br /> : null}
                  </span>
                ))}
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
