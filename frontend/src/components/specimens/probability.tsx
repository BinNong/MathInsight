import {
  PX,
  TAU,
  arrow,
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
 * 概率与统计的五枚标本。
 *
 * 画的都是这些模块里真实存在的数学对象：
 * - 贝叶斯：先验 × 似然 = 后验（后验众数是两者的加权平均）
 * - 协方差：相关系数 ρ 从 0 变到 0.95，协方差椭圆随之变扁、散点随之聚拢
 * - 置信区间：样本量 n 增大，区间半宽 1.96σ/√n 变窄，估计值同时向真值靠拢
 * - 回归与方差分析：直线从过重心的一条水平线转到最小二乘线，残差平方和单调变小
 * - 马尔可夫链：分布按 π ← πP 一步步走向平稳分布
 *
 * 全部使用确定性计算（解析式或固定种子的伪随机序列），每次渲染完全一致。
 */

/* ---------- 小工具 ---------- */

/** px 空间里的折线 */
function poly(pts: [number, number][]): string {
  let d = ''
  pts.forEach(([x, y], i) => {
    d += `${i === 0 ? 'M' : 'L'}${n1(x)} ${n1(y)}`
  })
  return d
}

/** 在 px 区间上采样一条曲线 */
function sample(fn: (x: number) => number, x0: number, x1: number, steps = 60): string {
  const pts: [number, number][] = []
  for (let i = 0; i <= steps; i++) {
    const x = x0 + ((x1 - x0) * i) / steps
    pts.push([x, fn(x)])
  }
  return poly(pts)
}

/* ---------- 贝叶斯公式：先验 × 似然 → 后验 ---------- */
const BAY: Frame = { x0: 0, x1: 1, y0: 0, y1: 1.15 }
/** 先验 N(0.32, 0.19²) */
const bayPrior = (t: number) => 0.9 * Math.exp(-((t - 0.32) ** 2) / (2 * 0.19 ** 2))
/** 似然 L(t)：观测落在 θ₀ = 0.72 */
const bayLik = (t: number) => 0.95 * Math.exp(-((t - 0.72) ** 2) / (2 * 0.13 ** 2))

/**
 * 后验 ∝ 先验 × 似然^α。
 * α = 0 时就是先验，α = 1 时就是真正的后验——这一段"降温路径"让更新过程连续可见。
 */
function bayPosterior(alpha: number): (t: number) => number {
  const raw = (t: number) => bayPrior(t) * Math.pow(bayLik(t), alpha)
  let peak = 0
  for (let i = 0; i <= 240; i++) {
    const v = raw(i / 240)
    if (v > peak) peak = v
  }
  const scale = peak > 0 ? 0.9 / peak : 0
  return (t: number) => raw(t) * scale
}

/** 后验众数：两个高斯之积的众数是精度的加权平均 */
function bayMode(alpha: number): number {
  const p = 1 / 0.19 ** 2
  const l = alpha / 0.13 ** 2
  return (0.32 * p + 0.72 * l) / (p + l)
}

const bayes: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => {
    const post = bayPosterior(1)
    const mode = bayMode(1)
    return (
      <>
        <line className="sp-rule" x1={PX.l} y1={fy(0, BAY)} x2={PX.r} y2={fy(0, BAY)} />
        {/* 观测值 θ₀ = 0.72 */}
        <line
          className="sp-rule sp-dash"
          x1={fx(0.72, BAY)}
          y1={PX.t}
          x2={fx(0.72, BAY)}
          y2={fy(0, BAY)}
        />
        {/* 先验 */}
        <path className="sp-ink" d={curve(bayPrior, BAY, 64)} />
        {/* 似然 */}
        <path className="sp-accent sp-thin sp-dash" d={curve(bayLik, BAY, 64)} />
        {/* 后验 = 先验 × 似然（归一化后） */}
        <path data-bay-post className="sp-accent" d={curve(post, BAY, 64)} />
        {/* 先验众数与后验众数：后者被数据拉向观测值 */}
        <circle className="sp-ink-fill" cx={fx(0.32, BAY)} cy={fy(bayPrior(0.32), BAY)} r={2} />
        <circle
          data-bay-mode
          className="sp-accent-fill"
          cx={fx(mode, BAY)}
          cy={fy(post(mode), BAY)}
          r={2.4}
        />
      </>
    )
  },
  animate: (svg, t) => {
    const post = bayPosterior(t)
    const mode = bayMode(t)
    set(svg.querySelector('[data-bay-post]'), { d: curve(post, BAY, 64) })
    set(svg.querySelector('[data-bay-mode]'), { cx: fx(mode, BAY), cy: fy(post(mode), BAY) })
  },
}

/* ---------- 协方差与相关系数 ---------- */
const COV = { cx: 80, cy: 45, s: 15, k: 2 }
/** 固定种子的伪随机正态数（LCG + Box–Muller），保证每次渲染完全一致 */
function covNoise(count: number): [number, number][] {
  let seed = 2429
  const rand = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 4294967296
  }
  const out: [number, number][] = []
  for (let i = 0; i < count; i++) {
    const u1 = Math.max(rand(), 1e-12)
    const u2 = rand()
    const r = Math.sqrt(-2 * Math.log(u1))
    out.push([r * Math.cos(TAU * u2), r * Math.sin(TAU * u2)])
  }
  return out
}
const COV_POINTS = covNoise(22)
/**
 * 相关系数 ρ 下的散点：x = u，y = ρu + √(1−ρ²)v。
 * Cov = ρ，Var(x) = Var(y) = 1，所以相关系数恰好是 ρ；
 * ρ → 1 时散点落到 y = x 这条主轴上。
 * 画的时候把两个坐标对调（关于对角线反射，相关系数不变），
 * 这样纵向的离群点少一些，散点云不会顶到画布上沿。
 */
function covPoint(u: number, v: number, rho: number): [number, number] {
  const s = Math.sqrt(Math.max(0, 1 - rho * rho))
  const xm = u
  const ym = rho * u + s * v
  return [COV.cx + COV.s * ym, COV.cy - COV.s * xm]
}

const covariance: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => {
    const rho = 0.95
    return (
      <>
        <line className="sp-rule" x1={PX.l} y1={COV.cy} x2={PX.r} y2={COV.cy} />
        <line className="sp-rule" x1={COV.cx} y1={PX.t} x2={COV.cx} y2={PX.b} />
        {/* 主轴方向：协方差椭圆的长轴，也是数据的最大方差方向 */}
        <line
          className="sp-rule"
          x1={COV.cx - 31}
          y1={COV.cy + 31}
          x2={COV.cx + 31}
          y2={COV.cy - 31}
        />
        <ellipse
          data-cov-ellipse
          className="sp-ink sp-thin"
          cx={COV.cx}
          cy={COV.cy}
          rx={COV.s * COV.k * Math.sqrt(1 + rho)}
          ry={COV.s * COV.k * Math.sqrt(1 - rho)}
          transform={`rotate(-45 ${COV.cx} ${COV.cy})`}
        />
        {COV_POINTS.map(([u, v], i) => {
          const [x, y] = covPoint(u, v, rho)
          return <circle key={i} data-cov-pt={i} className="sp-accent-fill" cx={x} cy={y} r={1.6} />
        })}
      </>
    )
  },
  animate: (svg, t) => {
    const rho = 0.95 * t
    set(svg.querySelector('[data-cov-ellipse]'), {
      rx: COV.s * COV.k * Math.sqrt(1 + rho),
      ry: COV.s * COV.k * Math.sqrt(1 - rho),
    })
    COV_POINTS.forEach(([u, v], i) => {
      const [x, y] = covPoint(u, v, rho)
      set(svg.querySelector(`[data-cov-pt="${i}"]`), { cx: x, cy: y })
    })
  },
}

/* ---------- 置信区间：样本量越大，区间越窄 ---------- */
const CI = { mu: 80, sigma: 14, base: 42, peak: 22, rowTop: 46.5, rowGap: 3.2 }
/** 各次抽样的估计值相对真值的偏移（以标准误为单位，固定不变） */
const CI_D = [0.15, -0.75, 1.4, -2.15, 0.5, 1.9, -1.1, 0.95, 2.35]
/** 样本量：n = 1 增加到 n = 25 */
const ciN = (t: number) => Math.exp(lerp(Math.log(1), Math.log(25), t))
/** 区间半宽 1.96σ/√n 与估计值 μ + d·σ/√n */
function ciRow(d: number, n: number) {
  const root = Math.sqrt(n)
  const center = CI.mu + (CI.sigma * d) / root
  const half = (1.96 * CI.sigma) / root
  return { center, left: center - half, right: center + half }
}
/** 区间画成一根带端帽的横线 */
function ciWhisker(left: number, right: number, y: number): string {
  return (
    `M${n1(left)} ${n1(y - 1.1)}L${n1(left)} ${n1(y + 1.1)}` +
    `M${n1(left)} ${n1(y)}L${n1(right)} ${n1(y)}` +
    `M${n1(right)} ${n1(y - 1.1)}L${n1(right)} ${n1(y + 1.1)}`
  )
}

const confidenceInterval: Specimen = {
  mode: 'once',
  rest: 0,
  render: () => {
    const n = ciN(0)
    return (
      <>
        {/* 总体分布与真值 */}
        <line className="sp-rule" x1={PX.l} y1={CI.base} x2={PX.r} y2={CI.base} />
        <path
          className="sp-ink"
          d={sample(
            (x) =>
              CI.base - (CI.base - CI.peak) * Math.exp(-((x - CI.mu) ** 2) / (2 * CI.sigma ** 2)),
            PX.l,
            PX.r
          )}
        />
        {/* 真值 μ：贯穿全图，区间盖住它就是覆盖了真值 */}
        <line className="sp-rule sp-dash" x1={CI.mu} y1={12} x2={CI.mu} y2={76} />
        {/* 样本均值：随 n 增大向 μ 靠拢 */}
        <line data-ci-mean className="sp-ink sp-thin" x1={CI.mu} y1={12} x2={CI.mu} y2={CI.base} />
        {/* 各次抽样给出的置信区间：多数覆盖真值，少数没有 */}
        {CI_D.map((d, i) => {
          const row = ciRow(d, n)
          const y = CI.rowTop + i * CI.rowGap
          const covers = Math.abs(d) <= 1.96
          return (
            <path
              key={i}
              data-ci-row={i}
              className={covers ? 'sp-accent' : 'sp-accent sp-dash'}
              d={ciWhisker(row.left, row.right, y)}
            />
          )
        })}
      </>
    )
  },
  animate: (svg, t) => {
    const n = ciN(t)
    const mean = CI_D.reduce((s, d) => s + d, 0) / CI_D.length
    const center = CI.mu + (CI.sigma * mean) / Math.sqrt(n)
    set(svg.querySelector('[data-ci-mean]'), { x1: center, x2: center })
    CI_D.forEach((d, i) => {
      const row = ciRow(d, n)
      const y = CI.rowTop + i * CI.rowGap
      set(svg.querySelector(`[data-ci-row="${i}"]`), { d: ciWhisker(row.left, row.right, y) })
    })
  },
}

/* ---------- 回归与方差分析：最小二乘线与残差平方 ---------- */
const REG = { l: 18, r: 142, t: 16, b: 52, x0: 0, x1: 10, y0: 0, y1: 0.95 }
const REG_DATA: [number, number][] = [
  [0.5, 0.2175],
  [1.5, 0.1425],
  [2.5, 0.3375],
  [3.5, 0.3325],
  [4.5, 0.5575],
  [5.5, 0.4625],
  [6.5, 0.6275],
  [7.5, 0.6425],
  [8.5, 0.8375],
  [9.5, 0.7725],
]
const regPx = (x: number) => REG.l + ((x - REG.x0) / (REG.x1 - REG.x0)) * (REG.r - REG.l)
const regPy = (y: number) => REG.b - ((y - REG.y0) / (REG.y1 - REG.y0)) * (REG.b - REG.t)
const REG_XBAR = REG_DATA.reduce((s, d) => s + d[0], 0) / REG_DATA.length
const REG_YBAR = REG_DATA.reduce((s, d) => s + d[1], 0) / REG_DATA.length
/** 最小二乘斜率 b = Σ(x−x̄)(y−ȳ) / Σ(x−x̄)² */
const REG_SLOPE =
  REG_DATA.reduce((s, d) => s + (d[0] - REG_XBAR) * (d[1] - REG_YBAR), 0) /
  REG_DATA.reduce((s, d) => s + (d[0] - REG_XBAR) ** 2, 0)
/** 过重心的斜率为 m 的直线 */
const regFit = (m: number, x: number) => REG_YBAR + m * (x - REG_XBAR)

/** 给定斜率时，直线、残差与残差方块的位置 */
function regState(m: number) {
  return {
    line: {
      x1: regPx(REG.x0),
      y1: regPy(regFit(m, REG.x0)),
      x2: regPx(REG.x1),
      y2: regPy(regFit(m, REG.x1)),
    },
    residuals: REG_DATA.map(([x, y]) => {
      const r = y - regFit(m, x)
      return { x: regPx(x), top: regPy(y), foot: regPy(regFit(m, x)), r }
    }),
    squares: REG_DATA.map(([x], i) => {
      const r = REG_DATA[i][1] - regFit(m, REG_DATA[i][0])
      const side = Math.min(15, Math.abs(r) * 40)
      return { x: regPx(x) - side / 2, y: REG.b, width: side, height: side }
    }),
  }
}

const regressionAnova: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => {
    const st = regState(REG_SLOPE)
    return (
      <>
        <line className="sp-rule" x1={PX.l} y1={REG.b} x2={PX.r} y2={REG.b} />
        <line className="sp-rule" x1={REG.l} y1={REG.t} x2={REG.l} y2={REG.b} />
        {/* 最小二乘直线：永远过散点的重心 */}
        <line data-reg-line className="sp-ink" {...st.line} />
        <circle className="sp-ink-fill" cx={regPx(REG_XBAR)} cy={regPy(REG_YBAR)} r={1.8} />
        {/* 残差：散点到拟合直线的竖直距离 */}
        {st.residuals.map((r, i) => (
          <line
            key={`r${i}`}
            data-reg-res={i}
            className="sp-accent sp-thin sp-dash"
            x1={r.x}
            y1={r.top}
            x2={r.x}
            y2={r.foot}
          />
        ))}
        {/* 残差平方：边长为 |r| 的方块，面积之和就是残差平方和 */}
        {st.squares.map((s, i) => (
          <rect
            key={`s${i}`}
            data-reg-sq={i}
            className="sp-rect"
            x={s.x}
            y={s.y}
            width={s.width}
            height={s.height}
            rx={0.6}
          />
        ))}
        {REG_DATA.map(([x, y], i) => (
          <circle key={`p${i}`} className="sp-accent-fill" cx={regPx(x)} cy={regPy(y)} r={1.9} />
        ))}
      </>
    )
  },
  animate: (svg, t) => {
    const st = regState(REG_SLOPE * t)
    set(svg.querySelector('[data-reg-line]'), st.line)
    st.residuals.forEach((r, i) => {
      set(svg.querySelector(`[data-reg-res="${i}"]`), {
        x1: r.x,
        y1: r.top,
        x2: r.x,
        y2: r.foot,
      })
    })
    st.squares.forEach((s, i) => {
      set(svg.querySelector(`[data-reg-sq="${i}"]`), {
        x: s.x,
        y: s.y,
        width: s.width,
        height: s.height,
      })
    })
  },
}

/* ---------- 马尔可夫链：分布一步步走向平稳分布 ---------- */
const MC_P = [
  [0, 0.7, 0.3],
  [0.5, 0, 0.5],
  [0.4, 0.6, 0],
]
const MC_NODES: [number, number][] = [
  [34, 18],
  [112, 18],
  [73, 50],
]
const MC_NAMES = ['A', 'B', 'C']
/**
 * 每条无序边拆成两个方向。
 * side 表示这条箭头落在"小编号 → 大编号"这个标准方向的哪一侧（+1 / −1）。
 */
const MC_EDGES: { from: number; to: number; side: number }[] = [
  { from: 0, to: 1, side: 1 },
  { from: 1, to: 0, side: -1 },
  { from: 0, to: 2, side: 1 },
  { from: 2, to: 0, side: -1 },
  { from: 1, to: 2, side: 1 },
  { from: 2, to: 1, side: -1 },
]
const MC_BAR = { base: 76, w: 18, h: 30 }
/** π ← πP */
function mcStep(pi: number[]): number[] {
  return pi.map((_, i) => pi.reduce((s, v, j) => s + v * MC_P[j][i], 0))
}
/** 平稳分布：把链跑很多步收敛出来 */
const MC_STATIONARY = (() => {
  let pi = [1 / 3, 1 / 3, 1 / 3]
  for (let k = 0; k < 400; k++) pi = mcStep(pi)
  return pi
})()
/** 前若干步的分布 */
const MC_PATH: number[][] = (() => {
  const out: number[][] = [[0.7, 0.2, 0.1]]
  for (let k = 1; k <= 14; k++) out.push(mcStep(out[k - 1]))
  return out
})()
/** t ∈ [0,1] 对应的分布（步与步之间线性插值） */
function mcDist(t: number): number[] {
  const u = clamp01(t) * 14
  const k = Math.min(13, Math.floor(u))
  const f = u - k
  return MC_PATH[k].map((v, i) => lerp(v, MC_PATH[k + 1][i], f))
}
/** 状态节点的半径随概率长大 */
const mcRadius = (p: number) => 6 + 4.5 * p
/** 转移箭头：沿节点连线，避开节点本身 */
function mcEdge(i: number, j: number, offset: number, ri: number, rj: number): string {
  const [x1, y1] = MC_NODES[i]
  const [x2, y2] = MC_NODES[j]
  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy)
  const ux = dx / len
  const uy = dy / len
  const px = -uy
  const py = ux
  const ax = x1 + ux * (ri + 3) + px * offset
  const ay = y1 + uy * (ri + 3) + py * offset
  const bx = x2 - ux * (rj + 4.5) + px * offset
  const by = y2 - uy * (rj + 4.5) + py * offset
  return arrow(ax, ay, bx, by, 3.2)
}
/** 转移概率标注的位置：统一以该无序对的标准方向为基准，两条标注分列两侧 */
function mcLabelPos(from: number, to: number, side: number): [number, number] {
  const [a, b] = from < to ? [from, to] : [to, from]
  const [x1, y1] = MC_NODES[a]
  const [x2, y2] = MC_NODES[b]
  const dx = x2 - x1
  const dy = y2 - y1
  const len = Math.hypot(dx, dy)
  const px = -dy / len
  const py = dx / len
  return [(x1 + x2) / 2 + px * side * 8.5, (y1 + y2) / 2 + py * side * 8.5]
}

const markovChain: Specimen = {
  mode: 'once',
  rest: 1,
  render: () => {
    const pi = mcDist(1)
    const radii = pi.map(mcRadius)
    return (
      <>
        {/* 转移箭头 */}
        {MC_EDGES.map((e, k) => (
          <path
            key={`e${k}`}
            data-mc-edge={k}
            className="sp-ink sp-thin"
            d={mcEdge(e.from, e.to, 3.6, radii[e.from], radii[e.to])}
          />
        ))}
        {/* 转移概率 */}
        {MC_EDGES.map((e, k) => {
          const [x, y] = mcLabelPos(e.from, e.to, e.side)
          return (
            <text
              key={`l${k}`}
              data-mc-label={k}
              className="sp-accent-fill"
              x={x}
              y={y + 1.8}
              fontSize={5}
              textAnchor="middle"
            >
              {MC_P[e.from][e.to].toFixed(1)}
            </text>
          )
        })}
        {/* 状态节点：半径就是该状态的概率 */}
        {MC_NODES.map(([x, y], i) => (
          <circle key={`n${i}`} data-mc-node={i} className="sp-node" cx={x} cy={y} r={radii[i]} />
        ))}
        {MC_NODES.map(([x, y], i) => (
          <text
            key={`t${i}`}
            x={x}
            y={y + 2}
            fontSize={6}
            textAnchor="middle"
            style={{ fill: 'var(--ink-3)' }}
          >
            {MC_NAMES[i]}
          </text>
        ))}
        {/* 平稳分布的参考高度 */}
        {MC_NODES.map(([x], i) => (
          <line
            key={`s${i}`}
            data-mc-tick={i}
            className="sp-accent sp-dash sp-thin"
            x1={x - MC_BAR.w / 2}
            y1={MC_BAR.base - MC_BAR.h * MC_STATIONARY[i]}
            x2={x + MC_BAR.w / 2}
            y2={MC_BAR.base - MC_BAR.h * MC_STATIONARY[i]}
          />
        ))}
        {/* 当前分布 */}
        <line className="sp-rule" x1={20} y1={MC_BAR.base} x2={126} y2={MC_BAR.base} />
        {MC_NODES.map(([x], i) => {
          const h = MC_BAR.h * pi[i]
          return (
            <rect
              key={`b${i}`}
              data-mc-bar={i}
              className="sp-rect"
              x={x - MC_BAR.w / 2}
              y={MC_BAR.base - h}
              width={MC_BAR.w}
              height={h}
              rx={1.4}
            />
          )
        })}
      </>
    )
  },
  animate: (svg, t) => {
    const pi = mcDist(t)
    const radii = pi.map(mcRadius)
    MC_EDGES.forEach((e, k) => {
      set(svg.querySelector(`[data-mc-edge="${k}"]`), {
        d: mcEdge(e.from, e.to, 3.6, radii[e.from], radii[e.to]),
      })
    })
    MC_NODES.forEach((_, i) => {
      set(svg.querySelector(`[data-mc-node="${i}"]`), { r: radii[i] })
      const h = MC_BAR.h * pi[i]
      set(svg.querySelector(`[data-mc-bar="${i}"]`), {
        y: MC_BAR.base - h,
        height: h,
      })
    })
  },
}

export const SPECIMENS_PROBABILITY: Record<string, Specimen> = {
  bayes: bayes,
  covariance: covariance,
  'confidence-interval': confidenceInterval,
  'regression-anova': regressionAnova,
  'markov-chain': markovChain,
}
