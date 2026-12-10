import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
// plotly 的 Axis.title 类型只声明了对象形式（Partial<DataTitle>），页面里用的却是 plotly
// 同样支持的字符串简写；下面的断言只影响类型，运行时取值不变。
import type { Annotations, Data, DataTitle, Layout } from 'plotly.js'
import Plot from '../components/Plot'
import {
  vectorFieldApi,
  VectorFieldData,
  GreensTheoremData,
  LineIntegralData,
  StreamlineData,
  PotentialData,
  PotentialContourData,
  ConservativeCheckData,
} from '../services/api'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import TabBar from '../components/TabBar'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import { AZURITE, CINNABAR, GAMBOGE, INDIGO, INK, INK_2, MALACHITE, PURPLE } from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'

// ============ 常量 ============

const ARROW_SCALE = 0.5 // 向量场箭头缩放比例
const ARROW_HEAD_SIZE = 0.03 // 箭头头部大小
const PATH_ARROW_SKIP = 20 // 路径箭头间隔点数
const MIN_VECTOR_THRESHOLD = 0.001 // 最小向量阈值
const ANIMATION_DURATION_MS = 4200 // 走完一趟路径的时长（毫秒）
const DETOUR_BOW = 3 // 绕行路径向下弯曲的深度
const PARABOLA_BOW = 1 // 抛物线段向下弯曲的深度
const PATH_POINTS = 240 // 每段路径的采样点数
const SINGULARITY_TOL = 1e-8 // 判定「旋度几乎处处为 0」的阈值
const PATH_INDEPENDENCE_TOL = 1e-3 // 判定「两条路径积分相等」的相对容差
const GREENS_REL_TOL = 0.01 // 判定格林公式成立的相对误差

// 图上元素的颜色（统一取自 plotTheme，色义由引导页说明）
const COLOR_FIELD = INK_2 // 向量场箭头
const COLOR_STREAMLINE = AZURITE // 流线
const COLOR_PATH = CINNABAR // 积分路径 C
const COLOR_WALKED = INDIGO // 已经走过的路段
const COLOR_ALONG = GAMBOGE // 沿路径的场向量 / 法向
const COLOR_START = MALACHITE // 起点 S
const COLOR_END = PURPLE // 终点 E
const COLOR_REGION = PURPLE // 区域边界 ∂D
const COLOR_CONTOUR = AZURITE // 势函数等值线
const COLOR_DETOUR = AZURITE // 绕行路径（对比用）
const COLOR_SINGULAR = CINNABAR // 奇点
const COLOR_PARTICLE = INK // 移动质点

// ============ 类型 ============

type Mode = 'field' | 'line' | 'greens' | 'flux' | 'conservative'
type PathId =
  'circle' | 'ellipse' | 'line_segment' | 'parabola' | 'polyline' | 'detour' | 'square' | 'custom'
type IntegralKind = 'first' | 'second'
type RegionType = 'circle' | 'rectangle'

/** 后端各接口的响应：成功数据之外还带 success / error 字段 */
interface VectorFieldResponse extends VectorFieldData {
  success: boolean
  error?: string
}

interface StreamlineResponse extends StreamlineData {
  success: boolean
  error?: string
}

interface LineIntegralResponse extends LineIntegralData {
  success: boolean
  error?: string
}

interface GreensResponse extends GreensTheoremData {
  success: boolean
  error?: string
}

interface SegmentSpec {
  x: string
  y: string
  tRange: [number, number]
}

interface PathSpec {
  id: string
  name: string
  description: string
  isClosed: boolean
  segments: SegmentSpec[]
}

interface PageState {
  P: string
  Q: string
  xRange: [number, number]
  yRange: [number, number]
  resolution: number
  mode: Mode
  showStreamlines: boolean
  pathId: PathId
  integralKind: IntegralKind
  regionType: RegionType
  regionRadius: number
  regionXMin: number
  regionXMax: number
  regionYMin: number
  regionYMax: number
  streamlineStartPoints: string
  streamlineTimeSpan: number
  startPoint: [number, number]
  endPoint: [number, number]
  showContour: boolean
  showPathIndependence: boolean
  customX: string
  customY: string
  customT0: number
  customT1: number
}

const DEFAULT_STATE: PageState = {
  P: '-y',
  Q: 'x',
  xRange: [-3, 3],
  yRange: [-3, 3],
  resolution: 20,
  mode: 'field',
  showStreamlines: false,
  pathId: 'circle',
  integralKind: 'second',
  regionType: 'circle',
  regionRadius: 1,
  regionXMin: -1,
  regionXMax: 1,
  regionYMin: -1,
  regionYMax: 1,
  streamlineStartPoints: '[[1,0],[0,1],[-1,0],[0,-1]]',
  streamlineTimeSpan: 3,
  startPoint: [-2, 1],
  endPoint: [2, 2],
  showContour: true,
  showPathIndependence: true,
  customX: 'cos(t)',
  customY: 'sin(t)',
  customT0: 0,
  customT1: 6.283185,
}

// ============ 预设（页面本地定义，含反例与退化情形）============

interface FieldPreset {
  id: string
  name: string
  description: string
  P: string
  Q: string
}

const FIELD_PRESETS: FieldPreset[] = [
  { id: 'rotational', name: '旋转场', description: 'F = (−y, x)，旋度恒为 2', P: '-y', Q: 'x' },
  {
    id: 'conservative',
    name: '保守场',
    description: 'F = (2x, 2y) = ∇(x²+y²)',
    P: '2*x',
    Q: '2*y',
  },
  { id: 'radial', name: '辐射场', description: 'F = (x, y)，散度恒为 2', P: 'x', Q: 'y' },
  { id: 'shear', name: '剪切场', description: 'F = (y, 0)，旋度恒为 −1', P: 'y', Q: '0' },
  { id: 'saddle', name: '鞍点场', description: 'F = (x, −y)', P: 'x', Q: '-y' },
  { id: 'source_sink', name: '源-汇场', description: 'F = (2x−1, 2y)', P: '2*x - 1', Q: '2*y' },
  {
    id: 'vortex',
    name: '涡旋场',
    description: 'F = (−y, x)/(x²+y²+0.1)，旋度集中在原点附近',
    P: '-y/(x**2 + y**2 + 0.1)',
    Q: 'x/(x**2 + y**2 + 0.1)',
  },
  {
    id: 'singular',
    name: '奇点场（反例）',
    description: 'F = (−y, x)/(x²+y²)：在原点无定义，格林公式的反例',
    P: '-y/(x**2 + y**2)',
    Q: 'x/(x**2 + y**2)',
  },
]

interface PathPreset {
  id: PathId
  name: string
  description: string
}

const PATH_PRESETS: PathPreset[] = [
  { id: 'circle', name: '单位圆', description: 'x = cos t, y = sin t，闭合曲线' },
  { id: 'ellipse', name: '椭圆', description: 'x = 2cos t, y = sin t，闭合曲线' },
  { id: 'line_segment', name: '直线段', description: '从起点到终点的直线段（退化路径）' },
  { id: 'parabola', name: '抛物线段', description: '从起点到终点，向下弯曲的抛物线' },
  { id: 'polyline', name: '折线', description: '先横后竖的两段折线' },
  { id: 'detour', name: '绕行路径', description: '向下绕过原点的路径，与直线路径积分相差 2π' },
  { id: 'square', name: '正方形', description: '边长 2 的正方形边界（闭合）' },
  { id: 'custom', name: '自定义', description: '自己写参数方程 x(t), y(t)' },
]

interface Scenario {
  id: string
  name: string
  description: string
  patch: Partial<PageState>
}

const SCENARIOS: Scenario[] = [
  {
    id: 'singular-greens',
    name: '反例：区域内有奇点',
    description:
      'F = (−y, x)/(x²+y²) 在原点无定义：旋度几乎处处为 0，但绕原点的环量 = 2π ≠ 0，格林公式不适用。',
    patch: {
      P: '-y/(x**2 + y**2)',
      Q: 'x/(x**2 + y**2)',
      mode: 'greens',
      regionType: 'circle',
      regionRadius: 1,
    },
  },
  {
    id: 'non-conservative',
    name: '反例：非保守场两条路径积分不同',
    description: '旋转场沿直线路径与绕行路径的线积分相差 16 ≠ 0，说明路径有关。',
    patch: {
      P: '-y',
      Q: 'x',
      mode: 'conservative',
      startPoint: [-2, 1],
      endPoint: [2, 2],
    },
  },
  {
    id: 'conservative-independent',
    name: '保守场：路径无关',
    description: 'F = (2x, 2y) = ∇(x²+y²)：两条路径的线积分相同。',
    patch: {
      P: '2*x',
      Q: '2*y',
      mode: 'conservative',
      startPoint: [-2, 1],
      endPoint: [2, 2],
    },
  },
  {
    id: 'closed-zero',
    name: '闭合路径环量为 0',
    description: '保守场沿任何闭合曲线的线积分都是 0（与旋转场的 2π 对照）。',
    patch: { P: '2*x', Q: '2*y', mode: 'line', pathId: 'circle' },
  },
  {
    id: 'degenerate-segment',
    name: '退化路径：一条直线段',
    description: '路径退化成直线段：没有分支，也不闭合。',
    patch: {
      P: 'x',
      Q: 'y',
      mode: 'line',
      pathId: 'line_segment',
      startPoint: [0, 0],
      endPoint: [1, 1],
    },
  },
  {
    id: 'rotational-circulation',
    name: '旋转场的环量',
    description: '旋转场沿单位圆一圈的环量 = 2π ≠ 0。',
    patch: { P: '-y', Q: 'x', mode: 'line', pathId: 'circle' },
  },
]

const TABS: { key: Mode; label: string }[] = [
  { key: 'field', label: '向量场' },
  { key: 'line', label: '曲线积分' },
  { key: 'greens', label: '格林公式' },
  { key: 'flux', label: '通量' },
  { key: 'conservative', label: '保守场' },
]

const VIS_TITLE: Record<Mode, string> = {
  field: '向量场与流线',
  line: '曲线积分：质点沿路径累加',
  greens: '格林公式：边界线积分与旋度面积分',
  flux: '通量：法向投影沿路径累加',
  conservative: '保守场、势函数与路径无关性',
}

// ============ 数值工具 ============

function errMsg(e: unknown): string {
  return e instanceof Error && e.message ? e.message : '无法连接到服务器'
}

function num(v: number): string {
  const r = Math.round(v * 1e6) / 1e6
  return Object.is(r, -0) ? '0' : String(r)
}

/**
 * 后端在坐标表达式是常数时，lambdify 返回的是标量，.tolist() 会直接报错。
 * 加一个恒等于 0 的偏移量把它变成数组，数值上仍是同一个函数。
 */
function safePathExpr(expr: string): string {
  return expr.includes('t') ? expr : `(${expr}) + (sin(t)**2 + cos(t)**2 - 1)`
}

function safeFieldExpr(expr: string): string {
  return /[xy]/.test(expr) ? expr : `(${expr}) + (sin(x)**2 + cos(x)**2 - 1)`
}

/**
 * 向量场表达式的前端基础校验：只放行数字、x / y、四则运算、幂、括号与常见函数名。
 * 真正的安全解析在后端（白名单 AST），这里只用来拦掉链接里明显写坏的写法。
 */
function isPlausibleFieldExpression(expr: string): boolean {
  const text = expr.trim()
  if (!text) return false
  return /^[0-9a-zA-Z_+*/^%().,\-\s]+$/.test(text)
}

function straightSegment(start: [number, number], end: [number, number]): SegmentSpec {
  return {
    x: `(${num(start[0])}) + (${num(end[0] - start[0])})*t`,
    y: `(${num(start[1])}) + (${num(end[1] - start[1])})*t`,
    tRange: [0, 1],
  }
}

function detourSegment(start: [number, number], end: [number, number]): SegmentSpec {
  return {
    x: `(${num(start[0])}) + (${num(end[0] - start[0])})*t`,
    y: `(${num(start[1])}) + (${num(end[1] - start[1])})*t - ${num(DETOUR_BOW * 4)}*t*(1-t)`,
    tRange: [0, 1],
  }
}

function buildPathSpec(state: PageState): PathSpec {
  const { startPoint, endPoint } = state
  switch (state.pathId) {
    case 'circle':
      return {
        id: 'circle',
        name: '单位圆',
        description: 'x = cos t, y = sin t',
        isClosed: true,
        segments: [{ x: 'cos(t)', y: 'sin(t)', tRange: [0, 2 * Math.PI] }],
      }
    case 'ellipse':
      return {
        id: 'ellipse',
        name: '椭圆',
        description: 'x = 2cos t, y = sin t',
        isClosed: true,
        segments: [{ x: '2*cos(t)', y: 'sin(t)', tRange: [0, 2 * Math.PI] }],
      }
    case 'line_segment':
      return {
        id: 'line_segment',
        name: '直线段',
        description: '从起点到终点的直线段',
        isClosed: false,
        segments: [straightSegment(startPoint, endPoint)],
      }
    case 'parabola':
      return {
        id: 'parabola',
        name: '抛物线段',
        description: '从起点到终点，向下弯曲的抛物线',
        isClosed: false,
        segments: [
          {
            x: `(${num(startPoint[0])}) + (${num(endPoint[0] - startPoint[0])})*t`,
            y: `(${num(startPoint[1])}) + (${num(endPoint[1] - startPoint[1])})*t - ${num(
              PARABOLA_BOW * 4
            )}*t*(1-t)`,
            tRange: [0, 1],
          },
        ],
      }
    case 'polyline':
      return {
        id: 'polyline',
        name: '折线',
        description: '先横后竖的两段折线',
        isClosed: false,
        segments: [
          {
            x: `(${num(startPoint[0])}) + (${num(endPoint[0] - startPoint[0])})*t`,
            y: `(${num(startPoint[1])})`,
            tRange: [0, 1],
          },
          {
            x: `(${num(endPoint[0])})`,
            y: `(${num(startPoint[1])}) + (${num(endPoint[1] - startPoint[1])})*t`,
            tRange: [0, 1],
          },
        ],
      }
    case 'detour':
      return {
        id: 'detour',
        name: '绕行路径',
        description: '向下绕过原点的路径',
        isClosed: false,
        segments: [detourSegment(startPoint, endPoint)],
      }
    case 'square':
      return {
        id: 'square',
        name: '正方形',
        description: '边长 2 的正方形边界',
        isClosed: true,
        segments: [
          { x: 't', y: '(-1)', tRange: [-1, 1] },
          { x: '(1)', y: 't', tRange: [-1, 1] },
          { x: 't', y: '(1)', tRange: [1, -1] },
          { x: '(-1)', y: 't', tRange: [1, -1] },
        ],
      }
    case 'custom':
    default:
      return {
        id: 'custom',
        name: '自定义路径',
        description: '自写参数方程',
        isClosed: false,
        segments: [
          {
            x: state.customX || 'cos(t)',
            y: state.customY || 'sin(t)',
            tRange: [state.customT0, state.customT1],
          },
        ],
      }
  }
}

function buildBoundarySpec(state: PageState): PathSpec {
  if (state.regionType === 'circle') {
    const r = state.regionRadius
    return {
      id: 'circle',
      name: '圆形边界',
      description: 'x = r cos t, y = r sin t',
      isClosed: true,
      segments: [{ x: `(${num(r)})*cos(t)`, y: `(${num(r)})*sin(t)`, tRange: [0, 2 * Math.PI] }],
    }
  }
  const { regionXMin: xmin, regionXMax: xmax, regionYMin: ymin, regionYMax: ymax } = state
  return {
    id: 'rectangle',
    name: '矩形边界',
    description: '逆时针四段折线',
    isClosed: true,
    segments: [
      { x: 't', y: `(${num(ymin)})`, tRange: [xmin, xmax] },
      { x: `(${num(xmax)})`, y: 't', tRange: [ymin, ymax] },
      { x: `-t + ${num(xmax)} + ${num(xmin)}`, y: `(${num(ymax)})`, tRange: [0, xmax - xmin] },
      { x: `(${num(xmin)})`, y: `-t + ${num(ymax)} + ${num(ymin)}`, tRange: [0, ymax - ymin] },
    ],
  }
}

/** 一条路径上采到的全部数据（含沿路径的场矢量与法向投影） */
interface MergedPath {
  ok: boolean
  error?: string
  integralValue: number
  fluxValue: number
  xs: number[]
  ys: number[]
  u: number[]
  v: number[]
  tx: number[]
  ty: number[]
  nx: number[]
  ny: number[]
  proj: number[]
  parts: { name: string; integral: number }[]
}

function emptyMergedPath(): MergedPath {
  return {
    ok: false,
    integralValue: 0,
    fluxValue: 0,
    xs: [],
    ys: [],
    u: [],
    v: [],
    tx: [],
    ty: [],
    nx: [],
    ny: [],
    proj: [],
    parts: [],
  }
}

/**
 * 取一条路径的线积分与沿路径的场矢量。
 *
 * 后端的多段路径接口不返回沿路径的场矢量，所以这里逐段调用参数化接口，
 * 再在页面上把各段拼起来：段数越多，请求越多，但数据是完整一致的。
 */
async function fetchMergedPath(
  P: string,
  Q: string,
  spec: PathSpec,
  numPoints: number
): Promise<MergedPath> {
  const safeP = safeFieldExpr(P)
  const safeQ = safeFieldExpr(Q)
  const merged = emptyMergedPath()

  for (let i = 0; i < spec.segments.length; i++) {
    const seg = spec.segments[i]
    let res: LineIntegralResponse | undefined
    try {
      res = await vectorFieldApi.lineIntegral({
        P: safeP,
        Q: safeQ,
        path: {
          type: 'parametric',
          x: safePathExpr(seg.x),
          y: safePathExpr(seg.y),
          t_range: seg.tRange,
        },
        num_points: numPoints,
      })
    } catch (e) {
      merged.error = errMsg(e)
      return merged
    }
    if (!res || res.success === false) {
      merged.error = (res && res.error) || '线积分计算失败'
      return merged
    }
    const fd = res.field_data
    if (!fd) {
      merged.error = '后端没有返回沿路径的场矢量数据'
      return merged
    }
    const integral = Number(res.integral_value)
    merged.integralValue += Number.isFinite(integral) ? integral : 0
    const flux = Number(res.flux_value)
    merged.fluxValue += Number.isFinite(flux) ? flux : 0
    merged.parts.push({
      name: spec.segments.length > 1 ? `第 ${i + 1} 段` : spec.name,
      integral: Number.isFinite(integral) ? integral : 0,
    })
    // 后端在路径表达式是常数时可能返回标量而不是数组，统一兜底成数组
    const toArr = (v: unknown): number[] =>
      Array.isArray(v) ? (v as number[]) : typeof v === 'number' ? [v] : []
    merged.xs.push(...toArr(res.path.x))
    merged.ys.push(...toArr(res.path.y))
    merged.u.push(...toArr(fd.u_field))
    merged.v.push(...toArr(fd.v_field))
    merged.tx.push(...toArr(fd.u_tangent))
    merged.ty.push(...toArr(fd.v_tangent))
    merged.nx.push(...toArr(fd.u_normal))
    merged.ny.push(...toArr(fd.v_normal))
    merged.proj.push(...toArr(fd.normal_projection))
  }

  merged.ok = merged.xs.length > 1
  if (!merged.ok && !merged.error) merged.error = '路径采样点不足，无法积分'
  return merged
}

/** 路径上的累加量：弧长、第二类线积分、第一类线积分、通量 */
interface PathSamples {
  xs: number[]
  ys: number[]
  u: number[]
  v: number[]
  tx: number[]
  ty: number[]
  nx: number[]
  ny: number[]
  proj: number[]
  arc: number[]
  second: number[]
  first: number[]
  flux: number[]
  length: number
}

function accumulate(path: MergedPath | null): PathSamples | null {
  if (!path || !path.ok) return null
  const n = path.xs.length
  if (n < 2) return null
  const arc: number[] = [0]
  const second: number[] = [0]
  const first: number[] = [0]
  const flux: number[] = [0]
  for (let i = 1; i < n; i++) {
    const dx = path.xs[i] - path.xs[i - 1]
    const dy = path.ys[i] - path.ys[i - 1]
    const ds = Math.hypot(dx, dy)
    arc[i] = arc[i - 1] + ds
    second[i] =
      second[i - 1] +
      0.5 * (path.u[i - 1] * dx + path.v[i - 1] * dy + (path.u[i] * dx + path.v[i] * dy))
    const m0 = Math.hypot(path.u[i - 1], path.v[i - 1])
    const m1 = Math.hypot(path.u[i], path.v[i])
    first[i] = first[i - 1] + 0.5 * (m0 + m1) * ds
    flux[i] = flux[i - 1] + 0.5 * (path.proj[i - 1] + path.proj[i]) * ds
  }
  return {
    xs: path.xs,
    ys: path.ys,
    u: path.u,
    v: path.v,
    tx: path.tx,
    ty: path.ty,
    nx: path.nx,
    ny: path.ny,
    proj: path.proj,
    arc,
    second,
    first,
    flux,
    length: arc[n - 1],
  }
}

/** 网格上旋度 / 散度的最大绝对值 */
function maxAbsGrid(values: number[][] | undefined): number | null {
  if (!Array.isArray(values)) return null
  let max = 0
  for (let i = 0; i < values.length; i++) {
    const row = values[i]
    if (!Array.isArray(row)) continue
    for (let j = 0; j < row.length; j++) {
      const v = row[j]
      if (typeof v === 'number' && Number.isFinite(v)) {
        const a = Math.abs(v)
        if (a > max) max = a
      }
    }
  }
  return max
}

/**
 * 区域上的旋度面积分（本地数值积分，网格子采样法）。
 *
 * 后端在含奇点的区域上算不了这个积分，这里用后端返回的旋度网格自己算一遍：
 * 每个网格小格子按 4×4 子采样估计落在区域内的面积比例，旋度取四角的双线性平均，
 * 这样区域边界上的格子不会被整格计入或整格丢掉。
 * 区域超出网格范围时返回 null，表示「不可得」而不是给一个错数。
 */
function localCurlAreaIntegral(field: VectorFieldData | null, state: PageState): number | null {
  if (!field || !field.curl || !Array.isArray(field.curl.values)) return null
  const values = field.curl.values
  const rows = values.length
  if (rows < 2 || !Array.isArray(values[0])) return null
  const cols = values[0].length
  if (cols < 2) return null
  const gx = field.vector_field?.x
  const gy = field.vector_field?.y
  if (!gx || !gy || !Array.isArray(gx[0]) || !Array.isArray(gy[0])) return null
  const x0 = gx[0][0]
  const x1 = gx[0][cols - 1]
  const y0 = gy[0][0]
  const y1 = gy[rows - 1][0]
  if (![x0, x1, y0, y1].every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  const dx = (x1 - x0) / (cols - 1)
  const dy = (y1 - y0) / (rows - 1)
  if (!Number.isFinite(dx) || !Number.isFinite(dy) || dx === 0 || dy === 0) return null

  const circle = state.regionType === 'circle'
  const r = state.regionRadius
  if (circle) {
    if (-r < x0 || r > x1 || -r < y0 || r > y1) return null
  } else if (
    state.regionXMin < x0 ||
    state.regionXMax > x1 ||
    state.regionYMin < y0 ||
    state.regionYMax > y1
  ) {
    return null
  }

  const SUB = 8
  let sum = 0
  for (let i = 0; i < rows - 1; i++) {
    for (let j = 0; j < cols - 1; j++) {
      const xa = gx[i][j]
      const xb = gx[i][j + 1]
      const ya = gy[i][j]
      const yb = gy[i + 1][j]
      if (![xa, xb, ya, yb].every((v) => typeof v === 'number' && Number.isFinite(v))) continue
      let frac = 0
      if (circle) {
        // 圆盘：按 8×8 子采样估计落在圆内的面积比例
        let hits = 0
        for (let a = 0; a < SUB; a++) {
          const py = ya + ((a + 0.5) / SUB) * (yb - ya)
          for (let b = 0; b < SUB; b++) {
            const px = xa + ((b + 0.5) / SUB) * (xb - xa)
            if (px * px + py * py <= r * r) hits++
          }
        }
        frac = hits / (SUB * SUB)
      } else {
        // 矩形：两个方向的重叠比例可以直接算，边界格子不再整格计入
        const ox = Math.min(xb, state.regionXMax) - Math.max(xa, state.regionXMin)
        const oy = Math.min(yb, state.regionYMax) - Math.max(ya, state.regionYMin)
        if (ox <= 0 || oy <= 0) continue
        frac = (ox / (xb - xa)) * (oy / (yb - ya))
      }
      if (frac <= 0) continue
      const c00 = values[i]?.[j]
      const c10 = values[i]?.[j + 1]
      const c01 = values[i + 1]?.[j]
      const c11 = values[i + 1]?.[j + 1]
      if (
        typeof c00 !== 'number' ||
        typeof c10 !== 'number' ||
        typeof c01 !== 'number' ||
        typeof c11 !== 'number' ||
        !Number.isFinite(c00) ||
        !Number.isFinite(c10) ||
        !Number.isFinite(c01) ||
        !Number.isFinite(c11)
      ) {
        continue
      }
      const curlMean = (c00 + c10 + c01 + c11) / 4
      sum += curlMean * frac * Math.abs((xb - xa) * (yb - ya))
    }
  }
  return sum
}

interface Grid2D {
  xs: number[]
  ys: number[]
  z: number[][]
}

/** 从后端的等势线网格里取出坐标轴与数值 */
function extractGrid(contour: PotentialContourData | null): Grid2D | null {
  if (!contour || contour.success === false) return null
  const z = contour.z
  if (!Array.isArray(z) || z.length === 0 || !Array.isArray(z[0])) return null
  const rows = z.length
  const cols = z[0].length
  const xs: number[] = []
  const ys: number[] = []
  const rawX = contour.x
  const rawY = contour.y
  if (Array.isArray(rawX) && Array.isArray(rawX[0])) {
    for (let j = 0; j < cols; j++) xs.push(Number(rawX[0][j]))
  } else if (Array.isArray(rawX)) {
    for (let j = 0; j < Math.min(cols, rawX.length); j++) xs.push(Number(rawX[j]))
  }
  if (Array.isArray(rawY) && Array.isArray(rawY[0])) {
    for (let i = 0; i < rows; i++) ys.push(Number(rawY[i][0]))
  } else if (Array.isArray(rawY)) {
    for (let i = 0; i < Math.min(rows, rawY.length); i++) ys.push(Number(rawY[i]))
  }
  if (xs.length !== cols || ys.length !== rows) return null
  if (![...xs, ...ys].every((v) => Number.isFinite(v))) return null
  return { xs, ys, z }
}

interface GridSample {
  value: number
  /** 双线性插值的误差估计：用四角和与插值值的偏差推算曲率带来的误差 */
  error: number
}

/** 在网格上做双线性插值，取某一点的势函数值（连同插值误差估计） */
function sampleGrid(grid: Grid2D | null, x: number, y: number): GridSample | null {
  if (!grid) return null
  const { xs, ys, z } = grid
  if (x < xs[0] || x > xs[xs.length - 1] || y < ys[0] || y > ys[ys.length - 1]) return null
  let j = 0
  let i = 0
  for (let k = 0; k < xs.length - 1; k++) if (x >= xs[k]) j = k
  for (let k = 0; k < ys.length - 1; k++) if (y >= ys[k]) i = k
  const x0 = xs[j]
  const x1 = xs[j + 1]
  const y0 = ys[i]
  const y1 = ys[i + 1]
  const tx = x1 === x0 ? 0 : (x - x0) / (x1 - x0)
  const ty = y1 === y0 ? 0 : (y - y0) / (y1 - y0)
  const v00 = z[i][j]
  const v10 = z[i][j + 1]
  const v01 = z[i + 1][j]
  const v11 = z[i + 1][j + 1]
  if (![v00, v10, v01, v11].every((v) => typeof v === 'number' && Number.isFinite(v))) return null
  const value =
    v00 * (1 - tx) * (1 - ty) + v10 * tx * (1 - ty) + v01 * (1 - tx) * ty + v11 * tx * ty
  // 双线性插值漏掉的曲率项约为「四角和 − 4×插值值」/8
  const error = Math.abs(v00 + v10 + v01 + v11 - 4 * value) / 8
  return { value, error }
}

/** 两条路径的积分是否相等（用自己的相对容差，不用后端的布尔值） */
function pathDifferenceOk(a: number, b: number): boolean {
  const scale = Math.max(1, Math.abs(a), Math.abs(b))
  return Math.abs(a - b) <= PATH_INDEPENDENCE_TOL * scale
}

function buildFieldTraces(field: VectorFieldData | null): Data[] {
  if (!field || !field.vector_field) return []
  const { x, y, u, v, u_norm, v_norm } = field.vector_field
  const uData = Array.isArray(u_norm) ? u_norm : Array.isArray(u) ? u : []
  const vData = Array.isArray(v_norm) ? v_norm : Array.isArray(v) ? v : []
  if (!Array.isArray(x) || !Array.isArray(uData) || !Array.isArray(vData)) return []
  const lineX: (number | null)[] = []
  const lineY: (number | null)[] = []
  for (let i = 0; i < x.length; i++) {
    if (!Array.isArray(x[i]) || !Array.isArray(uData[i]) || !Array.isArray(vData[i])) continue
    const rowY = Array.isArray(y) && Array.isArray(y[i]) ? y[i] : null
    for (let j = 0; j < x[i].length; j++) {
      const px = x[i][j]
      const py = rowY ? rowY[j] : undefined
      const pu = uData[i][j]
      const pv = vData[i][j]
      if (
        typeof px !== 'number' ||
        typeof py !== 'number' ||
        typeof pu !== 'number' ||
        typeof pv !== 'number'
      ) {
        continue
      }
      if (
        !Number.isFinite(px) ||
        !Number.isFinite(py) ||
        !Number.isFinite(pu) ||
        !Number.isFinite(pv)
      ) {
        continue
      }
      if (Math.abs(pu) <= MIN_VECTOR_THRESHOLD && Math.abs(pv) <= MIN_VECTOR_THRESHOLD) continue
      const endX = px + pu * ARROW_SCALE
      const endY = py + pv * ARROW_SCALE
      lineX.push(px, endX, null)
      lineY.push(py, endY, null)
      const angle = Math.atan2(pv, pu)
      const head1 = angle + Math.PI * 0.85
      const head2 = angle - Math.PI * 0.85
      lineX.push(endX, endX + ARROW_HEAD_SIZE * Math.cos(head1), null)
      lineY.push(endY, endY + ARROW_HEAD_SIZE * Math.sin(head1), null)
      lineX.push(endX, endX + ARROW_HEAD_SIZE * Math.cos(head2), null)
      lineY.push(endY, endY + ARROW_HEAD_SIZE * Math.sin(head2), null)
    }
  }
  if (lineX.length === 0) return []
  return [
    {
      type: 'scatter',
      mode: 'lines',
      x: lineX,
      y: lineY,
      line: { color: COLOR_FIELD, width: 1.4 },
      hoverinfo: 'skip',
    },
  ]
}

function buildStreamlineTraces(streamlines: StreamlineData | null): Data[] {
  if (!streamlines || !Array.isArray(streamlines.streamlines)) return []
  return streamlines.streamlines.map((streamline) => {
    const cleanX = (streamline.x ?? []).filter((v) => typeof v === 'number' && !isNaN(v))
    const cleanY = (streamline.y ?? []).filter((v) => typeof v === 'number' && !isNaN(v))
    const minLen = Math.min(cleanX.length, cleanY.length)
    return {
      type: 'scatter',
      mode: 'lines',
      x: cleanX.slice(0, minLen),
      y: cleanY.slice(0, minLen),
      line: { color: COLOR_STREAMLINE, width: 1.8 },
      hovertemplate: `起点 (${fmt(streamline.start_point?.x)}, ${fmt(
        streamline.start_point?.y
      )})<extra></extra>`,
    }
  })
}

function buildPathTrace(samples: PathSamples | null, color: string, width: number): Data[] {
  if (!samples) return []
  return [
    {
      type: 'scatter',
      mode: 'lines',
      x: samples.xs,
      y: samples.ys,
      line: { color, width },
      hoverinfo: 'skip',
    },
  ]
}

export default function VectorFieldLineIntegrals() {
  // 分享状态：向量场表达式、可视化模式、积分路径、积分类型与区域半径编码进 URL，
  // 复制链接即可复现这张图。初值先过本页的校验与控件范围，坏链接回退到默认。
  const { initial: shared, publish: publishShare } = useShareState({
    p: DEFAULT_STATE.P,
    q: DEFAULT_STATE.Q,
    mode: DEFAULT_STATE.mode,
    path: DEFAULT_STATE.pathId,
    kind: DEFAULT_STATE.integralKind,
    rad: DEFAULT_STATE.regionRadius,
  })
  const sharedMode = (TABS.map((tab) => tab.key) as string[]).includes(shared.mode)
    ? (shared.mode as Mode)
    : DEFAULT_STATE.mode
  const sharedPath = (PATH_PRESETS.map((preset) => preset.id) as string[]).includes(shared.path)
    ? (shared.path as PathId)
    : DEFAULT_STATE.pathId
  const sharedKind = (['first', 'second'] as string[]).includes(shared.kind)
    ? (shared.kind as IntegralKind)
    : DEFAULT_STATE.integralKind
  const sharedState: PageState = {
    ...DEFAULT_STATE,
    P: isPlausibleFieldExpression(shared.p) ? shared.p : DEFAULT_STATE.P,
    Q: isPlausibleFieldExpression(shared.q) ? shared.q : DEFAULT_STATE.Q,
    mode: sharedMode,
    pathId: sharedPath,
    integralKind: sharedKind,
    regionRadius: Math.min(10, Math.max(0.1, shared.rad)),
  }
  const [state, setState] = useState<PageState>(sharedState)
  const [fieldData, setFieldData] = useState<VectorFieldData | null>(null)
  const [fieldError, setFieldError] = useState<string | null>(null)
  const [streamlines, setStreamlines] = useState<StreamlineData | null>(null)
  const [mainPath, setMainPath] = useState<MergedPath | null>(null)
  const [pathError, setPathError] = useState<string | null>(null)
  const [boundaryPath, setBoundaryPath] = useState<MergedPath | null>(null)
  const [greensData, setGreensData] = useState<GreensTheoremData | null>(null)
  const [greensError, setGreensError] = useState<string | null>(null)
  const [conservativeData, setConservativeData] = useState<ConservativeCheckData | null>(null)
  const [potentialData, setPotentialData] = useState<PotentialData | null>(null)
  const [contourData, setContourData] = useState<PotentialContourData | null>(null)
  const [compareA, setCompareA] = useState<MergedPath | null>(null)
  const [compareB, setCompareB] = useState<MergedPath | null>(null)
  const [loading, setLoading] = useState(false)

  // 动画：requestAnimationFrame 推进 progress，滑块可以停在任意位置
  const [progress, setProgress] = useState(0)
  const progressRef = useRef(0)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)

  // 视图：默认只框关心区域，用户缩放之后保留
  const [viewState, setViewState] = useState<{ topic: string; range: ViewRange | null }>({
    topic: '',
    range: null,
  })

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      p: state.P,
      q: state.Q,
      mode: state.mode,
      path: state.pathId,
      kind: state.integralKind,
      rad: state.regionRadius,
    })
  }, [state, publishShare])

  const pathSpec = useMemo(() => buildPathSpec(state), [state])
  const boundarySpec = useMemo(() => buildBoundarySpec(state), [state])
  const compareSpecA = useMemo(
    () => ({
      id: 'line_segment' as PathId,
      name: '直线路径',
      description: '从起点到终点的直线段',
      isClosed: false,
      segments: [straightSegment(state.startPoint, state.endPoint)],
    }),
    [state.startPoint, state.endPoint]
  )
  const compareSpecB = useMemo(
    () => ({
      id: 'detour' as PathId,
      name: '绕行路径',
      description: '向下绕过原点的路径',
      isClosed: false,
      segments: [detourSegment(state.startPoint, state.endPoint)],
    }),
    [state.startPoint, state.endPoint]
  )

  // ============ 数据请求 ============

  const requestIdRef = useRef(0)
  const lastKeyRef = useRef('')

  useEffect(() => {
    const key = JSON.stringify({
      mode: state.mode,
      P: state.P,
      Q: state.Q,
      resolution: state.resolution,
      xRange: state.xRange,
      yRange: state.yRange,
      showStreamlines: state.showStreamlines,
      streamlineStartPoints: state.streamlineStartPoints,
      streamlineTimeSpan: state.streamlineTimeSpan,
      showContour: state.showContour,
      pathSpec,
      boundarySpec,
      compareSpecA,
      compareSpecB,
    })
    if (lastKeyRef.current === key) return
    lastKeyRef.current = key
    const id = ++requestIdRef.current
    const isLatest = () => requestIdRef.current === id

    const run = async () => {
      setLoading(true)
      setFieldError(null)
      setPathError(null)
      setGreensError(null)

      const P = state.P
      const Q = state.Q
      const tasks: Promise<void>[] = []

      tasks.push(
        (async () => {
          try {
            const res: VectorFieldResponse = await vectorFieldApi.vectorField({
              P,
              Q,
              x_range: state.xRange,
              y_range: state.yRange,
              resolution: state.resolution,
            })
            if (!res || res.success === false)
              throw new Error((res && res.error) || '向量场计算失败')
            if (isLatest()) setFieldData(res)
          } catch (e) {
            if (isLatest()) {
              setFieldData(null)
              setFieldError(errMsg(e))
            }
          }
        })()
      )

      if (state.mode === 'field' && state.showStreamlines) {
        tasks.push(
          (async () => {
            let startPoints: number[][] = []
            try {
              const parsed = JSON.parse(state.streamlineStartPoints)
              if (!Array.isArray(parsed)) throw new Error('流线起点必须是数组')
              startPoints = parsed
            } catch {
              if (isLatest()) setFieldError('流线起点必须是形如 [[1,0],[0,1]] 的 JSON 数组')
              return
            }
            try {
              const res: StreamlineResponse = await vectorFieldApi.streamline({
                P,
                Q,
                start_points: startPoints,
                t_span: [-state.streamlineTimeSpan, state.streamlineTimeSpan],
                direction: 'both',
              })
              if (!res || res.success === false)
                throw new Error((res && res.error) || '流线计算失败')
              if (isLatest()) setStreamlines(res)
            } catch (e) {
              if (isLatest()) setFieldError(errMsg(e))
            }
          })()
        )
      } else {
        setStreamlines(null)
      }

      if (state.mode === 'line' || state.mode === 'flux') {
        tasks.push(
          (async () => {
            const merged = await fetchMergedPath(P, Q, pathSpec, PATH_POINTS)
            if (!isLatest()) return
            if (!merged.ok) {
              setMainPath(null)
              setPathError(merged.error || '这条路径算不出线积分')
              return
            }
            setMainPath(merged)
          })()
        )
      }

      if (state.mode === 'greens') {
        tasks.push(
          (async () => {
            const merged = await fetchMergedPath(P, Q, boundarySpec, PATH_POINTS)
            if (!isLatest()) return
            if (!merged.ok) {
              setBoundaryPath(null)
              setPathError(merged.error || '边界曲线算不出线积分')
              return
            }
            setBoundaryPath(merged)
          })()
        )
        tasks.push(
          (async () => {
            const regionParams =
              state.regionType === 'circle'
                ? { radius: state.regionRadius }
                : {
                    x_min: state.regionXMin,
                    x_max: state.regionXMax,
                    y_min: state.regionYMin,
                    y_max: state.regionYMax,
                  }
            try {
              const res: GreensResponse = await vectorFieldApi.greensTheorem({
                P,
                Q,
                region_type: state.regionType,
                region_params: regionParams,
              })
              if (!isLatest()) return
              if (!res || res.success === false) {
                setGreensData(null)
                setGreensError((res && res.error) || '格林公式验证失败')
                return
              }
              setGreensData(res)
            } catch (e) {
              if (!isLatest()) return
              setGreensData(null)
              setGreensError(errMsg(e))
            }
          })()
        )
      }

      if (state.mode === 'conservative') {
        tasks.push(
          (async () => {
            try {
              const res = await vectorFieldApi.checkConservative({ P, Q })
              if (isLatest()) setConservativeData(res)
            } catch {
              /* 保守场判定失败时由页面自己的数值判定兜底 */
            }
          })()
        )
        tasks.push(
          (async () => {
            try {
              const res = await vectorFieldApi.findPotential({ P, Q })
              if (isLatest()) setPotentialData(res)
            } catch {
              /* 势函数算不出来时读数条显示「不可得」 */
            }
          })()
        )
        if (state.showContour) {
          tasks.push(
            (async () => {
              try {
                const res = await vectorFieldApi.potentialContour({
                  P,
                  Q,
                  x_range: state.xRange,
                  y_range: state.yRange,
                  resolution: 50,
                })
                if (isLatest()) setContourData(res && res.success ? res : null)
              } catch {
                if (isLatest()) setContourData(null)
              }
            })()
          )
        } else {
          setContourData(null)
        }
        tasks.push(
          (async () => {
            const a = await fetchMergedPath(P, Q, compareSpecA, PATH_POINTS)
            if (!isLatest()) return
            setCompareA(a.ok ? a : null)
          })()
        )
        tasks.push(
          (async () => {
            const b = await fetchMergedPath(P, Q, compareSpecB, PATH_POINTS)
            if (!isLatest()) return
            setCompareB(b.ok ? b : null)
          })()
        )
      }

      await Promise.all(tasks)
      if (isLatest()) setLoading(false)
    }

    void run()
  }, [state, pathSpec, boundarySpec, compareSpecA, compareSpecB])

  // ============ 动画循环 ============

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

  const seek = useCallback((value: number) => {
    const v = Math.min(1, Math.max(0, value))
    progressRef.current = v
    setProgress(v)
    setIsPlaying(false)
  }, [])

  const togglePlay = useCallback(() => {
    if (progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((p) => !p)
  }, [])

  const resetAnimation = useCallback(() => {
    progressRef.current = 0
    setProgress(0)
    setIsPlaying(false)
  }, [])

  // 换题目（模式 / 路径 / 区域 / 端点）就回到默认视野
  const topicKey = JSON.stringify([
    state.mode,
    state.pathId,
    state.regionType,
    state.regionRadius,
    state.regionXMin,
    state.regionXMax,
    state.regionYMin,
    state.regionYMax,
    state.startPoint,
    state.endPoint,
    state.customX,
    state.customY,
    state.customT0,
    state.customT1,
  ])
  const topicRef = useRef(topicKey)
  topicRef.current = topicKey
  const viewRange = viewState.topic === topicKey ? viewState.range : null
  const setViewRange = useCallback((range: ViewRange | null) => {
    setViewState({ topic: topicRef.current, range })
  }, [])

  // 数据换了就回到起点
  useEffect(() => {
    progressRef.current = 0
    setProgress(0)
    setIsPlaying(false)
  }, [mainPath, boundaryPath, compareA])

  // ============ 派生数据 ============

  const mainSamples = useMemo(() => accumulate(mainPath), [mainPath])
  const boundarySamples = useMemo(() => accumulate(boundaryPath), [boundaryPath])
  const compareASamples = useMemo(() => accumulate(compareA), [compareA])
  const compareBSamples = useMemo(() => accumulate(compareB), [compareB])

  const animatedSamples = useMemo(() => {
    if (state.mode === 'line' || state.mode === 'flux') return mainSamples
    if (state.mode === 'greens') return boundarySamples
    if (state.mode === 'conservative') return compareASamples
    return null
  }, [state.mode, mainSamples, boundarySamples, compareASamples])

  const defaultView = useMemo((): ViewRange => {
    if (state.mode === 'greens') {
      if (state.regionType === 'circle') {
        const r = Math.max(0.2, state.regionRadius) * 1.3
        return { x: [-r, r], y: [-r, r] }
      }
      const padX = Math.max(0.3, (state.regionXMax - state.regionXMin) * 0.25)
      const padY = Math.max(0.3, (state.regionYMax - state.regionYMin) * 0.25)
      return {
        x: [state.regionXMin - padX, state.regionXMax + padX],
        y: [state.regionYMin - padY, state.regionYMax + padY],
      }
    }
    const focus: number[][] = []
    if (state.mode === 'conservative') {
      if (compareASamples) focus.push(compareASamples.xs, compareASamples.ys)
      if (compareBSamples) focus.push(compareBSamples.xs, compareBSamples.ys)
    } else if (animatedSamples) {
      focus.push(animatedSamples.xs, animatedSamples.ys)
    }
    if (focus.length === 0) {
      return { x: [state.xRange[0], state.xRange[1]], y: [state.yRange[0], state.yRange[1]] }
    }
    let minX = Infinity
    let maxX = -Infinity
    let minY = Infinity
    let maxY = -Infinity
    for (const value of focus[0]) {
      if (value < minX) minX = value
      if (value > maxX) maxX = value
    }
    for (const value of focus[1]) {
      if (value < minY) minY = value
      if (value > maxY) maxY = value
    }
    if (!Number.isFinite(minX) || !Number.isFinite(minY)) {
      return { x: [state.xRange[0], state.xRange[1]], y: [state.yRange[0], state.yRange[1]] }
    }
    const padX = Math.max(0.35, (maxX - minX) * 0.25)
    const padY = Math.max(0.35, (maxY - minY) * 0.25)
    return { x: [minX - padX, maxX + padX], y: [minY - padY, maxY + padY] }
  }, [
    state.mode,
    state.regionType,
    state.regionRadius,
    state.regionXMin,
    state.regionXMax,
    state.regionYMin,
    state.regionYMax,
    state.xRange,
    state.yRange,
    animatedSamples,
    compareASamples,
    compareBSamples,
  ])

  const maxCurl = useMemo(() => maxAbsGrid(fieldData?.curl?.values), [fieldData])
  const maxDiv = useMemo(() => maxAbsGrid(fieldData?.divergence?.values), [fieldData])
  const maxMagnitude = useMemo(() => maxAbsGrid(fieldData?.vector_field?.magnitude), [fieldData])

  // 质点的位置与已经累加的量
  const particle = useMemo(() => {
    const s = animatedSamples
    if (!s) return null
    const n = s.xs.length
    const pos = progress * (n - 1)
    const i = Math.min(n - 2, Math.max(0, Math.floor(pos)))
    const t = pos - i
    const cumSecond = s.second[i] + (s.second[i + 1] - s.second[i]) * t
    const cumFirst = s.first[i] + (s.first[i + 1] - s.first[i]) * t
    const cumFlux = s.flux[i] + (s.flux[i + 1] - s.flux[i]) * t
    const cumArc = s.arc[i] + (s.arc[i + 1] - s.arc[i]) * t
    const idx = t < 0.5 ? i : i + 1
    return {
      x: s.xs[i] + (s.xs[i + 1] - s.xs[i]) * t,
      y: s.ys[i] + (s.ys[i + 1] - s.ys[i]) * t,
      cumSecond,
      cumFirst,
      cumFlux,
      cumArc,
      tx: s.tx[idx],
      ty: s.ty[idx],
      walkedCount: Math.min(n, i + 2),
    }
  }, [animatedSamples, progress])

  // ============ 格林公式：左边与右边 ============

  const greensLeft = boundarySamples
    ? boundarySamples.second[boundarySamples.second.length - 1]
    : null
  const greensRightBackend = greensData?.greens_theorem?.right_side?.value ?? null
  const localAreaIntegral = useMemo(
    () => localCurlAreaIntegral(fieldData, state),
    [fieldData, state]
  )
  const greensRight =
    greensRightBackend !== null && Number.isFinite(greensRightBackend)
      ? greensRightBackend
      : localAreaIntegral
  const greensRightSource: '后端面积分' | '本地网格积分' | '不可得' =
    greensRightBackend !== null && Number.isFinite(greensRightBackend)
      ? '后端面积分'
      : localAreaIntegral !== null
        ? '本地网格积分'
        : '不可得'
  const greensDiff =
    greensLeft !== null && greensRight !== null ? Math.abs(greensLeft - greensRight) : null
  const greensRelErr =
    greensDiff !== null && greensLeft !== null && greensRight !== null
      ? greensDiff / (Math.abs(greensLeft) + Math.abs(greensRight) + 1e-12)
      : null
  const greensOk = greensRelErr !== null && greensRelErr <= GREENS_REL_TOL
  const greensSingular = !greensOk && maxCurl !== null && maxCurl <= SINGULARITY_TOL

  // ============ 路径无关性：两条路径的积分之差 ============

  const integralA = compareA?.ok ? compareA.integralValue : null
  const integralB = compareB?.ok ? compareB.integralValue : null
  const pathDiff = integralA !== null && integralB !== null ? Math.abs(integralA - integralB) : null
  const pathIndependent =
    integralA !== null && integralB !== null ? pathDifferenceOk(integralA, integralB) : null
  const pathSingular = pathIndependent === false && maxCurl !== null && maxCurl <= SINGULARITY_TOL

  // 势函数值：从后端等势线网格上插值
  const potentialGrid = useMemo(() => extractGrid(contourData), [contourData])
  const potentialStartSample = useMemo(
    () => sampleGrid(potentialGrid, state.startPoint[0], state.startPoint[1]),
    [potentialGrid, state.startPoint]
  )
  const potentialEndSample = useMemo(
    () => sampleGrid(potentialGrid, state.endPoint[0], state.endPoint[1]),
    [potentialGrid, state.endPoint]
  )
  const potentialAtStart = potentialStartSample ? potentialStartSample.value : null
  const potentialAtEnd = potentialEndSample ? potentialEndSample.value : null
  // 势函数值来自网格插值，本身带误差：比较时要按插值误差界来判，而不是按 10⁻³
  const potentialTolerance =
    (potentialStartSample ? potentialStartSample.error : 0) +
    (potentialEndSample ? potentialEndSample.error : 0)
  const potentialDelta =
    potentialAtStart !== null && potentialAtEnd !== null ? potentialAtEnd - potentialAtStart : null
  const potentialMatches =
    potentialDelta !== null && integralA !== null
      ? Math.abs(potentialDelta - integralA) <= potentialTolerance + 1e-9
      : null

  // ============ 图表数据 ============

  const fieldTraces = useMemo(() => buildFieldTraces(fieldData), [fieldData])
  const streamlineTraces = useMemo(() => buildStreamlineTraces(streamlines), [streamlines])

  const alongPathTraces = useMemo((): Data[] => {
    const s = mainSamples
    if (!s) return []
    const skip = Math.max(1, Math.floor(s.xs.length / PATH_ARROW_SKIP))
    const arrowX: (number | null)[] = []
    const arrowY: (number | null)[] = []
    for (let i = 0; i < s.xs.length; i += skip) {
      const pu = s.u[i]
      const pv = s.v[i]
      const mag = Math.hypot(pu, pv)
      if (!Number.isFinite(mag) || mag <= MIN_VECTOR_THRESHOLD) continue
      arrowX.push(s.xs[i], s.xs[i] + (pu / mag) * 0.3, null)
      arrowY.push(s.ys[i], s.ys[i] + (pv / mag) * 0.3, null)
    }
    if (arrowX.length === 0) return []
    return [
      {
        type: 'scatter',
        mode: 'lines',
        x: arrowX,
        y: arrowY,
        line: { color: COLOR_ALONG, width: 1.8 },
        hoverinfo: 'skip',
      },
    ]
  }, [mainSamples])

  const normalTraces = useMemo((): Data[] => {
    const s = mainSamples
    if (!s) return []
    let maxProj = 0
    for (let i = 0; i < s.proj.length; i++) {
      const a = Math.abs(s.proj[i])
      if (Number.isFinite(a) && a > maxProj) maxProj = a
    }
    if (maxProj <= 0) return []
    const skip = Math.max(1, Math.floor(s.xs.length / PATH_ARROW_SKIP))
    const arrowX: (number | null)[] = []
    const arrowY: (number | null)[] = []
    for (let i = 0; i < s.xs.length; i += skip) {
      const proj = s.proj[i]
      if (!Number.isFinite(proj) || Math.abs(proj) <= MIN_VECTOR_THRESHOLD) continue
      const len = 0.34 * (proj >= 0 ? 1 : -1) * Math.min(1, Math.abs(proj) / maxProj)
      arrowX.push(s.xs[i], s.xs[i] + s.nx[i] * len, null)
      arrowY.push(s.ys[i], s.ys[i] + s.ny[i] * len, null)
    }
    if (arrowX.length === 0) return []
    return [
      {
        type: 'scatter',
        mode: 'lines',
        x: arrowX,
        y: arrowY,
        line: { color: COLOR_ALONG, width: 1.8 },
        hoverinfo: 'skip',
      },
    ]
  }, [mainSamples])

  const contourTraces = useMemo((): Data[] => {
    const grid = potentialGrid
    if (!grid) return []
    const cleanZ = grid.z.map((row) =>
      row.map((v) => (typeof v === 'number' && Number.isFinite(v) ? v : 0))
    )
    return [
      {
        type: 'contour',
        x: grid.xs,
        y: grid.ys,
        z: cleanZ,
        contours: { coloring: 'lines', showlabels: false },
        line: { color: COLOR_CONTOUR, width: 1.2 },
        hoverinfo: 'z',
      },
    ]
  }, [potentialGrid])

  const markerTraces = useMemo(() => {
    const traces: Data[] = []
    const s = animatedSamples
    if (s) {
      const last = s.xs.length - 1
      const closed = Math.hypot(s.xs[last] - s.xs[0], s.ys[last] - s.ys[0]) < 1e-6
      traces.push({
        type: 'scatter',
        mode: 'markers',
        x: [s.xs[0]],
        y: [s.ys[0]],
        marker: { color: COLOR_START, size: 10, symbol: 'circle' },
        hovertemplate: `起点 (${fmt(s.xs[0])}, ${fmt(s.ys[0])})<extra></extra>`,
      })
      if (!closed) {
        traces.push({
          type: 'scatter',
          mode: 'markers',
          x: [s.xs[last]],
          y: [s.ys[last]],
          marker: { color: COLOR_END, size: 11, symbol: 'x' },
          hovertemplate: `终点 (${fmt(s.xs[last])}, ${fmt(s.ys[last])})<extra></extra>`,
        })
      }
    }
    if (particle) {
      traces.push({
        type: 'scatter',
        mode: 'markers',
        x: [particle.x],
        y: [particle.y],
        marker: { color: COLOR_PARTICLE, size: 9, symbol: 'circle' },
        hovertemplate: `当前位置 (${fmt(particle.x)}, ${fmt(particle.y)})<extra></extra>`,
      })
      const len = 0.3
      traces.push({
        type: 'scatter',
        mode: 'lines',
        x: [particle.x, particle.x + particle.tx * len],
        y: [particle.y, particle.y + particle.ty * len],
        line: { color: COLOR_PARTICLE, width: 2 },
        hoverinfo: 'skip',
      })
    }
    return traces
  }, [animatedSamples, particle])

  const walkedTrace = useMemo(() => {
    const s = animatedSamples
    if (!s || !particle) return []
    return buildPathTrace(
      {
        ...s,
        xs: s.xs.slice(0, particle.walkedCount),
        ys: s.ys.slice(0, particle.walkedCount),
      },
      COLOR_WALKED,
      4
    )
  }, [animatedSamples, particle])

  const plotData = useMemo((): Data[] => {
    switch (state.mode) {
      case 'field': {
        const traces = [...fieldTraces]
        if (state.showStreamlines) traces.push(...streamlineTraces)
        return traces
      }
      case 'line': {
        const traces = [...fieldTraces]
        traces.push(...buildPathTrace(mainSamples, COLOR_PATH, 2.4))
        traces.push(...walkedTrace)
        traces.push(...alongPathTraces)
        traces.push(...markerTraces)
        return traces
      }
      case 'flux': {
        const traces = [...fieldTraces]
        traces.push(...buildPathTrace(mainSamples, COLOR_PATH, 2.4))
        traces.push(...walkedTrace)
        traces.push(...normalTraces)
        traces.push(...markerTraces)
        return traces
      }
      case 'greens': {
        const traces = [...fieldTraces]
        if (boundarySamples) {
          traces.push({
            type: 'scatter',
            mode: 'lines',
            x: boundarySamples.xs,
            y: boundarySamples.ys,
            line: { color: COLOR_REGION, width: 2.6 },
            fill: 'toself',
            fillcolor: 'rgba(109, 74, 125, 0.08)',
            hoverinfo: 'skip',
          })
        }
        traces.push(...walkedTrace)
        traces.push(...markerTraces)
        return traces
      }
      case 'conservative':
      default: {
        const traces = [...fieldTraces]
        traces.push(...contourTraces)
        traces.push(...buildPathTrace(compareASamples, COLOR_PATH, 2.4))
        traces.push(...buildPathTrace(compareBSamples, COLOR_DETOUR, 2.4))
        traces.push(...walkedTrace)
        traces.push(...markerTraces)
        return traces
      }
    }
  }, [
    state.mode,
    state.showStreamlines,
    fieldTraces,
    streamlineTraces,
    mainSamples,
    boundarySamples,
    compareASamples,
    compareBSamples,
    contourTraces,
    alongPathTraces,
    normalTraces,
    markerTraces,
    walkedTrace,
  ])

  // ============ 图上标注 ============

  const annotations = useMemo((): Array<Partial<Annotations>> => {
    const list: Array<Partial<Annotations>> = []
    if (state.mode === 'field') {
      if (fieldData) {
        list.push({
          ...labelStyle(COLOR_FIELD),
          xref: 'paper',
          yref: 'paper',
          x: 0.99,
          y: 0.99,
          xanchor: 'right',
          yanchor: 'top',
          align: 'right',
          text: `curl(F) = ${fieldData.curl?.expression ?? '—'}<br>网格上 max|curl| = ${fmt(
            maxCurl
          )}`,
        })
        list.push({
          ...labelStyle(COLOR_FIELD),
          xref: 'paper',
          yref: 'paper',
          x: 0.99,
          y: 0.88,
          xanchor: 'right',
          yanchor: 'top',
          align: 'right',
          text: `div(F) = ${fieldData.divergence?.expression ?? '—'}<br>网格上 max|div| = ${fmt(
            maxDiv
          )}`,
        })
      }
      return list
    }

    const s = animatedSamples
    if (s) {
      const last = s.xs.length - 1
      const closed = Math.hypot(s.xs[last] - s.xs[0], s.ys[last] - s.ys[0]) < 1e-6
      list.push({
        ...labelStyle(COLOR_START),
        x: s.xs[0],
        y: s.ys[0],
        xanchor: 'left',
        yanchor: 'bottom',
        text: `起点 S (${fmt(s.xs[0])}, ${fmt(s.ys[0])})`,
      })
      if (!closed) {
        list.push({
          ...labelStyle(COLOR_END),
          x: s.xs[last],
          y: s.ys[last],
          xanchor: 'right',
          yanchor: 'top',
          text: `终点 E (${fmt(s.xs[last])}, ${fmt(s.ys[last])})`,
        })
      }
    }

    if (particle) {
      list.push({
        ...labelStyle(COLOR_PARTICLE),
        x: particle.x,
        y: particle.y,
        xanchor: 'left',
        yanchor: 'bottom',
        xshift: 10,
        yshift: 10,
        text:
          state.mode === 'flux'
            ? `通量累加 = ${fmt(particle.cumFlux)}<br>切向量 (${fmt(particle.tx)}, ${fmt(
                particle.ty
              )})`
            : `线积分累加 = ${fmt(particle.cumSecond)}<br>切向量 (${fmt(particle.tx)}, ${fmt(
                particle.ty
              )})`,
      })
    }

    if (state.mode === 'greens') {
      if (greensLeft !== null) {
        list.push({
          ...labelStyle(COLOR_REGION),
          xref: 'paper',
          yref: 'paper',
          x: 0.01,
          y: 0.99,
          xanchor: 'left',
          yanchor: 'top',
          align: 'left',
          text: `环量 ∮C F·dr = ${fmt(greensLeft)}<br>面积分 ∬D curl dA = ${fmt(greensRight)}`,
        })
      }
      if (greensSingular && state.regionType === 'circle') {
        list.push({
          ...labelStyle(COLOR_SINGULAR),
          x: 0,
          y: 0,
          xanchor: 'center',
          yanchor: 'middle',
          text: '奇点：F 在原点无定义',
        })
      }
    }

    if (state.mode === 'conservative') {
      if (potentialAtStart !== null) {
        list.push({
          ...labelStyle(COLOR_START),
          x: state.startPoint[0],
          y: state.startPoint[1],
          xanchor: 'left',
          yanchor: 'bottom',
          text: `f(S) = ${fmt(potentialAtStart, 4)}`,
        })
      }
      if (potentialAtEnd !== null) {
        list.push({
          ...labelStyle(COLOR_END),
          x: state.endPoint[0],
          y: state.endPoint[1],
          xanchor: 'right',
          yanchor: 'top',
          text: `f(E) = ${fmt(potentialAtEnd, 4)}`,
        })
      }
    }

    return list
  }, [
    state.mode,
    state.regionType,
    state.startPoint,
    state.endPoint,
    fieldData,
    maxCurl,
    maxDiv,
    animatedSamples,
    particle,
    greensLeft,
    greensRight,
    greensSingular,
    potentialAtStart,
    potentialAtEnd,
  ])

  const layout = useMemo(
    (): Partial<Layout> => ({
      uirevision: `vector-field-${state.mode}`,
      xaxis: axisWithView(
        { title: 'x' as unknown as Partial<DataTitle>, zeroline: true, showspikes: false },
        (viewRange ?? defaultView).x
      ),
      yaxis: axisWithView(
        { title: 'y' as unknown as Partial<DataTitle>, zeroline: true, showspikes: false },
        (viewRange ?? defaultView).y
      ),
      showlegend: false,
      hovermode: 'closest',
      margin: { t: 24, r: 28, b: 48, l: 56 },
      autosize: true,
      annotations,
    }),
    [state.mode, viewRange, defaultView, annotations]
  )

  const compareData = useMemo((): Data[] => {
    if (integralA === null || integralB === null) return []
    return [
      {
        type: 'bar',
        x: ['直线路径', '绕行路径'],
        y: [integralA, integralB],
        marker: { color: [COLOR_PATH, COLOR_DETOUR] },
        text: [fmt(integralA), fmt(integralB)],
        textposition: 'outside',
        hovertemplate: '%{x}：%{y}<extra></extra>',
      },
    ]
  }, [integralA, integralB])

  const compareLayout = useMemo(
    (): Partial<Layout> => ({
      uirevision: 'vector-field-compare',
      showlegend: false,
      margin: { t: 28, r: 24, b: 44, l: 68 },
      xaxis: { title: '路径' as unknown as Partial<DataTitle> },
      yaxis: { title: '∫C P dx + Q dy' as unknown as Partial<DataTitle> },
      annotations:
        pathDiff !== null
          ? [
              {
                ...labelStyle(COLOR_PARTICLE),
                xref: 'paper',
                yref: 'paper',
                x: 0.5,
                y: 1,
                xanchor: 'center',
                yanchor: 'bottom',
                text: `|差| = ${fmt(pathDiff)}`,
              },
            ]
          : [],
    }),
    [pathDiff]
  )

  // ============ 读数条 ============

  const renderFieldReadout = () => {
    const curlExpr = fieldData?.curl?.expression ?? '—'
    const divExpr = fieldData?.divergence?.expression ?? '—'
    return (
      <div className="viz-readout cols-3" aria-label="向量场实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">向量场性质</span>
          <span className="viz-readout-formula">
            curl(F) = ∂Q/∂x − ∂P/∂y ，div(F) = ∂P/∂x + ∂Q/∂y
          </span>
        </div>
        <span className="viz-readout-side" style={{ color: COLOR_FIELD }}>
          旋度
        </span>
        <span className="viz-readout-cell">
          curl(F) = <b>{curlExpr}</b>
        </span>
        <span className="viz-readout-cell">
          网格上 max|curl| = <b>{fmt(maxCurl)}</b>
        </span>
        <span className="viz-readout-side" style={{ color: COLOR_FIELD }}>
          散度
        </span>
        <span className="viz-readout-cell">
          div(F) = <b>{divExpr}</b>
        </span>
        <span className="viz-readout-cell">
          网格上 max|div| = <b>{fmt(maxDiv)}</b>
        </span>
        <span className="viz-readout-side" style={{ color: COLOR_STREAMLINE }}>
          箭头
        </span>
        <span className="viz-readout-cell">
          |F| 最大 = <b>{fmt(maxMagnitude)}</b>
        </span>
        <span className="viz-readout-cell">
          流线条数 = <b>{state.showStreamlines ? (streamlines?.streamlines?.length ?? 0) : 0}</b>
        </span>
      </div>
    )
  }

  const renderLineReadout = () => {
    const totalSecond = mainSamples ? mainSamples.second[mainSamples.second.length - 1] : null
    const totalFirst = mainSamples ? mainSamples.first[mainSamples.first.length - 1] : null
    const backendValue = mainPath?.ok ? mainPath.integralValue : null
    const matched =
      totalSecond !== null && backendValue !== null
        ? pathDifferenceOk(totalSecond, backendValue)
        : null
    return (
      <div className="viz-readout" aria-label="曲线积分实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">曲线积分 · 质点走到哪</span>
          <span className="viz-readout-formula">
            第二类（对坐标）∫C P dx + Q dy ；第一类（对弧长）∫C |F| ds
          </span>
        </div>
        <span className="viz-readout-side" style={{ color: COLOR_PATH }}>
          路径 C
        </span>
        <span className="viz-readout-cell">
          进度 = <b>{fmt(progress * 100, 1)}%</b>
        </span>
        <span className="viz-readout-cell">
          已走弧长 = <b>{fmt(particle?.cumArc ?? 0)}</b>
        </span>
        <span className="viz-readout-cell">
          路径全长 = <b>{fmt(mainSamples?.length ?? null)}</b>
        </span>
        <span className="viz-readout-side" style={{ color: COLOR_WALKED }}>
          第二类
        </span>
        <span className="viz-readout-cell">
          累加到当前 = <b>{fmt(particle?.cumSecond ?? null)}</b>
        </span>
        <span className="viz-readout-cell">
          终值 ∫C F·dr = <b>{fmt(totalSecond)}</b>
        </span>
        <span className={'viz-readout-cell ' + (matched === null ? '' : matched ? 'ok' : 'bad')}>
          {matched === null
            ? '终值不可得'
            : `与后端值 ${fmt(backendValue)} ${matched ? '一致 ✓' : '不一致 ✗'}`}
        </span>
        <span className="viz-readout-side" style={{ color: COLOR_ALONG }}>
          第一类
        </span>
        <span className="viz-readout-cell">
          累加 ∫C |F| ds = <b>{fmt(particle?.cumFirst ?? null)}</b>
        </span>
        <span className="viz-readout-cell">
          终值 = <b>{fmt(totalFirst)}</b>
        </span>
        <span className="viz-readout-cell">
          两类之差 ={' '}
          <b>
            {fmt(totalSecond !== null && totalFirst !== null ? totalSecond - totalFirst : null)}
          </b>
        </span>
      </div>
    )
  }

  const renderFluxReadout = () => {
    const totalFlux = mainSamples ? mainSamples.flux[mainSamples.flux.length - 1] : null
    const backendFlux = mainPath?.ok ? mainPath.fluxValue : null
    const matched =
      totalFlux !== null && backendFlux !== null ? pathDifferenceOk(totalFlux, backendFlux) : null
    return (
      <div className="viz-readout" aria-label="通量实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">通量 · 质点沿路径累加</span>
          <span className="viz-readout-formula">∫C F·n ds = ∫C (P, Q)·n ds</span>
        </div>
        <span className="viz-readout-side" style={{ color: COLOR_PATH }}>
          路径 C
        </span>
        <span className="viz-readout-cell">
          进度 = <b>{fmt(progress * 100, 1)}%</b>
        </span>
        <span className="viz-readout-cell">
          已走弧长 = <b>{fmt(particle?.cumArc ?? 0)}</b>
        </span>
        <span className="viz-readout-cell">
          路径全长 = <b>{fmt(mainSamples?.length ?? null)}</b>
        </span>
        <span className="viz-readout-side" style={{ color: COLOR_ALONG }}>
          通量
        </span>
        <span className="viz-readout-cell">
          累加到当前 = <b>{fmt(particle?.cumFlux ?? null)}</b>
        </span>
        <span className="viz-readout-cell">
          终值 ∫C F·n ds = <b>{fmt(totalFlux)}</b>
        </span>
        <span className={'viz-readout-cell ' + (matched === null ? '' : matched ? 'ok' : 'bad')}>
          {matched === null
            ? '终值不可得'
            : `与后端值 ${fmt(backendFlux)} ${matched ? '一致 ✓' : '不一致 ✗'}`}
        </span>
      </div>
    )
  }

  const renderGreensReadout = () => {
    const boundaryLength = boundarySamples?.length ?? null
    return (
      <div className="viz-readout" aria-label="格林公式实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">格林公式 · 两边对照</span>
          <span className="viz-readout-formula">∮C P dx + Q dy = ∬D (∂Q/∂x − ∂P/∂y) dA</span>
        </div>
        <span className="viz-readout-side" style={{ color: COLOR_REGION }}>
          左边 · 边界线积分
        </span>
        <span className="viz-readout-cell">
          累加到当前 = <b>{fmt(particle?.cumSecond ?? null)}</b>
        </span>
        <span className="viz-readout-cell">
          终值 ∮C F·dr = <b>{fmt(greensLeft)}</b>
        </span>
        <span className="viz-readout-cell">
          边界长度 = <b>{fmt(boundaryLength)}</b>
        </span>
        <span className="viz-readout-side" style={{ color: COLOR_WALKED }}>
          右边 · 旋度面积分
        </span>
        <span className="viz-readout-cell">
          ∬D curl dA = <b>{fmt(greensRight)}</b>
        </span>
        <span className="viz-readout-cell">
          来源：<b>{greensRightSource}</b>
        </span>
        <span className="viz-readout-cell">
          相对误差 = <b>{greensRelErr === null ? '—' : fmt(greensRelErr * 100, 3) + '%'}</b>
        </span>
        <span className="viz-readout-side" style={{ color: COLOR_PARTICLE }}>
          判定
        </span>
        <span
          className={'viz-readout-cell ' + (greensRelErr === null ? '' : greensOk ? 'ok' : 'bad')}
          style={{ gridColumn: '2 / -1' }}
        >
          {greensRelErr === null
            ? '判定不可得'
            : greensOk
              ? '两边相等，格林公式成立 ✓'
              : greensSingular
                ? '两边不等，且旋度几乎处处为 0：区域内有奇点 ✗'
                : '两边不等 ✗'}
        </span>
      </div>
    )
  }

  const renderConservativeReadout = () => {
    const totalSecond = compareASamples
      ? compareASamples.second[compareASamples.second.length - 1]
      : null
    return (
      <div className="viz-readout" aria-label="保守场与势函数实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">保守场与势函数</span>
          <span className="viz-readout-formula">∫C F·dr = f(E) − f(S)</span>
        </div>
        <span className="viz-readout-side" style={{ color: COLOR_PATH }}>
          沿直线路径
        </span>
        <span className="viz-readout-cell">
          累加到当前 = <b>{fmt(particle?.cumSecond ?? null)}</b>
        </span>
        <span className="viz-readout-cell">
          终值 ∫C F·dr = <b>{fmt(totalSecond)}</b>
        </span>
        <span className="viz-readout-cell">
          路径长度 = <b>{fmt(compareASamples?.length ?? null)}</b>
        </span>
        <span className="viz-readout-side" style={{ color: COLOR_CONTOUR }}>
          势函数
        </span>
        <span className="viz-readout-cell">
          f(S) = <b>{fmt(potentialAtStart, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          f(E) = <b>{fmt(potentialAtEnd, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          f(E) − f(S) = <b>{fmt(potentialDelta, 4)}</b>
        </span>
        <span className="viz-readout-side" style={{ color: COLOR_PARTICLE }}>
          对照
        </span>
        <span className="viz-readout-cell">
          ∫C F·dr = <b>{fmt(totalSecond)}</b>
        </span>
        <span className="viz-readout-cell">
          Δf = <b>{fmt(potentialDelta, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          |差| ={' '}
          <b>
            {fmt(
              totalSecond !== null && potentialDelta !== null
                ? Math.abs(totalSecond - potentialDelta)
                : null,
              4
            )}
          </b>
          （插值误差界 ±{fmt(potentialTolerance, 4)}）
        </span>
        <span className="viz-readout-side" style={{ color: COLOR_PARTICLE }}>
          判定
        </span>
        <span
          className={
            'viz-readout-cell ' + (potentialMatches === null ? '' : potentialMatches ? 'ok' : 'bad')
          }
          style={{ gridColumn: '2 / -1' }}
        >
          {potentialMatches === null
            ? '势函数值不可得（等势线网格没有覆盖端点）'
            : `线积分与势函数差 ${potentialMatches ? '相等 ✓' : '不相等 ✗'}`}
        </span>
      </div>
    )
  }

  const renderPathIndependenceReadout = () => (
    <div className="viz-readout cols-3" aria-label="路径无关性读数">
      <div className="viz-readout-head">
        <span className="viz-readout-title">路径无关性 · 两条路径同一对端点</span>
        <span className="viz-readout-formula">
          |∫直线路径 F·dr − ∫绕行路径 F·dr| ≤ 10⁻³ · max(1, |值|) 视为相等
        </span>
      </div>
      <span className="viz-readout-side" style={{ color: COLOR_PATH }}>
        直线路径
      </span>
      <span className="viz-readout-cell">
        ∫ = <b>{fmt(integralA)}</b>
      </span>
      <span className="viz-readout-cell">
        长度 = <b>{fmt(compareASamples?.length ?? null)}</b>
      </span>
      <span className="viz-readout-side" style={{ color: COLOR_DETOUR }}>
        绕行路径
      </span>
      <span className="viz-readout-cell">
        ∫ = <b>{fmt(integralB)}</b>
      </span>
      <span className="viz-readout-cell">
        长度 = <b>{fmt(compareBSamples?.length ?? null)}</b>
      </span>
      <span className="viz-readout-side" style={{ color: COLOR_PARTICLE }}>
        两者之差
      </span>
      <span className="viz-readout-cell">
        |差| = <b>{fmt(pathDiff)}</b>
      </span>
      <span
        className={
          'viz-readout-cell ' + (pathIndependent === null ? '' : pathIndependent ? 'ok' : 'bad')
        }
      >
        {pathIndependent === null
          ? '判定不可得'
          : pathIndependent
            ? '两条路径积分相等：路径无关 ✓'
            : '两条路径积分不同：路径有关 ✗'}
      </span>
    </div>
  )

  // ============ 控制回调 ============

  const handleStateChange = useCallback(
    <K extends keyof PageState>(key: K, value: PageState[K]) => {
      setState((prev) => ({ ...prev, [key]: value }))
    },
    []
  )

  const applyScenario = useCallback((scenario: Scenario) => {
    setState((prev) => ({ ...prev, ...scenario.patch }))
  }, [])

  const applyFieldPreset = useCallback((preset: FieldPreset) => {
    setState((prev) => ({ ...prev, P: preset.P, Q: preset.Q }))
  }, [])

  const parseNum = useCallback((raw: string, fallback: number) => {
    const n = parseFloat(raw)
    return Number.isFinite(n) ? n : fallback
  }, [])

  const handleRelayout = useCallback(
    (event: Record<string, unknown>) => {
      const next = readViewRange(event, viewRange)
      if (next === 'reset') setViewRange(null)
      else if (next) setViewRange(next)
    },
    [viewRange, setViewRange]
  )

  const hasAnimation = animatedSamples !== null

  // ============ 渲染 ============

  const renderMainCard = () => {
    switch (state.mode) {
      case 'field':
        return (
          <VisualizationCard
            title="向量场与流线"
            subtitle={`F(x, y) = (${state.P}, ${state.Q})`}
            loading={loading}
          >
            <div className="viz-stage">
              {renderFieldReadout()}
              <div className="visualization-plot-wrapper">
                <Plot
                  data={plotData}
                  layout={layout}
                  config={{ responsive: true, scrollZoom: true }}
                  onRelayout={handleRelayout}
                  style={{ width: '100%', height: '100%' }}
                />
              </div>
            </div>
          </VisualizationCard>
        )
      case 'line':
        return (
          <VisualizationCard
            title="曲线积分：质点沿路径累加"
            subtitle={
              state.integralKind === 'second'
                ? '第二类（对坐标）：∫C P dx + Q dy，质点走到哪就累加到哪'
                : '第一类（对弧长）：∫C |F| ds，沿弧长累加风强'
            }
            loading={loading}
          >
            <div className="viz-stage">
              {renderLineReadout()}
              <div className="visualization-plot-wrapper">
                <Plot
                  data={plotData}
                  layout={layout}
                  config={{ responsive: true, scrollZoom: true }}
                  onRelayout={handleRelayout}
                  style={{ width: '100%', height: '100%' }}
                />
              </div>
            </div>
          </VisualizationCard>
        )
      case 'flux':
        return (
          <VisualizationCard
            title="通量：法向投影沿路径累加"
            subtitle="∫C F·n ds：箭头方向是路径的法向，长度是场在法向上的投影"
            loading={loading}
          >
            <div className="viz-stage">
              {renderFluxReadout()}
              <div className="visualization-plot-wrapper">
                <Plot
                  data={plotData}
                  layout={layout}
                  config={{ responsive: true, scrollZoom: true }}
                  onRelayout={handleRelayout}
                  style={{ width: '100%', height: '100%' }}
                />
              </div>
            </div>
          </VisualizationCard>
        )
      case 'greens':
        return (
          <VisualizationCard
            title="格林公式：同一条边界的两种算法"
            subtitle="左边是沿边界的线积分，右边是区域上旋度的面积分"
            loading={loading}
          >
            <div className="viz-stage">
              {renderGreensReadout()}
              <div className="visualization-plot-wrapper">
                <Plot
                  data={plotData}
                  layout={layout}
                  config={{ responsive: true, scrollZoom: true }}
                  onRelayout={handleRelayout}
                  style={{ width: '100%', height: '100%' }}
                />
              </div>
            </div>
          </VisualizationCard>
        )
      case 'conservative':
      default:
        return (
          <>
            <VisualizationCard
              title="保守场：势函数与两条路径"
              subtitle="等值线是势函数的等高线；直线路径与绕行路径通向同一对端点"
              loading={loading}
            >
              <div className="viz-stage">
                {renderConservativeReadout()}
                <div className="visualization-plot-wrapper">
                  <Plot
                    data={plotData}
                    layout={layout}
                    config={{ responsive: true, scrollZoom: true }}
                    onRelayout={handleRelayout}
                    style={{ width: '100%', height: '100%' }}
                  />
                </div>
              </div>
            </VisualizationCard>
            {state.showPathIndependence && (
              <div style={{ height: 340 }}>
                <VisualizationCard
                  title="两条路径的积分对比"
                  subtitle="同一起点、同一直点，两条路径各算一次"
                >
                  <div className="viz-stage">
                    {renderPathIndependenceReadout()}
                    <div className="visualization-plot-wrapper">
                      {compareData.length > 0 ? (
                        <Plot
                          data={compareData}
                          layout={compareLayout}
                          config={{ responsive: true, scrollZoom: true }}
                          style={{ width: '100%', height: '100%' }}
                        />
                      ) : (
                        <div className="empty-state" role="status">
                          <div className="empty-state-icon">📊</div>
                          <p>两条路径的积分还没算出来，先把向量场表达式调成合法的。</p>
                        </div>
                      )}
                    </div>
                  </div>
                </VisualizationCard>
              </div>
            )}
          </>
        )
    }
  }

  const renderInfoPanels = () => {
    const panels: ReactNode[] = []

    if (state.mode === 'field') {
      panels.push(
        <CollapsibleSection key="field-properties" title="向量场性质" defaultExpanded={true}>
          <div className="info-grid">
            <div className="info-item">
              <span>旋度 curl(F)</span>
              <span>{fieldData?.curl?.expression ?? '—'}</span>
            </div>
            <div className="info-item">
              <span>网格上 max|curl|</span>
              <span>{fmt(maxCurl)}</span>
            </div>
            <div className="info-item">
              <span>散度 div(F)</span>
              <span>{fieldData?.divergence?.expression ?? '—'}</span>
            </div>
            <div className="info-item">
              <span>网格上 max|div|</span>
              <span>{fmt(maxDiv)}</span>
            </div>
            <div className="info-item">
              <span>|F| 最大</span>
              <span>{fmt(maxMagnitude)}</span>
            </div>
          </div>
          <p className="viz-note">
            网格上的 max|curl| 是按后端返回的 curl 网格逐点取绝对值算出来的； max|curl| 接近 0
            只说明旋度在这个采样网格上几乎处处为 0，
            并不保证区域里没有奇点（见「格林公式」模式里的反例）。
          </p>
        </CollapsibleSection>
      )
    }

    if (state.mode === 'line') {
      const totalSecond = mainSamples ? mainSamples.second[mainSamples.second.length - 1] : null
      const totalFirst = mainSamples ? mainSamples.first[mainSamples.first.length - 1] : null
      panels.push(
        <CollapsibleSection
          key="line-integral-kinds"
          title="两类曲线积分的区别"
          defaultExpanded={true}
        >
          <div className="info-grid">
            <div className="info-item">
              <span>第二类 ∫C P dx + Q dy</span>
              <span>{fmt(totalSecond)}</span>
            </div>
            <div className="info-item">
              <span>第一类 ∫C |F| ds</span>
              <span>{fmt(totalFirst)}</span>
            </div>
            <div className="info-item">
              <span>路径长度</span>
              <span>{fmt(mainSamples?.length ?? null)}</span>
            </div>
            <div className="info-item">
              <span>路径类型</span>
              <span>{pathSpec.name}</span>
            </div>
          </div>
          <p>
            第二类（对坐标）积的是「场在位移方向上的分量」，路径换个方向，值就可能变号；
            第一类（对弧长）积的是「标量场沿弧长的累计」，方向不影响值，只影响走向。
          </p>
          <p className="viz-note">
            第二类线积分与通量由后端 /vector-field/line-integral 计算；
            第一类曲线积分后端没有提供，本页取 f = |F|（风强），
            用后端返回的路径采样点做梯形积分得到，属于页面内的本地数值计算。
          </p>
        </CollapsibleSection>
      )
    }

    if (state.mode === 'flux') {
      const totalFlux = mainSamples ? mainSamples.flux[mainSamples.flux.length - 1] : null
      panels.push(
        <CollapsibleSection key="flux-meaning" title="通量的含义" defaultExpanded={true}>
          <div className="info-grid">
            <div className="info-item">
              <span>∫C F·n ds</span>
              <span>{fmt(totalFlux)}</span>
            </div>
            <div className="info-item">
              <span>路径长度</span>
              <span>{fmt(mainSamples?.length ?? null)}</span>
            </div>
          </div>
          <p>
            通量是「场穿过这条曲线的总量」：场在法向上的投影为正表示往外穿，为负表示往里穿。
            闭合曲线上的通量积分等于区域内散度的面积分。
          </p>
        </CollapsibleSection>
      )
    }

    if (state.mode === 'greens') {
      panels.push(
        <CollapsibleSection key="greens-verification" title="格林公式验证" defaultExpanded={true}>
          <div className="info-grid">
            <div className="info-item">
              <span>左边（边界线积分）</span>
              <span>{fmt(greensLeft)}</span>
            </div>
            <div className="info-item">
              <span>右边（旋度面积分）</span>
              <span>{fmt(greensRight)}</span>
            </div>
            <div className="info-item">
              <span>差异</span>
              <span>{fmt(greensDiff)}</span>
            </div>
            <div className="info-item">
              <span>相对误差</span>
              <span>{greensRelErr === null ? '不可得' : fmt(greensRelErr * 100, 3) + '%'}</span>
            </div>
            <div className="info-item">
              <span>面积分来源</span>
              <span>{greensRightSource}</span>
            </div>
            <div className="info-item">
              <span>网格上 max|curl|</span>
              <span>{fmt(maxCurl)}</span>
            </div>
          </div>
          <p>
            {greensRelErr === null
              ? '两边还没算出来，暂时无法判定。'
              : greensOk
                ? '两边的数相等，格林公式在这块区域上成立。'
                : greensSingular
                  ? '两边的数不相等，但旋度在网格上几乎处处为 0 —— 说明向量场在区域内部某点没有定义（奇点），格林公式在这里不适用。'
                  : '两边的数不相等：检查区域方向（应取逆时针边界）或数值误差。'}
          </p>
          {greensError && (
            <p className="viz-note">
              后端在这个区域上算不出面积分（{greensError}）。
              {greensRightSource === '本地网格积分'
                ? '右边的数改用后端返回的旋度网格在页面上做中点法数值积分得到。'
                : ''}
            </p>
          )}
        </CollapsibleSection>
      )
    }

    if (state.mode === 'conservative') {
      panels.push(
        <CollapsibleSection
          key="conservative-potential"
          title="保守场与势函数"
          defaultExpanded={true}
        >
          <div className="info-grid">
            <div className="info-item">
              <span>势函数</span>
              <span>
                {potentialData?.is_conservative &&
                potentialData.potential_function &&
                !/\bI\b/.test(potentialData.potential_function)
                  ? `f(x, y) = ${potentialData.potential_function}`
                  : '不可得（复值势函数或不是保守场）'}
              </span>
            </div>
            <div className="info-item">
              <span>∇f</span>
              <span>
                {potentialData?.is_conservative
                  ? `(${potentialData.grad_x}, ${potentialData.grad_y})`
                  : '—'}
              </span>
            </div>
            <div className="info-item">
              <span>后端符号化简的 curl</span>
              <span>{conservativeData?.curl_expression ?? '—'}</span>
            </div>
            <div className="info-item">
              <span>后端 is_conservative</span>
              <span>
                {conservativeData ? (conservativeData.is_conservative ? '是' : '否') : '不可得'}
              </span>
            </div>
            <div className="info-item">
              <span>f(S)</span>
              <span>{fmt(potentialAtStart, 4)}</span>
            </div>
            <div className="info-item">
              <span>f(E)</span>
              <span>{fmt(potentialAtEnd, 4)}</span>
            </div>
            <div className="info-item">
              <span>f(E) − f(S)</span>
              <span>{fmt(potentialDelta, 4)}</span>
            </div>
            <div className="info-item">
              <span>直线路径的 ∫C F·dr</span>
              <span>{fmt(integralA)}</span>
            </div>
          </div>
          <p>
            {potentialMatches === null
              ? '势函数值暂时读不出来（等势线网格没有覆盖端点，或该场不是保守场）。'
              : potentialMatches
                ? '沿路径的线积分正好等于势函数的变化量 f(E) − f(S)，这就是保守场的定义。'
                : '沿路径的线积分与势函数变化量对不上：这个场不是保守场。'}
          </p>
          <p className="viz-note">
            势函数值 f(S)、f(E) 由后端 /vector-field/potential-contour
            返回的等势线网格做双线性插值得到， 插值本身带误差，所以「线积分 =
            势函数差」按插值误差界来判（读数条里给出这个误差界）； 后端的 is_conservative
            只做符号化简，遇到含奇点的场会把旋度判成 0， 所以本页的判定以数值结果（两条路径积分之差
            + 网格上的旋度）为准。
          </p>
        </CollapsibleSection>
      )

      panels.push(
        <CollapsibleSection key="path-independence" title="路径无关性" defaultExpanded={true}>
          <div className="info-grid">
            <div className="info-item">
              <span>直线路径 ∫</span>
              <span>{fmt(integralA)}</span>
            </div>
            <div className="info-item">
              <span>绕行路径 ∫</span>
              <span>{fmt(integralB)}</span>
            </div>
            <div className="info-item">
              <span>|差|</span>
              <span>{fmt(pathDiff)}</span>
            </div>
            <div className="info-item">
              <span>网格上 max|curl|</span>
              <span>{fmt(maxCurl)}</span>
            </div>
          </div>
          <p>
            {pathIndependent === null
              ? '两条路径还没都算出来。'
              : pathIndependent
                ? '两条路径的积分相等，说明这条路径上的积分只跟起点和终点有关：路径无关。'
                : pathSingular
                  ? '两条路径的积分不同，但旋度在网格上几乎处处为 0 —— 说明向量场在区域内部某点无定义（奇点），格林公式与路径无关性在这里都不成立。'
                  : '两条路径的积分不同，说明积分与路径有关：这个场不是保守场。'}
          </p>
          <p className="viz-note">
            后端的 /vector-field/path-independence 在非保守场上会直接报错，
            保守场上又会因为容差过严把 is_independent 判成 false， 所以本页用两次
            /vector-field/line-integral 分别算两条路径，再按 10⁻³ 的相对容差自己判定。
          </p>
        </CollapsibleSection>
      )
    }

    panels.push(
      <CollapsibleSection
        key="plot-legend"
        title="图上是什么"
        defaultExpanded={false}
        variant="success"
      >
        <p>
          <span style={{ color: COLOR_FIELD }}>—</span> 向量场 F(x, y)：每个点一支箭头
          <br />
          <span style={{ color: COLOR_STREAMLINE }}>—</span> 流线 / 绕行路径
          <br />
          <span style={{ color: COLOR_PATH }}>—</span> 积分路径 C
          <br />
          <span style={{ color: COLOR_WALKED }}>—</span> 质点已经走过的路段
          <br />
          <span style={{ color: COLOR_ALONG }}>→</span> 沿路径的场矢量 / 法向投影
          <br />
          <span style={{ color: COLOR_START }}>●</span> 起点 S
          <br />
          <span style={{ color: COLOR_END }}>×</span> 终点 E
          <br />
          <span style={{ color: COLOR_REGION }}>—</span> 区域边界 ∂D
          <br />
          <span style={{ color: COLOR_PARTICLE }}>●</span> 移动质点与它的切向量
        </p>
      </CollapsibleSection>
    )

    panels.push(
      <CollapsibleSection key="math-formulas" title="数学公式" defaultExpanded={false}>
        <div style={{ fontSize: '0.875rem', lineHeight: 1.9 }}>
          <p>
            <strong>第二类曲线积分：</strong>∫C P dx + Q dy = ∫a^b [P(x(t), y(t)) x′(t) + Q(x(t),
            y(t)) y′(t)] dt
          </p>
          <p>
            <strong>第一类曲线积分：</strong>∫C f ds = ∫a^b f(x(t), y(t)) √(x′² + y′²) dt
          </p>
          <p>
            <strong>通量：</strong>∫C F·n ds
          </p>
          <p>
            <strong>格林公式：</strong>∮C P dx + Q dy = ∬D (∂Q/∂x − ∂P/∂y) dA
          </p>
          <p>
            <strong>保守场：</strong>∫C F·dr = f(E) − f(S)，与路径无关
          </p>
        </div>
      </CollapsibleSection>
    )

    return <>{panels}</>
  }

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '向量场与线积分' },
        ]}
        title="向量场与线积分/面积分"
      />

      <VisualizationWorkspace
        moduleId="vector-field"
        visualizationTitle={VIS_TITLE[state.mode]}
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="调向量场、路径与积分区域"
            footer={
              <div className="limit-animation-controls">
                <button
                  type="button"
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!hasAnimation}
                >
                  {isPlaying ? '暂停' : '播放'}
                </button>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={!hasAnimation}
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
                  <label>积分进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.002"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={!hasAnimation}
                  />
                </div>
              </div>
            }
          >
            <TabBar
              tabs={TABS}
              active={state.mode}
              onChange={(key) => handleStateChange('mode', key)}
              label="可视化模式"
            />

            <div className="form-section">
              <div className="form-group">
                <label>P(x, y)</label>
                <input
                  type="text"
                  value={state.P}
                  onChange={(e) => handleStateChange('P', e.target.value)}
                  placeholder="例如: -y"
                />
              </div>
              <div className="form-group">
                <label>Q(x, y)</label>
                <input
                  type="text"
                  value={state.Q}
                  onChange={(e) => handleStateChange('Q', e.target.value)}
                  placeholder="例如: x"
                />
              </div>
              <div className="form-group">
                <label>x 范围</label>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <input
                    type="number"
                    step="0.5"
                    value={state.xRange[0]}
                    onChange={(e) =>
                      handleStateChange('xRange', [
                        parseNum(e.target.value, state.xRange[0]),
                        state.xRange[1],
                      ])
                    }
                  />
                  <span>~</span>
                  <input
                    type="number"
                    step="0.5"
                    value={state.xRange[1]}
                    onChange={(e) =>
                      handleStateChange('xRange', [
                        state.xRange[0],
                        parseNum(e.target.value, state.xRange[1]),
                      ])
                    }
                  />
                </div>
              </div>
              <div className="form-group">
                <label>y 范围</label>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <input
                    type="number"
                    step="0.5"
                    value={state.yRange[0]}
                    onChange={(e) =>
                      handleStateChange('yRange', [
                        parseNum(e.target.value, state.yRange[0]),
                        state.yRange[1],
                      ])
                    }
                  />
                  <span>~</span>
                  <input
                    type="number"
                    step="0.5"
                    value={state.yRange[1]}
                    onChange={(e) =>
                      handleStateChange('yRange', [
                        state.yRange[0],
                        parseNum(e.target.value, state.yRange[1]),
                      ])
                    }
                  />
                </div>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">预设向量场</div>
              <div className="limit-example-chips">
                {FIELD_PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    className={
                      'limit-example-chip ' +
                      (state.P === preset.P && state.Q === preset.Q ? 'active' : '')
                    }
                    onClick={() => applyFieldPreset(preset)}
                    title={preset.description}
                  >
                    <span className="limit-example-name">{preset.name}</span>
                    <span className="limit-example-desc">{preset.description}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">场景预设（含反例）</div>
              <div className="limit-example-chips">
                {SCENARIOS.map((scenario) => (
                  <button
                    key={scenario.id}
                    type="button"
                    className="limit-example-chip"
                    onClick={() => applyScenario(scenario)}
                    title={scenario.description}
                  >
                    <span className="limit-example-name">{scenario.name}</span>
                    <span className="limit-example-desc">{scenario.description}</span>
                  </button>
                ))}
              </div>
            </div>

            {(state.mode === 'line' || state.mode === 'flux') && (
              <div className="form-section">
                <div className="form-section-title">积分路径</div>
                <div className="limit-example-chips">
                  {PATH_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={
                        'limit-example-chip ' + (state.pathId === preset.id ? 'active' : '')
                      }
                      onClick={() => handleStateChange('pathId', preset.id)}
                      title={preset.description}
                    >
                      <span className="limit-example-name">{preset.name}</span>
                      <span className="limit-example-desc">{preset.description}</span>
                    </button>
                  ))}
                </div>
                {state.pathId === 'custom' && (
                  <>
                    <div className="form-group">
                      <label>x(t)</label>
                      <input
                        type="text"
                        value={state.customX}
                        onChange={(e) => handleStateChange('customX', e.target.value)}
                        placeholder="例如: cos(t)"
                      />
                    </div>
                    <div className="form-group">
                      <label>y(t)</label>
                      <input
                        type="text"
                        value={state.customY}
                        onChange={(e) => handleStateChange('customY', e.target.value)}
                        placeholder="例如: sin(t)"
                      />
                    </div>
                    <div className="form-group">
                      <label>t 范围</label>
                      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                        <input
                          type="number"
                          step="0.1"
                          value={state.customT0}
                          onChange={(e) =>
                            handleStateChange('customT0', parseNum(e.target.value, state.customT0))
                          }
                        />
                        <span>~</span>
                        <input
                          type="number"
                          step="0.1"
                          value={state.customT1}
                          onChange={(e) =>
                            handleStateChange('customT1', parseNum(e.target.value, state.customT1))
                          }
                        />
                      </div>
                    </div>
                  </>
                )}
                <div className="form-group">
                  <label>积分类型</label>
                  <select
                    value={state.integralKind}
                    onChange={(e) =>
                      handleStateChange('integralKind', e.target.value as IntegralKind)
                    }
                  >
                    <option value="second">第二类（对坐标）∫C P dx + Q dy</option>
                    <option value="first">第一类（对弧长）∫C |F| ds</option>
                  </select>
                </div>
              </div>
            )}

            {state.mode === 'greens' && (
              <div className="form-section">
                <div className="form-section-title">积分区域</div>
                <div className="form-group">
                  <label>区域类型</label>
                  <select
                    value={state.regionType}
                    onChange={(e) => handleStateChange('regionType', e.target.value as RegionType)}
                  >
                    <option value="circle">圆形</option>
                    <option value="rectangle">矩形</option>
                  </select>
                </div>
                {state.regionType === 'circle' ? (
                  <div className="form-group">
                    <label>半径</label>
                    <input
                      type="number"
                      step="0.1"
                      min="0.1"
                      value={state.regionRadius}
                      onChange={(e) =>
                        handleStateChange('regionRadius', parseNum(e.target.value, 1))
                      }
                    />
                  </div>
                ) : (
                  <>
                    <div className="form-group">
                      <label>x 范围</label>
                      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                        <input
                          type="number"
                          step="0.1"
                          value={state.regionXMin}
                          onChange={(e) =>
                            handleStateChange('regionXMin', parseNum(e.target.value, -1))
                          }
                        />
                        <span>~</span>
                        <input
                          type="number"
                          step="0.1"
                          value={state.regionXMax}
                          onChange={(e) =>
                            handleStateChange('regionXMax', parseNum(e.target.value, 1))
                          }
                        />
                      </div>
                    </div>
                    <div className="form-group">
                      <label>y 范围</label>
                      <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                        <input
                          type="number"
                          step="0.1"
                          value={state.regionYMin}
                          onChange={(e) =>
                            handleStateChange('regionYMin', parseNum(e.target.value, -1))
                          }
                        />
                        <span>~</span>
                        <input
                          type="number"
                          step="0.1"
                          value={state.regionYMax}
                          onChange={(e) =>
                            handleStateChange('regionYMax', parseNum(e.target.value, 1))
                          }
                        />
                      </div>
                    </div>
                  </>
                )}
              </div>
            )}

            {state.mode === 'field' && (
              <div className="form-section">
                <div className="form-section-title">流线</div>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={state.showStreamlines}
                    onChange={(e) => handleStateChange('showStreamlines', e.target.checked)}
                  />
                  显示流线
                </label>
                <div className="form-group">
                  <label>流线起点</label>
                  <input
                    type="text"
                    value={state.streamlineStartPoints}
                    onChange={(e) => handleStateChange('streamlineStartPoints', e.target.value)}
                    placeholder="[[1,0],[0,1]]"
                  />
                </div>
                <div className="form-group">
                  <label>流线时长</label>
                  <input
                    type="range"
                    min="0.5"
                    max="6"
                    step="0.5"
                    value={state.streamlineTimeSpan}
                    onChange={(e) =>
                      handleStateChange('streamlineTimeSpan', parseNum(e.target.value, 3))
                    }
                  />
                </div>
              </div>
            )}

            {state.mode === 'conservative' && (
              <div className="form-section">
                <div className="form-section-title">保守场</div>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={state.showContour}
                    onChange={(e) => handleStateChange('showContour', e.target.checked)}
                  />
                  显示势函数等值线
                </label>
                <label
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: '0.5rem',
                    cursor: 'pointer',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={state.showPathIndependence}
                    onChange={(e) => handleStateChange('showPathIndependence', e.target.checked)}
                  />
                  路径无关性对比
                </label>
              </div>
            )}

            {(state.mode === 'conservative' ||
              state.pathId === 'line_segment' ||
              state.pathId === 'parabola' ||
              state.pathId === 'polyline' ||
              state.pathId === 'detour') && (
              <div className="form-section">
                <div className="form-section-title">路径端点</div>
                <div className="form-group">
                  <label>起点 S</label>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <input
                      type="number"
                      step="0.5"
                      value={state.startPoint[0]}
                      onChange={(e) =>
                        handleStateChange('startPoint', [
                          parseNum(e.target.value, state.startPoint[0]),
                          state.startPoint[1],
                        ])
                      }
                    />
                    <input
                      type="number"
                      step="0.5"
                      value={state.startPoint[1]}
                      onChange={(e) =>
                        handleStateChange('startPoint', [
                          state.startPoint[0],
                          parseNum(e.target.value, state.startPoint[1]),
                        ])
                      }
                    />
                  </div>
                </div>
                <div className="form-group">
                  <label>终点 E</label>
                  <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                    <input
                      type="number"
                      step="0.5"
                      value={state.endPoint[0]}
                      onChange={(e) =>
                        handleStateChange('endPoint', [
                          parseNum(e.target.value, state.endPoint[0]),
                          state.endPoint[1],
                        ])
                      }
                    />
                    <input
                      type="number"
                      step="0.5"
                      value={state.endPoint[1]}
                      onChange={(e) =>
                        handleStateChange('endPoint', [
                          state.endPoint[0],
                          parseNum(e.target.value, state.endPoint[1]),
                        ])
                      }
                    />
                  </div>
                </div>
              </div>
            )}
          </ControlPanel>
        }
        visualization={
          <>
            {fieldError && (
              <div style={{ marginBottom: '1rem' }}>
                <ErrorState message={fieldError} />
              </div>
            )}
            {pathError && (
              <div style={{ marginBottom: '1rem' }}>
                <ErrorState message={pathError} />
              </div>
            )}
            {loading && !fieldData && <LoadingState text="正在计算向量场数据..." />}
            {!loading && !fieldData && !fieldError && (
              <div className="empty-state">
                <div className="empty-state-icon">🧭</div>
                <p>输入 P(x, y) 与 Q(x, y)，或点一个预设向量场开始探索。</p>
              </div>
            )}
            {fieldData && renderMainCard()}
          </>
        }
        infoPanels={renderInfoPanels()}
      />
    </div>
  )
}
