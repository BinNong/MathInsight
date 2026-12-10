# -*- coding: utf-8 -*-
"""
向量场接口对含奇点场（singular field）的健壮性回归测试。

覆盖 4 个已知缺陷：
1. /greens-theorem    含奇点的场除零（500 / NaN）
2. /path-independence 非保守场做路径无关性检验时数组越界
3. /conservative      含奇点的场被误判为保守场
4. /potential-contour 含奇点的场只给笼统失败，没有明确的中文提示
"""
import math

import pytest

from app.services.vector_field_service import VectorFieldService

# 经典涡旋场：F = (-y/(x^2+y^2), x/(x^2+y^2))，在原点有奇点
SINGULAR_P = '-y/(x**2 + y**2)'
SINGULAR_Q = 'x/(x**2 + y**2)'

# 奇点在 (3, 0)，单位圆区域（半径 1）不含该奇点
OFF_REGION_P = '-y/((x-3)**2 + y**2)'
OFF_REGION_Q = 'x/((x-3)**2 + y**2)'

LEAKED_INTERNAL = (
    'float division by zero',
    'list assignment index out of range',
    'ZeroDivisionError',
    'IndexError',
    'Traceback',
)


def _assert_no_non_finite(payload):
    """响应里不允许出现 NaN / Infinity。"""
    def walk(node):
        if isinstance(node, float):
            assert math.isfinite(node), f'响应中出现非有限浮点数: {node}'
        elif isinstance(node, dict):
            for value in node.values():
                walk(value)
        elif isinstance(node, list):
            for value in node:
                walk(value)

    walk(payload)


def _assert_chinese(text):
    """错误提示必须是中文，且不能泄漏内部异常信息。"""
    assert isinstance(text, str) and text
    assert any(0x4E00 <= ord(ch) <= 0x9FFF for ch in text), f'错误提示不是中文: {text}'
    for leaked in LEAKED_INTERNAL:
        assert leaked not in text, f'错误提示泄漏了内部信息: {text}'


# ============ 缺陷 1：/greens-theorem ============

def test_greens_theorem_with_singular_field_returns_structured_chinese_error(client):
    """含奇点的场做格林公式验证时，不再除零，而是返回结构化的中文错误。"""
    resp = client.post('/api/vector-field/greens-theorem', json={
        'P': SINGULAR_P,
        'Q': SINGULAR_Q,
        'region_type': 'circle',
        'region_params': {'radius': 1},
    })

    assert resp.status_code in (200, 400)
    body = resp.get_json()
    _assert_no_non_finite(body)
    assert body['success'] is False
    _assert_chinese(body['error'])
    assert '奇点' in body['error']


def test_greens_theorem_singularity_outside_region_still_verifies(client):
    """奇点落在区域之外时，格林公式照常验证，且结果正确。"""
    resp = client.post('/api/vector-field/greens-theorem', json={
        'P': OFF_REGION_P,
        'Q': OFF_REGION_Q,
        'region_type': 'circle',
        'region_params': {'radius': 1},
    })

    assert resp.status_code == 200
    body = resp.get_json()
    _assert_no_non_finite(body)
    assert body['success'] is True, body.get('error')
    theorem = body['greens_theorem']
    assert math.isfinite(theorem['left_side']['value'])
    assert math.isfinite(theorem['right_side']['value'])
    assert theorem['is_verified'] is True
    # 圆周积分 = 2*pi/sqrt(100-36) = pi/4
    assert theorem['left_side']['value'] == pytest.approx(math.pi / 4, rel=1e-3)
    assert theorem['right_side']['value'] == pytest.approx(math.pi / 4, rel=1e-3)


def test_greens_theorem_regular_field_unchanged(client):
    """普通场（无奇点）的成功响应结构保持不变。"""
    resp = client.post('/api/vector-field/greens-theorem', json={
        'P': '-y',
        'Q': 'x',
        'region_type': 'circle',
        'region_params': {'radius': 1},
    })

    assert resp.status_code == 200
    body = resp.get_json()
    assert body['success'] is True, body.get('error')
    assert body['greens_theorem']['left_side']['value'] == pytest.approx(2 * math.pi, rel=1e-6)
    assert body['greens_theorem']['right_side']['value'] == pytest.approx(2 * math.pi, rel=1e-6)
    assert body['greens_theorem']['is_verified'] is True
    assert 'boundary' in body and 'region' in body


# ============ 缺陷 2：/path-independence ============

def test_path_independence_on_non_conservative_field_does_not_crash(client):
    """非保守场做路径无关性检验时不再数组越界，而是给出结论。"""
    resp = client.post('/api/vector-field/path-independence', json={
        'P': '-y',
        'Q': 'x',
        'start_point': [0, 0],
        'end_point': [1, 1],
    })

    assert resp.status_code in (200, 400)
    body = resp.get_json()
    _assert_no_non_finite(body)
    assert 'list assignment index out of range' not in str(body)
    assert body['success'] is True, body.get('error')
    assert body['is_conservative'] is False
    assert body['is_independent'] is False
    assert len(body['integrals']) == 3
    for item in body['integrals']:
        assert math.isfinite(item['value'])


def test_path_independence_on_conservative_field_reports_independent(client):
    """保守场（旋度为零、无奇点）应判为路径无关。"""
    resp = client.post('/api/vector-field/path-independence', json={
        'P': '2*x',
        'Q': '2*y',
        'start_point': [0, 0],
        'end_point': [1, 1],
    })

    assert resp.status_code == 200
    body = resp.get_json()
    _assert_no_non_finite(body)
    assert body['success'] is True, body.get('error')
    assert body['is_conservative'] is True
    assert body['is_independent'] is True


def test_path_independence_through_singular_point_returns_chinese_error(client):
    """路径经过奇点时线积分不存在，返回明确的中文错误。"""
    resp = client.post('/api/vector-field/path-independence', json={
        'P': SINGULAR_P,
        'Q': SINGULAR_Q,
        'start_point': [0, 0],
        'end_point': [1, 1],
    })

    assert resp.status_code in (200, 400)
    body = resp.get_json()
    _assert_no_non_finite(body)
    assert body['success'] is False
    _assert_chinese(body['error'])
    assert '奇点' in body['error']


# ============ 缺陷 3：/conservative ============

def test_conservative_rejects_field_with_singularity(client):
    """含奇点的场即使旋度恒为零，也不能判为保守场。"""
    resp = client.post('/api/vector-field/conservative', json={
        'P': SINGULAR_P,
        'Q': SINGULAR_Q,
    })

    assert resp.status_code == 200
    body = resp.get_json()
    _assert_no_non_finite(body)
    assert body['success'] is True
    assert body['is_conservative'] is False
    _assert_chinese(body['message'])
    assert '奇点' in body['message']


def test_conservative_still_accepts_regular_gradient_field(client):
    """普通梯度场仍然被正确判为保守场。"""
    resp = client.post('/api/vector-field/conservative', json={
        'P': '2*x',
        'Q': '2*y',
    })

    assert resp.status_code == 200
    body = resp.get_json()
    assert body['success'] is True
    assert body['is_conservative'] is True
    assert body['curl_expression'] == '0'


def test_conservative_rejects_field_with_nonzero_curl(client):
    """旋度不为零的场仍然被正确判为非保守场。"""
    resp = client.post('/api/vector-field/conservative', json={
        'P': '-y',
        'Q': 'x',
    })

    assert resp.status_code == 200
    body = resp.get_json()
    assert body['success'] is True
    assert body['is_conservative'] is False


def test_find_potential_refuses_singular_field(client):
    """含奇点的场不给出势函数。"""
    resp = client.post('/api/vector-field/potential', json={
        'P': SINGULAR_P,
        'Q': SINGULAR_Q,
    })

    assert resp.status_code in (200, 400)
    body = resp.get_json()
    _assert_no_non_finite(body)
    assert body['is_conservative'] is False
    assert body.get('potential_function') is None
    _assert_chinese(body.get('error', ''))


# ============ 缺陷 4：/potential-contour ============

def test_potential_contour_with_singular_field_returns_chinese_error(client):
    """含奇点的场请求势函数等值线时，返回明确的中文错误而不是笼统失败。"""
    resp = client.post('/api/vector-field/potential-contour', json={
        'P': SINGULAR_P,
        'Q': SINGULAR_Q,
        'x_range': [-3, 3],
        'y_range': [-3, 3],
    })

    assert resp.status_code in (200, 400)
    body = resp.get_json()
    _assert_no_non_finite(body)
    assert body['success'] is False
    _assert_chinese(body['error'])
    assert '奇点' in body['error']
    assert '保守场' in body['error']


def test_potential_contour_regular_field_still_works(client):
    """普通保守场的等值线响应结构保持不变。"""
    resp = client.post('/api/vector-field/potential-contour', json={
        'P': '2*x',
        'Q': '2*y',
        'x_range': [-3, 3],
        'y_range': [-3, 3],
    })

    assert resp.status_code == 200
    body = resp.get_json()
    _assert_no_non_finite(body)
    assert body['success'] is True, body.get('error')
    assert body['potential_function']
    assert len(body['x']) == len(body['y']) == len(body['z'])
    assert len(body['levels']) == 15


# ============ 服务层：数值健壮性 ============

def test_service_greens_theorem_never_returns_nan_for_singular_field():
    """服务层直接调用时也不返回 NaN / Infinity。"""
    result = VectorFieldService.verify_greens_theorem(SINGULAR_P, SINGULAR_Q, 'circle', {'radius': 1})
    assert result['success'] is False
    assert '奇点' in result['error']


def test_service_is_conservative_detects_singularity():
    analysis = VectorFieldService.is_conservative(SINGULAR_P, SINGULAR_Q)
    assert analysis['success'] is True
    assert analysis['is_conservative'] is False
    assert '奇点' in analysis['message']


def test_service_is_conservative_keeps_smooth_field_conservative():
    """分母恒不为零的旋度为零场仍然判为保守场（不误报）。"""
    analysis = VectorFieldService.is_conservative('2*x/(x**2 + y**2 + 1)', '2*y/(x**2 + y**2 + 1)')
    assert analysis['success'] is True
    assert analysis['is_conservative'] is True


def test_service_is_conservative_accepts_tiny_but_nonzero_denominator():
    """分母几乎为零但并不为零时，不能误判成奇点。"""
    analysis = VectorFieldService.is_conservative(
        '2*x/(x**2 + y**2 + 1e-6)', '2*y/(x**2 + y**2 + 1e-6)')
    assert analysis['success'] is True
    assert analysis['is_conservative'] is True


def test_service_is_conservative_detects_singularity_away_from_origin():
    """奇点不在原点时同样能检出（定义域仍不单连通）。"""
    analysis = VectorFieldService.is_conservative(
        '-(y-5)/((x-5)**2 + (y-5)**2)', '(x-5)/((x-5)**2 + (y-5)**2)')
    assert analysis['success'] is True
    assert analysis['is_conservative'] is False
    assert '奇点' in analysis['message']
