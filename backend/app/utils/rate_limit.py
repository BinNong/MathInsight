"""
进程内滑动窗口限流（零依赖）

用途：给登录、注册、AI 解题、动画生成等入口加频率上限，防止口令爆破、
LLM 成本失控与渲染队列被刷。

限制：
- 状态在进程内存中，仅适用于当前的单 worker 部署（gunicorn --workers 1）。
  一旦扩到多 worker / 多实例，每个进程各算各的窗口，实际额度会放大为
  进程数倍；届时应换成 Redis 后端（如 Flask-Limiter）。
- 未登录接口按客户端 IP 限流；已登录接口按用户 id 限流。
"""
import ipaddress
import threading
import time
from collections import deque
from functools import wraps
from typing import Callable, Deque, Dict, Optional

from flask import current_app, request

from app.utils.response import error_response

# key -> 该 key 的请求时间戳队列（单调时钟）
_WINDOW_BUCKETS: Dict[str, Deque[float]] = {}
_LOCK = threading.Lock()
_MAX_TRACKED_KEYS = 8192
_MAX_WINDOW_SECONDS = 60


def reset_rate_limits() -> None:
    """清空全部限流计数（测试用）。"""
    with _LOCK:
        _WINDOW_BUCKETS.clear()


def _client_ip() -> str:
    """
    取真实客户端 IP。

    只有请求确实来自本机/内网反代时才信任 X-Forwarded-For，并且必须取**最后一跳**：
    nginx 用 $proxy_add_x_forwarded_for 转发时，会把客户端自带的 XFF 原样放在最前面、
    再把真实对端 IP 追加到末尾。取第一段等于取客户端可任意伪造的值 ——
    攻击者每次换一个 XFF 就能拿到新桶，登录/注册限流会被完全绕过。

    若前面还有 CDN 等多级代理，最后一跳会是上一级代理的 IP；那种部署应在 nginx
    配 set_real_ip_from + real_ip_header，让 $remote_addr 直接是真实客户端 IP。
    """
    remote = request.remote_addr or ''
    forwarded = request.headers.get('X-Forwarded-For', '')
    if forwarded:
        try:
            addr = ipaddress.ip_address(remote)
        except ValueError:
            addr = None
        if addr is not None and (addr.is_loopback or addr.is_private):
            hops = [hop.strip() for hop in forwarded.split(',') if hop.strip()]
            if hops:
                return hops[-1]
    return remote or 'unknown'


def _default_key(scope: str) -> str:
    user = getattr(request, 'current_user', None)
    if isinstance(user, dict) and user.get('id') is not None:
        return f'{scope}:user:{user["id"]}'
    return f'{scope}:ip:{_client_ip()}'


def _prune(now: float) -> None:
    """丢弃已过期的桶，避免长期运行后字典无限增长。"""
    stale = [
        key for key, bucket in _WINDOW_BUCKETS.items()
        if not bucket or now - bucket[-1] >= _MAX_WINDOW_SECONDS
    ]
    for key in stale:
        _WINDOW_BUCKETS.pop(key, None)


def rate_limit(
    limit: int,
    window: int,
    scope: Optional[str] = None,
    key_func: Optional[Callable[[], str]] = None,
):
    """
    滑动窗口限流装饰器。

    Args:
        limit: 窗口内允许的请求数
        window: 窗口长度（秒）
        scope: 限流维度名，默认用被装饰函数的模块+名称
        key_func: 自定义限流键（如按用户名），返回字符串

    超限时返回 429 与 Retry-After 头。可通过配置 RATELIMIT_ENABLED=False 关闭。
    """
    global _MAX_WINDOW_SECONDS
    _MAX_WINDOW_SECONDS = max(_MAX_WINDOW_SECONDS, window)

    def decorator(func):
        bucket_scope = scope or f'{func.__module__}.{func.__name__}'

        @wraps(func)
        def wrapper(*args, **kwargs):
            if not current_app.config.get('RATELIMIT_ENABLED', True):
                return func(*args, **kwargs)

            key = f'{bucket_scope}:{key_func()}' if key_func else _default_key(bucket_scope)
            now = time.monotonic()
            with _LOCK:
                bucket = _WINDOW_BUCKETS.get(key)
                if bucket is None:
                    bucket = deque()
                    _WINDOW_BUCKETS[key] = bucket
                while bucket and now - bucket[0] >= window:
                    bucket.popleft()
                if len(bucket) >= limit:
                    retry_after = max(1, int(window - (now - bucket[0])) + 1)
                    allowed = False
                else:
                    bucket.append(now)
                    allowed = True
                    if len(_WINDOW_BUCKETS) > _MAX_TRACKED_KEYS:
                        _prune(now)

            if not allowed:
                response, status = error_response(
                    f'请求过于频繁，请 {retry_after} 秒后重试', 429
                )
                response.headers['Retry-After'] = str(retry_after)
                return response, status
            return func(*args, **kwargs)

        return wrapper

    return decorator
