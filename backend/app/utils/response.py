import logging
import math

from flask import jsonify, Response
from flask.json.provider import DefaultJSONProvider
from typing import Any

logger = logging.getLogger(__name__)


def json_safe(value: Any) -> Any:
    """把非有限浮点数（NaN / Infinity）换成 None。

    JSON 没有 NaN 与 Infinity 字面量，Flask 默认会把它们原样写成 `NaN`，
    浏览器端 JSON.parse 直接抛错、整个响应作废。数学接口在奇点、不可导点
    很容易算出这类值（例如 abs(x) 在 0 处的切线斜率），所以序列化前统一清洗。
    """
    if isinstance(value, float):
        return value if math.isfinite(value) else None
    if isinstance(value, dict):
        return {key: json_safe(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [json_safe(item) for item in value]
    return value


class SafeJSONProvider(DefaultJSONProvider):
    """写出合法 JSON 的提供者：非有限浮点数统一变成 null。

    覆盖所有 jsonify 调用，包括没有走 success_response 的路由。
    """

    def dumps(self, obj: Any, **kwargs: Any) -> str:
        return super().dumps(json_safe(obj), **kwargs)


def success_response(data: Any, status_code: int = 200) -> Response:
    """返回成功响应"""
    return jsonify({
        'success': True,
        'data': data
    }), status_code


def error_response(message: str, status_code: int = 400) -> Response:
    """返回错误响应"""
    return jsonify({
        'success': False,
        'error': message
    }), status_code


def math_error_response(error_type: str = 'calculation', status_code: int = 400) -> Response:
    """
    返回数学计算类错误响应

    Args:
        error_type: 错误类型，可选 'parse' 或 'calculation'
        status_code: HTTP 状态码
    """
    messages = {
        'parse': '函数表达式解析失败，请检查输入格式',
        'calculation': '计算过程中发生错误，请稍后重试'
    }
    return error_response(messages.get(error_type, messages['calculation']), status_code)


def server_error_response(message: str = '服务器内部错误，请稍后重试',
                          status_code: int = 500,
                          exc: Exception = None) -> Response:
    """
    返回服务器内部错误响应，并在服务端记录异常堆栈。

    该函数不会将异常详情返回给客户端，避免泄露内部实现信息。
    """
    if exc is not None:
        logger.exception(message)
    else:
        logger.error(message)
    return error_response(message, status_code)
