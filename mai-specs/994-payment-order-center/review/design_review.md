# 设计评审报告：994 独立支付与订单中心模块

> Feature：994 | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) & [CODE_DESIGN.md](../design/CODE_DESIGN.md) | 需求依据：[PRD.md](../spec/PRD.md) | 代码基线：`main@e15cccd` | 评审日期：2026-12-02

[返回需求简报](../BRIEF.md) | [查看技术方案](../design/TECH_DESIGN.md) | [查看代码设计附录](../design/CODE_DESIGN.md)

---

## 1. 总体结论

**最终复评结论（2026-12-02 三轮终审）：通过（0 项 P0 阻断、0 项未决条件，全部 8 项审查发现已闭环）**

- 首轮 7 项发现（P0-1、P0-2、P1-1 ~ P1-3、P2-1 ~ P2-2）及二轮新增条件（P1-4）均已在 [TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 中完整闭环，方案达到可直接进入编码实现的就绪标准。

---

## 2. 关键发现清单（含历史记录与复核依据）

### [P1-4] `RefundService.createRefund` 同步终态分支非可重入锁重入风险 — ✅ 已解决

- **复核依据**：已在 [TECH_DESIGN.md §2.1.2 核心时序三 & §2.3.3](../design/TECH_DESIGN.md)、[CODE_DESIGN.md §4](../design/CODE_DESIGN.md) 与 [TECH_DESIGN.html](../design/TECH_DESIGN.html) 拆分为 `settleRefundResult(...)`（带锁外层）与 `settleRefundResultLocked(...)`（无锁内层），`createRefund` 持锁同步终态分支直接调用无锁内层。

### [P0-1] 不可重入分布式锁在“关旧单遇已支付转补单”链路必现自死锁 — ✅ 已解决

- **复核依据**：已在 [TECH_DESIGN.md L286-292 & L417-421](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md L345-362](../design/CODE_DESIGN.md) 拆分为 `settlePaidTransaction(...)`（带锁外层）与 `settlePaidTransactionLocked(...)`（无锁内层），持锁补单路径均调用无锁内层。

### [P0-2] 主文与代码附录对“超时延迟支付”的判定口径不一致 — ✅ 已解决

- **复核依据**：[TECH_DESIGN.md L257 & L419](../design/TECH_DESIGN.md)、[CODE_DESIGN.md L415](../design/CODE_DESIGN.md) 与 HTML 时序图已全部统一为 `order.paymentStatus === 'CLOSED' || paidAt > order.expiresAt`。

### [P1-1] 商家端 `/pay` 与 `/close` 标为 `isWriteAction: true` 会误拦欠费冻结租户续费 — ✅ 已解决

- **复核依据**：已在 [TECH_DESIGN.md D6 & L330/L332/T3](../design/TECH_DESIGN.md) 新增 `MerchantAuthGuardOptions.allowFrozenReadonly?: boolean`（仍拦风控冻结 `isFrozen`），并在 `/pay` 与 `/close` 启用。

### [P1-2] `createOrder` 幂等重试自动补拉首笔支付时存在交易幂等键冲突 — ✅ 已解决

- **复核依据**：已在 [TECH_DESIGN.md L415](../design/TECH_DESIGN.md) 明确无 `PENDING` 交易时按 `init:${order.id}:${attemptSeq + 1}` 生成新幂等键自动补拉。

### [P1-3] `ZERO_AMOUNT` 零元单的交易落库字段与原子结算路径需补齐定义 — ✅ 已解决

- **复核依据**：已在 [TECH_DESIGN.md L417](../design/TECH_DESIGN.md) 补齐 `outTradeNo = txId`、`idempotencyKey = 'zero:' + order.id`、`providerTransactionId = 'zero_' + txId` 及锁内调用 `settlePaidTransactionLocked` 路径。

### [P2-1] `WECHAT_PAY_MODE=prod` 的 Fail-Fast 校验不应局限于 `NODE_ENV=production` — ✅ 已解决

- **复核依据**：已在 [TECH_DESIGN.md L368 & T3](../design/TECH_DESIGN.md) 明确任意 `NODE_ENV` 下均强校验全部 8 项微信必填配置。

### [P2-2] 明确 `createPrepay` 超时回置 `FAILED` 的前提与滞后回调兜底 — ✅ 已解决

- **复核依据**：已在 [TECH_DESIGN.md L298](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md L372](../design/CODE_DESIGN.md) 补齐 `payParamsSnapshot === null` 前提及滞后回调安全兜底说明。

---

## 3. 减法检查与业务测试缺口

- **减法检查结论**：方案中所有新增表（3 张）、部分唯一索引（2 个）、双注册表（2 个）、`is_duplicate_payment_refund` 字段、`SAVEPOINT` 隔离与 `OrderTimeoutSweepJob` 均直接对应 PRD 明确要求的 FR/BR/AC，**无多余或推测性过度设计**，建议全部保留。
- **业务测试缺口回传**：
  - 当前 `994` 尚未建立独立测试计划（`test/TEST_PLAN.md`）。本模块涉及高风险资金并发与真库 RLS，建议在修复上述设计缺陷后、进入编码或验收前补充覆盖 AC-01 ~ AC-07（尤其是 P0-1 换渠道/关单遇已支付转补单、P0-2 合法支付延迟回调 vs 真超时回调、AC-03 10 并发回调与双付并发、P1-1 `FROZEN_READONLY` 续费放行）的业务测试计划，由编排者决定是否调用 `my-create-test-plan`。

---

## 4. 下一步行动

1. **必须补齐（实施前）**：按本报告修复 **P0-1、P0-2** 及 **P1-1 ~ P1-3**、**P2-1 ~ P2-2**，同步更新 `TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html`。
2. **保持现状**：三表架构、双注册表、零第三方 SDK、Raw Body 作用域解析器与 `SAVEPOINT` 方案保持不变。
