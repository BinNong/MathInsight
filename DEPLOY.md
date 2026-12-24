# MathInsight 部署文档

## 前提条件

- Ubuntu 服务器，已安装 Docker 和 Nginx
- 域名 `nongbin.site` 已配置 HTTPS
- 服务器已安装 Node.js（用于前端编译）或本地编译后上传

## 部署架构

```
https://nongbin.site/mathinsight
        │
        ├─ /mathinsight             → /var/www/mathinsight (React 静态文件)
        ├─ /mathinsight/api/*       → Docker Flask :5001
        └─ /mathinsight/downloads/* → Docker Flask :5001
```

## 第零步：本地编译前端（只需执行一次，或代码更新时）

在本地开发机器上编译前端，生成静态文件：

```bash
cd frontend
npm ci
npm run build
cd ..
```

> `npm run build` 会先执行 TypeScript 检查，再进行 Vite 生产构建，不应跳过检查。

## 第一步：上传项目到服务器

```bash
# 在本地打包（frontend/dist 是编译产物，必须包含）
tar -czf mathinsight-deploy.tar.gz \
    --exclude='node_modules' \
    --exclude='.git' \
    --exclude='__pycache__' \
    --exclude='*.pyc' \
    --exclude='.venv' \
    --exclude='backend/.env' \
    --exclude='backend/data' \
    --exclude='backend/tests' \
    --exclude='backend/media' \
    --exclude='backend/downloads' \
    backend/ frontend/dist/ scripts/ Dockerfile .dockerignore nginx-mathinsight.conf deploy.sh

# 上传到服务器
scp mathinsight-deploy.tar.gz ubuntu@nongbin.site:~/

# SSH 到服务器，解压
ssh ubuntu@nongbin.site
mkdir -p /home/ubuntu/mathinsight
tar -xzf mathinsight-deploy.tar.gz -C /home/ubuntu/mathinsight
```

## 第二步：配置环境变量

```bash
cd /home/ubuntu/mathinsight
cp backend/.env.example backend/.env
vim backend/.env
```

编辑 `.env` 填入 API 密钥（Manim 动画生成功能需要）：

```env
FLASK_DEBUG=false
SECRET_KEY=用 python3 -c "import secrets; print(secrets.token_urlsafe(48))" 生成的随机串
ANTHROPIC_API_KEY=你的密钥
ANTHROPIC_BASE_URL=https://api.minimaxi.com/anthropic
ANTHROPIC_MODEL=claude-sonnet-4-20250514
```

> `SECRET_KEY` 用于签名登录令牌，生产环境务必设置为随机强密钥。若不设置，服务会自动生成并持久化到 `backend/data/secret_key`，但建议显式配置。

### 用户账号与邀请码

站点已启用登录鉴权：**未登录无法使用任何功能**，注册必须提供有效邀请码。

在服务器上生成邀请码（进入项目目录）：

```bash
cd /home/ubuntu/mathinsight
./backend/.venv/bin/python backend/manage_invites.py create 5 --note "第一批用户"
# 查看使用情况
./backend/.venv/bin/python backend/manage_invites.py list
```

容器内可执行：`docker exec mathinsight-backend python manage_invites.py create 5`

每个邀请码仅能注册一个账号。账号数据保存在 SQLite 数据库，位于持久化卷 `/var/www/mathinsight/data/mathinsight.db`（**请务必保留并备份此目录**，删除会导致全部账号失效）。

### 管理员账号与后台管理

注册接口永远无法提权，首个管理员由服务器运维指定。用户先正常注册一个账号（例如 `adminuser`），然后在服务器上执行：

```bash
./backend/.venv/bin/python backend/manage_users.py list
./backend/.venv/bin/python backend/manage_users.py promote adminuser
# 如果忘记该账号密码：
./backend/.venv/bin/python backend/manage_users.py reset-password adminuser
```

也可在 `backend/.env` 中配置 `ADMIN_USERNAMES=adminuser,anotheradmin`；服务启动时会将这些**已存在**的用户提升为管理员（只提升、不降级）。容器内对应命令为 `docker exec -w /app mathinsight-backend python manage_users.py promote <用户名>`。

管理员登录后，右上角会出现「管理」入口（路径 `/mathinsight/admin`），可以：

- 查看/搜索全部用户（含已停用账号），按角色与状态筛选展示
- 启用或停用账号、设置或取消管理员、删除用户
- 查看邀请码使用情况、生成新邀请码、作废未使用的邀请码

安全规则：不能停用、降级或删除自己的账号；系统会拒绝移除最后一名启用中的管理员。删除用户时，其使用过的邀请码会保留“已使用”痕迹，不会被重新利用。已有数据库在下次启动或执行管理脚本时会自动补齐新字段，无需手工改表。

## 第三步：执行部署脚本

```bash
chmod +x deploy.sh
./deploy.sh
```

脚本按以下顺序自动完成：
1. 预检 `backend/.env`、Docker 可用性与根分区剩余空间（默认至少 2048 MB，可用 `MIN_FREE_MB` 覆盖），空间不足会直接中止
2. 编译前端：服务器有 npm 且存在 `frontend/package-lock.json` 时执行 `npm ci && npm run build`；否则使用已有的 `frontend/dist`（传 `SKIP_FRONTEND_BUILD=1` 可强制使用预构建产物）
3. 标记上一镜像用于回滚，构建新的 Flask 镜像
4. 调用 `scripts/backup_db.sh` 在线备份 SQLite 数据库到 `/var/backups/mathinsight`（保留最近 14 份并执行 `PRAGMA integrity_check`）
5. 以单 worker、2 CPU、4GB 内存、256 PID 上限、单文件日志 50MB × 3 启动容器（端口 5001），等待健康检查通过；失败时输出最近日志并自动回滚到上一镜像
6. 后端健康后才将静态文件复制到 `/var/www/mathinsight/`，避免出现「前端已更新、后端不可用」的窗口；最后保留最近 2 个 rollback 镜像

单 worker 是有意的部署约束：当前 Manim 任务状态保存在单进程和本机文件中，多 worker 会把其他进程的执行中任务误判为失败。需要横向扩展时，应先迁移到共享任务队列与跨进程取消机制。

## 第四步：配置 Nginx（手动）

`location` 指令只能放在 server 块内部，不能放在 http 层。请打开 `nginx-mathinsight.conf`，将四个 location 块复制到你的 HTTPS server 块中。

```bash
# 查看你的 nginx 配置位置
sudo nginx -T | grep server_name

# 编辑对应配置文件，将 nginx-mathinsight.conf 的内容粘贴到 server 块内
sudo vim /etc/nginx/nginx.conf
```

粘贴位置参考（你的已有配置保持不变）：

```nginx
server {
    listen 443 ssl http2;
    server_name nongbin.site www.nongbin.site;

    # ... 证书、安全配置等保持不变 ...

    # === 以下粘贴 nginx-mathinsight.conf 的内容 ===
    location = /mathinsight { return 301 /mathinsight/; }
    location /mathinsight/ { ... }
    location /mathinsight/api/ { ... }
    location /mathinsight/downloads/ { ... }

    # ... 你已有的其他 location 规则保持不变 ...
}
```

然后重载 Nginx：

```bash
sudo nginx -t && sudo nginx -s reload
```

## 第五步：验证部署

```bash
# 检查容器状态
docker ps | grep mathinsight

# 查看容器日志
docker logs mathinsight-backend

# 测试 API 与容器健康状态
curl --fail http://127.0.0.1:5001/api/health
docker inspect --format '{{.State.Health.Status}}' mathinsight-backend
```

浏览器访问 `https://nongbin.site/mathinsight` 确认页面正常。

## 数据备份与恢复

- 每次执行 `deploy.sh` 前会自动备份 `/var/www/mathinsight/data/mathinsight.db` 到 `/var/backups/mathinsight/mathinsight-YYYYmmdd-HHMMSS.db`（目录权限 700，保留最近 14 份，备份使用 SQLite 在线备份 API 并做 `PRAGMA integrity_check`）。
- 备份目录不在静态文件目录下，不会被 Nginx 对外提供访问。

手动或定时备份：

```bash
# 手动执行
sudo bash scripts/backup_db.sh

# 每天 03:15 自动备份（写入 root 的 crontab）
( sudo crontab -l 2>/dev/null; echo "15 3 * * * $(pwd)/scripts/backup_db.sh >> /var/log/mathinsight-backup.log 2>&1" ) | sudo crontab -
```

恢复备份（会覆盖当前数据库，请先确认备份文件）：

```bash
sudo docker stop mathinsight-backend
sudo cp /var/backups/mathinsight/mathinsight-YYYYmmdd-HHMMSS.db /var/www/mathinsight/data/mathinsight.db
sudo rm -f /var/www/mathinsight/data/mathinsight.db-wal /var/www/mathinsight/data/mathinsight.db-shm
sudo chown 10001:10001 /var/www/mathinsight/data/mathinsight.db
sudo docker start mathinsight-backend
curl --fail http://127.0.0.1:5001/api/health
```

备份文件权限仅 root 可读；下载到本地可使用：

```bash
ssh ubuntu@nongbin.site "sudo cat /var/backups/mathinsight/<备份文件名>" > <本地文件名>
```

## 磁盘与日志防护

- `deploy.sh` 默认要求根分区至少 2048 MB 可用（可用 `MIN_FREE_MB` 调整），不足会中止部署，避免构建或启动过程中写满磁盘导致 SQLite `disk I/O error`。
- 后端容器启动时设置 `--log-driver json-file --log-opt max-size=50m --log-opt max-file=3`，避免单个容器日志无限增长。
- 共享服务器上的其他容器不受本脚本控制，建议在服务器安装日志守卫，每 6 小时截断一次超过 512MiB 的 `json-file` 日志：

```bash
sudo tee /etc/cron.d/docker-log-guard >/dev/null <<'EOF'
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
15 */6 * * * root /usr/bin/find /var/lib/docker/containers -name '*-json.log' -type f -size +512M -exec /usr/bin/truncate -s 0 {} +
EOF
sudo chmod 644 /etc/cron.d/docker-log-guard
```

- 不要把备份放在 `/var/www/mathinsight/` 下，该目录由 Nginx 对外提供静态访问。

## 后续更新

```bash
# 1. 本地重新编译前端
cd frontend && npm run build && cd ..

# 2. 打包并上传本次变更（不包含服务器上的 .env、data、media、downloads）
tar -czf mathinsight-update.tar.gz \
    --exclude='__pycache__' \
    --exclude='*.pyc' \
    --exclude='.venv' \
    --exclude='backend/.env' \
    --exclude='backend/data' \
    --exclude='backend/tests' \
    --exclude='backend/media' \
    --exclude='backend/downloads' \
    backend/ frontend/dist/ scripts/ Dockerfile .dockerignore deploy.sh
scp mathinsight-update.tar.gz ubuntu@nongbin.site:~/

# 3. 在服务器解压并执行健康门控部署
ssh ubuntu@nongbin.site "tar -xzf ~/mathinsight-update.tar.gz -C ~/mathinsight && cd ~/mathinsight && SKIP_FRONTEND_BUILD=1 ./deploy.sh"
```

> 不要在服务器上直接 `cp -r` 整个前端 dist 到 `/var/www/mathinsight/` 后不管后端：新流程会先完成数据库备份、后端镜像构建与健康检查（失败自动回滚），确认后端健康后才切换前端静态文件。

## 排查问题

**Docker 构建时 apt 下载失败**
- Dockerfile 已配置阿里云镜像，如果仍失败，检查服务器网络

**Docker 构建时 pip 编译失败（pycairo 等）**
- 确认 Dockerfile 中已安装 `build-essential`

**容器启动失败**
```bash
docker logs mathinsight-backend
```

**502 Bad Gateway**
- 确认容器在运行：`docker ps | grep mathinsight`
- 确认端口绑定：`curl http://127.0.0.1:5001/api/health`
- 如果容器反复重启，先检查磁盘是否已满：`df -h /`；日志里的 `disk I/O error` / `No space left on device` 通常意味着根分区写满
- 清理可回收空间：`sudo docker builder prune -f`，并检查超大容器日志：`sudo find /var/lib/docker/containers -name '*-json.log' -size +512M -exec ls -lh {} +`

**页面 404**
- 确认 Nginx 配置包含 mathinsight 的 location 块：`sudo nginx -T | grep mathinsight`
- 确认静态文件存在：`ls /var/www/mathinsight/index.html`

**前端资源 JS/CSS 404**
- 确认已用 `npx vite build` 重新编译（确保 `base: /mathinsight/` 生效）
- 上传 dist 到服务器时遇到权限问题，先传到 `~/mathinsight-dist/` 再 `sudo cp`

**`/mathinsight` 无斜杠返回 404**
- 确认 nginx 配置中有 `location = /mathinsight { return 301 /mathinsight/; }`

**API 请求返回 404**
- 确认前端编译时 `base: '/mathinsight/'` 已设置（vite.config.ts）
- 确认 `BrowserRouter basename="/mathinsight"` 已设置（App.tsx）
- 确认 nginx 有 `/mathinsight/api/` 的 proxy_pass
