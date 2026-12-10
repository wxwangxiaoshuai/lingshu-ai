# 972（W2-5a）深度审查与独立多租户 Agent Runtime 加固方案

> 状态：已对齐确认（待新会话实施） | 审查基线：`main@52de146` | 日期：2026-12-10
> 关联文档：[972 BRIEF](../BRIEF.md) · [PRD](../spec/PRD.md) · [TECH_DESIGN](./TECH_DESIGN.md) · [971 BRIEF](../../971-agent-hitl-presets-skills-and-replay/BRIEF.md)

---

## 1. 背景与战略定调

2026-12-10 对已归档的 Feature 972 从**产品能力、核心能力沉淀、系统架构**三大维度开展了全链路源码审计，发现若干隐藏的高危缺陷（Compaction 丢上下文、`SUSPEND_HITL` 穿透、Watchdog 锁易主继续烧积分、SSE 每连接独占 Redis TCP 等）以及 DSH 集成名实不符问题。经 6 大议题逐项讨论，达成以下核心定调：

1. **架构定调（路线 A + 高度插件化）**：
   - 正式将 Agent 运行时定调为 **「灵枢独立可演进的多租户 Agent Runtime」**，保留与 **DSH Session Format v4** 的归档协议兼容，**彻底脱钩 `@deepseek-ai/*` alpha 运行时依赖与 GitHub Packages 私有源（`.npmrc` / `DSH_NPM_TOKEN`）**；
   - 借鉴并强化其**插件化思想**：将核心引擎抽象为**零业务耦合的纯多租户 Runtime 内核 + 标准 `AgentHarnessPlugin` 生命周期钩子管线 + 可替换业务适配层**，使内核具备独立演进能力，并为 971（W2-5b：HITL / 数字员工 / 三层 Skill / L3 记忆 / Kill Switch）与 W2-6（Handoff / Subagent）提供零返工的插件化扩展底座。
2. **本次加固一次性收口范围**：覆盖 6 大议题全部已确认修复与重构项，所有受影响文件严格压至 `≤ 300` 行（落实 `AGENTS.md` 铁律 10），并通过全量 `pnpm check:constraints`、`pnpm typecheck` 与本地真机 PG + Redis 零残留集成测试验收。

---

## 2. 独立多租户 Agent Runtime 分层架构蓝图

将原 `packages/dsh-plugins` 正式更名为 `packages/agent-runtime`（包名 `@lingshu/agent-runtime`），内部重构为四层清晰边界：

```text
packages/agent-runtime/src/
├── core/                         # 【零业务耦合】可独立演进的多租户 Agent Runtime 纯内核
│   ├── types.ts                  # Runtime 纯抽象端口：RunScope, LlmStreamPort, ArchiveStorePort, StreamSinkPort, ToolSpec
│   ├── run-scope.ts              # 零外部依赖的不可变 RunScope（替代 cordis/dsh-scope，单 Run 多租户隔离 + AbortController）
│   ├── plugin.ts                 # AgentHarnessPlugin 标准生命周期钩子接口与有序管线执行器
│   ├── engine.ts                 # 极简 AgentRuntimeEngine（编排 Scope -> Plugin Pipeline -> StepLoop -> Checkpoint -> Finalize）
│   ├── step-loop.ts              # 单步 LLM 流式推理 + 工具执行 + 四重熔断 / 中止 / HITL_SUSPENDED 挂起处理
│   ├── tool-plane.ts             # 通用 ToolPlane 治理管线（RBAC / Zod / 合规前置 / HITL 强拦截 / 分级超时 / Post 脱敏与 Spill）
│   ├── guard.ts                  # HarnessGuardTracker（步数/预算/重复调用/连续失败四重熔断 + 中断时机追踪）
│   ├── context.ts                # Cache-Friendly 5 层上下文装配器（前 3 层字节级稳定 + 工具 ASCII 排序 + stablePrefixHash）
│   ├── compaction.ts             # Token 估算 + 微观 Spill + 宏观 Rolling Summary Compaction（精准 coveredUntilSeq）
│   └── session-format.ts         # DSH Format v4 Session Archive Zstd 编解码与投影器（支持 coveredUntilSeq & a2uiSurfaces）
├── coordination/                 # 【分布式协调层】可复用的 Redis 多租户状态与流协调
│   ├── lua-scripts.ts            # 原子 Lua 脚本集合（写锁/排队/并发槽/交接/原子释放）
│   ├── redis-coordinator.ts      # RedisAgentCoordinator（含 Stream XADD + Pub/Sub 唤醒通知同 Pipeline）
│   └── coalesce.ts               # 排队消息合并纯函数
├── adapters/                     # 【灵枢业务适配层】对接 979 / 980 / 976 / 993 / PG，可插拔替换
│   ├── model-runtime.adapter.ts  # 979 @lingshu/model-runtime -> LlmStreamPort（精准透传 AppError 业务错误码）
│   ├── session-pg-cos.adapter.ts # PG + 993 COS -> ArchiveStorePort（含推进新版本后异步清理历史中间检查点）
│   ├── dual-channel-output.ts    # 980 合规 + A2UI 交错解析输出管线（收集 plainText + a2uiSurfaces[]，非 COMPLETED 清空未审改文本）
│   ├── builtin-tools.ts          # 灵枢内置生产工具（kb_search 含溯源、compliance_check/rewrite、read_attachment）
│   ├── async-title.ts            # 首轮异步语义标题插件
│   └── headless-launcher.ts      # AgentSessionLauncherPort 无头唤醒实现（支持 idempotencyKey / seedEvents / publishToStream）
└── ports/                        # 【标准扩展挂点】供 971 / W2-6 / 外部能力插拔
    └── extension-ports.ts        # HitlGatePort / PresetResolverPort / SkillCatalogPort / MemorySlotPort / TenantProfilePort / McpToolProvider / SandboxExecutorPort / HandoffBusPort / SubagentPort
```

**内核独立性铁律**：`core/` 目录下**严禁**直接 `import` `@lingshu/db`、`@lingshu/kb`、`@lingshu/compliance`、`@lingshu/core-domains` 或 `@deepseek-ai/*`；仅依赖 `@lingshu/shared` 的基础类型与 `zod`。

### `AgentHarnessPlugin` 标准生命周期钩子

```ts
export interface AgentHarnessPlugin {
  readonly name: string;
  beforeRun?(ctx: RunPluginContext): Promise<void>;
  assembleContext?(ctx: RunPluginContext): Promise<void>;
  beforeStep?(ctx: RunPluginContext, step: number): Promise<AgentTurnEndReason | void>;
  beforeTool?(ctx: RunPluginContext, call: PendingToolCall): Promise<BeforeToolDecision | void>;
  afterTool?(ctx: RunPluginContext, call: PendingToolCall, outcome: ToolExecutionOutcome): Promise<void>;
  afterStep?(ctx: RunPluginContext, step: number): Promise<void>;
  afterRun?(ctx: RunPluginContext, result: ExecuteAgentRunResult): Promise<void>;
}
```

- 内置的 Watchdog 续期、步骤检查点落盘、双通道合规输出、异步语义标题均可作为标准插件挂载；
- 971 的 Kill Switch（`beforeRun`）、数据驱动 Preset/Skill/Memory（`assembleContext`）、HITL 审批挂起（`beforeTool`）可直接零侵入接入。

---

## 3. 分议题加固实施清单（精确到文件与行号）

### 模块 A：运行时高危 Bug 与并发可靠性（议题 2）

| 编号 | 任务项 | 原问题定位 | 目标实现 |
|---|---|---|---|
| **H-01** | **修复宏观 Compaction 丢上下文 Bug（P0）** | `agent-run-executor.ts:298-322`、`session-archive-codec.ts:98-115` | 1. 宏观压缩执行时机移至 `pushEvent('user/message')` **之前**；<br>2. `compaction/summary` 事件显式记录 `coveredUntilSeq`（被压缩早期事件的最后一条 `seq`，对齐 Format v4 `surfaceOp: { op: 'replace', startSeq, endSeq }`）；<br>3. `projectHistoryToChatMessages` 按 `coveredUntilSeq` 跳过旧消息，保留 `[summary]` + `keepRecent` + 本轮及后续全部事件；<br>4. 补齐“触发压缩后继续第 N+1 轮对话”的真机回归测试。 |
| **H-02** | **修复 `ToolPlane` `SUSPEND_HITL` 穿透漏洞（高危）** | `tool-plane.ts:137-155`、`extension-ports.ts:46-48` | 1. `HitlGatePort.evaluateBeforeTool` 返回判别联合类型 `{ decision: 'ALLOW' } \| { decision: 'DENY'; reason?: string } \| { decision: 'SUSPEND_HITL'; approvalId: string; a2uiCard?: A2UIV1Message; summary?: string }`，入参补齐 `sessionId`/`runId`/`agentCode`/`toolCallId`；<br>2. `ToolPlane` 遇 `SUSPEND_HITL` 严禁执行工具，返回 `suspendedHitl` 信号；<br>3. `step-loop.ts` 识别后推 `a2ui.surface`（若有）并以 `turnEndReason = 'HITL_SUSPENDED'` 落盘检查点、释放锁/槽、优雅收敛。 |
| **H-03** | **Watchdog 锁易主立即止损（P1）** | `agent-run-executor.ts:202-208` | 检查 `renewLockAndSlot()` 返回值，若为 `false` 立即 `abortController.abort('LOCK_LOST')`，主循环停止推理、不再落盘 COS，以 `FAILED`（`errorCode: 'AGENT_LOCK_LOST'`）收敛。 |
| **H-04** | **Worker 异常 catch 兜底释写锁 + 写 `error` 帧（P1）** | `apps/agent-worker/src/worker-app.ts:429-431` | 在 `catch` 中补齐 `releaseLockIfOwner`（Lua 原子释放 `sess_active`）与兜底 `SseEvent.error(SYS_INTERNAL_ERROR)` 写入 Redis Stream，杜绝会话卡死 30s 与前端 SSE 干等。 |
| **H-05** | **981 `job-worker` 新增僵尸 `RUNNING` Run 定时清扫（P2）** | `apps/job-worker`、`packages/db/src/repositories/agent-run.repo.ts` | 新增每 5 分钟运行的定时守护任务：查询 `status = 'RUNNING'` 且 `started_at < NOW() - ((max_run_duration_ms / 1000 + 120) * interval '1 second')` 的记录（跨租户平台守护事务 `PlatformTx`），核验 Redis 无活跃写锁后置为 `FAILED`（`turnEndReason='INTERNAL_ERROR'`, `errorCode='AGENT_WORKER_CRASHED'`）。 |

### 模块 B：流式协议、多模态与产品闭环（议题 3 & 4）

| 编号 | 任务项 | 原问题定位 | 目标实现 |
|---|---|---|---|
| **H-06** | **A2UI 结构化持久化 & 合规高亮偏移 100% 对齐（P1）** | `dual-channel-output.ts:38-55`、`agent-run-executor.ts:439-447`、`session-archive-codec.ts:154-166` | 1. `dual-channel-output.ts` 同步收集 `plainText` 与 `a2uiSurfaces: A2UIV1Message[]`；<br>2. COS `assistant/message` 落盘 `text: plainText` + `a2uiSurfaces`（与 `compliance.annotate` UTF-16 `start/end` 完全对齐）；<br>3. `projectDisplayMessages` 直接透出 `a2uiSurfaces`；<br>4. `BUFFER_BEFORE_SEND` 在非 `COMPLETED` 提前退出时清空未审改的中间 `assistant/message.text`，防止违禁原文落盘 COS。 |
| **H-07** | **979 业务错误码透传 & 真正启用 `SseEvent.error`（P1）** | `agent-run-executor.ts:414-429`、`worker-app.ts:414-427` | 1. `model-runtime.adapter.ts` 捕获 `AppError` 透传真实 `code`/`message`/`retryable`/`action`（如 `CREDIT_INSUFFICIENT` → `action: 'TOPUP_CREDITS'`）；四重熔断亦映射标准 `AGENT_*` 错误码与可读提示；<br>2. SSE 终态语义规范化：`COMPLETED` / `USER_ABORTED` / `HITL_SUSPENDED` 发 `done` 帧；其他失败/熔断/余额不足终态统一发 `SseEvent.error` 帧。 |
| **H-08** | **会话活跃态、取消归档与标题搜索（P1）** | `merchant-agent.routes.ts`、`agent.service.ts`、`agent-session.repo.ts` | 1. `GET /sessions/:sessionId` 返回 `activeRunId: AgentRunId \| null`（前端刷新即刻感知活跃流并续连）；<br>2. 新增 `POST /sessions/:sessionId/unarchive`（恢复 `ACTIVE`，幂等）；<br>3. `GET /sessions` 支持可选 `keyword` 查询参数按标题模糊搜索（转义 LIKE 通配符）。 |
| **H-09** | **内置无状态文档读取工具 `read_attachment`（P1）** | `builtin-tools.ts`、`five-layer-assembler.ts:75-79` | 新增内置工具 `read_attachment`，同时支持读取本轮附件 `fileId` 与工具溢出 `spillFileId`：<br>- 强制校验租户归属与 `CONFIRMED` 状态；<br>- 支持 3 种模式：`mode: 'meta'`（返回总字符/行数/页数/目录概览）、`mode: 'range'`（`offset` + `limit` 分段翻页无损读取）、`mode: 'search'`（按关键词全文匹配返回命中片段与上下文）；<br>- 纯文本/MD/CSV/JSON 直接解码，PDF/DOCX/XLSX 复用 `@lingshu/kb` 既有文档解析能力；第 5 层尾注提示模型按需调用。 |
| **H-10** | **层 3 真实租户/门店静态画像 + `kb_search` 溯源补齐（P2）** | `agent-run-executor.ts:334-338`、`builtin-tools.ts:32-42` | 1. 新增 `TenantProfilePort` 查询企业 `tenantId/name/industry` 与门店 `storeId/name` 静态信息注入层 3（保持前 3 层缓存前缀字节级稳定）；<br>2. `kb_search` 透出 `documentId`、`chunkId`、`documentTitle`、`score`、`content` 及内嵌图引用字段。 |

### 模块 C：高并发、安全、成本与工程收口（议题 5 & 6）

| 编号 | 任务项 | 原问题定位 | 目标实现 |
|---|---|---|---|
| **H-11** | **SSE 网关改造为共享 `AgentSseStreamHub`（P0 高并发）** | `merchant-agent.routes.ts:138-142`、`agent-sse.gateway.ts`、`redis-agent-coordinator.ts:394-411` | 1. `redis-coordinator.ts` 的 `appendStreamEvent` 改为单 Pipeline 执行 `XADD` + `EXPIRE` + `PUBLISH ls:{tenantId}:agent:stream_notify:{runId} 1`；<br>2. `apps/api` 新增进程级共享 `AgentSseStreamHub`（全进程仅占 **1 条共享 Pub/Sub 连接 + 复用现有 1 条共享 `general` 非阻塞连接**）：订阅时先 `XREAD` 追平历史帧（支持 `Last-Event-ID`），无新帧时挂内存唤醒等待器并辅以 15s keepalive + 兜底 `XREAD`；<br>3. 新增单实例 SSE 最大连接数上限配置（`AGENT_API_MAX_SSE_CONNECTIONS`，默认 `1000`，超限返回 503）。 |
| **H-12** | **权限与并发安全加固（P1）** | `merchant-agent.routes.ts:23`、`agent.service.ts:157,215`、`worker-app.ts:270-310` | 1. 创建会话校验 `agentCode` 合法性（W2-5a 白名单校验 `'orchestrator'`，留口走 `PresetResolverPort`）；<br>2. `PATCH /sessions/:id` 切换至 `TENANT_SHARED` 强制校验 `ctx.role === 'tenant_owner'`；<br>3. `COALESCE_NEXT` 拉起 `nextRunId` 前补一次轻量只读积分预检，余额 `<= 0` 或冻结时优雅结束并发 `SseEvent.error(CREDIT_INSUFFICIENT, action: 'TOPUP_CREDITS')`。 |
| **H-13** | **Compaction 计费归因 & COS 中间检查点清理（P2）** | `compaction.ts:133`、`session-pg-cos.ts:130-154` | 1. `compactHistoryIfNeeded` 返回 `usage`（`inputTokens`/`outputTokens`/`cacheHitTokens`/`chargedPoints`），累加进本轮 `agent_runs` 指标与 `guard.recordStepCredits`；<br>2. `session-pg-cos.adapter.ts` 成功推进 `archiveVersion` 后，异步尝试删除同会话被覆盖的旧中间检查点对象（失败静默告警不影响主流程）。 |
| **H-14** | **脱钩 `@deepseek-ai/*` alpha 包 + 更名 `@lingshu/agent-runtime` + 升级 `Extension Ports` + 收口共享 DTO（P1）** | `packages/agent-runtime/package.json`、`.npmrc`、`extension-ports.ts`、`agent.service.ts:40-64`、`packages/shared/src/agent.ts` | 1. 移除全部 `@deepseek-ai/*` 依赖、将原 `packages/dsh-plugins` 重命名为 `packages/agent-runtime`（`@lingshu/agent-runtime`）、清理 `.npmrc` 私有源与 `scripts/publish-dsh-headless.mjs`（保留 `check-constraints.mjs` 中禁止 `fs-local`/`shell`/`terminal` 等无状态安全黑名单）；<br>2. 升级 `PresetResolverPort`（`pinnedVersion` / `presetVersion` / `harnessPolicy` / `modelProfileKey`）与 `AgentSessionLauncherPort`（`idempotencyKey` / `seedEvents` / `publishToStream`）；<br>3. 将 `AgentSessionDto`、`AgentSessionDetailDto`、`SendMessageReceiptDto`、`ProjectedSessionMessage` 收口至 `packages/shared/src/agent.ts`。 |
| **H-15** | **消除 `agent-worker` 重复连接池 & 全量拆文件 ≤ 300 行（P1/P2）** | `apps/agent-worker/src/server.ts`、`worker-app.ts`、`agent.service.ts`、`agent-session.repo.ts` | 1. `server.ts` 创建的 `dbHandle` 与 `redisHandle` 直接注入 `buildAgentWorkerApp`，消除双倍连接池；<br>2. 所有超 300 行文件按职责拆分达标：`agent-run-executor.ts`(870)、`agent.service.ts`(500)、`worker-app.ts`(475)、`redis-agent-coordinator.ts`(417)、`agent-session.repo.ts`(323)。 |

---

## 4. 明确登记至后续阶段的演进项（不在本次 972 加固实现）

1. **私域静默防抖聚合（`DEBOUNCE_COALESCE`）**：
   - 现状：契约枚举 `SessionQueuePolicy` 与 `debounceMs` 参数已在 `@lingshu/shared` 预留并受硬天花板钳制，但运行态当前等价于 `QUEUE_COALESCE`；
   - 归属：登记在后续 **企微/私域通道接入 Feature** 实装防抖定时窗口与聚合调度器。
2. **独立代码沙箱文件操作能力（`SandboxExecutorPort`）**：
   - 现状：本次加固通过无状态 `read_attachment(meta / range / search)` 覆盖 90% 的无损文档与 Spill 读取场景；重度“Excel 分组统计、绘图、修改并导出新文件”需强隔离 MicroVM/Serverless 沙箱；
   - 归属：登记为独立后续 Feature，通过已预留的 `SandboxExecutorPort` 远程对接独立沙箱资源池（无网隔离、cgroups 配额、高阶套餐独立计费），零侵入 `agent-worker` 主并发。
3. **真实腾讯云 COS 双进程连通性压测（`TENCENT_COS_MODE=prod`）**：
   - 归属：投产前注入真实测试桶凭证执行双进程写入、服务端直读 `getObjectBuffer`、旧检查点清理与事后零残留验证。

---

## 5. 真机验证与门禁清单（新会话完成编码后必跑）

1. **静态与工程门禁**：
   - `pnpm check:constraints` 全绿；
   - 全仓 `pnpm typecheck` 全绿；
   - 检查本次新增与修改的生产源码文件全部 `≤ 300` 行，且 `packages/agent-runtime/src/core/` 零业务域直接依赖。
2. **定向单测与新增回归用例**：
   - Compaction 触发后继续第 N+1 轮对话，断言 `keepRecent` 与本轮 `user/message` 无损保留；
   - `ToolPlane` 返回 `SUSPEND_HITL` 时断言工具**未执行**且 Run 优雅收敛为 `HITL_SUSPENDED`；
   - Watchdog `renewLockAndSlot()` 返回 `false` 时断言立即 `abort('LOCK_LOST')` 停止后续 LLM 调用；
   - `dual-channel-output` 断言 A2UI 结构化持久化、`compliance.annotate` 偏移与 `plainText` 100% 一致、`BUFFER_BEFORE_SEND` 异常退出不落盘未审改文本；
   - 979 抛出 `AppError(CREDIT_INSUFFICIENT)` 断言透传 `errorCode` 与 `SseEvent.error(action: 'TOPUP_CREDITS')`；
   - `read_attachment` 覆盖 `meta` / `range` / `search` 及跨租户拒绝；
   - `AgentSseStreamHub` 验证共享 1 条 Pub/Sub 连接同时服务多并发 SSE 订阅与 `Last-Event-ID` 断线续流；
   - 981 僵尸 `RUNNING` Run 清扫任务真机 PG + Redis 单测；
   - 权限校验：`agentCode` 非法拦截、`store_operator` 禁升 `TENANT_SHARED`、`COALESCE_NEXT` 余额为 0 拦截、`unarchive` 与 `keyword` 搜索。
3. **全量真机 PG + Redis 集成测试（零脏数据残留）**：
   - 注入 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL` 跑通 `@lingshu/agent-runtime`、`@lingshu/agent-worker`、`@lingshu/api`、`@lingshu/job-worker` 相关测试，并验证 PG `agent_sessions`/`agent_runs` 与 Redis `ls:*:agent:*` 归零。

---

## 6. 新会话快速开工指引

在新会话中可直接指令：
> 请阅读 `mai-specs/972-agent-runtime-core-and-sse/design/HARDENING_PLAN.md`，按其中 H-01 ~ H-15 与独立多租户 Agent Runtime 四层架构蓝图完整实施 972 加固改造，并跑通全部工程门禁与本地真机 PG + Redis 集成验收。
