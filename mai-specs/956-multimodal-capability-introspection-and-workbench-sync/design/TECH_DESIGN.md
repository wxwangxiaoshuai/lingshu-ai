# 全模态能力自省与 Agent 工作台端到端联动 技术方案

> Feature：956 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-14 复评补强版） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@11c33b2` | 状态：已按 Design Review F-01~F-09 修订（复评通过）

[返回需求简报](../BRIEF.md) · [查看代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案严格承接 [spec/PRD.md](../spec/PRD.md) 的全部功能需求（FR-01 ~ FR-12）、UI 交互规格（UI-01 ~ UI-02）、业务规则（BR-01 ~ BR-12）、非功能约束（NFR-01 ~ NFR-05）与 11 项验收标准（AC-01 ~ AC-11）。

- **必做范围**：
  1. `@lingshu/model-runtime` 确定性有效能力自省引擎 `resolveEffectiveCapabilities(profileKey)`（FR-01, AC-01）。
  2. 商家端去工作台化能力契约下发接口 `GET /api/v1/merchant/agent/capabilities?agentCode=...` 与脱敏 DTO（FR-02, AC-02）。
  3. 商家端输入区动态渲染统一附件入口、独立 `iconOnly` 录音按钮与 `AudioRecorderBar`、三态深度思考按钮、Queue/Steer 边界、草稿标红防呆与已发送气泡多模态附件展示（FR-03, FR-04, FR-07, UI-01, UI-02, AC-03 ~ AC-05, AC-11）。
  4. `chat_attachment` 场景白名单扩展音视频，及 `POST /messages` 最前置积分预检 + 模态契约强校验 + 纯附件直发，新增失败 Turn 原位重试端点 `POST /agent/turns/:turnId/retry`（FR-09, FR-10, BR-04, BR-07, BR-12, AC-06, AC-09）。
  5. `agent-worker` / `agent-runtime` 输入物化管线（本地零成本提取 + 8K 内联/指针分流 + 扫描件/音频/图片 BRIDGE + 解析缓存 + NATIVE 多轮分级保留 + 双轨 SSE `tool.progress` 聚合进度 + `AbortSignal` 取消止损 + 计费归因）（FR-05, FR-06, AC-07 ~ AC-09）。
  6. `agent-runtime` 动态上下文窗口 Compaction 阈值、`enableThinking` 按 `thinkingPolicy` 归一化透传（修复 `always_on` 丢弃 `reasoning-delta` 隐患）及 955 `affinityKey` 预留透传（FR-08, FR-11, FR-12, AC-10）。
- **明确不做**：工作台切员工控件与 954 独立员工页路由、955 粘滞路由实现、WebRTC 实时语音对讲、视频 BRIDGE 抽帧、桌面端录音采集、管理端策略页二次改造。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **SSOT 复用优先，零硬编码漂移**：四模态规则、默认单文件上限、MIME 白名单、`EffectiveModalityStatus` 与 `AgentCapabilitiesDto` 统一收口于 `packages/shared`，被 `file-scene-policy.registry.ts`、`model-runtime`、`apps/api`、`agent-worker` 与 `apps/web-merchant` 共同消费。
2. **复用 958/961 现有底座，不造平行管道**：能力自省复用 `configCache`（Redis 版本号 + 5s L1）与 `circuitBreaker`（Redis Hash）；进度推送直接复用 961 预览轨 `tool.progress`；失败原位重试复用 961 Durable Turn 的 `alreadyHasUserMessage` 幂等性。
3. **四重多租户隔离与逾额预检最前置**：新增解析缓存表强制携带 `tenant_id`、无物理外键 DDL、全中文注释，所有读写通过 `createTenantScope(tx, tenantId)` 显式过滤；`POST /messages` 与 `POST /turns/:turnId/retry` 均严格保持「积分余额只读预检」最前置。
4. **UI 零紫色、零原生控件、工作台零抽屉**：遵循 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `docs/design/lingshu-design-v4.html`，新增 `AudioRecorderBar` 下沉至 `packages/ui` 并登记管理端画廊 `registry.ts`，所有色值/圆角/等宽数字/动效严格走 `packages/ui/src/tokens.css` 语义 Token，交付前执行 `pnpm check:constraints`（U1–U5、U7/U8）与 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart LR
    subgraph Web["apps/web-merchant + packages/ui"]
        Hook["useAgentCapabilities(agentCode)"]
        Comp["WorkbenchComposer + AudioRecorderBar"]
        Feed["WorkbenchMessageFeed + StepRail"]
    end

    subgraph Api["apps/api (商家 BFF)"]
        CapApi["GET /merchant/agent/capabilities"]
        MsgApi["POST /merchant/agent/sessions/:id/messages"]
        RetryApi["POST /merchant/agent/turns/:turnId/retry"]
        FileApi["POST /merchant/files/presign (音视频白名单)"]
    end

    subgraph Runtime["packages/model-runtime"]
        Intro["resolveEffectiveCapabilities(profileKey)"]
        Cache["configCache(5s L1+Ver) + circuitBreaker"]
        Modalities["chat.stream / speech.transcribe / ocr.parse"]
    end

    subgraph Worker["apps/agent-worker + packages/agent-runtime"]
        Prep["engine-prepare (动态 Compaction + 思考归一化)"]
        Mat["InputMaterializer (本地提取 / NATIVE / BRIDGE)"]
        Loop["step-loop (enableThinking + affinityKey)"]
        ReadTool["read_attachment (优先读解析缓存)"]
    end

    subgraph Store["PG + Redis + COS"]
        ParseTbl["storage_file_parse_caches (PG)"]
        RedisCache["Redis 热缓存 + Session Live SSE"]
        Cos["COS 私有对象存储"]
    end

    Hook --> CapApi --> Intro --> Cache
    Comp --> FileApi --> Cos
    Comp --> MsgApi
    Feed --> RetryApi
    MsgApi -->|最前置余额预检+契约校验| Intro
    RetryApi -->|最前置余额预检+原位重置QUEUED| Intro
    Prep --> Intro
    Prep --> Mat
    Mat <--> ParseTbl
    Mat <--> RedisCache
    Mat --> Modalities
    Mat -->|tool.progress| RedisCache --> Feed
    Prep --> Loop --> Modalities
    ReadTool <--> ParseTbl
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：BRIDGE 解析缓存介质与 TTL** | **PG 轻量持久化表 `storage_file_parse_caches` + Redis 24h 热缓存（MVP 延后 COS 旁路，采纳 F-08）**。解析正文统一直存 PG `parsed_text`（依赖 PG TOAST 自动压缩与行外存储，设 2MB 安全截断上限 + `char_count` 记录原文字符数）；Redis 仅缓存 ≤ 64KB 热结果保证命中 < 10ms（NFR-02 ≤ 100ms），超 64KB 直接走 PG，且 `read_attachment` 可直接复用缓存翻页查阅扫描版 PDF | 代价：新增 1 张 PG 表与迁移脚本；超大文本（> 2MB）做截断并保留 `char_count` 提示。<br>备选：PG + COS 双介质旁路（MVP 过度设计，延后至单租户超大 OCR 文本导致 PG 膨胀时再按需开启）；纯 Redis（7 天过期后跨会话复用会重复扣费） | 已采纳 F-08 减法方案，待复评确认 | [2.1.1](#211-数据结构设计)、[CODE_DESIGN §2](CODE_DESIGN.md#2-解析缓存表与仓储) |
| **D2：能力自省缓存策略** | 复用 `configCache.getSnapshot()`（5s L1 + Redis 版本号）+ 仅对桥接策略链活跃模型并发查 `circuitBreaker.isAllowingTraffic(modelKey, cooldownSeconds)`（2s 微缓存），不新增 Pub/Sub 失效通道 | 代价：熔断状态最多延迟 2s 反映到前端提示（后端执行实时直查熔断器）。<br>备选：每次无缓存直查 Redis（高并发下略增 Redis RTT） | 已对齐 NFR-01（≤50ms）与 AC-01 | [2.3.1](#231-packagesmodel-runtime有效能力自省引擎)、[CODE_DESIGN §1](CODE_DESIGN.md#1-能力自省引擎) |
| **D3：失败 Turn 原位重试机制** | 新增 `POST /api/v1/merchant/agent/turns/:turnId/retry`，事务内锁 Thread 并通过 `resetFailedTurnToQueued` 将 `FAILED` Turn 原位重置为 `QUEUED`（清空 `errorCode / finishedAt / leaseOwner / leaseExpiresAt`、重置 `retryCount = 0`、按需同步 `agent_threads.activeTurnId`）；Worker 侧依托 `alreadyHasUserMessage` 跳过重复写用户气泡，并在内存中从 `sequencedHistory` 排除当前 `turnId` 已落库的 `user/message` 避免发给 LLM 出现连续两条 `user` 消息（修正 F-01） | 代价：新增 1 个控制面路由与仓储方法，以及 `engine-prepare.ts` 历史过滤逻辑。<br>备选：前端调 `POST /messages` 重发（会违背 BR-07 产生重复用户气泡） | 已闭环 F-01、BR-07 与 AC-09，待复评确认 | [2.1.3](#213-接口设计)、[2.3.4](#234-appsagent-worker-与-packagesagent-runtime输入物化动态窗口与思考透传)、[CODE_DESIGN §4](CODE_DESIGN.md#4-消息入口门禁与失败-turn-原位重试) |
| **D4：音视频真实时长兜底校验** | Worker 物化阶段采用**纯 TypeScript 轻量媒体容器头解析**（MP4/MOV `mvhd`、WAV RIFF、MP3、OGG、WebM）拦截超限文件，解析不出时由 ASR 返回的 `durationMs` 二次校验 | 代价：对极少数非标准流式容器依赖二次兜底。<br>备选：引入 `ffprobe` 二进制（增加容器镜像体积与进程开销，违背克制依赖铁律） | 已对齐 BR-08 三层校验，待评审确认 | [2.3.4](#234-appsagent-worker-与-packagesagent-runtime输入物化动态窗口与思考透传) |
| **D5：多附件 `tool.progress` 聚合协议** | 复用既有 `SessionLivePreviewFrame`（`tool.progress`），约定固定 `step: 'input_materialize'`，在 `data` 扩展可选 `details?: readonly MaterializeProgressItem[]`（向后兼容旧端），多附件聚合为 1 个可展开步骤节点 | 代价：需在 `packages/shared/src/realtime.ts` 扩展 1 个可选字段。<br>备选：每附件发独立 `step`（违背 UI-02 防刷屏要求） | 完全向后兼容，待评审确认 | [2.1.3](#213-接口设计)、[CODE_DESIGN §5](CODE_DESIGN.md#5-输入物化管线与多轮分级保留) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

##### A. 新增 PG 表：`storage_file_parse_caches`（`packages/db/src/schema/storage.ts`）

严格遵循 `02-database-rls.md`：**无物理外键 DDL**、逻辑外键加租户复合索引、全表与全字段中文 `COMMENT`、必填 `tenant_id`。

```mermaid
erDiagram
    storage_files ||--o{ storage_file_parse_caches : "逻辑关联 (tenant_id, file_id)"
    storage_file_parse_caches {
        text id PK "主键：带前缀 fpc_ 的 ULID"
        text tenant_id "租户ID（逻辑外键，必填）"
        text file_id "关联文件ID（storage_files.id，逻辑外键）"
        text modality "解析模态：image | audio | document"
        text bridge_strategy_version "桥接策略版本指纹（含策略链与模型配置哈希）"
        text parse_source "解析来源：local_extract | bridge_asr | bridge_ocr | bridge_vision"
        text parsed_text "解析正文（直存 PG TOAST，安全截断上限 2MB）"
        integer char_count "解析正文原文总字符数（超 2MB 截断时保留原值）"
        integer duration_ms "音频实际时长（毫秒，可空）"
        integer page_count "文档总页数（可空）"
        text summary_preview "前段摘要（<=600字，供超长文档指针注入）"
        timestamptz created_at "创建时间(UTC)"
        timestamptz updated_at "更新时间(UTC)"
    }
```

- **索引设计**：
  - 唯一索引 `uq_file_parse_cache_tenant_file_ver`：`UNIQUE (tenant_id, file_id, bridge_strategy_version)`（跨租户绝对隔离，策略升级自动不命中）。
  - 普通索引 `idx_file_parse_cache_tenant_file`：`(tenant_id, file_id)`（支持文件删除时清理关联缓存及 `read_attachment` 快速查最新解析结果）。
- **Redis 热缓存 Key**（新增于 `packages/shared/src/tenant.ts` 的 `RedisKeys`）：
  - `ls:{tenantId}:agent:parse_cache:{fileId}:{bridgeStrategyVersion}`，TTL `86_400s`（24h），值存轻量 JSON（`parsedText` ≤ 64KB 时内联完整正文；超 64KB 不进 Redis，直接命中 PG TOAST 读取）。
- **后续演进触发条件（F-08 延后记录）**：若后续出现单租户持续产生超大 OCR/转写文本（> 2MB）导致 PG 磁盘明显膨胀时，再通过新增可空 `cos_object_key` 列开启 COS 旁路存储。

##### B. 共享契约 SSOT（`packages/shared/src/multimodal-capabilities.ts`，导出于 `packages/shared/src/index.ts`）

- `EFFECTIVE_MODALITY_STATUSES` = `'OFF' | 'NATIVE' | 'BRIDGE' | 'DEGRADED'`
- `WORKBENCH_THINKING_CONTROLS` = `'HIDDEN' | 'LOCKED_ON' | 'TOGGLEABLE'`
- `CHAT_ATTACHMENT_MODALITY_DEFAULTS`：单一真源默认上限表（图片 `10MB`；音频 `25MB / 300s`；视频 `50MB / 120s`；文档 `20MB`；单条消息最多 `10` 个附件；全模态允许 MIME 映射），供 `file-scene-policy.registry.ts`、`model-runtime` 与前后端校验共用。
- `EffectiveCapabilities`（内部运行时对象，含 `profileKey`、`bridgeProfileKey`、`bridgeStrategyVersion`、`effectiveContextWindowTokens`、`thinkingPolicy`、`thinkingControl`、`modalities`）。
- `AgentCapabilitiesDto`（商家端脱敏 DTO，**严格剥离 `profileKey`、`modelKey`、厂商名、桥接策略键**，仅保留 `agentCode`、`policyFingerprint`、`maxAttachmentsPerMessage`、`modalities`（含 `status`、`allowedMimeTypes`、`maxSizeBytes`、`maxDurationSeconds?`、`degradedReason?`）、`thinkingControl`、`defaultThinkingEnabled`）。
- `ProjectedMessageAttachment`（扩展于 `ProjectedSessionMessage`）：`{ fileId, fileName, mimeType, modality, sizeBytes, durationSeconds? }`，支持历史用户消息气泡渲染可读文件名与缩略图/时长。

#### 2.1.2 数据流设计

##### 主链路：消息门禁 → 输入物化 → 动态窗口与思考透传 → 失败原位重试

```mermaid
sequenceDiagram
    participant U as 商家端工作台
    participant API as apps/api
    participant MR as model-runtime
    participant W as agent-worker / agent-runtime
    participant DB as PG / Redis / COS

    U->>API: POST /merchant/agent/sessions/:id/messages (content?, fileIds, attachmentMetas?, thinkingMode)
    API->>API: ① 租户鉴权(workspace.chat) + 会话可写/熔断检查
    API->>DB: ② 最前置门禁：积分余额只读预检 (signedNetAvailablePoints > 0)
    alt 余额不足或冻结
        API-->>U: 402/403 立即拦截（不校验附件、不入队）
    end
    API->>MR: ③ resolveEffectiveCapabilities(profileKey)
    API->>DB: 批量校验 fileIds 租户归属 + CONFIRMED + 模态/MIME/大小/声明时长
    API->>API: 按 thinkingPolicy 归一化 thinkingMode
    API->>DB: ④ 写入 agent_turns(QUEUED) + turn/state_changed，发 TurnWake
    API-->>U: 202 SendMessageReceiptDto

    W->>DB: 认领 Turn，创建 agent_run，若无 user/message 则落库
    W->>MR: resolveEffectiveCapabilities(profileKey)
    W->>W: 计算动态 maxHistoryTokens 与 effectiveEnableThinking
    W->>W: 输入物化 (有界并发=3, 透传 AbortSignal)
    alt 本地可提取(txt/md/csv/docx/xlsx/文字PDF)
        W->>DB: 零成本提取，<=8K 内联 / >8K 写缓存+注 read_attachment 指针
    else NATIVE 模态
        W->>DB: 签发短时读 URL / Base64，历史按分级窗口保留
    else BRIDGE 模态(音频/图片/扫描PDF)
        W->>DB: 查 Redis -> PG 缓存 (tenantId+fileId+bridgeStrategyVersion)
        alt 缓存命中
            W-->>U: SSE tool.progress (已完成 · 已复用历史识别结果)
        else 缓存未命中
            W->>W: 真实媒体头时长兜底校验
            W-->>U: SSE tool.progress (running 聚合进度)
            W->>MR: speech.transcribe / ocr.parse / chat.invoke (带 idempotencyKey + agentTrace)
            MR-->>W: 转写/识别文本 + billingSummary
            W->>DB: 写 PG + Redis 缓存，扣分计入 guard
            W-->>U: SSE tool.progress (done)
        end
    end
    alt 任一附件桥接失败或真实时长超限
        W->>DB: Turn 标 FAILED（写清晰中文原因），绝不调主 LLM
        W-->>U: SSE error + turn.state(FAILED) + 「重试发送」
        U->>API: POST /merchant/agent/turns/:turnId/retry
        API->>DB: 余额预检 + 原位重置 Turn 为 QUEUED（不产生新用户气泡）
    else 物化成功
        W->>DB: 写入轻量内部事件 attachment/materialized (ignorable=true, 供次轮历史投影零重复扣费)
        W->>W: compactHistoryIfNeeded(动态阈值，保留多模态文本 part) + applyMultimodalHistoryRetention
        W->>MR: chat.stream(enableThinking, affinityKey=sessionId, agentTrace)
        MR-->>U: 流式 reasoning-delta / text-delta
    end
```

#### 2.1.3 接口设计

##### 1. `GET /api/v1/merchant/agent/capabilities`（新增）
- **权限**：`requireMerchantAuth({ permission: 'workspace.chat' })`
- **Query**：`agentCode?: string`（缺省 `'orchestrator'`），`sessionId?: string`（可选，若传且有效则优先读该会话绑定的 `pinnedPresetVersion` 对应策略）
- **响应**：`200 ApiResult<AgentCapabilitiesDto>`（脱敏，绝不含 `profileKey/modelKey/provider/bridgeProfileKey`）。
- **错误码**：未知或无权访问的 `agentCode` 返回 `404 AGENT_PRESET_NOT_FOUND`。

##### 2. `POST /api/v1/merchant/agent/sessions/:sessionId/messages` 与 `PATCH /api/v1/merchant/agent/turns/:turnId`（变更）
- **`POST /messages` 请求体变更**（`SendMessageBodySchema`，位于 `apps/api/src/modules/agent/merchant-agent.routes.ts`）：
  - `content`: 允许空字符串，但通过 `.refine(v => v.content.trim().length > 0 || (v.fileIds?.length ?? 0) > 0)` 强制至少有文本或附件之一（BR-12）。
  - 新增可选 `attachmentMetas?: readonly { fileId: FileId; declaredDurationSeconds?: number }[]`（供前端上报 `<audio>/<video>` 探测到的时长，服务端校验不超限）。
- **两段式最前置门禁（BR-04）**：
  1. 鉴权 + 幂等 + 会话可写/熔断；
  2. **积分余额只读预检**（维持 L121-132 现有位置，严格早于任何附件查询）；
  3. 批量查 `storage_files`（一次 `IN` 查询替代原循环 `for` 逐条查库，遵循铁律 #11）：校验全部属于当前 `tenantId` 且 `CONFIRMED`（跨租户返回 `404 FILE_NOT_FOUND`）；再调用 `resolveEffectiveCapabilities(profileKey)` 校验每个附件的模态状态（`OFF`/`DEGRADED` 返回 `400 MODEL_CAPABILITY_MISMATCH` 并带中文提示）、MIME、大小、声明时长；
  4. 按策略 `thinkingPolicy` 归一化 `thinkingMode`（`off → 'AUTO'`、`always_on → 'DEEP'`、`user_controlled → input.thinkingMode ?? 'AUTO'`）。
- **`PATCH /agent/turns/:turnId`（`editQueuedTurn`）同步补齐门禁（修正 F-04）**：
  - 允许编辑排队中 Turn 的 `text` 与 `fileIds` 时，强制执行三项校验：① 非空校验（`text.trim().length > 0 || (fileIds?.length ?? 0) > 0`，兼容纯附件编辑）；② 若 `fileIds` 非空，先执行批量归属与 `CONFIRMED` 校验（跨租户/未确认返回 `404 FILE_NOT_FOUND`）；③ 复用 `resolveEffectiveCapabilities` + `validateAttachmentAgainstCapabilities` 强校验附件模态/MIME/大小/声明时长，杜绝先发纯文本入队再 `PATCH` 注入非法模态绕过 BR-04。
- **Steer 端点（`POST /agent/turns/:turnId/steer`）**：保持纯文本契约，不接受 `fileIds`（BR-11）。

##### 3. `POST /api/v1/merchant/agent/turns/:turnId/retry`（新增）
- **权限**：`requireMerchantAuth({ permission: 'workspace.chat' })`
- **语义**：对 `status === 'FAILED'` 的 Turn 执行原位重试（不生成新用户气泡，保留原 `turnId` 与 `user/message` 事件）。
- **前置门禁**：① **积分余额只读预检（最前置）**；② 租户归属与状态校验（非 `FAILED` 返回 `409 TURN_NOT_RETRYABLE`）；③ 从 `turn.inputSegmentsJson.flatMap(s => s.fileIds)` 提取去重 `fileIds`，若非空则复检当前有效能力契约（若当前策略已禁用该模态则返回 `400 MODEL_CAPABILITY_MISMATCH`）；④ 单租户事务内调 `agentThreadRepository.lockByIdForUpdate(tx, ctx.tenantId, threadId, sessionId)`，若 `thread.activeTurnId` 非空返回 `409 THREAD_BUSY`，否则调 `agentTurnRepository.resetFailedTurnToQueued`（清空 `errorCode / finishedAt / leaseOwner / leaseExpiresAt`、重置 `retryCount = 0`、刷新 `scheduledAt = now` 并同步置 `agent_threads.activeTurnId = turnId`），落库 `turn/state_changed(QUEUED)` 并触发 `publishSessionCommitted` + `publishTurnWake`。
- **响应**：`202 ApiResult<{ turnId: AgentTurnId; status: 'QUEUED' }>`。

##### 4. `tool.progress` 预览轨事件扩展（`packages/shared/src/realtime.ts`）
- 保持事件名 `tool.progress` 与既有 `{ step, status, summary }` 字段 100% 向后兼容，新增可选字段：
  ```ts
  readonly details?: readonly {
    readonly fileId: string;
    readonly fileName: string;
    readonly modality: ModalityKey;
    readonly status: 'running' | 'done' | 'failed';
    readonly cacheHit?: boolean;
    readonly summary?: string;
    readonly errorMessage?: string;
  }[];
  ```
- 前端步骤轨当 `step === 'input_materialize'` 且 `details.length > 1` 时聚合为 1 个可展开节点，单附件直显文件名与结果摘要（COPY-09 ~ COPY-11）。

##### 5. `packages/model-runtime` 能力契约增量
- `ModelRuntimeClient` 新增 `resolveEffectiveCapabilities(profileKey: string): Promise<EffectiveCapabilities>`。
- `ChatCommonRequest` 新增可选字段 `readonly affinityKey?: string`（956 仅透传 `sessionId`，供 955 粘滞路由消费）。
- `OcrParseRequest`、`AsrTranscribeRequest` 与 `AsrAsyncSubmitRequest`（`packages/model-runtime/src/types.ts`）新增可选字段 `readonly agentTrace?: AgentTraceLink`，并在 `packages/model-runtime/src/core/modality-pipeline.ts` 与 `async-job-engine.ts` 中透传落库至 `model_invocation_logs.agent_trace_json`（修正 F-03 #5）。

---

### 2.2 配置变更

无新增环境变量或独立配置中心。复用现有 `CHAT_ATTACHMENT_MODALITY_DEFAULTS` 常量（`packages/shared`），并在 `packages/core-domains/src/file/file-scene-policy.registry.ts` 与 `packages/core-domains/src/file/file.service.ts` 执行两项精确扩展（修正 F-05）：
- **扩展 `chat_attachment` 白名单**：
  - 新增音频 MIME：`audio/mpeg`, `audio/wav`, `audio/mp4`, `audio/x-m4a`, `audio/ogg`, `audio/webm`；
  - 新增视频 MIME：`video/mp4`, `video/quicktime`, `video/webm`；
- **按模态细分 `presign` / `confirm` 单文件上限（避免一刀切 50MB 放行超大图片/文档直传 COS）**：
  - `FileScenePolicy` 新增可选 `readonly maxSizeBytesByModality?: Partial<Record<ModalityKey, number>>`；`chat_attachment` 场景级 `maxSizeBytes` 兜底为 `50MB`，同时配置按模态上限（图片 `10MB` / 音频 `25MB` / 文档 `20MB` / 视频 `50MB`，直接引用 `CHAT_ATTACHMENT_MODALITY_DEFAULTS`）；`file.service.ts` 在 `presignUpload` 与 `confirmUpload` 中根据 `inferModalityFromMime(normalizedMime)` 优先取模态上限校验。
- **补齐 `MIME_TO_DEFAULT_EXT` 兜底扩展名**：在 `packages/core-domains/src/file/file.service.ts` 补齐 `'audio/mp4': 'm4a'`、`'audio/x-m4a': 'm4a'`、`'video/quicktime': 'mov'`。

---

### 2.3 分模块详细设计

#### 2.3.1 `packages/model-runtime`：有效能力自省引擎
- **新增文件**：`packages/model-runtime/src/core/capability-introspector.ts`
- **核心逻辑**：
  1. 从 `configCache.getSnapshot()` 取主策略 `profile`（未找到则抛 `MODEL_PROFILE_NOT_FOUND`）；
  2. 收集主链活跃节点（`fixedChainJson` / `fastChainJson` / `proChainJson` 中在 `assetsByKey` 活跃的资产），对 `ModelConfigJson` 联合类型做安全类型守卫收窄（`'contextWindowTokens' in a.configJson && typeof a.configJson.contextWindowTokens === 'number'`）后计算 `effectiveContextWindowTokens = min(contextWindowTokens ?? 128_000)`（无活跃节点回落 `32_000`）；
  3. 遍历四模态 `image / audio / video / document`：
     - `OFF` → `{ status: 'OFF' }`；
     - `NATIVE` → 检查主链是否存在具备对应 `MODALITY_TO_NATIVE_CAPABILITY[mod]` 的活跃模型且未全链熔断；可用返回 `NATIVE`，全链熔断返回 `DEGRADED`；
     - `BRIDGE` → 查 `bridgeProfileKey` 对应辅助策略，校验其存在、`status === 'ACTIVE'`、活跃链非空，并并发查 `circuitBreaker.isAllowingTraffic(modelKey, cooldownSeconds)`（传入策略/默认冷却秒数 `60`，修正 F-03 #4）；若至少 1 节点允许流量则返回 `BRIDGE`（附 `bridgeProfileKey` 与 `bridgeStrategyVersion`），否则返回 `DEGRADED` 及中文降级原因（COPY-03）；
  4. 按 BR-02 映射 `thinkingControl`：`off → 'HIDDEN'`、`always_on → 'LOCKED_ON'`、`user_controlled → 'TOGGLEABLE'`；
  5. 融合 `CHAT_ATTACHMENT_MODALITY_DEFAULTS` 与桥接模型配置（如 `AsrModelConfigSchema.maxSyncFileSizeBytes`）取较小值作为安全上限，避免前端放行但下游桥接拒收。
- **缓存**：进程内按 `snapshot.version + profileKey` 缓存 2 秒（短 TTL 兼顾熔断实时性与 NFR-01 ≤ 50ms）。

#### 2.3.2 `packages/db`：解析缓存表与批量附件仓储
- **Schema**：`packages/db/src/schema/storage.ts` 新增 `storageFileParseCaches` 表定义及对应 Drizzle 迁移 SQL（含全量 `COMMENT ON TABLE/COLUMN`，零外键 DDL）。
- **仓储**：新增 `packages/db/src/repositories/file-parse-cache.repo.ts`，全部使用 `createTenantScope(tx, tenantId)` 强制租户隔离（插入统一调用 `scope.insert(storageFileParseCaches, input).onConflictDoUpdate(...)`，自动锁定 `tenantId`，修正 F-03 #3）：
  - `findByFileAndVersion(tx: AnyDbTx, tenantId: TenantId, fileId: FileId, version: string)`
  - `findLatestByFile(tx: AnyDbTx, tenantId: TenantId, fileId: FileId)`（供 `read_attachment` 复用已解析文本）
  - `upsertCache(tx: AnyDbTx, tenantId: TenantId, input: UpsertFileParseCacheInput)`（`onConflictDoUpdate` 保证并发重试幂等）
- **批量查询补齐**：在 `packages/db/src/repositories/file.repository.ts`（修正 F-09 路径）补齐 `findConfirmedByIds(tx: AnyDbTx, tenantId: TenantId, fileIds: readonly FileId[])`（单次 `IN` 查询，消除 `agent.service.ts` 与 `snapshot` 的 N+1 查询）。

#### 2.3.3 `apps/api`：能力下发、消息门禁、排队编辑校验与原位重试
- **能力下发接口**：在 `apps/api/src/modules/agent/merchant-agent.routes.ts` 注册 `GET /agent/capabilities`，由 `agent.service.ts` 解析 `agentCode`（经既有 `presetResolver.resolve` 得 `modelProfileKey`），调 `modelRuntime.resolveEffectiveCapabilities(profileKey)` 并经纯函数 `toAgentCapabilitiesDto` 剥离全部内部字段后返回。
- **消息门禁**：升级 `agent.service.ts` `sendMessage`，保留积分余额只读预检最前置（L121），紧接着批量查询 `fileIds` 并用 `validateAttachmentAgainstCapabilities`（纯函数，放 `packages/shared` 与前端共享校验逻辑）强校验模态/MIME/大小/声明时长，同时按 `thinkingPolicy` 归一化 `thinkingMode` 后写入 `agent_turns.executionOptionsJson`。
- **排队编辑门禁（修正 F-04）**：升级 `agent-turn-control.service.ts` `editQueuedTurn`，校验文本/附件至少有一项非空，且当传入 `fileIds` 非空时复用同一套「批量归属 + `CONFIRMED` + `validateAttachmentAgainstCapabilities`」强校验。
- **原位重试（修正 F-01 / F-03 #2）**：在 `merchant-agent-turn.routes.ts` 注册 `POST /agent/turns/:turnId/retry`，由 `agent-turn-control.service.ts` 执行余额最前置预检 + 从 `turn.inputSegmentsJson` 提取 `fileIds` 复检当前策略 + 事务内 `agentThreadRepository.lockByIdForUpdate` + `agentTurnRepository.resetFailedTurnToQueued` 重置并同步维护 `agent_threads.activeTurnId`。
- **历史消息附件元信息回填**：在 `agent-session-snapshot.service.ts` 投影历史消息时，收集所有 `user` 消息的 `fileIds` 去重后做 1 次 `findConfirmedByIds` 批量查询，填充 `ProjectedSessionMessage.attachments`；同时确保内部事件 `attachment/materialized`（`ignorable: true`）被 UI 快照投影过滤不展示给用户。

#### 2.3.4 `apps/agent-worker` 与 `packages/agent-runtime`：输入物化、历史投影、动态窗口与思考透传
- **Worker 依赖装配（修正 F-06）**：
  - `apps/agent-worker/src/worker-app.ts` 与 `packages/agent-runtime/src/adapters/executor-facade.ts`（`AgentRunExecutorDeps`）显式注入 `redis`、`fileParseCacheRepo`（基于 `db`）及 `modelRuntime.resolveEffectiveCapabilities`，并将其装配给 `inputMaterializer`、`engine-prepare` 与 `read-attachment.tool.ts`。
  - `packages/agent-runtime/src/core/types.ts` 扩展 `CoreChatContentPart`，对齐 `model-runtime` 的 `ChatContentPart`（新增 `audio` / `video` / `file` 联合分支）；`packages/agent-runtime/src/core/plugin.ts` 的 `RunPluginContext` 新增 `effectiveEnableThinking: boolean`。
  - `packages/agent-runtime/src/adapters/read-attachment.tool.ts` 导出 `decodeAttachmentBuffer` 供 `input-materializer.ts` 复用，并注入 `fileParseCacheRepo` 读端口。
- **输入物化管线**（`packages/agent-runtime/src/adapters/input-materializer.ts`）：
  1. **批量拉取文件元信息**，按 `effectiveCapabilities` 分流：
     - **纯文本/文字版 Office/文字版 PDF**：调用既有 `decodeAttachmentBuffer` 零成本提取；PDF 判定有效非空白字符 ≥ 80 且均页 ≥ 20 为文字版，否则转入扫描版 PDF 分支；提取文本 ≤ 8,000 字符直接内联，> 8,000 字符写入 PG 解析缓存（`parse_source = 'local_extract'`，2MB 截断上限）并注入前 600 字摘要 + `read_attachment` 指针。
     - **NATIVE 模态**：图片/视频/文档生成 300s 签名读 URL，音频生成 Base64（`input_audio` 兼容 OpenAI-compat/Vercel Driver），并先做轻量容器头时长校验防超限。
     - **BRIDGE 模态**：
       - 先查 Redis 热缓存（≤ 64KB）→ 未命中查 PG `storage_file_parse_caches`；命中直接复用并推 `tool.progress(cacheHit: true)`；
       - 未命中时，音视频先做真实容器头时长兜底校验（超限立即抛 `AppError('MEDIA_DURATION_EXCEEDED', 400)` 中止）；
       - 按模态调 `modelRuntime.speech.transcribe`（≤ 60s 同步，> 60s ≤ 300s 走 `submitTranscribeJob` 轮询并监听 `AbortSignal`）、`modelRuntime.ocr.parse`（扫描版 PDF / OCR 图片）或 `modelRuntime.chat.invoke`（Vision 桥接图片），透传 `idempotencyKey`、`agentTrace`、`signal`；
       - 成功后写入 PG（TOAST 压缩，2MB 安全截断）+ Redis（≤ 64KB）缓存，按 8,000 字符阈值内联或指针化，并**在单附件完成时即刻调用 `guard.recordStepCredits(billingSummary.points, false)`**（修正 F-03 #1：字段为 `billingSummary.points`，且即刻记账保证中途取消也能归因部分消耗）。
  2. **有界并发、取消止损与错误透出（修正 F-06）**：
     - 多附件并发度固定 `3`，每次启动与回调均检查 `signal.aborted`；任一附件失败立即触发内部 `AbortController` 取消同批未完成桥接，先推送 `tool.progress(step: 'input_materialize', status: 'failed', details)`，再向上抛出带明确业务 `code` 与中文 `message` 的 `AppError`（如 `MEDIA_DURATION_EXCEEDED`、`ATTACHMENT_MATERIALIZE_FAILED`）；
     - `packages/agent-runtime/src/core/engine.ts` 的 `catch` 分支识别物化阶段业务 `AppError`，不再固定记为 `INTERNAL_ERROR`，而是保留其 `appErr.code` 与中文 `message`，经 SSE `error` 事件透出前端并以对应 `errorCode` 终结 Turn 为 `FAILED`，绝不调主 LLM。
  3. **`read_attachment` 增强**：`read-attachment.tool.ts` 在下载 COS 解码前先查 `fileParseCacheRepo.findLatestByFile(tenantId, fileId)`，命中（含扫描版 PDF OCR 结果或长音频转写文本）直接基于缓存文本响应 `meta/range/search`，实现零重复解析。
- **物化落账、历史投影与防双 `user` 重复（修正 F-01 & F-02）**：
  - **重试防双 `user` 消息（F-01）**：`engine-prepare.ts` 查得 `alreadyHasUserMessage === true` 时，在将 `projectHistoryWithSeqs(deps.loadedEvents)` 交给 `compactHistoryIfNeeded` 与 `assembleFiveLayerMessages` 前，**仅在内存中排除当前 `turnId` 对应的已落库 `user/message`**（不删除 PG 事实事件），保证发给主 LLM 的消息序列中仅保留当前轮唯一一条物化后的 `user` 消息。
  - **物化结果落账与历史投影（F-02）**：物化完成后、首次调主 LLM 前，经 `pushEvent` 与 `durableStore.commitMilestone` 写入轻量内部事件 `attachment/materialized`（`ignorable: true`，UI 忽略不渲染），记录 `{ turnId, items: [{ fileId, fileName, modality, mode: 'INLINE' | 'POINTER' | 'NATIVE', inlineText?, summaryPreview?, charCount? }] }`。
  - 扩展 `packages/agent-runtime/src/core/session-format.ts` 的 `projectHistoryWithSeqs` 与 `SequencedChatMessage`：
    1. 投影历史 `user/message` 时透出 `turnId` 与 `fileIds`（挂于 `SequencedChatMessage.meta`），并按 `turnId` 自动合并关联的 `attachment/materialized` 内容（内联转写/识别文本或 `read_attachment` 指针），使第 2 轮及后续追问天然携带第 1 轮转写内容且**零重复查缓存、零重复扣费**；
    2. 保留的 `fileIds` 元信息供 `context.ts` 的 `applyMultimodalHistoryRetention(historyMessages, attachmentMetaMap, signUrlFn)` 执行 NATIVE 分级保留：倒序扫描历史 `user` 消息，音频/视频全部折叠为轻量占位文本；原生文档折叠为 `read_attachment` 指针；图片仅保留最近 2 轮且累计最多 4 张原图（按需刷新签名 URL），其余折叠为 `[历史图片：{fileName}]`。
- **动态 Compaction（含多模态文本保留，修正 F-09）与 `enableThinking` / `affinityKey`**：
  - `engine-prepare.ts` 调 `capabilityIntrospector` 获取 `effectiveContextWindowTokens` 与 `thinkingPolicy`；
  - 动态阈值：`computeDynamicCompactionBudget(win) = clamp(Math.floor(win * 0.65), 16_000, 160_000)`，传入 `compactHistoryIfNeeded`；
  - `packages/agent-runtime/src/core/compaction.ts`：压缩非 `string` 多模态消息时，提取并保留其中 `text` part 的用户指令文字，仅将非文本媒体 part 折叠为轻量占位（如 `[附件]`），避免整条替换为 `'[多模态消息]'` 丢失用户指令；
  - 归一化 `effectiveEnableThinking = resolveEffectiveEnableThinking(thinkingPolicy, scope.policy.thinkingMode)`，写入 `pluginCtx.effectiveEnableThinking`；
  - `step-loop.ts` 使用 `pluginCtx.effectiveEnableThinking` 透传给 `llmPort.stream` 并作为 `reasoning-delta` 放行条件（修复 `always_on` 丢失思考流问题），同步透传 `affinityKey: input.sessionId`。

#### 2.3.5 `packages/ui` 与 `apps/web-merchant`：动态工作台输入区、录音与步骤轨
- **`packages/ui` 新增 `AudioRecorderBar` 与扩展 `StepRail`（修正 F-07）**：
  - `packages/ui/src/ai/audio-recorder-bar.tsx`（导出于 `packages/ui/src/index.tsx`）：Props 包含 `elapsedSeconds`, `maxSeconds`, `warningThresholdSeconds = 10`, `uploading?`, `onCancel`, `onAttach`, `onSend`；严格复用 `Button`、`Text`、`Surface` 与 `tokens.css`（脉动语义点、`@utility num` 等宽计时 `00:12 / 05:00`、最后 10 秒柔切 `--color-warning`、`prefers-reduced-motion` 兜底）；
  - `packages/ui/src/surfaces.tsx`：扩展 `StepRailItem` 新增可选 `details?: readonly { id: string; label: string; status: 'running' | 'done' | 'failed'; summary?: string }[]`，当 `details.length > 1` 时渲染可展开/折叠的子项列表（单附件直显），满足 UI-02 防刷屏要求；
  - 上述 `AudioRecorderBar` 与 `StepRail` 多附件展开态均登记于 `apps/web-admin/src/gallery/registry.ts` `covers` 并在 `AiTeamSection.tsx` 增加状态矩阵样张与键盘测试（门禁 U5）。
- **`packages/ui` 扩展 `AiChatComposer` 与 `WorkbenchUserBubble`**：
  - `AiChatComposer` 新增 `allowEmptyTextSend?`、`recorderBar?`（存在时原地替代文本区与工具栏并锁定 Enter），`AiChatComposerCapsule` 新增 `tone?: 'default' | 'danger'`、`subtitle?`、`hint?`、`audioPreviewUrl?`（支持本地试听播放/暂停）；
  - `WorkbenchUserBubble` 升级 `attachments` 渲染：区分图片缩略图与音视频/文档紧凑条（图标 + 人类可读 `fileName` + 时长/大小，无文字时隐藏空文本占位）。
- **`apps/web-merchant` 联动改造（修正 F-07 & F-09）**：
  - 新增 `useAgentCapabilities(agentCode, sessionId?)`（独立于工作台页面，天然供 954 复用）：请求 `GET /api/v1/merchant/agent/capabilities`，窗口 `focus` / 会话切换自动刷新，提供 `loading / ready / error`，拉取失败不阻断纯文本发送。
  - 新增 `useAudioRecorder({ maxDurationSeconds, allowedMimeTypes })`：探测 `MediaRecorder` 与安全上下文，按 `audio/mp4` → `audio/webm;codecs=opus` → `audio/webm` 自适应编码，到限自动停止并 Toast 提示，取消/卸载立即 `track.stop()` 释放麦克风，复用 `useFileUpload` 上传。
  - 改造 `WorkbenchComposer.tsx` 与 `workbench-rules.ts`：
    - 扩展 `UploadedAttachmentItem` 增加 `sizeBytes: number` 与 `durationSeconds?: number`（对齐 `validateAttachmentAgainstCapabilities` 入参）；
    - 移除硬编码 MIME/大小常量，改用 `AgentCapabilitiesDto` 动态拼装 `accept`、Hover `Tooltip` 提示卡（含 `DEGRADED` 暖橙标签 COPY-03）、本地 `<audio>/<video>` 元数据时长预检；
    - 麦克风 `iconOnly` 按钮紧邻附件图标，音频不可用 / `Steer` 模式 / 不支持录音时隐藏或置灰；
    - 深度思考三态按钮严格按 `HIDDEN / LOCKED_ON / TOGGLEABLE` 渲染（`LOCKED_ON` 为带锁「深度思考」+ Tooltip COPY-04）；
    - 草稿防呆：契约刷新或 `DEGRADED` 时标红不兼容胶囊 + 顶部 `InlineCallout`（COPY-08）+「一键移除不兼容附件」，移除前禁用发送；`Steer` 模式存在草稿附件时提示切回排队模式；支持纯附件直发（BR-12）。
  - 改造 `WorkbenchMessageFeed.tsx`、`useWorkbenchController.ts` 与 `workbench-sse-reducer.ts`：
    - `useWorkbenchController.ts` 移除 `if (!content) return;` 阻断（改为 `!content && pendingFileIds.length === 0`），放行纯附件直发；
    - `useWorkbenchController.ts` 在 SSE `error` 事件处理时**保留 `streaming.turnId`**（不置空为 `''`），确保失败气泡的「重试发送」按钮能正确携带 `turnId` 调用 `POST /agent/turns/:turnId/retry`，并在收到 `turn/state_changed(QUEUED)` 时清除历史 `errorMessage`；
    - `workbench-sse-reducer.ts` 乐观消息去重除比对 `content` 外，同步比对排序后的 `fileIds`，防止连续发送纯附件消息（`content === ''`）时误匹配碰撞；
    - 消费 `tool.progress` 的 `details` 经 `StepRail` 渲染单附件直显 / 多附件可展开聚合步骤节点（COPY-09 ~ COPY-11）。

---

### 2.4 供评审的代码设计（for review check）

本次变更横跨 7 个子系统，关键接口签名、表结构、输入物化与状态转换代码骨架详见同目录附录 [**CODE_DESIGN.md**](CODE_DESIGN.md)：

| 模块 | 评审重点 | 附录锚点 |
|---|---|---|
| `@lingshu/model-runtime` | `resolveEffectiveCapabilities` 确定性推导、熔断降级、策略指纹哈希与 2s 微缓存 | [CODE_DESIGN §1](CODE_DESIGN.md#1-能力自省引擎) |
| `@lingshu/db` | `storage_file_parse_caches` Schema（零外键+中文注释）与 `createTenantScope` 租户隔离仓储 | [CODE_DESIGN §2](CODE_DESIGN.md#2-解析缓存表与仓储) |
| `@lingshu/shared` | `EffectiveCapabilities` / `AgentCapabilitiesDto` 脱敏转换、共享附件校验纯函数 | [CODE_DESIGN §3](CODE_DESIGN.md#3-共享契约与脱敏校验) |
| `apps/api` | `POST /messages` 两段式最前置门禁、`POST /turns/:turnId/retry` 事务级原位重置 | [CODE_DESIGN §4](CODE_DESIGN.md#4-消息入口门禁与失败-turn-原位重试) |
| `@lingshu/agent-runtime` / `agent-worker` | 输入物化有界并发管线、8K 内联/指针分流、NATIVE 多轮分级保留、动态 Compaction 与思考归一化 | [CODE_DESIGN §5](CODE_DESIGN.md#5-输入物化管线与多轮分级保留) |
| `@lingshu/ui` / `apps/web-merchant` | `AudioRecorderBar` 组件契约、`useAgentCapabilities` 降级与草稿不兼容防呆状态机 | [CODE_DESIGN §6](CODE_DESIGN.md#6-前端能力-hook-与录音组件契约) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：浏览器录音编码与后端 ASR 供应商不兼容**（如 Safari 产 `audio/mp4`、Chrome 产 `audio/webm`） | 录音上传后 ASR 桥接报错失败 | 前端按 `MediaRecorder.isTypeSupported` 优先探测与当前契约 `audio.allowedMimeTypes` 的交集编码；`chat_attachment` 白名单同步放行 `mp4/webm/ogg/m4a/wav/mp3` | 前端单测覆盖 Safari/Chrome MIME 协商 + 真机 ASR 联调 |
| **R2：长音频（60s–300s）同步 ASR 超限**（`speech.transcribe` 硬上限 60s） | 1–5 分钟语音触发同步 ASR 报错 | 物化管线按探测/声明时长自动路由：≤ 60s 走 `speech.transcribe`，> 60s 走 `speech.submitTranscribeJob` 异步轮询并透传 `AbortSignal` | `agent-worker` 集成测试覆盖短/长音频双分支 |
| **R3：`thinkingPolicy=always_on` 时 `step-loop.ts` 丢弃思考流** | 现有 L231 仅判断 `scope.policy.thinkingMode === 'DEEP'`，导致策略常开但用户未切换时无思考输出 | 改为统一消费归一化后的 `pluginCtx.effectiveEnableThinking`，并在 `POST /messages` 入口同步归一化 `thinkingMode` | `agent-runtime` 单测覆盖三档 `thinkingPolicy` × 用户开关组合 |
| **R4：多附件并发桥接时用户点击取消造成积分空耗** | 已派发的 ASR/OCR 继续执行并扣费 | 物化管线采用有界并发（3）并全程透传 Turn `AbortSignal`，取消后立即中止未启动与进行中的下游请求，不再继续进入主 LLM | `agent-worker` 取消止损集成测试（AC-09） |
| **R5：跨租户缓存命中或 `fileId` 越权引用** | 租户数据泄露 | PG 缓存表唯一键与所有查询强制绑定 `tenant_id`（`createTenantScope`），Redis Key 前缀 `ls:{tenantId}:...`，`POST /messages` 与 `PATCH /turns/:turnId` 批量校验归属跨租户返 `404` | `pnpm check:constraints`（T1/T2）+ 真机跨租户隔离集成测试（AC-06, AC-08） |
| **R6：NATIVE 音频在不同协议驱动下的 MIME 兼容差异**（`vercel-driver.ts:148` 拼接 `audio/${format}` 如 `audio/mp3`） | 接入 Anthropic / Gemini 等非 OpenAI 驱动时可能拒收非标准 MIME | 实施阶段联调验证 NATIVE 音频路径，必要时在 `vercel-driver.ts` 归一化 `mp3 → audio/mpeg` | 协议驱动单测 + 多供应商 NATIVE 音频联调验证 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 旧版 `apps/web-merchant` 调用新版 `POST /messages` | **向后兼容**：`attachmentMetas` 为可选字段，`content` 非空逻辑仍成立 | 若管理端将策略某模态设为 `OFF`，旧前端未动态隐藏上传入口时，后端会按 BR-04 返回明确中文报错拦截 | 建议先发后端与数据库迁移，再发前端（无停机窗口） |
| 旧版会话快照 / 历史消息（无 `attachments` 字段） | **向后兼容**：`ProjectedSessionMessage.attachments` 为可选，保留原 `fileIds` 字段；历史快照批量回填时若文件已物理清理则降级展示 `已失效附件` | 无破坏性变更 | 无需数据回填迁移 |
| `SessionLivePreviewFrame` (`tool.progress`) 扩展 `details` | **向后兼容**：`details` 为可选字段，保留 `step / status / summary` | 旧前端忽略 `details`，仍可正常显示 `summary` 文本 | 无需强制同步发版 |
| `agent-runtime` `compactHistoryIfNeeded` 动态阈值 | **向后兼容**：显式传入 `maxHistoryTokens` 仍优先，未传且无能力上下文时回落原 `24_000` | 无破坏性变更 | 随 Worker 发布平滑生效 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约与文件场景白名单** | `packages/shared`, `packages/core-domains` | 新增 `packages/shared/src/multimodal-capabilities.ts`；修改 `packages/shared/src/index.ts`, `tenant.ts`（`RedisKeys`）, `realtime.ts`, `agent.ts`, `errors.ts`；修改 `packages/core-domains/src/file/file-scene-policy.registry.ts`, `file.service.ts`（按模态上限 + 补齐 `audio/mp4` / `audio/x-m4a` / `video/quicktime` 扩展名） | 无 | 导出全模态契约、脱敏 DTO、共享校验函数与 `tool.progress` `details`；`chat_attachment` 按模态区分单文件上限与音视频 MIME；单测覆盖（AC-02, AC-06） |
| **T2：解析缓存表与批量仓储** | `packages/db`（D1） | 修改 `packages/db/src/schema/storage.ts`, `repositories/file.repository.ts`, `index.ts`；新增 `packages/db/src/repositories/file-parse-cache.repo.ts` 与 Drizzle 迁移 SQL | T1 | 迁移 SQL 无外键且含全量中文注释（仅 PG TOAST 直存，无 `cos_object_key`）；通过 `pnpm check:constraints`（T1/T2）；真机 PG 验证租户隔离与幂等 upsert（AC-08） |
| **T3：能力自省引擎与 `affinityKey` / `agentTrace` 透传** | `packages/model-runtime`（D2） | 新增 `packages/model-runtime/src/core/capability-introspector.ts`；修改 `packages/model-runtime/src/types.ts`（含 `AsrAsyncSubmitRequest`）, `index.ts`, `capabilities/ocr.ts`, `capabilities/speech.ts`, `core/modality-pipeline.ts`, `core/async-job-engine.ts` | T1 | `resolveEffectiveCapabilities` 支持四模态/思考三态/熔断降级（传 `cooldownSeconds`）/策略指纹；`ChatCommonRequest` 透传 `affinityKey`；OCR/ASR 同步与异步全链路将 `agentTrace` 写入 `model_invocation_logs.agent_trace_json`；单测+真机 Redis 集成测试（AC-01, NFR-01） |
| **T4：输入物化管线、历史投影、动态窗口与思考透传** | `packages/agent-runtime`, `apps/agent-worker`（D1, D4, D5） | 新增 `packages/agent-runtime/src/adapters/input-materializer.ts`, `media-duration-probe.ts`；修改 `core/types.ts`（扩展 `CoreChatContentPart`）, `core/plugin.ts`（新增 `effectiveEnableThinking`）, `core/session-format.ts`（透出 `fileIds` + 合并 `attachment/materialized`）, `core/context.ts`, `core/compaction.ts`（保留多模态文本 part）, `core/engine-prepare.ts`（重试排除当轮重复 `user` + 落账 `attachment/materialized`）, `core/engine.ts`（透出物化业务错误）, `core/step-loop.ts`, `adapters/executor-facade.ts`, `adapters/model-runtime.adapter.ts`, `adapters/read-attachment.tool.ts`（导出 `decodeAttachmentBuffer` + 读解析缓存）；修改 `apps/agent-worker/src/worker-app.ts`（注入 `redis`/`fileParseCacheRepo`） | T2, T3 | 本地提取+8K 分流、扫描件/音频/图片 BRIDGE、缓存命中零扣费、单附件即刻记账 `billingSummary.points`、次轮追问命中 `attachment/materialized`、重试无双 `user` 消息、NATIVE 多轮分级保留、`tool.progress` 聚合、`AbortSignal` 取消止损、动态 Compaction、`enableThinking` 归一化与 `affinityKey` 透传；真机 PG+Redis 集成测试（AC-07 ~ AC-10） |
| **T5：商家 BFF 能力接口、消息/编辑门禁与原位重试** | `apps/api`, `packages/db`（D3） | 修改 `apps/api/src/modules/agent/merchant-agent.routes.ts`（`SendMessageBodySchema` + `GET /capabilities`）, `merchant-agent-turn.routes.ts`, `agent.service.ts`, `agent-turn-control.service.ts`（补齐 `editQueuedTurn` 模态门禁 + `retryFailedTurn`）, `agent-session-snapshot.service.ts`（过滤 `attachment/materialized` + 批量回填 `attachments`）；修改 `packages/db/src/repositories/agent-turn-control.repo.ts`（`resetFailedTurnToQueued`） | T1, T2, T3 | `GET /agent/capabilities` 脱敏下发；`POST /messages` 与 `PATCH /turns/:turnId` 批量模态校验 + 纯附件直发；`POST /turns/:turnId/retry` 余额最前置 + 事务原位重置 + 同步 `activeTurnId`；真机集成测试覆盖含 4 条高风险反例（AC-02, AC-06, AC-09） |
| **T6：`@lingshu/ui` 录音控件、`StepRail` 展开与画廊登记** | `packages/ui`, `apps/web-admin` | 新增 `packages/ui/src/ai/audio-recorder-bar.tsx` 及单测；修改 `packages/ui/src/surfaces.tsx`（`StepRailItem` 多附件可展开子项）, `ai/ai-chat-composer.tsx`, `ai/workbench-feed-chrome.tsx`, `index.tsx`；修改 `apps/web-admin/src/gallery/registry.ts`, `sections/AiTeamSection.tsx` | T1 | `AudioRecorderBar`、`StepRail` 多附件展开、纯附件发送、红框防呆与本地试听胶囊、用户气泡多模态附件条；画廊登记 + 状态矩阵与键盘测试（UI-01, UI-02） |
| **T7：商家端工作台联动与 UI 审计** | `apps/web-merchant` | 新增 `apps/web-merchant/src/hooks/use-agent-capabilities.ts`, `hooks/use-audio-recorder.ts`；修改 `api/agent-api.ts`, `pages/WorkbenchPage.tsx`, `pages/workbench/WorkbenchComposer.tsx`（扩展 `UploadedAttachmentItem`）, `workbench-rules.ts`, `useWorkbenchController.ts`（放行纯附件直发 + SSE `error` 保留 `turnId` + `QUEUED` 清错误）, `WorkbenchMessageFeed.tsx`, `workbench-sse-reducer.ts`（乐观去重比对 `fileIds`） | T5, T6 | 零硬编码动态渲染、录音双路径直发/试听、Queue/Steer 边界、降级防呆一键清理、步骤轨聚合进度与原位重试；前端单测 + `pnpm check:constraints`（U1–U5、U7/U8）+ `web-design-guidelines` 离线逐行审计 P0/P1 清零（AC-03 ~ AC-05, AC-09, AC-11） |
