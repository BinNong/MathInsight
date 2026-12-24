/**
 * 共享学习模型：把 2D 小镇的题库/掌握度与主站知识图谱连接起来。
 *
 * 此前掌握度数据只存在于 `mathinsight-calc-mastery`（2D 游戏内部），
 * 知识图谱与主站页面完全看不到。这里定义主题↔概念映射与聚合查询，
 * 让同一份掌握度数据驱动知识图谱着色、首页诊断与题库练习。
 */
import { QUESTION_BANK, TOPICS, type BankQuestion, type TopicDef } from '../world2d/data/questions'
import { masteryLevel, useMasteryStore, type TopicProgress } from '../world2d/store'
import type { ReviewEntry } from '../stores/reviewStore'

/** 题库主题 → 知识图谱概念 id */
export const TOPIC_CONCEPTS: Record<string, string[]> = {
  'limit-calc': [
    'limit-sequence',
    'limit-function',
    'epsilon-delta',
    'lhopital',
    'important-limits',
    'infinitesimals',
  ],
  'limit-continuity': ['continuity', 'functions', 'discontinuity-types'],
  'deriv-calc': ['derivative-definition', 'derivative-rules', 'higher-derivatives', 'differential'],
  'deriv-app': ['mean-value-theorem', 'function-analysis', 'lhopital', 'curvature'],
  'integral-indef': ['indefinite-integral', 'integration-techniques'],
  'integral-def': [
    'definite-integral',
    'fundamental-theorem',
    'riemann-sum',
    'numerical-integration',
    'improper-integral',
  ],
  series: ['series', 'power-series', 'taylor'],
  'matrix-basics': [
    'matrices',
    'determinants',
    'linear-systems',
    'determinant-geometry',
    'vectors',
  ],
  'linear-systems': ['linear-systems', 'vector-spaces', 'matrices'],
  eigenvalues: [
    'eigenvalues',
    'eigenvectors',
    'quadratic-forms',
    'characteristic-polynomial',
    'diagonalization',
  ],
  'probability-basics': ['probability-basics', 'random-variables', 'monte-carlo'],
  distributions: ['distributions', 'expectation-variance', 'covariance-correlation'],
  'central-limit': ['central-limit-theorem', 'law-of-large-numbers'],
  'hypothesis-testing': ['hypothesis-testing', 'parameter-estimation'],
  'integral-app': ['integral-applications', 'definite-integral'],
  ode: ['separable-ode', 'second-order-ode', 'ode-basics', 'direction-field'],
  'fourier-series': ['fourier-series'],
  multivariable: [
    'multivariate-function',
    'partial-derivative',
    'total-differential',
    'gradient',
    'extrema-multivariate',
    'multiple-integral',
    'gradient-descent',
  ],
  'vector-calculus': [
    'line-integral',
    'green-theorem',
    'surface-integral',
    'gauss-theorem',
    'stokes-theorem',
    'conservative-field',
    'path-independence',
  ],
  'vector-space': [
    'matrix-rank',
    'linear-dependence',
    'linear-transformation',
    'basis-dimension',
    'vector-spaces',
  ],
  'orthogonal-svd': ['orthogonality', 'symmetric-matrix', 'svd'],
  'conditional-probability': ['conditional-probability', 'bayes', 'independence'],
  estimation: ['parameter-estimation', 'sampling-distribution', 'confidence-interval'],
  'regression-anova': ['regression', 'anova'],
  'markov-chain': ['markov-chain'],
  'basic-functions': ['functions'],
  trigonometry: ['trigonometry'],
  'exp-log': ['exponential-log'],
  sequences: ['sequences'],
}

/** 知识图谱概念 id → 题库主题（反向索引，自动构建） */
export const CONCEPT_TOPICS: Record<string, string[]> = (() => {
  const map: Record<string, string[]> = {}
  for (const [topic, concepts] of Object.entries(TOPIC_CONCEPTS)) {
    for (const concept of concepts) {
      if (!map[concept]) map[concept] = []
      map[concept].push(topic)
    }
  }
  return map
})()

/** 主题 → 主站可视化路由（薄弱点直达对应实验） */
export const TOPIC_ROUTES: Record<string, string> = {
  'limit-calc': '/limit',
  'limit-continuity': '/limit',
  'deriv-calc': '/derivative',
  'deriv-app': '/derivative',
  'integral-indef': '/integration',
  'integral-def': '/integration',
  series: '/taylor',
  'matrix-basics': '/matrix',
  'linear-systems': '/linear-systems',
  eigenvalues: '/eigenvalues',
  'probability-basics': '/probability',
  distributions: '/distributions',
  'central-limit': '/clt',
  'hypothesis-testing': '/hypothesis-test',
  'integral-app': '/integral-applications',
  ode: '/direction-field',
  multivariable: '/multivariate',
  'vector-calculus': '/vector-field',
  'vector-space': '/linear-systems',
  'conditional-probability': '/bayes',
  estimation: '/confidence-interval',
  'fourier-series': '/fourier-series',
  'orthogonal-svd': '/svd',
  'regression-anova': '/regression-anova',
  'markov-chain': '/markov-chain',
  'basic-functions': '/basic-functions',
  trigonometry: '/trigonometry',
  'exp-log': '/exp-log',
  sequences: '/sequences',
}

/**
 * 同一题库主题下、另有专属可视化页面的概念。
 * 例如曲率的题目在「导数应用」主题里，但曲率有自己的实验页，练习页会多给一个入口。
 */
export const TOPIC_EXTRA_ROUTES: Record<string, { label: string; route: string }[]> = {
  'deriv-app': [{ label: '曲率与曲率半径', route: '/curvature' }],
  eigenvalues: [{ label: '相似对角化', route: '/diagonalization' }],
  distributions: [{ label: '协方差与相关系数', route: '/covariance' }],
  ode: [{ label: '二阶常系数线性微分方程', route: '/second-order-ode' }],
  'orthogonal-svd': [{ label: '正交化与谱定理', route: '/orthogonality' }],
}

export interface ConceptMastery {
  level: 0 | 1 | 2 | 3
  answered: number
  correct: number
  wrong: number
  accuracy: number
}

/** 聚合某概念关联的所有主题掌握度（一个概念可对应多个题库主题） */
export function conceptMastery(
  conceptId: string,
  topics: Record<string, TopicProgress>
): ConceptMastery {
  const topicIds = CONCEPT_TOPICS[conceptId] || []
  let answered = 0
  let correct = 0
  const wrongIds = new Set<string>()
  for (const id of topicIds) {
    const p = topics[id]
    if (!p) continue
    answered += p.answered
    correct += p.correct
    p.wrong.forEach((w) => wrongIds.add(w))
  }
  const level = masteryLevel(answered > 0 ? { answered, correct, wrong: [...wrongIds] } : undefined)
  return {
    level,
    answered,
    correct,
    wrong: wrongIds.size,
    accuracy: answered > 0 ? correct / answered : 0,
  }
}

/** 主题自身掌握度（带等级与正确率） */
export function topicMastery(
  topicId: string,
  topics: Record<string, TopicProgress>
): ConceptMastery {
  const p = topics[topicId]
  const answered = p?.answered ?? 0
  const correct = p?.correct ?? 0
  return {
    level: masteryLevel(p),
    answered,
    correct,
    wrong: p?.wrong.length ?? 0,
    accuracy: answered > 0 ? correct / answered : 0,
  }
}

export interface WeakTopic {
  topic: TopicDef
  mastery: ConceptMastery
  route: string
}

/**
 * 薄弱知识点：有作答记录且正确率 < 70% 的主题，按「错题数 × 正确率缺口」排序。
 * 没有数据时返回空数组，调用方据此显示引导。
 */
export function weakTopics(topics: Record<string, TopicProgress>, limit = 3): WeakTopic[] {
  return TOPICS.map((topic) => ({ topic, mastery: topicMastery(topic.id, topics) }))
    .filter((item) => item.mastery.answered >= 2 && item.mastery.accuracy < 0.7)
    .sort(
      (a, b) =>
        b.mastery.wrong * (1 - b.mastery.accuracy) - a.mastery.wrong * (1 - a.mastery.accuracy)
    )
    .slice(0, limit)
    .map((item) => ({ ...item, route: TOPIC_ROUTES[item.topic.id] || '/knowledge-map' }))
}

/** 掌握度等级对应的展示色（纸墨风格：暖灰→赭→青→深绿） */
export const MASTERY_COLORS = ['#b4b2a9', '#ba7517', '#1d9e75', '#0f6e56'] as const

export interface ReviewItem {
  q: BankQuestion
  topicId: string
}

/**
 * 今日复习队列：错题 + 已作答且到期的题。
 *
 * 未作答过的新题不算复习，避免新用户一进复习模式就看到整套题库。
 */
export function dueReviewItems(
  topics: Record<string, TopicProgress>,
  entries: Record<string, ReviewEntry>,
  now = Date.now()
): ReviewItem[] {
  return QUESTION_BANK.map((q) => ({ q, topicId: q.topic })).filter(({ q, topicId }) => {
    if ((topics[topicId]?.wrong ?? []).includes(q.id)) return true
    const entry = entries[q.id]
    return Boolean(entry) && (entry.streak === 0 || entry.dueAt <= now)
  })
}

export interface LocalAdaptiveItem {
  q: BankQuestion
  topicId: string
  reason: string
  expectedAccuracy: number
}

const LOCAL_FAILURE_FACTORS: Record<number, number> = { 1: 0.25, 2: 0.55, 3: 0.85 }
const LOCAL_NO_PRACTICE_ABILITY = 0.25

function localExpectedAccuracy(ability: number, difficulty: number): number {
  const factor = LOCAL_FAILURE_FACTORS[difficulty] ?? LOCAL_FAILURE_FACTORS[2]
  return Math.round(Math.max(0.05, Math.min(0.95, 1 - (1 - ability) * factor)) * 10000) / 10000
}

function rotateItems<T>(items: T[], offset: number): T[] {
  if (items.length === 0) return []
  const shift = ((offset % items.length) + items.length) % items.length
  return shift === 0 ? [...items] : [...items.slice(shift), ...items.slice(0, shift)]
}

/**
 * 自适应练习的本地回退选题：未登录或接口不可用时，
 * 用本地掌握度（正确率 × 置信度）与题目难度估计正确率，按目标区间选题。
 * 口径与后端 services/learning_service.py 保持一致，便于离线继续练习。
 */
export function adaptiveLocalQuestions(
  topics: Record<string, TopicProgress>,
  entries: Record<string, ReviewEntry>,
  limit = 10,
  target = 0.8,
  offset = 0
): LocalAdaptiveItem[] {
  const safeLimit = Math.max(1, Math.min(20, Math.floor(limit) || 10))
  const grouped = new Map<string, BankQuestion[]>()
  for (const q of QUESTION_BANK) {
    const list = grouped.get(q.topic)
    if (list) list.push(q)
    else grouped.set(q.topic, [q])
  }

  const stats = new Map<
    string,
    { practiced: boolean; score: number; ability: number; wrongIds: Set<string> }
  >()
  for (const topicId of grouped.keys()) {
    const p = topics[topicId]
    const answered = p?.answered ?? 0
    if (!p || answered <= 0) {
      stats.set(topicId, {
        practiced: false,
        score: 0,
        ability: LOCAL_NO_PRACTICE_ABILITY,
        wrongIds: new Set(),
      })
      continue
    }
    const rawAccuracy = p.correct / answered
    const confidence = 1 - Math.exp(-answered / 8)
    const score = rawAccuracy * confidence * 100
    stats.set(topicId, {
      practiced: true,
      score,
      ability: Math.max(0.05, Math.min(1, score / 100)),
      wrongIds: new Set(p.wrong),
    })
  }

  const isWrong = (topicId: string, q: BankQuestion) =>
    (stats.get(topicId)?.wrongIds.has(q.id) ?? false) || entries[q.id]?.streak === 0

  const buckets: Record<number, string[]> = { 0: [], 1: [], 2: [], 3: [] }
  for (const topicId of [...grouped.keys()].sort()) {
    const stat = stats.get(topicId)!
    const bucket = !stat.practiced ? 1 : stat.score < 40 ? 0 : stat.score < 70 ? 2 : 3
    buckets[bucket].push(topicId)
  }
  const orderedTopics = [0, 1, 2, 3].flatMap((bucket) => rotateItems(buckets[bucket], offset))

  const queues = new Map<string, BankQuestion[]>()
  for (const topicId of orderedTopics) {
    const stat = stats.get(topicId)!
    const questions = grouped.get(topicId) ?? []
    const difficultyOrder = [1, 2, 3].sort((a, b) => {
      const diff =
        Math.abs(localExpectedAccuracy(stat.ability, a) - target) -
        Math.abs(localExpectedAccuracy(stat.ability, b) - target)
      return diff !== 0 ? diff : a - b
    })
    const queue: BankQuestion[] = []
    for (const difficulty of difficultyOrder) {
      const band = rotateItems(
        questions
          .filter((q) => q.difficulty === difficulty)
          .sort((a, b) => a.id.localeCompare(b.id)),
        offset
      )
      band.sort((a, b) => {
        const key = (q: BankQuestion) => (isWrong(topicId, q) ? 0 : entries[q.id] ? 2 : 1)
        return key(a) - key(b)
      })
      queue.push(...band)
    }
    queues.set(topicId, queue)
  }

  const pointers = new Map<string, number>()
  const items: LocalAdaptiveItem[] = []
  while (items.length < safeLimit) {
    let progressed = false
    for (const topicId of orderedTopics) {
      if (items.length >= safeLimit) break
      const queue = queues.get(topicId) ?? []
      const index = pointers.get(topicId) ?? 0
      if (index >= queue.length) continue
      const q = queue[index]
      pointers.set(topicId, index + 1)
      const stat = stats.get(topicId)!
      const wrong = isWrong(topicId, q)
      let reason = '巩固熟练度'
      if (wrong) reason = '错题重练'
      else if (!stat.practiced) reason = '新主题热身'
      else if (stat.score < 40) reason = '薄弱主题巩固'
      else if (q.difficulty === 3 || stat.score >= 70) reason = '挑战提升'
      items.push({
        q,
        topicId,
        reason,
        expectedAccuracy: localExpectedAccuracy(stat.ability, q.difficulty),
      })
      progressed = true
    }
    if (!progressed) break
  }
  return items
}

/** 订阅掌握度 topics（供主站组件使用） */
export function useMasteryTopics(): Record<string, TopicProgress> {
  return useMasteryStore((s) => s.topics)
}
