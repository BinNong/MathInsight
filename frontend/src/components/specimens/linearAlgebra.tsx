import {
  PX,
  TAU,
  arrow,
  axis,
  clamp01,
  fx,
  fy,
  lerp,
  n1,
  set,
  type Frame,
  type Specimen,
} from '../specimenKit'

/**
 * 线性代数的四枚标本：线性方程组、正交化与谱定理、奇异值分解、相似对角化。
 *
 * 画的都不是图标，而是这些模块里真实存在的数学对象：
 * - 两条直线与它们的交点：交点就是方程组的解；两线平行且不重合时无解，重合时解是一条直线
 * - 施密特正交化：v₂ 减去它在 u₁ 上的投影再归一化，u₁ ⊥ u₂ 处打上直角标记
 * - 奇异值分解：单位圆经 A 变成椭圆，椭圆主轴就是左奇异向量，半轴长就是奇异值
 * - 相似对角化：A = PΛP⁻¹：网格依次经过 P⁻¹、Λ、P 三步，沿特征向量方向只被伸缩
 */

/* ---------- 共用小工具：二维向量与 2×2 矩阵 ---------- */

interface Vec2 {
  x: number
  y: number
}

interface Mat2 {
  a: number
  b: number
  c: number
  d: number
}

const IDENTITY: Mat2 = { a: 1, b: 0, c: 0, d: 1 }

const applyMat = (m: Mat2, v: Vec2): Vec2 => ({
  x: m.a * v.x + m.b * v.y,
  y: m.c * v.x + m.d * v.y,
})

const scaleVec = (v: Vec2, k: number): Vec2 => ({ x: v.x * k, y: v.y * k })

const dotVec = (u: Vec2, v: Vec2): number => u.x * v.x + u.y * v.y

const unitVec = (v: Vec2): Vec2 => {
  const n = Math.hypot(v.x, v.y)
  return n > 1e-12 ? scaleVec(v, 1 / n) : { x: 0, y: 0 }
}

/** 矩阵乘积 */
const mulMat = (m: Mat2, n: Mat2): Mat2 => ({
  a: m.a * n.a + m.b * n.c,
  b: m.a * n.b + m.b * n.d,
  c: m.c * n.a + m.d * n.c,
  d: m.c * n.b + m.d * n.d,
})

/** 逆矩阵（2×2 的伴随矩阵公式） */
const invMat = (m: Mat2): Mat2 => {
  const det = m.a * m.d - m.b * m.c
  return { a: m.d / det, b: -m.b / det, c: -m.c / det, d: m.a / det }
}

/** 逐元素插值两个矩阵：让变换连续地长出来 */
const lerpMat = (m: Mat2, n: Mat2, t: number): Mat2 => ({
  a: lerp(m.a, n.a, t),
  b: lerp(m.b, n.b, t),
  c: lerp(m.c, n.c, t),
  d: lerp(m.d, n.d, t),
})

/* ---------- 线性方程组：两条直线与它们的交点 ---------- */

/** 绘图区：x 与 y 的比例与画布一致，所以直线不会看起来被压扁 */
const LS: Frame = { x0: -1.5, x1: 5.5, y0: -1, y1: 2.6 }

/** 把 ax + by = c 这条直线裁剪到绘图区，返回 SVG 路径 */
function clippedLine(a: number, b: number, c: number, f: Frame): string {
  const pts: Array<[number, number]> = []
  if (Math.abs(a) > 1e-9) {
    for (const y of [f.y0, f.y1]) {
      const x = (c - b * y) / a
      if (x >= f.x0 - 1e-9 && x <= f.x1 + 1e-9) pts.push([x, y])
    }
  }
  if (Math.abs(b) > 1e-9) {
    for (const x of [f.x0, f.x1]) {
      const y = (c - a * x) / b
      if (y >= f.y0 - 1e-9 && y <= f.y1 + 1e-9) pts.push([x, y])
    }
  }
  if (pts.length < 2) return ''
  let p0 = pts[0]
  let p1 = pts[1]
  let best = -1
  for (let i = 0; i < pts.length; i++) {
    for (let j = i + 1; j < pts.length; j++) {
      const d = (pts[i][0] - pts[j][0]) ** 2 + (pts[i][1] - pts[j][1]) ** 2
      if (d > best) {
        best = d
        p0 = pts[i]
        p1 = pts[j]
      }
    }
  }
  return `M${n1(fx(p0[0], f))} ${n1(fy(p0[1], f))}L${n1(fx(p1[0], f))} ${n1(fy(p1[1], f))}`
}

/** 无穷多解时，直线上的这些点就是无穷多个解 */
const LS_INFINITE: Array<[number, number]> = [
  [1.8, 2.2],
  [2.5, 1.5],
  [3.2, 0.8],
  [3.9, 0.1],
  [4.6, -0.6],
]

/**
 * 方程组 x + y = c₁ 与 x + b·y = c₂ 的演化：
 * - 阶段一（t < 0.42）：两条直线一起平移，交点沿直线移动
 * - 阶段二（0.42 ≤ t < 0.66）：第二条直线的法向 (1, b) 转向 (1, 1)，
 *   两线趋于平行，det = b − 1 → 0，解逃向无穷远
 * - 阶段三（t ≥ 0.66）：b = 1，两线平行；c₂ 滑向 c₁，先无解，再无穷多解
 */
const lsState = (t: number) => {
  const s1 = clamp01(t / 0.42)
  const c1 = lerp(3, 4, s1)
  let c2 = lerp(1, 0.6, s1)
  let b = -1
  if (t > 0.42) {
    const u = clamp01((t - 0.42) / 0.24)
    b = lerp(-1, 1, u * u)
  }
  if (t > 0.66) {
    const u = clamp01((t - 0.66) / 0.2)
    c2 = lerp(0.6, 4, u)
  }
  const det = b - 1
  const solvable = det < -1e-6
  const x = solvable ? (c1 * b - c2) / det : 0
  const y = solvable ? (c2 - c1) / det : 0
  const inView = x >= LS.x0 && x <= LS.x1 && y >= LS.y0 && y <= LS.y1
  return { c1, c2, b, x, y, solvable, inView }
}

const linearSystems: Specimen = {
  mode: 'loop',
  render: () => {
    const s = lsState(0)
    return (
      <>
        {axis(LS)}
        <path className="sp-ink" d={clippedLine(1, 1, s.c1, LS)} />
        <path data-line2 className="sp-accent" d={clippedLine(1, s.b, s.c2, LS)} />
        <circle data-point className="sp-accent-fill" cx={fx(s.x, LS)} cy={fy(s.y, LS)} r={2.8} />
        {/* 无解：⊘ 落在两条平行线之间 */}
        <g data-nosol opacity={0}>
          <circle className="sp-ink" cx={0} cy={0} r={5.2} />
          <line className="sp-ink" x1={-3.7} y1={-3.7} x2={3.7} y2={3.7} />
        </g>
        {/* 无穷多解：两线重合，直线上每个点都是解 */}
        <g data-infinite opacity={0}>
          {LS_INFINITE.map(([x, y], i) => (
            <circle key={i} className="sp-accent-fill" cx={fx(x, LS)} cy={fy(y, LS)} r={2} />
          ))}
        </g>
      </>
    )
  },
  animate: (svg, t) => {
    const s = lsState(t)
    set(svg.querySelector('[data-line2]'), { d: clippedLine(1, s.b, s.c2, LS) })
    set(svg.querySelector('[data-point]'), {
      cx: fx(s.x, LS),
      cy: fy(s.y, LS),
      opacity: s.solvable && s.inView ? '1' : '0',
    })
    // ⊘：两条线平行但不重合时，方程组无解
    const mid = (s.c1 + s.c2) / 2 - 2
    set(svg.querySelector('[data-nosol]'), {
      transform: `translate(${n1(fx(2, LS))} ${n1(fy(mid, LS))})`,
      opacity: (clamp01((t - 0.66) / 0.05) * (1 - clamp01((t - 0.79) / 0.07))).toFixed(3),
    })
    // 两线重合后，解集是整条直线
    set(svg.querySelector('[data-infinite]'), {
      opacity: clamp01((t - 0.86) / 0.06).toFixed(3),
    })
  },
}

/* ---------- 正交化与谱定理：施密特正交化 ---------- */

/** 左栏画原始向量 v₁=(1,1)、v₂=(1,0)，右栏画正交化后的 u₁、u₂ */
const ORG = { oxL: 32, oyL: 46, oxR: 106, oyR: 42, unit: 30 }
/** u₁ = v₁/‖v₁‖ = (1,1)/√2 在 svg 里的方向（svg 的 y 轴向下，取负） */
const ORG_U1 = { x: Math.sqrt(0.5), y: -Math.sqrt(0.5) }
/** u₂ = (1,−1)/√2 在 svg 里的方向 */
const ORG_U2 = { x: Math.sqrt(0.5), y: Math.sqrt(0.5) }

/** 左栏：v₁ 与 v₂ 之间的夹角弧（45°，不是直角） */
function orgArc(): string {
  let d = ''
  for (let i = 0; i <= 12; i++) {
    const a = (Math.PI / 4) * (i / 12)
    d += `${i === 0 ? 'M' : 'L'}${n1(ORG.oxL + 12 * Math.cos(a))} ${n1(ORG.oyL - 12 * Math.sin(a))}`
  }
  return d
}

/** 右栏：u₁ 与 u₂ 之间的直角标记 */
function orgMarker(): string {
  const k = 7
  const p1 = { x: ORG.oxR + ORG_U1.x * k, y: ORG.oyR + ORG_U1.y * k }
  const p2 = { x: p1.x + ORG_U2.x * k, y: p1.y + ORG_U2.y * k }
  const p3 = { x: ORG.oxR + ORG_U2.x * k, y: ORG.oyR + ORG_U2.y * k }
  return `M${n1(ORG.oxR)} ${n1(ORG.oyR)}L${n1(p1.x)} ${n1(p1.y)}L${n1(p2.x)} ${n1(p2.y)}L${n1(p3.x)} ${n1(p3.y)}`
}

/**
 * 右栏里那支向量怎么走：
 * - 阶段一（t < 0.42）：画的就是 v₂ 本身
 * - 阶段二（0.42 ≤ t < 0.8）：沿 u₁ 方向回退，等价于减去 v₂ 在 u₁ 上的投影，
 *   脚点（垂足）同步滑回原点，虚线段越来越短
 * - 阶段三（t ≥ 0.8）：归一化成单位向量 u₂，直角标记出现
 */
const orgState = (t: number) => {
  const u = ORG.unit
  const s2 = clamp01((t - 0.42) / 0.38)
  const s3 = clamp01((t - 0.8) / 0.2)
  let w: Vec2
  if (t < 0.42) {
    w = { x: u, y: 0 }
  } else if (t < 0.8) {
    w = { x: lerp(u, u / 2, s2), y: lerp(0, u / 2, s2) }
  } else {
    const len = lerp(u * Math.sqrt(0.5), u, s3)
    w = { x: ORG_U2.x * len, y: ORG_U2.y * len }
  }
  // w 在 u₁ 上的投影（脚点）
  const k = dotVec(w, ORG_U1)
  const proj = { x: k * ORG_U1.x, y: k * ORG_U1.y }
  return {
    tip: { x: ORG.oxR + w.x, y: ORG.oyR + w.y },
    foot: { x: ORG.oxR + proj.x, y: ORG.oyR + proj.y },
    marker: clamp01((t - 0.84) / 0.12),
    dash: 1 - clamp01((t - 0.8) / 0.08),
  }
}

const orthogonality: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => {
    const s = orgState(1)
    return (
      <>
        {/* 左栏：两个原始向量，夹角不是直角 */}
        <path
          className="sp-ink"
          d={arrow(ORG.oxL, ORG.oyL, ORG.oxL + ORG.unit, ORG.oyL - ORG.unit, 4.2)}
        />
        <path className="sp-ink" d={arrow(ORG.oxL, ORG.oyL, ORG.oxL + ORG.unit, ORG.oyL, 4.2)} />
        <path className="sp-accent sp-thin" d={orgArc()} />
        {/* 右栏：v₁ 的淡影与正交化后的 u₁ */}
        <path
          className="sp-faint sp-dash"
          d={arrow(ORG.oxR, ORG.oyR, ORG.oxR + ORG.unit, ORG.oyR - ORG.unit, 3.4)}
        />
        <path
          data-u1
          className="sp-accent sp-thin"
          d={arrow(
            ORG.oxR,
            ORG.oyR,
            ORG.oxR + ORG_U1.x * ORG.unit,
            ORG.oyR + ORG_U1.y * ORG.unit,
            4.2
          )}
        />
        <path
          data-vector
          className="sp-accent"
          d={arrow(ORG.oxR, ORG.oyR, s.tip.x, s.tip.y, 4.2)}
        />
        <line
          data-proj
          className="sp-accent sp-dash"
          x1={s.foot.x}
          y1={s.foot.y}
          x2={s.tip.x}
          y2={s.tip.y}
        />
        <path data-marker className="sp-accent sp-thin" opacity={0} d={orgMarker()} />
      </>
    )
  },
  animate: (svg, t) => {
    const s = orgState(t)
    set(svg.querySelector('[data-vector]'), {
      d: arrow(ORG.oxR, ORG.oyR, s.tip.x, s.tip.y, 4.2),
    })
    set(svg.querySelector('[data-proj]'), {
      x1: s.foot.x,
      y1: s.foot.y,
      x2: s.tip.x,
      y2: s.tip.y,
      opacity: s.dash.toFixed(3),
    })
    set(svg.querySelector('[data-marker]'), { opacity: s.marker.toFixed(3) })
  },
}

/* ---------- 奇异值分解：单位圆被拉成椭圆 ---------- */

const SVD_A: Mat2 = { a: 1.7, b: 0.3, c: 0.5, d: 0.9 }
const SVD_O = { x: 80, y: 44 }

/**
 * 2×2 矩阵的奇异值分解 A = U Σ Vᵀ：
 * 先算 AᵀA 的特征值（闭式解），σᵢ = √λᵢ；右奇异向量是 AᵀA 的特征向量，
 * 左奇异向量 uᵢ = A vᵢ / σᵢ。
 */
function svd2(m: Mat2): { sigma: [number, number]; u: [Vec2, Vec2]; v: [Vec2, Vec2] } {
  const p = m.a * m.a + m.c * m.c
  const q = m.a * m.b + m.c * m.d
  const r = m.b * m.b + m.d * m.d
  const tr = p + r
  const det = p * r - q * q
  const disc = Math.max(0, tr * tr - 4 * det)
  const l1 = (tr + Math.sqrt(disc)) / 2
  const l2 = Math.max(0, (tr - Math.sqrt(disc)) / 2)
  const s1 = Math.sqrt(l1)
  const s2 = Math.sqrt(l2)
  let v1: Vec2
  if (Math.abs(q) > 1e-12) {
    v1 = unitVec({ x: q, y: l1 - p })
  } else {
    v1 = p >= r ? { x: 1, y: 0 } : { x: 0, y: 1 }
  }
  const v2: Vec2 = { x: -v1.y, y: v1.x }
  const u1 = s1 > 1e-9 ? unitVec(applyMat(m, v1)) : { x: 1, y: 0 }
  const u2 = s2 > 1e-9 ? unitVec(applyMat(m, v2)) : { x: -u1.y, y: u1.x }
  return { sigma: [s1, s2], u: [u1, u2], v: [v1, v2] }
}

const SVD_FINAL = svd2(SVD_A)
const SVD_ANGLE_U = Math.atan2(SVD_FINAL.u[0].y, SVD_FINAL.u[0].x)
const SVD_ANGLE_V = Math.atan2(SVD_FINAL.v[0].y, SVD_FINAL.v[0].x)
/** 椭圆外接盒的半宽半高（椭圆的支撑函数） */
const SVD_BOX = {
  w: Math.hypot(SVD_FINAL.sigma[0] * SVD_FINAL.u[0].x, SVD_FINAL.sigma[1] * SVD_FINAL.u[1].x),
  h: Math.hypot(SVD_FINAL.sigma[0] * SVD_FINAL.u[0].y, SVD_FINAL.sigma[1] * SVD_FINAL.u[1].y),
}
/** 缩放：让终态的椭圆正好占满绘图区 */
const SVD_SCALE = 0.94 * Math.min((PX.r - PX.l) / (2 * SVD_BOX.w), (PX.b - PX.t) / (2 * SVD_BOX.h))

/**
 * 奇异值与奇异向量方向随 t 连续变化：t = 0 时退化成一个单位圆，
 * t = 1 时精确等于 A 的奇异值分解（Vᵀ 不改变圆，所以圆只由 Σ 与 U 决定）。
 */
const svdState = (t: number) => ({
  s1: lerp(1, SVD_FINAL.sigma[0], t),
  s2: lerp(1, SVD_FINAL.sigma[1], t),
  au: SVD_ANGLE_U * t,
  av: SVD_ANGLE_V * t,
})

/** 椭圆：R(au)·diag(σ₁,σ₂)·单位圆 */
function svdEllipse(t: number): string {
  const s = svdState(t)
  const cu = Math.cos(s.au)
  const su = Math.sin(s.au)
  let d = ''
  for (let i = 0; i <= 72; i++) {
    const phi = (TAU * i) / 72
    const x = cu * s.s1 * Math.cos(phi) - su * s.s2 * Math.sin(phi)
    const y = su * s.s1 * Math.cos(phi) + cu * s.s2 * Math.sin(phi)
    d += `${i === 0 ? 'M' : 'L'}${n1(SVD_O.x + x * SVD_SCALE)} ${n1(SVD_O.y - y * SVD_SCALE)}`
  }
  return `${d}Z`
}

/** 主轴：椭圆的两条半轴，端点正好落在椭圆上 */
const svdAxes = (t: number) => {
  const s = svdState(t)
  const cu = Math.cos(s.au)
  const su = Math.sin(s.au)
  return {
    p1: {
      x: SVD_O.x + cu * s.s1 * SVD_SCALE,
      y: SVD_O.y - su * s.s1 * SVD_SCALE,
    },
    p2: {
      x: SVD_O.x - su * s.s2 * SVD_SCALE,
      y: SVD_O.y - cu * s.s2 * SVD_SCALE,
    },
  }
}

/** 右奇异向量方向（椭圆主轴在原空间里的来源） */
function svdRightLines(t: number): string {
  const s = svdState(t)
  const cu = Math.cos(s.av)
  const su = Math.sin(s.av)
  const dirs: Array<[number, number]> = [
    [cu, su],
    [-su, cu],
  ]
  let d = ''
  for (const [dx, dy] of dirs) {
    d += `M${n1(SVD_O.x - dx * SVD_SCALE)} ${n1(SVD_O.y + dy * SVD_SCALE)}`
    d += `L${n1(SVD_O.x + dx * SVD_SCALE)} ${n1(SVD_O.y - dy * SVD_SCALE)}`
  }
  return d
}

const svd: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => {
    const a = svdAxes(1)
    return (
      <>
        <circle className="sp-rule sp-dash" cx={SVD_O.x} cy={SVD_O.y} r={SVD_SCALE} />
        <path data-right className="sp-accent sp-dash sp-thin" d={svdRightLines(1)} />
        <path data-ellipse className="sp-ink" d={svdEllipse(1)} />
        <path
          data-axis
          className="sp-accent"
          d={
            arrow(SVD_O.x, SVD_O.y, a.p1.x, a.p1.y, 4) + arrow(SVD_O.x, SVD_O.y, a.p2.x, a.p2.y, 4)
          }
        />
        <circle className="sp-accent-fill" cx={SVD_O.x} cy={SVD_O.y} r={2} />
      </>
    )
  },
  animate: (svg, t) => {
    const a = svdAxes(t)
    set(svg.querySelector('[data-ellipse]'), { d: svdEllipse(t) })
    set(svg.querySelector('[data-right]'), { d: svdRightLines(t) })
    set(svg.querySelector('[data-axis]'), {
      d: arrow(SVD_O.x, SVD_O.y, a.p1.x, a.p1.y, 4) + arrow(SVD_O.x, SVD_O.y, a.p2.x, a.p2.y, 4),
    })
  },
}

/* ---------- 相似对角化：A = PΛP⁻¹ 的三步 ---------- */

const DIA_A: Mat2 = { a: 1.5, b: 0.6, c: 0.2, d: 1.1 }
/** 绘图区：横竖比例几乎相同，剪切的角度才不会被改写 */
const DIA = { x0: -2.8, x1: 2.8, y0: -1.5, y1: 1.5 }
const DIA_O = { x: 80, y: 44 }
const diaX = (x: number) => DIA_O.x + (x / DIA.x1) * ((PX.r - PX.l) / 2)
const diaY = (y: number) => DIA_O.y - (y / DIA.y1) * ((PX.b - PX.t) / 2)

/** 2×2 矩阵的特征值与特征向量（闭式解） */
function eigen2(m: Mat2): { lambda: [number, number]; v: [Vec2, Vec2] } {
  const tr = m.a + m.d
  const det = m.a * m.d - m.b * m.c
  const disc = Math.max(0, tr * tr - 4 * det)
  const l1 = (tr + Math.sqrt(disc)) / 2
  const l2 = (tr - Math.sqrt(disc)) / 2
  const v1 = unitVec({ x: m.b, y: l1 - m.a })
  const v2 = unitVec({ x: m.b, y: l2 - m.a })
  return { lambda: [l1, l2], v: [v1, v2] }
}

const DIA_EIGEN = eigen2(DIA_A)
/** P：特征向量为列 */
const DIA_P: Mat2 = {
  a: DIA_EIGEN.v[0].x,
  b: DIA_EIGEN.v[1].x,
  c: DIA_EIGEN.v[0].y,
  d: DIA_EIGEN.v[1].y,
}
const DIA_PINV = invMat(DIA_P)
const DIA_LAMBDA: Mat2 = { a: DIA_EIGEN.lambda[0], b: 0, c: 0, d: DIA_EIGEN.lambda[1] }
/** 第二步：ΛP⁻¹ */
const DIA_STAGE2 = mulMat(DIA_LAMBDA, DIA_PINV)

/** 三个阶段：网格依次经过 P⁻¹、Λ、P，段与段之间留一小段停顿 */
const diaMatrix = (t: number): Mat2 => {
  if (t < 0.32) return lerpMat(IDENTITY, DIA_PINV, clamp01(t / 0.32))
  if (t < 0.36) return DIA_PINV
  if (t < 0.68) return lerpMat(DIA_PINV, DIA_STAGE2, clamp01((t - 0.36) / 0.32))
  if (t < 0.72) return DIA_STAGE2
  return lerpMat(DIA_STAGE2, DIA_A, clamp01((t - 0.72) / 0.28))
}

/** 单位方格上的 5×5 网格在矩阵 m 下的像 */
function diaGrid(m: Mat2): string {
  const lines = [-1, -0.5, 0, 0.5, 1]
  let d = ''
  for (const k of lines) {
    const a = applyMat(m, { x: -1, y: k })
    const b = applyMat(m, { x: 1, y: k })
    const c = applyMat(m, { x: k, y: -1 })
    const e = applyMat(m, { x: k, y: 1 })
    d += `M${n1(diaX(a.x))} ${n1(diaY(a.y))}L${n1(diaX(b.x))} ${n1(diaY(b.y))}`
    d += `M${n1(diaX(c.x))} ${n1(diaY(c.y))}L${n1(diaX(e.x))} ${n1(diaY(e.y))}`
  }
  return d
}

/** 两个特征方向（终态下 A 保持不变的方向） */
function diaEigenLines(): string {
  let d = ''
  for (const v of DIA_EIGEN.v) {
    d += `M${n1(diaX(-2.3 * v.x))} ${n1(diaY(-2.3 * v.y))}`
    d += `L${n1(diaX(2.3 * v.x))} ${n1(diaY(2.3 * v.y))}`
  }
  return d
}

const diagonalization: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => {
    const m = diaMatrix(1)
    const w1 = applyMat(m, DIA_EIGEN.v[0])
    const w2 = applyMat(m, DIA_EIGEN.v[1])
    return (
      <>
        <line className="sp-rule" x1={diaX(DIA.x0)} y1={DIA_O.y} x2={diaX(DIA.x1)} y2={DIA_O.y} />
        <line className="sp-rule" x1={DIA_O.x} y1={diaY(DIA.y0)} x2={DIA_O.x} y2={diaY(DIA.y1)} />
        <path data-grid className="sp-faint" d={diaGrid(m)} />
        <path data-eigen className="sp-accent sp-dash sp-thin" opacity={0} d={diaEigenLines()} />
        <path
          data-v1
          className="sp-accent"
          d={arrow(DIA_O.x, DIA_O.y, diaX(w1.x), diaY(w1.y), 4)}
        />
        <path
          data-v2
          className="sp-accent"
          d={arrow(DIA_O.x, DIA_O.y, diaX(w2.x), diaY(w2.y), 4)}
        />
      </>
    )
  },
  animate: (svg, t) => {
    const m = diaMatrix(t)
    const w1 = applyMat(m, DIA_EIGEN.v[0])
    const w2 = applyMat(m, DIA_EIGEN.v[1])
    set(svg.querySelector('[data-grid]'), { d: diaGrid(m) })
    set(svg.querySelector('[data-v1]'), {
      d: arrow(DIA_O.x, DIA_O.y, diaX(w1.x), diaY(w1.y), 4),
    })
    set(svg.querySelector('[data-v2]'), {
      d: arrow(DIA_O.x, DIA_O.y, diaX(w2.x), diaY(w2.y), 4),
    })
    // 特征方向在最后一步（矩阵接近 A）才亮出来
    set(svg.querySelector('[data-eigen]'), {
      opacity: clamp01((t - 0.72) / 0.18).toFixed(3),
    })
  },
}

export const SPECIMENS_LINEAR_ALGEBRA: Record<string, Specimen> = {
  'linear-systems': linearSystems,
  orthogonality: orthogonality,
  svd: svd,
  diagonalization: diagonalization,
}
