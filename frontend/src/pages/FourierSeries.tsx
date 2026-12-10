/**
 * 傅里叶级数可视化
 *
 * 纯前端本地计算：页面自己解析表达式、自己做数值积分算系数、自己画图。
 *
 * 数学约定（与教材一致）：
 *   设 f 的周期为 T，半周期 L = T/2，基频 ω₀ = 2π/T，则
 *     f(x) ~ a₀/2 + Σ_{n≥1} [ aₙ cos(nω₀x) + bₙ sin(nω₀x) ]
 *     a₀ = (1/L)∫_{-L}^{L} f dx
 *     aₙ = (1/L)∫_{-L}^{L} f(x)cos(nω₀x) dx
 *     bₙ = (1/L)∫_{-L}^{L} f(x)sin(nω₀x) dx
 *   注意常数项前面是 a₀/2（不是 a₀）。
 *
 * 能量用 Parseval 等式核对：
 *   ⟨f²⟩ = (1/T)∫_{-L}^{L} f² dx = (a₀/2)² + (1/2)Σ_{n≥1}(aₙ² + bₙ²)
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
import ErrorState from '../components/ErrorState'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import { AZURITE, CINNABAR, GAMBOGE, INK_3, INDIGO, MALACHITE, PURPLE } from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'

/* =====================================================
   零、绘图类型：只写本页真正用到的字段
   ===================================================== */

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
  marker?: { color?: string }
  opacity?: number
  hovertemplate?: string
  xaxis?: string
  yaxis?: string
}

/** 标注与形状：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>
type Shape = Record<string, unknown>

/* =====================================================
   一、表达式解析：白名单 + Function 构造（不引入新依赖）
   ===================================================== */

/** 解析后的函数 f(x) */
type CompiledFn = (x: number) => number

/** 表达式错误：消息直接展示给用户 */
class ExpressionError extends Error {}

/** 允许使用的函数名 */
const FUNCTION_NAMES = [
  'sin',
  'cos',
  'tan',
  'asin',
  'acos',
  'atan',
  'sinh',
  'cosh',
  'tanh',
  'exp',
  'log',
  'ln',
  'log10',
  'sqrt',
  'abs',
  'sign',
  'floor',
  'ceil',
  'round',
  'min',
  'max',
  'pow',
] as const

/** 允许使用的常量名 */
const CONSTANT_NAMES = ['pi', 'e'] as const

/** 函数名 → 实现 */
const FUNCTION_TABLE: Record<string, (...args: number[]) => number> = {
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
  log10: Math.log10,
  sqrt: Math.sqrt,
  abs: Math.abs,
  sign: Math.sign,
  floor: Math.floor,
  ceil: Math.ceil,
  round: Math.round,
  min: Math.min,
  max: Math.max,
  pow: Math.pow,
}

/** 常量名 → 值 */
const CONSTANT_TABLE: Record<string, number> = {
  pi: Math.PI,
  e: Math.E,
}

/** 表达式里允许出现的字符：数字、变量、运算符、括号、逗号、小数点 */
const ALLOWED_CHARS = /^[0-9a-zA-Z_+\-*/^%().,\s]*$/

/** 表达式最长长度 */
const MAX_EXPR_LENGTH = 120

/**
 * 取出表达式里的标识符（不含紧跟在数字后面的片段，如科学计数法里的 1e5）。
 * 不用 lookbehind 正则，老版本 Safari 解析会直接报错。
 */
function collectIdentifiers(source: string): string[] {
  const pattern = /[A-Za-z_][A-Za-z_0-9]*/g
  const result: string[] = []
  let match = pattern.exec(source)
  while (match !== null) {
    const previous = match.index === 0 ? '' : source[match.index - 1]
    if (!/[0-9]/.test(previous)) result.push(match[0])
    match = pattern.exec(source)
  }
  return result
}

/**
 * 把表达式字符串编译成 f(x)。
 *
 * 先做两道白名单检查（字符集合 + 标识符集合），再交给 Function 构造：
 * 只可能出现 x、pi、e 和白名单里的函数名，因此不会出现任意属性访问
 * （像 constructor、__proto__ 这类名字会被标识符检查挡下）。
 * 语法错误（缺括号、连续运算符等）在构造时抛出，翻译成中文提示。
 */
function compileExpression(source: string): CompiledFn {
  const cleaned = source.trim()
  if (!cleaned) throw new ExpressionError('请输入函数表达式，例如 x**2 或 sign(x)')
  if (cleaned.length > MAX_EXPR_LENGTH) {
    throw new ExpressionError(`表达式过长（最多 ${MAX_EXPR_LENGTH} 个字符）`)
  }
  if (!ALLOWED_CHARS.test(cleaned)) {
    throw new ExpressionError('表达式含有不允许的字符，只能用数字、x、常用函数与四则运算')
  }

  // 标识符白名单：数字开头的科学计数法（1e5）不算标识符
  for (const identifier of collectIdentifiers(cleaned)) {
    if (identifier === 'x') continue
    if ((CONSTANT_NAMES as readonly string[]).includes(identifier)) continue
    if ((FUNCTION_NAMES as readonly string[]).includes(identifier)) continue
    throw new ExpressionError(`暂不支持符号「${identifier}」，可用变量只有 x`)
  }

  // ^ 视作乘方（与数学书写一致），转成 JS 的 **
  const body = cleaned.replace(/\^/g, '**')

  let factory: (...args: unknown[]) => unknown
  try {
    factory = new Function('x', ...FUNCTION_NAMES, ...CONSTANT_NAMES, `return (${body});`) as (
      ...args: unknown[]
    ) => unknown
  } catch {
    throw new ExpressionError('表达式语法有误，请检查括号与运算符')
  }

  const scope: unknown[] = [
    ...FUNCTION_NAMES.map((name) => FUNCTION_TABLE[name]),
    ...CONSTANT_NAMES.map((name) => CONSTANT_TABLE[name]),
  ]

  return (x: number): number => {
    let value: unknown
    try {
      value = factory(x, ...scope)
    } catch {
      return NaN
    }
    return typeof value === 'number' ? value : NaN
  }
}

/* =====================================================
   二、预设
   ===================================================== */

type PresetKind = '常规' | '间断点' | '反例' | '退化'

interface Preset {
  id: string
  name: string
  expr: string
  period: number
  maxOrder: number
  kind: PresetKind
  description: string
  /** 默认的间断点检查位置 */
  checkX: number
}

const PRESETS: Preset[] = [
  {
    id: 'square',
    name: '方波 sign(x)',
    expr: 'sign(x)',
    period: 2 * Math.PI,
    maxOrder: 20,
    kind: '间断点',
    description: 'x=0 处跳跃间断：级数收敛到左右极限的平均值，附近出现 Gibbs 现象',
    checkX: 0,
  },
  {
    id: 'sawtooth',
    name: '锯齿波 x',
    expr: 'x',
    period: 2,
    maxOrder: 20,
    kind: '间断点',
    description: '周期 2 的锯齿：x=1 处由 1 跳回 −1，级数在该点收敛到 0',
    checkX: 1,
  },
  {
    id: 'odd',
    name: '奇函数 f(x)=x',
    expr: 'x',
    period: 2 * Math.PI,
    maxOrder: 20,
    kind: '常规',
    description: '奇函数：aₙ 恒为 0，只有正弦项 bₙ = 2(−1)ⁿ⁺¹/n',
    checkX: 0,
  },
  {
    id: 'even',
    name: '偶函数 f(x)=x²',
    expr: 'x**2',
    period: 2 * Math.PI,
    maxOrder: 20,
    kind: '常规',
    description: '偶函数：bₙ 恒为 0，只有余弦项 aₙ = 4(−1)ⁿ/n²，常数项 a₀/2 = π²/3',
    checkX: 0,
  },
  {
    id: 'singular',
    name: '反例 f(x)=1/x',
    expr: '1/x',
    period: 2 * Math.PI,
    maxOrder: 12,
    kind: '反例',
    description: '区间内有奇点：广义积分不收敛，傅里叶系数不可得',
    checkX: 0,
  },
  {
    id: 'constant',
    name: '退化 f(x)=1',
    expr: '1',
    period: 2 * Math.PI,
    maxOrder: 8,
    kind: '退化',
    description: '退化情形：只有常数项 a₀/2 = 1，所有谐波系数都是 0',
    checkX: 0,
  },
]

/** 默认状态（同时也是分享链接的默认值） */
const DEFAULT_EXPR = 'sign(x)'
const DEFAULT_PERIOD = 2 * Math.PI
const DEFAULT_MAX_ORDER = 20
const DEFAULT_CHECK_X = 0

/** 非法表达式时的回退函数 */
const DEFAULT_FN: CompiledFn = compileExpression(DEFAULT_EXPR)

/* =====================================================
   三、数值计算：系数、部分和、误差、能量
   ===================================================== */

/** 积分网格的区间数（偶数，辛普森公式要求） */
const INTEGRATION_INTERVALS = 2048

/** 画图网格的点数（奇数，保证网格含中点） */
const DISPLAY_POINTS = 721

/** 动画一轮的时长（毫秒） */
const ANIMATION_DURATION_MS = 7000

/** 奇偶性判定的相对容差 */
const SYMMETRY_TOLERANCE = 1e-8

/** 「算不出来」的统一说法 */
const UNAVAILABLE = '不可得'

interface FourierAnalysis {
  /** 系数是否算得出来 */
  available: boolean
  /** 算不出来时的原因 */
  reason: string | null
  /** a₀（级数里的常数项是 a₀/2） */
  a0: number | null
  /** aₙ，an[n-1] 对应 n = 1, 2, … */
  an: number[]
  /** bₙ，bn[n-1] 对应 n = 1, 2, … */
  bn: number[]
  /** 画图网格的横坐标 */
  gridX: number[]
  /** 画图网格上的原函数值（周期延拓后的值） */
  gridF: number[]
  /** 网格点上是否为间断点 */
  gridJump: boolean[]
  /** partial[n] 是 n 阶部分和在画图网格上的取值 */
  partial: number[][]
  /** maxError[n] 是 n 阶部分和的最大逐点误差（连续点上） */
  maxError: number[]
  /** 原函数的平均平方 ⟨f²⟩ */
  energyTotal: number | null
  /** energyPartial[n] 是 n 阶部分和的平均平方（由系数按 Parseval 得到） */
  energyPartial: number[]
  /** 系数结构：只有正弦项 / 只有余弦项 / 两者都有 / 只有常数项 */
  symmetry: '正弦型' | '余弦型' | '一般型' | '常数型'
}

/** 复合辛普森公式：区间数必须是偶数 */
function integrateSimpson(ys: number[], h: number): number {
  const last = ys.length - 1
  let sum = ys[0] + ys[last]
  for (let i = 1; i < last; i += 1) {
    sum += ys[i] * (i % 2 === 1 ? 4 : 2)
  }
  return (sum * h) / 3
}

/**
 * 复合辛普森积分前的「中点约定」修正。
 *
 * 间断点上 f 的取值本身没有意义（傅里叶级数在那里收敛到左右极限的平均值），
 * 但辛普森公式仍给这个节点一个不为零的权重，直接用会让积分带上 O(h) 的误差。
 * 这里把被两个大跳变夹住、两侧却各自平坦的孤立节点，换成左右邻居的平均值，
 * 相当于用「左右极限的平均值」这个代表元，积分值因此保持正确。
 */
function applyMidpointConvention(ys: number[]): number[] {
  const n = ys.length
  if (n < 5) return ys
  const fixed = [...ys]
  let scale = 0
  for (const value of ys) scale = Math.max(scale, Math.abs(value))
  const eps = scale * 1e-12 + 1e-300
  for (let k = 2; k <= n - 3; k += 1) {
    const leftJump = Math.abs(ys[k] - ys[k - 1])
    const rightJump = Math.abs(ys[k + 1] - ys[k])
    const flatLeft = Math.abs(ys[k - 1] - ys[k - 2])
    const flatRight = Math.abs(ys[k + 2] - ys[k + 1])
    if (leftJump > 8 * (flatLeft + eps) && rightJump > 8 * (flatRight + eps)) {
      fixed[k] = (ys[k - 1] + ys[k + 1]) / 2
    }
  }
  return fixed
}

/** 分位数（输入不会被修改） */
function percentile(values: number[], q: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const index = Math.min(sorted.length - 1, Math.max(0, Math.round(q * (sorted.length - 1))))
  return sorted[index]
}

/** 把 x 折回一个周期 [-L, L) —— 傅里叶级数对应的是 f 的周期延拓 */
function wrapToPeriod(x: number, L: number): number {
  const period = 2 * L
  let wrapped = x - period * Math.floor((x + L) / period)
  if (wrapped >= L) wrapped -= period
  return wrapped
}

/**
 * 计算一个函数的傅里叶级数数据。
 *
 * 系数用复合辛普森公式在 [-L, L] 上积分得到；
 * 部分和按阶数逐项累加；
 * 最大逐点误差在画图网格的连续点上取（间断点处级数只收敛到左右极限的平均值，
 * 把它算进误差会让最大误差永远降不下来）；
 * 能量占比用 Parseval 等式：部分和平均平方 ÷ 原函数平均平方。
 */
function computeAnalysis(fn: CompiledFn, period: number, maxOrder: number): FourierAnalysis {
  const L = period / 2
  const N = INTEGRATION_INTERVALS
  const h = (2 * L) / N

  // 积分网格
  const xs: number[] = []
  const vs: number[] = []
  for (let k = 0; k <= N; k += 1) {
    const x = -L + k * h
    xs.push(x)
    vs.push(fn(x))
  }

  const empty: FourierAnalysis = {
    available: false,
    reason: null,
    a0: null,
    an: [],
    bn: [],
    gridX: [],
    gridF: [],
    gridJump: [],
    partial: [],
    maxError: [],
    energyTotal: null,
    energyPartial: [],
    symmetry: '一般型',
  }

  // 奇点检查：出现无穷 / 未定义值，积分无从谈起
  if (vs.some((v) => !Number.isFinite(v))) {
    return {
      ...empty,
      reason: '函数在积分区间内有奇点（出现无穷或未定义值），广义积分不收敛',
    }
  }

  // 尖峰检查：最大值远超 99% 分位，多半是奇点附近的数值爆炸
  const magnitudes = vs.map((v) => Math.abs(v))
  const peak = magnitudes.length > 0 ? Math.max(...magnitudes) : 0
  const bulk = percentile(magnitudes, 0.99)
  if (peak > 100 * Math.max(bulk, 1e-12)) {
    return {
      ...empty,
      reason: '函数在积分区间内出现尖锐奇点，数值积分不可靠，傅里叶系数不可得',
    }
  }

  // 系数：每个被积函数各自做一次中点约定修正后再积分
  const a0 = integrateSimpson(applyMidpointConvention(vs), h) / L
  const an: number[] = []
  const bn: number[] = []
  for (let n = 1; n <= maxOrder; n += 1) {
    const factor = (n * Math.PI) / L
    const cosValues = xs.map((x) => Math.cos(factor * x))
    const sinValues = xs.map((x) => Math.sin(factor * x))
    an.push(integrateSimpson(applyMidpointConvention(vs.map((v, i) => v * cosValues[i])), h) / L)
    bn.push(integrateSimpson(applyMidpointConvention(vs.map((v, i) => v * sinValues[i])), h) / L)
  }

  // 画图网格：画的是 f 的周期延拓，这样能看到接缝处的跳跃
  const gridX: number[] = []
  const gridF: number[] = []
  const gridJump: boolean[] = []
  const step = (2 * L) / (DISPLAY_POINTS - 1)
  const probe = Math.max(1e-6, L * 1e-6)
  for (let k = 0; k < DISPLAY_POINTS; k += 1) {
    const x = -L + k * step
    gridX.push(x)
    gridF.push(fn(wrapToPeriod(x, L)))
    // 间断点判定：左右极限之差远超函数的整体幅度
    const left = fn(wrapToPeriod(x - probe, L))
    const right = fn(wrapToPeriod(x + probe, L))
    if (!Number.isFinite(left) || !Number.isFinite(right)) {
      gridJump.push(true)
      continue
    }
    // 间断点的判据：左右极限之差远超函数自身的量级（光滑函数的差是 O(探针宽度)）
    const scale = Math.abs(left) + Math.abs(right) + 1
    gridJump.push(Math.abs(right - left) > 1e-3 * scale)
  }

  // 部分和逐阶累加
  const partial: number[][] = []
  const maxError: number[] = []
  const energyPartial: number[] = []
  const constant = a0 / 2
  const base = gridX.map(() => constant)
  partial.push(base)
  maxError.push(peakError(base))
  energyPartial.push(constant * constant)

  let energy = constant * constant
  for (let n = 1; n <= maxOrder; n += 1) {
    const factor = (n * Math.PI) / L
    const previous = partial[n - 1]
    const current = gridX.map((x, i) => {
      const term = an[n - 1] * Math.cos(factor * x) + bn[n - 1] * Math.sin(factor * x)
      return previous[i] + term
    })
    partial.push(current)
    maxError.push(peakError(current))
    energy += 0.5 * (an[n - 1] * an[n - 1] + bn[n - 1] * bn[n - 1])
    energyPartial.push(energy)
  }

  // 平均平方 ⟨f²⟩
  const squares = applyMidpointConvention(vs.map((v) => v * v))
  const energyTotal = integrateSimpson(squares, h) / (2 * L)

  // 系数结构
  const maxA = an.length > 0 ? Math.max(...an.map((v) => Math.abs(v))) : 0
  const maxB = bn.length > 0 ? Math.max(...bn.map((v) => Math.abs(v))) : 0
  const scale = Math.max(maxA, maxB)
  const tolerance = SYMMETRY_TOLERANCE * Math.max(scale, 1e-12)
  let symmetry: FourierAnalysis['symmetry'] = '一般型'
  if (maxA <= tolerance && maxB <= tolerance) symmetry = '常数型'
  else if (maxA <= tolerance) symmetry = '正弦型'
  else if (maxB <= tolerance) symmetry = '余弦型'

  return {
    available: true,
    reason: null,
    a0,
    an,
    bn,
    gridX,
    gridF,
    gridJump,
    partial,
    maxError,
    energyTotal,
    energyPartial,
    symmetry,
  }

  /** 连续点上的最大逐点误差 */
  function peakError(curve: number[]): number {
    let peak = 0
    for (let i = 0; i < curve.length; i += 1) {
      if (gridJump[i]) continue
      const diff = Math.abs(gridF[i] - curve[i])
      if (diff > peak) peak = diff
    }
    return peak
  }
}

/** 在 x 处取周期延拓的左右极限 */
function oneSidedLimits(
  fn: CompiledFn,
  x: number,
  L: number
): {
  left: number
  right: number
} | null {
  const probe = Math.max(1e-6, L * 1e-6)
  const left = fn(wrapToPeriod(x - probe, L))
  const right = fn(wrapToPeriod(x + probe, L))
  if (!Number.isFinite(left) || !Number.isFinite(right)) return null
  return { left, right }
}

export default function FourierSeries() {
  // 分享状态：函数、周期、最大阶数与检查点编码进 URL，复制链接即可复现这张图。
  // 链接里的值先过一遍本页的校验与控件范围，坏链接回退到默认而不是把页面带进报错态。
  const { initial: shared, publish: publishShare } = useShareState({
    f: DEFAULT_EXPR,
    p: DEFAULT_PERIOD,
    n: DEFAULT_MAX_ORDER,
    c: DEFAULT_CHECK_X,
  })

  const sharedExpr = useMemo(() => {
    try {
      compileExpression(shared.f)
      return shared.f
    } catch {
      return DEFAULT_EXPR
    }
  }, [shared.f])

  const sharedPeriod = Math.min(50, Math.max(0.5, shared.p))
  const sharedMaxOrder = Math.round(Math.min(40, Math.max(1, shared.n)))
  const sharedCheckX = Math.min(1000, Math.max(-1000, shared.c))

  const [exprText, setExprText] = useState(sharedExpr)
  const [period, setPeriod] = useState(sharedPeriod)
  const [maxOrder, setMaxOrder] = useState(sharedMaxOrder)
  const [checkX, setCheckX] = useState(sharedCheckX)

  // 用户当前缩放 / 平移后的视图；换函数或换周期时回到自动定标
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 动画：进度 0→1 对应逐阶叠加部分和
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(1)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)

  // 表达式编译：非法输入回退到默认函数，并给出提示
  const compiled = useMemo(() => {
    try {
      return { fn: compileExpression(exprText), error: null as string | null }
    } catch (error) {
      const message =
        error instanceof ExpressionError ? error.message : '表达式无法解析，请检查输入'
      return { fn: null as CompiledFn | null, error: message }
    }
  }, [exprText])

  const activeFn = compiled.fn ?? DEFAULT_FN
  const activeExpr = compiled.fn ? exprText : DEFAULT_EXPR

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      f: activeExpr,
      p: period,
      n: maxOrder,
      c: checkX,
    })
  }, [activeExpr, period, maxOrder, checkX, publishShare])

  // 换函数 / 换周期时回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [activeExpr, period])

  const analysis = useMemo(
    () => computeAnalysis(activeFn, period, maxOrder),
    [activeFn, period, maxOrder]
  )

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

  const applyProgress = useCallback((value: number) => {
    const next = Math.min(1, Math.max(0, value))
    progressRef.current = next
    setProgress(next)
  }, [])

  const togglePlay = () => {
    if (!analysis.available) return
    if (!isPlaying && progressRef.current >= 1) applyProgress(0)
    setIsPlaying((prev) => !prev)
  }

  const resetAnimation = () => {
    setIsPlaying(false)
    applyProgress(0)
  }

  const seek = (value: number) => {
    setIsPlaying(false)
    applyProgress(value)
  }

  /** 当前显示的阶数：进度 0→1 对应 0→maxOrder */
  const currentOrder = Math.min(maxOrder, Math.floor(progress * (maxOrder + 1)))

  // 检查点处的左右极限（周期延拓意义下）
  const limits = useMemo(() => {
    if (!analysis.available) return null
    return oneSidedLimits(activeFn, checkX, period / 2)
  }, [analysis.available, activeFn, checkX, period])

  const jumpSize = limits ? Math.abs(limits.right - limits.left) : 0
  const hasJump = limits !== null && jumpSize > 1e-3
  const jumpAverage = limits ? (limits.left + limits.right) / 2 : null

  /** 检查点处的部分和取值（直接按系数求，比在网格上插值准） */
  const valueAtCheck = useMemo(() => {
    if (!analysis.available || analysis.a0 === null) return null
    const factor = Math.PI / (period / 2)
    let sum = analysis.a0 / 2
    for (let n = 1; n <= currentOrder; n += 1) {
      const a = analysis.an[n - 1]
      const b = analysis.bn[n - 1]
      if (a === undefined || b === undefined) break
      sum += a * Math.cos(n * factor * checkX) + b * Math.sin(n * factor * checkX)
    }
    return sum
  }, [analysis, currentOrder, checkX, period])

  /** 默认视野：框住一个周期，y 轴取原函数与最高阶部分和的稳健范围 */
  const defaultView = useMemo(() => {
    if (!analysis.available) return null
    const L = period / 2
    const values: number[] = []
    for (let i = 0; i < analysis.gridF.length; i += 1) {
      if (Number.isFinite(analysis.gridF[i])) values.push(analysis.gridF[i])
    }
    const top = analysis.partial[analysis.partial.length - 1]
    if (top) {
      for (let i = 0; i < top.length; i += 1) {
        if (Number.isFinite(top[i])) values.push(top[i])
      }
    }
    if (values.length === 0) {
      return { x: [-L, L] as [number, number], y: [-1, 1] as [number, number] }
    }
    let low = percentile(values, 0.02)
    let high = percentile(values, 0.98)
    if (high - low < 1e-6) {
      low = Math.min(...values)
      high = Math.max(...values)
    }
    const pad = Math.max((high - low) * 0.12, 1e-3)
    return {
      x: [-L, L] as [number, number],
      y: [low - pad, high + pad] as [number, number],
    }
  }, [analysis, period])

  /* ---------------- 绘图数据 ---------------- */

  const plotData = useMemo<Trace[]>(() => {
    const traces: Trace[] = []
    if (!analysis.available) {
      // 系数算不出来时，仍然把原函数画出来（奇点附近按稳健范围截断，免得画面被拉爆）
      const xs: number[] = []
      const ys: (number | null)[] = []
      const L = period / 2
      const step = (2 * L) / (DISPLAY_POINTS - 1)
      const raw: number[] = []
      for (let k = 0; k < DISPLAY_POINTS; k += 1) {
        const x = -L + k * step
        xs.push(x)
        const value = activeFn(wrapToPeriod(x, L))
        raw.push(value)
      }
      const finite = raw.filter((v) => Number.isFinite(v))
      const bound = Math.max(
        percentile(
          finite.map((v) => Math.abs(v)),
          0.9
        ),
        1e-6
      )
      for (let k = 0; k < DISPLAY_POINTS; k += 1) {
        const value = raw[k]
        if (!Number.isFinite(value)) {
          ys.push(null)
          continue
        }
        ys.push(Math.max(-bound, Math.min(bound, value)))
      }
      traces.push({
        x: xs,
        y: ys,
        type: 'scatter',
        mode: 'lines',
        name: 'f(x)',
        line: { color: CINNABAR, width: 2.4 },
        hovertemplate: 'f(%{x:.4f}) = %{y:.4f}<extra></extra>',
      })
      return traces
    }

    // 原函数
    traces.push({
      x: analysis.gridX,
      y: analysis.gridF,
      type: 'scatter',
      mode: 'lines',
      name: 'f(x)',
      line: { color: CINNABAR, width: 2.4 },
      hovertemplate: 'f(%{x:.4f}) = %{y:.4f}<extra></extra>',
    })

    // 前两阶部分和淡出显示，体现「逐阶叠加」
    const ghosts: Array<{ order: number; color: string; width: number; opacity: number }> = [
      { order: currentOrder - 2, color: INK_3, width: 1.1, opacity: 0.4 },
      { order: currentOrder - 1, color: AZURITE, width: 1.4, opacity: 0.6 },
    ]
    ghosts.forEach((ghost) => {
      if (ghost.order < 0) return
      const curve = analysis.partial[ghost.order]
      if (!curve) return
      traces.push({
        x: analysis.gridX,
        y: curve,
        type: 'scatter',
        mode: 'lines',
        name: `S${ghost.order}(x)`,
        line: { color: ghost.color, width: ghost.width },
        opacity: ghost.opacity,
        hovertemplate: `S${ghost.order}(%{x:.4f}) = %{y:.4f}<extra></extra>`,
      })
    })

    // 当前部分和
    const current = analysis.partial[currentOrder]
    if (current) {
      traces.push({
        x: analysis.gridX,
        y: current,
        type: 'scatter',
        mode: 'lines',
        name: `S${currentOrder}(x)`,
        line: { color: INDIGO, width: 2.4 },
        hovertemplate: `S${currentOrder}(%{x:.4f}) = %{y:.4f}<extra></extra>`,
      })

      // 逐点误差（右侧纵轴）
      const errors = analysis.gridX.map((_, i) => analysis.gridF[i] - current[i])
      traces.push({
        x: analysis.gridX,
        y: errors,
        type: 'scatter',
        mode: 'lines',
        name: '误差 f − S_N',
        yaxis: 'y3',
        line: { color: GAMBOGE, width: 1.6 },
        hovertemplate: 'f − S_N = %{y:.5f}<extra></extra>',
      })
    }

    // 系数频谱
    const ns = analysis.an.map((_, i) => i + 1)
    traces.push({
      x: ns,
      y: analysis.an.map((v) => Math.abs(v)),
      type: 'bar',
      name: '|aₙ|',
      xaxis: 'x2',
      yaxis: 'y2',
      marker: { color: MALACHITE },
      hovertemplate: 'n = %{x}<br>|aₙ| = %{y:.5f}<extra></extra>',
    })
    traces.push({
      x: ns,
      y: analysis.bn.map((v) => Math.abs(v)),
      type: 'bar',
      name: '|bₙ|',
      xaxis: 'x2',
      yaxis: 'y2',
      marker: { color: PURPLE },
      hovertemplate: 'n = %{x}<br>|bₙ| = %{y:.5f}<extra></extra>',
    })

    return traces
  }, [analysis, currentOrder, period, activeFn])

  /* ---------------- 标注与辅助线 ---------------- */

  const annotations = useMemo<Annotation[]>(() => {
    const items: Annotation[] = []
    if (!analysis.available) return items

    // 间断点：标出左右极限与平均值
    if (hasJump && limits && jumpAverage !== null) {
      items.push({
        ...labelStyle(MALACHITE),
        xref: 'x',
        yref: 'paper',
        x: checkX,
        y: 1,
        xanchor: 'center',
        yanchor: 'bottom',
        text: `x₀ = ${fmt(checkX, 3)}：左极限 ${fmt(limits.left, 3)}，右极限 ${fmt(
          limits.right,
          3
        )}，平均值 ${fmt(jumpAverage, 3)}`,
      })
    }

    // 频谱上标出当前阶数
    items.push({
      ...labelStyle(CINNABAR),
      xref: 'x2',
      yref: 'paper',
      x: currentOrder,
      y: 0.3,
      xanchor: 'center',
      yanchor: 'bottom',
      text: `当前阶数 N = ${currentOrder}`,
    })

    return items
  }, [analysis.available, hasJump, limits, jumpAverage, checkX, currentOrder])

  const shapes = useMemo<Shape[]>(() => {
    const items: Shape[] = []
    if (!analysis.available) return items

    // 间断点竖线
    if (hasJump) {
      items.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: checkX,
        x1: checkX,
        y0: 0.42,
        y1: 1,
        line: { color: MALACHITE, width: 1.4, dash: 'dot' },
      })
    }

    // 频谱上当前阶数的位置
    items.push({
      type: 'line',
      xref: 'x2',
      yref: 'paper',
      x0: currentOrder,
      x1: currentOrder,
      y0: 0,
      y1: 0.3,
      line: { color: CINNABAR, width: 1.4, dash: 'dot' },
    })

    return items
  }, [analysis.available, hasJump, checkX, currentOrder])

  const layout = useMemo<Record<string, unknown>>(() => {
    const L = period / 2
    return {
      uirevision: `fourier-${activeExpr}-${period}`,
      showlegend: false,
      hovermode: 'closest',
      dragmode: 'pan',
      autosize: true,
      margin: { t: 46, r: 74, b: 58, l: 68 },
      barmode: 'group' as const,
      xaxis: axisWithView(
        {
          title: { text: 'x' },
          domain: [0, 1],
          anchor: 'y',
          zeroline: false,
          showspikes: false,
        },
        viewRange?.x ?? defaultView?.x ?? [-L, L]
      ),
      yaxis: axisWithView(
        {
          title: { text: 'f(x) 与部分和 S_N(x)' },
          domain: [0.42, 1],
          anchor: 'x',
          zeroline: true,
          showspikes: false,
        },
        viewRange?.y ?? defaultView?.y
      ),
      // 误差用右侧纵轴，与 f(x) 共用横向视野
      yaxis3: {
        title: { text: '误差 f − S_N' },
        overlaying: 'y',
        side: 'right',
        anchor: 'x',
        zeroline: false,
        showspikes: false,
      },
      // 下半幅：系数频谱
      xaxis2: {
        title: { text: '谐波次数 n' },
        domain: [0, 1],
        anchor: 'y2',
        zeroline: true,
      },
      yaxis2: {
        title: { text: '|aₙ| 与 |bₙ|' },
        domain: [0, 0.3],
        anchor: 'x2',
        zeroline: true,
      },
      annotations,
      shapes,
    }
  }, [activeExpr, period, viewRange, defaultView, annotations, shapes])

  /* ---------------- 读数 ---------------- */

  const renderReadout = () => {
    const a0 = analysis.a0
    const half = a0 === null ? null : a0 / 2
    const maxError = analysis.maxError[currentOrder] ?? null
    const previousError = currentOrder > 0 ? (analysis.maxError[currentOrder - 1] ?? null) : null
    const errorFell = maxError !== null && previousError !== null ? maxError < previousError : null
    const energyTotal = analysis.energyTotal
    const energyPartial = analysis.energyPartial[currentOrder] ?? null
    const ratio =
      energyTotal !== null && energyTotal > 0 && energyPartial !== null
        ? energyPartial / energyTotal
        : null

    const coefficientCell = (index: number) => {
      const a = analysis.an[index]
      const b = analysis.bn[index]
      if (a === undefined || b === undefined) {
        return (
          <span className="viz-readout-cell">
            a{index + 1} = {UNAVAILABLE}，b{index + 1} = {UNAVAILABLE}
          </span>
        )
      }
      return (
        <span className="viz-readout-cell">
          a{index + 1} = <b>{fmt(a, 4)}</b>，b{index + 1} = <b>{fmt(b, 4)}</b>
        </span>
      )
    }

    return (
      <div className="viz-readout" aria-label="傅里叶级数的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前部分和</span>
          <span className="viz-readout-formula">
            S_N(x) = a₀/2 + Σₙ₌₁ᴺ [aₙcos(nω₀x) + bₙsin(nω₀x)]，ω₀ = 2π/T
          </span>
        </div>

        <span className="viz-readout-side" style={{ color: INDIGO }}>
          阶数与周期
        </span>
        <span className="viz-readout-cell">
          当前阶数 N = <b>{currentOrder}</b>（最大 {maxOrder} 阶）
        </span>
        <span className="viz-readout-cell">
          周期 T = <b>{fmt(period, 4)}</b>，ω₀ = <b>{fmt((2 * Math.PI) / period, 4)}</b>
        </span>

        <span className="viz-readout-side" style={{ color: CINNABAR }}>
          系数
        </span>
        <span className="viz-readout-cell">
          a₀/2 = <b>{half === null ? UNAVAILABLE : fmt(half, 4)}</b>
        </span>
        {coefficientCell(0)}
        {coefficientCell(1)}

        <span className="viz-readout-side" style={{ color: GAMBOGE }}>
          误差与能量
        </span>
        <span
          className={'viz-readout-cell ' + (errorFell === null ? '' : errorFell ? 'ok' : 'bad')}
        >
          最大逐点误差 = <b>{maxError === null ? UNAVAILABLE : fmt(maxError, 5)}</b>
          {errorFell === null
            ? '（第 0 阶无从比较）'
            : errorFell
              ? '（较 N−1 阶下降 ✓）'
              : '（较 N−1 阶未下降 ✗）'}
        </span>
        <span className={'viz-readout-cell ' + (ratio !== null && ratio > 0.9 ? 'ok' : '')}>
          能量占比 E_N/E = <b>{ratio === null ? UNAVAILABLE : `${(ratio * 100).toFixed(1)}%`}</b>
        </span>

        <span className="viz-readout-side" style={{ color: MALACHITE }}>
          结构与极限
        </span>
        <span className="viz-readout-cell">
          系数结构：<b>{analysis.available ? analysis.symmetry : UNAVAILABLE}</b>
        </span>
        <span
          className={
            'viz-readout-cell ' +
            (!hasJump
              ? ''
              : valueAtCheck !== null &&
                  jumpAverage !== null &&
                  Math.abs(valueAtCheck - jumpAverage) < 1e-2
                ? 'ok'
                : 'bad')
          }
        >
          {hasJump && limits && jumpAverage !== null
            ? `x₀ = ${fmt(checkX, 3)} 处左右极限 ${fmt(limits.left, 3)} / ${fmt(
                limits.right,
                3
              )}，级数收敛到 ${fmt(jumpAverage, 3)}，实测 S_N(x₀) = ${fmt(valueAtCheck, 4)}`
            : `x₀ = ${fmt(checkX, 3)} 处连续（左右极限一致）`}
        </span>
      </div>
    )
  }

  /* ---------------- 状态文案（全部由数据判断） ---------------- */

  const statusText = (() => {
    if (!analysis.available) {
      return `傅里叶系数${UNAVAILABLE}：${analysis.reason ?? '输入的函数无法处理'}`
    }
    if (hasJump) {
      return `x₀ = ${fmt(checkX, 3)} 处有跳跃间断：级数收敛到左右极限的平均值 ${fmt(
        jumpAverage ?? 0,
        3
      )}`
    }
    if (analysis.symmetry === '正弦型') return '奇函数：只有正弦项 bₙ，余弦项 aₙ 恒为 0'
    if (analysis.symmetry === '余弦型') return '偶函数：只有余弦项 aₙ，正弦项 bₙ 恒为 0'
    if (analysis.symmetry === '常数型') return '常数函数：只有常数项 a₀/2，所有谐波系数为 0'
    return '一般情形：正弦项与余弦项同时出现'
  })()

  const errorTrendNote = (() => {
    if (!analysis.available || currentOrder === 0) return null
    const now = analysis.maxError[currentOrder]
    const before = analysis.maxError[currentOrder - 1]
    if (now === undefined || before === undefined) return null
    if (now < before) return null
    return (
      <p className="viz-note">
        阶数从 {currentOrder - 1} 增加到 {currentOrder} 后，最大逐点误差没有下降（
        {fmt(before, 5)} → {fmt(now, 5)}）。若函数在区间内有跳跃间断，这是 Gibbs
        现象的典型表现：间断点附近的部分和会出现高度大致固定（约占跳变量的一小部分）
        的过冲，误差因此不会随阶数趋于零；而间断点处的级数值仍收敛到左右极限的平均值。
      </p>
    )
  })()

  const subtitle = (() => {
    if (!analysis.available) {
      return `f(x) = ${activeExpr}：${analysis.reason ?? '系数不可得'}`
    }
    const half = analysis.a0 === null ? UNAVAILABLE : fmt(analysis.a0 / 2, 4)
    return `f(x) = ${activeExpr}，周期 T = ${fmt(period, 4)}：常数项 a₀/2 = ${half}；上图是第 ${currentOrder} 阶部分和与原函数的逐点比较，下图是系数频谱`
  })()

  const applyPreset = (preset: Preset) => {
    setExprText(preset.expr)
    setPeriod(preset.period)
    setMaxOrder(preset.maxOrder)
    setCheckX(preset.checkX)
    setIsPlaying(false)
    applyProgress(1)
  }

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '傅里叶级数' },
        ]}
        title="傅里叶级数可视化"
      />

      <VisualizationWorkspace
        visualizationTitle="傅里叶级数与部分和"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="选择函数、周期与最大阶数"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!analysis.available}
                >
                  {isPlaying ? '暂停' : '播放逐阶叠加'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={!analysis.available}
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
                  <label>阶数推进</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={!analysis.available}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <div className="form-section-title">预设示例</div>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    className={
                      'limit-example-chip ' +
                      (activeExpr === preset.expr &&
                      Math.abs(period - preset.period) < 1e-9 &&
                      maxOrder === preset.maxOrder
                        ? 'active'
                        : '')
                    }
                    onClick={() => applyPreset(preset)}
                    title={preset.description}
                  >
                    <span className="limit-example-name">
                      {preset.name}
                      <span style={{ marginLeft: '0.5rem', fontSize: '0.7rem' }}>
                        [{preset.kind}]
                      </span>
                    </span>
                    <span className="limit-example-desc">{preset.description}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-section">
              <div className="form-group">
                <label>函数 f(x)</label>
                <input
                  type="text"
                  value={exprText}
                  onChange={(e) => setExprText(e.target.value)}
                  placeholder="例如: x, x**2, sign(x), exp(x)"
                />
                {compiled.error && (
                  <p className="form-helper" style={{ color: 'var(--error)' }}>
                    {compiled.error}；已回退到默认函数 {DEFAULT_EXPR}。
                  </p>
                )}
              </div>

              <div className="form-group">
                <label>周期 T（默认 2π）</label>
                <div className="slider-container">
                  <input
                    type="number"
                    min="0.5"
                    max="50"
                    step="0.1"
                    value={period}
                    onChange={(e) => {
                      const next = parseFloat(e.target.value)
                      if (Number.isFinite(next)) {
                        setPeriod(Math.min(50, Math.max(0.5, next)))
                      }
                    }}
                  />
                  <span className="slider-value">{fmt(period, 3)}</span>
                </div>
              </div>

              <div className="form-group">
                <label>最大阶数 N_max</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="1"
                    max="40"
                    step="1"
                    value={maxOrder}
                    onChange={(e) => setMaxOrder(parseInt(e.target.value, 10))}
                  />
                  <span className="slider-value">{maxOrder}</span>
                </div>
              </div>

              <div className="form-group">
                <label>当前阶数 N</label>
                <div className="slider-container">
                  <input
                    type="number"
                    min="0"
                    max={maxOrder}
                    step="1"
                    value={currentOrder}
                    onChange={(e) => {
                      const next = parseInt(e.target.value, 10)
                      if (Number.isFinite(next)) {
                        seek(Math.min(maxOrder, Math.max(0, next)) / maxOrder)
                      }
                    }}
                  />
                  <span className="slider-value">S{currentOrder}(x)</span>
                </div>
              </div>

              <div className="form-group">
                <label>间断点检查位置 x₀</label>
                <input
                  type="number"
                  step="0.1"
                  value={checkX}
                  onChange={(e) => {
                    const next = parseFloat(e.target.value)
                    if (Number.isFinite(next)) {
                      setCheckX(Math.min(1000, Math.max(-1000, next)))
                    }
                  }}
                />
              </div>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {compiled.error && (
              <ErrorState
                message={`表达式无法解析：${compiled.error}。已回退到默认函数 ${DEFAULT_EXPR}。`}
              />
            )}
            <VisualizationCard
              title="傅里叶级数与部分和"
              subtitle={subtitle}
              rightAction={
                <div className="limit-status-badge-wrapper">
                  <span
                    className={
                      'limit-status-badge ' +
                      (analysis.available && !hasJump ? 'success' : 'warning')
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
                  <Plot
                    data={plotData as unknown as PlotParams['data']}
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
          </>
        }
        infoPanels={
          <>
            <CollapsibleSection title="傅里叶级数公式与记号" defaultExpanded={true}>
              <p>设 f 的周期为 T，半周期 L = T/2，基频 ω₀ = 2π/T，则</p>
              <p>f(x) ~ a₀/2 + Σₙ₌₁^∞ [ aₙ cos(nω₀x) + bₙ sin(nω₀x) ]</p>
              <p>
                a₀ = (1/L)∫₋ᴸ^ᴸ f(x)dx，aₙ = (1/L)∫₋ᴸ^ᴸ f(x)cos(nω₀x)dx，bₙ = (1/L)∫₋ᴸ^ᴸ
                f(x)sin(nω₀x)dx
              </p>
              <p className="viz-note">
                注意常数项写成 a₀/2 而不是 a₀：f(x) ≡ 1 时 a₀ = 2，常数项才是 1。 系数在一个周期
                [-L, L] 上积分得到；本页用复合辛普森公式在本地完成数值 积分，不调用后端。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="当前系数与读数" defaultExpanded={true}>
              {!analysis.available ? (
                <p className="viz-note">
                  当前函数 f(x) = {activeExpr}：{analysis.reason ?? '系数不可得'}。 狄利克雷条件要求
                  f 在一个周期内有界、只有有限个间断点，且间断点处左右
                  极限存在；奇点会使广义积分不收敛，此时傅里叶系数根本不存在，只能记作 「
                  {UNAVAILABLE}」。
                </p>
              ) : (
                <div className="info-grid">
                  <div className="info-item">
                    <span>a₀/2（常数项）</span>
                    <span>{fmt((analysis.a0 ?? 0) / 2, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>a₁（余弦项）</span>
                    <span>{fmt(analysis.an[0] ?? 0, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>b₁（正弦项）</span>
                    <span>{fmt(analysis.bn[0] ?? 0, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>a₂</span>
                    <span>{fmt(analysis.an[1] ?? 0, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>b₂</span>
                    <span>{fmt(analysis.bn[1] ?? 0, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>最大逐点误差</span>
                    <span>{fmt(analysis.maxError[currentOrder] ?? 0, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>⟨f²⟩（原函数）</span>
                    <span>{fmt(analysis.energyTotal ?? 0, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>⟨S_N²⟩（部分和）</span>
                    <span>{fmt(analysis.energyPartial[currentOrder] ?? 0, 6)}</span>
                  </div>
                  <div className="info-item">
                    <span>能量占比</span>
                    <span>
                      {analysis.energyTotal && analysis.energyTotal > 0
                        ? `${(
                            ((analysis.energyPartial[currentOrder] ?? 0) / analysis.energyTotal) *
                            100
                          ).toFixed(2)}%`
                        : UNAVAILABLE}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>系数结构</span>
                    <span>{analysis.symmetry}</span>
                  </div>
                </div>
              )}
              {errorTrendNote}
            </CollapsibleSection>

            <CollapsibleSection title="奇偶性与间断点" defaultExpanded={true}>
              <p>
                <b>奇函数只含正弦项</b>：若 f(−x) = −f(x)，则在对称区间上 f(x)cos(nω₀x)
                是奇函数，积分为 0，故 aₙ ≡ 0，级数只剩正弦项（例如 f(x)=x 在 (-π, π) 上的展开 bₙ =
                2(−1)ⁿ⁺¹/n）。
              </p>
              <p>
                <b>偶函数只含余弦项</b>：若 f(−x) = f(x)，则 f(x)sin(nω₀x) 是奇函数， 积分为 0，故
                bₙ ≡ 0（例如 f(x)=x² 的展开只有 4(−1)ⁿcos(nx)/n² 与常数项 π²/3）。
              </p>
              <p>
                <b>间断点处收敛到左右极限的平均值</b>：若 f 在 x₀ 处有第一类间断点， 则部分和在 x₀
                处收敛到 (f(x₀⁻)+f(x₀⁺))/2，而不是 f(x₀) 的任意取值； 方波在 x=0 处的级数值就是
                (−1+1)/2 = 0。页面上把这一条做成可检查的 读数：调整「间断点检查位置
                x₀」，即可看到实测的 S_N(x₀) 落在平均值上。
              </p>
              <p>
                <b>Gibbs 现象</b>：间断点附近的部分和会出现固定高度的过冲（约占跳变量的
                9%），因此最大逐点误差不会随阶数趋于零，但过冲的宽度会越来越窄。
              </p>
              <p>
                <b>Parseval 等式</b>：⟨f²⟩ = (1/T)∫₋ᴸ^ᴸ f²dx = (a₀/2)² +
                (1/2)Σₙ₌₁^∞(aₙ²+bₙ²)，本页的「能量占比」正是用右端的有限和除以左端， 随阶数增加趋于
                100%。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                <span style={{ color: CINNABAR }}>━</span> 原函数 f(x)
                <br />
                <span style={{ color: INDIGO }}>━</span> 当前部分和 S_N(x)
                <br />
                <span style={{ color: AZURITE }}>━</span> 上一阶部分和 S_(N−1)(x)
                <br />
                <span style={{ color: INK_3 }}>━</span> 再上一阶部分和 S_(N−2)(x)
                <br />
                <span style={{ color: GAMBOGE }}>━</span> 逐点误差 f(x) − S_N(x)（右侧纵轴）
                <br />
                <span style={{ color: MALACHITE }}>▮</span> 频谱 |aₙ|（余弦系数）
                <br />
                <span style={{ color: PURPLE }}>▮</span> 频谱 |bₙ|（正弦系数）
                <br />
                <span style={{ color: MALACHITE }}>┆</span> 间断点位置 x₀
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
