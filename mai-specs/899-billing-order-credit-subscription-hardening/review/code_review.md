# Feature 899 代码评审记录

- **评审结论**：初评 `APPROVE_WITH_MINOR`（0 P0 / 3 P1 / 3 P2）→ 已全部修复闭环 → **最终结论：`APPROVE`（0 P0 / 0 P1）**
- **评审时间**：2026-12-31

## 评审发现与闭环

| 级别 | 编号 | 发现 | 闭环状态 |
|---|---|---|---|
| **P0** | — | 无（`design_review.md` 4 项 P0/P1 修正 D1/D3/D4/D6 全部 100% 准确落地） | 通过 |
| **P1** | P1-1 | `credit-admin.service.ts` 负向调账回写 Redis 仍用 `spendableBuckets` 净额，未对齐 D6 全量 `activeBuckets` 口径 | **已修复**：改用 `fullSignedNetBefore - deductAbs` 回写 Redis |
| **P1** | P1-2 | `metering.service.ts:settleAggregatedCommit` 0 点释放缺少 `modelDispatch` 凭据补写与 `rel.status === 'HELD'` 拦截 | **已修复**：与 `settleCommit` 补齐同等防护 |
| **P1** | P1-3 | 订阅侧月赠定时任务仍为单页固定 `LIMIT` | **已修复**：`subscription-monthly-grant.job.ts` 已落地有界多页排空 + 本轮 `attemptedTenants` 跳过 |
| **P2** | P2-2 | `syncRefundStatus` 命中锁内二次防线未改态时不应返 `synced: true` | **已修复**：改为 `synced: settled.refund.status !== 'PENDING'` |
| **P2** | P2-3 | `subscription-segment-sync.ts` 残留 `void MICROS_PER_FEN;`、`wechat-pay.adapter.ts:createRefund` 未用 `parseSafeDate` | **已修复** |

## 最终验证证据

- `pnpm check:constraints`：通过（30/30 约束单测 + UI 规范全绿，SQL: 76）
- 构建：`@lingshu/shared`、`@lingshu/billing`、`@lingshu/db`、`@lingshu/core-domains`、`@lingshu/api`、`@lingshu/job-worker` 6 包构建全部通过
- 迁移：`0075_billing_order_credit_indexes.sql` 已成功执行于本地 PG 16
- 单元与真机 PG 16 + Redis 7 集成测试：
  - `@lingshu/billing`（含 899 回归单测 + `credit-gate.pg-redis.integration.test.ts`）：22/22 通过
  - `@lingshu/api` 7 套核心真机集成测试（订单、积分、订阅、预约退款、积分回收、升档双付、目录定价）：35/35 通过
  - `@lingshu/core-domains`（缓存与透支上限真机测试）：3/3 通过
  - 测试数据零残留
