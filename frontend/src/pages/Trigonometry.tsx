/**
 * 三角函数实验页
 *
 * 覆盖：定义（单位圆上的点 P）、图像（sin / cos / tan / cot）、恒等式（数值验证）、
 * 反三角函数（定义域与值域）、以及振幅—周期—相位—平移四项变换。
 *
 * 全部计算在前端完成：不请求任何后端接口，曲线、渐近线与读数都由本页的
 * 解析式与采样算出。
 *
 * 三条硬约束：
 * - 颜色只取自 lib/plotTheme 的常量，本页不写十六进制色值；
 * - 奇点（tan 的 π/2 + kπ、cot 的 kπ）处曲线必须断开，渐近线用虚线标出，
 *   绝不连成竖线；
 * - 退化情形（A = 0 或 ω = 0）在读数条里必须报告「周期无意义」，且全程不除零。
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
import TabBar from '../components/TabBar'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import { useShareState } from '../lib/shareState'
import { fmt, labelStyle } from '../lib/plotAnnotations'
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
  RULE,
} from '../lib/plotTheme'

/* ==========================================================
   类型
   ========================================================== */

/** 四个基本三角函数 */
type Family = 'sin' | 'cos' | 'tan' | 'cot'

/** 三个实验模式 */
type Mode = 'circle' | 'transform' | 'identity'

/** 三条被验证的恒等式 */
type IdentityId = 'pythagorean' | 'addition' | 'double'

/** 虚线样式 */
type DashStyle = 'solid' | 'dot' | 'dash' | 'longdash' | 'dashdot'

/**
 * 一条曲线的描述。只写本页真正用到的字段，避免 any。
 * xaxis / yaxis 用于双栏布局：右栏用默认的 x / y，左栏（单位圆）用 x2 / y2。
 */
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
  opacity?: number
  hoverinfo?: string
  showlegend?: boolean
  connectgaps?: boolean
  xaxis?: string
  yaxis?: string
}

/** 标注与形状：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

/** 采样结果：y 里放 null 表示此处断开（奇点） */
interface Sampled {
  x: number[]
  y: Array<number | null>
}

/** 函数族的说明 */
interface FamilyInfo {
  id: Family
  label: string
  desc: string
  /** 一个周期对应的内角长度：sin / cos 是 2π，tan / cot 是 π */
  periodAngle: number
  /** 奇点的位置：tan 在 π/2 + kπ，cot 在 kπ */
  poleBase: number | null
}

/** 一条恒等式：左右两边各给一个函数，额外再配一对变形 */
interface IdentityDef {
  id: IdentityId
  label: string
  formula: string
  desc: string
  leftLabel: string
  rightLabel: string
  left: (x: number) => number
  right: (x: number) => number
  extraTitle: string
  extraLeftLabel: string
  extraRightLabel: string
  extraLeft: (x: number) => number
  extraRight: (x: number) => number
}

/** 一个预设：一次点击把整套参数恢复到某个典型情形 */
interface Preset {
  id: string
  name: string
  desc: string
  family: Family
  amp: number
  omega: number
  phase: number
  shift: number
  mode: Mode
  identity: IdentityId
}

/* ==========================================================
   常量
   ========================================================== */

const TAU = Math.PI * 2
const HALF_PI = Math.PI / 2

/** 奇点判定容差：|cos x| 或 |sin x| 小于它就认为落在奇点上 */
const POLE_EPS = 1e-9

/** 恒等式数值验证的容差 */
const IDENTITY_TOLERANCE = 1e-10

/** 曲线取值的截断界：超出即断开，避免 tan / cot 把坐标轴拉成竖线 */
const VALUE_CLIP = 9

/** 一条曲线在横轴上的采样点数 */
const CURVE_POINTS = 900

/** 扫描一轮的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 6000

/** 恒等式区间扫描的采样点数 */
const IDENTITY_POINTS = 1200

/** 四个函数族的说明：periodAngle 是一个周期对应的内角长度，poleBase 是奇点位置 */
function familyInfo(
  id: Family,
  label: string,
  desc: string,
  periodAngle: number,
  poleBase: number | null
): FamilyInfo {
  return { id: id, label: label, desc: desc, periodAngle: periodAngle, poleBase: poleBase }
}

const FAMILIES: FamilyInfo[] = [
  familyInfo('sin', 'sin x', '奇函数 · 值域 [−1, 1] · 周期 2π', TAU, null),
  familyInfo('cos', 'cos x', '偶函数 · 值域 [−1, 1] · 周期 2π', TAU, null),
  familyInfo('tan', 'tan x', '奇函数 · x = π/2 + kπ 处无定义 · 周期 π', Math.PI, HALF_PI),
  familyInfo('cot', 'cot x', '奇函数 · x = kπ 处无定义 · 周期 π', Math.PI, 0),
]

const MODE_TABS: Array<{ key: Mode; label: string }> = [
  { key: 'circle', label: '单位圆' },
  { key: 'transform', label: '图像变换' },
  { key: 'identity', label: '恒等式' },
]

/**
 * 预设。刻意包含反例与退化情形：
 * tan / cot 在奇点处无定义，A = 0 与 ω = 0 都退化成常函数（周期无意义）。
 */
/** 预设：只写与基准不同的字段，其余沿用默认的 sin(x) */
function makePreset(id: string, name: string, desc: string, overrides: Partial<Preset>): Preset {
  return {
    id: id,
    name: name,
    desc: desc,
    family: 'sin',
    amp: 1,
    omega: 1,
    phase: 0,
    shift: 0,
    mode: 'circle',
    identity: 'pythagorean',
    ...overrides,
  }
}

const PRESETS: Preset[] = [
  makePreset('sin-base', 'sin(x)', '基准：振幅 1、周期 2π、初相 0', {}),
  makePreset('sin-transform', '2·sin(3x + π/6)', '振幅、周期、初相同时改变', {
    amp: 2,
    omega: 3,
    phase: Math.PI / 6,
    mode: 'transform',
  }),
  makePreset('cos-base', 'cos(x)', '偶函数：与 sin 只差一个相位', { family: 'cos' }),
  makePreset('tan-base', 'tan(x)', '⚠ 反例：x = π/2 处无定义，图像断开', { family: 'tan' }),
  makePreset('cot-base', 'cot(x)', '⚠ 反例：x = kπ 处无定义，图像断开', { family: 'cot' }),
  makePreset('amp-zero', 'A = 0', '⚠ 退化：常函数 y = 1，周期无意义', {
    amp: 0,
    shift: 1,
    mode: 'transform',
  }),
  makePreset('omega-zero', 'ω = 0', '⚠ 退化：常函数 y = 2，周期无意义', {
    omega: 0,
    shift: 2,
    mode: 'transform',
  }),
  makePreset('shift-up', 'sin(x) + 2', '纵向平移：值域整体上移到 [1, 3]', {
    shift: 2,
    mode: 'transform',
  }),
  makePreset('pythagorean', 'sin²x + cos²x ≡ 1', '恒等式：左边恒等于 1（数值验证）', {
    mode: 'identity',
  }),
]

/* ==========================================================
   数学工具
   ========================================================== */

/** 把色板常量转成半透明填充色，避免在页面里另写十六进制色值 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return 'rgba(' + r + ', ' + g + ', ' + b + ', ' + alpha + ')'
}

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b)
}

/** 把分数约分：6/12 → 1/2 */
function reduceFraction(n: number, d: number): [number, number] {
  const g = gcd(Math.abs(n), d) || 1
  return [n / g, d / g]
}

/**
 * 弧度写成教材里的角度写法。
 * 接近 π 的 1/12 倍数时写成 kπ/12（π、π/2、π/3、π/4…），否则退回小数。
 */
function formatAngle(rad: number): string {
  const twelfths = (rad / Math.PI) * 12
  const rounded = Math.round(twelfths)
  if (Math.abs(twelfths - rounded) < 1e-6) {
    const [num, den] = reduceFraction(rounded, 12)
    if (num === 0) return '0'
    const sign = num < 0 ? '−' : ''
    const abs = Math.abs(num)
    const body =
      den === 1 ? (abs === 1 ? 'π' : String(abs) + 'π') : String(abs) + 'π/' + String(den)
    return sign + body
  }
  return fmt(rad, 4) + ' rad'
}

/** 弧度同时给出角度读数 */
function formatDegrees(rad: number): string {
  return fmt((rad * 180) / Math.PI, 1) + '°'
}

/** 基本三角函数的值；奇点处返回 null（表示无定义） */
function evalBase(family: Family, x: number): number | null {
  if (family === 'sin') return Math.sin(x)
  if (family === 'cos') return Math.cos(x)
  if (family === 'tan') {
    const c = Math.cos(x)
    if (Math.abs(c) < POLE_EPS) return null
    return Math.sin(x) / c
  }
  const s = Math.sin(x)
  if (Math.abs(s) < POLE_EPS) return null
  return Math.cos(x) / s
}

/** 变换后的函数 y = A·f(ωx + φ) + k；奇点处返回 null */
function evalTransformed(
  family: Family,
  amp: number,
  omega: number,
  phase: number,
  shift: number,
  x: number
): number | null {
  // A = 0 时整条曲线退化成常函数 y = k：即使内角落在奇点上，函数也有定义
  if (Math.abs(amp) < POLE_EPS) return shift
  const base = evalBase(family, omega * x + phase)
  if (base === null) return null
  return amp * base + shift
}

/**
 * 变换后函数在给定区间内的奇点位置。
 * 内角 ωx + φ = poleBase + nπ ⇒ x = (poleBase + nπ − φ) / ω
 */
function findPoles(
  family: Family,
  omega: number,
  phase: number,
  xMin: number,
  xMax: number
): number[] {
  const info = FAMILIES.find((item) => item.id === family)
  if (!info || info.poleBase === null) return []
  if (Math.abs(omega) < POLE_EPS) return []
  const result: number[] = []
  for (let n = -400; n <= 400; n += 1) {
    const x = (info.poleBase + n * Math.PI - phase) / omega
    if (x >= xMin - 1e-9 && x <= xMax + 1e-9) result.push(x)
  }
  return result.sort((a, b) => a - b)
}

/**
 * 采样一条曲线。
 * 奇点附近与超出截断界的取值一律写成 null，Plotly 遇到 null 就会断开，
 * 于是曲线在奇点处断开而不会连成一条竖线。
 */
function sampleCurve(
  family: Family,
  amp: number,
  omega: number,
  phase: number,
  shift: number,
  xMin: number,
  xMax: number,
  points: number,
  clip: number
): Sampled {
  const poles = findPoles(family, omega, phase, xMin, xMax)
  const xs: number[] = []
  const ys: Array<number | null> = []
  const step = (xMax - xMin) / points
  for (let i = 0; i <= points; i += 1) {
    const x = xMin + step * i
    const value = evalTransformed(family, amp, omega, phase, shift, x)
    let nearPole = false
    for (const pole of poles) {
      if (Math.abs(x - pole) < step * 0.8) {
        nearPole = true
        break
      }
    }
    xs.push(x)
    if (value === null || nearPole || Math.abs(value) > clip) {
      ys.push(null)
    } else {
      ys.push(value)
    }
  }
  return { x: xs, y: ys }
}

/** 基本周期：ω = 0 时没有周期可言，返回 null（页面据此报告「周期无意义」） */
function periodOf(family: Family, omega: number): number | null {
  if (Math.abs(omega) < POLE_EPS) return null
  const info = FAMILIES.find((item) => item.id === family)
  if (!info) return null
  return info.periodAngle / Math.abs(omega)
}

/** 值域：sin / cos 有界，tan / cot 无界 */
function valueRangeOf(family: Family, amp: number, shift: number): [number, number] | null {
  if (family === 'tan' || family === 'cot') return null
  const half = Math.abs(amp)
  return [shift - half, shift + half]
}

/** 是否退化成常函数 */
function isDegenerate(amp: number, omega: number): boolean {
  return Math.abs(amp) < POLE_EPS || Math.abs(omega) < POLE_EPS
}

/** 振幅的符号说明：负振幅等价于相位差 π */
function signNote(value: number): string {
  if (Math.abs(value) < POLE_EPS) return '0'
  return value > 0 ? '正' : '负'
}

/* ==========================================================
   画图小工具
   ========================================================== */

interface LineOptions {
  dash?: DashStyle
  xaxis?: string
  yaxis?: string
  hoverinfo?: string
}

/** 一条线段或曲线 */
function lineTrace(
  x: Array<number | null>,
  y: Array<number | null>,
  color: string,
  width: number,
  options: LineOptions = {}
): Trace {
  return {
    x: x,
    y: y,
    type: 'scatter',
    mode: 'lines',
    line: { color: color, width: width, dash: options.dash ?? 'solid' },
    hoverinfo: options.hoverinfo ?? 'skip',
    showlegend: false,
    connectgaps: false,
    xaxis: options.xaxis,
    yaxis: options.yaxis,
  }
}

interface MarkerOptions {
  symbol?: string
  xaxis?: string
  yaxis?: string
  border?: string
}

/** 一个（或一组）标记点 */
function markerTrace(
  x: number[],
  y: number[],
  color: string,
  size: number,
  options: MarkerOptions = {}
): Trace {
  return {
    x: x,
    y: y,
    type: 'scatter',
    mode: 'markers',
    marker: {
      color: color,
      size: size,
      symbol: options.symbol,
      line: options.border ? { color: options.border, width: 2 } : undefined,
    },
    hoverinfo: 'skip',
    showlegend: false,
    xaxis: options.xaxis,
    yaxis: options.yaxis,
  }
}

interface NotePlace {
  xref?: string
  yref?: string
  x: number
  y: number
  xanchor?: string
  yanchor?: string
  xshift?: number
  yshift?: number
  [key: string]: unknown
}

/** 图上的一条标注：位置与对齐方式写在一个对象里 */
function note(color: string, text: string, place: NotePlace): Annotation {
  return { ...labelStyle(color, place), text: text }
}

/** 位置固定时的简写：调用处只占三行 */
function noteAt(
  color: string,
  text: string,
  xref: string,
  yref: string,
  x: number,
  y: number,
  xanchor = 'right',
  yanchor = 'top'
): Annotation {
  return note(color, text, { xref, yref, x, y, xanchor, yanchor })
}

/** 自定义图例：多曲线时用文字块代替 Plotly 的图例 */
function legendBlock(items: Array<{ color: string; text: string }>): Annotation[] {
  return items.map((item, index) =>
    noteAt(item.color, item.text, 'paper', 'paper', 0.995, 0.99 - index * 0.065, 'right', 'top')
  )
}

/** 竖直虚线：渐近线 */
function verticalLine(x: number, color: string, dash: DashStyle = 'dash'): Annotation {
  return {
    type: 'line',
    xref: 'x',
    yref: 'paper',
    x0: x,
    x1: x,
    y0: 0,
    y1: 1,
    line: { color: color, width: 1.2, dash: dash },
  }
}

/* ==========================================================
   页面
   ========================================================== */

export default function Trigonometry() {
  /* ---------- 分享状态 ---------- */
  // 把函数族、四个参数、当前角度、模式与所选恒等式编码进 URL，
  // 「复制链接」按钮即可复现同一张图。
  const { initial: shared, publish: publishShare } = useShareState({
    fn: 'sin',
    A: 1,
    w: 1,
    ph: 0,
    k: 0,
    th: 0,
    md: 'circle',
    id: 'pythagorean',
    al: 0,
  })

  const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value))

  const [family, setFamily] = useState<Family>(() => {
    const raw = shared.fn
    return raw === 'cos' || raw === 'tan' || raw === 'cot' ? raw : 'sin'
  })
  const [amp, setAmp] = useState(() => clamp(shared.A, -3, 3))
  const [omega, setOmega] = useState(() => clamp(shared.w, -4, 4))
  const [phase, setPhase] = useState(() => clamp(shared.ph, -Math.PI, Math.PI))
  const [shift, setShift] = useState(() => clamp(shared.k, -3, 3))
  const [mode, setMode] = useState<Mode>(() => {
    const raw = shared.md
    return raw === 'transform' || raw === 'identity' ? raw : 'circle'
  })
  const [identityId, setIdentityId] = useState<IdentityId>(() => {
    const raw = shared.id
    return raw === 'addition' || raw === 'double' ? raw : 'pythagorean'
  })
  /** 和角公式里的固定角 α */
  const [alpha, setAlpha] = useState(() => clamp(shared.al, -Math.PI, Math.PI))

  /* ---------- 动画 ---------- */
  // 进度 0→1 映射到 θ 从 0 扫到 2π；θ 只是 progress 的另一个刻度。
  const [progress, setProgress] = useState(() => clamp(shared.th / TAU, 0, 1))
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(progress)
  const theta = progress * TAU

  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  /* ---------- 派生量 ---------- */
  const familyInfo = FAMILIES.find((item) => item.id === family) ?? FAMILIES[0]
  const degenerate = isDegenerate(amp, omega)
  // 退化（A = 0 或 ω = 0）时函数是常函数，最小正周期不存在，读数条据此报「周期无意义」
  const period = degenerate ? null : periodOf(family, omega)
  const valueRange = valueRangeOf(family, amp, shift)
  const clip = Math.max(VALUE_CLIP, Math.abs(amp) + Math.abs(shift) + 1)

  const sinValue = Math.sin(theta)
  const cosValue = Math.cos(theta)
  const tanValue = Math.abs(cosValue) < POLE_EPS ? null : Math.sin(theta) / cosValue
  const cotValue = Math.abs(sinValue) < POLE_EPS ? null : Math.cos(theta) / sinValue

  // 主值分支：arcsin(sin θ) 只在 θ ∈ [−π/2, π/2] 上等于 θ
  const arcsinOfSin = Math.asin(sinValue)
  const arccosOfCos = Math.acos(cosValue)
  const arctanOfTan = tanValue === null ? null : Math.atan(tanValue)
  const arcsinSame = Math.abs(arcsinOfSin - theta) < 1e-9
  const arccosSame = Math.abs(arccosOfCos - theta) < 1e-9
  const arctanSame = arctanOfTan === null ? false : Math.abs(arctanOfTan - theta) < 1e-9

  // 当前角度对应的函数值（定义模式用基本函数）
  const currentValue = evalBase(family, theta)

  // 变换模式下，当前内角 θ 对应的横坐标
  const thetaX = Math.abs(omega) < POLE_EPS ? null : (theta - phase) / omega
  const thetaY = thetaX === null ? null : evalTransformed(family, amp, omega, phase, shift, thetaX)

  /* ---------- 恒等式定义 ---------- */
  const identityDefs = useMemo<IdentityDef[]>(() => {
    const pythagorean: IdentityDef = {
      id: 'pythagorean',
      label: '勾股恒等式',
      formula: 'sin²x + cos²x = 1',
      desc: '单位圆上 P 的两个坐标平方和恒等于半径的平方 1。',
      leftLabel: 'sin²x + cos²x',
      rightLabel: '1',
      left: (x) => Math.sin(x) * Math.sin(x) + Math.cos(x) * Math.cos(x),
      right: () => 1,
      extraTitle: '移项形式',
      extraLeftLabel: '1 − cos²x',
      extraRightLabel: 'sin²x',
      extraLeft: (x) => 1 - Math.cos(x) * Math.cos(x),
      extraRight: (x) => Math.sin(x) * Math.sin(x),
    }
    const addition: IdentityDef = {
      id: 'addition',
      label: '和角公式',
      formula: 'sin(α + β) = sinα·cosβ + cosα·sinβ',
      desc: 'α 固定为滑块给出的角度，β = θ 在 [0, 2π] 上扫描。',
      leftLabel: 'sin(α + β)',
      rightLabel: 'sinα·cosβ + cosα·sinβ',
      left: (x) => Math.sin(alpha + x),
      right: (x) => Math.sin(alpha) * Math.cos(x) + Math.cos(alpha) * Math.sin(x),
      extraTitle: '余弦的和角公式',
      extraLeftLabel: 'cos(α + β)',
      extraRightLabel: 'cosα·cosβ − sinα·sinβ',
      extraLeft: (x) => Math.cos(alpha + x),
      extraRight: (x) => Math.cos(alpha) * Math.cos(x) - Math.sin(alpha) * Math.sin(x),
    }
    const doubleAngle: IdentityDef = {
      id: 'double',
      label: '倍角公式',
      formula: 'sin 2x = 2·sin x·cos x',
      desc: '把和角公式里的两个角取成同一个角就得到倍角公式。',
      leftLabel: 'sin 2x',
      rightLabel: '2·sin x·cos x',
      left: (x) => Math.sin(2 * x),
      right: (x) => 2 * Math.sin(x) * Math.cos(x),
      extraTitle: '余弦倍角公式',
      extraLeftLabel: 'cos 2x',
      extraRightLabel: 'cos²x − sin²x',
      extraLeft: (x) => Math.cos(2 * x),
      extraRight: (x) => Math.cos(x) * Math.cos(x) - Math.sin(x) * Math.sin(x),
    }
    return [pythagorean, addition, doubleAngle]
  }, [alpha])

  const identity = useMemo(
    () => identityDefs.find((item) => item.id === identityId) ?? identityDefs[0],
    [identityDefs, identityId]
  )

  /** 恒等式在整段区间上的最大误差：由采样算出，不写死 */
  const identityError = useMemo(() => {
    let max = 0
    for (let i = 0; i <= IDENTITY_POINTS; i += 1) {
      const x = -TAU + (TAU * 2 * i) / IDENTITY_POINTS
      const d1 = Math.abs(identity.left(x) - identity.right(x))
      const d2 = Math.abs(identity.extraLeft(x) - identity.extraRight(x))
      max = Math.max(max, d1, d2)
    }
    return max
  }, [identity])

  /* ---------- 参数写进 URL ---------- */
  useEffect(() => {
    publishShare({
      fn: family,
      A: amp,
      w: omega,
      ph: phase,
      k: shift,
      th: theta,
      md: mode,
      id: identityId,
      al: alpha,
    })
  }, [family, amp, omega, phase, shift, theta, mode, identityId, alpha, publishShare])

  /* ---------- 换题目时回到自动定标 ---------- */
  useEffect(() => {
    setViewRange(null)
  }, [mode, family, identityId])

  /* ---------- 扫描动画 ---------- */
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
    progressRef.current = 0
    setProgress(0)
  }, [])

  const seek = useCallback((value: number) => {
    setIsPlaying(false)
    const next = Math.min(1, Math.max(0, value))
    progressRef.current = next
    setProgress(next)
  }, [])

  const handleRelayout = useCallback(
    (event: PlotRelayoutEvent) => {
      const next = readViewRange(event as unknown as Record<string, unknown>, viewRange)
      if (next === 'reset') setViewRange(null)
      else if (next) setViewRange(next)
    },
    [viewRange]
  )

  /* ---------- 视图范围 ---------- */
  const defaultView = useMemo(() => {
    if (mode === 'circle') {
      // 右栏是 θ 的函数图：sin / cos 有界，tan / cot 按截断界取景
      const yLimit = family === 'tan' || family === 'cot' ? VALUE_CLIP * 1.15 : 1.6
      return { x: [0, TAU] as [number, number], y: [-yLimit, yLimit] as [number, number] }
    }
    if (mode === 'transform') {
      const span = period ?? TAU
      if (valueRange === null) {
        return {
          x: [-span, span] as [number, number],
          y: [-clip * 1.1, clip * 1.1] as [number, number],
        }
      }
      const pad = Math.max((valueRange[1] - valueRange[0]) * 0.18, 0.4)
      return {
        x: [-span, span] as [number, number],
        y: [valueRange[0] - pad, valueRange[1] + pad] as [number, number],
      }
    }
    // 恒等式：左右两边的取值范围
    const samples: number[] = []
    for (let i = 0; i <= 200; i += 1) {
      const x = -TAU + (TAU * 2 * i) / 200
      samples.push(identity.left(x), identity.right(x))
      samples.push(identity.extraLeft(x), identity.extraRight(x))
    }
    const low = Math.min(...samples)
    const high = Math.max(...samples)
    const pad = Math.max((high - low) * 0.15, 0.3)
    return {
      x: [-TAU, TAU] as [number, number],
      y: [low - pad, high + pad] as [number, number],
    }
  }, [mode, family, period, valueRange, clip, identity])

  /* ==========================================================
     单位圆模式
     ========================================================== */
  const circlePlot = useMemo(() => {
    const traces: Trace[] = []
    const annotations: Annotation[] = []
    const shapes: Annotation[] = []
    const LEFT = { xaxis: 'x2', yaxis: 'y2' }

    const px = cosValue
    const py = sinValue

    // 单位圆本身
    const circleX: number[] = []
    const circleY: number[] = []
    for (let i = 0; i <= 200; i += 1) {
      const t = (TAU * i) / 200
      circleX.push(Math.cos(t))
      circleY.push(Math.sin(t))
    }
    traces.push(lineTrace(circleX, circleY, RULE, 1.6, LEFT))
    traces.push(lineTrace([-1.75, 1.75], [0, 0], INK_3, 1, LEFT))
    traces.push(lineTrace([0, 0], [-1.75, 1.75], INK_3, 1, LEFT))

    // 半径 OP 与 P 点的两个投影
    traces.push(lineTrace([0, px], [0, py], CINNABAR, 2.2, LEFT))
    traces.push(lineTrace([px, px], [0, py], AZURITE, 1.2, { ...LEFT, dash: 'dot' }))
    traces.push(lineTrace([0, px], [py, py], AZURITE, 1.2, { ...LEFT, dash: 'dot' }))
    traces.push(markerTrace([px], [0], AZURITE, 7, LEFT))
    traces.push(markerTrace([0], [py], AZURITE, 7, LEFT))
    traces.push(markerTrace([px], [py], CINNABAR, 13, { ...LEFT, border: PAPER_CARD }))

    // tan / cot 用「射线 OP 与 x = 1 / y = 1 的交点」给出几何意义
    if (family === 'tan') {
      traces.push(lineTrace([1, 1], [-1.75, 1.75], GAMBOGE, 1, { ...LEFT, dash: 'dash' }))
      if (tanValue !== null) {
        traces.push(lineTrace([0, 1], [0, tanValue], GAMBOGE, 1.6, LEFT))
        traces.push(lineTrace([1, 1], [0, tanValue], GAMBOGE, 2.2, LEFT))
        traces.push(markerTrace([1], [tanValue], GAMBOGE, 11, LEFT))
        annotations.push(
          noteAt(GAMBOGE, 'tan θ = ' + fmt(tanValue), 'x2', 'y2', 1.08, tanValue, 'left', 'middle')
        )
      } else {
        annotations.push(noteAt(CINNABAR, 'tan θ 无定义', 'x2', 'y2', 1.05, 0, 'left', 'middle'))
      }
    }

    if (family === 'cot') {
      traces.push(lineTrace([-1.75, 1.75], [1, 1], GAMBOGE, 1, { ...LEFT, dash: 'dash' }))
      if (cotValue !== null) {
        traces.push(lineTrace([0, cotValue], [0, 1], GAMBOGE, 1.6, LEFT))
        traces.push(lineTrace([0, cotValue], [1, 1], GAMBOGE, 2.2, LEFT))
        traces.push(markerTrace([cotValue], [1], GAMBOGE, 11, LEFT))
        annotations.push(
          noteAt(
            GAMBOGE,
            'cot θ = ' + fmt(cotValue),
            'x2',
            'y2',
            cotValue,
            1.12,
            'center',
            'bottom'
          )
        )
      } else {
        annotations.push(noteAt(CINNABAR, 'cot θ 无定义', 'x2', 'y2', 0, 1.12, 'center', 'bottom'))
      }
    }

    // 左栏图上的说明
    const pointText = 'P(' + fmt(px, 3) + ', ' + fmt(py, 3) + ')'
    annotations.push(noteAt(INK_2, pointText, 'x2', 'y2', 0, 1.62, 'center', 'middle'))

    /* ---------- 右栏：θ 的函数图 ---------- */
    const rightCurve = sampleCurve(family, 1, 1, 0, 0, 0, TAU, CURVE_POINTS, VALUE_CLIP)
    const traced = sampleCurve(family, 1, 1, 0, 0, 0, Math.max(theta, 1e-6), 260, VALUE_CLIP)

    traces.push(lineTrace(rightCurve.x, rightCurve.y, RULE, 1.6))
    traces.push(lineTrace(traced.x, traced.y, CINNABAR, 2.4))

    // 奇点处的竖直渐近线
    for (const pole of findPoles(family, 1, 0, 0, TAU)) {
      shapes.push(verticalLine(pole, GAMBOGE))
      const poleText = 'x = ' + formatAngle(pole) + ' 无定义'
      annotations.push(noteAt(GAMBOGE, poleText, 'x', 'paper', pole, 0.99, 'center', 'top'))
    }

    // 当前点与两条引导线
    if (currentValue !== null) {
      traces.push(lineTrace([theta, theta], [0, currentValue], AZURITE, 1.4, { dash: 'dot' }))
      traces.push(
        lineTrace([0, theta], [currentValue, currentValue], AZURITE, 1.4, { dash: 'dot' })
      )
      traces.push(markerTrace([theta], [currentValue], AZURITE, 12, { border: PAPER_CARD }))
      const valueText = familyInfo.label + ' = ' + fmt(currentValue)
      annotations.push(
        note(AZURITE, valueText, {
          xref: 'x',
          yref: 'y',
          x: theta,
          y: currentValue,
          xanchor: 'left',
          yanchor: 'bottom',
          xshift: 8,
          yshift: 6,
        })
      )
    } else {
      annotations.push(noteAt(CINNABAR, '此处无定义', 'x', 'paper', theta, 0.5, 'center', 'middle'))
    }

    annotations.push(
      ...legendBlock([
        { color: CINNABAR, text: '已描的曲线' },
        { color: RULE, text: '完整曲线' },
        { color: GAMBOGE, text: '渐近线 / 切线构造' },
      ])
    )

    return { traces, annotations, shapes }
  }, [family, familyInfo.label, theta, cosValue, sinValue, tanValue, cotValue, currentValue])

  /* ==========================================================
     图像变换模式
     ========================================================== */
  const transformPlot = useMemo(() => {
    const traces: Trace[] = []
    const annotations: Annotation[] = []
    const shapes: Annotation[] = []

    const span = period ?? TAU
    const xMin = -span
    const xMax = span

    // 基准函数 y = sin x
    const base = sampleCurve('sin', 1, 1, 0, 0, xMin, xMax, 480, VALUE_CLIP)
    traces.push(lineTrace(base.x, base.y, RULE, 1.6, { dash: 'dash' }))

    // 变换后的曲线
    const curve = sampleCurve(family, amp, omega, phase, shift, xMin, xMax, CURVE_POINTS, clip)
    traces.push(lineTrace(curve.x, curve.y, CINNABAR, 2.4))

    // 中线 y = k
    traces.push(lineTrace([xMin, xMax], [shift, shift], AZURITE, 1.2, { dash: 'dot' }))

    // 值域带
    if (valueRange !== null && Math.abs(amp) > POLE_EPS) {
      shapes.push({
        type: 'rect',
        xref: 'x',
        yref: 'y',
        x0: xMin,
        x1: xMax,
        y0: valueRange[0],
        y1: valueRange[1],
        fillcolor: withAlpha(GAMBOGE, 0.1),
        line: { color: withAlpha(GAMBOGE, 0.5), width: 1 },
        layer: 'below',
      })
    }

    // 奇点的渐近线
    for (const pole of findPoles(family, omega, phase, xMin, xMax)) {
      shapes.push(verticalLine(pole, GAMBOGE))
      const poleText = 'x = ' + formatAngle(pole)
      annotations.push(noteAt(GAMBOGE, poleText, 'x', 'paper', pole, 0.99, 'center', 'top'))
    }

    // 零点与最大值的位置（ω ≠ 0 才有意义）
    if (Math.abs(omega) > POLE_EPS) {
      const zeroInner = family === 'sin' || family === 'tan' ? 0 : HALF_PI
      const peakInner = family === 'sin' ? HALF_PI : family === 'cos' ? 0 : null
      const zeroX = (zeroInner - phase) / omega
      if (zeroX >= xMin && zeroX <= xMax) {
        shapes.push(verticalLine(zeroX, MALACHITE, 'dot'))
        const zeroText = '零点 x = ' + fmt(zeroX, 3)
        annotations.push(noteAt(MALACHITE, zeroText, 'x', 'paper', zeroX, 0.06, 'center', 'bottom'))
      }
      if (peakInner !== null) {
        const peakX = (peakInner - phase) / omega
        if (peakX >= xMin && peakX <= xMax) {
          shapes.push(verticalLine(peakX, PURPLE, 'dot'))
          const peakText = '最大 x = ' + fmt(peakX, 3)
          annotations.push(noteAt(PURPLE, peakText, 'x', 'paper', peakX, 0.06, 'center', 'bottom'))
        }
      }
    }

    // 随角度移动的点：内角 θ 对应的横坐标
    if (thetaX !== null && thetaY !== null) {
      traces.push(
        lineTrace([thetaX, thetaX], [Math.min(0, thetaY), Math.max(0, thetaY)], AZURITE, 1.4, {
          dash: 'dot',
        })
      )
      traces.push(markerTrace([thetaX], [thetaY], AZURITE, 12, { border: PAPER_CARD }))
      const pointValueText = 'f(' + fmt(thetaX, 3) + ') = ' + fmt(thetaY)
      annotations.push(
        note(AZURITE, pointValueText, {
          xref: 'x',
          yref: 'y',
          x: thetaX,
          y: thetaY,
          xanchor: 'left',
          yanchor: 'bottom',
          xshift: 8,
          yshift: 6,
        })
      )
    }

    // 退化情形：常函数
    if (degenerate) {
      const reason = Math.abs(amp) < POLE_EPS ? 'A = 0' : 'ω = 0'
      const degenerateText = '退化：' + reason + ' ⇒ 常函数 y = ' + fmt(shift) + '，周期无意义'
      annotations.push(
        note(CINNABAR, degenerateText, {
          xref: 'paper',
          yref: 'paper',
          x: 0.5,
          y: 0.92,
          xanchor: 'center',
          yanchor: 'top',
        })
      )
    }

    annotations.push(
      ...legendBlock([
        { color: CINNABAR, text: 'y = A·' + familyInfo.label + '(ωx + φ) + k' },
        { color: RULE, text: '基准 y = sin x' },
        { color: AZURITE, text: '中线 y = k' },
      ])
    )

    return { traces, annotations, shapes }
  }, [
    family,
    familyInfo.label,
    amp,
    omega,
    phase,
    shift,
    clip,
    period,
    valueRange,
    degenerate,
    thetaX,
    thetaY,
  ])

  /* ==========================================================
     恒等式模式
     ========================================================== */
  const identityPlot = useMemo(() => {
    const traces: Trace[] = []
    const annotations: Annotation[] = []

    const xMin = -TAU
    const xMax = TAU
    const points = 600
    const xs: number[] = []
    for (let i = 0; i <= points; i += 1) xs.push(xMin + ((xMax - xMin) * i) / points)

    const left = identity.left
    const right = identity.right
    const extraLeft = identity.extraLeft
    const extraRight = identity.extraRight

    traces.push(
      lineTrace(
        xs,
        xs.map((x) => left(x)),
        CINNABAR,
        2.4
      )
    )
    traces.push(
      lineTrace(
        xs,
        xs.map((x) => right(x)),
        INDIGO,
        1.8,
        { dash: 'dash' }
      )
    )
    traces.push(
      lineTrace(
        xs,
        xs.map((x) => extraLeft(x)),
        MALACHITE,
        1.8
      )
    )
    traces.push(
      lineTrace(
        xs,
        xs.map((x) => extraRight(x)),
        PURPLE,
        1.4,
        { dash: 'dash' }
      )
    )

    // 当前点
    const leftValue = left(theta)
    const rightValue = right(theta)

    traces.push(
      lineTrace(
        [theta, theta],
        [Math.min(leftValue, rightValue) - 0.4, Math.max(leftValue, rightValue) + 0.4],
        AZURITE,
        1.2,
        { dash: 'dot' }
      )
    )
    traces.push(markerTrace([theta], [leftValue], CINNABAR, 12, { border: PAPER_CARD }))
    traces.push(markerTrace([theta], [rightValue], INDIGO, 12, { symbol: 'diamond' }))

    const formulaText = identity.formula + '（容差 ' + IDENTITY_TOLERANCE.toExponential(0) + '）'
    annotations.push(noteAt(INK_2, formulaText, 'paper', 'paper', 0.5, 0.97, 'center', 'top'))
    const xText = 'x = ' + formatAngle(theta)
    annotations.push(noteAt(AZURITE, xText, 'x', 'paper', theta, 0.02, 'center', 'bottom'))

    annotations.push(
      ...legendBlock([
        { color: CINNABAR, text: identity.leftLabel },
        { color: INDIGO, text: identity.rightLabel },
        { color: MALACHITE, text: identity.extraLeftLabel },
        { color: PURPLE, text: identity.extraRightLabel },
      ])
    )

    return { traces, annotations, shapes: [] as Annotation[] }
  }, [identity, theta])

  /* ---------- 当前模式对应的图 ---------- */
  const activePlot =
    mode === 'circle' ? circlePlot : mode === 'transform' ? transformPlot : identityPlot

  /* ---------- 布局 ---------- */
  const layout = useMemo(() => {
    const base = {
      uirevision: 'trig-' + mode + '-' + family + '-' + identityId,
      autosize: true,
      showlegend: false,
      hovermode: 'closest',
      dragmode: 'pan',
      margin: { t: 28, r: 26, b: 46, l: 58 },
      annotations: activePlot.annotations,
      shapes: activePlot.shapes,
    }

    if (mode === 'circle') {
      // 左栏单位圆（x2 / y2），右栏 θ 的函数图（x / y）
      return {
        ...base,
        xaxis: {
          ...axisWithView(
            { title: 'θ (rad)', zeroline: true, showspikes: false, domain: [0.54, 1] },
            viewRange?.x ?? defaultView?.x
          ),
        },
        yaxis: {
          ...axisWithView(
            { title: familyInfo.label, zeroline: true, showspikes: false, domain: [0, 1] },
            viewRange?.y ?? defaultView?.y
          ),
        },
        xaxis2: {
          title: 'x',
          domain: [0, 0.44],
          anchor: 'y2',
          range: [-1.8, 1.8],
          showgrid: false,
          zeroline: false,
        },
        yaxis2: {
          title: 'y',
          domain: [0, 1],
          anchor: 'x2',
          range: [-1.8, 1.8],
          showgrid: false,
          zeroline: false,
          scaleanchor: 'x2',
          scaleratio: 1,
          constrain: 'domain',
        },
      }
    }

    return {
      ...base,
      xaxis: {
        ...axisWithView(
          { title: 'x (rad)', zeroline: true, showspikes: false },
          viewRange?.x ?? defaultView?.x
        ),
      },
      yaxis: {
        ...axisWithView(
          { title: mode === 'transform' ? 'y' : '函数值', zeroline: true, showspikes: false },
          viewRange?.y ?? defaultView?.y
        ),
      },
    }
  }, [mode, family, identityId, familyInfo.label, activePlot, defaultView, viewRange])

  /* ---------- 状态文案：全部由数据判断 ---------- */
  const status = useMemo(() => {
    if (mode === 'circle') {
      if (family === 'tan' && tanValue === null) {
        return {
          level: 'warning' as const,
          text: 'θ = ' + formatAngle(theta) + '：tan θ 无定义（x = π/2 + kπ）',
        }
      }
      if (family === 'cot' && cotValue === null) {
        return {
          level: 'warning' as const,
          text: 'θ = ' + formatAngle(theta) + '：cot θ 无定义（x = kπ）',
        }
      }
      return {
        level: 'success' as const,
        text:
          'θ = ' +
          formatAngle(theta) +
          '（' +
          formatDegrees(theta) +
          '）· sin θ = ' +
          fmt(sinValue),
      }
    }
    if (mode === 'transform') {
      if (degenerate) {
        return {
          level: 'warning' as const,
          text:
            '退化：常函数 y = ' +
            fmt(shift) +
            '，周期无意义' +
            (Math.abs(amp) < POLE_EPS ? '（A = 0）' : '（ω = 0）'),
        }
      }
      return {
        level: 'success' as const,
        text:
          '振幅 ' +
          fmt(Math.abs(amp)) +
          ' · 周期 ' +
          fmt(period ?? 0, 4) +
          ' · 初相 ' +
          formatAngle(phase),
      }
    }
    if (identityError <= IDENTITY_TOLERANCE) {
      return {
        level: 'success' as const,
        text: '恒等式成立：区间最大误差 ' + identityError.toExponential(1),
      }
    }
    return {
      level: 'warning' as const,
      text: '恒等式不成立：区间最大误差 ' + identityError.toExponential(1),
    }
  }, [
    mode,
    family,
    theta,
    tanValue,
    cotValue,
    sinValue,
    degenerate,
    amp,
    shift,
    period,
    phase,
    identityError,
  ])

  /* ---------- 读数条 ---------- */
  const renderReadout = () => {
    if (mode === 'circle') {
      return (
        <div className="viz-readout cols-3" aria-label="单位圆的实时读数">
          <div className="viz-readout-head">
            <span className="viz-readout-title">单位圆 · 当前角 θ</span>
            <span className="viz-readout-formula">
              arcsin：[−1, 1] → [−π/2, π/2] · arccos：[−1, 1] → [0, π] · arctan：ℝ → (−π/2, π/2)
            </span>
          </div>
          <span className="viz-readout-side" style={{ color: AZURITE }}>
            θ = {fmt(theta, 4)} rad（{formatDegrees(theta)}）
          </span>
          <span className="viz-readout-cell">
            sin θ = <b>{fmt(sinValue, 4)}</b>
          </span>
          <span className="viz-readout-cell">
            cos θ = <b>{fmt(cosValue, 4)}</b>
          </span>
          <span className={'viz-readout-cell ' + (tanValue === null ? 'bad' : '')}>
            tan θ = {tanValue === null ? '无定义' : <b>{fmt(tanValue, 4)}</b>}
          </span>
          <span className={'viz-readout-cell ' + (cotValue === null ? 'bad' : '')}>
            cot θ = {cotValue === null ? '无定义' : <b>{fmt(cotValue, 4)}</b>}
          </span>
          <span className={'viz-readout-cell ' + (arcsinSame ? 'ok' : 'bad')}>
            arcsin(sin θ) = <b>{fmt(arcsinOfSin, 4)}</b>{' '}
            {arcsinSame ? '✓ 与 θ 相同' : '✗ 主值 ≠ θ（θ 超出 arcsin 的值域分支）'}
          </span>
          <span className={'viz-readout-cell ' + (arccosSame ? 'ok' : 'bad')}>
            arccos(cos θ) = <b>{fmt(arccosOfCos, 4)}</b>{' '}
            {arccosSame ? '✓ 与 θ 相同' : '✗ 主值 ≠ θ（θ 超出 arccos 的值域分支）'}
          </span>
          <span className={'viz-readout-cell ' + (arctanSame ? 'ok' : 'bad')}>
            arctan(tan θ) = {arctanOfTan === null ? '无定义' : <b>{fmt(arctanOfTan, 4)}</b>}{' '}
            {arctanOfTan === null ? '✗' : arctanSame ? '✓ 与 θ 相同' : '✗ 主值 ≠ θ'}
          </span>
          <span className="viz-readout-cell">
            P = (<b>{fmt(cosValue, 3)}</b>, <b>{fmt(sinValue, 3)}</b>)
          </span>
        </div>
      )
    }

    if (mode === 'transform') {
      return (
        <div className="viz-readout cols-3" aria-label="图像变换的实时读数">
          <div className="viz-readout-head">
            <span className="viz-readout-title">y = A·{familyInfo.label}(ωx + φ) + k</span>
            <span className="viz-readout-formula">
              振幅 |A| · 周期 2π/|ω| · 初相 φ · 值域 [k − |A|, k + |A|]
            </span>
          </div>
          <span className="viz-readout-side" style={{ color: AZURITE }}>
            A = {fmt(amp, 3)} · ω = {fmt(omega, 3)} · φ = {fmt(phase, 4)} · k = {fmt(shift, 3)}
          </span>
          <span className={'viz-readout-cell ' + (Math.abs(amp) < POLE_EPS ? 'bad' : '')}>
            振幅 |A| = <b>{fmt(Math.abs(amp), 3)}</b>
            {Math.abs(amp) < POLE_EPS ? ' ✗ A = 0：退化为常函数' : ''}
          </span>
          <span className={'viz-readout-cell ' + (period === null ? 'bad' : '')}>
            周期 T = {period === null ? '无意义' : <b>{fmt(period, 4)}</b>}
            {period === null
              ? ' ✗ ' + (Math.abs(amp) < POLE_EPS ? 'A = 0' : 'ω = 0') + '：常函数没有最小正周期'
              : family === 'tan' || family === 'cot'
                ? '（tan / cot 的最小正周期是 π/|ω|）'
                : ''}
          </span>
          <span className="viz-readout-cell">
            初相 φ = <b>{fmt(phase, 4)}</b>（{formatDegrees(phase)}）
          </span>
          <span className="viz-readout-cell">
            值域 ={' '}
            {valueRange === null ? (
              <b>ℝ（无界）</b>
            ) : (
              <b>
                [{fmt(valueRange[0], 3)}, {fmt(valueRange[1], 3)}]
              </b>
            )}
          </span>
          <span className={'viz-readout-cell ' + (thetaY === null ? 'bad' : '')}>
            {thetaX === null ? (
              'ω = 0：无法定位相位点'
            ) : thetaY === null ? (
              'x = ' + fmt(thetaX, 3) + ' 处无定义'
            ) : (
              <>
                x = <b>{fmt(thetaX, 3)}</b> → y = <b>{fmt(thetaY, 4)}</b>
              </>
            )}
          </span>
          <span className="viz-readout-cell">
            A 的符号 = {signNote(amp)}（A &lt; 0 等价于相位差 π）
          </span>
        </div>
      )
    }

    const leftValue = identity.left(theta)
    const rightValue = identity.right(theta)
    const difference = leftValue - rightValue
    const extraDifference = identity.extraLeft(theta) - identity.extraRight(theta)
    const withinTolerance = Math.abs(difference) <= IDENTITY_TOLERANCE

    return (
      <div className="viz-readout cols-3" aria-label="恒等式的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">{identity.label}</span>
          <span className="viz-readout-formula">{identity.formula}</span>
        </div>
        <span className="viz-readout-side" style={{ color: AZURITE }}>
          x = {fmt(theta, 4)} rad（{formatDegrees(theta)}）
        </span>
        <span className="viz-readout-cell">
          左：{identity.leftLabel} = <b>{fmt(leftValue, 6)}</b>
        </span>
        <span className="viz-readout-cell">
          右：{identity.rightLabel} = <b>{fmt(rightValue, 6)}</b>
        </span>
        <span className={'viz-readout-cell ' + (withinTolerance ? 'ok' : 'bad')}>
          左 − 右 = <b>{difference.toExponential(2)}</b>{' '}
          {withinTolerance ? '✓ 在容差内' : '✗ 超出容差 ' + IDENTITY_TOLERANCE.toExponential(0)}
        </span>
        <span className="viz-readout-cell">
          {identity.extraTitle}：{identity.extraLeftLabel} ={' '}
          <b>{fmt(identity.extraLeft(theta), 6)}</b> · {identity.extraRightLabel} ={' '}
          <b>{fmt(identity.extraRight(theta), 6)}</b>
        </span>
        <span
          className={
            'viz-readout-cell ' + (Math.abs(extraDifference) <= IDENTITY_TOLERANCE ? 'ok' : 'bad')
          }
        >
          附加式差值 = <b>{extraDifference.toExponential(2)}</b>{' '}
          {Math.abs(extraDifference) <= IDENTITY_TOLERANCE ? '✓' : '✗'}
        </span>
        <span
          className={'viz-readout-cell ' + (identityError <= IDENTITY_TOLERANCE ? 'ok' : 'bad')}
        >
          区间最大误差 = <b>{identityError.toExponential(2)}</b>{' '}
          {identityError <= IDENTITY_TOLERANCE ? '✓' : '✗'}
        </span>
      </div>
    )
  }

  /* ---------- 预设是否命中 ---------- */
  const isPresetActive = (preset: Preset) =>
    preset.family === family &&
    preset.amp === amp &&
    preset.omega === omega &&
    preset.phase === phase &&
    preset.shift === shift &&
    preset.mode === mode &&
    preset.identity === identityId

  const applyPreset = (preset: Preset) => {
    setFamily(preset.family)
    setAmp(preset.amp)
    setOmega(preset.omega)
    setPhase(preset.phase)
    setShift(preset.shift)
    setMode(preset.mode)
    setIdentityId(preset.identity)
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }

  const cardTitle =
    mode === 'circle'
      ? '单位圆与三角函数的定义'
      : mode === 'transform'
        ? '振幅 · 周期 · 初相 · 平移的图像变换'
        : '三角恒等式的数值验证'

  const cardSubtitle =
    mode === 'circle'
      ? '左图是单位圆上的点 P(cosθ, sinθ)，右图是把 θ 的函数描点成曲线；tan / cot 在奇点处断开。'
      : mode === 'transform'
        ? '把变换后的曲线与基准 y = sin x 画在一起；虚线是渐近线、零点与最大值的位置。'
        : identity.desc +
          '左右两边分别求值再相减，差值应当落在数值容差之内；区间最大误差由 ' +
          IDENTITY_POINTS +
          ' 个采样点算出。'

  /* ---------- 说明栏里的两行读数 ---------- */
  const parameterRows: Array<[string, string]> = [
    ['函数族', familyInfo.label],
    ['振幅 A', fmt(amp, 3)],
    ['角频率 ω', fmt(omega, 3)],
    ['初相 φ', fmt(phase, 4) + '（' + formatDegrees(phase) + '）'],
    ['平移 k', fmt(shift, 3)],
    ['周期', period === null ? '无意义（常函数）' : fmt(period, 4)],
    [
      '值域',
      valueRange === null
        ? 'ℝ（无界）'
        : '[' + fmt(valueRange[0], 3) + ', ' + fmt(valueRange[1], 3) + ']',
    ],
    ['当前 θ', fmt(theta, 4) + ' rad（' + formatDegrees(theta) + '）'],
  ]

  const inverseRows: Array<[string, string]> = [
    ['arcsin', '定义域 [−1, 1] · 值域 [−π/2, π/2]'],
    ['arccos', '定义域 [−1, 1] · 值域 [0, π]'],
    ['arctan', '定义域 ℝ · 值域 (−π/2, π/2)'],
    ['arcsin(sin θ)', fmt(arcsinOfSin, 4)],
    ['arccos(cos θ)', fmt(arccosOfCos, 4)],
    ['arctan(tan θ)', arctanOfTan === null ? '无定义' : fmt(arctanOfTan, 4)],
  ]

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/foundation"
        backLabel="返回预备知识"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '预备知识', path: '/subject/foundation' },
          { label: '三角函数实验' },
        ]}
        title="三角函数：定义 · 图像 · 恒等式 · 变换"
      />

      <VisualizationWorkspace
        visualizationTitle="三角函数实验台"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="选择函数族，调整振幅、频率、初相与平移"
            footer={
              <div className="limit-animation-controls">
                <button
                  type="button"
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                >
                  {isPlaying ? '暂停扫描' : '扫描 θ：0 → 2π'}
                </button>
                <button type="button" className="btn btn-secondary btn-sm" onClick={resetAnimation}>
                  重置到 θ = 0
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
            <TabBar tabs={MODE_TABS} active={mode} onChange={setMode} label="实验模式" />

            <div className="form-section">
              <div className="form-section-title">函数族</div>
              <div className="limit-example-chips">
                {FAMILIES.map((item) => (
                  <button
                    key={item.id}
                    type="button"
                    className={'limit-example-chip ' + (family === item.id ? 'active' : '')}
                    onClick={() => setFamily(item.id)}
                  >
                    <span className="limit-example-name">{item.label}</span>
                    <span className="limit-example-desc">{item.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">变换参数（图像变换模式生效）</div>
              <div className="form-group">
                <label>振幅 A</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="-3"
                    max="3"
                    step="0.1"
                    value={amp}
                    onChange={(e) => setAmp(parseFloat(e.target.value))}
                  />
                  <span className="slider-value">{fmt(amp, 2)}</span>
                </div>
              </div>
              <div className="form-group">
                <label>角频率 ω</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="-4"
                    max="4"
                    step="0.1"
                    value={omega}
                    onChange={(e) => setOmega(parseFloat(e.target.value))}
                  />
                  <span className="slider-value">{fmt(omega, 2)}</span>
                </div>
              </div>
              <div className="form-group">
                <label>初相 φ</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min={-Math.PI}
                    max={Math.PI}
                    step="0.01"
                    value={phase}
                    onChange={(e) => setPhase(parseFloat(e.target.value))}
                  />
                  <span className="slider-value">
                    {fmt(phase, 2)}（{formatDegrees(phase)}）
                  </span>
                </div>
              </div>
              <div className="form-group">
                <label>纵向平移 k</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="-3"
                    max="3"
                    step="0.1"
                    value={shift}
                    onChange={(e) => setShift(parseFloat(e.target.value))}
                  />
                  <span className="slider-value">{fmt(shift, 2)}</span>
                </div>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">角度 θ</div>
              <div className="form-group">
                <label>θ ∈ [0, 2π]</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="0"
                    max={TAU}
                    step="0.005"
                    value={theta}
                    onChange={(e) => seek(parseFloat(e.target.value) / TAU)}
                  />
                  <span className="slider-value">
                    {fmt(theta, 3)}（{formatDegrees(theta)}）
                  </span>
                </div>
              </div>
            </div>

            {mode === 'identity' && (
              <div className="form-section">
                <div className="form-section-title">恒等式</div>
                <div className="limit-example-chips">
                  {identityDefs.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      className={'limit-example-chip ' + (identityId === item.id ? 'active' : '')}
                      onClick={() => setIdentityId(item.id)}
                    >
                      <span className="limit-example-name">{item.label}</span>
                      <span className="limit-example-desc">{item.formula}</span>
                    </button>
                  ))}
                </div>
                {identityId === 'addition' && (
                  <div className="form-group">
                    <label>固定角 α</label>
                    <div className="slider-container">
                      <input
                        type="range"
                        min={-Math.PI}
                        max={Math.PI}
                        step="0.01"
                        value={alpha}
                        onChange={(e) => setAlpha(parseFloat(e.target.value))}
                      />
                      <span className="slider-value">
                        {fmt(alpha, 2)}（{formatDegrees(alpha)}）
                      </span>
                    </div>
                  </div>
                )}
              </div>
            )}

            <div className="form-section">
              <div className="form-section-title">预设示例（含反例与退化）</div>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={'limit-example-chip ' + (isPresetActive(preset) ? 'active' : '')}
                    onClick={() => applyPreset(preset)}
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
            title={cardTitle}
            subtitle={cardSubtitle}
            rightAction={
              <div className="limit-status-badge-wrapper">
                <span className={'limit-status-badge ' + status.level}>{status.text}</span>
              </div>
            }
          >
            <div className="viz-stage">
              {renderReadout()}
              <div className="visualization-plot-wrapper">
                <Plot
                  data={activePlot.traces as unknown as PlotParams['data']}
                  layout={layout as unknown as PlotParams['layout']}
                  config={{ responsive: true, scrollZoom: true }}
                  onRelayout={handleRelayout}
                  style={{ width: '100%', height: '100%' }}
                />
              </div>
            </div>
          </VisualizationCard>
        }
        infoPanels={
          <>
            <CollapsibleSection title="当前参数" defaultExpanded={true}>
              <div className="info-grid">
                {parameterRows.map(([label, value]) => (
                  <div className="info-item" key={label}>
                    <span>{label}</span>
                    <span>{value}</span>
                  </div>
                ))}
              </div>
            </CollapsibleSection>

            <CollapsibleSection title="反三角函数" defaultExpanded={true}>
              <div className="info-grid">
                {inverseRows.map(([label, value]) => (
                  <div className="info-item" key={label}>
                    <span>{label}</span>
                    <span>{value}</span>
                  </div>
                ))}
              </div>
              <p className="viz-note">
                反三角函数取的是主值：arcsin 只落在 [−π/2, π/2]，arccos 只落在 [0, π]， arctan
                只落在 (−π/2, π/2)。因此 arcsin(sin θ) 在 θ 超出主值区间时并不等于 θ，
                读数条会把这种「主值 ≠ θ」的情况标成红色。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                <span style={{ color: CINNABAR }}>●</span> 当前点 / 已描的曲线
                <br />
                <span style={{ color: AZURITE }}>●</span> 投影、引导线与中线 y = k
                <br />
                <span style={{ color: GAMBOGE }}>┆</span> 渐近线与切线构造（tan / cot）
                <br />
                <span style={{ color: MALACHITE }}>┆</span> 零点位置
                <br />
                <span style={{ color: PURPLE }}>┆</span> 最大值位置
                <br />
                <span style={{ color: RULE }}>▬</span> 基准曲线与完整曲线
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="方法与局限" defaultExpanded={false} variant="warning">
              <p className="info-text">
                单位圆的左栏用等比例坐标（scaleanchor），保证圆看起来是圆；右栏是 θ 的函数图， tan /
                cot 的取值在 |y| &gt; 9 处被截断并断开，所以靠近渐近线的曲线会被「切掉」
                而不是无限上升。恒等式的验证是数值验证：在 [−2π, 2π] 上取 {IDENTITY_POINTS}{' '}
                个采样点，比较左右两边的差值，容差取 1e-10；它验证的是数值层面的一致，不能代替
                数学证明。周期公式在 ω = 0 时没有意义，页面会明确报「周期无意义」，而不是给出
                一个无穷大的数字。
              </p>
            </CollapsibleSection>
          </>
        }
      />

      <p className="viz-note">
        方法：全部计算在浏览器内完成，不调用后端接口。曲线由 y = A·f(ωx + φ) + k 的解析式采样得到，
        奇点（tan 的 π/2 + kπ、cot 的 kπ）处把采样值写成空值，Plotly 因此断开曲线，并用虚线画出
        竖直渐近线。恒等式的数值验证容差为 1e-10（在 [−2π, 2π] 上取 {IDENTITY_POINTS} 个采样点）。
        局限：A = 0 或 ω = 0 时函数退化为常函数，周期与初相都失去意义，此时读数条会如实报告
        「周期无意义」；tan / cot 的图像按 |y| ≤ 9 截断显示，靠近渐近线的真实数值无法从图上读出，
        需要用读数条或定义式计算。
      </p>
    </div>
  )
}
