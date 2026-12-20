# 940 分布式锁与租约失效感知 · 代码评审

## 发布前补证与结项验证 · 2026-12-20

**全量入口故障审计、旧版本隔离与部署回滚演练及核心真机回归全部通过，满足结项条件。**

- **AC-06 全量入口故障验证**：修复 `packages/redis/scripts/lease-entry-audit.mjs`（跳过已删未提交索引文件 `lua-scripts.ts`，并将 `owner` 解析延后至非封装入口），在真实 PG + Redis 下全仓扫描 `apps/` 与 `packages/` 共 44 处生产锁入口，逐一注入过期并由第二持有者接管，44/44 全部阻止旧持有者继续执行、新持有者保持独占、测试键零残留。
- **AC-08 旧版本隔离与回滚演练**：运行 `packages/agent-runtime/scripts/lease-cutover.mjs`（独立临时无 TCP 监听 Redis，基于基线 `88bb691` 旧写者与当前新版写者多进程演练），依次通过旧写者隔离（`SIGSTOP` + ACL 撤销 + `CLIENT KILL`）、迟到续期被拒、自然排空、新版跨期独占、探针拦截、回退旧版重入与清理，以及 `acquireModelSlot` 组合准入拒绝零扣量验证。
- **工程门禁与真机回归**：`pnpm check:constraints` 全通（SQL 49 / TS 1428 / UI 588，26 项门禁测试 0 失败）；`git diff --check` 无告警；显式注入本机 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL` 执行真机回归全通：`@lingshu/redis` `lease.pg-redis`（6/6）、`@lingshu/agent-runtime` `turn-recovery` + `durable-runtime.pg-redis` + `redis-agent-coordinator.pg-redis`（14/14）及 6 个核心单测套件、`@lingshu/agent-worker` `turn-heartbeat`（2/2）、`@lingshu/api` `kyb` / `order-center` / `model-async-media-speech` / `subscription` / `catalog-pricing` / `agent-hitl-presets-skills-replay` 全通、`@lingshu/kb` `kb-foundation.pg-redis`（1/1）、`@lingshu/core-domains` `file-scene-policy` 全通。

## 修复复评 · 2026-12-20

**本次七项阻断已关闭，修复范围复评通过。** 本结论限定于初评问题与修复增量。全量上线验收仍待补证，未推进 Phase。

基线为 HEAD 88bb6910b3f591c519d9e7db9e2a922f8de2a351 至工作区，含未跟踪源码和测试。git diff | shasum 为 1eaa1d65abd2cb68974be98c64b77c956eec2004，未跟踪文件排除本报告后逐文件 shasum 再汇总为 0202e9cbb62076211d6e738e740d54dc79496340。L4 三位独立只读评审者 runtime_review、model_review、domain_review 分别复核执行恢复、模型计费、订单认证和门禁。首轮复评追加的终态事务暂停、确认拒绝未真正解冻、认领提交窗口失权均采纳，修复后由原评审者分别复核关闭。主审执行测试并核对证据。

|初评项|修复依据与回归|
|---|---|
|1 恢复派发|turn-poller.ts:344 传入双重守卫，turn-recovery.ts:230–297、turn-recovery-signals.ts 保护核验、普通和信号恢复，tool-plane.ts:316–388 在外调和结算前复验。turn-recovery.test.ts 分别注入派发前及执行后失权，断言零重发或零扣费。|
|2 图片备渠道|async-job-engine.ts:401–413、873–950、1013–1020 仅对明确限流切换。claimBackup 比较原代次并与新冻结绑定同事务，回执按新代次写入。model-billing.adapter.ts:87–91 记录零费用证据并确认释放。真库验证 502、503、备发前换锁、备回执丢失、二次轮询不误释放、双 429 两笔冻结均 RELEASED 且动作匹配。|
|3 退款|refund.service.ts:317–323、461–488 在订单行锁内认领 READY。提交后复验失败仅撤销未外调的本次认领。order-center.integration.test.ts:269 起分别在 READY 与 SENT 换锁，同键重试复用原单，渠道调用一次。|
|4 心跳争用|turn-lease.ts:44–63、turn-poller.ts:222–234 与 pg-durable-store.adapter.ts 共用回滚后重试，仅捕获暂停，重新校验原代次。durable-runtime 真库覆盖里程碑和终态事务尾发起续期、单次事件与最终 COMPLETED。隔离测试能力标识，避免模拟未来时钟认领其他用例的轮次。|
|5 等待期限|turn-heartbeat.ts:21–35、80–86 在终止时唤醒等待者并移除监听。两个时钟用例覆盖原租期先到、五秒先到和迟到成功。|
|6 认证|kyb.service.ts:748、811、921 提交后直接返回。撤回链路在可见审计后换锁，断言 HTTP 200、唯一审计和新令牌保留。|
|7 续期门禁|governance.mjs:141–175 检查声明及赋值别名、void 和裸 await，保留消费结果与普通 Schema 用法。|

### 验证与边界

- 显式传入本机 TEST_DATABASE_URL、TEST_RLS_DATABASE_URL 和 TEST_REDIS_URL。Vitest 共 53 项通过。恢复及持久化 13、心跳及 Worker 7、图片与语音 16、订单与积分 7、KYB 4、Redis 6。付费渠道用测试适配器。测试按租户清理 PG，按测试键清理 Redis，图片未知任务在 finally 推进到期释放并发槽。曾出现同租户并发槽耗尽，修正清理后整套媒体测试通过。
- AC-11 在 Redis 客户端原型上计数，一万次本地检查零命令。丢续期响应后 17 个同期限并发请求均成功，源码 lease.ts 的 pending 合并相同续期。AC-08 在独立测试键模拟旧槽占满、排空、新版单名额探针、释放后旧格式重新准入，组合准入拒绝不扣量。
- db、core-domains、model-runtime、agent-runtime 构建通过，api、agent-worker、agent-runtime、redis 类型检查通过。pnpm check:constraints 通过，含 26 项门禁测试。git diff --check 通过。
- 未执行全仓测试、实际旧版进程隔离及部署回滚。AC-06 全量 inventory 的逐入口故障与零残留证明仍未齐备。此次测试验证指定路径，未对共享库所有表和缓存做全量差分。上述事项保留为发布前验收条件。

## 初评原文（历史结论，以上方复评为准）

**修改后重新审查。** L4 核心执行协议，以下 P0/P1 均阻断。按 standard BRIEF、spec/PRD.md、inventory.md 和 TECH_DESIGN.md 核对。独立只读评审 /root/agent（执行与恢复）、/root/model（模型计费）、/root/domain（业务与任务），主审复查调用链并补查门禁。以下采纳各方有路径证据的发现，无相反实测。业务反例为静态推演，未在生产或本地触发真实支付。

基线 HEAD 88bb6910b3f591c519d9e7db9e2a922f8de2a351 至评审前整个工作区，暂存为空。git diff | shasum 为 140fcb41b190c83e239f5468709d097e8b57f095，git ls-files --others --exclude-standard | xargs shasum | shasum 为 37703d893367e8610cc7d840f28f1a96eb104efd。含未跟踪心跳、租约、派发、迁移和规格。未涉及 UI。未找到 FEATURE_LAYOUT.json，采用默认报告路径。

## P0

1. **恢复工具仍能在资格未确认时重发（AC-02/04/05）。** apps/agent-worker/src/turn-poller.ts:343–356 给恢复器传 signal 和受保护的存储，但未传 guard。packages/agent-runtime/src/core/turn-recovery.ts:282–300 等动态加载后直接 executeTool。此时 PG 心跳可以处于 paused，signal 仍未中止，或槽已被替换而本地尚未察觉。后续拒写无法撤销外调。存量恢复分支漏接。透传双重守卫，在恢复派发及结算前复验。阻塞加载后换槽或挂起 PG 续期，断言旧执行零次新增派发和扣费。
2. **图片备渠道存在重复付费风险（AC-05/06）。** packages/model-runtime/src/core/async-job-engine.ts:409–422、644、855–859、910–949 将非超时 502 也视为可切换。主渠道已受理但网关返回 502 时，profile 有备选就可能再次提交。外层检查覆盖不到重新冻结后的备请求，异步备渠道返回后才更新关联。存量容灾分支漏接。仅明确未受理才切换，未知保留查证，备发前持久化新尝试与冻结关联并复验。覆盖主已受理返回 502、备发前接管、备回执丢失，分别断言无重复发送且可追账。

## P1

3. **未发出的退款持续占额（AC-06/09）。** packages/core-domains/src/order/refund.service.ts:407–455、555 在 PENDING 提交后新增检查。此处失权则渠道从未收到请求，同键重试命中原单直接返回，后续只能查单。原崩溃窗口扩大到正常失权。区分未派发与结果未知，允许新持有者原子认领未发原单。提交后换锁再同键重试，验证仅占额一次、派发一次。
4. **正常心跳可能导致里程碑失败（AC-01/04）。** packages/db/src/repositories/agent-turn.repo.ts:187 共享行锁阻塞续期更新。新增 apps/agent-worker/src/turn-heartbeat.ts:57–68 将在途续期标为暂停，packages/agent-runtime/src/adapters/pg-durable-store.adapter.ts:55、216 在事务尾抛冲突。若冒泡到 apps/agent-worker/src/turn-poller.ts:587–595，续期恢复后仍可能写 FAILED。回滚释放锁后等待确认，仅重试同代纯事务。用行锁屏障跨正常心跳，验证一次提交且不误失败。
5. **五秒到期不能解除等待（AC-04/09）。** apps/agent-worker/src/turn-heartbeat.ts:40、56–68 新增的 alarm 触发 abort，但 checkpoint 仍在等未决的 renew。让等待与终止信号竞速并清理监听。令 PG 响应晚于窗口，断言检查按较早期限拒绝、晚到成功不恢复。
6. **认证已提交却报失败（AC-10）。** apps/api/src/modules/kyb/kyb.service.ts:748、812、923 在事务和审计提交后、返回视图前新增远程检查。此时换锁会让客户端收到失败。删除纯返回前检查，保留写入前保护。提交后换令牌，验证返回成功、审计唯一、新锁仍在。
7. **门禁漏过别名（AC-12）。** scripts/constraints/governance.mjs:161 新规则依赖变量名后缀。仓库根用 node --input-type=module 调用 inspect('apps/api/src/demo.ts','const h=lease; void h.extend();') 实测退出 0，结果 []。追踪简单别名和结果丢弃，补该负例及合法 extend 正例。

## 验证边界

仓库根 git diff --check 无输出。node --test scripts/constraints/governance.test.mjs 通过 9/9。显式注入项目本机 TEST_DATABASE_URL、TEST_RLS_DATABASE_URL、TEST_REDIS_URL 后运行 pnpm --filter @lingshu/redis exec vitest run src/lease.pg-redis.integration.test.ts，退出 0，5/5 通过。覆盖 AC-02/03/04/07 的部分 Redis 行为及组合准入，不能证明 PG 与业务联动。未跑全仓、迁移或业务集成。复评需补上述故障回归、AC-06 逐入口清理记录、AC-08 旧写者隔离与排空回滚演练、AC-11 长流命令计数与慢续期并发证据。未改变 Phase 或验收状态。
