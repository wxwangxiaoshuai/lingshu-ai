# 桌面端 WSS 信令网关与 Electron 指纹浏览器执行端 技术方案

> Feature：935 (`935-desktop-agent-wss-rpa`) | 有效需求来源：[PRD 产品规格](../spec/PRD.md)（2026-12-20 审定版） | Profile：`standard` | 风险分级：**L4** | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ a1bc437` | 修订版：v3（响应第 2 轮 L4 评审全部 4 P0 / 5 P1 / 3 P2 定点修补） | 状态：待第 3 轮复评

[返回需求简报](../BRIEF.md) | [查看供评审代码设计附录](./CODE_DESIGN.md) | [查看评审报告](../review/design_review.md)

---

## 需求依据与验收

本方案唯一需求维护源为 [PRD 产品规格](../spec/PRD.md)（含 [交互高保真原型](../spec/prototype/index.html)），覆盖：
- **新增功能**：`FR-01` ~ `FR-09`、`FR-11`（设备配对与解绑强踢、跨实例 WSS 网关、端云双向槽位资产管理、单槽位串行派发、24h 有界离线待领队列、Electron `400×580` 托盘端、`DesktopActionDriver` + `web.probe`/`zhihu.article`、人工接管续跑、工作台 `open_desktop` 能力包与单卡 A2UI）；
- **变更功能**：`FR-10`（`/settings/desktop` 替换真实 API、双视图切换与 `settings_desktop` 只读入口放宽）、`FR-12`（四档套餐设备/槽位配额梯度与存量快照兼容）；
- **界面与规则**：`UI-01` ~ `UI-03`、`BR-01` ~ `BR-09`、`NFR-01` ~ `NFR-05`；
- **验收标准**：`AC-01` ~ `AC-06`。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

**设计目标**：以最小必要复杂度打通「AI 总管家 / 定时托管 → 跨实例加密 WSS 网关 → 本地 Electron 指纹浏览器执行端 → COS 全页截图存证回传工作台」端到端闭环，并沉淀标准化 `DesktopActionDriver` 插件规范供顺位 3 GEO 与顺位 4 矩阵发布零侵入复用。

**核心设计原则与复用基线**：
1. **复用优先，零重复造轮子**：
   - 协议层复用 `packages/shared/src/agent-durable.ts` 已定义的 `HandsWsMessagePayloads`、`SignalKeys`、`AGENT_WAIT_KINDS` 及 `packages/agent-runtime` 已实现的 `DesktopHandsGatewayPort` / `createDesktopHandsAdapter` / `ManualReconcileCard` / `downgradeHandsEntryToReconcileInTx`；
   - 文件存证复用 `993` `FileScenePolicyRegistry`（`presignUpload` + `confirmUpload` 完整闭环）与 `CosPaths.tenantObject`，不自建上传通道；
   - 合规与计费复用 `980` 合规闸门（`channel: 'GENERAL'` + `scene: 'public_publish' | 'internal_draft'`）、`packages/billing` `resolveTenantQuota` 与 `meterKey: null`（`PLATFORM_ABSORBED` 0 扣分口径）；
   - UI 复用 `@lingshu/ui` V4 Token（`tokens.css`）、`DesktopFleetHero` / `DesktopDeviceList` / `LiquidSurfaceFrame` / `LiquidActionButton` / `Modal` / `AlertDialog`。
2. **L4 不可破坏不变量与工程约束**：
   - **多租户隔离（BR-01）**：3 张新表强制 `tenant_id`、零物理外键、全量注册至 `packages/db/src/client.ts` 运行时 SQL 守卫与 `FORCE RLS`；所有租户侧仓储强制必填 `tenantId: TenantId` + `createTenantScope`；Redis Key 强制 `ls:{tenantId}:desktop:*`。
   - **凭据零上云（BR-02）**：第三方平台 Cookie/密码/LocalStorage 仅存于本机独立 `userDataDir`，云端表/日志/WSS 报文零明文凭据；设备长期密钥云端仅存 SHA-256 哈希，握手经 `Authorization` Header 传输。
   - **两阶段超时物理分离与防双发（BR-03）**：离线待领阶段（`QUEUED_OFFLINE`，上限 24h，962 Ledger `timeoutMs: 24h + 15m` 且 `evidenceRefsJson.desktopOfflineQueued = true`）与在线执行阶段（`RUNNING`，收到 `hands.ack` 后清除离线标记并收紧为 `15m + 2m`）在表字段、状态值、962 截止时间与守护任务上完全分离；已派发/已 `ack` 失联超时绝不自动重发，统一复用 962 `downgradeHandsEntryToReconcileInTx` 转 `ManualReconcile`。
   - **单槽位强一致串行（BR-04）**：废弃跨进程 Redis 锁，以 PostgreSQL 唯一部分索引 `uq_desktop_executions_active_slot` 作为跨进程、跨重启、跨 `NEED_HUMAN` 暂停期的唯一强一致串行真源（写冲突须在独立短事务或 PG `SAVEPOINT` 内捕获并精确校验约束名，防 `25P02`）；本机叠加进程内单槽位互斥队列。
   - **无状态控制面与真实中间件（BR-06）**：`apps/api` 进程内存仅存当前节点存活 WebSocket 句柄索引与本实例常驻 RPC 等待表，设备在线态、实例路由、配对限流均外置 PG + Redis；严禁新增任何 `in-memory` 假库。
   - **双 UI 门禁（NFR-03）**：严格遵循 `lingshu-ui-ux`（V4 设计稿、零紫色、`apps/*` 零原生表单控件、工作台零抽屉、A2UI 五类动作防漂移）并在任务分解中纳入 `web-design-guidelines` 离线逐行审计。
3. **不做范围（严格收敛）**：不做其他社媒/GEO 平台 Driver；不做本机文件读写 Driver（仅在协议与执行表预留可选 `slotId` 与 `actionScope`）；不做安装包分发站/代码签名/auto-updater；严禁任何验证码/反爬破解能力。

### 1.2 整体架构

```mermaid
flowchart TB
  subgraph Merchant["商家端 apps/web-merchant"]
    Page["/settings/desktop<br/>按电脑看 / 按渠道账号看"]
    WB["工作台 /workbench<br/>desktop_execution 单卡 + ManualReconcileCard"]
  end

  subgraph ControlPlane["云端控制面（无状态多实例）"]
    API["apps/api<br/>设备/槽位 REST + /ws/v1/desktop WSS 网关"]
    Worker["apps/agent-worker<br/>open_desktop (async_hands) + sys_overview (desktop_list_slots)"]
    Job["apps/job-worker<br/>24h 离线过期清扫 + 15m 在线超时核实 + 962 核实降级"]
  end

  subgraph SharedInfra["真实中间件与共享底座"]
    PG[("PostgreSQL 16 + FORCE RLS<br/>desktop_devices / slots / executions<br/>含 uq_desktop_executions_active_slot")]
    Redis[("Redis<br/>在线路由(Lua seq) / 实例 PubSub / 进程常驻 RPC Reply / 撤销黑名单")]
    COS[("腾讯云 COS<br/>993 desktop_evidence presign + confirmUpload")]
  end

  subgraph Local["本地电脑 apps/desktop-agent (Electron 400×580)"]
    Tray["托盘渲染层<br/>配对 / 急停 / 槽位管理 / 人工接管弹窗"]
    Engine["主进程执行引擎<br/>WSS 客户端 + 本地槽位串行队列 + Playwright Core"]
    Drivers["DesktopActionDriver 插件<br/>web.probe / zhihu.article"]
    Profiles[("独立指纹目录 userDataDir<br/>凭据严格留本地")]
  end

  Page -->|REST /api/v1/merchant/desktop/*| API
  WB -->|SSE + DIRECT_API / HITL| API
  Worker -->|RedisDesktopHandsGateway @lingshu/agent-runtime| Redis
  Redis <-->|实例通道 PubSub + 进程常驻 RPC Reply| API
  API <-->|加密 WSS /ws/v1/desktop| Engine
  API <--> PG
  Worker <--> PG
  Job <--> PG
  Job <--> Redis
  Engine --> Drivers --> Profiles
  Engine -->|presign + confirmUpload| API
  Engine -->|PUT 压缩 PNG/JPEG ≤10MB| COS
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D1：执行与离线待领单表合一 + PG 唯一部分索引串行** | 用单张 `desktop_executions` 表承载 `QUEUED_OFFLINE` 与 `DISPATCHING/RUNNING/NEED_HUMAN`，以 `queued_expires_at`（24h）与 `running_deadline_at`（15m）物理隔离两阶段超时；**以 PG 唯一部分索引 `uq_desktop_executions_active_slot` 取代跨进程 Redis `slot_lock`**，原子消除跨进程续期/释放漂移与 `NEED_HUMAN` 失锁撞车 | 备选为跨进程 Redis 分布式锁，但 `createRedisLock` 仅支持进程内 Watchdog，且多进程易误删；PG 唯一索引零续期成本且与事务状态天然一致 | 已采纳（首轮评审 P0-2 裁决） | [§2.1.1](#211-数据结构设计) |
| **D2：跨实例 WSS 路由 + 进程常驻 RPC 频道** | `createRedisDesktopHandsGateway` 下沉至 `packages/agent-runtime/src/adapters/redis-desktop-hands.gateway.ts`（消除 `core-domains ↔ agent-runtime` 循环依赖）；每进程启动订阅单一常驻回执频道 `ls:sys:desktop:rpc_reply:{callerInstanceId}` + 内存 `Map<reqId, PendingRpc>` 分发，零动态 `SUBSCRIBE` 与监听器泄漏 | 备选为按 `reqId` 动态 `SUBSCRIBE`，存在超时泄漏与高并发订阅开销 | 已修订（P0-3 / P0-7） | [§2.1.2](#212-数据流设计) / [CODE_DESIGN §2](./CODE_DESIGN.md#2-跨实例-wss-路由与-desktophandsgatewayport) |
| **D3：设备鉴权密钥、TOCTOU 防护与强踢机制** | 确认配对后签发 32 字节密钥，库内仅存 `sha256(secret)`，端侧由 `safeStorage` 加密存盘；握手写 `online:{deviceId}`（带 `connectionSeq`）后**立刻复验一次 DB `status === 'ACTIVE'`**；解绑落库 `REVOKED` + 写 120s 撤销黑名单键 + Lua 按 `connectionSeq` 清理在线键 + Pub/Sub `KICK`，心跳同步校验撤销键 | 杜绝握手与解绑竞态产生僵尸连接，且闪断切实例时旧连接 `close` 不会误删新实例路由 | 已修订（P0-8 / P1-5） | [§2.3.1](#231-设备配对鉴权与强踢模块appsapi) |
| **D4：桌面端浏览器内核与新增依赖** | `apps/desktop-agent` 采用 **Electron 主进程 + `playwright-core` `launchPersistentContext(userDataDir)`**；浏览器二进制按 `channel: 'chrome'` → `channel: 'msedge'` → 开发态显式 `playwright-core install chromium` 定位；超长截图采用 **PNG → JPEG 阶梯降质**（`nativeImage.toJPEG(85 → 70)` + `resize`）至 ≤ 10MB | `electron` 严格隔离在 `apps/desktop-agent/package.json`，不污染服务端 Docker/CI 构建 | **负责人已批准 3 个新增依赖**：`@fastify/websocket`（`apps/api`）、`electron` 与 `playwright-core`（`apps/desktop-agent`） | [§2.3.4](#234-electron-桌面执行端与-driver-引擎appsdesktop-agent) |
| **D5：993 存证截图上传完整闭环（`DEVICE_PRESIGN` 隔离）** | `FileSceneUploadMode` 新增 `'DEVICE_PRESIGN'`，商家通用 `/api/v1/merchant/files/presign` 仅放行 `CLIENT_PRESIGN`（杜绝越权伪造存证或刷爆租户 `PENDING` 额度）；桌面端经设备签名 `POST /api/v1/public/desktop/evidence/presign`（校验 `execution.deviceId === authedDevice.id`）获取预签名 PUT URL → 直传 COS → 调 `POST /api/v1/public/desktop/evidence/confirm` 触发 `fileService.confirmUpload` 置 `CONFIRMED`；`desktop/desktop_evidence` 设 `accessLevel: 'PRIVATE'`、`readPermission: 'workspace.chat'` | 避免文件停留在 `PENDING` 导致工作台 `getDownloadUrl` 409 与孤儿清扫误删，同时关闭商家端通用上传越权通道 | 已修订（P0-4 / R2-P1-1） | [§2.1.3](#213-接口设计) |
| **D6：合规渠道、能力包拆分与 `settings_desktop` 只读入口** | 1）知乎合规校验本期采用 `channel: 'GENERAL'` + `scene: 'public_publish' | 'internal_draft'`（与 `open-media.pack.ts` 一致，后续有知乎专属敏感词库时再增 `'ZHIHU'`）；2）`desktop_list_slots`（`SYNC`）挂入 `sys_overview`（带 `requiredPermission: 'desktop.operate'`），`open_desktop` 保持纯净 `async_hands` 包；3）放宽 `MERCHANT_DEEP_LINK_REGISTRY.settings_desktop` 为登录只读可见（写操作由 `desktop.bind` 门控） | 零侵入既有 980 词库结构、零违反 `SystemCapabilityPack` 校验、完全对齐 BR-09 | **负责人已确认合规口径与 `settings_desktop` 只读入口放宽** | [§2.3.3](#233-ai-总管家-open_desktop-能力包与-980-合规前置appsagent-worker) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

新增 Drizzle Schema 文件 `packages/db/src/schema/desktop.ts`（注册至 `packages/db/src/client.ts` 的 `schema` 导出，自动纳入 `strictTenantTables` 运行时 SQL 守卫），配套迁移脚本 `packages/db/migrations/0050_desktop_agent_tables.sql`（含 `COMMENT ON TABLE/COLUMN`、`ENABLE/FORCE ROW LEVEL SECURITY` 策略、**严禁物理外键**，并幂等更新存量 `catalog_skus` 默认桌面端/槽位配额模板，不动已签约租户 `entitlements_snapshot`）。

**新增 Branded ID（`packages/shared/src/ids.ts`）**：
- `DesktopDeviceId`（前缀 `ddev_`）
- `DesktopSlotId`（前缀 `dslot_`）
- `DesktopExecutionId`（前缀 `dexec_`）

**1. `desktop_devices`（桌面执行端设备主表）**

| 字段名 | 类型 | 约束 | 中文注释与业务语义 |
|---|---|---|---|
| `id` | `text` | PK | 桌面设备唯一 ID（`ddev_` 前缀） |
| `tenant_id` | `text` | NOT NULL | 归属租户 ID（逻辑外键，强租户隔离） |
| `store_id` | `text` | NULL | 归属门店 ID（逻辑外键；单店自动填默认门店，多店可选） |
| `device_name` | `text` | NOT NULL | 人类可读设备名称（如“云栖总店前台 Mac”） |
| `platform` | `text` | NOT NULL | 操作系统平台：`macos` / `windows` |
| `os_version` | `text` | NOT NULL | 操作系统版本（如 `macOS 15.2`） |
| `app_version` | `text` | NOT NULL | 桌面端应用版本号（如 `0.1.0`） |
| `token_hash` | `text` | NOT NULL | 设备长期密钥的 SHA-256 十六进制哈希（云端零明文存储） |
| `status` | `text` | NOT NULL | 设备状态：`ACTIVE`-已绑定生效、`REVOKED`-已解绑吊销 |
| `paused` | `boolean` | NOT NULL DEFAULT false | 急停暂停接单镜像状态（由桌面端上报） |
| `last_seen_at` | `timestamptz` | NULL | 最近一次上线/节流心跳时间（心跳仅刷 Redis，PG 节流 ≥ 5 分钟或状态变更回写） |
| `bound_by_user_id` | `text` | NOT NULL | 确认绑定的管理员用户 ID |
| `revoked_at` | `timestamptz` | NULL | 解绑吊销时间 |
| `revoked_by_user_id` | `text` | NULL | 执行解绑的管理员用户 ID |
| `created_at` / `updated_at` / `deleted_at` | `timestamptz` | NOT NULL / NULL | 标准审计与软删除时间 |

- **索引**：`idx_desktop_devices_tenant_status (tenant_id, status)`、`idx_desktop_devices_tenant_store (tenant_id, store_id)`。

**2. `desktop_slots`（独立指纹浏览器账号槽位元信息表，凭据零上云）**

| 字段名 | 类型 | 约束 | 中文注释与业务语义 |
|---|---|---|---|
| `id` | `text` | PK | 账号槽位唯一 ID（`dslot_` 前缀） |
| `tenant_id` | `text` | NOT NULL | 归属租户 ID（逻辑外键） |
| `device_id` | `text` | NOT NULL | 所属桌面设备 ID（逻辑外键） |
| `store_id` | `text` | NULL | 归属门店 ID（逻辑外键，端云双向同步） |
| `platform` | `text` | NOT NULL | 渠道平台：`zhihu` / `xiaohongshu` / `douyin` / `wechat_mp` / `generic` |
| `account_label` | `text` | NOT NULL | 商家可读账号备注名（如“知乎企业主号”） |
| `purpose` | `text` | NOT NULL DEFAULT `'GENERAL'` | 系统固定用途枚举：`GENERAL`-通用 / `CONTENT_PUBLISH`-内容发布 / `GEO_PROBE`-GEO 探测 |
| `health` | `text` | NOT NULL DEFAULT `'LOGIN_EXPIRED'` | 健康态：`READY`-就绪 / `BUSY`-执行中 / `LOGIN_EXPIRED`-登录已过期 / `NEED_HUMAN`-需本机验证 |
| `last_health_at` | `timestamptz` | NULL | 最近一次健康态上报时间 |
| `metadata_version` | `integer` | NOT NULL DEFAULT 1 | 端云双向同步乐观版本号（高版本胜出，低版本写返回 409 并附最新快照） |
| `created_at` / `updated_at` / `deleted_at` | `timestamptz` | NOT NULL / NULL | 标准审计与软删除时间 |

- **索引**：`idx_desktop_slots_tenant_device (tenant_id, device_id)`、`idx_desktop_slots_tenant_route (tenant_id, store_id, platform, purpose)`、`idx_desktop_slots_tenant_health (tenant_id, health)`。

**3. `desktop_executions`（端侧任务执行与 24h 离线待领统一表）**

| 字段名 | 类型 | 约束 | 中文注释与业务语义 |
|---|---|---|---|
| `id` | `text` | PK | 端侧执行记录 ID（`dexec_` 前缀） |
| `tenant_id` | `text` | NOT NULL | 归属租户 ID（逻辑外键） |
| `device_id` | `text` | NOT NULL | 目标桌面设备 ID（逻辑外键） |
| `slot_id` | `text` | NULL | 目标账号槽位 ID（`BROWSER_SLOT` 必填；预留 `DEVICE_LOCAL` 可空） |
| `store_id` | `text` | NULL | 任务归属门店 ID（逻辑外键） |
| `turn_id` | `text` | NULL | 关联工作台 Turn ID（用于回推卡片与唤醒） |
| `ledger_entry_id` | `text` | NULL | 关联 `agent_ledger_entries.id`（即 Brain-Hands `executionId`） |
| `idempotency_key` | `text` | NOT NULL | 业务幂等键（同租户唯一，防重复派发与离线重复拉取） |
| `action_scope` | `text` | NOT NULL DEFAULT `'BROWSER_SLOT'` | 动作作用域：`BROWSER_SLOT`-浏览器槽位级 / `DEVICE_LOCAL`-设备本机级（预留） |
| `action_code` | `text` | NOT NULL | 动作代码：`web.probe` / `zhihu.article` |
| `dispatch_mode` | `text` | NOT NULL | 派发模式：`SYNC_REALTIME`-工作台实时 / `OFFLINE_DEFERRED`-后台已确认离线待领 |
| `status` | `text` | NOT NULL | 状态：`QUEUED_OFFLINE` / `DISPATCHING` / `RUNNING` / `NEED_HUMAN` / `COMPLETED` / `FAILED` / `CANCELLED` / `EXPIRED` / `RECONCILE_REQUIRED` |
| `task_title` | `text` | NOT NULL | 人类可读任务标题（用于托盘展示与超期播报） |
| `args_json` | `jsonb` | NOT NULL | 脱敏执行参数（严禁含凭据） |
| `result_json` | `jsonb` | NULL | 执行摘要、探测正文、知乎文章/草稿链接（迟到回调仅追加 `lateCallback` 子键，不覆写终态） |
| `evidence_refs_json` | `jsonb` | NULL | 存证截图 `fileId` 与元信息列表 |
| `error_code` / `error_message` | `text` | NULL | 失败或取消错误码与中文说明 |
| `queued_expires_at` | `timestamptz` | NULL | 离线待领 24h 过期时刻（仅 `QUEUED_OFFLINE` 生效） |
| `dispatched_at` | `timestamptz` | NULL | 进入 `DISPATCHING` 的时刻（用于兜底扫描 >30s 滞留 `DISPATCHING`） |
| `running_deadline_at` | `timestamptz` | NULL | 在线执行 15m 超时时刻（**仅收到 `hands.ack` 进入 `RUNNING` 后写入**；进 `NEED_HUMAN` 置 `NULL` 暂停，恢复 `RUNNING` 重算） |
| `human_deadline_at` | `timestamptz` | NULL | 本地人工接管 10m 超时时刻（仅 `NEED_HUMAN` 生效） |
| `acked_at` / `started_at` / `finished_at` | `timestamptz` | NULL | 关键生命周期时间戳 |
| `created_by_user_id` | `text` | NULL | 发起用户 ID（定时托管可空） |
| `created_at` / `updated_at` | `timestamptz` | NOT NULL | 审计时间 |

- **索引（含核心串行唯一部分索引与扫表部分索引）**：
  - 唯一索引 `uq_desktop_executions_tenant_idem (tenant_id, idempotency_key)`
  - **单槽位强一致串行唯一部分索引**：
    ```sql
    CREATE UNIQUE INDEX uq_desktop_executions_active_slot
      ON desktop_executions (tenant_id, slot_id)
      WHERE slot_id IS NOT NULL AND status IN ('DISPATCHING', 'RUNNING', 'NEED_HUMAN');
    ```
  - `idx_desktop_executions_tenant_device_status (tenant_id, device_id, status)`
  - 部分索引 `idx_desktop_executions_offline_sweep (status, queued_expires_at, id) WHERE status = 'QUEUED_OFFLINE'`
  - 部分索引 `idx_desktop_executions_dispatching_sweep (status, dispatched_at, id) WHERE status = 'DISPATCHING'`
  - 部分索引 `idx_desktop_executions_running_sweep (status, running_deadline_at, id) WHERE status = 'RUNNING'`
  - 部分索引 `idx_desktop_executions_human_sweep (status, human_deadline_at, id) WHERE status = 'NEED_HUMAN'`
  - `idx_desktop_executions_tenant_ledger (tenant_id, ledger_entry_id)`

**4. Redis 键规划（统一登记至 `packages/shared/src/tenant.ts` 的 `RedisKeys`，已彻底移除跨进程 `slot_lock`）**

| 键模式 | TTL | 存储内容与用途 |
|---|---|---|
| `ls:{tenantId}:desktop:pair:{code}` | 300s | 配对会话 JSON（`tenantId, storeId, createdByUserId, status, claimFingerprint?, claimedMeta?`） |
| `ls:sys:desktop:pair_lookup:{code}` | 300s | 6 位码到 `tenantId` 的一次性反查索引（消费/确认/作废后与上键同步删除） |
| `ls:sys:desktop:pair_fail:{ip}` | 900s | IP 维度的配对码失败计数（≥ 5 次锁定 15 分钟） |
| `ls:sys:desktop:pair_code_fail:{code}` | 300s | 单码全局失败计数（错 5 次立即删除配对码并作废，防分布式 IP 爆破单码） |
| `ls:sys:desktop:pair_ticket:{ticket}` | 60s | 临时领取桶（confirm 后写 `{ deviceId, rawSecret, tenantName, storeName }`，`POST /pair/poll` 经 `GETDEL` 原子单次消费） |
| `ls:{tenantId}:desktop:online:{deviceId}` | 65s | 设备在线态与实例路由 JSON（`instanceId, connectionSeq, connectedAt, lastHeartbeatAt, paused, appVersion`；续期与删键均用 Lua 校验 `connectionSeq`） |
| `ls:{tenantId}:desktop:revoked:{deviceId}` | 120s | 解绑短期撤销黑名单键（> 65s 心跳窗），WSS 握手复验与心跳周期检测命中即自毁连接 `close(4001)` |
| `ls:sys:desktop:inst:{instanceId}` | Pub/Sub | API 实例级下行控制频道（`DISPATCH` / `QUERY` / `CANCEL` / `KICK` / `SLOT_SYNC`） |
| `ls:sys:desktop:rpc_reply:{callerInstanceId}` | Pub/Sub | 进程级单一常驻 RPC 回执频道（启动时订阅一次，按 `reqId` 路由至内存 `Map<reqId, PendingRpc>`） |

#### 2.1.2 数据流设计

**流 1：跨实例 WSS 派发、人工接管与两阶段超时隔离（含 962 协同）**

```mermaid
sequenceDiagram
  autonumber
  participant W as agent-worker (open_desktop)
  participant PG as PostgreSQL (唯一部分索引)
  participant R as Redis (路由/常驻 PubSub)
  participant A as api 实例 A (持有 WSS)
  participant D as desktop-agent (本机)
  participant C as 腾讯云 COS (993)
  participant J as job-worker (守护清扫)

  W->>PG: 1. TenantTx: 复核门店/设备/权限 + 写入/CAS status=DISPATCHING (命中 uq_desktop_executions_active_slot -> DESKTOP_SLOT_BUSY)
  W->>R: 2. 查 online:{deviceId} -> Publish inst:{instanceId} (DISPATCH, reqId, replyChannel=rpc_reply:{callerInstId})
  R->>A: 3. 转发至持有 Socket 的 API 实例
  A->>D: 4. WSS 发送 hands.dispatch (executionId, idempotencyKey)
  D-->>A: 5. WSS 回传 hands.ack (accepted=true)
  A->>PG: 6. TenantTx: CAS DISPATCHING->RUNNING, acked_at=now, running_deadline_at=now+15m
  A-->>R: 7. Publish rpc_reply:{callerInstId} (reqId, ack)
  R-->>W: 8. 返回 AsyncHandsDispatchMarker (timeoutMs=15m+2m)，释放 Worker 并发槽
  opt 执行遇登录过期或滑块验证
    D->>A: 9. WSS 上报 hands.progress (NEED_HUMAN) + slot.health
    A->>PG: 10. 置 status=NEED_HUMAN, running_deadline_at=NULL, human_deadline_at=now+10m；同步延展 agent_ledger_entries.deadline_at；推 card/state_updated
    Note over D: 本机弹窗唤人手动处理，严禁破解
    D->>A: 11. 运营点「继续」后复检通过，恢复 RUNNING 并重算 running_deadline_at=now+15m 与 Ledger deadline_at
  end
  D->>A: 12. POST /api/v1/public/desktop/evidence/presign -> PUT COS (PNG/JPEG ≤10MB)
  D->>A: 13. POST /api/v1/public/desktop/evidence/confirm (fileService.confirmUpload -> CONFIRMED)
  D->>A: 14. WSS 回传 hands.result (status=COMPLETED, evidenceRefs)
  A->>PG: 15. TenantTx: 校验 deviceId & CONFIRMED 证据 -> 落终态(自动释放唯一索引) -> signalTurn(COMPLETED) + card/state_updated
  A-->>R: 16. Publish agentSessionCommittedChannel + agentTurnWakeChannel
  alt 后台已确认任务遇到设备离线
    W->>PG: 落库 status=QUEUED_OFFLINE (行锁设备校验 ≤20 条), queued_expires_at=now+24h
    W-->>W: 返回 AsyncHandsDispatchMarker (timeoutMs=24h+15m, evidenceRefs={desktopOfflineQueued:true})
    Note over J: 24h 未上线由 desktop_offline_queue_sweeper 置 EXPIRED + signalTurn(FAILED, errorCode=DESKTOP_OFFLINE_EXPIRED_24H) + 管家播报
  else 已 ack 进入 RUNNING 后断网失联超 15m
    J->>PG: desktop_running_timeout_sweeper 同事务置 RECONCILE_REQUIRED + 调用 downgradeHandsEntryToReconcileInTx(先 Turn 后 Ledger)
    J-->>R: Publish agentSessionCommittedChannel (绝不自动重发，渲染 ManualReconcileCard)
  end
```

**流 2：设备上线自动拉取 24h 离线待领队列（严格同槽位串行）**
1. 桌面端 WSS 重连成功并完成 `slot.report` 后（以及每次 `hands.result` 使某槽位变为空闲后），触发 `dispatchNextQueuedForDevice(tenantId, deviceId)`；
2. 在 `TenantTx` 中按 `created_at ASC, id ASC` 逐槽位查询该设备下就绪（`health === 'READY'`）且未暂停槽位的最早 1 条 `QUEUED_OFFLINE` 任务；
3. 先复核门店 `ACTIVE` 与设备 `ACTIVE`（不满足则置 `CANCELLED` 并 `signalTurn(FAILED)`），再在 PG `SAVEPOINT` 内执行原子 CAS `QUEUED_OFFLINE → DISPATCHING`（由 PG `uq_desktop_executions_active_slot` 保证每槽位同时最多 1 条进入 `DISPATCHING`，仅捕获该约束名冲突跳过本槽位，绝不触发外层 `25P02`）；
4. 事务提交后向本机 Socket 发送 `hands.dispatch`：
   - 5 秒内收到 `hands.ack(accepted=true)` → CAS `DISPATCHING → RUNNING`，写 `running_deadline_at = now + 15m`，同事务调用 `agentLedgerRepository.updateWaitDeadlineIfWaiting` 清除 `evidenceRefsJson.desktopOfflineQueued` 并将 `deadline_at` 收紧为 `now + 15m + 2m`，推 `card/state_updated`；
   - 5 秒内收到 `accepted=false` 或发送前 Socket 已断 → 原子回退 `DISPATCHING → QUEUED_OFFLINE`（清 `dispatched_at`）；
   - 若已发出帧但未收到 `ack` 且 Socket 断连（无法确认端侧是否已开始执行）→ 交由 `desktop_running_timeout_sweeper` 30 秒滞留清扫转为 `RECONCILE_REQUIRED`（宁核实不双发）。

**状态机与失败恢复矩阵（L4 核对表）**

| 状态跃迁 | 前置条件 | 持久化证据 | 失败/异常后状态与恢复者 |
|---|---|---|---|
| `→ QUEUED_OFFLINE` | 仅限已确认后台（946 托管）/L2 审批通过任务；目标设备离线；门店与设备 `ACTIVE`；该设备当前 `QUEUED_OFFLINE` 数 `< 20`（锁设备行计数） | `desktop_executions` 落行 + `queued_expires_at = now + 24h`；962 `AsyncHandsDispatchMarker` 传 `timeoutMs = 24h + 15m` 及 `evidenceRefs: { desktopOfflineQueued: true }` | 满 20 条直接拒绝并推播报（不淘汰旧单）；超 24h 由 `desktop_offline_queue_sweeper` 置 `EXPIRED` + `signalTurn(FAILED, DESKTOP_OFFLINE_EXPIRED_24H)` + 管家播报（962 分支 3 见 `desktopOfflineQueued` 亦走相同 `FAILED` 路径，绝不触 `ManualReconcile`） |
| `新建 / QUEUED_OFFLINE → DISPATCHING` | 设备在线未暂停、门店/设备 `ACTIVE`、权限复核通过、槽位 `READY`、在 PG `SAVEPOINT` 内插入/CAS 满足 `uq_desktop_executions_active_slot`；若遇 `ManualReconcile → RETRY` 复用原 `executionId`，按该 `ledgerEntryId` 已有重试次数派生新 `idempotencyKey` | `status = DISPATCHING`, `dispatched_at = now` | 仅 `constraint === 'uq_desktop_executions_active_slot'` 返 `DESKTOP_SLOT_BUSY`（`SAVEPOINT` 回滚保外层事务健康）；发送前失败（`SOCKET_NOT_FOUND`）或明确 `ack(accepted=false)` 回退 `QUEUED_OFFLINE`（离线任务）或置 `FAILED`（实时任务）；超 30s 滞留 `DISPATCHING` 由清扫器转 `RECONCILE_REQUIRED` |
| `DISPATCHING → RUNNING` | 桌面端回传 `hands.ack(accepted=true)` | `status = RUNNING`, `acked_at = now`, `running_deadline_at = now + 15m`；同事务调 `updateWaitDeadlineIfWaiting` 清除 `desktopOfflineQueued` 并收紧 962 Ledger `deadline_at = now + 15m + 2m` | 断网失联超 15m 由 `desktop_running_timeout_sweeper` 置 `RECONCILE_REQUIRED` 并同事务调用 `downgradeHandsEntryToReconcileInTx`（严格先锁 Turn 再锁 Ledger，兼容 `WAITING \| CANCELLING \| PAUSED`） |
| `RUNNING ↔ NEED_HUMAN` | 桌面端检测到登录失效/滑块/短信验证 | 进 `NEED_HUMAN`：`running_deadline_at = NULL`, `human_deadline_at = now + 10m`，调 `updateWaitDeadlineIfWaiting` 延展 Ledger `deadline_at`；恢复 `RUNNING`：重算 `running_deadline_at = now + 15m` 并更新 Ledger `deadline_at` | 超 10m 或用户放弃：置 `FAILED` + `signalTurn(FAILED, DESKTOP_HUMAN_TAKEOVER_TIMEOUT)`，释放槽位 |
| `DISPATCHING / RUNNING / NEED_HUMAN → RECONCILE_REQUIRED` | 在线执行超 15m、滞留 `DISPATCHING` 超 30s、或执行中设备被管理员解绑 | `status = RECONCILE_REQUIRED` + 同事务 `downgradeHandsEntryToReconcileInTx` + 事务后 publish `agentSessionCommittedChannel` | **严禁自动重发**；商家在工作台 `ManualReconcileCard` 三选一收口（选择 `RETRY` 时按新重试序号派生 `idempotencyKey` 重新占槽）；若之后收到迟到 `hands.result`，仅追加 `result_json.lateCallback` 与迟到证据供人工参考，绝不覆写状态 |
| `QUEUED_OFFLINE → CANCELLED` | 用户点击中止、设备解绑、或上线拉取时门店冻结/成员撤权 | `status = CANCELLED`, `finished_at = now` + 同事务 `signalTurn(FAILED, errorCode)` + `card/state_updated` + 事务后发布 `turn_wake` | 明确终态收口并立刻唤醒 962 Turn，不进 `ManualReconcile`、不孤立挂起 24h |

#### 2.1.3 接口设计

严格遵守三域路由物理隔离（`01-architecture §4`）：

**1. 商家端 HTTP API（`/api/v1/merchant/desktop/*`，需 `requireMerchantAuth`）**

| 方法与路径 | 所需权限 | 关键输入 / 输出与幂等/安全约束 |
|---|---|---|
| `GET /api/v1/merchant/desktop/overview` | 登录即可（只读） | 返回套餐配额（`maxDesktopNodes` / `maxSocialAccounts`）、已用数、在线设备数、按角色门店过滤后的设备列表与槽位汇总 |
| `GET /api/v1/merchant/desktop/slots` | 登录即可（只读） | 支持按 `platform` / `purpose` / `health` / `storeId` 筛选跨设备渠道账号（「按渠道账号看」视图） |
| `POST /api/v1/merchant/desktop/pair-codes` | `desktop.bind` | 输入 `{ storeId? }`（校验门店授权）；前置校验 `maxDesktopNodes` 软上限；使用 `crypto.randomInt(100000, 1000000)` 生成 6 位码返回 `{ code, expiresAtIso }`（5m TTL） |
| `GET /api/v1/merchant/desktop/pair-codes/:code/status` | `desktop.bind` | 轮询配对态：`PENDING` / `CLAIMED`（附 `claimFingerprint` 与桌面端上报的 `deviceName, platform, osVersion`） / `CONFIRMED` / `EXPIRED` |
| `POST /api/v1/merchant/desktop/pair-codes/:code/confirm` | `desktop.bind` | 输入 `{ claimFingerprint, deviceName?, storeId? }`；校验 `claimFingerprint` 一致；事务内 `FOR UPDATE` 锁租户行复核 `maxDesktopNodes` 软上限、落库 `desktop_devices`（含 `token_hash`）、写入一次性 `pair_ticket` |
| `PATCH /api/v1/merchant/desktop/devices/:deviceId` | `desktop.bind` | 修改 `deviceName` / `storeId`（强制校验操作人对**原门店与目标门店**均具备授权） |
| `POST /api/v1/merchant/desktop/devices/:deviceId/unbind` | `desktop.bind` | 强踢解绑：事务内置 `REVOKED`、作废 `QUEUED_OFFLINE`、将 `DISPATCHING/RUNNING/NEED_HUMAN` 标 `RECONCILE_REQUIRED` 并同事务调用 962 核实降级原语；提交后写 120s 撤销黑名单键 + 删在线键 + Pub/Sub `KICK` |
| `PATCH /api/v1/merchant/desktop/slots/:slotId` | `desktop.bind` | 远程调整槽位 `storeId` / `purpose`（强制源/目标门店双向鉴权、`metadata_version + 1`），若设备在线经 WSS `slot.sync` 实时下发 |
| `POST /api/v1/merchant/desktop/executions/:executionId/cancel` | `desktop.operate` | 对应 A2UI `DIRECT_API` 白名单键 `desktop.cancel_execution`；校验门店权限后调用 `DesktopHandsGatewayPort.sendCancel`；若命中 `QUEUED_OFFLINE` 取消，同事务补齐 `signalTurn(FAILED, 'USER_CANCELLED')` + `card/state_updated` 并于事务后发布 `turn_wake` |

**2. 桌面端设备免登录协议入口（`/api/v1/public/desktop/*` + `/ws/v1/desktop`）**

| 入口 | 鉴权方式 | 用途与安全约束 |
|---|---|---|
| `POST /api/v1/public/desktop/pair/claim` | 6 位配对码 + 双重限流（IP 错 5 次锁 15m；单码全局错 5 次立即作废） | Redis Lua 原子 CAS `PENDING → CLAIMED`，生成 `claimTicket` 与 `claimFingerprint` 返回桌面端 |
| `POST /api/v1/public/desktop/pair/poll` | Body `{ claimTicket }`（严禁放 Query 防日志泄露） | 管理员确认后经 Redis `GETDEL` 原子单次返回 `{ deviceId, deviceSecret, tenantName, storeName }`，随后服务端零明文残留 |
| `GET /api/v1/public/desktop/bootstrap` | Header `Authorization: Device <deviceId>:<secret>` | 设备启动/重连拉取本租户授权门店清单、槽位配额余额及当前设备云端槽位列表（含 `metadataVersion`） |
| `POST / PATCH / DELETE /api/v1/public/desktop/slots` | Header `Authorization: Device <deviceId>:<secret>` | 端侧增删改槽位元信息；新建时在 `TenantTx` 锁租户行校验 `maxSocialAccounts` 软上限（超限返回 422 `QUOTA_EXCEEDED`）；更新校验 `storeId` 归属当前租户与 `metadataVersion`（低版本返回 409 并附最新云端快照） |
| `POST /api/v1/public/desktop/evidence/presign` | Header `Authorization: Device <deviceId>:<secret>` | 校验 `execution.deviceId === authedDevice.id` 且同租户；通过 `993` `FileScenePolicyRegistry` (`desktop/desktop_evidence`，`uploadMode: 'DEVICE_PRESIGN'`) 专用设备预签方法返回 10MB 限制的 COS 预签名 PUT URL 与 `fileId`（商家通用 `/api/v1/merchant/files/presign` 仅放行 `CLIENT_PRESIGN`；`uploadedBy = execution.createdByUserId ?? device.boundByUserId`） |
| `POST /api/v1/public/desktop/evidence/confirm` | Header `Authorization: Device <deviceId>:<secret>` | 校验 `execution.deviceId === authedDevice.id` 且 `fileId` 归属本租户；调用 `fileService.confirmUpload` 完成 COS `headObject` 核验并置 `CONFIRMED` |
| `WSS /ws/v1/desktop` | Header `Authorization: Device <deviceId>:<secret>` | 加密长连接信令：握手写 `online:{deviceId}`（含 `connectionSeq`）后立即复验 DB `ACTIVE`；上行 `heartbeat` / `slot.report` / `device.pause_changed` / `hands.ack` / `hands.progress` / `hands.result` / `hands.query_reply` / `hands.cancel_reply`；下行 `hands.dispatch` / `hands.query` / `hands.cancel` / `slot.sync` / `device.revoked`。所有上行帧强制校验 `device_id === authedDevice.id`、`storeId` 归属本租户、`evidenceFileIds` 归属本次 `executionId` 且已 `CONFIRMED` |

**3. 复用与扩展 WSS 消息契约（`packages/shared/src/agent-durable.ts`）**

在既有 `HandsWsMessagePayloads`（`hands.dispatch` / `ack` / `result` / `query` / `cancel`）基础上增量补充 4 个设备治理消息类型（向后兼容）：
- `hands.progress`：`{ executionId, stage: 'RUNNING' | 'NEED_HUMAN', stepLabel, humanReason?, slotId? }`
- `slot.report`：`{ slots: DesktopSlotReportItem[] }`（仅脱敏元信息、健康态与 `metadataVersion`，零凭据）
- `slot.sync`：`{ slotId, storeId, purpose, metadataVersion }`
- `device.revoked`：`{ deviceId, reason: 'UNBOUND_BY_ADMIN' }`

同时在 `packages/shared/src/agent-durable.ts` 扩展 `CardStateEventKind` 新增 `'desktop_execution'`，并在 `CardStateEventPayload` 新增类型化增量补丁 `desktopPatch?: DesktopExecutionCardPatch`（承载 `lifecycle`、`executionId`、`stepLabel`、`summary`、`evidenceFileId`、`externalUrl`、`errorMessage`），同步接入 `apps/api/src/modules/agent/agent-hitl.service.ts` 投影与 `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts` 归约。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值 / 缺失行为 | 生效时机 |
|---|---|---|---|
| `DESKTOP_WSS_HEARTBEAT_TTL_SEC` | `apps/api` Redis 设备在线态 TTL（`env` 配置） | `65` 秒（对应 30s 心跳 × 2 周期缓冲） | 服务启动 |
| `DESKTOP_OFFLINE_QUEUE_TTL_HOURS` | `apps/api` / `apps/agent-worker` 离线待领队列上限 | `24` 小时 | 服务启动 |
| `DESKTOP_OFFLINE_QUEUE_MAX_PER_DEVICE` | 单设备离线待领队列条数上限 | `20` 条 | 服务启动 |
| `DESKTOP_RUNNING_TIMEOUT_MS` | 在线已 `ack` 任务默认执行超时 | `900000`（15 分钟） | 服务启动 |
| `DESKTOP_HUMAN_TAKEOVER_TIMEOUT_MS` | 本地人工接管默认超时 | `600000`（10 分钟） | 服务启动 |
| `DESKTOP_CLOUD_API_BASE_URL` / `DESKTOP_CLOUD_WSS_URL` | `apps/desktop-agent` 连接的云端地址 | 本地开发默认 `http://localhost:3001` / `ws://localhost:3001/ws/v1/desktop`；生产读取打包配置 | 桌面端启动 |

### 2.3 分模块详细设计

#### 2.3.1 设备配对、鉴权与强踢模块（`apps/api`）

- **模块路径**：`apps/api/src/modules/desktop/`（`desktop.service.ts`、`desktop-wss.gateway.ts`、`merchant-desktop.routes.ts`、`public-desktop.routes.ts`）。
- **防爆破与配对安全**：
  - `pair/claim` 先查 IP 失败计数 `ls:sys:desktop:pair_fail:{ip}` ≥ 5（429）与单码失败计数 `ls:sys:desktop:pair_code_fail:{code}` ≥ 5（立即作废该码）；
  - 配对码用 `crypto.randomInt(100000, 1000000)` 生成（覆盖 `100000..999999`）；
  - `pair/claim` 用 Redis Lua 原子 CAS `PENDING → CLAIMED` 写入 `claimFingerprint`；
  - `pair/confirm` 校验 `claimFingerprint` 并在 `TenantTx` 中 `FOR UPDATE` 锁租户行复核 `maxDesktopNodes` 软上限；生成 32 字节随机密钥 `rawSecret`，库内仅写 `sha256(rawSecret)`，写入 60s `pair_ticket`，由桌面端 `POST /api/v1/public/desktop/pair/poll` 经 `GETDEL` 原子单次取走。
- **握手 TOCTOU 防护、心跳节流与跨实例强踢**：
  - WSS 握手校验 `Authorization: Device <deviceId>:<secret>`（常量时间哈希比对）且 DB `status === 'ACTIVE'` → 写入 `online:{deviceId}`（含递增/UUID `connectionSeq`）→ **立刻复验一次 DB `status === 'ACTIVE'`**，若已被解绑则用 Lua 按 `connectionSeq` 删键并 `close(4001)`；
  - 30s 心跳仅经单条原子 Redis Lua 执行：先查 `EXISTS KEYS[2]`（`revoked:{deviceId}`，命中立即返回撤销态并自毁 `close(4001)`），再校验 `connectionSeq` 一致后 `EXPIRE` 续期 `online:{deviceId}`；PG `last_seen_at` 仅在连接建立、状态变更或距上次落库 ≥ 5 分钟时节流回写；
  - `close` 事件清理 `online:{deviceId}` 同样经 Lua 校验 `connectionSeq` 一致后才 `DEL`，避免闪断切实例 B 时实例 A 的迟到 `close` 误删新路由；
  - `unbindDevice` 在 `withTenantTransaction` 中完成设备置 `REVOKED`、作废 `QUEUED_OFFLINE`（同步 `signalTurn(FAILED, DEVICE_UNBOUND)`）、将 `DISPATCHING/RUNNING/NEED_HUMAN` 标 `RECONCILE_REQUIRED` 并同事务调用 `downgradeHandsEntryToReconcileInTx`；事务提交后写 120s `revoked:{deviceId}`、删除 `online:{deviceId}`、向原 `instanceId` 发布 `KICK` 并发布 `agentSessionCommittedChannel` / `agentTurnWakeChannel`。
- **配额校验与存量兼容（FR-12）**：
  - `packages/billing/src/domain/plans.ts` 更新 `PLAN_CATALOG`：`TRIAL (1/3)`、`LITE (3/15)`、`PRO (15/60)`、`ENTERPRISE (50/300)`；T2 迁移脚本同步幂等更新 `catalog_skus` 默认配额模板（不动已签约租户 `entitlements_snapshot`）；
  - 绑定设备与端侧新建槽位统一调 `resolveTenantQuota(tenant.entitlementsSnapshot)`，仅软拦截超额新增。

#### 2.3.2 跨实例 `DesktopHandsGatewayPort`、三端在线态与守护清扫（`packages/agent-runtime` + `packages/core-domains` + `apps/job-worker`）

- **跨实例网关（`packages/agent-runtime/src/adapters/redis-desktop-hands.gateway.ts`）**：实现 `DesktopHandsGatewayPort`（单向依赖零循环，Redis 类型直引 `import type { Redis } from 'ioredis'`），每进程启动时订阅单一常驻回执频道 `ls:sys:desktop:rpc_reply:{callerInstanceId}` + 内存 `Map<reqId, PendingRpc>` 分发（零动态 `SUBSCRIBE`，回执载荷 `{ reqId, payload?, errorCode?, errorMessage? }` 原样透传 `errorCode` 含 `SOCKET_NOT_FOUND`）。同步修复 `packages/agent-runtime/src/adapters/desktop-hands.adapter.ts` 透传 `ack.errorCode`（不覆写为 `AGENT_TOOL_CIRCUIT_OPEN`）。`sendDispatch` 步骤：
  1. 在 `TenantTx` 中复核目标门店 `ACTIVE`、设备 `ACTIVE` 且未暂停、操作人具备 `desktop.operate`（发布类含 `content.publish`）及授权门店、槽位 `READY`；
  2. 在 PG `SAVEPOINT` 内插入/CAS `desktop_executions.status = 'DISPATCHING'`（先按 `(tenantId, idempotencyKey)` 查重：若已 `COMPLETED` 幂等返回；若遇 `ManualReconcile → RETRY` 旧行为 `RECONCILE_REQUIRED`，按重试序号派生新 `idempotencyKey`；仅当 `err.constraint === 'uq_desktop_executions_active_slot'` 返回 `DESKTOP_SLOT_BUSY`，杜绝 `25P02`）；
  3. 读 `online:{deviceId}` 获取 `instanceId`，向 `inst:{instanceId}` 发布 `DISPATCH` 并等待 `callerInstanceId` 常驻频道 5s 回执；
  4. 收到 `ack.accepted === true` 后在 `TenantTx` 中 CAS `DISPATCHING → RUNNING` 并写 `running_deadline_at = now + 15m`；若明确 `accepted === false` 或 `err.code === 'SOCKET_NOT_FOUND'`（未发出帧）则释放 `DISPATCHING` 状态。
- **`sendQuery` / `sendCancel` 完整路径**：先按 `(ctx.tenantId, ledgerEntryId = payload.executionId)` 查 `desktop_executions`（取最新一条，兼容 `RETRY`）：
  - `sendQuery`：已终态直返；在途用 `row.deviceId` 查 `online:{deviceId}` 转发 `QUERY`；
  - `sendCancel`：已 `COMPLETED` 返回 `ALREADY_COMPLETED`；`RECONCILE_REQUIRED` 直接返回 `UNREACHABLE`（严禁误发 `CANCEL`）；`QUEUED_OFFLINE` 事务内 CAS `CANCELLED` + 同事务 `signalTurn(FAILED, 'USER_CANCELLED')` + `card/state_updated` + 事务后发布 `turn_wake` 后返回 `CANCELLED`；在途用 `row.deviceId` 转发 `CANCEL`（离线返 `UNREACHABLE`）。
- **真实在线态端口（`packages/core-domains/src/agent-ops/desktop-status.adapter.ts`）**：实现 `DesktopStatusQueryPort` 并由 `@lingshu/core-domains/agent-ops` 导出，查 PG `ACTIVE` 设备 + Redis `MGET` 批量查在线态，**同步替换 `apps/api/src/app.ts:1346`、`apps/agent-worker/src/worker-app.ts:412`、`apps/job-worker/src/worker-app.ts:502` 三处 `createNotConnectedDesktopStatusPort()`**。
- **守护清扫与 962 协同（`apps/job-worker` + `packages/agent-runtime`）**：
  - 将 `downgradeHandsEntryToReconcileInTx` 抽离至 `packages/agent-runtime/src/core/reconcile-downgrade.ts`：**仅接收 `ledgerEntryId`（调用方严禁预先锁 Ledger），内部严格遵守「先 `agentTurnRepository.findByIdForUpdate` → 再 `agentLedgerRepository.findByIdForUpdate`」固定锁序（防 `40P01` 死锁），并放行 `turn.status` 为 `WAITING | CANCELLING | PAUSED`（统一置 `WAITING` 并清 `pausedAt`）**；
  - 改造 `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts` 分支 3：若 `entry.evidenceRefsJson?.desktopOfflineQueued === true`（离线清扫积压兜底），走 `signalTurn(FAILED, DESKTOP_OFFLINE_EXPIRED_24H)` 而不误触核实；其余 `recoveryPolicy` 为 `VERIFY_BEFORE_RETRY` / `MANUAL_RECONCILE` 的 `ASYNC_TOOL_HANDS` 超时统一调用 `downgradeHandsEntryToReconcileInTx`；
  - 在 `MAINTENANCE_JOB_DEFINITIONS` 注册 `desktop_offline_queue_sweeper`（每 5 分钟，按 `tenantId` 分组批处理、`ORDER BY queued_expires_at ASC, id ASC`、单轮最多 5 批 × 100 条；置 `EXPIRED` + `signalTurn(FAILED, DESKTOP_OFFLINE_EXPIRED_24H)` + `turn_wake` + 管家播报）与 `desktop_running_timeout_sweeper`（每 1 分钟，同样按租户分组稳定分页上限批处理：处理 `NEED_HUMAN` 超 10m → `FAILED` + `signalTurn(FAILED)`；处理 `RUNNING` 超 15m 及滞留 `DISPATCHING` 超 30s → `RECONCILE_REQUIRED` + 同事务 `downgradeHandsEntryToReconcileInTx` + `agentSessionCommittedChannel`）。

#### 2.3.3 AI 总管家 `open_desktop` 能力包与 980 合规前置（`apps/agent-worker`）

- **能力包拆分与完整契约（消除启动崩溃与类型错配）**：
  - `desktop_list_slots`（`executionMode: 'SYNC'`, `isReadOnly: true`, `requiredPermission: 'desktop.operate'`）挂入既有 `sys_overview`（`sync` 包），通过单工具 `requiredPermission` 实现 `store_operator` 自动剪枝；
  - `open_desktop`（`apps/agent-worker/src/system-packs/open-desktop.pack.ts`）保持纯净 `executionMode: 'async_hands'` 包，完整声明 `displayName` / `description` / `preload: false` / `requiredPermissions: ['workspace.chat', 'desktop.operate']` / `minPlanCode: 'TRIAL'` / `usageGuide`，注册至 `SYSTEM_CAPABILITY_PACK_CODES` 与 `assembleWorkerSystemPacks`；
  - 导出 `createOpenDesktopCardBuilders` 注册 `desktop_zhihu_article` 的自定义 `HitlCustomCardBuilder`（输出 `desktop_execution` 确认卡），并在 `apps/api/src/modules/agent/agent-hitl.service.ts` 将 `approval.actionType === 'desktop.zhihu_article'` 映射为 `cardKind: 'desktop_execution'`（附带 `desktopPatch`）。
- **工具治理注册与 `isHeadless` 透传（`packages/agent-runtime`）**：
  - 在 `packages/agent-runtime/src/core/types.ts` `ToolExecuteContext` 新增 `readonly isHeadless?: boolean`，并由 `tool-plane.ts:323` 透传 `params.isHeadless`，供工具无侵入区分实时工作台与 946 无人值守主动巡检；
  - 在 `registerSystemPackGovernanceSpecs` 注册 `desktop_zhihu_article` 的 `complianceChannel: 'GENERAL'`、`extractComplianceText`（拼接标题与正文）、`editableFieldDefs`、`hitlLevel: 'L2_INLINE_CONFIRM'`、`isWriteExternal: true`，确保商家在 L2 审批卡行内改稿（`APPROVED_WITH_EDITS`）时强制触发二次 980 合规复检。
- **`open_desktop` 工具清单**：
  1. `desktop_web_probe`（`ASYNC_HANDS`，`isReadOnly: true`，`hitlLevel: 'L1_AUTO'`，`isWriteExternal: false`，`recoveryPolicy: 'SAFE_RETRY'`，`meterKey: null` 0 扣分）：
     - 因显式声明 `isReadOnly: true`，946 无人值守主动任务通过 `isAllowedInUnattendedReadOnlyMode` 放行；
     - 工作台实时 Turn（`!execCtx?.isHeadless`）：前置校验设备在线与槽位就绪，离线直接抛 `AppError.desktopOffline(...)` 原位渲染恢复态，不入队；
     - 946 后台托管 Turn（`Boolean(execCtx?.isHeadless)`）：若设备离线则写入 `QUEUED_OFFLINE`（24h 上限）并返回 `AsyncHandsDispatchMarker`（`timeoutMs: 24h + 15m`，`evidenceRefs: { desktopOfflineQueued: true }`）。
  2. `desktop_zhihu_article`（`ASYNC_HANDS`，`hitlLevel: 'L2_INLINE_CONFIRM'`，`actionType: 'desktop.zhihu_article'`，`isWriteExternal: true`，`recoveryPolicy: 'VERIFY_BEFORE_RETRY'`，`meterKey: null` 0 扣分，含 `verifyHandler`）：
     - `beforeHitlGuard` 先调 `assertPermission(ctx, 'content.publish')`，再调 `980` `complianceGuard.checkFields(ctx, { channel: 'GENERAL', scene: args.mode === 'PUBLISH' ? 'public_publish' : 'internal_draft', fields: { title: args.title, body: args.bodyMarkdown } })`（命中 `decision === 'BLOCK'` 抛 `AppError.complianceBlocked(...)`，不弹确认卡），再核验目标门店 `ACTIVE` 与知乎槽位权限；
     - 通过后经 `createOpenDesktopCardBuilders` 下发 `desktop_execution`（`AWAITING_CONFIRM`，含合规绿标、目标电脑/槽位/门店名、`DRAFT`/`PUBLISH` 模式、0 积分）；
     - 审批确认后在 `execute` 内再次复核门店/设备/权限（防审批等待期内撤权或冻店）：以 `execCtx.approvedHitlContext?.approvalId` 回填 `cardStateUpdate`（无审批直通路径返回 `a2uiCard`）；在线实时派发（`timeoutMs: 15m + 2m`），离线入 `QUEUED_OFFLINE`（`timeoutMs: 24h + 15m`，`evidenceRefs: { desktopOfflineQueued: true }`）并原位更新卡片为「已入待领队列」。

#### 2.3.4 Electron 桌面执行端与 Driver 引擎（`apps/desktop-agent`）

- **依赖隔离**：`electron` 与 `playwright-core` 严格声明在 `apps/desktop-agent/package.json`（不进入根或服务端包），服务端 Docker/CI 零额外拉取体积。
- **目录结构与关键安全/可行性边界**：
  - `src/main/`：
    - Electron 主进程入口、`Tray` + 固定 `400×580` 窗口管理；
    - 本地凭证存储：启动校验 `safeStorage.isEncryptionAvailable()`，生产态不可用时引导系统钥匙串授权并拒绝明文落盘（非生产态仅在显式 `LINGSHU_DESKTOP_ALLOW_DEV_PLAINTEXT=1` 时允许调试兜底）；
    - WSS 客户端（指数退避重连 + 30s 心跳 + 重连 `bootstrap` & `slot.report` 同步）；
    - 单槽位本地串行队列 + `AbortController` 急停联动（`signal.addEventListener('abort', () => void page.close().catch(() => {}))` 确保点击急停或云端取消时秒级中断）；
    - Playwright 槽位上下文管理器：按 `channel: 'chrome'` → `channel: 'msedge'` → 开发态本地 Chromium（`pnpm --filter @lingshu/desktop-agent exec playwright-core install chromium`）定位浏览器，独立 `userDataDir` 位于 `app.getPath('userData')/slots/<slotId>/`，基础指纹隔离。
  - `src/drivers/`：标准化 `DesktopActionDriver` 接口与 `DesktopDriverRegistry`（支持 `scope: 'BROWSER_SLOT' | 'DEVICE_LOCAL'`）：
    - `web-probe.driver.ts`（`web.probe`）：打开目标 URL → 等待主文档稳定 → 提取标题与结构化正文摘要（限 4000 字）→ 全页截图（经可注入 `ScreenshotCompressor` 抽象，生产态默认 PNG 超 10MB 走 Electron `nativeImage.createFromBuffer(buf).toJPEG(85 → 70)` + `resize({ width })` 阶梯压缩至 ≤ 10MB，无 Display 的 Linux CI 注入纯函数替身单测）→ `presign` + PUT COS + `confirm` → 清理临时文件。
    - `zhihu-article.driver.ts`（`zhihu.article`）：打开知乎专栏写作页 → 检测登录失效或滑块/验证码（命中即触发 `ctx.requestHumanTakeover()` 弹出窗口并挂起等待人工点击「继续」，严禁任何破解）→ 拟人节奏填入标题、正文与 COS 下载的插图（`finally` 删除本地临时素材）→ `DRAFT` 等待自动保存 / `PUBLISH` 提交发布 → 提取 URL + PNG/JPEG 截图直传并 `confirm`。
  - `src/preload/`：`contextBridge` 暴露最小安全 IPC API（`nodeIntegration: false`, `contextIsolation: true`）。
  - `src/renderer/`：React 19 + Vite，引入 `@lingshu/ui` 与 `tokens.css`（零紫色、零原生表单控件，纳入 `pnpm check:constraints` UI 扫描范围），严格按 `UI-02` 实现。

#### 2.3.5 商家端页面与 A2UI 单卡（`apps/web-merchant` + `packages/ui`）

- **`/settings/desktop`（`SettingsDesktopPage.tsx` & `SettingsDesktopDialogs.tsx` & `DesktopFleetHero`）**：
  - 放宽 `MERCHANT_DEEP_LINK_REGISTRY.settings_desktop` 为登录只读可见（`requiredPermissions: []`，写操作由 `desktop.bind` 门控），对齐 BR-09 `store_operator` 只读查看要求；
  - 扩展 `packages/ui` `DesktopFleetHero` 支持同时展示设备配额与槽位配额（同步更新画廊展示）；
  - 彻底删除 `INITIAL_NODES` 与 `MAX_DEVICE_QUOTA = 4` 硬编码，接入 `/api/v1/merchant/desktop/*` 真实 API；
  - 顶部工具栏新增「按电脑看 / 按渠道账号看」双视图切换（单店隐藏门店列与门店筛选）；在线与离线设备弹窗底部均提供 `AlertDialog` 二次确认「解绑设备」（无 `desktop.bind` 时隐藏写操作）。
- **工作台单卡 `desktop_execution`（`packages/ui/src/ai/desktop-execution-card.tsx`）**：
  - `DesktopExecutionCardPropsSchema` 强制 `.strict()`，`executionId` 为 `.optional()`（审批前允许缺省），`evidenceFileId` 复用 `FileIdSchema`，`externalUrl` 经 `isSafeExternalHttpUrl` refine 校验，`resolvedState` 复用 `HitlApprovalResolvedStateSchema.optional()` 兼容历史回放，补全 `canDecide` / `cannotDecideReason` / `errorMessage`；
  - 缩略图与大图 URL 解析严格复用 `adapter.resolveMediaUrl(evidenceFileId)`（组件内零直接 `fetch`，满足门禁 U8）；
  - 底部操作栏严格收口在 5 类 `LiquidActionKind`：`HITL_DECISION`、`DIRECT_API`（`desktop.cancel_execution`）、`INSPECT_NAV`（`modalKind: 'image'` & `/settings/desktop`）、`AGENT_CONTINUE`（离线重检）；知乎链接在正文区经 `isSafeExternalHttpUrl` 渲染为只读安全链接；
  - 同步登记到 `apps/web-admin/src/gallery/registry.ts`（通过门禁 U5/U7/U8）。

### 2.4 供评审的代码设计（for review check）

完整供评审代码骨架已同步修订至同目录代码附录 **[CODE_DESIGN.md](./CODE_DESIGN.md)**，评审索引如下：

| 审查模块 | 关键不变量与审查重点 | 附录位置 |
|---|---|---|
| **DB Schema 与多租户仓储** | 3 张表、零物理外键、PG 唯一部分索引 `uq_desktop_executions_active_slot`、真实 `createTenantScope` API、`revokeDeviceAndCleanup` 含 `DISPATCHING` 与 962 核实降级 | [CODE_DESIGN §1](./CODE_DESIGN.md#1-数据库-schema-与多租户仓储契约) |
| **跨实例 WSS 路由与 `DesktopHandsGatewayPort`** | 下沉至 `packages/agent-runtime`、常驻回执频道 + `Map<reqId>`、握手后复验 DB + Lua `connectionSeq`、完整 `sendDispatch`/`sendQuery`/`sendCancel` | [CODE_DESIGN §2](./CODE_DESIGN.md#2-跨实例-wss-路由与-desktophandsgatewayport) |
| **两阶段超时与 962 协同清扫** | `downgradeHandsEntryToReconcileInTx` 复用、`agent_wait_deadline_sweep` 防误判 `FAILED`、24h 离线过期 `signalTurn(FAILED)` + `turn_wake`、按租户分组稳定分页上限 | [CODE_DESIGN §3](./CODE_DESIGN.md#3-两阶段超时守护任务与-962-核实降级) |
| **`open_desktop` 能力包与 980 合规** | 纯净 `async_hands` 包（`desktop_list_slots` 归 `sys_overview`）、`assertPermission(ctx, ...)`、`checkFields` 真实签名、`AgentToolGovernanceRegistry` 注册、`verifyHandler` | [CODE_DESIGN §4](./CODE_DESIGN.md#4-open_desktop-能力包与-980-合规前置) |
| **`DesktopActionDriver` 规范** | PNG → JPEG 阶梯降质（零 `toWebP`）、`presign` + `confirmUpload` 闭环、`AbortSignal` 关页急停、人工接管挂起续跑 | [CODE_DESIGN §5](./CODE_DESIGN.md#5-desktopactiondriver-插件规范与-zhihuarticle-骨架) |
| **A2UI 单卡与 SSE 增量归约** | `.strict()` Schema、`FileIdSchema`、`isSafeExternalHttpUrl`、`adapter.resolveMediaUrl`、`desktop_execution` `CardStateEventKind` | [CODE_DESIGN §6](./CODE_DESIGN.md#6-a2ui-单卡契约与五类动作边界) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：闪断切实例 B 时实例 A 迟到 `close` 误删新路由** | 在线设备被误判离线导致派发失败 | 1）`online:{deviceId}` 写入 `connectionSeq`，续期与断连清理均经 Redis Lua 校验 `connectionSeq` 一致后执行；2）旧实例收到 `DISPATCH` 本地无 Socket 立即回传 `SOCKET_NOT_FOUND` 快速失败 | 双实例闪断切路由集成测试（AC-03） |
| **R2：单槽位并发派发、长人工接管失锁或进程崩溃锁残留** | 同槽位双任务撞车或永久锁死 | 彻底废弃跨进程 Redis 锁，由 PG 唯一部分索引 `uq_desktop_executions_active_slot` 强一致保证单槽位串行；任意进程推进终态/`RECONCILE_REQUIRED` 原子释放；30s 滞留 `DISPATCHING` 由清扫器收口 | 并发派发 + `NEED_HUMAN` 10m 模拟集成测试（AC-03） |
| **R3：962 `agent_wait_deadline_sweep` 与 935 两阶段超时竞态** | 离线待领被 15m 误杀、队列积压误触核实，或在线失联被 LLM 自动重发造成双发 | 离线入队传 `timeoutMs: 24h + 15m` 并打 `evidenceRefs.desktopOfflineQueued = true`（上线 `ack` 清除并收紧为 `15m + 2m`），`NEED_HUMAN` 调 `updateWaitDeadlineIfWaiting` 同步延展 Ledger `deadline_at`；改造 962 分支 3 对离线标记走 `signalTurn(FAILED, DESKTOP_OFFLINE_EXPIRED_24H)`，其余 `VERIFY_BEFORE_RETRY` 超时走 `downgradeHandsEntryToReconcileInTx` | 两阶段超时与 962 联调集成测试（AC-04） |
| **R4：解绑瞬间与 WSS 握手竞态产生僵尸连接** | 已解绑电脑继续在线接单 | 握手写 `online` 键后立即复验 DB `ACTIVE`；解绑写 120s `revoked:{deviceId}` 黑名单键，心跳检测命中自毁 `close(4001)` | 并发解绑与握手竞态集成测试（AC-02） |
| **R5：超长网页截图超过 10MB 或未 `confirmUpload`** | 存证上传失败或工作台 409 打不开截图 | 桌面端默认 PNG，超 10MB 用 `nativeImage.toJPEG(85 → 70)` + `resize` 压缩至 ≤ 10MB；上传后强制调 `POST /evidence/confirm` 置 `CONFIRMED` | 超长页截图与工作台预览 E2E 测试（NFR-05, AC-05） |
| **R6：知乎前端 DOM 改版导致选择器失效** | `zhihu.article` 写入失败 | 优先语义化角色/placeholder/aria 定位器并留存失败截图；定位失败快速回传 `DRIVER_SELECTOR_CHANGED`，绝不盲目重试 | macOS 真机 E2E 验收（AC-05） |

---

## 4. 兼容性考量

| 端与版本 / 协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **存量租户套餐配额（FR-12）** | 完全兼容。`resolveTenantQuota` 优先读取 `tenants.entitlements_snapshot` 与 `planQuotaOverride`；T2 仅幂等更新 `catalog_skus` 默认配额模板，不动已签约租户快照 | 无 breaking change；新购/续费/升级按新梯度生效 | 随 `packages/billing` 与 T2 迁移脚本同步发布 |
| **既有 `HandsWsMessagePayloads` 与 `CardStateEventKind`（962）** | 向后兼容。既有消息键与卡片类型不变，仅增量新增 4 个治理消息类型与 `'desktop_execution'` | 无 breaking change | `packages/shared` 先编译，再启 `api` / `worker` / `desktop-agent` |
| **三端 `DesktopStatusQueryPort`（946）** | 接口签名零变更，仅替换工厂实现为真实 Redis+PG 适配器 | 无 breaking change | `api` / `agent-worker` / `job-worker` 同步发布 |

---

## 5. 任务分解

| 任务 | 关联模块 / 决策 | 变更文件（新增 / 修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、ID、错误码、深链权限与套餐配额** | `packages/shared`、`packages/billing`（FR-12, D6, R2-P0-1/2, R2-P1-5） | 修改 `packages/shared/src/ids.ts`、`tenant.ts`、`errors.ts`（补齐 `DESKTOP_RPC_FAILED` / `DESKTOP_RPC_TIMEOUT` / `SOCKET_NOT_FOUND`）、`agent-durable.ts`（含 `desktop_execution` `CardStateEventKind` 与 `desktopPatch`）、`a2ui-actions.ts`、`a2ui-catalog.ts`（`.strict()` + `FileIdSchema` + `isSafeExternalHttpUrl` + `HitlApprovalResolvedStateSchema.optional()`）、`system-capability-pack.ts`（放宽 `settings_desktop` 只读入口 + 注册 `open_desktop`）、`jobs.ts`；修改 `packages/billing/src/domain/plans.ts`、`catalog-seed-data.ts` 及单测 | 方案复评通过 | Typecheck & 单测通过；新套餐梯度与存量快照兼容单测全绿 |
| **T2：数据库 Schema、迁移（含唯一部分索引）与多租户仓储** | `packages/db`（D1, BR-01, R2-P0-3, R2-P2-2） | 新增 `packages/db/src/schema/desktop.ts`、`packages/db/src/repositories/desktop.repo.ts`（`claimSlotForDispatch` 走 PG `SAVEPOINT` + 校验约束名 + `RETRY` 重试序号幂等键）、`packages/db/migrations/0050_desktop_agent_tables.sql`（含 `uq_desktop_executions_active_slot`、扫表部分索引与 `catalog_skus` 幂等更新）；修改 `packages/db/src/client.ts`（导出 `withSavepoint`）、`index.ts`、`repositories/agent-ledger.repo.ts`（增 `updateWaitDeadlineIfWaiting`，支持上线收紧/`NEED_HUMAN` 延展及清理 `desktopOfflineQueued`） | T1 | 真机 PG 迁移成功；`pnpm check:constraints`（T1–T4）0 违例；多租户隔离、唯一部分索引 `SAVEPOINT` 并发与 `RETRY` 重放集成测试全绿（精确清理零残留） |
| **T3：跨实例 WSS 网关、配对/槽位/存证 API 与 `RedisDesktopHandsGateway`** | `packages/agent-runtime`、`packages/core-domains`、`apps/api`（D2, D3, D5, R2-P0-4, R2-P1-1/2/4/5, R2-P2-2/3） | 新增 `packages/agent-runtime/src/core/reconcile-downgrade.ts`（仅收 `ledgerEntryId`、严格先 Turn 后 Ledger 锁序、放行 `WAITING \| CANCELLING \| PAUSED`）、`packages/agent-runtime/src/adapters/redis-desktop-hands.gateway.ts`（直引 `ioredis` `Redis`、透传 `errorCode`、`sendCancel` 拦截 `RECONCILE_REQUIRED`）；修改 `packages/agent-runtime/src/adapters/desktop-hands.adapter.ts`（透传 `ack.errorCode`）；新增 `packages/core-domains/src/agent-ops/desktop-status.adapter.ts`（经 `@lingshu/core-domains/agent-ops` 导出）；修改 `packages/core-domains/src/file/file-scene-policy.registry.ts` & `file.service.ts`（新增 `DEVICE_PRESIGN` 并拦截商家通用上传）；新增 `apps/api/src/modules/desktop/*`（含 `bootstrap` / `slots` / `evidence/presign` / `evidence/confirm` / `POST pair/poll` / 取消 `QUEUED_OFFLINE` 唤醒 962 Turn / WSS 握手复验与心跳原子 Lua）；修改 `apps/api/package.json`（锁定 `@fastify/websocket: ^11.x`）、`apps/api/src/app.ts`、`apps/api/src/modules/agent/agent-hitl.service.ts`（映射 `desktop.zhihu_article` → `desktop_execution` + `desktopPatch`） | T2 | 真机 PG + Redis + 双实例 WSS 集成测试通过（AC-01, AC-02, AC-03，含解绑 TOCTOU、闪断切实例、`DEVICE_PRESIGN` 越权拦截、`confirmUpload` 与精确 `DEL` 零残留） |
| **T4：守护清扫任务、962 核实降级改造与三端在线态替换** | `apps/job-worker`、`apps/agent-worker`（D1, BR-03, R2-P0-4, R2-P1-3） | 新增 `apps/job-worker/src/handlers/desktop-sweeper.handler.ts`；修改 `apps/job-worker/src/handlers/agent-wait-deadline-sweep.handler.ts`（识别 `desktopOfflineQueued` 走 `FAILED`、其余 `VERIFY_BEFORE_RETRY` 复用 `downgradeHandsEntryToReconcileInTx`）；修改 `apps/job-worker/src/worker-app.ts`（注册 2 个守护任务 + 替换 `proactiveDesktopPort`）；修改 `apps/agent-worker/src/worker-app.ts`（替换 `desktopStatusPort` + 装配 `createRedisDesktopHandsGateway` 与 `createOpenDesktopCardBuilders`） | T3 | 真机集成测试验证 24h 离线过期（含队列积压场景）走 `signalTurn(FAILED)` 不触 `ManualReconcile`、15m 在线超时（含 `PAUSED` Turn）与 30s `DISPATCHING` 滞留走 962 `ManualReconcile` 且无死锁（AC-04） |
| **T5：AI 总管家 `open_desktop` 能力包、`isHeadless` 透传与 `sys_overview` 只读工具** | `apps/agent-worker`、`packages/agent-runtime`（FR-11, BR-07, BR-09, R2-P0-1/2） | 修改 `packages/agent-runtime/src/core/types.ts` & `tool-plane.ts`（`ToolExecuteContext` 新增并透传 `isHeadless`）；新增 `apps/agent-worker/src/system-packs/open-desktop.pack.ts`（纯净 `async_hands` 包、补全 `SystemCapabilityPack` 必填项、`desktop_web_probe` 声明 `isReadOnly: true`、`desktop_zhihu_article` 用 `L2_INLINE_CONFIRM` + `actionType: 'desktop.zhihu_article'` + `createOpenDesktopCardBuilders`）；修改 `apps/agent-worker/src/system-packs/sys-overview.pack.ts`（挂入 `desktop_list_slots`）、`index.ts`；修改 `packages/agent-runtime/src/core/system-pack-governance.ts`（注册 `desktop_zhihu_article` 合规复检契约） | T3, T4 | 单测 + 集成测试验证 `store_operator` 剪枝、946 无人值守主动巡检放行 `desktop_web_probe` 离线入队、`980` 合规拦截与 `APPROVED_WITH_EDITS` 复检、0 扣分口径、L2 自定义确认卡原位演进 |
| **T6：A2UI 单卡、`DesktopFleetHero` 与商家端 `/settings/desktop`** | `packages/ui`、`apps/web-merchant`、`apps/web-admin`（UI-01, UI-03, FR-10, R2-P2-1） | 新增 `packages/ui/src/ai/desktop-execution-card.tsx`（复用 `adapter.resolveMediaUrl`）；修改 `packages/ui/src/ai/a2ui-business-cards.tsx`、`packages/ui/src/desktop-stage.tsx`（扩展 `DesktopFleetHero` 增槽位配额展示）、`apps/web-admin/src/gallery/registry.ts`、`apps/web-merchant/src/pages/SettingsDesktopPage.tsx`、`SettingsDesktopDialogs.tsx`、`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`（登记 `desktop.cancel_execution`）、`workbench-sse-reducer.ts`（归约 `desktopPatch` 及 `hitl_approval` 超时兜底收敛分支）；确认 `check:constraints` 扫描覆盖 `apps/desktop-agent` | T1, T3 | 双视图切换、配对/解绑、`store_operator` 只读态真机联通；`pnpm check:constraints`（U1–U5, U7, U8）0 违例 |
| **T7：Electron 桌面执行端与 2 个标杆 Driver** | `apps/desktop-agent`（FR-07~09, UI-02, D4, R2-P2-3） | 新增 `apps/desktop-agent/`（`package.json` 隔离 `electron` + `playwright-core`、`src/main/*` 含 `safeStorage` 校验与 `AbortSignal` 关页急停、`src/preload/*`、`src/renderer/*`、`src/drivers/web-probe.driver.ts`、`zhihu-article.driver.ts` 含可注入 `ScreenshotCompressor` PNG→JPEG 降质与 `confirmUpload`） | T1, T3 | Linux 无头 CI 单测 + macOS 真机跑通配对、槽位管理、`web.probe`、知乎 `DRAFT`/`PUBLISH`、人工接管与秒级急停（AC-05） |
| **T8：全链路验收、离线 UI 审计与业务测试补齐** | 全仓（AC-05, AC-06） | 执行 `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints`；按 `web-design-guidelines` 离线直读 `references/command.md` 逐行审计改动页面/组件（含 `apps/desktop-agent` 渲染层）并输出 `file:line` 报告；清理全部真机测试数据 | T5, T6, T7 | 0 P0 / 0 P1 可访问性缺陷；全量测试与真机验收通过且 PG/Redis 零残留 |

> **业务测试计划缺口回传**：本方案新增跨实例 WSS 路由、24h 离线待领队列与 Electron 真机人工接管 3 条核心异步业务链路，建议本轮复评通过后由编排者安排 `my-create-test-plan` 补齐 `AC-01 ~ AC-06` 端到端测试矩阵。
