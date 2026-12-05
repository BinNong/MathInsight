"""题库内容与主题映射测试"""
import json
from collections import Counter
from pathlib import Path

from app.services.question_bank_service import SOLVER_TOPIC_TO_QUIZ, get_question_bank


def _load():
    p = Path(__file__).resolve().parent.parent / 'app' / 'resources' / 'question_bank.json'
    return json.loads(p.read_text(encoding='utf-8'))


class TestQuestionBank:
    def test_covers_all_subjects(self):
        qs = _load()
        topics = {q['topic'] for q in qs}
        assert 'limit-calc' in topics and 'series' in topics  # 微积分
        assert {'matrix-basics', 'linear-systems', 'eigenvalues'} <= topics  # 线代
        assert {'probability-basics', 'distributions', 'central-limit', 'hypothesis-testing'} <= topics  # 概率

    def test_all_questions_well_formed(self):
        qs = _load()
        assert len(qs) >= 100
        ids = [q['id'] for q in qs]
        assert len(ids) == len(set(ids)), '题目 id 必须唯一'
        for q in qs:
            assert 0 <= q['answer'] < len(q['options']), q['id']
            assert len(q['options']) >= 2, q['id']
            assert q['explain'].strip(), q['id']

    def test_solver_mapping_resolves(self):
        bank = get_question_bank()
        for solver_topic in ('matrix', 'eigenvalue', 'linear-system', 'probability', 'distribution', 'hypothesis-test'):
            assert solver_topic in SOLVER_TOPIC_TO_QUIZ
            assert len(bank.similar(solver_topic, count=2)) >= 1


class TestQuestionBankInvariants:
    """题库内容不变量：结构完整、相似题真实存在、题量充足。"""

    def test_ids_unique(self):
        qs = _load()
        ids = [q['id'] for q in qs]
        assert len(ids) == len(set(ids)), '题目 id 必须唯一'

    def test_answer_index_valid(self):
        for q in _load():
            assert isinstance(q['options'], list) and len(q['options']) >= 2, q['id']
            assert isinstance(q['answer'], int), q['id']
            assert 0 <= q['answer'] < len(q['options']), q['id']

    def test_explain_non_empty(self):
        for q in _load():
            assert isinstance(q['explain'], str) and q['explain'].strip(), q['id']

    def test_steps_present(self):
        for q in _load():
            steps = q.get('steps')
            assert isinstance(steps, list) and len(steps) >= 1, q['id']
            assert all(isinstance(s, str) and s.strip() for s in steps), q['id']
            assert 2 <= len(steps) <= 4, q['id']

    def test_key_idea_pitfall_formula_present(self):
        for q in _load():
            for field in ('keyIdea', 'pitfall', 'formula'):
                value = q.get(field)
                assert isinstance(value, str) and value.strip(), f"{q['id']}: {field} 缺失"

    def test_related_ids_exist_same_topic_and_not_self(self):
        qs = _load()
        by_id = {q['id']: q for q in qs}
        for q in qs:
            related = q.get('related')
            assert isinstance(related, list) and len(related) >= 2, q['id']
            assert q['id'] not in related, f"{q['id']}: related 不能包含自身"
            for rid in related:
                assert rid in by_id, f"{q['id']}: related 指向不存在的题 {rid}"
                assert by_id[rid]['topic'] == q['topic'], f"{q['id']}: related {rid} 跨知识点"

    def test_each_topic_has_enough_questions(self):
        counts = Counter(q['topic'] for q in _load())
        for topic, count in counts.items():
            assert count >= 18, f'{topic} 题量不足：{count}'
        assert sum(counts.values()) >= 250, f'题库总量不足：{sum(counts.values())}'

    def test_difficulty_levels_cover_all_three(self):
        for q in _load():
            assert q['difficulty'] in (1, 2, 3), q['id']


class TestSimilarQuestions:
    """相似题检索行为。"""

    def test_prefers_related_of_excluded_question(self):
        bank = get_question_bank()
        excluded = 'lc-1'
        source = bank.by_id(excluded)
        assert source is not None
        result = bank.similar('limit', count=3, exclude=excluded)
        returned = [r['id'] for r in result]
        for rid in source['related']:
            if rid != excluded:
                assert rid in returned, f'应优先返回 related 中的 {rid}'

    def test_exclude_accepts_single_id_and_list(self):
        bank = get_question_bank()
        single = bank.similar('limit', count=3, exclude='lc-1')
        assert all(r['id'] != 'lc-1' for r in single)
        listed = bank.similar('limit', count=3, exclude=['lc-1', 'lc-2'])
        ids = [r['id'] for r in listed]
        assert 'lc-1' not in ids and 'lc-2' not in ids

    def test_exclude_none_keeps_behaviour(self):
        bank = get_question_bank()
        result = bank.similar('matrix', count=3)
        assert len(result) == 3
        assert all(r['source'] == 'bank' for r in result)

    def test_result_carries_new_fields(self):
        bank = get_question_bank()
        for item in bank.similar('probability', count=2):
            assert isinstance(item['steps'], list) and item['steps']
            assert item['keyIdea'].strip()
            assert item['pitfall'].strip()
            assert isinstance(item['related'], list) and item['related']
            assert item['formula'].strip()

    def test_rotation_avoids_repeating_same_batch(self):
        bank = get_question_bank()
        first = [r['id'] for r in bank.similar('integral', count=3)]
        second = [r['id'] for r in bank.similar('integral', count=3)]
        assert first != second, '连续两次检索应轮转到不同的题'
