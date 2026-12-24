"""学习事件接口测试：鉴权、批量写入与参数校验。"""
import pytest

from app import auth


@pytest.fixture(autouse=True)
def enable_auth_guard(app):
    app.config['TESTING_SKIP_AUTH'] = False


def _register(app, client, username: str, password: str = 'eventpass123'):
    with app.app_context():
        code = auth.create_invite_codes(1, note='learning-events-test')[0]
    response = client.post(
        '/api/auth/register',
        json={'username': username, 'password': password, 'invite_code': code},
    )
    assert response.status_code == 201, response.get_json()
    data = response.get_json()['data']
    return {'Authorization': f"Bearer {data['token']}"}, data['user']


def _rows(app, user_id: int):
    with app.app_context():
        conn = auth.get_db()
        rows = conn.execute(
            'SELECT kind, topic_id, ref_id, correct, source FROM learning_events '
            'WHERE user_id = ? ORDER BY id',
            (user_id,),
        ).fetchall()
        return [tuple(row) for row in rows]


class TestLearningEvents:
    def test_requires_login_and_records_batch(self, app, client):
        payload = {
            'events': [
                {
                    'kind': 'attempt',
                    'topic_id': 'limit-calc',
                    'ref_id': 'lc-1',
                    'correct': True,
                    'source': 'practice',
                }
            ]
        }
        assert client.post('/api/learning/events', json=payload).status_code == 401

        headers, user = _register(app, client, 'eventuser1')
        other_headers, other = _register(app, client, 'eventuser2')
        response = client.post(
            '/api/learning/events',
            headers=headers,
            json={
                'events': [
                    {
                        'kind': 'attempt',
                        'topic_id': 'limit-calc',
                        'ref_id': 'lc-1',
                        'correct': True,
                        'source': 'practice',
                    },
                    {
                        'kind': 'attempt',
                        'topic_id': 'limit-calc',
                        'ref_id': 'lc-2',
                        'correct': False,
                    },
                    {'kind': 'module_visit', 'ref_id': 'limit'},
                ]
            },
        )
        assert response.status_code == 201, response.get_json()
        assert response.get_json()['data'] == {'stored': 3}

        assert _rows(app, user['id']) == [
            ('attempt', 'limit-calc', 'lc-1', 1, 'practice'),
            ('attempt', 'limit-calc', 'lc-2', 0, 'practice'),
            ('module_visit', None, 'limit', None, 'practice'),
        ]
        assert _rows(app, other['id']) == []

        other_response = client.post(
            '/api/learning/events',
            headers=other_headers,
            json={'events': [{'kind': 'module_visit', 'ref_id': 'matrix'}]},
        )
        assert other_response.status_code == 201
        assert _rows(app, other['id']) == [('module_visit', None, 'matrix', None, 'practice')]

    def test_validation_rejects_bad_events(self, app, client):
        headers, user = _register(app, client, 'eventuser3')
        base_attempt = {
            'kind': 'attempt',
            'topic_id': 'limit-calc',
            'ref_id': 'lc-1',
            'correct': True,
        }
        invalid_payloads = [
            {},
            {'events': []},
            {'events': 'not-a-list'},
            {'events': [base_attempt] * 51},
            {'events': ['not-a-dict']},
            {'events': [{**base_attempt, 'kind': 'video'}]},
            {'events': [{**base_attempt, 'topic_id': 'no-such-topic'}]},
            {'events': [{**base_attempt, 'correct': 1}]},
            {'events': [{**base_attempt, 'correct': 'true'}]},
            {'events': [{**base_attempt, 'ref_id': 'BAD ID'}]},
            {'events': [{**base_attempt, 'source': 'x' * 33}]},
            {'events': [{'kind': 'module_visit', 'ref_id': ''}]},
        ]
        for payload in invalid_payloads:
            response = client.post('/api/learning/events', headers=headers, json=payload)
            assert response.status_code == 400, (payload, response.get_json())
        assert _rows(app, user['id']) == []

        valid_module = client.post(
            '/api/learning/events',
            headers=headers,
            json={'events': [{'kind': 'module_visit', 'ref_id': 'limit', 'source': 'home'}]},
        )
        assert valid_module.status_code == 201
        assert _rows(app, user['id']) == [('module_visit', None, 'limit', None, 'home')]
