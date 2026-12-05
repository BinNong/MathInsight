import { useEffect, useMemo, useRef, useState } from 'react'
import { renderLatex } from '../utils/latex'
import './TangentEnvelope.css'

/**
 * 图版：切线包络
 *
 * 曲线不直接画出来。一个动点沿它走，每走一步就留下那一点的切线；
 * 切线越积越多，曲线作为这族切线的包络自己"浮现"出来。
 * 用户可以拖动动点亲手画，也可以用方向键移动。
 *
 * 几何全部在这里现算：采样 → 弧长参数化 → 等弧长取切线，
 * 所以换成任何一条参数曲线都只需要提供 point(u)。
 */

export interface EnvelopeCurve {
  id: string
  name: string
  /** KaTeX 公式 */
  tex: string
  /** 一句话数学文化注解 */
  note: string
  /** u ∈ [0,1] → 数学坐标 (x, y)，y 轴向上 */
  point: (u: number) => [number, number]
  /** 视图范围 [xmin, xmax, ymin, ymax] */
  view: [number, number, number, number]
}

const TAU = Math.PI * 2

const ENVELOPE_CURVES: readonly EnvelopeCurve[] = [
  {
    id: 'cardioid',
    name: '心形线',
    tex: 'r = 1 + \\sin\\theta',
    note: '咖啡杯内壁的那道焦散线',
    point: (u) => {
      const t = -Math.PI / 2 + TAU * u
      const r = 1 + Math.sin(t)
      return [r * Math.cos(t), r * Math.sin(t)]
    },
    view: [-1.5, 1.5, -0.35, 2.15],
  },
  {
    id: 'rose',
    name: '玫瑰线',
    tex: 'r = \\sin 3\\theta',
    note: '极坐标里的三瓣花',
    point: (u) => {
      const t = Math.PI * u
      const r = Math.sin(3 * t)
      return [r * Math.cos(t), r * Math.sin(t)]
    },
    view: [-1.15, 1.15, -1.15, 1.15],
  },
  {
    id: 'catenary',
    name: '悬链线',
    tex: 'y = \\cosh x',
    note: '自然垂下的链条，不是抛物线',
    point: (u) => {
      const x = -1.7 + 3.4 * u
      return [x, Math.cosh(x)]
    },
    view: [-1.9, 1.9, -0.1, 3.0],
  },
  {
    id: 'gaussian',
    name: '正态曲线',
    tex: 'f(x) = e^{-x^2/2}',
    note: '中心极限定理的归宿',
    point: (u) => {
      const x = -3 + 6 * u
      return [x, Math.exp((-x * x) / 2)]
    },
    view: [-3.3, 3.3, -0.08, 1.15],
  },
  {
    id: 'astroid',
    name: '星形线',
    tex: 'x^{2/3} + y^{2/3} = 1',
    note: '墙角滑落的梯子，交织出的四尖包络',
    point: (u) => {
      const t = TAU * u
      return [Math.cos(t) ** 3, Math.sin(t) ** 3]
    },
    view: [-1.18, 1.18, -1.18, 1.18],
  },
  {
    id: 'spiral',
    name: '对数螺线',
    tex: 'r = e^{0.16\\theta}',
    note: '伯努利墓碑上的「纵使变化，依然故我」',
    point: (u) => {
      const t = -2.5 * Math.PI + 5.2 * Math.PI * u
      const r = Math.exp(0.16 * t)
      return [r * Math.cos(t), r * Math.sin(t)]
    },
    view: [-4.2, 4.2, -3.8, 3.8],
  },
]

const W = 480
const H = 360
const PAD = 34
const SAMPLES = 720
const LINE_COUNT = 84
/** 切线半长（像素）：足够长才能让相邻切线交出包络 */
const LINE_HALF = 66

const DRAW_MS = 7200
const GLIDE_MS = 5200
const HOLD_MS = 2600
/** 松手或停键后，过多久让动点自己接着走 */
const IDLE_MS = 2600
/** 用户操作后，过多久才恢复自动轮播 */
const AUTO_RESUME_MS = 16000

interface Geometry {
  xs: Float64Array
  ys: Float64Array
  /** 累积弧长 */
  cum: Float64Array
  length: number
  /** 曲线折线路径 */
  path: string
  /** 等弧长切线：[x1, y1, x2, y2] × LINE_COUNT */
  lines: Float64Array
  /** 网格线在 SVG 里的位置 */
  gridX: number[]
  gridY: number[]
  /** 坐标轴在 SVG 里的位置（不在视图内则为 null） */
  axisX: number | null
  axisY: number | null
  toMath: (sx: number, sy: number) => [number, number]
}

function niceStep(span: number, target: number): number {
  const raw = span / target
  const mag = Math.pow(10, Math.floor(Math.log10(raw)))
  const norm = raw / mag
  const step = norm < 1.5 ? 1 : norm < 3.5 ? 2 : norm < 7.5 ? 5 : 10
  return step * mag
}

function buildGeometry(curve: EnvelopeCurve): Geometry {
  const [xmin, xmax, ymin, ymax] = curve.view
  const scale = Math.min((W - 2 * PAD) / (xmax - xmin), (H - 2 * PAD) / (ymax - ymin))
  const cx = (xmin + xmax) / 2
  const cy = (ymin + ymax) / 2
  const sx = (x: number) => W / 2 + (x - cx) * scale
  const sy = (y: number) => H / 2 - (y - cy) * scale

  const xs = new Float64Array(SAMPLES)
  const ys = new Float64Array(SAMPLES)
  const cum = new Float64Array(SAMPLES)
  for (let i = 0; i < SAMPLES; i++) {
    const [x, y] = curve.point(i / (SAMPLES - 1))
    xs[i] = sx(x)
    ys[i] = sy(y)
    if (i > 0) cum[i] = cum[i - 1] + Math.hypot(xs[i] - xs[i - 1], ys[i] - ys[i - 1])
  }
  const length = cum[SAMPLES - 1]

  let path = ''
  for (let i = 0; i < SAMPLES; i++) {
    path += `${i === 0 ? 'M' : 'L'}${xs[i].toFixed(2)} ${ys[i].toFixed(2)}`
  }

  const lines = new Float64Array(LINE_COUNT * 4)
  for (let k = 0; k < LINE_COUNT; k++) {
    const p = locate({ xs, ys, cum }, length, ((k + 0.5) * length) / LINE_COUNT)
    lines[k * 4] = p.x - p.dx * LINE_HALF
    lines[k * 4 + 1] = p.y - p.dy * LINE_HALF
    lines[k * 4 + 2] = p.x + p.dx * LINE_HALF
    lines[k * 4 + 3] = p.y + p.dy * LINE_HALF
  }

  const stepX = niceStep(xmax - xmin, 8)
  const stepY = niceStep(ymax - ymin, 6)
  const gridX: number[] = []
  const gridY: number[] = []
  for (let x = Math.ceil(xmin / stepX) * stepX; x <= xmax; x += stepX) gridX.push(sx(x))
  for (let y = Math.ceil(ymin / stepY) * stepY; y <= ymax; y += stepY) gridY.push(sy(y))

  return {
    xs,
    ys,
    cum,
    length,
    path,
    lines,
    gridX,
    gridY,
    axisX: xmin <= 0 && xmax >= 0 ? sx(0) : null,
    axisY: ymin <= 0 && ymax >= 0 ? sy(0) : null,
    toMath: (px, py) => [(px - W / 2) / scale + cx, (H / 2 - py) / scale + cy],
  }
}

interface CurvePoint {
  x: number
  y: number
  /** 单位切向量 */
  dx: number
  dy: number
}

/** 弧长 s 处的位置与切向（二分查找所在采样段后线性插值） */
function locate(geo: Pick<Geometry, 'xs' | 'ys' | 'cum'>, length: number, s: number): CurvePoint {
  const clamped = Math.min(length, Math.max(0, s))
  let lo = 0
  let hi = SAMPLES - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (geo.cum[mid] <= clamped) lo = mid
    else hi = mid
  }
  const seg = geo.cum[hi] - geo.cum[lo]
  const t = seg > 0 ? Math.min(1, Math.max(0, (clamped - geo.cum[lo]) / seg)) : 0
  const dx = geo.xs[hi] - geo.xs[lo]
  const dy = geo.ys[hi] - geo.ys[lo]
  const len = Math.hypot(dx, dy)
  return {
    x: geo.xs[lo] + dx * t,
    y: geo.ys[lo] + dy * t,
    // 尖点处相邻采样点几乎重合，方向仍由差分给出（心形线尖点处是竖直方向）
    dx: len > 0 ? dx / len : 1,
    dy: len > 0 ? dy / len : 0,
  }
}

/** 离 (px, py) 最近的曲线位置；给出 center 时只在它附近找，避免在自交处"瞬移" */
function nearest(geo: Geometry, px: number, py: number, center: number | null): number {
  const window = center === null ? Infinity : geo.length * 0.12
  let best = center ?? 0
  let bestDist = Infinity
  for (let i = 0; i < SAMPLES; i++) {
    if (Math.abs(geo.cum[i] - (center ?? 0)) > window) continue
    const dist = (geo.xs[i] - px) ** 2 + (geo.ys[i] - py) ** 2
    if (dist < bestDist) {
      bestDist = dist
      best = geo.cum[i]
    }
  }
  return best
}

function easeInOut(p: number): number {
  return p * p * (3 - 2 * p)
}

type Phase = 'draw' | 'glide' | 'hold' | 'manual'

interface EnvelopeProps {
  /** plate：首屏的完整图版；ambient：只做背景装饰，不可交互 */
  variant?: 'plate' | 'ambient'
}

export default function TangentEnvelope({ variant = 'plate' }: EnvelopeProps) {
  const ambient = variant === 'ambient'
  const [index, setIndex] = useState(0)
  const [epoch, setEpoch] = useState(0)
  const [paused, setPaused] = useState(false)
  const pausedRef = useRef(false)
  pausedRef.current = paused

  const curve = ENVELOPE_CURVES[index]
  const geo = useMemo(() => buildGeometry(curve), [curve])
  const formulaHtml = useMemo(() => renderLatex(curve.tex), [curve])

  const svgRef = useRef<SVGSVGElement>(null)
  const linesRef = useRef<SVGPathElement>(null)
  const traceRef = useRef<SVGPathElement>(null)
  const tangentRef = useRef<SVGLineElement>(null)
  const penRef = useRef<SVGCircleElement>(null)
  const ringRef = useRef<SVGCircleElement>(null)
  const readoutRef = useRef<HTMLSpanElement>(null)
  const lastInputRef = useRef(-Infinity)

  useEffect(() => {
    const el = svgRef.current
    if (!el) return undefined

    const reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    const L = geo.length
    const state = {
      phase: (reduce ? 'hold' : 'draw') as Phase,
      t0: performance.now(),
      /** 动点的弧长位置 */
      s: reduce ? L * 0.62 : 0,
      /** 已留下切线的弧长区间 */
      from: 0,
      to: reduce ? L : 0,
      dragging: false,
      glideFrom: 0,
      glideT0: 0,
      glideDur: GLIDE_MS,
      lastNow: performance.now(),
    }
    let raf = 0

    const draw = () => {
      let d = ''
      for (let k = 0; k < LINE_COUNT; k++) {
        const s = ((k + 0.5) * L) / LINE_COUNT
        if (s < state.from || s > state.to) continue
        const o = k * 4
        d += `M${geo.lines[o].toFixed(1)} ${geo.lines[o + 1].toFixed(1)}L${geo.lines[o + 2].toFixed(1)} ${geo.lines[o + 3].toFixed(1)}`
      }
      linesRef.current?.setAttribute('d', d)

      // 笔迹只显示 [from, to]：pathLength=1 让虚线偏移直接用弧长比例表示
      const a = state.from / L
      const b = state.to / L
      const trace = traceRef.current
      if (trace) {
        trace.setAttribute(
          'stroke-dasharray',
          `0 ${a.toFixed(4)} ${Math.max(0, b - a).toFixed(4)} 1`
        )
        trace.style.visibility = b - a < 1e-4 ? 'hidden' : 'visible'
      }

      const p = locate(geo, L, state.s)
      const tangent = tangentRef.current
      if (tangent) {
        tangent.setAttribute('x1', (p.x - p.dx * LINE_HALF).toFixed(2))
        tangent.setAttribute('y1', (p.y - p.dy * LINE_HALF).toFixed(2))
        tangent.setAttribute('x2', (p.x + p.dx * LINE_HALF).toFixed(2))
        tangent.setAttribute('y2', (p.y + p.dy * LINE_HALF).toFixed(2))
      }
      penRef.current?.setAttribute('cx', p.x.toFixed(2))
      penRef.current?.setAttribute('cy', p.y.toFixed(2))
      ringRef.current?.setAttribute('cx', p.x.toFixed(2))
      ringRef.current?.setAttribute('cy', p.y.toFixed(2))

      if (readoutRef.current) {
        const [mx, my] = geo.toMath(p.x, p.y)
        const slope =
          Math.abs(p.dx) < 1e-3
            ? '∞'
            : `${(-p.dy / p.dx >= 0 ? '+' : '') + (-p.dy / p.dx).toFixed(2)}`
        readoutRef.current.textContent = `x = ${mx.toFixed(2)} · y = ${my.toFixed(2)} · dy/dx = ${slope}`
      }
    }

    const tick = (now: number) => {
      const dt = now - state.lastNow
      state.lastNow = now
      if (pausedRef.current) {
        state.t0 += dt
        state.glideT0 += dt
        raf = requestAnimationFrame(tick)
        return
      }
      if (state.phase === 'draw') {
        const p = Math.min(1, (now - state.t0) / DRAW_MS)
        state.s = L * easeInOut(p)
        state.to = state.s
        if (p >= 1) {
          state.phase = 'glide'
          state.glideFrom = 0
          state.glideT0 = now
          state.glideDur = GLIDE_MS
        }
      } else if (state.phase === 'glide') {
        const p = Math.min(1, (now - state.glideT0) / state.glideDur)
        state.s = state.glideFrom + (L - state.glideFrom) * p
        state.to = Math.max(state.to, state.s)
        if (p >= 1) {
          state.phase = 'hold'
          state.t0 = now
        }
      } else if (state.phase === 'hold') {
        if (now - state.t0 >= HOLD_MS) {
          // 刚有人操作过：同一条曲线重画一遍；否则换下一条
          if (!ambient && now - lastInputRef.current < AUTO_RESUME_MS) setEpoch((e) => e + 1)
          else setIndex((i) => (i + 1) % ENVELOPE_CURVES.length)
          return
        }
      } else if (!state.dragging && now - lastInputRef.current >= IDLE_MS) {
        state.phase = 'glide'
        state.glideFrom = state.s
        state.glideT0 = now
        state.glideDur = Math.max(1400, (GLIDE_MS * (L - state.s)) / L)
      }
      draw()
      raf = requestAnimationFrame(tick)
    }

    const toSvg = (event: PointerEvent): [number, number] => {
      const rect = el.getBoundingClientRect()
      return [
        ((event.clientX - rect.left) / rect.width) * W,
        ((event.clientY - rect.top) / rect.height) * H,
      ]
    }

    const onPointerDown = (event: PointerEvent) => {
      if (event.button !== 0) return
      const [px, py] = toSvg(event)
      const s = nearest(geo, px, py, null)
      state.phase = 'manual'
      state.dragging = true
      state.s = s
      state.from = s
      state.to = s
      lastInputRef.current = performance.now()
      try {
        el.setPointerCapture(event.pointerId)
      } catch {
        /* 合成事件没有可捕获的指针 */
      }
      draw()
    }

    const onPointerMove = (event: PointerEvent) => {
      if (!state.dragging) return
      const [px, py] = toSvg(event)
      const s = nearest(geo, px, py, state.s)
      state.s = s
      state.from = Math.min(state.from, s)
      state.to = Math.max(state.to, s)
      lastInputRef.current = performance.now()
      draw()
    }

    const onPointerUp = () => {
      if (!state.dragging) return
      state.dragging = false
      lastInputRef.current = performance.now()
    }

    const onKeyDown = (event: KeyboardEvent) => {
      const step = L * (event.shiftKey ? 0.08 : 0.02)
      let s = state.s
      if (event.key === 'ArrowRight' || event.key === 'ArrowUp') s += step
      else if (event.key === 'ArrowLeft' || event.key === 'ArrowDown') s -= step
      else if (event.key === 'Home') s = 0
      else if (event.key === 'End') s = L
      else return
      event.preventDefault()
      s = Math.min(L, Math.max(0, s))
      state.phase = 'manual'
      state.s = s
      state.from = Math.min(state.from, s)
      state.to = Math.max(state.to, s)
      lastInputRef.current = performance.now()
      draw()
    }

    if (!ambient) {
      el.addEventListener('pointerdown', onPointerDown)
      el.addEventListener('pointermove', onPointerMove)
      el.addEventListener('pointerup', onPointerUp)
      el.addEventListener('pointercancel', onPointerUp)
      el.addEventListener('keydown', onKeyDown)
    }

    draw()
    if (!reduce) raf = requestAnimationFrame(tick)

    return () => {
      cancelAnimationFrame(raf)
      if (!ambient) {
        el.removeEventListener('pointerdown', onPointerDown)
        el.removeEventListener('pointermove', onPointerMove)
        el.removeEventListener('pointerup', onPointerUp)
        el.removeEventListener('pointercancel', onPointerUp)
        el.removeEventListener('keydown', onKeyDown)
      }
    }
  }, [geo, ambient, epoch])

  const selectCurve = (next: number) => {
    lastInputRef.current = performance.now()
    setPaused(false)
    setIndex(next)
    setEpoch((e) => e + 1)
  }

  const replayCurve = () => {
    lastInputRef.current = performance.now()
    setPaused(false)
    setEpoch((e) => e + 1)
  }

  const svg = (
    <svg
      ref={svgRef}
      className="envelope-stage"
      viewBox={`0 0 ${W} ${H}`}
      fill="none"
      role={ambient ? undefined : 'img'}
      aria-hidden={ambient || undefined}
      aria-label={ambient ? undefined : `曲线「${curve.name}」与它的切线族：${curve.note}`}
      tabIndex={ambient ? undefined : 0}
    >
      <g className="envelope-grid">
        {geo.gridX.map((x) => (
          <line key={`x${x}`} x1={x} y1={0} x2={x} y2={H} />
        ))}
        {geo.gridY.map((y) => (
          <line key={`y${y}`} x1={0} y1={y} x2={W} y2={y} />
        ))}
      </g>
      {geo.axisX !== null && (
        <line className="envelope-axis" x1={geo.axisX} y1={0} x2={geo.axisX} y2={H} />
      )}
      {geo.axisY !== null && (
        <line className="envelope-axis" x1={0} y1={geo.axisY} x2={W} y2={geo.axisY} />
      )}
      <path ref={linesRef} className="envelope-lines" d="" />
      <path ref={traceRef} className="envelope-trace" d={geo.path} pathLength={1} />
      <line ref={tangentRef} className="envelope-tangent" x1={0} y1={0} x2={0} y2={0} />
      <circle ref={ringRef} className="envelope-pen-ring" r={9} cx={0} cy={0} />
      <circle ref={penRef} className="envelope-pen" r={3.6} cx={0} cy={0} />
    </svg>
  )

  if (ambient) {
    return (
      <div className="envelope envelope--ambient" aria-hidden="true">
        {svg}
      </div>
    )
  }

  return (
    <figure className="envelope">
      <div className="envelope-head">
        <span>
          <b className="envelope-fig">图 01</b>切线包络
        </span>
        <div className="envelope-head-actions">
          <span className="envelope-hint">拖动动点，亲手画出曲线</span>
          <button
            type="button"
            className="envelope-ctrl"
            aria-pressed={paused}
            onClick={() => setPaused((p) => !p)}
            title={paused ? '继续动画' : '暂停动画以便观察切线'}
          >
            {paused ? '继续' : '暂停'}
          </button>
          <button
            type="button"
            className="envelope-ctrl"
            onClick={replayCurve}
            title="从头重绘当前曲线"
          >
            重绘
          </button>
        </div>
      </div>

      {svg}

      <figcaption className="envelope-foot">
        <div>
          <div className="envelope-formula" dangerouslySetInnerHTML={{ __html: formulaHtml }} />
          <p className="envelope-note">
            {curve.name} · {curve.note}
          </p>
        </div>
        <span ref={readoutRef} className="envelope-readout" aria-hidden="true" />
      </figcaption>

      <div className="envelope-tabs" role="group" aria-label="选择曲线">
        {ENVELOPE_CURVES.map((item, i) => (
          <button
            key={item.id}
            type="button"
            className="envelope-tab"
            aria-pressed={i === index}
            onClick={() => selectCurve(i)}
          >
            {item.name}
          </button>
        ))}
      </div>
    </figure>
  )
}
