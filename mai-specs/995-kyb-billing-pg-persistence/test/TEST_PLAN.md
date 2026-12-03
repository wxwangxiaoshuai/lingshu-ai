# 业务测试计划

[返回需求简报](../BRIEF.md)

## 范围与依据

- **目标 Feature**：`995` 独立积分中心（Credit Center）｜Profile：`standard`
- **有效需求来源**：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-07、FR-01 ~ FR-10、CHG-01 ~ CHG-02、BR-01 ~ BR-10、NFR-01 ~ NFR-05）
- **配套设计依据**：[TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [design_review.md](../review/design_review.md)（2026-12-02 独立架构复评已通过）
- **当前成熟度判断**：需求与技术方案已定稿并通过复评，代码处于早期实施阶段——仅 `packages/shared` 995 枚举/权限/ID/RedisKeys 契约与 `packages/db/src/schema/credit.ts` 已落盘；迁移 `0007_credit_center.sql`、`packages/billing` 新领域引擎与 Redis Lua `{ avail, ver }` 热闸门、`apps/api/src/modules/credit` 服务/守护任务/双端路由及真库集成测试尚未落地。
- **本次工作说明**：基于当前处于编码前/实施初期的实际成熟度，本次仅盘点既有测试覆盖与开发补测缺口，并围绕 `PRD.md` 的 AC-01 ~ AC-07 及架构评审识别的并发/财务红队风险规划端到端业务验收用例，不执行自动化测试或启动服务。
- **本次验证业务范围**：纯后端独立积分中心底座的完整业务链路，覆盖属性驱动发分与透支先还债、外部事务协作、双层并发预冻结与 Redis 冷启动自愈、跨桶优先级/FEFO 结算与迟到结算、消费故障精准回冲、来源批次双模式回收、三大后台守护任务自愈、账户风控冻结与管理端防穿仓调账审计、商家端/跨模块只读查询与三域 API/RBAC/PG FORCE RLS 隔离。不包含前端页面（归属 `991`）、支付与订单三表（归属 `994`）、企业 KYB（归属 `993`）及下游订阅套餐/计价倍率/通讯余额。

## 已有测试覆盖

> 说明：本次仅为测试规划，未执行任何测试命令；下表严格区分“仓库已有测试代码”与“当前有效通过结果”（目前均无针对 995 目标版本的有效通过记录）。

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| CHG-01 / BR-10：995 共享枚举、权限 `admin.billing.adjust`、Branded ID 与 RedisKey 契约 | [shared.test.ts](../../../packages/shared/src/shared.test.ts)（入口：`pnpm --filter @lingshu/shared test`） | 已包含 995 契约断言用例；**本次未执行，无当前有效通过结果** | 随全仓门禁执行验证通过 |
| FR-01 / NFR-02：迁移 SQL 无物理外键、全中文注释与 RLS 约束 | [db.test.ts](../../../packages/db/src/db.test.ts) 与 `pnpm check:constraints`（入口：`pnpm --filter @lingshu/db test`） | 已有测试覆盖历史迁移无外键检查，但中文注释与 RLS 校验仅硬编码检查 `0001`/`0002`（未覆盖尚未创建的 `0007_credit_center.sql`）；**无 995 有效通过结果** | 开发阶段新增 `0007_credit_center.sql` 后，需同步覆盖五张积分表无物理外键、全表全字段中文注释与 `ENABLE + FORCE RLS` 校验 |
| NFR-02：多租户 PG16 `FORCE RLS` 真库硬隔离 | [rls.integration.test.ts](../../../packages/db/src/rls.integration.test.ts)（需 `TEST_RLS_DATABASE_URL`，入口：`pnpm --filter @lingshu/db test`） | 仅覆盖 `tenants`/`stores`/`users` 与 `994` 订单三表，**尚未覆盖 995 五张积分表**；**无 995 有效通过结果** | 开发阶段（T2）须补齐 `credit_accounts`/`credit_buckets`/`credit_holds`/`credit_ledger`/`credit_ledger_allocations` 五表的 `lingshu_app` 跨租户 `SELECT/UPDATE/DELETE/INSERT` 拦截用例（见 TC-09） |
| FR-03 / FR-04 / CHG-02：纯领域扣桶规划与预冻结引擎 | [billing.test.ts](../../../packages/billing/src/billing.test.ts)（入口：`pnpm --filter @lingshu/billing test`） | **仅覆盖旧实现**（旧版 `planBucketDeductions`、旧 `BillingService`、内存单层 `createInMemoryHoldAdapter`），不覆盖 `PRIORITY_THEN_FEFO` 整数毛利、回冲规划、来源部分回收保 `ACTIVE`、会计恒等式验算及 `{ avail, ver }` Redis Lua 热闸门；**不能作为 995 有效覆盖** | 开发阶段（T3）重写 `packages/billing` 单测与 Lua 脚本语义测试，并在真库/真 Redis 验收并发与冷启动链路（见 TC-02、TC-03、TC-10） |
| FR-02 ~ FR-10 / AC-01 ~ AC-07：积分中心核心服务、三大守护任务、双端 HTTP API 与审计 | 尚无对应测试文件（现有 [api.test.ts](../../../apps/api/src/api.test.ts) 与 [order-center.integration.test.ts](../../../apps/api/src/order-center.integration.test.ts) 未覆盖积分域） | **0 覆盖** | 开发阶段（T4 ~ T7）需新增路由/服务测试与 `credit.integration.test.ts`（PG16 + Redis 7 真库高并发与红队集成测试），并由下方 TC-01 ~ TC-10 验收业务闭环 |

## 待验业务用例

### TC-01：属性驱动发分、透支自动先还债、幂等重放与外部事务协作

- 关联需求：[PRD.md AC-01](../spec/PRD.md#ac-01属性驱动发放透支自动先还债与外部事务协作)（FR-01, FR-02, BR-01, BR-05, BR-09）
- 前提与数据：PG16 + Redis 7 测试环境已就绪；测试租户 A 账户处于 `ACTIVE` 状态且已有 `overdraftPoints = 30` 透支负债、可用桶余额 `0`；准备 1 个正常提交的外部业务事务 `tx1` 与 1 个主动回滚的外部业务事务 `tx2`。
- 操作步骤：
  1. 在外部事务 `tx1` 内调用积分发放入口，为租户 A 发放 `100` 点（`bucketCategory='SUBSCRIPTION'`、`priority=2`、`unitValueMicros=1000`、`sourceDomain='subscription'`、`sourceRefId='ord_1'`、`idempotencyKey='grant_key_1'`），提交 `tx1` 后执行返回的提交后缓存同步回调。
  2. 以相同 `idempotencyKey='grant_key_1'` 与完全一致的参数重放 1 次发放请求。
  3. 以相同 `idempotencyKey='grant_key_1'` 但不同点数（如 `200` 点）再次发起发放请求。
  4. 在外部事务 `tx2` 内为租户 A 发起新的 `50` 点发放，随后主动回滚 `tx2`（不执行提交后回调）。
- 预期结果：
  1. `tx1` 提交后：租户 A 的 `30` 点透支负债自动清零（`overdraftPoints=0`）并生成 1 条 `OVERDRAFT_REPAY`（`+30`）流水；剩余 `70` 点新建 `ACTIVE` 积分桶，生成 1 条 `GRANT`（`+70`）流水及对应分摊明细；账户余额与 Redis 可用余额均为 `70`。
  2. 同参重放返回原始发分结果（含原桶 ID 与原记账快照），不重复还债、不重复建桶、余额仍为 `70`。
  3. 同键异参请求被拒绝并返回 `409` 幂等冲突错误，账户与流水无变更。
  4. `tx2` 回滚后：PG 账本、积分桶与 Redis 可用余额均无脏数据，余额仍保持 `70`。
- 验证方式与证据：PG16 + Redis 7 真库集成测试（`credit.integration.test.ts`）；保留账本流水、分摊记录与 Redis 余额断言结果。
- 清理：测试结束清理测试租户 A 账本记录与 Redis 键。

### TC-02：双层并发防穿仓预冻结、释放回补与 Redis 冷启动自愈（含负余额透支防穿仓）

- 关联需求：[PRD.md AC-02](../spec/PRD.md#ac-02双层并发防穿仓预冻结与-redis-冷启动自愈含负余额透支防穿仓)（FR-03, BR-02, BR-09, NFR-01, NFR-04）
- 前提与数据：PG16 + Redis 7 测试环境；租户 A 有效桶可用余额 `1,000` 点、无透支；租户 B 桶余额 `0`、已透支 `overdraftPoints = 40`（应急透支上限 `50`）；先清空 Redis 缓存模拟冷启动/驱逐。
- 操作步骤：
  1. 在 Redis 为空状态下，对租户 A 同时并发发起 `15` 笔 `100` 点的预冻结请求（各自携带唯一幂等键）。
  2. 从租户 A 成功的预冻结单中任选 `2` 笔执行释放操作；再对其中已释放的 1 笔重复执行释放。
  3. 在 Redis 为空状态下，对租户 B 发起 `1` 笔 `20` 点、允许透支（上限 `50`）的预冻结请求；再发起 `1` 笔 `10` 点、允许透支（上限 `50`）的预冻结请求。
  4. 验证防刷爆上限：对单一租户发起超出单笔上限或超出并发在途冻结数上限的预冻结请求。
- 预期结果：
  1. 租户 A 触发冷启动回填 `1,000`（无误拒），`15` 笔并发恰有 `10` 笔成功、`5` 笔返回 `402` 余额不足（零穿仓），PG 在途冻结总额 `heldPoints = 1,000`，Redis 可用余额 `0`。
  2. 释放 `2` 笔后，`heldPoints` 降至 `800`，Redis 可用余额恢复为 `200`；重复释放幂等返回成功且不重复加回余额。
  3. 租户 B 冷启动回填带符号净可用额 `-40`（未被截断为 `0`）；`20` 点请求因 `-40 - 20 < -50` 被拒绝并返回 `402`；`10` 点请求因 `-40 - 10 >= -50` 允许通过。
  4. 超出单笔或并发在途上限的请求被明确拦截（单租户并发在途超限返回 `429`），不产生脏冻结记录。
- 验证方式与证据：PG16 + Redis 7 并发与 `FLUSHDB` 集成测试；保留并发成功/拒绝计数、PG 快照与 Redis 键值断言；另附热路径 Redis 命中场景耗时观测（NFR-04）。
- 清理：清理测试租户 A、B 数据与 Redis 键。

### TC-03：跨桶优先级/FEFO 分摊结算、精确毛利、实耗超预估入透支与超时迟到结算

- 关联需求：[PRD.md AC-03](../spec/PRD.md#ac-03跨桶优先级fefo-分摊结算实耗超预估与超时迟到结算late-commit)（FR-04, BR-03, BR-04, BR-05）
- 前提与数据：租户 A 拥有 3 个有效桶：桶 1（`priority=1`、临期、余 `40`、单价 `0`）、桶 2（`priority=2`、10 天后到期、余 `100`、单价 `1,000` 微元）、桶 3（`priority=3`、永不过期、余 `200`、单价 `1,200` 微元）；存在 1 笔在途冻结 `H1(100)`、1 笔在途冻结 `H2(190)`、1 笔已超期被扫表置为 `EXPIRED` 的旧冻结 `H3(10)`，以及 1 笔已释放的冻结 `H4(20)`。
- 操作步骤：
  1. 对 `H1(100)` 执行结算，实耗 `150` 点；随后以相同 `150` 点重放 1 次，再以不同实耗 `120` 点重放 1 次。
  2. 对 `H2(190)` 执行结算，实耗 `220` 点（超出当前剩余总余额 `190` 点）。
  3. 对已 `EXPIRED` 的 `H3(10)` 执行迟到结算，实耗 `10` 点。
  4. 对已 `RELEASED` 的 `H4(20)` 执行结算，实耗 `10` 点。
  5. 另准备 1 笔在途冻结 `H5(10)` 执行实耗 `0` 点结算。
- 预期结果：
  1. `H1` 按优先级与 FEFO 跨 3 桶扣减 `40 / 100 / 10`，生成 3 条分摊明细，折算收入精确为 `112,000` 微元（`40×0 + 100×1,000 + 10×1,200`）；同实耗重放幂等返回原结果及分摊明细，异实耗重放返回 `409` 幂等冲突。
  2. `H2` 扣尽桶 3 剩余 `190` 点后，差额 `30` 点自动记入 `overdraftPoints = 30`（真实消耗不丢账），并输出 `HIGH` 级告警日志。
  3. `H3` 迟到结算成功补扣 `10` 点（透支增至 `40`），状态置为 `COMMITTED` 且标记 `lateCommitted=true`，输出 `WARN` 告警日志，且**不重复扣减 `heldPoints`**。
  4. `H4` 结算被拒绝并返回 `409`（冻结已释放）。
  5. `H5` 实耗 `0` 点结算成功释放 `10` 点冻结额且不扣减桶余额。
- 验证方式与证据：PG16 + Redis 7 真库集成测试 + 结构化日志断言；保留分摊明细、折算收入、透支快照与告警日志证据。
- 清理：清理测试租户 A 数据与 Redis 键。

### TC-04：一步直扣（Consume Direct）与低余额预警钩子隔离

- 关联需求：[PRD.md FR-04 / FR-10](../spec/PRD.md#41-新增需求)（BR-03, BR-05, BR-09）
- 前提与数据：租户 A 有效余额 `150` 点，配置低余额预警阈值为 `100` 点，并注册一个会故意抛出异常的低余额监听器用于验证故障隔离。
- 操作步骤：
  1. 对租户 A 调用一步直扣消耗 `80` 点（不允许透支），观察余额变动、流水与低余额监听器触发情况。
  2. 再发起 `100` 点不允许透支的一步直扣请求。
  3. 发起 `100` 点允许透支（上限 `50`）的一步直扣请求。
- 预期结果：
  1. 一步直扣成功扣减 `80` 点（余 `70` 点，跌破 `100` 点阈值），生成 `CONSUME` 流水与分摊明细，同步刷新 Redis；低余额预警监听器在提交后异步触发，其抛出的异常被捕获记日志，**不影响主扣费成功返回**。
  2. 不允许透支的 `100` 点直扣被拒绝并返回 `402` 余额不足，余额保持 `70` 点。
  3. 允许透支的 `100` 点直扣成功扣尽 `70` 点并将 `30` 点记入 `overdraftPoints`，Redis 净可用同步为 `-30`。
- 验证方式与证据：PG16 + Redis 7 集成测试 + 监听器调用与异常日志断言。
- 清理：清理测试租户 A 数据与 Redis 键。

### TC-05：消费故障精准回冲（原桶恢复 + 7 天补偿桶 + 原透支抵扣与连续部分回冲）

- 关联需求：[PRD.md AC-04](../spec/PRD.md#ac-04消费故障精准回冲原桶--7-天补偿桶--原透支冲减)（FR-05, BR-06）
- 前提与数据：租户 A 存在 1 笔 `CONSUME` 流水共扣 `130` 点：桶 1 扣 `40` 点（现已过期）、桶 2 扣 `60` 点（仍有效，当前已耗尽为 `DEPLETED`）、原透支 `overdraftDelta = 30`；后续已有充值还清了 `10` 点透支，故当前账户 `overdraftPoints = 20`。另准备 1 笔跨两桶的 `100` 点消费流水用于连续部分回冲验证，以及 TC-03 中实耗 `0` 点的消费流水。
- 操作步骤：
  1. 对 `130` 点消费流水发起全额回冲（`130` 点）。
  2. 对同一流水再次尝试额外回冲 `10` 点。
  3. 对 `100` 点消费流水先后发起两次 `50` 点部分回冲，核对分摊退回顺序的确定性。
  4. 对实耗 `0` 点的消费流水发起不传回冲点数的回冲请求。
- 预期结果：
  1. 桶 2 恢复 `+60` 点且状态由 `DEPLETED` 恢复为 `ACTIVE`；当前 `overdraftPoints` 由 `20` 冲减归零；原桶已过期的 `40` 点与已还清透支的 `10` 点共 `50` 点归集新建 `1` 个 7 天有效、`priority=1`、`refundable=false` 的 `COMPENSATION` 补偿桶；写入 `REFUND` 流水与分摊明细，Redis 精准同步。
  2. 超额回冲被拒绝并返回 `409`（超出原消耗可退额）。
  3. 两次 `50` 点部分回冲按确定性分摊顺序精确退回对应原桶，累计退满 `100` 点且不重复退同一分摊行。
  4. 对 `0` 点消耗发起回冲被拒绝并返回 `409`，不产生 0 点空回冲流水。
- 验证方式与证据：PG16 + Redis 7 真库集成测试；保留回冲后各桶状态、补偿桶属性、透支余额与流水明细断言。
- 清理：清理测试租户 A 数据与 Redis 键。

### TC-06：来源批次双模式回收（还债防错配、受在途冻结约束部分回收与 0 点幂等留痕）

- 关联需求：[PRD.md AC-05](../spec/PRD.md#ac-05来源批次双模式回收含自动还债防错配)（FR-06, BR-07, BR-09）
- 前提与数据：
  - 场景 A：租户 A 原有 `30` 点透支债，通过来源 `('order', 'ord_repay_1')` 发放 `1,000` 点（`30` 点自动还债，`970` 点入桶未用）；租户 A 另有无关赠分桶 `500` 点。
  - 场景 B：租户 B 通过来源 `('order', 'ord_hold_1')` 发放 `1,000` 点入桶，当前存在在途冻结 `HELD = 600` 点（净可用 `400` 点）。
  - 场景 C：租户 C 通过来源 `('order', 'ord_zero_1')` 发放 `100` 点且已全部消耗完毕（剩余 `0` 点）。
- 操作步骤：
  1. 场景 A：先以 `STRICT_FULL` 模式按来源 `ord_repay_1` 发起回收；再以 `REVOKE_REMAINING` 模式按来源 `ord_repay_1` 发起回收。
  2. 场景 B：以 `REVOKE_REMAINING` 模式按来源 `ord_hold_1` 发起回收，随后校验三项会计恒等式。
  3. 场景 C：以 `REVOKE_REMAINING` 模式按来源 `ord_zero_1` 发起回收（幂等键 `rvk_zero_1`），随后分别用同参和异参重放 `rvk_zero_1`。
- 预期结果：
  1. 场景 A：`STRICT_FULL` 因该批次已用于还透支债（`30 > 0`）返回 `409` 且零变更；`REVOKE_REMAINING` 仅回收桶内 `970` 点并置该桶为 `REVOKED`，返回 `revokedPoints=970`、`unrecoverablePoints=30`，无关赠分桶 `500` 点完好无损，Redis 精确扣减 `970`。
  2. 场景 B：仅安全回收 `400` 点，目标桶剩余 `600` 点且**保持 `ACTIVE` 状态**（不误置 `REVOKED` 归零），返回 `revokedPoints=400`、`unrecoverablePoints=600`，三项会计恒等式全部成立，后续 `600` 点在途冻结可正常结算不产生虚假透支。
  3. 场景 C：返回 `revokedPoints=0` 且写入 1 条 `0` 点 `REVOKE` 留痕流水；同参重放幂等返回，异参重放返回 `409` 幂等冲突。
- 验证方式与证据：PG16 + Redis 7 真库集成测试；保留返回字段、桶状态、无关桶快照及恒等式校验结果。
- 清理：清理测试租户 A、B、C 数据与 Redis 键。

### TC-07：三大后台守护任务自愈闭环（超时冻结回收、到期桶核销、PG↔Redis 对账纠偏）

- 关联需求：[PRD.md AC-06](../spec/PRD.md#ac-06三大守护任务超时-hold-回收过期桶核销pgredis-对账自愈)（FR-07, BR-02, BR-09, NFR-01, NFR-03）
- 前提与数据：租户 A 有 1 笔已过 `expiresAt` 的 `HELD` 冻结单（`100` 点）、1 个已到期但仍为 `ACTIVE` 且余 `200` 点的积分桶、1 个未到期有效桶（`500` 点）；人为篡改 Redis 租户 A 可用余额制造 `+500` 点漂移。
- 操作步骤：
  1. 触发超时冻结回收守护任务（`hold-expiry`），观察冻结单状态与账户 `heldPoints`。
  2. 触发到期桶核销守护任务（`bucket-expiry`），观察到期桶状态、账户余额与 `EXPIRE` 流水。
  3. 再次篡改 Redis 租户 A 可用余额制造漂移，随后触发对账自愈守护任务（`reconciliation`）。
  4. 校验对租户 A 重复执行上述三项任务的幂等性（无额外释放或重复核销）。
- 预期结果：
  1. 超时冻结单置为 `EXPIRED`，`heldPoints` 精确释放 `100` 点，Redis 余额同步回升。
  2. 到期桶剩余点数归零、状态置为 `EXPIRED`，生成 `-200` 点的 `EXPIRE` 流水与分摊明细，账户余额精确扣减 `200` 点。
  3. 对账任务校验三项 PG 会计恒等式通过，检出 Redis 漂移并输出 `HIGH` 级结构化告警日志，随后自动以 PG 真相将 Redis 重建为 `500` 点。
  4. 重复执行三大任务无副作用、不产生重复流水或无效缓存覆写。
- 验证方式与证据：PG16 + Redis 7 真库集成测试（同步覆盖管理端应急触发入口 `POST /api/v1/admin/credits/jobs/:jobName/run`）；保留任务返回统计、流水、Redis 纠偏前后值与 `HIGH` 告警日志。
- 清理：清理测试租户 A 数据与 Redis 键。

### TC-08：账户风控冻结语义、管理端防穿仓人工调账与审计留痕

- 关联需求：[PRD.md AC-07](../spec/PRD.md#ac-07账户风控冻结语义管理端防穿仓调账与-rbacrls-隔离)（FR-09, BR-05, BR-08, BR-10, NFR-03）
- 前提与数据：租户 A 有效桶余额 `1,000` 点、在途 `HELD` 冻结 `800` 点（净可用 `200` 点）；具备平台管理员账号（`platform_admin`，拥有 `admin.billing.adjust`）。
- 操作步骤：
  1. 管理员通过管理端接口将租户 A 积分账户状态切换为 `FROZEN`（填写原因）。
  2. 在 `FROZEN` 态下，依次验证：发起新 `holdCredits`、发起新 `consumeDirect`、对既有在途冻结执行 `commitHold`/`releaseHold`、以及执行 `grantCredits`。
  3. 管理员将租户 A 账户解冻恢复为 `ACTIVE`。
  4. 管理员分别发起 `-500` 点（超出净可用 `200` 点）与 `-100` 点（不超过净可用）负向调账。
  5. 制造租户 A 存在 `30` 点透支后，管理员发起 `+100` 点正向调账；再以相同幂等键尝试发起 `-50` 点负向调账。
  6. 管理员触发单租户对账重建接口 `POST /api/v1/admin/credits/accounts/:tenantId/reconcile`。
- 预期结果：
  1. 账户状态变为 `FROZEN`，记录冻结原因与时间，并写入 `audit_logs`。
  2. `FROZEN` 态下新 `holdCredits` 与 `consumeDirect` 均被拦截返回 `403`（账户已冻结）；既有在途 `commitHold`/`releaseHold` 与 `grantCredits` 正常放行不死锁。
  3. 解冻成功并写入 `audit_logs`。
  4. `-500` 负向调账被拦截返回 `409`（余额不足防穿仓），余额不变；`-100` 负向调账成功扣桶、写 `ADJUST` 流水与分摊明细、同步 Redis 并写 `audit_logs`。
  5. `+100` 正向调账自动先还 `30` 点透支债（写 `OVERDRAFT_REPAY` 流水），剩余 `70` 点建桶并写 `ADJUST` 流水（而非 `GRANT`）及 `audit_logs`；同键发起负向调账返回 `409` 幂等冲突。
  6. 单租户对账重建成功返回恒等式校验与缓存重建结果，并写 `audit_logs`。
- 验证方式与证据：PG16 + Redis 7 真库集成测试 + 管理端 HTTP API 测试；保留响应码、`audit_logs` 审计记录与流水 `entryType` 断言。
- 清理：清理测试租户 A 数据、审计记录与 Redis 键。

### TC-09：商家端只读视图、跨模块只读查询与三域 API / RBAC / PG FORCE RLS 多租户硬隔离

- 关联需求：[PRD.md AC-07](../spec/PRD.md#ac-07账户风控冻结语义管理端防穿仓调账与-rbacrls-隔离)（FR-08, FR-09, BR-10, NFR-02）
- 前提与数据：PG16 非超级用户 `lingshu_app`（`NOBYPASSRLS`）连接环境；预置租户 A 与租户 B 的积分账户、积分桶（含 7 天内即将过期桶与已过期未核销桶）、在途冻结、复式流水与 1:N 分摊明细；准备 4 类角色会话：租户 A `tenant_owner`、租户 A `store_manager`、租户 A `store_operator`、平台管理员 `platform_admin`。
- 操作步骤：
  1. 使用租户 A 的 `tenant_owner` 与 `store_manager` 分别调用 `/api/v1/merchant/credits/summary`、`/buckets`、`/ledger`；核对概览是否实时剔除已过期未核销桶并汇总未来 7 天临期点数，流水是否携带 1:N 分摊明细。
  2. 使用 `store_operator` 调用 `/api/v1/merchant/credits/summary`，使用 `tenant_owner` 越权调用 `/api/v1/admin/credits/accounts` 与 `/api/v1/admin/credits/adjust`。
  3. 使用 `platform_admin` 跨租户检索 `/api/v1/admin/credits/accounts`、`/buckets`、`/ledger`、`/holds`。
  4. 通过跨模块只读端口查询租户 A 指定来源批次消耗情况（含已发放、已还透支、已消耗与剩余点数），以及从未初始化过积分账户的新租户 C 概览。
  5. 数据库层 RLS 隔离验证：以 `lingshu_app` 角色在租户 A 事务中不带 `WHERE` 裸查五张积分表，并尝试 `UPDATE`/`DELETE` 租户 B 记录及跨租户 `INSERT` 租户 B 记录。
- 预期结果：
  1. `tenant_owner` 与 `store_manager` 均可正常查询本租户数据；概览实时剔除已过期未核销桶并准确返回未来 7 天临期总额，流水含完整 1:N 分摊明细，且绝不包含租户 B 任何记录。
  2. `store_operator` 访问商家端积分接口被拒（`403`）；商家角色访问管理端积分接口被拒（`403`）。
  3. `platform_admin` 可跨租户检索账户、桶、流水与在途 Hold。
  4. 批次消耗只读查询准确反映历史发分、还债、消耗与余量；未初始化租户 C 返回零值视图且**不隐式写库**。
  5. PG `FORCE RLS` 严密拦截：租户 A 事务裸查仅可见租户 A 行；对租户 B 记录的 `UPDATE`/`DELETE` 影响行数为 `0`；跨租户 `INSERT` 被 `WITH CHECK` 直接拒绝报错。
- 验证方式与证据：HTTP API 权限集成测试 + `packages/db/src/rls.integration.test.ts` 真库 RLS 测试；保留各角色 HTTP 状态码、返回 DTO 与 `lingshu_app` 角色校验断言。
- 清理：清理测试租户 A、B、C 数据。

### TC-10：缓存并发乱序同步与冷启动并发入账自愈（防 402 误拒红队场景）

- 关联需求：[PRD.md AC-02](../spec/PRD.md#ac-02双层并发防穿仓预冻结与-redis-冷启动自愈含负余额透支防穿仓)（FR-03, BR-02, NFR-01；回应 [design_review.md P0-1 / P0-2](../review/design_review.md#21-p0-阻断级发现必须修复后复评)）
- 前提与数据：PG16 + Redis 7 测试环境；租户 A 初始余额 `100` 点。
- 操作步骤：
  1. **乱序覆写防护**：模拟先提交扣费（提交后余额 `0`、较低账户版本号）的缓存同步延迟到达，晚于后提交的 `+500` 点发分（提交后余额 `500`、较高账户版本号）写入 Redis；随后立即发起 `1` 笔 `100` 点预冻结。
  2. **冷启动并发入账防护**：清空 Redis 后，模拟冷启动回填读到旧快照 `100` 点，在其写回 Redis 前有一笔并发 `+500` 点发分完成提交并写入 Redis `600` 点，随后冷启动回填继续执行；再发起 `1` 笔 `200` 点预冻结。
- 预期结果：
  1. 较低版本号的旧余额快照 `0` 被缓存版本守卫忽略，Redis 保持 `500` 点，后续 `100` 点预冻结成功通过（无 402 误拒）。
  2. 冷启动回填检测到缓存键已存在而放弃覆写，Redis 保持 `600` 点，后续 `200` 点预冻结成功通过。
- 验证方式与证据：PG16 + Redis 7 红队集成测试（`credit.integration.test.ts`）；保留版本号对比、Redis 最终值与预冻结成功断言。
- 清理：清理测试租户 A 数据与 Redis 键。

## 待确认与补齐事项

1. **编码期两项非阻断微调确认（来源：[design_review.md §0](../review/design_review.md#0-复评结论2026-12-02)）**：
   - `revokeBySource` 在 0 点回收且未发生到期桶懒核销时，跳过以旧版本号刷 Redis（避免无效写）；
   - `adjustCredits` 负向分支校验幂等键时覆盖同键正负调账冲突检测（对应 TC-08 步骤 5 预期 `409`）。
2. **NFR-04 性能观测口径待确认**：
   - PRD 要求单次 `holdCredits` 热路径在 Redis 命中场景下 `P99 < 20ms`（不含外部业务 I/O）；验收前需确认本地/CI 基准测试的并发度与样本量（例如单租户连续 `200` 次或 `10` 并发累计 `500` 次），以避免机器抖动造成判定歧义。
3. **开发阶段必须补齐的自动化测试缺口（T2 ~ T7 实施交付）**：
   - `packages/db/src/db.test.ts` 与 `packages/db/src/rls.integration.test.ts`：覆盖 `0007_credit_center.sql` 五表中文注释/无外键校验及 `lingshu_app` 跨租户 `FORCE RLS` 隔离（T2）；
   - `packages/billing/src/billing.test.ts`：替换为新领域纯函数（`PRIORITY_THEN_FEFO`、整数毛利溢出防护、回冲规划、来源部分回收保 `ACTIVE`、恒等式验算）与 Redis Lua `{ avail, ver }` 热闸门单测（T3）；
   - `apps/api/src/modules/credit/credit.integration.test.ts`：覆盖全部 TC-01 ~ TC-10（含 AC-01 ~ AC-07 与 4 项红队用例），同步覆盖 `tenant.repository.ts` 两处受迁移影响的余额查询（T7）。
4. **提测与验收执行前置环境清单**：
   - PG16 实例（含普通超级用户迁移连接 `TEST_DATABASE_URL` 与非超管 `lingshu_app` 连接 `TEST_RLS_DATABASE_URL`，且已执行 `pnpm db:migrate` 至 `0007_credit_center.sql`）；
   - Redis 7 实例（`TEST_REDIS_URL`，支持测试库 `FLUSHDB` 模拟冷启动）；
   - 测试种子账号与角色会话：`tenant_owner`、`store_manager`、`store_operator`（分属租户 A/B）与 `platform_admin`（含 `admin.billing.adjust`）；
   - 全仓四项 L3 门禁命令可执行并全绿：`pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints`（NFR-05）。

## 执行结果（2026-12-03 PG 17.12 + Redis 7.4.12 真机验收）

- **测试环境**：
  - 数据库：`pgvector/pgvector:pg17`（实测 `PostgreSQL 17.12`，容器 `lingshu-postgres`，端口 `5432`），以 `postgres` 执行 `pnpm db:migrate`（`0001` ~ `0007_credit_center.sql` 全部成功），业务与集成测试统一使用非超管受限角色 `lingshu_app`（`NOBYPASSRLS`）；
  - 缓存：`redis:7-alpine`（实测 `Redis 7.4.12`，容器 `lingshu-redis`，端口 `6379`）；
  - 代码基线：`dc8faa8` + 新增真机集成套件 [credit.pg-redis.integration.test.ts](../../../apps/api/src/modules/credit/credit.pg-redis.integration.test.ts) 与 `docker-compose.yml`（PG17 配置）。

| 用例 / 套件 | 结果 | 实测证据 |
|---|---|---|
| TC-01（发分、先还债、外部 PG `tx` 提交与主动回滚零脏数据） | **通过** | `credit.pg-redis.integration.test.ts` 真机执行 `withTenantTransaction` 外部 `tx1` 提交与 `tx2` 主动抛错回滚，PG 余额与 Redis 均保持 `70`，`reconcileAccount` 恒等式 `true` |
| TC-02 & NFR-04（Redis 7 `FLUSHDB` 冷启动自愈、15 并发防穿仓、余额归零幂等重放、热路径 P99） | **通过** | 真机 `FLUSHDB` 后 15 并发 `hold(100)` 恰 10 成功 / 5 返回 `402`；余额归零同键重放返 `replayed=true`；租户 B 回填 `-40` 拦截 `20` 放行 `10`；50 次真实 Redis Lua `tryHold` P99 `< 20ms` |
| TC-03（跨桶 `PRIORITY_THEN_FEFO` 整数毛利、实耗超预估入透支、超时 Late Commit） | **通过** | `credit.pg-redis.integration.test.ts` + `credit.integration.test.ts` 实测 `revenueCnyMicros = 112,000`、Late Commit `lateCommitted=true` 且不重复扣 `heldPoints` |
| TC-04（一步直扣与低余额钩子异常隔离） | **通过** | `CONSUME_DIRECT` 监听器主动抛错被捕获隔离，主扣费成功落库 |
| TC-05（消费回冲原桶恢复 + 7 天补偿桶 + 透支冲减） | **通过** | 真机回冲 `150` 点（过期原桶 `40` 进补偿桶 + `110` 恢复原桶）与 `credit.integration.test.ts` 连续部分回冲/透支冲减均通过 |
| TC-06（来源双模式回收与部分回收保 `ACTIVE`） | **通过** | 受在途 Hold 约束部分回收后三项会计恒等式成立 |
| TC-07（超时 Hold 回收、到期桶核销、Redis 漂移对账自愈） | **通过** | 真机 `holdExpirySweepJob`（1 笔）、`bucketExpirySweepJob`（88 点）、`reconciliationJob`（检出 1 处漂移并自动纠偏、0 异常）全绿 |
| TC-08（风控冻结语义、防穿仓调账与审计） | **通过** | 真机 `FROZEN` 拦截新 `hold`（`403 CREDIT_ACCOUNT_FROZEN`），解冻后正向调账与对账写 `audit_logs` 全通过 |
| TC-09（双端只读视图、RBAC 与 PG17 5 表 `FORCE RLS` 硬隔离） | **通过** | `packages/db/src/rls.integration.test.ts`（`8 passed (8)`，0 跳过）实测 `lingshu_app` 拦截 5 张积分表跨租户 `SELECT/UPDATE/DELETE/INSERT`；双端 HTTP 路由与 RBAC 鉴权通过 |
| TC-10（真实 Redis 7 Lua `{ avail, ver }` 版本守卫与 `seedIfAbsent`） | **通过** | 真实 Redis 7 实测旧版本乱序 `syncAvailable` 返回 `false`、`seedIfAbsent` 不覆盖已存在 key |
| 全仓门禁（NFR-05） | **通过** | `@lingshu/shared` (9/9)、`@lingshu/billing` (13/13)、`@lingshu/db` (8/8)、`@lingshu/api` (41/41 + `typecheck`)、`pnpm check:constraints`（SQL: 7, TS: 190, UI: 63）全部零失败、零跳过通过 |
