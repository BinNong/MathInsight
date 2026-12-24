"""掌握度模型与自适应练习接口测试。"""
import math
from datetime import datetime, timedelta, timezone

import pytest

from app import auth
from app.services.question_bank_service import get_question_bank


@pytest.fixture(autouse=True)
def enable_auth_guard(app):
    app.config['TESTING_SKIP_AUTH'] = False


def _register(app, client, username: str, password: str = 'masterypass123'):
    with app.app_context():
        code = auth.create_invite_codes(1, note='mastery-test')[0]
    response = client.post(
        '/api/auth/register',
        json={'username': username, 'password': password, 'invite_code': code},
    )
    assert response.status_code == 201, response.get_json()
    data = response.get_json()['data']
    return {'Authorization': f"Bearer {data['token']}"}, data['user']


def _insert_attempts(app, user_id: int, attempts):
    with app.app_context():
        conn = auth.get_db()
        conn.executemany(
            'INSERT INTO learning_events '
            '(user_id, kind, topic_id, ref_id, correct, source, created_at) '
            "VALUES (?, 'attempt', ?, ?, ?, 'practice', ?)",
            [
                (user_id, topic_id, ref_id, 1 if correct else 0, created_at.isoformat(timespec='seconds'))
                for topic_id, ref_id, correct, created_at in attempts
            ],
        )
        conn.commit()


def _question_id(topic: str, difficulty: int) -> str:
    for question in get_question_bank().all_questions():
        if question.get('topic') == topic and question.get('difficulty') == difficulty:
            return str(question['id'])
    raise AssertionError(f'题库缺少主题 {topic} 难度 {difficulty} 的题目')


class TestMasteryModel:
    def test_mastery_requires_login(self, client):
        assert client.get('/api/learning/mastery').status_code == 401

    def test_mastery_weights_difficulty_decay_and_confidence(self, app, client):
        headers, user = _register(app, client, 'mastery_user1')
        now = datetime.now(timezone.utc)
        easy = _question_id('limit-calc', 1)
        mid = _question_id('limit-calc', 2)
        hard = _question_id('limit-calc', 3)
        deriv_mid = _question_id('deriv-calc', 2)
        attempts = [
            ('limit-calc', easy, True, now),
            ('limit-calc', hard, False, now),
            # 21 天前的作答按半衰期衰减为 0.5 权重
            ('limit-calc', mid, True, now - timedelta(days=21)),
            *[('deriv-calc', deriv_mid, True, now) for _ in range(8)],
        ]
        _insert_attempts(app, user['id'], attempts)

        response = client.get('/api/learning/mastery', headers=headers)
        assert response.status_code == 200, response.get_json()
        data = response.get_json()['data']
        topics = {item['topic_id']: item for item in data['topics']}

        lc = topics['limit-calc']
        assert lc['label'] == '极限计算'
        assert lc['answered'] == 3
        assert lc['correct'] == 2
        assert lc['accuracy'] == pytest.approx(2 / 3, abs=1e-4)
        assert lc['weighted_accuracy'] == pytest.approx(0.4, abs=1e-3)
        assert lc['weighted_accuracy'] < lc['accuracy']
        confidence = 1 - math.exp(-3 / 8)
        assert lc['confidence'] == pytest.approx(confidence, abs=1e-3)
        assert lc['score'] == pytest.approx(100 * 0.4 * confidence, abs=0.6)
        assert lc['level'] == 1
        assert lc['weak'] is True

        dc = topics['deriv-calc']
        assert dc['answered'] == 8
        assert dc['weighted_accuracy'] == pytest.approx(1.0)
        assert dc['confidence'] == pytest.approx(1 - math.exp(-1), abs=1e-3)
        assert dc['score'] == pytest.approx(100 * (1 - math.exp(-1)), abs=0.5)
        assert dc['level'] == 2
        assert dc['weak'] is False

        # 掌握度列表按分数升序（薄弱优先）
        assert [item['topic_id'] for item in data['topics']] == ['limit-calc', 'deriv-calc']
        summary = data['summary']
        assert summary['answered'] == 11
        assert summary['correct'] == 10
        assert summary['accuracy'] == pytest.approx(10 / 11, abs=1e-4)
        assert summary['topics_practiced'] == 2
        assert summary['weak_topic_ids'] == ['limit-calc']
        assert summary['half_life_days'] == 21.0

    def test_empty_mastery_returns_empty_topics(self, app, client):
        headers, _ = _register(app, client, 'mastery_user2')
        data = client.get('/api/learning/mastery', headers=headers).get_json()['data']
        assert data['topics'] == []
        assert data['summary']['answered'] == 0
        assert data['summary']['accuracy'] is None


class TestAdaptivePractice:
    def test_requires_login_and_validates_params(self, app, client):
        assert client.get('/api/learning/adaptive').status_code == 401
        headers, _ = _register(app, client, 'adaptive_user1')
        ok = client.get('/api/learning/adaptive?limit=5&target=0.8', headers=headers)
        assert ok.status_code == 200, ok.get_json()

        for query in (
            'limit=0',
            'limit=21',
            'limit=abc',
            'target=0.2',
            'target=1.2',
            'target=abc',
            'offset=-1',
            'offset=abc',
        ):
            bad = client.get(f'/api/learning/adaptive?{query}', headers=headers)
            assert bad.status_code == 400, (query, bad.get_json())

    def test_new_user_gets_target_band_diverse_questions(self, app, client):
        headers, _ = _register(app, client, 'adaptive_user2')
        response = client.get('/api/learning/adaptive?limit=5&target=0.8', headers=headers)
        assert response.status_code == 200, response.get_json()
        data = response.get_json()['data']
        assert data['limit'] == 5
        assert data['target_accuracy'] == 0.8
        assert data['target_band'] == [0.75, 0.85]
        items = data['items']
        assert len(items) == 5
        assert len({item['id'] for item in items}) == 5
        # 主题轮转：首轮每个主题只取一题，保证知识点覆盖
        assert len({item['topic'] for item in items}) == 5
        for item in items:
            assert item['expected_accuracy'] == pytest.approx(0.8125, abs=1e-4)
            assert 0.75 <= item['expected_accuracy'] <= 0.85
            assert item['reason'] == '新主题热身'
            assert item['difficulty'] == 1
            assert item['question']['id'] == item['id']
            assert item['question']['options']
            assert 0 <= item['question']['answer'] < len(item['question']['options'])
            assert item['question']['q']
        assert len(data['focus_topics']) == 3
        assert all(topic['status'] == 'new' for topic in data['focus_topics'])

        second = client.get('/api/learning/adaptive?limit=5&offset=1', headers=headers)
        other = second.get_json()['data']
        assert {item['id'] for item in other['items']} != {item['id'] for item in items}

    def test_weak_topic_and_wrong_question_are_prioritized(self, app, client):
        headers, user = _register(app, client, 'adaptive_user3')
        now = datetime.now(timezone.utc)
        easy = _question_id('limit-calc', 1)
        _insert_attempts(app, user['id'], [('limit-calc', easy, False, now)])

        response = client.get('/api/learning/adaptive?limit=3&target=0.8', headers=headers)
        assert response.status_code == 200, response.get_json()
        data = response.get_json()['data']
        items = data['items']
        assert len(items) == 3
        # 薄弱主题排在最前，且优先重练最近答错的基础题
        assert items[0]['topic'] == 'limit-calc'
        assert items[0]['id'] == easy
        assert items[0]['reason'] == '错题重练'
        assert items[0]['difficulty'] == 1
        assert 0.75 <= items[0]['expected_accuracy'] <= 0.85
        assert data['focus_topics'][0]['topic_id'] == 'limit-calc'
        assert data['focus_topics'][0]['status'] == 'weak'
        # 其余题目来自新主题
        assert all(item['topic'] != 'limit-calc' for item in items[1:])

    def test_limit_caps_total_and_strong_topic_gets_harder_questions(self, app, client):
        headers, user = _register(app, client, 'adaptive_user4')
        now = datetime.now(timezone.utc)
        first_questions = {}
        for question in get_question_bank().all_questions():
            first_questions.setdefault(str(question['topic']), str(question['id']))
        # 每个主题都 15 题全对：置信度约 0.847，分数约 84.7（掌握较好）
        attempts = [
            (topic_id, question_id, True, now)
            for topic_id, question_id in first_questions.items()
            for _ in range(15)
        ]
        _insert_attempts(app, user['id'], attempts)

        data = client.get(
            '/api/learning/adaptive?limit=20&target=0.8', headers=headers
        ).get_json()['data']
        assert len(data['items']) == 20
        assert len({item['id'] for item in data['items']}) == 20
        # 掌握较好的主题会选更高难度（而非清一色基础题）
        deriv_items = [item for item in data['items'] if item['topic'] == 'deriv-calc']
        assert deriv_items
        assert all(item['difficulty'] == 3 for item in deriv_items)
        assert all(item['reason'] == '挑战提升' for item in deriv_items)
