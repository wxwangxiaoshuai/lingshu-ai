# 943 代码评审

| 项 | 值 |
|---|---|
| 日期 | 2026-12-18 |
| 风险 | L3（共享测试环境隔离；后续业务决策同时改了套餐权益契约） |
| 结论 | 建议合并 |
| 比较基线 | HEAD `aed48e9e2526574cab7d8bbafbbf3309b793ae3e` 之上的工作区未提交实现 |
| 主审 | 本次对话中的主审 |
| 独立评审 | 契约/回归、隔离/并发/恢复均已回传，无 P0/P1。主审复核后维持下列 P2 |

个人记忆：`code-review` 场景无已生效偏好。

## 总体结论

主审沿回收谓词、心跳、知识库试点和套餐权益撤销读完实现，没有看到 P0 或需要先改代码的 P1。本地真机复跑了锁、运行夹具、行回收、积分闸门、知识库中断回收和组织不限量，这些目标用例通过；缺 `TEST_REDIS_URL` 时对应用例是失败而不是跳过。

L3 的两份独立意见都已回传，基线同为 HEAD `aed48e9` 上的工作区。契约与回归没有 P0/P1，指出知识库空登记会跳过键断言，主审核对后记为 P2。隔离、并发与恢复对误登记、并行运行、心跳竞争、中途失败、通配前缀、哨兵和无 PostgreSQL 回收器做了反例追踪，没有发现会误删或丢凭据的路径，也没有另立 P0/P1。主审没有异议。P2 不阻断合并。代码评审到此结束，Phase 与 ROADMAP 仍由编排者处理。

## 范围与证据

有效需求是 [spec/PRD.md](../spec/PRD.md) 的 AC-01～AC-06、BR-01～BR-05，以及文末 2026-12-18 决定：门店数和员工数不再作为套餐限制；原子审批、手机号唯一、门店归属和最后一家营业门店保护仍然成立。设计以 [design/TECH_DESIGN.md](../design/TECH_DESIGN.md) 为准。本评审不改规格、源码、Phase 或 ROADMAP。

工作区相对 HEAD 包含夹具、全仓集成测试的连接检查、Turbo `test` 缓存关闭，以及上述套餐决策带来的权益、迁移和管理端/商家端展示。5 号库套件仍按 REG-04 保留。

| 验收 | 实现位置 | 本轮证据 |
|---|---|---|
| AC-01 | 知识库 HTTP 试点登记租户/用户，名称带 `lsit:{runId}:`，收尾走同一删除过程 | 静态核对试点断言与哨兵；中断回收用例真机通过。完整 HTTP 权限矩阵本轮未重跑 |
| AC-02 | `canDeleteRedisKey` 拒绝 `ls:sys:test_run`、`ls:sys:test_sentinel:`、`ls:sys:lock:` | 谓词单测 3 项通过；真机夹具断言哨兵仍在 |
| AC-03 | 心跳超时 15 分钟；清扫用真实 `Date.now`；注入的 `now` 只把心跳写成过去 | 真机夹具与知识库联合回收通过：活跃运行保留，超时运行被清掉 |
| AC-04 | 租户名、用户显示名不匹配则跳过该行及其子表；键必须同时在登记和标记中 | 行回收真机 1 项通过：误登记的无标记租户、门店、知识库和用户仍在 |
| AC-05 | 内存锁和内存积分闸门已不在业务源码中；锁 3 项、Lua 闸门 4 个结果、组织不限量并发 | 本轮锁 3/3、闸门 1/1、组织不限量 1/1 通过。四个 HTTP 文件本轮未整包重跑 |
| AC-06 | 只读 `TEST_*`；`runSuiteSetupOnce` 挂在 `beforeEach`；`turbo.json` 的 `test.cache` 为 false | 不导出 `TEST_REDIS_URL` 时锁与夹具 5 失败、0 跳过，退出码 1，提示启动 Redis，输出不含连接串。注入变量后同一命令 5/5。全仓 `pnpm test` 的缓存日志本轮未重放 |

已执行：

- 无 `TEST_REDIS_URL`：`packages/redis` 下锁与运行夹具，5 失败、0 跳过，退出码 1。
- 显式 `TEST_REDIS_URL=redis://localhost:6379/0`：上述 5/5 通过。
- 同时注入 `TEST_DATABASE_URL` 与 `TEST_RLS_DATABASE_URL`：行回收 1/1、积分闸门 1/1、知识库中断回收 1/1、组织不限量 1/1。
- `pnpm check:constraints`：23/23，UI 规范检查通过。4 条批量 I/O 提示见下文，不阻断。

未执行：全仓 `pnpm test`、知识库 HTTP 权限矩阵整文件、四个历史 HTTP 文件整包。实施记录里的全仓结果没有在本轮重放。

## 关键发现

没有 P0，也没有已证实的 P1。

### P2 行回收器没有记在运行记录上

- 位置：`packages/redis/src/test-run.ts` 第 100–104 行、第 152–154 行；子表删除由调用方临时传入，见知识库试点 `kb-http-auth-and-freeze.pg-redis.integration.test.ts` 第 76–84 行。
- 触发：一次带 PostgreSQL 资源的运行心跳超时后，另一个套件用不同的 `deleteTenantChildren` 调用 `createTestRun`。
- 机制：没有回收器时清扫会留下簿记，这一点有联合回收用例。一旦后来的套件提供了任何一个回收器，`reclaimMarkedRows` 在名称匹配后就会调用这个新的子表函数，然后删除租户行。当前仓库里只有知识库两处传入回收器，所以今天不会误删。
- 影响：下一个迁入夹具的套件若使用更窄的子表删除，可能删掉超时的知识库试点租户，并留下知识库子表。
- 归因：本次新增。
- 证据：已读代码与现有调用点；尚未用第二个回收器做反例实验。
- 是否阻断：否。当前调用点一致，且无回收器时不会丢凭据。
- 最小修复：把子表策略标识写进运行记录，清扫只接受同一种策略；或在策略不一致时跳过该次运行。
- 复验：造一条带标记租户和知识库子表的超时运行，再用只删除 agent 表的回收器启动，确认租户与子表都还在，或被同一策略成套删除。

### P2 知识库试点在没有登记键时跳过键删除断言（已关闭）

- 位置：`apps/api/src/modules/kb/kb-http-auth-and-freeze.pg-redis.integration.test.ts` 收尾断言。
- 关闭依据：业务路径完成后，每个登录用户的会话索引必须已登记；已登记键、`ls:{tenantId}:` 前缀和本次 BullMQ 前缀在 `finish` 后都必须不存在。空登记不再跳过检查。
- 复验：2026-12-18 显式注入本地 PostgreSQL 与 Redis 后，该文件 1/1 通过，含收尾断言。

### P2 新的组织不限量测试仍用 KEYS，并且不登记运行

- 位置：`apps/api/src/modules/team/org-unlimited.pg-redis.integration.test.ts` 第 62–70 行。
- 触发：用例在 `seeded = true` 之后、`finally` 之前被进程杀掉。
- 机制：租户名没有运行标记，Redis 清理是 `KEYS ls:{tenantId}:*`。断言失败仍会进 `finally`，精确按租户 ID 删 PostgreSQL。硬中断后，下一次夹具启动认不出这些行。
- 影响：共享库留下这一家测试企业及其成员。键模式含完整租户 ID，不会扫到别的租户。
- 归因：本次新增的验收用例，不是 REG-06 里的旧清理。
- 证据：已读清理代码；该用例本轮真机通过，只证明正常收尾。
- 是否阻断：否。
- 最小修复：改成 `createTestRun` 登记后再写入；Redis 侧按登记键删除，不再调用 `KEYS`。
- 复验：重跑该用例，并在收尾后查询该租户 ID 与对应 Redis 键为 0。

## 独立意见裁决

两份意见使用同一基线，职责不同。主审按触发条件、行号和现有防护逐条复核。

- 契约与回归：无 P0/P1。空 `trackedKeys` 短路成立，保留为 P2。套餐字段撤销、历史快照不回写、最后营业门店、重复审批和手机号唯一与主审阅读一致。
- 隔离、并发与恢复：无 P0/P1/P2。无标记租户不进子表删除、未超时运行跳过、心跳 Lua 不重建簿记、失败不执行 `forgetRun`、通配前缀被拒、哨兵保护前缀、无回收器时整段跳过，均与当前代码一致。`deleteTestAgentTenantRows` 未接入清扫，因此不把「回收器未持久化」升为当前缺陷；该条仍作为下一次接入新套件的 P2 保留。

## 待验证事项

这些缺口不改变本次合并建议。

1. 全仓 `pnpm test` 与 Turbo `cache bypass` 日志。实施记录写过最后一轮 2 条连接超时，单套件复跑通过，但完整全仓命令没有再跑到退出码 0。
2. 知识库 HTTP 权限、跨门店和冻结矩阵整文件，以及接口、租户门店团队、订单、积分四个 HTTP 文件。本轮只复跑了中断回收和组织不限量。契约评审静态确认原断言仍在。

## 其他建议

- 门禁对 `test-run.ts` 第 146、153 行、`test-run-kb-pilot.ts` 第 48 行、`test-run-agent.ts` 第 20 行给出批量 I/O 提示。已核对：清扫按超时运行条数串行，知识库子表是固定白名单，平台库只处理该创建人的标记库。不是整库删除，这次不必改。
- 前缀回收用 `SCAN` 走全库再按字面开头过滤（`test-run.ts` 第 58–69 行）。这是设计里拒绝把前缀交给 Redis 通配的做法。共享 0 号库键很多时会变慢，不改变删除范围。
- `deleteTestAgentTenantRows` 只按调用方给出的租户 ID 删除 agent 与文件行，不检查运行标记。当前调用方使用本用例生成的 ID。以后复用时必须继续这样传。

## 已核对、不作为缺陷的行为

- 删除谓词同时要求登记和标记；保护前缀即使被放进登记也不删。无标记租户先读名称，不匹配则不进子表删除，并用 `FOR UPDATE` 锁住该行。
- 迟到心跳的 Lua 只有在簿记仍存在且未关闭时才写入，清扫后的 `HSET` 不会把记录重建出来。
- 正常收尾和超时清扫都走 `deleteRun`。删除失败时保留簿记，`finish` 可以再试。没有 PostgreSQL 回收器时，带租户或用户凭据的超时运行不会被 Redis 套件清掉。
- `0045_remove_org_plan_limits.sql` 只改当前租户权益和当前 `catalog_skus.payload`。`catalog_sku_versions` 只有插入、没有更新。读取有效权益时丢掉 `maxStores` 和 `maxSubAccounts`，不回写历史版本行。
- 门店冻结/删除仍对租户行 `FOR UPDATE`，最后一家营业门店返回 `LAST_ACTIVE_STORE_PROTECTED`。加入申请按申请行上锁，重复处理返回冲突，手机号唯一约束冲突也返回冲突。组织不限量用例观察到 4 家新店成功、12 次不同申请成功、同一申请再提交一次为 409。
- 业务源码中已没有 `createInMemoryLock` 和 `createInMemoryCreditGateAdapter`。全仓没有 `describe.skip` / `skipIf`。REG-04 的 job-worker 与 model-gateway 仍把 Redis 指到 5 号库。

## UI 审计

PRD 原文写无界面。后续业务决策删除了门店上限和子账号上限的展示与录入。对照 `lingshu-ui-ux` 与 `web-design-guidelines` 的 `references/command.md`，只审计这次改动的行。

变更范围内没有新的 `file:line` 缺陷：

- `apps/web-admin/src/pages/tenants/TenantOverview.tsx:44-45` 改为实际营业门店数和启用子账号数，仍用 `Text` / `Surface`，数字走 `mono`。
- `apps/web-admin/src/pages/tenants/TenantOverview.tsx:69` 去掉名额说明，文案仍是可读的人数。
- `apps/web-admin/src/pages/tenants/AdminManualSubscriptionModals.tsx` 删除「门店数」输入。留下的桌面节点字段仍是 `FormField` + `TextInput`。
- `apps/web-merchant/src/pages/StoresSettingsPage.tsx:193` 使用 `activeCount`。冻结说明不再提配额。按钮仍是 `@lingshu/ui` 的 `Button`。

没有新增原生控件、紫色、抽屉、颜色字面量或只展示内部 ID 的区块。本轮没有在浏览器里点这些页面，展示变化由组件测试和上述静态对照覆盖。

## 下一步

代码评审流程结束。建议合并。P2 可随后续夹具迁移再改，不作为本次阻断。需要结项时，由编排者把 943 的 Phase 与 ROADMAP 改为完成。
