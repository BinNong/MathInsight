"""Manim 结果过期标注：下载文件被 24h 清理后，状态接口必须标注而不是给死链。"""
import pytest

from app.routes import manim as manim_routes
from app.services.manim_task_manager import TaskStatus, task_manager


@pytest.fixture
def downloads_dir(tmp_path, monkeypatch):
    """把下载目录指向临时目录，避免测试写进真实 downloads。"""
    monkeypatch.setattr(manim_routes, '_get_downloads_dir', lambda: str(tmp_path))
    return tmp_path


def _make_success_task(video_name='manim_deadbeef.mp4', subtitle_name='manim_deadbeef.vtt'):
    task = task_manager.create_task(description='测试动画', resolution='720p', fps=30)
    task_manager.update_task(
        task.task_id,
        status=TaskStatus.SUCCESS,
        result={
            'success': True,
            'video_url': f'/mathinsight/downloads/{video_name}',
            'subtitle_url': f'/mathinsight/downloads/{subtitle_name}',
        },
    )
    return task


def test_marked_expired_when_files_missing(client, downloads_dir):
    task = _make_success_task()
    body = client.get(f'/api/manim/tasks/{task.task_id}').get_json()
    result = body['task']['result']
    assert result['video_expired'] is True
    assert result['subtitle_expired'] is True


def test_not_expired_when_files_exist(client, downloads_dir):
    task = _make_success_task()
    (downloads_dir / 'manim_deadbeef.mp4').write_bytes(b'fake-video')
    (downloads_dir / 'manim_deadbeef.vtt').write_text('WEBVTT', encoding='utf-8')

    result = client.get(f'/api/manim/tasks/{task.task_id}').get_json()['task']['result']
    assert result['video_expired'] is False
    assert result['subtitle_expired'] is False


def test_original_result_not_mutated(client, downloads_dir):
    """标注不能写回任务对象本身，否则会把过期状态持久化进任务记录。"""
    task = _make_success_task()
    client.get(f'/api/manim/tasks/{task.task_id}')
    assert 'video_expired' not in (task.result or {})
