# 995 独立积分中心（Credit Center）技术方案评审报告

> Feature：995 | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 需求真源：[PRD.md](../spec/PRD.md) | 代码基线：`main@70db580` | 评审结论：**通过（2026-12-02 独立复评全部闭环，准予进入 T1 ~ T7 编码实施）**

[返回需求简报](../BRIEF.md) | [查看技术方案](../design/TECH_DESIGN.md) | [查看代码附录](../design/CODE_DESIGN.md)

---

## 0. 复评结论（2026-12-02）

**最终结论：通过（准予进入 T1 ~ T7 编码实施）。**

独立架构评审已复核修订后的 [PRD.md](../spec/PRD.md)、[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html)：

| 编号 | 复核状态 | 复核依据 |
| ---- | -------- | -------- |
| **P0-1** | **已闭环** | Redis Key 升级为 `{ avail, ver }` Hash，`LUA_SYNC_AVAILABLE`（`newVer < curVer` 忽略）与 `LUA_ADJUST_DELTA_IF_VERSION`（`curVer !== expectedVer` 跳过回补）根除乱序覆写致 6h 402 误拒与回补虚高。 |
| **P0-2** | **已闭环** | 新增 `LUA_SEED_IF_ABSENT`（`EXISTS == 1` 放弃写入），`backfillRedisIfMissing` 改调 `seedIfAbsent`，根除冷启动覆写并发新充值竞态。 |
| **P0-3** | **已闭环** | `PRD.md` FR-06、`TECH_DESIGN.md` D-04 与 `CODE_DESIGN.md` `planSourceRevoke` 三处对齐：返回 `nextRemainingPoints` 与 `nextStatus`，部分回收保持 `ACTIVE`、归零才置 `REVOKED`，会计恒等式 1 严格守恒。 |
| **P1-1** | **已闭环** | `applyCreditInflowInTx` 重放恢复 `bucketId` 与原记账快照；`revokeBySource` 0 点回收亦写 `REVOKE(0)` 流水保幂等。 |
| **P1-2** | **已闭环** | `commitHold` 重放校验 `actualPoints` 一致并返回 `allocations`；`planConsumptionRefund` 强制校验 `refundPoints > 0`。 |
| **P1-3** | **已闭环** | `idx_credit_alloc_tenant_ledger` 扩展为 `(tenant_id, ledger_id, id)` 保障确定性 `ORDER BY id ASC`；已补齐 `refundConsumption`/`revokeBySource`/`adjustCredits` 编排骨架并验算恒等式通过。 |
| **P1-4** | **已闭环** | 正向 `adjustCredits` 经 `applyCreditInflowInTx` 写入 `:repay (OVERDRAFT_REPAY)` + `:adjust (ADJUST)` 并同事务写 `audit_logs`。 |
| **P1-5** | **已闭环** | `HoldExpirySweepJob` 增加 `if (releasedSum === 0) return null;`；T2/§4 已覆盖 `tenant.repository.ts` 两处查询、`rls.integration.test.ts` 五表用例与 `0007_credit_center.sql` 注释避开英文 `REFERENCES`。 |
| **P2 减法** | **已闭环** | 已删除 `granted_total_points`、延后 `idx_credit_alloc_tenant_bucket`、移除 `revokeBySource` 可选 `bucketIds?`、活化 `credit_accounts.version`。 |

**编码期顺手落实的 2 项非阻断微调**：
1. `revokeBySource` 当 `plan.totalRevokePoints === 0 && expiredPoints === 0` 时返回 `syncPayload: null`，跳过以旧版本号刷 Redis；
2. `adjustCredits` 负向分支统一使用 `${idempotencyKey}:adjust`（或连查 `[idempotencyKey, ${idempotencyKey}:repay, ${idempotencyKey}:adjust]`），防范同键先正调后负调漏判 `409 BILLING_IDEMPOTENCY_CONFLICT`。

---

## 1. 首轮评审结论与依据（历史记录）

**结论：需要修改（存在 3 项 P0 阻断缺陷、5 项 P1 重要缺陷，暂不建议直接进入编码实现）。**

- **肯定点**：整体架构方向扎实——PG 五表复式账本作为唯一事实源、`credit_accounts(tenant_id)` 行锁单点串行化、Redis 去 `holdKey` 化、彻底业务无关的属性驱动模型、外部 `tx` + `afterCommit` 协作及三大守护自愈任务均契合 PRD 与项目硬约束。
- **阻断原因**：经并发竞态推演与财务边界算术核验，当前方案在 **Redis 并发覆写防误拒（P0-1）**、**冷启动回填竞态（P0-2）** 与 **来源部分回收恒等式完整性（P0-3）** 三处存在高代价生产级资损/可用性风险，必须在编码前修订方案与代码设计附录（P0-3 同时涉及 PRD FR-06 一句表述对齐）。

---

## 2. 关键发现清单（按优先级排序）

### 2.1 P0 阻断级发现（必须修复后复评）

#### P0-1：Redis `syncAvailable` 缺少单调版本守卫且与相对增量 `adjustDelta` 混用，导致并发逆序覆写与长达 6 小时的 402 误拒
- **证据**：
  - [CODE_DESIGN.md §2](../design/CODE_DESIGN.md#2-redis-lua-热闸门与冷启动自愈)（`CreditGatePort.syncAvailable` 无版本号）、[§4](../design/CODE_DESIGN.md#4-creditservice-核心事务编排)（`grantCredits`/`holdCredits`/`commitHold` 提交后直接 `syncAvailable`，`holdCredits` 失败与幂等重放调用 `adjustDelta(+estimatedPoints)`）；
  - [TECH_DESIGN.md §2.2](../design/TECH_DESIGN.md#22-配置变更)（`CREDIT_REDIS_AVAIL_TTL_SECONDS` 默认 `21600` = 6 小时）。
- **触发条件与影响**：
  1. **逆序覆写致长期 402 误拒**：T1（`commitHold(-100)`，提交后 `signedNet = 0`）先提交 PG 但晚 5ms 到达 Redis；T2（`grantCredits(+500)`，提交后 `signedNet = 500`）后提交 PG 并先写 Redis `500`；随后 T1 迟到执行 `syncAvailable(0)` 将刚充值的 `500` 覆写为 `0`。因 `holdCredits` 在 Redis 判 `INSUFFICIENT` 时直接抛 `402` 不回源 PG，该租户长达 6 小时（至下次对账）全部请求被误拒。
  2. **绝对快照与相对回补混用致虚高**：T1 `holdCredits` 预扣 Redis `-100` → 进入 PG 前 T2 提交 PG 并 `syncAvailable` 覆写 Redis（不含 T1 预扣）→ T1 进 PG 校验失败或命中幂等重放执行 `adjustDelta(+100)`，将 Redis 凭空抬高 100 点。
- **可执行修复动作**：
  - 复用已有的 `credit_accounts.version`（当前为只写不读的闲置字段），将 Redis Key `ls:{tenantId}:credit:avail` 存为 Hash `{ avail, ver }`（或 `"avail:ver"` 由 Lua 解析）：
    1. `syncAvailable(tenantId, signedNet, version, ttl)` 在 Lua 内严格校验 `newVer >= curVer` 才覆写（`newVer < curVer` 静默忽略），彻底消灭乱序覆写；
    2. `holdCredits` 在 `tryHold` 时返回读取到的 `gateVer`，PG 提交成功后调用 `syncAvailable(tenantId, signedNetAfter, nextVersion, ttl)` 对齐；PG 校验失败或幂等重放回补时，通过 Lua 校验 `curVer == gateVer` 才执行 `+estimatedPoints`（若期间 `ver` 已推进说明已有绝对快照覆写，直接跳过盲目回补）。

#### P0-2：冷启动双检锁 `backfillRedisIfMissing` 无锁快照读 PG 后无条件 `SET`，存在旧值覆写新入账竞态
- **证据**：[CODE_DESIGN.md §4](../design/CODE_DESIGN.md#4-creditservice-核心事务编排) `backfillRedisIfMissing`。
- **触发条件与影响**：
  - `backfillRedisIfMissing` 在分布式锁内对 PG 执行普通快照读得到 `signedNet = 100`；在其执行 `syncAvailable(100)` 之前，并发的 `grantCredits(+500)`（不抢 `credit:backfill` 锁）提交 PG 并写入 Redis `600`；随后回填协程执行无条件 `SET 100`，抹掉刚充值的 500 点。
- **可执行修复动作**：
  - 为冷启动回填提供专用 `seedIfAbsent(tenantId, signedNet, version, ttl)`，Lua 内严格判断 `EXISTS availKey == 0` 才写入 `{ avail: signedNet, ver: version }` 并设 TTL；若 Key 已存在则放弃回填并返回当前值。

#### P0-3：`revokeBySource`（`REVOKE_REMAINING` 模式）部分回收桶时未保留剩余余额，直接置 `REVOKED` 归零会破坏会计恒等式并制造虚假透支
- **证据**：
  - [PRD.md FR-06](../spec/PRD.md#L121)：“将目标桶置 `REVOKED` 并归零剩余点数、扣减 `totalRemainingPoints`、写 `credit_ledger(REVOKE)`”；
  - [CODE_DESIGN.md §3](../design/CODE_DESIGN.md#3-纯领域核心规则buckets) `planSourceRevoke`：`take = Math.min(b.remainingPoints, budget)` 在存在在途 `heldPoints` 时允许 `take < b.remainingPoints`，但返回值仅含 `{ bucketId, revokePoints, unitValueMicros }`，缺失 `nextRemainingPoints` 与 `nextStatus`。
- **触发条件与影响**：
  - 租户有 1 个桶余 1,000 点、在途 `HELD` 600 点（`signedNetAvailable = 400`）。调用 `revokeBySource(mode='REVOKE_REMAINING')` 仅可安全回收 `take = 400`；若按当前文档把该桶直接置 `REVOKED` 并归零剩余点数（清掉 1,000），而 `totalRemainingPoints` 与 `REVOKE` 流水只扣 400，则会计恒等式 1 立刻破裂（差 600 点），且后续 600 点在途 Hold 结算时无桶可扣被错误记入 600 点透支负债。
- **可执行修复动作**：
  - `planSourceRevoke` 返回项补齐 `nextRemainingPoints: b.remainingPoints - take` 与 `nextStatus: b.remainingPoints - take === 0 ? 'REVOKED' : 'ACTIVE'`；仅当全额回收该桶剩余额时置 `REVOKED`，部分回收时保持 `ACTIVE` 并仅扣减 `remainingPoints`。同步微调 [PRD.md FR-06](../spec/PRD.md#L121) 表述（需用户/负责人确认）。

---

### 2.2 P1 重要发现（须在实现前修正或明确）

#### P1-1：`grantCredits` 幂等重放漏返回 `bucketId` 且返回值污染；`revokeBySource` 0 点回收缺少幂等留痕
- **证据**：[CODE_DESIGN.md §4](../design/CODE_DESIGN.md#4-creditservice-核心事务编排) `grantCredits` 重放分支。
- **影响**：重放时 `bucketId` 丢失（影响上游 `994` 履约重试获取桶 ID）且返回的是账户最新快照而非原入账快照；当某 `sourceRefId` 全部用于还债无桶或已耗尽，调用 `revokeBySource(REVOKE_REMAINING)` 得 `totalRevokePoints === 0` 时若不写流水，二次重放（含参数冲突）将失去幂等检测能力。
- **修复动作**：`grantCredits` 重放从 `grantRow.meta.bucketId` 恢复 `bucketId`，并取 `grantRow ?? repayRow` 的原 `balanceAfterPoints`/`overdraftAfterPoints`；`revokeBySource` 即使 `totalRevokePoints === 0` 也写入 1 条 `deltaPoints = 0` 的 `REVOKE` 流水记录 `idempotencyKey` 与 `requestFingerprint`。

#### P1-2：`commitHold` 重放未校验 `actualPoints` 冲突且漏返回 `allocations`；`actualPoints === 0` 需防空回冲
- **证据**：[CODE_DESIGN.md §4](../design/CODE_DESIGN.md#4-creditservice-核心事务编排) `commitHold` 重放分支。
- **影响**：已 `COMMITTED` 的 Hold 传入不同 `actualPoints` 重放时未抛 `409 BILLING_IDEMPOTENCY_CONFLICT` 且丢失 `allocations`；对 `actualPoints === 0` 的 `CONSUME` 流水发起不传 `refundPoints` 的 `refundConsumption` 会算出 0 点空回冲。
- **修复动作**：`commitHold` 重放校验 `hold.actualPoints === input.actualPoints` 并补查 `allocations`；`refundConsumption` 强制校验 `effectiveRefundPoints > 0`，否则抛 `409 CREDIT_REFUND_EXCEEDS_CONSUMED`。

#### P1-3：`planConsumptionRefund` 连续部分回冲依赖分摊行确定性排序；`CODE_DESIGN.md` 省略了 3 个核心写编排
- **证据**：[CODE_DESIGN.md §3](../design/CODE_DESIGN.md#3-纯领域核心规则buckets) `planConsumptionRefund` 与 [§4](../design/CODE_DESIGN.md#4-creditservice-核心事务编排) 末尾省略注释。
- **影响**：`credit_ledger_allocations` 批量插入同一毫秒 `created_at` 相同，若查询未显式 `ORDER BY id ASC`，多次部分回冲按 `skip = alreadyRefundedPoints` 切片会因顺序飘移重复退回同一原桶；同时 `refundConsumption`（原桶恢复 + 补偿桶 + 冲减透支三路合写）、`revokeBySource`、`adjustCredits` 缺少供评审代码骨架。
- **修复动作**：在 `CreditStorePort.listAllocationsByLedgerId` 强制 `ORDER BY id ASC`，并在 `CODE_DESIGN.md` 补齐上述 3 个核心编排骨架（明确 `REFUND` 流水 `deltaPoints = +(R + C + O)`、`overdraftDelta = -O` 及 `DEPLETED → ACTIVE` 恢复）。

#### P1-4：正向 `adjustCredits` 若直接复用 `grantCredits` 会导致流水 `entryType` 误记为 `GRANT`
- **证据**：[PRD.md FR-09](../spec/PRD.md#L124) / [BR-05](../spec/PRD.md#L150) 与 [TECH_DESIGN.md §2.1.3](../design/TECH_DESIGN.md#213-接口设计)。
- **影响**：财务按 `entryType = 'ADJUST'` 汇总平台人工调账时将遗漏所有正向调账。
- **修复动作**：抽离内部入账函数 `applyCreditInflowInTx`，正向调账使用派生键 `${key}:repay`（`OVERDRAFT_REPAY`）与 `${key}:adjust`（`ADJUST`），同事务写 `audit_logs`。

#### P1-5：代码库实测兼容与 L3 门禁细节补齐
- **证据**：
  1. [CODE_DESIGN.md §5](../design/CODE_DESIGN.md#5-三大后台守护任务) `HoldExpirySweepJob`：当 `releasedSum === 0`（已被并发 `commitHold` 消费）时仍无条件调 `syncAvailable`，应改为 `if (releasedSum > 0)` 才刷新 Redis（且带版本号）。
  2. [tenant.repository.ts](file:///d:/dev/lingshu-ai/packages/db/src/repositories/tenant.repository.ts#L128-L150) 与 [L197-L204](file:///d:/dev/lingshu-ai/packages/db/src/repositories/tenant.repository.ts#L197-L204)：`getLedgerBalances` 与 `listTenantStats` 两处均需切换新 `creditBuckets` 并补加 `status = 'ACTIVE' AND (expires_at IS NULL OR expires_at > NOW())` 条件。
  3. [check-constraints.mjs](file:///d:/dev/lingshu-ai/scripts/check-constraints.mjs#L42-L62)：L42 正则 `/\bREFERENCES\s+[a-zA-Z_"]/i` 会扫描 `COMMENT ON COLUMN` 内部文案，编写 `0007_credit_center.sql` 时严禁在中文注释内混入英文 `REFERENCES xxx`，且 5 张表所有列须逐一匹配 `COMMENT ON COLUMN`。
  4. [rls.integration.test.ts](file:///d:/dev/lingshu-ai/packages/db/src/rls.integration.test.ts)：T2 需补充 5 张积分表的跨租户 `SELECT/UPDATE/DELETE/INSERT` 拦截用例（已核实 `migrate.ts` 具备 `_schema_migrations` 防重放，因此 `0007` 的 `DROP TABLE IF EXISTS` 安全）。

---

### 2.3 P2 MVP 减法与可维护性建议

| 建议项 | 当前状态 | 建议动作与收益 | 是否影响已确认需求 |
| ------ | -------- | -------------- | ------------------ |
| **删除 `credit_buckets.granted_total_points`** | `planSourceRevoke` 实际按 `Σbuckets.total_points + ΣOVERDRAFT_REPAY` 计算，且全额还债无桶时该列不存在 | 直接删除该冗余列，减少 Schema 维护与数据不一致风险 | 需同步微调 PRD FR-02 描述 |
| **活化 `credit_accounts.version`** | 当前仅自增零读取 | 配合 **P0-1** 作为 Redis `syncAvailable` 单调版本戳，零新增列即根治乱序覆写 | 否（纯收益） |
| **延后索引 `idx_credit_alloc_tenant_bucket`** | 当前无按单桶反查分摊流水的查询路径 | 延后至出现按桶明细追溯需求时再建，降低高频分摊表写入放大 | 否 |
| **审视 `revokeBySource` 可选参数 `bucketIds?`** | 若传入同源子集桶，与批次级 `repaidOverdraftPoints` 语义存在歧义 | 若 MVP 无按单桶部分回收场景建议移除或限定仅 `REVOKE_REMAINING` 可用 | 涉及 PRD FR-06，交负责人选择 |

---

## 3. 范围处置建议清单

- **本次必须补齐**：P0-1（Redis `{ avail, ver }` 版本守卫与条件回补）、P0-2（`seedIfAbsent` 冷启动回填）、P0-3（`REVOKE_REMAINING` 部分回收保留 `ACTIVE` 与 `nextRemainingPoints`）、P1-1 ~ P1-5。
- **建议删减/延后**：删除 `credit_buckets.granted_total_points`、延后 `idx_credit_alloc_tenant_bucket`。
- **保持现状**：PG 五表核心结构、`credit_accounts(tenant_id)` 行锁锚点、外部 `tx` + `afterCommit` 协议、三大后台守护任务架构与三域 API 物理隔离。

---

## 4. 测试缺口与待验证项

- **需在 T7 集成测试中必补的红队用例**：
  1. **乱序 `syncAvailable` 测试**：模拟旧版本快照晚于新版本写入 Redis，验证旧版本被 Lua 忽略且不触发 402 误拒；
  2. **冷启动回填并发 `grantCredits` 竞态测试**：验证 `seedIfAbsent` 不会覆盖并发刚写入的充值余额；
  3. **`REVOKE_REMAINING` 受在途 `HELD` 约束的部分回收测试**：验证桶保持 `ACTIVE`、剩余点数准确且三项会计恒等式成立；
  4. **连续两次部分 `refundConsumption` 确定性测试**与 **`actualPoints === 0` 结算/回冲边界测试**。
- 业务测试计划缺口：当前 `995` 尚未建立独立 `TEST_PLAN.md`；鉴于本模块为纯后端底层底座且 T7 已覆盖全部 AC-01 ~ AC-07 与上述红队用例，可由负责人决定是否在编码前另行创建业务测试计划。
