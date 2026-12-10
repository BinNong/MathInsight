import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Annotations, Layout, PlotData, Shape } from 'plotly.js'
import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import TabBar from '../components/TabBar'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import { AZURITE, CINNABAR, GAMBOGE, INDIGO, INK_3, MALACHITE, PURPLE } from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'

/**
 * 函数与初等函数。
 *
 * 全部数值计算都在页面内完成，不请求后端：
 * - 表达式由本页的 compileExpression 解析（白名单 + Function 构造），非法输入回退默认；
 * - 定义域、值域、奇偶性、单调性、周期性全部由数值采样判定，阈值写在常量里并显示在说明栏；
 * - 绘图按「极大可定义区间」分段，间断点处断开，不会连成一条竖线；
 * - 扫描动画用 requestAnimationFrame 驱动，滑块可随时拖动。
 *
 * 术语：定义域＝函数有定义的点集；值域＝函数值的上下界；
 * 奇偶性＝要求定义域关于原点对称后比较 f(x) 与 f(−x)、−f(x)；
 * 单调性＝中心差分数值导数的符号分段；周期性＝区间内存在位移 T 使 f(x + T) ≈ f(x)。
 */

/* 一、表达式解析：白名单 + 隐式乘法拦截 */

type XFn = (x: number) => number

/** 允许使用的函数名与实现；它们作为参数注入 Function 的作用域 */
const ALLOWED_FUNCTIONS: Record<string, (...args: number[]) => number> = {
  sin: Math.sin,
  cos: Math.cos,
  tan: Math.tan,
  exp: Math.exp,
  ln: Math.log,
  sqrt: Math.sqrt,
  abs: Math.abs,
}

/** 允许使用的常数 */
const ALLOWED_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
}

/** 允许出现的标识符：自变量 x、函数名与常数名 */
const ALLOWED_NAMES = new Set<string>([
  'x',
  ...Object.keys(ALLOWED_FUNCTIONS),
  ...Object.keys(ALLOWED_CONSTANTS),
])

const MAX_EXPR_LENGTH = 120

/** 表达式错误：消息直接展示给用户 */
class ExprError extends Error {}

type TokenKind = 'num' | 'name' | 'op' | 'lparen' | 'rparen'

interface Token {
  kind: TokenKind
  text: string
}

function isDigit(ch: string): boolean {
  return ch >= '0' && ch <= '9'
}

function isLetter(ch: string): boolean {
  return (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') || ch === '_'
}

/**
 * 词法分析：把表达式拆成数字、标识符、运算符与括号。
 *
 * 数字支持小数与科学计数法（2e3）；指数部分只有在 e 后面真的跟着数字时才吃掉，
 * 这样「2e」会被还原成数字 2 与常数 e，从而被隐式乘法检查拦下。
 */
function tokenize(source: string): Token[] {
  const tokens: Token[] = []
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === ' ' || ch === '\t' || ch === '\n') {
      i += 1
      continue
    }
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
          while (j < source.length && isDigit(source[j])) j += 1
          i = j
        }
      }
      tokens.push({ kind: 'num', text: source.slice(start, i) })
      continue
    }
    if (isLetter(ch)) {
      const start = i
      while (
        i < source.length &&
        (isLetter(source[i]) || isDigit(source[i]) || source[i] === '_')
      ) {
        i += 1
      }
      tokens.push({ kind: 'name', text: source.slice(start, i) })
      continue
    }
    if (ch === '(') {
      tokens.push({ kind: 'lparen', text: ch })
      i += 1
      continue
    }
    if (ch === ')') {
      tokens.push({ kind: 'rparen', text: ch })
      i += 1
      continue
    }
    if ('+-*/^%'.includes(ch)) {
      tokens.push({ kind: 'op', text: ch })
      i += 1
      continue
    }
    throw new ExprError(`表达式含有不允许的字符「${ch}」`)
  }
  return tokens
}

/**
 * 隐式乘法拦截。
 *
 * 「2x」「2(x+1)」「(x+1)(x-1)」这类写法在教材里常见，但解析规则含糊
 * （2x 到底是 2·x 还是别的），本页一律要求写成 2*x，给出明确的中文提示。
 */
function rejectImplicitMultiplication(tokens: Token[]): void {
  for (let i = 0; i < tokens.length - 1; i += 1) {
    const cur = tokens[i]
    const next = tokens[i + 1]
    const endsWithValue = cur.kind === 'num' || cur.kind === 'rparen'
    const startsWithValue = next.kind === 'name' || next.kind === 'num' || next.kind === 'lparen'
    if (!endsWithValue || !startsWithValue) continue

    const left = cur.text
    const right = next.text
    let advice: string
    if (cur.kind === 'num' && next.kind === 'name') {
      advice = `请写成 ${left}*${right}`
    } else if (cur.kind === 'num' && next.kind === 'lparen') {
      advice = `请写成 ${left}*(...)`
    } else if (cur.kind === 'rparen' && next.kind === 'name') {
      advice = `请写成 (...)*${right}`
    } else {
      advice = '请写成 (...)*(...)'
    }
    throw new ExprError(`不支持隐式乘法「${left}${right}」：${advice}`)
  }
}

/** 函数调用的接收者必须是白名单里的函数名 */
function checkCallTargets(tokens: Token[]): void {
  for (let i = 0; i < tokens.length - 1; i += 1) {
    if (tokens[i].kind !== 'name' || tokens[i + 1].kind !== 'lparen') continue
    const name = tokens[i].text
    if (!Object.prototype.hasOwnProperty.call(ALLOWED_FUNCTIONS, name)) {
      throw new ExprError(`未知函数「${name}」：本页只支持 sin、cos、tan、exp、ln、sqrt、abs`)
    }
  }
}

/**
 * 由词法单元重建表达式正文。
 *
 * 用空格分隔各个单元，既避免「2x」这类相邻写法被 JavaScript 误解，
 * 也让「-x」「2*-3」这类一元负号保持合法。
 */
function buildBody(tokens: Token[]): string {
  const parts: string[] = []
  tokens.forEach((token) => {
    parts.push(token.kind === 'op' && token.text === '^' ? '**' : token.text)
  })
  return parts.join(' ')
}

/**
 * 把表达式编译成单变量函数 f(x)。
 *
 * 安全做法：先做字符与标识符白名单检查，再用 Function 构造只带白名单参数的函数体，
 * 运行时异常一律转成 NaN（表示「该点无定义」），不往外抛。
 */
function compileExpression(source: string): XFn {
  const text = source.trim()
  if (!text) throw new ExprError('表达式不能为空')
  if (text.length > MAX_EXPR_LENGTH) {
    throw new ExprError(`表达式过长（最多 ${MAX_EXPR_LENGTH} 个字符）`)
  }

  const tokens = tokenize(text)
  if (tokens.length === 0) throw new ExprError('表达式不能为空')
  rejectImplicitMultiplication(tokens)
  checkCallTargets(tokens)
  for (const token of tokens) {
    if (token.kind !== 'name') continue
    if (!ALLOWED_NAMES.has(token.text)) {
      throw new ExprError(`不支持的符号「${token.text}」`)
    }
  }

  const body = buildBody(tokens)
  const names = [...Object.keys(ALLOWED_FUNCTIONS), ...Object.keys(ALLOWED_CONSTANTS)]
  const values = [...Object.values(ALLOWED_FUNCTIONS), ...Object.values(ALLOWED_CONSTANTS)]

  let factory: (...args: unknown[]) => number
  try {
    factory = new Function(...names, 'x', `try { return (${body}) } catch (e) { return NaN }`) as (
      ...args: unknown[]
    ) => number
  } catch {
    throw new ExprError('表达式结构无法解析，请检查括号与运算符')
  }
  return (x: number) => factory(...values, x)
}

/** 表达式能否编译（用于分享链接的初值校验） */
function isCompilable(source: string): boolean {
  try {
    compileExpression(source)
    return true
  } catch {
    return false
  }
}

/** 编译结果：成功给出函数，失败给出中文提示，绝不抛异常到组件层 */
interface Compiled {
  fn: XFn | null
  error: string | null
}

function compileSafely(source: string): Compiled {
  try {
    return { fn: compileExpression(source), error: null }
  } catch (error) {
    const message = error instanceof ExprError ? error.message : '表达式无法解析'
    return { fn: null, error: message }
  }
}

/* 二、数值核心 */

/**
 * 中心差分的固定步长。
 *
 * 截断误差是 O(h²·|f'''|)，舍入误差约为 ε·|f|/h；h = 1e-4 时前者约 1e-8 量级，
 * 后者约 1e-12·|f|，两者都比函数本身的量级小得多。
 */
const DIFF_STEP = 1e-4

/** 定义域扫描点数（奇数，保证区间中点落在网格上） */
const DOMAIN_SAMPLES = 601
/** 奇偶性比较的样本对数 */
const PARITY_SAMPLES = 240
/** 单调性判定的子区间数 */
const MONO_SLICES = 400
/** 周期候选的粗搜点数 */
const PERIOD_COARSE = 300
/** 周期候选的精搜点数 */
const PERIOD_MICRO = 24
/** 周期误差的采样点数 */
const PERIOD_SAMPLES = 120
/** 绘图采样点数（奇数） */
const PLOT_SAMPLES = 401

/** 奇偶性判定的相对误差阈值 */
const PARITY_TOLERANCE = 1e-6
/** 单调性判定中「导数接近 0」的相对阈值 */
const MONO_TOLERANCE = 1e-6
/** 判定为「近似周期」的相对残差阈值 */
const PERIOD_TOLERANCE = 1e-3
/** 判定为「严格周期」的相对残差阈值 */
const PERIOD_STRICT = 1e-6

/** 等距网格 */
function makeGrid(a: number, b: number, count: number): number[] {
  const xs: number[] = []
  for (let i = 0; i < count; i += 1) {
    xs.push(a + ((b - a) * i) / (count - 1))
  }
  return xs
}

/** 极大可定义区间 */
interface DomainSegment {
  lo: number
  hi: number
  loClosed: boolean
  hiClosed: boolean
}

/** 无定义的区间（由左右两个边界夹住） */
interface Gap {
  lo: number
  hi: number
}

interface DomainInfo {
  segments: DomainSegment[]
  gaps: Gap[]
  definedXs: number[]
  undefinedXs: number[]
}

/**
 * 二分细化定义域边界。
 *
 * 已知一侧有定义、另一侧无定义，交替收缩区间，最终落在「刚好没定义」的那一侧。
 * 1/x 的 x = 0、sqrt(x) 的 x = 0 都能被细化成 0 附近的点，而不是网格上的 ±0.017。
 */
function refineBoundary(f: XFn, x1: number, x2: number): number {
  const ok1 = Number.isFinite(f(x1))
  const ok2 = Number.isFinite(f(x2))
  if (ok1 === ok2) return ok1 ? x2 : x1
  let good = ok1 ? x1 : x2
  let bad = ok1 ? x2 : x1
  for (let i = 0; i < 60; i += 1) {
    const mid = (good + bad) / 2
    if (mid === good || mid === bad) break
    if (Number.isFinite(f(mid))) {
      good = mid
    } else {
      bad = mid
    }
  }
  return bad
}

/** 点 x 是否落在可定义区间 segment 内 */
function insideSegment(segment: DomainSegment, x: number): boolean {
  const afterLo = segment.loClosed ? x >= segment.lo : x > segment.lo
  const beforeHi = segment.hiClosed ? x <= segment.hi : x < segment.hi
  return afterLo && beforeHi
}

/** 扫描观察区间，求出可定义区间与无定义区间 */
function analyzeDomain(f: XFn, a: number, b: number): DomainInfo {
  const xs = makeGrid(a, b, DOMAIN_SAMPLES)
  const ok = xs.map((x) => Number.isFinite(f(x)))
  const segments: DomainSegment[] = []
  const gaps: Gap[] = []
  const definedXs: number[] = []
  const undefinedXs: number[] = []

  let i = 0
  while (i < xs.length) {
    if (ok[i]) {
      const start = i
      while (i < xs.length && ok[i]) i += 1
      const end = i - 1
      // 细化后的边界点一定落在「无定义」的一侧，所以开闭性只取决于是否在区间端点
      const lo = start > 0 ? refineBoundary(f, xs[start - 1], xs[start]) : xs[start]
      const hi = end < xs.length - 1 ? refineBoundary(f, xs[end], xs[end + 1]) : xs[end]
      segments.push({
        lo,
        hi,
        loClosed: start === 0,
        hiClosed: end === xs.length - 1,
      })
    } else {
      const start = i
      while (i < xs.length && !ok[i]) i += 1
      const end = i - 1
      const lo = start > 0 ? refineBoundary(f, xs[start - 1], xs[start]) : a
      const hi = end < xs.length - 1 ? refineBoundary(f, xs[end], xs[end + 1]) : b
      gaps.push({ lo, hi })
    }
  }

  xs.forEach((x, index) => (ok[index] ? definedXs : undefinedXs).push(x))

  return { segments, gaps, definedXs, undefinedXs }
}

/** 区间描述：[a, b] 或 [a, b) 这样的写法 */
function formatInterval(lo: number, hi: number, loClosed: boolean, hiClosed: boolean): string {
  const left = loClosed ? '[' : '('
  const right = hiClosed ? ']' : ')'
  return `${left}${fmt(lo, 3)}, ${fmt(hi, 3)}${right}`
}

/** 值域信息 */
interface RangeInfo {
  min: number | null
  max: number | null
  minX: number | null
  maxX: number | null
}

/**
 * 抛物线插值细化极值。
 *
 * 三个等距样本点拟合一条抛物线，顶点比网格点更接近真实极值，
 * sin(x) 在 [−5, 5] 上因此能把最大值报到 1.000 而不是 0.999。
 */
function refineExtremum(xs: number[], ys: number[], index: number): { x: number; value: number } {
  const n = xs.length
  if (index <= 0 || index >= n - 1) {
    return { x: xs[index], value: ys[index] }
  }
  const y0 = ys[index - 1]
  const y1 = ys[index]
  const y2 = ys[index + 1]
  const denom = y0 - 2 * y1 + y2
  if (Math.abs(denom) < 1e-300) {
    return { x: xs[index], value: ys[index] }
  }
  const offset = (y0 - y2) / (2 * denom)
  if (!Number.isFinite(offset) || Math.abs(offset) > 1) {
    return { x: xs[index], value: ys[index] }
  }
  const step = xs[index + 1] - xs[index]
  const x = xs[index] + offset * step
  const value = y1 - 0.25 * (y0 - y2) * offset
  if (!Number.isFinite(value)) {
    return { x: xs[index], value: ys[index] }
  }
  return { x, value }
}

/** 扫描观察区间，求值域的上下界 */
function analyzeRange(f: XFn, a: number, b: number): RangeInfo {
  const values: number[] = []
  const kept: number[] = []
  makeGrid(a, b, DOMAIN_SAMPLES).forEach((x) => {
    const y = f(x)
    if (!Number.isFinite(y)) return
    values.push(x)
    kept.push(y)
  })
  if (kept.length === 0) {
    return { min: null, max: null, minX: null, maxX: null }
  }
  let minIndex = 0
  let maxIndex = 0
  kept.forEach((y, i) => {
    if (y < kept[minIndex]) minIndex = i
    if (y > kept[maxIndex]) maxIndex = i
  })
  const minPoint = refineExtremum(values, kept, minIndex)
  const maxPoint = refineExtremum(values, kept, maxIndex)
  return {
    min: minPoint.value,
    max: maxPoint.value,
    minX: minPoint.x,
    maxX: maxPoint.x,
  }
}

/** 奇偶性判定结果 */
interface ParityInfo {
  verdict: 'even' | 'odd' | 'neither' | 'asymmetric'
  /** 读数条的语义状态：判定成立 / 判定不适用 */
  state: 'ok' | 'bad' | ''
  message: string
  evenError: number
  oddError: number
  tolerance: number
  pairs: number
}

/**
 * 奇偶性判定。
 *
 * 第一步先查定义域：要求关于原点对称，并且原点本身有定义。
 * 本页采用这一较严格的约定，理由与例外都写在页脚说明里；
 * 若定义域不对称（例如 1/x 在原点无定义），直接报「定义域不对称，奇偶性无从谈起」。
 *
 * 第二步才比较数值：对每个正的样本点 u 同时算 f(u) 与 f(−u)，
 * 若 |f(u) − f(−u)| 相对足够小判为偶函数，|f(u) + f(−u)| 足够小判为奇函数。
 */
function analyzeParity(f: XFn, a: number, b: number): ParityInfo {
  const radius = Math.max(Math.abs(a), Math.abs(b))
  const asymmetric = (message: string, pairs = 0): ParityInfo => ({
    verdict: 'asymmetric',
    state: 'bad',
    message,
    evenError: Infinity,
    oddError: Infinity,
    tolerance: PARITY_TOLERANCE,
    pairs,
  })
  if (!(radius > 0)) {
    return asymmetric('定义域不对称，奇偶性无从谈起：观察区间退化为一个点，无法比较 f(x) 与 f(−x)')
  }
  if (!Number.isFinite(f(0))) {
    return asymmetric('定义域不对称，奇偶性无从谈起：原点 x = 0 处函数无定义')
  }

  let evenError = 0
  let oddError = 0
  let pairs = 0
  for (let k = 1; k <= PARITY_SAMPLES; k += 1) {
    const u = (radius * k) / PARITY_SAMPLES
    const y1 = f(u)
    const y2 = f(-u)
    const ok1 = Number.isFinite(y1)
    const ok2 = Number.isFinite(y2)
    if (!ok1 && !ok2) continue
    if (ok1 !== ok2) {
      return asymmetric(
        `定义域不对称，奇偶性无从谈起：x = ${fmt(u, 3)} 与 x = ${fmt(-u, 3)} 处只有一个有定义`,
        pairs
      )
    }
    const scale = Math.max(1, Math.abs(y1), Math.abs(y2))
    evenError = Math.max(evenError, Math.abs(y1 - y2) / scale)
    oddError = Math.max(oddError, Math.abs(y1 + y2) / scale)
    pairs += 1
  }

  if (pairs === 0) {
    return asymmetric('定义域不对称，奇偶性无从谈起：对称区间内几乎没有可比较的点')
  }

  const verdict = (result: 'even' | 'odd' | 'neither', message: string): ParityInfo => ({
    verdict: result,
    state: result === 'neither' ? '' : 'ok',
    message,
    evenError,
    oddError,
    tolerance: PARITY_TOLERANCE,
    pairs,
  })
  if (evenError <= PARITY_TOLERANCE) {
    return verdict('even', `偶函数：f(−x) = f(x)（最大相对偏差 ${fmt(evenError, 2)}）`)
  }
  if (oddError <= PARITY_TOLERANCE) {
    return verdict('odd', `奇函数：f(−x) = −f(x)（最大相对偏差 ${fmt(oddError, 2)}）`)
  }
  return verdict(
    'neither',
    `非奇非偶：f(−x) 既不等于 f(x)，也不等于 −f(x)（偏差分别为 ${fmt(evenError, 2)} 与 ${fmt(oddError, 2)}）`
  )
}

/** 单调区间 */
interface MonoRun {
  from: number
  to: number
  direction: 'inc' | 'dec' | 'flat' | 'gap'
  /** 所属的定义域分支序号：跨过间断点前后不算同一段 */
  component: number
  count: number
}

interface MonoInfo {
  runs: MonoRun[]
  maxAbsDerivative: number
  tolerance: number
}

/**
 * 单调性判定：把区间切成 MONO_SLICES 段，在每段中点用中心差分求导
 * f′(x) ≈ (f(x+h) − f(x−h)) / (2h)（h = DIFF_STEP 固定）；
 * 差分不可用时退化为比较该段两端的函数值，两端都不可用则记为「无定义段」。
 * 阈值取 max(1, max|f′|) 的 1e-6 倍，只有很窄的一段导数为零才算「平」。
 */
function analyzeMonotonicity(f: XFn, a: number, b: number, segments: DomainSegment[]): MonoInfo {
  const slices = MONO_SLICES
  const width = (b - a) / slices
  const raw: Array<{ sign: number; delta: number; usable: boolean }> = []
  const components: number[] = []
  let maxAbs = 0

  for (let k = 0; k < slices; k += 1) {
    const x0 = a + width * k
    const x1 = x0 + width
    const mid = (x0 + x1) / 2
    const dm = f(mid - DIFF_STEP)
    const dp = f(mid + DIFF_STEP)
    const y0 = f(x0)
    const y1 = f(x1)
    const derivative =
      Number.isFinite(dm) && Number.isFinite(dp) ? (dp - dm) / (2 * DIFF_STEP) : NaN
    if (Number.isFinite(derivative)) {
      maxAbs = Math.max(maxAbs, Math.abs(derivative))
    }
    const hasDelta = Number.isFinite(y0) && Number.isFinite(y1)
    raw.push({
      sign: derivative,
      delta: hasDelta ? y1 - y0 : 0,
      usable: Number.isFinite(derivative) || hasDelta,
    })
    // 这一小段落在定义域的哪一条分支上：跨过间断点的前后不能算作同一段单调区间
    components.push(segments.findIndex((segment) => insideSegment(segment, mid)))
  }

  const tolerance = MONO_TOLERANCE * Math.max(1, maxAbs)
  const directions: Array<'inc' | 'dec' | 'flat' | 'gap'> = raw.map((item, k) => {
    if (components[k] < 0 || !item.usable) return 'gap'
    if (Math.abs(item.sign) > tolerance) return item.sign > 0 ? 'inc' : 'dec'
    if (Math.abs(item.delta) > tolerance * width) return item.delta > 0 ? 'inc' : 'dec'
    return 'flat'
  })

  const runs: MonoRun[] = []
  let i = 0
  while (i < slices) {
    const direction = directions[i]
    const component = components[i]
    const start = i
    while (i < slices && directions[i] === direction && components[i] === component) i += 1
    runs.push({
      from: a + width * start,
      to: a + width * i,
      direction,
      component,
      count: i - start,
    })
  }

  // 极窄的「导数为零」段多半只是跨过了极值点，按中点拆给左右两段，
  // 这样 x² 会得到「(−5, 0) 减、(0, 5) 增」而不是多出一段「平」。
  const maxFlat = Math.max(2, Math.floor(slices * 0.05))
  const result: MonoRun[] = []
  runs.forEach((run, index) => {
    if (run.direction !== 'flat' || run.count > maxFlat) {
      result.push({ ...run })
      return
    }
    const middle = (run.from + run.to) / 2
    const prev = result[result.length - 1]
    const next = runs[index + 1]
    let absorbed = false
    if (
      prev &&
      prev.direction !== 'flat' &&
      prev.direction !== 'gap' &&
      prev.component === run.component
    ) {
      prev.to = middle
      absorbed = true
    }
    if (
      next &&
      next.direction !== 'flat' &&
      next.direction !== 'gap' &&
      next.component === run.component
    ) {
      next.from = middle
      absorbed = true
    }
    if (!absorbed) {
      result.push({ ...run })
    }
  })

  // 合并相邻的同向段
  const merged: MonoRun[] = []
  result.forEach((run) => {
    const prev = merged[merged.length - 1]
    if (prev && prev.direction === run.direction && prev.component === run.component) {
      prev.to = run.to
      prev.count += run.count
      return
    }
    merged.push({ ...run })
  })

  return { runs: merged, maxAbsDerivative: maxAbs, tolerance }
}

/** 周期判定结果 */
interface PeriodInfo {
  period: number | null
  residual: number | null
  verdict: 'periodic' | 'approximate' | 'none'
  /** 读数条的语义状态：是否量到了周期 */
  state: 'ok' | ''
  message: string
  searchRange: [number, number] | null
}

/**
 * 给定位移 T 时 f(x + T) 与 f(x) 的相对残差。
 *
 * 只在 [a, b − T] 这段重叠区上比较；重叠区里若大量点无定义，该候选直接作废。
 */
function periodError(f: XFn, a: number, b: number, T: number): number {
  const overlapEnd = b - T
  if (!(overlapEnd > a)) return Infinity
  let sum = 0
  let count = 0
  let scale = 1
  for (let k = 0; k < PERIOD_SAMPLES; k += 1) {
    const x = a + ((overlapEnd - a) * k) / (PERIOD_SAMPLES - 1)
    const y1 = f(x)
    const y2 = f(x + T)
    if (!Number.isFinite(y1) || !Number.isFinite(y2)) continue
    const diff = y1 - y2
    sum += diff * diff
    count += 1
    scale = Math.max(scale, Math.abs(y1), Math.abs(y2))
  }
  if (count < PERIOD_SAMPLES * 0.8) return Infinity
  return Math.sqrt(sum / count) / scale
}

/**
 * 周期性判定：在 [区间长度/200, 0.8×区间长度] 内搜索位移 T，取残差最小者；
 * 先粗搜再精搜，再用抛物线插值把 T 逼到 1e-6 附近，残差才有判别力。
 * 局限：周期必须落在搜索范围内，区间太短时 2π 进不来，会被报成「未检测到周期」。
 */
function analyzePeriodicity(f: XFn, a: number, b: number): PeriodInfo {
  const span = b - a
  const none: PeriodInfo = {
    period: null,
    residual: null,
    verdict: 'none',
    state: '',
    message: '观察区间为空，无法检测周期',
    searchRange: null,
  }
  if (!(span > 0)) return none

  const minT = span / 200
  const maxT = 0.8 * span
  if (!(maxT > minT)) return none

  const step = (maxT - minT) / (PERIOD_COARSE - 1)
  let bestIndex = -1
  let bestT = minT
  let bestError = Infinity
  for (let k = 0; k < PERIOD_COARSE; k += 1) {
    const T = minT + step * k
    const error = periodError(f, a, b, T)
    if (error < bestError) {
      bestError = error
      bestT = T
      bestIndex = k
    }
  }
  if (bestIndex < 0 || !Number.isFinite(bestError)) {
    return {
      period: null,
      residual: null,
      verdict: 'none',
      state: '',
      message: '区间内找不到可比较的位移，判定不了周期',
      searchRange: [minT, maxT],
    }
  }

  const microStep = (2 * step) / (PERIOD_MICRO - 1)
  const microErrors: number[] = []
  let microBest = bestT
  let microBestError = bestError
  let microBestIndex = 0
  for (let k = 0; k < PERIOD_MICRO; k += 1) {
    const T = bestT - step + microStep * k
    const error = periodError(f, a, b, T)
    microErrors.push(error)
    if (error < microBestError) {
      microBestError = error
      microBest = T
      microBestIndex = k
    }
  }

  let period = microBest
  let residual = microBestError
  if (microBestIndex > 0 && microBestIndex < PERIOD_MICRO - 1) {
    const e0 = microErrors[microBestIndex - 1]
    const e1 = microErrors[microBestIndex]
    const e2 = microErrors[microBestIndex + 1]
    const denom = e0 - 2 * e1 + e2
    if (Math.abs(denom) > 1e-300) {
      const offset = (e0 - e2) / (2 * denom)
      if (Number.isFinite(offset) && Math.abs(offset) <= 1) {
        const T = microBest + offset * microStep
        const error = periodError(f, a, b, T)
        if (error < residual) {
          period = T
          residual = error
        }
      }
    }
  }

  const searchRange: [number, number] = [minT, maxT]
  if (residual <= PERIOD_STRICT) {
    return {
      period,
      residual,
      verdict: 'periodic',
      state: 'ok',
      message: `周期函数：T ≈ ${fmt(period, 4)}（残差 ${fmt(residual, 2)}）`,
      searchRange,
    }
  }
  if (residual <= PERIOD_TOLERANCE) {
    return {
      period,
      residual,
      verdict: 'approximate',
      state: 'ok',
      message: `近似周期：T ≈ ${fmt(period, 4)}（残差 ${fmt(residual, 2)}，尚未达到严格判定阈值）`,
      searchRange,
    }
  }
  const atEdge = bestIndex === 0 || bestIndex === PERIOD_COARSE - 1
  const tail = atEdge ? '：残差最小值落在搜索区间端点，说明该函数在此区间内单调或没有重复出现' : ''
  return {
    period: null,
    residual,
    verdict: 'none',
    state: '',
    message: `未检测到周期（最小残差 ${fmt(residual, 2)}）${tail}`,
    searchRange,
  }
}

/**
 * 稳健的纵轴范围。
 *
 * 直接取最大最小值会被 1/x 在 x → 0 处的巨大取值撑爆，
 * 因此用 90% 分位数的 10 倍做截断：离群值仍在图上（会被坐标轴裁掉），但视野不被拉走。
 */
function robustRange(values: number[], fallback: [number, number]): [number, number] {
  const finite = values.filter((value) => Number.isFinite(value)).sort((p, q) => p - q)
  if (finite.length === 0) return fallback
  let lo = finite[0]
  let hi = finite[finite.length - 1]
  const magnitudes = finite.map((value) => Math.abs(value)).sort((p, q) => p - q)
  const p90 = magnitudes[Math.min(magnitudes.length - 1, Math.floor(magnitudes.length * 0.9))]
  const clip = 10 * p90
  if (clip > 0) {
    lo = Math.max(lo, -clip)
    hi = Math.min(hi, clip)
  }
  if (hi - lo < 1e-9) {
    const pad = Math.max(Math.abs(hi) * 0.1, 0.5)
    lo -= pad
    hi += pad
  }
  const pad = (hi - lo) * 0.08
  return [lo - pad, hi + pad]
}

/* 三、预设 */

type Mode = 'graph' | 'parity' | 'compose'

interface Preset {
  key: string
  name: string
  desc: string
  f: string
  g: string
  /** 观察区间 [a, b] */
  range: [number, number]
  mode: Mode
}

const PRESETS: Preset[] = [
  {
    key: 'square',
    name: '偶函数 y = x²',
    desc: '标准偶函数：定义域关于原点对称，且 f(−x) = f(x)',
    f: 'x^2',
    g: 'sin(x)',
    range: [-5, 5],
    mode: 'parity',
  },
  {
    key: 'cubic',
    name: '奇函数 y = x³',
    desc: '标准奇函数：f(−x) = −f(x)，图像关于原点中心对称',
    f: 'x^3',
    g: 'sin(x)',
    range: [-5, 5],
    mode: 'parity',
  },
  {
    key: 'absolute',
    name: '偶函数 y = |x|',
    desc: '偶函数但不可光滑：x = 0 处左右导数不相等（尖角）',
    f: 'abs(x)',
    g: 'sin(x)',
    range: [-5, 5],
    mode: 'parity',
  },
  {
    key: 'sine',
    name: '周期奇函数 y = sin x',
    desc: '既是奇函数，又能在观察区间里量出近似周期 T ≈ 2π',
    f: 'sin(x)',
    g: 'x/2',
    range: [-5, 5],
    mode: 'graph',
  },
  {
    key: 'exponential',
    name: '非奇非偶 y = eˣ',
    desc: '定义域对称，但 f(−x) 既不等于 f(x)，也不等于 −f(x)',
    f: 'exp(x)',
    g: 'x/2',
    range: [-5, 5],
    mode: 'parity',
  },
  {
    key: 'reciprocal',
    name: '反例 y = 1/x',
    desc: '反例：形式上是奇函数，但原点在定义域之外 → 判不出奇偶性',
    f: '1/x',
    g: 'x/2',
    range: [-5, 5],
    mode: 'parity',
  },
  {
    key: 'square-root',
    name: '退化 y = √x',
    desc: '退化：定义域只有 x ≥ 0 的半轴，值域 [0, +∞)',
    f: 'sqrt(x)',
    g: 'x/2',
    range: [-5, 5],
    mode: 'graph',
  },
  {
    key: 'x-sin-x',
    name: '易误判 y = x·sin x',
    desc: '偶函数：x 与 sin x 都是奇函数，乘积却是偶函数（别当成奇函数）',
    f: 'x*sin(x)',
    g: 'x/2',
    range: [-5, 5],
    mode: 'parity',
  },
]

const TABS: Array<{ key: Mode; label: string }> = [
  { key: 'graph', label: '图像' },
  { key: 'parity', label: '奇偶性' },
  { key: 'compose', label: '复合' },
]

const DEFAULT_F = 'x^2'
const DEFAULT_G = 'sin(x)'
const DEFAULT_A = -5
const DEFAULT_B = 5

/** 分享链接里数值参数的钳制范围 */
const SHARE_LIMIT = 100

/** 一轮扫描动画的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 8000

/** 表达式非法时的兜底函数，保证页面仍然可用 */
const FALLBACK_F: XFn = compileExpression(DEFAULT_F)
const FALLBACK_G: XFn = compileExpression(DEFAULT_G)

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 绘图用的一段连续曲线 */
interface Segment {
  xs: number[]
  ys: number[]
}

/** 按「有定义 / 无定义」把采样结果切成若干段，间断点处自然断开 */
function splitSegments(xs: number[], ys: Array<number | null>): Segment[] {
  const segments: Segment[] = []
  let current: Segment = { xs: [], ys: [] }
  for (let i = 0; i < xs.length; i += 1) {
    const y = ys[i]
    if (y === null) {
      if (current.xs.length > 0) {
        segments.push(current)
        current = { xs: [], ys: [] }
      }
      continue
    }
    current.xs.push(xs[i])
    current.ys.push(y)
  }
  if (current.xs.length > 0) segments.push(current)
  return segments
}

/** 自定义图例的排版 */
const LEGEND_STYLE = {
  flex: 'none',
  display: 'flex',
  flexWrap: 'wrap',
  alignItems: 'center',
  gap: '0.9rem',
  padding: '0 0.3rem',
  fontSize: '0.75rem',
  color: INK_3,
} as const

/** Plotly 的线型枚举 */
type DashStyle = 'solid' | 'dot' | 'dash' | 'longdash' | 'dashdot' | 'longdashdot'

/** 一条待绘制的曲线 */
interface SeriesData {
  label: string
  color: string
  xs: number[]
  ys: Array<number | null>
  width: number
  dash?: DashStyle
}

/** 曲线转成 Plotly 的 scatter trace；每一段单独一条，间断处不连 */
function seriesTraces(series: SeriesData[]): Array<Partial<PlotData>> {
  const traces: Array<Partial<PlotData>> = []
  series.forEach((item) => {
    splitSegments(item.xs, item.ys).forEach((segment) => {
      if (segment.xs.length === 1) {
        traces.push({
          type: 'scatter',
          mode: 'markers',
          x: segment.xs,
          y: segment.ys,
          name: item.label,
          marker: { color: item.color, size: 6 },
          hoverinfo: 'x+y',
          showlegend: false,
        })
        return
      }
      traces.push({
        type: 'scatter',
        mode: 'lines',
        x: segment.xs,
        y: segment.ys,
        name: item.label,
        line: { color: item.color, width: item.width, dash: item.dash },
        connectgaps: false,
        hoverinfo: 'x+y',
        showlegend: false,
      })
    })
  })
  return traces
}

/* 四、页面 */

export default function BasicFunctions() {
  // 分享状态：表达式、模式与观察区间决定图形，编码进 URL 即可复现。
  // 初值先过一遍本页的校验与钳制，坏链接回退到默认而不是把页面带进报错态。
  const { initial: shared, publish: publishShare } = useShareState({
    f: DEFAULT_F,
    g: DEFAULT_G,
    mode: 'graph',
    a: DEFAULT_A,
    b: DEFAULT_B,
  })

  const sharedMode: Mode =
    shared.mode === 'parity' ? 'parity' : shared.mode === 'compose' ? 'compose' : 'graph'
  const sharedF = isCompilable(shared.f) ? shared.f : DEFAULT_F
  const sharedG = isCompilable(shared.g) ? shared.g : DEFAULT_G
  const sharedA = clamp(shared.a, -SHARE_LIMIT, SHARE_LIMIT)
  const sharedB = clamp(shared.b, -SHARE_LIMIT, SHARE_LIMIT)

  const [fExpr, setFExpr] = useState(sharedF)
  const [gExpr, setGExpr] = useState(sharedG)
  const [mode, setMode] = useState<Mode>(sharedMode)
  const [a, setA] = useState(sharedA)
  const [b, setB] = useState(sharedB)

  // 动画：progress 从 0 走到 1，扫描点从区间左端扫到右端
  const [progress, setProgress] = useState(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)

  // 用户当前的缩放 / 平移视图：重渲染时保留
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({ f: fExpr, g: gExpr, mode, a, b })
  }, [fExpr, gExpr, mode, a, b, publishShare])

  /* ---------- 表达式解析 ---------- */

  const compiledF = useMemo(() => compileSafely(fExpr), [fExpr])
  const compiledG = useMemo(() => compileSafely(gExpr), [gExpr])

  const f = compiledF.fn ?? FALLBACK_F
  const g = compiledG.fn ?? FALLBACK_G
  const expressionError = compiledF.error ?? (mode === 'compose' ? compiledG.error : null)

  /* ---------- 观察区间 ---------- */

  const intervalValid = a < b
  const lo = intervalValid ? a : DEFAULT_A
  const hi = intervalValid ? b : DEFAULT_B
  const span = hi - lo

  /* ---------- 数值判定 ---------- */

  const domainInfo = useMemo(() => analyzeDomain(f, lo, hi), [f, lo, hi])
  const rangeInfo = useMemo(() => analyzeRange(f, lo, hi), [f, lo, hi])
  const parityInfo = useMemo(() => analyzeParity(f, lo, hi), [f, lo, hi])
  const monoInfo = useMemo(
    () => analyzeMonotonicity(f, lo, hi, domainInfo.segments),
    [f, lo, hi, domainInfo]
  )
  const periodInfo = useMemo(() => analyzePeriodicity(f, lo, hi), [f, lo, hi])

  /* ---------- 绘图采样 ---------- */

  const plotXs = useMemo(() => makeGrid(lo, hi, PLOT_SAMPLES), [lo, hi])

  const series = useMemo<SeriesData[]>(() => {
    const ysF = plotXs.map((x) => {
      const y = f(x)
      return Number.isFinite(y) ? y : null
    })
    if (mode === 'parity') {
      const ysMirror = plotXs.map((x) => {
        const y = f(-x)
        return Number.isFinite(y) ? y : null
      })
      const ysNegated = ysF.map((y) => (y === null ? null : -y))
      return [
        { label: 'f(x)', color: CINNABAR, xs: plotXs, ys: ysF, width: 2 },
        { label: 'f(−x)', color: INDIGO, xs: plotXs, ys: ysMirror, width: 2 },
        { label: '−f(x)', color: MALACHITE, xs: plotXs, ys: ysNegated, width: 2, dash: 'dot' },
      ]
    }
    if (mode === 'compose') {
      const ysG = plotXs.map((x) => {
        const y = g(x)
        return Number.isFinite(y) ? y : null
      })
      const ysComposite = plotXs.map((x) => {
        const inner = g(x)
        if (!Number.isFinite(inner)) return null
        const y = f(inner)
        return Number.isFinite(y) ? y : null
      })
      return [
        { label: 'f(x)', color: CINNABAR, xs: plotXs, ys: ysF, width: 2 },
        { label: 'g(x)', color: INDIGO, xs: plotXs, ys: ysG, width: 2 },
        { label: 'f(g(x))', color: PURPLE, xs: plotXs, ys: ysComposite, width: 2.5 },
      ]
    }
    return [{ label: 'f(x)', color: CINNABAR, xs: plotXs, ys: ysF, width: 2 }]
  }, [plotXs, f, g, mode])

  /* ---------- 默认视野 ---------- */

  const defaultView = useMemo<ViewRange | null>(() => {
    const values: number[] = []
    series.forEach((item) => {
      item.ys.forEach((y) => {
        if (y !== null) values.push(y)
      })
    })
    const yRange = robustRange(values, [-1, 1])
    const padX = Math.max(span * 0.06, 0.05)
    return { x: [lo - padX, hi + padX], y: yRange }
  }, [series, lo, hi, span])

  // 换题目（表达式、模式、区间）时回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [fExpr, gExpr, mode, lo, hi])

  /* ---------- 扫描点 ---------- */

  /** 当前模式下的「主曲线」：复合模式取 f(g(x))，其余取 f(x) */
  const primaryAt = useCallback(
    (x: number): number => {
      if (mode === 'compose') {
        const inner = g(x)
        if (!Number.isFinite(inner)) return NaN
        return f(inner)
      }
      return f(x)
    },
    [mode, f, g]
  )

  const scanX = lo + progress * span
  const scanRaw = primaryAt(scanX)
  const scanValue = Number.isFinite(scanRaw) ? scanRaw : null
  const scanLeft = primaryAt(scanX - DIFF_STEP)
  const scanRight = primaryAt(scanX + DIFF_STEP)
  const scanDerivative =
    Number.isFinite(scanLeft) && Number.isFinite(scanRight)
      ? (scanRight - scanLeft) / (2 * DIFF_STEP)
      : null

  /* ---------- 动画 ---------- */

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
    progressRef.current = 1
    setProgress(1)
  }, [])

  const seek = useCallback((value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }, [])

  /* ---------- 图上的标注与辅助线 ---------- */

  /** 定义域内部的边界点（奇点、定义域端点）：区间内部出现的地方 */
  const transitionPoints = useMemo(() => {
    const points: number[] = []
    const tolerance = Math.max(span * 1e-9, 1e-12)
    domainInfo.segments.forEach((segment) => {
      if (segment.lo > lo + tolerance) points.push(segment.lo)
      if (segment.hi < hi - tolerance) points.push(segment.hi)
    })
    const unique: number[] = []
    points.forEach((point) => {
      const exists = unique.some((other) => Math.abs(other - point) < Math.max(span * 1e-6, 1e-9))
      if (!exists) unique.push(point)
    })
    return unique.sort((p, q) => p - q)
  }, [domainInfo, lo, hi, span])

  const annotations = useMemo<Array<Partial<Annotations>>>(() => {
    const items: Array<Partial<Annotations>> = []
    transitionPoints.forEach((point) => {
      items.push({ ...labelStyle(CINNABAR), x: point, y: 0.02, yref: 'paper', text: '无定义' })
    })
    if (scanValue !== null) {
      items.push({ ...labelStyle(GAMBOGE), x: scanX, y: scanValue, text: fmt(scanValue, 3) })
    }
    return items
  }, [transitionPoints, scanX, scanValue])

  const shapes = useMemo<Array<Partial<Shape>>>(() => {
    const items: Array<Partial<Shape>> = []
    transitionPoints.forEach((point) => {
      items.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: point,
        x1: point,
        y0: 0,
        y1: 1,
        line: { color: CINNABAR, width: 1.5, dash: 'dot' },
      })
    })
    items.push({
      type: 'line',
      xref: 'x',
      yref: 'paper',
      x0: scanX,
      x1: scanX,
      y0: 0,
      y1: 1,
      line: { color: AZURITE, width: 1, dash: 'dot' },
    })
    return items
  }, [transitionPoints, scanX])

  /* ---------- 图形数据 ---------- */

  const plotData = useMemo<Array<Partial<PlotData>>>(() => {
    const traces = seriesTraces(series)
    if (mode === 'graph') {
      // 图像模式：把数值扫描得到的「定义域内 / 外」标出来
      const defined = domainInfo.definedXs.filter((_, index) => index % 3 === 0)
      traces.push({
        type: 'scatter',
        mode: 'markers',
        x: defined,
        y: defined.map((x) => f(x)),
        name: '定义域内的采样点',
        marker: { color: MALACHITE, size: 3.5, opacity: 0.55 },
        hoverinfo: 'x+y',
        showlegend: false,
      })
      // 无定义的采样点画在 x 轴上：标出「哪些 x 上取不到值」
      traces.push({
        type: 'scatter',
        mode: 'markers',
        x: domainInfo.undefinedXs,
        y: domainInfo.undefinedXs.map(() => 0),
        name: '无定义的采样点',
        marker: { color: CINNABAR, size: 6, symbol: 'x' },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }
    if (scanValue !== null) {
      traces.push({
        type: 'scatter',
        mode: 'markers',
        x: [scanX],
        y: [scanValue],
        name: '扫描点',
        marker: { color: AZURITE, size: 11, symbol: 'circle' },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }
    return traces
  }, [series, mode, domainInfo, scanX, scanValue, f])

  const layout = useMemo<Partial<Layout>>(
    () => ({
      uirevision: `basic-functions-${mode}-${fExpr}-${gExpr}`,
      xaxis: axisWithView(
        { title: { text: 'x' }, zeroline: true, showspikes: false },
        viewRange?.x ?? defaultView?.x
      ),
      yaxis: axisWithView(
        { title: { text: 'y' }, zeroline: true, showspikes: false },
        viewRange?.y ?? defaultView?.y
      ),
      showlegend: false,
      hovermode: 'closest',
      dragmode: 'pan',
      autosize: true,
      annotations,
      shapes,
      margin: { t: 24, r: 24, b: 48, l: 56 },
    }),
    [mode, fExpr, gExpr, viewRange, defaultView, annotations, shapes]
  )

  /* ---------- 文字结论：全部由数据判断 ---------- */

  const domainText = useMemo(() => {
    if (domainInfo.segments.length === 0) return '本区间内没有可定义的点'
    const parts = domainInfo.segments.map((segment) =>
      formatInterval(segment.lo, segment.hi, segment.loClosed, segment.hiClosed)
    )
    return parts.join(' ∪ ')
  }, [domainInfo])

  const rangeText = useMemo(() => {
    if (rangeInfo.min === null || rangeInfo.max === null) return '本区间内没有可取的函数值'
    return `[${fmt(rangeInfo.min, 3)}, ${fmt(rangeInfo.max, 3)}]`
  }, [rangeInfo])

  const monoText = useMemo(() => {
    const meaningful = monoInfo.runs.filter((run) => run.direction !== 'gap')
    if (meaningful.length === 0) return '本区间内没有可比较的点'
    if (meaningful.length === 1) {
      const run = meaningful[0]
      if (run.direction === 'inc') return '整段单调递增'
      if (run.direction === 'dec') return '整段单调递减'
      return '整段近似为常数'
    }
    const parts = meaningful.slice(0, 3).map((run) => {
      const label = run.direction === 'inc' ? '增' : run.direction === 'dec' ? '减' : '平'
      return `${label}(${fmt(run.from, 2)}, ${fmt(run.to, 2)})`
    })
    const suffix = meaningful.length > 3 ? ` 等 ${meaningful.length} 段` : ''
    return parts.join('；') + suffix
  }, [monoInfo])

  const parityText = useMemo(() => {
    if (parityInfo.verdict === 'asymmetric') return '定义域不对称，无从谈起'
    if (parityInfo.verdict === 'even') return '偶函数 f(−x) = f(x)'
    if (parityInfo.verdict === 'odd') return '奇函数 f(−x) = −f(x)'
    return '非奇非偶'
  }, [parityInfo])

  const periodText = useMemo(() => {
    if (periodInfo.period === null) return '未检测到周期'
    return `T ≈ ${fmt(periodInfo.period, 3)}`
  }, [periodInfo])

  /** 区间内严格单调 ⟹ 该区间上存在反函数 */
  const inverseText = useMemo(() => {
    const meaningful = monoInfo.runs.filter((run) => run.direction !== 'gap')
    if (meaningful.length !== 1) return '在观察区间上不严格单调，区间上不存在反函数'
    if (meaningful[0].direction === 'inc') return '严格单调递增，区间上存在反函数'
    if (meaningful[0].direction === 'dec') return '严格单调递减，区间上存在反函数'
    return '在观察区间上不严格单调，区间上不存在反函数'
  }, [monoInfo])

  const domainState = domainInfo.gaps.length > 0 ? 'bad' : 'ok'

  const extremaText =
    rangeInfo.minX === null
      ? '—'
      : `min 在 x = ${fmt(rangeInfo.minX, 3)}，max 在 x = ${fmt(rangeInfo.maxX ?? 0, 3)}`

  const gapText =
    transitionPoints.length === 0
      ? '本区间内没有'
      : transitionPoints.map((point) => `x = ${fmt(point, 4)}`).join('、')

  const badgeClass =
    'limit-status-badge ' +
    (parityInfo.verdict === 'asymmetric' || domainInfo.gaps.length > 0 ? 'warning' : 'success')

  const statusText = useMemo(() => {
    const parts: string[] = []
    parts.push(domainInfo.gaps.length > 0 ? '定义域有间断' : '定义域连续')
    if (parityInfo.verdict === 'even') parts.push('偶函数')
    else if (parityInfo.verdict === 'odd') parts.push('奇函数')
    else if (parityInfo.verdict === 'neither') parts.push('非奇非偶')
    else parts.push('奇偶性不适用')
    if (periodInfo.period !== null) parts.push(`周期 T ≈ ${fmt(periodInfo.period, 2)}`)
    return parts.join(' · ')
  }, [domainInfo, parityInfo, periodInfo])

  const subtitle = useMemo(() => {
    const head = `y = ${fExpr}`
    if (mode === 'parity') return `${head}：叠加 f(x)、f(−x) 与 −f(x)，比较关于 y 轴与原点的对称性`
    if (mode === 'compose') return `${head}：叠加 f(x)、g(x) 与复合函数 f(g(x))`
    return `${head}：观察区间 [${fmt(lo, 2)}, ${fmt(hi, 2)}] 内的图像与定义域`
  }, [fExpr, mode, lo, hi])

  /* ---------- 预设 ---------- */

  const applyPreset = useCallback((preset: Preset) => {
    setFExpr(preset.f)
    setGExpr(preset.g)
    setMode(preset.mode)
    setA(preset.range[0])
    setB(preset.range[1])
    setIsPlaying(false)
    progressRef.current = 1
    setProgress(1)
  }, [])

  /* ---------- 读数条 ---------- */

  const renderReadout = () => (
    <div className="viz-readout" aria-label="函数性质实时读数">
      <div className="viz-readout-head">
        <span className="viz-readout-title">函数性质读数</span>
        <span className="viz-readout-formula">
          y = f(x)，观察区间 x ∈ [{fmt(lo, 2)}, {fmt(hi, 2)}]
        </span>
      </div>
      <span className="viz-readout-side" style={{ color: AZURITE }}>
        x = {fmt(scanX, 4)}
      </span>
      <span className="viz-readout-cell">
        {mode === 'compose' ? 'f(g(x)) = ' : 'f(x) = '}
        <b>{scanValue === null ? '无定义' : fmt(scanValue, 4)}</b>
      </span>
      <span className={'viz-readout-cell ' + (scanValue === null ? 'bad' : 'ok')}>
        {scanValue === null ? '✗ 这一点没有定义' : '✓ 这一点有定义'}
      </span>
      <span className="viz-readout-cell">
        f′(x) ≈ <b>{scanDerivative === null ? '—' : fmt(scanDerivative, 4)}</b>
      </span>
      <span className={'viz-readout-cell ' + domainState}>定义域：{domainText}</span>
      <span className="viz-readout-cell">值域：{rangeText}</span>
      <span className={'viz-readout-cell ' + parityInfo.state}>奇偶性：{parityText}</span>
      <span className="viz-readout-cell">单调性：{monoText}</span>
      <span className={'viz-readout-cell ' + periodInfo.state}>周期性：{periodText}</span>
      {mode === 'compose' && (
        <span className="viz-readout-cell">
          g(x) = <b>{fmt(g(scanX), 4)}</b>
        </span>
      )}
      {!intervalValid && (
        <span className="viz-readout-cell bad">区间无效：a 必须小于 b，已改用 [−5, 5]</span>
      )}
    </div>
  )

  /* ---------- 自定义图例（showlegend 关闭时区分多条曲线） ---------- */

  const legendItems = useMemo(() => {
    const items = series.map((item) => ({ label: item.label, color: item.color, symbol: '▬' }))
    items.push({ label: '扫描点', color: AZURITE, symbol: '●' })
    if (mode === 'graph') {
      items.push({ label: '定义域内采样点', color: MALACHITE, symbol: '·' })
      items.push({ label: '无定义的采样点', color: CINNABAR, symbol: '×' })
    }
    if (transitionPoints.length > 0) {
      items.push({ label: '无定义的位置', color: CINNABAR, symbol: '┆' })
    }
    return items
  }, [series, mode, transitionPoints.length])

  const legend = (
    <div style={LEGEND_STYLE}>
      {legendItems.map((item) => (
        <span
          key={item.label}
          style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}
        >
          <span style={{ color: item.color, fontWeight: 700 }}>{item.symbol}</span>
          {item.label}
        </span>
      ))}
    </div>
  )

  /* ---------- 动画控件 ---------- */

  const animationControls = (
    <div className="limit-animation-controls">
      <button
        className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
        onClick={togglePlay}
        disabled={!intervalValid}
      >
        {isPlaying ? '暂停' : '播放扫描动画'}
      </button>
      <button
        className="btn btn-secondary btn-sm"
        onClick={resetAnimation}
        disabled={!intervalValid}
      >
        重置
      </button>
      <div className="limit-speed-control">
        <label>速度</label>
        <input
          type="range"
          min="0.5"
          max="3"
          step="0.5"
          value={speed}
          onChange={(event) => setSpeed(parseFloat(event.target.value))}
        />
      </div>
      <div className="limit-scrub-control">
        <label>扫描进度</label>
        <input
          type="range"
          min="0"
          max="1"
          step="0.005"
          value={progress}
          onChange={(event) => seek(parseFloat(event.target.value))}
          disabled={!intervalValid}
        />
      </div>
    </div>
  )

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/foundation"
        backLabel="返回预备知识"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '预备知识', path: '/subject/foundation' },
          { label: '函数与初等函数' },
        ]}
        title="函数与初等函数：定义域、值域、奇偶性、单调性与周期性"
      />

      <VisualizationWorkspace
        visualizationTitle="函数性质可视化"
        controls={
          <ControlPanel
            title="函数设置"
            subtitle="输入 y = f(x)，选择观察区间与观察模式"
            footer={animationControls}
          >
            <TabBar tabs={TABS} active={mode} onChange={setMode} label="切换观察模式" />

            <div className="form-section">
              <div className="form-group">
                <label>函数表达式 y = f(x)</label>
                <input
                  type="text"
                  value={fExpr}
                  onChange={(event) => setFExpr(event.target.value)}
                  placeholder="例如：x^2、sin(x)、1/x"
                />
                {compiledF.error && <ErrorState message={compiledF.error} />}
              </div>

              {mode === 'compose' && (
                <div className="form-group">
                  <label>内层函数 g(x)</label>
                  <input
                    type="text"
                    value={gExpr}
                    onChange={(event) => setGExpr(event.target.value)}
                    placeholder="例如：sin(x)、x/2"
                  />
                  {compiledG.error && <ErrorState message={compiledG.error} />}
                </div>
              )}

              <div className="form-group">
                <label>观察区间 [a, b]</label>
                <div className="slider-container">
                  <input
                    type="number"
                    step="0.5"
                    value={a}
                    onChange={(event) => setA(Number(event.target.value))}
                    style={{ flex: 1 }}
                  />
                  <input
                    type="number"
                    step="0.5"
                    value={b}
                    onChange={(event) => setB(Number(event.target.value))}
                    style={{ flex: 1 }}
                  />
                </div>
                {!intervalValid && (
                  <ErrorState message="观察区间的左端点必须小于右端点，当前按 [−5, 5] 计算" />
                )}
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">预设示例</div>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    className={
                      'limit-example-chip ' +
                      (fExpr === preset.f && mode === preset.mode ? 'active' : '')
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
            {expressionError ? (
              <div className="empty-state">
                <div className="empty-state-icon">🧮</div>
                <p>表达式无法解析：{expressionError}</p>
              </div>
            ) : (
              <VisualizationCard
                title="函数与初等函数可视化"
                subtitle={subtitle}
                rightAction={
                  <div className="limit-status-badge-wrapper">
                    <span className={badgeClass}>{statusText}</span>
                  </div>
                }
              >
                <div className="viz-stage">
                  {renderReadout()}
                  {legend}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={plotData}
                      layout={layout}
                      config={{ responsive: true, scrollZoom: true }}
                      onRelayout={(event: Record<string, unknown>) => {
                        const next = readViewRange(event, viewRange)
                        if (next === 'reset') setViewRange(null)
                        else if (next) setViewRange(next)
                      }}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                </div>
              </VisualizationCard>
            )}
          </>
        }
        infoPanels={
          <>
            <CollapsibleSection title="数值判定结果（均限于观察区间）" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>定义域</span>
                  <span>{domainText}</span>
                </div>
                <div className="info-item">
                  <span>值域</span>
                  <span>{rangeText}</span>
                </div>
                <div className="info-item">
                  <span>奇偶性</span>
                  <span>{parityInfo.message}</span>
                </div>
                <div className="info-item">
                  <span>单调性</span>
                  <span>{monoText}</span>
                </div>
                <div className="info-item">
                  <span>周期性</span>
                  <span>{periodInfo.message}</span>
                </div>
                <div className="info-item">
                  <span>反函数</span>
                  <span>{inverseText}</span>
                </div>
                <div className="info-item">
                  <span>值域端点位置</span>
                  <span>{extremaText}</span>
                </div>
                <div className="info-item">
                  <span>无定义的位置</span>
                  <span>{gapText}</span>
                </div>
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="判定方法与阈值" defaultExpanded={false}>
              <p className="info-text">
                定义域：区间内取 {DOMAIN_SAMPLES} 个等距样本，用二分法把「有定义 /
                无定义」的过渡点细化到机器精度； 值域：同样 {DOMAIN_SAMPLES}{' '}
                个样本取上下界，再用三点抛物线插值修正峰值位置。
                <br />
                奇偶性：先查定义域是否关于原点对称（且原点有定义），再对 {PARITY_SAMPLES} 组 ±x 比较
                f(x) 与 f(−x)、−f(x)，相对偏差 ≤ {PARITY_TOLERANCE} 判为偶 / 奇。
                <br />
                单调性：区间切成 {MONO_SLICES} 段，中心差分 f′(x) ≈ (f(x+h) − f(x−h)) / (2h)，h ={' '}
                {DIFF_STEP} 固定； |f′| ≤ {MONO_TOLERANCE}·max(1, max|f′|) 记为「平」。
                <br />
                周期性：在 [{fmt(span / 200, 3)}, {fmt(0.8 * span, 3)}] 内搜索位移 T，残差 ≤{' '}
                {PERIOD_STRICT} 判为严格周期， ≤ {PERIOD_TOLERANCE} 判为近似周期。
              </p>
            </CollapsibleSection>
          </>
        }
      />

      <p className="viz-note">
        方法与局限：全部判定都在浏览器里用数值采样完成，阈值见「判定方法与阈值」一栏。
        中心差分步长固定为 h = {DIFF_STEP}，截断误差约 O(h²·|f‴|)，
        在光滑函数上远小于函数本身的量级，但它分不清「导数为 0」与「导数只是很小」， x = 0
        处的尖点（|x|）也只能靠分段比较近似看出。定义域靠采样加二分得到，
        只能发现「函数无定义」造成的间断，两端都有定义但函数值突变的跳跃间断检测不到。
        奇偶性判定要求定义域关于原点对称且原点本身有定义，这是本页比部分教材更严格的一条约定， 因此
        f(x) = 1/x 被判为「定义域不对称，奇偶性无从谈起」，
        而不是按部分教材的口径直接称为奇函数。周期性只在本观察区间内搜索：
        周期必须落在搜索范围内且重叠区有足够多的可比较点，区间太短时 2π 这样的周期进不来，
        会被报成「未检测到周期」——这不等于函数非周期。
      </p>
    </div>
  )
}
