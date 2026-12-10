"""
高等数学知识图谱服务

将课程概念建模为节点，将前置知识关系建模为边，支持：
- 获取完整图谱
- 查询单个概念的详情、前置与后继
- 计算从基础到目标概念的学习路径
- 推荐关联可视化模块
"""
from collections import deque
from typing import Any


class KnowledgeGraphService:
    """知识图谱服务"""

    SUBJECTS = {
        "foundation": {"name": "预备知识", "color": "#6b7280"},
        "calculus": {"name": "微积分", "color": "#059669"},
        "linear-algebra": {"name": "线性代数", "color": "#7c3aed"},
        "probability": {"name": "概率统计", "color": "#d97706"},
    }

    CONCEPTS: list[dict[str, Any]] = [
        # 预备知识
        {
            "id": "functions",
            "name": "函数与初等函数",
            "subject": "foundation",
            "group": "基础",
            "description": "函数概念、定义域、值域、单调性、奇偶性，以及幂函数、指数函数、对数函数、三角函数等基本初等函数。",
            "difficulty": 1,
            "tags": ["函数", "初等函数"],
            "route": "/basic-functions",
            "formula": r"y = f(x)",
        },
        {
            "id": "trigonometry",
            "name": "三角函数",
            "subject": "foundation",
            "group": "基础",
            "description": "正弦、余弦、正切等三角函数的定义、图像、恒等式与反三角函数。",
            "difficulty": 1,
            "tags": ["三角函数", "反三角函数"],
            "route": "/trigonometry",
            "formula": r"\sin^2 x + \cos^2 x = 1",
        },
        {
            "id": "exponential-log",
            "name": "指数与对数",
            "subject": "foundation",
            "group": "基础",
            "description": "指数函数与对数函数的性质、运算法则及图像特征。",
            "difficulty": 1,
            "tags": ["指数", "对数"],
            "route": "/exp-log",
            "formula": r"a^{\log_a x} = x",
        },
        {
            "id": "sequences",
            "name": "数列",
            "subject": "foundation",
            "group": "基础",
            "description": "数列的通项、前 n 项和、等差数列与等比数列。",
            "difficulty": 1,
            "tags": ["数列", "通项"],
            "route": "/sequences",
            "formula": r"a_n = a_1 + (n-1)d",
        },
        # 微积分 - 极限与连续
        {
            "id": "limit-sequence",
            "name": "数列极限",
            "subject": "calculus",
            "group": "极限与连续",
            "description": "数列极限的直观理解、ε-N 定义与基本性质。",
            "difficulty": 2,
            "tags": ["极限", "数列"],
            "route": "/sequence-limit",
            "formula": r"\lim_{n\to\infty} a_n = A",
        },
        {
            "id": "limit-function",
            "name": "函数极限",
            "subject": "calculus",
            "group": "极限与连续",
            "description": "函数在一点或无穷远处的极限，左右极限与极限存在条件。",
            "difficulty": 2,
            "tags": ["极限", "函数"],
            "route": "/limit",
            "formula": r"\lim_{x\to x_0} f(x) = A",
        },
        {
            "id": "epsilon-delta",
            "name": "ε-δ 极限定义",
            "subject": "calculus",
            "group": "极限与连续",
            "description": "用 ε-δ 语言严格描述函数极限，是分析学的逻辑基础。",
            "difficulty": 3,
            "tags": ["极限", "严格定义"],
            "route": "/limit",
            "formula": r"\forall \varepsilon>0, \exists \delta>0, 0<|x-x_0|<\delta \Rightarrow |f(x)-A|<\varepsilon",
        },
        {
            "id": "continuity",
            "name": "连续性与间断点",
            "subject": "calculus",
            "group": "极限与连续",
            "description": "函数在一点连续的定义、闭区间连续函数性质、间断点分类。",
            "difficulty": 2,
            "tags": ["连续", "间断点"],
            "route": "/limit",
            "formula": r"\lim_{x\to x_0} f(x) = f(x_0)",
        },
        # 微积分 - 微分学
        {
            "id": "derivative-definition",
            "name": "导数定义",
            "subject": "calculus",
            "group": "微分学",
            "description": "导数作为函数变化率与切线斜率的几何意义，以及导数的极限定义。",
            "difficulty": 2,
            "tags": ["导数", "切线"],
            "route": "/derivative",
            "formula": r"f'(x_0)=\lim_{h\to 0}\frac{f(x_0+h)-f(x_0)}{h}",
        },
        {
            "id": "derivative-rules",
            "name": "求导法则",
            "subject": "calculus",
            "group": "微分学",
            "description": "和差积商法则、链式法则、反函数与隐函数求导、参数方程求导。",
            "difficulty": 2,
            "tags": ["导数", "链式法则"],
            "route": "/derivative",
            "formula": r"(uv)' = u'v + uv'",
        },
        {
            "id": "higher-derivatives",
            "name": "高阶导数",
            "subject": "calculus",
            "group": "微分学",
            "description": "二阶及以上导数，物理意义（加速度、曲率）与常用高阶导数公式。",
            "difficulty": 3,
            "tags": ["导数", "高阶导数"],
            "route": "/derivative",
            "formula": r"f^{(n)}(x) = \frac{d^n f}{dx^n}",
        },
        {
            "id": "differential",
            "name": "微分",
            "subject": "calculus",
            "group": "微分学",
            "description": "函数微分的概念，微分与增量的关系，一阶微分形式不变性。",
            "difficulty": 2,
            "tags": ["微分", "线性逼近"],
            "route": "/derivative",
            "formula": r"dy = f'(x)\,dx",
        },
        {
            "id": "mean-value-theorem",
            "name": "中值定理",
            "subject": "calculus",
            "group": "微分学",
            "description": "罗尔定理、拉格朗日中值定理、柯西中值定理及其应用。",
            "difficulty": 3,
            "tags": ["中值定理", "拉格朗日"],
            "route": "/derivative",
            "formula": r"\exists \xi\in(a,b), f'(\xi)=\frac{f(b)-f(a)}{b-a}",
        },
        {
            "id": "lhopital",
            "name": "洛必达法则",
            "subject": "calculus",
            "group": "微分学",
            "description": "利用导数求解 0/0 与 ∞/∞ 型未定式极限的方法与注意事项。",
            "difficulty": 3,
            "tags": ["极限", "洛必达"],
            "route": "/derivative",
            "formula": r"\lim_{x\to a}\frac{f(x)}{g(x)} = \lim_{x\to a}\frac{f'(x)}{g'(x)}",
        },
        {
            "id": "taylor",
            "name": "泰勒公式",
            "subject": "calculus",
            "group": "微分学",
            "description": "用多项式局部逼近光滑函数，余项分析与泰勒级数展开。",
            "difficulty": 3,
            "tags": ["泰勒", "逼近"],
            "route": "/taylor",
            "formula": r"f(x)=\sum_{n=0}^{N}\frac{f^{(n)}(x_0)}{n!}(x-x_0)^n + R_N(x)",
        },
        {
            "id": "function-analysis",
            "name": "函数性态",
            "subject": "calculus",
            "group": "微分学",
            "description": "利用导数研究单调性、极值、凹凸性与拐点、渐近线。",
            "difficulty": 3,
            "tags": ["函数图像", "极值"],
            "route": "/derivative",
            "formula": r"f''(x)>0 \Rightarrow \text{下凸}",
        },
        # 微积分 - 积分学
        {
            "id": "indefinite-integral",
            "name": "不定积分",
            "subject": "calculus",
            "group": "积分学",
            "description": "原函数与不定积分的概念、基本积分表、换元积分与分部积分。",
            "difficulty": 2,
            "tags": ["积分", "原函数"],
            "route": "/integration",
            "formula": r"\int f(x)\,dx = F(x) + C",
        },
        {
            "id": "definite-integral",
            "name": "定积分",
            "subject": "calculus",
            "group": "积分学",
            "description": "定积分的定义、几何意义与基本性质，变上限积分。",
            "difficulty": 2,
            "tags": ["积分", "面积"],
            "route": "/integration",
            "formula": r"\int_a^b f(x)\,dx = \lim_{\lambda\to 0}\sum f(\xi_i)\Delta x_i",
        },
        {
            "id": "fundamental-theorem",
            "name": "微积分基本定理",
            "subject": "calculus",
            "group": "积分学",
            "description": "连接微分与积分的核心定理，揭示原函数与定积分的关系。",
            "difficulty": 3,
            "tags": ["积分", "基本定理"],
            "route": "/integration",
            "formula": r"\frac{d}{dx}\int_a^x f(t)\,dt = f(x)",
        },
        {
            "id": "integration-techniques",
            "name": "积分技巧",
            "subject": "calculus",
            "group": "积分学",
            "description": "三角换元、根式换元、分部积分、有理函数积分等常用技巧。",
            "difficulty": 3,
            "tags": ["积分", "换元"],
            "route": "/integration",
            "formula": r"\int u\,dv = uv - \int v\,du",
        },
        {
            "id": "improper-integral",
            "name": "反常积分",
            "subject": "calculus",
            "group": "积分学",
            "description": "无穷区间积分与无界函数积分，收敛性判别。",
            "difficulty": 4,
            "tags": ["积分", "反常积分"],
            "route": "/integration",
            "formula": r"\int_a^{+\infty} f(x)\,dx = \lim_{b\to+\infty}\int_a^b f(x)\,dx",
        },
        {
            "id": "numerical-integration",
            "name": "数值积分",
            "subject": "calculus",
            "group": "积分学",
            "description": "矩形法、梯形法、辛普森法等数值求积方法及误差分析。",
            "difficulty": 3,
            "tags": ["积分", "数值方法"],
            "route": "/integration",
            "formula": r"\int_a^b f(x)\,dx \approx \frac{b-a}{2n}\left[f(a)+2\sum f(x_i)+f(b)\right]",
        },
        {
            "id": "riemann-sum",
            "name": "黎曼和",
            "subject": "calculus",
            "group": "积分学",
            "description": "用矩形面积和逼近曲边梯形面积，直观理解定积分定义。",
            "difficulty": 2,
            "tags": ["积分", "黎曼和"],
            "route": "/integration",
            "formula": r"S_n = \sum_{i=1}^n f(x_i^*)\Delta x",
        },
        # 微积分 - 级数
        {
            "id": "series",
            "name": "数项级数",
            "subject": "calculus",
            "group": "级数",
            "description": "无穷级数的收敛与发散，正项级数、交错级数与常见审敛法。",
            "difficulty": 3,
            "tags": ["级数", "收敛"],
            "route": "/taylor",
            "formula": r"\sum_{n=1}^{\infty} a_n = \lim_{N\to\infty} S_N",
        },
        {
            "id": "power-series",
            "name": "幂级数",
            "subject": "calculus",
            "group": "级数",
            "description": "幂级数的收敛半径、和函数与逐项运算，泰勒级数特例。",
            "difficulty": 4,
            "tags": ["级数", "幂级数"],
            "route": "/taylor",
            "formula": r"\sum_{n=0}^{\infty} a_n (x-x_0)^n",
        },
        # 微积分 - 多元函数
        {
            "id": "multivariate-function",
            "name": "多元函数",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "多元函数的概念、定义域、等高线、曲面与向量值函数。",
            "difficulty": 2,
            "tags": ["多元函数", "曲面"],
            "route": "/multivariate",
            "formula": r"z = f(x,y)",
        },
        {
            "id": "partial-derivative",
            "name": "偏导数",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "多元函数对某一自变量的变化率，几何意义与计算。",
            "difficulty": 2,
            "tags": ["偏导数", "多元函数"],
            "route": "/multivariate",
            "formula": r"\frac{\partial f}{\partial x} = \lim_{h\to 0}\frac{f(x+h,y)-f(x,y)}{h}",
        },
        {
            "id": "total-differential",
            "name": "全微分",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "多元函数增量的线性主部，可微、偏导与连续的关系。",
            "difficulty": 3,
            "tags": ["全微分", "可微"],
            "route": "/multivariate",
            "formula": r"dz = \frac{\partial z}{\partial x}dx + \frac{\partial z}{\partial y}dy",
        },
        {
            "id": "multiple-integral",
            "name": "重积分",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "二重积分与三重积分的定义、计算与坐标变换。",
            "difficulty": 3,
            "tags": ["重积分", "二重积分"],
            "route": "/multivariate",
            "formula": r"\iint_D f(x,y)\,dxdy",
        },
        {
            "id": "line-integral",
            "name": "曲线积分",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "第一类与第二类曲线积分，物理意义与计算方法。",
            "difficulty": 3,
            "tags": ["曲线积分", "向量场"],
            "route": "/vector-field",
            "formula": r"\int_C \mathbf{F}\cdot d\mathbf{r}",
        },
        {
            "id": "surface-integral",
            "name": "曲面积分",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "第一类与第二类曲面积分，通量与方向。",
            "difficulty": 4,
            "tags": ["曲面积分", "通量"],
            "route": "/surface-integral",
            "formula": r"\iint_S \mathbf{F}\cdot d\mathbf{S}",
        },
        {
            "id": "green-theorem",
            "name": "格林公式",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "平面区域二重积分与边界曲线积分之间的联系。",
            "difficulty": 4,
            "tags": ["格林公式", "曲线积分"],
            "route": "/vector-field",
            "formula": r"\oint_L P\,dx+Q\,dy = \iint_D\left(\frac{\partial Q}{\partial x}-\frac{\partial P}{\partial y}\right)dxdy",
        },
        {
            "id": "gauss-theorem",
            "name": "高斯散度定理",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "空间区域三重积分与边界曲面积分之间的联系（通量与散度）。",
            "difficulty": 4,
            "tags": ["高斯定理", "散度"],
            "route": "/gauss-theorem",
            "formula": r"\iiint_V (\nabla\cdot\mathbf{F})\,dV = \iint_S \mathbf{F}\cdot d\mathbf{S}",
        },
        {
            "id": "stokes-theorem",
            "name": "斯托克斯公式",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "曲面积分与边界曲线积分之间的联系（环量与旋度）。",
            "difficulty": 4,
            "tags": ["斯托克斯", "旋度"],
            "route": "/vector-field-3d",
            "formula": r"\oint_L \mathbf{F}\cdot d\mathbf{r} = \iint_S (\nabla\times\mathbf{F})\cdot d\mathbf{S}",
        },
        # 线性代数
        {
            "id": "vectors",
            "name": "向量",
            "subject": "linear-algebra",
            "group": "基础",
            "description": "向量的线性运算、内积、外积、线性相关与线性无关。",
            "difficulty": 1,
            "tags": ["向量", "线性相关"],
            "route": "/matrix",
            "formula": r"\mathbf{a}\cdot\mathbf{b} = |\mathbf{a}||\mathbf{b}|\cos\theta",
        },
        {
            "id": "matrices",
            "name": "矩阵",
            "subject": "linear-algebra",
            "group": "基础",
            "description": "矩阵的运算、逆矩阵、秩与初等变换。",
            "difficulty": 2,
            "tags": ["矩阵", "逆矩阵"],
            "route": "/matrix",
            "formula": r"(AB)^{-1} = B^{-1}A^{-1}",
        },
        {
            "id": "determinants",
            "name": "行列式",
            "subject": "linear-algebra",
            "group": "基础",
            "description": "行列式的定义、性质、计算方法与几何意义。",
            "difficulty": 2,
            "tags": ["行列式", "几何意义"],
            "route": "/matrix",
            "formula": r"\det(A) = \prod_i \lambda_i",
        },
        {
            "id": "linear-systems",
            "name": "线性方程组",
            "subject": "linear-algebra",
            "group": "基础",
            "description": "高斯消元、解的结构、齐次与非齐次方程组。",
            "difficulty": 2,
            "tags": ["线性方程组", "高斯消元"],
            "route": "/linear-systems",
            "formula": r"A\mathbf{x} = \mathbf{b}",
        },
        {
            "id": "vector-spaces",
            "name": "向量空间",
            "subject": "linear-algebra",
            "group": "进阶",
            "description": "向量空间、子空间、基、维数与坐标变换。",
            "difficulty": 3,
            "tags": ["向量空间", "基"],
            "route": "/matrix",
            "formula": r"\dim(V) = \text{基中向量个数}",
        },
        {
            "id": "eigenvalues",
            "name": "特征值与特征向量",
            "subject": "linear-algebra",
            "group": "进阶",
            "description": "矩阵特征值、特征向量的定义、计算与对角化应用。",
            "difficulty": 3,
            "tags": ["特征值", "特征向量"],
            "route": "/matrix",
            "formula": r"A\mathbf{v} = \lambda\mathbf{v}",
        },
        {
            "id": "quadratic-forms",
            "name": "二次型",
            "subject": "linear-algebra",
            "group": "进阶",
            "description": "二次型的矩阵表示、标准形、正定性判别。",
            "difficulty": 4,
            "tags": ["二次型", "正定性"],
            "route": "/matrix",
            "formula": r"Q(\mathbf{x}) = \mathbf{x}^T A \mathbf{x}",
        },
        # 概率统计
        {
            "id": "probability-basics",
            "name": "概率基础",
            "subject": "probability",
            "group": "基础",
            "description": "随机事件、概率公理化定义、条件概率、独立性、贝叶斯公式。",
            "difficulty": 1,
            "tags": ["概率", "条件概率"],
            "route": "/probability",
            "formula": r"P(A|B) = \frac{P(AB)}{P(B)}",
        },
        {
            "id": "random-variables",
            "name": "随机变量",
            "subject": "probability",
            "group": "基础",
            "description": "离散型与连续型随机变量、分布律、分布函数与密度函数。",
            "difficulty": 2,
            "tags": ["随机变量", "分布函数"],
            "route": "/distributions",
            "formula": r"F(x) = P(X \le x)",
        },
        {
            "id": "distributions",
            "name": "常见概率分布",
            "subject": "probability",
            "group": "基础",
            "description": "二项、泊松、正态、指数、均匀等常见分布及其性质。",
            "difficulty": 2,
            "tags": ["分布", "正态分布"],
            "route": "/distributions",
            "formula": r"X \sim N(\mu, \sigma^2)",
        },
        {
            "id": "expectation-variance",
            "name": "期望与方差",
            "subject": "probability",
            "group": "数字特征",
            "description": "数学期望、方差、协方差、相关系数及其性质。",
            "difficulty": 2,
            "tags": ["期望", "方差"],
            "route": "/probability",
            "formula": r"E[X] = \int_{-\infty}^{+\infty} x f(x)\,dx",
        },
        {
            "id": "law-of-large-numbers",
            "name": "大数定律",
            "subject": "probability",
            "group": "极限定理",
            "description": "样本均值依概率收敛到期望值，蒙特卡洛模拟的理论基础。",
            "difficulty": 3,
            "tags": ["大数定律", "收敛"],
            "route": "/probability",
            "formula": r"\frac{1}{n}\sum_{i=1}^n X_i \xrightarrow{P} E[X]",
        },
        {
            "id": "central-limit-theorem",
            "name": "中心极限定理",
            "subject": "probability",
            "group": "极限定理",
            "description": "独立同分布随机变量和的标准化渐近服从正态分布。",
            "difficulty": 3,
            "tags": ["中心极限定理", "正态逼近"],
            "route": "/clt",
            "formula": r"\frac{\sum X_i - n\mu}{\sqrt{n}\sigma} \xrightarrow{d} N(0,1)",
        },
        {
            "id": "parameter-estimation",
            "name": "参数估计",
            "subject": "probability",
            "group": "统计推断",
            "description": "矩估计、最大似然估计、估计量的无偏性与有效性。",
            "difficulty": 3,
            "tags": ["参数估计", "最大似然"],
            "route": "/distributions",
            "formula": r"\hat{\theta} = \arg\max_\theta L(\theta; x_1,\dots,x_n)",
        },
        # 微分方程
        {
            "id": "ode-basics",
            "name": "微分方程基础",
            "subject": "calculus",
            "group": "微分方程",
            "description": "微分方程的阶、解与通解的概念，一阶方程 dy/dx = f(x,y) 的几何意义。",
            "difficulty": 3,
            "tags": ["微分方程", "ODE", "通解"],
            "route": "/direction-field",
            "formula": r"\frac{dy}{dx} = f(x, y)",
        },
        {
            "id": "direction-field",
            "name": "方向场与解曲线",
            "subject": "calculus",
            "group": "微分方程",
            "description": "用方向场表示每一点的斜率，从初值出发积分得到解曲线，理解解的存在与唯一性。",
            "difficulty": 3,
            "tags": ["方向场", "解曲线", "初值问题"],
            "route": "/direction-field",
            "formula": r"y(x) = y_0 + \int_{x_0}^{x} f(t, y(t))\,dt",
        },
        # 特征值
        {
            "id": "eigenvectors",
            "name": "特征值与特征向量",
            "subject": "linear-algebra",
            "group": "谱理论",
            "description": "满足 Av = λv 的特殊方向与伸缩倍数，特征多项式、行列式和迹的关系。",
            "difficulty": 3,
            "tags": ["特征值", "特征向量", "对角化"],
            "route": "/eigenvalues",
            "formula": r"Av = \lambda v,\quad \det(A - \lambda I) = 0",
        },
        # 假设检验
        {
            "id": "hypothesis-testing",
            "name": "假设检验",
            "subject": "probability",
            "group": "统计推断",
            "description": "原假设与备择假设、检验统计量、p 值与显著性水平，单样本均值 z/t 检验。",
            "difficulty": 3,
            "tags": ["假设检验", "p 值", "显著性", "拒绝域"],
            "route": "/hypothesis-test",
            "formula": r"p = P(|T| \geq |t_{\text{obs}}| \mid H_0)",
        },
        # 已有可视化、此前未登记的知识点
        {
            "id": "important-limits",
            "name": "重要极限",
            "subject": "calculus",
            "group": "极限与连续",
            "description": "sin x / x 与 (1-cos x)/x² 两个常用极限，以及利用它们求极限的方法。",
            "difficulty": 2,
            "tags": ["极限", "重要极限", "sin x / x"],
            "route": "/limit",
            "formula": r"\lim_{x\to 0}\frac{\sin x}{x}=1",
        },
        {
            "id": "infinitesimals",
            "name": "无穷小与无穷大",
            "subject": "calculus",
            "group": "极限与连续",
            "description": "无穷小的比较与阶、无穷大与无界的关系，以及用等价无穷小替换求极限。",
            "difficulty": 2,
            "tags": ["极限", "无穷小", "无穷大", "等价替换"],
            "route": "/limit",
            "formula": r"\lim f(x)=0",
        },
        {
            "id": "discontinuity-types",
            "name": "间断点分类",
            "subject": "calculus",
            "group": "极限与连续",
            "description": "可去间断点、跳跃间断点、无穷间断点与震荡间断点的判别。",
            "difficulty": 2,
            "tags": ["连续", "间断点", "可去间断", "跳跃间断"],
            "route": "/limit",
            "formula": r"\lim_{x\to x_0}f(x)\neq f(x_0)",
        },
        {
            "id": "gradient",
            "name": "梯度与方向导数",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "梯度指向函数增长最快的方向，方向导数给出沿任意方向的变化率。",
            "difficulty": 3,
            "tags": ["梯度", "方向导数", "多元函数"],
            "route": "/multivariate",
            "formula": r"\nabla f=\left(\frac{\partial f}{\partial x},\frac{\partial f}{\partial y}\right)",
        },
        {
            "id": "gradient-descent",
            "name": "梯度下降",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "沿负梯度方向迭代求极小值，步长、鞍点与收敛速度的影响。",
            "difficulty": 3,
            "tags": ["梯度下降", "最优化", "极值"],
            "route": "/multivariate",
            "formula": r"\mathbf{x}_{k+1}=\mathbf{x}_k-\alpha\nabla f(\mathbf{x}_k)",
        },
        {
            "id": "conservative-field",
            "name": "保守场与势函数",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "保守场的判别、势函数的求法，以及保守场下线积分的计算。",
            "difficulty": 3,
            "tags": ["保守场", "势函数", "向量场"],
            "route": "/vector-field",
            "formula": r"\mathbf{F}=\nabla\varphi",
        },
        {
            "id": "path-independence",
            "name": "路径无关性",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "线积分只与起点终点有关、与路径无关的充要条件，以及沿闭曲线的积分为零。",
            "difficulty": 3,
            "tags": ["路径无关", "线积分", "闭曲线"],
            "route": "/vector-field",
            "formula": r"\oint_C \mathbf{F}\cdot d\mathbf{r}=0",
        },
        {
            "id": "determinant-geometry",
            "name": "行列式的几何意义",
            "subject": "linear-algebra",
            "group": "基础",
            "description": "行列式的绝对值是线性变换对面积或体积的缩放倍数，符号表示定向是否翻转。",
            "difficulty": 2,
            "tags": ["行列式", "面积", "体积", "几何意义"],
            "route": "/matrix",
            "formula": r"|\det A|=\text{面积缩放倍数}",
        },
        {
            "id": "monte-carlo",
            "name": "蒙特卡洛方法",
            "subject": "probability",
            "group": "基础",
            "description": "用大量随机试验的频率或样本均值估计概率与期望，误差随样本量按 1/√n 下降。",
            "difficulty": 2,
            "tags": ["蒙特卡洛", "随机模拟", "样本均值"],
            "route": "/probability",
            "formula": r"\hat{p}=\frac{1}{n}\sum_{i=1}^{n}X_i",
        },
        # ---- 补充：微积分 ----
        {
            "id": "integral-applications",
            "name": "定积分的应用",
            "subject": "calculus",
            "group": "积分学",
            "description": "用定积分计算平面图形面积、旋转体体积、弧长、变力做功与平均值等几何与物理量。",
            "difficulty": 2,
            "tags": ["定积分", "面积", "体积", "弧长"],
            "route": "/integral-applications",
            "formula": r"A=\int_a^b f(x)\,dx",
        },
        {
            "id": "curvature",
            "name": "曲率与曲率半径",
            "subject": "calculus",
            "group": "微分学",
            "description": "曲率刻画曲线在某点处的弯曲程度，由一阶与二阶导数决定；曲率半径是曲率的倒数。",
            "difficulty": 3,
            "tags": ["曲率", "曲率半径", "二阶导数"],
            "route": "/curvature",
            "formula": r"\kappa=\frac{|y''|}{\left(1+y'^2\right)^{3/2}}",
        },
        {
            "id": "extrema-multivariate",
            "name": "多元函数极值与条件极值",
            "subject": "calculus",
            "group": "多元微积分",
            "description": "驻点由梯度为零给出，再用海森矩阵判定极大、极小或鞍点；约束极值用拉格朗日乘数法。",
            "difficulty": 3,
            "tags": ["极值", "鞍点", "拉格朗日乘数法"],
            "route": "/multivariate",
            "formula": r"\nabla f=\lambda\nabla g",
        },
        {
            "id": "fourier-series",
            "name": "傅里叶级数",
            "subject": "calculus",
            "group": "级数",
            "description": "把周期函数展开成三角函数项级数；系数由一个周期上的积分给出，展开在间断点处收敛到左右极限的均值。",
            "difficulty": 3,
            "tags": ["傅里叶", "三角级数", "周期函数"],
            "route": "/fourier-series",
            "formula": r"f(x)=\frac{a_0}{2}+\sum_{n=1}^{\infty}\left(a_n\cos nx+b_n\sin nx\right)",
        },
        {
            "id": "separable-ode",
            "name": "可分离变量与一阶线性方程",
            "subject": "calculus",
            "group": "微分方程",
            "description": "可分离变量方程先分离再积分；一阶线性方程用积分因子法化为全微分形式求解。",
            "difficulty": 2,
            "tags": ["分离变量", "一阶线性", "积分因子"],
            "route": "/direction-field",
            "formula": r"y'+P(x)y=Q(x)",
        },
        {
            "id": "second-order-ode",
            "name": "二阶常系数线性微分方程",
            "subject": "calculus",
            "group": "微分方程",
            "description": "由特征方程的根写出通解：实根、复根与重根对应不同的解形式；非齐次项用待定系数法。",
            "difficulty": 3,
            "tags": ["二阶方程", "特征方程", "待定系数法"],
            "route": "/second-order-ode",
            "formula": r"y''+py'+qy=0",
        },
        # ---- 补充：线性代数 ----
        {
            "id": "matrix-rank",
            "name": "矩阵的秩",
            "subject": "linear-algebra",
            "group": "基础",
            "description": "秩是矩阵中极大线性无关行（列）向量的个数，等于非零子式的最高阶数，决定方程组解的结构。",
            "difficulty": 2,
            "tags": ["秩", "行变换", "解的判定"],
            "route": "/linear-systems",
            "formula": r"\operatorname{rank}(A)=r",
        },
        {
            "id": "linear-dependence",
            "name": "线性相关与线性无关",
            "subject": "linear-algebra",
            "group": "基础",
            "description": "若存在不全为零的系数使向量组的线性组合为零，则线性相关；否则线性无关。",
            "difficulty": 2,
            "tags": ["线性相关", "线性无关", "向量组"],
            "route": "/linear-systems",
            "formula": r"c_1\alpha_1+\cdots+c_m\alpha_m=0",
        },
        {
            "id": "linear-transformation",
            "name": "线性变换",
            "subject": "linear-algebra",
            "group": "基础",
            "description": "保持线性组合的映射称为线性变换；选定基后它与一个矩阵一一对应，矩阵乘法就是变换的复合。",
            "difficulty": 2,
            "tags": ["线性变换", "矩阵表示", "复合"],
            "route": "/matrix",
            "formula": r"T(\alpha+\beta)=T\alpha+T\beta",
        },
        {
            "id": "basis-dimension",
            "name": "基与维数",
            "subject": "linear-algebra",
            "group": "进阶",
            "description": "向量空间的基是极大线性无关组，基所含向量个数就是维数；同一空间不同基之间由可逆矩阵联系。",
            "difficulty": 2,
            "tags": ["基", "维数", "坐标"],
            "route": "/linear-systems",
            "formula": r"\dim V=n",
        },
        {
            "id": "orthogonality",
            "name": "正交性与施密特正交化",
            "subject": "linear-algebra",
            "group": "进阶",
            "description": "内积为零即正交；施密特正交化把线性无关组化为标准正交组，正交矩阵保持长度与夹角。",
            "difficulty": 3,
            "tags": ["正交", "施密特正交化", "标准正交基"],
            "route": "/orthogonality",
            "formula": r"\langle\alpha,\beta\rangle=0",
        },
        {
            "id": "characteristic-polynomial",
            "name": "特征多项式",
            "subject": "linear-algebra",
            "group": "谱理论",
            "description": "特征多项式 det(A−λI) 的根就是特征值；它的常数项与系数给出行列式与迹。",
            "difficulty": 2,
            "tags": ["特征多项式", "特征方程", "迹"],
            "route": "/eigenvalues",
            "formula": r"f(\lambda)=\det(A-\lambda I)",
        },
        {
            "id": "diagonalization",
            "name": "相似对角化",
            "subject": "linear-algebra",
            "group": "谱理论",
            "description": "当矩阵有 n 个线性无关特征向量时可相似于对角矩阵；此时高次幂与矩阵函数都容易计算。",
            "difficulty": 3,
            "tags": ["对角化", "相似", "矩阵幂"],
            "route": "/diagonalization",
            "formula": r"P^{-1}AP=\Lambda",
        },
        {
            "id": "symmetric-matrix",
            "name": "实对称矩阵与谱定理",
            "subject": "linear-algebra",
            "group": "谱理论",
            "description": "实对称矩阵的特征值全为实数，且存在正交矩阵把它对角化；二次型因此可以正交化为标准形。",
            "difficulty": 3,
            "tags": ["实对称矩阵", "谱定理", "正交对角化"],
            "route": "/orthogonality",
            "formula": r"A=Q\Lambda Q^{T}",
        },
        {
            "id": "svd",
            "name": "奇异值分解",
            "subject": "linear-algebra",
            "group": "谱理论",
            "description": "任意矩阵都可分解为两个正交矩阵与一个对角矩阵之积；奇异值是 AᵀA 特征值的平方根。",
            "difficulty": 3,
            "tags": ["奇异值", "SVD", "低秩近似"],
            "route": "/svd",
            "formula": r"A=U\Sigma V^{T}",
        },
        # ---- 补充：概率统计 ----
        {
            "id": "conditional-probability",
            "name": "条件概率与乘法公式",
            "subject": "probability",
            "group": "基础",
            "description": "在已知事件 B 发生的条件下事件 A 的概率；乘法公式把联合概率拆成条件概率与边缘概率之积。",
            "difficulty": 2,
            "tags": ["条件概率", "乘法公式", "全概率公式"],
            "route": "/bayes",
            "formula": r"P(A\mid B)=\frac{P(AB)}{P(B)}",
        },
        {
            "id": "bayes",
            "name": "贝叶斯公式",
            "subject": "probability",
            "group": "基础",
            "description": "由先验概率与似然反推后验概率；全概率公式负责把各条路径的概率加总。",
            "difficulty": 2,
            "tags": ["贝叶斯", "先验", "后验", "似然"],
            "route": "/bayes",
            "formula": r"P(A_i\mid B)=\frac{P(A_i)P(B\mid A_i)}{\sum_j P(A_j)P(B\mid A_j)}",
        },
        {
            "id": "independence",
            "name": "事件的独立性",
            "subject": "probability",
            "group": "基础",
            "description": "若 P(AB)=P(A)P(B) 则两事件独立；独立与互斥不同，互斥事件在概率非零时一定不独立。",
            "difficulty": 2,
            "tags": ["独立性", "互斥", "联合概率"],
            "route": "/bayes",
            "formula": r"P(AB)=P(A)P(B)",
        },
        {
            "id": "covariance-correlation",
            "name": "协方差与相关系数",
            "subject": "probability",
            "group": "数字特征",
            "description": "协方差刻画两个随机变量偏离各自均值的同步程度；相关系数把它标准化到 [−1, 1]。",
            "difficulty": 2,
            "tags": ["协方差", "相关系数", "不相关"],
            "route": "/covariance",
            "formula": r"\rho_{XY}=\frac{\operatorname{Cov}(X,Y)}{\sqrt{D(X)D(Y)}}",
        },
        {
            "id": "sampling-distribution",
            "name": "抽样分布",
            "subject": "probability",
            "group": "统计推断",
            "description": "样本均值、样本方差等统计量本身是随机变量，它们的分布（正态、t、χ²、F）是统计推断的出发点。",
            "difficulty": 3,
            "tags": ["抽样分布", "t 分布", "卡方分布", "F 分布"],
            "route": "/hypothesis-test",
            "formula": r"T=\frac{\bar X-\mu}{S/\sqrt{n}}\sim t(n-1)",
        },
        {
            "id": "confidence-interval",
            "name": "置信区间",
            "subject": "probability",
            "group": "统计推断",
            "description": "用样本构造一个随机区间，使其以给定置信水平覆盖未知参数；置信水平是区间的覆盖率而不是参数的概率。",
            "difficulty": 3,
            "tags": ["置信区间", "置信水平", "区间估计"],
            "route": "/confidence-interval",
            "formula": r"\bar X\pm t_{\alpha/2}\frac{S}{\sqrt{n}}",
        },
        {
            "id": "regression",
            "name": "回归分析",
            "subject": "probability",
            "group": "统计推断",
            "description": "用最小二乘法拟合变量之间的线性关系，并检验回归系数是否显著不为零。",
            "difficulty": 3,
            "tags": ["回归", "最小二乘", "决定系数"],
            "route": "/regression-anova",
            "formula": r"\hat y=\hat a+\hat b x",
        },
        {
            "id": "anova",
            "name": "方差分析",
            "subject": "probability",
            "group": "统计推断",
            "description": "把总变异分解为组间与组内两部分，用 F 统计量判断多个总体均值是否有显著差异。",
            "difficulty": 3,
            "tags": ["方差分析", "F 统计量", "组间组内"],
            "route": "/regression-anova",
            "formula": r"F=\frac{MS_B}{MS_E}",
        },
        {
            "id": "markov-chain",
            "name": "马尔可夫链",
            "subject": "probability",
            "group": "随机过程",
            "description": "未来状态只依赖当前状态的随机过程；转移概率矩阵的幂给出多步转移概率与平稳分布。",
            "difficulty": 3,
            "tags": ["马尔可夫链", "转移矩阵", "平稳分布"],
            "route": "/markov-chain",
            "formula": r"P(X_{n+1}=j\mid X_n=i)=p_{ij}",
        },
    ]

    PREREQUISITES: list[dict[str, Any]] = [
        # 基础 -> 极限
        {"source": "functions", "target": "limit-function", "reason": "函数图像是理解极限的直观基础", "strength": 3},
        {"source": "sequences", "target": "limit-sequence", "reason": "数列极限是数列概念的延伸", "strength": 3},
        {"source": "limit-function", "target": "limit-sequence", "reason": "数列可看作定义域离散化的函数", "strength": 1},
        # 极限 -> 严格定义 / 连续
        {"source": "limit-function", "target": "epsilon-delta", "reason": "ε-δ 语言是函数极限的严格化表述", "strength": 3},
        {"source": "limit-function", "target": "continuity", "reason": "连续性由极限等于函数值定义", "strength": 3},
        # 极限 -> 导数
        {"source": "limit-function", "target": "derivative-definition", "reason": "导数本质是一种特殊极限", "strength": 3},
        {"source": "functions", "target": "derivative-definition", "reason": "需要熟悉函数值随自变量变化的关系", "strength": 2},
        # 导数 -> 微分学各主题
        {"source": "derivative-definition", "target": "derivative-rules", "reason": "求导法则是导数定义的实用化推广", "strength": 3},
        {"source": "derivative-rules", "target": "higher-derivatives", "reason": "高阶导数需要熟练掌握一阶求导", "strength": 3},
        {"source": "derivative-definition", "target": "differential", "reason": "微分是导数概念的线性化表述", "strength": 3},
        {"source": "derivative-rules", "target": "mean-value-theorem", "reason": "中值定理的证明依赖导数与连续性", "strength": 2},
        {"source": "derivative-rules", "target": "lhopital", "reason": "洛必达法则直接基于导数计算极限", "strength": 3},
        {"source": "derivative-rules", "target": "taylor", "reason": "泰勒公式需要多次求导构造多项式逼近", "strength": 3},
        {"source": "derivative-rules", "target": "function-analysis", "reason": "函数性态通过导数符号判断", "strength": 3},
        {"source": "continuity", "target": "function-analysis", "reason": "作图分析需要函数连续不间断", "strength": 1},
        # 导数 -> 积分
        {"source": "derivative-definition", "target": "indefinite-integral", "reason": "不定积分是求导的逆运算", "strength": 3},
        {"source": "limit-function", "target": "definite-integral", "reason": "定积分定义依赖求和极限", "strength": 3},
        {"source": "indefinite-integral", "target": "definite-integral", "reason": "定积分计算常借助原函数", "strength": 2},
        {"source": "definite-integral", "target": "fundamental-theorem", "reason": "微积分基本定理揭示变上限积分与原函数关系", "strength": 3},
        {"source": "indefinite-integral", "target": "integration-techniques", "reason": "积分技巧建立在原函数求法之上", "strength": 3},
        {"source": "definite-integral", "target": "integration-techniques", "reason": "定积分同样需要换元与分部技巧", "strength": 2},
        {"source": "definite-integral", "target": "improper-integral", "reason": "反常积分是定积分在无穷或无界情形的推广", "strength": 3},
        {"source": "definite-integral", "target": "numerical-integration", "reason": "数值积分用离散和逼近定积分", "strength": 3},
        {"source": "definite-integral", "target": "riemann-sum", "reason": "黎曼和是定积分定义的直观表达", "strength": 3},
        # 数列/极限 -> 级数
        {"source": "sequences", "target": "series", "reason": "级数是数列部分和的极限", "strength": 3},
        {"source": "limit-function", "target": "series", "reason": "级数收敛性判断需要极限工具", "strength": 2},
        {"source": "series", "target": "power-series", "reason": "幂级数是函数项级数的重要特例", "strength": 3},
        {"source": "taylor", "target": "power-series", "reason": "泰勒级数是幂级数在光滑函数上的应用", "strength": 2},
        # 函数/极限 -> 多元函数
        {"source": "functions", "target": "multivariate-function", "reason": "多元函数是一元函数的自然推广", "strength": 2},
        {"source": "limit-function", "target": "multivariate-function", "reason": "多元函数极限需要考虑多方向趋近", "strength": 2},
        {"source": "vectors", "target": "multivariate-function", "reason": "多元微积分中常用向量与梯度描述变化", "strength": 1},
        {"source": "multivariate-function", "target": "partial-derivative", "reason": "偏导数是固定其他变量后的一元导数", "strength": 3},
        {"source": "partial-derivative", "target": "total-differential", "reason": "全微分综合各偏导数信息", "strength": 3},
        {"source": "partial-derivative", "target": "multiple-integral", "reason": "重积分计算常化累次积分，需偏导与单变量积分", "strength": 2},
        {"source": "definite-integral", "target": "multiple-integral", "reason": "重积分通过累次定积分计算", "strength": 3},
        {"source": "partial-derivative", "target": "line-integral", "reason": "曲线积分常与向量场的偏导数相关", "strength": 2},
        {"source": "partial-derivative", "target": "surface-integral", "reason": "曲面积分计算涉及曲面参数求导", "strength": 2},
        {"source": "line-integral", "target": "green-theorem", "reason": "格林公式联系平面曲线积分与二重积分", "strength": 3},
        {"source": "surface-integral", "target": "gauss-theorem", "reason": "高斯公式联系曲面积分与三重积分", "strength": 3},
        {"source": "line-integral", "target": "stokes-theorem", "reason": "斯托克斯公式联系曲线积分与曲面积分", "strength": 3},
        {"source": "surface-integral", "target": "stokes-theorem", "reason": "斯托克斯公式需要曲面积分作为右侧", "strength": 3},
        # 线性代数内部
        {"source": "vectors", "target": "matrices", "reason": "矩阵可看作向量的排列，矩阵运算基于向量运算", "strength": 2},
        {"source": "matrices", "target": "determinants", "reason": "行列式是方阵的数值特征", "strength": 3},
        {"source": "matrices", "target": "linear-systems", "reason": "线性方程组可用矩阵紧凑表示", "strength": 3},
        {"source": "vectors", "target": "vector-spaces", "reason": "向量空间是向量的抽象化", "strength": 3},
        {"source": "linear-systems", "target": "vector-spaces", "reason": "解空间是向量空间的典型例子", "strength": 2},
        {"source": "vector-spaces", "target": "eigenvalues", "reason": "特征值理论在抽象向量空间中展开", "strength": 3},
        {"source": "eigenvalues", "target": "quadratic-forms", "reason": "二次型标准化依赖特征值与正交变换", "strength": 3},
        # 概率统计内部
        {"source": "probability-basics", "target": "random-variables", "reason": "随机变量将事件数量化", "strength": 3},
        {"source": "random-variables", "target": "distributions", "reason": "分布描述随机变量的概率规律", "strength": 3},
        {"source": "distributions", "target": "expectation-variance", "reason": "期望方差由分布计算得到", "strength": 3},
        {"source": "expectation-variance", "target": "law-of-large-numbers", "reason": "大数定律描述样本均值与期望的收敛", "strength": 3},
        {"source": "random-variables", "target": "central-limit-theorem", "reason": "中心极限定理研究随机变量和的分布", "strength": 2},
        {"source": "law-of-large-numbers", "target": "central-limit-theorem", "reason": "二者都是大量独立随机变量和的极限行为", "strength": 1},
        {"source": "distributions", "target": "parameter-estimation", "reason": "参数估计需要假设总体分布形式", "strength": 2},
        # 新增主线：微分方程、谱理论、假设检验
        {"source": "derivative-definition", "target": "ode-basics", "reason": "微分方程是关于未知函数导数的方程", "strength": 3},
        {"source": "indefinite-integral", "target": "ode-basics", "reason": "求解可分离变量方程需要积分", "strength": 2},
        {"source": "ode-basics", "target": "direction-field", "reason": "方向场是一阶 ODE 的几何解法", "strength": 3},
        {"source": "matrices", "target": "eigenvectors", "reason": "特征值是矩阵变换的不变量", "strength": 3},
        {"source": "determinants", "target": "eigenvectors", "reason": "特征值由特征方程 det(A-λI)=0 给出", "strength": 3},
        {"source": "parameter-estimation", "target": "hypothesis-testing", "reason": "假设检验与参数估计同属统计推断", "strength": 2},
        {"source": "central-limit-theorem", "target": "hypothesis-testing", "reason": "大样本检验统计量近似正态依赖中心极限定理", "strength": 3},
        # 已有可视化、此前未登记的知识点
        {"source": "limit-function", "target": "important-limits", "reason": "重要极限是函数极限的典型例子", "strength": 3},
        {"source": "limit-function", "target": "infinitesimals", "reason": "无穷小与无穷大由极限定义", "strength": 2},
        {"source": "continuity", "target": "discontinuity-types", "reason": "间断点按连续性条件被破坏的方式分类", "strength": 3},
        {"source": "partial-derivative", "target": "gradient", "reason": "梯度由各偏导数分量组成", "strength": 3},
        {"source": "gradient", "target": "gradient-descent", "reason": "梯度下降沿负梯度方向迭代", "strength": 2},
        {"source": "line-integral", "target": "conservative-field", "reason": "保守场是线积分可简化的那类向量场", "strength": 3},
        {"source": "conservative-field", "target": "path-independence", "reason": "保守场与路径无关互为充要条件", "strength": 3},
        {"source": "determinants", "target": "determinant-geometry", "reason": "几何意义解释了行列式的数值与符号", "strength": 3},
        {"source": "probability-basics", "target": "monte-carlo", "reason": "蒙特卡洛用随机试验的频率估计概率", "strength": 2},
        {"source": "law-of-large-numbers", "target": "monte-carlo", "reason": "大数定律保证样本均值收敛到被估量的真值", "strength": 3},
        # ---- 补充：微积分 ----
        {"source": "definite-integral", "target": "integral-applications", "reason": "面积、体积、弧长都化为定积分计算", "strength": 3},
        {"source": "higher-derivatives", "target": "curvature", "reason": "曲率由一阶与二阶导数决定", "strength": 3},
        {"source": "gradient", "target": "extrema-multivariate", "reason": "驻点由梯度为零给出", "strength": 3},
        {"source": "total-differential", "target": "extrema-multivariate", "reason": "极值判定需要全微分与海森矩阵", "strength": 2},
        {"source": "series", "target": "fourier-series", "reason": "傅里叶级数是三角函数项级数", "strength": 2},
        {"source": "trigonometry", "target": "fourier-series", "reason": "傅里叶级数以三角函数为基", "strength": 2},
        {"source": "ode-basics", "target": "separable-ode", "reason": "分离变量与积分因子是一阶方程的基本解法", "strength": 3},
        {"source": "indefinite-integral", "target": "separable-ode", "reason": "分离变量后需要积分", "strength": 2},
        {"source": "separable-ode", "target": "second-order-ode", "reason": "二阶方程常化为一阶方程组或用特征方程", "strength": 2},
        {"source": "higher-derivatives", "target": "second-order-ode", "reason": "二阶方程含二阶导数", "strength": 2},
        # ---- 补充：线性代数 ----
        {"source": "matrices", "target": "matrix-rank", "reason": "秩是矩阵的核心数值特征", "strength": 3},
        {"source": "linear-systems", "target": "matrix-rank", "reason": "解的结构由秩与未知数个数决定", "strength": 3},
        {"source": "vectors", "target": "linear-dependence", "reason": "线性相关性讨论的是向量组", "strength": 3},
        {"source": "matrices", "target": "linear-transformation", "reason": "矩阵是线性变换在给定基下的表示", "strength": 3},
        {"source": "vector-spaces", "target": "linear-transformation", "reason": "线性变换是向量空间之间的保线性映射", "strength": 2},
        {"source": "linear-dependence", "target": "basis-dimension", "reason": "基是极大线性无关组", "strength": 3},
        {"source": "vector-spaces", "target": "basis-dimension", "reason": "基与维数刻画向量空间的结构", "strength": 3},
        {"source": "linear-dependence", "target": "orthogonality", "reason": "正交化要求向量组线性无关", "strength": 2},
        {"source": "basis-dimension", "target": "orthogonality", "reason": "施密特正交化在一组基上进行", "strength": 2},
        {"source": "determinants", "target": "characteristic-polynomial", "reason": "特征多项式由行列式定义", "strength": 3},
        {"source": "eigenvectors", "target": "characteristic-polynomial", "reason": "特征值是特征多项式的根", "strength": 3},
        {"source": "eigenvectors", "target": "diagonalization", "reason": "对角化需要足够多的线性无关特征向量", "strength": 3},
        {"source": "characteristic-polynomial", "target": "diagonalization", "reason": "先解特征方程再构造对角矩阵", "strength": 2},
        {"source": "eigenvectors", "target": "symmetric-matrix", "reason": "实对称矩阵的特征向量两两正交", "strength": 3},
        {"source": "diagonalization", "target": "symmetric-matrix", "reason": "谱定理是实对称矩阵的正交对角化", "strength": 2},
        {"source": "eigenvalues", "target": "svd", "reason": "奇异值是 AᵀA 特征值的平方根", "strength": 3},
        {"source": "orthogonality", "target": "svd", "reason": "SVD 的两个因子都是正交矩阵", "strength": 2},
        # ---- 补充：概率统计 ----
        {"source": "probability-basics", "target": "conditional-probability", "reason": "条件概率是概率公理的直接推论", "strength": 3},
        {"source": "conditional-probability", "target": "bayes", "reason": "贝叶斯公式由条件概率与全概率公式导出", "strength": 3},
        {"source": "conditional-probability", "target": "independence", "reason": "独立性用条件概率定义", "strength": 2},
        {"source": "expectation-variance", "target": "covariance-correlation", "reason": "协方差是期望与方差的联合推广", "strength": 3},
        {"source": "random-variables", "target": "covariance-correlation", "reason": "协方差刻画两个随机变量之间的关系", "strength": 2},
        {"source": "distributions", "target": "sampling-distribution", "reason": "抽样分布由总体分布决定", "strength": 3},
        {"source": "central-limit-theorem", "target": "sampling-distribution", "reason": "大样本下统计量的分布近似正态", "strength": 2},
        {"source": "parameter-estimation", "target": "confidence-interval", "reason": "置信区间是区间估计", "strength": 3},
        {"source": "sampling-distribution", "target": "confidence-interval", "reason": "区间端点依赖抽样分布的分位数", "strength": 3},
        {"source": "covariance-correlation", "target": "regression", "reason": "回归用协方差刻画线性关系", "strength": 2},
        {"source": "parameter-estimation", "target": "regression", "reason": "回归系数由最小二乘估计得到", "strength": 2},
        {"source": "sampling-distribution", "target": "anova", "reason": "F 统计量来自组间与组内方差之比", "strength": 3},
        {"source": "expectation-variance", "target": "anova", "reason": "方差分析比较组间与组内变异", "strength": 2},
        {"source": "conditional-probability", "target": "markov-chain", "reason": "马尔可夫性是条件概率的无记忆性", "strength": 3},
        {"source": "matrices", "target": "markov-chain", "reason": "转移概率矩阵是矩阵运算", "strength": 2},
    ]

    # 概念到已存在可视化页面的补充映射（route 已含主要链接，此处做扩展）
    VISUALIZATION_LINKS: dict[str, list[dict[str, str]]] = {
        "regression": [
            {"label": "回归分析与方差分析可视化", "path": "/regression-anova"},
        ],
        "anova": [
            {"label": "回归分析与方差分析可视化", "path": "/regression-anova"},
        ],
        "second-order-ode": [
            {"label": "二阶常系数线性微分方程可视化", "path": "/second-order-ode"},
        ],
        "covariance-correlation": [
            {"label": "协方差与相关系数可视化", "path": "/covariance"},
        ],
        "fourier-series": [
            {"label": "傅里叶级数可视化", "path": "/fourier-series"},
        ],
        "curvature": [
            {"label": "曲率与曲率半径可视化", "path": "/curvature"},
        ],
        "orthogonality": [
            {"label": "施密特正交化与谱定理可视化", "path": "/orthogonality"},
        ],
        "symmetric-matrix": [
            {"label": "施密特正交化与谱定理可视化", "path": "/orthogonality"},
        ],
        "diagonalization": [
            {"label": "相似对角化可视化", "path": "/diagonalization"},
        ],
        "markov-chain": [
            {"label": "马尔可夫链可视化", "path": "/markov-chain"},
        ],
        "svd": [
            {"label": "奇异值分解（SVD）可视化", "path": "/svd"},
        ],
        "confidence-interval": [
            {"label": "置信区间与覆盖率可视化", "path": "/confidence-interval"},
        ],
        "limit-function": [
            {"label": "ε-δ 极限可视化", "path": "/limit"},
        ],
        "limit-sequence": [
            {"label": "数列极限（ε-N）可视化", "path": "/sequence-limit"},
        ],
        "epsilon-delta": [
            {"label": "ε-δ 极限可视化", "path": "/limit"},
        ],
        "derivative-definition": [
            {"label": "导数与切线", "path": "/derivative"},
        ],
        "derivative-rules": [
            {"label": "导数与切线", "path": "/derivative"},
        ],
        "taylor": [
            {"label": "泰勒级数可视化", "path": "/taylor"},
        ],
        "power-series": [
            {"label": "泰勒级数可视化", "path": "/taylor"},
        ],
        "definite-integral": [
            {"label": "黎曼积分", "path": "/integration"},
        ],
        "riemann-sum": [
            {"label": "黎曼积分", "path": "/integration"},
        ],
        "numerical-integration": [
            {"label": "黎曼积分", "path": "/integration"},
        ],
        "ode-basics": [
            {"label": "微分方程方向场", "path": "/direction-field"},
        ],
        "direction-field": [
            {"label": "微分方程方向场", "path": "/direction-field"},
        ],
        "eigenvectors": [
            {"label": "特征值可视化", "path": "/eigenvalues"},
        ],
        "hypothesis-testing": [
            {"label": "假设检验可视化", "path": "/hypothesis-test"},
        ],
        "matrices": [
            {"label": "矩阵变换可视化", "path": "/matrix"},
        ],
        "determinants": [
            {"label": "矩阵变换可视化", "path": "/matrix"},
        ],
        "eigenvalues": [
            {"label": "矩阵变换可视化", "path": "/matrix"},
        ],
        "multivariate-function": [
            {"label": "多元函数可视化", "path": "/multivariate"},
        ],
        "partial-derivative": [
            {"label": "多元函数可视化", "path": "/multivariate"},
        ],
        "line-integral": [
            {"label": "向量场与线积分", "path": "/vector-field"},
        ],
        "green-theorem": [
            {"label": "向量场与线积分", "path": "/vector-field"},
        ],
        "surface-integral": [
            {"label": "曲面积分", "path": "/surface-integral"},
        ],
        "gauss-theorem": [
            {"label": "高斯定理", "path": "/gauss-theorem"},
        ],
        "stokes-theorem": [
            {"label": "3D 向量场", "path": "/vector-field-3d"},
        ],
        "law-of-large-numbers": [
            {"label": "大数定律模拟", "path": "/probability"},
        ],
        "distributions": [
            {"label": "常见概率分布", "path": "/distributions"},
        ],
        "central-limit-theorem": [
            {"label": "中心极限定理", "path": "/clt"},
        ],
        "important-limits": [
            {"label": "ε-δ 极限可视化", "path": "/limit"},
        ],
        "infinitesimals": [
            {"label": "ε-δ 极限可视化", "path": "/limit"},
        ],
        "discontinuity-types": [
            {"label": "ε-δ 极限可视化", "path": "/limit"},
        ],
        "gradient": [
            {"label": "多元函数可视化", "path": "/multivariate"},
        ],
        "gradient-descent": [
            {"label": "多元函数可视化", "path": "/multivariate"},
        ],
        "conservative-field": [
            {"label": "向量场与线积分", "path": "/vector-field"},
        ],
        "path-independence": [
            {"label": "向量场与线积分", "path": "/vector-field"},
        ],
        "determinant-geometry": [
            {"label": "矩阵变换可视化", "path": "/matrix"},
        ],
        "monte-carlo": [
            {"label": "大数定律模拟", "path": "/probability"},
        ],
        "extrema-multivariate": [
            {"label": "多元函数可视化", "path": "/multivariate"},
        ],
        "separable-ode": [
            {"label": "微分方程方向场", "path": "/direction-field"},
        ],
        "linear-transformation": [
            {"label": "矩阵变换可视化", "path": "/matrix"},
        ],
        "characteristic-polynomial": [
            {"label": "特征值可视化", "path": "/eigenvalues"},
        ],
        "sampling-distribution": [
            {"label": "假设检验可视化", "path": "/hypothesis-test"},
        ],
        "linear-systems": [
            {"label": "线性方程组与高斯消元", "path": "/linear-systems"},
        ],
        "conditional-probability": [
            {"label": "条件概率与贝叶斯", "path": "/bayes"},
        ],
        "bayes": [
            {"label": "条件概率与贝叶斯", "path": "/bayes"},
        ],
        "independence": [
            {"label": "条件概率与贝叶斯", "path": "/bayes"},
        ],
        "integral-applications": [
            {"label": "定积分的应用", "path": "/integral-applications"},
        ],
        "matrix-rank": [
            {"label": "线性方程组与高斯消元", "path": "/linear-systems"},
        ],
        "linear-dependence": [
            {"label": "线性方程组与高斯消元", "path": "/linear-systems"},
        ],
        "basis-dimension": [
            {"label": "线性方程组与高斯消元", "path": "/linear-systems"},
        ],
    }

    def __init__(self):
        self._concept_index = {c["id"]: c for c in self.CONCEPTS}
        self._adjacency: dict[str, list[str]] = {c["id"]: [] for c in self.CONCEPTS}
        self._reverse_adjacency: dict[str, list[str]] = {c["id"]: [] for c in self.CONCEPTS}
        for edge in self.PREREQUISITES:
            src, tgt = edge["source"], edge["target"]
            if src in self._concept_index and tgt in self._concept_index:
                self._adjacency[src].append(tgt)
                self._reverse_adjacency[tgt].append(src)

    def get_graph(self) -> dict[str, Any]:
        """返回完整知识图谱"""
        return {
            "subjects": self.SUBJECTS,
            "nodes": self.CONCEPTS,
            "edges": self.PREREQUISITES,
            "meta": {
                "concept_count": len(self.CONCEPTS),
                "edge_count": len(self.PREREQUISITES),
            },
        }

    def get_concept(self, concept_id: str) -> dict[str, Any] | None:
        """获取单个概念详情，包括前置与后继概念"""
        concept = self._concept_index.get(concept_id)
        if not concept:
            return None

        prerequisites = [
            {
                "id": src,
                "name": self._concept_index[src]["name"],
                "subject": self._concept_index[src]["subject"],
                "reason": next(
                    (e["reason"] for e in self.PREREQUISITES if e["source"] == src and e["target"] == concept_id),
                    "",
                ),
            }
            for src in self._reverse_adjacency[concept_id]
        ]

        next_concepts = [
            {
                "id": tgt,
                "name": self._concept_index[tgt]["name"],
                "subject": self._concept_index[tgt]["subject"],
                "reason": next(
                    (e["reason"] for e in self.PREREQUISITES if e["source"] == concept_id and e["target"] == tgt),
                    "",
                ),
            }
            for tgt in self._adjacency[concept_id]
        ]

        return {
            **concept,
            "prerequisites": prerequisites,
            "next_concepts": next_concepts,
            "visualizations": self.VISUALIZATION_LINKS.get(concept_id, []),
        }

    def get_learning_path(self, goal_id: str) -> dict[str, Any] | None:
        """
        计算从基础到目标概念的最短前置路径（BFS）。
        返回从起点到目标的有序概念列表。
        """
        if goal_id not in self._concept_index:
            return None

        # BFS 从 goal 反向追溯到没有前置知识的概念
        queue = deque([(goal_id, [goal_id])])
        visited = {goal_id}

        while queue:
            current, path = queue.popleft()
            prereqs = self._reverse_adjacency[current]
            if not prereqs:
                # 找到一条从基础到 goal 的路径
                return {
                    "goal_id": goal_id,
                    "goal_name": self._concept_index[goal_id]["name"],
                    "path": [
                        {
                            "id": cid,
                            "name": self._concept_index[cid]["name"],
                            "subject": self._concept_index[cid]["subject"],
                        }
                        for cid in reversed(path)
                    ],
                }

            for prereq in prereqs:
                if prereq not in visited:
                    visited.add(prereq)
                    queue.append((prereq, path + [prereq]))

        # 未找到基础起点，返回仅含目标的路径
        return {
            "goal_id": goal_id,
            "goal_name": self._concept_index[goal_id]["name"],
            "path": [
                {
                    "id": goal_id,
                    "name": self._concept_index[goal_id]["name"],
                    "subject": self._concept_index[goal_id]["subject"],
                }
            ],
        }

    def get_related_visualizations(self, concept_id: str) -> list[dict[str, str]]:
        """获取与概念相关的可视化链接"""
        if concept_id not in self._concept_index:
            return []
        return self.VISUALIZATION_LINKS.get(concept_id, [])


# 全局单例，图谱数据为只读
_knowledge_graph_service: KnowledgeGraphService | None = None


def get_knowledge_graph_service() -> KnowledgeGraphService:
    """获取知识图谱服务单例"""
    global _knowledge_graph_service
    if _knowledge_graph_service is None:
        _knowledge_graph_service = KnowledgeGraphService()
    return _knowledge_graph_service
