import { PLOT_SERIF } from './plotTheme'

/**
 * 图上标注与数值展示的公共件。
 *
 * 极限页先做出的一套：半透明纸色底的标注、去掉多余 0 的数值。
 * 其余实验页直接复用，保证所有图上的文字长得一样。
 */

/** 数值格式化：去掉多余的 0；极小的数改用科学计数法，避免显示成 0 */
export function fmt(value: number | null | undefined, digits = 3): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—'
  const abs = Math.abs(value)
  if (abs !== 0 && abs < Math.pow(10, -digits)) return value.toExponential(1)
  return Number(value.toFixed(digits)).toString()
}

/**
 * 图上标注的公共样式。
 *
 * editable: false 是必须的：页面为了能拖动 ε / δ 带会打开 layout.editable，
 * 不关掉的话标注会被拖走或被点开改字。extra 用来覆盖 xref / xanchor 等定位字段。
 */
export function labelStyle(color: string, extra: Record<string, unknown> = {}) {
  return {
    showarrow: false,
    editable: false,
    font: { family: PLOT_SERIF, size: 12, color },
    bgcolor: 'rgba(251, 250, 245, 0.88)',
    borderpad: 2,
    ...extra,
  }
}
