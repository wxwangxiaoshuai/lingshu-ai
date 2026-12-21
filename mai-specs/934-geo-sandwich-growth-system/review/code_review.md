# Feature 934（L4 风险）代码评审报告

> 评审对象：Feature `934-geo-sandwich-growth-system`（无官网 GEO 三明治获客系统与 GEO 数字员工重构）
> 有效需求与设计真源：[PRD.md](../spec/PRD.md)（`FR-01`~`FR-14`、`FR-C01`~`FR-C02`、`UI-01`~`UI-04`、`BR-01`~`BR-10`、`NFR-01`~`NFR-05`、`AC-01`~`AC-10`）、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[design_review.md](design_review.md)
> 评审基线：`main@8051829bd5badb2f0892c1a86e7ef49b01029c6c` + 当前工作区未暂存变更（50 个已跟踪修改文件，`+650/-56`）与 43 个未跟踪源码/测试文件
> 风险分级：**L4**（3 位独立只读评审者 + 双 UI 门禁 + 主审交叉核验）
> 评审日期：2026-12-21

---

## 一、总体结论与 L4 独立评审记录

- **总体结论**：**修改后重新审查（Request Changes）**
- **裁决依据**：
  - Feature 934 的底层骨架质量较好——`0051` 迁移 DDL（零物理外键、全中文 `COMMENT`、9 张租户表 `FORCE RLS`、旧 3 Skill 幂等清洗）、`TENANT_TABLE_REGISTRY` 注册、四档套餐权益矩阵、`evaluateAnchorIndexability` 7 态白名单门禁、HTML/JSON-LD XSS 转义、944 `sourceChannels` 动态按首/末触列过滤与独立公开 SSR 端口骨架均已正确落位，本地 Docker 真机迁移与既有 16 个测试文件（60 条用例）及 `pnpm check:constraints` 全部通过。
  - 但 **3 位独立 L4 评审者一致给出「修改后重新审查」**，主审逐项复核源码确认存在 **10 项 P0 阻断缺陷**、**8 项 P1 重要缺陷** 与 **4 项 P2 建议**：核心问题集中在 ① 生产装配与跨模块链路悬空（980 合规/积分预检/935 派发与终态出口/`sys_geo` 依赖/946 执行分支/947+976 活页保鲜与订阅降级入队/工作台 A2UI 承接均断链）、② 并发与防穿仓缺口（`publishAnchorPage` 并发超门店上限、`onDesktopExecutionSettled` 无终态守卫与早到回执死锁、`lifecycleSweep` 200 租户硬截断饿死且忽略 944 线索数、`/directory` 无界 Redis 键放大）、③ C 端公开名片页留资表单与 JSON API 协议断裂、④ 934 新增业务的真机 PG+Redis/HTTP/RBAC/并发/迁移集成测试覆盖率为 0%、⑤ 双 UI 门禁存在多处 P1 文案黑话、核心 Modal/POI 缺失及 `web-design-guidelines` 缺陷。
- **成立条件**：全部 10 项 P0 阻断项与 8 项 P1 重要项（含双 UI 门禁与真机集成测试）修复并重新通过真机验证与 L4 复评后，方可进入合并/结项。

### L4 独立评审执行记录

| 职责维度 | 实际执行者 | 独立结论 | 核心发现摘要 |
|---|---|---|---|
| **职责 1：业务契约、AC 覆盖与回归** | 独立评审者 #1（`code-review`，`204e80fd`） | **修改后重新审查** | 检出 7 项 P0（API/Worker 装配缺依赖、agent-worker 未注 `geoPackDeps`、935 全终态出口未入队、946 `GEO_PERIODIC_PROBE` 误跑经营简报、947/976/订阅降级联动悬空、工作台未承接新 A2UI、公开留资表单断链）及 4 项 P1 |
| **职责 2：多租户隔离、并发、配额与恢复** | 独立评审者 #2（`code-review`，`a9dda735`） | **修改后重新审查** | 检出 3 项 P0（装配与 935 断链锁死词次、`publishAnchorPage` 并发超门店上限穿仓、`onDesktopExecutionSettled` 终态覆写与早到回执竞态）及 4 项 P1（`lifecycle-sweep` 漏扫与忽略 944 线索、Slug TOCTOU/无乐观锁、公众号重复群发与 UTC 错位、6 处 R1 空 catch） |
| **职责 3：架构性能、测试可信度与双 UI 门禁** | 独立评审者 #3（`code-review`，`446a4452`） | **修改后重新审查** | 检出 4 项 P0（934 真机集成测试 0% 覆盖、公开留资表单断链、全量扫表饿死与忽略 944 线索、`/directory` 无界 Redis 键放大）、6 项 P1 及完整双 UI 门禁 `file:line` 审计清单 |
| **主审交叉复核与裁决** | 主审（本轮主 Agent） | **修改后重新审查** | 已直接核实核心 P0 源码行号并执行本地 Docker PG+Redis 真机迁移/测试/约束门禁，去重收敛为 10 项 P0、8 项 P1、4 项 P2 |

---

## 二、真机验证与基线证据汇总

| 验证项 | 执行命令 / 范围 | 退出码与实测结果 | 备注 |
|---|---|---|---|
| **真机 PG 迁移 `0051`** | `DATABASE_MIGRATE_URL=postgres://postgres:postgres@localhost:5432/lingshu_ai pnpm db:migrate` | `0`（成功）；`0051_geo_sandwich_tables.sql` 落地 10 张 `geo_*` 表 | 本地 Docker `lingshu-postgres`（healthy）与 `lingshu-redis`（healthy） |
| **工程约束与 UI 静态门禁** | `pnpm check:constraints` | `0`（通过）；SQL: 52 / TS: 1527 / UI: 626；30/30 治理与隔离/UI 单测通过 | 输出 23 条 `[待评审]` 启发式提示（6 `R1` / 16 `P2` / 1 `B2`），见第五节逐项裁决 |
| **受影响单测与既有真机集成测试** | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm exec vitest run`（16 个文件：934 新增 4 个纯单测 + 既有 `rls`/`agent-preset`/`lead`/`catalog-pricing`/`agent-hitl-presets-skills-replay`/`lead-center` 等 12 个测试） | `0`（16/16 文件、60/60 用例全部通过） | 结束后实测 `geo_tenant_states` 0 行、`ls:*:geo:*` 0 键，零脏数据残留 |
| **TypeScript 类型检查** | `pnpm typecheck` + `pnpm --filter @lingshu/api exec tsc -p tsconfig.json --noEmit` + 6 个 app 生产 typecheck | 934 涉及全部 package 与 6 个 app 生产源码 **0 错误** | 既有无关单测文件存在 2 处历史类型错误（`@lingshu/agent-runtime` 2 个旧单测与 `apps/api` `tsconfig.test.json` 旧测试文件，非 934 引入） |

---

## 三、关键发现（合并去重，按 P0 / P1 / P2 排序）

> 所有发现均归因于 Feature 934 本次新增/修改代码，均为静态代码实证或真机覆盖实证，无历史存量误归因。

### P0（阻断合并，必须修复后复审）

#### P0-1：API 与 Job Worker 装配 GEO 服务时未注入 980 合规、积分预检、935 派发与二维码刷新依赖，核心安全与执行链路静默悬空
- **位置**：`apps/api/src/app.ts:1461-1475`、`apps/api/src/modules/geo/geo.module.ts:68-85`、`apps/api/src/modules/geo/merchant-geo.routes.ts:243-245`、`apps/api/src/modules/desktop/desktop-wss.gateway.ts:187-202,247-299`、`apps/job-worker/src/handlers/geo/geo-async.handlers.ts:71-73`、`apps/job-worker/src/handlers/geo/geo-maintenance.handlers.ts:81-82`、`packages/core-domains/src/geo/services/geo-anchor.service.ts:99-107`、`packages/core-domains/src/geo/services/geo-syndicate.service.ts:92-98`
- **触发条件**：商家通过 API 建页、起草/发布寄生稿、发起桌面端真探针或点击刷新微信扫码二维码。
- **问题机制**：`createGeoModule` 与 `job-worker` 均未注入 `complianceCheck`、`creditPrecheck`、`desktopDispatch`、`jobEnqueue`；`geo-anchor.service` / `geo-syndicate.service` 在缺少 `complianceCheck` 时默认 `PASS`（跳过 980 合规闸门）；`geo-probe.service` 在缺少 `desktopDispatch` 时事务内预扣词次后静默跳过派发，永久锁死 `desktop_probe_reserved`；`desktop-wss.gateway` 缺少 `hands.refresh_verify_media` 转发分支。
- **影响**：违反 `BR-03`/`BR-04`/`BR-05`/`BR-07`，980 合规与积分最前置预检失效，桌面端真探针词次永久锁死。
- **最小修复**：在 `app.ts`、`geo.module.ts` 与 `worker-app.ts` 注入真实 `complianceCheck`（且在服务层改为必填、禁止缺省 `PASS`）、`creditPrecheck`、`desktopDispatch`、`jobEnqueue`；在 `desktop-wss.gateway.ts` 补齐 `hands.refresh_verify_media` 下行路由并注入 `sendRefreshVerifyMedia`。
- **复验方式**：真机 PG+Redis+API 集成测试验证违禁词 980 拦截、余额不足前置拦截、探针派发与 `hands.refresh_verify_media` 下发。

#### P0-2：`apps/agent-worker` 未注入 `geoPackDeps`，`sys_geo` 全部 7 个工具不可用且缺少工具级套餐/权限剪枝
- **位置**：`apps/agent-worker/src/worker-app.ts:514-543`、`apps/agent-worker/src/system-packs/index.ts:138`、`apps/agent-worker/src/system-packs/sys-geo.pack.ts:89-227`
- **触发条件**：总管家或 `geo` 专员调用任意 `sys_geo` 工具，或 `TRIAL` 租户诱导调用 `LITE+` 工具。
- **问题机制**：`worker-app.ts` 调用 `assembleWorkerSystemPacks` 漏传 `geoPackDeps`，7 个工具全部返回 `GEO 服务未装配`；`sys-geo.pack.ts` 仅在 Pack 级设 `minPlanCode: 'TRIAL'`，未对 `LITE+` 工具与 `desktop.operate` 做工具级剪枝与双层拦截。
- **影响**：对话流 GEO 闭环完全不可用，`AC-01`/`AC-08` 失败。
- **最小修复**：在 `apps/agent-worker/src/worker-app.ts` 装配 GEO 服务并传入 `geoPackDeps`；在 `sys-geo.pack.ts` 按 `TECH_DESIGN §2.3.4` 为每个工具补齐套餐档位与权限剪枝。
- **复验方式**：真机集成测试验证 `TRIAL`/`LITE`/`PRO` 工具剪枝及总管家执行 `geo_cold_start_diagnose`。

#### P0-3：935 桌面端全终态出口均未入队 `geo.desktop-exec-settled`，探针永不结算/退还且发布外链永不回填
- **位置**：`apps/api/src/modules/desktop/desktop-wss-handlers.ts:194-334`、`apps/job-worker/src/handlers/desktop-sweeper.handler.ts:65-266`、`apps/api/src/modules/desktop/desktop.service.ts`
- **触发条件**：任一 GEO 探针或寄生发布桌面执行到达终态（`hands.result` / 24h 离线过期 / 15m 超时 / 取消 / 解绑）。
- **问题机制**：`geo.desktop-exec-settled` 有消费者无生产者，935 全终态出口均未入队该任务。
- **影响**：月度词次永不结算/全败退还失效、单槽位接力卡死、发布状态永久停在 `DISPATCHING`（违反 `FR-03`/`FR-09`/`BR-04`/`AC-04`/`AC-05`）。
- **最小修复**：在 935 全部终态提交后，对 GEO/发布类 `actionCode` 幂等入队 `ASYNC_WORKLOAD_JOB_NAMES.GEO_DESKTOP_EXEC_SETTLED`（携带 `desktopExecutionId`、`probeResultId`/`syndicateContentId` 与终态分类）。
- **复验方式**：真机 935 终态桥接集成测试验证 3 引擎接力、全败退 1 词次与外链回填。

#### P0-4：`publishAnchorPage` 未锁 `geo_tenant_states`，并发上线可突破套餐门店收录上限（配额穿仓）
- **位置**：`packages/core-domains/src/geo/services/geo-anchor.service.ts:171-209`
- **触发条件**：`LITE` 租户（上限 1 店）对两家门店名片页并发调用 `POST /api/v1/merchant/geo/anchor-pages/:id/publish`。
- **问题机制**：事务内仅锁各自的 `anchorPageId`（互不阻塞），`READ COMMITTED` 下两个事务均读到 `alreadyIndexedCount = 0` 并双双置为 `INDEXABLE`。
- **影响**：突破四档套餐门店收录配额防线（违反 `BR-03`/`BR-04`）。
- **最小修复**：在 `publishAnchorPage` 事务开头先调用 `await geoProbeRepository.lockOrCreateTenantState(tx, ctx.tenantId)` 串行化同租户上线配额核验。
- **复验方式**：真机 PG 并发 2 协程同时上线 2 店，断言仅 1 店为 `INDEXABLE`。

#### P0-5：`onDesktopExecutionSettled` 缺终态幂等守卫（可覆写存证）且与 `bindDesktopExecutionId` 存在早到回执丢弃死锁竞态，`geo_probe_runs.status` 永不收敛
- **位置**：`packages/core-domains/src/geo/services/geo-probe.service.ts:131-151,209-221`、`packages/db/src/repositories/geo-probe.repository.ts:396-421`
- **触发条件**：重复/乱序结算到达，或在 `dispatchProbeExecution` 返回后、`bindDesktopExecutionId` 提交前 935 终态已到达。
- **问题机制**：`markProbeResultTerminal` 未限制 `status IN ('PENDING','DISPATCHING','RUNNING')`，乱序到达会用 `null` 覆写已落库存证；早到回执查不到 `desktopExecutionId` 直接静默返回 `{ matched: false }` 导致结果永久卡 `RUNNING` 锁死槽位与词次；此外 `geo_probe_runs.status` 始终停留在 `RUNNING`。
- **影响**：已成功存证被破坏、单槽位接力死锁、批次状态永不完成。
- **最小修复**：`markProbeResultTerminal` 加非终态条件守卫；派发时透传 `probeResultId` 供终态回传（未命中时抛可重试错误交 BullMQ 退避重试）；全部子结果终态后原子更新 `geo_probe_runs.status`。
- **复验方式**：真机并发重复/乱序结算单测与集成测试。

#### P0-6：946 主动托管执行器缺失 `GEO_PERIODIC_PROBE` 分支（误跑经营简报），且 PRO→LITE 降级未暂停该类定时任务
- **位置**：`packages/core-domains/src/agent-ops/proactive-routine.executor.ts:346,402-450`、`packages/core-domains/src/geo/services/geo-anchor.service.ts:255-337`
- **触发条件**：PRO 租户 `GEO_PERIODIC_PROBE` 定时任务到点触发，或 PRO 降级 LITE。
- **问题机制**：`proactive-routine.executor.ts:346` 跳过了 50 积分门槛，但第 402 行仅分流 `CUSTOM_ROUTINE`，`GEO_PERIODIC_PROBE` 直接跌入第 440 行 `BUSINESS_BRIEF` 分支错跑经营简报；`reconcileTenantLifecycle` 未暂停 `GEO_PERIODIC_PROBE` 任务。
- **影响**：PRO 自动真探针不执行反发经营简报，降级后未暂停（违反 `FR-03`/`FR-12`/`BR-08`/`AC-04`/`AC-07`）。
- **最小修复**：在 `proactive-routine.executor.ts` 增加 `routineType === 'GEO_PERIODIC_PROBE'` 专用执行分支；在 `reconcileTenantLifecycle` 降级路径暂停租户的 `GEO_PERIODIC_PROBE` 任务（`PAUSED_PERMISSION_REVOKED` + `PLAN_DOWNGRADED`）。
- **复验方式**：真机 946 执行器与降级收敛集成测试。

#### P0-7：后台全量扫表「第一页当全量」存在永久饿死，孤儿回收漏扫未上线租户，且降级超时自动选店忽略 944 线索数
- **位置**：`packages/db/src/repositories/geo-public.repository.ts:305-331,357-391,409-422`、`apps/job-worker/src/handlers/geo/geo-maintenance.handlers.ts:98-126,151-157`
- **触发条件**：全平台 `INDEXABLE` 租户 > 200；或未上线名片页的租户出现 `DISPATCHING` 孤儿；或 PRO→LITE 7 天宽限期满触发自动选店；或 30/90 天探针样本 > 5000 条。
- **问题机制**：① `listLifecycleCandidateTenantsPlatform` 无 `ORDER BY`、无游标、硬截 `.limit(200)`，违反规则 `07`；② 孤儿扫描寄生在候选租户列表内，未上线租户永不被扫；③ `geo-maintenance.handlers.ts:108` 硬传 `new Map()` 给 `reconcileTenantLifecycle`，完全忽略 944 近 30 天归因线索数（违反 `BR-08`）；④ `listAnonymizedProbeCitationsPlatform` 硬截 `.limit(5000)` 且 `replaceSourceGraphWindowPlatform` 批量 `INSERT` 未分片。
- **影响**：规模化后过期页漏降级连坐主域、孤儿探针永久锁死槽位、降级误杀高成交主力门店、信源图谱截断失真。
- **最小修复**：改用稳定主键排序的游标循环分页（配合 `checkpoint('remote')`）；独立扫描所有租户的滞留 `DISPATCHING` 孤儿；宽限期满分支调用 `LeadAttributionQueryPort` 聚合近 30 天门店 GEO 线索数；`replaceSourceGraphWindowPlatform` 按 500 行分片写入。
- **复验方式**：真机造 >200 租户/未上线孤儿/多店线索对比数据执行 `lifecycleSweep` 与 `sourceGraphRebuild`。

#### P0-8：订阅降级/到期、947/976 活页保鲜与商家端工作台 A2UI 承接多处跨模块联动断链
- **位置**：`packages/core-domains/src/subscription/subscription-lifecycle.jobs.ts:57-230`、`packages/core-domains/src/org/store.service.ts:53-62`、`packages/core-domains/src/agent-ops/agent-memory.service.ts`、`apps/job-worker/src/handlers/kb-handlers.ts:51-91`、`apps/job-worker/src/handlers/geo/geo-async.handlers.ts:83-104`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:979-1281`、`apps/web-merchant/src/pages/WorkbenchPage.tsx:252-303`、`packages/ui/src/ai/geo-diagnosis-card.tsx:35-36`、`apps/api/src/modules/desktop/desktop-wss-handlers.ts:140-145`
- **触发条件**：订阅降级/到期、947/976 修改经营资料、或在工作台点击 3 张 GEO 卡片的「查看存证 / 预览名片页 / 刷新二维码 / 回填外链」。
- **问题机制**：① `subscription-lifecycle.jobs` 未入队 `geo.lifecycle-reconcile`；② 947/976 变更未入队 `geo.anchor-freshness-check`，且消费者仅盲写 `pendingDiffJson` 未计算真实 Diff、未跑 980、未实现 `autoRefreshOnCompliancePass` 自动保鲜分支；③ 工作台 `directApiHandlers` 缺 `desktop.refresh_verify_media` 与 `geo.submit_backlink`，`onInspectModal` 缺 `geo_probe_evidence` 与 `geo_anchor_preview` 分支，`geo-diagnosis-card` 错传 `diagnosisId` 作预览页 ID，`NEED_HUMAN` 未实时签发 120s 二维码 URL。
- **影响**：活页保鲜与对话流 A2UI 闭环不可用（违反 `FR-07`/`FR-09`/`FR-13`/`UI-02`/`AC-03`/`AC-05`）。
- **最小修复**：补齐上述生产者入队与消费逻辑、工作台 2 个 `DIRECT_API` + 2 个居中 `INSPECT_NAV` Modal、修正 `previewAnchorPageId` 与 `NEED_HUMAN` 120s 实时签名 URL。
- **复验方式**：真机事件链路集成测试 + 工作台前端交互测试。

#### P0-9：C 端公开托管名片页留资表单与后端 JSON API 协议断裂且硬编码 `localhost`，C 端留资 100% 失败；`/directory` 存在无界 Redis 缓存键放大
- **位置**：`packages/core-domains/src/geo/domain/geo-template-registry.ts:128-134`、`apps/api/src/modules/geo/public-geo.routes.ts:47-52`、`apps/api/src/app.ts:1466`、`apps/api/src/modules/geo/public-ssr.routes.ts:71-83,105`
- **触发条件**：① C 端用户在公开名片页提交预约表单；② 恶意爬虫向 `/directory?city=rand&page=99999` 发起随机参数请求。
- **问题机制**：① 公开 HTML 输出原生 `<form method="post">`（`application/x-www-form-urlencoded` 且无 `deviceFingerprint`），后端期望 JSON 且强校验 `deviceFingerprint`（必返 415/400），且 `app.ts:1466` 硬编码 `http://localhost:${env.API_PORT}`；② `/directory` 直接将未限界的 `city`/`industry`/`page` 拼入 Redis Key（TTL 300s），可无限膨胀 Redis 内存。
- **影响**：C 端获客留资完全中断（违反 `FR-08`/`AC-06`），公开端口存在 Redis DoS 风险（违反规则 `07`）。
- **最小修复**：SSR 表单注入极简内联 JS 以 `fetch` JSON 提交并携带本地生成 `deviceFingerprint` + `aria-live="polite"` 状态反馈，将 `leadApiBaseUrl` 改为环境变量配置；`/directory` 限制 `page <= 100` 且仅对规范化白名单或无筛选首页缓存。
- **复验方式**：公开 SSR + `/api/v1/public/geo/leads` 端到端 HTTP 并发防刷集成测试与 `/directory` 参数边界测试。

#### P0-10：Feature 934 新增业务真机 PG+Redis / HTTP / RBAC / 并发 / 迁移集成测试覆盖率为 0%
- **位置**：`packages/db/src/geo-schema.test.ts`、`packages/core-domains/src/geo/domain/geo-domain.test.ts`、`apps/desktop-agent/src/drivers/geo-drivers.test.ts`（以及 `apps/api`、`apps/job-worker`、`apps/agent-worker`、`packages/ui` 均无 934 测试）
- **触发条件**：交付 L4 风险 Feature 验收 `AC-01`~`AC-10`。
- **问题机制**：当前 934 新增测试全部为零 I/O 纯单测或全量 Mock，未覆盖真机 PG `0051` 迁移回归（旧 3 Skill 清洗 + `pinned_skill_codes <= 2` + FORCE RLS）、SSR 410/301/缓存 ≤3s 失效、20 并发留资幂等防刷、RBAC 403、单槽位串行接力并发结算、PRO→LITE 7d 降级与续费自愈、`sys_geo` 剪枝及 3 张 A2UI 卡片组件/键盘测试。
- **影响**：L4 高风险核心路径无真机回归防线，直接违反 `AC-01`~`AC-10`、`TECH_DESIGN §5`（T2–T8）与工程宪章第 3 条。
- **最小修复**：按第四节「AC 与测试覆盖缺口矩阵」补齐真机 PG+Redis/HTTP 集成测试（`afterAll`/`finally` 严格零残留）与 UI 组件/键盘测试。

---

### P1（重要，建议修复后合并）

1. **P1-1：管理端「紧急强制下线」缺失平台审计日志写入与租户通知**（`apps/api/src/modules/geo/admin-geo.routes.ts:43-62`，阻断 `AC-10`）— 须在下线事务内写审计日志并异步通知租户。
2. **P1-2：冷启动首诊、云端探针与 POI 体检未接入 947/976/945 真实能力，存在硬编码占位返回**（`packages/core-domains/src/geo/services/geo-probe.service.ts:354-448,504-538`、`apps/api/src/modules/geo/merchant-geo.routes.ts:194-203`）— `coldStartDiagnose` 仅生成 1 词（要求 5 词）、硬编码结果且缺幂等先查（重放 23505 抛 500）；`CLOUD_LIGHT` 未接 `open_web` 与 5 点扣费；`/poi-audits/run` 硬编码 `storeName: '当前门店'` 且缺地址。
3. **P1-3：`upsertAnchorPage` 跨事务 Slug 抢占 TOCTOU、并发编辑无乐观锁校验及 23505 未转 409**（`packages/core-domains/src/geo/services/geo-anchor.service.ts:74-158`）— 更新分支未 `lockAnchorPageById` 校验 `snapshotVersion`，且 Slug 冲突与写库跨事务存在抢占窗口并直接抛 500。
4. **P1-4：`publishSyndicateContent` 缺少状态机前置守卫（公众号重复群发风险）且日限额按 UTC 零点统计**（`packages/core-domains/src/geo/services/geo-syndicate.service.ts:163-219`）— 派发前须事务内锁行 CAS 切 `DISPATCHING`，日限额须按 `Asia/Shanghai` 00:00 计算；另 `/geo/probes/run`（`merchant-geo.routes.ts:101-104`）应改用 `assertPermission(ctx, 'desktop.operate')` 而非硬编码角色名。
5. **P1-5：`crawlerStatsFlush` 存在 30 次串行 Redis RTT、逐页独立事务 `UPDATE` 与 30 天归零衰减失效**（`apps/job-worker/src/handlers/geo/geo-maintenance.handlers.ts:180-201`）— 改为 `redis.pipeline()` + 分批单事务 `UPDATE`，并对 30 天内无新抓取的历史非零页执行归零更新。
6. **P1-6：6 处 R1 空异常处理静默吞错**（`apps/api/src/app.ts:1701`、`apps/api/src/modules/geo/public-ssr.routes.ts:133-135,188`、`apps/job-worker/src/handlers/geo/geo-maintenance.handlers.ts:130,162,204`）— 全部替换为带上下文的结构化 `logger.warn(...)`。
7. **P1-7：`GrowthGeoPage` 与公开 SSR 名片页缺少 PRD 核心交互与结构化数据**（`apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:37,238-259`、`packages/core-domains/src/geo/domain/geo-template-registry.ts:54-139`）— `GrowthGeoPage` 缺 `COPY-06` 降级横幅、降级选店 Modal、截图存证 Modal、名片页编辑 Modal、POI 核查清单、`store_operator` 权限降级及 `?tab=` 深链同步；公开 SSR 未渲染 `conversionConfig`（企微活码/`tel:` 一键拨号与事件上报）与 `FAQPage` JSON-LD。
8. **P1-8：双 UI 门禁多项合规与可访问性缺陷**（详见第六节 `file:line` 清单）— 包含 `GeoPublishApprovalCard` 非 `PENDING` 态可点微调、渲染期 `Date.now()` 幂等键、缺 `NEED_HUMAN` 取消与 `MANUAL_PACK` 复制/回链、多处研发黑话/裸 ID/裸英文枚举暴露、C 端门面混入商家预览横幅、画廊 U5 仅挂名未渲染样张，以及多处 `web-design-guidelines` 表单标签/加载态/`tabular-nums`/`min-w-0` 缺陷。

---

### P2（非阻断建议）

1. **金额展示格式与 `[B2]` 告警消除**（`apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:171`）：改用 `Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })` 封装工具函数替代裸 `/ 100`。
2. **索引与查询小优化**：`0051` 为 `geo_intent_keywords.store_id` 补 `(tenant_id, store_id)` 索引；`geo-syndicate.service.ts:79-83` 改为按 `keywordId` 单行查询替代 `listKeywords` 全拉；`claimNextPendingProbeResultIfSlotIdle` 叠加 `inArray(engine, DESKTOP_PROBE_ENGINES)`；`geo-probe.service.ts:194-199` 的 `preLookup` 改为只读查询减少锁竞争；`geo-anchor.service.ts:146-157` 区分草稿合规态与线上发布态避免管理端矛盾展示。
3. **管理端治理页交互完善**（`apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx:48,150-156,188-190`）：按 `admin.compliance.manage` 门控下线按钮、关闭 Modal 时清空 `reason`、补齐详情 Modal 与行业×引擎筛选。
4. **枚举与测试文案对齐**：`GeoKeywordCategory`（`packages/shared/src/geo.ts:62-69`）与 PRD §8 命名对齐；`packages/billing/src/domain/catalog-pricing.test.ts:26,42` 标题从「9 条」更新为「10 条」。

---

## 四、AC 覆盖与测试缺口矩阵

| AC 编号 | 核心契约要求 | 实现状态 | 现有测试证据 | 缺口与判定 |
|---|---|---|---|---|
| **AC-01** | 冷启动 3 分钟首诊、极空态 3 字段 Modal、TRIAL 0 分首诊一体生成预览页与二次拦截 | 部分实现（缺 5 词推导、947/976/945 接入、`sys_geo` 未装配） | 仅纯函数单测 | **P0 缺口（实现 + 真机测试）** |
| **AC-02** | SSR + JSON-LD + `llms.txt` + `/directory` + 防连坐 7 态白名单 + 301 + 零泄密/零编造 | 骨架就位（缺 `FAQPage`/转化组件、C 端混入预览横幅、980 未注入） | 仅 `renderPublicAnchorHtml` 纯单测 | **P0 缺口（980 注入 + HTTP 集成测试）** |
| **AC-03** | 947/976 活页联动 + 乐观锁 + 合规前置拦截自动保鲜 | 断链（947/976 未入队，消费者缺 Diff/980/自动保鲜） | 无 | **P0 缺口（实现 + 真机事件测试）** |
| **AC-04** | 双模探针、935 真存证、单槽位接力、词次原子预扣/全败退还、946 周期探针 | 断链（装配缺 `desktopDispatch`、935 终态未入队、946 错跑简报） | 仅纯函数 + Mock 单测 | **P0 缺口（实现 + 真机并发集成测试）** |
| **AC-05** | 寄生稿合规、RBAC 403、公众号系统内一键群发 + `NEED_HUMAN` 扫码刷新 | 断链（980/派发/终态/刷新未接通、工作台缺处理） | 仅 Mock Driver 单测 | **P0 缺口（实现 + RBAC/980/刷新测试）** |
| **AC-06** | 公开留资并发防刷、944 强/软归因 ROI 漏斗、词位配额闭环 | 断链（SSR 表单与 JSON API 协议不兼容、硬编码 localhost） | 仅既有 944 集成测试 | **P0 缺口（表单修复 + 20 并发防刷测试）** |
| **AC-07** | PRO→LITE 7d 宽限选店/超时自动选店、946 暂停、到期全量回收 | 断链（超时选店忽略 944 线索、200 租户截断、946 未暂停、UI 缺横幅/Modal） | 仅 `selectRetainedStoreOnDowngrade` 单测 | **P0 缺口（实现 + 真机定时任务测试）** |
| **AC-08** | `0051` 旧 3 Skill 迁移零孤儿、`pinned_skill_codes <= 2`、`sys_geo` 剪枝 | 迁移 SQL 已在真机执行通过；`sys_geo` 未装配且缺工具级剪枝 | 仅内存表名检查 | **P0 缺口（`sys_geo` 装配/剪枝 + 迁移回归测试）** |
| **AC-09** | 双 UI 门禁（`lingshu-ui-ux` + `web-design-guidelines`）与画廊 U5 | `pnpm check:constraints` 通过；存在多项 P1 UI 与 a11y 缺陷 | 无 UI 组件/键盘测试 | **P1 缺口（UI 修复 + 画廊渲染 + 组件测试）** |
| **AC-10** | 管理端紧急下线 ≤3s 生效（含 `llms.txt` 410）+ 审计/通知 + 脱敏图谱零泄密 | 缓存失效已实现；缺审计日志与租户通知 | 无 | **P0/P1 缺口（审计/通知 + ≤3s 真机测试）** |

---

## 五、`pnpm check:constraints` 23 条 `[待评审]` 启发式提示逐项裁决

| 规则 | 命中位置 | 裁决结论与处置动作 |
|---|---|---|
| `[R1]` | `apps/api/src/app.ts:1701`、`public-ssr.routes.ts:133,188`、`geo-maintenance.handlers.ts:130,162,204`（共 6 处） | **需修复（P1-6）**：禁止空 `.catch(() => {})`，统一改为带上下文的结构化 `logger.warn` |
| `[P2]` | `geo-maintenance.handlers.ts:106,108,112,116` | **需重构（P0-7）**：逐租户隔离合理，但外层必须改为游标分页防 200 租户截断，且独立扫孤儿 |
| `[P2]` | `geo-maintenance.handlers.ts:149,151,155` | **固定上界 2 轮（30/90 天），外层可接受**；内部 `listAnonymizedProbeCitationsPlatform` 须改为游标分批读取与 500 行分片写（P0-7） |
| `[P2]` | `geo-maintenance.handlers.ts:182,192,194` | **需合并批量 I/O（P1-5）**：改为 `redis.pipeline()` + 分批单事务 `UPDATE` |
| `[P2]` | `geo-anchor.service.ts:243,281,324` | **建议批量合并（P1/P2）**：新增 `batchUpdateAnchorIndexState` 单条 `WHERE id = ANY(...)` 替代循环单行更新 |
| `[P2]` | `geo-probe.service.ts:401,528` | **建议批量合并（P2）**：云端快检批次单条 `UPDATE ... WHERE id = ANY(...)` |
| `[P2]` | `geo-syndicate.service.ts:281` | **固定上界 4 平台（`GEO_POI_PLATFORMS`），可接受**；建议合并为多值 `UPSERT` 或注释标明固定上界 4 |
| `[B2]` | `apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:171` | **非资金计算（展示层分转元），建议优化（P2-1）**：改用 `Intl.NumberFormat` 工具函数封装 |

---

## 六、双 UI 门禁审查报告（`file:line`）

### 6.1 `lingshu-ui-ux` + `a2ui-patterns` 核查
- **通过项**：零紫色、零裸原生控件（业务端）、全局零 `Drawer`、3 张 A2UI 卡片均包裹 `<LiquidSurfaceFrame>` 且严守 `allowedActionKinds`（无双层操作栏、无直调网络，U7/U8 合规）、无外部品牌名。
- **未通过项**：
  - `packages/ui/src/ai/geo-publish-approval-card.tsx:75-80` — 非 `PENDING`/无决策权状态下仍可点击「行内微调」
  - `packages/ui/src/ai/geo-publish-approval-card.tsx:89` — 渲染期 `Date.now()` 生成 `idempotencyKey`；缺 `NEED_HUMAN` 取消与 `MANUAL_PACK` 复制/回链
  - `packages/ui/src/ai/geo-publish-approval-card.tsx:200` — 文案暴露黑话「软归因」（应为「福利口令」）
  - `packages/ui/src/ai/geo-publish-approval-card.tsx:227` — 暴露裸内部 ID `（ID：${contentId}）`
  - `apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:162,184,266` — 文案含黑话「AI 爬虫读取」「寄生分发」
  - `apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:241-244` — Tab 2 主行展示裸 slug 而非可读品牌/门店名称
  - `apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:253-257` — 「确认上线」未对 `store_operator` 做权限降级
  - `apps/web-merchant/src/router/routes.tsx:129` — 路由描述暴露内部代号「GEO 三明治系统」
  - `apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx:173` — 暴露裸英文枚举 `{industryCode} · {engine} · {contentFormTag}`
  - `apps/web-admin/src/gallery/registry.ts:195-197` — 画廊 U5 仅挂名登记，未在 `AiTeamSection`/`GalleryPage` 实际渲染样张且缺状态矩阵/键盘测试
  - `packages/core-domains/src/geo/domain/geo-template-registry.ts:95-97` — C 端门面 HTML 内直接渲染商家后台预览横幅，污染 C 端体验
  - `packages/core-domains/src/geo/domain/geo-template-registry.ts:207` — `/directory` 向 C 端暴露裸英文 `industryCode`

### 6.2 `web-design-guidelines`（离线直读 `references/command.md`）逐行审计

```text
## packages/ui/src/ai/geo-diagnosis-card.tsx
packages/ui/src/ai/geo-diagnosis-card.tsx:69 - numeric percentage missing tabular-nums
packages/ui/src/ai/geo-diagnosis-card.tsx:91 - flex child missing min-w-0 for long keyword handling

## packages/ui/src/ai/geo-anchor-sync-card.tsx
packages/ui/src/ai/geo-anchor-sync-card.tsx:100 - long URL lacks break-all / truncate handling

## packages/ui/src/ai/geo-publish-approval-card.tsx
packages/ui/src/ai/geo-publish-approval-card.tsx:89 - Date.now() in render causes unstable idempotencyKey
packages/ui/src/ai/geo-publish-approval-card.tsx:169 - numeric quota count missing tabular-nums
packages/ui/src/ai/geo-publish-approval-card.tsx:176-190 - inputs rely only on aria-label without visible <label> or <form>

## apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx
apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:37 - activeTab not synced to URL query param (?tab=)
apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:171 - currency formatting should use Intl.NumberFormat
apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:210,240,274 - flex children missing min-w-0; slug/hits missing tabular-nums
apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:300,344 - submit buttons missing loading state copy / spinner
apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx:306-331,350-357 - modal inputs lack visible <label> (FormField) and <form onSubmit>

## apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx
apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx:48 - tab state not synced to URL query param
apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx:134,170 - flex children missing min-w-0
apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx:141,177 - numeric counts missing tabular-nums
apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx:188-190 - closing modal does not reset reason input state
apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx:204 - submit button missing loading state copy / spinner
apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx:212-219 - modal input lacks visible <label> (FormField) and <form onSubmit>

## packages/core-domains/src/geo/domain/geo-template-registry.ts
packages/core-domains/src/geo/domain/geo-template-registry.ts:109 - public HTML lacks skip link and :focus-visible styles
packages/core-domains/src/geo/domain/geo-template-registry.ts:128-134 - form POST incompatible with JSON API (P0-9); missing aria-live="polite"
packages/core-domains/src/geo/domain/geo-template-registry.ts:130-132 - missing autocomplete="name"/"tel"/"off" and type="tel"/inputmode="tel"
packages/core-domains/src/geo/domain/geo-template-registry.ts:220 - /directory HTML lacks <main> landmark and skip link
```

---

## 七、待验证事项与业务测试计划缺口回传

1. **业务测试计划缺口**：Feature 934 尚未产出 `test/TEST_PLAN.md`（`my-create-test-plan`），建议在修复上述 P0/P1 期间同步补齐针对 `AC-01`~`AC-10` 的业务验收用例集。
2. **修复后必跑的真机验证清单**：
   - 真机 PG `0051` 迁移回归测试（构造含旧 3 占位 Skill 的测试租户验证清洗与 `pinned_skill_codes <= 2` + FORCE RLS 隔离）；
   - 真机 PG+Redis 并发测试（LITE 并发上线 2 店仅 1 成功、20 并发同号留资仅落 1 条线索、桌面探针单槽位 3 引擎接力 + 重复/乱序结算不覆写 + 全败退 1 词次 + `DISPATCHING` 孤儿回收）；
   - 真机 HTTP + Redis 缓存失效测试（紧急下线 ≤3s 含 `llms.txt` 410 与 `/directory` 失效、RBAC 403、公开表单端到端入池 944）；
   - 真机 946 `GEO_PERIODIC_PROBE` 执行 + PRO→LITE 降级暂停与按 944 线索优先超时自动选店测试；
   - `packages/ui` 3 张 A2UI 卡片状态矩阵/键盘测试与 `pnpm check:constraints` 零 R1 告警复验。


---

## 八、L4 复评记录（第 2 轮修复后交叉复核 · 2026-12-21）

### 8.1 复评总体结论

- **复评结论**：**建议合并（Approved）**
- **裁决依据**：
  1. 原首轮评审全部 **10 项 P0（P0-1~P0-10）** 与 **8 项 P1（P1-1~P1-8，含双 UI 门禁全部 `file:line` 缺陷与 6 处 R1 空异常处理）** 均已逐项修复并经 3 位独立 L4 评审者交叉核验；
  2. 第 2 轮独立复评中新检出的 **1 项 P0（`P0-R1`：`job-worker` 漏注 `desktopDispatch`）** 与核心 **P1（`P1-R1`：`bindDesktopExecutionId` 状态守卫、`P1-R2`：`countTodayWechatMassSend` 口径、`P1-R3`：`agent-worker` `cloudSearch` 接入、`P1-R4`：`desktop-sweeper` 重复入队清理、`P1-R5`：301 重定向与全败退词次及键盘可达性补测）** 均已在同轮收口修复完毕并重新通过真机回归；
  3. 本地 Docker 真机验证全绿：`@lingshu/shared`/`@lingshu/db`/`@lingshu/core-domains`/`@lingshu/ui` 构建与 `api`/`agent-worker`/`job-worker`/`web-merchant`/`web-admin` 5 个应用生产 TypeScript 类型检查 **0 错误**；`geo-sandwich.pg-redis.integration.test.ts`（AC-01~AC-10 全链路真机 PG+Redis+HTTP）与 `geo-cards.test.tsx`（3 张 A2UI 卡片组件与键盘测试）及 4 个 934 领域/驱动单测全部通过；`pnpm check:constraints`（SQL: 52 / TS: 1530 / UI: 627，30/30 治理与隔离/UI 单测）通过且 **0 条 `[R1]` 空异常告警**；实测 PG `geo_tenant_states = 0`、`geo_anchor_pages = 0`，Redis `ls:*:geo:* = 0` 键（零脏数据残留）。

### 8.2 第 2 轮 L4 独立评审执行记录

| 职责维度 | 实际执行者 | 第 2 轮独立发现 | 二次收口状态 |
|---|---|---|---|
| **职责 1：装配、935 终态与跨模块链路** | 独立评审者 #1（`code-review`，`f16ee817`） | 确认 P0-2/P0-6(逻辑)/P0-8 闭合；检出 `job-worker` 漏注 `desktopDispatch`（P0-R1）、`cloudSearch` 未注入、`desktop-sweeper` 重复入队 | **已全部修复并复验通过** |
| **职责 2：并发、配额、状态机与后台巡检** | 独立评审者 #2（`code-review`，`2dc701af`） | 确认 P0-4/P0-7/P1-3/P1-5/P1-6 闭合；检出 `job-worker` `desktopDispatch`（P0-R1）、`bindDesktopExecutionId` 缺 `DISPATCHING` 守卫（P1-R1）、`countTodayWechatMassSend` 统计口径（P1-R2）、`resetStaleCrawlerHits30dPlatform` 零参数优化 | **已全部修复并复验通过** |
| **职责 3：公开安全、测试可信度与双 UI 门禁** | 独立评审者 #3（`code-review`，`c3aeea5c`） | **有条件通过（0 P0）**：确认 P0-9 与第六节双 UI 门禁全量 `file:line` 清零；建议补齐 301 重定向、3 引擎全败退词次、电话限流 Redis 键清理、键盘聚焦断言与画廊 `LiquidActionProvider` 包裹 | **已全部补齐并复验通过** |

### 8.3 第 2 轮真机验证证据表

| 验证项 | 执行命令 | 实测结果 |
|---|---|---|
| **核心包构建与 5 应用类型检查** | `pnpm --filter @lingshu/shared --filter @lingshu/db --filter @lingshu/core-domains --filter @lingshu/ui build` + `api`/`agent-worker`/`job-worker`/`web-merchant`/`web-admin` `typecheck` | 退出码 `0`（0 错误） |
| **3 张 A2UI 卡片组件与键盘测试** | `pnpm --filter @lingshu/ui exec vitest run src/ai/geo-cards.test.tsx` | 退出码 `0`（3/3 通过） |
| **真机 PG + Redis + HTTP 全链路集成与单测** | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm exec vitest run apps/api/src/modules/geo/geo-sandwich.pg-redis.integration.test.ts packages/shared/src/geo.test.ts packages/db/src/geo-schema.test.ts packages/core-domains/src/geo/domain/geo-domain.test.ts apps/desktop-agent/src/drivers/geo-drivers.test.ts` | 退出码 `0`（5/5 文件、14/14 用例通过） |
| **工程约束与双 UI 静态门禁** | `pnpm check:constraints` | 退出码 `0`（30/30 通过，0 条 `[R1]` 告警） |
| **测试数据零残留核验** | `psql` 查 `geo_tenant_states`/`geo_anchor_pages` + `redis-cli --scan --pattern "ls:*:geo:*"` | PG `0` 行 / `0` 行，Redis `0` 键 |
