# 972（W2-5a）代码评审报告

> Feature：972（独立多租户 Agent Runtime 宿主内核、流式网关与基础持久化）
> 有效需求来源：[spec/PRD.md](../spec/PRD.md)（`FR-01` ~ `FR-11`、`BR-01` ~ `BR-11`、`NFR-01` ~ `NFR-05`、`AC-01` ~ `AC-11`）· [design/HARDENING_PLAN.md](../design/HARDENING_PLAN.md)（`H-01` ~ `H-15`）
> 参考技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) · [review/design_review.md](./design_review.md)
> 评审基线：四轮加固复评基线 `HEAD = 52de146` + 当前工作区未提交变更（含 972 加固与 HR-01~HR-04 修复全部改动，提交时须排除非 972 变更）
> 初评日期：2026-12-09 · 二轮复评日期：2026-12-09 · 三轮加固评审日期：2026-12-10 · **四轮加固复评日期：2026-12-10**

---

## 0. 四轮加固复评（H-01 ~ H-15 闭环，2026-12-10）

### 0.1 总体结论

**四轮复评结论：建议合并（HR-01 ~ HR-04 全部关闭，H-08 / H-12 开发回归缺口已补齐，零未关闭阻断项）**

**核心依据**：
- **全部三轮发现已关闭**：2 项 P1 阻断缺陷（**HR-01** 二次 Compaction 丢上下文、**HR-03** `drainStepSnapshot` 尾帧异步乱序风险）与 2 项 P2 建议项（**HR-02** 插件 `beforeTool` `SUSPEND_HITL` 协议对称、**HR-04** `AgentSseStreamHub` 首次 `SUBSCRIBE` 失败回滚）均已按最小有效修复落地，且每一项均配套新增自动化回归单测验证通过；
- **H-08 / H-12 端到端真机回归缺口已补齐**：`apps/api/test/agent-runtime.pg-redis.integration.test.ts` 已补齐 `GET /sessions/:sessionId` 运行期/终态 `activeRunId`、`POST /archive` 与 `POST /unarchive` 幂等恢复、`GET /sessions?keyword=...`（`%`/`_` 通配符转义）精确检索，以及 `PATCH /sessions/:sessionId` 非老板（`store_manager`）升权 `TENANT_SHARED` 返回 `403 AUTH_FORBIDDEN` 端到端断言；
- **全量门禁与本地真机 PG + Redis 集成测试全绿且零残留**：`pnpm check:constraints`（L3 门禁 + 14/14 规则单测）、全仓 `pnpm typecheck`（15 包 / 25 任务，含 `@lingshu/agent-runtime` 重新编译）、以及 4 个包共 **36 个单测与本地真机 PG + Redis 集成测试全绿**；全部 972 生产源码文件仍保持 `≤ 299` 行；实测本地 PG `agent_sessions=0`、`agent_runs=0`、Redis `ls:*:agent:* = 0`。

### 0.2 四轮复评实测命令

| 检查项 | 命令（工作目录：仓库根） | 退出码 | 实际观察 |
|---|---|---|---|
| L3 约束门禁 + 全仓 Typecheck | `pnpm check:constraints && pnpm typecheck` | `0` | L3 门禁通过（SQL:17, TS:741, UI:328，14/14 规则单测全绿）；15 包 25 任务 typecheck（含 `@lingshu/agent-runtime:build`）全绿 |
| `@lingshu/agent-runtime` 单测 + Redis Lua 真机测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-runtime test` | `0` | **18/18 通过**（`agent-plugins.test.ts` 7 + `redis-agent-coordinator.pg-redis.test.ts` 3 + `runtime-hardening.test.ts` 8，含新增 HR-01/HR-02/HR-03 回归单测） |
| `@lingshu/agent-worker` 单测 + 真机集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-worker test` | `0` | **9/9 通过**（`worker-app.test.ts` 1 + `run-scheduler.test.ts` 3 + `worker-app.pg-redis.integration.test.ts` 5） |
| `@lingshu/api` 972 加固单测 + 全链路真机集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run src/modules/agent/agent-hardening.test.ts test/agent-runtime.pg-redis.integration.test.ts` | `0` | **8/8 通过**（`agent-hardening.test.ts` 3 含新增 HR-04 单测 + `agent-runtime.pg-redis.integration.test.ts` 5 含新增 H-08/H-12 端到端断言） |
| `@lingshu/job-worker` H-05 僵尸清扫真机集成测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/job-worker exec vitest run src/handlers/agent-zombie-sweep.test.ts` | `0` | **1/1 通过**（45ms） |
| 本地 PG + Redis 零脏数据残留核验 | 查询 PG `agent_sessions`/`agent_runs` 与 Redis `ls:*:agent:*` | `0` | `agent_sessions: 0`、`agent_runs: 0`、`redis_agent_keys: 0` |
| Feature 产物路径校验 + 文件体量复核 | `validate-feature.mjs --artifact code-review` 与 `wc -l` | `0` | `valid: true, issues: [], warnings: []`；修改的 7 个生产文件体量 149~299 行（均 `≤ 300` 行） |

### 0.3 三轮发现复核与关闭状态（HR-01 ~ HR-04）

| 编号 | 级别 | 位置 | 复评状态 | 复核依据 |
|---|---|---|---|---|
| **HR-01** | **P1（阻断）** | `packages/agent-runtime/src/core/session-format.ts:28-33,113-119`、`packages/agent-runtime/src/core/compaction.ts:122-131` | **已关闭** | `SequencedChatMessage` 新增 `isSummary?: true`，摘要投影使用 `seq: coveredUntilSeq ?? evt.seq` 保持单调不降；`compactHistoryIfNeeded` 在 `olderItems.every(i => i.isSummary)` 时跳过无意义重压缩，并以 `Math.min`/`Math.max` 计算 `startSeq`/`coveredUntilSeq`。`runtime-hardening.test.ts` 新增 HR-01 单测覆盖 `splitIdx === 1` 跳过与二次压缩单调推进，实测通过。 |
| **HR-02** | **P2** | `packages/agent-runtime/src/core/step-loop-tools.ts:44-69` | **已关闭** | `plugins.runBeforeTool` 返回 `SUSPEND_HITL` 时已同步补写配对 `tool/result` 事件（含 `toolCallId`/`toolName`/`approvalId`）及 `step.update(done)`，与 `ToolPlane` HITL 路径完全对称。`runtime-hardening.test.ts` 新增 HR-02 单测实测通过。 |
| **HR-03** | **P1（阻断）** | `packages/agent-runtime/src/core/types.ts:179`、`packages/agent-runtime/src/adapters/dual-channel-output.ts:79-89`、`packages/agent-runtime/src/core/step-loop.ts:150` | **已关闭** | `OutputPipelineInstance.drainStepSnapshot()` 已改为异步并直接 `await processChunks(parser.flush())`（同步消除 20 行重复逻辑），`step-loop.ts:150` 改为 `await deps.outputPipeline.drainStepSnapshot()`。`runtime-hardening.test.ts` 新增 HR-03 异步延迟 emitter 单测证实尾帧发射完成后才 resolve。 |
| **HR-04** | **P2** | `apps/api/src/modules/agent/agent-sse-hub.ts:101-112` | **已关闭** | `await pubsub.subscribe(notifyChannel)` 已包裹 `try/catch`，失败时从 `set` 移除 `wake` 并在集合为空时删除 `channelListeners` 键后重抛。`agent-hardening.test.ts` 新增 HR-04 瞬时失败重订阅单测实测通过。 |

### 0.4 剩余环境受限待验项与提交注意

1. **环境受限待验项（沿用，不阻断本地合并，投产前验证）**：
   - `TENCENT_COS_MODE=prod` 真实腾讯云 COS 双进程读写与 H-13 旧检查点物理清理连通性验证。
2. **工作区提交隔离提醒**：
   - 提交 972 加固改动时，须继续排除工作区中的非 972 变更（`apps/web-admin/*`、`apps/web-merchant/*`、`packages/ui/*`、`packages/kb/*`、`packages/compliance/*`、`packages/model-runtime/*`、`apps/api/src/modules/{compliance,kb,kyb}/*`、`mai-specs/970-*`、`mai-specs/971-*`、`D mai-specs/983-*`、`apps/api/scripts/provision-acceptance-accounts.ts`）。

---

## 0-archive. 历史三轮加固评审（H-01 ~ H-15，2026-12-10 归档，HR-01 ~ HR-04 已关闭）

### 0.1 总体结论

**三轮评审结论：修改后重新审查（存在 2 项 P1 阻断缺陷 + 2 项 P2 非阻断建议）**

**核心依据**：
- **架构与工程门禁达标**：`packages/dsh-plugins` 已正式更名为 `packages/agent-runtime`（`@lingshu/agent-runtime`），彻底脱钩 `@deepseek-ai/*` alpha 依赖与 `.npmrc`；`packages/agent-runtime/src/core/` 经检查零业务域直接依赖；本次 972 全部生产源码文件均 `≤ 300` 行（最大 `types.ts` 299 行、`engine.ts` 298 行）；`pnpm check:constraints`、全仓 `pnpm typecheck`（15 包 / 25 任务）及 4 个包共 **32 个单测与本地真机 PG + Redis 集成测试全绿**，且实测 PG `agent_sessions=0`、`agent_runs=0`、Redis `ls:*:agent:* = 0`（零残留）。
- **发现 2 项 P1 阻断项（修复成本极低，建议本轮直接修完复评）**：
  1. **HR-01（P1 阻断，H-01 二次 Compaction 丢上下文）**：`session-format.ts:111-114` 给压缩摘要分配了 `evt.seq`（大于 `keepRecent` 历史事件序号），当二次压缩触发且 `splitIdx === 1` 时，`compaction.ts:126` 将 `coveredUntilSeq` 错设为摘要自身 `evt.seq`，导致后续轮次误跳过整批未被摘要的 `recentItems`；
  2. **HR-03（P1 阻断，H-06 尾帧异步乱序丢帧风险）**：`dual-channel-output.ts:79-109` 的 `drainStepSnapshot()` 同步调用 `void deps.emitter.emitText/emitA2ui` 未 `await`，与 `run-scheduler.ts:245` 写入 `done` 终态帧存在竞态，可能导致步尾刷新出的文本或 A2UI 卡片晚于 `done` 到达而被前端 SSE 丢弃，或产生未捕获 Promise 拒绝。

### 0.2 三轮审查范围与实测命令

- **比较基线**：`HEAD = 52de146`（无 staged 变更），覆盖 972 加固相关改动（`packages/agent-runtime/`、`packages/dsh-plugins/` 删除、`.npmrc` 与 `scripts/publish-dsh-headless.mjs` 删除、`apps/agent-worker/`、`apps/api/src/modules/agent/`、`apps/api/src/{app,config/env}.ts`、`apps/job-worker/src/handlers/agent-zombie-sweep*`、`apps/job-worker/src/worker-app.ts`、`packages/db/src/repositories/agent-*`、`packages/shared/src/{agent,errors,jobs,jobs-labels,tenant}.ts`）。
- **工作区无关变更（提交 972 时须排除）**：`apps/web-admin/*`、`apps/web-merchant/*`、`packages/ui/*`、`packages/kb/*`、`packages/compliance/*`、`packages/model-runtime/*`、`apps/api/src/modules/{compliance,kb,kyb}/*`、`mai-specs/970-*`、`mai-specs/971-*`、`D mai-specs/983-*`、`apps/api/scripts/provision-acceptance-accounts.ts`。
- **检查限制**：972 加固为纯后端与运行时底座，不涉及 `packages/ui`、`apps/web-*`、`apps/desktop-agent`，项目双 UI 门禁不适用；本地未注入 `TENCENT_COS_MODE=prod` 凭证，真实腾讯云 COS 双进程读写连通性仍为投产前待验项。

| 检查项 | 命令（工作目录：仓库根） | 退出码 | 实际观察 |
|---|---|---|---|
| L3 约束门禁 + 全仓 Typecheck | `pnpm check:constraints && pnpm typecheck` | `0` | L3 门禁通过（SQL:17, TS:741, UI:328，14/14 规则单测全绿）；15 包 25 任务 typecheck 全绿 |
| `@lingshu/agent-runtime` 单测 + Redis Lua 真机测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-runtime test` | `0` | **15/15 通过**（3 文件：`agent-plugins.test.ts` 7 + `redis-agent-coordinator.pg-redis.test.ts` 3 + `runtime-hardening.test.ts` 5） |
| `@lingshu/agent-worker` 单测 + 真机集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-worker test` | `0` | **9/9 通过**（3 文件：`worker-app.test.ts` 1 + `run-scheduler.test.ts` 3 + `worker-app.pg-redis.integration.test.ts` 5） |
| `@lingshu/api` 972 加固单测 + 全链路真机集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run src/modules/agent/agent-hardening.test.ts test/agent-runtime.pg-redis.integration.test.ts` | `0` | **7/7 通过**（2 文件：`agent-hardening.test.ts` 2 + `agent-runtime.pg-redis.integration.test.ts` 5） |
| `@lingshu/job-worker` H-05 僵尸清扫真机集成测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/job-worker exec vitest run src/handlers/agent-zombie-sweep.test.ts` | `0` | **1/1 通过**（58ms） |
| 本地 PG + Redis 零脏数据残留核验 | 查询 PG `agent_sessions`/`agent_runs` 与 Redis `ls:*:agent:*` | `0` | `agent_sessions: 0`、`agent_runs: 0`、`redis_agent_keys: 0` |
| 核心独立性与文件体量检查 | `grep -rn "from ['\"]@" packages/agent-runtime/src/core/` 与 `wc -l` | `0` | `core/` 生产源码仅依赖 `@lingshu/shared`；全部 972 生产源码文件 `≤ 299` 行；无残留 `@deepseek-ai`/`dsh-plugins` 引用 |

### 0.3 三轮关键发现（H-01 ~ H-15 加固审计）

| 编号 | 级别 | 位置 | 变更归因 / 证据 | 触发条件、问题机制与影响 | 是否阻断 | 最小修复与复验方式 |
|---|---|---|---|---|---|---|
| **HR-01** | **P1** | `packages/agent-runtime/src/core/session-format.ts:111-114`、`packages/agent-runtime/src/core/compaction.ts:122-126` | 本次加固新增（H-01）· 静态推演已确认 | `projectHistoryWithSeqs` 将最新 `compaction/summary` 投影为 `{ seq: evt.seq }`，而 `evt.seq` 大于被保留的 `keepRecent` 历史消息序号（例如序列为 `[11, 5, 6, 7, 8, 9, 10]`）。当后续轮次再次触发宏观压缩且 `sequencedHistory.length === keepRecent + 1`（`splitIdx === 1`）时，`olderItems` 仅含该摘要（`seq=11`），`compaction.ts:126` 会将新摘要的 `coveredUntilSeq` 设为 `11`，导致下一轮 `projectHistoryWithSeqs` 按 `evt.seq <= 11` 静默跳过本应保留的 `seq 5..10`（全部未摘要上下文丢失）。 | **是（阻断）** | 1. `session-format.ts:112` 将投影摘要的 `seq` 改为 `coveredUntilSeq ?? evt.seq`，保证 `sequencedHistory` 序号单调不降；<br>2. `compaction.ts:126` 对 `olderItems` 取 `Math.max(...olderItems.map(i => i.seq))`（或当 `olderItems` 仅含既有摘要时跳过无意义重压缩）；<br>3. 在 `runtime-hardening.test.ts` 补一条“二次 Compaction 且 `splitIdx === 1`”回归单测。 |
| **HR-02** | **P2** | `packages/agent-runtime/src/core/step-loop-tools.ts:44-49` | 本次加固新增（H-02）· 静态推演已确认 | `step-loop.ts:151` 已将带 `toolCalls` 的 `assistant/message` 写入事件流；若后续 971 通过 `AgentHarnessPlugin.beforeTool` 返回 `SUSPEND_HITL`，`step-loop-tools.ts:45-48` 直接返回 `HITL_SUSPENDED` 而未像 `ToolPlane` 分支（87-97 行）那样写入对应的 `tool/result` 事件，下轮恢复对话时严格校验 `tool_calls`/`tool` 配对的 LLM 协议会报 400。 | 否（非阻断，W2-5a 尚无插件触发） | 在 `pluginDecision.decision === 'SUSPEND_HITL'` 分支补写与 90-94 行一致的 `tool/result`（及 `step.update`），与 `ToolPlane` 路径保持协议对称。 |
| **HR-03** | **P1** | `packages/agent-runtime/src/adapters/dual-channel-output.ts:79-109`、`packages/agent-runtime/src/core/step-loop.ts:150` | 本次加固新增（H-06）· 静态推演已确认 | `drainStepSnapshot()` 内调用 `parser.flush()` 后，对吐出的 `text.delta`/`a2ui.surface`/`a2ui.degraded` 使用了 `void deps.emitter.emitText(...)` / `void deps.emitter.emitA2ui(...)`（未 `await`）。若某步末尾恰好在 `flush()` 才吐出尾部文本或闭合的 A2UI 卡片，`step-loop.ts` 立即返回 `COMPLETED` 且 `run-scheduler.ts:245` 写入 `done` 帧，可能与未等待的 Redis `XADD` 竞态导致尾帧晚于 `done` 被前端丢弃，且 Redis 异常时产生 unhandled rejection。 | **是（阻断）** | 将 `OutputPipelineInstance.drainStepSnapshot()` 改为 `async` 并在内部 `await processChunks(parser.flush())`（消除 81-101 行重复逻辑），`step-loop.ts:150` 改为 `await deps.outputPipeline.drainStepSnapshot()`，并补单测断言异步 `emitter` 在 `drainStepSnapshot()` resolve 前已完成。 |
| **HR-04** | **P2** | `apps/api/src/modules/agent/agent-sse-hub.ts:93-103` | 本次加固新增（H-11）· 静态推演已确认 | 首次订阅某 `notifyChannel` 时先将 `set` 写入 `channelListeners` 再 `await pubsub.subscribe(notifyChannel)`；若 Redis `SUBSCRIBE` 瞬时抛错，未从 `channelListeners` 回滚清理，后续同频道订阅者会误判 `isFirstSubscriber = false` 而永远不再发起 `SUBSCRIBE`（只能依赖 15s keepalive 兜底）。 | 否（非阻断） | 用 `try/catch` 包裹 `await pubsub.subscribe(notifyChannel)`，异常时 `set.delete(wake)` 且若 `set.size === 0` 则 `channelListeners.delete(notifyChannel)` 后重抛。 |

### 0.4 三轮待验证事项与测试缺口

1. **开发测试小缺口（建议随 HR-01/HR-03 修复一并补齐，不单独拉起测试计划）**：
   - **H-08 路由/服务回归测试**：`GET /sessions/:sessionId` 返回 `activeRunId`、`POST /sessions/:sessionId/unarchive` 幂等恢复、`GET /sessions?keyword=...`（含 `%`/`_` 通配符转义），以及 **H-12** `PATCH /sessions/:sessionId` 非老板升权 `TENANT_SHARED` 403 拦截，当前仅有静态审查确认，建议在 `apps/api/src/modules/agent/agent-hardening.test.ts` 或 `agent-runtime.pg-redis.integration.test.ts` 补齐断言。
2. **环境受限待验项（沿用，不阻断本地合并）**：
   - `TENCENT_COS_MODE=prod` 真实腾讯云 COS 双进程读写与 H-13 旧检查点物理清理连通性验证。

---

## 1. 历史二轮评审结论（2026-12-09 归档，CR-01 ~ CR-09 已关闭）

> 下列旧包闭包验收及发布脚本为当时执行记录。现行依赖、构建与验证入口见上方四轮加固复评和 [自研技术方案](../design/TECH_DESIGN.md)。

**二轮复评结论：建议合并（CR-01 ~ CR-09 全部关闭；三轮加固评审请见第 0 节）**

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
