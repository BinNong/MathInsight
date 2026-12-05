"""进程内限流测试：验证登录/注册/动画生成入口的频率上限与绕过防护。"""
import pytest

from app.utils.rate_limit import reset_rate_limits


@pytest.fixture
def limited_client(app):
    """开启限流的测试客户端（conftest 默认关闭，避免影响既有测试）。"""
    app.config['RATELIMIT_ENABLED'] = True
    reset_rate_limits()
    yield app.test_client()
    reset_rate_limits()


class TestLoginRateLimit:
    def test_login_limited_after_ten_attempts_from_same_ip(self, limited_client):
        """同一 IP 换不同用户名：IP 维度（10 次/分钟）应生效。

        用户名维度是 5 次/分钟，所以这里必须用不同用户名，否则先被用户名维度拦下。
        """
        for i in range(10):
            resp = limited_client.post(
                '/api/auth/login', json={"username": f"user{i}", "password": "wrong"}
            )
            assert resp.status_code == 401
        resp = limited_client.post(
            '/api/auth/login', json={"username": "user99", "password": "wrong"}
        )
        assert resp.status_code == 429
        assert 'Retry-After' in resp.headers

    def test_username_dimension_limits_across_ips(self, limited_client):
        """换 IP 分布式爆破同一账号：用户名维度仍应限流。"""
        payload = {"username": "victim", "password": "wrong"}
        for i in range(5):
            resp = limited_client.post(
                '/api/auth/login', json=payload, environ_base={'REMOTE_ADDR': f'10.0.0.{i}'}
            )
            assert resp.status_code == 401
        resp = limited_client.post(
            '/api/auth/login', json=payload, environ_base={'REMOTE_ADDR': '10.0.0.99'}
        )
        assert resp.status_code == 429

    def test_forged_forwarded_header_cannot_bypass(self, limited_client):
        """来自公网 IP 的请求伪造 X-Forwarded-For 不应绕过限流。

        注意：203.0.113.0/24（TEST-NET-3）会被 Python ipaddress 判为私有地址，
        所以这里必须用真正可路由的公网 IP 作为对端地址。
        """
        for i in range(10):
            limited_client.post(
                '/api/auth/login',
                json={"username": f"u{i}", "password": "x"},
                headers={'X-Forwarded-For': f'8.8.8.{i}'},
                environ_base={'REMOTE_ADDR': '1.2.3.4'},
            )
        resp = limited_client.post(
            '/api/auth/login',
            json={"username": "u99", "password": "x"},
            headers={'X-Forwarded-For': '9.9.9.9'},
            environ_base={'REMOTE_ADDR': '1.2.3.4'},
        )
        assert resp.status_code == 429

    def test_forged_prefix_does_not_bypass_behind_nginx(self, limited_client):
        """反代后必须取最后一跳：客户端伪造的 XFF 前缀不能换来新桶。

        nginx 的 $proxy_add_x_forwarded_for 会把客户端自带 XFF 放最前、
        把真实对端 IP 追加到末尾，所以只有最后一跳可信。
        取第一段时，攻击者每次换一个前缀就能绕过限流。
        """
        for i in range(10):
            resp = limited_client.post(
                '/api/auth/login',
                json={"username": f"v{i}", "password": "x"},
                headers={'X-Forwarded-For': f'1.2.3.{i}, 203.0.113.9'},
                environ_base={'REMOTE_ADDR': '127.0.0.1'},
            )
            assert resp.status_code == 401
        resp = limited_client.post(
            '/api/auth/login',
            json={"username": "v99", "password": "x"},
            headers={'X-Forwarded-For': '9.9.9.9, 203.0.113.9'},
            environ_base={'REMOTE_ADDR': '127.0.0.1'},
        )
        assert resp.status_code == 429

    def test_single_hop_forwarded_header_still_used(self, limited_client):
        """单跳 XFF（反代直接给出客户端 IP）仍按该 IP 计桶。"""
        for i in range(10):
            resp = limited_client.post(
                '/api/auth/login',
                json={"username": f"w{i}", "password": "x"},
                headers={'X-Forwarded-For': '198.51.100.7'},
                environ_base={'REMOTE_ADDR': '127.0.0.1'},
            )
            assert resp.status_code == 401
        resp = limited_client.post(
            '/api/auth/login',
            json={"username": "w99", "password": "x"},
            headers={'X-Forwarded-For': '198.51.100.7'},
            environ_base={'REMOTE_ADDR': '127.0.0.1'},
        )
        assert resp.status_code == 429


class TestRegisterRateLimit:
    def test_register_limited_by_ip(self, limited_client):
        """注册只有 IP 维度（没有用户名维度），是最容易被爆破邀请码的入口。"""
        for i in range(5):
            resp = limited_client.post(
                '/api/auth/register',
                json={"username": f"new{i}", "password": "Password123", "invite_code": "x"},
            )
            assert resp.status_code != 429
        resp = limited_client.post(
            '/api/auth/register',
            json={"username": "new99", "password": "Password123", "invite_code": "x"},
        )
        assert resp.status_code == 429

    def test_register_not_bypassable_via_forged_prefix(self, limited_client):
        """伪造 XFF 前缀不能绕过注册限流（反代后取最后一跳）。"""
        for i in range(5):
            resp = limited_client.post(
                '/api/auth/register',
                json={"username": f"r{i}", "password": "Password123", "invite_code": "x"},
                headers={'X-Forwarded-For': f'1.2.3.{i}, 203.0.113.9'},
                environ_base={'REMOTE_ADDR': '127.0.0.1'},
            )
            assert resp.status_code != 429
        resp = limited_client.post(
            '/api/auth/register',
            json={"username": "r99", "password": "Password123", "invite_code": "x"},
            headers={'X-Forwarded-For': '9.9.9.9, 203.0.113.9'},
            environ_base={'REMOTE_ADDR': '127.0.0.1'},
        )
        assert resp.status_code == 429


class TestOtherEntryPoints:
    def test_manim_generate_limited(self, limited_client):
        for _ in range(5):
            resp = limited_client.post('/api/manim/generate', json={"description": "x"})
            assert resp.status_code != 429
        resp = limited_client.post('/api/manim/generate', json={"description": "x"})
        assert resp.status_code == 429

    def test_manim_description_length_capped(self, limited_client):
        resp = limited_client.post('/api/manim/generate', json={"description": "x" * 1001})
        assert resp.status_code == 400
        assert "过长" in resp.get_json()['error']

    def test_disabled_by_config(self, client):
        """conftest 默认关闭限流：反复登录不应 429。"""
        for _ in range(15):
            assert client.post(
                '/api/auth/login', json={"username": "x", "password": "y"}
            ).status_code == 401
