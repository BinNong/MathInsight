import { useLayoutEffect, useRef } from 'react'
import './SpecimenFigure.css'
import { SPECIMENS_FOUNDATION } from './specimens/foundation'
import { SPECIMENS_LINEAR_ALGEBRA } from './specimens/linearAlgebra'
import { SPECIMENS_PROBABILITY } from './specimens/probability'
import { SPECIMENS_CALCULUS_EXTRA } from './specimens/calculusExtra'

/**
 * 数学标本
 *
 * 每个模块一枚小图，画的不是图标，而是这个模块里真实的数学对象：
 * ε-δ 带、切线、黎曼矩形、泰勒多项式、被矩阵剪切的网格……
 * 静止时是一幅墨线小图；指针悬停（或键盘聚焦）时按真实的数学规律动起来。
 *
 * 每枚标本由两部分组成：
 * - render()：静态图形
 * - animate(svg, t)：把图形推进到参数 t ∈ [0,1] 对应的状态
 *
 * 动画只在一张卡片被悬停时运行，离开即复位；系统开启"减少动态效果"时不运行。
 */

import {
  PX,
  TAU,
  arrow,
  axis,
  clamp01,
  curve,
  fx,
  fy,
  lerp,
  n1,
  set,
  type Frame,
  type Specimen,
} from './specimenKit'

/* ---------- ε-δ 极限：误差带越收越紧 ---------- */
const LIMIT: Frame = { x0: -2.4, x1: 2.4, y0: -0.45, y1: 1.75 }
const limF = (x: number) => 0.25 * x * x
const LIM_X0 = 1.55
const LIM_L = limF(LIM_X0)

const limit: Specimen = {
  render: () => (
    <>
      <line className="sp-rule" x1={PX.l} y1={fy(0, LIMIT)} x2={PX.r} y2={fy(0, LIMIT)} />
      <rect
        data-eps
        className="sp-band"
        x={PX.l}
        y={fy(LIM_L + 0.42, LIMIT)}
        width={PX.r - PX.l}
        height={fy(LIM_L - 0.42, LIMIT) - fy(LIM_L + 0.42, LIMIT)}
      />
      <rect
        data-delta
        className="sp-band sp-band-ink"
        x={fx(LIM_X0 - 0.62, LIMIT)}
        y={PX.t}
        width={fx(LIM_X0 + 0.62, LIMIT) - fx(LIM_X0 - 0.62, LIMIT)}
        height={PX.b - PX.t}
      />
      <path className="sp-ink" d={curve(limF, LIMIT)} />
      <line
        data-eps-top
        className="sp-accent sp-dash"
        x1={PX.l}
        x2={PX.r}
        y1={fy(LIM_L + 0.42, LIMIT)}
        y2={fy(LIM_L + 0.42, LIMIT)}
      />
      <line
        data-eps-bottom
        className="sp-accent sp-dash"
        x1={PX.l}
        x2={PX.r}
        y1={fy(LIM_L - 0.42, LIMIT)}
        y2={fy(LIM_L - 0.42, LIMIT)}
      />
      <circle className="sp-accent-fill" cx={fx(LIM_X0, LIMIT)} cy={fy(LIM_L, LIMIT)} r={2.6} />
    </>
  ),
  animate: (svg, t) => {
    const eps = lerp(0.42, 0.16, t)
    const delta = lerp(0.62, 0.24, t)
    set(svg.querySelector('[data-eps]'), {
      y: fy(LIM_L + eps, LIMIT),
      height: fy(LIM_L - eps, LIMIT) - fy(LIM_L + eps, LIMIT),
    })
    set(svg.querySelector('[data-eps-top]'), {
      y1: fy(LIM_L + eps, LIMIT),
      y2: fy(LIM_L + eps, LIMIT),
    })
    set(svg.querySelector('[data-eps-bottom]'), {
      y1: fy(LIM_L - eps, LIMIT),
      y2: fy(LIM_L - eps, LIMIT),
    })
    set(svg.querySelector('[data-delta]'), {
      x: fx(LIM_X0 - delta, LIMIT),
      width: fx(LIM_X0 + delta, LIMIT) - fx(LIM_X0 - delta, LIMIT),
    })
  },
}

/* ---------- 导数：切线跟着动点转 ---------- */
const DERIV: Frame = { x0: 0, x1: TAU, y0: -1.35, y1: 1.35 }
const derivTangent = (x0: number) => {
  const y0 = Math.sin(x0)
  const m = Math.cos(x0)
  const span = 1.15
  return {
    x1: fx(x0 - span, DERIV),
    y1: fy(y0 - m * span, DERIV),
    x2: fx(x0 + span, DERIV),
    y2: fy(y0 + m * span, DERIV),
    cx: fx(x0, DERIV),
    cy: fy(y0, DERIV),
  }
}

const derivative: Specimen = {
  render: () => {
    const g = derivTangent(1.1)
    return (
      <>
        <line className="sp-rule" x1={PX.l} y1={fy(0, DERIV)} x2={PX.r} y2={fy(0, DERIV)} />
        <path className="sp-ink" d={curve(Math.sin, DERIV)} />
        <line data-tangent className="sp-accent" {...g} />
        <circle data-point className="sp-accent-fill" cx={g.cx} cy={g.cy} r={2.8} />
      </>
    )
  },
  animate: (svg, t) => {
    const g = derivTangent(lerp(1.1, 4.9, t))
    set(svg.querySelector('[data-tangent]'), g)
    set(svg.querySelector('[data-point]'), { cx: g.cx, cy: g.cy })
  },
}

/* ---------- 黎曼积分：矩形越分越细 ---------- */
const INTEG: Frame = { x0: 0.3, x1: 5.9, y0: 0, y1: 2.1 }
const intF = (x: number) => 1 + 0.55 * Math.sin(1.25 * x) + 0.08 * x

function riemannRects(count: number, cls: string) {
  const a = INTEG.x0
  const h = (INTEG.x1 - a) / count
  return Array.from({ length: count }, (_, i) => {
    const top = intF(a + (i + 0.5) * h)
    return (
      <rect
        key={`${cls}${i}`}
        className={cls}
        x={fx(a + i * h, INTEG)}
        y={fy(top, INTEG)}
        width={fx(a + h, INTEG) - fx(a, INTEG)}
        height={fy(0, INTEG) - fy(top, INTEG)}
        rx={1.5}
      />
    )
  })
}

const integration: Specimen = {
  render: () => (
    <>
      <g data-coarse>{riemannRects(5, 'sp-rect')}</g>
      <g data-fine style={{ opacity: 0 }}>
        {riemannRects(22, 'sp-rect')}
      </g>
      <path className="sp-ink" d={curve(intF, INTEG)} />
      <line className="sp-rule" x1={PX.l} y1={fy(0, INTEG)} x2={PX.r} y2={fy(0, INTEG)} />
    </>
  ),
  animate: (svg, t) => {
    const coarse = svg.querySelector<SVGGElement>('[data-coarse]')
    const fine = svg.querySelector<SVGGElement>('[data-fine]')
    if (coarse) coarse.style.opacity = String(1 - clamp01(t * 2))
    if (fine) fine.style.opacity = String(clamp01(t * 2 - 1))
  },
}

/* ---------- 泰勒级数：多项式一阶阶醒来 ---------- */
const TAYLOR: Frame = { x0: -5.6, x1: 5.6, y0: -1.9, y1: 1.9 }
const t3 = (x: number) => x - (x * x * x) / 6
const t5 = (x: number) => t3(x) + x ** 5 / 120
const t7 = (x: number) => t5(x) - x ** 7 / 5040

const taylor: Specimen = {
  mode: 'once',
  // 静止时只画出一阶近似，其余各阶在悬停时逐阶补上
  rest: 0,
  render: () => (
    <>
      {axis(TAYLOR)}
      <path className="sp-ink" d={curve(Math.sin, TAYLOR, 64)} />
      <path className="sp-faint" d={curve((x) => x, TAYLOR)} />
      <path
        data-order="1"
        className="sp-accent sp-thin"
        style={{ opacity: 0 }}
        d={curve(t3, TAYLOR, 64)}
      />
      <path
        data-order="2"
        className="sp-accent sp-thin"
        style={{ opacity: 0 }}
        d={curve(t5, TAYLOR, 64)}
      />
      <path data-order="3" className="sp-accent" style={{ opacity: 0 }} d={curve(t7, TAYLOR, 64)} />
    </>
  ),
  animate: (svg, t) => {
    for (let k = 1; k <= 3; k++) {
      const el = svg.querySelector<SVGPathElement>(`[data-order="${k}"]`)
      if (el) el.style.opacity = String(clamp01(t * 3.4 - (k - 1)))
    }
  },
}

/* ---------- 多元函数：梯度垂直于等高线 ---------- */
const MULTI = { cx: 80, cy: 46, rx: 27, ry: 17 }
const multiAt = (phi: number) => {
  const { cx, cy, rx, ry } = MULTI
  const x = cx + rx * Math.cos(phi)
  const y = cy + ry * Math.sin(phi)
  const gx = Math.cos(phi) / rx
  const gy = Math.sin(phi) / ry
  const len = Math.hypot(gx, gy)
  return arrow(x, y, x + (gx / len) * 17, y + (gy / len) * 17, 3.6)
}

const multivariate: Specimen = {
  render: () => (
    <>
      <ellipse className="sp-faint" cx={MULTI.cx} cy={MULTI.cy} rx={40} ry={25} />
      <ellipse className="sp-ink sp-thin" cx={MULTI.cx} cy={MULTI.cy} rx={MULTI.rx} ry={MULTI.ry} />
      <ellipse className="sp-faint" cx={MULTI.cx} cy={MULTI.cy} rx={13} ry={8} />
      <path data-grad className="sp-accent" d={multiAt(-0.7)} />
      <circle
        data-point
        className="sp-accent-fill"
        cx={MULTI.cx + MULTI.rx * Math.cos(-0.7)}
        cy={MULTI.cy + MULTI.ry * Math.sin(-0.7)}
        r={2.4}
      />
    </>
  ),
  animate: (svg, t) => {
    const phi = lerp(-0.7, 2.2, t)
    set(svg.querySelector('[data-grad]'), { d: multiAt(phi) })
    set(svg.querySelector('[data-point]'), {
      cx: MULTI.cx + MULTI.rx * Math.cos(phi),
      cy: MULTI.cy + MULTI.ry * Math.sin(phi),
    })
  },
}

/* ---------- 向量场：流线顺着箭头流动 ---------- */
function rotationField(): string {
  let d = ''
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < 4; j++) {
      const x = 24 + i * 16
      const y = 18 + j * 18
      const vx = -(y - 45) * 0.12
      const vy = (x - 80) * 0.12
      d += arrow(x - vx, y - vy, x + vx, y + vy, 2.6)
    }
  }
  return d
}

const vectorField: Specimen = {
  render: () => (
    <>
      <path className="sp-faint" d={rotationField()} />
      {/* 虚线样式直接写在属性上：.sp-dash 的 CSS 会覆盖同名属性 */}
      <circle
        data-stream
        className="sp-accent"
        cx={80}
        cy={45}
        r={27}
        pathLength={100}
        strokeDasharray="9 7"
      />
    </>
  ),
  animate: (svg, t) => {
    set(svg.querySelector('[data-stream]'), { 'stroke-dashoffset': (-t * 32).toFixed(2) })
  },
}

/* ---------- 3D 向量场：旋度，一圈切向箭头 ---------- */
const CURL = { cx: 80, cy: 48, rx: 42, ry: 15 }
function curlArrows(shift: number): string {
  let d = ''
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * TAU + shift
    const x = CURL.cx + CURL.rx * Math.cos(a)
    const y = CURL.cy + CURL.ry * Math.sin(a)
    const tx = -CURL.rx * Math.sin(a)
    const ty = CURL.ry * Math.cos(a)
    const len = Math.hypot(tx, ty)
    d += arrow(x - (tx / len) * 7, y - (ty / len) * 7, x + (tx / len) * 7, y + (ty / len) * 7, 3.2)
  }
  return d
}

const vectorField3d: Specimen = {
  render: () => (
    <>
      <line className="sp-rule" x1={CURL.cx} y1={8} x2={CURL.cx} y2={80} />
      <ellipse className="sp-faint sp-dash" cx={CURL.cx} cy={CURL.cy} rx={CURL.rx} ry={CURL.ry} />
      <path data-arrows className="sp-accent" d={curlArrows(0)} />
    </>
  ),
  animate: (svg, t) => {
    set(svg.querySelector('[data-arrows]'), { d: curlArrows(t * (TAU / 6)) })
  },
}

/* ---------- 曲面积分：曲面片与法向量 ---------- */
function surfaceLine(fixed: 'u' | 'v', k: number): string {
  let d = ''
  for (let i = 0; i <= 12; i++) {
    const a = -1 + (2 * i) / 12
    const u = fixed === 'u' ? k : a
    const v = fixed === 'u' ? a : k
    const z = 0.42 * (u * u + v * v)
    d += `${i === 0 ? 'M' : 'L'}${n1(80 + 30 * (u - v))} ${n1(60 - 9 * (u + v) - 24 * z)}`
  }
  return d
}

const surfaceIntegral: Specimen = {
  render: () => (
    <>
      {[-1, -0.5, 0, 0.5, 1].map((k) => (
        <path key={`u${k}`} className="sp-faint" d={surfaceLine('u', k)} />
      ))}
      {[-1, -0.5, 0, 0.5, 1].map((k) => (
        <path key={`v${k}`} className="sp-faint" d={surfaceLine('v', k)} />
      ))}
      <path data-normal className="sp-accent" d={arrow(84, 46, 84, 20, 4)} />
      <circle className="sp-accent-fill" cx={84} cy={46} r={2.2} />
    </>
  ),
  animate: (svg, t) => {
    const a = (-0.5 + t) * 0.6
    set(svg.querySelector('[data-normal]'), {
      d: arrow(84, 46, 84 + 26 * Math.sin(a), 46 - 26 * Math.cos(a), 4),
    })
  },
}

/* ---------- 高斯散度定理：闭合曲面与向外通量 ---------- */
const GAUSS = { cx: 80, cy: 46, rx: 27, ry: 22 }
function fluxArrows(len: number): string {
  let d = ''
  for (let k = 0; k < 8; k++) {
    const a = (k / 8) * TAU + 0.39
    const nx = Math.cos(a) / GAUSS.rx
    const ny = Math.sin(a) / GAUSS.ry
    const n = Math.hypot(nx, ny)
    const x = GAUSS.cx + GAUSS.rx * Math.cos(a)
    const y = GAUSS.cy + GAUSS.ry * Math.sin(a)
    d += arrow(x, y, x + (nx / n) * len, y + (ny / n) * len, 3.2)
  }
  return d
}

const gaussTheorem: Specimen = {
  render: () => (
    <>
      <ellipse className="sp-ink" cx={GAUSS.cx} cy={GAUSS.cy} rx={GAUSS.rx} ry={GAUSS.ry} />
      <path data-flux className="sp-accent" d={fluxArrows(11)} />
      <circle className="sp-accent-fill" cx={GAUSS.cx} cy={GAUSS.cy} r={2.2} />
    </>
  ),
  animate: (svg, t) => {
    set(svg.querySelector('[data-flux]'), { d: fluxArrows(lerp(8, 16, t)) })
  },
}

/* ---------- 微分方程方向场：解曲线从斜率场里长出来 ---------- */
const ODE: Frame = { x0: 0, x1: 5.2, y0: -1.7, y1: 1.7 }
function slopeField(): string {
  let d = ''
  for (let i = 0; i < 10; i++) {
    for (let j = 0; j < 6; j++) {
      const x = 0.3 + i * 0.51
      const y = -1.45 + j * 0.58
      // y' = −y
      const dx = fx(x + 0.09, ODE) - fx(x, ODE)
      const dy = fy(y - 0.09 * y, ODE) - fy(y, ODE)
      d += `M${n1(fx(x, ODE) - dx)} ${n1(fy(y, ODE) - dy)}L${n1(fx(x, ODE) + dx)} ${n1(fy(y, ODE) + dy)}`
    }
  }
  return d
}

const directionField: Specimen = {
  mode: 'once',
  render: () => (
    <>
      <path className="sp-faint" d={slopeField()} />
      <path className="sp-rule" d={`M${PX.l} ${fy(0, ODE)}H${PX.r}`} />
      <path
        data-solution
        className="sp-accent"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1}
        d={curve((x) => 1.5 * Math.exp(-0.95 * x), ODE)}
      />
    </>
  ),
  animate: (svg, t) => {
    set(svg.querySelector('[data-solution]'), { 'stroke-dashoffset': (1 - t).toFixed(3) })
  },
}

/* ---------- 矩阵变换：网格被剪切，基向量跟着走 ---------- */
const MATRIX = { cx: 80, cy: 46, unit: 17, a: 1.15, b: 0.75, c: 0.2, d: 1 }
function gridLines(t: number): string {
  const { cx, cy, unit, a, b, c, d } = MATRIX
  const m11 = lerp(1, a, t)
  const m12 = lerp(0, b, t)
  const m21 = lerp(0, c, t)
  const m22 = lerp(1, d, t)
  const at = (x: number, y: number) => [
    cx + (m11 * x + m12 * y) * unit,
    cy - (m21 * x + m22 * y) * unit,
  ]
  let s = ''
  for (let k = -2; k <= 2; k++) {
    const [x1, y1] = at(k, -2)
    const [x2, y2] = at(k, 2)
    const [x3, y3] = at(-2, k)
    const [x4, y4] = at(2, k)
    s += `M${n1(x1)} ${n1(y1)}L${n1(x2)} ${n1(y2)}M${n1(x3)} ${n1(y3)}L${n1(x4)} ${n1(y4)}`
  }
  return s
}
function basisArrows(t: number): string {
  const { cx, cy, unit, a, b, c, d } = MATRIX
  const i = [cx + lerp(1, a, t) * unit, cy - lerp(0, c, t) * unit]
  const j = [cx + lerp(0, b, t) * unit, cy - lerp(1, d, t) * unit]
  return arrow(cx, cy, i[0], i[1], 4.2) + arrow(cx, cy, j[0], j[1], 4.2)
}

const matrix: Specimen = {
  render: () => (
    <>
      <path data-grid className="sp-faint" d={gridLines(0)} />
      <path data-basis className="sp-accent" d={basisArrows(0)} />
    </>
  ),
  animate: (svg, t) => {
    set(svg.querySelector('[data-grid]'), { d: gridLines(t) })
    set(svg.querySelector('[data-basis]'), { d: basisArrows(t) })
  },
}

/* ---------- 特征值：特征向量只伸缩，普通向量被转走 ---------- */
const EIGEN = { cx: 80, cy: 46, unit: 17 }
const eigenState = (t: number) => {
  const { cx, cy, unit } = EIGEN
  const s1 = lerp(1, 1.9, t)
  // A = [[2,1],[1,2]]：e₁=(1,1) 特征值 3，e₂=(1,−1) 特征值 1
  const e1 = arrow(cx - unit * s1, cy + unit * s1, cx + unit * s1, cy - unit * s1, 4)
  const e2 = arrow(cx - unit, cy - unit, cx + unit, cy + unit, 4)
  const vx = lerp(1, 2, t)
  const vy = lerp(0, 1, t)
  const v = arrow(cx, cy, cx + vx * unit, cy - vy * unit, 4)
  return { e1, e2, v }
}

const eigenvalues: Specimen = {
  render: () => {
    const s = eigenState(0)
    return (
      <>
        <circle className="sp-faint sp-dash" cx={EIGEN.cx} cy={EIGEN.cy} r={EIGEN.unit * 1.41} />
        <path data-e2 className="sp-accent sp-thin" d={s.e2} />
        <path data-e1 className="sp-accent" d={s.e1} />
        <path data-v className="sp-ink" d={s.v} />
        <circle className="sp-ink-fill" cx={EIGEN.cx} cy={EIGEN.cy} r={1.8} />
      </>
    )
  },
  animate: (svg, t) => {
    const s = eigenState(t)
    set(svg.querySelector('[data-e1]'), { d: s.e1 })
    set(svg.querySelector('[data-v]'), { d: s.v })
  },
}

/* ---------- 大数定律：样本均值越走越稳 ---------- */
const LLN: Frame = { x0: 0, x1: 1, y0: 0, y1: 1 }
function runningMean(): string {
  let seed = 20240607
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648
    return seed / 2147483648
  }
  const n = 72
  let d = ''
  let sum = 0
  for (let k = 1; k <= n; k++) {
    sum += rand() < 0.5 ? 0 : 1
    const mean = 0.5 + (sum / k - 0.5) * 0.9
    const x = k / n
    d += `${k === 1 ? 'M' : 'L'}${n1(fx(x, LLN))} ${n1(fy(Math.min(0.96, Math.max(0.04, mean)), LLN))}`
  }
  return d
}

const probability: Specimen = {
  mode: 'once',
  render: () => (
    <>
      <line
        className="sp-accent sp-dash sp-thin"
        x1={PX.l}
        y1={fy(0.5, LLN)}
        x2={PX.r}
        y2={fy(0.5, LLN)}
      />
      <path
        data-mean
        className="sp-ink"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1}
        d={runningMean()}
      />
    </>
  ),
  animate: (svg, t) => {
    set(svg.querySelector('[data-mean]'), { 'stroke-dashoffset': (1 - t).toFixed(3) })
  },
}

/* ---------- 中心极限定理：直方图长成钟形 ---------- */
const CLT_BARS = 11
const CLT_BAR_W = 10.6
const CLT_BASE = 74
const CLT_SCALE = 52
const cltHeight = (i: number, t: number) => {
  const bell = Math.exp(-((i - 5) ** 2) / 7.5)
  const skew = Math.exp(-i / 2.4) * (1 - i / (CLT_BARS + 1.5)) * 1.9
  return lerp(skew, bell, t) * CLT_SCALE
}

/** 叠在直方图上的钟形曲线，横坐标用"第几根柱"连续化 */
function cltBell(): string {
  let d = ''
  for (let i = 0; i <= 44; i++) {
    const k = -0.6 + (11.2 * i) / 44
    const x = 22 + CLT_BAR_W / 2 + k * CLT_BAR_W
    const y = CLT_BASE - CLT_SCALE * Math.exp(-((k - 5) ** 2) / 7.5)
    d += `${i === 0 ? 'M' : 'L'}${n1(x)} ${n1(y)}`
  }
  return d
}

const clt: Specimen = {
  render: () => (
    <>
      {Array.from({ length: CLT_BARS }, (_, i) => (
        <rect
          key={i}
          data-bar
          className="sp-rect"
          x={22 + i * CLT_BAR_W}
          y={CLT_BASE - cltHeight(i, 0)}
          width={CLT_BAR_W - 1.2}
          height={cltHeight(i, 0)}
          rx={1.8}
        />
      ))}
      <path className="sp-accent sp-thin" d={cltBell()} />
    </>
  ),
  animate: (svg, t) => {
    svg.querySelectorAll<SVGRectElement>('[data-bar]').forEach((bar, i) => {
      const h = cltHeight(i, t)
      bar.setAttribute('y', (74 - h).toFixed(1))
      bar.setAttribute('height', h.toFixed(1))
    })
  },
}

/* ---------- 概率分布：参数改变，曲线的形状跟着变 ---------- */
const DIST: Frame = { x0: -3.6, x1: 3.6, y0: 0, y1: 0.72 }
const normal = (sigma: number) => (x: number) =>
  Math.exp(-(x * x) / (2 * sigma * sigma)) / (sigma * Math.sqrt(TAU))

const distributions: Specimen = {
  render: () => (
    <>
      <line className="sp-rule" x1={PX.l} y1={fy(0, DIST)} x2={PX.r} y2={fy(0, DIST)} />
      <path className="sp-faint" d={curve((x) => (x >= 0 ? 0.55 * Math.exp(-x) : 0), DIST)} />
      <path data-normal className="sp-accent" d={curve(normal(0.62), DIST, 64)} />
    </>
  ),
  animate: (svg, t) => {
    set(svg.querySelector('[data-normal]'), { d: curve(normal(lerp(0.62, 1.5, t)), DIST, 64) })
  },
}

/* ---------- 假设检验：拒绝域随 α 变化 ---------- */
const TEST: Frame = { x0: -3.6, x1: 3.6, y0: 0, y1: 0.46 }
const testCurve = normal(1)
function rejectionRegion(xc: number): string {
  const steps = 16
  let d = `M${n1(fx(xc, TEST))} ${n1(fy(0, TEST))}`
  for (let i = 0; i <= steps; i++) {
    const x = xc + ((3.6 - xc) * i) / steps
    d += `L${n1(fx(x, TEST))} ${n1(fy(testCurve(x), TEST))}`
  }
  return `${d}L${n1(fx(3.6, TEST))} ${n1(fy(0, TEST))}Z`
}

const hypothesisTest: Specimen = {
  render: () => (
    <>
      <path data-region className="sp-band" d={rejectionRegion(1.9)} />
      <path className="sp-ink" d={curve(testCurve, TEST, 64)} />
      <line className="sp-rule" x1={PX.l} y1={fy(0, TEST)} x2={PX.r} y2={fy(0, TEST)} />
      <line
        data-critical
        className="sp-accent sp-thin"
        x1={fx(1.9, TEST)}
        y1={fy(0, TEST)}
        x2={fx(1.9, TEST)}
        y2={fy(testCurve(1.9), TEST)}
      />
    </>
  ),
  animate: (svg, t) => {
    const xc = lerp(1.9, 0.95, t)
    set(svg.querySelector('[data-region]'), { d: rejectionRegion(xc) })
    set(svg.querySelector('[data-critical]'), {
      x1: fx(xc, TEST),
      x2: fx(xc, TEST),
      y2: fy(testCurve(xc), TEST),
    })
  },
}

/* ---------- 解题助手：步骤一行行写出来，最后盖上 QED ---------- */
const solver: Specimen = {
  mode: 'once',
  render: () => (
    <>
      <path
        data-line="0"
        className="sp-ink sp-text"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1}
        d="M22 24H112"
      />
      <path
        data-line="1"
        className="sp-ink sp-text"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1}
        d="M22 42H84"
      />
      <path
        data-line="2"
        className="sp-ink sp-text"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1}
        d="M22 60H100"
      />
      <rect data-qed className="sp-accent sp-thin" x={128} y={54} width={10} height={10} rx={2} />
      <rect
        data-qed-fill
        className="sp-accent-fill"
        style={{ opacity: 0 }}
        x={128}
        y={54}
        width={10}
        height={10}
        rx={2}
      />
    </>
  ),
  animate: (svg, t) => {
    for (let k = 0; k < 3; k++) {
      set(svg.querySelector(`[data-line="${k}"]`), {
        'stroke-dashoffset': (1 - clamp01(t * 3.2 - k * 0.8)).toFixed(3),
      })
    }
    const fill = svg.querySelector<SVGRectElement>('[data-qed-fill]')
    if (fill) fill.style.opacity = String(clamp01(t * 4 - 3.2))
  },
}

/* ---------- 知识地图：一条学习路径被点亮 ---------- */
const MAP_NODES: [number, number][] = [
  [26, 62],
  [52, 34],
  [80, 54],
  [104, 24],
  [132, 44],
  [62, 70],
  [118, 68],
]
const MAP_EDGES: [number, number][] = [
  [0, 1],
  [1, 2],
  [2, 3],
  [3, 4],
  [0, 5],
  [5, 2],
  [2, 6],
  [6, 4],
]
const MAP_ROUTE = [0, 1, 2, 3, 4]

const knowledgeMap: Specimen = {
  mode: 'once',
  render: () => (
    <>
      <path
        className="sp-faint"
        d={MAP_EDGES.map(
          ([a, b]) => `M${MAP_NODES[a][0]} ${MAP_NODES[a][1]}L${MAP_NODES[b][0]} ${MAP_NODES[b][1]}`
        ).join('')}
      />
      <path
        data-route
        className="sp-accent"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1}
        d={MAP_ROUTE.map(
          (n, i) => `${i === 0 ? 'M' : 'L'}${MAP_NODES[n][0]} ${MAP_NODES[n][1]}`
        ).join('')}
      />
      {MAP_NODES.map(([x, y], i) => (
        <circle
          key={i}
          data-node={i}
          className={MAP_ROUTE.includes(i) ? 'sp-node sp-node-route' : 'sp-node'}
          cx={x}
          cy={y}
          r={3.4}
        />
      ))}
    </>
  ),
  animate: (svg, t) => {
    set(svg.querySelector('[data-route]'), { 'stroke-dashoffset': (1 - t).toFixed(3) })
    MAP_ROUTE.forEach((n, k) => {
      const el = svg.querySelector<SVGCircleElement>(`[data-node="${n}"]`)
      if (el) el.classList.toggle('is-lit', t * MAP_ROUTE.length >= k + 0.6)
    })
  },
}

/* ---------- Manim：动画脚本一帧帧画出来 ---------- */
function filmCurve(): string {
  let d = ''
  for (let i = 0; i <= 48; i++) {
    d += `${i === 0 ? 'M' : 'L'}${n1(24 + (112 * i) / 48)} ${n1(42 - 12 * Math.sin((i / 48) * TAU))}`
  }
  return d
}

const manim: Specimen = {
  mode: 'once',
  render: () => (
    <>
      <rect className="sp-ink sp-thin" x={24} y={14} width={112} height={56} rx={4} />
      <path className="sp-faint" d="M24 42H136M80 14V70" />
      <path
        data-film
        className="sp-accent"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1}
        d={filmCurve()}
      />
      <path className="sp-accent-fill" d="M34 74L44 79L34 84Z" />
    </>
  ),
  animate: (svg, t) => {
    set(svg.querySelector('[data-film]'), { 'stroke-dashoffset': (1 - t).toFixed(3) })
  },
}

/* ---------- 3D 数学世界：浮岛 ---------- */
const world: Specimen = {
  render: () => (
    <>
      <ellipse className="sp-faint" cx={80} cy={70} rx={48} ry={10} />
      <ellipse className="sp-ink" cx={80} cy={60} rx={42} ry={11} />
      <g data-island>
        <ellipse className="sp-ink sp-thin" cx={80} cy={49} rx={30} ry={8} />
        <ellipse className="sp-ink sp-thin" cx={80} cy={40} rx={17} ry={5} />
        <path className="sp-accent" d="M80 40V18" />
        <path className="sp-accent-fill" d="M80 18L94 23L80 28Z" />
      </g>
    </>
  ),
  animate: (svg, t) => {
    set(svg.querySelector('[data-island]'), {
      transform: `translate(0 ${(-3 * Math.sin(t * Math.PI)).toFixed(2)})`,
    })
  },
}

/* ---------- 微积分：累积（面积）与变化（切线）是同一件事 ---------- */
const CALC: Frame = { x0: 0.3, x1: 5.9, y0: 0, y1: 2.1 }
const calcF = (x: number) => 0.95 + 0.5 * Math.sin(1.15 * x) + 0.1 * x

function calcArea(x0: number): string {
  const steps = 24
  let d = `M${n1(fx(CALC.x0, CALC))} ${n1(fy(0, CALC))}`
  for (let i = 0; i <= steps; i++) {
    const x = CALC.x0 + ((x0 - CALC.x0) * i) / steps
    d += `L${n1(fx(x, CALC))} ${n1(fy(calcF(x), CALC))}`
  }
  return `${d}L${n1(fx(x0, CALC))} ${n1(fy(0, CALC))}Z`
}

function calcTangent(x0: number) {
  const h = 1e-3
  const m = (calcF(x0 + h) - calcF(x0 - h)) / (2 * h)
  const y0 = calcF(x0)
  const span = 0.95
  return {
    x1: fx(x0 - span, CALC),
    y1: fy(y0 - m * span, CALC),
    x2: fx(x0 + span, CALC),
    y2: fy(y0 + m * span, CALC),
  }
}

const calculus: Specimen = {
  render: () => {
    const x0 = 1.6
    return (
      <>
        <path data-area className="sp-band" d={calcArea(x0)} />
        <path className="sp-ink" d={curve(calcF, CALC)} />
        <line className="sp-rule" x1={PX.l} y1={fy(0, CALC)} x2={PX.r} y2={fy(0, CALC)} />
        <line data-tangent className="sp-accent" {...calcTangent(x0)} />
        <circle
          data-point
          className="sp-accent-fill"
          cx={fx(x0, CALC)}
          cy={fy(calcF(x0), CALC)}
          r={2.6}
        />
      </>
    )
  },
  animate: (svg, t) => {
    const x0 = lerp(1.6, 4.9, t)
    set(svg.querySelector('[data-area]'), { d: calcArea(x0) })
    set(svg.querySelector('[data-tangent]'), calcTangent(x0))
    set(svg.querySelector('[data-point]'), { cx: fx(x0, CALC), cy: fy(calcF(x0), CALC) })
  },
}

/* ---------- 预备知识：正弦波、指数曲线与一列有界振荡的数列 ---------- */
const FOUND: Frame = { x0: -3.2, x1: 3.2, y0: -2.4, y1: 2.8 }
/** 数列 a_n = (-1)^n / n：有界但振荡不收敛，正好是"预备知识"里数列那一节的反例 */
const FOUND_SEQ = [0, 1, 2, 3, 4, 5].map((i) => ({
  x: -2.4 + i * 0.8,
  y: (i % 2 === 0 ? -1 : 1) / (i + 1),
}))

const foundation: Specimen = {
  render: () => (
    <>
      {axis(FOUND)}
      <path data-sin className="sp-ink" d={curve((x) => Math.sin(x), FOUND)} />
      <path data-exp className="sp-accent" d={curve((x) => Math.exp(x * 0.5), FOUND)} />
      {FOUND_SEQ.map((p, i) => (
        <circle
          key={i}
          data-seq={i}
          className="sp-accent-fill"
          cx={fx(p.x, FOUND)}
          cy={fy(p.y, FOUND)}
          r={2}
        />
      ))}
    </>
  ),
  animate: (svg, t) => {
    // 正弦波整体平移一个周期；指数曲线的底数在 0.45–0.75 之间呼吸
    const phase = t * TAU
    const base = 0.6 - 0.15 * Math.cos(t * TAU)
    svg.querySelector('[data-sin]')?.setAttribute(
      'd',
      curve((x) => Math.sin(x + phase), FOUND)
    )
    svg.querySelector('[data-exp]')?.setAttribute(
      'd',
      curve((x) => Math.exp(x * base), FOUND)
    )
    // 数列散点依次"点亮"，像在逐项往下数
    FOUND_SEQ.forEach((_, i) => {
      const pulse = Math.max(0, 1 - Math.abs(t * 6 - i - 0.5))
      set(svg.querySelector('[data-seq="' + i + '"]'), { r: 2 + 1.8 * pulse })
    })
  },
}

/* ---------- 班级教学：班级学情热力格 ---------- */
const CLASSROOM_GRID = [0.25, 0.55, 0.82, 0.4, 0.68, 0.95, 0.52, 0.78, 0.36, 0.64, 0.88, 0.72]

const classroom: Specimen = {
  mode: 'loop',
  render: () => (
    <>
      {CLASSROOM_GRID.map((level, index) => {
        const col = index % 4
        const row = Math.floor(index / 4)
        return (
          <rect
            key={index}
            data-cell={index}
            className={index % 5 === 0 ? 'sp-accent-fill' : 'sp-band'}
            opacity={0.25 + level * 0.55}
            x={40 + col * 22}
            y={18 + row * 22}
            width={17}
            height={17}
            rx={3}
          />
        )
      })}
      <line className="sp-rule" x1={28} y1={92} x2={132} y2={92} />
      <path className="sp-faint" d="M28 92L52 80L76 86L100 62L124 70" />
      <circle data-pulse className="sp-node sp-node-route" cx={100} cy={62} r={3.4} />
    </>
  ),
  animate: (svg, t) => {
    const active = Math.floor(t * CLASSROOM_GRID.length) % CLASSROOM_GRID.length
    CLASSROOM_GRID.forEach((level, index) => {
      const el = svg.querySelector<SVGRectElement>('[data-cell="' + index + '"]')
      if (!el) return
      const lit = index === active
      el.setAttribute('opacity', lit ? '0.95' : String(0.22 + level * 0.5))
      el.classList.toggle('sp-accent-fill', lit || index % 5 === 0)
      el.classList.toggle('sp-band', !lit && index % 5 !== 0)
    })
    const pulse = (t * CLASSROOM_GRID.length) % 1
    set(svg.querySelector('[data-pulse]'), { r: 3 + pulse * 2.2 })
  },
}

const SPECIMENS: Record<string, Specimen> = {
  ...SPECIMENS_FOUNDATION,
  ...SPECIMENS_LINEAR_ALGEBRA,
  ...SPECIMENS_PROBABILITY,
  ...SPECIMENS_CALCULUS_EXTRA,
  foundation,
  calculus,
  limit,
  derivative,
  integration,
  taylor,
  multivariate,
  'vector-field': vectorField,
  'vector-field-3d': vectorField3d,
  'surface-integral': surfaceIntegral,
  'gauss-theorem': gaussTheorem,
  'direction-field': directionField,
  matrix,
  eigenvalues,
  probability,
  clt,
  distributions,
  'hypothesis-test': hypothesisTest,
  solver,
  'knowledge-map': knowledgeMap,
  classroom,
  manim,
  world,
}

export default function SpecimenFigure({ kind }: { kind: string }) {
  const svgRef = useRef<SVGSVGElement>(null)
  const specimen = SPECIMENS[kind]

  useLayoutEffect(() => {
    const svg = svgRef.current
    // 悬停或聚焦整张卡片时标本才动起来，而不只是图框那一小块；
    // 快速导航里没有卡片，就退回图框本身（注意 closest 取最近的祖先，.specimen 不能放进选择器）
    const host =
      svg?.closest<HTMLElement>(
        '.learning-module-card, .module-card, .subject-card, .continue-primary'
      ) ?? svg?.parentElement
    if (!svg || !host || !specimen?.animate) return undefined

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const duration = specimen.duration ?? 3600
    const rest = specimen.rest ?? (specimen.mode === 'once' ? 1 : 0)
    let raf = 0

    const play = () => {
      if (reduce) return
      cancelAnimationFrame(raf)
      const start = performance.now()
      const tick = (now: number) => {
        const p = Math.min(1, (now - start) / duration)
        if (specimen.mode === 'once') {
          specimen.animate?.(svg, p * p * (3 - 2 * p))
          if (p < 1) raf = requestAnimationFrame(tick)
        } else {
          const u = p < 0.5 ? p * 2 : (1 - p) * 2
          specimen.animate?.(svg, u * u * (3 - 2 * u))
          raf = requestAnimationFrame(tick)
        }
      }
      raf = requestAnimationFrame(tick)
    }

    const reset = () => {
      cancelAnimationFrame(raf)
      specimen.animate?.(svg, rest)
    }

    // 首帧就摆成静止态，避免完整图形"闪一下"再出现
    specimen.animate(svg, rest)

    host.addEventListener('pointerenter', play)
    host.addEventListener('pointerleave', reset)
    host.addEventListener('focusin', play)
    host.addEventListener('focusout', reset)
    return () => {
      cancelAnimationFrame(raf)
      host.removeEventListener('pointerenter', play)
      host.removeEventListener('pointerleave', reset)
      host.removeEventListener('focusin', play)
      host.removeEventListener('focusout', reset)
    }
  }, [specimen])

  if (!specimen) return null

  return (
    <svg ref={svgRef} className="specimen-svg" viewBox="0 0 160 88" fill="none" aria-hidden="true">
      {specimen.render()}
    </svg>
  )
}
