import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { PlotParams } from 'react-plotly.js'
import type { PlotRelayoutEvent } from 'plotly.js'
import Plot from '../components/Plot'
import { calculusApi } from '../services/api'
import { debounce } from '../utils/timing'
import { axisWithView, readViewRange, type ViewRange } from '../utils/viewRange'
import PageHeader from '../components/PageHeader'
import ControlPanel from '../components/ControlPanel'
import VisualizationCard from '../components/VisualizationCard'
import LoadingState from '../components/LoadingState'
import ErrorState from '../components/ErrorState'
import VisualizationWorkspace from '../components/VisualizationWorkspace'
import CollapsibleSection from '../components/CollapsibleSection'
import { AZURITE, CINNABAR, GAMBOGE, INK, MALACHITE } from '../lib/plotTheme'
import { fmt, labelStyle } from '../lib/plotAnnotations'
import { useShareState } from '../lib/shareState'

/**
 * 一条曲线的描述。只写本页真正用到的字段，避免 any。
 */
interface Trace {
  x?: number[]
  y?: Array<number | null>
  type?: 'scatter'
  mode?: 'lines' | 'markers' | 'lines+markers'
  name?: string
  line?: { color?: string; width?: number; dash?: string; opacity?: number }
  marker?: {
    color?: string
    size?: number
    symbol?: string
    opacity?: number
    line?: { color?: string; width?: number }
  }
  hoverinfo?: string
  showlegend?: boolean
}

/** 图上标注与形状：plotly 的字段很宽，这里用宽松的键值对描述 */
type Annotation = Record<string, unknown>
type Shape = Record<string, unknown>

/** 坐标轴配置：标题、零线、尖刺与视口范围 */
interface AxisSpec {
  title: string
  zeroline: boolean
  showspikes: boolean
  autorange: boolean
  range?: [number, number]
}

/** 本页的图表布局：字段名与 plotly 的 layout 对齐 */
interface PlotLayout {
  uirevision: string
  xaxis: AxisSpec
  yaxis: AxisSpec
  showlegend: boolean
  hovermode: string
  dragmode: string
  autosize: boolean
  annotations: Annotation[]
  shapes: Shape[]
  margin: { t: number; r: number; b: number; l: number }
}

interface SequenceTerm {
  n: number
  value: number | null
}

interface SequenceLimitData {
  terms: SequenceTerm[]
  limit: number | null
  computed_limit: number | null
  assumed: boolean
  epsilon: number
  N: number | null
  exists: boolean
  has_limit: boolean
  last_violation: { n: number; value: number } | null
  scan_terms: number
}

interface SequenceExample {
  name: string
  sequence: string
  description: string
}

const EXAMPLES: SequenceExample[] = [
  { name: '1/n → 0', sequence: '1/n', description: '最基本的收敛数列' },
  { name: '(1+1/n)ⁿ → e', sequence: '(1+1/n)**n', description: '重要极限：单调递增收敛' },
  { name: 'n/(n+1) → 1', sequence: 'n/(n+1)', description: '从下方单调趋近 1' },
  { name: '(-1)ⁿ/n → 0', sequence: '(-1)**n/n', description: '震荡但振幅衰减，极限存在' },
  { name: 'sin(n)/n → 0', sequence: 'sin(n)/n', description: '有界函数除以 n，极限为 0' },
  { name: '(-1)ⁿ 发散', sequence: '(-1)**n', description: '在 ±1 之间来回跳，找不到 N' },
  { name: 'n²/(n+1) → ∞', sequence: 'n**2/(n+1)', description: '趋于无穷，不存在有限极限' },
]

/** 趋近动画一轮的时长（毫秒），实际时长再除以速度 */
const ANIMATION_DURATION_MS = 7000

/**
 * 数列通项的前端基础校验：必须含变量 n，只允许数字、运算符与常用函数名。
 * 真正的安全解析在后端（白名单 AST）。
 */
function isValidSequenceExpression(expr: string): boolean {
  if (!expr || expr.trim().length === 0) return false
  const cleaned = expr.trim().replace(/\s+/g, '')
  if (!/^[0-9+\-*/()^.,a-zA-Z_]+$/.test(cleaned)) return false
  return /n/.test(cleaned)
}

/** 卡片副标题：把当前极限写成一句话 */
function limitSentence(sequence: string, data: SequenceLimitData | null): string {
  if (!data) return '输入数列通项，观察 n 增大时 aₙ 的走向'
  const head = 'lim(n→∞) ' + sequence
  if (data.limit === null) return head + ' 不存在 · 没有极限就没有 ε 带，也找不到 N'
  const tail = data.assumed
    ? ' = ' + fmt(data.limit, 4) + '（你填的 A）'
    : data.has_limit
      ? ' = ' + fmt(data.limit, 4)
      : ' ≠ ' + fmt(data.limit, 4) + '（你填的 A，数列本身不收敛）'
  return head + tail + ' · 黄色是 ε 带，绿色竖线是 N'
}

export default function SequenceLimit() {
  // 分享状态：把数列通项、ε 与项数编码进 URL，复制链接即可复现这张图。
  // 初值先过一遍本页的校验与控件范围，坏链接回退到默认而不是把页面带进报错态。
  const { initial: shared, publish: publishShare } = useShareState({
    seq: '1/n',
    eps: 0.2,
    n: 60,
  })
  const [sequence, setSequence] = useState(() =>
    isValidSequenceExpression(shared.seq) ? shared.seq : '1/n'
  )
  const [epsilon, setEpsilon] = useState(() => Math.min(1, Math.max(0.05, shared.eps)))
  const [maxTerms, setMaxTerms] = useState(() => Math.round(Math.min(120, Math.max(10, shared.n))))
  const [assumedLimit, setAssumedLimit] = useState<number | null>(null)
  const [data, setData] = useState<SequenceLimitData | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [isUpdating, setIsUpdating] = useState(false)
  const [viewRange, setViewRange] = useState<ViewRange | null>(null)

  // 动画：进度 0→1 映射到 n 从 1 走到最后一项
  const [isPlaying, setIsPlaying] = useState(false)
  const [progress, setProgress] = useState(0)
  const [animationSpeed, setAnimationSpeed] = useState(1)
  const progressRef = useRef(0)

  // 换题目时回到自动定标
  useEffect(() => {
    setViewRange(null)
  }, [sequence, assumedLimit])

  // 参数变化时同步进 URL（250ms 防抖、replace，不污染历史栈）
  useEffect(() => {
    publishShare({ seq: sequence, eps: epsilon, n: maxTerms })
  }, [sequence, epsilon, maxTerms, publishShare])

  const fetchData = useCallback(
    async (isManual = false) => {
      if (!isValidSequenceExpression(sequence)) {
        if (isManual) setError('请输入含变量 n 的数列通项，例如 1/n、(-1)**n/n')
        setIsUpdating(false)
        return
      }
      setIsUpdating(true)
      setError(null)
      try {
        const response = await calculusApi.sequenceLimit({
          sequence,
          epsilon,
          max_terms: maxTerms,
          limit: assumedLimit,
        })
        if (response.success) {
          setData(response.data)
        } else if (isManual) {
          setError(response.error || '数列通项无法解析，请检查语法')
        }
      } catch {
        if (isManual) setError('无法解析数列通项，请检查输入')
      } finally {
        setLoading(false)
        setIsUpdating(false)
      }
    },
    [sequence, epsilon, maxTerms, assumedLimit]
  )

  // 输入时防抖取数：防抖函数只建一次，始终调用最新的 fetchData
  const fetchRef = useRef(fetchData)
  fetchRef.current = fetchData
  const debouncedFetch = useMemo(
    () =>
      debounce(() => {
        void fetchRef.current(true)
      }, 350),
    []
  )

  useEffect(() => {
    setLoading(true)
    debouncedFetch()
  }, [sequence, epsilon, maxTerms, assumedLimit, debouncedFetch])

  // 趋近动画
  useEffect(() => {
    if (!isPlaying) return undefined
    let frame = 0
    let last: number | null = null
    const duration = ANIMATION_DURATION_MS / animationSpeed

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
  }, [isPlaying, animationSpeed])

  // 数据更新时回到起点
  useEffect(() => {
    progressRef.current = 0
    setProgress(0)
    setIsPlaying(false)
  }, [data])

  const togglePlay = () => {
    if (!data || data.terms.length === 0) return
    if (!isPlaying && progressRef.current >= 1) {
      progressRef.current = 0
      setProgress(0)
    }
    setIsPlaying((prev) => !prev)
  }

  const resetAnimation = () => {
    setIsPlaying(false)
    progressRef.current = 0
    setProgress(0)
  }

  const seek = (value: number) => {
    setIsPlaying(false)
    progressRef.current = value
    setProgress(value)
  }

  const terms = data?.terms ?? []
  const nMax = terms.length > 0 ? terms[terms.length - 1].n : 1
  const currentIndex =
    terms.length === 0 ? -1 : Math.min(terms.length - 1, Math.round(progress * (terms.length - 1)))
  const currentTerm = currentIndex >= 0 ? terms[currentIndex] : null
  const revealed = currentIndex >= 0 ? terms.slice(0, currentIndex + 1) : []
  const future = currentIndex >= 0 ? terms.slice(currentIndex + 1) : terms

  const A = data?.limit ?? null
  const N = data?.N ?? null
  const currentValue = currentTerm?.value ?? null
  const deviation = A !== null && currentValue !== null ? Math.abs(currentValue - A) : null
  const insideBand = deviation !== null && data !== null ? deviation < data.epsilon : null

  // 默认视野：框住 ε 带与前几项，不要被整条数列撑开
  const defaultView = useMemo(() => {
    if (!data || data.terms.length === 0) return null
    const values = data.terms
      .map((term) => term.value)
      .filter((value): value is number => value !== null)
    if (values.length === 0) return null
    const lastN = data.terms[data.terms.length - 1].n
    const xRange: [number, number] = [0, lastN + 1]

    if (data.limit === null) {
      const low = Math.min(...values)
      const high = Math.max(...values)
      const pad = Math.max((high - low) * 0.15, 0.2)
      return { x: xRange, y: [low - pad, high + pad] as [number, number] }
    }

    const maxDeviation = Math.max(...values.map((value) => Math.abs(value - data.limit!)), 1e-6)
    // 尽量把最远的项也框进来，但 ε 带至少占画面高度的五分之一，否则窄带会被压成一条线
    const yHalf = Math.max(2.2 * data.epsilon, Math.min(1.05 * maxDeviation, 5 * data.epsilon))
    return {
      x: xRange,
      y: [data.limit - yHalf, data.limit + yHalf] as [number, number],
    }
  }, [data])

  const plotData: Trace[] = data
    ? [
        // 还没走到的项：淡化显示，让用户看到整体走向
        {
          x: future.map((term) => term.n),
          y: future.map((term) => term.value),
          type: 'scatter',
          mode: 'markers',
          name: '尚未走到的项',
          marker: { color: CINNABAR, size: 6, opacity: 0.22 },
          hoverinfo: 'x+y',
          showlegend: false,
        },
        // 已走过的项
        {
          x: revealed.map((term) => term.n),
          y: revealed.map((term) => term.value),
          type: 'scatter',
          mode: 'lines+markers',
          name: 'aₙ',
          line: { color: CINNABAR, width: 1.5, opacity: 0.5 },
          marker: { color: CINNABAR, size: 7 },
          hoverinfo: 'x+y',
          showlegend: false,
        },
        // 极限线 A
        ...(A !== null
          ? ([
              {
                x: [0, nMax + 1],
                y: [A, A],
                type: 'scatter',
                mode: 'lines',
                name: '极限 A',
                line: { color: GAMBOGE, width: 2, dash: 'dash' },
                hoverinfo: 'y',
                showlegend: false,
              },
            ] satisfies Trace[])
          : []),
        // 当前项到极限线的偏差线段：落在 ε 带内为石绿，跑出去为墨色
        ...(currentTerm && A !== null && currentValue !== null
          ? ([
              {
                x: [currentTerm.n, currentTerm.n],
                y: [currentValue, A],
                type: 'scatter',
                mode: 'lines',
                name: '偏差 |aₙ − A|',
                line: {
                  color: insideBand ? MALACHITE : INK,
                  width: 2,
                  dash: 'dot',
                },
                hoverinfo: 'skip',
                showlegend: false,
              },
            ] satisfies Trace[])
          : []),
        // 当前项
        ...(currentTerm
          ? ([
              {
                x: [currentTerm.n],
                y: [currentTerm.value],
                type: 'scatter',
                mode: 'markers',
                name: '当前项',
                marker: {
                  color: AZURITE,
                  size: 13,
                  symbol: 'circle',
                  line: { color: '#ffffff', width: 2 },
                },
                hoverinfo: 'name+x+y',
                showlegend: false,
              },
            ] satisfies Trace[])
          : []),
      ]
    : []

  const annotations: Annotation[] = data
    ? [
        ...(A !== null
          ? [
              {
                ...labelStyle(GAMBOGE),
                xref: 'paper',
                x: 0.995,
                y: A,
                xanchor: 'right',
                yanchor: 'bottom',
                text: 'A = ' + fmt(A),
              },
              {
                ...labelStyle(GAMBOGE),
                xref: 'paper',
                x: 0.995,
                y: A + data.epsilon,
                xanchor: 'right',
                yanchor: 'bottom',
                text: 'A + ε = ' + fmt(A + data.epsilon),
              },
              {
                ...labelStyle(GAMBOGE),
                xref: 'paper',
                x: 0.995,
                y: A - data.epsilon,
                xanchor: 'right',
                yanchor: 'top',
                text: 'A − ε = ' + fmt(A - data.epsilon),
              },
            ]
          : []),
        ...(N !== null
          ? [
              {
                ...labelStyle(MALACHITE),
                xref: 'x',
                yref: 'paper',
                x: N,
                y: 0.99,
                xanchor: 'left',
                yanchor: 'top',
                text: 'N = ' + N,
              },
            ]
          : []),
      ]
    : []

  const shapes: Shape[] = data
    ? [
        ...(A !== null
          ? [
              {
                type: 'rect',
                xref: 'paper',
                yref: 'y',
                x0: 0,
                y0: A - data.epsilon,
                x1: 1,
                y1: A + data.epsilon,
                fillcolor: 'rgba(176, 125, 31, 0.10)',
                line: { color: 'rgba(176, 125, 31, 0.55)', width: 1 },
              },
            ]
          : []),
        ...(N !== null
          ? [
              {
                type: 'line',
                xref: 'x',
                yref: 'paper',
                x0: N,
                x1: N,
                y0: 0,
                y1: 1,
                line: { color: MALACHITE, width: 2, dash: 'dot' },
              },
            ]
          : []),
      ]
    : []

  const layout: Partial<PlotLayout> = data
    ? {
        uirevision: 'sequence-' + sequence + '-' + (assumedLimit ?? 'auto'),
        xaxis: axisWithView(
          { title: 'n', zeroline: false, showspikes: false },
          viewRange?.x ?? defaultView?.x
        ),
        yaxis: axisWithView(
          { title: 'aₙ', zeroline: true, showspikes: false },
          viewRange?.y ?? defaultView?.y
        ),
        showlegend: false,
        hovermode: 'closest',
        dragmode: 'pan',
        autosize: true,
        annotations,
        shapes,
        margin: { t: 24, r: 24, b: 48, l: 56 },
      }
    : {}

  // 实时读数：把 ε-N 定义写成当前项的具体数值
  const renderReadout = () => {
    if (!data || !currentTerm) return null
    return (
      <div className="viz-readout" aria-label="当前项的实时读数">
        <div className="viz-readout-head">
          <span className="viz-readout-title">当前项</span>
          <span className="viz-readout-formula">n ≥ N ⇒ |aₙ − A| &lt; ε</span>
        </div>
        <span className="viz-readout-side" style={{ color: AZURITE }}>
          n = {currentTerm.n}
        </span>
        <span className="viz-readout-cell">
          aₙ = <b>{fmt(currentValue)}</b>
        </span>
        <span
          className={'viz-readout-cell ' + (insideBand === null ? '' : insideBand ? 'ok' : 'bad')}
        >
          {A === null || deviation === null ? (
            '没有极限值 A，无法比较'
          ) : (
            <>
              |aₙ − A| = <b>{fmt(deviation)}</b> {insideBand ? '<' : '≥'} ε = {fmt(data.epsilon)}{' '}
              {insideBand ? '✓' : '✗'}
            </>
          )}
        </span>
        <span
          className={'viz-readout-cell ' + (N === null ? '' : currentTerm.n >= N ? 'ok' : 'bad')}
        >
          {N === null ? (
            '找不到 N'
          ) : (
            <>
              n = {currentTerm.n} {currentTerm.n >= N ? '≥' : '<'} N = {N}{' '}
              {currentTerm.n >= N ? '✓' : '✗'}
            </>
          )}
        </span>
      </div>
    )
  }

  const statusText = (() => {
    if (!data) return ''
    if (data.exists && data.N !== null) {
      return 'N = ' + data.N + '：n ≥ ' + data.N + ' 时全部落在 ε 带内'
    }
    if (data.assumed && data.computed_limit === null) {
      return '这个数列不收敛：找不到满足条件的 N'
    }
    if (data.assumed) {
      return (
        'A = ' +
        fmt(data.limit) +
        ' 不是这个数列的极限（实际趋于 ' +
        fmt(data.computed_limit) +
        '）：找不到 N'
      )
    }
    if (data.has_limit) {
      return (
        '收敛到 ' +
        fmt(data.limit) +
        '，但前 ' +
        data.scan_terms +
        ' 项里一直有项跑出 ε 带：N 超出扫描范围'
      )
    }
    return '这个数列不收敛（或趋于无穷）：找不到 N'
  })()

  return (
    <div className="detail-page">
      <PageHeader
        backTo="/subject/calculus"
        backLabel="返回微积分"
        breadcrumbs={[
          { label: '首页', path: '/' },
          { label: '微积分', path: '/subject/calculus' },
          { label: '数列极限可视化' },
        ]}
        title="数列极限（ε-N）可视化"
      />

      <VisualizationWorkspace
        visualizationTitle="数列极限定义可视化"
        controls={
          <ControlPanel
            title="参数设置"
            subtitle="调整数列通项、极限值与 ε"
            footer={
              <div className="limit-animation-controls">
                <button
                  className={'btn btn-primary btn-sm ' + (isPlaying ? 'btn-active' : '')}
                  onClick={togglePlay}
                  disabled={!data || data.terms.length === 0}
                >
                  {isPlaying ? '暂停' : '播放趋近动画'}
                </button>
                <button
                  className="btn btn-secondary btn-sm"
                  onClick={resetAnimation}
                  disabled={!data}
                >
                  重置
                </button>
                <div className="limit-speed-control">
                  <label>速度</label>
                  <input
                    type="range"
                    min="0.5"
                    max="3"
                    step="0.5"
                    value={animationSpeed}
                    onChange={(e) => setAnimationSpeed(parseFloat(e.target.value))}
                  />
                </div>
                <div className="limit-scrub-control">
                  <label>趋近进度</label>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.005"
                    value={progress}
                    onChange={(e) => seek(parseFloat(e.target.value))}
                    disabled={!data}
                  />
                </div>
              </div>
            }
          >
            <div className="form-section">
              <div className="form-group">
                <label>数列通项 aₙ</label>
                <input
                  type="text"
                  value={sequence}
                  onChange={(e) => setSequence(e.target.value)}
                  placeholder="例如: 1/n, (-1)**n/n, (1+1/n)**n"
                />
              </div>

              <div className="form-group">
                <label>极限值 A</label>
                <div className="slider-container">
                  <input
                    type="number"
                    step="0.1"
                    value={assumedLimit ?? ''}
                    placeholder={data ? fmt(data.computed_limit, 4) : '自动计算'}
                    onChange={(e) => {
                      const raw = e.target.value
                      setAssumedLimit(raw === '' ? null : Number(raw))
                    }}
                    style={{ flex: 1 }}
                  />
                  {assumedLimit !== null && (
                    <button
                      className="btn btn-secondary btn-sm"
                      onClick={() => setAssumedLimit(null)}
                      title="恢复自动计算"
                    >
                      自动
                    </button>
                  )}
                </div>
              </div>

              <div className="form-group">
                <label>ε 值</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="0.05"
                    max="1"
                    step="0.05"
                    value={epsilon}
                    onChange={(e) => setEpsilon(parseFloat(e.target.value))}
                  />
                  <span className="slider-value">{epsilon}</span>
                </div>
              </div>

              <div className="form-group">
                <label>显示项数</label>
                <div className="slider-container">
                  <input
                    type="range"
                    min="10"
                    max="120"
                    step="10"
                    value={maxTerms}
                    onChange={(e) => setMaxTerms(parseInt(e.target.value, 10))}
                  />
                  <span className="slider-value">{maxTerms}</span>
                </div>
              </div>
            </div>

            <div className="form-section">
              <div className="form-section-title">预设示例</div>
              <div className="limit-example-chips">
                {EXAMPLES.map((example) => (
                  <button
                    key={example.name}
                    className={
                      'limit-example-chip ' + (sequence === example.sequence ? 'active' : '')
                    }
                    onClick={() => {
                      setSequence(example.sequence)
                      setAssumedLimit(null)
                    }}
                    title={example.description}
                  >
                    <span className="limit-example-name">{example.name}</span>
                    <span className="limit-example-desc">{example.description}</span>
                  </button>
                ))}
              </div>
            </div>
          </ControlPanel>
        }
        visualization={
          <>
            {error && <ErrorState message={error} />}
            {loading && !data && <LoadingState text="正在计算数列..." />}
            {data && (
              <VisualizationCard
                title="数列极限定义可视化"
                subtitle={limitSentence(sequence, data)}
                loading={isUpdating}
                rightAction={
                  <div className="limit-status-badge-wrapper">
                    <span className={'limit-status-badge ' + (data.exists ? 'success' : 'warning')}>
                      {statusText}
                    </span>
                  </div>
                }
              >
                <div className="viz-stage">
                  {renderReadout()}
                  <div className="visualization-plot-wrapper">
                    <Plot
                      data={plotData as unknown as PlotParams['data']}
                      layout={layout as unknown as PlotParams['layout']}
                      config={{ responsive: true, scrollZoom: true }}
                      onRelayout={(event: PlotRelayoutEvent) => {
                        const next = readViewRange(
                          event as unknown as Record<string, unknown>,
                          viewRange
                        )
                        if (next === 'reset') setViewRange(null)
                        else if (next) setViewRange(next)
                      }}
                      style={{ width: '100%', height: '100%' }}
                    />
                  </div>
                </div>
              </VisualizationCard>
            )}
            {!data && !loading && (
              <div className="empty-state">
                <div className="empty-state-icon">📈</div>
                <p>输入数列通项，开始探索 ε-N 极限</p>
              </div>
            )}
          </>
        }
        infoPanels={
          data ? (
            <>
              <CollapsibleSection title="当前参数与验证" defaultExpanded={true}>
                <div className="info-grid">
                  <div className="info-item">
                    <span>数列</span>
                    <span>aₙ = {sequence}</span>
                  </div>
                  <div className="info-item">
                    <span>极限值 A</span>
                    <span>
                      {data.limit === null
                        ? '不存在'
                        : fmt(data.limit, 4) + (data.assumed ? '（手填）' : '')}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>ε</span>
                    <span>{data.epsilon}</span>
                  </div>
                  <div className="info-item">
                    <span>满足条件的 N</span>
                    <span>{data.N === null ? '找不到' : data.N}</span>
                  </div>
                  <div className="info-item">
                    <span>最后一个反例</span>
                    <span>
                      {data.last_violation
                        ? 'n = ' +
                          data.last_violation.n +
                          '，aₙ = ' +
                          fmt(data.last_violation.value)
                        : '无'}
                    </span>
                  </div>
                  <div className="info-item">
                    <span>扫描项数</span>
                    <span>前 {data.scan_terms} 项</span>
                  </div>
                </div>
                {!data.exists && (
                  <p className="viz-note">
                    ε-N 定义要求：存在 N，使得 n ≥ N 时 |aₙ − A| &lt; ε 恒成立。 这里在前{' '}
                    {data.scan_terms} 项里一直能找到跑出 ε 带的项，所以没有这样的 N。
                    震荡数列确实如此；收敛很慢的数列也可能只是 N 太大，超出了扫描范围。
                  </p>
                )}
              </CollapsibleSection>

              <CollapsibleSection title="图例说明" defaultExpanded={false} variant="success">
                <p>
                  <span style={{ color: CINNABAR }}>●</span> 数列的项 aₙ；淡色是还没走到的项
                  <br />
                  <span style={{ color: GAMBOGE }}>▬</span> ε 带：y = A ± ε 范围内的水平带
                  <br />
                  <span style={{ color: MALACHITE }}>┆</span> N：从此处起，所有项都落在 ε 带内
                  <br />
                  <span style={{ color: AZURITE }}>●</span> 当前项；竖直虚线是它到 A 的偏差
                  <br />
                  <span style={{ color: INK }}>┆</span> 偏差超出 ε 时的线段
                </p>
              </CollapsibleSection>
            </>
          ) : null
        }
      />
    </div>
  )
}
