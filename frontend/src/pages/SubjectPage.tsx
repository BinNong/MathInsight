import { useMemo } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import RouteState from '../components/RouteState'
import SpecimenFigure from '../components/SpecimenFigure'
import { getModulesForSubject, getSubjectById, LEARNING_MODULES } from '../data/subjects'
import { useLearningProgress } from '../hooks/useLearningProgress'
import { renderLatex } from '../utils/latex'
import './Home.css'

const SUBJECT_FIGURES: Record<string, string> = {
  foundation: 'foundation',
  calculus: 'calculus',
  'linear-algebra': 'matrix',
  probability: 'clt',
}

export default function SubjectPage() {
  const { subjectId } = useParams<{ subjectId: string }>()
  const navigate = useNavigate()
  const subject = getSubjectById(subjectId)
  const { recent } = useLearningProgress()
  const canGoBack =
    typeof window !== 'undefined' &&
    ((window.history.state as { idx?: number } | null)?.idx ?? 0) > 0
  const recentSet = useMemo(() => new Set(recent.map((entry) => entry.id)), [recent])

  if (!subject) {
    return (
      <RouteState
        code="404"
        title="没有找到这个学科"
        description={`学科“${subjectId ?? '未知'}”不存在或已调整。返回学习工作台，可以从完整模块列表继续探索。`}
      />
    )
  }

  const modules = getModulesForSubject(subject.id)
  const exploredCount = modules.filter((module) => recentSet.has(module.id)).length
  const exploredPct = modules.length > 0 ? Math.round((exploredCount / modules.length) * 100) : 0
  const tools = LEARNING_MODULES.filter((module) => module.category === 'tool')

  return (
    <div
      className="subject-page"
      style={{ '--subject-color': subject.color } as React.CSSProperties}
    >
      <header className="subject-hero">
        {canGoBack ? (
          <button type="button" className="back-button" onClick={() => navigate(-1)}>
            ← 返回学习工作台
          </button>
        ) : (
          <Link to="/" className="back-button">
            ← 返回学习工作台
          </Link>
        )}
        <div className="subject-hero-grid">
          <div className="hero-content">
            <p className="subject-kicker">学科 · {subject.englishName}</p>
            <h1 className="hero-title">{subject.name}</h1>
            <div
              className="hero-formula"
              dangerouslySetInnerHTML={{
                __html: renderLatex(subject.formulaTex, { displayMode: true }),
              }}
            />
            <p className="hero-description">{subject.concept}</p>
          </div>
          <div className="specimen subject-hero-figure">
            <SpecimenFigure kind={SUBJECT_FIGURES[subject.id] ?? 'calculus'} />
          </div>
        </div>
      </header>

      <main className="modules-section">
        <div className="subject-section-heading">
          <div>
            <p className="subject-section-eyebrow">§ 学习路径</p>
            <h2 className="section-title">沿着学科路径，逐层建立直觉</h2>
          </div>
          <div className="subject-progress" title="最近访问过的实验会记录为已探索">
            <span className="subject-progress-text">
              已探索 <strong>{exploredCount}</strong> / {modules.length} 个实验
            </span>
            <div className="subject-progress-bar" aria-hidden="true">
              <span style={{ width: `${exploredPct}%` }} />
            </div>
          </div>
        </div>

        <div className="modules-grid">
          {modules.map((module, index) => (
            <Link key={module.id} to={module.path} className="module-card">
              <span className="module-card-meta">{String(index + 1).padStart(2, '0')}</span>
              {recentSet.has(module.id) && <span className="module-card-explored">✓ 已探索</span>}
              <div className="specimen">
                <SpecimenFigure kind={module.id} />
              </div>
              <div className="module-content">
                <h3 className="module-name">{module.name}</h3>
                <p className="module-description">{module.description}</p>
              </div>
              <span className="module-arrow" aria-hidden="true">
                →
              </span>
            </Link>
          ))}
        </div>

        <section className="subject-tools" aria-labelledby="subject-tools-title">
          <div>
            <h2 id="subject-tools-title">需要换个角度？</h2>
            <p>在知识地图中查看概念关系，或让解题助手陪你拆解一道题。</p>
          </div>
          <div className="subject-tool-links">
            {tools.map((tool) => (
              <Link key={tool.id} to={tool.path}>
                <span aria-hidden="true">{tool.icon}</span>
                {tool.name}
              </Link>
            ))}
          </div>
        </section>
      </main>
    </div>
  )
}
