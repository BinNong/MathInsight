"""班级教学服务：班级、加入码、任务、学情统计与 CSV 导出。

权限模型（轻量 MVP）：
- 任何已登录用户都可以创建班级并成为该班级的教师（owner）；
- 通过 6 位班级码加入的成员是学生；
- 班级 owner 与管理员可以管理班级、布置/删除任务、查看学情与导出 CSV；
- 其他成员只能查看班级任务与自己是否完成。

任务完成口径（基于现有学习进度，不新增埋点）：
- topic（题库主题）：该主题累计作答题数 >= target 视为完成；
- module（实验模块）：学习进度的 visited / recent 中出现该模块视为完成。
"""
from __future__ import annotations

import csv
import io
import json
import re
import secrets
import sqlite3
from datetime import datetime, time, timedelta, timezone
from typing import Any

from app import auth
from app.services.question_bank_service import TOPIC_LABELS, get_question_bank

JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
JOIN_CODE_RE = re.compile(r'^CL-[A-Z0-9]{6}$')
REF_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,63}$')

MAX_NAME = 60
MAX_DESCRIPTION = 300
MAX_TITLE = 100
MAX_LABEL = 80
MAX_ASSIGNMENT_ITEMS = 12
MAX_TOPIC_TARGET = 100
DEFAULT_TOPIC_TARGET = 5


class ClassroomError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def _to_nonneg_int(value: Any) -> int:
    if isinstance(value, bool):
        return 0
    try:
        number = int(value)
    except (TypeError, ValueError):
        return 0
    return number if number > 0 else 0


def _clean_text(value: Any, field: str, max_len: int, *, required: bool = True) -> str:
    if value is None:
        text = ''
    elif isinstance(value, str):
        text = value.strip()
    else:
        raise ClassroomError(f'{field}必须是字符串')
    if required and not text:
        raise ClassroomError(f'{field}不能为空')
    if len(text) > max_len:
        raise ClassroomError(f'{field}不能超过 {max_len} 个字符')
    return text


def _normalize_due_at(value: Any) -> str | None:
    if value is None or value == '':
        return None
    if not isinstance(value, str):
        raise ClassroomError('截止时间格式不正确')
    text = value.strip()
    if not text:
        return None
    try:
        parsed = datetime.fromisoformat(text.replace('Z', '+00:00'))
    except ValueError as exc:
        raise ClassroomError('截止时间格式不正确') from exc
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat(timespec='seconds')


def _normalize_items(raw_items: Any) -> list[dict[str, Any]]:
    if not isinstance(raw_items, list) or not raw_items:
        raise ClassroomError('任务至少需要包含一个实验模块或练习主题')
    if len(raw_items) > MAX_ASSIGNMENT_ITEMS:
        raise ClassroomError(f'单个任务最多包含 {MAX_ASSIGNMENT_ITEMS} 项内容')

    topic_ids = get_question_bank().topic_ids
    items: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for raw in raw_items:
        if not isinstance(raw, dict):
            raise ClassroomError('任务内容格式不正确')
        kind = raw.get('kind')
        if kind not in ('module', 'topic'):
            raise ClassroomError('任务项类型只能是实验模块（module）或练习主题（topic）')
        ref_value = raw.get('ref_id')
        if not isinstance(ref_value, str) or not REF_RE.match(ref_value.strip()):
            raise ClassroomError('任务项引用 id 格式不正确')
        ref_id = ref_value.strip()
        if kind == 'topic' and ref_id not in topic_ids:
            raise ClassroomError(f'未知的题库主题：{ref_id}')
        label = _clean_text(raw.get('label'), '任务项名称', MAX_LABEL)
        if kind == 'module':
            target = 1
        else:
            raw_target = raw.get('target', DEFAULT_TOPIC_TARGET)
            if isinstance(raw_target, bool):
                raise ClassroomError(f'题数目标需在 1 到 {MAX_TOPIC_TARGET} 之间')
            try:
                target = int(raw_target)
            except (TypeError, ValueError) as exc:
                raise ClassroomError(f'题数目标需在 1 到 {MAX_TOPIC_TARGET} 之间') from exc
            if target < 1 or target > MAX_TOPIC_TARGET:
                raise ClassroomError(f'题数目标需在 1 到 {MAX_TOPIC_TARGET} 之间')
        key = (kind, ref_id)
        if key in seen:
            raise ClassroomError('同一任务中重复添加了相同内容')
        seen.add(key)
        items.append({'kind': kind, 'ref_id': ref_id, 'label': label, 'target': target})
    return items


def _generate_join_code(conn: sqlite3.Connection) -> str:
    for _ in range(200):
        code = 'CL-' + ''.join(secrets.choice(JOIN_CODE_ALPHABET) for _ in range(6))
        exists = conn.execute('SELECT 1 FROM classes WHERE join_code = ?', (code,)).fetchone()
        if exists is None:
            return code
    raise ClassroomError('生成班级码失败，请稍后重试', 500)


def _get_class_row(conn: sqlite3.Connection, class_id: int) -> sqlite3.Row:
    row = conn.execute('SELECT * FROM classes WHERE id = ?', (class_id,)).fetchone()
    if row is None:
        raise ClassroomError('班级不存在', 404)
    return row


def _require_class_access(
    conn: sqlite3.Connection,
    class_id: int,
    user: dict[str, Any],
    *,
    manage: bool = False,
) -> tuple[sqlite3.Row, str]:
    """返回 (class_row, role)；role 为 teacher 或 student。"""
    class_row = _get_class_row(conn, class_id)
    membership = conn.execute(
        'SELECT role FROM class_members WHERE class_id = ? AND user_id = ?',
        (class_id, user['id']),
    ).fetchone()
    is_owner = class_row['owner_id'] == user['id']
    is_admin = bool(user.get('is_admin'))
    if is_owner or is_admin:
        role = 'teacher'
    elif membership is not None:
        role = 'student'
    else:
        raise ClassroomError('你没有加入这个班级', 403)
    if manage and role != 'teacher':
        raise ClassroomError('只有班级创建者可以管理这个班级', 403)
    return class_row, role


def _class_summary(conn: sqlite3.Connection, class_row: sqlite3.Row, role: str) -> dict[str, Any]:
    owner = conn.execute(
        'SELECT username FROM users WHERE id = ?', (class_row['owner_id'],)
    ).fetchone()
    student_count = conn.execute(
        "SELECT COUNT(*) FROM class_members WHERE class_id = ? AND role = 'student'",
        (class_row['id'],),
    ).fetchone()[0]
    assignment_count = conn.execute(
        'SELECT COUNT(*) FROM class_assignments WHERE class_id = ?', (class_row['id'],)
    ).fetchone()[0]
    return {
        'id': class_row['id'],
        'name': class_row['name'],
        'description': class_row['description'],
        'join_code': class_row['join_code'] if role == 'teacher' else None,
        'owner_id': class_row['owner_id'],
        'owner_username': owner['username'] if owner else '',
        'my_role': role,
        'student_count': int(student_count),
        'assignment_count': int(assignment_count),
        'created_at': class_row['created_at'],
    }


def list_classes(user: dict[str, Any]) -> list[dict[str, Any]]:
    conn = auth.get_db()
    rows = conn.execute(
        """
        SELECT c.*
          FROM classes c
          JOIN class_members cm ON cm.class_id = c.id AND cm.user_id = ?
         ORDER BY c.created_at DESC, c.id DESC
        """,
        (user['id'],),
    ).fetchall()
    result: list[dict[str, Any]] = []
    for row in rows:
        role = 'teacher' if (row['owner_id'] == user['id'] or user.get('is_admin')) else 'student'
        result.append(_class_summary(conn, row, role))
    return result


def create_class(user: dict[str, Any], payload: dict[str, Any] | None) -> dict[str, Any]:
    data = payload if isinstance(payload, dict) else {}
    name = _clean_text(data.get('name'), '班级名称', MAX_NAME)
    description = _clean_text(
        data.get('description', ''), '班级简介', MAX_DESCRIPTION, required=False
    )
    conn = auth.get_db()
    conn.execute('BEGIN IMMEDIATE')
    try:
        join_code = _generate_join_code(conn)
        cursor = conn.execute(
            'INSERT INTO classes (name, description, join_code, owner_id, created_at) '
            'VALUES (?, ?, ?, ?, ?)',
            (name, description, join_code, user['id'], _now()),
        )
        class_id = cursor.lastrowid
        conn.execute(
            "INSERT INTO class_members (class_id, user_id, role, joined_at) VALUES (?, ?, 'teacher', ?)",
            (class_id, user['id'], _now()),
        )
        conn.commit()
    except sqlite3.Error:
        conn.rollback()
        raise
    class_row = _get_class_row(conn, int(class_id))
    return _class_summary(conn, class_row, 'teacher')


def join_class(user: dict[str, Any], code: Any) -> dict[str, Any]:
    text = code.strip().upper() if isinstance(code, str) else ''
    if not JOIN_CODE_RE.match(text):
        raise ClassroomError('班级码格式不正确，应为 CL-XXXXXX')
    conn = auth.get_db()
    class_row = conn.execute('SELECT * FROM classes WHERE join_code = ?', (text,)).fetchone()
    if class_row is None:
        raise ClassroomError('班级码无效，请确认后重试')
    existing = conn.execute(
        'SELECT role FROM class_members WHERE class_id = ? AND user_id = ?',
        (class_row['id'], user['id']),
    ).fetchone()
    if existing is not None:
        role = 'teacher' if class_row['owner_id'] == user['id'] else 'student'
        return {'class': _class_summary(conn, class_row, role), 'already_member': True}
    joined_at = _now()
    conn.execute(
        "INSERT INTO class_members (class_id, user_id, role, joined_at) VALUES (?, ?, 'student', ?)",
        (class_row['id'], user['id'], joined_at),
    )
    topics_snapshot, modules_snapshot = _load_learning_snapshot_for_user(conn, user['id'])
    assignment_rows = conn.execute(
        'SELECT id FROM class_assignments WHERE class_id = ?', (class_row['id'],)
    ).fetchall()
    for assignment in assignment_rows:
        _save_baseline(
            conn,
            int(assignment['id']),
            user['id'],
            topics_snapshot,
            modules_snapshot,
            joined_at,
        )
    conn.commit()
    return {'class': _class_summary(conn, class_row, 'student'), 'already_member': False}


def _serialize_assignment(row: sqlite3.Row) -> dict[str, Any]:
    try:
        items = json.loads(row['items'])
    except (TypeError, ValueError):
        items = []
    if not isinstance(items, list):
        items = []
    return {
        'id': row['id'],
        'class_id': row['class_id'],
        'title': row['title'],
        'description': row['description'],
        'due_at': row['due_at'],
        'created_at': row['created_at'],
        'items': items,
    }


def _fetch_assignments(conn: sqlite3.Connection, class_id: int) -> list[dict[str, Any]]:
    rows = conn.execute(
        'SELECT * FROM class_assignments WHERE class_id = ? ORDER BY created_at DESC, id DESC',
        (class_id,),
    ).fetchall()
    return [_serialize_assignment(row) for row in rows]


def create_assignment(
    user: dict[str, Any], class_id: int, payload: dict[str, Any] | None
) -> dict[str, Any]:
    conn = auth.get_db()
    _require_class_access(conn, class_id, user, manage=True)
    data = payload if isinstance(payload, dict) else {}
    title = _clean_text(data.get('title'), '任务标题', MAX_TITLE)
    description = _clean_text(
        data.get('description', ''), '任务说明', MAX_DESCRIPTION, required=False
    )
    due_at = _normalize_due_at(data.get('due_at'))
    items = _normalize_items(data.get('items'))
    now = _now()
    cursor = conn.execute(
        'INSERT INTO class_assignments (class_id, title, description, due_at, items, created_at) '
        'VALUES (?, ?, ?, ?, ?, ?)',
        (class_id, title, description, due_at, json.dumps(items, ensure_ascii=False), now),
    )
    assignment_id = int(cursor.lastrowid)
    member_rows = conn.execute(
        "SELECT user_id FROM class_members WHERE class_id = ? AND role = 'student'",
        (class_id,),
    ).fetchall()
    for member in member_rows:
        topics_snapshot, modules_snapshot = _load_learning_snapshot_for_user(
            conn, member['user_id']
        )
        _save_baseline(
            conn,
            assignment_id,
            member['user_id'],
            topics_snapshot,
            modules_snapshot,
            now,
        )
    conn.commit()
    row = conn.execute(
        'SELECT * FROM class_assignments WHERE id = ?', (assignment_id,)
    ).fetchone()
    return _serialize_assignment(row)


def update_assignment(
    user: dict[str, Any], class_id: int, assignment_id: int, payload: dict[str, Any] | None
) -> dict[str, Any]:
    conn = auth.get_db()
    _require_class_access(conn, class_id, user, manage=True)
    existing = conn.execute(
        'SELECT id FROM class_assignments WHERE id = ? AND class_id = ?',
        (assignment_id, class_id),
    ).fetchone()
    if existing is None:
        raise ClassroomError('任务不存在', 404)
    data = payload if isinstance(payload, dict) else {}
    title = _clean_text(data.get('title'), '任务标题', MAX_TITLE)
    description = _clean_text(
        data.get('description', ''), '任务说明', MAX_DESCRIPTION, required=False
    )
    due_at = _normalize_due_at(data.get('due_at'))
    items = _normalize_items(data.get('items'))
    conn.execute(
        'UPDATE class_assignments SET title = ?, description = ?, due_at = ?, items = ? '
        'WHERE id = ? AND class_id = ?',
        (
            title,
            description,
            due_at,
            json.dumps(items, ensure_ascii=False),
            assignment_id,
            class_id,
        ),
    )
    conn.commit()
    row = conn.execute(
        'SELECT * FROM class_assignments WHERE id = ?', (assignment_id,)
    ).fetchone()
    return _serialize_assignment(row)


def delete_assignment(user: dict[str, Any], class_id: int, assignment_id: int) -> dict[str, Any]:
    conn = auth.get_db()
    _require_class_access(conn, class_id, user, manage=True)
    existing = conn.execute(
        'SELECT id FROM class_assignments WHERE id = ? AND class_id = ?',
        (assignment_id, class_id),
    ).fetchone()
    if existing is None:
        raise ClassroomError('任务不存在', 404)
    conn.execute(
        'DELETE FROM class_assignment_baselines WHERE assignment_id = ?', (assignment_id,)
    )
    conn.execute(
        'DELETE FROM class_assignments WHERE id = ? AND class_id = ?',
        (assignment_id, class_id),
    )
    conn.commit()
    return {'id': assignment_id, 'deleted': True}


def remove_student(user: dict[str, Any], class_id: int, member_user_id: int) -> dict[str, Any]:
    conn = auth.get_db()
    _require_class_access(conn, class_id, user, manage=True)
    membership = conn.execute(
        'SELECT role FROM class_members WHERE class_id = ? AND user_id = ?',
        (class_id, member_user_id),
    ).fetchone()
    if membership is None or membership['role'] != 'student':
        raise ClassroomError('学生不存在或已被移除', 404)
    conn.execute(
        "DELETE FROM class_members WHERE class_id = ? AND user_id = ? AND role = 'student'",
        (class_id, member_user_id),
    )
    conn.execute(
        'DELETE FROM class_assignment_baselines '
        'WHERE user_id = ? AND assignment_id IN '
        '(SELECT id FROM class_assignments WHERE class_id = ?)',
        (member_user_id, class_id),
    )
    conn.commit()
    return {'id': member_user_id, 'removed': True}


def regenerate_join_code(user: dict[str, Any], class_id: int) -> dict[str, Any]:
    conn = auth.get_db()
    _require_class_access(conn, class_id, user, manage=True)
    conn.execute('BEGIN IMMEDIATE')
    try:
        new_code = _generate_join_code(conn)
        conn.execute(
            'UPDATE classes SET join_code = ? WHERE id = ?', (new_code, class_id)
        )
        conn.commit()
    except Exception:
        conn.rollback()
        raise
    updated = _get_class_row(conn, class_id)
    return _class_summary(conn, updated, 'teacher')


def _extract_topics(mastery_raw: Any) -> dict[str, Any]:
    if isinstance(mastery_raw, dict):
        state = mastery_raw.get('state')
        if isinstance(state, dict) and isinstance(state.get('topics'), dict):
            return state['topics']
        if isinstance(mastery_raw.get('topics'), dict):
            return mastery_raw['topics']
    return {}


def _to_timestamp_ms(value: Any) -> int | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    if value <= 0:
        return None
    return int(value)


def _parse_progress_state(progress_raw: Any) -> tuple[set[str], dict[str, int] | None]:
    """从 progress JSON 提取 (visited 模块集合, visitedAt 映射)。

    visitedAt 为 None 表示旧客户端/旧数据没有同步模块访问时间戳。
    """
    visited: set[str] = set()
    recent_times: dict[str, int] = {}
    visited_at: dict[str, int] | None = None
    if isinstance(progress_raw, dict):
        raw_visited = progress_raw.get('visited')
        if isinstance(raw_visited, list):
            visited.update(item for item in raw_visited if isinstance(item, str))
        recent = progress_raw.get('recent')
        if isinstance(recent, list):
            for entry in recent:
                if isinstance(entry, dict) and isinstance(entry.get('id'), str):
                    visited.add(entry['id'])
                    ts = _to_timestamp_ms(entry.get('visitedAt'))
                    if ts is not None:
                        recent_times[entry['id']] = max(ts, recent_times.get(entry['id'], 0))
        raw_visited_at = progress_raw.get('visitedAt')
        if isinstance(raw_visited_at, dict):
            visited_at = {}
            for key, value in raw_visited_at.items():
                if not isinstance(key, str) or not key:
                    continue
                ts = _to_timestamp_ms(value)
                if ts is not None:
                    visited_at[key] = ts
            for key, ts in recent_times.items():
                if key not in visited_at:
                    visited_at[key] = ts
    return visited, visited_at


def _parse_snapshot(
    row: sqlite3.Row | None,
) -> tuple[dict[str, Any], set[str], dict[str, int] | None, str | None]:
    """解析 user_progress 行，返回 (topics, visited, visitedAt, updated_at)。"""
    if row is None:
        return {}, set(), None, None
    try:
        mastery_raw = json.loads(row['mastery']) if row['mastery'] else {}
    except (TypeError, ValueError):
        mastery_raw = {}
    topics = _extract_topics(mastery_raw)
    try:
        progress_raw = json.loads(row['progress']) if row['progress'] else {}
    except (TypeError, ValueError):
        progress_raw = {}
    visited, visited_at = _parse_progress_state(progress_raw)
    updated_at = row['updated_at'] if 'updated_at' in row.keys() else None
    return topics, visited, visited_at, updated_at


def _topic_snapshot(topics: dict[str, Any]) -> dict[str, dict[str, int]]:
    """提取主题累计作答快照，用于记录任务基线。"""
    snapshot: dict[str, dict[str, int]] = {}
    for topic_id, raw in topics.items():
        if not isinstance(topic_id, str) or not topic_id or not isinstance(raw, dict):
            continue
        answered = _to_nonneg_int(raw.get('answered'))
        if answered <= 0:
            continue
        correct = min(_to_nonneg_int(raw.get('correct')), answered)
        snapshot[topic_id] = {'answered': answered, 'correct': correct}
    return snapshot


def _module_snapshot(visited: set[str], visited_at: dict[str, int] | None) -> dict[str, int]:
    """任务基线的模块访问快照：模块 id -> 最近访问时间戳（未知时间记为 0）。"""
    if visited_at is None:
        return {module_id: 0 for module_id in visited}
    return {
        module_id: visited_at.get(module_id, 0)
        for module_id in (visited | set(visited_at))
    }


def _load_learning_snapshot_for_user(
    conn: sqlite3.Connection, user_id: int
) -> tuple[dict[str, dict[str, int]], dict[str, int]]:
    row = conn.execute(
        'SELECT mastery, progress FROM user_progress WHERE user_id = ?', (user_id,)
    ).fetchone()
    if row is None:
        return {}, {}
    try:
        mastery_raw = json.loads(row['mastery']) if row['mastery'] else {}
    except (TypeError, ValueError):
        mastery_raw = {}
    try:
        progress_raw = json.loads(row['progress']) if row['progress'] else {}
    except (TypeError, ValueError):
        progress_raw = {}
    visited, visited_at = _parse_progress_state(progress_raw)
    return (
        _topic_snapshot(_extract_topics(mastery_raw)),
        _module_snapshot(visited, visited_at),
    )


def _save_baseline(
    conn: sqlite3.Connection,
    assignment_id: int,
    user_id: int,
    topics: dict[str, dict[str, int]],
    modules: dict[str, int],
    now: str,
) -> None:
    conn.execute(
        'INSERT OR REPLACE INTO class_assignment_baselines '
        '(assignment_id, user_id, topics, modules, created_at) VALUES (?, ?, ?, ?, ?)',
        (
            assignment_id,
            user_id,
            json.dumps(topics, ensure_ascii=False),
            json.dumps(modules, ensure_ascii=False),
            now,
        ),
    )


def _load_baseline_json(raw: Any) -> dict[str, Any]:
    try:
        parsed = json.loads(raw) if raw else {}
    except (TypeError, ValueError):
        parsed = {}
    return parsed if isinstance(parsed, dict) else {}


def _load_baselines(
    conn: sqlite3.Connection, user_id: int, assignment_ids: list[int]
) -> dict[int, dict[str, Any]]:
    if not assignment_ids:
        return {}
    placeholders = ','.join('?' for _ in assignment_ids)
    rows = conn.execute(
        'SELECT assignment_id, topics, modules FROM class_assignment_baselines '
        f'WHERE user_id = ? AND assignment_id IN ({placeholders})',
        [user_id, *assignment_ids],
    ).fetchall()
    result: dict[int, dict[str, Any]] = {}
    for row in rows:
        result[int(row['assignment_id'])] = {
            'topics': _load_baseline_json(row['topics']),
            'modules': _load_baseline_json(row['modules']),
        }
    return result


def _topic_metrics(
    topics: dict[str, Any], topic_id: str, baseline: dict[str, Any] | None = None
) -> tuple[int, float | None]:
    raw = topics.get(topic_id)
    answered = _to_nonneg_int(raw.get('answered')) if isinstance(raw, dict) else 0
    correct = min(_to_nonneg_int(raw.get('correct')), answered) if isinstance(raw, dict) else 0
    if isinstance(baseline, dict):
        base_answered = _to_nonneg_int(baseline.get('answered'))
        base_correct = min(_to_nonneg_int(baseline.get('correct')), base_answered)
        answered = max(0, answered - base_answered)
        correct = max(0, correct - base_correct)
    if answered <= 0:
        return 0, None
    correct = min(correct, answered)
    return answered, round(correct / answered, 4)


def _module_completed(
    ref_id: Any,
    visited: set[str],
    visited_at: dict[str, int] | None,
    baseline_modules: dict[str, Any] | None,
) -> bool:
    module_id = str(ref_id)
    if baseline_modules is None:
        # 旧任务没有基线记录：保持「访问过即完成」的兼容语义
        return module_id in visited
    if module_id not in baseline_modules:
        # 基线时未访问过该模块，任务布置后访问即完成
        return module_id in visited
    # 基线时已访问过：必须有更新时间戳（>1 视为旧数据占位值）才算重新访问
    base_ts = _to_nonneg_int(baseline_modules.get(module_id))
    if visited_at is None:
        return False
    current_ts = visited_at.get(module_id)
    if current_ts is None:
        return False
    return current_ts > max(base_ts, 1)


def _item_status(
    item: dict[str, Any],
    topics: dict[str, Any],
    visited: set[str],
    visited_at: dict[str, int] | None,
    baseline: dict[str, Any] | None,
) -> dict[str, Any]:
    baseline_topics = baseline.get('topics') if isinstance(baseline, dict) else None
    baseline_modules = baseline.get('modules') if isinstance(baseline, dict) else None
    if item.get('kind') == 'topic':
        topic_id = str(item.get('ref_id'))
        topic_baseline = (
            baseline_topics.get(topic_id) if isinstance(baseline_topics, dict) else None
        )
        answered, accuracy = _topic_metrics(topics, topic_id, topic_baseline)
        target = max(1, _to_nonneg_int(item.get('target')) or DEFAULT_TOPIC_TARGET)
        return {
            'kind': 'topic',
            'ref_id': item.get('ref_id'),
            'label': item.get('label', ''),
            'target': target,
            'value': answered,
            'accuracy': accuracy,
            'completed': answered >= target,
        }
    done = _module_completed(item.get('ref_id'), visited, visited_at, baseline_modules)
    return {
        'kind': 'module',
        'ref_id': item.get('ref_id'),
        'label': item.get('label', ''),
        'target': 1,
        'value': 1 if done else 0,
        'accuracy': None,
        'completed': done,
    }


def _assignment_progress(
    assignment: dict[str, Any],
    topics: dict[str, Any],
    visited: set[str],
    visited_at: dict[str, int] | None = None,
    baseline: dict[str, Any] | None = None,
) -> dict[str, Any]:
    statuses = [
        _item_status(item, topics, visited, visited_at, baseline)
        for item in assignment.get('items', [])
    ]
    return {
        'completed': bool(statuses) and all(status['completed'] for status in statuses),
        'items': statuses,
    }


def get_class_detail(user: dict[str, Any], class_id: int) -> dict[str, Any]:
    conn = auth.get_db()
    class_row, role = _require_class_access(conn, class_id, user)
    assignments = _fetch_assignments(conn, class_id)
    progress_row = conn.execute(
        'SELECT mastery, progress, updated_at FROM user_progress WHERE user_id = ?',
        (user['id'],),
    ).fetchone()
    topics, visited, visited_at, _ = _parse_snapshot(progress_row)
    baselines = _load_baselines(conn, user['id'], [int(a['id']) for a in assignments])
    return {
        'class': _class_summary(conn, class_row, role),
        'role': role,
        'assignments': [
            {
                **assignment,
                'progress': _assignment_progress(
                    assignment,
                    topics,
                    visited,
                    visited_at,
                    baselines.get(int(assignment['id'])),
                ),
            }
            for assignment in assignments
        ],
    }


def _build_analytics_payload(
    conn: sqlite3.Connection, class_row: sqlite3.Row, role: str
) -> dict[str, Any]:
    class_id = class_row['id']
    assignments = _fetch_assignments(conn, class_id)
    student_rows = conn.execute(
        """
        SELECT u.id AS user_id, u.username, cm.joined_at,
               p.mastery AS mastery, p.progress AS progress, p.updated_at AS updated_at
          FROM class_members cm
          JOIN users u ON u.id = cm.user_id
          LEFT JOIN user_progress p ON p.user_id = cm.user_id
         WHERE cm.class_id = ? AND cm.role = 'student'
         ORDER BY cm.joined_at ASC, u.id ASC
        """,
        (class_id,),
    ).fetchall()

    # 专题列：所有任务里出现过的 topic，按首次出现顺序去重；同一主题多次出现时取最大目标题数
    topic_columns: dict[str, dict[str, Any]] = {}
    for assignment in reversed(assignments):
        for item in assignment.get('items', []):
            if item.get('kind') != 'topic':
                continue
            topic_id = str(item.get('ref_id'))
            target = max(1, _to_nonneg_int(item.get('target')) or DEFAULT_TOPIC_TARGET)
            if topic_id not in topic_columns:
                topic_columns[topic_id] = {
                    'id': topic_id,
                    'label': str(item.get('label') or topic_id),
                    'target': target,
                }
            else:
                topic_columns[topic_id]['target'] = max(topic_columns[topic_id]['target'], target)
    topics_meta = list(topic_columns.values())

    students: list[dict[str, Any]] = []
    heatmap_rows: list[dict[str, Any]] = []
    assignment_ids = [int(assignment['id']) for assignment in assignments]
    for row in student_rows:
        topics, visited, visited_at, updated_at = _parse_snapshot(row)
        baselines = _load_baselines(conn, row['user_id'], assignment_ids)
        assignment_status: dict[int, bool] = {}
        completed_count = 0
        for assignment in assignments:
            progress = _assignment_progress(
                assignment,
                topics,
                visited,
                visited_at,
                baselines.get(int(assignment['id'])),
            )
            assignment_status[assignment['id']] = progress['completed']
            if progress['completed']:
                completed_count += 1

        cells: dict[str, dict[str, Any]] = {}
        accuracies: list[float] = []
        answered_total = 0
        for meta in topics_meta:
            answered, accuracy = _topic_metrics(topics, meta['id'])
            answered_total += answered
            if accuracy is not None:
                accuracies.append(accuracy)
            cells[meta['id']] = {
                'answered': answered,
                'accuracy': accuracy,
                'completed': answered >= meta['target'],
            }
        average_accuracy = round(sum(accuracies) / len(accuracies), 4) if accuracies else None
        students.append(
            {
                'id': row['user_id'],
                'username': row['username'],
                'joined_at': row['joined_at'],
                'updated_at': updated_at,
                'completed_assignments': completed_count,
                'total_assignments': len(assignments),
                'average_accuracy': average_accuracy,
                'answered_total': answered_total,
                'assignment_status': assignment_status,
            }
        )
        heatmap_rows.append(
            {'student_id': row['user_id'], 'username': row['username'], 'cells': cells}
        )

    student_count = len(student_rows)
    assignment_summaries = []
    for assignment in assignments:
        completed_count = sum(
            1 for student in students if student['assignment_status'].get(assignment['id'])
        )
        assignment_summaries.append(
            {
                'id': assignment['id'],
                'title': assignment['title'],
                'due_at': assignment['due_at'],
                'completed_count': completed_count,
                'student_count': student_count,
                'completion_rate': round(completed_count / student_count, 4)
                if student_count
                else 0.0,
            }
        )

    weak_topics: list[dict[str, Any]] = []
    for meta in topics_meta:
        accuracies = [
            row['cells'][meta['id']]['accuracy']
            for row in heatmap_rows
            if row['cells'][meta['id']]['answered'] > 0
            and row['cells'][meta['id']]['accuracy'] is not None
        ]
        if accuracies:
            weak_topics.append(
                {
                    'id': meta['id'],
                    'label': meta['label'],
                    'accuracy': round(sum(accuracies) / len(accuracies), 4),
                    'answered_students': len(accuracies),
                    'student_count': student_count,
                }
            )
    weak_topics.sort(key=lambda item: (item['accuracy'], -item['answered_students']))

    average_completion_rate = (
        round(
            sum(item['completion_rate'] for item in assignment_summaries)
            / len(assignment_summaries),
            4,
        )
        if assignment_summaries and student_count
        else 0.0
    )
    student_accuracies = [
        student['average_accuracy']
        for student in students
        if student['average_accuracy'] is not None
    ]
    average_accuracy = (
        round(sum(student_accuracies) / len(student_accuracies), 4)
        if student_accuracies
        else None
    )

    return {
        'class': _class_summary(conn, class_row, role),
        'summary': {
            'student_count': student_count,
            'assignment_count': len(assignments),
            'average_completion_rate': average_completion_rate,
            'average_accuracy': average_accuracy,
        },
        'students': students,
        'assignments': assignment_summaries,
        'heatmap': {'topics': topics_meta, 'rows': heatmap_rows},
        'weak_topics': weak_topics[:5],
    }


def get_analytics(user: dict[str, Any], class_id: int) -> dict[str, Any]:
    conn = auth.get_db()
    class_row, role = _require_class_access(conn, class_id, user, manage=True)
    return _build_analytics_payload(conn, class_row, role)


WEEKLY_REPORT_DAYS = 7
WEEKLY_WEAK_MIN_ATTEMPTS = 2
WEEKLY_WEAK_ACCURACY = 0.7


def _event_dt(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace('Z', '+00:00'))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


def get_weekly_report(
    user: dict[str, Any],
    class_id: int,
    *,
    days: int = WEEKLY_REPORT_DAYS,
    now: datetime | None = None,
) -> dict[str, Any]:
    """教师周报：统计最近 N 天班级作答活跃度、正确率趋势与薄弱知识点。

    数据来自 learning_events 的 attempt 事件（按学生加入班级后上报的作答），
    并与上一周期对比给出作答量与正确率变化；任务完成情况沿用学情看板口径。
    """
    conn = auth.get_db()
    class_row, role = _require_class_access(conn, class_id, user, manage=True)
    days = max(1, min(31, int(days)))
    end = now or datetime.now(timezone.utc)
    if end.tzinfo is None:
        end = end.replace(tzinfo=timezone.utc)
    end = end.astimezone(timezone.utc)
    today = end.date()
    start_day = today - timedelta(days=days - 1)
    start = datetime.combine(start_day, time.min, tzinfo=timezone.utc)
    prev_start = start - timedelta(days=days)

    student_rows = conn.execute(
        """
        SELECT u.id AS user_id, u.username
          FROM class_members cm
          JOIN users u ON u.id = cm.user_id
         WHERE cm.class_id = ? AND cm.role = 'student'
         ORDER BY u.username ASC, u.id ASC
        """,
        (class_id,),
    ).fetchall()
    students_by_id = {int(row['user_id']): str(row['username']) for row in student_rows}

    events: list[tuple[int, str | None, bool, datetime]] = []
    if students_by_id:
        placeholders = ','.join('?' for _ in students_by_id)
        lower_bound = (prev_start - timedelta(days=1)).isoformat(timespec='seconds')
        rows = conn.execute(
            'SELECT user_id, topic_id, correct, created_at FROM learning_events '
            f"WHERE kind = 'attempt' AND created_at >= ? AND user_id IN ({placeholders}) "
            'ORDER BY created_at ASC, id ASC',
            [lower_bound, *students_by_id.keys()],
        ).fetchall()
        for row in rows:
            created = _event_dt(row['created_at'])
            if created is None or created < prev_start:
                continue
            events.append(
                (int(row['user_id']), row['topic_id'], bool(row['correct']), created)
            )

    daily_map: dict[Any, dict[str, Any]] = {}
    for offset in range(days):
        day = start_day + timedelta(days=offset)
        daily_map[day] = {'attempts': 0, 'correct': 0, 'students': set()}

    topic_stats: dict[str, dict[str, Any]] = {}
    student_stats: dict[int, dict[str, Any]] = {
        user_id: {
            'id': user_id,
            'username': username,
            'attempts': 0,
            'correct': 0,
            'active_days': set(),
            'last_active_at': None,
        }
        for user_id, username in students_by_id.items()
    }
    current_attempts = 0
    current_correct = 0
    prev_attempts = 0
    prev_correct = 0
    active_students: set[int] = set()
    for user_id, topic_id, correct, created in events:
        if created < start:
            if prev_start <= created < start:
                prev_attempts += 1
                prev_correct += 1 if correct else 0
            continue
        if created > end:
            continue
        current_attempts += 1
        current_correct += 1 if correct else 0
        active_students.add(user_id)
        day = created.date()
        bucket = daily_map.get(day)
        if bucket is not None:
            bucket['attempts'] += 1
            bucket['correct'] += 1 if correct else 0
            bucket['students'].add(user_id)
        entry = student_stats.get(user_id)
        if entry is not None:
            entry['attempts'] += 1
            entry['correct'] += 1 if correct else 0
            entry['active_days'].add(day)
            entry['last_active_at'] = created.isoformat(timespec='seconds')
        if topic_id:
            stat = topic_stats.setdefault(
                topic_id,
                {
                    'id': topic_id,
                    'label': TOPIC_LABELS.get(topic_id, topic_id),
                    'attempts': 0,
                    'correct': 0,
                },
            )
            stat['attempts'] += 1
            stat['correct'] += 1 if correct else 0

    daily: list[dict[str, Any]] = []
    for offset in range(days):
        day = start_day + timedelta(days=offset)
        bucket = daily_map[day]
        attempts = int(bucket['attempts'])
        correct_count = int(bucket['correct'])
        daily.append(
            {
                'date': day.isoformat(),
                'attempts': attempts,
                'correct': correct_count,
                'accuracy': round(correct_count / attempts, 4) if attempts else None,
                'active_students': len(bucket['students']),
            }
        )

    topics: list[dict[str, Any]] = []
    for stat in topic_stats.values():
        attempts = int(stat['attempts'])
        correct_count = int(stat['correct'])
        topics.append(
            {
                'id': stat['id'],
                'label': stat['label'],
                'attempts': attempts,
                'correct': correct_count,
                'accuracy': round(correct_count / attempts, 4) if attempts else None,
            }
        )
    topics.sort(
        key=lambda item: (
            -item['attempts'],
            item['accuracy'] if item['accuracy'] is not None else 1.0,
            item['id'],
        )
    )
    weak_topics = [
        item
        for item in topics
        if item['attempts'] >= WEEKLY_WEAK_MIN_ATTEMPTS
        and item['accuracy'] is not None
        and item['accuracy'] < WEEKLY_WEAK_ACCURACY
    ]
    weak_topics.sort(key=lambda item: (item['accuracy'], -item['attempts']))

    students: list[dict[str, Any]] = []
    for entry in student_stats.values():
        attempts = int(entry['attempts'])
        correct_count = int(entry['correct'])
        students.append(
            {
                'id': entry['id'],
                'username': entry['username'],
                'attempts': attempts,
                'correct': correct_count,
                'accuracy': round(correct_count / attempts, 4) if attempts else None,
                'active_days': len(entry['active_days']),
                'last_active_at': entry['last_active_at'],
            }
        )
    students.sort(key=lambda item: (-item['attempts'], item['username']))

    current_accuracy = round(current_correct / current_attempts, 4) if current_attempts else None
    prev_accuracy = round(prev_correct / prev_attempts, 4) if prev_attempts else None
    analytics = _build_analytics_payload(conn, class_row, role)
    return {
        'class': _class_summary(conn, class_row, role),
        'role': role,
        'range': {
            'start': start.isoformat(timespec='seconds'),
            'end': end.isoformat(timespec='seconds'),
            'days': days,
        },
        'summary': {
            'student_count': len(students_by_id),
            'active_students': len(active_students),
            'attempts': current_attempts,
            'correct': current_correct,
            'accuracy': current_accuracy,
            'prev_attempts': prev_attempts,
            'prev_accuracy': prev_accuracy,
            'attempts_delta': current_attempts - prev_attempts,
            'accuracy_delta': round(current_accuracy - prev_accuracy, 4)
            if current_accuracy is not None and prev_accuracy is not None
            else None,
        },
        'daily': daily,
        'topics': topics,
        'weak_topics': weak_topics[:5],
        'students': students,
        'assignments': analytics['assignments'],
        'generated_at': end.isoformat(timespec='seconds'),
    }


def _csv_safe(value: Any) -> str:
    text = '' if value is None else str(value)
    if text.startswith(('=', '+', '-', '@', '\t', '\r')):
        return "'" + text
    return text


def _format_pct(value: float | None) -> str:
    return '-' if value is None else f'{value * 100:.1f}%'


def export_csv(user: dict[str, Any], class_id: int) -> tuple[str, str]:
    conn = auth.get_db()
    class_row, role = _require_class_access(conn, class_id, user, manage=True)
    payload = _build_analytics_payload(conn, class_row, role)
    topics_meta = payload['heatmap']['topics']
    heatmap_by_student = {row['student_id']: row for row in payload['heatmap']['rows']}

    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator='\n')
    headers = ['用户名', '加入时间', '已完成任务', '任务总数', '平均正确率', '累计作答题数']
    for meta in topics_meta:
        headers.extend(
            [
                _csv_safe(f"主题：{meta['label']} 作答数"),
                _csv_safe(f"主题：{meta['label']} 正确率"),
            ]
        )
    for assignment in payload['assignments']:
        headers.append(_csv_safe(f"任务：{assignment['title']}"))
    writer.writerow(headers)

    for student in payload['students']:
        row = [
            _csv_safe(student['username']),
            student['joined_at'],
            student['completed_assignments'],
            student['total_assignments'],
            _format_pct(student['average_accuracy']),
            student['answered_total'],
        ]
        cells = heatmap_by_student.get(student['id'], {}).get('cells', {})
        for meta in topics_meta:
            cell = cells.get(meta['id'], {'answered': 0, 'accuracy': None})
            row.extend([cell['answered'], _format_pct(cell['accuracy'])])
        for assignment in payload['assignments']:
            row.append(
                '已完成' if student['assignment_status'].get(assignment['id']) else '未完成'
            )
        writer.writerow(row)
    return f'class-{class_id}-report.csv', '\ufeff' + buffer.getvalue()
