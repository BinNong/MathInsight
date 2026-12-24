"""学习事件服务：记录逐题作答/模块访问，并提供掌握度模型与自适应练习。

事件表是学情趋势、掌握度模型与自适应练习的基础数据源：
- 客户端每次作答上报一条 attempt 事件（失败静默忽略，不影响答题）；
- 掌握度模型基于 attempt 事件，按题目难度加权、按半衰期做时间衰减，
  并用作答量置信度抑制「只做一题就满分」的高估；
- 自适应练习按目标正确率区间（默认 75%–85%）为每名学生动态组题，
  优先薄弱/未练主题，同一主题内错题重练优先。
"""
from __future__ import annotations

import math
import re
from datetime import datetime, timezone
from typing import Any

from app import auth
from app.services.question_bank_service import TOPIC_LABELS, get_question_bank

ALLOWED_KINDS = ('attempt', 'module_visit')
MAX_EVENTS_PER_BATCH = 50
MAX_SOURCE_LENGTH = 32
REF_RE = re.compile(r'^[a-z0-9][a-z0-9-]{0,63}$')

MASTERY_HALF_LIFE_DAYS = 21.0
DIFFICULTY_WEIGHTS = {1: 1.0, 2: 2.0, 3: 3.0}
# 掌握度置信度：confidence = 1 - exp(-answered / 8)，8 题约 63%，16 题约 86%
MASTERY_CONFIDENCE_SCALE = 8.0
MASTERY_LEVEL3_MIN_ANSWERED = 8
MASTERY_LEVEL3_MIN_SCORE = 70.0
MASTERY_LEVEL2_MIN_ANSWERED = 3
MASTERY_LEVEL2_MIN_SCORE = 40.0

ADAPTIVE_DEFAULT_LIMIT = 10
ADAPTIVE_MIN_LIMIT = 1
ADAPTIVE_MAX_LIMIT = 20
ADAPTIVE_DEFAULT_TARGET = 0.8
ADAPTIVE_MIN_TARGET = 0.5
ADAPTIVE_MAX_TARGET = 0.95
ADAPTIVE_MAX_OFFSET = 100000
NO_PRACTICE_ABILITY = 0.25
# 难度对「剩余失误概率」的放大系数：越难，预计正确率越低
DIFFICULTY_FAILURE_FACTORS = {1: 0.25, 2: 0.55, 3: 0.85}


class LearningEventError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def _parse_iso(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace('Z', '+00:00'))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc)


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


# ---------------------------------------------------------------------------
# 掌握度模型
# ---------------------------------------------------------------------------


def _difficulty_of(question: dict[str, Any] | None) -> int:
    if not isinstance(question, dict):
        return 2
    try:
        value = int(question.get('difficulty', 2))
    except (TypeError, ValueError):
        return 2
    return value if value in DIFFICULTY_WEIGHTS else 2


def _mastery_level(score: float, answered: int) -> int:
    if answered <= 0:
        return 0
    if answered >= MASTERY_LEVEL3_MIN_ANSWERED and score >= MASTERY_LEVEL3_MIN_SCORE:
        return 3
    if answered >= MASTERY_LEVEL2_MIN_ANSWERED and score >= MASTERY_LEVEL2_MIN_SCORE:
        return 2
    return 1


def compute_mastery(
    conn: Any, user_id: int, now: datetime | None = None
) -> dict[str, Any]:
    """基于 attempt 事件计算主题掌握度。

    计分口径：
    - 难度加权：基础/进阶/挑战分别记 1/2/3 权重，难题答对更有价值；
    - 时间衰减：按 21 天半衰期对历史作答降权，近期表现权重更高；
    - 置信度：1 - exp(-作答数/8)，作答越少分数越保守；
    - 掌握度分数 score = 100 × 难度加权正确率 × 置信度（0–100）。
    """
    now_dt = now or datetime.now(timezone.utc)
    if now_dt.tzinfo is None:
        now_dt = now_dt.replace(tzinfo=timezone.utc)
    now_dt = now_dt.astimezone(timezone.utc)

    rows = conn.execute(
        "SELECT topic_id, ref_id, correct, created_at FROM learning_events "
        "WHERE user_id = ? AND kind = 'attempt' AND topic_id IS NOT NULL "
        "ORDER BY created_at ASC, id ASC",
        (user_id,),
    ).fetchall()
    bank = get_question_bank()
    stats: dict[str, dict[str, Any]] = {}
    for row in rows:
        topic_id = str(row['topic_id'])
        difficulty = _difficulty_of(bank.by_id(str(row['ref_id'])))
        weight = DIFFICULTY_WEIGHTS[difficulty]
        created = _parse_iso(row['created_at'])
        if created is None:
            decay = 1.0
        else:
            age_days = max(0.0, (now_dt - created).total_seconds() / 86400.0)
            decay = 0.5 ** (age_days / MASTERY_HALF_LIFE_DAYS)
        entry = stats.setdefault(
            topic_id,
            {
                'topic_id': topic_id,
                'label': TOPIC_LABELS.get(topic_id, topic_id),
                'answered': 0,
                'correct': 0,
                'weighted_total': 0.0,
                'weighted_correct': 0.0,
                'last_attempt_at': None,
            },
        )
        correct = 1 if row['correct'] else 0
        entry['answered'] += 1
        entry['correct'] += correct
        entry['weighted_total'] += weight * decay
        entry['weighted_correct'] += weight * decay * correct
        if isinstance(row['created_at'], str):
            entry['last_attempt_at'] = row['created_at']

    topics: list[dict[str, Any]] = []
    total_answered = 0
    total_correct = 0
    for entry in stats.values():
        answered = int(entry['answered'])
        correct = int(entry['correct'])
        total_answered += answered
        total_correct += correct
        accuracy = round(correct / answered, 4) if answered else 0.0
        weighted_total = float(entry['weighted_total'])
        weighted_accuracy = (
            round(float(entry['weighted_correct']) / weighted_total, 4)
            if weighted_total > 0
            else 0.0
        )
        confidence = round(1 - math.exp(-answered / MASTERY_CONFIDENCE_SCALE), 4)
        score = round(100 * weighted_accuracy * confidence, 1)
        level = _mastery_level(score, answered)
        topics.append(
            {
                'topic_id': entry['topic_id'],
                'label': entry['label'],
                'answered': answered,
                'correct': correct,
                'accuracy': accuracy,
                'weighted_accuracy': weighted_accuracy,
                'confidence': confidence,
                'score': score,
                'level': level,
                'weak': level <= 1,
                'last_attempt_at': entry['last_attempt_at'],
            }
        )
    topics.sort(key=lambda item: (item['score'], -item['answered'], item['topic_id']))
    weak_ids = [item['topic_id'] for item in topics if item['weak']]
    overall_accuracy = round(total_correct / total_answered, 4) if total_answered else None
    return {
        'topics': topics,
        'summary': {
            'answered': total_answered,
            'correct': total_correct,
            'accuracy': overall_accuracy,
            'topics_practiced': len(topics),
            'weak_topic_ids': weak_ids,
            'half_life_days': MASTERY_HALF_LIFE_DAYS,
        },
        'generated_at': now_dt.isoformat(timespec='seconds'),
    }


def get_mastery(user: dict[str, Any]) -> dict[str, Any]:
    conn = auth.get_db()
    return compute_mastery(conn, int(user['id']))


# ---------------------------------------------------------------------------
# 自适应练习
# ---------------------------------------------------------------------------


def expected_accuracy(ability: float, difficulty: int) -> float:
    """按掌握度能力值与题目难度估计作答正确率。

    p = 1 - (1 - ability) × failure_factor(difficulty)，截断到 [0.05, 0.95]。
    未练主题 ability=0.25 时，基础题预计正确率约 81%，落在 75%–85% 目标区间。
    """
    factor = DIFFICULTY_FAILURE_FACTORS.get(difficulty, DIFFICULTY_FAILURE_FACTORS[2])
    value = 1.0 - (1.0 - ability) * factor
    return round(max(0.05, min(0.95, value)), 4)


def _rotate(items: list[Any], offset: int) -> list[Any]:
    if not items:
        return []
    shift = offset % len(items)
    if shift == 0:
        return list(items)
    return items[shift:] + items[:shift]


def _parse_adaptive_limit(raw: Any) -> int:
    if raw is None or raw == '':
        return ADAPTIVE_DEFAULT_LIMIT
    if isinstance(raw, bool):
        raise LearningEventError('limit 需为整数')
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise LearningEventError('limit 需为整数') from exc
    if value < ADAPTIVE_MIN_LIMIT or value > ADAPTIVE_MAX_LIMIT:
        raise LearningEventError(
            f'limit 需在 {ADAPTIVE_MIN_LIMIT} 到 {ADAPTIVE_MAX_LIMIT} 之间'
        )
    return value


def _parse_adaptive_target(raw: Any) -> float:
    if raw is None or raw == '':
        return ADAPTIVE_DEFAULT_TARGET
    if isinstance(raw, bool):
        raise LearningEventError('target 需为 0.5 到 0.95 之间的数字')
    try:
        value = float(raw)
    except (TypeError, ValueError) as exc:
        raise LearningEventError('target 需为 0.5 到 0.95 之间的数字') from exc
    if not math.isfinite(value) or value < ADAPTIVE_MIN_TARGET or value > ADAPTIVE_MAX_TARGET:
        raise LearningEventError(
            f'target 需在 {ADAPTIVE_MIN_TARGET} 到 {ADAPTIVE_MAX_TARGET} 之间'
        )
    return value


def _parse_adaptive_offset(raw: Any) -> int:
    if raw is None or raw == '':
        return 0
    if isinstance(raw, bool):
        raise LearningEventError('offset 需为非负整数')
    try:
        value = int(raw)
    except (TypeError, ValueError) as exc:
        raise LearningEventError('offset 需为非负整数') from exc
    if value < 0 or value > ADAPTIVE_MAX_OFFSET:
        raise LearningEventError('offset 需为非负整数')
    return value


def _practice_question(question: dict[str, Any]) -> dict[str, Any]:
    return {
        'id': str(question['id']),
        'topic': str(question.get('topic', '')),
        'difficulty': _difficulty_of(question),
        'q': str(question.get('q', '')),
        'options': list(question.get('options') or []),
        'answer': int(question.get('answer', 0)),
        'explain': str(question.get('explain', '')),
        'steps': list(question.get('steps') or []),
        'keyIdea': str(question.get('keyIdea', '')),
        'pitfall': str(question.get('pitfall', '')),
        'related': list(question.get('related') or []),
        'formula': str(question.get('formula', '')),
    }


def _adaptive_reason(
    topic_stat: dict[str, Any] | None,
    difficulty: int,
    last_correct: int | None,
    expected: float,
    target: float,
) -> str:
    if last_correct == 0:
        return '错题重练'
    if topic_stat is None:
        return '新主题热身'
    if topic_stat['level'] <= 1:
        return '薄弱主题巩固'
    if difficulty == 3 or topic_stat['score'] >= 70:
        return '挑战提升'
    if expected > target:
        return '巩固熟练度'
    return '保持手感'


def _topic_bucket(topic_stat: dict[str, Any] | None) -> int:
    if topic_stat is None:
        return 1  # 未练主题：从基础题热身
    if topic_stat['level'] <= 1:
        return 0  # 薄弱主题优先
    if topic_stat['score'] < 70:
        return 2
    return 3


def select_adaptive_questions(
    user_id: int,
    *,
    limit: Any = None,
    target: Any = None,
    offset: Any = None,
    now: datetime | None = None,
    conn: Any = None,
) -> dict[str, Any]:
    """按目标正确率为学生挑选一组自适应练习题。"""
    parsed_limit = _parse_adaptive_limit(limit)
    parsed_target = _parse_adaptive_target(target)
    parsed_offset = _parse_adaptive_offset(offset)

    now_dt = now or datetime.now(timezone.utc)
    if now_dt.tzinfo is None:
        now_dt = now_dt.replace(tzinfo=timezone.utc)
    now_dt = now_dt.astimezone(timezone.utc)

    db_conn = conn or auth.get_db()
    mastery = compute_mastery(db_conn, user_id, now=now_dt)
    by_topic = {str(item['topic_id']): item for item in mastery['topics']}

    # 最近一次作答结果：0 = 最近答错，1 = 最近答对
    last_attempt: dict[str, int] = {}
    attempt_rows = db_conn.execute(
        "SELECT ref_id, correct FROM learning_events "
        "WHERE user_id = ? AND kind = 'attempt' ORDER BY created_at ASC, id ASC",
        (user_id,),
    ).fetchall()
    for row in attempt_rows:
        last_attempt[str(row['ref_id'])] = 1 if row['correct'] else 0

    bank = get_question_bank()
    grouped: dict[str, list[dict[str, Any]]] = {}
    for question in bank.all_questions():
        if not isinstance(question, dict) or not question.get('id'):
            continue
        topic_id = str(question.get('topic', ''))
        if topic_id not in TOPIC_LABELS:
            continue
        grouped.setdefault(topic_id, []).append(question)

    # 主题优先级：薄弱 → 未练 → 中等 → 掌握较好；同档按主题 id 稳定排序后按 offset 轮转
    buckets: dict[int, list[str]] = {0: [], 1: [], 2: [], 3: []}
    for topic_id in sorted(grouped):
        buckets[_topic_bucket(by_topic.get(topic_id))].append(topic_id)
    ordered_topics: list[str] = []
    for bucket_id in (0, 1, 2, 3):
        ordered_topics.extend(_rotate(buckets[bucket_id], parsed_offset))

    def build_queue(topic_id: str) -> list[dict[str, Any]]:
        stat = by_topic.get(topic_id)
        ability = stat['score'] / 100.0 if stat else NO_PRACTICE_ABILITY
        difficulty_rank = sorted(
            (1, 2, 3),
            key=lambda d: (
                abs(expected_accuracy(ability, d) - parsed_target),
                d,
            ),
        )
        questions = grouped.get(topic_id, [])
        queue: list[dict[str, Any]] = []
        for difficulty in difficulty_rank:
            band = [q for q in questions if _difficulty_of(q) == difficulty]
            band = sorted(band, key=lambda q: str(q['id']))
            band = _rotate(band, parsed_offset)
            # 错题重练优先，其次未作答，最后是最近答对的题
            band.sort(
                key=lambda q: (
                    0
                    if last_attempt.get(str(q['id'])) == 0
                    else 2
                    if last_attempt.get(str(q['id'])) == 1
                    else 1
                )
            )
            queue.extend(band)
        return queue

    queues = {topic_id: build_queue(topic_id) for topic_id in ordered_topics}
    pointers = {topic_id: 0 for topic_id in ordered_topics}
    selected: list[dict[str, Any]] = []
    while len(selected) < parsed_limit:
        progressed = False
        for topic_id in ordered_topics:
            if len(selected) >= parsed_limit:
                break
            index = pointers[topic_id]
            queue = queues[topic_id]
            if index >= len(queue):
                continue
            question = queue[index]
            pointers[topic_id] = index + 1
            stat = by_topic.get(topic_id)
            ability = stat['score'] / 100.0 if stat else NO_PRACTICE_ABILITY
            difficulty = _difficulty_of(question)
            expected = expected_accuracy(ability, difficulty)
            question_id = str(question['id'])
            last_correct = last_attempt.get(question_id)
            selected.append(
                {
                    'id': question_id,
                    'topic': topic_id,
                    'topic_label': TOPIC_LABELS.get(topic_id, topic_id),
                    'difficulty': difficulty,
                    'expected_accuracy': expected,
                    'reason': _adaptive_reason(
                        stat, difficulty, last_correct, expected, parsed_target
                    ),
                    'question': _practice_question(question),
                }
            )
            progressed = True
        if not progressed:
            break

    focus_topics: list[dict[str, Any]] = []
    seen_topics: set[str] = set()
    for item in selected:
        topic_id = item['topic']
        if topic_id in seen_topics:
            continue
        seen_topics.add(topic_id)
        stat = by_topic.get(topic_id)
        focus_topics.append(
            {
                'topic_id': topic_id,
                'label': item['topic_label'],
                'score': stat['score'] if stat else 0.0,
                'status': 'new'
                if stat is None
                else ('weak' if stat['level'] <= 1 else 'steady'),
            }
        )
        if len(focus_topics) >= 3:
            break

    band_low = max(ADAPTIVE_MIN_TARGET, round(parsed_target - 0.05, 2))
    band_high = min(ADAPTIVE_MAX_TARGET, round(parsed_target + 0.05, 2))
    return {
        'target_accuracy': round(parsed_target, 2),
        'target_band': [band_low, band_high],
        'limit': parsed_limit,
        'offset': parsed_offset,
        'focus_topics': focus_topics,
        'items': selected,
        'generated_at': now_dt.isoformat(timespec='seconds'),
    }


def get_adaptive(
    user: dict[str, Any],
    *,
    limit: Any = None,
    target: Any = None,
    offset: Any = None,
) -> dict[str, Any]:
    return select_adaptive_questions(
        int(user['id']), limit=limit, target=target, offset=offset
    )
