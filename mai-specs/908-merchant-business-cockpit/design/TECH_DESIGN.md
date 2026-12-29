# 908 液态经营驾驶舱 技术方案

> Feature：908 | 有效需求来源：[PRD.md](../spec/PRD.md)（v2026-12-28 深度核验版） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@2b175670` | 状态：待评审

[返回需求简报](../BRIEF.md) · [查看产品需求规格](../spec/PRD.md) · [查看代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案严格对齐 [PRD.md](../spec/PRD.md) 的全部功能需求（`FR-01`~`FR-10`、`FR-CHG-01`、`FR-CHG-02`）、业务规则（`BR-01`~`BR-06`）、非功能约束（`NFR-01`~`NFR-04`）与 9 项验收标准（`AC-01`~`AC-09`）。

核心交付闭环：
1. **正式上线商家端 `/dashboard`**：移除侧栏「即将上线」占位（`FR-CHG-01`），补齐 `/crm?overdueOnly=true` 与 `/scrm?tab=config|live` 深链闭环（`FR-CHG-02`）。
2. **三层液态经营指挥台**：第 1 层经营态自适应（冷启动 3 步点亮 / 红灯异常救火态上浮 / 单多店自适应，0 延迟 0 积分）→ 第 2 层页内「问数即生视图」（最前置只读积分预检 + 受控只读工具白名单 + `LiquidSurfaceFrame` 原位渲染）→ 第 3 层个人 Pin 固定视角（最多 3 张，持久化受控查询配方，0 积分实时查库刷新）。
3. **实施前 UI 美学精修门禁（Design Polish Gate）**：正式前端编码前，由 UI 设计师基于 V4 规范与本方案视觉规格完成「轻盈、有科技感、高定秩序」整体视觉精修与签核，再按 `@lingshu/ui` 沉淀组件与 `cockpit-stage.css` 零漂移落地。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **核心用户路径**：拥有 `brief.view` 的老板/店长/运营进入 `/dashboard` → 首屏 600ms（P95）内按经营态完成自适应呈现 → 30 秒内完成「看 946 早报结论 → 扫红灯异常并一键修复 → 看北极星 KPI、透明 AI 省人 ROI、单源漏斗与排行 → 问数生图并 Pin 固定常用视角」。
- **MVP 极简与最大复用原则**：
  - **仅新增 1 张数据库表**（`dashboard_pinned_views`），所有经营指标、漏斗、排行、异常雷达 100% 复用现有业务表只读聚合，不引入独立数仓、ETL 或离线宽表。
  - **全面复用 946 主动托管**：历史早报详情复用 `@lingshu/ui` 的 `ProactiveBriefCard`，早报/预警轻配置弹窗直接复用 `/api/v1/merchant/agent/routines` 与 `/api/v1/merchant/agent/broadcasts` 及 `ProactiveRoutinesTab` 能力，零重复造轮子。
  - **全面复用 929 液态底座与 L2 图表**：问数生图与 Pin 固定视角直接复用 `@lingshu/ui` 的 `LiquidSurfaceFrame`、`ChartTrend`、`ChartDistributionBar`、`ChartDonut`、`DataTable`、`MetricCapsule`。
- **硬约束与安全红线**：
  - **多租户四重代码级隔离**：新表强制 `tenant_id`、无物理外键 DDL、全中文 `COMMENT`、`ENABLE + FORCE RLS`；仓储方法强制显式必填 `tenantId: TenantId`，通过 `pnpm check:constraints`（T1/T2）。
  - **财务与角色脱敏由服务端物理裁剪**：运营专员（无 `billing.view`）接口响应直接剔除成交额与积分消耗字段，防抓包越权。
  - **问数零幻觉与防注入**：严禁 LLM 生成或执行自由 SQL；仅允许模型映射 6 个受控只读查询工具白名单，且提交前最前置执行只读积分预检（铁律 8）。
  - **UI 规范与双 Skill 门禁**：严格遵循 `.agents/skills/lingshu-ui-ux/SKILL.md` 与 `docs/design/lingshu-design-v4.html`（零紫色、全站 AI 按钮纯明亮科技蓝 `bg-brand` + `Sparkles` 图标、零抽屉、业务层零原生表单/按钮控件与零颜色/字阶/圆角/阴影类 U1–U8），交付前执行 `web-design-guidelines` 离线逐行审计。
- **不做范围**：自由拖拽 BI 画布、任意自由 SQL 查询、独立报表导出中心、重构 946 定时调度引擎。本次实现全部收口在 `packages/shared`、`packages/db`、`packages/ui`、`apps/api`、`apps/web-merchant` 与 `apps/web-admin`（画廊登记），**不涉及 `apps/agent-worker` 改动**（`BRIEF.md` 后续同步裁剪）。

### 1.2 整体架构

```mermaid
flowchart TB
  subgraph UI["商家端 apps/web-merchant（仅布局与编排，零原生控件/零色值类）"]
    Page["DashboardPage (/dashboard)"]
    Top["顶栏控制条（周期/门店/刷新/历史早报/早报设置）"]
    Stage["经营态自适应画布（冷启动 / 救火态 / 日常态）"]
    Ask["页内问数输入坞 + LiquidSurfaceFrame 插槽"]
    Pins["个人 Pin 固定区（0~3 张实时液态卡 + 放大弹窗）"]
    Modal["居中大弹窗（历史早报 / 946 轻配置 / ROI 公式）"]
  end

  subgraph SharedUI["@lingshu/ui（视觉与动效真源）"]
    CockpitUI["新增沉淀：CockpitFunnel / CockpitRoiStrip / CockpitAskDock + cockpit-stage.css"]
    ReuseUI["复用：LiquidSurfaceFrame / ProactiveBriefCard / ChartTrend / ChartDistributionBar / ChartDonut / Modal"]
  end

  subgraph API["apps/api/src/modules/dashboard（无状态 BFF 聚合模块）"]
    Routes["merchant-dashboard.routes.ts（brief.view + 权限裁决）"]
    SnapSvc["dashboard-snapshot.service.ts（并行聚合 + 60s 租户短缓存）"]
    ToolExec["dashboard-metric-tools.ts（6 类受控只读查询白名单）"]
    AskSvc["dashboard-ask.service.ts（最前置只读积分预检 → ModelRuntimeClient → 受控执行）"]
    PinRepo["dashboard-pin.repo.ts（显式 tenantId + userId，上限 3 张）"]
  end

  subgraph Infra["真实中间件与既有域"]
    PG[("PostgreSQL 16 (RLS)<br/>新表 dashboard_pinned_views<br/>+ 现有 10+ 业务表只读聚合")]
    Redis[("Redis 7<br/>RedisKeys.dashboardSnapshot(...)")]
    MR["ModelRuntimeClient (chat.fast)<br/>内置 6 层治理管线自动 Hold/Commit"]
    P946["既有 946 ProactiveRoutineService"]
  end

  Page --> Top & Stage & Ask & Pins & Modal
  UI --> CockpitUI & ReuseUI
  Page -->|"GET /api/v1/merchant/dashboard/snapshot, POST /ask, CRUD /pins"| Routes
  Modal -->|"复用既有 /api/v1/merchant/agent/broadcasts & /routines"| P946
  Routes --> SnapSvc & AskSvc & PinRepo
  SnapSvc --> ToolExec & Redis & PG
  AskSvc --> MR & ToolExec & PG
  PinRepo --> PG
  ToolExec --> PG
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| D-01 实施前 UI 视觉精修门禁 | 在前端编码前设立 **Phase 0 UI 设计师精修签核关口**：以「轻盈、科技感、克制秩序」为方向输出 V4 高定视觉稿，新增颜色/微光/阴影 Token 统一落入 `packages/ui/src/tokens.css`，布局与动效规则沉淀至 `packages/ui/src/cockpit-stage.css`（仅引用 `var(--...)`），业务层零样式字面量 | 增加 0.5~1 人日前置设计精修周期；备选直接照线框写代码易显得生硬平庸，不符合 908 旗舰首页定位 | 已对齐用户明确要求 | [§2.3.1](#231-ui-视觉美学精修规范与实施前设计门禁) |
| D-02 聚合查询直读现有表 + 60s 短缓存 | 驾驶舱聚合模块落在 `apps/api/src/modules/dashboard/`，使用单轮 `Promise.all` 并行聚合 SQL + 60s Redis 租户短缓存（积分余额与冻结状态实时直读不缓存），零 ETL/零数仓 | 大租户历史数据超 10 万条时需关注索引命中（`leads` 周期过滤统一采用 `first_touch_at` 直接命中既有复合索引 `(tenant_id, store_id, first_touch_at DESC)` 与 `(tenant_id, first_touch_channel, first_touch_at DESC)`；`credit_ledger` 命中 `(tenant_id, created_at)`）；备选物化视图/定时汇总表会引入数据延迟与维护复杂度 | 推荐落地；未来触发阈值：单租户月线索 > 50 万时再建日聚合表 | [§2.3.2](#232-聚合快照与单源漏斗统计引擎) |
| D-03 问数生图采用受控 6 工具白名单 + 单次结构化意图解析 | LLM 仅负责将自然语言解析为受控 `DashboardQuerySpec`（工具 ID + 参数 + 图表形态 + 标题），随后由后端强制注入 `tenantId/storeIds/canViewFinancial` 执行真实聚合，彻底杜绝自由 SQL 与数字幻觉 | 仅支持白名单覆盖的 6 类经营维度，超出范围友好提示；备选 Text-to-SQL 存在注入、跨租户与口径错误风险，已被 PRD 明确禁止 | 已对齐 BR-04 | [§2.3.3](#233-受控只读问数引擎与最前置积分预检) |
| D-04 Pin 固定视角仅存配方、0 积分实时刷新 | 新建 1 张表 `dashboard_pinned_views` 存 `query_spec_json`，按 `(tenant_id, user_id)` 隔离、硬上限 3 张；刷新时直接执行 `ToolExec` 0 LLM 调用、0 积分扣减；门店/角色变更时返回 `DEGRADED` | 需维护 `spec_version` 版本号以兼容后续工具参数演进；备选存静态快照会导致数据陈旧、失去盯盘价值 | 已对齐 BR-05 | [§2.1.1](#211-数据结构设计) |
| D-05 `/scrm` 深链参数兼容映射 | 在 `ScrmPage.tsx` 解析 `?tab=config` 兼容映射至现有 `settings` Tab，解析 `?tab=live` 兼容映射至现有 `hosting` Tab 并自动激活 `HUMAN_TAKEOVER` 筛选，同时保持既有 `settings`/`hosting` 参数完全兼容 | 新增 ~10 行参数归一化逻辑；备选强改现有 5 个 Tab 枚举值会影响已有单测与深链 | 推荐落地，零破坏性 | [§2.3.5](#235-前端页面架构与深链增量改造) |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

仅新增 **1 张业务表** `dashboard_pinned_views`（Schema：`packages/db/src/schema/dashboard.ts`，迁移脚本：`packages/db/migrations/0068_merchant_cockpit_pins.sql`）。无物理外键 DDL，强制 `tenant_id`、`ENABLE + FORCE ROW LEVEL SECURITY`、全中文 `COMMENT`。

```mermaid
erDiagram
  dashboard_pinned_views {
    text id PK "主键 Branded ID（dpv_前缀）"
    text tenant_id "所属租户 ID（逻辑外键，RLS 隔离键）"
    text user_id "所属操作人用户 ID（逻辑外键，个人维度隔离）"
    text title "卡片展示标题（1~40字，支持用户重命名）"
    text tool_id "受控只读工具 ID 白名单枚举"
    text chart_type "视图形态（TREND/DISTRIBUTION/DONUT/TABLE/KPI）"
    text default_range "卡片自身默认时间窗（TODAY/7D/30D）"
    integer spec_version "查询配方协议版本号（当前为 1）"
    jsonb query_spec_json "受控只读查询配方参数（严禁含自由 SQL）"
    integer sort_order "展示排序序号（0~2）"
    timestamptz created_at "创建时间（UTC）"
    timestamptz updated_at "更新时间（UTC）"
    timestamptz deleted_at "软删除时间（UTC，空表示有效）"
  }
```

- **索引设计**：
  - `idx_dpv_tenant_user_active`：`(tenant_id, user_id, sort_order) WHERE deleted_at IS NULL` — 覆盖驾驶舱首屏 Pin 列表加载与上限 3 张校验。
- **并发上限守卫**：新增 Pin 时在 `withTenantTransaction` 内对 `(tenant_id, user_id)` 使用轻量 `pg_advisory_xact_lock(hashtext(tenant_id || ':' || user_id))` 串行校验有效行数 `< 3`，彻底消除并发双击突破 3 张上限的竞态。
- **现有表只读复用清单**（零 DDL 变更）：
  - 线索与成交：`leads`（4 阶同源漏斗、渠道排行、门店排行、逾期高意向预警）
  - 私域企微：`wecom_connections`、`wecom_sessions`、`wecom_messages`、`wecom_wakeup_dispatches`、`wecom_moments_tasks`
  - 公域声量与内容：`viral_metrics_snapshots`、`viral_publish_items`、`viral_drafts`、`viral_render_jobs`、`geo_probe_results`、`geo_syndicate_contents`、`comment_lead_items`、`map_prospect_batches`
  - 异常与治理：`credit_accounts`、`credit_ledger`、`desktop_devices`、`desktop_slots`、`hitl_approvals`、`proactive_broadcast_items`、`proactive_routines`、`stores`（内容合规拦截直接统计 `viral_drafts.compliance_status = 'BLOCKED'` 与 `geo_syndicate_contents.compliance_state = 'BLOCKED'`）

#### 2.1.2 数据流设计

##### 流 A：首屏聚合与经营态自适应（0 延迟 0 积分）

```mermaid
sequenceDiagram
  autonumber
  participant U as 商家端 /dashboard
  participant API as DashboardSnapshotService
  participant Redis as Redis (60s 短缓存)
  participant PG as PostgreSQL (RLS)

  U->>API: GET /api/v1/merchant/dashboard/snapshot?range=7D&storeId=ALL
  API->>API: 校验 brief.view；计算 authorizedStoreIds 与 canViewFinancial(billing.view)
  API->>PG: 实时直读 credit_accounts（禁陈旧缓存，防误判余额/冻结）
  API->>Redis: 查询 RedisKeys.dashboardSnapshot(tenantId, scopeHash, range, roleBucket)
  alt 缓存未命中或 forceRefresh=true
    API->>PG: Promise.all 并行聚合（早报摘要 / KPI+ROI / 声量+单源漏斗 / 6类异常 / 排行）
    API->>Redis: 写入聚合体（TTL 60s）
  end
  API->>PG: 并行执行用户已 Pin 配方（0~3 条，直查库，0 积分）
  API->>API: 规则引擎计算 viewMode（COLD_START / FIREFIGHT / NORMAL）并按角色裁剪财务字段
  API-->>U: 返回完整 DashboardSnapshotDto
```

##### 流 B：页内「问数即生视图」与 Pin 固定

```mermaid
sequenceDiagram
  autonumber
  participant U as 商家端问数输入坞
  participant API as DashboardAskService
  participant PG as PostgreSQL
  participant MR as ModelRuntimeClient (chat.fast)
  participant Tool as ControlledMetricTools

  U->>API: POST /api/v1/merchant/dashboard/ask { question, range, storeId }
  API->>MR: chat.estimateHold(ctx, invokeReq) 只读估算最大预冻结点数（不冻结、不调模型）
  API->>PG: 实时直读 credit_accounts 校验 status=ACTIVE 且可用余额 >= estimatedPoints
  alt 账户冻结或余额不足
    API-->>U: 403 CREDIT_ACCOUNT_FROZEN / 402 BILLING_INSUFFICIENT_CREDITS（零 LLM 调用）
  else 预检通过
    API->>MR: chat.invoke(ctx, { target: chat.fast, outputSchema: AskIntentPlanSchema, idempotencyKey })
    Note over MR: 内置 executeSyncWithGovernance 6 层管线统一 Hold/Commit 结算（防双重扣费）
    alt 超出白名单或运营越权问财务/跨店
      API-->>U: 返回 status=OUT_OF_SCOPE / FORBIDDEN_SCOPE + billingSummary.points + 推荐可问示例
    else 命中白名单工具
      API->>Tool: 强制注入 tenantId + authorizedStoreIds + canViewFinancial 执行只读查询
      Tool->>PG: 合并聚合查询
      PG-->>Tool: 真实指标结果（强类型 DashboardToolPayloadDto）
      API-->>U: 返回 { status: OK, summary, querySpec, payload, consumedPoints }
      opt 用户点击「固定到驾驶舱」
        U->>API: POST /api/v1/merchant/dashboard/pins { title, querySpec }
        API->>PG: 事务锁校验 count < 3 后落库 dashboard_pinned_views
        API-->>U: 返回新 Pin 卡片（后续 0 积分刷新）
      end
    end
  end
```

#### 2.1.3 接口设计

全部共享 DTO、Zod Schema 与 Branded ID（`DashboardPinIdSchema`，前缀 `dpv_`）统一定义在 `packages/shared/src/dashboard.ts` 并从 `packages/shared/src/index.ts` 导出（SSOT）；同时在 `packages/shared/src/ids.ts` 的 `IdFactory` 注册 `dashboardPin()`、在 `packages/shared/src/errors.ts` 注册 `DASHBOARD_PIN_LIMIT_REACHED`、在 `packages/shared/src/tenant.ts` 的 `RedisKeys` 注册 `dashboardSnapshot(...)`。

| 方法与路径 | 权限与门禁 | 请求参数 / Body | 响应核心字段与错误约定 |
| --- | --- | --- | --- |
| `GET /api/v1/merchant/dashboard/snapshot` | `brief.view`（`allowFrozenReadonly: true`） | Query：`range`（`TODAY`/`7D`/`30D`，默认 `7D`）、`storeId`（可选，非多店老板忽略并强锁授权门店）、`forceRefresh`（可选 `boolean`） | `DashboardSnapshotDto`：`viewMode`（`COLD_START`/`FIREFIGHT`/`NORMAL`）、`updatedAt`、`scope`（可见门店列表、是否企业版多店）、`onboardingSteps`、`latestBrief`、`alerts[]`（红灯优先）、`kpis`（4 格，运营脱敏）、`aiRoi`（5 动作明细 + 省人小时 + 脱敏积分对照）、`publicVoice`、`funnel`（4 阶单调）、`rankings`（`channels`/`agents`/`stores`）、`pins[]`（含实时 `DashboardToolPayloadDto` 或 `DEGRADED` 状态） |
| `POST /api/v1/merchant/dashboard/ask` | `brief.view` + `workspace.chat`（`isWriteAction: true`） | Body：`{ question: string(2..200), range, storeId? }` | 账户冻结返回 `CREDIT_ACCOUNT_FROZEN`（403），余额不足返回 `BILLING_INSUFFICIENT_CREDITS`（402，`details.action = 'TOPUP_CREDITS'`，0 LLM 调用）；正常返回 `DashboardAskResultDto`（`status`: `OK`/`OUT_OF_SCOPE`/`FORBIDDEN_SCOPE`，含 `summary`、`querySpec`、强类型判别联合 `payload: DashboardToolPayloadDto`、`consumedPoints`、`suggestions[]`） |
| `POST /api/v1/merchant/dashboard/pins` | `brief.view`（`isWriteAction: true`） | Body：`{ title: string(1..40), querySpec: DashboardQuerySpec }` | 校验 `querySpec` 白名单与单用户上限 3 张（超限返回 `DASHBOARD_PIN_LIMIT_REACHED`，409）；返回已落库的 `DashboardPinWithDataDto` |
| `PATCH /api/v1/merchant/dashboard/pins/:pinId` | `brief.view`（`isWriteAction: true`） | Body：`{ title?, defaultRange?, sortOrder? }` | 仅允许修改本人 Pin 的标题、默认周期或排序；返回更新后的 `DashboardPinDto` |
| `DELETE /api/v1/merchant/dashboard/pins/:pinId` | `brief.view`（`isWriteAction: true`） | Path：`pinId` | 软删除当前用户本租户下的 Pin 视角，幂等返回 `{ deleted: true }` |
| `GET /api/v1/merchant/dashboard/pins/:pinId/data` | `brief.view`（`allowFrozenReadonly: true`） | Query：`range?`（卡内临时切换周期）、`storeId?`（联动顶栏门店） | **0 积分、零 LLM 调用**实时直查库重绘该 Pin 卡片数据（`DashboardToolPayloadDto`，含可选 `detailColumns` + `detailRows` 供「放大查看」弹窗明细表渲染） |

> 注：
> 1. 历史早报列表、详情、立即生成早报及 946 托管预警设置 **100% 复用现有路由** `GET /api/v1/merchant/agent/broadcasts`、`GET /api/v1/merchant/agent/routines`、`PATCH /api/v1/merchant/agent/routines/:routineId`、`POST /api/v1/merchant/agent/routines/:routineId/test-run`，不新增冗余接口。
> 2. 946 写接口对 `store_operator` 的服务端拦截已核验：`ProactiveRoutineService`（`updateRoutine`/`toggleRoutine`/`deleteRoutine`/`testRunRoutine`）均在领域服务层强制执行 `canManageRoutine(ctx, existing)`（`packages/core-domains/src/agent-ops/proactive-routine.policy.ts:116`），`store_operator` 无法修改或试跑任何 `TENANT` 或 `STORE` 级早报/预警规则，仅允许操作自己创建的 `USER` 个人任务，满足 `BR-02` 服务端权限边界。

### 2.2 配置变更

无新增环境变量或外部密钥配置。所有常量（AI 省人 ROI 5 类工时系数、Pin 上限 `3`、快照缓存 TTL `60s`、异常预警阈值兜底）统一收口在 `packages/shared/src/dashboard.ts` 与 `apps/api/src/modules/dashboard/dashboard.constants.ts`。

### 2.3 分模块详细设计

#### 2.3.1 UI 视觉美学精修规范与实施前设计门禁

为落实「**美观、有科技感、轻盈**」且**实施前由 UI 设计师整体精修设计**的要求，本方案将 UI 设计前置为编码前的正式门禁（**Task 0 · Design Polish Gate**），并约定前后端与设计稿的精确衔接标准：

1. **视觉美学三大支柱（严格锚定 V4 灵动版 + 明亮科技蓝）**：
   - **轻盈感（Airy Canvas）**：
     - 摒弃暗黑 BI 压迫感与厚重卡片投影；外层使用极淡冷调微光底板（`bg-canvas-stage`），主驾驶舱承载于通透纯白圆角画布（`rounded-2xl` / 16px）之上，各模块以 `1px solid var(--color-hairline)` 与 `16px~20px` 呼吸间距自然分区，杜绝「卡片套卡片」与灰底堆砌。
     - 冷启动与 0 异常态做「极致减法」：0 异常收敛为单行 40px 绿色平静条；冷启动折叠所有空图表，仅呈轻盈 3 步点亮画布。
   - **科技感（Precision Tech）**：
     - **唯一主视觉色**：纯明亮科技蓝（`--brand: #0073EB` / `--signal: #0085FF`），搭配冷青绿（`--accent: #00D6B9`）数据高亮与 V4 零紫粉 6 色数据色板（`--color-dataviz-1..6`）；**全站 AI 按钮统一纯明亮科技蓝主按钮（`variant="primary"` + `Sparkles` 图标），严禁蓝青渐变**。
     - **等宽精密数字**：所有 KPI、转化率、同比/环比、工时、积分与时间戳强制 `font-mono tabular-nums`，保证数字对齐与刷新时不抖动。
     - **通透光晕与微动效**：问数输入坞采用白色微浮胶囊（`shadow-card`）+ 聚焦单层品牌边框与 `3px` 柔和品牌光晕（严禁双层 `outline`）；异常红灯采用克制低饱和微呼吸点；液态插槽展开、状态切换严格限制在 `120ms~200ms` 仅动画 `transform/opacity`（尊重 `prefers-reduced-motion`）。
   - **克制秩序（30 秒视觉动线金字塔）**：
     - **第 1 视区（指挥顶带）**：轻量顶栏（标题+时间+周期/门店/早报入口）→ 单行轻盈「AI 早报摘要条」→ 一体化「问数即生视图输入坞」（含快捷提问芯片，提交后原位平滑生长 `LiquidSurfaceFrame`）。
     - **第 2 视区（核心结果与告警）**：若存在红灯高危异常，异常雷达自动上浮置顶（红框微提示 + 唯一动作按钮）；紧接 4 格等宽北极星 KPI（大号等宽数字 + 柔和环比胶囊）与一行式「AI 省人 ROI 透明战绩条」（带 `?` 公式弹窗）。
     - **第 3 视区（深度洞察双栏 `7:5`）**：左栏「公域声量微条 + 4 阶等宽阶梯转化漏斗」（可悬停看转化率、点击带参下钻）；右栏「效能排行」（轻分段切换 `按渠道 / 按数字员工 / 按门店`）。
     - **第 4 视区（个人液态盯盘区）**：0~3 张 Pin 固定液态卡自适应列数，右上角轻标「实时 · 0 积分」，支持「放大查看」居中弹窗看高清图 + 底层明细表。

2. **实施前 UI 设计师精修交付清单（Task 0 签核准出条件）**：
   - 基于现有交互原型 [spec/prototype/index.html](../spec/prototype/index.html) 与视觉真源 `docs/design/lingshu-design-v4.html`，完成 908 驾驶舱高定视觉精修并合入 `docs/design/lingshu-design-v4.html`（`#dashboard` 样板区）：
     1. **5 态完整视觉稿**：日常多店老板态、红灯救火态、冷启动 3 步点亮态、运营专员脱敏态、问数生图展开 + Pin 放大弹窗态。
     2. **微细节标定**：KPI 字号/行高阶梯、漏斗阶梯条色相与圆角、问数输入坞未聚焦/聚焦/流式加载三态、异常雷达红/黄灯与绿平静条、1440px / 1280px / 768px 响应式断点排版。
     3. **组件沉淀与 Token 门禁分工（U1-hex / U4 / U5）**：T0 精修新增的任何颜色、微光、渐变或阴影字面量 Token 一律落入 `packages/ui/src/tokens.css`（唯一放行色值真源）；`packages/ui/src/cockpit-stage.css` 仅引用 `var(--...)` 语义变量编排样式与动效；配套沉淀 3 个轻量 `@lingshu/ui` 导出组件（`CockpitAskDock`、`CockpitFunnel`、`CockpitRoiStrip`）并登记至管理端画廊 `apps/web-admin/src/gallery/registry.ts`。

#### 2.3.2 聚合快照与单源漏斗统计引擎

落在 `apps/api/src/modules/dashboard/dashboard-snapshot.service.ts`：

- **时间窗与环比计算**：
  - `TODAY`：租户默认时区（`Asia/Shanghai`）今日 `00:00:00` 至 `now`，环比基准为昨日同时段。
  - `7D` / `30D`：近 7 天 / 近 30 天（含今日），环比基准为紧邻前一个等长周期。
- **4 阶同源单调漏斗（严格不倒挂）**：
  - 全部基于 `leads` 主表 `deleted_at IS NULL AND tenant_id = $1 AND store_id = ANY($storeIds) AND first_touch_at >= $start AND first_touch_at < $end` 同一批线索（直接命中既有复合索引 `idx_leads_tenant_store_first_touch` 并与线索中心归因口径一致），单条 SQL `COUNT(*) FILTER (...)` 一次扫出：
    - `stage1_new`：`COUNT(*)`（新增线索入池）
    - `stage2_contacted`：`COUNT(*) FILTER (WHERE wecom_external_user_id IS NOT NULL OR last_followed_at IS NOT NULL OR status <> 'NEW')`
    - `stage3_high_intent`：`COUNT(*) FILTER (WHERE (wecom_external_user_id IS NOT NULL OR last_followed_at IS NOT NULL OR status <> 'NEW') AND (intent_level = 'A' OR status IN ('QUALIFIED', 'WON')))`
    - `stage4_won`：`COUNT(*) FILTER (WHERE status = 'WON')`
  - 数学不变量：`stage1_new >= stage2_contacted >= stage3_high_intent >= stage4_won >= 0`。
- **公域声量独立前置条**：
  - 追爆曝光/播放：聚合周期内 `viral_metrics_snapshots` 最新快照增量；GEO 提及率：聚合周期内 `geo_probe_results` 命中率（`status = 'SUCCEEDED'` 中 `brand_mentioned = true` 占比）；已发内容数：`viral_publish_items`（`status = 'PUBLISHED'`）+ `geo_syndicate_contents`（`publish_status = 'PUBLISHED'`）。无记录模块返回 `available: false`，前端显示「数据接入中」。
- **AI 省人 ROI 与 5 大数字员工绩效**：
  - 严格按 `BR-01` 系数计算（全整数分钟累加后 `Math.round(totalMinutes / 6) / 10` 得 1 位小数小时数）：
    1. 企微自动回复（`wecom_messages` 中 AI 发出有效消息数 × 2 分钟）
    2. 内容创作（`viral_drafts` + `geo_syndicate_contents` 完成数 × 25 分钟）
    3. 矩阵发布（`viral_publish_items` 成功数 × 8 分钟）
    4. 公域线索挖掘（`leads` 来源为评论/地图/GEO 入池数 × 5 分钟）
    5. 私域沉默唤醒/朋友圈（`wecom_wakeup_dispatches` + `wecom_moments_tasks` 完成数 × 3 分钟）
  - **5 大能力域归口与积分对账**：按 `credit_ledger`（`entry_type = 'CONSUME'`）的 `source_domain` 归口映射到 `wecom` / `viral` / `geo` / `public_lead` / `workbench` 5 大能力域；多店店长视角下额外标明 `isPartialStoreCost: true`（说明仅统计带 `store_id` 的本店可归属消耗，不含全租户共享探针）。
  - **运营专员脱敏（`BR-02`）**：当 `!hasPermission(ctx.role, 'billing.view')` 时，服务端 DTO 构造器将 `dealAmountCents`、`creditConsumedPoints`、`creditBalancePoints` 及每个数字员工的 `consumedPoints` 物理置为 `undefined`。
- **6 类实时异常雷达（`BR-06`）**：
  - 单轮并行探测，按 `CRITICAL`（红灯）> `WARNING`（黄灯）排序；所有条目文案均 JOIN `stores.name` / `desktop_devices.device_name` 等人类可读名称，严禁裸 ID：
    1. `CREDIT_LOW`：`credit_accounts` 冻结或 `total_remaining_points - held_points <= 0` → 红灯；低于预警阈值（默认 100 点，或取 946 `CREDIT_LOW_ALERT` 阈值）→ 黄灯 → `INSPECT_NAV('/settings/billing')`。
    2. `DESKTOP_OFFLINE`：已绑定 `desktop_devices` 全部离线或关键槽位掉线 → 红灯；部分槽位冷却 → 黄灯 → `INSPECT_NAV('/settings/desktop')`。
    3. `WECOM_ERROR`：`wecom_connections.status = 'ERROR'` → 红灯（`INSPECT_NAV('/scrm?tab=config')`）；`wecom_sessions` 存在 `host_state = 'HUMAN_TAKEOVER'` → 红灯（`INSPECT_NAV('/scrm?tab=live')`）。
    4. `LEAD_OVERDUE`：`leads` 中 `next_follow_up_at < now()` 且未终态；含 `intent_level = 'A'` → 红灯，否则黄灯 → `INSPECT_NAV('/crm?overdueOnly=true')`。
    5. `APPROVAL_BACKLOG`：`hitl_approvals` 中 `status = 'PENDING'`；存在创建超 24h → 红灯，否则黄灯 → `INSPECT_NAV('/approvals')`。
    6. `PUBLISH_OR_COMPLIANCE_FAILED`：近 7 天 `viral_publish_items`（`status = 'FAILED'`）/ `viral_render_jobs`（`status = 'FAILED'`）失败，或 `viral_drafts`（`compliance_status = 'BLOCKED'`）/ `geo_syndicate_contents`（`compliance_state = 'BLOCKED'`）内容合规拦截 → 黄灯 → `INSPECT_NAV('/viral')` 或 `AGENT_CONTINUE`。

#### 2.3.3 受控只读问数引擎与最前置积分预检

落在 `apps/api/src/modules/dashboard/dashboard-ask.service.ts` 与 `dashboard-metric-tools.ts`：

1. **最前置只读积分预检（铁律 8，防双重扣费）**：
   - 在调用 `ModelRuntimeClient.chat.invoke` 之前，先经 `modelRuntime.chat.estimateHold(ctx, invokeReq)` 估算本次调用最大预冻结点数（不冻结、不调模型），并实时直读 `credit_accounts` 校验账户状态与可用余额（`total_remaining_points - held_points >= estimatedPoints`）。
   - 账户冻结立即抛出 `CREDIT_ACCOUNT_FROZEN`（403）；可用余额不足立即抛出 `BILLING_INSUFFICIENT_CREDITS`（402，`details: { action: 'TOPUP_CREDITS', requiredPoints, availablePoints }`），**0 次 LLM 调用**。
2. **受控 6 工具白名单（严禁自由 SQL）**：
   - `query_lead_funnel`（漏斗与阶段明细，形态 `DISTRIBUTION`/`TABLE`）
   - `query_channel_trend`（按天线索/触达趋势，形态 `TREND`）
   - `query_channel_ranking`（各渠道线索与转化排行，形态 `DONUT`/`DISTRIBUTION`/`TABLE`）
   - `query_store_comparison`（多门店对比，仅 `ENTERPRISE` + `tenant_owner` 允许，形态 `DISTRIBUTION`/`TABLE`）
   - `query_ai_roi_breakdown`（AI 省人动作与工时拆解，运营角色隐藏积分列，形态 `DISTRIBUTION`/`KPI`）
   - `query_exception_summary`（当前异常分布与待办清单，形态 `TABLE`/`KPI`）
3. **意图解析、内置统一结算与防越权双重校验**：
   - 直接调用 `modelRuntime.chat.invoke(ctx, { target: { mode: 'profile', profileKey: 'chat.fast' }, messages, outputSchema: AskIntentPlanSchema, idempotencyKey: \`dash_ask:${ctx.traceId}\` })` 提取 `{ intentStatus, toolId, range, dimension, chartType, title }`；由 `ModelRuntimeClient` 内置 `executeSyncWithGovernance` 6 层管线统一完成预冻结、重试降级与幂等真实结算，直接读取 `result.billingSummary?.points ?? result.meta.chargedPoints` 作为 `consumedPoints`，**严禁外层再手动扣费**。
   - 后端再次用 Zod 校验 `toolId` 与角色/套餐权限（例如运营专员提问“成交额/积分”或非企业版提问“跨店对比”时，即使模型选错工具也会被后端门禁拦截返回 `FORBIDDEN_SCOPE` + 友好引导，绝不泄密）。
4. **强类型载荷与前端液态渲染（零幻觉、不拼装 A2UI 树）**：
   - 执行受控工具得到真实数据后，统一返回判别联合 `DashboardToolPayloadDto`（覆盖 `TREND`/`DISTRIBUTION`/`DONUT`/`TABLE`/`KPI` 及可选 `detailColumns` + `detailRows`），并由确定性纯函数 `formatDeterministicSummary(spec, payload)` 基于真实数字生成 1~2 句结论摘要（100% 来自 PG 聚合返回值，不由 LLM 复述数字）。
   - 前端将 `DashboardToolPayloadDto` 包裹在 `@lingshu/ui` 的 `LiquidSurfaceFrame` 中，按 `kind` 分发至 `ChartTrend` / `ChartDistributionBar` / `ChartDonut` / `DataTable` / `MetricCapsule` 渲染；「放大查看」居中弹窗直接复用 `detailColumns` + `detailRows` 渲染底层明细表，不让 LLM 拼装 `lingshu.basic` A2UI 节点树。

#### 2.3.4 个人 Pin 固定视角与 0 积分实时刷新

落在 `apps/api/src/modules/dashboard/dashboard-pin.repo.ts` 与 `dashboard-pin.service.ts`：

- 仓储所有方法（`listByUser`、`createWithLimit`、`updateById`、`softDeleteById`、`findById`）均强制显式参数 `tenantId: TenantId, userId: UserId`，并在 SQL 中叠加 `eq(dashboardPinnedViews.tenantId, tenantId)` 与 `eq(dashboardPinnedViews.userId, userId)`。
- **联动规则（`BR-05`）**：
  - 门店范围：实时跟随顶栏所选 `storeId`（并强制受当前用户最新 `authorizedStoreIds` 裁决）。
  - 时间窗：默认保持卡片自身 `defaultRange`（卡片内标明 `今日`/`近 7 天`/`近 30 天` 角标并支持卡内一键切换，杜绝图文不符）。
- **优雅降级**：若原 Pin 工具为 `query_store_comparison` 但租户已降级非企业版、或原指定门店已被调离/停用，执行器不抛 500，返回 `{ status: 'DEGRADED', degradedReason: '所属门店或权限范围已变更，当前视角暂不可读取' }`，前端卡片原位显示降级态与「取消固定」按钮。

#### 2.3.5 前端页面架构与深链增量改造

- **路由激活（`FR-CHG-01`）**：
  - `apps/web-merchant/src/router/routes.tsx`：移除 `/dashboard` 项的 `comingSoon: true`。
  - `apps/web-merchant/src/App.tsx`：将 `/dashboard` 路由指向懒加载的 `DashboardPage`。
  - 同步更新 `apps/web-merchant/src/router/merchant-nav.test.ts`。
- **深链增量改造（`FR-CHG-02`）**：
  - `apps/web-merchant/src/pages/crm/useLeadCenterController.ts`：在 `searchParams` 解析 `useEffect` 中新增 `if (searchParams.get('overdueOnly') === 'true') { setQuickPreset('OVERDUE'); }`（核验 `QuickLeadPreset` 枚举，若为 `'OVERDUE_FOLLOWUP'` 则对齐其真实值）。
  - `apps/web-merchant/src/pages/scrm/ScrmPage.tsx`：对 `searchParams.get('tab')` 做兼容归一化：`config` → `'settings'`，`live` → `'hosting'` 且在 `useEffect` 中自动 `setHostingFilter('HUMAN_TAKEOVER')`。
- **前端目录组织（严格遵守单文件 ≤ 300 行、U4 零色值类约束）**：
  - `apps/web-merchant/src/pages/dashboard/DashboardPage.tsx`（主画布编排与经营态自适应）
  - `apps/web-merchant/src/pages/dashboard/useDashboardController.ts`（快照加载、URL Query 同步、问数状态机、Pin CRUD 与刷新）
  - `apps/web-merchant/src/pages/dashboard/DashboardRadarPanel.tsx`（异常雷达与一键修复 `INSPECT_NAV` / `AGENT_CONTINUE`）
  - `apps/web-merchant/src/pages/dashboard/DashboardInsightsSplit.tsx`（公域声量 + 4 阶漏斗 + 渠道/数字员工/门店排行）
  - `apps/web-merchant/src/pages/dashboard/DashboardPinnedSection.tsx`（0~3 张 Pin 液态卡 + 放大查看弹窗）
  - `apps/web-merchant/src/pages/dashboard/DashboardBriefModal.tsx`（居中 `Modal size="lg"`：双 Tab 复用 `ProactiveBriefCard` 与 `ProactiveRoutinesTab`，运营隐藏配置 Tab）
  - `apps/web-merchant/src/pages/dashboard/dashboard-api.ts`（类型化 API 客户端）
  - **带入总管家统一协议**：所有「追问总管家 / 交给总管家 / 带入总管家继续办」按钮统一执行 `navigate('/workbench', { state: { prefillPrompt } })`，与现有 `WorkbenchPage` 续接协议 100% 对齐。

### 2.4 供评审的代码设计（for review check）

核心类型契约、数据库表与 RLS 迁移 SQL、6 工具白名单执行器、最前置积分预检与运营脱敏不变量、以及 `@lingshu/ui` 轻盈科技感视觉组件接口，因跨 `packages/shared`、`packages/db`、`packages/ui`、`apps/api` 与 `apps/web-merchant` 五个子系统，已完整沉淀至同目录代码设计附录 [CODE_DESIGN.md](CODE_DESIGN.md) 供架构与代码评审直接核验。

重点待审核点：
1. **单源 4 阶漏斗 SQL 严谨性**与**运营专员字段物理裁剪**：见 [CODE_DESIGN.md §2](CODE_DESIGN.md#2-聚合快照与运营脱敏不变量appsapi)。
2. **最前置只读积分预检（铁律 8）+ 6 工具白名单防越权**：见 [CODE_DESIGN.md §3](CODE_DESIGN.md#3-受控只读问数与-0-积分-pin-执行器appsapi)。
3. **Pin 并发上限 3 张事务锁与多租户 RLS 迁移**：见 [CODE_DESIGN.md §1](CODE_DESIGN.md#1-数据模型与-rls-迁移packagesdb--packagesshared)。
4. **轻盈科技感 UI 组件沉淀与 U4 零色值隔离**：见 [CODE_DESIGN.md §4](CODE_DESIGN.md#4-ui-视觉组件契约与前端深链改造packagesui--appsweb-merchant)。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| R-01 驾驶舱聚合涉及 10+ 业务表，单次请求 SQL 慢或 N+1 导致首屏超 600ms | 首屏加载卡顿、体验失去轻盈感 | 严格采用单轮 `Promise.all` 合并聚合 SQL（禁止按门店/渠道循环查库）；`leads` 按 `first_touch_at` 命中既有复合索引、`credit_ledger` 命中 `(tenant_id, created_at)`；加 60s 租户短缓存（余额与权限除外） | 本地真机 PG 16 + Redis 7 集成测试测量 P95 响应与 SQL 次数 |
| R-02 运营专员通过抓包或诱导「问数生图」套取成交额/积分成本/跨店数据 | 财务与经营敏感信息越权泄露 | ① 快照 DTO 在服务端物理剔除无 `billing.view` 字段；② 问数后端二次校验工具白名单与 `authorizedStoreIds`/`canViewFinancial`，不信任 LLM 输出 | 真机 PG 权限脱敏集成测试（覆盖快照与问数正反例） |
| R-03 未经 UI 设计师精修直接编码导致页面视觉平庸或偏离 V4 轻盈科技感 | 页面沦为传统死板报表，返工成本高 | 设置 **Task 0 UI 精修签核门禁**（先精修并同步 `lingshu-design-v4.html` `#dashboard` 再启动前端编码），视觉修饰统一沉淀到 `packages/ui/src/cockpit-stage.css` | 设计师签核 + `/ui-preview` 画廊比对 + `pnpm check:constraints`（U1–U8） |
| R-04 并发双击「固定到驾驶舱」突破单用户 3 张上限 | 数据约束破坏、页面布局溢出 | `createWithLimit` 事务内使用 `pg_advisory_xact_lock(hashtext(tenantId || ':' || userId))` 串行检查 `count < 3` | 真机 PG 并发 Promise.all 集成测试验证仅 3 条成功 |
| R-05 946 早报尚未生成或单模块未接入导致首屏报错或空洞 | 新商家体验割裂 | 冷启动自动切 3 步点亮画布；未接入模块返回 `available: false` 温和展示「数据接入中」；无今日早报时回退最近一期或展示「立即生成今日早报」 | 前端 5 态单测 + 浏览器实测 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| --- | --- | --- | --- |
| 数据库迁移 `0068_merchant_cockpit_pins.sql` | 向后完全兼容：仅新增独立表 `dashboard_pinned_views` 与 RLS 策略，不修改任何存量表结构 | 无 breaking change | 先执行 DB 迁移，再发布 `apps/api`，最后发布 `apps/web-merchant` |
| `/crm` 与 `/scrm` 深链参数扩展（`FR-CHG-02`） | 向后完全兼容：`/crm` 仅增量解析 `overdueOnly=true`；`/scrm` 对 `config`/`live` 做向后兼容别名映射，原有 `tab=settings`/`hosting` 不受影响 | 无 breaking change | 随 `apps/web-merchant` 一并发布 |
| 侧栏 `/dashboard` 入口（`FR-CHG-01`） | 仅移除 `comingSoon: true`，权限仍沿用既有的 `brief.view`（三角色均已内置） | 无 breaking change | 需先确保 `apps/api` 已上线 `/api/v1/merchant/dashboard/*` 接口 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| --- | --- | --- | --- | --- |
| **T0：UI 设计师整体视觉精修与签核（实施前置门禁）** | D-01, UI-01, NFR-03 | 修改：`docs/design/lingshu-design-v4.html`（补充 `#dashboard` 高定样板）；可选更新：`mai-specs/908-merchant-business-cockpit/spec/prototype/index.html` | 本方案评审通过 | 输出「轻盈、科技感、美观」5 态高定视觉定稿（含 1440/1280/768px 断点、问数输入坞微光态、漏斗阶梯色相、异常呼吸点与 Pin 弹窗规格），获用户/设计师签核后解锁 T4~T6 前端编码 |
| **T1：共享契约与数据库 Schema/迁移** | D-04, NFR-02 | 新增：`packages/shared/src/dashboard.ts`、`packages/db/src/schema/dashboard.ts`、`packages/db/migrations/0068_merchant_cockpit_pins.sql`；修改：`packages/shared/src/index.ts`、`packages/shared/src/ids.ts`（`IdFactory.dashboardPin`）、`packages/shared/src/errors.ts`（`DASHBOARD_PIN_LIMIT_REACHED`）、`packages/shared/src/tenant.ts`（`RedisKeys.dashboardSnapshot`）、`packages/db/src/schema/index.ts` | 无 | `DashboardSnapshotDto`/`DashboardToolPayloadDto`/`DashboardQuerySpec`/`DashboardPinIdSchema` 等 SSOT 导出完成；新表无物理外键、含全中文 `COMMENT` 与 `FORCE RLS`；真机 PG 迁移与 RLS 隔离通过 |
| **T2：后端聚合快照、单源漏斗与 6 类异常雷达** | D-02, FR-01~07, BR-01/02/03/06 | 新增：`apps/api/src/modules/dashboard/dashboard.constants.ts`、`dashboard-snapshot.service.ts`、`dashboard-metric-tools.ts`、`merchant-dashboard.routes.ts`；修改：`apps/api/src/app.ts`（注册路由） | T1 | 4 阶漏斗（`first_touch_at` + `QUALIFIED`/`WON`）单调不倒挂、5 动作省人 ROI 与 5 域数字员工对账准确、运营专员财务字段物理裁剪、6 类异常红灯优先且零裸 ID；真机 PG+Redis 集成测试全绿且测试数据零残留 |
| **T3：后端受控问数引擎与 0 积分 Pin 仓储服务** | D-03, D-04, FR-08/09, BR-04/05 | 新增：`apps/api/src/modules/dashboard/dashboard-ask.service.ts`、`dashboard-pin.repo.ts`、`dashboard-pin.service.ts`、`dashboard.pg-redis.integration.test.ts` | T1, T2 | 最前置只读积分预检（`estimateHold` + `credit_accounts` → `BILLING_INSUFFICIENT_CREDITS` / `CREDIT_ACCOUNT_FROZEN`）0 LLM 拦截验证通过；`ModelRuntimeClient.chat.invoke` 统一结算无双重扣费；6 工具白名单防越权通过；Pin 并发上限 3 张、个人隔离、0 积分刷新与 `DEGRADED` 降级真机集成测试全绿 |
| **T4：`@lingshu/ui` 轻盈科技感驾驶舱视觉组件沉淀** | D-01, UI-01, NFR-03 | 新增：`packages/ui/src/cockpit-stage.css`、`packages/ui/src/ai/cockpit-ask-dock.tsx`、`packages/ui/src/cockpit-funnel.tsx`、`packages/ui/src/cockpit-roi-strip.tsx` 及单测；修改：`packages/ui/src/tokens.css`（新增视觉 Token 真源）、`packages/ui/src/index.tsx`、`apps/web-admin/src/gallery/registry.ts` | T0, T1 | 严格还原 T0 视觉定稿；新增色值/微光/阴影字面量全落 `tokens.css`，`cockpit-stage.css` 仅引用 `var(--...)`；零紫色、纯明亮科技蓝 AI 按钮、单层聚焦环、等宽数字；登记画廊 `registry.ts` 且 `pnpm check:constraints`（U1–U8）全绿 |
| **T5：商家端 `/dashboard` 页面、居中弹窗与深链改造** | D-05, FR-01~10, FR-CHG-01/02 | 新增：`apps/web-merchant/src/pages/dashboard/*`（主页面、Controller、雷达、双栏洞察、Pin 区与放大弹窗、历史早报/946 配置居中弹窗、API 客户端及单测）；修改：`apps/web-merchant/src/router/routes.tsx`、`apps/web-merchant/src/App.tsx`、`apps/web-merchant/src/router/merchant-nav.test.ts`、`apps/web-merchant/src/pages/crm/useLeadCenterController.ts`、`apps/web-merchant/src/pages/scrm/ScrmPage.tsx` | T2, T3, T4 | 移除 `/dashboard` 占位正式上线；5 种经营/角色态全通；零抽屉、零原生控件、零色值类；`/crm?overdueOnly=true` 与 `/scrm?tab=config\|live` 深链闭环；前端单测与联调全绿 |
| **T6：全量门禁校验与 `web-design-guidelines` 离线逐行审计** | AC-09, NFR-01~04 | 验证所有改动文件 | T2, T3, T5 | 运行 `pnpm check:constraints`、`typecheck`、真机 PG+Redis 集成测试（数据零残留），并离线直读 `.agents/skills/web-design-guidelines/references/command.md` 逐行审计，P0/P1 a11y 缺陷清零 |
