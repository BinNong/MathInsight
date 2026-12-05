/**
 * 纸墨图版 · Plotly 主题
 *
 * Plotly 的默认外观（白底、灰网格、无衬线标签、灰色工具条）是"通用图表"观感的主要来源。
 * 这里把坐标轴、网格、图例、悬浮标签统一成纸墨图版的样式，并在 Plot 组件里注入；
 * 各页面只需要关心数据与坐标轴标题，不必各自设置颜色。
 *
 * 页面传入的 layout / config 始终优先：同名标量直接覆盖，对象类字段做一层浅合并。
 */

/** 墨色与矿物颜料，供页面在 trace 上引用 */
export const INK = '#1c1a17'
export const INK_2 = '#454037'
export const INK_3 = '#746d5f'
export const RULE = '#c9c1ad'
export const PAPER_CARD = '#fbfaf5'
export const CINNABAR = '#b23a2b'
export const INDIGO = '#2b5f82'
export const MALACHITE = '#3f7d5c'
export const GAMBOGE = '#b07d1f'
export const AZURITE = '#3a7ca5'
export const PURPLE = '#6d4a7d'

export const PLOT_SERIF =
  "'Iowan Old Style', 'Palatino Linotype', Palatino, 'Songti SC', 'Noto Serif CJK SC', Georgia, serif"

/** 没有显式指定颜色的 trace 依次取用 */
export const PLOT_COLORWAY = [CINNABAR, INDIGO, MALACHITE, GAMBOGE, AZURITE, PURPLE, INK_2]

type Dict = Record<string, unknown>

const AXIS: Dict = {
  gridcolor: 'rgba(28, 26, 23, 0.07)',
  gridwidth: 1,
  linecolor: INK_2,
  linewidth: 1,
  ticks: 'outside',
  ticklen: 4,
  tickwidth: 1,
  tickcolor: INK_2,
  zeroline: true,
  zerolinecolor: 'rgba(28, 26, 23, 0.3)',
  zerolinewidth: 1,
  tickfont: { family: PLOT_SERIF, size: 12.5, color: INK_2 },
  title: { font: { family: PLOT_SERIF, size: 13.5, color: INK_2 }, standoff: 12 },
  automargin: true,
}

/** 三维坐标系的轴：去掉默认的灰色背景墙 */
const SCENE_AXIS: Dict = {
  ...AXIS,
  backgroundcolor: 'rgba(0,0,0,0)',
  gridcolor: 'rgba(28, 26, 23, 0.12)',
  zerolinecolor: 'rgba(28, 26, 23, 0.3)',
}

export const BASE_LAYOUT: Dict = {
  paper_bgcolor: 'rgba(0,0,0,0)',
  plot_bgcolor: 'rgba(0,0,0,0)',
  colorway: PLOT_COLORWAY,
  font: { family: PLOT_SERIF, size: 13, color: INK },
  title: { font: { family: PLOT_SERIF, size: 17, color: INK } },
  xaxis: AXIS,
  yaxis: AXIS,
  legend: {
    bgcolor: 'rgba(251, 250, 245, 0.9)',
    bordercolor: RULE,
    borderwidth: 1,
    font: { family: PLOT_SERIF, size: 12.5, color: INK_2 },
  },
  hoverlabel: {
    bgcolor: INK,
    bordercolor: INK,
    font: { family: PLOT_SERIF, size: 12.5, color: PAPER_CARD },
  },
  // 工具条：底色默认取纸色加 50% 不透明度，纸色透明时会退化成一块灰，这里显式指定
  modebar: {
    bgcolor: 'rgba(0,0,0,0)',
    color: INK_3,
    activecolor: CINNABAR,
  },
  scene: {
    bgcolor: 'rgba(0,0,0,0)',
    xaxis: SCENE_AXIS,
    yaxis: SCENE_AXIS,
    zaxis: SCENE_AXIS,
  },
}

/** 工具条只保留平移、缩放与复位；图片导出由 Plot 组件右下角的 PNG / SVG 承担 */
export const BASE_CONFIG: Dict = {
  displaylogo: false,
  modeBarButtonsToRemove: [
    'select2d',
    'lasso2d',
    'toggleSpikelines',
    'hoverClosestCartesian',
    'hoverCompareCartesian',
    'sendDataToCloud',
    'hoverClosest3d',
    'toImage',
  ],
}

/** 需要做一层浅合并的字段；其余字段由页面直接覆盖 */
const MERGED_KEYS = ['font', 'title', 'xaxis', 'yaxis', 'legend', 'hoverlabel', 'scene'] as const

function isDict(value: unknown): value is Dict {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** 对象做一层浅合并：`{ ...base, ...override }`，子对象（title、font 等）再合并一层 */
function mergeSection(base: unknown, override: unknown): unknown {
  if (!isDict(base) || !isDict(override)) return override
  const merged: Dict = { ...base, ...override }
  for (const key of Object.keys(override)) {
    const baseValue = base[key]
    const overrideValue = override[key]
    if (isDict(baseValue) && isDict(overrideValue)) {
      merged[key] = { ...baseValue, ...overrideValue }
    }
  }
  return merged
}

export function mergeLayout(layout: unknown): Dict {
  const result: Dict = { ...BASE_LAYOUT }
  if (!isDict(layout)) return result

  Object.assign(result, layout)
  for (const key of MERGED_KEYS) {
    if (layout[key] === undefined) continue
    result[key] = mergeSection(BASE_LAYOUT[key], layout[key])
  }
  // title 允许写成字符串
  if (typeof layout.title === 'string') {
    result.title = { ...(BASE_LAYOUT.title as Dict), text: layout.title }
  }
  return result
}

export function mergeConfig(config: unknown): Dict {
  if (!isDict(config)) return { ...BASE_CONFIG }
  const extra = Array.isArray(config.modeBarButtonsToRemove) ? config.modeBarButtonsToRemove : []
  return {
    ...BASE_CONFIG,
    ...config,
    modeBarButtonsToRemove: [...(BASE_CONFIG.modeBarButtonsToRemove as string[]), ...extra],
  }
}
