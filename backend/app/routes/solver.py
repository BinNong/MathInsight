"""
数学解题助手 API 路由
"""
import logging

from flask import Blueprint, request, jsonify

from app.config import Config
from app.services.solver_local import LocalSolverUnsupported, local_analyze, local_hint
from app.services.solver_service import (
    MathSolverService,
    SolverConfigurationError,
    SolverLLMError,
)
from app.utils.rate_limit import rate_limit
from app.utils.response import error_response, server_error_response

logger = logging.getLogger(__name__)

solver_bp = Blueprint("solver", __name__)

# 没有配置 LLM 密钥（或 AI 调用失败）时的兜底：本地 SymPy 引擎。
# 目的只有一个——学生拿到的是解答，而不是一句「未配置 API 密钥」。
LOCAL_FALLBACK_HINT = (
    "AI 解题服务尚未配置（缺少 LLM 密钥），本地符号引擎也认不出这道题。"
    "请换一种更标准的写法，例如「求极限 lim(x→0) sin(x)/x」、"
    "「求 f(x) = x**3 - 3*x 的极值」、「计算 ∫_0^1 x**2 dx」、"
    "「求矩阵 [[1, 2], [3, 4]] 的特征值」；或先去题库练习。"
)


def _try_local(problem: str, subject_hint: str):
    """本地引擎能解就返回结果，识别不了返回 None（不抛给前端）。"""
    try:
        return local_analyze(problem, subject_hint)
    except LocalSolverUnsupported as exc:
        logger.info("本地引擎无法处理该题：%s", exc)
        return None


def _local_or_error(problem: str, subject_hint: str):
    result = _try_local(problem, subject_hint)
    if result is not None:
        return jsonify({"success": True, "data": result}), 200
    return error_response(LOCAL_FALLBACK_HINT, 503)

DEFAULT_MODEL = Config.SOLVER_MODEL
DEFAULT_BASE_URL = Config.get_anthropic_base_url()


def _get_service() -> MathSolverService:
    """获取解题助手服务实例"""
    return MathSolverService(
        api_key=Config.get_llm_api_key(),
        base_url=Config.ANTHROPIC_BASE_URL or DEFAULT_BASE_URL,
        model=Config.SOLVER_MODEL or DEFAULT_MODEL,
    )


def _validate_problem(data: dict) -> tuple:
    """校验题目输入，返回 (problem, subject_hint, error_response)"""
    if not data or "problem" not in data:
        return None, None, error_response("请提供题目内容")

    problem = data["problem"]
    if not problem or not problem.strip():
        return None, None, error_response("题目内容不能为空")

    problem = problem.strip()
    if len(problem) > Config.SOLVER_MAX_PROBLEM_LENGTH:
        return None, None, error_response(
            f"题目内容过长，请控制在 {Config.SOLVER_MAX_PROBLEM_LENGTH} 字符以内"
        )

    subject_hint = data.get("subject", "auto")
    if subject_hint not in {"auto", "calculus", "linear-algebra", "probability"}:
        subject_hint = "auto"

    return problem, subject_hint, None


@solver_bp.route("/analyze", methods=["POST"])
@rate_limit(10, 60, scope="solver.analyze")
def analyze_problem():
    """
    分析数学题目

    请求体:
    {
        "problem": "题目文本",
        "subject": "auto"  // 可选：calculus / linear-algebra / probability
    }
    """
    data = request.get_json()
    problem, subject_hint, validation_error = _validate_problem(data)
    if validation_error:
        return validation_error

    api_key = Config.get_llm_api_key()
    if not api_key:
        # 没有密钥：本地符号引擎顶上，而不是只回一句配置错误
        return _local_or_error(problem, subject_hint)

    try:
        service = _get_service()
        result = service.analyze_problem(problem, subject_hint)
        if isinstance(result, dict):
            result.setdefault("engine", "llm")
        return jsonify({
            "success": True,
            "data": result,
        }), 200
    except SolverConfigurationError:
        return _local_or_error(problem, subject_hint)
    except SolverLLMError:
        local_result = _try_local(problem, subject_hint)
        if local_result is not None:
            return jsonify({"success": True, "data": local_result}), 200
        return server_error_response("AI 分析服务暂时不可用，请稍后重试", exc=True)
    except Exception:
        local_result = _try_local(problem, subject_hint)
        if local_result is not None:
            return jsonify({"success": True, "data": local_result}), 200
        return server_error_response("题目分析失败，请稍后重试", exc=True)


@solver_bp.route("/hint", methods=["POST"])
@rate_limit(20, 60, scope="solver.hint")
def get_hint():
    """
    获取渐进式提示

    请求体:
    {
        "problem": "题目文本",
        "current_step": 1,
        "level": 1  // 1=思路提示, 2=关键步骤, 3=详细推导
    }
    """
    data = request.get_json()
    problem, _, validation_error = _validate_problem(data)
    if validation_error:
        return validation_error

    try:
        current_step = int(data.get("current_step", 1))
        if current_step < 1:
            current_step = 1
    except (TypeError, ValueError):
        current_step = 1

    try:
        level = int(data.get("level", 1))
        if level not in {1, 2, 3}:
            level = 1
    except (TypeError, ValueError):
        level = 1

    api_key = Config.get_llm_api_key()
    if not api_key:
        try:
            hint = local_hint(problem, current_step, level)
            return jsonify({
                "success": True,
                "data": {
                    "hint": hint,
                    "current_step": current_step,
                    "level": level,
                },
            }), 200
        except LocalSolverUnsupported:
            return error_response(
                "AI 提示服务尚未配置（缺少 LLM 密钥），本地引擎也无法为这道题生成提示。",
                503,
            )

    try:
        service = _get_service()
        hint = service.get_hint(problem, current_step, level)
        return jsonify({
            "success": True,
            "data": {
                "hint": hint,
                "current_step": current_step,
                "level": level,
            },
        }), 200
    except (SolverConfigurationError, SolverLLMError):
        try:
            hint = local_hint(problem, current_step, level)
            return jsonify({
                "success": True,
                "data": {
                    "hint": hint,
                    "current_step": current_step,
                    "level": level,
                },
            }), 200
        except LocalSolverUnsupported:
            return server_error_response("AI 提示服务暂时不可用，请稍后重试", exc=True)
    except Exception:
        return server_error_response("获取提示失败，请稍后重试", exc=True)


@solver_bp.route("/similar", methods=["POST"])
@rate_limit(10, 60, scope="solver.similar")
def generate_similar():
    """
    生成相似练习题

    请求体:
    {
        "problem": "题目文本",
        "topic": "derivative",
        "count": 3
    }
    """
    data = request.get_json()
    problem, _, validation_error = _validate_problem(data)
    if validation_error:
        return validation_error

    topic = data.get("topic", "other")
    if not topic or not isinstance(topic, str):
        topic = "other"

    try:
        count = int(data.get("count", 3))
        count = max(1, min(5, count))
    except (TypeError, ValueError):
        count = 3

    api_key = Config.get_llm_api_key()
    if not api_key:
        # 题库检索在 service 里优先执行；走到这里说明题库里没有该知识点的题
        return error_response(
            "题库里暂时没有这个知识点的题目，AI 出题服务也尚未配置（缺少 LLM 密钥）。"
            "可以先在题库练习里按知识点刷题。",
            503,
        )

    try:
        service = _get_service()
        problems = service.generate_similar(problem, topic, count)
        return jsonify({
            "success": True,
            "data": {
                "problems": problems,
                "count": len(problems),
            },
        }), 200
    except SolverConfigurationError as e:
        return error_response(str(e), 500)
    except SolverLLMError:
        return server_error_response("AI 出题服务暂时不可用，请稍后重试", exc=True)
    except Exception:
        return server_error_response("生成相似题失败，请稍后重试", exc=True)
