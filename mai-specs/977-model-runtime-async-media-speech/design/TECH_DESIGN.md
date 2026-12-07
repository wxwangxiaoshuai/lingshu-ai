# 异步 AIGC 媒资与语音模型引擎（ImageGen / VideoGen / ASR / TTS）技术方案

> Feature：977 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（v3） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@adac5d7` | 状态：复评通过，可进入实施

[返回需求简报](../BRIEF.md) · [查看供评审代码设计（CODE_DESIGN.md）](CODE_DESIGN.md)

## 需求依据与验收

本方案唯一有效需求来源为 [PRD v3](../spec/PRD.md)，对应覆盖以下范围与验收条件（不再重复展开条目，实施与评审以 PRD 编号为准）：

- **功能需求**：`FR-01` ~ `FR-14`（范式 B 异步作业引擎、COS 流式隔离转存与可选安全复检、ImageGen/VideoGen/ASR/TTS 四模态原语与首期 9 类可执行协议驱动、`realtime_voice` 资产注册位预留、规格倍率万分比换算与 `media_async` 资源池、管理端 `/llm-gateway` 4+1 扩展与「异步任务」Tab、720px 上下文试跑抽屉、`0015` 迁移与 4 条系统策略 Seed、981/993 集成与 L3 防逃逸门禁）。
- **业务规则与非功能要求**：`BR-01` ~ `BR-10`、`NFR-01` ~ `NFR-05`、`UI-01`、`COPY-01` ~ `COPY-08`。
- **验收标准**：`AC-01` ~ `AC-11`。
- **不做范围**：FFmpeg 多轨视频混剪编排、企业定制声音复刻训练 API、`realtime_voice` 实时双工音频流运行时（归 Phase 2/3 独立 `voice-gateway`）、商家端创作画布、非首期厂商专属协议（可灵/MiniMax/豆包二进制协议）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **严格复用既有底座，零造轮子**：
   - 复用 978 `packages/model-runtime` 的 v5 四层 1:1 Manifest 架构、`ModelConfigCache`、`RedisCircuitBreaker`、`RedisRateLimiter`、`ModalityPipeline`（用于短语音同步快捷通路）、`ModelFileResolverPort` 与 `moderation.check`；
   - 复用 981 `apps/job-worker` 的 `ASYNC_WORKLOAD` 与 `SYSTEM_MAINTENANCE` BullMQ 队列底座；
   - 复用 993 `packages/core-domains/file` 的 `FileScenePolicyRegistry`、`FileQueryPort` 与 `storage_files` 租户隔离体系；
   - 复用 985/995 双账本计量计价与 `renewHold` 续约能力，并将 `catalog-pricing` 非路由核心下沉至 `packages/core-domains/catalog-pricing` 供 `apps/api` 与 `apps/job-worker` 共享，严格杜绝 `apps/*` 互引。
2. **资金安全与防重复扣费铁律**：
   - 全程使用整数万分比（`bps`）与 `BigInt` 换算规格倍率，严禁浮点运算；
   - 范式 B 异步作业仅在 Submit 阶段允许主备 Failover，一旦拿到 `vendorTaskId` 进入 `QUEUED` 严禁重提；
   - Webhook 零信任唤醒（仅存 Token SHA-256 哈希，回调仅投递高优查单任务），严禁凭回调体入账；
   - 先流式转存 993 COS（带 SSRF 防护与大小/MIME 校验）并完成可选安全复检，最后才 Commit。
3. **四重多租户逻辑隔离**：`model_async_jobs` 启用 PG `FORCE RLS`，仓储方法强制必填 `tenantId: TenantId` 并使用 `createTenantScope`，平台跨租户方法统一 `*Platform(tx: PlatformTx, ...)`，通过 `pnpm check:constraints` T1/T2 门禁。
4. **UI 规范与双门禁**：管理端 `/llm-gateway` 严格对齐 [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与 [docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)，零紫色、业务层零颜色/字阶/圆角/阴影裸类（U1–U4）、零原生 `<button>`/`<input>`/`<select>`/`<textarea>`、100% 中文业务文案，任务分解强制纳入 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Callers["调用方"]
        BIZ["上层业务模块\n(内容工厂 / 知识库 / Agent)"]
        ADM["管理端 /llm-gateway\n(apps/web-admin)"]
        EXT["外部模型厂商\n(Webhook 回调)"]
    end

    subgraph Api["apps/api (无状态控制面 + Webhook 网关)"]
        GWR["model-gateway.routes\n(4+1 管理 / 试跑 / 异步任务运维)"]
        WHR["model-runtime-webhook.routes\n(零信任验签 -> 入队高优查单)"]
    end

    subgraph Runtime["packages/model-runtime (全仓唯一模型底座)"]
        SYNC["同步快捷通路\nspeech.transcribe / speech.synthesize\n(复用 ModalityPipeline -> standard 池)"]
        ASYNC["范式 B 异步作业引擎\nmedia.submitImageJob / submitVideoJob\nspeech.submitTranscribeJob / submitSynthesizeJob\n(media_async 独立分档池)"]
        DRV["9 类可执行协议驱动 + 1 类预留\nimage_openai / dashscope_image_async\ndashscope/ark/zhipu_video_async\nasr_openai / dashscope_asr_async\ntts_openai / dashscope_tts / realtime_ws(501)"]
        METER["领域纯函数\n规格倍率 bps 换算 / TTS 双口径计数\nSSRF 防护 / MODEL_PRESET_SPECS"]
        CBREG["ModelAsyncJobCompletionRegistry\n+ Redis PubSub 终态通知"]
    end

    subgraph Worker["apps/job-worker (981 BullMQ 执行端)"]
        POLL["ASYNC_WORKLOAD:\nmodel-runtime.poll-async-job\n(互斥锁 -> 查单/同步生图 -> renewHold\n-> 流式转存 COS -> 安全复检 -> Commit)"]
        REC["SYSTEM_MAINTENANCE (*/5):\nmodel-runtime.reconcile-stale-async-jobs\n(失联补队 / 超时置 TIMEOUT + 释放 Hold)"]
    end

    subgraph Core["packages/core-domains + packages/db + Redis"]
        CP["catalog-pricing (下沉共享)\nPricingService + MeteringService"]
        FILE["file + storage\nputObjectStream + ingestServerStream\n(993 租户隔离 COS)"]
        DB[("PostgreSQL 16\nmodel_async_jobs (FORCE RLS)\nmodel_invocation_logs / profiles")]
        RD[("Redis 7\nBullMQ / 并发池 / 分布式锁 / PubSub")]
    end

    BIZ --> SYNC & ASYNC
    ADM --> GWR --> SYNC & ASYNC
    EXT --> WHR --> RD
    ASYNC --> DB & RD & DRV & METER
    SYNC --> DRV & METER & CP & FILE
    RD --> POLL & REC
    POLL --> DRV & CP & FILE & DB & CBREG
    REC --> CP & DB & RD
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D1：`catalog-pricing` 非路由核心下沉 `packages/core-domains`，3 个运行时薄适配器统一收口 `packages/model-runtime/src/adapters/`** | `apps/job-worker` 需在异步查单终态执行 `renewHold`/`settleCommit`/`releaseHold`、文件读取与流式转存；`catalog-pricing` 下沉 `packages/core-domains` 后，再将 `createModelBillingAdapter` / `createModelFileResolverAdapter` / `createModelMediaStorageAdapter` 收口至 `packages/model-runtime/src/adapters/`（接收结构化窄依赖，零循环依赖），供 `apps/api` 与 `apps/job-worker` 共同复用，100% 遵守零 `apps/*` 互引红线。 | 代价：一次性搬迁 5 个计费文件与 2 个既有薄适配器并更新 `apps/api` 导入路径。<br>备选：让 Worker 通过内部 HTTP 调 `apps/api` 或复制适配器代码（引入故障点或规则副本，拒绝）。 | 已对齐（DR-06 修正） | [2.3.2](#232-985995-计费下沉与-993-流式转存扩展packagescore-domains) |
| **D2：同步型生图协议（`image_openai`）统一在 Worker 内异步执行（方案 A 容灾 + CAS 防重跑）** | `image_openai` 虽为同步 HTTP 接口，但耗时可达 15~60s 且需流式转存 COS 与安全复检；`submitImageJob` 统一先占位再落 `QUEUED`（`vendorTaskId = null`）并立即入队（`delayMs: 0, attempts: 1`）。Worker 执行前先 CAS `QUEUED → RUNNING`（一旦进入 `RUNNING`，超时后严禁重跑以防双倍云账单）；若首次请求返回明确 `429/5xx`（非读超时），允许在 Worker 内按策略剩余候选做一次 Failover（释放旧 Hold、按新模型重算倍率并重新 Hold，满足 AC-03）。 | 代价：增加 1 次 BullMQ 调度延迟（< 50ms）及 `image_openai` 明确 `429/5xx` 时的 Worker 单次切换逻辑。<br>备选：在 HTTP 请求内同步等待（阻塞 API 线程且契约分裂，拒绝）；或完全禁止 Worker 切换（削弱 AC-03 容灾，未采用）。 | 已对齐（DR-05 方案 A） | [2.3.3](#233-范式-b-异步作业引擎与四模态驱动packagesmodel-runtime) |
| **D3：993 COS 流式转存扩展 `putObjectStream` + `ingestServerStream`** | NFR-03 要求转存 300MB 视频时 Worker 堆内存增量 < 32MB，且上游临时 URL 可能不返回准确 `Content-Length`；扩展 `StorageProviderPort.putObjectStream` 直接接收 Node `Readable` 管道并结合限流 `Transform` 流，零全量缓冲；Multipart 异常必须在 `catch` 调用 `AbortMultipartUpload` 清理残留分片。 | 代价：需同步为 `prod` 与 `mock` COS 适配器补充流式方法与分片中止清理。<br>备选：先落本地临时磁盘再上传（违反服务无状态原则且有磁盘打满风险，拒绝）。 | 已对齐（DR-06 补全） | [2.3.2](#232-985995-计费下沉与-993-流式转存扩展packagescore-domains) |
| **D4：短语音与长语音共用策略时的资源池自动分流** | `speech.asr` 策略默认 `poolOverride = 'media_async'`，但同步快捷入口 `speech.transcribe` / `speech.synthesize` 在候选规划时自动将 `media_async` 降级映射至实时池（`standard`/`priority`），避免被长视频/长音频异步任务阻塞（BR-10）。 | 代价：`resolveModalityCandidatePlan` 增加 1 个显式布尔选项 `preferRealtimePoolForSync`。<br>备选：拆两套系统策略 `speech.asr_sync` / `speech.asr_async`（增加运营配置心智负担，拒绝）。 | 已对齐（PRD BR-10） | [2.3.3](#233-范式-b-异步作业引擎与四模态驱动packagesmodel-runtime) |
| **D5：Webhook 唤醒与轮询互斥防重入（复用 `DistributedLockPort` + Watchdog 续锁）** | Webhook 仅投递高优查单任务，可能与到点的定时延迟轮询重叠；Worker 执行单个 `jobId` 前复用 `@lingshu/redis` 的 `DistributedLockPort.acquire({ target: { scope: 'system', resource: 'model_async_poll:' + jobId }, ttlMs: 60_000, waitTimeoutMs: 0, autoRenew: true })`（自动生成规范化锁 Key `ls:sys:lock:model_async_poll:{jobId}`，并开启 Watchdog 自动续期防止 300MB 视频长耗时转存期间锁过期），拿不到锁则直接静默返回。 | 代价：每次查单多 1 次 Redis SET NX/DEL（< 1ms）。<br>备选：仅靠 DB 行锁 `FOR UPDATE`（长耗时 HTTP 查单/COS 转存不可占用 DB 事务连接，拒绝）。 | 已对齐（DR-03 / DR-08 修正） | [CODE_DESIGN.md](CODE_DESIGN.md#模块-3范式-b-异步作业引擎与互斥轮询状态机) |
| **D6：模型规格与音色预设内置化（`MODEL_PRESET_SPECS`）** | 19 组主流模型预设沉淀在 `packages/model-runtime` 静态只读字典，经管理端 `/meta` 接口下发前端，新增或同步模型时按 `protocol + providerModelId` 前缀自动预填 `configJson`，不建额外数据库表。 | 代价：新增厂商预设需随版本发版，但运营随时可在模型编辑抽屉手工增删改规格与音色，无阻塞。 | 已对齐（PRD FR-09） | [2.3.3](#233-范式-b-异步作业引擎与四模态驱动packagesmodel-runtime) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（迁移 `0015_model_runtime_async_media_speech.sql`）

严格遵守零物理外键（逻辑外键均建索引）、全表与全字段中文 `COMMENT`、金额/积分/倍率整型存储、多租户表 `FORCE RLS`。

```mermaid
erDiagram
    model_providers ||--o{ model_assets : "provider_id (逻辑外键)"
    model_assets ||--o{ model_async_jobs : "model_key (逻辑外键)"
    model_routing_profiles ||--o{ model_async_jobs : "profile_key (逻辑外键)"
    model_async_jobs ||--o| model_invocation_logs : "async_job_id (逻辑外键)"
    model_async_jobs ||--o{ model_async_jobs : "retried_from_job_id (自引用溯源)"

    model_async_jobs {
        text id PK "异步作业主键 majob_xxx"
        text tenant_id "租户ID (FORCE RLS)"
        text user_id "发起人ID"
        text actor_role "提交时固化的发起人角色(供Worker重建TenantContext)"
        text plan_code "提交时固化的租户套餐编码快照(可空,供异步终态计费折扣对齐)"
        text trace_id "链路追踪ID"
        text idempotency_key "租户内幂等键 UK(tenant_id,idempotency_key)"
        text capability_family "能力族 media.image_gen/video_gen/speech.asr/tts"
        text status "状态 PENDING/QUEUED/RUNNING/TRANSFERRING/SUCCEEDED/FAILED/TIMEOUT/CANCELLED"
        text call_mode "调用模式 profile/model"
        text profile_key "路由策略键(可空)"
        text provider_id "已锁定渠道ID(PENDING时可空,QUEUED锁定)"
        text model_key "已锁定模型键(PENDING时可空,QUEUED锁定)"
        text protocol "底层通信协议(PENDING时可空,QUEUED锁定)"
        text vendor_task_id "上游厂商任务号(受理后锁定)"
        text billing_mode "CREDIT_HOLD_COMMIT/AGGREGATED_SUB_CALL/COST_ONLY"
        text hold_id "995 预冻结单ID(可空)"
        text parent_biz_key "聚合父业务键(可空)"
        text parent_hold_id "聚合父冻结单ID(可空)"
        boolean free_on_failure "失败免扣标志(提交时固化)"
        boolean enable_output_moderation "是否开启成品安全复检(提交时固化)"
        integer billing_multiplier_bps "规格计费倍率万分比(默认10000)"
        text callback_token_hash "Webhook防伪Token SHA-256哈希"
        boolean cancel_requested "是否已请求业务取消(不可撤销上游时静默)"
        text biz_type "业务回调类型(可空)"
        text biz_ref_id "业务关联单号(可空)"
        text retried_from_job_id "重新发起来源作业ID(可空)"
        jsonb input_summary_json "脱敏输入摘要与规格参数(管理端展示)"
        jsonb worker_payload_json "延迟执行参数(仅image_openai使用,终态置NULL清空,管理端禁返)"
        jsonb output_files_json "COS隔离成品文件列表(含fileId)"
        jsonb result_json "结构化结果(ASR分句/视频元信息等)"
        jsonb usage_json "计量明细(物理量/等效量/字符口径)"
        jsonb billing_summary_json "结算结果(points/costCnyMicros/ledgerId)"
        jsonb fallback_trace_json "Submit阶段候选尝试轨"
        text error_code "终态错误码(可空)"
        text error_message "终态脱敏错误说明(可空)"
        integer poll_count "已轮询次数"
        integer transfer_attempts "COS转存重试次数"
        timestamptz next_poll_at "下次预期轮询时间"
        timestamptz expires_at "模态最大超时截止时间"
        timestamptz finished_at "终态完成时间"
        timestamptz created_at "创建时间"
        timestamptz updated_at "更新时间"
    }

    model_routing_profiles {
        boolean enable_output_moderation "新增：生成成品自动安全复检(默认false)"
        boolean allow_voice_fallback "新增：跨渠道容灾允许回退默认音色(默认false)"
    }

    model_invocation_logs {
        text async_job_id "新增：关联异步作业ID(可空，建局部索引)"
        integer billing_multiplier_bps "新增：规格计费倍率万分比(默认10000)"
    }
```

**关键索引与 RLS 策略**：
1. `uq_majob_tenant_idem`：`UNIQUE (tenant_id, idempotency_key)` — 幂等提交防并发重提核心约束；
2. `idx_majob_poll_scan`：`(status, next_poll_at) WHERE status IN ('QUEUED', 'RUNNING', 'TRANSFERRING')` — 5 分钟守护任务 `reconcile-stale-async-jobs` 精准扫表；
3. `idx_majob_expires_scan`：`(status, expires_at) WHERE status IN ('PENDING', 'QUEUED', 'RUNNING', 'TRANSFERRING')` — 超时失联作业快速扫描；
4. `idx_majob_tenant_created`：`(tenant_id, created_at DESC)` 与 `idx_majob_status_cap_created`：`(status, capability_family, created_at DESC)` — 管理端「异步任务」Tab 分页筛选；
5. `idx_majob_retried_from`：`(retried_from_job_id) WHERE retried_from_job_id IS NOT NULL` — 重试链路溯源；
6. `idx_minv_async_job_id`：`model_invocation_logs (async_job_id) WHERE async_job_id IS NOT NULL` — 调用日志与异步作业双向跳转；
7. `model_async_jobs` 启用 `ENABLE ROW LEVEL SECURITY` + `FORCE ROW LEVEL SECURITY`，策略与 `model_invocation_logs` 一致（允许 `app.current_tenant_id = tenant_id` 或 `app.platform_admin = 'on'`）。
8. **4 条系统路由策略 Seed**（`ON CONFLICT (profile_key) WHERE deleted_at IS NULL DO NOTHING`）：
   - `media.image_gen`（`pool_override = 'media_async'`，`plan_concurrency_json = {"TRIAL":1,"LITE":2,"PRO":5,"ENTERPRISE":10}`）
   - `media.video_gen`（`pool_override = 'media_async'`，`plan_concurrency_json = {"TRIAL":1,"LITE":2,"PRO":4,"ENTERPRISE":8}`）
   - `speech.asr`（`pool_override = 'media_async'`，`plan_concurrency_json = {"TRIAL":1,"LITE":2,"PRO":5,"ENTERPRISE":10}`）
   - `speech.tts`（`pool_override = NULL`，同步默认走 `standard`/`priority`，异步入口自动切 `media_async`）。

#### 2.1.2 数据流设计

##### A. 范式 B 异步作业主链路与失败恢复

```mermaid
sequenceDiagram
    autonumber
    participant Caller as 业务模块 / 试跑抽屉
    participant RT as ModelRuntime (API进程)
    participant DB as PG (model_async_jobs)
    participant RD as Redis (限流/锁/BullMQ/PubSub)
    participant B995 as 985/995 计费与积分
    participant WK as job-worker (poll-async-job)
    participant Vendor as 上游模型厂商
    participant COS as 993 COS (租户隔离)

    Caller->>RT: media.submitVideoJob(ctx, req)
    RT->>DB: 先占位 INSERT model_async_jobs (status='PENDING', plan_code, actor_role)
    alt 命中 uq_majob_tenant_idem (23505 并发/重放)
        RT->>DB: 回读既有作业
        DB-->>Caller: 幂等直接返回既有 AsyncJobHandle (零调上游/零重复Hold)
    else 占位成功
        RT->>RD: media_async 池按套餐占并发槽位
        RT->>RT: 校验规格 + 换算 multiplierBps + 估算等效量
        RT->>B995: estimateAndHold(TTL=180s)
        loop Submit 候选链 (仅此阶段允许 Failover)
            RT->>Vendor: submitAsyncTask (含 callbackUrl?token=xxx)
            alt 429/5xx/超时且无 vendorTaskId
                RT->>RT: 记录 attempt + 切下一候选
            else 受理返回 vendorTaskId (或 image_openai 准备就绪)
                RT->>DB: CAS PENDING -> QUEUED (固化 provider/model/vendorTaskId/holdId)
                Note over RT,RD: 入队与提交解耦: QUEUED落库后单独入队(attempts=1), 失败仅记warn不回滚Hold, 由reconcile自愈
                RT->>RD: 入队 ASYNC_WORKLOAD (poll-async-job, delay=0/2s/30s, attempts=1)
                RT-->>Caller: 返回 AsyncJobHandle { jobId, status:'QUEUED', estimatedPoints }
            end
        end
    end

    Note over Vendor,WK: Webhook 零信任唤醒(可选): 校验 sha256(token) -> 仅入队 priority=1, attempts=1 查单

    RD->>WK: 触发 poll-async-job { jobId, tenantId }
    WK->>RD: DistributedLockPort.acquire(model_async_poll:{jobId}, 60s, autoRenew=true)
    WK->>DB: 读取作业真态 (非终态则继续; 还原 planCode + actorRole)
    alt now() > expires_at
        WK->>B995: releaseHold(TIMEOUT)
        WK->>DB: 置 TIMEOUT + 写 invocation_log
        WK->>RD: 归还 media_async 槽位 + 发布 PubSub
    else 未超时
        WK->>B995: renewHold(extendSeconds=180, maxLifetimeSeconds)
        WK->>Vendor: pollTaskStatus(vendorTaskId) (或 image_openai CAS QUEUED->RUNNING 后执行, 明确429/5xx按方案A单次Failover)
        alt 仍运行中
            WK->>DB: 更新 RUNNING, poll_count+1, next_poll_at
            WK->>RD: 按阶梯延迟重新入队 poll-async-job (attempts=1)
        else 上游失败
            WK->>B995: releaseHold(UPSTREAM_FAILED)
            WK->>DB: 置 FAILED + 写 invocation_log
            WK->>RD: 归还槽位 + 触发回调注册表 + PubSub
        else 上游成功返回临时 URL
            WK->>DB: 置 TRANSFERRING
            WK->>Vendor: SSRF 防护(去IPv6方括号+fe80::/10+pinned IP防Rebinding) + 流式 GET (字节上限 Guard)
            Vendor-->>COS: Stream 管道直传(Multipart异常Abort) -> 落库 storage_files (tenantId)
            alt 转存失败且重试 < 3
                WK->>DB: transfer_attempts+1
                WK->>RD: 5s 后重试入队 (attempts=1)
            else 转存成功
                opt enable_output_moderation = true
                    WK->>RT: moderation.check (PLATFORM_TENANT_ID COST_ONLY)
                    Note over WK: 若 block -> markFileDeleted(quarantine) + FAILED(MODEL_OUTPUT_BLOCKED)
                end
                WK->>B995: 按规格倍率换算等效量 -> settleCommit (按固化 planCode 享套餐折扣)
                WK->>DB: 置 SUCCEEDED + 写 output_files_json + invocation_log
                WK->>RD: 归还槽位 + 触发 CompletionRegistry + PubSub
            end
        end
    end
```

##### B. 5 分钟守护任务 `reconcile-stale-async-jobs` 自愈流程
1. 通过 `DistributedLockPort.acquire({ target: { scope: 'system', resource: 'model_async_reconcile' }, ttlMs: 120_000, waitTimeoutMs: 0 })` 获取系统级非阻塞锁，分批查询非终态作业（每批 ≤ 100 条）：
   - **分支 1（已超期 `expires_at <= now()`）**：条件更新 `status = 'TIMEOUT'`（`WHERE status IN ('QUEUED', 'RUNNING', 'TRANSFERRING')` 防并发），调用 `releaseHold`，归还 `media_async` 并发槽位，写入 `model_invocation_logs`，触发终态回调与 PubSub。
   - **分支 2（异常滞留 `PENDING` 且 `created_at < now() - interval '2 minutes'`）**：说明 API 进程在两阶段占位后崩溃中断，条件更新 `PENDING → FAILED(SUBMIT_INTERRUPTED)`，释放可能残留的 `media_async` 并发槽位与 Hold。
   - **分支 3（未超期但失联 `next_poll_at < now() - interval '2 minutes'` 且 `status IN ('QUEUED', 'RUNNING', 'TRANSFERRING')`）**：
     - 若为 `image_openai` 且已进入 `RUNNING`（`vendorTaskId IS NULL`），说明上次同步生图请求可能在读响应阶段超时，**严禁补队重跑**（仅等待到达 `expires_at` 后走分支 1 置 `TIMEOUT`），彻底杜绝双倍云账单；
     - 其他失联作业（含 `QUEUED` 入队失败自愈与异步协议 `RUNNING`/`TRANSFERRING` 丢队）立即补投一条 `model-runtime.poll-async-job`（`attempts: 1`）并推进 `next_poll_at = now() + interval '1 minute'`。

#### 2.1.3 接口设计

##### A. `packages/shared` 新增契约（SSOT）
- **Branded ID**：新增 `ModelAsyncJobId`（前缀 `majob`）、`ModelAsyncJobIdSchema`、`IdFactory.modelAsyncJob()`。
- **枚举与 Manifest 扩展**（`packages/shared/src/model-runtime.ts`）：
  - `MODEL_TYPES` 追加 `'image_gen' | 'video_gen' | 'asr' | 'tts' | 'realtime_voice'`；
  - `MODEL_KEY_PREFIXES` 追加 `'img' | 'vid' | 'asr' | 'tts' | 'rtv'`；`MODEL_KEY_PATTERN` 更新为 `/^(?:llm|emb|rerank|ocr|mod|img|vid|asr|tts|rtv)\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$/`；
  - `MODEL_CAPABILITIES` 追加 `'image_gen' | 'image_edit' | 'video_gen' | 'asr' | 'tts' | 'realtime_voice'`；
  - `MODEL_WIRE_PROTOCOLS` 追加 10 类协议（均 1:1 锁定单一 `serviceType`）：`image_openai`、`dashscope_image_async`、`dashscope_video_async`、`ark_video_async`、`zhipu_video_async`、`asr_openai`、`dashscope_asr_async`、`tts_openai`、`dashscope_tts`、`realtime_ws`；
  - `ModelResourcePoolSchema` 追加 `'media_async'`；新增 `DEFAULT_MEDIA_ASYNC_PLAN_CONCURRENCY = { TRIAL: 1, LITE: 2, PRO: 5, ENTERPRISE: 10 }`；
  - `ModelAsyncJobStatusSchema`：`z.enum(['PENDING', 'QUEUED', 'RUNNING', 'TRANSFERRING', 'SUCCEEDED', 'FAILED', 'TIMEOUT', 'CANCELLED'])`；
  - `MODEL_CONFIG_SCHEMAS` 扩展 5 个强校验 Schema（`ImageGenModelConfigSchema`、`VideoGenModelConfigSchema`、`AsrModelConfigSchema`、`TtsModelConfigSchema`、`RealtimeVoiceModelConfigSchema`，详见 [CODE_DESIGN.md](CODE_DESIGN.md#模块-1共享契约与模型配置-schema)）；
  - `MODEL_CONFIG_FIELDS` 的 `widget` 类型扩展 `'boolean' | 'bps_map' | 'voice_catalog'` 以声明式驱动管理端表单；
  - `SYSTEM_ROUTING_PROFILE_KEYS` 追加 `MEDIA_IMAGE_GEN`、`MEDIA_VIDEO_GEN`、`SPEECH_ASR`、`SPEECH_TTS`；
  - `TenantEntitlements`（`packages/shared/src/tenant.ts`）新增 `readonly mediaAsyncConcurrency?: number`（企业版定制媒资异步并发上限覆写，与 `kbIngestConcurrency` 对称）；
  - `RedisKeys`（`packages/shared/src/tenant.ts`）新增 `modelAsyncJobDoneChannel(tenantId)` = `ls:${tenantId}:model_runtime:async_job_done`（轮询互斥锁直接复用 `DistributedLockPort` 的 `resolveLockKey`，不重复定义锁 Key）；
  - `packages/shared/src/jobs.ts` 新增 `ASYNC_WORKLOAD_JOB_NAMES.MODEL_ASYNC_POLL = 'model-runtime.poll-async-job'`，在 `MAINTENANCE_JOB_NAMES` 与 `MAINTENANCE_JOB_DEFINITIONS` 追加 `MODEL_ASYNC_RECONCILE = 'model-runtime.reconcile-stale-async-jobs'`（`*/5 * * * *`）；
  - `packages/shared/src/errors.ts` 追加 6 个错误码：`MODEL_ASYNC_JOB_NOT_FOUND`、`MODEL_ASYNC_JOB_TIMEOUT`、`MODEL_OUTPUT_BLOCKED`、`MODEL_MEDIA_TRANSFER_FAILED`、`MODEL_RUNTIME_CAPABILITY_RESERVED`、`MODEL_CAPABILITY_MISMATCH`。

##### B. `ModelRuntimeClient` 新增能力族接口（`packages/model-runtime`）
- `runtime.media`：
  - `submitImageJob(ctx, req: ImageGenSubmitRequest): Promise<AsyncJobHandle>`
  - `submitVideoJob(ctx, req: VideoGenSubmitRequest): Promise<AsyncJobHandle>`
  - `getJob(ctx, jobId: ModelAsyncJobId): Promise<ModelAsyncJobSnapshot>`（显式 `ctx.tenantId` 过滤，跨租户返 `404`）
  - `cancelJob(ctx, jobId: ModelAsyncJobId): Promise<ModelAsyncJobSnapshot>`（按 BR-08 三态取消口径处置）
- `runtime.speech`：
  - `transcribe(ctx, req: AsrTranscribeRequest): Promise<AsrTranscribeResult>`（短音频同步 ≤ 60s / ≤ 25MB，超限抛 `422 VALIDATION_FAILED` + COPY-04）
  - `submitTranscribeJob(ctx, req: AsrAsyncSubmitRequest): Promise<AsyncJobHandle>`
  - `synthesize(ctx, req: TtsSynthesizeRequest): Promise<TtsSynthesizeResult>`（短文本同步 ≤ `maxSyncChars`，默认 2000 字符）
  - `submitSynthesizeJob(ctx, req: TtsAsyncSubmitRequest): Promise<AsyncJobHandle>`
- `runtime.realtimeVoice`（防误调占位）：
  - `connect(ctx): Promise<never>` — 统一抛 `AppError.of({ code: 'MODEL_RUNTIME_CAPABILITY_RESERVED', httpStatus: 501, message: '实时语音由独立语音网关承接运行时，当前仅支持资产与价格预留登记。' })`。
- `ModelAsyncJobCompletionRegistry`：
  - `register(bizType: string, handler: (event: ModelAsyncJobDoneEvent) => Promise<void>): void`
  - 供后续内容工厂、知识库在 `apps/job-worker` 启动时注册终态回调。

##### C. `apps/api` 新增/变更路由
| 路由 | 鉴权与隔离 | 说明 |
|---|---|---|
| `POST /api/v1/webhooks/model-runtime/:providerCode/:jobId` | 公开端点 + `token` 查询参数 SHA-256 `timingSafeEqual` 零信任验签（无 Session，仅限白名单 `providerCode`） | 验签失败返 `401`；通过后**仅**向 `ASYNC_WORKLOAD` 投递 `priority: 1, delayMs: 0` 的 `poll-async-job` 并立返 `200 { ok: true }`（BR-04） |
| `GET /api/v1/admin/model-gateway/meta` | `adminGuard` | 增量返回 `modelPresetSpecs`（19 组内置规格/音色预设）与新增 4+1 类型/协议/异步状态中文字典 |
| `GET /api/v1/admin/model-gateway/async-jobs` | `adminGuard` | 全平台异步作业分页查询（支持 `status`、`capabilityFamily`、`tenantId`、`jobId` 筛选） |
| `GET /api/v1/admin/model-gateway/async-jobs/:jobId` | `adminGuard` | 异步作业 640px 详情（含 COS 成品短时签名预览 URL，预览写 `audit_logs`） |
| `POST /api/v1/admin/model-gateway/async-jobs/:jobId/retry` | `adminGuard` | 仅终态 `FAILED`/`TIMEOUT` 可用；遵守 BR-02 终态不可逆，基于原参数创建带 `retriedFromJobId` 的新作业并写 `audit_logs` |
| `POST /api/v1/admin/model-gateway/async-jobs/:jobId/release-hold` | `adminGuard` | 人工核销卡死 Hold：仅非终态可用，释放 995 Hold、归还 `media_async` 槽位、置 `CANCELLED` 并写 `audit_logs` |
| `POST /api/v1/admin/model-gateway/playground/media-image` | `adminGuard` | 试跑图像生成（`tn_platform` `COST_ONLY`，返回 `jobId` 供抽屉轮询） |
| `POST /api/v1/admin/model-gateway/playground/media-video` | `adminGuard` | 试跑视频生成（`tn_platform` `COST_ONLY`，支持首/尾帧上传，返回 `jobId`） |
| `POST /api/v1/admin/model-gateway/playground/speech-asr` | `adminGuard` | 试跑语音转写（`tn_platform` `COST_ONLY`，支持示例音频或本地上传 ≤ 10MB） |
| `POST /api/v1/admin/model-gateway/playground/speech-tts` | `adminGuard` | 试跑语音合成（`tn_platform` `COST_ONLY`，返回可试听音频 URL、计费字符数与估算成本） |
| `GET /api/v1/admin/model-gateway/overview` | `adminGuard` | 增量返回 `activeAsyncJobsCount`、`asyncSuccessRate24h`、`capabilityCostBreakdown[]` |

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `MODEL_RUNTIME_WEBHOOK_BASE_URL` | 异步模型厂商回调的公网基址（如 `https://api.lingshu.ai`），用于拼接 `callback_url`（`apps/api` 与 `apps/job-worker` 环境变量） | 缺省为空字符串；为空时自动降级为纯 BullMQ 阶梯轮询（`2s→5s→10s→15s→30s`），100% 兜底可用 | 进程启动读取 |
| `MODEL_CREDENTIAL_SECRET` | 复用既有 979 AES-256-GCM 密钥，新增同步注入至 `apps/job-worker/src/config/env.ts` 以便 Worker 解密上游渠道 API Key 执行查单 | 生产环境必填；本地开发复用既有 `.env` 默认值 | 进程启动读取 |

### 2.3 分模块详细设计

#### 2.3.1 共享契约与数据库层（`packages/shared` & `packages/db`）
- `packages/db/src/schema/model-runtime.ts`：新增 `modelAsyncJobs` 表定义（含 `plan_code` 与 `actor_role` 固化列，供异步终态还原 `TenantContext` 与套餐折扣）；`modelRoutingProfiles` 追加 `enableOutputModeration`、`allowVoiceFallback`；`modelInvocationLogs` 追加 `asyncJobId`、`billingMultiplierBps`。
- `packages/db/src/repositories/model-async-job.repository.ts`（新建独立仓储，避免 `model-runtime.repository.ts` 超过 300 行）：
  - 租户侧方法（全部 `tx: AnyDbTx, tenantId: TenantId` + `createTenantScope(tx, tenantId)`）：`findByIdempotencyKey`、`findById`、`createPendingPlaceholder`（两阶段 `PENDING` 占位）、`markCancelRequested`。
  - 平台/Worker 跨租户方法（全部 `*Platform(tx: PlatformTx, ...)`）：`findByIdPlatform`、`transitionStatusPlatform`（带 `expectedStatuses` CAS 条件更新防并发覆盖）、`listStaleActiveJobsPlatform`、`listStalePendingJobsPlatform`、`listExpiredActiveJobsPlatform`、`listPagePlatform`、`countActivePlatform`、`getSuccessRate24hPlatform`。
- `packages/db/migrations/0015_model_runtime_async_media_speech.sql`：建表、增量列、索引、全中文 `COMMENT`、`FORCE RLS` 策略、4 条系统策略 Seed，并刷新 `protocol`/`capabilities`/`pool_override` 列注释。

#### 2.3.2 985/995 计费下沉与 993 流式转存扩展（`packages/core-domains`）
1. **`packages/core-domains/src/catalog-pricing/`（最小下沉）**：
   - 搬迁 `catalog-pricing.store.ts`、`catalog-pricing.cache.ts`、`pricing.service.ts`、`metering.service.ts`、`domain/catalog-pricing.types.ts` 至 `packages/core-domains/src/catalog-pricing/` 并通过 `package.json` exports 暴露 `@lingshu/core-domains/catalog-pricing`；
   - `apps/api/src/modules/catalog-pricing/` 保留路由、`catalog.service.ts` 与测试，改为从 `@lingshu/core-domains/catalog-pricing` 导入，零破坏性变更。
2. **`packages/core-domains/src/infra/storage/` & `file/`（993 流式转存）**：
   - `StorageProviderPort` 新增 `putObjectStream(input: { objectKey: string; contentType: string; contentLength?: number; body: Readable }): Promise<{ etag: string; contentLength: number }>`；
   - `tencent-cos.adapter.ts`：
     - **Prod**：对已知 `contentLength` 使用 COS V5 签名 + `node:https`（或 `fetch` `duplex: 'half'`）流式 PUT；对未知 `contentLength` 使用 COS Multipart Upload（每片 5MB 缓冲切分上传，堆内存峰值恒定 ≤ 10MB，满足 NFR-03 < 32MB 红线），**且在任意分片上传失败或流中断的 `catch` 分支必须调用 COS `AbortMultipartUpload` 清理已上传残留分片**；
     - **Mock**：流式读取 `Readable` 并按字节累加落入 `objects` Map，便于真机集成测试 100% 校验文件内容与大小。
   - `FileService` 新增 `ingestServerStream(ctx, input: { bizDomain, bizScene, fileName, mimeType, stream, maxSizeBytes, idempotencyKey })`：
     - **权限边界**：服务端内部代传跳过前端用户 `policy.requiredPermission` 校验，但仍强制校验 `bizDomain/bizScene` 已注册、MIME 白名单、`maxSizeBytes` 上限与 `ctx.tenantId` 归属；
     - **幂等键**：按 `idempotencyKey = majob:{jobId}:{index}` 防止转存重试产生重复 `storage_files` 记录（已存在同幂等键的 `CONFIRMED` 记录则直接返回其 `fileId`）；
     - 构造 `CosPaths.tenantObject`、通过流式计数守卫上传 COS、插入 `CONFIRMED` 态 `storage_files` 并返回 `{ fileId, sizeBytes, mimeType }`。
   - **安全复检隔离语义（`quarantineFile`）**：直接复用 993 `FileQueryPort.markFileDeleted(tenantId, fileId)`（零改 `storage_files` 表结构，将文件状态置为 `DELETED` 立即阻断所有租户/管理端读取，并由既有 `storage.orphan-sweep` 物理回收 COS 对象）。
   - `apps/api` 与 `apps/job-worker` 启动时统一在 `FileScenePolicyRegistry` 注册：
     - `model_runtime / generated_media`（`image/png`, `image/jpeg`, `image/webp`, `video/mp4`, `video/webm`，上限 `300MB`，`PRIVATE`）；
     - `model_runtime / generated_audio`（`audio/mpeg`, `audio/wav`, `audio/ogg`, `audio/opus`, `audio/flac`, `audio/pcm`，上限 `100MB`，`PRIVATE`）。

#### 2.3.3 范式 B 异步作业引擎与四模态驱动（`packages/model-runtime`）
- **新增端口与共享薄适配器（`src/types.ts`、`src/adapters/`）**：
  - `ModelAsyncQueuePort`（由 `apps/api` 与 `apps/job-worker` 适配 981 `JobQueuePort` 注入）：`enqueuePollJob({ jobId, tenantId, traceId, delayMs, priority, attempts: 1 })`（强制 `attempts: 1`，由状态机统一驱动退避与重试，杜绝与 BullMQ 重试叠加）。
  - `ModelMediaStoragePort`：`transferFromStream`、`quarantineFile`（委托 `fileQueryPort.markFileDeleted`）、`getSignedReadUrl`。
  - **跨进程共享薄适配器下沉**：在 `packages/model-runtime/src/adapters/` 统一导出 `createModelBillingAdapter`、`createModelFileResolverAdapter`、`createModelMediaStorageAdapter`（入参采用结构化窄接口，零新增包依赖、零循环依赖），供 `apps/api` 与 `apps/job-worker` 共同复用，同步移除 `apps/api/src/modules/model-gateway/` 中的本地副本。
- **候选规划扩展（`src/core/candidate-planner.ts`）**：
  - `resolveEffectiveRateLimits` 对 `pool === 'media_async'` 增加与 `kb_ingest` 对称的套餐分档与企业版 `ctx.entitlements?.mediaAsyncConcurrency` 覆写逻辑（优先级：企业版定制覆写 > 策略 `planConcurrencyJson[planCode]` > `DEFAULT_MEDIA_ASYNC_PLAN_CONCURRENCY[planCode]`）。
- **新增领域纯函数**：
  - `src/domain/media-metering.ts`：规格倍率 `bps` 计算、`BigInt` 向上取整等效单位换算、TTS 双模式（`unicode` / `cjk_double` + SSML 剔除）字符统计、千字符向上取整。
  - `src/domain/ssrf-guard.ts`：URL 协议白名单（仅 `https:` / 非生产允许 `http:` mock）+ 剥离 IPv6 URL 方括号后执行 `net.isIP` + `dns.lookup({ all: true })` 逐一校验 IPv4/IPv6 非私网/非回环/非链路本地（完整 `fe80::/10`：`/^fe[89ab][0-9a-f]:/i`）/非云元数据段（`169.254.169.254`）；通过 Node 原生 `node:https` / `node:http` 的自定义 `lookup` + TLS `servername` 固定已校验 IP 建连（零新增第三方依赖），彻底消除 DNS Rebinding TOCTOU 窗口，并手控重定向每跳二次校验（最多 3 跳）+ `Transform` 字节限流流。
  - `src/protocols/model-preset-specs.ts`：19 组常见主流模型规格与音色预设字典（完整对齐 PRD 第 8 节表 2）及 `resolveModelPresetConfig(modelType, protocol, providerModelId)`。
- **新增异步引擎与能力族**：
  - `src/core/async-job-engine.ts`：统一承接 `submitAsyncJob`（两阶段 `PENDING` DB 唯一约束占位防并发双提 → 占槽 → 估算 Hold → Submit Failover → CAS `PENDING → QUEUED` → 解耦入队 `attempts: 1`）、`processPollTick`（`DistributedLockPort.acquire(..., autoRenew: true)` 互斥锁 → 还原 `planCode` & `actorRole` → 超期判断 → `renewHold` → 查单或 `image_openai` CAS `QUEUED → RUNNING` + 方案 A 明确 `429/5xx` 单次 Failover → 流式转存 COS → 可选 `moderation.check` → 倍率换算 Commit → 落 `model_invocation_logs` → 归还槽位 `rateLimiter.release` → `CompletionRegistry` + Redis PubSub）、`reconcileStaleJobs`（含滞留 `PENDING` 清理、`image_openai` `RUNNING` 禁重跑守卫）、`cancelAsyncJob`、`retryAsyncJobPlatform`、`releaseStuckHoldPlatform`。
  - `src/core/completion-registry.ts`：`ModelAsyncJobCompletionRegistry` 实现。
  - `src/capabilities/media.ts`：`media.submitImageJob`、`media.submitVideoJob`、`media.getJob`、`media.cancelJob`。
  - `src/capabilities/speech.ts`：`speech.transcribe`（同步走 `ModalityPipeline` + 强制实时池）、`speech.submitTranscribeJob`、`speech.synthesize`（同步走 `ModalityPipeline` + 可选转存 COS + BR-09 音色保护）、`speech.submitSynthesizeJob`。
  - `src/capabilities/realtime-voice.ts`：`realtimeVoice.connect` 恒抛 `501 MODEL_RUNTIME_CAPABILITY_RESERVED`。
- **新增 4 组 Protocol Drivers（全部封装在 `packages/model-runtime/src/protocols/`，对外可注入 Mock 便于真机集成测试）**：
  - `image-driver.ts`：`image_openai`（`/images/generations` & `/images/edits`）、`dashscope_image_async`（`X-DashScope-Async: enable` + `/v1/tasks/{task_id}`）。
  - `video-driver.ts`：`dashscope_video_async`（百炼万相视频异步）、`ark_video_async`（火山方舟 Seedance，支持 `callback_url` 与 `generate_audio`）、`zhipu_video_async`（智谱 CogVideoX，支持首尾帧）。
  - `asr-driver.ts`：`asr_openai`（Whisper `/audio/transcriptions` `verbose_json` 时间戳解析，兼容私有化免密）、`dashscope_asr_async`（百炼 Paraformer/SenseVoice 异步转写 + 说话人分离 `segments[]` 解析）。
  - `tts-driver.ts`：`tts_openai`（`/audio/speech` 二进制流）、`dashscope_tts`（百炼 CosyVoice / Qwen-TTS 合成与 usage 解析）。
  - `presets.ts` 扩展 4+1 服务类型的内置渠道预设（百炼万相、火山方舟、智谱、私有化开源等）。

#### 2.3.4 后台执行端集成（`apps/job-worker`）
- `apps/job-worker/src/config/env.ts`：补充 `MODEL_CREDENTIAL_SECRET`、`MODEL_RUNTIME_WEBHOOK_BASE_URL`（可选）。
- `apps/job-worker/src/worker-app.ts`：
  - 使用下沉后的 `@lingshu/core-domains/catalog-pricing` 与 `@lingshu/model-runtime` 导出的共享薄适配器（`createModelBillingAdapter`、`createModelFileResolverAdapter`、`createModelMediaStorageAdapter`）装配运行时端口，零 `apps/*` 互引、零代码复制；
  - 注册 993 `model_runtime/generated_media` 与 `model_runtime/generated_audio` 场景；
  - 构造 `createModelRuntime(...)`，将 `model-runtime.poll-async-job` 注册进 `asyncWorkloadHandlers`（并发度 5，避免单进程流式转存过多大视频；入队固定 `attempts: 1`），将 `model-runtime.reconcile-stale-async-jobs` 注册进 `maintenanceHandlers`。

#### 2.3.5 管理端 `/llm-gateway` UI 扩展（`apps/web-admin`）
严格遵循 [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md) 与 [静态原型](../spec/prototype/index.html)，100% 复用 `@lingshu/ui`（`Tabs`、`DataTable`、`Drawer`、`Modal`、`Button`、`SelectInput`、`Input`、`Textarea`、`Switch`、`FileUploader`、`StatusBadge`、`MetricCapsule`、`Surface`、`Text`、`Heading`），零原生表单控件（含严禁 `<input type="file">`）、零紫色、零十六进制：
- `LlmGatewayPage.tsx`：顶层 Tab 扩展为 4 项（`运行纵览 / 异步任务 / 路由策略 / 渠道与模型`），在途任务数 > 0 时「异步任务」标签展示轻数字徽章；移除/不设独立全模态试跑顶栏入口，上下文试跑时将目标模型的 `configJson` 一并传入 `ModelPlaygroundDrawer`。
- `AsyncJobsTab.tsx` + `AsyncJobDetailDrawer.tsx`（新建）：
  - 筛选栏：状态、能力类型、租户/作业号搜索；
  - 宽表操作列 `sticky: 'right'`：查看详情、重新发起（仅终态 `FAILED`/`TIMEOUT`）、释放预扣（非终态，弹 `Modal` 展示 `COPY-02` 二次确认，主按钮文案「确认释放预扣」）；
  - 640px 详情抽屉：竖向状态时间轨、**结构化键值列表渲染的脱敏输入参数卡与成本明细（严禁裸 `JSON.stringify`）**、COS 成品原位预览（图片 `<img>` / 视频 `<video controls>` / 音频 `<audio controls>` / 转写分句列表）、规格倍率与等宽数字 `tabular-nums`。
- `OverviewTab.tsx` & `InvocationDetailDrawer.tsx`：新增「异步任务成功率（近 24h）」「在途异步任务」快链（点击切至「异步任务」Tab 并过滤在途态）及能力成本分布；调用详情抽屉新增「关联异步作业」跳转链接与「规格计费倍率」行。
- `ProvidersAndModelsTab.tsx` & `ModelAssetFormDrawer.tsx`：渠道/模型筛选支持 4+1 类型（`realtime_voice` 显式标「预留」并禁用「试跑」附 `COPY-05` 提示）；模型表单输入或同步上游模型 ID 时自动匹配 `modelPresetSpecs` 预填规格与音色清单，将 `VoiceCatalogEditor.tsx`（纯 `@lingshu/ui` 组合，支持增删改音色与 `allowCustomVoiceId` 开关）与 `BpsMultiplierEditor.tsx`（以直观倍率如 `1.5x` 录入、底层存整数 `15000 bps`）拆分为独立组件文件以守住单文件 ≤ 300 行红线。
- `RoutingProfileFormDrawer.tsx`：资源池选项追加「媒资异步专用通道（`media_async`）」+ 4 档套餐并发；图像/视频策略条件展示「生成成品自动安全复检」开关（`COPY-07`）；语音合成策略条件展示「允许跨渠道回退默认音色」开关（`COPY-08`）。
- `ModelPlaygroundDrawer.tsx`：保持 720px 上下文唤起范式，按目标模型 `modelType` 与 `configJson` 渲染 4 个独立子面板组件（拆出 `playground/ImageGenPlayground.tsx`、`VideoGenPlayground.tsx`、`AsrPlayground.tsx`、`TtsPlayground.tsx`，控制单文件 ≤ 300 行），其中 `VideoGenPlayground`（首尾帧）与 `AsrPlayground`（本地音频）直接复用 `@lingshu/ui` 的 `FileUploader` 组件，不支持的能力字段自动隐藏；提交异步任务后展示竖向进度轨并支持「关闭抽屉，后台继续」（`COPY-06`）。

#### 2.3.6 L3 防逃逸门禁扩展（`scripts/check-constraints.mjs`）
在规则 9 `VENDOR_ENDPOINT_REGEX` 与 `MODEL_SDK_IMPORT_REGEX` 中追加拦截：
- 域名/端点：`openspeech\.bytedance\.com`、`api\.klingai\.com`、`api\.minimax\.chat`、`dashscope\.aliyuncs\.com\/api\/v1\/services\/(?:aigc|audio)`、`open\.bigmodel\.cn\/api\/paas\/v4\/(?:videos|images|audio)`；
- 专用 SDK：`@volcengine/openapi`、`@alicloud/dashscope`、`elevenlabs`、`@elevenlabs/`、`kling-sdk` 等（仅允许 `packages/model-runtime` 引用）。

### 2.4 供评审的代码设计（for review check）

本次涉及跨 6 个子系统的核心状态机、Schema、万分比计量纯函数、SSRF 流式转存与接口抽象，为保证主文阅读流畅，完整代码设计骨架拆分至同目录代码附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**，包含以下 5 个评审重点模块：

| 评审模块 | 对应文件/符号（拟新增/变更） | 核心评审关注点 | 附录链接 |
|---|---|---|---|
| 1. 共享契约与模型配置 Schema | `packages/shared/src/model-runtime.ts`、`packages/db/src/schema/model-runtime.ts` | 4+1 类型/10 协议 1:1 映射、5 类 `config_json` 强校验、0015 迁移与 `FORCE RLS` | [模块 1](CODE_DESIGN.md#模块-1共享契约与模型配置-schema) |
| 2. 规格倍率万分比换算与 TTS 计数 | `packages/model-runtime/src/domain/media-metering.ts` | `BigInt` 零浮点误差向上取整、`cjk_double` 汉字×2 与 SSML 剔除 | [模块 2](CODE_DESIGN.md#模块-2规格倍率万分比换算与-tts-双口径计数) |
| 3. 范式 B 异步作业引擎与互斥轮询 | `packages/model-runtime/src/core/async-job-engine.ts` | 幂等提交、仅 Submit 阶段 Failover、Redis 锁互斥查单、Webhook 零信任唤醒、三态取消口径 | [模块 3](CODE_DESIGN.md#模块-3范式-b-异步作业引擎与互斥轮询状态机) |
| 4. SSRF 防护与 993 流式转存 | `packages/model-runtime/src/domain/ssrf-guard.ts`、`packages/core-domains/src/file/file.service.ts` | DNS 多记录私网 IP 阻断、手控重定向二次校验、流式字节限流管道（< 32MB 内存） | [模块 4](CODE_DESIGN.md#模块-4ssrf-防护与-993-cos-流式转存) |
| 5. 协议驱动接口与语音同步通路 | `packages/model-runtime/src/protocols/{image,video,asr,tts}-driver.ts`、`src/capabilities/speech.ts` | 同步/异步资源池分流、BR-09 跨渠道音色保护、`realtime_voice` 501 拦截 | [模块 5](CODE_DESIGN.md#模块-5协议驱动接口与语音同步通路) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **上游厂商异步接口超时无响应或 BullMQ 延迟任务丢失** | 作业永久停留在 `RUNNING`，租户 995 Hold 无法释放造成资金锁定 | `renewHold` 严格受模态 `maxLifetimeSeconds` 上限约束（生图/合成 10m、视频/转写 30m）；5 分钟守护任务 `reconcile-stale-async-jobs` 自动对失联作业补队、对超期作业置 `TIMEOUT` 并全额释放 Hold | PG + Redis 真机集成测试（AC-07） |
| **Webhook 唤醒与定时轮询并发命中同一作业或 300MB 转存耗时超 60s** | 重复下载转存 COS 或双次触发 `settleCommit` / 回调 | 轮询入口通过 `DistributedLockPort.acquire(..., { ttlMs: 60_000, waitTimeoutMs: 0, autoRenew: true })` 加锁并启用 Watchdog 自动续期 + DB 状态跃迁 CAS 条件更新 + 995 `settleCommit` 幂等键三重防护 | 并发查单与长耗时续锁集成测试（AC-02） |
| **恶意或异常厂商返回内网地址 / DNS Rebinding / 1GB 超大文件临时 URL** | SSRF 探测内网元数据服务或打爆 Worker 内存 OOM | `ssrf-guard` 剥离 IPv6 方括号并覆盖完整 `fe80::/10`，通过 Node 原生 `node:https`/`node:http` 自定义 `lookup` 固定已校验 IP 消除 DNS Rebinding（零新增依赖），禁用自动重定向逐跳二次校验；流式 `Transform` 实时计字节超限立即 `destroy`；COS 分片流式上传控制堆内存增量 < 32MB 且异常自动 `AbortMultipartUpload` | SSRF 单测（含 `[::1]` / `fe81::` / 重定向）+ 大文件流式内存断言（AC-06 / NFR-03） |
| **上游已受理运行中但厂商不支持取消，用户取消后白嫖** | 平台已付上游云账单但提前退还租户积分导致资损 | 落 `cancel_requested = true` 停止推送业务完成事件，但后台继续追踪至厂商终态；上游失败则释放 Hold，上游成功则正常 Commit 并保留 COS 成品（BR-08） | 取消状态机集成测试（AC-07） |
| **管理端新增 4 种试跑形态与异步任务表引发 UI 规范回归** | 违反零紫色/零原生控件/零裸枚举门禁或 a11y 缺陷 | 100% 复用 `@lingshu/ui` 原语；表单驱动完全来自 `MODEL_TYPE_MANIFEST` 与 `config_json`；实施收尾强制运行 `pnpm check:constraints` + `web-design-guidelines` 离线逐行审计 | `pnpm check:constraints` + 浏览器真库走查 + 审计报告（AC-10 / AC-11） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 既有 979/978 模型资产与调用方（`llm`/`embedding`/`rerank`/`ocr`/`moderation`） | **100% 向后兼容**：`model_routing_profiles` 与 `model_invocation_logs` 新增列均带默认值或可空，既有 5 类 `ModelType` 与 13 类协议契约不变 | 无 breaking change | 先执行迁移 `0015`，再滚动发布 `apps/job-worker` → `apps/api` → `apps/web-admin` |
| `apps/api` 与 `apps/job-worker` 共享 `catalog-pricing` | **内部包重构兼容**：`packages/core-domains/catalog-pricing` 导出同构接口，`apps/api` 路由与外部 HTTP 契约零变更 | 无对外 breaking change | 同批次 Monorepo 构建发布 |
| 未配置 `MODEL_RUNTIME_WEBHOOK_BASE_URL` 的本地/内网环境 | **100% 兼容**：自动退化为纯 BullMQ 阶梯延迟轮询，无需公网域名即可跑通全链路 | 无 | 无需额外配置 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、错误码、队列与数据库迁移 `0015`** | FR-07, FR-12, FR-13, BR-01, DR-01, DR-03, DR-08 | 修改 `packages/shared/src/{model-runtime,ids,errors,jobs,tenant}.ts`（含 `TenantEntitlements.mediaAsyncConcurrency`）；修改 `packages/db/src/schema/model-runtime.ts`（含 `plan_code`、`actor_role`）；新增 `packages/db/src/repositories/model-async-job.repository.ts`、`packages/db/migrations/0015_model_runtime_async_media_speech.sql` | 无 | 迁移在本地 PG17 幂等执行通过；`pnpm check:constraints` SQL 与 T1/T2 门禁全绿；覆盖 AC-09 RLS 测试 |
| **T2：`catalog-pricing` 最小下沉与 993 COS 流式转存扩展** | D1, D3, FR-02, FR-13, DR-06 | 新增 `packages/core-domains/src/catalog-pricing/*`；修改 `packages/core-domains/package.json`、`apps/api/src/modules/catalog-pricing/*`；修改 `packages/core-domains/src/infra/storage/{storage-provider.port,tencent-cos.adapter}.ts`（含 Multipart 异常 `AbortMultipartUpload`）、`packages/core-domains/src/file/file.service.ts`（`ingestServerStream` 跳前端权限校验 + 幂等键） | T1 | 现有 985/993 集成测试全绿；新增流式上传单测验证堆内存增量 < 32MB 与异常分片中止 |
| **T3：领域纯函数（倍率换算、TTS 计数、SSRF 守卫、19 组模型预设）** | D6, FR-02, FR-06, FR-08, FR-09, DR-04 | 新增 `packages/model-runtime/src/domain/{media-metering,ssrf-guard}.ts`、`packages/model-runtime/src/protocols/model-preset-specs.ts`；修改 `packages/model-runtime/src/protocols/presets.ts` | T1 | 纯函数单测 100% 覆盖 AC-04、AC-06 SSRF（含 `[::1]`、`fe80::/10`、Pinned IP 防 Rebinding）与 19 组预设匹配 |
| **T4：4 组协议驱动（9 类可执行 + `realtime_ws` 预留）** | FR-03 ~ FR-07 | 新增 `packages/model-runtime/src/protocols/{image-driver,video-driver,asr-driver,tts-driver}.ts`、`packages/model-runtime/src/capabilities/realtime-voice.ts` | T3 | 协议报文与错误映射单测全绿；`realtime_voice` 恒抛 `501`（AC-09） |
| **T5：范式 B 异步作业引擎、共享适配器下沉、语音同步通路与资源池分流** | D1, D2, D4, D5, FR-01 ~ FR-06, FR-08, DR-01 ~ DR-06 | 新增 `packages/model-runtime/src/core/{async-job-engine,completion-registry}.ts`、`packages/model-runtime/src/capabilities/{media,speech}.ts`、`packages/model-runtime/src/adapters/{model-billing,model-file-resolver,model-media-storage}.adapter.ts`；修改 `packages/model-runtime/src/core/candidate-planner.ts`（补齐 `media_async` 套餐分档与企业覆写）、`src/{types,index}.ts` | T2, T3, T4 | 真机 PG + Redis 集成测试覆盖 AC-01 ~ AC-08，且显式包含：① `PRO` 租户套餐折扣终态一致性测试；② 5 并发同 `idempotencyKey` 压测（上游仅调 1 次、Hold 仅 1 笔）；③ `enqueuePollJob` 抛错后 `reconcile` 补队自愈测试；④ `image_openai` 429/5xx 方案 A 容灾与 `RUNNING` 超时不重跑测试 |
| **T6：`apps/job-worker` 处理器装配与 `apps/api` Webhook / 管理端接口** | FR-01, FR-09 ~ FR-11, FR-13, DR-06 | 修改 `apps/job-worker/src/{config/env,worker-app}.ts`；新增 `apps/api/src/modules/model-gateway/model-runtime-webhook.routes.ts`；移除 `apps/api/src/modules/model-gateway/{model-billing,model-file-resolver}.adapter.ts` 改为复用 `@lingshu/model-runtime` 共享适配器；修改 `apps/api/src/modules/model-gateway/{model-gateway.routes,model-gateway.service}.ts`、`apps/api/src/app.ts` | T5 | API + Worker 端到端真机集成测试通过（含 Webhook 验签、retry/release-hold 审计日志、4 形态试跑接口） |
| **T7：管理端 `/llm-gateway` 全模态与异步任务 UI + 离线逐行审计** | UI-01, FR-09 ~ FR-11, DR-07 | 修改 `apps/web-admin/src/api/model-gateway-api.ts`、`apps/web-admin/src/pages/llm-gateway/{LlmGatewayPage,OverviewTab,InvocationDetailDrawer,ProvidersAndModelsTab,ModelAssetFormDrawer,RoutingProfileFormDrawer,ModelPlaygroundDrawer}.tsx`；新增 `AsyncJobsTab.tsx`、`AsyncJobDetailDrawer.tsx`、`VoiceCatalogEditor.tsx`、`BpsMultiplierEditor.tsx`、`playground/{ImageGen,VideoGen,Asr,Tts}Playground.tsx`（复用 `FileUploader`，禁裸 `JSON.stringify`） | T6 | 前端单测 + 本地真库浏览器走查 AC-10 / AC-11；执行 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计清零 P0/P1 |
| **T8：L3 防逃逸门禁扩展与全仓收尾验收** | FR-14, NFR-04 | 修改 `scripts/check-constraints.mjs` | T1 ~ T7 | `pnpm check:constraints` 全绿；双端构建与受影响模块真机集成测试全绿 |
