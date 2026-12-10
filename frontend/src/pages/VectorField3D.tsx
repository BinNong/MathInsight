import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
// plotly 的 Axis.title 类型只声明了对象形式（Partial<DataTitle>），页面里用的却是 plotly
// 同样支持的字符串简写；下面的断言只影响类型，运行时取值不变。
import type { Annotations, DataTitle, Layout, PlotData } from 'plotly.js'
import Plot from '../components/Plot'
import {
  vectorFieldApi,
  VectorField3DData,
  Streamline3DData,
  CurlDivergence3DData,
  VectorField3DPreset,
} from '../services/api'
import PageHeader from '../components/PageHeader'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import CollapsibleSection from '../components/CollapsibleSection'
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
  PLOT_COLORWAY,
  PLOT_SERIF,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { isNumberRecord, parseJsonParam, useShareState } from '../lib/shareState'

// ============ 常量定义 ============

type Vec3 = [number, number, number]

/**
 * plotly 的 Data 类型只描述二维 trace，三维 trace 另有 scene / u / v / w 等字段，
 * 这里在 PlotData 基础上补齐本页用到的三维字段（不改运行时取值）。
 */
type Trace3D = Partial<PlotData> & {
  scene?: string
  u?: number[]
  v?: number[]
  w?: number[]
}

/** 三维场景里的标注还需要 z / zref，plotly 的 Annotations 类型没有声明 */
type SceneAnnotation = Partial<Annotations> & {
  z?: number | string
  zref?: string
}

/** 后端预设不可用时的兜底列表 */
const DEFAULT_3D_PRESETS: VectorField3DPreset[] = [
  { id: 'zero_3d', name: '零场', description: 'F = (0, 0, 0)', P: '0', Q: '0', R: '0' },
  { id: 'rotation_z', name: '绕z轴旋转', description: 'F = (-y, x, 0)', P: '-y', Q: 'x', R: '0' },
  { id: 'radial', name: '径向场', description: 'F = (x, y, z)', P: 'x', Q: 'y', R: 'z' },
  { id: 'helix', name: '螺旋场', description: 'F = (-y, x, 1)', P: '-y', Q: 'x', R: '1' },
  { id: 'shear_3d', name: '剪切流', description: 'F = (y, 0, 0)', P: 'y', Q: '0', R: '0' },
  { id: 'saddle_3d', name: '3D鞍点', description: 'F = (x, -y, z)', P: 'x', Q: '-y', R: 'z' },
  { id: 'vortex_3d', name: '涡旋场', description: 'F = (-z, 0, x)', P: '-z', Q: '0', R: 'x' },
  { id: 'constant_3d', name: '恒定场', description: 'F = (1, 1, 1)', P: '1', Q: '1', R: '1' },
]

/**
 * 教学预设：把「无源 / 有旋」的四种组合、退化情形与含奇点的场摆在一起做对照。
 *
 * 后端预设负责经典场（绕轴旋转、径向、螺旋……），这里补上后端没有的部分：
 * 明确标注散度与旋度各自是否恒为零的对照场，以及原有奇点、流线会被截断的场。
 */
const TEACHING_PRESETS: VectorField3DPreset[] = [
  {
    id: 'teaching_no_source_with_curl',
    name: '无源 · 有旋',
    description: 'F = (−y, x, 0)：散度恒为 0（无源），旋度恒为 (0, 0, 2)（有旋）',
    P: '-y',
    Q: 'x',
    R: '0',
  },
  {
    id: 'teaching_with_source_no_curl',
    name: '有源 · 无旋',
    description: 'F = (x, 0, z)：散度恒为 2（有源），旋度恒为 0（无旋）',
    P: 'x',
    Q: '0',
    R: 'z',
  },
  {
    id: 'teaching_with_source_with_curl',
    name: '有源 · 有旋',
    description: 'F = (y, 0, z)：散度恒为 1，旋度恒为 (0, 0, −1)，两种性质同时出现',
    P: 'y',
    Q: '0',
    R: 'z',
  },
  {
    id: 'teaching_no_source_no_curl',
    name: '无源 · 无旋',
    description: 'F = (z, 0, x)：散度与旋度同时恒为 0，既不发出也不打转',
    P: 'z',
    Q: '0',
    R: 'x',
  },
  {
    id: 'teaching_singular',
    name: '奇点 · 径向单位场',
    description: 'F = (x, y, z)/r，r = √(x²+y²+z²)：原点处无定义，流线走到奇点就被截断',
    P: 'x/sqrt(x**2+y**2+z**2)',
    Q: 'y/sqrt(x**2+y**2+z**2)',
    R: 'z/sqrt(x**2+y**2+z**2)',
  },
  {
    id: 'teaching_zero',
    name: '零场（退化）',
    description: 'F = (0, 0, 0)：处处是零向量，箭头消失，流线无法出发',
    P: '0',
    Q: '0',
    R: '0',
  },
]

/** 箭头分档颜色：模长由小到大 */
const MAGNITUDE_BINS: string[] = [GAMBOGE, CINNABAR, PURPLE, INDIGO]

/** 模长连续色标（网格节点用） */
const MAGNITUDE_SCALE: [number, string][] = [
  [0, withAlpha(GAMBOGE, 0.9)],
  [0.34, withAlpha(CINNABAR, 0.92)],
  [0.67, withAlpha(PURPLE, 0.92)],
  [1, withAlpha(INDIGO, 0.95)],
]

/** 散度发散色标：负 → 蓝，零 → 纸色，正 → 朱砂 */
const DIVERGENCE_SCALE: [number, string][] = [
  [0, withAlpha(AZURITE, 0.92)],
  [0.5, withAlpha(PAPER_CARD, 0.95)],
  [1, withAlpha(CINNABAR, 0.92)],
]

/** 同时画出的箭头上限：超过就自动加大抽样步长 */
const MAX_ARROWS = 420

/** 一轮流线动画的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 9000

/** 斯托克斯对照圆的采样点数（用于数值环量积分） */
const STOKES_SAMPLES = 96

/** 场景内标注的坐标引用：必须同时给出 x / y / z，标注才会贴在三维场景上 */
const SCENE_REF = { xref: 'x', yref: 'y', zref: 'z' } as const

// ============ 工具函数 ============

/** 把主题色转成半透明版本：用于色标与填充 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function cross3(a: Vec3, b: Vec3): Vec3 {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]]
}

function normalize3(v: Vec3): Vec3 {
  const len = Math.hypot(v[0], v[1], v[2])
  if (!(len > 1e-12)) return [0, 0, 0]
  return [v[0] / len, v[1] / len, v[2] / len]
}

/** 折线的点列：用 null 把不同线段隔开 */
interface LineBuffer {
  x: (number | null)[]
  y: (number | null)[]
  z: (number | null)[]
}

function newBuffer(): LineBuffer {
  return { x: [], y: [], z: [] }
}

function pushSegment(buffer: LineBuffer, a: Vec3, b: Vec3) {
  buffer.x.push(a[0], b[0], null)
  buffer.y.push(a[1], b[1], null)
  buffer.z.push(a[2], b[2], null)
}

/** 画一支箭头：杆 + 两根倒刺（方向由 dir 给出，dir 应为单位向量） */
function pushArrow(buffer: LineBuffer, origin: Vec3, dir: Vec3, length: number, headSize: number) {
  if (!(length > 1e-9)) return
  const end: Vec3 = [
    origin[0] + dir[0] * length,
    origin[1] + dir[1] * length,
    origin[2] + dir[2] * length,
  ]
  pushSegment(buffer, origin, end)
  // 箭头尖：两根倒刺各自向后偏 30°，绕着杆的轴向分开 120°，凑成一个锥形箭头
  const ref: Vec3 = Math.abs(dir[2]) < 0.9 ? [0, 0, 1] : [1, 0, 0]
  const p = normalize3(cross3(dir, ref))
  const q = cross3(dir, p)
  const half = Math.PI / 6
  const phi = (2 * Math.PI) / 3
  for (const sign of [1, -1]) {
    const c = Math.cos(sign * phi)
    const s = Math.sin(sign * phi)
    const perpX = c * p[0] + s * q[0]
    const perpY = c * p[1] + s * q[1]
    const perpZ = c * p[2] + s * q[2]
    const barb: Vec3 = [
      end[0] + headSize * (-Math.cos(half) * dir[0] + Math.sin(half) * perpX),
      end[1] + headSize * (-Math.cos(half) * dir[1] + Math.sin(half) * perpY),
      end[2] + headSize * (-Math.cos(half) * dir[2] + Math.sin(half) * perpZ),
    ]
    pushSegment(buffer, end, barb)
  }
}

/** 一维网格定位：给出左右两个下标与插值权重 */
function locate1(
  n: number,
  range: [number, number],
  value: number
): { i0: number; i1: number; t: number } {
  if (n <= 1) return { i0: 0, i1: 0, t: 0 }
  const step = (range[1] - range[0]) / (n - 1)
  if (step === 0) return { i0: 0, i1: 0, t: 0 }
  const pos = (value - range[0]) / step
  const clamped = Math.min(Math.max(pos, 0), n - 1)
  const i0 = Math.floor(clamped)
  const i1 = Math.min(i0 + 1, n - 1)
  return { i0, i1, t: clamped - i0 }
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t
}

/**
 * 在后端给出的三维网格上做三线性插值。
 *
 * 后端只在网格节点上求值，页面里要取「任意点」的场值（例如计算点、斯托克斯对照圆上）
 * 时就在这份网格上插值——这是页面内的确定性数值计算，图上与读数条都会注明来源。
 */
function sampleGrid(
  grid: number[][][] | undefined,
  ranges: [number, number][],
  px: number,
  py: number,
  pz: number
): number {
  if (!grid || !grid.length) return NaN
  const nx = grid.length
  const ny = grid[0]?.length ?? 0
  const nz = grid[0]?.[0]?.length ?? 0
  if (!ny || !nz) return NaN
  const ax = locate1(nx, ranges[0], px)
  const ay = locate1(ny, ranges[1], py)
  const az = locate1(nz, ranges[2], pz)
  const at = (i: number, j: number, k: number): number => {
    const value = grid[i]?.[j]?.[k]
    return typeof value === 'number' && Number.isFinite(value) ? value : NaN
  }
  const c000 = at(ax.i0, ay.i0, az.i0)
  const c100 = at(ax.i1, ay.i0, az.i0)
  const c010 = at(ax.i0, ay.i1, az.i0)
  const c110 = at(ax.i1, ay.i1, az.i0)
  const c001 = at(ax.i0, ay.i0, az.i1)
  const c101 = at(ax.i1, ay.i0, az.i1)
  const c011 = at(ax.i0, ay.i1, az.i1)
  const c111 = at(ax.i1, ay.i1, az.i1)
  const cells = [c000, c100, c010, c110, c001, c101, c011, c111]
  if (cells.some((value) => !Number.isFinite(value))) return NaN
  const x00 = lerp(c000, c100, ax.t)
  const x10 = lerp(c010, c110, ax.t)
  const x01 = lerp(c001, c101, ax.t)
  const x11 = lerp(c011, c111, ax.t)
  const y0 = lerp(x00, x10, ay.t)
  const y1 = lerp(x01, x11, ay.t)
  return lerp(y0, y1, az.t)
}

/** 把后端返回的原始错误整理成中文提示（原始信息截断后附在后面，便于排查） */
function friendlyError(detail: string | undefined, fallback: string): string {
  const text = (detail ?? '').trim()
  if (!text) return fallback
  const short = text.length > 120 ? text.slice(0, 120) + '…' : text
  return fallback + '（后端信息：' + short + '）'
}

/** 表达式基本检查：明显非法的写法不发给后端 */
function isPlausibleExpression(expr: string): boolean {
  const text = expr.trim()
  if (!text) return false
  return /^[0-9a-zA-Z_+*/^%().,\-\s]+$/.test(text)
}

/** 自动初值：在 xy 平面上均匀撒一圈 */
function autoStartPoints(count: number, radius: number, height: number): number[][] {
  const points: number[][] = []
  const n = Math.max(1, Math.min(12, Math.round(count)))
  for (let i = 0; i < n; i++) {
    const angle = (2 * Math.PI * i) / n
    points.push([
      Number((radius * Math.cos(angle)).toFixed(4)),
      Number((radius * Math.sin(angle)).toFixed(4)),
      Number(height.toFixed(4)),
    ])
  }
  return points
}

interface ParsedStartPoints {
  points: number[][]
  error: string | null
}

/** 解析手写初值：出错时给出可读的中文提示 */
function parseStartPoints(text: string): ParsedStartPoints {
  const trimmed = text.trim()
  if (!trimmed) {
    return { points: [], error: '起始点为空：请给出至少一个 [x, y, z]' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    return {
      points: [],
      error: '起始点格式错误：需要形如 [[1,0,0],[0,1,0]] 的二维数组',
    }
  }
  if (!Array.isArray(parsed) || parsed.length === 0) {
    return { points: [], error: '起始点格式错误：需要形如 [[1,0,0]] 的非空数组' }
  }
  const points: number[][] = []
  for (const item of parsed) {
    if (!Array.isArray(item) || item.length < 3) {
      return { points: [], error: '每个起始点都要有三个坐标 [x, y, z]' }
    }
    const triple = item.slice(0, 3).map((value) => Number(value))
    if (triple.some((value) => !Number.isFinite(value))) {
      return { points: [], error: '起始点的坐标必须都是数字' }
    }
    points.push(triple)
  }
  return { points, error: null }
}

// ============ 类型定义 ============

interface VectorField3DState {
  P: string
  Q: string
  R: string
  xRange: [number, number]
  yRange: [number, number]
  zRange: [number, number]
  resolution: number

  // 可视化选项
  showField: boolean
  showStreamlines: boolean
  showCurlField: boolean
  showDivergenceField: boolean
  showStokes: boolean
  arrowDensity: number

  // 流线
  streamlineMode: 'auto' | 'manual'
  streamlineCount: number
  startRadius: number
  startHeight: number
  streamlineStartPoints: string
  streamlineTimeSpan: number
  streamlineDirection: 'forward' | 'backward' | 'both'

  // 旋度散度计算点
  curlPointX: number
  curlPointY: number
  curlPointZ: number
  showCurlDivergence: boolean

  // 斯托克斯对照
  stokesRadius: number
}

// ============ 默认状态 ============

/** 旋度 / 散度计算点的默认值：分享链接里用 JSON 整体传这个点 */
const DEFAULT_CURL_POINT = { x: 0, y: 0, z: 0 }

const DEFAULT_STATE: VectorField3DState = {
  P: '-y',
  Q: 'x',
  R: '1',
  xRange: [-3, 3],
  yRange: [-3, 3],
  zRange: [-3, 3],
  resolution: 8,
  showField: true,
  showStreamlines: true,
  showCurlField: false,
  showDivergenceField: false,
  showStokes: true,
  arrowDensity: 2,
  streamlineMode: 'auto',
  streamlineCount: 4,
  startRadius: 1.5,
  startHeight: 0,
  streamlineStartPoints: '[[1,0,0],[0,1,0],[0,0,1]]',
  streamlineTimeSpan: 5,
  streamlineDirection: 'both',
  curlPointX: 0,
  curlPointY: 0,
  curlPointZ: 0,
  showCurlDivergence: true,
  stokesRadius: 0.8,
}

// ============ 主组件 ============

export default function VectorField3D() {
  // 分享状态：三个分量表达式、网格密度、旋度计算点与斯托克斯对照圆半径编码进 URL，
  // 复制链接即可复现这张三维图。表达式先过本页的校验，计算点用 JSON 传并做形状守卫。
  const { initial: shared, publish: publishShare } = useShareState({
    p: DEFAULT_STATE.P,
    q: DEFAULT_STATE.Q,
    r: DEFAULT_STATE.R,
    res: DEFAULT_STATE.resolution,
    pt: JSON.stringify(DEFAULT_CURL_POINT),
    sr: DEFAULT_STATE.stokesRadius,
  })
  const sharedPoint = parseJsonParam(
    shared.pt,
    DEFAULT_CURL_POINT,
    isNumberRecord(DEFAULT_CURL_POINT)
  )
  const sharedState: VectorField3DState = {
    ...DEFAULT_STATE,
    P: isPlausibleExpression(shared.p) ? shared.p : DEFAULT_STATE.P,
    Q: isPlausibleExpression(shared.q) ? shared.q : DEFAULT_STATE.Q,
    R: isPlausibleExpression(shared.r) ? shared.r : DEFAULT_STATE.R,
    resolution: Math.round(Math.min(15, Math.max(3, shared.res))),
    curlPointX: sharedPoint.x,
    curlPointY: sharedPoint.y,
    curlPointZ: sharedPoint.z,
    stokesRadius: Math.min(1.6, Math.max(0.2, shared.sr)),
  }
  const [state, setState] = useState<VectorField3DState>(sharedState)
  const [vectorFieldData, setVectorFieldData] = useState<VectorField3DData | null>(null)
  const [streamlineData, setStreamlineData] = useState<Streamline3DData | null>(null)
  const [curlDivergenceData, setCurlDivergenceData] = useState<CurlDivergence3DData | null>(null)
  const [backendPresets, setBackendPresets] = useState<VectorField3DPreset[]>([])
  const [loading, setLoading] = useState(false)
  const [isUpdating, setIsUpdating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [startPointError, setStartPointError] = useState<string | null>(null)

  // 动画状态：进度由 requestAnimationFrame 推进
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [animationSpeed, setAnimationSpeed] = useState(1)
  const progressRef = useRef(0)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      p: state.P,
      q: state.Q,
      r: state.R,
      res: state.resolution,
      pt: JSON.stringify({
        x: state.curlPointX,
        y: state.curlPointY,
        z: state.curlPointZ,
      }),
      sr: state.stokesRadius,
    })
  }, [state, publishShare])

  // 获取预设：后端经典场 + 页面自带的对照 / 退化预设
  useEffect(() => {
    let active = true
    vectorFieldApi
      .getPresets3d()
      .then((response) => {
        if (active) setBackendPresets(response.vector_fields ?? [])
      })
      .catch(() => {
        if (active) setBackendPresets(DEFAULT_3D_PRESETS)
      })
    return () => {
      active = false
    }
  }, [])

  const presets = useMemo(
    () => ({
      teaching: TEACHING_PRESETS,
      classic: backendPresets.length > 0 ? backendPresets : DEFAULT_3D_PRESETS,
    }),
    [backendPresets]
  )

  // 表达式是否基本合法
  const fieldExprOk =
    isPlausibleExpression(state.P) &&
    isPlausibleExpression(state.Q) &&
    isPlausibleExpression(state.R)

  const ranges = useMemo<[number, number][]>(
    () => [state.xRange, state.yRange, state.zRange],
    [state.xRange, state.yRange, state.zRange]
  )

  // 获取向量场数据
  const fetchVectorField = useCallback(async () => {
    if (!fieldExprOk) {
      setVectorFieldData(null)
      setError(
        '向量场表达式无法解析：P、Q、R 只能包含数字、x / y / z 与四则运算、幂、括号等数学符号'
      )
      setLoading(false)
      setIsUpdating(false)
      return
    }
    setIsUpdating(true)
    setError(null)
    try {
      const response = await vectorFieldApi.vectorField3d({
        P: state.P,
        Q: state.Q,
        R: state.R,
        x_range: state.xRange,
        y_range: state.yRange,
        z_range: state.zRange,
        resolution: state.resolution,
      })
      if (response.success) {
        setVectorFieldData(response)
      } else {
        setVectorFieldData(null)
        setError(
          friendlyError(
            response.error,
            '向量场计算失败：请检查 P、Q、R 的写法（例如 sin(x)、x**2、sqrt(x**2+y**2)）'
          )
        )
      }
    } catch {
      setError('无法连接到服务器，请确认后端已启动')
    } finally {
      setLoading(false)
      setIsUpdating(false)
    }
  }, [
    fieldExprOk,
    state.P,
    state.Q,
    state.R,
    state.xRange,
    state.yRange,
    state.zRange,
    state.resolution,
  ])

  // 获取旋度散度数据（后端在该点精确求值）
  const fetchCurlDivergence = useCallback(async () => {
    if (!fieldExprOk) {
      setCurlDivergenceData(null)
      return
    }
    try {
      const response = await vectorFieldApi.curlDivergence3d({
        P: state.P,
        Q: state.Q,
        R: state.R,
        x: state.curlPointX,
        y: state.curlPointY,
        z: state.curlPointZ,
      })
      if (response.success) {
        setCurlDivergenceData(response)
      } else {
        setCurlDivergenceData(null)
      }
    } catch {
      setCurlDivergenceData(null)
    }
  }, [fieldExprOk, state.P, state.Q, state.R, state.curlPointX, state.curlPointY, state.curlPointZ])

  // 流线初值：自动撒点或手写
  const streamlineRequest = useMemo<ParsedStartPoints>(() => {
    if (state.streamlineMode === 'auto') {
      return {
        points: autoStartPoints(state.streamlineCount, state.startRadius, state.startHeight),
        error: null,
      }
    }
    return parseStartPoints(state.streamlineStartPoints)
  }, [
    state.streamlineMode,
    state.streamlineCount,
    state.startRadius,
    state.startHeight,
    state.streamlineStartPoints,
  ])

  // 获取流线数据
  const fetchStreamlines = useCallback(async () => {
    const request = streamlineRequest
    if (request.error) {
      setStreamlineData(null)
      setStartPointError(request.error)
      return
    }
    setStartPointError(null)
    if (!fieldExprOk) {
      setStreamlineData(null)
      setStartPointError('向量场表达式无法解析：请先修正 P、Q、R 再计算流线')
      return
    }
    try {
      const response = await vectorFieldApi.streamline3d({
        P: state.P,
        Q: state.Q,
        R: state.R,
        start_points: request.points,
        t_span: [0, state.streamlineTimeSpan],
        direction: state.streamlineDirection,
      })
      if (response.success) {
        setStreamlineData(response)
      } else {
        setStreamlineData(null)
        setError(friendlyError(response.error, '流线计算失败：请检查向量场表达式与初值是否合适'))
      }
    } catch {
      setStreamlineData(null)
      setError('无法连接到服务器，请确认后端已启动')
    }
  }, [
    streamlineRequest,
    fieldExprOk,
    state.P,
    state.Q,
    state.R,
    state.streamlineTimeSpan,
    state.streamlineDirection,
  ])

  // 初始化与参数变化时取数
  useEffect(() => {
    setLoading(true)
    fetchVectorField()
  }, [fetchVectorField])

  useEffect(() => {
    fetchCurlDivergence()
  }, [fetchCurlDivergence])

  // 流线：参数变动后自动重算（做一点防抖，避免逐字输入时刷请求）
  useEffect(() => {
    if (!state.showStreamlines) {
      setStreamlineData(null)
      return undefined
    }
    const timer = window.setTimeout(() => {
      fetchStreamlines()
    }, 350)
    return () => window.clearTimeout(timer)
  }, [fetchStreamlines, state.showStreamlines])

  // 动画：按时间推进进度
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

  // 流线更新时回到起点
  useEffect(() => {
    progressRef.current = 0
    setProgress(0)
    setIsPlaying(false)
  }, [streamlineData])

  // 加载预设
  const loadPreset = useCallback((preset: VectorField3DPreset) => {
    setState((prev) => ({
      ...prev,
      P: preset.P,
      Q: preset.Q,
      R: preset.R,
    }))
  }, [])

  const update = <K extends keyof VectorField3DState>(key: K, value: VectorField3DState[K]) => {
    setState((prev) => ({ ...prev, [key]: value }))
  }

  const parseNum = (value: string, fallback: number): number => {
    const parsed = parseFloat(value)
    return Number.isFinite(parsed) ? parsed : fallback
  }

  // ============ 派生数据 ============

  // 网格形状
  const gridShape = useMemo(() => {
    const grid = vectorFieldData?.vector_field?.grid_u
    if (!grid || !grid.length) return null
    const nx = grid.length
    const ny = grid[0]?.length ?? 0
    const nz = grid[0]?.[0]?.length ?? 0
    if (!ny || !nz) return null
    return { nx, ny, nz }
  }, [vectorFieldData])

  // 全场统计：最大模长、散度与旋度的最大绝对值（都在后端给出的网格上统计）
  const fieldStats = useMemo(() => {
    if (!vectorFieldData) return { maxMag: null, maxDiv: null, maxCurl: null }
    let maxMag = 0
    const magnitude = vectorFieldData.vector_field?.magnitude ?? []
    for (const value of magnitude) {
      if (Number.isFinite(value) && value > maxMag) maxMag = value
    }
    let maxDiv = 0
    const divergence = vectorFieldData.divergence?.values
    if (divergence) {
      for (const plane of divergence) {
        for (const row of plane) {
          for (const value of row) {
            const abs = Math.abs(value)
            if (Number.isFinite(abs) && abs > maxDiv) maxDiv = abs
          }
        }
      }
    }
    let maxCurl = 0
    const cx = vectorFieldData.curl?.values_x
    const cy = vectorFieldData.curl?.values_y
    const cz = vectorFieldData.curl?.values_z
    if (cx && cy && cz) {
      for (let i = 0; i < cx.length; i++) {
        for (let j = 0; j < cx[i].length; j++) {
          for (let k = 0; k < cx[i][j].length; k++) {
            const mag = Math.hypot(cx[i][j][k], cy[i][j][k], cz[i][j][k])
            if (Number.isFinite(mag) && mag > maxCurl) maxCurl = mag
          }
        }
      }
    }
    return { maxMag, maxDiv, maxCurl }
  }, [vectorFieldData])

  // 「恒为零」的判定尺度：以场的模长量级做相对容差
  const zeroTolerance = 1e-9 * Math.max(1, fieldStats.maxMag ?? 1)
  const sourceFree = fieldStats.maxDiv === null ? null : fieldStats.maxDiv <= zeroTolerance
  const curlFree = fieldStats.maxCurl === null ? null : fieldStats.maxCurl <= zeroTolerance

  // 计算点处的场向量：后端只在网格节点求值，这里在网格上做三线性插值
  const fieldAtPoint = useMemo(() => {
    const vf = vectorFieldData?.vector_field
    if (!vf) return null
    const u = sampleGrid(vf.grid_u, ranges, state.curlPointX, state.curlPointY, state.curlPointZ)
    const v = sampleGrid(vf.grid_v, ranges, state.curlPointX, state.curlPointY, state.curlPointZ)
    const w = sampleGrid(vf.grid_w, ranges, state.curlPointX, state.curlPointY, state.curlPointZ)
    if (!Number.isFinite(u) || !Number.isFinite(v) || !Number.isFinite(w)) return null
    return { u, v, w, mag: Math.hypot(u, v, w) }
  }, [vectorFieldData, ranges, state.curlPointX, state.curlPointY, state.curlPointZ])

  // 网格间距：用来定箭头长度
  const cellSize = useMemo(() => {
    const shape = gridShape
    if (!shape) return 1
    const span = (range: [number, number], n: number) =>
      n > 1 ? Math.abs(range[1] - range[0]) / (n - 1) : 1
    return Math.max(
      Math.min(
        span(state.xRange, shape.nx),
        span(state.yRange, shape.ny),
        span(state.zRange, shape.nz)
      ),
      1e-3
    )
  }, [gridShape, state.xRange, state.yRange, state.zRange])

  // 箭头抽样：网格过密时自动加大步长
  const arrowSamples = useMemo(() => {
    const vf = vectorFieldData?.vector_field
    const shape = gridShape
    if (!vf || !shape)
      return {
        samples: [] as Array<{ pos: Vec3; vec: Vec3; mag: number }>,
        step: 1,
        limited: false,
      }
    const gx = vf.grid_x
    const gy = vf.grid_y
    const gz = vf.grid_z
    const gu = vf.grid_u
    const gv = vf.grid_v
    const gw = vf.grid_w
    if (!gx || !gy || !gz || !gu || !gv || !gw) {
      return {
        samples: [] as Array<{ pos: Vec3; vec: Vec3; mag: number }>,
        step: 1,
        limited: false,
      }
    }
    const wanted = Math.max(1, Math.round(state.arrowDensity))
    const countAt = (step: number) =>
      Math.ceil(shape.nx / step) * Math.ceil(shape.ny / step) * Math.ceil(shape.nz / step)
    let step = wanted
    while (countAt(step) > MAX_ARROWS && step < 64) step += 1
    const samples: Array<{ pos: Vec3; vec: Vec3; mag: number }> = []
    for (let i = 0; i < shape.nx; i += step) {
      for (let j = 0; j < shape.ny; j += step) {
        for (let k = 0; k < shape.nz; k += step) {
          const vec: Vec3 = [gu[i][j][k], gv[i][j][k], gw[i][j][k]]
          const mag = Math.hypot(vec[0], vec[1], vec[2])
          if (!Number.isFinite(mag) || mag < 1e-9) continue
          samples.push({ pos: [gx[i][j][k], gy[i][j][k], gz[i][j][k]], vec, mag })
        }
      }
    }
    return { samples, step, limited: step > wanted }
  }, [vectorFieldData, gridShape, state.arrowDensity])

  // 按当前密度本该画出的箭头数（用来提示「网格过密」）
  const requestedArrowCount = useMemo(() => {
    const shape = gridShape
    if (!shape) return 0
    const step = Math.max(1, Math.round(state.arrowDensity))
    return Math.ceil(shape.nx / step) * Math.ceil(shape.ny / step) * Math.ceil(shape.nz / step)
  }, [gridShape, state.arrowDensity])

  // 散度着色层：节点按散度值上色
  const divergenceNodes = useMemo(() => {
    if (!state.showDivergenceField)
      return { points: [] as Vec3[], values: [] as number[], min: 0, max: 0 }
    const vf = vectorFieldData?.vector_field
    const divergence = vectorFieldData?.divergence?.values
    const shape = gridShape
    if (!vf || !divergence || !shape)
      return { points: [] as Vec3[], values: [] as number[], min: 0, max: 0 }
    const gx = vf.grid_x
    const gy = vf.grid_y
    const gz = vf.grid_z
    const points: Vec3[] = []
    const values: number[] = []
    let min = 0
    let max = 0
    const step = Math.max(1, arrowSamples.step * 2)
    for (let i = 0; i < shape.nx; i += step) {
      for (let j = 0; j < shape.ny; j += step) {
        for (let k = 0; k < shape.nz; k += step) {
          const value = divergence[i]?.[j]?.[k]
          if (typeof value !== 'number' || !Number.isFinite(value)) continue
          points.push([gx[i][j][k], gy[i][j][k], gz[i][j][k]])
          values.push(value)
          if (value < min) min = value
          if (value > max) max = value
        }
      }
    }
    return { points, values, min, max }
  }, [state.showDivergenceField, vectorFieldData, gridShape, arrowSamples.step])

  // 旋度箭头场
  const curlSamples = useMemo(() => {
    if (!state.showCurlField) return [] as Array<{ pos: Vec3; vec: Vec3; mag: number }>
    const vf = vectorFieldData?.vector_field
    const curl = vectorFieldData?.curl
    const shape = gridShape
    if (!vf || !curl || !shape) return []
    const gx = vf.grid_x
    const gy = vf.grid_y
    const gz = vf.grid_z
    const cx = curl.values_x
    const cy = curl.values_y
    const cz = curl.values_z
    if (!gx || !gy || !gz || !cx || !cy || !cz) return []
    const step = Math.max(1, arrowSamples.step)
    const samples: Array<{ pos: Vec3; vec: Vec3; mag: number }> = []
    for (let i = 0; i < shape.nx; i += step) {
      for (let j = 0; j < shape.ny; j += step) {
        for (let k = 0; k < shape.nz; k += step) {
          const vec: Vec3 = [cx[i][j][k], cy[i][j][k], cz[i][j][k]]
          const mag = Math.hypot(vec[0], vec[1], vec[2])
          if (!Number.isFinite(mag) || mag < 1e-9) continue
          samples.push({ pos: [gx[i][j][k], gy[i][j][k], gz[i][j][k]], vec, mag })
        }
      }
    }
    return samples
  }, [state.showCurlField, vectorFieldData, gridShape, arrowSamples.step])

  // 流线生长：每条流线按顺序长出来
  const streamlineProgress = useMemo(() => {
    const count = streamlineData?.streamlines?.length ?? 0
    if (!count) return [] as number[]
    return Array.from({ length: count }, (_, index) => {
      if (count === 1) return progress
      return Math.min(1, Math.max(0, progress * count - index))
    })
  }, [streamlineData, progress])

  // 当前质点：停在正在生长的那条流线的头部
  const particle = useMemo(() => {
    const lines = streamlineData?.streamlines ?? []
    if (!lines.length) return null
    let activeIndex = -1
    for (let i = 0; i < lines.length; i++) {
      const q = streamlineProgress[i] ?? 0
      if (q > 0 && q < 1) {
        activeIndex = i
        break
      }
    }
    if (activeIndex < 0) {
      for (let i = 0; i < lines.length; i++) {
        if ((streamlineProgress[i] ?? 0) > 0) activeIndex = i
      }
    }
    if (activeIndex < 0) return null
    const line = lines[activeIndex]
    const q = streamlineProgress[activeIndex] ?? 0
    const count = Math.round(q * (line.x.length - 1)) + 1
    const index = Math.min(line.x.length - 1, count - 1)
    const x = line.x[index]
    const y = line.y[index]
    const z = line.z[index]
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null
    return { x, y, z, index: activeIndex, start: line.start_point }
  }, [streamlineData, streamlineProgress])

  // 流线是否发散（坐标溢出）
  const streamlineDiverged = useMemo(() => {
    const lines = streamlineData?.streamlines ?? []
    for (const line of lines) {
      for (const value of line.x) {
        if (!Number.isFinite(value) || Math.abs(value) > 1e4) return true
      }
      for (const value of line.y) {
        if (!Number.isFinite(value) || Math.abs(value) > 1e4) return true
      }
      for (const value of line.z) {
        if (!Number.isFinite(value) || Math.abs(value) > 1e4) return true
      }
    }
    return false
  }, [streamlineData])

  // 斯托克斯对照：小圆周上的环量 vs 旋度在法向上的分量
  const stokesComparison = useMemo(() => {
    if (!state.showStokes) return null
    const vf = vectorFieldData?.vector_field
    if (!vf) return null
    const rho = state.stokesRadius
    const stepAngle = (2 * Math.PI) / STOKES_SAMPLES
    let circulation = 0
    for (let i = 0; i < STOKES_SAMPLES; i++) {
      const theta = stepAngle * i
      const px = state.curlPointX + rho * Math.cos(theta)
      const py = state.curlPointY + rho * Math.sin(theta)
      const u = sampleGrid(vf.grid_u, ranges, px, py, state.curlPointZ)
      const v = sampleGrid(vf.grid_v, ranges, px, py, state.curlPointZ)
      if (!Number.isFinite(u) || !Number.isFinite(v)) return null
      circulation += (u * (-rho * Math.sin(theta)) + v * (rho * Math.cos(theta))) * stepAngle
    }
    const curlZ = curlDivergenceData?.curl.value.z ?? null
    const theory = curlZ === null ? null : curlZ * Math.PI * rho * rho
    return {
      rho,
      circulation,
      theory,
      error: theory === null ? null : circulation - theory,
    }
  }, [
    state.showStokes,
    state.stokesRadius,
    state.curlPointX,
    state.curlPointY,
    state.curlPointZ,
    vectorFieldData,
    ranges,
    curlDivergenceData,
  ])

  const calcPoint = useMemo<Vec3>(
    () => [state.curlPointX, state.curlPointY, state.curlPointZ],
    [state.curlPointX, state.curlPointY, state.curlPointZ]
  )
  const pointOutsideView =
    state.curlPointX < state.xRange[0] ||
    state.curlPointX > state.xRange[1] ||
    state.curlPointY < state.yRange[0] ||
    state.curlPointY > state.yRange[1] ||
    state.curlPointZ < state.zRange[0] ||
    state.curlPointZ > state.zRange[1]

  // ============ 图表数据 ============

  const staticTraces = useMemo((): Trace3D[] => {
    const traces: Trace3D[] = []
    const vf = vectorFieldData?.vector_field
    if (!vf) return traces

    const maxArrowLength = cellSize * 1.5
    const baseArrowLength = cellSize * 0.85
    const headSize = cellSize * 0.28

    // 散度着色层：颜色直接对应散度的正负与大小
    if (divergenceNodes.points.length > 0) {
      traces.push({
        type: 'scatter3d',
        mode: 'markers',
        x: divergenceNodes.points.map((p) => p[0]),
        y: divergenceNodes.points.map((p) => p[1]),
        z: divergenceNodes.points.map((p) => p[2]),
        marker: {
          size: 5,
          color: divergenceNodes.values,
          colorscale: DIVERGENCE_SCALE,
          cmin:
            divergenceNodes.max > divergenceNodes.min
              ? divergenceNodes.min
              : divergenceNodes.min - 0.5,
          cmax:
            divergenceNodes.max > divergenceNodes.min
              ? divergenceNodes.max
              : divergenceNodes.max + 0.5,
          opacity: 0.85,
          showscale: true,
          colorbar: {
            title: { text: 'div F', font: { family: PLOT_SERIF, size: 11, color: INK_2 } },
            len: 0.5,
            thickness: 12,
            outlinewidth: 0,
            tickfont: { family: PLOT_SERIF, size: 10, color: INK_2 },
          },
        },
        hovertemplate: '散度 %{customdata:.3f}<extra></extra>',
        customdata: divergenceNodes.values,
        name: '散度着色',
        showlegend: false,
      })
    }

    // 向量场箭头：长度按模长归一化并截断，颜色按模长分四档
    if (state.showField && arrowSamples.samples.length > 0) {
      const maxMag = fieldStats.maxMag ?? 0
      const buffers = MAGNITUDE_BINS.map(() => newBuffer())
      const nodeX: number[] = []
      const nodeY: number[] = []
      const nodeZ: number[] = []
      const nodeNorm: number[] = []
      for (const sample of arrowSamples.samples) {
        const norm = maxMag > 0 ? Math.min(1, sample.mag / maxMag) : 0
        const bin = Math.min(MAGNITUDE_BINS.length - 1, Math.floor(norm * MAGNITUDE_BINS.length))
        pushArrow(
          buffers[bin],
          sample.pos,
          normalize3(sample.vec),
          Math.min(maxArrowLength, baseArrowLength * norm),
          headSize
        )
        nodeX.push(sample.pos[0])
        nodeY.push(sample.pos[1])
        nodeZ.push(sample.pos[2])
        nodeNorm.push(norm)
      }
      buffers.forEach((buffer, index) => {
        if (!buffer.x.length) return
        traces.push({
          type: 'scatter3d',
          mode: 'lines',
          x: buffer.x,
          y: buffer.y,
          z: buffer.z,
          line: { color: MAGNITUDE_BINS[index], width: 2.4 },
          hoverinfo: 'skip',
          name: `模长第 ${index + 1} 档`,
          showlegend: false,
        })
      })
      traces.push({
        type: 'scatter3d',
        mode: 'markers',
        x: nodeX,
        y: nodeY,
        z: nodeZ,
        marker: {
          size: 3,
          color: nodeNorm,
          colorscale: MAGNITUDE_SCALE,
          cmin: 0,
          cmax: 1,
          opacity: 0.9,
        },
        hovertemplate:
          '节点 (%{x:.2f}, %{y:.2f}, %{z:.2f})<br>模长占比 %{customdata:.2f}<extra></extra>',
        customdata: nodeNorm,
        name: '向量场节点',
        showlegend: false,
      })
    }

    // 旋度箭头场
    if (curlSamples.length > 0) {
      const buffer = newBuffer()
      const maxCurl = fieldStats.maxCurl ?? 0
      for (const sample of curlSamples) {
        const norm = maxCurl > 0 ? Math.min(1, sample.mag / maxCurl) : 0
        pushArrow(
          buffer,
          sample.pos,
          normalize3(sample.vec),
          Math.min(maxArrowLength, baseArrowLength * norm),
          headSize
        )
      }
      if (buffer.x.length) {
        traces.push({
          type: 'scatter3d',
          mode: 'lines',
          x: buffer.x,
          y: buffer.y,
          z: buffer.z,
          line: { color: PURPLE, width: 2.2 },
          hoverinfo: 'skip',
          name: '旋度场',
          showlegend: false,
        })
      }
    }

    // 斯托克斯对照圆
    if (stokesComparison) {
      const rho = stokesComparison.rho
      const circleX: number[] = []
      const circleY: number[] = []
      const circleZ: number[] = []
      for (let i = 0; i <= 72; i++) {
        const angle = (2 * Math.PI * i) / 72
        circleX.push(state.curlPointX + rho * Math.cos(angle))
        circleY.push(state.curlPointY + rho * Math.sin(angle))
        circleZ.push(state.curlPointZ)
      }
      traces.push({
        type: 'scatter3d',
        mode: 'lines',
        x: circleX,
        y: circleY,
        z: circleZ,
        line: { color: AZURITE, width: 2, dash: 'dot' },
        hoverinfo: 'skip',
        name: '斯托克斯对照圆',
        showlegend: false,
      })
    }

    // 计算点与该点的向量、旋度向量
    traces.push({
      type: 'scatter3d',
      mode: 'markers',
      x: [calcPoint[0]],
      y: [calcPoint[1]],
      z: [calcPoint[2]],
      marker: {
        size: 9,
        color: PAPER_CARD,
        symbol: 'square-open',
        line: { color: INDIGO, width: 3 },
      },
      hovertemplate: `计算点 (%{x:.2f}, %{y:.2f}, %{z:.2f})<extra></extra>`,
      name: '计算点',
      showlegend: false,
    })

    if (fieldAtPoint && fieldAtPoint.mag > 1e-9) {
      const buffer = newBuffer()
      pushArrow(
        buffer,
        calcPoint,
        normalize3([fieldAtPoint.u, fieldAtPoint.v, fieldAtPoint.w]),
        maxArrowLength * 0.9,
        headSize
      )
      traces.push({
        type: 'scatter3d',
        mode: 'lines',
        x: buffer.x,
        y: buffer.y,
        z: buffer.z,
        line: { color: CINNABAR, width: 3.5 },
        hoverinfo: 'skip',
        name: '该点向量',
        showlegend: false,
      })
    }

    const curlValue = curlDivergenceData?.curl.value
    if (curlValue) {
      const curlVec: Vec3 = [curlValue.x, curlValue.y, curlValue.z]
      const curlMag = Math.hypot(curlVec[0], curlVec[1], curlVec[2])
      if (curlMag > 1e-9) {
        const buffer = newBuffer()
        pushArrow(buffer, calcPoint, normalize3(curlVec), maxArrowLength * 0.9, headSize)
        traces.push({
          type: 'scatter3d',
          mode: 'lines',
          x: buffer.x,
          y: buffer.y,
          z: buffer.z,
          line: { color: PURPLE, width: 3.5 },
          hoverinfo: 'skip',
          name: '该点旋度',
          showlegend: false,
        })
      }
    }

    return traces
  }, [
    vectorFieldData,
    cellSize,
    fieldStats.maxMag,
    fieldStats.maxCurl,
    divergenceNodes,
    arrowSamples,
    curlSamples,
    state.showField,
    stokesComparison,
    state.curlPointX,
    state.curlPointY,
    state.curlPointZ,
    fieldAtPoint,
    curlDivergenceData,
    calcPoint,
  ])

  const animatedTraces = useMemo((): Trace3D[] => {
    const traces: Trace3D[] = []
    const lines = streamlineData?.streamlines ?? []
    lines.forEach((line, index) => {
      const color = PLOT_COLORWAY[index % PLOT_COLORWAY.length]
      const q = streamlineProgress[index] ?? 0
      const count = Math.round(q * (line.x.length - 1)) + 1
      // 还没长出来的那条先不画，避免留下一小截
      if (count >= 2) {
        traces.push({
          type: 'scatter3d',
          mode: 'lines',
          x: line.x.slice(0, count),
          y: line.y.slice(0, count),
          z: line.z.slice(0, count),
          line: { color, width: 3.5 },
          hovertemplate: '流线 (%{x:.2f}, %{y:.2f}, %{z:.2f})<extra></extra>',
          name: `流线 ${index + 1}`,
          showlegend: false,
        })
      }
      traces.push({
        type: 'scatter3d',
        mode: 'markers',
        x: [line.start_point.x],
        y: [line.start_point.y],
        z: [line.start_point.z],
        marker: { size: 6, color, symbol: 'circle' },
        hovertemplate: `流线 ${index + 1} 的起点<br>(%{x:.2f}, %{y:.2f}, %{z:.2f})<extra></extra>`,
        name: `流线 ${index + 1} 起点`,
        showlegend: false,
      })
    })
    if (particle) {
      traces.push({
        type: 'scatter3d',
        mode: 'markers',
        x: [particle.x],
        y: [particle.y],
        z: [particle.z],
        marker: {
          size: 10,
          color: CINNABAR,
          symbol: 'circle',
          line: { color: PAPER_CARD, width: 2 },
        },
        hovertemplate: `质点<br>(%{x:.2f}, %{y:.2f}, %{z:.2f})<extra></extra>`,
        name: '质点',
        showlegend: false,
      })
    }
    return traces
  }, [streamlineData, streamlineProgress, particle])

  const traces = useMemo(() => [...staticTraces, ...animatedTraces], [staticTraces, animatedTraces])

  // 图上标注：把关键数值直接写到图上
  // 纸面标注放 layout.annotations，三维场景内的标注放 layout.scene.annotations
  const paperAnnotations = useMemo((): Array<Partial<Annotations>> => {
    const list: Array<Partial<Annotations>> = []
    const curlValue = curlDivergenceData?.curl.value
    const curlText = curlValue
      ? `(${fmt(curlValue.x)}, ${fmt(curlValue.y)}, ${fmt(curlValue.z)})`
      : '不可得'
    const divText = curlDivergenceData ? fmt(curlDivergenceData.divergence.value) : '不可得'

    // 左上角：当前场的关键数值总览
    list.push({
      ...labelStyle(INK_2, {
        xref: 'paper',
        yref: 'paper',
        x: 0.012,
        y: 0.985,
        xanchor: 'left',
        yanchor: 'top',
        align: 'left',
      }),
      text:
        `F = (${state.P}, ${state.Q}, ${state.R})` +
        `\n计算点 (${fmt(state.curlPointX)}, ${fmt(state.curlPointY)}, ${fmt(state.curlPointZ)})` +
        `\nF(点) = ${fieldAtPoint ? `(${fmt(fieldAtPoint.u)}, ${fmt(fieldAtPoint.v)}, ${fmt(fieldAtPoint.w)})` : '不可得'}` +
        `\ndiv F = ${divText}，curl F = ${curlText}`,
    })

    return list
  }, [
    state.P,
    state.Q,
    state.R,
    state.curlPointX,
    state.curlPointY,
    state.curlPointZ,
    fieldAtPoint,
    curlDivergenceData,
  ])

  const sceneAnnotations = useMemo((): SceneAnnotation[] => {
    const list: SceneAnnotation[] = []
    const curlValue = curlDivergenceData?.curl.value
    const curlText = curlValue
      ? `(${fmt(curlValue.x)}, ${fmt(curlValue.y)}, ${fmt(curlValue.z)})`
      : '不可得'

    // 计算点
    list.push({
      ...labelStyle(INDIGO, {
        showarrow: true,
        arrowhead: 0,
        arrowwidth: 1,
        arrowcolor: INDIGO,
        ax: -18,
        ay: 16,
        align: 'right',
      }),
      ...SCENE_REF,
      x: calcPoint[0],
      y: calcPoint[1],
      z: calcPoint[2],
      xanchor: 'right',
      yanchor: 'middle',
      text: `计算点 (${fmt(state.curlPointX)}, ${fmt(state.curlPointY)}, ${fmt(state.curlPointZ)})`,
    })

    // 该点向量
    if (fieldAtPoint && fieldAtPoint.mag > 1e-9) {
      list.push({
        ...labelStyle(CINNABAR, {
          showarrow: true,
          arrowhead: 0,
          arrowwidth: 1,
          arrowcolor: CINNABAR,
          ax: 20,
          ay: -14,
          align: 'left',
        }),
        ...SCENE_REF,
        x: calcPoint[0] + fieldAtPoint.u * cellSize,
        y: calcPoint[1] + fieldAtPoint.v * cellSize,
        z: calcPoint[2] + fieldAtPoint.w * cellSize,
        xanchor: 'left',
        yanchor: 'middle',
        text: `F = (${fmt(fieldAtPoint.u)}, ${fmt(fieldAtPoint.v)}, ${fmt(fieldAtPoint.w)})\n|F| = ${fmt(fieldAtPoint.mag)}`,
      })
    }

    // 该点散度
    if (curlDivergenceData) {
      list.push({
        ...labelStyle(GAMBOGE, {
          showarrow: true,
          arrowhead: 0,
          arrowwidth: 1,
          arrowcolor: GAMBOGE,
          ax: 18,
          ay: 20,
          align: 'left',
        }),
        ...SCENE_REF,
        x: calcPoint[0],
        y: calcPoint[1],
        z: calcPoint[2],
        xanchor: 'left',
        yanchor: 'top',
        text: `div F = ${fmt(curlDivergenceData.divergence.value)}`,
      })
    }

    // 该点旋度
    if (curlValue && Math.hypot(curlValue.x, curlValue.y, curlValue.z) > 1e-9) {
      list.push({
        ...labelStyle(PURPLE, {
          showarrow: true,
          arrowhead: 0,
          arrowwidth: 1,
          arrowcolor: PURPLE,
          ax: -20,
          ay: -16,
          align: 'right',
        }),
        ...SCENE_REF,
        x: calcPoint[0] + curlValue.x * cellSize,
        y: calcPoint[1] + curlValue.y * cellSize,
        z: calcPoint[2] + curlValue.z * cellSize,
        xanchor: 'right',
        yanchor: 'middle',
        text: `curl F = ${curlText}\n|curl F| = ${fmt(Math.hypot(curlValue.x, curlValue.y, curlValue.z))}`,
      })
    }

    // 流线端点与当前质点
    if (particle) {
      list.push({
        ...labelStyle(MALACHITE, {
          showarrow: true,
          arrowhead: 0,
          arrowwidth: 1,
          arrowcolor: MALACHITE,
          ax: -16,
          ay: 18,
          align: 'right',
        }),
        ...SCENE_REF,
        x: particle.start.x,
        y: particle.start.y,
        z: particle.start.z,
        xanchor: 'right',
        yanchor: 'middle',
        text: `流线起点 (${fmt(particle.start.x)}, ${fmt(particle.start.y)}, ${fmt(particle.start.z)})`,
      })
      list.push({
        ...labelStyle(CINNABAR, {
          showarrow: true,
          arrowhead: 0,
          arrowwidth: 1,
          arrowcolor: CINNABAR,
          ax: 18,
          ay: -16,
          align: 'left',
        }),
        ...SCENE_REF,
        x: particle.x,
        y: particle.y,
        z: particle.z,
        xanchor: 'left',
        yanchor: 'middle',
        text: `质点 (${fmt(particle.x)}, ${fmt(particle.y)}, ${fmt(particle.z)})`,
      })
    }

    return list
  }, [
    state.curlPointX,
    state.curlPointY,
    state.curlPointZ,
    fieldAtPoint,
    curlDivergenceData,
    calcPoint,
    cellSize,
    particle,
  ])

  // 布局：默认视野框在给定范围内，旋转与缩放交给 uirevision 保留
  const layout = useMemo(
    (): Partial<Layout> => ({
      uirevision:
        `vf3d-${state.P}-${state.Q}-${state.R}-` +
        `${state.xRange.join(',')}-${state.yRange.join(',')}-${state.zRange.join(',')}`,
      title: { text: `三维向量场 F = (${state.P}, ${state.Q}, ${state.R})` },
      scene: {
        xaxis: { title: 'x' as unknown as Partial<DataTitle>, range: state.xRange },
        yaxis: { title: 'y' as unknown as Partial<DataTitle>, range: state.yRange },
        zaxis: { title: 'z' as unknown as Partial<DataTitle>, range: state.zRange },
        aspectmode: 'cube',
        camera: { eye: { x: 1.55, y: 1.55, z: 1.05 } },
        // 三维场景里的标注要挂在 scene 上，否则会被当成二维标注处理
        annotations: sceneAnnotations,
      },
      showlegend: false,
      hovermode: 'closest',
      margin: { t: 34, r: 18, b: 18, l: 18 },
      annotations: paperAnnotations,
    }),
    [
      state.P,
      state.Q,
      state.R,
      state.xRange,
      state.yRange,
      state.zRange,
      paperAnnotations,
      sceneAnnotations,
    ]
  )

  // ============ 交互 ============

  const togglePlay = () => {
    if (!streamlineData?.streamlines?.length) return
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

  const seek = (value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }

  // ============ 状态文案（一律由数据判断） ============

  const statusText = useMemo(() => {
    if (!vectorFieldData) return null
    if (sourceFree === null || curlFree === null) return '场的性质待判定'
    const source = sourceFree ? '无源' : '有源'
    const rotation = curlFree ? '无旋' : '有旋'
    return `${source} · ${rotation}（由网格上的散度 / 旋度数值判定）`
  }, [vectorFieldData, sourceFree, curlFree])

  const statusTone = sourceFree === null || curlFree === null ? 'warning' : 'success'

  const divText = curlDivergenceData ? fmt(curlDivergenceData.divergence.value) : '不可得'
  const curlText = curlDivergenceData
    ? `(${fmt(curlDivergenceData.curl.value.x)}, ${fmt(curlDivergenceData.curl.value.y)}, ${fmt(
        curlDivergenceData.curl.value.z
      )})`
    : '不可得'
  const curlMag = curlDivergenceData
    ? Math.hypot(
        curlDivergenceData.curl.value.x,
        curlDivergenceData.curl.value.y,
        curlDivergenceData.curl.value.z
      )
    : null

  const sourceCellText = sourceFree === null ? '不可得' : sourceFree ? '无源场 ✓' : '有源 ✗'
  const curlCellText = curlFree === null ? '不可得' : curlFree ? '无旋场 ✓' : '有旋 ✗'
  const sourceCellClass = sourceFree === null ? '' : sourceFree ? 'ok' : 'bad'
  const curlCellClass = curlFree === null ? '' : curlFree ? 'ok' : 'bad'

  // ============ 读数条 ============

  const renderReadout = () => (
    <div className="viz-readout" aria-label="三维向量场实时读数">
      <div className="viz-readout-head">
        <span className="viz-readout-title">向量场读数</span>
        <span className="viz-readout-formula">
          F = ({state.P}, {state.Q}, {state.R})，div F = ∂P/∂x + ∂Q/∂y + ∂R/∂z
        </span>
      </div>

      <span className="viz-readout-side" style={{ color: INDIGO }}>
        计算点
      </span>
      <span className="viz-readout-cell">
        x = <b>{fmt(state.curlPointX)}</b>
      </span>
      <span className="viz-readout-cell">
        y = <b>{fmt(state.curlPointY)}</b>
      </span>
      <span className="viz-readout-cell">
        z = <b>{fmt(state.curlPointZ)}</b>
      </span>

      <span className="viz-readout-side" style={{ color: CINNABAR }}>
        该点向量
      </span>
      <span className="viz-readout-cell">
        F = (<b>{fieldAtPoint ? fmt(fieldAtPoint.u) : '—'}</b>,{' '}
        <b>{fieldAtPoint ? fmt(fieldAtPoint.v) : '—'}</b>,{' '}
        <b>{fieldAtPoint ? fmt(fieldAtPoint.w) : '—'}</b>)
      </span>
      <span className="viz-readout-cell">
        |F| = <b>{fieldAtPoint ? fmt(fieldAtPoint.mag) : '—'}</b>
      </span>
      <span className="viz-readout-cell">
        全场最大模 = <b>{fieldStats.maxMag === null ? '—' : fmt(fieldStats.maxMag)}</b>
      </span>

      <span className="viz-readout-side" style={{ color: GAMBOGE }}>
        散度
      </span>
      <span className="viz-readout-cell">
        div F = <b>{divText}</b>
      </span>
      <span className="viz-readout-cell">
        全场 max|div| = <b>{fieldStats.maxDiv === null ? '—' : fmt(fieldStats.maxDiv)}</b>
      </span>
      <span className={'viz-readout-cell ' + sourceCellClass}>{sourceCellText}</span>

      <span className="viz-readout-side" style={{ color: PURPLE }}>
        旋度
      </span>
      <span className="viz-readout-cell">
        curl F = <b>{curlText}</b>
      </span>
      <span className="viz-readout-cell">
        |curl F| = <b>{curlMag === null ? '—' : fmt(curlMag)}</b>
      </span>
      <span className={'viz-readout-cell ' + curlCellClass}>{curlCellText}</span>
    </div>
  )

  // ============ 控制面板 ============

  const animationFooter = (
    <div className="limit-animation-controls">
      <button
        className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
        onClick={togglePlay}
        disabled={!streamlineData?.streamlines?.length}
      >
        {isPlaying ? '暂停' : '播放流线动画'}
      </button>
      <button
        className="btn btn-secondary btn-sm"
        onClick={resetAnimation}
        disabled={!streamlineData?.streamlines?.length}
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
          value={animationSpeed}
          onChange={(e) => setAnimationSpeed(parseFloat(e.target.value))}
        />
      </div>
      <div className="limit-scrub-control">
        <label>流线进度</label>
        <input
          type="range"
          min="0"
          max="1"
          step="0.005"
          value={progress}
          onChange={(e) => seek(parseFloat(e.target.value))}
          disabled={!streamlineData?.streamlines?.length}
        />
      </div>
    </div>
  )

  const presetChips = (items: VectorField3DPreset[]) =>
    items.map((preset) => (
      <button
        key={preset.id}
        className={
          'limit-example-chip ' +
          (state.P === preset.P && state.Q === preset.Q && state.R === preset.R ? 'active' : '')
        }
        onClick={() => loadPreset(preset)}
        title={preset.description}
      >
        <span className="limit-example-name">{preset.name}</span>
        <span className="limit-example-desc">{preset.description}</span>
      </button>
    ))

  const controls = (
    <ControlPanel
      title="参数设置"
      subtitle="调整向量场、观察范围与流线初值"
      footer={animationFooter}
    >
      <div className="form-section">
        <div className="form-section-title">向量场</div>
        <div className="form-group">
          <label>P(x,y,z) =</label>
          <input
            type="text"
            value={state.P}
            onChange={(e) => update('P', e.target.value)}
            placeholder="-y"
          />
        </div>
        <div className="form-group">
          <label>Q(x,y,z) =</label>
          <input
            type="text"
            value={state.Q}
            onChange={(e) => update('Q', e.target.value)}
            placeholder="x"
          />
        </div>
        <div className="form-group">
          <label>R(x,y,z) =</label>
          <input
            type="text"
            value={state.R}
            onChange={(e) => update('R', e.target.value)}
            placeholder="1"
          />
        </div>
      </div>

      <div className="form-section">
        <div className="form-section-title">预设向量场 · 对照与退化</div>
        <div className="limit-example-chips">{presetChips(presets.teaching)}</div>
        <div className="form-section-title" style={{ marginTop: '0.75rem' }}>
          经典预设
        </div>
        <div className="limit-example-chips">{presetChips(presets.classic)}</div>
      </div>

      <div className="form-section">
        <div className="form-section-title">观察范围</div>
        <div className="form-group">
          <label>x 范围</label>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              type="number"
              step="0.5"
              value={state.xRange[0]}
              onChange={(e) => update('xRange', [parseNum(e.target.value, -3), state.xRange[1]])}
            />
            <span style={{ alignSelf: 'center' }}>~</span>
            <input
              type="number"
              step="0.5"
              value={state.xRange[1]}
              onChange={(e) => update('xRange', [state.xRange[0], parseNum(e.target.value, 3)])}
            />
          </div>
        </div>
        <div className="form-group">
          <label>y 范围</label>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              type="number"
              step="0.5"
              value={state.yRange[0]}
              onChange={(e) => update('yRange', [parseNum(e.target.value, -3), state.yRange[1]])}
            />
            <span style={{ alignSelf: 'center' }}>~</span>
            <input
              type="number"
              step="0.5"
              value={state.yRange[1]}
              onChange={(e) => update('yRange', [state.yRange[0], parseNum(e.target.value, 3)])}
            />
          </div>
        </div>
        <div className="form-group">
          <label>z 范围</label>
          <div style={{ display: 'flex', gap: '0.5rem' }}>
            <input
              type="number"
              step="0.5"
              value={state.zRange[0]}
              onChange={(e) => update('zRange', [parseNum(e.target.value, -3), state.zRange[1]])}
            />
            <span style={{ alignSelf: 'center' }}>~</span>
            <input
              type="number"
              step="0.5"
              value={state.zRange[1]}
              onChange={(e) => update('zRange', [state.zRange[0], parseNum(e.target.value, 3)])}
            />
          </div>
        </div>
        <div className="form-group">
          <label>分辨率 ({state.resolution})</label>
          <input
            type="range"
            min="3"
            max="15"
            step="1"
            value={state.resolution}
            onChange={(e) => update('resolution', parseInt(e.target.value, 10))}
          />
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              fontSize: '0.75rem',
              color: 'var(--text-secondary)',
            }}
          >
            <span>3</span>
            <span>15</span>
          </div>
        </div>
        <div className="form-group">
          <label>箭头密度（每 {state.arrowDensity} 格取一支）</label>
          <input
            type="range"
            min="1"
            max="5"
            step="1"
            value={state.arrowDensity}
            onChange={(e) => update('arrowDensity', parseInt(e.target.value, 10))}
          />
        </div>
      </div>

      <div className="form-section">
        <div className="form-section-title">显示选项</div>
        <div style={{ display: 'flex', gap: '1.25rem', flexWrap: 'wrap' }}>
          <label
            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}
          >
            <input
              type="checkbox"
              checked={state.showField}
              onChange={(e) => update('showField', e.target.checked)}
            />
            显示向量场
          </label>
          <label
            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}
          >
            <input
              type="checkbox"
              checked={state.showStreamlines}
              onChange={(e) => update('showStreamlines', e.target.checked)}
            />
            显示流线
          </label>
          <label
            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}
          >
            <input
              type="checkbox"
              checked={state.showCurlField}
              onChange={(e) => update('showCurlField', e.target.checked)}
            />
            显示旋度场
          </label>
          <label
            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}
          >
            <input
              type="checkbox"
              checked={state.showDivergenceField}
              onChange={(e) => update('showDivergenceField', e.target.checked)}
            />
            显示散度着色
          </label>
          <label
            style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', cursor: 'pointer' }}
          >
            <input
              type="checkbox"
              checked={state.showStokes}
              onChange={(e) => update('showStokes', e.target.checked)}
            />
            显示斯托克斯对照
          </label>
        </div>
      </div>

      {state.showStreamlines && (
        <div className="form-section">
          <div className="form-section-title">流线</div>
          <div className="form-group">
            <label>初值方式</label>
            <select
              value={state.streamlineMode}
              onChange={(e) => update('streamlineMode', e.target.value as 'auto' | 'manual')}
            >
              <option value="auto">自动撒点</option>
              <option value="manual">手动填写</option>
            </select>
          </div>
          {state.streamlineMode === 'auto' ? (
            <>
              <div className="form-group">
                <label>流线条数 ({state.streamlineCount})</label>
                <input
                  type="range"
                  min="1"
                  max="8"
                  step="1"
                  value={state.streamlineCount}
                  onChange={(e) => update('streamlineCount', parseInt(e.target.value, 10))}
                />
              </div>
              <div className="form-group">
                <label>初值半径 ({state.startRadius})</label>
                <input
                  type="range"
                  min="0.5"
                  max="3"
                  step="0.25"
                  value={state.startRadius}
                  onChange={(e) => update('startRadius', parseFloat(e.target.value))}
                />
              </div>
              <div className="form-group">
                <label>初值高度 ({state.startHeight})</label>
                <input
                  type="range"
                  min="-2"
                  max="2"
                  step="0.25"
                  value={state.startHeight}
                  onChange={(e) => update('startHeight', parseFloat(e.target.value))}
                />
              </div>
            </>
          ) : (
            <div className="form-group">
              <label>起始点 [[x,y,z], ...]</label>
              <textarea
                value={state.streamlineStartPoints}
                onChange={(e) => update('streamlineStartPoints', e.target.value)}
                rows={3}
                style={{ fontFamily: 'monospace', fontSize: '0.875rem' }}
              />
            </div>
          )}
          <div className="form-group">
            <label>时间范围 ({state.streamlineTimeSpan})</label>
            <input
              type="range"
              min="1"
              max="20"
              step="0.5"
              value={state.streamlineTimeSpan}
              onChange={(e) => update('streamlineTimeSpan', parseFloat(e.target.value))}
            />
          </div>
          <div className="form-group">
            <label>方向</label>
            <select
              value={state.streamlineDirection}
              onChange={(e) =>
                update('streamlineDirection', e.target.value as 'forward' | 'backward' | 'both')
              }
            >
              <option value="forward">前向</option>
              <option value="backward">后向</option>
              <option value="both">双向</option>
            </select>
          </div>
          <button
            className="btn btn-secondary btn-sm"
            onClick={fetchStreamlines}
            disabled={!state.showStreamlines}
          >
            重新计算流线
          </button>
        </div>
      )}

      {state.showCurlDivergence && (
        <div className="form-section">
          <div className="form-section-title">旋度 / 散度计算点</div>
          <div
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(auto-fit, minmax(100px, 1fr))',
              gap: '0.5rem',
            }}
          >
            <div className="form-group">
              <label>计算点 x</label>
              <input
                type="number"
                step="0.1"
                data-tip="计算旋度与散度的那个点的 x 坐标"
                value={state.curlPointX}
                onChange={(e) => update('curlPointX', parseNum(e.target.value, 0))}
              />
            </div>
            <div className="form-group">
              <label>计算点 y</label>
              <input
                type="number"
                step="0.1"
                data-tip="计算旋度与散度的那个点的 y 坐标"
                value={state.curlPointY}
                onChange={(e) => update('curlPointY', parseNum(e.target.value, 0))}
              />
            </div>
            <div className="form-group">
              <label>计算点 z</label>
              <input
                type="number"
                step="0.1"
                data-tip="计算旋度与散度的那个点的 z 坐标"
                value={state.curlPointZ}
                onChange={(e) => update('curlPointZ', parseNum(e.target.value, 0))}
              />
            </div>
          </div>
        </div>
      )}

      {state.showStokes && (
        <div className="form-section">
          <div className="form-section-title">斯托克斯对照圆</div>
          <div className="form-group">
            <label>对照圆半径 ({state.stokesRadius})</label>
            <input
              type="range"
              min="0.2"
              max="1.6"
              step="0.05"
              value={state.stokesRadius}
              onChange={(e) => update('stokesRadius', parseFloat(e.target.value))}
            />
          </div>
        </div>
      )}
    </ControlPanel>
  )

  // ============ 说明栏 ============

  const infoPanels = (
    <>
      <CollapsibleSection title="当前场的性质（由数值判定）" defaultExpanded={true}>
        <div className="info-grid">
          <div className="info-item">
            <span>向量场</span>
            <span>
              F = ({state.P}, {state.Q}, {state.R})
            </span>
          </div>
          <div className="info-item">
            <span>散度表达式</span>
            <span>{curlDivergenceData?.divergence.expression ?? '不可得'}</span>
          </div>
          <div className="info-item">
            <span>旋度表达式</span>
            <span>
              {curlDivergenceData
                ? `(${curlDivergenceData.curl.expression.x}, ${curlDivergenceData.curl.expression.y}, ${curlDivergenceData.curl.expression.z})`
                : '不可得'}
            </span>
          </div>
          <div className="info-item">
            <span>全场 max|div F|</span>
            <span>{fieldStats.maxDiv === null ? '不可得' : fmt(fieldStats.maxDiv)}</span>
          </div>
          <div className="info-item">
            <span>全场 max|curl F|</span>
            <span>{fieldStats.maxCurl === null ? '不可得' : fmt(fieldStats.maxCurl)}</span>
          </div>
          <div className="info-item">
            <span>判定</span>
            <span>
              {sourceFree === null || curlFree === null
                ? '不可得'
                : `${sourceFree ? '无源' : '有源'} · ${curlFree ? '无旋' : '有旋'}`}
            </span>
          </div>
        </div>
        {arrowSamples.limited && (
          <p className="viz-note">
            网格过密：按当前密度本该画出 {requestedArrowCount} 支箭头，超过一次画 {MAX_ARROWS}{' '}
            支的上限， 已自动把抽样步长放大到「每 {arrowSamples.step}{' '}
            格取一支」。想看更细的箭头，把「分辨率」调小即可。
          </p>
        )}
        {pointOutsideView && (
          <p className="viz-note">
            计算点 ({fmt(state.curlPointX)}, {fmt(state.curlPointY)}, {fmt(state.curlPointZ)})
            不在当前的观察范围内，图上标不出这个点：把 x / y / z
            范围放大一些，或把计算点挪进范围里。
          </p>
        )}
        <p className="viz-note">
          「无源 / 无旋」不是写死的结论：页面取后端在整个网格上算出的散度与旋度， 用相对容差 max(1,
          最大模长) × 10⁻⁹ 判定它们是否恒为零。
          散度与旋度在后端只给出一个点的精确值，所以读数条里的散度 / 旋度是
          <b> 计算点 </b>处的值，而「有源 / 有旋」的判定看的是全场。
        </p>
      </CollapsibleSection>

      <CollapsibleSection title="斯托克斯公式的直观对照" defaultExpanded={true}>
        <div className="info-grid">
          <div className="info-item">
            <span>对照圆半径 ρ</span>
            <span>{stokesComparison ? fmt(stokesComparison.rho) : '不可得'}</span>
          </div>
          <div className="info-item">
            <span>环量 ∮C F·dr</span>
            <span>
              {stokesComparison && stokesComparison.circulation !== null
                ? fmt(stokesComparison.circulation)
                : '不可得'}
            </span>
          </div>
          <div className="info-item">
            <span>理论值 (curl F)·n · πρ²</span>
            <span>
              {stokesComparison && stokesComparison.theory !== null
                ? fmt(stokesComparison.theory)
                : '不可得'}
            </span>
          </div>
          <div className="info-item">
            <span>两者之差</span>
            <span>
              {stokesComparison && stokesComparison.error !== null
                ? fmt(stokesComparison.error)
                : '不可得'}
            </span>
          </div>
        </div>
        <p className="viz-note">
          图上以计算点为圆心、法向取 +z 的虚线圆就是积分路径 C。
          环量是在这条圆周上做数值积分得到的（页面内计算，{STOKES_SAMPLES} 个采样点，
          场值由后端网格插值得到）；理论值直接用后端给出的旋度在 +z 方向的分量乘以圆面积。
          两者的差就是斯托克斯公式在这条小圆周上的数值误差—— 圆越小误差越小，也说明「旋度 =
          单位面积上的环量密度」这句话是可以量出来的。
        </p>
      </CollapsibleSection>

      <CollapsibleSection title="流线与奇点" defaultExpanded={false}>
        <div className="info-grid">
          <div className="info-item">
            <span>流线条数</span>
            <span>{streamlineData?.streamlines?.length ?? 0}</span>
          </div>
          <div className="info-item">
            <span>初值方式</span>
            <span>{state.streamlineMode === 'auto' ? '自动撒点' : '手动填写'}</span>
          </div>
          <div className="info-item">
            <span>积分时间范围</span>
            <span>[0, {state.streamlineTimeSpan}]</span>
          </div>
          <div className="info-item">
            <span>积分方向</span>
            <span>
              {state.streamlineDirection === 'forward'
                ? '前向'
                : state.streamlineDirection === 'backward'
                  ? '后向'
                  : '双向'}
            </span>
          </div>
        </div>
        {startPointError && <p className="viz-note">流线初值有问题：{startPointError}</p>}
        {state.showStreamlines &&
          !streamlineDiverged &&
          streamlineData &&
          (streamlineData.streamlines?.length ?? 0) === 0 && (
            <p className="viz-note">
              后端没有算出任何流线：多半是初值落在向量为零的位置（例如零场），
              或者初值落在定义域之外。换个初值或换一个场再试。
            </p>
          )}
        {streamlineDiverged && (
          <p className="viz-note">
            有流线的坐标已经溢出（|坐标| &gt; 10⁴），说明这条积分曲线正在跑向无穷远：
            缩短「时间范围」或换一个初值，就能看清它离开视野之前的样子。
          </p>
        )}
      </CollapsibleSection>

      <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
        <p>
          <span style={{ color: GAMBOGE }}>→</span> 箭头第一档：模长最小的一组
          <br />
          <span style={{ color: CINNABAR }}>→</span> 箭头第二档：模长偏小
          <br />
          <span style={{ color: PURPLE }}>→</span> 箭头第三档：模长偏大
          <br />
          <span style={{ color: INDIGO }}>→</span> 箭头第四档：模长最大
          <br />
          <span style={{ color: INK_3 }}>·</span> 网格节点：颜色连续地编码模长
        </p>
        <p>
          <span style={{ color: CINNABAR }}>■</span> 该点的向量 F（朱砂）
          <br />
          <span style={{ color: PURPLE }}>→</span> 该点的旋度 curl F（紫）
          <br />
          <span style={{ color: INDIGO }}>□</span> 计算点（空心方块）
          <br />
          <span style={{ color: AZURITE }}>○</span> 斯托克斯对照圆（法向取 +z）
          <br />
          <span style={{ color: MALACHITE }}>●</span> 流线起点的标注（石绿）
          <br />
          <span style={{ color: CINNABAR }}>●</span> 沿流线运动的质点
        </p>
        <p>
          <span style={{ color: INK }}>▨</span> 散度着色层：蓝 → 纸色 →
          朱砂，分别对应散度为负、为零、为正
          <br />
          <span style={{ color: INK_2 }}>—</span> 流线：每条一种颜色（朱砂 / 靛青 / 石绿 / 赭黄 /
          群青 / 紫 轮换）
        </p>
      </CollapsibleSection>
    </>
  )

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '3D 向量场' },
        ]}
        title="3D 向量场可视化"
      />

      <VisualizationWorkspace
        moduleId="vector-field-3d"
        visualizationTitle="三维向量场 · 散度与旋度"
        controls={controls}
        visualization={
          <>
            {error && <ErrorState message={error} />}
            {loading && !vectorFieldData && <LoadingState text="正在计算向量场数据..." />}
            {vectorFieldData && vectorFieldData.success && (
              <VisualizationCard
                title="三维向量场"
                subtitle={`F = (${state.P}, ${state.Q}, ${state.R})：拖动旋转视角，散度与旋度按数据实时给出`}
                loading={isUpdating}
                rightAction={
                  statusText ? (
                    <span className={'limit-status-badge ' + statusTone}>{statusText}</span>
                  ) : null
                }
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={traces}
                      layout={layout}
                      config={{ responsive: true, scrollZoom: true, displayModeBar: true }}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                </div>
              </VisualizationCard>
            )}
            {!vectorFieldData && !loading && (
              <div className="empty-state">
                <div className="empty-state-icon">🧭</div>
                <p>输入合法的向量场表达式（P、Q、R）后开始探索三维向量场</p>
              </div>
            )}
          </>
        }
        infoPanels={infoPanels}
      />
    </div>
  )
}
