# 940 · 分布式锁与租约失效感知

standard · L4 · [标准模板](../../_templates/TECH_DESIGN.tmpl.md) · [已确认 PRD](../spec/PRD.md) · [逐点路径与配置](../spec/inventory.md) · 基线 9c824ab 加当前工作区（含并行改动，以符号定位）。下述为设计，验收尚未执行。

## 1. 总体技术方案

### 1.1 设计拷问与范围

沿用已确认 B。商家零新增操作，抖动原地等候，沿用原排队、取消与恢复反馈。A 仅改 Watchdog 也零操作，成本低，但回调可继续发单且独立槽仍会过期。B 由公共入口托管，只有跨阶段、重试、外调和事务边界显式检查。无需页面、门店选择或新权限。单多店仍共享原租户配额，桌面离线沿用原恢复。ROLE_PERMISSIONS、PlanCode、MeterKey、合规与超额最前置顺序不变。禁止通过取消信号推断退款。

### 1.2 整体架构

业务工厂 → @lingshu/redis 的锁、槽或组合准入驱动 → 同一 Lease 生命周期。向下游只传只读检查能力。PG 版本由业务仓储验证。无全局句柄表、无新依赖。取消、校验和清理沿同一调用栈传递，跨进程仅传持久化业务身份。

### 1.3 关键决策与评审索引

D1 时间与所有权见 2.1，D2 双资格见 2.3.1，D3 跨进程见 2.3.2，D4 逐点接入见 2.3.3。L4 涉及执行协议、资金和凭证。即便两个会话均有合法 PG 版本也必须竞争同一池。Redis 检查与外部受理之间无分布式原子性，以最后放行点界定新增动作，已发请求由业务取证。

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

保留 resolveLockKey、各 RedisKeys 池键及毫秒 score。锁值编码为每次随机 UUID 与本次修订号的定长组合，token 仍返回身份 UUID。槽成员单独随机 UUID，业务去重归原任务认领。需要同业务互斥的 KB 在同池另设 owner 映射（字段为规范化任务身份，值为 UUID），同脚本查旧成员 score，活跃则冲突，过期可替换。另存 UUID 到任务的反向字段，清扫按反向字段比对再删映射，设置与池相同到期下界。平台、租户分别隔离。异步媒体例外见 D3。

单 Lua 使用 Redis TIME。准入清除 score ≤ now，拒绝重复活跃身份及 count ≥ N，成功才写。检查只读 GET/PTTL 或 ZSCORE，续期须原值匹配且剩余正数才 PEXPIRE 或 ZADD XX。释放只删本代，旧映射 compare-delete。每次新增或续期取最大 score，PEXPIREAT 至至少 maxScore + 60s，保留更长既有过期时间，首建必须设 TTL。释放不主动缩短其他成员。清扫映射分块限 128，积压时用 ZCOUNT (now +inf 判容量，后续脚本续扫。组合脚本在首写前校验类型、数值范围及计数溢出，拒绝不加 RPM/TPM。

#### 2.1.2 数据流设计

- 获取冲突沿用 null、conflict 或原队列退避。通信失败直接依赖错误，禁止重试准入扣费。丢响应仅按本次 UUID 尽力清理，剩余靠 TTL。锁等待超时只限冲突等待，零等待仍发一次。
- 每次命令前记单调时刻 s，安全截止取 s + 服务端返回剩余毫秒 − max(20ms, ceil(剩余×2%))、任务上限、调用方 deadline 最早者。同步记录墙钟差，取两种已耗时间较大者，时钟异常保守终止。初次迟到直接释放。普通只读检查只能收紧，成功续期也须在旧截止前返回。写入 TTL 按剩余上限裁剪，余量不足拒绝。暂停恢复每次入口、每次 await 后和发出前重判。
- active → uncertain 从首次未决操作发送时起计，截止 min(原安全截止, s+5000ms)，网络错误或超时立即挂起，主动检查未决时串行等待。50/100/200/400ms 后封顶 500ms 全抖动，重试核对同一身份和正剩余，续期失败只重试条件续期。窗口内确认连续有效才恢复，取消优先。明确失配、截止或上限 → lost，取消或 release → closed。终态不可逆，AbortController 一次，唤醒全部等待者，清理定时器，代次与请求序号过滤迟到响应。
- 每柄单一串行队列，自动续期用一次性 timer 按发送起点 TTL/3 安排，显式 extend 合流，相异 TTL 串行。驱动用工厂专用有界连接，关闭离线排队及重发，命令上限 min(1s, 剩余预算)，超时废弃该连接再重试。脚本另以服务端绝对截止和租约修订号拒绝迟到旧写（见下）。release 先本地关闭，再限时清理一次，重复返回 false。等待业务 finally，禁止 race 提前宣告回调结束。

#### 2.1.3 接口设计

保留 DistributedLockPort、LockHandle 原成员，新增 LeaseGuard，新增 acquireSlot / withSlot，手动返回句柄或 null。extend 失配 false，通信耗尽抛依赖错误。checkLocal 同步拒绝终态，待确认返回 paused。checkpoint 等待恢复，remote 强制核验，均受取消与截止控制。共享错误分类在 packages/shared，沿用 AppError 对外映射。释放异常只记观测，原异常及已提交返回值优先。锁的 key/token 仅兼容内部调用，禁向业务日志透传。

### 2.2 配置变更

短锁默认 30s、最小 200ms、不续期。托管取已有任务超时，缺省建议交互 2 分钟、扫描 15 分钟、KB 2 小时，部署前按实际最长合法任务校对，超限停止新增并按原断点恢复。超时覆盖首次获取和等待。942 对账与月赠结转当前仅保存单轮冻结游标，显式使用持续续租模式，保留每次租约 TTL、条件续期与失权退出。利用获取前 Redis TIME 样本和本地往返上界保守换算服务端最晚可写时刻，失败拒绝。每次逻辑续期生成全新随机修订号，Lua 同时校验身份与旧修订号，原子替换修订号及绝对到期。槽修订存 RedisKeys 派生的每成员独立键，与成员同到期，释放同步删除，缺失拒绝。锁释放仅比身份部分，避免未决续期干扰清理。禁止用到期时间当版本。重试沿用本次新修订和绝对目标。丢响应在原安全期及异常窗口内读回，匹配新修订按续期成功用读回发送时刻与剩余重算截止，按剩余的三分之一调度。仍为旧修订才重试，其他值失效。首次准入只发送一次，带短绝对截止，超时未明的迟到占位最多留至 TTL。真实连接代理延迟旧包，覆盖 A→B→A 到期值、读回成功及过窗读回。

当前 tenant.ts 的键无字面花括号，按现有单 Redis 实例设计，新增键统一走 RedisKeys。部署检查多键脚本能力，不支持则阻止切流，禁止修改池键绕开。异步持久槽无续期，无需修订键。

### 2.3 分模块详细设计

#### 2.3.1 Agent、无界面与主动运营

turn-poller.ts:238/315/644 从准入至 finally 持有唯一槽。PG 认领后立即独立串行心跳，renewTurnLease 增补数据库 clock_timestamp() 未到期条件，更新零行永久失权。PG 未决同样暂停、限时并核对原 owner、token、RUNNING 和期限。两者合并检查，任何一侧失败不得用另一侧续期放行。事务外先核验，事务内取行锁后重新检查期限和版本。agent-turn.repo.ts:189 的 transitionStatusFenced 返回 false 必须抛错回滚，覆盖 poller:368/441/584 及所有调用方，先于 run、thread、挂起、通知、结算 hook。失权单独退出，禁止落入通用失败写，留给 PG 过期接管。已提交通知按原事件序号追平。

初始化 turn-poller:259–286 在创建 run、更新 thread 前也做事务外双验和事务内行锁复验。pg-durable-store.adapter.ts:105–143 在每次 COS spill 发出前双验，按代次隔离对象，限制并行数，丢失资格只回收未引用对象。assertFencingToken 扩至锁后检查 RUNNING、owner、token、数据库时间有效及同步槽检查，再落事件、账本、线程，退出事务前再查本地。headless 沿用 claimForHeadlessExecution 的 PG 长期限与原运行上限，移除 154–164 吞错，终态零行拒绝，提交响应未知仅查本代提交记录，无法证实不返回成功。回归在初始化、里程碑转存前和终态分别暂停至超期，断言无新增上传、里程碑、线程覆盖或假成功。

executeRun → engine/step-loop → 模型、工具、派发、恢复与每次 fallback 传 guard，流片仅本地检查，暂停时背压，取消向下传递。保留 engine-helpers 取消轮询，删除 renewLockAndSlot 和旧 Lua。headless-launcher:51/149/171 自持托管槽（原跳过心跳），finally 覆盖初始化失败。fork-sandbox 不准入，继承父检查，模拟执行禁真实派发。主动运营 executor:231/315 先窗口锁再 60s 共享槽，worker-app 注入句柄，反序释放。运行记录按租户、窗口及本次 run 认领，finishRun 条件更新胜者生成唯一广播事件，失权后复扫同窗口不重复发。

#### 2.3.2 模型与异步受理

redis-rate-limiter.ts:33–57 保留三项原子准入及窗口语义，复用公共槽 Lua 片段。runtime/stream/modality 三条 pipeline 每次准入独立代次，流消费至结束、异常或 return 均 finally 释放，长流续期。重试前重新检查上层资格，拒绝不计量，已扣不因失权重扣或抵消。

async-job-engine.ts:161 保留不可复用 PG jobId 作唯一持有代次，仅新插入者准入一次，保留最大寿命加 60s，提交进程退出不释放。查单锁与任务名额分离。提交前在原 PENDING 行持久化候选、attempt、冻结引用和准备发送标记，条件更新唯一胜者才发。内部派发字段独立存储，严禁原文。219–275 将受理回执落库与供应商拒绝分开捕获。仅确定未受理可换候选。超时、受理后 PG 失败、失权均禁止重发、解冻和熔断归因。凭 jobId + attempt 查证，回执事实可幂等补录，禁止旧执行者推进成功。扫描跳过普通 PENDING 清理，按原渠道查单或转人工核对，未知不许假定失败。到期槽自然退出，未决仍保留账证。

修改 packages/db/src/schema/model-runtime.ts 及对应增量迁移，model_async_jobs 新增 nullable dispatch_state jsonb，中文 COMMENT「内部派发阶段与恢复依据」。内部结构为 phase、attempt、claimId、claimedAt、receiptRef、completedSteps，复用原列 holdId、vendorTaskId。fallbackTraceJson 仅保留原 ModelAttemptTrace[]，快照与日志显式白名单。租户事务必传 tenantId，平台扫描仅 PlatformTx，经既有 jobId 主键及状态扫描索引访问。先扩列，旧 NULL 非终态按未知核实，禁止当作未发；新建显式 READY。回滚保留列与恢复服务。

READY → SENDING 以未取消和原阶段 CAS，在同一 TenantTx 经计费 Port 增加事务内 bindModelDispatch（复用 credit.repository.ts:396，actionId 绑定 jobId 和 attempt），独立 Hold 必须 HELD 且绑定成功，否则整笔回滚。聚合模式沿用父账本，不改父冻结归属。之后重验资格才发送，失联按未知处理。明确拒绝才记 REJECTED，换候选用新 attempt 和独立冻结幂等键，不能复用已绑定冻结。受理事实 CAS 至 ACCEPTED，未明记 UNKNOWN，崩溃残留 SENDING 同未知。取消 1089、管理解冻 1129、清扫、超时和终态统一锁行并比较阶段与 claimId。仅 READY 或已证实未受理可按原规则取消解冻，未知及已受理仅标记取消或返回冲突并继续核实。积分过期 123 走原 modelDispatch → pendingFee，以首次派发锚定既有截止和证据裁决，不因租约失败提前解冻或重置截止。覆盖受理后宕机与取消、管理解冻、过期并发，验解冻次数、证据与旧行回滚、日志无内部字段。

查单、Webhook 唤醒和超时扫描共用按 jobId 的锁和持久化条件迁移。终态前以当前状态及版本认领各步骤，转存使用稳定对象键，结算用 jobId 幂等，失败从已确认步骤续做。仅终态胜者释放，清理失败按相同身份补偿。缺少版本时以原行锁和 dispatch_state 中 attempt、阶段、随机认领代次 CAS，过期认领只可查证后接管。release 不得依赖回调传入的租户或池。

#### 2.3.3 逐点迁移矩阵

行号对应核查表。每组都执行双实例替换、阻断下一动作、检查后接管、晚到释放，核对持久化增量和清理。T 为原签名经公共封装接入，M 为增加托管检查，H 为原手动跨阶段持有（全部 try/finally，禁止静默 catch）。短路径只有在事务超时小于剩余安全期、行锁后复验及幂等都具备时可 T，否则本期改 M。

|入口与持有者|变更及故障判据|
|---|---|
|订单服务 141/306/591/656/857，结算 227，退款 262/283|M。closeActiveTxIfExistsLocked、预支付、退款、settlePaidTransactionLocked 共传外层检查，禁嵌套重抢。外调前落交易号，超时查单，事务按订单行锁、预期状态和支付流水唯一性，失权不发下一笔、不漏已付履约|
|订单 390/412/713/794|纯创建 390 候选 T，零元结算、重履约、冲突处理 M，校验订单版本、履约唯一记录，提交后动作从持久化结果补齐|
|积分辅助 102、维护 85/187、对账 181|辅助 M，重建快照写 Redis 同脚本核锁与余额版本。其余 H 托管，每页及入账前检查，删 60 手调续期，按桶及流水幂等，禁止旧快照覆盖|
|订阅 60/144、月发 79、结转 212|H 托管，删 93 手动续期，逐页、订阅周期变更与发放前核验，周期唯一键断点重入|
|KB 入库 576、重建 204|H。平台分支沿旧策略，租户池及版本锁分别托管，第二次失败释放第一柄。597/958 改检查，保留根因。切片、向量外调、索引切换前核验，按当前文档版本与构建代次 CAS，失败仅清本代，冲突沿用延迟重排|
|HITL 287、商家 KYB 424/621/723/802、管理 120/188|审批纯事务候选 T，派发须 M。认证统一 M，按申请版本及旧状态复核，外调回执按请求号取证，旧回调不能覆盖撤销或新审核|
|凭证 112/216/272、OAuth 252|M，轮换前核主体、授权版本和有效权限，远程返回按原版本 CAS，撤权后拒写与缓存回填，未知禁止重用一次性码|
|线索 379、SLA 17、等待截止 592、孤儿文件 33、订单超时 31|入库事务候选 T，扫描 H 托管，逐页和每次投递、关单、删除前核验。检查原状态与任务幂等，删除前认领孤儿且禁止重新引用，旧扫描零新增删除|
|模型漂移 108、异步 333/984|H 托管，逐页及修正、查单、转存、补偿前检查，旧扫描不覆盖新配置，终态竞争见 D3|
|测试串行 21、清扫 133|H 托管，失权停止新测试及危险清理，按 943 runId 白名单回收，跨文件注入失配验证|

### 2.4 供评审的代码设计

以下为结构示意，业务层通过 Port 接收检查能力。禁止用启动时一次检查覆盖后续重试。

```ts
type Phase = 'active' | 'uncertain' | 'lost' | 'closed'
interface LeaseGuard {
  readonly signal: AbortSignal
  checkLocal(): 'active' | 'paused'
  checkpoint(mode: 'local' | 'remote'): Promise<void>
}
async function dispatch<T>(guards: readonly LeaseGuard[], send: () => Promise<T>) {
  for (;;) {
    await Promise.all(guards.map(g => g.checkpoint('remote')))
    // 等待期间另一份资格可能再度挂起，最后一次同步检查后直接发送
    if (guards.every(g => g.checkLocal() === 'active')) return send()
  }
}
await slots.withSlot(options, async slot => {
  const receipt = await dispatch([slot, turn], sendOnce)
  await recordReceiptOnce(receipt)
  await dispatch([slot, turn], () => inTenantTx(async tx => {
    await lockAndAssertCurrentTurn(tx)
    requireActive(slot, turn) // 事务内不等待网络恢复
    if (!await transitionStatusFenced(tx)) throw lostOwnership()
    await appendSettlement(tx)
    requireActive(slot, turn)
  }))
})
```

## 3. 风险评估与验证

- AC-01/02/03/07 使用真实 Redis 两进程，额度 1 与 N−1/N/N+1，替换令牌、暂停至超期、已清扫和未清扫、不同租户与 TTL，断言旧续期零成功、新槽不变、取消一次。
- AC-04/05/09/10 代理丢响应、断链、故障跨 5 秒与短剩余，暂停后先恢复业务，PG 接管插在核验和提交间，取消与恢复同刻，释放异常叠加业务失败。记录两端时间线、等待与停止时刻、回调次数、外调、行数、通知、冻结和余额差。
- AC-06/08 按矩阵每行每入口留证，另跑长流、60 秒简报、十分钟 KB、已受理落库失败、旧脚本混跑负测及升级演练。增量复扫 apps/packages 的别名、注入、NX、ZADD、eval、extend 与定时器。窗口去重不迁移。未分类或未修复不放行。
- AC-11/12 同负载采集改前后命令数、等待分位和续约数。每柄每轮一次条件续期，远程检查每资源一次，计入授时与异常读回，本地逐片零命令。结构化 Logger 记录 traceId、tenantId、资源类、阶段、原因、耗时及独立关联 ID，禁原键、令牌、错误正文。统计获取率、冲突、续失败、恢复、失效、释放异常。约束脚本扫描新增私有续期、忽略布尔及槽 Lua，限定组合适配器路径和用途，正反夹具验证。
- 使用 943 隔离真实 PG、RLS 和 Redis，finally 解除暂停、关闭连接与时钟、清本次行、键、队列、缓存、对象并反查零残留。不得用静态扫描代替故障验证。

## 4. 兼容性考量

锁 API 保留；旧槽写者不能安全混跑。先部署兼容读取与停入开关，暂停所有相关 API、定时器及消费者新准入，等在途结束、核对 PG 活跃任务和 ZSET，隔离所有旧写进程含暂停实例，确认无法重连。保留异步活跃 jobId 及计数窗口，旧同步槽须自然排空。核对时间偏差、键类型、最大 score 与键 TTL，短于最长成员先原子延长，不能查明则停切。新版本全组启动，额度一探针验证后渐开。回滚同样停入隔离并排空，异步未终态或新阶段旧程序不能理解时保持新版恢复者，只允许回退到具备相同防护的兼容版。禁止清库或平行新池。

## 5. 任务分解

|顺序|文件与依赖|退出条件|
|---|---|---|
|1|修改 packages/redis/src/lock.ts、index.ts，新增 lease.ts、slot.ts 及脚本，shared/errors.ts|D1，真实双实例 AC-01～04、07、09～11|
|2|依赖 1，替换 coordination/lua-scripts、redis-coordinator 和 core/types，修改 D2 所列 Worker、Runtime、DB 仓储与装配|双资格与三种执行入口 AC-01～06|
|3|依赖 1，修改 D3 限流器、三条 pipeline、async-job-engine/helpers、任务仓储及扫描|受理未知、竞争、原子拒绝 AC-05～08|
|4|依赖 1～3，逐项修改核查表文件、对应仓储及真实集成测试|每入口有故障断言，补齐缺失 CAS 和幂等，清除重复实现 AC-06|
|5|依赖 4，扩展 check:constraints 对应脚本、规则 06、调用示例及发布说明|全量复扫、性能对比、排空回滚 AC-08/11/12，L4 代码评审后验收|
