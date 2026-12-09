# DSH 多租户 Agent Runtime 宿主内核、流式网关与基础持久化（W2-5a）技术方案

> Feature：972 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-09 对齐版） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@422fbf5` | 状态：评审修订版（已闭环 F-01 ~ F-09）

[返回需求简报](../BRIEF.md) · [查看供评审代码设计附录](./CODE_DESIGN.md)

---

## 需求依据与验收

本方案以 [spec/PRD.md](../spec/PRD.md) 为唯一需求与验收真源，完整承接 `FR-01` ~ `FR-11`、`BR-01` ~ `BR-11`、`NFR-01` ~ `NFR-05` 及 `AC-01` ~ `AC-11`：

- **必做闭环**：
  1. 无状态独立进程 `apps/agent-worker` 与原生 Cordis 插件集 `packages/dsh-plugins`（仅接入纯净 DSH Headless Core + Seam 包，`FR-01` ~ `FR-03`, `FR-05`, `FR-08`）；
  2. 多租户持久化表 `agent_sessions`（含 `visibilityScope`、软删/归档、W2-6 谱系字段、异步语义标题）与 `agent_runs`（含 `abortTiming`、`clientDisconnected`、`thinkingMode` 及 4 维观测指标）（`FR-04`）；
  3. PG 索引 + 993 COS `JSONL.zstd` 混合持久化与步骤级检查点保底（`FR-05`）；
  4. Cache-Friendly 5 层上下文装配、Token 预算分配与两级 Compaction（微观 Tool Spill + 宏观 Rolling Summary）（`FR-06`）；
  5. Tool Plane 统一治理管线（分级超时、容错、RBAC、合规闸门）、内置生产工具（`kb_search`、`compliance_check`、`compliance_rewrite`）与 `McpToolProvider` / `SandboxExecutorPort` Seam 预留（`FR-07`）；
  6. `apps/api` 商家端会话与流式接口、多模态 993 `fileIds` 直通、单会话 `SessionQueuePolicy`（`QUEUE_COALESCE` 排队合并 + 私域 `DEBOUNCE_COALESCE` 预留 + `REJECT`）、双通道输出合规（`POST_AUDIT_ANNOTATE` 尾帧高亮 + `BUFFER_BEFORE_SEND` 缓冲审改）、跨实例 SSE ↔ Redis Stream 续流网关与 Abort/Disconnect 精准分流（`FR-02`, `FR-09`, `FR-10`）；
  7. 无头唤醒端口 `AgentSessionLauncherPort` 与 W2-5b / W2-6 插件扩展挂点（`FR-11`）。
- **明确不做**：HITL 审批流与行内改稿、11 位数据驱动员工表与三层技能/L3 记忆/回放观测大盘（归属 971 / W2-5b）；跨 Agent 交接完整调度（归属 W2-6）；重型 Sandbox 容器与企微通道适配器；前后端 UI 界面（归属 Wave 3）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心原则**：
  1. **把方便留给用户，把复杂留给系统**：严格划分三层参数边界——并发锁、排队上限、前缀顺序等基础设施不变量在系统内核硬钉死；流窗口/容量归运维 env（开箱最优默认值）；步数/积分预算/通道合规/排队策略归 Agent Harness 声明式配置（受系统硬天花板钳制），普通商家界面仅暴露极简 `thinkingMode`（自动/深度思考）切换。
  2. **绝对无状态与四重多租户隔离**：`apps/api` 与 `apps/agent-worker` 进程内存零持久化业务态，依赖外置 PG / Redis / COS；所有租户表遵循 `tenant_id` + `FORCE RLS` + `createTenantScope`/`tenantWhere` + 零物理外键 + 运行时 SQL 守卫。
  3. **最大化复用 Wave 2 既有底座（SSOT）**：
     - 979 `@lingshu/model-runtime`：`chat.stream` / `chat.invoke`、VLM 视觉输入、2 档路由、单步 Hold/Commit/Release 计费（严禁直连模型商）；
     - 976 `@lingshu/kb`：`KbSearchPort`（强制透传 `TenantContext` 与 `callerSource='agent_tool'`）；
     - 980 `@lingshu/compliance` + `@lingshu/shared`：`ComplianceGuardService`、`A2UIMixedStreamParser`、`HandoffPacket`、`SseEvent`、`RedisKeys`；
     - 993 `@lingshu/core-domains/file`：`FileService.ingestServerStream`、`FileQueryPort`、`FileScenePolicyRegistry`；
     - 995 `@lingshu/core-domains/credit` & 982 `@lingshu/core-domains/subscription`：入口积分账户快速只读预检、套餐 `cloudConcurrencyLimit`；
     - `@lingshu/redis`：`createRedisClient`、`createRedisLock`（Watchdog）；
     - `apps/job-worker`：原生 `node:http` `/healthz` `/readyz` 与 15s 优雅停机工程范式。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Client["接入方"]
        Web["商家端 Web（SSE / REST）"]
        Headless["内部无头调用方（W2-6 / 私域 / Job）"]
    end

    subgraph ApiPlane["apps/api（控制面 & SSE 网关，无状态多实例）"]
        Routes["/api/v1/merchant/agent/* 路由"]
        Gate["鉴权 / 可见性 / 入口积分预检 / fileIds 校验"]
        ConcLua["Redis Lua 原子裁决：写锁占坑 / 入队 / 租户并发槽"]
        SseGw["SSE 网关（XREAD BLOCK + Last-Event-ID 续流）"]
        CancelPub["Cancel 控制器（清队列 + Pub/Sub + Key）"]
    end

    subgraph Infra["共享中间件（全环境真实实例）"]
        PG[("PostgreSQL 16\nagent_sessions / agent_runs")]
        Redis[("Redis\n写锁 / 排队List / ZSET并发槽\nStream帧流 / Cancel双保险")]
        COS[("993 COS\nagent/session_archive (.jsonl.zst)\nagent/tool_spill")]
    end

    subgraph WorkerPlane["apps/agent-worker（DSH 执行宿主，无状态多实例）"]
        InternalHttp["内网接收端 POST /internal/runs/dispatch\n+ /healthz /readyz"]
        Launcher["AgentSessionLauncherPort（无头唤醒核心）"]
        subgraph DshHost["DSH Cordis Root + dsh-scope（单 Run 租户隔离）"]
            P1["tenant-context 插件"]
            P2["llm-model-runtime 插件 → 979"]
            P3["session-pg-cos 插件 → PG + 993 COS"]
            P4["harness-guard 插件（4重熔断）"]
            CtxEng["5层上下文装配 + Token预算 + 2级Compaction"]
            ToolPlane["Tool Plane（pre/post治理 + 分级超时）\nkb_search / compliance_* / MCP & Sandbox Seam"]
            OutPipe["输出管线（A2UI解析 + 双通道合规）"]
        end
    end

    Web -->|REST / SSE| Routes --> Gate --> ConcLua
    ConcLua -->|DISPATCH: 内网HTTP POST 202| InternalHttp --> Launcher
    ConcLua -->|QUEUED: 202排队回执| Web
    Web -->|SSE 订阅/重连| SseGw <-->|XREAD| Redis
    Web -->|POST /cancel| CancelPub -->|DEL队列+SET+PUBLISH| Redis
    Headless --> Launcher

    Launcher --> DshHost
    P3 <--> PG
    P3 <--> COS
    OutPipe -->|XADD| Redis
    DshHost -->|Watchdog续期 / Lua原子收尾Coalesce| Redis
```

**新增与修改模块边界**：
- **新增 `packages/dsh-plugins`**：可被 `apps/agent-worker` 与测试套件复用的原生 Cordis 插件集、5 层上下文装配器、Tool Plane 治理与内置工具、双通道输出管线、`AgentSessionLauncherPort` 与 W2-5b/W2-6 扩展挂点；
- **新增 `apps/agent-worker`**：无状态 DSH 执行宿主进程（仅含内网 HTTP 派发入口、`/healthz`/`/readyz`、优雅停机、Composition Root 装配）；
- **扩展 `packages/shared`**：新增 `AgentRunId`、Agent 领域枚举、`SseEvent`（`thinking.delta`、`compliance.annotate`、扩展 `done`）、`AGENT_*` 错误码、`RedisKeys` 构造器、`TenantEntitlements.cloudConcurrencyLimit`；
- **扩展 `packages/db`**：新增 `agent_sessions`、`agent_runs` Drizzle Schema、迁移 SQL `0017_agent_runtime_core.sql` 及强租户仓储 `agent-session.repo.ts` / `agent-run.repo.ts`；
- **扩展 `packages/model-runtime`（F-01）**：增量扩展 `ChatMessage` 支持可选 `toolCalls?: readonly ChatToolCall[]` 与 `toolName?: string`，并在 `vercel-driver.ts`（`toCoreMessages`）与 `openai-compat-driver.ts`（`serializeMessages`）正确回传多步 `assistant.tool_calls` 与 `tool.toolName`，保证多步 Agent Tool Calling 跑通真实 LLM；
- **扩展 `packages/core-domains/file` 与 `infra/storage`（F-04）**：注册 2 个 `SERVER_ONLY` 私有场景（`agent/session_archive`、`agent/tool_spill`）；在 `StorageProviderPort` 与 `FileQueryPort` 新增服务端只读 `getObjectBuffer` 方法，全环境真实连接腾讯云 COS（`TENCENT_COS_MODE=prod`）实现 `apps/api` 与 `apps/agent-worker` 跨进程直读归档，零预签名绕行与 SSRF 风险；
- **扩展 `apps/api`**：新增 `modules/agent/`（商家端路由、会话编排服务、SSE 网关、Redis 并发协调器与内网 Worker 客户端），并修改 `plugins/auth-guard.ts` 从 `resolveTenantQuota` 透传 `cloudConcurrencyLimit` 至 `req.tenantContext.entitlements`（F-05）。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D-01（PRD Q-01）**：DSH Headless 包制品策略 | **GitHub Packages 私有 npm 源**（`https://npm.pkg.github.com`）发布 `@deepseek-ai/*` 精选包，仓库通过 scoped `.npmrc` + `pnpm-lock.yaml` 锁版本；业务代码仅引用标准包名，上游升级时发布新 SemVer 后 `pnpm up` 即可零改动平滑升级；配套发布脚本与 L3 依赖黑名单门禁 | 需配置只读 `GITHUB_TOKEN` / PAT 拉取凭证；相比自建 Verdaccio 零服务运维成本，相比 `.tgz` 入库更干净 | **已确认（方案 B1）** | §2.2 / §2.3.1 |
| **D-02**：API ↔ Worker 派发与并发闭环 | **内网 HTTP POST（202）派发 + Redis Lua 原子双脚本 + ZSET 并发租约池**；收尾时若队列非空由 Worker 持有写锁原地 Coalesce 拉起下一轮，并在原 Run `done` 帧附带 `nextRunId` 供前端无缝续订 | 相比 BullMQ 派发少一跳排队延迟且零跨进程锁交接竞态；要求内网 LB 开启 `/readyz` 摘流 | **已确认** | §2.1.2 / CODE_DESIGN §3 |
| **D-03（PRD Q-02）**：三层参数权限边界 | 严格切分为「内核硬钉死常量（锁30s/10s、排队上限5、5层顺序）」「运维容量 env（Stream TTL 15m/MAXLEN 2000/Inflight 50/Spill 8000）」「Agent Harness 声明式配置（步数/积分/超时/队列/合规策略，带系统硬天花板）」 | 避免配置爆炸与业务误配拖垮集群；普通商家界面仅暴露 `thinkingMode` | **已确认** | §2.2 |
| **D-04**：JSONL 压缩归档方案 | 复用 **Node 24 内置 `node:zlib` 异步 `promisify(zstdCompress)` / `promisify(zstdDecompress)`** 写入真实 993 COS `agent/session_archive`（F-08，libuv 线程池执行不阻塞事件循环） | 零新增第三方 native npm 依赖，满足 AGENTS.md 铁律 10；要求运行环境 Node ≥ 24（已满足） | **已确认** | §2.3.1 / CODE_DESIGN §2.2 |
| **D-05（F-09）**：`dsh-guard` 上游包拆分映射 | 实测 `deepseek-harness@0.2.3-alpha.2` 中 `packages/guard` 拆分为 `@deepseek-ai/dsh-repeat-tool-reminder` + `@deepseek-ai/dsh-tool-call-timeout-policy`，由自研 `harness-guard` 插件统一整合四重熔断（步数/预算/重复调用/连续失败） | 屏蔽上游包粒度变化，对外保持统一的 `TurnEndReason` 熔断契约 | **已确认** | §2.2 / §2.3.1 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（`packages/db`，迁移 `0017_agent_runtime_core.sql`）

严格遵循 `02-database-rls.md`：**零物理外键**、逻辑外键全建 `(tenant_id, ...)` 复合索引、全表全列中文 `COMMENT`、强制 `tenant_id` + PG `FORCE RLS`、金额/积分/bps 一律整数。

**表 1：`agent_sessions`（Agent 会话主表）**

| 列名 | 类型 | 约束 / 默认值 | 中文说明与索引规划 |
|---|---|---|---|
| `id` | `TEXT` | PK（`ses_*`） | 会话主键（复用 `SessionId`） |
| `tenant_id` | `TEXT` | NOT NULL | 所属租户 ID（FORCE RLS 隔离键） |
| `store_id` | `TEXT` | NULL | 归属门店 ID（`STORE_SHARED` 协同隔离键） |
| `created_by` | `TEXT` | NOT NULL | 创建人用户 ID（`PRIVATE` 读写隔离键） |
| `agent_code` | `TEXT` | NOT NULL DEFAULT `'orchestrator'` | 当前绑定数字员工编码（W2-5a 固定默认 `orchestrator`） |
| `title` | `TEXT` | NOT NULL | 会话标题（首条清洗截断 ≤24 字，首轮后异步语义提炼 8~16 字） |
| `title_source` | `TEXT` | NOT NULL DEFAULT `'TRUNCATED'` | 标题来源：`TRUNCATED` / `LLM_GENERATED` / `USER_RENAMED` |
| `status` | `TEXT` | NOT NULL DEFAULT `'ACTIVE'` | 生命周期状态：`ACTIVE` / `ARCHIVED`（归档后仅只读） |
| `visibility_scope` | `TEXT` | NOT NULL DEFAULT `'PRIVATE'` | 可见范围：`PRIVATE` / `STORE_SHARED` / `TENANT_SHARED` |
| `spawn_source` | `TEXT` | NOT NULL DEFAULT `'USER_CHAT'` | 来源：`USER_CHAT` / `HEADLESS_API` / `HANDOFF` / `SCHEDULED_JOB` / `SUBAGENT` |
| `parent_session_id` | `TEXT` | NULL | 父会话 ID（W2-6 谱系预埋） |
| `root_session_id` | `TEXT` | NULL | 根会话 ID（W2-6 谱系预埋） |
| `root_trace_id` | `TEXT` | NULL | 根链路追踪 ID（W2-6 谱系预埋） |
| `handoff_id` | `TEXT` | NULL | 触发本会话的交接单 ID（W2-6 谱系预埋） |
| `lead_id` | `TEXT` | NULL | 关联线索 ID（W2-6 谱系预埋） |
| `inherited_event_count` | `INTEGER` | NOT NULL DEFAULT `0` | 继承自父会话的事件前缀条数（DSH `isSeeded` 切分点） |
| `event_count` | `INTEGER` | NOT NULL DEFAULT `0` | 当前已持久化 `SessionEvent` 总数 |
| `archive_file_id` | `TEXT` | NULL | 993 COS 最新归档文件 ID（`agent/session_archive`） |
| `archive_version` | `INTEGER` | NOT NULL DEFAULT `0` | 归档单调递增版本号（乐观防乱序覆盖） |
| `last_run_id` | `TEXT` | NULL | 最近一次执行的 Run ID |
| `last_active_at` | `TIMESTAMPTZ` | NOT NULL DEFAULT `NOW()` | 最近活跃时间（游标分页排序主列） |
| `archived_at` | `TIMESTAMPTZ` | NULL | 手动归档时间 |
| `deleted_at` | `TIMESTAMPTZ` | NULL | 软删除时间（普通列表过滤，COS 归档留存备查） |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL DEFAULT `NOW()` | 审计时间 |

- **索引**：
  - `idx_agent_sessions_tenant_active`：`(tenant_id, last_active_at DESC, id DESC) WHERE deleted_at IS NULL`（商家端游标分页列表）
  - `idx_agent_sessions_tenant_store`：`(tenant_id, store_id, visibility_scope) WHERE deleted_at IS NULL`（门店协同检索）
  - `idx_agent_sessions_tenant_lineage`：`(tenant_id, root_session_id, parent_session_id)`（W2-6 谱系查询）
  - `idx_agent_sessions_tenant_handoff`：`(tenant_id, handoff_id) WHERE handoff_id IS NOT NULL`（W2-6 交接幂等定位）
  - `idx_agent_sessions_tenant_lead`：`(tenant_id, lead_id) WHERE lead_id IS NOT NULL`（线索会话聚合）

**表 2：`agent_runs`（Agent 单轮执行与 4 维观测主表）**

| 列名 | 类型 | 约束 / 默认值 | 中文说明 |
|---|---|---|---|
| `id` | `TEXT` | PK（`arun_*`） | Run 主键（新增 `AgentRunId`） |
| `tenant_id` | `TEXT` | NOT NULL | 所属租户 ID（FORCE RLS） |
| `session_id` | `TEXT` | NOT NULL | 所属会话 ID（逻辑外键） |
| `store_id` | `TEXT` | NULL | 归属门店 ID |
| `triggered_by` | `TEXT` | NOT NULL | 触发用户/系统操作人 ID |
| `trace_id` | `TEXT` | NOT NULL | 全链路追踪 ID |
| `idempotency_key` | `TEXT` | NOT NULL | 请求幂等键（同租户唯一索引防重复派发） |
| `agent_code` | `TEXT` | NOT NULL | 执行本次 Run 的数字员工编码 |
| `status` | `TEXT` | NOT NULL DEFAULT `'RUNNING'` | 状态：`RUNNING` / `COMPLETED` / `ABORTED` / `FAILED` |
| `turn_end_reason` | `TEXT` | NULL | 终态结束原因（10 枚举含预留 `HITL_SUSPENDED`） |
| `abort_timing` | `TEXT` | NULL | 仅 `USER_ABORTED` 必填：`BEFORE_FIRST_TOKEN` / `DURING_STREAMING` / `DURING_TOOL` |
| `client_disconnected` | `BOOLEAN` | NOT NULL DEFAULT `false` | 是否发生 SSE 客户端意外断连（与主动中止正交） |
| `thinking_mode` | `TEXT` | NOT NULL DEFAULT `'AUTO'` | 本轮推理档位偏好：`AUTO` / `DEEP` |
| `output_compliance_mode` | `TEXT` | NOT NULL DEFAULT `'POST_AUDIT_ANNOTATE'` | 本轮输出合规策略 |
| `coalesced_message_count` | `INTEGER` | NOT NULL DEFAULT `1` | 本轮合并处理的用户消息条数（排队合并观测） |
| `step_count` | `INTEGER` | NOT NULL DEFAULT `0` | 实际执行步数 |
| `max_steps` / `max_run_credits` | `INTEGER` | NOT NULL | 本轮生效的 Harness 步数与积分预算上限快照 |
| `ttft_ms` / `first_step_ms` / `total_duration_ms` | `INTEGER` | NULL / NULL / NULL | **时延维**：首字延迟、首步反馈延迟、总耗时（毫秒） |
| `tool_call_count` / `tool_success_count` / `tool_error_count` / `tool_total_ms` | `INTEGER` | NOT NULL DEFAULT `0` | **工具维**：调用次数、成功数、失败数、总耗时（毫秒） |
| `input_tokens` / `output_tokens` / `cache_hit_tokens` | `INTEGER` | NOT NULL DEFAULT `0` | **Token 与缓存维**：输入、输出、缓存命中 Token |
| `cache_hit_rate_bps` | `INTEGER` | NOT NULL DEFAULT `0` | 缓存命中率万分比（`0..10000` 整数） |
| `consumed_credits` / `wasted_credits` / `wasted_credit_ratio_bps` | `INTEGER` | NOT NULL DEFAULT `0` | **成本与有效率维**：实耗积分、无效消耗积分（中止/熔断/失败步骤）、无效占比万分比 |
| `error_code` | `TEXT` | NULL | 失败时脱敏标准错误码 |
| `started_at` / `finished_at` | `TIMESTAMPTZ` | NOT NULL / NULL | 起止时间 |
| `created_at` / `updated_at` | `TIMESTAMPTZ` | NOT NULL DEFAULT `NOW()` | 审计时间 |

- **索引**：
  - `uq_agent_runs_tenant_idem`：UNIQUE `(tenant_id, idempotency_key)`（防重放双跑）
  - `idx_agent_runs_tenant_session_created`：`(tenant_id, session_id, created_at DESC)`（会话运行历史）
  - `idx_agent_runs_tenant_status_created`：`(tenant_id, status, created_at DESC)`（活跃 Run 排查与 W2-5b 观测聚合）

**Redis Key 拓扑（全部收口于 `packages/shared/src/tenant.ts` `RedisKeys`）**：

| Key 构造器 | 实际格式 | 数据结构 | TTL / 清理机制 |
|---|---|---|---|
| `agentSessionActive(tenantId, sessionId)` | `ls:{tenantId}:agent:sess_active:{sessionId}` | `STRING`（值=`runId`） | 30s，Watchdog 每 10s 续期；Lua 原子释放/交接 |
| `agentSessionQueue(tenantId, sessionId)` | `ls:{tenantId}:agent:sess_queue:{sessionId}` | `LIST`（JSON 排队项，≤5） | 跟随活跃锁，最高 10m 兜底；Coalesce/Abort 时原子 `DEL` |
| `agentTenantConcurrency(tenantId)` | `ls:{tenantId}:agent:conc` | `ZSET`（member=`runId`, score=`expiresAtMs`） | 每槽 30s 租约 + Watchdog 续期；Lua 自动踢僵尸槽 |
| `agentRunStream(tenantId, runId)` | `ls:{tenantId}:agent:stream:{runId}` | `STREAM`（`MAXLEN ~ 2000`） | 运行期每次 `XADD` / Watchdog 滑动刷新 `EXPIRE 900s`（长程任务永不中途过期）；写入 `done`/`error` 终态后进入 15m 断线重连倒计时 |
| `agentRunCancelKey(tenantId, runId)` | `ls:{tenantId}:agent:cancel:{runId}` | `STRING`（`'1'`） | 300s（防 Pub/Sub 竞态漏信号） |
| `agentRunCancelChannel(tenantId, runId)` | `ls:{tenantId}:agent:cancel_ch:{runId}` | `Pub/Sub` | 实时毫秒级广播取消 |

**COS 归档数据结构：`SessionHeader` + `SessionEvent`（`agent/session_archive`，`.jsonl.zst`）**

全量会话事件不逐行写入 PG（避免多步大工具输出拖垮核心交易库 WAL 与索引），而是以 DSH `@deepseek-ai/dsh-session`（Format v4）标准 JSONL 经 Node 24 原生 `node:zlib` Zstd 压缩存入 993 COS（常规 20 轮对话压缩后仅 10~30 KB）：

- **第 1 行（归档头信封）**：DSH `SessionHeader`（`version: 4`、`id: SessionId`、`createdAt`、`isSeeded`、`parentSession?`、`origin?`、`delegationDepth?`、`agentPreset?`）+ `inheritedEventCount`（W2-6 继承前缀切分点）；
- **第 2..N 行（Append-only `SessionEvent` 序列）**：每行严格按 `seq: 0, 1, 2...` 单调递增，公共信封为 `{ type, seq, time, data, ignorable? }`：
  - **消息投影事件（`SurfaceEventType`）**：额外携带 `surfaceOp`（`'append'` 或 Compaction 替换 `{ op: 'replace', startSeq, endSeq }`）与 `sourceEventSeqs?`，包含 `system/message`、`developer/message`、`user/message`（含文本与 993 附件引用）、`assistant/message`（含思考流、文本、A2UI 与 tool_calls）、`tool/result`（截断摘要 + COS `spillFileId`）；
  - **生命周期与治理事件（非 Surface，供回放/审计/恢复）**：`turn/start`、`turn/end`、`step/start`、`step/end`、`tool/call`、`compaction/start` / `compaction/summary` / `compaction/end`、`session/title`、`session/end-seed`（继承切分标记）；
  - **灵枢扩展事件（标记 `ignorable: true` 保向前兼容）**：`plugin:lingshu/compliance-annotate`（尾帧合规高亮快照）、`plugin:lingshu/handoff-seed`（W2-6 交接脱敏简报）。
- **历史聊天记录读取路径**：会话列表（`GET /sessions`）仅查 PG 毫秒级翻页；点开详情（`GET /sessions/:id`）查 PG 拿 `archive_file_id` → 调 `FileQueryPort.getObjectBuffer(tenantId, archiveFileId)` 直连真实 993 COS 拉取 10~30 KB → 异步 `zstdDecompress` + `SessionProjection` 投影为展示消息列表（端到端 ~20–50ms，支持按 `archive_version` 配合 `ETag` 缓存）。

---

#### 2.1.2 数据流设计（并发状态机与异常路径）

**主链路与收尾 Coalesce 原子流**：

```mermaid
sequenceDiagram
    autonumber
    participant U as 商家 Web
    participant API as apps/api（任意实例）
    participant R as Redis（Lua + Stream）
    participant W as apps/agent-worker（任意实例）
    participant DB as PG + 993 COS

    U->>API: POST /sessions/:id/messages（text, fileIds, thinkingMode）
    API->>DB: 鉴权 / visibilityScope / 租户态 / 积分>0预检 / fileIds 校验
    API->>R: LUA_ACQUIRE_OR_ENQUEUE(sess_active, sess_queue, runId, policy)
    alt 同会话空闲 → DISPATCH
        API->>R: LUA_ACQUIRE_CONCURRENCY(concZset, runId, cloudConcurrencyLimit)
        API->>DB: INSERT agent_runs (status=RUNNING)
        API->>W: 内网 HTTP POST /internal/runs/dispatch（202 Accepted）
        API-->>U: 返回 { mode: 'DISPATCHED', runId }（或直接进入 SSE）
        W->>DB: 加载 COS 归档解压还原 SessionEvent
        loop DSH Agent Loop（每步 Watchdog 续期写锁 & 并发槽）
            W->>W: 5层装配 → 979 chat.stream → Tool治理 → 步骤检查点刷COS
            W->>R: XADD stream:{runId}（thinking/step/text/a2ui）
        end
        W->>W: 尾帧合规（B2B DFA下发 compliance.annotate / B2C 缓冲审改）
        W->>DB: 最终归档 COS + 更新 agent_sessions / agent_runs（4维指标）
        W->>R: LUA_FINISH_OR_DEQUEUE(sess_active, sess_queue, myRunId, nextRunId)
        alt 队列非空 → COALESCE_NEXT
            W->>R: LUA_SWAP_CONCURRENCY(myRunId → nextRunId，锁与槽不释放)
            W->>DB: 先 INSERT agent_runs(nextRunId, RUNNING, coalesced_message_count=N)
            W->>R: 向 stream:{nextRunId} 写入首帧 step.update 占位
            alt draining === false（正常运行）
                W->>R: 再向原 Run XADD done（附 nextRunId）+ EXPIRE stream 900s
                W->>W: 原地合并 1~5 条消息执行 nextRunId
            else draining === true（停机排空）
                W->>W: 内网 LB POST /internal/runs/dispatch 转派健康 Worker 接管 nextRunId
                W->>R: 转派成功则原 Run XADD done（附 nextRunId）；失败则回填队列并释放锁/槽
            end
        else 队列为空 → RELEASED
            W->>R: XADD done + EXPIRE stream 900s + ZREM concZset
        end
    else 同会话运行中 & QUEUE_COALESCE → QUEUED
        API-->>U: 202 { mode: 'QUEUED', activeRunId, queuePosition }
    else 同会话运行中 & REJECT / 队满 / 并发超限
        API-->>U: 409 AGENT_SESSION_BUSY / 429 QUEUE_FULL / 429 CONCURRENCY_LIMITED
    end
```

**关键失败路径与兜底**：
1. **API → Worker 内网派发失败/超时**：`apps/api` 在 `catch` 中立即释放 ZSET 并发槽、按 `runId` Lua 释放 `sess_active`、将 `agent_runs` 置为 `FAILED`（`INTERNAL_ERROR`），返回 `503 AGENT_WORKER_UNAVAILABLE`。
2. **用户主动 Abort**：`POST /runs/:runId/cancel` 校验租户与会话可见性 → 原子 `DEL sess_queue`（清空待执行排队消息）+ `SET cancel:{runId} 1 EX 300` + `PUBLISH cancel_ch:{runId}` → Worker 立即触发 `AbortController`，按当前阶段精确记录 `abortTiming`（`BEFORE_FIRST_TOKEN` / `DURING_STREAMING` / `DURING_TOOL`），已完步骤检查点保留，不拉起队列，落库 `USER_ABORTED`。
3. **客户端 SSE 意外断连**：`apps/api` 监听 `req.raw.on('close')`（非正常读到 `done`/`error` 结束），仅异步执行 `markClientDisconnected(tenantId, runId)` 写 `client_disconnected = true`，**不发取消信号**；Worker 跑完本轮并保留 Stream 15 分钟供携 `Last-Event-ID` 跨实例续流。
4. **Worker 异常崩溃（`kill -9`）与 `draining` 停机排空（F-02）**：
   - 崩溃场景：Watchdog 停止续期 → 30s 后 `sess_active` 与 ZSET 并发槽自动失效清理，零永久僵尸锁；已落盘步骤检查点在下次用户发“继续”时无损恢复。
   - `COALESCE_NEXT` 强顺序不变量：必须严格按 `LUA_FINISH_OR_DEQUEUE` → `LUA_SWAP_CONCURRENCY` → **先 `INSERT agent_runs(nextRunId)` 并向 `stream:{nextRunId}` 写首帧 `step.update`** → **最后向原 Run `XADD done { nextRunId }`**，彻底杜绝前端收到 `nextRunId` 立即续订触发 `404 AGENT_RUN_NOT_FOUND`。
   - `draining === true` 停机期：严禁在待退出 Worker 原地拉起 `nextRunId`，改为在完成 `agent_runs(nextRunId)` 落库后通过内网 LB `POST /internal/runs/dispatch`（携带 `alreadyLocked: true` 标记）转派给健康 Worker 接管；若转派失败（全集群停机），将合并队列项 `LPUSH` 回填 `sess_queue`、释放锁/槽并标记 `nextRunId` 失败，原 Run 仅发无 `nextRunId` 的 `done`，杜绝已返回 `202 QUEUED` 的用户消息永久丢失。
5. **排队模式 `idempotencyKey` 幂等去重（F-06）**：`LUA_ACQUIRE_OR_ENQUEUE` 在 `QUEUED` 分支原子校验 `RedisKeys.idempotency(tenantId, 'agent_msg', idempotencyKey)`（TTL 600s，`SET NX`），弱网重试同一消息直接返回幂等 `QUEUED_DUPLICATE` 回执（不重复 `RPUSH`、不重复扣费）。

---

#### 2.1.3 接口设计

**A. 商家端 REST & SSE 接口（物理隔离前缀 `/api/v1/merchant/agent/*`，强制校验 `workspace.chat` + `visibilityScope`）**

| 方法与路径 | 职责与核心输入 | 输出 / 状态码 | 幂等与约束 |
|---|---|---|---|
| `POST /sessions` | 创建会话（可选 `title`、`visibilityScope`、`agentCode`） | `201 ApiResult<AgentSessionDto>` | 租户非冻结；默认 `orchestrator` / `PRIVATE` |
| `GET /sessions` | 游标分页查询可见会话列表（`cursor`、`limit`、`status`、`includeStoreShared`） | `200 CursorResult<AgentSessionDto>` | 过滤 `deleted_at IS NULL` 与可见性 |
| `GET /sessions/:sessionId` | 查询会话详情与历史投影消息（解压 COS 归档返回结构化消息列表） | `200 ApiResult<AgentSessionDetailDto>` | `PRIVATE` 允许 `tenant_owner` 只读审计 |
| `PATCH /sessions/:sessionId` | 重命名标题（置 `titleSource='USER_RENAMED'`）或切换 `visibilityScope` | `200 ApiResult<AgentSessionDto>` | 仅写权限成员可操作 |
| `POST /sessions/:sessionId/archive` | 手动归档会话（`status='ARCHIVED'`） | `200 ApiResult<AgentSessionDto>` | 幂等；归档后禁止发新消息 |
| `DELETE /sessions/:sessionId` | 软删除会话（置 `deleted_at`，COS 留存） | `200 ApiResult<{ deleted: true }>` | 幂等；活跃 Run 需先取消或返回 409 |
| `POST /sessions/:sessionId/messages` | 发起对话（`content`、`fileIds?`、`thinkingMode?`、`idempotencyKey`） | `202 ApiResult<SendMessageReceiptDto>`（含 `mode: 'DISPATCHED'\|'QUEUED'`、`runId`/`activeRunId`、`queuePosition?`） | 入口积分 `> 0` 预检 + 993 `fileIds` 校验 + Lua 原子裁决 |
| `GET /runs/:runId/stream` | 订阅或断线续流 SSE（支持标准请求头 `Last-Event-ID` 或查询参数 `lastEventId`） | `200 text/event-stream`（或 `410 AGENT_STREAM_EXPIRED`） | 任意 API 实例可承接；每 15s 发送 `: keepalive\n\n` 心跳防代理断链 |
| `POST /runs/:runId/cancel` | 用户主动中止运行中 Run 并清空该会话待执行队列 | `200 ApiResult<{ runId, status }>` | 幂等；对已终态 Run 返回当前终态不报错 |

**B. 扩展 SSE 事件协议（`@lingshu/shared/src/realtime.ts` 增量扩展）**

- 新增 `thinking.delta`：`{ delta: string }`（仅脱敏思考片段，不含系统提示词）
- 新增 `compliance.annotate`：`{ annotations: Array<{ start: number; end: number; matchedText: string; severity: 'WARN' | 'BLOCK'; suggestedReplacement?: string; reason?: string }> }`（精确对应本轮聚合纯文本的 UTF-16 字符偏移区间，供 Wave 3 前端原位高亮与一键改写）
- 扩展 `done`：`{ runId: AgentRunId; turnEndReason: AgentTurnEndReason; usagePoints: number; nextRunId?: AgentRunId }`（当发生排队合并自动拉起下一轮时携带 `nextRunId`）
- 既有 `step.update`、`text.delta`、`a2ui.surface`、`error` 保持 100% 兼容。

**C. 无头唤醒端口与内部派发协议**

- `AgentSessionLauncherPort`（导出于 `@lingshu/dsh-plugins`）：供 W2-6 Handoff、未来企微私域通道与 `job-worker` 直接调用，支持无 SSE 订阅者后台跑完终态，完整接收 `TenantContext`、`agentCode`、输入与附件、可选 `HandoffPacket` / 谱系字段 / `seedEvents` / `HarnessRunPolicy`（含 `sessionQueuePolicy`、`debounceMs`、`outputComplianceMode`、`visibilityScope`、`maxSteps`、`maxRunCredits`）。
- 内网派发端点 `POST /internal/runs/dispatch`（仅监听内网地址 + `X-Internal-Token` 常量时间比对校验）：接收 API 签发的 `RunDispatchPayload`，校验本地 `inFlightCount < AGENT_WORKER_MAX_INFLIGHT` 后立即返回 `202 Accepted` 并在后台异步执行。

---

### 2.2 配置变更（三层参数权限边界）

严格践行“把方便留给用户，把复杂留给系统”：

#### 第一层：系统内核硬钉死常量（代码常量，禁止外部覆盖）
- 会话写锁租约：`SESSION_LOCK_TTL_MS = 30_000`，Watchdog 续期间隔 `10_000`
- 取消双保险 Key TTL：`CANCEL_KEY_TTL_SECONDS = 300`
- 单会话排队队列硬上限：`SESSION_QUEUE_MAX_LENGTH = 5`
- 5 层 Prompt 前缀顺序、异步标题策略（首条截断 `≤ 24` 字 + 首轮异步 `8~16` 字）、租户并发上限直接继承 982 `entitlements.cloudConcurrencyLimit`（无套餐时兜底 `2`）

#### 第二层：运维容量级环境变量（`apps/api` 与 `apps/agent-worker` 经 Zod 校验）

| 配置项 | 用途与归属 | 默认值 / 缺失行为 | 生效时机 |
|---|---|---|---|
| `AGENT_WORKER_INTERNAL_URL` | `apps/api` 派发目标内网地址 | 开发默认 `http://127.0.0.1:4102`；`prod` 缺失 Fail-Fast | 启动期 |
| `AGENT_INTERNAL_TOKEN` | API ↔ Worker 内网共享鉴权密钥 | 开发允许固定占位；`prod` 缺失或 `< 32` 字符 Fail-Fast | 启动期 |
| `AGENT_WORKER_HOST` / `AGENT_WORKER_PORT` | `apps/agent-worker` 内网监听地址 | `127.0.0.1` / `4102` | 启动期 |
| `AGENT_STREAM_TTL_SECONDS` | Redis Stream 续流保留窗口 | `900`（15 分钟） | 运行期 |
| `AGENT_STREAM_MAXLEN` | 单 Run Redis Stream 近似帧上限 | `2000` | 运行期 |
| `AGENT_WORKER_MAX_INFLIGHT` | 单 Worker 实例在途 Run 软上限 | `50`（超限返回 503 触发 LB 摘流） | 运行期 |
| `AGENT_SHUTDOWN_GRACE_MS` | Worker 优雅停机宽限 | `15000`（15 秒） | 停机期 |
| `AGENT_TOOL_SPILL_THRESHOLD_CHARS` | 微观 Tool Spill 截断阈值 | `8000` 字符 | 运行期 |
| `TENCENT_COS_MODE` | 对象存储运行模式（`apps/api` 与 `apps/agent-worker` 共用） | 本地联调与生产均推荐 `prod`（真实 COS）；缺配关键项 Fail-Fast | 启动期 |
| `TENCENT_COS_SECRET_ID` / `TENCENT_COS_SECRET_KEY` | 腾讯云 COS 访问密钥 | `TENCENT_COS_MODE=prod` 时必填，否则 Fail-Fast | 启动期 |
| `TENCENT_COS_BUCKET` / `TENCENT_COS_REGION` | 腾讯云 COS 存储桶（`名称-APPID`）与地域（如 `ap-shanghai`） | `TENCENT_COS_MODE=prod` 时必填，否则 Fail-Fast | 启动期 |
| `TENCENT_COS_ENDPOINT` | 可选自定义 COS 域名/内网 Endpoint | 选填，默认 `https://<BUCKET>.cos.<REGION>.myqcloud.com` | 启动期 |

#### 第三层：Agent Harness 声明式配置（按员工 Preset / 通道自动装配，受系统硬天花板钳制）

| Harness 参数 | 默认值（W2-5a） | 系统硬天花板 | 决策归属 |
|---|---|---|---|
| `maxSteps` | `12` | `≤ 30` | Preset / 通道声明（用户不可见） |
| `maxRunCredits` | `500` | `≤ 5000` | Preset / 通道声明（用户不可见） |
| `maxRunDurationMs` | `300_000`（5m） | `≤ 600_000`（10m） | Preset / 通道声明（用户不可见） |
| `consecutiveToolFailureLimit` / `repeatToolCallThreshold` | `3` / `3` | `≤ 5` | Harness Guard 策略（用户不可见） |
| `sessionQueuePolicy` / `debounceMs` | 工作台 `QUEUE_COALESCE` | `debounceMs ≤ 10_000` | 入口通道自动选定（私域 `DEBOUNCE_COALESCE`） |
| `outputComplianceMode` | 工作台 `POST_AUDIT_ANNOTATE` | 二选一 | 入口通道自动选定（私域 `BUFFER_BEFORE_SEND`） |
| `visibilityScope` | 对话 `PRIVATE` / 交接 `STORE_SHARED` | 三选一 | 入口通道自动赋默认 |
| 工具级 `timeoutMs` / `retryable` | `10_000` / `false` | `≤ 60_000` | 工具注册时声明 |
| `thinkingMode` | `AUTO` | `AUTO` / `DEEP` | **唯一暴露给工作台用户的轻量切换开关** |

#### GitHub Packages 私有 npm 源配置与平滑升级（D-01 / 方案 B1）
- 项目根目录 `.npmrc` 仅做 scoped 路由，不影响公共 npm 包（本地使用只读 PAT，CI 自动复用 `GITHUB_TOKEN`）：
  ```ini
  @deepseek-ai:registry=https://npm.pkg.github.com
  //npm.pkg.github.com/:_authToken=${DSH_NPM_TOKEN}
  ```
- 提供 `scripts/publish-dsh-headless.mjs` 从 `../deepseek-harness` 仅打包并发布以下**精准白名单包清单**（F-09 已实测对齐 `../deepseek-harness/packages/`），并在 `scripts/check-constraints.mjs` 中新增 L3 黑名单门禁：
  - **Core**：`@deepseek-ai/dsh-scope`、`@deepseek-ai/dsh-agent`、`@deepseek-ai/dsh-agent-loop`、`@deepseek-ai/dsh-tools`、`@deepseek-ai/dsh-tool-executor-native`、`@deepseek-ai/dsh-system-prompt`、`@deepseek-ai/dsh-session`
  - **LLM / Compaction / Spill**：`@deepseek-ai/dsh-llm`、`@deepseek-ai/dsh-token-meter`、`@deepseek-ai/dsh-compaction`、`@deepseek-ai/dsh-compaction-basic`、`@deepseek-ai/dsh-compaction-tool-result-pruner`、`@deepseek-ai/dsh-spill`、`@deepseek-ai/dsh-spill-policy`
  - **Session Format / Persistence / Checkpoint / Title**：`@deepseek-ai/dsh-session-format`、`@deepseek-ai/dsh-session-format-catalog`、`@deepseek-ai/dsh-session-persistence`、`@deepseek-ai/dsh-session-projection`、`@deepseek-ai/dsh-session-checkpoint-policy`、`@deepseek-ai/dsh-session-title`
  - **Guard Seam（D-05）**：`@deepseek-ai/dsh-repeat-tool-reminder`、`@deepseek-ai/dsh-tool-call-timeout-policy`
  - **Pure Utils（仅无本地副作用的传递依赖闭包）**：`@deepseek-ai/dsh-error`、`@deepseek-ai/dsh-time`、`@deepseek-ai/dsh-timeout`、`@deepseek-ai/dsh-values`、`@deepseek-ai/dsh-deque`、`@deepseek-ai/dsh-chunked-list`、`@deepseek-ai/dsh-util-crypto`
  - **L3 严禁发布/安装黑名单**：`fs-local`、`shell`、`terminal`、`sandbox-local`、`spill-local`、`llm-deepseek`、`llm-deepseek-account`、`llm-deepseek-api-key`、`session-persistence-sqlite`、`skill-filesystem`、`file-reference-local`。
- **平滑升级路径**：业务代码仅导入标准包名（如 `@deepseek-ai/dsh-scope`）；上游 `deepseek-harness` 迭代后，重新执行发布脚本推送新 SemVer 版本至 GitHub Packages，在 `lingshu-ai` 执行 `pnpm up "@deepseek-ai/*"` 更新 `pnpm-lock.yaml` 即可零代码改动升级。

---

### 2.3 分模块详细设计

#### 2.3.1 `packages/dsh-plugins`：DSH Cordis 插件集、上下文工程与 Tool Plane

1. **四大原生 Cordis 插件**：
   - **`tenant-context` 插件**：利用 `@deepseek-ai/dsh-scope`（`createScope` / `scopeTarget`）为每次 Run 派生独立不可变 `ScopeKey`，在作用域内绑定 `TenantContext`、`AgentRunId`、`HarnessRunPolicy` 与 `AbortController`，单进程并发跑多租户零串扰。
   - **`llm-model-runtime` 插件**：桥接 `@deepseek-ai/dsh-llm` 的 `LlmAdapter` / `llm/stream` waterfall 至 979 `@lingshu/model-runtime` 的 `chat.stream`：
     - **前置协议扩展（F-01）**：在 `@lingshu/model-runtime` 的 `ChatMessage` 补齐可选 `toolCalls?: readonly ChatToolCall[]` 与 `toolName?: string`，并在 `vercel-driver.ts`（`toCoreMessages`）与 `openai-compat-driver.ts`（`serializeMessages`）分别正确映射 `assistant.tool_calls` 与 `tool.toolName`，确保多步 Tool Calling 在 Step 2+ 跑通所有真实 LLM；
     - 将 `thinkingMode='DEEP'` 映射为 979 强推理档位（`reasoningEffort='high'` / 强推理 routing），`AUTO` 交由 979 智能分级；
     - 将已校验 993 图片 `fileIds` 通过 `FileQueryPort.getSignedReadUrl` 转为短时签名 URL 注入 `ChatContentPartImage` 直通 VLM；
     - 透传 `AbortSignal`，消费 `reasoning-delta` / `text-delta` / `tool-call` / `finish`，实时累加 `consumedCredits`、`inputTokens`、`outputTokens`、`cacheHitTokens` 并精确记录 `ttftMs`。
   - **`session-pg-cos` 插件**：实现 `@deepseek-ai/dsh-session-persistence` 契约：
     - 读路径（F-04 / F-08）：从 PG 查 `archiveFileId` → 调 `FileQueryPort.getObjectBuffer(tenantId, archiveFileId)` 直连真实 993 COS 拉取 `.jsonl.zst`（双进程 `apps/api` 与 `apps/agent-worker` 天然互通，零预签名绕行与 SSRF 风险）→ 异步 `promisify(zstdDecompress)` 解压还原 `SessionEvent[]`；
     - 写路径 & **步骤级检查点保底**：配合 `@deepseek-ai/dsh-session-checkpoint-policy`，每当关键步骤（工具执行完成/阶段产出）或 Run 结束时，先校验 `sess_active` 写锁仍归属本 `runId`，再将完整事件序列化为 JSONL 经异步 `promisify(zstdCompress)` 压缩，调 993 `FileService.ingestServerStream`（场景 `agent/session_archive`，幂等键 `archive:{sessionId}:v{nextVersion}`）落盘至真实 COS，最后原子更新 `agent_sessions`（`archiveFileId`、`archiveVersion = archiveVersion + 1`、`eventCount`）。
   - **`harness-guard` 插件**：整合四重实时熔断（步数上限 `maxSteps`、单 Run 积分预算 `maxRunCredits`、基于工具名+规范化参数哈希的连续重复调用检测、连续工具失败计数熔断），触线立即停止下一轮推理并输出精准 `TurnEndReason`。

2. **Cache-Friendly 5 层上下文工程与两级 Compaction**：
   - **前 3 层严格字节级稳定（F-07）**：① 平台安全与 A2UI 输出协议底线 → ② 数字员工 Preset（W2-5a 固定内置默认 `orchestrator` 总管家基础人设；预留 `PresetResolverPort`、`SkillCatalogPort` 插槽）+ `toolDefinitions` 按工具名 ASCII 字典序稳定排序（`sortedTools` 直接传给 979 `chat.stream` 并将其规范化摘要纳入 `stablePrefixHash`）→ ③ 租户/门店基础画像（预留 `MemorySlotPort` 插槽）。**严禁**将时间戳、`traceId`、`runId` 或动态状态拼入前 3 层，并标记 `cacheable: true` 透传给 979 Prompt Cache。
   - **第 4 层（历史对话 + 宏观 Compaction）**：采用基于字符估算的 Token 预算分配器，超水位时调用 `@deepseek-ai/dsh-compaction` + 979 轻量模型生成滚动摘要替换早期轮次，COS 全量事件无损保留。
   - **第 5 层（瞬时尾注）**：注入东八区当前时间、当前门店摘要、本轮文档类附件结构化指针（`fileId`、`fileName`、`mimeType`）。
   - **微观压缩（Tool Result Spill）**：`tools/post-execute` 中若工具返回序列化长度超过 `AGENT_TOOL_SPILL_THRESHOLD_CHARS`（默认 8000），先脱敏再写入 993 COS `agent/tool_spill`，仅将前 2000 字结构化摘要 + `spillFileId` 指针送回模型上下文。

3. **Tool Plane 治理管线、内置工具与 Seam 预留**：
   - 统一封装 `tools/pre-execute`（RBAC 权限校验 → Zod 入参校验 → 980 合规前置拦截 → 预留 `HitlGatePort` 挂点）与 `tools/post-execute`（脱敏 → Spill 截断 → 成功/失败与耗时统计 → 结构化审计日志）。
   - 每个工具执行套 `AbortSignal.any([runSignal, AbortSignal.timeout(tool.timeoutMs)])`，单次超时或业务错误包装为 `{ ok: false, errorCode, message, retryable }` 交回模型自主降级，不直接杀停 Run。
   - 内置 3 个生产工具：`kb_search`（调 976 `KbSearchPort`，`callerSource='agent_tool'`）、`compliance_check`、`compliance_rewrite`（调 980 `ComplianceGuardService`）。
   - 导出抽象端口：`McpToolProvider`、`SandboxExecutorPort`（W2-5a 仅契约零容器）、`HitlGatePort`、`PresetResolverPort`、`SkillCatalogPort`、`MemorySlotPort`、`HandoffBusPort`、`SubagentPort`。

4. **双通道输出管线与异步语义标题**：
   - 模型文本流经 980 `createA2UIMixedStreamParser()` 实时拆分 `text.delta` 与 `a2ui.surface`（坏 JSONL 降级为纯文本摘要不中断流）；
   - `POST_AUDIT_ANNOTATE`（商家端默认）：零阻塞实时写 Redis Stream，模型输出结束后对本轮拼接纯文本调用 980 `ComplianceGuardService.checkFields`（纯内存 DFA 毫秒级），有命中则下发 `compliance.annotate`（精确 `start`/`end` 字符偏移）再发 `done`；
   - `BUFFER_BEFORE_SEND`（私域/无头通道，F-03）：缓冲整条纯文本，结束后先 `checkFields`，命中 `BLOCK` 则自动 `rewriteFields`（内置二次 DFA 复检）；**强制校验 `rewritten.passed === true` 后才输出 `rewritten.rewrittenText`**，若二次复检仍未通过（`passed === false`），严禁放行违禁原文，改为输出固定安全合规兜底文案并落库脱敏审计（守住 `BR-07` 红线）；
   - **异步语义标题**：仅在 `session.titleSource === 'TRUNCATED'` 且首轮 `COMPLETED` 后，后台异步（不阻塞 `done` 帧、失败静默兜底）调 979 低成本快模型提炼 8~16 字业务标题并条件更新（`WHERE title_source = 'TRUNCATED'`，不覆盖用户手动重命名）。

#### 2.3.2 `apps/agent-worker`：独立无状态宿主进程

- 复用 `apps/job-worker` 工程范式：原生 `node:http` 提供 `/healthz`（零外部依赖）、`/readyz`（探活 PG + Redis + `inFlight < MAX_INFLIGHT` + `!draining`）与内网 `POST /internal/runs/dispatch`。
- 收到 `SIGTERM` / `SIGINT` 时：立即将 `draining = true`（`/readyz` 返回 503）→ 等待在途 Run 在 15s 宽限内完成收敛（或超时触发内部 `AbortController` 保留检查点并释放锁与并发槽）→ 关闭 PG / Redis 连接池 → 退出码 0。

#### 2.3.3 `apps/api/src/modules/agent`：控制面、并发协调器与 SSE 网关

- **入口前置校验（F-05）**：`apps/api/src/plugins/auth-guard.ts` 复用已有的 `resolveTenantQuota(identity.tenant.entitlementsSnapshot)`，向 `req.tenantContext.entitlements` 透传 `cloudConcurrencyLimit`（缺失时由 `@lingshu/billing` 套餐目录默认值补齐，无套餐时兜底 `2`）；路由层执行登录态 + `workspace.chat` 权限 → 租户非 `FROZEN_READONLY`/`ARCHIVED` → 会话存在且非 `ARCHIVED`/非软删 + `visibilityScope` 鉴权（`PRIVATE` 仅创建人可写、老板只读审计；`STORE_SHARED` 同店成员与老板可读写；`TENANT_SHARED` 全租户可读写）→ 995 `CreditQueryPort` 快速预检（账户非冻结且净可用积分 `> 0`，不预扣）→ 993 `FileQueryPort.getConfirmedFile` 校验全部 `fileIds` 租户归属与 `CONFIRMED` 状态。
- **SSE 跨实例续流网关（F-06）**：
  - Worker 运行期每次 `XADD` 与 Watchdog 心跳均滑动刷新 Stream `EXPIRE 900`（保证长程任务永不中途过期），仅在写入 `done`/`error` 终态帧后开始 15 分钟保留倒计时；
  - 订阅前（`reply.hijack()` 之前）先查 PG `agent_runs` 校验租户、会话可见性与 `run.status`，并查 `XRANGE key - + COUNT 1`：
    - 若 `oldest.length === 0` 且（`run.status !== 'RUNNING'` **或** 客户端携带了 `Last-Event-ID`），直接返回 `410 AGENT_STREAM_EXPIRED`（杜绝首次不带 `Last-Event-ID` 订阅已过期终态 Run 时陷入无限 `XREAD BLOCK` 死等）；
    - 若携带 `Last-Event-ID`（先做 Stream ID 格式校验）且 `oldest[0][0] > lastEventId`（早期帧已被 `MAXLEN` 裁剪），同样返回 `410 AGENT_STREAM_EXPIRED`；
  - 首次订阅从 `0-0` 读起；循环执行 `XREAD BLOCK 15000 STREAMS key cursor`（使用独立阻塞连接，遵循 `@lingshu/redis` 连接池规范），读到帧即格式化 `SseEvent.format` 写入响应，超时无帧则发送 SSE 注释心跳 `: keepalive\n\n`；读到 `done` 或 `error` 帧优雅关闭连接；
  - 若 `req.raw` 在未收到终态帧前触发 `close`，标记 `clientDisconnected=true` 且不发取消信号。

---

### 2.4 供评审的代码设计（for review check）

本次涉及五大模块的核心契约、Redis Lua 原子并发脚本、Cordis 插件骨架与双通道输出管线，为保持主文清晰可读，完整代码骨架、签名、状态不变量与审查关注点已拆分至同目录代码附录 **[CODE_DESIGN.md](./CODE_DESIGN.md)**，包含：

- **模块 A（`packages/shared`）**：`AgentRunId`、全量 Agent 枚举、扩展 `SseEvent`（`thinking.delta` / `compliance.annotate` / `done.nextRunId`）、`HarnessRunPolicy` 钳制纯函数与 `RedisKeys`（见 [CODE_DESIGN.md §1](./CODE_DESIGN.md#1-packagesshared共享契约与三层参数钳制)）；
- **模块 B（`packages/db`）**：`agent_sessions` / `agent_runs` Drizzle Schema 与 `createTenantScope` 强租户仓储签名（见 [CODE_DESIGN.md §2](./CODE_DESIGN.md#2-packagesdbschema-与强租户仓储)）；
- **模块 C（Redis Lua 并发闭环）**：`LUA_ACQUIRE_OR_ENQUEUE`、`LUA_FINISH_OR_DEQUEUE`、`LUA_ACQUIRE_CONCURRENCY`、`LUA_SWAP_CONCURRENCY` 完整脚本与防竞态证明（见 [CODE_DESIGN.md §3](./CODE_DESIGN.md#3-redis-lua-原子并发与排队合并闭环)）；
- **模块 D（`packages/dsh-plugins`）**：`AgentSessionLauncherPort`、5 层 Cache-Friendly 装配器、`session-pg-cos` 检查点归档、`llm-model-runtime` 桥接、`harness-guard` 四重熔断与双通道输出管线骨架（见 [CODE_DESIGN.md §4](./CODE_DESIGN.md#4-packagesdsh-pluginsdsh-插件与执行内核)）；
- **模块 E（`apps/api` & `apps/agent-worker`）**：SSE 跨实例续流网关（含过期检测与 Abort/Disconnect 分流）及 Worker 优雅停机主循环（见 [CODE_DESIGN.md §5](./CODE_DESIGN.md#5-appsapi-sse-网关与-appsagent-worker-宿主)）。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **GitHub Packages 凭证缺失或传递依赖漏发** | 本地/CI `pnpm install` 失败或误装本地副作用包 | 提供确定性发布脚本 `scripts/publish-dsh-headless.mjs` 一次性校验白名单与传递依赖；CI 复用 `GITHUB_TOKEN`，本地配置只读 `DSH_NPM_TOKEN`；`pnpm check:constraints` 静态拦截 `fs-local`/`shell`/`terminal`/`sandbox-local`/`llm-deepseek` | 发布脚本 dry-run + `pnpm check:constraints` |
| **SSE 阻塞读（`XREAD BLOCK`）耗尽通用 Redis 连接** | 并发 SSE 连接数上来后阻塞 API 其他缓存读写 | `apps/api` SSE 网关为每个在途流按需复用独立只读/阻塞专用 Redis 客户端或连接池，严禁复用 `general` 单例执行 `BLOCK` 命令，连接关闭时立即 `disconnect`/归还 | 真机多并发 SSE + 并行 REST 压测 |
| **流式输出与 `compliance.annotate` 偏移错位** | 前端高亮区间偏移错乱 | 仅对经 `A2UIMixedStreamParser` 产出的纯 `text.delta` 逐段拼接成 `accumulatedPlainText`，以该字符串的 UTF-16 下标作为唯一基准计算 `start`/`end`（与 JS/浏览器 `string.slice(start, end)` 完全一致） | 含多字节中文/Emoji/A2UI 交错的单元测试 |
| **Worker 崩溃或写锁丢失导致归档乱序覆盖** | 新旧 Worker 并发写 COS 覆盖会话历史 | 归档落盘前校验 `sess_active == myRunId`，PG 更新采用条件乐观更新 `WHERE id = $1 AND archive_version = $2` | 并发双写模拟集成测试 |
| **测试数据污染本地共享 PG / Redis / 真实 COS** | 破坏本地开发环境或残留对象存储测试文件 | 所有真机集成测试在 `afterAll`/`finally` 中按测试 `tenantId` 彻底清理 PG 记录、Redis Key/Stream 与真实 COS 测试对象（`deleteObject`） | `AC-11` 后置零残留断言 |

---

## 4. 兼容性考量

- **向后兼容**：本需求为 Wave 2 新增模块；`@lingshu/shared` 仅增量扩展 `SseEventType`（新增 `thinking.delta`、`compliance.annotate`）与 `done` 可选字段，不破坏既有调用方；993 `FileScenePolicyRegistry` 仅新增两个 `SERVER_ONLY` 场景。
- **W2-5b（971）与 W2-6 零返工保障**：`agent_sessions` 已一次性落盘全部谱系字段与可见性字段，`agent_runs` 已一次性落盘 4 维指标与中断时机，`packages/dsh-plugins` 已稳定导出 6 大扩展挂点（`HitlGatePort`、`PresetResolverPort`、`SkillCatalogPort`、`MemorySlotPort`、`HandoffBusPort`、`SubagentPort`），后续直接增量挂载插件与新增表即可。

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：GitHub Packages 精选 DSH 发布与黑名单门禁** | D-01, D-05, F-09, FR-01, BR-05 | 新增 `scripts/publish-dsh-headless.mjs`、`.npmrc`；修改 `scripts/check-constraints.mjs` | 无 | 按 §2.2 精准白名单发布精选 Headless 包至 GitHub Packages；校验传递依赖闭包；L3 门禁拦截 11 个禁装 DSH 包（`AC-01`, `AC-11`） |
| **T2：`@lingshu/shared`、`@lingshu/model-runtime` 与 993 COS 直读扩展** | D-03, F-01, F-04, FR-04, FR-09 | 修改 `packages/shared/src/{ids,enums,errors,realtime,tenant,index}.ts`、新增 `packages/shared/src/agent.ts`；修改 `packages/model-runtime/src/{types,protocols/vercel-driver,protocols/openai-compat-driver}.ts` 及协议单测；修改 `packages/core-domains/src/{file/file-query.port,file/file-scene-policy.registry,infra/storage/storage-provider.port,infra/storage/tencent-cos.adapter}.ts` | 无 | Branded `AgentRunId`、全量枚举、SSE 扩展、Harness 钳制纯函数；979 双协议驱动支持多步 `assistant.toolCalls` / `tool.toolName` 并通过单测；993 注册 `agent/session_archive` & `agent/tool_spill` 并新增真实 COS `getObjectBuffer` 服务端直读 |
| **T3：`@lingshu/db` 表结构、迁移与强租户仓储** | FR-04, BR-01, BR-09 | 新增 `packages/db/src/schema/agent.ts`、`packages/db/migrations/0017_agent_runtime_core.sql`、`packages/db/src/repositories/agent-{session,run}.repo.ts`；修改 `packages/db/src/{schema/index,index}.ts` | T2 | 零物理外键、全中文 COMMENT、FORCE RLS、通过 `pnpm db:migrate` 与 T1/T2 门禁（`AC-11`） |
| **T4：Redis 并发协调器（Lua 脚本 + ZSET + Cancel + 排队去重）** | D-02, F-02, F-06, FR-02, FR-10 | 新增 `packages/dsh-plugins/src/coordination/redis-agent-coordinator.ts` 及真机集成测试 | T2 | Lua 抢锁/排队（含 `idempotencyKey` 原子去重）/收尾 Coalesce（含 `QueuedMessagePayload` 合并与 `draining` 回填）、ZSET 并发信号量与 Cancel 双保险真机通过（`AC-02`, `AC-03`） |
| **T5：`packages/dsh-plugins` 核心插件与上下文/工具管线** | D-04, D-05, F-03, F-07, F-08, FR-03, FR-05~08, FR-11 | 新增 `packages/dsh-plugins/`（4 插件、异步 Zstd 编解码、5 层装配含工具稳定排序与前缀哈希、2 级 Compaction、Tool Plane + 3 内置工具、双通道输出管线含 `BUFFER_BEFORE_SEND` 复检失败兜底、`AgentSessionLauncherPort`、Seam 挂点） | T1, T2, T3, T4 | 5 层前缀（含工具清单）字节不变、Spill/Compaction、异步 Zstd 步骤检查点、4 重熔断、双通道合规兜底、无头唤醒通过单测与真机集成测试（`AC-06` ~ `AC-10`） |
| **T6：`apps/agent-worker` 无状态宿主进程（真实 COS 接入）** | F-02, F-04, FR-01, NFR-01, NFR-02 | 新增 `apps/agent-worker/`（`config/env.ts` 含 `TENCENT_COS_*`、`internal-server.ts`、`worker-app.ts`、`server.ts`） | T5 | `/healthz` `/readyz`、内网派发（含 `alreadyLocked` 接管）、`COALESCE_NEXT` 先落库再发 `done(nextRunId)` 与 `draining` 转派/回填、15s 优雅停机与崩溃锁自愈真机通过（`AC-01`, `AC-05`） |
| **T7：`apps/api` 商家端会话控制面、鉴权透传与 SSE 续流网关** | F-05, F-06, FR-02, FR-09, FR-10 | 修改 `apps/api/src/plugins/auth-guard.ts`（透传 `cloudConcurrencyLimit`）；新增 `apps/api/src/modules/agent/`（路由、服务、SSE 网关、Worker HTTP 客户端）；修改 `apps/api/src/{app,config/env}.ts` | T3, T4, T6 | 套餐并发上限真实生效、商家端 CRUD/归档/软删、真实 COS 历史归档读取、993 `fileIds`、积分预检、跨实例 `Last-Event-ID` 续流、首次订阅过期终态流立返 410、Abort/Disconnect 分流全量通过（`AC-02` ~ `AC-05`） |
| **T8：端到端真机（PG + Redis + 真实 COS）集成回归与全仓门禁验收** | NFR-03, NFR-04, NFR-05 | 新增 `apps/api/test/agent-runtime.pg-redis.integration.test.ts` | T6, T7 | 覆盖 `AC-01` ~ `AC-11` 及评审 4 条异常用例（`COALESCE_NEXT` 零 404、`BUFFER_BEFORE_SEND` 复检 `BLOCK` 拦截、排队幂等去重、首次订阅过期终态流立返 410）、双进程真实 COS 互通、979 多步 Tool Calling 验证、PG/Redis/COS 零残留、`pnpm check:constraints` & `pnpm typecheck` 全绿 |
