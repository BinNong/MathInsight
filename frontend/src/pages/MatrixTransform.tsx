import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import { linearAlgebraApi, MatrixTransformData, EigenValue } from '../services/api'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import { useShareState } from '../lib/shareState'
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
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'

/**
 * 一条曲线的描述。只写本页真正用到的字段，避免 any。
 */
interface Trace {
  x?: Array<number | null>
  y?: Array<number | null>
  type?: 'scatter'
  mode?: 'lines' | 'markers' | 'lines+markers'
  name?: string
  line?: { color?: string; width?: number; dash?: string }
  marker?: { color?: string; size?: number }
  fill?: 'toself'
  fillcolor?: string
  opacity?: number
  hoverinfo?: string
  hovertemplate?: string
  showlegend?: boolean
  meta?: string
}

/** 图上标注：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

/** 坐标轴配置：标题、零线、尖刺与视口范围 */
interface AxisSpec {
  title: string
  zeroline: boolean
  showspikes: boolean
  scaleanchor?: string
  scaleratio?: number
  autorange: boolean
  range?: [number, number]
}

/** 本页的图表布局：字段名与 plotly 的 layout 对齐 */
interface PlotLayout {
  uirevision: string
  xaxis: AxisSpec
  yaxis: AxisSpec
  showlegend: boolean
  hovermode: string
  dragmode: string
  editable: boolean
  autosize: boolean
  annotations: Annotation[]
  margin: { t: number; r: number; b: number; l: number }
}

interface MatrixValues {
  a: number
  b: number
  c: number
  d: number
}

/** 预设矩阵：附带一句说明，让人一眼看出它代表哪一类变换 */
interface PresetExample {
  key: string
  label: string
  description: string
  matrix: MatrixValues
}

const PRESET_GROUPS: Array<{ title: string; items: PresetExample[] }> = [
  {
    title: '基本伸缩',
    items: [
      {
        key: 'identity',
        label: '单位矩阵',
        description: 'A = I：什么都不变，det A = 1',
        matrix: { a: 1, b: 0, c: 0, d: 1 },
      },
      {
        key: 'scale_2',
        label: '缩放 2 倍',
        description: '两个方向同时放大 2 倍，det A = 4：面积变 4 倍',
        matrix: { a: 2, b: 0, c: 0, d: 2 },
      },
      {
        key: 'stretch_x',
        label: 'X 轴拉伸',
        description: '只沿 x 方向拉长，det A = 2',
        matrix: { a: 2, b: 0, c: 0, d: 1 },
      },
      {
        key: 'stretch_y',
        label: 'Y 轴拉伸',
        description: '只沿 y 方向拉长，det A = 2',
        matrix: { a: 1, b: 0, c: 0, d: 2 },
      },
      {
        key: 'scale_nonuniform',
        label: '非均匀缩放',
        description: 'x 放大 2 倍、y 缩小一半，det A = 1：面积不变，形状却变了',
        matrix: { a: 2, b: 0, c: 0, d: 0.5 },
      },
    ],
  },
  {
    title: '剪切与旋转',
    items: [
      {
        key: 'shear_x',
        label: 'X 方向剪切',
        description: '横向错动，det A = 1：面积不变，直线仍是直线',
        matrix: { a: 1, b: 1, c: 0, d: 1 },
      },
      {
        key: 'shear_y',
        label: 'Y 方向剪切',
        description: '纵向错动，det A = 1',
        matrix: { a: 1, b: 0, c: 1, d: 1 },
      },
      {
        key: 'rotate_30',
        label: '旋转 30°',
        description: 'det A = 1：纯旋转，特征值是复数，没有实特征向量',
        matrix: {
          a: Math.cos(Math.PI / 6),
          b: -Math.sin(Math.PI / 6),
          c: Math.sin(Math.PI / 6),
          d: Math.cos(Math.PI / 6),
        },
      },
      {
        key: 'rotate_45',
        label: '旋转 45°',
        description: 'det A = 1：圆转过去还是圆，但每个方向都被挪动了',
        matrix: {
          a: Math.cos(Math.PI / 4),
          b: -Math.sin(Math.PI / 4),
          c: Math.sin(Math.PI / 4),
          d: Math.cos(Math.PI / 4),
        },
      },
    ],
  },
  {
    title: '反例与退化',
    items: [
      {
        key: 'reflect_x',
        label: '反射（X 轴）',
        description: 'det A = −1 < 0：定向被翻转，但面积倍数仍是 1',
        matrix: { a: 1, b: 0, c: 0, d: -1 },
      },
      {
        key: 'swap_axes',
        label: '交换两轴',
        description: 'det A = −1：行列互换，定向翻转',
        matrix: { a: 0, b: 1, c: 1, d: 0 },
      },
      {
        key: 'shear_flip',
        label: '剪切 + 翻转',
        description: 'det A = −1：既错动又翻转，面积仍然不变',
        matrix: { a: 1, b: 1, c: 0, d: -1 },
      },
      {
        key: 'rotate_90',
        label: '旋转 90°',
        description: 'det A = 1：纯旋转，特征值 ±i，实特征向量不存在',
        matrix: { a: 0, b: -1, c: 1, d: 0 },
      },
      {
        key: 'rank1_line',
        label: '压成一条直线',
        description: 'det A = 0：整个平面被压到直线 y = x 上，A 不可逆',
        matrix: { a: 1, b: 1, c: 1, d: 1 },
      },
      {
        key: 'projection',
        label: '投影到 X 轴',
        description: 'det A = 0：投影，y 分量被丢掉，退化成一条线',
        matrix: { a: 1, b: 0, c: 0, d: 0 },
      },
    ],
  },
]

/** 从单位矩阵 I 过渡到目标矩阵 A 的一轮时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 3600

/** 单位圆上的采样点数（含首尾重合点） */
const CIRCLE_POINTS = 121

/** 特征向量射线画出的长度 */
const EIGEN_RAY_LENGTH = 1.8

/** 判定为零的阈值 */
const ZERO_TOLERANCE = 1e-12

/** 十六进制色值转成带透明度的 rgba，填充块用得上 */
function withAlpha(hex: string, alpha: number): string {
  const r = parseInt(hex.slice(1, 3), 16)
  const g = parseInt(hex.slice(3, 5), 16)
  const b = parseInt(hex.slice(5, 7), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

/** 2×2 矩阵的行列式 */
function determinantOf(m: MatrixValues): number {
  return m.a * m.d - m.b * m.c
}

/** 单位矩阵与目标矩阵之间的线性插值：A(t) = (1 − t)I + tA */
function interpolateMatrix(target: MatrixValues, t: number): MatrixValues {
  return {
    a: 1 - t + t * target.a,
    b: t * target.b,
    c: t * target.c,
    d: 1 - t + t * target.d,
  }
}

/** 原坐标系下的单位圆 */
function unitCirclePoints(): { x: number[]; y: number[] } {
  const x: number[] = []
  const y: number[] = []
  for (let i = 0; i < CIRCLE_POINTS; i++) {
    const theta = (i / (CIRCLE_POINTS - 1)) * 2 * Math.PI
    x.push(Math.cos(theta))
    y.push(Math.sin(theta))
  }
  return { x, y }
}

/**
 * 把网格线段按矩阵变换后压平成一条 trace 的坐标数组。
 * 用 null 断开相邻线段，省掉成百上千条独立 trace。
 */
function flattenGrid(
  xLines: number[][],
  yLines: number[][],
  m: MatrixValues | null
): { x: (number | null)[]; y: (number | null)[] } {
  const xs: (number | null)[] = []
  const ys: (number | null)[] = []
  for (let i = 0; i < xLines.length; i++) {
    const xsLine = xLines[i] ?? []
    const ysLine = yLines[i] ?? []
    for (let j = 0; j < xsLine.length; j++) {
      const px = xsLine[j]
      const py = ysLine[j] ?? 0
      if (m) {
        xs.push(m.a * px + m.b * py)
        ys.push(m.c * px + m.d * py)
      } else {
        xs.push(px)
        ys.push(py)
      }
    }
    xs.push(null)
    ys.push(null)
  }
  return { x: xs, y: ys }
}

/** 特征值是否为实数：虚部为 0 即实数 */
function isRealEigenValue(ev: EigenValue): boolean {
  return typeof ev === 'number' ? true : Math.abs(ev.im) <= 1e-9
}

/** 取特征值的实部：后端对实特征值可能给数字，也可能给虚部为 0 的 {re, im} */
function realPartOf(ev: EigenValue): number {
  return typeof ev === 'number' ? ev : ev.re
}

/** 特征值显示：实数直接写，复数写成 a ± bi */
function formatEigenValue(ev: EigenValue): string {
  if (typeof ev === 'number') return fmt(ev, 4)
  if (Math.abs(ev.im) <= 1e-9) return fmt(ev.re, 4)
  const sign = ev.im >= 0 ? '+' : '−'
  return `${fmt(ev.re, 4)} ${sign} ${fmt(Math.abs(ev.im), 4)}i`
}

/**
 * 把后端给的特征向量整理成互不重复的方向。
 * 后端可能对同一方向重复给出（重根），也可能给出零向量，这里一并过滤。
 */
function distinctDirections(
  eigenvectors: Array<{ lambda: number; v: number[] }> | undefined
): Array<{ lambda: number; v: [number, number] }> {
  const result: Array<{ lambda: number; v: [number, number] }> = []
  for (const ev of eigenvectors ?? []) {
    const vx = ev.v?.[0] ?? 0
    const vy = ev.v?.[1] ?? 0
    const norm = Math.hypot(vx, vy)
    if (!Number.isFinite(norm) || norm < 1e-9) continue
    const ux = vx / norm
    const uy = vy / norm
    const duplicated = result.some((item) => Math.abs(item.v[0] * ux + item.v[1] * uy) > 0.999)
    if (!duplicated) result.push({ lambda: ev.lambda, v: [ux, uy] })
  }
  return result
}

export default function MatrixTransform() {
  // 分享状态：矩阵四个元素与两个显示开关编码进 URL，复制链接即可复现这张图。
  // 数值先钳制到控件能承受的范围，坏链接不会把图撑爆。
  const { initial: shared, publish: publishShare } = useShareState({
    a: 1,
    b: 0,
    c: 0,
    d: 1,
    ev: true,
    det: true,
  })
  const sharedMatrix: MatrixValues = {
    a: Math.min(10, Math.max(-10, shared.a)),
    b: Math.min(10, Math.max(-10, shared.b)),
    c: Math.min(10, Math.max(-10, shared.c)),
    d: Math.min(10, Math.max(-10, shared.d)),
  }
  const sharedIsIdentity =
    sharedMatrix.a === 1 && sharedMatrix.b === 0 && sharedMatrix.c === 0 && sharedMatrix.d === 1
  const [matrix, setMatrix] = useState<MatrixValues>(sharedMatrix)
  const [showEigenvectors, setShowEigenvectors] = useState(shared.ev)
  const [showDeterminant, setShowDeterminant] = useState(shared.det)
  const [data, setData] = useState<MatrixTransformData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 矩阵来自链接时不属于任何预设，与手动改矩阵后的行为保持一致
  const [activePreset, setActivePreset] = useState<string>(sharedIsIdentity ? 'identity' : '')

  // 过渡动画：t 从 0（单位矩阵）走到 1（目标矩阵）
  const [progress, setProgress] = useState(1)
  const progressRef = useRef(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)

  // 用户当前的缩放 / 平移视图：重渲染与重新取数都保留它
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      a: matrix.a,
      b: matrix.b,
      c: matrix.c,
      d: matrix.d,
      ev: showEigenvectors,
      det: showDeterminant,
    })
  }, [matrix, showEigenvectors, showDeterminant, publishShare])

  const fetchData = useCallback(
    async (values: MatrixValues) => {
      setLoading(true)
      setError(null)
      try {
        const response = await linearAlgebraApi.matrixTransform({
          matrix: [values.a, values.b, values.c, values.d],
          show_eigenvectors: showEigenvectors,
          show_determinant: showDeterminant,
        })
        if (response.success) {
          setData(response.data)
        } else {
          setError(response.error || '计算失败')
        }
      } catch {
        setError('无法连接到服务器')
      } finally {
        setLoading(false)
      }
    },
    [showEigenvectors, showDeterminant]
  )

  // 初始加载 / 换矩阵时重新取数
  useEffect(() => {
    fetchData(matrix)
  }, [fetchData, matrix, showEigenvectors, showDeterminant])

  // 换矩阵时回到自动定标（新的目标形状需要重新取景）
  useEffect(() => {
    setViewRange(null)
  }, [matrix])

  // 变形动画：按时间推进 t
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
    if (!data) return
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }

  const seek = (value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }

  const resetToIdentity = () => {
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }

  const handleMatrixChange = (field: keyof MatrixValues, value: number) => {
    setActivePreset('')
    setMatrix((prev) => ({ ...prev, [field]: value }))
  }

  const applyPreset = (preset: PresetExample) => {
    setActivePreset(preset.key)
    setMatrix(preset.matrix)
  }

  const formatNumber = (n: number): string => {
    if (Math.abs(n) < 0.001 && n !== 0) return n.toExponential(2)
    return n.toFixed(2)
  }

  /** 当前正在显示的矩阵：A(t) = (1 − t)I + tA */
  const currentMatrix = useMemo(() => interpolateMatrix(matrix, progress), [matrix, progress])

  const detTarget = useMemo(() => determinantOf(matrix), [matrix])
  const detCurrent = useMemo(() => determinantOf(currentMatrix), [currentMatrix])

  const directions = useMemo(() => distinctDirections(data?.eigenvectors), [data?.eigenvectors])

  /**
   * 默认视野：只框住单位圆与它的像，别被整片网格撑开。
   * 以「起点圆 + 目标椭圆」取包围盒，保证动画全程都在画面里。
   */
  const defaultView = useMemo(() => {
    if (!data) return null
    const xs: number[] = []
    const ys: number[] = []
    const circle = unitCirclePoints()
    circle.x.forEach((x, i) => {
      xs.push(x)
      ys.push(circle.y[i])
    })
    const targetCircle = data.unit_circle
    if (targetCircle) {
      targetCircle.x.forEach((x, i) => {
        xs.push(x)
        ys.push(targetCircle.y[i])
      })
    }
    if (xs.length === 0) return null
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    const cx = (minX + maxX) / 2
    const cy = (minY + maxY) / 2
    const half = Math.max((maxX - minX) / 2, (maxY - minY) / 2, 2) * 1.12
    return {
      x: [cx - half, cx + half] as [number, number],
      y: [cy - half, cy + half] as [number, number],
    }
  }, [data])

  /** 图上的数据：网格、单位圆、基向量、特征方向 */
  const plotData = useMemo<Trace[]>(() => {
    if (!data) return []
    const plots: Trace[] = []
    const circle = unitCirclePoints()
    const grid = data.unit_grid
    const current = currentMatrix

    // 原始网格（变换前的底图）
    if (grid) {
      const srcH = flattenGrid(grid.x_horizontal, grid.y_horizontal, null)
      const srcV = flattenGrid(grid.x_vertical, grid.y_vertical, null)
      plots.push({
        x: srcH.x,
        y: srcH.y,
        type: 'scatter',
        mode: 'lines',
        name: '原始网格',
        line: { color: INK_3, width: 0.8, dash: 'dot' },
        opacity: 0.35,
        hoverinfo: 'skip',
        showlegend: false,
      })
      plots.push({
        x: srcV.x,
        y: srcV.y,
        type: 'scatter',
        mode: 'lines',
        name: '原始网格',
        line: { color: INK_3, width: 0.8, dash: 'dot' },
        opacity: 0.35,
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 变换后的网格：横向网格线平行于 Ae₁，纵向平行于 Ae₂
    if (grid) {
      const curH = flattenGrid(grid.x_horizontal, grid.y_horizontal, current)
      const curV = flattenGrid(grid.x_vertical, grid.y_vertical, current)
      plots.push({
        x: curH.x,
        y: curH.y,
        type: 'scatter',
        mode: 'lines',
        name: '变换后的网格（∥ Ae₁）',
        line: { color: INDIGO, width: 1.1 },
        opacity: 0.55,
        hoverinfo: 'skip',
        showlegend: false,
      })
      plots.push({
        x: curV.x,
        y: curV.y,
        type: 'scatter',
        mode: 'lines',
        name: '变换后的网格（∥ Ae₂）',
        line: { color: MALACHITE, width: 1.1 },
        opacity: 0.55,
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 原始单位圆（对比的一侧：之前）
    plots.push({
      x: circle.x,
      y: circle.y,
      type: 'scatter',
      mode: 'lines',
      fill: 'toself',
      fillcolor: withAlpha(PURPLE, 0.06),
      line: { color: PURPLE, width: 1.8, dash: 'dot' },
      name: '原始单位圆',
      hoverinfo: 'skip',
      showlegend: false,
    })

    // 当前状态下的椭圆（主对象）
    const currentCircleX = circle.x.map((x, i) => current.a * x + current.b * circle.y[i])
    const currentCircleY = circle.x.map((x, i) => current.c * x + current.d * circle.y[i])
    plots.push({
      x: currentCircleX,
      y: currentCircleY,
      type: 'scatter',
      mode: 'lines',
      fill: 'toself',
      fillcolor: withAlpha(CINNABAR, 0.1),
      line: { color: CINNABAR, width: 2.6 },
      name: '变换后的像',
      hovertemplate: 't = %{meta}<br>x = %{x:.2f}<br>y = %{y:.2f}<extra></extra>',
      meta: fmt(progress, 2),
      showlegend: false,
    })

    // 目标矩阵的终态轮廓（对比的另一侧：之后）
    if (progress < 0.99 && data.unit_circle) {
      plots.push({
        x: data.unit_circle.x,
        y: data.unit_circle.y,
        type: 'scatter',
        mode: 'lines',
        line: { color: AZURITE, width: 1.6, dash: 'dot' },
        name: '目标 A 的像',
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 基向量的像：e₁ → (a, c)，e₂ → (b, d)
    plots.push({
      x: [0, current.a],
      y: [0, current.c],
      type: 'scatter',
      mode: 'lines+markers',
      line: { color: INDIGO, width: 3 },
      marker: { size: 7, color: INDIGO },
      name: 'Ae₁',
      hoverinfo: 'skip',
      showlegend: false,
    })
    plots.push({
      x: [0, current.b],
      y: [0, current.d],
      type: 'scatter',
      mode: 'lines+markers',
      line: { color: MALACHITE, width: 3 },
      marker: { size: 7, color: MALACHITE },
      name: 'Ae₂',
      hoverinfo: 'skip',
      showlegend: false,
    })

    // 特征方向：A 的不变量方向
    if (showEigenvectors) {
      directions.forEach((dir) => {
        plots.push({
          x: [-dir.v[0] * EIGEN_RAY_LENGTH, dir.v[0] * EIGEN_RAY_LENGTH],
          y: [-dir.v[1] * EIGEN_RAY_LENGTH, dir.v[1] * EIGEN_RAY_LENGTH],
          type: 'scatter',
          mode: 'lines',
          line: { color: GAMBOGE, width: 2, dash: 'dash' },
          name: '特征方向',
          hoverinfo: 'skip',
          showlegend: false,
        })
      })
    }

    return plots
  }, [data, currentMatrix, directions, progress, showEigenvectors])

  /** 图上标注：把 det A、特征值、基向量坐标写成具体数值 */
  const annotations = useMemo<Annotation[]>(() => {
    if (!data) return []
    const list: Annotation[] = []

    if (showDeterminant) {
      const flips = detTarget < -ZERO_TOLERANCE
      const degenerate = Math.abs(detTarget) <= ZERO_TOLERANCE
      const detText = degenerate
        ? 'det A = 0'
        : 'det A = ' + fmt(detTarget, 4) + ' → 面积 ×' + fmt(Math.abs(detTarget), 4)
      list.push({
        ...labelStyle(INK),
        xref: 'paper',
        yref: 'paper',
        x: 0.995,
        y: 0.985,
        xanchor: 'right',
        yanchor: 'top',
        text: degenerate
          ? detText + '：平面被压扁，A 不可逆'
          : detText + (flips ? '（定向翻转）' : ''),
      })
    }

    // 左上角：当前正在显示的插值矩阵
    list.push({
      ...labelStyle(INK_2),
      xref: 'paper',
      yref: 'paper',
      x: 0.005,
      y: 0.985,
      xanchor: 'left',
      yanchor: 'top',
      text:
        'A(t) = [[' +
        fmt(currentMatrix.a) +
        ', ' +
        fmt(currentMatrix.b) +
        '], [' +
        fmt(currentMatrix.c) +
        ', ' +
        fmt(currentMatrix.d) +
        ']]',
    })

    // 基向量端点：写出坐标
    list.push({
      ...labelStyle(INDIGO),
      x: currentMatrix.a,
      y: currentMatrix.c,
      xanchor: 'center',
      yanchor: 'bottom',
      text: 'Ae₁ = (' + fmt(currentMatrix.a) + ', ' + fmt(currentMatrix.c) + ')',
    })
    list.push({
      ...labelStyle(MALACHITE),
      x: currentMatrix.b,
      y: currentMatrix.d,
      xanchor: 'center',
      yanchor: 'bottom',
      text: 'Ae₂ = (' + fmt(currentMatrix.b) + ', ' + fmt(currentMatrix.d) + ')',
    })

    // 特征方向：写出对应的特征值
    if (showEigenvectors) {
      directions.forEach((dir, index) => {
        list.push({
          ...labelStyle(GAMBOGE),
          x: dir.v[0] * EIGEN_RAY_LENGTH,
          y: dir.v[1] * EIGEN_RAY_LENGTH,
          xanchor: 'center',
          yanchor: 'bottom',
          text: 'λ' + (index + 1) + ' = ' + fmt(dir.lambda, 4),
        })
      })
    }

    return list
  }, [data, detTarget, currentMatrix, directions, showDeterminant, showEigenvectors])

  const layout: Partial<PlotLayout> = data
    ? {
        // uirevision：动画与重新取数时保留用户自己的缩放
        uirevision: 'matrix-' + [matrix.a, matrix.b, matrix.c, matrix.d].join('_'),
        xaxis: axisWithView(
          { title: 'x', zeroline: true, showspikes: false, scaleanchor: 'y', scaleratio: 1 },
          viewRange?.x ?? defaultView?.x
        ),
        yaxis: axisWithView(
          { title: 'y', zeroline: true, showspikes: false },
          viewRange?.y ?? defaultView?.y
        ),
        showlegend: false,
        hovermode: 'closest',
        dragmode: 'pan',
        editable: true,
        autosize: true,
        annotations,
        margin: { t: 24, r: 24, b: 48, l: 56 },
      }
    : {}

  /** 目标矩阵 A 的性质：判定全部来自数据，不写死 */
  const targetFacts = useMemo(() => {
    const eigenvalues = data?.eigenvalues ?? []
    const det = detTarget
    const degenerate = Math.abs(det) <= ZERO_TOLERANCE
    const flips = det < -ZERO_TOLERANCE
    const allReal = eigenvalues.length > 0 && eigenvalues.every(isRealEigenValue)
    const distinct =
      allReal && eigenvalues.length === 2
        ? Math.abs(realPartOf(eigenvalues[0]) - realPartOf(eigenvalues[1])) > 1e-9
        : false
    const directionCount = directions.length

    let diagonalizable: string
    if (!allReal) {
      diagonalizable = '否（特征值为共轭复数，实数域上无法对角化）'
    } else if (distinct) {
      diagonalizable = '是（两个不同的实特征值）'
    } else if (directionCount >= 2) {
      diagonalizable = '是（两个线性无关的特征向量）'
    } else if (directionCount === 1) {
      diagonalizable = '否（重根，只有一个特征方向）'
    } else if (showEigenvectors) {
      diagonalizable = '否（未找到数值稳定的特征方向）'
    } else {
      diagonalizable = '待定（特征值重复，需要特征向量才能判断）'
    }

    return {
      eigenvalues,
      degenerate,
      flips,
      allReal,
      distinct,
      directionCount,
      diagonalizable,
      realVectorText: !allReal
        ? '无实特征向量（λ 为共轭复数）'
        : directionCount > 0
          ? '有，实特征方向 ' + directionCount + ' 条'
          : showEigenvectors
            ? '未找到数值稳定的实特征方向'
            : '存在（方向显示已关闭）',
    }
  }, [data?.eigenvalues, detTarget, directions.length, showEigenvectors])

  const activePresetExample = useMemo(
    () =>
      PRESET_GROUPS.flatMap((group) => group.items).find((preset) => preset.key === activePreset) ??
      null,
    [activePreset]
  )

  /** 读数条：把定义里的条件写成当前状态的具体数值 */
  const renderReadout = () => {
    if (!data) return null
    const facts = targetFacts
    const detNow = detCurrent
    const areaNow = Math.abs(detNow)
    const detText = Math.abs(detTarget) <= ZERO_TOLERANCE ? '0' : fmt(detTarget, 4)
    const areaText = Math.abs(detTarget) <= ZERO_TOLERANCE ? '0' : fmt(Math.abs(detTarget), 4)

    return (
      <div className="viz-readout" aria-label="矩阵变换的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">矩阵读数</span>
          <span className="viz-readout-formula">
            A(t) = (1 − t)·I + t·A，t = {fmt(progress, 2)}
          </span>
        </div>
        <span className="viz-readout-side">目标 A</span>
        <span className="viz-readout-cell">
          a = <b>{fmt(matrix.a)}</b>，b = <b>{fmt(matrix.b)}</b>
        </span>
        <span className="viz-readout-cell">
          c = <b>{fmt(matrix.c)}</b>，d = <b>{fmt(matrix.d)}</b>
        </span>
        <span className="viz-readout-cell">
          det A = <b>{detText}</b>
        </span>

        <span className="viz-readout-side">当前 A(t)</span>
        <span className="viz-readout-cell">
          t = <b>{fmt(progress, 3)}</b>
        </span>
        <span className="viz-readout-cell">
          det A(t) = <b>{fmt(detNow, 4)}</b>
        </span>
        <span className="viz-readout-cell">
          当前面积 ×<b>{fmt(areaNow, 4)}</b>
        </span>

        <span className="viz-readout-side">定向与可逆</span>
        <span
          className={'viz-readout-cell ' + (facts.degenerate ? 'bad' : facts.flips ? 'bad' : 'ok')}
        >
          {facts.degenerate
            ? 'det A = 0：退化，没有定向可言'
            : facts.flips
              ? 'det A < 0：定向翻转'
              : 'det A > 0：保持定向'}
        </span>
        <span className={'viz-readout-cell ' + (facts.degenerate ? 'bad' : 'ok')}>
          {facts.degenerate ? 'A 不可逆：没有逆变换' : 'A 可逆：存在逆变换'}
        </span>
        <span className="viz-readout-cell">
          目标面积 ×<b>{areaText}</b>（|det A|）
        </span>

        <span className="viz-readout-side">特征值</span>
        <span className="viz-readout-cell">
          λ₁ = <b>{formatEigenValue(facts.eigenvalues[0] ?? 0)}</b>
        </span>
        <span className="viz-readout-cell">
          λ₂ = <b>{formatEigenValue(facts.eigenvalues[1] ?? 0)}</b>
        </span>
        <span className={'viz-readout-cell ' + (facts.allReal ? 'ok' : 'bad')}>
          {facts.realVectorText}
        </span>
      </div>
    )
  }

  const cardSubtitle = useMemo(() => {
    const flips = detTarget < -ZERO_TOLERANCE
    const degenerate = Math.abs(detTarget) <= ZERO_TOLERANCE
    const detText = degenerate ? '0' : fmt(detTarget, 4)
    const preset = activePresetExample ? activePresetExample.description + '；' : ''
    return (
      preset +
      'det A = ' +
      detText +
      (degenerate
        ? '：变换退化，平面被压成一条线'
        : '：面积缩放 ' +
          fmt(Math.abs(detTarget), 3) +
          ' 倍，' +
          (flips ? '定向翻转' : '保持定向')) +
      '。拖动进度滑块看 A(t) 从 I 连续变到 A'
    )
  }, [detTarget, activePresetExample])

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/linear-algebra"
        backLabel="返回线性代数"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '线性代数', path: '/subject/linear-algebra' },
          { label: '2×2 矩阵变换可视化' },
        ]}
        title="2×2 矩阵变换可视化"
      />

      <VisualizationWorkspace
        visualizationTitle="2×2 矩阵变换可视化"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="输入矩阵 [[a, b], [c, d]]"
            footer={
              <div>
                <div className="slider-container" style={{ marginBottom: 'var(--space-2)' }}>
                  <button
                    className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                    onClick={togglePlay}
                    disabled={!data}
                  >
                    {isPlaying ? '暂停' : '播放变形'}
                  </button>
                  <button
                    className="btn btn-secondary btn-sm"
                    onClick={resetToIdentity}
                    disabled={!data}
                  >
                    回到 I
                  </button>
                  <span
                    style={{
                      fontSize: '0.75rem',
                      color: 'var(--text-muted)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    速度
                  </span>
                  <input
                    type="range"
                    min="0.5"
                    max="3"
                    step="0.5"
                    value={speed}
                    onChange={(e) => setSpeed(parseFloat(e.target.value))}
                    style={{ flex: 1, minWidth: '70px' }}
                  />
                  <span className="slider-value">{speed}×</span>
                </div>
                <div className="slider-container">
                  <span
                    style={{
                      fontSize: '0.75rem',
                      color: 'var(--text-muted)',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    过渡进度 t
                  </span>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={!data}
                    style={{ flex: 1, minWidth: '90px' }}
                  />
                  <span className="slider-value">{fmt(progress, 2)}</span>
                </div>
              </div>
            }
          >
            <div className="form-section">
              <div className="form-row" style={{ gridTemplateColumns: '1fr 1fr' }}>
                <div>
                  <label
                    className="form-label"
                    data-tip="矩阵第一列第一个数：原来 (1, 0) 的基向量被送到的新位置的 x 坐标"
                  >
                    a
                  </label>
                  <input
                    className="form-input"
                    type="number"
                    step="0.1"
                    value={matrix.a}
                    onChange={(e) => handleMatrixChange('a', parseFloat(e.target.value) || 0)}
                  />
                </div>
                <div>
                  <label
                    className="form-label"
                    data-tip="矩阵第一列第二个数：原来 (1, 0) 的基向量被送到的新位置的 y 坐标"
                  >
                    b
                  </label>
                  <input
                    className="form-input"
                    type="number"
                    step="0.1"
                    value={matrix.b}
                    onChange={(e) => handleMatrixChange('b', parseFloat(e.target.value) || 0)}
                  />
                </div>
                <div>
                  <label
                    className="form-label"
                    data-tip="矩阵第二列第一个数：原来 (0, 1) 的基向量被送到的新位置的 x 坐标"
                  >
                    c
                  </label>
                  <input
                    className="form-input"
                    type="number"
                    step="0.1"
                    value={matrix.c}
                    onChange={(e) => handleMatrixChange('c', parseFloat(e.target.value) || 0)}
                  />
                </div>
                <div>
                  <label
                    className="form-label"
                    data-tip="矩阵第二列第二个数：原来 (0, 1) 的基向量被送到的新位置的 y 坐标"
                  >
                    d
                  </label>
                  <input
                    className="form-input"
                    type="number"
                    step="0.1"
                    value={matrix.d}
                    onChange={(e) => handleMatrixChange('d', parseFloat(e.target.value) || 0)}
                  />
                </div>
              </div>
            </div>

            <div className="form-section">
              <div className="slider-container">
                <span>a</span>
                <input
                  type="range"
                  min="-3"
                  max="3"
                  step="0.1"
                  data-tip="拖动改变 a：原来 (1, 0) 的基向量被送到的新位置的 x 坐标"
                  value={matrix.a}
                  onChange={(e) => handleMatrixChange('a', parseFloat(e.target.value))}
                />
                <span className="slider-value">{formatNumber(matrix.a)}</span>
              </div>
              <div className="slider-container">
                <span>b</span>
                <input
                  type="range"
                  min="-3"
                  max="3"
                  step="0.1"
                  data-tip="拖动改变 b：原来 (1, 0) 的基向量被送到的新位置的 y 坐标"
                  value={matrix.b}
                  onChange={(e) => handleMatrixChange('b', parseFloat(e.target.value))}
                />
                <span className="slider-value">{formatNumber(matrix.b)}</span>
              </div>
              <div className="slider-container">
                <span>c</span>
                <input
                  type="range"
                  min="-3"
                  max="3"
                  step="0.1"
                  data-tip="拖动改变 c：原来 (0, 1) 的基向量被送到的新位置的 x 坐标"
                  value={matrix.c}
                  onChange={(e) => handleMatrixChange('c', parseFloat(e.target.value))}
                />
                <span className="slider-value">{formatNumber(matrix.c)}</span>
              </div>
              <div className="slider-container">
                <span>d</span>
                <input
                  type="range"
                  min="-3"
                  max="3"
                  step="0.1"
                  data-tip="拖动改变 d：原来 (0, 1) 的基向量被送到的新位置的 y 坐标"
                  value={matrix.d}
                  onChange={(e) => handleMatrixChange('d', parseFloat(e.target.value))}
                />
                <span className="slider-value">{formatNumber(matrix.d)}</span>
              </div>
            </div>

            <div className="form-section">
              <h4 className="form-section-title">预设矩阵</h4>
              {PRESET_GROUPS.map((group) => (
                <div key={group.title} style={{ marginBottom: 'var(--space-3)' }}>
                  <div
                    style={{
                      fontSize: '0.75rem',
                      color: 'var(--text-muted)',
                      marginBottom: 'var(--space-1)',
                    }}
                  >
                    {group.title}
                  </div>
                  <div className="preset-group">
                    {group.items.map((preset) => (
                      <button
                        key={preset.key}
                        className={'preset-chip ' + (activePreset === preset.key ? 'active' : '')}
                        onClick={() => applyPreset(preset)}
                        title={preset.description}
                      >
                        {preset.label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
              {activePresetExample && (
                <p className="form-helper">{activePresetExample.description}</p>
              )}
            </div>

            <div className="form-section">
              <h4 className="form-section-title">显示选项</h4>
              <label className="form-label" data-tip="显示变换后方向不变的那些向量（特征向量）">
                <input
                  type="checkbox"
                  checked={showEigenvectors}
                  onChange={(e) => setShowEigenvectors(e.target.checked)}
                />
                特征向量
              </label>
              <label className="form-label" data-tip="显示行列式：面积被放大或缩小的倍数">
                <input
                  type="checkbox"
                  checked={showDeterminant}
                  onChange={(e) => setShowDeterminant(e.target.checked)}
                />
                行列式信息
              </label>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {error && <ErrorState message={error} />}
            {loading && !data && <LoadingState text="正在计算可视化数据..." />}
            {data && (
              <VisualizationCard
                title="2×2 矩阵变换可视化"
                subtitle={cardSubtitle}
                loading={loading}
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
            )}
            {!data && !loading && (
              <div className="empty-state">
                <div className="empty-state-icon">🔢</div>
                <p>输入矩阵参数或选择预设，开始探索线性变换</p>
              </div>
            )}
          </>
        }
        infoPanels={
          data ? (
            <>
              {showDeterminant && (
                <CollapsibleSection
                  title="行列式信息"
                  defaultExpanded={true}
                  variant={targetFacts.degenerate ? 'warning' : 'success'}
                >
                  <div className="info-grid">
                    <div className="info-item">
                      <span>det A</span>
                      <span>{fmt(detTarget, 6)}</span>
                    </div>
                    <div className="info-item">
                      <span>面积缩放倍数</span>
                      <span>
                        {targetFacts.degenerate ? '0' : '×' + fmt(Math.abs(detTarget), 4)}
                      </span>
                    </div>
                    <div className="info-item">
                      <span>定向</span>
                      <span>
                        {targetFacts.degenerate
                          ? '退化，无定向'
                          : targetFacts.flips
                            ? '翻转（det A < 0）'
                            : '保持（det A > 0）'}
                      </span>
                    </div>
                    <div className="info-item">
                      <span>可逆性</span>
                      <span>{targetFacts.degenerate ? '不可逆' : '可逆'}</span>
                    </div>
                    {data.determinant && (
                      <div className="info-item">
                        <span>解释</span>
                        <span>{data.determinant.interpretation}</span>
                      </div>
                    )}
                  </div>
                  {targetFacts.degenerate && (
                    <p className="viz-note">
                      det A = 0：矩阵把整个平面压到一条直线上（这里压到 y = x），
                      信息被丢掉了，逆变换不存在。面积缩放倍数是 0。
                    </p>
                  )}
                  {targetFacts.flips && (
                    <p className="viz-note">
                      det A &lt; 0：定向被翻转了——原来逆时针走的顺序变成顺时针。 但面积的倍数仍然是
                      |det A|，翻转不改变面积。
                    </p>
                  )}
                </CollapsibleSection>
              )}

              <CollapsibleSection title="特征值与特征向量" defaultExpanded={true}>
                <div className="info-grid">
                  <div className="info-item">
                    <span>λ₁</span>
                    <span>{formatEigenValue(targetFacts.eigenvalues[0] ?? 0)}</span>
                  </div>
                  <div className="info-item">
                    <span>λ₂</span>
                    <span>{formatEigenValue(targetFacts.eigenvalues[1] ?? 0)}</span>
                  </div>
                  <div className="info-item">
                    <span>实特征向量</span>
                    <span>{targetFacts.realVectorText}</span>
                  </div>
                  <div className="info-item">
                    <span>可对角化</span>
                    <span>{targetFacts.diagonalizable}</span>
                  </div>
                </div>
                {directions.length > 0 ? (
                  <div className="info-grid" style={{ marginTop: 'var(--space-2)' }}>
                    {directions.map((dir, index) => (
                      <div key={index} className="info-item">
                        <span>
                          λ{index + 1} = {fmt(dir.lambda, 4)} 对应的方向
                        </span>
                        <span>
                          v = ({fmt(dir.v[0])}, {fmt(dir.v[1])})
                        </span>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="viz-note">
                    {targetFacts.allReal
                      ? '特征向量显示已关闭，或没有数值上稳定的特征方向。'
                      : 'λ₁ 与 λ₂ 是一对共轭复数，特征向量不再是实向量——纯旋转把所有方向都转走了，没有哪个方向保持不变。'}
                  </p>
                )}
              </CollapsibleSection>

              <CollapsibleSection title="图上是什么" defaultExpanded={true} variant="success">
                <p>
                  <span style={{ color: PURPLE }}>◯</span> 原始单位圆（变换前，面积为 1）
                  <br />
                  <span style={{ color: CINNABAR }}>◯</span> 当前 A(t) 的像：主对象，随 t 变化
                  <br />
                  <span style={{ color: AZURITE }}>◯</span> 目标 A 的终态轮廓（动画的终点）
                  <br />
                  <span style={{ color: INDIGO }}>—</span> Ae₁ 与平行于它的网格线
                  <br />
                  <span style={{ color: MALACHITE }}>—</span> Ae₂ 与平行于它的网格线
                  <br />
                  <span style={{ color: GAMBOGE }}>--</span> 特征方向：A 下保持不变的方向
                  <br />
                  <span style={{ color: INK_3 }}>···</span> 变换前的原网格（底图）
                </p>
              </CollapsibleSection>

              <CollapsibleSection title="线性变换与行列式（严格版）" defaultExpanded={true}>
                <div className="info-grid">
                  <div className="info-item">
                    <span>线性变换</span>
                    <span>T(x, y) = (ax + by, cx + dy)</span>
                  </div>
                  <div className="info-item">
                    <span>基向量的像</span>
                    <span>
                      Ae₁ = ({fmt(matrix.a)}, {fmt(matrix.c)})，Ae₂ = ({fmt(matrix.b)},{' '}
                      {fmt(matrix.d)})
                    </span>
                  </div>
                  <div className="info-item">
                    <span>行列式</span>
                    <span>det A = ad − bc</span>
                  </div>
                  <div className="info-item">
                    <span>面积公式</span>
                    <span>面积(T(S)) = |det A| · 面积(S)</span>
                  </div>
                </div>
                <p className="viz-note">
                  det A = 0 时 T 把平面压成一条线或一个点，A 不可逆； det A &lt; 0 时 T
                  翻转定向，但面积的倍数仍是 |det A|。
                </p>
              </CollapsibleSection>
            </>
          ) : null
        }
      />
    </div>
  )
}
