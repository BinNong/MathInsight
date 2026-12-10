import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { Annotations, DataTitle, Layout, PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import { useShareState } from '../lib/shareState'
import CollapsibleSection from '../components/CollapsibleSection'
import './ExperimentShared.css'
import { advancedApi, EigenData } from '../services/api'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import {
  AZURITE,
  CINNABAR,
  GAMBOGE,
  INK_2,
  INK_3,
  INDIGO,
  MALACHITE,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'

type Vec2 = [number, number]
type Mat2 = [Vec2, Vec2]

/** 判定实数的容差 */
const EPS = 1e-9

/** 特征值的分析结果：实部、虚部、代数重数、几何重数、实特征向量 */
interface EigenInfo {
  real: number
  imag: number
  isReal: boolean
  /** 单位特征向量（方向已归一化，首个非零分量为正）；复特征值没有实特征向量 */
  vector: Vec2 | null
  algebraic: number
  geometric: number
}

interface Preset {
  name: string
  m: Mat2
  v: Vec2
  desc: string
}

/**
 * 一条曲线的描述。只写本页真正用到的字段，避免 any。
 */
interface Trace {
  x?: number[]
  y?: number[]
  type?: 'scatter'
  mode?: 'lines' | 'markers'
  name?: string
  line?: { color?: string; width?: number; dash?: 'solid' | 'dot' | 'dash' }
  marker?: {
    color?: string
    size?: number
    symbol?: string
    line?: { color?: string; width?: number }
    opacity?: number | number[]
  }
  hoverinfo?: string
  hovertemplate?: string
  showlegend?: boolean
}

/**
 * 预设示例：除了常规情形，还必须包含反例与退化情形——
 * 复特征值（旋转矩阵，没有实特征向量）、不可对角化（Jordan 块）、
 * 重特征值、投影矩阵（特征值 0 与 1）。
 */
const PRESETS: Preset[] = [
  {
    name: '伸缩变换',
    m: [
      [2, 0],
      [0, 1],
    ],
    v: [1, 1],
    desc: '两个不同实特征值 2 与 1：两个方向各自伸缩，可对角化',
  },
  {
    name: '反射 + 伸缩',
    m: [
      [2, 1],
      [1, 2],
    ],
    v: [1, 1],
    desc: '对称矩阵：特征值 3 与 1，特征向量互相垂直',
  },
  {
    name: '剪切变换（Jordan 块）',
    m: [
      [1, 1],
      [0, 1],
    ],
    v: [1, 1],
    desc: '重根 λ = 1 却只有一个特征方向：不可对角化',
  },
  {
    name: '旋转 90°',
    m: [
      [0, -1],
      [1, 0],
    ],
    v: [1, 0],
    desc: '特征值 ±i：平面整体旋转，没有实特征向量',
  },
  {
    name: '旋转 45°',
    m: [
      [0.7071, -0.7071],
      [0.7071, 0.7071],
    ],
    v: [1, 0],
    desc: '仍是一对共轭复根：不是整 90° 也一样没有实特征向量',
  },
  {
    name: '投影矩阵',
    m: [
      [1, 0],
      [0, 0],
    ],
    v: [1, 1],
    desc: '特征值 1 与 0：把整个平面压到一条轴上',
  },
  {
    name: '重特征值 2I',
    m: [
      [2, 0],
      [0, 2],
    ],
    v: [1, 1],
    desc: 'λ = 2 二重但有两个独立特征向量：重特征值也可以对角化',
  },
  {
    name: '方向翻转',
    m: [
      [-1, 0],
      [0, 1],
    ],
    v: [1, 0],
    desc: 'λ = −1：特征向量被翻转 180°，方向变了但仍是特征向量',
  },
]

/** 特征多项式：λ² − (tr A)λ + det A = 0 */
function charPolyText(tr: number, det: number): string {
  const trText = fmt(tr, 4)
  const detText = fmt(det, 4)
  let text = 'λ²'
  // λ 的系数恒为 −tr A：tr 为正时写「− 4λ」，为负时写「+ 2λ」
  if (trText !== '0') {
    text += trText.startsWith('-') ? ` + ${trText.slice(1)}λ` : ` − ${trText}λ`
  }
  if (detText !== '0') {
    text += detText.startsWith('-') ? ` − ${detText.slice(1)}` : ` + ${detText}`
  }
  return text + ' = 0'
}

/**
 * 求实特征值 λ 对应的零空间基。
 *
 * 后端返回的特征向量只保留了各分量的绝对值（取模后丢掉了符号），
 * 直接拿来画方向会画错，所以这里在页面上按 (A − λI)v = 0 重新解一次。
 */
function nullSpaceFor(A: Mat2, lambda: number): Vec2[] {
  const [[a, b], [c, d]] = A
  const row1: Vec2 = [a - lambda, b]
  const row2: Vec2 = [c, d - lambda]
  const n1 = Math.hypot(row1[0], row1[1])
  const n2 = Math.hypot(row2[0], row2[1])

  // A − λI = 0：整个平面都是特征空间
  if (n1 < EPS && n2 < EPS) {
    return [
      [1, 0],
      [0, 1],
    ]
  }
  const row = n1 >= n2 ? row1 : row2
  let v: Vec2 = [row[1], -row[0]]
  const norm = Math.hypot(v[0], v[1])
  if (norm < EPS) return []
  v = [v[0] / norm, v[1] / norm]
  // 统一符号约定：第一个非零分量为正
  if (v[0] < -EPS || (Math.abs(v[0]) <= EPS && v[1] < 0)) {
    v = [-v[0], -v[1]]
  }
  return [v]
}

/** 由矩阵本身求出特征值、特征向量、重数与可对角化信息 */
function analyzeEigen(A: Mat2): EigenInfo[] {
  const [[a, b], [c, d]] = A
  const tr = a + d
  const det = a * d - b * c
  const disc = tr * tr - 4 * det

  // 一对共轭复根：实数域内没有特征向量
  if (disc < -EPS) {
    const re = tr / 2
    const im = Math.sqrt(-disc) / 2
    return [
      { real: re, imag: im, isReal: false, vector: null, algebraic: 1, geometric: 0 },
      { real: re, imag: -im, isReal: false, vector: null, algebraic: 1, geometric: 0 },
    ]
  }

  const root = Math.sqrt(Math.max(disc, 0))

  // 重根：几何重数由零空间维数决定
  if (root < EPS) {
    const lambda = tr / 2
    const basis = nullSpaceFor(A, lambda)
    return [
      {
        real: lambda,
        imag: 0,
        isReal: true,
        vector: basis[0] ?? null,
        algebraic: 2,
        geometric: basis.length,
      },
    ]
  }

  const lam1 = (tr + root) / 2
  const lam2 = (tr - root) / 2
  const basis1 = nullSpaceFor(A, lam1)
  const basis2 = nullSpaceFor(A, lam2)
  return [
    {
      real: lam1,
      imag: 0,
      isReal: true,
      vector: basis1[0] ?? null,
      algebraic: 1,
      geometric: basis1.length,
    },
    {
      real: lam2,
      imag: 0,
      isReal: true,
      vector: basis2[0] ?? null,
      algebraic: 1,
      geometric: basis2.length,
    },
  ]
}

/** 实数域内可对角化 ⟺ 代数重数之和 = 几何重数之和 */
function isDiagonalizable(infos: EigenInfo[]): boolean {
  if (infos.some((info) => !info.isReal)) return false
  const algebraic = infos.reduce((sum, info) => sum + info.algebraic, 0)
  const geometric = infos.reduce((sum, info) => sum + info.geometric, 0)
  return algebraic === geometric
}

/** 单位圆上若干点的像（展示线性变换的几何效果） */
function circlePoints(transform: (x: number, y: number) => Vec2) {
  const xs: number[] = []
  const ys: number[] = []
  for (let i = 0; i <= 120; i++) {
    const t = (i / 120) * 2 * Math.PI
    const [x, y] = transform(Math.cos(t), Math.sin(t))
    xs.push(x)
    ys.push(y)
  }
  return { xs, ys }
}

/** 变换动画一轮的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 6000

/** 特征方向在图上画出的长度 */
const EIGEN_LINE_LENGTH = 1.35

/** 分享链接里的数值先钳制到控件能承受的范围，避免坏链接把图撑爆 */
function clampShared(value: number): number {
  return Math.min(10, Math.max(-10, value))
}

export default function Eigenvalues() {
  // 分享状态：矩阵与观测向量编码进 URL，复制链接即可复现这张图
  const { initial: shared, publish: publishShare } = useShareState({
    a: 2,
    b: 1,
    c: 1,
    d: 2,
    vx: 1,
    vy: 1,
  })
  const [matrix, setMatrix] = useState<Mat2>([
    [clampShared(shared.a), clampShared(shared.b)],
    [clampShared(shared.c), clampShared(shared.d)],
  ])
  const [vector, setVector] = useState<Vec2>([clampShared(shared.vx), clampShared(shared.vy)])
  const [data, setData] = useState<EigenData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // 用户当前的缩放 / 平移视图
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      a: matrix[0][0],
      b: matrix[0][1],
      c: matrix[1][0],
      d: matrix[1][1],
      vx: vector[0],
      vy: vector[1],
    })
  }, [matrix, vector, publishShare])

  // 变换动画：进度 t 从 0（v）走到 1（Av）
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [animationSpeed, setAnimationSpeed] = useState(1)
  const progressRef = useRef(0)

  const matrixKey = matrix.map((row) => row.join(',')).join('|')

  const generate = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await advancedApi.eigenvalues({ matrix, vector })
      if (res.success) setData(res.data)
      else setError(res.error || '计算失败')
    } catch {
      setError('无法连接到服务器')
    } finally {
      setLoading(false)
    }
  }, [matrix, vector])

  useEffect(() => {
    generate()
  }, [generate])

  // 换矩阵相当于换题目：回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [matrixKey])

  // 动画：按时间推进进度 t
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

  // 数据更新时回到起点
  useEffect(() => {
    progressRef.current = 0
    setProgress(0)
    setIsPlaying(false)
  }, [data])

  const setM = (r: number, c: number, v: number) => {
    setMatrix(
      (prev) =>
        prev.map((row, i) =>
          i === r ? (row.map((x, j) => (j === c ? v : x)) as Vec2) : row
        ) as Mat2
    )
  }

  const togglePlay = () => {
    if (!data) return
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

  const handleRelayout = useCallback(
    (event: PlotRelayoutEvent) => {
      const next = readViewRange(event as unknown as Record<string, unknown>, viewRange)
      if (next === 'reset') setViewRange(null)
      else if (next) setViewRange(next)
    },
    [viewRange]
  )

  // 特征值、特征向量与可对角化信息（由矩阵本身算出，不写死）
  const eigenInfos = useMemo(() => analyzeEigen(matrix), [matrix])
  const realEigens = eigenInfos.filter((info) => info.isReal && info.vector)
  const complexEigens = eigenInfos.filter((info) => !info.isReal)
  const diagonalizable = isDiagonalizable(eigenInfos)
  const eigenCount = eigenInfos.reduce((sum, info) => sum + info.geometric, 0)

  // 向量 v 与它的像 Av：方向、伸缩、转角
  const vectorInfo = useMemo(() => {
    const v = (data?.vector ?? vector) as Vec2
    const av = (data?.transformed ?? null) as Vec2 | null
    const nv = Math.hypot(v[0], v[1])
    if (!av || nv < EPS) {
      return { v, av, nv, na: 0, ratio: null, angleDeg: null, isEigen: false }
    }
    const na = Math.hypot(av[0], av[1])
    const cross = v[0] * av[1] - v[1] * av[0]
    const dot = v[0] * av[0] + v[1] * av[1]
    const scale = Math.hypot(cross, dot) || 1
    return {
      v,
      av,
      nv,
      na,
      ratio: na / nv,
      angleDeg: (Math.atan2(cross, dot) * 180) / Math.PI,
      isEigen: na > EPS && Math.abs(cross) / scale < 1e-7,
    }
  }, [data, vector])

  // 动画中的向量：w(t) = (1 − t)v + t·Av
  const movingVector = useMemo<Vec2 | null>(() => {
    const { v, av } = vectorInfo
    if (!av) return null
    return [(1 - progress) * v[0] + progress * av[0], (1 - progress) * v[1] + progress * av[1]]
  }, [vectorInfo, progress])

  const plotData: Trace[] = []
  const annotations: Array<Partial<Annotations>> = []

  if (data) {
    const [[a, b], [c, d]] = matrix
    const unitCircle = circlePoints((x, y) => [x, y])
    const imageCircle = circlePoints((x, y) => [a * x + b * y, c * x + d * y])

    // 原单位圆（参照）
    plotData.push({
      x: unitCircle.xs,
      y: unitCircle.ys,
      type: 'scatter',
      mode: 'lines',
      name: '原单位圆',
      line: { color: INK_3, width: 1.5 },
      hoverinfo: 'skip',
      showlegend: false,
    })
    // 变换后的单位圆：椭圆
    plotData.push({
      x: imageCircle.xs,
      y: imageCircle.ys,
      type: 'scatter',
      mode: 'lines',
      name: '变换后的单位圆',
      line: { color: INDIGO, width: 2.25 },
      hoverinfo: 'skip',
      showlegend: false,
    })

    // 特征方向：每个实特征值一条
    realEigens.forEach((info, index) => {
      const u = info.vector as Vec2
      const color = index === 0 ? MALACHITE : GAMBOGE
      const L = EIGEN_LINE_LENGTH
      // 特征方向所在的直线
      plotData.push({
        x: [-L * u[0], L * u[0]],
        y: [-L * u[1], L * u[1]],
        type: 'scatter',
        mode: 'lines',
        name: `特征方向 λ = ${fmt(info.real, 4)}`,
        line: { color, width: 1.75, dash: 'dash' },
        hoverinfo: 'skip',
        showlegend: false,
      })
      // 单位特征向量与它的像 λu
      const image: Vec2 = [info.real * u[0], info.real * u[1]]
      plotData.push({
        x: [0, image[0]],
        y: [0, image[1]],
        type: 'scatter',
        mode: 'lines',
        name: `λv（λ = ${fmt(info.real, 4)}）`,
        line: { color, width: 2 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      plotData.push({
        x: [u[0]],
        y: [u[1]],
        type: 'scatter',
        mode: 'markers',
        name: '单位特征向量',
        marker: { color: 'rgba(0,0,0,0)', size: 9, symbol: 'circle', line: { color, width: 1.75 } },
        hovertemplate: `v = (%{x:.3f}, %{y:.3f})<extra>单位特征向量</extra>`,
        showlegend: false,
      })
      plotData.push({
        x: [image[0]],
        y: [image[1]],
        type: 'scatter',
        mode: 'markers',
        name: '特征向量的像 λv',
        marker: { color, size: 11, symbol: 'diamond', line: { color: '#ffffff', width: 1.5 } },
        hovertemplate: `λv = (%{x:.3f}, %{y:.3f})<extra>λ = ${fmt(info.real, 4)}</extra>`,
        showlegend: false,
      })

      const onImage = Math.abs(info.real) > 0.05
      const labelX = onImage ? image[0] : u[0]
      const labelY = onImage ? image[1] : u[1]
      annotations.push({
        ...labelStyle(color),
        x: labelX,
        y: labelY,
        xanchor: labelX >= 0 ? 'left' : 'right',
        yanchor: 'bottom',
        text: `λ${index + 1} = ${fmt(info.real, 4)}`,
      })
    })

    // 复特征值：图上直接说明没有实特征向量
    if (complexEigens.length > 0) {
      annotations.push({
        ...labelStyle(PURPLE),
        xref: 'paper',
        yref: 'paper',
        x: 0.5,
        y: 0.99,
        xanchor: 'center',
        yanchor: 'top',
        text: `λ = ${fmt(complexEigens[0].real, 4)} ± ${fmt(complexEigens[0].imag, 4)}i：没有实特征向量`,
      })
    }

    const { v, av, angleDeg } = vectorInfo

    // v 与 Av 之间的直线轨迹：动画中向量端点沿它滑动
    if (av) {
      plotData.push({
        x: [v[0], av[0]],
        y: [v[1], av[1]],
        type: 'scatter',
        mode: 'lines',
        name: 'v 到 Av 的轨迹',
        line: { color: INK_3, width: 1.5, dash: 'dot' },
        hoverinfo: 'skip',
        showlegend: false,
      })
    }

    // 原向量 v
    plotData.push({
      x: [0, v[0]],
      y: [0, v[1]],
      type: 'scatter',
      mode: 'lines',
      name: 'v',
      line: { color: PURPLE, width: 2.5 },
      hoverinfo: 'skip',
      showlegend: false,
    })
    plotData.push({
      x: [v[0]],
      y: [v[1]],
      type: 'scatter',
      mode: 'markers',
      name: 'v',
      marker: { color: PURPLE, size: 10, symbol: 'circle', line: { color: '#ffffff', width: 1.5 } },
      hovertemplate: `v = (%{x:.3f}, %{y:.3f})<extra>原向量</extra>`,
      showlegend: false,
    })
    annotations.push({
      ...labelStyle(PURPLE),
      x: v[0],
      y: v[1],
      xanchor: v[0] >= 0 ? 'left' : 'right',
      yanchor: 'bottom',
      text: `v = (${fmt(v[0], 3)}, ${fmt(v[1], 3)})`,
    })

    // 像向量 Av
    if (av) {
      plotData.push({
        x: [0, av[0]],
        y: [0, av[1]],
        type: 'scatter',
        mode: 'lines',
        name: 'Av',
        line: { color: AZURITE, width: 2.5 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      plotData.push({
        x: [av[0]],
        y: [av[1]],
        type: 'scatter',
        mode: 'markers',
        name: 'Av',
        marker: {
          color: AZURITE,
          size: 10,
          symbol: 'square',
          line: { color: '#ffffff', width: 1.5 },
        },
        hovertemplate: `Av = (%{x:.3f}, %{y:.3f})<extra>变换后的像</extra>`,
        showlegend: false,
      })
      annotations.push({
        ...labelStyle(AZURITE),
        x: av[0],
        y: av[1],
        xanchor: av[0] >= 0 ? 'left' : 'right',
        yanchor: 'top',
        text: `Av = (${fmt(av[0], 3)}, ${fmt(av[1], 3)})`,
      })

      // 转角弧：非特征向量被转走了多少
      if (angleDeg !== null && Math.abs(angleDeg) > 0.5) {
        const r = 0.45 * Math.min(vectorInfo.nv, vectorInfo.na)
        const a0 = Math.atan2(v[1], v[0])
        const step = (angleDeg * Math.PI) / 180
        const arcX: number[] = []
        const arcY: number[] = []
        for (let i = 0; i <= 48; i++) {
          const ang = a0 + (step * i) / 48
          arcX.push(r * Math.cos(ang))
          arcY.push(r * Math.sin(ang))
        }
        plotData.push({
          x: arcX,
          y: arcY,
          type: 'scatter',
          mode: 'lines',
          name: '转角',
          line: { color: INK_2, width: 1.5 },
          hoverinfo: 'skip',
          showlegend: false,
        })
        const mid = a0 + step / 2
        annotations.push({
          ...labelStyle(INK_2),
          x: 1.22 * r * Math.cos(mid),
          y: 1.22 * r * Math.sin(mid),
          text: `转过 ${fmt(angleDeg, 2)}°`,
        })
      }
    }

    // 动画：v(t) 与它走过的轨迹
    if (movingVector) {
      const trailX: number[] = []
      const trailY: number[] = []
      const trailOpacity: number[] = []
      const steps = 14
      for (let i = 0; i <= steps; i++) {
        const s = (i / steps) * progress
        trailX.push((1 - s) * v[0] + s * (av ? av[0] : v[0]))
        trailY.push((1 - s) * v[1] + s * (av ? av[1] : v[1]))
        trailOpacity.push(0.15 + 0.6 * (i / steps))
      }
      plotData.push({
        x: trailX,
        y: trailY,
        type: 'scatter',
        mode: 'markers',
        name: '动画轨迹',
        marker: { color: CINNABAR, size: 5, opacity: trailOpacity },
        hoverinfo: 'skip',
        showlegend: false,
      })
      plotData.push({
        x: [0, movingVector[0]],
        y: [0, movingVector[1]],
        type: 'scatter',
        mode: 'lines',
        name: 'w(t)',
        line: { color: CINNABAR, width: 3 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      plotData.push({
        x: [movingVector[0]],
        y: [movingVector[1]],
        type: 'scatter',
        mode: 'markers',
        name: 'w(t)',
        marker: {
          color: CINNABAR,
          size: 12,
          symbol: 'circle',
          line: { color: '#ffffff', width: 2 },
        },
        hovertemplate: `w(t) = (%{x:.3f}, %{y:.3f})<extra>当前向量</extra>`,
        showlegend: false,
      })
      annotations.push({
        ...labelStyle(CINNABAR, {
          showarrow: true,
          arrowhead: 0,
          arrowwidth: 1,
          arrowcolor: CINNABAR,
          ax: 0,
          ay: -32,
        }),
        x: movingVector[0],
        y: movingVector[1],
        text: `w(t) = (${fmt(movingVector[0], 3)}, ${fmt(movingVector[1], 3)})`,
      })
    }
  }

  // 默认视野：只框住 v、Av 与变换后的单位圆，不被数据范围撑开
  const defaultView = useMemo<ViewRange | null>(() => {
    if (!data) return null
    const [[a, b], [c, d]] = matrix
    const image = circlePoints((x, y) => [a * x + b * y, c * x + d * y])
    let radius = 1.2
    for (let i = 0; i < image.xs.length; i++) {
      radius = Math.max(radius, Math.hypot(image.xs[i], image.ys[i]))
    }
    const points: Vec2[] = [[0, 0]]
    if (data.vector) points.push(data.vector as Vec2)
    if (data.transformed) points.push(data.transformed as Vec2)
    let vectorRadius = 1.2
    for (const [x, y] of points) vectorRadius = Math.max(vectorRadius, Math.hypot(x, y))
    // 椭圆最多撑到向量范围的 2.2 倍，避免大矩阵把视野拉飞
    const half = Math.max(vectorRadius, Math.min(radius, vectorRadius * 2.2)) * 1.12
    return {
      x: [-half, half] as [number, number],
      y: [-half, half] as [number, number],
    }
  }, [data, matrix])

  const layout: Partial<Layout> = data
    ? {
        // uirevision：重新取数时保留用户的缩放与平移，换矩阵时才重新自动定标
        uirevision: 'eigen-' + matrixKey,
        xaxis: axisWithView(
          {
            title: 'x' as unknown as Partial<DataTitle>,
            zeroline: true,
            showspikes: false,
            scaleanchor: 'y' as const,
            scaleratio: 1,
            constrain: 'domain' as const,
          },
          viewRange?.x ?? defaultView?.x
        ),
        yaxis: axisWithView(
          { title: 'y' as unknown as Partial<DataTitle>, zeroline: true, showspikes: false },
          viewRange?.y ?? defaultView?.y
        ),
        showlegend: false,
        hovermode: 'closest',
        dragmode: 'pan',
        margin: { t: 24, r: 28, b: 48, l: 56 },
        annotations,
      }
    : {}

  // 实时读数：把「Av = λv」写成当前矩阵与当前向量的具体数值
  const renderReadout = () => {
    if (!data) return null
    const tr = data.trace
    const det = data.determinant
    const disc = tr * tr - 4 * det
    const { v, av, ratio, angleDeg, isEigen } = vectorInfo

    const discText = disc > EPS ? '两个不同实根' : disc < -EPS ? '一对共轭复根' : '重根'
    const discCls = disc > EPS ? 'ok' : disc < -EPS ? 'bad' : ''

    const realInfos = eigenInfos.filter((info) => info.isReal)
    const complexInfos = eigenInfos.filter((info) => !info.isReal)

    let lambdaText1: string
    let lambdaText2: string
    let vectorText1: string
    let vectorText2: string
    if (realInfos.length >= 2) {
      lambdaText1 = `λ₁ = ${fmt(realInfos[0].real, 4)}`
      lambdaText2 = `λ₂ = ${fmt(realInfos[1].real, 4)}`
      vectorText1 = `v₁ = (${fmt(realInfos[0].vector?.[0] ?? 0, 3)}, ${fmt(
        realInfos[0].vector?.[1] ?? 0,
        3
      )})`
      vectorText2 = `v₂ = (${fmt(realInfos[1].vector?.[0] ?? 0, 3)}, ${fmt(
        realInfos[1].vector?.[1] ?? 0,
        3
      )})`
    } else if (realInfos.length === 1) {
      lambdaText1 = `λ = ${fmt(realInfos[0].real, 4)}（二重）`
      lambdaText2 = `几何重数 = ${realInfos[0].geometric}`
      vectorText1 = `v = (${fmt(realInfos[0].vector?.[0] ?? 0, 3)}, ${fmt(
        realInfos[0].vector?.[1] ?? 0,
        3
      )})`
      vectorText2 = '代数重数 = 2'
    } else {
      lambdaText1 = `λ = ${fmt(complexInfos[0]?.real ?? 0, 4)} + ${fmt(
        complexInfos[0]?.imag ?? 0,
        4
      )}i`
      lambdaText2 = `λ = ${fmt(complexInfos[1]?.real ?? 0, 4)} − ${fmt(
        complexInfos[1]?.imag ?? 0,
        4
      )}i`
      vectorText1 = '没有实特征向量'
      vectorText2 = '几何重数 = 0'
    }

    const rows: Array<{
      side: string
      cells: Array<{ text: string; cls?: string }>
    }> = [
      {
        side: '矩阵 A',
        cells: [
          {
            text: `A = (${fmt(matrix[0][0], 3)}, ${fmt(matrix[0][1], 3)}; ${fmt(
              matrix[1][0],
              3
            )}, ${fmt(matrix[1][1], 3)})`,
          },
          { text: `det A = ${fmt(det, 4)}` },
          { text: `tr A = ${fmt(tr, 4)}` },
        ],
      },
      {
        side: '特征多项式',
        cells: [
          { text: charPolyText(tr, det) },
          { text: `Δ = ${fmt(disc, 4)}` },
          { text: discText, cls: discCls },
        ],
      },
      {
        side: '特征值',
        cells: [
          { text: lambdaText1 },
          { text: lambdaText2 },
          {
            text: `${eigenCount} 个实特征向量`,
            cls: eigenCount > 0 ? 'ok' : 'bad',
          },
        ],
      },
      {
        side: '特征向量',
        cells: [
          { text: vectorText1 },
          { text: vectorText2 },
          {
            text: diagonalizable ? '可对角化' : '不可对角化',
            cls: diagonalizable ? 'ok' : 'bad',
          },
        ],
      },
      {
        side: '向量 v',
        cells: [
          { text: `v = (${fmt(v[0], 3)}, ${fmt(v[1], 3)})` },
          { text: av ? `Av = (${fmt(av[0], 3)}, ${fmt(av[1], 3)})` : 'Av 不可用' },
          { text: isEigen ? 'v 是特征向量' : 'v 不是特征向量', cls: isEigen ? 'ok' : 'bad' },
        ],
      },
      {
        side: `t = ${fmt(progress, 2)}`,
        cells: [
          {
            text: movingVector
              ? `w(t) = (${fmt(movingVector[0], 3)}, ${fmt(movingVector[1], 3)})`
              : '—',
          },
          { text: angleDeg === null ? '转角 —' : `转角 ${fmt(angleDeg, 2)}°` },
          { text: ratio === null ? '伸缩 —' : `伸缩 ${fmt(ratio, 3)} 倍` },
        ],
      },
    ]

    return (
      <div className="viz-readout" aria-label="特征值与特征向量的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">特征值与特征向量</span>
          <span className="viz-readout-formula">Av = λv ⟺ det(A − λI) = 0</span>
        </div>
        {rows.map((row) => (
          <Fragment key={row.side}>
            <span className="viz-readout-side">{row.side}</span>
            {row.cells.map((cell, index) => (
              <span key={index} className={'viz-readout-cell ' + (cell.cls ?? '')}>
                {cell.text}
              </span>
            ))}
          </Fragment>
        ))}
      </div>
    )
  }

  const activePreset = PRESETS.find(
    (preset) =>
      preset.m[0][0] === matrix[0][0] &&
      preset.m[0][1] === matrix[0][1] &&
      preset.m[1][0] === matrix[1][0] &&
      preset.m[1][1] === matrix[1][1]
  )

  const diagReason = diagonalizable
    ? realEigens.length >= 2
      ? '两个不同的实特征值必然线性无关，因此可以找到一组特征向量基。'
      : '特征值虽重，但特征空间是整个平面（A = λI），同样可以找到一组基。'
    : complexEigens.length > 0
      ? '特征值是一对共轭复数，实数域内没有非零特征向量，所以不能对角化。'
      : '特征值是重根而特征方向只有一个（A 是 Jordan 块），特征向量凑不成一组基。'

  return (
    <div className="experiment-page">
      <PageHeader
        title="线性代数 · 特征值与特征向量"
        backTo="/subject/linear-algebra"
        backLabel="返回线性代数"
      />
      <p className="experiment-lead">
        大多数向量在矩阵变换下会改变方向，但特征向量只被拉伸或压缩：Av = λv。播放下面的动画，看向量
        v 从起点一路走到它的像 Av；虚线是特征方向，
        菱形是特征向量被变换后的位置。也可以预设里的反例看看条件不成立时会怎样。
      </p>

      <VisualizationWorkspace
        visualizationTitle="特征值几何"
        controls={
          <ControlPanel
            title="矩阵与向量"
            subtitle="调整 2×2 矩阵，观察特征方向"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!data}
                >
                  {isPlaying ? '暂停' : '播放变换动画'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={!data}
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
                  <label>变换进度 t</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={!data}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <h4 className="form-section-title">预设</h4>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    className={
                      'limit-example-chip ' +
                      (activePreset && activePreset.name === preset.name ? 'active' : '')
                    }
                    onClick={() => {
                      setMatrix(preset.m)
                      setVector(preset.v)
                    }}
                  >
                    <span className="limit-example-name">{preset.name}</span>
                    <span className="limit-example-desc">{preset.desc}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="form-section">
              <h4 className="form-section-title">矩阵 A</h4>
              <div className="matrix-input-grid">
                {[0, 1].map((r) =>
                  [0, 1].map((c) => (
                    <input
                      key={`${r}-${c}`}
                      type="number"
                      step="0.1"
                      value={matrix[r][c]}
                      aria-label={`矩阵第${r + 1}行第${c + 1}列`}
                      data-tip="矩阵 A 的元素。改它会改变整个平面的变形方式，特征值和特征向量也随之变化"
                      onChange={(e) => setM(r, c, Number(e.target.value))}
                    />
                  ))
                )}
              </div>
            </div>

            <div className="form-section">
              <h4 className="form-section-title">测试向量 v = (x, y)</h4>
              <div className="matrix-input-grid two-col">
                <input
                  type="number"
                  step="0.1"
                  value={vector[0]}
                  aria-label="向量 x"
                  data-tip="测试向量 v 的 x 分量。让 v 与 Av 共线，就找到了特征向量"
                  onChange={(e) => setVector([Number(e.target.value), vector[1]])}
                />
                <input
                  type="number"
                  step="0.1"
                  value={vector[1]}
                  aria-label="向量 y"
                  data-tip="测试向量 v 的 y 分量。让 v 与 Av 共线，就找到了特征向量"
                  onChange={(e) => setVector([vector[0], Number(e.target.value)])}
                />
              </div>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {error && <ErrorState message={error} />}
            {loading && !data && <LoadingState text="正在分析矩阵..." />}
            {data && (
              <VisualizationCard
                title="空间变换与特征方向"
                subtitle="虚线是特征向量方向，菱形是特征向量被变换后的位置；红色箭头是动画中的向量"
                loading={loading}
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={plotData as unknown as PlotParams['data']}
                      layout={layout}
                      config={{ responsive: true, scrollZoom: true }}
                      onRelayout={handleRelayout}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                </div>
              </VisualizationCard>
            )}
            {!data && !loading && !error && (
              <div className="empty-state">
                <div className="empty-state-icon">📐</div>
                <p>正在准备矩阵分析，请稍候或调整参数</p>
              </div>
            )}
          </>
        }
        infoPanels={
          data ? (
            <>
              <CollapsibleSection title="特征值与可对角化" defaultExpanded>
                <div className="info-grid">
                  <div className="info-item">
                    <span>特征多项式</span>
                    <span>{charPolyText(data.trace, data.determinant)}</span>
                  </div>
                  <div className="info-item">
                    <span>行列式 det A</span>
                    <span>{fmt(data.determinant, 4)}</span>
                  </div>
                  <div className="info-item">
                    <span>迹 tr A</span>
                    <span>{fmt(data.trace, 4)}</span>
                  </div>
                  <div className="info-item">
                    <span>判别式 Δ</span>
                    <span>{fmt(data.trace * data.trace - 4 * data.determinant, 4)}</span>
                  </div>
                  {eigenInfos.map((info, index) => (
                    <div className="info-item" key={index}>
                      <span>{info.isReal ? `λ${index + 1}` : `λ${index + 1}（复）`}</span>
                      <span>
                        {fmt(info.real, 4)}
                        {Math.abs(info.imag) > EPS ? ` + ${fmt(info.imag, 4)}i` : ''}
                        {info.isReal && info.vector
                          ? `，v = (${fmt(info.vector[0], 3)}, ${fmt(info.vector[1], 3)})`
                          : ''}
                      </span>
                    </div>
                  ))}
                  <div className="info-item">
                    <span>实特征向量个数</span>
                    <span>{eigenCount}</span>
                  </div>
                  <div className="info-item">
                    <span>可对角化</span>
                    <span>{diagonalizable ? '是' : '否'}</span>
                  </div>
                </div>
                <p className="viz-note">{diagReason}</p>
              </CollapsibleSection>

              <CollapsibleSection title="你的向量" defaultExpanded>
                <div className="info-grid">
                  <div className="info-item">
                    <span>v</span>
                    <span>
                      ({fmt(vectorInfo.v[0], 3)}, {fmt(vectorInfo.v[1], 3)})
                    </span>
                  </div>
                  <div className="info-item">
                    <span>Av</span>
                    <span>
                      {vectorInfo.av
                        ? `(${fmt(vectorInfo.av[0], 3)}, ${fmt(vectorInfo.av[1], 3)})`
                        : '不可用'}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>长度比 |Av| / |v|</span>
                    <span>{vectorInfo.ratio === null ? '—' : fmt(vectorInfo.ratio, 4)}</span>
                  </div>
                  <div className="info-item">
                    <span>转角</span>
                    <span>
                      {vectorInfo.angleDeg === null ? '—' : `${fmt(vectorInfo.angleDeg, 2)}°`}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>是否为特征向量</span>
                    <span>{vectorInfo.isEigen ? '是 ✓' : '否'}</span>
                  </div>
                </div>
                {vectorInfo.isEigen ? (
                  <p className="viz-note">
                    v 与 Av 共线（转角 0° 或 180°），说明 v
                    是特征向量：变换只改变它的长度，不改变它所在的直线。
                  </p>
                ) : (
                  <p className="viz-note">
                    v 与 Av 不共线（转角 {fmt(vectorInfo.angleDeg ?? 0, 2)}°），v
                    被转走了，所以它不是特征向量。 把 v 调到某条虚线方向上，就能看到方向不再改变。
                  </p>
                )}
              </CollapsibleSection>

              <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
                <p>
                  <span style={{ color: PURPLE }}>●</span> 原向量 v
                  <br />
                  <span style={{ color: AZURITE }}>■</span> 变换后的像 Av
                  <br />
                  <span style={{ color: CINNABAR }}>●</span> 动画中的向量 w(t) = (1−t)v + t·Av
                  <br />
                  <span style={{ color: INDIGO }}>◯</span> 变换后的单位圆（椭圆）：面积是原来的 |det
                  A| 倍
                  <br />
                  <span style={{ color: MALACHITE }}>┄</span> 特征方向 1（虚线）
                  <br />
                  <span style={{ color: GAMBOGE }}>┄</span> 特征方向 2（虚线）
                  <br />
                  <span style={{ color: MALACHITE }}>◆</span> 特征向量的像 λv（菱形）
                  <br />
                  <span style={{ color: INK_2 }}>◜</span> 转角弧：v 被转过的角度
                </p>
              </CollapsibleSection>
            </>
          ) : null
        }
      />
    </div>
  )
}
