"""本地符号解题引擎测试。

重点验证一件事：没有配置 LLM 密钥时，解题助手给出的是解答而不是一句配置错误。
"""
from unittest.mock import patch

import pytest

from app.config import Config
from app.services.solver_local import LocalSolverUnsupported, local_analyze, local_hint


class TestLocalAnalyze:
    def test_limit(self):
        result = local_analyze('求极限 lim(x→0) sin(x)/x。')
        assert result['topic'] == 'limit'
        assert result['engine'] == 'local'
        assert result['final_answer'].rstrip().endswith('= 1')

    def test_limit_at_infinity(self):
        result = local_analyze('求 lim(x→∞) (1 + 1/x)**x')
        assert result['final_answer'].rstrip().endswith('= e')

    def test_limit_does_not_exist(self):
        result = local_analyze('求 lim(x→0) 1/x')
        assert '不存在' in result['final_answer']

    def test_latex_limit(self):
        result = local_analyze(r'\lim_{x \to 0} \frac{\sin x}{x}')
        assert result['topic'] == 'limit'
        assert result['final_answer'].rstrip().endswith('= 1')

    def test_derivative_extrema(self):
        result = local_analyze('求函数 f(x) = x**3 - 3x 的极值点，并判断是极大值还是极小值。')
        assert result['topic'] == 'derivative'
        assert '极大值' in result['final_answer']
        assert '极小值' in result['final_answer']

    def test_definite_integral(self):
        result = local_analyze('计算 ∫_0^1 x**2 dx')
        assert result['topic'] == 'integral'
        assert '1}{3}' in result['final_answer'] or '1/3' in result['final_answer']

    def test_indefinite_integral_has_constant(self):
        result = local_analyze('求不定积分 ∫ sin(x) dx')
        assert '+ C' in result['final_answer']

    def test_taylor_expansion(self):
        result = local_analyze('把 sin(x) 在 x = 0 处展开到 5 阶')
        assert result['topic'] == 'taylor'
        assert 'x^{5}' in result['final_answer']

    def test_matrix_eigenvalues(self):
        result = local_analyze('计算矩阵 A = [[1, 2], [3, 4]] 的特征值与特征向量。')
        assert result['topic'] == 'eigenvalue'
        assert 'lambda' in result['final_answer']

    def test_matrix_determinant(self):
        result = local_analyze('求矩阵 [[1, 2], [3, 4]] 的行列式')
        assert '-2' in result['final_answer']

    def test_equation_roots(self):
        result = local_analyze('解方程 x**2 - 3*x + 2 = 0')
        assert 'x=1' in result['final_answer']
        assert 'x=2' in result['final_answer']

    def test_linear_system(self):
        result = local_analyze('解方程组 x + y = 3, x - y = 1')
        assert result['topic'] == 'linear-system'

    def test_unsupported_problem_raises(self):
        with pytest.raises(LocalSolverUnsupported):
            local_analyze('设 X ~ N(0, 1)，求 P(X > 1.96)。')

    def test_rejects_code_injection(self):
        with pytest.raises(LocalSolverUnsupported):
            local_analyze("求 f(x) = __import__('os').system('ls') 的导数")

    def test_matrix_rejects_non_numeric_entries(self):
        with pytest.raises(LocalSolverUnsupported):
            local_analyze("求矩阵 [[1, __import__('os')], [3, 4]] 的行列式")

    def test_result_shape_matches_llm_contract(self):
        result = local_analyze('求极限 lim(x→0) sin(x)/x。')
        for key in (
            'topic', 'difficulty', 'restatement', 'prerequisites', 'steps',
            'final_answer', 'follow_up_questions', 'visualization_suggestions',
        ):
            assert key in result, key
        assert 1 <= result['difficulty'] <= 5
        assert result['prerequisites']
        assert result['follow_up_questions']
        for index, step in enumerate(result['steps'], start=1):
            assert step['index'] == index
            assert step['title'] and step['explanation'] and step['insight']


class TestLocalHint:
    def test_hint_levels_grow(self):
        problem = '求函数 f(x) = x**3 - 3x 的极值点'
        level1 = local_hint(problem, 2, 1)
        level2 = local_hint(problem, 2, 2)
        level3 = local_hint(problem, 2, 3)
        assert '第 2 步' in level1
        assert len(level1) < len(level2) <= len(level3) + 1

    def test_hint_step_out_of_range_is_clamped(self):
        hint = local_hint('求 f(x) = x**2 的导数', 99, 1)
        assert '第 3 步' in hint


class TestAnalyzeEndpointFallback:
    """没有 LLM 密钥时，接口必须给出解答而不是只报错。"""

    def test_analyze_without_api_key_uses_local_engine(self, client):
        with patch.object(Config, 'get_llm_api_key', return_value=''):
            response = client.post('/api/solver/analyze', json={'problem': '求极限 lim(x→0) sin(x)/x。'})
        assert response.status_code == 200
        data = response.get_json()
        assert data['success'] is True
        assert data['data']['engine'] == 'local'
        assert data['data']['steps']

    def test_analyze_without_api_key_unsupported_gives_guidance(self, client):
        with patch.object(Config, 'get_llm_api_key', return_value=''):
            response = client.post('/api/solver/analyze', json={'problem': '设 X ~ N(0, 1)，求 P(X > 1.96)。'})
        assert response.status_code == 503
        data = response.get_json()
        assert data['success'] is False
        # 引导要告诉学生怎么改写，而不是甩一句「未配置 API 密钥」
        assert 'lim(x→0)' in data['error']

    def test_hint_without_api_key_uses_local_engine(self, client):
        with patch.object(Config, 'get_llm_api_key', return_value=''):
            response = client.post('/api/solver/hint', json={
                'problem': '求 f(x) = x**2 的导数',
                'current_step': 2,
                'level': 1,
            })
        assert response.status_code == 200
        data = response.get_json()
        assert data['success'] is True
        assert '第 2 步' in data['data']['hint']
