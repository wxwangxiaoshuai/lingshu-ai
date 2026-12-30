# 903 技术方案评审报告（Design Review）

> Feature：903（法务合同台账主动预警、高频模板引导起草与企微客诉直通）  
> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md) & [TECH_DESIGN.html](../design/TECH_DESIGN.html)  
> 需求依据：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-08）  
> 核验代码基线：`main` @ `7bf5bef9`  
> 首轮评审日期：2026-12-30 | **复评日期：2026-12-30**

---

## 复评总体结论：**通过（建议进入编码实施）**

首轮评审指出的 **2 项 P0 阻断缺陷（F-01、F-02）**、**3 项 P1 重要缺口（F-03 ~ F-05）** 与 **1 项 P2 建议（F-06）** 已全部在修订后的 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 及同步刷新的 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 中闭环落实，并与真实代码基线契约完全对齐；复评期间顺手消除的 `invalidateDashboardSnapshotCache` 跨包依赖方向亦已下沉至 `packages/redis`（零反向依赖 `apps/api`）。无新增 P0/P1 阻断项，建议进入编码实施阶段。

### 复评核销表（F-01 ~ F-06）

| 编号 | 原优先级 | 复评状态 | 复核依据（修订后方案定位） |
| --- | --- | --- | --- |
| **F-01** | **P0** | **已关闭** | ① `TECH_DESIGN` §2.3.1 & T3、`CODE_DESIGN` §2.1 明确全仓 4 处生产装配点（`api`、`job-worker`×2、`agent-worker`）必注 `meteringService`；② 未命中缓存分支将 `credentialVault.resolveRuntimeAuth` 前置于 `acquireHoldIfMetered` 之前，且缓存命中与上游调用均以 `try/finally` 兜底 `releaseIfHeld`，杜绝 Hold 泄漏；③ `capability-connectors.seed.ts` 改为增量回填 `meterKey === null`（严格匹配 `rawToolName: 'qcc-ipr'` → `'mcp.qcc.qcc_ipr'`），`0071` 迁移与 `catalog-pricing.seed.ts` 双重保障存量旧 4 条 `legal.*` 归档为 `ARCHIVED` 并失效缓存；④ 彻底移除 `PlatformConnectorInvokeInput` / `PlatformInvokeInput` 的 `billingMode` 及全仓 `'SKIP_BY_PARENT'`。 |
| **F-02** | **P0** | **已关闭** | ① `0071` 迁移为 `wecom_sidebar_ai_usage_monthly` 新增 `complaint_aid_count INTEGER NOT NULL DEFAULT 0`（带中文 `COMMENT`），T2 同步覆盖 `schema/wecom-sidebar.ts` 与 `wecom-sidebar.repository.ts` 扩展 `kind: 'COMPLAINT_AID'`；② `CODE_DESIGN` §5 完整补齐 `deps.complianceGuard.checkFields` / `rewriteFields` / 二次复检 / 本地安全话术兜底，100% 过 980 合规闸门；③ `WecomModelPort.generateComplaintFirstAid` 新增 `signal?: AbortSignal`，服务内以 `AbortController` 8s 超时立即中止底层请求防孤儿成本；④ T5 已补齐 `wecom/ports.ts` 与 `apps/api/src/app.ts` 适配器文件。 |
| **F-03** | **P1** | **已关闭** | ① `CODE_DESIGN` §2.2 明确 `createLegalLlmAdapter` 对 `CREDIT_INSUFFICIENT` / `QUOTA_EXCEEDED` / `COMPLIANCE_BLOCKED` 显式 `rethrow`，仅对网络/超时/JSON 解析异常降级返回 `null`；② 扩展 `generateJsonWithUsage<T>` 并对齐 `runtime-pipeline.ts` 读取 `res.meta?.chargedPoints ?? 0` 回写业务表；③ T3 补齐 `api` / `job-worker` / `agent-worker` 三处 `creditQuery` 注入。 |
| **F-04** | **P1** | **已关闭** | ① `TECH_DESIGN` §2.3.2 明确 `filter=expiring` 与顶部 3 格摘要条计数按 `legal_ledger_nodes` 实时条件动态查询，消除跨日滞后；② `CODE_DESIGN` §4 巡检 `sweepSingleTenant` 同步调用 `markActiveLedgersExpiringSoon` 批量推进落库状态。 |
| **F-05** | **P1** | **已关闭** | ① 在 `packages/redis` 抽离公共有界 `invalidateDashboardSnapshotCache(redis, tenantId)`（`SCAN COUNT 100` + `UNLINK` + `MAX_SCAN_ROUNDS = 20`），供 `ContractLedgerService`（已显式注入 `redis`）、`LegalDisputeService`、`WecomSidebarCopilotService` 与 `apps/api` 统一复用且零反向依赖；② `enqueueFilePurge` 与 `LegalFilePurgeJobPayload` 泛化为 `entityId?: string` 并向后兼容存量在途 `reviewId`。 |
| **F-06** | **P2** | **已关闭** | ① `0071` DDL 全部 4 张新表及 `legal_dispute_cases`、`wecom_sidebar_ai_usage_monthly` 新增列的全部业务字段已补齐中文 `COMMENT`；② `packages/billing/src/domain/catalog-pricing.test.ts` 断言更新（`17 -> 19`）与 2 条关键真机集成回归用例已列入 T3；③ 前端目录路径已对齐 `apps/web-merchant/src/pages/legal/`。 |

---

## 首轮评审历史记录（2026-12-30，结论：需要修改 → 已全部闭环）

首轮方案整体架构清晰、MVP 减法合理（15 套模板采用静态 Registry、预警幂等内嵌 3 列时间戳、复用 905/946/908/927/985 既有底座），且 V4 UI 规范（零紫色、零抽屉、纯蓝 AI 按钮、零原生控件、禁裸 ID、340px 侧边栏降级）与多租户/三角色隔离设计方向正确。

但首轮对照真实代码基线逐项核验后，发现 **2 项 P0 阻断缺陷** 与 **3 项 P1 重要缺口** 及 **1 项 P2 建议**（详见下方历史清单，均已在上方复评核销表中确认关闭）。

---

## 关键发现清单

| 编号 | 优先级 | 主题 | 涉及模块/章节 |
| --- | --- | --- | --- |
| **F-01** | **P0** | `PlatformConnectorInvoker` MCP 计费收口存在 4 处漏注风险、未配置凭证 Hold 泄漏、存量 Seed 断链与 `billingMode` 残留 | `TECH_DESIGN` §2.2, §2.3.1, T3；`CODE_DESIGN` §2 |
| **F-02** | **P0** | 927 企微侧边栏「客诉急救」接入 `executeSidebarAiWithZeroOverdraft` 存在 DB 契约冲突、漏过 980 合规闸门与超时未中止底层请求 | `TECH_DESIGN` §2.1.2, §2.3.4, T5；`CODE_DESIGN` §5 |
| **F-03** | **P1** | `LegalLlmPort` 异常全吞导致 `CREDIT_INSUFFICIENT` 被误降级、缺 `chargedPoints` 回传结构，且 905 服务缺 `creditQuery` 装配 | `TECH_DESIGN` §2.3.1, T3 |
| **F-04** | **P1** | 每日巡检未同步推进 `EXPIRING_SOON` 状态，将导致 946/908 已预警但台账「即将到期」列表/计数为空 | `TECH_DESIGN` §2.3.2；`CODE_DESIGN` §4 |
| **F-05** | **P1** | 908 快照缓存失效缺少统一有界 helper 及 `ContractLedgerService` 的 Redis 依赖，`LEGAL_FILE_PURGE` 入参类型耦合 `reviewId` | `TECH_DESIGN` §2.1.2, §2.3.2；`CODE_DESIGN` §6 |
| **F-06** | **P2** | `0071` DDL 缺少全字段中文 `COMMENT`、`catalog-pricing.test.ts` 长度断言未列入 T3、前端目录路径需对齐真实结构 | `TECH_DESIGN` T2, T3, T6；`CODE_DESIGN` §1.1 |

---

### F-01（P0 阻断）：`PlatformConnectorInvoker` MCP 计费收口存在漏扣、Hold 泄漏与存量 Seed 断链

- **证据（方案 vs 真实代码）**：
  1. **多进程装配漏注导致静默 0 扣分**：真实代码全仓有 **4 处**调用 `createPlatformConnectorInvoker`——`apps/api/src/modules/legal/legal.module.ts:44`、`apps/job-worker/src/worker-app.ts:1549`（合同审查异步重负载主链路）、`apps/job-worker/src/worker-app.ts:1687`、`apps/agent-worker/src/worker-app.ts:1479`（`sys_legal` 对话流）。`CODE_DESIGN.md` §2 将 `meteringService?: MeteringService` 设为可选，且 `TECH_DESIGN.md` T3 未列出上述 3 个运行进程（`api` / `job-worker` / `agent-worker`）的注入改动，将导致合同深度审查与对话流中的北大法宝/企查查调用静默 0 扣分。
  2. **未配置凭证直接返回导致 Hold 泄漏**：`CODE_DESIGN.md` §2 先执行 `estimateAndHold`，再执行 `executeUpstreamMcpOrHttp`。而原代码 `packages/capability-hub/src/services/platform-connector-invoker.service.ts:242-248` 在 `credentialVault.resolveRuntimeAuth` 返回 `null` 时直接 `return { ok: false, degraded: true, reason: 'NOT_CONFIGURED' }`（未 `throw`），若未将其纳入 `releaseIfHeld` 分支，将造成预冻结 Hold 泄漏。
  3. **存量库双处 Seed 断链**：
     - `packages/db/src/seeds/capability-connectors.seed.ts:107` 遇已有连接器直接 `if (existing) continue;`，旧库中 `pkulaw_mcp` / `qcc_mcp` 的 `toolsSnapshot[].meterKey` 仍为 `null`；另 `capability-connectors.seed.ts:87` 中真实工具名为 `'qcc-ipr'`（连字符），而 `TECH_DESIGN.md` §2.2 写作 `qcc_ipr`（下划线），匹配时须严格区分 `rawToolName: 'qcc-ipr'` 与 `meterKey: 'mcp.qcc.qcc_ipr'`。
     - `apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts:172-177` 仅做 `INSERT IF NOT EXISTS`，从 `DEFAULT_PRICING_METERS` 删除 4 条旧 `legal.*` 后，**存量库中的 4 条旧规则仍保持 `ACTIVE`**，违背 `FR-C01` / `AC-07`。
  4. **既有 `billingMode: 'SKIP_BY_PARENT' | 'INDEPENDENT'` 契约残留**：`platform-connector-invoker.service.ts:44` 与 `packages/core-domains/src/legal/ports.ts:20` 当前强制传 `billingMode`（905 传了 `'SKIP_BY_PARENT'`），方案未明确废弃该字段。
- **触发条件与影响**：在已有 905 数据的开发/预发/生产环境上线后，合同审查与背调可能静默不扣 MCP 积分、管理端仍残留 4 条旧固定价规则，或未配凭证时持续锁定用户可用积分。
- **可执行动作**：
  1. 在 `PlatformConnectorInvokerDeps` 明确所有生产装配点（`apps/api/src/modules/legal/legal.module.ts`、`apps/job-worker/src/worker-app.ts` 两处、`apps/agent-worker/src/worker-app.ts`）必传 `meteringService`（或仅在单测无计费模式显式传入 `undefined`），并补充到任务 T3。
  2. 将 `credentialVault.resolveRuntimeAuth` 的凭证就绪检查前置到 `estimateAndHold` 之前（或统一用 `try/finally` 确保任何非 `commitIfHeld` 出口均触发 `releaseIfHeld`）。
  3. 在 `seedSystemInternalConnectors` 补充增量回填逻辑（仅当 `existing.toolsSnapshot` 中某工具 `meterKey === null` 时按 `rawToolName` 补写，不覆盖管理员已改配置；严格匹配 `rawToolName: 'qcc-ipr'`）；在迁移 `0071` 或 `seedCatalogAndPricing` 中显式将旧 4 条 `legal.*` 计价规则置为停用/归档态（保留历史流水外键语义，不物理删除）。
  4. 明确删除或废弃 `PlatformConnectorInvokeInput.billingMode` 字段，全仓清理 `'SKIP_BY_PARENT'` 传参。

---

### F-02（P0 阻断）：927 企微侧边栏「客诉急救」存在 DB 契约冲突、漏过 980 合规闸门与超时未中止底层请求

- **证据（方案 vs 真实代码）**：
  1. **DB 表与仓储 `kind` 契约不匹配**：`CODE_DESIGN.md` §5 传入 `kind: 'COMPLAINT_AID'` 给 `executeSidebarAiWithZeroOverdraft`，但真实表 `wecom_sidebar_ai_usage_monthly`（`packages/db/migrations/0062_wecom_sidebar_and_groups.sql:105-128`）仅有 `reply_count` / `polish_count` / `note_count` 三列，`packages/db/src/repositories/wecom-sidebar.repository.ts:144-225` 的 `incrementMonthlyAiUsageIfUnderLimit` 与 `decrementMonthlyAiUsageCompensate` 严格限定 `kind: 'REPLY' | 'POLISH' | 'NOTE'`。方案既未在 `0071` 新增 `complaint_aid_count` 列，也未在 T2/T5 中修改 `wecom-sidebar.repository.ts`。
  2. **代码设计漏掉 980 合规闸门**：`05-saas-security-billing.md` §3 规定“所有私域外发话术在执行前必须强制经过 `compliance-guard`”；`TECH_DESIGN.md` §2.1.2 提及过 980 合规闸门，但 `CODE_DESIGN.md` §5 的 `runLlmAndCompliance` 骨架直接返回 `generated.safeScripts`，未调用 `deps.complianceGuard` 对话术进行合规校验/标注。
  3. **8 秒超时未透传 `AbortSignal`**：`CODE_DESIGN.md` §5 仅用外层 `withTimeout(..., 8_000)`，未将 `AbortController.signal` 透传给 `modelPort.generateComplaintFirstAid`。若模型响应 9 秒返回，外层在 8 秒时已释冻 `parentHoldId` 并降级，但底层 `AGGREGATED_SUB_CALL` 仍会执行完产生真实上游成本，造成孤儿请求。
  4. **任务 T5 遗漏 `WecomModelPort` 契约与适配器文件**：未列出 `packages/core-domains/src/wecom/ports.ts` 及 `apps/api` 中实现 `generateComplaintFirstAid` 的适配器文件。
- **触发条件与影响**：实现阶段直接编译失败或破坏 `used_count` 统计一致性；一线客服拿到的降火话术未经 980 合规闸门存在广告法/违禁词漏检风险；慢响应场景产生孤儿 LLM 成本。
- **可执行动作**：
  1. 在 `0071` 迁移为 `wecom_sidebar_ai_usage_monthly` 增加 `complaint_aid_count INTEGER NOT NULL DEFAULT 0`（带中文 `COMMENT`），并在 `wecom-sidebar.repository.ts` 扩展 `kind: 'REPLY' | 'POLISH' | 'NOTE' | 'COMPLAINT_AID'`（或明确归入 `REPLY` 计数并在设计中写明取舍，推荐加列保持统计清晰）。
  2. 在 `CODE_DESIGN.md` §5 的 `runLlmAndCompliance` 中显式补齐 `deps.complianceGuard` 对 `safeScripts` 的强制校验流程。
  3. 在 `WecomModelPort.generateComplaintFirstAid` 签名中增加 `signal?: AbortSignal`，超时 8 秒时调用 `ac.abort()` 中止底层请求；并在 T5 变更文件清单补齐 `wecom/ports.ts` 及对应适配器文件。

---

### F-03（P1 重要）：`LegalLlmPort` 异常吞咽、`chargedPoints` 回传缺口与 905 `creditQuery` 装配遗漏

- **证据（方案 vs 真实代码）**：
  1. `packages/core-domains/src/legal/adapters.ts:99-102` 的 `createLegalLlmAdapter` 无差别 `catch (err)` 并返回 `null`（降级为确定性规则引擎）。接入 `modelRuntime` 实耗计费后，若 `modelRuntime.chat.invoke` 抛出 `CREDIT_INSUFFICIENT`，会被静默吞咽并误降级。
  2. `packages/core-domains/src/legal/ports.ts:96-107` 的 `LegalLlmPort.generateJson<T>` 仅返回 `Promise<T | null>`，`adapters.ts:74` 将 `modelRuntime.chat.invoke` 响应窄化为 `{ text?: string }`，未说明如何获取本次 LLM 实耗 `chargedPoints` 回写至 `legal_contract_reviews` / `legal_template_drafts` 等业务表。
  3. `apps/api/src/modules/legal/legal.module.ts:57-116`、`apps/job-worker/src/worker-app.ts:1609`、`apps/agent-worker/src/worker-app.ts:1510` 当前均未向 905 法务服务注入 `creditQuery: CreditQueryPort`，无法落地“最前置只读积分余额预检”。
- **触发条件与影响**：并发消耗导致积分不足时错误降级而不是拦截提示充值；业务表 `charged_points` 统计不准或无法编译。
- **可执行动作**：
  1. 在 `createLegalLlmAdapter` 中对 `AppError` 计费/风控错误（至少 `CREDIT_INSUFFICIENT`）显式 rethrow，仅对超时/格式解析失败降级返回 `null`。
  2. 明确 `LegalLlmPort` 返回结构（如 `generateJsonWithUsage<T>` 返回 `{ data: T; chargedPoints: number } | null`）并核对 `modelRuntime.chat.invoke` 返回的实耗字段。
  3. 在 T3 变更文件清单中补齐 `apps/api/src/modules/legal/legal.module.ts`、`apps/job-worker/src/worker-app.ts` 与 `apps/agent-worker/src/worker-app.ts` 对 `creditQuery` 的注入。

---

### F-04（P1 重要）：每日巡检未同步推进 `EXPIRING_SOON` 状态，存在列表与预警计数不一致

- **证据（方案 vs 真实代码）**：
  - `TECH_DESIGN.md` §2.3.2 仅在 `createLedger` / 节点消警时调用 `computeLedgerStatus` 计算并落库 `status`。
  - `CODE_DESIGN.md` §4 的 `sweepSingleTenant` 只执行 `claimNodeAlertTierAtomic` 与写入 946 播报，未更新 `legal_contract_ledgers.status`。
- **触发条件与影响**：一份签约时距到期 45 天的合同入账为 `ACTIVE`；15 天后进入 30 天临期窗口，946 播报与 908 雷达正常触发，但用户点击直达 `/legal?tab=ledger&filter=expiring` 时，若按落库 `status = 'EXPIRING_SOON'` 筛选，该合同会“凭空消失”，顶部 3 格摘要条计数也为 0。
- **可执行动作**：
  1. 台账列表 `filter=expiring` 筛选与顶部「即将到期（30天内）」计数统一改为按 `legal_ledger_nodes` 实时条件（`status = 'PENDING' AND due_date <= todayCn + 30d`）动态计算，消除跨日零点至 08:30 巡检之间的状态滞后；
  2. 同时在 `sweepSingleTenant` 命中节点时顺手将原 `ACTIVE` 台账更新为 `EXPIRING_SOON`，保持存储状态与实时视角一致。

---

### F-05（P1 重要）：908 缓存失效 Helper 与 `LEGAL_FILE_PURGE` 端口契约细节需补齐

- **证据（方案 vs 真实代码）**：
  1. `apps/api/src/modules/dashboard/dashboard-snapshot.service.ts:443` 缓存键为 `ls:{tenantId}:dashboard:snap:{scopeHash}:{range}:{roleBucket}`。`TECH_DESIGN.md` §2.1.2 提出用 `scan` 清理前缀，但未定义统一的、带迭代上限与 `UNLINK` 的 `invalidateDashboardSnapshotCache(redis, tenantId)` 公共 helper，也未在 `ContractLedgerService` 依赖中声明 `redis`。
  2. `packages/core-domains/src/legal/ports.ts:78` 与 `apps/job-worker/src/handlers/legal-async.handlers.ts:34` 中 `enqueueFilePurge` 参数强绑定 `reviewId: LegalContractReviewId` 且 `jobId` 为 `legal_purge_${input.reviewId}`。台账软删复用该队列时需兼容 `ledgerId`。
- **可执行动作**：
  1. 抽离 `invalidateDashboardSnapshotCache(redis, tenantId)`（使用 `SCAN MATCH ... COUNT 100` + `UNLINK`，设安全扫描上限），供 `ContractLedgerService`、`LegalDisputeService` 与 `WecomSidebarCopilotService` 复用，并明确 `ContractLedgerService` 注入 `redis`。
  2. 将 `LegalAsyncJobPort.enqueueFilePurge` 与 `LegalFilePurgeJobPayload` 中的 `reviewId` 泛化为 `entityId: string`（向后兼容旧消息中的 `reviewId` 字段）。

---

### F-06（P2 建议）：DDL 全字段中文注释、单测同步与前端真实路径对齐

- **证据**：
  1. `CODE_DESIGN.md` §1.1 的 `0071` DDL 仅对部分列写了 `COMMENT ON COLUMN`，按 `.agents/rules/02-database-rls.md` §2 及 SQL 静态门禁要求，4 张新表及 `legal_dispute_cases` 新增列的**全部业务字段**均需补齐中文 `COMMENT`。
  2. `packages/billing/src/domain/catalog-pricing.test.ts:42` 存在 `expect(DEFAULT_PRICING_METERS).toHaveLength(17)` 断言，T3 调整计价种子后需同步更新该单测。
  3. 仓库中尚无 `apps/web-merchant/src/features/legal/` 目录，T6 实现时按现有 `MerchantLegalPage.tsx` 实际所在路径组织新增组件即可。

---

## 范围处置建议

- **本次必须补齐（实施前修订方案）**：F-01（4 处 `meteringService` 装配、Hold 防泄漏、存量 Seed 回填与旧 4 条规则停用、废弃 `billingMode`）、F-02（`wecom_sidebar_ai_usage_monthly` 扩展、980 合规闸门、`AbortSignal` 透传）、F-03（`LegalLlmPort` 错误透传与 `chargedPoints` 回传、`creditQuery` 装配）、F-04（`filter=expiring` 动态判定与巡检状态同步）、F-05（908 缓存失效 helper 与 `enqueueFilePurge` 泛化）。
- **保持现状（认可的 MVP 减法，无需加复杂）**：
  - **D1**：15 套模板采用静态代码 Registry，不新建模板管理表与编排器；
  - **D2**：30/15/7 天预警采用 `legal_ledger_nodes` 内嵌 3 列时间戳原子占位，不新建独立预警日志表；
  - **D5**：`LEGAL_CONTRACT_EXPIRING` 不触发 908 整屏 `FIREFIGHT` 救火态，符合 `FR-C02`。
- **可延后**：无新增建议延后项（现有 PRD 明确不做边界清晰）。

---

## UI 规范与业务测试缺口核查

- **UI 门禁（`12-ui-gate.md` & `lingshu-ui-ux`）**：方案已对齐零紫色、零抽屉（全部居中 `Modal`）、全站 AI 按钮纯明亮科技蓝、零原生表单控件、禁裸 ID 展示及 T7 `web-design-guidelines` 离线逐行审计，无 UI 架构层违规。
- **测试缺口提示**：PRD `AC-01` ~ `AC-08` 与 T7 已覆盖真机 PG+Redis 集成测试及 340px 视口测试；修订方案后，建议在 T3/T5 集成测试中额外补充两条关键回归用例：① **凭证未配置/上游超时时 MCP Hold 100% 释放无泄漏**；② **存量已 Seed 数据库升级执行 `0071` + Seed 后，旧 4 条 `legal.*` 已停用且 6 个 MCP 工具 `meterKey` 全部生效**。无需额外新建独立测试计划文档。
