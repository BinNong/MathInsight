/**
 * 掌握度合并（纯函数，零依赖）
 *
 * 背景：旧实现按主题对 answered / correct 各自取 max，会把 A 设备的分母和
 * B 设备的分子配到一起，出现「错题 3 条、正确率 100%」这种自相矛盾的状态。
 *
 * 现在的语义（所有派生值同源，不会自相矛盾）：
 * 1. 每题一条记录：累计作答次数、累计答对次数、最近一次是否答对、最近一次时间。
 * 2. 跨设备合并按题取大：次数取 max，最近结果取时间较新者。
 *    幂等（反复合并结果不变）、不虚构作答、不跨设备错配分子分母。
 * 3. answered / correct / wrong 全部由「旧数据快照 + 逐题记录」派生：
 *    - answered = 旧快照作答数 + 逐题作答次数之和
 *    - correct  = 旧快照答对数 + 逐题答对次数之和
 *    - wrong    = 最近一次答错的题 ∪ 旧快照里尚无逐题记录的错题
 * 4. 一致性保证：任一题最近一次答错时，它的答对次数必然小于作答次数；
 *    旧快照里只要还有未解决的错题，答对数也会被压到作答数以下。
 *    因此「错题非空」时正确率必然 < 100%。
 *
 * 旧数据（只有三个计数、没有逐题记录）在首次读写时冻结为 legacy 快照，
 * 之后新增作答只进逐题记录，不会重复计数。
 *
 * 注意：旧快照只有聚合计数，无法还原逐题明细，所以历史数据的合并精度
 * 仍然受限于「按字段取大 + 一致性封顶」；新数据才是逐题精确的。
 */

export interface QuestionRecord {
  /** 该题累计作答次数 */
  attempts: number
  /** 该题累计答对次数 */
  correct: number
  /** 最近一次作答是否答对 */
  lastCorrect: boolean
  /** 最近一次作答时间戳（合并时取较新者） */
  lastAt: number
}

/** 冻结的旧版聚合计数（迁移前产生，无法还原逐题明细） */
export interface LegacySnapshot {
  answered: number
  correct: number
  wrong: string[]
}

export interface TopicProgress {
  answered: number
  correct: number
  /** 最近一次答错的题目 id */
  wrong: string[]
  legacy?: LegacySnapshot
  questions?: Record<string, QuestionRecord>
}

export interface MasteryState {
  topics: Record<string, TopicProgress>
  sessions: number
  bestStreak: number
  trialBest: number
  maxMpBonus: number
  maxHpBonus: number
  mastered: string[]
  adept: string[]
}

function toInt(value: unknown): number {
  const n = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** 取旧快照：已有则原样使用，否则把当前聚合计数冻结为快照 */
export function toLegacy(topic: Partial<TopicProgress> | undefined): LegacySnapshot {
  if (!topic) return { answered: 0, correct: 0, wrong: [] }
  const source = topic.legacy ?? topic
  return {
    answered: toInt(source.answered),
    correct: toInt(source.correct),
    wrong: Array.from(new Set(source.wrong ?? [])),
  }
}

/** 由旧快照 + 逐题记录派生 answered / correct / wrong（唯一真相来源） */
export function deriveTopic(
  legacy: LegacySnapshot,
  questions: Record<string, QuestionRecord>
): Pick<TopicProgress, 'answered' | 'correct' | 'wrong'> {
  const wrong = new Set<string>()
  let unresolvedLegacyWrong = 0
  for (const id of legacy.wrong) {
    if (id in questions) continue
    wrong.add(id)
    unresolvedLegacyWrong += 1
  }

  let addAnswered = 0
  let addCorrect = 0
  for (const [id, q] of Object.entries(questions)) {
    const attempts = toInt(q.attempts)
    // 最近一次答错 ⇒ 至少存在一次错作答，答对次数必须小于作答次数
    const cap = q.lastCorrect ? attempts : Math.max(0, attempts - 1)
    const correct = Math.min(toInt(q.correct), cap)
    addAnswered += attempts
    addCorrect += correct
    if (!q.lastCorrect) wrong.add(id)
  }

  // 旧快照同理：还有未解决错题时，答对数不能等于作答数
  const legacyAnswered = legacy.answered
  const legacyCorrect = Math.min(
    legacy.correct,
    Math.max(0, legacyAnswered - unresolvedLegacyWrong)
  )

  return {
    answered: legacyAnswered + addAnswered,
    correct: legacyCorrect + addCorrect,
    wrong: Array.from(wrong),
  }
}

/** 记录一次作答，返回新的主题进度（不修改入参） */
export function recordAnswer(
  topic: TopicProgress | undefined,
  questionId: string,
  correct: boolean,
  now: number
): TopicProgress {
  const legacy = toLegacy(topic)
  const prev = topic?.questions?.[questionId]
  const questions: Record<string, QuestionRecord> = {
    ...(topic?.questions ?? {}),
    [questionId]: {
      attempts: toInt(prev?.attempts) + 1,
      correct: toInt(prev?.correct) + (correct ? 1 : 0),
      lastCorrect: correct,
      lastAt: now,
    },
  }
  return { ...deriveTopic(legacy, questions), legacy, questions }
}

/** 合并两个设备上的同一主题进度 */
export function mergeTopic(
  local: TopicProgress | undefined,
  remote: TopicProgress | undefined
): TopicProgress {
  const localStructured = Boolean(local?.legacy || local?.questions)
  const remoteStructured = Boolean(remote?.legacy || remote?.questions)

  // 只有一侧带逐题结构、另一侧是未迁移的聚合计数时，不能走加法派生：
  // 聚合侧（如旧版前端拉过 schema-2 数据后只剩三个计数）的数字里已经包含了
  // 结构化侧那些作答，再叠加 attempts 会重复计数。
  // 此时以结构化一侧为 base、聚合一侧只取下限。
  if (localStructured !== remoteStructured) {
    return localStructured
      ? mergeTopicWithAggregate(local, remote)
      : mergeTopicWithAggregate(remote, local)
  }

  const l = toLegacy(local)
  const r = toLegacy(remote)
  const legacy: LegacySnapshot = {
    answered: Math.max(l.answered, r.answered),
    correct: Math.max(l.correct, r.correct),
    wrong: Array.from(new Set([...l.wrong, ...r.wrong])),
  }

  const lq = local?.questions ?? {}
  const rq = remote?.questions ?? {}
  const questions: Record<string, QuestionRecord> = {}
  for (const id of new Set([...Object.keys(lq), ...Object.keys(rq)])) {
    const a = lq[id]
    const b = rq[id]
    if (!a) {
      questions[id] = { ...b }
      continue
    }
    if (!b) {
      questions[id] = { ...a }
      continue
    }
    const newer = toInt(b.lastAt) >= toInt(a.lastAt) ? b : a
    questions[id] = {
      attempts: Math.max(toInt(a.attempts), toInt(b.attempts)),
      correct: Math.max(toInt(a.correct), toInt(b.correct)),
      lastCorrect: Boolean(newer.lastCorrect),
      lastAt: Math.max(toInt(a.lastAt), toInt(b.lastAt)),
    }
  }

  return { ...deriveTopic(legacy, questions), legacy, questions }
}

function union(a: string[] | undefined, b: string[] | undefined): string[] {
  return Array.from(new Set([...(a ?? []), ...(b ?? [])]))
}

/**
 * 与「只有聚合计数」的远端数据合并（不叠加，只取下限）。
 *
 * 用于兼容旧版前端：旧版合并时只保留 {answered, correct, wrong}，
 * 其计数里已经包含了逐题记录的贡献。若把它当 legacy 快照再叠加本地
 * questions 的 attempts，同一批作答会被重复计数。
 * 因此这里只把远端聚合计数当作下限（max），并保留本地逐题记录。
 */
export function mergeTopicWithAggregate(
  local: TopicProgress | undefined,
  remoteAggregate: Partial<TopicProgress> | undefined
): TopicProgress {
  const base: TopicProgress = local
    ? { ...local, wrong: [...(local.wrong ?? [])] }
    : { answered: 0, correct: 0, wrong: [] }
  const legacy = toLegacy(base)
  const questions = base.questions ?? {}
  const derived = deriveTopic(legacy, questions)

  const remoteWrong = Array.from(new Set(remoteAggregate?.wrong ?? []))
  const wrong = Array.from(new Set([...derived.wrong, ...remoteWrong]))
  const unresolvedWrong = wrong.filter((id) => !(id in questions)).length

  const answered = Math.max(derived.answered, toInt(remoteAggregate?.answered))
  const correct = Math.min(
    Math.max(derived.correct, toInt(remoteAggregate?.correct)),
    Math.max(0, answered - unresolvedWrong)
  )

  return { ...base, legacy, questions, answered, correct, wrong }
}

/** 远端缺少逐题结构时的整份状态合并（标量取大、列表取并集，主题走 mergeTopicWithAggregate） */
export function mergeWithAggregateState(local: MasteryState, remote: MasteryState): MasteryState {
  const topics: Record<string, TopicProgress> = {}
  const keys = new Set([...Object.keys(local.topics ?? {}), ...Object.keys(remote.topics ?? {})])
  keys.forEach((key) => {
    topics[key] = mergeTopicWithAggregate(local.topics?.[key], remote.topics?.[key])
  })

  return {
    topics,
    sessions: Math.max(toInt(local.sessions), toInt(remote.sessions)),
    bestStreak: Math.max(toInt(local.bestStreak), toInt(remote.bestStreak)),
    trialBest: Math.max(toInt(local.trialBest), toInt(remote.trialBest)),
    maxMpBonus: Math.max(toInt(local.maxMpBonus), toInt(remote.maxMpBonus)),
    maxHpBonus: Math.max(toInt(local.maxHpBonus), toInt(remote.maxHpBonus)),
    mastered: union(local.mastered, remote.mastered),
    adept: union(local.adept, remote.adept),
  }
}

/** 合并两份完整掌握度状态（主题逐题合并，其余标量取大、列表取并集） */
export function mergeMasteryStates(local: MasteryState, remote: MasteryState): MasteryState {
  const topics: Record<string, TopicProgress> = {}
  const keys = new Set([...Object.keys(local.topics ?? {}), ...Object.keys(remote.topics ?? {})])
  keys.forEach((key) => {
    topics[key] = mergeTopic(local.topics?.[key], remote.topics?.[key])
  })

  return {
    topics,
    sessions: Math.max(toInt(local.sessions), toInt(remote.sessions)),
    bestStreak: Math.max(toInt(local.bestStreak), toInt(remote.bestStreak)),
    trialBest: Math.max(toInt(local.trialBest), toInt(remote.trialBest)),
    maxMpBonus: Math.max(toInt(local.maxMpBonus), toInt(remote.maxMpBonus)),
    maxHpBonus: Math.max(toInt(local.maxHpBonus), toInt(remote.maxHpBonus)),
    mastered: union(local.mastered, remote.mastered),
    adept: union(local.adept, remote.adept),
  }
}
