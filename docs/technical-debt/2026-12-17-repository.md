# 灵枢 AI 全仓技术债盘点 · 2026-12-17

建议先处理 D1。审批文案承诺具体积分，扣费阶段却重新定价。其余事项按跨模块影响、复现难度和下一次变更成本排序。未使用提交频率或事故率推断，当前快照归因未知。负责人和方案均待确认。

## 优先核验的正确性风险

### D1 临时雇佣报价与扣款可能不一致

- apps/agent-worker/src/worker-app.ts:478 注入 plan-policy.ts:33–44 的读价器。packages/agent-runtime/src/adapters/db-hitl-gate.ts:390–433 在异常时取 50，明确展示“确认后扣除”及积分，审批 originalArgs 未带结构化报价或版本。
- apps/api/src/modules/agent/agent-hitl.service.ts:416–445 批准时重新查价。packages/core-domains/src/catalog-pricing/pricing.service.ts:49–59 对缺失或停用抛错，调用方吞掉错误后仍可按 50 分、成本 0 发起扣费。正常读价也可能遇到两次读取之间调价。
- 例子为展示 20 后读价失败，余额充足时可能请求扣 50。审批 ID 幂等和禁止透支能防重复及超支，不能保证金额相同。平台试跑排除。apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts:960–961 有 20 分正常断言。未证实线上发生错扣。
- 每次调价、停用或缓存故障都需联合排查 Worker、审批记录和账本。建议优先验证跨版本批准和故障分支，未核实前避免在待审批期间变价。

## 其他确认债务

### D2 套餐员工策略有两套读取与解析路径

apps/api/src/modules/agent/agent-preset.service.ts:63–82,115,180 和 apps/agent-worker/src/plan-policy.ts:10–30 分别解释 enabledAgents 与 tempHireableAgents。packages/billing/src/domain/quota.ts:195–203 已共享判定，但空数组表示无人可雇，缺字段会落到默认池。packages/agent-runtime/src/adapters/db-hitl-gate.ts:365–377 读取失败也可能走默认策略。下次收紧名单需同步两端并测试异常、空值和租户覆盖。实际越权未证实，需核对权益快照及上游拦截。

### D3 长任务丢锁后调用方缺少反馈

packages/redis/src/lock.ts:80–90,128–155 续期返回 false 时定时器未处理，异常有日志，回调仍可继续。涉及 packages/core-domains/src/order/order-settlement.ts:227–232、agent-ops/proactive-routine.executor.ts:234 和 packages/model-runtime/src/core/async-job-engine.ts:337。暂停超过 TTL 且竞争者获得锁时，两执行者可能重叠。令牌校验保护新锁，订单另有幂等短路（:64），无法据此断言重复入账。每新增长任务都要单独核查旧执行者还能否提交或外调。

### D4 锁测试与真实驱动存在差距

packages/redis/src/lock.ts:166 起仍导出内存锁。redis.test.ts:15,40,58 和 apps/api/test/fixtures/build-test-app.ts:64、credit.http.test.ts:65,732、order-center.http.test.ts:978 使用它。与工程宪章第 3 条要求的真实中间件有落差。修改 Lua、过期或重连逻辑时这些测试无法验证驱动。已有真锁集成入口 apps/api/test/agent-reconcile-billing-and-hands.pg-redis.integration.test.ts:103，故仅认定部分覆盖失真。与 D3 共用验证，不重复计算收益。

### D5 商家端手写响应契约

packages/shared/src/result.ts:5–26 定义 serverTime 和 error.retryable，apps/web-merchant/src/api-client.ts:145–161,265–292 本地声明缺少两者，异常转换也没有传递 retryable。apps/web-admin/src/api-client.ts:203–206 已引用共享成功类型，两端已有共享会话判断。下次引入可重试提示时需回查服务端字段和两端映射。当前没用字段本身不会造成请求失败。保留门户各自的跳转及门店逻辑。

## 待核验和排除

- KB 入库。packages/kb/src/services/kb-ingest-concurrency.ts:43–83 默认租期 10 分钟，同成员可重新占位，按成员释放。kb-ingest.pipeline.ts:550–551,871 用文档和版本标识并在 finally 释放。apps/job-worker/src/handlers/kb-handlers.ts:46–59 从任务快照提取额度。需验证队列去重、版本状态保护、超过租期和重复投递能否重叠，再决定是否需要独立执行令牌及续租。
- packages/capability-hub/src/services/runtime-bridge.service.ts:755–781 余额不足后的补充查询失败可省略金额，不能直接类比 D1。packages/compliance/src/guard.service.ts:90–97,129–162 有拦截判定和复检，未验证词库刷新时效。DB 有隔离静态门禁，未实测 RLS。UI 仅检查现有规范门禁和消费契约，未做视觉或可访问性评审。
- 桌面端目录尚不存在。规划中的 944 未当成已交付功能。未逐条审计所有路由、迁移、部署配置、外部服务和生产数据。

## 方案与有限任务

按 D1 → D2 → D3/D4 → D5 排序。各项独立，D3 先借用 D4 的真锁验证。A 适用于多调用方长期共用，B 缩小改动面。均保留租户隔离、审批权限及幂等，不改套餐价格。下表均为讨论建议。

|任务|A 全局最优|B MVP 与升级条件|验收及回退|
|---|---|---|---|
|T1 报价一致性|复用计量版本快照，统一报价、有效期与结算，涉及历史审批兼容，成本高|仅临雇保存报价和版本，批准校验，变价或旧单缺报价重新确认，读价失败保留待处理且不扣。多一次确认，第二种计费审批复用时升级|真机测 20→50、停用、异常、余额不足、重复点击和平台试跑。只扣确认金额一次，异常时暂停该扣费入口|
|T2 权益解析|共享套餐查询服务及失败语义，联调范围中等|billing 提供纯解析器，两端保留查询，故障与无配置分开，无法确认权限时拒绝新增授权。新增读取方时统一服务|缺失、空池、覆盖、读取异常两端一致。差异时暂停受影响授权|
|T3 锁与测试|统一丢锁通知，关键写入校验执行版本，迁移全部假锁用例，跨域成本高|先迁移真锁测试和默认夹具，增加续期失败信号，三个使用方在副作用前检查，保留幂等。仍有检查后竞态，存在不可幂等写入时直接采用 A|双客户端抢占、旧令牌释放、断连恢复、并发结算，旧任务不得重复提交。失败暂停相应消费者，测试 finally 清理专属键和数据|
|T4 响应契约|共享解析器和错误字段映射，门户保留体验逻辑，需双端回归|商家端引用 ApiResult，透传重试标记，保留非法响应兜底。两端解析仍分立，下次共同改协议时升级|覆盖非 JSON、401、403、业务拒绝及成功响应，跳转变化则回退客户端映射|

建议 D1 先做 B 的故障用例，再决定锁价还是重新确认。D2、D5 可随对应契约变更做 B。D3/D4 先补证，确认旧执行者可提交时优先 A。以上均未获实施授权。

## 基线与覆盖

根目录 /Users/wangxing/Documents/yzw/dev/lingshu-ai，HEAD 224c100293f3d0d8cf28692d04ff361cccfce291。无暂存，未暂存 docs/planning/phase1-sdd-roadmap.md 和 mai-specs/ROADMAP.md，未跟踪为 geo-sandwich 规划及 944 规格。报告写入前 11 文件按路径排序逐文件 SHA256 后再散列 edb855c886c6734a3471c8b0d4ebc63d86dd27f6837999b89141b775375a1825。

按 AGENTS.md、.agents/rules 01–05、架构与计费文档及源码契约抽查，采用 my-analyze-debt 内置 DEBT_ANALYSIS.tmpl.md 裁剪。Node v24.22.3，pnpm check:constraints 退出 0，16 项门禁测试通过，UI 规范通过。未跑业务测试、真机 PG/Redis、迁移或故障注入。下表为 Git 跟踪 TS/TSX 文件扫描，测试按 .test. 或 .spec. 命名计，非覆盖率。API 子域另列，计数重叠。无发现编号的模块仅完成清点与横向筛查，不能据此判断无债务。

|模块|文件|测试文件|关联|
|---|---:|---:|---|
|apps/agent-worker|39|8|D1/D2|
|apps/api|184|45|D1–D4|
|apps/job-worker|22|6|待核验|
|apps/web-admin|203|26|D5|
|apps/web-merchant|174|32|D5|
|packages/agent-runtime|77|17|D1/D2|
|packages/billing|26|10|D2|
|packages/capability-hub|21|3|—|
|packages/compliance|10|1|—|
|packages/core-domains|105|4|D1/D3|
|packages/db|93|8|—|
|packages/kb|20|4|待核验|
|packages/model-runtime|83|18|D3|
|packages/redis|9|2|D3/D4|
|packages/shared|75|23|D5|
|packages/ui|178|40|—|
|apps/api/src/modules/agent|35|3|D1/D2|
|apps/api/src/modules/auth|7|0|—|
|apps/api/src/modules/capability|3|0|—|
|apps/api/src/modules/catalog-pricing|7|2|—|
|apps/api/src/modules/compliance|8|2|—|
|apps/api/src/modules/credit|4|2|—|
|apps/api/src/modules/file|4|1|—|
|apps/api/src/modules/job-control|3|1|—|
|apps/api/src/modules/kb|3|1|待核验|
|apps/api/src/modules/kyb|11|2|—|
|apps/api/src/modules/model-gateway|9|3|—|
|apps/api/src/modules/order|4|1|—|
|apps/api/src/modules/platform-overview|1|0|—|
|apps/api/src/modules/store|5|0|—|
|apps/api/src/modules/subscription|12|4|—|
|apps/api/src/modules/team|12|1|—|
|apps/api/src/modules/tenant|6|0|—|

## 下一步（待选择）

A 讨论共享报价版本与锁价期限，B 讨论临雇变价重确认，C 先设计故障复现矩阵。复查保留 D1–D5，按新证据更新，未关闭任何项。
