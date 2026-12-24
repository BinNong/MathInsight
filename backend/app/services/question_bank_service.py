"""结构化题库服务：让解题助手的相似题从真实题库检索，而非 LLM 现编。"""
import json
import logging
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Union

logger = logging.getLogger(__name__)

_BANK_PATH = Path(__file__).resolve().parent.parent / 'resources' / 'question_bank.json'

# 解题助手主题 → 题库知识点
SOLVER_TOPIC_TO_QUIZ = {
    'limit': ['limit-calc', 'limit-continuity'],
    'derivative': ['deriv-calc', 'deriv-app'],
    'integral': ['integral-indef', 'integral-def', 'integral-app'],
    'taylor': ['series'],
    'series': ['series', 'fourier-series'],
    'matrix': ['matrix-basics', 'vector-space'],
    'linear-system': ['linear-systems', 'vector-space'],
    'eigenvalue': ['eigenvalues', 'orthogonal-svd'],
    'probability': ['probability-basics', 'conditional-probability'],
    'distribution': ['distributions'],
    'hypothesis-test': ['hypothesis-testing', 'estimation', 'regression-anova'],
    # 解题助手自己的标签（solver_service.VALID_TOPICS）对应到题库主题
    'differential-equation': ['ode'],
    'multivariate': ['multivariable'],
    'vector-field': ['vector-calculus'],
    'line-integral': ['vector-calculus'],
    'surface-integral': ['vector-calculus'],
    'optimization': ['deriv-app', 'multivariable'],
}

# exclude 允许传单个 id 或 id 列表（保持向后兼容）
ExcludeArg = Union[str, None, Sequence[str], Iterable[str]]


# 题库主题中文名（与前端 world2d/data/questions.ts 的 TOPICS 保持一致），
# 供掌握度、自适应练习与班级周报展示。
TOPIC_LABELS: Dict[str, str] = {
    'limit-calc': '极限计算',
    'limit-continuity': '连续与间断',
    'deriv-calc': '求导法则',
    'deriv-app': '导数应用',
    'integral-indef': '不定积分',
    'integral-def': '定积分',
    'series': '级数初步',
    'matrix-basics': '矩阵与行列式',
    'linear-systems': '线性方程组',
    'eigenvalues': '特征值与特征向量',
    'probability-basics': '概率基础',
    'distributions': '随机变量与分布',
    'central-limit': '中心极限定理',
    'hypothesis-testing': '假设检验',
    'integral-app': '定积分的应用',
    'ode': '微分方程',
    'fourier-series': '傅里叶级数',
    'multivariable': '多元函数与极值',
    'vector-calculus': '向量场与场论',
    'vector-space': '秩、线性相关性与基维数',
    'orthogonal-svd': '正交化与奇异值分解',
    'conditional-probability': '条件概率与贝叶斯',
    'estimation': '参数估计与置信区间',
    'regression-anova': '回归与方差分析',
    'markov-chain': '马尔可夫链',
    'basic-functions': '函数与初等函数',
    'trigonometry': '三角函数',
    'exp-log': '指数与对数',
    'sequences': '数列',
}


class QuestionBank:
    def __init__(self) -> None:
        self._questions: List[Dict[str, Any]] = []
        self._by_id: Dict[str, Dict[str, Any]] = {}
        self._rotation = 0
        try:
            with _BANK_PATH.open(encoding='utf-8') as fh:
                self._questions = json.load(fh)
        except (OSError, ValueError):
            logger.exception('加载题库失败：%s', _BANK_PATH)
            self._questions = []
        self._by_id = {
            q['id']: q for q in self._questions if isinstance(q, dict) and 'id' in q
        }

    @property
    def size(self) -> int:
        return len(self._questions)

    @property
    def topic_ids(self) -> set[str]:
        """题库中出现的全部主题 id（供班级任务校验主题引用）。"""
        return {
            str(q['topic'])
            for q in self._questions
            if isinstance(q, dict) and q.get('topic')
        }

    def all_questions(self) -> List[Dict[str, Any]]:
        """返回题库全部原始题目（只读用途，调用方不修改）。"""
        return list(self._questions)

    def by_topics(self, topics: List[str]) -> List[Dict[str, Any]]:
        wanted = set(topics)
        return [q for q in self._questions if q.get('topic') in wanted]

    def by_id(self, question_id: str) -> Optional[Dict[str, Any]]:
        """按 id 取原始题目；不存在返回 None。"""
        return self._by_id.get(question_id)

    @staticmethod
    def _normalize_exclude(exclude: ExcludeArg) -> List[str]:
        """把 exclude 规整成 id 列表：支持单个 id、id 列表或 None。"""
        if exclude is None:
            return []
        if isinstance(exclude, str):
            return [exclude]
        if isinstance(exclude, dict):  # 容错：误传整题
            qid = exclude.get('id')
            return [qid] if isinstance(qid, str) else []
        try:
            return [str(qid) for qid in exclude]
        except TypeError:
            return []

    def _preferred(self, excluded: List[str], pool: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """被排除题 related 字段指定的相似题（题库里的真实关联）。"""
        allowed = {q.get('id') for q in pool}
        picked: List[Dict[str, Any]] = []
        for qid in excluded:
            source = self._by_id.get(qid)
            if not source:
                continue
            for rid in source.get('related') or []:
                candidate = self._by_id.get(rid)
                if not candidate or rid in excluded or rid not in allowed:
                    continue
                if any(c['id'] == rid for c in picked):
                    continue
                picked.append(candidate)
        return picked

    def _graded_pool(self, pool: List[Dict[str, Any]]) -> List[Dict[str, Any]]:
        """按难度梯度（基础→进阶→挑战）排序，并在同难度内做轮转，避免每次同一批。"""
        bands: Dict[int, List[Dict[str, Any]]] = {1: [], 2: [], 3: []}
        for q in pool:
            bands.setdefault(int(q.get('difficulty', 2)), []).append(q)
        ordered: List[Dict[str, Any]] = []
        for difficulty in (1, 2, 3):
            band = bands.get(difficulty) or []
            if not band:
                continue
            band = sorted(band, key=lambda q: q.get('id', ''))
            offset = self._rotation % len(band)
            ordered.extend(band[offset:] + band[:offset])
        return ordered

    def similar(
        self,
        topic: str,
        count: int = 3,
        exclude: ExcludeArg = None,
    ) -> List[Dict[str, Any]]:
        """按主题检索相似题，返回带答案与完整解析的规范结构。

        - 优先返回被排除题 related 字段指定的相似题；
        - 不足时按难度梯度补齐，并在同难度内轮转，避免每次都返回同一批；
        - exclude 支持单个 id 或 id 列表。
        """
        count = max(1, int(count))
        quiz_topics = SOLVER_TOPIC_TO_QUIZ.get(topic, [])
        pool = self.by_topics(quiz_topics)
        excluded = self._normalize_exclude(exclude)
        if excluded:
            pool = [q for q in pool if q.get('id') not in excluded]
        if not pool:
            return []

        selected = self._preferred(excluded, pool)
        remaining = count - len(selected)
        if remaining > 0:
            chosen_ids = {q['id'] for q in selected}
            rest = [q for q in pool if q.get('id') not in chosen_ids]
            graded = self._graded_pool(rest)
            selected.extend(graded[:remaining])
            self._rotation += max(0, remaining)
        selected = selected[:count]
        return [self._to_public(q) for q in selected]

    @staticmethod
    def _to_public(q: Dict[str, Any]) -> Dict[str, Any]:
        """统一对外结构，附带 steps / keyIdea / pitfall / related / formula。"""
        return {
            'id': q['id'],
            'problem': q['q'],
            'topic': q['topic'],
            'difficulty': q.get('difficulty', 2),
            'options': q.get('options', []),
            'answer': q.get('answer'),
            'explanation': q.get('explain', ''),
            'steps': list(q.get('steps') or []),
            'keyIdea': q.get('keyIdea', ''),
            'pitfall': q.get('pitfall', ''),
            'related': list(q.get('related') or []),
            'formula': q.get('formula', ''),
            'source': 'bank',
        }


_bank: Optional[QuestionBank] = None


def get_question_bank() -> QuestionBank:
    global _bank
    if _bank is None:
        _bank = QuestionBank()
    return _bank
