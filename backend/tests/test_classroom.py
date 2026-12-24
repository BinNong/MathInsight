"""班级教学接口测试：班级与权限、任务、学情统计与 CSV 导出。"""
import json
import re
import time
from datetime import datetime, timedelta, timezone

import pytest

from app import auth
from app.services import classroom_service


@pytest.fixture(autouse=True)
def enable_auth_guard(app):
    app.config['TESTING_SKIP_AUTH'] = False


def _register(app, client, username: str, password: str = 'classpass123'):
    with app.app_context():
        code = auth.create_invite_codes(1, note='classroom-test')[0]
    response = client.post(
        '/api/auth/register',
        json={'username': username, 'password': password, 'invite_code': code},
    )
    assert response.status_code == 201, response.get_json()
    data = response.get_json()['data']
    return {'Authorization': f"Bearer {data['token']}"}, data['user']


def _create_class(client, headers, name: str = '高数 A 班'):
    response = client.post(
        '/api/classroom/classes',
        headers=headers,
        json={'name': name, 'description': '2026 秋季学期'},
    )
    assert response.status_code == 201, response.get_json()
    return response.get_json()['data']


def _join(client, headers, code: str):
    return client.post('/api/classroom/classes/join', headers=headers, json={'code': code})


class TestClassroomBasics:
    def test_create_join_permissions_and_validation(self, app, client):
        teacher_headers, teacher = _register(app, client, 'teacher1')
        student_headers, student = _register(app, client, 'student1')
        outsider_headers, _ = _register(app, client, 'outsider1')

        assert app.test_client().get('/api/classroom/classes').status_code == 401
        assert (
            client.post('/api/classroom/classes', headers=teacher_headers, json={'name': '  '}).status_code
            == 400
        )
        assert (
            client.post(
                '/api/classroom/classes',
                headers=teacher_headers,
                json={'name': 'x' * 61},
            ).status_code
            == 400
        )
        assert (
            client.post(
                '/api/classroom/classes',
                headers=teacher_headers,
                json={'name': 'A 班', 'description': ['bad']},
            ).status_code
            == 400
        )

        created = _create_class(client, teacher_headers)
        class_id = created['id']
        assert created['owner_id'] == teacher['id']
        assert created['owner_username'] == 'teacher1'
        assert created['my_role'] == 'teacher'
        assert created['student_count'] == 0
        assert created['assignment_count'] == 0
        assert re.match(r'^CL-[A-Z0-9]{6}$', created['join_code'])
        code = created['join_code']

        teacher_list = client.get('/api/classroom/classes', headers=teacher_headers).get_json()['data']
        assert len(teacher_list) == 1
        assert teacher_list[0]['my_role'] == 'teacher'
        assert teacher_list[0]['join_code'] == code

        joined = _join(client, student_headers, code.lower())
        assert joined.status_code == 200, joined.get_json()
        assert joined.get_json()['data']['already_member'] is False
        assert joined.get_json()['data']['class']['my_role'] == 'student'
        assert joined.get_json()['data']['class']['join_code'] is None

        again = _join(client, student_headers, code)
        assert again.status_code == 200
        assert again.get_json()['data']['already_member'] is True

        student_list = client.get('/api/classroom/classes', headers=student_headers).get_json()['data']
        assert len(student_list) == 1
        assert student_list[0]['my_role'] == 'student'
        assert student_list[0]['join_code'] is None
        assert student_list[0]['student_count'] == 1

        assert _join(client, student_headers, 'CL-000').status_code == 400
        assert _join(client, student_headers, 'CL-999999').status_code == 400

        # 非成员与学生的权限边界
        assert client.get(f'/api/classroom/classes/{class_id}', headers=outsider_headers).status_code == 403
        assert (
            client.get(f'/api/classroom/classes/{class_id}/analytics', headers=student_headers).status_code
            == 403
        )
        assert (
            client.get(f'/api/classroom/classes/{class_id}/export.csv', headers=student_headers).status_code
            == 403
        )
        assert (
            client.post(
                f'/api/classroom/classes/{class_id}/assignments',
                headers=student_headers,
                json={'title': '伪造任务', 'items': [{'kind': 'module', 'ref_id': 'limit', 'label': '极限'}]},
            ).status_code
            == 403
        )
        assert client.get('/api/classroom/classes/99999', headers=teacher_headers).status_code == 404

        # 学生也能从班级详情看到自己的角色与空任务列表
        detail = client.get(f'/api/classroom/classes/{class_id}', headers=student_headers)
        assert detail.status_code == 200
        payload = detail.get_json()['data']
        assert payload['role'] == 'student'
        assert payload['assignments'] == []
        assert payload['class']['join_code'] is None


class TestAssignmentsAndAnalytics:
    def _setup(self, app, client):
        teacher_headers, teacher = _register(app, client, 'teacher2')
        student1_headers, student1 = _register(app, client, 'student2a')
        student2_headers, student2 = _register(app, client, 'student2b')
        created = _create_class(client, teacher_headers, name='线代 B 班')
        class_id = created['id']
        assert _join(client, student1_headers, created['join_code']).status_code == 200
        assert _join(client, student2_headers, created['join_code']).status_code == 200
        return {
            'class_id': class_id,
            'teacher_headers': teacher_headers,
            'student1_headers': student1_headers,
            'student2_headers': student2_headers,
            'teacher': teacher,
            'student1': student1,
            'student2': student2,
        }

    def test_assignment_analytics_and_csv(self, app, client):
        ctx = self._setup(app, client)
        class_id = ctx['class_id']
        teacher_headers = ctx['teacher_headers']
        assignments_url = f'/api/classroom/classes/{class_id}/assignments'

        payload = {
            'title': '极限与 ε-δ 入门',
            'description': '先看实验，再完成 2 道题',
            'due_at': '2026-12-31T15:59:00.000Z',
            'items': [
                {'kind': 'topic', 'ref_id': 'limit-calc', 'label': '极限计算', 'target': 2},
                {'kind': 'module', 'ref_id': 'limit', 'label': 'ε-δ 极限', 'target': 99},
            ],
        }
        created_resp = client.post(assignments_url, headers=teacher_headers, json=payload)
        assert created_resp.status_code == 201, created_resp.get_json()
        assignment = created_resp.get_json()['data']
        assignment_id = assignment['id']
        assert assignment['title'] == payload['title']
        assert assignment['due_at'] == '2026-12-31T15:59:00+00:00'
        assert assignment['items'][0] == {
            'kind': 'topic',
            'ref_id': 'limit-calc',
            'label': '极限计算',
            'target': 2,
        }
        # 实验模块任务的目标固定为 1
        assert assignment['items'][1]['target'] == 1

        invalid_payloads = [
            {**payload, 'items': []},
            {**payload, 'items': [{'kind': 'video', 'ref_id': 'x', 'label': 'x'}]},
            {**payload, 'items': [{'kind': 'topic', 'ref_id': 'no-such-topic', 'label': 'x'}]},
            {**payload, 'items': [{'kind': 'topic', 'ref_id': 'limit-calc', 'label': '极限', 'target': 0}]},
            {**payload, 'items': [{'kind': 'topic', 'ref_id': 'limit-calc', 'label': '极限', 'target': 101}]},
            {
                **payload,
                'items': [
                    {'kind': 'module', 'ref_id': 'limit', 'label': '极限'},
                    {'kind': 'module', 'ref_id': 'limit', 'label': '极限 2'},
                ],
            },
            {**payload, 'due_at': 'not-a-date'},
            {**payload, 'title': '   '},
        ]
        for bad in invalid_payloads:
            assert client.post(assignments_url, headers=teacher_headers, json=bad).status_code == 400

        # 未作答时学生看到未完成
        detail_resp = client.get(
            f'/api/classroom/classes/{class_id}', headers=ctx['student1_headers']
        )
        detail = detail_resp.get_json()['data']
        assert detail['role'] == 'student'
        item_progress = detail['assignments'][0]['progress']
        assert item_progress['completed'] is False
        assert item_progress['items'][0]['value'] == 0
        assert item_progress['items'][0]['accuracy'] is None
        assert item_progress['items'][1]['completed'] is False

        # student1 上报：4 题答对 3 题 + 访问过 limit 模块
        put1 = client.put(
            '/api/auth/progress',
            headers=ctx['student1_headers'],
            json={
                'mastery': json.dumps(
                    {'state': {'topics': {'limit-calc': {'answered': 4, 'correct': 3, 'wrong': ['lc-1']}}}}
                ),
                'progress': json.dumps(
                    {
                        'version': 1,
                        'visited': ['limit'],
                        'recent': [{'id': 'limit', 'visitedAt': 1}],
                        'favorites': [],
                    }
                ),
            },
        )
        assert put1.status_code == 200
        # student2 上报：只答 1 题（未达目标 2 题），模块完成只靠 recent 兜底
        put2 = client.put(
            '/api/auth/progress',
            headers=ctx['student2_headers'],
            json={
                'mastery': json.dumps(
                    {'topics': {'limit-calc': {'answered': 1, 'correct': 0, 'wrong': ['lc-2']}}}
                ),
                'progress': json.dumps(
                    {'version': 1, 'recent': [{'id': 'limit', 'visitedAt': 2}], 'favorites': []}
                ),
            },
        )
        assert put2.status_code == 200

        detail1 = client.get(
            f'/api/classroom/classes/{class_id}', headers=ctx['student1_headers']
        ).get_json()['data']['assignments'][0]['progress']
        assert detail1['completed'] is True
        assert detail1['items'][0] == {
            'kind': 'topic',
            'ref_id': 'limit-calc',
            'label': '极限计算',
            'target': 2,
            'value': 4,
            'accuracy': 0.75,
            'completed': True,
        }
        assert detail1['items'][1]['completed'] is True

        detail2 = client.get(
            f'/api/classroom/classes/{class_id}', headers=ctx['student2_headers']
        ).get_json()['data']['assignments'][0]['progress']
        assert detail2['completed'] is False
        assert detail2['items'][0]['completed'] is False
        assert detail2['items'][0]['value'] == 1
        assert detail2['items'][0]['accuracy'] == 0.0
        assert detail2['items'][1]['completed'] is True

        analytics_resp = client.get(
            f'/api/classroom/classes/{class_id}/analytics', headers=teacher_headers
        )
        assert analytics_resp.status_code == 200
        analytics = analytics_resp.get_json()['data']
        assert analytics['summary'] == {
            'student_count': 2,
            'assignment_count': 1,
            'average_completion_rate': 0.5,
            'average_accuracy': 0.375,
        }
        assert analytics['assignments'] == [
            {
                'id': assignment_id,
                'title': '极限与 ε-δ 入门',
                'due_at': '2026-12-31T15:59:00+00:00',
                'completed_count': 1,
                'student_count': 2,
                'completion_rate': 0.5,
            }
        ]
        students = {student['username']: student for student in analytics['students']}
        assert students['student2a']['completed_assignments'] == 1
        assert students['student2a']['average_accuracy'] == 0.75
        assert students['student2a']['answered_total'] == 4
        assert students['student2a']['assignment_status'][str(assignment_id)] is True
        assert students['student2b']['completed_assignments'] == 0
        assert students['student2b']['average_accuracy'] == 0.0
        assert students['student2b']['answered_total'] == 1
        assert students['student2b']['assignment_status'][str(assignment_id)] is False
        assert analytics['heatmap']['topics'] == [{'id': 'limit-calc', 'label': '极限计算', 'target': 2}]
        rows = {row['username']: row['cells']['limit-calc'] for row in analytics['heatmap']['rows']}
        assert rows['student2a'] == {'answered': 4, 'accuracy': 0.75, 'completed': True}
        assert rows['student2b'] == {'answered': 1, 'accuracy': 0.0, 'completed': False}
        assert analytics['weak_topics'] == [
            {
                'id': 'limit-calc',
                'label': '极限计算',
                'accuracy': 0.375,
                'answered_students': 2,
                'student_count': 2,
            }
        ]

        csv_resp = client.get(
            f'/api/classroom/classes/{class_id}/export.csv', headers=teacher_headers
        )
        assert csv_resp.status_code == 200
        assert csv_resp.headers['Content-Type'].startswith('text/csv')
        assert 'attachment' in csv_resp.headers['Content-Disposition']
        assert f'class-{class_id}-report.csv' in csv_resp.headers['Content-Disposition']
        csv_text = csv_resp.get_data().decode('utf-8')
        assert csv_text.startswith('\ufeff')
        assert '用户名,加入时间,已完成任务,任务总数,平均正确率,累计作答题数' in csv_text
        assert '主题：极限计算 作答数,主题：极限计算 正确率,任务：极限与 ε-δ 入门' in csv_text
        lines = csv_text.lstrip('\ufeff').splitlines()
        student2a_line = next(line for line in lines if line.startswith('student2a,'))
        student2b_line = next(line for line in lines if line.startswith('student2b,'))
        assert ',1,1,75.0%,4,4,75.0%,已完成' in student2a_line
        assert ',0,1,0.0%,1,1,0.0%,未完成' in student2b_line

        # 删除任务：学生禁止、老师可删
        delete_url = f'{assignments_url}/{assignment_id}'
        assert client.delete(delete_url, headers=ctx['student1_headers']).status_code == 403
        assert client.delete(f'{assignments_url}/99999', headers=teacher_headers).status_code == 404
        assert client.delete(delete_url, headers=teacher_headers).status_code == 200
        after = client.get(
            f'/api/classroom/classes/{class_id}/analytics', headers=teacher_headers
        ).get_json()['data']
        assert after['assignments'] == []
        assert after['summary']['assignment_count'] == 0
        assert after['summary']['average_completion_rate'] == 0.0
        assert after['weak_topics'] == []

    def test_csv_escapes_formula_like_cells(self, app, client):
        ctx = self._setup(app, client)
        class_id = ctx['class_id']
        created = client.post(
            f'/api/classroom/classes/{class_id}/assignments',
            headers=ctx['teacher_headers'],
            json={
                'title': '=SUM(A1)',
                'items': [{'kind': 'module', 'ref_id': 'limit', 'label': '极限'}],
            },
        )
        assert created.status_code == 201
        response = client.get(
            f'/api/classroom/classes/{class_id}/export.csv', headers=ctx['teacher_headers']
        )
        text = response.get_data().decode('utf-8')
        assert '任务：=SUM(A1)' in text
        header_line = text.lstrip('\ufeff').splitlines()[0]
        assert header_line.split(',')[-1] == '任务：=SUM(A1)'
        assert classroom_service._csv_safe('=1+1') == "'=1+1"
        assert classroom_service._csv_safe('@cmd') == "'@cmd"


class TestBaselineAndGovernance:
    def _put_progress(self, client, headers, *, mastery_topics, visited_at_ms):
        response = client.put(
            '/api/auth/progress',
            headers=headers,
            json={
                'mastery': json.dumps({'state': {'topics': mastery_topics}}),
                'progress': json.dumps(
                    {
                        'version': 1,
                        'favorites': [],
                        'recent': [{'id': 'limit', 'visitedAt': visited_at_ms}],
                        'visited': ['limit'],
                        'visitedAt': {'limit': visited_at_ms},
                    }
                ),
            },
        )
        assert response.status_code == 200, response.get_json()
        return response

    def test_assignment_baseline_counts_only_work_after_assignment(self, app, client):
        teacher_headers, _ = _register(app, client, 'teacher3')
        student_headers, _ = _register(app, client, 'student3')
        created = _create_class(client, teacher_headers, name='基线测试班')
        class_id = created['id']
        assert _join(client, student_headers, created['join_code']).status_code == 200

        # 布置任务前的学习记录：3 题答对 2 题，并访问过 limit（旧时间戳）
        self._put_progress(
            client,
            student_headers,
            mastery_topics={'limit-calc': {'answered': 3, 'correct': 2, 'wrong': ['lc-3']}},
            visited_at_ms=1000,
        )

        assignment = client.post(
            f'/api/classroom/classes/{class_id}/assignments',
            headers=teacher_headers,
            json={
                'title': '基线任务',
                'items': [
                    {'kind': 'topic', 'ref_id': 'limit-calc', 'label': '极限计算', 'target': 2},
                    {'kind': 'module', 'ref_id': 'limit', 'label': 'ε-δ 极限'},
                ],
            },
        )
        assert assignment.status_code == 201, assignment.get_json()

        detail = client.get(
            f'/api/classroom/classes/{class_id}', headers=student_headers
        ).get_json()['data']['assignments'][0]
        progress = detail['progress']
        assert progress['completed'] is False
        assert progress['items'][0]['value'] == 0
        assert progress['items'][0]['accuracy'] is None
        assert progress['items'][0]['completed'] is False
        assert progress['items'][1]['completed'] is False

        # 布置后新做 1 题（对）：值只算增量，模块在新时间戳访问后完成
        future_ms = int(time.time() * 1000) + 1500
        self._put_progress(
            client,
            student_headers,
            mastery_topics={'limit-calc': {'answered': 4, 'correct': 3, 'wrong': []}},
            visited_at_ms=future_ms,
        )
        detail = client.get(
            f'/api/classroom/classes/{class_id}', headers=student_headers
        ).get_json()['data']['assignments'][0]['progress']
        assert detail['items'][0]['value'] == 1
        assert detail['items'][0]['accuracy'] == 1.0
        assert detail['items'][0]['completed'] is False
        assert detail['items'][1]['completed'] is True
        assert detail['completed'] is False

        # 再做 1 题（错）：累计增量 2 题、对 1 题，达到目标
        self._put_progress(
            client,
            student_headers,
            mastery_topics={'limit-calc': {'answered': 5, 'correct': 3, 'wrong': ['lc-5']}},
            visited_at_ms=future_ms,
        )
        detail = client.get(
            f'/api/classroom/classes/{class_id}', headers=student_headers
        ).get_json()['data']['assignments'][0]['progress']
        assert detail['items'][0]['value'] == 2
        assert detail['items'][0]['accuracy'] == 0.5
        assert detail['items'][0]['completed'] is True
        assert detail['completed'] is True

        analytics = client.get(
            f'/api/classroom/classes/{class_id}/analytics', headers=teacher_headers
        ).get_json()['data']
        student = analytics['students'][0]
        assert student['completed_assignments'] == 1
        # 看板累计作答与热力图仍展示总累计，任务完成判定使用基线增量
        assert student['answered_total'] == 5
        cells = analytics['heatmap']['rows'][0]['cells']
        assert cells['limit-calc'] == {'answered': 5, 'accuracy': 0.6, 'completed': True}

    def test_student_joining_later_gets_baseline_at_join(self, app, client):
        teacher_headers, _ = _register(app, client, 'teacher4')
        student_headers, _ = _register(app, client, 'student4')
        created = _create_class(client, teacher_headers, name='晚加入班')
        class_id = created['id']
        code = created['join_code']
        assert (
            client.post(
                f'/api/classroom/classes/{class_id}/assignments',
                headers=teacher_headers,
                json={
                    'title': '入班前练习不算',
                    'items': [
                        {'kind': 'topic', 'ref_id': 'limit-calc', 'label': '极限计算', 'target': 1},
                        {'kind': 'module', 'ref_id': 'limit', 'label': 'ε-δ 极限'},
                    ],
                },
            ).status_code
            == 201
        )

        # 学生入班前已经练过 2 题并访问过模块
        self._put_progress(
            client,
            student_headers,
            mastery_topics={'limit-calc': {'answered': 2, 'correct': 2, 'wrong': []}},
            visited_at_ms=1000,
        )
        assert _join(client, student_headers, code).status_code == 200

        detail = client.get(
            f'/api/classroom/classes/{class_id}', headers=student_headers
        ).get_json()['data']['assignments'][0]['progress']
        assert detail['completed'] is False
        assert detail['items'][0]['value'] == 0
        assert detail['items'][0]['completed'] is False
        assert detail['items'][1]['completed'] is False

        future_ms = int(time.time() * 1000) + 1500
        self._put_progress(
            client,
            student_headers,
            mastery_topics={'limit-calc': {'answered': 3, 'correct': 3, 'wrong': []}},
            visited_at_ms=future_ms,
        )
        detail = client.get(
            f'/api/classroom/classes/{class_id}', headers=student_headers
        ).get_json()['data']['assignments'][0]['progress']
        assert detail['items'][0]['value'] == 1
        assert detail['items'][0]['completed'] is True
        assert detail['items'][1]['completed'] is True
        assert detail['completed'] is True

    def test_update_assignment_permissions_and_validation(self, app, client):
        teacher_headers, _ = _register(app, client, 'teacher5')
        student_headers, _ = _register(app, client, 'student5')
        created = _create_class(client, teacher_headers, name='编辑任务班')
        class_id = created['id']
        code = created['join_code']
        assert _join(client, student_headers, code).status_code == 200
        created_assignment = client.post(
            f'/api/classroom/classes/{class_id}/assignments',
            headers=teacher_headers,
            json={
                'title': '原任务',
                'description': '原说明',
                'items': [{'kind': 'module', 'ref_id': 'limit', 'label': 'ε-δ 极限'}],
            },
        ).get_json()['data']
        assignment_id = created_assignment['id']
        url = f'/api/classroom/classes/{class_id}/assignments/{assignment_id}'

        update_payload = {
            'title': '更新后的任务',
            'description': '新说明',
            'due_at': '2026-12-31T15:59:00.000Z',
            'items': [
                {'kind': 'topic', 'ref_id': 'limit-calc', 'label': '极限计算', 'target': 3},
            ],
        }
        assert client.patch(url, headers=student_headers, json=update_payload).status_code == 403
        assert (
            client.patch(
                f'/api/classroom/classes/{class_id}/assignments/99999',
                headers=teacher_headers,
                json=update_payload,
            ).status_code
            == 404
        )
        for bad in (
            {**update_payload, 'items': []},
            {**update_payload, 'title': '   '},
            {**update_payload, 'due_at': 'not-a-date'},
            {**update_payload, 'items': [{'kind': 'topic', 'ref_id': 'nope', 'label': 'x'}]},
        ):
            assert client.patch(url, headers=teacher_headers, json=bad).status_code == 400

        updated = client.patch(url, headers=teacher_headers, json=update_payload)
        assert updated.status_code == 200, updated.get_json()
        data = updated.get_json()['data']
        assert data['id'] == assignment_id
        assert data['title'] == '更新后的任务'
        assert data['description'] == '新说明'
        assert data['due_at'] == '2026-12-31T15:59:00+00:00'
        assert data['items'] == [
            {'kind': 'topic', 'ref_id': 'limit-calc', 'label': '极限计算', 'target': 3}
        ]

        detail = client.get(
            f'/api/classroom/classes/{class_id}', headers=student_headers
        ).get_json()['data']['assignments'][0]
        assert detail['title'] == '更新后的任务'
        assert detail['progress']['items'][0]['value'] == 0

    def test_regenerate_join_code_and_remove_student(self, app, client):
        teacher_headers, _ = _register(app, client, 'teacher6')
        student_headers, student = _register(app, client, 'student6')
        other_headers, _ = _register(app, client, 'student6b')
        newcomer_headers, _ = _register(app, client, 'student6c')
        created = _create_class(client, teacher_headers, name='治理测试班')
        class_id = created['id']
        old_code = created['join_code']
        assert _join(client, student_headers, old_code).status_code == 200

        self._put_progress(
            client,
            student_headers,
            mastery_topics={'limit-calc': {'answered': 2, 'correct': 2, 'wrong': []}},
            visited_at_ms=1000,
        )
        assert (
            client.post(
                f'/api/classroom/classes/{class_id}/assignments',
                headers=teacher_headers,
                json={
                    'title': '治理任务',
                    'items': [
                        {'kind': 'topic', 'ref_id': 'limit-calc', 'label': '极限计算', 'target': 2}
                    ],
                },
            ).status_code
            == 201
        )

        # 重置班级码：权限、旧码失效、新码可加入
        assert (
            client.post(
                f'/api/classroom/classes/{class_id}/regenerate-code', headers=student_headers
            ).status_code
            == 403
        )
        regen = client.post(
            f'/api/classroom/classes/{class_id}/regenerate-code', headers=teacher_headers
        )
        assert regen.status_code == 200, regen.get_json()
        new_code = regen.get_json()['data']['join_code']
        assert re.match(r'^CL-[A-Z0-9]{6}$', new_code)
        assert new_code != old_code
        assert _join(client, newcomer_headers, old_code).status_code == 400
        assert _join(client, newcomer_headers, new_code).status_code == 200

        # 移除学生：权限、列表与访问边界
        remove_url = f'/api/classroom/classes/{class_id}/members/{student["id"]}'
        assert client.delete(remove_url, headers=other_headers).status_code == 403
        assert (
            client.delete(
                f'/api/classroom/classes/{class_id}/members/99999', headers=teacher_headers
            ).status_code
            == 404
        )
        assert (
            client.delete(
                f'/api/classroom/classes/{class_id}/members/1', headers=teacher_headers
            ).status_code
            == 404
        )
        removed = client.delete(remove_url, headers=teacher_headers)
        assert removed.status_code == 200, removed.get_json()
        assert removed.get_json()['data'] == {'id': student['id'], 'removed': True}
        assert (
            client.get(f'/api/classroom/classes/{class_id}', headers=student_headers).status_code
            == 403
        )
        analytics = client.get(
            f'/api/classroom/classes/{class_id}/analytics', headers=teacher_headers
        ).get_json()['data']
        usernames = [item['username'] for item in analytics['students']]
        assert 'student6' not in usernames
        assert 'student6c' in usernames
        assert (
            client.delete(remove_url, headers=teacher_headers).status_code == 404
        )

        # 被移除学生重新加入：基线按重新加入时的进度重新记录
        self._put_progress(
            client,
            student_headers,
            mastery_topics={'limit-calc': {'answered': 4, 'correct': 4, 'wrong': []}},
            visited_at_ms=2000,
        )
        rejoined = _join(client, student_headers, new_code)
        assert rejoined.status_code == 200
        assert rejoined.get_json()['data']['already_member'] is False
        detail = client.get(
            f'/api/classroom/classes/{class_id}', headers=student_headers
        ).get_json()['data']['assignments'][0]
        assert detail['progress']['items'][0]['value'] == 0
        assert detail['progress']['items'][0]['completed'] is False


class TestWeeklyReport:
    def test_weekly_report_summary_trend_and_permissions(self, app, client):
        teacher_headers, teacher = _register(app, client, 'weekly_teacher')
        student1_headers, student1 = _register(app, client, 'weekly_stu1')
        student2_headers, student2 = _register(app, client, 'weekly_stu2')
        outsider_headers, _ = _register(app, client, 'weekly_outsider')
        created = _create_class(client, teacher_headers, name='周报统计班')
        class_id = created['id']
        assert _join(client, student1_headers, created['join_code']).status_code == 200
        assert _join(client, student2_headers, created['join_code']).status_code == 200
        url = f'/api/classroom/classes/{class_id}/weekly-report'

        assert app.test_client().get(url).status_code == 401
        assert client.get(url, headers=student1_headers).status_code == 403
        assert client.get(url, headers=outsider_headers).status_code == 403

        now = datetime.now(timezone.utc)
        events = [
            # 最近 7 天：共 5 题，答对 3 题；deriv-calc 2 题全错
            (student1['id'], 'limit-calc', 'lc-1', 1, now - timedelta(days=1)),
            (student1['id'], 'limit-calc', 'lc-2', 1, now - timedelta(days=2)),
            (student1['id'], 'deriv-calc', 'dc-1', 0, now - timedelta(days=3)),
            (student1['id'], 'deriv-calc', 'dc-2', 0, now - timedelta(days=4)),
            (student2['id'], 'limit-calc', 'lc-3', 1, now - timedelta(days=5)),
            # 上一周期：共 2 题，答对 1 题
            (student1['id'], 'limit-calc', 'lc-4', 1, now - timedelta(days=9)),
            (student2['id'], 'limit-calc', 'lc-5', 0, now - timedelta(days=10)),
            # 更早：只应出现在 30 天窗口中
            (student1['id'], 'limit-calc', 'lc-6', 0, now - timedelta(days=20)),
        ]
        with app.app_context():
            conn = auth.get_db()
            conn.executemany(
                'INSERT INTO learning_events '
                '(user_id, kind, topic_id, ref_id, correct, source, created_at) '
                "VALUES (?, 'attempt', ?, ?, ?, 'practice', ?)",
                [
                    (user_id, topic_id, ref_id, correct, timestamp.isoformat(timespec='seconds'))
                    for user_id, topic_id, ref_id, correct, timestamp in events
                ],
            )
            conn.commit()

        response = client.get(url, headers=teacher_headers)
        assert response.status_code == 200, response.get_json()
        data = response.get_json()['data']
        assert data['class']['id'] == class_id
        assert data['range']['days'] == 7
        summary = data['summary']
        assert summary['student_count'] == 2
        assert summary['active_students'] == 2
        assert summary['attempts'] == 5
        assert summary['correct'] == 3
        assert summary['accuracy'] == pytest.approx(0.6)
        assert summary['prev_attempts'] == 2
        assert summary['prev_accuracy'] == pytest.approx(0.5)
        assert summary['attempts_delta'] == 3
        assert summary['accuracy_delta'] == pytest.approx(0.1)

        daily = data['daily']
        assert len(daily) == 7
        assert sum(day['attempts'] for day in daily) == 5
        assert sum(day['correct'] for day in daily) == 3
        assert daily[-1]['date'] == now.date().isoformat()
        for day in daily:
            assert day['active_students'] >= 0
            if day['attempts'] == 0:
                assert day['accuracy'] is None
            else:
                assert day['accuracy'] == pytest.approx(day['correct'] / day['attempts'])

        topics = {item['id']: item for item in data['topics']}
        assert topics['limit-calc']['attempts'] == 3
        assert topics['limit-calc']['accuracy'] == pytest.approx(1.0)
        assert topics['deriv-calc']['attempts'] == 2
        assert topics['deriv-calc']['accuracy'] == 0.0
        assert topics['deriv-calc']['label'] == '求导法则'
        assert topics['limit-calc']['label'] == '极限计算'
        assert [item['id'] for item in data['weak_topics']] == ['deriv-calc']

        students = {item['username']: item for item in data['students']}
        student1_row = students['weekly_stu1']
        assert student1_row['attempts'] == 4
        assert student1_row['correct'] == 2
        assert student1_row['accuracy'] == pytest.approx(0.5)
        assert student1_row['active_days'] == 4
        assert student1_row['last_active_at'] is not None
        student2_row = students['weekly_stu2']
        assert student2_row['attempts'] == 1
        assert student2_row['accuracy'] == pytest.approx(1.0)
        assert student2_row['active_days'] == 1
        assert isinstance(data['assignments'], list)

        # 服务层支持注入统计窗口：30 天窗口会把 20 天前的作答也统计进来
        with app.app_context():
            teacher_user = auth.user_by_id(teacher['id'])
            report_30 = classroom_service.get_weekly_report(
                teacher_user, class_id, days=30, now=now
            )
        assert report_30['range']['days'] == 30
        assert report_30['summary']['attempts'] == 8
        assert report_30['summary']['correct'] == 4
        assert report_30['summary']['prev_attempts'] == 0
        assert report_30['summary']['prev_accuracy'] is None
        assert report_30['summary']['accuracy_delta'] is None
        assert len(report_30['daily']) == 30

    def test_weekly_report_empty_class(self, app, client):
        teacher_headers, _ = _register(app, client, 'weekly_teacher2')
        created = _create_class(client, teacher_headers, name='空白周报班')
        url = f"/api/classroom/classes/{created['id']}/weekly-report"
        response = client.get(url, headers=teacher_headers)
        assert response.status_code == 200, response.get_json()
        data = response.get_json()['data']
        assert data['summary']['student_count'] == 0
        assert data['summary']['attempts'] == 0
        assert data['summary']['accuracy'] is None
        assert data['students'] == []
        assert data['topics'] == []
        assert data['weak_topics'] == []
        assert [day['attempts'] for day in data['daily']] == [0] * 7

