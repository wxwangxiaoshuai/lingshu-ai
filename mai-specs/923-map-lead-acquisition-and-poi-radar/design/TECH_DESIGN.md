# 地图拓客全闭环（B2B 官方地图找客与 C 端门店 POI 竞品雷达）技术方案

> Feature：923 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-26 定稿） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@8583c7f` | 状态：待复评（已按 [design_review.md](../review/design_review.md) 修复全部 P0/P1）

[返回需求简报](../BRIEF.md) | [产品需求规格](../spec/PRD.md) | [静态交互原型](../spec/prototype/index.html) | [供评审代码设计附录](CODE_DESIGN.md) | [首轮评审报告](../review/design_review.md)

## 需求依据与验收

本方案严格对应 [PRD.md](../spec/PRD.md) 的全部需求与验收标准：

- **B2B 地图找客与扫街闭环**：FR-01~05、FR-09、FR-12、FR-13；UI-01、UI-02、UI-05；验收 AC-01~04、AC-07。
- **C 端门店 POI 体检与 3km/5km 竞品雷达**：FR-06~11；UI-03、UI-04；验收 AC-05~08。
- **商业化、合规、权限与 UI 门禁**：BR-01~08、NFR-01~03；验收 AC-07~09。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小闭环与零冗余菜单**：不新增独立「地图大屏」一级菜单，不引入高德/百度前端瓦片 JS SDK。以 AI 总管家 `sys_map` 能力包、两张 A2UI 业务卡（`map_lead_radar`、`map_poi_competitor_radar`）和居中大弹窗（`MapRoutePlannerModal` 纯 SVG 矢量拓扑路线图）为主战场，无缝融入 944 线索池、934 `GeoPoiPanel`、931 追爆内容工厂与 946 主动托管。
2. **低启动成本三段式图商隔离 + 24h 脱敏共享缓存**：所有外部地图调用收口于 `MapProviderPort`，通过环境变量热切 `AMAP` / `BAIDU_MAP` / `PAYG_LBS`（生产缺密钥 Fail-Fast，不静默降级 mock）；平台侧基于 500m 地理网格与离散半径档位在 Redis 缓存公开 POI 元数据 24 小时，严格物理隔离租户私有状态。
3. **两段式 C 端雷达与异步桌面端增强（方案 A + 方案 B）**：
   - **同步快返首版（方案 A 底座）**：C 端 POI 体检与 3km/5km 竞品雷达在 HTTP/工具同步链路中始终采用**官方地图 API（高德/百度真实 POI 核验与竞品圈选）+ `open_web` 公开口碑摘要**，立即返回可用首版卡片与快照（零阻塞、无桌面端也 100% 可用）；
   - **原生桌面端异步增强（方案 B + 单店深挖）**：在 `packages/shared` 与 `apps/desktop-agent` 新增大众点评平台账号槽位与 `poi.reviews.scan` 只读评价采集驱动（任务 T8）。若租户桌面端在线且授权、未处 15min 冷却，首版落盘后异步派发桌面端采集，回执更新快照并通过 `card/state_updated` 平滑刷新原卡片；同时，工作台按需单店深挖（B2B `map_prospect_inspect_store` 与 C 端单竞品追加深挖）复用既有 `ASYNC_HANDS` 异步链路（抖音/小红书 `content.search` + `poi.reviews.scan`，离线自动降级 `open_web`）。
4. **逾额最前置预占与零白扣**：所有检索与体检链路在任何外部图商 HTTP 请求或 LLM 调用之前，最前置校验积分余额并原子预占 `map_quota_ledgers.reserved_count`（彻底封死并发穿透）；上游图商失败或返回 0 家有效商户时在 `finally` 中原子释放预占（绝对零白扣，含 `TRIAL` 免费 2 次首探）。
5. **合规、加密防撞单与四重多租户隔离**：严禁采集非公开个人手机号与批量全扫社媒账号；944 防撞单经公开 `LeadDedupePort` 在 944 域内以租户加盐 HMAC `phoneHash` 批量查重（不扫全表、不解密密文）；所有 AI 破冰话术与竞品反杀卖点强制经 980 合规闸门；所有租户表写读经 `withTenantTransaction` + `createTenantScope` / `tenantWhere`；前端严守 V4 零紫色、零原生表单控件、工作台零 `Drawer`、A2UI 五类动作防漂移（U1–U5 + U7/U8）与 `web-design-guidelines` 离线逐行审计。
6. **既有能力复用清单**：
   - `packages/shared`：A2UI 五类动作与目录守卫（`a2ui-actions.ts`、`a2ui-catalog.ts`）、开放式线索渠道与 DTO（`lead.ts`）、系统能力包与深链白名单（`system-capability-pack.ts`）、桌面端平台与动作契约（`desktop.ts`）、946 例行任务契约（`proactive-routine.ts`）、RedisKey 命名空间（`tenant.ts`）。
   - `packages/core-domains`：944 `LeadIngestPort` / 新增 `LeadDedupePort`、980 合规闸门端口、947 经营画像/门店档案读取端口、925/924 桌面端低频只读采集与 `open_web` 降级、934 `geo_poi_audits` 仓储、946 `ProactiveRoutineService` / `ProactiveRoutineExecutor`。
   - `packages/model-runtime`：统一 LLM 结构化调用（破冰话术生成、竞品差评软肋提炼），内建计费与脱敏观测。
   - `packages/ui`：`LiquidSurfaceFrame`、`LiquidActionButton`、`Modal`、`SegmentedControl`、`StatusBadge`、`Button`、`Surface`、`Text`、`Heading`、`Divider`。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Client["前端与工作台（零瓦片 SDK / 零 Drawer）"]
        WB["工作台对话流<br/>map_lead_radar / map_poi_competitor_radar<br/>SSE card.state 回放同步"]
        MODAL["居中大弹窗 MapRoutePlannerModal<br/>纯 SVG 矢量拓扑路线 + 微信外勤清单"]
        GEO["934 /geo GeoPoiPanel<br/>官方 POI 体检 + 3km 竞品摘要"]
        CRM["944 /crm LeadCenterPage<br/>顶栏「地图拓客」视角 + mapProspectMeta"]
    end

    subgraph Runtime["Agent Worker & API & Desktop Agent"]
        PACK["sys_map 能力包<br/>map_prospect_search / inspect_store(ASYNC_HANDS) / poi_radar"]
        API["商家端 /api/v1/merchant/map/*<br/>批次详情 / 批量入944 / POI雷达刷新 / 桌面回执"]
        JOB["946 ProactiveRoutineExecutor<br/>MAP_DISTRICT_PATROL 静默巡检"]
        DESK["apps/desktop-agent<br/>dianping/douyin 槽位 + poi.reviews.scan 只读驱动"]
    end

    subgraph Domain["packages/core-domains/src/map-radar"]
        SVC1["MapLeadProspectService<br/>预占 → 缓存/图商 → LeadDedupePort清洗 → 话术 → 落盘"]
        SVC2["MapPoiRadarService<br/>同步首版(官方POI+open_web) → 异步派发桌面增强 → card/state_updated"]
        PURE["纯领域层 domain/<br/>500m网格键 / 连锁与944清洗 / 2-opt路线 / POI比对"]
        PORT["MapProviderPort + Router<br/>AMAP / BAIDU_MAP / PAYG_LBS (AbortSignal.timeout)"]
    end

    subgraph Infra["基础设施与下游域"]
        REDIS[("Redis<br/>RedisKeys.mapGridCache 24h<br/>RedisKeys.mapImportLock")]
        PG[("PostgreSQL<br/>map_quota_ledgers(含reserved_count)<br/>map_prospect_batches / map_poi_radar_snapshots<br/>geo_poi_audits / agent_events")]
        DOWN["下游域<br/>944 LeadIngestPort+LeadDedupePort / 980 合规<br/>model-runtime / 925 content.search+open_web"]
    end

    WB -->|AGENT_CONTINUE / DIRECT_API| PACK
    WB -->|INSPECT_NAV| MODAL
    MODAL -->|DIRECT_API| API
    GEO --> API
    CRM --> API
    PACK --> SVC1 & SVC2
    API --> SVC1 & SVC2
    JOB --> SVC2
    SVC2 -.->|异步派发 poi.reviews.scan| DESK
    DESK -.->|WSS 回执 → card/state_updated| API
    SVC1 & SVC2 --> PURE & PORT & PG & DOWN
    PORT --> REDIS
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| C 端 POI 雷达两段式交付（方案 A + 方案 B） | 首版同步走官方地图 API + `open_web`（零阻塞、100% 覆盖）；桌面端在线且绑槽位时异步派发新增 `poi.reviews.scan` 驱动采集大众点评/抖音公开评价，回执更新快照并推送 `card/state_updated`；单店深挖复用 `ASYNC_HANDS` | 备选：同步阻塞等待桌面端（与 `ASYNC_HANDS` 冲突且极易超时）；或完全延后大众点评驱动（口碑颗粒度较弱）。代价：新增任务 T8 落地桌面端 `dianping` 槽位与 `poi.reviews.scan` 驱动 | 已确认（负责人选定 A+B） | [§2.1.2](#212-数据流设计) / [§2.3.3](#233-c-端门店-poi-体检与-3km5km-竞品雷达) / [§5 T8](#5-任务分解) |
| 944 防撞单经 `LeadDedupePort` + `phoneHash` 批量查重 | 由 944 域内对本批 ≤50 家候选电话复用 `normalizeLeadPhone` + `hashLeadPhone` 单次 SQL 批量命中 `phone_hash` 与 `lower(customer_name)`，不扫全表、不解密密文、不跨域直查表 | 备选：全表拉取解密明文电话（OOM 且违背 PII 最小权限原则） | 已确认 | [§2.3.2](#232-b2b-地图找客清洗话术与-944-幂等入池) / [CODE_DESIGN §3](CODE_DESIGN.md#3-b2b-连锁过滤944-防撞单与无电话保留纯函数) |
| 944 DTO 受控透出 `mapProspectMeta` | 在 `LeadListItemDto` / `LeadDetailDto` 挂载白名单可选字段 `mapProspectMeta`，仅对 `MAP_PROSPECT` 线索解析透出商圈距离、坐标、无电话标识与双破冰话术，避免裸透出 `metadataJson` | 备选：直接透出整个 `metadataJson`（容易泄漏内部字段且破坏 DTO 类型契约） | 已确认 | [§2.1.3](#213-接口设计) / [§2.3.2](#232-b2b-地图找客清洗话术与-944-幂等入池) |
| 配额账本 `reserved_count` 原子预占-提交/释放 | 参照 `geo_monthly_quotas` 先例，在 `map_quota_ledgers` 增加 `reserved_count`，最前置行锁原子预占 1 次 → 事务外调图商/LLM → 成功 `used+1, reserved-1` / 失败或 0 结果 `finally` 释放 `reserved-1` | 备选：仅只读预检末尾扣减（存在同租户并发穿透窗口，会白耗图商与 LLM 费用） | 已确认 | [§2.1.1](#211-数据结构设计) / [CODE_DESIGN §2](CODE_DESIGN.md#2-逾额最前置预占与失败0结果配额释放) |
| 平台级 24h 脱敏网格缓存（含 `providerGroup` 与离散半径档位） | 收口于 `RedisKeys.mapGridCache`，含 `providerGroup` 与精确半径档位（`1000 \| 2000 \| 3000 \| 5000`），避免小半径命中 3km 脏结果，严格零租户私有态 | 备选：`<3000m` 折算 3000m（会串出 3km 外商户）；每租户独立缓存（冷启动浪费配额） | 已确认 | [§2.1.1](#211-数据结构设计) / [CODE_DESIGN §1](CODE_DESIGN.md#1-500m-网格缓存键与三段式图商路由) |
| 纯 SVG 平面投影 + 贪心/2-opt 路线规划 + 宿主层导航外链 | 前后端复用 `@lingshu/shared` 纯函数 `planMapSweepRoute`，弹窗跳过重排 ≤100ms，零瓦片 SDK 费用；单站外链收口至 `apps/web-merchant` 弹窗宿主层防撞 U8 门禁 | 备选：接入高德/百度 JS SDK 渲染真实底图（高昂商用年费 + 包体膨胀） | 已确认 | [§2.3.5](#235-前端-a2ui-双卡与-svg-扫街路线弹窗) / [CODE_DESIGN §4](CODE_DESIGN.md#4-纯函数扫街路线规划贪心--2-opt--片区聚类) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

> 严格遵守 `02-database-rls.md`：严禁物理外键 DDL（`.references()` / `FOREIGN KEY`），所有逻辑外键显式建复合索引；所有表与字段均附带中文 `COMMENT`；时间统一 `TIMESTAMPTZ`。

##### 1. 新增表（`packages/db/src/schema/map-radar.ts`）

**（1）`map_quota_ledgers`（地图拓客配额账本表）**

| 字段 | 类型 | 约束/默认值 | 中文 COMMENT |
| --- | --- | --- | --- |
| `id` | `text` | PK（`mmq_` 前缀） | 配额账本主键 |
| `tenant_id` | `text` | NOT NULL | 所属租户 ID（逻辑外键） |
| `period_key` | `text` | NOT NULL | 周期键：体验版为 `TRIAL_LIFETIME`，正式版为东八区 `YYYY-MM` |
| `reserved_count` | `integer` | NOT NULL DEFAULT 0 | 当前在途预占次数（事务外执行成功转入 `used_count`，失败或 0 结果自动释放，防并发穿透） |
| `used_count` | `integer` | NOT NULL DEFAULT 0 | 已消耗有效检索/体检次数（上游失败或 0 结果不计入） |
| `custom_limit_override` | `integer` | NULL | 企业版单租户月度配额定制覆写（NULL 表示按套餐默认） |
| `created_at` / `updated_at` | `timestamptz` | NOT NULL DEFAULT now() | 创建/更新时间（UTC） |

- 唯一索引：`uq_map_quota_ledgers_tenant_period (tenant_id, period_key)`。

**（2）`map_prospect_batches`（B2B 地图找客批次快照表）**

| 字段 | 类型 | 约束/默认值 | 中文 COMMENT |
| --- | --- | --- | --- |
| `id` | `text` | PK（`msb_` 前缀） | 地图找客批次主键 |
| `tenant_id` | `text` | NOT NULL | 所属租户 ID（逻辑外键） |
| `store_id` | `text` | NULL | 归属门店 ID（逻辑外键，多店场景按属地分派） |
| `created_by_user_id` | `text` | NOT NULL | 发起操作人用户 ID（逻辑外键） |
| `city` | `text` | NOT NULL | 检索城市名称 |
| `district_label` | `text` | NOT NULL | 商圈或中心点可读名称（如「朝阳区三里屯」） |
| `industry_keyword` | `text` | NOT NULL | 行业/业态检索关键词 |
| `radius_meters` | `integer` | NOT NULL | 检索半径（米） |
| `center_lat` / `center_lng` | `doublePrecision` | NULL | 检索中心纬度/经度（GCJ-02 归一化） |
| `provider_code` | `text` | NOT NULL | 实际命中的图商编码：`AMAP` / `BAIDU_MAP` / `PAYG_LBS` |
| `cache_hit` | `boolean` | NOT NULL DEFAULT false | 是否命中平台 24h 脱敏网格缓存 |
| `batch_tag` | `text` | NOT NULL | 自动生成的扫街批次可读标签（如 `12/26 三里屯3km口腔扫街`） |
| `stats_json` | `jsonb` | NOT NULL | 清洗统计：`{ totalRaw, chainFiltered, existingFiltered, noPhoneCount, unlockedCount, lockedCount }` |
| `items_json` | `jsonb` | NOT NULL | 清洗后候选商户明细数组（含 `poiFingerprint`, `name`, `address`, `lat`, `lng`, `distanceM`, `phone`, `noPublicPhone`, `isSuspectedChain`, `rating`, `callScript`, `visitScript`） |
| `imported_poi_keys_json` | `jsonb` | NOT NULL DEFAULT `[]` | 已幂等入 944 线索池的商户指纹数组（与 `card/state_updated` 双轨保底防复活） |
| `imported_at` | `timestamptz` | NULL | 最近一次批量入 944 时间 |
| `created_at` / `updated_at` | `timestamptz` | NOT NULL DEFAULT now() | 创建/更新时间（UTC） |

- 索引：`idx_map_prospect_batches_tenant_created (tenant_id, created_at)`、`idx_map_prospect_batches_tenant_store (tenant_id, store_id, created_at)`。

**（3）`map_poi_radar_snapshots`（C 端门店 POI 体检与商圈竞品雷达历史快照表）**

| 字段 | 类型 | 约束/默认值 | 中文 COMMENT |
| --- | --- | --- | --- |
| `id` | `text` | PK（`mpr_` 前缀） | 门店 POI 竞品雷达快照主键 |
| `tenant_id` | `text` | NOT NULL | 所属租户 ID（逻辑外键） |
| `store_id` | `text` | NOT NULL | 被体检门店 ID（逻辑外键） |
| `trigger_source` | `text` | NOT NULL | 触发来源：`CHAT` / `GEO_PANEL` / `PROACTIVE_ROUTINE` |
| `actual_radius_meters` | `integer` | NOT NULL | 实际生效半径（`3000` 或自动扩圈 `5000`） |
| `expanded_to_5km` | `boolean` | NOT NULL DEFAULT false | 是否因 3km 竞品不足 3 家自动扩圈至 5km |
| `desktop_enhanced` | `boolean` | NOT NULL DEFAULT false | 是否已完成桌面端大众点评/抖音公开评价增强 |
| `enhancement_status` | `text` | NOT NULL DEFAULT `'NONE'` | 桌面端异步增强状态：`NONE`（未触发）/ `PENDING`（已派发待回执）/ `COMPLETED`（已回写）/ `DEGRADED`（离线或风控保留首版） |
| `desktop_execution_id` | `text` | NULL | 关联的异步桌面端 `poi.reviews.scan` 执行任务 ID（用于回执幂等关联） |
| `source_session_id` | `text` | NULL | 发起该快照的工作台会话 ID（用于异步回执追加 `card/state_updated`） |
| `source_surface_id` | `text` | NULL | 发起该快照的 A2UI 卡片 Surface ID（用于回执精准 patch 原卡片） |
| `health_score` | `integer` | NOT NULL | 自家门店 POI 一致性健康分（0–100） |
| `own_poi_summary_json` | `jsonb` | NOT NULL | 4 平台核查摘要与官方认领 3 步指引快照 |
| `competitors_json` | `jsonb` | NOT NULL | 商圈 Top 竞品清单（含店名、距离、评分、平台来源、是否锁定） |
| `pain_points_json` | `jsonb` | NOT NULL | AI 提炼的竞品差评软肋与合规反杀卖点数组 |
| `created_at` / `updated_at` | `timestamptz` | NOT NULL DEFAULT now() | 创建/更新时间（UTC） |

- 索引：`idx_map_poi_radar_snapshots_tenant_store_created (tenant_id, store_id, created_at)`、`idx_map_poi_radar_snapshots_desktop_exec (tenant_id, desktop_execution_id)`。

##### 2. 既有表轻量扩展

- `stores`（`packages/db/src/schema/tenant.ts`）：新增可选列 `latitude`（`doublePrecision`）、`longitude`（`doublePrecision`），缓存经地理编码后的门店坐标，避免每次体检重复消耗 geocode 配额。
- `geo_poi_audits`（`packages/db/src/schema/geo.ts`）：新增可选列 `source_mode`（`text`，默认 `'OFFICIAL_MAP_API'`：`OFFICIAL_MAP_API` / `DESKTOP_VERIFIED` / `OPEN_WEB_FALLBACK`）与 `claim_guide_json`（`jsonb`，含平台 3 步认领指引与官方入口 URL），完全向下兼容 934 现有查询。

##### 3. Redis Key 规划（统一收口于 `packages/shared/src/tenant.ts` `RedisKeys`）

- `RedisKeys.mapGridCache({ providerGroup, city, gridLat, gridLng, radiusBucket, keywordHash })` → `ls:sys:map:grid:{providerGroup}:{city}:{gridLat}_{gridLng}:{radiusBucket}:{keywordHash}`，TTL = `86400s`（24h）。仅存公开 POI 基础元数据，严禁混入 `tenantId`、944 状态或破冰话术。
- `RedisKeys.mapImportLock(tenantId, batchId)` → `ls:{tenantId}:map:import_lock:{batchId}`，TTL = `15s`（经 `@lingshu/redis` `withLock` 保护，防止快速连点并发重复写入）。
- `RedisKeys.mapPoiScanCooldown(tenantId, platform)` → `ls:{tenantId}:map:poi_scan_cd:{platform}`，TTL = `900s`（15min 桌面端槽位冷却键，与 925/924 频控对齐）。

---

#### 2.1.2 数据流设计

##### 主链路 1：B2B 官方地图找客 → 原子预占 → 加密哈希防撞单 → 话术 → 批次落盘

```mermaid
sequenceDiagram
    participant U as 商家（总管家对话）
    participant W as sys_map / MapLeadProspectService
    participant Q as 积分预检 + map_quota_ledgers 原子预占
    participant R as Redis 24h 网格缓存
    participant M as MapProviderPort(AbortSignal 8s)
    participant L as 944 LeadDedupePort(HMAC phoneHash)
    participant AI as model-runtime + 980合规
    participant DB as PostgreSQL(map_prospect_batches)

    U->>W: 发起找客（缺省自动补全 947 画像与门店坐标）
    W->>Q: 1. 最前置：积分只读预检 + 事务行锁原子 reserve(1)
    alt 余额不足或 used+reserved >= limit
        Q-->>U: 立即拦截（0 外部调用、0 扣费），引导升级/充值
    end
    W->>R: 2. 查 RedisKeys.mapGridCache(含 providerGroup 与离散半径档位)
    alt 未命中缓存
        W->>M: 调用官方/按量 POI 检索（AbortSignal.timeout 8s + 1次短退避 + 备源）
        alt 上游异常或返回 0 家
            W->>Q: finally 原子 release(1)（零白扣）
            M-->>U: 友好提示「未消耗配额与积分」
        end
        W->>R: 写入 24h 脱敏公开 POI 缓存
    end
    W->>L: 3. 944 LeadDedupePort.findExistingMatches(≤50候选电话与店名)
    W->>W: 4. 纯函数清洗：去重 + 排强连锁(≥5家) + 排944老客 + 标无电话
    W->>AI: 5. 批量生成电联/到店双破冰话术 + 980 合规复检
    W->>DB: 6. 单事务：commitQuota(used+1, reserved-1) + 落盘 map_prospect_batches
    W-->>U: 吐出 A2UI《地图找客与扫街路线卡》（TRIAL 锁第 4 家起）
```

> **并发防穿透与零白扣保障**：步骤 1 通过 `used_count + reserved_count < limit` 原子行锁预占封死同租户并发穿透；步骤 2~5 全部在数据库事务外执行并由 `try / finally` 护航，只要未进入步骤 6 提交（含上游异常、超时或清洗后 0 家有效结果），`finally` 必然原子释放 `reserved_count`，绝不白扣配额。

##### 主链路 2：C 端自家 POI 体检 + 3km/5km 竞品雷达（同步首版 + 桌面端异步增强）

```mermaid
sequenceDiagram
    participant U as 商家（工作台 /geo / 946巡检）
    participant S as MapPoiRadarService
    participant M as MapProviderPort + open_web
    participant DB as PostgreSQL(snapshots/audits/events)
    participant D as apps/desktop-agent(poi.reviews.scan)

    U->>S: 触发体检（缺地址时轻声追问，不占配额）
    S->>S: 1. 最前置积分预检 + map_quota_ledgers 原子 reserve(1)
    S->>M: 2. 同步并发：官方地图核验高德/百度自家POI + 3km/5km竞品 + open_web口碑摘要
    S->>S: 3. model-runtime 提炼首版3大软肋与反杀卖点 + 980合规闸门
    S->>DB: 4. 单事务：commitQuota + upsert geo_poi_audits + insert snapshot(首版)
    S-->>U: 立即返回可用首版卡片/快照（零阻塞）
    opt 桌面端在线 且 已绑 dianping/douyin 槽位 且 未处 15min 冷却
        S->>D: 5. 异步派发 poi.reviews.scan（单次≤5家，不阻塞响应）
        D-->>S: 6. WSS 回执公开评价与门店基础信息
        S->>S: 7. model-runtime 增量重提炼 + 980合规复检
        S->>DB: 8. 单事务：更新 snapshot(desktop_enhanced=true) + geo_poi_audits(DESKTOP_VERIFIED) + 追加 card/state_updated
        DB-->>U: Redis publish 推送 SSE card.state，原卡片原地升级增强态
    end
```

---

#### 2.1.3 接口设计

##### 1. 商家端 HTTP API（严格归属 `/api/v1/merchant/map/*`）

| 方法与路径 | 权限与套餐门禁 | 请求入参 | 响应输出 | 幂等与错误处理 |
| --- | --- | --- | --- | --- |
| `GET /api/v1/merchant/map/batches/:batchId` | `lead.view` + 门店范围校验 | 路径参数 `batchId: MapSearchBatchId` | 批次完整详情（含全部 ≤50 家经纬度、完整双话术、已入池指纹列表、TRIAL 裁剪态） | 只读；跨租户/跨店返回 404/403 |
| `POST /api/v1/merchant/map/batches/:batchId/import-leads` | `lead.follow` + `planCode !== 'TRIAL'` + 门店范围校验 | `{ poiFingerprints: string[], storeId?: StoreId, idempotencyKey: string, sourceSessionId?: SessionId, surfaceId?: string }` | `{ importedCount, skippedDuplicateCount, importedPoiKeys: string[], batchTag }` | 必填 `idempotencyKey` + Redis `withLock` + 944 `LeadIngestPort` 唯一幂等键 `map_import:{tenantId}:{poiFingerprint}`；传 `sourceSessionId` 时同事务追加 `card/state_updated` 并 publish SSE；`TRIAL` 返回 `403 MAP_TRIAL_IMPORT_LOCKED` |
| `GET /api/v1/merchant/map/stores/:storeId/radar/latest` | `lead.view` + 门店范围校验 | 路径参数 `storeId: StoreId` | `{ audits: GeoPoiAuditItemDto[], latestSnapshot: MapPoiRadarSnapshotDto \| null }` | 只读；无历史快照时 `latestSnapshot: null` |
| `POST /api/v1/merchant/map/stores/:storeId/radar/run` | `content.generate` + 门店范围校验 | `{ storeName?: string, address?: string, radiusMeters?: 3000 \| 5000, sourceSessionId?: SessionId, surfaceId?: string }` | `{ audits, snapshot, quotaRemaining }` | 最前置预占；配额不足返回 `403 MAP_QUOTA_EXHAUSTED`；上游异常自动释放预占并返回 `503 MAP_PROVIDER_UNAVAILABLE` |

##### 2. 既有接口与 DTO 变更（零过渡债）

- `POST /api/v1/merchant/geo/poi-audits/run`：移除 `geo-poi-audit.run.ts` 中对 `poiAuditScope === 'NONE'` 的旧版 `403` 硬拦截，底层直接委托至 `mapPoiRadarService.runStorePoiAuditAndRadar`（由 `map_quota_ledgers` 统一管控 `TRIAL` 2 次免费首探与正式版月度配额），返回值保持兼容并同步产出竞品雷达快照。
- `GET /api/v1/merchant/leads`：`ListLeadsQuerySchema.viewFilter`（`packages/shared/src/lead.ts`）与 `lead.repository.ts` 扩展 `'MAP_PROSPECT'`，按 `first_touch_channel = 'MAP_PROSPECT' OR last_touch_channel = 'MAP_PROSPECT'` 过滤；`MERCHANT_DEEP_LINK_REGISTRY.crm_leads.allowedQueryKeys`（`packages/shared/src/system-capability-pack.ts`）补充 `'viewFilter'`。
- `LeadListItemDto` / `LeadDetailDto`（`packages/shared/src/lead.ts`）：新增受控可选字段 `mapProspectMeta`：
  - `LeadListItemDto.mapProspectMeta?: LeadMapProspectSummaryDto | null`（`{ districtLabel, distanceMeters, lat, lng, noPublicPhone }`）；
  - `LeadDetailDto.mapProspectMeta?: LeadMapProspectDetailDto | null`（含 Summary 全部字段 + `{ callScript, visitScript }`）。
  - 由 `packages/core-domains/src/lead/lead-management.service.ts` 仅对 `MAP_PROSPECT` 线索从 `metadataJson` 按 Zod 白名单安全解析透出，严禁裸透出整个 `metadataJson`。

##### 3. 总管家 `sys_map` 能力包工具契约

| 工具名 | 权限与最低套餐 | 核心参数 | 行为与 A2UI 产物 |
| --- | --- | --- | --- |
| `map_prospect_search` | `content.generate` / `TRIAL` | `city?, district?, industryKeyword?, radiusMeters?(默认3000), includeChains?, includeNoPhone?, storeId?` | 缺省读 947 画像；吐出 `map_lead_radar` 卡片（卡片内联前 20 家预览，完整 50 家由弹窗按需加载） |
| `map_prospect_inspect_store` | `content.generate` / `LITE` | `batchId, poiFingerprint`（**强约束单店，不接受数组**） | 单店按需公域摸底：复用既有 `ASYNC_HANDS` 异步桌面端链路（抖音/小红书 `content.search` + `poi.reviews.scan`），桌面端离线或未授权时自动降级 `open_web` 同步返回精简情报补丁与升级版破冰话术 |
| `map_poi_competitor_radar` | `content.generate` / `TRIAL` | `storeId?, storeName?, address?, radiusMeters?(默认3000)` | 同步快返官方 POI 体检 + `open_web` 竞品雷达首版卡片（`map_poi_competitor_radar`）；若桌面端在线且授权则后台异步派发 `poi.reviews.scan` 并通过 `card/state_updated` 原位升级增强版；缺地址时返回轻声追问 |

##### 4. 桌面端新增平台与只读采集指令契约（`packages/shared/src/desktop.ts`）

- `DESKTOP_PLATFORMS` 扩展 `'dianping'`（`DESKTOP_PLATFORM_LABELS.dianping = '大众点评'`）。
- 新增 `DESKTOP_MAP_POI_ACTION_CODES = ['poi.reviews.scan'] as const`：
  - 入参 `PoiReviewsScanArgsSchema`：`{ platform: 'dianping' | 'douyin', targets: Array<{ storeName, city, address?, poiFingerprint }>(max 5), maxReviewsPerStore: 10, snapshotId?: MapPoiRadarSnapshotId }`；
  - 输出 `PoiReviewsScanResultSchema`：`{ platform, items: Array<{ poiFingerprint, found, officialName?, address?, phone?, businessHours?, rating?, reviewHighlights: string[], negativeSnippets: string[] }>, degradedReason?: string }`。

##### 5. A2UI 五类动作与状态回放登记（`packages/shared/src/a2ui-actions.ts` & `a2ui-catalog.ts`）

- 新增业务卡组件名：`map_lead_radar`、`map_poi_competitor_radar`。
- 新增 `DIRECT_API` 白名单键：`map.batch_import_leads`（仅 `lingshu.business` 轨道可触发，前端控制器自动透传当前 `sessionId` 与 `surfaceId`）。
- 新增 `INSPECT_NAV` 居中弹窗类型：`map_route_planner`（`target: { modalKind: 'map_route_planner', refId: batchId }`）。
- `card/state_updated` 扩展两个轻量补丁分支：
  - `mapLeadRadarPatch: { importedPoiKeys: string[] }`（入池后持久化，刷新工作台不复活）；
  - `mapPoiRadarPatch: { desktopEnhanced: boolean, enhancementStatus, ownPoiItems?, competitors? }`（桌面端异步增强回执后原位刷新原卡片）。

---

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
| ------ | -------------- | --------------- | -------- |
| `MAP_PROVIDER_PRIMARY` | 主图商源：`AMAP` / `BAIDU_MAP` / `PAYG_LBS` / `MOCK`（环境变量） | 开发环境默认 `MOCK`；`NODE_ENV=production` 时严禁 `MOCK`，缺失则启动期 Fail-Fast 报错 | 服务启动时 |
| `MAP_PROVIDER_FALLBACK` | 备选图商源（主源超时/限流时平滑切备） | 空（无备源则直接返友好错误并释放预占配额） | 服务启动时 |
| `AMAP_WEB_API_KEY` | 高德 Web 服务 Key（仅在启用 `AMAP` 时必填） | 缺失且启用 `AMAP` 时启动期 Fail-Fast | 服务启动时 |
| `BAIDU_MAP_AK` | 百度地图服务端 AK（仅在启用 `BAIDU_MAP` 时必填） | 缺失且启用 `BAIDU_MAP` 时启动期 Fail-Fast | 服务启动时 |
| `PAYG_LBS_ENDPOINT` / `PAYG_LBS_APPCODE` | 合规按量第三方 LBS 网关与鉴权 AppCode（仅启用 `PAYG_LBS` 时必填） | 缺失且启用 `PAYG_LBS` 时启动期 Fail-Fast | 服务启动时 |
| `MAP_GRID_CACHE_TTL_SECONDS` | 平台级脱敏网格缓存 TTL（秒） | `86400`（24 小时） | 运行时读取 |

---

### 2.3 分模块详细设计

#### 2.3.1 三段式图商适配与 24h 网格缓存（`packages/core-domains/src/map-radar/`）

- `MapProviderPort` 暴露 3 个窄原语：`geocode(input, signal?)`、`searchAround(input, signal?)`、`searchText(input, signal?)`，全部返回归一化后的 `NormalizedPoiRecord`（统一 GCJ-02 坐标系；百度 BD-09 在适配器层做 `bd09ToGcj02` 转换）。
- `createMapProviderRouter` 使用 `AbortSignal.timeout(8_000)` 透传至底层 `fetch`（彻底杜绝 `setTimeout` 泄漏与僵尸在途连接）；仅对可重试故障（超时、网络抖动、HTTP `429` / `5xx`）执行 1 次短退避（250ms）重试主源，仍失败则切备源；对 `4xx` 参数错误立即抛出，不盲目重试。
- 网格缓存键统一由 `buildMapGridCacheKey` 调用 `RedisKeys.mapGridCache` 生成：保留 `providerGroup`，将 `radiusMeters` 归一化为离散档位 `1000 | 2000 | 3000 | 5000`（向上贴合最小档位且检索后按真实请求半径二次过滤），彻底避免 `<3000m` 命中 3km 缓存串出越界商户。

#### 2.3.2 B2B 地图找客清洗、加密防撞单、话术与 944 幂等入池

- **944 加密安全防撞单（`LeadDedupePort`）**：
  - 在 `packages/core-domains/src/lead/ports.ts` 新增公开窄端口 `LeadDedupePort.findExistingMatches(ctx, { phones, normalizedCustomerNames })`。
  - 944 领域内部复用 `normalizeLeadPhone` + `hashLeadPhone(ctx.tenantId, normPhone, piiKey)`，对本批 ≤50 家候选 POI 的公开电话计算 `phoneHash` 数组，经 `lead.repository.ts` 执行**单次批量 SQL**（`WHERE tenant_id = $1 AND deleted_at IS NULL AND (phone_hash IN (...) OR lower(customer_name) IN (...))`），返回本批命中的 `matchedNormalizedPhones` 与 `matchedNormalizedNames`（不扫全表、不解密密文、不跨域直查表）。
- **智能清洗纯函数（`domain/lead-cleaner.ts`）**：
  1. 多源去重：标准化店名 + 坐标距离 < 80m 合并，优先保留含公开电话与评分的记录；
  2. 强连锁识别：内置高频全国强连锁前缀集 + 同城检索结果内归一化品牌主名出现 ≥5 家标记 `isSuspectedChain = true`，默认过滤；
  3. 944 防撞单：命中 `matchedNormalizedPhones` 或 `matchedNormalizedNames` 即剔除并计入 `existingFiltered`；
  4. 无公开电话保留：设 `noPublicPhone = true`，前端展示 `COPY-02`（「暂无公开电话 · 适合顺路登门」）。
- **双场景破冰话术**：按每批 ≤15 家合并单次结构化 LLM 调用（`model-runtime`），统一过 980 合规闸门；若个别商户触发合规拦截，自动回退为安全中性破冰模板。
- **幂等批量入 944 与状态回放同步（`batchImportLeads`）**：
  - 校验 `lead.follow`、门店属地权限与非 `TRIAL` 套餐；经 `withLock(redis, RedisKeys.mapImportLock(tenantId, batchId), 15_000)` 防并发重入。
  - 复用 `LeadIngestPort.ingestLead`，幂等键 `map_import:${tenantId}:${poiFingerprint}`，`sourceChannel = 'MAP_PROSPECT'`，`sourceObjectType = 'MAP_BATCH'`，`sourceObjectId = batchId`，`sourceObjectName = batchTag`，`autoHandoff = false`，`metadata` 写入 `{ districtLabel, distanceMeters, lat, lng, noPublicPhone, callScript, visitScript }`。
  - 在同一 `withTenantTransaction` 中将成功指纹并入 `map_prospect_batches.imported_poi_keys_json`，且当入参携带 `sourceSessionId` 时追加 `agent_events`（`card/state_updated` 携带 `mapLeadRadarPatch: { importedPoiKeys }`），事务提交后 publish `RedisKeys.agentSessionCommittedChannel`，保证刷新工作台后按钮绝不复活。
  - `LeadManagementService` 列表与详情查询对 `MAP_PROSPECT` 线索按 Zod 白名单安全解析 `metadataJson` 并透出 `mapProspectMeta`，支撑 `/crm` 列表商圈距离与详情弹窗导航/破冰话术。

#### 2.3.3 C 端门店 POI 体检与 3km/5km 竞品雷达（两段式同步+异步增强）

- **阶段 1（同步首版）**：
  1. **冷启动地址检查**：读取 947 门店档案；若 `stores.address` 为空且用户未提供地址，直接返回轻声追问（`needsStoreAddress: true`，不预占配额）。
  2. **最前置积分预检 + 配额原子预占**：复用 `map_quota_ledgers` 原子 `reserve(1)`。
  3. **并发官方核查（事务外）**：
     - 自家 POI：经 `MapProviderPort` 核验高德/百度真实 POI（缺坐标先 `geocode`）；计算地址偏移（>200m 判偏移）、归一化电话与营业时间比对，产出健康分与 4 平台官方认领 3 步静态指引；
     - 竞品圈选：按本店坐标检索 3km 同类竞品，有效竞品 <3 家自动扩圈至 5km（`expandedTo5km = true`），按套餐裁剪数量（`TRIAL` 1 解锁 + 2 锁定，`LITE` 3 家，`PRO`/`ENT` 5 家）；
     - 首版口碑：同步调用 `open_web` 获取 Top 竞品公开口碑摘要，经 `model-runtime` 提炼 3 大差评软肋与合规反杀卖点 + 980 合规闸门。
  4. **单事务落盘**：原子 `commitQuota` + upsert `geo_poi_audits` + insert `map_poi_radar_snapshots`（含 `source_session_id` / `source_surface_id`）+ 回写 `stores.latitude/longitude`，立即返回可用首版卡片/快照。
- **阶段 2（原生桌面端异步增强，不阻塞首版）**：
  - 首版落盘后检查租户桌面端在线状态、`dianping` / `douyin` 账号槽位绑定与 15min 冷却键（`RedisKeys.mapPoiScanCooldown`）；满足条件时将快照 `enhancement_status` 置为 `'PENDING'` 并异步派发 `poi.reviews.scan`（单次 ≤5 家，仅读公开门店信息与评价摘要）；
  - 桌面端回执到达后，后台回调处理器校验幂等性与租户归属，将真实公开评价送入 `model-runtime` 增量提炼 + 980 合规复检，单事务更新 `map_poi_radar_snapshots`（`desktop_enhanced = true`、`enhancement_status = 'COMPLETED'`）与 `geo_poi_audits`（`source_mode = 'DESKTOP_VERIFIED'`），并在有 `source_session_id` 时追加 `card/state_updated`（`mapPoiRadarPatch`）+ publish SSE，前端卡片平滑刷新为「桌面端已增强」态；
  - 若桌面端未在线、未绑定槽位或采集触发风控/超时，快照置 `enhancement_status = 'DEGRADED'` 并保留首版 `open_web` 结果，前端底部渲染桌面端引导条（`COPY-06`），全程零阻断。
- **桌面端驱动实现边界（T8）**：
  - `apps/desktop-agent/src/drivers/poi-reviews-scan.driver.ts` 复用 `intel-capture-kit.ts` 域名白名单与反检测策略，严格只读抓取大众点评/抖音门店页基础字段与公开评价前 10 条，物理禁止登录提交、点赞、评论或私信写操作；遇验证码或风控立即中断并返回已采集部分结果 + `degradedReason`，触发 15min 槽位冷却。

#### 2.3.4 946 PRO+ 定期商圈巡检（`MAP_DISTRICT_PATROL`）

- **创建期套餐门禁**：在 `packages/core-domains/src/agent-ops/proactive-routine.service.ts` 参照 `PUBLIC_COMMENT_PATROL` 校验 `MAP_DISTRICT_PATROL` 仅限 `PRO` / `ENTERPRISE` 创建（`TRIAL`/`LITE` 抛 `403` 引导升级）。
- **执行器分支**：在 `packages/core-domains/src/agent-ops/proactive-routine.executor.ts` 新增 `MAP_DISTRICT_PATROL` 分支：
  1. 复用 946 既有余额底线检查（`MIN_CREDIT_ENTRY_POINTS`）与门店冻结检查；
  2. 调用 `mapPoiRadarService.runStorePoiAuditAndRadar(ctx, { storeId, triggerSource: 'PROACTIVE_ROUTINE' })`（巡检模式仅需同步首版，不强依赖桌面端）；
  3. 对比本期与上期 `map_poi_radar_snapshots`：无健康分下降、无新 Top 竞品、无新差评软肋主题则返回 `SKIPPED_NORMAL` 静默不打扰；有异动则推送「管家播报」并附 `/geo` 与追爆快捷行动。

#### 2.3.5 前端 A2UI 双卡与 SVG 扫街路线弹窗

- **`MapLeadRadarCard`（`packages/ui/src/ai/map-lead-radar-card.tsx`）**：
  - 严格包裹 `<LiquidSurfaceFrame state={...} footerActions={...}>`，4 态完备（`skeleton` / `streaming` / `interactive` / `converged`）。
  - 为控制 `agent_events` 载荷体积，卡片内联 `items` 最多前 20 家且单条话术预览 ≤200 字（附 `totalCount`）；完整 ≤50 家与完整长话术由居中弹窗 `MapRoutePlannerModal` 经 `GET /api/v1/merchant/map/batches/:batchId` 按需加载。
  - `TRIAL` 态完整渲染前 3 家，第 4 家起柔和模糊锁定（`COPY-03`）+「查看升级方案」（`INSPECT_NAV` → `/settings/billing`）；底部唯一 `footerActions` 左次「查看扫街路线（N 家）」（`INSPECT_NAV` `map_route_planner`）+ 右主「一键入线索池（N 家）」（`DIRECT_API` `map.batch_import_leads`），入池后经 `card/state_updated` 持久收敛为绿标 `✓ 已入池 N 家` + 查看链接（`/crm?viewFilter=MAP_PROSPECT`）。
- **`MapPoiCompetitorRadarCard`（`packages/ui/src/ai/map-poi-competitor-radar-card.tsx`）**：
  - 上半区：等宽健康分 + 4 平台状态徽章 + 漏水项折叠展开（3 步指引 + 复制文案 `LOCAL_UI`）。
  - 下半区：3km/5km 扩圈提示（`COPY-07`）+ 竞品软肋与反杀卖点卡片（`TRIAL` 仅解锁第 1 家）；当 `enhancementStatus === 'PENDING'` 时展示轻量「桌面端深度口碑核验中…」微状态胶囊，回执到达经 `card/state_updated` 自动切换为「桌面端已核验」；当 `!desktopEnhanced && enhancementStatus !== 'PENDING'` 时渲染降级提示条（`COPY-06` + `INSPECT_NAV` `/settings/desktop`）。
  - 底部唯一 `footerActions`：左次「写进我家 GEO 名片」（`INSPECT_NAV` → `/geo`）+ 右主「按痛点拍条追爆视频」（`AGENT_CONTINUE`）+ `PRO+` 轻动作「开启每月自动巡检」（`AGENT_CONTINUE`）。
- **`MapRoutePlannerModal`（`apps/web-merchant/src/pages/workbench/MapRoutePlannerModal.tsx`）**：
  - 居中大弹窗（`Modal size="xl"`，零 `Drawer`），左右 55%/45% 固定视口内部细滚动；左侧纯 SVG 矢量投影拓扑图，右侧站序作战单复用 `@lingshu/shared` 纯函数 `planMapSweepRoute` 在 ≤100ms 内实时重排；单站外链仅在宿主弹窗层校验白名单（`https://uri.amap.com/` 与 `https://api.map.baidu.com/`）后渲染，严禁进入 `packages/ui/src/ai/**`。
- **画廊与门禁合规**：两张 A2UI 卡片注册至 `packages/ui/src/ai/a2ui-business-cards.tsx` 与 `apps/web-admin/src/gallery/registry.ts`；业务层严禁硬编码 Hex、严禁紫粉系色值、严禁原生表单控件。

---

### 2.4 供评审的代码设计（for review check）

核心高风险逻辑的代表性骨架已同步修订至同目录附录 **[CODE_DESIGN.md](CODE_DESIGN.md)**（全部为设计示意，尚未写入生产源码）：

1. [500m 网格缓存键与三段式图商路由（AbortSignal.timeout + 离散半径档位）](CODE_DESIGN.md#1-500m-网格缓存键与三段式图商路由)
2. [逾额最前置预占与失败/0结果配额释放（reserved_count 防并发穿透）](CODE_DESIGN.md#2-逾额最前置预占与失败0结果配额释放)
3. [B2B 连锁过滤、944 LeadDedupePort(HMAC) 防撞单与无电话保留](CODE_DESIGN.md#3-b2b-连锁过滤944-防撞单与无电话保留纯函数)
4. [纯函数扫街路线规划（贪心 + 2-opt + 片区聚类）](CODE_DESIGN.md#4-纯函数扫街路线规划贪心--2-opt--片区聚类)
5. [A2UI 双卡 Props Schema、card/state_updated 补丁与 944 mapProspectMeta](CODE_DESIGN.md#5-a2ui-双卡-props-schema-与五类动作约束)

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| 同租户并发连发检索穿透配额，或上游失败误扣配额 | 白耗图商/LLM 费用或误扣 `TRIAL` 首探次数引发客诉 | `map_quota_ledgers.reserved_count` 行锁原子预占封死并发穿透；事务外执行由 `finally` 兜底释放，失败或 0 结果绝对 0 扣费 | 并发抢占与故障注入真机 PG+Redis 集成测试（AC-07） |
| 平台级 24h 共享缓存串入租户私有数据或跨半径串结果 | 跨租户泄漏或小半径返回越界商户 | `RedisKeys.mapGridCache` 强制含 `providerGroup` 与离散半径档位（`1000/2000/3000/5000`），写入前经 `NormalizedPoiRecord` 白名单剥离 | 跨租户与多半径真机 PG+Redis 集成测试（AC-07） |
| 桌面端采集大众点评/抖音门店页触发平台风控或离线 | 采集失败或账号限流 | 两段式交付确保同步首版（官方 POI + `open_web`）零阻塞 100% 交付；桌面端驱动仅只读、单次 ≤5 家、15min 槽位冷却、遇风控立即部分保底并降级 | 驱动单测 + 离线/风控降级集成测试（AC-04、AC-06） |
| 刷新工作台后卡片状态回退或深链参数被裁剪 | 入池按钮复活或 `/crm?viewFilter=MAP_PROSPECT` 失效 | 入池与桌面增强回执均同事务写 `card/state_updated` 并由快照服务与前端 reducer 合并；`crm_leads.allowedQueryKeys` 放行 `viewFilter` | 快照回放与 API 集成测试（AC-03） |
| 前端引入外链或原生控件触发静态门禁失败 | 破坏工作台五类动作护栏或视觉一致性 | 单站导航外链收口至 `apps/web-merchant` 弹窗宿主层；全量控件走 `@lingshu/ui`；强制过 `pnpm check:constraints` 与离线 a11y 审计 | CI 门禁 + `web-design-guidelines` 逐行审计（AC-09） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| 934 `/geo` `GeoPoiPanel` 与既有 `geo_poi_audits` 表 | 兼容：`geo_poi_audits` 仅增可空/默认新列，移除旧版 `TRIAL` 硬拦截交由 `MapPoiRadarService` 统一配额管控 | 无 breaking change；旧版公网盲搜直接替换为官方地图核验 | DB 迁移先于 API/Worker 上线，前端同步发版 |
| 944 `/crm` `LeadCenterPage` 与 `LeadListItemDto`/`LeadDetailDto` | 兼容：`mapProspectMeta` 为可选字段（非 `MAP_PROSPECT` 线索为 `null`）；`viewFilter` 向后兼容扩展 `'MAP_PROSPECT'` | 无 breaking change | 共享包 + API 先发，前端同步发版 |
| 946 `proactive_routines` 例行任务 | 兼容：`routine_type` 为 `text` 列，新增 `MAP_DISTRICT_PATROL` 零 DDL 变更 | 无 breaking change | `core-domains` + `api` + `job-worker` 同步发版 |
| `apps/desktop-agent` 旧版客户端未升级 T8 驱动 | 兼容：旧版桌面端不含 `poi.reviews.scan` 能力，雷达自动保持同步首版（官方 POI + `open_web`）并温和引导升级桌面端 | 无 breaking change | 后端可先于桌面端发版，桌面端发版后自动开启增强 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1：共享契约、DTO 与四档权益 SSOT | `packages/shared`、`packages/billing` | 新增 `packages/shared/src/map-radar.ts`、`map-route-planner.ts`；修改 `ids.ts`、`lead.ts`（`viewFilter` 增 `'MAP_PROSPECT'` + `LeadMapProspectSummaryDto`/`DetailDto`）、`desktop.ts`（增 `'dianping'` 与 `poi.reviews.scan` 契约）、`system-capability-pack.ts`（`crm_leads.allowedQueryKeys` 增 `'viewFilter'`）、`a2ui-catalog.ts`、`a2ui-actions.ts`、`proactive-routine.ts`、`proactive-routine-labels.ts`、`tenant.ts`（`RedisKeys.mapGridCache`/`mapImportLock`/`mapPoiScanCooldown`）、`index.ts`、`packages/billing/src/domain/plans.ts` | 无 | 契约单测与路线规划纯函数单测全绿（AC-02、AC-07） |
| T2：DB Schema、迁移与租户仓储 | `packages/db` | 新增 `packages/db/src/schema/map-radar.ts`（含 `reserved_count`、`enhancement_status` 等）、`packages/db/src/repositories/map-radar.repository.ts`、迁移 SQL（全量中文 `COMMENT`、零物理外键）；修改 `schema/tenant.ts`、`schema/geo.ts`、`schema/index.ts`、`repositories/lead.repository.ts`（批量 `phoneHash`/店名防撞单查询 + `viewFilter === 'MAP_PROSPECT'` 过滤） | T1 | `pnpm check:constraints`（T1/T2）通过；真机 PG 迁移与仓储测试通过且零残留 |
| T3：地图拓客领域层、944 去重端口与三段式图商适配 | `packages/core-domains` | 新增 `packages/core-domains/src/map-radar/`（`domain/grid-cache-key.ts`、`lead-cleaner.ts`、`poi-diff.ts`、`ports.ts`、`adapters/amap.adapter.ts`、`baidu-map.adapter.ts`、`payg-lbs.adapter.ts`、`mock-map.adapter.ts`、`map-provider-router.ts`、`redis-grid-cache.adapter.ts`、`services/map-lead-prospect.service.ts`、`map-poi-radar.service.ts`、`index.ts`）；修改 `packages/core-domains/src/lead/ports.ts`（新增 `LeadDedupePort`）、`lead-management.service.ts`（实现 `LeadDedupePort` + 安全透出 `mapProspectMeta`） | T1, T2 | 纯函数单测、HMAC 防撞单测试、并发预占与故障释放真机 PG+Redis 集成测试全绿（AC-01、AC-05~07） |
| T4：API 路由、状态回放、934/946 联通 | `apps/api`、`packages/core-domains` | 新增 `apps/api/src/modules/map-radar/`（`map-radar.module.ts`、`merchant-map.routes.ts`、桌面 `poi.reviews.scan` 回执处理器、真机 PG+Redis 集成测试）；修改 `apps/api/src/app.ts`、`apps/api/src/modules/agent/agent-session-snapshot.service.ts`（合并 `mapLeadRadarPatch` / `mapPoiRadarPatch`）、`packages/core-domains/src/geo/services/geo-poi-audit.run.ts`（移除旧 `TRIAL` 拦截并委托 `MapPoiRadarService`）、`packages/core-domains/src/agent-ops/proactive-routine.service.ts`（`MAP_DISTRICT_PATROL` 创建期 `PRO+` 门禁）、`packages/core-domains/src/agent-ops/proactive-routine.executor.ts`（`MAP_DISTRICT_PATROL` 执行分支） | T3 | 真机 PG+Redis 集成测试覆盖权限/多店隔离/幂等入 944/`card/state_updated` 刷新不复活/24h 跨租户与多半径缓存/946 静默巡检，测试后零残留（AC-03、AC-05、AC-07、AC-08） |
| T5：总管家 `sys_map` 能力包 | `apps/agent-worker` | 新增 `apps/agent-worker/src/system-packs/sys-map.pack.ts` 及测试（`map_prospect_inspect_store` 复用 `ASYNC_HANDS` 异步桌面端链路 + `open_web` 降级）；修改 `system-packs/index.ts`、`sys-geo.pack.ts`、`worker-app.ts` | T3, T4 | 工具调用单测与单店摸底防批量契约测试通过（AC-01、AC-04、AC-05、AC-06） |
| T6：A2UI 双卡与管理端画廊登记 | `packages/ui`、`apps/web-admin` | 新增 `packages/ui/src/ai/map-lead-radar-card.tsx`、`map-poi-competitor-radar-card.tsx` 及测试；修改 `packages/ui/src/ai/a2ui-business-cards.tsx`、`packages/ui/src/index.ts`、`apps/web-admin/src/gallery/registry.ts` | T1 | 卡片 4 态、TRIAL 锁定态、桌面端增强中/已增强/降级态、已入池收敛态与键盘测试全绿（AC-01、AC-06、AC-09） |
| T7：扫街路线弹窗、934/944 页面升级与双 UI 审计 | `apps/web-merchant` | 新增 `apps/web-merchant/src/pages/workbench/MapRoutePlannerModal.tsx` 及测试；修改 `useWorkbenchController.ts`（透传 `sessionId`/`surfaceId` + 合并 `card.state` 补丁）、`CollabInspectModals.tsx`、`pages/growth/GeoPoiPanel.tsx`、`pages/crm/LeadCenterPage.tsx`（消费 `mapProspectMeta`）、`LeadDetailModal.tsx`（展示商圈距离、导航链与破冰话术） | T4, T6 | 跳过重排 ≤100ms、微信清单复制、934/944 交互单测全绿；`pnpm check:constraints`（U1–U5/U7/U8）全绿；完成 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计 P0/P1 清零（AC-02、AC-03、AC-05、AC-09） |
| T8：桌面端大众点评槽位与门店评价只读驱动 | `apps/desktop-agent` | 新增 `apps/desktop-agent/src/drivers/poi-reviews-scan.driver.ts`（大众点评/抖音门店 POI 基础信息与公开评价只读采集，单次 ≤5 家、复用 `intel-capture-kit.ts`、15min 冷却与风控部分保底）及单测 `poi-reviews-scan.driver.test.ts`；修改 `apps/desktop-agent/src/drivers/registry.ts` 与账号槽位配置（接入 `dianping` 平台槽位） | T1, T4 | 驱动单测覆盖正常采集、风控部分保底、零写操作约束与回执联调通过（AC-04、AC-06） |
