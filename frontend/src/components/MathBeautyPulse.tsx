import { useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { renderLatex } from '../utils/latex'

interface MathGem {
  id: string
  tag: string
  title: string
  tex: string
  insight: string
  attribution: string
  to: string
  cta: string
}

const MATH_GEMS: readonly MathGem[] = [
  {
    id: 'euler',
    tag: '复分析 · 级数',
    title: '欧拉恒等式：五个常数的相遇',
    tex: 'e^{i\\pi} + 1 = 0',
    insight:
      '指数、虚数、圆周率、乘法单位元与加法单位元——原本各自独立的概念，在泰勒展开后竟然在复平面上绕了半圈回到原点。',
    attribution: 'Leonhard Euler · 1748',
    to: '/taylor',
    cta: '去泰勒级数看看',
  },
  {
    id: 'basel',
    tag: '无穷级数',
    title: '巴塞尔问题：自然数与圆周率的密约',
    tex: '\\sum_{n=1}^{\\infty} \\frac{1}{n^2} = \\frac{\\pi^2}{6}',
    insight:
      '把所有正整数的平方倒数加起来，明明没有画圆，结果却出现了圆周率 π。无穷多项逼近的秘密就藏在函数的局部展开里。',
    attribution: 'Leonhard Euler · 1734',
    to: '/taylor',
    cta: '探索级数逼近',
  },
  {
    id: 'ftc',
    tag: '微积分基本定理',
    title: '变化率与累积面积竟互为逆运算',
    tex: "\\int_a^b f'(x)\\,dx = f(b) - f(a)",
    insight:
      '想知道一整条曲线下面围出的面积，不必把无穷多根矩形死算到底——只要找到它的原函数，在两端相减就够了。',
    attribution: 'Newton & Leibniz · 17世纪',
    to: '/integration',
    cta: '去黎曼积分验证',
  },
  {
    id: 'eigen',
    tag: '线性代数',
    title: '特征方向：变换世界里的「不动之轴」',
    tex: 'A\\mathbf{v} = \\lambda\\mathbf{v}',
    insight:
      '矩阵把空间拉伸、旋转、剪切得天翻地覆，但总有几根特殊的向量方向纹丝不动，只是长短按特征值 λ 缩放。',
    attribution: '谱理论与几何不变量',
    to: '/eigenvalues',
    cta: '去特征值实验拖动',
  },
  {
    id: 'gauss-int',
    tag: '概率论 · 积分',
    title: '正态分布下的总面积为什么是 √π？',
    tex: '\\int_{-\\infty}^{\\infty} e^{-x^2}\\,dx = \\sqrt{\\pi}',
    insight:
      '单看一维钟形曲线很难求出原函数，可把它平方转成二维曲面，借助极坐标旋转对称性，答案瞬间变成漂亮的圆周率平方根。',
    attribution: 'Carl Friedrich Gauss',
    to: '/distributions',
    cta: '探索概率分布',
  },
  {
    id: 'clt',
    tag: '概率统计',
    title: '中心极限定理：混乱的随机如何长出秩序',
    tex: '\\frac{\\bar{X}_n - \\mu}{\\sigma / \\sqrt{n}} \\xrightarrow{d} \\mathcal{N}(0, 1)',
    insight:
      '无论原始分布是均匀的、偏斜的还是掷骰子的离散结果，只要独立样本均值越积越多，它们的分布总会共同收敛到那条钟形曲线。',
    attribution: 'Laplace & Lyapunov',
    to: '/clt',
    cta: '去中心极限定理模拟',
  },
  {
    id: 'divergence',
    tag: '向量微积分',
    title: '高斯散度定理：内部源头决定边界总流量',
    tex: '\\iiint_\\Omega (\\nabla \\cdot \\mathbf{F})\\,dV = \\iint_{\\partial\\Omega} \\mathbf{F} \\cdot d\\mathbf{S}',
    insight:
      '房间里有多少泉眼在涌出水流，不必挨个清点内部每个角落，只要站在门窗边界测量净流出的通量就完全等价。',
    attribution: 'Gauss & Ostrogradsky',
    to: '/gauss-theorem',
    cta: '去三维散度场观察',
  },
  {
    id: 'epsilon-delta',
    tag: '数学分析',
    title: 'ε-δ 语言：用有限的尺子夹住无穷小',
    tex: '\\forall \\varepsilon > 0,\\; \\exists \\delta > 0:\\; 0 < |x - x_0| < \\delta \\Rightarrow |f(x) - L| < \\varepsilon',
    insight:
      '古人争论「无穷小是不是零」争了两百年，柯西和魏尔斯特拉斯用一场「你先挑 ε 误差带，我再找 δ 邻域」的博弈让极限彻底严谨。',
    attribution: 'Cauchy & Weierstrass',
    to: '/limit',
    cta: '拖动 ε 与 δ 试试',
  },
]

function initialGemIndex(): number {
  const now = new Date()
  const dayIndex = Math.floor(now.getTime() / 86_400_000)
  return Math.abs(dayIndex) % MATH_GEMS.length
}

export default function MathBeautyPulse() {
  const [index, setIndex] = useState(initialGemIndex)
  const gem = MATH_GEMS[index]
  const formulaHtml = useMemo(() => renderLatex(gem.tex, { displayMode: true }), [gem.tex])

  return (
    <section className="beauty-pulse reveal" aria-label="数学之美灵感胶囊">
      <div className="beauty-pulse-copy">
        <span className="beauty-pulse-eyebrow">✦ 数学之诗 · {gem.tag}</span>
        <h2 className="beauty-pulse-title">{gem.title}</h2>
        <p className="beauty-pulse-insight">{gem.insight}</p>
        <div className="beauty-pulse-actions">
          <Link to={gem.to} className="beauty-pulse-try">
            {gem.cta} <span aria-hidden="true">→</span>
          </Link>
          <button
            type="button"
            className="beauty-pulse-next"
            onClick={() => setIndex((i) => (i + 1) % MATH_GEMS.length)}
          >
            换一条灵感 ↻ ({index + 1}/{MATH_GEMS.length})
          </button>
        </div>
      </div>

      <div className="beauty-pulse-formula-card">
        <div className="beauty-pulse-formula" dangerouslySetInnerHTML={{ __html: formulaHtml }} />
        <span className="beauty-pulse-author">— {gem.attribution}</span>
      </div>
    </section>
  )
}
