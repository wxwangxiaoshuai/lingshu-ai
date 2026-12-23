# 一键追爆内容工厂与多平台矩阵发布闭环（931）技术方案

> Feature：931-viral-content-factory | 有效需求来源：[PRD v1.0（已冻结 · 2026-12-22）](../spec/PRD.md) · [静态高保真原型](../spec/prototype/index.html) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 8508a78` | 版本：v1.2（已全量收敛 L4 首轮全部 P0/P1/P2、导航重构决策及第二轮复评 5 项 P1 生效条件） | 状态：评审通过（L4）
>
> [返回需求简报](../BRIEF.md) · [供评审代码设计附录（CODE_DESIGN.md）](CODE_DESIGN.md) · [设计评审记录（design_review.md）](../review/design_review.md)

---

## 需求依据与验收

本方案严格对齐已冻结的 [PRD v1.0](../spec/PRD.md)（FR-01～FR-15、CHG-01～CHG-06、UI-01～UI-03、BR-01～BR-18、INV-01～INV-07、AC-01～AC-33）、静态高保真原型 [spec/prototype/index.html](../spec/prototype/index.html)（含 `workspace.css` / `workspace.js` / `composer.js`）以及负责人已确认的导航重构决策（下线 `/content` 历史占位，正式上线 `/viral`「追爆中心」，并将 `/growth` 重构迁移至 `/geo`「AI 搜索获客」）。

- **风险定级**：**L4**（依据：涉及 978 聚合算分与最前置余额预检、四档套餐配额并发防超配、多租户与多门店 RBAC 隔离、桌面端新增 `douyin.video` / `wechat_channels.video` 真实发布与 `viral.benchmark_sweep` / `viral.metrics_collect` 执行协议、异步 FFmpeg 轻量成片状态机、新增独立一级页面 `/viral`、`/growth → /geo` 路由重构与 3 张 A2UI 卡片）。方案评审与代码评审须各派发 **3 位独立评审者** 并执行双 UI 门禁（`lingshu-ui-ux` + `web-design-guidelines` 离线逐行审计）。
- **核心不变量映射（L4 治理证据）**：

| 不变量 | 关联 AC | 保证机制（数据库 / 领域 / 协议） | 失败后状态与恢复动作 | 验证入口 |
|---|---|---|---|---|
| **INV-01 多租户与跨店隔离** | AC-01, 13, 16, 21, 28 | 所有新增表强制 `tenant_id NOT NULL` + `FORCE RLS`；除 `viral_genes` 外全部业务表强制 `store_id TEXT NOT NULL`；Repository 强制必传 `tenantId: TenantId` + `createTenantScope`；Redis Key 前缀 `ls:{tenantId}:viral:*`；服务端按 `TenantContext` 强制裁剪 `storeId`；发布占位与派发前强制经 935 Port 校验 `accountSlotId` 归属 `(tenantId, draft.storeId, draft.platform)`；前端切店/撤权触发 `key` 重置并 `AbortController` 丢弃旧响应 | 越权/跨租户/跨店返回 403/404 零泄露；切店自动清视图 | 真机 PG+RLS 集成测试 + `pnpm check:constraints` (T1–T4) |
| **INV-02 配额防超配与体验周期竞争** | AC-02, 12, 22, 24, 31 | 监控配置新增与 TRIAL 体验发布在 `withTenantTransaction` 内使用 PG 事务咨询锁 `pg_advisory_xact_lock(hashtext('viral_quota:' \|\| tenantId))` / `hashtext('viral_trial:' \|\| tenantId)` 串行校验全租户 `ACTIVE` 总数与 `[periodStart, periodEnd)` 内体验余量（强验 `now >= periodStart && now < periodEnd` 且 `targets.length === 1`）；降级将超配项置 `PAUSED_OVER_QUOTA` 保留不删 | 超额返回 `409 PLAN_QUOTA_EXCEEDED`；明确未发释放预占；跨期回执归原期不挤占新期 | 真机 PG 并发 N-1/N/N+1 集成测试 |
| **INV-03 积分最前置预检与失败零净扣** | AC-03, 06, 16, 29 | 任何外调/抓链/识图/TTS/成片/审批前先调 `CreditQueryPort.getSpendableSummary` + `assertTenantCanConsumeCompute` 只读预检保守上限；所有复合子模型调用透传 `target`、`idempotencyKey` 与 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId }`；产物落库与聚合结算解耦（先持久化产物与 `settlement_payload_json`，再幂等 `settleAggregatedCommit`）；音频轨按 `(normalizedText, voiceId)` 缓存复用，全命中缓存传 `0` 走 `RELEASED_ZERO_USAGE` 零扣分 | 预检失败 402 不建 Hold；执行失败 `releaseHold({ holdId, failureReason })` 零净扣；结算超时留待 `job-worker` 幂等补结绝不丢产物或误释冻；零余额放行已有合规成片免费发布 | 真机计费集成测试 + `model_invocation_logs` 断言 |
| **INV-04 980 合规硬闸门与审批快照** | AC-07, 13, 17, 26, 27, 29, 33 | 成稿/改稿保存即过 `ComplianceGuardService.checkFields`；`BLOCKED`、关联 932 `BLOCKED/UNCHECKED` 素材或 `diffCheckStatus === 'BLOCKED'` 均硬阻断；拆分两层哈希：`viral_drafts.content_snapshot_hash` 锁内容，`viral_approvals` 与 `viral_publish_items` 锁 `target_snapshot_hash`；决策同事务固定锁序（先锁 `viral_drafts FOR UPDATE` 再条件 `UPDATE viral_approvals WHERE status='PENDING'`），强验 `version`、`targetSnapshotHash` 与双权限 + 账号授权；禁用原位直通 `APPROVED_WITH_EDITS` | 改稿撤销旧审批与未发排期并释放占用；撤权阻断派发；迟到批准无效 | 真机 API + 审批并发竞争集成测试 |
| **INV-05 桌面防重发与临时文件清零** | AC-08, 09, 18, 19, 26 | 排期/立即发布前对 `viral_asset_reservations` 联合部分唯一索引原子占位；接管 15m / 上传 30m 硬超时（锚定云端 `stage_started_at`）；**超时/断网默认保守转 `NEEDS_RECONCILE`**，仅收到桌面端明确「提交前中止/平台拒发」结构化回执才置 `FAILED(failure_confirmed_unsubmitted=true)`；桌面点击最终发布按钮前执行同步 `pre-submit-check` 复核授权与版本；桌面端流式落盘 + `finally` 及启动双清临时目录 + 断网终态本地持久化补报队列 | 仅明确未发失败行可重试；待核实由有权人查证后收敛；迟到双成功留双证告警只计一次体验 | 状态机单测 + WSS 断网/超时故障注入测试 |
| **INV-06 回采防风控与幂等净增量回流** | AC-10, 20, 21, 23, 30, 32 | `24h/72h/168h` 衰减窗各宽限 `24h`（左闭右开），恢复仅补最新到期窗其余标 `SKIPPED`；手动刷新受 Redis 2h 冷却锁；作品不可见置 `UNAVAILABLE` 停采；932 侧新增同事务 Port `syncWorkAttributionContributionInTx(tx, tenantId, input)`，按 `(tenant_id, asset_id, source_type, source_object_id)` `UPSERT` 单作品绝对贡献（仅 `impressions`/`leads`，`DEAL` 归 931 基因库）并原子差额更新汇总列；944 归属迁移事件触发 931 重算冲正 | 无嵌套事务死锁，重放天然幂等且永不截底漂移；下修与迟到事件精确冲正；缺失不覆盖、零为有效值 | 真机 PG+Redis 固定时钟集成测试 |
| **INV-07 跨域解耦与 UI 1:1 原型复刻** | AC-11, 15, 25, 28, 33 | 严禁跨域直查 932/944/935/946 表，全部走标准 Port；UI 1:1 复刻原型布局与多态交互，原型硬编码色值 100% 映射至 `tokens.css` 语义层（U1–U3）；全部视觉原语下沉 `@lingshu/ui`，零紫色、零 Drawer、零裸原生控件、严守 A2UI 五类动作契约（U7/U8）；同步完成 `/content` 下线与 `/growth → /geo` 迁移 | `pnpm check:constraints` 全绿 + `web-design-guidelines` 0 P0/P1 | 静态门禁 + 离线逐行审计 + 1440/1280/820px 走查 |

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心闭环**：打通 **「探（手动投喂 + 双模巡检）→ 拆（爆款基因结构化拆解）→ 造（976/947/932 融合差异化成稿 + 零时间轴 3 路径 FFmpeg 轻量成片）→ 审（980 合规硬闸门 + 分级审批）→ 发（桌面端含抖音短视频/视频号拟人矩阵发布）→ 证（24h/72h/7d 衰减回采 + 944 作品级线索 ROI）→ 进（基因库 / 932 素材 / 947 记忆三向反哺）」**。
- **双入口协同与导航重构**：
  1. 商家端侧栏「经营工具（`tools`）」分组下线历史占位 `content`（「内容增长」），正式上线独立一级菜单 `viral`（`label: '追爆中心'`，`path: '/viral'`），**1:1 复刻 [静态高保真原型](../spec/prototype/index.html)** 的视觉层次、交互流与全部场景态（多店/单店/运营/体验用尽/零余额/空素材库/桌面异常/空态/弹窗）。
  2. 同步将既有 `growth` 菜单更名为 **「AI 搜索获客」**，并将路径从 `/growth` 迁移至语义清晰的 `/geo`（全量同步 `a2ui-actions.ts`、`system-capability-pack.ts`、`web-merchant` 路由与 934 相关深链及单测，不留路由技术债）。
  3. 总管家系统能力包 `sys_viral`，在对话流中渲染 3 张严格符合 U7/U8 契约的 A2UI 卡片，并与 `/viral` 居中大弹窗双向衔接。
- **MVP 与复用原则**：
  - 复用 `packages/core-domains/src/assets`（932 已交付，含 `createWorkflowAssetArchive`）、`packages/core-domains/src/lead`（944 扩展 `VIRAL_CONTENT` 来源与 `PAGE_PARAM` 规则）、`packages/agent-runtime`（935 `HandsDispatchPort`）、`packages/core-domains/src/agent-ops`（946 主动托管与 947 记忆）、`packages/kb`（976）、`packages/compliance`（980）、`packages/model-runtime`（977 TTS/ASR/多模态）、`packages/capability-hub`（`createSsrfSafeFetch`）、`packages/core-domains/src/catalog-pricing`（978 `MeteringService`）与 `job-worker` 既有 `runtime-media` FFmpeg 沙箱。
  - **不做范围**：多轨道在线非线性视频剪辑器、商家自主上传 BGM 曲库、自建灰色爬虫集群、独立媒体存储引擎、复杂管理端 BGM 后台。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Client["前端与执行端"]
        WM["web-merchant<br/>/viral 追爆中心 · /geo AI 搜索获客 · Workbench A2UI"]
        WA["web-admin<br/>新开通与存量企业配额覆写 + 桌面执行监控"]
        DA["desktop-agent (Electron)<br/>douyin.video / wechat_channels.video<br/>benchmark_sweep / metrics_collect"]
    end

    subgraph Control["控制面与执行面"]
        API["apps/api<br/>modules/viral/* REST + 审批中心聚合 + pre-submit-check"]
        AW["apps/agent-worker<br/>sys_viral 能力包 + 3 A2UI Cards"]
        JW["apps/job-worker (runtime-media)<br/>独立队列 viral_media_render + 巡检/回采/超时/补结"]
    end

    subgraph Domain["核心域 packages/core-domains/src/viral + 既有复用"]
        VD["viral 业务域<br/>Radar / Deconstruct / Draft / Storyboard<br/>Approval / Publish StateMachine / Metrics / Gene"]
        P932["932 Assets Port<br/>取材/锚点/引用/冷却/同事务绝对贡献回流"]
        P944["944 Lead Port<br/>VIRAL_CONTENT(PAGE_PARAM)/30d 归因/变更冲正"]
        P978["978 Metering + 980 Compliance<br/>最前置预检/聚合结算/补结 + 合规硬闸门"]
        P935["935 Hands + 946 Routine<br/>桌面派发网关(15m/30m) + 免费巡检播报"]
    end

    subgraph Infra["持久化与中间件"]
        PG[(PostgreSQL 16 + FORCE RLS + Advisory Locks)]
        RD[(Redis 锁/冷却/在途合并/回执暂存)]
        COS[(腾讯云 COS 成片/音轨/截图/内置 BGM)]
    end

    WM --> API
    WA --> API
    WM <--> AW
    API --> VD
    AW --> VD
    JW --> VD
    VD --> P932 & P944 & P978 & P935
    P935 <-->|WSS + pre-submit-check| DA
    DA -->|stream.pipeline 流式下载/留证上传| COS
    VD --> PG & RD & COS
    JW -->|FFmpeg + 977 TTS/ASR(AGGREGATE_TO_PARENT)| COS
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D1. 排期素材并发占位与配额锁** | ① 在 931 新增 `viral_asset_reservations` 表，以部分唯一索引 `(tenant_id, platform, account_slot_id, asset_id) WHERE status = 'ACTIVE'` 实现事务级原子占位，并严格按 `.strict()` `AssetReferenceSchema` 同事务调用 932 `syncAssetReferencesInTx` 锁引用（释放与回流走系统上下文豁免撤权/冻结拦阻）；② 监控配额与 TRIAL 3 次预占统一使用 PG 事务咨询锁 `pg_advisory_xact_lock`（免建冗余锁表） | 备选：建独立锁表或侵入 932 冷却表，增加表维护负担或破坏既有冷却语义。本方案零冗余表且满足 AC-18/22 原子性 | 待复评 | §2.1.1 / [CODE_DESIGN.md §3](CODE_DESIGN.md) |
| **D2. 932 同事务绝对贡献 UPSERT 回流（CHG-06）** | 严禁事务内嵌套开新事务。为 932 新增同事务 Port `syncWorkAttributionContributionInTx(tx, tenantId, input)` 与 `asset_work_contributions` 明细表：按 `(tenant_id, asset_id, source_type, source_object_id)` 记录单作品绝对贡献（仅 `impressions`/`leads`，`DEAL` 归 931 基因库），每次 `UPSERT` 替换绝对值并原子差额更新 `assets` 汇总列。931 侧 `viral_metrics_sync_baselines` 仅保留基因库确认基线，移除二阶段冗余字段 | 备选：跨事务调 `ingestAssetAttributionMetrics` 传正负 delta，但会产生连接池死锁、重放 `409` 与截底漂移风险 | 待复评 | §2.3.5 / [CODE_DESIGN.md §5](CODE_DESIGN.md) |
| **D3. 944 作品归因扩展与迟到冲正闭环（CHG-05）** | 扩展 944 `LeadAttributionRuleType` 新增 `PAGE_PARAM`，`LeadAttributionRuleSyncPort` 新增 `sourceChannel: 'VIRAL_CONTENT'`（映射 `sourceObjectType = 'VIRAL_WORK'`、独立中文前缀、冲突显式抛 `409`）；`IngestLeadInput` 增加可选 `touchedAt?: Date`；`LeadAttributionQueryPort` 新增 `queryViralAttributionMetrics`（保留 `qualifiedCount`，新增 `intentACount` 独立去重）；944 迟到事件触发归属迁移时发领域事件驱动 931 重算冲正旧/新作品 | 备选：复用 GEO 通道，会污染 934 GEO 看板且无法区分 `intentACount` 与 `PAGE_PARAM` | 待复评 | §2.3.5 / [CODE_DESIGN.md §5](CODE_DESIGN.md) |
| **D4. 独立 `viral_approvals` + 两层快照哈希** | 拆分两层哈希：`viral_drafts.content_snapshot_hash` 锁内容，`viral_approvals` 与 `viral_publish_items` 锁 `target_snapshot_hash = sha256(contentSnapshotHash, platform, accountSlotId, scheduledAt)`；新增独立 `viral_approvals` 表支持 `/viral` 页面无 Agent 会话送审与 `sys_viral` 送审双入口，聚合进统一 `/approvals` 审批中心；决策固定锁序（先锁 `viral_drafts` 再原子转出审批单），禁用原位直通 `APPROVED_WITH_EDITS` | 备选：直接写 `hitl_approvals`，但该表强依赖非空 `sessionId/runId/toolCallId` 且单权限校验无法覆盖 `desktop.operate` 与账号授权 | 待复评 | §2.3.2 / [CODE_DESIGN.md §3](CODE_DESIGN.md) |
| **D5. 977/978 聚合计费、音频复用与落库解耦** | 所有 931 子模型调用透传 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId }`；复用 `tts.fileId` 免重复上传；`voiceFallbackApplied === true` 禁写缓存，写入用 `ON CONFLICT DO NOTHING` 防孤儿；全命中缓存统一传 `0` 走 `RELEASED_ZERO_USAGE`；先持久化成片产物与 `settlement_payload_json`，再幂等结算，结算超时交 `job-worker` 补结绝不丢产物 | 备选：结算放落库前或在 `catch` 误释冻，存在扣费丢产物或账实错乱风险 | 待复评 | §2.3.3 / [CODE_DESIGN.md §4](CODE_DESIGN.md) |
| **D6. 桌面端保守对账、`pre-submit-check` 与云端超时对齐** | ① 超时/断网默认保守转 `NEEDS_RECONCILE`，仅收到桌面端明确「提交前中止/平台拒发」结构化回执才置 `FAILED(failure_confirmed_unsubmitted=true)`；② 桌面端点击最终发布按钮前同步调用 `pre-submit-check` 复核版本/授权/撤权；③ 同步改造云端 `desktop-sweeper.handler.ts` 与桌面端 `slot-manager.ts` 按任务透传 `15m/30m` 超时（锚定云端 `stage_started_at`），统一 `stream.pipeline` 流式落盘、启动双清临时目录与断网终态本地持久化补报队列 | 备选：沿用云端 10m/15m 硬编码或凭云端 `submit_attempted=false` 判未发，会导致提前误杀或断网双帖 | 待复评 | §2.3.4 / [CODE_DESIGN.md §3](CODE_DESIGN.md) |
| **D7. 导航重构与 1:1 原型 UI 下沉 `@lingshu/ui`** | 下线 `/content` 占位、正式上线 `/viral`「追爆中心」、将 `/growth` 更名为「AI 搜索获客」并迁至 `/geo`；追爆专属视觉单元统一封装于 `packages/ui/src/viral/` 与 `packages/ui/src/ai/a2ui-viral-cards.tsx`，原型硬编码色值 100% 映射 `tokens.css` 语义层（U1–U4），全部登记画廊 `registry.ts` | 备选：保留 `/growth` 或在业务层裸写样式，会遗留路由技术债或违反门禁 U1–U4 | 已确认（导航）/ 待复评（组件） | §2.3.6 / [CODE_DESIGN.md §6](CODE_DESIGN.md) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（PostgreSQL 16 + `FORCE RLS` + 零物理外键）

所有新增表位于 `packages/db/src/schema/viral.ts`，迁移文件 `packages/db/migrations/0057_viral_content_factory.sql`；944 归因扩展与 932 同事务贡献表迁移位于 `packages/db/migrations/0058_lead_assets_viral_ext.sql`。全表强制 `tenant_id TEXT NOT NULL`、`FORCE ROW LEVEL SECURITY`、全中文 `COMMENT`、零 `FOREIGN KEY`/`REFERENCES`、逻辑外键全建索引；除 `viral_genes` 外全部业务表强制 `store_id TEXT NOT NULL`。

```mermaid
erDiagram
    viral_monitors ||--o{ viral_radar_items : "discovers"
    viral_radar_items ||--o{ viral_tasks : "spawns"
    viral_genes ||--o{ viral_tasks : "reuses"
    viral_tasks ||--o{ viral_drafts : "has_platform_drafts"
    viral_drafts ||--o{ viral_render_jobs : "renders_video"
    viral_drafts ||--o{ viral_approvals : "requests_approval"
    viral_drafts ||--o{ viral_publish_items : "dispatches_targets"
    viral_publish_items ||--o{ viral_asset_reservations : "locks_assets"
    viral_publish_items ||--o{ viral_metrics_snapshots : "collects_24h_72h_7d"
    viral_publish_items ||--o{ viral_metrics_sync_baselines : "syncs_to_gene"
    viral_trial_publish_ledgers }o--|| viral_publish_items : "tracks_trial_3_quota"
```

**核心表结构清单**（Branded ID 统一注册于 `packages/shared/src/ids.ts`）：

| 表名 | PK / 前缀 | 核心字段（均带中文 COMMENT） | 关键唯一与查询索引 |
|---|---|---|---|
| `viral_monitors` | `id` (`vmon_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `monitor_type` (`KEYWORD`/`BENCHMARK_ACCOUNT`), `platform` (可空), `target_value`, `display_name`, `sensitivity` (`LOOSE`/`STANDARD`/`STRICT`), `status` (`ACTIVE`/`PAUSED_OVER_QUOTA`/`DISABLED`), `last_swept_at`, `created_by`, `deleted_at` | **`UNIQUE NULLS NOT DISTINCT (tenant_id, store_id, monitor_type, platform, target_value) WHERE deleted_at IS NULL`**; `IDX(tenant_id, status)` |
| `viral_radar_items` | `id` (`vrad_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `monitor_id` (可空), `source_type` (`RADAR_KEYWORD`/`RADAR_BENCHMARK`/`MANUAL_LINK`/`MANUAL_IMAGE`/`MANUAL_TEXT`), `platform`, `source_url`, `source_external_id`, `canonical_dedup_key`, `title`, `author_name`, `cover_file_id`, `duration_sec`, `image_count`, `metrics_json`, `high_potential_reason`, `is_high_potential`, `broadcasted_at`, `recommended_format`, `status` (`NEW`/`IGNORED`/`CONVERTED`), `published_at`, `created_at` | `UNIQUE(tenant_id, store_id, canonical_dedup_key)`; `IDX(tenant_id, store_id, status, created_at DESC)` |
| `viral_genes` | `id` (`vgen_`) | `tenant_id NOT NULL`, `store_id` (NULL 表示 `BRAND_SHARED`), `scope` (`BRAND_SHARED`/`STORE_ONLY`), `name`, `hook_type`, `recommended_format`, `structure_json`, `preview_asset_ids_json`, `reuse_count`, `total_leads_attributed`, `total_deals_won`, `last_reused_at`, `source_task_id`, `deleted_at` | `IDX(tenant_id, scope, store_id) WHERE deleted_at IS NULL` |
| `viral_tasks` | `id` (`vtsk_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `source_type`, `radar_item_id`, `gene_id`, `title`, `input_payload_json`, `deconstruct_json`, `status` (`ViralTaskStatus`), `active_hold_id`, `created_by`, `created_at`, `updated_at` | `IDX(tenant_id, store_id, status, updated_at DESC)` |
| `viral_drafts` | `id` (`vdft_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `task_id`, `platform`, `content_format` (`IMAGE_NOTE`/`LIGHT_VIDEO`/`SPOKEN_SCRIPT`), `version` (int), **`content_snapshot_hash`** (sha256 锁定内容全字段), `title`, `body_text`, **`sections_json`** (`{ opening, body, cta }` 供 BR-16 差异化比对), `hashtags_json`, `script_text`, `storyboard_json` (3–6 段卡片), `video_pack_json` (`lightVideoPath`/`voiceId`/`bgmId`/`subtitleStyle`), `rendered_video_file_id`, `rendered_cover_file_id`, `rendered_for_version` (int), `attribution_source_object_id` (`vwrk_` 前缀), `attribution_hook_json`, `compliance_status` (`PASS`/`WARNING`/`BLOCKED`), `compliance_result_json`, `diff_check_status` (`PASS`/`BLOCKED`), `diff_summary`, `updated_at` | `UNIQUE(tenant_id, task_id, platform, content_format)`; `IDX(tenant_id, store_id, task_id)` |
| `viral_approvals` | `id` (`vapp_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `task_id`, `draft_id`, `draft_version`, `platform`, `account_slot_id`, `scheduled_at` (可空), **`target_snapshot_hash`** (sha256 锁定 `contentSnapshotHash + platform + accountSlotId + scheduledAt`), `requester_user_id`, `status` (`PENDING`/`APPROVED`/`REJECTED`/`SUPERSEDED`/`CANCELLED`), `decided_by`, `decided_at`, `decision_note`, `idempotency_key`, `created_at` | **`UNIQUE(tenant_id, draft_id, account_slot_id) WHERE status = 'PENDING'`**（防空素材重复送审双帖）; `UNIQUE(tenant_id, idempotency_key)`; `IDX(tenant_id, store_id, status, created_at DESC)`; `IDX(tenant_id, draft_id, status)` |
| `viral_audio_tracks` | `id` (`vaud_`) | `tenant_id NOT NULL`, `audio_hash` (sha256 of `normalizedText + voiceId`), `voice_id`, `cos_file_id`, `duration_ms`, `created_at` | `UNIQUE(tenant_id, audio_hash)` (免重跑 TTS 复用真源；容灾音色禁写) |
| `viral_render_jobs` | `id` (`vrnd_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `draft_id`, `draft_version`, `light_video_path`, `reused_tts_count`, `synthesized_tts_count`, `status` (`QUEUED`/`RUNNING`/`SUCCEEDED`/`FAILED`/`CANCELLED`), `hold_id`, **`settlement_status`** (`PENDING`/`SETTLED`/`RELEASED`), **`settlement_payload_json`** (落库解耦供补结), `output_video_file_id`, `output_cover_file_id`, `duration_ms`, `error_code`, `error_message`, `started_at`, `finished_at` | `IDX(tenant_id, draft_id, draft_version)`; `IDX(settlement_status, finished_at) WHERE settlement_status = 'PENDING'` |
| `viral_publish_items` | `id` (`vpub_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `task_id`, `draft_id`, `draft_version`, **`target_snapshot_hash`**, `approval_id` (可空), `platform`, `account_slot_id`, `account_display_name`, `authorizer_user_id`, `scheduled_at` (可空), `status` (`SCHEDULED`/`DISPATCHING`/`PUBLISHING`/`NEED_HUMAN`/`NEEDS_RECONCILE`/`PUBLISHED`/`FAILED`/`CANCELLED`), `desktop_execution_id`, `stage_started_at`, `submit_attempted` (boolean), `failure_confirmed_unsubmitted` (boolean), `published_url`, `platform_work_id`, `evidence_file_ids_json`, `duplicate_evidence_json`, `attribution_sync_status` (`PENDING`/`SYNCED`/`FAILED`), `metrics_status` (`SCHEDULED`/`COLLECTED`/`UNAVAILABLE`/`FAILED`), `next_collect_window` (`24H`/`72H`/`168H`/NULL), `next_collect_due_at` (可空), **`latest_metrics_json`** (冗余最新有效指标防 ROI 列表 N+1), `hidden_from_list` (boolean，支持归档隐藏), `idempotency_key`, `published_at`, `created_at`, `updated_at` | `UNIQUE(tenant_id, idempotency_key)`; `IDX(tenant_id, store_id, status)`; `IDX(tenant_id, desktop_execution_id)`; 4 个极稀疏部分索引：① `IDX(status, stage_started_at) WHERE status IN ('DISPATCHING','PUBLISHING','NEED_HUMAN')`（超时扫描）；② `IDX(next_collect_due_at) WHERE status = 'PUBLISHED' AND metrics_status = 'SCHEDULED' AND next_collect_due_at IS NOT NULL`（回采调度）；③ `IDX(updated_at) WHERE status = 'PUBLISHED' AND attribution_sync_status IN ('PENDING','FAILED')`（944 规则补录）；④ `IDX(scheduled_at) WHERE status = 'SCHEDULED'`（排期触发） |
| `viral_asset_reservations` | `id` (`vres_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `publish_item_id`, `platform`, `account_slot_id`, `asset_id`, `status` (`ACTIVE`/`RELEASED`/`CONVERTED_COOLDOWN`), `created_at`, `released_at` | **`UNIQUE(tenant_id, platform, account_slot_id, asset_id) WHERE status = 'ACTIVE'`** (AC-18 原子防并发撞车) |
| `viral_trial_publish_ledgers` | `id` (`vtpl_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `period_start`, `period_end`, `publish_item_id`, `status` (`RESERVED`/`CONSUMED`/`RELEASED`/`OVERFLOW_ANOMALY`), `created_at`, `updated_at` | `UNIQUE(tenant_id, publish_item_id)`; `IDX(tenant_id, period_start, period_end, status)` (AC-22 体验 3 次原子预占) |
| `viral_metrics_snapshots` | `id` (`vmts_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `publish_item_id`, `window_type` (`24H`/`72H`/`168H`/`MANUAL`), `revision` (bigint 单调递增), `collected_at`, `status` (`COLLECTED`/`SKIPPED`/`UNAVAILABLE`/`FAILED`), `impressions` (可空), `plays` (可空), `likes` (可空), `collects` (可空), `comments` (可空), `shares` (可空), `created_at` | `IDX(tenant_id, publish_item_id, collected_at DESC, revision DESC)` |
| `viral_metrics_sync_baselines` | `id` (`vmsb_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `publish_item_id`, `gene_id`, `metric_key` (`LEAD`/`DEAL`), `confirmed_value` (bigint), `updated_at` | `UNIQUE(tenant_id, publish_item_id, gene_id, metric_key)`（931 基因库冲正基线；932 改走同事务 `asset_work_contributions` 绝对贡献 UPSERT，无需二阶段冗余字段） |
| `viral_reconcile_audits` | `id` (`vrec_`) | `tenant_id NOT NULL`, `store_id NOT NULL`, `publish_item_id`, `operator_user_id`, `conclusion` (`CONFIRMED_PUBLISHED`/`CONFIRMED_UNSUBMITTED`/`STILL_UNKNOWN`), `evidence_ref_json`, `created_at` | `IDX(tenant_id, publish_item_id, created_at DESC)` |

**0058 迁移补齐的 932 / 944 支撑结构**（`packages/db/migrations/0058_lead_assets_viral_ext.sql`）：
- **932 新增 `asset_work_contributions` 表**（带 `FORCE RLS` 与中文 `COMMENT`）：`(id, tenant_id NOT NULL, asset_id NOT NULL, source_type NOT NULL, source_object_id NOT NULL, impressions BIGINT NOT NULL DEFAULT 0, leads BIGINT NOT NULL DEFAULT 0, updated_at TIMESTAMPTZ NOT NULL)`，唯一索引 `UNIQUE(tenant_id, asset_id, source_type, source_object_id)`。
- **944 `lead_touchpoints` 补齐复合索引**：`IDX(tenant_id, source_object_id, created_at)` 与 `IDX(tenant_id, lead_id, created_at DESC)`，保障 30 天窗口与迟到重算零全表扫描。

**Redis Key 规范**（统一登记于 `packages/shared/src/tenant.ts` 的 `RedisKeys`）：
- `viralMetricsManualCooldown(tenantId, accountSlotId, publishItemId)` → `ls:{tenantId}:viral:metrics_cd:{accountSlotId}:{publishItemId}`（TTL 7200s，AC-10 2 小时冷却）
- `viralRadarManualRefreshCooldown(tenantId, storeId)` → `ls:{tenantId}:viral:radar_cd:{storeId}`（TTL 1800s，30 分钟冷却）
- `viralMetricsInflight(tenantId, publishItemId)` → `ls:{tenantId}:viral:metrics_inflight:{publishItemId}`（TTL 600s，BR-17 手动与自动在途合并）
- `viralPublishDispatchLock(tenantId, publishItemId)` → `ls:{tenantId}:viral:pub_lock:{publishItemId}`（分布式锁，复用 `createRedisLock`）
- `viralExternalReceipt(tenantId, opId)` → 复用 `RedisKeys.externalOperationReceipt`

#### 2.1.2 数据流与状态机设计

**1. 单条发布明细（`viral_publish_items`）保守防重发与超时状态机（BR-08 / BR-09 / BR-15）**：

```mermaid
stateDiagram-v2
    [*] --> SCHEDULED : 原子占位素材+体验预占(若TRIAL)
    [*] --> DISPATCHING : 立即发布(原子占位+预占)
    SCHEDULED --> CANCELLED : 改稿/撤权/人工取消(释放占位与预占)
    SCHEDULED --> DISPATCHING : 到达排期且复核版本/授权/935账号/素材通过
    DISPATCHING --> PUBLISHING : 桌面端ACK受理(记录stage_started_at)
    DISPATCHING --> FAILED : 桌面端明确未受理或提交前中止(释放占位与预占)
    DISPATCHING --> NEEDS_RECONCILE : 30s未收到ACK或断网(保守待核实)
    PUBLISHING --> NEED_HUMAN : 触发滑块/登录失效(启动15m接管计时)
    NEED_HUMAN --> PUBLISHING : 15m内人工验证后pre-submit-check复核通过
    NEED_HUMAN --> FAILED : 收到桌面端明确提交前中止回执(释放占位与预占)
    NEED_HUMAN --> NEEDS_RECONCILE : 15m超时或断网(默认保守待核实)
    PUBLISHING --> PUBLISHED : 收到作品回链+留证(转7天冷却+激活944规则+排24h/72h/7d回采)
    PUBLISHING --> FAILED : 收到桌面端明确提交前中止或平台明确拒发回执
    PUBLISHING --> NEEDS_RECONCILE : 30m上传超时/断网/回执丢失(默认保守待核实)
    NEEDS_RECONCILE --> PUBLISHED : 有权人/查重证实已发(留证+转冷却)
    NEEDS_RECONCILE --> FAILED : 有权人凭提交前中止/平台拒发证据证实未发(释放占位)
    FAILED --> DISPATCHING : 仅failure_confirmed_unsubmitted=true允许单行重试
```

- **保守对账铁律（P0-5 / R2-P1-3）**：严禁仅凭云端 `submit_attempted === false` 判定未提交（桌面端本地点击提交后即断网会导致云端仍为 `false`）。**所有超时（`DISPATCHING` 30s / `NEED_HUMAN` 15m / `PUBLISHING` 30m）与断网失联一律先经 WSS 网关补发 `cancelExecution` 并默认保守转 `NEEDS_RECONCILE`**（即使 935 sweeper 将底层 `NEED_HUMAN` 超时标为 `FAILED`，931 回调也一律保守转 `NEEDS_RECONCILE`）；只有收到桌面端结构化明确回执（`PRE_SUBMIT_ABORTED` / `PLATFORM_REJECTED`）或人工核实凭证据确认未发时，才置 `FAILED(failure_confirmed_unsubmitted = true)` 并释放占用。
- **父级追爆任务汇总态（BR-09）**：若存在任意 `NEEDS_RECONCILE` → 父态 `NEEDS_RECONCILE`；否则存在任意 `NEED_HUMAN` → `NEED_HUMAN`；否则存在任意 `SCHEDULED`/`DISPATCHING`/`PUBLISHING` → `PUBLISHING`；全终态后：全 `PUBLISHED` → `PUBLISHED`；有 `PUBLISHED` 且有 `FAILED`/`CANCELLED` → `PARTIAL_SUCCESS`；全 `CANCELLED` → `CANCELLED`；其余 → `FAILED`。
- **迟到回执处理（BR-09 / BR-15）**：旧执行迟到上报 `PUBLISHED` 凭真实 `platformWorkId` 幂等补记，立刻取消尚未提交的重试单；若新旧两次均已发，保留双份 `duplicate_evidence_json`、发运营告警、停止再发，同一逻辑明细只计一次 TRIAL 体验（若原次数已释放且本期已满，登记 `OVERFLOW_ANOMALY` 封停本期新增体验，不挤占新周期）；旧失败绝不覆盖 `PUBLISHED`。

**2. 手动投喂 + 拆解 + 聚合结算流（BR-02 / BR-14）**：
1. 本地校验输入（链接格式 / 图片 ≤6 张且 JPG·PNG·WebP ≤10MB / 文本 ≤5000 字）+ 租户非 `FROZEN_READONLY` + `content.generate` 权限 + `storeId` 合法性。
2. **最前置只读预检**：调用 `CreditQueryPort.getSpendableSummary` 与 `assertTenantCanConsumeCompute` 核对本次动作保守费用上限（含识图 + 拆解），不通过直接返回 `402 INSUFFICIENT_CREDITS`（附 COPY-10），**零抓取、零识图、零桌面探测、零 Hold**。
3. 链接解析优先走云端 `createSsrfSafeFetch`；遇反爬且操作者具备 `desktop.operate` 与本店在线槽位时尝试桌面端只读读取（运营无 `desktop.operate` 时绝不借用老板槽位）；失败直接返回 `422 LINK_RESTRICTED` 引导原位切截图/口播文（COPY-02），不建 Hold。
4. 建立单笔父级聚合 Hold（`viral.deconstruct`），所有子模型调用透传 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId }`；拆解完成后先持久化 `deconstruct_json` 与 `settlement_payload_json`，再单笔调用 `MeteringService.settleAggregatedCommit` 结算，执行失败 `releaseHold({ holdId, failureReason })` 零净扣。

#### 2.1.3 接口设计（REST API + 桌面端同步校验 + `sys_viral` 工具）

**1. 商家端 REST API（`apps/api/src/modules/viral/viral.routes.ts`，前缀 `/api/v1/viral`）**：

| 方法与路径 | 权限与前置校验 | 关键输入 / 输出 | 幂等与错误处理 |
|---|---|---|---|
| `GET /monitors` | `content.generate` | Query: `storeId?` → 返回套餐配额（`used/max`）、灵敏度、关键词与对标号列表（含 `PAUSED_OVER_QUOTA`） | 服务端按角色裁剪 `storeId` |
| `PUT /monitors` | `content.publish`（运营 403） | Body: `{ storeId, sensitivity, keywords[], benchmarkAccounts[] }` | PG 咨询锁串行统计全租户跨店 `ACTIVE` 总数，保留未删的 `PAUSED_OVER_QUOTA`；超限返回 `409 PLAN_QUOTA_EXCEEDED` |
| `GET /radar` | `content.generate` | Query: `storeId?`, `sourceType?`, `includeIgnored?`, `cursor?` → 爆款雷达列表 + 冷却倒计时 | 发现列表 0 积分 |
| `POST /radar/refresh` | `content.publish` + `desktop.operate`（对标号） | Body: `{ storeId }` → 触发云端词 + 桌面号巡检 | Redis 30m 冷却；返回 `429` 附剩余分钟 |
| `POST /radar/:id/ignore` / `restore` | `content.generate` | 切换 `IGNORED` / `NEW` | 幂等 |
| `POST /tasks/feed` | `content.generate` + 最前置余额预检 | Body: `{ storeId, inputType, referenceLink?, imageFileIds?, referenceText?, idempotencyKey }` → 创建任务并拆解 | 链接受限返回 `422 LINK_RESTRICTED`（不扣分）；余额不足返回 `402` |
| `POST /tasks/:id/deconstruct/retry` | `content.generate` + 最前置余额预检 | Body: `{ idempotencyKey }` → 对失败任务重新发起拆解 | 幂等防重 |
| `GET /tasks` / `GET /tasks/:id` | `content.generate` | 返回任务列表 / 任务详情（含多平台 `drafts`、当前 `renderJob`、`approvals`、`publishItems` 与冲突提示） | 单店折叠门店字段 |
| `POST /tasks/:id/generate` | `content.generate` + 最前置余额预检 | Body: `{ platforms[], formats[], attributionHookType?, geneId?, idempotencyKey }` → 融合 976/947/932 生成差异化草稿（同步写入 `sections_json`） | 932 空库降级不阻断（返回 `coldStartAssetsEmpty: true`） |
| `PUT /drafts/:draftId` | `content.generate` | Body: `{ expectedVersion, title?, bodyText?, sections?, hashtags?, scriptText?, storyboard?, videoPack? }` → 保存、递增版本、**0 积分触发 980 文本复检 + 同任务关联草稿差异化联动重算**、若改受影响项同事务作废旧审批并取消未发排期 | 乐观锁 `expectedVersion` 防并发覆写；纯脚本修改无成片/审批副作用 |
| `POST /drafts/:draftId/render` | `content.generate` + 最前置余额预检 | Body: `{ expectedVersion, idempotencyKey }` → 前置预估时长（>60s 阻断）、批量查 `audioHash` 命中率、入队独立队列 `viral_media_render` | 仅换素材/字幕/BGM 全命中缓存时 0 积分（`RELEASED_ZERO_USAGE`） |
| `POST /render-jobs/:jobId/cancel` | `content.generate` | 取消在途渲染任务，释放未结算 Hold | 幂等，已终态返回 `409` |
| `POST /tasks/:id/publish` | `content.generate`（运营送审）或 `content.publish` + `desktop.operate`（直接确认） | Body: `{ targets: [{ draftId, expectedVersion, contentSnapshotHash, accountSlotId, scheduledAt? }], idempotencyKey }` | 强验 980 非 `BLOCKED`、`diffCheckStatus !== 'BLOCKED'`、视频版本就绪、935 账号归属门店/平台/授权、TRIAL 余量（`targets.length === 1`）与 DB 级实时鉴权；**运营送审仅做只读预检并建 `viral_approvals`（不提前写素材占位或体验预占）**；直接确认方执行素材原子占位与体验预占 |
| `POST /approvals/:approvalId/decide` | `content.publish` + `desktop.operate` | Body: `{ decision: 'APPROVED' \| 'REJECTED', note? }`（与 `HITL_DECISION` 枚举一致，追爆禁直通 `APPROVED_WITH_EDITS`） | 事务开头显式 DB 级实时复核操作者 `ACTIVE`/双权限/门店与租户非冻结；固定锁序（先锁 `viral_drafts` 再原子转出 `viral_approvals`），校验版本/哈希/账号授权并入队发布；`agent-hitl.service.ts` 按 `vapp_` 前缀统一路由分发，覆盖 `/workbench` 与 `/approvals` 双入口 |
| `POST /publish-items/:itemId/retry` | `content.publish` + `desktop.operate` | 仅 `FAILED && failureConfirmedUnsubmitted` 允许单行重新预检占位并派发 | 非明确未发返回 `409` |
| `POST /publish-items/:itemId/resume` | `content.publish` + `desktop.operate` | `NEED_HUMAN` 人工验证完成后续跑（15m 内且复核授权） | 超时返回 `409` |
| `POST /publish-items/:itemId/reconcile` | `content.publish` + `desktop.operate` | Body: `{ action: 'AUTO_CHECK' \| 'MANUAL_CONFIRM', conclusion?, evidenceRef? }` | 核实防重发，写 `viral_reconcile_audits` |
| `POST /publish-items/:itemId/cancel` | `content.publish` | 取消尚未提交的 `SCHEDULED` 排期并释放素材占位与体验预占（系统上下文释放 932 引用） | `NEEDS_RECONCILE` 禁止取消解锁 |
| `POST /publish-items/:itemId/archive-hide` | `content.publish` | 将已失败/已取消的历史明细从默认列表隐藏（不物理删，保留审计与去重） | 幂等 |
| `POST /desktop/pre-submit-check` | 桌面端设备凭证（内部网关鉴权） | Body: `{ desktopExecutionId, publishItemId }` → 桌面端点击最终发布按钮前同步复核任务未取消、版本快照一致、`authorizerUserId` 仍具双权限与账号授权、租户非冻结 | **Fail-Closed**：任一不通过或遇网络超时/5xx 严禁点击发布按钮，桌面端立即中止并上报 `PRE_SUBMIT_ABORTED` |
| `GET /genes` / `POST /genes/from-task/:taskId` | `content.generate` | 爆款基因库查询与沉淀；多店 `store_manager` 仅只读复用 `BRAND_SHARED` | — |
| `GET /roi/summary` / `GET /roi/works` / `GET /roi/works/:itemId/trend` | `content.generate`（无 `lead.view` 时服务端剥离线索/意向/成交/金额字段） | 直读 `latest_metrics_json` + 批量 `sourceObjectIds[]` 单次调 944，返回 4 枚 KPI、作品表现与关联 932 素材 | 零 N+1；严格按 BR-12/BR-18 口径计算 |
| `POST /roi/works/:itemId/refresh` | `content.publish` + `desktop.operate` | 派发 `viral.metrics_collect` 手动刷新 | 2h Redis 冷却，命中返回 `429`（COPY-08） |

**2. 总管家 `sys_viral` 能力包（`apps/agent-worker/src/system-packs/sys-viral.pack.ts`）**：
- 注册至 `SYSTEM_CAPABILITY_PACK_CODES`：`sys_viral`，鉴权 `workspace.chat` + `content.generate`（非租户级角色强制注入 `ctx.storeId` 防跨店穿透）。
- 提供 5 个最小收敛工具：`viral_feed_and_deconstruct`（输出 `viral_deconstruct_card`）、`viral_generate_drafts`（输出 `viral_draft_card`）、`viral_submit_or_publish`（按角色走 `HITL_DECISION` 审批或直接确认，输出 `viral_publish_card`）、`viral_query_radar`、`viral_query_roi`。
- A2UI 白名单与目录扩展（`packages/shared/src/a2ui-actions.ts`、`packages/shared/src/a2ui-catalog.ts`、`packages/shared/src/system-capability-pack.ts`）：
  - `ALLOWED_MERCHANT_ROUTE_PREFIXES`：新增 `'/viral'`，并将 `'/growth'` 重构替换为 `'/geo'`；
  - `MERCHANT_DEEP_LINK_REGISTRY`：新增 `viral_center`（`/viral`）、`viral_task_detail`（`/viral?tab=tasks&taskId=...`）、`viral_roi`（`/viral?tab=roi`），同时将既有 GEO 深链前缀 `/growth` 迁移至 `/geo`；
  - `A2UI_DIRECT_API_KEYS`：新增 `viral.retry_publish`、`viral.reconcile_publish`、`viral.refresh_metrics`；
  - `LIQUID_INSPECT_MODAL_KINDS`：新增 `viral_storyboard_editor`；
  - `a2ui-catalog.ts`：登记 `viral_deconstruct_card`、`viral_draft_card`、`viral_publish_card` 3 张卡的 Zod Schema 与 4 个桌面新 Driver；**严格遵守 `INSPECT_NAV` 仅传 `{ routePath }`（经 `buildMerchantDeepLink` 生成）或 `{ modalKind, refId }`，动作名严禁触碰 `A2UI_FORBIDDEN_ACTION_DOMAIN_RE` 黑名单前缀（采用 `viral.request_publish` 而非 `publish.*`）**，并支持 4 态与历史回放 `resolvedState`。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值 / 缺失行为 | 生效时机 |
|---|---|---|---|
| `PLAN_CATALOG[*].viral` | `packages/billing/src/domain/plans.ts` 四档追爆配额唯一真源 | `TRIAL(2/2/WEEKLY_2/3次体验/禁自动矩阵)`、`LITE(5/5/DAILY_1)`、`PRO(15/15/DAILY_1)`、`ENTERPRISE(50/50/DAILY_2)` | 发版生效，支持 `CustomEntitlementsOverride.viral` 覆盖 |
| `VIRAL_BGM_MANIFEST` | `packages/shared/src/viral.ts` 常量清单，指向平台公共 COS 路径 `platform/viral/bgm/{id}.mp3` | 6 项（`bgm_none` + 5 首免版权 BGM），文件缺失时自动降级静音并打告警日志不阻断合成 | 运行时读取 |
| `VIRAL_FFMPEG_TIMEOUT_MS` | `apps/job-worker` 轻量成片单次 FFmpeg 超时上限 | `180000`（180s，对应 NFR-01） | Worker 启动 |
| `VIRAL_MEDIA_RENDER_QUEUE` | `apps/job-worker` 独立物理队列名 `viral_media_render` | 独立 `concurrency: 2`，隔离 `ASYNC_WORKLOAD` 防互饿 | Worker 启动 |

---

### 2.3 分模块详细设计

#### 2.3.1 套餐权益与双模定时巡检（FR-02 / FR-13 / CHG-01 / CHG-02）

- **配额真源、并发锁与降级保护**：在 `packages/shared/src/viral.ts` 定义 `ViralPlanEntitlementsSchema`，嵌入 `PlanSpec.viral` 与 `CustomEntitlementsOverrideSchema.viral`。`PUT /monitors` 在事务内先获取 `pg_advisory_xact_lock(hashtext('viral_quota:' || tenantId))`，统计全租户跨店 `ACTIVE` 监控项总数，保留未显式删除的 `PAUSED_OVER_QUOTA` 项不隐式清理。订阅降级回调扫描租户 `ACTIVE` 监控项，超出新套餐上限的按 `created_at DESC` 自动置为 `PAUSED_OVER_QUOTA`。
- **946 主动托管免费巡检接入（P0-7 / P1-5）**：
  - `packages/shared/src/proactive-routine.ts`：`ROUTINE_TYPES` 新增 `VIRAL_BENCHMARK_SWEEP`，**同步更新 `getRoutineKindByType` 将其归为 `'SCHEDULED'`**。
  - `packages/core-domains/src/agent-ops/proactive-routine.executor.ts`：将 `VIRAL_BENCHMARK_SWEEP` 加入 `skipCreditGate`（豁免 50 积分准入门槛，保障零余额租户免费巡检，AC-02），并实现 `viralBenchmarkSweepTrigger`。
  - **行业词（云端 `open_web`）**：按 BR-17 校验 `hasVerifiableUrlAndTime && publishedWithin7d && industryMatched && keywordMatched`，满足「平台公开热榜在榜」或「≥2 家独立来源印证」才标 `isHighPotential = true`。
  - **精准对标号（桌面端 `viral.benchmark_sweep`）**：执行前经 `userRepository` 复核监控配置委托人 `created_by` 仍具本店 `desktop.operate` 权限（撤权则停派并发送撤权告警通知）；按 BR-13 过滤近 7 天、非匿名、完整赞藏评样本，样本 ≥5 条且和 >0 时，采用**整数乘法**校验（消除浮点误差）达到 `1.5x / 2x / 3x` 标高潜。
  - **去重升级与静默空跑**：按 `canonical_dedup_key` 执行 `UPSERT`（支持普通项后续升为高潜）；通过 `UPDATE viral_radar_items SET broadcasted_at = NOW() WHERE id = $1 AND broadcasted_at IS NULL` 原子抢占播报权，**仅当 `newHighPotentialCount > 0` 时推送 946「管家播报」卡**，防空跑刷屏。

#### 2.3.2 真素材重构、跨平台差异化与审批架构（FR-04 / FR-07 / BR-04 / BR-08 / BR-15 / BR-16）

- **上下文与 932 取材**：并行拉取 976 `KbSearchPort.search`、947 `getBusinessProfile(ctx, { storeId })`、932 `searchAssetsForAgent` + `getBrandAnchors`（屏蔽 `BLOCKED`/`UNCHECKED`/`ARCHIVED_REF`/`TRASHED`，按目标账号 7 天冷却降权）。932 空库时正常产出图文/口播并置 `coldStartAssetsEmpty`（COPY-04）。
- **跨平台差异化门禁（P0-6 / BR-16 / AC-33）**：
  - `viral_drafts` 显式维护 `sections_json: { opening, body, cta }`（图文与分镜脚本统一映射）。
  - 纯函数 `checkCrossPlatformDifferentiation(drafts)` 中 `normalizeForCompare` **先 `toLowerCase()` 再剥离 `stripTokens`（同步小写化）与空白标点符号**；正文完全相同直接拦截；每段按 **字符 bigram Jaccard 相似度**判定实质变化（相似度 `> 0.85` 视为无实质变化，杜绝首尾加 1 个语气词绕过），要求实质变化段数 ≥ 2。
  - `PUT /drafts/:id` 在同事务联动重算同 `taskId` 下全部关联草稿的 `diff_check_status` 与 `diff_summary`；送审与 `reserveAndEnqueuePublishItem` 均硬拦截 `diffCheckStatus === 'BLOCKED'`。
- **两层快照哈希与独立 `viral_approvals`（P0-4 / BR-08 / BR-15）**：
  - `viral_drafts.content_snapshot_hash` 锁定内容本身；`viral_approvals` 与 `viral_publish_items` 锁定 `target_snapshot_hash = sha256(contentSnapshotHash, platform, accountSlotId, scheduledAt)`，彻底支持一稿多账号矩阵发布。
  - 新增独立 `viral_approvals` 表承接 `/viral` 页面无会话送审与 `sys_viral` 对话送审双入口（部分唯一索引 `UNIQUE(tenant_id, draft_id, account_slot_id) WHERE status = 'PENDING'` 防止空素材重复送审双帖），并通过 `/approvals` 统一审批中心聚合视图暴露给老板/店长裁决；`agent-hitl.service.ts` 按 `approvalId.startsWith('vapp_')` 路由分发至 `decideViralApproval` 并显式拒绝 `APPROVED_WITH_EDITS`，打通 `/workbench` 卡片 `HITL_DECISION` 与 `/approvals` 双入口。
  - **DB 实时鉴权与固定锁序**：`decideViralApproval` 与 `reserveAndEnqueuePublishItemInTx` 事务开头均显式查 DB 核验操作者 `ACTIVE` + 双权限（`content.publish` + `desktop.operate`）+ 门店归属及租户非冻结（不依赖 932 附带校验，覆盖空素材与 `REJECTED` 路径）；随后**先 `SELECT ... FOR UPDATE` 锁 `viral_drafts`，再执行条件 `UPDATE viral_approvals SET status = $next WHERE id = $1 AND status = 'PENDING'`**，强验 `draft.version`、`targetSnapshotHash` 与 935 本店账号授权；追爆审批**禁用原位直通 `APPROVED_WITH_EDITS`**，审批人改稿必须走编辑器保存新版本 → 重合成/980 复检 → 确认新版 `targetSnapshotHash`。
  - 每次 `PUT /drafts/:id`（非纯脚本）递增 `version`、重算 `content_snapshot_hash`，并在同事务将未终态 `viral_approvals` 置 `SUPERSEDED`、取消 `SCHEDULED` 排期、释放 `viral_asset_reservations`、TRIAL 预占与 932 活跃引用，若存在在途发布则同步下发 `cancelExecution`。

#### 2.3.3 零时间轴轻量自动成片（`apps/job-worker`，FR-05 / FR-06 / NFR-01）

- **3 条确定性模板路径**（输出锁死 `1080×1920` 9:16、15–60s、H.264 + AAC MP4）：
  1. `PHOTO_KEN_BURNS`：3–6 张 932 实拍图确定性 `zoompan` + 977 `speech.synthesize` + ASS 字幕烧录（3 款无紫色样式）+ 平台内置 BGM 混音。
  2. `CLIPS_MONTAGE`：3–5 段 932 碎毛片静音智能截取拼接 + 977 TTS + ASS 字幕 + BGM。
  3. `TALKING_HEAD_WRAP`：932 真人口播原片 `silencedetect` 去静音 + 977 `speech.transcribe`（ASR）生成字幕 + 封面包装 + 轻 BGM。
  4. 可选第 1 分镜（0–3s）AI 钩子镜头：勾选并预检确认后调用 `945 open_media` 异步生成，失败降级回原 932 素材或释冻重试。
- **15–60s 边界处理与性能隔离（P1-4）**：
  - 编辑器与 `POST /drafts/:id/render` 前置按语速预估口播时长（>60s 直接 422 阻断提示精简，避免空跑算力）；若合成总时长 <15s，FFmpeg 自动在尾帧安全定格补齐至 15s。
  - **独立物理队列 `viral_media_render`（`concurrency: 2`）**，不与 `ASYNC_WORKLOAD` 抢占资源；渲染开始前单次批量查询 `viral_audio_tracks` 命中项，未命中分镜以**有界并发（3）**调用 977 TTS；使用轻量 `ffprobe` 直接探测本地输出文件路径（不误用吃 `Buffer` 的 `probeAsset`）。
  - 分镜间隙与渲染后复核 `viral_render_jobs.status !== 'CANCELLED'` 与 `draft.version === job.draftVersion`；更新草稿采用乐观锁 `WHERE id = $1 AND version = $2`。
- **977/978 聚合计费、音频缓存防污染与落库结算解耦（P0-1 / P1-7）**：
  - 所有 977 调用强制透传 `target: { mode: 'profile', profileKey: 'speech.tts' }`、`idempotencyKey` 与 `billingContext: { mode: 'AGGREGATE_TO_PARENT', parentBizKey, parentHoldId }`；默认 `saveToCos: true` 直接复用 `tts.fileId` 免二次上传，再流式下载至 `workDir`（若 `tts.durationMs === undefined` 则经 `ffprobeLocalFile` 回填精确时长）；从 `tts.billingSummary`（字段为 `points` 与 `costCnyMicros`）汇总严格符合 `SettleAggregatedCommitInput` 的 `actualPoints`、`costCnyMicros` 与 `breakdown`（含 `invocationId`/`modelKey`/`capabilityFamily`）。
  - `tts.voiceFallbackApplied === true` 时**禁写 `viral_audio_tracks`**防音色污染；写缓存采用 `ON CONFLICT (tenant_id, audio_hash) DO NOTHING`，冲突时回查复用已有 `cos_file_id` 并异步清理本次冗余文件防 COS 孤儿。
  - **全命中缓存计费口径唯一化**：当 `synthesizedTtsCount === 0` 且无 ASR/AI 钩子子调用时，调用 `settleAggregatedCommit({ holdId, actualPoints: 0, costCnyMicros: 0, breakdown: [] })` 走 978 `RELEASED_ZERO_USAGE` 零扣分（严格满足父扣费等于子调用实算之和）。
  - **产物落库与结算解耦**：先在事务内持久化 `output_video_file_id`、`output_cover_file_id`、`settlement_payload_json`（`settlement_status = 'PENDING'`）、经 932 `createWorkflowAssetArchive` 登记产物引用并乐观锁推进 `viral_drafts`；事务提交后再执行幂等 `settleAggregatedCommit` 并置 `settlement_status = 'SETTLED'`；结算失败/超时不回滚产物、不误 `releaseHold`，由 `job-worker` 定时补结任务扫描 `settlement_status = 'PENDING'` 幂等完成。
  - 沙箱约束：`execFile('ffmpeg', ...)` 禁用 shell、`-protocol_whitelist file`、`-max_alloc 134217728`、180s 硬超时 `SIGKILL`、`finally` 中 `rm -rf /tmp/lingshu-viral/{jobId}`。

#### 2.3.4 桌面端 4 类新 Driver 与安全执行协议（`apps/desktop-agent`，FR-08 / FR-09 / CHG-04）

在 `apps/desktop-agent/src/drivers/registry.ts` 注册 4 个新 Driver（全部遵循 `DesktopActionDriver`）：
1. `douyin.video`（抖音短视频发布）：从 COS 预签名 URL 使用 **`stream.pipeline` 流式落盘**至统一临时目录（防 `arrayBuffer()` OOM）→ 上传并上报进度百分比 → 填写差异化标题/话题/暗号 → 遇滑块/二次验证调 `requestHumanTakeover(remainingMs)` 唤起窗口 → **点击最终发布按钮前同步调用 `POST /api/v1/viral/desktop/pre-submit-check`**（若返回 `allowed: false` 立即中止并上报 `PRE_SUBMIT_ABORTED`）→ 写入本地提交标记 `submitAttempted = true` → 发布成功抓取真实 `platformWorkId` + URL + 留证截图上传 → `finally` 无条件删除临时视频。
2. `wechat_channels.video`（微信视频号发布）：同 `douyin.video` 流程与安全护栏，适配视频号助手上传与发表页 DOM。
3. `viral.benchmark_sweep`（对标账号低频拟人巡检）：复用已登录浏览器槽位低频读取目标主页近 7 天作品与完整赞藏评数据，遇风控立即停止并上报降级态。
4. `viral.metrics_collect`（已发作品互动回采）：提取曝光/播放/点赞/收藏/评论/转发；若作品已删除/私密不可见，返回 `{ visibility: 'UNAVAILABLE' }`。

**云端与桌面端超时/清理/补报协同（P1-3 / P1-6 / R2-P1-3）**：
- 同步改造写入 `desktop_executions.humanDeadlineAt` / `runningDeadlineAt` 的 935 云端网关与派发服务（及 `packages/db/src/repositories/desktop.repo.ts`）：按 931 `actionCode` 或任务超时参数写入 `15m/30m` 截止时间（避免按旧 10m/15m 提前误杀 931）；在 `apps/job-worker/src/handlers/desktop-sweeper.handler.ts` + `worker-app.ts` 新增 `enqueueViralDesktopSettled` 回调，由 931 `viral-publish-timeout.handler.ts` 单一收口业务状态收敛（超时一律保守转 `NEEDS_RECONCILE` 并经 WSS 补发 `cancelExecution`）。
- 桌面端 `acceptDispatch` 接收基于云端 `stage_started_at` 计算的剩余超时；`main/index.ts` 启动时**双清 `os.tmpdir()/lingshu-exec-*` 与 `{userData}/tmp-viral/`** 防止崩溃残留大视频；新增本地持久化**未确认终态补报队列**（同时覆盖 `COMPLETED` 与明确未发 `FAILED`，仅收到云端 ACK 后移除）。

#### 2.3.5 衰减窗口回采、944 作品归因与 932 同事务绝对贡献回流（FR-09 / FR-10 / CHG-05 / CHG-06）

- **回采调度与离线积压合并（BR-17 / AC-32 / P1-8）**：`job-worker` 定时 sweep 采用 **两段式游标分页**（`PlatformTx` 游标分批取 `(tenantId, id)`，逐租户 `TenantTx` 执行，命中 `next_collect_due_at` 稀疏部分索引）。以 `published_at` 为基准计算 `24h`（`[24h, 48h)`）、`72h`（`[72h, 96h)`）、`168h`（`[168h, 192h)`）；离线恢复仅派发最新到期且仍在宽限内的 1 个窗口，更早过期标 `SKIPPED`；192h 后停采；同作品在途自动与手动请求经 `RedisKeys.viralMetricsInflight` 合并。每次回采成功同事务刷新 `viral_publish_items.latest_metrics_json`（0 为有效值，缺失不覆盖旧值）。
- **932 同事务绝对贡献 UPSERT 回流与系统上下文释放（P0-2 / CHG-06）**：
  - 932 `packages/core-domains/src/assets/distribution.ts` 修复 `batchKey` 为 `sha256(sortedKeys.join('|'))` 消除 120 字符截断撞键；
  - 新增系统级释放/冷却方法（在调用方已验 `tenantId` 并持有 `TenantTx` 时豁免 `verifyActor` 与冻结态拦阻），避免撤权/离职/冻结导致取消排期释放引用与 168h 回流 403 卡死；
  - 新增同事务 Port `syncWorkAttributionContributionInTx(tx: TenantTx, tenantId: TenantId, input: { assetIds, sourceType: 'VIRAL_CONTENT', sourceObjectId: publishItemId, impressions, leads })`：按 `uniqueAssetIds.sort()` 固定锁序锁定受影响素材行，批量读取并 `UPSERT` `asset_work_contributions` 单作品绝对贡献，并用 `(newVal - oldVal)` 原子更新 `media_assets` 汇总列（`GREATEST(0, ...)`）；`DEAL` 指标仅在 931 `viral_metrics_sync_baselines` 冲正至 `viral_genes`。彻底消除事务嵌套死锁、重放 `409` 与截底漂移。
- **944 作品级归因扩展与迟到冲正闭环（P0-3 / CHG-05 / BR-12 / BR-18 / AC-21 / AC-30）**：
  - `packages/shared/src/lead.ts` 与 `packages/core-domains/src/lead/lead-attribution-rule-sync.service.ts`：扩展 `LeadAttributionRuleType` 新增 `PAGE_PARAM`；扩展 `upsertSoftAttributionRule` 支持 `sourceChannel: 'VIRAL_CONTENT'` → `sourceObjectType = 'VIRAL_WORK'`、独立中文前缀 `追爆归因 · `、冲突显式抛 `AppError.conflict('ATTRIBUTION_RULE_CONFLICT')`（不再静默 `return`）。
  - `packages/core-domains/src/lead/lead-ingest.service.ts`：`IngestLeadInput` 增加可选 `touchedAt?: Date`，支持迟到事件按原事件时间入库重算；当迟到事件导致线索末次归因作品发生迁移时，发出 `lead.attribution.changed` 事件（含 `affectedSourceObjectIds`），由 931 订阅器/补偿任务重算受影响作品并调用 `syncWorkAttributionContributionInTx` 与基因库基线冲正旧/新作品指标。
  - `packages/core-domains/src/lead/lead-attribution-query.service.ts`：新增批量查询 `queryViralAttributionMetrics(tx, tenantId, { storeId, sourceObjectIds })`（单次查询杜绝 N+1），保留 `qualifiedCount`，新增 `intentACount`（`intentLevel = 'A'` 独立去重），30 天左闭右开、成交前末次有效触达独占归因、首次 `WON` 后不迁移。无 `lead.view` 时 API 剥离线索/意向/成交/金额字段。

#### 2.3.6 导航重构与前端 UI 1:1 复刻原型设计方案（UI-01 / UI-02 / UI-03）

> **强制铁律**：严格 1:1 复刻 [spec/prototype/index.html](../spec/prototype/index.html) 的视觉层次、布局比例与全部交互状态，同时 100% 满足 `lingshu-ui-ux` 与门禁 U1–U8：**原型中的硬编码 Hex 色值严禁直接照搬进源码，必须 100% 映射至 `packages/ui/src/styles/tokens.css` 语义层 Token（U1–U3）**；零紫色、零 Drawer、`apps/*` 零颜色/字阶/圆角/阴影类（U4）、零裸原生表单控件、零裸内部 ID、新增 `@lingshu/ui` 全部登记画廊 `registry.ts`（U5）。

**1. 已确认的侧栏导航与路由重构（`apps/web-merchant` + `packages/shared`）**：
- **下线 `/content`**：移除 `apps/web-merchant/src/router/routes.tsx` 中 `id: 'content'`（「内容增长」，`comingSoon: true`）占位项。
- **上线 `/viral`**：在 `tools`（「经营工具」）分组新增独立一级菜单 `id: 'viral'`（`label: '追爆中心'`，`path: '/viral'`，`requiredPermissions: ['content.generate']`），挂载 `<ViralCenterPage />`（以 `key={[tenant?.id, readOnly, user?.id, user?.role, currentStoreId].join('/')}` 包裹工作区防切店/撤权串态）。
- **重构 `/growth → /geo`**：将 `id: 'growth'` 菜单更名为 **「AI 搜索获客」**，路由路径从 `/growth` 迁移至 `/geo`（`<Route path="/geo" />` 直接挂载 `<GrowthGeoPage />` 避免 `/geo/geo`；`GEO_RESERVED_SLUGS` 补充 `'geo'` 与 `'viral'`）；同步更新 `packages/shared/src/geo.ts`、`packages/shared/src/a2ui-actions.ts`、`packages/shared/src/system-capability-pack.ts`、`apps/web-merchant/src/router/routes.tsx`、`apps/web-merchant/src/App.tsx`、`apps/web-merchant/src/pages/WorkbenchPage.tsx` 及相关测试文件（`geo.test.ts`、`system-capability-pack.test.ts`、`open-web.pack.test.ts`、`App.test.tsx`、`merchant-nav.test.ts`）。

**2. 原型区域 → `@lingshu/ui` 1:1 精确映射表**：

| 原型区域 / 交互 | 1:1 复刻视觉与行为要点 | 对应 `@lingshu/ui` 组件（新增统一沉入 `packages/ui/src/viral/`） | 门禁与边界约束 |
|---|---|---|---|
| **页面顶栏（`top-head`）** | 左 `Heading`「追爆中心」；右：门店 `SelectInput`（单店或运营隐藏）+ 监控配额胶囊（等宽 `.mono`）+ 次按钮「监控配置」（运营隐藏）+ 主按钮「发起追爆」 | `Heading`、`SelectInput`、`ViralQuotaPill`（新增）、`Button` | 零 Drawer；单店折叠门店选择器与门店列 |
| **动态状态横幅（`state-banner`）** | 运营专员说明、体验 3/3 用尽（COPY-09 + 升级）、零余额已有合规成片可免费发、余额不足/空素材（COPY-10 + 去充值）、桌面异常汇总 | `TopBanner` / `InlineCallout` | 严禁研发黑话与内部错误码 |
| **四态下划线 Tab（`tabs`）** | `爆款雷达` / `追爆任务` / `爆款基因库` / `效果与 ROI`，底部 3px 品牌蓝激活下划线 | `UnderlineTabs`（复用已有） | 键盘 `ArrowLeft/Right` 切换 |
| **居中弹窗：发起追爆** | `Modal size="lg"`（860px 固定视口）：分段切换「链接」与「图文 / 口播」；链接大输入框；图文/口播双栏（3×2 截图网格 ≤6 张 + 带展开编辑的可伸缩正文框 0/5,000 等宽计数） | `Modal` + `ViralFeedComposer`（新增） | 零裸 `<input>`/`<textarea>`；单层聚焦环 |
| **Tab 1：爆款雷达** | 顶行「今日推荐」+「巡检中」+「发现内容不消耗积分」+ 来源筛选 + 恢复忽略 + 刷新雷达（30m 冷却）；3 列响应式卡片流；点封面弹「爆款拆解」弹窗；空态 `EmptyState` | `ViralRadarCard`（新增）、`SelectInput`、`Button`、`EmptyState`、`Modal size="md"` | 1440px 3 列 / 980px 2 列 / 680px 1 列 |
| **Tab 2：追爆任务** | 排期冲突条 + 超时提示；白底表头 `DataTable`（52×52 缩略图 + 可读标题/来源 + 门店列 + 形态/平台 + 合规/状态 `StatusBadge` + `sticky: 'right'` 操作列，含归档隐藏） | `DataTable`、`StatusBadge`、`InlineCallout` | 运营隐藏继续发布/核实按钮；零裸 ID |
| **Tab 3：爆款基因库** | 3 列卡片流：顶部 3 帧箭头串联图（`ViralGeneArt`）+ 范围徽章 + 等宽复用/线索/成交指标框 +「复用此基因创作」 | `ViralGeneCard` + `ViralGeneArt`（新增）、`StatusBadge`、`Button` | 多店店长对品牌共享基因只读复用 |
| **Tab 4：效果与 ROI** | 可折叠「统计口径」`Accordion`；4 列白底细线分隔 KPI 条（`MetricCapsule` + `ChartTrend`，无 `lead.view` 时隐藏线索/成交 KPI 与列）；白底表头作品表现表 + 24h/72h/7d 趋势弹窗 | `Accordion`、`MetricCapsule`、`ChartTrend`、`DataTable`、`Modal size="md"` | 无整块灰底；分母非正排除、无样本显「—」 |
| **居中大弹窗：分镜微调与发布** | `Modal size="xl" viewport="stable" scroll="pane"`：短视频 / 口播脚本 / 图文笔记三态；左 9:16 `ViralPhoneStage` + 3 列包装下拉 + 重新合成/取消合成 + 省分提示（前置预估时长 >60s 提示）；右 3–6 张 `ViralStoryboardCard`（换素材弹 932 选择器、分镜 1 AI 钩子 `Checkbox`、口播 `Textarea`、`TextMark` 违规高亮）；底栏合规总览 + 排期弹窗 + 保存修改 + 确认发布/提交审批 | `Modal`、`Tabs`、`ViralPhoneStage`、`ViralStoryboardCard`、`SelectInput`、`Checkbox`、`Textarea`、`TextInput`、`TextMark`、`Button` | 严禁 Drawer 与时间轴；改词/换图即失效旧审批 |
| **居中弹窗：监控配置** | `Modal size="md"`：配额横幅 + 高潜灵敏度下拉 + 行业关键词 Tag + 精准对标号列表（含「超配已暂停」）+ 保存配置 | `Modal`、`InlineCallout`、`SelectInput`、`Tag`、`TextInput`、`StatusBadge`、`Button` | 达上限禁用添加；运营无入口 |
| **工作台 3 张 A2UI 卡** | `viral_deconstruct_card`、`viral_draft_card`、`viral_publish_card`（4 态 + 回放 `resolvedState`，避开 `publish*` 黑名单前缀，`INSPECT_NAV` 仅传 `routePath`/`modalKind`） | `packages/ui/src/ai/a2ui-viral-cards.tsx`（`LiquidSurfaceFrame` + `LiquidActionButton`） | 严守五类动作契约（U7/U8） |
| **桌面端与管理端** | 桌面端托盘（`400×580`）展示 4 类任务中文名、上传 `Progress`、`NEED_HUMAN` 倒计时；管理端同步覆盖**新开通（`AdminManualActivateModal`）与存量企业租户改配额（`AdminTenantSubscriptionPanel`）**，并同步更新 `manual-activate-diff.ts` 中文 Diff 审计；`/overview` 展示 4 类 Driver 近 24h 成功率 | `Progress`、`StatusBadge`、复用 `AdminManualSubscriptionModals` / `AdminTenantSubscriptionPanel` | 不新建冗余管理端曲库后台 |

---

### 2.4 供评审的代码设计（for review check）

完整代码骨架与审查问题已同步更新至同目录附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**，主文保留索引：

- **[§1 共享枚举、套餐权益、946 巡检与 A2UI 契约](CODE_DESIGN.md#1-共享枚举套餐权益946-巡检与-a2ui-契约)**：`packages/shared/src/viral.ts`、`a2ui-actions.ts`、`a2ui-catalog.ts`、`proactive-routine.ts`、`plans.ts`
- **[§2 领域纯函数（高潜整数判定 / 跨平台差异化相似度 / 回采宽限合并）](CODE_DESIGN.md#2-领域纯函数高潜整数判定--跨平台差异化相似度--回采宽限合并)**：`packages/core-domains/src/viral/domain/`
- **[§3 两层快照审批互斥、935 校验、素材原子占位与保守防重发状态机](CODE_DESIGN.md#3-两层快照审批互斥935-校验素材原子占位与保守防重发状态机)**：`packages/core-domains/src/viral/services/publish-orchestrator.service.ts`、`approval.service.ts`
- **[§4 977/978 聚合计费、音频缓存防污染、产物落库结算解耦与 FFmpeg 沙箱](CODE_DESIGN.md#4-977978-聚合计费音频缓存防污染产物落库结算解耦与-ffmpeg-沙箱)**：`apps/job-worker/src/handlers/viral-video-render.handler.ts`
- **[§5 944 作品归因扩展（PAGE_PARAM/迟到冲正）与 932 同事务绝对贡献回流](CODE_DESIGN.md#5-944-作品归因扩展page_param迟到冲正与-932-同事务绝对贡献回流)**：`packages/core-domains/src/lead/`、`packages/core-domains/src/assets/distribution.ts`
- **[§6 1:1 复刻原型 UI 组件契约与 A2UI 卡片骨架](CODE_DESIGN.md#6-11-复刻原型-ui-组件契约与-a2ui-卡片骨架)**：`packages/ui/src/viral/*`、`packages/ui/src/ai/a2ui-viral-cards.tsx`

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1. 抖音/视频号创作者中心 DOM 改版导致发布/回采失败** | 短视频发布中断或误判回执 | Driver 多选择器回退 + 留证截图 + `pre-submit-check` 同步复核 + 超时/断网默认保守进 `NEEDS_RECONCILE` 绝不盲目重发；管理端透出近 24h 分 Driver 成功率 | Driver DOM 契约单测 + WSS 故障注入自动化 + 真机外网人工验收 |
| **R2. FFmpeg 渲染长任务并发打满 `job-worker` CPU/磁盘** | 队列积压、成片超时或磁盘满 | 独立物理队列 `viral_media_render(concurrency:2)` + `-threads 1 -max_alloc 134217728` + 180s 硬超时 `SIGKILL`；`finally` 强清工作目录；编辑器前置预估时长阻断 >60s | `job-worker` 压测（P95 ≤ 45s，NFR-01）+ 超时/取消测试 |
| **R3. `/growth → /geo` 路由迁移与 932/944 扩展破坏既有 GEO 调用方** | 934 深链失效或归因回归 | 全量替换 10 处 `/growth` 引用并跑全量 934/932 回归单测与集成测试；944 保留既有 `qualifiedCount` 与 `GEO_PAGE/GEO_CONTENT` 分支，932 原 `ingestAssetAttributionMetrics` 行为不变，新增同事务 `syncWorkAttributionContributionInTx` | 运行 932 与 934 全量回归测试 + `merchant-nav.test.ts` |
| **R4. 多端并发改稿/审批/撤权竞态导致旧版外发** | 未经审批或违规内容外发 | 两层快照哈希 + 固定锁序（先锁 `viral_drafts` 再原子转出 `viral_approvals`）；桌面点击发布前同步调 `pre-submit-check`，改稿/撤权主动推 `cancelExecution` | 真机 PG 并发竞争集成测试（AC-17/26/27） |
| **R5. 内置 5 首免版权 BGM 音频尚未上传 COS** | 成片选 BGM 时拉取失败 | 渲染前检测 COS 对象存在性；缺失时自动降级静音完成渲染并打结构化告警，且实施交付清单明确运维前置上传检查项 | 单测覆盖 BGM 缺失降级路径 |

---

## 4. 兼容性考量

| 端与版本 / 协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **桌面端 `desktop-agent` 旧版 vs 云端新版** | 兼容：WSS 注册握手透出 `supportedActionCodes` | 旧版桌面端未注册 `douyin.video` / `wechat_channels.video` / `viral.*` 时，云端派发前检查槽位能力集并提示「请升级桌面执行端至最新版本」，不盲目派发报错 | 推荐先升 `api`/`job-worker`，再提示商家升级 `desktop-agent` |
| **944 线索与 932 素材既有调用方（934 GEO）** | 完全向后兼容：所有新增字段/枚举均为增量可选或新值 | 无 breaking change；旧调用方行为 100% 不变 | 同仓单次迁移 `0057`/`0058` 顺序执行即可 |
| **商家端 `/growth → /geo` 路由迁移** | 站内全量重构，不留历史路由技术债 | 同步更新全部 `MERCHANT_DEEP_LINK_REGISTRY`、菜单、工作台与测试，旧书签访问由 SPA 兜底引导至工作台 | 前后端同批发布 |
| **既有租户套餐快照（`tenants.entitlements_snapshot`）** | 兼容：旧租户快照无 `viral` 字段时，运行时自动按 `PLAN_CATALOG[tenant.planCode].viral` 兜底回退 | 无需强制回填存量租户 JSON 即可生效 | 零停机平滑上线 |

---

## 5. 任务分解

| 任务 | 关联模块 / 决策 | 变更文件（新增 `+` / 修改 `!`） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1. 共享契约、枚举、权益、946 与 A2UI 白名单/目录（含 `/growth→/geo`）** | D1, D7, P0-7, P1-1 | `+ packages/shared/src/viral.ts`, `! packages/shared/src/index.ts`, `! packages/shared/src/ids.ts`, `! packages/shared/src/tenant.ts`, `! packages/shared/src/lead.ts`, `! packages/shared/src/geo.ts`, `! packages/shared/src/proactive-routine.ts`, `! packages/shared/src/system-capability-pack.ts`, `! packages/shared/src/a2ui-actions.ts`, `! packages/shared/src/a2ui-catalog.ts`, `! packages/shared/src/subscription.ts`, `! packages/billing/src/domain/plans.ts`, `! packages/shared/src/geo.test.ts`, `! packages/shared/src/system-capability-pack.test.ts` | 无 | 类型检查与单测全绿；`PLAN_CATALOG[*].viral`、`VIRAL_BENCHMARK_SWEEP`（`SCHEDULED`）、3 张 A2UI 卡 Schema 与 `/geo` 深链就绪（AC-02, 11, 12） |
| **T2. 数据库 Schema、RLS 迁移与 944/932 Port 扩展** | D1, D2, D3, P0-2, P0-3, P1-5, P1-8 | `+ packages/db/src/schema/viral.ts`, `! packages/db/src/schema/index.ts`, `+ packages/db/migrations/0057_viral_content_factory.sql`, `+ packages/db/migrations/0058_lead_assets_viral_ext.sql`, `! packages/db/src/repositories/lead.repository.ts`, `! packages/core-domains/src/lead/ports.ts`, `! packages/core-domains/src/lead/lead-attribution-rule-sync.service.ts`, `! packages/core-domains/src/lead/lead-attribution-query.service.ts`, `! packages/core-domains/src/lead/lead-ingest.service.ts`, `! packages/core-domains/src/assets/distribution.ts` | T1 | 真机 PG 迁移通过，零物理外键、全中文 `COMMENT`、全表 `FORCE RLS`、`store_id NOT NULL` 与 4 个稀疏部分索引就绪；932 `batchKey` 哈希修复与同事务 `syncWorkAttributionContributionInTx`、944 `PAGE_PARAM`/`VIRAL_WORK`/`touchedAt` 通过回归与 `T1–T4`（AC-01, 14, 20, 21, 30） |
| **T3. 931 核心领域纯函数、仓储/编排服务与零残留测试夹具** | D1~D5, P0-4~0-7, P1-2, P1-9, P2-2 | `+ packages/core-domains/src/viral/domain/*`（整数高潜/bigram 差异化/两层快照哈希/宽限合并/状态机）, `+ packages/core-domains/src/viral/repositories/*`, `+ packages/core-domains/src/viral/services/*`（雷达/拆解/成稿/审批/发布/回采/ROI/基因库）, `! packages/core-domains/src/agent-ops/proactive-routine.executor.ts`, `+ packages/db/src/testing/viral-fixture-cleanup.ts` | T2 | 覆盖 AC-01~04, 07, 10, 12, 13, 16~24, 26~33 真机 PG+Redis 集成测试（含 946 零余额免费巡检、咨询锁并发、944 迟到冲正闭环），测试后 `viral-fixture-cleanup` 零数据残留 |
| **T4. `job-worker` 独立成片队列（FFmpeg + 977/978 解耦）与异步调度** | D5, D6, P0-1, P1-3, P1-4, P1-7, P1-8, R2-P1-3, R2-P1-5 | `+ apps/job-worker/src/handlers/viral-video-render.handler.ts`, `+ apps/job-worker/src/handlers/viral-settlement-recovery.handler.ts`, `+ apps/job-worker/src/handlers/viral-sweep.handler.ts`, `+ apps/job-worker/src/handlers/viral-metrics.handler.ts`, `+ apps/job-worker/src/handlers/viral-publish-timeout.handler.ts`, `! apps/job-worker/src/handlers/desktop-sweeper.handler.ts`（新增 `enqueueViralDesktopSettled`）, `! packages/db/src/repositories/desktop.repo.ts`（931 `humanDeadlineAt`/`runningDeadlineAt` 15m/30m 写入）, `! apps/job-worker/src/worker-app.ts`, `! packages/shared/src/jobs.ts` | T3 | 独立队列 `viral_media_render(concurrency:2)` 跑通 3 条成片路径（轻量 `ffprobe` 校验 1080×1920/15-60s）、`AGGREGATE_TO_PARENT` 聚合结算与补结、全命中 0 分 `RELEASED_ZERO_USAGE`、935 15m/30m 截止时间写入与 sweeper 回调对齐、两段式游标分页 sweep，P95 ≤ 45s（AC-05, 06, 29, 32） |
| **T5. `apps/api` REST 路由、审批中心聚合、`pre-submit-check` 与 `sys_viral`** | D4, D6, P0-4, P0-5, P1-9, R2-P1-1, R2-P1-3 | `+ apps/api/src/modules/viral/*`, `! apps/api/src/app.ts`, `! apps/api/src/modules/agent/agent-hitl.service.ts`（聚合查询 + `vapp_` 前缀路由分发至 `decideViralApproval` 并拒 `APPROVED_WITH_EDITS`）, `! apps/api/src/modules/desktop/*`（931 任务 15m/30m 截止时间写入与 `cancelExecution` 下发）, `+ apps/agent-worker/src/system-packs/sys-viral.pack.ts`, `! apps/agent-worker/src/system-packs/index.ts`, `! apps/agent-worker/src/worker-app.ts`, `! apps/agent-worker/src/system-packs/open-web.pack.test.ts` | T3 | 完整 REST（含取消渲染/归档隐藏/重拆/Fail-Closed `pre-submit-check`）+ 审批互斥 + 工作台 `HITL_DECISION` 闭环 + `sys_viral` 集成测试通过（AC-01, 03, 07, 11, 13, 16, 17, 26, 28） |
| **T6. 桌面端 4 类新 Driver、流式下载、补报队列与托盘 UI** | D6, P0-5, P1-6, P2-2 | `+ apps/desktop-agent/src/drivers/douyin-video.driver.ts`, `+ apps/desktop-agent/src/drivers/wechat-channels-video.driver.ts`, `+ apps/desktop-agent/src/drivers/viral-benchmark-sweep.driver.ts`, `+ apps/desktop-agent/src/drivers/viral-metrics-collect.driver.ts`, `! apps/desktop-agent/src/drivers/registry.ts`, `! apps/desktop-agent/src/main/slot-manager.ts`, `! apps/desktop-agent/src/main/index.ts`, `! apps/desktop-agent/src/renderer/App.tsx` | T1, T5 | 自动化：Driver DOM 契约单测 + `pre-submit-check`/15m/30m 超时/流式落盘/启动双清/终态补报队列故障注入测试；真实外网抖音/视频号发布归真机人工验收（AC-08, 09, 19） |
| **T7. `@lingshu/ui` 追爆组件与 3 张 A2UI 卡片 + 画廊登记** | D7, P1-1, P1-9 | `+ packages/ui/src/viral/*`（`ViralRadarCard`/`ViralFeedComposer`/`ViralPhoneStage`/`ViralStoryboardCard`/`ViralGeneCard`/`ViralGeneArt`/`ViralQuotaPill`）, `+ packages/ui/src/ai/a2ui-viral-cards.tsx`, `! packages/ui/src/ai/a2ui-business-cards.tsx`, `! packages/ui/src/index.tsx`, `! apps/web-admin/src/gallery/registry.ts` | T1 | 100% 语义 Token 零硬编码 Hex；组件状态矩阵与键盘单测通过，画廊 U5 门禁全绿 |
| **T8. `web-merchant` `/viral` 1:1 页面、`/content` 下线、`/growth→/geo` 迁移与 `web-admin` 扩展** | D7, P1-9, P2-3 | `+ apps/web-merchant/src/pages/viral/*`, `! apps/web-merchant/src/router/routes.tsx`, `! apps/web-merchant/src/App.tsx`, `! apps/web-merchant/src/pages/WorkbenchPage.tsx`, `! apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`, `! apps/web-merchant/src/App.test.tsx`, `! apps/web-merchant/src/layout/merchant-nav.test.ts`, `! apps/web-admin/src/pages/tenants/AdminManualSubscriptionModals.tsx`, `! apps/web-admin/src/pages/tenants/AdminTenantSubscriptionPanel.tsx`, `! apps/web-admin/src/pages/tenants/manual-activate-diff.ts`, `! apps/web-admin/src/pages/tenants/manual-activate-diff.test.ts`, `! apps/web-admin/src/pages/OverviewPage.tsx` | T5, T7 | 1:1 对照原型走查全部 9 种场景态（1440/1280/820px）；`/content` 下线、`/geo`「AI 搜索获客」全链路通过；管理端新开通+存量企业改配额与 Diff 审计单测通过（AC-11, 12, 15, 25, 28, 33） |
| **T9. 双 UI 门禁、约束检查与离线逐行审计** | INV-07, AC-14, AC-15, NFR-03 | 审计报告与修复提交 | T1~T8 | `pnpm check:constraints`（U1–U8/T1–T4/S1–S2/C3）全绿；离线直读 `.agents/skills/web-design-guidelines/references/command.md` 逐行审计全部新增/变更前端文件并输出 `file:line`，P0/P1 清零 |
