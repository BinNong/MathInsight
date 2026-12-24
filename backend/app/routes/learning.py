"""学习事件路由：记录逐题作答与模块访问事件。"""
from functools import wraps

from flask import Blueprint, request

from app.services import learning_service
from app.utils.rate_limit import rate_limit
from app.utils.response import error_response, success_response

learning_bp = Blueprint('learning', __name__)


def learning_route(view):
    @wraps(view)
    def wrapped(*args, **kwargs):
        user = getattr(request, 'current_user', None)
        if not user:
            return error_response('未登录或登录已过期', 401)
        try:
            return view(user, *args, **kwargs)
        except learning_service.LearningEventError as exc:
            return error_response(str(exc), exc.status)

    return wrapped


@learning_bp.route('/events', methods=['POST'])
@rate_limit(120, 60, scope='learning.events')
@learning_route
def record_events(user):
    data = request.get_json(silent=True)
    return success_response(learning_service.record_events(user, data), 201)


@learning_bp.route('/mastery', methods=['GET'])
@rate_limit(60, 60, scope='learning.mastery')
@learning_route
def mastery(user):
    return success_response(learning_service.get_mastery(user))


@learning_bp.route('/adaptive', methods=['GET'])
@rate_limit(60, 60, scope='learning.adaptive')
@learning_route
def adaptive_practice(user):
    return success_response(
        learning_service.get_adaptive(
            user,
            limit=request.args.get('limit'),
            target=request.args.get('target'),
            offset=request.args.get('offset'),
        )
    )
