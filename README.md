# MathInsight - 高等数学智能教学助手

MathInsight 是一款面向高校师生的高等数学可视化教学平台，通过动态交互式图形与 AI 生成动画，将抽象的数学概念（极限、导数、积分、级数、矩阵、向量场、概率等）直观呈现。

> 当前规模：5 个学科方向（含预备知识）、40 个学习模块（34 个交互实验 + 4 个学习工具 + 2 个数学世界）、600 道题 / 29 个主题。

## 项目结构

```
MathInsight/
├── backend/                 # Flask 后端
│   ├── app/
│   │   ├── routes/         # API 路由
│   │   ├── services/       # 业务逻辑服务
│   │   └── utils/          # 工具函数（响应封装、校验、清理）
│   ├── tests/              # 单元测试与路由测试
│   ├── requirements.txt    # Python 依赖
│   └── run.py             # 启动脚本
├── frontend/               # React 前端 (Vite)
│   ├── src/
│   │   ├── components/    # 可复用 UI 组件
│   │   ├── hooks/         # 自定义 React Hooks
│   │   ├── pages/         # 页面组件
│   │   ├── services/      # API 调用
│   │   └── utils/         # 工具函数
│   ├── e2e/               # Playwright 端到端测试
│   └── package.json
├── docs/                   # 文档与图片资源
├── deploy.sh               # 部署脚本
├── Dockerfile              # 容器构建
├── nginx-mathinsight.conf  # Nginx 配置示例
└── README.md
```

## 快速开始

### 1. 配置环境变量

项目使用 `.env` 文件管理环境变量，**该文件不包含在版本控制中**。

进入 `backend` 目录，复制示例文件并填入实际密钥：

```bash
cd backend
cp .env.example .env
```

编辑 `.env` 文件，填入你的 LLM API 密钥（AI 解题与 Manim 动画生成功能需要）。当前服务使用 Anthropic Messages API，请配置 `ANTHROPIC_API_KEY`、`ANTHROPIC_BASE_URL` 和 `ANTHROPIC_MODEL`，可使用官方或兼容端点。`OPENAI_*` 仅保留旧配置回退，不代表支持 OpenAI 官方 SDK 调用。

> ⚠️ **注意**：`.env` 文件已加入 `.gitignore`，请勿将其提交到版本控制，避免 API 密钥泄露。

### 2. 安装后端依赖

```bash
cd backend
python3.12 -m venv .venv
source .venv/bin/activate
python -m pip install -r requirements.txt
```

Manim 需要 Cairo/Pango 等系统库；macOS 本地如缺少编译环境，可直接使用项目 Dockerfile 构建完整运行环境。

### 3. 启动后端服务

```bash
cd backend
python run.py
```

后端服务运行在 http://localhost:5000

### 4. 安装前端依赖并启动

```bash
cd frontend
npm ci
npm run dev
```

前端服务运行在 http://localhost:5173

### 5. 账号与首个管理员

站点启用全站鉴权：**未登录无法使用任何功能**，注册必须提供有效邀请码。

```bash
# 生成邀请码（本地或服务器，进入项目根目录）
cd backend
.venv/bin/python manage_invites.py create 5 --note "第一批用户"
.venv/bin/python manage_invites.py list

# 用户拿邀请码访问 /register 自助填写用户名、密码、确认密码完成注册
# 将某个已注册用户设为管理员（首个管理员只能由运维指定，注册接口无法提权）
.venv/bin/python manage_users.py promote <用户名>
.venv/bin/python manage_users.py list
.venv/bin/python manage_users.py reset-password <用户名>   # 交互式输入新密码
```

也可在 `.env` 中配置 `ADMIN_USERNAMES=用户名1,用户名2`，服务启动时将这些**已存在**的用户提升为管理员（只提升、不降级）。

账号数据保存在 SQLite 单文件 `backend/data/mathinsight.db`，密钥在 `backend/data/secret_key`（或由 `SECRET_KEY` 环境变量覆盖）。生产环境部署时这两个文件位于持久化卷中，**务必备份，删除会导致全部账号失效**。

## 账号体系与后台管理

| 能力 | 说明 |
|------|------|
| 邀请码注册 | 用户自助设置用户名/密码，需一次性有效邀请码；确认密码两次一致才允许注册 |
| 登录鉴权 | 签名令牌（httpOnly Cookie + Bearer），默认有效期 30 天；除健康检查和登录/注册外所有 API 均需登录 |
| 自助改密码 | 右上角「改密」，需验证当前密码，新密码两次一致 |
| 管理员后台 | 右上角「管理」→ `/admin`：查看/搜索用户、启停账号、升降角色、重置密码、删除用户、生成/作废邀请码 |
| 忘记密码 | 用户找管理员在后台「重置密码」，或运维用 `manage_users.py reset-password` |

安全约束：不能停用/降级/删除自己的账号；系统拒绝移除最后一名启用中的管理员；删除用户时其邀请码保留「已使用」痕迹、不会被重新利用；所有管理接口均在服务端二次校验管理员权限，隐藏前端入口不等于放弃鉴权。

已有数据库在启动时自动补齐新增字段（`is_admin`、`used_by_username`），无需手工改表。

### 题库练习与学生模型（L5 接线）

600 道结构化题目（覆盖预备知识、微积分、线性代数、概率统计，共 29 个主题）和掌握度数据，已接入主站：

- `/practice` 题库练习页：按 29 个知识点练习（分为预备知识 / 微积分 / 线性代数 / 概率统计四组），答题即时判分并显示解析，结果写入共享掌握度；另有「错题复习」模式
- 知识图谱可切换「按掌握度着色」，概念详情显示该概念的掌握度与正确率，并提供「题库练习」直达入口
- 首页「学习诊断」自动识别正确率低于 70% 的薄弱知识点，一键进入练习或对应可视化实验
- 掌握度数据以 `mathinsight-calc-mastery` 存于浏览器 localStorage，主站与 2D 小镇共享同一份；**已实现跨设备云端同步**，见下文「学习进度云端同步」

映射关系定义在 `frontend/src/services/learning.ts`（29 个题库主题 ↔ 85 个图谱概念）。

### 教学逻辑引导（L4 接线）

- **猜想-验证步骤条**：ε-δ 极限与导数页面，每步先让学生写下自己的猜想，提交后才揭示该步讲解；揭示状态保存在浏览器
- **符号推导机检**：解题助手对形如 `lhs = rhs` 的步骤公式与最终答案调用 SymPy 等价性检验，界面显示「已验证 / 存疑 / 未机检」徽章；函数记号（如 `f'(x)`）等无法安全解析的公式标记为「未机检」
- **AI 追问建议**：解题结果末尾展示后端生成的 `follow_up_questions`，点击即填入追问框
- **题库相似题**：相似题优先从 600 题结构化题库按主题检索（带标准答案与解析，卡片内可直接作答判分），题库未覆盖的主题才回退到 LLM 现编；题库与 solver 主题映射在 `backend/app/services/question_bank_service.py`

### ε-δ 图元直接操作（L3）

ε-δ 极限页的误差带和 δ 带是**可直接拖动的数学对象**，不再是只读的示意图：

- 拖动**黄色 ε 带**的上下边界，误差范围实时改变，后端自动重算对应的 δ——直接看到"ε 变小，δ 被迫变小"的联动关系
- 拖动**绿色 δ 带**的左右边界，由学生自己选一个 δ，后端 `POST /api/calculus/limit/verify-delta` 立即判定它是否满足 ε 条件：通过则色带转绿，否则转红并在图上标出反例点（超出 ε 带的 x）
- 「用系统 δ」按钮可随时回到系统计算的安全值

### 内容纵深（L2）

补齐三条此前缺失的数学主线（此后持续扩展，当前共 40 个学习模块：34 个交互实验 + 4 个学习工具 + 2 个数学世界）：

- **微分方程方向场**（`/direction-field`）：输入一阶 ODE `y′ = f(x, y)`，绘制方向场；从多个初值点用四阶 Runge-Kutta 积分出解曲线。内置衰减/增长/抛物线等预设
- **特征值与特征向量**（`/eigenvalues`）：2×2 矩阵的特征值、特征向量、特征多项式、行列式与迹；输入任意向量，实时显示变换结果并判定它是否为特征向量
- **假设检验**（`/hypothesis-test`）：单样本 z / t 检验，可切换双侧/单侧，在抽样分布上显示样本均值、p 值与拒绝域，给出置信区间与结论

三者均已接入知识图谱（新增 4 个概念节点、7 条前置关系）。后端实现在 `backend/app/services/advanced_service.py`，API 前缀 `/api/advanced`。

### 题库与间隔复习

- **单一数据源**：`backend/app/resources/question_bank.json` 是唯一题库真相（600 题 / 29 主题）；运行 `python3 scripts/sync_question_bank.py` 生成前端 `world2d/data/questionBank.generated.ts`，避免前后端题目手工漂移
- **跨学科覆盖**：29 个主题分为预备知识（函数、三角、指对数、数列）、微积分（极限、导数、积分、级数、微分方程、傅里叶级数、多元与向量微积分）、线性代数（矩阵、方程组、特征值、正交与 SVD 等）与概率统计（概率基础、分布、中心极限、假设检验、回归方差分析、马尔可夫链等）
- **错题复习**：`/practice?mode=review` 汇总错题与到期题；采用简化 SM-2 间隔重复——答对后复习间隔按 1天→3天→7天→16天→35天递增，答错则当天重新排队。复习状态存 `mathinsight-review` 并随云端进度同步
- **自适应练习**：`/practice?mode=adaptive` 调用 `GET /api/learning/adaptive`，按掌握度与题目难度估计作答正确率，在 75%–85% 目标区间内动态组题；优先薄弱/未练主题与错题重练，未登录或接口不可用时回退到本地掌握度选题（`adaptiveLocalQuestions`）
- **掌握度模型**：`GET /api/learning/mastery` 基于 `learning_events` 的逐题作答，按难度加权（基础/进阶/挑战 = 1/2/3）、21 天半衰期时间衰减与作答量置信度（`1 - e^(-n/8)`）计算主题掌握分数与等级，低作答量不会高估掌握程度
- 主题→概念→可视化实验的映射在 `frontend/src/services/learning.ts`，薄弱点可直达对应实验

### 班级教学（教师端 MVP）

面向高校课堂的轻量班级工具，入口在 `/classroom`（首页「班级教学」或模块卡可进入）：

- **班级与角色**：任何已登录用户都可以创建班级并成为该班级的教师（owner），系统生成 `CL-XXXXXX` 班级码；学生输入班级码加入班级
- **布置任务**：教师可布置「实验模块」（任务布置后访问模块即完成）与「题库主题」（布置后新增作答题数 ≥ 目标题数视为完成）两类任务项，支持截止时间与任务说明；任务可再次编辑
- **学生任务视图**：按任务展示完成进度、已作答 / 目标题数、正确率与截止状态，并提供直达实验与题库练习的入口
- **学情看板**：自动汇总学生完成率、平均正确率、薄弱知识点排行、学生 × 知识点掌握热力图与学生明细；支持一键导出带 BOM 的 CSV 学情报告（对公式型文本做了转义）
- **任务基线口径**：布置任务时以及新学生加入时，为每名学生记录主题作答与模块访问基线快照（`class_assignment_baselines`）；题库主题只统计基线之后的新增作答题数，实验模块需在基线之后新访问（或重新访问，依赖 `progress.visitedAt` 时间戳）才算完成，布置前的历史练习不会直接顶替新任务
- **班级治理**：教师可编辑任务、重置班级码（旧码立即失效，已加入学生不受影响）、移除学生（学生失去班级访问，重新加入时重新记录基线）
- **每周学情周报**：教师看板展示最近 7 天班级周报（`GET /api/classroom/classes/<id>/weekly-report`）：作答量/正确率与上周对比、近 7 天逐日作答趋势、本周薄弱知识点与活跃学生排行；无作答时给出引导
- **自动刷新**：班级详情页在可见状态下每 10 秒静默同步任务与学情，同时保留手动「刷新数据」
- **学习事件基础**：新增 `learning_events` 表与 `POST /api/learning/events` 批量写入接口；题库练习、相似题与世界训练每次作答都会上报一条 `attempt` 事件（失败静默忽略），为后续学情趋势与自适应练习打基础
- **实现**：数据表 `classes` / `class_members` / `class_assignments` / `class_assignment_baselines` / `learning_events` 随 `auth.init_db()` 自动创建；服务在 `backend/app/services/classroom_service.py` 与 `learning_service.py`，接口前缀 `/api/classroom`、`/api/learning`；`progress.visitedAt` 记录各模块最近访问时间戳并随云端进度取最大值合并

### 数说热点（每周自动更新）

`/hotspots` 是平台的「活内容」栏目：每周一、三、五由自动化任务搜索近期热点，挑选可用微积分/线代/概率讲清楚的中性现象（科技、天文、体育、生活、经济），生成一篇带交互图的解读并直接上线，无需重启服务。

- **内容形态**：现象 → 数学钩子 → 公式与符号解释 → 三步推导 → 交互图 → 一句话结论 → 思考题（可展开参考答案）→ 关联实验与知识图谱概念
- **当前已收录 11 篇**；首批 4 篇为：机器人同步跳舞（Kuramoto 模型 / 拉普拉斯特征值）、三合星径向速度（正弦拟合 / 多普勒）、举重分级（幂律 W ∝ M^(2/3)）、NBA「空砍」（二项分布 / 大数定律）
- **架构**：种子内容随代码打包在 `backend/app/resources/hotspots.json`；运行时读数据卷 `/app/data/hotspots.json`，服务按文件 mtime 热加载。更新内容只需替换该文件，不必重新构建镜像
- **接口**：`GET /api/hotspots`（列表/筛选/搜索）、`/api/hotspots/meta`、`/api/hotspots/<id>`（详情）
- **内容规范与白名单**：见 `scripts/HOTSPOT_GUIDE.md`；`python3 scripts/validate_hotspots.py` 校验内容合法性
- **合规边界**：只做可数学化的中性题材，明确排除政治、社会争议、宗教、色情暴力等；文中数值一律脚本实算，示意数据显式标注
- **科普视频**：有 `video` 字段的解读在详情页显示带中文旁白与字幕的讲解视频。视频由离线流水线生产（Remotion + Edge TTS + KaTeX + 程序化 BGM + 题材专属具象动画），见 `video/README.md`；完整 SOP 见 `video/WORKFLOW.md`
- **视频质量门禁**：由独立 Evaluator 角色把关（自动层 `video/scripts/evaluate_video.py` 查技术与静帧像素，AI 层按 `video/EVALUATION.md` 评分），**未经 PASS 禁止上线**；不通过则出结构化返修单回到生成模块重做，形成闭环
- **双通道生产**：容器内调度器（`hotspot_scheduler.py`，每周一三五 09:00）自动写文章；外部值守任务（09:30）巡检兜底并为新文章生成视频——线上容器无 Node/Chrome，视频只能本地渲染

### 学习进度云端同步

学习数据（掌握度 + 最近访问/收藏）现在**按用户存到服务端 SQLite**，实现跨设备同步；浏览器 localStorage 保留为离线缓存与首屏数据源。

- 表 `user_progress`：`user_id` 主键 + `mastery` JSON + `progress` JSON + `updated_at`，挂在外键 `users(id)` 上
- 接口：`GET /api/auth/progress` 拉取、`PUT /api/auth/progress` 上报（需登录；JSON 字符串限 200KB 防滥用）
- 登录后自动拉取并与本地合并（计数取大、列表取并集，避免跨设备丢数据）；本地变更后 1.2 秒防抖上报；离线/失败时静默保留本地，下次登录补传
- 前端同步逻辑在 `frontend/src/services/progressSync.ts`

注意：**账号在服务端、学习数据曾经只在浏览器**的脱节问题由此解决；密码、令牌机制不变，仍无 Redis / MySQL 依赖（单容器 + 低写入量，SQLite 足够）。

## 功能模块

| 模块 | 功能 | 状态 |
|------|------|------|
| **ε-δ 极限可视化** | 动态展示函数在某点趋近过程，支持 ε-δ 定义可视化 | ✅ 已完成 |
| **导数切线可视化** | 实时绘制切线、法线，展示局部线性逼近与高阶导数 | ✅ 已完成 |
| **矩阵变换可视化** | 2×2 矩阵对单位圆/网格的实时变换，支持特征向量与行列式 | ✅ 已完成 |
| **大数定律模拟** | 蒙特卡洛模拟演示样本均值收敛到期望值 | ✅ 已完成 |
| **泰勒级数可视化** | 展示泰勒多项式逼近、收敛半径与奇点分析 | ✅ 已完成 |
| **黎曼和与数值积分** | 可视化黎曼和、梯形法、辛普森法及误差收敛 | ✅ 已完成 |
| **多元函数可视化** | 偏导数、梯度、等高线、梯度下降、曲面分析 | ✅ 已完成 |
| **向量场与线积分** | 2D/3D 向量场、流线、环量、格林定理、高斯定理 | ✅ 已完成 |
| **概率分布与中心极限定理** | 多种分布模拟、样本均值分布、CLT 演示 | ✅ 已完成 |
| **AI 数学动画生成** | 基于 LLM 自动生成 Manim 动画与同步讲解字幕 | ✅ 已完成 |
| **数学解题助手** | AI 引导分步解题、提示阶梯、相似题推荐与可视化联动 | ✅ 已完成 |
| **知识学习地图** | 高等数学概念知识图谱，前置关系可视化与推荐学习路径 | ✅ 已完成 |
| **数说热点** | 每周自动更新，用微积分/线代/概率解读真实新闻热点，含交互图与思考题 | ✅ 已完成 |
| **学习工作台** | 全模块搜索、分类筛选、收藏、最近学习与继续学习，记录本机保存并随账号云端同步 | ✅ 已完成 |
| **自适应练习与掌握度** | 基于学习事件的难度加权 + 时间衰减 + 置信度掌握度模型；按 75%–85% 目标正确率动态组题、优先薄弱主题与错题重练；离线本地回退 | ✅ 已完成 |
| **班级教学** | 创建班级与班级码加入、布置 / 编辑实验模块与题库主题任务（基线口径）、重置班级码、移除学生、10 秒自动刷新、学生任务视图、班级学情热力图与薄弱知识点、本周学情周报与上周对比、CSV 导出、学习事件上报 | ✅ 已完成 |
| **3D 数学世界** | 第一人称探索数学群岛、梯度地形与矩阵装置，联通交互实验 | ✅ 已完成 |
| **2D 数学小镇** | 导师修炼、战斗答题、掌握度手札、秘境波次试炼与触控操作 | ✅ 已完成 |
| **账号与邀请码注册** | 全站登录鉴权、一次性邀请码、自助改密、用户名/密码校验 | ✅ 已完成 |
| **管理员后台** | 用户搜索/启停/升降角色/重置密码/删除、邀请码生成与作废、概览统计 | ✅ 已完成 |
| **题库练习与学生模型** | 600 题 / 29 个主题的跨学科题库、主题练习、错题间隔复习、掌握度追踪、知识图谱着色、首页薄弱点诊断 | ✅ 已完成 |
| **教学逻辑引导** | 猜想-验证步骤条、SymPy 推导机检徽章、AI 追问建议、题库相似题即时判分 | ✅ 已完成 |
| **ε-δ 图元直接操作** | 拖动 ε 带实时重算 δ、拖动 δ 带亲手试探并即时判定、反例点标注 | ✅ 已完成 |
| **微分方程方向场** | 一阶 ODE 方向场、RK4 解曲线、多初值条件、预设方程 | ✅ 已完成 |
| **特征值与特征向量** | 2×2 矩阵特征值/向量、变换几何、行列式与迹、向量判定 | ✅ 已完成 |
| **假设检验** | 单样本 z/t 检验、p 值、拒绝域、置信区间可视化 | ✅ 已完成 |
| **预备知识学科** | 函数与初等函数、三角函数、指数与对数、数列四个交互实验，含反例与退化预设 | ✅ 已完成 |
| **数列极限** | 数列逐项逼近、ε 与项数联动、非法表达式与越界数值的兜底 | ✅ 已完成 |
| **定积分的应用** | 面积、旋转体体积、弧长、平均值与变力做功 | ✅ 已完成 |
| **曲率与曲率半径** | 数值二阶导、密切圆与曲率半径随点变化 | ✅ 已完成 |
| **傅里叶级数** | 傅里叶系数、谐波叠加逼近、奇偶简化与帕塞瓦尔等式 | ✅ 已完成 |
| **二阶常系数线性微分方程** | 特征根分类、齐次通解、待定系数法特解与相图 | ✅ 已完成 |
| **线性方程组与高斯消元** | 消元过程、解的判定、秩与解的结构 | ✅ 已完成 |
| **施密特正交化与谱定理** | 正交化过程、实对称矩阵的正交对角化 | ✅ 已完成 |
| **奇异值分解** | SVD 分解步骤、奇异值与主轴方向 | ✅ 已完成 |
| **相似对角化** | 特征多项式、特征向量与对角化条件 | ✅ 已完成 |
| **条件概率与贝叶斯** | 乘法公式、全概率公式、贝叶斯公式与独立性 | ✅ 已完成 |
| **协方差与相关系数** | 散点、协方差与相关系数的几何意义 | ✅ 已完成 |
| **置信区间** | 样本量对区间宽度的影响与覆盖率 | ✅ 已完成 |
| **回归与方差分析** | 最小二乘直线、残差分解、F 检验比较组间均值 | ✅ 已完成 |
| **马尔可夫链** | 状态转移图、平稳分布与极限分布 | ✅ 已完成 |
| **实验状态分享** | 实验页参数编码进 URL，复制链接即可复现同一张图 | ✅ 已完成 |
| **数学标本** | 每个模块卡上的数学对象小图，悬停时按真实数学规律动起来 | ✅ 已完成 |

## 技术栈

- **前端**：React 18 + TypeScript + Vite + Plotly.js + KaTeX + vis-network + React Three Fiber / Three.js + Zustand + react-router-dom
- **后端**：Flask + SymPy + NumPy + SciPy + Manim + Anthropic SDK（兼容端点）
- **测试**：pytest（后端）+ Playwright（前端 e2e）
- **部署**：Docker + Nginx

## 开发与测试

```bash
# 后端开发工具（ruff + pytest-cov）
cd backend && .venv/bin/python -m pip install -r requirements-dev.txt

# 后端静态检查、测试与覆盖率
.venv/bin/python -m ruff check .
.venv/bin/python -m pytest -q --cov=app --cov-report=term-missing --cov-fail-under=65

# 前端类型检查、lint（零告警阈值）与格式检查
cd frontend && npx tsc --noEmit
npm run lint
npm run format:check

# 前端纯逻辑单测（Vitest）
npm test

# 前端构建
npm run build

# CI（GitHub Actions）在 push 到 main 与 PR 时自动执行三个任务：
#   backend：ruff → pytest + 覆盖率
#   frontend：tsc → lint → format:check → Vitest → build
#   e2e：隔离测试库 + 后端 + Vite + Playwright（桌面端与移动端）
#   工作流文件：.github/workflows/ci.yml

# 桌面端与移动端端到端测试（首次需安装 Chromium）
npx playwright install chromium
npm run e2e

# E2E 全局登录态使用 demo_user / Testpass123
# 若你的环境账号不同，可用环境变量覆盖：
E2E_USERNAME=myuser E2E_PASSWORD=mypass npm run e2e
# 注意：e2e 依赖本地后端已启动且该账号已注册（见「账号与首个管理员」）

# 推荐的本地 e2e 方式：用 MATHINSIGHT_DATA_DIR 使用隔离数据目录，
# 并通过 seed_e2e.py 准备测试账号，不污染 backend/data/mathinsight.db
cd backend
tmp_dir=$(mktemp -d)
MATHINSIGHT_DATA_DIR="$tmp_dir" .venv/bin/python seed_e2e.py
MATHINSIGHT_DATA_DIR="$tmp_dir" .venv/bin/python run.py &
cd ../frontend && npm run e2e

# 仅运行移动端
npx playwright test --project=chromium-mobile
```

Vite 默认代理 `http://localhost:5000`；端口被占用时，可在其他端口启动 Flask，并通过 `VITE_API_TARGET=http://127.0.0.1:5001 npm run dev` 指定后端。

## 部署

参考 `DEPLOY.md` 与 `deploy.sh` 进行生产环境部署。部署前请确保：

1. 已配置生产环境 `.env`
2. 前端已通过 `npm run build` 构建
3. Nginx 配置已按 `nginx-mathinsight.conf` 示例调整
4. 已设置合理的容器资源限制（CPU、内存、PID 上限）

## 安全提示

- 生产环境请设置强密钥并定期轮换
- 使用 `ALLOWED_ORIGINS` 限制 CORS 来源
- 对 `/api/manim/generate` 等资源密集型接口设置限流
- 后端容器以 UID 10001 非 root 用户、单 worker 运行，并配置健康检查及 CPU/内存/PID 限制
- Manim 渲染子进程仅继承白名单环境变量；AST 检查不是完整安全沙箱，公网开放前仍需独立隔离执行环境
