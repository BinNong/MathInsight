import json
import os

import pytest


class TestHealthEndpoint:
    def test_health_check(self, client):
        response = client.get('/api/health')
        assert response.status_code == 200
        data = response.get_json()
        assert data['status'] == 'ok'


class TestCalculusEndpoints:
    def test_derivative_tangent(self, client):
        response = client.post('/api/calculus/derivative/tangent', json={
            'function': 'x**2',
            'x0': 2,
            'domain_range': [0, 4]
        })
        assert response.status_code == 200
        data = response.get_json()
        assert data['success'] is True
        assert abs(data['data']['derivative']['value'] - 4.0) < 1e-10

    def test_epsilon_delta(self, client):
        response = client.post('/api/calculus/limit/epsilon-delta', json={
            'function': 'x**2',
            'x0': 2,
            'L': 4,
            'epsilon': 0.5,
            'domain_range': [0, 4]
        })
        assert response.status_code == 200
        data = response.get_json()
        assert data['success'] is True
        assert data['data']['delta_values']['delta'] > 0

    def test_sequence_limit(self, client):
        response = client.post('/api/calculus/limit/sequence', json={
            'sequence': '1/n',
            'epsilon': 0.2,
            'max_terms': 20,
        })
        assert response.status_code == 200
        data = response.get_json()['data']
        assert abs(data['limit'] - 0.0) < 1e-12
        assert data['assumed'] is False
        assert data['exists'] is True
        # a_5 = 0.2 不小于 ε，a_6 起全部小于 ε，所以最小 N 是 6
        assert data['N'] == 6
        assert len(data['terms']) == 20

    def test_sequence_limit_oscillating_convergent(self, client):
        # (-1)**n/n 震荡但收敛：sp.limit 算不出，limit_seq 可以
        data = client.post('/api/calculus/limit/sequence', json={
            'sequence': '(-1)**n/n', 'epsilon': 0.2, 'max_terms': 10,
        }).get_json()['data']
        assert abs(data['limit'] - 0.0) < 1e-12
        assert data['exists'] is True

    def test_sequence_limit_divergent(self, client):
        data = client.post('/api/calculus/limit/sequence', json={
            'sequence': '(-1)**n', 'epsilon': 0.2, 'max_terms': 10,
        }).get_json()['data']
        assert data['has_limit'] is False
        assert data['exists'] is False
        assert data['N'] is None

    def test_sequence_limit_assumed_wrong_limit(self, client):
        # 手填一个错的极限值：应找不到 N，最后一个反例落在扫描范围末尾
        data = client.post('/api/calculus/limit/sequence', json={
            'sequence': '1/n', 'epsilon': 0.2, 'max_terms': 10, 'limit': 0.5,
        }).get_json()['data']
        assert data['assumed'] is True
        assert data['exists'] is False
        assert abs(data['computed_limit'] - 0.0) < 1e-12
        assert data['last_violation']['n'] == data['scan_terms']

    def test_sequence_limit_rejects_nonpositive_epsilon(self, client):
        resp = client.post('/api/calculus/limit/sequence', json={
            'sequence': '1/n', 'epsilon': 0,
        })
        assert resp.status_code == 400

    def test_sequence_limit_rejects_unknown_variable(self, client):
        resp = client.post('/api/calculus/limit/sequence', json={
            'sequence': '1/k', 'epsilon': 0.2,
        })
        assert resp.status_code == 400

    def test_secant_non_differentiable_returns_valid_json(self, client):
        # abs(x) 在 0 处不可导：切线斜率算出来是 NaN，响应必须仍是合法 JSON
        response = client.post('/api/calculus/derivative/secant-approximation', json={
            'function': 'abs(x)',
            'x0': 0,
            'h_values': [1.0, -1.0, 0.5, -0.5],
            'domain_range': [-2, 2],
        })
        assert response.status_code == 200
        body = json.loads(response.data)  # 非法 JSON 会在这里抛错
        assert body['success'] is True
        assert body['data']['animation']['target_slope'] is None
        assert len(body['data']['secants']) == 4

    def test_tangent_non_differentiable_returns_valid_json(self, client):
        response = client.post('/api/calculus/derivative/tangent', json={
            'function': 'abs(x)', 'x0': 0, 'domain_range': [-2, 2],
        })
        assert response.status_code == 200
        body = json.loads(response.data)
        assert body['success'] is True

    def test_tangent_abs_at_differentiable_point(self, client):
        # abs(x) 在 2 处可导，但 sympy 给不出符号导数；接口应回退到数值差商而不是报错
        response = client.post('/api/calculus/derivative/tangent', json={
            'function': 'abs(x)', 'x0': 2, 'domain_range': [-1, 4],
        })
        assert response.status_code == 200
        body = json.loads(response.data)
        assert abs(body['data']['tangent_line']['slope'] - 1.0) < 1e-4

    def test_verify_delta(self, client):
        # 足够小的 δ 应验证通过，过大的 δ 应失败并有反例
        small = client.post('/api/calculus/limit/verify-delta', json={
            'function': 'x**2', 'x0': 2, 'L': 4, 'epsilon': 0.5, 'delta': 0.1,
        }).get_json()
        assert small['success'] is True
        assert small['data']['valid'] is True

        large = client.post('/api/calculus/limit/verify-delta', json={
            'function': 'x**2', 'x0': 2, 'L': 4, 'epsilon': 0.5, 'delta': 2.0,
        }).get_json()
        assert large['data']['valid'] is False
        assert len(large['data']['violations']) > 0

    def test_verify_delta_rejects_nonpositive(self, client):
        resp = client.post('/api/calculus/limit/verify-delta', json={
            'function': 'x**2', 'x0': 2, 'L': 4, 'epsilon': 0.5, 'delta': 0,
        })
        assert resp.status_code == 400

    def test_invalid_expression(self, client):
        response = client.post('/api/calculus/derivative/tangent', json={
            'function': '__import__("os")',
            'x0': 2,
            'domain_range': [0, 4]
        })
        assert response.status_code == 400
        data = response.get_json()
        assert data['success'] is False


class TestLinearAlgebraEndpoints:
    def test_matrix_transform(self, client):
        response = client.post('/api/linear-algebra/matrix-transform', json={
            'matrix': [2, 0, 0, 2]
        })
        assert response.status_code == 200
        data = response.get_json()
        assert data['success'] is True
        assert abs(data['data']['determinant']['value'] - 4.0) < 1e-10

    def test_invalid_matrix(self, client):
        response = client.post('/api/linear-algebra/matrix-transform', json={
            'matrix': [1, 2, 3]
        })
        assert response.status_code == 400


class TestProbabilityEndpoints:
    def test_lln_simulate(self, client):
        response = client.post('/api/probability/lln/simulate', json={
            'experiment_type': 'coin',
            'p': 0.5,
            'sample_size': 1000
        })
        assert response.status_code == 200
        data = response.get_json()
        assert data['success'] is True
        assert len(data['data']['cumulative_means']) == 1000

    def test_invalid_probability(self, client):
        response = client.post('/api/probability/lln/simulate', json={
            'experiment_type': 'coin',
            'p': 1.5,
            'sample_size': 100
        })
        assert response.status_code == 400

    def test_clt_simulate(self, client):
        response = client.post('/api/probability/clt/simulate', json={
            'distribution': 'bernoulli',
            'params': {'p': 0.5},
            'sample_size': 30,
            'num_samples': 500,
            'seed': 42
        })
        assert response.status_code == 200
        data = response.get_json()
        assert data['success'] is True
        assert len(data['data']['sample_means']) == 500

    def test_distribution_simulate(self, client):
        response = client.post('/api/probability/distribution/simulate', json={
            'distribution': 'normal',
            'params': {'mu': 0, 'sigma': 1},
            'sample_size': 1000,
            'seed': 42
        })
        assert response.status_code == 200
        data = response.get_json()
        assert data['success'] is True
        assert len(data['data']['samples']) == 1000

    def test_distribution_presets(self, client):
        response = client.get('/api/probability/distribution/presets')
        assert response.status_code == 200
        data = response.get_json()
        assert data['success'] is True
        assert 'distributions' in data['data']

    def test_clt_rejects_invalid_probability(self, client):
        response = client.post('/api/probability/clt/simulate', json={
            'distribution': 'bernoulli',
            'params': {'p': 1.5},
            'sample_size': 30,
            'num_samples': 500
        })
        assert response.status_code == 400
        data = response.get_json()
        assert data['success'] is False

    def test_distribution_rejects_invalid_normal_sigma(self, client):
        response = client.post('/api/probability/distribution/simulate', json={
            'distribution': 'normal',
            'params': {'mu': 0, 'sigma': -1},
            'sample_size': 1000
        })
        assert response.status_code == 400
        data = response.get_json()
        assert data['success'] is False

    def test_distribution_rejects_invalid_binomial_params(self, client):
        response = client.post('/api/probability/distribution/simulate', json={
            'distribution': 'binomial',
            'params': {'n': 0, 'p': 0.5},
            'sample_size': 1000
        })
        assert response.status_code == 400
        data = response.get_json()
        assert data['success'] is False


class TestDownloadSecurity:
    def test_download_rejects_path_traversal(self, client):
        response = client.get('/downloads/../.env')
        assert response.status_code == 404

    def test_download_rejects_hidden_internal_dir(self, client):
        response = client.get('/downloads/.tasks/xxx.json')
        assert response.status_code == 404

    def test_download_existing_file_succeeds(self, client, tmp_path, monkeypatch):
        # 临时创建一个允许下载的测试文件
        from app import create_app
        # 使用 conftest 中的 client 时 downloads 目录已固定，这里直接写入真实目录
        downloads_dir = os.path.join(
            os.path.dirname(os.path.dirname(os.path.abspath(__file__))),
            'downloads'
        )
        os.makedirs(downloads_dir, exist_ok=True)
        test_file = os.path.join(downloads_dir, 'test_safe.mp4')
        try:
            with open(test_file, 'wb') as f:
                f.write(b'fake video')
            response = client.get('/downloads/test_safe.mp4')
            assert response.status_code == 200
        finally:
            if os.path.exists(test_file):
                os.remove(test_file)


class TestCORSSecurity:
    def test_cors_allows_configured_origin(self, client):
        response = client.get(
            '/api/health',
            headers={'Origin': 'http://localhost:5173'}
        )
        assert response.status_code == 200
        assert 'Access-Control-Allow-Origin' in response.headers
        assert response.headers['Access-Control-Allow-Origin'] == 'http://localhost:5173'

    def test_cors_rejects_unknown_origin(self, client):
        response = client.get(
            '/api/health',
            headers={'Origin': 'https://evil.example.com'}
        )
        assert response.status_code == 200
        # 非允许来源不应返回 Access-Control-Allow-Origin
        assert 'Access-Control-Allow-Origin' not in response.headers


class TestProbabilityValidation:
    def test_clt_rejects_excessive_total_samples(self, client):
        response = client.post('/api/probability/clt/simulate', json={
            'distribution': 'bernoulli',
            'params': {'p': 0.5},
            'sample_size': 10000,
            'num_samples': 50000,
        })
        assert response.status_code == 400
        assert '×' in response.get_json()['error']

    def test_lln_rejects_invalid_body_and_zero_samples(self, client):
        assert client.post('/api/probability/lln/simulate', json=[]).status_code == 400
        response = client.post('/api/probability/lln/simulate', json={
            'experiment_type': 'coin',
            'sample_size': 0,
        })
        assert response.status_code == 400
        assert response.get_json()['success'] is False

    def test_single_sample_statistics_are_finite_zero(self, client):
        clt = client.post('/api/probability/clt/simulate', json={
            'distribution': 'bernoulli',
            'params': {'p': 0},
            'sample_size': 1,
            'num_samples': 1,
            'seed': 1,
        })
        assert clt.status_code == 200
        assert clt.get_json()['data']['sample_std_of_means'] == 0.0

        distribution = client.post('/api/probability/distribution/simulate', json={
            'distribution': 'normal',
            'params': {'mu': 0, 'sigma': 1},
            'sample_size': 1,
            'seed': 1,
        })
        assert distribution.status_code == 200
        assert distribution.get_json()['data']['statistics']['variance'] == 0.0

    def test_malformed_json_returns_json_error(self, client):
        response = client.post(
            '/api/probability/clt/simulate',
            data='{invalid',
            content_type='application/json',
        )
        assert response.status_code == 400
        assert response.get_json()['success'] is False


class TestApiErrorContract:
    def test_unknown_api_route_returns_json(self, client):
        response = client.get('/api/not-a-route')
        assert response.status_code == 404
        assert response.get_json()['success'] is False

    def test_request_too_large_returns_json(self, app):
        app.config['MAX_CONTENT_LENGTH'] = 16
        response = app.test_client().post(
            '/api/probability/clt/simulate',
            data='{"sample_size": 1000}',
            content_type='application/json',
        )
        assert response.status_code == 413
        assert response.get_json()['success'] is False
