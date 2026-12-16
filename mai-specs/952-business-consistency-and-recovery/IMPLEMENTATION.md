# 952 实施记录

| 范围 | 已实现 | 待实现或待验 |
| --- | --- | --- |
| AC-01 至 AC-12、AC-41、AC-42、AC-48 | 退款纯计算及算例覆盖，含季度封顶、赠分折价、原支付上限和尾差 | 接入购买快照、报价、预约、资金逐笔派发及独立权益补办 |
| AC-20 | 运行时和沙箱识别连接器明确失败，使用强制解冻路径 | 故障演练及调用、轮次、流水对账 |
| AC-21、AC-25 至 AC-27、AC-45、AC-46 | 模型结束帧、工具整组校验、24/72 小时计费判定及边界算例 | 持久化首次未知和可信凭据，将决议接入冻结、过期、迟到结算和恢复。会话历史、页面及重启演练待补 |
| AC-34、AC-37、AC-51 | 案件迁移、动作幂等、版本校验、复发、列表与历史接口 | 领域异常采集、通知与复核消费者、管理端待办、七类核对 |
| 其他 | 保留现有行为 | 按设计完成第二批和第三批业务整合 |

计费包 44 项、模型运行时 100 项、工具执行相关回归 4 项通过。能力中心 2 项和模型网关 5 项已用本地 PG 与 Redis 通过。案件仓储真机 PostgreSQL 用例验证重复提交、旧版本、复核失败、复发和历史，临时表随事务回滚。共享开发库未应用案件迁移。集成测试数量不代表 952 的验收条件已全部通过。

冻结接入增量。模型流已有输出且缺可信用量时登记待核。账户锁内记录待核截止和首条凭据，普通释放、过期回收和迟到结算检查待核状态。新增本地 PG 与 Redis 用例覆盖普通恢复保留、无凭据拒扣、凭据结算及重放、过期释放后拒扣。动作派发前持久绑定、外部写工具登记、凭据消费者、进程退出演练与到期对账仍待接入。

收费连接器写操作现在先领取派发权，重复领取在账户锁内拒绝。正常结果或回执核实走原费用键，明确失败登记零用量，持久化凭据可由冻结任务补结。Agent Worker 的模型崩溃恢复改为登记待核。真机并发领取、凭据恢复、到期释放和迟到拒扣通过，Agent 工具和轮次恢复 10 项回归通过。

新购、升档及续费计划行新增购买时月付、季付定价快照，年付新购 PG 与 Redis 用例通过。快照只保存退款核算证据，旧退款入口暂未接新规则。待完成模型实际派发时的完整保护、免费写操作去重、真实渠道回执查询与独立接管演练，以及报价、逐笔退款、权益重算、通知和管理端页面。

模型流式及普通调用在派发前写入冻结凭据，常规到期发现已派发且失联时先转入待核，缺用量的失败路径保留待核冻结。免费连接器写入使用租户与原动作唯一的派发表，已有领取返回待核。真机 PostgreSQL 临时表验证重复领取，真机 PG 与 Redis 验证模型派发绑定和回收链路。派发表迁移未应用到共享开发库。连接器没有可用的渠道查回执配置，本轮未实现真实渠道查询，现有人工核查路径仍适用。

知识库索引切换与清理投递分开。切换事务检查旧索引版本，完成后不可被迟到消费者覆盖。清理消息投递失败时，重试从已完成重建记录按原幂等键补投，跳过向量化和入库并发配额。清理消费者锁定库行并确认目标阈值不超过活动版本。真机 PG 与 Redis 用例注入切换后投递失败，核对状态仍为完成、补投未重复向量化、活动索引仍可检索。AC-28 与 AC-49 仍需独立漏投扫描、内容修订号、删除竞态及重启演练。

本轮真机回归覆盖订阅 10 项、积分 5 项、异常案件及免费连接器派发 2 项、知识库 1 项。首次积分回归触发历史用例的 Redis DB 0 全库清空。用例已改为仅驱逐两个临时租户的余额缓存，增加按本轮租户清理并复核 PostgreSQL 夹具，修正后 5 项重跑通过。首次回归识别出的临时 PostgreSQL 和 Redis 数据已清理。Redis 全库清空造成的其他键损失无法从本轮测试恢复。

全量验收仍待完成。未取得服务期重排与逐笔退款、付费外部通道真实回执、成员撤权和知识库独立计量、七组核对及两端页面验收证据。

管理端任务页接入异常待办，按截止时间分页，展示租户、对象、责任人、轮次与等待起点。指派和复核共用共享命令校验，同一草稿超时重试复用动作键。仓储拒绝复核中改派，避免在途核验失效。管理端构建、类型检查、任务页 6 项测试（新增只读与复核重试）、约束检查通过。本机 Redis PING 正常，PG 临时表回滚集成测试 2 项通过。未验证浏览器与真实 API 联调，未应用共享库迁移。复核消费者、自动采集、通知及七组对账仍缺，提交复核只登记请求，不代表已核实，暂不开放生产入口。

知识库新增每五分钟独立补扫，每轮最多 100 库、并发 4。事务内锁定含软删除的库，已删除才清空，活库仅清理活动版本以下向量。PG 与 Redis 集成用例在清理投递故障后确认扫描可发现，重复清理后退出扫描且新版本可检索。尚未演练进程重启、内容修订及持续大积压。

退款增量覆盖 AC-05、AC-10 至 AC-12 的部分场景。原商业记录与资金单在派发前同事务绑定，校验来源、操作者、金额、原因与状态，重复请求先读原资金结果，派发异常不释放额度。管理端租户订阅页支持查原退款单，成功后可独立补办回收，按原键锁商业记录，折让、双付、未成功与跨租户拒绝。旧体验不冻结后购正式订阅。当前仍使用旧试算，存在后购变化时阻断主套餐撤销，尚无跨订单重排、最终报价、预约及逐笔分摊。补办以现有商业记录 ID 定位，尚未迁移到计划版本。

本机订单及订阅 PG + Redis 11 项、知识库 1 项、调度契约 4 项、管理端退款 5 项通过。注入回收失败后检查 PENDING，双请求补办后确认 ROLLED_BACK。目录实际为零元体验，已验证零元拒退，付费体验退款仍待验。管理端构建、API 与任务进程类型检查通过。渠道使用测试适配器，未完成真实渠道、浏览器和全量 AC 验收。PG 客户端报告同连接并发查询弃用警告。

### 2026-12-15 续做增量

1. **执行恢复与前置预检（P0-2 / AC-23 / AC-24）**：
   - `packages/agent-runtime/src/core/durable-types.ts`、`adapters/model-recovery.adapter.ts`、`core/turn-recovery.ts`：已派发且未完整结束的 `LLM_STEP` 崩溃恢复不再写回可重放 `FAILED`，改为登记待核并将账本置为 `NEEDS_RECONCILE`（带 `feeState: 'PENDING_UNKNOWN', noReplay: true`）并挂起 `WAITING`；仅确定未派发（无 `holdId` 且 `dispatched: false`）时才标 `FAILED` 续跑。新增 `turn-recovery.test.ts` 双重启回归验证通过（7/7）。
   - `packages/agent-runtime/src/ports/extension-ports.ts`、`core/tool-plane.ts`、`packages/capability-hub/src/services/runtime-bridge.service.ts`：前置预检与冻结失败按 `INSUFFICIENT_BALANCE`、`RUN_BUDGET_EXCEEDED`、`ACCOUNT_RESTRICTED`、`SINGLE_LIMIT_EXCEEDED`、`DUPLICATE_CONFLICT`、`SERVICE_UNAVAILABLE` 精细分类；仅余额不足且老板角色展示充值卡，预算不足与服务故障不再误报缺钱，未知金额不再伪造 `requiredPoints: 0`。新增 `capability-pipeline.test.ts` 回归验证通过（5/5）。
2. **知识库并发发布、独立结算解耦与漏投补扫（AC-28 / AC-29 / AC-30 / AC-49）**：
   - `packages/kb/src/services/kb-ingest.pipeline.ts`：入口拦截已删除或已被同版/新版覆盖的迟到/并发任务；发布事务内锁定知识库行校验并发切换与版本覆盖，保留 `activeHoldId` 供步骤 5 独立聚合结算；结算异常不再覆写已发布 `READY` 文档或释放冻结。
   - `packages/db/src/repositories/kb-document.repository.ts` & `apps/job-worker/src/handlers/kb-handlers.ts`：新增跨租户超时 `QUEUED` 与 `READY` 待结算文档扫描，并在 `vectorSweep` 周期任务中按稳定幂等键补投超时 `QUEUED` 漏投文档。
3. **成员撤权与 SSE 实时鉴权复验（P1-5 / AC-33 / AC-35）**：
   - `apps/api/src/plugins/auth-guard.ts`：老板账号改密同样校验 `credentialVersion`，并提供 `req.reverifyAuth` 实时复验句柄。
   - `apps/api/src/modules/agent/agent-sse.gateway.ts` & `merchant-agent.routes.ts`：SSE 事实轨每批写帧前、keepalive 唤醒后及预览帧写入前实时复验 `reverifyAuth` 与会话可读性，失效立即关闭旧流。
4. **七组业务一致性对账扫描与复核验证消费者（AC-34 / AC-51）**：
   - `packages/db/src/repositories/recovery-audit.repository.ts`、`recovery.repository.ts`、`apps/job-worker/src/handlers/recovery-scan.job.ts`、`packages/shared/src/jobs.ts`、`jobs-labels.ts`、`apps/job-worker/src/worker-app.ts`：实现并注册 `recovery.reconcile-scan`（每 10 分钟），扫描七组异常按租户并发 4 登记案件，并消费 `REVIEW` 案件重读真实领域凭据决定 `VERIFIED` 关闭或 `REJECTED` 退回。
5. **退款新计算引擎接入（AC-01 ~ AC-05 / AC-48）**：
   - `apps/api/src/modules/subscription/subscription-refund.service.ts`：标准退订具备购买定价快照 `purchasePrices` 时接入 `subscriptionRefundValue` / `unusedPackValue` / `allocateRefundPayments` 精确按服务月、季度封顶与分位取整核算；缺快照历史单平滑回退旧策略。
6. **UI 离线 A11y 审计与门禁验证**：
   - 依 `web-design-guidelines/references/command.md` 逐行审计并修复 `RecoveryTab.tsx`（`name`、`spellCheck={false}`、`aria-live="polite"`）与 `RefundRecovery.tsx`（`aria-live="polite"`）。
   - 验证通过：`pnpm check:constraints`（16/16）、`@lingshu/shared`/`@lingshu/db`/`@lingshu/kb`/`@lingshu/agent-runtime`/`@lingshu/capability-hub`/`@lingshu/job-worker`/`@lingshu/api` 构建、`@lingshu/billing`（44/44）、`@lingshu/web-admin`（77/77）、`@lingshu/web-merchant`（128/128）、`@lingshu/agent-runtime` 单测（47/47）。
   - **待完成与环境阻塞**：本地 PostgreSQL（`127.0.0.1:5432`）于测试期间停止连接（`ECONNREFUSED`），待重启 PG 后补跑全量真机 PG + Redis 集成测试并核验零残留；跨多单服务段重排表（`subscription_segments`/`segment_sources`/`refund_plans`）、预约到期回放与端到端浏览器联调仍待后续切片完成。


### 2026-12-15 跨多单服务段独立表、预约到期回放与真机验收增量

1. **跨多笔订单服务段重排独立表与退款计划表（`0034_subscription_segments_and_refund_plans.sql`）**：
   - 新增并应用迁移 `packages/db/migrations/0034_subscription_segments_and_refund_plans.sql`，落地四张独立表：`subscription_segments`、`segment_sources`、`refund_plans`、`segment_events`（逻辑外键无物理外键、完整中文表/字段 COMMENT、多租户 FORCE RLS 与索引）。
   - 新增 `packages/shared/src/refund-plan.ts`、`packages/db/src/schema/subscription-segments.ts`、`packages/db/src/repositories/subscription-segment.repository.ts`，并注册进 `packages/db/src/client.ts` 运行时 SQL 多租户守卫。
2. **跨多单重排纯函数、履约双写与预约到期离线回放**：
   - `packages/billing/src/domain/segment-reschedule.ts`（`segment-reschedule.test.ts` 3/3，全包 47/47）：实现 `rescheduleSubscriptionSegments`（移除中间段后后续段连续前移，1/31→2/28→3/31 跨短月自动恢复月末锚点）、`validateSourceBranchCaps`（父来源分叉现金上限防超限）与 `evaluateScheduledRefundReplay`（离线回放判定：版本断档/截止后使用或先用后冲正转 `MANUAL_REVIEW`，低于底线转 `REJECTED_BELOW_FLOOR`，达标按原时点受理并计算延迟差额由平台承担）。
   - `packages/core-domains/src/subscription/subscription-segment-sync.ts` & `subscription-fulfillment.service.ts`：新购、升档（含继承父来源 `cashCapMicros`）、续费履约同事务自动写入服务段、来源链与 `CREATED` 事件。
   - `packages/core-domains/src/subscription/refund-plan.service.ts`、`apps/api/src/modules/subscription/admin-subscription.routes.ts`、`apps/job-worker/src/worker-app.ts`：新增预约创建/版本替换、查询、取消、单条回放接口（`/subscriptions/refund-plans/*`），并在 `job-worker` 周期任务中按 §3.3 顺序（先降档 → 再回放到期预约 → 最后按月发分）接入 `replayDueScheduledRefundPlans`。
3. **真机 PG + Redis 全量集成测试与工程门禁**：
   - 真机运行通过：`subscription.pg-redis.integration.test.ts`（12/12）、`refund-plan.pg-redis.integration.test.ts`（3/3，含 TC-04 跨单重排、TC-07/P1-3 停调度 5 天离线回放与平台补差、截止后先用后冲正转人工及四张新表零残留复核）、`credit.pg-redis.integration.test.ts`（5/5）、`password-notice.pg-redis.integration.test.ts`（1/1）、`recovery.pg.integration.test.ts`（2/2）、`kb-foundation.pg-redis.integration.test.ts`（1/1）。
   - 补齐 `subscription.pg-redis.integration.test.ts` 的 `afterAll` 清理列表，复核本地 PG 四张新表残余测试数据为 `0`。
   - `pnpm check:constraints`（SQL: 35, TS: 1142, UI: 524, 16/16 门禁）与 `@lingshu/shared`、`@lingshu/db`、`@lingshu/billing`、`@lingshu/core-domains`、`@lingshu/api`、`@lingshu/job-worker` 构建全部通过。
4. **两端浏览器端到端验收（等待登录态）**：
   - 已启动本地 API（`127.0.0.1:3000`）、管理端（`http://admin.localhost:5174`）与商家端（`http://merchant.localhost:5173`）；浏览器已访问两端登录页，渲染正常，0 JS 报错、0 `>= 500` 接口错误，`/api/v1/admin/auth/me` 与 `/api/v1/merchant/auth/me` 代理链路正常。
   - 当前等待用户在浏览器完成管理端与商家端登录后，接续验收登录态内部业务页面。

### 2026-12-15 代码评审 P0 与阻断 P1 修复

对照 `review/code_review.md` 收口仍开放的阻断项。评审里已在工作区落地的项（HTTP 入参、锁序、业务拒绝不结算、待核锚点、收银台离线轮询、年付说明、流式用量、知识库版本核对、SSE 预览队列）保持原实现，本轮补上仍缺的行为与验证。

1. **预约与立即退款**：受理后暂停服务段，渠道未成功不撤销；失败按暂停时长延长结束时间并转人工。联合退款一次只派下一笔，前一笔待处理或失败则停止。立即退款按仍有效的服务段重排，并取消相交的预约计划；报价不再仅因后购订单拒绝仍有服务段的订单。尾差无法落在原支付额度内时拒绝自动受理。
2. **用量与分摊**：来源桶已消耗只计已发放减剩余，过期未用不再当成已消耗。预约分摊传入真实服务比例、已退与在途金额。升档把父来源残值按整数拆到全部来源，并校验分叉现金上限。
3. **执行与恢复**：配额预检使用含冻结与透支的净可用积分；计费查询失败返回服务暂不可用，不再把未知用量写成 0。知识库发布事务写入计量快照，补结算任务按快照结清。对账按工具流水净值与未结算冻结扫描，超期案件升级并消费待通知标记。部分退款且仍有未撤销服务段的订单保留实名开通资格。
4. **管理端预约退款**：增加预约模式，展示服务段与到期核对说明，非法月序号聚焦截止字段。

验证：`pnpm check:constraints` 通过（SQL 36、TS 1147、UI 527，门禁 16/16）。构建通过 `@lingshu/db`、`@lingshu/billing`、`@lingshu/core-domains`、`@lingshu/kb`、`@lingshu/capability-hub`、`@lingshu/agent-runtime`、`@lingshu/api`、`@lingshu/job-worker`、`@lingshu/web-admin`。真机 PG + Redis：预约退款 5/5（含受理暂停与失败恢复）、订阅 12/12、积分 6/6、企业认证 4/4、案件 2/2、知识库 1/1、能力计费 6/6、改密通知 1/1、调度进程 9/9。前端：管理端 80/80、商家端 133/133。计费 49/49、Agent 运行时单测 49 通过（另有 6 项在未注入连接串时跳过）、模型运行时 99 通过 / 1 跳过。

缺口：Durable Runtime 平台抢占用例在共享库上失败一次，接管读到更早的遗留回合 `atrn_mxovcsu6c07f1b697e5b2faf`，同文件其余 4 项通过；该路径不在本次退款改动内。登录态页面与真实支付渠道仍未联调。未推进 BRIEF Phase，未改 ROADMAP。

### 2026-12-15 评审 P0-1 与 P1-1、P1-2、P1-3

对照 `review/code_review.md` 只修这四项，未改 P1-4、P1-5、P1-6 与 P2。

1. **渠道成功只回收截止后积分（P0-1 / BR-03 / BR-06 / AC-14）**：成功钩子按服务月边界取消截止后的待发计划和未发年付赠分，并只撤销截止后月赠、年付赠分，以及来源已在撤销集合内的结转。保留月余额及其结转不动。
2. **受理暂停挡住发分与使用（P1-1 / BR-20 / AC-39）**：月赠跳过已暂停订单；冻结、直扣与提交在订阅锁之后排除暂停订单来源桶。净额只因暂停权益不够时返回 `SUBSCRIPTION_REFUND_BLOCKED`。独立新购积分仍可使用。
3. **知识库计量冻结不默认过期免单（P1-2 / BR-23 / AC-29）**：已写入 `kbMetering` 的冻结不进入默认过期扫描。补结对 `HELD` 或 `EXPIRED` 按快照只扣一次；文档删除后仍结算，检索保持关闭。
4. **渠道失败顺延订阅终点并补发一次（P1-3 / AC-40）**：失败恢复在同一事务内，仅当订阅终点与被暂停段原终点一致时延长暂停时长，并按原计划幂等键补发一次到期计划。计划离开 `ACCEPTED`。补派遇到已失败且无在途退款单时重新走失败恢复，避免钩子被保存点回滚后段一直停在 `PAUSED`。

验证（`TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`，`TEST_REDIS_URL=redis://localhost:6379/0`）：`refund-credit-scope.pg-redis.integration.test.ts` 2/2，`refund-plan.pg-redis.integration.test.ts` 5/5，`kb-metering-hold.pg-redis.integration.test.ts` 1/1，`refund-credit-scope.test.ts` 与 `refund-value.test.ts` 8/8，`credit.pg-redis.integration.test.ts` 6/6，`subscription.pg-redis.integration.test.ts` 12/12，`kb-foundation.pg-redis.integration.test.ts` 1/1。接口测试依赖已构建的 `@lingshu/billing`、`@lingshu/db`、`@lingshu/core-domains`、`@lingshu/kb`。年付真机断言覆盖第 3 月余额与结转保留、第 4 月及赠分收回、受理期拒用与独立新购可用、失败后订阅终点与服务段同步延长约 2 小时且只补发 1500 分一次。退款金额公式仍由计费纯函数覆盖，本轮真机未再断言渠道实退分。未推进 BRIEF Phase，未改 ROADMAP。

### 2026-12-16 评审 P0-1 联合退款等齐后再回收

对照 `review/code_review.md` 本轮只修 P0-1。成功回调不再按当前退款订单找服务段。退款单先记成功；全部应退支付都成功后，才按计划范围内服务段锚点回收一次截止后积分，再撤段并结案。父支付没有自己的服务段时直接返回，不抛错。已有成功支付时，失败只把计划改为人工复核，不恢复服务段，补派也不再创建未退的一笔。没有任何成功支付时，原失败恢复仍顺延并补发一次。

验证（同一本地 PG 与 Redis）：`refund-upgrade-dual-pay.pg-redis.integration.test.ts` 2/2，`refund-credit-scope.pg-redis.integration.test.ts` 2/2，`refund-plan.pg-redis.integration.test.ts` 5/5。升档用例走真实退款查单与保存点：本单先成功时计划仍为 `ACCEPTED`、服务段 `PAUSED`、第 4 月和年付赠分还在；父支付随后成功后计划 `SETTLED`、服务段 `REVOKED`、第 3 月 4000 分保留、第 4 月和赠分归零。先成功后失败时已退款保持 `SUCCEEDED`，服务段仍 `PAUSED`，计划 `MANUAL_REVIEW`，补派次数不增加。临时租户、订单、退款单和对应 Redis 键已清掉。`@lingshu/core-domains` 构建、`@lingshu/api` 与 `@lingshu/job-worker` 类型检查通过。未推进 BRIEF Phase，未改 ROADMAP。P1-1 至 P1-4 仍未处理。


### 2026-12-16 评审 P1-1 ~ P1-4 与联合退款转人工异常案件修复

对照 `review/code_review.md` 完成全部 P1 修复及转人工案件核对，未改动无关 P2。

1. **暂停期间拦截升级与续费（P1-1 / AC-39）**：`apps/api/src/modules/subscription/subscription-order.service.ts` 在 `buildUpgradeQuote` 与 `buildRenewalQuote` 入口增加 `assertNoPausedSegments`，存在 `PAUSED` 服务段时拒绝下单并返回 `SUBSCRIPTION_REFUND_BLOCKED`；独立加油包与新购不受影响。
2. **立即退款与预约退款共用失败恢复（P1-2 / BR-20 / AC-40）**：
   - `packages/db/src/repositories/credit.repository.ts` 新增 `extendBucketsExpiryAfter`，`packages/db/src/repositories/subscription.repository.ts` 新增 `extendPendingScheduleExpiryAfter`（同步顺延未到期计划的 `scheduledAt` 与 `bucketExpiresAt`，保持暂停期已到期计划立即可补发）。
   - `packages/core-domains/src/subscription/refund-plan.service.ts` 抽出 `recoverPausedSegmentsInTx` 与 `recoverOrderPauseInTx`，预约与立即退款渠道失败统一解除暂停、顺延订阅终点与受波及积分有效期/待发计划，并按原幂等键补发到期计划一次。
   - `apps/api/src/modules/subscription/subscription-refund.service.ts` 的 `onOrderRefundFailed` 改为调用 `recoverOrderPauseInTx` 并返回 `{ afterCommit }`。
3. **异常案件超时升级通知可追踪投递（P1-3 / AC-51）**：`apps/job-worker/src/handlers/recovery-scan.job.ts` 引入 `RecoveryNoticePort`（默认 `auditRecoveryNoticePort`）与默认上级值班人，在租户事务内向责任人（`ESCALATE` 时同步向上级）写入 `recovery.notice.sent` 可追踪记录后再 `markNotified`；投递失败整笔回滚，事件保持 `notify_pending = true`。
4. **认证失败保留结果与成员重置文案（P1-4 / AC-32 / AC-33）**：
   - `apps/web-merchant/src/pages/ReachEntryPage.tsx` 重新查询不再清空上次认证状态，失败展示 C10 文案「暂时无法确认认证结果。」并提供 `重新查询` 按钮；仅切换企业时重置状态。
   - `apps/web-merchant/src/pages/team-roster.tsx` 短信发送失败改为 C11 文案「旧密码已失效，新密码短信未发出。」与「再次重置」按钮，停用成员隐藏重置密码入口。
5. **联合退款转人工立即建异常案件（AC-34 / AC-41 / AC-51）**：`packages/core-domains/src/subscription/refund-plan.service.ts` 在 `replayDecision` 与 `failPlanRefundInTx` 转 `MANUAL_REVIEW` 同事务调用 `recoveryRepository.discover` 登记 `REFUND_PLAN_MANUAL_REVIEW` 案件与待通知事件；`packages/db/src/repositories/recovery-audit.repository.ts` 补齐该类型的兜底扫描与 `isAnomalyStillPresent` 复核；`apps/web-admin/src/pages/jobs/RecoveryTab.tsx` 补齐中文标签「退款转人工待拆分」。

验证（`TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL=redis://localhost:6379/0`）：
- 构建与约束：`@lingshu/db`、`@lingshu/core-domains` 构建通过；`@lingshu/api`、`@lingshu/job-worker`、`@lingshu/web-merchant`、`@lingshu/web-admin` `tsc --noEmit` 通过；`pnpm check:constraints` 通过（SQL: 36, TS: 1157, UI: 528，16/16 门禁 + UI 规范校验）。
- 真机 PG + Redis：`refund-upgrade-dual-pay.pg-redis.integration.test.ts` 2/2（含 `REFUND_PLAN_MANUAL_REVIEW` 案件与待通知事件断言）、`refund-credit-scope.pg-redis.integration.test.ts` 3/3（含 P1-1 暂停拦升级/续费与 P1-2 立即退款失败 2h 顺延积分有效期/未来计划断言）、`refund-plan.pg-redis.integration.test.ts` 5/5、`subscription.pg-redis.integration.test.ts` 12/12、`apps/job-worker/src/handlers/recovery-scan.job.pg.integration.test.ts` 2/2（含超时升级通知责任人+上级与失败回滚保持待通知断言）。临时测试租户与 Redis 键零残留（核验 `residual tenants: 0`）。
- 前端单测：`@lingshu/web-merchant` 135/135（含新增 `ReachEntryPage.test.tsx` 2/2）、`@lingshu/web-admin` 80/80。
- 未推进 BRIEF Phase，未改 ROADMAP；待复评确认。
