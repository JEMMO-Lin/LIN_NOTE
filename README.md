# KnowFlow / 智识库

自动生长式个人知识体系工具。当前实现覆盖架构文档的 MVP、一期扩展、知识树、RAG 问答、LLM Wiki，以及可观察、可停止的 AI 内容整理流程。

## 知识组织与产品优化

### P0 首批：概览、我的资料、切库与标题（2026-12-15）

工作台拆分了概览与资料职责：概览只展示真实统计、最近添加的资料、整理中/失败/已停止提示、快捷入口、章节结构概况，并提供“查看全部”；“我的资料”承接完整资料列表、章节筛选、关键词搜索、来源/状态/排序筛选、显示已合并内容、分页和资料详情管理（含重新整理、所属章节、合并与删除等既有能力）。概览和资料页的统计与列表均来自现有只读接口，不调用模型；概览不再用列表前几条数据冒充统计。

切换知识库时，适用于当前库的页面（概览、我的资料、搜索、知识脉络、AI 问答、精选问答）保持当前页面，并同步当前库高亮、查询范围、标题、资料列表和知识树；会清除已打开的资料详情、已导入/问答状态、旧搜索结果和旧答案，并防止迟到响应写入新库。全局页面（我的空间、总结模板、数据导出、设置）点击知识库后回到概览，包括当前库和只有一个库的情况；在库内页面点击当前库则保留当前功能和筛选/输入状态。桌面顶部栏和移动顶部栏显示当前库名与准确页名，侧栏收起或移动端关闭侧栏后仍能定位（区分“知识脉络”和“AI 问答”）；保留 `Ctrl / Cmd + K` 搜索入口，侧栏仍独立滚动，知识脉络页面内不恢复重复切换按钮。

概览统计明确区分加载中、读取失败和真实零值：首次请求期间显示“读取中…”，失败显示“统计加载失败”和“重试统计”，不会把未知数据当作 `+0`；只有成功返回后才显示真实数量（包含 0）和近 7 天柱状图。

当前用词统一为“搜索”“我的资料”“AI 问答”“精选问答”。以下接口/能力尚未提供，本页不显示假数据，另列为待补依赖：最近阅读记录接口、批量处理接口、批量修改所属章节接口；概览的待整理提示由 `GET /contents?status=pending|finalizing|failed|cancelled` 的只读查询汇总得到。

### P0 第二批：侧栏切换器与术语统一（2026-12-16）

桌面侧栏从上至下为：品牌与收起、当前库切换器、固定添加资料、当前库功能（概览、我的资料、知识脉络、AI 问答、精选问答）、全局功能（我的空间、总结模板、数据导出）、底部设置与账户。品牌、切换器和固定添加资料组成吸顶头部，侧栏展开并滚动到下方时“添加资料”仍在视口内可点击，不会遮住导航或设置；在 1100×360 等矮屏滚到账户时，设置按钮和账户菜单仍完整位于视口内。搜索保留在桌面顶部栏与移动顶部栏的可见入口，并继续支持 `Ctrl / Cmd + K`；侧栏不再重复放置搜索项。窗口较矮或侧栏收起时，侧栏自身独立滚动，设置和账户仍可到达。

当前库切换器使用接口返回的真实知识库与文件夹数据：按文件夹 `position` 分组并显示“未分组”，支持按库名搜索、最近访问、限高独立滚动、新建知识库以及库的编辑/删除入口。文件夹分组与“我的空间”共享同一份状态，列表完整时新建、改名、排序和删除成功后两处立即一致，旧列表请求迟到时不会回写覆盖新结果。文件夹列表尚未完整加载时（首次读取失败，或重试请求仍挂起）仍可新建：创建成功后先保留新增项，不把单个返回对象当作完整列表；只要原列表还不完整就重新获取完整列表，旧响应不能覆盖新结果。若重新获取再次失败，新增项与降级提示、重试入口都会保留，移动选择器不会展示原始文件夹 ID，也不会自动改写库归属；重试成功后无需刷新即可在“我的空间”和侧栏同时恢复新旧分组、顺序和库归属，且不会重复创建。`/folders` 单独请求，失败时仅降级为按未分组展示并可在切换器或“我的空间”重试，不影响真实知识库与账户切换；只有 `/kb` 明确成功且返回空列表时才显示“创建你的第一个知识库”引导，`/kb` 读取失败会显示错误与重试入口。401 仍会清理会话并返回登录页。最近访问保存在本机 `localStorage` 的 `knowflow-recent-kbs:<用户 ID>` 键中，按用户隔离、去重、最多保留 5 条，并在读取时过滤已删除或不可访问的库；它只记录用户主动看到/切换到的当前库，不调用模型。桌面折叠时点击切换器会展开侧栏并打开面板；按 Escape 关闭面板并把焦点还给仍可见的切换器（桌面和移动端一致），移动端关闭侧栏时焦点回到顶部“打开侧栏”菜单按钮，选择知识库后关闭侧栏。切换器只改变当前知识库选择，保留首批切库保留页面、清除旧状态和同库语义。

术语按交接清单统一：“搜索”“我的资料”“AI 问答”“精选问答”；“资料”替代界面中的“材料”；“所属章节”“章节筛选”“资料标题”“AI 生成知识脉络”“整理新增资料”“移动知识点”“待确认的历史知识点”“章节综述”“来源资料”“搜索整个文件夹”“多个知识库”“当前章节及子章节”“来自已保存的问答”“根据资料生成”等文案同步到相关组件。仅调整前端展示与测试，不修改后端字段、接口和数据契约。

### 第三批：个人模型、文件夹与受控跨库

“设置 → 个人模型配置”支持 OpenAI、Anthropic、DeepSeek、Moonshot、Qwen 和自定义 OpenAI-compatible 服务。新增/编辑、连接测试、默认选择、密钥更换和删除相互独立；编辑时空密钥保留现有值。升级后的用户需明确选择个人配置或“部署默认”，未选择时普通整理可使用标注的本地降级，树/综述/真实试生成会提示配置错误。个人配置失败不会偷偷使用部署付费模型。导入、提纯、摘要、知识点、合并、树、综述、问答、试生成和后台任务共用用户作用域路由。

管理员先安装依赖，在 backend 目录用 `.\.venv\Scripts\python.exe -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"` 生成主密钥，**自行安全保存**到实际环境的 `USER_MODEL_MASTER_KEY`，不要提交或发送给他人。Compose 的 API 与 Celery 共用根目录 `.env`；本地开发使用 backend/.env。未配置或格式无效时禁用密钥保存，不写明文。数据库仅保存 Fernet 密文和掩码；主密钥丢失后无法恢复个人密钥，只能重新录入。此导出不包含任何模型配置/密文，不能替代数据库及主密钥备份。

主密钥轮换：停止 API/worker 并备份数据库，准备旧/新主密钥，通过环境变量 `OLD_USER_MODEL_MASTER_KEY`、`NEW_USER_MODEL_MASTER_KEY` 提供，再执行 `python scripts/rotate_model_master_key.py`。全部记录成功解密后才在同一事务提交；失败回滚。完成后将 API 和 worker 的 `USER_MODEL_MASTER_KEY` 同步替换为新值，再启动服务，最后清除临时轮换变量。恢复旧数据库备份时必须配套旧主密钥。

自定义地址保存与调用前均做 URL/DNS 校验，不跟随模型接口重定向，生产要求 HTTPS 并阻断私网。管理员需要本地模型网关时，使用 `TRUSTED_MODEL_BASE_URLS=["http://localhost:11434/v1"]` 这样的**精确地址白名单**；容器内地址需填写实际可达服务名。此白名单仅由服务端环境配置，不接受前端自行放行。

“我的空间”支持单层文件夹创建、改名、排序、删除和知识库移入/移出；删除文件夹保留所有库。自动跨库归类默认关闭，开启仅授权当前用户、同一文件夹内的库。关闭开关或移出文件夹只停止后续自动关联，不删除已确认关联。知识脉络可显式建立单次库外关联，不打开自动开关；主要位置始终在来源库。范围问答/搜索可显式选择多个库或文件夹，本次查询授权与自动归类开关独立；返回真实来源库/材料，同点去重。Wiki 按库集合、文件夹及成员快照、章节子树隔离，并显示范围类型；来源删除后旧答案失效。

共享索引固定使用部署 `EMBEDDING_PROVIDER`（留空采用部署默认厂商）、`LLM_EMBEDDING_MODEL`、`EMBEDDING_DIMENSIONS`（0 为按返回维度记录）和 `EMBEDDING_INDEX_VERSION`，不使用个人聊天密钥。向量记录和查询核对模型/地址/维度/版本 profile，不混用旧向量；不可用时标注本地文本检索。更改策略后，由管理员显式执行 `python scripts/reindex_knowledge.py --confirm-external-embedding`：先清理共享索引（含遗留孤立记录），再从有效 SQL 内容重建，期间检索可降级；可能调用外部 embedding 服务并产生费用，迁移不会自动重建。自带聊天 Key 不代表完全本地：网页解析的 Jina、部署 embedding 等仍可能访问外部服务，图片 OCR 默认使用本地 Tesseract。

迁移 `885f8642c463` 新增文件夹/个人模型配置及库版本，旧库默认未分组，原材料/知识点保持不变。先按下方备份说明备份，再执行 `alembic upgrade head`；仅需回退第三批时降至 `7c3a4d8f457b`，会删除新增配置密文和分组信息，应优先在副本验证回退。业务删除/合并提交后同步清理或刷新索引，外部索引不可用不阻断已提交业务，SQL 仍是检索和权限权威，可通过显式重建修复索引。

### 第二批：工作区、导出与模板预览

侧栏提供当前库切换器、固定添加资料、当前库功能（概览、我的资料、知识脉络、AI 问答、精选问答）、全局功能（我的空间、总结模板、数据导出）及底部设置与账户；搜索入口保留在桌面/移动顶部栏并支持 `Ctrl / Cmd + K`。侧栏独立滚动，滚轮到达边界也不会带动主页面；知识脉络与 AI 问答统一从侧栏进入，页面内不再保留重复的切换按钮，导航不触发生成。第三批已在“我的空间”和“设置”加入文件夹与个人模型。

数据导出页可选择一个或多个自有知识库，下载 JSON 或 Markdown + JSON ZIP。包内包含 schema_version、实体 ID、章节、材料、知识点、标签/别名、位置、来源、综述及库内 Wiki；原文默认不导出，历史需主动勾选。导出不含账户设置、模型凭据和登录令牌，也不提供恢复导入。旧单库接口仍兼容。后端逐库打包，ZIP 超过 4 MB 转临时文件，再以 64 KB 块下载；单库数据仍需在内存中组装，未声明无限容量或性能指标。

模板编辑页提供即时示例、字段排序和详略预览，示例不调用模型。选择自有已提纯材料并点击“使用真实材料试生成”后才调用当前所选模型，结果不覆盖材料摘要；修改字段、顺序或详略后旧结果标记过期。模型失败或缺少必填字段会报错，不把本地降级展示为真实模型成功。示例和已保存摘要复用 SummaryRenderer。

### 低并发开发检查

本轮保持 Playwright 单 worker、Next 构建单 worker。Windows 检查前可设置 `$env:NODE_OPTIONS='--max-old-space-size=1024'`、`$env:RAYON_NUM_THREADS='1'`，依次执行 lint、typecheck、测试、build，不同时启动开发服务器和生产构建。Node 堆上限不等于全系统内存上限，也不能保证消除系统级蓝屏。第二批清除旧代码前的恢复副本位于系统临时目录 `LIN_NOTE-batch2-recovery-20261127.zip`，不上传 GitHub。

### 第一批：持久化单库知识组织

- 材料标题必填；收藏章节与材料标题分离，可向同一章节追加多份材料，原文独立保存。
- 持久化主题树支持手工创建、移动、合并、删除、保护及知识点主位置/关联位置。删除章节仅重新安置关联。
- 生成树、增量整理、综述均为显式任务；查看页面不调用模型。建议可预览、接受、拒绝；支持停止、版本冲突和失败反馈。
- 重新整理精确匹配时保留知识点 ID；未匹配旧知识归档，人工关联进入待复核，不参与检索。标签支持规范名和别名。
- 问答可限定章节及子树，Wiki 区分范围，内容变化使旧回答失效。综述保留历史，来源删除后不展示失效正文。

生产主题任务使用 Celery + Redis，worker 命令为 `celery -A app.workers.celery_app worker --loglevel=info --concurrency=1`。Compose 默认并发 1，可通过 CELERY_WORKER_CONCURRENCY 调整；默认 prefork worker 进程复用事件循环，避免连续任务跨循环复用 PostgreSQL/向量客户端。本地无队列时，在 **backend/.env** 明确设置 `ORGANIZATION_TASK_BACKEND=background`；该模式随 API 进程退出而中断。`ORGANIZATION_AUTO_CLASSIFY=true` 在已有候选章节（含同文件夹候选）时为处理完成材料创建归类任务，新增章节或歧义位置仍需确认。

### 数据迁移与回退

先停止应用写入并备份。SQLite 复制实际数据库到带时间戳的新路径；PostgreSQL 在数据库容器内执行 `pg_dump -Fc -U <用户> -d <库> -f /tmp/knowflow-before-organization.dump`，再用 `docker cp <容器>:/tmp/knowflow-before-organization.dump <备份路径>` 保存。Windows PowerShell 不应以文本重定向写二进制 dump。

在 backend 目录执行 `.\.venv\Scripts\python.exe -m alembic upgrade head`。迁移 `7c3a4d8f457b` 保留原有材料及知识点，初始无主题关联，不将旧标题/category 自动转成章节，不调用模型。确认备份后可回退至 `a13b7c9d025e`；回退删除新增组织数据，保留旧业务实体。恢复应停止服务，SQLite 替换为备份副本，PostgreSQL 使用 `pg_restore` 恢复到新建数据库再切换连接；先验证副本，保留唯一备份。

`scripts/verify_organization_migration.py` 仅接受空的 `knowflow_test` PostgreSQL 库或 `.tmp-organization-verification.db` SQLite 库，验证旧数据升级、回退、重升。开发测试使用确定性模型替身，真实外部模型质量尚未验收。

## 项目结构

```text
backend/
├── app/
│   ├── api/v1/              # 认证、知识库、内容、模板、检索、合并、知识点、LLM
│   ├── core/                # 配置、数据库、认证、缓存、异常
│   ├── models/              # SQLAlchemy 领域模型
│   ├── schemas/             # Pydantic 请求与响应结构
│   ├── services/            # 应用服务和领域流程
│   ├── infrastructure/      # LLM、解析器、向量库、仓储
│   └── workers/             # FastAPI BackgroundTasks 与 Celery 任务
├── alembic/                 # SQLite / PostgreSQL 迁移
├── tests/                   # API 集成测试
├── requirements.txt
└── Dockerfile

frontend/
├── src/
│   ├── app/                 # Next.js App Router、主题和登录页
│   ├── components/          # 工作台、知识树、问答、模板、合并、设置
│   ├── services/            # FastAPI 接口客户端
│   ├── stores/              # Zustand 状态
│   ├── types/
│   └── utils/
├── package.json
└── Dockerfile

docker-compose.yml           # 完整生产编排
nginx.conf                   # 反向代理与 API 限流
prometheus.yml               # 后端指标采集
```

## 启动方式

项目支持两种启动方式。本机日常使用及内存有限时，推荐下方“方式二”：沿用 SQLite，分别启动前后端，以 background 模式执行组织任务，无需启动整套 Docker 服务。需要 PostgreSQL、持久任务队列和向量服务时使用 Docker Compose。两种方式的数据存储彼此独立，启动方式切换不会自动搬迁已有数据。

### 方式一：Docker Compose（推荐）

确保 Docker Desktop 已启动，复制根目录配置并按实际部署环境填写数据库、MinIO、JWT 和模型参数：

```powershell
cd D:\LIN_NOTE
docker desktop status
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
# 编辑根目录 .env；本机访问时将 CORS_ORIGINS 设为 ["http://localhost"]
# 保留 ORGANIZATION_TASK_BACKEND=celery，使用个人 Key 时填写固定 USER_MODEL_MASTER_KEY
docker compose up -d --build
```

首次启动会构建前后端镜像，并启动 PostgreSQL、Redis、ChromaDB、MinIO、Celery、Prometheus、Nginx 和应用服务。修改代码后需要重新构建镜像：

```powershell
docker compose up -d --build
```

查看服务状态和日志：

```powershell
docker compose ps
docker compose logs -f backend
```

启动后可访问：

- 应用入口：http://localhost
- 后端 API：http://localhost/api/v1
- 健康检查：http://localhost/health

当前生产编排只向宿主机发布 Nginx 的 80 端口。后端 8000、前端 3000、MinIO 9001 和 Prometheus 9090 属于容器内部端口；本地开发的直连地址见下文。后端文档与指标可在容器内通过 `/docs`、`/metrics` 访问。

Windows 下可用以下命令快速验证健康状态：

```powershell
Invoke-WebRequest -UseBasicParsing http://localhost/health
```

停止服务（保留数据库和其他数据卷）：

```powershell
docker compose down
```

### 方式二：本地开发启动

#### 1. 首次安装或更新后的准备

先在运行前后端的终端按 `Ctrl+C` 停止服务。下面命令按默认 SQLite 文件 `backend/knowflow.db` 备份；如果已有 `.env` 配置了其他数据库，请沿用其连接并按“数据迁移与回退”中的方法备份，不要切换数据库或覆盖原有配置。

```powershell
cd D:\LIN_NOTE\backend

if (Test-Path .\knowflow.db) {
    $backupStamp = Get-Date -Format "yyyyMMdd-HHmmss"
    Copy-Item .\knowflow.db ".\knowflow.db.pre-upgrade-$backupStamp.bak"
}

if (-not (Test-Path .\.venv\Scripts\python.exe)) { python -m venv .venv }
.\.venv\Scripts\python.exe -m pip install -r requirements.txt
if (-not (Test-Path .env)) { Copy-Item .env.example .env }
```

编辑 **backend/.env**，确认本地模式使用：

`.env.example` 是配置模板，不会自动合并到已有 `.env`。升级前创建的 backend/.env 可能缺少新增参数，需要手动补齐；两个参数在 backend/.env.example 中也有示例（任务模式位于文件前部，主密钥位于末尾）。按下方命令从 backend 目录启动时读取 backend/.env；根目录 .env.example/.env 用于 Docker Compose，修改根目录模板不会更新本地后端配置。实际密钥只放在实际 `.env` 中，不填入或提交模板。

```dotenv
ORGANIZATION_TASK_BACKEND=background
```

这一步对已有配置也需要检查：旧 `.env` 可能仍为 celery，未运行队列时会导致主题树、增量归类和综述任务入队失败。background 模式无需 Redis/Celery，但任务随 API 进程退出而中断，关闭后端前应等待任务结束。

同时确认 backend/.env 的跨域允许列表与前端地址一致。本地模板允许以下两个地址：

```dotenv
CORS_ORIGINS=["http://localhost:3000","http://localhost:3001"]
```

Next.js 在 3000 被占用时可能自动改用 3001；端口属于 origin 的一部分，3001 不会自动继承 3000 的许可。若使用其他端口或 `127.0.0.1` 打开前端，需将地址栏中的准确 origin 加入此列表，并重启后端。

若需要保存个人 API Key，且尚未设置主密钥，在 backend 目录执行一次：

```powershell
.\.venv\Scripts\python.exe -c "from cryptography.fernet import Fernet; print(Fernet.generate_key().decode())"
```

将输出填写到 backend/.env 的 `USER_MODEL_MASTER_KEY=` 后并妥善保存。**以后启动保留同一个值，不要每次重新生成**；未配置时个人密钥保存被禁用，使用部署默认聊天模型则不要求保存个人密钥。

每次更新代码和依赖后，启动 API 前执行迁移：

```powershell
.\.venv\Scripts\python.exe -m alembic upgrade head
.\.venv\Scripts\python.exe -m alembic current
```

三批更新完成后的迁移版本应为 `885f8642c463`。迁移成功后再启动服务。

前端首次安装或依赖锁文件更新后，在另一个终端执行：

```powershell
cd D:\LIN_NOTE\frontend
if (-not (Test-Path .env.local)) { Copy-Item .env.example .env.local }
npm.cmd ci
```

确认 frontend/.env.local 中 `NEXT_PUBLIC_API_URL=http://127.0.0.1:8000/api/v1`；已有依赖且锁文件未更新时，无需重复安装。本地后端绑定 IPv4 的 127.0.0.1，因此 API 地址也明确使用该地址，避免 localhost 经 IPv6 命中 Docker/WSL 的另一套同端口服务。此修改仅用于本地开发；Compose 构建仍使用 `/api/v1`。

#### 2. 日常启动：两个终端

终端一启动后端：

```powershell
cd D:\LIN_NOTE\backend
.\.venv\Scripts\python.exe -m uvicorn app.main:app --host 127.0.0.1 --port 8000
```

先不加 `--reload`，减少额外进程；需要自动重载时可自行增加。API 文档：http://127.0.0.1:8000/docs ，健康检查：http://127.0.0.1:8000/health 。

终端二启动前端：

```powershell
cd D:\LIN_NOTE\frontend
$env:NODE_OPTIONS="--max-old-space-size=1024"
$env:RAYON_NUM_THREADS="1"
npm.cmd run dev
```

访问：http://localhost:3000

若终端显示 3000 已被占用并改用 3001，访问 http://localhost:3001 ，并核对上面的 CORS 配置。

不要同时运行 `dev`、生产 `build` 和浏览器测试。上述堆限制与单 worker 配置用于降低资源占用，不代表系统总内存限制。

已有 `backend/start.ps1` 仍可用于自动安装依赖、创建缺失配置、迁移和启动，但需先检查 `.env`；脚本不会自动为旧 `.env` 切换任务模式或生成加密主密钥，并默认以 `--reload` 启动。需要较低进程占用时使用上方手动命令。

#### 3. 登录后选择模型来源

进入 **设置 → 个人模型配置**，新增个人配置、填写模型及密钥并设为默认；或者明确选择“部署默认模型”，使用 backend/.env 中配置的聊天服务。建议先测试连接。

**配置 `.env` 中的部署模型不等于已经为账号选择模型来源。** 未选择时，普通内容整理可能使用标注的本地降级，而主题树生成、综述和模板真实试生成会提示模型配置错误。修改 backend/.env 后需重启后端；修改前端 API 地址后需重启前端。

未启动 ChromaDB 或部署 embedding 不可用时，检索使用标注的本地文本匹配，仍可提供知识作为问答上下文。生产持久队列与向量索引请使用完整服务配置。图片 OCR 另需本机安装 Tesseract；Docker 镜像已包含英文和简体中文语言包。

#### 4. 前端提示“暂时连接不到服务”时

先访问本地后端 http://127.0.0.1:8000/health ，应返回 `status: ok`；然后核对前端实际 origin 是否包含在 backend/.env 的 CORS_ORIGINS 中。健康检查能访问但浏览器请求失败，仍可能是跨域许可不匹配。

若同时运行 Docker 与本地服务，localhost:8000 可能走 IPv6 到 Docker 后端，而 127.0.0.1:8000 才是本地 Python 后端。检查 frontend/.env.local 指向 `http://127.0.0.1:8000/api/v1`，修改配置后重启相应服务并刷新页面。不要仅凭另一个同端口服务的健康检查判断本地服务正常。

## 账号与私有部署密码恢复

登录页的“忘记密码？”提供管理员找回说明。用户向部署管理员提供注册邮箱，管理员核实身份后在后端环境执行重置；此流程无需邮件服务。

本地部署（从项目根目录进入后端）：

```powershell
cd backend
.\.venv\Scripts\python.exe -m app.cli reset-password --email user@example.com
```

Docker Compose 部署（在项目根目录执行）：

```powershell
docker compose exec backend python -m app.cli reset-password --email user@example.com
```

命令会隐藏输入新密码并要求再次确认，密码不会作为命令行参数出现。密码至少 6 个字符，UTF-8 编码不超过 72 字节。重置成功后，该账号旧登录会话立即失效。用户登录后可在“设置 → 修改密码”自行修改；修改密码也会使旧会话失效并要求重新登录。

从旧版本升级时，先备份数据库，再执行数据库迁移并重启后端：

```powershell
cd backend
.\.venv\Scripts\python.exe -m alembic -c alembic.ini upgrade head
```

新增迁移 `a13b7c9d025e` 为账号补充会话版本字段，保留原有用户和密码。Docker Compose 后端启动时会自动执行迁移，更新镜像后运行 `docker compose up -d --build` 即可。

## 浏览器辅助导入

小红书等平台会对服务端匿名读取施加登录、动态签名和风控限制。KnowFlow 提供一个不上传登录 Cookie 的浏览器采集助手：

1. 登录 KnowFlow，点击“收进一条新内容”；
2. 选择“浏览器采集”；
3. 将“保存到 KnowFlow”按钮拖到浏览器书签栏；
4. 在已经登录且内容加载完成的网页中点击该书签；
5. 在新打开的采集页检查正文、图片数量和字幕状态，选择知识库后确认导入。

采集数据通过 URL `#fragment` 带回 KnowFlow，片段不会发送到网页服务器或写入访问日志；保存接口仍要求有效的 KnowFlow 登录令牌。

- 普通文章：采集标题、描述、结构化正文和当前选中文本；
- 多图笔记：优先读取页面内嵌的完整图片列表，最多对 10 张图片执行 OCR，并合并为一条内容；
- 视频笔记：采集标题、发布文案、封面和网页已经提供的字幕轨；
- 视频页面没有字幕时，不会把音轨误标为已转写。当前版本暂不包含视频语音识别，导入前会明确提示。

书签脚本只在用户主动点击时运行，不读取或上传平台 Cookie。若图片 CDN 地址过期或限制服务器下载，网页正文仍可导入，相应图片会记录为 OCR 失败。

本地启动后端时，`backend\.venv` 如果来自其他 Python 安装位置，建议删除后重新执行 `.\start.ps1`，脚本会自动重建虚拟环境并安装依赖。

## 校验

后端：

```powershell
cd backend
.\.venv\Scripts\python.exe -m pytest -q
.\.venv\Scripts\python.exe -m compileall -q app
```

前端：

```powershell
cd frontend
npm run lint
npm run typecheck
npm run build
npm run test:e2e
```

浏览器回归使用 Playwright，在 3100 端口启动测试前端，并模拟 API 响应；不需要运行真实后端，也不会修改实际用户数据。Windows 默认使用已安装的 Microsoft Edge；其他平台先执行 `npx playwright install chromium`。可通过 `PLAYWRIGHT_CHANNEL` 指定其他已安装的浏览器通道。运行测试前停止占用同一前端构建目录的本地开发服务。

当前验证（2026-11-25）：后端 `31 passed`；浏览器回归 `8 passed`，覆盖桌面与移动侧栏、超过 50 条内容的分页/筛选、Wiki 管理、模型测试/资料同步、密码恢复说明、修改密码和会话失效。前端 lint、类型检查、生产构建及后端编译检查均通过。

## AI 整理流程

文本、链接/视频页面和图片 OCR 内容都会先经过统一的语义提纯，再生成摘要、知识点和检索索引：

```text
原始材料（永久保留，用于溯源）
  → 语义提纯（只保留与主题有关、可独立理解、可复用的知识）
  → 摘要与知识点切片
  → 关键词/向量检索索引
```

提纯不仅过滤广告，还会排除与主体知识无关的导航、按钮、评论互动、联系方式、版权模板、重复内容、OCR 乱码及其他页面噪声。LLM 不可用时会使用本地规则降级，但语义判断能力弱于可用模型。

内容处理状态如下：

| 状态 | 含义 | 前端表现 |
| --- | --- | --- |
| `pending` | 后台正在提纯、摘要或切片 | 显示整理进度，并允许停止 |
| `finalizing` | 新结果正在进行原子写入 | 显示“正在写入”，此时不再允许停止 |
| `processed` | 整理和结构化写入完成 | 刷新提纯正文、摘要与知识点 |
| `failed` | 任务失败，后端保留内部错误信息 | 显示失败和重试入口 |
| `cancelled` | 用户主动停止 | 保留原有结果，可重新整理 |

在内容详情点击“重新整理”前，界面会说明现有 AI 摘要和自动生成知识点将被替换，原始内容不变。整理中可以点击“停止整理”：同一后端进程会尝试立即取消正在等待的模型协程；跨进程或模型供应商暂不支持立即断开时，任务会在下一个检查点停止。无论哪种情况，已取消任务的未完成结果都不会写入，也不能覆盖之后启动的新任务。

修改原文后会自动启动新的整理任务；整理进行中需先停止任务再修改原文。合并保留各条内容原文，更新目标的提纯正文与摘要；合并后的内容再次整理时会读取关联来源的原文。整理中的内容需完成或停止任务后再合并。

删除合并结果时，其直接来源会恢复为独立内容，并删除与该结果关联的合并记录；删除整个知识库则清理其全部内容、知识点、Wiki 和合并记录。

所有导入入口和重新整理都会应用当前用户的默认总结模板；显式选择的模板和详略设置优先。模板创建和编辑都检查字段名重复。

相关接口：

- `POST /api/v1/contents/{content_id}/process`：启动重新整理；
- `POST /api/v1/contents/{content_id}/process/cancel`：停止当前整理；
- `GET /api/v1/contents/{content_id}`：读取状态，前端整理期间每 1.5 秒轮询。

内容导入和页面内重新整理当前由 FastAPI `BackgroundTasks` 执行；仓库同时保留 Celery 任务实现，供独立工作进程和后续队列化演进使用。

## LLM Wiki 问答流程

```text
用户提问
  → 按用户与知识库范围查找已发布 Wiki 条目
  → 未命中时对提纯后的知识切片执行混合 RAG 检索
  → LLM 根据检索上下文回答并返回引用
  → 同一规范化问题达到阈值后自动发布到 Wiki
  → 后续同问题直接返回 Wiki 答案
```

默认发布阈值为第 5 次提问，可通过 `LLM_WIKI_PUBLISH_THRESHOLD` 调整；可通过 `LLM_WIKI_ENABLED` 总体启停。匹配采用规范化后的精确问题哈希，不会把语义不同的问题错误合并。Wiki 条目保留答案、引用来源、提问次数和发布时间，并支持列表、编辑、发布状态调整与删除。

在侧栏“知识 Wiki”中可查看当前或全部知识库的候选及已发布条目，编辑问题与答案、发布/取消发布、查看来源或删除。同一范围内不能将条目改为已经存在的问题。

## 工作台交互

- 桌面侧栏可折叠与展开，并记住折叠偏好；移动端展开时始终显示完整菜单，可点击关闭按钮、遮罩或按 Escape 关闭。
- 内容列表通过后端分页，支持关键词、来源、整理状态、时间/标题排序及已合并内容查看，不受前 50 条限制。
- 内容导入、编辑、删除、整理及合并后刷新列表和统计。近 7 天增长由后端按 UTC 自然日统计全部有效内容，不受当前页和筛选条件影响。
- 设置中的模型连接状态以实际测试结果显示；默认厂商未配置时会显示当前回退厂商。模型密钥仍由后端环境配置。
- 保存昵称和头像后同步更新侧栏；合并历史可展开查看全部记录。

## 主要功能

- 知识库 CRUD、统计、Markdown / JSON 导出
- 文本、链接/视频页面、图片 OCR、已登录浏览器辅助导入
- 全来源 AI 提纯：按主体知识相关性过滤推广、页面组件、互动引导、OCR 乱码等非知识噪声
- 基于提纯正文的 AI 摘要、知识切片、详略风格和自定义字段模板
- 重新整理确认、实时轮询、成功/失败反馈、主动停止和安全重试
- 内容与知识点编辑
- 关键词、向量和混合检索
- 相似检测、合并预览、合并历史
- 知识树与知识问答
- LLM Wiki 优先命中、RAG 回退和高频问题自动沉淀
- 用户资料和模型连接状态
- 管理员密码重置、用户修改密码与旧会话失效
- Wiki 可视化管理、完整分页筛选及响应式侧栏
- 本地降级、后台任务、监控和完整容器编排

详细完成状态见 [IMPLEMENTATION_STATUS.md](IMPLEMENTATION_STATUS.md)。

> 从旧版本升级后，历史内容不会再以未经提纯的原文参与检索。请在内容详情中点击“重新整理”，生成提纯正文和新的知识切片；新导入内容会自动执行该流程。
