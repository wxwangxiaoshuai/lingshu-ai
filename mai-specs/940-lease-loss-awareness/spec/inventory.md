# 940 存量核查表 · AC-06

本轮为源码静态核查。行号是本次工作区快照，实施时按符号复扫。下表给出直接调用点与配置，后表规定每组的核查动作。固定期限不代表已证明安全。每个入口须补实际持有者、最长耗时依据、保护动作、透明接入或修复结论、真机用例和清理结果，不能只凭接口兼容通过。

## 互斥锁入口

|文件|获取行及模式|
|---|---|
|apps/api/src/modules/agent/agent-hitl.service.ts|[287](../../../apps/api/src/modules/agent/agent-hitl.service.ts#L287) 核对固定期限 15_000|
|apps/api/src/modules/kyb/kyb-admin.service.ts|[120](../../../apps/api/src/modules/kyb/kyb-admin.service.ts#L120) 核对固定期限 ADMIN_MUTATE_LOCK_TTL_MS、[188](../../../apps/api/src/modules/kyb/kyb-admin.service.ts#L188) 核对固定期限 ADMIN_MUTATE_LOCK_TTL_MS|
|apps/api/src/modules/kyb/kyb.service.ts|[424](../../../apps/api/src/modules/kyb/kyb.service.ts#L424) 核对固定期限 KYB_MUTATE_LOCK_TTL_MS、[621](../../../apps/api/src/modules/kyb/kyb.service.ts#L621) 核对固定期限 KYB_MUTATE_LOCK_TTL_MS、[723](../../../apps/api/src/modules/kyb/kyb.service.ts#L723) 核对固定期限 KYB_MUTATE_LOCK_TTL_MS、[802](../../../apps/api/src/modules/kyb/kyb.service.ts#L802) 核对固定期限 KYB_MUTATE_LOCK_TTL_MS|
|apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts|[592](../../../apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts#L592) 核对固定期限 55_000|
|apps/job-worker/src/handlers/lead-sla-sweep.handler.ts|[17](../../../apps/job-worker/src/handlers/lead-sla-sweep.handler.ts#L17) 托管续期 60_000|
|packages/capability-hub/src/services/credential-vault.service.ts|[112](../../../packages/capability-hub/src/services/credential-vault.service.ts#L112) 核对固定期限 10_000、[216](../../../packages/capability-hub/src/services/credential-vault.service.ts#L216) 核对固定期限 10_000、[272](../../../packages/capability-hub/src/services/credential-vault.service.ts#L272) 核对固定期限 10_000|
|packages/capability-hub/src/services/oauth21.service.ts|[252](../../../packages/capability-hub/src/services/oauth21.service.ts#L252) 核对固定期限 10_000|
|packages/core-domains/src/agent-ops/proactive-routine.executor.ts|[231](../../../packages/core-domains/src/agent-ops/proactive-routine.executor.ts#L231) 托管续期 60_000|
|packages/core-domains/src/credit/credit-helpers.ts|[102](../../../packages/core-domains/src/credit/credit-helpers.ts#L102) 核对固定期限 5_000|
|packages/core-domains/src/credit/credit-maintenance.jobs.ts|[85](../../../packages/core-domains/src/credit/credit-maintenance.jobs.ts#L85) 核对固定期限 60_000、[187](../../../packages/core-domains/src/credit/credit-maintenance.jobs.ts#L187) 核对固定期限 60_000|
|packages/core-domains/src/credit/credit-reconciliation.job.ts|[181](../../../packages/core-domains/src/credit/credit-reconciliation.job.ts#L181) 托管续期 60_000|
|packages/core-domains/src/file/storage-orphan-sweep.job.ts|[33](../../../packages/core-domains/src/file/storage-orphan-sweep.job.ts#L33) 核对固定期限 60_000|
|packages/core-domains/src/lead/lead-ingest.service.ts|[379](../../../packages/core-domains/src/lead/lead-ingest.service.ts#L379) 核对固定期限 5_000|
|packages/core-domains/src/order/order-settlement.ts|[227](../../../packages/core-domains/src/order/order-settlement.ts#L227) 托管续期 30_000|
|packages/core-domains/src/order/order-timeout-sweep.job.ts|[31](../../../packages/core-domains/src/order/order-timeout-sweep.job.ts#L31) 核对固定期限 60_000|
|packages/core-domains/src/order/order.service.ts|[141](../../../packages/core-domains/src/order/order.service.ts#L141) 核对固定期限 30_000、[306](../../../packages/core-domains/src/order/order.service.ts#L306) 核对固定期限 30_000、[390](../../../packages/core-domains/src/order/order.service.ts#L390) 核对固定期限 30_000、[412](../../../packages/core-domains/src/order/order.service.ts#L412) 核对固定期限 30_000、[591](../../../packages/core-domains/src/order/order.service.ts#L591) 核对固定期限 30_000、[656](../../../packages/core-domains/src/order/order.service.ts#L656) 核对固定期限 30_000、[713](../../../packages/core-domains/src/order/order.service.ts#L713) 核对固定期限 30_000、[794](../../../packages/core-domains/src/order/order.service.ts#L794) 核对固定期限 30_000、[857](../../../packages/core-domains/src/order/order.service.ts#L857) 核对固定期限 30_000|
|packages/core-domains/src/order/refund.service.ts|[262](../../../packages/core-domains/src/order/refund.service.ts#L262) 核对固定期限 30_000、[283](../../../packages/core-domains/src/order/refund.service.ts#L283) 核对固定期限 30_000|
|packages/core-domains/src/subscription/subscription-carryover.job.ts|[212](../../../packages/core-domains/src/subscription/subscription-carryover.job.ts#L212) 托管续期 60_000|
|packages/core-domains/src/subscription/subscription-lifecycle.jobs.ts|[60](../../../packages/core-domains/src/subscription/subscription-lifecycle.jobs.ts#L60) 核对固定期限 60_000、[144](../../../packages/core-domains/src/subscription/subscription-lifecycle.jobs.ts#L144) 核对固定期限 60_000|
|packages/core-domains/src/subscription/subscription-monthly-grant.job.ts|[79](../../../packages/core-domains/src/subscription/subscription-monthly-grant.job.ts#L79) 核对固定期限 60_000|
|packages/kb/src/services/kb-ingest.pipeline.ts|[576](../../../packages/kb/src/services/kb-ingest.pipeline.ts#L576) 托管续期 600_000|
|packages/kb/src/services/kb-reindex.service.ts|[204](../../../packages/kb/src/services/kb-reindex.service.ts#L204) 托管续期 600_000|
|packages/model-runtime/src/core/async-job-engine.ts|[333](../../../packages/model-runtime/src/core/async-job-engine.ts#L333) 托管续期 60_000、[984](../../../packages/model-runtime/src/core/async-job-engine.ts#L984) 核对固定期限 120_000|
|packages/model-runtime/src/core/drift-sweep.ts|[108](../../../packages/model-runtime/src/core/drift-sweep.ts#L108) 核对固定期限 DRIFT_SWEEP_LOCK_TTL_MS|
|packages/redis/src/batch-walk-serial-lock.ts|[21](../../../packages/redis/src/batch-walk-serial-lock.ts#L21) 托管续期 120_000|
|packages/redis/src/test-run.ts|[133](../../../packages/redis/src/test-run.ts#L133) 核对固定期限 SWEEP_LOCK_TTL_MS|

## 并发槽与执行入口

|代码入口|静态发现|迁移与回归要求|
|---|---|---|
|[协调器](../../../packages/agent-runtime/src/coordination/redis-coordinator.ts)、[脚本](../../../packages/agent-runtime/src/coordination/lua-scripts.ts)、[单轮](../../../apps/agent-worker/src/turn-poller.ts)|续期无条件 ZADD，Worker 忽略返回与异常|改为公共槽，禁止超期复活。验证 AC-01～05，PG 续期仍独立|
|[运行时](../../../packages/agent-runtime/src/core/engine-helpers.ts)、[无界面入口](../../../packages/agent-runtime/src/adapters/headless-launcher.ts)、[沙箱](../../../packages/agent-runtime/src/adapters/fork-sandbox.ts)|另一条心跳兼做取消检查，需按实际启用分支区分|每个持有者只续一次，保留取消轮询和运行超时，沙箱不得凭空获取名额|
|[主动运营装配](../../../apps/job-worker/src/worker-app.ts)、主动运营执行器|定时简报另持 60 秒槽，接口仅获取和释放，任务与窗口可复用|任务锁与槽分别验证，跨 60 秒、同窗口重入及旧释放不得超额、误删或重复广播|
|[知识库槽](../../../packages/kb/src/services/kb-ingest-concurrency.ts)、入库及重建|默认十分钟，按成员标识删除。文档版本锁或重建锁自动续期不能延长独立名额|保留平台分支与租户共享池，跨十分钟及同任务重投不重复占用或误删。保留版本防重与延迟重排|
|[模型限流](../../../packages/model-runtime/src/infra/redis-rate-limiter.ts)、runtime-pipeline、stream-pipeline、modality-pipeline|并发、RPM、TPM 联合准入|维持原子判定，验证流式长调用、中断和拒绝计数。不得拆成先扣额度再抢槽|
|[异步引擎](../../../packages/model-runtime/src/core/async-job-engine.ts)、[终态处理](../../../packages/model-runtime/src/core/async-job-helpers.ts)|提交与终态跨进程，查单另有互斥锁|提交进程退出不提前释放任务名额。回调与轮询竞争时不得重复转存、结算、释放冻结或覆盖终态|

## 互斥锁分组判据

|入口组|需验证的最小保护及反例|
|---|---|
|订单、结算、退款、超时扫描|覆盖外层持锁直调 settlePaidTransactionLocked 的路径。保留行锁、支付幂等与提交后处理。接管时不漏履约、不重复发放或退款|
|积分辅助、维护、对账及订阅结转、生命周期、月发放|对账和结转同时有手动 extend 与自动续期，保留逐批检查意图并消除重复调度。失效后不启动下一批，不重复入账|
|知识库版本锁、重建锁|检查手动 extend 与自动续期协作，旧实例不能切换索引或覆盖新版本，不能吞掉原始错误|
|人工审批、企业认证商家与管理入口、凭证库、授权刷新|区分纯事务与锁内远程请求，模拟慢响应及重放，旧结果不得覆盖较新凭证、审批或认证状态|
|线索入库、SLA、等待截止、孤儿文件、模型漂移与异步对账扫描|逐批核实耗时与幂等边界，失效后不新增投递、删除或补偿。超出固定期限的路径须托管或具备等效持久化保护|
|测试设施 batch-walk-serial-lock、test-run|验证跨文件串行与清扫隔离，失效后停止危险清理，保留真实连接和释放保障。单独统计测试设施|

## 覆盖口径

扫描 apps、packages 下非 *.test.ts 的直接 withLock、锁 acquire、autoRenew、手动 extend、并发槽接口与 Redis 有序集合脚本。当前 26 个文件共 44 处直接锁入口，其中 9 处显式自动续期，含测试设施。并发槽另表列出。订单节流、短信冷却和线索交接去重的 NX 标记按窗口自然过期，无持有者续约和交还语义，不改成锁。

实施和结项时复扫别名、依赖注入、脚本及新增调用，逐行登记 AC-06 证据。上述静态定位不能证明每处已安全，也不能代替故障验证。
