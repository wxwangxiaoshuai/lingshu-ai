# 公域评论区高意向线索挖掘与私域承接闭环 技术方案

> Feature：924 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（[BRIEF.md](../BRIEF.md) / [交互原型](../spec/prototype/index.html)） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ e6baba5` | 状态：待评审

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案严格承接 [PRD.md](../spec/PRD.md) 全部需求与验收口径（2026-12-26 已完成共创对齐，无待确认阻塞）：

- **新增功能**：`FR-01`（双轨只读巡检 `desktop_comments_scan` 与平台边界）、`FR-02`（幂等去重 + AI 意向分级 + 同城置顶）、`FR-03`（身份感知双话术 + 防吞评与 980 双重合规闸门）、`FR-04`（双轨分层入 944 线索池）、`FR-05`（回复最后一公里双模式与失败静默回退）、`FR-06`（934 强归因 + 927/944 7 天昵称软归因）、`FR-07`（三段式首单冷启动漏斗）、`FR-08`（946 每日自动巡检播报与克制降噪）、`FR-09`（四档套餐权益与 `TRIAL` 转化卡点）、`FR-10`（企业版多店隔离与按店/属地分派）、`FR-11`（`CommentLeadRadarCard` A2UI 业务卡）、`FR-12`（925/931 轻入口衔接）。
- **存量变更**：`FR-944-C1`（944 顶栏「公域评论」视角）、`FR-925-C1`（925 情报卡补充「挖评论线索」）、`FR-931-C1`（931 已发作品行内补充「扫评论找客户」）、`FR-946-C1`（946 新增 `PUBLIC_COMMENT_PATROL`）、`FR-927-C1`（927 侧边栏 7 天软归因合并提示条）。
- **硬约束与验收**：完整覆盖 `BR-01` ~ `BR-11`、`NFR-01` ~ `NFR-04` 与 `AC-01` ~ `AC-10`。

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **安全合规与绝对不封号红线（BR-01 / BR-02 / BR-05）**：
   - 全链路只读采集，代码与协议层**不存在**公域评论自动发送、私信自动群发或验证码绕过能力；进阶「桌面端辅助定位预填」仅打开页面定位并填充草稿框，Driver 内物理不包含任何发送按钮选择器或点击动作。
   - 严格执行平台边界（抖音/小红书/知乎支持双轨，微信视频号仅支持创作者后台 `OWN_WORKS`）与域名后缀白名单校验。
   - 所有公域话术（AI 生成与商家行内微调）必须串行通过「公域防吞评确定性词表 + 980 合规闸门」双重检测。
2. **最大复用既有底座，拒绝重复造轮子**：
   - **925 桌面执行端**：直接复用 `DesktopSlotSelector`（选槽/门店冻结/冷却/24h 离线队列）、`intel-capture-kit`（网络 JSON 拦截 + 拟人停顿 + 风控识别）与 `DesktopDriverRegistry`。
   - **944 统一线索池**：复用 `LeadIngestPort.ingestLead`（`sourceChannel='SOCIAL_COMMENT'` 已有内置编码）与 `LeadSidebarPort`。
   - **946 主动托管**：复用 `proactive-routine.executor.ts` 调度、夜间静默暂存、连续 3 次余额不足自动暂停与管家播报收件箱。
   - **980 合规 / 976 知识库 / 947 画像 / 934 名片 / `model-runtime`**：全部经既有公开 Port 编排，严禁直连模型 SDK 或跨模块查表。
3. **逾额与配额预检最前置（BR-04）**：
   - 手动与定时巡检均按 `域名/视频号边界 → 门店冻结检查 → 零设备冷启动判定（仅 MANUAL 且零绑定设备直接返演练卡）→ 套餐权益与频次预检 → 积分余额只读预检（≥ 50 点）→ DesktopSlotSelector 选槽` 顺序执行；任一前置门禁失败立即拦截，零桌面派发、零积分消耗。采集动作本身 `meterKey = null`（0 额外工具费），仅 AI 分析与话术生成经 `packages/model-runtime` 正常计量扣分。
4. **UI 与 A2UI 零漂移（BR-11 / NFR-03）**：
   - 遵循 `lingshu-ui-ux` 与 `docs/design/lingshu-design-v4.html`（三层 Token、零紫色、零原生表单控件、零工作台抽屉、主行展示可读名称）；`CommentLeadRadarCard` 封装在 `packages/ui/src/ai/`，严格收口在 `LOCAL_UI / INSPECT_NAV / AGENT_CONTINUE / DIRECT_API` 四类契约内，登记管理端画廊并执行 `web-design-guidelines` 离线逐行审计。
5. **不做范围**：不新建独立一级后台菜单；不做自动回复/自动私信；不做视频号外部同行链接抓取；不抓取评论者手机号/微信号。

### 1.2 整体架构

新增高内聚领域模块 `packages/core-domains/src/comment-mining/`，供 `apps/api`、`apps/agent-worker` 与 `apps/job-worker` 单向复用；所有数据库读写收口至 `packages/db/src/repositories/comment-mining.repo.ts`。

```mermaid
flowchart TB
    subgraph Client["前端与工作台（apps/web-merchant + packages/ui）"]
        WB["工作台对话流<br/>CommentLeadRadarCard"]
        M925["925 情报卡 / 931 已发作品<br/>轻入口（AGENT_CONTINUE）"]
        M944["944 线索池<br/>公域评论视角 + 927 软归因条"]
        MODAL["辅助定位风险确认 Modal<br/>（居中弹窗 · 零抽屉）"]
    end

    subgraph Api["控制面与商家 BFF（apps/api）"]
        ROUTES["merchant-comment-mining.routes.ts<br/>/api/v1/merchant/comment-mining/*"]
        WSS["desktop-wss-handlers.ts<br/>comments.scan 延迟唤醒入队<br/>comments.prefill_reply pubsub 通知"]
    end

    subgraph Workers["执行与调度进程"]
        AW["apps/agent-worker<br/>desktop_comments_scan"]
        JW["apps/job-worker<br/>946 PUBLIC_COMMENT_PATROL<br/>comment-scan-settled 异步结算+发卡唤醒"]
    end

    subgraph Core["领域内核（packages/core-domains/src/comment-mining）"]
        DOM["纯领域层 domain/<br/>配额矩阵 · 域名白名单 · 去重指纹<br/>同城匹配 · 防吞评规则 · 昵称软匹配"]
        SVC["编排服务 services/<br/>预检派发 · 批处理分析 · 分层入池<br/>安全回复 · 软归因合并 · 冷启动判定"]
    end

    subgraph Desktop["桌面执行端（apps/desktop-agent）"]
        DRV1["comments-scan.driver.ts<br/>只读采集 + 风控部分保底"]
        DRV2["comments-prefill-reply.driver.ts<br/>定位预填草稿（零发送按钮）"]
    end

    subgraph Reuse["既有核心域与基础设施（只经公开 Port）"]
        P925["925 DesktopSlotSelector"]
        P944["944 LeadIngestPort"]
        P946["946 ProactiveExecutor"]
        P980["980 ComplianceService"]
        PMR["model-runtime（批量结构化调用）"]
        DB["PG（3 新表 + 零物理外键）+ Redis"]
    end

    WB -->|DIRECT_API / INSPECT_NAV| ROUTES
    M925 -->|AGENT_CONTINUE| AW
    M944 -->|API| ROUTES
    MODAL -->|confirm| ROUTES
    ROUTES --> SVC
    AW --> SVC
    JW --> SVC
    SVC --> DOM
    SVC --> P925
    SVC --> P944
    SVC --> P980
    SVC --> PMR
    SVC --> DB
    P925 -.->|WSS 下发| DRV1
    P925 -.->|WSS 下发| DRV2
    DRV1 -.->|只读结果回传| WSS
    WSS -.->|BullMQ 事件| JW
    P946 --> JW
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| 领域归属与落表边界 | 在 `packages/core-domains/src/comment-mining/` 独立建域，新增 3 张轻表（`comment_scan_batches`、`comment_lead_items`、`comment_mining_preferences`）。满足同行爆款“先预览后入池不污染 944”、跨次扫描幂等去重、7 天昵称软归因检索、`TRIAL` 锁定与升级后可回看以及风险确认审计留痕。 | 备选：全量写入 944 `leads` 加 `is_preview` 标志。被拒原因：会直接污染 944 线索统计、SLA 扫描、跟进人路由与导出报表，且难以承载 `C` 级去重指纹。代价：增加 3 张表与 1 个迁移脚本（`0064`），但结构清晰、与 944 严格解耦。 | 已确认（对齐 FR-04 / BR-06） | [2.1.1](#211-数据结构设计) / [CODE_DESIGN.md](CODE_DESIGN.md#1-数据库-schema-与索引设计) |
| 批量 AI 分析与成本控制 | 遵循批量 I/O 原则：每批最多 30 条去重后新评论合并 1 次 `model-runtime` 结构化调用完成 `A/B/C` 意向分级与意图标签提炼；仅对 `A` 级与前 10 条 `B` 级评论再合并 1 次批量调用生成双话术（跳过 `C` 级），再统一过防吞评规则 + 980 合规闸门。 | 备选：逐条调 LLM（50 条评论 = 50 次调用）。被拒原因：延迟突破 NFR-01（35s）且放大 Token 成本 5~10 倍。代价：批量 JSON 需做单条容错解析与缺项回退。 | 已确认（对齐 NFR-01 / 规则 11） | [2.3.2](#232-ai-意向分级同城置顶与防吞评双重合规) / [CODE_DESIGN.md](CODE_DESIGN.md#3-核心领域纯函数设计) |
| 防吞评双重合规实现 | 在 `comment-mining/domain/anti-swallow.ts` 内置确定性防吞评正则/词表与安全替换映射（0ms、零外部依赖），作为 980 `ComplianceService` 的前置确定性护栏；二者叠加，任一拦截即自动改写并二次复检，禁止高危引流词进入复制区。 | 备选：仅靠 LLM Prompt 嘱咐“不要写微信号”。被拒原因：LLM 偶发幻觉无法满足 ≥98% 拦截准确率指标。代价：维护一份精简的平台防吞评词表（约 30 条核心模式），与 980 词库互不冲突。 | 已确认（对齐 BR-05） | [2.3.2](#232-ai-意向分级同城置顶与防吞评双重合规) / [CODE_DESIGN.md](CODE_DESIGN.md#33-防吞评规则与-980-双重合规) |
| 桌面端风控部分成功保底 | `comments.scan` 遇到滑块/验证码/频控时，与 925 `content.search` 整批失败不同：驱动立即停止后续翻页并上报槽位冷却，但**正常返回 `status=SUCCEEDED`（附 `riskCircuitOpen: true` 与已抓取评论数组）**，使已抓样本完整进入 AI 分析与雷达卡呈现（顶栏展示 `COPY-05`）。 | 备选：整批标记 `FAILED`。被拒原因：违背 BR-07，浪费用户等待与已抓热线索。代价：调度侧在收到 `riskCircuitOpen: true` 时必须显式触发槽位冷却（15 分钟）。 | 已确认（对齐 BR-07 / AC-09） | [2.3.1](#231-桌面端只读巡检与辅助定位预填) / [CODE_DESIGN.md](CODE_DESIGN.md#5-桌面端-driver-安全边界设计) |
| 925/944/946/927 跨模块协作 | 全部通过既有公开 Port（`DesktopSlotSelector`、`LeadIngestPort`、`ProactiveExecutorDeps`、`LeadSidebarPort`）与领域方法交互，零跨模块直查表。扩展 `LeadIngestPort` 支持 `initialStatus` 与 `appendTouchpointToLead`，所有评论入池显式 `autoHandoff: false`。 | 备选：在 `comment-mining` 内直查 `leads`/`wecom_contacts` 表。被拒原因：违背 `01-architecture.md` 单向依赖铁律。 | 已确认 | [2.1.2](#212-数据流设计) / [2.3.3](#233-944-双轨分层入池与-927-软归因闭环) |
| 手动巡检异步结算与发卡时序 | 针对 `comments.scan`，WSS 收到桌面终态后**延迟 Turn 唤醒**（仅落终态、触发风控冷却并投递 BullMQ `comment-scan-settled`）；由 `job-worker` 完成 AI 分析与事务落盘后，参照 925 `content.search` D-03 模式**服务端确定性写入 `a2ui/surface`（`comment_lead_radar`）并折叠步骤轨**，再 `signalTurn` + 唤醒 Turn，移除主链路多余的 `desktop_present_comment_radar` 二次 LLM 往返。 | 备选：WSS 立即 `signalTurn` 唤醒 Agent 再查库。被拒原因：WSS 唤醒早于 `job-worker` 结算 5~20s，必现空卡竞态且多一次 LLM 往返拖慢 P90。 | 已确认（修复 F-01） | [2.1.2](#212-数据流设计) / [2.3.4](#234-946-每日自动巡检三段式冷启动与多店分派) |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增迁移文件 `packages/db/migrations/0064_public_comment_lead_mining.sql` 与 Drizzle Schema `packages/db/src/schema/comment-mining.ts`。所有表强制带 `tenant_id`、零物理外键、逻辑外键建索引、全中文 `COMMENT`、启用 `FORCE ROW LEVEL SECURITY`。

1. **`comment_scan_batches`（评论区巡检批次表，主键 `cmtb_*`）**
   - 关键字段：`id`、`tenant_id`、`store_id`、`mode`（`OWN_WORKS` / `TARGET_WORK`）、`platform`（`douyin` / `xiaohongshu` / `wechat_channels` / `zhihu`）、`work_url`、`work_id`、`work_title`、`work_author_name`、`desktop_execution_id`（逻辑外键 → `desktop_executions.id`）、`routine_id`（逻辑外键 → `proactive_routines.id`，可空）、`routine_run_id`（逻辑外键 → `proactive_routine_runs.id`，可空，用于 946 同轮多账号异步终态汇总）、`trigger_source`（`MANUAL` / `ROUTINE`）、`status`（`RUNNING` / `COMPLETED` / `PARTIAL_RISK` / `FAILED`）、`quota_plan_code`（`TRIAL` / `LITE` / `PRO` / `ENTERPRISE`）、`total_scanned`、`new_deduped_count`、`high_intent_count`、`local_high_count`、`medium_intent_count`、`locked_count`、`risk_circuit_open`、`atmosphere_summary`、`hook_suggestion`、`created_by_user_id`、`created_at`、`updated_at`。
   - 关键索引：
     - `idx_comment_scan_batches_tenant_quota (tenant_id, mode, trigger_source, created_at)`：精准统计 `TRIAL` 体验期总次数与各档东八区自然日已用次数（**计次口径明确排除 `status = 'FAILED'`，保留 `RUNNING` / `COMPLETED` / `PARTIAL_RISK`**；`job-worker` 定时回收超过 10 分钟未结算的 `RUNNING` 批次置为 `FAILED`）。
     - `idx_comment_scan_batches_tenant_exec (tenant_id, desktop_execution_id)`：WSS 异步结算回调回查批次。
     - `idx_comment_scan_batches_tenant_routine (tenant_id, routine_id, created_at)`：946 连续 3 次 0 意向检测。
     - `idx_comment_scan_batches_tenant_routine_run (tenant_id, routine_run_id)`：946 同一轮多账号异步子批次齐备汇总查询。

2. **`comment_lead_items`（公域评论线索明细与去重表，主键 `cmti_*`）**
   - 关键字段：`id`、`tenant_id`、`store_id`、`batch_id`（逻辑外键 → `comment_scan_batches.id`）、`scan_mode`（`OWN_WORKS` / `TARGET_WORK`）、`platform`、`work_id`、`work_url`、`work_title`、`external_comment_id`（可空）、`dedup_fingerprint`（SHA-256 截断 32 位 hex）、`author_nickname`、`author_nickname_norm`（去表情/符号/空白小写化，供 7 天软归因检索）、`author_profile_url`、`external_account_id`、`ip_location`、`is_local_match`（boolean）、`comment_text`、`comment_published_at`、`like_count`、`reply_count`、`intent_level`（`A` / `B` / `C`）、`intent_tags_json`（`string[]`）、`public_reply_friendly`、`public_reply_professional`、`private_reply_script`、`edited_reply_text`、`compliance_passed`（boolean）、`action_status`（`PENDING` / `REPLIED` / `IGNORED`）、`replied_at`、`lead_id`（逻辑外键 → `leads.id`，可空）、`merged_wecom_lead_id`（逻辑外键 → `leads.id`，可空）、`is_locked_by_plan`（boolean，仅 `TRIAL` 同行第 4 条起 `A` 级为 `true`）、`created_at`、`updated_at`。
   - 关键索引：
     - `uq_comment_lead_items_tenant_fingerprint UNIQUE (tenant_id, dedup_fingerprint)`：数据库级幂等去重终极防线（BR-06）。
     - `idx_comment_lead_items_tenant_batch (tenant_id, batch_id, intent_level, is_local_match)`：雷达卡回放与批量入池查询。
     - `idx_comment_lead_items_soft_match (tenant_id, action_status, replied_at)`：7 天内已回复评论的 927/944 昵称软归因高效扫描。
     - `idx_comment_lead_items_tenant_lead (tenant_id, lead_id)`：从 944 线索反查评论原话与状态同步。

3. **`comment_mining_preferences`（租户评论挖掘偏好与巡检账号配置表，主键 `cmtp_*`）**
   - 关键字段：`id`、`tenant_id`（唯一索引 `uq_comment_mining_prefs_tenant`）、`reply_mode`（`LIGHT_COPY` / `DESKTOP_PREFILL`，默认 `LIGHT_COPY`）、`prefill_risk_acked_at`、`prefill_risk_acked_by_user_id`、`patrol_slot_ids_json`（`DesktopSlotId[]`，默认 `[]`，持久化 946 `PUBLIC_COMMENT_PATROL` 绑定的目标巡检槽位列表，写入与启用时严格校验套餐上限 `PRO ≤ 2` / `ENTERPRISE ≤ 10`）、`created_at`、`updated_at`。

4. **存量表复用（零 DDL 改动）**：
   - `leads` & `lead_touchpoints`：复用已有 `sourceChannel = 'SOCIAL_COMMENT'`、`externalPlatform`、`externalAccountId`、`firstTouchObjectType = 'SOCIAL_WORK'`、`firstTouchObjectId = workId`、`firstTouchObjectName = workTitle`、`firstTouchIntentTag` 及 `metadataJson`（存 `commentItemId`、`commentSnippet`、`ipLocation`、`isLocalMatch`、`workUrl`）。
   - `proactive_routines`：`routine_type` 为 `text` 列，应用层扩展 `RoutineTypeSchema` 加入 `'PUBLIC_COMMENT_PATROL'` 即可，无需表结构变更。
   - `desktop_executions`：`action_code` 为 `text` 列，扩展 `'comments.scan'` 与 `'comments.prefill_reply'` 即可。

#### 2.1.2 数据流设计

##### 流 A：工作台手动双轨巡检与风控部分保底链路

```mermaid
sequenceDiagram
    actor U as 商家（工作台）
    participant AW as Agent Worker
    participant SVC as CommentMiningService
    participant DB as PG + Redis
    participant DESK as 桌面执行端
    participant MR as model-runtime + 980

    U->>AW: 发起评论巡检（自家 / 指定作品 URL）
    AW->>SVC: precheckAndDispatchScan(ctx, input)
    SVC->>SVC: 1. 域名白名单 + 视频号边界校验
    SVC->>DB: 2. 门店冻结 -> 零设备冷启动判定 -> 套餐频次预检 -> 积分余额只读预检(>=50)
    alt 预检不通过或零设备冷启动
        SVC-->>AW: 返回结构化拦截原因（升级/充值/未绑端演练卡）
        AW-->>U: 原位渲染引导卡（零采集、零扣费）
    else 预检通过
        SVC->>DESK: 3. DesktopSlotSelector(purpose='comment_scan') 选槽 + 下发 comments.scan
        SVC->>DB: 创建 comment_scan_batches(RUNNING)
        AW-->>U: 流式渲染 DesktopExecutionCard 步骤轨
        DESK-->>WSS: 回传 comments[]（正常或 riskCircuitOpen=true 部分样本）
        Note over WSS: 针对 comments.scan 延迟 Turn 唤醒：<br/>仅记终态、触发风控冷却并投递 BullMQ，不立即 signalTurn
        WSS->>SVC: BullMQ comment-scan-settled -> settleScanBatch(...)
        SVC->>DB: 1. 按 dedup_fingerprint 过滤历史已处理评论
        SVC->>MR: 2. 批量 AI 意向分级(30条/批) + 同城 IP 匹配
        SVC->>MR: 3. 仅 A/B 级批量生成双话术 + 防吞评 + 980 双检
        SVC->>DB: 4. 短事务落盘 comment_lead_items + 更新 batch 状态
        alt OWN_WORKS 且存在 A 级
            SVC->>DB: 5. 自动幂等调用 LeadIngestPort.ingestLead（autoHandoff: false）
        end
        SVC->>DB: 6. 参照 925 D-03 确定性写入折叠步骤轨 + a2ui/surface(comment_lead_radar) + signalTurn
        SVC-->>AW: 发布 agentSessionCommittedChannel + agentTurnWakeChannel
        AW-->>U: 平滑淡入 CommentLeadRadarCard（零额外 LLM 发卡往返）
    end
```

##### 流 B：946 每日自动巡检播报与克制降噪链路

1. `proactive-routine.executor.ts` 触发 `PUBLIC_COMMENT_PATROL` → 复用 946 最前置余额只读预检（< 50 点返回 `SKIPPED_CREDIT`，连续 3 次自动 `PAUSED_INSUFFICIENT_CREDITS` 并通知）与套餐校验（非 `PRO`/`ENTERPRISE` 自动暂停并提示）。
2. 读取 `comment_mining_preferences.patrol_slot_ids_json`（按 `PRO ≤ 2`、`ENTERPRISE ≤ 10` 截断校验，未配置时按租户可用槽位上限兜底），逐槽位调用 `DesktopSlotSelector.selectSlot(..., { purpose: 'comment_scan', explicitSlotId, allowOffline: true })`：
   - 在线槽位立即派发 `comments.scan`（`triggerSource: 'ROUTINE'`，写入 `routineId` + `routineRunId`）；
   - 离线槽位自动进入 925 既有 **24h 离线待领队列**（`QUEUED_OFFLINE`），设备上线后自动补跑并在 `comment-scan-settled` 结算；
   - 只要至少成功派发或入队 1 个子批次，`proactive-routine.executor.ts` 参照 `CUSTOM_ROUTINE` 返回 **`{ mode: 'ASYNC_DISPATCHED', status: 'RUNNING', runId: run.id }`**，不在派发期提前 `finishRun`；若 0 个槽位可派发则同步记录失败/跳过。
3. 异步终态齐备汇总（`finalizeCommentPatrolRun`）：
   - `comment-scan-settled.handler.ts`（以及 10 分钟超时 `RUNNING` 批次回收任务）每结算完一个带 `routine_run_id` 的子批次，在租户短锁下查询同 `routine_run_id` 的全部 `comment_scan_batches`；
   - 当且仅当同 `routine_run_id` 下已无 `RUNNING` 批次（全部终态齐备）时，统一执行收口：回写 `proactiveRoutineRepository.finishRun`（成功或失败）并重置失败计数；
   - 若本轮全部子批次合计 `totalNewHighIntent >= 1`：通过 `routineService.fanoutBroadcastInTx` 推送 **1 条合并播报**（受 946 夜间静默窗口约束，次日 08:30 晨间核验合并）；
   - 若合计 `totalNewHighIntent === 0`：静默归档不弹窗；若查询 `comment_scan_batches` 最近连续 3 次该 `routineId` 均为 0 条 `A` 级，标记 `attachHookSuggestion = true`，在下次会话或周报摘要附带 1 条结合 931 的内容转化钩子建议。

##### 流 C：回复最后一公里双模式与 934/927 归因闭环

1. **默认轻路径（`LIGHT_COPY`）**：用户点「复制话术」→ `LOCAL_UI` 写入剪贴板（1.5s 切「已复制」）；若为同行未入池项，后台顺手静默发 `DIRECT_API: comment_mining.ingest_lead`（带 `initialStatus: 'CONTACTING'`、`autoHandoff: false`）；点击「去评论区」直接经 `<a href={safeUrl} target="_blank" rel="noopener noreferrer">` 打开（自家作品优先拼接平台创作者后台评论页 URL）。
2. **可选辅助定位（`DESKTOP_PREFILL`）**：
   - 首次开启点击开关 → `INSPECT_NAV` 唤起居中弹窗 `comment_prefill_risk_confirm`（`COPY-09`）→ 确认后调 `DIRECT_API: comment_mining.update_reply_mode`（限 `tenant_owner` / `store_manager`，对应 `BR-08`）；
   - 点击「桌面端定位预填」→ `DIRECT_API: comment_mining.prefill_reply` → 服务端校验租户已开启 `DESKTOP_PREFILL` + 话术防吞评通过 + `DesktopSlotSelector.selectSlot(..., { allowOffline: false })` 探测在线槽位（离线时 **0ms 直接返回** `{ prefilled: false, fallbackToLightCopy: true }`，绝不派发或干等）；
   - 槽位在线时，HTTP 路由先用独立 Redis pubsub 客户端订阅 `RedisKeys.desktopExecDoneChannel(tenantId, executionId)`（登记在 `packages/shared/src/tenant.ts`，格式 `ls:{tenantId}:desktop:exec_done:{executionId}`），再经 WSS 下发 `comments.prefill_reply`，并以 15s 超时 `Promise.race` 等待（`finally` 释放订阅，零 DB 轮询）；`desktop-wss-handlers.ts` 收到 `comments.prefill_reply` 终态时立即向该频道发布 `{ prefilled, fallbackReasonZh }`（不调用 `signalTurn`）；
   - 若离线/超时/DOM 定位失败 → 接口返回 `{ prefilled: false, fallbackToLightCopy: true, replyText, targetUrl, reasonZh }`，前端自动复制 `replyText` 到剪贴板并 Toast 轻提示改用轻路径，绝不阻断跟进。
3. **归因闭环**：
   - **强归因**：租户若存在已发布的 934 品牌名片页（查 `geoAnchorRepository` 或既有 934 只读 Port），生成 `privateReplyScript` 时自动拼装带 `?src=SOCIAL_COMMENT&work={workId}` 的预约短链；客户留资时 944 自动强归因 `SOCIAL_COMMENT`。
   - **软归因**：927 侧边栏加载新企微外部联系人时，顺带调用 `commentMiningService.findSoftAttributionMatches(tenantId, externalNickname, 7)`；命中相似昵称且 7 天内 `action_status='REPLIED'` 且未合并的评论时，展示 `COPY-11` 轻提示条；点击「合并归因」调用 `POST /api/v1/merchant/comment-mining/items/:itemId/merge-attribution`，事务内调用扩展后的 `LeadIngestPort.appendTouchpointToLead(tx, tenantId, ...)` 向目标企微 `leadId` 追加 `SOCIAL_COMMENT` 软归因触点（`attributionMode: 'SOFT'`，幂等键 `comment_merge:${itemId}`）并回写 `merged_wecom_lead_id = targetLeadId`（严禁跨域直写 `lead_touchpoints`）。

#### 2.1.3 接口设计

##### 1) 共享契约新增（`packages/shared`）

- 新增 `packages/shared/src/comment-mining.ts`（并从 `packages/shared/src/index.ts` 导出）：
  - 枚举：`COMMENT_PLATFORMS`（`douyin | xiaohongshu | wechat_channels | zhihu`）、`COMMENT_SCAN_MODES`（`OWN_WORKS | TARGET_WORK`）、`COMMENT_ACTION_STATUSES`（`PENDING | REPLIED | IGNORED`）、`COMMENT_REPLY_MODES`（`LIGHT_COPY | DESKTOP_PREFILL`）。
  - Branded ID（`packages/shared/src/ids.ts`）：`CommentScanBatchId`（`cmtb_`）、`CommentLeadItemId`（`cmti_`）、`CommentMiningPrefId`（`cmtp_`）。
  - A2UI Props Schema：`CommentLeadRadarCardPropsSchema`（包含 `mode: 'REAL_RESULT' | 'DEMO_DRILL' | 'QUOTA_BLOCKED' | 'ZERO_INTENT'`、批次摘要、同城/非本地/B 级分组列表、`trialLockedCount`、风险提示、`replyMode`、`canTogglePrefill`）。
- 扩展 `packages/shared/src/desktop.ts`：新增 `DESKTOP_COMMENT_ACTION_CODES = ['comments.scan', 'comments.prefill_reply'] as const`。
- 扩展 `packages/shared/src/a2ui-catalog.ts`：`A2UI_BUSINESS_COMPONENTS` 新增 `'comment_lead_radar'`。
- 扩展 `packages/shared/src/a2ui-actions.ts`：
  - `A2UI_DIRECT_API_KEYS` 新增 6 个白名单键：`comment_mining.ingest_lead`、`comment_mining.mark_replied`、`comment_mining.ignore_item`、`comment_mining.recheck_reply`、`comment_mining.prefill_reply`、`comment_mining.update_reply_mode`。
  - `LIQUID_INSPECT_MODAL_KINDS` 新增 `'comment_prefill_risk_confirm'`。
- 扩展 `packages/shared/src/proactive-routine.ts`：`ROUTINE_TYPES` 新增 `'PUBLIC_COMMENT_PATROL'`（`getRoutineKindByType` 归为 `'SCHEDULED'`）；同步扩展 `packages/shared/src/proactive-routine-labels.ts` 登记 `PUBLIC_COMMENT_PATROL: '公域评论每日巡检'` 中文展示名。
- 扩展 `packages/shared/src/tenant.ts`：`RedisKeys` 新增 `desktopExecDoneChannel(tenantId, executionId)`（`ls:{tenantId}:desktop:exec_done:{executionId}`），供 `comments.prefill_reply` 同步短超时（15s）终态通知复用。
- 扩展 `packages/shared/src/lead.ts`：`ListLeadsQuerySchema` 新增 `viewFilter?: 'ALL' | 'WITH_CONTACT' | 'SOCIAL_COMMENT'`。

##### 2) 商家端 HTTP API（`apps/api/src/modules/comment-mining/merchant-comment-mining.routes.ts`）

严格遵循 `/api/v1/merchant/*` 物理隔离与 `TenantContext` + `assertPermission`（全部权限码与角色名严格对齐 `packages/shared/src/permissions.ts` SSOT）：

| Method & Path | 权限与角色约束（对齐 `permissions.ts`） | 用途与关键约束 |
| --- | --- | --- |
| `GET /api/v1/merchant/comment-mining/preferences` | `workspace.chat` | 获取当前租户 `replyMode`、是否已确认风险、`patrolSlotIds`、当前套餐剩余巡检配额及冷启动状态（未绑端/有作品/无作品）。 |
| `PUT /api/v1/merchant/comment-mining/preferences/reply-mode` | `desktop.operate` + 切 `DESKTOP_PREFILL` 限 `tenant_owner` / `store_manager`（BR-08） | 切换回复模式；切 `DESKTOP_PREFILL` 必传 `riskAcknowledged: true`，写入审计时间与操作人。 |
| `PUT /api/v1/merchant/comment-mining/preferences/patrol-slots` | `agent.config.manage`（`tenant_owner` / `store_manager`） | 持久化 946 `PUBLIC_COMMENT_PATROL` 绑定的目标巡检槽位列表，严格校验 `PRO ≤ 2` / `ENTERPRISE ≤ 10` 及门店可见性。 |
| `POST /api/v1/merchant/comment-mining/items/ingest` | `lead.follow` | 单条或整批（`batchId` 或 `itemIds[]`）幂等写入 944 线索池；显式传 `autoHandoff: false` 与 `initialStatus: 'NEW' \| 'CONTACTING'`；按**当前实时有效套餐**判定锁定态（`currentPlanCode === 'TRIAL' && item.isLockedByPlan`），升级后自动解锁。 |
| `POST /api/v1/merchant/comment-mining/items/:itemId/status` | `lead.follow` | 更新单条评论状态为 `REPLIED` 或 `IGNORED`；若已入 944，标为 `REPLIED` 同步将线索从 `NEW` 推进至 `CONTACTING`。 |
| `POST /api/v1/merchant/comment-mining/items/:itemId/recheck-reply` | `workspace.chat` | 商家行内微调话术后，同步执行「防吞评规则 + 980 合规检查」并持久化 `edited_reply_text` 与 `compliance_passed`；未通过返回命中片段与安全替换建议。 |
| `POST /api/v1/merchant/comment-mining/items/:itemId/prefill-reply` | `workspace.chat` + `lead.follow`（允许 `store_operator` 在老板/店长开启 `DESKTOP_PREFILL` 后使用，对齐 US-03 / BR-08） | 仅当租户已开启 `DESKTOP_PREFILL` 且话术合规通过时，先探槽位在线（离线 0ms 返回回退），在线则经 Redis pubsub 15s 超时等待 `comments.prefill_reply`；失败返回 `fallbackToLightCopy: true` 与剪贴板文本。 |
| `GET /api/v1/merchant/comment-mining/soft-attribution/candidates` | `lead.view` | 按企微好友昵称（`nickname`）检索 7 天内 `REPLIED` 且未合并的高相似评论候选（供 927 侧边栏与 944 详情调用）。 |
| `POST /api/v1/merchant/comment-mining/items/:itemId/merge-attribution` | `lead.follow` | 一键合并归因：经 `LeadIngestPort.appendTouchpointToLead` 将评论作为 `SOCIAL_COMMENT` 软归因触点关联至目标企微 `leadId`（幂等），并更新 `merged_wecom_lead_id`。 |

##### 3) Agent Worker 工具契约（`apps/agent-worker/src/system-packs/open-desktop-comments.tools.ts`）

- `desktop_comments_scan`（`executionMode: 'ASYNC_HANDS'`，`isReadOnly: true`，`meterKey: null`，权限 `workspace.chat` + `lead.follow`）：
  - 入参：`mode: 'OWN_WORKS' | 'TARGET_WORK'`、`platform?: CommentPlatform`、`workUrl?: string`、`maxComments?: number`、`slotId?: string`。
  - 逻辑：按 `域名/视频号边界 → 门店冻结 → 零设备冷启动判定（FR-07 阶段 A 直接返行业演练 `CommentLeadRadarCard`，零扣费）→ 套餐频次预检 → 积分余额只读预检(≥50) → DesktopSlotSelector(purpose='comment_scan') 选槽并派发 comments.scan` 顺序执行；派发后返回 `DesktopExecutionCard`。
  - **异步结算与发卡（F-01 消除竞态）**：桌面端回传后 WSS 延迟 Turn 唤醒，由 `job-worker` `comment-scan-settled` 完成分析落盘后**直接服务端写入 `a2ui/surface`（`comment_lead_radar`）并折叠步骤轨**，再 `signalTurn` 唤醒 Turn；主链路**移除** `desktop_present_comment_radar` 独立 Tool 调用，省去一次 LLM 往返以保障 NFR-01（P90 ≤ 35s）。

### 2.2 配置变更

无新增环境变量或外部配置中心。以下业务常量统一收口在 `packages/core-domains/src/comment-mining/domain/`：

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| --- | --- | --- | --- |
| `COMMENT_MINING_PLAN_QUOTAS` | 四档套餐配额矩阵（严格对齐 BR-10） | `TRIAL`: 自家总 3 次(≤50)/同行总 1 次(≤50, 明文前 3 条)/无 946；`LITE`: 自家 5 次/日(≤100)/同行 2 次/日(≤50)/无 946；`PRO`: 自家 20 次/日(≤200)/同行 10 次/日(≤200)/946 最多 2 账号；`ENTERPRISE`: 自家 50 次/日(≤300)/同行 30 次/日(≤300)/946 最多 10 账号 | 每次手动/定时巡检最前置预检 |
| `COMMENT_PLATFORM_DOMAIN_SUFFIXES` | 四大平台 URL 域名后缀白名单（BR-02） | 抖音 `douyin.com`/`iesdouyin.com`；小红书 `xiaohongshu.com`/`xhslink.com`；知乎 `zhihu.com`；视频号 `channels.weixin.qq.com`（仅限创作者后台） | URL 校验纯函数同步拦截 |
| `ANTI_SWALLOW_RULES` | 公域防吞评高危词与安全替代表（BR-05） | 拦截 `微信/V信/vx/加V/威信/手机号/电话/二维码/私聊发微/加我微` 等并映射安全表达（如「看主页置顶」「已私你详情」） | AI 话术产出及商家行内微调复检 |
| `COMMENT_SCAN_RISK_COOLDOWN_MS` | 桌面端风控熔断槽位冷却时长（BR-07） | `15 * 60 * 1000`（15 分钟，复用 925 Redis 槽位冷却 Key） | `riskCircuitOpen=true` 结算时生效 |

### 2.3 分模块详细设计

#### 2.3.1 桌面端只读巡检与辅助定位预填

- **文件定位**：
  - 新增 `apps/desktop-agent/src/drivers/comments-scan.driver.ts`（`actionCode: 'comments.scan'`）
  - 新增 `apps/desktop-agent/src/drivers/comments-prefill-reply.driver.ts`（`actionCode: 'comments.prefill_reply'`）
  - 修改 `apps/desktop-agent/src/drivers/registry.ts`：注册两个新 Driver。
- **抗脆只读采集（`comments.scan`）**：
  - 复用 `intel-capture-kit.ts` 的 `createJsonCaptureBuffer`（按平台配置评论接口 URL 正则，如抖音 `/aweme/v1/web/comment/list/`、小红书 `/api/sns/web/v2/comment/page`、知乎 `/api/v4/(?:answers|articles)/[^/]+/root_comments`、视频号创作者后台 `/cgi-bin/mmfinderassistant-bin/comment/`）+ 拟人滚动停顿 `humanPause(900, 2100, ctx.signal)` + DOM 兜底提取。
  - **风控部分保底**：每轮滚动后检查页面强风控/验证码特征；一旦命中，**不抛异常丢弃已抓数据**，立即跳出循环，将 `riskCircuitOpen: true` 连同已收集的 `comments[]` 正常回传。
  - **自家作品 `OWN_WORKS` 模式**：未指定单条 `workUrl` 时，先打开对应平台创作者后台作品/评论管理页，抓取最近 3 条活跃作品的评论（微信视频号强制仅允许 `OWN_WORKS` 创作者后台路径）。
- **安全预填草稿（`comments.prefill_reply`）**：
  - 打开目标 `workUrl`，尝试按评论原文片段/昵称滚动定位目标评论，点击“回复”展开输入框并调用 `page.fill(inputSelector, replyText)`。
  - **绝对不封号防线**：代码内严禁任何 submit/send 按钮点击逻辑；定位或填充失败时捕获异常并返回 `{ prefilled: false, fallbackReasonZh: '页面结构变化或评论已沉底，已自动切换为复制话术' }`，由上层无感回退至 `LIGHT_COPY`。

#### 2.3.2 AI 意向分级、同城置顶与防吞评双重合规

- **文件定位**：
  - `packages/core-domains/src/comment-mining/domain/`：`quota.ts`、`url-whitelist.ts`、`dedup.ts`、`local-match.ts`、`anti-swallow.ts`、`nickname-match.ts`（全部零 I/O 纯函数，100% 单元测试覆盖）。
  - `packages/core-domains/src/comment-mining/services/comment-analysis.service.ts`：批量调用 `model-runtime` 与 980 合规服务。
- **幂等去重指纹（`dedup.ts`）**：
  - 优先 `sha256("${platform}:cid:${externalCommentId}")`；当平台未返回稳定 `externalCommentId` 时，降级 `sha256("${platform}:w:${workId}:u:${externalAccountId || authorNicknameNorm}:t:${normalizeCommentText(commentText)}")`。
  - 入库前批量查询 `commentMiningRepository.findExistingFingerprints(tx, tenantId, fingerprints)`，命中历史记录直接跳过，不消耗 AI 积分。
- **同城智能匹配（`local-match.ts`）**：
  - 读取租户 947 经营画像（`serviceScope`、`storeCity`、`storeProvince`）：仅当门店为本地实体到店型时启用同城置顶；规范化 IP 属地（去除「省/市/自治区/特别行政区」后缀及「IP属地：」前缀）后匹配城市或省份。
- **批量 AI 分级与话术生成**：
  - 批大小 30 条，使用 `modelRuntime.chat.invokeStructured`（Zod 严格校验输出数组），输出 `intentLevel (A/B/C)`、`intentTags[]` 及整批评论氛围摘要。
  - 仅对 `A` 级（全量）与 `B` 级（最多前 10 条）批量生成 `publicReplyFriendly`、`publicReplyProfessional`、`privateReplyScript`：
    - `OWN_WORKS` 注入 976 门店真实知识库与 934 预约名片短链（带 `src=SOCIAL_COMMENT`）；
    - `TARGET_WORK` 采用温和中立的“本地行家/过来人答疑”System Prompt，严禁硬广与贬低原博主。
  - 每条公域话术先过 `sanitizeAntiSwallow(text)` 确定性替换，再批量调用 980 `complianceService.check`（命中 `BLOCK` 则触发一次 `complianceService.rewrite` 兜底），全通过后置 `compliancePassed = true`。

#### 2.3.3 944 双轨分层入池与 927 软归因闭环

- **944 `LeadIngestPort` 最小契约扩展（T2）**：
  - `IngestLeadInput` 新增可选字段 `initialStatus?: 'NEW' | 'CONTACTING'`（新建线索默认 `'NEW'`，同行复制/回复触发入池传 `'CONTACTING'`）。
  - `LeadIngestPort` 新增公开方法 `appendTouchpointToLead(tx: TenantTx, tenantId: TenantId, input: AppendTouchpointToLeadInput)`，供 924 软归因合并在事务内合法追加 `SOCIAL_COMMENT` 触点（幂等键 `comment_merge:${itemId}`），严禁跨模块直写 `lead_touchpoints`。
- **双轨入池（防自动交接雪崩 + 无账号 ID 兜底）**：
  - **所有评论入池调用 `LeadIngestPort.ingestLead` 一律显式传入 `autoHandoff: false`**（与 928 存量企微同步一致），防止单次扫出 20 条 A 级评论并发触发 20 次数字员工自动交接烧毁积分。
  - 当 DOM 兜底抓取缺失 `externalAccountId` 时，自动以 `contactNote: "${platformLabel}评论者：${authorNickname}"` 兜底，满足 `lead-ingest.service.ts` 联系方式非空校验。
  - `OWN_WORKS` 批次结算时，自动遍历未锁定且 `intentLevel === 'A'` 的新评论，按 `ENTERPRISE` 多店规则解析目标 `storeId`（槽位归属门店 → 评论 IP 属地匹配当前租户 `status='ACTIVE'` 门店 → 租户默认活跃门店），批量调用 `LeadIngestPort.ingestLead`（`sourceChannel: 'SOCIAL_COMMENT'`、`initialStatus: 'NEW'`、`autoHandoff: false`、`idempotencyKey: "comment:" + dedupFingerprint`）。
  - `TARGET_WORK` 批次结算时不自动调 `ingestLead`；商家在卡片点击「入线索池」「全部加入线索池」或「复制话术/定位预填」时调用 `POST /api/v1/merchant/comment-mining/items/ingest` 幂等入池（复制/预填触发时 `initialStatus = 'CONTACTING'`、`autoHandoff: false`）。
  - **`TRIAL` 升级后动态解锁**：下发 `CommentLeadRadarCardProps` 与校验入池权限时，均按租户**当前实时有效套餐**计算 `effectivelyLocked = (currentPlanCode === 'TRIAL' && item.isLockedByPlan)`；升级为付费套餐后历史锁定条目自动解锁；仍处于锁定态时，服务端下发 DTO 必须置空全部话术字段并脱敏昵称，防抓包绕过。
- **944 公域评论视角（`FR-944-C1`）**：
  - 扩展 `packages/db/src/repositories/lead.repo.ts` 列表查询支持 `viewFilter`：
    - `'SOCIAL_COMMENT'`：`eq(leads.firstTouchChannel, 'SOCIAL_COMMENT')`；
    - `'WITH_CONTACT'`：`or(isNotNull(leads.phoneHash), isNotNull(leads.wecomExternalUserId))`；
    - `'ALL'`：不附加过滤。
  - 前端 `apps/web-merchant/src/pages/crm/LeadCenterPage.tsx` 顶栏新增轻边框视角胶囊（严格使用 `@lingshu/ui` 原语封装，禁原生 `<button>`），公域评论视角主行展示 `customerName`（评论者可读昵称）+ `firstTouchObjectName`（来源作品标题），次行展示平台、同城标签与意图标签。
- **927 侧边栏 7 天昵称软归因（`FR-06` / `FR-927-C1`）**：
  - `nickname-match.ts` 规范化去除 Emoji、空白与标点后，采用“精确匹配 或 Bigram Dice 系数 ≥ 0.75（长度 ≥ 2）”计算相似度，限定 `replied_at >= now - 7d` 且 `merged_wecom_lead_id IS NULL`。
  - 合并时事务内：调用 `LeadIngestPort.appendTouchpointToLead` 为目标企微线索写入一条 `SOCIAL_COMMENT` 软归因触点（`attributionMode: 'SOFT'`，幂等键 `comment_merge:${itemId}`），同时回写 `comment_lead_items.merged_wecom_lead_id = targetLeadId`。

#### 2.3.4 946 每日自动巡检、三段式冷启动与多店分派

- **946 主动托管接入（`FR-08` / `FR-946-C1`）**：
  - `packages/core-domains/src/agent-ops/proactive-routine.service.ts` 创建/启用 `PUBLIC_COMMENT_PATROL` 时校验租户有效套餐 ∈ `{'PRO', 'ENTERPRISE'}` 及 `comment_mining_preferences.patrol_slot_ids_json` 账号数上限（`PRO ≤ 2`、`ENTERPRISE ≤ 10`）。
  - `packages/core-domains/src/agent-ops/proactive-routine.executor.ts` 为 `PUBLIC_COMMENT_PATROL` 派发多槽位子批次（带 `routineRunId`）并返回 `ASYNC_DISPATCHED`；由 `apps/job-worker/src/handlers/comment-scan-settled.handler.ts` 与超时批次回收任务在全部子批次终态齐备后调用 `finalizeCommentPatrolRun` 统一收口 `finishRun` 与合并播报。
  - `packages/core-domains/src/agent-ops/desktop-slot-selector.ts` 扩展 `SlotSelectionPurpose` 加入 `'comment_scan'`：支持 `douyin / xiaohongshu / zhihu / wechat_channels` 精确匹配 `preferredPlatform`，未指定平台时按 `COMMENT_PLATFORMS` 顺序选槽。
  - `apps/job-worker/src/worker-app.ts` 装配 `commentPatrolRoutineTrigger`、`comment-scan-settled` 结算处理器与 10 分钟超时 `RUNNING` 批次回收定时任务。
- **三段式冷启动（`FR-07`）**：
  - `commentMiningService.evaluateColdStartState(ctx)` 返回：
    - `STAGE_A_NO_DEVICE`：无已绑定在线桌面端 → 返回基于 947 行业画像预置的静态演练 `CommentLeadRadarCard`（`mode: 'DEMO_DRILL'`，顶标 `COPY-10`，零积分消耗），底栏主按钮 `INSPECT_NAV` 跳 `/settings/desktop`。
    - `STAGE_C_OWN_WORKS_READY`：已绑端且近期有自家已发作品（查 931 已发作品记录或在线槽位）→ 引导一键首扫最近 3 条自家作品（`AGENT_CONTINUE`）。
    - `STAGE_B_PEER_ICEBREAKER`：已绑端但无自家作品 → 引导衔接 925 搜 1 条同城同行爆款并挖评论（`AGENT_CONTINUE`）。

#### 2.3.5 前端工作台 `CommentLeadRadarCard` 与轻入口衔接

- **组件位置**：
  - 新增 `packages/ui/src/ai/comment-lead-radar-card.tsx`，注册至 `packages/ui/src/ai/a2ui-business-cards.tsx` 与 `apps/web-admin/src/gallery/registry.ts`（门禁 U5）。
  - 新增居中风险确认弹窗 `apps/web-merchant/src/pages/workbench/CommentPrefillRiskModal.tsx`（由 `INSPECT_NAV` `modalKind: 'comment_prefill_risk_confirm'` 唤起，严禁使用 `Drawer`，门禁 U7）。
  - 修改 `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`：在 `DIRECT_API` 白名单分发器注册 6 个 `comment_mining.*` 动作；处理 `prefill_reply` 返回 `fallbackToLightCopy: true` 时自动写入剪贴板并 Toast 轻提示。
- **视觉与 A2UI 红线落实（对照 `lingshu-ui-ux` 与 `spec/prototype/index.html`）**：
  - 严格基于 `LiquidSurfaceFrame`（4 态 + 唯一底部操作栏）与 `LiquidActionButton`；白底 + `1px` 极细描边，零紫色、零硬编码 Hex、零原生 `<button>/<input>/<textarea>`（行内改稿使用 `@lingshu/ui` `Textarea` 单层聚焦环）。
  - 顶栏安全标识 `COPY-01`、等宽数字统计 `COPY-02`、同城/非本地/一般咨询轻胶囊分组、双话术切换（`LOCAL_UI: tab`）、复制话术（`LOCAL_UI: copy`）、安全外链 `<a href={safeUrl} target="_blank" rel="noopener noreferrer" aria-label={...}>`（经 `isSafeExternalHttpUrl` 校验，具备可见 `focus-visible` 焦点环，零 `window.open`，门禁 U8）。
  - `TRIAL` 锁定态第 4 条起脱敏占位 + `COPY-08` + 单一主按钮 `INSPECT_NAV -> /settings/billing`。
- **925 & 931 轻入口**：
  - `packages/ui/src/ai/public-content-intel-card.tsx` 与 `content-inspect-card.tsx`：对 `douyin`/`xiaohongshu`/`zhihu` 作品增加「挖评论线索」`LiquidActionButton`（`AGENT_CONTINUE`）。
  - 931 已发作品列表页（`apps/web-merchant/src/pages/viral/`）：对已发布成功的四大平台作品行内增加「扫评论找客户」动作按钮，跳转工作台并预填巡检指令。

### 2.4 供评审的代码设计（for review check）

核心跨模块代码设计（Drizzle 3 表 Schema、共享契约、纯领域层配额/白名单/去重/防吞评/昵称软匹配、编排服务预检与结算主流程、桌面端 Driver 零发送按钮边界、A2UI 卡片契约）已独立整理至同目录代码设计附录：

- 详见：[CODE_DESIGN.md](CODE_DESIGN.md)（按模块组织，标注现有/拟议符号、关键分支与审查要点；全部为设计示意，尚未写入生产源码）。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| 平台评论区接口或 DOM 改版导致采集为空 | 单平台评论抓取数量降为 0，影响获客体验 | 沿用 925 双轨抗脆策略（网络 JSON 拦截优先 + DOM 选择器兜底）；0 条结果时明确提示而不静默误报“无高意向” | Driver 单元测试（JSON + DOM 双夹具）+ 真机外网抽检 |
| 商家高频扫描或开启辅助定位触发平台验证码/限流 | 账号短暂受限，用户担忧封号风险 | 1) 严格拟人停顿 + 单槽位串行锁 + 风控立即熔断停手并冷却 15 分钟；2) 辅助定位首次开启强制居中 Modal 风险告知且物理无发送按钮；3) 失败自动回退轻路径 | Driver 风控熔断单测 + 冷却集成测试 + Modal 交互测试 |
| AI 话术偶发输出“加微/手机号”导致平台吞评 | 商家回复被平台折叠或警告 | 确定性防吞评正则/词表前置强制替换 + 980 合规闸门双检，未通过禁止点亮「已过防吞评检测」及复制/预填 | 防吞评纯函数单测（覆盖变体如 `V信`/`vx`/`威信`/数字谐音）+ 980 集成测试 |
| 927 软归因昵称碰撞误合并 | 将无关企微好友错误归因到评论线索 | 严格限定 7 天内 + `REPLIED` + 未合并状态，仅展示**非自动的轻提示条**，必须由人工点击「合并归因」确认 | 昵称匹配纯函数边界单测 + 合并幂等 PG 集成测试 |
| 批量并发入池或定时任务重复触发导致重复建档/重复扣次 | 944 出现重复线索或 `TRIAL` 次数并发穿透 | 1) `comment_lead_items` 唯一索引 `(tenant_id, dedup_fingerprint)` + `leads` 幂等键 `comment:${fingerprint}` 双重兜底；2) 预检与批次创建加租户级短锁（`@lingshu/redis`）串行防穿透 | 真机 PG + Redis 并发集成测试 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| 旧版 `apps/desktop-agent` 连接新版 `apps/api` | 兼容（优雅降级）。旧端 `DesktopDriverRegistry` 不含 `comments.scan` / `comments.prefill_reply`，会返回 `UNSUPPORTED_ACTION` | 无 breaking change；后端收到不支持动作码时返回可读中文引导「请将桌面执行端更新至最新版本以启用评论区巡检」 | 建议先发 `api` / `worker` / `web-merchant`，同步发版 `desktop-agent` |
| 944 `GET /api/v1/merchant/leads` | 完全向下兼容 | 新增可选参数 `viewFilter`（默认 `'ALL'`），旧调用方行为不变 | 无需配套 |
| 946 `proactive_routines` 存量任务 | 完全向下兼容 | 新增 `PUBLIC_COMMENT_PATROL` 枚举值，不影响既有 11 类任务调度 | 无需配套 |
| 数据库迁移 `0064_public_comment_lead_mining.sql` | 纯增量建表与建索引，零存量表改列 | 无锁表风险，可安全在线执行；回滚仅需 `DROP TABLE` 新建 3 表 | 先跑 `pnpm --filter @lingshu/db migrate` 再启服务 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| T1：共享契约与数据库迁移 | `packages/shared`、`packages/db` | 新增 `packages/shared/src/comment-mining.ts`、`packages/db/src/schema/comment-mining.ts`、`packages/db/src/repositories/comment-mining.repo.ts`、`packages/db/migrations/0064_public_comment_lead_mining.sql`；修改 `ids.ts`、`desktop.ts`、`tenant.ts`（`RedisKeys.desktopExecDoneChannel`）、`a2ui-catalog.ts`、`a2ui-actions.ts`、`proactive-routine.ts`、`proactive-routine-labels.ts`、`lead.ts`、`packages/db/src/schema/index.ts`、`packages/db/src/index.ts` | 无 | 迁移成功执行；`pnpm check:constraints`（T1/T2 租户隔离、零物理外键、全中文 COMMENT）通过；契约与标签单测通过 |
| T2：纯领域层与核心编排服务 | `packages/core-domains/src/comment-mining`、`lead`、`agent-ops` | 新增 `comment-mining/domain/{quota,url-whitelist,dedup,local-match,anti-swallow,nickname-match}.ts`、`comment-mining/services/{comment-mining,comment-analysis,comment-attribution}.service.ts`、`comment-mining/{ports,index}.ts` 及配套单测与 PG+Redis 集成测试；修改 `lead/ports.ts` & `lead/lead-ingest.service.ts`（`initialStatus` + `appendTouchpointToLead`）、`agent-ops/desktop-slot-selector.types.ts`、`desktop-slot-selector.ts`（`comment_scan` 选槽）、`proactive-routine.service.ts`、`proactive-routine.executor.ts`（`ASYNC_DISPATCHED`） | T1 | 纯函数单测覆盖 `AC-01/02/05/08` 边界；真机 PG+Redis 集成测试验证预检顺序（BR-04）、去重、双轨入池（`autoHandoff: false`）、`TRIAL` 升级动态解锁与软归因合并且测试数据零残留 |
| T3：桌面端双 Driver | `apps/desktop-agent` | 新增 `drivers/comments-scan.driver.ts`、`drivers/comments-prefill-reply.driver.ts`、`drivers/comments-drivers.test.ts`；修改 `drivers/registry.ts` | T1 | 4 平台 JSON 拦截 + DOM 兜底单测、风控部分成功保底单测、`prefill_reply` 零发送按钮断言与失败回退单测通过 |
| T4：API 路由、Agent 工具与 946 Worker 集成 | `apps/api`、`apps/agent-worker`、`apps/job-worker` | 新增 `apps/api/src/modules/comment-mining/merchant-comment-mining.routes.ts`、`apps/agent-worker/src/system-packs/open-desktop-comments.tools.ts`、`apps/job-worker/src/handlers/comment-scan-settled.handler.ts` 及真机 PG+Redis 集成测试；修改 `apps/api/src/app.ts`、`desktop-wss-handlers.ts`、`apps/agent-worker/src/system-packs/open-desktop-intel.tools.ts`、`apps/job-worker/src/worker-app.ts`、`packages/db/src/repositories/lead.repo.ts` | T2, T3 | 全链路真机 PG+Redis 集成测试通过（含 946 定时巡检、离线队列、余额不足自动暂停、944 `viewFilter`、零数据残留） |
| T5：工作台雷达卡、Modal 与 925/931/944/927 前端适配 | `packages/ui`、`apps/web-merchant`、`apps/web-admin` | 新增 `packages/ui/src/ai/comment-lead-radar-card.tsx`、`comment-lead-radar-card.test.tsx`、`apps/web-merchant/src/pages/workbench/CommentPrefillRiskModal.tsx`；修改 `a2ui-business-cards.tsx`、`public-content-intel-card.tsx`、`content-inspect-card.tsx`、`apps/web-admin/src/gallery/registry.ts`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`、`apps/web-merchant/src/pages/crm/LeadCenterPage.tsx`、931 已发作品列表与 927 侧边栏组件 | T1, T4 | 覆盖 `AC-03/04/05/06/09/10` 前端交互与键盘测试；画廊登记完成；`pnpm check:constraints`（U1–U5、U7/U8）全绿；执行 `web-design-guidelines` 离线逐行审计，P0/P1 清零 |

> **测试计划缺口说明**：Feature 924 当前尚未创建业务测试计划（`test/TEST_PLAN.md`）。本方案新增了桌面端双 Driver、946 异步离线补跑、7 天昵称软归因合并及多档套餐转化卡点等端到端业务路径，建议在方案评审通过后由编排者调用 `my-create-test-plan` 补齐业务验收用例。
