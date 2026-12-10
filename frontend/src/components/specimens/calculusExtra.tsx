import {
  PX,
  TAU,
  arrow,
  axis,
  clamp01,
  curve,
  fx,
  fy,
  n1,
  set,
  type Frame,
  type Specimen,
} from '../specimenKit'

/**
 * 微积分进阶的五枚标本：数列极限、定积分的应用、曲率、傅里叶级数、二阶常系数线性微分方程。
 *
 * 与其它标本同一套规矩：画的不是图标，而是这些模块里真实存在的数学对象。
 * - 数列极限：aₙ = n/(n+1) 的散点单调趋近极限线 L = 1，当前项与 L 的偏差越来越短
 * - 定积分的应用：同一条曲线，左边是黎曼矩形下的面积，右边是绕轴旋转出来的体积
 * - 曲率：曲线上的动点、密切圆、曲率中心与法向——圆心落在法线上，半径 OC = R = 1/κ
 * - 傅里叶级数：方波 sign(x) 与它的前 N 项傅里叶和，跳跃点处级数收敛到左右极限的平均值
 * - 二阶常系数线性微分方程：y″ + 2y′ + 5y = 0 的一族解，初值转一圈解曲线跟着转一圈
 */

/* ---------- 小工具 ---------- */

/** 分栏小图的局部坐标系：把 [0,1]² 映射到 SVG 里的一块矩形 */
function panel(l: number, r: number, t: number, b: number) {
  return {
    l,
    r,
    t,
    b,
    px: (u: number) => l + u * (r - l),
    py: (v: number) => b - v * (b - t),
  }
}

/** 点列连成折线 */
function polyline(pts: [number, number][]): string {
  let d = ''
  pts.forEach(([x, y], i) => {
    d += `${i === 0 ? 'M' : 'L'}${n1(x)} ${n1(y)}`
  })
  return d
}

/* ---------- 数列极限：aₙ = n/(n+1) 单调趋近 L = 1 ---------- */
const SEQ: Frame = { x0: -0.5, x1: 12.5, y0: -0.12, y1: 1.12 }
const SEQ_LIMIT = 1
const SEQ_COUNT = 12
/** 第 n 项：从下方单调趋近 1 */
const seqTerm = (n: number) => n / (n + 1)

const sequenceLimit: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => {
    const head = SEQ_COUNT
    const hx = fx(head, SEQ)
    const hy = fy(seqTerm(head), SEQ)
    return (
      <>
        {/* n 轴与 aₙ 轴 */}
        <line className="sp-rule" x1={PX.l} y1={fy(0, SEQ)} x2={PX.r} y2={fy(0, SEQ)} />
        <line className="sp-rule" x1={fx(0, SEQ)} y1={PX.t} x2={fx(0, SEQ)} y2={PX.b} />
        {/* 极限线 L = 1 */}
        <line
          className="sp-accent sp-dash"
          x1={PX.l}
          y1={fy(SEQ_LIMIT, SEQ)}
          x2={PX.r}
          y2={fy(SEQ_LIMIT, SEQ)}
        />
        {/* 散点 aₙ */}
        {Array.from({ length: SEQ_COUNT }, (_, i) => (
          <circle
            key={i}
            data-term={i}
            className="sp-accent-fill"
            cx={fx(i + 1, SEQ)}
            cy={fy(seqTerm(i + 1), SEQ)}
            r={2}
          />
        ))}
        {/* 当前项到极限线的偏差 |aₙ − L| */}
        <line data-dev className="sp-accent" x1={hx} y1={hy} x2={hx} y2={fy(SEQ_LIMIT, SEQ)} />
        <circle data-head className="sp-accent-fill" cx={hx} cy={hy} r={3.1} />
      </>
    )
  },
  animate: (svg, t) => {
    // 已经数到的项数（可以是小数，最后一项正好到位）
    const v = 1 + t * (SEQ_COUNT - 1)
    for (let i = 0; i < SEQ_COUNT; i++) {
      set(svg.querySelector(`[data-term="${i}"]`), { opacity: clamp01(v - i).toFixed(2) })
    }
    const x = fx(v, SEQ)
    const y = fy(seqTerm(v), SEQ)
    set(svg.querySelector('[data-head]'), { cx: x, cy: y })
    set(svg.querySelector('[data-dev]'), { x1: x, y1: y, x2: x, y2: fy(SEQ_LIMIT, SEQ) })
  },
}

/* ---------- 定积分的应用：左边面积，右边绕轴旋转的体积 ---------- */
const IA_L = panel(16, 80, 18, 70)
const IA_R = panel(90, 146, 16, 74)
const IA_L_H = IA_L.b - IA_L.t
const IA_AXIS = (IA_R.t + IA_R.b) / 2
const IA_RADIUS = 22
/** 生成曲线：钟形；左边拿它算面积，右边把它绕轴转成体积 */
const iaShape = (u: number) => 0.2 + 0.8 * Math.exp(-3.4 * (u - 0.42) ** 2)

/** 左栏的曲线（高度按像素算） */
function iaLeftCurve(): string {
  const pts: [number, number][] = []
  for (let i = 0; i <= 48; i++) {
    const u = i / 48
    pts.push([IA_L.px(u), IA_L.b - iaShape(u) * IA_L_H])
  }
  return polyline(pts)
}

/** 右栏的母线：sign = −1 是上半支，+1 是下半支 */
function iaProfile(sign: number): string {
  const pts: [number, number][] = []
  for (let i = 0; i <= 48; i++) {
    const u = i / 48
    pts.push([IA_R.px(u), IA_AXIS + sign * iaShape(u) * IA_RADIUS])
  }
  return polyline(pts)
}

/** 黎曼矩形（中点取样）：分得越细，矩形顶边越贴近曲线 */
function iaRects(count: number) {
  const h = 1 / count
  return Array.from({ length: count }, (_, i) => {
    const u = (i + 0.5) * h
    const top = IA_L.b - iaShape(u) * IA_L_H
    return (
      <rect
        key={i}
        className="sp-band"
        x={IA_L.px(i * h)}
        y={top}
        width={IA_L.px((i + 1) * h) - IA_L.px(i * h)}
        height={IA_L.b - top}
      />
    )
  })
}

/** 粗分矩形的阶梯轮廓 */
function iaStairs(count: number): string {
  const h = 1 / count
  let d = ''
  for (let i = 0; i < count; i++) {
    const u = (i + 0.5) * h
    const top = IA_L.b - iaShape(u) * IA_L_H
    const x0 = IA_L.px(i * h)
    const x1 = IA_L.px((i + 1) * h)
    d += `${i === 0 ? 'M' : 'L'}${n1(x0)} ${n1(top)}L${n1(x1)} ${n1(top)}`
  }
  return d
}

/** 旋转体：把曲线上 [0, s] 这一段绕轴转出来的实体 */
function iaSolid(s: number): string {
  const steps = 36
  const r = (u: number) => iaShape(u) * IA_RADIUS
  let d = ''
  for (let i = 0; i <= steps; i++) {
    const u = (s * i) / steps
    d += `${i === 0 ? 'M' : 'L'}${n1(IA_R.px(u))} ${n1(IA_AXIS - r(u))}`
  }
  for (let i = steps; i >= 0; i--) {
    const u = (s * i) / steps
    d += `L${n1(IA_R.px(u))} ${n1(IA_AXIS + r(u))}`
  }
  return d + 'Z'
}

const integralApplications: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => (
    <>
      {/* 左：曲线下的面积，用黎曼矩形填 */}
      <line className="sp-rule" x1={IA_L.l} y1={IA_L.b} x2={IA_L.r} y2={IA_L.b} />
      <g data-coarse style={{ opacity: 0 }}>
        {iaRects(4)}
        <path className="sp-accent" d={iaStairs(4)} />
      </g>
      <g data-fine>{iaRects(16)}</g>
      <path className="sp-ink" d={iaLeftCurve()} />
      <line className="sp-accent sp-dash" x1={IA_L.l} y1={IA_L.t} x2={IA_L.l} y2={IA_L.b} />
      <line className="sp-accent sp-dash" x1={IA_L.r} y1={IA_L.t} x2={IA_L.r} y2={IA_L.b} />
      {/* 右：同一条曲线绕横轴转出来的体积 */}
      <line className="sp-rule" x1={IA_R.l} y1={IA_AXIS} x2={IA_R.r} y2={IA_AXIS} />
      <path className="sp-ink" d={iaProfile(-1)} />
      <path className="sp-ink" d={iaProfile(1)} />
      <path data-solid className="sp-band" d={iaSolid(1)} />
      <ellipse
        data-disk
        className="sp-accent"
        cx={IA_R.px(1)}
        cy={IA_AXIS}
        rx={2.4}
        ry={iaShape(1) * IA_RADIUS}
      />
    </>
  ),
  animate: (svg, t) => {
    // 前半程：矩形越分越细，面积逼近真实值
    const fine = clamp01(t * 2)
    const coarse = svg.querySelector<SVGGElement>('[data-coarse]')
    const fineG = svg.querySelector<SVGGElement>('[data-fine]')
    if (coarse) coarse.style.opacity = String(1 - fine)
    if (fineG) fineG.style.opacity = String(fine)
    // 后半程：旋转体成形，圆盘一个一个扫过去
    const s = clamp01((t - 0.45) / 0.55)
    set(svg.querySelector('[data-solid]'), { d: iaSolid(s) })
    set(svg.querySelector('[data-disk]'), {
      cx: IA_R.px(s),
      cy: IA_AXIS,
      ry: (iaShape(s) * IA_RADIUS).toFixed(2),
    })
  },
}

/* ---------- 曲率：密切圆、曲率中心与法向 ---------- */
const CV = { amp: 25, k: 0.05, x0: 80, y0: 47 }
const CV_DELTA = 0.28
/** 画布上的曲线（像素坐标）：一整段余弦波 */
const cvY = (x: number) => CV.y0 - CV.amp * Math.cos(CV.k * (x - CV.x0))
const cvSlope = (x: number) => CV.amp * CV.k * Math.sin(CV.k * (x - CV.x0))
const cvSecond = (x: number) => CV.amp * CV.k * CV.k * Math.cos(CV.k * (x - CV.x0))
/** 曲率半径 R = 1/κ，按画布上的尺度算 */
const cvRadius = (x: number) => {
  const s = cvSlope(x)
  return Math.pow(1 + s * s, 1.5) / Math.abs(cvSecond(x))
}
/** 主法向（指向曲率中心）在画布上的单位方向 */
const cvNormal = (x: number) => {
  const s = cvSlope(x)
  const len = Math.hypot(s, 1)
  const sign = cvSecond(x) >= 0 ? 1 : -1
  return { nx: (-s / len) * sign, ny: (1 / len) * sign }
}
const cvCurve = (): string => {
  const pts: [number, number][] = []
  for (let i = 0; i <= 120; i++) {
    const x = PX.l + ((PX.r - PX.l) * i) / 120
    pts.push([x, cvY(x)])
  }
  return polyline(pts)
}
/** 考察点处的一切：P、曲率中心 C、半径 R、法向 */
const cvState = (delta: number) => {
  const x = CV.x0 + delta / CV.k
  const y = cvY(x)
  const R = cvRadius(x)
  const n = cvNormal(x)
  return { x, y, R, cx: x + R * n.nx, cy: y + R * n.ny, nx: n.nx, ny: n.ny }
}

const curvature: Specimen = {
  render: () => {
    // 静止态就是动画的第 0 帧：考察点正好在波峰，密切圆与曲线在 P 处相切
    const s = cvState(0)
    return (
      <>
        <path className="sp-ink" d={cvCurve()} />
        {/* 密切圆：圆心 C 在法线上，半径 OC = R = 1/κ */}
        <circle data-circle className="sp-accent" cx={s.cx} cy={s.cy} r={s.R} />
        <line data-radius className="sp-accent sp-dash" x1={s.cx} y1={s.cy} x2={s.x} y2={s.y} />
        {/* 切线与法向：法向 ⟂ 切线 */}
        <line
          data-tangent
          className="sp-rule"
          x1={s.x - 10 * s.ny}
          y1={s.y + 10 * s.nx}
          x2={s.x + 10 * s.ny}
          y2={s.y - 10 * s.nx}
        />
        <path
          data-normal
          className="sp-accent"
          d={arrow(s.x, s.y, s.x + 9 * s.nx, s.y + 9 * s.ny, 3.4)}
        />
        <circle data-center className="sp-accent" cx={s.cx} cy={s.cy} r={2.3} />
        <circle data-point className="sp-accent-fill" cx={s.x} cy={s.y} r={2.6} />
      </>
    )
  },
  animate: (svg, t) => {
    // 考察点沿曲线滑到波峰右侧再滑回来，密切圆与曲率中心跟着变
    const s = cvState(CV_DELTA * Math.sin(Math.PI * t))
    set(svg.querySelector('[data-circle]'), { cx: s.cx, cy: s.cy, r: s.R.toFixed(2) })
    set(svg.querySelector('[data-radius]'), { x1: s.cx, y1: s.cy, x2: s.x, y2: s.y })
    set(svg.querySelector('[data-tangent]'), {
      x1: (s.x - 10 * s.ny).toFixed(1),
      y1: (s.y + 10 * s.nx).toFixed(1),
      x2: (s.x + 10 * s.ny).toFixed(1),
      y2: (s.y - 10 * s.nx).toFixed(1),
    })
    set(svg.querySelector('[data-normal]'), {
      d: arrow(s.x, s.y, s.x + 9 * s.nx, s.y + 9 * s.ny, 3.4),
    })
    set(svg.querySelector('[data-center]'), { cx: s.cx, cy: s.cy })
    set(svg.querySelector('[data-point]'), { cx: s.x, cy: s.y })
  },
}

/* ---------- 傅里叶级数：方波与它的前 N 项和 ---------- */
const FS: Frame = { x0: -Math.PI, x1: Math.PI, y0: -1.35, y1: 1.35 }
const FS_TERMS = 9
/** 方波 sign(x)：x > 0 取 1，x < 0 取 −1，在 x = 0 处跳跃 */
const fsSquare = (): string =>
  `M${n1(fx(-Math.PI, FS))} ${n1(fy(-1, FS))}H${n1(fx(0, FS))}V${n1(fy(1, FS))}H${n1(
    fx(Math.PI, FS)
  )}`
/** 方波的傅里叶级数：(4/π)Σ sin((2k+1)x)/(2k+1) */
const fsPartial = (terms: number, alpha: number) => (x: number) => {
  let s = 0
  for (let k = 0; k < terms; k++) s += Math.sin((2 * k + 1) * x) / (2 * k + 1)
  s += (alpha * Math.sin((2 * terms + 1) * x)) / (2 * terms + 1)
  return (4 / Math.PI) * s
}

const fourierSeries: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => (
    <>
      <line className="sp-rule" x1={PX.l} y1={fy(0, FS)} x2={PX.r} y2={fy(0, FS)} />
      <path className="sp-ink" d={fsSquare()} />
      <path data-sum className="sp-accent" d={curve(fsPartial(FS_TERMS - 1, 1), FS, 160)} />
      {/* 跳跃点处级数收敛到左右极限的平均值 0 */}
      <circle className="sp-accent-fill" cx={fx(0, FS)} cy={fy(0, FS)} r={2.4} />
    </>
  ),
  animate: (svg, t) => {
    // 谐波一项一项加上去：u 是已加进去的项数（可以是小数）
    const u = 1 + t * (FS_TERMS - 1)
    const k = Math.min(Math.floor(u), FS_TERMS - 1)
    const alpha = u - k
    set(svg.querySelector('[data-sum]'), { d: curve(fsPartial(k, alpha), FS, 160) })
  },
}

/* ---------- 二阶常系数线性微分方程：一族解 ---------- */
const ODE2: Frame = { x0: -0.2, x1: 4.6, y0: -1.4, y1: 1.4 }
const ODE2_AMP = 1.12
/** y″ + 2y′ + 5y = 0：特征根 −1 ± 2i，通解 y = e^{−x}(C₁cos 2x + C₂ sin 2x) */
const ode2Solution = (c1: number, c2: number) => (x: number) =>
  Math.exp(-x) * (c1 * Math.cos(2 * x) + c2 * Math.sin(2 * x))
/** 初值 (C₁, C₂) = R(cos φ, sin φ)：R 定包络，φ 定相位 */
const ode2IC = (phi: number) => ({
  c1: ODE2_AMP * Math.cos(phi),
  c2: ODE2_AMP * Math.sin(phi),
})
/** 画布上每 1 个 x 单位、1 个 y 单位各有多少像素（切线方向要用） */
const ODE2_SX = (PX.r - PX.l) / (ODE2.x1 - ODE2.x0)
const ODE2_SY = (PX.b - PX.t) / (ODE2.y1 - ODE2.y0)

const secondOrderOde: Specimen = {
  render: () => {
    const ic = ode2IC(0)
    const slope0 = -ic.c1 + 2 * ic.c2
    const dir = Math.hypot(1, (ODE2_SY / ODE2_SX) * slope0)
    return (
      <>
        {axis(ODE2)}
        {/* 同一族里的几条解：包络相同，只有幅相不同 */}
        {[Math.PI / 2, Math.PI, (3 * Math.PI) / 2].map((phi) => {
          const ref = ode2IC(phi)
          return (
            <path key={phi} className="sp-ink" d={curve(ode2Solution(ref.c1, ref.c2), ODE2, 96)} />
          )
        })}
        <path data-solution className="sp-accent" d={curve(ode2Solution(ic.c1, ic.c2), ODE2, 96)} />
        {/* 初值：y(0) 与 y′(0) 都在 x = 0 处 */}
        <line
          data-ic
          className="sp-accent sp-dash"
          x1={fx(0, ODE2)}
          y1={fy(0, ODE2)}
          x2={fx(0, ODE2)}
          y2={fy(ic.c1, ODE2)}
        />
        <path
          data-slope
          className="sp-accent"
          d={arrow(
            fx(0, ODE2),
            fy(ic.c1, ODE2),
            fx(0, ODE2) + 10 / dir,
            fy(ic.c1, ODE2) - (10 / dir) * (ODE2_SY / ODE2_SX) * slope0,
            3.4
          )}
        />
        <circle
          data-point
          className="sp-accent-fill"
          cx={fx(0, ODE2)}
          cy={fy(ic.c1, ODE2)}
          r={2.6}
        />
      </>
    )
  },
  animate: (svg, t) => {
    // 初值转一圈，解曲线跟着转一圈
    const ic = ode2IC(TAU * t)
    const slope0 = -ic.c1 + 2 * ic.c2
    const dir = Math.hypot(1, (ODE2_SY / ODE2_SX) * slope0)
    const x0 = fx(0, ODE2)
    const y0 = fy(ic.c1, ODE2)
    set(svg.querySelector('[data-solution]'), {
      d: curve(ode2Solution(ic.c1, ic.c2), ODE2, 96),
    })
    set(svg.querySelector('[data-ic]'), { x1: x0, y1: fy(0, ODE2), x2: x0, y2: y0 })
    set(svg.querySelector('[data-slope]'), {
      d: arrow(x0, y0, x0 + 10 / dir, y0 - (10 / dir) * (ODE2_SY / ODE2_SX) * slope0, 3.4),
    })
    set(svg.querySelector('[data-point]'), { cx: x0, cy: y0 })
  },
}

export const SPECIMENS_CALCULUS_EXTRA: Record<string, Specimen> = {
  'sequence-limit': sequenceLimit,
  'integral-applications': integralApplications,
  curvature: curvature,
  'fourier-series': fourierSeries,
  'second-order-ode': secondOrderOde,
}
