# 955 代码评审报告（Code Review）

> 评审对象：Feature 955（模型运行时治理、会话粘滞与精细观测大盘） | 有效需求来源：[PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design_review.md](design_review.md) | 比较基线：`main` @ `fd3c249` + 当前工作区未提交变更（staged 空，unstaged 43 个 + untracked 17 个属于 955） | 评审日期：2026-12-15

[返回需求简报](../BRIEF.md) · [查看 PRD](../spec/PRD.md) · [查看技术方案](../design/TECH_DESIGN.md) · [查看方案评审](design_review.md)

---

## 1. 总体结论

- **复评结论（2026-12-15 第 2 轮复评）**：**建议合并**
- **核心依据**：
  - Feature 955 的整体架构实现高度贴合 `PRD.md`、`TECH_DESIGN.md` 与 `design_review.md` 全部已确认决策：共享漂移巡检执行器已下沉至 `packages/model-runtime/src/core/drift-sweep.ts`（零 `apps/*` 互引），`unified-discovery.ts` 与 `drift-detector.ts` 按 `modelType` 域隔离防误报，`createModelRuntime` 默认装配 `stickyStore`（50ms fail-open）与 `jevComplexityRouter`（无自循环 + `tier_decision_latency_ms` 计时），大盘聚合全量迁至 PG SQL 并以 `BigInt` 精算缓存净节省，前端 3 层大盘 + `Modal size="xl"` 零抽屉 + 增强 `Combobox` 通过全仓 `pnpm check:constraints`（L3/T1–T2/U1–U8 0 违例）。
  - 第 1 轮审查发现的 **1 项 P0（P0-1）与 3 项 P1（P1-1 / P1-2 / P1-3）** 以及 **P2-1 / P2-2** 全部完成最小修复并通过实测复验：7 个受影响包 `typecheck` 全部退出码 `0`、`pnpm check:constraints` 0 违例、真机 PG+Redis 集成测试（`model-gateway-governance.pg-redis.integration.test.ts` 与 `worker-app.pg-redis.integration.test.ts`）全部通过且**零 `pg@9.0` `DeprecationWarning`**。
  - 首轮评审结论归档：~~修改后重新审查~~ → 已全部闭环，当前无未关闭 P0/P1 阻断项。

---

## 2. 范围、证据与验收条件核对

### 2.1 比较基线与工作区范围

- **Git 基线**：分支 `main`，HEAD `fd3c249`；`git diff --cached` 为空。
- **955 变更范围**（共 60 个代码/迁移/测试文件）：
  - `packages/shared`（修改 6、新增 1）：`model-runtime.ts`、`model-policy-contract.ts`、`model-policy-impact.ts`、`model-policy-impact.test.ts`、`tenant.ts`、`jobs.ts`、`jobs-labels.ts`
  - `packages/db`（修改 3、新增 2）：`migrations/0029_model_runtime_governance.sql`、`schema/model-runtime.ts`、`repositories/model-runtime.repository.ts`、`repositories/model-runtime-analytics.repository.ts`、`index.ts`
  - `packages/model-runtime`（修改 13、新增 9）：`redis-sticky-store.{ts,test.ts}`、`canary-router.{ts,test.ts}`、`jev-complexity-router.{ts,test.ts}`、`drift-detector.{ts,test.ts}`、`drift-sweep.ts`、`unified-discovery.ts`、`tier-router.ts`、`candidate-planner.ts`、`runtime-pipeline.ts`、`stream-pipeline.ts`、`chat.ts`、`jev.ts`、`index.ts`、`types.ts` 及相关单测
  - `packages/ui`（修改 2、新增 1）：`select.tsx`、`combobox.tsx`、`combobox.test.tsx`
  - `apps/job-worker`（修改 2、新增 2）：`handlers/model-drift-sweep.{handler,test}.ts`、`worker-app.ts`、`worker-app.pg-redis.integration.test.ts`
  - `apps/api`（修改 5、新增 1）：`model-gateway.{routes,service}.ts`、`model-gateway-{bff,contract,observability}.helpers.ts`、`model-gateway-governance.pg-redis.integration.test.ts`
  - `apps/web-admin`（修改 12、新增 1）：`api/model-gateway-api.ts`、`CanaryCompareCard.tsx`、`OverviewTab.tsx`、`LlmGatewayPage.tsx`、`GatewayReadinessBar.tsx`、`RoutingProfileFormModal.tsx`、`ProvidersAndModelsTab.tsx`、`ModelAssetFormModal.tsx`、`RoutingProfilesTab.tsx`、`InvocationsTab.tsx`、`InvocationDetailModal.tsx`、`AssetImpactGuardModal.tsx`
- **工作区混杂提示**：当前工作区同时存在未提交的非 955 改动（`apps/web-merchant/src/pages/billing/*`、`packages/core-domains/src/{credit,subscription}/*`、`packages/db/src/repositories/credit.repository.ts`、`packages/ui/src/billing-stage.css`、`mai-specs/952-*` 等），已排除出本次评审范围；后续提交 955 时务必仅暂存 955 文件。

### 2.2 已执行检查与结果（含第 2 轮复评回归）

| 检查项 | 命令 | 退出码 | 结果与观察 |
| --- | --- | --- | --- |
| 全仓工程与 UI 约束门禁 | `pnpm check:constraints` | `0` | **通过**：L3（SQL:30/TS:1098/UI:517）、T1–T2、U1–U8（16/16 单测）及 UI 规范校验全部通过 |
| 955 单元测试 | `vitest run`（`shared` `model-policy-impact.test.ts` / `model-runtime` `redis-sticky-store.test.ts` / `ui` `combobox.test.tsx` / `job-worker` `model-drift-sweep.test.ts`） | `0` | **通过**：首轮 57/57 通过，第 2 轮修复后受影响单测复跑全部通过 |
| 955 真机 Redis/PG 集成测试 | `pnpm --filter @lingshu/db --filter @lingshu/ui build` 后注入 `TEST_DATABASE_URL` + `TEST_REDIS_URL` 运行 `model-gateway-governance.pg-redis.integration.test.ts`、`worker-app.pg-redis.integration.test.ts`、`redis-sticky-store.test.ts` | `0` | **通过（零警告）**：API 治理集成测试 1/1 通过（69ms）、job-worker 端到端集成测试 5/5 通过、Redis 粘滞测试 2/2 通过；`afterAll` 清理干净，**零 `pg@9.0` `DeprecationWarning`** |
| 7 个受影响包 Typecheck | `pnpm --filter @lingshu/shared --filter @lingshu/db --filter @lingshu/ui --filter @lingshu/model-runtime --filter @lingshu/job-worker --filter @lingshu/api --filter @lingshu/web-admin typecheck` | `0` | **全部通过**：7/7 包通过，`apps/api` TS2345 已彻底消除 |

### 2.3 验收条件（AC-01～AC-06）核对

| AC | 核心实现落点 | 覆盖与证据状态 | 缺口/问题 |
| --- | --- | --- | --- |
| AC-01（会话粘滞与熔断/升档） | `redis-sticky-store.ts`、`candidate-planner.ts`、`runtime/stream-pipeline.ts` | 单测 + 真机 Redis 读写已通过 | 无阻断缺口 |
| AC-02（Canary 分桶与自动回退） | `canary-router.ts`、`validateCanaryBusinessRules`、`candidate-planner.ts`、`runtime/stream-pipeline.ts` | 单测 + 真机 PG 对比/切主已通过 | 无阻断缺口 |
| AC-03（上游漂移巡检与忽略收敛） | `unified-discovery.ts`、`drift-detector.ts`、`drift-sweep.ts`、`model-drift-sweep.handler.ts`、`model-gateway-bff.helpers.ts` | 单测 + 真机 PG 就绪度/忽略降噪已通过 | 无阻断缺口 |
| AC-04（JEV 语义分流与 800ms 降级） | `jev-complexity-router.ts`、`tier-router.ts`、`index.ts` | 单测（含超时降级/未绑定/防递归）+ PG 聚合 P95 已通过 | 无阻断缺口 |
| AC-05（大盘聚合、对比、切主与权限） | `model-runtime-analytics.repository.ts`、`model-gateway-observability.helpers.ts`、`OverviewTab.tsx`、`CanaryCompareCard.tsx` | 真机 PG 聚合/切主通过（零警告）、7 包 typecheck 通过、只读权限态与原地保存自动刷新已闭环 | 无阻断缺口（P0-1 / P1-1 / P1-2 / P1-3 均已关闭） |
| AC-06（会话对账与双 UI 门禁） | `model-runtime.repository.ts`、`InvocationsTab.tsx`、`InvocationDetailModal.tsx` | 真机 PG 摘要通过、`check:constraints` 0 违例、`web-design-guidelines` 0 违例（P2-1 / P2-2 已一并收口） | 无阻断缺口 |

---

## 3. 关键发现（P0 / P1 — 第 2 轮复评已全部关闭）

### [P0-1] ~~阻断~~ **已关闭**：`apps/api` Typecheck 失败（集成测试 `agentTraceJson` 缺少必填字段）

- **位置**：[model-gateway-governance.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway-governance.pg-redis.integration.test.ts#L49-L53)（及 L152、L188、L226）
- **变更归因**：955 新增
- **复核依据**：已使用 `IdFactory.session()`、`IdFactory.agentThread()`、`IdFactory.agentTurn()`、`IdFactory.agentRun()` 为 3 条日志补齐 `threadId`、`runId`、`agentCode`；复跑 `pnpm --filter @lingshu/api typecheck` 退出码 `0`，真机 PG+Redis 集成测试 1/1 通过。

### [P1-1] ~~阻断~~ **已关闭**：单事务连接上 `Promise.all` 并发执行 SQL 触发 `pg@9.0` 废弃警告

- **位置**：[model-runtime-analytics.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/model-runtime-analytics.repository.ts#L146-L260)、[model-runtime.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/model-runtime.repository.ts#L874-L958)、[model-gateway-observability.helpers.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway-observability.helpers.ts#L380-L384)、[model-gateway-bff.helpers.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-gateway-bff.helpers.ts#L208-L214)（及 L318-L326）
- **变更归因**：955 新增（并顺手清理同链路 3 处单事务 `Promise.all`）
- **复核依据**：将 955 全链路单事务内并发 `Promise.all` 全部改为顺序 `await` 并重新构建 `@lingshu/db`，复跑 `model-gateway-governance.pg-redis.integration.test.ts` 通过且**零 `DeprecationWarning` 输出**。

### [P1-2] ~~阻断~~ **已关闭**：只读账号在 `CanaryCompareCard` 中仍可见并点击「调整灰度」写入口

- **位置**：[CanaryCompareCard.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/CanaryCompareCard.tsx#L276-L309)
- **变更归因**：955 新增
- **复核依据**：已将「调整灰度」「停止灰度」「全量切主」整组操作区统一纳入 `{canManageGateway ? (...) : null}` 条件渲染，静态调用链确认 `canManageGateway={false}` 时不渲染任何写操作入口，且 `@lingshu/web-admin` typecheck 与 `check:constraints` 通过。

### [P1-3] ~~重要~~ **已关闭**：大盘原地保存策略配置后，`OverviewTab` 未自动刷新大盘指标与灰度对比区

- **位置**：[LlmGatewayPage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/LlmGatewayPage.tsx#L61-L100)（及 L197-L299）、[OverviewTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/OverviewTab.tsx#L38-L100)
- **变更归因**：955 新增
- **复核依据**：在 `LlmGatewayPage` 新增 `overviewRefreshSeq` 与 `handleGatewayMutated`，将 `refreshSeq` 传入 `OverviewTab` 并纳入 `useEffect([loadData, refreshSeq])` 依赖；大盘原地弹窗 `onSaved` 及各 Tab `onGatewayMutated` 均会自增刷新序号，同时避免首次挂载重复请求。

---

## 4. 双 UI 门禁审查结论（`lingshu-ui-ux` + `web-design-guidelines`）

### 4.1 `lingshu-ui-ux`（v4）核查

- **视觉与工程红线**：`pnpm check:constraints` 全绿（零紫色、零硬编码 Hex、零原生表单控件、`apps/web-admin` 零颜色/字阶/圆角/阴影违例、`Modal size="xl"` 零抽屉、宽表操作列 `sticky: 'right'`、租户/模型/策略均以可读名称为主行）。
- **P2-1（画廊同步）— 已关闭**：已在 [ControlSection.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/gallery/sections/ControlSection.tsx#L11-L67) 补齐 `Combobox` 远程检索（`shouldFilter={false}` + `onSearchChange`）与双行 `description` 示例。

### 4.2 `web-design-guidelines` 离线逐行审计（第 2 轮复评：P0/P1/P2 全部清零）

```text
## packages/ui/src/combobox.tsx
✓ pass (L75 已补齐 aria-label={searchPlaceholder})

## apps/web-admin/src/pages/llm-gateway/CanaryCompareCard.tsx
✓ pass (L54 已改用 Intl.DateTimeFormat；L276 写入口统一受 canManageGateway 门控)

## apps/web-admin/src/pages/llm-gateway/InvocationsTab.tsx
✓ pass (L347 占位符已补齐末尾 "…")

## apps/web-admin/src/pages/llm-gateway/OverviewTab.tsx
✓ pass (已接入 refreshSeq 自动刷新)

## apps/web-admin/src/gallery/sections/ControlSection.tsx
✓ pass (新增 Combobox 远程检索示例具备 aria-label 与末尾 "…")

## apps/web-admin/src/pages/llm-gateway/RoutingProfileFormModal.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/ProvidersAndModelsTab.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/RoutingProfilesTab.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/GatewayReadinessBar.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/InvocationDetailModal.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/ModelAssetFormModal.tsx
✓ pass

## apps/web-admin/src/pages/llm-gateway/AssetImpactGuardModal.tsx
✓ pass
```

---

## 5. 未验证项与后续建议

1. **未执行的运行态验证（非阻断）**：本次复评未启动浏览器对 `/llm-gateway` 进行真实 UI 交互走查，也未在 10 万级样本表上执行 `EXPLAIN ANALYZE` 验证 NFR-02（P95 ≤ 500ms）；当前 `mai-specs/955-.../` 下暂无独立 `test/` 业务测试计划，如需沉淀端到端与浏览器验收用例，可按需触发 `my-create-test-plan 955`。
2. **提交前注意**：工作区仍包含非 955 的未提交改动（如 `apps/web-merchant/src/pages/billing/*`、`packages/core-domains/src/{credit,subscription}/*`、`mai-specs/952-*` 等），后续结项提交 955 时请仅暂存 955 相关文件。
