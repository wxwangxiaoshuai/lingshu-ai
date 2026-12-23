# Feature 931 代码评审报告（L4 独立三方复评 · 第三轮闭环）

> **第三轮最终结论（2026-12-23，L4 三方复评完成）**：**建议合并**（无未关闭 P0/P1 阻塞项）。R2-P0-1~5、R2-P1-1~8、R3-P2-1/2 以及两位独立评审者指出的两项 P1（幂等键跨草稿串用、渲染终态重复消费）均已修复并通过真机 PG+Redis 与单测回归；真实抖音/视频号外网发布与回采保留为 `TEST_PLAN.md` 人工真机验收项。详情见文末 [第三轮补充：L4 独立双审复评与闭环](#第三轮补充l4-独立双审复评与闭环)。


> **评审对象**：`mai-specs/931-viral-content-factory`（一键追爆内容工厂与多平台矩阵发布闭环）当前工作区修复后实现  
> **有效需求来源**：[PRD.md](../spec/PRD.md)（v1.0 已冻结，AC-01～33）· [TECH_DESIGN.md](../design/TECH_DESIGN.md)（v1.2）· [CODE_DESIGN.md](../design/CODE_DESIGN.md)（v1.2）· [design_review.md](design_review.md)（L4 方案复评 5 项 P1 条件）  
> **固定比较基线**：`HEAD = 8508a78be15a227384166a5b99be52f505ff146e`（`main`）+ 当前工作区全部 78 项未提交变更（不含 `mai-specs/931-viral-content-factory/` 文档）  
> **风险分级**：**L4**（涉及积分计费与逾额前置预检、多租户与跨店权限边界、桌面端新渠道发布与回采协议、异步成片与扫表状态机、独立一级 UI 与 A2UI 卡片）  
> **本轮评审日期**：2026-12-23  
> **总体结论**：**修改后重新审查（不建议合并）**

---

## 1. 第二轮总体结论与 L4 三方独立裁决

本轮按 `.agents/rules/sdd-governance.md` 与 `risk-review.md` 的 L4 治理契约，主审重新并行派发 **3 位只读独立 `code-review` 评审者**（各自独立读取相同基线与需求，无预设结论）并由主审执行全量受影响包 `typecheck`、`pnpm check:constraints`、931 单元/UI 测试、本地真机 PG+Redis 集成测试及逐项源码交叉核验：

| 评审职责 | 实际执行者（独立只读子 Agent） | 独立结论 | 关键发现摘要 |
|---|---|---|---|
| **职责 1：业务契约、AC 覆盖、权限/套餐/合规/HITL 与跨模块回归** | `Contract & Domain Reviewer R2` (`411e8bdc`) | **需要修改**（5 P0 / 5 P1 / 3 P2） | 宿主装配存在 5 处断链（`dispatchDesktopPublish`、`VIRAL_DESKTOP_EXEC_SETTLED` 绕过 Service、刷新/回采空转、`agent-worker` 漏注 `viralPackDeps`、`job-worker` 漏注 946 `viralBenchmarkSweepTrigger`）；`listApprovals` 翻页重复/漏项；非 owner 缺 `storeId` 退化全租户读；944 成交 30 天窗基准写错为 `lastTouchAt` |
| **职责 2：多租户隔离、计费并发、异步状态机与异常恢复** | `Isolation, Billing & Recovery Reviewer R2` (`cbbb5428`) | **需要修改**（3 P0 / 3 P1 / 4 P2） | `P0-5`、`P1-7` 已彻底闭环；但 `worker-app.ts` 渲染 COS 为假桩且 TTS 漏传聚合计费上下文、`VIRAL_DESKTOP_EXEC_SETTLED` 绕过 Service 漏 932/944 与状态机守卫、935 派发/回采/排期未接线；`DISPATCHING` 错按 30m 扫描；渲染重试同 `idempotencyKey` 共享 `holdId` 竞态；935 离线 24h 过期/门店停用漏回调 931 |
| **职责 3：架构复用、性能规模、双 UI 门禁与测试可信度** | `Architecture, Perf, UI & Test Reviewer R2` (`93b22887`) | **需要修改**（4 P1 / 5 P2 + 9 处 UI 残留） | `P1-1`、`[B2]`、ROI N+1、游标分页、真机 PG+Redis 负向/并发/撤权集成测试、UI 交互测试已扎实修复；但发现 `DISPATCHING` 30m 回归、`draftId` 深链未消费且缺发布入口/换素材占位 toast、`AUTO_CHECK` 未实现误报成功、`ViralCenterPage.test.tsx` 仅 1 个老板 happy-path |
| **主审实测与交叉复核** | 主编排者（实机验证 + 源码核对） | **修改后重新审查** | **12 个受影响包 931 编译错误已 100% 清零**、`pnpm check:constraints` 全绿且 `[B2]` 清零、真机 PG+Redis 与全部 931 单元/UI 测试全绿；源码逐项复核三方发现全部实锤成立 |

**合并成立条件**：修复本轮收敛后的 **5 项 P0（R2-P0-1 ~ R2-P0-5）** 与 **8 项阻断级 P1（R2-P1-1 ~ R2-P1-8）**，补齐防复发回归测试，复跑 `pnpm check:constraints`、`typecheck` 与真机 PG+Redis 集成测试，并完成 L4 复评后方可合并。

---

## 2. 首轮（R1）发现闭环复核总览

| 首轮编号 | 复核状态 | 复核依据与遗留去向 |
|---|---|---|
| **R1 P0-1**（4 处 931 TS 编译错误） | **已闭环** | 12 个受影响包 `typecheck` 零 931 相关错误（`@lingshu/redis`、`@lingshu/ui`、`@lingshu/core-domains`、`@lingshu/api` 均已清零） |
| **R1 P0-2**（`vapp_*` 审批路由与聚合） | **部分闭环** | `AnyApprovalIdSchema` 与 `decideViralApproval` 已修复且不破坏 `hitl_*`；残留 `listApprovals` 跨源分页缺陷 → **R2-P1-2** |
| **R1 P0-3**（核心后端空壳桩与断链） | **未闭环** | `POST /render` 与 `VIRAL_LEAD_ATTRIBUTION_RECALC` 已补齐，但 5 处宿主装配/消费断链残留 → **R2-P0-1 ~ R2-P0-5** |
| **R1 P0-4**（935 超时写入与终态回调） | **部分闭环** | `handleHandsResult`、离线补跑 30m、端侧 15m、`runDesktopRunningTimeoutSweeper`、`cancelExecution` 均已接线；残留 `DISPATCHING` 30m 回归与离线 24h/门店停用漏回调 → **R2-P1-1、R2-P1-5** |
| **R1 P0-5**（`pre-submit-check` 与 `TerminalReceiptQueue`） | **已闭环** | 双视频 Driver 改 Fail-Closed、`slot-manager` 已注入、公开设备鉴权端点已挂、`TerminalReceiptQueue`（串行锁+原子 rename）与 `hands.result_ack` 全通 |
| **R1 P0-6**（权限、跨店、冻结与实时撤权） | **部分闭环** | 19 个写路由均补 `isWriteAction: true`、`pre-submit-check` 与 Service 级 DB 撤权复核已到位；残留非 owner 缺 `storeId` 退化全租户读与 5 处路由直写缺 `actorVerifier` → **R2-P1-3** |
| **R1 P0-7**（工作台 A2UI 与追爆中心弹窗） | **部分闭环** | `useWorkbenchController`、分镜保存、雷达 `radarItemId`、监控既有列表已修；残留 `draftId` 深链、发布入口、换素材与 `AUTO_CHECK` → **R2-P1-7** |
| **R1 P1-1**（金额浮点 `[B2]`） | **已闭环** | `ViralCenterPage.tsx:66-73` 改用整数分拆 `formatCentsToCny` + `Intl.NumberFormat`，`check:constraints` `[B2]` 清零 |
| **R1 P1-2**（944 归因 30 天窗与冲正） | **部分闭环** | `onAttributionChanged` 已接；成交 30 天窗基准写错为 `lastTouchAt` → **R2-P1-6** |
| **R1 P1-3**（核实/取消 932 释放与 944/回采） | **部分闭环** | `viral-publish.service.ts` 内部已闭环；`VIRAL_DESKTOP_EXEC_SETTLED` 绕过 Service → **R2-P0-2** |
| **R1 P1-4**（`VIRAL_TRIAL_QUOTA_EXHAUSTED` 白名单） | **已闭环** | `packages/shared/src/errors.ts:520` 已加入 `PORTAL_FORBIDDEN_KEEP_CODES` |
| **R1 P1-5**（BR-16 `stripTokens` 与执行） | **已闭环** | `viral-draft.service.ts:22-72,267` 已补平台中文名/暗号剥离并在 `generateDrafts` 执行 |
| **R1 P1-6**（ROI N+1 与维护扫表游标） | **部分闭环（新回归）** | `findDraftsByIds` 与 `(ts, id)` 游标已修；新引入 `DISPATCHING` 错用 `cutoff30m` → **R2-P1-1** |
| **R1 P1-7**（多目标发布排序防死锁） | **已闭环** | `viral-publish.service.ts:276` 已按 `draftId.localeCompare` 排序 |
| **R1 P1-8**（真机集成与 UI 测试） | **部分闭环** | `viral.pg-redis.integration.test.ts` 与 `viral-components.test.tsx` 已扎实补强；`ViralCenterPage.test.tsx` 覆盖不足 → **R2-P1-8** |
| **R1 P1-9**（渲染 `holdId` 与多段音频） | **部分闭环** | `holdId` 非空校验与多段音频 `concat` 已修；渲染重试共享 `holdId` 竞态 → **R2-P1-4**，COS/TTS 假桩 → **R2-P0-1** |

---

## 3. 第二轮已执行实机验证记录

| 检查命令 | 目标版本 | 退出码 | 实际观察 |
|---|---|---|---|
| `pnpm check:constraints` | `8508a78` + 工作区 | `0` | SQL(59)/TS(1668)/UI(669) 与 30 规则单测全绿；`[B2]` 已清零；剩 `[Q1]`/`[R1]`/`[P2]` 启发式提示（见下方核查） |
| `pnpm turbo run typecheck --continue --filter=@lingshu/{shared,redis,db,billing,core-domains,ui,api,agent-worker,job-worker,desktop-agent,web-merchant,web-admin}` | `8508a78` + 工作区 | `2`（仅存量） | **931 涉及全部 12 包零 931 编译错误**（10 包完全绿；`api`/`agent-runtime` 仅剩未改动历史测试文件存量报错） |
| `pnpm --filter @lingshu/shared test ...` / `@lingshu/ui` / `@lingshu/desktop-agent` / `@lingshu/core-domains` / `@lingshu/web-merchant` / `@lingshu/web-admin` | `8508a78` + 工作区 | `0` | 全部 63 个单测/UI 用例通过（shared 17、ui 2、desktop-agent 14、core-domains 5、web-merchant 21、web-admin 4） |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains test src/viral/viral.pg-redis.integration.test.ts` | `8508a78` + 工作区 | `0` | 1 综合集成套件（859ms，覆盖 402 逾额、咨询锁并发、送审互斥、改稿作废、素材占位、`preSubmitCheck` 双 Fail-Closed、超时取消、有/无证核实释放 932、撤权/跨店/TRIAL 403、BR-16、ROI 批量查与零残留）全部通过 |

---

## 4. 第二轮关键发现（主审去重裁决，按 P0 / P1 / P2 排序）

### P0（阻断合并 — 共 5 项，均为生产宿主装配与异步闭环断链）

#### [R2-P0-1] `job-worker` 轻量短视频渲染的 COS 适配器为硬编码假桩、TTS 漏传聚合计费上下文
- **位置**：[worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L879-L911)
- **触发条件与机制**：任意渲染任务消费时：① `cos.downloadToFile`（L907）直接返回 `destPath` 不下载文件，FFmpeg 必报 `ENOENT`；`cos.uploadVideoStream`（L908）不上传文件直接返回假 ID `file_viral_${renderJobId}`；② `speech.synthesize`（L880-L893）未透传 `saveToCos: true` 与 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId }`，且返回值未映射 `billingSummary`，导致 978 聚合计费 `actualPoints` 恒为 `0`。
- **影响**：轻量短视频成片在运行态 100% 失效且漏计费（AC-05 / AC-27）。
- **变更归因**：931 残留。**证据状态**：评审者 2 发现 + 主审源码复核确认。**是否阻断**：是。
- **最小修复**：注入真实 `storageRegistry` / `fileService` 实现流式下载、上传与清理；完整透传 `saveToCos`、`billingContext` 并回传 `billingSummary`。

#### [R2-P0-2] `VIRAL_DESKTOP_EXEC_SETTLED` 绕过 `viralPublishService.settlePublishOutcome`，丢失 932/944 副作用与状态机守卫
- **位置**：[worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1138-L1182)
- **触发条件与机制**：桌面端终态回执或超时扫表入队 `VIRAL_DESKTOP_EXEC_SETTLED` 后，Worker 未调用 `viralPublishService.settlePublishOutcome`，而是手写精简 DB 更新：① `PUBLISHED` 分支漏释 932 活跃引用、漏写 7 天账号冷却、漏同步 944 软归因规则、漏记 `duplicateEvidenceJson`；② `PRE_SUBMIT_ABORTED`/`PLATFORM_REJECTED` 分支漏释 932 活跃引用（素材永锁无法删除）；③ 全部分支漏调 `syncParentTaskStatusInTx`；④ 未做 `canTransitionPublishItem` 守卫，已人工核实 `FAILED`/`CANCELLED` 的记录收到迟到超时消息会被倒退回 `NEEDS_RECONCILE`。
- **影响**：真实桌面端发布后跨域闭环全部断裂且存在终态倒退风险（AC-08/09/19/21）。
- **变更归因**：931 残留。**证据状态**：评审者 1 + 评审者 2 交叉印证 + 主审源码复核确认。**是否阻断**：是。
- **最小修复**：在 `job-worker/worker-app.ts` 装配 `viralPublishService`，让 `VIRAL_DESKTOP_EXEC_SETTLED` 与 `onPublishTimedOut`（L783-L804）统一委派 `viralPublishService.settlePublishOutcome`。

#### [R2-P0-3] 935 桌面端发布派发、定时排期与互动回采维护回调在宿主未接线
- **位置**：
  - [app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1280-L1324), [L1786-L1806](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1786-L1806)
  - [worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L806-L826)
- **触发条件与机制**：① `app.ts` 装配 `sharedViralModule` 未传 `dispatchDesktopPublish`，导致立即发布/审批通过发布在落库 `DISPATCHING` 后静默早返回、不向 935 下发且不写 `desktopExecutionId`；② `app.ts` 注册路由未传 `triggerRadarSweep`/`triggerMetricsCollect`，手动刷新接口空转；③ `job-worker` 的 `onScheduledPublishDue` 仅改 `DISPATCHING` 不复核授权也不派发 935、`onMetricsCollectDue` 仅推后窗口（24H→72H→168H）不派发回采。
- **影响**：实时发布、审批发布、定时排期与互动回采在运行态全部停滞（AC-02/08/09/10/19/32）。
- **变更归因**：931 残留。**证据状态**：评审者 1 + 评审者 2 交叉印证 + 主审源码复核确认。**是否阻断**：是。
- **最小修复**：在 `app.ts` 与 `worker-app.ts` 接入真实 `desktopHandsGateway` 派发适配器及雷达/回采触发器；`onScheduledPublishDue` 派发前复核 `assertAuthorizerActiveInTx` + 槽位授权并回写 `desktopExecutionId`。

#### [R2-P0-4] `agent-worker` 未向 `assembleWorkerSystemPacks` 注入 `viralPackDeps`，工作台 `sys_viral` 5 个工具全量返回静态假数据
- **位置**：[worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/worker-app.ts#L640-L677)、[sys-viral.pack.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-viral.pack.ts#L80-L221)
- **触发条件与机制**：`agent-worker` 漏传 `viralPackDeps`，导致 `createSysViralPack({})` 全部落入 fallback 假桩（返回假 ID `vtsk_preview`、空草稿、无 `a2uiSurface`、ROI 恒 0）。
- **影响**：AC-11 总管家对话流 3 张 A2UI 卡片闭环在运行态完全不可用。
- **变更归因**：931 残留。**证据状态**：评审者 1 发现 + 主审源码复核确认。**是否阻断**：是。
- **最小修复**：在 `apps/agent-worker/src/worker-app.ts` 装配 931 服务并向 `assembleWorkerSystemPacks` 传入真实 `viralPackDeps`。

#### [R2-P0-5] 946 定时巡检在 `job-worker`/`agent-worker` 漏注 `viralBenchmarkSweepTrigger`，且 `api` 侧仅读存量库并重复播报
- **位置**：[job-worker/worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L650-L694)、[agent-worker/worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/worker-app.ts#L446-L458)、[api/app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1656-L1676)
- **触发条件与机制**：实际执行 946 定时任务的 `job-worker` 未注入 `viralBenchmarkSweepTrigger`；`api` 侧虽有注入但仅查存量 `listRadarItems` 并把所有历史 `isHighPotential` 条目当作 `newHighPotentialCount` 重复播报。
- **影响**：AC-02 / AC-24 行业对标定时巡检在生产态不可用或重复骚扰播报。
- **变更归因**：931 残留。**证据状态**：评审者 1 发现 + 主审源码复核确认。**是否阻断**：是。
- **最小修复**：抽取真实巡检执行器（走 `open_web`/桌面巡检且仅统计本次新增高潜数），统一注入三处 `proactiveRoutineExecutor`。

---

### P1（重要，阻断合并 — 共 8 项）

| 编号 | 位置 | 问题机制与影响 | 归因 | 最小修复 |
|---|---|---|---|---|
| **R2-P1-1** | [viral.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/viral.repository.ts#L785-L807) | `listTimedOutPublishCandidatesPlatform` 把 `DISPATCHING` 错归入 `cutoff30m`（30 分钟）而非 `cutoff30s`（30 秒），导致派发 ACK 30 秒超时契约延迟 29.5 分钟失效 | **新引入回归**（修 R1 P1-6 引入） | 拆分为三条 `or`：`DISPATCHING` 用 `cutoff30s`、`NEED_HUMAN` 用 `cutoff15m`、`PUBLISHING` 用 `cutoff30m`；补扫表回归测试 |
| **R2-P1-2** | [agent-hitl.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L178-L193) | `listApprovals` 跨源合并分页在 `page > 1` 时 `vapp_*` 反复出现在每页顶部挤掉 `hitl_*` 记录，且忽略 `sort=expires_asc` | 931 新增 | 两路各拉前 `offset + pageSize` 条，按请求 `sort` 合并排序后再 `.slice(offset, offset + pageSize)` |
| **R2-P1-3** | [viral.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.routes.ts#L138-L159), [L241-L257](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.routes.ts#L241-L257), [L436-L494](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.routes.ts#L436-L494)；[viral-roi.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-roi.service.ts#L154) | ① 非 owner 账号 `ctx.storeId` 为空时在 `/tasks`、`/genes`、`/roi` 退化为 `null` 查全租户跨店数据；② 5 个路由层直写 DB 缺事务内 `actorVerifier` 实时撤权复核（且 `deconstruct/retry`、`resume` 仅改状态） | 931 残留 | 统一复用 `resolveScopedStoreId`（缺 `storeId` 或显式传他店一律 403）；5 个直写下沉至 Service 并调 `assertActorAndTenantActiveInTx` |
| **R2-P1-4** | [viral.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.routes.ts#L257-L297) | `POST /viral/drafts/:draftId/render` 客户端重试同一 `idempotencyKey` 时，`reserveRenderHold` 幂等返回旧 `holdId`，但每次生成全新 `renderJobId` 并入队，致多任务共享同一 `holdId` 引发结算竞态（且队列键缺 `tenantId`） | 931 新增 | `viral_render_jobs` 按 `(tenant_id, idempotency_key)` 复用已有 `renderJobId` 并加唯一约束；队列键改为 `viral_render:${ctx.tenantId}:${jobRow.id}` |
| **R2-P1-5** | [worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1066-L1079)、[desktop-sweeper.handler.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/desktop-sweeper.handler.ts#L115-L150)、[desktop-wss-handlers.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/desktop/desktop-wss-handlers.ts#L511-L530) | 935 离线队列 24h 过期清扫与门店停用自动取消仅回调 GEO 漏回调 `enqueueViralDesktopSettled`，导致 931 任务滞留且 932 素材/TRIAL 额度泄漏 | 931 残留 | 两处补齐 `isViralDesktopActionCode` → `enqueueViralDesktopSettled`（`PRE_SUBMIT_ABORTED`） |
| **R2-P1-6** | [lead.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/lead.repository.ts#L674-L676)、[agent-worker/worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/worker-app.ts#L476) | 944 作品成交 30 天左闭右开窗 SQL 误以 `lastTouchAt + 30d` 而非 `publishedAt + 30d` 判断（违反 AC-23）；`agent-worker` 漏订 `onAttributionChanged` | 931 残留 | `wonAt` 按各 `sourceObjectId` 的 `[publishedAt, publishedAt + 30d)` 过滤；`agent-worker` 同步订阅冲正事件 |
| **R2-P1-7** | [WorkbenchPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/WorkbenchPage.tsx#L354-L355)、[useWorkbenchController.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L1372-L1378)、[ViralCenterPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/viral/ViralCenterPage.tsx#L91-L95), [L793](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/viral/ViralCenterPage.tsx#L793)、[viral-draft.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-draft.service.ts#L127-L269) | ① `ViralCenterPage` 未消费 `draftId` 深链、无发布/送审入口、`onChangeAsset` 为假提示；② 工作台 `AUTO_CHECK` 后端未实现却误报「已发起核实」；③ `feedAndDeconstruct`/`generateDrafts` 未接真实抓链/模型/932 选材 Port | 931 残留 | 消费 `draftId` 自动打开弹窗并补发布/素材选择闭环；核实改为人工核实流或真实桌面核查；注入 932 选材与拆解/生成 Port |
| **R2-P1-8** | [ViralCenterPage.test.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/viral/ViralCenterPage.test.tsx#L1-L188)、[viral.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/viral.pg-redis.integration.test.ts) | `ViralCenterPage.test.tsx` 仅 1 个老板 happy-path（缺运营角色隔离、只读态、监控弹窗、雷达追爆、`draftId` 深链）；缺 `DISPATCHING` 30s 超时扫表防复发测试 | 931 残留 | 补齐角色/只读态/交互/深链 UI 测试与 `DISPATCHING` 30s 扫表测试 |

---

## 5. 双 UI 门禁与非阻断建议（R2）

### 5.1 `web-design-guidelines` 残留清单（已由首轮 24 处收敛至 9 处，非阻断）
```text
## packages/ui/src/viral/viral-components.tsx
packages/ui/src/viral/viral-components.tsx:128 - estimatedPointsText missing tabular-nums
packages/ui/src/viral/viral-components.tsx:194 - durationText missing tabular-nums
packages/ui/src/viral/viral-components.tsx:222 - flex child with truncate missing min-w-0
packages/ui/src/viral/viral-components.tsx:311 - ViralGeneCard heading missing text-pretty

## packages/ui/src/ai/a2ui-viral-cards.tsx
packages/ui/src/ai/a2ui-viral-cards.tsx:49 - heading missing text-pretty
packages/ui/src/ai/a2ui-viral-cards.tsx:151 - heading missing text-pretty

## apps/web-merchant/src/pages/viral/ViralCenterPage.tsx
apps/web-merchant/src/pages/viral/ViralCenterPage.tsx:413 - loading status text missing aria-live="polite"
apps/web-merchant/src/pages/viral/ViralCenterPage.tsx:435 - refresh radar button missing loading state during async request
apps/web-merchant/src/pages/viral/ViralCenterPage.tsx:683 - <label htmlFor="viral-monitor-sensitivity"> has no matching id on SelectInput
```

### 5.2 其他非阻断建议（R2 P2）
1. `viral.routes.ts:571-575`：`pre-submit-check` 鉴权拿到 `authed.deviceId` 后透传核验目标 `accountSlotId` 归属该设备。
2. `viral.routes.ts:397`：重试幂等键去 `Date.now()`，改为请求入参或 `itemId + updatedAt` 派生。
3. `[R1]` 空异常（`viral.module.ts:113`、`worker-app.ts:708,770`、`douyin-video.driver.ts:149`、`wechat-channels-video.driver.ts:132`、`terminal-receipt-queue.ts:27,43,68,74`）补充 `logger.warn`（`terminal-receipt-queue.ts` 区分 `ENOENT` 与 JSON 损坏）。
4. `a2ui-business-cards.tsx:672-696`：`viral_deconstruct_card` / `viral_publish_card` 透传 `readonlyMode`。
5. `ViralCenterPage.tsx`（812 行）按 Tab/弹窗拆分至 ≤ 300 行，并修复 `ViralPhoneStage`（L761-767）硬编码时长与形态标签。
6. `publish-state-machine.ts:70`：核对 BR-12 互动率分子是否按 PRD FR-10 移除 `shares`；`agent-hitl.service.ts:277,355,402` 将 `getPendingCount`/`canDecide` 对齐双权限 `['content.publish', 'desktop.operate']`；`viral-radar.service.ts:132-146` 改为先查再鉴权最后更新。

---

<details>
<summary>历史记录：首轮评审报告（2026-12-23 · 已归档供对照）</summary>

# Feature 931 代码评审报告（L4 独立三方评审 · 首轮）

> **评审对象**：`mai-specs/931-viral-content-factory`（一键追爆内容工厂与多平台矩阵发布闭环）当前工作区实现  
> **有效需求来源**：[PRD.md](../spec/PRD.md)（v1.0 已冻结，AC-01～33）· [TECH_DESIGN.md](../design/TECH_DESIGN.md)（v1.2）· [CODE_DESIGN.md](../design/CODE_DESIGN.md)（v1.2）· [design_review.md](design_review.md)（L4 方案复评 5 项 P1 条件）  
> **固定比较基线**：`HEAD = 8508a78be15a227384166a5b99be52f505ff146e`（`main`）+ 当前工作区全部未提交变更（50 个 modified 文件 + 35 个 untracked 代码/迁移/测试文件，不含 `mai-specs/931-viral-content-factory/`）  
> **风险分级**：**L4**（涉及积分计费与逾额前置预检、多租户与跨店权限边界、桌面端新渠道发布与回采协议、异步成片与扫表状态机、独立一级 UI 与 A2UI 卡片）  
> **评审日期**：2026-12-23  
> **总体结论**：**修改后重新审查（不建议合并）**

---

## 1. 总体结论与 L4 三方独立裁决

本轮按 `.agents/rules/sdd-governance.md` 与 `risk-review.md` 的 L4 治理契约，主审并行派发 **3 位只读独立 `code-review` 评审者**（各自独立读取相同基线与需求，承担不同职责）并由主审执行实机命令验证与关键代码复核：

| 评审职责 | 实际执行者（独立只读子 Agent） | 独立结论 | 关键发现摘要 |
|---|---|---|---|
| **职责 1：业务契约、AC 覆盖、权限/套餐/合规/HITL 与跨模块回归** | `Contract & Domain Reviewer` (`d137b0a8`) | **需要修改**（3 P0 / 5 P1 / 3 P2） | `vapp_` 被路由层 `HitlApprovalIdSchema` 422 拦死；多条核心 API/桌面派发/`sys_viral`/946 触发为空壳或断连；写路由缺 `isWriteAction: true` 与跨店/冻结校验；944 缺 30 天窗与冲正接线；`VIRAL_TRIAL_QUOTA_EXHAUSTED` 漏白名单 |
| **职责 2：多租户隔离、计费并发、异步状态机与异常恢复** | `Isolation, Billing & Recovery Reviewer` (`39cde9c6`) | **需要修改**（3 P0 / 4 P1 / 2 P2） | DB 迁移/RLS/仓储层与纯领域状态机质量较高，但渲染入口与 `worker-app.ts` 消费/补结全为空壳桩；R2-P1-3 935 超时写入与终态回调 4 处断连；`pre-submit-check` Fail-Open 且 `TerminalReceiptQueue` 零接线；4 路由跨店越权 |
| **职责 3：架构复用、性能规模、双 UI 门禁与测试可信度** | `Architecture, Perf, UI & Test Reviewer` (`98350c8c`) | **需要修改**（2 P0 / 6 P1 / 多项 P2 + `file:line` 清单） | 工作台 931 A2UI 动作未接线致点击失效/抛错；`ViralCenterPage` 分镜弹窗硬编码假数据且提交不调后端；`[B2]` 金额浮点除法；`getRoiOverview` N+1；`viral-maintenance` 无游标饿死；多目标发布缺排序锁序；真机与 UI 测试覆盖缺口大 |
| **主审实测与交叉复核** | 主编排者（实机命令 + 源码逐项核对） | **修改后重新审查** | 实测 `pnpm turbo run typecheck --continue` 暴露 **4 处由 931 直接引入的 TS 编译阻断**（`@lingshu/redis`、`@lingshu/ui`、`@lingshu/core-domains`、`apps/api`）；逐项复核三方 P0/P1 行号均实锤成立 |

**合并成立条件**：全部 **7 项 P0** 与 **8 项阻断级 P1（P1-1 ~ P1-8）** 必须修复完毕，通过全仓受影响包 `typecheck`、`pnpm check:constraints`（消解 `[B2]`）、补齐真机 PG+Redis 负向/并发/撤权集成测试与 UI 交互测试，并完成 L4 复评后方可合并。

---

## 2. 范围、已执行验证与证据边界

### 2.1 已执行实机验证记录

| 检查命令 | 目标版本 | 退出码 | 实际观察 |
|---|---|---|---|
| `pnpm check:constraints` | `8508a78` + 工作区 | `0` | SQL(59)/TS(1667)/UI(668) 约束门禁与 30 个规则单测通过；输出 **1 处 `[B2]`**、**6 处 `[R1]`**、**32 处 `[P2]`** 启发式待评审提示（下文已逐项核对） |
| `pnpm turbo run typecheck --continue` | `8508a78` + 工作区 | `2`（失败） | **931 直接引入 4 处新增/回归编译错误**（见 `P0-1`）；另有若干历史测试文件存量 TS 错误（归因已隔离，不计入本次阻断） |
| `pnpm --filter @lingshu/shared test src/viral.test.ts src/a2ui-actions.test.ts src/geo.test.ts src/system-capability-pack.test.ts` | `8508a78` + 工作区 | `0` | 4 文件 17 用例全部通过 |
| `pnpm --filter @lingshu/ui test src/viral/viral-components.test.tsx` | `8508a78` + 工作区 | `0` | 2 用例通过（但仅 SSR 字符串快照且 `LiquidActionProvider` 缺必填 props 导致 `tsc` 失败） |
| `pnpm --filter @lingshu/desktop-agent test src/drivers/viral-931-drivers.test.ts src/drivers/drivers.test.ts` | `8508a78` + 工作区 | `0` | 2 文件 14 用例全部通过 |
| `pnpm --filter @lingshu/core-domains test src/viral/domain/viral-domain.test.ts` | `8508a78` + 工作区 | `0` | 5 用例全部通过 |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains test src/viral/viral.pg-redis.integration.test.ts` | `8508a78` + 工作区 | `0` | 1 用例通过（139ms，真机 PG+Redis；但存在严重覆盖缺口，见 `P1-8`） |
| `pnpm --filter @lingshu/web-merchant test src/App.test.tsx src/layout/merchant-nav.test.ts` & `pnpm --filter @lingshu/web-admin test src/pages/tenants/manual-activate-diff.test.ts` | `8508a78` + 工作区 | `0` | 20 + 4 用例全部通过 |

### 2.2 已通过的底座亮点（无需推倒重来）
- **SSOT 契约与套餐目录**：`packages/shared/src/{viral,a2ui-actions,a2ui-catalog,system-capability-pack,geo,jobs,proactive-routine,subscription,tenant,ids}.ts`、`packages/billing/src/domain/plans.ts`（2/5/15/50 与 TRIAL 3 次）、`apps/web-admin/src/pages/tenants/manual-activate-diff.ts` 完整对齐。
- **数据库迁移与多租户仓储四重防线**：`0057_viral_content_factory.sql`（14 表）与 `0058_lead_assets_viral_ext.sql`（1 表 + 2 索引）均零物理外键、逻辑外键建索引、全表全字段中文 `COMMENT`、全表 `FORCE RLS`；`viral_approvals` 已建防重复送审部分唯一索引（`R2-P1-2` 已闭环）；`viral.repository.ts` 与 `assets/distribution.ts` 全部显式必填 `tenantId: TenantId` 且按排序 `uniqueAssetIds` 固定锁序批量更新。
- **领域纯函数与夹具零残留**：`radar-scoring.ts`、`differentiation.ts`、`snapshot-hash.ts`、`metrics-window.ts`、`publish-state-machine.ts` 边界严密；`viral-fixture-cleanup.ts` 覆盖 14 张 `viral_*` 表 + `asset_work_contributions` + Redis `SCAN`，无全库清理（S1 通过）。
- **视觉基础门禁**：零紫色、零原生表单控件、零 Drawer、U4 业务层仅布局、画廊 10 组件登记（U5）、导航重构（`/content` 下线、`/viral` 上线、`/growth→/geo` 且无 `/geo/geo`）全部通过。

---

## 3. 关键发现（主审去重裁决，按 P0 / P1 / P2 排序）

### P0（阻断合并 — 共 7 项）

#### [P0-1] 全仓编译阻断：931 直接引入 4 处 TypeScript 类型错误导致 4 个核心包 build/typecheck 失败
- **位置**：
  - [types.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/redis/src/bullmq/types.ts#L16-L19)：`BULLMQ_QUEUE_LOCK_DURATION_MS` 缺少 `viral_media_render` 键（TS2741），破坏 `@lingshu/redis` build & typecheck；
  - [viral-components.test.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/viral/viral-components.test.tsx#L90)：`<LiquidActionProvider adapter={adapter}>` 缺少必填 `surfaceId`、`catalogId`（TS2739），破坏 `@lingshu/ui` build & typecheck；
  - [viral.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/viral.pg-redis.integration.test.ts#L35)：`Redis | undefined` 与 `RedisScanDeleteClient | undefined` 类型不匹配（TS2322），破坏 `@lingshu/core-domains` build & typecheck；
  - [agent-hitl.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L313-L320)：`vapp_` 分支返回 `approval: null` 破坏性改变 `decideApproval` 返回类型，导致 `apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts` 与 `agent-hitl-presets-skills-replay.pg-redis.integration.test.ts` 出现 9 处 TS18047 回归。
- **变更归因**：931 新增 / 回归。**证据状态**：主审 `pnpm turbo run typecheck --continue` 实测确认。**是否阻断**：是。
- **最小修复**：① `packages/redis/src/bullmq/types.ts` 补充 `viral_media_render: 600_000`；② 修正两个 931 测试文件类型；③ `decideApproval` 对 `vapp_` 路径采用独立返回判别联合或封装兼容视图，避免破坏既有 `hitl_` 调用方类型契约。
- **复验方式**：对 `@lingshu/redis`、`@lingshu/ui`、`@lingshu/core-domains`、`@lingshu/api` 运行 `typecheck` 零 931 相关报错。

#### [P0-2] R2-P1-1 审批路由断层：工作台与审批中心无法审批任何 `vapp_*` 追爆审批单
- **位置**：
  - [merchant-agent-governance.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/merchant-agent-governance.routes.ts#L194-L199)
  - [agent-hitl.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L233-L253)
- **触发条件与问题机制**：用户在工作台点击 `ViralDraftCard` 审批（`HITL_DECISION` 传 `vapp_*`）调 `POST /api/v1/merchant/agent/approvals/:approvalId/decide` 时，路由层使用 `HitlApprovalIdSchema`（强制 `hitl_` 前缀）校验参数，100% 在进入 Service 前被 422 拦死；且 `GET /agent/approvals` 与 `GET /agent/approvals/pending-count` 未聚合 `viral_approvals`。
- **影响**：R2-P1-1 未闭环，AC-07 / AC-11 / AC-26 审批链路完全不可用。
- **变更归因**：931 新增遗漏。**证据状态**：评审者 1 发现 + 主审源码复核确认。**是否阻断**：是。
- **最小修复**：路由参数校验改为 `z.union([HitlApprovalIdSchema, ViralApprovalIdSchema])`；补齐审批列表与待审角标计数对 `viral_approvals` 的聚合（或提供统一接口在 `/approvals` 合并）。

#### [P0-3] 核心后端执行链路大面积为空壳桩或未接线（渲染/刷新/派发/补结/`sys_viral`/946 触发）
- **位置**：
  - [viral.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.routes.ts#L59-L74), [L134-L138](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.routes.ts#L134-L138), [L235-L256](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.routes.ts#L235-L256)：`POST /viral/drafts/:draftId/render` 为空壳（无最前置余额预检、60s 校验、978 Hold、`viral_render_jobs` 落库与入队）；`/radar/refresh` 与 `/roi/works/:itemId/refresh` 仅写冷却键不触发巡检/回采；缺失 `retry`、`resume`、`deconstruct/retry`、`trend` 路由；
  - [worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L696-L709), [L842-L867](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L842-L867)：`VIRAL_VIDEO_RENDER` 为 no-op 桩未调用 `executeViralVideoRenderJob`；`createViralMaintenanceHandlers` 漏注 `settlePendingRenderJob` / `onPublishTimedOut` / `onMetricsCollectDue` 导致补结与回采静默跳过；其余 4 个 931 异步处理器均为空桩；
  - [viral-publish.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-publish.service.ts#L101-L185) & [viral-draft.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-draft.service.ts#L45-L176)：写入 `DISPATCHING` 后未真实派发 935 桌面端；`feedAndDeconstruct`/`generateDrafts` 写入固定静态文本未接真实抓链/识图/模型与 978 Hold；
  - [sys-viral.pack.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-viral.pack.ts#L24-L110) & [app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1506-L1536)：`sys_viral` 工具为 stub 且无 A2UI Surface；`proactiveRoutineExecutor` 未注入 `viralBenchmarkSweepTrigger` 导致 946 巡检必失败。
- **影响**：AC-02～AC-11、AC-16、AC-19 端到端链路及 978 聚合补结恢复在运行态全部断链。
- **变更归因**：931 新增未完成接线。**证据状态**：评审者 1 + 评审者 2 交叉印证 + 主审源码复核确认。**是否阻断**：是。
- **最小修复**：补齐上述路由/服务编排、`worker-app.ts` 处理器与补结回调真实装配、`app.ts` 的 `viralBenchmarkSweepTrigger` 注入及 `sys_viral` 真实服务调用与 A2UI 卡片产出。

#### [P0-4] R2-P1-3 935 超时写入与终态回调 4 处断连，导致 931 任务误杀或永久卡死
- **位置**：
  - [desktop-wss-handlers.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/desktop/desktop-wss-handlers.ts#L360-L445), [L535-L558](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/desktop/desktop-wss-handlers.ts#L535-L558)：`dispatchNextQueuedForDevice` 离线补跑仍硬编码 15m 未对 931 写 30m；`handleHandsResult` 缺失 `isViralDesktopActionCode` 终态回调；
  - [slot-manager.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/desktop-agent/src/main/slot-manager.ts#L446-L450)：桌面端人工接管定时器硬编码 `10 * 60_000` 未对 931 放宽至 15m；
  - [worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L825-L839)：`runDesktopRunningTimeoutSweeper` 漏传 `enqueueViralDesktopSettled`；
  - [viral.module.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.module.ts#L103-L105)：`cancelExecutionBestEffort` 为空函数，超时不向桌面端发 `cancelExecution`。
- **影响**：931 桌面端发布完云端永远收不到终态；10m–15m 人工验证与 15m–30m 离线补跑被误杀；超时后存在迟到双帖风险。
- **变更归因**：931 新增遗漏。**证据状态**：评审者 2 发现 + 主审复核确认。**是否阻断**：是。
- **最小修复**：按 931 动作码打通 30m/15m 超时写入与端侧计时；在 `handleHandsResult` 与 `worker-app.ts` 接入 `enqueueViralDesktopSettled`；将 `cancelExecutionBestEffort` 接到真实 `desktopHandsGateway.sendCancel`。

#### [P0-5] 桌面端 `pre-submit-check` Fail-Open 且 `TerminalReceiptQueue` 零接线
- **位置**：
  - [slot-manager.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/desktop-agent/src/main/slot-manager.ts#L413-L473)、[douyin-video.driver.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/desktop-agent/src/drivers/douyin-video.driver.ts#L88)、[wechat-channels-video.driver.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/desktop-agent/src/drivers/wechat-channels-video.driver.ts#L72)
  - [viral.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.routes.ts#L199-L203)
  - [index.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/desktop-agent/src/main/index.ts#L98-L180)、[wss-client.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/desktop-agent/src/main/wss-client.ts#L195-L197)
- **触发条件与问题机制**：① `slot-manager.ts` 未给驱动注入 `preSubmitCheck`，而驱动层以 `if (ctx.preSubmitCheck)` 做可选判断，导致生产运行时直接跳过复核点发布（Fail-Open）；② 云端 `POST /viral/desktop/pre-submit-check` 错挂商家 Session 守卫 `requireMerchantAuth()`，桌面设备凭证无法调用；③ `TerminalReceiptQueue` 在 `desktop-agent` 中零引用，且 WSS 缺 `hands.result_ack` 协议。
- **影响**：已撤权/改稿/违规内容不会被提交前拦停；发布成功瞬间断网则终态回执永久丢失（违背 P0-5 / P2-3）。
- **变更归因**：931 新增。**证据状态**：评审者 1 + 评审者 2 交叉印证 + 主审复核确认。**是否阻断**：是。
- **最小修复**：新增设备鉴权端点 `POST /api/v1/public/desktop/viral/pre-submit-check` 并在 `slot-manager.ts` 注入；驱动层改为 `if (!ctx.preSubmitCheck)` 必报 `PRE_SUBMIT_ABORTED`；在 `index.ts`/`wss-client.ts`/`desktop-wss.gateway.ts` 接入 `TerminalReceiptQueue` + `hands.result_ack`。

#### [P0-6] 权限、跨店隔离、租户冻结与提交前实时撤权多处漏洞（违反 INV-01 / INV-04 / R2-P1-4）
- **位置**：
  - [viral.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.routes.ts#L38-L256)：所有写路由均未传 `isWriteAction: true`；`/radar/refresh`、`/roi/works/:itemId/refresh`、`/render-jobs/:jobId/cancel`、`/publish-items/:itemId/archive-hide` 缺失 `ctx.role !== 'tenant_owner'` 跨店 `storeId` 校验与 `desktop.operate` 权限校验；`archive-hide` 未限制终态；
  - [viral-publish.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-publish.service.ts#L413-L453) & [viral.module.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.module.ts#L91-L101)：`preSubmitCheck` 未校验 `item.desktopExecutionId === input.desktopExecutionId`，且未查 DB 复核 `authorizerUserId` 仍 `ACTIVE` + 双权限 + 租户非冻结 + 设备 `ACTIVE`；
  - [viral-publish.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-publish.service.ts#L492-L579)（`reconcilePublishItem`/`cancelScheduledItem`）、[viral-radar.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-radar.service.ts#L127-L137)、[viral-roi.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-roi.service.ts#L244-L269)：均漏调 `actorVerifier.assertActorAndTenantActiveInTx`。
- **影响**：同租户跨店越权操作、`FROZEN_READONLY` 禁写被绕过、撤权旧会话在提交前与管理操作中放行（破坏 AC-13 / AC-16 / AC-17 / AC-28）。
- **变更归因**：931 新增。**证据状态**：评审者 1 + 评审者 2 交叉印证 + 主审复核确认。**是否阻断**：是。
- **最小修复**：全量写路由补 `isWriteAction: true` 与跨店/权限/终态守卫；全部写 Service 与 `preSubmitCheck` 事务开头执行 DB 级 `assertActorAndTenantActiveInTx` + `desktopExecutionId` 校验。

#### [P0-7] 工作台 931 A2UI 卡片动作未接线 & `ViralCenterPage` 分镜弹窗硬编码假数据且提交不调后端
- **位置**：
  - [WorkbenchPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/WorkbenchPage.tsx#L274-L354)（缺 `viral_storyboard_editor` 弹窗分支）
  - [useWorkbenchController.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L1100-L1370)（`directApiHandlers` 缺 `viral.retry_publish`、`viral.reconcile_publish`、`viral.refresh_metrics`，点击触发 `throw new Error`）
  - [ViralCenterPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/viral/ViralCenterPage.tsx#L86-L90), [L422-L428](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/viral/ViralCenterPage.tsx#L422-L428), [L575-L631](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/viral/ViralCenterPage.tsx#L575-L631)（分镜弹窗硬编码文案/素材，`onSubmit` 仅弹 `toast.success` 不调 API；雷达追爆未传 `radarItemId`；监控弹窗未加载既有列表）
- **影响**：工作台与追爆中心核心 UI 闭环均断裂或“假成功”。
- **变更归因**：931 新增。**证据状态**：评审者 3 + 评审者 1 交叉印证 + 主审源码复核确认。**是否阻断**：是。
- **最小修复**：补齐工作台 `onInspectModal` 与 `directApiHandlers` 接线；`ViralCenterPage` 分镜弹窗加载真实草稿数据并接入 `PUT /drafts/:draftId` 与 `POST /tasks/:id/publish`，雷达追爆透传 `radarItemId`，监控弹窗展示并维护既有配置。

---

### P1（重要 — 共 9 项，其中 P1-1 ~ P1-8 阻断合并）

| 编号 | 位置 | 问题机制与影响 | 阻断 | 最小修复 |
|---|---|---|---|---|
| **P1-1** | [ViralCenterPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/viral/ViralCenterPage.tsx#L269) | 成交金额使用 `(row.wonAmountCents / 100).toFixed(2)` 浮点除法，触犯宪章第 8 条及 `check:constraints [B2]` 提示 | **是** | 改为整数分拆格式化或安全 `Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' })` 辅助函数 |
| **P1-2** | [lead.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/lead.repository.ts#L622-L665)、[app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1541-L1562) | 944 作品归因未按 `[publishedAt, publishedAt + 30d)` 左闭右开窗口过滤线索/高意向；`leadEventBus` 无 `onAttributionChanged` 冲正订阅者（破坏 AC-21/23/30） | **是** | `queryViralAttributionMetricsBatch` 按作品 `publishedAt` 判窗；`app.ts` 订阅 `onAttributionChanged` 入队 `VIRAL_LEAD_ATTRIBUTION_RECALC` |
| **P1-3** | [viral-publish.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-publish.service.ts#L533-L620) | `reconcilePublishItem`（未发/已发）与 `cancelScheduledItem` 漏释 932 活跃引用（素材永锁无法删除），且核实已发漏写 7 天冷却、944 归因与 24h 回采排期 | **是** | 抽取共享事务内助手函数复用 `syncAssetReferencesSystemInTx`、`recordAssetUsageSystemInTx`、944 归因与回采排期 |
| **P1-4** | [errors.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/errors.ts#L491-L529) | `VIRAL_TRIAL_QUOTA_EXHAUSTED`（403）漏加 `PORTAL_FORBIDDEN_KEEP_CODES`，前端会整页跳 `/forbidden` 无法原位展示升单指引（AC-12/25） | **是** | 将 `'VIRAL_TRIAL_QUOTA_EXHAUSTED'` 加入 `PORTAL_FORBIDDEN_KEEP_CODES` |
| **P1-5** | [viral-draft.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-draft.service.ts#L170-L176), [L254-L263](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-draft.service.ts#L254-L263) | BR-16 差异化比对 `stripTokens` 漏传平台中文名与引流暗号，`generateDrafts` 直接写死 `'PASS'` 未执行检测 | **是** | `generateDrafts` 与 `updateDraft` 统一调用 `checkCrossPlatformDifferentiation` 并补全 `VIRAL_PLATFORM_LABELS` 与 `attributionHookJson.token` |
| **P1-6** | [viral-roi.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-roi.service.ts#L152-L158)、[viral-maintenance.handlers.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/viral-maintenance.handlers.ts#L28-L81)、[viral.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/viral.repository.ts#L448-L460) | `getRoiOverview` 存在最多 100 次 N+1 `findDraftById` 查询；`viral-maintenance` 无游标且未在 SQL `WHERE` 过滤超时阈值，存在首批失败或正常任务排满 `LIMIT 100` 致永久饿死（违背宪章第 11 条与规则 07） | **是** | 新增 `findDraftsByIds` 批量查询；维护扫表改用稳定 `(ts, id)` 游标并在 SQL 层过滤超时/重试退避 |
| **P1-7** | [viral-publish.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-publish.service.ts#L205-L210), [L261-L265](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-publish.service.ts#L261-L265) | 多目标矩阵发布按请求顺序 `FOR UPDATE` 锁草稿，并发反序请求可触发 PG `40P01` 死锁 | **是** | 进入锁循环前按 `draftId` 字典序稳定排序 |
| **P1-8** | [viral.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/viral.pg-redis.integration.test.ts#L43-L137)、[viral-components.test.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/viral/viral-components.test.tsx#L86-L94) | 真机集成测试空分镜未覆盖真实素材占位、逾额拦截、并发改稿作废审批、撤权旧会话、超时转 `NEEDS_RECONCILE`、BR-16 与 TRIAL 限额；UI 单测仅 SSR 字符串且 Adapter 属性名写错、`ViralCenterPage` 无测试 | **是** | 补齐真机 PG+Redis 负向/并发/撤权集成测试；UI 改用 `@testing-library/react` 补状态矩阵与键盘/点击分发测试 |
| **P1-9** | [viral-video-render.handler.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/viral-video-render.handler.ts#L240), [L286-L307](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/viral-video-render.handler.ts#L286-L307)、[viral-publish.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-publish.service.ts#L202-L250)、[app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1455-L1461) | 渲染 FFmpeg 仅拼接 `audioFiles[0]` + 纯色背景且 `holdId!` 未非空校验；运营送审漏检视频成片版本与 TRIAL 只读限额；`app.ts` 重复实例化 `createViralModule` 且硬编码 `assetVersion: 'v1'` | 否（建议同批修复） | 校验 `if (!holdId)` 并补齐多段音频/素材合成；补运营送审前置校验；`app.ts` 单例化并读取真实合规版本号 |

---

## 4. `check:constraints` 启发式提示与双 UI 门禁逐项核查

### 4.1 `[R1]` 空异常与 `[P2]` 循环 I/O 逐项裁决
- **`[R1]` 空异常处理（6 处，非阻断，建议补观测日志）**：
  - `douyin-video.driver.ts:138`、`wechat-channels-video.driver.ts:121`（`finally` 清理临时视频）：不吞业务异常，建议改为 `logger.warn`；
  - `terminal-receipt-queue.ts:53,59,61`（清理残留临时目录）：建议补 `warn`，且 L29 `list()` 区分 `ENOENT` 与 JSON 损坏；
  - `lead-event-bus.ts:61`：隔离订阅者异常意图合理，建议接入可选 `logger?.warn` 避免 931 归因冲正静默失败。
- **`[P2]` 循环等待 I/O 分类**：
  - **合理有界串行**：`viral-draft.service.ts:148,165`（≤3 平台）、`viral-video-render.handler.ts:143`（有界并发 3）、`desktop-sweeper.handler.ts:342`（分布式锁+游标+租户隔离）、`douyin-video.driver.ts` / `wechat-channels-video.driver.ts`（人工接管 ≤5 轮）、`viral-fixture-cleanup.ts`（测试夹具按表清理）。
  - **需修复（已升 P1-6）**：`viral-roi.service.ts:152-158`、`viral-maintenance.handlers.ts:36,42,72,74,95`。
  - **P2 可合并优化**：`viral-publish.service.ts:457`（批量 `recordAssetUsageBatchSystemInTx`）、`viral-draft.service.ts:303-306`（按 `cancelledIds` 批量更新）、`viral-radar.service.ts:63,76`（多行 `ON CONFLICT`）、`viral.repository.ts:335`（`updateDraftDiffBatch` 改真批量或改名）。

### 4.2 双 UI 门禁审查结论
1. **`lingshu-ui-ux`**：零紫色、零原生表单控件、零 Drawer、U4、U5 画廊登记、导航重构通过；**P0-7**（工作台 A2UI 动作未接线与分镜弹窗假提交）、**P1-1**（金额浮点）、**P2**（`ViralCenterPage.tsx:541` 含研发词「最前置余额预检」、`:397` ≥60s 格式化为 `00:75`、`:108` 首屏闪现空态、`ViralDraftCard` 只读态仍展示「分镜微调」、634 行超体量建议拆分）待改。
2. **`web-design-guidelines` 逐行审计清单（`file:line`）**：
```text
## packages/ui/src/viral/viral-components.tsx
packages/ui/src/viral/viral-components.tsx:34 - numeric quota display missing tabular-nums
packages/ui/src/viral/viral-components.tsx:63 - <img> missing explicit width, height and loading="lazy"
packages/ui/src/viral/viral-components.tsx:81 - flex child with truncate missing min-w-0
packages/ui/src/viral/viral-components.tsx:82 - metricText missing tabular-nums
packages/ui/src/viral/viral-components.tsx:83 - heading missing text-pretty / text-wrap: balance
packages/ui/src/viral/viral-components.tsx:136 - URL input missing type="url", inputMode="url", spellCheck={false}
packages/ui/src/viral/viral-components.tsx:142 - placeholder should end with "…"
packages/ui/src/viral/viral-components.tsx:151 - image count indicator missing tabular-nums
packages/ui/src/viral/viral-components.tsx:156 - "10MB" → "10&nbsp;MB"
packages/ui/src/viral/viral-components.tsx:169 - character counter missing tabular-nums
packages/ui/src/viral/viral-components.tsx:208 - <video> missing captions/accessible description
packages/ui/src/viral/viral-components.tsx:210 - <img> missing explicit width and height
packages/ui/src/viral/viral-components.tsx:265 - timeRangeLabel missing tabular-nums
packages/ui/src/viral/viral-components.tsx:356 - reuseCount KPI missing tabular-nums
packages/ui/src/viral/viral-components.tsx:360 - leadsCount KPI missing tabular-nums
packages/ui/src/viral/viral-components.tsx:364 - dealsCount KPI missing tabular-nums

## packages/ui/src/ai/a2ui-viral-cards.tsx
packages/ui/src/ai/a2ui-viral-cards.tsx:197 - long platform/account label missing truncate or break-words

## apps/web-merchant/src/pages/viral/ViralCenterPage.tsx
apps/web-merchant/src/pages/viral/ViralCenterPage.tsx:108 - missing loading state before initial fetch resolves (flashes EmptyState)
apps/web-merchant/src/pages/viral/ViralCenterPage.tsx:269 - hardcoded currency formatting (wonAmountCents / 100).toFixed(2) → use Intl.NumberFormat with integer-safe conversion ([B2])
apps/web-merchant/src/pages/viral/ViralCenterPage.tsx:397 - duration formatting 00:SS breaks when durationSec >= 60
apps/web-merchant/src/pages/viral/ViralCenterPage.tsx:490 - hardcoded percentage formatting .toFixed(2) → use Intl.NumberFormat
apps/web-merchant/src/pages/viral/ViralCenterPage.tsx:557 - SelectInput lacks visible <label>
apps/web-merchant/src/pages/viral/ViralCenterPage.tsx:567 - TextInput missing <label> and aria-label; placeholder missing "…"

## apps/web-merchant/src/pages/WorkbenchPage.tsx
apps/web-merchant/src/pages/WorkbenchPage.tsx:274 - onInspectModal missing viral_storyboard_editor handler (silent no-op)
```

---

## 5. 其他非阻断建议（P2）
1. `publish-state-machine.ts:67`：综合互动率分子当前包含 `shares`，请对照 PRD BR-12 / AC-23（「赞藏评合计 / 播放或曝光合计」）核对口径。
2. `viral-publish.service.ts:522-554`：`settlePublishOutcome` 失败分支补充 `canTransitionPublishItem(item.status, 'FAILED')` 状态机守卫。
3. `terminal-receipt-queue.ts:24-47`：为同一 JSON 文件的 `enqueue`/`acknowledge` 增加串行写锁 + 临时文件 `rename` 原子替换。
4. `ViralCenterPage.tsx`（634 行）、`viral-publish.service.ts`（622 行）等大文件建议按 Tab / 职责拆分至 ≤ 300 行。

---

## 6. 待验证事项与下一步
- **修复后必验项**：
  1. 全部受影响包 `typecheck` 通过，零 931 相关 TS 报错；
  2. `pnpm check:constraints` 全绿且 `[B2]` 清零；
  3. 注入本地真机 `TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL` 跑通扩展后的 `viral.pg-redis.integration.test.ts`（覆盖真实素材占位、逾额拦截、并发改稿作废审批、撤权/冻结旧会话、935 12m/18m 不误杀与 15m/30m 转 `NEEDS_RECONCILE` + `cancelExecution`、`pre-submit-check` Fail-Closed、跨店 403、944 归因 30 天窗与冲正、978 聚合补结及零数据残留）；
  4. 补齐 `viral-components.test.tsx` 与 `ViralCenterPage` 的交互/角色/键盘测试；
  5. 真实外网抖音/视频号发布与回采仍属环境受限业务验收项，待修复并过 L4 复评后按 [TEST_PLAN.md](../test/TEST_PLAN.md) 执行人工真机验收。

</details>

---

## 第三轮复核结论

**基线**：`HEAD=8508a78` + 工作区未提交变更（R2 报告 11:08 之后又修改了 25 个文件，含 `viral.routes.ts`、`viral-draft/publish/roi.service.ts`、`viral.repository.ts`、`job-worker`/`agent-worker`/`api` 的 `app.ts`/`worker-app.ts`、`0057` 迁移、`ViralCenterPage.tsx` 等）。
**总体结论**：**有条件合并** —— 本轮未发现 P0/P1；条件为补齐 L4 要求的另两位独立评审者复评（本轮仅 1 位）与桌面端真机业务验收。

### 已执行验证

| 命令 | 退出码 | 观察 |
|---|---|---|
| `pnpm check:constraints` | 0 | 30 规则单测全过，UI 规范校验通过 |
| `pnpm turbo run typecheck`（9 个受影响包） | 2 | 仅剩未改动的存量测试报错（`api` 的 `review-fixes.pg-redis`、`admin-file.routes.test`、`external-operation-recovery`、`agent-hitl-edge-cases`，`agent-runtime` 测试）；931 文件零错误 |
| 真机 PG+Redis `viral.pg-redis.integration.test.ts` | 0 | 1 套件通过（684ms） |
| `pnpm --filter @lingshu/web-merchant test` | 0 | 36 文件 / 166 用例通过，含 `ViralCenterPage.test.tsx` 4 个用例（角色只读、监控弹窗、深链发布、`DISPATCHING` 30s 扫表） |

### R2 发现闭环（静态核对 + 上述测试）

| 编号 | 状态 | 证据 |
|---|---|---|
| R2-P0-1 渲染 COS/TTS 假桩 | 已闭环 | `job-worker/worker-app.ts:955-1035` 真实 `fileQueryPort`/`storageRegistry`/`fileService.ingestServerStream`，透传 `saveToCos`、`billingContext`，回传 `billingSummary` |
| R2-P0-2 `EXEC_SETTLED` 绕过 Service | 已闭环 | `worker-app.ts:861/1314` 统一调用 `viralPublishService.settlePublishOutcome` |
| R2-P0-3 935 派发/排期/回采未接线 | 已闭环 | `worker-app.ts:679/728/874/898` 装配 `viralDesktopDispatch`；`api/app.ts` 注入 `dispatchDesktopPublish`/触发器 |
| R2-P0-4 `viralPackDeps` 未注入 | 已闭环 | `agent-worker/worker-app.ts:667/867` |
| R2-P0-5 巡检触发器缺失 | 已闭环 | `job-worker:827`、`agent-worker:480` 注入 `viralBenchmarkSweepTrigger` |
| R2-P1-1 DISPATCHING 阈值 | 已闭环 | `viral.repository.ts:824-840` 30s/15m/30m 三段 |
| R2-P1-2 审批分页 | 基本闭环 | `agent-hitl.service.ts` 两路各取 `offset+pageSize`；见 P2-1 |
| R2-P1-4 渲染幂等 | 已闭环 | `0057` 迁移 `(tenant_id, idempotency_key)` 唯一索引；`prepareRenderJob` 返回 `created`，仅新建才入队；队列键含 `tenantId` |
| R2-P1-5 离线过期/停用漏回调 | 已闭环 | `desktop-sweeper.handler.ts:147/286/326` 走 `isViralDesktopActionCode` → `enqueueViralDesktopSettled` |
| R2-P1-6 成交 30 天窗 | 已闭环 | `lead.repository.ts:660-690` 按 `[publishedAt, +30d)`；`agent-worker` 订阅 `onAttributionChanged` |
| R2-P1-3 / 7 / 8 | 已闭环 | 路由统一经 Service；`AUTO_CHECK` 不再由前端发起；UI 测试已补 |

### 剩余发现

- **P2-1** `viral.repository.ts:372-383` `listApprovals` 硬 `limit(100)`，而 `agent-hitl.service.ts` 合并分页依赖其全量：某租户待办/已决 `vapp_*` 超过 100 条后，翻页会静默丢失更早的追爆审批。非阻断；建议接收 `limit=offset+pageSize` 参数并补 `COUNT`，修复后在 `total` 中计入。
- **P2-2** `viral.routes.ts` 渲染入口：`prepareRenderJob` 已落库但进程在 `enqueue` 前崩溃时，客户端重试得到 `created=false` 不再入队，任务将滞留 `QUEUED`。未能确认 `VIRAL_SETTLEMENT_RECOVERY` 是否覆盖此状态（**待验证**）；建议让回收扫表重投超过阈值仍为 `QUEUED` 的渲染任务，或重试时对 `QUEUED` 且无队列记录者补入队（BullMQ jobId 幂等）。
- **治理缺口（待办）**：L4 要求 3 位独立评审者，本轮为主审单人复核；合并前需再派 2 位。真实抖音/视频号外网发布与回采仍属 `TEST_PLAN.md` 人工真机验收项，未验证。
- UI 门禁：本轮未重跑 `web-design-guidelines` 全量逐行审计；R2 列出的 9 项非阻断残留（`tabular-nums`、`aria-live`、`htmlFor` 无 id 等）未复核，建议顺手清零。

---

## 第三轮补充：L4 独立双审复评与闭环

### 1. P2-1 / P2-2 修复落地
- **P2-1（审批翻页 100 条截断）**：
  - [viral.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/viral.repository.ts)：新增共用条件构造 `buildApprovalConds`（含 LIKE 通配符转义）与 `countApprovals`，`listApprovals` 支持动态 `limit` 与 `oldestFirst` 排序（次级键 `id`）。
  - [agent-hitl.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts)：`listApprovals` 按 `offset + pageSize` 拉取并用 `countApprovals` 累加 `total`；`getPendingCount` 改用精确计数。
  - 新增真机 PG 回归测试 [viral-approvals-paging.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/viral-approvals-paging.pg-redis.integration.test.ts)（150 条审批验证计数、>100 窗口、排序、关键字/申请人过滤及通配符转义）。
- **P2-2（渲染落库后入队前崩溃卡死 `QUEUED`）**：
  - 新增 [viral-render-enqueue.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral-render-enqueue.ts) 并在 [viral.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral.routes.ts) 接入：`QUEUED` 状态的幂等重放以 `buildStableDeliveryId` 补入队，队列层去重，`JOB_DELIVERY_CONFLICT` 视为已入队。
  - 新增单测 [viral-render-enqueue.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/viral/viral-render-enqueue.test.ts)（3 用例）。

### 2. L4 独立双审复评结果与 P1 闭环

| 评审职责 | 独立评审者 | 初始结论 | 关键发现 | 处置与复验 |
|---|---|---|---|---|
| **业务契约 / 权限 / 跨模块** | `Contract and Domain Reviewer R3` (`3f372599`) | 有条件合并（0 P0 / 1 P1） | **R3-P1-A**：`prepareRenderJob` 幂等重放未校验 `prev.draftId === draftId` 与 `prev.draftVersion === body.expectedVersion`，同键跨草稿/跨版本会串用任务与 Hold | **已闭环**：在 [viral-draft.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/services/viral-draft.service.ts) 增加 409 校验，并在 [viral.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/viral/viral.pg-redis.integration.test.ts) 补换草稿/换版本 409 回归（7/7 通过） |
| **隔离 / 计费并发 / 异步恢复** | `Isolation and Recovery Reviewer R3` (`e2131bd5`) | 有条件合并（0 P0 / 1 P1） | **R3-P1-B**：`executeViralVideoRenderJob` 未对 `SUCCEEDED`/`FAILED` 终态做幂等守卫，TOCTOU 补入队或 stall 重投可能重跑、回退终态或二次释放/提交 Hold | **已闭环**：在 [viral-video-render.handler.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/viral-video-render.handler.ts) 增加终态早返回守卫，并新增真机 PG 回归测试 [viral-video-render.idempotency.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/viral-video-render.idempotency.pg-redis.integration.test.ts)（2/2 通过） |

### 3. 最终实机验证汇总
- `pnpm check:constraints`：退出码 `0`（30 规则单测全绿、UI 规范通过）。
- `packages/core-domains` `src/viral`（真机 PG+Redis）：3 文件 / 7 用例全部通过（含 `viral-approvals-paging` 与 R3-P1-A 回归）。
- `apps/api` `src/modules/viral` 单测（3/3）+ HITL 真机 PG+Redis 集成测试（2 文件 / 11 用例）全部通过；`tsc --noEmit` 931 相关文件零报错。
- `apps/job-worker` `viral-video-render.idempotency.pg-redis.integration.test.ts`（真机 PG）：2/2 通过；`tsc --noEmit` 931 相关文件零报错。
- 产物路径校验：`validate-feature.mjs --artifact code-review` 返回 `valid: true`。

### 4. 非阻断后续项（P2，不阻塞合并）
1. 追爆审批与通用 HITL 的 72h 过期口径及列表/详情 `canDecide` helper 统一（`agent-hitl.service.ts`）。
2. 渲染任务长期滞留 `QUEUED`/`RUNNING`（用户未重试且无 stall 重投）的定时扫表兜底与 `cancelRenderJob` 即时释放 Hold（当前由通用 `CREDIT_HOLD_EXPIRY` 兜底）。
3. 列表深分页 `page` 上限与 R2 遗留的 9 项非阻断 UI 细节（`tabular-nums`、`aria-live`、`htmlFor` 对应 `id` 等）。
4. 真实外网抖音/视频号发布与互动数据回采：属环境受限业务验收项，按 [TEST_PLAN.md](../test/TEST_PLAN.md) 执行人工真机验收。
