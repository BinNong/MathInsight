/**
 * 图表视图（缩放 / 平移）的受控管理。
 *
 * 背景：页面每次重渲染都会把带 `autorange: true` 的新 layout 交给 Plotly.react，
 * 用户刚做的缩放和平移会被弹回原位；即使加了 uirevision，数据重新取回时
 * Plotly 仍可能把坐标轴范围重置或串轴（实测 x 轴被写成 y 轴范围）。
 *
 * 做法：把用户当前的坐标轴范围存进 React 状态，再显式写回 layout 的
 * `range`，只有换了函数 / 展开点 / 模式这类「换题目」的操作才回到自动定标。
 */

export interface ViewRange {
  x: [number, number]
  y: [number, number]
}

type RelayoutEvent = Record<string, unknown> | null | undefined

/**
 * 从 plotly_relayout 事件里读出用户当前的坐标轴范围。
 *
 * 返回 'reset' 表示双击复位（autorange）；返回 null 表示事件里没有范围信息
 * （例如拖动图元、改标题），此时不要动视图。
 */
export function readViewRange(
  event: RelayoutEvent,
  previous: ViewRange | null
): ViewRange | 'reset' | null {
  if (!event) return null
  if (event['xaxis.autorange'] === true || event['yaxis.autorange'] === true) return 'reset'

  const x0 = event['xaxis.range[0]']
  const x1 = event['xaxis.range[1]']
  if (typeof x0 !== 'number' || typeof x1 !== 'number') return null

  const y0 = event['yaxis.range[0]']
  const y1 = event['yaxis.range[1]']
  if (typeof y0 === 'number' && typeof y1 === 'number') {
    return { x: [x0, x1], y: [y0, y1] }
  }
  // 只带了 x 轴范围（少见）：沿用上一次的 y 轴视图
  return previous ? { x: [x0, x1], y: previous.y } : null
}

/** 坐标轴配置：有用户视图时锁定范围，否则自动定标 */
export function axisWithView<T extends Record<string, unknown>>(
  axis: T,
  range: [number, number] | undefined
): T & { autorange: boolean; range?: [number, number] } {
  return range ? { ...axis, autorange: false, range } : { ...axis, autorange: true }
}
