# 桌面执行端智能调度底座与公域内容情报回采闭环 技术方案

> Feature：925 | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（已评审修订版） | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@5666346` | 状态：已按评审意见修订（待复评）

[返回需求简报](../BRIEF.md) | [查看产品需求规格（PRD）](../spec/PRD.md) | [查看供评审代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

本方案严格对齐 [spec/PRD.md](../spec/PRD.md) 的全部功能需求（FR-01 ~ FR-12）、UI 规范（UI-01 ~ UI-05）、业务规则（BR-01 ~ BR-07）、非功能约束（NFR-01 ~ NFR-03）与验收标准（AC-01 ~ AC-08）：

- **核心闭环**：实时在线感知与隐形自动选槽（FR-01, FR-06, AC-01）→ 桌面端“网络 JSON 拦截为主 + DOM 兜底”抗脆只读采集（FR-02, FR-12, AC-02）→ 消除 `open_web` 开发缺省 mock（FR-03, AC-03）→ 对话流站内搜爆款 / 单条深挖 / 即兴 AI 搜店实测与平滑降级（FR-04, FR-05, FR-07, AC-04 ~ AC-06）→ 931 对标巡检与四大平台真实效果回采入库（FR-08, FR-11, AC-07）→ 3 张业务 A2UI 卡片直连 931/934/946 与 `/viral` 方案 A 轻入口（FR-09, FR-10, AC-08）。
- **明确不做**：不新增任何数据库表或物理外键；不涉足 924 评论区线索自动入池；不对微信视频号开放站内公域搜爆款与对标巡检；不做任何写操作（点赞/评论/关注/私信）；不在 `/viral` 重造第二套搜索表单。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 最小必要复杂度与零 DDL 演进**：复用现有 `desktop_devices` / `desktop_slots` / `desktop_executions` 与 931 `viral_*` 表结构，**零新增数据库表、零迁移 SQL**；即兴 AI 搜店套餐频控与风控槽位冷却全部采用既有 Redis 规范键空间（`ls:{tenantId}:desktop:*`）。
2. **单一事实来源（SSOT）与代码复用**：
   - 将隐形自动选槽抽象为单一领域服务 `DesktopSlotSelector`（`packages/core-domains/src/agent-ops/`），供 `open_desktop`、`sys_overview`（`desktop_list_slots`）与 931 `viral` 派发适配器共同调用，杜绝多处重复选槽与门店隔离口径漂移。
   - 桌面端采集通用能力（网络 JSON 拦截器、拟人节流、风控/登录墙识别、单槽位只读频控）下沉至 `apps/desktop-agent/src/drivers/intel-capture-kit.ts`，供新增 `content.search` / `content.inspect` 与重构后的 `viral.benchmark_sweep` / `viral.metrics_collect` 复用。
3. **数据诚信与安全防风控底线**：
   - 彻底移除运行时 `open_web` 缺省 mock 假数据适配器；未配置真实搜索源时诚实提示（COPY-05）。
   - 桌面采集严格只读低频，登录墙/滑块转 `NEED_HUMAN`，强风控立即熔断停手并写入槽位冷却（COPY-04）；缺失互动指标严格保留 `null`（界面显示 `—` 而非 `0`）。
4. **UI 规范与 A2UI 五类动作防漂移**：
   - 遵循 `.agents/skills/lingshu-ui-ux/SKILL.md`、`.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md` 与 `docs/design/lingshu-design-v4.html`（零紫色、三层 Token、业务层零原生表单控件、工作台零 `Drawer`）。
   - 3 张新增业务卡全部注册于 `lingshu.business` 轨道，包裹 `LiquidSurfaceFrame`，全部交互 100% 收口在既有 5 类 `LiquidActionKind`（`LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE`），**零新增动作类、零新增 `DIRECT_API` 键**，并登记管理端画廊 `registry.ts`。任务分解强制纳入 `pnpm check:constraints`（U1–U5、U7–U8）与 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph MerchantUI["apps/web-merchant & packages/ui"]
        WB["工作台对话流<br/>DesktopExecutionCard(完成单行折叠)<br/>3张新业务卡(lingshu.business)"]
        VC["/viral 追爆中心<br/>顶栏「让总管家搜全网爆款」(方案A)<br/>ROI 缺数展示「—」/下架提示"]
    end

    subgraph AgentWorker["apps/agent-worker"]
        SO["sys_overview<br/>desktop_list_slots(聚合Redis在线+忙碌)"]
        OD["open_desktop 能力包<br/>desktop_content_search / inspect / geo_probe"]
        OW["open_web 能力包<br/>移除 dev 缺省 mock 兜底"]
    end

    subgraph CoreDomains["packages/core-domains & packages/shared"]
        SS["DesktopSlotSelector (新增SSOT)<br/>平台+门店隔离+Redis在线+健康+空闲+冷却"]
        VA["viral/adapters.ts<br/>对齐入参 + 复用选槽"]
        SC["shared/a2ui-catalog.ts<br/>3张业务卡 Schema + 3个新动作码"]
    end

    subgraph ApiAndJobs["apps/api & apps/job-worker"]
        WSS["desktop-wss-handlers.ts<br/>hands.result 终态分发:<br/>折叠执行卡 + 发射业务卡 + 入队 931 结算"]
        JW["VIRAL_DESKTOP_EXEC_SETTLED<br/>按 actionCode 分流:<br/>benchmark_sweep 入雷达 / metrics_collect 入 ROI"]
    end

    subgraph DesktopAgent["apps/desktop-agent"]
        SM["slot-manager.ts<br/>adaptPlaywrightPage 透出 onResponse"]
        KIT["intel-capture-kit.ts (新增)<br/>JSON拦截 + 拟人节流 + 风控熔断"]
        DRV["Drivers<br/>新增: content.search / content.inspect / geo.probe.batch<br/>重构: viral.benchmark_sweep / viral.metrics_collect"]
    end

    WB <-->|SSE + A2UI| AgentWorker
    VC -->|location.state prefillPrompt| WB
    OD --> SS
    SO --> SS
    OD -->|离线降级| OW
    VA --> SS
    OD -->|ASYNC_HANDS| WSS
    WSS <-->|WSS信令| SM
    SM --> DRV
    DRV --> KIT
    WSS -->|931 终态| JW
    WSS -->|card/state_updated + a2ui/surface(SSE: a2ui.surface)| WB
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| **D-01：多引擎即兴 AI 搜店采用单任务聚合驱动 `geo.probe.batch`** | 在桌面端新增组合驱动 `geo.probe.batch`，顺序复用既有 `geoProbeDoubao/DeepSeek/Yuanbao` 执行 1~3 个引擎；服务端仅维护 1 个 `executionId`、1 张 `DesktopExecutionCard` 步骤轨，终态一次渲染单张 `geo_realtime_probe_card` | 备选是在服务端拆 3 个并行/串行 `executionId` 并维护跨执行聚合表，状态机与取消/超时复杂度成倍上升；单任务聚合顺序执行（≤3 引擎）最契合单槽位互斥约束且零新增表 | 已收敛（对齐 PRD FR-07） | [§2.3.3](#233-桌面端抗脆采集底座与驱动层appsdesktop-agent) / [CODE_DESIGN.md](CODE_DESIGN.md#3-多引擎聚合-geo-探针与抗脆采集骨架) |
| **D-02：统一 `DesktopSlotSelector`（含离线选槽模式）与租户共享设备隔离修复** | 将自动选槽抽为 `packages/core-domains` 共享服务，默认选在线槽位并支持 `allowOffline: true` 供 931 定时巡检入 24h 离线队列；修复 `desktop-hands-store.adapter.ts` 中 `effectiveStoreId === null`（租户共享设备）误拒非 owner 的缺陷，严格对齐 BR-01 / BR-06 | 备选是在 `open_desktop` 和 `viral/adapters` 各自手写选槽，极易产生门店隔离、离线队列与冷却策略漂移 | 已收敛（对齐 BR-01, BR-06） | [§2.3.1](#231-实时在线感知与隐形自动选槽引擎packagescore-domains) / [CODE_DESIGN.md](CODE_DESIGN.md#1-隐形自动选槽引擎desktopslotselector) |
| **D-03：异步成果卡由服务端确定性发射 + 同步分支走 `ToolA2uiResultMarker` + 执行卡原地折叠** | `content.search` / `geo.probe.batch` 在 `hands.result` 终态由服务端结构化构造业务卡写入 `agent_events`（事件类型 `'a2ui/surface'`），并将 `desktop_execution` 置为 `collapsedWhenCompleted: true` 单行收敛；`content.inspect` 在 Turn 唤醒后由确定性同步工具 `desktop_present_inspect_card`（返回 `ToolA2uiResultMarker`）结合原文真值发射，确保数字/链接零幻觉；降级/离线/超限同步分支统一走 `ToolA2uiResultMarker`（`__a2uiSurfaces`） | 备选是把采集 JSON 交给 LLM 让其输出 `<a2ui>` 液态卡，存在数字篡改风险且无法走 `lingshu.business` 受信任轨道 | 已收敛（对齐 UI-01 ~ UI-03） | [§2.1.2](#212-数据流设计) / [§2.3.4](#234-wss-终态回流与-931-结算闭环appsapi--appsjob-worker) |
| **D-04：即兴 AI 搜店频控采用 Redis 计数（北京时间自然日），零新增 PG 表** | 按 BR-03 用 Redis 原子计数实现 `TRIAL` 体验期 3 次、`LITE/PRO/ENTERPRISE` 按 `Asia/Shanghai` 自然日 10/30/100 次软上限（`planCode` 缺省兜底 `'TRIAL'`），逾额在选槽/下发最前置拦截，离线/派发异常时回补 1 次 | 备选是新建 PG 配额流水表，对软频控场景属于过度设计；若未来需跨月精确审计配额再下沉 PG | 已收敛（对齐 BR-03） | [§2.1.1](#211-数据结构设计) / [CODE_DESIGN.md](CODE_DESIGN.md#2-open_desktop-工具扩展与频控降级) |
| **D-05：`VIRAL_DESKTOP_EXEC_SETTLED` 轻量透传上下文 + 统一解包 PG `resultJson`** | 935 终态入队仅传轻量元信息（`tenantId / desktopExecutionId / actionCode / storeId / platform / monitorId / publishItemId / windowType`），同时在 `desktop-wss-handlers.ts` 落盘 `resultJson` 时保留解析后的 `data` 字段（`{ ok, output, data }`）；`job-worker` 消费时按 `desktopExecutionId` 读取 `resultJson` 并走统一解包函数分流写 931 雷达或 ROI | 备选是把整包 12 条对标作品 JSON 塞进 BullMQ payload，存在队列体积膨胀与敏感内容滞留 Redis 风险 | 已收敛（对齐 FR-08, FR-11） | [§2.3.4](#234-wss-终态回流与-931-结算闭环appsapi--appsjob-worker) / [CODE_DESIGN.md](CODE_DESIGN.md#4-931-追爆终态分流结算) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

**数据库变更**：**无**（零新建表、零字段迁移、零索引变更）。全部持久化复用现有表：
- `desktop_devices` / `desktop_slots` / `desktop_executions`（935，已有 `uq_desktop_executions_active_slot` 活跃槽位互斥唯一索引与 `result_json` JSONB 列）；
- `viral_monitors` / `viral_radar_items` / `viral_publish_items` / `viral_metrics_snapshots`（931）。

**新增 Redis 键规范**（统一登记于 `packages/shared/src/tenant.ts` 中的 `RedisKeys`）：

| Key 生成方法 | Key 模板 | 值格式 | TTL | 用途 |
|---|---|---|---|---|
| `RedisKeys.desktopSlotCooldown(tenantId, slotId)` | `ls:{tenantId}:desktop:slot_cooldown:{slotId}` | JSON `{ reason, platform, untilIso }` | 900s（15 分钟） | 平台强风控熔断冷却窗，自动选槽跳过冷却槽位（BR-05） |
| `RedisKeys.desktopGeoProbeDailyQuota(tenantId, ymd)` | `ls:{tenantId}:desktop:geo_probe_quota:{YYYY-MM-DD}` | 整数计数字符串 | 48h | `LITE`(10) / `PRO`(30) / `ENTERPRISE`(100) 即兴 AI 搜店日频控（BR-03，按 `Asia/Shanghai` 自然日切分） |
| `RedisKeys.desktopGeoProbeTrialQuota(tenantId)` | `ls:{tenantId}:desktop:geo_probe_trial_quota` | 整数计数字符串 | 90d | `TRIAL` 体验期 3 次即兴 AI 搜店总上限（BR-03） |

> 既有复用 Key：`RedisKeys.desktopOnline(tenantId, deviceId)`（设备在线路由态，继续作为在线态唯一真源）。

#### 2.1.2 数据流设计

**主链路 1：对话流搜爆款（在线桌面真采 vs 离线平滑降级）**

```mermaid
sequenceDiagram
    autonumber
    actor User as 商家
    participant WB as 工作台前端
    participant AW as agent-worker (open_desktop)
    participant SS as DesktopSlotSelector
    participant OW as open_web (真实博查)
    participant API as api (WSS Gateway)
    participant DA as desktop-agent

    User->>WB: 「搜最近抖音同城洗牙爆款」
    WB->>AW: SSE /turns
    AW->>SS: selectSlot(ctx, { purpose: 'content_search', preferredPlatform })
    alt 命中在线健康空闲槽位
        SS-->>AW: matched(slot, device, otherOnlinePlatforms)
        AW->>API: handsGateway.sendDispatch(content.search)
        API->>DA: hands.dispatch
        AW-->>WB: 发射 DesktopExecutionCard(RUNNING, COPY-02)
        DA->>API: hands.progress (步骤轨中文进度 / NEED_HUMAN)
        API-->>WB: SSE card/state_updated
        DA->>API: hands.result (Top 8~10 真实作品 JSON)
        API-->>WB: SSE card/state_updated(COMPLETED, collapsedWhenCompleted=true)<br/>+ a2ui.surface(public_content_intel_card)
        API->>AW: signalTurn 唤醒总结
        AW-->>WB: 精炼口语总结（不重复贴长表）
    else 无可用在线槽位（未绑端/离线/缺平台）
        SS-->>AW: unmatched(gapReason)
        alt 已配置真实 open_web (BOCHA_API_KEY)
            AW->>OW: 逾额预检 + 调真实博查检索（计 tool.web_search.bocha）
            OW-->>AW: 真实公开网页结果
            AW-->>WB: 发射降级态 public_content_intel_card(degraded=true, COPY-01 + 去绑定)
        else 未配置 open_web
            AW-->>WB: 发射诚实兜底态 public_content_intel_card(degradedReason=COPY-05 + 去绑定)
        end
    end
```

**主链路 2：单条深挖（`desktop_content_inspect`）与即兴 AI 搜店（`desktop_geo_probe`）**
- **单条深挖**：`desktop_content_inspect` 解析链接识别平台（`douyin` / `xiaohongshu` / `zhihu`，不支持视频号或未知域名直接友好提示）→ `DesktopSlotSelector` 自动选槽 → 离线直接返回可读中文提示与「去绑定桌面端」按钮（不入 24h 队列）→ 在线派发 `content.inspect` → 桌面端返回完整正文、作者、互动明细与 Top 10 高赞评论 → 终态折叠 `DesktopExecutionCard` 并唤醒 Agent（唤醒 `output` 与 `open_desktop` `usageGuide` 强约束：提炼完钩子/结构/痛点后**必须**调用 `desktop_present_inspect_card` 渲染卡片，禁止在正文中手写长表）→ `desktop_present_inspect_card` 在服务端回查 `desktop_executions.resultJson` 真值，将真值统计 + 原文 + LLM 提炼结构合成为 `content_inspect_card` 通过 `ToolA2uiResultMarker`（`__a2uiSurfaces`）受信任通道发射，杜绝篡改互动数字与链接（若仅返回作品已删除/私密则直接发射不可用态提示卡）。
- **即兴 AI 搜店实测**：`desktop_geo_probe` 最前置执行套餐频控预检（BR-03，`planCode` 取 `ctx.entitlements?.planCode ?? 'TRIAL'`，日频控按 `Asia/Shanghai` 自然日切分，Redis `INCR` 原子预占，失败/离线早退时 `DECR` 回补）→ `DesktopSlotSelector` 优先匹配当前门店在线 `generic` 槽位，无则兜底同门店任意在线健康槽位 → 无在线桌面端或超限时回补频控并通过 `ToolA2uiResultMarker`（`__a2uiSurfaces`）直接发射离线引导态/超限态 `geo_realtime_probe_card`（COPY-06 +「去绑定桌面端」+「改用云端快检」，不入 24h 队列）→ 在线派发单次聚合任务 `geo.probe.batch`（1~3 引擎顺序执行，单引擎独立 45s 超时并在引擎切换前重置至 `about:blank`）→ 终态折叠 `DesktopExecutionCard` 并直接由服务端调用 `packages/core-domains/src/geo/domain/geo-realtime-match.ts` 纯函数计算提及与竞品，确定性构造单张 `geo_realtime_probe_card` 写入 `agent_events`（事件类型 `'a2ui/surface'`）推送至前端。

**主链路 3：931 对标巡检与四大平台效果回采**
- 派发：`packages/core-domains/src/viral/adapters.ts` 复用 `DesktopSlotSelector`（`dispatchBenchmarkSweep` 传入 `allowOffline: true` 选槽，并在 `sendDispatch` 参数中显式补传 `allowOfflineQueue: true`，离线正常落库 24h 有界队列，单设备上限 20 条）；统一传参字段（`targetValue` 与 `publishedUrl` + `platformWorkId`）。
- 消费：`desktop-wss-handlers.ts` 在 `hands.result` 落盘 `resultJson` 时保留 `{ ok, output, data: parsedOut }`；命中 `isViralDesktopActionCode(exec.actionCode)` 时，保留原有发布回执入队，并为 `viral.benchmark_sweep` 与 `viral.metrics_collect` 透传 `actionCode`、`storeId`、`platform`、`monitorId`、`windowType` 入队 `VIRAL_DESKTOP_EXEC_SETTLED`；`apps/job-worker` 消费时按 `desktopExecutionId` 读取 `desktop_executions.resultJson`（经统一解包函数提取 `data`），分流写入 931 雷达池（`sourceType: 'RADAR_BENCHMARK'` + `evaluateBenchmarkHighPotential` 评分 + 单次批量 `viralRepository.claimRadarBroadcast` 首次高潜播报）或 `viralRoiService.ingestMetricsSnapshot`（含 `UNAVAILABLE` 停采与强风控写槽位冷却 Key）。

#### 2.1.3 接口设计

**1. 共享契约新增/变更（`packages/shared`）**
- `packages/shared/src/desktop.ts`：新增平台枚举常量 `CONTENT_INTEL_PLATFORMS = ['douyin', 'xiaohongshu', 'zhihu'] as const`、`VIRAL_METRICS_PLATFORMS = ['douyin', 'xiaohongshu', 'zhihu', 'wechat_channels'] as const`、新增桌面动作码常量 `DESKTOP_INTEL_ACTION_CODES = ['content.search', 'content.inspect', 'geo.probe.batch'] as const`。
- `packages/shared/src/agent-durable.ts`：`DesktopExecutionCardPatch` 新增可选字段 `collapsedWhenCompleted?: boolean`、`safetyHint?: string`，供 `card/state_updated` 持久化与前端 SSE 归约器消费。
- `packages/shared/src/a2ui-catalog.ts`：
  - `DesktopExecutionCardPropsSchema.actionCode` 扩展纳入 `'content.search' | 'content.inspect' | 'geo.probe.batch'`，新增可选字段 `collapsedWhenCompleted?: boolean`、`safetyHint?: string`；
  - `A2UI_BUSINESS_COMPONENTS` 与 `A2UI_BUSINESS_COMPONENT_SCHEMAS` 新增 3 张业务卡：
    - `public_content_intel_card`（公域爆款情报卡）
    - `content_inspect_card`（单条爆款深挖卡）
    - `geo_realtime_probe_card`（AI 搜店实测卡）
  - 详细 Zod Schema 见 [CODE_DESIGN.md §5](CODE_DESIGN.md#5-a2ui-三张业务卡与执行卡折叠契约packagesshared)。

**2. 总管家能力包工具变更（`apps/agent-worker`）**

- **能力包级权限调整**：`open_desktop` 能力包 `requiredPermissions` 由 `['workspace.chat', 'desktop.operate']` 降为 **`['workspace.chat']`**，改为由包内各工具独立声明 `requiredPermission`，确保不具备 `desktop.operate` 权限的成员仍可加载该包并触发 `desktop_content_search` 的公开检索降级闭环（BR-03）。

| 工具名 | 所属包 | 工具级权限 | 计费 (`meterKey`) | 模式 | 入参要点 |
|---|---|---|---|---|---|
| `desktop_list_slots`（变更） | `sys_overview` | `desktop.operate` | `null` | `SYNC` | 可选 `platform` / `purpose`；返回聚合 `online / paused / busy / cooldownUntilIso / platformLabel / deviceName / accountLabel`（禁设备指纹） |
| `desktop_content_search`（新增） | `open_desktop` | `workspace.chat`（内部校验 `desktop.operate`，无权时跳过选槽直走降级且 `showBindDesktopCta: false`） | `null`（降级博查时遵循 `tool.web_search.bocha`） | `ASYNC_HANDS` / 降级 `SYNC`（`ToolA2uiResultMarker`） | `keyword`、`platform?`（默认按抖音>小红书>知乎择一在线）、`sortBy?`、`maxItems?`(8~10)、`slotId?`（可选覆盖） |
| `desktop_content_inspect`（新增） | `open_desktop` | `desktop.operate` | `null` | `ASYNC_HANDS` | `url`（过 `isSafeExternalHttpUrl` 与三大平台域名校验）、`slotId?` |
| `desktop_present_inspect_card`（新增） | `open_desktop` | `workspace.chat` | `null` | `SYNC`（`ToolA2uiResultMarker`） | `executionId`、`hookSummary`、`structureSummary`、`commentPainPoints[]`；服务端回查 `desktop_executions.resultJson` 合并真值后发射 `content_inspect_card` |
| `desktop_geo_probe`（新增） | `open_desktop` | `desktop.operate` | `null`（受套餐频控） | `ASYNC_HANDS` / 离线或超限 `SYNC`（`ToolA2uiResultMarker`） | `keyword`、`engines?`（1~3 个，默认 `['DOUBAO', 'DEEPSEEK']`）、`slotId?` |
| `desktop_web_probe` / `desktop_zhihu_article`（变更） | `open_desktop` | `desktop.operate`（同既有） | `null` | `ASYNC_HANDS` | `slotId` 改为可选（缺省时调用 `DesktopSlotSelector` 自动匹配） |

> 权限与只读态（UI 门禁）：扩展 `packages/ui/src/ai/a2ui-renderer.tsx` 的 `A2UIBusinessCardRenderContext` 新增 `canGenerate?: boolean`（与既有 `canDecide`、`readonlyMode` 并列，由工作台宿主按 `hasPermission(role, 'content.generate')` 统一注入，画廊预览与单测亦可在卡片 Props 覆写）。3 张新业务卡依据 `readonlyMode` 与 `canGenerate` 控制「一键追爆」「盯博主」「纳入 GEO 监控」「设自动巡检」按钮显示/禁用，只读态仅保留浏览、折叠、复制与安全外链（复用 `isSafeExternalHttpUrl` + `<a target="_blank" rel="noopener noreferrer">`，严禁 `window.open`）。

### 2.2 配置变更

| 配置项 | 当前用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `WEB_SEARCH_PROVIDER` | `apps/agent-worker/src/worker-app.ts` 传入 `resolveWebSearchProvider` | 变更：**所有运行环境（含 `development`）缺省为 `disabled`**，彻底禁止生产/开发态装配 mock；仅显式设 `bocha` 且配置 `BOCHA_API_KEY` 时启用真实联网检索，缺 Key 启动期 Fail-Fast 报错 | 进程启动期 |

### 2.3 分模块详细设计

#### 2.3.1 实时在线感知与隐形自动选槽引擎（`packages/core-domains`）

- **新增/修改文件**：
  - 新增：`packages/core-domains/src/agent-ops/desktop-slot-selector.ts`
  - 修改：`packages/db/src/repositories/desktop.repo.ts`（新增 `listActiveExecutionSlotIds(tx, tenantId)`）
  - 修改：`packages/core-domains/src/agent-ops/desktop-hands-store.adapter.ts`（修复共享设备门店隔离，并扩展 `findExecutionByLedgerId` 返回 `argsJson`）
- **职责与排序规则**：
  1. 门店隔离与冻结早退：非 `tenant_owner`/`platform_admin` 角色仅允许匹配 `effectiveStoreId === ctx.storeId` 或 `effectiveStoreId === null`（租户共享设备）；若 `ctx.storeId` 对应门店已冻结，立即返回 `{ matched: false, gapReason: 'STORE_FROZEN' }`。多店老板会话遵循 929 会话钉死 `ctx.storeId`（若有则优先同店槽位，再回退租户共享槽位）。
  2. 批量 I/O 零 N+1：单次事务查出租户下 `ACTIVE` 设备 + 槽位 + 活跃执行占用（`DISPATCHED`/`RUNNING`/`NEED_HUMAN`），再用 `redis.mget` 一次性批量读取全部设备的 `desktopOnline` 与全部候选槽位的 `desktopSlotCooldown`（无键时早退跳过 `mget` 防空参报错）。
  3. 优先级筛选与离线队列模式：
     - 过滤目标平台（`content_search` 未指定平台时按 `['douyin', 'xiaohongshu', 'zhihu']` 依次查找首个有在线健康空闲槽位的平台，同时收集其余在线平台列表 `otherOnlinePlatforms` 供卡片「再看看其他平台」使用）；
     - `geo_probe` 优先匹配 `platform === 'generic'`，无可用时兜底当前作用域内任意在线健康空闲槽位（BR-01）；
     - 过滤设备在线且 `paused === false` → 槽位 `health === 'READY'` → 未处于活跃执行占用 → 未处于风控冷却窗；
     - **离线队列模式（`allowOffline?: boolean`，默认 `false`）**：供 931 定时对标巡检等后台任务使用；当在线可用槽位为空且 `allowOffline === true` 时，按相同租户/门店/平台隔离及 `!paused && health === 'READY' && !cooldownUntilIso` 规则回退选中离线 `ACTIVE` 设备槽位，返回 `online: false` 供上层走 24h 离线队列；
     - 若全部不满足，按最贴近用户修复动作的顺序返回结构化 `gapReason`（`NO_DEVICE` > `ALL_OFFLINE` > `ALL_PAUSED` > `NO_PLATFORM_SLOT` > `LOGIN_EXPIRED` > `ALL_BUSY_OR_COOLDOWN`）。
- **同步修复**：`packages/core-domains/src/agent-ops/desktop-hands-store.adapter.ts` 第 102 行，将 `!effectiveStoreId` 从非 owner 拒绝条件中移除，改为仅当 `effectiveStoreId !== null && ctx.storeId !== effectiveStoreId` 时拒绝，与 `desktop-pack-dispatcher.adapter.ts` 及 BR-01 保持严格一致。

#### 2.3.2 `open_web` 去 Mock 与 `open_desktop` 扩展（`apps/agent-worker`）

- **`apps/agent-worker/src/infra/web-search/index.ts`**：移除 `resolveWebSearchProvider` 对 `mock` 的默认回退；`provider` 枚举缩窄为 `'bocha' | 'disabled'`（缺省 `'disabled'`）。`mock-web-search.adapter.ts` 仅保留作为单测显式桩或直接移除（优先保留测试目录内联桩并删除生产路径引用，防止误引入）。
- **`apps/agent-worker/src/system-packs/sys-overview.pack.ts`**：`desktop_list_slots` 注入 `DesktopSlotSelector`，返回实时在线态、忙碌态、冷却态、中文平台名与可读 `deviceName` / `accountLabel`。
- **`apps/agent-worker/src/system-packs/open-desktop.pack.ts` & `desktop-pack-dispatcher.adapter.ts`**：
  - 将 `open_desktop` 能力包级 `requiredPermissions` 放宽为 `['workspace.chat']`，各工具独立声明 `requiredPermission`；
  - 扩展 `DesktopPackDispatcherPort` 支持 `selectAndDispatch(ctx, input)` 与 `checkAndReserveGeoProbeQuota(ctx)` / `refundGeoProbeQuota(ctx)`（`planCode` 兜底 `ctx.entitlements?.planCode ?? 'TRIAL'`，日频控按 `Asia/Shanghai` 自然日切分）；
  - `desktop_content_search` 权限感知与降级逻辑：先检查 `ROLE_PERMISSIONS[ctx.role]` 是否含 `desktop.operate`——无权时跳过选槽直接走降级分支且设置 `showBindDesktopCta: false`；有权但 `selectSlot` 未命中时走降级分支且设置 `showBindDesktopCta: true`。降级分支中若 `deps.webSearchProvider` 可用，则先走 `deps.billingPrecheck` 逾额预检（遵循全局铁律第 8 条），再调博查检索并计费 `tool.web_search.bocha`，通过 `ToolA2uiResultMarker`（`__a2uiSurfaces`）发射降级态 `public_content_intel_card`（附 COPY-01）；若 `webSearchProvider` 为 `null`，则 0 扣费通过 `ToolA2uiResultMarker` 直接发射诚实兜底态 `public_content_intel_card`（附 COPY-05）；
  - `desktop_present_inspect_card` 与 `desktop_geo_probe` 离线/超限分支同样通过 `ToolA2uiResultMarker`（`__a2uiSurfaces`）受信任通道发卡；在 `open_desktop` 的 `usageGuide` 中强约束：收到 `content.inspect` 终态内容后，模型提炼完钩子/结构/痛点必须调用 `desktop_present_inspect_card` 呈现卡片；
  - 更新 `packages/shared/src/agent-labels.ts` 中新增工具的中文展示名（如 `desktop_content_search: '站内搜爆款'`、`desktop_content_inspect: '深挖爆款作品'`、`desktop_geo_probe: 'AI 搜店真机实测'`）。

#### 2.3.3 桌面端抗脆采集底座与驱动层（`apps/desktop-agent`）

- **`apps/desktop-agent/src/drivers/types.ts` & `src/main/slot-manager.ts`**：
  - `DesktopBrowserPageLike` 新增可选 `onResponse(handler): () => void`、`waitForTimeout(ms)`、`scrollBy(deltaY)`；
  - `adaptPlaywrightPage` 桥接 Playwright `page.on('response', ...)`，仅对 `content-type` 含 `json` 且体积 ≤ 2MB 的响应解析 JSON，避免图片/视频流占用内存；
  - `SlotManager` 在托盘运行态展示“只读低频安全护航中”轻提示，后台静默运行，仅 `NEED_HUMAN` 时柔和置前提醒（FR-12, UI-05）。
- **`apps/desktop-agent/src/drivers/intel-capture-kit.ts`（新增）**：
  - `createJsonCaptureBuffer(page, urlPatterns, maxRecords = 30)`：注册响应监听并返回 `getPayloads()` 与 `dispose()`；
  - `guardLoginOrAntiBot(ctx, page, platformName)`：检测登录页 URL/DOM 或滑块关键词 → 调 `ctx.requestHumanTakeover`（COPY-03）；检测强风控熔断词（如“访问过于频繁/账号受限/安全验证失败”）→ 抛出带 `RISK_CIRCUIT_OPEN` 码的结构化降级结果（COPY-04）；
  - `humanPause(minMs, maxMs, signal)`：800~2200ms 拟人随机停顿，响应 `AbortSignal`。
- **新增 3 个驱动并注册到 `apps/desktop-agent/src/drivers/registry.ts`**：
  1. `content.search`（`content-search.driver.ts`）：按平台打开搜索页（抖音 `douyin.com/search/`、小红书 `xiaohongshu.com/search_result`、知乎 `zhihu.com/search`），优先拦截底层搜索 JSON 接口（如抖音 `aweme/v1/web/general/search/single`、小红书 `api/sns/web/v1/search/notes`、知乎 `api/v4/search_v3`），无命中时回退 DOM 提取，标准化输出 Top 8~10 条 `{ workId, title, url, authorName, authorProfileUrl, publishedAtIso, likes, collects, comments, plays }`（缺失指标置 `null`）。
  2. `content.inspect`（`content-inspect.driver.ts`）：打开作品详情页，拦截详情 + 评论接口（抖音 `aweme/detail` + `comment/list`、小红书 `feed` + `comment/page`、知乎 `articles`/`answers` + `comments`），DOM 兜底提取完整正文/口播、标签、作者概况、互动明细与前排高赞评论样本（≤10 条）。
  3. `geo.probe.batch`（`geo-probe-batch.driver.ts`）：接收 `{ keyword, engines: ('DOUBAO' | 'DEEPSEEK' | 'YUANBAO')[] }`（≤3 个），顺序调用既有 `geoProbeDoubaoDriver` / `geoProbeDeepSeekDriver` / `geoProbeYuanbaoDriver`，**为每个子引擎施加独立 45s 超时保护（遇 `NEED_HUMAN` 人工接管期间暂停计时）并在切换下一个引擎前导航至 `about:blank` 重置页面状态**，逐个上报中文进度（如「正在实测 豆包 (1/2)」），汇总返回 `{ keyword, items: GeoProbeDriverOutput[], evidenceFileIds }`。
- **重构 2 个既有空壳驱动**：
  1. `viral.benchmark_sweep`（`viral-benchmark-sweep.driver.ts`）：入参同时兼容 `targetValue` 与 `profileUrl`（优先 `targetValue`，若非完整 URL 则按平台规则拼主页 URL）；用 `intel-capture-kit` 采集近 7 天真实作品列表（每条附带 `workId`、`authorId`、`publishedAtIso`、`likes`、`collects`、`comments` 供 931 `evaluateBenchmarkHighPotential` 评分），遇强风控返回 `{ degraded: true, riskCircuitOpen: true, items: [] }`。
  2. `viral.metrics_collect`（`viral-metrics-collect.driver.ts`）：入参同时兼容 `publishedUrl` / `platformWorkId` 与 `workUrl`；抖音/小红书/知乎优先详情页 JSON 拦截 + DOM 兜底，**微信视频号**打开创作者后台作品管理页（`channels.weixin.qq.com/platform/post/list`）拦截自家作品列表 JSON 按 `platformWorkId` 精确匹配提取真实播放/点赞/收藏/评论/转发；识别已删除/私密/404 返回 `visibility: 'UNAVAILABLE'`，平台未公开指标严格返回 `null`。

#### 2.3.4 WSS 终态回流、GEO 纯函数解耦与 931 结算闭环（`apps/api`、`packages/core-domains/geo` & `apps/job-worker`）

- **`packages/core-domains/src/geo/domain/geo-realtime-match.ts`（新增纯函数，解耦 WSS 信令层）**：
  - 提供 `matchRealtimeGeoAnswer({ answerSummary, storeNames, configuredCompetitors })`：基于门店名/别名精确匹配判定 `brandMentioned`（`MENTIONED` / `NOT_MENTIONED`），竞品名单复用 934 `geo-probe.service.ts` 既有确定性策略（从租户已配置 `geo_intent_keywords.competitorNames` 中匹配回答出现的竞品名，绝不引入不可靠正则臆断）。
- **`apps/api/src/modules/desktop/desktop-wss-handlers.ts`**：
  - 落盘 `desktop_executions.resultJson` 时，同时保留解析后的结构化数据 `{ ok, output, ...(parsedOut ? { data: parsedOut } : {}) }`，消除消费方二次猜测；
  - 当 `hands.result` 检测到 `riskCircuitOpen === true` 或 `errorCode === 'RISK_CIRCUIT_OPEN'` 时，写入 `RedisKeys.desktopSlotCooldown(tenantId, exec.slotId)`（15m TTL）；
  - 当 `exec.actionCode` 为 `content.search` / `content.inspect` / `geo.probe.batch` 时：
    - 发出的 `card/state_updated` 附带 `collapsedWhenCompleted: true`，前端将 `DesktopExecutionCard` 原地折叠为单行摘要；
    - 对 `content.search`（`COMPLETED`），在同一事务中调用 `buildPublicContentIntelCardMessage` 向 `agent_events` 写入持久层事件类型 **`'a2ui/surface'`**（载荷 `{ message: A2UIV1Message }`，SSE 推送帧名保持 `'a2ui.surface'`），自动附带 `otherOnlinePlatforms`、`accountLabel`；
    - 对 `geo.probe.batch`（`COMPLETED`），在同一事务中调用 `matchRealtimeGeoAnswer` 计算提及与竞品名单，调用 `buildGeoRealtimeProbeCardMessage` 写入 **`'a2ui/surface'`** 事件（各引擎截屏 `evidenceFileId` 均过已有 993 `fileRepository` 归属校验）；
    - 随后 `signalTurn` 唤醒 Agent 输出精炼口语总结（对 `content.inspect` 在 `signalTurn` 唤醒 `output` 中附带强约束指令：请提炼钩子/结构/痛点后**必须**调用 `desktop_present_inspect_card` 发射 `content_inspect_card`）；
  - 当 `isViralDesktopActionCode(exec.actionCode)` 时，在 `viralSettledPayload` 中补充 `actionCode`、`storeId`、`platform`、`monitorId`、`windowType`（不塞大 JSON）。
- **`apps/job-worker/src/worker-app.ts`（`VIRAL_DESKTOP_EXEC_SETTLED`）**：
  - `actionCode === 'viral.benchmark_sweep'`：读取 `desktop_executions.resultJson`（经统一解包函数提取 `data`），若 `degraded` 则记录降级日志；否则加载监控项 `sensitivity` 与同监控近 7 天历史样本（与本批样本合并为 `peers`），对每条作品调用 `evaluateBenchmarkHighPotential`（`packages/core-domains/src/viral/domain/radar-scoring.ts`）评分，以 `sourceType: 'RADAR_BENCHMARK'` 调用 `viralRepository.upsertRadarItem` 去重入库；循环结束后收集全部高潜 ID，**单次批量**调用 `viralRepository.claimRadarBroadcast(tx, payload.tenantId, highPotentialIds)` 触发 946 首次播报。
  - `actionCode === 'viral.metrics_collect'`：读取 `desktop_executions.resultJson`（经统一解包函数提取 `data`），调 `viralRoiService.ingestMetricsSnapshot`（`visibility === 'UNAVAILABLE'` 传 `status: 'UNAVAILABLE'` 自动清空 `nextCollectWindow` 停采；否则传 `status: 'COLLECTED'` 写入真实指标，保留 `null`）。
  - 发布类动作码（`douyin.video` / `wechat_channels.video`）：保持既有逻辑零变更。

#### 2.3.5 前端 A2UI 业务卡、执行卡折叠与 `/viral` 方案 A（`packages/ui` & `apps/web-merchant`）

- **`packages/ui/src/ai/desktop-execution-card.tsx`**：
  - 扩展 `actionLabel` 映射支持 `content.search`（站内搜爆款）、`content.inspect`（单条作品深挖）、`geo.probe.batch`（AI 搜店真机实测）；
  - 当 `collapsedWhenCompleted && lifecycle === 'COMPLETED'` 时渲染为**单行紧凑完成摘要条**（绿点 + 任务标题 + 账号轻标 + 耗时/完成标记），防与紧随其后的情报卡双大卡刷屏；
  - 执行中（`RUNNING` / `NEED_HUMAN`）底部渲染 `safetyHint`（COPY-02，极轻灰色小字）。
- **新增 3 张受信任业务卡（`packages/ui/src/ai/`）**，全部基于 `LiquidSurfaceFrame` + `LiquidActionButton` 实现，严禁 `fetch` / `window.open` / `Drawer` / 紫粉色 / 原生表单控件；外链统一走 `isSafeExternalHttpUrl(url)` + `<a href={safeUrl} target="_blank" rel="noopener noreferrer">`；渲染上下文 `A2UIBusinessCardRenderContext` 新增 `canGenerate?: boolean` 透传至 3 张卡：
  1. `public-content-intel-card.tsx`（`public_content_intel_card`）：默认展示前 5 条，支持 `LOCAL_UI` 原地展开至 8~10 条；等宽数字（`.mono`）展示赞/藏/评（`null` 展示 `—`）；行内轻动作「深挖」「一键追爆」「盯博主」与底部「再看看其他平台」「每天自动盯这类爆款」均为 `AGENT_CONTINUE`；降级态底部展示 COPY-01/COPY-05 提示条 +「去绑定桌面端」（`INSPECT_NAV` → `/settings/desktop`）。
  2. `content-inspect-card.tsx`（`content_inspect_card`）：展示作品概览、钩子/结构拆解、评论高频痛点标签、可折叠原文（`LOCAL_UI` 展开/复制）；底部主按钮「一键追爆生成自家稿件」+ 次按钮「加入对标监控」（均 `AGENT_CONTINUE`）。
  3. `geo-realtime-probe-card.tsx`（`geo_realtime_probe_card`）：顶部结论胶囊（豆包/DeepSeek/元宝提及状态）；多引擎 `LOCAL_UI` Tab 切换展示回答摘要、竞品名单、引用域名与「查看存证截屏」（`INSPECT_NAV` 唤起居中 `Modal` `modalKind: 'image'`）；底部主按钮「纳入 GEO 监控并写反超稿」+ 次按钮「设每周自动实测」（`AGENT_CONTINUE`）；离线态展示 COPY-06 +「去绑定桌面端」（`INSPECT_NAV`）+「改用云端快检」（`AGENT_CONTINUE`）。
- **画廊登记**：在 `apps/web-admin/src/gallery/registry.ts` 登记上述 3 张新业务卡，覆盖默认/降级/错误/空态/只读态。
- **`/viral` 追爆中心变更（`apps/web-merchant/src/pages/viral/`）**：
  - `ViralCenterPage.tsx`：顶栏「监控配置」旁新增次级按钮「让总管家搜全网爆款」（COPY-07，仅当具备 `workspace.chat` 且 `!isReadOnly` 可用）；点击执行 `navigate('/workbench', { state: { prefillPrompt: '帮我搜一下近期抖音/小红书上我们行业的高赞爆款，看看哪些值得追爆' } })`（复用既有 `location.state.prefillPrompt` 预填且不自动发送）。
  - `packages/core-domains/src/viral/services/viral-roi.service.ts` & `ViralRoiPanel.tsx`：将 `exposure` 改为 `number | null`（当 `plays === null && impressions === null` 时返回 `null` 而非 `0`），前端统一格式化 `null` 为 `—`，`UNAVAILABLE` 状态清晰展示 COPY-08。

### 2.4 供评审的代码设计（for review check）

本次涉及自动选槽引擎、抗脆采集底座、多引擎聚合探针、931 终态分流与 A2UI 卡片契约，跨 8 个子系统，完整代码骨架、类型签名、状态流转与待审问题已拆分至同目录附录：

- **[供评审代码设计附录：CODE_DESIGN.md](CODE_DESIGN.md)**
  - [§1 隐形自动选槽引擎（`DesktopSlotSelector`）](CODE_DESIGN.md#1-隐形自动选槽引擎desktopslotselector) — 核查门店隔离、冻结早退、批量 Redis I/O 与缺口原因优先级
  - [§2 `open_desktop` 扩展、即兴频控与降级逻辑](CODE_DESIGN.md#2-open_desktop-工具扩展与频控降级) — 核查逾额预检最前置、频控回补与博查/无源降级边界
  - [§3 桌面端抗脆采集底座与 `geo.probe.batch` 驱动](CODE_DESIGN.md#3-多引擎聚合-geo-探针与抗脆采集骨架) — 核查 `onResponse` 监听防泄漏、`NEED_HUMAN` 与强风控熔断
  - [§4 931 追爆终态分流结算（`VIRAL_DESKTOP_EXEC_SETTLED`）](CODE_DESIGN.md#4-931-追爆终态分流结算) — 核查幂等入库、`UNAVAILABLE` 停采与缺失指标 `null` 保留
  - [§5 A2UI 三张业务卡与执行卡折叠契约](CODE_DESIGN.md#5-a2ui-三张业务卡与执行卡折叠契约packagesshared) — 核查五类动作边界、零紫色/零外链协议注入与单行折叠态

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **平台前端/API 结构变动导致 JSON 拦截未命中** | 站内搜爆款或对标巡检返回空列表 | 拦截器采用宽松 URL 模式 + 多候选路径提取，未命中自动回退 DOM 解析；仍为空则诚实返回空结果与中文提示，绝不编造假数据 | 桌面驱动单测（JSON 命中 / JSON 缺失走 DOM 兜底 / 空结果）+ 真机外网实测 |
| **高频采集触发平台验证码或强风控封号** | 商家本机账号受限 | 严格只读低频 + 拟人随机停顿 + 单槽位最小冷却；登录/滑块立即 `NEED_HUMAN` 唤人接管；强风控立即熔断停手并写 15m Redis 冷却窗（COPY-04） | 驱动单测覆盖 `NEED_HUMAN` 与 `RISK_CIRCUIT_OPEN` + 选槽跳过冷却集成测试 |
| **开发环境无 `BOCHA_API_KEY` 导致 `open_web` 降级无结果** | 未绑桌面端时仅展示 COPY-05 而非公开参考列表 | 明确行为预期（宁缺毋滥、绝不吐 mock 假链接）；研发/测试环境按需配置真实 `BOCHA_API_KEY` 即可验证完整降级链路 | `open-web.pack.test.ts` 与真机无 Key/有 Key 双场景验证 |
| **多店老板/店长跨店调度或冻结门店绕过** | 跨店错用账号或停用门店继续采集 | `DesktopSlotSelector` 与 `desktop-hands-store.adapter.ts` 双层强校验 `tenantId` + `storeId` + 门店激活状态，共享设备仅限 `effectiveStoreId === null` | 真机 PG + Redis 集成测试（AC-01 正反例） |
| **刷新回放出现执行卡与情报卡双大卡刷屏** | 对话流冗长影响观感 | `card/state_updated` 落库 `collapsedWhenCompleted: true`，历史快照回放与实时 SSE 共享同一折叠态渲染规则 | `workbench-sse-reducer.test.ts` + 卡片单测 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **旧版 `desktop-agent`（未升级）连新版 `api`** | 兼容：`DesktopDriverRegistry.get(actionCode)` 对未知动作码（`content.search` / `content.inspect` / `geo.probe.batch`）会返回 `UNSUPPORTED_ACTION` 并干净失败 | 旧版桌面端无法执行新增 3 个动作码，旧版 `viral.benchmark_sweep`/`metrics_collect` 仍返回空壳；**无协议破坏性变更** | 建议先发 `packages/shared` → `api` / `agent-worker` / `job-worker` → `web-merchant` / `web-admin` → 同步推送新版 `desktop-agent`；旧端收到新动作码时提示「请升级桌面执行端至最新版本」 |
| **既有 `viral.benchmark_sweep` / `viral.metrics_collect` 调用方** | 兼容：新驱动入参同时兼容 `targetValue`/`profileUrl` 与 `publishedUrl`/`workUrl` | 无 breaking change | 可独立灰度升级，零停机 |
| **既有历史对话 `desktop_execution` 卡片回放** | 兼容：`collapsedWhenCompleted` 与 `safetyHint` 均为可选字段，缺省保持原展示样式 | 无 breaking change | 无需数据迁移 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约与 Redis 键规范** | `packages/shared`（D-03, D-04） | 修改：`packages/shared/src/desktop.ts`、`tenant.ts`（`RedisKeys`）、`agent-durable.ts`（`DesktopExecutionCardPatch`）、`a2ui-catalog.ts`、`agent-labels.ts`、`viral.ts` | 无 | 3 张新业务卡 Schema、3 个新动作码、`DesktopExecutionCardPatch` 折叠字段、冷却/频控 Redis Key、`ViralRoiWorkItem.exposure: number \| null` 编过且单测全绿 |
| **T2：隐形自动选槽引擎与门店隔离对齐** | `packages/db`、`packages/core-domains`（D-02, AC-01） | 新增：`packages/core-domains/src/agent-ops/desktop-slot-selector.ts` 及真机 PG+Redis 集成测试；修改：`packages/db/src/repositories/desktop.repo.ts`（新增 `listActiveExecutionSlotIds`）、`desktop-hands-store.adapter.ts`（共享设备隔离修复 + `findExecutionByLedgerId` 补 `argsJson`）、`packages/core-domains/src/index.ts` | T1 | 自动选槽优先级、离线选槽模式（`allowOffline`）、Redis 实时在线+冷却聚合、共享设备/门店隔离/冻结早退真机集成测试全绿 |
| **T3：`open_web` 去 Mock 与 `open_desktop`/`sys_overview` 升级** | `apps/agent-worker`（D-02, D-04, AC-03~06） | 修改：`infra/web-search/index.ts`、`system-packs/sys-overview.pack.ts`、`open-desktop.pack.ts`（包级权限降为 `['workspace.chat']` + 工具级独立权限 + `ToolA2uiResultMarker` + `usageGuide` 强约束）、`adapters/desktop-pack-dispatcher.adapter.ts`、`worker-app.ts` 及对应单测/集成测试 | T1, T2 | 移除 dev 缺省 mock；无 `desktop.operate` 权限降级闭环通过；`desktop_list_slots` 含实时态；新增 3 个采集工具 + `Asia/Shanghai` 频控 + 平滑降级测试全绿 |
| **T4：桌面端抗脆采集底座与 5 个驱动实现** | `apps/desktop-agent`（D-01, AC-02, AC-07） | 新增：`src/drivers/intel-capture-kit.ts`、`content-search.driver.ts`、`content-inspect.driver.ts`、`geo-probe-batch.driver.ts`（含 45s 单引擎超时 + `about:blank` 重置）及单测；修改：`types.ts`、`slot-manager.ts`、`registry.ts`、`viral-benchmark-sweep.driver.ts`（补 `authorId`）、`viral-metrics-collect.driver.ts`、`renderer/App.tsx` | T1 | `onResponse` 网络拦截 + DOM 兜底 + `NEED_HUMAN` + 风控熔断 + 单引擎超时重置单测全绿；视频号创作者后台回采与下架 `UNAVAILABLE` 验证通过 |
| **T5：WSS 终态回流、GEO 纯函数与 931 结算分流** | `apps/api`、`apps/job-worker`、`packages/core-domains/geo`、`packages/core-domains/viral`（D-03, D-05, AC-04, AC-06, AC-07） | 新增：`packages/core-domains/src/geo/domain/geo-realtime-match.ts` 及单测；修改：`apps/api/src/modules/desktop/desktop-wss-handlers.ts`（`resultJson.data` 落盘 + `'a2ui/surface'` 事件）、`apps/job-worker/src/worker-app.ts`（`evaluateBenchmarkHighPotential` + `'RADAR_BENCHMARK'` + 批量 `claimRadarBroadcast`）、`packages/core-domains/src/viral/adapters.ts`（复用选槽 `allowOffline: true` + `allowOfflineQueue: true`）、`viral-roi.service.ts` 及真机 PG+Redis 集成测试 | T1, T2, T4 | 终态折叠执行卡 + `'a2ui/surface'` 发射业务卡；`benchmark_sweep` 离线入队 + 入雷达去重批量播报、`metrics_collect` 入 ROI 与停采真机集成测试全绿 |
| **T6：3 张 A2UI 业务卡、执行卡折叠、画廊登记与 `/viral` 方案 A** | `packages/ui`、`apps/web-merchant`、`apps/web-admin`（AC-04~06, AC-08） | 新增：`packages/ui/src/ai/public-content-intel-card.tsx`、`content-inspect-card.tsx`、`geo-realtime-probe-card.tsx` 及单测；修改：`a2ui-renderer.tsx`（透传 `canGenerate`）、`desktop-execution-card.tsx`、`a2ui-business-cards.tsx`、`packages/ui/src/index.ts`、`apps/web-admin/src/gallery/registry.ts`、`apps/web-merchant/src/pages/viral/ViralCenterPage.tsx`、`ViralRoiPanel.tsx`、`workbench-sse-reducer.ts` | T1, T5 | 3 张业务卡（含 `canGenerate` 权限透传与 `isSafeExternalHttpUrl` + `<a>` 安全外链）+ 折叠态 + 画廊登记 + `/viral` 预填跳转单测全绿；`pnpm check:constraints`（含 T1/T2、U1–U5、U7–U8）全绿；完成 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计 P0/P1 清零 |
