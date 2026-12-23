#!/usr/bin/env python3
"""
端到端测试账号准备（仅用于本地测试 / CI）。

运行前请把 MATHINSIGHT_DATA_DIR 指向独立的测试数据目录，避免污染开发库：
    MATHINSIGHT_DATA_DIR=/tmp/mathinsight-e2e python seed_e2e.py

脚本幂等地创建 E2E_USERNAME（默认 demo_user）、设为管理员、重置为
E2E_PASSWORD（默认 Testpass123），并清空该账号的云端学习进度。
"""
import os
import sqlite3
import sys
from datetime import datetime, timezone

from app import auth


def _now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec='seconds')


def main() -> int:
    username = (os.environ.get('E2E_USERNAME') or 'demo_user').strip()
    password = os.environ.get('E2E_PASSWORD') or 'Testpass123'

    error = auth.validate_username(username) or auth.validate_password(password)
    if error:
        print(f'错误：{error}', file=sys.stderr)
        return 1

    if not os.environ.get('MATHINSIGHT_DATA_DIR'):
        print(f'[seed_e2e] 未设置 MATHINSIGHT_DATA_DIR，将写入默认数据目录：{auth.DATA_DIR}')

    auth.init_db()
    conn = sqlite3.connect(str(auth.DB_PATH), timeout=10)
    conn.row_factory = sqlite3.Row
    try:
        row = conn.execute('SELECT id FROM users WHERE username = ?', (username,)).fetchone()
        password_hash = auth.generate_password_hash(password)
        if row is None:
            conn.execute(
                'INSERT INTO users (username, password_hash, created_at, is_active, is_admin) '
                'VALUES (?, ?, ?, 1, 1)',
                (username, password_hash, _now()),
            )
            print(f'已创建端到端测试账号：{username}')
        else:
            conn.execute(
                'UPDATE users SET password_hash = ?, is_active = 1, is_admin = 1 WHERE id = ?',
                (password_hash, row['id']),
            )
            print(f'已重置端到端测试账号：{username}')
        conn.execute(
            'DELETE FROM user_progress WHERE user_id = (SELECT id FROM users WHERE username = ?)',
            (username,),
        )
        conn.commit()
    finally:
        conn.close()
    print(f'数据目录：{auth.DATA_DIR}')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
