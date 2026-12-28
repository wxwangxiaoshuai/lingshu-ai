# AI 搜店获客（GEO）商家端与工作台卡片 UX 全面重构 技术方案

> Feature：`915-geo-ux-redesign` | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（2026-12-28 修订版） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@aecb4767` | 状态：已按 [design_review.md](../review/design_review.md)（F-01~F-05）修订，待复评

[返回需求简报](../BRIEF.md) · [查看产品 PRD](../spec/PRD.md) · [查看静态原型](../spec/prototype/index.html)

## 需求依据与验收

本方案唯一需求真源为 [spec/PRD.md](../spec/PRD.md)，完整覆盖：
- **新增与变更需求**：`FR-01` ~ `FR-10`、`FR-C01` ~ `FR-C04`、`UI-01`
- **业务规则与非功能红线**：`BR-01` ~ `BR-06`、`NFR-01` ~ `NFR-03`
- **验收标准**：`AC-01` ~ `AC-08`
- **UI 规范依据**：`.agents/skills/lingshu-ui-ux/SKILL.md`、`docs/design/lingshu-design-v4.html`、`.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`、`.agents/rules/12-ui-gate.md`

> **路由口径核实**：现有商家端真实路由在 `apps/web-merchant/src/App.tsx` 中注册为 `/geo`（PRD 中按源码目录写作 `/growth/geo`），且 `@lingshu/shared` 的 `ALLOWED_MERCHANT_ROUTE_PREFIXES` 已内置 `'/geo'`。本方案沿用真实路由 `/geo`（兼容 `?tab=keywords|anchors|syndicate|poi`），不新增或改动路由前缀。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **零后端改路由、零数据库迁移（MVP 最小闭环）**：全量复用 934/933/932/935 既有控制面接口，仅对齐前端 `geo-api.ts` 与后端真实契约（批量探测 `keywordIds[]`、批量派发入参 `BatchDispatchGeoSyndicateBody` 与四数组返回体 `{ dispatched, scheduled, queuedOffline, failed }`、渠道指标 `storeId`/`windowDays`、当前租户推荐平台改读既有 `GET /api/v1/merchant/tenant/profile`、并修正 `getIndustryPlaybooks` 目录数组类型声明）。
2. **四步闭环轻工作台 + 单窗多平台创作审稿合一**：将 `/geo` 从「3 Tab 拼盘 + 4 弹窗割裂」重构为「迎新画布（0 数据态）→ 顶部全局周期/KPI/行动指引条 → 4 个大白话纯净 Tab + 统一创作审稿居中大弹窗」，并与工作台 `geo_variant_editor` 共享同一套审稿精修核心组件，彻底消除双端能力漂移。
3. **严格遵守双 UI 门禁与五类 A2UI 动作契约**：
   - 全量复用 `@lingshu/ui` 现有原语与复合组件（零新增 `@lingshu/ui` 导出，零原生 `<button>/<input>/<select>/<textarea>`，零 `Drawer`，零硬编码 Hex/紫粉，业务层只写布局类）。
   - 5 张工作台 GEO 卡片严格收口于 `LOCAL_UI / INSPECT_NAV / AGENT_CONTINUE / DIRECT_API / HITL_DECISION`，仅在 `a2ui-business-cards.tsx` 中为 `geo_publish_approval_card` 增补白名单 `'INSPECT_NAV'` 以直连统一审稿窗。
   - 交付前强制执行 `pnpm check:constraints`（U1–U8）与 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计。
4. **不做范围**：不改动管理端 `/geo-governance`、不新增 DB 表或迁移 SQL、不修改套餐计费/合规/桌面端协议、不引入抽屉容器。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Merchant["apps/web-merchant（商家端）"]
        Page["GrowthGeoPage (/geo)<br/>页头全局周期 · 高危TopBanner · TRIAL提示"]
        Onboard["GeoOnboardingCanvas<br/>0数据3步迎新画布"]
        Guide["GeoActionGuideBar<br/>动态优先级建议条"]
        KPI["GeoKpiStrip<br/>4格KPI + 环形提及率"]

        subgraph Tabs["4 个纯净大白话 Tab"]
            T1["Tab1: GeoSearch + GeoProbeModal + GeoProofModal<br/>搜索筛选 · 批量重查 · 语义胶囊 · 防误触淘汰"]
            T2["Tab2: GeoAnchor + GeoAnchorModal<br/>左60%实时预览(手/电) + 右40%状态 · 同窗编辑并公开"]
            T3["Tab3: GeoContent + GeoContentStudioModal<br/>1行汇总条 · 选平台→流式轨→多平台切页审稿→batchDispatch"]
            T4["Tab4: GeoPoiPanel<br/>4平台2×2核对卡 + 周边同行痛点带参跳/workbench"]
        end

        WB["WorkbenchPage (/workbench)<br/>geo_variant_editor 复用同一审稿面板"]
        API["api/geo-api.ts + geo-generate-stream.ts<br/>对齐 @lingshu/shared Zod SSOT"]
    end

    subgraph UI["packages/ui/src/ai（5 张工作台 GEO 卡片）"]
        Cards["GeoDiagnosisCard · GeoRealtimeProbeCard<br/>GeoAnchorSyncCard · GeoPublishApprovalCard · GeoMultiSyndicateCard"]
        Reg["a2ui-business-cards.tsx<br/>geo_publish_approval_card 增补 INSPECT_NAV"]
    end

    subgraph Backend["apps/api（既有接口 · 零改动）"]
        B1["/api/v1/merchant/geo/*<br/>overview · keywords · probes · anchor-pages · syndicate · poi-audits"]
        B2["/api/v1/merchant/tenant/profile<br/>当前租户行业 playbook.recommendedChannels"]
        B3["/api/v1/merchant/map/stores/:storeId/radar/latest"]
        B4["/api/v1/merchant/desktop/overview & executions/*"]
    end

    Page --> Onboard
    Page --> KPI
    Page --> Guide
    Page --> Tabs
    T1 -.带问题直入.-> T3
    T3 --> API
    T1 --> API
    T2 --> API
    T4 --> API
    WB --> T3
    Cards --> Reg
    Reg -.INSPECT_NAV / routePath:'/geo'.-> WB
    API --> B1
    API --> B2
    API --> B3
    API --> B4
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| 创作与审稿弹窗统一方案 | 新增 `GeoContentStudioModal`（支持 `compose` / `review` / `workbench-refine` 三入口）+ 纯视图 `GeoVariantReviewPane`，工作台 `GeoVariantEditor` 改为薄包装直接复用，彻底消除主页面与工作台在标签/配图/信息卡重绘/扫码/回填上的能力分裂 | 备选：继续双写维护两套弹窗，会导致合规修订与配图逻辑持续漂移 | 已确认（符合 PRD FR-07/08/10） | §2.3.4, §2.4 |
| 多平台流式生成状态容器 | `useGeoContentStudio` 用 `variantsByKey: Record<string, GeoSyndicateItemDto>` + `streamTextByKey` 按 `keywordId:channel` 归档，切页即时可读，彻底解决旧版 `open(event.item)` 后一篇覆盖前一篇的缺陷 | 备选：等 `done` 事件再一次性展示，会丢失流式实时反馈体验 | 已确认（FR-08） | §2.1.2, §2.4 |
| 店内电脑助手在线态探测 | 复用既有 `GET /api/v1/merchant/desktop/overview`，按当前门店过滤 `devices.filter(d => d.online && (!storeId \|\| !d.storeId \|\| d.storeId === storeId)).length`，避免多店场景跨店误判；接口失败时安全降级为「未知/离线」并允许切换云端抽查 | 备选：直接读顶层全租户 `onlineCount` 会导致多店误判；或在 `/geo/overview` 后端加字段，违背零后端改动约束 | 已确认（FR-04/05, BR-04, F-05） | §2.1.3, §2.2.2 |
| 地图痛点「拍条短视频」带参跳转 | 复用 954 既有 `/workbench` 的 `location.state.prefillPrompt` 一次性预填机制（只填输入框不自动发送），与页头「让总管家帮我办」机制统一 | 备选：跳 `/viral` 另造 URL 参数解析逻辑，需改造追爆页且超出范围 | 已确认（FR-01, FR-09） | §2.3.5 |
| 名片实时预览刷新策略 | Tab 2 左侧常驻 `iframe`（`sandbox=""`），初始化及保存/发布后调用既有 `geoApi.preview(...)` 获取 HTML `srcDoc`，手机/电脑切换仅改外框容器宽度（375px vs 100%），零额外请求 | 备选：在前端手写一套名片 HTML 渲染器，会与后端公开页模板漂移 | 已确认（FR-06） | §2.3.3 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本需求**无数据库表或字段变更**，复用 `@lingshu/shared` 既有 DTO。前端新增 3 个纯内存视图模型（均位于 `apps/web-merchant/src/pages/growth/`）：

| 类型名 | 所在文件 | 关键字段与用途 |
| ------ | -------- | -------------- |
| `GeoActionGuideItem` | `geo-page-helpers.ts` | `{ id: 'anchor' \| 'poi' \| 'keywords'; tone: 'info' \| 'success'; message: string; primaryLabel: string; targetTab: GeoTabKey; secondaryLabel?: string; secondaryTab?: GeoTabKey }` — 顶部行动指引条计算结果（BR-02） |
| `GeoStudioStep` | `useGeoContentStudio.ts` | `'compose' \| 'streaming' \| 'review'` — 统一创作审稿弹窗三态机 |
| `GeoStudioVariantState` | `useGeoContentStudio.ts` | `{ key: string; keywordId: string; channel: GeoSyndicateChannel; status: 'pending' \| 'streaming' \| 'ready' \| 'failed'; streamTitle: string; streamBody: string; item?: GeoSyndicateItemDto; failReason?: string; checked: boolean; publishMode: GeoSyndicatePublishMode }` — 多平台同窗无覆盖状态槽 |

#### 2.1.2 数据流设计

**多平台同窗创作、流式生成、审稿与批量派发状态流（FR-07 / FR-08）**：

```mermaid
sequenceDiagram
    actor User as 门店老板/运营
    participant Modal as GeoContentStudioModal
    participant Hook as useGeoContentStudio
    participant API as geoApi / SSE

    User->>Modal: 点击「写文章抢推荐 / 帮我写新文章」
    Modal->>API: GET /api/v1/merchant/tenant/profile（缓存于会话态）
    API-->>Modal: playbook.recommendedChannels（自动高亮并默认勾选）
    User->>Modal: 选问题 + 勾选平台（TRIAL 限 1 个；M×N ≤ 20）+ 点击「开始帮我写」
    Modal->>Hook: startBatchGenerate(keywordIds, channels, code)
    Hook->>API: POST /geo/syndicate/batch-generate/stream (SSE)
    loop 每个平台
        API-->>Hook: channel_started / delta / item / failed
        Hook->>Hook: 写入 variantsByKey[kw:ch]（不覆盖其他平台）
        Note over Hook: complianceState !== 'PASS' 或 failed 时<br/>自动 checked = false
    end
    API-->>Hook: done（批次汇总）
    Hook->>Modal: 切至 step='review'，默认激活首篇 ready 平台
    User->>Modal: 切平台标签审阅 / 改文字标签配图 / 保存重检
    Modal->>API: PATCH /geo/syndicate/:id (expectedUpdatedAt)
    API-->>Hook: 更新该槽位 item，合规通过后恢复可选
    alt 付费版且具备发布/草稿权限
        User->>Modal: 选择「马上发 / 2小时后 / 明早10点」→ 一键全部发布
        Note over Hook: 预约提交时不对 MANUAL_PACK / MANUAL_COPY_PACK 传 scheduleAt
        Modal->>API: POST /geo/syndicate/batch-dispatch (scheduleAt, idempotencyKey)
        API-->>Modal: dispatched[] / scheduled[] / queuedOffline[] / failed[]
        Modal->>User: toast 汇总四类结果，公众号需扫码态原位展示 GeoPublicationCode
    else 体验版（TRIAL · allowAutoPublish=false）
        User->>Modal: 不走 batchDispatch，仅保留「保存修改 / 复制去发 / 核准图文包(geoApi.publish)」+ 升级提示
    end
```

**失败与边界路径**：
- **SSE 中途报错或余额不足**：`consumeSyndicateGenerateStream` 抛出 `MerchantApiError`，`step` 保留在当前弹窗并用 `InlineCallout(tone="error")` 展示 `readableSyndicateFailReason`，已成功的槽位保留可审阅；若 0 篇成功，提供「返回修改选择」按钮回到 `compose` 步。
- **部分平台合规未通过**：`complianceState !== 'PASS'` 槽位自动取消发布勾选、标签角标标红、高亮提示需修订原因；点击「保存修改并重检」走 `geoApi.updateVariant(..., { expectedUpdatedAt })` 乐观锁保存，若返回 409 冲突则提示刷新最新稿件，通过后自动恢复勾选能力。
- **批量派发四类回执与边界拦截（F-02）**：
  - `POST /geo/syndicate/batch-dispatch` 真实返回 `{ dispatched, scheduled, queuedOffline, failed }` 四数组，前端汇总提示分别展示「已发起 N 篇 / 已预约 N 篇 / 电脑离线已入队 N 篇 / 失败 N 篇（列出首条原因）」。
  - **体验版（`TRIAL`）**：后端 `batchDispatch` 入口对 `allowAutoPublish=false` 直接抛 403，因此 `trial === true` 时审稿窗隐藏「一键全部发布 / 全部先存草稿」，不调用 `batchDispatch`，仅保留「保存修改」「复制去发」「核准图文包（调既有 `geoApi.publish`）」并展示升级至轻量获客组提示。
  - **人工图文包（`MANUAL_PACK` / `MANUAL_COPY_PACK`）预约保护**：后端对人工图文包传 `scheduleAt` 直接抛 400；当用户选择「2 小时后 / 明早 10 点」预约时，前端在构造 `batchDispatch` 请求体时自动不对 `channel === 'MANUAL_PACK' || publishMode === 'MANUAL_COPY_PACK'` 的条目附带 `scheduleAt`（改为即时核准生成复制包），并在结果提示中注明人工图文包已立即准备好可直接复制。
- **公众号管理员扫码**：当 `channel === 'WECHAT_MP'` 且 `publishStatus ∈ {'DISPATCHING', 'NEED_HUMAN'}` 且存在 `desktopExecutionId` 时，在审稿面板原位挂载既有 `GeoPublicationCode`（5 秒轮询短效码 + 15 秒冷却「刷新验证码」+「取消发布」）。

#### 2.1.3 接口设计

**1. 既有前端 API 客户端对齐修复（`apps/web-merchant/src/api/geo-api.ts`，后端零改动）**：

| 方法 | 变更前 | 变更后（对齐 `@lingshu/shared` 与 `apps/api` 真实契约） | 关联需求 |
| ---- | ------ | ------------------------------------ | -------- |
| `geoApi.probe` | `(id: string, probeMode: string)` | `(keywordIds: string \| readonly string[], probeMode: GeoProbeMode)`，内部统一转为数组提交 `POST /probes/run` | FR-04, FR-05 |
| `geoApi.batchDispatch` | 入参误用 `scheduledAtIso` / `slotId`；返回误声明 `{ dispatched, rejected }` | 入参直接复用 `BatchDispatchGeoSyndicateBody`（`scheduleAt?: string`、`targetSlotId?: string`、`allowOfflineQueue?: boolean`）；返回类型修正为 `{ dispatched: ReadonlyArray<{ contentId: string; executionId: string; status: string }>; scheduled: ReadonlyArray<{ contentId: string; scheduledAt: string; scheduleNonce: string }>; queuedOffline: ReadonlyArray<{ contentId: string; executionId: string }>; failed: ReadonlyArray<{ contentId: string; code: string; message: string }> }` | FR-08, F-02 |
| `geoApi.getTenantPlaybook` | 无（旧 `getIndustryPlaybooks` 误声明为返回当前租户 `currentPlaybook`） | 新增只读封装：`GET /api/v1/merchant/tenant/profile` → 返回当前租户 `industry`、`subIndustry` 与 `playbook`（含 `displayName`、`recommendedChannels`、`contentAngleHints`、`antiDiversionStrict`）；同步将既有 `getIndustryPlaybooks()` 返回类型修正为全行业目录数组 | FR-07, F-01 |
| `geoApi.getChannelMetrics` | 无参 `GET /syndicate/channel-metrics` | `(params?: { storeId?: string; windowDays?: '7' \| '30' \| '90' })`，拼接查询参数 | FR-01, FR-C02 |
| `geoApi.getDesktopOnlineStatus` | 无 | 新增只读封装：`getDesktopOnlineStatus(storeId?: string)` 调用 `GET /api/v1/merchant/desktop/overview`，按 `devices.filter((d) => d.online && (!storeId \|\| !d.storeId \|\| d.storeId === storeId)).length` 计算当前门店可用在线台数并返回 `{ onlineCount: number; hasOnlineDevice: boolean }`（失败静默降级 `{ onlineCount: 0, hasOnlineDevice: false }`） | FR-04, FR-05, BR-04, F-05 |

**2. 既有 A2UI 业务卡动作白名单微调（`packages/ui/src/ai/a2ui-business-cards.tsx`）**：
- `geo_publish_approval_card` 的 `allowedActionKinds` 由 `['LOCAL_UI', 'HITL_DECISION', 'DIRECT_API', 'AGENT_CONTINUE']` 增补 `'INSPECT_NAV'`，使单渠道审批卡的「打开看全文和配图」按钮可合法派发 `{ kind: 'INSPECT_NAV', target: { modalKind: 'geo_variant_editor', refId: contentId } }`（严格在既有 5 类动作与既有 `modalKind` 白名单内）。

### 2.2 分模块详细设计

#### 2.2.1 主壳层、迎新画布与动态行动指引（FR-01, FR-02, FR-03, FR-C01）

- **涉及文件**：`GrowthGeoPage.tsx`、`GeoKpiStrip.tsx`、`GeoOnboardingCanvas.tsx`（新增）、`GeoActionGuideBar.tsx`（新增）、`geo-page-helpers.ts`。
- **页头控制区**：
  - 标题与副标题对齐 `COPY-01`：「AI 搜店获客」/「让顾客在豆包、DeepSeek、腾讯元宝搜本地好店时，主动推荐你的门店。」
  - 全局 `SelectInput` 周期选择（`近 7 天 / 近 30 天 / 近 90 天`）绑定 `days` 状态，切换时同步刷新 `getOverview(id, days, model)` 与 `getChannelMetrics({ storeId: id, windowDays: days })`；ROI 弹窗内同步显示并共享同一 `days` 状态。
  - 多店时渲染门店 `SelectInput`（单店 `stores.length <= 1` 自动折叠，BR-01）；切店由 `<Workspace key={currentStoreId} />` 自动重置全页筛选与弹窗状态。
  - 「让总管家帮我办」次按钮：调用 `go('/workbench', { state: { prefillPrompt: buildGeoConciergePrompt(storeName, guide) } })`，只预填不自动发送。
  - 主按钮「查一下 AI 怎么推荐我」（有 `edit` 权限时展示）。
- **警示与引导三层分离（BR-02）**：
  1. **高危阻断层**：`downgradeGraceDeadlineAt`（仅 `tenant_owner` 展示「选择保留门店」按钮）与 `adminForceOffline` 独立使用 `TopBanner(tone="warn")`，永不折叠或降级。
  2. **体验版轻提示层**：`r.planCode === 'TRIAL'` 时在页头下方展示 `InlineCallout(tone="warn")`，提示「名片尚未对外公开」并带「升级开启全网推荐 →」跳 `/settings/billing`。
  3. **新手迎新态 vs 日常行动指引**：
     - 判定 `isFirstTimeEmpty(data)`: `data.terms.length === 0 && data.anchors.length === 0 && data.items.length === 0`。
     - 为 `true` 时隐藏 4 格 KPI 与 4 Tab，渲染 `GeoOnboardingCanvas`（3 步说明卡 + 唯一主按钮「立即免费查一次 →」）。
     - 为 `false` 时渲染 `GeoKpiStrip`（文案对齐 `COPY-03`）+ `GeoActionGuideBar`（按 `名片未公开/缺资料 > 4 大平台存在信息不一致 > 有问题还没推荐我` 取前 1–2 项直达按钮；全部完成时展示正向保持提示）。
- **4 个纯净 Tab（FR-C01）**：
  - `keywords`（顾客怎么搜我 + 活跃数）、`anchors`（官方门店名片 + 状态角标）、`syndicate`（发文章抢曝光 + 稿件数）、`poi`（地图信息与周边同行 + 差异数或「全部一致」）。
  - URL `?tab=poi` 直接解析为 `'poi'` 落位第 4 Tab，不再归并到 `syndicate`。

#### 2.2.2 Tab 1「顾客怎么搜我」与探测/原话弹窗（FR-04, FR-05, FR-C03）

- **涉及文件**：`GeoSearch.tsx`、`GeoProbeModal.tsx`（新增，拆分以保持单文件 ≤ 300 行）、`GeoProofModal.tsx`。
- **筛选、排序与搜索**：
  - 筛选胶囊（`SegmentedControl` 或语义 `Button` 组）：`全部(N)` / `还没推荐我(N)` / `已推荐我(N)` / `已停用(N)`（`COPY-06`）。
  - 判断函数 `keywordMentionState(k, recentProbes)`：检查该词最近 3 引擎结果——全未提及或存在未提及且无任何已提及记为 `unmentioned`；至少 1 引擎提及记为 `mentioned`；无结果记为 `unprobed`。默认列表按 `unmentioned` 置顶排序。
  - 实时搜索框过滤 `keyword` 与 `competitorNames`。
- **批量选择与批量条**：
  - 仅在活跃态且具备 `edit` 权限时在首列渲染 `@lingshu/ui` `Checkbox`（含表头全选当前筛选页，单次批量写文章勾选上限为 10 个问题，与 `BatchGenerateGeoSyndicateBodySchema.keywordIds.max(10)` 对齐，超限时提示并在弹窗前置拦截）。
  - 选中 ≥ 1 条时在表格上方浮现轻量批量操作条：显示「已选 N 个问题」+「一起重新查一次」（打开 `GeoProbeModal` 传 `keywordIds`）+「一起写文章抢推荐」（打开统一创作弹窗预填 `keywordIds`）+「取消选择」。
- **三引擎语义胶囊与 AI 原话弹窗（FR-C03）**：
  - 遍历 `DOUBAO / DEEPSEEK / YUANBAO`：渲染带状态圆点的语义胶囊按钮（`StatusBadge` 内嵌于 `Button(variant="ghost", size="sm")`）——`排第 N`（绿）、`提到了我`（绿）、`没提我`（橙）、`查询中`（灰脉冲）、`失败/未查`（灰）。
  - 点击有效胶囊打开 `GeoProofModal`（标题改为「AI 是这样回答的」），底部新增「针对这个结果写文章抢推荐 →」按钮，回调传入当前 `keywordId` 直接打开统一创作弹窗。
- **操作列收口与防误触淘汰（FR-05）**：
  - 行尾收口为 1 个主动作（未推荐显示「写文章抢推荐」，已推荐显示「重查一下」）+ `@lingshu/ui` `DropdownMenu`（`⋯` 更多：编辑问题 / 重新查一次 / 不查这个问题了）。
  - 「不查这个问题了」点击后弹出二次确认居中 `Modal`（标题 `确定不查这个问题了吗？`，说明归档后不再监测，可选输入「换一个新问题来查（可选）」，确认按钮 `variant="danger"`）。
- **探测弹窗（`GeoProbeModal.tsx`）**：
  - 使用 `@lingshu/ui` `RadioGroup` 展示两种探测方式（`COPY-09`）：
    - `DESKTOP_REAL`：「用店内电脑实查（推荐 · 免费）」（三引擎共 1 次，0 能量点）；当 `desktopOnline` 且有 `desktop.operate` 权限时默认选中；离线时展示暖色提示「店内电脑助手当前离线」+「去绑定电脑助手」链接（`/settings/desktop`），并自动默认切到云端抽查。
    - `CLOUD_LIGHT`：「云端快速抽查（5 能量点 / 个）」。
  - 表格底部一行汇总：`监测问题 {used}/{max} · 本月免费实查 {probeUsed}/{probeLimit} 次 · 店内电脑助手：{在线 N 台 / 当前离线}`。

#### 2.2.3 Tab 2「官方门店名片」实时预览与一步公开（FR-06, BR-05）

- **涉及文件**：`GeoAnchor.tsx`、`GeoAnchorModal.tsx`、`GeoAnchorPreview.tsx`。
- **双栏实时预览布局（桌面 60:40，窄屏纵向堆叠）**：
  - **左栏（实时预览画布）**：顶部「顾客点开看到的样子」+ `SegmentedControl`（`手机上` / `电脑上`）。挂载受控 `iframe`（`sandbox=""`、`title="官方门店名片实时预览"`、`srcDoc={previewHtml}`），初始自动拉取 `geoApi.preview(anchorPayload(page, initial(page), page.templateCode))`；切换 `手机上` 时外框居中限宽 `max-w-[375px]`，切换 `电脑上` 时 `w-full`。
  - **右栏（公开状态与完善度面板）**：
    - 顶部展示公开状态徽章、公开链接（在线时可复制/新窗口打开）及 `Progress` 资料完善度进度条（基于 `storeName / mainBusiness / city / address / businessHours / contactPhone / coverUrl` 7 项计算百分比与缺项提示）。
    - 若 `p.pendingDiffJson?.diff` 存在待同步经营资料变更，右栏顶部用 `InlineCallout(tone="info")` 给出「经营资料有更新，核对并同步」一键打开编辑弹窗。
    - 保留「审核通过后自动同步经营资料」`Checkbox`、`30 天被 AI 读取 / 扫码 / 拨号` 精简指标与「修改名片内容」「核对并公开更新」按钮。
- **编辑弹窗同窗一步公开（`GeoAnchorModal.tsx`）**：
  - 弹窗使用 `viewport="stable"` + 3 Tab（`基本资料 / 信任背书 / 联系方式`），切换不抖动。
  - 将「访问网址路径（企业路径/门店路径）」折叠进可展开的「更多设置」区（默认收起，点击切换展开）。
  - 页脚权限严格隔离（FR-06）：
    - 仅具备 `content.generate`：显示「先存草稿」；
    - 同时具备 `content.publish`：显示次按钮「先存草稿」+ 主按钮「保存并核对公开 →」（当 `p.adminForceOffline` 时禁用并提示平台已暂停公开）。
  - 点击「保存并核对公开 →」流程：
    1. 先调用 `geoApi.upsertAnchorPage(...)` 落盘草稿并拿到返回的最新 `savedPage`（含新 `snapshotVersion`、`factsComplete`、`complianceState`）；
    2. 校验 `publishBlockReason(savedPage)`：若存在阻断原因（如缺必填资料或内容安全未通过），留在编辑态并用 `InlineCallout(tone="error")` 提示原因（草稿已保存）；
    3. 若校验通过，**不关闭弹窗**，同窗切至 `step = 'confirm-publish'` 展示新旧差异对比与最新 `savedPage.snapshotVersion`，点击「确认公开更新」直接调用 `geoApi.publishAnchorPage(savedPage.id, savedPage.snapshotVersion)` 完成上线。

#### 2.2.4 Tab 3「发文章抢曝光」与统一多平台创作审稿窗（FR-07, FR-08, FR-C02, BR-03, BR-05）

- **涉及文件**：`GeoContent.tsx`、`GeoContentStudioModal.tsx`（新增）、`GeoVariantReviewPane.tsx`（新增）、`useGeoContentStudio.ts`（新增）、`GeoChannelMetrics.tsx`（改为弹窗内容）、`apps/web-merchant/src/pages/workbench/GeoVariantEditor.tsx`（改为薄包装复用 `GeoVariantReviewPane`），旧 `GeoContentReviewModal.tsx` / `useGeoContentReview.ts` 由新模块替换删除。
- **Tab 3 主列表区精简（FR-C02）**：
  - 顶部 1 行紧凑汇总条：汇总 `metrics` 得出 `累计已发 N 篇 · 已被 AI 引用 N 篇 · 带来咨询 N 条`，右侧「看每个平台的效果 →」点击弹出居中 `Modal` 展示 `GeoChannelMetrics` 明细表。
  - 工具栏：状态筛选胶囊（`全部 / 待发布 / 定时排队 / 已发布 / 需处理`）+ 右上角主按钮「帮我写新文章」（有 `edit` 权限时展示）。
  - 首屏直接展示稿件 `LightTable`（移除旧版固定在列表上方的写稿表单与右栏地图面板）；行尾操作为「看看并发布」（待发布/需处理）或「查看稿件」（已发布），定时中保留「取消排期」。
- **统一创作审稿弹窗（`GeoContentStudioModal.tsx`）**：
  - **步骤 1（`compose` 选问题与平台）**：
    - 打开时按需拉取 `geoApi.getTenantPlaybook()`（调用既有 `GET /api/v1/merchant/tenant/profile`，缓存于会话态），将 `playbook.recommendedChannels` 标记 `同行最容易被 AI 引用` 徽章并默认勾选（若 `trial === true`，默认仅勾选推荐首项）。
    - 勾选平台列表包含全部 7 平台 +「自己复制去发（人工图文包）」。**体验版（`TRIAL`）**：已选 1 个平台时，勾选其他平台改为单选替换或禁用其余并展示温和升级提示条（跳转到 `/settings/billing`）。
    - **批量上限前置防呆（F-04）**：实时校验 `keywordIds.length <= 10` 且 `keywordIds.length × channels.length <= 20`（对齐后端 `BatchGenerateGeoSyndicateBodySchema` 10 词上限与 `BatchDispatchGeoSyndicateBodySchema` 20 条上限）；超出时在底部展示 `InlineCallout(tone="warn")` 提示「单批最多同时生成并派发 20 篇（且不超过 10 个问题），请精简勾选」并禁用开始按钮。
    - **防限流规则（BR-03）**：`XIAOHONGSHU`、`DOUYIN_IMAGETEXT` 标注「防限流不留电话」；仅勾选防限流平台时自动隐藏进店暗号输入框并清空 `softAttributionCode`。
    - 页脚主按钮：`开始帮我写（{n} 篇）`。
  - **步骤 2（`streaming` 流式生成轨）**：
    - 左侧/顶部使用 `@lingshu/ui` `StepRail` 实时展示各平台生成状态（排队中 / 撰写中 / 安全检查通过 / 生成失败），右侧实时流式预览当前正在生成的平台正文；每收完一篇 `item` 立即写入 `variantsByKey`，不覆盖任何已有平台。
  - **步骤 3（`review` 同窗多平台审稿与批量派发）**：
    - 顶部展示多平台切换标签栏（每项含 `Checkbox` 控制是否纳入本次批量发布 + 平台名 + 安全状态绿/红圆点；失败或未通过安全检查的平台自动取消勾选且禁用勾选框）。**多问题×多平台（`M × N`）区分（F-04）**：当本次包含多个问题（`keywordIds.length > 1`）时，标签显示为「平台名 · 问题简写（前 8 字，悬浮 title 展示完整问题）」或按问题分组渲染，避免同名平台无法区分归属。
    - 主体渲染 **`GeoVariantReviewPane`**（同时被工作台 `GeoVariantEditor` 复用）：
      - `SegmentedControl` 切换「先看看效果（`AiMarkdown`）/ 我要改文字（标题、正文、话题标签）」。
      - 内容安全未通过（`complianceState !== 'PASS'`）时，顶部高亮 `InlineCallout(tone="error")` 说明需修改并通过安全检查后才能发布；点击「保存修改并重检」调 `geoApi.updateVariant`（带 `expectedUpdatedAt`）。
      - **可视化配图区（F-04 闭环）**：复用 `FileUploader(previewInModal)` + 门店素材库选图按钮（复用 `AssetLibraryPicker` 选取非 `BLOCKED` 图片；因 `AssetView` 仅带 `id` 而 `mediaFileIds` 强制 `FileIdSchema`，选图后沿用 `GeoAnchorMedia.tsx` 同款 `fetch(/api/v1/merchant/assets/${asset.id}/preview)` 读取 Blob 再经 `useFileUpload` 上传取得合规 `fileId` 并写入 `mediaFileIds`）+ 小红书/抖音图文专属「重新生成配图卡」（`geoApi.regenerateInfoCards`）。
      - **单平台发布方式**：按平台选「存平台草稿箱 / 直接发布 / 复制去发」；微信公众号切为「仅存草稿箱 / 正式群发（每日 1 次，需管理员扫码）」并附醒目提醒；当公众号处于 `DISPATCHING / NEED_HUMAN` 且有 `desktopExecutionId` 时，原位渲染 `GeoPublicationCode`。
      - **链接回填**：当 `publishStatus ∈ {'PUBLISHED', 'APPROVED', 'DRAFT_SAVED', 'NEED_HUMAN'}` 或 `MANUAL_PACK` 且安全通过时，原位保留「回填文章链接」输入框 + 提交按钮（`geoApi.submitBacklink`）。
    - **弹窗页脚（权限与套餐隔离，F-02）**：
      - **体验版（`trial === true`）**：后端 `batchDispatch` 对 `allowAutoPublish=false` 直接抛 403，因此不展示批量发布/存草稿按钮，仅展示「保存修改」「复制去发」「核准图文包（调既有 `geoApi.publish`）」及升级提示条（跳 `/settings/billing`）。
      - **付费版且具备 `content.publish`**：预约时间选择器（`马上全部发出` / `2 小时后再发（防限流）` / `明天上午 10 点发`）+ 次按钮「全部先存草稿」+ 主按钮「一键全部发布（{checkedCount} 篇）」，统一调用 `geoApi.batchDispatch`（自动生成 `idempotencyKey`；预约提交时不对 `MANUAL_PACK` / `MANUAL_COPY_PACK` 条目传 `scheduleAt`，防止后端 400 拦截；按 `{ dispatched, scheduled, queuedOffline, failed }` 四数组汇总反馈）。
      - **付费版仅具备 `content.generate`**：仅展示「保存修改」与「全部先存草稿」（全部以 `AUTO_DRAFT` / `WECHAT_DRAFT_ONLY` 走 `batchDispatch`，不暴露正式发布/群发按钮）。

#### 2.2.5 Tab 4「地图信息与周边同行」（FR-09, FR-C01）

- **涉及文件**：`GeoPoiPanel.tsx`、`GrowthGeoPage.tsx`。
- **上半区（4 大平台 2×2 卡片）**：
  - 页头含标题「4 大平台门店信息核对」、副说明与「重新核对一次」按钮（`geoApi.runPoiAudits(storeId)`）。
  - 2×2 响应式网格（`grid-cols-1 md:grid-cols-2`）呈现高德地图、百度地图、大众点评、抖音门店 4 张独立卡片（`Surface`）：
    - 头部：平台名称 + 状态徽章（`已一致` 绿 / `信息写错了` 橙 / `还没收录` 橙 / `未核对` 灰）。
    - 差异区：逐字段展示红绿对照（`本店标准：xxx` vs `平台上写的是：xxx`），无差异时展示简短绿字确认。
    - 底部动作：「复制修改内容」（复制 `displayPoiCopy(fixCopyPack)`）+ 非一致态显示「我已经改好了」（调 `geoApi.resolvePoiAudit`，成功后刷新 `audits`，同步更新 Tab 4 角标与顶部行动指引条）。
- **下半区（周边同行痛点雷达）**：
  - 标题「看看周边 {km} 公里同行，顾客都在吐槽什么」+ 门店信息健康分徽章（去除 `POI` 字样，改称「地图信息健康分」）。
  - 3 列卡片展示周边同行名称、距离/评分、顾客吐槽痛点与「咱们主打」卖点；「按这个卖点拍条短视频 →」调用 `navigate('/workbench', { state: { prefillPrompt: `帮我拍一条门店短视频：周边同行「${comp.name}」被顾客吐槽「${weakness}」，我们主打「${counterAngle}」，请先给我出分镜脚本。` } })`（复用 954 既有 `location.state.prefillPrompt`，彻底告别裸跳）。

#### 2.2.6 工作台 5 张 GEO A2UI 卡片统一（FR-10, BR-06）

- **涉及文件**：`packages/ui/src/ai/geo-diagnosis-card.tsx`、`geo-realtime-probe-card.tsx`、`geo-anchor-sync-card.tsx`、`geo-publish-approval-card.tsx`、`geo-multi-syndicate-card.tsx`、`a2ui-business-cards.tsx`、`geo-cards.test.tsx`。
- **改造明细（严格遵守 5 类 `LiquidActionKind`，零 `fetch`、零 `Drawer`）**：
  1. `GeoDiagnosisCard`：去黑话（「AI 搜店体检报告」「品牌 AI 提及率」「还没推荐我的问题」）；每行未推荐问题同时提供「看 AI 原话」（`INSPECT_NAV: geo_probe_evidence`）与「写文章抢推荐」（`AGENT_CONTINUE`）；页脚新增「打开 AI 搜店主页看全部」（`INSPECT_NAV: { routePath: '/geo' }`）。
  2. `GeoRealtimeProbeCard`：标题/按钮/标签去黑话（「AI 搜店实查」「提到了我 / 没提我 / 没查到」「加入重点监测并写文章」「改用云端快速抽查」「查看原始截图」）；保留三引擎键盘可访问 `tablist` 与 `readonlyMode` 门禁。
  3. `GeoAnchorSyncCard`：标题/摘要/按钮去黑话（「官方门店名片同步确认」「先看看名片」「暂不更新」「确认公开同步」）；审批后保持单行收敛态。
  4. `GeoPublishApprovalCard`：在 `a2ui-business-cards.tsx` 为其增补 `'INSPECT_NAV'`，页脚左侧新增「打开看全文和配图」（`INSPECT_NAV: { modalKind: 'geo_variant_editor', refId: contentId }`）直连工作台统一审稿窗；**同步消费 `GeoVariantUpdates` Context（F-03）**（与 `GeoMultiSyndicateCard` 对齐，并在 Context 类型中补齐 `bodyMarkdown`），当 `edits[contentId]?.updatedAt >= expectedUpdatedAt` 时即时同步卡片内的 `title`、`bodyMarkdown`/`summaryPreview`、`compliancePassed`（`edit.complianceState === 'PASS'`）与 `expectedUpdatedAt`，彻底消除从审稿窗保存返回后卡片状态陈旧或点击确认发布触发乐观锁 409 的问题；统一去黑话（「进店暗号」「内容安全已通过 / 需修改」）。
  5. `GeoMultiSyndicateCard`：标题与文案彻底去除「一稿多态」「反导流」「槽位」等术语，改为「多平台发文章确认」「按同行经验推荐」「防限流保护」「查看并修改」；保留错峰排期、全部先存草稿、单渠道切换与收敛态。
- **工作台挂载点（`WorkbenchPage.tsx`）**：
  - `geo_variant_editor` 弹窗继续由 `GeoVariantEditor` 承载，但内部直接复用 `GeoVariantReviewPane`，并把保存后的 `GeoSyndicateItemDto` 同步回 `GeoVariantUpdates` Context，实现工作台卡片内实时更新合规与标题状态。

---

### 2.3 供评审的代码设计（for review check）

> 以下片段均为**设计示意（未写入源码、未执行测试）**，聚焦本次最关键的 4 个正确性决策点：行动指引优先级纯函数、多平台无覆盖流式状态机、名片同窗两步公开逻辑与 A2UI 卡片白名单扩展。

#### 2.3.1 行动指引优先级与迎新态判定（拟新增于 `apps/web-merchant/src/pages/growth/geo-page-helpers.ts`）

```ts
// [拟新增] 纯函数：单一真源决定 0 数据迎新态与顶部「建议先做」优先级（BR-02）
export type GeoTabKey = 'keywords' | 'anchors' | 'syndicate' | 'poi';

export interface GeoActionGuideItem {
  readonly tone: 'info' | 'success';
  readonly message: string;
  readonly primaryLabel: string;
  readonly targetTab: GeoTabKey;
  readonly secondaryLabel?: string;
  readonly secondaryTab?: GeoTabKey;
}

export function isFirstTimeEmpty(input: {
  readonly termsCount: number;
  readonly anchorsCount: number;
  readonly itemsCount: number;
}): boolean {
  return input.termsCount === 0 && input.anchorsCount === 0 && input.itemsCount === 0;
}

export function computeActionGuide(input: {
  readonly anchor?: GeoAnchorPageItemDto;
  readonly mismatchPoiCount: number;
  readonly unmentionedKeywordCount: number;
}): GeoActionGuideItem {
  const anchorNotReady =
    !input.anchor ||
    !input.anchor.factsComplete ||
    (input.anchor.indexState !== 'INDEXABLE' && !input.anchor.adminForceOffline);

  if (anchorNotReady) {
    return {
      tone: 'info',
      message: !input.anchor?.factsComplete
        ? '你的官方门店名片还缺必填资料，补齐并公开后 AI 才能读到门店信息。'
        : '官方门店名片尚未公开上线，公开后顾客在 AI 搜店时才能看到你的名片。',
      primaryLabel: '去完善并公开名片',
      targetTab: 'anchors',
      ...(input.mismatchPoiCount > 0
        ? { secondaryLabel: `还有 ${input.mismatchPoiCount} 个地图信息待核对`, secondaryTab: 'poi' as const }
        : {}),
    };
  }
  if (input.mismatchPoiCount > 0) {
    return {
      tone: 'info',
      message: `有 ${input.mismatchPoiCount} 个地图平台的门店信息与本店不一致，改齐后能减少 AI 抓错地址电话。`,
      primaryLabel: '去核对地图信息',
      targetTab: 'poi',
      ...(input.unmentionedKeywordCount > 0
        ? { secondaryLabel: `有 ${input.unmentionedKeywordCount} 个问题没推荐我`, secondaryTab: 'keywords' as const }
        : {}),
    };
  }
  if (input.unmentionedKeywordCount > 0) {
    return {
      tone: 'info',
      message: `当前有 ${input.unmentionedKeywordCount} 个顾客常问问题 AI 还没推荐你，写几篇文章发到高引用平台抢推荐。`,
      primaryLabel: '去看未推荐问题',
      targetTab: 'keywords',
    };
  }
  return {
    tone: 'success',
    message: '门店名片、地图信息与重点问题状态良好，建议保持定期发文与每周复查。',
    primaryLabel: '去写新文章保持曝光',
    targetTab: 'syndicate',
  };
}
```

#### 2.3.2 多平台无覆盖流式生成与批量派发 Hook（拟新增 `apps/web-merchant/src/pages/growth/useGeoContentStudio.ts`）

```ts
// [拟新增] 核心不变量：
// 1. 每个 (keywordId, channel) 独占槽位，流式生成永不覆盖其他平台；
// 2. 生成失败或 complianceState !== 'PASS' 的槽位强制 checked = false，禁止勾选批量派发；
// 3. 批量派发严格按 @lingshu/shared BatchDispatchGeoSyndicateBody (scheduleAt / idempotencyKey) 提交，
//    预约时自动剥离 MANUAL_PACK / MANUAL_COPY_PACK 的 scheduleAt 防止后端 400，TRIAL 禁止调用 batchDispatch。
export type SchedulePreset = 'NOW' | 'DELAY_2H' | 'TOMORROW_10AM';

export function resolveScheduleAtIso(preset: SchedulePreset, now = new Date()): string | undefined {
  if (preset === 'NOW') return undefined;
  if (preset === 'DELAY_2H') return new Date(now.getTime() + 2 * 3600_000).toISOString();
  const next = new Date(now);
  next.setDate(next.getDate() + 1);
  next.setHours(10, 0, 0, 0);
  return next.toISOString();
}

export function buildBatchDispatchItems(
  slots: readonly GeoStudioVariantState[],
  options: { readonly draftOnly: boolean; readonly scheduleAt?: string },
): BatchDispatchGeoSyndicateBody['items'] {
  return slots
    .filter((s) => s.checked && s.status === 'ready' && s.item?.complianceState === 'PASS')
    .map((s) => {
      const mode: GeoSyndicatePublishMode = options.draftOnly
        ? (s.channel === 'WECHAT_MP' ? 'WECHAT_DRAFT_ONLY' : s.channel === 'MANUAL_PACK' ? 'MANUAL_COPY_PACK' : 'AUTO_DRAFT')
        : s.publishMode;
      const isManual = s.channel === 'MANUAL_PACK' || mode === 'MANUAL_COPY_PACK';
      return {
        contentId: s.item!.id,
        publishMode: mode,
        // 后端对人工图文包传 scheduleAt 会直接抛 400，预约模式下自动剥离
        ...(!isManual && options.scheduleAt ? { scheduleAt: options.scheduleAt } : {}),
      };
    });
}

export function applyStreamEventToSlots(
  prev: Record<string, GeoStudioVariantState>,
  event: SyndicateGenerateStreamEvent,
): Record<string, GeoStudioVariantState> {
  if (event.type === 'channel_started') {
    const key = `${event.keywordId}:${event.channel}`;
    const cur = prev[key];
    return cur ? { ...prev, [key]: { ...cur, status: 'streaming' } } : prev;
  }
  if (event.type === 'delta') {
    const key = `${event.keywordId}:${event.channel}`;
    const cur = prev[key];
    if (!cur) return prev;
    return {
      ...prev,
      [key]: {
        ...cur,
        status: 'streaming',
        streamTitle: event.title ?? cur.streamTitle,
        streamBody: event.bodyMarkdown ?? cur.streamBody,
      },
    };
  }
  if (event.type === 'item') {
    const key = `${event.item.keywordId}:${event.item.channel}`;
    const passed = event.item.complianceState === 'PASS';
    const defaultMode: GeoSyndicatePublishMode =
      event.item.channel === 'WECHAT_MP'
        ? 'WECHAT_DRAFT_ONLY'
        : (event.item.publishMode as GeoSyndicatePublishMode);
    return {
      ...prev,
      [key]: {
        key,
        keywordId: event.item.keywordId,
        channel: event.item.channel as GeoSyndicateChannel,
        status: 'ready',
        streamTitle: event.item.title,
        streamBody: event.item.bodyMarkdown,
        item: event.item,
        checked: passed,
        publishMode: defaultMode,
      },
    };
  }
  if (event.type === 'failed') {
    const key = `${event.keywordId}:${event.channel}`;
    const cur = prev[key];
    if (!cur) return prev;
    return {
      ...prev,
      [key]: {
        ...cur,
        status: 'failed',
        checked: false,
        failReason: readableSyndicateFailReason(event.reason),
      },
    };
  }
  return prev;
}
```

#### 2.3.3 名片编辑弹窗同窗两步公开（拟修改 `apps/web-merchant/src/pages/growth/GeoAnchor.tsx`）

```ts
// [拟修改] 保存草稿后直接用后端返回的最新 savedPage.snapshotVersion 同窗切至差异确认态，避免旧版本号 409 冲突
async function handleSaveDraft(goConfirmPublish: boolean) {
  setBusy(true);
  try {
    validateAnchorImageUrls(draft);
    const { data: saved } = await geoApi.upsertAnchorPage(
      anchorPayload({ ...page, tenantSlug: slug, storeSlug: branch || null }, draft, template),
    );
    setPendingPublishPage(saved); // 保存最新 snapshotVersion 与 complianceState
    await reload();
    if (!goConfirmPublish) {
      toast.success('草稿已保存');
      closeModal();
      return;
    }
    const reason = publishBlockReason(saved);
    if (reason) {
      setInlineError(`草稿已保存，但暂不能公开：${reason}`);
      return; // 留在编辑态便于立即修正
    }
    setInlineError('');
    setModalStep('confirm-publish'); // 同窗切换，不关闭弹窗
  } catch (e) {
    toast.error(e instanceof Error ? e.message : '保存失败，请重试');
  } finally {
    setBusy(false);
  }
}
```

#### 2.3.4 A2UI 卡片白名单扩展与 `GeoVariantUpdates` 状态同步（拟修改 `packages/ui/src/ai/a2ui-business-cards.tsx`、`geo-multi-syndicate-card.tsx`、`geo-publish-approval-card.tsx`）

```diff
   // 26. geo_publish_approval_card：GEO 寄生分发与公众号一键群发审批卡（934）
   registerA2UIBusinessCard('geo_publish_approval_card', {
-    allowedActionKinds: ['LOCAL_UI', 'HITL_DECISION', 'DIRECT_API', 'AGENT_CONTINUE'],
+    allowedActionKinds: ['LOCAL_UI', 'INSPECT_NAV', 'HITL_DECISION', 'DIRECT_API', 'AGENT_CONTINUE'],
```

```ts
// [拟修改] 1. geo-multi-syndicate-card.tsx：GeoVariantUpdates 补齐 bodyMarkdown 字段
export const GeoVariantUpdates = createContext<Readonly<Record<string, Pick<
  import('@lingshu/shared').GeoSyndicateItemDto,
  'title' | 'summary' | 'bodyMarkdown' | 'complianceState' | 'updatedAt'
>>>>({});

// [拟修改] 2. geo-publish-approval-card.tsx：消费 GeoVariantUpdates，保存后即时刷新卡片与 expectedUpdatedAt（F-03）
const edits = useContext(GeoVariantUpdates);
const edit = edits[contentId];
const hasNewerEdit = Boolean(edit?.updatedAt && (!expectedUpdatedAt || edit.updatedAt >= expectedUpdatedAt));
const effectiveTitle = hasNewerEdit ? edit!.title : title;
const effectiveBody = hasNewerEdit ? (edit!.bodyMarkdown ?? edit!.summary) : (bodyMarkdown ?? summaryPreview);
const effectiveCompliancePassed = hasNewerEdit ? edit!.complianceState === 'PASS' : compliancePassed;
const effectiveExpectedUpdatedAt = hasNewerEdit ? edit!.updatedAt : expectedUpdatedAt;
```

**需在 Review 时重点核查的问题**：
1. `handleSaveDraft(true)` 在 `upsertAnchorPage` 成功后同时 `await reload()`，需确保 `GeoAnchor` 不因父组件 `key={p.id + p.snapshotVersion}` 卸载导致弹窗意外关闭！→ **已前置防范**：`GrowthGeoPage.tsx` 中 `<GeoAnchor key={p.id} ... />` 改为仅按 `p.id` 作为 key（移除 `+ p.snapshotVersion`），草稿同步改由 `openEdit()` 与 `pendingPublishPage` 显式管理，彻底杜绝保存草稿后弹窗闪烁关闭的隐蔽 Bug！
2. `batchDispatch` 批量派发分流与四数组回执（F-02）：体验版（`trial === true`）完全不调用 `batchDispatch`（改用「保存修改 / 复制去发 / `geoApi.publish` 核准图文包」），付费版无 `content.publish` 权限仅走草稿模式；预约提交时 `buildBatchDispatchItems` 自动不对 `MANUAL_PACK` / `MANUAL_COPY_PACK` 传 `scheduleAt`，返回体完整处理 `{ dispatched, scheduled, queuedOffline, failed }`。
3. 素材库选图转 `FileId`（F-04）：已核实 `AssetView` 仅带 `id` 无 `fileId`，`GeoVariantReviewPane` 选图后沿用 `GeoAnchorMedia.tsx` 同款 `fetch(/preview) → useFileUpload` 转存拿到合规 `FileId` 再写入 `mediaFileIds`。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| `GeoAnchor` 原实现使用 `key={p.id + p.snapshotVersion}`，一步公开时先 `upsertAnchorPage` 会递增 `snapshotVersion`，若不改 key 会导致弹窗在切确认态前被 React 卸载 | 用户点「保存并核对公开」后弹窗突然消失，无法完成一步公开 | `GrowthGeoPage.tsx` 改为 `key={p.id}`，弹窗内持有 `pendingPublishPage` 快照 | `GeoAnchor.test.tsx` 覆盖「保存 → 同窗差异确认 → 发布」完整链路 |
| `geo-api.ts` 既有 `batchDispatch` 入参字段（`scheduledAtIso`/`slotId`）、返回体（`dispatched/rejected`）与后端真实契约（`scheduleAt`/`targetSlotId`、`{ dispatched, scheduled, queuedOffline, failed }`）不一致，且 `TRIAL` 403 与 `MANUAL_PACK` 预约 400 需前置分流 | 预约发布被 400 拒绝、体验版报 403、预约成功与失败反馈漏报 | 复用 `BatchDispatchGeoSyndicateBody` 并修正四数组返回体；`TRIAL` 审稿窗不走 `batchDispatch`；预约时自动剥离 `MANUAL_PACK` 的 `scheduleAt` | 本地真机 PG+Redis 集成测试 + 前端单测校验实际请求体与四类回执汇总 |
| 推荐平台接口误用 `GET /geo/industry-playbooks`（实际返回全行业目录数组） | 同行高引用平台自动高亮与默认勾选（FR-07/AC-05）真机失效 | 新增 `geoApi.getTenantPlaybook()` 复用既有 `GET /api/v1/merchant/tenant/profile`（`playbook.recommendedChannels`），并修正目录数组返回类型 | 前端单测 + 真机接口验证推荐平台自动高亮与勾选 |
| 历史旧测试（`GeoContent.test.tsx`、`GeoKpiStrip.test.tsx`、`GeoAnchor.test.tsx`、`GeoProofModal.test.tsx`、`geo-cards.test.tsx`）断言了旧版黑话文案或旧 3 Tab 结构 | 改版后既有单测报错 | 同步更新既有测试断言至新大白话文案与 4 Tab 行为，并新增迎新态、批量重查、同窗多平台审稿与 `INSPECT_NAV` 单测 | `pnpm --filter @lingshu/web-merchant test` + `pnpm --filter @lingshu/ui test` 全绿 |
| `GeoSearch` / `GeoContent` / `GeoContentStudioModal` 功能较多，单文件容易超过 300 行红线或引入原生 HTML 控件 | 触发工程规范违例或 `pnpm check:constraints` 失败 | 按模块拆分为 `GeoOnboardingCanvas`、`GeoActionGuideBar`、`GeoProbeModal`、`GeoContentStudioModal`、`GeoVariantReviewPane`、`useGeoContentStudio`，每个文件严控 ≤ 300 行 | `pnpm check:constraints`（U1–U8）+ `web-design-guidelines` 离线逐行审计 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| 商家端 Web `/geo?tab=poi` 等历史深链 | **完全兼容**：`?tab=keywords\|anchors\|syndicate\|poi` 均直达对应 Tab（原 `?tab=poi` 落入 `syndicate`，现直达第 4 Tab） | 无 breaking change | 仅前端发版，无需后端配合 |
| 商家端 Web ↔ `apps/api` 既有接口 | **完全兼容**：零新增后端路由、零改表结构；修正 `geo-api.ts` 的 `batchDispatch` 字段名使其与线上后端 Zod 契约一致 | 无 breaking change | 仅前端发版 |
| 对话工作台旧历史消息回放（5 张 GEO A2UI 卡片） | **完全兼容**：不改任何卡片 Props Schema 必填项，仅优化文案、状态语义与增补可选入口按钮；历史消息中的旧 JSON 载荷可无损渲染与收敛 | 无 breaking change | `packages/ui` 与 `apps/web-merchant` 随 monorepo 同发 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1：API 客户端契约对齐与纯函数助手 | §2.1.3, §2.3.1 | 修改 `apps/web-merchant/src/api/geo-api.ts`、`apps/web-merchant/src/pages/growth/geo-page-helpers.ts`、`geo-page-helpers.test.ts` | 无 | `probe` 支持数组、`batchDispatch` 对齐 `BatchDispatchGeoSyndicateBody` 及四数组返回体 `{ dispatched, scheduled, queuedOffline, failed }`、新增 `getTenantPlaybook()`（调 `/tenant/profile`）并修正 `getIndustryPlaybooks` 数组类型、`getChannelMetrics` 支持 `windowDays`、`getDesktopOnlineStatus(storeId?)` 按门店过滤在线设备；`computeActionGuide` / `isFirstTimeEmpty` 单测通过（AC-01, AC-02） |
| T2：主壳层、迎新画布、KPI 与动态行动指引 | §2.2.1 | 修改 `GrowthGeoPage.tsx`、`GeoKpiStrip.tsx`、`GeoDiagnoseButton.tsx`、`GeoKpiStrip.test.tsx`；新增 `GeoOnboardingCanvas.tsx`、`GeoActionGuideBar.tsx` | T1 | 0 数据展示迎新画布，正常态展示全局周期 + 4 格 KPI + 高危 `TopBanner` 分层 + 行动指引条 + 4 纯净 Tab（兼容 `?tab=poi`）+ 「让总管家帮我办」带参跳 `/workbench`（AC-01, AC-02, AC-06） |
| T3：Tab 1 搜索词筛选、批量重查、语义胶囊与防误触淘汰 | §2.2.2 | 修改 `GeoSearch.tsx`、`GeoProofModal.tsx`、`GeoProofModal.test.tsx`；新增 `GeoProbeModal.tsx` | T1, T2 | 未推荐置顶、筛选/搜索、勾选批量条（批量写文章单次 ≤ 10 词防呆）、三引擎语义胶囊、AI 原话弹窗直达写文章、淘汰 `⋯` 二次确认、探测弹窗按当前门店展示电脑助手在线态（AC-03） |
| T4：Tab 2 官方名片双栏实时预览与同窗一步公开 | §2.2.3, §2.3.3 | 修改 `GeoAnchor.tsx`、`GeoAnchorModal.tsx`、`GeoAnchorPreview.tsx`、`GeoAnchor.test.tsx` | T2 | 左 60% 手机/电脑实时预览 + 右 40% 状态完善度与待同步提示；URL 折叠至「更多设置」；`key={p.id}` 防卸载，同窗完成保存→差异核对→公开；严格区分 `generate`/`publish` 权限（AC-04） |
| T5：Tab 3 精简汇总条与统一多平台创作审稿弹窗（含工作台复用） | §2.2.4, §2.3.2 | 修改 `GeoContent.tsx`、`GeoChannelMetrics.tsx`、`GeoPublicationCode.tsx`、`GeoContent.test.tsx`、`apps/web-merchant/src/pages/workbench/GeoVariantEditor.tsx`；新增 `GeoContentStudioModal.tsx`、`GeoVariantReviewPane.tsx`、`useGeoContentStudio.ts`；删除旧 `GeoContentReviewModal.tsx`、`useGeoContentReview.ts` | T1, T2 | 1 行汇总条 + 明细弹窗；接通 `getTenantPlaybook`（`/tenant/profile`）与 `batchDispatch`（四数组汇总反馈 + 预约自动剥离 `MANUAL_PACK` 的 `scheduleAt`）；TRIAL 单平台限制且审稿窗不走 `batchDispatch`；`M×N ≤ 20` 前置限流与多问题审稿标签区分；防限流自动隐藏暗号；素材库选图经 `preview → useFileUpload` 转 `FileId` 并补单测；多平台流式无覆盖切页审阅、配图/重绘、合规重检、公众号扫码恢复与回填链接；工作台 `GeoVariantEditor` 共享同一审稿面板（AC-05） |
| T6：Tab 4 独立「地图信息与周边同行」与带参拍视频 | §2.2.5 | 修改 `GeoPoiPanel.tsx`（并接入 `GrowthGeoPage.tsx` Tab 4） | T1, T2 | 4 平台 2×2 红绿差异卡片、复制修改内容、标记已改好联动刷新角标与行动指引条；同行痛点点击携 `prefillPrompt` 跳转 `/workbench`（AC-02, AC-06） |
| T7：工作台 5 张 GEO A2UI 卡片大白话与动作统一 | §2.2.6, §2.3.4 | 修改 `packages/ui/src/ai/geo-diagnosis-card.tsx`、`geo-realtime-probe-card.tsx`、`geo-anchor-sync-card.tsx`、`geo-publish-approval-card.tsx`、`geo-multi-syndicate-card.tsx`、`a2ui-business-cards.tsx`、`geo-cards.test.tsx` | T5 | 5 张卡片文案与语义与主页 100% 一致；`geo_diagnosis_card` 行内双操作+主页入口；`geo_publish_approval_card` 增补 `INSPECT_NAV` 直连审稿窗并消费 `GeoVariantUpdates` Context（含 `bodyMarkdown`）即时同步标题/正文/合规态/`expectedUpdatedAt`；审批收敛态与 `readonlyMode` 正常（AC-07） |
| T8：双 UI 门禁、离线 `web-design-guidelines` 审计与全链路回归 | NFR-01~03 | 测试补齐与审计修复 | T1–T7 | `pnpm check:constraints`（U1–U8）全绿；离线逐行执行 `.agents/skills/web-design-guidelines/references/command.md` 审计 P0/P1 清零；前端/UI 单测 + 真机接口回归 + 多角色/只读/窄窗浏览器走查通过（AC-08） |
