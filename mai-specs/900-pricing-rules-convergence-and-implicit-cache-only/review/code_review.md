# Feature 900 代码独立评审报告

> 评审角色：`code-review` 独立子代理（`437342ed-2209-4e3d-831b-728442e05be3`）  
> 契约依据：[PRD.md](../spec/PRD.md) | [TECH_DESIGN.md](../design/TECH_DESIGN.md) | [TEST_PLAN.md](../test/TEST_PLAN.md) | `AGENTS.md`

## 最终评审结论：`APPROVE`（复评通过，0 P0 / 0 P1）

首轮评审结论为 `CHANGES_REQUESTED`（发现 **0 个 P0**、**4 个 P1** 与若干 **P2**）。全部 P1 与主要 P2 修复完成后经同一 `code-review` 子代理逐行复核，给出最终 **`APPROVE`**（通过，无阻断项）。

> 复评非阻断小提醒：`PricingMeterBasicFields.tsx` 中 `FLAT_UNIT` 的 `pointsPerUnit` 输入框可后续顺手补 `min={0} step={1}`。

## 发现与闭环清单

### P1（已全部修复闭环）

1. **`apps/job-worker/src/handlers/viral-video-render.handler.ts:196-205` — 草稿版本过期/缺失早退路径未闭合 `renderJob` 终态**
   - **修复**：早退前记录 `const hadHold = Boolean(holdId)`，并在 `renderJob && renderJob.status !== 'CANCELLED'` 时更新为 `status: 'CANCELLED'`、`settlementStatus: hadHold ? 'RELEASED' : 'SETTLED'`、`errorCode: 'DRAFT_SUPERSEDED_OR_CANCELLED'`、`finishedAt: new Date()`。
   - **验证**：已在 `apps/job-worker/src/handlers/viral-video-render.idempotency.pg-redis.integration.test.ts` 新增回归用例，真机 PG 4/4 通过（`VWR_EXIT=0`）。

2. **`packages/core-domains/src/viral/services/viral-draft.service.ts` — DB 事务提交后 `settleHold` 瞬态失败误调 `releaseHold`**
   - **修复**：在 `feedAndDeconstruct` 与 `generateDrafts` 引入 `feedPersisted` / `draftsPersisted` 标志，仅在事务提交前失败时释放 Hold，避免已落库任务/草稿因结算瞬态抖动被误释冻。
   - **验证**：`@lingshu/core-domains` 构建通过（`CD_BUILD=0`），`apps/api` 与 `apps/job-worker` 类型检查均通过。

3. **`packages/core-domains/src/geo/services/geo-probe.service.ts` — 后置直扣 `chargeCloudProbePoints` 抛错导致探针记录滞留 `PENDING`**
   - **修复**：在 `coldStartDiagnose` 与 `triggerProbe` 的 `chargeCloudProbePoints` 外层增加 `try/catch`，扣费失败时将对应 `geo_probe_results` 与 `geo_probe_runs` 闭合为 `FAILED` 并记录结构化告警日志后再抛出异常。
   - **验证**：`@lingshu/core-domains` 构建通过（`CD_BUILD=0`）。（注：循环内逐条 `markProbeResultTerminal` 为单 PG 事务客户端安全顺序写入，待后续引入批量更新 SQL 优化。）

4. **`apps/web-admin/src/pages/llm-gateway/InvocationDetailModal.tsx` — 单文件 303 行超过 300 行门禁**
   - **修复**：精简顶部链路复制栏 JSX 并更新注释「四维 Token」→「三维计费 Token 与深度思考 Token」，总耗时补充 `toLocaleString()` 格式化，行数降至 **277 行**（`check:constraints` U6 提示从 193 降至 192）。

### P2（已顺手修复 / 登记后续）

5. **`AdminMarginSimulatorPanel.tsx`**：`Number.parseFloat(simThresholdPct) || 50` 改为 `Number.isFinite(parsedThreshold) ? parsedThreshold : 50`（不再吞掉 `0%`）；数字输入框补充 `min={0}` / `min={1}`、`step={1}`。
6. **`PricingMeterBasicFields.tsx` / `PricingMeterAdvancedSection.tsx`**：数字输入框补充 `min={0}`、`step={1}`；倍率预设按钮补充 `aria-pressed`。
7. **`BatchQuickPricingPanel.tsx`**：`FLAT_UNIT` 分支三个输入框补全 `name` 属性。
8. **后续非本次范围**：存量 `billing-labels.ts` / `geo/adapters.ts` 旧「能量点」文案与历史超长文件（`BatchQuickPricingPanel.tsx` 等）留待后续独立清理。

## 验证证据汇总

- **残余显式写缓存检索**：全仓 `packages,apps` 仅剩历史迁移 `0013`、新迁移 `0074` 与反向断言测试。
- **工程约束门禁**：`pnpm check:constraints` 通过（`CHECK_EXIT=0`，SQL 75 / TS 2320 / UI 970，30/30 约束单测 + UI 规范校验通过）。
- **构建与类型检查**：`@lingshu/shared`、`@lingshu/redis`、`@lingshu/ui`、`@lingshu/model-runtime`、`@lingshu/db`、`@lingshu/billing`、`@lingshu/core-domains`、`@lingshu/agent-runtime`、`@lingshu/kb`、`@lingshu/capability-hub` 均构建成功；`apps/api`、`apps/agent-worker`、`apps/job-worker`、`apps/web-admin`、`apps/web-merchant` `tsc --noEmit` 全绿。
- **单元测试**：`billing` 8/8、`agent-runtime` 8/8、`agent-worker/system-packs-billing` 1/1、`model-runtime`（排除 `.turbo/**`，含真实 Redis）22/22 文件 125/125、`web-admin` 定价 3 文件 7/7 全绿。
- **真机 PG 16 + Redis 7 验证**：
  - 迁移 `0022..0074` 执行成功，`model_invocation_logs.cache_write_tokens` 已删除，现行 `pricing_meters` 写缓存键数量为 `0`。
  - API 集成 5 个套件（16/16）全部通过；新增 `business-metering-convergence.pg-redis.integration.test.ts`（1/1）验证追爆三键 ACTIVE、废弃双键 ARCHIVED、GEO/追爆动态改价与 `PLATFORM_ABSORBED` 且清理无残留。
  - `job-worker` `viral-video-render.idempotency.pg-redis.integration.test.ts`（4/4）通过，覆盖 `holdId: null`（`PLATFORM_WAIVED`）与草稿版本过期终态闭合。
  - 已知环境说明：本地 PG `agent_presets` 表为 `0` 行（未执行官方预设 Seed），故 `worker-app.pg-redis.integration.test.ts` 4 条用例报「数字员工 orchestrator/acquisition 不存在」，与 Feature 900 无关（可通过 `pnpm official:seed -- --allow-missing-embedding` 初始化）。
