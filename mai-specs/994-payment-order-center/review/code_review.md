# 代码评审报告：994 独立支付与订单中心模块

> Feature：994 | 有效需求来源：[PRD.md](../spec/PRD.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 比较基线：`HEAD=e15cccd` + 当前工作区未提交变更 | 评审日期：2026-12-02

[返回需求简报](../BRIEF.md) | [查看产品需求规格（PRD）](../spec/PRD.md) | [查看技术方案](../design/TECH_DESIGN.md) | [查看业务测试计划](../test/TEST_PLAN.md)

---

## 1. 总体结论

**二轮复评结论（2026-12-02）：建议合并（Approved）**

- 首轮代码评审识别的全部 **1 项 P0（P0-1）、4 项 P1（P1-1 ~ P1-4）与 3 项 P2 建议（P2-1 ~ P2-3）** 均已精准修复并经独立复核闭环，无遗漏、无新引入风险。
- 全仓门禁（`pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints`）及本地 PG16（`lingshu_app` 非超管 `NOBYPASSRLS`）+ Redis 7 真库集成测试 **0 跳过全绿**，`leftover_994_orders = 0`，满足生产交付质量标准。

---

## 2. 范围与证据

- **比较基线**：`HEAD = e15cccd`（`main`）+ 当前工作区修复后全部源码、SQL 迁移与测试文件。
- **二轮修复后已执行验证证据**：
  - `pnpm build`（退出码 `0`，8/8 packages 构建通过）
  - `pnpm typecheck`（退出码 `0`，8/8 packages 零类型错误）
  - `pnpm test`（退出码 `0`，全仓 8 个包 **0 跳过全部通过**：`@lingshu/shared` 8/8、`@lingshu/db` 7/7 含 `lingshu_app` 真库三表 `FORCE RLS`、`@lingshu/redis` 4/4、`@lingshu/billing` 8/8、`@lingshu/ui` 6/6、`@lingshu/web-admin` 8/8、`@lingshu/web-merchant` 12/12、`@lingshu/api` 28/28 含 PG16 + Redis 7 10 并发回调、真并发双付、PG `SAVEPOINT` 回滚、Redis 5 秒节流、5 并发退款回调与全部 P0/P1 回归单测）
  - `pnpm check:constraints`（退出码 `0`，`SQL: 6, TS: 150, UI: 64` 零违规）
  - 真库清理核验：`SELECT count(*) AS leftover_994_orders FROM orders WHERE biz_domain = 'pg_int'` 返回 `0`

---

## 3. 关键发现清单（已全部闭环）

### [P0-1 · 阻断 · 资金安全] 支付回调与统一结算核心未校验 `result.tradeState === 'PAID'` — ✅ 已解决

- **复核依据**：[order-settlement.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/order/order-settlement.ts#L43-L50) 入口硬断言 `params.result.tradeState !== 'PAID'`；[order.service.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/order/order.service.ts#L482-L489) `handlePayCallback` 对非 `PAID` 状态记日志忽略返回；[order-center.test.ts](file:///d:/dev/lingshu-ai/apps/api/src/order-center.test.ts#L1282-L1311) 覆盖 `CLOSED`/`FAILED`/`PENDING` 回归测试通过。

### [P1-1 · 阻断生产上线] 微信支付 v3 `prod` 预下单 `time_expire` 格式含毫秒 — ✅ 已解决

- **复核依据**：[wechat-pay.adapter.ts](file:///d:/dev/lingshu-ai/apps/api/src/infra/payment/wechat-pay.adapter.ts#L79-L85) 新增 `formatWechatRfc3339` 输出无毫秒 `YYYY-MM-DDTHH:mm:ss+08:00` 并接入 `createPrepay`（L652），已通过 [order-center.test.ts](file:///d:/dev/lingshu-ai/apps/api/src/order-center.test.ts#L1379-L1428) `prod` `fetch` stub 实测验证。

### [P1-2 · 重要 · 资金安全] 管理端常规退款未校验显式指定的 `paymentTransactionId` 状态 — ✅ 已解决

- **复核依据**：[refund.service.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/order/refund.service.ts#L289-L296) 常规退款分支强校验 `targetTx.status === 'SUCCEEDED' && targetTx.id === order.paidTxId`；[order-center.test.ts](file:///d:/dev/lingshu-ai/apps/api/src/order-center.test.ts#L1313-L1341) 回归验证对历史 `CLOSED` 交易发起退款返回 `400 REFUND_NOT_ALLOWED`。

### [P1-3 · 重要 · 网关韧性] 微信 `prod` 适配器 `429/408` 可重试性与回调解密/JSON 异常分类 — ✅ 已解决

- **复核依据**：[wechat-pay.adapter.ts](file:///d:/dev/lingshu-ai/apps/api/src/infra/payment/wechat-pay.adapter.ts#L87-L89) 新增 `isRetryableWechatHttpStatus`（覆盖 `429`/`408`/`>=500`）并接入全部 4 个请求出口；`decryptWechatAesGcm` 与 `verifyAndDecryptCallback` 捕获解密/解析异常统一抛出 `AppError(400, 'PAYMENT_SIGNATURE_INVALID')`；[order-center.test.ts](file:///d:/dev/lingshu-ai/apps/api/src/order-center.test.ts#L1380-L1424) 回归测试通过。

### [P1-4 · 重要 · 幂等与金额校验] 退款结算实退金额校验与无 `exclusiveGroup` 并发幂等建单 — ✅ 已解决

- **复核依据**：[refund.service.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/order/refund.service.ts#L82-L103) 在 `SUCCEEDED` 分支强校验 `refundAmountMicros === refund.amountMicros`；[order.service.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/order/order.service.ts#L371-L387) 无 `exclusiveGroup` 时按 `order:idem:${input.idempotencyKey}` 加锁；[order-center.test.ts](file:///d:/dev/lingshu-ai/apps/api/src/order-center.test.ts#L1343-L1376) 回归测试通过。

### [P2-1 ~ P2-3 · 非阻断建议] — ✅ 已全部闭环

- **P2-1**：[order-center.integration.test.ts](file:///d:/dev/lingshu-ai/apps/api/src/order-center.integration.test.ts#L82-L99) 改为同一 `pg` 连接事务内 `set_config('app.is_platform_admin', 'true', true)` 执行清理，已实测核验 `leftover_994_orders = 0`。
- **P2-2**：[admin-order.routes.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/order/admin-order.routes.ts#L31-L35)、[order.repository.ts](file:///d:/dev/lingshu-ai/packages/db/src/repositories/order.repository.ts#L230-L238) 与 [order.in-memory.store.ts](file:///d:/dev/lingshu-ai/apps/api/src/modules/order/order.in-memory.store.ts#L177-L186) 均完整支持 `hasDuplicatePaid=false`。
- **P2-3**：已补齐微信 `prod` 适配器 `fetch` stub 单测及 PG16 + Redis 7 真环境 5 秒节流与 5 并发退款回调断言。

---

## 4. 待验证事项

- [x] 修复 **P0-1**、**P1-1 ~ P1-4** 及 **P2-1 ~ P2-3** 并补齐回归测试；
- [x] 全仓门禁 `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints`（含 PG16 `lingshu_app` + Redis 7 真库集成测试 0 跳过、0 残留）全绿；
- [x] 二轮代码复评通过（Approved），无剩余合并阻断项。
