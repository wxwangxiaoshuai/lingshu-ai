# Feature 899 技术方案架构评审记录

- **评审结论**：初评 `REQUEST_CHANGES`（2 P0 + 2 P1）→ 已全部合入 [TECH_DESIGN.md](../design/TECH_DESIGN.md) → **放行实施（`APPROVE`）**
- **评审时间**：2026-12-31

## 评审发现与闭环

| 优先级 | 编号 | 评审发现 | 闭环修订 |
|---|---|---|---|
| **P0** | D1 | `syncRefundStatus` 无锁查退若直接将 404 映射为 `FAILED`，与并发 `createRefund` 存在双边资损竞态 | `WechatPayAdapter.queryRefund` 仅在 `status === 404 && code === 'RESOURCE_NOT_EXISTS'` 返回 `NOT_FOUND`；`syncRefundStatus` 增加 `providerRefundId === null && age >= 60_000ms` 保护窗口；`settleRefundResultLocked` 锁内重读若 `providerRefundId !== null` 拒绝按无单收敛 |
| **P0** | D4 | `serviceMonthBoundary` 已对 `addCalendarMonths` 做 `±8h` 偏移，若仅改 `addCalendarMonths` 为 UTC+8 会叠加为 UTC+16 | 同步将 `serviceMonthBoundary(anchor, index)` 简化为直接调用 `addCalendarMonths(anchor, index)`，彻底消除重复偏移 |
| **P1** | D3 | 解除 984 `basePreview.allowed` 后，`SAME_CYCLE` 分支缺少 `effectiveLineItemIds.length > 0` 保护 | 明确条件为 `refundMode === 'STANDARD_REVOKE' && basePreview.effectiveLineItemIds.length > 0 && order.payableAmountMicros > order.refundedAmountMicros` |
| **P1** | D6 | `LUA_SYNC_AVAILABLE` 改严格 `newVer > curVer` 时若 `reconcileAccount` 不递增版本会导致纠偏失效 | 明确 `LUA_SYNC_AVAILABLE` 改 `newVer <= curVer return 0` 且 `reconcileAccount` 在检测到漂移且 `expiredBucketsCleaned === 0` 时递增 `account.version`；`holdCredits` 写 Redis 使用全量 `activeBuckets` 净额 |
| **通过** | D5 | 削减 PG 事务行锁内多余 `lease.checkpoint('remote')` 符合 L1 门禁（保留外调前与提交前关键点） | 按设计实施 |
