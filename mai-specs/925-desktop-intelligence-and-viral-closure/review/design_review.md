# Feature 925 技术方案评审报告（Design Review）

> **评审对象**：[TECH_DESIGN.md](../design/TECH_DESIGN.md) 与 [CODE_DESIGN.md](../design/CODE_DESIGN.md)
> **有效需求来源**：[spec/PRD.md](../spec/PRD.md)（AC-01 ~ AC-08）
> **评审基线**：`main` 真实源码核验 | **初评日期**：2026-12-26 | **复评日期**：2026-12-26
> **总体结论（复评）**：**有条件通过（可进入实施）**——初评全部 3 项 P0 阻断缺陷、4 项 P1 与 2 项 P2 均已完成实质修订并通过真实源码核验；复评仅发现 1 项需在 T5 实施时一并补齐的仓储/落盘契约条件（R2-P1-1）与 1 项 T6 文件清单提示（R2-P2-1），无阻断项。

---

## 0. 复评结论与放行条件（2026-12-26 复评）

### 0.1 放行条件（待决负责人：Feature 实施研发 / wangxing）

| 编号 | 级别 | 条件内容 | 验证方式 |
|---|---|---|---|
| **R2-P1-1** | **P1（必做条件）** | **补齐 931 对标巡检历史样本仓储方法与字段落盘**：<br>1. 在 T5 纳入 `packages/db/src/repositories/viral.repository.ts`，新增 `findMonitorById(tx, tenantId, monitorId)` 与 `listRecentBenchmarkSamples(tx, tenantId, storeId, platform)`（按 `tenantId + storeId + platform + sourceType='RADAR_BENCHMARK'` 查询近 7 天样本）；<br>2. `job-worker` 调 `viralRepository.upsertRadarItem` 时补写 `monitorId`、`authorName`、`publishedAt`（来自 `item.publishedAtIso`），并在 `metricsJson` 中保留 `authorId` 字段，使 `listRecentBenchmarkSamples` 能准确还原 `EngagementSample`（`authorId` + `publishedAtMs` + `likes/collects/comments`）供 `evaluateBenchmarkHighPotential` 同账号 7 天 peers 判定。 | T5 真机 PG + Redis 集成测试（验证跨批次 7 天历史样本参与 `evaluateBenchmarkHighPotential` 评分与去重入库） |
| **R2-P2-1** | **P2（实施提示）** | **T6 权限透传同步扩展宿主适配器类型**：`packages/ui/src/ai/a2ui-renderer.tsx:203-204` 的 `canDecide`/`readonlyMode` 来自 `LiquidActionHostAdapter`（`packages/ui/src/ai/liquid-action-button.tsx:22-41`），T6 实施时同步在 `LiquidActionHostAdapter` 新增 `canGenerate?: boolean`，并在 `apps/web-merchant` 工作台构造适配器处注入 `hasPermission(role, 'content.generate')`。 | T6 前端卡片单测（有/无 `canGenerate` 权限态与只读态）+ TypeScript 编译通过 |

### 0.2 初评问题复核追踪表

| 初评编号 | 原级别 | 复核状态 | 复核依据（方案位置与真实源码对照） |
|---|---|---|---|
| **P0-1** | P0 | **已解决（残余 1 项转 R2-P1-1）** | `TECH_DESIGN.md` D-05 / §2.3.4 / T5 与 `CODE_DESIGN.md` §4 已统一 `resultJson: { ok, output, data }` 落盘与 `extractDesktopResultData` 兼容解包；`findExecutionByLedgerId` 已补返 `argsJson`（T2）；已改用真实 `evaluateBenchmarkHighPotential`、`'RADAR_BENCHMARK'` 与单次批量 `claimRadarBroadcast(tx, tenantId, highPotentialIds)`。仅 `viral.repository.ts` 尚缺 `findMonitorById`/`listRecentBenchmarkSamples` 及 `metricsJson.authorId` 落盘，已列为放行条件 R2-P1-1。 |
| **P0-2** | P0 | **已解决** | `CODE_DESIGN.md` §1 `selectSlot` 已新增 `allowOffline?: boolean` 与 `isUsableOffline` 分支并返回 `online: boolean`；`TECH_DESIGN.md` D-02 / §2.1.2 / §2.3.1 / T5 均明确 `dispatchBenchmarkSweep` 传 `allowOffline: true` 与 `allowOfflineQueue: true`。 |
| **P0-3** | P0 | **已解决** | `TECH_DESIGN.md` §2.1.3 / §2.3.2 / T3 与 `CODE_DESIGN.md` §2 均已将 `open_desktop` 包级 `requiredPermissions` 降为 `['workspace.chat']`，工具级独立校验；`desktop_content_search` 无 `desktop.operate` 时跳过选槽走降级并置 `showBindDesktopCta: false`。 |
| **P1-1** | P1 | **已解决** | DB 持久层事件已修正为 `'a2ui/surface'`（区分 SSE 帧 `'a2ui.surface'`）；`DesktopExecutionCardPatch`（`agent-durable.ts`）已补入 §2.1.3 / T1 / `CODE_DESIGN.md` §5；`RedisKeys` 路径已修正为 `packages/shared/src/tenant.ts`；`desktop.repo.ts`（`listActiveExecutionSlotIds`）已补入 T2。 |
| **P1-2** | P1 | **已解决** | 同步返卡已锚定 `ToolA2uiResultMarker`（`__a2uiSurfaces`）；`planCode` 兜底 `ctx.entitlements?.planCode ?? 'TRIAL'`；`formatShanghaiYmd` 按 `Asia/Shanghai` 自然日切分日频控。 |
| **P1-3** | P1 | **已解决** | `CODE_DESIGN.md` §3 已为 `geo.probe.batch` 增加 `executeWithPausableTimeout`（45s 独立超时 + `NEED_HUMAN` 暂停计时）与切引擎前 `about:blank` 重置；门店提及与竞品匹配已下沉为 `packages/core-domains/src/geo/domain/geo-realtime-match.ts` 纯函数并复用 934 既有 `competitorNames` 确定性匹配策略（核验 `geo-probe.service.ts:242`）。 |
| **P1-4** | P1 | **已解决（补 R2-P2-1 提示）** | 已明确安全外链统一采用 `isSafeExternalHttpUrl` + `<a href={safeUrl} target="_blank" rel="noopener noreferrer">`（禁 `window.open`）；已明确通过 `A2UIBusinessCardRenderContext` 透传 `canGenerate`（同步在 `LiquidActionHostAdapter` 补充字段，见 R2-P2-1）。 |
| **P2-1** | P2 | **已解决** | §2.1.2 / §2.3.2 / §2.3.4 / T3 均已在 `open_desktop` `usageGuide` 与 `content.inspect` 终态 `signalTurn` 唤醒 `output` 中加入调用 `desktop_present_inspect_card` 的强约束指令。 |
| **P2-2** | P2 | **已解决** | `CODE_DESIGN.md` §1 已增加 `allKeys.length > 0 ? await deps.redis.mget(...allKeys) : []` 空数组保护。 |

### 0.3 复评新增发现证据详情

- **[R2-P1-1] `viral.repository.ts` 缺方法与 `viral_radar_items` 无 `authorId` 列**
  - **证据**：
    1. 真实源码 `packages/db/src/repositories/viral.repository.ts` 当前仅提供 `listMonitors`，无 `findMonitorById` 与 `listRecentBenchmarkSamples`；`TECH_DESIGN.md` T5 文件清单未列出 `packages/db/src/repositories/viral.repository.ts`。
    2. 真实表结构 `packages/db/src/schema/viral.ts:44-67` 中 `viralRadarItems` 含 `monitorId`、`authorName`、`publishedAt`、`metricsJson`，但**无 `authorId` 独立列**；而 `packages/core-domains/src/viral/domain/radar-scoring.ts:21-46` 的 `evaluateBenchmarkHighPotential` 强依赖 `authorId`（非空且同作者匹配）与 `publishedAtMs`（7 天窗口）筛选 `validPeers`。
  - **影响**：若不将 `authorId` 存入 `metricsJson` 并补写 `monitorId`/`authorName`/`publishedAt`，跨批次历史样本将因 `authorId` 缺失被 `isCompleteNonAnonymous` 全部过滤，导致 7 天 peers 仅剩单批样本。
  - **修正动作**：在 T5 实施时于 `viral.repository.ts` 新增 `findMonitorById`、`listRecentBenchmarkSamples`，并在 `upsertRadarItem` 写入 `monitorId`、`authorName`、`publishedAt` 及 `metricsJson.authorId`（零 DDL 变更）。

---

## 1. 总体评价与核验范围（初评保留）

### 1.1 方案亮点（保持现状）
- **MVP 克制与零 DDL 演进**：复用既有 935 `desktop_*` 与 931 `viral_*` 表，以规范 Redis Key 承载冷却与软频控，无过度抽象与推测性建表。
- **SSOT 收口方向正确**：将自动选槽收口至 `DesktopSlotSelector`、桌面采集能力下沉至 `intel-capture-kit.ts`、多引擎即兴 AI 搜店采用单任务聚合驱动 `geo.probe.batch`（D-01）、执行卡完成态原地单行折叠防双卡刷屏（D-03），均精准匹配业务诉求与成本约束。
- **A2UI 五类动作边界清晰**：3 张新业务卡全部收口在 `lingshu.business` 轨道与既有 3 类动作（`LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE`），零新增 `DIRECT_API`、零 `Drawer`、零紫色，符合 `.agents/rules/12-ui-gate.md` 与 `lingshu-ui-ux` 红线。

### 1.2 本次重点核验与未覆盖范围
- **已核验真实源码**：`desktop-wss-handlers.ts`、`desktop-hands-store.adapter.ts`、`viral/adapters.ts`、`viral-roi.service.ts`、`viral/domain/radar-scoring.ts`、`geo/services/geo-probe.service.ts`、`job-worker/worker-app.ts`、`open-desktop.pack.ts`、`sys-overview.pack.ts`、`desktop-pack-dispatcher.adapter.ts`、`web-search/index.ts`、`agent-runtime/tool-plane.ts` & `step-loop-tools.ts`、`desktop.repo.ts`、`viral.repository.ts`、`store.repository.ts`、`schema/viral.ts`、`shared/a2ui-catalog.ts` & `agent-durable.ts` & `tenant.ts` & `viral.ts`、`desktop-agent/drivers/*`、`ui/ai/desktop-execution-card.tsx` & `a2ui-business-cards.tsx` & `a2ui-renderer.tsx` & `liquid-action-button.tsx`、`web-merchant/ViralCenterPage.tsx`。
- **未覆盖范围**：未实际运行桌面端外网真实平台页面抓取（抖音/小红书/知乎/视频号/豆包/DeepSeek/元宝），相关接口 URL 模式与 DOM 选择器属实现期真机验证项。

---

## 2. 初评关键发现历史归档（均已复核关闭）

> 以下为 2026-12-26 初评发现的历史记录，全部 9 项已在修订版 `TECH_DESIGN.md` 与 `CODE_DESIGN.md` 中解决（复核依据见 §0.2）。

| 编号 | 级别 | 主题 | 当前状态 |
|---|---|---|---|
| **P0-1** | P0 | 931 终态结算存在 `resultJson` 结构、函数签名与枚举三重错位 | 已解决（残余仓储与 `authorId` 落盘转 R2-P1-1） |
| **P0-2** | P0 | `DesktopSlotSelector` 缺失离线队列选槽模式，与 931 离线入 24h 队列冲突 | 已解决 |
| **P0-3** | P0 | `open_desktop` 包级权限含 `desktop.operate`，阻断无该权限角色的降级闭环 | 已解决 |
| **P1-1** | P1 | DB 事件名（`a2ui/surface`）、`DesktopExecutionCardPatch` 与文件清单存在 4 处契约漏写/笔误 | 已解决 |
| **P1-2** | P1 | 同步返卡未锚定 `ToolA2uiResultMarker`，`planCode` 兜底与日频控时区未定义 | 已解决 |
| **P1-3** | P1 | `geo.probe.batch` 缺单引擎子超时与页面重置；WSS 网关耦合 GEO 竞品解析且未说明提取策略 | 已解决 |
| **P1-4** | P1 | UI 门禁：3 张新业务卡 `canGenerate` 权限透传断层与安全外链写法未明确 | 已解决（补 R2-P2-1 提示） |
| **P2-1** | P2 | `desktop_present_inspect_card` 依赖 LLM 主动调用，存在漏调风险 | 已解决 |
| **P2-2** | P2 | `redis.mget` 空参数调用会抛错 | 已解决 |

---

## 3. 必须补齐 / 可延后 / 保持现状清单

| 分类 | 具体事项 |
|---|---|
| **本次实施须落实的放行条件** | R2-P1-1（T5 于 `viral.repository.ts` 补 `findMonitorById` & `listRecentBenchmarkSamples`，并在 `upsertRadarItem` 补写 `monitorId`/`authorName`/`publishedAt` 与 `metricsJson.authorId`）；R2-P2-1（T6 于 `LiquidActionHostAdapter` 补 `canGenerate` 并由工作台宿主注入） |
| **可以删除或延后** | 无需新增任何表、无需引入复杂竞品 NER 模型（复用 934 既有确定性解析器）；无需独立建设配额审计表（Redis 软频控满足当前 MVP） |
| **保持现状** | 零 DDL 演进策略、D-01 单任务聚合 `geo.probe.batch`、D-02 统一选槽（含离线模式）、D-03 服务端确定性发卡 + `ToolA2uiResultMarker` + 执行卡原地单行折叠、D-04 北京时间自然日频控、D-05 轻量入队与统一解包、`/viral` 方案 A 轻入口与全部 A2UI 五类动作边界 |

---

## 4. 业务测试缺口提示（供编排者决策）

本方案已规划完善的单元测试与本地真机 PG + Redis 集成测试（T1 ~ T6），但存在跨端端到端业务验收场景缺口：
- **缺口**：① 真实外网平台页面（抖音/小红书/知乎站内搜索与深挖、视频号创作者后台回采、豆包/DeepSeek/元宝真机实测）的抗脆采集、登录接管（`NEED_HUMAN`）与强风控冷却走查；② 工作台 390px 窄窗、键盘导航与刷新回放折叠态一致性端到端验证。
- **建议动作**：进入实施并完成编码后，建议由编排者安排 `my-create-test-plan` 生成对应业务验收用例清单，用于提测与真机验收。
