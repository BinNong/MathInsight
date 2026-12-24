#!/bin/bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT_DIR"

STATIC_DIR="${MATHINSIGHT_STATIC_DIR:-/var/www/mathinsight}"
DATA_DIR="${MATHINSIGHT_DATA_DIR:-$STATIC_DIR/data}"
DOWNLOAD_DIR="$STATIC_DIR/downloads"
BACKUP_DIR="${MATHINSIGHT_BACKUP_DIR:-/var/backups/mathinsight}"
BACKUP_KEEP="${BACKUP_KEEP:-14}"
CONTAINER_NAME="mathinsight-backend"
IMAGE_NAME="mathinsight-backend"
MIN_FREE_MB="${MIN_FREE_MB:-2048}"
HEALTH_TIMEOUT_SECONDS="${HEALTH_TIMEOUT_SECONDS:-90}"
ROLLBACK_KEEP="${ROLLBACK_KEEP:-2}"

SUDO=""
if [ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1; then
  SUDO="sudo"
fi

if [ ! -f backend/.env ]; then
  echo "错误：backend/.env 不存在。请先复制 backend/.env.example 并配置后再部署。"
  exit 1
fi
if ! command -v docker >/dev/null 2>&1; then
  echo "错误：Docker 未安装。"
  exit 1
fi
if docker info >/dev/null 2>&1; then
  DOCKER="docker"
elif command -v sudo >/dev/null 2>&1 && sudo -n docker info >/dev/null 2>&1; then
  DOCKER="sudo docker"
else
  echo "错误：Docker 守护进程不可用（服务未启动或当前用户无权限）。"
  exit 1
fi

echo "=== 0. 预检：磁盘余量 ==="
AVAILABLE_MB="$(df -Pm / | awk 'NR==2 {print $4}')"
AVAILABLE_MB="${AVAILABLE_MB:-0}"
echo "根分区可用 ${AVAILABLE_MB} MB，最低要求 ${MIN_FREE_MB} MB"
if [ "$AVAILABLE_MB" -lt "$MIN_FREE_MB" ]; then
  echo "错误：磁盘剩余空间不足，已中止部署。" >&2
  echo "提示：可先清理构建缓存（$DOCKER builder prune -f）或超大容器日志后再试。" >&2
  exit 1
fi

echo "=== 1. 前端构建/预检 ==="
if [ "${SKIP_FRONTEND_BUILD:-0}" != "1" ] \
  && command -v npm >/dev/null 2>&1 \
  && [ -f frontend/package-lock.json ] \
  && [ -f frontend/package.json ]; then
  if [ ! -f frontend/package-lock.json ]; then
    echo "错误：frontend/package-lock.json 不存在，无法执行可复现安装。" >&2
    exit 1
  fi
  (cd frontend && npm ci && npm run build)
elif [ -f frontend/dist/index.html ]; then
  echo "使用已有 frontend/dist（未在服务器重新编译）"
else
  echo "错误：无法在服务器编译前端（缺少 npm 或前端源码），且 frontend/dist 不存在。" >&2
  echo "请在本地执行 npm run build 并上传 frontend/dist。" >&2
  exit 1
fi
if [ ! -f frontend/dist/index.html ]; then
  echo "错误：前端构建产物 frontend/dist/index.html 不存在。" >&2
  exit 1
fi

echo "=== 2. 构建后端镜像（保留旧镜像用于回滚）==="
PREV_IMAGE=""
if $DOCKER image inspect "$IMAGE_NAME" >/dev/null 2>&1; then
  PREV_IMAGE="$IMAGE_NAME:rollback-$(date +%Y%m%d%H%M%S)"
  $DOCKER tag "$IMAGE_NAME" "$PREV_IMAGE"
  echo "已标记上一镜像：$PREV_IMAGE"
fi
$DOCKER build -t "$IMAGE_NAME" "$ROOT_DIR"

echo "=== 3. 部署前备份数据库 ==="
if [ ! -f scripts/backup_db.sh ]; then
  echo "错误：缺少 scripts/backup_db.sh，无法在部署前备份数据库，已中止。" >&2
  exit 1
fi
MATHINSIGHT_DATA_DIR="$DATA_DIR" \
  MATHINSIGHT_BACKUP_DIR="$BACKUP_DIR" \
  BACKUP_KEEP="$BACKUP_KEEP" \
  bash scripts/backup_db.sh

start_container() {
  local image="$1"
  $DOCKER run -d --name "$CONTAINER_NAME" \
    --restart unless-stopped \
    --cpus 2 \
    --memory 4g \
    --pids-limit 256 \
    --log-driver json-file \
    --log-opt max-size=50m \
    --log-opt max-file=3 \
    -p 127.0.0.1:5001:5001 \
    --env-file backend/.env \
    -v "$DOWNLOAD_DIR:/app/downloads" \
    -v "$DATA_DIR:/app/data" \
    "$image" >/dev/null
}

wait_healthy() {
  local deadline status
  deadline=$(( $(date +%s) + HEALTH_TIMEOUT_SECONDS ))
  status=""
  while [ "$(date +%s)" -lt "$deadline" ]; do
    status="$($DOCKER inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$CONTAINER_NAME" 2>/dev/null || echo missing)"
    case "$status" in
      healthy)
        echo "后端健康检查通过"
        return 0
        ;;
      unhealthy|dead|exited|missing)
        echo "后端容器状态异常：$status"
        return 1
        ;;
    esac
    sleep 2
  done
  echo "等待后端健康检查超时（${HEALTH_TIMEOUT_SECONDS}s），最后状态：${status:-unknown}"
  return 1
}

prune_rollback_images() {
  local kept=0 tag
  while IFS= read -r tag; do
    if [ -z "$tag" ]; then
      continue
    fi
    kept=$((kept + 1))
    if [ "$kept" -gt "$ROLLBACK_KEEP" ]; then
      $DOCKER rmi "$tag" >/dev/null 2>&1 || true
    fi
  done < <($DOCKER images --format '{{.Repository}}:{{.Tag}}' | grep "^${IMAGE_NAME}:rollback-" | sort -r || true)
}

echo "=== 4. 健康门控重启后端容器 ==="
$SUDO mkdir -p "$STATIC_DIR" "$DOWNLOAD_DIR" "$DATA_DIR"
$SUDO chown -R 10001:10001 "$DOWNLOAD_DIR" "$DATA_DIR" 2>/dev/null || true
$DOCKER stop "$CONTAINER_NAME" >/dev/null 2>&1 || true
$DOCKER rm "$CONTAINER_NAME" >/dev/null 2>&1 || true

if start_container "$IMAGE_NAME" && wait_healthy; then
  echo "后端容器已使用新镜像启动"
else
  echo "错误：新后端未通过健康检查，最近日志如下：" >&2
  $DOCKER logs --tail 80 "$CONTAINER_NAME" 2>&1 || true
  $DOCKER rm -f "$CONTAINER_NAME" >/dev/null 2>&1 || true
  if [ -n "$PREV_IMAGE" ]; then
    echo "尝试回滚到上一镜像：$PREV_IMAGE" >&2
    if start_container "$PREV_IMAGE" && wait_healthy; then
      echo "已回滚到上一镜像；前端静态文件未更新。" >&2
    else
      echo "错误：回滚镜像也未能通过健康检查，请检查容器日志。" >&2
      $DOCKER logs --tail 80 "$CONTAINER_NAME" 2>&1 || true
    fi
  fi
  exit 1
fi
prune_rollback_images

echo "=== 5. 部署前端静态文件（后端已健康）==="
$SUDO cp -r frontend/dist/. "$STATIC_DIR/"
$SUDO chown -R 10001:10001 "$DOWNLOAD_DIR" 2>/dev/null || true
if [ ! -s "$STATIC_DIR/index.html" ]; then
  echo "错误：静态文件部署后未找到 $STATIC_DIR/index.html" >&2
  exit 1
fi

echo "=== 6. 配置 Nginx（需手动操作）==="
echo "请将 $ROOT_DIR/nginx-mathinsight.conf 中的四个 location 块复制到 HTTPS server 块。"
echo "粘贴后执行: sudo nginx -t && sudo nginx -s reload"

echo "=== 部署完成 ==="
echo "访问 https://nongbin.site/mathinsight"
echo "数据库备份目录：${BACKUP_DIR}（保留最近 ${BACKUP_KEEP} 份）"
echo "检查状态: $DOCKER ps | grep mathinsight"
