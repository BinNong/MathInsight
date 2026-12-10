import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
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
  INK,
  INK_2,
  INK_3,
  MALACHITE,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'
import './ExperimentShared.css'

/**
 * 曲率与曲率半径。
 *
 * 全部数值计算都在页面内完成，不请求后端：
 * - 表达式由本页的 compileExpression 解析（白名单 + Function 构造），非法输入回退默认；
 * - 一阶、二阶导用中心差分，参数方程用 K = |x'y″ − y'x″| / (x'² + y'²)^{3/2}；
 * - 曲率中心在法线上、距曲线 R 处；K = 0 时密切圆退化为法线，R 不可得。
 *
 * 术语约定
 *   曲率 K：曲线在该点弯曲的快慢，等于单位弧长上切线转角的绝对值；
 *   曲率半径 R = 1/K：以该点为切点、与曲线有二阶接触的圆的半径（密切圆）；
 *   曲率中心：密切圆的圆心，落在法线上，距曲线点 R；
 *   有向曲率 κ：带符号的曲率，κ > 0 表示曲率中心在左侧法线方向。
 */

/* =====================================================
   一、表达式解析：白名单 + Function 构造
   ===================================================== */

/** 允许使用的函数名与实现；它们作为参数注入 Function 的作用域 */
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
const ALLOWED_CONSTANTS: Record<string, number> = {
  pi: Math.PI,
  E: Math.E,
}

const MAX_EXPR_LENGTH = 200

/** 表达式错误：消息直接展示给用户 */
class ExprError extends Error {}

/**
 * 把表达式编译成单变量函数。
 *
 * 安全做法：先做白名单检查（标识符必须在允许表内，其余字符只能是数字与运算符），
 * 再用 Function 构造一个只带白名单参数的函数体，运行时异常一律转成 NaN。
 */
function compileExpression(source: string, variable: string): (v: number) => number {
  const text = source.trim()
  if (!text) throw new ExprError('表达式不能为空')
  if (text.length > MAX_EXPR_LENGTH) {
    throw new ExprError(`表达式过长（最多 ${MAX_EXPR_LENGTH} 个字符）`)
  }

  // ^ 统一当作幂：转成 JS 的 **
  const normalized = text.replace(/\^/g, '**')

  const identifiers = normalized.match(/[A-Za-z_][A-Za-z0-9]*/g) ?? []
  const allowed = new Set<string>([
    variable,
    ...Object.keys(ALLOWED_FUNCTIONS),
    ...Object.keys(ALLOWED_CONSTANTS),
  ])
  for (const id of identifiers) {
    if (!allowed.has(id)) throw new ExprError(`不支持的符号「${id}」`)
  }

  // 去掉标识符后，剩下的只能是数字、运算符、括号与逗号
  const residue = normalized.replace(/[A-Za-z_][A-Za-z0-9_]*/g, '')
  if (!/^[0-9+\-*/().,\s]*$/.test(residue)) {
    throw new ExprError('表达式含有不允许的字符（只允许数字、+ − × ÷、括号与函数名）')
  }

  const names = [...Object.keys(ALLOWED_FUNCTIONS), ...Object.keys(ALLOWED_CONSTANTS)]
  const values = [...Object.values(ALLOWED_FUNCTIONS), ...Object.values(ALLOWED_CONSTANTS)]

  try {
    const factory = new Function(
      ...names,
      variable,
      `try { return (${normalized}) } catch (e) { return NaN }`
    ) as (...args: unknown[]) => number
    return (v: number) => factory(...values, v)
  } catch {
    throw new ExprError('表达式无法编译，请检查括号与运算符')
  }
}

/** 表达式能否编译（用于分享链接的初值校验） */
function isCompilable(source: string, variable: string): boolean {
  try {
    compileExpression(source, variable)
    return true
  } catch {
    return false
  }
}

/* =====================================================
   二、数值核心：中心差分求导与曲率
   ===================================================== */

/**
 * 差分步长的基准值。
 * 二阶中心差分的截断误差是 O(h²)，而舍入误差被 h² 放大，h 太小反而更糟；
 * 实测在 h = 1e-3·max(1,|x₀|) 时相对误差约 1e-6，取 1e-4 可到 1e-8 量级。
 */
const DIFF_STEP = 1e-4

/** 步长随自变量大小缩放，保证在远离原点处仍有足够的有效位 */
function stepFor(arg: number): number {
  return DIFF_STEP * Math.max(1, Math.abs(arg))
}

/** 一个采样点上的曲线数据（位置与前两阶导数） */
interface CurveEval {
  x: number
  y: number
  /** 一阶导数的 x 分量 */
  dx1: number
  /** 一阶导数的 y 分量 */
  dy1: number
  /** 二阶导数的 x 分量 */
  dx2: number
  /** 二阶导数的 y 分量 */
  dy2: number
  ok: boolean
  reason: string | null
}

/** 函数模式 y = f(x) 在 x₀ 处的取值与数值导数 */
function evalFunction(f: (v: number) => number, x0: number, h: number): CurveEval {
  const y0 = f(x0)
  const yMinus = f(x0 - h)
  const yPlus = f(x0 + h)
  if (!Number.isFinite(y0) || !Number.isFinite(yMinus) || !Number.isFinite(yPlus)) {
    return {
      x: x0,
      y: y0,
      dx1: NaN,
      dy1: NaN,
      dx2: NaN,
      dy2: NaN,
      ok: false,
      reason: '函数在该点附近没有定义（数值差分取不到值）',
    }
  }
  return {
    x: x0,
    y: y0,
    dx1: 1,
    dy1: (yPlus - yMinus) / (2 * h),
    dx2: 0,
    dy2: (yPlus - 2 * y0 + yMinus) / (h * h),
    ok: true,
    reason: null,
  }
}

/** 参数模式 x = φ(t), y = ψ(t) 在 t₀ 处的取值与数值导数 */
function evalParametric(
  px: (v: number) => number,
  py: (v: number) => number,
  t0: number,
  h: number
): CurveEval {
  const x0 = px(t0)
  const y0 = py(t0)
  const xMinus = px(t0 - h)
  const xPlus = px(t0 + h)
  const yMinus = py(t0 - h)
  const yPlus = py(t0 + h)
  const finite = [x0, y0, xMinus, xPlus, yMinus, yPlus].every(Number.isFinite)
  if (!finite) {
    return {
      x: x0,
      y: y0,
      dx1: NaN,
      dy1: NaN,
      dx2: NaN,
      dy2: NaN,
      ok: false,
      reason: '参数方程在该点附近没有定义（数值差分取不到值）',
    }
  }
  return {
    x: x0,
    y: y0,
    dx1: (xPlus - xMinus) / (2 * h),
    dy1: (yPlus - yMinus) / (2 * h),
    dx2: (xPlus - 2 * x0 + xMinus) / (h * h),
    dy2: (yPlus - 2 * y0 + yMinus) / (h * h),
    ok: true,
    reason: null,
  }
}

/** 曲率：有向曲率 κ 与曲率 K = |κ| */
function curvatureOf(evalr: CurveEval, mode: 'func' | 'param'): { K: number; kappa: number } {
  if (mode === 'func') {
    // y = f(x)：K = |y″| / (1 + y′²)^{3/2}
    const denominator = Math.pow(1 + evalr.dy1 * evalr.dy1, 1.5)
    const kappa = evalr.dy2 / denominator
    return { K: Math.abs(kappa), kappa }
  }
  // 参数方程：K = |x′y″ − y′x″| / (x′² + y′²)^{3/2}
  const speed2 = evalr.dx1 * evalr.dx1 + evalr.dy1 * evalr.dy1
  const speed = Math.sqrt(speed2)
  const kappa = (evalr.dx1 * evalr.dy2 - evalr.dy1 * evalr.dx2) / Math.pow(speed, 3)
  return { K: Math.abs(kappa), kappa }
}

/**
 * 尖点（不可导）检测：比较左右一阶差商之差随步长的变化。
 *
 * 光滑函数上 gap ≈ h·|f″|，步长减半时 gap 也跟着减半；
 * 尖点上 gap 不会随步长缩小（左右导数不同），所以用比值区分。
 */
function detectCornerFunction(f: (v: number) => number, x0: number, h: number): boolean {
  const gap = (step: number): number => {
    const y0 = f(x0)
    const left = (y0 - f(x0 - step)) / step
    const right = (f(x0 + step) - y0) / step
    return Math.abs(left - right)
  }
  const g1 = gap(h)
  const g2 = gap(h / 2)
  if (!Number.isFinite(g1) || !Number.isFinite(g2)) return false
  const slope = (f(x0 + h) - f(x0 - h)) / (2 * h)
  const scale = 1 + Math.abs(slope)
  if (g1 < 1e-7 * scale) return false
  return g2 > 0.75 * g1
}

/** 参数曲线的尖点检测：左右弦方向的夹角 */
function detectCornerParametric(
  px: (v: number) => number,
  py: (v: number) => number,
  t0: number,
  h: number
): boolean {
  const x0 = px(t0)
  const y0 = py(t0)
  const lx = x0 - px(t0 - h)
  const ly = y0 - py(t0 - h)
  const rx = px(t0 + h) - x0
  const ry = py(t0 + h) - y0
  const leftLen = Math.hypot(lx, ly)
  const rightLen = Math.hypot(rx, ry)
  if (leftLen < 1e-12 || rightLen < 1e-12) return false
  const cos = (lx * rx + ly * ry) / (leftLen * rightLen)
  return Math.acos(Math.min(1, Math.max(-1, cos))) > 0.35
}

/** 当前考察点的完整曲率信息 */
interface PointState {
  /** 点本身是否可取到 */
  available: boolean
  x: number
  y: number
  /** 单位切向量 */
  tangent: { x: number; y: number } | null
  /** 单位法向量（主法线方向） */
  normal: { x: number; y: number } | null
  /** 切线斜率；竖直切线为 Infinity */
  slope: number | null
  /** 曲率 K */
  K: number | null
  /** 曲率半径 R */
  R: number | null
  /** 有向曲率 κ */
  kappa: number | null
  /** 曲率中心 */
  center: { x: number; y: number } | null
  /** 数值误差估计：步长减半后 K 的变化量 */
  errK: number | null
  /** 二阶差分的舍入噪声量级 */
  noise: number
  /** 差分步长 */
  step: number
  status: 'ok' | 'zero' | 'undefined' | 'corner'
  message: string
}

/**
 * 二阶中心差分的舍入噪声量级：\u03b5\u00b7(|f(x+h)| + 2|f(x)| + |f(x-h)|) / h\u00b2。
 * 用它判断 K 是否只是噪声（直线段或拐点处的 K = 0）。
 */
function secondDiffNoise(values: number[], h: number): number {
  const magnitude = values.reduce((sum, value) => sum + Math.abs(value), 0)
  return (Number.EPSILON * magnitude) / (h * h)
}

/** 判定 K 是否在数值上等同于 0：绝对阈值 + 步长减半后的差 + 舍入噪声 */
function isZeroCurvature(K: number, errK: number, noise: number): boolean {
  const tolerance = Math.max(1e-9, 10 * errK, 3 * noise)
  return K <= tolerance
}

/** 计算某个参数位置上的完整曲率信息 */
function computePoint(
  mode: 'func' | 'param',
  f: (v: number) => number,
  px: (v: number) => number,
  py: (v: number) => number,
  p0: number
): PointState {
  const h = stepFor(p0)
  const empty: PointState = {
    available: false,
    x: NaN,
    y: NaN,
    tangent: null,
    normal: null,
    slope: null,
    K: null,
    R: null,
    kappa: null,
    center: null,
    errK: null,
    noise: 0,
    step: h,
    status: 'undefined',
    message: '该点不可得',
  }

  const evaluate = (step: number): CurveEval =>
    mode === 'func' ? evalFunction(f, p0, step) : evalParametric(px, py, p0, step)

  const evalr = evaluate(h)
  if (!evalr.ok) {
    return { ...empty, x: evalr.x, y: evalr.y, message: evalr.reason ?? '该点不可得' }
  }

  const corner =
    mode === 'func' ? detectCornerFunction(f, p0, h) : detectCornerParametric(px, py, p0, h)
  if (corner) {
    return {
      ...empty,
      x: evalr.x,
      y: evalr.y,
      step: h,
      status: 'corner',
      message: '左右切线不重合（尖点）：该点不可导，曲率不可得',
    }
  }

  const { K, kappa } = curvatureOf(evalr, mode)
  const fine = evaluate(h / 2)
  const errK = fine.ok ? Math.abs(K - curvatureOf(fine, mode).K) : null

  // 舍入噪声：二阶差分的分母是 h\u00b2，浮点误差被放大 h\u00b2 倍；再折算到 K 的尺度上
  const noise =
    mode === 'func'
      ? secondDiffNoise([f(p0 + h), f(p0), f(p0 - h)], h) / Math.pow(1 + evalr.dy1 * evalr.dy1, 1.5)
      : (Math.abs(evalr.dx1) * secondDiffNoise([px(p0 + h), px(p0), px(p0 - h)], h) +
          Math.abs(evalr.dy1) * secondDiffNoise([py(p0 + h), py(p0), py(p0 - h)], h)) /
        Math.pow(Math.hypot(evalr.dx1, evalr.dy1), 3)

  const speed = Math.hypot(evalr.dx1, evalr.dy1)
  if (!Number.isFinite(speed) || speed < 1e-12) {
    return {
      ...empty,
      x: evalr.x,
      y: evalr.y,
      step: h,
      status: 'undefined',
      message: '该点的速度为零（参数曲线的正则性不成立），曲率不可得',
    }
  }

  const tangent = { x: evalr.dx1 / speed, y: evalr.dy1 / speed }
  // 主法线：切线逆时针转 90°；有向曲率为负时曲率中心落在反方向
  const normal = { x: -tangent.y, y: tangent.x }
  // 切线斜率：dx1 接近 0 时是竖直切线，斜率为无穷
  const slope = Math.abs(evalr.dx1) < 1e-12 ? Infinity : evalr.dy1 / evalr.dx1

  if (isZeroCurvature(K, errK ?? 0, noise)) {
    return {
      available: true,
      x: evalr.x,
      y: evalr.y,
      tangent,
      normal,
      slope,
      K: 0,
      R: null,
      kappa: 0,
      center: null,
      errK,
      noise,
      step: h,
      status: 'zero',
      message: 'K = 0：曲线在此处是直线段，密切圆退化为法线，R 不可得（无穷大）',
    }
  }

  const R = 1 / K
  const center = {
    x: evalr.x + normal.x / kappa,
    y: evalr.y + normal.y / kappa,
  }

  return {
    available: true,
    x: evalr.x,
    y: evalr.y,
    tangent,
    normal,
    slope,
    K,
    R,
    kappa,
    center,
    errK,
    noise,
    step: h,
    status: 'ok',
    message: '曲率中心在法线上，距曲线 R 处',
  }
}

/* =====================================================
   三、预设
   ===================================================== */

interface Preset {
  key: string
  name: string
  desc: string
  mode: 'func' | 'param'
  f: string
  px: string
  py: string
  /** 参数区间下限（函数模式是 x，参数模式是 t） */
  a: number
  /** 参数区间上限 */
  b: number
}

const PRESETS: Preset[] = [
  {
    key: 'parabola',
    name: '抛物线 y = x²',
    desc: '顶点 x = 0 处曲率最大（K = 2，R = 1/2），离顶点越远越平缓',
    mode: 'func',
    f: 'x**2',
    px: '2*cos(t)',
    py: '2*sin(t)',
    a: -1.2,
    b: 0,
  },
  {
    key: 'sine',
    name: '正弦 y = sin x',
    desc: '曲率随位置周期变化；拐点处 K = 0，拱底处曲率最大（K = 1，R = 1）',
    mode: 'func',
    f: 'sin(x)',
    px: '2*cos(t)',
    py: '2*sin(t)',
    a: -Math.PI,
    b: -Math.PI / 2,
  },
  {
    key: 'line',
    name: '直线 y = 0.5x + 1',
    desc: '退化情形：K ≡ 0，密切圆退化为法线所在直线，R 不可得（无穷大）',
    mode: 'func',
    f: '0.5*x + 1',
    px: '2*cos(t)',
    py: '2*sin(t)',
    a: -2,
    b: 2,
  },
  {
    key: 'cubic',
    name: '立方 y = x³',
    desc: '拐点 x = 0 处 K = 0：曲线由上凹转为下凹，却没有有限的曲率半径',
    mode: 'func',
    f: 'x**3',
    px: '2*cos(t)',
    py: '2*sin(t)',
    a: -1,
    b: 0,
  },
  {
    key: 'abs',
    name: '反例：尖角 y = |x|',
    desc: '反例：x = 0 处左右导数是 −1 与 +1，不相等，该点不可导、曲率不可得',
    mode: 'func',
    f: 'abs(x)',
    px: '2*cos(t)',
    py: '2*sin(t)',
    a: -1,
    b: 0,
  },
  {
    key: 'exp',
    name: '指数 y = eˣ',
    desc: '斜率越大曲率越小：K = eˣ / (1 + e^{2x})^{3/2} 单调递减',
    mode: 'func',
    f: 'exp(x)',
    px: '2*cos(t)',
    py: '2*sin(t)',
    a: -2,
    b: 0,
  },
  {
    key: 'circle',
    name: '圆（参数方程）x = 2cos t',
    desc: '曲率恒为 K = 1/2，R = 2；曲率中心永远是圆心，密切圆就是它自己',
    mode: 'param',
    f: 'x**2',
    px: '2*cos(t)',
    py: '2*sin(t)',
    a: 0,
    b: 2 * Math.PI,
  },
  {
    key: 'cycloid',
    name: '摆线（参数方程）',
    desc: '经典例子：拱顶处 R = 4；尖点处速度为零，曲率不可得',
    mode: 'param',
    f: 'x**2',
    px: 't - sin(t)',
    py: '1 - cos(t)',
    a: 0.5,
    b: 5.5,
  },
]

/* =====================================================
   四、页面
   ===================================================== */

type Mode = 'func' | 'param'

/** 虚线样式 */
type DashStyle = 'solid' | 'dot' | 'dash' | 'longdash' | 'dashdot'

/** 一条 trace 的描述：只写本页真正用到的字段 */
interface Trace {
  x?: Array<number | null>
  y?: Array<number | null>
  type?: 'scatter'
  mode?: 'lines' | 'markers' | 'lines+markers'
  name?: string
  line?: { color?: string; width?: number; dash?: DashStyle }
  marker?: {
    color?: string
    size?: number
    symbol?: string
    line?: { color?: string; width?: number }
  }
  connectgaps?: boolean
  hoverinfo?: string
  showlegend?: boolean
}

/** 图上标注：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

const DEFAULT_F = 'x**2'
const DEFAULT_PX = '2*cos(t)'
const DEFAULT_PY = '2*sin(t)'
const DEFAULT_A = -1.2
const DEFAULT_B = 0

/** 分享链接里的数值钳制范围 */
const SHARED_LIMIT = 1e4

/** 一轮扫描动画的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 8000

/** 曲线上取样的点数 */
const CURVE_SAMPLES = 320
/** 曲率随位置变化图的取样点数 */
const CURVATURE_SAMPLES = 220
/** 密切圆的取样点数 */
const CIRCLE_SAMPLES = 96

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 参数模式之外的占位函数：身份固定，避免 useMemo 依赖被每次渲染打断 */
const ZERO_FN = () => 0

export default function Curvature() {
  // 分享状态：模式、三个表达式与参数区间决定图形，编码进 URL 即可复现。
  // 初值先过一遍本页的校验与钳制，坏链接回退到默认而不是把页面带进报错态。
  const { initial: shared, publish: publishShare } = useShareState({
    mode: 'func',
    f: DEFAULT_F,
    px: DEFAULT_PX,
    py: DEFAULT_PY,
    a: DEFAULT_A,
    b: DEFAULT_B,
  })

  const sharedMode: Mode = shared.mode === 'param' ? 'param' : 'func'
  const sharedF = isCompilable(shared.f, 'x') ? shared.f : DEFAULT_F
  const sharedPx = isCompilable(shared.px, 't') ? shared.px : DEFAULT_PX
  const sharedPy = isCompilable(shared.py, 't') ? shared.py : DEFAULT_PY
  const sharedA = clamp(shared.a, -SHARED_LIMIT, SHARED_LIMIT)
  const sharedB = clamp(shared.b, -SHARED_LIMIT, SHARED_LIMIT)
  const sharedDomain: [number, number] =
    sharedA < sharedB ? [sharedA, sharedB] : [DEFAULT_A, DEFAULT_B]

  const [mode, setMode] = useState<Mode>(sharedMode)
  const [funcExpr, setFuncExpr] = useState(sharedF)
  const [paramX, setParamX] = useState(sharedPx)
  const [paramY, setParamY] = useState(sharedPy)
  const [domain, setDomain] = useState<[number, number]>(sharedDomain)

  // 动画：progress 从 0 走到 1，把观察点从区间左端扫到右端
  const [progress, setProgress] = useState(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)

  // 用户当前的缩放 / 平移视图：重渲染时保留
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      mode,
      f: funcExpr,
      px: paramX,
      py: paramY,
      a: domain[0],
      b: domain[1],
    })
  }, [mode, funcExpr, paramX, paramY, domain, publishShare])

  /* ---------- 表达式解析：非法输入回退默认 ---------- */

  const compiled = useMemo(() => {
    const variable = mode === 'func' ? 'x' : 't'
    const source = mode === 'func' ? funcExpr : paramX
    try {
      return { fn: compileExpression(source, variable), error: null as string | null }
    } catch (error) {
      const message = error instanceof ExprError ? error.message : '表达式无法解析'
      return { fn: null, error: message }
    }
  }, [mode, funcExpr, paramX])

  const compiledY = useMemo(() => {
    if (mode !== 'param') return { fn: null, error: null as string | null }
    try {
      return { fn: compileExpression(paramY, 't'), error: null as string | null }
    } catch (error) {
      const message = error instanceof ExprError ? error.message : '表达式无法解析'
      return { fn: null, error: message }
    }
  }, [mode, paramY])

  /** 回退用的默认函数：解析失败时仍然画出正确的东西，只是给出提示 */
  const fallback = useMemo(() => {
    if (mode === 'func') return compileExpression(DEFAULT_F, 'x')
    return compileExpression(DEFAULT_PX, 't')
  }, [mode])
  const fallbackY = useMemo(() => {
    if (mode === 'param') return compileExpression(DEFAULT_PY, 't')
    return null
  }, [mode])

  const hasError = Boolean(compiled.error) || Boolean(compiledY.error)

  const f = compiled.fn ?? fallback
  const px = mode === 'param' ? (compiled.fn ?? fallback) : ZERO_FN
  const py = mode === 'param' ? (compiledY.fn ?? fallbackY ?? ZERO_FN) : ZERO_FN

  const [a, b] = domain
  const span = Math.max(b - a, 1e-9)

  /* ---------- 观察点位置 ---------- */

  /** progress 映射到参数位置：progress = 1 时位于区间右端 */
  const paramPos = a + progress * span

  const point = useMemo(() => computePoint(mode, f, px, py, paramPos), [mode, f, px, py, paramPos])

  /**
   * 参照点：取参数区间的右端。
   * 默认视野用它来框定范围，这样动画播放时视野不会随着观察点来回跳。
   */
  const reference = useMemo(() => computePoint(mode, f, px, py, b), [mode, f, px, py, b])

  /* ---------- 曲线采样 ---------- */

  const curve = useMemo(() => {
    const xs: number[] = []
    const ys: number[] = []
    for (let i = 0; i < CURVE_SAMPLES; i += 1) {
      const p = a + (span * i) / (CURVE_SAMPLES - 1)
      if (mode === 'func') {
        const y = f(p)
        if (!Number.isFinite(y)) continue
        xs.push(p)
        ys.push(y)
      } else {
        const x = px(p)
        const y = py(p)
        if (!Number.isFinite(x) || !Number.isFinite(y)) continue
        xs.push(x)
        ys.push(y)
      }
    }
    return { x: xs, y: ys }
  }, [mode, f, px, py, a, span])

  /* ---------- 曲率随位置的变化 ---------- */

  const curvatureProfile = useMemo(() => {
    const ps: number[] = []
    const ks: (number | null)[] = []
    for (let i = 0; i < CURVATURE_SAMPLES; i += 1) {
      const p = a + (span * i) / (CURVATURE_SAMPLES - 1)
      const evalr =
        mode === 'func' ? evalFunction(f, p, stepFor(p)) : evalParametric(px, py, p, stepFor(p))
      ps.push(p)
      if (!evalr.ok) {
        ks.push(null)
        continue
      }
      const { K } = curvatureOf(evalr, mode)
      ks.push(Number.isFinite(K) ? K : null)
    }
    return { p: ps, k: ks }
  }, [mode, f, px, py, a, span])

  const maxCurvature = useMemo(() => {
    let max = 0
    curvatureProfile.k.forEach((value) => {
      if (value !== null && Number.isFinite(value) && value > max) max = value
    })
    return max
  }, [curvatureProfile])

  /* ---------- 默认视野：只框住关心的区域 ---------- */

  const defaultView = useMemo<ViewRange | null>(() => {
    if (curve.x.length === 0) return null
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    curve.x.forEach((xv, i) => {
      const yv = curve.y[i]
      if (xv < minX) minX = xv
      if (xv > maxX) maxX = xv
      if (yv < minY) minY = yv
      if (yv > maxY) maxY = yv
    })
    const diagonal = Math.hypot(maxX - minX, maxY - minY) || 1
    // 密切圆半径不过分大时把它也框进来；否则圆会撑爆视野，就只画法线。
    // 用「区间右端」的点做参照，避免动画播放时视野跟着跳。
    if (reference.center && reference.R !== null && reference.R <= 2 * diagonal) {
      minX = Math.min(minX, reference.center.x - reference.R)
      maxX = Math.max(maxX, reference.center.x + reference.R)
      minY = Math.min(minY, reference.center.y - reference.R)
      maxY = Math.max(maxY, reference.center.y + reference.R)
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null
    const padX = Math.max((maxX - minX) * 0.08, 0.05)
    const padY = Math.max((maxY - minY) * 0.08, 0.05)
    return {
      x: [minX - padX, maxX + padX] as [number, number],
      y: [minY - padY, maxY + padY] as [number, number],
    }
  }, [curve, reference])

  // 换题目（表达式、模式、区间）时回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [mode, funcExpr, paramX, paramY, domain])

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

  /** 复位：回到默认位置（进度铺满），播放时才从头扫 */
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

  /* ---------- 预设与参数 ---------- */

  const applyPreset = (preset: Preset) => {
    setMode(preset.mode)
    setFuncExpr(preset.f)
    setParamX(preset.px)
    setParamY(preset.py)
    setDomain([preset.a, preset.b])
    setProgress(1)
    progressRef.current = 1
    setIsPlaying(false)
    setViewRange(null)
  }

  const changeMode = (next: Mode) => {
    setMode(next)
    // 表达式与某个预设一致时，沿用该预设的参数区间，避免曲线跑出视野
    const match = PRESETS.find(
      (preset) =>
        preset.mode === next &&
        (next === 'func' ? preset.f === funcExpr : preset.px === paramX && preset.py === paramY)
    )
    if (match) setDomain([match.a, match.b])
    setProgress(1)
    progressRef.current = 1
    setIsPlaying(false)
  }

  const setDomainBound = (index: 0 | 1, value: number) => {
    if (!Number.isFinite(value)) return
    const next: [number, number] = [domain[0], domain[1]]
    next[index] = clamp(value, -SHARED_LIMIT, SHARED_LIMIT)
    if (next[0] === next[1]) return
    // 下限必须小于上限：写反了就对调，避免区间退化
    if (next[0] > next[1]) setDomain([next[1], next[0]])
    else setDomain(next)
  }

  /* ---------- 主图数据 ---------- */

  const plotData = useMemo(() => {
    const traces: Trace[] = []

    // 曲线本身
    traces.push({
      x: curve.x,
      y: curve.y,
      type: 'scatter',
      mode: 'lines',
      name: '曲线',
      line: { color: CINNABAR, width: 2.4 },
      hoverinfo: 'skip',
      showlegend: false,
    })

    if (point.available && point.tangent && point.normal) {
      const length = Math.max(span * 0.08, 1e-6)
      const speed = Math.hypot(point.tangent.x, point.tangent.y) || 1
      const along = length / speed

      // 切线：过考察点，沿切向两侧各取一段
      traces.push({
        x: [point.x - point.tangent.x * along, point.x + point.tangent.x * along],
        y: [point.y - point.tangent.y * along, point.y + point.tangent.y * along],
        type: 'scatter',
        mode: 'lines',
        name: '切线',
        line: { color: INDIGO, width: 2 },
        hoverinfo: 'skip',
        showlegend: false,
      })

      // 法线：曲率中心所在的方向
      const normalLength =
        point.center !== null
          ? Math.hypot(point.center.x - point.x, point.center.y - point.y)
          : length
      traces.push({
        x: [point.x - point.normal.x * normalLength, point.x + point.normal.x * normalLength],
        y: [point.y - point.normal.y * normalLength, point.y + point.normal.y * normalLength],
        type: 'scatter',
        mode: 'lines',
        name: '法线',
        line: { color: MALACHITE, width: 2, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      })

      // 曲率半径线段与曲率中心
      if (point.center !== null) {
        traces.push({
          x: [point.x, point.center.x],
          y: [point.y, point.center.y],
          type: 'scatter',
          mode: 'lines',
          name: '曲率半径',
          line: { color: GAMBOGE, width: 1.6, dash: 'dot' },
          hoverinfo: 'skip',
          showlegend: false,
        })
        traces.push({
          x: [point.center.x],
          y: [point.center.y],
          type: 'scatter',
          mode: 'markers',
          name: '曲率中心',
          marker: { color: PURPLE, size: 11, symbol: 'square', line: { color: INK, width: 1.2 } },
          hoverinfo: 'skip',
          showlegend: false,
        })
      }

      // 密切圆：圆心是曲率中心，半径是曲率半径
      if (point.center !== null && point.R !== null && curve.x.length > 0) {
        const diagonal = Math.hypot(
          Math.max(...curve.x) - Math.min(...curve.x),
          Math.max(...curve.y) - Math.min(...curve.y)
        )
        // 半径远大于曲线尺度时，密切圆会撑爆画面，此时只画法线
        if (point.R <= 4 * (diagonal || 1)) {
          const circleX: number[] = []
          const circleY: number[] = []
          for (let i = 0; i <= CIRCLE_SAMPLES; i += 1) {
            const angle = (2 * Math.PI * i) / CIRCLE_SAMPLES
            circleX.push(point.center.x + point.R * Math.cos(angle))
            circleY.push(point.center.y + point.R * Math.sin(angle))
          }
          traces.push({
            x: circleX,
            y: circleY,
            type: 'scatter',
            mode: 'lines',
            name: '密切圆',
            line: { color: GAMBOGE, width: 1.8 },
            hoverinfo: 'skip',
            showlegend: false,
          })
        }
      }

      // 考察点
      traces.push({
        x: [point.x],
        y: [point.y],
        type: 'scatter',
        mode: 'markers',
        name: '考察点',
        marker: { color: AZURITE, size: 13, symbol: 'circle', line: { color: INK, width: 2 } },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    return traces
  }, [curve, point, span])

  const annotations = useMemo(() => {
    const items: Annotation[] = []
    if (!point.available) return items
    items.push({
      ...labelStyle(AZURITE),
      x: point.x,
      y: point.y,
      showarrow: true,
      arrowhead: 0,
      arrowwidth: 1.2,
      arrowcolor: AZURITE,
      ax: 0,
      ay: -34,
      xanchor: 'center',
      yanchor: 'bottom',
      text: 'P (' + fmt(point.x, 3) + ', ' + fmt(point.y, 3) + ')',
    })
    if (point.center) {
      items.push({
        ...labelStyle(PURPLE),
        x: point.center.x,
        y: point.center.y,
        xanchor: 'left',
        yanchor: 'middle',
        text: '曲率中心 C (' + fmt(point.center.x, 3) + ', ' + fmt(point.center.y, 3) + ')',
      })
      items.push({
        ...labelStyle(GAMBOGE),
        x: (point.x + point.center.x) / 2,
        y: (point.y + point.center.y) / 2,
        xanchor: 'center',
        yanchor: 'bottom',
        text: point.R !== null ? 'R = ' + fmt(point.R, 3) : 'R 不可得',
      })
    }
    if (point.tangent) {
      items.push({
        ...labelStyle(INDIGO),
        x: point.x + point.tangent.x * span * 0.08,
        y: point.y + point.tangent.y * span * 0.08,
        xanchor: 'left',
        yanchor: 'middle',
        text: '切线',
      })
    }
    if (point.normal) {
      items.push({
        ...labelStyle(MALACHITE),
        x: point.x - point.normal.x * span * 0.08,
        y: point.y - point.normal.y * span * 0.08,
        xanchor: 'right',
        yanchor: 'middle',
        text: '法线',
      })
    }
    return items
  }, [point, span])

  const layout = {
    uirevision: 'curvature',
    xaxis: axisWithView(
      { title: 'x', zeroline: true, showspikes: false },
      viewRange?.x ?? defaultView?.x
    ),
    yaxis: axisWithView(
      { title: 'y', zeroline: true, showspikes: false },
      viewRange?.y ?? defaultView?.y
    ),
    showlegend: false,
    hovermode: 'closest',
    dragmode: 'pan',
    autosize: true,
    annotations,
    margin: { t: 24, r: 24, b: 48, l: 56 },
  }

  /* ---------- 曲率随位置变化图 ---------- */

  const curvaturePlotData = useMemo(() => {
    const traces: Trace[] = []
    traces.push({
      x: curvatureProfile.p,
      y: curvatureProfile.k,
      type: 'scatter',
      mode: 'lines',
      name: '曲率 K',
      line: { color: INDIGO, width: 2 },
      connectgaps: false,
      hoverinfo: 'x+y',
      showlegend: false,
    })
    // K = 0 的参考线
    traces.push({
      x: [a, b],
      y: [0, 0],
      type: 'scatter',
      mode: 'lines',
      name: 'K = 0',
      line: { color: INK_3, width: 1, dash: 'dot' },
      hoverinfo: 'skip',
      showlegend: false,
    })
    // 当前考察点
    if (point.available && point.K !== null) {
      traces.push({
        x: [paramPos],
        y: [point.K],
        type: 'scatter',
        mode: 'markers',
        name: '当前点',
        marker: { color: AZURITE, size: 12, symbol: 'circle', line: { color: INK, width: 1.5 } },
        hoverinfo: 'x+y',
        showlegend: false,
      })
      traces.push({
        x: [a, b],
        y: [point.K, point.K],
        type: 'scatter',
        mode: 'lines',
        name: '当前 K',
        line: { color: GAMBOGE, width: 1.4, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }
    return traces
  }, [curvatureProfile, point, paramPos, a, b])

  /** 曲率图的纵轴高度：全零时给一点余量，零线才看得见 */
  const curvatureSpan = Math.max(maxCurvature * 1.2, 1e-3)

  const curvatureLayout = {
    uirevision: 'curvature-profile',
    title: {
      text: mode === 'func' ? '曲率随 x 的变化' : '曲率随参数 t 的变化',
      font: { size: 13 },
      x: 0,
      xanchor: 'left',
      y: 0.98,
      yanchor: 'top',
    },
    xaxis: {
      title: mode === 'func' ? 'x' : 't',
      range: [a, b],
      zeroline: true,
      showspikes: false,
      fixedrange: true,
    },
    yaxis: {
      title: 'K',
      range: [-0.06 * curvatureSpan, curvatureSpan],
      zeroline: true,
      showspikes: false,
      fixedrange: true,
    },
    showlegend: false,
    hovermode: 'closest',
    dragmode: 'pan',
    autosize: true,
    margin: { t: 28, r: 16, b: 40, l: 52 },
    annotations:
      point.available && point.K !== null
        ? [
            {
              ...labelStyle(AZURITE),
              x: paramPos,
              y: point.K,
              xanchor: 'left',
              yanchor: 'bottom',
              text: 'K = ' + fmt(point.K, 4),
            },
          ]
        : [],
  }

  /* ---------- 读数条 ---------- */

  const renderReadout = () => {
    const tangentText = !point.tangent
      ? '不可得'
      : mode === 'func'
        ? point.slope === null
          ? '不可得'
          : point.slope === Infinity || point.slope === -Infinity
            ? '竖直切线（斜率无穷）'
            : '斜率 y′ = ' + fmt(point.slope, 4)
        : '切向 (' + fmt(point.tangent.x, 3) + ', ' + fmt(point.tangent.y, 3) + ')'

    return (
      <div className="viz-readout" aria-label="曲率与曲率半径的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前考察点</span>
          <span className="viz-readout-formula">K = |y″| / (1 + y′²)^{3 / 2}，R = 1/K</span>
        </div>
        <span className="viz-readout-side" style={{ color: INK_2 }}>
          考察点
        </span>
        <span className="viz-readout-cell">
          {mode === 'func' ? 'x₀ = ' : 't₀ = '}
          <b>{fmt(paramPos, 4)}</b>，P ={' '}
          <b>
            ({fmt(point.x, 4)}, {fmt(point.y, 4)})
          </b>
        </span>
        <span className="viz-readout-side" style={{ color: INDIGO }}>
          切线
        </span>
        <span className="viz-readout-cell">{tangentText}</span>
        <span className="viz-readout-side" style={{ color: AZURITE }}>
          曲率 K
        </span>
        <span className={'viz-readout-cell ' + (point.status === 'ok' ? 'ok' : 'bad')}>
          {point.K === null ? (
            '不可得'
          ) : (
            <>
              K = <b>{fmt(point.K, 4)}</b>
            </>
          )}
        </span>
        <span className="viz-readout-side" style={{ color: GAMBOGE }}>
          曲率半径 R
        </span>
        <span className={'viz-readout-cell ' + (point.R !== null ? 'ok' : 'bad')}>
          {point.R === null ? (
            '不可得（无穷大）'
          ) : (
            <>
              R = <b>{fmt(point.R, 4)}</b>
            </>
          )}
        </span>
        <span className="viz-readout-side" style={{ color: PURPLE }}>
          曲率中心
        </span>
        <span className="viz-readout-cell">
          {point.center ? (
            <>
              C ={' '}
              <b>
                ({fmt(point.center.x, 4)}, {fmt(point.center.y, 4)})
              </b>
            </>
          ) : (
            '不可得（无穷远）'
          )}
        </span>
      </div>
    )
  }

  /* ---------- 状态：由数据决定，不写死 ---------- */

  const statusBadge = useMemo(() => {
    if (hasError) {
      return {
        ok: false,
        text: '表达式无法解析 · 已回退到默认表达式',
      }
    }
    if (point.status === 'undefined') {
      return { ok: false, text: '该点曲率不可得 · ' + point.message }
    }
    if (point.status === 'corner') {
      return { ok: false, text: '尖点：不可导，曲率不可得' }
    }
    if (point.status === 'zero') {
      return { ok: false, text: 'K = 0 · 密切圆退化为法线，R 不可得（无穷大）' }
    }
    return {
      ok: true,
      text:
        'K = ' +
        fmt(point.K, 4) +
        ' · R = ' +
        fmt(point.R, 4) +
        ' · 曲率中心 (' +
        fmt(point.center?.x ?? null, 3) +
        ', ' +
        fmt(point.center?.y ?? null, 3) +
        ')',
    }
  }, [hasError, point])

  const cardSubtitle =
    mode === 'func'
      ? '沿曲线移动考察点：切线、法线与密切圆（曲率中心为圆心、曲率半径为半径）一起跟着走'
      : '参数方程模式：K = |x′y″ − y′x″| / (x′² + y′²)^{3/2}，曲率中心在法线上'

  return (
    <div className="experiment-page">
      <PageHeader
        title="曲率与曲率半径"
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '曲率与曲率半径' },
        ]}
      />
      <p className="experiment-lead">
        曲率 K 衡量曲线弯曲的快慢：它是单位弧长上切线转角的绝对值。曲率半径 R = 1/K，
        以考察点为切点、与曲线有二阶接触的那个圆的半径就是密切圆；它的圆心叫曲率中心，
        落在法线上、离曲线 R 远。全部数值计算都在页面内完成：一阶与二阶导用中心差分， 参数方程用 K =
        |x′y″ − y′x″| / (x′² + y′²)^{3 / 2}。
      </p>

      <VisualizationWorkspace
        visualizationTitle="曲率与曲率半径"
        controls={
          <ControlPanel
            title="曲线与考察点"
            subtitle="选择预设，或输入自己的函数与参数方程"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                >
                  {isPlaying ? '暂停' : '播放扫描动画'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  title="回到默认位置（扫描进度铺满）"
                >
                  复位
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
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <div className="form-group">
                <label>曲线表示方式</label>
                <select value={mode} onChange={(e) => changeMode(e.target.value as Mode)}>
                  <option value="func">函数 y = f(x)</option>
                  <option value="param">参数方程 x = φ(t), y = ψ(t)</option>
                </select>
              </div>

              {mode === 'func' ? (
                <div className="form-group">
                  <label>函数 y = f(x)</label>
                  <input
                    type="text"
                    value={funcExpr}
                    onChange={(e) => setFuncExpr(e.target.value)}
                    placeholder="例如: x**2, sin(x), x**3, 0.5*x + 1"
                  />
                  <small>
                    变量是 x；可用 sin、cos、tan、exp、log、ln、sqrt、abs、pow 等函数， ** 表示幂
                  </small>
                  {compiled.error && (
                    <div className="form-helper">
                      表达式有问题：{compiled.error}（已回退到默认表达式绘图）
                    </div>
                  )}
                </div>
              ) : (
                <>
                  <div className="form-group">
                    <label>x = φ(t)</label>
                    <input
                      type="text"
                      value={paramX}
                      onChange={(e) => setParamX(e.target.value)}
                      placeholder="例如: 2*cos(t), t - sin(t)"
                    />
                    {compiled.error && (
                      <div className="form-helper">
                        x(t) 有问题：{compiled.error}（已回退到默认表达式绘图）
                      </div>
                    )}
                  </div>
                  <div className="form-group">
                    <label>y = ψ(t)</label>
                    <input
                      type="text"
                      value={paramY}
                      onChange={(e) => setParamY(e.target.value)}
                      placeholder="例如: 2*sin(t), 1 - cos(t)"
                    />
                    {compiledY.error && (
                      <div className="form-helper">
                        y(t) 有问题：{compiledY.error}（已回退到默认表达式绘图）
                      </div>
                    )}
                  </div>
                </>
              )}

              <div className="form-group">
                <label>
                  参数区间 [{fmt(a, 3)}, {fmt(b, 3)}]
                </label>
                <div className="slider-container">
                  <input
                    type="number"
                    step="0.1"
                    value={a}
                    onChange={(e) => setDomainBound(0, parseFloat(e.target.value))}
                    aria-label="参数区间下限"
                  />
                  <input
                    type="number"
                    step="0.1"
                    value={b}
                    onChange={(e) => setDomainBound(1, parseFloat(e.target.value))}
                    aria-label="参数区间上限"
                  />
                </div>
                <small>
                  {mode === 'func' ? 'x 的取值范围' : 't 的取值范围'}；考察点在这个区间内扫描
                </small>
              </div>

              <div className="form-group">
                <label>考察点 {mode === 'func' ? 'x₀' : 't₀'}</label>
                <div className="slider-container">
                  <input
                    type="number"
                    step="0.05"
                    value={Number(paramPos.toFixed(4))}
                    onChange={(e) => {
                      const value = parseFloat(e.target.value)
                      if (!Number.isFinite(value)) return
                      seek(clamp((value - a) / span, 0, 1))
                    }}
                  />
                  <span className="slider-value">{fmt(paramPos, 3)}</span>
                </div>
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
                      (mode === preset.mode &&
                      (mode === 'func'
                        ? funcExpr === preset.f
                        : paramX === preset.px && paramY === preset.py)
                        ? 'active'
                        : '')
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
            {hasError && (
              <ErrorState message="表达式无法解析，已回退到默认表达式绘图；请检查输入后再试。" />
            )}
            <VisualizationCard
              title="曲率与曲率半径"
              subtitle={cardSubtitle}
              rightAction={
                <span className={'limit-status-badge ' + (statusBadge.ok ? 'success' : 'warning')}>
                  {statusBadge.text}
                </span>
              }
            >
              <div className="viz-stage">
                {renderReadout()}
                <div
                  className="visualization-plot-wrapper"
                  style={{ flex: '1 1 auto', minHeight: 0 }}
                >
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
                <div
                  className="visualization-plot-wrapper"
                  style={{ flex: '0 1 34%', minHeight: 120 }}
                >
                  <Plot
                    data={curvaturePlotData as unknown as PlotParams['data']}
                    layout={curvatureLayout as unknown as PlotParams['layout']}
                    config={{ responsive: true }}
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
                函数 y = f(x) 的曲率 K = |y″| / (1 + y′²)^{3 / 2}，曲率半径 R = 1/K； 参数方程 x =
                φ(t)、y = ψ(t) 的曲率 K = |x′y″ − y′x″| / (x′² + y′²)^{3 / 2}。
                曲率中心落在法线上、离曲线点 R 处：它就是密切圆（与曲线有二阶接触的圆）的圆心。
              </p>
              <p className="info-text">
                图上：朱红是曲线，深蓝是切线，石绿是法线，赭黄是密切圆与曲率半径线段，
                蓝点是考察点，紫方块是曲率中心。下方第二张图画出 K 随位置的变化，
                并标出当前考察点——曲率最大的地方就是曲线弯得最急的地方。
              </p>
              <p className="viz-note">
                当 K = 0 时曲率半径为无穷大，密切圆退化为法线所在的那条直线，
                曲率中心跑到无穷远，所以读数条里 R 显示「不可得（无穷大）」、
                曲率中心显示「不可得（无穷远）」。曲线上出现拐点（凹凸性改变）时正是这种情况。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="当前读数与数值方法" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>表示方式</span>
                  <span>{mode === 'func' ? '函数 y = f(x)' : '参数方程 x = φ(t), y = ψ(t)'}</span>
                </div>
                <div className="info-item">
                  <span>表达式</span>
                  <span>
                    {mode === 'func' ? 'f(x) = ' + funcExpr : 'x = ' + paramX + '，y = ' + paramY}
                  </span>
                </div>
                <div className="info-item">
                  <span>参数区间</span>
                  <span>
                    [{fmt(a, 3)}, {fmt(b, 3)}]
                  </span>
                </div>
                <div className="info-item">
                  <span>考察点</span>
                  <span>
                    {mode === 'func' ? 'x₀ = ' : 't₀ = '}
                    {fmt(paramPos, 4)}
                  </span>
                </div>
                <div className="info-item">
                  <span>曲线点 P</span>
                  <span>
                    {point.available
                      ? '(' + fmt(point.x, 4) + ', ' + fmt(point.y, 4) + ')'
                      : '不可得'}
                  </span>
                </div>
                <div className="info-item">
                  <span>切线方向</span>
                  <span>
                    {point.tangent
                      ? '(' + fmt(point.tangent.x, 3) + ', ' + fmt(point.tangent.y, 3) + ')'
                      : '不可得'}
                  </span>
                </div>
                <div className="info-item">
                  <span>法线方向</span>
                  <span>
                    {point.normal
                      ? '(' + fmt(point.normal.x, 3) + ', ' + fmt(point.normal.y, 3) + ')'
                      : '不可得'}
                  </span>
                </div>
                <div className="info-item">
                  <span>曲率 K</span>
                  <span>{point.K === null ? '不可得' : fmt(point.K, 5)}</span>
                </div>
                <div className="info-item">
                  <span>曲率半径 R</span>
                  <span>{point.R === null ? '不可得（无穷大）' : fmt(point.R, 5)}</span>
                </div>
                <div className="info-item">
                  <span>曲率中心</span>
                  <span>
                    {point.center
                      ? '(' + fmt(point.center.x, 4) + ', ' + fmt(point.center.y, 4) + ')'
                      : '不可得（无穷远）'}
                  </span>
                </div>
                <div className="info-item">
                  <span>差分步长 h</span>
                  <span>{fmt(point.step, 6)}</span>
                </div>
                <div className="info-item">
                  <span>数值误差估计</span>
                  <span>{point.errK === null ? '不可得' : 'ΔK ≈ ' + fmt(point.errK, 8)}</span>
                </div>
                <div className="info-item">
                  <span>状态</span>
                  <span>{point.message}</span>
                </div>
              </div>
              <p className="viz-note">
                一阶导用中心差分 (f(x+h) − f(x−h)) / 2h，二阶导用 (f(x+h) − 2f(x) + f(x−h)) /
                h²，步长 h = 10⁻⁴·max(1, |x₀|)。 二阶导的截断误差是 O(h²)，但舍入误差被 h² 放大到
                O(ε·|f|/h²)， 所以 h 不能太小：上面的「数值误差估计」是同一公式把步长减半重算后 K
                的变化量，可当作当前结果可信度的量级。 当 K 与这个变化量同量级时，就判定 K
                在数值上等于 0（直线段或拐点）。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="典型例子与反例" defaultExpanded={false}>
              <p className="info-text">
                抛物线 y = x²：K = 2 / (1 + 4x²)^{3 / 2}，在顶点 x = 0 处取最大值 2， 此时 R =
                1/2，密切圆的圆心在 (0, 1/2)。
              </p>
              <p className="info-text">
                直线 y = mx + b：K ≡ 0，R 不存在（无穷大），密切圆退化为法线所在的直线。
              </p>
              <p className="info-text">
                三次曲线 y = x³：K = |6x| / (1 + 9x²)^{3 / 2}，在拐点 x = 0 处 K = 0，
                曲线由上凹转到下凹却没有有限的曲率半径。
              </p>
              <p className="info-text">
                圆 x = a cos t、y = a sin t：K ≡ 1/a 处处相同，曲率中心永远是圆心，
                密切圆就是圆本身——这是检验公式的好例子。
              </p>
              <p className="info-text">
                反例 y = |x|：x = 0 处左右导数分别是 −1 与 +1，不相等，该点不可导，
                曲率不可得；参数曲线的尖点（如摆线的尖顶）同样如此——此时速度为零， 曲率公式的分母为
                0。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                <span style={{ color: CINNABAR }}>—</span> 曲线 y = f(x) 或参数曲线
                <br />
                <span style={{ color: INDIGO }}>—</span> 切线：过考察点，与曲线一阶接触
                <br />
                <span style={{ color: MALACHITE }}>- -</span> 法线：垂直于切线，曲率中心在它上面
                <br />
                <span style={{ color: GAMBOGE }}>○</span>{' '}
                密切圆：与曲线二阶接触，圆心为曲率中心、半径为 R
                <br />
                <span style={{ color: GAMBOGE }}>··</span> 曲率半径线段 P → C，长度就是 R
                <br />
                <span style={{ color: AZURITE }}>●</span> 考察点 P
                <br />
                <span style={{ color: PURPLE }}>■</span> 曲率中心 C
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
