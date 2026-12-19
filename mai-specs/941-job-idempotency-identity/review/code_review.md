# 941 代码复评 · 本轮阻断已关闭

**最新结论：七项修复及并发覆盖增量通过定向复评。** 详见末节。全量业务验收仍有未验证项。

## 首评记录（修复前）

2026-12-19，standard，implementing。以 spec/PRD.md 的 AC-01～23、两份设计和已通过的方案评审为依据。队列协议与入库扣费属于 L4。独立只读评审由 business（知识库契约）、queue（隔离与并发）、quality（架构、切换和测试）执行，主审复核路径并检查工作台。以下七项 P1 均阻断，无确认 P0。

基线 40538344c6041dfe9731a9587e54124468f74422 到当前工作区，暂存为空，包含未跟踪实现。排除 940 独立租约改造，交叉文件仅评身份、恢复及调用链。为便于复核，整个非 mai-specs 变更集（含 940）按 git ls-files -m -o --exclude-standard、LC_ALL=C 排序，每文件 shasum -a 256，删除记 D 空格路径，结果逐行再取 SHA256 为 b8c2ea237c09ada4e73583830a3686af4f6a0a1bdbb2d277f9c053dde9bf7ddd。

## 阻断发现

1. **切换遗漏优先级任务（AC-20，新增，Redis 已复现）**。scripts/drain-legacy-support.mjs:52,62 的排空和存活扫描均漏掉 prioritized。packages/model-runtime/src/core/async-job-engine.ts:338 使用优先级 2/5。旧信封会留给新消费者。两处补状态，验证旧任务清零且新任务仍可识别。
2. **恢复时删除新调度器（AC-20，新增，函数已实测，完整流程静态复核）**。apps/job-worker/src/worker-app.ts:756 启动注册后，再以 DRAIN_RESUME=1 运行 scripts/drain-legacy-jobs.mjs:236,269 会先经 scripts/drain-legacy-support.mjs:36-46 删除调度器，最后只恢复队列。若无额外注册，周期任务停止。设计第 6 步要求重注册，apps/job-worker/src/handlers/kb-cutover-drain.pg-redis.integration.test.ts:397 直接 resume 绕开脚本。拆分恢复入口并验证新调度器能连续触发。
3. **限定租户仍全局清队列（AC-20/21，新增，静态）**。scripts/drain-legacy-jobs.mjs:28,41-46,239 的 DRAIN_TENANT_ID 只限制数据库。scripts/drain-legacy-support.mjs:52-55 删除共享前缀下其他租户的旧任务，其他租户文档不会同步补投。共享环境拒绝局部排空或统一作用域。用双租户验证未选租户任务与调度不受影响。
4. **文件版本与原文错配（AC-09/17，新增，静态）**。packages/kb/src/services/kb-management.service.ts:607-649 提交 v2 后才在 :201 重新加载。若 v3 此时已覆盖，packages/kb/src/services/kb-replay-payload.ts:46 会给 v2 填入 v3 的文件编号。packages/kb/src/services/kb-ingest.pipeline.ts:605,648 在 activeVersion 仍为 v1 时允许读取该文件，可能按两个版本重复处理计费。按版本保存文件引用或拒绝过期投递。暂停 v2 入队并提交 v3，验证内容与扣费归属。
5. **并发重跑回写已发布状态（AC-06/17，存量竞争被新增读取放大，静态）**。packages/kb/src/services/kb-management.service.ts:746-760,1300-1308 在资格读取和更新之间加载原文。若第一请求已发布，迟到请求仍可经 packages/db/src/repositories/kb-document.repository.ts:181 把 READY 改回 QUEUED，消费端 kb-ingest.pipeline.ts:605 随即幂等退出，状态无法由该任务恢复。两端均按 FAILED、目标版本且未发布做条件更新，未命中不投递。复测双请求交错后保持 READY。
6. **同键异参并发漏检（AC-19，新增，静态）**。packages/redis/src/bullmq/queue-registry.ts:162,180,188-207 两次预查都为空且复用同一 traceId 和 enqueuedAt 时，竞争失败方跳过指纹比较并返回新增成功。始终校验存储信封，用独立写入标记区分赢家。固定时间与追踪号并发提交不同载荷，断言一成功一冲突。
7. **浏览器存储失败阻断发送（AC-11/12，新增，静态）**。apps/web-merchant/src/pages/workbench/workbench-submit-snapshot.ts:38,42,53-56 直接读写 sessionStorage。存储被禁或额度耗尽时，useWorkbenchController.ts:719 在调用接口前抛错，重试再次执行相同写入。迁移失败还可能中断新会话绑定。捕获存储异常，按会话保留内存快照，验证禁用存储及配额满时首次发送和原键重试。双 UI 门禁对照 v4 与离线 command 逐行检查，变更无新增 DOM、原生控件、色阶或焦点交互。现有快照测试未覆盖控制器异常。

## 验证边界

仓库根目录执行，退出均为 0。

- pnpm --filter @lingshu/shared exec vitest run src/job-identity.test.ts，2 项通过。AC-01/02/04/05 的身份构造仅属局部证据，未证明真实消费。
- pnpm --filter @lingshu/web-merchant exec vitest run src/pages/workbench/workbench-submit-snapshot.test.ts，2 项通过。AC-11～13 仅覆盖快照和分支，需补真实丢回包、原轮次重试与权限变化后的回执。
- node --input-type=module 内联探针，localhost:6379 随机前缀 probe 队列，pause 后添加 priority 2 旧任务和每分钟新 scheduler，依次调用 pauseAndRemoveSchedulers 和 drainLegacyJobsFromQueue，返回 removed 1、prioritized 1、scheduler 0。finally 已 obliterate 并关闭连接。未操作业务队列。
- git diff --check 通过。

复评须补上述反例与真机 PG/Redis 证据。AC-03/06～10/17～19 需核对发布、文本问答重放、缺输入保护、重启及有效扣费次数。AC-14～16 的托管窗口、手动与死信重放、轮询唤醒，AC-20/21 的完整发布及清理隔离，AC-22 静态门禁和 AC-23 全套数据清理本轮未执行。未判定这些验收项通过。仅写本报告，未改实现和阶段。

## 2026-12-19 L4 复评

基线仍为 40538344c6041dfe9731a9587e54124468f74422，非规格工作区同口径指纹 3335536b6273f28255d578fb7899935090262cb97bc399ba0f7ea90cc04c1882。business、queue、quality 独立只读复核原职责，主审执行验证。建议合入本轮修复，不对混合工作区其他需求作结论。

- #1～3 已关闭。scripts/drain-legacy-support.mjs:52-65 扫描优先级队列并过滤租户，回填也过滤租户。scripts/drain-legacy-jobs.mjs:236-272 将清理、补扫和恢复分开。双租户真机用例验证保留另一租户优先级任务、补扫仅一份及恢复后调度器存在。另用随机前缀真实 Worker 和 300ms 调度器运行恢复脚本，观察连续两次执行，清除四个探针队列后无该前缀残留。采纳 quality 的顺序提示，BRIEF 已注明先暂停补扫再恢复，避免与新消费者竞争。
- #4～5 已关闭。kb-replay-payload.ts:41 拒绝过期文件，kb-management.service.ts:754,1299 两端均条件更新。business 追加的并发覆盖反例成立，已在 kb-document.repository.ts:93-99 加租户行锁，kb-management.service.ts:603 同事务分配版本并落原文。独立增量复核通过，真机断言两次覆盖分别得到 2、3 且原文对应，重跑仅一方成功，迟到更新不能覆盖 READY。
- #6 已关闭。queue-registry.ts:181-195 按写入标记判断赢家，回读必核指纹。首次真机回归暴露 undefined 可选字段误冲突，job-id.ts:35-38 改为按传输 JSON 比较后通过。覆盖同时间同追踪并发同参及异参。
- #7 已关闭。workbench-submit-snapshot.ts:38-68 捕获存储读写异常，useWorkbenchController.ts:718-727,1274 按会话保存内存快照。双 UI 规范复查无新增 DOM、键盘、焦点或视觉问题。禁存储时只保证当前页面内重发，刷新后无法依赖持久化。
- 项目门禁另发现 batch-walk-lock.ts:18 的旧续期回退，已直接使用共享租约 checkpoint，未修改门禁规则。

仓库根目录按包执行 pnpm --filter 对应包 exec vitest run，显式传入本地 TEST_DATABASE_URL、TEST_RLS_DATABASE_URL 与 TEST_REDIS_URL。最终通过 36 项，未跳过。

| 包 | 测试文件简称 | 通过 |
|---|---|---:|
| redis | bullmq.redis、lease、lock | 17 |
| kb | kb-job-identity | 2 |
| job-worker | kb-cutover-drain、kb-delay-identity、kb-delay-release、kb-ingest-credit | 11 |
| api | agent-turn-resend | 2 |
| web-merchant | workbench-submit-snapshot | 4 |

db、redis、kb 构建，job-worker、web-merchant 类型检查，pnpm check:constraints（25 项及 UI 校验）、git diff --check 均通过。测试使用各自清理钩子。未做真实浏览器断网端到端、全生产者 AC-14～16 或全库残留审计。以上结论只覆盖本轮修复，不代表全部 23 项业务验收完成。
