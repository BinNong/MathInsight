import type { ReactNode } from 'react'

/**
 * 标本绘制工具：坐标系换算、采样折线、箭头、属性写入与 Specimen 接口。
 *
 * 抽出来是为了让新增的标本可以分文件维护（见 specimens/ 目录），
 * 不必都堆进 SpecimenFigure.tsx。坐标系固定在 160×88 的 viewBox 里：
 * PX 是绘图区，Frame 是数学窗口。
 */

export const PX = { l: 14, r: 146, t: 10, b: 78 }
export const TAU = Math.PI * 2

export interface Frame {
  x0: number
  x1: number
  y0: number
  y1: number
}

export const fx = (x: number, f: Frame) => PX.l + ((x - f.x0) / (f.x1 - f.x0)) * (PX.r - PX.l)
export const fy = (y: number, f: Frame) => PX.b - ((y - f.y0) / (f.y1 - f.y0)) * (PX.b - PX.t)
export const n1 = (v: number) => v.toFixed(1)
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const clamp01 = (v: number) => Math.min(1, Math.max(0, v))

/** 把函数在窗口内采样成折线；离开窗口的部分不画（多项式发散时不会在边界上拖出平线） */
export function curve(fn: (x: number) => number, f: Frame, steps = 48): string {
  let d = ''
  let pen = false
  for (let i = 0; i <= steps; i++) {
    const x = f.x0 + ((f.x1 - f.x0) * i) / steps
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

/** 带箭头的线段 */
export function arrow(x1: number, y1: number, x2: number, y2: number, head = 4): string {
  const a = Math.atan2(y2 - y1, x2 - x1)
  return (
    `M${n1(x1)} ${n1(y1)}L${n1(x2)} ${n1(y2)}` +
    `M${n1(x2 - head * Math.cos(a - 0.45))} ${n1(y2 - head * Math.sin(a - 0.45))}` +
    `L${n1(x2)} ${n1(y2)}` +
    `L${n1(x2 - head * Math.cos(a + 0.45))} ${n1(y2 - head * Math.sin(a + 0.45))}`
  )
}

export function set(el: Element | null, attrs: Record<string, number | string>): void {
  if (!el) return
  for (const key in attrs) el.setAttribute(key, String(attrs[key]))
}

export const axis = (f: Frame) => (
  <>
    <line className="sp-rule" x1={PX.l} y1={fy(0, f)} x2={PX.r} y2={fy(0, f)} />
    <line className="sp-rule" x1={fx(0, f)} y1={PX.t} x2={fx(0, f)} y2={PX.b} />
  </>
)

export interface Specimen {
  render: () => ReactNode
  animate?: (svg: SVGSVGElement, t: number) => void
  /** loop：往复播放；once：播放一遍后停在终态 */
  mode?: 'loop' | 'once'
  /** 静止时所处的状态；默认 loop 为 0、once 为 1（完整图形），悬停时从 0 重播 */
  rest?: number
  duration?: number
}
