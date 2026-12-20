export type SubjectId = 'foundation' | 'calculus' | 'linear-algebra' | 'probability'
export type ModuleSubject = SubjectId | 'general'
export type ModuleCategory = 'experiment' | 'tool' | 'world'

export interface Subject {
  id: SubjectId
  name: string
  englishName: string
  formula: string
  /** KaTeX 公式：首页与学科页的公式排版用 */
  formulaTex: string
  description: string
  concept: string
  color: string
  gradient: string
  icon: string
}

export interface LearningModule {
  id: string
  path: string
  name: string
  topicName?: string
  subject: ModuleSubject
  category: ModuleCategory
  description: string
  keywords: readonly string[]
  icon: string
}

export const SUBJECTS: readonly Subject[] = [
  {
    id: 'foundation',
    name: '预备知识',
    englishName: 'Foundations',
    formula: '(f ∘ g)(x) = f(g(x))',
    formulaTex: '(f\\circ g)(x)=f(g(x))',
    description: '把函数、三角、指数对数与数列这些地基打牢，后面的微积分与线代才站得住。',
    concept:
      '微积分的一切都建立在函数之上。这里从定义域与值域出发，观察奇偶性、单调性与周期性如何体现在图像里，再用单位圆理解三角函数、用互为反函数理解指数与对数，最后回到数列的通项与求和。',
    color: '#746d5f',
    gradient: 'linear-gradient(135deg, #746d5f 0%, #5d574c 100%)',
    icon: 'ƒ',
  },
  {
    id: 'calculus',
    name: '微积分',
    englishName: 'Calculus',
    formula: 'd/dx ∫ₐˣ f(t) dt = f(x)',
    formulaTex: '\\frac{d}{dx}\\int_a^x f(t)\\,dt = f(x)',
    description: '探索极限、导数与积分，在动态图像中理解变化与累积。',
    concept:
      '从一点附近的局部行为出发，逐步走向切线逼近、黎曼和、多元曲面与向量场。每个实验都可以直接调整参数，让公式背后的几何意义变得可见。',
    color: '#9c3b2e',
    gradient: 'linear-gradient(135deg, #9c3b2e 0%, #8a3325 100%)',
    icon: '∫',
  },
  {
    id: 'linear-algebra',
    name: '线性代数',
    englishName: 'Linear Algebra',
    formula: 'Av = λv',
    formulaTex: 'A\\mathbf{v} = \\lambda\\mathbf{v}',
    description: '把矩阵看作空间变换，直观理解特征向量与几何结构。',
    concept:
      '矩阵不只是数字表格，更是对空间的重新组织。观察网格、单位圆与向量在变换中的变化，建立计算与几何直觉之间的联系。',
    color: '#2b5f82',
    gradient: 'linear-gradient(135deg, #2b5f82 0%, #22496a 100%)',
    icon: 'λ',
  },
  {
    id: 'probability',
    name: '概率论与数理统计',
    englishName: 'Probability & Statistics',
    formula: 'E[X] = ∫₋∞⁺∞ x f(x) dx',
    formulaTex: '\\mathbb{E}[X] = \\int_{-\\infty}^{\\infty} x\\,f(x)\\,dx',
    description: '用随机试验观察规律，从样本数据走向分布与统计推断。',
    concept:
      '通过可重复的蒙特卡洛模拟，观察样本均值如何收敛、样本均值分布如何趋近正态，并比较常见概率分布的形状与参数。',
    color: '#a8791f',
    gradient: 'linear-gradient(135deg, #a8791f 0%, #8a6218 100%)',
    icon: 'P',
  },
]

export const LEARNING_MODULES: readonly LearningModule[] = [
  {
    id: 'limit',
    path: '/limit',
    name: 'ε-δ 极限',
    topicName: 'ε-δ 极限可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '动态观察函数趋近过程，用 ε-δ 窗口理解极限的严格定义。',
    keywords: ['极限', 'epsilon', 'delta', 'limit', '函数趋近', '连续'],
    icon: 'lim',
  },
  {
    id: 'sequence-limit',
    path: '/sequence-limit',
    name: '数列极限',
    topicName: '数列极限（ε-N）可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '观察数列的项如何趋近极限，用 ε-N 语言理解「无限靠近」。',
    keywords: ['数列', '极限', 'epsilon', '数列极限', '收敛', '发散', 'a_n'],
    icon: 'aₙ',
  },
  {
    id: 'derivative',
    path: '/derivative',
    name: '导数与切线',
    topicName: '导数与切线可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '实时绘制切线与法线，观察局部线性逼近和变化率。',
    keywords: ['导数', '微分', '切线', '法线', 'derivative', '变化率'],
    icon: 'd/dx',
  },
  {
    id: 'integration',
    path: '/integration',
    name: '黎曼积分',
    topicName: '黎曼积分可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '动态构建黎曼和，比较数值积分方法与误差收敛过程。',
    keywords: ['积分', '黎曼和', '面积', 'integral', 'riemann', '数值积分'],
    icon: '∫',
  },
  {
    id: 'integral-applications',
    path: '/integral-applications',
    name: '定积分的应用',
    topicName: '定积分的应用可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '同一个定积分换五种看法：面积、旋转体体积、弧长、平均值与变力做功。',
    keywords: [
      '定积分',
      '面积',
      '旋转体',
      '圆盘法',
      '壳层法',
      '弧长',
      '平均值',
      '变力做功',
      'integral application',
    ],
    icon: '∫',
  },
  {
    id: 'taylor',
    path: '/taylor',
    name: '泰勒级数',
    topicName: '泰勒级数可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '逐阶增加泰勒多项式，直观比较函数逼近与余项变化。',
    keywords: ['泰勒', '泰勒公式', '级数', 'taylor', 'series', '多项式逼近'],
    icon: 'Σ',
  },
  {
    id: 'multivariate',
    path: '/multivariate',
    name: '多元函数可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '在三维曲面与等高线中探索偏导数、切平面和梯度。',
    keywords: ['多元函数', '偏导数', '梯度', '曲面', '等高线', 'multivariate'],
    icon: '∇',
  },
  {
    id: 'vector-field',
    path: '/vector-field',
    name: '向量场与线积分',
    subject: 'calculus',
    category: 'experiment',
    description: '追踪向量场流线，计算线积分并验证格林公式。',
    keywords: ['向量场', '线积分', '格林公式', '流线', 'vector field', 'line integral'],
    icon: '∮',
  },
  {
    id: 'vector-field-3d',
    path: '/vector-field-3d',
    name: '3D 向量场',
    subject: 'calculus',
    category: 'experiment',
    description: '探索三维向量场、散度与旋度，观察空间中的流线。',
    keywords: ['三维向量场', '散度', '旋度', '流线', '3d vector', '向量微积分'],
    icon: 'F⃗',
  },
  {
    id: 'surface-integral',
    path: '/surface-integral',
    name: '曲面积分',
    topicName: '曲面积分可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '可视化曲面通量与法向量，理解曲面积分的计算。',
    keywords: ['曲面积分', '通量', '法向量', 'surface integral', 'flux'],
    icon: '∬',
  },
  {
    id: 'gauss-theorem',
    path: '/gauss-theorem',
    name: '高斯散度定理',
    subject: 'calculus',
    category: 'experiment',
    description: '对照闭合曲面通量与体积分，验证高斯散度定理。',
    keywords: ['高斯定理', '散度定理', '通量', 'gauss', 'divergence', '体积分'],
    icon: '∭',
  },
  {
    id: 'direction-field',
    path: '/direction-field',
    name: '微分方程方向场',
    topicName: '微分方程方向场可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '绘制一阶 ODE 的方向场，从初值出发追踪解曲线的走向。',
    keywords: ['微分方程', '方向场', 'ODE', '解曲线', '常微分方程', 'direction field', '欧拉法'],
    icon: "y'",
  },
  {
    id: 'matrix',
    path: '/matrix',
    name: '矩阵变换',
    topicName: '矩阵变换可视化',
    subject: 'linear-algebra',
    category: 'experiment',
    description: '实时变换网格与单位圆，观察矩阵、特征值和特征向量。',
    keywords: ['矩阵', '线性变换', '特征值', '特征向量', 'matrix', 'eigenvalue', '线性方程组'],
    icon: 'det',
  },
  {
    id: 'eigenvalues',
    path: '/eigenvalues',
    name: '特征值与特征向量',
    topicName: '特征值可视化',
    subject: 'linear-algebra',
    category: 'experiment',
    description: '观察矩阵变换下的不变方向，理解特征值、特征向量与行列式。',
    keywords: [
      '特征值',
      '特征向量',
      '矩阵变换',
      'eigenvalue',
      'eigenvector',
      '特征多项式',
      '对角化',
    ],
    icon: 'λ',
  },
  {
    id: 'linear-systems',
    path: '/linear-systems',
    name: '线性方程组',
    topicName: '线性方程组与高斯消元可视化',
    subject: 'linear-algebra',
    category: 'experiment',
    description: '用增广矩阵与高斯消元判定解的结构，直观看到秩、主元与自由未知量。',
    keywords: [
      '线性方程组',
      '高斯消元',
      '增广矩阵',
      '秩',
      '主元',
      '自由未知量',
      '基础解系',
      'linear system',
      'gaussian elimination',
      'rank',
    ],
    icon: 'Ax',
  },
  {
    id: 'probability',
    path: '/probability',
    name: '大数定律模拟',
    subject: 'probability',
    category: 'experiment',
    description: '重复随机试验，观察样本均值如何逐步收敛到期望值。',
    keywords: ['大数定律', '蒙特卡洛', '随机试验', '样本均值', 'probability', 'lln'],
    icon: 'E[X]',
  },
  {
    id: 'clt',
    path: '/clt',
    name: '中心极限定理',
    subject: 'probability',
    category: 'experiment',
    description: '改变总体分布与样本量，观察样本均值的渐近正态性。',
    keywords: ['中心极限定理', '正态分布', '样本均值', 'clt', 'central limit'],
    icon: 'CLT',
  },
  {
    id: 'distributions',
    path: '/distributions',
    name: '常见概率分布',
    subject: 'probability',
    category: 'experiment',
    description: '探索二项、泊松、正态与指数分布的形状、参数和采样。',
    keywords: ['概率分布', '二项分布', '泊松', '正态', '指数分布', 'distribution', 'PDF'],
    icon: 'ƒ(x)',
  },
  {
    id: 'hypothesis-test',
    path: '/hypothesis-test',
    name: '假设检验',
    topicName: '假设检验可视化',
    subject: 'probability',
    category: 'experiment',
    description: '在抽样分布上观察 p 值与拒绝域，理解显著性检验的判断逻辑。',
    keywords: [
      '假设检验',
      'p 值',
      '显著性',
      'z 检验',
      't 检验',
      '假设检验',
      '置信区间',
      'hypothesis test',
      '拒绝域',
    ],
    icon: 'H₀',
  },
  {
    id: 'bayes',
    path: '/bayes',
    name: '条件概率与贝叶斯',
    topicName: '条件概率与贝叶斯公式可视化',
    subject: 'probability',
    category: 'experiment',
    description:
      '用面积图与推导链拆解条件概率、全概率公式与贝叶斯公式，亲眼看到后验如何随证据更新。',
    keywords: [
      '贝叶斯',
      '条件概率',
      '全概率公式',
      '后验概率',
      '先验概率',
      '似然',
      '联合概率',
      '假阳性',
      'bayes',
      'prior',
      'posterior',
    ],
    icon: 'P(B|A)',
  },
  {
    id: 'solver',
    path: '/solver',
    name: '数学解题助手',
    subject: 'general',
    category: 'tool',
    description: 'AI 引导分步解题，用提示阶梯与可视化梳理解题思路。',
    keywords: ['解题', '智能辅导', 'AI', 'solver', '提示', '分步解答', 'ai-tutor'],
    icon: 'AI',
  },
  {
    id: 'knowledge-map',
    path: '/knowledge-map',
    name: '知识学习地图',
    subject: 'general',
    category: 'tool',
    description: '探索概念之间的前置关系，找到适合自己的学习路径。',
    keywords: ['知识地图', '知识图谱', '学习路径', '概念', 'knowledge map', '前置关系'],
    icon: '⌘',
  },
  {
    id: 'manim',
    path: '/manim',
    name: 'Manim 动画生成器',
    subject: 'general',
    category: 'tool',
    description: '把数学讲解转化为教学动画，用动态演示表达抽象概念。',
    keywords: ['Manim', '动画', '视频', '教学动画', 'animation', 'AI 生成'],
    icon: '▶',
  },
  {
    id: 'world',
    path: '/world',
    name: '3D 数学世界',
    subject: 'general',
    category: 'world',
    description:
      '第一人称漫游 3D 数学群岛：攀登梯度山脉、切换矩阵之门、看骰子雨堆成直方图，再经传送门进入 7 个交互实验室。',
    keywords: ['数学世界', '3D', '三维', '漫游', '数学宇宙', '梯度', '矩阵', '概率', 'world'],
    icon: '3D',
  },
  {
    id: 'world-2d',
    path: '/world-2d',
    name: '2D 数学小镇',
    subject: 'general',
    category: 'world',
    description: '在像素风数学小镇中拜访导师，通过探索与试炼巩固知识。',
    keywords: ['数学小镇', '2D', '像素', '游戏', '导师', 'world 2d'],
    icon: '2D',
  },
  // 微积分：补齐只有题目、还没有交互实验的知识点
  {
    id: 'curvature',
    path: '/curvature',
    name: '曲率与曲率半径',
    topicName: '曲率与曲率半径可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '沿曲线移动观察点，看切线、法线与密切圆如何随曲率变化。',
    keywords: ['曲率', '曲率半径', '密切圆', '曲率中心', '法线', 'curvature'],
    icon: 'κ',
  },
  {
    id: 'fourier-series',
    path: '/fourier-series',
    name: '傅里叶级数',
    topicName: '傅里叶级数可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '逐阶叠加谐波，看方波与锯齿波如何被三角函数逼近。',
    keywords: ['傅里叶', '级数', '傅里叶系数', '方波', '频谱', '帕塞瓦尔', 'fourier'],
    icon: 'Σ~',
  },
  {
    id: 'second-order-ode',
    path: '/second-order-ode',
    name: '二阶常系数线性微分方程',
    topicName: '二阶常系数线性微分方程可视化',
    subject: 'calculus',
    category: 'experiment',
    description: '从特征方程的三种根出发，看通解结构与解曲线族如何变化。',
    keywords: ['二阶微分方程', '特征方程', '常系数', '通解', '特解', '待定系数', 'ode'],
    icon: "y''",
  },
  // 线性代数
  {
    id: 'orthogonality',
    path: '/orthogonality',
    name: '正交化与谱定理',
    topicName: '施密特正交化与谱定理可视化',
    subject: 'linear-algebra',
    category: 'experiment',
    description: '分步演示施密特正交化，并看实对称矩阵的特征向量为何天然正交。',
    keywords: ['正交', '施密特正交化', '内积', '实对称矩阵', '谱定理', '正交对角化', 'orthogonal'],
    icon: '⊥',
  },
  {
    id: 'svd',
    path: '/svd',
    name: '奇异值分解',
    topicName: '奇异值分解（SVD）可视化',
    subject: 'linear-algebra',
    category: 'experiment',
    description: '把矩阵拆成「旋转—缩放—旋转」，看单位圆如何变成椭圆。',
    keywords: ['奇异值', '奇异值分解', 'SVD', '奇异向量', '秩', '条件数', 'Frobenius'],
    icon: 'Σ',
  },
  {
    id: 'diagonalization',
    path: '/diagonalization',
    name: '相似对角化',
    topicName: '相似对角化可视化',
    subject: 'linear-algebra',
    category: 'experiment',
    description: '沿着特征向量方向看矩阵如何被拉成对角形，并判断何时不可对角化。',
    keywords: ['对角化', '相似矩阵', '特征值', '特征向量', '矩阵的幂', 'diagonalization'],
    icon: 'Λ',
  },
  // 概率论与数理统计
  {
    id: 'covariance',
    path: '/covariance',
    name: '协方差与相关系数',
    topicName: '协方差与相关系数可视化',
    subject: 'probability',
    category: 'experiment',
    description: '拖动散点看协方差与相关系数如何变化，区分「不相关」与「独立」。',
    keywords: ['协方差', '相关系数', '方差', '不相关', '独立', 'covariance', 'correlation'],
    icon: 'ρ',
  },
  {
    id: 'confidence-interval',
    path: '/confidence-interval',
    name: '置信区间',
    topicName: '置信区间与覆盖率可视化',
    subject: 'probability',
    category: 'experiment',
    description: '重复抽样画出成百上千个区间，亲眼看到覆盖率如何逼近置信水平。',
    keywords: [
      '置信区间',
      '置信水平',
      '覆盖率',
      '参数估计',
      't 分布',
      '卡方',
      'confidence interval',
    ],
    icon: 'CI',
  },
  {
    id: 'regression-anova',
    path: '/regression-anova',
    name: '回归与方差分析',
    topicName: '回归分析与方差分析可视化',
    subject: 'probability',
    category: 'experiment',
    description: '最小二乘直线与残差分解，再用 F 检验比较三组均值是否真的不同。',
    keywords: ['回归', '最小二乘', '决定系数', '方差分析', 'F 检验', '残差', 'regression', 'anova'],
    icon: 'ŷ',
  },
  {
    id: 'markov-chain',
    path: '/markov-chain',
    name: '马尔可夫链',
    topicName: '马尔可夫链可视化',
    subject: 'probability',
    category: 'experiment',
    description: '在状态转移图上一步步推进，看分布是否收敛到平稳分布。',
    keywords: ['马尔可夫', '转移矩阵', '平稳分布', '吸收态', '暂态', '周期', 'markov'],
    icon: 'Pⁿ',
  },
  {
    id: 'basic-functions',
    path: '/basic-functions',
    name: '函数与初等函数',
    topicName: '函数与初等函数可视化',
    subject: 'foundation',
    category: 'experiment',
    description: '扫描定义域与值域，判定奇偶性、单调性与周期性，再看复合函数如何叠加。',
    keywords: ['函数', '定义域', '值域', '奇偶性', '单调性', '周期性', '复合函数', 'function'],
    icon: 'ƒ',
  },
  {
    id: 'trigonometry',
    path: '/trigonometry',
    name: '三角函数',
    topicName: '三角函数可视化',
    subject: 'foundation',
    category: 'experiment',
    description: '从单位圆走到图像，看振幅、周期与初相如何改变波形，并数值验证恒等式。',
    keywords: ['三角函数', '单位圆', '正弦', '余弦', '正切', '恒等式', '反三角函数', 'trig'],
    icon: 'sin',
  },
  {
    id: 'exp-log',
    path: '/exp-log',
    name: '指数与对数',
    topicName: '指数与对数可视化',
    subject: 'foundation',
    category: 'experiment',
    description: '同图对比指数函数与对数函数，验证它们互为反函数，并逐条核验运算法则。',
    keywords: ['指数函数', '对数函数', '换底公式', '反函数', '运算法则', 'exp', 'log'],
    icon: 'eˣ',
  },
  {
    id: 'sequences',
    path: '/sequences',
    name: '数列',
    topicName: '数列可视化',
    subject: 'foundation',
    category: 'experiment',
    description: '逐项生成等差、等比与递推数列，看通项与前 n 项和如何随 n 变化。',
    keywords: ['数列', '等差数列', '等比数列', '通项', '前 n 项和', '递推', 'sequence'],
    icon: 'aₙ',
  },
]

export const MODULE_ALIASES: Readonly<Record<string, string>> = {
  'epsilon-delta': 'limit',
  riemann: 'integration',
  integral: 'integration',
  lln: 'probability',
  'ai-tutor': 'solver',
  'line-integral': 'vector-field',
  eigenvalue: 'eigenvalues',
  'linear-system': 'linear-systems',
  distribution: 'distributions',
  series: 'taylor',
}

export const MODULE_CATEGORY_LABELS: Readonly<Record<ModuleCategory, string>> = {
  experiment: '交互实验',
  tool: '学习工具',
  world: '数学世界',
}

export function getSubjectById(subjectId: string | undefined): Subject | undefined {
  return SUBJECTS.find((subject) => subject.id === subjectId)
}

export function getModuleById(moduleId: string): LearningModule | undefined {
  return LEARNING_MODULES.find((module) => module.id === moduleId)
}

export function resolveLearningModule(moduleId: string): LearningModule | undefined {
  return getModuleById(MODULE_ALIASES[moduleId] ?? moduleId)
}

export function getModuleByPath(pathname: string): LearningModule | undefined {
  const normalizedPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname
  return LEARNING_MODULES.find((module) => module.path === normalizedPath)
}

export function getModulesForSubject(subjectId: SubjectId): LearningModule[] {
  return LEARNING_MODULES.filter(
    (module) => module.subject === subjectId && module.category === 'experiment'
  )
}
