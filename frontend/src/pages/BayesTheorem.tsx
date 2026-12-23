/**
 * 条件概率与贝叶斯公式可视化
 *
 * 全部概率在页面本地计算（纯算术，无随机数），不依赖后端接口。
 * 三块内容：
 *   1. 面积图（树状图）：单位正方形按先验横向切分、按似然纵向切分，
 *      阴影面积就是联合概率，面积之和就是全概率 P(B)。
 *   2. 推导流程图：先验 × 似然 = 联合 ÷ P(B) = 后验，逐步动画。
 *   3. 读数条：先验 / 似然 / 联合 / 全概率 / 后验 / 后验与先验之比。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import { createMarkup, renderLatex } from '../utils/latex'
import {
  AZURITE,
  CINNABAR,
  GAMBOGE,
  INDIGO,
  INK,
  INK_2,
  INK_3,
  MALACHITE,
  PLOT_SERIF,
  PURPLE,
} from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { parseJsonParam, useShareState } from '../lib/shareState'

/* ==========================================================================
 * 一、类型、常量与工具
 * ========================================================================== */

type AnimationMode = 'derive' | 'accumulate'

interface EventInput {
  /** 假设的描述名，例如「患病」 */
  label: string
  /** 先验 P(Aᵢ) 的原始输入文本 */
  priorText: string
  /** 似然 P(B|Aᵢ) 的原始输入文本 */
  likelihoodText: string
}

interface BayesPreset {
  id: string
  name: string
  description: string
  note?: string
  evidence: string
  mode: AnimationMode
  events: { label: string; prior: number; likelihood: number }[]
}

/** 一条 trace：只写本页真正用到的字段 */
interface Trace {
  x?: number[]
  y?: number[]
  type?: 'scatter'
  mode?: 'lines' | 'markers' | 'lines+markers'
  name?: string
  fill?: string
  fillcolor?: string
  line?: { color?: string; width?: number; dash?: string }
  marker?: { size?: number; opacity?: number }
  opacity?: number
  hoverinfo?: string
  showlegend?: boolean
}

/** 标注与形状：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>

/** 形状：分界线与条带边框 */
type Shape = Record<string, unknown>

/** 布局对象 */
type Layout = Record<string, unknown>

/** 假设的符号 */
const SYMBOLS = ['A₁', 'A₂', 'A₃']

/** 每个假设的固定颜色：先验宽度、联合面积、后验宽度都用它 */
const BRANCH_COLORS = [CINNABAR, INDIGO, MALACHITE]

/** 证据累积模式里最多观测多少次 */
const MAX_OBS = 12

/** 一轮动画的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 8000

/** 面积图几何常量：单位正方形与两条概率条带 */
const AREA_SQUARE_TOP = 1
const AREA_STRIP1 = { bottom: -0.2, top: -0.11 }
const AREA_STRIP2 = { bottom: -0.41, top: -0.32 }

/** 推导流程图的列位置与节点尺寸 */
const FLOW = {
  root: 0.04,
  prior: 0.2,
  likelihood: 0.45,
  joint: 0.68,
  posterior: 0.9,
  halfWidth: 0.095,
  halfHeight: 0.075,
}

/** 证据方向的文案 */
const verdictText: Record<string, string> = {
  support: '证据支持',
  oppose: '证据反对',
  neutral: '证据无信息',
  unavailable: '不可得',
}

/** 颜色转半透明填充，色相只有一个出处 */
function withAlpha(hex: string, alpha: number): string {
  const value = hex.replace('#', '')
  const r = parseInt(value.slice(0, 2), 16)
  const g = parseInt(value.slice(2, 4), 16)
  const b = parseInt(value.slice(4, 6), 16)
  return `rgba(${r}, ${g}, ${b}, ${alpha})`
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** 输入框里的概率：非法时给出提示，并给出一个可用的兜底值 */
function parseProbability(
  text: string,
  fieldName: string
): { value: number; error: string | null } {
  const trimmed = text.trim()
  if (!trimmed) return { value: 0, error: `${fieldName}不能为空` }
  const value = Number(trimmed)
  if (!Number.isFinite(value)) return { value: 0, error: `${fieldName}不是有效数值` }
  if (value < 0 || value > 1) {
    return {
      value: clamp01(value),
      error: `${fieldName}必须落在 [0, 1] 之间，已取边界值`,
    }
  }
  return { value, error: null }
}

/** 先验写入输入框时的写法：最多六位小数，去掉多余的 0 */
function formatProbability(value: number): string {
  return String(Number(clamp01(value).toFixed(6)))
}

/* ==========================================================================
 * 二、预设示例：经典情形 + 反例 + 退化情形
 * ========================================================================== */

const PRESETS: BayesPreset[] = [
  {
    id: 'medical-screen',
    name: '疾病筛查（假阳性悖论）',
    description: '发病率 1%、灵敏度 99%、假阳性率 5%',
    note:
      '阳性的人里真正患病的只有约 16.7%：健康的人比患病的人多得多，' +
      '而检验对健康人也有 5% 的假阳性率，于是假阳性把真阳性淹没了。',
    evidence: '检验阳性',
    mode: 'derive',
    events: [
      { label: '患病', prior: 0.01, likelihood: 0.99 },
      { label: '健康', prior: 0.99, likelihood: 0.05 },
    ],
  },
  {
    id: 'false-positive-paradox',
    name: '假阳性悖论（1% 对 1%）',
    description: '灵敏度 99%、假阳性率 1%，阳性者中患病者恰为一半',
    note:
      '检验看起来「九成九准」，但阳性的人里患病概率只有 50%：' +
      '当基础概率（发病率）远小于检验误差率时，直觉一定会被骗。',
    evidence: '检验阳性',
    mode: 'derive',
    events: [
      { label: '患病', prior: 0.01, likelihood: 0.99 },
      { label: '健康', prior: 0.99, likelihood: 0.01 },
    ],
  },
  {
    id: 'prior-zero',
    name: '反例：先验为 0',
    description: '某个假设的概率为 0，它的后验永远是 0',
    note:
      '先验为 0 的假设与任何证据的联合概率都是 0，' +
      '所以无论观测到什么，它的后验都还是 0——贝叶斯公式不会凭空造出可能性。',
    evidence: '出现症状',
    mode: 'derive',
    events: [
      { label: '患病', prior: 0, likelihood: 0.9 },
      { label: '健康', prior: 0.6, likelihood: 0.2 },
      { label: '其它', prior: 0.4, likelihood: 0.1 },
    ],
  },
  {
    id: 'prior-one',
    name: '退化：先验为 1',
    description: '先验已经确定，证据只能确认不能改变',
    note:
      '先验为 1 意味着这个假设必然成立，其余假设不可能成立；' +
      '后验仍然是 1，证据 B 只是把 P(B) 算成了 P(B|A₁)。',
    evidence: '抽到次品',
    mode: 'derive',
    events: [
      { label: '甲厂', prior: 1, likelihood: 0.8 },
      { label: '乙厂', prior: 0, likelihood: 0.3 },
      { label: '丙厂', prior: 0, likelihood: 0.2 },
    ],
  },
  {
    id: 'zero-likelihood',
    name: '退化：分母为 0',
    description: '似然全为 0，证据 B 不可能出现',
    note:
      '所有假设下 B 的发生概率都是 0，于是 P(B) = 0，贝叶斯公式的分母为零：' +
      '此时后验不可得（不是 0），因为「B 没出现」这条证据没有提供任何信息。',
    evidence: '不可能出现的事件',
    mode: 'derive',
    events: [
      { label: 'A₁', prior: 0.5, likelihood: 0 },
      { label: 'A₂', prior: 0.5, likelihood: 0 },
    ],
  },
  {
    id: 'equal-likelihood',
    name: '反例：似然全相等',
    description: '似然相同则后验等于先验，证据没有信息量',
    note:
      'P(B|Aᵢ) 对每个假设都一样时，贝叶斯公式约掉似然，' +
      '后验恰好回到先验：这样的证据既不支持也不反对任何假设。',
    evidence: '天气晴朗',
    mode: 'derive',
    events: [
      { label: 'A₁', prior: 0.5, likelihood: 0.4 },
      { label: 'A₂', prior: 0.3, likelihood: 0.4 },
      { label: 'A₃', prior: 0.2, likelihood: 0.4 },
    ],
  },
  {
    id: 'mutually-exclusive',
    name: '互斥且穷尽的事件',
    description: '两个互斥假设，联合概率相加正好等于 P(B)',
    note:
      '两个假设互斥（P(A₁∩A₂) = 0）且穷尽，所以两个联合概率相加正好是 P(B)；' +
      '若假设不穷尽，缺的那部分也会对 P(B) 有贡献。',
    evidence: '掷出正面',
    mode: 'derive',
    events: [
      { label: '正面', prior: 0.6, likelihood: 0.8 },
      { label: '反面', prior: 0.4, likelihood: 0.2 },
    ],
  },
  {
    id: 'factory-defect',
    name: '三个工厂的次品率',
    description: '按产量加权后，次品究竟来自哪个工厂',
    note:
      '产量最大的工厂次品率并不一定最高，' +
      '所以「次品来自谁」要同时用先验（产量）与似然（次品率）来算。',
    evidence: '抽到次品',
    mode: 'derive',
    events: [
      { label: '甲厂', prior: 0.5, likelihood: 0.02 },
      { label: '乙厂', prior: 0.3, likelihood: 0.03 },
      { label: '丙厂', prior: 0.2, likelihood: 0.05 },
    ],
  },
  {
    id: 'evidence-accumulate',
    name: '证据累积：重复检验',
    description: '同一组似然连续观测 n 次，后验逐步逼近 1',
    note:
      '同一次检验重复做 n 次且结果都是阳性，' +
      '后验按 P(Aᵢ)P(B|Aᵢ)ⁿ 归一化：证据越多，越难动摇先验里占优的假设。',
    evidence: '检验阳性',
    mode: 'accumulate',
    events: [
      { label: '患病', prior: 0.01, likelihood: 0.9 },
      { label: '健康', prior: 0.99, likelihood: 0.1 },
    ],
  },
  {
    id: 'evidence-against',
    name: '反例：证据也可以反对',
    description: '证据出现后，先验很大的假设后验反而下降',
    note:
      '后验不是先验的「修正版」而是重新分配：抽到不合格品这条证据，' +
      '把「合格品」的后验从 0.8 压到了 0.47，证据完全可能反对某个假设。',
    evidence: '抽到不合格品',
    mode: 'derive',
    events: [
      { label: '合格品', prior: 0.8, likelihood: 0.2 },
      { label: '不合格品', prior: 0.2, likelihood: 0.9 },
    ],
  },
]

const DEFAULT_EVENTS: EventInput[] = [
  { label: '患病', priorText: '0.01', likelihoodText: '0.99' },
  { label: '健康', priorText: '0.99', likelihoodText: '0.05' },
  { label: '其它', priorText: '0', likelihoodText: '0.1' },
]

/* ==========================================================================
 * 三、分享状态：把预设、动画模式、证据名、假设个数与事件表编码进 URL
 * ========================================================================== */

/** 分享链接里的单个假设：标签 + 先验 + 似然（概率存成数字，校验更稳） */
interface SharedEvent {
  label: string
  prior: number
  likelihood: number
}

/** 页面初始的证据名 */
const DEFAULT_EVIDENCE = '检验阳性'

/** 链接里表示「没有选中任何预设」的取值 */
const NO_PRESET = 'none'

/** 证据名的长度上限：输入框本身不限长，链接里给一个兜底 */
const MAX_EVIDENCE_LENGTH = 40

/** 事件表的形状守卫：2–3 个假设，字段齐全，概率落在 [0, 1] */
function isSharedEventList(value: unknown): value is SharedEvent[] {
  if (!Array.isArray(value)) return false
  if (value.length < 2 || value.length > 3) return false
  return value.every((item) => {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return false
    const record = item as Record<string, unknown>
    if (Object.keys(record).sort().join(',') !== 'label,likelihood,prior') return false
    if (typeof record.label !== 'string' || record.label.length === 0) return false
    if (record.label.length > 40) return false
    return (
      typeof record.prior === 'number' &&
      Number.isFinite(record.prior) &&
      record.prior >= 0 &&
      record.prior <= 1 &&
      typeof record.likelihood === 'number' &&
      Number.isFinite(record.likelihood) &&
      record.likelihood >= 0 &&
      record.likelihood <= 1
    )
  })
}

/** 页面里的事件（文本）转成可分享的数值形式 */
function toSharedEvents(events: EventInput[], count: number): SharedEvent[] {
  return events.slice(0, count).map((event) => ({
    label: event.label,
    prior: parseProbability(event.priorText, '先验').value,
    likelihood: parseProbability(event.likelihoodText, '似然').value,
  }))
}

/** 可分享的数值形式转回页面里的事件（文本） */
function fromSharedEvents(list: SharedEvent[]): EventInput[] {
  const next: EventInput[] = list.map((event) => ({
    label: event.label,
    priorText: formatProbability(event.prior),
    likelihoodText: formatProbability(event.likelihood),
  }))
  while (next.length < 3) {
    next.push(
      DEFAULT_EVENTS[next.length] ?? { label: '其它', priorText: '0', likelihoodText: '0.1' }
    )
  }
  return next
}

/** 页面初始状态下的有效假设（只有前 eventCount 个参与计算） */
const DEFAULT_SHARED_EVENTS: SharedEvent[] = DEFAULT_EVENTS.slice(0, 2).map((event) => ({
  label: event.label,
  prior: parseProbability(event.priorText, '先验').value,
  likelihood: parseProbability(event.likelihoodText, '似然').value,
}))

/** 还原出来的初始状态 */
interface SharedBayesState {
  events: EventInput[]
  eventCount: number
  evidenceName: string
  mode: AnimationMode
  activePresetId: string | null
}

/** 某个预设与当前状态是否完全一致（用于决定要不要高亮它） */
function presetMatches(
  preset: BayesPreset,
  state: { events: SharedEvent[]; evidenceName: string; mode: AnimationMode; eventCount: number }
): boolean {
  if (preset.events.length !== state.eventCount) return false
  if (preset.evidence !== state.evidenceName) return false
  if (preset.mode !== state.mode) return false
  return preset.events.every((event, index) => {
    const current = state.events[index]
    if (!current) return false
    return (
      current.label === event.label &&
      Math.abs(current.prior - event.prior) < 1e-9 &&
      Math.abs(current.likelihood - event.likelihood) < 1e-9
    )
  })
}

/**
 * 从链接里的分享状态还原初始状态：链接优先，形状不对的值回退默认。
 * 预设只在它与还原出来的状态完全一致时才被高亮。
 */
function resolveSharedBayes(shared: {
  preset: string
  mode: string
  ev: string
  n: number
  events: string
}): SharedBayesState {
  const preset = PRESETS.find((item) => item.id === shared.preset) ?? null
  const sharedEvents = parseJsonParam(shared.events, null, isSharedEventList)

  // 事件表：链接里的优先。但链接里的事件表与页面初始值相同时视作「没写」，
  // 这样只带 preset 的链接也能复现整个预设。
  const explicitEvents =
    sharedEvents && shared.events !== JSON.stringify(DEFAULT_SHARED_EVENTS) ? sharedEvents : null
  const list = explicitEvents ?? preset?.events ?? DEFAULT_SHARED_EVENTS
  const eventCount = shared.n === 3 ? 3 : 2
  const used = list.slice(0, Math.min(eventCount, list.length))

  // 证据名：链接里的优先；但链接没写（或不合法）时用预设带的
  const rawEvidence = shared.ev.trim()
  const evidenceName =
    shared.ev !== DEFAULT_EVIDENCE &&
    rawEvidence.length > 0 &&
    rawEvidence.length <= MAX_EVIDENCE_LENGTH
      ? shared.ev
      : (preset?.evidence ?? DEFAULT_EVIDENCE)

  const mode: AnimationMode = shared.mode === 'accumulate' ? 'accumulate' : 'derive'

  const activePresetId =
    preset && presetMatches(preset, { events: used, evidenceName, mode, eventCount })
      ? preset.id
      : null

  return {
    events: fromSharedEvents(used),
    eventCount,
    evidenceName,
    mode,
    activePresetId,
  }
}

/* ==========================================================================
 * 四、页面
 * ========================================================================== */

export default function BayesTheorem() {
  // 分享状态：预设、动画模式、证据名、假设个数与事件表编码进 URL，
  // 复制链接即可复现同一张图。形状不对的值一律回退默认。
  const { initial: shared, publish: publishShare } = useShareState({
    preset: 'medical-screen',
    mode: 'derive',
    ev: DEFAULT_EVIDENCE,
    n: 2,
    events: JSON.stringify(DEFAULT_SHARED_EVENTS),
  })
  // 链接优先：还原出初始状态；预设只在与还原结果完全一致时才高亮
  const restored = useMemo(() => resolveSharedBayes(shared), [shared])

  const [eventCount, setEventCount] = useState(restored.eventCount)
  const [evidenceName, setEvidenceName] = useState(restored.evidenceName)
  const [events, setEvents] = useState<EventInput[]>(restored.events)
  const [mode, setMode] = useState<AnimationMode>(restored.mode)
  const [activePresetId, setActivePresetId] = useState<string | null>(restored.activePresetId)

  // 动画状态：progress 从 0 走到 1
  const [progress, setProgress] = useState(1)
  const [isPlaying, setIsPlaying] = useState(false)
  const [speed, setSpeed] = useState(1)
  const progressRef = useRef(1)

  // 用户当前的缩放 / 平移视图：两个图各自记一份
  const [areaView, setAreaView] = useState<ViewRange | null>(null)
  const [treeView, setTreeView] = useState<ViewRange | null>(null)

  // 当前状态对应的预设：与预设完全一致才算数，否则链接里写「没有预设」，
  // 免得链接里的预设与实际参数对不上
  const sharedPresetId = useMemo(() => {
    const current = toSharedEvents(events, eventCount)
    const matched = PRESETS.find((preset) =>
      presetMatches(preset, { events: current, evidenceName, mode, eventCount })
    )
    return matched ? matched.id : NO_PRESET
  }, [events, eventCount, evidenceName, mode])

  // 状态变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({
      preset: sharedPresetId,
      mode,
      ev: evidenceName.trim() ? evidenceName : DEFAULT_EVIDENCE,
      n: eventCount,
      events: JSON.stringify(toSharedEvents(events, eventCount)),
    })
  }, [sharedPresetId, mode, evidenceName, eventCount, events, publishShare])

  /* ---------------------------------------------------------------------
   * 计算：先验 → 似然 → 联合 → 全概率 → 后验
   * ------------------------------------------------------------------- */

  const parsed = useMemo(() => {
    return events.slice(0, eventCount).map((event, index) => {
      const symbol = SYMBOLS[index]
      const prior = parseProbability(event.priorText, `先验 P(${symbol})`)
      const likelihood = parseProbability(event.likelihoodText, `似然 P(B|${symbol})`)
      return {
        symbol,
        label: event.label,
        prior: prior.value,
        likelihood: likelihood.value,
        errors: [prior.error, likelihood.error].filter((item): item is string => item !== null),
      }
    })
  }, [events, eventCount])

  /** 证据累积模式下的观测次数：由进度条决定 */
  const obsCount =
    mode === 'accumulate' ? clamp(1 + Math.round(progress * (MAX_OBS - 1)), 1, MAX_OBS) : 1

  const model = useMemo(() => {
    const priorSum = parsed.reduce((sum, item) => sum + item.prior, 0)
    // 先验之和应当是 1；不等于 1 时按比例归一化，并在界面上说明
    const priorEff = parsed.map((item) => (priorSum > 0 ? item.prior / priorSum : 0))
    // 累积模式：n 次独立观测的似然是似然的 n 次方
    const likelihoodEff = parsed.map((item) =>
      mode === 'accumulate' ? Math.pow(item.likelihood, obsCount) : item.likelihood
    )
    const joints = parsed.map((_item, index) => priorEff[index] * likelihoodEff[index])
    const totalB = joints.reduce((sum, value) => sum + value, 0)
    const posterior = joints.map((value) => (totalB > 0 ? value / totalB : Number.NaN))
    const ratios = parsed.map((_item, index) =>
      priorEff[index] > 0 && totalB > 0 ? posterior[index] / priorEff[index] : Number.NaN
    )
    // 先验的累积位置（面积图的横向切分点）
    const cumulative: number[] = [0]
    priorEff.forEach((value) => {
      cumulative.push(cumulative[cumulative.length - 1] + value)
    })

    return {
      priorSum,
      priorEff,
      likelihoodEff,
      joints,
      totalB,
      posterior,
      ratios,
      cumulative,
      normalized: Math.abs(priorSum - 1) > 1e-9,
      posteriorSum: posterior
        .filter((value) => Number.isFinite(value))
        .reduce((sum, value) => sum + value, 0),
    }
  }, [parsed, mode, obsCount])

  /** 证据判定：由数值比较得出，不写死结论 */
  const verdicts = useMemo(() => {
    return parsed.map((_item, index) => {
      if (!(model.totalB > 0)) return 'unavailable' as const
      if (!(model.priorEff[index] > 0)) return 'unavailable' as const
      const ratio = model.ratios[index]
      if (!Number.isFinite(ratio)) return 'unavailable' as const
      if (Math.abs(ratio - 1) <= 1e-9) return 'neutral' as const
      return ratio > 1 ? ('support' as const) : ('oppose' as const)
    })
  }, [parsed, model])

  const inputErrors = useMemo(() => parsed.flatMap((item) => item.errors), [parsed])

  /* ---------------------------------------------------------------------
   * 动画
   * ------------------------------------------------------------------- */

  useEffect(() => {
    if (!isPlaying) return undefined
    let frame = 0
    let last: number | null = null
    const duration = ANIMATION_DURATION_MS / speed

    const tick = (now: number) => {
      if (last !== null) {
        const next = Math.min(1, progressRef.current + (now - last) / duration)
        progressRef.current = next
        setProgress(next)
        if (next >= 1) {
          setIsPlaying(false)
          return
        }
      }
      last = now
      frame = requestAnimationFrame(tick)
    }

    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [isPlaying, speed])

  const togglePlay = useCallback(() => {
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }, [isPlaying])

  const resetAnimation = useCallback(() => {
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }, [])

  const seek = useCallback((value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }, [])

  /** 四个阶段的推进程度：先验 → 似然 → 联合 → 后验 */
  const stages = useMemo(() => {
    if (mode === 'accumulate') {
      return { prior: 1, likelihood: 1, joint: 1, posterior: 1 }
    }
    const clampStage = (value: number) => clamp01(value)
    return {
      prior: clampStage(progress / 0.25),
      likelihood: clampStage((progress - 0.25) / 0.25),
      joint: clampStage((progress - 0.5) / 0.25),
      posterior: clampStage((progress - 0.75) / 0.25),
    }
  }, [progress, mode])

  /* ---------------------------------------------------------------------
   * 控件
   * ------------------------------------------------------------------- */

  const updateEvent = useCallback((index: number, patch: Partial<EventInput>) => {
    setEvents((prev) => {
      const next = prev.slice()
      next[index] = { ...next[index], ...patch }
      return next
    })
    setActivePresetId(null)
  }, [])

  const applyPreset = useCallback((preset: BayesPreset) => {
    const next: EventInput[] = preset.events.map((event) => ({
      label: event.label,
      priorText: formatProbability(event.prior),
      likelihoodText: formatProbability(event.likelihood),
    }))
    while (next.length < 3) {
      next.push({ label: '其它', priorText: '0', likelihoodText: '0.1' })
    }
    setEvents(next)
    setEventCount(preset.events.length)
    setEvidenceName(preset.evidence)
    setMode(preset.mode)
    setActivePresetId(preset.id)
    setIsPlaying(false)
    const start = preset.mode === 'accumulate' ? 0 : 1
    progressRef.current = start
    setProgress(start)
  }, [])

  /** 改变假设个数：重新分配先验，保证激活的那一组之和仍然是 1 */
  const handleEventCountChange = useCallback(
    (count: number) => {
      if (count === eventCount) return
      const priors = events
        .slice(0, count)
        .map((event) => parseProbability(event.priorText, '先验').value)
      const sum = priors.reduce((total, value) => total + value, 0)
      const next = events.slice()

      if (count > eventCount) {
        // 新增的假设先分走最后一个假设一半的先验
        const lastIndex = eventCount - 1
        const lastPrior = priors[lastIndex] ?? 0
        if (lastIndex >= 0) {
          next[lastIndex] = {
            ...next[lastIndex],
            priorText: formatProbability(lastPrior / 2),
          }
        }
        for (let index = eventCount; index < count; index++) {
          next[index] = {
            ...next[index],
            priorText: formatProbability(lastPrior / 2),
            likelihoodText: next[lastIndex]?.likelihoodText ?? '0.1',
          }
        }
      } else {
        // 少一个假设：把先验按比例补齐回 1
        const scale = sum > 0 ? 1 / sum : 0
        for (let index = 0; index < count; index++) {
          next[index] = {
            ...next[index],
            priorText: formatProbability(priors[index] * scale),
          }
        }
      }

      setEvents(next)
      setEventCount(count)
      setActivePresetId(null)
    },
    [eventCount, events]
  )

  /** 把先验按比例归一化到 1 */
  const normalizePriors = useCallback(() => {
    setEvents((prev) => {
      const priors = prev
        .slice(0, eventCount)
        .map((event) => parseProbability(event.priorText, '先验').value)
      const sum = priors.reduce((total, value) => total + value, 0)
      if (!(sum > 0)) return prev
      const next = prev.slice()
      for (let index = 0; index < eventCount; index++) {
        next[index] = {
          ...next[index],
          priorText: formatProbability(priors[index] / sum),
        }
      }
      return next
    })
    setActivePresetId(null)
  }, [eventCount])

  const handleModeChange = useCallback((next: AnimationMode) => {
    setMode(next)
    setIsPlaying(false)
    const start = next === 'accumulate' ? 0 : 1
    progressRef.current = start
    setProgress(start)
  }, [])

  const handleObsCountChange = useCallback((count: number) => {
    if (!Number.isFinite(count)) return
    const safe = clamp(Math.round(count), 1, MAX_OBS)
    const next = (safe - 1) / (MAX_OBS - 1)
    setIsPlaying(false)
    progressRef.current = next
    setProgress(next)
  }, [])

  /* ---------------------------------------------------------------------
   * 面积图（树状图）
   * ------------------------------------------------------------------- */

  const areaData: Trace[] = useMemo(() => {
    const traces: Trace[] = []

    // 单位正方形：样本空间 Ω
    traces.push({
      x: [0, 1, 1, 0, 0],
      y: [0, 0, AREA_SQUARE_TOP, AREA_SQUARE_TOP, 0],
      type: 'scatter',
      mode: 'lines',
      fill: 'toself',
      fillcolor: withAlpha(INK, 0.04),
      line: { color: INK_3, width: 1 },
      hoverinfo: 'skip',
      showlegend: false,
    })

    parsed.forEach((_item, index) => {
      const color = BRANCH_COLORS[index]
      const x0 = model.cumulative[index]
      const x1 = model.cumulative[index + 1]

      // 假设 Aᵢ 占据的整条竖带（宽度 = 先验）
      traces.push({
        x: [x0, x1, x1, x0, x0],
        y: [0, 0, AREA_SQUARE_TOP, AREA_SQUARE_TOP, 0],
        type: 'scatter',
        mode: 'lines',
        fill: 'toself',
        fillcolor: withAlpha(color, 0.1 * stages.prior),
        line: { width: 0 },
        hoverinfo: 'skip',
        showlegend: false,
      })

      // Aᵢ ∩ B：高度 = 似然，面积 = 联合概率
      const height = model.likelihoodEff[index] * stages.likelihood
      traces.push({
        x: [x0, x1, x1, x0, x0],
        y: [0, 0, height, height, 0],
        type: 'scatter',
        mode: 'lines',
        fill: 'toself',
        fillcolor: withAlpha(color, 0.55),
        line: { width: 0 },
        hoverinfo: 'skip',
        showlegend: false,
      })
    })

    // 联合概率条：各段宽度 = P(Aᵢ∩B)，总宽 = P(B)
    let jointX = 0
    parsed.forEach((_item, index) => {
      const width = model.joints[index] * stages.joint
      traces.push({
        x: [jointX, jointX + width, jointX + width, jointX, jointX],
        y: [
          AREA_STRIP1.bottom,
          AREA_STRIP1.bottom,
          AREA_STRIP1.top,
          AREA_STRIP1.top,
          AREA_STRIP1.bottom,
        ],
        type: 'scatter',
        mode: 'lines',
        fill: 'toself',
        fillcolor: withAlpha(BRANCH_COLORS[index], 0.75),
        line: { width: 0 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      jointX += width
    })

    // 后验条：各段宽度 = P(Aᵢ|B)，总宽 = 1
    let posteriorX = 0
    parsed.forEach((_item, index) => {
      const width =
        (Number.isFinite(model.posterior[index]) ? model.posterior[index] : 0) * stages.posterior
      traces.push({
        x: [posteriorX, posteriorX + width, posteriorX + width, posteriorX, posteriorX],
        y: [
          AREA_STRIP2.bottom,
          AREA_STRIP2.bottom,
          AREA_STRIP2.top,
          AREA_STRIP2.top,
          AREA_STRIP2.bottom,
        ],
        type: 'scatter',
        mode: 'lines',
        fill: 'toself',
        fillcolor: withAlpha(BRANCH_COLORS[index], 0.75),
        line: { width: 0 },
        hoverinfo: 'skip',
        showlegend: false,
      })
      posteriorX += width
    })

    return traces
  }, [parsed, model, stages])

  const areaAnnotations: Annotation[] = useMemo(() => {
    const items: Annotation[] = [
      {
        ...labelStyle(INK_2),
        xref: 'paper',
        yref: 'paper',
        x: 0.004,
        y: 0.996,
        xanchor: 'left',
        yanchor: 'top',
        text: '单位正方形 = 样本空间 Ω（面积 1）',
      },
      {
        ...labelStyle(GAMBOGE),
        xref: 'paper',
        yref: 'paper',
        x: 0.996,
        y: 0.996,
        xanchor: 'right',
        yanchor: 'top',
        text:
          model.totalB > 0
            ? `P(B) = ${fmt(model.totalB, 4)}（阴影面积之和）`
            : 'P(B) = 0：分母为零，后验不可得',
      },
    ]

    // 先验标签：窄band容易挤在一起，用两层错开
    const lastAtLevel: number[] = []
    parsed.forEach((item, index) => {
      const x0 = model.cumulative[index]
      const x1 = model.cumulative[index + 1]
      const center = (x0 + x1) / 2
      const width = x1 - x0
      let level = 0
      while (
        level < 1 &&
        lastAtLevel[level] !== undefined &&
        Math.abs(center - lastAtLevel[level]) < 0.2
      ) {
        level += 1
      }
      lastAtLevel[level] = center
      const labelY = level === 0 ? 1.04 : 1.15
      const narrow = width < 0.14
      // 贴着画面边缘的标签改成向内展开，免得被裁掉
      const anchor =
        center < 0.12
          ? { x: 0, xanchor: 'left' as const }
          : center > 0.88
            ? { x: 1, xanchor: 'right' as const }
            : { x: center, xanchor: 'center' as const }
      const text = narrow
        ? `${item.symbol} ${item.label}<br>先验 ${fmt(model.priorEff[index], 4)}<br>P(${item.symbol}∩B) = ${fmt(
            model.joints[index],
            4
          )}`
        : `${item.symbol} ${item.label} · 先验 ${fmt(model.priorEff[index], 4)}`
      items.push({
        ...labelStyle(BRANCH_COLORS[index]),
        x: anchor.x,
        y: labelY,
        xanchor: anchor.xanchor,
        yanchor: 'bottom',
        align: 'center',
        text,
      })

      // 联合概率（面积）标在阴影格上
      if (!narrow) {
        const height = model.likelihoodEff[index]
        const labelYCell = height >= 0.35 ? height - 0.075 : height + 0.05
        items.push({
          ...labelStyle(BRANCH_COLORS[index]),
          x: center,
          y: labelYCell,
          xanchor: 'center',
          yanchor: 'middle',
          text: `P(${item.symbol}∩B) = ${fmt(model.joints[index], 4)}`,
        })
      }
    })

    // 联合概率条上的数值
    let jointX = 0
    parsed.forEach((_item, index) => {
      const width = model.joints[index] * stages.joint
      if (width >= 0.1) {
        items.push({
          ...labelStyle(INK, { font: { family: PLOT_SERIF, size: 11, color: INK } }),
          x: jointX + width / 2,
          y: (AREA_STRIP1.bottom + AREA_STRIP1.top) / 2,
          xanchor: 'center',
          yanchor: 'middle',
          text: fmt(model.joints[index], 4),
        })
      }
      jointX += width
    })

    // 后验条上的数值
    let posteriorX = 0
    parsed.forEach((item, index) => {
      const width = Number.isFinite(model.posterior[index]) ? model.posterior[index] : 0
      if (width >= 0.12) {
        items.push({
          ...labelStyle(INK, { font: { family: PLOT_SERIF, size: 11, color: INK } }),
          x: posteriorX + width / 2,
          y: (AREA_STRIP2.bottom + AREA_STRIP2.top) / 2,
          xanchor: 'center',
          yanchor: 'middle',
          text: `P(${item.symbol}|B) = ${fmt(model.posterior[index], 4)}`,
        })
      } else {
        const center = posteriorX + width / 2
        items.push({
          ...labelStyle(BRANCH_COLORS[index], {
            font: { family: PLOT_SERIF, size: 11, color: BRANCH_COLORS[index] },
          }),
          x: center < 0.08 ? 0 : center > 0.92 ? 1 : center,
          y: AREA_STRIP2.bottom - 0.015,
          xanchor: center < 0.08 ? 'left' : center > 0.92 ? 'right' : 'center',
          yanchor: 'top',
          text: `P(${item.symbol}|B) = ${fmt(model.posterior[index], 4)}`,
        })
      }
      posteriorX += width
    })

    // 两条条带的说明
    items.push({
      ...labelStyle(INK_2),
      x: 0,
      y: -0.03,
      xanchor: 'left',
      yanchor: 'top',
      text: `上排条带：联合概率 P(Aᵢ∩B)（面积），总宽 = P(B) = ${fmt(model.totalB, 4)}`,
    })
    items.push({
      ...labelStyle(INK_2),
      x: 0,
      y: -0.24,
      xanchor: 'left',
      yanchor: 'top',
      text: '下排条带：后验 P(Aᵢ|B)（÷ P(B) 归一化，总宽 = 1）',
    })

    return items
  }, [parsed, model, stages])

  const areaShapes: Shape[] = useMemo(() => {
    const shapes: Shape[] = []
    // 先验分界线
    for (let index = 1; index < parsed.length; index++) {
      shapes.push({
        type: 'line',
        x0: model.cumulative[index],
        x1: model.cumulative[index],
        y0: 0,
        y1: AREA_SQUARE_TOP,
        line: { color: INK_3, width: 1, dash: 'dot' },
      })
    }
    // 联合概率条的总宽（P(B)）
    shapes.push({
      type: 'rect',
      x0: 0,
      x1: model.totalB * stages.joint,
      y0: AREA_STRIP1.bottom,
      y1: AREA_STRIP1.top,
      fillcolor: 'rgba(0, 0, 0, 0)',
      line: { color: GAMBOGE, width: 1.2, dash: 'dash' },
    })
    // 后验条的总宽（归一化后为 1）
    shapes.push({
      type: 'rect',
      x0: 0,
      x1: 1,
      y0: AREA_STRIP2.bottom,
      y1: AREA_STRIP2.top,
      fillcolor: 'rgba(0, 0, 0, 0)',
      line: { color: INK_3, width: 1, dash: 'dot' },
    })
    return shapes
  }, [parsed, model, stages])

  const areaLayout: Layout = useMemo(
    () => ({
      uirevision: 'bayes-area',
      xaxis: axisWithView(
        { title: '概率轴（横向按先验切分）', showspikes: false },
        areaView?.x ?? [-0.04, 1.06]
      ),
      yaxis: axisWithView(
        { title: '概率轴（纵向按似然切分）', showspikes: false },
        areaView?.y ?? [-0.5, 1.26]
      ),
      showlegend: false,
      hovermode: 'closest',
      dragmode: 'pan',
      editable: false,
      autosize: true,
      annotations: areaAnnotations,
      shapes: areaShapes,
      margin: { t: 16, r: 16, b: 44, l: 52 },
    }),
    [areaView, areaAnnotations, areaShapes]
  )

  /* ---------------------------------------------------------------------
   * 推导流程图
   * ------------------------------------------------------------------- */

  const rowYs = useMemo(() => (eventCount === 3 ? [0.74, 0.5, 0.26] : [0.66, 0.34]), [eventCount])

  const flowShapes: Shape[] = useMemo(() => {
    const shapes: Shape[] = []
    rowYs.forEach((rowY, index) => {
      const color = BRANCH_COLORS[index]
      const alpha = stages.prior
      // 样本空间 Ω 分出各个假设
      shapes.push({
        type: 'line',
        x0: FLOW.root + FLOW.halfWidth * 0.6,
        x1: FLOW.prior - FLOW.halfWidth,
        y0: 0.5,
        y1: rowY,
        line: { color: withAlpha(color, alpha), width: 1.4 },
      })
      const connectors: [number, number][] = [
        [FLOW.prior, FLOW.likelihood],
        [FLOW.likelihood, FLOW.joint],
        [FLOW.joint, FLOW.posterior],
      ]
      connectors.forEach(([from, to], order) => {
        const stageAlpha = [stages.likelihood, stages.joint, stages.posterior][order]
        shapes.push({
          type: 'line',
          x0: from + FLOW.halfWidth,
          x1: to - FLOW.halfWidth,
          y0: rowY,
          y1: rowY,
          line: { color: withAlpha(INK_3, stageAlpha), width: 1.2 },
        })
      })
    })
    return shapes
  }, [rowYs, stages])

  const flowAnnotations: Annotation[] = useMemo(() => {
    const items: Annotation[] = [
      {
        ...labelStyle(INK_2),
        xref: 'paper',
        yref: 'paper',
        x: 0.004,
        y: 0.996,
        xanchor: 'left',
        yanchor: 'top',
        text: `证据 B = ${evidenceName || 'B'}；Ω = 样本空间`,
      },
    ]

    // 列标题
    const headers: { x: number; title: string; formula: string; color: string }[] = [
      { x: FLOW.prior, title: '先验', formula: 'P(Aᵢ)', color: INK_2 },
      { x: FLOW.likelihood, title: '似然', formula: 'P(B|Aᵢ)', color: AZURITE },
      { x: FLOW.joint, title: '联合', formula: 'P(Aᵢ∩B)', color: GAMBOGE },
      { x: FLOW.posterior, title: '后验', formula: 'P(Aᵢ|B)', color: PURPLE },
    ]
    headers.forEach((header) => {
      items.push({
        ...labelStyle(header.color),
        x: header.x,
        y: 1.0,
        xanchor: 'center',
        yanchor: 'middle',
        align: 'center',
        text: `${header.title}<br>${header.formula}`,
      })
    })

    // 根节点
    items.push({
      ...labelStyle(INK_2),
      x: FLOW.root,
      y: 0.5,
      xanchor: 'center',
      yanchor: 'middle',
      align: 'center',
      text: 'Ω',
    })

    parsed.forEach((item, index) => {
      const rowY = rowYs[index]
      const color = BRANCH_COLORS[index]
      const posteriorText = Number.isFinite(model.posterior[index])
        ? fmt(model.posterior[index], 4)
        : '不可得'

      const node = (x: number, text: string, textColor: string, alpha: number, hover: string) => ({
        ...labelStyle(withAlpha(textColor, Math.max(0.25, alpha)), {
          bordercolor: withAlpha(color, Math.max(0.25, alpha)),
          borderwidth: 1.2,
          bgcolor: 'rgba(251, 250, 245, 0.94)',
          align: 'center',
        }),
        x,
        y: rowY,
        xanchor: 'center',
        yanchor: 'middle',
        text,
        hovertext: hover,
      })

      items.push(
        node(
          FLOW.prior,
          `${item.symbol}<br>${item.label}<br>${fmt(model.priorEff[index], 4)}`,
          INK_2,
          stages.prior,
          `先验 P(${item.symbol}) = ${fmt(model.priorEff[index], 4)}`
        )
      )
      items.push(
        node(
          FLOW.likelihood,
          fmt(model.likelihoodEff[index], 4),
          AZURITE,
          stages.likelihood,
          `似然 P(${evidenceName || 'B'}|${item.symbol}) = ${fmt(model.likelihoodEff[index], 4)}`
        )
      )
      items.push(
        node(
          FLOW.joint,
          fmt(model.joints[index], 4),
          GAMBOGE,
          stages.joint,
          `联合 P(${item.symbol}∩${evidenceName || 'B'}) = ${fmt(model.joints[index], 4)}`
        )
      )
      items.push(
        node(
          FLOW.posterior,
          posteriorText,
          PURPLE,
          stages.posterior,
          `后验 P(${item.symbol}|${evidenceName || 'B'}) = ${posteriorText}`
        )
      )

      // 连接线上的运算符
      const operators: { x: number; text: string; alpha: number }[] = [
        { x: (FLOW.prior + FLOW.likelihood) / 2, text: '×', alpha: stages.likelihood },
        { x: (FLOW.likelihood + FLOW.joint) / 2, text: '=', alpha: stages.joint },
        {
          x: (FLOW.joint + FLOW.posterior) / 2,
          text: mode === 'accumulate' ? `÷ P(Bⁿ)` : '÷ P(B)',
          alpha: stages.posterior,
        },
      ]
      operators.forEach((operator) => {
        items.push({
          ...labelStyle(withAlpha(INK_2, Math.max(0.3, operator.alpha)), {
            font: {
              family: PLOT_SERIF,
              size: 11,
              color: withAlpha(INK_2, Math.max(0.3, operator.alpha)),
            },
          }),
          x: operator.x,
          y: rowY + 0.115,
          xanchor: 'center',
          yanchor: 'middle',
          text: operator.text,
        })
      })
    })

    return items
  }, [parsed, model, stages, rowYs, mode, evidenceName])

  const flowLayout: Layout = useMemo(
    () => ({
      uirevision: 'bayes-flow',
      xaxis: axisWithView(
        { title: '', showspikes: false, showticklabels: false },
        treeView?.x ?? [-0.02, 1.02]
      ),
      yaxis: axisWithView(
        { title: '', showspikes: false, showticklabels: false },
        treeView?.y ?? [-0.06, 1.12]
      ),
      showlegend: false,
      hovermode: 'closest',
      dragmode: 'pan',
      editable: false,
      autosize: true,
      annotations: flowAnnotations,
      shapes: flowShapes,
      margin: { t: 12, r: 12, b: 30, l: 20 },
    }),
    [treeView, flowAnnotations, flowShapes]
  )

  const flowData: Trace[] = useMemo(
    () => [
      {
        x: [0, 1],
        y: [0, 1],
        type: 'scatter',
        mode: 'markers',
        marker: { size: 1, opacity: 0 },
        hoverinfo: 'skip',
        showlegend: false,
      },
    ],
    []
  )

  /* ---------------------------------------------------------------------
   * 读数条与说明文案
   * ------------------------------------------------------------------- */

  const renderReadout = () => {
    return (
      <div
        className={'viz-readout' + (eventCount === 2 ? ' cols-3' : '')}
        aria-label="贝叶斯公式实时读数"
      >
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前状态</span>
          <span className="viz-readout-formula">
            P(Aᵢ|B) = P(Aᵢ)P(B|Aᵢ) / P(B)，P(B) = Σᵢ P(Aᵢ)P(B|Aᵢ)
            {mode === 'accumulate' ? `（${obsCount} 次独立观测）` : ''}
          </span>
        </div>

        <span className="viz-readout-side" style={{ color: INK_2 }}>
          先验
        </span>
        {parsed.map((item, index) => (
          <span className="viz-readout-cell" key={'prior-' + index}>
            <span style={{ color: BRANCH_COLORS[index] }}>{item.symbol}</span> P ={' '}
            <b>{fmt(model.priorEff[index], 4)}</b>
          </span>
        ))}

        <span className="viz-readout-side" style={{ color: AZURITE }}>
          似然
        </span>
        {parsed.map((item, index) => (
          <span className="viz-readout-cell" key={'likelihood-' + index}>
            <span style={{ color: BRANCH_COLORS[index] }}>{item.symbol}</span> P(B|A) ={' '}
            <b>{fmt(model.likelihoodEff[index], 4)}</b>
          </span>
        ))}

        <span className="viz-readout-side" style={{ color: GAMBOGE }}>
          联合
        </span>
        {parsed.map((item, index) => (
          <span className="viz-readout-cell" key={'joint-' + index}>
            <span style={{ color: BRANCH_COLORS[index] }}>{item.symbol}</span> P(A∩B) ={' '}
            <b>{fmt(model.joints[index], 4)}</b>
          </span>
        ))}

        <span className="viz-readout-side" style={{ color: PURPLE }}>
          后验
        </span>
        {parsed.map((item, index) => (
          <span
            className={
              'viz-readout-cell ' +
              (verdicts[index] === 'support' ? 'ok' : verdicts[index] === 'neutral' ? '' : 'bad')
            }
            key={'posterior-' + index}
          >
            <span style={{ color: BRANCH_COLORS[index] }}>{item.symbol}</span> P(A|B) ={' '}
            <b>
              {Number.isFinite(model.posterior[index]) ? fmt(model.posterior[index], 4) : '不可得'}
            </b>
          </span>
        ))}

        <span className="viz-readout-side" style={{ color: INK_2 }}>
          全概率
        </span>
        <span className="viz-readout-cell">
          P(B) = <b>{fmt(model.totalB, 4)}</b>
        </span>
        <span
          className={
            'viz-readout-cell ' +
            (model.totalB > 0 ? (Math.abs(model.posteriorSum - 1) < 1e-9 ? 'ok' : 'bad') : 'bad')
          }
        >
          {model.totalB > 0 ? (
            <>
              Σ 后验 = <b>{fmt(model.posteriorSum, 4)}</b>{' '}
              {Math.abs(model.posteriorSum - 1) < 1e-9 ? '✓' : '✗'}
            </>
          ) : (
            'P(B) = 0：分母为零，后验不可得'
          )}
        </span>

        <span className="viz-readout-side" style={{ color: INK_2 }}>
          证据
        </span>
        {parsed.map((item, index) => {
          const verdict = verdicts[index]
          const ratio = model.ratios[index]
          const cellClass =
            verdict === 'support'
              ? 'ok'
              : verdict === 'oppose' || verdict === 'unavailable'
                ? 'bad'
                : ''
          return (
            <span className={'viz-readout-cell ' + cellClass} key={'ratio-' + index}>
              <span style={{ color: BRANCH_COLORS[index] }}>{item.symbol}</span> 比值 ={' '}
              <b>{Number.isFinite(ratio) ? fmt(ratio, 4) : '不可得'}</b> · {verdictText[verdict]}
            </span>
          )
        })}
      </div>
    )
  }

  /** 结论全部由当前数值比较得出 */
  const conclusion = useMemo(() => {
    if (!(model.totalB > 0)) {
      const contributors = parsed.filter((_item, index) => model.priorEff[index] > 0)
      const detail =
        contributors.length > 0
          ? contributors
              .map((item) => `${item.symbol} 的似然为 ${fmt(item.likelihood, 4)}`)
              .join('、')
          : '没有先验大于 0 的假设'
      return `P(B) = 0（${detail}），贝叶斯公式的分母为零：后验不可得（不是 0）。`
    }
    const parts = parsed.map((item, index) => {
      const verdict = verdicts[index]
      if (verdict === 'unavailable') {
        return `${item.symbol}（${item.label}）的先验为 0，它与 B 的联合概率为 0，后验仍然是 0。`
      }
      const direction = verdict === 'support' ? '上升' : verdict === 'oppose' ? '下降' : '不变'
      return `${item.symbol}（${item.label}）的后验 ${fmt(model.posterior[index], 4)}，比先验 ${fmt(
        model.priorEff[index],
        4
      )} ${direction}（${verdictText[verdict]}，比值 ${fmt(model.ratios[index], 4)}）。`
    })
    return `当前 P(B) = ${fmt(model.totalB, 4)} = Σ P(Aᵢ)P(B|Aᵢ)。` + parts.join(' ')
  }, [parsed, model, verdicts])

  /** 假阳性悖论一类情形：似然很高但后验仍然不高 */
  const paradoxNote = useMemo(() => {
    const hit = parsed
      .map((item, index) => ({ item, index }))
      .filter(
        ({ item, index }) =>
          item.likelihood >= 0.5 &&
          Number.isFinite(model.posterior[index]) &&
          model.posterior[index] <= 0.5
      )
    if (hit.length === 0) return null
    return hit
      .map(
        ({ item, index }) =>
          `${item.symbol}（${item.label}）下证据 B 的发生概率高达 ${fmt(
            item.likelihood,
            4
          )}，但观测到 B 之后 ${item.symbol} 的后验只有 ${fmt(
            model.posterior[index],
            4
          )}：它的先验只有 ${fmt(
            model.priorEff[index],
            4
          )}，而分母 P(B) = ${fmt(model.totalB, 4)} 里还有别的假设的贡献。似然高不等于后验高，后验还要和其它假设分同一个分母。`
      )
      .join(' ')
  }, [parsed, model])

  const activePreset = PRESETS.find((preset) => preset.id === activePresetId) ?? null

  const statusText =
    model.totalB > 0 ? `P(B) = ${fmt(model.totalB, 4)} · 后验可更新` : 'P(B) = 0 · 后验不可得'

  const subtitle =
    `证据「${evidenceName || 'B'}」下：` +
    parsed
      .map(
        (item, index) =>
          `P(${item.symbol}|${evidenceName || 'B'}) = ${
            Number.isFinite(model.posterior[index]) ? fmt(model.posterior[index], 4) : '不可得'
          }`
      )
      .join('，') +
    (mode === 'accumulate' ? `（${obsCount} 次独立观测）` : '')

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/probability"
        backLabel="返回概率统计"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '概率统计', path: '/subject/probability' },
          { label: '条件概率与贝叶斯' },
        ]}
        title="条件概率与贝叶斯公式"
      />

      <VisualizationWorkspace
        moduleId="bayes"
        visualizationTitle="贝叶斯公式可视化"
        controls={
          <ControlPanel
            title="贝叶斯参数"
            subtitle="调整假设的先验与似然"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                >
                  {isPlaying ? '暂停' : '播放推导动画'}
                </button>
                <button className="btn btn-secondary btn-sm" onClick={resetAnimation}>
                  重置
                </button>
                <div className="limit-speed-control">
                  <label>速度</label>
                  <input
                    type="range"
                    min="0.5"
                    max="3"
                    step="0.5"
                    value={speed}
                    onChange={(e) => setSpeed(parseFloat(e.target.value))}
                  />
                </div>
                <div className="limit-scrub-control">
                  <label>{mode === 'accumulate' ? '观测次数' : '推导进度'}</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <div className="form-section-title">证据与假设</div>
              <div className="form-group">
                <label>证据事件 B</label>
                <input
                  type="text"
                  value={evidenceName}
                  onChange={(e) => {
                    setEvidenceName(e.target.value)
                    setActivePresetId(null)
                  }}
                  placeholder="例如: 检验阳性"
                />
              </div>
              <div className="form-group">
                <label>假设个数</label>
                <select
                  className="form-select"
                  value={eventCount}
                  onChange={(e) => handleEventCountChange(parseInt(e.target.value))}
                >
                  <option value={2}>2 个假设</option>
                  <option value={3}>3 个假设</option>
                </select>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">先验与似然</div>
              {parsed.map((item, index) => (
                <div key={item.symbol}>
                  <div className="form-group">
                    <label>假设名称 {item.symbol}</label>
                    <input
                      type="text"
                      value={events[index].label}
                      onChange={(e) => updateEvent(index, { label: e.target.value })}
                    />
                  </div>
                  <div className="form-group">
                    <label>先验 P({item.symbol})</label>
                    <input
                      type="number"
                      min={0}
                      max={1}
                      step="0.01"
                      value={events[index].priorText}
                      onChange={(e) => updateEvent(index, { priorText: e.target.value })}
                    />
                    <div className="slider-container">
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step="0.01"
                        value={item.prior}
                        onChange={(e) => updateEvent(index, { priorText: e.target.value })}
                        style={{ flex: 1 }}
                      />
                      <span className="slider-value">{fmt(item.prior, 4)}</span>
                    </div>
                  </div>
                  <div className="form-group">
                    <label>似然 P(B|{item.symbol})</label>
                    <input
                      type="number"
                      min={0}
                      max={1}
                      step="0.01"
                      value={events[index].likelihoodText}
                      onChange={(e) => updateEvent(index, { likelihoodText: e.target.value })}
                    />
                    <div className="slider-container">
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step="0.01"
                        value={item.likelihood}
                        onChange={(e) => updateEvent(index, { likelihoodText: e.target.value })}
                        style={{ flex: 1 }}
                      />
                      <span className="slider-value">{fmt(item.likelihood, 4)}</span>
                    </div>
                  </div>
                </div>
              ))}
              {model.normalized && (
                <button className="btn btn-secondary btn-sm" onClick={normalizePriors}>
                  把先验归一化到 1
                </button>
              )}
            </div>

            <div className="form-section">
              <div className="form-section-title">证据累积</div>
              <div className="form-group">
                <label>动画模式</label>
                <select
                  className="form-select"
                  value={mode}
                  onChange={(e) => handleModeChange(e.target.value as AnimationMode)}
                >
                  <option value="derive">推导动画：先验 → 似然 → 联合 → 后验</option>
                  <option value="accumulate">证据累积：同组似然多次独立观测</option>
                </select>
              </div>
              <div className="form-group">
                <label>独立观测次数 n</label>
                <input
                  type="number"
                  min={1}
                  max={MAX_OBS}
                  step={1}
                  value={obsCount}
                  onChange={(e) => handleObsCountChange(parseFloat(e.target.value))}
                  disabled={mode !== 'accumulate'}
                />
                <div className="slider-container">
                  <input
                    type="range"
                    min={1}
                    max={MAX_OBS}
                    step={1}
                    value={obsCount}
                    onChange={(e) => handleObsCountChange(parseFloat(e.target.value))}
                    disabled={mode !== 'accumulate'}
                    style={{ flex: 1 }}
                  />
                  <span className="slider-value">{obsCount}</span>
                </div>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">预设示例</div>
              <div className="limit-example-chips">
                {PRESETS.map((preset) => (
                  <button
                    key={preset.id}
                    className={
                      'limit-example-chip ' + (activePresetId === preset.id ? 'active' : '')
                    }
                    onClick={() => applyPreset(preset)}
                    title={preset.description}
                  >
                    <span className="limit-example-name">{preset.name}</span>
                    <span className="limit-example-desc">{preset.description}</span>
                  </button>
                ))}
              </div>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {inputErrors.length > 0 && <ErrorState message={inputErrors.join('；')} />}
            {model.priorSum <= 0 ? (
              <div className="empty-state">
                <div className="empty-state-icon">📐</div>
                <p>
                  所有先验都是 0：样本空间没有任何假设划分，P(B) 与后验都不可得。
                  请先给至少一个假设一个正的先验。
                </p>
              </div>
            ) : (
              <VisualizationCard
                title="贝叶斯公式可视化"
                subtitle={subtitle}
                rightAction={
                  <span
                    className={'limit-status-badge ' + (model.totalB > 0 ? 'success' : 'warning')}
                  >
                    {statusText}
                  </span>
                }
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <div
                      className="bayes-panels"
                      style={{
                        position: 'absolute',
                        inset: 0,
                        display: 'flex',
                        gap: '10px',
                      }}
                    >
                      <div
                        style={{
                          position: 'relative',
                          flex: '1 1 0',
                          minWidth: 0,
                          minHeight: 0,
                        }}
                      >
                        <Plot
                          data={areaData as unknown as PlotParams['data']}
                          layout={areaLayout as unknown as PlotParams['layout']}
                          config={{ responsive: true, scrollZoom: true }}
                          onRelayout={(event: PlotRelayoutEvent) => {
                            const next = readViewRange(
                              event as unknown as Record<string, unknown>,
                              areaView
                            )
                            if (next === 'reset') setAreaView(null)
                            else if (next) setAreaView(next)
                          }}
                          style={{ width: '100%', height: '100%' }}
                        />
                      </div>
                      <div
                        style={{
                          position: 'relative',
                          flex: '1 1 0',
                          minWidth: 0,
                          minHeight: 0,
                        }}
                      >
                        <Plot
                          data={flowData as unknown as PlotParams['data']}
                          layout={flowLayout as unknown as PlotParams['layout']}
                          config={{ responsive: true, scrollZoom: true }}
                          onRelayout={(event: PlotRelayoutEvent) => {
                            const next = readViewRange(
                              event as unknown as Record<string, unknown>,
                              treeView
                            )
                            if (next === 'reset') setTreeView(null)
                            else if (next) setTreeView(next)
                          }}
                          style={{ width: '100%', height: '100%' }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </VisualizationCard>
            )}
          </>
        }
        infoPanels={
          <>
            <CollapsibleSection title="当前读数与判定" defaultExpanded={true}>
              <div className="info-grid">
                {parsed.flatMap((item, index) => [
                  <div className="info-item" key={'info-prior-' + index}>
                    <span>{item.symbol} 先验</span>
                    <span>{fmt(model.priorEff[index], 4)}</span>
                  </div>,
                  <div className="info-item" key={'info-likelihood-' + index}>
                    <span>{item.symbol} 似然</span>
                    <span>{fmt(item.likelihood, 4)}</span>
                  </div>,
                  <div className="info-item" key={'info-joint-' + index}>
                    <span>{item.symbol} 联合</span>
                    <span>{fmt(model.joints[index], 4)}</span>
                  </div>,
                  <div className="info-item" key={'info-posterior-' + index}>
                    <span>{item.symbol} 后验</span>
                    <span>
                      {Number.isFinite(model.posterior[index])
                        ? fmt(model.posterior[index], 4)
                        : '不可得'}
                    </span>
                  </div>,
                  <div className="info-item" key={'info-ratio-' + index}>
                    <span>{item.symbol} 后验/先验</span>
                    <span>
                      {Number.isFinite(model.ratios[index])
                        ? fmt(model.ratios[index], 4)
                        : '不可得'}
                    </span>
                  </div>,
                  <div className="info-item" key={'info-verdict-' + index}>
                    <span>{item.symbol} 证据判定</span>
                    <span>{verdictText[verdicts[index]]}</span>
                  </div>,
                ])}
                <div className="info-item">
                  <span>全概率 P(B)</span>
                  <span>{fmt(model.totalB, 4)}</span>
                </div>
                <div className="info-item">
                  <span>先验之和</span>
                  <span>
                    {fmt(model.priorSum, 4)}
                    {model.normalized ? '（已归一化）' : ''}
                  </span>
                </div>
                <div className="info-item">
                  <span>后验之和</span>
                  <span>{fmt(model.posteriorSum, 4)}</span>
                </div>
                <div className="info-item">
                  <span>独立观测次数 n</span>
                  <span>{obsCount}</span>
                </div>
              </div>
              <p className="viz-note">{conclusion}</p>
              {paradoxNote && <p className="viz-note">{paradoxNote}</p>}
              {model.normalized && (
                <p className="viz-note">
                  先验之和为 {fmt(model.priorSum, 4)}，不等于 1，页面已按比例归一化后再参与计算：
                  图上与读数条显示的都是归一化后的先验。
                </p>
              )}
              {activePreset?.note && <p className="viz-note">{activePreset.note}</p>}
              <p className="viz-note">
                概率由页面本地计算，非后端接口：先验、似然、联合概率、全概率与后验全部在浏览器里用
                乘法公式与全概率公式算出，不涉及任何随机数。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="公式与推导" defaultExpanded={true}>
              <p>
                条件概率把「在 Aᵢ 已经发生的前提下 B 的概率」写成比值，于是可以反过来求
                P(Aᵢ∩B)；再把样本空间按假设划分，就得到全概率公式与贝叶斯公式。
              </p>
              {[
                'P(B\\mid A_i)=\\dfrac{P(A_i\\cap B)}{P(A_i)}',
                'P(A_i\\cap B)=P(A_i)\\,P(B\\mid A_i)',
                'P(B)=\\sum_i P(A_i)\\,P(B\\mid A_i)',
                'P(A_i\\mid B)=\\dfrac{P(A_i)\\,P(B\\mid A_i)}{P(B)}',
              ].map((formula) => {
                const html = renderLatex(formula, { displayMode: true })
                return html ? (
                  <div
                    key={formula}
                    dangerouslySetInnerHTML={createMarkup(html)}
                    style={{ margin: '0.5rem 0' }}
                  />
                ) : null
              })}
              <p>
                左边一图里：横向的宽度是先验 P(Aᵢ)，纵向的高度是似然 P(B|Aᵢ)，
                阴影格的面积就是联合概率 P(Aᵢ∩B)；所有阴影面积加起来就是分母 P(B)。
                右边一图把这四步连成推导链，从先验乘上似然得到联合，再除以 P(B) 得到后验。
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
              <p>
                <span style={{ color: CINNABAR }}>▮</span> 假设 A₁ 的先验宽度、阴影面积与后验宽度
                （A₂ 为靛蓝，A₃ 为草绿，三种颜色在两个图里一致）
                <br />
                <span style={{ color: AZURITE }}>│</span> 似然 P(B|Aᵢ)：决定每条竖带里 B 占据的高度
                <br />
                <span style={{ color: GAMBOGE }}>▬</span> 联合概率 P(Aᵢ∩B)：面积图中阴影格的面积，
                也是下方条带里一段的长度
                <br />
                <span style={{ color: PURPLE }}>▬</span> 后验 P(Aᵢ|B)：最下方条带按 P(B)
                归一化后的宽度
                <br />
                <span style={{ color: INK_3 }}>┄</span> 单位正方形的边界、先验分界线与条带的总宽
                <br />
                <span style={{ color: INK_2 }}>×</span> 推导流程图里的运算符：先验乘似然得联合，
                再除以 P(B) 得后验
              </p>
            </CollapsibleSection>

            <CollapsibleSection title="常见误区" defaultExpanded={false}>
              <p>
                <strong>假阳性悖论：</strong>
                检验的灵敏度再高，阳性结果也不等于患病概率高。当基础概率（发病率）很低时，
                假阳性的绝对数量会超过真阳性——上面的「假阳性悖论」预设正是这种情况。
              </p>
              <p>
                <strong>先验不能为零以外的「未知」：</strong>
                先验为 0 的假设永远不会在后验里出现（联合概率恒为 0）； 先验之和必须是
                1，否则说明假设没有穷尽样本空间。
              </p>
              <p>
                <strong>分母为零时后验不可得：</strong>
                若所有假设下 B 的概率都是 0，则 P(B) = 0，贝叶斯公式无解，
                此时应说「后验不可得」，而不是「后验等于 0」。
              </p>
              <p>
                <strong>独立观测才能连乘：</strong>
                证据累积模式把 n 次观测当作独立重复，概率连乘； 若几次观测并不独立，似然不能简单地取
                n 次方。
              </p>
            </CollapsibleSection>
          </>
        }
      />
    </div>
  )
}
