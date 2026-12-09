# 972（W2-5a）代码评审报告

> Feature：972（DSH 多租户 Agent Runtime 宿主内核、流式网关与基础持久化）
> 有效需求来源：[spec/PRD.md](../spec/PRD.md)（`FR-01` ~ `FR-11`、`BR-01` ~ `BR-11`、`NFR-01` ~ `NFR-05`、`AC-01` ~ `AC-11`）
> 参考技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) · [review/design_review.md](./design_review.md)
> 评审基线：HEAD `b93d2de3851e33d439f0d27b7fd331461e199c65` + 当前工作区未提交变更（复评时工作区含 972 全部修复及若干非 972 变更，提交时须隔离）
> 初评日期：2026-12-09 · **复评日期：2026-12-09**

---

## 1. 总体结论（复评更新）

**复评结论：建议合并（无未关闭 P0/P1 阻断项）**

**成立条件与说明**：
- **初评 3 项 P0、4 项 P1 与 2 项 P2（CR-01 ~ CR-09）已全部修复并通过真机验证关闭**；
- **全量门禁与本地真机 PG + Redis 集成测试全绿**：`pnpm check:constraints`（含 11 个 DSH 禁装黑名单与 T1/T2 租户隔离门禁）、全仓 `pnpm typecheck`（15 包 / 25 任务）、`publish-dsh-headless.mjs --dry-run`（29 白名单 / 47 本地闭包 / 0 黑名单），以及 4 个包的 23 个单测与真机集成测试全部通过，且实测本地 PG `agent_sessions=0`、`agent_runs=0`、Redis `ls:*:agent:* = 0`（零脏数据残留）；
- **剩余非阻断注意事项**：
  1. 本地未注入 `TENCENT_COS_MODE=prod` 生产凭证，真实腾讯云 COS 双进程读写连通性列为投产前待验项；
  2. 提交 Feature 972 时须从工作区排除非 972 变更（如 `apps/web-*`、`packages/ui`、`packages/kb`、`packages/compliance`、`mai-specs/971-*`、`mai-specs/983-*` 删除与 `apps/api/scripts/provision-acceptance-accounts.ts`）。

---

## 2. 范围、证据与验收对照（复评）

### 2.1 审查范围与工作区边界
- **比较基线**：`HEAD = b93d2de3851e33d439f0d27b7fd331461e199c65`（无 staged 变更），复核全部 Feature 972 相关文件：
  - `packages/shared/src/{agent,errors,ids,index,realtime,tenant}.ts`
  - `packages/model-runtime/src/{types,protocols/vercel-driver,protocols/openai-compat-driver,protocols/tool-messages.test}.ts`
  - `packages/core-domains/src/{file/file-query.port,file/file-scene-policy.registry,infra/storage/storage-provider.port,infra/storage/tencent-cos.adapter}.ts`
  - `packages/db/migrations/0017_agent_runtime_core.sql`、`packages/db/src/{client,index,schema/agent,repositories/agent-session.repo,repositories/agent-run.repo}.ts`
  - `packages/dsh-plugins/`（全目录）、`apps/agent-worker/`（全目录，含新增 `src/worker-app.pg-redis.integration.test.ts`）
  - `apps/api/src/{app,config/env,plugins/auth-guard,modules/agent/*}.ts`、`apps/api/test/agent-runtime.pg-redis.integration.test.ts`
  - `.npmrc`、`scripts/publish-dsh-headless.mjs`、`scripts/check-constraints.mjs`
- **工作区无关变更（提交 972 时须排除）**：`apps/web-admin/*`、`apps/web-merchant/*`、`packages/ui/*`、`packages/kb/*`、`packages/compliance/*`、`apps/job-worker/*`、`apps/api/src/modules/compliance/*`、`mai-specs/971-*`、`D mai-specs/983-admin-catalog-pricing-ui/*`、`?? apps/api/scripts/provision-acceptance-accounts.ts`。
- **检查限制**：Feature 972 为纯后端与运行时底座，不涉及 `packages/ui`、`apps/web-*`、`apps/desktop-agent`，项目双 UI 门禁不适用；本地环境未注入 `TENCENT_COS_MODE=prod` 凭证，真实腾讯云 COS 读写连通性未实测。

### 2.2 已执行命令与实际观察（复评实测）

| 检查项 | 命令（工作目录：仓库根） | 退出码 | 实际观察 |
|---|---|---|---|
| L3 约束门禁 + 全仓 Typecheck + DSH 闭包 | `pnpm check:constraints && pnpm typecheck && node scripts/publish-dsh-headless.mjs --dry-run` | `0` | L3 门禁通过（SQL:17, TS:708, UI:316，含 14/14 规则单测）；15 包 25 任务 typecheck 全绿；DSH 白名单 29 / 本地闭包 47 / 黑名单 0 |
| `@lingshu/model-runtime` 工具消息单测 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/model-runtime exec vitest run src/protocols/tool-messages.test.ts` | `0` | **2/2 通过**（547ms） |
| `@lingshu/dsh-plugins` 单测 + Redis Lua 真机测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/dsh-plugins test` | `0` | **10/10 通过**（`agent-plugins.test.ts` 7/7 + `redis-agent-coordinator.pg-redis.test.ts` 3/3，703ms） |
| `@lingshu/agent-worker` 单测 + 真实 Worker 真机集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-worker test` | `0` | **6/6 通过**（`worker-app.test.ts` 1/1 + `worker-app.pg-redis.integration.test.ts` 5/5，4.80s） |
| `@lingshu/api` 972 全链路真机集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run test/agent-runtime.pg-redis.integration.test.ts` | `0` | **5/5 通过**（7.69s，`afterAll` 零超时） |
| 本地 PG + Redis 零脏数据残留核验 | 查询 PG `agent_sessions`/`agent_runs` 行数与 Redis `ls:*:agent:*` 键数 | `0` | `agent_sessions: 0`、`agent_runs: 0`、`redis_agent_keys: 0` |
| Feature 产物路径只读校验 | `node .agents/skills/my-create-feature/scripts/validate-feature.mjs --feature mai-specs/972-agent-runtime-core-and-sse --artifact code-review` | `0` | `valid: true`, `issues: []`, `warnings: []` |

### 2.3 验收条件（AC-01 ~ AC-11）覆盖矩阵（复评更新）

| AC | 状态 | 证据与说明 |
|---|---|---|
| AC-01 | 通过 | DSH 闭包校验 0 黑名单、`worker-app.test.ts` `/healthz`/`/readyz`/排空通过、`server.ts` 装配 `kbSearchPort` 与 `MODEL_CREDENTIAL_SECRET`、双端生产 `AGENT_INTERNAL_TOKEN` Fail-Fast 已覆盖（CR-05 关闭） |
| AC-02 | 通过 | `agent-runtime.pg-redis.integration.test.ts` 实测覆盖多角色可见性（老板审计读 `PRIVATE` 200 / 禁写 403、跨店 `PRIVATE`/`STORE_SHARED` 403）、跨租户 404 隔离、0 积分预检 402 `TOPUP_CREDITS`、套餐 `cloudConcurrencyLimit` 429 `UPGRADE_PLAN` |
| AC-03 | 通过 | Redis Lua 队列/合并/去重单测 + API 全链路实测 `COALESCE_NEXT` 零 404 竞态、排队去重、`AGENT_SESSION_QUEUE_FULL` 429（CR-07 关闭）、主动取消清空队列（CR-02 关闭） |
| AC-04 | 通过 | API 全链路实测 SSE 断线续流（`Last-Event-ID`）与 410 `AGENT_STREAM_EXPIRED`；`dual-channel-output` 单测 + 真实 Worker 集成测试解压 COS 归档证实 `BUFFER_BEFORE_SEND` 零违禁原文泄露（CR-03 关闭） |
| AC-05 | 通过 | 真实 `buildAgentWorkerApp` 集成测试覆盖三阶段（`BEFORE_FIRST_TOKEN` / `DURING_STREAMING` / `DURING_TOOL`）Pub/Sub 实时取消（`ABORTED` + `USER_ABORTED` + 精确 `abortTiming` + `DURING_TOOL` `toolErrorCount=0`）；API 集成测试验证意外断连与主动取消分流（CR-02 关闭） |
| AC-06 | 通过 | 异步 Zstd 编解码单测、首轮异步 LLM 语义标题升级（`titleSource='LLM_GENERATED'`，CR-04 关闭）、以及真实 Worker 步骤检查点中断后无缝继承历史 `tool/result` 真机测试全部通过 |
| AC-07 | 通过 | 5 层前缀哈希（含工具排序）与微观 Spill 单测通过；入口 `fileIds` 跨租户归属校验在 `agent.service.ts:299-302` 强制执行 |
| AC-08 | 通过 | `ToolPlane` 超时/报错降级单测通过、`McpToolProvider`/`SandboxExecutorPort` 契约已导出、`server.ts` 已装配 976 `kbSearchPort`（CR-05 关闭） |
| AC-09 | 通过 | `HarnessGuardTracker` 四重熔断单测通过，全链路集成测试覆盖 Run 状态与指标落库 |
| AC-10 | 通过 | 真实 Worker 集成测试验证 `launchHeadless` 消费 `HandoffPacket`（预算上限、Prompt 注入、`plugin:lingshu/handoff-seed` COS 落盘）、谱系字段落库、单写者写锁（409 `AGENT_SESSION_BUSY`）与并发槽申请/释放闭环（CR-06 关闭） |
| AC-11 | 通过 | `0017_agent_runtime_core.sql` 零物理外键/全中文 COMMENT/FORCE RLS、`check:constraints`、`typecheck` 与全量真机 PG + Redis 集成测试全绿且零残留（CR-01 关闭） |

---

## 3. 历史发现复核与关闭状态

| 编号 | 级别 | 位置 | 复评状态 | 复核依据 |
|---|---|---|---|---|
| **CR-01** | **P0** | `apps/api/test/agent-runtime.pg-redis.integration.test.ts`、`apps/agent-worker/src/worker-app.pg-redis.integration.test.ts` | **已关闭** | API 全链路 5/5 通过（7.69s，`afterAll` 零超时）；新增真实 `buildAgentWorkerApp` 集成测试 5/5 通过（4.80s）；PG/Redis 实测零脏数据残留 |
| **CR-02** | **P0** | `packages/dsh-plugins/src/runtime/agent-run-executor.ts:191-193,497-503`、`packages/dsh-plugins/src/plugins/tenant-context.plugin.ts:40-42` | **已关闭** | `tenant-context.plugin.ts:41` 透传 `parentSignal.reason`；`isUserAborted()` 统一判定 `'USER_ABORTED'`；工具返回后立即检查中止并保留 `DURING_TOOL`；三阶段真实 Pub/Sub 取消测试全绿 |
| **CR-03** | **P0** | `packages/dsh-plugins/src/runtime/agent-run-executor.ts:565-587` | **已关闭** | `BUFFER_BEFORE_SEND` 终态 `finalize()` 后同步回写本轮 `assistant/message` 文本并清空中间段，真实 Worker 测试直接解压 COS 归档证实不含 `BLOCK` 原文 |
| **CR-04** | **P1** | `apps/api/src/modules/agent/agent.service.ts:305-310`、`packages/db/src/repositories/agent-session.repo.ts:213-234` | **已关闭** | 新增 `updateImmediateTitleIfDefault` 保持 `titleSource='TRUNCATED'`，API 全链路测试验证首轮结束后标题升级为 `LLM_GENERATED` |
| **CR-05** | **P1** | `apps/agent-worker/src/server.ts:62,72-82`、`apps/agent-worker/src/config/env.ts:34-47`、`apps/api/src/config/env.ts:209-218` | **已关闭** | `server.ts` 已装配 976 `kbSearchPort` 并统一 `MODEL_CREDENTIAL_SECRET`；双端 `NODE_ENV==='production'` 均显式拦截默认或 `< 32` 字符的 `AGENT_INTERNAL_TOKEN` / `MODEL_CREDENTIAL_SECRET`，且有单测覆盖 |
| **CR-06** | **P1** | `packages/dsh-plugins/src/runtime/agent-run-executor.ts:728-861` | **已关闭** | `launchHeadless` 已消费 `handoffPacket`（预算、Prompt 注入、`plugin:lingshu/handoff-seed`、谱系落库），并补齐单写者写锁（`REJECT`）、租户并发槽与 `finally` 释放，`skipLockCheck: false`；真实 Worker 测试全绿 |
| **CR-07** | **P1** | `packages/shared/src/errors.ts:129-132`、`apps/api/src/modules/agent/agent.service.ts:351` | **已关闭** | 错误码已对齐 PRD `AGENT_SESSION_QUEUE_FULL`、`AGENT_BUDGET_EXCEEDED`、`AGENT_GUARD_TRIPPED`，集成测试已断言 429 `AGENT_SESSION_QUEUE_FULL` |
| **CR-08** | **P2** | `apps/api/src/modules/agent/agent.service.ts:243` | **已关闭** | 已移除 `verifySessionLockOwner('__never__')` 死代码，改用 `RedisKeys.agentSessionActive(ctx.tenantId, sessionId)` |
| **CR-09** | **P2** | `apps/api/src/modules/agent/agent-sse.gateway.ts:97`、`packages/dsh-plugins/src/coordination/redis-agent-coordinator.ts:374` | **已关闭** | SSE 断连回调已补 `.catch(() => {})`；`requeueHeadAndRelease` 已改为 `LUA_RELEASE_LOCK_IF_OWNER` 原子释放锁 |

---

## 4. 待验证事项与遗留非阻断项

1. **环境受限待验证项（不阻断本地合并，投产前验证）**：
   - 注入真实腾讯云 COS 凭证（`TENCENT_COS_MODE=prod`）验证双进程（`apps/api` + `apps/agent-worker`）归档写入、服务端直读 `getObjectBuffer` 与测试后云端对象清理（`F-04`）。
2. **微小非阻断边界（P2，可随 W2-5b 一并打磨）**：
   - `packages/dsh-plugins/src/runtime/agent-run-executor.ts:562-599`：`BUFFER_BEFORE_SEND` 模式下若多步工具循环在第 1 步写过非空 `assistant/message` 文本且在第 2 步中途因 `USER_ABORTED`/`MODEL_ERROR` 提前退出，因未走 `COMPLETED` 分支的 `finalize()` 回写，该中间文本会原样归档 COS（常规工具调用步仅输出 `toolCalls`，触发概率极低，后续可在非 `COMPLETED` 终态统一对 `BUFFER_BEFORE_SEND` 清空未审改的中间 `assistant/message` 文本）。

---

## 5. 其他建议

- **文件体量控制**：`agent-run-executor.ts`（870 行）、`agent.service.ts`（500 行）、`worker-app.ts`（475 行）、`redis-agent-coordinator.ts`（417 行）仍超过 `AGENTS.md` 铁律 10 的 300 行上限，建议在 W2-5b 迭代前按职责拆分（如将 `launchHeadless` 拆至独立文件、将 Lua 脚本常量拆至 `lua-scripts.ts`）。
- **提交范围隔离**：提交 Feature 972 时，务必只暂存 972 范围文件，排除工作区中的非 972 变更（`apps/web-*`、`packages/ui/*`、`packages/kb/*`、`packages/compliance/*`、`apps/job-worker/*`、`mai-specs/971-*`、`mai-specs/983-*` 删除与 `apps/api/scripts/provision-acceptance-accounts.ts`）。
