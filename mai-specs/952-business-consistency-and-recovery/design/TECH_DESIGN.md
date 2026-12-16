# 952 核心业务结果一致性与异常恢复

[返回 BRIEF](../BRIEF.md) · standard · [标准模板](../../_templates/TECH_DESIGN.tmpl.md) · 2026-12-15 · 修订版 2 · [评审记录](../review/design_review.md)

## 需求依据与验收

[PRD v2](../spec/PRD.md) §6、§9 为唯一规则与验收源，交互见[原型](../spec/prototype/index.html)。按[审查材料](../context/system-review-2026-12-14.md)复查 fd3c249 加当前工作区。以下为拟议增量，代码片段为未编译的 TypeScript 设计示意，省略工厂、Zod 校验及日志样板。

## 1. 方案概述

一次恢复只补缺少的结果。订单服务确认渠道事实，订阅服务重建权益，积分服务认定净扣，任务进程只调这些服务。保持模块化单体和现有 PG、Redis、BullMQ，不新增跨域事务框架。单一失败状态无法表达钱已退但权益未回收，重跑整个动作会产生第二笔外部请求。

```mermaid
flowchart LR
  accTitle: 业务写入和恢复边界
  A[管理员] --> O[订单服务]
  O --> P[支付适配器]
  P -->|通知或查询| O
  O -->|已退款| S[订阅权益]
  R[运行时] --> C[积分服务]
  K[知识库] --> C
  J[任务进程] -->|查单| O
  J -->|补权益| S
  J -->|查流水| C
  J -->|补投| K
```

评审优先看三处竞态。试算与消费共用账户锁，确认与回调共享支付额度，费用截止与回执共享冻结行。Redis 锁缩小竞争，最终以 PG 唯一约束和条件更新为准。外部请求一律在事务外。

## 2. 数据结构与写入责任

下列新增表均有 id 主键、tenant_id、创建与更新时间。唯一键默认带租户，逻辑关联列单独补索引，启用 RLS，无物理外键，迁移逐表逐列写中文 COMMENT。金额 bigint 微元，积分沿现有整数单位，时间 timestamptz。快照带 schemaVersion，未知版本只读。

|归属与拟变更|最少持久字段与约束|为何需要|
|---|---|---|
|订单 orders.bizSnapshot 扩展|购买条款版本、月季价、当期成交、基础与额外额度、赠分折价、周期锚点、特惠及履约凭据引用|购买确认之前展示并固定，目录调价不影响重算|
|订阅新增 subscription_segments|order_id、期序、plan、start_at、end_at、anchor、state、revision、受理计划、暂停起点。订单和期序唯一，按租户和起点检索|当前 subscriptions 只投影有效档位和期限，无法表达中间撤销|
|订阅新增 segment_sources|segment_id、来源 payment_id、父来源、贡献额、转出现金上限、基础或增量批次引用。按来源路径唯一|保留每次升级的价值流，防止多次抵扣重获优惠|
|订阅新增 refund_plans|mode、scope、cutoff、expires_at、floor_micros、facts_hash、逐笔分配、状态、revision、操作者、原因、idempotency_key 唯一。状态和到期时间索引|试算、预约与多笔支付共用一份确认记录。段上另设预约引用，条件更新保证同段一份|
|订单 refund_orders 与 subscription_refund_records|前者增 plan_id、顺序、依赖、分配快照、dispatch_state、reserved_micros、派发时间、版本，沿用 outRefundNo 与租户幂等唯一键。后者记录回收状态、差异、补偿区间及复核凭据，退款和段组合唯一|逐笔资金与逐段权益可独立恢复，未派发的计划份额也占额度|
|积分 credit_holds 扩展|动作引用、派发时刻、最后存活凭据、待核原因、首次未知时间、绝对截止、可信证据引用和收到时间、费用决议，待核截止部分索引|区分普通租期和待核期限，复用 creditLedgerAllocations 查批次|
|运营新增 recovery_cases 与 recovery_events|类型、对象、首次发现、最近核验、负责人、截止、状态、轮次、revision。类型和对象唯一。事件按案件、轮次和序号唯一，动作键在案件内跨轮唯一，保存请求摘要及结果，追加动作、证据引用、复核及升级|队列里不存在的对象也能追踪，复发不覆盖历史|

```mermaid
erDiagram
  accTitle: 退款计划与服务段来源
  REFUND_PLANS ||--o{ REFUND_ORDERS : "逐笔占额"
  SUBSCRIPTION_SEGMENTS ||--|{ SEGMENT_SOURCES : "追溯支付"
  REFUND_PLANS {
    uuid id PK "计划"
    uuid tenant_id "租户"
    text idempotency_key UK "租户内唯一"
    timestamptz cutoff "计价截止"
  }
  REFUND_ORDERS {
    uuid plan_id "逻辑关联计划"
    text out_refund_no UK "渠道单号"
  }
  SUBSCRIPTION_SEGMENTS {
    uuid id PK "服务段"
    int revision "版本"
  }
  SEGMENT_SOURCES {
    uuid segment_id "所属段"
    uuid payment_id "原支付"
    bigint cash_cap_micros "现金上限"
  }
```

## 3. 退款计算与提交

### 3.1 价值计算

新增 packages/billing/src/refund-value.ts。先由订阅服务按订单批量取发分计划、结转、流水分配及冲正。沿来源去重，过期不算消费，抵欠不算可用。应发未发、活动冻结、来源断裂分别返回核查、等待、人工。按北京时间初始锚点加累计月份并钳至月末，区间左闭右开。以下 Q 为 bigint 分子分母，比较用交叉乘法，所有金额到最后一步才取整。

```ts
function monthCharge(m: Month, at: bigint): Q {
  if (at <= m.start) return ratio(0n, 1n)
  if (at >= m.end) return ratio(m.price, 1n)
  const time = ratio(at - m.start, m.end - m.start)
  const usage = m.base === 0n ? ratio(0n, 1n) : ratio(min(m.netUsed, m.base), m.base)
  return scale(maxQ(time, usage), m.price)
}
// 每条记录对应唯一的段、来源路径和支付，输入尚未扣历史
function remaining(r: RangeShare): Q {
  const gross = minQ(r.rawShare, r.inheritedCap)
  return maxQ(ratio(0n, 1n), subQ(gross, ratio(r.returned + r.pending, 1n)))
}
function paymentLimit(rows: RangeShare[], paymentRemaining: bigint): Q {
  return minQ(sumQ(rows.map(remaining)), ratio(max(0n, paymentRemaining), 1n))
}
```

月付取成交价，长期每三个月按 min(季度价, 月费和) 累加，最高实付。有效价值减累计费和月原价乘额外净耗除购买时基础额度，最低零。体验与加油包取实付乘有效未用占比。短期升档撤销取补差乘时间与增量剩余比例较小者，无增量仅看时间。跨期可还原时只退新增现金并恢复未过期原权益。

整体退出以转入贡献加实付为基数重算，按贡献比例拆分，再逐来源截断至继承现金上限。父来源分叉时子上限之和不得超父剩余，按路径汇总复核，不能证明则人工。已撤段剔除。按历史明细 ID 去重，折让归入既退，未派发已占及未知归入在途，成功原子转既退，作废和失败均排除。历史缺拆分依据转人工。先逐范围 remaining，再按原支付调用 paymentLimit。paymentRemaining 从实付独立减全支付既退和在途，只作比较。联合尾差建议按未取整合计向下到分，按余数降序、支付时间、支付 ID 分配整分，仅补不突破现金和支付硬上限的份额，不能分配则展示差异转核算。例 1751.20 转入仍限 1711.40，加 500 最多退 2211.40。

### 3.2 接口与事务

扩展 admin-subscription.routes.ts 的 POST /subscriptions/refunds/preview，严格输入预览幂等键、目标租户、主订单、请求段 ID、方式，预约另传目标服务期 ID 与可选底线，返回可提交或阻断原因、quoteId、截止与失效时间、来源逐项计算、后购前后对照及各支付金额。共享 DTO 由 packages/shared 导出，金额跨端用十进制整数字符串。最终报价建议有效 5 分钟，服务端时钟判定，试算只保存证据。POST /subscriptions/refunds 接收 quoteId、确认总额、原因、幂等键。标准金额必须精确相等，折让单独指定正额且不超限，不改权益。旧请求缺报价返回重新试算，普通订单入口也必须经 beforeRefundCreate 校验，重复支付原路退单独保留。

|报价状态与事件|锁内校验及迁移|拒绝结果|
|---|---|---|
|首次最终预览 → 已报价|先验管理权。服务端从租户主订单遍历合法抵扣链，核对请求段归属、可退种类、模式与依赖闭包，关联订单仅由系统推导。立即退在事实锁齐后取 PG clock_timestamp()，预约取所选未来服务月的右边界。底线默认预测额，显式值须非负、精确到分且不超预测|拒绝客户端日期、截止、金额分配、越权段、非法期及模式，无占额或派发|
|已报价 → 已受理或已预约|同一预览键只读原报价，失效须新键。失效时间从生成起算，预约取其与目标截止较早者。确认绑定操作者、租户、订单、方式、底线和范围，重推依赖与服务期，立即退沿用首次截止，另查截至锁内当前的新增事件版本|过期、变化或金额不符要求重报，旧约不变|
|已预约 → 已受理或待复核|到期锁定生效版本，按 §3.3 复算，独立于确认页时限。取消或替换仅对未受理版本条件写|重复到期返回原结果，冲突不占额|
|已受理 → 逐笔处理|仅内部消费已占明细。普通创建入口与 beforeRefundCreate 均查受管类型和计划、支付、金额、状态绑定，拒绝另建。双付仅凭独立重复成功交易及原路余额走专用分支|客户端声明双付或伪造计划均拒绝|

新增同前缀 GET /:planId、POST /:planId/cancel、POST /:planId/recover-entitlements。写入带版本与幂等键，全部复核 admin.orders.manage 及目标租户。商家订单详情只读授权摘要，隐藏渠道凭据。相同键不同请求拒绝，重复同请求优先返回已有结果。

```ts
async function accept(tx: TenantTx, tenantId: TenantId, c: Confirm) {
  await store.lockAccountAndSubscription(tx, tenantId)
  const prior = await store.byKey(tx, tenantId, c.key)
  if (prior) return matchRequestOrConflict(prior, c)
  const q = await store.lockQuoteAndSources(tx, tenantId, c.quoteId)
  if (q.accepted) return matchRequestOrConflict(q, c)
  if (q.expiresAt <= await store.now(tx)) return stale()
  const fresh = await pricing.rebuild(tx, tenantId, q.scope, q.cutoff)
  if (fresh.blocked || fresh.hash !== q.factsHash) return stale()
  if (!validAmount(q.mode, c.amount, fresh.total)) return invalid()
  if (q.mode === 'scheduled') return store.replaceReservation(tx, tenantId, q, c)
  return store.acceptAndReserve(tx, tenantId, q, c)
}
```

refund.service.ts 创建、回调先只读定位，再与确认、查单、发分和消费统一按账户、订阅、段、计划、订单、支付、退款明细、冻结的顺序加锁，同类按 ID 升序，重读归属，移除先锁订单路径。摘要覆盖相关版本、净消费、冻结、抵扣、在途与预约，不含现价。立即退或到期合格后同事务占全部支付额度、标暂停并生成待派发明细，预约仅挂引用，到期才占额。发分、预冻结落库、升级、续费重查相交暂停，拒绝后撤销 Redis 预占。历史可读，独立新购保留。

### 3.3 渠道与权益

```mermaid
sequenceDiagram
  accTitle: 单笔结果丢失后的恢复
  participant W as 任务进程
  participant O as 订单服务
  participant P as 渠道
  participant S as 订阅服务
  W->>O: 条件领取无未决前置的明细
  O->>P: 持久化派发标记后原路退
  W->>P: 超时按原单号查询
  P-->>O: 可信成功
  O->>S: 保存点内回收
  alt 回收冲突
    S-->>O: 回滚保存点并登记待办
    W->>S: 只补权益
  else 已完成
    S-->>O: 返回原凭据
  end
```

沿用 refund.service.ts 的 settleRefundResultLocked、syncRefundStatus 和验签。核对订单、渠道、币种金额及单号，成功不可逆。派发标记后崩溃也只查单，无法证实转人工。渠道 PENDING 与派发状态分列。旧 PENDING 按可能已发处理，禁止补发。

|明细迁移|同事务处理|
|---|---|
|占额 READY → SENT|按计划串行，前置成功且计划有效才条件领取，提交后唯一领取者外调。SENT 未知保留额度，仅按原号查，READY 不查|
|SENT → SUCCEEDED|占额转已退，生成回收凭据或待办。纯折让从受理起跳过暂停、回收与补偿，可正常消费|
|SENT → FAILED|可信终败在原失败早返前登记恢复事件，释放本笔，将本计划全部 READY 条件改 VOID 并释放。重复回调读原结果，矛盾回执转人工|
|部分完成 → 重新核准|已成功不重退，已发未知不释放，重报仅取未完成且无未决的范围。失败或作废独占的段解除暂停并补偿|

共同覆盖同段时等齐成功再回收，部分成功转人工拆分，禁止全段自动恢复或全撤。补办服务只注入权益和只读资金 Port，锁内校验成功及未回收，冲突回滚保存点，事务外刷新缓存。

按仍有效段重投影，撤销对应未用批次及派生结转，冲正检查来源终止标志。后购按原周期前移，保留成交价，锚点跨短月恢复，按段和期序幂等发分。无后购立即关闭付费能力，保留数据、独立包及特惠历史。明确失败按暂停区间并集与实际受损区间交集减已补区间，顺延服务和关联批次，补漏发，不重发整月。新购冲突先恢复可用再核算。

预约修改用版本替换，立即退受理后才撤旧约。生命周期任务先处理更早降档，再复核到期预约，最后发分。同范围且最新正额达到底线才按最新额受理，成功才取消同刻或以后依赖的未付预约。低于底线、范围变动或超时保持服务与应发并通知双方。预约创建即存不可变版本、确认快照、范围摘要与生效区间。改约、取消追加版本。以账户锁内 PG 时间和单调序号记录生效与登记顺序。沿用发分计划、批次分配流水、冲正原单和退款明细，缺历史的段变更、冻结变化、预约与降档在订阅侧追加 segment_events（段、事件类型、前后版本、来源键、有效时间、登记时间、序号，来源键与段及类型唯一）。各域同事务留事实，经公开 Port 批读，禁止用当前余额倒推。

即使到期任务从未启动，也从预约快照回放到截止前已登记且已生效的事件，计足结束月，同刻先核预约，再处理依赖降档及下期发分。随后查至当前锁内序号，单查消费发生记录，冲正不抹除使用，补录跨界、版本断档或缺证转人工并保留应发。原时点合格且之后无新增使用或冲突才按原条件补办，正常发放的未用关联批次随成功回收。新增使用或变更转人工，延迟差额平台承担。

## 4. 执行与费用分离

### 4.1 工具、模型和冻结

packages/capability-hub/src/services/runtime-bridge.service.ts 当前返回 execRes.text，改为向 agent-runtime 的 tool-plane.ts 传递判别联合。工具适配器明确失败优先于正常 HTTP，正文仅供展示。写调用先以租户、原业务动作 ID 创建调用凭据并绑定冻结，条件更新至已派发后才外调。重复请求查原凭据。未派发离线、拒绝、明确失败都释放，已有误扣进入对账，人工调整需 admin.billing.adjust。未知仅查回执，不能查询立即接管。继续对话携带原动作引用，禁止重放旧写操作。

```ts
type Execution =
  | { kind: 'failed' | 'not_sent'; reason: string }
  | { kind: 'unknown'; firstUnknownAt: number }
  | { kind: 'success'; receiptId: string }
type Evidence = { receivedAt: number; result: 'failed' | 'billable'; units: bigint }
function decide(h: PendingHold, now: number, e?: Evidence) {
  if (h.final) return 'read_ledger'
  if (e && e.receivedAt < h.deadline) {
    return e.result === 'failed' || h.platformPaid || e.units === 0n
      ? 'release' : 'settle_by_original_key'
  }
  return now >= h.deadline ? 'release_platform_paid' : 'keep_reserved'
}
```

在 agent-runtime/src/core/durable-types.ts 将 releaseStaleHold 替换为按租户和动作查询的恢复决议，model-recovery.adapter.ts 调积分服务，turn-recovery.ts 消费以下结果。模型与工具都先在 PG 动作凭据写派发时间、执行租约代次与禁止重放标志，才允许请求。输出按动作和递增序号先持久化再推 SSE，恢复只补未归档片段。

|恢复事实|冻结行锁内决议|步骤与历史|
|---|---|---|
|确定未派发且执行租约失效|条件撤销派发资格再释放，旧执行者领取失败|标未发送，可显式新建|
|已派发且执行者仍有效|保留，不按普通冻结租期释放|只读进度|
|已派发失联或中断，费用未决|首次条件写起点和截止，读取原流水及已存证据再执行 decide|保留原动作、部分输出、禁止重放，步骤 WAITING，展示中断或执行未知，不写可重试 FAILED|
|费用已终结|读取原决议与流水，绝不重扣|按执行凭据补历史，模型中断保持中断，外发未知仍 WAITING，独立接管，禁止重发|

明确中断或首次未知用当次数据库记录时间。无事件的崩溃取最后一次可证实调用仍进行中的持久输出或通道响应时刻，无则取派发时刻，作为保守最早界限。普通进程心跳不作证据。失租先锁定旧代次，迟到写入不得移动起点。历史派发不明不推断未发，缺时间以冻结创建时间保守计时并接管。证据先到恢复后到也按原接收时间比较。decide 的时间示意实际用 PG 同精度比较，扫描、主动取消、恢复、普通过期和手动释放均经同一锁内决议，先查原流水，已证实待结不得走无证据分支。现有 Late Commit 入口也必须先读决议，平台承担或已释放的受管动作拒绝补扣，只有期限内已证实待结才允许原键补结。步骤回写按动作版本幂等，跨进程中断可重读决议补写。

credit-hold.service.ts 与过期任务共用判定。首次中断加 24 小时，写工具首次未知加 72 小时。以 PG 持有冻结行锁后首次写入证据的数据库时间为准，保留首条可信结果，矛盾转人工。扫描先读取已存证据，期限内已证实成功即使结算重试跨期也走原键。流水、冻结、决议同事务，扣后失联查原流水。迟到只更新执行事实。派发前绑定动作保护普通租约，失联由任务扫描恢复未知，不能让普通过期任务先释放。Redis 从未结 PG 保留额重建，缓存缺失或版本不符先同步再准入，冻结不计消费。免费调用无冻结仍记录执行。

packages/model-runtime/src/protocols/openai-compat-driver.ts 当前跳过结束标志。改为刷新解码器、处理无换行尾帧、按事件组装增量，分别保存结束原因和可信用量。正常停止且有正文才完整，工具结束还需全部参数解析和 Schema 通过。仅传输结束、空流、错误事件、长度限制、用户停止分别输出 interrupted、empty、error、length、stopped。错误和取消优先，残缺参数整组不执行。stream-pipeline.ts 有输出或派发后禁止自动切换，保存部分正文及终态到会话归档，SSE 与历史同源。中断按请求 ID 匹配可信实际用量及原 MeterKey，估算只预检。渠道未核验默认待核，独立工具单独结算。

guard.service.ts 在授权、审批前检查余额、预算、配额和单次上限，通过审批后重验权限、合规、账户及冻结。仅余额不足且有权者展示充值，预算提示缩小任务，配额提示恢复时间，授权失效重新授权，账户受限联系管理员，冲突看原进度，系统异常刷新。未知金额省略数值，冻结失败禁止派发。

### 4.2 知识库

库行增加 content_revision，重建任务保存 snapshot_revision 和目标版本。发布、替换、删除与整库停用同锁递增，发布若活动指针已变则先补当前索引再提交。重建用一致快照列出有效文档版本与分块 ID，复用现有增量补扫，逐集合核对目标缺项和多项。切换锁库行，限定未删除、旧指针及修订号均匹配，零行则放弃切换，按新快照补缺删旧并重验，整库删除停止。补索引不走内容发布或计费。

kb-reindex.service.ts 切换前校验租户、库、预期旧版本及新索引完整性。PG 条件切换活动指针与旧版本待清理标记同事务，失败保持旧版。清理任务按库和旧版本去重，锁内复查非活动且已退役才删，禁止退役版本再次激活。投递失败只更新清理状态。

kb-ingest.pipeline.ts 按文档版本保存排队时间、领取租期、内容状态及独立计量引用。解析后合规通过才在同事务发布、登记唯一容量变化及结算凭据。费用任务只读计量和原流水，免单写原因。删除立即撤销检索权限并释放容量，计量脱离正文保留。kb-search.service.ts 返回前复查当前门店、活动版本及删除标志。扫描排队和租期失效记录，以稳定任务号补投，消费者按版本和租期条件领取，迟到任务不得发布。新版独立预检。

### 4.3 履约、认证和成员

order-settlement.ts 通过订阅公开服务批量读取实际履约凭据、撤销范围和保留标志。收银台按当前订单，kyb.service.ts 按所有候选取存在性。仅原价大于零且实际履约并保留资格的订单计入。仅人工备注、线下处理或待退款无履约不能开通。全额折让保留资格，全撤排除。核验历史独立，直播与外呼分别查有效套餐、核验、配置、权限、合规。初查失败保留未知，超时按原申请查，撤销重验。

team.service.ts 与 team-member.store.ts 在改密事务内递增凭据版本、撤销旧会话、记录通知待发送。提交后发送短信，按版本回写成功、失败或未知，迟到结果不得覆盖新版本。无明文持久化或自动重置，失败刷新仍可见。auth.service.ts 校验当前版本、启停、门店，缓存延迟时以库为准。

会话、审批、附件与任务绑定租户、成员、凭据版本、授权版本和资源门店。调店、停用、恢复均递增授权版本。服务端在历史恢复与引用展开、SSE 订阅及每批发送前、附件签发与每次取流、审批消费和任务派发前查当前成员与资源范围。批量按租户复验，失败关闭旧连接、遮蔽引用、拒绝下载或阻止派发，提交后广播断连，丢通知仍由发送前复验兜底。外发领取与成员变更同锁串行，核对审批人和执行人、内容版本、合规与预算，外调在提交后。新敏感链接走鉴权代理，禁止返回直签地址。旧直签在原 TTL 内可能有效，切换前撤销旧对象访问或等最长有效期届满再放行，已下载副本无法撤回。

## 5. 对账、权限与界面

第一批开放前先部署 recovery_cases、recovery_events、admin-job.routes.ts 最小查询和动作、管理端待办及 job-worker 补扫。无法查询、明确失败有净扣、回收冲突与待核超期在发现事务内经运营 Port 写案件和通知待发送事件，按类型路由值班负责人和上级，路由缺失阻止对应入口上线。提交后发通知，失败按事件键重试，独立短周期扫描业务凭据找漏，执行未知按动作检索，不依赖未结冻结。日报仅做全量核对。

锁案件后先按动作键比摘要返回历史结果，再验期望轮次及版本，条件更新并追加事件。指派不关闭，复核重读领域凭据，缺证退回。复发按新异常凭据开下一轮，旧凭据重投忽略，首事件固化本轮等待起点，升级按案件、轮次、级别唯一。

job-worker 每日按租户游标分批调用各域异常查询 Port，临近截止和漏投复用生命周期调度，不等待日报。每批建议 100 条，租户并发初值 4，单家失败记录游标单独重试。跨租户枚举只用 PlatformTx 和后缀 Platform 方法，具体业务进入 withTenantTransaction，Store 显式 tenantId: TenantId 和 createTenantScope。Redis 使用 RedisKeys 租户前缀。日志仅记 traceId、tenantId、对象 ID、状态、耗时和原因码。

|按对象去重|判定与复核|处理权限|
|---|---|---|
|支付|已付缺履约且未核清，补后查真实凭据|admin.orders.manage|
|退款|成功应回收缺凭据，排除折让，复查投影|admin.orders.manage|
|工具调用|失败净扣大于零立即提醒，冲正后复查|admin.billing.adjust|
|动作或文档版本|成功应收无流水，排除免单，查原键|计费调整同上|
|冻结|按实际截止核对释放或已证实待结|计费调整同上|
|文档和退役版本|查 PG 排队超时含漏投，清理另计|admin.jobs.manage，库核验 admin.kb.manage|
|发分期|到期未发未取消，按企业去重统计|admin.orders.manage|

admin-job.routes.ts 增加 GET /recovery-cases 与 POST /recovery-cases/:id/actions，任务查看 admin.jobs.read，敏感字段另验所属域权限，重放要求 admin.jobs.manage 且不得绕过领域写权。动作携带期望版本、原因、幂等键。发现后自动核实，外部等待或指派，处理后重读事实，复核失败退回，成功关闭。复发沿用案件新增轮次。按紧急度和最早等待排序，显示最早时间、影响、责任人、下一步及期限，逾期按案件轮次和级别去重通知本人及上级。未定阈值采一周基线，未知执行与已关闭费用分列。

|页面|交互和失败反馈|
|---|---|
|AdminTenantSubscriptionPanel.tsx|居中 Modal 展开来源、后购变化、底线和暂停影响。超额聚焦字段，修正清错，取消不写入，关闭回焦。未知只查单，待回收单独补办|
|商家订单及 OrderCashierContent.tsx|老板管账、店长只读、运营隐藏并拒绝 API。逐笔区分受理、到账、权益与下期，开通中只刷新。建议前台 3 秒查询，30 秒后手动，切后台停止|
|工作台及资料页|费用和执行双状态，显示绝对截止。LOCAL_UI 展开，INSPECT_NAV 查看，AGENT_CONTINUE 明示新增计费后开新轮，DIRECT_API 查询，HITL_DECISION 审批。未知外发禁重发，资料费用待核不显示重新解析|
|ReachEntryPage.tsx、TeamSettingsPage.tsx|主体与两项能力分行，老板管认证和团队，短信异常留在成员行，再次改密二次确认。单店隐藏门店，多店按当前授权重查，历史引用同样校验|

|同一区域优先状态|唯一主操作|禁止操作|
|---|---|---|
|退款已发未知|查原单|重退、补权益|
|已退待回收|仅补权益|再走渠道|
|外发未知，含费用已关闭|查执行进度|重发、重冻、追扣|
|回答中断|展示原费用与新计费说明后继续新轮|复用旧审批或重放动作|

同时存在中断与未知外发时优先查执行，新轮入口作为次级操作，始终隔离原动作。

按 docs/design/lingshu-design-v4.html 和 packages/ui/src/tokens.css，白色画布，Text、Heading、Surface、Button、SelectInput 等共享原语。沿用控件高度变体、4/6/8/12/16 圆角和三级投影，业务仅布局，无紫色、原生表单或抽屉。数字等宽，变化文字播报，窄屏逐项堆叠，减少动态效果时关闭过渡。

## 6. 兼容、风险与实施任务

先加可空字段、表和索引，再部署兼容读取与消费者，随后启用新写入。历史只读核对，缺来源按原条款人工处理。按租户先影子试算再开放提交。遇金额差异、复扣或跨店泄露立即关新入口，保留回调、查单、冻结保护和已受理补办，禁止回滚至旧过期逻辑。新增维护成本集中在来源拆分、每通道结束证据和七组核对查询，分别由订单、模型和各业务域随契约更新。

|顺序及文件级任务|验收与故障注入|
|---|---|
|一 前置 · recovery_cases、recovery_events 迁移与仓储、admin-job.routes.ts、管理端待办、recovery-scan.job.ts、worker-app.ts、会话及下载鉴权|AC-34 至 AC-37、AC-51。停日报验证接管和撤权，先停旧释放消费者并核验版本，再放新写入|
|一 A · packages/db/src/schema/{billing,order,credit}.ts、对应 repositories 和迁移，packages/shared 新增 refund-plan.ts，billing 新增 refund-value.ts 及同名测试|AC-01 至 AC-12、AC-41、AC-42、AC-48。逐分断言、单调性、闰日和多次升级|
|一 B · subscription-fulfillment.service.ts、subscription-refund.service.ts、admin-subscription.routes.ts、refund.service.ts、subscription-lifecycle.jobs.ts、管理端弹窗与订单详情|AC-13 至 AC-19、AC-39、AC-40、AC-43、AC-44、AC-50、AC-53、AC-54。扩展 subscription.pg-redis.integration.test.ts，双连接竞争、回调丢失、暂停补偿|
|一 C · durable-types.ts、turn-recovery.ts、model-recovery.adapter.ts、 mcp-client.adapter.ts、runtime-bridge.service.ts、tool-plane.ts、协议驱动及其测试、stream-pipeline.ts、credit-hold.service.ts、工作台|AC-20 至 AC-22、AC-25 至 AC-27、AC-45、AC-46、AC-52。截帧、进程退出、原租期到期与截止同刻证据|
|二 · guard.service.ts、三处知识服务、kb-management.service.ts、履约、认证、团队及上表商家页面|AC-23、AC-24、AC-28 至 AC-33、AC-47、AC-49。断队列、删除后补费、旧会话与短信迟到|
|三 · admin-job.routes.ts、任务列表、job-worker 扩展 recovery-scan.job.ts 七组全量核对、worker-app.pg-redis.integration.test.ts|AC-34 至 AC-38、AC-51。两租户双门店调店、审批复检、七组异常复发、缓存延迟及重启|

实施前核准报价有效期、分摊尾差、历史证据覆盖率、逐通道结束和计量样本、前台轮询及通知责任链。无可信证据不开放对应自动路径。尚缺跨域业务测试计划，尤其是期限竞态、漏投、部分退款及复发。实施时显式传 TEST_DATABASE_URL、TEST_RLS_DATABASE_URL、TEST_REDIS_URL 跑真实 PG 和 Redis，finally 清租户、流水、文件、任务、日志和缓存并查零。页面执行 web-design-guidelines 的 references/command.md 离线逐行审计，按 file:line 登记复验，并跑 U4、U7、U8。本阶段未执行实现验收。

## 7. 评审反例与验收场景

下表扩展 PRD §9 的测试数据和断言，编号对应首轮报告。金额以元展示，测试输入转微元。每个分支使用独立数据，未特别说明的拒绝路径均核对数据库、队列与渠道调用计数。

|编号与 AC|操作与注入|判定|
|---|---|---|
|P0-1 · AC-14、16、48、53、54|月价 199，30 天过半无消费，直调回填月初、拼其他订单或租户段、传过去期或伪造月末、预测 1373.10 填 1373.11、绕普通入口、伪造双付|逐项拒绝，零预约、占额、暂停、派发。合法半月 99.50，12 小时 195.68。消费后旧报价失效，仅调价不失效，并发确认一份。真实重复成功支付仅退重复笔|
|P0-2 · AC-21、25–27、45、46、52|冻结 30，原可用 100，模型在 10:02 持久化半截输出后杀进程，写工具独立在 10:02 首次未知，走 turn-recovery 两次重启，跨 10:15 普通租期。模型次日及写工具第三日同刻为 D，分别在 D 前一分钟、D、D 后一分钟送达可信用量 12，另测无证据、未派发、结算跨 D|10:16 可用 70、消费 0、截止不变。提前证据只扣 12，可用 88，结算重试同结果。同刻、迟到及无证据释放一次回到 100。已派发调用一次，未发及残参零次。历史保留正文和中断，外发未知不重放，继续新轮仍不增加旧调用|
|P1-1 · AC-01–12、19、41、42、48|同支付 500，已撤段退 200，另一段毛额 300 折让 100 在途 50。另测父上限 100 分叉 60 与 40、错误分叉 60 与 41，以及两笔 1.006 和 2.005，硬上限各 2 和 3|剩余段 150，撤段不再扣。合法分叉合计至多 100，超限人工。两笔各退 1.01 和 2.00，合计 3.01。转入 1751.20 加 500 仍限 2211.40|
|P1-2 · AC-13、17、18、39、40、43、50、53|A 成功，B 失联后两次终败，C 未发。暂停两小时，重核并并发补办。另在折让处理中消费|失联只查 B，终败后 B、C 残占均零，A 不重退，独立受损段只补两小时一次，共同段人工。补办只回收一次，订单逐笔可核，折让可消费且无回收|
|P1-3 · AC-14–16、43、44|月末前停调度五天，无到期记录。底线 1300，分别回放 1300、1299.99、先用后冲正、缺段版本、同刻未付降档及已付续费|达标且无冲突按原时点补一次，延迟差额平台承担。商家消费低于底线不退并通知，净零有使用或缺证转人工，保留应发。同刻依赖仅成功后取消，已付价值保留|
|P1-4 · AC-28–30、49|重建快照含甲，切换前发布乙、删甲、迟到补投甲，再删库并重试清理|首次切换零行，旧版可搜乙不可搜甲，补齐后新版结果相同。乙发布、增容、结算各一次，甲释放一次，删库后无复活或重复收费|
|P1-5 · AC-23、24、31–33、35、36、47|双租户同名门店，审批排队后调店、改密，旧 SSE、历史附件链接、会话恢复与旧审批逐一尝试。零原价履约单单独存在，再加一笔合格单|旧流零新增敏感帧，下载与恢复拒绝，外发零次。零原价无资格，另一合格单使资格成立，撤销后重验，历史核验保留|
|P1-6 · AC-20–22、34、37、46、51|停日报，注入失败净扣和不可查外发，重复指派、并发旧版本写、复核失败、逾期、恢复再复发|提交即可查负责人和期限，同键一事件，旧版本拒绝，失败不关闭，每级一次升级。费用关闭仍见执行案件，复发轮次加一且前轮等待时间不变|
|P2 · AC-38、50、52、54|窄屏键盘与读屏操作§5 互斥按钮，越额、纠正、取消、继续|每区域一个主操作，错误播报并聚焦，纠正清错，取消回焦零写入，继续前读出原费用及新轮计费|
