# Feature 928 代码评审报告（L4 独立评审 · 第 3 轮终审）

> Feature：`928-wecom-followup-wakeup-and-moments` | 轮次：**第 3 轮 L4 完整独立代码评审（2026-12-25）** | 风险分级：`L4`
> 有效需求来源：[spec/PRD.md](../spec/PRD.md) · 技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) · 方案评审条件：[review/design_review.md](design_review.md)
> 本轮结论：**建议合并（0 P0 / 0 P1 / 3 非阻断 P2 — 3 位 L4 独立评审者一致建议合并，双 UI 门禁 P0/P1/P2 清零，11/11 真机 PG+Redis 集成测试全绿）**

[返回需求简报](../BRIEF.md)

---

## 一、第 3 轮总体结论与 L4 评审元数据

- **合并建议**：**建议合并（0 P0 / 0 P1，具备正式交付与合并条件；仅 AC-11 外网企微真机人工验收按约定留作发版前人工验收）**
- **核心进展**：
  1. **第 2 轮全部 4 项 P1（`P1-R2-01` ~ `P1-R2-04`）及顺手收口的 `P2-1` ~ `P2-4` 已全部彻底闭环**，并在第 3 轮复评中额外发现并即时闭环了同调用链上的多店起草/洞察权限缺口（`P1-R3-01`）与 `ScrmWakeupDetailModal.tsx` 2 项 UI P2 细节。
  2. **多店权限隔离全入口闭环**：`assertWecomStoreScope` 覆盖唤醒（`scanSilentOpportunities`、`draftCampaign`、`updateCampaignDraft`、`decideCampaign` 锁前+锁内、`nudgeUnconfirmedStaff`）、朋友圈（`draftMoments`、`updateMomentsTask`、`decideMomentsTask` 锁前+锁内、`nudgeUnpublishedStaff`）、私域复盘（`getInsightById`、`ignoreInsight`、`applyInsightFeedback`）及总管家工具 `sys_wecom_wakeup_radar`，均已由 `TC-14` 与工具单测双向断言。
  3. **并发恢复 TOCTOU 与存量分裂双行防护闭环**：`recoverStuckDispatch` / `recoverStuckMomentsTask` 持非阻塞执行锁后在事务内行锁（`lockDispatchForUpdate` / `lockMomentsTaskForUpdate`）重读 DB 最新态与 `updatedAt`，杜绝旧快照覆写终态及误建 952 工单；存量同步批量更新跳过跨行 `unionid` 覆写避免 23505 回滚整页。
  4. **宿主装配与 L4 全部 10 项测试缺口闭环**：`apps/api/src/app.ts` 已注入 `syncNurtureRoutines` 联动 946 `WECOM_WAKEUP_SCAN` / `WECOM_MOMENTS_SCHEDULE`；移除 `getActiveMeterByKey` 静默 fallback，改走真实 `DEFAULT_PRICING_METERS` + `afterAll` 精准清缓存零残留；补齐跨页 `nextCursor` + 真断连取消（`TC-01/02`）、多店 403 + TOCTOU + `wmom_*` 952 关单（`TC-14`）、真实 932 复核 + 双入口审批过期 409 与并发 + `WELCOME`/`INGEST` 并发乱序行锁 + 单店 `store_manager` 946 与冻结账户 `skippedCredit`（`TC-15`）。

### L4 第 3 轮独立评审者分工与主审裁决

| 维度 | 内容 |
|---|---|
| **风险分级与依据** | `L4` — 同第 1/2 轮，按契约派发 3 位独立只读 `code-review` 评审者。 |
| **本轮基线与工作区指纹** | `HEAD = 601c191ac4c2f60145e5f83f2bf5dab6bedbe98c`（`main`）；`git diff` SHA-256：`aa71b3b653e465bb03d024ecefbc9fee56f05100dafd2a11d58a2aac0daa3412`；未跟踪路径列表 SHA-256：`acadd03fb9c51407a672789b0c584dc67fac9ebfdac5931042029fccc9771299`；未跟踪文件内容 SHA-256：`6a0a939a56fa1b5384b6c3d79edc5110fbc66cc807a9e1f9976c4b04ab15a7a7`。 |
| **独立评审者 1（业务契约、多店权限隔离、HITL 与双 UI 门禁）** | `code-review`（`bbc3a096-1a65-4f96-beb0-548005abfa15`）— 终审结论：**建议合并**（0 P0 / 0 P1 / 0 P2；初评检出 `P1-R3-01` 与 2 项 UI P2，即时修复复核后全项清零） |
| **独立评审者 2（多租户隔离、并发锁序、TOCTOU 恢复与数据一致性）** | `code-review`（`d9b1b9b1-e288-4ce8-929f-587ff0e89112`）— 结论：**建议合并**（0 P0 / 0 P1 / 1 非阻断 P2；确认 `P1-R2-02`、`P2-3` 与多租户显式 `tenantId` 隔离彻底闭环） |
| **独立评审者 3（宿主装配、批处理性能与测试有效性）** | `code-review`（`2329e08e-6b7a-4fba-a754-91c7129791ea`）— 结论：**建议合并**（0 P0 / 0 P1 / 1 非阻断 P2；裁决 `apps/api/src/app.ts:2125-2138` 固定长度 2 循环安全，确认 `P1-R2-03`、`P1-R2-04`、`P2-4` 全部闭环无假通过） |
| **主审复核与执行验证** | 主审已亲自执行 `typecheck`、`@lingshu/core-domains` 构建、`pnpm check:constraints`、928 全部单元测试（27/27）、928 真实 PG+Redis 集成测试（10/10）与 930 回归真机集成测试（1/1），全部退出码 `0`。 |

---

## 二、第 3 轮已执行验证证据

| 检查项 | 执行命令 / 范围 | 退出码 | 实际观察 |
|---|---|---|---|
| **受影响包 Typecheck** | `pnpm --filter @lingshu/db --filter @lingshu/core-domains --filter @lingshu/ui --filter @lingshu/agent-worker --filter @lingshu/web-merchant typecheck` + `apps/api`（`src/app.ts` & `modules/wecom/*` 过滤校验） | `0` | 928 全部生产与测试文件 0 类型报错；`@lingshu/db` 与 `@lingshu/core-domains` 编译构建通过。 |
| **工程约束与 UI 静态门禁** | `pnpm check:constraints` | `0` | SQL/TS/UI 门禁与 30 项规则测试全部通过；`[P2]` `apps/api/src/app.ts:2125-2138`（固定 2 元素数组）与既有 `[Q1]`/`[P2]` 启发式提示均已独立裁决安全。 |
| **928 单元测试套件** | `shared`（`a2ui-actions`、`invite-redaction`）、`billing`（`catalog-pricing`）、`agent-runtime`（`db-hitl-gate`）、`agent-worker`（`sys-wecom-nurture.tools`） | `0` | 5 个测试文件 / **27 个用例全部通过**（含新增 `sys_wecom_wakeup_radar` 门店收敛断言与 `'KF_BLIND_SPOT'` 契约修正）。 |
| **928 真实 PG+Redis 集成测试** | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains test src/wecom/services/wecom-nurture.pg-redis.integration.test.ts` | `0` | **10/10 全部通过**（`TC-01/02` ~ `TC-15`，真实 `DEFAULT_PRICING_METERS`、零残留断言与 Redis 缓存失效全绿）。 |
| **930 回归真机集成测试** | `... src/wecom/services/wecom-resilience-and-billing.pg-redis.integration.test.ts` | `0` | **1/1 全部通过**。 |

---

## 三、第 2 轮缺陷关闭复核总表

| 编号 | 复核结论 | 关闭依据（源码行号） |
|---|---|---|
| **`P1-R2-01`**（含第 3 轮顺手补齐的 **`P1-R3-01`**） | **已关闭** | `wecom-nurture-dispatch.helper.ts:32-41` 新增 `assertWecomStoreScope`；唤醒（`wecom-wakeup.service.ts:89,196-199,246,330,363,401,793`）、朋友圈（`wecom-moments.service.ts:98-100,117-121,253,282,319,619`）、复盘（`wecom-feedback.service.ts:112,276-280,353-358`）与总管家工具（`sys-wecom-nurture.tools.ts:50-51`）全入口闭环，`TC-14` 与单测全部覆盖 403/收敛断言。 |
| **`P1-R2-02`** | **已关闭** | `wecom-nurture-write.repository.ts:116-127` 新增 `lockDispatchForUpdate`；`wecom-wakeup.service.ts:832-881`、`wecom-moments.service.ts:575-619` 锁内事务行锁重读 DB 最新态与 `updatedAt`，`TC-14` 验证已终态记录返 `'WAITING'` 且不覆写、不建 952 工单。 |
| **`P1-R2-03`** | **已关闭** | `apps/api/src/app.ts:2077-2142` 已注入 `syncNurtureRoutines` 联动 `proactiveRoutineService`（开则 `resumeRoutine`/`createRoutine`，关则 `pauseRoutinesByTypesForSystem`，兼容单店 `store_manager` `STORE` 级 Routine）。 |
| **`P1-R2-04`** | **已关闭** | `wecom-nurture.pg-redis.integration.test.ts` 补齐 `TC-01/02` 跨页 `nextCursor` + 真断连取消、`TC-14`（多店 403 + TOCTOU + `wmom_*` 952 关单）与 `TC-15`（真实 932 `resolveAssetsForWecomDispatch`、双入口审批过期 409 与并发、`WELCOME`/`INGEST` 并发乱序行锁、单店 `store_manager` 946 与冻结账户 `skippedCredit`）。 |
| **`P2-1` ~ `P2-4`**（含第 3 轮 **`P2-R3-01`/`02`**） | **全部关闭** | `ScrmMomentsModal.tsx` 与 `ScrmWakeupDetailModal.tsx` 补齐 `loadError` + `role="alert"` + 切 ID 重置；`wecom-nurture-cards.tsx`、`ScrmWakeupDetailModal.tsx`、`ScrmFeedbackPanel.tsx` 补齐防溢出；`wecom-nurture-sync.repository.ts:276-309` 补齐 `safeUnionid` 防 23505；移除 `getActiveMeterByKey` 静默 fallback 并更正 `'KF_BLIND_SPOT'`。 |

---

## 四、剩余非阻断建议（0 P0 / 0 P1 / 3 P2）与未验证边界

- **非阻断 P2（可后续按需微调，不阻断合并）**：
  1. **恢复方法 `catch` 细化可观测性**（[wecom-wakeup.service.ts#L836-L880](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-wakeup.service.ts#L836-L880)、[wecom-moments.service.ts#L579-L618](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-moments.service.ts#L579-L618)）：建议仅对抢锁冲突（`err instanceof AppError && err.code === 'CONFLICT'`）静默返 `'WAITING'`，其余异常记 `deps.logger.error`。
  2. **`syncNurtureRoutines` 关闭分支可合并单次调用**（[apps/api/src/app.ts#L2131-L2138](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L2131-L2138)）：同时关闭双开关时可将 `disabledTypes` 合并为单次 `pauseRoutinesByTypesForSystem` 调用。
  3. **朋友圈轻催有界并发**（[wecom-moments.service.ts#L636-L652](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-moments.service.ts#L636-L652)）：沿用第 2 轮 `P2-5` 建议，可在员工规模扩大时改为有界并发（如 concurrency = 5）。
- **未验证边界**：`AC-11` 外网真实企业微信应用发版前人工真机验收按 PRD 约定留作人工验收，不以 mock 替代。

---

## 五、第 3 轮双 UI 门禁专项结论

- **`lingshu-ui-ux`**：**全部通过**（零紫色、零原生控件、零抽屉、文案去研发化、无裸枚举/内部 ID、A2UI 五类动作契约合规）。
- **`web-design-guidelines` 离线逐行审计**：`ScrmMomentsModal.tsx`、`wecom-nurture-cards.tsx`、`ScrmFeedbackPanel.tsx`、`ScrmWakeupDetailModal.tsx` 及第 2 轮已通过页面全部 `✓ pass`，**0 P0 / 0 P1 / 0 P2**。

---

<details>
<summary>历史归档：第 2 轮 L4 独立代码评审报告（2026-12-25，0 P0 / 4 P1 / 5 P2）</summary>

# Feature 928 代码评审报告（L4 独立评审 · 第 2 轮复评）

> Feature：`928-wecom-followup-wakeup-and-moments` | 轮次：**第 2 轮 L4 完整独立代码评审（2026-12-25）** | 风险分级：`L4`
> 有效需求来源：[spec/PRD.md](../spec/PRD.md) · 技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) · 方案评审条件：[review/design_review.md](design_review.md)
> 本轮结论：**修改后重新审查（0 P0 / 4 P1 / 5 P2 — 第 1 轮 6 项 P0 全部清零，930 回归全绿，双 UI 门禁 P0/P1 清零）**

[返回需求简报](../BRIEF.md)

---

## 一、第 2 轮总体结论与 L4 评审元数据

- **合并建议**：**修改后重新审查（阻断合并，仅余 4 项轻量 P1 阻断，0 P0）**
- **核心进展**：
  1. **第 1 轮全部 6 项 P0（`P0-01` ~ `P0-06`）已彻底闭环清零**：前端 18 处 `/api/v1/merchant` 路由前缀、总管家 `ToolA2uiResultMarker`、唤醒/朋友圈受理后写库失败与网关失败彻底隔离、三端 `assetSearchPort` / `wecomNurtureRoutineTrigger` / `wecomPackDeps` 宿主装配均已就位。
  2. **第 1 轮 13 项 P1 已关闭 11 项，7 项 P2 全部关闭**：429 重试新世代幂等键（`[Q1]`）、`unionid` 老客归并、解绑短事务暂停 946 三类 Routine、每日错峰同步与僵尸重试递增、朋友圈 `draftMoments` 幂等短路、过期审批单 409 收敛、公共 `wecom-model-nurture.adapter.ts` 四方法注入、`coordinator` 实时推送、回执翻页与批量分桶更新、维护任务有界并发、双 UI 门禁（`lingshu-ui-ux` 去研发化与 `web-design-guidelines` 表单/语义）及 930 回归测试（`wecom-resilience-and-billing.pg-redis.integration.test.ts`）均已恢复通过。
  3. **本轮检出 4 项残余/新增 P1 阻断**（修复体量均很小）：多店非 `tenant_owner` 单条写操作与工具跨门店归属校验遗漏（`P1-R2-01`）、滞留恢复拿锁后未复验 DB 最新状态的 TOCTOU 竞态（`P1-R2-02`）、`apps/api` 注册 `registerWecomNurtureRoutes` 漏传 `syncNurtureRoutines` 致 `/scrm` 自动化开关不联动 946 表（`P1-R2-03`）、以及 `design_review.md` 10 项测试缺口中仍余 4 项核心并发/跨模块集成测试未补齐（`P1-R2-04`）。

### L4 第 2 轮独立评审者分工与主审裁决

| 维度 | 内容 |
|---|---|
| **风险分级与依据** | `L4` — 同第 1 轮（四档套餐权益、绝对 0 透支算力边界、批量同步与多租户隔离、企微外发与撤权并发锁、双 UI 门禁），按契约重新派发 3 位独立只读 `code-review` 评审者。 |
| **本轮基线与工作区指纹** | `HEAD = 601c191ac4c2f60145e5f83f2bf5dab6bedbe98c`（`main`）+ 当前工作区 68 个已修改文件 + 新增未跟踪文件；`git diff` SHA-256：`c6ce2bc7b1f17ea9efa21cd4659dece4796b233dd6ebf20a0ea348ff4d44d279`；未跟踪路径列表 SHA-256：`acadd03fb9c51407a672789b0c584dc67fac9ebfdac5931042029fccc9771299`；未跟踪文件内容 SHA-256：`497fae0dc1c321e9b9438e83868a928646862941b2a445e362a0aa8146e49be2`。 |
| **独立评审者 1（业务契约、权限商业化、HITL 与双 UI 门禁）** | `code-review`（`91c52809-8d80-40be-95e0-9afd1b5dad20`）— 结论：**修改后重新审查**（0 P0 / 1 P1 / 2 P2；双 UI 门禁 P0/P1 清零） |
| **独立评审者 2（多租户隔离、并发锁序、资金安全与异常恢复）** | `code-review`（`1e37f6d0-3c2f-427e-b208-7a083fdc3322`）— 结论：**修改后重新审查**（0 P0 / 1 P1 / 1 P2；`[Q1]` 裁决安全） |
| **独立评审者 3（架构复用、宿主装配、批处理性能与测试有效性）** | `code-review`（`a94976a6-a161-4a5e-97d3-4f41594dc8e5`）— 结论：**有条件合并**（0 P0 / 2 P1 / 3 P2；`[P1]`/`[P2]` 核查全部有界安全） |
| **主审复核与归并裁决** | 主审已逐行复核全部 3 项代码层 P1 源码（`wecom-wakeup.service.ts:367-470,771-868`、`wecom-moments.service.ts:551-591`、`apps/api/src/app.ts:2065-2085`、`wecom-nurture.routes.ts:315-325`、`sys-wecom-nurture.tools.ts:46-52`），确认全部属实；主审并亲自执行了 `pnpm check:constraints`、`pnpm typecheck`、928 单元测试、928 真机集成测试（8/8 通过）与 930 回归真机集成测试（1/1 恢复通过）。 |

---

## 二、第 2 轮已执行验证证据

| 检查项 | 执行命令 / 范围 | 退出码 | 实际观察 |
|---|---|---|---|
| **工程约束与 UI 静态门禁** | `pnpm check:constraints` | `0` | SQL(62)/TS(1845)/UI(755) 门禁与 30 项规则测试全部通过；`[Q1]`/`[P1]`/`[P2]` 启发式提示经独立核查全部有界安全。 |
| **全仓类型检查** | `pnpm typecheck` | `2` | 27/28 任务全绿，全部生产代码及 928 新增/修改文件 0 类型报错；仅 `apps/api` 中 8 个历史存量测试文件存在既有类型错误（非 928 引入）。 |
| **928 单元测试套件** | `shared`（`a2ui-actions`、`invite-redaction`）、`billing`（`catalog-pricing`）、`agent-runtime`（`db-hitl-gate`）、`agent-worker`（`sys-wecom-nurture.tools`） | `0` | 5 个测试文件 / 26 个用例全部通过（新增 `P0-02` `isToolA2uiResultMarker` 断言已覆盖）。 |
| **928 真实 PG+Redis 集成测试** | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains test src/wecom/services/wecom-nurture.pg-redis.integration.test.ts` | `0` | **8/8 全部通过**（原 4 处假通过已修，新增 `TC-13` 覆盖 946 执行器与解绑暂停；但仍余 4 项缺口见 `P1-R2-04`）。 |
| **930 回归真机集成测试** | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains test src/wecom/services/wecom-resilience-and-billing.pg-redis.integration.test.ts` | `0` | **1/1 通过**（第 1 轮第 466 行失败已恢复全绿）。 |

---

## 三、第 1 轮缺陷关闭复核总表

| 第 1 轮编号 | 复核结论 | 关闭依据（源码行号） |
|---|---|---|
| `P0-01` | **已关闭** | `scrm-nurture.api.ts:154-264`（18 处）与 `useWorkbenchController.ts:1523` 均已补齐 `/api/v1/merchant/scrm/*` 前缀。 |
| `P0-02` | **已关闭** | `sys-wecom-nurture.tools.ts:99-133` 返回 `{ __a2uiSurfaces, data } satisfies ToolA2uiResultMarker`，单测 `sys-wecom-nurture.tools.test.ts:100-127` 已断言。 |
| `P0-03` | **已关闭** | `wecom-moments.service.ts:471-543`、`wecom-wakeup.service.ts:724-768` 将网关外调与拿回执后写库彻底隔离，写库失败仅安全写 24h 暂存箱，不误标 `FAILED` 退配额。 |
| `P0-04` | **已关闭** | `apps/api/src/app.ts:1940-1980,2008` 已注入完整 `wecomAssetSearchPort`。 |
| `P0-05` | **主体关闭** | 三端 `createProactiveRoutineExecutor` 均已注入 `wecomNurtureRoutineTrigger`（`apps/api:1615-1635,2059-2065`、`apps/agent-worker:479-504,1043-1049`、`apps/job-worker:788-824,1587`）；另检出 `apps/api` 漏传 `syncNurtureRoutines` 记入 `P1-R2-03`。 |
| `P0-06` | **已关闭** | `apps/agent-worker/src/worker-app.ts:917-1049,1206-1215` 已装配 928 全部 4 个养熟服务并注入 `wecomPackDeps`。 |
| `P1-01` ~ `P1-09`、`P1-11`、`P1-12` | **全部关闭** | 幂等键含 `tenantId` + `:r${retryGen}`（`wecom-contact-sync.service.ts:47-50`）；双键查重归并（`wecom-nurture-sync.repository.ts:195-296`）；解绑停 946 与双开关（`wecom-connection.service.ts:261-277`）；每日错峰同步与僵尸递增（`wecom.handlers.ts:575-624`）；`draftMoments` 幂等短路（`wecom-moments.service.ts:95-103`）；过期审批 409（`wecom-hitl-sync.adapter.ts:40-44`）；公共 928 模型适配器注入三端（`wecom-model-nurture.adapter.ts:45-238`）；`coordinator` 注入（`apps/api/src/app.ts:1939,2009`）；回执翻页与分桶批量更新 + 维护任务有界并发 5（`wecom-wakeup.service.ts:897-955`、`wecom.handlers.ts:62-75`）；UI 去研发化与缺口功能全部补齐。 |
| `P1-10` | **未完全闭环** | 路由列表/起草、`getCampaignDetail` 与 `sys_wecom` 审批卡已修复；单条写操作与 `sys_wecom_wakeup_radar` / `applyInsightFeedback` 仍缺跨店归属校验（转 `P1-R2-01`）。 |
| `P1-13` | **未完全闭环** | 原 4 处假通过已修复；10 项测试缺口中仍余 4 项核心集成用例未补齐（转 `P1-R2-04`）。 |
| `P2-1` ~ `P2-7` | **全部关闭** | 滞留锁互斥、`lastContactSyncAt`、写仓储覆写 `tenantId`、`tokenScope: 'app'`、`pauseActiveByTypesInTx` 批量 SQL、卡片空态/`readonlyMode`、动态红线兼容与 `usageGuide` 均已落位。 |

---

## 四、第 2 轮关键发现（0 P0 / 4 P1 / 5 P2）

### P1 阻断性缺陷（4 项，修复成本低，修复后复核即可放行）

| 编号 | 归类 / 归因 | 文件与真实行号 | 触发条件与问题机制 | 最小修复与复验方式 |
|---|---|---|---|---|
| **P1-R2-01** | 多店权限隔离（`P1-10` 残余） | [wecom-wakeup.service.ts#L367-L470](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-wakeup.service.ts#L367-L470)、[L771-L824](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-wakeup.service.ts#L771-L824)、[wecom-moments.service.ts#L244-L360](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-moments.service.ts#L244-L360)、[L583-L628](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-moments.service.ts#L583-L628)、[sys-wecom-nurture.tools.ts#L46-L50](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom-nurture.tools.ts#L46-L50)、[wecom-feedback.service.ts#L298-L319](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-feedback.service.ts#L298-L319) | 多店租户下，A 店 `store_manager`（`ctx.role !== 'tenant_owner'`）调用唤醒/朋友圈单条写操作（`update`/`approve`/`nudge`）传入 B 店 ID 时未校验 `record.storeId === ctx.storeId`，可越权篡改/审批/轻催 B 店任务；`sys_wecom_wakeup_radar` 与 `applyInsightFeedback` 直接信任入参 `storeId` 未向 `ctx.storeId` 收敛。 | 抽取 `assertWecomStoreScope(ctx, targetStoreId, msg)` 在 6 个单条写方法取记录后立即校验；`sys_wecom_wakeup_radar` 与 `applyInsightFeedback` 对非 `tenant_owner` 强制校验/收敛至 `ctx.storeId`。复验：新增跨店 403 单测/集成断言。 |
| **P1-R2-02** | 并发恢复 TOCTOU（新增） | [wecom-moments.service.ts#L551-L591](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-moments.service.ts#L551-L591)、[wecom-wakeup.service.ts#L828-L868](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-wakeup.service.ts#L828-L868) | `recoverStuckMomentsTask` 与 `recoverStuckDispatch` 拿到执行锁后未重读 DB 复验最新状态；若在途外发恰好在扫描后完成落库并释放锁，补偿任务会依据扫描旧快照将已成功 `SENT`/`DISPATCHED` 覆写为 `UNKNOWN` 并误建 952 工单。 | 在锁内事务先加锁重读当前行（`lockMomentsTaskForUpdate` / `findDispatchById`）或仅当状态仍为 `DISPATCHING`/`PENDING` 时才更新；已非滞留态直接返 `'WAITING'`。复验：补测已终态记录调 `recoverStuck*` 保持终态且不建 952 工单。 |
| **P1-R2-03** | 宿主装配遗漏（新增） | [apps/api/src/app.ts#L2075-L2085](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L2075-L2085)、[wecom-nurture.routes.ts#L317-L323](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/wecom/wecom-nurture.routes.ts#L317-L323) | `apps/api` 调用 `registerWecomNurtureRoutes` 时漏传 `syncNurtureRoutines`，导致 `/scrm` 切换「自动沉默唤醒巡检 / 自动朋友圈周排期」开关仅改连接表布尔列，不会在 `proactive_routines` 创建/恢复/暂停 946 任务（且 `P1-4D` 单店 `store_manager` 建 `STORE` 级 Routine 落空）。 | 在 `apps/api/src/app.ts:2075-2085` 复用同作用域 `proactiveRoutineService` 注入 `syncNurtureRoutines`（开则查存量 `resumeRoutine` 或按 `scope`/`storeId` `createRoutine`，关则暂停对应 `routineType`）。复验：核验开关切换后 `proactive_routines` 状态联动。 |
| **P1-R2-04** | L4 测试缺口（`P1-13` 残余） | [wecom-nurture.pg-redis.integration.test.ts#L444-L525](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-nurture.pg-redis.integration.test.ts#L444-L525)、[L762-L847](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-nurture.pg-redis.integration.test.ts#L762-L847)、[L942-L1042](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-nurture.pg-redis.integration.test.ts#L942-L1042) | `TC-01/02` 标题声称「断连短事务取消」但未调 `disconnectConnection` 且仅 1 页 2 条；`design_review.md` 10 项测试缺口仍缺：① 双入口审批并发与过期 409（缺口 #8）；② `WELCOME`/`INGEST` 并发乱序行锁串行化（缺口 #9）；③ 真实 932 `resolveAssetsForWecomDispatch`（缺口 #6）；④ 单店 `store_manager` 946 巡检、冻结账户与 `wmom_*` 952 关单（缺口 #10 残余）。 | 在 `wecom-nurture.pg-redis.integration.test.ts` 补齐上述 4 项真机集成断言（并让 `TC-01/02` 实测跨页 + 断连取消）。 |

### P2 非阻断建议（5 项）

1. **`ScrmMomentsModal` 异步加载容错**（[ScrmMomentsModal.tsx#L31-L42](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmMomentsModal.tsx#L31-L42)）：为 `listMomentsTasks()` 补 `.catch()`、错误提示与未命中空态，切 `taskId` 时重置旧状态。
2. **长文案防溢出 5 处细节**（[wecom-nurture-cards.tsx#L91,L101,L200](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/wecom-nurture-cards.tsx#L91)、[ScrmWakeupDetailModal.tsx#L178](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmWakeupDetailModal.tsx#L178)、[ScrmFeedbackPanel.tsx#L47](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmFeedbackPanel.tsx#L47)）：补 `min-w-0` / `break-words` / `line-clamp-2`。
3. **存量同步分裂双行防唯一冲突**（[wecom-nurture-sync.repository.ts#L234-L289](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/wecom-nurture-sync.repository.ts#L234-L289)）：若同人历史已分裂为 `ext_id` 行与 `unionid` 行，更新 `ext_id` 行时检测 `unionOwner.id !== existing.id` 则跳过覆写 `unionid`，避免 23505 回滚整页。
4. **测试契约清理**（[wecom-nurture.pg-redis.integration.test.ts#L194-L216](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-nurture.pg-redis.integration.test.ts#L194-L216)、[sys-wecom-nurture.tools.test.ts#L103](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom-nurture.tools.test.ts#L103)）：移除 `getActiveMeterByKey` 静默 fallback；将 mock 洞察旧枚举 `'UNANSWERED_GAP'` 更正为 `'KF_BLIND_SPOT'`。
5. **朋友圈轻催有界并发**（[wecom-moments.service.ts#L596-L609](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-moments.service.ts#L596-L609)）：`nudgeUnpublishedStaff` 逐员工串行发提醒可改为有界并发（如 concurrency = 5）。

---

## 五、第 2 轮双 UI 门禁专项结论

- **`lingshu-ui-ux`**：**全部通过**（零紫色、零原生控件、零抽屉、文案去研发化与禁裸枚举/内部 ID、PRD 入口齐备）。
- **`web-design-guidelines` 离线逐行审计**：P0/P1 已全部清零；`ScrmNurtureTab`、`ScrmContactSyncModal`、`ScrmFeedbackApplyModal`、`ScrmTrialSandbox`、`ScrmSettingsTab`、`WorkbenchPage`、`useWorkbenchController`、`LeadDetailModal` 全部 `pass`；仅余上述 6 处 P2 长文案防溢出与异步加载态细节（见 `P2-1`/`P2-2`）。

---

</details>

<details>
<summary>历史归档：第 1 轮 L4 独立代码评审报告（2026-12-25，6 P0 / 13 P1 / 7 P2）</summary>

# Feature 928 代码评审报告（L4 独立评审 · 第 1 轮）

> Feature：`928-wecom-followup-wakeup-and-moments` | 轮次：**第 1 轮 L4 完整独立代码评审（2026-12-25）** | 风险分级：`L4`
> 有效需求来源：[spec/PRD.md](../spec/PRD.md) · 技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) · 方案评审条件：[review/design_review.md](design_review.md)
> 评审结论：**修改后重新审查（6 P0 / 13 P1 / 7 P2）**

[返回需求简报](../BRIEF.md)

---

## 一、总体结论与 L4 评审元数据

- **合并建议**：**修改后重新审查（阻断合并）**
- **核心依据**：
  1. 领域内核与底座防线扎实：多租户隔离（`0061` 6 张新表零物理外键 + FORCE RLS + 显式 `tenantId`）、绝对 0 透支方案 A（`credit-commit.service.ts`）、20s 欢迎语窗并发串行化（`wecom-welcome.service.ts`）、双入口 HITL 锁序与全路径作废联动（`P1-6A`/`P1-6B`/`P2-6B`/`P2-6C`）、四档套餐权益矩阵与 `pnpm check:constraints`（SQL/TS/UI 0 违规）均已正确落位。
  2. 但检出 **6 项 P0 阻断性缺陷**（集中于三端宿主装配漏接、前端 API 路径缺前缀、总管家 A2UI 协议字段错位、以及朋友圈/唤醒受理后写库失败被外层 `catch` 误标 `FAILED` 退配额）、**13 项 P1 重要缺陷**（含 928 模型适配器未实现、HITL 协调器未注入、存量同步 429 重试去重与 `unionid` 老客丢失、解绑漏停 946、每日同步空壳、多店范围越权、文案去研发化违规、回执 N+1 与集成测试假通过/缺口）及 **1 项既有回归测试失败待核查**（`wecom-resilience-and-billing.pg-redis.integration.test.ts:466`）。按 L4 零 P0 纪律，须修复后重评。

### L4 独立评审者分工与主审裁决

| 维度 | 内容 |
|---|---|
| **风险分级与依据** | `L4` — 涉及四档套餐商业化配额、算力余额绝对 0 透支（方案 A）、企微批量外发与撤权并发锁、20s 实时欢迎语窗、存量批量同步多租户隔离及 `/scrm` 双 UI 门禁，按契约派发 3 位独立只读 `code-review` 评审者。 |
| **评审基线与工作区指纹** | `HEAD = 601c191ac4c2f60145e5f83f2bf5dab6bedbe98c`（`main` 分支）+ 当前工作区 64 个已修改文件 + 29 个新增未跟踪文件；`git diff` SHA-256：`a9a9ad52e944a8976ea261ef1143a652283d8ea08c9db1f4e07b1692972f1098`；未跟踪文件列表指纹 SHA-256：`881b2e7068d8b27abb977e49101e7fde54e13d9b2e3afece58e9731342970403`。 |
| **独立评审者 1（业务契约、权限商业化、HITL 与双 UI 门禁）** | `code-review`（`4e20c71e-2c43-4c48-9add-4b17aae8af98`）— 结论：**修改后重新审查**（2 P0 / 4 P1 / 2 P2 + 离线 `web-design-guidelines` 逐行审计） |
| **独立评审者 2（多租户隔离、并发锁序、资金安全与异常恢复）** | `code-review`（`761103de-81d5-471a-95ea-21fc5f02d7fa`）— 结论：**修改后重新审查**（1 P0 / 6 P1 / 3 P2 + `[Q1]`/`[P1]` 核查） |
| **独立评审者 3（架构复用、宿主装配、批处理性能与测试有效性）** | `code-review`（`0fa638ac-763c-4f09-bee6-751e3140470a`）— 结论：**修改后重新审查**（3 P0 / 5 P1 / 2 P2 + 全部 `[P2]` 循环 I/O 与 10 项测试缺口核查） |
| **主审复核与归并裁决** | 主审已亲自逐行核验全部 6 项 P0 源码行号（`scrm-nurture.api.ts:116-145`、`sys-wecom-nurture.tools.ts:95-130`、`wecom-moments.service.ts:468-528`、`wecom-wakeup.service.ts:724-760`、`apps/api/src/app.ts:1924-1940`、`apps/agent-worker/src/worker-app.ts:1030-1055`、`apps/job-worker/src/worker-app.ts:785-830`），确认全部属实；将评审者 2/3 共同发现的 `WECOM_CONTACT_SYNC_DAILY` 空壳与僵尸恢复归并为 `P1-04`，并独立执行了 `pnpm check:constraints`、`pnpm typecheck`、4 组单测及真实 PG+Redis 集成测试。 |

---

## 二、范围与验证证据

### 2.1 已执行检查与结果

| 检查项 | 执行命令 / 范围 | 退出码 | 实际观察 |
|---|---|---|---|
| **工程约束与 UI 静态门禁** | `pnpm check:constraints` | `0` | SQL(62)/TS(1844)/UI(755) 门禁与 30 项规则测试全部通过；产出 `[Q1]`/`[P1]`/`[P2]` 启发式提示均已逐条人工核查（见 §2.2 与 §4）。 |
| **全仓类型检查** | `pnpm typecheck` | `2` | 27/28 任务全绿，全部生产代码及 928 新增/修改文件 0 类型报错；仅 `apps/api` 中 8 个历史存量测试文件存在既有类型错误（非 928 引入）。 |
| **928 单元测试套件** | `shared`（`a2ui-actions`、`invite-redaction`）、`billing`（`catalog-pricing`）、`agent-runtime`（`db-hitl-gate`）、`agent-worker`（`sys-wecom-nurture.tools`） | `0` | 5 个测试文件 / 25 个用例全部通过（验证了 `P1-6A` 硬红线禁渐进授权与 `P1-6B` `IDEMPOTENT_REPLAY` + 终态短路）。 |
| **928 真实 PG+Redis 集成测试** | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains test src/wecom/services/wecom-nurture.pg-redis.integration.test.ts` | `0` | 7/7 用例通过；**但评审检出 TC-01/02、TC-04、TC-05/06、TC-11/12 存在假通过/绕过被测路径问题（见 `P1-13`）**。 |
| **930 回归集成测试（真机）** | `... vitest run src/wecom/services/wecom-resilience-and-billing.pg-redis.integration.test.ts`（并行与单独复跑各 1 次） | `1` | **失败**：第 466 行 `expect(remindMsgs).toHaveLength(1)` 收到 `0`（Gap #2 `sweepMuteExpiryBatch` 15 分钟提醒未发出），归入待验证/阻断排查项。 |

### 2.2 第 6 轮设计评审前置条件闭环核验

| 编号 | 核验状态 | 源码证据 |
|---|---|---|
| **`P1-6A`**（`isHardRedline` 阻断 L2 渐进授权） | **已闭环** | [db-hitl-gate.ts#L354-L376](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-hitl-gate.ts#L354-L376)、[agent-hitl.service.ts#L872-L876](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L872-L876) |
| **`P1-6B`**（`recoveryPolicy` + 查库草稿态唯一短路） | **已闭环** | [sys-wecom-nurture.tools.ts#L139-L227](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom-nurture.tools.ts#L139-L227)（4 写工具全标 `IDEMPOTENT_REPLAY`，`execute()` 统一查库 `status !== 'PENDING_APPROVAL'` 短路） |
| **`P2-6B`**（`listApprovals` 批量过期联动收敛） | **已闭环** | [agent-hitl.service.ts#L224-L227](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L224-L227)（含惰性过期、驳回、禁 `APPROVED_WITH_EDITS`、取消 Turn、扫盘过期全路径覆盖） |
| **`P2-6C`**（`INSPECT_NAV` 仅传 `modalKind` + `refId`） | **已闭环** | [wecom-nurture-cards.tsx#L281-L285](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/wecom-nurture-cards.tsx#L281-L285)、[ScrmFeedbackApplyModal.tsx#L31-L51](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmFeedbackApplyModal.tsx#L31-L51) |

### 2.3 验收标准（AC-01 ~ AC-11）覆盖矩阵

| AC | 核心实现状态 | 当前阻断 / 缺口 |
|---|---|---|
| **AC-01** 存量同步 5,000 上限与断点续传 | 部分实现 | 429 重试幂等键去重丢弃（`P1-01`）、撞 `unionid` 丢老客（`P1-02`）、每日同步空壳（`P1-04`）、缺跨页/429 集成测试（`P1-13`） |
| **AC-02** 沉默唤醒频控、分桶与余额 ≥ 0 | 核心防线已实现 | `apps/api` 漏注 `assetSearchPort`（`P0-04`）与 928 `modelPort`（`P1-07`）；TC-04 绕过 `MeteringService`（`P1-13`） |
| **AC-03** 审批下发、回执、72h 归因与轻催 | 部分实现 | 唤醒外发受理后暂存箱异常穿透外层 `catch`（`P0-03`）；回执 N+1 更新与 200 条串行（`P1-09`）；TC-05/06 假通过（`P1-13`） |
| **AC-04** 朋友圈排期、员工日限 3 条与实时媒体复核 | 部分实现 | 受理后写库失败被外层 `catch` 误标 `FAILED` 退配额（`P0-03`）；`assetSearchPort` 漏注（`P0-04`）；`draftMoments` 缺幂等短路（`P1-05`）；前端缺轻催/自动开关（`P1-12`） |
| **AC-05** AI 记忆欢迎语 20s 窗与并发一致 | 核心防线已实现 | `job-worker` 漏实现 `generateMemoryWelcome`（`P1-07`）；缺 `WELCOME`/`INGEST` 并发串行化集成测试（`P1-13`） |
| **AC-06** 盲区反哺 976/934/931 幂等落地 | 后端端口已实现 | 缺真实 934/976 端到端反哺断言（`P1-13`）；前端文案暴露 `976/934/931/944` 编号（`P1-11`） |
| **AC-07** 四档权益、0 积分包干与降级暂停 | 权益矩阵已实现 | 946 自动巡检三端均漏注 `wecomNurtureRoutineTrigger`（`P0-05`）；工作台 `allowStaffNudge` 硬编码 `true`（`P1-12`） |
| **AC-08** 解绑/撤权/冻结阻断外发 | 短事务与每批复核已实现 | `disconnectConnection` 遗漏暂停 946 三类巡检与重置开关（`P1-03`） |
| **AC-09** 总管家 `sys_wecom` 7 工具与 3 张 A2UI 卡 | 部分实现 | `agent-worker` 漏注 928 服务（`P0-06`）；`feedback_summary` 未返 `__a2uiSurfaces`（`P0-02`）；`apps/api` 漏注 `coordinator`（`P1-08`）；缺 `beforeHitlGuard` 与成员名映射（`P1-10`） |
| **AC-10** `/scrm` 四 Tab 与双 UI 门禁 | 静态约束通过 | 全部 18 处 API 路径缺 `/api/v1/merchant` 前缀（`P0-01`）；文案暴露需求号与裸枚举（`P1-11`）；缺自动化开关/TRIAL 沙箱扩展/同步入口（`P1-12`）；3 处弹窗 `FormField` 关联待补 |
| **AC-11** 外网企微真机人工验收 | 留作人工真机验收 | 符合边界，不以 mock 冒充 |

---

## 三、关键发现（按 P0 / P1 / P2 排序）

### P0 阻断性缺陷（6 项，全部为本次 928 新增，主审已逐行核实）

| 编号 | 关联不变量/AC | 文件与真实行号 | 触发条件与问题机制 | 最小修复与复验方式 |
|---|---|---|---|---|
| **P0-01** | `AC-10` / `FR-10` | [scrm-nurture.api.ts#L112-L222](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/scrm-nurture.api.ts#L112-L222)、[useWorkbenchController.ts#L1523](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/workbench/useWorkbenchController.ts#L1523) | **前端 928 全部 API 路径缺 `/api/v1/merchant` 前缀**：`merchantFetch` 直调 `fetch(path)` 不自动加前缀，后端挂载在 `/api/v1/merchant/scrm/*`。请求发往 `/scrm/*` 会命中 SPA HTML 或 404，`/scrm` 养熟与工作台弹窗/忽略 100% 不可用。 | 为 `scrm-nurture.api.ts` 全部 18 处与 `useWorkbenchController.ts:1523` 补齐 `/api/v1/merchant` 前缀（后者建议直接复用 `scrmNurtureApi.ignoreFeedback`）。复验：启动 dev/api 实测调用返回 200 JSON。 |
| **P0-02** | `INV-06` / `AC-09` | [sys-wecom-nurture.tools.ts#L99-L128](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom-nurture.tools.ts#L99-L128) | **总管家 `sys_wecom_feedback_summary` 未返回 `ToolA2uiResultMarker`**：返回了 `{ ok, output, a2uiCard }`，而 `tool-plane.ts:363` 仅识别 `__a2uiSurfaces`，导致前端不渲染 `wecom_feedback_digest` 卡片且将整段 JSON 泄漏给 LLM。 | 改为 `{ __a2uiSurfaces: [{ version: '1.0', updateComponents: { ... } }], data: { ok: true, output: ... } } satisfies ToolA2uiResultMarker`。复验：`sys-wecom-nurture.tools.test.ts` 增补 `isToolA2uiResultMarker(res) === true` 断言。 |
| **P0-03** | `INV-05` / `AC-03` / `AC-04` | [wecom-moments.service.ts#L491-L526](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-moments.service.ts#L491-L526)、[wecom-wakeup.service.ts#L728-L756](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-wakeup.service.ts#L728-L756) | **企微已受理后写库失败被外层 `catch` 误标 `FAILED` 并退配额**：朋友圈 `addMomentTask` 返回 `jobId` 后若 PG 断连，内层 `catch (dbErr)` 写暂存箱后第 513 行又去查正在故障的 PG，抛错穿透至第 517 行外层 `catch` 将已受理任务置 `FAILED` + `quotaConsumed: false`，彻底绕过 24h 补偿；唤醒侧若写暂存箱抛错同样穿透至第 747 行误标 `FAILED`。 | 将企微网关外调独立包裹 `try/catch`（仅网关失败才置 `FAILED`/退配额）；拿到官方 `jobId`/`msgId` 后，写库失败仅安全尝试写 24h 暂存箱并直接返回内存快照（保持 `DISPATCHING`/`PENDING` 待轮询补偿），严禁二次查库或回滚配额。复验：真机集成测试注入写库失败并验证 `recoverStuck*` 回补。 |
| **P0-04** | `INV-02` / `AC-02` / `AC-04` | [apps/api/src/app.ts#L1924-L1940](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1924-L1940)、[wecom-nurture-dispatch.helper.ts#L43-L50](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-nurture-dispatch.helper.ts#L43-L50) | **`apps/api` 装配 `createWecomApiModule` 漏传 `assetSearchPort`**：带 932 实拍图的唤醒/朋友圈审批在 `resolveAndUploadWecomAssets` 强校验直接抛 `503 COMPLIANCE_UNAVAILABLE`，且起草阶段无法自动配图。 | 在 `apps/api/src/app.ts` 复用已初始化的 `assetDistribution` 与 `storageRegistry` 注入完整 `assetSearchPort`（含 `resolveAssetsForWecomDispatch` 与按 `providerCode` 路由的 `downloadAssetBuffer`）。复验：API 层集成测试批准带图任务。 |
| **P0-05** | `AC-07` / `FR-02` / `FR-04` | [apps/api/src/app.ts#L1616-L1675](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1616-L1675)、[apps/job-worker/src/worker-app.ts#L788-L829](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L788-L829)、[apps/agent-worker/src/worker-app.ts#L470-L496](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/worker-app.ts#L470-L496) | **三端 `createProactiveRoutineExecutor` 全部漏传 `wecomNurtureRoutineTrigger`**：`proactive-routine.executor.ts:474` 缺失回调直接记录失败并触发自动暂停，946 企微自动巡检 100% 不可用。 | 在三端宿主注入 `wecomNurtureRoutineTrigger`，按 `routineType` 分别委派 `wakeupService.draftCampaign` / `momentsService.draftMoments` / `feedbackService.refreshInsights`（余额不足/冻结返 `{ skippedCredit: true }`）。复验：单店 `store_manager` 946 自动巡检集成测试。 |
| **P0-06** | `AC-09` / `FR-09` | [apps/agent-worker/src/worker-app.ts#L1045-L1050](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/worker-app.ts#L1045-L1050) | **`apps/agent-worker` `wecomPackDeps` 漏注 928 养熟服务**：仅传 930 4 项，未传入 `contactSyncService` / `wakeupService` / `momentsService` / `feedbackService`，工作台 5 个 928 工具 100% 返回未挂载错误。 | 在 `apps/agent-worker/src/worker-app.ts` 装配 928 养熟服务并注入 `wecomPackDeps`。复验：`agent-worker` 装配单测验证 7 工具均可正常执行。 |

---

### P1 重要缺陷（13 项，均阻断正式交付，须一并修复）

| 编号 | 归类 | 文件与真实行号 | 问题机制与影响 | 最小修复 |
|---|---|---|---|---|
| **P1-01** | 并发/重试 (`[Q1]`) | [wecom-contact-sync.service.ts#L49,L189-L204](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-contact-sync.service.ts#L49) | 429 频控退避重入队复用同一 `idempotencyKey`（无 `tenantId` 与 `retryCount`），被 BullMQ 按 `jobId` 静默去重丢弃；`retryCount > 3` 未置 `FAILED`。 | 幂等键改为 `wcsync:${ctx.tenantId}:${runId}:${memberIdx}:${nextCursor ?? 'start'}:r${retryCount}`；`nextRetryCount > 3` 置 `FAILED`。 |
| **P1-02** | 数据一致性 | [wecom-nurture-sync.repository.ts#L172-L253](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/wecom-nurture-sync.repository.ts#L172-L253) | 存量同步仅按 `contactExternalUserId` 查重，已有 930 客服 `unionid` 老客进 `toInsert` 撞 `uq_wecom_identity_tenant_unionid` 被 `ON CONFLICT DO NOTHING` 静默丢弃，永不回填 `contact_external_userid` 与标签。 | 同时按 `contactExternalUserId IN` 与非空 `unionid IN` 查重归并，命中者按 `id` 批量 `UPDATE`。 |
| **P1-03** | 撤权隔离 (`INV-05`) | [wecom-connection.service.ts#L274-L291](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-connection.service.ts#L274-L291) | `disconnectConnection` 短事务遗漏暂停 946 三类企微 Routine 及重置 `autoWakeupEnabled`/`autoMomentsEnabled`，解绑后巡检仍持续触发报错。 | 同短事务重置双开关并调用 `pauseRoutinesByTypesForSystem` 暂停 3 类 Routine。 |
| **P1-04** | 维护任务 | [wecom.handlers.ts#L525-L552](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/wecom.handlers.ts#L525-L552) | ① `WECOM_CONTACT_SYNC_DAILY` 为空壳 `return { ok: true }`，每日 03:30 错峰同步未实现；② 僵尸同步恢复调用 `executeSyncStep` 未递增 `retryCount`，失败时每 10 分钟无限重跑。 | 实现每日错峰同步（平台只读枚举活跃连接 + `hash % 3600s` 错峰）；僵尸恢复前先递增 `retryCount` 并刷 `updatedAt`。 |
| **P1-05** | 幂等/计费 | [wecom-moments.service.ts#L86-L135,L215-L240](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-moments.service.ts#L86-L135) | `draftMoments` 缺前置 `idempotencyKey` 短路，重放时二次调 LLM 产生真实成本且后续可能 409 或返空数组 `[]`。 | 入口前置按 `idempotencyKey`/批次查询已有朋友圈任务并直接返回。 |
| **P1-06** | HITL 有效期 | [wecom-hitl-sync.adapter.ts#L34-L53](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/wecom/wecom-hitl-sync.adapter.ts#L34-L53) | `/scrm` 审批同步未校验 `existing.expiresAt <= input.decidedAt`，24h 过期但扫盘未到前仍可被误批准下发。 | 命中过期先调 `markExpiredByIdIdempotent` 并返 `CONFLICT_TERMINAL (EXPIRED)` 收敛草稿 `CANCELLED` 后抛 409。 |
| **P1-07** | 模型装配 | [apps/api/src/app.ts#L1924-L1940](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1924-L1940)、[apps/job-worker/src/worker-app.ts#L1430-L1565](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L1430-L1565) | `apps/api` 漏传 `modelPort`，`apps/job-worker` 漏实现 928 4 个 LLM 方法（`draftWakeupGroups`/`draftMomentsPosts`/`generateMemoryWelcome`/`clusterFeedbackInsights`），4 类 AI 生成永远退化为静态兜底模板。 | 抽取公共 `createWecomModelNurtureAdapter(modelRuntime)`（使用 `WecomAggregatedBillingRef` + `maxOutputTokens`）注入双端。 |
| **P1-08** | 实时收敛 | [apps/api/src/app.ts#L1934](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1934)、[wecom-hitl-sync.adapter.ts#L127-L138](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/wecom/wecom-hitl-sync.adapter.ts#L127-L138) | `createWecomHitlSyncAdapter({})` 漏传 `coordinator`，`/scrm` 审批后不推送 SSE 收敛也不实时唤醒工作台 Turn。 | 传入 `createRedisAgentCoordinator(redisHandle.client)`。 |
| **P1-09** | 批量 I/O / 性能 | [wecom-wakeup.service.ts#L883-L902](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-wakeup.service.ts#L883-L902)、[wecom.handlers.ts#L478-L538](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/wecom.handlers.ts#L478-L538) | `pollDispatchReceipt` 事务内逐客 `UPDATE`（单次最高 100 条 N+1）且未翻 `nextCursor`；外层维护任务对 200+ 条活跃回采纯串行 `for ... await` 易超锁时长。 | 回执按最终状态分桶改为最多 3 条 `WHERE id IN (...)` 批量更新；外层跨租户回采改为有界并发（concurrency = 5）。 |
| **P1-10** | 门店范围越权 + 审批卡 | [wecom-nurture.routes.ts#L132-L217](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/wecom/wecom-nurture.routes.ts#L132-L217)、[wecom-wakeup.service.ts#L940-L955](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-wakeup.service.ts#L940-L955)、[sys-wecom-nurture.tools.ts#L131-L189,L350-L353](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom-nurture.tools.ts#L350-L353) | ① 非 `tenant_owner` 可跨门店读取/查询其他门店唤醒与朋友圈任务；② `sys_wecom_prepare_wakeup/moments` 缺 `beforeHitlGuard`，且朋友圈审批卡 `targetStaffNames` 直接暴露企微内部 ID（`wecomUserId`）+ 空草稿硬编码 `'2026-12-26'`。 | ① 非 `tenant_owner` 强制收敛 `effectiveStoreId = ctx.storeId` 并校验单条记录门店归属；② 补 `beforeHitlGuard` 并经 `wecomConnectionRepository.listMembers` 映射成员真实姓名。 |
| **P1-11** | 双 UI 门禁（文案红线） | [ScrmFeedbackApplyModal.tsx#L111-L113](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmFeedbackApplyModal.tsx#L111-L113)、[ScrmFeedbackPanel.tsx#L30](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmFeedbackPanel.tsx#L30)、[ScrmNurtureTab.tsx#L214,L256](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmNurtureTab.tsx#L214)、[ScrmContactSyncModal.tsx#L72](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmContactSyncModal.tsx#L72)、[ScrmWakeupDetailModal.tsx#L144,L188](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmWakeupDetailModal.tsx#L144) | 界面直接暴露需求编号（`976/934/931/944`）与后端英文裸枚举（`PARTIAL_FAILED`、`PAUSED_RATE_LIMIT`、`STAFF_RESIGNED` 等），违背 `lingshu-ui-ux` 文案去研发化红线。 | 移除所有需求编号，补齐状态枚举中文映射表替换裸枚举展示。 |
| **P1-12** | PRD 前端功能缺口 | [ScrmNurtureTab.tsx#L35-L190](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmNurtureTab.tsx#L35-L190)、[ScrmMomentsModal.tsx#L100-L156](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmMomentsModal.tsx#L100-L156)、[ScrmTrialSandbox.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmTrialSandbox.tsx)、[ScrmSettingsTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/scrm/ScrmSettingsTab.tsx)、[WorkbenchPage.tsx#L956](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/WorkbenchPage.tsx#L956) | 缺 `PRO/ENTERPRISE` 自动巡检/周排期开关、朋友圈已下发轻催按钮、`TRIAL` 沙箱养熟预览切换、「接入与规则」同步入口卡片；`WorkbenchPage.tsx:956` 硬编码 `allowStaffNudge={true}` 致 `LITE` 误见轻催按钮。 | 补齐上述 4 处轻量 UI 接线，并将 `WorkbenchPage.tsx:956` 改为依据套餐判断是否允许轻催。 |
| **P1-13** | 测试有效性（假通过） | [wecom-nurture.pg-redis.integration.test.ts#L196-L214,L394-L417,L470-L485,L541-L552,L692](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-nurture.pg-redis.integration.test.ts#L541-L552) | ① TC-05/06 未调 `recoverStuckDispatch` 且向 `isAnomalyStillPresent` 误传 `campaignId`（`wwcamp_*`）致查无此行恒返 `false`（假通过）；② TC-04 绕过 `MeteringService` 且 stub `getActiveMeterByKey`；③ TC-01/02 仅测 2 条 1 页，未测 429/跨页/断连取消；④ TC-11/12 mock 字段名错位（`documentId` vs `id`）未断言 `targetRefId`。 | 修复 4 处测试失真，按 §5 补齐 10 项测试缺口中缺失的 7 项端到端断言。 |

---

### P2 非阻断建议（7 项）

1. **滞留恢复与在途外发锁互斥**（[wecom-wakeup.service.ts#L789](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-wakeup.service.ts#L789)、[wecom-moments.service.ts#L533](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-moments.service.ts#L533)）：滞留恢复前建议非阻塞尝试获取任务执行锁，未获锁返 `'WAITING'`，避免与 120s 长外发锁贴边冲突。
2. **同步完成更新 `last_contact_sync_at`**（[wecom-contact-sync.service.ts#L285-L290](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/services/wecom-contact-sync.service.ts#L285-L290)）：当前仅更新了 `lastSyncedAt`，建议同步写入 `0061` 新增的 `lastContactSyncAt`。
3. **写仓储显式覆写 `tenantId`**（[wecom-nurture-write.repository.ts#L67,L88,L96,L157](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/wecom-nurture-write.repository.ts#L67)）：将 `_tenantId` 改为显式 `{ ...values, tenantId }` 纵深兜底。
4. **`uploadTempMedia` 区分 `'app'` tokenScope**（[wecom-prod.gateway.ts#L555-L566](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/wecom/adapters/wecom-prod.gateway.ts#L555-L566)）：当前固定使用 `'kf'` secret，建议增加可选 `tokenScope?: 'kf' | 'app'`（928 群发/朋友圈传 `'app'`），避免生产跨应用 `media_id` 失效。
5. **`pauseRoutinesByTypesForSystem` 合并单条 `IN` 更新**（[proactive-routine.service.ts#L619](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/proactive-routine.service.ts#L619)）：顺手消除 `[P2]` 启发式告警。
6. **`WecomFeedbackDigestCard` 空态与 `readonlyMode`**（[wecom-nurture-cards.tsx#L229-L294](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/wecom-nurture-cards.tsx#L229-L294)）：补 `items.length === 0` 空态、透传 `readonlyMode` 与忽略动作错误提示。
7. **`db-hitl-gate` 动态红线兼顾与 `usageGuide` 补齐**（[db-hitl-gate.ts#L354](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-hitl-gate.ts#L354)、[sys-wecom.pack.ts#L277-L282](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/sys-wecom.pack.ts#L277-L282)）：改用 `isToolHardRedline(dynGov, staticSpec)` 并在 `usageGuide` 补充 7 个新工具引导。

---

## 四、双 UI 门禁与启发式约束专项核查

### 4.1 双 UI 门禁结论
- **`lingshu-ui-ux`**：零紫色、零原生控件（U4）、零 `Drawer`（U7）、A2UI 禁直调网络（U8）与画廊登记（U5）均 **通过**；文案去研发化与禁裸内部 ID **不通过**（见 `P1-10`、`P1-11`）。
- **`web-design-guidelines` 离线逐行审计（`file:line`）**：
  - `packages/ui/src/ai/wecom-nurture-cards.tsx:101, 212, 241` — 长文案缺 `break-words`/`line-clamp`；缺 `items.length === 0` 空态。
  - `apps/web-merchant/src/pages/scrm/ScrmNurtureTab.tsx:208, 214, 256` — 标题 flex 行缺 `min-w-0` + `truncate`；暴露 `c.status`/`m.status` 裸枚举。
  - `apps/web-merchant/src/pages/scrm/ScrmContactSyncModal.tsx:72` — 暴露 `latest.status` 裸枚举。
  - `apps/web-merchant/src/pages/scrm/ScrmWakeupDetailModal.tsx:144, 167, 188` — 暴露裸枚举；`Textarea` 缺可见 `FormField`/`htmlFor` 关联。
  - `apps/web-merchant/src/pages/scrm/ScrmMomentsModal.tsx:128, 140` — `TextInput`/`Textarea` 缺 `FormField`/`htmlFor` 关联。
  - `apps/web-merchant/src/pages/scrm/ScrmFeedbackPanel.tsx:30, 41` — 暴露需求号 `944`；标题 flex 行缺 `min-w-0`/`truncate`。
  - `apps/web-merchant/src/pages/scrm/ScrmFeedbackApplyModal.tsx:105, 111, 130` — 暴露 `(976)/(934)/(931)`；`SelectInput`/`TextInput`/`Textarea` 缺 `FormField`/`htmlFor` 关联。
  - `apps/web-merchant/src/pages/WorkbenchPage.tsx:956` — 硬编码 `allowStaffNudge={true}`。
  - `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:1523` — 缺 `/api/v1/merchant` 前缀（`P0-01`）。

### 4.2 `pnpm check:constraints` 启发式提示裁决
- `[Q1] wecom-contact-sync.service.ts:49` → **确认缺陷（`P1-01`）**。
- `[P1] wecom-action-job.repository.ts:126` → **安全（精准命中四列唯一索引，至多 1 行）**。
- `[P2]` 循环 I/O：`lead-ingest.service.ts:632`、`wecom-contact-sync.service.ts`、`wecom-nurture-dispatch.helper.ts:51`、`wecom-moments.service.ts:207,576` 均有界可控；`wecom-wakeup.service.ts:883-902` 与 `wecom.handlers.ts:478-538` 为 **真实 N+1 / 串行超时风险（`P1-09`）**；`proactive-routine.service.ts:619` 记入 `P2`。

---

## 五、待验证事项与测试缺口（合并前置条件）

1. **回归测试失败排查（阻断）**：`packages/core-domains/src/wecom/services/wecom-resilience-and-billing.pg-redis.integration.test.ts:466` 在并行与单独真机复跑下均失败（`expect(remindMsgs).toHaveLength(1)` 实际 `0`），须定位是否为 928 变更或本地环境状态引起并恢复全绿。
2. **补齐 `design_review.md` 10 项测试缺口中未实质覆盖的 7 项**（对应 `P1-13`）：
   - 缺口 #2：真实注入 `onAfterGatewayAcceptForTest` 写库失败 + `recoverStuckDispatch` / `recoverStuckMomentsTask` 24h 补偿 + 传正确 `dispatchId`/`taskId` 验证 952 `isAnomalyStillPresent` 关单；
   - 缺口 #3：接入真实 `geoAnchorService.appendFaqDraft` 验证无名片页报 `GEO_ANCHOR_NOT_FOUND` 且原洞察保持 `PENDING`；
   - 缺口 #4 & #7：存量同步跨 3 页 + 429 延迟重入队（含新世代幂等键）+ `unionid` 老客归并 + 断连短事务取消；
   - 缺口 #5：真实 `MeteringService.estimateAndHold` → `settleAggregatedCommit({ capOverdraftAtLimit: true })`（不绕过、不 stub 种子表）；
   - 缺口 #6 & #9：真实 `resolveAssetsForWecomDispatch` + `downloadAssetBuffer` 与 `WELCOME`/`INGEST` 并发提交行锁串行化；
   - 缺口 #8：`/workbench` 与 `/scrm` 双入口审批并发竞态（含过期审批单 409、零死锁、`coordinator` 通知与扫盘不覆写 `EXPIRED`）；
   - 缺口 #10：单店 `store_manager` 946 自动巡检首次执行 + 冻结账户 `SKIPPED_CREDIT` + 解绑暂停 946。
3. **外网企微真机人工验收（AC-11）**：待联调环境配置真实企微凭证后按 `test/TEST_PLAN.md` 执行。

</details>
