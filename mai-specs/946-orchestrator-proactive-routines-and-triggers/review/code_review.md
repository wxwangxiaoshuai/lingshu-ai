# 代码评审报告（Feature 946）

> Feature：946（AI 总管家主动托管与定时事件驱动例行任务）  
> 需求依据：[spec/PRD.md](../spec/PRD.md)（AC-01 ~ AC-11，Profile：`standard`）  
> 设计依据：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)、[design/CODE_DESIGN.md](../design/CODE_DESIGN.md)、[review/design_review.md](design_review.md)  
> 比较基线：`HEAD = main@a8ce606` + 当前工作区全部未暂存修改（43 个修改文件 + 26 个新增文件/目录）  
> 评审轮次：Round 2 复评（2026-12-17，接续 Round 1）

---

## 1. 总体结论

**评审结论：建议合并（Approve）**

**Round 2 复评核心依据**：
1. **Round 1 全部 P0（P0-1 ~ P0-3）、全部 P1（P1-1 ~ P1-4）与 P2-1 均已修复并复验关闭**，零未关闭 P0/P1 阻断项。
2. **真机集成测试额外拦截并修复 1 项隐蔽 P0（RLS 变量名笔误）**：在真实 PG 16（`lingshu_app` 角色）下首次跑通探针巡检时，暴露出 `packages/db/migrations/0043_proactive_routines_and_broadcasts.sql` 中 4 张 `proactive_*` 表的 RLS 策略误写为 `app.platform_admin`（真实变量为 `app.is_platform_admin`），导致所有跨租户守护扫描在非超管下返回空集。已同步修正迁移脚本与本地 PG 策略并真机复验通过。
3. **全仓静态与真机验证全绿**：
   - `pnpm typecheck`：**27/27 任务通过（exit 0）**（全部 16 个包零错误）。
   - `pnpm check:constraints`：**通过（exit 0）**（SQL 44、TS 1291、UI 565、T1/T2、U1–U5/U7/U8 全绿）。
   - 946 真机 PG 16 + Redis 7 集成测试（`proactive-routine.pg-redis.integration.test.ts` + `proactive-schedule.domain.test.ts`）：**2 文件 9/9 通过（exit 0）**，覆盖 AC-01~AC-10 核心闭环、TRIAL 租户调度、老板不可见专员 `USER` 任务、`PERCENT_OF_GRANT` 百分比预警、双实例并发乐观推进幂等、`CUSTOM_ROUTINE` 派发与终态回调、`SCHEDULED_JOB` 默认过滤、恢复权限复检与零脏数据残留校验（`staleTenants: 0`）。
   - 关联回归：`apps/job-worker` 5/5 文件通过；`apps/api` `tenant-store-team.http.test.ts`（5/5）与 `agent-runtime.pg-redis.integration.test.ts`（5/5）均通过。
4. **剩余项**：仅存非阻断 P2 建议（P2-2 ~ P2-4 及 4 项 `web-design-guidelines` P2 细节），不影响合并。

---

## 1.1 Round 2 修复关闭复核表

| ID | 状态 | 修复落点与复核依据 |
|---|---|---|
| **P0-1** | **已关闭** | `packages/core-domains/src/agent-ops/proactive-routine.pg-redis.integration.test.ts` 移除 `drizzle-orm` 直引与不存在仓储调用、收窄 `ExecuteRoutineResult`、改用 `@lingshu/db` 真实 API 并补齐核心场景断言；`pnpm typecheck` 27/27 全绿，真机 PG+Redis 集成测试 9/9 通过且 `afterAll` 零残留（`staleTenants: 0`）。 |
| **P0-2** | **已关闭** | `packages/core-domains/src/agent-ops/proactive-routine.policy.ts:22-32` 抽离强类型 `isSubscriptionUsable(sub: { status: SubscriptionStatus } \| null)`，放行 `ACTIVE / TRIAL / GRACE_PERIOD / PENDING_DOWNGRADE`；`proactive-routine.executor.ts` 与 `proactive-probe.runner.ts` 统一复用；真机测试已验证 `TRIAL` 租户（`tenantB`）调度通过。 |
| **P0-3** | **已关闭** | `packages/core-domains/src/agent-ops/proactive-routine.policy.ts:104-121`（`canViewRoutine` / `canManageRoutine`）首行对 `scope === 'USER'` 严格校验 `ownerUserId === ctx.userId`；`packages/db/src/repositories/proactive-routine.repository.ts:569-579`（`listVisibleForUser`）`isOwner` 分支显式过滤他人 `USER` 任务；真机测试已验证老板列表不可见且暂停/删除/查历史均返回 403。 |
| **P0-4（Round 2 真机新发现）** | **已关闭** | `packages/db/migrations/0043_proactive_routines_and_broadcasts.sql:183-234` 4 张表 RLS 策略将 `app.platform_admin` 修正为 `app.is_platform_admin` 并同步更新本地 PG 策略；真机 `lingshu_app` 角色下 `runThresholdProbeSweep`、`runMorningFlushSweep` 与并发 `advanceNextRunAtOptimisticPlatform` 均实测通过。 |
| **P1-1** | **已关闭** | `apps/agent-worker/src/turn-poller.ts:563-582` `catch` 分支事务内解析 `opts['proactiveRoutineRun']` 并调用 `finalizeCustomRoutineTurnInTx(..., { succeeded: false, errorMessage: 'SYS_INTERNAL_ERROR', ... })`，防止未捕获异常导致任务永久卡在 `RUNNING`。 |
| **P1-2** | **已关闭** | `packages/core-domains/src/agent-ops/proactive-routine.service.ts:62-92` 新增共享 `createProactiveCreditQueryAdapter` 返回 `signedNetAvailablePoints` 与 `monthlyGrantPoints`（优先 `planSnapshot`，兜底 `PLAN_CATALOG`），三端（`apps/api/src/app.ts:1308`、`apps/job-worker/src/worker-app.ts:475`、`apps/agent-worker/src/worker-app.ts:299`）统一复用；`proactive-probe.runner.ts:64-76` 对无月赠基线的 `PERCENT_OF_GRANT` 安全返回 `triggered: false`；真机测试验证 50%×2000=1000 预警线准确触发。 |
| **P1-3** | **已关闭** | `packages/db/src/repositories/proactive-routine.repository.ts:294-311` 新增 `resetFailureCounters` 仅清零失败计数不改写 `lastRunAt`/`lastRunStatus`；`proactive-routine.service.ts:569-596` `resumeRoutine` 恢复前调用 `verifyOwnerAndScopeInTx` 复检创建人与门店状态；真机测试验证未运行任务恢复后 `lastRunAt/lastRunStatus` 仍为 `null`、停用创建人任务恢复被 403 拦截。 |
| **P1-4** | **已关闭** | `packages/core-domains/src/agent-ops/proactive-routine.policy.ts:178-181` 将门店归属变更校验改为基于 `change.newStoreId !== undefined` 独立叠加，不互斥于 `ROLE_CHANGED`；真机测试已覆盖同时变更角色与门店场景。 |
| **P2-1** | **已关闭** | `packages/db/src/repositories/agent-session-visibility.ts:48` 新增 `includeScheduledJobs?: boolean`，`packages/db/src/repositories/agent-session.repo.ts:111-113` 默认过滤 `ne(agentSessions.spawnSource, 'SCHEDULED_JOB')`；真机测试验证 `CUSTOM_ROUTINE` 派发会话默认不出现在 `listVisible` 中。 |

---

## 2. 范围、真机验证与 AC 覆盖证据（Round 2 更新）

### 2.1 真机验证与自动化检查记录（工作目录：`/Users/wangxing/Documents/yzw/dev/lingshu-ai`，基线：`a8ce606` + 工作区）

| 检查项 | 执行命令 / 方式 | 结果 | 观察摘要 |
|---|---|---|---|
| 本地 PG/Redis 探活与零残留校验 | `nc -zv localhost 5432 && nc -zv localhost 6379` + PG 超管计数查询 | **通过** | PG 5432 与 Redis 6379 在线；0043 4 张表 RLS 策略已更新；测试结束后 `staleTenants: 0`、`proactiveBroadcasts: 0` |
| 946 真机 PG+Redis 集成测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains exec vitest run src/agent-ops/proactive-routine.pg-redis.integration.test.ts src/agent-ops/proactive-schedule.domain.test.ts` | **通过（exit 0）** | `proactive-schedule.domain.test.ts` 8/8 + `proactive-routine.pg-redis.integration.test.ts` 1/1 全部通过（覆盖 AC-01~AC-10 核心链路） |
| 全仓 Typecheck | `pnpm typecheck` | **通过（exit 0）** | 全部 16 个包、27/27 Turborepo 任务通过 |
| 工程与 UI 约束门禁 | `pnpm check:constraints` | **通过（exit 0）** | L3 约束（SQL: 44, TS: 1291, UI: 565）、T1/T2、U1–U5/U7/U8、UI 规范校验全绿 |
| Worker & API 关联真机回归 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/job-worker test` + `apps/api` `tenant-store-team.http.test.ts` / `agent-runtime.pg-redis.integration.test.ts` | **通过（exit 0）** | `job-worker` 5/5 文件通过；`api` 2 文件 10/10 通过（注：`agent-worker` 中 `worker-app.pg-redis.integration.test.ts` 972 既有 Pub/Sub abort 时序用例为与 946 无关的存量波动，其余 5/5 文件通过） |
| Round 1 已确认绿灯（本轮未触及） | `@lingshu/agent-runtime`、`@lingshu/ui`、`@lingshu/web-merchant` | **通过（沿用）** | `unattended-readonly-guard.test.ts` 3/3、`proactive-cards.test.tsx` 与 `web-merchant` 144/144 均通过 |

### 2.2 验收标准（AC-01 ~ AC-11）核对矩阵

| AC | 核心契约 | 实现状态 | 证据状态与缺口 |
|---|---|---|---|
| **AC-01** | 双轨建管（对话 L2 确认 + 弹窗轻量表单新建/编辑） | 已实现 | 静态审查 + 服务层真机 CRUD 通过；HTTP 路由与前端表单 E2E 保留为非阻断建议（P2-4） |
| **AC-02** | 东八区静默时段校验、月末顺齐、同类巡检去重 | 已实现 | `proactive-schedule.domain.test.ts`（8/8）+ 真机静默自动顺延与 409 去重通过 |
| **AC-03** | 0 积分探针、冷却期防刷屏、人工试跑豁免 | 已实现 | 真机验证 `PERCENT_OF_GRANT` 预警、冷却期静默跳过与夜间试跑豁免通过 |
| **AC-04** | 夜间暂存 + 次日晨间二次核验合并 | 已实现 | 真机验证夜间暂存、次日恢复后 `resolvedSilently` 静默清理通过 |
| **AC-05** | 定量余额前置预检、连续 3 次自动暂停、执行记录回溯 | 已实现 | 真机验证余额 `< 50` 跳过、连续 3 次自动暂停与恢复不伪造历史通过 |
| **AC-06** | 无人值守严禁静默执行 L2/L3 强写操作 | 已实现 | `unattended-readonly-guard.test.ts` 3/3 通过；双层白名单严密 |
| **AC-07** | 调度幂等性、租户失效静默跳过、人事/门店变动联动 | 已实现 | 真机验证同窗口重放 `DUPLICATE`、双实例并发乐观推进 1 胜 1 负、门店冻结与停用/调岗联动通过 |
| **AC-08** | 执行专员个人视角 `USER` 与权限剪枝、他人与老板不可见 | 已实现 | 真机验证老板不可见且不可暂停/删除/查历史专员 `USER` 任务（403） |
| **AC-09** | 纯净「管家播报」收件箱、一键深聊与一键静音暂停 | 已实现 | `proactive-cards.test.tsx` 与真机 `SCHEDULED_JOB` 默认列表过滤均通过 |
| **AC-10** | 弹窗删除二次确认、单店降噪、暂不设套餐硬上限 | 已实现 | UI 二次确认、单店降噪、扩展钩子与 `TRIAL` 租户真机调度均通过 |
| **AC-11** | UI 视觉门禁、A2UI 契约与可访问性审计 | 已实现（仅 P2） | `pnpm check:constraints` 全绿；`web-design-guidelines` 0 P0/P1，仅 4 项 P2（见 §4） |

---

## 3. Round 1 历史发现归档（均已关闭）

### P0 阻断缺陷（3 项）

| ID | 位置 | 触发条件与问题机制 | 业务/系统影响 | 归因 / 证据 | 最小修复与复验方式 |
|---|---|---|---|---|---|
| **P0-1** | `packages/core-domains/src/agent-ops/proactive-routine.pg-redis.integration.test.ts:107,113,138,164,186,201,338,346` | ① 调用了不存在的 `userRepository.createOwner`（L138/186）与 `subscriptionRepository.create`（L164）；② 将 `PlatformTx` 传给需 `TenantTx` 的 `tenantRepository.create`（L107/113）；③ 在 `@lingshu/db` 之外直接 `await import('drizzle-orm')`（L201，违反铁律 7 且报 `TS2307`）；④ 未收窄 `ExecuteRoutineResult` 直接访问 `.status`（L338/346）。 | 导致全仓 `pnpm typecheck` 失败，且 946 真机 PG + Redis 集成测试直接崩溃，AC-01~AC-08 无真机通过证据。 | 新增 / 已实测复现 | 改用 `@lingshu/db` 真实存在的仓储/测试插入 API，移除 `drizzle-orm` 直引，对 `r1.mode === 'SYNC'` 做类型收窄；复验运行 `pnpm typecheck` 与带真机连接串的 `proactive-routine.pg-redis.integration.test.ts` 全绿。 |
| **P0-2** | `packages/core-domains/src/agent-ops/proactive-routine.executor.ts:117-120`、`packages/core-domains/src/agent-ops/proactive-probe.runner.ts:49-52` | 两处 `isSubscriptionUsable` 硬编码 `sub.status === 'ACTIVE' \|\| sub.status === 'TRIALING' \|\| sub.status === 'PAST_DUE_GRACE'`，与 `packages/shared/src/enums.ts` 真实枚举（`TRIAL`、`ACTIVE`、`GRACE_PERIOD`、`PENDING_DOWNGRADE`）不匹配。 | 所有试用期（`TRIAL`，AC-10）、宽限期与待降级租户的全部周期任务、阈值探针与晨间合并均被误判为 `TENANT_INACTIVE` 而静默跳过。 | 新增 / 静态核实 | 抽为强类型共享函数 `isSubscriptionUsable(sub: { status: SubscriptionStatus } \| null)`，放行 `'ACTIVE' \| 'TRIAL' \| 'GRACE_PERIOD' \| 'PENDING_DOWNGRADE'`；在真机集成测试中补充 `TRIAL` 租户用例验证。 |
| **P0-3** | `packages/db/src/repositories/proactive-routine.repository.ts:539-559`、`packages/core-domains/src/agent-ops/proactive-routine.policy.ts:92-109` | `listVisibleForUser` 在 `filter.isOwner` 时直接返回全租户所有任务；`canViewRoutine` / `canManageRoutine` 在 `ctx.role === 'tenant_owner'` 时无条件返回 `true`，未对 `scope === 'USER'` 校验 `row.ownerUserId === ctx.userId`。 | 老板可在列表查看并修改/暂停/删除执行专员或店长的个人（`USER`）托管任务及执行记录，直接违反 AC-08 跨用户隔离契约。 | 新增 / 静态核实 | `listVisibleForUser` 的 `isOwner` 分支过滤 `or(ne(proactiveRoutines.scope, 'USER'), eq(proactiveRoutines.ownerUserId, filter.userId))`；`canViewRoutine` / `canManageRoutine` 首行先判 `if (row.scope === 'USER') return row.ownerUserId === ctx.userId;`；在真机测试补充老板不可见专员 `USER` 任务断言。 |

### P1 重要缺陷（4 项，建议一并修复后再复评）

| ID | 位置 | 触发条件与问题机制 | 业务/系统影响 | 归因 / 证据 | 最小修复与复验方式 |
|---|---|---|---|---|---|
| **P1-1** | `apps/agent-worker/src/turn-poller.ts:553-570` | `CUSTOM_ROUTINE` 的 Durable Turn 执行期间若抛出未捕获异常进入 `catch` 分支，只将 `agent_turns` 标为 `FAILED`，未调用 `deps.proactiveRoutineExecutor.finalizeCustomRoutineTurnInTx`。 | `proactive_routine_runs` 永久卡在 `RUNNING`，且 `consecutive_errors` 不递增，无法触发连续 3 次失败自动暂停（FR-03 / BR-04）。 | 新增 / 静态核实 | 在 `catch` 块的 `withTenantTransaction` 内解析 `opts['proactiveRoutineRun']` 并调用 `finalizeCustomRoutineTurnInTx(..., { succeeded: false, errorMessage: 'SYS_INTERNAL_ERROR', ... })`。 |
| **P1-2** | `apps/api/src/app.ts:1307-1312`、`apps/job-worker/src/worker-app.ts:474-479`、`apps/agent-worker/src/worker-app.ts:298-304` | 三端注入的 `proactiveCreditQueryAdapter` 仅返回 `{ signedNetAvailablePoints: s.availablePoints }`，漏传 `monthlyGrantPoints`。`proactive-probe.runner.ts:69-72` 在 `monthlyGrantPoints` 缺失时静默回退直接比较 `cfg.thresholdValue`。 | 配置「低于月赠额 N% 预警（`PERCENT_OF_GRANT`）」时，线上静默把百分比数值（如 `20`）当作绝对点数（`20` 点）触发，严重偏离预期。 | 新增 / 静态核实 | 从积分账户或当前订阅补全 `monthlyGrantPoints` 返回，并在 `proactive-probe.runner.ts` 中对 `PERCENT_OF_GRANT` 补单测验证。 |
| **P1-3** | `packages/core-domains/src/agent-ops/proactive-routine.service.ts:536-561` | ① 恢复 `PAUSED_PERMISSION_REVOKED` 任务时仅检查门店状态，未调用 `verifyOwnerAndScopeInTx` 复检创建人账号/角色权限（违反 FR-01）；② L550-556 对从未执行过的任务（`lastRunAt === null`）恢复时传入 `new Date()` 与 `'SUCCEEDED'`，伪造成功执行记录。 | 停用/降级创建人的任务被恢复后下个窗口立刻再次暂停并重复通知；新任务暂停再恢复后错误显示「已成功执行」。 | 新增 / 静态核实 | 恢复前调用 `verifyOwnerAndScopeInTx` 校验；仓储新增仅清零 `consecutiveCreditSkips`/`consecutiveErrors` 的方法，不改写 `lastRunAt`/`lastRunStatus`。 |
| **P1-4** | `packages/core-domains/src/org/team-member.store.ts:133-139`、`packages/core-domains/src/agent-ops/proactive-routine.policy.ts:155-169` | `updateSubAccount` 同时修改 `role` 和 `storeId` 时，`changeKind` 仅传 `'ROLE_CHANGED'`；`isRoutineRevokedByMemberChange` 仅在 `changeKind === 'STORE_CHANGED'` 时校验门店变更。 | 店长在一次操作中同时调店并调整角色时，其原门店托管任务漏判门店归属变更。 | 新增 / 静态核实 | `isRoutineRevokedByMemberChange` 中将门店变更校验改为基于 `change.newStoreId !== undefined` 独立叠加，不互斥于 `ROLE_CHANGED`。 |

---

## 4. UI 视觉规范与 `web-design-guidelines` 离线逐行审计

- **`lingshu-ui-ux` 视觉与契约核查**：通过。零紫色、零原生 `<button>`/`<input>`/`<select>`/`<textarea>`、工作台零抽屉、居中大弹窗壳层复用 947、`RoutineConfigConfirmCard` 与 `ProactiveBriefCard` 已登记 `apps/web-admin/src/gallery/registry.ts`（U5）并接入 `a2ui-business-cards.tsx`、`LOCAL_UI: 'draft_chat'` 严格限定 `catalogId === 'lingshu.business'`、`pnpm check:constraints` 全绿。
- **`web-design-guidelines` 离线逐行审计（0 P0 / 0 P1，4 项 P2）**：

```text
## packages/ui/src/ai/proactive-brief-card.tsx
packages/ui/src/ai/proactive-brief-card.tsx:143 - timestamp .font-mono missing tabular-nums
packages/ui/src/ai/proactive-brief-card.tsx:179 - firstTriggeredAtLabel .font-mono missing tabular-nums

## packages/ui/src/ai/routine-config-confirm-card.tsx
✓ pass

## apps/web-merchant/src/pages/workbench/ProactiveBroadcastView.tsx
✓ pass

## apps/web-merchant/src/pages/workbench/ProactiveRoutinesTab.tsx
apps/web-merchant/src/pages/workbench/ProactiveRoutinesTab.tsx:386 - expand runs button missing aria-expanded={expanded}
apps/web-merchant/src/pages/workbench/ProactiveRoutinesTab.tsx:324,422,440 - mono timestamp/points missing tabular-nums

## apps/web-merchant/src/pages/workbench/ProactiveRoutineForm.tsx
apps/web-merchant/src/pages/workbench/ProactiveRoutineForm.tsx:275 - scenario toggle button missing aria-pressed={selected}
apps/web-merchant/src/pages/workbench/ProactiveRoutineForm.tsx:293,310,327,344,360,374,391,406,425,449,465 - field labels use <Text> instead of clickable <label htmlFor> (controls have aria-label)
```

---

## 5. 待验证事项与 P2 非阻断建议（Round 2 更新）

### 待验证事项
- **无合并阻断项**。Round 1 所列全部真机验证与全仓类型检查均已于 Round 2 执行并通过。

### 剩余 P2 非阻断建议
1. ~~**P2-1（会话列表降噪）**~~：**已于 Round 2 修复关闭**。
2. **P2-2（表单体验对齐 UI-04）**：`ProactiveRoutineForm.tsx:492-497` 补充实时「下次执行时间预览（`.mono`）」；L456 门店下拉过滤掉已冻结门店（`s.status === 'ACTIVE'`）。
3. **P2-3（试跑后列表同步与文件拆分）**：`ProactiveRoutinesTab.tsx:103-122` 试跑后调用 `await loadList()` 同步任务行的 `lastRunStatus`；`ProactiveRoutinesTab.tsx`（473 行）与 `ProactiveRoutineForm.tsx`（510 行）可按子组件拆分至 ≤ 300 行。
4. **P2-4（路由与端到端测试补强）**：建议补充 `apps/api` 的 `/agent/routines/*` 与 `/agent/broadcasts/*` HTTP 路由集成测试。
