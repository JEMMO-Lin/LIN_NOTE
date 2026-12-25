# KnowFlow 实现状态

更新日期：2026-12-25

## 第五批第三步：增量归类与重复建议（2026-12-25）
- 状态：在分支 `codex/knowflow-incremental-classify`（基线 `27f96c954bd549a9f6721776c72257b6e4f654b7`，与 `origin/codex/knowflow-wiki-scope` 一致）实施完成，待 LN_GPT统筹 独立验收；按约定未暂存、未提交、未推送、未部署，不操作用户服务、真实数据或外部模型。仅改关联后端服务、必要前端界面、测试与文档：`backend/app/services/organization_job_service.py`、`backend/app/workers/organization_dispatch.py`、新增 `backend/tests/test_incremental_classification.py`、`backend/tests/test_cross_library.py`、`frontend/src/components/topic-tree-panel.tsx`、`frontend/src/services/api.ts`、`frontend/src/app/globals.css`、`frontend/tests/workspace.spec.ts`、`README.md`、`IMPLEMENTATION_STATUS.md`；无数据库结构变更或迁移，不改自动发布/拒绝策略、人工保护、跨库权限或版本冲突。保护 `.env.example`、`frontend/next-env.d.ts`、`lin_note内容修改补充.md` 及其他用户改动未动。
- 实施前简述：已向统筹发送任务身份、重试与并发处理简述（`msg_50b1083468d4`）：以 `scope.dedup_key` 记录结构任务实际输入/范围/版本摘要；同身份复用在途任务或未处理建议，失败/停止/拒绝/已应用不复用；同库创建通过知识库行级同值更新写锁串行化并保留唯一请求键兜底；旧任务无新字段仍可执行与处理。
- 增量归类范围：`load_scoped_point_inputs` 统一计算任务实际输入（有效、未归档、资料未合并且已提纯的知识点，按 ID 稳定排序），自动归类强制要求 `content_id` 且在创建时校验触发资料存在、归属当前库、未合并、有有效知识点；执行时再次校验触发资料仍存在活跃且属于当前库/有有效点，否则不调用模型直接失败，不回退全库。自动归类提示词仍使用同一文件夹合法候选章节，跨库关联权限与所有原候选节点保留；无 `content_id` 的手动全库整理与综述范围保持，带 `content_id` 的手动结构任务同样只处理该资料；人工保护、版本冲突与自动应用条件未改。
- 任务身份与复用/重试：结构任务（`classify`/`generate`）在原有 `request_key` 幂等校验之后，计算 `scope.dedup_key`（kind、KB、topic/content、automatic、知识库/目标库/文件夹/来源成员版本、模型来源及实际知识点快照的 SHA-256），并在同一知识库内查找同身份任务：命中 `pending/running/finalizing` 或 `succeeded` 含 proposal 且未 `applied/rejected` 的未处理建议时复用并返回 `created=false`，不插入新任务、不派发、自动流程返回 `None` 不调用模型；不同资料、变更后的正文/知识点版本、范围或版本产生不同摘要，不误合并；失败、取消、拒绝、已应用任务不复用，显式重试创建新任务。旧式无 `dedup_key` 的在途任务在 kind/范围/版本/模型来源一致时仍可复用；旧式已成功建议因旧自动任务可能使用过宽输入而不追溯自动复用，但保持可读、可取消、可接受/拒绝并可被同一 `request_key` 幂等取回。
- 并发：`OrganizationJobService.create` 及自动 `prepare_classification` 在 fresh 事务中先对 `knowledge_bases` 行做同值更新（`tree_version=tree_version, updated_at=updated_at`，不改变值）取得 SQLite 写锁/PostgreSQL 行锁，再读取版本、现存任务并插入；锁只覆盖创建事务，不额外改变树版本或触发问答/综述失效，路由/自动流程先提交事务再派发，不跨模型调用持锁；保留 `(kb_id, request_key)` 唯一约束并用 savepoint + IntegrityError 回读兜底。并发同身份创建只产生 1 条任务、1 次 created/派发；不同资料并发各自保留任务。自动派发改用独立 `content-{id}-{uuid}` 请求键，依赖身份摘要复用，失败后重新触发可生成新任务；`prepare_classification` 捕获无章节/无有效点等 `ValidationError` 返回 `None`，不将资料处理误标失败。`scope.dedup_key` 只保存摘要结果，`scope` 不写明文知识点快照或密钥。
- 复核补强（统筹反馈 `msg_a2715a2ce2ac`：锁范围、摘要不存明文、复用跳过派发、并发独立会话与同库两份资料版本变化不绕过校验）：在并发自动准备测试中让独立会话分别执行 `prepare_classification`→提交→仅对 `created` 返回值调用 `dispatch_classification`，断言只产生 1 条任务、实际派发 1 次、执行后单批模型调用 1 次；新增同库两份不同资料测试，分别创建自动任务后第一份自动应用提升树版本，第二份执行时在调用模型前因版本冲突失败（状态保持 failed 可见、无 proposal、不绕过校验），在新版本下主动重试后两份知识点均成功保留；断言任务创建前后树版本不变、`scope` 不含明文点标题/正文；并发创建测试保持独立会话不同请求键下同输入仅一条任务、不同资料各自任务。
- 单份资料重试返修（用户恢复后接续，参考 `kf-incremental-review/report.md` 阻断）：`TopicTreePanel` 对 `kind=classify`、status `failed/cancelled` 且 `scope.content_id` 属于当前库的失败任务提供“仅重试这份资料”入口，先经 `contentApi.detail` 核对目标标题/归属当前库/active 未合并/已处理，仅点击后调用 `topicApi.start` 提交 `kind=classify`、`content_id`、当前 `tree.version`、新 `request_key`（不发送 `automatic`）；目标无效时按钮禁用，缺失目标时不显示单份入口并说明不会回退全库；`useLayoutEffect` 维护当前库引用，目标详情/POST 响应均带库与操作序号校验，切换库后迟到响应丢弃。409 冲突在面板内显示“版本冲突/未自动重试”，刷新树后等待用户再次显式点击，不自动重放；快速重复点击用同步 ref 拦截。全库手动按钮保留原可访问名称并可见标注“（全库）”与范围 title。后端 `OrganizationJobService.create` 对所有带 `content_id` 的结构任务（含手动单份重试）统一校验资料存在、归属当前库、`merge_status=active` 且存在有效知识点（`load_scoped_point_inputs` 排除空字符串 `distilled_text`），否则 422 且不创建/不派发/不调用模型；API 仍硬编码 `automatic=False`，客户端附加 `automatic:true` 无效，手动重试结果 `scope.automatic=false` 需预览接受；无数据库迁移，去重/人工保护/自动应用条件不变。
- 返修前失败回归：隔离 SQLite 真实路由运行新增后端测试，修前因已合并内容被接受为 200 而失败（`before-fix-backend.log`）；隔离 Edge 前端运行新增浏览器测试，修前缺少“仅重试这份资料”与无效目标提示而失败（`before-fix-frontend.log`、`before-fix-frontend-2.log`）。
- 验证（隔离临时 SQLite + 真实服务/路由 + 模拟模型）：先补充测试后修复/实现，返修后定向 `pytest tests/test_incremental_classification.py tests/test_organization_jobs.py tests/test_cross_library.py -q --basetemp=<临时目录>` -> `21 passed, 1 warning in 39.21s`（`backend-targeted.log`；新增手动单资料目标校验/客户端自动字段忽略及 A 已归类 B 失败后手动重试 B 两项）；全量 `pytest -q` -> `99 passed, 1 warning in 174.51s`（`backend-full.log`）。先前步骤原有 8 项覆盖保持。新增 8 项覆盖：自动归类只发送触发资料有效点（归档点/其他资料不进入）、保留跨库候选章节且不自动应用待确认，创建前后树版本不变且 `scope` 无明文快照；重复自动触发复用在途任务和未处理建议不重复派发/模型调用，不同资料各自任务且仅含自身点，修改正文后身份变化不复用旧建议；触发资料删除、点删除、无有效点、自动缺少触发范围均不创建/失败且零模型调用、不退回全库；手动全库/按资料范围、重复请求去重、取消/失败/拒绝后主动重试、未处理建议复用与旧版本 409；独立会话并发创建同身份只一条任务、不同资料各自保留且模型各调用一次；独立会话并发自动准备只创建、派发一次并单批模型调用一次；同库两份资料第一份版本变化后第二份可见失败需按新版本重试，两份最终均处理保留；旧式无 `dedup_key` 任务复用/执行按触发资料过滤、自动应用与同请求键兼容。既有自动跨库开关测试同步传入触发资料 `content_id` 并保持原断言。
- 前端/构建（含单份重试返修）：`frontend/tests/workspace.spec.ts` 新增 3 项浏览器回归（失败 classify 任务单份重试入口/明确目标/载荷 `content_id` 且无 `automatic`/快速双点仅一次 POST/预览；缺失目标禁用、409 冲突可见不自动重放、刷新后显式再次点击使用最新版本；切库迟到详情与 POST 响应丢弃不回退全库）并保留此前自动归类入口复用预览回归。隔离临时前端副本（Next dev 3297，API 指向未启动 3298，Edge 单 worker，模拟 API）串行定向 11 项 -> `11 passed (20.0s)`（`frontend-targeted.log`；另 `frontend-late-switch.log` 单项通过）；`tsc --noEmit --incremental false`、`eslint .` 通过；隔离副本移除 `.next` 后 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`，生成 `/`、`/_not-found`、`/capture`、`/login`）。
- 真实网络端到端（隔离 SQLite + 真实 FastAPI 3598 + 进程内模拟模型 + Edge 单 worker → Next 3597，临时 `server.py`/`seed_ab.py`/`incremental-retry-real.spec.ts` 保存在证据 `network/`）：种子构造 A 自动归类已应用（树版本 2、placement A）、B 自动任务因版本冲突在模型前失败（模型调用仅 1 次且仅含 A_MARKER）；真实页面登录进入知识脉络显示失败 B 与“目标资料：「B_MARKER」”，先通过 API 制造树版本 3 使页面版本过期，点击“仅重试这份资料”得到真实 409、面板显示“版本冲突/未自动重试”，500ms 内无自动重放且模型调用仍为 1；随后快速双点只发出 1 次成功 POST（`kind=classify, expected_version=3, content_id=B, topic_id=null`，无 `automatic` 字段），`scope.automatic=false/applied=false`，模型第 2 次调用仅收到 B 知识点（`B_MARKER`，不含 A）；预览显示 `manual-retry-b` 建议，用户点击“接受建议”后真实树版本 4、placements 同时包含 A/B，A placement 与基线完全一致，B 正确归类。`network-real.log` 1 passed（23.1s），结构化证据 `network-result.json`、截图 `incremental-retry-{failed,conflict,preview,accepted}.png`。
- 证据：`C:/Users/yh/AppData/Local/Temp/opencode/knowflow-incremental-retry-evidence/`：`before-fix-backend.log`、`before-fix-frontend.log`、`before-fix-frontend-2.log`、`after-fix-backend-focused.log`、`after-fix-frontend-focused.log`、`backend-targeted.log`、`backend-full.log`、`frontend-targeted.log`、`frontend-late-switch.log`、`network-real.log`、`network-result.json`、`next-build.log`、`incremental-single-retry-preview.png`、`incremental-retry-failed.png`、`incremental-retry-conflict.png`、`incremental-retry-preview.png`、`incremental-retry-accepted.png`、`network/`（临时 FastAPI/seed/模拟模型/Playwright 配置与脚本、`prompts.jsonl`、服务器日志）、`worker-report-incremental-retry.md`；此前步骤证据仍在 `knowflow-incremental-evidence/`。临时工作副本将在报告后清理，最终确认 3297/3597/3598 无监听。
- 未验/限制：后端为真实 FastAPI 服务/路由 + 隔离临时 SQLite + 本地模拟模型，真实网络端到端亦使用进程内模型 stub；未调用真实外部模型、未连接真实用户数据/服务，未验收实体手机或其他浏览器；无数据库迁移，旧任务通过 scope JSON 兼容但旧已成功建议不追溯加入去重；并发验证为单进程 SQLite 多个独立会话及真实网络单 worker（非多实例 PostgreSQL/Celery 压测）；单份按钮仅针对带 `content_id` 的失败/已停止 classify 任务，无来源资料的任务只显示全库手动说明；未改自动发布/拒绝策略、人工保护或跨库权限。未暂存、提交、推送或部署。

## 第六批：问答失效范围与旧数据兼容（2026-12-25）
- 状态：在分支 `codex/knowflow-wiki-scope`（基线 `3c4efd2707d11017d2f9a256b3e481d14359edb3`，与 `origin/codex/knowflow-chapter-actions` 一致）实施完成，待 LN_GPT统筹 独立验收；按约定未暂存、未提交、未推送、未部署，不操作用户服务、真实数据或外部模型。仅改相关后端服务/测试、必要前端展示/测试与文档：新增 `backend/app/services/wiki_invalidation_service.py`、`backend/tests/test_wiki_scope_invalidation.py`；修改 `backend/app/api/v1/wiki.py`、`backend/app/services/wiki_service.py`、`point_reconciliation_service.py`、`knowledge_service.py`、`content_service.py`、`merge_service.py`、`topic_service.py`、`folder_service.py`、`knowledge_base_service.py`、`organization_job_service.py`、`export_service.py`、`backend/tests/test_note_export.py`、`backend/tests/test_feature_completion.py`、`frontend/src/components/wiki-view.tsx`、`knowledge-view.tsx`、`query-scope-picker.tsx`、`export-view.tsx`、`frontend/src/app/globals.css`、`frontend/tests/workspace.spec.ts`、`README.md`、`IMPLEMENTATION_STATUS.md`。保护 `.env.example`、`frontend/next-env.d.ts`、`lin_note内容修改补充.md` 及既有用户改动未动；无数据库结构变更、迁移、历史表或存量批量改写，无后端接口/数据契约改动。
- 开工前复现与回报：在隔离临时 SQLite + 真实 FastAPI 路由复现同账号库A/库B各一条已发布问答，仅在库A新建章节后库B条目也被清空答案/来源并取消发布；重新置为有效后仅在库B编辑知识点，库A条目同样被清空（证据 `repro-before.log`）。根因是 `TopicService.claim_version`、`PointReconciliationService.touch` 与 `FolderService.invalidate` 按账号全量清空 `WikiEntry`，未按来源或范围命中。实施前已向统筹回报影响范围判定与旧数据兼容方案（`msg_fe3abc434e9f`），随后按该最小方案实施。
- 精确失效规则：新增 `WikiInvalidationService`。来源变化（知识点编辑/删除/归档、原文编辑/重提纯/合并/删除、标题等资料字段修改、知识点位置移除或归属变化）仅作废 `sources` 引用受影响 `point_id/content_id` 的条目，以及所选资料范围包含受影响资料的条目；章节移动/合并/删除、知识点放置/移除、组织任务发布后仅对受影响库的章节范围条目按当前章节子树与来源重新校验，来源仍在范围内则保留；文件夹成员变化（库移入/移出、带文件夹创建库、删除文件夹）仅使原/新文件夹范围的条目失效，改名/排序/自动归类开关不失效；删除知识库时先捕获受影响来源/资料引用，删除并 flush 后再按变更后状态清理引用该库来源或共享其范围快照的存活条目，全局/多库/文件夹范围中仅引用其他库的条目保留；文件夹删除同样在成员改为未分组并 flush 后处理原文件夹范围条目。章节/知识点范围复核均在变更并 flush 后执行，使用最新树、链接与放置状态。空来源、畸形来源或范围无法验证的旧条目不会仅因同账号或相关变更被整批清理，而是保留存储并在列表/复用/导出中按无法验证处理（禁止复用、禁止发布、导出脱敏）；仅清理能够确定受影响的条目。`claim_version` 仍递增结构版本并标记综述过期，不再清空问答；`touch` 仅维护版本/综述，不再清空问答。
- 复用安全与旧数据兼容：`WikiService` 增加与前端一致的范围解析/存在性校验；复用命中要求已发布、答案非空、范围快照仍合法且来源非空、有效、属于当前用户且仍在当前范围（章节子树、文件夹当前成员快照一致、所选资料当前有效、库仍归属）；`is_entry_valid` 对空来源与畸形来源一律返回无效，`list_entries` 对无法校验的旧条目返回只读失效视图（不写库），保留问题/计次；`lookup_for_answer` 对失效/无法验证条目不命中、不计数，模型降级不保存/不覆盖/不计数，下一次真实模型成功回答更新原行、递增次数并按现有阈值重新发布。失效项不可直接重新发布：`update_entry` 对已失效条目禁止写入答案/重新发布，对来源或范围无法验证的条目禁止发布（422）；前端同时禁用失效卡片的编辑与发布，只保留再次提问/删除。仍保留现有字段表示（answer 置空、sources 置空、取消发布），不迁移；已失效旧条目继续可读并显示“已失效”。现有单库条目在所属知识库删除时仍由既有 `kb_id` 外键级联删除（本批不改 schema/迁移，作为已知限制）。
- 界面：精选问答页区分候选/已发布/已失效，存在失效条目时计数显示 `候选 X · 已发布 Y · 已失效 Z`，无失效时保持原计数文案；失效卡片显示“已失效”标签与“旧答案已失效”警告，保留问题、范围与提问次数，编辑与发布均禁用，仅提供“再次提问”预填问题与可解析范围且不自动提交。AI 问答复用失效目标的章节/文件夹/多知识库条目时明确显示目标已失效并阻止提交，不会回退扩大为当前知识库范围，只有用户显式点击“改用当前知识库范围”后才切换；`QueryScopePicker` 通过回调上报文件夹列表状态供该保护使用。AI 问答对新模型回答显示“本次回答”，并保留“已保存为候选”“已发布到精选问答”“来自已保存的问答/已复用已发布答案”等提示；数据导出文案补充已失效与无法校验问答不导出。
- 导出安全：`ExportService.library` 只读校验每条问答（空/畸形来源与范围不匹配均无效）；失效或无法验证的条目仅保留无答案/无来源/未发布的壳（不从数据库改写）。完整笔记只纳入已发布、有有效答案且在导出章节范围内的条目；结构化 JSON 与旧版 Markdown 不输出过期/无法验证的答案或来源，仍保持旧格式与旧范围规则。
- 验收阻断返修（独立验收 `kf-wiki-accept/report.md` P1/P2）：根因是 `WikiService.get_entry` 返回原始 ORM，`GET /api/v1/wiki/{id}` 与 PATCH 响应未经 `masked_entry`，导致空/畸形来源旧条目泄露旧答案/发布状态，且畸形 `sources` 在 `WikiEntryOut` 校验时缺字段返回 500；`update_entry` 仅拦截写答案/发布，未拦截失效项仅改问题。现统一以 `WikiService.is_entry_valid`（要求答案非空、范围合法、来源非空有效）为准：新增 `public_entry` 供列表/详情共用的只读安全壳映射，`GET /wiki`、`GET /wiki/{id}` 与 PATCH 成功响应全部经该统一校验；畸形/空来源条目 GET 返回 200 安全壳且不写库；`update_entry` 在任何字段写入前统一校验，所有失效/无法验证条目 PATCH（含仅改问题/空变化）明确返回 422 且响应无旧内容、数据库不变；本人删除、跨账号 403、正常有效条目编辑/发布与冲突校验保持。新增回归 `test_unverifiable_entries_public_views_mask_and_all_patches_are_blocked`：修前隔离 SQLite 真实路由失败（`accept-before-fix.log`，GET 详情返回 `SECRET_empty_answer`），修后通过（`accept-after-fix.log`）；本轮按要求串行定向 `pytest tests/test_wiki_scope_invalidation.py tests/test_note_export.py tests/test_feature_completion.py tests/test_cross_library.py tests/test_scoped_retrieval.py -q --basetemp=<临时目录>` -> `38 passed, 1 warning in 83.44s`（`accept-targeted.log`），未重跑无关全量或前端构建。
- 返修（统筹反馈 `msg_d0e044813983`：仅清理确定受影响、异常旧来源不整批清空、无法验证禁止复用/导出、范围复核使用变更后状态、失效项不可直接发布、目标失效再次提问不扩大）：调整 `WikiInvalidationService` 不再清理无法验证的空/畸形来源（保留存储）；知识库/文件夹删除改为变更并 flush 后复核；`is_entry_valid` 对空来源一律无效；`WikiService.update_entry` 禁止编辑/重新发布失效条目及发布不可验证条目；前端禁用失效条目编辑/发布，并为文件夹/多知识库失效目标增加与章节一致的阻止提交与显式切换保护；测试补充同库改正文不误清异常来源、失效条目 PATCH 拒绝、无法验证答案列表/复用/完整笔记/旧格式导出脱敏等。
- 后端验证：隔离临时后端副本 + 临时 SQLite，返修定向 `pytest tests/test_wiki_scope_invalidation.py tests/test_note_export.py tests/test_feature_completion.py tests/test_cross_library.py tests/test_scoped_retrieval.py -q --basetemp=<临时目录>` -> `37 passed, 1 warning in 81.81s`（`backend-rereview-targeted.log`）；全量 `pytest -q` -> `88 passed, 1 warning in 121.23s`（`backend-full.log`，含新增 `test_wiki_scope_invalidation.py` 8 项与既有导出/范围/跨库/账户回归）。新增覆盖：跨账号、不同库、同库无关章节、章节新建/改名不误清；知识点 ID 不变仅改正文、知识点编辑/删除、原文修改、资料删除/改标题/收藏章节移动、内容合并后仅相关条目失效并保留问题/计次/发布状态；章节移出/删除/合并、知识点移出章节仅使不再满足范围的条目失效；文件夹成员移入/移出/带文件夹建库/改名/删除边界；知识库删除后全局/多库/存活条目行为；合法已发布命中递增计次、失效后降级不保存不计数、再次真实回答递增并按阈值重新发布；旧失效条目可读、旧范围兼容、所选资料范围删除失效；空/畸形来源保留但列表/复用/发布/完整笔记/JSON/旧 Markdown 均禁止或脱敏，同库改正文不整批清理，失效项 PATCH 直接重新发布返回 422；导出完整笔记/JSON/旧 Markdown/章节范围不含过期或无法验证答案且不影响有效条目。既有 `test_note_export.py` 夹具改为有效提纯/范围内来源并新增越界/无法校验问答不导出断言；`test_feature_completion.py` 管理用例覆盖失效项直接发布拒绝。
- 前端验证：隔离临时前端副本（复制 `node_modules`，Next dev 3297，API 指向未启动 3298，Edge 单 worker，模拟 API）返修定向 4 项 -> `4 passed (20.2s)`（`frontend-rereview-targeted.log`），串行定向 15 项 -> `15 passed (53.4s)`（`frontend-targeted.log`，含新增 2 项与既有 wiki/ask/延迟响应/范围快照/导出回归）；新增/更新测试覆盖失效计数（无失效保留原文案）、失效标签/警告/计次/禁用编辑与发布、范围筛选后计数 `候选 0 · 已发布 0 · 已失效 1`、点击“再次提问”仅预填且零自动请求、显式提交后请求参数与“本次回答/已发布/候选”提示、候选再次提问不自动请求；失效章节目标与失效文件夹目标再次提问时显示目标已失效并阻止提交，零请求且不回退当前知识库，只有显式点击“改用当前知识库范围”后才使用 `{kb_id}` 提交；证据截图 `wiki-invalidated-desktop.png`。`tsc --noEmit --incremental false`、`eslint .` 通过；隔离副本移除 `.next` 后 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`，静态生成 `/`、`/_not-found`、`/capture`、`/login`）。
- 证据：`C:/Users/yh/AppData/Local/Temp/opencode/knowflow-wiki-scope-evidence/`：`repro-before.log`、`backend-new.log`、`backend-suite1.log`、`backend-rereview-targeted.log`、`backend-full.log`、`frontend-new.log`、`frontend-rereview-targeted.log`、`frontend-targeted.log`、`next-build.log`、`wiki-invalidated-desktop.png`、`frontend-dev-out.log`、`worker-report-wiki-scope.md`；临时后端/前端副本 `knowflow-wiki-work-backend`、`knowflow-wiki-frontend` 将在报告后清理。截图基于隔离环境模拟 API/模拟账户。
- 未验/限制：后端测试为真实 FastAPI 应用 + 隔离临时 SQLite 的 API 回归，前端为模拟 API + 真实 DOM；未执行真实浏览器→真实 API 联合端到端，未连接真实用户数据/真实外部模型，未验收实体手机或其他浏览器；未做数据库迁移或存量批量改写；单库条目随所属知识库删除的既有外键级联行为未改（跨库/全局/多库/文件夹等存活条目保留问题/计次并失效）；未暂存、提交、推送或部署。

## 第五批第一步：章节资料与提问入口（2026-12-25）
- 状态：在分支 `codex/knowflow-chapter-actions`（基线 `ef5d3d33ad573111781240e1fa35a43d80f33e09`，与 `origin/codex/knowflow-template-library` 一致）实施完成，待 LN_GPT统筹 独立验收；按约定未暂存、未提交、未推送、未部署，不操作真实数据、用户服务或外部模型。仅改相关前端、测试和文档：`frontend/src/components/topic-tree-panel.tsx`、`frontend/src/components/knowledge-view.tsx`、`frontend/src/components/import-drawer.tsx`、`frontend/src/components/workspace.tsx`、`frontend/src/app/globals.css`、`frontend/tests/workspace.spec.ts`、`README.md`、`IMPLEMENTATION_STATUS.md`。保护 `.env.example`、`frontend/next-env.d.ts`、`lin_note内容修改补充.md` 既有本地改动未动；不改后端、归类策略、问答发布或数据结构。
- 章节入口：`TopicTreePanel` 选中章节详情标题区新增“在本章添加资料”“向本章提问”两个带 `aria-label` 的可键盘操作按钮；`KnowledgeView` 透传 `onAddToChapter/onAskChapter/refreshKey`，`TopicTreePanel` 在导入成功刷新章节详情/来源资料/数量；原有目录选择、删除、合并、移动、综述、返回目录及焦点恢复逻辑未改。
- 本章添加资料：`workspace.tsx` 用 `openImport(target)` 统一打开抽屉，每次打开递增 nonce 并以 `key` 重挂载 `ImportDrawer`；章节入口传入当前 `kbId`、`topicId`、`topicName`，全局入口/移动端添加入口传空目标。`ImportDrawer` 支持 `initialKbId/initialTopicId/initialTopicName` 初始值与 `Form.initialValues`，预选知识库和章节；当仍选中初始章节时显示 `.import-chapter-context` 说明“所属章节是这份资料的默认收藏位置、不拆开资料、知识点可归多个章节，不强制只留在本章”。切目标库仍清空 `collection_topic_id`、隐藏上下文说明，并按新库重算按库模板偏好/个人默认模板（复用原有模板逻辑）；取消/关闭后全局打开因新 key/空初始值不会残留旧章节、上下文或旧模板手选状态。原有标题必填、保存失败保留输入、跨库章节清理、模板失效警告/修复、图片/网页/采集导入行为不变。
- 本章提问：`workspace.tsx` 新增 `openChapterAsk`，校验章节归属后设置 `AskDraft`（`scope={kind:"topic", topicId}`、`topicName`）并进入 AI 问答，不自动发送 `/points/ask`；`KnowledgeView`/`QueryScopePicker` 明确显示“当前范围为本章及子章节”与所选章节标签（含子章节，`topicLabel`），请求参数保持 `{question, kb_id, topic_id, top_k:8}`，不携带其他范围字段。`KnowledgeView` 新增 `ask-topic-notice`：章节树读取中提示等待且不提交；读取失败显示错误并提供“重试章节范围”，不会自动改用当前知识库；目标章节不存在/不属于当前知识库时显示“目标章节已失效”，阻止提交，只有用户点击“改用当前知识库范围”才显式切换为 `{kb_id}`。切换范围会清空旧答案并使迟到请求失效；原来源/全部库/多库/文件夹/所选资料范围行为保持。320px 下新增按钮与章节范围选择控件换行/占满宽度，无横向溢出；移动端“返回目录”仍恢复目录滚动位置并把焦点还给选中章节。
- 验证：隔离临时前端副本（复制 node_modules，Next dev 3297，API 指向未启动 3298，Edge 单 worker，模拟 API/模拟供应商）串行定向 `-g "workbench terminology|import drawer|mobile import drawer|knowledge page existing structure|knowledge page chapter create|knowledge page move chapter|knowledge page merge chapter|knowledge page delete chapter|knowledge page detail failure|knowledge page shows summary|mobile chapter directory|mobile directory reopens|mobile reopening same chapter|knowledge page discards late chapter detail|search results carry explicit material scope|ask keeps scoped|legal wiki scope snapshots|conflicting wiki scope|legacy global wiki reuse|wiki shows real scope|chapter add preselects|chapter ask preselects|chapter ask blocks|chapter ask ignores|chapter entry actions"` -> `33 passed (2.0m)`。新增 6 项覆盖：章节添加预选知识库/章节、收藏位置与知识点归类说明、库模板偏好保留、取消后全局打开无残留、切库清旧章节与偏好重算、实际 `collection_topic_id` 提交参数且无模型调用；章节提问预选本章及子章节、零自动提交、请求参数；章节树加载失败阻断提交、重试后成功；目标章节失效阻断、仅在明确改用当前知识库后提交 `{kb_id}`；迟到旧章节回答忽略且新范围参数正确；320×568 键盘打开/取消/返回目录保留滚动位置与焦点、无横向溢出及无自动提问。
- 静态与构建：`npx.cmd tsc --noEmit --incremental false`、`npm.cmd run lint` 通过；隔离副本移除 `.next` 后 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`，生成 `/`、`/_not-found`、`/capture`、`/login`）。
- 证据：`C:/Users/yh/AppData/Local/Temp/opencode/knowflow-chapter-evidence/`：`frontend-new.log`、`frontend-targeted.log`、`frontend-mobile-rerun.log`、`evidence-capture.log`、`next-build.log`、`desktop-chapter-detail.png`、`desktop-chapter-add-drawer.png`、`desktop-chapter-ask.png`、`chapter-actions-320.png`、`worker-report-chapter-actions.md`。截图基于隔离环境的模拟 API/模拟账户。
- 未验/限制：前端回归为模拟 API + 真实 DOM，后端未改；未执行真实浏览器→真实 API 联合端到端、未验收实体手机或其他浏览器；未跑无关全量。未改归类、问答发布、数据模型或存量数据；章节范围失效/加载失败后的重试与显式改用当前库范围已覆盖，但若后端在提交瞬间删除章节仍会由现有 API 错误返回（前端保留错误提示，不静默扩大）。未暂存、提交、推送或部署。

## 第四批补全：总结模板库、按库偏好与首次引导（2026-12-25）
- 状态：在分支 `codex/knowflow-template-library`（基线 `e5d202bf7ca87a6449e3fd6ea26fe3d36e63fd81`，与 `origin/codex/knowflow-settings-account` 一致）实施完成，待 LN_GPT统筹 独立验收；按约定未暂存、未提交、未推送、未部署，不操作用户服务、真实账户/数据或外部模型。仅改相关文件：`backend/app/schemas/knowledge_base.py`、`backend/app/services/knowledge_base_service.py`、`backend/app/services/template_service.py`、`backend/app/api/v1/contents.py`、`backend/tests/test_template_library.py`（新增）、`backend/tests/test_template_default_save.py`（新增）、`frontend/src/utils/template-library.ts`（新增）、`frontend/src/components/template-scenario-library.tsx`（新增）、`frontend/src/components/template-library-preference.tsx`（新增）、`frontend/src/components/templates-view.tsx`、`frontend/src/components/import-drawer.tsx`、`frontend/src/components/workspace.tsx`、`frontend/src/types/index.ts`、`frontend/src/app/globals.css`、`frontend/tests/workspace.spec.ts`、`README.md`、`IMPLEMENTATION_STATUS.md`；保护 `.env.example`、`frontend/next-env.d.ts`、`lin_note内容修改补充.md` 既有本地改动未动。无数据库结构变更或迁移，无新增表。
- 设计理解回报：开工前已回报六种场景、入口、偏好转为三级优先级、失效模板提示和验证计划（`msg_d701bc7b2092`），随后按方案实施。
- 模板库与编辑器：`templates-view.tsx` 保留现有 `新建模板`、模板卡片/编辑/删除、`论文阅读常用提取项`、高级字段标识（只读稳定）、字数/必填、即时示例和显式真实试生成；新增 `template-scenario-library.tsx` 展示六种场景（学习笔记 `learning`、艺术设计笔记 `art`、编程技术笔记 `code`、工作项目记录 `work`、阅读研究笔记 `research`、生活实用记录 `life`），每张卡片对照“输入示例”和结构化“输出示例”。点选带入现有编辑器预填名称/说明/默认详略/稳定字段标识，可改名、改显示名称、重排、增删字段后保存；场景默认 `is_default=false`，不覆盖个人默认，修改或删除模板不改历史资料。`template-library.ts` 按账号记录场景→模板关联：只有通过场景保存或在相似提示中明确选择“编辑已有模板”关联过的模板才显示“已创建”，再次点选直接打开同一模板编辑；同名或字段包含关系不再视为已确认预设，只显示“已有相似模板”并弹出选择提示，让用户明确选择“编辑已有模板”或“另存新模板”，确认前不自动覆盖、不自动创建；编辑已有模板保留原字段不自动替换，保存后关联场景；用户取消不写任何请求。浏览、选择、示例和重开不调用模型。
- 按库偏好：`template-library-preference.tsx` 在模板页提供知识库选择和偏好模板选择/清除；设置调用 `PATCH /api/v1/kb/{id}` 的 `summary_template_id`，后端校验模板归属并合并写入 `knowledge_bases.settings`（保留其他键；`null` 仅移除 `summary_template_id`）；状态显示当前生效来源，优先级说明为“手动选择模板 → 当前知识库偏好 → 个人默认模板”。保存/清除失败保留当前选择并显示行内错误与重试；读取模板列表失败不把未知当成无效；偏好指向已删除/不可用模板时明确显示“偏好模板已失效”，不静默回退，可清除或重选并保存。切库按所选库读取其设置，不串用；只有当前账号自有库/模板可读写。
- 后端解析与导入：`TemplateService.resolve_processing_options` 增加可选 `kb_id`，按“显式 `template_id` → 目标库 `settings.summary_template_id`（校验仍存在且属于当前用户）→ 个人 `is_default` 模板”解析；库偏好失效/非字符串时抛出明确 422“该知识库的偏好总结模板已失效，请在总结模板页重新选择或清除偏好”，不静默落到个人默认；显式 `summary_style` 仍优先于模板默认详略。`contents.py` 的文本、网页、图片、网页采集导入、重新整理（先读取归属内容以取得目标库）和修改原文触发的重新整理均传入目标库 ID；既有手动 `template_id` 优先逻辑保持。
- 导入抽屉与首次引导：`import-drawer.tsx` 明确区分自动带入与手动选择：自动带入仅用于界面预选/状态提示，切目标库时重算自动模板与自动详略（有效库偏好优先于个人默认；失效偏好不静默落到默认）；用户手动选择的模板/显式详略在切库后保留并优先，提交时仅手动值作为 `template_id`/`summary_style` 发送，自动值不发，交由后端按优先级解析。失效库偏好显示明确警告，允许在文本模式手动选择有效模板绕过；未手选时在发出保存/模型请求前拦截并说明未保存资料、未调用模型，同时提供“清除失效偏好”（调用 `PATCH /kb/{id}` `summary_template_id=null`，成功后按当前库重算自动值并恢复默认/偏好）和“前往总结模板”修复入口；模板加载慢/失败时快速提交仍由后端在同一优先级解析。`workspace.tsx` 首次欢迎引导保留原三步说明和“开始探索/创建你的第一个知识库”，新增“跳过引导”（不建库）和可选六场景多选；兴趣仅按账号存本地并在模板库标记“与你相关”，不强制画像、不自动调用模型；引导完成标记兼容旧 `knowflow-onboarding-done` 全局键并按账号隔离。`contents.py` 修改原文触发重整理也在写入原文/调度模型前解析模板，失效偏好返回 422 不留下半更新。
- 默认模板保存返修补证（复核阻断）：真实联调发现从相似模板编辑默认模板、只改字段标签并 PATCH `is_default=true` 后响应/重读持久化为 false。根因是 `TemplateService.update_template` 先调用 `_clear_default` 对本账号全部模板执行批量 `UPDATE is_default=false`（包含已载入身份映射的目标对象），批量更新未同步内存目标对象状态，随后 `setattr(item, "is_default", True)` 因内存值仍为 true 被 SQLAlchemy 判定为未变更，flush 未写入目标行，最终数据库保持 false（其他字段/标签仍更新）。最小修正为 `_clear_default(user_id, exclude_template_id=...)` 在切换默认时保留目标行，只清除同账号其他模板，`update_template` 传入目标 ID；创建默认模板仍清除该账号所有已有默认；显式 `is_default=false` 按原契约取消且不自动补位，未传 `is_default` 保留原值。回归 `backend/tests/test_template_default_save.py` 覆盖字段标签编辑持久化、新会话重读、重复保存 true、未传保留、显式取消 false 后无默认回落、切换到另一默认仅本账号唯一、其他账号/知识库偏好与其他 settings/旧字段键/历史资料不变，以及无库偏好实际导入解析默认模板字段。
- 验证（含统筹复核修订及默认保存返修）：后端隔离临时副本 + 临时 SQLite：`pytest tests/test_template_library.py tests/test_feature_completion.py tests/test_workspace_improvements.py tests/test_api_workflows.py tests/test_material_topics.py -q` -> `34 passed, 1 warning in 37.54s`。本次返修定向 `pytest tests/test_template_default_save.py tests/test_template_library.py tests/test_feature_completion.py -q` -> `16 passed, 1 warning in 16.51s`（含隔离临时 SQLite 真实 API 默认保存/切换/新会话重读/实际无库偏好导入解析；修前真实 API 复现 PATCH 响应与数据库均为 false，修后为 true，见证据日志）。新增 3 项覆盖：手动模板 > 库偏好 > 个人默认与显式详略、清除后回落默认、其他 `settings` 键保留；跨库/跨账号隔离、不能设置他人模板或改他人库、删除偏好模板返回明确 422 且显式有效模板仍优先、旧/畸形偏好键失效提示与清除后回落当前账号默认；文本/网页/图片/网页采集/重新整理/显式手动重整理/修改原文重新整理实际传入处理的 style 与字段均按同一优先级并在清除后回落；失效偏好返回 422 前后内容总数与后台处理调用数不变（覆盖文本/网页/图片/采集/重新整理，确认在产生资料或模型调用前拦截），清除后回落到当前账号默认。既有默认模板、模板校验、导入导出流程、旧数据/迁移相关回归通过。
- 前端隔离临时副本（复制 `node_modules`，Next dev 3297，API 指向未启动 3298，Edge 单 worker，模拟 API/模拟供应商）：串行定向 `-g "template|模板|import drawer|welcome"` -> `26 passed (1.8m)`（新增 8 项 + 既有 18 项）。新增覆盖：六种场景、输入输出示例、编辑器预填稳定字段标识、自定义名称/字段后保存 payload、旧默认保留、不重复 POST、重开/刷新后仍编辑同一模板且无自动模型请求；同名异构/字段包含相似模板只提示“已有相似模板”，必须明确选择编辑已有或另存新模板，取消不发请求，编辑已有保留原字段不自动覆盖且保存后关联，另存打开场景预填；库偏好选择/切换/清除、设置失败保留选择并重试成功、失效偏好告警与清除失效偏好、其他设置键保留、当前库状态；导入抽屉显示自动/手动来源与详略，自动带入的库偏好/个人默认与切库后的自动模板/详略均不带 `template_id`/`summary_style` 提交，手动显式详略仅带详略、手动模板保留并显式提交、切库后仍保留手动有效值；失效偏好明确警告，未手选时在提交前拦截（0 请求、保留输入、不建资料/不调模型），手动选有效模板可绕过，清除失效偏好调用真实 `PATCH` 后恢复默认/个人偏好并可正常提交，前往总结模板入口可用；首次引导可选场景保存本地兴趣并在模板库标记、不调用模型；跳过引导不建库并写账号完成键；320×568 键盘打开场景编辑器、高级字段标识、无横向溢出及偏好下拉可键盘打开。既有模板预览/编辑/字数/重开、导入快速提交/显式详略/失败重试/跨库章节隔离、首次欢迎文案与移动布局回归全部通过。
- 静态与构建：`npx.cmd tsc --noEmit --incremental false`、`npm.cmd run lint` 通过；隔离副本移除 `.next` 后 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`，生成 `/`、`/_not-found`、`/capture`、`/login`）。
- 证据：`C:/Users/yh/AppData/Local/Temp/opencode/knowflow-template-evidence/`：`backend-targeted.log`、`frontend-targeted-rereview.log`、`frontend-rereview-rerun.log`、`frontend-targeted.log`、`frontend-new.log`、`frontend-new-rerun.log`、`frontend-import-rerun.log`、`evidence-capture.log`、`next-build.log`、`template-library-desktop.png`、`template-preference-desktop.png`、`template-scenario-editor-desktop.png`、`onboarding-desktop.png`、`template-library-320.png`、`worker-report-template-rereview.md`；默认模板保存返修：`default-repro-before.log`、`default-repro-after.log`、`default-state-inspect.log`、`default-save-targeted.log`、`worker-report-default-save.md`。截图基于隔离环境的模拟 API/模拟账户；临时工作副本在清理后删除。
- 未验/限制：前端回归为模拟 API + 真实 DOM，后端为真实 FastAPI + 隔离临时 SQLite；未调用真实外部模型/真实 API Key，未验收真实供应商网络/费用；未单独执行真实浏览器→真实 API 联合端到端，未验收实体手机或其他浏览器；未复跑无关全量。首次引导可选兴趣只保存在本机按账号隔离的 localStorage，不作为服务端用户画像；场景关联依赖账号本地记录，换浏览器/清本地存储后同名或字段包含只提示相似并要求用户明确选择，不会自动覆盖或创建；按库偏好 UI 为模板选择提供明确入口，网页/图片/网页采集沿用目标库偏好或个人默认（不新增这些模式的单次手动模板参数），文本导入与重新整理 API 已支持手动模板优先，且失效偏好会在客户端已知时拦截、未知时由后端在产生资料/模型调用前 422 拦截。未做数据库迁移、Word/PDF、部署、暂存或提交。

## 第三批补全：设置与账户（2026-12-25）
- 状态：在分支 `codex/knowflow-settings-account`（基线 `c34ebf99aafaf7f3a47541a24a393974ff109861`，与 `origin/codex/knowflow-note-export` 一致）实施完成，待 LN_GPT统筹 独立验收；按约定不暂存、不提交、不推送、不部署，不操作真实数据、真实账户或外部模型，不触碰 3000/8000 服务。仅改相关文件：`backend/app/schemas/user_model.py`、`backend/app/services/user_model_service.py`、`backend/app/api/v1/user_models.py`、`backend/tests/test_user_models.py`、`frontend/src/components/settings-view.tsx`、`frontend/src/components/user-model-settings.tsx`、`frontend/src/components/workspace.tsx`、`frontend/src/services/api.ts`、`frontend/src/app/globals.css`、`frontend/tests/workspace.spec.ts`、`README.md`、`IMPLEMENTATION_STATUS.md`；保护 `.env.example`、`frontend/next-env.d.ts`、`lin_note内容修改补充.md` 既有本地改动未动。仅本批设置与账户，不开展其他第三批事项；无数据库结构变更或迁移。
- 设计理解回报：开工前已向统筹回报四区布局、页面入口、个人对话模型/共享向量服务的数据边界、草稿测试接口缺口及会话管理评估（`msg_77a18d85e7f4`）。
- 页面与个人信息：设置页由 `settings-view.tsx` 重排为个人信息、AI 模型、账户安全、数据导出四个清晰分区，顶部提供区内跳转链接（锚点滚动并聚焦分区）；保留侧栏设置/数据导出入口与既有字段名称/按钮。个人信息展示只读登录邮箱，保留昵称/头像保存及侧栏资料同步；保存失败显示行内错误并保留输入，增加重复提交保护。移除了没有操作按钮的“私有存储/密钥隔离”死卡片。合并历史收拢到数据导出区的可展开 `<details>`。
- AI 模型设置：`user-model-settings.tsx` 保留“聊天模型来源”选择（未选择/部署默认/个人配置）、新增个人模型、配置名称/模型名称/API Key/启用/设为默认及删除密钥/删除配置/已保存连接测试等入口；新增供应商中文显示名、与后端对齐的常用模型预设（选择自动填入或直接手填模型名称）、默认折叠的“高级地址设置（可选）”。提供“测试当前输入”草稿测试与“测试已保存连接”分离状态：草稿状态有尚未测试/正在测试/测试通过（尚未保存）/测试失败（输入已保留），列表行显示已保存配置连接状态；测试失败和保存失败弹窗不关闭、输入保留、可手动重试；保存/测试期间禁用操作并防重复提交，避免 AntD loading 图标改变按钮可访问名称（自定义按钮内 `aria-hidden` spinner + `aria-busy`）。编辑时空密钥仅在同一供应商和同一有效服务地址下向后端发送 `config_id` 复用已保存密钥；切换供应商或修改服务地址时前端校验提示重新填 Key 且不发请求，后端草稿测试/更新接口也强制校验。
- 数据边界与隐私：AI 模型区明确说明个人配置仅用于用户对话/整理/摘要/知识点/结构/问答等文本生成，个人配置失败不会改用部署付费聊天模型；共享向量索引 embedding 与后台索引、网页解析（Jina 等）仍用部署配置，可能向部署方配置的外部服务发送内容或产生部署费用，OCR 默认本地 Tesseract，自带 Key 不代表完全本地。密钥只发送到所选供应商接口、由后端加密保存；接口只返回掩码 key_hint，不返回明文/密文，不写入导出/日志/前端存储；错误脱敏不包含密钥。已验证导出包不含密钥。
- 账户安全与会话评估：保留独立修改密码（原密码、新密码、确认新密码，字段 id 兼容），后端继续核验原密码并递增 `token_version`，成功后前端清会话并回登录；失败显示行内错误、保留输入，可改后重试。说明当前为浏览器登录令牌、修改密码或管理员重置会使该用户所有旧会话失效；不提供逐设备会话列表/单独撤销，逐设备会话需要新表/迁移和鉴权策略调整，按约定本批不改，保留私有部署管理员服务器命令重置方式，不新增公开邮箱自助重置。数据导出区“前往数据导出”跳转现有 `ExportView`，复用第二批三模式/章节范围/共享资料保护/附加项与导出权限，未复制旧单库导出按钮。
- 接口：新增 `POST /api/v1/user-models/test`（`ModelConfigTest` + `test_draft_model`），支持草稿显式测试不落库不改选择；使用新填密钥直接用新密钥，未填密钥仅允许自有 `config_id` 且 provider 与规范化 base_url 均与已保存配置一致时解密复用旧密钥，否则 422 且不调用供应商；URL 仍用 `validate_model_url`/可信地址规则，错误统一脱敏 502 并保留“输入内容已保留”。`PATCH /api/v1/user-models/{id}` 增加校验：更换供应商或地址时空密钥直接 422，旧密钥不被带到新供应商/新地址；新密钥仍可正常更新。既有 `POST /{id}/test`、选择/删除/列表接口和权限不变。
- 验证：后端隔离临时副本 + 临时 SQLite，`pytest tests/test_user_models.py tests/test_feature_completion.py -q --basetemp=<临时目录>` -> `16 passed, 1 warning in 18.54s`：新增草稿测试覆盖无需 master key 的显式新密钥测试、测试不保存配置且不改 selected、失败 502 脱敏且密钥不进响应/日志、非法供应商响应不含密钥、同 provider/同地址 `config_id` 复用保存密钥、换 provider/地址空密钥 422 且不调用供应商、换地址提供新密钥正常且旧密钥不发送、跨用户 config_id 404、删密钥后复用 422、PATCH 换 provider/地址空密钥 422 且旧配置不变；既有加密/隔离/掩码、已保存测试、旧会话撤销与迁移测试通过。前端隔离临时副本（复制 node_modules，Next dev 3297，API 指向未启动 3298，Edge 单 worker，模拟 API/模拟供应商）串行定向 13 项通过（`13 passed (46.0s)`）：既有设置连接/资料同步、设置 401、密码确认/改密、已保存模型密钥掩码/删密钥 4 项保持通过；新增设置四区/去死卡片/资料失败保留重试/前往数据导出快捷入口、供应商与常用模型选择/高级地址折叠/显式测试失败保留输入并重试/测试通过尚未保存/保存失败保留重试/已保存与草稿状态区分/保存密钥不回显/编辑同地址复用密钥/换供应商与换地址不误用旧密钥/新密钥重试、模型列表加载失败重试与改密原密码错误保留输入再重试、320×568 键盘弹窗与无横向溢出 4 项；第二批 5 项导出前端回归全部通过。`npm.cmd run typecheck`、`npm.cmd run lint` 通过；隔离副本移除 `.next` 后 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`，静态生成 `/`、`/_not-found`、`/capture`、`/login`）。
- 证据：截图与日志位于 `C:/Users/yh/AppData/Local/Temp/opencode/knowflow-settings-evidence/`：`settings-desktop-top.png`、`settings-ai-desktop.png`、`settings-model-modal-desktop.png`、`settings-model-modal-advanced-desktop.png`、`settings-mobile-320-top.png`、`settings-model-modal-mobile-320.png`、`backend-settings-account.log`、`frontend-targeted.log`、`next-build.log`。临时副本 `knowflow-settings-work` 已删除。
- 未验/限制：前端浏览器回归为模拟 API/模拟供应商 + 真实 DOM，后端为真实 FastAPI + 隔离临时 SQLite，未调用真实外部模型或真实 API Key，未验收真实供应商网络/费用/密钥有效性；未单独执行真实浏览器→真实 API 联合端到端，未验收实体手机或其他浏览器；未复跑无关全量；逐设备会话管理与公开管理员重置接口未实现（现有 token_version 全局撤销/服务器管理命令保留）；未做数据库迁移、Word/PDF、部署、暂存或提交；开发模式选择常用模型时仍可能出现既有的非致命 AntD 循环引用 console 警告（功能与测试、生产构建均通过）。

## 知识笔记导出（2026-12-23）
- 状态：在分支 `codex/knowflow-note-export`（基线 `9fa6b5ba3d83a4b1e4116951ef88162674e2efca`，与 `origin/codex/knowflow-space-folders` 一致）实施完成并完成独立只读核对后的返修，待 LN_GPT统筹 独立验收；按约定未暂存、未提交、未推送、未部署，不操作真实数据与用户服务。改动限 `backend/app/schemas/export.py`、`backend/app/services/export_service.py`、`backend/tests/test_note_export.py`（新增）、`frontend/src/components/export-view.tsx`、`frontend/src/services/api.ts`、`frontend/src/app/globals.css`、`frontend/tests/workspace.spec.ts`、`README.md`、`IMPLEMENTATION_STATUS.md`；保护 `.env.example`、`frontend/next-env.d.ts`、`lin_note内容修改补充.md` 既有本地改动未动。无数据库迁移、无 Word/PDF、无新导出入口或模型调用；未开展第三批。
- 契约与兼容：`POST /api/v1/exports` 新增可选 `format` 值 `clean_markdown`、`full_notes` 及可选参数 `include_summaries`（默认 true）、`include_wiki` / `include_sources` / `include_tags`（默认 false）、`topic_ids`；旧 `format="json"` ZIP（`manifest.json` + `knowledge.json`）、旧 `format="markdown"` ZIP（旧技术 Markdown + JSON）、旧 manifest 字段集合、默认 `include_original=false` / `include_history=false`、旧单库 `/api/v1/kb/{id}/export` 与既有导出断言全部保留。新笔记模式 ZIP 只写 `manifest.json` + 每库 `knowledge.md`，不附含 ID 的 `knowledge.json`（需要结构化 JSON 时使用结构化模式）；`clean_markdown` manifest 对不生效的可选项归一为 false，`full_notes` 不记录历史开关。
- 纯净 Markdown：仅输出知识库标题、章节/子章节层级、知识点标题与正文；不输出 ID、标签、章节说明、摘要、引用、来源、原文、精选问答、跨库信息或导出说明。章节按 `position` 排序，章节内知识点按重要度降序、标题、ID 稳定排序；同名标题保留；中文、特殊字符与正文换行原样保留，标题内换行归一为空格避免破坏 Markdown 层级。
- 完整学习笔记：默认输出标题、知识库说明、章节层级/说明、最新有效章节综述及引用标题、知识点标题正文，整库时附末尾未归类；`include_summaries` 控制摘要/引用，`include_wiki` 仅纳入本库已发布且有答案的精选问答（章节限定时只取 `query_scope.topic_id` 在所选章节内且无其它范围冲突的条目），`include_sources` 附同库导出范围内的来源资料标题/链接/资料摘要及知识点来源行，`include_tags` 附库/知识点标签，`include_original` 附导出范围内原文；可选附加项默认均不勾选，开启后也受所选知识库及章节范围限制。引用标题只取本次导出范围内知识点，跨库 `linked_knowledge` 不进入新笔记；空库/无章节库可正常生成（无章节库整库将知识点放入 `未归类`）。
- 共享资料范围返修（仅选 A）：修复独立核对阻断：A/B 共享同一来源资料、仅选 A 且勾选原文时不再出现 `ORIGINAL_B_UNSELECTED`。后端按实际选中范围计算资料级边界：若资料被任一未选章节/未归类知识点引用，或其 `collection_topic_id` 属于未选章节，则视为跨范围共享、无法可靠拆分，整篇处理为：有 `include_original` 且原文非空时省略整篇原文（含共享资料中属于 A 的片段，不猜测拼接）；开启 `include_sources` 时同时省略该共享资料的来源链接与资料摘要；在 `来源资料` 下输出“**原文已省略**”或“**来源资料内容已省略**”并说明“该资料同时关联未选章节或未归类知识点，无法按章节可靠拆分”。所选章节知识点本身保留；范围内独有资料原文/链接/摘要正常输出；全选 A+B（范围内共享）及整库导出正常输出共享资料原文，不显示省略提示；旧 JSON/旧 Markdown 保持全文兼容。章节综述、精选问答的引用只接受能确认属于所选导出知识点 ID 的来源，章节限定时缺少 `point_id` 的来源不按标题推断纳入；精选问答仍要求明确范围落在所选章节，不纳入全库或未选章节问答。
- 章节范围与校验：`topic_ids` 仅在 `clean_markdown`/`full_notes` 允许，按所选库映射；缺省/`null` 为整库，选中章节自动包含全部子章节，未选祖先不带入；整库包含未归类，指定章节后未选章节和未归类均不导出。空映射、空列表、不存在/其他库/他人的章节、未选库 key、对 JSON/旧 Markdown 传 `topic_ids` 均 422；空 `kb_ids` 422；越权库 403；跨库关联内容不进入新笔记，后端全部基于现有所有权与只读查询，无模型调用。
- 前端：数据导出页保留“选择导出知识库”“下载所选知识库”等既有入口，新增“导出模式”选择并在切换时显示结构化/纯净/完整三模式内容说明；笔记模式按已选知识库读取只读章节树（`GET /organization/kb/{id}/tree`），逐库显示“整库（全部章节）/指定章节”、只读路径标签、父章节包含子章节与未归类说明、读取中与读取失败“重试读取章节”；指定章节零选择时显示行内错误并禁用下载，不发送请求也不回退整库；完整笔记复选框默认 `包含已有摘要与引用` 勾选，精选问答、来源资料、标签、原文默认不勾，并显示隐私范围与“共享资料无法可靠拆分时省略整篇原文及共享来源链接/资料摘要并提示原因”说明；下载失败展示 `.export-error` 与手动“重试下载”，保存期间忽略重复点击；切模式重置附加项默认值。桌面 1280、320×568 无横向溢出，键盘支持单选/复选/聚焦，失败重试后恢复。
- 验证（返修前后）：先补失败用例再修，新增 `test_scoped_shared_material_omits_cross_range_original_summary_and_outputs` 与 `test_scoped_shared_material_rules_for_children_unclassified_full_selection_and_legacy` 两项；修复前在隔离临时 SQLite 运行 `test_note_export.py` 为 `4 passed, 2 failed`（`before-fix-failing-tests.log`，含 `ORIGINAL_B_UNSELECTED` 阻断复现及 A/B 共享、子章节、未归类失败）。修复后后端隔离临时副本 + 临时 SQLite，`pytest tests/test_note_export.py tests/test_workspace_improvements.py tests/test_cross_library.py tests/test_user_models.py::test_keys_are_encrypted_scoped_masked_and_never_exported tests/test_api_workflows.py::test_complete_content_template_and_export_flow -q`：`18 passed, 1 warning in 30.71s`；新增 6 项测试覆盖纯净正文顺序/重名/特殊字符/中文/空库/无章节/旧 JSON 与旧 Markdown、完整默认隐私与逐项开启、章节父子/未归类/空范围/跨库越权、共享资料 A/B 场景（A 省略共享原文/链接/摘要且保留 A 知识点与独有资料；独有 A 原文保留；来源仅选 A 时同样省略；引用/问答不推断；跨用户标记不可见且越权 403；A+B 与整库正常；旧格式全文兼容）。独立实际磁盘解压复跑：`audit-scoped-a-fixed.zip` 解压到 `extracted-audit-scoped-a-fixed/`，扫描无 `ORIGINAL_B_UNSELECTED`/`BODY_B_UNSELECTED`/`SUMMARY_B_UNSELECTED`/`SHARED_B_URL_UNSELECTED`，`audit-scoped-a-fixed.md` 含 A 知识点、`ORIGINAL_A_UNIQUE` 和省略原因；A+B/整库文件保留共享原文。前端隔离临时副本（复制 node_modules，Next dev 3297，API 指向未启动 3298，Edge 单 worker，模拟 API）串行定向 5 项导出测试通过（`5 passed (23.4s)`：旧导出精确 payload、三模式说明含共享资料省略提示、章节范围规则与空选择、章节/下载失败手动重试、320×568 键盘与无横向溢出）；`typecheck`、`lint` 通过；移除 `.next` 后 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`）。
- 证据：返修前失败测试与后验证据位于 `C:/Users/yh/AppData/Local/Temp/opencode/knowflow-note-fix-evidence/`：`before-fix-failing-tests.log`、`after-fix-note-tests.log`、`backend-note-export-fix.log`、`frontend-note-export-fix.log`、`next-build-fix.log`、`audit-scoped-a-fixed.zip`、`extracted-audit-scoped-a-fixed/`、`audit-scoped-a-fixed.md`、`audit-scoped-ab-fixed.md`、`audit-whole-fixed.md`、`shared-scope-after-verification.log`。原批证据仍在 `knowflow-note-export-evidence/`（含 `independent-audit.md`）；临时副本 `knowflow-note-fix-work` 已删除。
- 未验/限制：前端浏览器回归为模拟 API + 真实 DOM，后端为真实 FastAPI 应用 + 隔离临时 SQLite 的 API 测试；未单独执行真实浏览器→真实 API 联合端到端，未连接真实用户数据/模型，未验收实体手机或其他浏览器；本批不调用模型，仅运行相关后端 18 项与前端 5 项定向回归，未复跑无关全量；新笔记 ZIP 有意不附含 ID 的 JSON，旧 `format="markdown"` 仍保留旧技术稿（含 ID/来源）以兼容旧调用；跨范围共享资料的原文/链接/摘要按资料级保守省略（即使其中包含所选章节片段也不拆分），但所选章节知识点本身与独有资料保留；未做 Word/PDF、数据库迁移、部署、暂存或提交。

## P2 第四批：我的空间分区与文件夹内建库（2026-12-23）
- 状态：在分支 `codex/knowflow-space-folders`（基线 `a1c096be92f4e204c05f842df539bd7c2f439973`）实施完成，待 LN_GPT统筹 独立验收；按约定不暂存、不提交、不推送、不部署，不操作真实数据与用户服务。仅改前端 `frontend/src/components/library-space.tsx`、`knowledge-base-modal.tsx`、`workspace.tsx`、`frontend/src/app/globals.css`、`frontend/tests/workspace.spec.ts`，补充后端 `backend/tests/test_cross_library.py` 回归用例及 `README.md`/本文件；`.env.example`、`frontend/next-env.d.ts`、`lin_note内容修改补充.md` 的既有本地改动保持未动。无后端业务代码改动、无新增接口/数据契约变更、无迁移。
- 走查与方案：先在隔离临时前端副本（独立端口 3277/3278，单 worker，Edge）从正常入口进入“我的空间”并保存桌面 1280×800 与 320×568 改前截图，确认原页面是扁平标题加三列卡片、创建弹窗没有保存位置字段。随后保留既有测试依赖的 `.templates-view`、`新建文件夹`、`编辑文件夹`、`删除文件夹`、`保存文件夹`、`文件夹名称`、`移动知识库 ${kb.name}` 等入口，重构分区与弹窗。
- 我的空间：按 `position` 排序渲染独立可折叠文件夹分区，标题区显示文件夹名、`N 个知识库`与跨库归类开关状态；未分组作为单独虚线分区；折叠只隐藏内容区，计数仍可见并设置 `aria-expanded`/`aria-controls`，支持键盘 Enter/Space。空文件夹与非空文件夹标题区均提供对应文件夹的“新建知识库”入口；`/folders` 尚未完整加载时禁用文件夹定向创建并保留降级提示。保留移动下拉、进入知识库、编辑/排序、删除文件夹保留库、跨库开关默认关闭与既有值；移动成功后用返回对象立即更新侧栏与“我的空间”，同时按真实列表刷新；删除文件夹后成员立即按未分组展示并由刷新恢复真实 `folder_id=null`。
- 创建弹窗：新增“保存到文件夹”下拉，全局创建默认“未分组”，从文件夹入口创建默认目标文件夹；弹窗打开时重置目标，取消/关闭后重新打开不残留上次文件夹。提交前校验：未选择、列表未完整加载、目标已不存在或属于错误文件夹时阻止提交；文件夹列表读取失败显示警告与“重试读取”，目标已消失显示行内错误并要求重新选择，不会自动改存到未分组或其他文件夹；用户显式选择“未分组”才提交 `folder_id: null`。保存期间以 ref + loading 状态忽略重复提交，成功后调用统一 `onSaved` 同步侧栏与知识库状态并回到概览；失败保留弹窗与输入，404 时刷新文件夹列表。
- 后端契约：复用现有原子 `POST /api/v1/kb`（`KnowledgeBaseCreate.folder_id`）与 `KnowledgeBaseService.create_kb` 中的 `FolderService.owned` 所有权检查，一次请求完成知识库创建与文件夹归属写入，无需业务代码变更或迁移。新增 `test_create_library_in_folder_is_atomic_and_ownership_checked`：本人文件夹创建返回并持久化 `folder_id`、列表/详情一致；他人文件夹返回 404 且不产生知识库；不存在 UUID 与已删除文件夹返回 404 且无残留；不传 `folder_id` 显式未分组为 `null`。
- 验证：前端在隔离临时副本（复制 `node_modules`，Next dev 端口 3277，API 指向未启动的 3278，Edge 单 worker，模型 API 分支不调用模型）串行执行。新增 8 项 Playwright 回归：分区/折叠/计数/开关保留、空文件夹定向创建及取消重开重置与侧栏/空间同步、全局创建显式选文件夹、目标消失且读取失败时失败关闭并显式重试未分组、重复提交仅 1 次、移动后未刷新列表前两处即时同步且刷新后保持、文件夹列表失败时全局创建仍显式未分组、320×568 键盘操作/无横向溢出/弹窗目标与归焦。定向 23 项（新增 8 + 既有文件夹/侧栏/切库/空库/移动端 15）单 worker 通过（`23 passed (1.1m)`）；`npm.cmd run typecheck`、`npm.cmd run lint` 通过；同一隔离副本移除 `.next` 后 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`）。后端在隔离临时副本与临时 SQLite 下运行 `pytest tests/test_cross_library.py -q`，6 项全部通过（`6 passed, 1 warning in 16.00s`），含新增创建归属/持久化/越权/失效目标回归。改前/改后桌面与 320px 截图、测试日志保存于 `C:/Users/yh/AppData/Local/Temp/opencode/knowflow-space-evidence/`（`before-space-desktop.png`、`before-kb-modal-desktop.png`、`before-space-mobile-320.png`、`before-kb-modal-mobile-320.png`、`after-space-desktop.png`、`after-kb-modal-desktop.png`、`after-space-mobile-320.png`、`after-kb-modal-mobile-320.png`、`final-targeted-23.log`、`next-build.log`、`backend-cross-library.log`）；临时副本 `knowflow-space-work` 已删除，3000/8000 用户服务未触碰。
- 未验/限制：前端浏览器回归使用模拟 API 与真实 DOM，后端为真实 FastAPI 应用 + 隔离临时 SQLite 的 API 测试，未单独执行真实浏览器→真实 API 的联合端到端，也未连接真实用户数据库或实体手机/其他浏览器；本批无模型调用，未验收模型效果/费用；仅运行相关定向 23 项而非无关全量。弹窗在 320×568 下由内容区纵向滚动保证底部按钮可达（已断言滚动后按钮可见与无横向溢出）；未做生产部署或真实迁移。

## P2 第三批：移动端导航与操作体验优化（2026-12-20）

- 状态：在分支 `codex/knowflow-p2-mobile`（基线 `27c9f0f15c75a7de725286c1a29a6304802ae449`，与 origin/codex/knowflow-p2-templates 一致，含 P2 第二批交付）实施完成，待 LN_GPT统筹 独立验收；按约定不暂存、不提交、不推送、不部署，不操作真实数据。改动限前端 `workspace.tsx`、`overview-view.tsx`、`materials-view.tsx`、`import-drawer.tsx`、`globals.css`、`next.config.mjs`、`tests/workspace.spec.ts` 及文档，无后端接口、数据契约/迁移或用户服务改动。
- 走查与方案：先在新分支用隔离临时副本从正常入口走查并保存 390×844 概览/资料/侧栏/添加抽屉与 320×568 概览改前截图，再决定采用底部导航。评估后将五项底部导航（概览、资料、添加、问答、更多）作为窄屏统一快捷入口：概览/资料/问答直接复用现有 `changeView`，添加复用当前库判断（有库开导入抽屉，无库走首库创建/读取重试），更多复用现有侧栏并记录实际触发按钮。窄屏正常高度下隐藏概览重复动作、概览快捷入口面板、顶部重复添加圆钮和资料页重复添加按钮；资料页保留带 `aria-label="刷新"` 的刷新按钮，桌面布局不受影响。
- 顶部与导航细节：`topbarLibraryLabel` 在库内与全局页面都优先显示当前库名，无库/加载/错误时显示对应真实状态；移动顶部栏保留 `small`（库名）与 `strong`（页面名）并补充 `title`。底部导航采用安全区内边距、至少 50px 按钮高度、`aria-current`、原生按钮和 5 列等宽布局；侧栏打开时隐藏并设置 `aria-hidden`，侧栏关闭后焦点回到实际触发入口（顶部打开侧栏或底部更多），选择页面/库后仍沿用原关闭逻辑。视口高度 ≤520px、或在可编辑控件聚焦且 `visualViewport` 高度比 `innerHeight` 缩小超过 120px 时隐藏底部导航并显示顶部添加回退；回退覆盖库内与全局页，复用同一添加逻辑并动态设置可访问名称/禁用状态（有库“添加资料”、空库成功“创建知识库”、读取失败“重试读取知识库”且只触发重试读取、读取中禁用），正常高度下隐藏以免与底部添加重复。`workspace-scroll` 底部留白与 `scroll-padding-bottom` 保证最后内容、列表行和聚焦输入不被导航遮挡。
- 视觉视口键盘返修：在布局视口保持 390×844 时，仅覆盖 `visualViewport.height=380`（含 `offsetTop=0` 与非零 `offsetTop=120`）会计算键盘覆盖高度（`innerHeight - (offsetTop + height)`）写入根 CSS 变量 `--mobile-keyboard-inset`，键盘打开时 `.workspace-scroll` 使用 `calc(12px + var(--mobile-keyboard-inset))` 留出可滚动空间；`revealFocusedEditableControl` 以可见上下界（含顶部栏遮挡）和 12px 边距只滚动必要距离，对问答输入框连同 `.ask-composer` 按钮组合一起带入可见区，重复 resize 不叠加补偿。恢复 `height=844/offsetTop=0`（或手势结束/非手势失焦）时移除 `mobile-keyboard-open`、变量与额外留白，恢复底栏、隐藏顶部回退，焦点和输入保持且不触发写请求。实测坐标（390×844，CSS px）：初始 ask=[490.72,584.72]、submit=[594.72,636.72]、scrollHeight=1046、padding=92；height=380/offset=0 展开后 ask=[203.58,297.58]、submit=[307.58,349.58]、scrollY=284、padding=476、根变量=464px、scrollHeight=1430，滚动到极限 submit=[4.83,46.83] 完整位于 0..380；offsetTop=120 时 ask=[324.34,418.34]、submit=[428.34,470.34] 位于 120..500，极限 submit=[124.25,166.25]；复原后 scrollHeight=1046、padding=92、根变量为空、scrollY=202（正常最大滚动）、底栏显示/顶部回退隐藏、焦点保留。
- 触摸手势返修：复验发现 `offsetTop=0` 时首次轻触提交按钮，`pointerdown`/`touchend`/`mousedown` 命中按钮后，`focusout` 立即移除键盘 inset 使 `scrollY` 从 282 钳制到 202、按钮下移约 80px，导致 `mouseup`/`click` 落到 `.ask-composer` 而未提交（`offsetTop=120` 因滚动量小于恢复后上限未触发）。现以按压手势状态从 `pointerdown`/`touchstart`/`mousedown` 持续到 `click` 完成，手势期间 `focusout` 与非可编辑 `focusin` 暂不关闭键盘布局；窗口捕获到 `click` 后在下一帧按当前焦点重新计算并关闭/保留键盘状态，`pointercancel`/`touchcancel`、移动超过 10px 或窗口失焦立即释放手势。未使用固定延时、按下即提交或模拟点击；取消手势与点空白保持零请求。实测事件序列 `pointerdown→touchstart→pointerup→touchend→mousedown→focusout(TEXTAREA)→mouseup→click` 的 `mouseup`/`click` 均命中按钮 `SPAN`，全程 `scrollY=282`、按钮 `308.16–350.16`、inset `464px`、padding `476px`；点击后下一帧恢复 padding `92px`、inset 空、底栏显示。`touchscreen.tap` 当前按钮中心在 `offsetTop=0` 与 `120` 各首次轻触恰好发送 1 次 `POST /points/ask`，payload 分别为 `{question:"触摸提交问题 0"/"触摸提交问题 120", kb_id:"kb-one", top_k:8}`，结果“触摸提交回答”可见；取消手势（CDP `touchStart→touchCancel`）与点空白 `askCalls=0`、非 GET 写请求 0，重聚焦并恢复 `844/0` 后焦点/输入/布局与基线一致。
- 兼容与分层：导入抽屉继续按“内容→保存位置→折叠高级模板/详略”分层，模板编辑弹窗继续默认折叠高级字段并保留即时预览；输入校验、抽屉与弹窗按钮可达、切库保留当前库内页面、侧栏关闭归焦、章节目录返回原位置与同章重开均沿用原实现并纳入回归。导航、切库、打开/关闭添加抽屉和更多均只发只读 GET，不触发 `/organization/` 写请求、`/points/ask`、`/templates/preview`、`/llm/test` 或资料整理（显式触摸提交问答除外，按上述 1 次调用）。
- 开发期遮挡与导入修复：`import-drawer.tsx` 在无默认模板且 `summary_style` 已为 `undefined` 时跳过重复 `setFieldValue`，避免该分支的无意义写入；带默认模板的既有 `template_id` 写入仍可能触发 AntD 循环引用警告（功能断言通过，文档已限定描述）。`next.config.mjs` 增加 `devIndicators: false`，仅在开发期关闭 Next 悬浮标记，避免左下角开发标记遮挡底部“概览”按钮或在自动化中拦截点击，生产构建与运行期错误报告不受影响。
- 验证：P2 第三批共新增 11 项 Playwright 回归：前 4 项覆盖 390×844 底部导航切换/资料与问答路径/切库保留资料页/添加抽屉/更多关闭归焦/无重复动作/零非 GET 请求、390→390×390 布局高度缩小与 320×568 内容避让、320×480 回退与无横向溢出、空库底部添加打开建库且按钮可达、触摸 tap；中 4 项覆盖仅视觉视口缩小（`height=380`、`offsetTop=0` 与非零 120）问答输入框/提交按钮可见与可滚动、重复 resize 不重复补偿、复原后无残留留白且焦点/输入保留/零写请求，390×520/521 与 320×520 全局页顶部回退不重复且可打开抽屉，空库顶部回退创建首库，读取失败顶部回退只重试读取不误开建库弹窗；本轮 3 项先在修复前确认 `offsetTop=0` 首次轻触 `askCalls=0` 失败，修复后覆盖 `touchscreen.tap` 当前按钮中心在 offset 0/120 各恰好 1 次模拟 `/points/ask` 且参数/结果正确、取消手势与点空白零请求、键盘恢复焦点/输入/布局。隔离临时前端副本、独立 Next dev 端口 3257、API 指向未启动的 3258、Edge 单 worker、模拟 API 下串行通过：新增 11 项 `11 passed (30.0s)`（触控+视觉子集复跑 `4 passed (14.6s)`）；既有移动/桌面回归 15 项 `15 passed (37.7s)`（含移动键盘搜索选中资料按 Enter 提问、设置页桌面回归）；章节返回与模板/导入 11 项 `11 passed (38.6s)`。`npm.cmd run lint`、`npm.cmd run typecheck` 通过；同一隔离副本移除 `.next` 后 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`，/、/capture、/login 静态生成）。改前/改后截图与测试日志保存在 `C:/Users/yh/AppData/Local/Temp/opencode/knowflow-p2-mobile-evidence/`，视觉视口坐标与日志在 `C:/Users/yh/AppData/Local/Temp/opencode/knowflow-p2-mobile-fix-evidence/`，本轮触摸手势事件、请求证据与日志在 `C:/Users/yh/AppData/Local/Temp/opencode/knowflow-p2-mobile-touch-evidence/`（`gesture-evidence.txt`、`new-11.log`、`touch-4-subset.log`、`existing-15.log`、`chapters-templates-11.log`、`next-build.log`）；临时副本已删除，未启动或操作 3000/8000 用户服务，`.env.example`、`frontend/next-env.d.ts`、`lin_note内容修改补充.md` 既有本地改动保持未动。
- 未验/限制：仅 Windows Edge + Playwright 模拟 API 的定向验证，未连接真实后端/数据库/模型，未复跑无关全量；触摸为 `hasTouch`/`touchscreen.tap` 与 CDP `touchStart/touchCancel` 模拟，非实体手机；`visualViewport.height`/`offsetTop` 为浏览器属性覆写模拟，未让实体设备输入法自动平移/键盘动画/安全区真实运行，真实设备事件时序与复现率、其他浏览器行为未验；`devIndicators: false` 仅影响开发标记，未在真实生产部署验证；模型生成质量、费用未验。

## P2 第二批：总结模板编辑与常用选项优化（2026-12-20）

- 状态：在分支 `codex/knowflow-p2-templates`（基线 `6e0076e85249d8ca771550bfb6eff13fd58a4e32`，含 P2 首批交付）实施完成，待 LN_GPT统筹 独立验收；按约定不暂存、不提交、不推送、不部署，不操作真实数据。仅改前端 `frontend/src/components/templates-view.tsx`、`frontend/src/components/template-preview.tsx`、`frontend/src/app/globals.css`、`frontend/tests/workspace.spec.ts` 及文档，无后端接口、数据模型/迁移、权限或范围语义改动。
- 模板编辑：保留名称、使用说明、默认详略、设为默认模板、字段排序、即时示例和真实试生成预览。新增“论文阅读常用提取项”复选组，包含研究背景、研究方法、实验结果、创新点、局限（稳定标识 `research_background`、`research_methods`、`experimental_results`、`innovations`、`limitations`），勾选添加/取消勾选移除；新模板默认仍保留“内容摘要/核心知识点”（`summary`/`points`），兼容既有预览和导入行为。可添加自定义字段（最多 12 个，自动生成 `field_1`、`field_2`…并跳过已占用标识）、修改显示名称、上移/下移和删除；高级编辑默认折叠，展开可查看只读字段标识并编辑字数上限（留空或 20 至 5000 的整数）和必填。字段标识自动生成且只读，显示名称改为中文、重名、重排、删除或重新打开均不改写旧标识；旧模板的 `summary`/`custom_note` 等标识、必填、字数、说明、默认详略和默认标记在编辑后原样保留。保存 payload 统一规范为 `{name, label, required, max_length}`（留空时 `max_length` 为 `null`）。
- 字数校验返修：`max_length` 仅接受留空或 20–5000 整数；`InputNumber` 关闭失焦格式化并移除会静默钳制的边界限制，`57.5`、`19`、`5001` 等非法输入按原样保留且不取整，字段下方显示“字数上限必须为 20 至 5000 的整数，或留空”，输入带 `aria-invalid="true"`、`aria-describedby` 指向错误节点（`#fields_<n>_max_length_help`）。失焦即提示；折叠高级后保存或点击试生成会通过 `revealInvalidMaxLength` 自动展开高级面板并聚焦对应字数输入，校验失败前不发送保存 POST/PATCH 或 `/templates/preview` 请求。`TemplatePreview` 新增 `onBeforeGenerate` 在试生成前复用同一校验；改正为合法整数后预览与保存正常提交，留空提交 `null`。
- 保存与错误/可访问名称返修：模板列表加载失败显示错误及“重试读取模板”；保存失败保留弹窗与全部输入，显示行内 `.template-save-error`（含服务端错误消息）和“重试保存”，重试不会重复提交或提前关闭；打开编辑器重置旧保存/错误状态。弹窗内高级编辑开关、添加字段、排序和删除按钮显式 `htmlType="button"`，避免在按钮上按 Enter 误触发保存。弹窗底部改为自定义取消/保存按钮：保存期间禁用并设置 `aria-busy="true"`，旋转图标 `aria-hidden`，可访问名称始终为“保存模板”。根因是 `Modal` 的 `forceRender` 会保留隐藏的弹窗 DOM，原内置 `confirmLoading` 在保存完成与弹窗关闭同一渲染提交中触发 AntD `DefaultLoadingIcon` 的 CSSMotion 离场动画；弹窗先隐藏时离场动画可能滞留带 `aria-label="loading"` 的图标节点，快速重开后保存按钮可访问名称变成“loading 保存模板”，导致按角色名称精确定位超时。自定义 footer 不再触发该加载图标动画，保存中、重开后及键盘 Enter 提交均保持稳定名称。
- 预览与导入一致性：编辑弹窗的预览使用同一表单字段和默认详略；浏览、编辑、修改字段、示例预览均不调用模型，只有显式点击“使用真实资料试生成”才调用预览接口。保存后的字段数组、默认模板/默认详略在模板卡片、重新打开的预览 `/templates/preview` 请求，以及导入抽屉的模板选项和文本导入 `template_id`/`summary_style` 中保持一致。复核模型配置（`user-model-settings.tsx`）、结构版本（`topic-tree-panel.tsx` “更多”菜单）和 Wiki 范围（`wiki-view.tsx`）均已将常用选项优先展示，本轮未改动。
- 验证：累计新增 7 项 Playwright 回归（首批 4 项：论文预设与自定义字段稳定唯一标识；旧模板编辑保留标识/高级选项并在保存 500 后保留输入、显示错误、重试成功；保存后字段与默认模板/详略在预览和导入请求中一致；键盘与 360×760 窄屏无横向溢出。本轮返修 3 项：`57.5` 失焦/折叠高级保存/试生成均提示且零无效请求、改正后预览与保存；`19`/`5001` 越界拒绝与 `20`/`5000`/留空保存；保存中与快速重开后按钮稳定可访问名称及键盘提交）。在隔离临时前端副本、独立 Next dev 端口 3227、Edge 单 worker、模拟 API 下串行定向 12 项通过（`12 passed (48.2s)`：上述 7 项 + 既有模板即时预览/不调用模型、手机模板编辑堆叠、导入抽屉模板加载慢/显式详略保留/重试 3 项）；快速重开原回归与稳定名称回归 `--repeat-each=3` 复跑 `6 passed (32.5s)`。请求计数断言：`57.5` 失焦、折叠保存、试生成请求均为 0；改正为 `57` 后预览 POST 1 次、保存 POST 1 次且字段等于预览字段；`19`/`5001` 保存请求 0；`20` 保存 POST 1 次、`5000` PATCH 1 次、留空 PATCH 1 次（`max_length=null`）；保存中 POST 1 次未重复，重开后键盘 Enter PATCH 1 次。`npm.cmd run lint`、`npm.cmd run typecheck` 通过；同一隔离副本移除 `.next` 后 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`，/、/capture、/login 静态生成）。最终测试日志与截图保存在 `C:/Users/yh/AppData/Local/Temp/opencode/knowflow-p2-templates-fix-evidence/`（`final-targeted-12.log`、`final-repeat-3x.log`、`p2-template-reopened.png`），首批前后截图保存在 `C:/Users/yh/AppData/Local/Temp/opencode/knowflow-p2-templates-evidence/`；临时副本已删除，未启动或操作 3000/8000 用户服务，`.env.example`、`frontend/next-env.d.ts`、`lin_note内容修改补充.md` 既有本地改动保持未动。
- 未验/限制：仅 Windows Edge + Playwright 模拟 API 的定向验证，未连接真实后端/数据库/模型，未验收真实模型生成质量或费用，也未复跑无关全量；未验证实体手机系统键盘或其他浏览器。模型配置、结构版本与 Wiki 范围本轮复核未改，如后续需要改变其顺序或默认选项，应另行派工。

## P1 第三批：搜索、AI 问答与精选问答（2026-12-19）

- 状态：在分支 `codex/knowflow-p1-search-qa`（基线 `070fc695177d12d46c005fa9da48e9eab27d8e85`，含 P1 第二批交付）实现完成，待 LN_GPT统筹 独立验收；按约定不暂存、不提交、不推送、不部署，不操作真实数据。
- 搜索：保留独立入口，示例/结果聚焦已有资料与知识点，不生成回答；支持当前库、全部知识库、当前章节及子章节、多库和文件夹范围；结果显示来源库名和来源资料标题（`content_title`），点击打开原文。搜索词、范围、当前库或搜索方式变化立即清空旧结果/已选资料并递增请求序号，迟到响应不写入；加载中、失败（行内错误+手动重试搜索，不显示“找到 0 个”）和无结果分别呈现；示例按钮只填充输入，不自动搜索或调用模型。结果可勾选后“根据这些资料提问”，携带去重 `content_ids` 进入 AI 问答并显示所选资料范围，进入后不自动提交。
- AI 问答与来源边界：保留当前库/全部库/章节/多库/文件夹范围；`AskRequest` 与 `SearchQuery` 兼容新增可选 `content_ids`，与单库/多库/文件夹/章节互斥，空集合 422、不存在/非本人 404、已合并失效 422，服务端不忽略无效 ID、不回退全局。`FolderService.resolve_scope` 统一校验所选资料归属/有效；`HybridSearchService` 在向量召回、关键词/混合融合和 top-k 前按所选资料过滤且不并入跨库关联点；`KnowledgeService` 禁用所选资料范围的数据库回退；空文件夹/空知识库在精选命中前返回明确无来源回答，不命中旧精选且不调用模型；无命中不调用模型。范围/章节/资料选择/知识库切换清空旧答案并使进行中请求失效（组件卸载/请求序号/kbId 校验）。回答显示来源库名和可回原文的引用（无 `content_id` 时禁用），区分“来自已保存的问答”“根据资料生成”、候选保存、自动发布和复用；无逐轮历史按实际能力说明。
- 模型异常返修：真实 `AIService.answer` 上游异常时保留可用检索摘录，`last_answer_meta.degraded=true` 并通过 `AskResponse.answer_degraded` 返回；前端显示“非模型回答（本地检索摘录）”警示与手动“重试提问”，不显示候选/发布/复用标签。`KnowledgeService` 在非命中时先只读查询既有条目，不创建/递增候选；只有未降级模型成功后才调用 `WikiService.save_learned_answer` 创建/更新候选、累计次数并按阈值发布；降级失败不创建、不覆盖旧候选、不自动发布、不推进计数，再次提问重新调用模型，成功后正常保存。`WikiService.record_and_lookup` 保留原有兼容语义供历史调用/测试；`AIService` 其他任务及正常成功本地模式未改。
- 精选问答与复用：按实际范围展示候选/已发布数量、范围类型（单库、全部知识库、章节、多库、文件夹、所选资料）和来源库名/原文链接；编辑含必填/长度校验及行内错误；发布/取消发布校验响应条目 ID 与目标状态；复用/再次提问恢复到 AI 问答并预填问题与可还原范围，仍需主动提交；删除取消 0 次 DELETE、失败保留条目并显示错误、确认后删除；列表失败显示错误与“重试读取”而不伪装空态，筛选无结果与全局空态区分；写操作有卸载/上下文守卫。旧条目 `kb_id=null` 且 `query_scope={}` 明确显示为“全部知识库”，复用预填后只在用户显式提交时发送不带范围参数的 `{question, top_k}`，沿用原全库 scope key；未知/畸形范围显示“范围信息不完整”并禁用复用，不移除范围或扩大为全库；合法旧单库无 `content_title` 引用仍可复用。
- 范围冲突返修（仅前端）：`wikiScopeFromEntry` 先识别 `content_ids`/`folder_id`/`topic_id` 三个互斥主选择条件，任一以上同时非空即判冲突，不再由文件夹分支优先返回而丢弃章节；`kb_ids` 仅在无主条件时作为多库主选择，否则仅作为后端附带的成员/所属库快照校验类型；`include_descendants=true` 仅允许章节范围；未知字段、空主数组、畸形空 kb_id 仍拒绝。冲突条目显示“范围信息不完整”并禁用“复用提问”和“再次提问”，不跳转、不发请求；合法文件夹+成员快照、章节+所属库快照、单库、多库、所选资料和旧全库按原主选择还原，提交参数不携带快照字段（文件夹仅发 folder_id、章节发 kb_id+topic_id、所选资料仅发 content_ids、单库发对应 kb_id、旧全库仅发 question/top_k）。
- `WikiService.sources_accessible` 要求来源非空、每条引用完整（point_id/title/content_id 与真实知识点匹配）且属于当前用户、有效未归档、内容已提纯并仍在当前解析范围（库/文件夹成员、章节子树或 `content_ids`）内；部分引用失效/越界/旧无来源条目均不命中旧答案；列表/详情以 `require_sources=False` 保留空来源候选管理但不复用。`content_ids` 写入 `query_scope` 参与规范 scope key；现有单库范围键、旧条目与既有接口字段兼容，无迁移；仅新增兼容可选请求字段 `content_ids`、响应字段 `content_title` 与 `answer_degraded`。
- 验证：后端新增 4 项集成回归（所选资料严格边界与越界来源拒绝、空/无来源/部分失效旧精选不复用且合法旧单库无标题条目复用、真实 AIService 降级不创建/覆盖/发布/计数及手动重试成功后保存、阈值与已有候选计数保持），全量后端 67 项通过（`pytest -q --basetemp=<独立临时目录>`；本轮仅改前端未重跑后端）；前端累计新增 10 项 Playwright 回归（前批 8 项 + 本轮冲突范围禁用、合法范围快照还原及真实提交参数），上一轮定向 19 项通过；本轮范围解析修改后在隔离临时前端副本、独立 Next dev 端口 3217、单 worker、Edge、模拟 API 串行定向 7 项通过（新增冲突范围、合法范围快照、旧全库、既有精选范围/降级/编辑删除/延迟隔离），未触碰用户 3000/8000 服务。ESLint、TypeScript 类型检查通过；生产构建在同一隔离副本（源文件与当前工作区一致，移除 `.next` 后）执行 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`，/、/capture、/login 静态生成），未并跑开发与构建；临时副本已删除。
- 未验/限制：全为 Windows Edge + Playwright 模拟 API 的定向验证，未连接真实后端/数据库/真实模型，未验收真实模型回答质量/费用、实体手机或其他浏览器；当前没有逐轮问答历史和手动新增精选条目的接口，只有真实模型成功回答才自动沉淀候选并在同范围同问题保留最新回答；未改后端自动跨库归类、未新增迁移、未部署，未暂存/提交/推送。

## P2 首批：概览与资料布局和筛选（2026-12-19）

- 状态：在分支 `codex/knowflow-p2-materials`（基线 `2b9628c379f1645245e64f0267a9c51f97948b66`，含 P1 第三批交付）实施，待 LN_GPT统筹 独立验收；按约定不暂存、不提交、不推送、不部署，不改后端、不操作真实数据。
- 概览布局：仅调整 `overview-view.tsx` 文案压缩（统计卡辅助文案缩短）与样式；标题/介绍、统计卡、近 7 天图、提示条、下一步引导、最近添加和下方三面板整体收紧间距与高度。保留全部真实状态/数据来源：统计加载中/失败/零值区分、失败/停止/整理中提示与跳转、资料提炼与结构建议/应用/失败/停止/歧义引导、快捷入口、整理状态、结构概况、查看全部、刷新与重试；首屏在 1100×600 矮屏可见操作与最近资料入口，浏览/刷新/切库不调用模型。
- 我的资料布局与筛选：压缩标题介绍；首层为搜索（保留 aria-label“在当前知识库中筛选”）、章节筛选、筛选按钮、内容排序、列表/卡片视图按钮。来源、整理状态、显示已合并内容移入可展开的“筛选面板”（复用 `/contents` 的真实 `source_type`、`status`、`include_merged` 参数），面板含“清除筛选/完成”并支持 Escape 收起；关键词、章节、来源、状态、显示已合并以可逐项移除标签展示，支持清除全部，筛选按钮显示已选高级条件数。筛选/关键词/章节/排序变化重置页码，筛选与分页正确；从概览失败/停止引导进入时保留预设状态筛选并显示对应标签；全部控件可键盘操作。
- 焦点返修：筛选面板“完成”与 Escape（`onKeyDownCapture`，覆盖下拉控件内 Escape）关闭后聚焦筛选触发器；键盘触发标签移除后，按旧位置聚焦相邻剩余标签的移除按钮，最后一项移除后回到筛选按钮；“清除全部”和空筛选结果中的“清除筛选”同样在更新后聚焦筛选按钮，Tab 可继续到排序等后续控件。实现使用移除按钮 ref 数组与延时聚焦，避免已聚焦按钮卸载导致焦点落入 body。
- 列表与卡片：默认高密度列表展示名称、所属章节（按既有 `collection_topic_id` 映射当前库章节名，未归类“未分类”、未知“未知章节”）、来源、状态（已整理/整理中/正在写入/整理失败/已停止及已合并标记）、时间（相对时间+完整时间 title）；长标题桌面省略、手机两行换行无横向溢出。卡片视图保留摘要、章节/来源/状态/时间与长标题两行截断；不新增接口字段。列表/卡片切换不改查询状态、不重置页码也不触发 `/contents` 重新请求；每页仍为 8 条。
- 缩略图隐私返修：`trustedImageUrl` 使用浏览器 `new URL(value, window.location.href)` 解析候选地址，要求原字符串非空、无空白/控制字符、形态为本地路径/同源 http(s) 地址，解析后协议为 http/https 且 `origin === window.location.origin` 才允许加载；外链、协议相对外站、混合斜杠/转义外站、无效/缺失地址、`data:`/`javascript:` 等均返回 null，不创建 img，不发起任何第三方请求，直接回退来源图标；同源图片仍保留加载成功展示与失败（404/解码失败）回退，img 额外设置 `referrerPolicy="no-referrer"` 作为纵深防御而非唯一手段；无新增代理/后端改动。
- 保留项与边界：概览“查看全部/查看并重试/查看并处理”跳转、详情重试/重新整理、章节管理与合并均沿用原有组件与调用链；空库引导添加资料、筛选空态可清除筛选、资料列表失败显示错误与手动重试、切库重置查询并丢弃 A 库迟到响应；不改模板、底部导航、切库/侧栏行为，无后端接口/迁移/新依赖。
- 验证：新增 7 项 Playwright 回归（原 6 项 + 320×568 键盘焦点/标签移除/清除全部/Tab/空库；卡片用例同步改为 12 条，覆盖同源安全图片、外链+协议相对外站+无效地址、同源破图回退、无图与长标题）；先补失败回归确认旧实现外链请求 1 次、完成/移除标签焦点丢失，修复后定向 12 项在隔离临时前端副本、独立 Next dev 3217、Edge 单 worker、模拟 API 下串行通过（12 passed，34.1s；包含桌面 1280/1024、手机 320/390、分页与列表/卡片视图状态保留、跨库迟到/重试、概览首屏与失败跳转、列表/筛选/空库）。请求计数断言：外站/协议相对外站/无效地址拦截请求 0；同源安全图 1 次成功展示，同源破图 1 次请求后 img 为 0 且回退来源图标；所有图片请求 origin 均为当前页面 origin；视图切换 `/contents` 请求数 0 增量。焦点断言：完成关闭后筛选按钮 focused、Tab 到内容排序；Escape 后筛选按钮 focused；移除来源标签后相邻状态标签移除按钮 focused、Tab 到清除全部；移除最后标签、清除全部、空态清除筛选后筛选按钮 focused；页面无横向溢出（宽度 ≤321），API 非 GET 写请求为 0。ESLint、TypeScript 类型检查通过；同一隔离副本 `next build`（Next.js 16.3.1，Turbopack，1 worker）通过（`BUILD_EXIT=0`，/、/capture、/login 静态生成）。累计相关定向 49 项记录保留（前轮 45+4），本轮按返修范围未重跑无关全量。前后截图仍存于 `C:/Users/yh/AppData/Local/Temp/opencode/knowflow-p2-evidence/`；临时副本已删除，用户 3000/8000 服务未触碰。
- 未验/限制：未连接真实后端/数据库/模型，未验收真实模型质量/费用、实体手机系统键盘或其他浏览器；真实资料图片缩略图仅在同源 http(s) 候选存在时加载，现有后端 OCR 上传与浏览器采集未持久化图片原始地址，因此无该字段的真实资料卡片回退为图标（未改后端）；不支持非同源图片/代理；未重跑无关全量、未部署、未暂存/提交/推送。

## P1 首批：资料导入与 AI 整理流程（2026-12-17）

- 状态：在分支 `codex/knowflow-p1-import`（基线 `760c99c42ef7da0b7db3f1b5f1fcb86745c8fc29`）实现完成，待 LN_GPT统筹 独立验收；按约定不暂存、不提交、不推送、不部署，不改真实数据。
- 导入抽屉：按“内容输入（文本/网页/图片/网页采集及标题、正文或上传）→ 保存位置（真实知识库选择 + 所属章节）→ 折叠的高级模板/详略 → 保存并整理”的顺序布局；切换目标库清理旧章节并提交到新目标库；明确所属章节与知识点多章节归类的区别；保留校验、图片失败项、失败输入/目标保留、可重试、重复提交屏蔽与网页采集预览。模板加载慢或失败时快速提交不发送 `summary_style`/`template_id`，避免显式 `medium` 覆盖用户默认模板详略；详略提供“跟随默认/简明/中等/详细”，显式选择在模板晚到后仍保留；模板加载失败显示错误和“重试加载模板”，重试成功恢复默认模板/详略；成功提示区分摘要/知识点提炼与知识脉络，并说明已有章节时可能自动归类。
- 概览与工作区：当前资料提炼卡片与历史结构卡片分开。资料卡覆盖空库添加、提炼中、提炼完成（真实已完成资料数与知识点数、查看资料、建立/浏览知识脉络）、失败/停止；旧结构失败或已应用不遮蔽当前资料结果，历史已应用不因版本差被否定。结构卡覆盖生成中（自动归类文案区分“符合条件直接应用，否则等待确认”）、失败/停止/拒绝/旧版本、待确认（新增章节数与按 `point_id` 去重后的涉及知识点数）、已应用；区分自动归类直接应用与人工确认文案。树加载中/失败时不显示 0 个章节，不开放依赖版本的预览/知识脉络入口，提供“重试读取章节”，恢复后显示真实数量与入口。概览跳转传递目标知识库 ID 与具体任务 ID，知识脉络面板按 ID 只读核对库、类型、状态与当前树版本，预览/接受/拒绝绑定同一任务；综述插队或新建议出现不换任务，目标失效、旧版本、已应用、非结构任务、跨库或切库时提示刷新重试且不写入。欢迎弹窗同步说明提炼与结构生成的区别；浏览、切库、轮询与预览仅使用只读请求，浏览与切库不触发模型。
- 建议操作结果返修：预览与写入前均按任务 ID 与最新树版本重新只读核对（核对返回 ID、库、类型、状态、applied/rejected、input_version；不匹配、旧版本、已处理或读取失败不提交 POST）；POST 后按真实响应核对意图，拒绝返回 `applied=true` 时明确提示“该建议已应用，此次未拒绝”并刷新，不出现“已拒绝本次结构建议”；接受遇到已拒绝、响应任务不匹配、字段未达意图或 HTTP 200 无法确认时不冒报成功，只读刷新；409/422 提示“未生效”并刷新。过期操作入口在写前校验失败或写失败后清除/禁用；刷新并重试会重新 GET 原任务 ID、章节树与面板任务列表，首次任务读取 500 恢复后即使 summary 在首位也打开原目标建议；不会自动重放 POST。切库/卸载丢弃进行中目标读取和写入后的迟到 UI 响应（服务端原子事务不在本次前端范围）。
- 口径与待补：资料/知识点来自 `/kb/{id}/stats`；各整理状态数量来自 `/contents?status=...` 的 total，无单独待整理聚合接口；资料提炼没有进度百分比接口，不伪造百分比；建议新增章节取后端规范化后的 `proposal.nodes.length`，涉及知识点按 `placements[].point_id` 去重；任务列表仅最近 20 条，旧建议可能不可见；自动归类适用条件以 `OrganizationJobService.publish` 与自动分类生成逻辑为准；网页/图片导入后端不支持模板/详略参数，沿用默认值；后续如需待整理聚合、提炼百分比、旧任务分页或网页/图片模板选择需另行确认。
- 验证：ESLint、TypeScript 类型检查、生产构建通过；Playwright 单 worker 92 项通过（浏览器模拟 API），原 78 项全部保留，新增拒绝响应 applied=true 不误报成功、写前重读拦截已应用/已拒绝/树版本变化/读取失败、写后响应已应用/已拒绝/畸形身份/未达到意图只读刷新、409/422 清除过期入口且不重放 POST、首次任务 GET 500 重试同时重读任务/树/任务列表并在 summary 首位时打开目标、畸形目标 ID 拒绝预览与写入、重试切库丢弃迟到响应等回归。

## P1 第二批：知识脉络页面与章节管理（2026-12-17）

- 状态：在分支 `codex/knowflow-p1-chapters`（基线 `3765741b6f13ae916f47edec2d58f5da9c13bfb4`，含 P1 首批交付）实现完成，待 LN_GPT统筹 独立验收；按约定不暂存、不提交、不推送、不部署，不改真实数据，不改后端。
- 页面状态与布局：`topic-tree-panel.tsx` 区分章节树加载/异常、资料数量加载/异常、无资料、有资料无章节与已有结构；无资料引导添加资料，有资料无树突出 AI 生成知识脉络与手动新建章节并说明可先预览；已有结构时左侧目录+新建、右侧章节综述/知识点/来源资料，顶部“AI 整理新增资料”和“更多”。更多菜单包含结构版本、刷新结构、移动知识点、待确认的历史知识点、建立跨库关联、标签与同义别名；章节菜单包含编辑、移动、合并、删除，原常驻工具按钮不默认展开。
- 章节操作：编辑/移动分离，编辑保留人工保护开关且不发送 parent_id；移动仅发送 parent_id，父章节选项排除自身及子树；合并、删除绑定打开菜单时的目标章节，删除先查影响再确认，支持“保留章节”取消与确认删除；操作均带 expected_version，失败提示并刷新。生成/更新综述绑定当前选中章节，综述历史按需读取；详情读取失败可重试。保留任务进度、停止整理、过期提示/禁用预览、精确任务预览与接受拒绝、人工保护与来源追踪。
- 移动端与可访问性：≤820px 目录进入详情后显示“返回目录”，恢复原目录滚动位置、聚焦原选中章节；再次单击同章或在聚焦标题上按 Enter/Space 可立即重开详情并继续保留滚动、焦点；长名换行且无横向溢出；补充表单 aria-label、菜单 aria 属性与模态框 Escape 关闭。
- 定向返修（删除隔离、冲突恢复、手机重开）：删除影响请求与确认绑定 kbId、页面生命周期、操作序号、当前选中目标与输入版本；切章、切库（A→B 与 A→B→A）、卸载或新请求取代时丢弃旧影响响应并销毁旧确认，不弹旧确认、不发旧 DELETE；取消 0 写、确认 1 次且目标/版本正确。确认写入前再次只读 GET 树并核对上下文、目标存在、版本一致后才 DELETE；不一致不写旧版本。impact/确认前重读/DELETE 失败全部捕获并显示 `.delete-error-alert` 与 message 错误，未处理异常为 0；409/版本变化清确认并刷新树，错误提示“重试删除”重新 GET 最新树与 impact、用新版本重新确认，不自动重放 DELETE。手机返回目录后单击同章或键盘 Enter/Space 重开详情。
- 手机端定向复验返修：返回目录后再次单击/Enter/Space 重开同章时，`selectNode` 对同选中目标不再盲目清空有效 `detail`：复用有效内容（无骨架立即显示真实综述/知识点）；详情读取中返回期间完成的结果复用；详情失败或缺失时递增重试键重新 GET 详情，失败后返回再开可恢复真实内容并移除骨架；目录滚动位置与焦点保持。`backToOutline` 立即调用 `invalidateDeleteOperation()` 并清除错误状态：保留选中也不保留旧删除操作；旧 impact 成功/失败、确认前树重读迟到均不会弹旧确认、显示旧错误或发送 DELETE；返回再开同章不会复活旧请求；新主动删除仍可取消（0 写）或单次确认（1 次 DELETE）。
- 删除重试身份返修：`retryDelete` 在第一次 await 读取树前调用 `invalidateDeleteOperation()` 并登记 `activeDeleteOpRef`（id/kbId/nodeId），以 `isCurrentRetry` 校验之后所有树读取成功/失败分支；`beginDeleteConfirmation` 继续复用同一 op id，impact 失败分支补 selected 校验，DELETE 成功后用 `belongsToOperation()` 再校验才清理/更新状态。返回目录、切章、切库、离页或新操作取代时旧重试的成功/失败均静默丢弃（不更新树/错误、不清新 op、不重读 impact、不弹窗、不写 DELETE）；旧重试不覆盖新操作。409 正常重试与明确确认单次写入、取消零写保持。
- 验证：上一轮 ESLint、TypeScript 类型检查、生产构建通过，Playwright 单 worker 115 项通过（浏览器模拟 API），原 107 项全部保留，新增删除迟到隔离（切章、A→B→A、请求取代）、DELETE 409 版本 8→9 可见错误与手动重试、写前树版本重核、impact/DELETE 失败可见错误与重试、手机单次重开与键盘重开等 8 项回归；验证请求计数：切章/A→B→A 迟到 impact DELETE 0、确认 0；请求取代后仅 1 个确认并 DELETE 1 次（expected_version=0）；409 场景先 DELETE v8 遇冲突、刷新版本 9、重试 impact 第 2 次后 DELETE v9 成功；写前版本变化场景不发送 v8 DELETE，手动重试后仅发送 1 次 v9 DELETE；impact 失败无 DELETE，重试重新 impact 后可取消；DELETE 500 手动重试重新 impact 且不自动重放。
- 本轮手机定向验证：新增 6 项（正常重开真实正文/无骨架、请求中返回再开、失败后返回重开重试、返回使延迟 impact 失效并验证后续取消/单次确认、返回丢弃迟到 impact 失败、确认前树重读迟到返回关闭旧确认且 0 DELETE）；定向 21 项串行单 worker 全部通过（含删除取消/确认、跨库、A→B→A、409 版本恢复、首批建议拒绝/接受与树版本保护、旧手机返回位置/键盘）；按派工未重复无关全量；静态检查与生产构建通过。请求计数：正常/请求中/失败重开详情 GET 1/1/2；返回后延迟 impact 成功不弹窗、DELETE 0，再开后续删除取消 0 写、确认仅 1 次且 expected_version=0；返回后旧 impact 失败无可见错误、DELETE 0；确认前树重读迟到返回后旧确认关闭、释放读树后 DELETE 0，后续主动删除取消 0 写，pageerror 0。
- 本轮删除重试身份验证：新增 6 项（重试树 GET 挂起后返回重开释放成功/失败、旧重试与新操作竞争、重试树响应迟到于切章/切库/离页丢弃），定向 27 项串行单 worker 全部通过（含正常取消/单次确认、切章/A→B→A、409 版本 8→9 重试、写前树版本重核、impact/DELETE 失败重试、跨库、首批精确建议拒绝/接受与树版本保护）。请求证据：重试树成功/失败迟到均保持 impact 1 次、confirm 0、DELETE 0、无旧错误；返回重开后新删除取消 0 次 DELETE、再确认仅 1 次 expected_version=0；旧重试与新操作竞争时 impact 仅首次失败 1 + 新操作 2，旧响应释放后仍 2 次、仅新确认 1 个；切章/切库/离页后旧响应不更新树版本（保持 0 而非迟到 9）、无 impact 追加、无错误/弹窗/写；正常 409 仍 DELETE v8→刷新 v9→impact 第 2 次→再确认后 DELETE v9 共 2 次且唯一；pageerror 0。按派工未重复无关全量，静态检查与 build 通过。
- 缺口/限制：未新增后端接口；未连接真实后端/数据库/真实模型，移动端为模拟 390×700，未验证实体手机、其他浏览器或真实大量章节性能。

## P0 第二批：侧栏切换器与术语统一（2026-12-16）

- 状态：在分支 `codex/knowflow-p0-sidebar`（基线 `f4153b1314c9ee1d9c52530a4d87f428602e13ba`）实现完成，待 LN_GPT统筹 独立验收；按约定由统筹终端提交推送，本执行不暂存、不提交、不推送。
- 侧栏结构：品牌与收起、当前库切换器、固定添加资料、概览/我的资料/知识脉络/AI 问答/精选问答、我的空间/总结模板/数据导出、底部设置与账户；搜索快捷键 `Ctrl/Cmd + K` 与顶部栏可见搜索入口保留；侧栏及切换器列表独立滚动，短窗口、桌面折叠、移动端设置和账户可达。
- 切换器：基于 `/kb` 与 `/folders` 真实数据，支持文件夹分组（按 position）、“未分组”、按库名搜索、最近访问、限高独立滚动、新建知识库及编辑/删除入口；最近访问按 `knowflow-recent-kbs:<用户 ID>` 本地存储、按用户隔离、去重、最多 5 条，并过滤缺失/失效库；桌面折叠点击展开并打开，Escape 关闭并归还焦点，移动端选择后关闭侧栏；保留首批切库/同库语义且浏览不触发模型。
- 术语：按交接清单统一资料/章节/知识点及导航用词，更新知识脉络、导入、文档详情、章节选择、查询范围、精选问答、导出、模板与相关错误文案；不改后端数据契约，不开展 P1/P2。
- 返修（待独立复核）：`/folders` 独立请求，500 时仅降级为按未分组展示并支持切换器/我的空间重试，保留真实库与账户；`/kb` 失败显示加载错误与重试，仅 `/kb` 成功为空才显示首库引导，保留 401 清会话；文件夹状态提升到 workspace，与“我的空间”共享，改名/排序/删除成功后立即一致并以请求序号防止迟到列表回写；移动端切换器 Escape 关闭面板时焦点回到可见触发器，侧栏关闭时焦点回到“打开侧栏”菜单按钮；品牌/切换器/固定添加资料组成吸顶头部，1100×360 滚到账户时添加按钮、设置和账户均在视口内且不遮挡，保留侧栏独立滚动。
- 定向返修（分组异常后新建，待独立复核）：区分文件夹列表是否完整、记录请求序号与创建回调；列表不完整时创建成功仅保留新增项并重新请求完整列表，旧请求失效；再次失败保留新增项和降级提示/重试；移动选择器对未知文件夹 ID 显示占位而非原始 ID，不触发归属写入；侧栏在非搜索时也展示已知空分组。补充两条真实时序回归（首次 500 后直接新建并再次失败重试、重试 GET 挂起时新建并返回旧列表）及恢复后空间/侧栏顺序、归属、无重复 POST/无误写断言。
- 缺口：未新增后端接口；最近阅读、批量处理、批量修改所属章节仍待后端能力；侧栏切换器仅使用真实接口数据，不显示伪造统计。
- 验证：ESLint、TypeScript 类型检查、生产构建通过；Playwright 单 worker 41 项通过（浏览器模拟 API，单 worker），原 39 项全部保留，新增本次两条文件夹创建恢复时序回归。

## P0 首批：概览、我的资料、切库与标题（2026-12-15）

- 状态：在分支 `codex/knowflow-p0-navigation` 完成实现与检查，待 LN_GPT统筹 独立验收；按约定验收通过后再提交推送，当前未提交、未部署。
- 范围：拆分概览与“我的资料”；概览展示真实统计、最近添加、整理中/失败/已停止提示、快捷入口、结构概况和查看全部；“我的资料”保留章节、关键词、来源、状态、排序、已合并、分页、资料详情、重新整理与合并等既有管理能力。
- 切库：适用页面（概览、我的资料、搜索、知识脉络、AI 问答、精选问答）切库后保持页面并同步库高亮、范围、标题与数据；清除详情选择、旧搜索/问答/筛选状态并防止迟到响应串库。全局页切库回概览。
- 定位与导航：桌面顶部栏及移动顶部栏显示当前库名与准确页名，侧栏收起或移动端关闭侧栏仍可定位“知识脉络”与“AI 问答”；保留侧栏独立滚动与 `Ctrl / Cmd + K`，不恢复知识页重复切换按钮；未扩大为其他导航重排或 P1/P2。
- 缺口：最近阅读、批量处理、批量修改所属章节暂无接口，未用假数据填充；侧栏切换器的文件夹分组、名称搜索、最近访问与列表上限留待后续批次。
- 返修（待独立复核）：全局页点击当前库（含单库）返回该库概览，库内点击当前库保留当前页面和筛选/输入状态；概览统计用显式状态区分加载中、读取失败、成功零值，失败不再显示 `+0`，可通过“重试统计”恢复；补充概览与精选问答延迟响应 A→B→A 不串数据、手机资料筛选后切库重置且无模型副作用的回归用例。
- 验证：ESLint、TypeScript 类型检查和生产构建通过；Playwright 单 worker 27 项通过（浏览器模拟 API），覆盖概览/资料拆分、失败重试入口、同库导航、统计加载/失败/零值恢复、跨库快速切换与 A→B→A 迟到响应（概览、问答、精选问答、手机资料筛选）、桌面收起/移动端标题定位、空库与 `Ctrl+K`，并保留原侧栏独立滚动、无重复切换与其他流程回归。

## 知识组织与产品优化执行记录（2026-11-26）

- 实施依据：`修改任务文档-知识组织与产品优化.md`，按基线、批次一、批次二、批次三分别提交和推送。
- 当前阶段：第三批实现、最终检查与文档同步完成。本文件随第三批最终检查点提交，提交 SHA 由 Git 历史与远端引用核验；不部署或合并主分支。
- 第二批已推送：`8ecabb84941151c8d7b62a21681ef5bd42ab4ad6`。
- 蓝屏恢复：第二批旧未提交内容 22 个文件已打包至系统临时目录 LIN_NOTE-batch2-recovery-20261127.zip；核对 HEAD 后清除旧差异，从第一批重新实现。未修改业务数据库和密钥配置。
- 第一批已推送：`51f4deb8e1462ce2001f4cfb1e2e3254a273e20c`。
- 已推送初始基线：`0e7a5eca246f5c51b9ace00d344235beea7b9dc7`，分支 `codex/knowledge-organization-optimization`；远端引用已核对。
- 第一批实现：持久化主题/标签/位置/综述/任务，版本化人工维护、保护和建议确认，知识点稳定 ID 与归档复核，所有导入标题/章节，章节材料过滤，处理后独立分类，节点子树 RAG 与 Wiki 范围/失效。综述保留历史，删除来源后遮蔽失效正文。
- 第一批检查：后端 47 项、浏览器 9 项通过（浏览器模拟 API）；SQLite 与独立 PostgreSQL 16 最新迁移升级/回退/重升及旧标题/原文/摘要/知识点 ID 保留通过，PostgreSQL 防环/重挂通过。compileall、lint/typecheck/build 通过。真实模型质量、实际 Celery broker/worker 整理未验收；模型替身覆盖队列失败、取消中途、版本冲突、建议接受和综述失败保留。
- 原有验证记录：上一轮后端 31 项、浏览器 8 项、lint/typecheck/build/compileall 通过。本次基线重新核验结果另行记录，不将旧结果作为新功能验收。
- 本次基线复核：2026-11-26 后端 31 项通过，前端 lint 和 typecheck 通过；构建及浏览器结果仍为上一轮记录。暂存源码未发现 API Key/私钥模式。原始意见与旧设计文档保留原文，其 Markdown 换行及文件尾空白不作功能失败处理。
- 批次一：持久化主题、标签、单库归类、章节详情、综述、任务和节点范围检索，完成；提交 SHA 由下一批记录，避免自引用。
- 批次二：已重新实现概念标题/独立正文展示与降级标记，全局/当前库导航，独立多库 ZIP 导出，模板即时示例/字段排序/显式真实试生成/过期标记及共享摘要渲染。检查通过，随本提交推送；提交 SHA 见 Git 历史，避免自引用。
- 第二批最终检查（2026-11-27）：pytest 51 项通过，compileall、lint、typecheck、build 通过；Playwright 12 项通过（模拟 API，包含真实页面交互和移动布局）。无新迁移，第一批 SQLite/PostgreSQL 验证记录继续适用，未再次启动 Docker。真实外部模型质量/费用与实际队列 worker 仍未验收。
- 第二批验收映射：T03/AC03 使用绘画摆盘样例验证 3 个独立知识点、4 个位置、标签别名复用和来源；模型输出为确定性替身，不等同真实模型质量评估。T07/AC12 验证多库/空库导出、ID、标签/别名、来源、原文选项及越权拒绝；T08/AC13 验证示例无模型调用、显式试生成、不覆盖摘要、失败反馈和过期提示；AC18 验证桌面/移动导航及模板自适应，AC05/AC17 保持页签只读及原有回归。
- 资源控制：浏览器/构建单 worker，所有检查串行，NODE_OPTIONS 堆上限 2048 MB、RAYON_NUM_THREADS=1；系统抽样可用内存约 5.75 GB，不作为峰值测量或蓝屏原因诊断。
- 批次三：个人模型加密保存/掩码/更新/测试/选择/删除与用户级 HTTP/后台路由，固定部署 embedding 及 profile，单层文件夹 CRUD/排序/库移动，默认关闭的自动跨库及单次确认，来源权限、联合检索、Wiki 范围与生命周期、索引清理、轮换/重建脚本，已实现。
- 第三批最终检查：pytest 63 项通过，compileall、lint、typecheck、生产 build 均通过；Playwright 16 项通过（API 替身 + 真实 DOM，含 4 个新增流程），最终浏览器服务器继承 1 GB Node 堆限制；SQLite/实际 PostgreSQL 全部迁移升降级及旧数据保留通过，PG 文件夹删除保留库/跨库检索/删除来源清理和连续 worker 连接池复用通过。无业务数据库迁移、真实模型批量调用或部署。
- 主密钥配置、丢失后果、轮换及回退，固定 embedding profile、显式重建、外部依赖和新 API 已同步 README/PRD/架构/需求分析；原始意见文件未修改。独立 PG 容器限制 384 MB，完成后停止并删除；未停止用户其他容器或 Docker Desktop。
- 不纳入提交：本地环境密钥、运行数据库、镜像归档、依赖和构建产物；旧数据库备份停止跟踪但保留本地文件，既有 Git 历史不重写。
- 每个推送检查点均核对远端分支 SHA；未完成推送时不进入下一批。

## 当前交付范围

架构文档中的 MVP、一期扩展，以及仓库已经提供的知识树、RAG 问答、LLM Wiki 和可中断内容整理。本次核对现有模块与前后端功能闭环；未来版本愿景单独保留。

## 已提供的功能

- 注册、登录、资料设置、JWT 权限隔离；管理员密码重置、用户修改密码和旧会话失效
- 多知识库创建、编辑、删除、统计、切换及 Markdown / JSON 导出
- 文本、URL、图片 OCR 和已登录浏览器辅助导入
- 全来源语义提纯、摘要、知识点提取、三种详略与自定义总结模板，原文保留用于溯源
- 默认总结模板应用于所有导入与重新整理入口，显式设置优先
- 内容分页、关键词/来源/状态筛选、排序、已合并内容查看、详情、编辑和删除
- 知识点编辑、删除和分类展示
- 关键词、向量和 70/30 混合检索，以及外部模型/向量库不可用时的本地降级
- 相似内容检测、合并预览、冲突提示、合并执行及全部历史查看
- 知识树、RAG 问答、来源引用、Wiki 优先命中和高频问题自动沉淀
- 前端 Wiki 管理：查看当前/全部知识库条目、编辑、发布/取消发布、来源跳转和删除
- 重新整理确认、进度轮询、完成/失败反馈、停止和重试
- 整理任务唯一 ID、失败持久化、协作式取消、最终写入保护和旧任务防覆盖
- 可展开/折叠并记忆偏好的桌面侧栏，完整移动菜单与关闭、遮罩、Escape、跨屏切换
- 资料与侧栏同步、模型实际连接测试、回退厂商提示
- Redis 缓存降级、Celery 任务实现、Prometheus 指标和完整容器编排
- Alembic 数据迁移、后端集成测试与 Playwright 浏览器回归

## 本次核对与修复

| 模块 | 原有缺口 | 处理 |
| --- | --- | --- |
| 账号 | 没有密码恢复、修改和会话撤销 | 增加 AuthService、服务器命令、用户修改接口和会话版本迁移 |
| 侧栏 | 折叠后展开按钮隐藏，移动菜单沿用桌面折叠状态 | 恢复展开入口；移动端显示完整菜单并支持正确关闭 |
| 列表 | 只取前 50 条再做前端分页和筛选 | 接入后端真实分页、筛选、排序，删除末页后回到有效页 |
| 原文编辑 | 修改后进入 pending，但未创建整理任务 | 提交修改后启动独立任务 |
| 合并 | 覆盖目标原文，可与正在运行的整理相互覆盖 | 保留原文和累计来源；整理中先停止再合并 |
| 合并后再整理 | 仅处理目标原文，可能遗漏合并来源 | 从关联来源读取原文，一并提纯 |
| 合并后删除 | 结果及知识库删除受外键引用阻塞 | 删除结果时恢复直接来源并清理结果历史；删除知识库先清理内部引用 |
| 默认模板 | 仅部分入口显式选择时生效 | 模板服务统一解析，所有导入与重新整理入口共用 |
| 模板编辑 | 编辑时缺少重复字段名检查 | 与创建时采用相同规则 |
| Wiki | 有管理接口但没有前端入口 | 补齐管理页与状态反馈，重复问题返回校验提示 |
| 编辑响应 | 知识点/Wiki 时间字段未刷新，可能序列化失败 | 更新后刷新 ORM 对象 |
| 统计 | 根据列表加载的部分数据计算近 7 天增长 | 后端按全部有效内容、UTC 自然日聚合 |
| 设置 | 资料未同步侧栏，模型固定显示已配置 | 同步用户状态，展示实际连接测试与回退厂商 |
| 其他交互 | 中文确认键提前提交、缺少提交状态、已整理无摘要仍显示整理中 | 处理输入法状态，增加保存状态和准确提示 |
| 文档 | Compose 配置路径、端口和更新命令不符合实际编排 | README 对齐根目录配置、80 端口入口及镜像重建步骤 |

## 业务闭环

### 账号恢复

登录页找回说明 → 管理员核实注册邮箱 → 服务器命令隐藏输入新密码 → 旧会话失效 → 用户重新登录并自行修改密码。

HTTP 和管理命令共用 AuthService，不额外增加远程管理员重置接口。新增迁移 `a13b7c9d025e`，原有用户的会话版本初始化为 0。操作步骤见 [README.md](README.md)。

### 内容整理与合并

原始材料 → 语义提纯 → 摘要 → 知识切片 → 检索索引。

修改原文后自动创建新任务；完整新结果准备好并通过取消检查后替换旧摘要和知识点。任务状态为 pending → finalizing → processed；失败为 failed，主动停止为 cancelled。

合并保留目标与各来源原文，更新目标提纯正文和知识点。再次整理读取累计合并来源。整理中的原文修改与合并需先停止任务。导入与页面整理当前使用 FastAPI BackgroundTasks，仓库保留 Celery 任务实现。

### 知识问答与 Wiki

规范化问题 → 已发布 Wiki 精确命中 → 未命中则混合 RAG → LLM 综合回答及引用 → 高频问题写回 Wiki。默认发布阈值为 5，可由环境变量调整。

Wiki 管理覆盖候选与已发布条目，按用户隔离，支持知识库范围筛选。同一范围不能改为已存在的问题。

## 验证状态

- 后端 `python -m pytest -q`：第三批最终 63 项通过。
- Playwright：第三批最终 16 项通过，包含个人模型、文件夹、联合查询、手工跨库及既有交互。
- 前端 lint、类型检查、生产构建，以及后端编译检查均通过。
- 后端回归覆盖原有整理/取消/隔离/Wiki 流程，以及账号恢复、默认模板、超过 50 条分页统计、原文编辑、合并来源、合并结果与知识库删除、编辑序列化、UTF-8 密码边界、SQLite 迁移和旧用户数据保留。

浏览器用例模拟 API、操作真实页面；后端业务、权限和持久化由独立集成测试覆盖，不修改实际用户数据。真实 LLM/OCR/第三方网页服务依赖部署环境，不能用模拟测试代替外部服务验收。

## T01–T09 实施映射

| 任务 | 已落地内容 | 证据 |
| --- | --- | --- |
| T01 | 关系化主题/标签/位置/综述/任务、文件夹和加密用户配置；版本化写入与两库迁移 | migrations 7c3a4d8f457b、885f8642c463；SQLite/PG 脚本 |
| T02 | 标题必填、独立材料/收藏章节、子树详情与筛选、综述及历史 | test_material_topics、test_organization_jobs |
| T03 | 概念标题/独立正文、多标签及别名、稳定 ID/归档复核、主/关联位置与跨库建议 | test_workspace_improvements、test_point_reconciliation、test_cross_library |
| T04 | 持久树、人工维护/保护、显式生成、建议确认、幂等/取消/版本 guard、Celery 适配 | test_topics、test_organization_jobs；浏览器只读切换 |
| T05 | 先授权再 top-k、节点/库集合/文件夹范围、Wiki 范围及来源、删除与索引维护 | test_scoped_retrieval、test_cross_library；PG 跨库脚本 |
| T06 | 单层文件夹 CRUD/排序/库移动、自动开关默认关闭、单次手工跨库确认 | test_cross_library；新增浏览器流程 |
| T07 | 全局/当前库导航、多库 JSON/Markdown ZIP，文件夹/跨库来源，不含模型秘密 | test_workspace_improvements、test_user_models、test_cross_library；浏览器导出 |
| T08 | 即时示例、排序/详略、共用渲染、真实试生成/过期标记、不覆盖材料 | test_workspace_improvements；浏览器模板流程 |
| T09 | Fernet、掩码和独立删密钥、用户级所有 AI 入口、无付费回退、固定 embedding、轮换 | test_user_models、test_model_operations；PG 连续 worker 查询 |

## AC01–AC18 验收映射及限制

| 验收 | 自动化覆盖 |
| --- | --- |
| AC01 | 全导入入口空标题拒绝、追加多材料、收藏章节变更不改手工位置 |
| AC02 | 综述版本/来源/失败保留/来源删除遮蔽，更新 dirty |
| AC03 | 固定样例 3 点标题/正文/标签/来源及别名；真实模型质量另行验收 |
| AC04 | 固定 3 点 4 位置结构 + 跨库关闭只建议、开启/单次确认行为 |
| AC05 | 持久 API 读树及浏览器页签无生成副作用 |
| AC06 | 节点版本、防环、重挂、合并/删除保留知识和人工位置 |
| AC07 | 请求幂等、过期/取消中途不发布、模型/队列失败持久化 |
| AC08 | 子树范围与关联去重，返回真实来源库/材料 |
| AC09 | 多用户权限先于检索截断，联合 Wiki 规范集合及范围隔离 |
| AC10 | 自动开关再次关闭不新增自动关系，删除来源后目标不能读残留正文 |
| AC11 | 文件夹删除不删库、移出后查询成员即时改变，PG 实际验证 |
| AC12 | 多库/空库、ID/标签/别名/来源、原文选项和跨库引用、无凭据；未作海量性能基准 |
| AC13 | 示例不调用 AI，真实预览显式调用/不保存/过期提示及故障脱敏 |
| AC14 | 两用户 HTTP 与后台内容流水线各用自己的 provider 凭据；GET/导出不含密钥 |
| AC15 | 个人失败无部署付费回退，删除密钥后旧路由失效，删除默认后选 none |
| AC16 | SQLite/PG 旧标题/原文/摘要/知识点 ID 保留，重整归档/人工复核 |
| AC17 | 原有账号、模板、分页、合并/取消、统计、Wiki 等全量回归 |
| AC18 | 桌面/移动导航、模板无横向溢出、模型/文件夹/范围/跨库操作可达 |

未验收的外部链路：真实供应商模型语义质量/费用、真实 Jina/OCR、真实 Chroma 索引重建及 Redis broker→Celery worker 运行链路；未将模型替身或接口 200 视为上述外部验收。端到端真实浏览器→真实 API 的联合会话未单独执行，当前是浏览器模拟 API 加后端真实专用数据库测试。所有这些限制与代码功能状态分开记录。

## 后续演进项

- 完整知识图谱、自动冲突发现和知识缺口补全
- 多端同步与团队协作
- SaaS 计费、组织级多租户/RBAC、第三方开放平台
- 单体到微服务拆分、ChromaDB 到 pgvector 的生产迁移
- CI 流水线及更完整的组件级测试

这些内容不属于本次约定的现有版本功能补齐范围。当前继续保持应用服务、API、领域模型和基础设施的既有分层。
