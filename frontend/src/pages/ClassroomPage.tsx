import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import PageHeader from '../components/PageHeader'
import LoadingState from '../components/LoadingState'
import { LEARNING_MODULES, getModuleById } from '../data/subjects'
import { TOPICS } from '../world2d/data/questions'
import { TOPIC_ROUTES } from '../services/learning'
import { getApiErrorMessage } from '../services/api'
import {
  classroomApi,
  type ClassroomAnalytics,
  type ClassroomAssignment,
  type ClassroomAssignmentSummary,
  type ClassroomDetail,
  type ClassroomItem,
  type ClassroomItemKind,
  type ClassroomSummary,
  type ClassroomWeeklyReport,
} from '../services/api/classroom'
import './ClassroomPage.css'

const EXPERIMENT_MODULES = LEARNING_MODULES.filter((module) => module.category === 'experiment')

function formatDateTime(iso: string | null): string {
  if (!iso) return '不限时间'
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return date.toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

function isPast(iso: string | null): boolean {
  if (!iso) return false
  const time = new Date(iso).getTime()
  return Number.isFinite(time) && time < Date.now()
}

function toDateTimeLocal(iso: string | null): string {
  if (!iso) return ''
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (value: number) => String(value).padStart(2, '0')
  return (
    date.getFullYear() +
    '-' +
    pad(date.getMonth() + 1) +
    '-' +
    pad(date.getDate()) +
    'T' +
    pad(date.getHours()) +
    ':' +
    pad(date.getMinutes())
  )
}

function percent(value: number | null | undefined): string {
  if (value === null || value === undefined) return '—'
  return Math.round(value * 100) + '%'
}

function heatLevel(accuracy: number | null): string {
  if (accuracy === null) return 'empty'
  if (accuracy >= 0.85) return 'high'
  if (accuracy >= 0.6) return 'mid'
  return 'low'
}

function ClassList({
  title,
  classes,
  empty,
}: {
  title: string
  classes: ClassroomSummary[]
  empty: string
}) {
  return (
    <section className="classroom-class-list">
      <div className="classroom-section-head">
        <h2>{title}</h2>
        <span className="classroom-section-count">{classes.length} 个班级</span>
      </div>
      {classes.length === 0 ? (
        <p className="classroom-list-empty">{empty}</p>
      ) : (
        <div className="classroom-class-grid">
          {classes.map((item) => (
            <Link key={item.id} to={'/classroom/' + item.id} className="classroom-class-card">
              <span
                className={
                  'classroom-class-role' + (item.my_role === 'teacher' ? ' is-teacher' : '')
                }
              >
                {item.my_role === 'teacher' ? '教师' : '学生'}
              </span>
              <h3>{item.name}</h3>
              <p>{item.description || '暂无班级简介'}</p>
              <div className="classroom-class-meta">
                <span>{item.student_count} 名学生</span>
                <span>{item.assignment_count} 个任务</span>
                <span>创建者 {item.owner_username}</span>
              </div>
              <span className="classroom-class-enter">
                进入班级 <span aria-hidden="true">→</span>
              </span>
            </Link>
          ))}
        </div>
      )}
    </section>
  )
}

function ClassroomOverview() {
  const navigate = useNavigate()
  const [classes, setClasses] = useState<ClassroomSummary[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [createName, setCreateName] = useState('')
  const [createDesc, setCreateDesc] = useState('')
  const [joinCode, setJoinCode] = useState('')
  const [actionError, setActionError] = useState('')
  const [busy, setBusy] = useState<'create' | 'join' | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const response = await classroomApi.listClasses()
      setClasses(response.data)
    } catch (err) {
      setLoadError(getApiErrorMessage(err, '加载班级列表失败'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const handleCreate = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const name = createName.trim()
    if (!name) {
      setActionError('请填写班级名称')
      return
    }
    setBusy('create')
    setActionError('')
    try {
      const response = await classroomApi.createClass({
        name,
        description: createDesc.trim() || undefined,
      })
      navigate('/classroom/' + response.data.id)
    } catch (err) {
      setActionError(getApiErrorMessage(err, '创建班级失败，请稍后重试'))
    } finally {
      setBusy(null)
    }
  }

  const handleJoin = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    const code = joinCode.trim().toUpperCase()
    if (!code) {
      setActionError('请输入班级码')
      return
    }
    setBusy('join')
    setActionError('')
    try {
      const response = await classroomApi.joinClass(code)
      navigate('/classroom/' + response.data.class.id)
    } catch (err) {
      setActionError(getApiErrorMessage(err, '加入班级失败，请检查班级码'))
    } finally {
      setBusy(null)
    }
  }

  const taught = useMemo(() => classes.filter((item) => item.my_role === 'teacher'), [classes])
  const joined = useMemo(() => classes.filter((item) => item.my_role === 'student'), [classes])

  return (
    <div className="classroom-overview">
      <section className="classroom-intro">
        <p className="classroom-eyebrow">
          <span aria-hidden="true" /> CLASSROOM · 班级教学
        </p>
        <h1>把课堂搬进数学世界</h1>
        <p className="classroom-lead">
          创建班级、布置实验与练习任务；学生打开模块或完成练习后，学情看板会自动汇总每个知识点的作答与掌握情况。
        </p>
        <ul className="classroom-intro-points">
          <li>一键布置实验模块与题库主题</li>
          <li>自动汇总掌握度热力图与薄弱知识点</li>
          <li>支持导出 CSV 学情报告</li>
        </ul>
      </section>

      <div className="classroom-entry-grid">
        <form className="classroom-entry-card" onSubmit={handleCreate}>
          <span className="classroom-entry-tag">教师</span>
          <h2>创建班级</h2>
          <p>创建后会生成一枚 6 位班级码，发给学生即可加入。</p>
          <label className="classroom-field">
            班级名称
            <input
              value={createName}
              onChange={(event) => setCreateName(event.target.value)}
              placeholder="如：2026 秋季 高等数学 A 班"
              maxLength={60}
            />
          </label>
          <label className="classroom-field">
            班级简介（可选）
            <textarea
              value={createDesc}
              onChange={(event) => setCreateDesc(event.target.value)}
              placeholder="一句话说明课程或学期"
              rows={2}
              maxLength={300}
            />
          </label>
          <button
            type="submit"
            className="classroom-btn classroom-btn--primary"
            disabled={busy !== null}
          >
            {busy === 'create' ? '正在创建…' : '创建班级'}
          </button>
        </form>

        <form className="classroom-entry-card" onSubmit={handleJoin}>
          <span className="classroom-entry-tag classroom-entry-tag--student">学生</span>
          <h2>加入班级</h2>
          <p>输入老师提供的班级码即可加入，任务与进度会自动同步。</p>
          <label className="classroom-field">
            班级码
            <input
              value={joinCode}
              onChange={(event) => setJoinCode(event.target.value.toUpperCase())}
              placeholder="CL-XXXXXX"
              maxLength={9}
              autoComplete="off"
              spellCheck={false}
            />
          </label>
          <button
            type="submit"
            className="classroom-btn classroom-btn--primary"
            disabled={busy !== null}
          >
            {busy === 'join' ? '正在加入…' : '加入班级'}
          </button>
        </form>
      </div>

      {actionError && (
        <p className="classroom-alert" role="alert">
          {actionError}
        </p>
      )}

      {loading ? (
        <LoadingState text="正在加载班级…" />
      ) : loadError ? (
        <div className="classroom-empty" role="alert">
          <p>{loadError}</p>
          <button type="button" className="classroom-btn" onClick={() => void load()}>
            重新加载
          </button>
        </div>
      ) : (
        <div className="classroom-lists">
          <ClassList
            title="我管理的班级"
            classes={taught}
            empty="还没有创建班级。填写上面的表单，创建你的第一个班级吧。"
          />
          <ClassList
            title="我加入的班级"
            classes={joined}
            empty="还没有加入班级。输入老师提供的班级码即可加入。"
          />
        </div>
      )}
    </div>
  )
}

function AssignmentComposer({
  classId,
  editing,
  onSaved,
  onCancelEdit,
}: {
  classId: number
  editing: ClassroomAssignment | null
  onSaved: () => void
  onCancelEdit: () => void
}) {
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [dueAt, setDueAt] = useState('')
  const [kind, setKind] = useState<ClassroomItemKind>('module')
  const [moduleRef, setModuleRef] = useState(EXPERIMENT_MODULES[0]?.id ?? '')
  const [topicRef, setTopicRef] = useState(TOPICS[0]?.id ?? '')
  const [topicTarget, setTopicTarget] = useState('5')
  const [items, setItems] = useState<ClassroomItem[]>([])
  const [error, setError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (editing) {
      setTitle(editing.title)
      setDescription(editing.description)
      setDueAt(toDateTimeLocal(editing.due_at))
      setItems(editing.items)
      setError('')
    } else {
      setTitle('')
      setDescription('')
      setDueAt('')
      setItems([])
      setError('')
    }
  }, [editing])

  const addItem = () => {
    let next: ClassroomItem
    if (kind === 'module') {
      const module = EXPERIMENT_MODULES.find((item) => item.id === moduleRef)
      if (!module) return
      next = { kind: 'module', ref_id: module.id, label: module.name, target: 1 }
    } else {
      const topic = TOPICS.find((item) => item.id === topicRef)
      if (!topic) return
      const target = Number(topicTarget)
      if (!Number.isInteger(target) || target < 1 || target > 100) {
        setError('目标题数需为 1–100 的整数')
        return
      }
      next = { kind: 'topic', ref_id: topic.id, label: topic.name, target }
    }
    if (items.some((item) => item.kind === next.kind && item.ref_id === next.ref_id)) {
      setError('这个内容已经在任务里了')
      return
    }
    setItems([...items, next])
    setError('')
  }

  const removeItem = (index: number) => {
    setItems(items.filter((_, i) => i !== index))
  }

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault()
    if (submitting) return
    const trimmedTitle = title.trim()
    if (!trimmedTitle) {
      setError('请填写任务标题')
      return
    }
    if (items.length === 0) {
      setError('请至少添加一个实验模块或练习主题')
      return
    }
    let dueIso: string | null = null
    if (dueAt) {
      const date = new Date(dueAt)
      if (Number.isNaN(date.getTime())) {
        setError('截止时间格式不正确')
        return
      }
      dueIso = date.toISOString()
    }
    setSubmitting(true)
    setError('')
    try {
      const payload = {
        title: trimmedTitle,
        description: description.trim(),
        due_at: dueIso,
        items,
      }
      if (editing) {
        await classroomApi.updateAssignment(classId, editing.id, payload)
      } else {
        await classroomApi.createAssignment(classId, payload)
        setTitle('')
        setDescription('')
        setDueAt('')
        setItems([])
      }
      onSaved()
    } catch (err) {
      setError(
        getApiErrorMessage(err, editing ? '保存修改失败，请稍后重试' : '发布任务失败，请稍后重试')
      )
    } finally {
      setSubmitting(false)
    }
  }

  return (
    <section className="classroom-section" aria-labelledby="classroom-compose-title">
      <div className="classroom-section-head">
        <div>
          <p className="classroom-kicker">{editing ? '编辑任务' : '布置任务'}</p>
          <h2 id="classroom-compose-title">{editing ? '编辑班级任务' : '新建班级任务'}</h2>
        </div>
      </div>
      <form className="classroom-composer" onSubmit={handleSubmit}>
        <div className="classroom-form-grid">
          <label className="classroom-field">
            任务标题
            <input
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder="如：第 3 周 · 极限计算与 ε-δ 入门"
              maxLength={100}
            />
          </label>
          <label className="classroom-field">
            截止时间（可选）
            <input
              type="datetime-local"
              value={dueAt}
              onChange={(event) => setDueAt(event.target.value)}
            />
          </label>
        </div>
        <label className="classroom-field">
          任务说明（可选）
          <textarea
            rows={2}
            value={description}
            onChange={(event) => setDescription(event.target.value)}
            placeholder="给学生的一句话说明或完成要求"
            maxLength={300}
          />
        </label>

        <div className="classroom-item-builder">
          <div className="classroom-item-builder-head">
            <span>任务内容</span>
            <span className="classroom-hint">可添加多个实验模块与题库主题</span>
          </div>
          <div className="classroom-item-picker">
            <label className="classroom-field">
              <span className="sr-only">任务内容类型</span>
              <select
                aria-label="任务内容类型"
                value={kind}
                onChange={(event) => setKind(event.target.value as ClassroomItemKind)}
              >
                <option value="module">实验模块（打开即完成）</option>
                <option value="topic">题库主题（练够题数）</option>
              </select>
            </label>
            {kind === 'module' ? (
              <label className="classroom-field classroom-field--grow">
                <span className="sr-only">选择实验模块</span>
                <select
                  aria-label="选择实验模块"
                  value={moduleRef}
                  onChange={(event) => setModuleRef(event.target.value)}
                >
                  {EXPERIMENT_MODULES.map((module) => (
                    <option key={module.id} value={module.id}>
                      {module.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : (
              <>
                <label className="classroom-field classroom-field--grow">
                  <span className="sr-only">选择题库主题</span>
                  <select
                    aria-label="选择题库主题"
                    value={topicRef}
                    onChange={(event) => setTopicRef(event.target.value)}
                  >
                    {TOPICS.map((topic) => (
                      <option key={topic.id} value={topic.id}>
                        {topic.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="classroom-field classroom-field--target">
                  目标题数
                  <input
                    type="number"
                    min={1}
                    max={100}
                    value={topicTarget}
                    onChange={(event) => setTopicTarget(event.target.value)}
                    aria-label="目标题数"
                  />
                </label>
              </>
            )}
            <button type="button" className="classroom-btn" onClick={addItem}>
              ＋ 添加内容
            </button>
          </div>
          {items.length > 0 && (
            <ul className="classroom-item-list">
              {items.map((item, index) => (
                <li key={item.kind + '-' + item.ref_id} className="classroom-item-chip">
                  <span className="classroom-item-kind">
                    {item.kind === 'module' ? '实验' : '练习'}
                  </span>
                  <span>{item.label}</span>
                  {item.kind === 'topic' && <small>≥ {item.target} 题</small>}
                  <button
                    type="button"
                    aria-label={'移除 ' + item.label}
                    onClick={() => removeItem(index)}
                  >
                    ×
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        {error && (
          <p className="classroom-form-error" role="alert">
            {error}
          </p>
        )}
        <div className="classroom-form-actions">
          <button
            type="submit"
            className="classroom-btn classroom-btn--primary"
            disabled={submitting}
          >
            {submitting ? (editing ? '正在保存…' : '正在发布…') : editing ? '保存修改' : '发布任务'}
          </button>
          {editing && (
            <button
              type="button"
              className="classroom-btn"
              onClick={onCancelEdit}
              disabled={submitting}
            >
              取消编辑
            </button>
          )}
        </div>
      </form>
    </section>
  )
}

function TeacherAssignments({
  assignments,
  summaries,
  onDelete,
  onEdit,
}: {
  assignments: ClassroomAssignment[]
  summaries: ClassroomAssignmentSummary[]
  onDelete: (assignmentId: number) => void
  onEdit: (assignment: ClassroomAssignment) => void
}) {
  const summaryMap = useMemo(() => new Map(summaries.map((item) => [item.id, item])), [summaries])
  return (
    <section className="classroom-section" aria-labelledby="classroom-assignments-title">
      <div className="classroom-section-head">
        <div>
          <p className="classroom-kicker">任务</p>
          <h2 id="classroom-assignments-title">已布置任务</h2>
        </div>
        <span className="classroom-section-count">{assignments.length} 个任务</span>
      </div>
      {assignments.length === 0 ? (
        <p className="classroom-empty-inline">还没有布置任务，用上面的表单创建第一个吧。</p>
      ) : (
        <div className="classroom-assignment-list">
          {assignments.map((assignment) => {
            const summary = summaryMap.get(assignment.id)
            return (
              <article key={assignment.id} className="classroom-assignment-card">
                <div className="classroom-assignment-head">
                  <div>
                    <h3>{assignment.title}</h3>
                    {assignment.description && <p>{assignment.description}</p>}
                  </div>
                  <div className="classroom-assignment-actions">
                    <span
                      className={'classroom-due' + (isPast(assignment.due_at) ? ' is-past' : '')}
                    >
                      {assignment.due_at
                        ? '截止 ' + formatDateTime(assignment.due_at)
                        : '不限截止时间'}
                    </span>
                    <button
                      type="button"
                      className="classroom-btn classroom-btn--small"
                      onClick={() => onEdit(assignment)}
                    >
                      编辑
                    </button>
                    <button
                      type="button"
                      className="classroom-btn classroom-btn--danger classroom-btn--small"
                      onClick={() => onDelete(assignment.id)}
                    >
                      删除
                    </button>
                  </div>
                </div>
                <div className="classroom-item-tags">
                  {assignment.items.map((item) => (
                    <span key={item.kind + '-' + item.ref_id} className="classroom-item-tag">
                      {item.kind === 'module' ? '实验' : '练习'} · {item.label}
                      {item.kind === 'topic' && <small> ≥ {item.target} 题</small>}
                    </span>
                  ))}
                </div>
                {summary && (
                  <div className="classroom-completion">
                    <div className="classroom-completion-label">
                      <span>班级完成情况</span>
                      <strong>
                        {summary.completed_count} / {summary.student_count} 人
                      </strong>
                    </div>
                    <div className="classroom-progress">
                      <span style={{ width: Math.round(summary.completion_rate * 100) + '%' }} />
                    </div>
                  </div>
                )}
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

function WeeklyReportBlock({ report }: { report: ClassroomWeeklyReport | null }) {
  if (!report) {
    return (
      <div className="classroom-analytics-block classroom-weekly">
        <h3>本周学情周报</h3>
        <p className="classroom-empty-inline">正在生成周报数据…</p>
      </div>
    )
  }
  const { summary, daily, weak_topics, students, range } = report
  const activeStudents = students.filter((student) => student.attempts > 0)
  const maxAttempts = Math.max(1, ...daily.map((day) => day.attempts))
  const deltaAccuracy = summary.accuracy_delta
  return (
    <div className="classroom-analytics-block classroom-weekly">
      <h3>本周学情周报</h3>
      <p className="classroom-weekly-range">
        统计区间 {range.start.slice(0, 10)} 至 {range.end.slice(0, 10)} · 最近 {range.days} 天
      </p>
      {summary.attempts === 0 ? (
        <p className="classroom-empty-inline">
          本周还没有作答记录；学生开始练习后，这里会自动汇总活跃度、正确率与薄弱知识点。
        </p>
      ) : (
        <>
          <div className="classroom-weekly-chips">
            <span>
              本周作答 <strong>{summary.attempts}</strong> 题
            </span>
            <span>
              正确率 <strong>{percent(summary.accuracy)}</strong>
            </span>
            <span>
              活跃学生{' '}
              <strong>
                {summary.active_students} / {summary.student_count}
              </strong>
            </span>
            <span>
              较上周{' '}
              <strong>
                {summary.attempts_delta >= 0 ? '+' : ''}
                {summary.attempts_delta}
              </strong>{' '}
              题
              {deltaAccuracy !== null && (
                <>
                  {' '}
                  · 正确率{' '}
                  <strong>
                    {deltaAccuracy >= 0 ? '+' : ''}
                    {Math.round(deltaAccuracy * 100)}pp
                  </strong>
                </>
              )}
            </span>
          </div>
          <div className="classroom-weekly-bars" aria-label="最近七天作答趋势">
            {daily.map((day) => (
              <div
                key={day.date}
                className="classroom-weekly-bar-col"
                title={`${day.date}：${day.attempts} 题，正确率 ${percent(day.accuracy)}`}
              >
                <div className="classroom-weekly-bar-track">
                  <span style={{ height: Math.round((day.attempts / maxAttempts) * 100) + '%' }} />
                </div>
                <small>{day.date.slice(5)}</small>
              </div>
            ))}
          </div>
          <div className="classroom-weekly-grid">
            <div>
              <h4>本周薄弱知识点</h4>
              {weak_topics.length === 0 ? (
                <p className="classroom-empty-inline">本周暂无正确率偏低的知识点，继续保持。</p>
              ) : (
                <div className="classroom-weekly-list">
                  {weak_topics.map((topic) => (
                    <div key={topic.id} className="classroom-weekly-student-row">
                      <span>{topic.label}</span>
                      <small>
                        {topic.attempts} 题 · 正确率 {percent(topic.accuracy)}
                      </small>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div>
              <h4>本周活跃学生</h4>
              {activeStudents.length === 0 ? (
                <p className="classroom-empty-inline">本周还没有学生作答。</p>
              ) : (
                <div className="classroom-weekly-list">
                  {activeStudents.map((student) => (
                    <div key={student.id} className="classroom-weekly-student-row">
                      <span>{student.username}</span>
                      <small>
                        {student.attempts} 题 · 正确率 {percent(student.accuracy)} · 活跃{' '}
                        {student.active_days} 天
                      </small>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  )
}

function TeacherAnalytics({
  analytics,
  weeklyReport,
  joinCode,
  onRemoveStudent,
}: {
  analytics: ClassroomAnalytics | null
  weeklyReport: ClassroomWeeklyReport | null
  joinCode: string | null
  onRemoveStudent: (studentId: number, username: string) => void
}) {
  if (!analytics) {
    return (
      <section className="classroom-section">
        <p className="classroom-empty-inline">正在汇总学情数据…</p>
      </section>
    )
  }
  const { summary, students, assignments, heatmap, weak_topics } = analytics
  return (
    <section className="classroom-section" aria-labelledby="classroom-analytics-title">
      <div className="classroom-section-head">
        <div>
          <p className="classroom-kicker">学情看板</p>
          <h2 id="classroom-analytics-title">班级掌握情况</h2>
        </div>
      </div>

      <div className="classroom-stat-grid">
        <div className="classroom-stat-card">
          <span>学生数</span>
          <strong>{summary.student_count}</strong>
        </div>
        <div className="classroom-stat-card">
          <span>任务数</span>
          <strong>{summary.assignment_count}</strong>
        </div>
        <div className="classroom-stat-card">
          <span>平均完成率</span>
          <strong>{percent(summary.average_completion_rate)}</strong>
        </div>
        <div className="classroom-stat-card">
          <span>平均正确率</span>
          <strong>{percent(summary.average_accuracy)}</strong>
        </div>
      </div>

      <WeeklyReportBlock report={weeklyReport} />

      <div className="classroom-analytics-block">
        <h3>薄弱知识点</h3>
        {weak_topics.length === 0 ? (
          <p className="classroom-empty-inline">
            还没有足够的作答数据；学生完成题库主题任务后，这里会自动列出薄弱知识点。
          </p>
        ) : (
          <div className="classroom-weak-list">
            {weak_topics.map((topic) => (
              <div key={topic.id} className="classroom-weak-item">
                <strong>{topic.label}</strong>
                <span>平均正确率 {percent(topic.accuracy)}</span>
                <small>
                  {topic.answered_students} / {topic.student_count} 人已作答
                </small>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="classroom-analytics-block">
        <h3>知识点掌握热力图</h3>
        {heatmap.topics.length === 0 ? (
          <p className="classroom-empty-inline">
            布置包含题库主题的任务后，这里会生成按学生 × 知识点的掌握热力图。
          </p>
        ) : (
          <div className="classroom-table-wrap">
            <table className="classroom-table classroom-heatmap">
              <thead>
                <tr>
                  <th>学生</th>
                  {heatmap.topics.map((topic) => (
                    <th key={topic.id}>
                      {topic.label}
                      <small>目标 {topic.target} 题</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {heatmap.rows.map((row) => (
                  <tr key={row.student_id}>
                    <td>{row.username}</td>
                    {heatmap.topics.map((topic) => {
                      const cell = row.cells[topic.id] ?? {
                        answered: 0,
                        accuracy: null,
                        completed: false,
                      }
                      return (
                        <td key={topic.id}>
                          <span
                            className={'classroom-heat-cell is-' + heatLevel(cell.accuracy)}
                            title={
                              cell.answered > 0
                                ? '作答 ' + cell.answered + ' 题 · 正确率 ' + percent(cell.accuracy)
                                : '尚未作答'
                            }
                          >
                            {cell.answered > 0 ? percent(cell.accuracy) : '未答'}
                            <small>{cell.answered} 题</small>
                          </span>
                        </td>
                      )
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="classroom-analytics-block">
        <h3>学生明细</h3>
        {students.length === 0 ? (
          <p className="classroom-empty-inline">
            还没有学生加入
            {joinCode ? '，把班级码 ' + joinCode + ' 发给学生即可。' : '。'}
          </p>
        ) : (
          <div className="classroom-table-wrap">
            <table className="classroom-table">
              <thead>
                <tr>
                  <th>学生</th>
                  <th>完成任务</th>
                  <th>平均正确率</th>
                  <th>累计作答</th>
                  <th>最近同步</th>
                  {assignments.map((assignment) => (
                    <th key={assignment.id} title={assignment.title}>
                      {assignment.title.length > 12
                        ? assignment.title.slice(0, 12) + '…'
                        : assignment.title}
                    </th>
                  ))}
                  <th>操作</th>
                </tr>
              </thead>
              <tbody>
                {students.map((student) => (
                  <tr key={student.id}>
                    <td>{student.username}</td>
                    <td>
                      {student.completed_assignments} / {student.total_assignments}
                    </td>
                    <td>{percent(student.average_accuracy)}</td>
                    <td>{student.answered_total}</td>
                    <td>{student.updated_at ? formatDateTime(student.updated_at) : '尚未同步'}</td>
                    {assignments.map((assignment) => (
                      <td key={assignment.id}>
                        {student.assignment_status[String(assignment.id)] ? (
                          <span className="classroom-check is-done" aria-label="已完成">
                            ✓
                          </span>
                        ) : (
                          <span className="classroom-check" aria-label="未完成">
                            —
                          </span>
                        )}
                      </td>
                    ))}
                    <td>
                      <button
                        type="button"
                        className="classroom-btn classroom-btn--danger classroom-btn--small"
                        onClick={() => onRemoveStudent(student.id, student.username)}
                      >
                        移除
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </section>
  )
}

function StudentAssignments({ assignments }: { assignments: ClassroomAssignment[] }) {
  const completed = assignments.filter((assignment) => assignment.progress?.completed).length
  return (
    <section className="classroom-section" aria-labelledby="classroom-my-tasks-title">
      <div className="classroom-section-head">
        <div>
          <p className="classroom-kicker">我的任务</p>
          <h2 id="classroom-my-tasks-title">待完成任务</h2>
        </div>
        <span className="classroom-section-count">
          已完成 {completed} / {assignments.length}
        </span>
      </div>
      {assignments.length === 0 ? (
        <p className="classroom-empty-inline">老师还没有布置任务，先自由探索一下实验与题库吧。</p>
      ) : (
        <div className="classroom-assignment-list">
          {assignments.map((assignment) => {
            const progress = assignment.progress
            const done = Boolean(progress?.completed)
            const overdue = !done && isPast(assignment.due_at)
            const items = progress?.items ?? []
            const doneItems = items.filter((item) => item.completed).length
            const ratio = items.length > 0 ? doneItems / items.length : 0
            return (
              <article
                key={assignment.id}
                className={
                  'classroom-assignment-card classroom-task-card' + (done ? ' is-complete' : '')
                }
              >
                <div className="classroom-assignment-head">
                  <div>
                    <div className="classroom-task-badges">
                      <span
                        className={
                          'classroom-status-badge' +
                          (done ? ' is-done' : overdue ? ' is-overdue' : ' is-open')
                        }
                      >
                        {done ? '已完成' : overdue ? '已截止' : '进行中'}
                      </span>
                      <span className={'classroom-due' + (overdue ? ' is-past' : '')}>
                        {assignment.due_at
                          ? '截止 ' + formatDateTime(assignment.due_at)
                          : '不限截止时间'}
                      </span>
                    </div>
                    <h3>{assignment.title}</h3>
                    {assignment.description && <p>{assignment.description}</p>}
                  </div>
                </div>
                <div className="classroom-completion">
                  <div className="classroom-completion-label">
                    <span>完成进度</span>
                    <strong>
                      {doneItems} / {items.length} 项
                    </strong>
                  </div>
                  <div className="classroom-progress">
                    <span style={{ width: Math.round(ratio * 100) + '%' }} />
                  </div>
                </div>
                <ul className="classroom-task-items">
                  {items.map((item) => {
                    const module = item.kind === 'module' ? getModuleById(item.ref_id) : undefined
                    const visualRoute =
                      item.kind === 'topic' ? TOPIC_ROUTES[item.ref_id] : undefined
                    const itemRatio = item.target > 0 ? Math.min(1, item.value / item.target) : 0
                    return (
                      <li
                        key={item.kind + '-' + item.ref_id}
                        className={'classroom-task-item' + (item.completed ? ' is-done' : '')}
                      >
                        <span className="classroom-task-check" aria-hidden="true">
                          {item.completed ? '✓' : '○'}
                        </span>
                        <div className="classroom-task-item-copy">
                          <div className="classroom-task-item-title">
                            <strong>{item.label}</strong>
                            <span className="classroom-item-kind">
                              {item.kind === 'module' ? '实验' : '练习'}
                            </span>
                          </div>
                          {item.kind === 'topic' ? (
                            <>
                              <p>
                                已作答 {item.value} / {item.target} 题
                                {item.accuracy !== null
                                  ? ' · 正确率 ' + percent(item.accuracy)
                                  : ''}
                              </p>
                              <div className="classroom-mini-progress" aria-hidden="true">
                                <span style={{ width: Math.round(itemRatio * 100) + '%' }} />
                              </div>
                            </>
                          ) : (
                            <p>{item.completed ? '已打开实验模块' : '尚未打开实验模块'}</p>
                          )}
                        </div>
                        <div className="classroom-task-links">
                          {item.kind === 'module' && module && (
                            <Link to={module.path} className="classroom-btn classroom-btn--small">
                              去实验 →
                            </Link>
                          )}
                          {item.kind === 'topic' && (
                            <>
                              <Link
                                to={'/practice?topic=' + item.ref_id}
                                className="classroom-btn classroom-btn--small"
                              >
                                去练习 →
                              </Link>
                              {visualRoute && (
                                <Link
                                  to={visualRoute}
                                  className="classroom-btn classroom-btn--ghost classroom-btn--small"
                                >
                                  看可视化
                                </Link>
                              )}
                            </>
                          )}
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </article>
            )
          })}
        </div>
      )}
    </section>
  )
}

function ClassroomDetailView({ classId }: { classId: string }) {
  const [detail, setDetail] = useState<ClassroomDetail | null>(null)
  const [analytics, setAnalytics] = useState<ClassroomAnalytics | null>(null)
  const [weeklyReport, setWeeklyReport] = useState<ClassroomWeeklyReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [actionError, setActionError] = useState('')
  const [copied, setCopied] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [editingAssignment, setEditingAssignment] = useState<ClassroomAssignment | null>(null)

  const load = useCallback(
    async (silent = false) => {
      if (!silent) setLoading(true)
      if (!silent) setError('')
      try {
        const response = await classroomApi.getClass(classId)
        setDetail(response.data)
        if (response.data.role === 'teacher') {
          try {
            const analyticsResponse = await classroomApi.getAnalytics(classId)
            setAnalytics(analyticsResponse.data)
          } catch (err) {
            if (!silent) {
              setAnalytics(null)
              setActionError(getApiErrorMessage(err, '学情数据加载失败'))
            }
          }
          try {
            const weeklyResponse = await classroomApi.getWeeklyReport(classId)
            setWeeklyReport(weeklyResponse.data)
          } catch {
            if (!silent) setWeeklyReport(null)
          }
        } else {
          setAnalytics(null)
          setWeeklyReport(null)
        }
      } catch (err) {
        if (!silent) {
          setError(getApiErrorMessage(err, '加载班级失败，请稍后重试'))
          setDetail(null)
        }
      } finally {
        if (!silent) setLoading(false)
      }
    },
    [classId]
  )

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    const timer = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void load(true)
      }
    }, 10000)
    return () => window.clearInterval(timer)
  }, [load])

  const copyJoinCode = async () => {
    if (!detail?.class.join_code) return
    try {
      await navigator.clipboard.writeText(detail.class.join_code)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      setCopied(false)
    }
  }

  const handleExport = async () => {
    if (!detail) return
    setExporting(true)
    setActionError('')
    try {
      const blob = await classroomApi.exportCsv(detail.class.id)
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'class-' + detail.class.id + '-report.csv'
      document.body.appendChild(link)
      link.click()
      link.remove()
      URL.revokeObjectURL(url)
    } catch (err) {
      setActionError(getApiErrorMessage(err, '导出 CSV 失败，请稍后重试'))
    } finally {
      setExporting(false)
    }
  }

  const handleDelete = async (assignmentId: number) => {
    if (!detail) return
    if (!window.confirm('删除后学生端将不再显示该任务，确定删除吗？')) return
    setActionError('')
    try {
      await classroomApi.deleteAssignment(detail.class.id, assignmentId)
      if (editingAssignment?.id === assignmentId) {
        setEditingAssignment(null)
      }
      await load(true)
    } catch (err) {
      setActionError(getApiErrorMessage(err, '删除任务失败，请稍后重试'))
    }
  }

  const handleEditAssignment = (assignment: ClassroomAssignment) => {
    setEditingAssignment(assignment)
    setActionError('')
    const heading = document.getElementById('classroom-compose-title')
    if (heading) {
      heading.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }

  const handleRegenerateCode = async () => {
    if (!detail) return
    if (!window.confirm('重置后旧班级码立即失效，已加入的学生不受影响。确定重置吗？')) return
    setActionError('')
    try {
      await classroomApi.regenerateJoinCode(detail.class.id)
      setCopied(false)
      await load(true)
    } catch (err) {
      setActionError(getApiErrorMessage(err, '重置班级码失败，请稍后重试'))
    }
  }

  const handleRemoveStudent = async (studentId: number, username: string) => {
    if (!detail) return
    if (!window.confirm('确定将 ' + username + ' 移出班级吗？移除后该学生将无法查看班级任务。')) {
      return
    }
    setActionError('')
    try {
      await classroomApi.removeStudent(detail.class.id, studentId)
      await load(true)
    } catch (err) {
      setActionError(getApiErrorMessage(err, '移除学生失败，请稍后重试'))
    }
  }

  if (loading) return <LoadingState text="正在加载班级…" />

  if (error || !detail) {
    return (
      <div className="classroom-empty" role="alert">
        <p>{error || '班级不存在'}</p>
        <Link className="classroom-btn" to="/classroom">
          返回班级列表
        </Link>
      </div>
    )
  }

  const info = detail.class
  const isTeacher = detail.role === 'teacher'

  return (
    <div className="classroom-detail">
      <div className="classroom-detail-nav">
        <Link to="/classroom" className="classroom-back-link">
          ← 全部班级
        </Link>
        <button
          type="button"
          className="classroom-btn classroom-btn--ghost"
          onClick={() => void load(true)}
        >
          刷新数据
        </button>
      </div>

      <section className="classroom-hero-card">
        <div className="classroom-hero-copy">
          <p className="classroom-eyebrow">
            <span aria-hidden="true" /> {isTeacher ? 'TEACHING CLASS' : 'MY CLASS'}
          </p>
          <h1>{info.name}</h1>
          <p className="classroom-lead">{info.description || '暂无班级简介'}</p>
          <div className="classroom-meta-row">
            <span className="classroom-role-badge">{isTeacher ? '教师' : '学生'}</span>
            <span>{info.student_count} 名学生</span>
            <span>{info.assignment_count} 个任务</span>
            <span>创建者 {info.owner_username}</span>
          </div>
        </div>
        <div className="classroom-hero-side">
          {isTeacher && info.join_code && (
            <div className="classroom-code-box">
              <span>班级码 · 发给学生加入</span>
              <div>
                <code>{info.join_code}</code>
                <button type="button" onClick={() => void copyJoinCode()}>
                  {copied ? '已复制' : '复制'}
                </button>
              </div>
              <button
                type="button"
                className="classroom-code-reset"
                onClick={() => void handleRegenerateCode()}
              >
                重置班级码
              </button>
            </div>
          )}
          {isTeacher && (
            <button
              type="button"
              className="classroom-btn classroom-btn--primary"
              onClick={() => void handleExport()}
              disabled={exporting}
            >
              {exporting ? '正在导出…' : '导出 CSV 学情报告'}
            </button>
          )}
        </div>
      </section>

      {actionError && (
        <p className="classroom-alert" role="alert">
          {actionError}
        </p>
      )}

      {isTeacher ? (
        <>
          <AssignmentComposer
            classId={info.id}
            editing={editingAssignment}
            onSaved={() => {
              setEditingAssignment(null)
              void load(true)
            }}
            onCancelEdit={() => setEditingAssignment(null)}
          />
          <TeacherAssignments
            assignments={detail.assignments}
            summaries={analytics?.assignments ?? []}
            onDelete={(assignmentId) => void handleDelete(assignmentId)}
            onEdit={handleEditAssignment}
          />
          <TeacherAnalytics
            analytics={analytics}
            weeklyReport={weeklyReport}
            joinCode={info.join_code}
            onRemoveStudent={(studentId, username) => void handleRemoveStudent(studentId, username)}
          />
        </>
      ) : (
        <StudentAssignments assignments={detail.assignments} />
      )}
    </div>
  )
}

export default function ClassroomPage() {
  const { classId } = useParams<{ classId?: string }>()
  return (
    <div className="classroom-page">
      <PageHeader title="班级教学" backTo="/" backLabel="返回学习工作台" />
      {classId ? <ClassroomDetailView key={classId} classId={classId} /> : <ClassroomOverview />}
    </div>
  )
}
