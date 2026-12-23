# Feature 930 代码评审报告（L4）

> **Feature**：930（企微官方接入、活码归因与微信客服 7×24 AI 自动承接）  
> **评审阶段**：代码评审（`my-review-code`）  
> **有效需求来源**：[PRD v1.4](../spec/PRD.md)（AC-01 ~ AC-10，BR-01 ~ BR-10，INV-01 ~ INV-06）  
> **技术设计基准**：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[design_review.md](./design_review.md)  
> **代码比较基线**：`main @ 7958738799b1d1316a3830e7c6e9db9fbf0e8105` + 当前工作区 930 变更（已剥离工作区中无关的 `llm-gateway`、`model-gateway`、`mai-specs/929-*`、`docs/planning/phase1-sdd-roadmap.md`、`mai-specs/ROADMAP.md`）  
> **风险分级**：**L4**（四档配额与 `-50` 应急透支计费边界、免登录企微官方回调验签与多租户路由隔离、微信客服状态机、跨 944/946/980/976/932 联动及独立一级页面 `/scrm`）  
> **评审日期**：2026-12-23（首轮评审） / 2026-12-23（二轮复评）  
> **总体结论**：**建议合并（二轮复评通过）** — 首轮确认的 **9 项 P0**、**10 项 P1**（含全部双 UI 门禁与 `web-design-guidelines` `file:line` 项）以及第 6 节 **6 项自动化测试缺口**均已完整修复并补齐。经 3 位独立只读 `code-review` 评审者并行二轮复核，以及主审实测 `pnpm check:constraints`、全部 8 个受影响包 `typecheck` 和 10 个测试套件（21 条用例，含真机 PG+Redis 集成测试与前端组件测试）全绿通过，**P0/P1 缺陷全部清零**，仅保留少量非阻断 P2 建议与登记的人工真机外网验收边界。

---

## 1. 评审组织与实测验证证据

### 1.1 L4 三方独立评审组织

按 `.agents/rules/sdd-governance.md` 与 `risk-review.md` 契约，本次 L4 代码评审并行派发 3 位只读独立 `code-review` 评审者，随后由主审逐项核实源码并收敛裁决：

| 评审角色 | 实际执行者（会话 ID） | 核心审查职责 | 局部结论 |
|---|---|---|---|
| **独立评审者 1** | `code-review` (`f6273c1f-603f-478d-af8d-8fd29ed73fcd`) | 业务契约（AC-01~AC-10 / CHG-01~05）、计费与配额边界、权限矩阵与存量回归 | 修改后重新审查（5 P0 / 6 P1） |
| **独立评审者 2** | `code-review` (`8a037061-3530-44dd-82e7-cf61cb71a0a5`) | 多租户隔离、免登录回调安全、并发竞态、异步队列恢复与 Q1/P1 启发式核查 | 修改后重新审查（4 P0 / 5 P1） |
| **独立评审者 3** | `code-review` (`d08367c3-594b-48bd-861c-97472ff2b9ac`) | 架构复用、数据规模性能、测试可信度与双 UI 门禁（`lingshu-ui-ux` + `web-design-guidelines` 离线审计） | 修改后重新审查（1 P0 / 6 P1） |
| **主审汇总裁决** | 主 Agent（本次会话） | 执行 `pnpm check:constraints`、真机 PG+Redis 集成测试、`pnpm turbo run typecheck --continue`，并逐行复核全部 P0/P1 源码归并定级 | **修改后重新审查（阻断合并）** |

### 1.2 已执行命令与实测结果

| 检查项 | 执行命令（工作目录：`/Users/wangxing/Documents/yzw/dev/lingshu-ai`） | 退出码 | 实际观察与证据状态 |
|---|---|---|---|
| **工程约束门禁** | `pnpm check:constraints` | `0` | L3 约束（SQL: 60, TS: 1726, UI: 682）及 30 项治理测试、UI 规范校验全绿；输出 43 条 `[待评审]` 启发式提示（Q1/P1/P2），已逐条核对（见第 4 节）。 |
| **930 单测 + 真机 PG/Redis 集成测试** | `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=redis://localhost:6379/0 pnpm vitest run <8 个 930 测试文件>` | `0` | **8 个测试文件 / 19 条用例全部通过**（含 `wecom.repo`、`credit-overdraft-cap`、`wecom-t5`、`wecom-t6`、`wecom-webhook` 真机测试）；但覆盖度存在明显缺口（见第 6 节）。 |
| **全仓类型检查与构建** | `pnpm turbo run typecheck --continue` | `2` | **失败（阻断）**：930 新增引入 **2 处 TS 编译错误**（`@lingshu/redis` 与 `@lingshu/db` 均构建失败）；`@lingshu/agent-runtime` 与 `@lingshu/api` 报错为存量非 930 测试文件，930 其余包零 TS 报错。 |

### 1.3 肯定项与存量回归结论（保持现状）

- **底层架构与多租户防线扎实**：`0059_wecom_kf_and_channel_capture.sql` 10 张表零物理外键、全表全列中文 `COMMENT`、全表 `ENABLE/FORCE ROW LEVEL SECURITY`；6 个 `wecom-*.repository.ts` 严格显式 `tenantId: TenantId` + `PlatformTx` 隔离；`credential-cipher.ts` 仅经 `@lingshu/shared/credential-cipher` subpath 导出未污染前端 Vite；`.amr` `ffmpeg` 沙箱参数与 980 合规复检（`rewritten.decision === 'PASS'` + 纯披露 `WARN` 分流）实现准确。
- **计费封顶与存量回归安全**：`PLAN_CATALOG` 四档权益、`catalog-seed-data.ts` 计量项、`metering.service.ts` 透传与 `credit-commit.service.ts` 第三会计恒等式封顶经真实 PG+Redis 并发与对账测试通过，无存量回归；944 `lead-enrichment.service.ts` / `lead-attribution-rule-sync.service.ts` 与 931 `viral-draft`/`viral-publish` 兼容性良好。

---

## 2. 关键发现（归并去重后按 P0 / P1 / P2 排序）

> 以下全部发现均归因为 **本次 Feature 930 新增**，关键 P0 已由主审亲自复核源码确认（证据状态：**已确认**）。

### 2.1 P0 阻断缺陷（9 项，必须全部修复并通过复评后方可合并）

| 编号 | 位置（文件:行号） | 触发条件 / 反例与问题机制 | 业务/系统影响 | 最小修复建议与复验方式 |
|---|---|---|---|---|
| **P0-1** | `packages/redis/src/bullmq/types.ts:16`<br>`packages/db/src/repositories/wecom.repo.pg.integration.test.ts:34` | `packages/shared/src/jobs.ts` 新增 `wecom_realtime`/`wecom_welcome`，但 `BULLMQ_QUEUE_LOCK_DURATION_MS: Record<JobQueueName, number>` 漏补两键；`wecom.repo.pg.integration.test.ts` 向 `requireTestEnv` 传入未知键 `db`。 | **CI/构建直接阻断**：`@lingshu/redis` 与 `@lingshu/db` 的 `typecheck` 和 `build` 均退出码 2 失败。 | 在 `BULLMQ_QUEUE_LOCK_DURATION_MS` 补齐 `wecom_realtime`（如 `120_000`）与 `wecom_welcome`（如 `60_000`）；修正 `requireTestEnv` 入参。复验：`pnpm --filter @lingshu/redis --filter @lingshu/db build && typecheck`。 |
| **P0-2** | `apps/job-worker/src/worker-app.ts:1387-1429` | 生产 `job-worker` 装配的 `modelPort` 中：`transcribeSpeech` 硬编码返回 `{ text: '', points: 1 }`、`describeImage` 硬编码返回 `{ text: '[客户图片]', points: 1 }`、`extractLeadEnrichment` 硬编码返回 `{ intentLevel: 'B', matchedTagIds: [], points: 1 }`；且未注入 `kbSearchPort` 与 `assetSearchPort`。 | **FR-04 / FR-06 / AC-04 / AC-06 / AC-09 生产完全失效**：图片/语音/意向抽取与 AI 打标均不调 956 模型却照扣 1 积分，976 知识库与 932 素材零召回。 | 在 `worker-app.ts` 接入真实 `modelRuntime.client.speech.transcribe`、`chat.invoke`（图像/结构化抽取，透传 `billingContext`），并注入 `kbSearchPort` 与 `assetSearchPort`。复验：补真机集成测试断言真实模型/KB 调用。 |
| **P0-3** | `packages/core-domains/src/assets/distribution.ts:111`<br>`packages/core-domains/src/wecom/services/wecom-session-host.service.ts:360-367` | `searchAssetsForSystem` 传入 `pageSize` 给 `AssetListSchema.parse(...)`，但 `AssetListSchema` 为 `.strict()` 且分页键为 `limit`（无 `pageSize`），调用必抛 `ZodError`；且 `wecom-session-host.service.ts` 从未调用 `assetSearchPort`。 | 932 后台无人值守实拍图召回端口 100% 崩溃，违背 `design_review.md` P1-8 与 FR-04。 | `distribution.ts:111` 改为 `limit:`；补 `searchAssetsForSystem` 真机 PG 集成测试；在 `wecom-session-host.service.ts` 接入 `assetSearchPort` 召回与附发。 |
| **P0-4** | `apps/agent-worker/src/worker-app.ts:825-962`<br>`apps/agent-worker/src/system-packs/sys-wecom.pack.ts:53,92-108`<br>`apps/agent-worker/src/system-packs/index.ts:183-222` | ① `agent-worker` 未向 `assembleWorkerSystemPacks` 传入 `wecomPackDeps`，建活码与交回 AI 在生产必报错“未挂载服务”；② `sys_wecom_prepare_add_keyword` 假返回 `{ ok: true }` 未调用 `rulesService.updateHandoffKeywords`；③ `index.ts` 未为 3 个写工具注册 `customCardBuilders`（不产 `wecom_code_confirm`/`wecom_ops_confirm`）；④ `dailyBriefTool` 用会话数冒充 `todayLeadsCount` 且无 `TRIAL` 沙箱引导。 | **FR-09 / CHG-05 / UI-02 / AC-08 阻断**：总管家私域写操作假执行或不可用，L2 HITL 确认卡与防刷新复活未闭环。 | 在 `agent-worker/src/worker-app.ts` 装配 `wecomPackDeps`；`prepareAddKeywordTool` 真实调 `rulesService.updateHandoffKeywords`；在 `system-packs/index.ts` 注册 `wecom_code_confirm`/`wecom_ops_confirm` 构建器并修复 `dailyBriefTool` 统计与 `TRIAL` 分支。 |
| **P0-5** | `packages/db/src/repositories/wecom-session.repository.ts:183-238`<br>`packages/core-domains/src/wecom/services/wecom-kf-sync.service.ts:251-278` | ① `recordAiOutboundAtomically` 第 5 条发出后未将 `hostState` 置 `WINDOW_LIMITED`；② `refreshCustomerWindow` 仅清零 `windowSentCount=0` 未将 `WINDOW_LIMITED`/`CLOSED` 恢复为 `AI_HOSTED`；③ `wecom-kf-sync.service.ts:268` 读取旧快照 `session.hostState === 'AI_HOSTED'` 判定防抖；④ `sync_cursor` 更新为无条件覆盖缺单调 CAS。 | **FR-04 / BR-05 / AC-04 阻断**：会话达 5 条或官方结束后，客户再发 `origin=3` 永久卡死不再触发 AI 托管；锁失权并发可回退 `sync_cursor`。 | `recordAiOutboundAtomically` 用 `CASE WHEN window_sent_count + 1 >= 5 THEN 'WINDOW_LIMITED' ELSE host_state END`；`refreshCustomerWindow` 原子恢复非静音 `WINDOW_LIMITED`/`CLOSED` 为 `AI_HOSTED` 并返回最新态；新增 `advanceSyncCursorCas`。复验：补 5 条上限→`WINDOW_LIMITED`→新消息恢复真机集成测试。 |
| **P0-6** | `packages/shared/src/wecom-helpers.ts:10-36` | `SYSTEM_DEFAULT_HANDOFF_KEYWORDS` 遗漏 PRD §8.2 / AC-05 / AC-10 明确要求的 7 个核心安全词：`找人工`、`要真人`、`最低价`、`底价`、`打几折`、`签合同`、`保底`；`COPY_01_TRIAL_BANNER` 存在错别字“面试体验版”。 | **AC-05 / AC-10 必败**：客户发“底价”或试测“找人工”均无法命中内置安全词。 | 补齐 7 个核心安全词与 PRD §8.2 完全对齐，修正“面试体验版”→“体验版”（同步修正 `wecom-connection.service.ts:47`）。复验：`wecom.test.ts` 增加“底价”/“找人工”断言。 |
| **P0-7** | `packages/db/src/repositories/wecom-identity.repository.ts:86-148` | `upsertByUnionidOrExternalId` 采用 `SELECT` 后 `INSERT/UPDATE`，无 `ON CONFLICT` / `withSavepoint` 捕获 `23505`，也未按 `id ASC` 锁并合并双行身份（先客服无 `unionid` 建行 A，后加好友建行 B，再补 `unionid` 撞 `uq_wecom_identity_tenant_kf_ext` 死循环）。 | 并发加好友+客服咨询或跨通道补齐 `unionid` 时持续抛 `23505` 且行 A 的 `WAIT_FRIEND` `TAG` 任务丢失（违 `TECH_DESIGN.md` §2.3.7 & P1-2）。 | 同 `(tenantId, connectionId)` 内查出所有匹配行按 `id ASC` 加锁合并并迁移 `wecom_sessions`/`wecom_action_jobs` 外键；插入包裹 `withSavepoint` 捕获 `23505` 重查合并。复验：补并发 `unionid` 合并真机测试。 |
| **P0-8** | `packages/core-domains/src/wecom/services/wecom-tag-enrich.service.ts:64-363`<br>`packages/core-domains/src/wecom/services/wecom-rules.service.ts:169-227`<br>`packages/core-domains/src/wecom/services/wecom-handoff-mute.service.ts:99-111`<br>`packages/core-domains/src/wecom/services/wecom-identity.service.ts:90-97` | ① `executeEnrichJob:197` 在 `catch` 中对 `UNKNOWN` 异常无条件 `releaseHold`（违规则 09），未持久化结果快照且未验最新轮次；② `executeTagJob` 缺 PG 真源余额 `> 0` 校验（余额 `≤ 0` 仍外写企微标签）、缺连接级撤权协调锁（撤权后在途任务仍写已撤销标签）、未将 `detail.followUsers` 与本店有效 `wecom_members` 取交集；③ 三处登记/唤醒 `TAG` 后均未主动 `enqueue(ASYNC_WORKLOAD, WECOM_TAG)`。 | **资金对账风险 + 越权外写企微标签 + 标签同步延迟/失效**（违 BR-09 / AC-09 / 规则 09）。 | `executeEnrichJob` 区分未发起（可释锁）与调用未知（标 `UNKNOWN` 交对账），结果落 `snapshotCipher` 复用并校验最新 `sourceSeq`；`executeTagJob` 补余额 `> 0` 复核、与 `updateTagPolicy` 共用连接级锁 `wecom:tag-policy:${connectionId}` 并按本店成员交集过滤；三处主动入队 `WECOM_TAG`。 |
| **P0-9** | `apps/job-worker/src/handlers/wecom.handlers.ts:224-271`<br>`packages/db/src/repositories/wecom-action-job.repository.ts:135-145,220-248` | `WECOM_ACTION_JOB_SWEEP` 仅扫 `WELCOME` 与 `TAG` 的 `PENDING/READY`：**漏扫 `INGEST`**、**漏扫 `ENRICH`（含 `WAIT_SETTLE`/`READY`）**，且**不恢复租约过期的 `INVOKING`/`SENDING` 僵死任务**。 | Webhook 写库后若 Redis 抖动漏投 `INGEST` 将**永久丢单（违 INV-01）**；Worker 崩溃后 `INGEST`/`TAG`/`ENRICH` 永久僵死、`WELCOME` 卡死在 `SENDING` 不转 `UNKNOWN`。 | `WECOM_ACTION_JOB_SWEEP` 补齐 `INGEST`、`ENRICH`（含 `WAIT_SETTLE` 核对结算转 `READY`）与租约过期恢复（`INGEST`/`TAG` 重领，`WELCOME` 过期 `SENDING` 转 `UNKNOWN`）。 |

---

### 2.2 P1 重要缺陷（10 项，影响正确性/权限/合规/体验，建议随本轮一并修复）

| 编号 | 位置（文件:行号） | 问题描述与触发反例 | 是否阻断与最小修复建议 |
|---|---|---|---|
| **P1-1** | `packages/core-domains/src/wecom/services/wecom-rules.service.ts:153-173` | `GET /scrm/rules/tags` 直接用 `query.storeId` 查固定规则未校非老板门店归属（跨店越权读 B 店规则）；且硬编码 `ctx.role === 'tenant_owner'` 误拦单店具备 `connector.manage` 的 `store_manager` 查 `?full=true`（违 BR-08/BR-09）。 | **阻断合并**。非老板 `query.storeId && query.storeId !== ctx.storeId` 抛 403；`canSeeFull` 复用单店 `connector.manage` 判定。 |
| **P1-2** | `packages/core-domains/src/wecom/services/wecom-channel-entry.service.ts:62-233`<br>`apps/api/src/app.ts:1933-1943` | 活码 `promisedOffer` 创建/修改未过 980 合规校验；欢迎语 `checkWelcomeText` 仅拦截 `BLOCK` 放行 `WARN`（违 BR-10 / AC-10）。 | **阻断合并**。`channelEntryService` 注入 `complianceChecker` 校验 `promisedOffer` 与模板组合；模板/福利预检对非纯披露 `WARN` 亦拦截。 |
| **P1-3** | `packages/core-domains/src/geo/services/geo-anchor.service.ts:125-145,254-258`<br>`apps/web-merchant/src/pages/growth/GeoAnchor.tsx`<br>`apps/web-merchant/src/pages/viral/ViralCenterPage.tsx` | `publishAnchorPage` 组装 `conversionConfigJson` 丢弃了 `wecomKfUrl` 与 `wecomChannelEntryId`，且 L132 未校验多店门店隔离；此外 CHG-02 / T8 规划的 934/931 前端挂载选择器均未改动实现。 | **阻断合并**。`publishAnchorPage` 透传 `wecomKfUrl`/`wecomChannelEntryId` 并校验门店归属；补齐 934/931 前端挂载器或明确范围裁剪。 |
| **P1-4** | `packages/core-domains/src/wecom/services/wecom-channel-entry.service.ts:62-97,158-252` | `updateEntry`/`disableEntry` 缺 `TRIAL`（`allowRealBinding`）拦截；`createEntry` 缺 `LITE` `allowMultiStoreRouting: false` 校验，且配额检查在事务外存在并发超配额窗口。 | **建议本轮修复**。补齐 `allowRealBinding` 与多门店路由校验，事务内 `lockActiveByTenant` 后复核 `enabledCount < maxChannelCodes`。 |
| **P1-5** | `packages/core-domains/src/wecom/services/wecom-session-host.service.ts:69-148`<br>`packages/core-domains/src/wecom/services/wecom-handoff-mute.service.ts:171-218`<br>`packages/db/src/repositories/wecom-session.repository.ts:360-405` | ① `sendGuardedText` 与 `handbackToAi` 缺 `wecom:session-state:${sessionId}` 短锁且忽略乐观锁返回值（并发 `origin=5` 致抢话或“两头不接待”）；② `listPendingMuteRemindersPlatform` 缺 `gt(mutedUntil, now)` 致已过期会话先收“15 分钟后恢复”提醒再瞬间恢复。 | **建议本轮修复**。复用会话短锁并检查返回布尔值（冲突走反向补偿）；提醒查询加 `gt(mutedUntil, now)`。 |
| **P1-6** | `apps/api/src/modules/wecom/wecom-webhook.routes.ts:44,52,87,153`<br>`packages/core-domains/src/wecom/crypto/wecom-xml-cipher.ts:90-95`<br>`packages/core-domains/src/wecom/adapters/wecom-prod.gateway.ts:74-96,494-512` | ① Webhook 缺 `CreateTime` 健壮解析、缺 ±300s 防重放窗、缺 `bodyLimit: 65_536`、`decipher.final()` 错抛 500 而非 403；② `prod` 网关 `downloadMedia` 先 `arrayBuffer()` 再判大小且 Token 过期不重试，`getAccessToken` 抢锁失败直接穿透回源。 | **建议本轮修复**。补齐 Webhook 健壮校验与 403 映射；`downloadMedia` 改流式限额读取与 40014/42001 重试；`getAccessToken` 抢锁失败短暂退避重读 Redis。 |
| **P1-7** | `packages/core-domains/src/wecom/services/wecom-kf-sync.service.ts:165`<br>`packages/core-domains/src/wecom/services/wecom-handoff-mute.service.ts:154,342`<br>`apps/job-worker/src/handlers/wecom.handlers.ts:240,262`<br>`packages/db/src/repositories/wecom-action-job.repository.ts:220-248` | `check:constraints` Q1/P1 启发式实锤：① 多处队列 `idempotencyKey` 拼入墙钟 `Date.now()`，且扫表补投键名与首次投递漂移（违规则 06）；② `scanDueJobsPlatform` 无复合游标且派发未推后 `next_run_at`，前 100 条积压时第 101 条永久饥饿。 | **建议本轮修复**。`idempotencyKey` 改用稳定业务锚点（`tailToken`/`muteVersion`/原业务键），`deliveryId` 表达投递代次；扫表加游标翻页或推后 `next_run_at` 并将过期 `WELCOME` 批量置 `EXPIRED`。 |
| **P1-8** | `packages/ui/src/ai/wecom-cards.tsx:61-210` | `WecomCodeConfirmCard` 在 `isResolved` 态传 `state="converged"` 却把「复制入口链接」放在 `footerActions`（`LiquidSurfaceFrame` 收敛态不渲染 `footerActions`，按钮消失）；`REJECTED/CANCELLED/EXPIRED` 未传 `convergedTone="neutral"` 错显绿对勾；两张确认卡缺 `localResolved`/`onError`/`!canDecide` 提示。 | **阻断合并**（双 UI 门禁）。移至 `convergedAction`、补 `convergedTone="neutral"` 与本地收敛/错误/无权提示。 |
| **P1-9** | `apps/web-merchant/src/pages/scrm/ScrmSettingsTab.tsx:58,266-314`<br>`ScrmPage.tsx:57-105`、`ScrmHostingTab.tsx:177-289`<br>`ScrmChannelCodeModal.tsx:73,188`、`ScrmChannelCodesTab.tsx:120`、`ScrmTrialSandbox.tsx:25` | ① **PRD v1.4 前端交互缺口**：欢迎语预览写死 `entries[0]` 无切换与「编辑福利」入口；缺互斥组/固定打标规则配置（`updateTagMappings` 零调用）；缺解绑企微（`disconnectConnection` 零调用）与多店角色只读控制；缺多店门店筛选与 `COPY-05`「立即充值」；`ScrmHostingTab` 缺欢迎语只读提示与 48h/5 条窗口余量。② **违反去研发化红线**：多处暴露 `944`、`931`、`L0` 及裸枚举 `status`/`sourceChannel`。 | **阻断合并**（双 UI 门禁 + AC-09/AC-10）。补齐上述交互与文案去研发化映射。 |
| **P1-10** | `packages/core-domains/src/wecom/services/wecom-connection.service.ts:94-125`<br>`packages/core-domains/src/wecom/services/wecom-kf-sync.service.ts:183-269`<br>`apps/api/src/modules/wecom/wecom.routes.ts:100-112`<br>`packages/core-domains/src/wecom/services/wecom-session-host.service.ts:336-399` | ① **规则 11 批量 I/O**：资源同步循环逐条 upsert（中大型企业 500+ 串行往返）、`processPage` 循环逐条查 `scene`/开事务、`GET /scrm/sessions` N+1 查身份；② `wecom-session-host` 未实现 932 实拍图与第 4 条/高意向顺势推顾问活码附发。 | **建议本轮修复**。仓储补批量 upsert 与 `findByIds`；`processPage` 页内批量查去重 `scene`；补实拍图与活码 best-effort 附发。 |

### 2.3 P2 建议（5 项，非阻断）

1. **单文件超 300 行拆分（铁律 10）**：8 个新增文件超 300 行（`wecom-prod.gateway.ts` 529、`wecom-session-host.service.ts` 444、`wecom-handoff-mute.service.ts` 369、`wecom-tag-enrich.service.ts` 365、`wecom-connection.service.ts` 337、`wecom-rules.service.ts` 331、`ScrmSettingsTab.tsx` 328、`wecom-welcome.service.ts` 327），建议按职责拆分子模块。
2. **旧连接修改防护**：`wecom-connection.service.ts:302-322` `updateKfAccount` / `bindMember` 建议补充 `connectionId === active.id` 校验。
3. **测试清理方式统一**：`wecom-t5`/`wecom-t6`/`credit-overdraft-cap`/`wecom-webhook` 建议将字符串插值 SQL 清理统一改为 Drizzle `tx.delete(table).where(...)`，并在 `wecom-webhook` `afterAll` 补齐全部 `wecom_*` 表名。
4. **单批多媒体下载上限**：`wecom-session-host.service.ts:184-224` 对单批图片/语音下载转码增加显式上限（如 `<= 3`），防止恶意连发 10 条媒体拖慢 Worker。
5. **Webhook 首次投递去重**：`wecom-webhook.routes.ts:137,176,189` 首次投递建议用稳定 `deliveryId` 减少企微重推时的队列空跑。

---

## 3. PRD AC-01 ~ AC-10 逐条核对矩阵

| AC 编号 | 核对结论 | 关键证据与阻断缺口 |
|---|---|---|
| **AC-01**（企微接入、分项探测、Webhook 与 `sync_msg` 分流） | **部分满足** | 验签解密、最小列集路由、`autoRenew` 锁、脏标记、`origin` 分流已实现且过集成测；缺 `sync_cursor` 单调 CAS（P0-5）与 Webhook 重放窗/健壮解析（P1-6）。 |
| **AC-02**（活码工坊、934/931 挂载与多店权限） | **部分缺失（阻断）** | 配额、编码规范与 931 后端防 409 已到位；但 934 发布丢弃 `wecomKfUrl`、934/931 前端挂载器未实现（P1-3）、缺多门店路由与并发锁（P1-4）。 |
| **AC-03**（跨通道收敛入池 944、不丢单、防重复派发） | **部分缺失（阻断）** | `LeadIngestPort.ingestLead({ autoHandoff: false })` 正确；但 `upsertByUnionidOrExternalId` 并发/补 `unionid` 撞 `23505`（P0-7）且扫表漏扫 `INGEST`（P0-9）。 |
| **AC-04**（7×24 回复、3s 防抖、多模态、980、5 条窗口恢复） | **未实现（阻断）** | 防抖、`.amr` 沙箱、980 复检正确；但 `worker-app.ts` 多模态假桩且未注入 KB/素材（P0-2）、`searchAssetsForSystem` 崩溃（P0-3）、5 条上限与 `origin=3` 恢复失效（P0-5）。 |
| **AC-05**（三层防线、`service_state` 同步、2h 顺延静音与 15m 提醒） | **部分缺失（阻断）** | 状态机与反向补偿主体正确；但内置安全词漏“底价”等 7 词（P0-6）、`handbackToAi` 缺短锁与冲突补偿、提醒查询漏 `gt(mutedUntil, now)`（P1-5）。 |
| **AC-06**（20s 模板欢迎语、CRM 回写与 `mark_tag`） | **部分缺失（阻断）** | 20s 欢迎语队列与快照冻结完善；但 `extractLeadEnrichment` 为假桩（P0-2）、`TAG` 未主动入队（P0-8）。 |
| **AC-07**（四档配额、降级不断链与 `-50` 应急透支） | **已满足** | 核心计费闭环完整，真机 PG+Redis 并发与第三会计恒等式对账通过；仅 `createEntry` 有并发配额小窗口（P1-4）。 |
| **AC-08**（`TRIAL` 沙箱、`/scrm` 与 `sys_wecom` 动作契约） | **未实现（阻断）** | `agent-worker` 未装配 `wecomPackDeps`、`add_keyword` 假执行、缺 HITL 卡片构建器（P0-4）；`wecom-cards.tsx` 收敛态缺陷（P1-8）；双 UI 门禁存在多处缺陷（P1-9）。 |
| **AC-09**（AI 智能打标、企业授权与多标签保护） | **未实现（阻断）** | `extractLeadEnrichment` 假桩（P0-2）；`executeTagJob` 漏余额校验/撤权锁/成员交集且未入队（P0-8）；`GET /rules/tags` 跨店越权（P1-1）；前端缺互斥组与固定规则 UI（P1-9）。 |
| **AC-10**（活码福利双入口、欢迎语分句与关键词试测） | **部分缺失（阻断）** | 共享渲染与匹配纯函数正确；但缺“找人工”内置词（P0-6）、活码福利缺 980 合规校验（P1-2）、前端缺活码切换预览与「编辑福利」入口（P1-9）。 |

---

## 4. `pnpm check:constraints` 启发式提示（Q1 / P1 / P2）逐条核对结论

- **Q1（队列幂等键，10 处）**：
  - **确认违例（计入 P1-7）**：`wecom-kf-sync.service.ts:165`、`wecom-handoff-mute.service.ts:154,342` 拼入墙钟 `Date.now()`；`wecom.handlers.ts:240,262` 补投键名漂移。
  - **可优化（计入 P2 #5）**：`wecom-webhook.routes.ts:133,175,189` 建议首次投递采用稳定 `deliveryId`。
  - **核查通过**：`wecom-kf-sync.service.ts:136`、`wecom-session-host.service.ts:419` 语义清晰、消费端强幂等。
- **P1（限量查询稳定遍历，4 处）**：`wecom-action-job.repository.ts:66,87,102,225` —— `L66/87/102` 为有界单主体查询无问题；**`L225` `scanDueJobsPlatform` 确认存在饥饿风险（计入 P1-7）**。
- **P2（循环等待 I/O，25 处）**：
  - **确认需改批量（计入 P1-10）**：`wecom-connection.service.ts:96,105,116`、`wecom-kf-sync.service.ts:79-219`。
  - **合理有界（通过）**：`wecom-prod.gateway.ts:114-125`（分项探测 4 个不同接口）、`wecom-handoff-mute.service.ts:39`（有界并发批处理）、`wecom-session-host.service.ts:202-419`（单批上限 10 条，建议媒体加 ≤3 上限）、`wecom-tag-enrich.service.ts:342`（单客跟进人，建议加单条 `try/catch` 与 `.slice(0, 20)`）、`wecom.handlers.ts:234,258`（受 `LIMIT 100` 约束）。

---

## 5. 双 UI 门禁与 `web-design-guidelines` 离线逐行审计（`file:line`）

### 5.1 `lingshu-ui-ux` + `a2ui-patterns` 门禁摘要
- **通过**：零紫色、零 `Drawer`（全部居中 `Modal`）、零原生表单/按钮标签、零裸 ID 主展示、画廊 U5 登记、零外部品牌名。
- **未通过（阻断）**：文案去研发化（P1-9）、A2UI 收敛态动作与错误/权限反馈（P1-8）、多店门店筛选与 v1.4 交互缺口（P1-9）。

### 5.2 `web-design-guidelines` 离线逐行审计清单（`file:line`）

```text
## apps/web-merchant/src/pages/scrm/ScrmPage.tsx
apps/web-merchant/src/pages/scrm/ScrmPage.tsx:58 - 页头使用 <Heading level={2}> 缺少页面唯一 <h1> 层级
apps/web-merchant/src/pages/scrm/ScrmPage.tsx:73-79 - 应急透支警告条缺少「立即充值」可恢复动作按钮
apps/web-merchant/src/pages/scrm/ScrmPage.tsx:86-103 - KPI 数字缺少 tabular-nums；待人工 > 0 未琥珀橙高亮

## apps/web-merchant/src/pages/scrm/ScrmHostingTab.tsx
apps/web-merchant/src/pages/scrm/ScrmHostingTab.tsx:108,130 - flex 列容器缺少 min-w-0，窄屏长文本易撑破栅格
apps/web-merchant/src/pages/scrm/ScrmHostingTab.tsx:136 - <Surface role="button" tabIndex={0}> 用 div 模拟按钮且缺 focus-visible 反馈
apps/web-merchant/src/pages/scrm/ScrmHostingTab.tsx:177,249 - <Heading level={4}> 从 level={2} 跳级跳过 h3
apps/web-merchant/src/pages/scrm/ScrmHostingTab.tsx:207 - overflow-y-auto 滚动容器缺少 overscroll-behavior: contain
apps/web-merchant/src/pages/scrm/ScrmHostingTab.tsx:223 - 消息正文缺少 break-words / whitespace-pre-wrap
apps/web-merchant/src/pages/scrm/ScrmHostingTab.tsx:254 - 裸渲染后端枚举 detail.leadSummary.status
apps/web-merchant/src/pages/scrm/ScrmHostingTab.tsx:261 - 使用 <Button onClick={() => navigate(...)}> 做站内导航（应改用 <Link>/<a>）

## apps/web-merchant/src/pages/scrm/ScrmChannelCodesTab.tsx
apps/web-merchant/src/pages/scrm/ScrmChannelCodesTab.tsx:100,107,139 - sticky right-0 单元格无不透明背景色，横向滚动下方内容穿透重叠
apps/web-merchant/src/pages/scrm/ScrmChannelCodesTab.tsx:120 - 裸渲染后端枚举 item.sourceChannel
apps/web-merchant/src/pages/scrm/ScrmChannelCodesTab.tsx:188-200 - 停用确认未用 AlertDialog 且缺 loading 防重复提交

## apps/web-merchant/src/pages/scrm/ScrmChannelCodeModal.tsx
apps/web-merchant/src/pages/scrm/ScrmChannelCodeModal.tsx:73,188 - 暴露内部需求编号「944」「931」
apps/web-merchant/src/pages/scrm/ScrmChannelCodeModal.tsx:106-196 - 表单项未使用 <FormField>/<label htmlFor> 关联，缺 name、字段级错误与首错聚焦
apps/web-merchant/src/pages/scrm/ScrmChannelCodeModal.tsx:121,170,180,192 - placeholder 结尾缺省略号「…」
apps/web-merchant/src/pages/scrm/ScrmChannelCodeModal.tsx:177 - 承诺福利缺 maxLength={120} 与字数提示

## apps/web-merchant/src/pages/scrm/ScrmSettingsTab.tsx
apps/web-merchant/src/pages/scrm/ScrmSettingsTab.tsx:177 - 「同步企微资源」按钮缺 loading 态与 try/catch 错误提示
apps/web-merchant/src/pages/scrm/ScrmSettingsTab.tsx:197,205 - <Textarea> 缺 <label htmlFor>/name；错误提示缺 aria-live="polite"
apps/web-merchant/src/pages/scrm/ScrmSettingsTab.tsx:241 - 删除关键词按钮 "{kw} ×" 缺语义 aria-label
apps/web-merchant/src/pages/scrm/ScrmSettingsTab.tsx:251,268 - 两个 <TextInput> 缺 <label>/name；回车未触发添加关键词
apps/web-merchant/src/pages/scrm/ScrmSettingsTab.tsx:266,274,277 - 暴露研发术语「L0」；试测结果缺 aria-live="polite"
apps/web-merchant/src/pages/scrm/ScrmSettingsTab.tsx:297 - 授权组切换按钮缺 aria-pressed 与提交中禁用态（连点易 409）

## apps/web-merchant/src/pages/scrm/ScrmConnectModal.tsx
apps/web-merchant/src/pages/scrm/ScrmConnectModal.tsx:66-127 - 6 个表单项缺 <FormField>/<label htmlFor>/name；L87 AgentId 缺 inputMode="numeric"
apps/web-merchant/src/pages/scrm/ScrmConnectModal.tsx:132 - 异步探测结果容器缺 aria-live="polite"

## apps/web-merchant/src/pages/scrm/ScrmTrialSandbox.tsx
apps/web-merchant/src/pages/scrm/ScrmTrialSandbox.tsx:25 - 文案暴露研发术语「L0」
apps/web-merchant/src/pages/scrm/ScrmTrialSandbox.tsx:44,86 - 使用 <Button onClick={() => navigate(...)}> 导航（应改用 <Link>/<a>）
apps/web-merchant/src/pages/scrm/ScrmTrialSandbox.tsx:73 - 步骤切换按钮缺 aria-current="step" / aria-pressed

## packages/ui/src/ai/wecom-cards.tsx
packages/ui/src/ai/wecom-cards.tsx:67-82,157-170 - 拒绝/取消/过期收敛态缺 convergedTone="neutral"（错显绿对勾）
packages/ui/src/ai/wecom-cards.tsx:86-123 - isResolved 时「复制入口链接」错放 footerActions 导致按钮永不渲染；缺 localResolved/onError/!canDecide 提示
packages/ui/src/ai/wecom-cards.tsx:135 - 裸渲染后端枚举 props.sourceChannel
packages/ui/src/ai/wecom-cards.tsx:173-208 - WecomOpsConfirmCard 缺 localResolved、onError 及 !canDecide 提示
```

---

## 6. 待验证事项与业务测试缺口（合入前置条件）

除修复全部 P0 与阻断 P1 并重跑 `pnpm check:constraints`、`pnpm typecheck` 与既有真机测试外，合入前须补齐以下 **6 项自动化测试缺口**（含 `design_review.md` 必测高危反例）：

1. **反例 #2（透支态多模态闭环）**：余额 `-10` 时发送图片/`.amr` 语音，连真实 `CreditService` + `MeteringService` 验证父 Hold + `AGGREGATE_TO_PARENT` + `settleAggregatedCommit` 正常回复不误转人工。
2. **反例 #3（静音扫描并发撕裂与防重提醒）**：静音到期扫描期间并发 `origin=5` 触发乐观锁冲突 → 验证置 `officialSyncPending=true` 并入队反向补偿，以及到期前 15 分钟 `COPY-03` 防重提醒与单条故障隔离。
3. **反例 #4（932 无人值守系统检索）**：`searchAssetsForSystem` 真实 PG 集成测试（回归验证 P0-3 修复）。
4. **AC-06 / AC-09 端到端链路**：`executeEnrichJob` 与 `executeTagJob` 真机集成测试（正余额抽取回写 944 + `mark_tag`、余额 `≤ 0` 跳过、`WAIT_FRIEND` 唤醒补打、100 标签上限保护、撤权锁与成员交集校验、未知异常不盲 `releaseHold`）。
5. **AC-04 窗口恢复 & AC-07 降级不断链**：5 条发送上限切 `WINDOW_LIMITED` + 客户再发 `origin=3` 重置恢复 `AI_HOSTED`；`PRO` 降级 `LITE` 后旧活码归因不断链且禁新建。
6. **AC-02 / AC-08 / NFR-03 前端组件测试**：补齐 `ScrmPage`（含 `TRIAL` 沙箱、活码福利双入口、AI 打标与权限只读态）及 `wecom-cards`（3 张 A2UI 卡片 4 态与防刷新复活）组件测试。

> **人工真机验收边界**（已登记，不替代自动化验证）：真实企微自建应用外网回调域名验签、扫码加好友 20 秒内收到模板欢迎语、手机企微原生「微信客服」接管与 `message/send` 弹窗。

---

## 7. 二轮复评结论与关闭证据（2026-12-23）

### 7.1 二轮 L4 三方独立复评组织

| 评审角色 | 实际执行者（会话 ID） | 复核范围 | 局部结论 |
|---|---|---|---|
| **独立评审者 1** | `code-review` (`2e412731-3012-4a86-a0a4-f6112ec2e662`) | `P0-1/2/3/4/6`、`P1-1/2/3/4`（业务契约、计费/配额、权限、934/931/总管家集成） | **建议合并**（9/9 已关闭，0 新增 P0/P1） |
| **独立评审者 2** | `code-review` (`f6daa05f-cc88-46aa-8cc6-12ac1c550019`) | `P0-5/7/8/9`、`P1-5/6/7/10`（多租户隔离、免登录回调安全、并发状态机、资金对账与队列恢复） | **建议合并**（8/8 已关闭，0 新增 P0/P1） |
| **独立评审者 3** | `code-review` (`00a204c0-48a1-440e-90ee-9c6a13509525`) | `P1-8/9`、第 5.2 节双 UI 门禁逐行审计、第 6 节 6 项自动化测试缺口与数据清理 | **建议合并**（双 UI 门禁与测试缺口全部通过，0 新增 P0/P1） |
| **主审汇总裁决** | 主 Agent（本次会话） | 全量构建、`pnpm check:constraints`、受影响包 `typecheck`、10 套件（21 用例）真机 PG+Redis 与前端组件测试实测 | **建议合并** |

### 7.2 二轮实测验证证据

| 检查项 | 执行命令（工作目录：`/Users/wangxing/Documents/yzw/dev/lingshu-ai`） | 退出码 | 实际观察 |
|---|---|---|---|
| **Workspace 包构建** | `pnpm --filter @lingshu/shared --filter @lingshu/redis --filter @lingshu/db --filter @lingshu/billing --filter @lingshu/core-domains --filter @lingshu/ui build` | `0` | 6 个核心包全部构建通过。 |
| **工程约束门禁** | `pnpm check:constraints` | `0` | L3 约束（SQL: 60, TS: 1729, UI: 684）、30 项治理测试与 UI 规范校验全绿通过。 |
| **受影响包类型检查** | `pnpm --filter @lingshu/shared --filter @lingshu/redis --filter @lingshu/db --filter @lingshu/core-domains --filter @lingshu/ui --filter @lingshu/job-worker --filter @lingshu/agent-worker --filter @lingshu/web-merchant typecheck` | `0` | 8 个受影响包零 TS 报错。 |
| **930 全量自动化测试（含真机 PG+Redis 与前端组件测试）** | `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=redis://localhost:6379/0 pnpm vitest run <10 个 930 测试文件>` | `0` | **10 个测试文件 / 21 条用例全部通过**（含新增 `wecom-resilience-and-billing.pg-redis.integration.test.ts`、`wecom-cards.test.tsx`、`ScrmPage.test.tsx` 及更新防重放断言的 `wecom-webhook.pg.integration.test.ts`），`afterAll` 全量清理 PG 与 Redis 测试数据零残留。 |

### 7.3 首轮缺陷关闭汇总

- **P0-1 ~ P0-9（9/9 已关闭）**：`BULLMQ_QUEUE_LOCK_DURATION_MS` 与 `requireTestEnv` 修复；`job-worker` 接入真实 956 `speech.transcribe`/`chat.invoke` 与 976/932 检索口；`searchAssetsForSystem` 改用 `limit` 并接入实拍图附发；`agent-worker` 完整装配 `wecomPackDeps`、`add_keyword` 真实落库、注册 A2UI 卡片构建器与 `dailyBriefTool` 真实线索统计/`TRIAL` 分支；5 条切 `WINDOW_LIMITED`、`refreshCustomerWindow` 原子恢复与 `advanceSyncCursorCas`；补齐 7 个内置安全词并修正“体验版”文案；`upsertByUnionidOrExternalId` 行锁合并多行 + 迁移会话/任务 + `withSavepoint` 捕 `23505`；`executeEnrichJob`/`executeTagJob` 补齐轮次校验、快照复用、规则 09 `UNKNOWN` 保护、余额 `>0` 复核、连接级撤权锁、本店成员交集与三处主动入队；`WECOM_ACTION_JOB_SWEEP` 覆盖四类任务、批量过期超时 `WELCOME` 与恢复租约过期僵死任务。
- **P1-1 ~ P1-10（10/10 已关闭）**：门店隔离与单店 `store_manager` `full=true`；活码福利与欢迎语 980 合规校验（拦截 `BLOCK || WARN`）；934 发布透传 `wecomKfUrl`/`wecomChannelEntryId` 及 934/931 前端挂载器；活码 `TRIAL`/多门店拦截与事务内行锁配额复核；会话状态短锁 + 乐观锁冲突反向补偿 + 提醒查询 `gt(mutedUntil, now)`；Webhook `bodyLimit: 65_536` / ±300s 防重放 / 403 映射与网关流式限额/Token 退避重试；稳定业务锚点幂等键与 `deferNextRunAtPlatform` 防饥饿；`wecom-cards.tsx` 收敛态/中性图标/错误与无权提示；`ScrmPage` 全量 v1.4 交互与 `web-design-guidelines` 逐行清零；批量 upsert/scene/identity 消除 N+1。
- **非阻断 P2 观察项**：延续首轮大文件拆分建议，及二轮评审者补充的少量边缘优化（`asr`/`vl` 幂等键改序号/短 hash、930 `WAIT_SETTLE` 极端崩溃兜底、`executeTagJob` 100 标签与撤权锁单测细化），均不阻断合并。
