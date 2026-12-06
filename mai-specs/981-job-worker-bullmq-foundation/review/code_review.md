# 981 代码评审报告（Code Review）

> Feature：[981](../BRIEF.md) | 比较基线：`HEAD main@9d6f1ba` + 当前工作区（unstaged + untracked，排除无关 `.cursor/settings.json`） | 对照契约：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[design_review.md](design_review.md) | 评审结论：**建议合并（第二轮复评通过：全部 P0/P1/P2 已闭环且真库复验全绿）** | 评审日期：2026-12-06

---

## 1. 总体结论

- **评审结论**：**修改后重新审查（存在 1 项 P0 阻断缺陷与 2 项 P1 重要缺陷）**
- **核心依据**：
  - 队列契约、BullMQ 连接隔离（Worker 独占阻塞连接、`/readyz` 92ms 无阻塞探活）、DLQ 搬运与重放、`@lingshu/core-domains` 共享下沉、12 个 `/api/v1/admin/jobs/*` RBAC 控制面端点及前后端旧入口清理均严格落地且通过真库与 L3 约束门禁；
  - 但在沿真实调用链追踪 **`order.timeout-sweep` 超时关单遇已支付转补单** 路径时，发现 `apps/job-worker` 中的 `orderFulfillmentRegistry` 为空，未注册订阅/加油包履约处理器，导致真实生产环境中所有滞后支付的超时补单在 `order-settlement.ts:158` 抛出 `ORDER_FULFILLMENT_NOT_REGISTERED` 并回滚 `PAID` 入账（**P0-1 阻断**）；
  - 此外，管理端手动触发入参 `tenantId` 校验过宽导致拼写错误时静默降级为全租户扫描（**P1-1**），以及 `replayDlqJob` 未校验死信载荷完整性导致异常时抛出原始 500 `TypeError` 而非约定错误码 `JOB_DLQ_REPLAY_FAILED`（**P1-2**）。

---

## 2. 范围、证据与 AC 覆盖核查

- **评审范围**：
  - `@lingshu/shared`：`jobs.ts`、`jobs.test.ts`、`permissions.ts`、`errors.ts`、`index.ts`
  - `@lingshu/redis`：`package.json`、`src/bullmq/{types,mappers,queue-registry,worker-host}.ts`、`bullmq.redis.integration.test.ts`
  - `@lingshu/core-domains`：6 个子路径导出及 9 个守护任务下沉（含系统级非阻塞锁补齐）
  - `apps/job-worker`：`env.ts`、`health-server.ts`、`worker-app.ts`、`server.ts`、`worker-app.pg-redis.integration.test.ts`
  - `apps/api`：`modules/job-control/admin-job.routes.ts`、`admin-job.pg-redis.integration.test.ts`、`app.ts`、`server.ts`、`config/env.ts`、`admin-credit.routes.ts`、`admin-subscription.routes.ts` 及回迁测试
  - `apps/web-admin`：删除 `AdminLifecycleJobsModal.tsx`、`AdminCreditCalibrationDrawer.tsx` 及 `AdminBillingPage.tsx`、`TenantsPage.tsx`、`billing-api.ts`、`credit-api.ts`、`AdminCredits.test.tsx` 清理

| AC | 核验状态 | 证据摘要 |
|---|---|---|
| **AC-01** | 通过 | 队列名/DLQ 名/`jobId` 零冒号，前缀强制 `ls:bullmq`；`packages/shared/src/jobs.test.ts`、`packages/redis/src/bullmq/bullmq.redis.integration.test.ts` 通过 |
| **AC-02** | 通过 | `JobEnvelopeSchema` 强校验 `traceId`/`tenantId`/`idempotencyKey`，同键入队不重复执行（真 Redis 已验） |
| **AC-03** | **通过（二轮闭环）** | `@lingshu/core-domains` 零互引、`subscription-fulfillment.service.ts` 已下沉并复用于双进程、Wave 1 回归全过 |
| **AC-04** | 通过 | 9 项东八区 Cron 自动注册，`/healthz` & `/readyz` 在 Worker 消费中 92ms 返回 200，优雅停机顺序正确 |
| **AC-05** | **通过（二轮闭环）** | 旧 `setInterval`、废弃 `*_SWEEP_INTERVAL_MS` 与两处旧同步端点/UI 已清零；`order.timeout-sweep` 已付补单自动履约经真 PG+Redis 验通 |
| **AC-06** | **通过（二轮闭环）** | `retryable=false` 仅执行 1 次直入 DLQ、可重试错误退避耗尽精确入 DLQ 一次、重放先加后删、损坏 DLQ 载荷重放返回 `422 JOB_DLQ_REPLAY_FAILED` |
| **AC-07** | **通过（二轮闭环）** | 12 个 `/api/v1/admin/jobs/*` 端点真 PG+Redis 全通过，商家 Token 拦截、非法路径白名单返回 404、非法 `tenantId` 返回 422 |
| **AC-08** | 通过 | `pnpm build`、`pnpm typecheck`、`pnpm test`（16/16 Turbo）、`pnpm check:constraints`（SQL:11/TS:437/UI:218）全绿 |

### UI 门禁审查（`apps/web-admin`）
- 本次 `apps/web-admin` 仅做减法（删除 `AdminLifecycleJobsModal.tsx`、`AdminCreditCalibrationDrawer.tsx` 及 `TenantsPage.tsx`、`AdminBillingPage.tsx` 中的按钮与引用），未新增任何 UI 控件、颜色或文案；`pnpm check:constraints`（含 `ui-gate.mjs` 与 `check-ui-spec.mjs`）全绿。

---

## 3. 关键发现清单

| 编号 | 级别 | 是否阻断 | 证据位置 | 问题机制与业务影响 | 变更归因 | 最小有效修复与复验方式 |
|---|---|---|---|---|---|---|
| **P0-1** | **P0（阻断）** | **是** | [worker-app.ts:174](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L174)<br/>[order-settlement.ts:158](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/order/order-settlement.ts#L158) | `apps/job-worker` 装配 `orderTimeoutSweepJob` 时传入空的 `createOrderFulfillmentRegistry()`，未注册订阅/加油包履约处理器（`SUBSCRIPTION_NEW/RENEW/UPGRADE/DOWNGRADE`、`CREDIT_PACK_PURCHASE`）。当用户支付微信订单但回调丢失，由 `order.timeout-sweep` 执行超时查单补单时，`order-settlement.ts:158` 在 `try/catch` 之外调用 `fulfillmentRegistry.getRequired(...)` 抛出 `ORDER_FULFILLMENT_NOT_REGISTERED`，直接回滚整笔 `PAID` 事务并导致定时任务每分钟反复失败、用户付款后无法自动开通套餐/积分。 | 新增引入（拆分进程后未同步注册履约处理器） | 将 `subscription-fulfillment.service.ts`（仅依赖 `subStore`、`creditService`、`EntitlementSyncTxPort`、`logger`，零反向耦合）下沉至 `@lingshu/core-domains/subscription`，并在 `apps/job-worker/src/worker-app.ts` 中调用 `registerSubscriptionFulfillmentHandlers(orderFulfillmentRegistry, ...)` 注册 `onOrderPaid`。**复验**：在 `worker-app.pg-redis.integration.test.ts` 新增“过期未付但微信侧已付的订阅/加油包订单经 `order.timeout-sweep` 自动补单履约成功”真库用例。 |
| **P1-1** | **P1（重要）** | **是** | [jobs.ts:353](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/jobs.ts#L353)<br/>[worker-app.ts:83-86](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L83-L86) | `TriggerMaintenanceJobBodySchema` 对 `tenantId` 仅校验 `z.string().trim().min(8).max(64).optional()` 而非 `TenantIdSchema.optional()`；而 `worker-app.ts:84` 对不以 `tn_` 开头的字符串直接静默置为 `undefined`。当运维人员在手动触发积分对账/核销时输错 `tenantId`（如漏写 `tn_` 前缀），接口返回 `200` 且任务将**静默升级为全租户批量扫描**，违背操作意图。 | 新增引入 | 将 `TriggerMaintenanceJobBodySchema.tenantId` 改为 `TenantIdSchema.optional()`，在 HTTP 入口直接返回 `422 VALIDATION_FAILED`。**复验**：在 `admin-job.pg-redis.integration.test.ts` 增加非法 `tenantId` 触发返回 `422` 断言。 |
| **P1-2** | **P1（重要）** | 否（建议同批修复） | [queue-registry.ts:337-350](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/redis/src/bullmq/queue-registry.ts#L337-L350)<br/>[errors.ts:89](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/errors.ts#L89) | `replayDlqJob` 直接强转 `dlqJob.data as DlqJobPayload` 并访问 `originalEnvelope.tenantId`，未校验 `sourceJobName` 与 `originalEnvelope` 存在性；若死信载荷结构损坏，将抛出未捕获的 500 `TypeError`，且已声明的 `JOB_DLQ_REPLAY_FAILED` 错误码全仓未被使用。 | 新增引入 | 在 `replayDlqJob` 中前置校验 `payload?.sourceJobName` 及 `JobEnvelopeSchema.safeParse(payload?.originalEnvelope)`，不合法时抛出 `AppError.of({ code: 'JOB_DLQ_REPLAY_FAILED', httpStatus: 422, message: ... })`。**复验**：在 `bullmq.redis.integration.test.ts` 补一条损坏 DLQ 载荷重放返回 `JOB_DLQ_REPLAY_FAILED` 的用例。 |
| **P2-1** | **P2（建议）** | 否 | [env.ts:65-75](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/config/env.ts#L65-L75) | `apps/job-worker` 在 `WECHAT_PAY_MODE=prod` 时校验了 8 项必填非空，但未与 `apps/api/src/config/env.ts:100-132` 保持一致补齐 `WECHAT_PAY_API_V3_KEY` 严格 32 字节校验与回调 URL `https:` 协议校验。 | 新增引入 | 补齐 32 字节长度与 HTTPS URL 校验，保持双进程启动门禁一致。 |
| **P2-2** | **P2（建议）** | 否 | [billing-api.ts:59](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/api/billing-api.ts#L59)<br/>[subscription.ts:196](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/subscription.ts#L196) | 删除旧同步触发端点与弹窗后，遗留未被引用的 `RunLifecycleJobResultDto`、`AdminRunSubscriptionJobBodySchema` 及部分 `apps/api` 测试夹具中已无意义的 `ORDER_TIMEOUT_SWEEP_INTERVAL_MS` / `SUBSCRIPTION_LIFECYCLE_SWEEP_INTERVAL_MS` 传参（Zod 默认 strip，不报错但增加理解噪音）。 | 旧入口清理残余 | 顺手删除两处废弃类型/Schema，并清理测试夹具中的废弃环境变量键。 |

---

## 4. 待验证事项

- 首轮阻断与重要验证缺口已全部于第二轮复评闭环，当前无未关闭的合并前置条件。

---

## 5. 第二轮复评记录（2026-12-06）

- **复评结论**：**建议合并**（零残余 P0 / P1 / P2，AC-01 ~ AC-08 全部具备真实代码与真库测试闭环证据）。
- **逐项闭环核验**：
  - **P0-1（已闭环）**：`subscription-fulfillment.service.ts` 已下沉至 [packages/core-domains/src/subscription/subscription-fulfillment.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/subscription/subscription-fulfillment.service.ts)，[apps/job-worker/src/worker-app.ts:193](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.ts#L193) 与 [apps/api/src/app.ts:649](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L649) 均已注册全部 5 类订阅/加油包履约处理器；[worker-app.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/worker-app.pg-redis.integration.test.ts) 新增真 PG+Redis 用例 5/5 通过（验证过期已付订单经 `order.timeout-sweep` 自动结算 `PAID` + `SUCCEEDED` 并入账 500 积分）。
  - **P1-1（已闭环）**：[packages/shared/src/jobs.ts:353](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/jobs.ts#L353) 已改用 `TenantIdSchema.optional()`；[admin-job.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/job-control/admin-job.pg-redis.integration.test.ts) 新增非法 `tenantId` 返回 `422 VALIDATION_FAILED` 断言通过（3/3）。
  - **P1-2（已闭环）**：[packages/redis/src/bullmq/queue-registry.ts:346,369](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/redis/src/bullmq/queue-registry.ts#L346) 已补齐死信载荷完整性校验与入队异常包装，统一抛出 `JOB_DLQ_REPLAY_FAILED`；[bullmq.redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/redis/src/bullmq/bullmq.redis.integration.test.ts) 新增损坏 DLQ 载荷重放用例通过（10/10）。
  - **P2-1 & P2-2（已闭环）**：[apps/job-worker/src/config/env.ts:76](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/config/env.ts#L76) 已补齐 32 字节 `WECHAT_PAY_API_V3_KEY` 与 HTTPS URL 校验并通过单测；`RunLifecycleJobResultDto`、`AdminRunSubscriptionJobBodySchema` 与测试夹具废弃轮询 env 键全仓检索零残留。
- **全仓复验基线**：`pnpm build`、`pnpm typecheck`、`pnpm check:constraints`、`pnpm test`（16/16 Turbo）全绿，相关真库回归套件（`@lingshu/redis` 10/10、`@lingshu/job-worker` 5/5、`admin-job` 3/3、`credit` 4/4、`subscription` 10/10）全部实跑通过。
