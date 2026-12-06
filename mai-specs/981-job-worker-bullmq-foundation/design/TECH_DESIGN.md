# 异步任务引擎底座与守护任务托管（BullMQ Job Worker）技术方案

> Feature：[981](../BRIEF.md) | 有效需求来源：[BRIEF.md](../BRIEF.md) & [context/_INDEX.md](../context/_INDEX.md)（无独立 PRD，已于 2026-12-06 会话确认边界） | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main@9d6f1ba` | 状态：已确认（复评通过）

---

## Stage 0：模块设计拷问与发散简报（前置门禁）

1. **反 ERP 价值质疑**：本 Feature 属于纯后端多进程运行时底座，不给商家暴露任何队列/定时任务概念；全部 9 个商业化与存储守护任务均在后台无人值守自动完成（回收僵尸 Hold、按月发分、月赠结转、预约降级、到期跃迁、超时关单、孤儿清理、账实对账），商家侧零感知、零配置。管理端控制面 API（`/api/v1/admin/jobs/*`）仅服务平台运维观测与 DLQ 兜底介入。
2. **多方案架构发散与选型**：
   - **方案 A（HTTP 回调编排）**：`apps/job-worker` 仅做定时触发器，通过内网 HTTP 调用 `apps/api` 执行 9 个任务。优点是零侵入 Wave 1 代码；缺点是 `apps/api` 与 `apps/job-worker` 存在运行期强耦合（API 重启/拥堵会导致后台任务超时失败）、且与后续 Wave 2+ 进程内直跑的重型任务形成双轨架构分裂。
   - **方案 B（已选定 · 共享域包下沉 + 独立进程直跑）**：将 9 个守护任务依赖的领域 Store/Service/Jobs 与对应基础设施 Adapter（payment/storage）下沉至 `@lingshu/core-domains`，`apps/api` 与 `apps/job-worker` 同级单向依赖该共享包。实现真正的多进程故障物理隔离、无 HTTP 超时瓶颈、全仓库唯一异步任务范式。
3. **极端边界与优雅降级**：
   - **Redis/PG 抖动与启动缺失**：`apps/job-worker` 启动期强制校验 `DATABASE_URL`、`REDIS_URL`（及 `prod` 模式下的 COS/微信支付凭证），缺项 Fail-Fast；运行期 `/readyz` 实时探活 PG + Redis + Worker 状态，异常返回 503 摘除流量/触发告警。
   - **多实例并发重入**：BullMQ Job Scheduler 原生保证集群唯一定时触发；叠加各守护任务既有的 Redis 分布式锁（本次补齐 `storage.orphan-sweep` 系统锁）与数据库行锁（`FOR UPDATE`），即使人工同时点击“立即触发”也不会重复发分或重复关单。
   - **不可恢复错误与防死循环**：显式区分 `AppError.retryable === false`（立即包装 `UnrecoverableError` 直入 DLQ，严禁空耗重试）与 `retryable === true`/未知异常（指数退避重试 3 次后转入 DLQ），并保留完整 `traceId`/`tenantId`/`idempotencyKey`/堆栈供一键安全重放。
   - **停机保护**：收到 `SIGTERM`/`SIGINT` 时先暂停拉取新任务，等待在途任务与事务 Commit 完成后再关闭 Queue/Redis/PG（25 秒宽限期）。
4. **权限包与复用核查**：
   - 权限包：在 `packages/shared/src/permissions.ts` 新增 `admin.jobs.read` 与 `admin.jobs.manage`（仅授予 `platform_admin`，严禁商家侧访问）；
   - 复用资产：`packages/redis` 既有 `createRedisClient({ purpose: 'bullmq' })` 与 `createRedisLock`、`packages/db` 的 `createDbPool`/`withTenantTransaction`、`packages/billing` 状态机与算价纯函数、`packages/shared` 的 `AppError`/`ApiResult`/`PagedResult`/`IdFactory`/`createLogger`。
   - 新增第三方依赖：仅在 `packages/redis` 新增 `bullmq`（需确认后安装）。
5. **可观测性细节**：所有任务强制携带 `JobEnvelope`（`traceId` / `tenantId` / `idempotencyKey` / `triggerSource`），Worker 入口自动派生 `logger.child(...)` 记录入队、开始、完成耗时（`durationMs`）、重试与 DLQ 搬运结构化日志；队列与 DLQ 详情接口严格脱敏（不回传密钥、Token 或敏感原文）。

---

## 需求依据与验收

- **来源**：[BRIEF.md](../BRIEF.md)、[context/_INDEX.md](../context/_INDEX.md) 及 [phase1-sdd-roadmap.md](../../../docs/planning/phase1-sdd-roadmap.md)（`W2-1`）。
- **核心目标**：建立独立运行的 BullMQ 异步任务进程 `apps/job-worker`，沉淀跨应用复用的队列契约与基础设施，完成 Wave 1 全部 9 个守护任务的进程隔离与周期托管，并落位管理端「任务与队列」后端控制面 API。
- **不做范围**：
  - 不开发管理端 `/jobs` 前端页面（留待 Wave 3 `008`）；
  - 不新增 PostgreSQL 任务持久化表（以 Redis BullMQ 为任务运行态与 DLQ 权威存储，零新增表迁移）；
  - 不在本 Feature 中编写 Wave 2+/Wave 4 业务异步任务（如知识库向量化、AI 简报、GEO 探针），仅预留 `async_workload` 队列与标准注册规范。

### 验收条件（AC）

| AC 编号 | 验收维度 | 可判定验收标准 |
|---|---|---|
| **AC-01** | 共享队列契约与适配器 | `packages/shared` 导出 `JobQueuePort`、`JobControlPort`、`JobEnvelopeSchema`、队列与任务常量；`packages/redis` 实现 BullMQ Producer/Worker/Scheduler/DLQ 适配器，所有 Redis Key 归属 `ls:bullmq` 前缀，队列名与 `jobId` 均不含冒号 `:`。 |
| **AC-02** | 强制元数据与幂等 | 通过 `JobQueuePort` 入队强制校验 `traceId`、`tenantId`（系统任务为 `'SYSTEM'`）、`idempotencyKey`；相同 `idempotencyKey` 在活跃/等待态重复入队不会产生重复执行任务。 |
| **AC-03** | 共享域包下沉与零互引 | 新建 `@lingshu/core-domains` 承载 995/984/994/993 守护任务所需领域逻辑及 payment/storage Adapter；`apps/api` 与 `apps/job-worker` 零直接互引；Wave 1 全部现有单测与 PG+Redis 集成测试 100% 回归通过。 |
| **AC-04** | `apps/job-worker` 生产骨架 | `apps/job-worker` 独立启动并自动注册 9 个守护任务的东八区（`Asia/Shanghai`）Cron 计划；提供 `GET /healthz`（200）与 `GET /readyz`（PG+Redis+Worker 均正常 200，任一异常 503）；收到 `SIGTERM`/`SIGINT` 等待在途任务完成后优雅退出。 |
| **AC-05** | 9 个守护任务托管与旧入口彻底清理 | 995（3 项）+ 984（4 项）+ 994（1 项）+ 993（1 项，补齐系统锁）全部在 `apps/job-worker` 真实 PG+Redis 环境下可按调度/手动入队成功执行；`apps/api` 彻底移除全部 `setInterval` 轮询、废弃 `*_SWEEP_INTERVAL_MS` 环境变量、守护任务实例化以及旧同步触发端点（`/api/v1/admin/credits/jobs/:jobName/run`、`/api/v1/admin/subscriptions/jobs/run`）；`apps/web-admin` 同步删除对应的两个旧手动触发入口（保留单租户 `reconcileAccount` 实时校准）。 |
| **AC-06** | 重试与 DLQ 闭环 | `retryable: true` / 未知错误按指数退避重试至上限后自动转入对应 `*_dlq` 队列；`retryable: false` 的 `AppError` 立即中止重试直入 `*_dlq`；DLQ 任务保留完整原始 Envelope、失败原因与堆栈，支持单条/批量重放回原业务队列并清理。 |
| **AC-07** | 管理端控制面 API | `apps/api` 暴露 `/api/v1/admin/jobs/*` 全套端点（队列总览、暂停/恢复、定时计划列表/立即异步触发、任务分页与详情、失败重试、DLQ 分页/单条重放/批量重放/删除），受 `admin.jobs.read` / `admin.jobs.manage` RBAC 强拦截，商家 Token 访问返回 403。 |
| **AC-08** | 工程门禁全绿 | `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿，且真实 PostgreSQL + Redis 集成测试全部通过。 |

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **多进程故障隔离**：`apps/api`（控制面与 BFF）与 `apps/job-worker`（后台调度与批处理）独立构建、独立进程运行、独立扩缩容；共享域逻辑下沉 `@lingshu/core-domains`，严格单向依赖。
- **最小充分下沉（MVP 减法）**：仅将 9 个守护任务实际依赖的 Store/Service/Jobs 与 payment/storage Adapter 下沉到 `@lingshu/core-domains`；强耦合 `catalog-pricing`/`store`/`team` 的 HTTP 编排服务（如订阅下单、商业退款、视图聚合）保留在 `apps/api/src/modules/subscription/`，避免无谓扩大改动面。
- **零历史兼容**：彻底删除 `apps/api/src/server.ts` 中的 `setInterval` 轮询、`env.ts` 中废弃的 `*_SWEEP_INTERVAL_MS` 配置项、`apps/api` 内所有守护任务实例装配，以及 Wave 1 遗留的两组同步触发守护任务端点与管理端旧入口（`/api/v1/admin/credits/jobs/:jobName/run` + `AdminCreditCalibrationDrawer`、`/api/v1/admin/subscriptions/jobs/run` + `AdminLifecycleJobsModal`），全部统一收口至 `/api/v1/admin/jobs/*` 控制面。仅保留租户详情页的单租户实时账务校准 `POST /api/v1/admin/credits/accounts/:tenantId/reconcile`（属单租户即时业务动作，非全局守护任务）。

### 1.2 整体架构

```mermaid
flowchart LR
  subgraph Apps["应用进程层（严禁 apps/* 互引）"]
    API["apps/api<br/>HTTP 路由 + /api/v1/admin/jobs/* 控制面"]
    WORKER["apps/job-worker<br/>BullMQ Worker 进程 + /healthz /readyz"]
  end

  subgraph Domains["共享领域层（新增）"]
    CD["@lingshu/core-domains<br/>credit / order / file / subscription(jobs+store) / infra(payment,storage)"]
  end

  subgraph Infra["共享底座层（已有增强）"]
    REDIS["@lingshu/redis<br/>Redis Client / Lock / BullMQ Registry & WorkerHost"]
    DB["@lingshu/db<br/>Drizzle Pool + TenantTx"]
    BILL["@lingshu/billing<br/>纯函数计价与状态机"]
    SHARED["@lingshu/shared<br/>JobQueuePort / JobControlPort / Permissions / Errors"]
  end

  PG[("PostgreSQL 16")]
  RD[("Redis 7<br/>ls:bullmq:*")]

  API --> CD
  API --> REDIS
  WORKER --> CD
  WORKER --> REDIS

  CD --> DB
  CD --> REDIS
  CD --> BILL
  CD --> SHARED
  REDIS --> SHARED

  DB --> PG
  REDIS --> RD
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：共享域包粒度** | 新建单一 `@lingshu/core-domains` 包并通过 `package.json` 子路径导出（`/credit`、`/order`、`/file`、`/subscription`、`/infra/payment`、`/infra/storage`），保持 Monorepo 克制且模块边界清晰 | 备选：拆 5 个独立 `packages/*`（增加 tsconfig/build/版本联动成本）；或塞进 `packages/billing`（污染纯函数计费包） | 待评审确认 | [§2.3.1](#231-共享领域包-lingshucore-domains) |
| **D2：队列拓扑与 DLQ 形态** | 2 个业务物理队列（`system_maintenance`、`async_workload`）各自配对 1 个死信物理队列（`system_maintenance_dlq`、`async_workload_dlq`），队列名禁用 `:`，Prefix 统一 `ls:bullmq` | 备选：共用单队列（重任务会阻塞 1 分钟级超时关单）；或仅靠 BullMQ `failed` 集合当 DLQ（无法按原队列独立保留、重试与清理，且与自动重试态混杂） | 待评审确认 | [§2.1.1](#211-数据结构设计) |
| **D3：控制面读写真源** | `apps/api` 直接通过 `@lingshu/redis` 的 `JobControlPort` 读写 Redis BullMQ 元数据，不引入 `api → job-worker` RPC，也不新增 PG 任务表 | 备选：新建 PG `job_runs` 表双写（增加迁移与同步一致性负担，MVP 不必要；若未来需 90 天以上审计归档，再由 Worker 异步落库） | 待评审确认 | [§2.1.3](#213-接口设计) |
| **D4：探针服务选型** | `apps/job-worker` 使用 Node 24 原生 `node:http` 提供 `/healthz` 与 `/readyz`，不引入 Fastify，进程极轻 | 备选：引入 Fastify（对仅 2 个探针路由属于过度依赖） | 待评审确认 | [§2.3.3](#233-独立任务进程-appsjob-worker) |
| **D5：新增依赖 `bullmq`** | 仅在 `packages/redis` 安装 `bullmq`（^5.x），对外通过 `JobQueuePort` / `JobControlPort` / `WorkerHost` 隔离 | 备选：手写 Redis Stream 消费者组（重复造轮子，缺少 Cron Scheduler、延迟队列、Stalled 检测与退避重试） | **用户已确认批准（2026-12-06）** | [§2.3.2](#232-任务队列契约与-bullmq-适配器) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本次**不新增 PostgreSQL 表或迁移 SQL**，任务运行态与死信数据统一存储在 Redis（前缀 `ls:bullmq`）。

1. **物理队列与命名约定**（BullMQ 禁止队列名与 `jobId` 含冒号 `:`）：
   - 业务队列：
     - `system_maintenance`：平台周期守护任务（9 个 Wave 1 任务），并发 `2`，单任务锁定超时 `120_000ms`；
     - `async_workload`：租户级异步重负载（供 Wave 2+ 扩展），并发 `4`，单任务锁定超时 `300_000ms`。
   - 死信队列（无 Worker 消费，仅供控制面查询、重放与清理）：
     - `system_maintenance_dlq`
     - `async_workload_dlq`
   - 历史保留策略（防 Redis 内存无限膨胀）：业务队列默认 `removeOnComplete: { count: 500, age: 86_400 }`、`removeOnFail: { count: 500, age: 604_800 }`；DLQ 默认 `removeOnComplete: false`、最多保留 `2_000` 条（超出需运维清理）。

2. **统一任务信封 `JobEnvelope<TPayload>`**（定义在 `packages/shared/src/jobs.ts`）：
   - `traceId: TraceId`：全链路追踪 ID（必填）
   - `tenantId: TenantId | 'SYSTEM'`：租户归属（系统跨租户守护任务固定 `'SYSTEM'`，租户任务必填 `TenantId`）
   - `idempotencyKey: string`：业务幂等键（1~128 字符）；映射 BullMQ `jobId` 时由 `sanitizeBullMqJobId` 转换（超过 96 字符或含冒号/非法字符时采用 `safePrefix(48) + '_' + sha256(rawKey).slice(0, 16)` 防截断碰撞）。因历史保留窗口内 BullMQ 会静默忽略同 `jobId` 的再次入队，手动触发（`manual_${jobName}_${IdFactory.trace()}`）与 DLQ 重放（`replay_${dlqJobId}_${IdFactory.trace()}`）均强制生成唯一 `idempotencyKey`；业务级幂等则由调用方显式控制。
   - `triggerSource: 'schedule' | 'manual' | 'event' | 'dlq_replay'`
   - `triggeredBy?: string`：手动触发/重放时的管理员 `userId`
   - `enqueuedAt: string`（ISO 8601）
   - `payload: TPayload`：任务业务入参（守护任务支持可选 `{ batchSize?: number; tenantId?: TenantId }`）

3. **死信信封 `DlqJobPayload`**：
   - `sourceQueue: JobQueueName`
   - `sourceJobName: string`
   - `sourceJobId: string`
   - `originalEnvelope: JobEnvelope<unknown>`
   - `errorCode?: ErrorCode`
   - `failedReason: string`
   - `stacktrace: string[]`（最多保留前 10 帧，且经脱敏过滤）
   - `retryable: boolean`
   - `attemptsMade: number`
   - `failedAt: string`

#### 2.1.2 数据流设计

```mermaid
sequenceDiagram
  autonumber
  participant Caller as 调度器 / Admin API / 业务服务
  participant Q as BullMQ 业务队列<br/>(system_maintenance / async_workload)
  participant W as apps/job-worker<br/>WorkerHost
  participant Domain as @lingshu/core-domains<br/>(PG + Redis Lock)
  participant DLQ as 对应死信队列<br/>(*_dlq)

  Caller->>Q: enqueue(jobName, JobEnvelope, opts)
  Q->>W: 拉取任务（校验 JobEnvelope + 派生子 Logger）
  W->>Domain: 执行业务逻辑（带 traceId / tenantId / lock）
  alt 执行成功
    Domain-->>W: 返回结构化结果摘要
    W-->>Q: 标记 completed + 记录 durationMs 日志
  else AppError(retryable=false)
    Domain-->>W: 抛出不可恢复业务异常
    W->>DLQ: 立即写入 DlqJobPayload
    W-->>Q: 抛 UnrecoverableError 终止重试
  else retryable=true 或未知系统异常
    Domain-->>W: 抛出可重试异常
    alt 未达最大重试次数（attempts < 3）
      W-->>Q: 指数退避（2s -> 4s -> 8s）重新调度
    else 重试耗尽
      W->>DLQ: 自动写入 DlqJobPayload + error 级告警日志
      W-->>Q: 标记最终 failed
    end
  end
```

#### 2.1.3 接口设计

**A. 管理端「任务与队列」控制面 API（挂载在 `apps/api` `/api/v1/admin/jobs/*`）**

所有接口均走管理端认证守卫（`platform_admin` 专属），统一返回 `ApiResult` / `PagedResult`：

| Method & Path | 权限位 | 用途 | 关键入参 / 出参 |
|---|---|---|---|
| `GET /api/v1/admin/jobs/queues` | `admin.jobs.read` | 查询所有队列实时总览 | 出参：`QueueOverviewDto[]`（`queueName`、`dlqQueueName`、`description`、`paused`、`counts: { waiting, active, delayed, completed, failed, dlq }`、`workerCount: number \| null`，托管 Redis 禁 `CLIENT LIST` 时优雅降级为 `null`） |
| `POST /api/v1/admin/jobs/queues/:queueName/pause` | `admin.jobs.manage` | 暂停指定业务队列消费 | 出参：`{ queueName, paused: true }` |
| `POST /api/v1/admin/jobs/queues/:queueName/resume` | `admin.jobs.manage` | 恢复指定业务队列消费 | 出参：`{ queueName, paused: false }` |
| `GET /api/v1/admin/jobs/schedulers` | `admin.jobs.read` | 查询所有已注册的周期定时计划 | 出参：`JobSchedulerDto[]`（`schedulerId`、`jobName`、`queueName`、`description`、`pattern`、`tz`、`nextRunAt`、`iterationCount`） |
| `POST /api/v1/admin/jobs/schedulers/:jobName/trigger` | `admin.jobs.manage` | 立即异步触发一次周期任务 | Body（可选）：`{ batchSize?: number; tenantId?: string }`；出参：`{ jobId, queueName, jobName, traceId }` |
| `GET /api/v1/admin/jobs/queues/:queueName/jobs` | `admin.jobs.read` | 分页查询指定队列任务列表 | Query：`state=waiting\|active\|delayed\|completed\|failed`（默认 `failed`）、`page`、`pageSize`（最大 50）；出参：`PagedResult<JobSummaryDto>` |
| `GET /api/v1/admin/jobs/queues/:queueName/jobs/:jobId` | `admin.jobs.read` | 查看单条任务完整详情 | 出参：`JobDetailDto`（含 `envelope`、`returnvalue`、`failedReason`、`stacktrace`、`attemptsMade`、`timestamp`、`processedOn`、`finishedOn`） |
| `POST /api/v1/admin/jobs/queues/:queueName/jobs/:jobId/retry` | `admin.jobs.manage` | 重试单条处于 `failed` 态的任务 | 出参：`{ queueName, jobId, retried: true }` |
| `GET /api/v1/admin/jobs/dlq` | `admin.jobs.read` | 分页查询死信队列任务 | Query：`sourceQueue?`、`page`、`pageSize`；出参：`PagedResult<DlqJobDto>` |
| `POST /api/v1/admin/jobs/dlq/:dlqQueueName/:jobId/replay` | `admin.jobs.manage` | 单条 DLQ 任务重新投递回原业务队列并移出 DLQ | 出参：`{ dlqJobId, replayedJobId, targetQueue, traceId }` |
| `POST /api/v1/admin/jobs/dlq/:dlqQueueName/replay-batch` | `admin.jobs.manage` | 批量重放 DLQ 任务（单次上限 50 条） | Body：`{ jobIds: string[] }`；出参：`{ total, succeeded, failed, items }` |
| `DELETE /api/v1/admin/jobs/dlq/:dlqQueueName/:jobId` | `admin.jobs.manage` | 人工确认后删除单条死信记录 | 出参：`{ dlqQueueName, jobId, deleted: true }` |

> **路径白名单与 DLQ 查询态约束**：所有控制面路由对 `:queueName`（仅限 `JOB_QUEUES`）、`:dlqQueueName`（仅限 `JOB_DLQ_QUEUES`）及 `:jobName`（仅限 `MAINTENANCE_JOB_NAMES`）强制执行 Zod 枚举白名单校验，非法值直接返回 `404 JOB_QUEUE_NOT_FOUND` / `JOB_SCHEDULER_NOT_FOUND`，严禁在 Redis 凭空创建未登记队列。因 DLQ 队列无 Worker 消费，任务固定停留在 `waiting` 态，`listDlqJobs` 统一通过 `dlqQueue.getWaiting()` 与 `getWaitingCount()` 分页读取。

**B. `apps/job-worker` 健康探针端点**

- `GET /healthz`：进程存活即返回 `200 { status: "ok", service: "job-worker", uptimeSeconds }`；
- `GET /readyz`：并行检测 `pgPool.ping()`、`redisGeneral.ping()`、`queueRegistry.ping()`（独立非阻塞连接，**绝不复用 Worker 阻塞连接**）及所有注册 Worker 均处于运行态且未进入停机流程；全部正常返回 `200`，任一异常返回 `503`（含脱敏的 `checks` 明细）。

**C. 9 个周期守护任务注册清单（均使用 `tz: 'Asia/Shanghai'`）**

| 任务名（`MAINTENANCE_JOB_NAMES`） | 来源 | 默认 Cron | 锁与幂等机制 | 职责说明 |
|---|---|---|---|---|
| `order.timeout-sweep` | 994 | `*/1 * * * *` | 系统锁 `order:timeout_sweep` + 渠道查单补单 | 超时未支付订单自动关单 |
| `credit.hold-expiry` | 995 | `*/2 * * * *` | **本次补齐**系统锁 `credit:job:hold_expiry` + 租户行锁 `FOR UPDATE` | 回收超时僵尸 HELD 冻结单 |
| `subscription.monthly-grant` | 984 | `*/10 * * * *` | 系统锁 `subscription:job:monthly_grant` + 幂等键 | 按月/提前续费到期发分 |
| `subscription.downgrade-switch` | 984 | `*/10 * * * *` | 系统锁 `subscription:job:downgrade_switch` + 行锁 | 预约降级到期无损切换与快照同步 |
| `subscription.lifecycle-expiry` | 984 | `*/15 * * * *` | 系统锁 `subscription:job:lifecycle_expiry` + 行锁 | 到期进宽限期/冻结/归档跃迁 |
| `subscription.credit-carryover` | 982 | `0 * * * *` | 系统锁 `subscription:job:credit_carryover` + 唯一键 | 月赠 50% 单周期结转 |
| `credit.bucket-expiry` | 995 | `*/30 * * * *` | **本次补齐**系统锁 `credit:job:bucket_expiry` + 租户行锁 `FOR UPDATE` | 到期 ACTIVE 积分桶核销 |
| `storage.orphan-sweep` | 993 | `15 * * * *` | **本次补齐**系统锁 `storage:orphan_sweep` | 过期未确认孤儿对象与已删 COS 清理 |
| `credit.reconciliation` | 995 | `0 3 * * *` | **本次补齐**系统锁 `credit:job:reconciliation` + 租户行锁 `FOR UPDATE` | 每日账实三项恒等式对账与自愈 |

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `JOB_WORKER_HEALTH_HOST` / `JOB_WORKER_HEALTH_PORT` | `apps/job-worker/src/config/env.ts` 探针监听地址 | `0.0.0.0` / `3100` | Worker 启动时 |
| `JOB_SCHEDULERS_ENABLED` | `apps/job-worker` 是否自动注册 9 个 Cron 定时计划（集成测试可设 `false` 手动触发） | `true` | Worker 启动时 |
| `JOB_MAINTENANCE_CONCURRENCY` | `system_maintenance` 队列单实例并发度 | `2`（范围 `1..16`） | Worker 启动时 |
| `JOB_SHUTDOWN_GRACE_MS` | `apps/job-worker` 优雅停机最大宽限期 | `25000`（ms） | 停机信号触发时 |
| **删除** `ORDER_TIMEOUT_SWEEP_INTERVAL_MS`、`STORAGE_ORPHAN_SWEEP_INTERVAL_MS`、`SUBSCRIPTION_LIFECYCLE_SWEEP_INTERVAL_MS`、`CREDIT_SWEEP_INTERVAL_MS` | 原 `apps/api/src/config/env.ts` 废弃轮询开关 | 彻底移除（零历史兼容） | API 启动时 |

> `apps/job-worker` 复用与 `apps/api` 同名的 `DATABASE_URL`、`REDIS_URL`、`LOG_LEVEL`、`TENCENT_COS_*`、`WECHAT_PAY_*`、`CREDIT_*` 环境变量及相同的 `prod` 模式 Fail-Fast 校验规则。

### 2.3 分模块详细设计

#### 2.3.1 共享领域包 `@lingshu/core-domains`

- **定位**：承载被 `apps/api` 与 `apps/job-worker` 共同复用的业务域非 HTTP 实现与基础设施 Adapter，严格禁止包含 Fastify 路由、Cookie/Session 或 HTTP 中间件。
- **子路径导出与归属**：
  - `@lingshu/core-domains/infra/payment`：迁入原 `apps/api/src/infra/payment/*`（`PaymentChannelPort`、`PaymentChannelRegistry`、`WechatPayAdapter`、`ZeroAmountAdapter`）；
  - `@lingshu/core-domains/infra/storage`：迁入原 `apps/api/src/infra/storage/*`（`StorageProviderPort`、`StorageProviderRegistry`、`TencentCosAdapter`）；
  - `@lingshu/core-domains/credit`：迁入原 `apps/api/src/modules/credit/` 全部非路由文件（`domain/`、`credit.store.ts`、`credit.service.ts`、`credit-*.service.ts`、`credit-query.port.ts`、`credit-maintenance.jobs.ts`）；
  - `@lingshu/core-domains/file`：迁入原 `apps/api/src/modules/file/` 全部非路由文件（`file.store.ts`、`file.service.ts`、`file-query.port.ts`、`file-scene-policy.registry.ts`、`storage-orphan-sweep.job.ts`——本次为其注入 `DistributedLockPort` 补齐系统锁 `storage:orphan_sweep`）；
  - `@lingshu/core-domains/order`：迁入原 `apps/api/src/modules/order/` 全部非路由文件（`domain/`、`order.store.ts`、`order.service.ts`、`refund.service.ts`、`order-settlement.ts`、`order-throttle.ts`、`order-fulfillment.registry.ts`、`order-query.port.ts`、`order-timeout-sweep.job.ts`）；
  - `@lingshu/core-domains/subscription`：仅下沉 `domain/`、`subscription.store.ts`、`subscription-lifecycle.jobs.ts`、精简版 `syncTenantEntitlementsInTx` 与 `TenantEntitlementPort`（`createPgTenantEntitlementPort(db)`）；`apps/api/src/modules/subscription/` 保留 `entitlement-sync.service.ts`（组合视图查询，内部复用 `syncTenantEntitlementsInTx`）、`subscription-order.service.ts`、`subscription-manual.service.ts`、`subscription-fulfillment.service.ts`、`subscription-refund.service.ts` 与两份 `*.routes.ts`。
- **回迁验证**：`apps/api` 中原单测与真库集成测试改为从 `@lingshu/core-domains/*` 引用对应符号，确保零逻辑漂移。

#### 2.3.2 任务队列契约与 BullMQ 适配器（`@lingshu/shared` + `@lingshu/redis`）

- `@lingshu/shared/src/jobs.ts`：定义 `JOB_QUEUES`、`JOB_DLQ_MAP`、`MAINTENANCE_JOB_NAMES`、`JobEnvelopeSchema`、`JobQueuePort`、`JobControlPort`、控制面全部 DTO 与常量元数据表 `MAINTENANCE_JOB_DEFINITIONS`。
- `@lingshu/shared/src/permissions.ts`：新增 `'admin.jobs.read'`、`'admin.jobs.manage'` 并授予 `platform_admin`。
- `@lingshu/shared/src/errors.ts`：新增 `JOB_QUEUE_NOT_FOUND`、`JOB_NOT_FOUND`、`JOB_SCHEDULER_NOT_FOUND`、`JOB_DLQ_REPLAY_FAILED`。
- `@lingshu/redis/src/bullmq/`：
  - `queue-registry.ts`：封装 `Queue` 池与 `JobQueuePort` + `JobControlPort` 实现（含安全 `jobId` 编码、DLQ 重放事务性保障——先投递目标队列成功再删除 DLQ 记录，防止重放丢失）；
  - `worker-host.ts`：封装标准化 `Worker` 启动器、信封校验、子 Logger 绑定、耗时记录、`AppError.retryable` 分流与 DLQ 搬运、并发与优雅停机；
  - `bullmq.redis.integration.test.ts`：真实 Redis 集成测试（验证幂等入队、`retryable=false` 直入 DLQ、`retryable=true` 指数退避后入 DLQ、DLQ 重放、队列暂停/恢复、Scheduler 注册）。

#### 2.3.3 独立任务进程 `apps/job-worker`

- **Composition Root（`src/worker-app.ts`）**：
  1. 校验 `env`（Fail-Fast），初始化 `createDbPool`、1 个 `general` Redis 连接（分布式锁/积分缓存），并向 `createBullMqQueueRegistry` 与 `createBullMqWorkerHost` 传入 `redisUrl`——由工厂确保 `Queue` 组共用 1 个非阻塞 `bullmq` 连接、**每个 `Worker` 各自独占 1 个独立的 `bullmq` 连接**（彻底规避阻塞命令卡死 `/readyz` 或入队）；
  2. 从 `@lingshu/core-domains` 装配 4 组守护任务实例（Credit 3 + Subscription 4 + Order 1 + Storage 1，全部统一带系统级非阻塞锁）；
  3. 注册 `system_maintenance` 处理器映射表与 `async_workload` 占位可扩展路由；
  4. 当 `JOB_SCHEDULERS_ENABLED=true` 时，幂等 `upsertJobScheduler` 注册全部 9 个 Cron 计划；
  5. 启动 `health-server.ts`（`/healthz`、`/readyz`）并绑定 `SIGTERM`/`SIGINT` 优雅停机流程。

#### 2.3.4 管理端控制面模块 `apps/api/src/modules/job-control/` 与旧入口清理

- `apps/api/src/app.ts` 装配 `createBullMqQueueRegistry`（复用 `purpose: 'bullmq'` Redis 连接，随 `app.close()` 优雅关闭），并**彻底移除** 4 组守护任务（`creditJobs` / `lifecycleJobs` / `timeoutSweepJob` / `orphanSweepJob`）在 `apps/api` 中的实例化；
- 新增 `apps/api/src/modules/job-control/admin-job.routes.ts` 注册 §2.1.3 全部 12 个 `/api/v1/admin/jobs/*` 端点；
- `apps/api/src/modules/credit/admin-credit.routes.ts` 删除 `POST /credits/jobs/:jobName/run`（保留单租户 `POST /credits/accounts/:tenantId/reconcile`）；`apps/api/src/modules/subscription/admin-subscription.routes.ts` 删除 `POST /subscriptions/jobs/run`；
- `apps/api/src/server.ts` 删除 3 组 `setInterval` 定时器与清理逻辑，`apps/api/src/config/env.ts` 移除 4 个废弃 `*_SWEEP_INTERVAL_MS` 配置项；
- `apps/web-admin` 同步删除 `AdminLifecycleJobsModal.tsx`（及 `AdminBillingPage.tsx` 触发按钮、`billing-api.ts#runLifecycleJob`）与 `AdminCreditCalibrationDrawer.tsx`（及 `TenantsPage.tsx` 触发按钮与引用、`credit-api.ts#runMaintenanceJob`），并更新 `AdminCredits.test.tsx`。
- 既有集成测试 `apps/api/src/modules/kyb/kyb.pg-redis.integration.test.ts` 与 `apps/api/src/modules/subscription/subscription.pg-redis.integration.test.ts` 中对守护任务的直接调用改为在测试内部直接实例化 `@lingshu/core-domains` 对应 Job 工厂，零污染 `apps/api/src/app.ts`。

### 2.4 供评审的代码设计（for review check）

本次涉及跨包核心架构拆分、BullMQ 抽象契约与 DLQ/优雅停机关键正确性分支，详细代码骨架与审查关注点已独立沉淀至同目录附录：

- 详见 **[CODE_DESIGN.md](CODE_DESIGN.md)**，包含以下 4 个评审切片：
  1. `@lingshu/shared/src/jobs.ts`：`JobEnvelopeSchema`、`JobQueuePort`、`JobControlPort` 与 9 项守护任务元数据表；
  2. `@lingshu/redis/src/bullmq/worker-host.ts`：异常分级（`retryable: false` → `UnrecoverableError` + 即时入 DLQ；重试耗尽入 DLQ）与安全 `jobId` 编码；
  3. `@lingshu/core-domains`：子路径边界、补齐 `storage.orphan-sweep` 分布式锁、`subscription` 窄下沉边界；
  4. `apps/job-worker/src/worker-app.ts`：Composition Root、`/readyz` 探活与优雅停机顺序。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **领域代码迁移引发 Wave 1 回归**（路径/导出遗漏或循环依赖） | `apps/api` 编译失败或现有商业化集成测试失败 | 先建 `@lingshu/core-domains` 并逐域迁移 + 保留原测试全量运行；`subscription` 仅下沉无循环依赖的最小子集 | 全量 `pnpm build && pnpm typecheck && pnpm test` + PG/Redis 集成测试 |
| **BullMQ 队列名或 `jobId` 含冒号 `:`** | BullMQ 抛异常导致入队或调度失败 | 队列名严格下划线风格；`sanitizeJobId` 统一转换并单测覆盖含冒号 `idempotencyKey` | `@lingshu/redis` 单测与真 Redis 集成测试 |
| **定时调度与人工立即触发并发执行同一任务** | 重复扫描同一批租户/订单造成锁竞争或重复处理 | 全部 9 个守护任务均具备分布式锁或行锁幂等（本次补齐 `storage.orphan-sweep` 系统锁），冲突时安全返回 `skipped` | 并发双触发真库集成测试 |
| **DLQ 重放失败导致死信丢失** | 运维重放异常时原始现场丢失无法追查 | 严格先向目标队列 `add` 成功，再从 DLQ `remove`；若移除失败记录 `warn` 日志并依赖幂等键防重 | `bullmq.redis.integration.test.ts` 重放用例 |
| **优雅停机中途强杀** | 正在执行的算账/发分事务中断留下僵尸锁 | 停机严格按 `markingShuttingDown -> worker.close()（等待在途） -> queueRegistry.close() -> redis.close() -> pgPool.close()` 顺序执行，宽限期 25s | Worker 停机集成测试 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| `apps/web-admin` 现有积分/计费页 | **有变更（首期零历史兼容，已确认全仓清理）**：删除两处旧手动触发守护任务入口及对应同步后端端点 | 移除 `AdminLifecycleJobsModal` 与 `AdminCreditCalibrationDrawer`，所有周期守护任务统一收口至 `/api/v1/admin/jobs/*` 控制面（保留单租户 `reconcileAccount`） | 本 Feature 同步修改 `apps/web-admin` 与 `apps/api`，一步到位无过渡债 |
| `apps/api` 运维部署配置 | **有变更（首期零历史兼容）**：移除 `*_SWEEP_INTERVAL_MS` 环境变量与 `server.ts` 轮询 | 定时守护任务全面由独立进程 `apps/job-worker` 托管 | 部署时需同步拉起 `apps/job-worker` 进程并配置 `DATABASE_URL` / `REDIS_URL` |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享任务契约、权限与错误码** | `@lingshu/shared`（D2） | 新增 `packages/shared/src/jobs.ts`；修改 `packages/shared/src/index.ts`、`permissions.ts`、`errors.ts` | 无 | 导出 `JobQueuePort`、`JobControlPort`、`JobEnvelopeSchema`、`MAINTENANCE_JOB_DEFINITIONS`、`admin.jobs.read/manage`；`pnpm --filter @lingshu/shared build && test` 通过 |
| **T2：BullMQ 适配器与 DLQ 引擎** | `@lingshu/redis`（D2/D5） | 修改 `packages/redis/package.json`（新增 `bullmq`）、`src/index.ts`；新增 `packages/redis/src/bullmq/{queue-registry,worker-host,types}.ts` 与 `bullmq.redis.integration.test.ts` | T1 | 真 Redis 集成测试覆盖：幂等入队、延迟入队、Scheduler 注册、`retryable=false` 直入 DLQ、重试耗尽入 DLQ、DLQ 单条/批量重放、队列启停 |
| **T3：共享领域包 `@lingshu/core-domains` 下沉** | `@lingshu/core-domains`、`apps/api`（D1） | 新增 `packages/core-domains/**`（迁入 payment/storage Adapter 与 credit/file/order/subscription 守护域逻辑，补齐 `storage.orphan-sweep` 系统锁）；修改 `apps/api/package.json` 及 `apps/api/src/**` 导入路径 | T1 | `apps/api` 零重复领域实现、零 `apps/*` 互引；Wave 1 全部单测与真库集成测试 100% 绿灯回归 |
| **T4：新建 `apps/job-worker` 生产骨架** | `apps/job-worker`（D4） | 新增 `apps/job-worker/{package.json,tsconfig.json}`、`src/config/env.ts`、`src/health-server.ts`、`src/worker-app.ts`、`src/server.ts`、`src/worker-app.pg-redis.integration.test.ts` | T2、T3 | 独立启动注册 9 个东八区 Cron 计划；`/healthz` `/readyz` 探活正确（**含 Worker 消费中并发请求 `/readyz` 不阻塞超时用例**）；优雅停机通过；真 PG+Redis 集成测试验证 9 个守护任务通过 BullMQ 端到端执行 |
| **T5：管理端控制面 API 与前后端旧入口彻底清理** | `apps/api`、`apps/web-admin`（D3） | 新增 `apps/api/src/modules/job-control/admin-job.routes.ts` 与 `admin-job.pg-redis.integration.test.ts`；修改 `apps/api/src/app.ts`（移除 4 组守护任务装配）、`server.ts`（删除全部 `setInterval`）、`config/env.ts`（删除废弃轮询配置）、`admin-credit.routes.ts` & `admin-subscription.routes.ts`（删除旧同步触发端点）、`kyb.pg-redis.integration.test.ts` & `subscription.pg-redis.integration.test.ts`（测试内就地实例化 `@lingshu/core-domains` Job 工厂）；删除 `apps/web-admin` `AdminLifecycleJobsModal.tsx`、`AdminCreditCalibrationDrawer.tsx` 及 `AdminBillingPage.tsx`/`TenantsPage.tsx`/API/单测引用 | T2、T3 | 12 个 `/api/v1/admin/jobs/*` 端点真库集成测试全过（含 RBAC 403、白名单 404、手动触发被 `job-worker` 消费与 DLQ 重放）；`apps/web-admin` 构建、类型检查与单测全绿 |
| **T6：全仓工程门禁与真库验收** | 全仓 | 无新增业务文件，补充必要 `scripts/check-constraints.mjs` 适配（如覆盖 `apps/job-worker` 与 `packages/core-domains`） | T4、T5 | `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿 |
