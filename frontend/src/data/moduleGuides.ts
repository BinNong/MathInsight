/**
 * 每个交互实验的「新手引导」内容。
 *
 * 背景：零基础用户打开实验页时，只看到交互图 + 严格定义，既不知道图上是什么，
 * 也不知道该做什么。这里把每个实验拆成三层，按页面顺序呈现：
 *   1. 通俗引导（先看什么、怎么操作、看到什么算对）—— 页面最上方的新手任务卡
 *   2. 可视化交互 —— 中间的主图与控件
 *   3. 严格定义 —— 右侧说明栏的最后一块
 *
 * 字段说明：
 * - headline：一句话大白话，任务卡标题下的一句话
 * - plainIntro：通俗引导段落，不使用公式
 * - prerequisites：前置知识，鼠标悬停显示它是什么；path 指向可以补前置的模块
 * - tasks：新手引导任务卡里的任务，text 是要做的动作，hint 是「怎么操作 / 看到什么」
 * - readouts：图上元素说明，颜色与图例一致，用来把图像和文字对上
 * - definition：严格定义（文字行 + 公式行），固定放在说明栏最后
 * - controlTips：左侧控件的悬浮提示，键是控件标签里的关键词（子串匹配）
 */

export interface GuidePrerequisite {
  name: string
  tip: string
  /** 可选：可以在哪个模块补上这块前置知识 */
  path?: string
  pathLabel?: string
}

export interface GuideTask {
  id: string
  text: string
  hint: string
}

export interface GuideReadout {
  label: string
  /** 与图例一致的 CSS 颜色；缺省时显示中性色块 */
  color?: string
  meaning: string
}

export interface GuideDefinition {
  title: string
  lines: string[]
  /** KaTeX 公式（display 模式） */
  formulas?: string[]
  note?: string
}

export interface ModuleGuide {
  moduleId: string
  headline: string
  plainIntro: string[]
  prerequisites: GuidePrerequisite[]
  tasks: GuideTask[]
  readouts: GuideReadout[]
  definition?: GuideDefinition
  controlTips: Record<string, string>
}

export const MODULE_GUIDES: Record<string, ModuleGuide> = {
  limit: {
    moduleId: 'limit',
    headline: '极限就是：x 靠得足够近时，f(x) 想跑也跑不出你划的那条带子。',
    plainIntro: [
      '先别看公式。这个实验只想让你亲眼看到一件事：函数在某个点附近会「贴近」哪个数。',
      '图上黄色横带是你允许的误差范围（ε），绿色竖带是 x 允许活动的范围（δ）。目标很简单：让绿色带里的那段曲线始终落在黄色带里。',
      '把 ε 调小，黄色带变窄，绿色带也得跟着变窄——这就是极限的直觉。',
    ],
    prerequisites: [
      {
        name: '函数图像',
        tip: '会看 x-y 平面上的曲线：横轴是自变量 x，纵轴是函数值 f(x)。',
      },
      {
        name: '绝对值与距离',
        tip: '|a − b| 表示 a 与 b 的距离。0 < |x − x₀| < δ 的意思是「x 离 x₀ 不超过 δ，但不等于 x₀」。',
      },
      {
        name: '代入求值',
        tip: '把 x = 2 代入 x² 得到 4。极限关心的是「靠近」而不是「等于」，所以 x₀ 处没有定义也可能有极限。',
      },
    ],
    tasks: [
      {
        id: 'play',
        text: '保持默认函数 x²，点「播放趋近动画」，看菱形点从左右两侧滑向 x₀ = 2。',
        hint: '棕色来自左边，青色来自右边；它们的纵坐标越来越接近 4。',
      },
      {
        id: 'epsilon',
        text: '把 ε 滑块从 0.5 拖到 0.1，观察黄色带变窄、绿色带跟着变窄。',
        hint: '右上角状态条会显示系统重新算出的 δ。',
      },
      {
        id: 'manual-delta',
        text: '直接拖动绿色 δ 带的边界，把 δ 调大到超出黄色带，看看会不会冒出红色 ✗ 反例点。',
        hint: 'δ 太大时，绿色带里会有一段曲线跑出黄色带——这就是「这个 δ 不合格」。',
      },
      {
        id: 'zoom',
        text: '在图上滚动滚轮放大、按住拖动平移，凑近 (2, 4) 看曲线和黄色带的关系。',
        hint: '双击图表可以回到初始视野。',
      },
    ],
    readouts: [
      {
        label: 'f(x)',
        color: '#9c3b2e',
        meaning: '函数曲线。加粗的那一段是落在绿色 δ 带里的部分。',
      },
      {
        label: 'L ± ε',
        color: '#f59e0b',
        meaning: '黄色横带：允许 f(x) 偏离 L 的范围。带子越窄，要求越严。',
      },
      {
        label: 'x₀ ± δ',
        color: '#10b981',
        meaning: '绿色竖带：x 允许离 x₀ 多远。带子越宽，x 的自由度越大。',
      },
      {
        label: '极限点',
        color: '#ef4444',
        meaning: 'x₀ 处的点。空心表示函数在 x₀ 没有定义，但极限照样可以存在。',
      },
      {
        label: '趋近过程',
        color: '#06b6d4',
        meaning: '动画里从两侧走向 x₀ 的点；棕色来自左侧，青色来自右侧。',
      },
    ],
    controlTips: {
      函数: '输入一个含 x 的表达式，例如 x**2、sin(x)/x。** 表示乘方。',
      极限点: 'x 要靠近的那个点。',
      极限值: 'f(x) 会贴近的数。可以让系统自动算，也可以自己填。',
      ε: '允许的误差宽度。越小要求越严，δ 也得跟着变小。',
    },
  },

  derivative: {
    moduleId: 'derivative',
    headline: '导数就是「曲线在某一点有多陡」，用一条直线去贴近它。',
    plainIntro: [
      '把曲线想象成一条山路。导数就是你在某一点脚下那段路的坡度：上坡为正，下坡为负，平地为 0。',
      '红色切线贴着曲线只交于一点，它的斜率就是导数；绿色法线与切线垂直。',
      '「割线逼近」模式里，两个点慢慢并成一个点，割线的斜率就变成了切线的斜率——这正是导数的定义。',
    ],
    prerequisites: [
      { name: '函数图像', tip: '横轴是 x，纵轴是 f(x)；曲线越陡，变化越快。' },
      { name: '直线的斜率', tip: '斜率 = 纵坐标变化量 ÷ 横坐标变化量。斜率越大直线越陡。' },
      {
        name: '极限',
        tip: '导数是「h 趋于 0 时的极限」，所以先理解极限会轻松很多。',
        path: '/limit',
        pathLabel: '去 ε-δ 极限实验',
      },
    ],
    tasks: [
      {
        id: 'tangent',
        text: '在「导数与切线」模式下改变求导点 x₀，看红色切线跟着转。',
        hint: '切线越陡，标题里的 f′(x₀) 越大；f′(x₀) = 0 的地方切线是水平的。',
      },
      {
        id: 'secant',
        text: '切到「割线逼近」模式并点播放，看过两点的割线如何一步步变成切线。',
        hint: '右侧「割线逼近过程」里的斜率数值会越来越稳定。',
      },
      {
        id: 'linear',
        text: '切到「局部线性近似」，打开放大镜，把 x 拉近 x₀，看曲线和红色直线几乎重合。',
        hint: '这就是「以直代曲」：离 x₀ 越近，直线越像曲线。',
      },
      {
        id: 'zoom',
        text: '在图上滚轮缩放、按住拖动平移，确认视图不会再弹回原位。',
        hint: '现在缩放和平移会被保留；双击图表可复位。',
      },
    ],
    readouts: [
      { label: 'f(x)', color: '#9c3b2e', meaning: '原函数曲线。' },
      { label: '切线', color: '#ef4444', meaning: '在 x₀ 处贴着曲线的直线，斜率等于 f′(x₀)。' },
      { label: '法线', color: '#10b981', meaning: '过切点且与切线垂直的直线。' },
      { label: '斜率三角形', color: '#f59e0b', meaning: '用来量斜率的直角三角形：竖边 ÷ 横边。' },
      { label: '切点', color: '#ef4444', meaning: '曲线与切线的公共点 (x₀, f(x₀))。' },
    ],
    controlTips: {
      函数: '输入一个含 x 的表达式，例如 x**2、sin(x)。',
      求导点: '你想看哪一点的切线。',
      模式: '切换四种实验：切线、割线逼近、局部线性近似、高阶导数。',
      放大: '打开后在 x₀ 附近开一个局部放大图，看曲线与直线是否重合。',
    },
  },

  integration: {
    moduleId: 'integration',
    headline: '积分就是：把曲线下的面积切成很多小竖条，再把它们加起来。',
    plainIntro: [
      '面积是长方形最好算。于是把区间切成 n 段，每段用一个小矩形去顶替曲线下的那一块。',
      '矩形越多（n 越大），台阶越细，矩形面积之和就越接近真实面积——这个稳定下来的数就是定积分。',
      '不同方法只是「用矩形哪一点的高度」不同：左端点、右端点、中点，另外还有梯形法和辛普森法。',
    ],
    prerequisites: [
      { name: '函数图像', tip: '曲线下的面积就是积分的几何意义。' },
      { name: '矩形面积', tip: '矩形面积 = 底 × 高。黎曼矩形就是「底是小区间长度，高是函数值」。' },
      { name: '求和符号 Σ', tip: 'Σ 表示把一串数加起来，黎曼和就是 n 个矩形面积相加。' },
      {
        name: '极限',
        tip: 'n → ∞ 时矩形面积之和的极限就是积分。',
        path: '/limit',
        pathLabel: '去 ε-δ 极限实验',
      },
    ],
    tasks: [
      {
        id: 'n',
        text: '保持默认函数，把分区数 n 调大，看矩形从稀疏变密集。',
        hint: '右侧「积分结果」里的近似值会越来越接近真实值。',
      },
      {
        id: 'method',
        text: '切换左端点 / 右端点 / 中点，观察同样 n 下哪种矩形更贴近曲线。',
        hint: '曲线单调时左端点偏小、右端点偏大，中点通常最准。',
      },
      {
        id: 'play',
        text: '点播放动画，看矩形一根根画出来。',
        hint: '灰色是还没画的，红色是已经画出来的。',
      },
      {
        id: 'convergence',
        text: '看「误差收敛分析」：n 翻倍时误差下降得有多快。',
        hint: '梯形法误差大约按 1/n² 下降，辛普森法更快。',
      },
    ],
    readouts: [
      { label: 'f(x)', color: '#9c3b2e', meaning: '被积函数的曲线。' },
      {
        label: '已绘制矩形',
        color: '#ef4444',
        meaning: '已经画出来的黎曼矩形，它们的面积之和就是近似值。',
      },
      { label: '待绘制', color: '#9ca3af', meaning: '动画还没播到的矩形。' },
      { label: '分区边界', color: '#9ca3af', meaning: '把区间切成 n 段的竖线。' },
    ],
    definition: {
      title: '定积分的定义（严格版）',
      lines: [
        '把区间 [a, b] 分成 n 份，第 i 份长度为 Δxᵢ，在每份上任取一点 ξᵢ，作黎曼和：',
        '若当最大分段长度趋于 0 时，这个和趋于同一个数 I（与分法、ξᵢ 的取法都无关），则称 f 在 [a, b] 上可积，I 就是定积分。',
      ],
      formulas: [
        '\\sum_{i=1}^{n} f(\\xi_i)\\,\\Delta x_i \\;\\longrightarrow\\; \\int_a^b f(x)\\,dx',
        "\\int_a^b f(x)\\,dx = F(b) - F(a),\\quad F'(x) = f(x)",
      ],
      note: '第二式是牛顿-莱布尼茨公式：算积分只需要找一个原函数。',
    },
    controlTips: {
      函数: '被积函数，例如 x**2、sin(x)。',
      下限: '积分区间的左端点 a。',
      上限: '积分区间的右端点 b。',
      分区: '把区间切成多少段。越大越精确，也越慢。',
      方法: '用矩形哪一点的高度来近似曲线。',
    },
  },

  taylor: {
    moduleId: 'taylor',
    headline: '泰勒级数就是：用一串多项式一层层去模仿一个复杂函数。',
    plainIntro: [
      'sin x、eˣ 这类函数不好直接算，但多项式好算。泰勒的想法是：在某一点 x₀ 附近，让多项式和原函数「长得一样」——先对齐高度，再对齐斜率，再对齐弯曲程度……',
      '每多一项，多项式就能多贴合原函数一点。阶数越高，贴合的范围通常越大。',
      '但它不是万能的：超出收敛半径之后，多项式会离原函数越来越远。',
    ],
    prerequisites: [
      {
        name: '导数',
        tip: '泰勒系数来自各阶导数在 x₀ 处的值：f(x₀)、f′(x₀)、f″(x₀)…',
        path: '/derivative',
        pathLabel: '去导数与切线实验',
      },
      { name: '阶乘 n!', tip: 'n! = 1×2×…×n，出现在泰勒每一项的分母里。' },
      { name: '多项式', tip: '形如 a₀ + a₁x + a₂x² + … 的函数，计算起来最容易。' },
    ],
    tasks: [
      {
        id: 'order',
        text: '保持 sin(x)，把展开阶数从 1 逐步加到 5，看多项式曲线如何一步步贴近原函数。',
        hint: '1 阶是一条直线，3 阶开始明显弯曲。',
      },
      {
        id: 'x0',
        text: '改变展开点 x₀，观察多项式在哪个区域贴合得最好。',
        hint: '离 x₀ 越远，误差越大。',
      },
      {
        id: 'radius',
        text: '打开「收敛性分析」，看收敛半径：超出它之后多项式会发散。',
        hint: '收敛半径由离 x₀ 最近的奇点决定。',
      },
      {
        id: 'zoom',
        text: '滚轮缩放、拖动平移，凑近 x₀ 看两条曲线几乎重合。',
        hint: '双击图表可复位。',
      },
    ],
    readouts: [
      { label: 'f(x) 原函数', color: '#9c3b2e', meaning: '真实的函数曲线。' },
      { label: '泰勒多项式', meaning: '各阶泰勒多项式，颜色随阶数不同；阶数越高，贴合范围越大。' },
      { label: '实际 |Rₙ(x)|', color: '#f59e0b', meaning: '多项式与原函数的真实差距（余项）。' },
      { label: '|Rₙ(x)| 上界', color: '#ef4444', meaning: '余项的理论上界：真实误差不会超过它。' },
    ],
    definition: {
      title: '泰勒公式（严格版）',
      lines: [
        '若 f 在 x₀ 处有 n 阶导数，则 f 可以写成 n 次泰勒多项式加一个余项：',
        '当余项 Rₙ(x) 在某个区间内随 n → ∞ 而趋于 0 时，f 在该区间内可以展开成幂级数。',
      ],
      formulas: ['f(x)=\\sum_{k=0}^{n}\\frac{f^{(k)}(x_0)}{k!}(x-x_0)^k+R_n(x)'],
      note: 'x₀ = 0 的情形叫麦克劳林公式，例如 eˣ = 1 + x + x²/2! + x³/3! + …。',
    },
    controlTips: {
      函数: '要展开的函数，例如 sin(x)、exp(x)。',
      展开点: '在哪个点附近做近似。离它越近，多项式越准。',
      阶数: '用多少项。阶数越高越精确，但超出收敛半径后会发散。',
    },
  },

  multivariate: {
    moduleId: 'multivariate',
    headline: '多元函数就是「地面每一点有一个高度」，曲面就是这张地形图。',
    plainIntro: [
      '把 z = f(x, y) 想成地形：每个 (x, y) 位置有一个海拔 z。左图是 3D 曲面，右图是等高线（同一高度连成的线）。',
      '梯度是一个箭头，指向「爬升最快」的方向；偏导数就是沿着 x 或 y 方向走一小步时高度的变化率。',
      '切平面是曲面在该点「最像平面」的那一块，用来近似估算附近的高度。',
    ],
    prerequisites: [
      {
        name: '一元函数与导数',
        tip: '偏导数就是把其它变量当常数、只对一个变量求导。',
        path: '/derivative',
        pathLabel: '去导数与切线实验',
      },
      { name: '等高线', tip: '高度相同的点连成的线，就像地图上的等高线；线越密，坡越陡。' },
      { name: '三维坐标系', tip: 'x、y 是水平方向，z 是高度；3D 图可以按住拖动旋转。' },
    ],
    tasks: [
      {
        id: 'rotate',
        text: '保持 x**2 + y**2，在 3D 图上按住拖动旋转视角，看曲面形状。',
        hint: '这是一个碗：中心最低，往外越来越高。',
      },
      {
        id: 'point',
        text: '改变观察点 x、y，看红点（观察点）和蓝色梯度箭头如何移动。',
        hint: '梯度箭头始终指向「上坡最快」的方向。',
      },
      {
        id: 'contour',
        text: '对照右边的等高线图：等高线越密的地方，梯度是不是越大？',
        hint: '密 = 陡 = 梯度大。',
      },
      {
        id: 'function',
        text: '把函数换成 x*y，看等高线从同心圆变成双曲线。',
        hint: '不同函数的地形完全不同。',
      },
    ],
    readouts: [
      { label: '观察点', color: '#ef4444', meaning: '当前考察的点 (x, y, f(x, y))。' },
      {
        label: '梯度方向',
        color: '#3b82f6',
        meaning: '从观察点出发、指向函数增长最快方向的箭头。',
      },
      {
        label: '切平面',
        color: '#ef4444',
        meaning: '曲面在观察点处最接近的平面，用来近似附近的高度。',
      },
      {
        label: '梯度场',
        color: '#ff6b35',
        meaning: '每个点上的梯度箭头，指向该点最陡的上坡方向。',
      },
    ],
    definition: {
      title: '偏导数、梯度与切平面（严格版）',
      lines: [
        'f 在 (x₀, y₀) 处对 x 的偏导数，是只让 x 变化时函数值的变化率：',
        '梯度是偏导数组成的向量，方向为函数增长最快的方向，模长是最大变化率。',
      ],
      formulas: [
        'f_x(x_0,y_0)=\\lim_{h\\to 0}\\frac{f(x_0+h,y_0)-f(x_0,y_0)}{h}',
        '\\nabla f=(f_x,\\,f_y)',
        'z-f(x_0,y_0)=f_x(x_0,y_0)(x-x_0)+f_y(x_0,y_0)(y-y_0)',
      ],
    },
    controlTips: {
      'f(x, y)': '二元函数表达式，例如 x**2 + y**2、x*y。',
      观察点: '你想考察哪个位置的高度、梯度和切平面。',
      范围: '画出多大范围的曲面。',
      等高线: '等高线的条数；条数越多越能看出地形。',
    },
  },

  'vector-field': {
    moduleId: 'vector-field',
    headline: '向量场是「平面上每个点都插着一支箭头」，线积分是「沿一条路把箭头的贡献加起来」。',
    plainIntro: [
      '向量场：每个点都有一支箭头，箭头的方向和长度代表该点的「风」。',
      '线积分：沿着一条路径走，把每一点上「风推你走」的量累加起来。保守场的线积分只跟起点和终点有关，跟走哪条路无关。',
      '格林公式说：绕一圈的线积分，等于圈内部「旋度」的面积分。',
    ],
    prerequisites: [
      { name: '向量与点积', tip: '点积 a·b = |a||b|cosθ，衡量两个向量有多「同向」。' },
      { name: '偏导数', tip: '旋度由偏导数组成：∂Q/∂x − ∂P/∂y。' },
      { name: '曲线的参数化', tip: '把路径写成 (x(t), y(t))，t 从 0 到 1，就能沿线积分。' },
    ],
    tasks: [
      {
        id: 'field',
        text: '在「向量场」模式点「旋转场」预设，看箭头是不是绕着原点转。',
        hint: '旋转场 F = (−y, x)。',
      },
      {
        id: 'line',
        text: '切到「线积分」模式，换不同路径（圆、椭圆、抛物线），比较积分值。',
        hint: '旋转场里绕原点一圈的积分不为 0。',
      },
      {
        id: 'conservative',
        text: '切到「保守场」模式，保持起点终点不变只换路径，看积分值是否不变。',
        hint: '这就是「路径无关」。',
      },
      {
        id: 'green',
        text: '切到「格林公式」模式，对比线积分与面积分两个数值。',
        hint: '两个数应当相等。',
      },
    ],
    readouts: [
      { label: 'F(x, y)', meaning: '向量场的箭头：方向是「风」的方向，长度是「风」的强弱。' },
      { label: '流线', meaning: '从起点出发、顺着箭头方向走出来的轨迹。' },
      { label: '路径 C', color: '#ef4444', meaning: '你要积分的那条路径。' },
      {
        label: '起点 / 终点',
        color: '#ef4444',
        meaning: '路径的起点与终点；保守场的积分只取决于它们。',
      },
    ],
    definition: {
      title: '线积分与格林公式（严格版）',
      lines: [
        '设曲线 C 的参数方程为 r(t) = (x(t), y(t))，t ∈ [a, b]，则：',
        '若 P、Q 在区域 D 及其边界 ∂D 上有连续偏导数，则有格林公式：',
      ],
      formulas: [
        "\\int_C \\mathbf{F}\\cdot d\\mathbf{r}=\\int_a^b\\big[P\\,x'(t)+Q\\,y'(t)\\big]dt",
        '\\oint_{\\partial D}P\\,dx+Q\\,dy=\\iint_D\\left(\\frac{\\partial Q}{\\partial x}-\\frac{\\partial P}{\\partial y}\\right)dx\\,dy',
      ],
      note: '∂Q/∂x − ∂P/∂y 称为二维旋度；它为 0 的场是保守场。',
    },
    controlTips: {
      'P(x, y)': '向量场的第一个分量（x 方向的分量）。',
      'Q(x, y)': '向量场的第二个分量（y 方向的分量）。',
      范围: '画出多大范围的向量场。',
      区域: '格林公式里要积分的区域形状。',
      半径: '区域的大小。',
    },
  },

  'vector-field-3d': {
    moduleId: 'vector-field-3d',
    headline:
      '三维向量场是「空间里每个点一支箭头」；散度量「往外冒还是往里吸」，旋度量「转得多快」。',
    plainIntro: [
      '把二维的箭头搬到三维空间里，就是 3D 向量场。可以拖动旋转视角，从不同方向观察。',
      '散度（div）告诉你这一点像不像「泉眼」（正）或「漏斗」（负）；旋度（curl）告诉你这一点像不像在「打转」。',
      '流线是从某点出发、顺着箭头方向走出来的曲线。',
    ],
    prerequisites: [
      { name: '向量与点积', tip: '向量有方向和长度；点积衡量两个向量有多同向。' },
      { name: '偏导数', tip: '散度和旋度都由偏导数组合而成。' },
      { name: '三维坐标系', tip: 'x、y、z 三个方向；3D 图可以按住拖动旋转视角。' },
    ],
    tasks: [
      {
        id: 'rotate',
        text: '选「绕z轴旋转」预设，拖动旋转视角，看箭头是不是绕 z 轴转。',
        hint: 'F = (−y, x, 0)。',
      },
      {
        id: 'div-curl',
        text: '对比「径向场」和「零场」：读数里的散度、旋度有什么不同。',
        hint: '径向场 F = (x, y, z) 的散度为正，像泉眼一样往外冒。',
      },
      {
        id: 'streamline',
        text: '在「起始点」里加一个点，看流线从那里长出来。',
        hint: '流线始终顺着箭头方向走。',
      },
    ],
    readouts: [
      { label: '向量', meaning: '空间中的箭头：方向是「风」的方向，长度是强弱。' },
      { label: '流线', meaning: '从起始点出发、顺着箭头方向走出来的曲线。' },
      { label: '位置点 / 起点', meaning: '流线的出发点。' },
    ],
    definition: {
      title: '散度与旋度（严格版）',
      lines: ['对向量场 F = (P, Q, R)，散度是标量，旋度是向量：'],
      formulas: [
        '\\operatorname{div}\\mathbf{F}=\\frac{\\partial P}{\\partial x}+\\frac{\\partial Q}{\\partial y}+\\frac{\\partial R}{\\partial z}',
        '\\operatorname{curl}\\mathbf{F}=\\left(\\frac{\\partial R}{\\partial y}-\\frac{\\partial Q}{\\partial z},\\;\\frac{\\partial P}{\\partial z}-\\frac{\\partial R}{\\partial x},\\;\\frac{\\partial Q}{\\partial x}-\\frac{\\partial P}{\\partial y}\\right)',
      ],
    },
    controlTips: {
      'P(x,y,z)': '向量场在 x 方向的分量。',
      'Q(x,y,z)': '向量场在 y 方向的分量。',
      'R(x,y,z)': '向量场在 z 方向的分量。',
      范围: '画出多大范围的空间。',
      分辨率: '箭头的密集程度。越高越细，也越慢。',
      起始点: '流线从哪里出发，格式是 [[x, y, z], ...]。',
      方向: '流线往哪个方向延伸。',
    },
  },

  'surface-integral': {
    moduleId: 'surface-integral',
    headline: '曲面积分（通量）就是「有多少「风」穿过这张曲面」。',
    plainIntro: [
      '把曲面想成一张渔网，风从四面八方吹过来。通量就是「穿过这张网的风量」。',
      '算法：把曲面切成小片，每片上取一个法向量（垂直于曲面的箭头），算「风与法向量的点积」再乘面积，全部加起来。',
      '法向量朝外还是朝内，会让通量差一个负号。',
    ],
    prerequisites: [
      { name: '向量与点积', tip: '风与法向量的点积越大，说明风越是「正对着」穿过去。' },
      { name: '偏导数', tip: '曲面的法向量由偏导数算出。' },
      { name: '曲面的法向量', tip: '垂直于曲面的小箭头，决定「朝哪边算穿出」。' },
    ],
    tasks: [
      {
        id: 'radial',
        text: '选「球面」+「径向场」，看法向量箭头和通量数值。',
        hint: '径向场从球心向外穿出，所以通量为正。',
      },
      {
        id: 'normal',
        text: '切换「法向量方向」，观察通量的符号如何变化。',
        hint: '朝内与朝外只差一个负号。',
      },
      {
        id: 'rotation',
        text: '换成「绕z轴旋转」场，看通量是不是接近 0。',
        hint: '风只是绕着球面转，没有真正穿过去。',
      },
    ],
    readouts: [
      { label: '曲面 S', meaning: '要计算通量的那张曲面。' },
      { label: '法向量 n', meaning: '垂直于曲面的箭头，决定「朝哪边算穿出」。' },
      { label: 'F', meaning: '向量场的箭头：风的方向与强弱。' },
    ],
    definition: {
      title: '曲面积分（通量）的定义',
      lines: [
        '设曲面 S 的单位法向量为 n，则 F 穿过 S 的通量为：',
        '对 z = f(x, y) 形式的曲面，面积元可以写成 dS = √(1 + fₓ² + fᵧ²) dx dy。',
      ],
      formulas: [
        '\\iint_S \\mathbf{F}\\cdot d\\mathbf{S}=\\iint_S \\mathbf{F}\\cdot\\mathbf{n}\\,dS',
      ],
    },
    controlTips: {
      'P(x, y, z)': '向量场在 x 方向的分量。',
      'Q(x, y, z)': '向量场在 y 方向的分量。',
      'R(x, y, z)': '向量场在 z 方向的分量。',
      曲面类型: '要积分的曲面形状：球面、圆柱面、抛物面、圆锥面或平面。',
      法向量方向: '朝外还是朝内，会让通量差一个负号。',
      半径: '曲面的大小。',
    },
  },

  'gauss-theorem': {
    moduleId: 'gauss-theorem',
    headline: '高斯定理说：穿出闭合曲面的总通量，等于曲面内部所有散度的体积分。',
    plainIntro: [
      '把立体想成一个封闭的盒子。穿出盒子的总通量，等于盒子里每个小体积「往外冒」的量加起来。',
      '所以只要算体积里的散度积分，就能得到曲面的通量，反过来也一样——两件事其实是同一件事。',
    ],
    prerequisites: [
      {
        name: '曲面积分（通量）',
        tip: '穿过曲面的「风量」。',
        path: '/surface-integral',
        pathLabel: '去曲面积分实验',
      },
      {
        name: '散度',
        tip: 'div F = ∂P/∂x + ∂Q/∂y + ∂R/∂z，衡量一点「往外冒」的强度。',
        path: '/vector-field-3d',
        pathLabel: '去 3D 向量场实验',
      },
      { name: '三重积分', tip: '把体积里的量按「长×宽×高」累加起来。' },
    ],
    tasks: [
      {
        id: 'compare',
        text: '选「单位球体」+「径向场」，对比「曲面通量」与「散度体积分」两个数值。',
        hint: '两个数应该相等，这就是高斯定理。',
      },
      {
        id: 'constant',
        text: '换成「恒定场」，看通量为什么是 0。',
        hint: '风从一边进、另一边出，净通量为 0。',
      },
      {
        id: 'size',
        text: '改变半径 r，看通量如何随体积变化。',
        hint: '体积越大，内部「冒出来」的总量越多。',
      },
    ],
    readouts: [
      { label: '闭合曲面 S', meaning: '包围立体的外表面。' },
      { label: '外法向量', meaning: '垂直于表面并指向外部的箭头。' },
    ],
    definition: {
      title: '高斯散度定理',
      lines: ['设 Ω 是空间中有界闭区域，∂Ω 是它的外表面，F 在 Ω 上有连续偏导数，则：'],
      formulas: [
        '\\oiint_{\\partial\\Omega}\\mathbf{F}\\cdot d\\mathbf{S}=\\iiint_{\\Omega}\\operatorname{div}\\mathbf{F}\\,dV',
      ],
      note: '物理意义：流出闭合曲面的通量，等于内部所有「源」的总量。',
    },
    controlTips: {
      'P(x, y, z)': '向量场在 x 方向的分量。',
      'Q(x, y, z)': '向量场在 y 方向的分量。',
      'R(x, y, z)': '向量场在 z 方向的分量。',
      立体类型: '要验证的立体：球体、立方体或圆柱体。',
      半径: '立体的大小。',
      半边长: '立方体边长的一半。',
      高度: '圆柱体的高度。',
    },
  },

  'direction-field': {
    moduleId: 'direction-field',
    headline: '方向场就是「在每个点画一小段斜线，告诉你解曲线该往哪走」。',
    plainIntro: [
      '微分方程 y′ = f(x, y) 只告诉你「在每个点，曲线该有多陡」。把所有点的小斜线都画出来，就得到方向场。',
      '从某个初始点出发，顺着斜线一路连下去，就得到一条解曲线；不同的起点得到不同的解。',
      '这就是「给定起点和每一步的方向，路自然就走出来了」。',
    ],
    prerequisites: [
      {
        name: '导数（斜率）',
        tip: 'y′ 就是曲线在该点的斜率。',
        path: '/derivative',
        pathLabel: '去导数与切线实验',
      },
      { name: '函数图像', tip: '解曲线画在 x-y 平面上。' },
      { name: '欧拉法', tip: '用「当前斜率 × 步长」一步一步往前走，是最朴素的数值解法。' },
    ],
    tasks: [
      {
        id: 'field',
        text: '保持默认方程，看方向场的小斜线：哪些地方的斜线是水平的？',
        hint: '水平线连起来就是解的「平衡位置」，曲线在那里既不升也不降。',
      },
      {
        id: 'ic',
        text: '改初值点的坐标，看解曲线如何从那里长出来。',
        hint: '同一个方程、不同起点，解可以完全不同。',
      },
      {
        id: 'preset',
        text: '切换预设方程（指数增长、衰减、抛物线族、非线性），观察解曲线形状。',
        hint: 'y′ = y 的解是指数函数，y′ = −y 的解是衰减的指数函数。',
      },
      {
        id: 'density',
        text: '调方向场密度，看密一点是否更容易顺着走。',
        hint: '密度越高，方向场越像一张「路网」。',
      },
    ],
    readouts: [
      {
        label: '方向场小线段',
        color: '#787878',
        meaning: '每个点上的斜率方向：线段越陡，曲线在那里上升越快。',
      },
      { label: '解曲线', color: '#9c3b2e', meaning: '从初值出发、顺着方向场走出来的曲线。' },
      { label: '初值', color: '#9c3b2e', meaning: '解曲线的起点 (x₀, y₀)。' },
    ],
    definition: {
      title: '一阶常微分方程初值问题',
      lines: [
        '初值问题写成 y′ = f(x, y)，y(x₀) = y₀。',
        '若 f 在区域内连续且对 y 满足利普希茨条件，则解在 x₀ 附近存在且唯一。',
      ],
      formulas: ['y_{n+1}=y_n+h\\,f(x_n,y_n)'],
      note: '最后一式是欧拉法：步长 h 越小，越接近真实解。',
    },
    controlTips: {
      'y′ = f(x, y)': '微分方程右端：给定 x 和 y，返回该点的斜率。',
      密度: '方向场画多密。越高越细，也越慢。',
      初值: '解曲线从哪里出发。',
    },
  },

  matrix: {
    moduleId: 'matrix',
    headline: '矩阵就是「对整个平面做一次统一的拉伸、旋转、剪切」。',
    plainIntro: [
      '别把矩阵只当成数字表格。2×2 矩阵其实是在说：原来的 x 方向（e₁）被送到哪，y 方向（e₂）被送到哪。',
      '图上绿色是变换前的单位圆，红色是变换后的图形。圆变成椭圆，说明各个方向被拉伸的程度不同。',
      '行列式是「面积缩放倍数」：det = 2 表示面积变 2 倍，det = 0 表示整个平面被压成一条线。',
    ],
    prerequisites: [
      { name: '向量与坐标', tip: '向量用 (x, y) 表示，有方向和长度。' },
      {
        name: '线性组合',
        tip: 'a·e₁ + b·e₂：把两个基向量按系数加起来，平面上的任何向量都能这样表示。',
      },
      { name: '行列式', tip: 'det 衡量面积（或体积）的缩放倍数；det = 0 说明被压扁了。' },
    ],
    tasks: [
      {
        id: 'entries',
        text: '保持单位矩阵 [[1, 0], [0, 1]]，逐个改四个数字，看网格和单位圆怎么变。',
        hint: '第一列决定 e₁ 的去向，第二列决定 e₂ 的去向。',
      },
      {
        id: 'presets',
        text: '试「旋转」预设，再试「剪切」预设，观察网格线是否仍然平行等距。',
        hint: '线性变换不会把直线变弯，也不会把平行线变成不平行。',
      },
      {
        id: 'det0',
        text: '把行列式调成 0，看整个平面被压成一条线。',
        hint: '这时矩阵不可逆，信息被压没了。',
      },
      {
        id: 'eigen',
        text: '看「特征值与特征向量」面板：哪些方向变换后方向没有变？',
        hint: '那些方向就是特征向量。',
      },
    ],
    readouts: [
      { label: '原始单位圆', color: '#10b981', meaning: '变换前的单位圆，面积为 1。' },
      { label: '变换后', color: '#ef4444', meaning: '变换后的图形；它的面积等于 |det A|。' },
      { label: 'e₁ →', color: '#3b82f6', meaning: '原来的 (1, 0) 被送到的新位置。' },
      { label: 'e₂ →', color: '#8a6d3b', meaning: '原来的 (0, 1) 被送到的新位置。' },
    ],
    definition: {
      title: '线性变换与矩阵（严格版）',
      lines: [
        '矩阵 A 把向量 (x, y) 映到 (ax + by, cx + dy)。',
        'det A 表示面积缩放倍数；det A = 0 时变换把平面压成一条线或一个点。',
      ],
      formulas: ['A=\\begin{pmatrix}a&b\\\\c&d\\end{pmatrix},\\quad \\det A=ad-bc'],
    },
    controlTips: {
      矩阵: '四个数字：第一列是 e₁ 的新位置，第二列是 e₂ 的新位置。',
      预设: '常用的变换：旋转、缩放、剪切、反射。',
      行列式: '面积缩放倍数。0 表示平面被压扁。',
    },
  },

  eigenvalues: {
    moduleId: 'eigenvalues',
    headline: '特征向量是「被矩阵变换后方向不变的那些向量」，特征值是它们被拉长的倍数。',
    plainIntro: [
      '大多数向量被矩阵变换后方向会变。但少数「特殊方向」变换后还指着原来的方向，只是变长或变短——这些就是特征向量。',
      '变长的倍数就是特征值：λ = 2 表示被拉长 2 倍，λ = −1 表示方向反过来。',
      '把矩阵看成对空间的变形，特征向量就是「变形的主轴」。',
    ],
    prerequisites: [
      {
        name: '矩阵变换',
        tip: '矩阵是对空间的统一拉伸、旋转、剪切。',
        path: '/matrix',
        pathLabel: '去矩阵变换实验',
      },
      { name: '行列式', tip: '特征值由解 det(A − λI) = 0 得到。' },
      { name: '一元二次方程', tip: '2×2 矩阵的特征方程是二次方程，特征值就是它的两个根。' },
    ],
    tasks: [
      {
        id: 'compare',
        text: '保持默认矩阵，看蓝色箭头 v 和红色箭头 Av 的方向是否一致。',
        hint: '方向一致（或正好相反）时，v 就是特征向量。',
      },
      {
        id: 'find',
        text: '调整「你的向量 v」，找到让 v 与 Av 共线的方向。',
        hint: '共线时读数里的 λ 就是对应的特征值。',
      },
      {
        id: 'change',
        text: '改变矩阵元素，观察特征值和特征向量如何变化。',
        hint: '对称矩阵的特征向量互相垂直。',
      },
    ],
    readouts: [
      {
        label: '变换后的单位圆',
        color: '#9c3b2e',
        meaning: '单位圆在矩阵变换后的样子（通常是椭圆）。',
      },
      { label: '你的向量 v', color: '#2563eb', meaning: '可以自由调整的向量。' },
      {
        label: 'Av',
        color: '#dc2626',
        meaning: 'v 被矩阵变换后的结果；它与 v 共线时，v 就是特征向量。',
      },
    ],
    definition: {
      title: '特征值与特征向量（严格版）',
      lines: [
        '设 A 是 n 阶方阵。若存在数 λ 与非零向量 v 使 Av = λv，则 λ 是 A 的特征值，v 是对应的特征向量。',
        '特征值由特征方程 det(A − λI) = 0 解出；特征向量由 (A − λI)v = 0 的非零解给出。',
      ],
      formulas: ['A\\mathbf{v}=\\lambda\\mathbf{v},\\quad \\det(A-\\lambda I)=0'],
      note: '特征值之积等于 det A，特征值之和等于矩阵的迹 tr A。',
    },
    controlTips: {
      矩阵: '要分析的 2×2 矩阵。',
      向量: '你可以调整的向量 v；让它与 Av 共线就找到了特征向量。',
      特征值: '矩阵把特征向量拉长的倍数。',
    },
  },

  probability: {
    moduleId: 'probability',
    headline: '大数定律说：抛得够多，正面出现的比例就会贴住真实概率。',
    plainIntro: [
      '抛一次硬币，结果是随机的；但抛一万次，正面出现的比例会非常接近 0.5。',
      '图上横轴是抛的次数，纵轴是累计的正面比例。曲线一开始上下乱跳，越往后越平，最后贴着期望值那条线。',
      '这就是「频率稳定于概率」——随机不等于没有规律。',
    ],
    prerequisites: [
      { name: '频率', tip: '频率 = 出现的次数 ÷ 总次数。次数少时波动大，次数多时趋于稳定。' },
      { name: '期望', tip: '期望是长期平均的结果，比如公平硬币正面的期望比例是 0.5。' },
      { name: '函数图像', tip: '横轴是试验次数，纵轴是累计比例。' },
    ],
    tasks: [
      {
        id: 'run',
        text: '保持 p = 0.5，点开始，看样本均值曲线如何收敛到 0.5。',
        hint: '样本数量越大，曲线后半段越平。',
      },
      {
        id: 'p',
        text: '把正面概率 p 改成 0.3，看曲线最终贴住哪条线。',
        hint: '它会贴住 0.3，而不是 0.5。',
      },
      {
        id: 'size',
        text: '把样本数量调大，观察曲线后半段几乎不再抖动。',
        hint: '这就是大数定律：次数够多，频率贴住概率。',
      },
    ],
    readouts: [
      { label: '样本均值', color: '#3b82f6', meaning: '累计的正面比例（随试验次数变化）。' },
      { label: '期望值', color: '#ef4444', meaning: '理论上的长期平均值；样本均值会向它靠拢。' },
      { label: '频率', color: '#10b981', meaning: '单个结果出现的频率（直方图）。' },
      { label: '理论概率', color: '#ef4444', meaning: '单个结果的理论概率。' },
    ],
    definition: {
      title: '辛钦大数定律',
      lines: [
        '设 X₁, X₂, … 独立同分布，期望 E[X₁] = μ 有限，样本均值为 X̄ₙ = (X₁ + … + Xₙ)/n，则：',
      ],
      formulas: ['\\lim_{n\\to\\infty}P\\big(|\\bar{X}_n-\\mu|<\\varepsilon\\big)=1'],
      note: '也就是说：样本均值依概率收敛于期望。',
    },
    controlTips: {
      正面概率: '正面出现的概率 p。长期来看正面比例会贴住它。',
      最小值: '掷骰子时的最小点数。',
      最大值: '掷骰子时的最大点数。',
      样本数量: '一共做多少次试验。越大越接近理论值。',
      动画速度: '每两次试验之间的间隔（毫秒）。',
    },
  },

  clt: {
    moduleId: 'clt',
    headline: '中心极限定理说：不管原来的分布长什么样，样本均值的分布都会越来越像正态分布。',
    plainIntro: [
      '每次从总体里抽 n 个数、算一个平均，把这些平均数攒起来画成直方图。',
      '不管总体是均匀的、偏斜的还是只有 0/1，n 变大后，这个直方图都会变成钟形（正态分布）。',
      '这就是为什么正态分布在统计里到处出现。',
    ],
    prerequisites: [
      { name: '期望与方差', tip: '期望是长期平均，方差衡量波动大小。' },
      {
        name: '大数定律',
        tip: '样本量越大，样本均值越稳定。',
        path: '/probability',
        pathLabel: '去大数定律实验',
      },
      { name: '正态分布', tip: '钟形曲线，关于均值对称，两侧对称衰减。' },
    ],
    tasks: [
      {
        id: 'n',
        text: '保持默认设置，把样本量 n 从小调大，看直方图如何从「原分布的样子」变成钟形。',
        hint: 'n = 1 时直方图就是原分布本身。',
      },
      {
        id: 'population',
        text: '切换不同的总体分布（均匀、指数、二项……），重复上一步。',
        hint: '原分布越偏斜，需要的 n 越大。',
      },
      {
        id: 'fit',
        text: '对照红色理论正态曲线，看直方图与它的贴合程度。',
        hint: 'n 越大，贴合越好。',
      },
    ],
    readouts: [
      {
        label: '样本均值分布',
        color: '#93c5fd',
        meaning: '很多次抽样得到的「样本均值」的直方图。',
      },
      { label: '理论正态近似', color: '#ef4444', meaning: '按中心极限定理画出的正态曲线。' },
    ],
    definition: {
      title: '中心极限定理（Lindeberg–Lévy）',
      lines: [
        '设 X₁, X₂, … 独立同分布，E[X] = μ，Var(X) = σ² > 0，则标准化后的样本均值依分布收敛于标准正态分布：',
      ],
      formulas: ['\\frac{\\bar{X}_n-\\mu}{\\sigma/\\sqrt{n}}\\;\\xrightarrow{d}\\;N(0,1)'],
      note: 'σ/√n 叫标准误：样本量越大，样本均值越稳定。',
    },
    controlTips: {
      总体分布: '抽样的来源分布，可以是均匀、指数、二项等。',
      样本量: '每次抽多少个数再求平均。越大越接近正态。',
      抽样次数: '一共抽多少组样本，画出多少个样本均值。',
    },
  },

  distributions: {
    moduleId: 'distributions',
    headline: '概率分布就是「把每个结果出现的可能性画成一张图」。',
    plainIntro: [
      '不同的随机现象有不同的「形状」：抛硬币是二项分布，单位时间接到几个电话是泊松分布，测量误差是正态分布，等待时间是指数分布。',
      '图上蓝色是实际抽样画出来的直方图，红色是理论上的分布曲线。样本越多，蓝色越贴红色。',
      '改参数（n、p、λ、μ、σ）就能看到形状怎么变。',
    ],
    prerequisites: [
      { name: '概率', tip: '每个结果出现的可能性，取值在 0 到 1 之间。' },
      { name: '期望与方差', tip: '期望是分布的中心，方差衡量分布有多分散。' },
      { name: '直方图', tip: '把数据按区间分箱、画成柱子，高度表示频率。' },
    ],
    tasks: [
      {
        id: 'switch',
        text: '切换二项 / 泊松 / 正态 / 指数分布，先看默认参数下的形状。',
        hint: '二项和泊松是离散的（柱子），正态和指数是连续的（曲线）。',
      },
      {
        id: 'params',
        text: '改变参数（如正态的 μ 和 σ），看曲线如何平移、变胖或变瘦。',
        hint: 'μ 决定中心，σ 决定胖瘦。',
      },
      {
        id: 'samples',
        text: '把样本量调大，看蓝色直方图越来越贴近红色理论曲线。',
        hint: '这就是「频率稳定于概率」。',
      },
    ],
    readouts: [
      { label: '样本直方图', color: '#3b82f6', meaning: '实际抽样结果的频率分布。' },
      { label: '理论分布', color: '#ef4444', meaning: '按公式算出的理论概率（密度）曲线。' },
    ],
    definition: {
      title: '常见分布（严格版）',
      lines: [
        '二项分布 B(n, p)：n 次独立试验中成功 k 次的概率。',
        '泊松分布 P(λ)：单位时间内发生 k 次的概率，期望与方差都等于 λ。',
        '正态分布 N(μ, σ²)：密度是钟形曲线，μ 是中心，σ 是标准差。',
        '指数分布 Exp(λ)：等待时间的分布，期望为 1/λ。',
      ],
      formulas: [
        'P(X=k)=\\binom{n}{k}p^{k}(1-p)^{n-k}',
        'P(X=k)=\\frac{e^{-\\lambda}\\lambda^{k}}{k!}',
        'f(x)=\\frac{1}{\\sigma\\sqrt{2\\pi}}e^{-\\frac{(x-\\mu)^2}{2\\sigma^2}}',
      ],
    },
    controlTips: {
      分布: '选择要观察的概率分布。',
      样本量: '抽样多少个数据来画直方图。越大越贴近理论曲线。',
      参数: '分布的形状参数，如 n、p、λ、μ、σ。',
    },
  },

  'hypothesis-test': {
    moduleId: 'hypothesis-test',
    headline: '假设检验就是：先假设「没有效果」，再看数据是不是离谱到不像巧合。',
    plainIntro: [
      '先立一个「无罪推定」：原假设 H₀ 认为没有差别（或者参数等于某个值）。',
      '然后看样本数据：在 H₀ 为真的前提下，出现这么极端结果的概率有多大？这个概率就是 p 值。',
      'p 值很小（小于显著性水平 α，比如 0.05），说明「如果是巧合就太离谱了」，于是拒绝 H₀。',
    ],
    prerequisites: [
      {
        name: '正态分布',
        tip: '抽样分布通常近似正态。',
        path: '/clt',
        pathLabel: '去中心极限定理实验',
      },
      { name: '样本均值与标准误', tip: '标准误 = σ/√n，衡量样本均值的波动。' },
      { name: '概率', tip: 'p 值是一个概率，取值在 0 到 1 之间。' },
    ],
    tasks: [
      {
        id: 'locate',
        text: '保持默认设置，看 H₀ 下的抽样分布（钟形）和你的样本均值落在哪里。',
        hint: '落得越靠边，p 值越小。',
      },
      {
        id: 'vary',
        text: '改变样本量或标准差，观察 p 值如何变化。',
        hint: '样本量越大，同样的偏差越「显著」。',
      },
      {
        id: 'read',
        text: '看「如何解读 p 值」面板，确认结论与 α 的关系。',
        hint: 'p ≤ α 才拒绝 H₀。',
      },
    ],
    readouts: [
      {
        label: 'H₀ 下的抽样分布',
        color: '#2f5d62',
        meaning: '如果 H₀ 为真，样本均值应该长成的分布。',
      },
      { label: '样本均值', color: '#8a6d3b', meaning: '这一次抽到的样本均值。' },
      { label: '拒绝域', color: '#ef4444', meaning: '样本均值落在这里就拒绝 H₀。' },
    ],
    definition: {
      title: '假设检验的基本步骤',
      lines: [
        '1. 提出原假设 H₀ 与备择假设 H₁；',
        '2. 选定显著性水平 α（常用 0.05）；',
        '3. 计算检验统计量与 p 值；',
        '4. 若 p ≤ α 则拒绝 H₀，否则不拒绝 H₀。',
      ],
      note: 'p 值不是「H₀ 为真的概率」，而是「H₀ 为真时出现当前或更极端数据的概率」。',
    },
    controlTips: {
      样本量: '抽多少个数据。样本量越大，越容易检出差别。',
      标准差: '总体的波动大小。波动越大，越难显著。',
      显著性: '显著性水平 α，常取 0.05。',
      样本均值: '这次抽到的样本均值，落在抽样分布的哪里决定 p 值。',
    },
  },
}

/** 取某个模块的新手引导；moduleId 缺省或不存在时返回 undefined */
export function getModuleGuide(moduleId: string | undefined | null): ModuleGuide | undefined {
  if (!moduleId) return undefined
  return MODULE_GUIDES[moduleId]
}

/**
 * 在控件标签里找悬浮提示。
 *
 * 控件标签写法在各页面不完全一致（「ε 值」「ε」「正面概率 p」），所以用关键词子串匹配，
 * 多个关键词命中时取最长的那个，避免「函数」误伤「函数 f(x)」。
 */
export function findControlTip(
  tips: Record<string, string> | undefined,
  label: string
): string | undefined {
  if (!tips || !label) return undefined
  const normalized = label.replace(/\s+/g, ' ').trim()
  if (!normalized) return undefined
  let bestKey: string | undefined
  for (const key of Object.keys(tips)) {
    if (normalized.includes(key) && (!bestKey || key.length > bestKey.length)) {
      bestKey = key
    }
  }
  return bestKey ? tips[bestKey] : undefined
}
