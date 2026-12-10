import { useEffect, useRef, useState, useMemo, useCallback, type KeyboardEvent } from 'react'
import { Link } from 'react-router-dom'
import { Network } from 'vis-network'
import { DataSet } from 'vis-data'
import {
  knowledgeGraphApi,
  ConceptNode,
  ConceptDetail,
  LearningPath,
} from '../services/api/knowledgeGraph'
import { renderLatex, createMarkup } from '../utils/latex'
import {
  CONCEPT_TOPICS,
  MASTERY_COLORS,
  conceptMastery,
  useMasteryTopics,
} from '../services/learning'
import { MASTERY_LABEL } from '../world2d/store'

interface GraphData {
  subjects: Record<string, { name: string; color: string }>
  nodes: ConceptNode[]
  edges: { source: string; target: string; reason: string; strength: number }[]
}

const SUBJECT_FILTERS = [
  { key: 'all', label: '全部' },
  { key: 'foundation', label: '预备知识' },
  { key: 'calculus', label: '微积分' },
  { key: 'linear-algebra', label: '线性代数' },
  { key: 'probability', label: '概率统计' },
]

const DIFFICULTY_LABELS = ['', '基础', '入门', '进阶', '提高', '挑战']

/** 学科色与全站统一为矿物颜料；后端返回的颜色只作兜底 */
const SUBJECT_COLORS: Record<string, string> = {
  foundation: '#746d5f',
  calculus: '#b23a2b',
  'linear-algebra': '#2b5f82',
  probability: '#b07d1f',
}

const subjectColor = (key: string, fallback?: string) =>
  SUBJECT_COLORS[key] ?? fallback ?? '#746d5f'

/** 节点标签用衬线体，带一圈纸色描边，压在连线上也读得清 */
const NODE_FONT = {
  color: '#454037',
  size: 16,
  face: "'Iowan Old Style', 'Palatino Linotype', Palatino, 'Songti SC', 'Noto Serif CJK SC', Georgia, serif",
  strokeWidth: 3,
  strokeColor: '#f4f1e8',
}

export default function KnowledgeMap() {
  const containerRef = useRef<HTMLDivElement>(null)
  const networkRef = useRef<Network | null>(null)

  const [graph, setGraph] = useState<GraphData | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [conceptDetail, setConceptDetail] = useState<ConceptDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [detailRetry, setDetailRetry] = useState(0)
  const [activeSubject, setActiveSubject] = useState('all')
  const [searchQuery, setSearchQuery] = useState('')
  const [suggestionsOpen, setSuggestionsOpen] = useState(false)
  const [activeSuggestionIndex, setActiveSuggestionIndex] = useState(-1)
  const [learningPath, setLearningPath] = useState<LearningPath | null>(null)
  const [colorByMastery, setColorByMastery] = useState(false)
  const masteryTopics = useMasteryTopics()

  // 加载完整图谱
  useEffect(() => {
    let cancelled = false
    async function load() {
      try {
        setLoading(true)
        const res = await knowledgeGraphApi.getGraph()
        if (cancelled) return
        if (res.success) {
          setGraph(res.data)
        } else {
          setError(res.error || '加载知识图谱失败')
        }
      } catch (e) {
        if (!cancelled) setError('网络错误，请稍后重试')
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    load()
    return () => {
      cancelled = true
    }
  }, [])

  // 加载选中概念详情
  useEffect(() => {
    if (!selectedId) {
      setConceptDetail(null)
      setDetailError(null)
      setDetailLoading(false)
      return
    }
    const conceptId = selectedId
    let cancelled = false
    async function loadDetail() {
      setDetailLoading(true)
      setConceptDetail(null)
      setDetailError(null)
      try {
        const res = await knowledgeGraphApi.getConcept(conceptId)
        if (cancelled) return
        if (res.success && res.data) {
          setConceptDetail(res.data)
        } else {
          setDetailError(res.error || '概念详情加载失败')
        }
      } catch {
        if (!cancelled) setDetailError('网络错误，概念详情加载失败')
      } finally {
        if (!cancelled) setDetailLoading(false)
      }
    }
    loadDetail()
    return () => {
      cancelled = true
    }
  }, [selectedId, detailRetry])

  // 构建 vis-network 数据
  const { visNodes, visEdges } = useMemo(() => {
    if (!graph) return { visNodes: [], visEdges: [] }

    const subjectFilter = activeSubject === 'all' ? null : activeSubject
    const query = (searchQuery || '').trim().toLowerCase()

    const visibleIds = new Set<string>()

    const nodes = graph.nodes
      .filter((n) => {
        if (subjectFilter && n.subject !== subjectFilter) return false
        if (
          query &&
          !n.name.toLowerCase().includes(query) &&
          !n.tags.some((t) => t.toLowerCase().includes(query))
        ) {
          return false
        }
        return true
      })
      .map((n) => {
        visibleIds.add(n.id)
        const subject = graph.subjects[n.subject]
        const mastery = conceptMastery(n.id, masteryTopics)
        const byMastery = colorByMastery && mastery.level > 0
        const nodeColor = byMastery
          ? MASTERY_COLORS[mastery.level]
          : subjectColor(n.subject, subject?.color)
        const masteryTip =
          mastery.answered > 0
            ? `<br/>掌握度：${MASTERY_LABEL[mastery.level]}（${mastery.correct}/${mastery.answered}）`
            : ''
        return {
          id: n.id,
          label: n.name,
          title: `${n.name}<br/>${n.description.slice(0, 60)}${n.description.length > 60 ? '...' : ''}${masteryTip}`,
          color: {
            // 星图上的星点：空心圆环，按学科着色；按掌握度着色时才填实
            background: byMastery ? nodeColor : '#fbfaf5',
            border: nodeColor,
            highlight: { background: '#9c3b2e', border: '#9c3b2e' },
            hover: { background: '#9c3b2e', border: '#9c3b2e' },
          },
          font: NODE_FONT,
          shape: 'dot',
          size: 8 + n.difficulty * 1.8 + (colorByMastery ? mastery.level * 1.2 : 0),
          borderWidth: 2,
          shadow: { enabled: false },
        }
      })

    const edges = graph.edges
      .filter((e) => visibleIds.has(e.source) && visibleIds.has(e.target))
      .map((e) => ({
        from: e.source,
        to: e.target,
        title: e.reason,
        width: 0.6 + e.strength * 0.45,
        color: { color: '#9a9282', highlight: '#9c3b2e', hover: '#9c3b2e', opacity: 0.55 },
        arrows: { to: { enabled: true, scaleFactor: 0.42 } },
        smooth: { type: 'continuous' as const },
      }))

    return { visNodes: nodes, visEdges: edges }
  }, [graph, activeSubject, searchQuery, colorByMastery, masteryTopics])

  // 初始化 vis-network；筛选和搜索只更新数据，不销毁画布。
  useEffect(() => {
    if (!containerRef.current || !graph) return

    const network = new Network(
      containerRef.current,
      { nodes: new DataSet(), edges: new DataSet() } as unknown as never,
      {
        nodes: {
          borderWidth: 2,
          shadow: false,
        },
        edges: {
          color: { inherit: false },
          smooth: { enabled: true, type: 'continuous', roundness: 0.5 },
        },
        physics: {
          stabilization: { iterations: 120 },
          barnesHut: {
            gravitationalConstant: -4000,
            centralGravity: 0.18,
            springLength: 150,
            springConstant: 0.04,
            damping: 0.09,
          },
        },
        interaction: {
          hover: true,
          tooltipDelay: 150,
          zoomView: true,
          dragView: true,
          navigationButtons: false,
          keyboard: true,
        },
        layout: {
          improvedLayout: true,
        },
      }
    )

    network.on('click', (params) => {
      if (params.nodes && params.nodes.length > 0) {
        setSelectedId(String(params.nodes[0]))
      } else {
        setSelectedId(null)
      }
    })

    let fitTimer: number | null = null
    network.on('stabilizationIterationsDone', () => {
      fitTimer = window.setTimeout(() => {
        if (networkRef.current === network) network.fit()
      }, 100)
    })

    networkRef.current = network

    return () => {
      if (fitTimer) window.clearTimeout(fitTimer)
      network.destroy()
      if (networkRef.current === network) networkRef.current = null
    }
  }, [graph])

  useEffect(() => {
    if (!networkRef.current) return
    networkRef.current.setData({
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      nodes: new DataSet(visNodes as any),
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      edges: new DataSet(visEdges as any),
    } as unknown as never)
  }, [visNodes, visEdges])

  // 高亮学习路径
  useEffect(() => {
    if (!networkRef.current || !learningPath || !graph) return
    const pathIds = learningPath.path.map((p) => p.id)
    networkRef.current.selectNodes(pathIds, false)
    if (pathIds.length > 0) {
      networkRef.current.focus(pathIds[pathIds.length - 1], {
        scale: 1.1,
        animation: { duration: 500, easingFunction: 'easeInOutQuad' as const },
      })
    }
  }, [learningPath, graph])

  const handleLoadPath = useCallback(async () => {
    if (!selectedId) return
    try {
      const res = await knowledgeGraphApi.getLearningPath(selectedId)
      if (res.success) {
        setLearningPath(res.data)
      }
    } catch {
      // 静默失败
    }
  }, [selectedId])

  const filteredConcepts = useMemo(() => {
    if (!graph) return []
    const query = searchQuery.trim().toLowerCase()
    if (!query) return []
    return graph.nodes
      .filter(
        (n) =>
          n.name.toLowerCase().includes(query) ||
          n.tags.some((t) => t.toLowerCase().includes(query))
      )
      .slice(0, 8)
  }, [graph, searchQuery])

  const showSuggestions =
    suggestionsOpen && searchQuery.trim().length > 0 && filteredConcepts.length > 0

  const handleSelectConcept = (conceptId: string) => {
    setSearchQuery('')
    setSuggestionsOpen(false)
    setActiveSuggestionIndex(-1)
    setSelectedId(conceptId)
    setLearningPath(null)
    window.setTimeout(() => {
      networkRef.current?.focus(conceptId, {
        scale: 1.2,
        animation: { duration: 400, easingFunction: 'easeInOutQuad' as const },
      })
    }, 0)
  }

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      if (filteredConcepts.length === 0) return
      event.preventDefault()
      const direction = event.key === 'ArrowDown' ? 1 : -1
      setSuggestionsOpen(true)
      setActiveSuggestionIndex((current) => {
        if (current < 0) return direction === 1 ? 0 : filteredConcepts.length - 1
        return (current + direction + filteredConcepts.length) % filteredConcepts.length
      })
    } else if (event.key === 'Enter' && showSuggestions) {
      const concept = filteredConcepts[activeSuggestionIndex]
      if (concept) {
        event.preventDefault()
        handleSelectConcept(concept.id)
      }
    } else if (event.key === 'Escape' && suggestionsOpen) {
      event.preventDefault()
      setSuggestionsOpen(false)
      setActiveSuggestionIndex(-1)
    }
  }

  if (loading) {
    return (
      <div className="knowledge-map-page">
        <div className="knowledge-map-loading">
          <div className="spinner" />
          <p>正在构建知识图谱...</p>
        </div>
      </div>
    )
  }

  if (error || !graph) {
    return (
      <div className="knowledge-map-page">
        <div className="knowledge-map-error">
          <p>{error || '图谱数据不可用'}</p>
          <button className="btn btn-primary" onClick={() => window.location.reload()}>
            重新加载
          </button>
        </div>
      </div>
    )
  }

  return (
    <div className="knowledge-map-page">
      <header className="knowledge-map-header">
        <div className="knowledge-map-header-left">
          <Link to="/" className="back-link">
            ← 返回首页
          </Link>
          <h1>高等数学知识图谱</h1>
          <p>探索概念之间的前置关系，规划你的学习路径</p>
        </div>
        <div className="knowledge-map-header-right">
          <Link to="/solver" className="btn btn-secondary btn-sm">
            解题助手
          </Link>
        </div>
      </header>

      <div className="knowledge-map-toolbar">
        <div className="subject-filters">
          {SUBJECT_FILTERS.map((f) => (
            <button
              key={f.key}
              className={`filter-chip ${activeSubject === f.key ? 'active' : ''}`}
              onClick={() => setActiveSubject(f.key)}
            >
              {f.label}
            </button>
          ))}
        </div>

        <div className="search-box">
          <input
            type="text"
            role="combobox"
            aria-label="搜索概念或标签"
            aria-autocomplete="list"
            aria-expanded={showSuggestions}
            aria-controls="concept-search-suggestions"
            aria-activedescendant={
              activeSuggestionIndex >= 0
                ? `concept-suggestion-${filteredConcepts[activeSuggestionIndex]?.id}`
                : undefined
            }
            placeholder="搜索概念或标签..."
            value={searchQuery}
            onFocus={() => setSuggestionsOpen(true)}
            onBlur={() => setSuggestionsOpen(false)}
            onKeyDown={handleSearchKeyDown}
            onChange={(event) => {
              setSearchQuery(event.target.value)
              setSuggestionsOpen(true)
              setActiveSuggestionIndex(-1)
            }}
          />
          {showSuggestions && (
            <ul id="concept-search-suggestions" className="search-suggestions" role="listbox">
              {filteredConcepts.map((concept, index) => (
                <li
                  id={`concept-suggestion-${concept.id}`}
                  key={concept.id}
                  role="option"
                  aria-selected={activeSuggestionIndex === index}
                  className={activeSuggestionIndex === index ? 'active' : ''}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => handleSelectConcept(concept.id)}
                >
                  {concept.name}
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>

      <div className="knowledge-map-body">
        <div className="knowledge-map-canvas" ref={containerRef} />

        <aside className={`knowledge-map-sidebar ${selectedId ? 'open' : ''}`}>
          {!selectedId ? (
            <div className="sidebar-empty">
              <div className="sidebar-empty-icon">🗺️</div>
              <p>点击图谱中的节点</p>
              <span>查看概念详情、前置知识与推荐可视化</span>
            </div>
          ) : detailError ? (
            <div className="sidebar-empty" role="alert">
              <p>概念详情加载失败</p>
              <span>{detailError}</span>
              <div className="sidebar-actions">
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  onClick={() => setDetailRetry((current) => current + 1)}
                >
                  重试
                </button>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => setSelectedId(null)}
                >
                  关闭
                </button>
              </div>
            </div>
          ) : detailLoading || !conceptDetail ? (
            <div className="sidebar-loading" role="status">
              <div className="spinner" aria-hidden="true" />
              <span>正在加载概念详情…</span>
            </div>
          ) : (
            <div className="sidebar-content">
              <div className="sidebar-header">
                <span
                  className="subject-badge"
                  style={{
                    background: subjectColor(
                      conceptDetail.subject,
                      graph.subjects[conceptDetail.subject]?.color
                    ),
                  }}
                >
                  {graph.subjects[conceptDetail.subject]?.name || conceptDetail.subject}
                </span>
                <span className="difficulty-badge">
                  难度 {conceptDetail.difficulty} · {DIFFICULTY_LABELS[conceptDetail.difficulty]}
                </span>
              </div>

              <h2>{conceptDetail.name}</h2>
              <p className="concept-description">{conceptDetail.description}</p>

              {(() => {
                const m = conceptMastery(conceptDetail.id, masteryTopics)
                return (
                  <div className="sidebar-section concept-mastery">
                    <h3>你的掌握度</h3>
                    <div className="concept-mastery-row">
                      <span
                        className="concept-mastery-dot"
                        style={{ background: MASTERY_COLORS[m.level] }}
                      />
                      <strong>{MASTERY_LABEL[m.level]}</strong>
                      <span className="concept-mastery-stat">
                        {m.answered > 0
                          ? `${m.correct}/${m.answered} 正确 · ${Math.round(m.accuracy * 100)}%`
                          : '尚未练习此概念'}
                      </span>
                    </div>
                  </div>
                )
              })()}

              {conceptDetail.formula && (
                <div
                  className="concept-formula"
                  dangerouslySetInnerHTML={createMarkup(
                    renderLatex(conceptDetail.formula, { displayMode: true })
                  )}
                />
              )}

              {conceptDetail.visualizations.length > 0 && (
                <div className="sidebar-section">
                  <h3>关联可视化</h3>
                  <div className="visualization-links">
                    {conceptDetail.visualizations.map((v) => (
                      <Link key={v.path} to={v.path} className="viz-link">
                        {v.label} →
                      </Link>
                    ))}
                  </div>
                </div>
              )}

              <div className="sidebar-actions">
                <button className="btn btn-primary btn-sm" onClick={handleLoadPath}>
                  查看学习路径
                </button>
                <Link
                  to={`/practice?topic=${CONCEPT_TOPICS[conceptDetail.id]?.[0] || 'limit-calc'}`}
                  className="btn btn-secondary btn-sm"
                >
                  题库练习
                </Link>
              </div>

              {learningPath && selectedId === learningPath.goal_id && (
                <div className="sidebar-section learning-path">
                  <h3>到「{learningPath.goal_name}」的学习路径</h3>
                  <ol>
                    {learningPath.path.map((item, idx) => (
                      <li key={item.id}>
                        <span className="path-index">{idx + 1}</span>
                        <span className="path-name">{item.name}</span>
                      </li>
                    ))}
                  </ol>
                </div>
              )}

              {conceptDetail.prerequisites.length > 0 && (
                <div className="sidebar-section">
                  <h3>前置知识</h3>
                  <ul className="related-list">
                    {conceptDetail.prerequisites.map((p) => (
                      <li key={p.id}>
                        <button
                          className="related-link"
                          onClick={() => {
                            setSelectedId(p.id)
                            if (networkRef.current) {
                              networkRef.current.focus(p.id, {
                                scale: 1.1,
                                animation: {
                                  duration: 400,
                                  easingFunction: 'easeInOutQuad' as const,
                                },
                              })
                            }
                          }}
                        >
                          {p.name}
                        </button>
                        <span className="related-reason">{p.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {conceptDetail.next_concepts.length > 0 && (
                <div className="sidebar-section">
                  <h3>后续概念</h3>
                  <ul className="related-list">
                    {conceptDetail.next_concepts.map((n) => (
                      <li key={n.id}>
                        <button
                          className="related-link"
                          onClick={() => {
                            setSelectedId(n.id)
                            if (networkRef.current) {
                              networkRef.current.focus(n.id, {
                                scale: 1.1,
                                animation: {
                                  duration: 400,
                                  easingFunction: 'easeInOutQuad' as const,
                                },
                              })
                            }
                          }}
                        >
                          {n.name}
                        </button>
                        <span className="related-reason">{n.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              <div className="sidebar-footer">
                <button className="btn btn-ghost btn-sm" onClick={() => setSelectedId(null)}>
                  关闭侧边栏
                </button>
              </div>
            </div>
          )}
        </aside>
      </div>

      <div className="knowledge-map-legend">
        {!colorByMastery &&
          Object.entries(graph.subjects).map(([key, s]) => (
            <div key={key} className="legend-item">
              <span className="legend-dot" style={{ background: subjectColor(key, s.color) }} />
              <span>{s.name}</span>
            </div>
          ))}
        {colorByMastery &&
          MASTERY_LABEL.slice(1).map((label, i) => (
            <div key={label} className="legend-item">
              <span className="legend-dot" style={{ background: MASTERY_COLORS[i + 1] }} />
              <span>{label}</span>
            </div>
          ))}
        <label className="legend-toggle">
          <input
            type="checkbox"
            checked={colorByMastery}
            onChange={(e) => setColorByMastery(e.target.checked)}
          />
          按掌握度着色
        </label>
        <div className="legend-hint">拖拽移动 · 滚轮缩放 · 点击节点查看详情</div>
      </div>
    </div>
  )
}
