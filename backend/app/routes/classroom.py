"""班级教学路由：班级管理、任务、学情看板与 CSV 导出。

路由层只做请求解析与当前用户注入，权限与业务规则都在 classroom_service 中。
"""
from functools import wraps

from flask import Blueprint, Response, request

from app.services import classroom_service
from app.utils.rate_limit import rate_limit
from app.utils.response import error_response, success_response

classroom_bp = Blueprint('classroom', __name__)


def classroom_route(view):
    """注入当前登录用户并把服务层的 ClassroomError 映射为统一错误响应。"""

    @wraps(view)
    def wrapped(*args, **kwargs):
        user = getattr(request, 'current_user', None)
        if not user:
            return error_response('未登录或登录已过期', 401)
        try:
            return view(user, *args, **kwargs)
        except classroom_service.ClassroomError as exc:
            return error_response(str(exc), exc.status)

    return wrapped


def _json_body() -> dict:
    data = request.get_json(silent=True)
    if data is None:
        return {}
    if not isinstance(data, dict):
        raise classroom_service.ClassroomError('请求体格式不正确')
    return data


@classroom_bp.route('/classes', methods=['GET'])
@classroom_route
def list_classes(user):
    return success_response(classroom_service.list_classes(user))


@classroom_bp.route('/classes', methods=['POST'])
@rate_limit(10, 60, scope='classroom.create')
@classroom_route
def create_class(user):
    data = _json_body()
    return success_response(classroom_service.create_class(user, data), 201)


@classroom_bp.route('/classes/join', methods=['POST'])
@rate_limit(20, 60, scope='classroom.join')
@classroom_route
def join_class(user):
    data = _json_body()
    return success_response(classroom_service.join_class(user, data.get('code', '')))


@classroom_bp.route('/classes/<int:class_id>', methods=['GET'])
@classroom_route
def class_detail(user, class_id):
    return success_response(classroom_service.get_class_detail(user, class_id))


@classroom_bp.route('/classes/<int:class_id>/analytics', methods=['GET'])
@classroom_route
def class_analytics(user, class_id):
    return success_response(classroom_service.get_analytics(user, class_id))


@classroom_bp.route('/classes/<int:class_id>/assignments', methods=['POST'])
@classroom_route
def create_assignment(user, class_id):
    data = _json_body()
    return success_response(classroom_service.create_assignment(user, class_id, data), 201)


@classroom_bp.route('/classes/<int:class_id>/assignments/<int:assignment_id>', methods=['PATCH'])
@classroom_route
def update_assignment(user, class_id, assignment_id):
    data = _json_body()
    return success_response(
        classroom_service.update_assignment(user, class_id, assignment_id, data)
    )


@classroom_bp.route('/classes/<int:class_id>/assignments/<int:assignment_id>', methods=['DELETE'])
@classroom_route
def delete_assignment(user, class_id, assignment_id):
    return success_response(
        classroom_service.delete_assignment(user, class_id, assignment_id)
    )


@classroom_bp.route('/classes/<int:class_id>/members/<int:member_user_id>', methods=['DELETE'])
@classroom_route
def remove_student(user, class_id, member_user_id):
    return success_response(
        classroom_service.remove_student(user, class_id, member_user_id)
    )


@classroom_bp.route('/classes/<int:class_id>/regenerate-code', methods=['POST'])
@classroom_route
def regenerate_join_code(user, class_id):
    return success_response(classroom_service.regenerate_join_code(user, class_id))


@classroom_bp.route('/classes/<int:class_id>/weekly-report', methods=['GET'])
@classroom_route
def weekly_report(user, class_id):
    return success_response(classroom_service.get_weekly_report(user, class_id))


@classroom_bp.route('/classes/<int:class_id>/export.csv', methods=['GET'])
@classroom_route
def export_csv(user, class_id):
    filename, csv_text = classroom_service.export_csv(user, class_id)
    return Response(
        csv_text,
        content_type='text/csv; charset=utf-8',
        headers={
            'Content-Disposition': f'attachment; filename="{filename}"',
            'Cache-Control': 'no-store',
        },
    )
