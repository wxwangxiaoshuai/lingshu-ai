# 952 核心业务结果一致性、计费准确性与异常恢复治理 — 代码评审报告

## 0. 2026-12-16 增量复评（P1-1 ~ P1-4 与联合退款转人工案件修复后）

**结论：有条件通过（无未关闭 P0/P1 阻断项）。P1-1、P1-2、P1-3、P1-4 及联合退款转人工异常案件全部关闭；剩余均为 P2 非阻断项与登录态浏览器走查待验证项。**

- **基线**：HEAD `95025b577e3b98d3a3d534e2580ddc138fbcb4b9`，工作区；`git diff HEAD` SHA-256 `900b297f2fccecbd2f4be84eafd3a02ad34da2848027e5b142570e07cba2af91`（113 文件，+3217/-1469），未跟踪清单（74 项）SHA-256 `b7e0b92b267c803f5f6d3e7fb2c4a79f6255600b0f2298ae191b1f3e912a484c`，无暂存区。下文上一轮指纹已过期。
- **本轮关闭项（独立 `code-review` 子 Agent 源码与调用链复核 + 本地真机 PG/Redis 与前端实跑验证）**：
  - **P1-1 关闭**：`subscription-order.service.ts:146-157,360,481` 在升级与续费报价/建单入口新增 `assertNoPausedSegments`，存在 `PAUSED` 服务段时抛 `SUBSCRIPTION_REFUND_BLOCKED`（409）；独立加油包与新购不受影响。
  - **P1-2 关闭**：`credit.repository.ts:157-181`、`subscription.repository.ts:630-653`、`segment-refund-effects.ts:48-66`、`refund-plan.service.ts:692-730` 与 `subscription-refund.service.ts:487-496` 统一了立即退款与预约退款的失败恢复路径，解除暂停并顺延订阅终点、本单活跃积分桶有效期与未到期计划，再按原幂等键补发到期计划一次；`refund.service.ts:120-134,244-253` 在事务提交后执行 `afterCommit`。
  - **P1-3 关闭**：`recovery-scan.job.ts:15-49,166-194` 经 `RecoveryNoticePort`（默认 `auditRecoveryNoticePort`）在同事务写入 `recovery.notice.sent`（`ESCALATE` 时同时通知责任人与上级）后再 `markNotified`，失败整笔回滚保持 `notify_pending = true`。
  - **P1-4 关闭**：`ReachEntryPage.tsx:8,24-41,69-80` 刷新失败保留上次认证状态并展示 C10 与 `重新查询`；`team-roster.tsx:262,297-307` 使用 C11 文案与「再次重置」，停用成员隐藏重置密码。双 UI Skill 审查无新增 P0/P1 缺陷。
  - **联合退款转人工异常案件关闭**：`refund-plan.service.ts:442-451,538-544,550-556` 在转 `MANUAL_REVIEW` 同事务调用 `recoveryRepository.discover` 写入 `REFUND_PLAN_MANUAL_REVIEW` 案件与待通知事件；`recovery-audit.repository.ts:21,273-288,307-311` 补齐兜底扫描与复核校验；`RecoveryTab.tsx:19` 补齐「退款转人工待拆分」标签并进入管理端待办。
- **实跑验证证据（本轮最新工作区）**：
  - 构建与约束：`@lingshu/db`、`@lingshu/core-domains` 构建通过；`@lingshu/api`、`@lingshu/job-worker`、`@lingshu/web-merchant`、`@lingshu/web-admin` `tsc --noEmit` 通过；`pnpm check:constraints` 16/16 + UI 规范校验通过（SQL: 36, TS: 1157, UI: 528）。
  - 真机 PG + Redis：`refund-upgrade-dual-pay.pg-redis.integration.test.ts` 2/2、`refund-credit-scope.pg-redis.integration.test.ts` 3/3、`refund-plan.pg-redis.integration.test.ts` 5/5、`subscription.pg-redis.integration.test.ts` 12/12、`apps/job-worker/src/handlers/recovery-scan.job.pg.integration.test.ts` 2/2 全部通过，且核验测试租户零残留（`residual tenants: 0`）。
  - 前端单测：`@lingshu/web-merchant` 135/135（含 `ReachEntryPage.test.tsx` 2/2）、`@lingshu/web-admin` 80/80 全部通过。
- **新增 P2（非阻断）**：
  - `subscription-fulfillment.service.ts:134-155`：退款受理前已创建的未支付升级/续费单在暂停期间完成支付时，履约前提校验未复查 `PAUSED` 服务段。
  - `recovery-scan.job.ts:174-189`：多实例并发扫描同一待通知事件时，先 `deliver` 后 `markNotified` 且未检查更新行数，存在重复写入通知审计的可能。
  - `ReachEntryPage.tsx:54,79`：加载态文案未使用省略号 `…`（`web-design-guidelines`）。
- **待验证事项**：
  - 登录态浏览器走查（AC-32、AC-33、AC-38、AC-54）仍未执行，按交付需要补充。

---

## 0.1 2026-12-16 增量复评（P0-1 联合退款修复后）

**结论：仍为「修改后重新审查」。P0-1 关闭，无新增 P0；P1-1、P1-2、P1-3、P1-4 仍未修，其中 P1-1、P1-2、P1-3 继续阻断。**

- **基线**：HEAD `95025b577e3b98d3a3d534e2580ddc138fbcb4b9`，工作区；`git diff HEAD` SHA-256 `1d3096c1bb2a7b152525968342d1c258c4e7ec7e17aef10d6861e2ebfacf2d3f`（108 文件，+3029/-1385），未跟踪清单（72 项）SHA-256 `6dcc634a08862c0a71db1113e058cad1f06fc8b114ee69aeadd1849121a8c0b4`，无暂存区。下文第 2 节指纹已过期。
- **P0-1 关闭（已执行）**：`plan-refund-hooks.ts` 的成功回调只调用 `settlePlanRefundInTx`；该函数先锁订阅，再二次读计划，应退支付全部 `SUCCEEDED` 才调用 `recoverPlanScopeCredits` 回收一次、撤段并置 `SETTLED`（`refund-plan.service.ts:~484-517`）。`failPlanRefundInTx` 在已有成功支付时置 `MANUAL_REVIEW` 且不恢复服务段（`:504-522`）。父支付没有服务段时不再抛错。
  - 命令：`apps/api` 下注入本地 PG、Redis 连接串，`npx vitest run` 三个退款集成文件，`refund-upgrade-dual-pay`（2）、`refund-credit-scope`（2）、`refund-plan`（5）共 9/9 通过，退出码 0。
  - 未执行：本轮没有重跑 `pnpm check:constraints`、各包构建和前端测试，沿用 IMPLEMENTATION 记录，未复核。
- **仍有效（静态确认）**：
  - P1-1：`subscription-order.service.ts` 升级、续费入口只看订阅状态，没有与暂停服务段相交的拦截，grep `PAUSED` 无命中。
  - P1-2：`subscription-refund.service.ts:488-494` 立即退款失败仍只调用 `resumeOrderPauseInTx`，不顺延订阅终点和积分有效期。
  - P1-3：`recovery-scan.job.ts:127-136` 仍只打 warn 日志就 `markNotified`。
  - P1-4：`ReachEntryPage.tsx:25-26` 刷新先清空状态，文案仍非 C10；`team-roster.tsx:262` 仍非 C11，停用成员仍显示「重置密码」（`:304`）。
- **新增待验证（P1 候选，未确认）**：联合退款「先成功后失败」转 `MANUAL_REVIEW` 后，服务段保持 `PAUSED`，我没有找到创建异常案件或通知的代码，运营可能看不到这类卡住的订单。需确认 `MANUAL_REVIEW` 是否进入管理端待办（AC-34、AC-51）。
- **下一步**：修 P1-1、P1-2、P1-3，再处理 P1-4，随后复评。请求：`/my-implement-code 952 按 review/code_review.md 修复 P1-1、P1-2、P1-3、P1-4，并核对联合退款失败转人工后是否生成异常案件`。

以下为 2026-12-16 上一轮完整报告，其中 P0-1 已按本节关闭。

> 复评日期：2026-12-16 · Profile：`standard` · 依据：[BRIEF](../BRIEF.md) · [PRD v2](../spec/PRD.md) · [TECH_DESIGN](../design/TECH_DESIGN.md) · [design_review](../review/design_review.md)
>
> 本轮对照 2026-12-15 评审的阻断项，沿当前工作区重新走退款回调、暂停和恢复路径。已关闭项保留复核依据。

## 1. 总体结论

**结论：修改后重新审查（Request Changes）**

单笔预约退款的积分回收范围、受理期间停发月赠和停用相关积分，已经落到代码和真机用例里。仍阻断合并的是**带父支付来源的联合退款**：渠道成功回调按「当前退款订单」找服务段，父订单对不上计划范围就抛错；保存点把这次失败吃掉后，钱可以已退，服务段却停在暂停，或部分成功后又被整段自动恢复。

续费/升级在暂停期间仍可下单，立即退款失败也不顺延订阅终点。这两项修完并补上联合退款真机断言前，不建议合并。

## 2. 范围与证据

### 2.1 比较基线与内容指纹

- **Git HEAD**：`95025b577e3b98d3a3d534e2580ddc138fbcb4b9`（`main`，与 2026-12-15 两轮相同）
- **审查范围**：相对 HEAD 的工作区。已跟踪变更 108 个文件，`+3033 / -1385`；未跟踪 71 个路径。无暂存区差异。
- **本轮指纹**：
  - `git diff HEAD` SHA-256：`16f68f06371a1ac422a0b66db6d6c8b986cfda52dc6f22c2fa94103844c6b94d`
  - 未跟踪清单 SHA-256：`cb06a251bf82181eba25c4be2aa346e49bd90ca81d95ff1513cb4031b17e4f76`
- **上一轮指纹**（2026-12-15 复评，已过期）：diff `10ffca347ea672ec635fdffe5edd0df591a2a98f01abfee55e258617356d44c7`，未跟踪 `fd5872336ee3225888b541d2802c71f1d294122b2451304f6a1b0f6e37d3dff2`
- **个人记忆**：`memory recall --scene code-review` 返回 0 条偏好。

### 2.2 本轮已执行与未执行

已执行：沿升级履约写来源、预约分摊、派发、渠道成功/失败钩子、保存点、续费升级入口、立即退款失败恢复、知识库冻结过期和异常通知读当前实现。对照 PRD BR-20、BR-21、AC-14、AC-32、AC-33、AC-39、AC-40、AC-41、AC-51，以及设计 §3.2、§3.3。

未执行：本轮没有重跑测试。`refund-credit-scope.pg-redis.integration.test.ts` 只给服务段登记本订单一笔支付，不断言父支付回调。该用例通过也不能覆盖下面的 P0。

## 3. 上轮阻断项复核

| 上轮编号 | 复核 |
|---|---|
| P0-1 渠道成功按整单 `REVOKE_REMAINING` | **关闭**（单笔、服务段属于该订单时）。`revokeScopedPlanCredits` 只取消截止后的发放，并用 `selectRefundRevokeBucketIds` 限制桶。见 `plan-refund-credit.ts:62-83`、`refund-credit-scope.ts:46-62`。真机用例断言第 3 月及结转仍在、第 4 月和年付赠分归零。联合退款的新失败模式见本轮 P0-1。 |
| P1-1 受理后仍发分、仍可消费 | **部分关闭**。月赠跳过暂停订单，扣费会拒绝动用暂停订单的积分。见 `subscription-lifecycle.jobs.ts:100-113`、`credit-spend-guard.ts:18-55`。续费和升级仍未拦截，见本轮 P1-1。结转任务仍不看暂停，见 §4.3。 |
| P1-2 知识库计量冻结被默认过期免单 | **关闭**。`canExpireHold` 排除带 `kbMetering` 的冻结；补结对 `HELD` 和 `EXPIRED` 都按快照结算一次。见 `credit.repository.ts:78-79`、`kb-ingest.pipeline.ts:527-534`。 |
| P1-3 渠道失败不顺延订阅、失败钩子回滚后段一直暂停 | **部分关闭**（预约、且没有任何一笔已成功）。`failPlanRefundInTx` 在终点重合时顺延订阅并补发到期计划；补派看到 `FAILED` 会再走一次恢复。见 `refund-plan.service.ts:441-461`、`477-480`。立即退款、积分批次顺延，以及「已有成功再失败」见本轮 P0-1、P1-2。 |
| P1-4 同一支付的已退额按段重复扣 | **降为 P2**。当前履约每个订单只写 `periodSeq = 1` 的一段，升级来源使用不同 `paymentId`。同一支付要进入两个 range 才会少退，现网写入路径还走不到。分配函数仍按 range 各扣一次，见 §4.3。 |
| P1-5 升级通知只打日志 | **仍有效**。见本轮 P1-3。 |
| P1-6 认证查询与成员文案 | **仍有效**。见本轮 P1-4。 |

## 4. 关键发现

### 4.1 P0（阻断合并）

| 编号 | 位置 | 触发条件与机制 | 影响 | 归因 / 证据 / 阻断 | 最小修复与复验 |
|---|---|---|---|---|---|
| **P0-1** | `subscription-fulfillment.service.ts:418-432`；`subscription-segment-sync.ts:81-113`；`refund-plan.service.ts:198`、`485-498`；`plan-refund-credit.ts:57-60`；`plan-refund-hooks.ts:41-42`；`refund.service.ts:193-212`；`refund-plan.service.ts:441-461`、`478-480` | 升档履约在残值大于 0 时，把父订单写成子服务段的支付来源。预约计划只能包含同一订单的服务段，分摊结果却可以包含父支付。派发按分摊逐笔创建带 `refundPlanId` 的退款单。成功回调一律先 `revokeScopedPlanCredits`：它只保留 `segment.orderId === 当前退款订单` 的段，父订单对不上就抛「退款计划没有可回收的服务段」。`refund.service.ts` 用保存点吃掉这个异常，退款单保持成功，撤销和结案都不会提交。补派看到全部成功就不再派发，也没有第二次结案。若本单回调先成功，积分已按截止点回收，而 `settlePlanRefundInTx` 因其他支付未成功直接返回。此后任一笔失败会走 `failPlanRefundInTx`，不区分已成功支付，把全部暂停段恢复、补发并改成人工复核。设计 §3.3 要求等齐成功再回收；部分成功转人工拆分，禁止整段自动恢复或全撤。 | 年付升档后再退（AC-41）时，可能出现：钱已原路退回，截止后积分未收或已收，服务段长期 `PAUSED`，订阅仍为 `ACTIVE`；或者一笔已退、另一笔失败后服务被自动恢复，已退金额和已收积分留在账上。 | 本轮在「按订单过滤可回收段」和「成功钩子保存点」会合后新增 · 静态确认 · **阻断** | 成功回调只记账。全部应退支付都成功后，用计划范围和服务段锚点回收一次，再撤段。父支付没有自己的服务段时不得抛错。已有成功支付时，失败不得整段恢复。补一条真机：升档残值大于 0，分摊含父订单和本单；两笔都成功后再断言撤段和截止后积分；先成功后失败时，已退款保留、服务不自动恢复。 |

### 4.2 P1（重要）

| 编号 | 位置 | 机制与影响 | 是否阻断 | 最小修复 |
|---|---|---|---|---|
| **P1-1** | `subscription-order.service.ts:333-339`、`447-460`；`segment-refund-effects.ts:33-35` | 受理只把服务段改成 `PAUSED`，订阅仍是 `ACTIVE`。升级和续费只看订阅状态，不查相交暂停。设计 §3.2 要求发分、预冻结、升级、续费重查暂停并拒绝。AC-39 要求受理后的续费、升级被拦住。 | **阻断** AC-39 | 下单前若目标周期与暂停段相交，拒绝并保持原进度。独立加油包和新购仍可履约。 |
| **P1-2** | `subscription-refund.service.ts:307-308`、`488-494`；`refund-plan.service.ts:582-584`；`refund-pause-recovery.ts:15-17`、`49` | 立即退款受理会暂停服务段。渠道失败只调用 `resumeOrderPauseInTx`，段终点会加上暂停时长，订阅 `currentPeriodEnd`、到期发放和积分桶有效期都不动。预约失败路径会在终点重合时顺延订阅并补发到期计划，仍不顺延已有积分桶的 `expiresAt`，后续发放时间也不重排。BR-20 / 设计 §3.3 要求按实际暂停时间顺延受损期限和关联批次，并补上被拦住的发放。 | **阻断** AC-40 的立即退款路径；预约单笔失败的订阅顺延已有真机覆盖 | 立即退款与预约共用一次恢复：顺延被暂停的订阅终点和相关积分有效期，补发被跳过的到期计划一次。无关期限不动。 |
| **P1-3** | `recovery-scan.job.ts:127-136` | 超时升级后的通知只打日志并立刻 `markNotified`。责任人和上级没有可追踪通知，待通知队列被消费掉。 | 不阻断资金；**阻断** AC-51 的通知条款 | 接到现有通知端口，发送成功后再标记；失败保持待通知。 |
| **P1-4** | `ReachEntryPage.tsx:22-31`；`team-roster.tsx:262-263`、`303-305` | 重新查询认证时先把状态清空，失败后界面不再保留上次结果。失败文案是「暂时无法确认开通条件 / 企业认证状态暂不可查」，不是 C10「暂时无法确认认证结果。」成员行仍写「密码短信发送失败」，不是 C11；停用成员仍显示「重置密码」。 | 不阻断资金；合并前应修 AC-32、AC-33 | 查询失败保留上次状态并显示 C10；停用成员不提供重置；短信失败使用 C11。 |

### 4.3 P2（非阻断）

- `refund-value.ts:118-123` 与 `subscription-segment-sync.ts:210-217`：每个 range 都减去该支付的全部已退和在途。当前一段一支付来源时只扣一次。以后同一 `paymentId` 进入两个 range，可退额会偏小。
- `subscription-lifecycle.jobs.ts:224-274`：结转任务不看暂停订单。受理若跨过月赠到期点，仍会给暂停订单写入结转。消费侧会拦住这笔积分，成功回收范围也还认得保留月的结转。
- `refund-plan.service.ts:354-360`：账户上任意 `heldPoints > 0` 都转人工，包括与该订单无关的冻结。
- `refund-quote.service.ts:63-69`：试算在加锁前读取订单，锁内沿用这份订单计算。
- `credit-maintenance.jobs.ts:101`：冻结扫描使用节点时钟。
- `RecoveryTab.tsx:94-95`：第二行仍用租户编号和对象编号。BR-26 要求展示企业、影响和处理人。

## 5. 待验证事项

1. 修复 P0-1 后，用本地 PG 做升档预约：服务段同时有本单支付和父订单支付，两笔渠道都成功。断言只回收截止后的积分，两笔都退完才撤段，父支付回调不再把计划留在 `ACCEPTED` + `PAUSED`。再补「第一笔成功、第二笔失败」：已退款保留，服务不自动恢复，未退的一笔不再自动派发。
2. 修复 P1-1、P1-2 后：受理期间升级和续费被拒绝；立即退款暂停 2 小时后渠道失败，订阅终点和相关积分有效期只延长这段暂停，被拦住的发放只补一次。
3. 本轮未重跑 `pnpm check:constraints` 与各包测试。修复后再对 `@lingshu/billing`、`@lingshu/core-domains` 退款、`@lingshu/kb` 入库、`@lingshu/api` 预约退款集成跑本地 PG + Redis，并核对测试租户与缓存已清掉。
4. 登录态浏览器走查仍未做。资金路径闭合后，再按 AC-32、AC-33、AC-38、AC-54 核对认证失败、成员短信、键盘焦点和收银台断网。

## 6. 其他建议

`refund-credit-scope.pg-redis.integration.test.ts` 已覆盖单支付的保留月、暂停发分和失败顺延。联合退款不要再加长退款桩，要把父订单退款单、保存点和真实积分服务放进同一条真机路径。
