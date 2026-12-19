# 942 代码评审

## 结项归因复核 · 942 通过

在相同本地 PostgreSQL 与 Redis 上比较三种代码状态。干净基线 `9c824ab` 三套 Agent API 测试 15/15；应用仅含 942 的隔离候选，同样三套 15/15；含并行开发改动的工作区为 9/15。六项失败均未在 942 候选复现。

940 的 Agent 仓储改动解释了具体失败路径。三项重新认领遇到新增的 QUEUED 状态与 fencing 初始值条件。一项旧代状态写入由返回 false 改为抛错。HITL 用例以 fencingToken 0 进入执行，被新增的 RUNNING 与有效租约条件拦在首次里程碑提交。随后依赖该会话的回放用例没有事件。涉及 [Agent Turn 仓储](../../../packages/db/src/repositories/agent-turn.repo.ts) 的实现保留在原工作区，未纳入 942。

恢复隔离候选后，完整 942 真机专项重跑 9 文件 14/14，两个超过 60 秒的续租场景及失锁回归均通过。此前同批验证另有一次非 Agent 失败，临时日志已丢失，无法追溯，完整重跑未复现。六项 Agent 失败记录归属 940，解除 942 的合并条件。

独立提交通过批次锁适配层兼容基线锁和托管锁。基线使用持有者条件续期，托管锁使用远程执行权检查，两条路径都将失权转为当前项未完成。混合工作区的最终失权用例 3/3，隔离候选 Worker 冒烟 5/5、订阅 HTTP 2/2、全仓构建 16/16、API 类型检查与约束检查通过。

## 上一轮复评 · P1-4 / P1-5 修订

L4，standard。基线 HEAD `9c824aba490c13015f2e7c88281830ff82646668`，暂存区为空。复核 942 PRD、技术方案与当前工作区，含新增文件。代码指纹为 `68630715650ddcd2a82fdb9d37fc5943150ed38217facf93612e79dfb9b93e4e`，沿用下节计算方式。940 的托管租约和 941 的共享库互斥只核对与 942 的交叉路径。两个场景的个人记忆均为空。

| 项目 | 复核结论 |
| --- | --- |
| P1-4 固定总时限 | 对账和结转显式采用 `until-release`。Redis 仍以 60 秒 TTL、持有者与修订校验控制每次续期，本轮只释放自己的锁。回归对旧数值上限缩至 1.2 秒，当前模式保留业务 TTL，并在超过 60 秒时验证竞争任务跳过及尾部结果。 |
| P1-5 查询账户期间失权 | 指定户和全量入口均在查询返回后复验，写核销前继续检查。纯缓存纠偏前检查权限，已提交核销仍完成版本保护的同步。失权分支保留游标，精确核对扫描数、未完成数及核销流水和 Redis 漂移。 |
| 复评新增的结转行锁窗口 | 取得订阅行锁后、第一笔结转前复验。失权使当前租户事务回滚，桶游标保留。新增真机用例在查询返回前删锁，验证扫描 0、未完成 1、零结转记录。 |
| P2-1～4 | 中断重跑与小页验证全账户访问集合，计价观测按尾页模型核对已定价调用和净节省，抢锁跳过断言扫描数为 0。 |

三路独立只读复评均已回传。契约职责核对进度和已提交项处理语义。隔离职责提出结转行锁等待后的新副作用窗口，补修后确认关闭。架构与测试职责复核锁策略复用、两种对账入口的精确进度、合法计价夹具及结转回归。三路未报告剩余的 942 阻断路径，执行结果由主审核对。

本机应用角色连接为 `Etc/UTC`、`ISO, MDY`。游标仍依赖 ISO/UTC 时间文本排序，部署连接设置尚无证据。未变更已评设计中整户结转事务与已提交后同步的边界。

### 验证与合并意见

本轮 942 发现全部关闭。**当前工作区有条件合并**，全量 API 缺少绿灯。

- 最终代码以显式测试连接串运行 PostgreSQL + Redis 专项，API 8 文件 12/12，Worker 冒烟及 941 两份共享锁交叉用例 3 文件 8/8，其中冒烟 5/5。真实 Redis 租约 5/5，shared 遍历 7/7。
- `pnpm turbo run build` 16/16，`pnpm --filter @lingshu/api typecheck`、`pnpm check:constraints`、`git diff --check` 均通过。
- 本轮全量 API 在最后两处回归增强前执行，198/204 通过，失败集中于 Agent 等待/控制、执行权及 HITL 回放。最终代码重跑这 3 份失败套件，仍复现相同 6 个失败。调用栈含 `agent-turn.repo.ts` 的 headless 认领与 fencing 分支，942 专项未出现失败。
- 结束后复核三把业务和测试锁均不存在，QUEUED 文档与本轮计价填充、调用日志无残留。共享库剩余 3 户的开户时间均早于本轮验证，保留原有数据。

---

## 上次复评 · 修改后重新审查

本节取代下方历史结论。L4，standard，HEAD 9c824aba490c13015f2e7c88281830ff82646668，暂存为空。复核工作区已跟踪差异和未跟踪实现，按 942 PRD、TECH_DESIGN、CODE_DESIGN 与下方 AC-01～18 矩阵核对。940 租约与 941 测试仅审交叉影响，排除其他功能及工作台提交快照。采样指纹 9ea66bb95a00e4290f7dace33ff38418f1185931fd74f851f413da1ca62fd620，仓库根执行 `(git diff HEAD; git ls-files --others --exclude-standard apps packages scripts | LC_ALL=C sort | xargs shasum -a 256) | shasum -a 256`，包含并行改动。

### P1-4 正常长跑会在 15 分钟被迫中断（阻断）

`packages/core-domains/src/credit/credit-reconciliation.job.ts:187,192` 和 `packages/core-domains/src/subscription/subscription-carryover.job.ts:218` 固定总时长 900000 ms。`packages/redis/src/lock.ts:29` 进入 `lease.ts:98,129`，续期也无法越过绝对截止时间。即使 Redis 健康，超时仍会失锁。全量对账每次从头开始，若前段持续耗时超过 15 分钟，尾户会反复漏检。940 技术设计第 42 行的扫描建议值依赖断点恢复，与 942 FR-02、NFR-02 冲突。

主审在 packages/redis 用 node --input-type=module 调用 dist/lock.js 的 createRedisLock，真实本机 Redis DB 0，随机 system 资源，ttlMs=400、maxDurationMs=1200、autoRenew=true。约 650 ms 远端检查通过，累计 1350 ms 返回 LEASE_LOST，释放后 EXISTS=0，退出 0。验证了租约机制，未运行 15 分钟业务任务。建议保留有限租约和失锁保护，让同轮任务在到期前安全交接冻结边界与进度，或对齐两份规格后调整续租策略。缩短时限复验跨界后末户纠偏、末桶入账与并发互斥。

### P1-5 查询账户期间失锁后仍可启动核销（阻断）

`packages/core-domains/src/credit/credit-reconciliation.job.ts:74–81,109–116,143` 在 findAccount 前检查执行权。查询期间若失锁，指定户和全量入口仍调用 reconcileAccount，直到返回后才检查。`packages/core-domains/src/credit/credit-reconcile.service.ts:18–23` 读取缓存后启动核销事务。新任务可能已接管，旧任务仍会启动纠偏，违反 BR-14、AC-15。静态确认控制流，未动态制造竞争。

建议把执行权检查传入对账服务，在核销和缓存纠偏前复核。失锁单独向上返回，避免普通异常分支吞掉并推进游标。在 findAccount 返回前撤锁，断言两个入口均不启动核销、漂移保留、当前户计入未完成。

### 独立意见和复验范围

三路只读复核已回传。采纳隔离与恢复两项阻断，契约复核未发现其他阻断。测试复核确认旧 P1-1 代码缺口关闭，`apps/job-worker/src/handlers/kb-cutover-drain.pg-redis.integration.test.ts:116,149` 和 `kb-ingest-credit.pg-redis.integration.test.ts:121,153` 已获取并释放共享锁。旧 P1-2、P1-3 留作待验证，本轮未重跑共享库 worker 冒烟、全量 API 与全仓构建，历史失败不推定为当前失败。修复后需在同一版本补跑。

根目录 `pnpm --filter @lingshu/shared exec vitest run src/batch-walk.test.ts` 退出 0，7/7 通过。AC-01～10、12～14、16～18 沿用下方历史覆盖记录及限制，未重跑 PG。AC-11 的 65 秒等待不足以证明跨总时限续租，AC-15 仍缺查询中失锁场景。保留 P2-1～4，另核对部署连接 UTC 与 DateStyle，避免时间文本排序误判。git diff --check 提示 packages/shared/src/index.ts:52 文件尾多余空行，非阻断。

---

## 上轮评审原文（历史证据）

| 项 | 值 |
|---|---|
| 日期 | 2026-12-19 |
| 风险 | L4（积分账户全量对账、月赠结转覆盖、计价目录读全） |
| 结论 | 修改后重新审查 |
| 比较基线 | HEAD `9c824aba490c13015f2e7c88281830ff82646668`（`main`，merge-base 相同）之上的工作区未提交实现 |
| 主审 | 本次对话中的主审 |
| 独立评审 | 契约/验收、隔离/锁/恢复、架构复用/测试可信度均已回传 |
| 工作区指纹 | 主审结束时 `4a0239906775462c1f04beac27853df61753e9343d945c5820062392c83fbed3`。评审期间工作区继续变化，三路独立指纹均未复现任务给定值 `7bd22a607b58b70c57358d33cea60b07e25819d4a9a599a63764fd01aed0da88` |

个人记忆：`code-review` 场景无已生效偏好。

项目未提供 `mai-specs/FEATURE_LAYOUT.json`，本报告按默认路径 `review/code_review.md` 产出。有效需求来源是 [spec/PRD.md](../spec/PRD.md)。Profile 为 standard。本评审不改规格、源码、测试、Phase 或 ROADMAP。工作区同时含 940 / 941 未提交改动；它们只在影响 942 验收或共享库互斥时进入本报告。

## 总体结论

生产路径已经按冻结名单分批走完：全量对账用微秒 `freezeAt` 和 `(created_at, tenant_id)` 游标；月赠结转按 `(expiresAtText, id)` 翻页后按租户整户提交；计价目录 `loadAllModelMetersMap` 翻到 `hasMore === false`。指定租户对账入口保留。旧 P1-1 已关闭：AC-08 访问集合只记全局翻页，第 501 个待结转桶放在第二户更晚微秒。旧 P1-2 已关闭：抢串行锁的套件 hook 超时为 610 秒。上一轮点名的 lead-center、subscription.http、refund-plan 已补抢锁。

挡住合并的仍是 L4 验收证据，不是已经坐实的生产漏扫。设计 §2.5 要求会开户或抢同一把业务锁的真机共用 `ls:sys:lock:test:batch-walk-serial`。`apps/job-worker` 里两份 941 真机仍会 `grantCredits` 开户并删除 `credit_accounts`，全文没有这把锁。架构职责在全量 `@lingshu/api` 套件中看到 AC-02 访问集合缺少 `tn_drain941_*`，与这条缺口一致。worker 冒烟当前被共享库残留 `QUEUED` 文档打断，T7 证据不成立。当前工作区全仓 turbo 还被 940 的 `packages/redis/src/slot.ts` 构建失败挡住，主审此前在补锁后跑通的 27/27 不能直接当作本轮合并证据。

L4 三路独立意见都已回传。契约职责给出建议合并；隔离职责给出有条件合并；架构职责给出修改后重新审查。主审复核后采纳架构职责的阻断判断，不采纳隔离职责“未抢锁清单为空”。

## 范围与证据

工作区相对 HEAD：staged 为空。unstaged 与 untracked 同时包含 942 实现、测试，以及 940 / 941 改动。方案评审已于 2026-12-19 通过，见 [design_review.md](design_review.md)。

本地真机：PostgreSQL `lingshu-postgres`，时区 `Etc/UTC`。Redis 可连。`TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`，`TEST_REDIS_URL=redis://localhost:6379/0`。主审在三路回传后用 postgres 超级用户核对：`credit_accounts=0`，串行锁键不存在，`agent_skills` 平台技能 33 条。共享库仍留 10 个测试租户，以及 5 条 `QUEUED` 文档：4 条属于已不存在的 `tn_mxu2zzp8734911d65e32aeb0`，1 条属于仍在的 `tn_drain941_mxu4a6eo`。

| 验收 | 实现位置 | 本轮证据 |
|---|---|---|
| AC-01 | 无 `tenantId` 时冻结后 `walkFrozenBatches`；访问集合按户记录 | 契约与架构隔离真机：访问集合等于 freeze 期望集合，末户 Redis 修回 20，`unfinished=0` |
| AC-02 | 同上，`batchSize` 只作页大小 | 隔离 942 套件通过，并断言末户漂移修复。全量 API 套件中该断言曾因 `tn_drain941_*` 失败，见 P1-1 |
| AC-03 | 账户游标用 `created_at` + `tenant_id` | 同微秒 3 户均访问，末户漂移修复 |
| AC-04 | 单户失败返回 `failed` 后继续 | 末户仍修复，`failed=1`，`unfinished=0` |
| AC-05 | 重跑仍走原 `reconcileAccount` 与原幂等 | 全量重跑后账本、桶合计、流水条数、Redis 与重跑前一致 |
| AC-06 | 列举抛错由 `unfinishedAfterThrow` 收口 | 中断时 `completed=false`、`unfinished>0`、`scanned=2`；再跑 `unfinished=0`。再跑未记录访问集合，见 P2-1 |
| AC-07 | 冻结上界 `created_at <= freezeAt` | 本轮不含冻结后新户，下一轮包含 |
| AC-08 | 全局桶游标走完；同户再翻页读完全部候选桶 | 全局 `visited` 排除单租户列举；第二户更晚微秒末桶被结转，`grantedCount=1`。旧 P1-1 关闭 |
| AC-09 | 幂等键仍为 `carryover:{bucketId}` | 重跑 `grantedCount=0`，结转桶仍 1 |
| AC-10 | `loadAllModelMetersMap` 读完全部分页 | 第 501 条在列表、导入、就绪度、路由、按键查询为已定价。观测汇总仍是 `>= 0`，见 P2-2 |
| AC-11 | 业务锁 `autoRenew` + 副作用前 `extend()` | 对账与结转超过 60 秒后第二份 `skipped` |
| AC-12 | 指定租户、无账户、抢锁失败跳过 | 指定 A 只访问 A，B 漂移保持 999999；无账户 `scanned=0`；锁占用返回跳过。跳过未断言 `scanned=0`，见 P2-3 |
| AC-13 | 对账前 `findAccount`，缺失则跳过 | 删户不失败、不重建；其余开跑账户仍被访问 |
| AC-14 | 失败户下一轮再处理 | 第二轮失败户再次访问且 `failed=0` |
| AC-15 | 失锁后停止后续副作用 | 对账失锁后末户 Redis 仍漂移；结转在第一户入账后失锁，第二户未入账 |
| AC-16 | 游标未前进则停滞退出 | 第二页返回同一结束游标后停止，`stalled=true` |
| AC-17 | `clampBatchSize` 后继续翻页 | `batchSize=10` 仍访问本次 21 户。未再要求覆盖开跑前账户，见 P2-4 |
| AC-18 | 结转按租户隔离失败 | `batchSize=1`，第一户失败后第二户末桶仍结转 |
| 指定租户 / JobScope | 指定租户不走全量；有 scope 用 `scope.now` 并强制 `tenantIds` | 契约职责回归 `subscription.pg-redis` 通过 |
| 无参结转 | worker 调用 `runCreditCarryoverJob()` | 无 scope 冻结走 `clock_timestamp()::text` |
| 微秒仓储 | 列举返回 `::text`，核销可绑原文 | `credit-cursor` 通过 |
| NFR-06 | 迁移与 schema 增加 `(created_at, tenant_id)` 索引 | 关闭 seqscan 后计划走该索引；当前表规模小，默认计划仍可能 Seq Scan |
| T7 worker 冒烟 | 对账限定本次租户，跳过无范围结转，调度器关闭 | 当前失败于 `kb.vector-sweep`，见 P1-2 |

已执行：

- 主审静态复核 AC-08 全局访问集合、串行锁覆盖、hook 超时，以及 AC-02 / AC-05 / AC-12 / AC-13 / AC-15 / AC-18 当前断言。
- 主审确认 `kb-cutover-drain` 与 `kb-ingest-credit` 调用 `grantCredits`、删除 `credit_accounts`，且没有 `acquireBatchWalkSerialLock`。
- 契约职责：942 相关真机 11 文件 / 29 测试通过；`lead-center.http` 2/2、`subscription.http` 2/2、`refund-plan` 5/5；`pnpm check:constraints` 通过。
- 架构职责：隔离 942 真机 9 文件 11/11 通过；全量 `@lingshu/api` 197/201，含 AC-02 失败。
- 隔离职责：锁键落在 Redis DB 0 而非 DB 5；lead-center + subscription.http + refund-plan 9/9；对账与结转 AC-11/15 通过；worker 冒烟 4/5。
- `pnpm check:constraints` 通过。启发式提示：目录翻页与结转循环 I/O（P2），结转点数 `Math.floor`（B2）。对应实现是读完全页和整数点数。

未执行 / 未复现：

- 主审本轮未再跑全仓 turbo。契约职责看到 `@lingshu/redis#build` 因 `packages/redis/src/slot.ts` 失败；架构职责看到 turbo 停在 `@lingshu/agent-runtime`。这两处都属评审期间出现的 940 改动。
- 未清掉残留 `QUEUED` 文档后重跑 worker 冒烟。
- 未在 941 开户真机补锁后重跑全量 API / turbo。
- Hold 回收与过期桶核销首批截断（REG-04，本次范围外）。

## 关键发现

没有已证实的 P0 生产漏扫、重复结转或指定租户被改成全量。

### 已关闭

- **旧 P1-1 AC-08 访问集合**：`subscription-carryover-walk.pg-redis.integration.test.ts` 第 44–50 行只记录全局翻页；第 21–27、60 行把第 501 个待结转桶放到第二户更晚微秒。全局只取第一页时，末桶不会进入 `visited`，也不会 `GRANTED`。
- **旧 P1-2 hook 超时**：抢锁套件使用 `BATCH_WALK_SERIAL_HOOK_TIMEOUT_MS`（610000）。隔离职责观察到并行等锁超过默认 10 秒后仍通过。
- **旧 P1-3 部分文件**：`lead-center.ts`、`subscription.http.test.ts`、`refund-plan.pg-redis.integration.test.ts`、`capability-hub` 开户真机已抢同一把锁。

### P1-1 941 开户真机仍不抢串行锁

- 位置：`apps/job-worker/src/handlers/kb-cutover-drain.pg-redis.integration.test.ts` 第 111–118、230 行开户，第 133 行删除 `credit_accounts`；`apps/job-worker/src/handlers/kb-ingest-credit.pg-redis.integration.test.ts` 第 116–123、174 行开户，第 139 行删除账户。两文件都没有 `acquireBatchWalkSerialLock`。
- 触发：`turbo run test` 并行跑 `@lingshu/api` 与 `@lingshu/job-worker`，或全量 API 对账与这两份 941 真机重叠。
- 机制：全量对账按开跑快照要求访问集合覆盖当时全部账户。941 测试若在快照后删户，BR-02 允许跳过已删户，AC-02 仍会因快照户不在访问集合而失败。若 941 测试在冻结窗口内开户，也可能改写对账名单或 Redis 余额。
- 影响：设计 §2.5 的跨包互斥没有覆盖全部开户真机。共享库全量对账的验收结果不稳定。
- 归因：942 把对账改成共享库全量扫描后，设计要求会开户的真机共用该锁。这两份 941 文件属于当前工作区，上一轮检索漏掉了它们。
- 证据：静态确认开户、删户且未抢锁。主审回传后仍看到租户 `tn_drain941_mxu4a6eo`。架构职责独立跑全量 `@lingshu/api` 时，AC-02 失败信息为缺少 `tn_drain941_mxu41b56`。隔离 942 套件中该用例通过。
- 是否阻断：是。
- 最小修复：这两份真机用原始 `TEST_REDIS_URL` 抢 `test:batch-walk-serial`，hook 超时不少于 610 秒，结束后释放。AC-02 继续按冻结时刻可见集合断言。
- 复验：检索共享库 `grantCredits` 真机，确认均获取该锁；再跑隔离 942 套件、全量 `@lingshu/api` 与 `@lingshu/job-worker`。

### P1-2 worker 冒烟被共享库残留 QUEUED 文档打断

- 位置：`apps/job-worker/src/worker-app.pg-redis.integration.test.ts` 第 261–308 行；`apps/job-worker/src/handlers/kb-handlers.ts` 第 179–222 行。
- 触发：共享库存在超过 120 秒的 `QUEUED` 文档，且 `loadReplayableIngestPayload` 无法重建入队载荷。
- 机制：冒烟已把对账限定为本次租户、跳过无范围结转，但仍执行全局 `kb.vector-sweep`。补投失败会抛出 `知识库残留向量补清或漏投补扫失败`，后续守护任务断言走不到。
- 影响：设计 T7 要求 worker 冒烟证明守护任务可跑通。当前 4/5 或独立重跑失败，不能作为通过证据。这不是 942 遍历实现缺陷。
- 归因：残留来自共享库上的 941 / 其他真机，不是 942 对账或结转写坏。主审回传后仍有 5 条 `QUEUED` 文档。
- 证据：契约、隔离、架构三路都看到同类失败。架构职责对 4 条孤儿文档调用 `loadReplayableIngestPayload`，均返回 `KB_DOCUMENT_SOURCE_MISSING`。
- 是否阻断：是，作为 T7 复跑条件。
- 最小修复：清掉孤儿 `QUEUED` 文档及其知识库行；941 真机结束后必须删掉本次文档。冒烟本身不必改成全库扫描豁免，除非清理后仍会被无关残留反复打断。
- 复验：超级用户确认无 `QUEUED` 残留后，重跑 `worker-app.pg-redis.integration.test.ts` 至全部通过。

### P1-3 本轮全仓测试结果不能作为合并证据

- 位置：当前工作区 `packages/redis/src/slot.ts`、`packages/redis/src/index.ts` 第 9 行；以及 940 的 agent-runtime 租约改动。
- 触发：独立评审重跑 `turbo run test`。
- 机制：契约职责看到 redis 构建失败；架构职责看到 agent-runtime 失败后 api / job-worker 未跑完。
- 影响：主审此前在补锁后记录的 turbo 27/27、`@lingshu/api` 199/199，本轮独立评审未能复现。
- 归因：940 未提交改动，不是 942 遍历路径。
- 证据：三路指纹均与任务给定值不一致。主审结束时 `slot.ts` 仍在工作区，并被 `packages/redis/src/index.ts` 导出。
- 是否阻断：是，作为合并前复验证据缺口。它不单独证明 942 生产缺陷。
- 最小修复：在 942 相关复验窗口内，先让当前工作区能够完成 `@lingshu/redis` 与 `@lingshu/agent-runtime` 构建，或把 940 改动移出本轮 942 复验基线。
- 复验：显式传入 `TEST_*` 后重跑 `pnpm exec turbo run test --concurrency=2`。

### P2-1 AC-06 再跑未观察“全部账户被访问”

- 位置：`apps/api/src/modules/credit/credit-batch-walk-resume.pg-redis.integration.test.ts` 第 38–39 行。
- 触发：全量对账在第一页后列举失败，再触发一次。
- 机制：再跑只断言 `unfinished===0`，没有记录访问集合。
- 影响：若实现改成跨轮断点续跑，只要最终未完成是 0，这条用例仍可能通过。
- 证据：静态确认。生产 `walkFrozenBatches` 每次从空游标开始。
- 是否阻断：否。
- 最小修复：再跑时记录 `visited`，断言覆盖中断前名单。

### P2-2 AC-10 观测汇总未观察第 501 条已定价

- 位置：`apps/api/src/modules/model-gateway/model-gateway-catalog-walk.pg-redis.integration.test.ts` 第 229–231 行。
- 触发：目录总数至少 501，目标规则落在第 501 条之后，调用观测汇总。
- 机制：只断言 `totalCalls >= 0` 与 `cacheSavingsPricedCalls >= 0`。
- 影响：PRD 要求观测汇总中该模型显示为已定价。当前只能靠共用 `loadAllModelMetersMap` 作静态推断。
- 是否阻断：否。其余调用点已观察。
- 最小修复：为第 501 条模型写入带缓存的调用，断言截断目录时已定价计数会失败。

### P2-3 AC-12 跳过路径未观察扫描为 0

- 位置：`credit-batch-walk-resume.pg-redis.integration.test.ts` 第 81–83 行。
- 触发：对账业务锁已被占用，再次触发全量对账。
- 机制：只断言 `skipped===true` 且 `completed===false`。
- 影响：若跳过仍扫账户，这条用例可能发现不了。
- 证据：实现返回 `scanned=0`。
- 是否阻断：否。
- 最小修复：跳过那次断言 `scanned===0` 且访问集合为空。

### P2-4 AC-17 未要求访问开跑前账户

- 位置：`credit-batch-walk.pg-redis.integration.test.ts` 第 89–93 行。
- 机制：只检查本次 21 户。AC-01 已用 freeze 期望集合覆盖全库访问。
- 是否阻断：否。

### P2-5 设计接受项与历史观察

- 单租户窗口桶累加进内存（旧 P2-3）：设计接受 501 规模。
- 遍历把 `skipped` 计入 `success`（旧 P2-4）：设计评审已接受。
- AC-08 用 501 个已结转同户桶加第二户第 501 个待结转桶，覆盖了全局走完；同户 501 个待结转桶的租户内翻页目前由较小规模用例覆盖。
- worker 冒烟超时 20 秒，且不读 `unfinished` / `completed`。调度器已关闭。
- 部分合规 / 路由真机注册商家后不删租户。当前这些租户没有 `credit_accounts`，不进入全量对账名单。
- `refund-credit-scope` 的 afterAll 在 `!pool` 时直接返回。若抢锁成功后建池失败，串行锁要等 TTL 才掉。

## 独立意见裁决

三份意见使用同一 HEAD，职责不同。评审期间工作区指纹变化，主审按结束时文件内容和超级用户残留复核。

| 职责 | 执行者 | 独立结论 | 主审裁决 |
|---|---|---|---|
| 契约、验收与回归 | [契约与验收复评](778462e8-58b1-49cc-8e26-50eea1b16075) | 建议合并；旧 P1-1 关闭；剩余 AC-06/10/12 为非阻断 P2 | 采纳 AC-08 关闭和 P2 观察缺口。不采纳无条件合并：未把 941 开户真机漏锁和 worker 冒烟失败升为阻断 |
| 隔离、锁与失败恢复 | [隔离锁与恢复复评](f79f84fa-6184-4860-ac82-f8022aa00f4c) | 有条件合并；未抢锁清单为空；worker 冒烟 4/5 | 采纳锁 URL、hook 超时、AC-11/15 和冒烟失败。不采纳“未抢锁清单为空”：两份 941 真机开户删户且未抢锁 |
| 架构复用、规模与测试可信度 | [架构与测试可信度复评](09c6e9ce-7785-4b43-871a-106aa22edbec) | 修改后重新审查；P1 为 941 漏锁、worker 冒烟失败、全仓结果未复现 | 采纳。AC-02 在全量套件中的失败与 941 漏锁一致 |

契约职责把 AC-02 标为已覆盖。主审同意隔离 942 套件中的断言已经补上末户修复，但全量套件仍可能被未加锁的 941 开户测试打断，因此 AC-02 的合并证据目前不稳。

## 待验证事项

1. 给 `kb-cutover-drain` 与 `kb-ingest-credit` 补上串行锁和 610 秒 hook 超时后，重跑隔离 942 套件、全量 `@lingshu/api` 与 `@lingshu/job-worker`。
2. 清掉残留 `QUEUED` 文档后，重跑 worker 冒烟至全部通过。
3. 当前工作区能够完成 redis / agent-runtime 构建后，重跑 `pnpm exec turbo run test --concurrency=2`。
4. 复验结束后用 postgres 超级用户确认 `credit_accounts=0`、无本次测试租户残留、串行锁键不存在；若清理误删平台技能，恢复 `agent_skills` 中 `tn_platform` 的 33 条官方技能。

## 其他建议

- 对账 `findAccount` 与 `reconcileAccount` 内部 `ensureAndLockAccount` 之间仍有删户后重建窗口。设计已接受，本次 AC-13 覆盖了访问前删户。
- Hold 超时回收、过期桶核销仍按首批上限取数，登记在 REG-04，不纳入本次修复。
- 维护队列并发 2 未改，登记在 REG-05。

## 下一步

先修复 P1-1，清掉 P1-2 残留并复跑冒烟，再在可构建的工作区复验全仓测试，然后复评 Feature 942。可直接发送：`/my-implement-code 942`，范围限定为 941 开户真机补抢 `test:batch-walk-serial`、清理共享库 `QUEUED` 残留并重跑 worker 冒烟与全仓测试。
