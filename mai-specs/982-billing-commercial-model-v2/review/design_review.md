# 技术方案评审报告 — 982：商业模式 v2 底座重构与业务扩展点位预留

> Feature：982 | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) + [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 需求依据：[PRD.md](../spec/PRD.md) | 代码基线：`main @ 0b76c2c` | 评审日期：2026-12-06

## 总体结论：**通过（复评通过，DR-01 ~ DR-04 均已闭环，无剩余 P0 / P1 阻塞项）**

> **复评记录（2026-12-06）**：初评指出的 1 项 P0、2 项 P1 与 1 项 P2 均已在 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 中完整闭环，无新增阻断或过度设计风险，建议进入编码实现阶段。

### 总体评价与依据
- **架构方向与 MVP 边界正确**：方案严格遵循首期零历史兼容、995/994 平台底座业务无关、零 I/O 纯函数领域层与多租户显式 `tenantId` 铁律；无过度抽象或推测性扩展，减法检查到位（彻底删除 `subscription_addons`、Add-on 路由/退款阻断及 996 冻结死代码）。
- **核心创新点经真实代码核验成立**：
  - `subscription_credit_carryovers` 归属 984 并以 995 不可变 `EXPIRE` 流水 `sys:expire:{bucketId}` 为权威基数，可从根源免疫 995 惰性过期竞态，且防止宽限期跳过的桶在续费后被回溯误发；
  - 结转桶有效期取 `min(expiresAt + 30天, addCalendarMonths(expiresAt, 1)) - 1秒` 合理解决 2 月短月消耗顺位问题；
  - 在 `createPurchaseOrder` 调用 994 前显式拦截并发 `UNPAID` 首月特惠单，正确避开了 994 `exclusiveGroup` 静默关旧单的既有行为（已核实 `order.service.ts:301-335`）。
- **复评核验结果**：初评 4 项问题（`DR-01 ~ DR-04`）均已核对落盘完毕，详见下表“复评状态”列。

---

## 评审意见汇总表

| 编号 | 级别 | 问题摘要 | 证据定位 | 触发条件与实际影响 | 可执行修改动作 | 复评状态 |
|---|---|---|---|---|---|---|
| **DR-01** | **P0** | 迁移 `0011` 漏迁既有 `TRIAL_PACK_990` 与 `CREDIT_PACK_*` 行，而 985 Seed 遇已存在 `skuCode` 直接跳过 | [CODE_DESIGN.md §3.1](../design/CODE_DESIGN.md)、[catalog-pricing.seed.ts:30-35](../../../apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts#L30-L35) | 在含旧 985 数据的存量 PG 库执行 `0011` + Seed 后，`TRIAL_PACK_990` 仍保留旧 `payload.maxStores = 1`、旧名称 `新手体验版` 且缺 `freeStorageGb: 2`，导致存量库升级后新购体验包租户触发 AC-06 失败（第 2 家店即被拦截而非第 4 家） | 在 `0011_commercial_model_v2.sql` 中显式 `UPDATE catalog_skus` 同步 `TRIAL_PACK_990` 的 `display_name = '面试体验礼包'`、新软上限 `3/10/2/10`、`freeStorageGb: 2` 及 v2 字段，并同步更新 `CREDIT_PACK_*` 显示名与描述；部署/迁移步骤注明清理 Redis `ls:sys:catalog:*` 热缓存 | **已解决**（已核对 `TECH_DESIGN.md §2.1.1/§4`、`CODE_DESIGN.md §3.1` 与 `TECH_DESIGN.html`） |
| **DR-02** | **P1** | 提前续费（`isAdvanceRenewal = true`）与 `PLAN_UPGRADE` / `PLAN_RENEWAL` 退款回滚场景缺少 `current_period_paid_micros` 状态维护契约 | [TECH_DESIGN.md §2.1.2 B](../design/TECH_DESIGN.md)、[subscription-fulfillment.service.ts:479-515](../../../apps/api/src/modules/subscription/subscription-fulfillment.service.ts#L479-L515)、[subscription-refund.service.ts:363-411](../../../apps/api/src/modules/subscription/subscription-refund.service.ts#L363-L411) | 1）`LITE` 首月特惠 ¥99 租户若当月提前续费 1 月（¥199），总周期延至 60 天，若覆写或忽略 `current_period_paid_micros` 会导致后续升档残值算错；<br>2）提前续费低配（`PENDING_DOWNGRADE`）生效日切档时需同步切换实付基数；<br>3）升级/续费退款回滚时若不还原 `previousPeriodPaidMicros`，将残留脏实付基数 | 在方案 §2.3.2 补齐 `current_period_paid_micros` 全路径写规则：同档提前续费叠加 `+= planLine.payAmountMicros`；提前续费低配将新实付存入 `pending_plan_snapshot.pendingPeriodPaidMicros` 待 `runDowngradeSwitchJob` 写入；`upgradeContext.previousSnapshot` 与 `renewalContext` 新增 `previousPeriodPaidMicros` 供退款精准还原 | **已解决**（已核对 `TECH_DESIGN.md §2.3.2` 与 `TECH_DESIGN.html`） |
| **DR-03** | **P1** | 结转扫描缺少 `credit_buckets` 局部索引与时间下界窗口，且 995 `grantCredits` 内部硬编码 `new Date()` 影响 AC-05 模拟时间测试确定性 | [CODE_DESIGN.md §4.3](../design/CODE_DESIGN.md)、[credit.ts:91-97](../../../packages/db/src/schema/credit.ts#L91-L97)、[credit-inflow.service.ts:72](../../../apps/api/src/modules/credit/credit-inflow.service.ts#L72) | 1）`idx_credit_buckets_active_expires` 仅含 `WHERE status = 'ACTIVE'`，桶被 995 惰性过期改为 `EXPIRED` 后结转扫描退化为全表扫描历史所有月赠桶；<br>2）AC-05 推进模拟时间至 `T+31d` / `T+62d` 时，`grantCredits` 内部用系统墙钟 `new Date()` 计算 `lazyExpireBuckets` 与 Redis `signedNetAvailable`，会导致测试态余额与模拟时间不一致 | 1）`0011` 在 `credit_buckets` 新增通用业务无关局部索引 `idx_credit_buckets_source_expires (source_domain, source_type, expires_at) WHERE expires_at IS NOT NULL`，结转扫描加保护窗口 `expiredAfter = addDays(now, -35)`；<br>2）995 `GrantCreditsInput` 与 `expireTenantBuckets` 均支持可选 `now?: Date`（缺省取 `new Date()`） | **已解决**（已核对 `TECH_DESIGN.md §2.1.1/§2.3.4` 与 `CODE_DESIGN.md §3.1/§4.3`） |
| **DR-04** | **P2** | 首月特惠历史订单校验调用 `orderQueryPort.hasPaidOrder` 时未显式传 `fulfillmentStatuses: []` | [TECH_DESIGN.md §2.1.2 B](../design/TECH_DESIGN.md)、[order.repository.ts:305-313](../../../packages/db/src/repositories/order.repository.ts#L305-L313) | `orderRepository.hasPaidOrder` 当未传 `fulfillmentStatuses` 时默认追加 `fulfillment_status = 'SUCCEEDED'`；若租户历史首单处于 `MANUAL_RESOLVED` 或 `CONFLICT` 态，可能被 `hasPaidOrder` 漏判（虽有 `hasEverSubscribedFormal` 兜底，但两者口径不一致） | 在方案 §2.1.2 B 与实现中调用 `hasPaidOrder` 时显式传入 `fulfillmentStatuses: []`，与 `paymentStatuses: ['PAID', 'PARTIAL_REFUNDED', 'REFUNDED']` 构成一致口径 | **已解决**（已核对 `TECH_DESIGN.md §2.1.2 B/§2.3.2` 与 `CODE_DESIGN.md §5`） |

---

## 专项核查结论（减法与边界确认）

1. **必须补齐（本次阻塞项）**：`DR-01`（P0）、`DR-02`（P1）、`DR-03`（P1）。
2. **可顺手修正（低成本）**：`DR-04`（P2）。
3. **确认保留的设计（经减法推演不可删）**：
   - `subscription_credit_carryovers` 表：删去后无法防止 `GRACE_PERIOD` 跳过桶在续费后被回溯误发，必须保留。
   - `subscriptions.has_ever_subscribed_formal` 与 `current_period_paid_micros`：同时覆盖线上首月 ¥99、退款不恢复及线下 `MANUAL_ACTIVATE` 合同价，收益明确，必须保留。
   - `CODE_DESIGN.md §5` 三项待确认点：前两项（2 月短月有效期、结转表归属 984）确认合理；第 3 项（存量旧 SKU 迁移）需按 `DR-01` 补齐 `TRIAL_PACK_990` / `CREDIT_PACK_*` 更新后方算闭环。
4. **明确不纳入本次范围（避免范围膨胀）**：不提前实现通讯余额充值/扣费、不提前写 COS 每日容量扫描 Cron、不改版双端 UI（留给 983）。
5. **业务测试缺口核对**：主方案末尾列出的 3 项高风险测试场景准确覆盖了本方案核心风险，建议补充 **“存量旧 985/984 数据执行迁移 `0011` + Seed 后校验 `TRIAL_PACK_990` 软上限为 3”** 与 **“首月 ¥99 提前续费后再升档的实付残值验证”** 两个用例（可在实现阶段直接纳入 `subscription.pg-redis.integration.test.ts` 与迁移回归测试）。
