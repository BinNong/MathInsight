/**
 * 微积分题库：三大修炼馆 × 知识点 × 分层小题（含解析）。
 * 修炼答题（Training）与大招「Σ 级数风暴」共用本题库。
 */

import { GENERATED_QUESTION_BANK } from './questionBank.generated'

export type HallId = 'limit' | 'derivative' | 'integral'

export interface HallDef {
  id: HallId
  name: string
  room: string // 房间素材 key
  mentor: string
  mentorName: string
  topics: string[]
}

export interface TopicDef {
  id: string
  /** 分组 id：微积分三馆对应游戏场景；线代/概率为主题分组，不进 2D 游戏 */
  hall: string
  name: string
  desc: string
}

export interface BankQuestion {
  id: string
  topic: string
  difficulty: 1 | 2 | 3
  q: string
  options: string[]
  answer: number
  /** 一句话结论（兼容旧 UI） */
  explain: string
  /** 解题步骤，2–4 句，每句说明「为什么这一步这样做」 */
  steps?: string[]
  /** 一句话思路 / 口诀 */
  keyIdea?: string
  /** 常见错误 / 最容易混淆的点 */
  pitfall?: string
  /** 同知识点内的相似题 id（错题后巩固用），不含自身 */
  related?: string[]
  /** 涉及的核心公式（纯文本） */
  formula?: string
}

export const HALLS: Record<HallId, HallDef> = {
  limit: {
    id: 'limit',
    name: '极限酒馆',
    room: 'roomLimit',
    mentor: 'host',
    mentorName: '极限导师 · 洛必达',
    topics: ['limit-calc', 'limit-continuity'],
  },
  derivative: {
    id: 'derivative',
    name: '导数讲堂',
    room: 'roomDerivative',
    mentor: 'scholar',
    mentorName: '导数导师 · 牛顿',
    topics: ['deriv-calc', 'deriv-app'],
  },
  integral: {
    id: 'integral',
    name: '积分圣所',
    room: 'roomIntegral',
    mentor: 'sage',
    mentorName: '积分导师 · 莱布尼茨',
    topics: ['integral-indef', 'integral-def', 'series', 'integral-app'],
  },
}

export const TOPICS: TopicDef[] = [
  { id: 'limit-calc', hall: 'limit', name: '极限计算', desc: '两个重要极限、等价无穷小、运算法则' },
  {
    id: 'limit-continuity',
    hall: 'limit',
    name: '连续与间断',
    desc: '连续性判断、间断点分类、闭区间性质',
  },
  { id: 'deriv-calc', hall: 'derivative', name: '求导法则', desc: '基本公式、四则运算、链式法则' },
  { id: 'deriv-app', hall: 'derivative', name: '导数应用', desc: '切线、单调性、极值、洛必达法则' },
  { id: 'integral-indef', hall: 'integral', name: '不定积分', desc: '基本积分表、凑微分' },
  {
    id: 'integral-def',
    hall: 'integral',
    name: '定积分',
    desc: '牛顿-莱布尼茨公式、对称性、几何意义',
  },
  { id: 'series', hall: 'integral', name: '级数初步', desc: '几何级数、p-级数、收敛必要条件' },
  // 线性代数（主站练习，不进 2D 小镇）
  {
    id: 'matrix-basics',
    hall: 'linear-algebra',
    name: '矩阵与行列式',
    desc: '行列式计算、矩阵运算、秩与几何意义',
  },
  {
    id: 'linear-systems',
    hall: 'linear-algebra',
    name: '线性方程组',
    desc: '高斯消元、解的判定、秩与解的结构',
  },
  {
    id: 'eigenvalues',
    hall: 'linear-algebra',
    name: '特征值与特征向量',
    desc: '特征方程、对角化、几何解释',
  },
  // 概率论与数理统计（主站练习，不进 2D 小镇）
  {
    id: 'probability-basics',
    hall: 'probability',
    name: '概率基础',
    desc: '古典概型、条件概率、独立与贝叶斯',
  },
  {
    id: 'distributions',
    hall: 'probability',
    name: '随机变量与分布',
    desc: '期望方差、二项/泊松/正态/指数分布',
  },
  {
    id: 'central-limit',
    hall: 'probability',
    name: '中心极限定理',
    desc: '样本均值、标准误、大数定律',
  },
  {
    id: 'hypothesis-testing',
    hall: 'probability',
    name: '假设检验',
    desc: 'p 值、显著性水平、z/t 检验',
  },
  // 微积分进阶（主站练习；2D 小镇只有三馆，这些主题不进游戏）
  {
    id: 'integral-app',
    hall: 'integral',
    name: '定积分的应用',
    desc: '面积、旋转体体积、弧长、平均值与变力做功',
  },
  {
    id: 'ode',
    hall: 'calculus-advanced',
    name: '微分方程',
    desc: '可分离变量、一阶线性与二阶常系数线性方程',
  },
  {
    id: 'fourier-series',
    hall: 'calculus-advanced',
    name: '傅里叶级数',
    desc: '傅里叶系数、奇偶简化、收敛条件与帕塞瓦尔等式',
  },
  {
    id: 'multivariable',
    hall: 'calculus-advanced',
    name: '多元函数与极值',
    desc: '偏导数、全微分、梯度、极值与重积分',
  },
  {
    id: 'vector-calculus',
    hall: 'calculus-advanced',
    name: '向量场与场论',
    desc: '曲线积分、格林公式、曲面积分、高斯与斯托克斯公式',
  },
  // 线性代数进阶
  {
    id: 'vector-space',
    hall: 'linear-algebra',
    name: '秩、线性相关性与基维数',
    desc: '矩阵的秩、线性无关组、基与维数、线性变换',
  },
  {
    id: 'orthogonal-svd',
    hall: 'linear-algebra',
    name: '正交化与奇异值分解',
    desc: '施密特正交化、实对称矩阵谱定理与 SVD',
  },
  // 概率统计进阶
  {
    id: 'conditional-probability',
    hall: 'probability',
    name: '条件概率与贝叶斯',
    desc: '乘法公式、全概率公式、贝叶斯公式与独立性',
  },
  {
    id: 'estimation',
    hall: 'probability',
    name: '参数估计与置信区间',
    desc: '矩估计、最大似然、抽样分布与置信区间',
  },
  {
    id: 'regression-anova',
    hall: 'probability',
    name: '回归与方差分析',
    desc: '最小二乘回归、决定系数与单因素方差分析',
  },
  {
    id: 'markov-chain',
    hall: 'probability',
    name: '马尔可夫链',
    desc: '转移矩阵、状态分类、平稳分布与极限分布',
  },
  // 预备知识（主站练习，不进 2D 小镇）
  {
    id: 'basic-functions',
    hall: 'foundation',
    name: '函数与初等函数',
    desc: '定义域、值域、单调性、奇偶性、周期性与复合函数',
  },
  {
    id: 'trigonometry',
    hall: 'foundation',
    name: '三角函数',
    desc: '单位圆定义、图像变换、恒等式与反三角函数',
  },
  {
    id: 'exp-log',
    hall: 'foundation',
    name: '指数与对数',
    desc: '指数函数与对数函数的性质、运算法则与换底公式',
  },
  {
    id: 'sequences',
    hall: 'foundation',
    name: '数列',
    desc: '等差、等比数列的通项与前 n 项和，单调性与有界性',
  },
]

// 题库数据由后端 JSON 生成，运行 python3 scripts/sync_question_bank.py 同步。
export const QUESTION_BANK: BankQuestion[] = GENERATED_QUESTION_BANK

/** 按知识点取题；count 道，按难度混排（简单在前，难题压轴） */
export function pickQuestions(topicId: string, count = 5): BankQuestion[] {
  const pool = QUESTION_BANK.filter((q) => q.topic === topicId)
  return pickFrom(pool, count)
}

/** 综合试炼：整馆知识点混合抽题 */
export function pickHallQuestions(hallId: HallId, count = 5): BankQuestion[] {
  const pool = QUESTION_BANK.filter((q) => HALLS[hallId].topics.includes(q.topic))
  return pickFrom(pool, count)
}

function pickFrom(pool: BankQuestion[], count: number): BankQuestion[] {
  const byDiff = (d: number) =>
    pool.filter((q) => q.difficulty === d).sort(() => Math.random() - 0.5)
  const sorted = [...byDiff(1), ...byDiff(2), ...byDiff(3)]
  // 打乱同难度内部顺序，保留由易到难的节奏
  const picked = sorted.slice(0, Math.min(count, sorted.length))
  return picked
}

/** 大招题库接口（与旧 QUIZ_BANK 同构） */
export function randomCalculusQuestion(): { q: string; options: string[]; answer: number } {
  const q = QUESTION_BANK[Math.floor(Math.random() * QUESTION_BANK.length)]
  return { q: q.q, options: q.options, answer: q.answer }
}

export function topicName(id: string): string {
  return TOPICS.find((t) => t.id === id)?.name ?? id
}

/** 按 id 查题；查不到返回 undefined */
export function questionById(id: string): BankQuestion | undefined {
  return QUESTION_BANK.find((q) => q.id === id)
}

/**
 * 错题后的「巩固题」：优先取该题 related 指定的同知识点相似题；
 * 若 related 缺失，则回退到同 topic 的其它题。始终不含自身。
 */
export function relatedQuestions(question: BankQuestion, count = 2): BankQuestion[] {
  const picked: BankQuestion[] = []
  const push = (candidate?: BankQuestion) => {
    if (!candidate || candidate.id === question.id) return
    if (picked.some((q) => q.id === candidate.id)) return
    picked.push(candidate)
  }
  for (const id of question.related ?? []) push(questionById(id))
  if (picked.length < count) {
    for (const q of QUESTION_BANK) {
      if (q.topic !== question.topic) continue
      push(q)
      if (picked.length >= count) break
    }
  }
  return picked.slice(0, Math.max(0, count))
}
