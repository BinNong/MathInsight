"""学习事件服务：记录逐题作答与模块访问事件。

事件表是后续自适应练习、学情趋势与掌握度模型的基础数据源。
当前作为轻量埋点：客户端每次作答上报一条 attempt 事件，失败静默忽略，不影响答题。
"""
from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any

from app import auth
from app.services.question_bank_service import get_question_bank

ALLOWED_KINDS = ('attempt', 'module_visit')
MAX_EVENTS_PER_BATCH = 50
MAX_SOURCE_LENGTH = 32
REF_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,63}$')


class LearningEventError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def _clean_source(value: Any) -> str:
    if value is None:
        return 'practice'
    if not isinstance(value, str):
        raise LearningEventError('source 必须是字符串')
    source = value.strip() or 'practice'
    if len(source) > MAX_SOURCE_LENGTH:
        raise LearningEventError(f'source 不能超过 {MAX_SOURCE_LENGTH} 个字符')
    return source


def record_events(user: dict[str, Any], payload: Any) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise LearningEventError('请求体格式不正确')
    events = payload.get('events')
    if not isinstance(events, list) or not events:
        raise LearningEventError('events 需为 1 到 50 条事件')
    if len(events) > MAX_EVENTS_PER_BATCH:
        raise LearningEventError(f'单次最多记录 {MAX_EVENTS_PER_BATCH} 条事件')

    topic_ids = get_question_bank().topic_ids
    now = _now()
    rows: list[tuple[Any, ...]] = []
    for raw in events:
        if not isinstance(raw, dict):
            raise LearningEventError('事件格式不正确')
        kind = raw.get('kind')
        if kind not in ALLOWED_KINDS:
            raise LearningEventError('事件类型只能是 attempt 或 module_visit')
        ref_value = raw.get('ref_id')
        if not isinstance(ref_value, str):
            raise LearningEventError('ref_id 格式不正确')
        ref_id = ref_value.strip()
        if not REF_RE.match(ref_id):
            raise LearningEventError('ref_id 格式不正确')
        source = _clean_source(raw.get('source'))

        topic_id: str | None = None
        correct: int | None = None
        if kind == 'attempt':
            raw_topic = raw.get('topic_id')
            if not isinstance(raw_topic, str) or raw_topic.strip() not in topic_ids:
                raise LearningEventError('未知的题库主题')
            topic_id = raw_topic.strip()
            raw_correct = raw.get('correct')
            if not isinstance(raw_correct, bool):
                raise LearningEventError('correct 需为布尔值')
            correct = 1 if raw_correct else 0
        rows.append((user['id'], kind, topic_id, ref_id, correct, source, now))

    conn = auth.get_db()
    conn.executemany(
        'INSERT INTO learning_events (user_id, kind, topic_id, ref_id, correct, source, created_at) '
        'VALUES (?, ?, ?, ?, ?, ?, ?)',
        rows,
    )
    conn.commit()
    return {'stored': len(rows)}
