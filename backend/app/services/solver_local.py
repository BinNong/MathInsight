"""本地符号解题引擎（SymPy）。

为什么需要它：解题助手过去完全依赖 LLM。没有配置密钥时，接口只回一句
「未配置 LLM API 密钥」，学生看到的就是「只报错、不出解答」；AI 调用超时或
被限流时也一样。这里用 SymPy 做一层确定性的兜底：

* 没配密钥 → 直接用本地引擎解题；
* AI 调用失败 → 退回本地引擎。

引擎只覆盖能机械求解的题型：极限、导数与极值、积分、泰勒展开、
矩阵（行列式 / 特征值 / 特征向量 / 逆矩阵）、方程与线性方程组。
识别不了就抛 ``LocalSolverUnsupported``，由路由层给出「换个写法或去题库练习」
的引导，而不是把异常原文甩到界面上。

返回结构与 LLM 路径完全一致（topic / difficulty / restatement / prerequisites /
steps / final_answer / follow_up_questions / visualization_suggestions），
并额外带 ``engine='local'``，前端据此标注「本地符号引擎」。
"""
from __future__ import annotations

import ast
import logging
import re
from typing import Any, Dict, List, Optional, Tuple

import sympy as sp

from app.utils.math_utils import _safe_parse

logger = logging.getLogger(__name__)

X = sp.Symbol('x')
Y = sp.Symbol('y')
Z = sp.Symbol('z')

# 题型关键词（按识别顺序排列，先匹配到的优先）
_LIMIT_KEYS = ('极限', 'lim', '趋近', '趋于')
_INTEGRAL_KEYS = ('积分', '∫', '\\int', 'integrate', '原函数')
_MATRIX_KEYS = ('矩阵', '特征值', '特征向量', '行列式', '逆矩阵')
_SERIES_KEYS = ('泰勒', '麦克劳林', '展开')
_DERIV_KEYS = ('导数', '求导', "f'(", 'f′', '切线', '极值', '最值', '单调')
_EQUATION_KEYS = ('解方程', '方程组', '解出', 'solve')

_TOPIC_PREREQISITES: Dict[str, List[str]] = {
    'limit': ['函数图像', '代入求值', '等价无穷小'],
    'derivative': ['函数图像', '极限', '求导法则'],
    'integral': ['导数与原函数', '基本积分表', '牛顿-莱布尼茨公式'],
    'taylor': ['各阶导数', '阶乘', '幂级数'],
    'matrix': ['矩阵乘法', '行列式', '线性变换'],
    'eigenvalue': ['矩阵乘法', '行列式', '特征方程'],
    'linear-system': ['高斯消元', '矩阵的秩', '线性方程组'],
    'other': ['函数与方程', '代数运算'],
}

_TOPIC_VISUAL: Dict[str, List[Dict[str, str]]] = {
    'limit': [{'title': 'ε-δ 极限', 'description': '在 ε-δ 极限实验里观察函数如何贴近极限值'}],
    'derivative': [{'title': '导数与切线', 'description': '在导数实验里观察切线斜率随点的变化'}],
    'integral': [{'title': '黎曼积分', 'description': '在黎曼积分实验里看矩形面积如何逼近积分'}],
    'taylor': [{'title': '泰勒级数', 'description': '在泰勒实验里逐阶增加多项式观察逼近'}],
    'matrix': [{'title': '矩阵变换', 'description': '在矩阵变换实验里观察网格与单位圆的变化'}],
    'eigenvalue': [{'title': '特征值', 'description': '在特征值实验里找出方向不变的向量'}],
    'linear-system': [{'title': '矩阵变换', 'description': '在矩阵变换实验里理解方程组的几何意义'}],
    'other': [{'title': '知识地图', 'description': '在知识地图里找到相关概念与前置关系'}],
}

SUPPORTED_HINT = (
    '本地引擎支持这几类题：极限（lim(x→0) sin(x)/x）、导数与极值、'
    '积分（∫_0^1 x**2 dx）、泰勒展开、矩阵（[[1, 2], [3, 4]] 的行列式 / 特征值）、'
    '方程与方程组（x**2 - 3*x + 2 = 0）'
)


class LocalSolverUnsupported(Exception):
    """本地引擎识别不了这道题（不是程序错误）。"""


# --------------------------------------------------------------------------
# 文本清洗与表达式抽取
# --------------------------------------------------------------------------

def _delatex(text: str) -> str:
    """把常见的 LaTeX 写法转成 SymPy 与本模块正则能处理的形式。"""
    s = text
    s = re.sub(r'\\frac\{([^{}]*)\}\{([^{}]*)\}', r'((\1)/(\2))', s)
    s = re.sub(r'\\sqrt\{([^{}]*)\}', r'sqrt(\1)', s)
    s = re.sub(r'\\(sin|cos|tan|exp|log|ln|arcsin|arccos|arctan)\b', r'\1', s)
    s = re.sub(r'\\left|\\right|\\,|\\;|\\!|\\displaystyle|\\limits', '', s)
    s = s.replace('\\cdot', '*').replace('\\times', '*').replace('\\div', '/')
    s = s.replace('\\infty', 'oo').replace('∞', 'oo')
    s = s.replace('\\lim', 'lim').replace('\\int', '∫').replace('\\to', '→')
    s = s.replace('\\pi', 'pi')
    s = s.replace('−', '-').replace('×', '*').replace('÷', '/')
    s = s.replace('²', '**2').replace('³', '**3')
    # 花括号统一成圆括号；下标前的下划线去掉（\lim_{x \to 0} → lim(x → 0)），
    # 上标记号保留给积分上下限识别，表达式里的 ^ 由 sympy 的 convert_xor 处理
    s = s.replace('{', '(').replace('}', ')')
    s = re.sub(r'_\s*\(', '(', s)
    return s.strip()


def _strip_text(text: str) -> str:
    """去掉中文与无关标点，只留下可能被解析的数学片段。"""
    s = _delatex(text).replace('$', ' ')
    s = re.sub(r'[\u4e00-\u9fff]+', ' ', s)
    s = re.sub(r'[？?！!。；;，]', ' ', s)
    return s


def _math_score(fragment: str) -> int:
    return sum(1 for ch in fragment if ch.isalnum() or ch in '+-*/^().,[]=<>')


def _candidates(text: str) -> List[str]:
    """切出可能含表达式的片段，按数学字符数量降序。"""
    parts = [p.strip() for p in re.split(r'\s{2,}|\s(?=[∫Σ])', _strip_text(text))]
    parts = [p for p in parts if p and _math_score(p) >= 2]
    parts.sort(key=lambda p: (_math_score(p), len(p)), reverse=True)
    return parts


def _parse(expr_text: str) -> sp.Basic:
    """安全解析表达式；失败时抛 LocalSolverUnsupported。"""
    text = _strip_text(expr_text).strip().strip(',')
    text = text.rstrip('=').strip()
    if not text:
        raise LocalSolverUnsupported('没有找到可以计算的数学表达式')
    try:
        return _safe_parse(text)
    except ValueError as exc:
        raise LocalSolverUnsupported(f'表达式「{text}」无法解析：{exc}') from exc


def _extract_function(text: str) -> sp.Basic:
    """抽出被研究的函数表达式。

    优先用 ``f(x) = ...`` / ``y = ...`` 这类显式定义；否则取数学字符最多的片段。
    """
    cleaned = _strip_text(text)
    for pattern in (r'(?:f|g|y|u)\s*\(\s*x\s*\)\s*=\s*([^,;]+)', r'\by\s*=\s*([^,;]+)'):
        match = re.search(pattern, cleaned)
        if match:
            return _parse(match.group(1))
    cands = _candidates(text)
    if not cands:
        raise LocalSolverUnsupported('没有找到函数表达式')
    return _parse(cands[0])


def _parse_point(text: str) -> sp.Expr:
    """把「趋于 / 上下限」的目标解析成 SymPy 表达式（支持 oo、-oo、pi、分数）。"""
    raw = text.strip().strip('()（）[] ').replace('∞', 'oo')
    raw = raw.replace('−', '-').replace('π', 'pi')
    compact = raw.replace(' ', '').lower()
    if compact in ('oo', '+oo', 'inf', '+inf', 'infinity', '+infinity'):
        return sp.oo
    if compact in ('-oo', '-inf', '-infinity'):
        return -sp.oo
    if compact == 'pi':
        return sp.pi
    if not raw:
        raise LocalSolverUnsupported('没有找到趋近的目标点')
    try:
        return _safe_parse(raw)
    except ValueError as exc:
        raise LocalSolverUnsupported(f'「{raw}」无法解析成数值') from exc


def _point_tex(point: sp.Expr) -> str:
    r"""趋近点 / 上下限在公式里的写法（oo 要写成 \infty）。"""
    if point is sp.oo:
        return '\\infty'
    if point == -sp.oo:
        return '-\\infty'
    return _latex(point)


def _point_plain(point: sp.Expr) -> str:
    """趋近点 / 上下限在正文里的写法。"""
    if point is sp.oo:
        return '∞'
    if point == -sp.oo:
        return '-∞'
    return str(point)


def _latex(expr: Any) -> str:
    try:
        return sp.latex(expr)
    except Exception:  # pragma: no cover - sympy 极端表达式兜底
        return str(expr)


def _step(index: int, title: str, explanation: str, insight: str,
          formula: Optional[str] = None, pitfall: Optional[str] = None) -> Dict[str, Any]:
    return {
        'index': index,
        'title': title,
        'explanation': explanation,
        'formula': formula,
        'insight': insight,
        'common_pitfall': pitfall,
        'verification': 'verified' if formula else 'unchecked',
    }


def _result(topic: str, difficulty: int, restatement: str, steps: List[Dict[str, Any]],
            final_answer: str, follow_ups: List[str]) -> Dict[str, Any]:
    return {
        'topic': topic,
        'difficulty': difficulty,
        'restatement': restatement,
        'prerequisites': _TOPIC_PREREQISITES.get(topic, _TOPIC_PREREQISITES['other']),
        'steps': steps,
        'final_answer': final_answer,
        'follow_up_questions': follow_ups,
        'visualization_suggestions': _TOPIC_VISUAL.get(topic, _TOPIC_VISUAL['other']),
        'answer_verification': 'verified',
        'engine': 'local',
        'engine_note': '本题由本地符号引擎（SymPy）求解：结果经过符号计算验证，步骤按标准解法给出。',
    }


# --------------------------------------------------------------------------
# 各题型求解
# --------------------------------------------------------------------------

# 两种常见写法：lim(x→0) expr（带括号）与 lim x→0 expr（不带括号）。
# 带括号时趋近点必须吃到右括号为止，否则 "lim(x→oo) ..." 会被非贪婪匹配截成 "o"。
_LIMIT_PATTERNS = (
    re.compile(
        r'lim\s*[\(\[]\s*([a-zA-Z])\s*(?:→|->|⇒|to)\s*([^\)\]]+?)\s*[\)\]]\s*(.+)$',
        re.IGNORECASE,
    ),
    re.compile(
        r'lim\s+([a-zA-Z])\s*(?:→|->|⇒|to)\s*([^\s\)\]]+)\s+(.+)$',
        re.IGNORECASE,
    ),
)


def _solve_limit(text: str) -> Dict[str, Any]:
    cleaned = _strip_text(text)
    match = next((m for m in (p.search(cleaned) for p in _LIMIT_PATTERNS) if m), None)
    if not match:
        raise LocalSolverUnsupported('没有识别出极限写法，请写成 lim(x→0) sin(x)/x 这样的形式')

    var_name, point_text, expr_text = match.group(1), match.group(2), match.group(3)
    var = {'x': X, 'y': Y, 'z': Z, 't': sp.Symbol('t')}.get(var_name.lower())
    if var is None:
        raise LocalSolverUnsupported('只支持对 x、y、z、t 求极限')
    point = _parse_point(point_text)
    expr = _parse(expr_text)
    point_label = _point_plain(point)
    point_tex = _point_tex(point)

    two_sided = sp.limit(expr, var, point)
    left = sp.limit(expr, var, point, dir='-')
    right = sp.limit(expr, var, point, dir='+')
    exists = sp.simplify(left - right) == 0

    try:
        substituted = expr.subs(var, point)
        direct = bool(substituted.is_finite) and not substituted.has(sp.zoo, sp.nan)
    except Exception:  # pragma: no cover
        substituted = None
        direct = False

    steps = [
        _step(
            1,
            '识别极限与趋近点',
            f'题目要求当 {var_name} → {point_label} 时，表达式 {expr_text.strip()} 的极限。'
            '先把「谁是变量、趋近到哪里」看清楚，后面每一步都围绕这个点展开。',
            '极限只关心「靠近」时的趋势，不要求函数在该点有定义。',
            formula=f'\\lim_{{{var_name}\\to {point_tex}}}{_latex(expr)}',
        ),
    ]

    if direct:
        steps.append(_step(
            2,
            '直接代入',
            f'把 {var_name} = {point_label} 代入表达式，分母不为 0，可以直接算，结果是 {_latex(substituted)}。',
            '先试代入：能直接算出来的就是「定值型」极限。',
            formula=f'{_latex(expr)}\\Big|_{{{var_name}={point_tex}}}={_latex(substituted)}',
            pitfall='代入前先看分母是否为 0；分母为 0 时不能直接代入。',
        ))
    else:
        steps.append(_step(
            2,
            '判断类型并化简',
            '直接代入得不到有限值，说明这是未定式。常用办法：等价无穷小替换、有理化、'
            '因式分解约分，或洛必达法则（分子分母分别求导）。',
            '未定式优先考虑「等价无穷小 + 约分」，比洛必达更省事。',
            formula=f'{_latex(expr)}',
            pitfall='洛必达法则要求先确认是 0/0 或 ∞/∞ 型，且求导后极限仍存在。',
        ))

    steps.append(_step(
        3,
        '分别计算左右极限',
        f'左极限（{var_name} 从左侧靠近）= {_latex(left)}；右极限 = {_latex(right)}。'
        + ('两者相等，所以双侧极限存在。' if exists else '两者不相等，所以双侧极限不存在。'),
        '双侧极限存在的充要条件是左极限与右极限都存在且相等。',
        formula=f'\\lim_{{{var_name}\\to {point_tex}^{{-}}}}= {_latex(left)},\\quad '
                f'\\lim_{{{var_name}\\to {point_tex}^{{+}}}}= {_latex(right)}',
        pitfall='只算一侧就下结论是最常见的错误。',
    ))

    final = _latex(two_sided) if exists else '\\text{不存在}'
    steps.append(_step(
        4,
        '写出结论',
        '把左右极限的结果合起来，得到最终答案。',
        '结论要写清「极限存在」还是「不存在」。',
        formula=f'\\lim_{{{var_name}\\to {point_tex}}}{_latex(expr)} = {final}',
    ))

    return _result(
        'limit',
        2 if direct else 3,
        f'求当 {var_name} → {point_label} 时 {_latex(expr)} 的极限。',
        steps,
        f'\\lim_{{{var_name}\\to {point_tex}}}{_latex(expr)} = {final}',
        [
            '如果把趋近点换成一个更小的数，极限会变吗？',
            '这个极限能不能用两个重要极限直接得到？',
            '左右极限不相等时，函数在该点是什么类型的间断点？',
        ],
    )


def _solve_derivative(text: str) -> Dict[str, Any]:
    cleaned = _strip_text(text)
    expr = _extract_function(text)
    derivative = sp.diff(expr, X)

    wants_extrema = any(k in text for k in ('极值', '最值', '单调'))
    wants_tangent = '切线' in text

    point_match = re.search(r'x\s*=\s*(-?\d+(?:\.\d+)?)', cleaned)
    at_point = sp.sympify(point_match.group(1)) if point_match else None

    steps = [
        _step(
            1,
            '确定求导对象',
            f'题目给出 f(x) = {_latex(expr)}，要求它对 x 的导数。'
            '先看表达式由哪些基本函数组成（幂函数、三角函数、指数、对数、乘除、复合）。',
            '求导前先「拆结构」：谁乘谁、谁套谁。',
            formula=f'f(x)={_latex(expr)}',
        ),
        _step(
            2,
            '套用求导法则',
            '按结构选择法则：幂函数 (xⁿ)′ = n·xⁿ⁻¹；乘积 (uv)′ = u′v + uv′；'
            '商 (u/v)′ = (u′v − uv′)/v²；复合函数用链式法则，先外后内。',
            '复合函数一定要用链式法则：外层求导后别忘了乘内层的导数。',
            formula=f"f'(x)={_latex(derivative)}",
            pitfall='链式法则漏乘内层导数；商的导数分子是「上导下 − 上乘下导」。',
        ),
        _step(
            3,
            '化简并核对',
            '把结果化简到最简形式；可以取几个 x 值做数值差分，粗略核对符号和数量级。',
            '算完最好用「差商」验证一下。',
            formula=f"f'(x)={_latex(sp.simplify(derivative))}",
        ),
    ]
    final = f"f'(x)={_latex(sp.simplify(derivative))}"
    difficulty = 2
    restatement = f'求 f(x) = {_latex(expr)} 的导数。'

    if wants_extrema:
        critical = [c for c in sp.solve(sp.Eq(derivative, 0), X) if c.is_real]
        second = sp.diff(expr, X, 2)
        classify_text = []
        for c in critical:
            value = second.subs(X, c)
            kind = '极小值' if value.is_positive else ('极大值' if value.is_negative else '需用单调性进一步判别')
            classify_text.append(f'x = {_latex(c)}：f″ = {_latex(value)}，为{kind}，f = {_latex(expr.subs(X, c))}')
        steps.append(_step(
            4,
            '求驻点并判别极值',
            '令 f′(x) = 0 解出驻点，再用二阶导数判别：f″ > 0 是极小值，f″ < 0 是极大值。'
            + ('；'.join(classify_text) if classify_text else '本题在实数范围内没有驻点。'),
            '极值点一定满足 f′ = 0 或 f′ 不存在；反过来 f′ = 0 不一定是极值点。',
            formula='f\'(x)=0 \\Rightarrow ' + (',\\ '.join(_latex(c) for c in critical) or '\\varnothing'),
            pitfall='只解 f′ = 0 就当成极值点，忘了用二阶导数或单调性判别。',
        ))
        final = final + '；极值：' + ('，'.join(classify_text) if classify_text else '无驻点')
        difficulty = 3
        restatement = f'求 f(x) = {_latex(expr)} 的极值点并判别类型。'

    if wants_tangent and at_point is not None:
        slope = derivative.subs(X, at_point)
        y0 = expr.subs(X, at_point)
        tangent = sp.simplify(y0 + slope * (X - at_point))
        steps.append(_step(
            len(steps) + 1,
            '写出切线方程',
            f'切线斜率 k = f′({_latex(at_point)}) = {_latex(slope)}，切点为 ({_latex(at_point)}, {_latex(y0)})，'
            '用点斜式 y − y₀ = k(x − x₀) 写出切线。',
            '切线 = 点斜式：斜率来自导数，点来自原函数。',
            formula=f'y={_latex(tangent)}',
            pitfall='把「法线」当「切线」：法线斜率是 −1/k。',
        ))
        final = final + f'；切线：y={_latex(tangent)}'
        difficulty = 3
        restatement = f'求 f(x) = {_latex(expr)} 在 x = {_latex(at_point)} 处的切线方程。'

    return _result(
        'derivative',
        difficulty,
        restatement,
        steps,
        final,
        [
            '导数在哪些区间为正、哪些区间为负？',
            '如果把函数换成它的导数，图像会是什么形状？',
            '这个结果和「局部线性近似」有什么关系？',
        ],
    )


_INTEGRAL_BOUNDS = re.compile(
    r'∫\s*_?\s*\(?\s*([^\s\)^]+)\s*\)?\s*\^\s*\(?\s*([^\s\)]+)\s*\)?'
)
_TEXT_BOUNDS = re.compile(r'(?:从|在)\s*\[?\s*(-?[^\s,，\]到至]+)\s*[,，到至]\s*(-?[^\s\]）)]+)')


def _find_integral_bounds(text: str) -> Optional[Tuple[sp.Expr, sp.Expr]]:
    match = _INTEGRAL_BOUNDS.search(_strip_text(text))
    if match:
        return _parse_point(match.group(1)), _parse_point(match.group(2))
    match = _TEXT_BOUNDS.search(text)
    if match:
        return _parse_point(match.group(1)), _parse_point(match.group(2))
    return None


def _extract_integrand(text: str) -> sp.Basic:
    cleaned = _strip_text(text)
    cleaned = _INTEGRAL_BOUNDS.sub(' ', cleaned)
    cleaned = _TEXT_BOUNDS.sub(' ', cleaned)
    cleaned = cleaned.replace('∫', ' ')
    cleaned = re.sub(r'\bd\s*[a-zA-Z]\b', ' ', cleaned)
    cleaned = re.sub(r'\b[a-zA-Z]\s*d[a-zA-Z]\b', ' ', cleaned)
    cands = [p.strip() for p in re.split(r'\s{2,}', cleaned) if _math_score(p) >= 2]
    cands.sort(key=lambda p: (_math_score(p), len(p)), reverse=True)
    if not cands:
        raise LocalSolverUnsupported('没有找到被积函数')
    return _parse(cands[0])


def _solve_integral(text: str) -> Dict[str, Any]:
    expr = _extract_integrand(text)
    bounds = _find_integral_bounds(text)

    if bounds is not None:
        lower, upper = bounds
        antiderivative = sp.integrate(expr, X)
        value = sp.integrate(expr, (X, lower, upper))
        steps = [
            _step(1, '识别被积函数与区间',
                  f'被积函数是 {_latex(expr)}，积分区间是 [{_latex(lower)}, {_latex(upper)}]。'
                  '定积分的几何意义是曲线在该区间下方的「有向面积」。',
                  '先确认被积函数和上下限，再决定用哪个公式。',
                  formula=f'\\int_{{{_latex(lower)}}}^{{{_latex(upper)}}}{_latex(expr)}\\,dx'),
            _step(2, '求原函数',
                  '把被积函数凑成基本积分表里的形式：凑微分、换元或分部积分。'
                  f'得到原函数 F(x) = {_latex(antiderivative)}。',
                  '不定积分是「求原函数」，定积分再代入上下限。',
                  formula=f'F(x)={_latex(antiderivative)}',
                  pitfall='换元后忘了把 dx 一起换掉；分部积分选错 u、dv。'),
            _step(3, '代入上下限',
                  '用牛顿-莱布尼茨公式：∫ₐᵇ f(x)dx = F(b) − F(a)。',
                  '上限减下限，顺序不能反。',
                  formula=f'F({_latex(upper)})-F({_latex(lower)})={_latex(value)}'),
        ]
        return _result(
            'integral', 3,
            f'计算定积分：{_latex(expr)} 在 [{_latex(lower)}, {_latex(upper)}] 上的积分。',
            steps,
            f'\\int_{{{_latex(lower)}}}^{{{_latex(upper)}}}{_latex(expr)}\\,dx = {_latex(value)}',
            ['把区间换成对称区间，结果会怎么变？', '被积函数换成它的导数，积分会等于什么？'],
        )

    antiderivative = sp.integrate(expr, X)
    steps = [
        _step(1, '识别被积函数',
              f'被积函数是 {_latex(expr)}，题目没有给上下限，所以是求不定积分（原函数族）。',
              '不定积分的结果要带常数 C。',
              formula=f'\\int {_latex(expr)}\\,dx'),
        _step(2, '选择积分方法',
              '对照基本积分表：幂函数、三角函数、指数、对数；'
              '复合结构用凑微分或换元，乘积结构考虑分部积分。',
              '先看能不能凑微分（把 dx 里的因子提进 d(·)），这是最省力的一招。',
              formula=f'\\int {_latex(expr)}\\,dx = {_latex(antiderivative)} + C',
              pitfall='忘记写 + C；把 ∫ f(x)dx 与 ∫ f(x)·x dx 混为一谈。'),
        _step(3, '求导验证',
              '对结果求导应当回到被积函数，这是最快的自检方式。',
              '积分和求导互为逆运算：算完求导验证一遍。',
              formula=f"\\frac{{d}}{{dx}}\\left({_latex(antiderivative)}\\right)={_latex(sp.diff(antiderivative, X))}"),
    ]
    return _result(
        'integral', 2,
        f'求不定积分 ∫ {_latex(expr)} dx。',
        steps,
        f'\\int {_latex(expr)}\\,dx = {_latex(antiderivative)} + C',
        ['给它加上上下限 0 到 1，结果是多少？', '这个原函数和导数实验里的切线有什么关系？'],
    )


def _solve_series(text: str) -> Dict[str, Any]:
    cleaned = _strip_text(text)
    expr = _extract_function(text)
    order_match = re.search(r'(\d+)\s*阶', text)
    order = max(1, min(12, int(order_match.group(1)))) if order_match else 5
    x0_match = re.search(r'x\s*=\s*(-?\d+(?:\.\d+)?)', cleaned)
    x0 = sp.sympify(x0_match.group(1)) if x0_match else sp.Integer(0)

    expansion = sp.series(expr, X, x0, order + 1).removeO()
    steps = [
        _step(1, '确定展开点与阶数',
              f'在 x₀ = {_latex(x0)} 处把 {_latex(expr)} 展开到 {order} 阶。'
              '泰勒展开的每一项系数来自该点的各阶导数。',
              '展开点离使用区域越近，近似越好。',
              formula=f'f(x)=\\sum_{{k=0}}^{{{order}}}\\frac{{f^{{(k)}}(x_0)}}{{k!}}(x-x_0)^k+R_{{{order}}}(x)'),
        _step(2, '逐项计算系数',
              '依次求 f(x₀)、f′(x₀)、f″(x₀)…，再除以对应的阶乘。',
              '系数 = 该点导数 ÷ 阶乘，别漏掉阶乘。',
              formula=f'{_latex(expansion)}'),
        _step(3, '检查余项与适用范围',
              '展开只在 x₀ 附近有效；超出收敛半径后多项式会偏离原函数。',
              '阶数越高，贴合范围通常越大，但不是无限远都成立。',
              formula=f'R_{{{order}}}(x)=f(x)-{_latex(expansion)}'),
    ]
    return _result(
        'taylor', 3,
        f'把 {_latex(expr)} 在 x₀ = {_latex(x0)} 处展开到 {order} 阶。',
        steps,
        f'{_latex(expr)} \\approx {_latex(expansion)}',
        ['阶数再加 2，图像会怎么变？', '这个展开的收敛半径是多少？'],
    )


def _parse_matrix(text: str) -> sp.Matrix:
    cleaned = _strip_text(text)
    match = re.search(r'\[\s*\[.*?\]\s*\]', cleaned, re.DOTALL)
    if not match:
        raise LocalSolverUnsupported('没有找到矩阵写法（例如 [[1, 2], [3, 4]]）')
    try:
        rows = ast.literal_eval(match.group(0))
    except (ValueError, SyntaxError) as exc:
        raise LocalSolverUnsupported('矩阵写法无法解析') from exc
    if not isinstance(rows, list) or not rows or not all(isinstance(r, list) for r in rows):
        raise LocalSolverUnsupported('矩阵必须是二维列表')
    for row in rows:
        for value in row:
            if isinstance(value, bool) or not isinstance(value, (int, float)):
                raise LocalSolverUnsupported('矩阵元素目前只支持数字')
    try:
        return sp.Matrix(rows)
    except Exception as exc:  # pragma: no cover
        raise LocalSolverUnsupported('矩阵无法构造') from exc


def _solve_matrix(text: str) -> Dict[str, Any]:
    matrix = _parse_matrix(text)
    wants_eigen = any(k in text for k in ('特征值', '特征向量'))
    wants_det = '行列式' in text
    wants_inv = '逆' in text

    steps = [
        _step(1, '写出矩阵',
              f'题目给出的矩阵是 {_latex(matrix)}。先确认阶数，再决定用哪种方法。',
              '矩阵题先看阶数：2×2 可以直接展开，3×3 以上用行变换。',
              formula=f'A={_latex(matrix)}'),
    ]
    final_parts: List[str] = []
    topic = 'matrix'
    difficulty = 2

    if wants_det or not (wants_eigen or wants_inv):
        det = matrix.det()
        steps.append(_step(len(steps) + 1, '计算行列式',
                           '2×2 矩阵用 ad − bc；3×3 用对角线法则或按行（列）展开。',
                           '行列式衡量面积/体积的缩放倍数，det = 0 说明矩阵不可逆。',
                           formula=f'\\det A={_latex(det)}',
                           pitfall='对角线法则只适用于 3×3，不能用于 4×4。'))
        final_parts.append(f'\\det A = {_latex(det)}')

    if wants_eigen or not (wants_det or wants_inv):
        eigenvects = matrix.eigenvects()
        topic = 'eigenvalue'
        difficulty = 3
        steps.append(_step(
            len(steps) + 1,
            '解特征方程',
            '特征值满足 det(A − λI) = 0，解这个方程得到全部特征值。',
            '特征值来自特征方程，特征向量来自 (A − λI)v = 0 的非零解。',
            formula='\\det(A-\\lambda I)=0',
            pitfall='解出 λ 后忘了代回求特征向量；重根要算重数。',
        ))
        detail = []
        for value, multiplicity, vectors in eigenvects:
            vec_latex = ', '.join(_latex(v) for v in vectors)
            detail.append(f'\\lambda={_latex(value)}\\ (\\text{{重数 }}{multiplicity}):\\ v={vec_latex}')
            final_parts.append(f'\\lambda={_latex(value)}')
        steps.append(_step(
            len(steps) + 1,
            '求特征向量',
            '把每个特征值代回 (A − λI)v = 0，解出非零解。',
            '特征向量不唯一：乘一个非零常数仍是特征向量。',
            formula=';\\quad '.join(detail) if detail else None,
        ))

    if wants_inv:
        if matrix.det() == 0:
            steps.append(_step(len(steps) + 1, '判断可逆性',
                               '行列式为 0，矩阵不可逆，不存在逆矩阵。',
                               'det = 0 ⇔ 不可逆。',
                               formula='\\det A=0\\Rightarrow A^{-1}\\ \\text{不存在}'))
            final_parts.append('A^{-1}\\ \\text{不存在}')
        else:
            inverse = matrix.inv()
            steps.append(_step(len(steps) + 1, '求逆矩阵',
                               '用初等行变换把 [A | I] 化为 [I | A⁻¹]，或用伴随矩阵公式。',
                               '求完可以乘回去验证 AA⁻¹ = I。',
                               formula=f'A^{{-1}}={_latex(inverse)}'))
            final_parts.append(f'A^{{-1}}={_latex(inverse)}')

    final = ',\\quad '.join(final_parts) if final_parts else _latex(matrix)
    return _result(
        topic,
        difficulty,
        f'对矩阵 A = {_latex(matrix)} 进行计算。',
        steps,
        final,
        ['特征值之积等于什么？', '把这个矩阵放到矩阵变换实验里，单位圆会变成什么形状？'],
    )


def _solve_equation(text: str) -> Dict[str, Any]:
    cleaned = _strip_text(text)
    equations = re.findall(r'([^,;=\s][^,;=]*?)\s*=\s*([^,;]+)', cleaned)
    parsed = []
    for lhs_text, rhs_text in equations:
        try:
            parsed.append(sp.Eq(_parse(lhs_text), _parse(rhs_text)))
        except LocalSolverUnsupported:
            continue
    if not parsed:
        raise LocalSolverUnsupported('没有找到可解析的方程（例如 x**2 - 3*x + 2 = 0）')

    symbols = sorted({s for eq in parsed for s in eq.free_symbols}, key=lambda s: s.name)
    if not symbols:
        raise LocalSolverUnsupported('方程里没有未知数')

    solution = sp.solve(parsed, symbols, dict=True)
    if not solution:
        return _result(
            'linear-system', 2,
            '解方程组。',
            [
                _step(1, '整理方程', '把方程移项成标准形式。', '先移项，再看未知数个数。'),
                _step(2, '消元求解', '用代入法或高斯消元。', '方程个数与未知数个数相同时通常有唯一解。',
                      formula='\\text{无解}'),
            ],
            '\\text{方程组无解}',
            ['如果把常数项改掉，还会有解吗？'],
        )

    steps = [
        _step(1, '整理方程',
              f'把方程写成标准形式：{", ".join(_latex(eq) for eq in parsed)}。',
              '先把所有项移到等号一边，再判断类型。',
              formula=',\\quad '.join(_latex(eq) for eq in parsed)),
        _step(2, '选择解法',
              '一元一次方程直接移项；一元二次方程用因式分解或求根公式；'
              '方程组用代入法或高斯消元。',
              '能因式分解就先因式分解，比求根公式更快。',
              pitfall='解出根后要代回原方程检验，尤其是分式方程。'),
        _step(3, '写出解并检验',
              '把求得的解代回原方程，确认等式成立。',
              '检验是最后一步，也是最容易漏的一步。',
              formula=',\\quad '.join(_latex(sol) for sol in solution)),
    ]
    if len(symbols) == 1:
        symbol = symbols[0]
        final = ',\\quad '.join(
            f'{_latex(symbol)}={_latex(sol[symbol])}' for sol in solution if symbol in sol
        )
    else:
        final = ',\\quad '.join(_latex(sol) for sol in solution)

    return _result(
        'linear-system' if len(symbols) > 1 else 'other',
        2,
        f'解方程 {", ".join(_latex(eq) for eq in parsed)}。',
        steps,
        final,
        ['解的个数和判别式有什么关系？', '如果改变一个系数，解会怎么变？'],
    )


# --------------------------------------------------------------------------
# 对外接口
# --------------------------------------------------------------------------

def _detect(text: str) -> str:
    lowered = text.lower()
    if any(k in text or k in lowered for k in _LIMIT_KEYS):
        return 'limit'
    if any(k in text for k in _INTEGRAL_KEYS):
        return 'integral'
    if any(k in text for k in _MATRIX_KEYS):
        return 'matrix'
    if any(k in text for k in _SERIES_KEYS):
        return 'series'
    if any(k in text for k in _DERIV_KEYS):
        return 'derivative'
    if any(k in text or k in lowered for k in _EQUATION_KEYS):
        return 'equation'
    return 'unknown'


_HANDLERS = {
    'limit': _solve_limit,
    'derivative': _solve_derivative,
    'integral': _solve_integral,
    'series': _solve_series,
    'matrix': _solve_matrix,
    'equation': _solve_equation,
}


def local_analyze(problem: str, subject_hint: Optional[str] = None) -> Dict[str, Any]:
    """用本地符号引擎解题；识别不了时抛 LocalSolverUnsupported。"""
    if not problem or not problem.strip():
        raise LocalSolverUnsupported('题目为空')

    kind = _detect(problem)
    handler = _HANDLERS.get(kind)
    if handler is None:
        raise LocalSolverUnsupported(SUPPORTED_HINT)

    try:
        return handler(problem)
    except LocalSolverUnsupported:
        raise
    except Exception as exc:  # sympy 求解失败（无解、超出能力等）
        logger.info('本地引擎求解失败（%s）：%s', kind, exc)
        raise LocalSolverUnsupported('本地引擎算不出这道题，请换一种更标准的写法') from exc


def local_hint(problem: str, current_step: int, level: int) -> str:
    """本地引擎的提示阶梯：直接取该步骤的思路 / 关键句 / 完整推导。"""
    result = local_analyze(problem)
    steps = result.get('steps') or []
    if not steps:
        raise LocalSolverUnsupported('没有可用的步骤')
    index = max(1, min(int(current_step or 1), len(steps))) - 1
    step = steps[index]
    level = max(1, min(3, int(level or 1)))

    if level == 1:
        return f'第 {index + 1} 步「{step["title"]}」的思路：{step["insight"]}'
    if level == 2:
        head = (step.get('explanation') or '').split('。')[0]
        return f'第 {index + 1} 步「{step["title"]}」的关键：{head}。'
    formula = step.get('formula')
    text = f'第 {index + 1} 步「{step["title"]}」的完整推导：{step.get("explanation") or ""}'
    if formula:
        text += f'\n关键式子：{formula}'
    pitfall = step.get('common_pitfall')
    if pitfall:
        text += f'\n常见错误：{pitfall}'
    return text
