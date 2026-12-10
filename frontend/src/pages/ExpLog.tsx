/**
 * 指数与对数：性质、运算法则、图像特征、互为反函数、换底公式。
 *
 * 纯前端本地计算：不调用任何后端接口，所有数值都在浏览器里现算。
 * 页面骨架沿用 SequenceLimit.tsx 的实验页样板：
 *   PageHeader → VisualizationWorkspace（左控制 / 中图表 / 右说明）
 * 图表区固定为 div.viz-stage > div.viz-readout + 图表，读数条给出可核对的数字。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { Data } from 'plotly.js'

import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import TabBar from '../components/TabBar'
import ErrorState from '../components/ErrorState'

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

/* ------------------------------------------------------------------ *
 * 类型
 * ------------------------------------------------------------------ */

/** 四个观察模式 */
type ModeKey = 'exp' | 'log' | 'inverse' | 'law'

/** 底数的三种状态：正常 / 退化（a = 1）/ 非法（a ≤ 0 或不是有限数） */
type BaseKind = 'normal' | 'degenerate' | 'illegal'

/** 分享参数：a 底数、b 第二底数、m 模式、x 扫描位置、y 乘除法则里的 y、n 指数 */
type ExpLogShare = {
  a: number
  b: number
  m: string
  x: number
  y: number
  n: number
}

/** 图上的标注（自绘类型，避免使用 any） */
type PlotAnnotation = {
  showarrow: boolean
  editable: boolean
  font: { family: string; size: number; color: string }
  bgcolor: string
  borderpad: number
  text: string
  x?: number | string
  y?: number | string
  xref?: string
  yref?: string
  xanchor?: string
  yanchor?: string
  xshift?: number
  yshift?: number
}

/** 图上的辅助线（自绘类型） */
type PlotShape = {
  type: 'line'
  xref: string
  yref: string
  x0?: number
  x1?: number
  y0?: number
  y1?: number
  line?: { color: string; width: number; dash?: string }
}

/** 坐标轴配置 */
type AxisConfig = {
  autorange: boolean
  range?: [number, number]
  title?: string
  zeroline?: boolean
  showspikes?: boolean
}

/** 本页的图表布局 */
type ExpLogLayout = {
  uirevision: string
  xaxis: AxisConfig
  yaxis: AxisConfig
  showlegend: boolean
  hovermode: string
  dragmode: string
  autosize: boolean
  annotations: PlotAnnotation[]
  shapes: PlotShape[]
  margin: { t: number; r: number; b: number; l: number }
}

/** 曲线上的一组采样点 */
type CurvePoints = {
  x: number[]
  y: number[]
}

/** 预设条目 */
type ExpLogPreset = {
  key: string
  name: string
  desc: string
  base: number
  mode: ModeKey
}

/** 自定义图例条目 */
type LegendItem = {
  symbol: string
  label: string
  color: string
}

/** 数值验证条目 */
type LawCheck = {
  key: string
  label: string
  left: number
  right: number
  diff: number
  ok: boolean
}

/** 图上标出的一个点 */
type MarkPoint = {
  key: string
  x: number
  y: number
  color: string
  label: string
}

/* ------------------------------------------------------------------ *
 * 常量
 * ------------------------------------------------------------------ */

const MODES: Array<{ key: ModeKey; label: string }> = [
  { key: 'exp', label: '指数函数' },
  { key: 'log', label: '对数函数' },
  { key: 'inverse', label: '互为反函数' },
  { key: 'law', label: '运算法则' },
]

/** 动画一轮的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 6000

/** 曲线采样点数 */
const CURVE_SAMPLES = 400

/** 数值验证容差：|左 − 右| ≤ TOLERANCE 判为通过 */
const TOLERANCE = 1e-9

/** 纵轴取景上限：超过该量级的值不进视窗（曲线仍会画到画面外） */
const Y_CAP = 12

/** 底数滑块范围；超出范围的底数只能用数值输入 */
const BASE_SLIDER_MIN = -1
const BASE_SLIDER_MAX = 10

/** 数值输入允许的底数范围（防止指数溢出） */
const BASE_INPUT_LIMIT = 100
const BASE_INPUT_FLOOR = 0.01

/** 第二底数 b 的取值范围（换底公式用） */
const SECOND_BASE_MIN = 0.1
const SECOND_BASE_MAX = 10

/** 默认分享参数 */
const SHARE_DEFAULTS: ExpLogShare = {
  a: 2,
  b: 10,
  m: 'exp',
  x: 0,
  y: 1.5,
  n: 3,
}

/** 预设：包含正常情形与反例 / 退化情形 */
const PRESETS: ExpLogPreset[] = [
  { key: 'two', name: '2^x', desc: '底数 2：a > 1，严格递增', base: 2, mode: 'exp' },
  { key: 'e', name: 'e^x', desc: '自然指数：过定点 (0,1)，增长最快', base: Math.E, mode: 'exp' },
  { key: 'half', name: '(1/2)^x', desc: '反例：0 < a < 1 时严格递减', base: 0.5, mode: 'exp' },
  {
    key: 'log2',
    name: 'log_2(x)',
    desc: '以 2 为底：定义域 (0,+∞)，过 (1,0)',
    base: 2,
    mode: 'log',
  },
  { key: 'ln', name: 'ln(x)', desc: '自然对数：底数 e', base: Math.E, mode: 'log' },
  { key: 'log10', name: 'log_10(x)', desc: '常用对数：底数 10', base: 10, mode: 'log' },
  {
    key: 'one',
    name: 'a = 1（退化）',
    desc: 'a^x 退化为常函数 1；log_1 x 无定义',
    base: 1,
    mode: 'exp',
  },
  {
    key: 'nonpositive',
    name: 'a ≤ 0（非法）',
    desc: '输入被拒绝：指数函数要求 a > 0 且 a ≠ 1',
    base: -0.5,
    mode: 'exp',
  },
]

/* ------------------------------------------------------------------ *
 * 纯函数工具
 * ------------------------------------------------------------------ */

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function isModeKey(value: string): value is ModeKey {
  return value === 'exp' || value === 'log' || value === 'inverse' || value === 'law'
}

/** 判定底数属于哪一种状态；判定完全由数值决定，不写死结论 */
function classifyBase(base: number): BaseKind {
  if (!Number.isFinite(base)) return 'illegal'
  if (base <= 0) return 'illegal'
  if (Math.abs(base - 1) < 1e-12) return 'degenerate'
  return 'normal'
}

/** 底数所在的区间描述 */
function baseIntervalLabel(base: number): string {
  if (base > 1) return 'a = ' + fmt(base, 4) + ' > 1'
  if (base < 1) return '0 < a = ' + fmt(base, 4) + ' < 1'
  return 'a = 1'
}

/** 单调性结论：由底数与函数类型决定 */
function monotonicLabel(base: number, kind: 'exp' | 'log'): string {
  if (kind === 'exp') {
    if (base > 1) return '在 R 上严格递增'
    if (base < 1) return '在 R 上严格递减'
    return '常函数（既不递增也不递减）'
  }
  if (base > 1) return '在 (0,+∞) 上严格递增'
  if (base < 1) return '在 (0,+∞) 上严格递减'
  return '无定义'
}

/** 底数写成公式里的样子：e 写成 e，其余写数值 */
function baseLabel(base: number): string {
  if (Math.abs(base - Math.E) < 1e-12) return 'e'
  return fmt(base, 4)
}

/** 采样 y = a^x */
function sampleExp(base: number, xMin: number, xMax: number, count: number): CurvePoints {
  const x: number[] = []
  const y: number[] = []
  for (let i = 0; i <= count; i += 1) {
    const t = xMin + ((xMax - xMin) * i) / count
    x.push(t)
    y.push(Math.pow(base, t))
  }
  return { x, y }
}

/**
 * 采样 y = log_a(x)。
 * x 必须为正；采样点按指数分布取，使 x → 0⁺ 一侧足够密，图像的“断开”看得出来。
 */
function sampleLog(base: number, xMin: number, xMax: number, count: number): CurvePoints {
  const x: number[] = []
  const y: number[] = []
  const ratio = xMax / xMin
  for (let i = 0; i <= count; i += 1) {
    const t = i / count
    const xv = xMin * Math.pow(ratio, t)
    x.push(xv)
    y.push(Math.log(xv) / Math.log(base))
  }
  return { x, y }
}

/** 由一组样本定纵轴视窗；超过 Y_CAP 的值不进视窗，避免被极端值压扁 */
function viewFromSamples(samples: number[], includeZero: boolean): [number, number] {
  const usable = samples.filter((v) => Number.isFinite(v) && Math.abs(v) <= Y_CAP)
  if (usable.length === 0) return [-1, 1]
  let min = Math.min(...usable)
  let max = Math.max(...usable)
  if (includeZero) min = Math.min(min, 0)
  if (max - min < 1e-6) {
    min -= 0.5
    max += 0.5
  }
  const pad = (max - min) * 0.08
  return [min - pad, max + pad]
}

/** 每个模式的扫描区间与横轴显示区间 */
type ModeGeometry = {
  scan: [number, number]
  plot: [number, number]
}

function modeGeometry(mode: ModeKey): ModeGeometry {
  switch (mode) {
    case 'log':
      return { scan: [0.02, 8], plot: [0, 8] }
    case 'inverse':
      return { scan: [-3, 6], plot: [-3, 6] }
    case 'law':
      return { scan: [0.25, 2], plot: [0, 16] }
    default:
      return { scan: [-4, 4], plot: [-4, 4] }
  }
}

/* ------------------------------------------------------------------ *
 * 页面
 * ------------------------------------------------------------------ */

export default function ExpLog() {
  // 分享状态：底数、第二底数、模式、扫描位置写进 URL，复制链接即可复现这张图。
  const { initial: shared, publish: publishShare } = useShareState(SHARE_DEFAULTS)

  const [mode, setMode] = useState<ModeKey>(() => (isModeKey(shared.m) ? shared.m : 'exp'))
  const [base, setBase] = useState<number>(shared.a)
  const [baseInput, setBaseInput] = useState<string>(String(shared.a))
  const [baseError, setBaseError] = useState<string | null>(null)
  const [secondBase, setSecondBase] = useState<number>(shared.b)
  const [secondBaseInput, setSecondBaseInput] = useState<string>(String(shared.b))
  const [mulY, setMulY] = useState<number>(shared.y)
  const [powerN, setPowerN] = useState<number>(shared.n)
  const [scanX, setScanX] = useState<number>(shared.x)

  // 动画
  const [isPlaying, setIsPlaying] = useState(false)
  const [animationSpeed, setAnimationSpeed] = useState(1)
  const scanRef = useRef(scanX)

  // 用户自己的缩放 / 平移视图
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  const baseKind = useMemo(() => classifyBase(base), [base])
  const logAvailable = baseKind === 'normal'
  const secondBaseKind = useMemo(() => classifyBase(secondBase), [secondBase])
  const secondLogAvailable = secondBaseKind === 'normal'
  const geometry = useMemo(() => modeGeometry(mode), [mode])

  // 换模式回到自动定标；换底数保留视野，方便对比曲线形状的变化
  useEffect(() => {
    setViewRange(null)
  }, [mode])

  // 扫描位置始终落在当前模式的扫描区间里
  useEffect(() => {
    setScanX((current) => clamp(current, geometry.scan[0], geometry.scan[1]))
  }, [geometry])

  // 参数变化时同步进 URL（分享 hook 内部做了 250ms 防抖与 replace）
  useEffect(() => {
    if (isPlaying) return
    publishShare({
      a: base,
      b: secondBase,
      m: mode,
      x: Math.round(scanX * 1000) / 1000,
      y: mulY,
      n: powerN,
    })
  }, [base, secondBase, mode, scanX, mulY, powerN, isPlaying, publishShare])

  // 扫描位置写进 ref，供动画循环读取
  useEffect(() => {
    scanRef.current = scanX
  }, [scanX])

  // 扫描动画：requestAnimationFrame 推进扫描位置，滑块可随时拖动接管
  useEffect(() => {
    if (!isPlaying) return undefined
    let frame = 0
    let last: number | null = null
    const duration = ANIMATION_DURATION_MS / animationSpeed
    const span = geometry.scan[1] - geometry.scan[0]

    const tick = (now: number) => {
      if (last !== null) {
        const next = scanRef.current + (span * (now - last)) / duration
        if (next >= geometry.scan[1]) {
          scanRef.current = geometry.scan[1]
          setScanX(geometry.scan[1])
          setIsPlaying(false)
          return
        }
        scanRef.current = next
        setScanX(next)
      }
      last = now
      frame = requestAnimationFrame(tick)
    }

    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [isPlaying, animationSpeed, geometry])

  const progress = useMemo(() => {
    const span = geometry.scan[1] - geometry.scan[0]
    if (span <= 0) return 0
    return clamp((scanX - geometry.scan[0]) / span, 0, 1)
  }, [scanX, geometry])

  const togglePlay = useCallback(() => {
    if (baseKind === 'illegal') return
    if (!isPlaying && scanX >= geometry.scan[1] - 1e-9) {
      scanRef.current = geometry.scan[0]
      setScanX(geometry.scan[0])
    }
    setIsPlaying((previous) => !previous)
  }, [baseKind, isPlaying, scanX, geometry])

  const resetAnimation = useCallback(() => {
    setIsPlaying(false)
    scanRef.current = geometry.scan[0]
    setScanX(geometry.scan[0])
  }, [geometry])

  const seek = useCallback(
    (value: number) => {
      setIsPlaying(false)
      const next = geometry.scan[0] + clamp(value, 0, 1) * (geometry.scan[1] - geometry.scan[0])
      scanRef.current = next
      setScanX(next)
    },
    [geometry]
  )

  /** 输入底数：不合法的写法直接被拒绝并给出中文提示 */
  const commitBase = useCallback((raw: string) => {
    setBaseInput(raw)
    const trimmed = raw.trim()
    if (trimmed === '') {
      setBaseError('底数不能为空，请填一个非零的数')
      return
    }
    const value = Number(trimmed)
    if (!Number.isFinite(value)) {
      setBaseError('底数必须是有限的实数')
      return
    }
    if (Math.abs(value) > BASE_INPUT_LIMIT) {
      setBaseError('底数超出可视范围（|a| ≤ ' + BASE_INPUT_LIMIT + '），否则 a^x 会溢出')
      return
    }
    if (value !== 0 && Math.abs(value) < BASE_INPUT_FLOOR) {
      setBaseError('底数太小（0 < |a| < ' + BASE_INPUT_FLOOR + '），否则 a^x 会溢出')
      return
    }
    setBaseError(null)
    setBase(value)
  }, [])

  const commitSecondBase = useCallback((raw: string) => {
    setSecondBaseInput(raw)
    const trimmed = raw.trim()
    if (trimmed === '') {
      setSecondBase(1)
      return
    }
    const value = Number(trimmed)
    if (!Number.isFinite(value)) {
      return
    }
    if (value <= 0 || value > BASE_INPUT_LIMIT) {
      return
    }
    setSecondBase(value)
  }, [])

  const applyPreset = useCallback((preset: ExpLogPreset) => {
    setBase(preset.base)
    setBaseInput(String(preset.base))
    setBaseError(null)
    setMode(preset.mode)
    setViewRange(null)
    setIsPlaying(false)
    const g = modeGeometry(preset.mode)
    const mid = (g.scan[0] + g.scan[1]) / 2
    scanRef.current = mid
    setScanX(mid)
  }, [])

  /* ---------------- 当前扫描点上的函数值 ---------------- */

  const expAtScan = useMemo(() => {
    if (baseKind === 'illegal') return null
    const value = Math.pow(base, scanX)
    return Number.isFinite(value) ? value : null
  }, [base, scanX, baseKind])

  const logAtScan = useMemo(() => {
    if (!logAvailable || !(scanX > 0)) return null
    const value = Math.log(scanX) / Math.log(base)
    return Number.isFinite(value) ? value : null
  }, [base, scanX, logAvailable])

  /* ---------------- 反函数模式的数值验证 ---------------- */

  const inverseSamples = useMemo(() => {
    if (!logAvailable) return []
    const xs = [-3, -2, -1, -0.5, 0, 0.5, 1, 2, 3]
    return xs.map((x) => {
      const power = Math.pow(base, x)
      const back = Math.log(power) / Math.log(base)
      return { x, power, back, diff: Math.abs(back - x) }
    })
  }, [base, logAvailable])

  const inversePowerSamples = useMemo(() => {
    if (!logAvailable) return []
    const xs = [0.25, 0.5, 1, 2, 4, 8]
    return xs.map((x) => {
      const lg = Math.log(x) / Math.log(base)
      const back = Math.pow(base, lg)
      return { x, lg, back, diff: Math.abs(back - x) }
    })
  }, [base, logAvailable])

  const inverseMaxDiff = useMemo(() => {
    const diffs = [...inverseSamples.map((s) => s.diff), ...inversePowerSamples.map((s) => s.diff)]
    if (diffs.length === 0) return null
    return Math.max(...diffs)
  }, [inverseSamples, inversePowerSamples])

  /* ---------------- 运算法则的数值验证 ---------------- */

  const lawChecks = useMemo<LawCheck[]>(() => {
    if (!logAvailable || !(scanX > 0) || !(mulY > 0)) return []
    const lnA = Math.log(base)
    const lg = (value: number) => Math.log(value) / lnA
    const checks: LawCheck[] = []

    const push = (key: string, label: string, left: number, right: number) => {
      if (!Number.isFinite(left) || !Number.isFinite(right)) return
      const diff = Math.abs(left - right)
      checks.push({ key, label, left, right, diff, ok: diff <= TOLERANCE })
    }

    push('mul', 'log_a(xy) = log_a x + log_a y', lg(scanX * mulY), lg(scanX) + lg(mulY))
    push('div', 'log_a(x/y) = log_a x − log_a y', lg(scanX / mulY), lg(scanX) - lg(mulY))
    push('pow', 'log_a(x^n) = n · log_a x', lg(Math.pow(scanX, powerN)), powerN * lg(scanX))
    push('ln', 'log_a x = ln x / ln a', lg(scanX), Math.log(scanX) / lnA)

    if (secondLogAvailable) {
      const lgB = (value: number) => Math.log(value) / Math.log(secondBase)
      push('change', 'log_a x = log_b x ÷ log_b a', lg(scanX), lgB(scanX) / lgB(base))
    }

    return checks
  }, [base, secondBase, logAvailable, secondLogAvailable, scanX, mulY, powerN])

  const lawAllOk = lawChecks.length > 0 && lawChecks.every((check) => check.ok)

  /* ---------------- 图上标出的点（运算法则模式） ---------------- */

  const lawPoints = useMemo<MarkPoint[]>(() => {
    if (!logAvailable || !(scanX > 0) || !(mulY > 0)) return []
    const lnA = Math.log(base)
    const lg = (value: number) => Math.log(value) / lnA
    const points: MarkPoint[] = [
      { key: 'x', x: scanX, y: lg(scanX), color: AZURITE, label: 'x' },
      { key: 'y', x: mulY, y: lg(mulY), color: GAMBOGE, label: 'y' },
      { key: 'xy', x: scanX * mulY, y: lg(scanX * mulY), color: CINNABAR, label: 'xy' },
      { key: 'quo', x: scanX / mulY, y: lg(scanX / mulY), color: PURPLE, label: 'x/y' },
    ]
    points.push({
      key: 'pow',
      x: Math.pow(scanX, powerN),
      y: lg(Math.pow(scanX, powerN)),
      color: MALACHITE,
      label: 'x^' + powerN,
    })
    if (secondLogAvailable) {
      points.push({
        key: 'logb',
        x: scanX,
        y: Math.log(scanX) / Math.log(secondBase),
        color: INDIGO,
        label: 'log_b x',
      })
    }
    return points
  }, [base, secondBase, logAvailable, secondLogAvailable, scanX, mulY, powerN])

  /* ---------------- 默认视野 ---------------- */

  const defaultView = useMemo<ViewRange | null>(() => {
    if (baseKind === 'illegal') return null
    const [px0, px1] = geometry.plot
    const samples: number[] = []

    if (mode === 'exp' || mode === 'inverse') {
      samples.push(...sampleExp(base, px0, px1, CURVE_SAMPLES).y)
    }
    if (logAvailable && (mode === 'log' || mode === 'inverse' || mode === 'law')) {
      samples.push(...sampleLog(base, 0.02, px1, CURVE_SAMPLES).y)
    }
    if (mode === 'inverse') {
      for (let i = 0; i <= 40; i += 1) {
        samples.push(px0 + ((px1 - px0) * i) / 40)
      }
    }
    if (mode === 'law') {
      samples.push(...lawPoints.map((point) => point.y))
    }
    if (mode === 'exp') {
      samples.push(0)
    }
    if (mode === 'log') {
      samples.push(0)
    }
    if (samples.length === 0) return null

    const includeZero = mode === 'exp' || mode === 'log' || mode === 'inverse'
    return { x: [px0, px1], y: viewFromSamples(samples, includeZero) }
  }, [mode, base, baseKind, logAvailable, geometry, lawPoints])

  /* ---------------- 曲线与图元 ---------------- */

  const traces = useMemo<Data[]>(() => {
    if (baseKind === 'illegal') return []
    const [px0, px1] = geometry.plot
    const result: Data[] = []

    if (mode === 'exp' || mode === 'inverse') {
      const curve = sampleExp(base, px0, px1, CURVE_SAMPLES)
      result.push({
        x: curve.x,
        y: curve.y,
        type: 'scatter',
        mode: 'lines',
        name: 'y = a^x',
        line: { color: CINNABAR, width: 2.5 },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    if (logAvailable && (mode === 'log' || mode === 'inverse' || mode === 'law')) {
      const curve = sampleLog(base, 0.02, px1, CURVE_SAMPLES)
      result.push({
        x: curve.x,
        y: curve.y,
        type: 'scatter',
        mode: 'lines',
        name: 'y = log_a(x)',
        line: { color: AZURITE, width: 2.5 },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    if (mode === 'inverse') {
      result.push({
        x: [px0, px1],
        y: [px0, px1],
        type: 'scatter',
        mode: 'lines',
        name: 'y = x',
        line: { color: INK_2, width: 1.6, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      })
      // 定点 (0,1) 属于 aˣ；(1,0) 属于 log_a x，对数不可用时不画
      result.push({
        x: [0],
        y: [1],
        type: 'scatter',
        mode: 'markers',
        name: '定点 (0,1)',
        marker: {
          color: MALACHITE,
          size: 10,
          symbol: 'diamond',
          line: { color: PAPER_CARD, width: 1.5 },
        },
        hoverinfo: 'skip',
        showlegend: false,
      })
      if (logAvailable) {
        result.push({
          x: [1],
          y: [0],
          type: 'scatter',
          mode: 'markers',
          name: '定点 (1,0)',
          marker: {
            color: MALACHITE,
            size: 10,
            symbol: 'diamond',
            line: { color: PAPER_CARD, width: 1.5 },
          },
          hoverinfo: 'skip',
          showlegend: false,
        })
      }
    }

    if (mode === 'exp') {
      result.push({
        x: [0],
        y: [1],
        type: 'scatter',
        mode: 'markers',
        name: '定点 (0,1)',
        marker: {
          color: MALACHITE,
          size: 11,
          symbol: 'diamond',
          line: { color: PAPER_CARD, width: 1.5 },
        },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    if (mode === 'log' && logAvailable) {
      result.push({
        x: [1],
        y: [0],
        type: 'scatter',
        mode: 'markers',
        name: '定点 (1,0)',
        marker: {
          color: MALACHITE,
          size: 11,
          symbol: 'diamond',
          line: { color: PAPER_CARD, width: 1.5 },
        },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    if (mode === 'inverse' && expAtScan !== null && logAtScan !== null) {
      // P = (x, a^x) 与它关于 y = x 的对称点 P' = (a^x, x)
      result.push({
        x: [scanX, expAtScan],
        y: [expAtScan, scanX],
        type: 'scatter',
        mode: 'lines',
        name: '对称线段 PP′',
        line: { color: INK_2, width: 1.4, dash: 'dot' },
        hoverinfo: 'skip',
        showlegend: false,
      })
      result.push({
        x: [scanX],
        y: [expAtScan],
        type: 'scatter',
        mode: 'markers',
        name: 'P',
        marker: { color: CINNABAR, size: 12, line: { color: PAPER_CARD, width: 1.5 } },
        hoverinfo: 'x+y',
        showlegend: false,
      })
      result.push({
        x: [expAtScan],
        y: [scanX],
        type: 'scatter',
        mode: 'markers',
        name: 'P′',
        marker: { color: AZURITE, size: 12, line: { color: PAPER_CARD, width: 1.5 } },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    if (mode === 'exp' && expAtScan !== null) {
      result.push({
        x: [scanX],
        y: [expAtScan],
        type: 'scatter',
        mode: 'markers',
        name: '当前点',
        marker: { color: AZURITE, size: 12, line: { color: PAPER_CARD, width: 1.5 } },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    if (mode === 'log' && logAtScan !== null) {
      result.push({
        x: [scanX],
        y: [logAtScan],
        type: 'scatter',
        mode: 'markers',
        name: '当前点',
        marker: { color: CINNABAR, size: 12, line: { color: PAPER_CARD, width: 1.5 } },
        hoverinfo: 'x+y',
        showlegend: false,
      })
    }

    if (mode === 'law') {
      for (const point of lawPoints) {
        result.push({
          x: [point.x],
          y: [point.y],
          type: 'scatter',
          mode: 'markers',
          name: point.label,
          marker: { color: point.color, size: 11, line: { color: PAPER_CARD, width: 1.5 } },
          hoverinfo: 'x+y',
          showlegend: false,
        })
      }
    }

    return result
  }, [mode, base, baseKind, logAvailable, geometry, scanX, expAtScan, logAtScan, lawPoints])

  const shapes = useMemo<PlotShape[]>(() => {
    if (baseKind === 'illegal') return []
    const [px0, px1] = geometry.plot
    const result: PlotShape[] = []

    if (mode === 'exp' || mode === 'inverse') {
      result.push({
        type: 'line',
        xref: 'x',
        yref: 'y',
        x0: px0,
        x1: px1,
        y0: 0,
        y1: 0,
        line: { color: INK_3, width: 1.4, dash: 'dash' },
      })
    }

    if (logAvailable && (mode === 'log' || mode === 'inverse' || mode === 'law')) {
      result.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: 0,
        x1: 0,
        y0: 0,
        y1: 1,
        line: { color: INK_3, width: 1.4, dash: 'dash' },
      })
    }

    if (mode === 'inverse') {
      result.push({
        type: 'line',
        xref: 'paper',
        yref: 'paper',
        x0: 0,
        x1: 1,
        y0: 0,
        y1: 1,
        line: { color: INK_3, width: 1.2, dash: 'dot' },
      })
    }

    if (mode === 'law') {
      for (const point of lawPoints) {
        result.push({
          type: 'line',
          xref: 'x',
          yref: 'paper',
          x0: point.x,
          x1: point.x,
          y0: 0,
          y1: 1,
          line: { color: point.color, width: 1, dash: 'dot' },
        })
      }
    }

    if (mode !== 'law') {
      result.push({
        type: 'line',
        xref: 'x',
        yref: 'paper',
        x0: scanX,
        x1: scanX,
        y0: 0,
        y1: 1,
        line: { color: GAMBOGE, width: 1.4, dash: 'dot' },
      })
    }

    return result
  }, [mode, baseKind, logAvailable, geometry, scanX, lawPoints])

  const annotations = useMemo<PlotAnnotation[]>(() => {
    if (baseKind === 'illegal') return []
    const [px0, px1] = geometry.plot
    const result: PlotAnnotation[] = []
    const label = baseLabel(base)

    if (mode === 'exp') {
      result.push({
        ...labelStyle(MALACHITE),
        x: 0,
        y: 1,
        xanchor: 'left',
        yanchor: 'bottom',
        text: '定点 (0, 1)',
      })
      result.push({
        ...labelStyle(INK_3),
        x: px0,
        y: 0,
        xanchor: 'left',
        yanchor: 'top',
        text: '渐近线 y = 0',
      })
      result.push({
        ...labelStyle(CINNABAR),
        x: px1,
        y: expAtScan ?? 0,
        xanchor: 'right',
        yanchor: 'bottom',
        text: 'y = ' + label + '^x',
      })
    }

    if (mode === 'log') {
      result.push({
        ...labelStyle(MALACHITE),
        x: 1,
        y: 0,
        xanchor: 'left',
        yanchor: 'top',
        text: '定点 (1, 0)',
      })
      result.push({
        ...labelStyle(INK_3),
        x: 0,
        y: 0.92,
        xref: 'x',
        yref: 'paper',
        xanchor: 'left',
        yanchor: 'top',
        text: 'x = 0（垂直渐近线，x ≤ 0 无定义）',
      })
      result.push({
        ...labelStyle(AZURITE),
        x: px1,
        y: logAtScan ?? 0,
        xanchor: 'right',
        yanchor: 'bottom',
        text: 'y = log_' + label + '(x)',
      })
    }

    if (mode === 'inverse') {
      result.push({
        ...labelStyle(INK_2),
        x: px1 - 0.2,
        y: px1 - 0.2,
        xanchor: 'right',
        yanchor: 'top',
        text: 'y = x（对称轴）',
      })
      result.push({
        ...labelStyle(CINNABAR),
        x: scanX,
        y: expAtScan ?? 0,
        xanchor: 'left',
        yanchor: 'bottom',
        text: 'P',
      })
      if (logAtScan !== null) {
        result.push({
          ...labelStyle(AZURITE),
          x: expAtScan ?? 0,
          y: scanX,
          xanchor: 'left',
          yanchor: 'bottom',
          text: 'P′',
        })
      }
    }

    if (mode === 'law') {
      for (const point of lawPoints) {
        result.push({
          ...labelStyle(point.color),
          x: point.x,
          y: point.y,
          xanchor: 'left',
          yanchor: 'bottom',
          text: point.label,
        })
      }
    }

    return result
  }, [mode, base, baseKind, geometry, scanX, expAtScan, logAtScan, lawPoints])

  const layout: ExpLogLayout = {
    uirevision: 'explog-' + mode + '-' + fmt(base, 6),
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
    shapes,
    margin: { t: 24, r: 24, b: 48, l: 56 },
  }

  /* ---------------- 状态文案（全部由数据判断） ---------------- */

  const statusText = (() => {
    if (baseKind === 'illegal') {
      return '输入被拒绝：a = ' + fmt(base, 4) + '，指数函数要求 a > 0 且 a ≠ 1'
    }
    if (baseKind === 'degenerate') {
      return '退化：a = 1 时 a^x ≡ 1，且 log_1 x 无定义'
    }
    if (mode === 'exp') {
      return baseIntervalLabel(base) + '：y = a^x ' + monotonicLabel(base, 'exp')
    }
    if (mode === 'log') {
      return baseIntervalLabel(base) + '：y = log_a x ' + monotonicLabel(base, 'log')
    }
    if (mode === 'inverse') {
      return (
        baseIntervalLabel(base) +
        '：两条曲线关于 y = x 对称，最大数值偏差 ' +
        fmt(inverseMaxDiff, 3)
      )
    }
    return lawChecks.length === 0
      ? '当前 x ≤ 0，对数无定义，无法验证运算法则'
      : lawAllOk
        ? '运算法则与换底公式在当前取值下全部验证通过（容差 ' + fmt(TOLERANCE, 3) + '）'
        : '有运算法则未通过验证，请检查当前取值'
  })()

  const subtitleText = (() => {
    const label = baseLabel(base)
    if (baseKind === 'illegal') {
      return '当前底数非法，本页不绘制曲线'
    }
    if (baseKind === 'degenerate') {
      return 'a = 1：a^x 退化为常函数 1，log_1 x 无定义'
    }
    if (mode === 'exp') {
      return 'y = ' + label + '^x：定义域 R，值域 (0,+∞)，过定点 (0,1)，水平渐近线 y = 0'
    }
    if (mode === 'log') {
      return 'y = log_' + label + '(x)：定义域 (0,+∞)，值域 R，过定点 (1,0)，垂直渐近线 x = 0'
    }
    if (mode === 'inverse') {
      return 'y = ' + label + '^x 与 y = log_' + label + '(x) 互为反函数，图像关于 y = x 对称'
    }
    return '用数值验证 log_a(xy)、log_a(x/y)、log_a(x^n) 与换底公式'
  })()

  /* ---------------- 自定义图例 ---------------- */

  const legendItems = useMemo<LegendItem[]>(() => {
    if (mode === 'exp') {
      return [
        { symbol: '▬', label: 'y = aˣ', color: CINNABAR },
        { symbol: '┅', label: '渐近线 y = 0', color: INK_3 },
        { symbol: '◆', label: '定点 (0,1)', color: MALACHITE },
        { symbol: '●', label: '当前扫描点', color: AZURITE },
      ]
    }
    if (mode === 'log') {
      return [
        { symbol: '▬', label: 'y = log_a x', color: AZURITE },
        { symbol: '┅', label: '渐近线 x = 0', color: INK_3 },
        { symbol: '◆', label: '定点 (1,0)', color: MALACHITE },
        { symbol: '●', label: '当前扫描点', color: CINNABAR },
      ]
    }
    if (mode === 'inverse') {
      return [
        { symbol: '▬', label: 'y = aˣ', color: CINNABAR },
        { symbol: '▬', label: 'y = log_a x', color: AZURITE },
        { symbol: '┅', label: 'y = x', color: INK_2 },
        { symbol: '●', label: 'P 与对称点 P′', color: GAMBOGE },
      ]
    }
    return [
      { symbol: '▬', label: 'y = log_a x', color: AZURITE },
      { symbol: '●', label: 'x、y、xy、x/y、xⁿ', color: CINNABAR },
      { symbol: '●', label: 'log_b x（换底）', color: INDIGO },
    ]
  }, [mode])

  /* ---------------- 读数条 ---------------- */

  const renderReadout = () => {
    if (baseKind === 'illegal') {
      return (
        <div className="viz-readout" aria-label="底数非法的提示">
          <div className="viz-readout-head">
            <span className="viz-readout-title">输入被拒绝</span>
            <span className="viz-readout-formula">指数函数要求 a &gt; 0 且 a ≠ 1</span>
          </div>
          <span className="viz-readout-side" style={{ color: CINNABAR }}>
            a = {fmt(base, 4)}
          </span>
          <span className="viz-readout-cell bad">
            当前底数 a = {fmt(base, 4)} ≤ 0，a^x 不是良定义的指数函数，本页拒绝该输入
          </span>
          <span className="viz-readout-cell">
            要求 0 &lt; a &lt; 1 或 a &gt; 1，即 a &gt; 0 且 a ≠ 1
          </span>
          <span className="viz-readout-cell">
            若取 a = 1，则 a^x 退化为常函数 1，同时 log_1 x 无定义
          </span>
        </div>
      )
    }

    if (baseKind === 'degenerate') {
      return (
        <div className="viz-readout" aria-label="底数为 1 的退化提示">
          <div className="viz-readout-head">
            <span className="viz-readout-title">退化情形</span>
            <span className="viz-readout-formula">a = 1</span>
          </div>
          <span className="viz-readout-side" style={{ color: CINNABAR }}>
            a = 1
          </span>
          <span className="viz-readout-cell bad">底数为 1，对数无定义：log₁ x 无法定义</span>
          <span className="viz-readout-cell">a^x ≡ 1（常函数），值域 {'{1}'}，没有水平渐近线</span>
          <span className="viz-readout-cell">单调性：{monotonicLabel(1, 'exp')}</span>
          <span className="viz-readout-cell">
            当前 x = {fmt(scanX, 4)} → a^x = {fmt(expAtScan, 6)}
          </span>
        </div>
      )
    }

    const commonCells = (
      <>
        <span className="viz-readout-cell">{baseIntervalLabel(base)}</span>
        <span className="viz-readout-cell">
          {mode === 'inverse'
            ? 'aˣ 与 log_a x 互为反函数：aˣ ' +
              monotonicLabel(base, 'exp') +
              '，log_a x ' +
              monotonicLabel(base, 'log')
            : '单调性：' + monotonicLabel(base, mode === 'exp' ? 'exp' : 'log')}
        </span>
        <span className="viz-readout-cell">
          {mode === 'inverse'
            ? 'aˣ：定义域 R，值域 (0,+∞)；log_a x：定义域 (0,+∞)，值域 R'
            : mode === 'exp'
              ? '定义域 R，值域 (0,+∞)'
              : '定义域 (0,+∞)，值域 R'}
        </span>
        <span className="viz-readout-cell">
          {mode === 'inverse'
            ? '渐近线：aˣ 有 y = 0，log_a x 有 x = 0'
            : mode === 'exp'
              ? '水平渐近线 y = 0，过定点 (0, 1)'
              : '垂直渐近线 x = 0，过定点 (1, 0)'}
        </span>
        <span className="viz-readout-cell">
          当前 x = {fmt(scanX, 4)} → a^x = {fmt(expAtScan, 6)}
        </span>
        <span className={'viz-readout-cell ' + (logAtScan === null ? 'bad' : '')}>
          {logAtScan === null
            ? '当前 x ≤ 0，log_a x 无定义'
            : '当前 x = ' + fmt(scanX, 4) + ' → log_a x = ' + fmt(logAtScan, 6)}
        </span>
      </>
    )

    if (mode === 'inverse') {
      return (
        <div className="viz-readout" aria-label="互为反函数的数值验证">
          <div className="viz-readout-head">
            <span className="viz-readout-title">互为反函数（数值验证）</span>
            <span className="viz-readout-formula">log_a(a^x) = x ，a^(log_a x) = x</span>
          </div>
          {commonCells}
          <span
            className={
              'viz-readout-cell ' +
              (inverseMaxDiff === null ? '' : inverseMaxDiff <= TOLERANCE ? 'ok' : 'bad')
            }
          >
            {inverseMaxDiff === null
              ? '对数无定义，无法验证'
              : '对 ' +
                inverseSamples.length +
                ' + ' +
                inversePowerSamples.length +
                ' 个取样点验证，最大偏差 = ' +
                fmt(inverseMaxDiff, 3) +
                (inverseMaxDiff <= TOLERANCE ? ' ✓' : ' ✗')}
          </span>
          <span className="viz-readout-cell">
            {logAtScan === null
              ? '当前 x ≤ 0，log_a x 无定义'
              : 'log_a(a^x) = ' +
                fmt(Math.log(Math.pow(base, scanX)) / Math.log(base), 6) +
                '（应等于 x = ' +
                fmt(scanX, 6) +
                '）'}
          </span>
          <span className="viz-readout-cell">
            {logAtScan === null
              ? 'a^(log_a x) 也随之无定义'
              : 'a^(log_a x) = ' +
                fmt(Math.pow(base, logAtScan), 6) +
                '（应等于 x = ' +
                fmt(scanX, 6) +
                '）'}
          </span>
          <span className="viz-readout-cell">
            {expAtScan === null
              ? '当前点无定义'
              : 'P = (' +
                fmt(scanX, 4) +
                ', ' +
                fmt(expAtScan, 6) +
                ')，对称点 P′ = (' +
                fmt(expAtScan, 6) +
                ', ' +
                fmt(scanX, 4) +
                ')'}
          </span>
        </div>
      )
    }

    if (mode === 'law') {
      return (
        <div className="viz-readout" aria-label="运算法则的数值验证">
          <div className="viz-readout-head">
            <span className="viz-readout-title">运算法则（数值验证）</span>
            <span className="viz-readout-formula">差值 ≤ {fmt(TOLERANCE, 3)} 记为通过</span>
          </div>
          {commonCells}
          {lawChecks.length === 0 ? (
            <span className="viz-readout-cell bad">
              当前 x = {fmt(scanX, 4)} ≤ 0，对数无定义，无法验证运算法则
            </span>
          ) : (
            lawChecks.map((check) => (
              <span key={check.key} className={'viz-readout-cell ' + (check.ok ? 'ok' : 'bad')}>
                {check.label}：左 {fmt(check.left, 6)}，右 {fmt(check.right, 6)}，差{' '}
                {fmt(check.diff, 3)} {check.ok ? '✓' : '✗'}
              </span>
            ))
          )}
          {!secondLogAvailable && (
            <span className="viz-readout-cell bad">
              第二底数 b = {fmt(secondBase, 4)} 不可用：以 b 为底的对数无定义，换底验证被跳过
            </span>
          )}
        </div>
      )
    }

    return (
      <div className="viz-readout" aria-label="函数性质读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">{mode === 'exp' ? '指数函数' : '对数函数'}</span>
          <span className="viz-readout-formula">
            {mode === 'exp'
              ? 'y = ' + baseLabel(base) + '^x'
              : 'y = log_' + baseLabel(base) + '(x)'}
          </span>
        </div>
        {commonCells}
      </div>
    )
  }

  /* ---------------- 页面 ---------------- */

  const sliderBase = clamp(base, BASE_SLIDER_MIN, BASE_SLIDER_MAX)

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/foundation"
        backLabel="返回预备知识"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '预备知识', path: '/subject/foundation' },
          { label: '指数与对数' },
        ]}
        title="指数与对数函数性质实验"
      />

      <VisualizationWorkspace
        visualizationTitle="指数与对数可视化"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="调整底数、扫描位置与验证用的第二底数"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={baseKind === 'illegal'}
                >
                  {isPlaying ? '暂停' : '播放扫描动画'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={baseKind === 'illegal'}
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
                    value={animationSpeed}
                    onChange={(e) => setAnimationSpeed(parseFloat(e.target.value))}
                  />
                </div>
                <div className="limit-scrub-control">
                  <label>扫描进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.001"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={baseKind === 'illegal'}
                  />
                </div>
              </div>
            }
          >
            <TabBar
              tabs={MODES}
              active={mode}
              onChange={(next) => setMode(next)}
              label="指数与对数的观察模式"
            />

            <div className="form-section">
              <div className="form-section-title">底数 a</div>
              <div className="form-group">
                <label>指数函数要求 a &gt; 0 且 a ≠ 1</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min={BASE_SLIDER_MIN}
                    max={BASE_SLIDER_MAX}
                    step="any"
                    value={sliderBase}
                    onChange={(e) => commitBase(e.target.value)}
                  />
                  <span className="slider-value">{fmt(base, 4)}</span>
                </div>
              </div>
              <div className="form-group">
                <label>直接输入 a</label>
                <input
                  type="number"
                  step="any"
                  value={baseInput}
                  onChange={(e) => commitBase(e.target.value)}
                />
              </div>
              {baseError && <p className="info-text">输入未被接受：{baseError}</p>}
              {baseKind === 'illegal' && (
                <p className="info-text">
                  当前 a = {fmt(base, 4)} ≤ 0：输入被拒绝，指数函数要求 a &gt; 0 且 a ≠ 1。
                </p>
              )}
              {baseKind === 'degenerate' && (
                <p className="info-text">
                  当前 a = 1：a^x 退化为常函数 1，对数无定义（log₁ x 没有意义）。
                </p>
              )}
            </div>

            <div className="form-section">
              <div className="form-section-title">第二底数 b（换底公式）</div>
              <div className="form-group">
                <label>log_b x 也要满足 b &gt; 0 且 b ≠ 1</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min={SECOND_BASE_MIN}
                    max={SECOND_BASE_MAX}
                    step="0.05"
                    value={clamp(secondBase, SECOND_BASE_MIN, SECOND_BASE_MAX)}
                    onChange={(e) => {
                      const value = parseFloat(e.target.value)
                      setSecondBase(value)
                      setSecondBaseInput(String(value))
                    }}
                  />
                  <span className="slider-value">{fmt(secondBase, 4)}</span>
                </div>
              </div>
              <div className="form-group">
                <label>直接输入 b</label>
                <input
                  type="number"
                  step="any"
                  value={secondBaseInput}
                  onChange={(e) => commitSecondBase(e.target.value)}
                />
              </div>
            </div>

            {mode === 'law' && (
              <div className="form-section">
                <div className="form-section-title">运算法则的取值</div>
                <div className="form-group">
                  <label>y（用于 log_a(xy) 与 log_a(x/y)）</label>
                  <div className="slider-container">
                    <input
                      type="range"
                      min="0.25"
                      max="4"
                      step="0.05"
                      value={mulY}
                      onChange={(e) => setMulY(parseFloat(e.target.value))}
                    />
                    <span className="slider-value">{fmt(mulY, 4)}</span>
                  </div>
                </div>
                <div className="form-group">
                  <label>n（用于 log_a(x^n) = n · log_a x）</label>
                  <div className="slider-container">
                    <input
                      type="range"
                      min="2"
                      max="3"
                      step="1"
                      value={powerN}
                      onChange={(e) => setPowerN(parseInt(e.target.value, 10))}
                    />
                    <span className="slider-value">{powerN}</span>
                  </div>
                </div>
              </div>
            )}

            <div className="form-section">
              <div className="form-section-title">预设示例</div>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.key}
                    className={
                      'limit-example-chip ' +
                      (base === preset.base && mode === preset.mode ? 'active' : '')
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
            {baseError && <ErrorState message={'输入未被接受：' + baseError} />}
            {baseKind === 'illegal' && (
              <ErrorState
                message={
                  '输入被拒绝：指数函数要求 a > 0 且 a ≠ 1（当前 a = ' +
                  fmt(base, 4) +
                  '），本页不绘制任何曲线。'
                }
              />
            )}
            <VisualizationCard
              title="指数与对数图像"
              subtitle={subtitleText}
              rightAction={
                <div className="limit-status-badge-wrapper">
                  <span
                    className={
                      'limit-status-badge ' + (baseKind === 'normal' ? 'success' : 'warning')
                    }
                  >
                    {statusText}
                  </span>
                </div>
              }
            >
              <div className="viz-stage">
                {renderReadout()}
                {baseKind === 'illegal' ? (
                  <div className="empty-state">
                    <div className="empty-state-icon">📉</div>
                    <p>底数非法，没有可画的曲线；请把 a 改成大于 0 且不等于 1 的数。</p>
                  </div>
                ) : (
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={traces}
                      layout={layout as unknown as PlotParams['layout']}
                      config={{ responsive: true, scrollZoom: true }}
                      onRelayout={(event: Record<string, unknown>) => {
                        const next = readViewRange(event, viewRange)
                        if (next === 'reset') setViewRange(null)
                        else if (next) setViewRange(next)
                      }}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                )}
              </div>
            </VisualizationCard>
          </>
        }
        infoPanels={
          <>
            <CollapsibleSection title="当前参数与验证" defaultExpanded={true}>
              <div className="info-grid">
                <div className="info-item">
                  <span>底数 a</span>
                  <span>{fmt(base, 6)}</span>
                </div>
                <div className="info-item">
                  <span>底数状态</span>
                  <span>
                    {baseKind === 'normal'
                      ? '正常（a > 0 且 a ≠ 1）'
                      : baseKind === 'degenerate'
                        ? '退化（a = 1）'
                        : '非法（a ≤ 0）'}
                  </span>
                </div>
                <div className="info-item">
                  <span>第二底数 b</span>
                  <span>
                    {fmt(secondBase, 6)}
                    {secondLogAvailable ? '' : '（不可用）'}
                  </span>
                </div>
                <div className="info-item">
                  <span>当前模式</span>
                  <span>{MODES.find((item) => item.key === mode)?.label ?? mode}</span>
                </div>
                <div className="info-item">
                  <span>扫描位置 x</span>
                  <span>{fmt(scanX, 6)}</span>
                </div>
                <div className="info-item">
                  <span>a^x</span>
                  <span>{fmt(expAtScan, 6)}</span>
                </div>
                <div className="info-item">
                  <span>log_a x</span>
                  <span>{logAtScan === null ? '无定义' : fmt(logAtScan, 6)}</span>
                </div>
                <div className="info-item">
                  <span>验证容差</span>
                  <span>{fmt(TOLERANCE, 3)}</span>
                </div>
              </div>
              {baseKind === 'degenerate' && (
                <p className="viz-note">
                  a = 1 是退化情形：a^x ≡ 1，退化成常函数；而 log_1 x 无定义， 所以本页在底数为 1
                  时不绘制对数曲线，也不能用换底公式。
                </p>
              )}
              {baseKind === 'illegal' && (
                <p className="viz-note">
                  a ≤ 0 的输入被拒绝：指数函数要求 a &gt; 0 且 a ≠ 1。a &lt; 0 时 a^x 对一般的实数 x
                  根本没有意义，a = 0 时 0^x 在 x ≤ 0 处也无定义。
                </p>
              )}
              {baseKind === 'normal' && !secondLogAvailable && (
                <p className="viz-note">
                  第二底数 b = {fmt(secondBase, 4)} 不可用（要求 b &gt; 0 且 b ≠ 1）， 以 b
                  为底的换底验证已跳过。
                </p>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="运算法则的数值验证" defaultExpanded={true}>
              {lawChecks.length > 0 ? (
                <div className="info-grid">
                  {lawChecks.map((check) => (
                    <div className="info-item" key={check.key}>
                      <span>{check.label}</span>
                      <span>
                        左 {fmt(check.left, 6)} ｜ 右 {fmt(check.right, 6)} ｜ 差{' '}
                        {fmt(check.diff, 3)} {check.ok ? '✓' : '✗'}
                      </span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="info-text">
                  当前 x = {fmt(scanX, 4)}，对数无定义，无法验证运算法则。 把扫描位置拖到 x &gt; 0
                  再看验证结果。
                </p>
              )}
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p className="info-text">
                {legendItems.map((item) => (
                  <span
                    key={item.label}
                    style={{ display: 'inline-block', marginRight: '1rem', color: item.color }}
                  >
                    {item.symbol} {item.label}
                  </span>
                ))}
              </p>
              <p className="info-text">
                竖直的点线是扫描位置；坐标轴范围在切换模式前保持不变，缩放或平移后不会跳回。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="教材要点" defaultExpanded={false}>
              <p className="info-text">
                <b>指数函数</b>：y = a^x（a &gt; 0 且 a ≠ 1）。定义域 R，值域 (0,+∞)， 过定点
                (0,1)，水平渐近线 y = 0；a &gt; 1 时在 R 上严格递增，0 &lt; a &lt; 1 时在 R
                上严格递减。
                <br />
                <b>对数函数</b>：y = log_a x（a &gt; 0 且 a ≠ 1，x &gt; 0）。定义域 (0,+∞)， 值域
                R，过定点 (1,0)，垂直渐近线 x = 0；单调性与对应的指数函数一致。
                <br />
                <b>互为反函数</b>：y = a^x 与 y = log_a x 互为反函数，图像关于直线 y = x 对称。
                <br />
                <b>运算法则</b>：log_a(xy) = log_a x + log_a y；log_a(x/y) = log_a x − log_a y；
                log_a(x^n) = n · log_a x。
                <br />
                <b>换底公式</b>：log_a x = ln x / ln a = log_b x ÷ log_b a（a、b &gt; 0 且 ≠ 1）。
              </p>
            </CollapsibleSection>
          </>
        }
      />

      <p className="viz-note">
        方法：所有数值都在浏览器里现算（Math.pow / Math.log），不请求后端；
        运算法则与反函数的验证是把等式两边的实数值各算一遍再取差， 差值不超过 {fmt(TOLERANCE, 3)}{' '}
        才判为通过；曲线的取景把超过量级 {fmt(Y_CAP, 0)} 的纵坐标排除在视窗外，因此 a = 10
        这类底数的曲线顶部会画出画面。 局限：双精度浮点只能给出约 15~16 位有效数字，容差取{' '}
        {fmt(TOLERANCE, 3)} 已覆盖 IEEE754 的累积误差，但换成更大的底数或指数时误差会被放大；
        底数被限制在 |a| ≤ 100 且 0 &lt; |a| &lt; {fmt(BASE_INPUT_FLOOR, 2)} 的输入会被拒绝， 以免
        a^x 溢出成 Infinity 或 NaN；对数的定义域 (0,+∞) 只在图上按 x &gt; 0 采样， x ≤ 0
        一侧不做延拓，因此图上看到的是“断开”而不是无穷远。
      </p>
    </div>
  )
}
