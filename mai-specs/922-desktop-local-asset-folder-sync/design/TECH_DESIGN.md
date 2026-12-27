# 桌面端本机授权目录素材同步与智能扩客直通（922）技术方案

> Feature：922 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-27 修订版，无待确认事项） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 288c884` | 状态：已按首轮评审修订，待复评

[返回需求简报](../BRIEF.md) ｜ [高保真原型](../spec/prototype/index.html) ｜ [供评审的代码设计附录](./CODE_DESIGN.md)

---

## 需求依据与验收

本方案唯一有效需求来源为 [PRD.md](../spec/PRD.md)，对应需求与验收映射如下：

- **必做范围**：
  - 桌面端窗口升级至 `780×560` 顶部双段 Tab（`素材投递` ｜ `平台账号`）+ 全局按需任务/接管条 + 全窗口拖拽穿透（FR-01, CHG-01, UI-01, AC-01）。
  - 零路径建箱（桌面「灵枢素材箱」+ 位置明示与一键打开 + 两步放图引导 + 目录失效 `DIRECTORY_MISSING` 自愈）、`DEVICE_LOCAL` 本地白名单安全红线与单向只读（FR-02, BR-01, AC-02）。
  - 首次 0 成本只读扫描预览与防积分刺客双保险（默认近 30 天、>20 个默认仅最新 20 个自动 AI 理解）（FR-03, BR-03, AC-03）。
  - 写稳防抖、静默过滤、双层 SHA-256 去重、932 硬配额原子预检、温和并发 COS 直传与 `STORED_ONLY` 降级（FR-04, BR-02, BR-04, NFR-01, NFR-02, AC-04）。
  - 四档商业化权益阶梯（`PLAN_CATALOG.desktopAssetSync`）、`LITE+` 后台自动监听（Auto-Watch）与降级无损保护（FR-05, CHG-02, BR-02, AC-05）。
  - 网页端 `/assets` 顶栏桌面素材箱状态胶囊、居中详情 `Modal` 与远程一键同步（FR-06, UI-02, AC-06）。
  - 总管家 `sys_assets` 本机目录同步工具与工作台 A2UI 卡 `desktop_asset_sync_card` 五类动作闭环（FR-07, UI-03, AC-07）。
  - 3 分钟静默聚合窗、商业机会确定性诊断与 946 管家播报 1-Click `draft_chat` 变现闭环（FR-08, BR-05, AC-08）。
  - 多门店归属隔离、一级子文件夹自动标签线索与 RBAC 防越权（FR-09, BR-06, AC-09）。
  - 双 UI 规范（`lingshu-ui-ux` + `web-design-guidelines` 离线逐行审计）与 `pnpm check:constraints` 全绿（NFR-04, NFR-05, AC-10）。
- **明确不做范围**：本机大视频转码/压帧（归属 921）、工作台输入区 `+` 菜单选素材（归属 920）、自动挂钩微信 PC 全局接收目录、云端向本地双向同步或删改本地文件。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **零路径泄露的 `DEVICE_LOCAL` 安全隔离**：本机绝对路径映射表严格留在 Electron `userData` 中，云端数据库、日志与 WSS 指令只流转脱敏 `folderId`（`dfld_`）、可读名与人话位置提示（如 `电脑桌面 → 灵枢素材箱`），杜绝任意路径下发与符号链接逃逸。
2. **最大化复用既有底座，严禁造轮子**：
   - **存储与入库**：100% 复用 `packages/core-domains/src/assets`（932）的 `checkAssetFile`、`capacity`（硬配额咨询锁防穿仓）、`probeAsset`、`fileRepository`、COS 预签名与 `STORED_ONLY` 降级机制；不新建独立对象存储或理解流水线。
   - **端云信令**：100% 复用 `desktop_devices`、`desktop_executions`（激活已预留的 `actionScope: 'DEVICE_LOCAL'` 与可空 `slotId`）及 `apps/api/src/modules/desktop/desktop-wss.gateway.ts` 既有的 `hands.dispatch` / `hands.progress` / `hands.result` 协议；不另起第二套 WebSocket 连接。
   - **管家播报**：100% 复用 `proactive_broadcast_items`（`routineId` 已可空）、`ProactiveBriefProps` 与 `LOCAL_UI (draft_chat)` 机制，接入 946 夜间静默窗口。
   - **UI 与 A2UI**：严格加载 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `references/a2ui-patterns.md`，复用 `@lingshu/ui` 原语与 `LiquidSurfaceFrame` + `LiquidActionButton`，零原生表单控件、零紫色、零 `Drawer`、零裸内部 ID，任务分解内置 `web-design-guidelines` 离线逐行审计与 `pnpm check:constraints`（U1–U8, T1/T2）。
3. **克制依赖与门店收银机友好**：本机目录监听优先采用 Node 24 原生 `fs.watch({ recursive: true })`（macOS/Windows 均原生支持递归），不引入 `chokidar` 等第三方重依赖；目录扫描与 SHA-256 哈希放入 `worker_threads`，默认上传并发 `2`，单批预检/预签窗口上限 `10`（永不触发 932 活跃 `PENDING` 50 上限 429）。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Electron["apps/desktop-agent（Electron 780×560 双段 Tab 助手）"]
        UI["Renderer UI<br/>素材投递 ｜ 平台账号 ｜ 全窗拖拽"]
        Main["Main Process<br/>FolderWhitelistStore + FolderWatcher(fs.watch)<br/>SyncEngine(写稳防抖 + 2并发直传)"]
        Worker["Worker Thread<br/>只读扫描 + PathGuard + SHA-256缓存"]
        WssCli["WSS Client<br/>复用 hands.dispatch (DEVICE_LOCAL)"]
        UI <-->|IPC| Main
        Main <--> Worker
        Main <--> WssCli
    end

    subgraph CloudAPI["apps/api + packages/core-domains"]
        PubDesktop["/api/v1/public/desktop/*<br/>Device 鉴权：目录元数据 / precheck / confirm / complete"]
        MerDesktop["/api/v1/merchant/desktop/*<br/>商家鉴权：/assets 状态胶囊 / 远程同步"]
        WssGw["DesktopWssGateway<br/>下发 folder.sync · 推进 card/state_updated"]
        Asset932["932 AssetIngest + Policy<br/>硬配额防穿仓 · 指纹去重 · COS直传 · AI理解"]
        PubDesktop --> Asset932
        MerDesktop --> WssGw
    end

    subgraph Workers["apps/agent-worker & apps/job-worker"]
        SysAssets["sys_assets_sync_desktop (ASYNC_HANDS)<br/>经 DesktopAssetSyncDispatchPort → Redis 跨进程派发"]
        AggWorker["desktop-asset-opportunity.handler<br/>3m静默聚合 · 5m等待体检 · 机会诊断 · 946播报"]
    end

    subgraph Storage["PG + Redis + COS"]
        PG[("PG 16<br/>desktop_asset_folders<br/>desktop_asset_sync_batches<br/>media_assets(+fingerprint索引)<br/>proactive_broadcast_items")]
        Redis[("Redis<br/>跨进程 Hands 网关 · 3m聚合窗口 · 日限2条频控")]
        COS[("腾讯云 COS<br/>客户端温和直传")]
    end

    Main -->|HTTPS Device Auth| PubDesktop
    Main -->|PUT 预签名直传| COS
    WssCli <-->|WSS| WssGw
    SysAssets -->|DesktopHandsGatewayPort| Redis
    Redis <-->|跨进程指令/在线态| WssGw
    PubDesktop -->|批次完成入队| AggWorker
    AggWorker --> PG
    AggWorker --> Redis
    Asset932 --> PG
    Asset932 --> COS
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D-01：复用 `hands.dispatch` 激活 `DEVICE_LOCAL`** | 复用既有 `desktop_executions`（`actionScope='DEVICE_LOCAL'`, `slotId=null`）与 `hands.dispatch` (`actionCode='folder.sync'`)，天然获得 ack/progress/result/取消/Turn 唤醒/离线兜底能力，无需维护第二套 WSS 协议。 | 需确保 `desktop-wss-handlers.ts` 中 `DEVICE_LOCAL` 分支不触碰槽位健康度（`slotId=null` 已有守卫）。备选：新增独立 `folder.sync` 顶层 WSS 帧，会重复实现超时/取消/Turn 唤醒逻辑。 | 已拍板 | [2.1.3](#213-接口设计)、[CODE_DESIGN §3](./CODE_DESIGN.md#3-wss-与-device_local-指令分发) |
| **D-02：分片预检（单次 ≤10 票据）+ 短事务预占与事务外签名分离** | 932 `ingest.service.ts` 限制单租户活跃 `PENDING` 上传文件 ≤50，且将短事务 `reserve` 与事务外 `provider.presignUpload` 分离以避免持租户咨询锁做网络 I/O。922 在 `ingest.service.ts` 新增 `presignBatch` 沿用同模式：事务内一次 `lockAssetWriter` 完成批量查重、硬配额累加与批量 `PENDING` 占位，事务提交后再并发签发 ≤10 条 COS 预签名 URL（单条失败则独立事务 `cancelUpload` 回收）。 | 首次同步 200 个文件需约 20 次轻量 `precheck` HTTP 往返（每次 <50ms），相比单次签发 200 个票据更安全，且绝不阻塞同租户网页端并发上传。 | 已修订 | [2.1.2](#212-数据流设计)、[CODE_DESIGN §2](./CODE_DESIGN.md#2-端云批量去重短事务预占--事务外签名与-confirm-降级理解) |
| **D-03：设备侧上传复核 932 归属但不依赖浏览器 Session** | 桌面端以 `Device <deviceId>:<deviceSecret>` 鉴权，无用户 Cookie。服务侧以 `device.boundByUserId` + 实时复核该绑定人及设备当前 `ACTIVE` 态、门店归属与目录绑定门店构成受控 `TenantContext` 复用 932 入库逻辑；成员停用/调店或设备解绑时立刻拒绝（BR-06）。 | 需在 `desktop_devices` 与 `users` 间做一次轻量只读校验（同事务）；备选：为设备单独签发用户 JWT，会引入刷新复杂度与凭证泄露面扩大。 | 待评审 | [2.3.2](#232-后端控制面与-932-深度集成)、[CODE_DESIGN §2](./CODE_DESIGN.md#2-端云批量去重与分片预检事务) |
| **D-04：商业机会诊断采用 100% 确定性规则引擎（零额外 LLM 成本）** | 932 已在入库阶段产出 `mediaType`、`shotRole`、`semanticTags`、`tags` 与 `light`。922 机会诊断纯函数直接比对 932 品牌锚点空槽、934 GEO / 931 追爆 / 928 企微开通状态，零 LLM 调用、零积分消耗、延迟 <50ms 且行为完全可测。 | 语义精细度依赖 932 既有打标质量；后续若需跨模态深度策划，已由商家点 1-Click `draft_chat` 进入总管家对话流完成，无需在后台预耗算力。 | 已拍板 | [2.3.4](#234-静默聚合商业机会诊断与-946-播报)、[CODE_DESIGN §4](./CODE_DESIGN.md#4-商业机会确定性诊断引擎) |
| **D-05：本机目录监听采用 Node 24 原生 `fs.watch({ recursive: true })`** | Electron 依托 Node 24，macOS（FSEvents）与 Windows（ReadDirectoryChangesW）均原生支持递归 `fs.watch`，配合 5s 内存防抖桶 + 30s 目录存在性探活，零新增 npm 依赖，打包体积不膨胀。 | 极端场景（如网络挂载 SMB 盘）`fs.watch` 可能漏事件，通过手动「立即同步」与远程触发兜底，且文档中明确本地磁盘优先。备选：引入 `chokidar`，增加原生编译与维护成本。 | 待评审 | [2.3.1](#231-electron-桌面端同步内核与-ui-升级)、[CODE_DESIGN §1](./CODE_DESIGN.md#1-electron-路径安全守卫与写稳防抖) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

> 严格遵循项目数据库铁律：全部主键/逻辑外键用 `text`、**严禁物理外键 DDL（`FOREIGN KEY`/`REFERENCES`）**、所有业务表强制 `tenant_id` 并建索引、表与业务字段必须附中文 `COMMENT`。

**1. 新增表 `desktop_asset_folders`（授权目录脱敏元数据表，位于 `packages/db/src/schema/desktop.ts`）**

| 字段名 | 类型 | 约束/默认 | 中文 COMMENT 与用途说明 |
|---|---|---|---|
| `id` | `text` | PK | 授权目录主键（`dfld_` 前缀） |
| `tenant_id` | `text` | NOT NULL | 所属租户 ID（多租户强隔离） |
| `device_id` | `text` | NOT NULL | 逻辑外键 → `desktop_devices.id` |
| `scope` | `text` | NOT NULL, `'STORE_ONLY'` | 素材归属范围：`BRAND_SHARED` \| `STORE_ONLY` |
| `store_id` | `text` | NULL | 逻辑外键 → `stores.id`（`STORE_ONLY` 必填） |
| `display_name` | `text` | NOT NULL | 目录可读名称（如「灵枢素材箱」） |
| `location_hint` | `text` | NOT NULL | 脱敏位置提示（如「电脑桌面 → 灵枢素材箱」，严禁存本机绝对路径） |
| `is_default_drop_box` | `boolean` | NOT NULL, `false` | 是否为本设备默认拖拽投递箱 |
| `auto_watch_enabled` | `boolean` | NOT NULL, `false` | 用户期望开启的后台自动监听开关（实际生效受套餐门禁约束） |
| `status` | `text` | NOT NULL, `'ACTIVE'` | 目录状态：`ACTIVE` \| `DIRECTORY_MISSING` \| `REMOVED` |
| `last_sync_at` | `timestamptz` | NULL | 最近一次同步完成时间 |
| `last_sync_status` | `text` | NULL | 最近一次同步结果状态 |
| `last_sync_summary_json` | `jsonb` | NULL | 最近一次同步统计摘要（uploaded/dedupSkipped/filterSkipped/quotaBlocked/failed） |
| `created_at` / `updated_at` / `deleted_at` | `timestamptz` | NOT NULL / NULL | 审计与软删时间戳 |

- **索引**：
  - `idx_desktop_asset_folders_tenant_device (tenant_id, device_id) WHERE deleted_at IS NULL`
  - `idx_desktop_asset_folders_tenant_store (tenant_id, store_id) WHERE deleted_at IS NULL`

**2. 新增表 `desktop_asset_sync_batches`（同步批次与播报追踪表，位于 `packages/db/src/schema/desktop.ts`）**

| 字段名 | 类型 | 约束/默认 | 中文 COMMENT 与用途说明 |
|---|---|---|---|
| `id` | `text` | PK | 同步批次主键（`dsync_` 前缀） |
| `tenant_id` | `text` | NOT NULL | 所属租户 ID |
| `device_id` | `text` | NOT NULL | 逻辑外键 → `desktop_devices.id` |
| `folder_id` | `text` | NULL | 逻辑外键 → `desktop_asset_folders.id`（空表示整机全部授权目录） |
| `store_id` | `text` | NULL | 批次归属门店 ID |
| `execution_id` | `text` | NULL | 逻辑外键 → `desktop_executions.id`（由网页/总管家触发时关联） |
| `trigger_source` | `text` | NOT NULL | 触发来源：`MANUAL` \| `AUTO_WATCH` \| `WEB_REMOTE` \| `AGENT_CHAT` \| `DRAG_DROP` |
| `understand_mode` | `text` | NOT NULL | 理解策略：`LATEST_20` \| `ALL` \| `STORED_ONLY` |
| `status` | `text` | NOT NULL | 批次状态：`SYNCING` \| `COMPLETED` \| `PARTIAL_BLOCKED` \| `FAILED` \| `CANCELLED` |
| `uploaded_asset_ids` | `text[]` | NOT NULL, `'{}'` | 本批新入库素材 ID 列表（`media_assets.id`） |
| `stats_json` | `jsonb` | NOT NULL | 批次等宽统计（uploaded/dedupSkipped/filterSkipped/quotaBlocked/failed/storedOnly/complianceBlocked） |
| `skip_reasons_json` | `jsonb` | NOT NULL, `'[]'` | 去研发化跳过原因采样（最多 20 条，含脱敏文件名与中文原因） |
| `broadcast_status` | `text` | NOT NULL, `'PENDING'` | 播报处理状态：`PENDING` \| `EMITTED` \| `SKIPPED_RATE_LIMIT` \| `SKIPPED_PLAN` \| `SKIPPED_EMPTY` |
| `broadcast_item_id` | `text` | NULL | 逻辑外键 → `proactive_broadcast_items.id` |
| `idempotency_key` | `text` | NOT NULL | 批次幂等键 |
| `started_at` / `finished_at` / `created_at` / `updated_at` | `timestamptz` | NOT NULL / NULL | 生命周期时间戳 |

- **索引**：
  - `uq_desktop_asset_sync_batches_tenant_idem (tenant_id, idempotency_key)`
  - `idx_desktop_asset_sync_batches_tenant_device_recent (tenant_id, device_id, created_at DESC)`

**3. 既有表 `media_assets` 轻量增量变更（`packages/db/src/schema/assets.ts` + 迁移 SQL）**
- 枚举扩展：`AssetSourceSchema` 新增 `'DESKTOP_SYNC'`（原为 `WEB_UPLOAD | CHAT_UPLOAD | OPEN_MEDIA | WORKFLOW_OUTPUT`）。
- 新增部分索引：
  ```sql
  CREATE INDEX idx_media_assets_tenant_fingerprint_active
    ON media_assets (tenant_id, fingerprint)
    WHERE status IN ('ACTIVE', 'ARCHIVED_REF');
  ```
  用途：支撑 `precheck` 按 `(tenantId, fingerprint IN (...))` 毫秒级二层去重，并叠加目录可见范围过滤（`STORE_ONLY` 目录仅匹配 `scope = 'BRAND_SHARED' OR store_id = folder.storeId`；`BRAND_SHARED` 目录仅匹配 `scope = 'BRAND_SHARED'`），避免 A 店私有素材误拦截 B 店同步；已 `TRASHED`/`PURGED` 的素材不命中索引，允许商家删除后重新同步（BR-04）。

**4. Redis Key 规划（统一注册至 `packages/shared/src/redis-keys.ts`）**
- `ls:{tenantId}:desktop-sync:agg:{storeKey}`（Hash/JSON，TTL 15m）：3 分钟静默聚合窗口缓冲区，存 `{ generation, batchIds[], assetIds[], lastEventAtIso }`。
- `ls:{tenantId}:desktop-sync:brief-daily:{storeKey}:{yyyyMMdd}`（String 计数器，TTL 36h）：同门店每日主动扩客播报频控计数（上限 2）。

**5. 套餐目录 SSOT 扩展（`packages/shared/src/desktop.ts` + `packages/billing/src/domain/plans.ts`）**
```ts
export interface DesktopAssetSyncPlanEntitlements {
  readonly maxFoldersPerDevice: number;
  readonly allowAutoWatch: boolean;
  readonly broadcastMode: 'NONE' | 'BASIC' | 'OPPORTUNITY';
}
```
四档常量：`TRIAL (1, false, 'NONE')`、`LITE (2, true, 'BASIC')`、`PRO (5, true, 'OPPORTUNITY')`、`ENTERPRISE (10, true, 'OPPORTUNITY')`。

#### 2.1.2 数据流设计

**链路 A：两阶段首次预览（0 成本 ≤2s）与增量同步分片直传**
1. 用户点击「一键建箱」/「选择文件夹」→ Electron Worker Thread 执行 **两阶段只读扫描**（`PathGuard` 校验 + 深度 ≤5 + 文件数 ≤2000 + 扩展名与 932 单文件上限过滤）：
   - **阶段 1（毫秒级弹出，满足 NFR-01 ≤2s）**：仅执行 `readdir + stat` 统计新增候选数、总大小与默认筛选（近 30 天、>20 条默认仅最新 20 条 AI 理解），立即弹出首次预览居中 Modal，绝不阻塞等待大视频算哈希；
   - **阶段 2（异步增量回填）**：弹窗打开后 Worker Thread 优先对默认范围内 ≤20MB 文件流式算 SHA-256（命中本地缓存直接复用）并调用轻量只读接口 `POST /api/v1/public/desktop/asset-sync/preview-dedup`（0 写入、0 配额占用）回填“预计去重数”；>20MB 大视频延迟至用户确认同步后在传输前算哈希去重。
2. 用户确认后调用 `POST /api/v1/public/desktop/asset-folders` 落库元数据（绝不传绝对路径），本地写入 `authorized-folders.json`，启动 `SyncEngine`。
3. `SyncEngine` 对待传队列执行：
   - **批量窗口写稳防抖**：仅对 `Date.now() - mtimeMs < 10_000` 的新近写入文件执行写稳复核，且对本批全部新近文件统一等待一次 `1500ms` 窗口后批量复核 `stat`（老文件直接免等，避免逐文件串行 `sleep` 拖慢吞吐）；仍在写入的文件延后至下轮（最多 3 轮）。
   - **分片预检（短事务预占 + 事务外签名）**：每次取最多 10 个未上传文件调 `POST /api/v1/public/desktop/asset-sync/precheck`：服务端通过 `assetIngest.presignBatch` 在**短事务内**一次 `lockAssetWriter` 完成范围化查重、硬配额原子累加校验与批量 `PENDING` + `asset_events(presign)` 占位，**事务提交后**再并发调用 `provider.presignUpload` 签发 COS 预签名 URL（单条签名失败则独立事务 `cancelUpload` 回收）；每条 `UPLOAD` 决策均回传 `ticket.presignIdempotencyKey`；触及硬配额的剩余项返回 `QUOTA_BLOCKED` 阻断，绝不穿仓。
   - **受控直传**：客户端 2 并发 `PUT` COS（失败指数退避重试 2 次；断网挂起、WSS 重连后 30s 内自动续传）。
   - **落库与最前置只读余额预检理解**：单文件 `PUT` 成功后调 `POST /api/v1/public/desktop/asset-sync/confirm`（透传 `presignIdempotencyKey`，复用 932 `confirm` 终验 + `{ source: 'DESKTOP_SYNC', initialTags }` 写入一级子目录标签）；落库成功后（事务外），若 `shouldUnderstand=true`，先调 `prepareAssetQuote` 做只读余额预检，`!quote.affordable` 直接静默返回 `analysis: 'STORED_ONLY'`；放行时以 `maxPoints: quote.points` 调用 `assetService.submitUnderstand`（仅精准捕获 `INSUFFICIENT_CREDITS` 竞态错误降级 `STORED_ONLY`，不吞其他异常）。
4. 队列结束后调 `POST /api/v1/public/desktop/asset-sync/batches/:batchId/complete` 落权威批次统计与目录最近同步摘要，并按触发源入队 3 分钟静默聚合任务。若为 `WEB_REMOTE` / `AGENT_CHAT` 触发，**严格在 `complete` 成功后**再发 WSS `hands.result`（携带 `batchId`），确保云端读到权威终态统计。

**链路 B：总管家对话触发同步 → `ASYNC_HANDS` 挂起与 A2UI 卡片原地更新**
```mermaid
sequenceDiagram
    participant User as 商家（工作台）
    participant Agent as agent-worker (sys_assets)
    participant Redis as Redis HandsGateway
    participant API as api (DesktopWssGateway)
    participant Desk as Electron 桌面端
    participant UI as web-merchant (A2UI + SSE Reducer)

    User->>Agent: 把电脑新拍的图同步进来写小红书
    Agent->>Agent: DesktopAssetSyncDispatchPort 查可见在线设备与授权目录
    alt 无绑定/全离线/无授权目录
        Agent-->>UI: 返回 ToolA2uiResultMarker → desktop_asset_sync_card (OFFLINE_GUIDANCE)
    else 在线且有授权目录
        Agent->>Redis: 写 desktop_executions(DEVICE_LOCAL, folder.sync) 并经跨进程端口派发
        Agent-->>UI: 返回 AsyncHandsDispatchMarker → 初始 desktop_asset_sync_card (SYNCING) 并挂起 Turn
        Redis->>API: 路由 hands.dispatch 至持连实例
        API->>Desk: WSS hands.dispatch { batchId, folderId, understandMode }
        Desk->>API: precheck + COS直传 + confirm + batches/:batchId/complete（先落权威统计）
        Desk->>API: WSS hands.result { batchId }（complete 成功后发送）
        API->>UI: 读批次权威统计 → SSE card/state_updated (cardKind='desktop_asset_sync')
        UI->>UI: workbench-sse-reducer 原地合并 desktopAssetSyncPatch (COMPLETED / PARTIAL_BLOCKED)
        API->>Agent: signalTurn 唤醒续跑
        User->>UI: 点击「用这批新图写追爆」(AGENT_CONTINUE 携带合规 passAssetIds)
    end
```

#### 2.1.3 接口设计

**1. 桌面端设备侧路由（`/api/v1/public/desktop/*`，`Authorization: Device <deviceId>:<deviceSecret>`）**

| 方法与路径 | 请求核心字段 | 响应核心字段 | 权限与幂等约束 |
|---|---|---|---|
| `GET /api/v1/public/desktop/bootstrap`（扩展） | 无 | 在原有 `{ stores, slots }` 基础上新增 `entitlements.desktopAssetSync`、`assetQuota { usedBytes, quotaBytes }`、`folders[]`、`planCode` | 实时按当前租户套餐下发有效权限（降级时 `autoWatchEffective=false`） |
| `POST /api/v1/public/desktop/asset-folders` | `{ displayName, locationHint, scope, storeId?, isDefaultDropBox?, autoWatchEnabled? }` | `{ folder }` | 校验设备与绑定人仍 `ACTIVE`、目录数 ≤ `maxFoldersPerDevice`、无绝对路径字段 |
| `PATCH /api/v1/public/desktop/asset-folders/:folderId` | `{ displayName?, locationHint?, isDefaultDropBox?, autoWatchEnabled?, status? }` | `{ folder }` | 开启 `autoWatchEnabled` 时校验 `allowAutoWatch=true`（TRIAL 返回 403 `PLAN_UPGRADE_REQUIRED`） |
| `DELETE /api/v1/public/desktop/asset-folders/:folderId` | 无 | `{ ok: true }` | 仅软删元数据，不动本地与云端已入库素材 |
| `POST /api/v1/public/desktop/asset-sync/preview-dedup` | `{ fingerprints: string[] }`（≤2000） | `{ existingFingerprints: string[], quota: { usedBytes, quotaBytes } }` | 只读查询，0 写入、0 配额占用 |
| `POST /api/v1/public/desktop/asset-sync/precheck` | `{ batchId?, idempotencyKey, folderId, triggerSource, understandMode, items: PrecheckItem[] (≤100), maxTickets?: number (≤10) }` | `{ batchId, decisions: Array<{ clientItemId, action: 'UPLOAD'\|'DEDUP_SKIPPED'\|'QUOTA_BLOCKED'\|'FILTER_SKIPPED'\|'DEFER_NEXT_CHUNK', ticket?: { fileId, presignIdempotencyKey, uploadUrl, headers, expiresAt }, existingAssetId?, reasonZh? }>, quota }` | 强制 `idempotencyKey`；短事务内 `lockAssetWriter` 硬配额原子预占，事务外并发签发 COS URL |
| `POST /api/v1/public/desktop/asset-sync/confirm` | `{ batchId, presignIdempotencyKey, fileId, subFolderTag?, shouldUnderstand: boolean }` | `{ assetId, analysis: 'STORED_ONLY'\|'QUEUED', quota }` | 透传 `presignIdempotencyKey` 对齐 932 `assetEvent(presign)` 与 `headObject` 终验；理解前只读 `prepareAssetQuote`，余额不足静默降级 `STORED_ONLY` |
| `POST /api/v1/public/desktop/asset-sync/batches/:batchId/complete` | `{ status, stats, skipReasons }` | `{ batchId, aggregationQueued: boolean }` | 终态幂等；有新入库且非 `AGENT_CHAT` 时入队 3 分钟静默聚合 |

**2. 商家网页端路由（`/api/v1/merchant/desktop/*`，Merchant Session + RBAC）**

| 方法与路径 | 用途与返回 | 权限边界（BR-06） |
|---|---|---|
| `GET /api/v1/merchant/desktop/asset-folders` | 返回当前角色可见门店的已绑定设备（含在线态、可读设备名、门店名）、授权目录列表与最近 5 次批次摘要（供 `/assets` 顶栏胶囊与居中 Modal 消费） | `tenant_owner` 看全租户；`store_manager` / `store_operator` 仅看本门店及品牌通用设备 |
| `POST /api/v1/merchant/desktop/asset-folders/sync` | 远程触发指定设备或目录增量同步（经 WSS 下发 `folder.sync`），返回 `{ executionId, batchId, status }` | `tenant_owner` 全门店；`store_manager` / `store_operator` 仅本店（越权跨店返回 403） |

**3. 共享契约扩展（`packages/shared`）**
- `ids.ts`：新增 `DesktopAssetFolderId`（`dfld_`）、`DesktopAssetSyncBatchId`（`dsync_`）及 `IdFactory.desktopAssetFolder()` / `IdFactory.desktopAssetSyncBatch()`。
- `desktop.ts`：新增 `DESKTOP_LOCAL_ACTION_CODES = ['folder.sync'] as const`、`DesktopAssetSyncPlanEntitlements`、`DesktopFolderSyncTriggerSchema`、`DesktopSyncUnderstandModeSchema`、`DesktopSyncBroadcastModeSchema`、`AssetGrowthOpportunityTypeSchema`、`DesktopFolderSyncDispatchArgsSchema`（`.strict()` 禁路径字段）。
- `a2ui-actions.ts`：`A2UI_DIRECT_API_KEYS` 新增 `'desktop.trigger_folder_sync'`；`DraftChatPayloadSchema` 新增可选字段 `draftPrompt?: string`（`max(1000)`，未传时兼容既有 `briefSummary` 模板回退）。
- `proactive-routine.ts`：`ProactiveBriefPropsSchema` 新增可选字段 `draftChatLabel?: string`（`max(32)`，默认 `"围绕简报深聊"`）与 `draftPrompt?: string`（`max(1000)`），供 922 机会播报渲染差异化主 CTA 与带入总管家的预填提示词。
- `a2ui-catalog.ts`：`A2UI_BUSINESS_COMPONENTS` 新增 `'desktop_asset_sync_card'` 及对应 `DesktopAssetSyncCardPropsSchema`（覆盖 `SYNCING | COMPLETED | PARTIAL_BLOCKED | OFFLINE_GUIDANCE | FAILED` 五态）。
- `agent-durable.ts`：`CardStateEventKind` 新增 `'desktop_asset_sync'`，`CardStateEventPayload` 新增可选类型化增量补丁 `desktopAssetSyncPatch?: DesktopAssetSyncCardPatch`。

### 2.2 配置变更

无新增外部环境变量或配置中心项，全部沿用既有常量与环境变量（`DESKTOP_CLOUD_API_BASE_URL`、`DESKTOP_CLOUD_WSS_URL`、`PLAN_CATALOG`）。同步参数采用域内受控常量：写稳防抖 `1500ms`、自动监听防抖 `5000ms`、单批上传并发 `2`、单次预签窗口 `10`、静默聚合窗 `180_000ms`（3 分钟）、等待理解超时 `300_000ms`（5 分钟）、日播报频控上限 `2` 条/门店。

### 2.3 分模块详细设计

#### 2.3.1 Electron 桌面端同步内核与 UI 升级（`apps/desktop-agent`）

- **窗口升级与 Electron 35 拖拽桥接（CHG-01 / FR-01）**：
  - `apps/desktop-agent/src/main/index.ts`：`BrowserWindow` 改为 `width: 780, height: 560, minWidth: 680, minHeight: 500, resizable: true`，关闭仍 `ev.preventDefault(); win.hide()` 缩回托盘。
  - `apps/desktop-agent/src/preload/index.cts`：适配 Electron 35（已移除渲染进程 `File.path`），引入 `electron.webUtils` 并暴露 `getDroppedFilePaths(files: readonly File[]): string[]`（内部逐项调用 `webUtils.getPathForFile(file)`）；渲染层 `onDrop` 通过该桥接提取路径后调用 IPC `desktop:drop-files`，主进程经 `fs.lstat` / `fs.realpath` 严格仅接受常规文件（拒绝目录与越界符号链接）再复制至默认投递箱。
  - `apps/desktop-agent/src/renderer/App.tsx`：升级为顶部 52px 通栏（BrandMark + 企业/门店名 + 在线态 ｜ 直接复用 `@lingshu/ui` 已导出的 `SegmentedControl` 双段切换 `素材投递` / `平台账号`，严禁手写原生 `<button>` ｜ 护航开关 + 打开网页端深链）、全局顶部按需滑出任务/接管条、全窗口拖拽穿透蒙层与底部 32px 隐私承诺脚标。
  - 拆分渲染子组件：`DesktopAssetDropPane.tsx`（左栏空态/一键建箱/两步引导/目录列表/失效自愈）、`DesktopSyncQueuePane.tsx`（右栏空间条/上传队列/动态）、`DesktopFirstSyncModal.tsx`（两阶段 0 成本预览防积分刺客居中 Modal）；`DesktopAccounts.tsx` 在 780px 宽画布改为 2 列网格，保留既有槽位能力零回归。
- **本机白名单与同步模块（新建 `apps/desktop-agent/src/sync/`）**：
  - `path-guard.ts`：敏感根目录黑名单、父子嵌套重叠校验、`realpath` 符号链接越界拦截、递归深度 ≤5 与文件数 ≤2000 守卫。
  - `whitelist-store.ts`：持久化 `authorized-folders.json` 与 `sha256-cache.json` 至 `app.getPath('userData')`；支持「一键创建桌面『灵枢素材箱』」（`path.join(app.getPath('desktop'), '灵枢素材箱')`）、拖拽自动建箱落盘（同名同哈希去重、同名异内容追加 `(2)` 防覆盖）、调用 `shell.showItemInFolder` 一键打开定位、检测目录缺失上报 `DIRECTORY_MISSING` 并支持一键重建。
  - `scan-hash.worker.ts`：Node `worker_threads` 两阶段后台只读扫描（阶段 1 `readdir + stat` 毫秒级返回支撑预览弹窗 ≤2s；阶段 2 异步流式计算 ≤20MB 文件 SHA-256 回填去重数，>20MB 大视频延后至确认同步后算哈希），不阻塞主进程与 UI 渲染。
  - `folder-watcher.ts`：基于 `fs.watch({ recursive: true })` 的监听器，按 5s 窗口合并新增事件，仅在 `entitlements.allowAutoWatch && folder.autoWatchEnabled && !paused` 时运行；套餐降级或设备解绑时立即 `close()` 所有 watcher 并中止队列。
  - `sync-engine.ts`：批量窗口写稳防抖（`mtimeMs` 距今 ≥10s 的老文件免等，10s 内新文件统一一次 1.5s 窗口批量复核 `stat`）→ 过滤非媒体/隐藏/临时/超限文件 → 分片 `precheck`（≤10 票据）→ 2 并发 COS `PUT`（指数退避重试 2 次）→ `confirm`（透传 `presignIdempotencyKey`）→ `batches/:batchId/complete` →（若为远程触发）最后发 WSS `hands.result`（附 `batchId`）；支持手动取消与断网挂起/重连 30s 内自动续传。

#### 2.3.2 后端控制面与 932 深度集成（`apps/api` + `packages/core-domains/src/assets` + `packages/db`）

- **仓储层（`packages/db/src/repositories/desktop-asset-sync.repo.ts`）**：
  - 所有方法强制显式必填 `tenantId: TenantId` 并使用 `createTenantScope(tx, tenantId)` / `tenantWhere(...)`，严禁隐式上下文取值。
  - 提供 `findActiveFingerprints(tx, tenantId, fingerprints, scope, storeId)`（走 `idx_media_assets_tenant_fingerprint_active` 批量去重，并按目录可见范围过滤：`STORE_ONLY` 匹配 `scope = 'BRAND_SHARED' OR store_id = storeId`；`BRAND_SHARED` 仅匹配 `scope = 'BRAND_SHARED'`）、目录元数据 CRUD、批次创建/更新/最近 5 条查询。
- **932 入库适配（`packages/core-domains/src/assets/ingest.service.ts`）**：
  - 新增公开批量方法 `presignBatch(ctx, input)`：沿用 932 既有“短事务 `reserve` + 事务外签名”模式，事务内一次 `lockAssetWriter` 完成批量查重（透传过滤回调或已去重列表）、硬配额累计校验、`PENDING <= 50` 剩余槽位计算、批量写 `PENDING` 与 `asset_events(presign)`，事务提交后再并发调用 `provider.presignUpload` 签发 COS 直传凭证（仅对新建预占且签名失败的单条在独立事务 `cancelUpload` 回收），并逐条回传 `presignIdempotencyKey`。
  - 在 `confirm(ctx, input, options?)` / `commit` 中允许可选传入 `options?: { source?: 'WEB_UPLOAD' | 'DESKTOP_SYNC'; initialTags?: readonly string[] }`（默认 `'WEB_UPLOAD'` 与 `[]`，对既有调用 100% 兼容），零重复实现 COS `headObject` 终验、`probeAsset`、封面图生成与硬配额二次校验。
  - 理解触发（事务外，落库成功后执行）：当 `shouldUnderstand=true` 时，先调 `prepareAssetQuote(deps, actorCtx, { items: [{ assetId, revision: 1 }] })` 做最前置只读余额与估价预检；若 `!quote.affordable` 直接静默返回 `analysis: 'STORED_ONLY'`；放行时以 `maxPoints: quote.points` 与幂等键 `dsync_understand:${presignIdempotencyKey}` 调用 `assetService.submitUnderstand`，且仅精准捕获 `error instanceof AppError && error.code === 'INSUFFICIENT_CREDITS'` 竞态异常时降级 `STORED_ONLY`，其余权限/配置/冲突错误绝不静默吞掉。
- **桌面控制面服务（`apps/api/src/modules/desktop/desktop-asset-sync.service.ts`）**：
  - 实现设备侧绑定人实时校验（`user.status === 'ACTIVE'` + 门店匹配）、套餐目录上限校验、`autoWatch` 权益门禁、降级软收敛（`autoWatchEffective = plan.allowAutoWatch && folder.autoWatchEnabled`）、批量预检（调 `assetIngest.presignBatch` 签发 ≤10 票据）与远程 `folder.sync` WSS 派发。
  - 在 `desktop-wss-handlers.ts` 的 `handleHandsResult` 中对 `exec.actionCode === 'folder.sync'` 显式分流：跳过默认 `desktop_execution` 卡片补丁，改为读取 `desktop_asset_sync_batches` 权威记录（客户端已在发 `hands.result` 前完成 `batches/:batchId/complete`），构建 `DesktopAssetSyncCardPatch` 写入 `card/state_updated`（`cardKind: 'desktop_asset_sync'`, `refId: payload.executionId`），随后 `signalTurn` 唤醒等待中的总管家 Turn。

#### 2.3.3 总管家 `sys_assets` 与工作台 A2UI 卡片（`apps/agent-worker` + `packages/ui` + `apps/web-merchant`）

- **总管家工具与跨进程派发端口（`apps/agent-worker/src/system-packs/sys-assets.pack.ts` + `apps/agent-worker/src/adapters/desktop-asset-sync-dispatcher.adapter.ts`）**：
  - 严格遵守 `apps/*` 隔离约束，**严禁 `agent-worker` 直接引用 `apps/api`**。沿用 `open-desktop.pack.ts` 的 `DesktopPackDispatcherPort` 模式，定义 `DesktopAssetSyncDispatchPort`，由 `agent-worker` 适配器读取 `desktop_devices` / `desktop_asset_folders` 并通过 `@lingshu/agent-runtime` 既有的跨进程 `DesktopHandsGatewayPort`（Redis 通道）将 `folder.sync` 路由至持有 WSS 连接的 `apps/api` 实例下发。
  - 在 `sys_assets` 中新增 `sys_assets_sync_desktop` 工具（`requiredPermission: 'workspace.chat'`，工具级 `executionMode: 'ASYNC_HANDS'`）：支持 `{ folderId?: string, storeId?: string, understandMode?: 'LATEST_20' | 'ALL' | 'STORED_ONLY' }`。同时将 `sys_assets` Pack 升级为 `executionMode: 'async_hands'`，既有只读查询工具 `sys_assets_search` 显式声明 `executionMode: 'SYNC', isReadOnly: true`（完全符合 `packages/agent-runtime/src/core/system-capability-pack.ts` 对混合只读辅助工具的放行校验）。
  - 运行时行为：校验门店权限（非 `tenant_owner` 强制锁 `ctx.storeId`）→ 经 `DesktopAssetSyncDispatchPort` 查可见在线设备与已授权目录 → 无在线设备或无授权目录时直接返回普通 `ToolA2uiResultMarker` 展示 `OFFLINE_GUIDANCE` 卡片（不挂起 Turn）；在线且有目录时落库 `desktop_executions`（`DEVICE_LOCAL`, `slotId: null`）与 `desktop_asset_sync_batches` 并经 Redis 网关派发，返回 `AsyncHandsDispatchMarker`（`__asyncDispatched: true`, `externalJobId: desktopExecutionId`, `a2uiCard` 为初始 `SYNCING` 卡片）挂起等待 `signalTurn` 唤醒。
- **A2UI 业务卡与工作台 SSE 原地刷新（`packages/ui/src/ai/desktop-asset-sync-card.tsx` + `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`）**：
  - 包裹于 `<LiquidSurfaceFrame state={...} footerActions={...}>`，单卡单态单操作栏，支持五态呈现与新入库缩略图（最多 6 张 + 剩余计数）、等宽统计、违规拦截摘要。
  - 底部 `footerActions` 全部使用 `<LiquidActionButton>`：
    - `AGENT_CONTINUE`：「用这批新图写追爆」/「补齐品牌锚点并更新 GEO」/「起草朋友圈种草」（仅透传合规 `PASS` 的 `passAssetIds`）
    - `INSPECT_NAV`：「前往素材库查看」（`/assets?source=DESKTOP_SYNC`）
    - `DIRECT_API`（失败/超时态）：`handlerKey: 'desktop.trigger_folder_sync'`
  - 登记到 `packages/ui/src/ai/a2ui-business-cards.tsx` 与画廊 `apps/web-admin/src/gallery/registry.ts`（满足门禁 U5/U7/U8）。
  - 在 `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts` 补齐 `payload.cardKind === 'desktop_asset_sync'` 分支：匹配 `comp.component === 'desktop_asset_sync_card'` 且 `(comp.props.executionId === payload.refId || comp.props.batchId === payload.refId)`，合并 `payload.desktopAssetSyncPatch`，确保实时态与刷新回放 100% 一致。
  - 在 `packages/ui/src/ai/proactive-brief-card.tsx` 与 `apps/web-merchant/src/pages/WorkbenchPage.tsx` 做最小向后兼容扩展：支持可选 `draftChatLabel`（默认 `"围绕简报深聊"`）与 `draftPrompt`（未传时兼容既有 `briefSummary` 模板）。
- **网页 `/assets` 顶栏胶囊（`apps/web-merchant/src/pages/AssetsPage.tsx` + `DesktopSyncCapsuleModal.tsx`）**：
  - 顶栏「上传素材」左侧增加 `<DesktopSyncStatusCapsule>`，点击弹出居中 `<Modal>`（严禁 `Drawer`）展示可读设备名、门店名、授权目录、自动监听态、最近 5 次批次及在线「立即同步」按钮。
  - 筛选器 `source` 下拉补充 `DESKTOP_SYNC: '桌面同步'`。

#### 2.3.4 静默聚合、商业机会诊断与 946 播报（`apps/job-worker` + `packages/core-domains/src/assets`）

- **静默聚合消费者（`apps/job-worker/src/handlers/desktop-asset-opportunity.handler.ts`）**：
  1. 批次完成时将 `(batchId, uploadedAssetIds)` 写入 Redis 聚合桶 `ls:{tenantId}:desktop-sync:agg:{storeKey}`，递增 `generation` 并向 BullMQ 投递 `delay: 180_000`（3 分钟）的延迟任务。
  2. 任务到点消费时核对 Redis 中 `generation` 是否仍匹配：若不匹配说明 3 分钟内有新批次进来，当前旧任务静默退出，由最新一次延迟任务统一收口（零刷屏）。
  3. 收口后等待本批 `uploadedAssetIds` 的 932 AI 理解与 980 合规体检达到终态（轮询间隔 15s，最多等待 5 分钟，超时按已就绪部分出摘要）。
  4. 读取租户 `PLAN_CATALOG[planCode].desktopAssetSync.broadcastMode`：
     - `NONE`（TRIAL）→ 标记 `SKIPPED_PLAN` 结束。
     - `BASIC`（LITE）→ 生成精简入库汇总卡写入 `proactive_broadcast_items`。
     - `OPPORTUNITY`（PRO / ENTERPRISE）→ 调用纯函数 `diagnoseAssetGrowthOpportunities`（仅消费 `light === 'PASS'` 素材）：
       - 规则 1（`GEO_ANCHOR_GAP`）：存在门头/环境/产品/资质相关语义标签或镜头角色，且本门店 932 `asset_anchors` 对应槽位为空或 GEO 已开通缺实拍；
       - 规则 2（`VIRAL_CONTENT_READY`）：存在短视频或 `HOOK/DEMO/PROOF` 镜头角色，且套餐可用 931 追爆；
       - 规则 3（`WECOM_MOMENTS_READY`）：存在日常实拍且已绑定 928/930 企微。
       - 最多取 Top 2 机会，若本批存在 `light === 'BLOCKED'` 素材则在摘要中附加 1 句合规避坑提示。
  5. **收件人解析、频控与夜间静默合并**：
     - **收件人解析（满足 `proactive_broadcast_items.user_id NOT NULL`）**：查询本租户 `status === 'ACTIVE'` 的 `tenant_owner`；若聚合批次归属特定 `storeId`，同时纳入该门店 `status === 'ACTIVE'` 的 `store_manager`，去重后按收件人列表逐人落库播报项。
     - **频控与晨间合并**：检查 `ls:{tenantId}:desktop-sync:brief-daily:{storeKey}:{yyyyMMdd}`，按 `(tenantId, storeKey)` 计数超过 2 条则标记 `SKIPPED_RATE_LIMIT`；若当前东八区时间处于 946 夜间静默区间，则以固定合并键 `jobId: desktop_sync_morning:${tenantId}:${storeKey}:${yyyyMMdd}` 重新投递延迟任务至次日 `08:30` 晨间统一合并投递（防止一整晚多次拖图在晨间多发）。
     - **卡片承载契约（最小兼容 `ProactiveBriefCard`）**：取 Top 1 机会作为 `ProactiveBriefProps` 的主 CTA（`allowDraftChat: true`, `draftChatLabel: top1.ctaLabel`, `draftPrompt: top1.draftPrompt`），其余机会建议与违规拦截避坑提示写入 `bullets`；点击按钮 via `LOCAL_UI (draft_chat)` 带入总管家新会话，严守 L2 确认。

### 2.4 供评审的代码设计（for review check）

本次涉及跨端安全边界、932 配额防穿仓事务、WSS `DEVICE_LOCAL` 派发、商业机会纯函数引擎与 A2UI 契约，完整代码骨架与待审问题拆分为同目录附录：[CODE_DESIGN.md](./CODE_DESIGN.md)。评审重点索引：

- **模块 1（高风险安全）**：Electron `PathGuard` 路径逃逸/敏感目录拦截、Electron 35 拖拽桥接与批量写稳防抖 → [CODE_DESIGN §1](./CODE_DESIGN.md#1-electron-路径安全守卫与写稳防抖)
- **模块 2（核心一致性）**：端云范围化去重、短事务预占 + 事务外签名与 `confirm` 降级理解 → [CODE_DESIGN §2](./CODE_DESIGN.md#2-端云批量去重短事务预占--事务外签名与-confirm-降级理解)
- **模块 3（跨端协议）**：WSS `DEVICE_LOCAL` (`folder.sync`) 跨进程派发、`ASYNC_HANDS` 与终态分流 → [CODE_DESIGN §3](./CODE_DESIGN.md#3-wss-与-device_local-跨进程指令分发含-async_hands-与终态分流)
- **模块 4（商业化闭环）**：3 分钟静默聚合、机会诊断纯函数与 946 收件人/频控投递 → [CODE_DESIGN §4](./CODE_DESIGN.md#4-商业机会确定性诊断引擎)
- **模块 5（A2UI 防漂移）**：`desktop_asset_sync_card` 契约、SSE 原地刷新补丁与五类动作校验 → [CODE_DESIGN §5](./CODE_DESIGN.md#5-a2ui-卡片契约sse-原地刷新补丁与五类动作定义)

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R-01：恶意或异常 WSS 指令/符号链接导致越权读盘** | 商家本机隐私文件泄露（P0 安全红线） | 云端不存路径、指令禁传路径；客户端 `PathGuard` 强制 `realpath` 前缀匹配、禁系统根/主目录根、递归深度 ≤5、只读打开 | 单测构造 `..`、越界 symlink、系统目录，确认 100% 拒绝（AC-02） |
| **R-02：首次绑定千图老目录触发 932 活跃 `PENDING≤50` 限流或积分刺客** | 上传大面积 429 失败或一次性扣光商家积分 | 首次 0 成本预览默认近 30 天 + 仅最新 20 个理解；`precheck` 分片单次 ≤10 票据配合 2 并发直传；余额不足平滑降级 `STORED_ONLY` | 真机 PG+Redis 集成测试模拟 60 文件并发同步与 0 余额场景（AC-03, AC-04） |
| **R-03：剪映导出/微信下载中的半截文件被提前上传** | 入库损坏媒体或 `probeAsset` 422 报错 | 读取前强制双采样 `stat`（1.5s 间隔比对 `size`+`mtimeMs`），写入中延后重试，不阻塞队列其余文件 | 单测模拟持续追加写入文件，验证写稳后才上传（AC-04） |
| **R-04：Electron 窗口重构导致既有 935/925/924/923 能力回归** | 平台账号管理、人工接管或浏览器执行异常 | `DesktopAccounts`、`slot-manager`、`drivers/*` 零逻辑改动，仅外层容器升级为 `780×560` 双段 Tab 与全局顶部按需接管条 | 既有桌面端单测全绿 + 实机切换 Tab 触发 `NEED_HUMAN` 验证（AC-01） |
| **R-05：多端高频拖图导致 946 播报刷屏** | 商家反感关闭通知 | 3 分钟静默窗按 `(tenantId, storeId)` 合并；单门店日限 2 条硬频控；夜间静默顺延次晨 08:30 | 真机 Redis+PG 集成测试模拟 2 分钟内 3 批同步与第 3 次日超限（AC-08） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| 旧版 Electron 桌面端（`appVersion < 0.2.0`）连接新版 API/WSS | **向后兼容**。`bootstrap` 新增字段为可选扩展；旧端未上报任何授权目录时，网页 `/assets` 胶囊展示“升级桌面端以开启素材同步”，总管家 `sys_assets_sync_desktop` 返回升级/授权指引卡，不向旧端下发 `folder.sync`。 | 无 breaking change；旧端原有平台发布与探针功能 100% 正常。 | 先发后端 API / DB 迁移 / Job Worker / Agent Worker，再发 Web Merchant，最后推送新版 Electron 客户端。 |
| 既有 932 素材库调用方（`WEB_UPLOAD` 等） | **向后兼容**。`media_assets.source` 仅新增枚举值 `'DESKTOP_SYNC'`；`ingest.service.ts` 新增参数均带默认值。 | 无 breaking change。 | 同批发布即可，无需双写或数据回填。 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约与四档套餐权益 SSOT** | `packages/shared`, `packages/billing` (CHG-02, D-01) | 修改：`packages/shared/src/ids.ts`, `desktop.ts`, `assets.ts`, `a2ui-actions.ts`, `proactive-routine.ts`, `a2ui-catalog.ts`, `agent-durable.ts`, `redis-keys.ts`；`packages/billing/src/domain/plans.ts` | 无 | 枚举、Branded ID、`DesktopAssetSyncCardPatch`、`DraftChatPayloadSchema(draftPrompt?)`、`ProactiveBriefPropsSchema(draftChatLabel?)`、`PLAN_CATALOG.desktopAssetSync` 单测通过（AC-05） |
| **T2：数据库 Schema、部分索引与多租户仓储** | `packages/db` (BR-01, BR-04, BR-06) | 修改：`packages/db/src/schema/desktop.ts`, `assets.ts`；新增：`packages/db/drizzle/<seq>_desktop_asset_sync.sql`、`packages/db/src/repositories/desktop-asset-sync.repo.ts` | T1 | 无物理外键、全中文 COMMENT、显式 `tenantId` 必填、范围化去重过滤；迁移在本地 PG 顺利执行（AC-02, AC-04, AC-09） |
| **T3：932 `presignBatch`/入库适配与桌面控制面 API / WSS 终态** | `packages/core-domains/src/assets`, `apps/api` (D-01, D-02, D-03) | 修改：`packages/core-domains/src/assets/ingest.service.ts`、`apps/api/src/modules/desktop/public-desktop.routes.ts`、`merchant-desktop.routes.ts`、`desktop-wss-handlers.ts`；新增：`apps/api/src/modules/desktop/desktop-asset-sync.service.ts`、`desktop-asset-sync.pg-redis.integration.test.ts` | T2 | 真机 PG+Redis 集成测试覆盖范围化去重、短事务预占 + 事务外签名失败补偿、`presignIdempotencyKey` 对齐、`prepareAssetQuote` 降级 `STORED_ONLY`、`folder.sync` 终态分流写 `desktop_asset_sync` 补丁、降级与 RBAC 拦截且数据零残留（AC-03, AC-04, AC-05, AC-09） |
| **T4：静默聚合、商业机会诊断与 946 播报** | `packages/core-domains/src/assets`, `apps/job-worker` (D-04, BR-05) | 新增：`packages/core-domains/src/assets/domain/opportunity-diagnosis.ts` (+ `.test.ts`)、`apps/job-worker/src/handlers/desktop-asset-opportunity.handler.ts` (+ `.pg-redis.integration.test.ts`) | T3 | 纯函数单测 + 真机 PG+Redis 集成测试验证收件人（`tenant_owner` + 门店 `store_manager`）解析、3m 聚合、5m 超时兜底、日限 2 条、夜间静默 `jobId` 晨间合并与套餐分流（AC-08） |
| **T5：总管家 `sys_assets` (`ASYNC_HANDS`)、A2UI 业务卡与工作台 SSE 原地刷新** | `apps/agent-worker`, `packages/ui`, `apps/web-merchant`, `apps/web-admin` (UI-03) | 修改：`apps/agent-worker/src/system-packs/sys-assets.pack.ts`、`apps/agent-worker/src/worker-app.ts`、`packages/ui/src/ai/a2ui-business-cards.tsx`、`packages/ui/src/ai/proactive-brief-card.tsx`、`apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`、`apps/web-merchant/src/pages/WorkbenchPage.tsx`、`apps/web-admin/src/gallery/registry.ts`；新增：`apps/agent-worker/src/adapters/desktop-asset-sync-dispatcher.adapter.ts`、`packages/ui/src/ai/desktop-asset-sync-card.tsx` (+ `.test.tsx`) | T1, T3 | 跨进程 `DesktopHandsGatewayPort` 派发无 `apps/*` 互引；五态渲染 + SSE reducer 原地刷新 + `draftPrompt` 回退单测通过；画廊已登记（AC-07, AC-08） |
| **T6：Electron 同步内核与 `780×560` 双段 Tab UI 重构** | `apps/desktop-agent` (CHG-01, D-05, UI-01) | 修改：`apps/desktop-agent/src/main/index.ts`、`preload/index.cts`、`preload/types.ts`、`renderer/App.tsx`、`DesktopAccounts.tsx`；新增：`src/sync/{path-guard,whitelist-store,scan-hash.worker,folder-watcher,sync-engine}.ts` (+ 单测)、`src/renderer/{DesktopAssetDropPane,DesktopSyncQueuePane,DesktopFirstSyncModal}.tsx` | T3 | Electron 35 `webUtils.getPathForFile` 拖拽桥接、两阶段预览 ≤2s、批量窗口写稳防抖、先 `complete` 后 `hands.result` 顺序、复用 `@lingshu/ui` `SegmentedControl` 与路径逃逸单测全绿（AC-01, AC-02, AC-03） |
| **T7：网页端 `/assets` 顶栏胶囊与居中详情 Modal** | `apps/web-merchant`, `packages/ui` (UI-02) | 修改：`apps/web-merchant/src/pages/AssetsPage.tsx`；新增：`packages/ui/src/ai/desktop-sync-status-capsule.tsx`、`apps/web-merchant/src/pages/DesktopSyncCapsuleModal.tsx` (+ 单测) | T3, T5 | 未绑定/在线/离线三态胶囊 + 居中 `Modal`（零 Drawer）+ 远程同步触发与列表刷新（AC-06） |
| **T8：双 UI 规范门禁与可访问性逐行审计** | 全改动 UI 与约束门禁 (NFR-04, NFR-05) | 全部涉及 `packages/ui`、`apps/web-merchant`、`apps/desktop-agent`、`apps/web-admin` 改动文件 | T5, T6, T7 | `pnpm check:constraints`（含 U1–U8, T1/T2）100% 通过；离线直读 `.agents/skills/web-design-guidelines/references/command.md` 逐行审计 P0/P1 清零（AC-10） |
