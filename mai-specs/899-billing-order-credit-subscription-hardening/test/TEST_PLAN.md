# 业务测试计划：Feature 899 订单、支付、积分、订阅与定价全局缺陷修复与架构治理

[返回需求简报](../BRIEF.md)

## 范围与依据

- **需求来源**：[PRD](../spec/PRD.md)（AC-01 ~ AC-04）、[TECH_DESIGN](../design/TECH_DESIGN.md)（T1 ~ T6）
- **保留不变量**：积分三项会计恒等式、双付独立退款隔离、历史订单兼容、`pnpm check:constraints` 全绿、本地共享 PG 16 + Redis 7 测试数据零残留。

## 已有测试覆盖

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| 订单与支付主干 | `apps/api/src/modules/order/order-center.integration.test.ts` | 建单、支付回调、退款基础主干 | `CLOSED` 恢复、404 查退收敛、`compensatedPaid` 中止、改价失败不毁码 |
| 订阅与退款主干 | `packages/billing/src/domain/*.test.ts`、`apps/api/src/modules/subscription/*.pg-redis.integration.test.ts` | 基础算价、预约退款、双付退款、结转游标 | 年付首月用光积分退剩余 11 月、跨断档重排、同键重试不自毁、父支付敞口、>36 条排期、UTC+8 月末边界 |
| 积分与 Redis Lua | `packages/billing/src/credit-gate.pg-redis.integration.test.ts`、`apps/api/src/modules/credit/*.pg-redis.integration.test.ts` | 预冻结、提交、回冲、日对账游标 | 0 点释放解冻、迟到回执落库累计、退款暂停解除不误拒 402、过期桶 `consumedPoints` |

## 待验业务用例

### TC-01：微信退款 `CLOSED` 与 404 无单收敛恢复
- **关联需求**：AC-01（B-01, B-02）
- **操作步骤**：对订阅订单发起常规退款（服务段进入 `PAUSED`），分别模拟微信回调 `CLOSED` 及渠道拒单后调用 `syncRefundStatus` 收到 404。
- **预期结果**：退款单收敛终态，`onOrderRefundFailed` 被触发，订阅服务段解除 `PAUSED` 并恢复可用，可退额度释放。

### TC-02：互斥建单 `compensatedPaid` 中止与改价校验前置
- **关联需求**：AC-01（B-03, B-13）
- **操作步骤**：① 互斥组旧单在渠道已付时发起新下单；② 对有效 `UNPAID` + `PENDING` 微信单调用 `adjustOrderPrice` 传入超原价金额；③ `initiatePayment` 失败置 `FAILED` 后同 `idempotencyKey` 重试。
- **预期结果**：① 返回 `409 ORDER_ALREADY_PAID` 且不建新单；② 返回 400 且原微信 `PENDING` 单保持有效；③ 不返回 `200 + payParams: {}`。

### TC-03：预约退款同键重试不自毁与升档父支付敞口分摊
- **关联需求**：AC-02（B-04, B-05）
- **操作步骤**：① 同一 `idempotencyKey` 连续两次调用 `createScheduledRefundPlan`；② 父订单已部分退款后升档，再对升档段发起预约退款试算/分摊。
- **预期结果**：① 第二次返回原 `SCHEDULED` 计划且不取消；② 父支付已退额准确扣除，不超额分摊、不丢失 `oldResidualMicros`。

### TC-04：年付首月用完积分退剩 11 月、跨断档重排与 >36 条排期取消
- **关联需求**：AC-02（B-06, B-07, B-08, B-14）
- **操作步骤**：① 年付首月用光当月积分后调用标准退订试算；② 存在历史 `COMPLETED`/`REVOKED` 段时撤销当前段；③ 累计 >36 条历史排期后撤销新订单；④ 月末 `2026-03-30T17:00:00Z` 计算自然月边界。
- **预期结果**：① 返回剩余 11 个月精确可退金额；② 历史段不被篡改、未来段不倒退；③ 所有待发 `PENDING` 排期全部 `CANCELLED`；④ `addCalendarMonths` 与 `serviceMonthBoundary` 结果完全一致。

### TC-05：积分 0 点释放、迟到回执与退款暂停解除一致性
- **关联需求**：AC-03（B-10, B-11, B-12）
- **操作步骤**：① `bindModelDispatch` 后执行 0 点 `settleCommit`；② `RELEASED` 冻结单收到两条迟到回执；③ 退款暂停桶解除后立即 `holdCredits`；④ 桶过期核销后调用 `getSourceBatchUsage`。
- **预期结果**：① 冻结单真实转为 `RELEASED`；② 两条 `lateEvidence` 均落库可查；③ 不被 Redis 误拒 402；④ 过期未用积分不计入 `consumedPoints`。

### TC-06：后台任务游标防饥饿、0075 索引与静态约束全绿
- **关联需求**：AC-04（T4–T6）
- **操作步骤**：运行 `0075` 迁移、执行批处理毒丸/分页验证、执行 `pnpm check:constraints` 与受影响包构建及全量真机集成测试。
- **预期结果**：毒丸不阻塞后续正常租户、索引生效、`pnpm check:constraints` 与全部测试全绿、测试数据零残留。

## 执行结果

- **执行时间**：2026-12-31 · **环境**：Windows + Node 24 + 本地真实 PostgreSQL 16 (`localhost:5432/lingshu_ai`) + Redis 7 (`localhost:6379/0`)

| 用例 / 已有测试引用 | 结果 | 实际观察与证据 |
|---|---|---|
| `0075_billing_order_credit_indexes.sql` | 通过 | `node --env-file=.env packages/db/dist/migrate.js` 执行成功，3 个逻辑外键索引落库 |
| `@lingshu/billing` 899 回归与真机测试（5 文件） | 通过 | 22/22 通过（含跨断档/历史段重排、多跳结转闭包、UTC+8 月末对齐、`credit-gate` 真机测试） |
| `apps/api` 7 套核心真机 PG+Redis 集成测试 | 通过 | 35/35 通过（订单并发/双付/SAVEPOINT、积分全链路+对账自愈、订阅生命周期、预约退款、积分回收、升档双付、目录定价） |
| `@lingshu/core-domains` 缓存与透支真机测试 | 通过 | 3/3 通过 |
| `pnpm check:constraints` + 6 包构建 | 通过 | 30/30 约束测试全绿、6 个工作区包 TypeScript 编译零错误 |
