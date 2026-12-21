# 无官网 GEO 三明治获客系统与 GEO 数字员工重构 技术方案

> Feature：934 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-21 二轮审查定稿，L4 风险） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@8051829` | 状态：已通过 L4 复评（可进入编码实施）

[返回需求简报](../BRIEF.md) · [查看供评审代码设计附录](CODE_DESIGN.md)

---

## 需求依据与验收

本方案唯一有效需求与 AC 真源为 [spec/PRD.md](../spec/PRD.md)（`FR-01` ~ `FR-14`、`FR-C01` ~ `FR-C02`、`UI-01` ~ `UI-04`、`BR-01` ~ `BR-10`、`NFR-01` ~ `NFR-05`、`AC-01` ~ `AC-10`）及高保真原型 [spec/prototype/index.html](../spec/prototype/index.html)。

**L4 风险分级与独立评审要求**：本 Feature 涉及四档套餐月度词次配额防穿仓、多租户公开托管域防连坐门禁、935 桌面端执行协议扩展、公众号不可逆群发分级 HITL 与存量数字员工/Skill 迁移，定级 **L4**；方案评审与代码评审须各派发 **3 位独立评审者**（业务契约与回归、隔离/并发/恢复、架构复用/性能/测试可信度），并执行双 UI 门禁（`pnpm check:constraints` + `web-design-guidelines` 离线逐行审计）。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心闭环**：在已验收的 `944 统一线索`、`935 桌面端执行端`、`946 主动托管`、`947 多门店画像`、`976 知识库`、`980 合规闸门`、`948 系统能力包` 与 `945 open_web` 底座上，交付**「诊（双模探针 + 脱敏信源图谱）→ 建（SSR+JSON-LD+llms.txt 活页名片页）→ 铺（合规寄生稿 + 系统内一键发布/群发 + POI 核查）→ 收（强/软归因入池 944 + 词级 ROI 漏斗反哺）」**端到端增长系统，并彻底重构 `geo` 数字员工、5 个生产级 Skill 与 `sys_geo` 能力包。
- **必做范围**：`FR-01` ~ `FR-14`、`FR-C01` ~ `FR-C02`、`UI-01` ~ `UI-04` 全量闭环与 `AC-01` ~ `AC-10` 真机验证。
- **不做范围**：今日头条/小红书/搜狐号/抖音图文自动发布及细分行业精选模板（已登记 `933`）、本地 POI 后台自动修改 RPA、企业自有独立域名 CNAME/SSL 托管、总管家通用轻量意图路由模型。
- **工程硬约束与复用清单**：
  1. **跨域零直查**：GEO 严禁直查/直写 `leads` 及 944 归因规则表，全部经 `packages/core-domains/src/lead/ports.ts` 的 `LeadIngestPort`、`LeadAttributionQueryPort`（本次扩展可选 `sourceChannels` 过滤，按 `attributionModel` 动态匹配 `firstTouchChannel`/`lastTouchChannel`）及新增 `LeadAttributionRuleSyncPort`（同步 `FR-08` 暗号/活码软归因规则）协作（`BR-01`）。
  2. **四重多租户隔离 + 零物理外键**：新建业务表全部强制 `tenant_id`、逻辑外键加索引、全表全列中文 `COMMENT` 与 `FORCE RLS`，并将 `geoSchema` 注册至 `packages/db/src/client.ts` 以纳入 `TENANT_TABLE_REGISTRY` 运行时 SQL 守卫（`geo_source_authority_graph` 除外）；仓储签名强制必填 `tenantId: TenantId`（`TenantTx`）；公开 SSR / 公开留资反查收口为极窄白名单只读 `*Platform(tx: PlatformTx)` 方法，留资写入拿到 `tenantId` 后构造真实系统 `TenantContext`（无外层事务）直调 944 `LeadIngestPort.ingestLead`（由 944 内部先抢 Redis 短锁再自开 `withTenantTransaction`）（`BR-02`/`BR-06`）。
  3. **逾额预校验最前置**：云端探针/成稿先只读预检积分；桌面端真探针（0 扣分 `PLATFORM_ABSORBED`）原子校验并预扣月度词次配额（1 词 1 轮 3 引擎计 1 词次，单槽位有界串行接力调度，整轮 3 引擎全部未发出即失败时原子退还 1 词次）（`BR-04`）。
  4. **托管域防连坐三重门禁（白名单放行）**：复用 `@lingshu/shared` 7 态 `SubscriptionStatus` 白名单（仅 `ACTIVE` / `PENDING_DOWNGRADE` / 未过宽限期的 `GRACE_PERIOD`，且非 `TRIAL`、未超门店收录上限）AND `980 PASS` AND 基础事实四要素完整 AND L2 审批上线 AND 非管理员紧急下线，任一失效即返回 `noindex,nofollow` 并从 `/sitemap.xml`、`/directory` 剔除；管理员紧急下线直接阻断正文返回 `410 Gone`，绝不硬删数据（`BR-03`）。
  5. **双 UI 门禁与五类动作契约**：严格遵循 `.agents/skills/lingshu-ui-ux/SKILL.md`、`docs/design/lingshu-design-v4.html` 及 `a2ui-patterns.md`——零紫色、零裸原生控件、`apps/*` 仅写布局类（U4）、全局零 Drawer（统一居中 Modal，U7）、业务卡禁直调网络（U8）、新增组件登记画廊（U5），任务分解包含 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

采用**模块化单体 + 战术轻量六边形**，将 GEO 核心领域与编排下沉至 `packages/core-domains/src/geo/`，供 `apps/api`、`apps/agent-worker` 与 `apps/job-worker` 共享，避免 `apps/*` 间互引：

```mermaid
flowchart TB
    subgraph Clients["多端接入"]
        C1["C 端用户 / AI 爬虫<br/>{GEO_PUBLIC_BASE_URL}/{tenantSlug}"]
        M1["商家端 web-merchant<br/>/growth/geo & 工作台 A2UI"]
        A1["管理端 web-admin<br/>GEO 托管域风控 & 信源图谱"]
        D1["935 桌面端 desktop-agent<br/>GEO_PROBE & 发布驱动"]
    end

    subgraph ApiHost["apps/api（无状态双端口监听）"]
        SSR["独立公开 SSR 端口 (GEO_PUBLIC_PORT=3010)<br/>/{tenantSlug} · /llms.txt · /sitemap.xml · /directory · /robots.txt"]
        API["主 API 端口<br/>/api/v1/merchant/geo/* · /api/v1/admin/geo/* · /api/v1/public/geo/*"]
        WSS["935 Desktop WSS 网关<br/>hands.dispatch / hands.progress(NEED_HUMAN) / hands.result"]
    end

    subgraph Workers["无状态执行进程"]
        AW["apps/agent-worker<br/>sys_geo 能力包 + 重构 geo 专员 + 5 生产 Skill"]
        JW["apps/job-worker<br/>geo.lifecycle-sweep · geo.desktop-exec-settled · geo.source-graph-rebuild · 946 周期探针"]
    end

    subgraph CoreDomain["packages/core-domains/src/geo（核心领域与服务）"]
        DOM["domain/（纯函数：配额/防连坐门禁/Slug/模板注册表/SSR渲染/降级收敛）"]
        SVC["services/（首诊/词库/双模探针/名片页/寄生分发/POI/ROI/生命周期/治理）"]
    end

    subgraph ReusedInfra["复用底座"]
        LEAD["944 LeadIngestPort & LeadAttributionQueryPort"]
        COMP["980 ComplianceGuardService"]
        KB["947 Store/Profile & 976 KB"]
        BILL["packages/billing (PlanCatalog & PLATFORM_ABSORBED)"]
        PG["PostgreSQL 16 (FORCE RLS)"]
        RD["Redis (SSR 缓存 / 词次预扣 / 限流幂等 / PubSub)"]
    end

    C1 --> SSR
    C1 -->|"留资表单/点击"| API
    M1 --> API
    A1 --> API
    D1 <--> WSS

    SSR --> SVC
    API --> SVC
    AW --> SVC
    JW --> SVC
    SVC --> DOM

    SVC --> LEAD
    SVC --> COMP
    SVC --> KB
    SVC --> BILL
    SVC --> PG
    SVC --> RD
    SVC <--> WSS
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：独立公开 SSR 监听端口（无 `/p/` 前缀）** | 在 `apps/api` 进程内以 `GEO_PUBLIC_PORT`（本地默认 `3010`）启动独立 Fastify 公开 SSR 实例，直出 `/{tenantSlug}`、`/{tenantSlug}/{storeSlug}`、`/{tenantSlug}/llms.txt`、`/robots.txt`、`/sitemap.xml`、`/directory`，复用同一 PG/Redis 连接池 | 代价：多一个监听端口配置；备选为复用主端口加 `/p/` 前缀（违反 `BR-09` 全环境无 `/p/` 契约）或独立新微应用（过度拆分、增加运维成本） | 已与 PRD `BR-09` 对齐 | §2.3.2 |
| **D2：租户生命周期态与月度词次拆表（零双真源）** | 拆分为 `geo_tenant_states`（1 行/租户，存 TRIAL 一次性首诊/试稿计数、PRO→LITE 降级宽限期与保留门店；**订阅到期宽限期直接读 `subscriptions.gracePeriodEnd` 真源，不冗余落库**）与 `geo_monthly_quotas`（`(tenant_id, period_ym)` 存月度桌面端真探针预扣与实耗词次） | 代价：多 1 张极简状态表；备选为合并到月度表会导致跨月降级宽限期（如 12/28 降级、1/4 到期）状态断层；冗余存 `expiry_grace_deadline_at` 会与订阅表发生双真源漂移 | 已按评审修订 | §2.1.1 |
| **D3：SSR 与 `llms.txt` 缓存全走 Redis、零进程内缓存** | 公开 SSR HTML、`llms.txt`、`/sitemap.xml`、`/directory` 仅缓存在 Redis（TTL 300s），合规/收录态变更、Slug 变更及管理端紧急下线**同步执行 Redis `DEL`（双清 HTML + `llms.txt`）+ 失效版本号递增**（≤ 3s 生效），严禁使用进程内内存缓存 | 代价：每次缓存命中多 ~1ms Redis RTT；备选为进程内 LRU 缓存会触犯规则 `07` C3 且难以保证多实例 ≤ 3s 紧急下线 SLA | 已按评审修订 | §2.3.2 |
| **D4：桌面端真探针单槽位有界串行接力 + 统一锁序 + 全败退还** | 按 `probeRunId` 原子预扣 `N` 词次（`N = 本轮词数`，全链路统一锁序：**先锁 `geo_monthly_quotas`、后锁 `geo_probe_runs`** 防 AB-BA 死锁）；遵循 935 单槽位硬约束（`uq_desktop_executions_active_slot`）与 20 条离线队列上限，改为**单槽位在途 ≤ 1 条的串行接力调度**（未派发项留在 `geo_probe_results(PENDING)`，经 935 全终态出口统一入队 `geo.desktop-exec-settled` 推进下一条并触发单词结算）；单词 3 引擎全部终态且均属未发出失败（`NOT_DISPATCHED`/`EXPIRED`/`CANCELLED`）时原子退还 1 词次，`RECONCILE_REQUIRED`/已发出失败/部分成功保留扣减 | 代价：多词探测总耗时由串行接力决定，但彻底规避 `409 DESKTOP_SLOT_BUSY` 与 `429 DESKTOP_QUEUE_FULL`；备选为 3 引擎并行直派会直接撞 935 槽位唯一索引 | 已按评审修订 | §2.3.3 |
| **D5：扩展 935 `HandsWsProgressPayload` 与 `NEED_HUMAN` 原地刷新** | 在 `HandsWsProgressPayload`（含网关 `HandsProgressPayloadSchema`）新增可选 `humanVerifyMedia: { kind: 'QR_CODE_IMAGE', cosKey, expiresAtIso, refreshable }`；`agent_events` 仅持久化租户隔离 `cosKey`（绝不落预签名 URL），API 下发时实时签发 120s URL；新增 `hands.refresh_verify_media` 下行帧（15s 节流）及 `NEED_HUMAN` 原地刷新分支（不续期原 10m `humanDeadlineAt`） | 代价：需同步更新 `packages/shared`、`apps/api` 网关/仓储与 `apps/desktop-agent`；备选为引导老板登录微信后台违反 `BR-07` | 已按评审修订 | §2.1.3 / §2.3.5 |
| **D6：946 新增 `GEO_PERIODIC_PROBE` 托管类型（兼容现有状态枚举）** | 在 `ROUTINE_TYPES` 新增 `GEO_PERIODIC_PROBE` 并更新 `getRoutineKindByType` 归为 `'SCHEDULED'`；PRO→LITE 降级暂停复用现有 `PAUSED_PERMISSION_REVOKED`（附暂停原因 `PLAN_DOWNGRADED`）；执行器对桌面端模式跳过 50 积分准入门槛，改由月度词次预检控制 | 代价：需在 `packages/shared/src/proactive-routine.ts` 与 `proactive-routine.executor.ts` 补分支；备选为复用 `CUSTOM_ROUTINE` 易误伤且会被 50 积分门槛误暂停 | 已按评审修订 | §2.3.3 / §2.3.5 |
| **D7：订阅降级/到期双保险收敛 + 每日滑动窗口图谱重算** | 在 `subscription-lifecycle.jobs.ts` 降级/到期/续费恢复后入队 `geo.lifecycle-reconcile`，同时注册 `geo.lifecycle-sweep`（每 15 分钟）兜底扫宽限期并重读最新订阅自动清理已续费/升级租户的降级态；**MVP 减法**：删去实时 `geo.source-graph-agg` 队列，改为每日定时任务 `geo.source-graph-rebuild` 按近 30/90 天滑动窗口脱敏重算覆盖 `geo_source_authority_graph` | 代价：信源图谱按 T+1 更新（完全满足 `FR-04` 30/90 天统计口径）；备选为实时增量 UPSERT 无法实现时间衰减且多维护一条队列 | 已按评审修订 | §2.3.3 / §2.3.5 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计（迁移 `0051_geo_sandwich_tables.sql`）

全部新建表遵循 `02-database-rls.md`：**零物理外键 DDL**、逻辑外键列建索引（`tenant_id` 前置）、全表全列中文 `COMMENT`、除平台级脱敏表 `geo_source_authority_graph` 外全量开启 `ENABLE/FORCE ROW LEVEL SECURITY` 与 `tenant_isolation` 策略。完整 Drizzle Schema 与索引/RLS 定义见 [CODE_DESIGN.md §1](CODE_DESIGN.md#1-数据库-schema-clientts-守卫注册与-0051-幂等迁移契约)。

```mermaid
erDiagram
    geo_tenant_states ||--o{ geo_monthly_quotas : "tenant_id (逻辑)"
    geo_tenant_states ||--o{ geo_intent_keywords : "tenant_id (逻辑)"
    geo_tenant_states ||--o{ geo_anchor_pages : "tenant_id (逻辑)"
    geo_intent_keywords ||--o{ geo_probe_results : "keyword_id (逻辑)"
    geo_probe_runs ||--o{ geo_probe_results : "probe_run_id (逻辑)"
    geo_anchor_pages ||--o{ geo_anchor_slug_redirects : "anchor_page_id (逻辑)"
    geo_intent_keywords ||--o{ geo_syndicate_contents : "keyword_id (逻辑)"
    geo_tenant_states ||--o{ geo_poi_audits : "tenant_id (逻辑)"

    geo_tenant_states {
        text tenant_id PK "租户ID"
        int trial_diagnosis_used "TRIAL首诊已用次数"
        int trial_draft_used "TRIAL试稿已用次数"
        timestamptz downgrade_grace_deadline_at "PRO降级LITE宽限截止"
        text downgrade_retained_store_id "降级指定保留主力门店ID"
    }
    geo_monthly_quotas {
        text id PK "gmq_主键"
        text tenant_id "租户ID"
        text period_ym "账期YYYY-MM(Asia/Shanghai)"
        int desktop_probe_reserved "预扣词次"
        int desktop_probe_used "已结算词次"
    }
    geo_intent_keywords {
        text id PK "gkw_主键"
        text tenant_id "租户ID"
        text store_id "关联门店ID(可选)"
        text keyword "买单意图词"
        text category "词类枚举"
        jsonb competitor_names "对标竞品名列表"
        text status "ACTIVE|ARCHIVED"
        int priority_order "降级活跃窗口排序"
        timestamptz vanity_flagged_at "虚荣词标记时间"
    }
    geo_probe_runs {
        text id PK "gpr_主键"
        text tenant_id "租户ID"
        text probe_mode "CLOUD_LIGHT|DESKTOP_REAL"
        text trigger_source "COLD_START|MANUAL|PROACTIVE_ROUTINE"
        text status "任务总状态"
        int word_credits_reserved "预扣词次"
        int word_credits_charged "实扣词次"
        int word_credits_refunded "退还词次"
        text idempotency_key "租户级幂等键"
        text request_fingerprint "幂等入参指纹(防同键异参409)"
    }
    geo_probe_results {
        text id PK "gpres_主键"
        text tenant_id "租户ID"
        text probe_run_id "探针批次ID"
        text keyword_id "意图词ID"
        text engine "DOUBAO|DEEPSEEK|YUANBAO|CLOUD_OPEN_WEB"
        text desktop_execution_id "935桌面执行ID"
        text status "PENDING|RUNNING|SUCCEEDED|FAILED|CANCELLED"
        text error_code "失败分类(NOT_DISPATCHED|EXPIRED|RECONCILE_REQUIRED等)"
        boolean word_settled "该词是否已完成词次结算(防重复退/扣)"
        boolean brand_mentioned "是否提及本品牌"
        int brand_rank "推荐顺位(1起)"
        text answer_summary "AI回答结构化摘要(脱敏存证)"
        jsonb cited_domains "引用信源域名数组"
        jsonb cited_urls_json "引用来源链接清单"
        jsonb competitors_mentioned "同场提及竞品名数组"
        text screenshot_cos_key "COS截图路径"
    }
    geo_anchor_pages {
        text id PK "gap_主键"
        text tenant_id "租户ID"
        text store_id "门店ID(单店/主店可空)"
        text tenant_slug "租户根路径Slug"
        text store_slug "分店子路径Slug"
        text city "公开展示城市(供/directory筛选索引)"
        text industry_code "公开行业编码(供/directory筛选索引)"
        text template_code "LOCAL_STORE|B2B_SERVICE|GENERAL"
        text index_state "PREVIEW_NOINDEX|INDEXABLE|BLOCKED_NOINDEX|DOWNGRADED_NOINDEX"
        text compliance_state "PENDING|PASS|REJECTED"
        boolean facts_complete "四要素完整"
        boolean approved_for_publish "已L2审批上线"
        boolean admin_force_offline "管理端强制下线"
        boolean auto_refresh_on_compliance_pass "合规通过自动保鲜(默认false)"
        int snapshot_version "乐观锁版本号(防活页异步保鲜覆盖)"
        jsonb published_snapshot_json "已发布脱敏展示快照"
        jsonb pending_diff_json "活页待确认差异"
        int crawler_hits_30d "近30天滑动窗口爬虫抓取次数"
    }
    geo_anchor_slug_redirects {
        text id PK "gsr_主键"
        text tenant_id "租户ID"
        text anchor_page_id "名片页ID"
        text old_tenant_slug "旧租户Slug"
        text old_store_slug "旧门店Slug"
        text new_tenant_slug "新租户Slug"
        text new_store_slug "新门店Slug"
    }
    geo_syndicate_contents {
        text id PK "gsc_主键"
        text tenant_id "租户ID"
        text keyword_id "目标意图词ID"
        text channel "ZHIHU|BAIJIAHAO|WECHAT_MP|其他"
        text publish_mode "AUTO_PUBLISH|WECHAT_MASS_SEND|WECHAT_DRAFT_ONLY|MANUAL_COPY_PACK"
        text title "稿件标题"
        text summary "稿件摘要(供A2UI审批卡预览)"
        text body_markdown "稿件Markdown正文"
        text cover_cos_key "封面图COS路径(可选)"
        text soft_attribution_code "关联软归因暗号/活码标识(可选)"
        text compliance_state "PENDING|PASS|REJECTED"
        text approval_id "HITL审批ID"
        text desktop_execution_id "935桌面执行ID"
        text publish_status "发布状态机"
        text published_url "已发布外链"
        text idempotency_key "租户级幂等键"
    }
    geo_poi_audits {
        text id PK "gpia_主键"
        text tenant_id "租户ID"
        text store_id "门店ID"
        text platform "AMAP|BAIDU_MAP|DIANPING|DOUYIN_POI"
        text audit_status "CONSISTENT|MISMATCH|NOT_FOUND"
        jsonb diff_items_json "差异字段清单"
        text fix_copy_pack "标准修改文案包"
    }
    geo_source_authority_graph {
        text id PK "gsag_主键(平台级无tenant_id)"
        text industry_code "行业类目编码"
        text engine "AI引擎编码"
        text cited_domain "脱敏引用域名"
        text content_form_tag "内容形态标签"
        int window_days "30或90天窗口"
        int citation_count "累计引用样本数"
        bigint weighted_rank_score "加权顺位分(×10000整数)"
    }
```

**关键索引与约束**：
- `geo_intent_keywords`：部分唯一索引 `(tenant_id, lower(keyword)) WHERE deleted_at IS NULL AND status = 'ACTIVE'`；查询索引 `(tenant_id, status, priority_order ASC)`。
- `geo_probe_runs`：唯一索引 `(tenant_id, idempotency_key)`；状态索引 `(tenant_id, status, created_at DESC)`。
- `geo_probe_results`：逻辑外键索引 `(tenant_id, probe_run_id, word_settled)`、`(tenant_id, keyword_id, created_at DESC)`、`(desktop_execution_id) WHERE desktop_execution_id IS NOT NULL`；局部调度索引 `(tenant_id, status, created_at ASC) WHERE status = 'PENDING'`。
- `geo_anchor_pages`：全局公开路由唯一部分索引 `(lower(tenant_slug), coalesce(lower(store_slug), '')) WHERE deleted_at IS NULL`；租户侧索引 `(tenant_id, store_id)`；公开索引与目录复合索引 `(index_state, city, industry_code, updated_at DESC) WHERE deleted_at IS NULL`。
- `geo_anchor_slug_redirects`：全局 301 查找唯一索引 `(lower(old_tenant_slug), coalesce(lower(old_store_slug), ''))`；变更/改回 Slug 时须在同一事务内全局校验不与任意活跃 `geo_anchor_pages` 或**他租户** `geo_anchor_slug_redirects.old_*` 冲突（防跨租户抢占），改回己方旧 Slug 时删除反向重定向行并压平多跳链（防 301 死循环）。
- `geo_syndicate_contents`：唯一索引 `(tenant_id, idempotency_key)`；索引 `(tenant_id, publish_status, created_at DESC)`、`(desktop_execution_id) WHERE desktop_execution_id IS NOT NULL`。
- `geo_poi_audits`：唯一索引 `(tenant_id, store_id, platform)`。
- `geo_source_authority_graph`：唯一索引 `(industry_code, engine, cited_domain, content_form_tag, window_days)`；排序索引 `(industry_code, engine, window_days, weighted_rank_score DESC)`。

#### 2.1.2 数据流与状态机设计

**核心链路 1：桌面端真探针单槽位有界串行接力、935 终态桥接与全败退还状态机（满足 `BR-04` / 规则 `06` / `09`）**

```mermaid
sequenceDiagram
    participant M as 商家 / 946定时任务
    participant S as GeoProbeService
    participant Q as PG 配额账本(统一锁序)
    participant H as 935 DesktopHandsGateway
    participant D as 桌面端 GEO_PROBE 单槽位
    participant J as geo.desktop-exec-settled

    M->>S: 触发桌面端真探针 (keywords[1..K], idempotencyKey)
    S->>Q: 1. 幂等/指纹校验(同键异参409) + 先锁 geo_monthly_quotas 预扣 K 词次 (0积分)
    alt 配额不足
        Q-->>M: 400 GEO_PROBE_QUOTA_EXCEEDED (COPY-07，不建任务/不派发)
    else 预扣成功
        S->>S: 落库 geo_probe_runs(RUNNING) + 3K 条 geo_probe_results(PENDING, word_settled=false)
        S->>H: 2. 事务外仅派发队首 1 条 PENDING (单槽位在途≤1，防 409/429；异常即落 FAILED(NOT_DISPATCHED) 并触发结算)
        alt 桌面端在线
            H->>D: WSS hands.dispatch (GEO_PROBE)
            D-->>H: hands.ack → RUNNING
        else 桌面端离线
            H-->>S: QUEUED_OFFLINE (仅首条入 935 24h 队列，其余留 geo_probe_results PENDING 接力，返回 COPY-05)
        end
        opt 遇登录过期/验证码
            D-->>H: hands.progress(NEED_HUMAN)
            H-->>M: SSE card/state_updated 引导本机接管恢复
        end
        H->>J: 3. 935 全终态出口(hands.result / sweeper超时过期 / 取消 / 解绑)统一入队幂等任务
        J->>S: onDesktopExecutionSettled(desktopExecutionId, terminalStatus)
        S->>Q: 4. 统一锁序(先锁 geo_monthly_quotas → 再锁 geo_probe_runs)校验单词 3 引擎全终态
        Note over S,Q: EXPIRED/CANCELLED/NOT_DISPATCHED 归未发出失败(全3项均未发出则退1词次)<br/>SUCCEEDED/FAILED_AFTER_DISPATCH/RECONCILE_REQUIRED 保留扣减
        S->>H: 5. 推进同租户/同批次下一条 PENDING 接力派发
    end
```

**核心链路 2：微信公众号系统内一键群发 + `NEED_HUMAN` 扫码验证恢复（满足 `BR-05` / `BR-07`）**

1. **起草与合规**：`GeoSyndicateService.generateDraft` 先只读预检积分余额 → 读取平台信源图谱 + 947/976 事实 → 生成稿件并强制调用 `980 ComplianceGuardService.checkFields`；若被拦截返回 `compliance_rewrite` 单卡，严禁进入审批或派发。
2. **权限与审批**：`store_operator`（无 `content.publish`）仅可起草并提交审批；`tenant_owner` / `store_manager` 在工作台 `geo_publish_approval_card` 看到 `COPY-04`（不可撤回提示 + 今日剩余群发次数 + 合规通过；今日剩余群发次数按「租户当日已提交 `WECHAT_MASS_SEND` 次数对比公众号账号日限额，订阅号默认 1 次/日、服务号 4 次/月，优先采信桌面端最近上报值，未知时明确标注“以微信后台实扣为准”」计算），默认主按钮「确认正式群发」（`WECHAT_MASS_SEND`）、次选项「仅存草稿」（走 `HITL_DECISION` `decision='APPROVED_WITH_EDITS'` + `edits: { publishMode: 'WECHAT_DRAFT_ONLY' }`），支持行内微调（提交 `APPROVED_WITH_EDITS` 时后端强制重跑 980 合规检查）。
3. **执行与扫码恢复**：审批通过后通过 935 派发 `wechat_mp.article`；若微信官方弹出管理员扫码验证，桌面端截取验证二维码上传租户隔离 COS（`tenants/{tenantId}/desktop/verify/{yyyyMM}/{fileId}.png`，服务端强校验 `cosKey` 必须以 `tenants/${tenantId}/desktop/verify/` 开头），发送 `hands.progress(stage='NEED_HUMAN', humanVerifyMedia={ kind:'QR_CODE_IMAGE', cosKey, expiresAtIso, refreshable:true })`；网关 `HandsProgressPayloadSchema` 显式放行 `humanVerifyMedia`，`agent_events` **仅持久化 `cosKey`（严禁落预签名 URL 或明文打印）**，API 下发 SSE `card/state_updated` 时实时签发 120s 预签名 URL 供审批卡原地渲染；二维码过期时老板点击「刷新二维码」走 `DIRECT_API` `desktop.refresh_verify_media`（15s Redis 节流），服务端通过 `sendLocalRpc` 下发 `hands.refresh_verify_media` 帧通知桌面端重截；桌面端再次上报 `hands.progress(NEED_HUMAN)` 时走 `NEED_HUMAN` 原地刷新分支（允许 `WHERE status IN ('RUNNING', 'NEED_HUMAN')`，仅更新 `humanVerifyMedia` 而**不续期原 10 分钟 `humanDeadlineAt`**）；扫码成功后桌面端自动完成群发并经 935 终态出口入队 `geo.desktop-exec-settled` 回传 `publishedUrl`。

**核心链路 3：公开名片页防连坐三重门禁（白名单）与强归因防刷（满足 `BR-01` / `BR-03` / `NFR-01` / `NFR-02`）**

- **门禁计算纯函数与读路径隔离**：`evaluateAnchorIndexability(page, tenantEntitlements)` 复用 `@lingshu/shared` 的 7 态 `SubscriptionStatus` 实行**严格白名单放行**（仅 `ACTIVE`、`PENDING_DOWNGRADE` 或未过 `subscriptions.gracePeriodEnd` 的 `GRACE_PERIOD` 且非 `TRIAL` 才可继续，含 `INACTIVE` 在内其余状态一律 `noindex,nofollow`），并输出 `servePublicBody: boolean`（`adminForceOffline=true` 时为 `false`，SSR 与 `llms.txt` 均直接返回 **`410 Gone`** 安全占位 + `X-Robots-Tag: noindex, nofollow`，彻底阻断违规正文）。公开 SSR 与公开留资反查收口为极窄只读 `*Platform(tx: PlatformTx)` 方法（仅投影白名单公开列，绝不返回 `draft_snapshot_json`/`pending_diff_json`/`admin_offline_reason`），符合 `FORCE RLS` 与门禁 T2。每次变更事务提交后**同步 `DEL` HTML + `llms.txt` 双缓存并 `INCR ls:sys:geo:index_ver`**（≤ 3s 生效）。
- **公开留资防刷与软归因同步**：`POST /api/v1/public/geo/leads` 入口执行三层防护：① 经只读 `*Platform` 反查名片页归属，若 `admin_force_offline=true` 或租户订阅处于 `FROZEN_READONLY`/`ARCHIVED`/`INACTIVE` 直接返回 `410/404` 拒绝落库；② 先调用 944 领域纯函数 `normalizeLeadPhone(phone)` 规范化手机号并计算 `phoneHash = sha256(normalizedPhone)`，再执行 Redis 三维滑动窗口限流（单 IP 5 次/分钟 + 单设备指纹 3 次/10 分钟 + `(anchorPageId, phoneHash)` 3 次/10 分钟）；③ 拿到 `tenantId`/`storeId` 后，按真实 `TenantContext` 契约构造系统上下文（`{ traceId, tenantId: page.tenantId, userId: SYSTEM_GEO_USER_ID, role: 'tenant_owner', storeId: page.storeId ?? undefined }`，以满足 `assertLeadStoreAccess`），**不套外层事务**直接调用 944 `LeadIngestPort.ingestLead(systemCtx, input)`（由 944 内部先抢 Redis 短锁再开 `withTenantTransaction`，携带确定性幂等键 `geo_lead:{tenantId}:{geoPageId}:{phoneHash}:{10minBucket}` 与 `sourceChannel: 'GEO_PAGE'`），绝不直写 `leads` 表。对于 `FR-08` 暗号/活码软归因，通过新增的 944 `LeadAttributionRuleSyncPort` 同步归因规则，严守 `BR-01`。

#### 2.1.3 接口设计（严格三域物理隔离）

##### A. 公开托管 SSR 端（`GEO_PUBLIC_PORT`，全环境无 `/p/` 前缀）

| 路径 | 方法 | 响应类型与缓存/门禁策略 |
|---|---|---|
| `/robots.txt` | GET | `text/plain`；允许主流搜索与 AI 爬虫，声明 `Sitemap: {GEO_PUBLIC_BASE_URL}/sitemap.xml` |
| `/sitemap.xml` | GET | `application/xml`；仅包含 `index_state = 'INDEXABLE'` 的名片页 URL（`LIMIT 50000` 硬上界，超限时切换 Sitemap Index 分片），Redis 缓存 300s（版本键主动失效） |
| `/directory` | GET | `text/html`；城市/行业公开合规名录聚合页（分页 `?city=&industry=&page=`，命中 `(index_state, city, industry_code, updated_at DESC)` 索引），仅列 `INDEXABLE` 商家可读名与入口链接，零内部 ID |
| `/{tenantSlug}` | GET | `text/html`；**先查活跃 `geo_anchor_pages`、未命中再查 `geo_anchor_slug_redirects` 返回 `301`**，均未命中返回 `404`；`admin_force_offline=true` 直接返回 `410 Gone` 安全占位 + `X-Robots-Tag: noindex, nofollow`；其余按 `index_state` 输出 `index,follow` 或 `noindex,nofollow`（含 `X-Robots-Tag` 头）+ `Schema.org/JSON-LD`（全量 HTML 实体转义与 JSON-LD `<` → `\u003c` 防 XSS）；识别爬虫 UA 异步递增当日 Redis 桶 |
| `/{tenantSlug}/llms.txt` | GET | `text/plain; charset=utf-8`；结构化纯文本事实块（零私有切片/内部 ID），Redis 独立键缓存；`admin_force_offline=true` 返回 `410 Gone` + `X-Robots-Tag: noindex, nofollow`；其余未过门禁返回 `X-Robots-Tag: noindex, nofollow` |
| `/{tenantSlug}/{storeSlug}` & `/{tenantSlug}/{storeSlug}/llms.txt` | GET | 同上，多门店子页（PRO+） |

##### B. 公开免登录 API（`/api/v1/public/geo/*`）

| 接口 | 方法 | 关键入参 / 防护 | 返回 / 行为 |
|---|---|---|---|
| `/api/v1/public/geo/leads` | POST | `{ anchorPageId, customerName, phone, note?, referrerEngine?, intentTag?, deviceFingerprint }`；先 `normalizeLeadPhone(phone)` + IP/指纹/`(anchorPageId, phoneHash)` 三维限流 + 10 分钟幂等键 | 仅允许未删除、未强制下线且订阅非 `FROZEN_READONLY`/`ARCHIVED`/`INACTIVE` 的名片页；拿 `tenantId` 后构造真实系统 `TenantContext`（无外层事务）直接调用 `LeadIngestPort.ingestLead(systemCtx, input)`（`sourceChannel='GEO_PAGE'`），返回 `{ accepted: true, deduped: boolean }` |
| `/api/v1/public/geo/events` | POST | `{ anchorPageId, eventType: 'WECOM_QR_OPEN' \| 'PHONE_CALL_CLICK', referrerEngine?, intentTag? }`；IP 限流 | 异步记录转化意图点击计数，返回 `204` |

##### C. 商家端 API（`/api/v1/merchant/geo/*`，强制 `TenantContext` + RBAC）

| 接口 | 方法 | 权限要求 | 核心能力与前置门禁 |
|---|---|---|---|
| `/overview` | GET | `lead.view` | 顶部 KPI（提及率、月度词次用量、30 天 AI 读取次数、944 归因线索数与 PRO+ 成交额）+ 降级宽限期态 |
| `/diagnosis/cold-start` | POST | `content.generate` | 最前置预检 TRIAL 次数/积分；支持极空态 3 字段补填（`storeName/mainBusiness/city`）；执行首诊并返回诊断报告与预览页 ID |
| `/keywords` | GET / POST | `lead.view` / `content.generate` | 意图词列表（含三引擎顺位与 944 词级 ROI 漏斗）与新增（最前置校验套餐词位上限） |
| `/keywords/:id` | PATCH | `content.generate` | 编辑意图词文案、词类、对标竞品列表与优先级排序（覆盖 `FR-02`，同租户唯一校验） |
| `/keywords/:id/eliminate` | POST | `content.generate` | 归档虚荣词并立即释放词位配额（支持可选传入替换新词） |
| `/probes/run` | POST | `content.generate`（桌面端另须 `desktop.operate`） | 发起云端或桌面端探针（最前置预检 + 原子预扣词次 + 离线提示/24h 队列） |
| `/probes/results/:id/evidence` | GET | `lead.view` | 获取真实搜店回答摘要、引用信源与 COS 截图短效签名 URL |
| `/anchor-pages` | GET / POST | `lead.view` / `content.generate` | 名片页列表与生成/编辑（Slug 保留字校验 + 301 记录 + 980 预检） |
| `/anchor-pages/:id/publish` | POST | `content.publish` | L2 确认上线或确认活页同步（校验四要素 + 980 PASS + 套餐门店上限；`store_operator` 403） |
| `/anchor-pages/:id/settings` | PATCH | `content.publish` | 切换 `autoRefreshOnCompliancePass`（默认 false，限 owner/manager） |
| `/syndicate/generate` | POST | `content.generate` | 按失分词 + 信源图谱 + 947/976 事实生成合规稿并过 980 检查 |
| `/syndicate/:id/publish` | POST | `content.publish` | 触发知乎/百家号/公众号系统内发布或群发（`store_operator` 403，强制 L2 HITL + 980 PASS） |
| `/syndicate/:id/backlink` | POST | `content.generate` | 非自动渠道回填已发布外链 URL（同时注册为 A2UI `DIRECT_API` `geo.submit_backlink`） |
| `/poi-audits` & `/poi-audits/run` & `/poi-audits/:id/resolve` | GET / POST | `lead.view` / `content.generate` | 本地 4 平台 POI 一致性体检清单、发起体检与勾选已修改 |
| `/downgrade/retain-store` | POST | `billing.manage` 或 `store.manage`（仅 `tenant_owner`） | PRO→LITE 宽限期内指定保留 1 家主力门店，其余分店立即切回 `DOWNGRADED_NOINDEX` |

##### D. 管理端 API（`/api/v1/admin/geo/*`，强制 `PlatformTx` + 管理员 RBAC）

| 接口 | 方法 | 权限要求 | 核心能力 |
|---|---|---|---|
| `/anchor-pages` | GET | `admin.overview.read` | 托管名片页治理列表（返回商家可读名、门店可读名、`tenantSlug`、套餐、收录态、合规态、30d 抓取量） |
| `/anchor-pages/:id/force-offline` | POST | `admin.compliance.manage` | 紧急强制下线（落库 `BLOCKED_NOINDEX` + 同步失效 Redis 缓存 ≤ 3s + 写审计日志 + 通知租户） |
| `/source-graph` | GET | `admin.overview.read` | 平台脱敏信源权重图谱查询（按 `industryCode`、`engine`、`windowDays` 过滤，断言响应零租户隐私字段） |

##### E. 跨模块契约最小扩展

1. **944 `LeadAttributionQueryPort` 与 `LeadAttributionRuleSyncPort`**（`packages/core-domains/src/lead/ports.ts` + `packages/shared/src/lead.ts`）：
   - 在 `packages/shared/src/lead.ts` 补导出 `export type LeadSourceChannelCode = z.infer<typeof LeadSourceChannelCodeSchema>;`；
   - `LeadAttributionQueryInput` 新增可选 `sourceChannels?: readonly LeadSourceChannelCode[]`；`lead.repository.ts:aggregateAttributionSummary` 跟随 `attributionModel` 动态选择列：`const channelCol = isLast ? leads.lastTouchChannel : leads.firstTouchChannel; baseConds.push(inArray(channelCol, [...filter.sourceChannels]));`；
   - 新增 `LeadAttributionRuleSyncPort`（`upsertSoftAttributionRule` / `disableSoftAttributionRule`），供 `FR-08` 同步名片页/寄生稿的暗号与活码软归因规则至 944，严守 `BR-01` 不直写 944 表。
2. **935 `HandsWsProgressPayload` 与下行刷新帧**（`packages/shared/src/agent-durable.ts` + `apps/api/src/modules/desktop/desktop-wss.gateway.ts`）：新增可选 `humanVerifyMedia?: { kind: 'QR_CODE_IMAGE'; cosKey: string; expiresAtIso: string; refreshable: boolean }` 并同步更新网关 `HandsProgressPayloadSchema`；新增 `hands.refresh_verify_media` 服务端下行帧；扩展 `actionCode` 联合类型纳入 `geo.probe.doubao`、`geo.probe.deepseek`、`geo.probe.yuanbao`、`baijiahao.article`、`wechat_mp.article`。
3. **A2UI 契约**（`packages/shared/src/a2ui-catalog.ts` & `a2ui-actions.ts`）：
   - `ALLOWED_MERCHANT_ROUTE_PREFIXES` 新增 `'/growth'`；
   - `A2UI_BUSINESS_COMPONENTS` 新增 `geo_diagnosis_card`、`geo_anchor_sync_card`、`geo_publish_approval_card`；
   - `A2UI_DIRECT_API_KEYS` 新增 `geo.submit_backlink`、`desktop.refresh_verify_media`；
   - `LIQUID_INSPECT_MODAL_KINDS` 新增 `geo_probe_evidence`、`geo_anchor_preview`。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `GEO_PUBLIC_BASE_URL` | 全环境托管名片页公开根地址（无 `/p/` 前缀），用于生成名片页链接、`/robots.txt`、`Sitemap` 与 301 目标 | 本地默认 `http://localhost:3010`；`NODE_ENV=production` 缺失时**启动期 Fail-Fast 报错** | 服务启动时 |
| `GEO_PUBLIC_PORT` | `apps/api` 内置公开 SSR 监听端口（于 `apps/api/src/config/env.ts` 解析；`server.ts` 优雅停机须先排空主 API 与公开 SSR 双端口，再关闭共享 PG Pool / Redis） | 默认 `3010`（测试模式使用 Fastify `inject()` 或传 `GEO_PUBLIC_PORT=0` 随机端口防冲突） | 服务启动时 |

### 2.3 分模块详细设计

#### 2.3.1 四档套餐配额、计费口径对齐与防穿仓（`packages/billing` + `packages/core-domains/src/geo/domain/geo-quota.ts`）

- 在 `packages/billing/src/domain/plans.ts` 中为四档 `PlanSpec` 补充 `geo` 权益结构（SSOT）：
  - `TRIAL`：`maxIndexedStores: 0`, `maxIntentKeywords: 5`, `monthlyDesktopProbeWords: 0`, `trialDiagnosisLimit: 1`, `trialDraftLimit: 1`, `poiAuditScope: 'NONE'`, `allowAutoRoutine: false`, `allowFullRoiFunnel: false`, `allowAutoPublish: false`
  - `LITE`：`maxIndexedStores: 1`, `maxIntentKeywords: 15`, `monthlyDesktopProbeWords: 30`, `poiAuditScope: 'PRIMARY_STORE'`, `allowAutoRoutine: false`, `allowFullRoiFunnel: false`, `allowAutoPublish: true`
  - `PRO`：`maxIndexedStores: 10`, `maxIntentKeywords: 60`, `monthlyDesktopProbeWords: 300`, `poiAuditScope: 'ALL_STORES'`, `allowAutoRoutine: true`, `allowFullRoiFunnel: true`, `allowAutoPublish: true`
  - `ENTERPRISE`：`maxIndexedStores: 1000`（无限口径上界）, `maxIntentKeywords: 300`, `monthlyDesktopProbeWords: 2000`, `poiAuditScope: 'ALL_STORES'`, `allowAutoRoutine: true`, `allowFullRoiFunnel: true`, `allowAutoPublish: true`
- **词次表与积分中心解耦及订阅生效机制**：
  - `geo_monthly_quotas` 与积分中心五表（`credit_accounts`/`credit_buckets`/`credit_holds`/`credit_ledger`）**完全解耦**：积分中心管通用能量点资产（含月赠能量点、充值加油包、结转、`CLOUD_LIGHT` 付费云端探针与 LLM 成稿）；`geo_monthly_quotas` 仅作桌面端真探针（0 积分、不结转、不单卖加油包）的按月用量计数器。
  - **订阅后无需单独跑词次发放任务**：四档月度词次上限固化在 `PLAN_CATALOG[planCode].geo.monthlyDesktopProbeWords`，订阅激活或途中升降级时实时读取当前套餐上限；当月首次触发真探针时 `lockOrCreateMonthlyQuota` 自动懒创建 `(tenant_id, period_ym)` 行（东八区 `YYYY-MM`，换自然月自动清零重算，升级即时提额，降级即时收紧）。
- **计费口径与既有 `geo.probe` 对齐（`BR-04`）**：
  - 既有 `packages/billing/src/domain/catalog-seed-data.ts` 中的 `geo.probe`（`FIXED_POINTS: 5`）明确专用于 **`CLOUD_LIGHT` 付费云端探针**（由 945 `open_web` + LLM 构成，先只读预检积分余额）；
  - **`DESKTOP_REAL` 桌面端真探针**使用新增 `geo.desktop_probe`（`PLATFORM_ABSORBED` 0 积分，不消耗用户积分），严格受 `geo_monthly_quotas` 月度词次账本控制；
  - **`TRIAL` 首次免费首诊（`trial_diagnosis_used === 0`）与首次免费试稿（`trial_draft_used === 0`）** 明确按 `PLATFORM_ABSORBED`（0 积分，不扣减 TRIAL 赠送能量点）放行，通过 `geo_tenant_states` 行锁原子递增计数防止并发超领，保障零余额 TRIAL 商家完整走通 `AC-01`；二次触发首诊/试稿直接返回 403 升级引导。
- **原子预扣、防同键异参与统一锁序退还**：桌面端真探针在 `GeoProbeService` 中以 `TenantTx` 校验 `idempotency_key` 与 `request_fingerprint`（同键同参幂等返回，同键异参返回 `409 IDEMPOTENCY_CONFLICT`）；全链路严格遵守统一锁序——**先锁 `geo_monthly_quotas`（`INSERT ... ON CONFLICT DO NOTHING` + `SELECT ... FOR UPDATE`），再锁/写 `geo_probe_runs`**（彻底杜绝 AB-BA 死锁）。校验 `desktop_probe_reserved + desktop_probe_used + requestedWords <= planLimit` 后递增 `desktop_probe_reserved` 并写入 `geo_probe_runs` + `3×K` 条 `geo_probe_results(PENDING, word_settled=false)`。事务外仅派发队首 1 条至 935；若派发异常立即落 `FAILED(NOT_DISPATCHED)` 并触发结算。每个词的 3 引擎全部终态后，经统一锁序检查 `word_settled === false`：若 3 引擎均属未发出失败（`NOT_DISPATCHED` / `EXPIRED` / `CANCELLED`），释放 `reserved` 并递增 `word_credits_refunded`；若含 `SUCCEEDED` / `FAILED_AFTER_DISPATCH` / `RECONCILE_REQUIRED`，则将 `reserved` 转为 `used` 并标记 `word_settled = true`。

#### 2.3.2 托管名片页 SSR、防连坐门禁、Slug 防抢占与活页保鲜（`packages/core-domains/src/geo/` + `apps/api/src/modules/geo/`）

- **声明式行业模板注册表与 XSS/JSON-LD 防护**：`GeoIndustryTemplateRegistry` 内置 `LOCAL_STORE`（`LocalBusiness`）、`B2B_SERVICE`（`Organization`）、`GENERAL`（兜底），定义字段映射与可选增强区块清单。渲染器严格执行**零编造弹性规则**（无 947/976 溯源数据或商家编辑数据时不输出对应 DOM 节点），并对所有动态文本执行 HTML 实体转义，对 `<script type="application/ld+json">` 序列化结果强制转义 `<` → `\u003c`、`>` → `\u003e`、`&` → `\u0026`、`\u2028` / `\u2029`，彻底阻断 XSS 与脚本标签逃逸。
- **Slug 唯一性、跨租户防抢占与 301 防环**：创建或修改 Slug 时，在事务内执行全局串行校验（`PlatformTx` 只读冲突检测 + 唯一索引兜底）：① 不得命中 `geo_anchor_pages` 任意未删除记录；② 不得命中**他租户** `geo_anchor_slug_redirects.old_*`（防租户 B 抢占租户 A 旧 Slug 劫持流量）；③ 若租户改回**己方**历史旧 Slug，先删除对应反向重定向行并压平多跳链（`A→B→C` 压平为 `A→C, B→C`），严防 301 死循环。公开 SSR 查找顺序严格为「**先查活跃 `geo_anchor_pages`，未命中再查 `geo_anchor_slug_redirects`**」。
- **活页联动与乐观锁防覆盖（`FR-07`）**：在 947 `StoreService.updateStore` / `AgentMemoryService.upsertBusinessProfile` 与 976 `kb.ingest-document` 完成钩子中，异步入队 `geo.anchor-freshness-check`（`ASYNC_WORKLOAD`）。Job 读取快照时记录 `snapshot_version`；生成差异与 980 预检后，在 `SELECT ... FOR UPDATE` 内校验 `snapshot_version` 未变化且 `admin_force_offline === false` 并重跑 `evaluateAnchorIndexability`：若版本号已变说明期间发生手动编辑或管理员下线，安全放弃覆盖避免竞态；若 `auto_refresh_on_compliance_pass === false` 或 `980 !== PASS`，写入 `pending_diff_json` 并推送工作台活页保鲜通知卡；仅当开关为 `true` 且 `980 === PASS` 时原子递增 `snapshot_version`、更新 `published_snapshot_json` 并双清 Redis 缓存。
- **缓存键、紧急下线与 30 天滑动窗口爬虫统计**（统一登记至 `packages/shared/src/tenant.ts` 的 `RedisKeys`）：
  - HTML 单页缓存：`ls:sys:geo:ssr:v1:{tenantSlug}:{storeSlug|root}`（TTL 300s）
  - `llms.txt` 单页缓存：`ls:sys:geo:llms:v1:{tenantSlug}:{storeSlug|root}`（TTL 300s）
  - 索引版本键：`ls:sys:geo:index_ver`（`/sitemap.xml` 与 `/directory` 缓存键均拼入该版本号；每次 `INDEXABLE` 集合变更、Slug 变更或管理端紧急下线同步 `DEL` 新/旧 Slug 的 HTML + `llms.txt` 双键并 `INCR index_ver`，确保 ≤ 3s 生效）。
  - 30 天滑动窗口爬虫统计：识别爬虫 UA 后向按日分桶 Hash 执行 `HINCRBY ls:sys:geo:crawler_hits:{yyyyMMdd} {anchorPageId} 1`（每桶 TTL 35 天），由 `geo.crawler-stats-flush`（每 15 分钟，带 `createRedisLock` + `checkpoint('remote')` + 游标分页 + 单页异常隔离）汇总近 30 天桶值刷回 `geo_anchor_pages.crawler_hits_30d`，避免历史累计永不衰减扭曲降级选店。

#### 2.3.3 双模探针、935 桌面端驱动、全终态桥接与每日信源图谱（`apps/desktop-agent` + `apps/job-worker`）

- **单槽位有界串行接力与 935 全终态出口桥接**：因 935 `uq_desktop_executions_active_slot` 限定单槽位同时仅允许 1 条活跃执行且 `OFFLINE_QUEUE_MAX_PER_DEVICE = 20`，`GeoProbeService` 将全部 `3×K` 任务落库为 `geo_probe_results(PENDING)`，**每次仅向 `GEO_PROBE` 槽位派发 1 条队首任务**（claim 时原子切至中间态 `DISPATCHING` 防双 claim，派发异常落 `NOT_DISPATCHED` 后经队列异步结算接力避免同步递归打穿整批）；在 935 全部终态出口（WSS `hands.result`、sweeper 超时/`EXPIRED`、人工取消 `CANCELLED`、设备解绑）统一入队幂等 BullMQ 任务 `geo.desktop-exec-settled`（支持以 `desktop_execution_id` 主查、`args_json.probeResultId` 兜底反查防崩溃漏绑），驱动 `GeoProbeService` 完成单词结算并推进下一条 `PENDING` 接力派发，同时驱动 `GeoSyndicateService` 回填 `published_url`。
- **桌面端新增 5 个驱动**（注册于 `apps/desktop-agent/src/drivers/registry.ts`，WSS 客户端入口 `apps/desktop-agent/src/main/wss-client.ts`）：
  - `geoProbeDoubaoDriver`（`geo.probe.doubao`）、`geoProbeDeepSeekDriver`（`geo.probe.deepseek`）、`geoProbeYuanbaoDriver`（`geo.probe.yuanbao`）：运行在 `GEO_PROBE` 指纹槽位，真实发起提问并采集完整回答、引用信源链接与页面截图上传 COS；遇登录过期/验证码发 `hands.progress(NEED_HUMAN)`。
  - `baijiahaoArticleDriver`（`baijiahao.article`）、`wechatMpArticleDriver`（`wechat_mp.article`）：运行在 `CONTENT_PUBLISH` 槽位；其中 `wechat_mp.article` 支持 `publishMode: 'WECHAT_MASS_SEND' | 'WECHAT_DRAFT_ONLY'`，遇管理员扫码验证自动截二维码上传 COS 并通过 `humanVerifyMedia` 推回工作台，监听 `hands.refresh_verify_media` 下行帧重截。
- **脱敏信源图谱（`FR-04`，MVP 减法）**：删除实时 `geo.source-graph-agg` 队列与增量 Handler，合并为每日定时任务 `geo.source-graph-rebuild`（注册于 `system_maintenance`，带 `createRedisLock`、`checkpoint('remote')` 与游标分页），按近 30 天与 90 天真实滑动窗口扫描 `geo_probe_results`（仅提取 `{ industryCode, engine, citedDomain, contentFormTag, brandRank }`，**严格剥离 `tenantId`、品牌名、地址、正文与 URL query**），脱敏重算并原子覆盖更新 `geo_source_authority_graph`（`weighted_rank_score` 采用 `BIGINT` 整数微权，无浮点），兼顾时间衰减准确性与最少队列复杂度。

#### 2.3.4 `geo` 数字员工、5 个生产级 Skill 与 `sys_geo` 能力包（`apps/agent-worker` + `packages/db/src/seeds/`）

- **`sys_geo` 能力包**（`apps/agent-worker/src/system-packs/sys-geo.pack.ts`）：注册到 `assembleWorkerSystemPacks` 并在 `packages/shared/src/system-capability-pack.ts` 登记 `growth_geo` 深链，提供 7 个原子工具：
  1. `geo_cold_start_diagnose`（`TRIAL+`，`content.generate`，总管家可直调；**TRIAL 首诊时一体生成 `PREVIEW_NOINDEX` 预览名片页并返回其 ID**，无需 TRIAL 用户额外调用 `LITE+` 的建页工具）
  2. `geo_overview_query`（`TRIAL+`，`lead.view`，只读战报与词库查询，总管家可直调）
  3. `geo_trigger_probe`（`LITE+`，`content.generate`；桌面端另校验 `desktop.operate`）
  4. `geo_draft_anchor_page`（`LITE+`，`content.generate`；上线走 L2 HITL `geo_anchor_sync_card`）
  5. `geo_draft_syndicate_content`（`TRIAL+` 试写 1 篇 / `LITE+` 正式；发布走 L2 HITL `geo_publish_approval_card`）
  6. `geo_run_poi_audit`（`LITE+`，`content.generate`）
  7. `geo_roi_funnel_query`（`LITE+`，`lead.view`，按套餐裁剪 PRO+ 词级明细）
- **旧占位 Skill 零残留迁移（`BR-10`）**：在 `0051_geo_sandwich_tables.sql` 附带幂等数据迁移 SQL + `seedOfficialAgentSkills` 逻辑：
  - 将旧 3 个占位 Skill 禁用归档：`UPDATE agent_skills SET enabled = FALSE, updated_at = NOW() WHERE skill_code IN ('geo_keyword_layout', 'geo_local_qa', 'geo_exposure_audit')`（`agent_skills` 无 `status` 列，保持 `deleted_at IS NULL` 供历史会话只读展示）；
  - `tenant_agent_bindings`（`assigned_skill_codes`、`pinned_skill_codes`）与 `agent_preset_versions`（`bound_skill_codes`、`featured_skill_codes`）均为 `jsonb` 列，统一使用 `jsonb_array_elements_text` + `jsonb_agg` 幂等重建替换旧 3 码为 5 个新 Skill（`geo_ai_diagnosis`、`geo_anchor_page_architect`、`geo_syndicate_content_writer`、`geo_intent_keyword_strategy`、`geo_poi_consistency_audit`）；其中 `pinned_skill_codes` 仅移除旧 3 码并在不足 2 席时按序补齐至**最多 2 席**（严守 2 席置顶上限不变量）。

#### 2.3.5 订阅降级与到期收敛（`FR-12` / `BR-08`）

- **PRO → LITE 降级**：
  1. 检测到 `INDEXABLE` 门店数 > 1 时，在 `geo_tenant_states` 写入 `downgrade_grace_deadline_at = now + 7d`，发送工作台顶部通知（`COPY-06`）。
  2. 同步暂停该租户所有 `GEO_PERIODIC_PROBE` 类型的 946 定时任务（保留配置，状态置 `PAUSED_PERMISSION_REVOKED` 并记录 `pauseReason = 'PLAN_DOWNGRADED'`）；同时在 `packages/shared/src/proactive-routine.ts` 更新 `getRoutineKindByType` 将 `GEO_PERIODIC_PROBE` 归为 `'SCHEDULED'`，在 `proactive-routine.executor.ts` 对桌面端模式跳过 50 积分准入门槛、改由月度词次预检控制。
  3. 超额意图词（> 15 词）不删除，`geo_intent_keywords` 按 `priority_order ASC, created_at ASC` 仅前 15 个 `ACTIVE` 词允许参与手动探针，禁止新增新词。
  4. 宽限期内 `tenant_owner` 调用 `/downgrade/retain-store` 指定 1 家主力店，或 7 天超时由 `geo.lifecycle-sweep`（带 `createRedisLock`、`checkpoint('remote')`、游标分页与单租户 `try/catch` 隔离）按「近 30 天 944 归因线索数优先、同分按 30 天滑动窗口 `crawler_hits_30d` 次之」自动选出 1 家，其余门店切回 `DOWNGRADED_NOINDEX` 并同步双清 Redis 缓存。
- **订阅到期 / 续费与升级自愈**：不冗余存储 `expiry_grace_deadline_at`，直接读取 `subscriptions.status` 与 `subscriptions.gracePeriodEnd` 真源。进入 `FROZEN_READONLY` / `ARCHIVED` / `INACTIVE` 或 `GRACE_PERIOD` 超出 `gracePeriodEnd` 时，`geo.lifecycle-sweep` 将全部名片页切回 `DOWNGRADED_NOINDEX` 并清缓存；若 `lifecycle-reconcile` 或 `lifecycle-sweep` 重读最新订阅发现租户已续费或升级回 `PRO`/`ENTERPRISE`（`ACTIVE`），自动清除 `downgrade_grace_deadline_at` 与 `downgrade_retained_store_id` 防止误降级，并支持商家一键恢复原收录态。

#### 2.3.6 前端双轨工作台与管理端风控视图（`packages/ui` + `apps/web-merchant` + `apps/web-admin`）

- **商家端路由与导航**：在 `apps/web-merchant/src/router/routes.tsx` 激活 `/growth`（移除 `comingSoon: true`）；`apps/web-merchant/src/App.tsx` 中将 `route.id !== 'growth'` 排除出 `placeholderPrimaryRoutes` 并注册 `/growth` → 重定向 `/growth/geo`（首期单引擎不显示多余切换栏），渲染 `GrowthGeoPage`（顶部指标带 + `@lingshu/ui` `Tabs` 下划线变体三标签 + 4 个固定视口居中 `Modal`：截图存证 / 名片页编辑与转化配置 / 降级保留门店 / 冷启动 3 字段补填，全局零 Drawer；严格实现 `UI-01`/`UI-03` 窄视口卡片折叠与单店租户默认折叠门店概念）。
- **3 张对话流 A2UI 业务卡**（`packages/ui/src/ai/`，全部包裹 `<LiquidSurfaceFrame>` + `<LiquidActionButton>`，以 `registerA2UIBusinessCard(name, { allowedActionKinds, render: (ctx) => ... })` 注册并登记 `apps/web-admin/src/gallery/registry.ts`）：
  - `GeoDiagnosisCard`（`geo_diagnosis_card`）：允许 `INSPECT_NAV`（截图 Modal、`/settings/billing`）、`AGENT_CONTINUE`（生成纠偏稿）。
  - `GeoAnchorSyncCard`（`geo_anchor_sync_card`）：允许 `INSPECT_NAV`（预览名片页 Modal）、`HITL_DECISION`（确认同步上线，原地收敛）。
  - `GeoPublishApprovalCard`（`geo_publish_approval_card`）：允许 `LOCAL_UI`（行内展开微调、一键复制图文包）、`HITL_DECISION`（确认正式群发 / 仅存草稿 `APPROVED_WITH_EDITS`）、`DIRECT_API`（`desktop.cancel_execution`、`desktop.refresh_verify_media`、`geo.submit_backlink`）、`AGENT_CONTINUE`（重新发起）。
- **管理端风控视图**：在 `apps/web-admin/src/router/routes.tsx` 的 `ops-risk` 分组新增 `/geo-governance`（`AdminGeoGovernancePage`，`admin.overview.read` 查看，`admin.compliance.manage` 执行紧急下线），主行可读商家/门店名 + 操作列 `sticky: 'right'` + 二次确认居中 Modal。

### 2.4 供评审的代码设计（for review check）

核心跨模块契约、DDL 约束、防连坐纯函数、原子词次预扣/全败退还、PRO→LITE 降级收敛、公开留资幂等防刷及 3 张 A2UI 卡片契约骨架已集中整理至同目录代码附录：[CODE_DESIGN.md](CODE_DESIGN.md)。

**重点待审问题清单（供 3 位 L4 独立评审者核查）**：
1. `geo_anchor_pages` 公开读路径如何通过极窄 `*Platform` 白名单列投影与 7 态白名单门禁杜绝未公开 976 切片或私有配置泄漏（[CODE_DESIGN.md §2](CODE_DESIGN.md#2-公开只读-platform-隔离白名单防连坐门禁与-slug-防抢占)）。
2. 桌面端真探针「单槽位有界串行接力 + 统一锁序 + 935 全终态桥接 → 全败退还 / 部分成功或 `RECONCILE_REQUIRED` 保留扣减」在并发回调与进程重启下的幂等正确性（[CODE_DESIGN.md §3](CODE_DESIGN.md#3-桌面端真探针单槽位串行接力统一锁序与全败退还)）。
3. 微信公众号 `NEED_HUMAN` 扫码验证二维码短效签名 URL 零日志泄漏与超时刷新状态机（[CODE_DESIGN.md §4](CODE_DESIGN.md#4-935-协议扩展网关校验与公众号-need_human-原地刷新)）。
4. 订阅降级、946 兼容与公开留资系统上下文及 944 归因契约一致性（[CODE_DESIGN.md §5](CODE_DESIGN.md#5-订阅降级946-兼容与公开留资系统上下文)）。
5. 3 张新增 A2UI 卡片是否 100% 收口 5 类 `LiquidActionKind` 且无越权/双层操作栏漂移（[CODE_DESIGN.md §6](CODE_DESIGN.md#6-a2ui-三张业务卡-props-schema-与注册签名对齐-a2ui-renderertsx)）。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：托管域连坐降权**（合规未过/TRIAL/`INACTIVE`/降级超额/过期页意外进入 `sitemap.xml` 或输出 `index,follow`，或下线后仍返回正文） | 平台主域 `p.lingshu.ai` 整体搜索权重受损 | 单一纯函数 `evaluateAnchorIndexability` 复用 7 态 `SubscriptionStatus` 白名单收口；SSR 与 `llms.txt` 同时写 `X-Robots-Tag` 且管理员下线直接返回 `410 Gone`；同步双清 HTML+`llms.txt` Redis 缓存（≤3s）；`/sitemap.xml`（`LIMIT 50000`）与 `/directory` 强制 `WHERE index_state = 'INDEXABLE'` | 真机集成测试覆盖 7 态白名单、紧急下线 ≤3s 含 `llms.txt` 410 实测（AC-02/AC-10） |
| **R2：桌面端真探针槽位冲突与双扣/漏退词次**（并发直派撞 935 `409/429`、锁序相反死锁、或重启导致预扣泄漏） | 探针批量失败、商家月度词次账本穿仓或虚扣 | 单槽位在途 ≤ 1 条有界串行接力调度 + 935 全终态出口入队 `geo.desktop-exec-settled`；`geo_probe_runs` 唯一 `idempotency_key` + `request_fingerprint`（同键异参 409）；全链路统一先锁 `geo_monthly_quotas` 再锁 `geo_probe_runs`；仅在单词 3 引擎全终态且 `word_settled = false` 时原子结算；`geo.lifecycle-sweep` 回收超 24h 僵死预扣 | 10 词×3 引擎在线/离线串行接力、并发回调与超时回收真机集成测试（AC-04） |
| **R3：公开留资表单并发刷库与越权写入**（爬虫高频提交同号不同格式或向下线/停服页灌水） | 944 线索池污染、私域告警风暴 | 入口先经 `*Platform` 拦截下线/停服页，调用 `normalizeLeadPhone(phone)` 规范化后执行 Redis 三维限流（IP + 设备指纹 + `(anchorPageId, phoneHash)`）+ 10 分钟确定性幂等键，再构造真实系统 `TenantContext`（无外层事务）直调 944 `LeadIngestPort.ingestLead` 原子合拢；绝不直写 `leads` 表 | 真机并发 20 请求同手机号压测仅落 1 条线索（AC-06） |
| **R4：旧占位 Skill 迁移产生孤儿引用或破坏置顶上限**（存量租户绑定旧 3 个 Skill 导致 Agent 启动或历史会话报错） | 存量租户工作台异常 | `0051` 迁移将旧 3 Skill 置 `enabled = FALSE`（保持 `deleted_at IS NULL` 供历史会话只读），用 `jsonb_array_elements_text` + `jsonb_agg` 幂等清洗 `tenant_agent_bindings` 与 `agent_preset_versions` 的 `jsonb` 列（`pinned_skill_codes` 严守 ≤ 2 席上限） | 构造含旧绑定的测试租户执行 `0051` 迁移回归测试（AC-08） |
| **R5：公开名片页/信源图谱隐私泄密与 XSS**（AI 生成带入私有切片/租户 ID，或恶意脚本逃逸 JSON-LD） | 多租户数据越权泄露或公开页 XSS | 名片页公开读收口为白名单列 `*Platform` 投影（零 `draft_snapshot_json`/`pending_diff_json`/`admin_offline_reason`），HTML 实体与 JSON-LD `<`→`\u003c` 强制转义；`geo_source_authority_graph` 物理无 `tenant_id` 列，每日重算严格白名单投影 | 静态字段检查 + 运行时响应断言零私有词/零 `tenantId`/防 XSS（AC-02/AC-10） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **944 `LeadAttributionQueryPort`** | 向下兼容：`sourceChannels` 为可选参数，未传时保持全渠道聚合 | 无 breaking change | 随后端同批发布 |
| **935 `desktop-agent` ↔ `apps/api` WSS** | 向前兼容：`humanVerifyMedia` 为可选字段；旧版桌面端不含 5 个新 `actionCode` 驱动时会返回 `UNSUPPORTED_ACTION` | 旧版桌面端无法执行新增的豆包/DeepSeek/元宝/百家号/公众号驱动，需升级桌面端 | **上线顺序**：先发 `packages/shared` + `apps/api` + `apps/job-worker` + `apps/agent-worker`（含 `0051` 迁移），再发 `apps/desktop-agent` 与前端 |
| **存量 `geo` 租户绑定** | 通过 `0051` 幂等迁移将旧 3 Skill 置 `enabled = FALSE`（保留 `deleted_at IS NULL` 供历史会话只读展示），并重建 `jsonb` 绑定数组 | 按首期零历史兼容原则，旧 3 Skill 不再支持新调用 | 迁移脚本随 DB 发布先执行 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、套餐权益与 944/935/946 协议扩展** | `packages/shared`, `packages/billing`, `packages/core-domains/src/lead` | 新增 `packages/shared/src/geo.ts`；修改 `packages/shared/src/{enums,ids,lead,tenant,a2ui-catalog,a2ui-actions,agent-durable,system-capability-pack,proactive-routine}.ts`、`packages/billing/src/domain/{plans,catalog-seed-data}.ts`、`packages/core-domains/src/lead/{ports,lead-attribution-query.service}.ts`、`packages/db/src/repositories/lead.repository.ts` | 无 | 契约编译通过；导出 `LeadSourceChannelCode`；`LeadAttributionQueryPort` 按首/末触列过滤 `sourceChannels` 单测通过；`getRoutineKindByType('GEO_PERIODIC_PROBE') === 'SCHEDULED'` |
| **T2：DB Schema、迁移 `0051`、RLS 与 Geo Repository** | `packages/db`（D2） | 新增 `packages/db/src/schema/geo.ts`、`packages/db/migrations/0051_geo_sandwich_tables.sql`（含 `ALTER TABLE desktop_executions ADD COLUMN IF NOT EXISTS human_verify_media_json JSONB`）、`packages/db/src/repositories/geo.repository.ts`；修改 `packages/db/src/schema/desktop.ts`、`packages/db/src/repositories/desktop.repo.ts`（`NEED_HUMAN` 原地刷新分支，按 `(tenant_id, device_id, ledger_entry_id)` 匹配且清 `running_deadline_at = NULL`）、`packages/db/src/index.ts`、`packages/db/src/client.ts`（注册 `geoSchema` 至 `schema`） | T1 | 真机 PG 迁移成功；单测断言 9 张租户表全部进入 `TENANT_TABLE_REGISTRY.strictTenantTables`（`geo_source_authority_graph` 除外）；`0051` 幂等迁移 `agent_skills.enabled=FALSE` 与 `jsonb` 替换通过；`pnpm check:constraints`（T1–T4）全绿 |
| **T3：GEO 纯领域层与核心服务编排** | `packages/core-domains/src/geo`（D3/D4/D7） | 新增 `packages/core-domains/src/geo/{domain/*,ports.ts,services/*,index.ts}`；修改 `packages/core-domains/package.json`（`exports` 补齐 `"./geo"`） | T1, T2 | 纯函数单测覆盖白名单防连坐门禁（7 态 `SubscriptionStatus` + `servePublicBody`）、配额与单槽位串行接力（含加锁后幂等二次检查与 `args_json.probeResultId` 崩溃兜底）、Slug 防抢占/防环、降级收敛；核心服务真机 PG+Redis 集成测试通过，测试收尾接入 `reclaimMarkedRows` + 精确清理 `geo_source_authority_graph` 与 `ls:sys:geo:*` 键实现零残留 |
| **T4：API 三域路由 + 独立公开 SSR 端口服务** | `apps/api`（D1/D3/D5） | 新增 `apps/api/src/modules/geo/{merchant-geo,admin-geo,public-geo,public-ssr}.routes.ts`、`apps/api/src/modules/geo/geo-public-cache.adapter.ts`；修改 `apps/api/src/{app,server,config/env}.ts`、`apps/api/src/modules/desktop/{desktop-wss.gateway,desktop-wss-handlers}.ts`（`HandsProgressPayloadSchema`、`hands.refresh_verify_media`、`NEED_HUMAN` 原地刷新与全终态出口入队 `geo.desktop-exec-settled`） | T3 | HTTP 集成测试通过 AC-01/02/06/10（含 SSR `inject()`/`port:0`、HTML+JSON-LD 防 XSS、防连坐、紧急下线 ≤3s 含 `llms.txt` 410 与 `/directory` 版本键失效、表单 `normalizeLeadPhone` 并发防刷直调 `leadIngestPort.ingestLead(systemCtx, input)`、双端口优雅停机、RBAC 403） |
| **T5：Job Worker 生命周期收敛、活页联动、935 终态桥接与每日信源图谱** | `apps/job-worker`, `packages/core-domains/src/subscription`（D4/D6/D7） | 新增 `apps/job-worker/src/handlers/geo/{lifecycle-reconcile,lifecycle-sweep,anchor-freshness,desktop-exec-settled,source-graph-rebuild,crawler-stats-flush}.handler.ts`；修改 `packages/shared/src/jobs.ts`、`apps/job-worker/src/worker-app.ts`、`packages/core-domains/src/subscription/subscription-lifecycle.jobs.ts`、`packages/core-domains/src/agent-ops/proactive-routine.executor.ts` | T3, T4 | 真机验证 PRO→LITE 7d 降级与续费自愈、到期回收、947/976 变更乐观锁保鲜、935 全终态接力与每日 30/90 天滑动窗口图谱重算、946 桌面探针免 50 积分门槛（AC-03/04/07） |
| **T6：935 桌面端 5 个新增驱动与扫码刷新** | `apps/desktop-agent`（D5） | 新增 `apps/desktop-agent/src/drivers/{geo-probe-doubao,geo-probe-deepseek,geo-probe-yuanbao,baijiahao-article,wechat-mp-article}.driver.ts`；修改 `apps/desktop-agent/src/drivers/registry.ts`、`apps/desktop-agent/src/main/wss-client.ts` | T1, T4 | 驱动契约与 `NEED_HUMAN` 二维码上传/15s 节流刷新测试通过（AC-04/05） |
| **T7：`geo` 员工重构、5 生产 Skill 与 `sys_geo` 能力包** | `apps/agent-worker`, `packages/db/src/seeds` | 新增 `apps/agent-worker/src/system-packs/sys-geo.pack.ts`；修改 `apps/agent-worker/src/system-packs/index.ts`、`apps/agent-worker/src/adapters/desktop-pack-dispatcher.adapter.ts`、`packages/db/src/seeds/{agent-presets,agent-skills}.seed.ts`、`packages/db/src/seeds/skill-preparation-defaults.ts` | T2, T3 | 旧 3 Skill 迁移零孤儿引用（`pinned_skill_codes ≤ 2`）；`TRIAL` 首诊一体生成预览页；`TRIAL`/`LITE`/`PRO` 工具剪枝与防 Prompt 注入越权测试通过（AC-08） |
| **T8：`@lingshu/ui` 3 张 A2UI 业务卡 + 商家端/管理端页面 + 双 UI 门禁** | `packages/ui`, `apps/web-merchant`, `apps/web-admin` | 新增 `packages/ui/src/ai/{geo-diagnosis-card,geo-anchor-sync-card,geo-publish-approval-card}.tsx`、`apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx` 及 4 个居中 Modal、`apps/web-admin/src/pages/geo/AdminGeoGovernancePage.tsx`；修改 `packages/ui/src/ai/a2ui-business-cards.tsx`、`apps/web-admin/src/gallery/registry.ts`、`apps/web-merchant/src/{App,router/routes,pages/workbench/useWorkbenchController}.tsx`（`App.tsx` 排除 `growth` 占位路由）、`apps/web-admin/src/{App,router/routes}.tsx` | T1, T4, T7 | 视觉对照 `docs/design/lingshu-design-v4.html` 与 `spec/prototype/index.html`；验证 `UI-01`/`UI-03` 窄视口与单店折叠降级；`pnpm check:constraints`（U1–U5/U7/U8）全绿；执行 `web-design-guidelines` 离线逐行审计 P0/P1 清零（AC-09） |

---

## 业务测试计划缺口说明

本 Feature 为全链路 L4 新增能力，尚无 `my-create-test-plan` 业务验收用例集。建议在方案复评通过后由编排者安排 `my-create-test-plan` 补齐以下关键端到端与反例验收用例：
1. `TRIAL` 极空态 3 字段补填首诊（含 0 积分平台吸收首诊与预览名片页一体生成 `noindex`）→ 二次首诊/越权调用最前置拦截（AC-01）。
2. 托管名片页防连坐 7 态白名单切换（含 `INACTIVE` 拦截）、Slug 修改 301 重定向防环/防跨租户抢占、管理端紧急下线 ≤ 3s 失效（含 HTML + `llms.txt` 返回 `410 Gone`）与零泄密断言（AC-02/AC-10）。
3. 桌面端 10 词×3 引擎真探针单槽位有界串行接力（在线不撞 `409`、离线不撞 `429`）、并发回调（含全败退 1 词次、部分成功/`RECONCILE_REQUIRED` 不退）与 `NEED_HUMAN` 二维码 15s 节流原地刷新（AC-04/AC-05）。
4. PRO→LITE 降级 7 天宽限期选店/超时自动选店、续费/升级自愈、超额词前 15 活跃窗与订阅到期 7 天后全量切 `DOWNGRADED_NOINDEX`（AC-07）。
5. `PRO` 积分 `< 50` 但月度桌面词次充足时 946 `GEO_PERIODIC_PROBE` 正常执行，且降级至 `LITE` 时自动置 `PAUSED_PERMISSION_REVOKED`（AC-07）。
