#!/bin/bash
# 线上 SQLite 数据库在线备份脚本（可配合 cron 定时执行）。
# 默认读取 /var/www/mathinsight/data/mathinsight.db，写入 /var/backups/mathinsight。
set -euo pipefail

DATA_DIR="${MATHINSIGHT_DATA_DIR:-/var/www/mathinsight/data}"
BACKUP_DIR="${MATHINSIGHT_BACKUP_DIR:-/var/backups/mathinsight}"
DB_FILE="$DATA_DIR/mathinsight.db"
BACKUP_KEEP="${BACKUP_KEEP:-14}"

if [ ! -f "$DB_FILE" ]; then
  echo "错误：未找到数据库文件 $DB_FILE" >&2
  exit 1
fi

SUDO=""
if [ "$(id -u)" -ne 0 ]; then
  needs_sudo=0
  if [ ! -r "$DB_FILE" ]; then
    needs_sudo=1
  fi
  if [ -d "$BACKUP_DIR" ]; then
    if [ ! -w "$BACKUP_DIR" ]; then
      needs_sudo=1
    fi
  else
    backup_parent="$(dirname "$BACKUP_DIR")"
    if [ ! -d "$backup_parent" ] || [ ! -w "$backup_parent" ]; then
      needs_sudo=1
    fi
  fi
  if [ "$needs_sudo" -eq 1 ]; then
    if ! command -v sudo >/dev/null 2>&1; then
      echo "错误：当前用户无权限读取数据库或写入备份目录，且系统没有 sudo。" >&2
      exit 1
    fi
    SUDO="sudo"
  fi
fi

$SUDO install -d -m 700 "$BACKUP_DIR"

STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="$BACKUP_DIR/mathinsight-$STAMP.db"
if [ -e "$DEST" ]; then
  echo "错误：备份文件已存在：$DEST" >&2
  exit 1
fi

if command -v python3 >/dev/null 2>&1; then
  PYTHON_BIN="$(command -v python3)"
  $SUDO "$PYTHON_BIN" - "$DB_FILE" "$DEST" <<'PY'
import os
import sqlite3
import sys

src_path, dst_path = sys.argv[1], sys.argv[2]
src = sqlite3.connect(f'file:{src_path}?mode=ro', uri=True)
dst = sqlite3.connect(dst_path)
ok = False
try:
    with dst:
        src.backup(dst)
    result = dst.execute('PRAGMA integrity_check').fetchone()[0]
    if result != 'ok':
        raise RuntimeError(f'backup integrity_check failed: {result}')
    ok = True
finally:
    dst.close()
    src.close()
    if not ok:
        try:
            os.unlink(dst_path)
        except OSError:
            pass
PY
elif command -v sqlite3 >/dev/null 2>&1; then
  $SUDO sqlite3 "$DB_FILE" ".backup '$DEST'"
else
  echo "错误：缺少 python3 与 sqlite3，无法执行数据库备份。" >&2
  exit 1
fi

$SUDO chmod 600 "$DEST"
if [ ! -s "$DEST" ]; then
  echo "错误：备份文件为空或未生成：$DEST" >&2
  exit 1
fi

# 仅保留最近 BACKUP_KEEP 份备份（文件名时间戳格式固定，ls -1t 在 macOS/Linux 均可移植）
$SUDO ls -1t "$BACKUP_DIR"/mathinsight-*.db 2>/dev/null \
  | tail -n +"$((BACKUP_KEEP + 1))" \
  | while IFS= read -r old; do
      if [ -n "$old" ]; then
        $SUDO rm -f -- "$old"
      fi
    done

SIZE="$($SUDO ls -lh "$DEST" | awk '{print $5}')"
echo "数据库备份完成：${DEST}（${SIZE}，保留最近 ${BACKUP_KEEP} 份）"
