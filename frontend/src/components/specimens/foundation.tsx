import {
  TAU,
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
} from '../specimenKit'

/**
 * 预备知识的四枚标本：函数与初等函数、三角函数、指数与对数、数列。
 *
 * 画的都不是图标，而是这些模块里真实存在的数学对象：
 * - 偶函数 f(x) = 0.14x² + 0.5 的抛物线与它的镜像 f(−x)：同高、反号横坐标
 * - 单位圆上的点 P 与右栏的 sin θ 曲线：同一个 sin θ 的两种画法
 * - y = aˣ 与 y = log_a x：关于 y = x 对称的一对反函数
 * - 等比数列 aₙ = 0.8ⁿ 的项与前 n 项和 Sₙ 的阶梯，部分和趋于级数的和 4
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

/** 在 Frame 的一个 x 子区间内采样（curve() 只能覆盖整个 Frame） */
function curveRange(
  fn: (x: number) => number,
  f: Frame,
  xa: number,
  xb: number,
  steps = 40
): string {
  let d = ''
  let pen = false
  for (let i = 0; i <= steps; i++) {
    const x = xa + ((xb - xa) * i) / steps
    const y = fn(x)
    if (y < f.y0 || y > f.y1) {
      pen = false
      continue
    }
    d += `${pen ? 'L' : 'M'}${n1(fx(x, f))} ${n1(fy(y, f))}`
    pen = true
  }
  return d
}

/* ---------- 函数与初等函数：偶函数关于 y 轴对称 ---------- */
const BF: Frame = { x0: -6.4, x1: 6.4, y0: -0.8, y1: 7.2 }
/** 偶函数：f(−x) = f(x)，关于 y 轴对称 */
const bfF = (x: number) => 0.14 * x * x + 0.5
/** 扫描点走到的地方 */
const BF_SCAN = 5.6

const basicFunctions: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => {
    const x = BF_SCAN
    const y = bfF(x)
    return (
      <>
        {axis(BF)}
        {/* 右半是 f(x)，左半是它的镜像 f(−x)：同高、反号横坐标 */}
        <path className="sp-ink" d={curveRange(bfF, BF, 0, BF.x1, 48)} />
        <path className="sp-accent sp-thin" d={curveRange(bfF, BF, 0, BF.x0, 48)} />
        {/* 扫描点 P 与它的对称点 Q：f(x) = f(−x)，所以 PQ 是水平的一条 */}
        <line
          data-chord
          className="sp-accent"
          x1={fx(-x, BF)}
          y1={fy(y, BF)}
          x2={fx(x, BF)}
          y2={fy(y, BF)}
        />
        <line
          data-drop-r
          className="sp-faint sp-dash sp-thin"
          x1={fx(x, BF)}
          y1={fy(y, BF)}
          x2={fx(x, BF)}
          y2={fy(0, BF)}
        />
        <line
          data-drop-l
          className="sp-faint sp-dash sp-thin"
          x1={fx(-x, BF)}
          y1={fy(y, BF)}
          x2={fx(-x, BF)}
          y2={fy(0, BF)}
        />
        <circle data-point-r className="sp-accent-fill" cx={fx(x, BF)} cy={fy(y, BF)} r={2.6} />
        <circle data-point-l className="sp-accent-fill" cx={fx(-x, BF)} cy={fy(y, BF)} r={2.2} />
      </>
    )
  },
  animate: (svg, t) => {
    const x = lerp(0, BF_SCAN, t)
    const y = bfF(x)
    const xr = fx(x, BF)
    const xl = fx(-x, BF)
    const yy = fy(y, BF)
    const base = fy(0, BF)
    set(svg.querySelector('[data-chord]'), { x1: xl, y1: yy, x2: xr, y2: yy })
    set(svg.querySelector('[data-drop-r]'), { x1: xr, y1: yy, x2: xr, y2: base })
    set(svg.querySelector('[data-drop-l]'), { x1: xl, y1: yy, x2: xl, y2: base })
    set(svg.querySelector('[data-point-r]'), { cx: xr, cy: yy })
    set(svg.querySelector('[data-point-l]'), { cx: xl, cy: yy })
  },
}

/* ---------- 三角函数：单位圆上的 P 与 sin θ 曲线 ---------- */
const TRIG_C = { cx: 42, cy: 45, r: 23 }
/** 右栏：θ ∈ [0, 2π]，纵坐标上下各留 0.1 的余量 */
const TRIG_R = panel(76, 144, 18, 72)
const trigX = (theta: number) => TRIG_R.px(theta / TAU)
const trigY = (v: number) => TRIG_R.py((v + 1.1) / 2.2)
/** 单位圆上的点 P（SVG 的 y 轴向下，所以取负号） */
const trigPoint = (theta: number) => ({
  x: TRIG_C.cx + TRIG_C.r * Math.cos(theta),
  y: TRIG_C.cy - TRIG_C.r * Math.sin(theta),
})
/** 右栏的 sin θ 曲线 */
const TRIG_CURVE = polyline(
  Array.from({ length: 81 }, (_, i) => {
    const theta = (TAU * i) / 80
    return [trigX(theta), trigY(Math.sin(theta))] as [number, number]
  })
)
/** 单位圆上的转角弧 */
function trigArc(theta: number): string {
  const pts: [number, number][] = []
  for (let i = 0; i <= 24; i++) {
    const a = (theta * i) / 24
    pts.push([TRIG_C.cx + 11 * Math.cos(a), TRIG_C.cy - 11 * Math.sin(a)])
  }
  return polyline(pts)
}

const trigonometry: Specimen = {
  mode: 'once',
  rest: 0,
  render: () => (
    <>
      {/* 左：单位圆与半径 OP */}
      <line className="sp-rule" x1={17} y1={45} x2={67} y2={45} />
      <line className="sp-rule" x1={42} y1={22} x2={42} y2={68} />
      <circle className="sp-ink" cx={42} cy={45} r={23} />
      <path data-arc className="sp-accent sp-thin" d={trigArc(0)} />
      <line data-radius className="sp-accent" x1={42} y1={45} x2={65} y2={45} />
      <line data-height className="sp-accent sp-dash sp-thin" x1={65} y1={45} x2={65} y2={45} />
      <circle data-point className="sp-accent-fill" cx={65} cy={45} r={2.6} />
      {/* 右：sin θ 随 θ 变化的曲线 */}
      <line className="sp-rule" x1={74} y1={45} x2={146} y2={45} />
      <line className="sp-rule" x1={76} y1={18} x2={76} y2={72} />
      <path className="sp-ink" d={TRIG_CURVE} />
      <path
        data-trace
        className="sp-accent sp-thin"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={1}
        d={TRIG_CURVE}
      />
      <circle data-plot className="sp-accent-fill" cx={trigX(0)} cy={trigY(0)} r={2.4} />
      <line
        data-drop
        className="sp-accent sp-dash sp-thin"
        x1={trigX(0)}
        y1={trigY(0)}
        x2={trigX(0)}
        y2={trigY(0)}
      />
    </>
  ),
  animate: (svg, t) => {
    const theta = t * TAU
    const p = trigPoint(theta)
    set(svg.querySelector('[data-arc]'), { d: trigArc(theta) })
    set(svg.querySelector('[data-radius]'), { x2: p.x, y2: p.y })
    set(svg.querySelector('[data-point]'), { cx: p.x, cy: p.y })
    // P 到水平直径的高度就是 sin θ
    set(svg.querySelector('[data-height]'), { x1: p.x, y1: p.y, x2: p.x, y2: TRIG_C.cy })
    // 右栏同步描点
    const gx = trigX(theta)
    const gy = trigY(Math.sin(theta))
    set(svg.querySelector('[data-plot]'), { cx: gx, cy: gy })
    set(svg.querySelector('[data-drop]'), { x1: gx, y1: gy, x2: gx, y2: trigY(0) })
    set(svg.querySelector('[data-trace]'), { 'stroke-dashoffset': (1 - t).toFixed(3) })
  },
}

/* ---------- 指数与对数：y = aˣ 与 y = log_a x 互为反函数 ---------- */
const EL: Frame = { x0: -1.6, x1: 3.45, y0: -0.35, y1: 2.25 }
/** 底数在 0.5 与 2 之间来回 */
const elBase = (t: number) => 1.25 + 0.75 * Math.cos(Math.PI * t)
const elExp = (a: number) => (x: number) => Math.pow(a, x)
/** x ≤ 0 时对数无定义：用 −∞ 让 curve() 跳过这一段 */
const elLog = (a: number) => (x: number) =>
  x > 0 ? Math.log(x) / Math.log(a) : Number.NEGATIVE_INFINITY

const expLog: Specimen = {
  render: () => (
    <>
      {axis(EL)}
      {/* 对称轴 y = x：两条曲线互为反函数 */}
      <path className="sp-accent sp-dash sp-thin" d={curve((x) => x, EL, 48)} />
      <path data-exp className="sp-ink" d={curve(elExp(2), EL, 64)} />
      <path data-log className="sp-accent" d={curve(elLog(2), EL, 64)} />
      {/* 两条曲线恒过 (0,1) 与 (1,0) */}
      <circle className="sp-accent-fill" cx={fx(0, EL)} cy={fy(1, EL)} r={2.2} />
      <circle className="sp-accent-fill" cx={fx(1, EL)} cy={fy(0, EL)} r={2.2} />
    </>
  ),
  animate: (svg, t) => {
    const a = elBase(t)
    set(svg.querySelector('[data-exp]'), { d: curve(elExp(a), EL, 64) })
    set(svg.querySelector('[data-log]'), { d: curve(elLog(a), EL, 64) })
  },
}

/* ---------- 数列：项的散点与前 n 项和的阶梯 ---------- */
const SEQ_N = 10
/** 等比数列 aₙ = 0.8ⁿ，其无穷和为 0.8 / (1 − 0.8) = 4 */
const SEQ_Q = 0.8
const SEQ_SUM = SEQ_Q / (1 - SEQ_Q)
const seqTerm = (n: number) => Math.pow(SEQ_Q, n)
const seqPartial = (n: number) => {
  let s = 0
  for (let i = 1; i <= n; i++) s += seqTerm(i)
  return s
}
/** 左栏放项，右栏放部分和 */
const SEQ_L = panel(18, 78, 16, 74)
const SEQ_R = panel(86, 146, 16, 74)
const seqLx = (n: number) => SEQ_L.px((n - 0.5) / SEQ_N)
const seqLy = (a: number) => SEQ_L.py(a / 0.9)
const seqRx = (n: number) => SEQ_R.px((n - 0.5) / SEQ_N)
const seqRy = (s: number) => SEQ_R.py(s / (SEQ_SUM * 1.15))
/** 前 n 项和的阶梯：每一级的竖直落差正好是第 n 项 */
function seqStairs(): string {
  let d = `M${n1(seqRx(1))} ${n1(seqRy(0))}`
  for (let n = 1; n <= SEQ_N; n++) {
    const x = seqRx(n)
    const y = seqRy(seqPartial(n))
    d += `L${n1(x)} ${n1(y)}L${n1(seqRx(n + 0.5))} ${n1(y)}`
  }
  return d
}

const sequences: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => (
    <>
      {/* 左：项 aₙ = 0.8ⁿ 的散点，逐项趋于 0 */}
      <line className="sp-rule" x1={SEQ_L.l} y1={74} x2={SEQ_L.r} y2={74} />
      {Array.from({ length: SEQ_N }, (_, i) => {
        const n = i + 1
        return (
          <circle
            key={n}
            data-term={i}
            className="sp-accent-fill"
            cx={seqLx(n)}
            cy={seqLy(seqTerm(n))}
            r={2.2}
          />
        )
      })}
      {/* 右：前 n 项和 Sₙ 的阶梯，虚线是部分和的极限 S = 4 */}
      <line className="sp-rule" x1={SEQ_R.l} y1={74} x2={SEQ_R.r} y2={74} />
      <line
        className="sp-accent sp-dash sp-thin"
        x1={SEQ_R.l}
        y1={seqRy(SEQ_SUM)}
        x2={SEQ_R.r}
        y2={seqRy(SEQ_SUM)}
      />
      <path
        data-stairs
        className="sp-ink"
        pathLength={1}
        strokeDasharray="1 1"
        strokeDashoffset={0}
        d={seqStairs()}
      />
    </>
  ),
  animate: (svg, t) => {
    // 已经累加进去的项数（可以是小数，最后一项正好到位）
    const u = 1 + t * (SEQ_N - 1)
    for (let i = 0; i < SEQ_N; i++) {
      set(svg.querySelector(`[data-term="${i}"]`), { opacity: clamp01(u - i).toFixed(2) })
    }
    set(svg.querySelector('[data-stairs]'), {
      'stroke-dashoffset': (1 - u / SEQ_N).toFixed(3),
    })
  },
}

export const SPECIMENS_FOUNDATION: Record<string, Specimen> = {
  'basic-functions': basicFunctions,
  trigonometry: trigonometry,
  'exp-log': expLog,
  sequences: sequences,
}
