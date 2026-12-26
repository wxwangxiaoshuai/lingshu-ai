# 923 地图拓客全闭环 — 技术方案评审报告

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（基线 `main@8583c7f`，2026-12-26 修订版）、[CODE_DESIGN.md](../design/CODE_DESIGN.md)
> 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-26 定稿）
> 最近复评日期：2026-12-26（第 2 轮复评）
> 当前评审结论：**有条件通过**（首轮 3 项 P0 与 4 项 P1 全部核验修复；复评发现 2 项局部集成落点 P1 条件，落位后即可进入实施，无需再行架构重审）

---

## 0. 第 2 轮复评结论与通过条件（2026-12-26）

### 总体结论：**有条件通过**

修订版方案已完成全部首轮 P0/P1 修复：
- 负责人已拍板 C 端采用「方案 A 同步首版（官方地图 API + `open_web`）+ 方案 B 桌面端异步增强（新增 `dianping` 槽位与 `poi.reviews.scan` 驱动，任务 T8）」两段式落地，单店深挖复用 `ASYNC_HANDS`，消除了同步阻塞桌面端的架构矛盾；
- 944 防撞单改为 `LeadDedupePort` 在 944 域内以租户加盐 HMAC `phoneHash` 批量查重，不扫全表、不解密密文；
- 944 `LeadListItemDto` / `LeadDetailDto` 增设白名单受控字段 `mapProspectMeta`；
- `map_quota_ledgers` 增设 `reserved_count` 原子预占-提交/释放，图商路由改用 `AbortSignal.timeout(8_000)` + 离散半径档位缓存键（`RedisKeys.mapGridCache`），卡片内联载荷裁剪至 ≤20 家 × ≤200 字预览；
- 946 创建期 `PRO+` 门禁、934 移除旧版 `TRIAL` 硬拦截、`crm_leads.allowedQueryKeys` 放行 `viewFilter` 均已补齐。

但对照真实代码复核本次新增的 **T8 桌面端异步增强回执链路** 与 **`card/state_updated` 回放链路**，发现 **2 项 P1 集成落点遗漏**，作为本次**有条件通过**的前置落位条件（由实现者在 T1/T4/T7/T8 开工前同步纳入文件清单并按既有模式实现，负责人 `wangxing` 确认即可直接进入实施）：

| 编号 | 优先级 | 类别 | 问题摘要 | 真实代码证据 | 验收/落位条件 |
| --- | --- | --- | --- | --- | --- |
| R2-P1-1 | **P1 重要** | 异步回执与复用 | `poi.reviews.scan` 回执未对齐现有 `desktop-wss-handlers.ts → job-worker` 异步结算链路；T8 漏列 `slot-manager.ts` 与 `intel-capture-kit.ts`，且重复新建冷却键 | `apps/api/src/modules/desktop/desktop-wss-handlers.ts:384-620`；`apps/desktop-agent/src/main/slot-manager.ts:56-67`；`apps/desktop-agent/src/drivers/intel-capture-kit.ts:12-17` | 见下方 R2-P1-1 条件 |
| R2-P1-2 | **P1 重要** | 状态回放落点 | `card/state_updated` 的类型契约、历史回放合并与前端 SSE 合并落点漏列 3 个真实文件 | `packages/shared/src/agent-durable.ts:451-485`；`packages/agent-runtime/src/core/session-format.ts:471-493`；`apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts:391-445` | 见下方 R2-P1-2 条件 |

---

### 第 2 轮新增 P1 详细说明（通过条件）

#### [R2-P1-1] 桌面端 `poi.reviews.scan` 异步回执需走 `desktop-wss-handlers.ts → job-worker` 结算，并补齐槽位文件与冷却键复用（已证实问题）

- **证据**：
  1. 实查 `apps/api/src/modules/desktop/desktop-wss-handlers.ts:384-620`：桌面端 WSS 回执统一在该文件收口。对于需要调 LLM 与 980 合规闸门的异步结算动作（如 924 `comments.scan`），WSS 处理器**不直接同步调 LLM**（避免阻塞 WSS 连接与网关进程），而是跳过默认 `signalTurn`、对风控熔断写入既有的 `RedisKeys.desktopSlotCooldown(tenantId, slotId)`（第 582 行），并将轻量回执载荷入队至 `apps/job-worker/src/handlers/`（如 `comment-scan-settled.handler.ts`）做事务外 AI/980 结算 → 短事务更新 DB + 写 `card/state_updated` + publish SSE。
  2. 当前 `TECH_DESIGN.md §5 T4` 仅写“新增 `apps/api/src/modules/map-radar/` 桌面 `poi.reviews.scan` 回执处理器”，漏列 `apps/api/src/modules/desktop/desktop-wss-handlers.ts` 与 `apps/job-worker/src/handlers/`（BullMQ 消费者）；同时 §2.1.1 新造了 `RedisKeys.mapPoiScanCooldown(tenantId, platform)`，与已有 `RedisKeys.desktopSlotCooldown(tenantId, slotId)` 重复。
  3. 实查 `apps/desktop-agent/src/main/slot-manager.ts:56-67` 与 `apps/desktop-agent/src/drivers/intel-capture-kit.ts:12-17`：新增 `'dianping'` 槽位必须同步在 `slot-manager.ts` 补齐大众点评登录/首页 URL，并在 `intel-capture-kit.ts` 的 `PLATFORM_LABELS` 补齐 `dianping: '大众点评'`（否则风控/接管提示会裸露英文 `dianping`）；当前 T8 未显式列出这两个文件。
- **触发条件与影响**：若直接在 API WSS 回调内同步调 `model-runtime`，会导致 WSS 心跳/指令阻塞或超时断连；若漏改 `desktop-wss-handlers.ts`，`poi.reviews.scan` 回执会走默认 `signalTurn` 误唤醒无关 Turn 且永远不会触发快照回写。
- **通过条件与验证方式**：
  1. T4 补齐 `apps/api/src/modules/desktop/desktop-wss-handlers.ts`（`poi.reviews.scan` 跳过默认 `signalTurn`、轻量入队 `map.poi-reviews-settled`）与 `apps/job-worker/src/handlers/map-poi-reviews-settled.handler.ts`（事务外调 `model-runtime` + 980 合规 → 短事务更新 `map_poi_radar_snapshots`、`geo_poi_audits` 与 `card/state_updated` + publish SSE）；
  2. 删除重复的 `RedisKeys.mapPoiScanCooldown`，直接复用既有 `RedisKeys.desktopSlotCooldown(tenantId, slotId)`；
  3. T8 显式纳入 `apps/desktop-agent/src/main/slot-manager.ts` 与 `apps/desktop-agent/src/drivers/intel-capture-kit.ts`；
  4. **验证方式**：T4 真机 PG+Redis 集成测试覆盖 `poi.reviews.scan` WSS 回执入队 → `job-worker` 结算 → 快照升为 `COMPLETED` 并写入 `card/state_updated`（重复投递幂等）。

#### [R2-P1-2] `card/state_updated` 补丁契约与回放合并漏列 3 个真实文件（已证实问题）

- **证据**：
  1. `CardStateEventKind` 与 `CardStateEventPayload` 定义在 `packages/shared/src/agent-durable.ts:451-485`（T1 未列），需扩展 `'map_lead_radar' | 'map_poi_competitor_radar'` 与 `mapLeadRadarPatch` / `mapPoiRadarPatch`。
  2. 历史快照回放时的 `card/state_updated` 原地合并逻辑位于 `packages/agent-runtime/src/core/session-format.ts:471-493`（`projectDisplayMessages`），而非 `agent-session-snapshot.service.ts`（后者仅调用 `projectDisplayMessages`，见第 788 行）。当前 T4 仅列了 `agent-session-snapshot.service.ts`，漏列 `packages/agent-runtime/src/core/session-format.ts`。
  3. 前端实时 SSE `card.state` 原地合并逻辑位于 `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts:391-445`（参见 `mediaPatch` / `leadHandoffPatch` 分支），当前 T7 仅列了 `useWorkbenchController.ts`，漏列 `workbench-sse-reducer.ts`。
- **触发条件与影响**：若按当前清单实现，刷新工作台后 `map_lead_radar` 入池按钮仍会复活，且 `map_poi_competitor_radar` 收到桌面端异步增强回执时前端卡片不会原地刷新。
- **通过条件与验证方式**：
  1. T1 补充修改 `packages/shared/src/agent-durable.ts`；
  2. T4 补充修改 `packages/agent-runtime/src/core/session-format.ts`（在 `projectDisplayMessages` 中合并 `mapLeadRadarPatch` 与 `mapPoiRadarPatch`）；
  3. T7 补充修改 `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts`；
  4. **验证方式**：`session-format` 单元测试 + `workbench-sse-reducer.test.ts` 覆盖两类补丁合并，T4 集成测试验证刷新快照后终态保持收敛。

---

### 首轮发现复核台账（全部保留并记录复核依据）

| 编号 | 首轮级别 | 复核状态 | 复核依据（修订版文档位置） |
| --- | --- | --- | --- |
| P0-1 | P0 阻断 | **已解决**（衍生 R2-P1-1） | `TECH_DESIGN.md §1.1 / §1.3 / §2.1.2 / §2.3.3 / §5 T8`：确认方案 A+B 两段式交付（同步官方 POI + `open_web` 首版，桌面端异步 `poi.reviews.scan` 增强），单店深挖复用 `ASYNC_HANDS` |
| P0-2 | P0 阻断 | **已解决** | `TECH_DESIGN.md §2.3.2 / §5 T2,T3` & `CODE_DESIGN.md §3`：改为经 944 公开 `LeadDedupePort` 在 944 域内用 `normalizeLeadPhone` + `hashLeadPhone` 单次 SQL 批量查重 |
| P0-3 | P0 阻断 | **已解决** | `TECH_DESIGN.md §2.1.3 / §2.3.2 / §5 T1,T3,T7` & `CODE_DESIGN.md §5`：新增白名单 `LeadMapProspectSummaryDto` / `LeadMapProspectDetailDto`，经 `LeadManagementService` 受控透出 `mapProspectMeta` |
| P1-1 | P1 重要 | **已解决**（衍生 R2-P1-2） | `TECH_DESIGN.md §2.1.3 / §2.3.2` & `CODE_DESIGN.md §5`：补齐 `sourceSessionId`/`surfaceId` 透传、同事务写 `card/state_updated` 与双补丁 Schema（实施时按 R2-P1-2 补齐 3 个真实合并文件） |
| P1-2 | P1 重要 | **已解决** | `TECH_DESIGN.md §2.1.3 / §2.3.4 / §5 T1,T2,T4`：修正 `proactive-routine.service.ts` / `executor.ts` / `lead.repository.ts` 路径，移除 `geo-poi-audit.run.ts` 旧 `TRIAL` 硬拦截，`crm_leads.allowedQueryKeys` 补充 `'viewFilter'` |
| P1-3 | P1 重要 | **已解决** | `TECH_DESIGN.md §2.1.1` & `CODE_DESIGN.md §2`：`map_quota_ledgers` 增 `reserved_count`，行锁原子 `reserve(1)` + `try/finally` 释放 + 单事务 `commitReservedQuota` |
| P1-4 | P1 重要 | **已解决** | `TECH_DESIGN.md §2.3.1` & `CODE_DESIGN.md §1`：`MapProviderPort` 透传 `AbortSignal.timeout(8_000)`、区分 4xx 与可重试错误单次退避切备源；缓存键收口 `RedisKeys.mapGridCache` 并保留 `providerGroup` 与离散半径档位 `1000\|2000\|3000\|5000` |
| P2-1 | P2 建议 | **已解决** | `TECH_DESIGN.md §2.3.5` & `CODE_DESIGN.md §5`：`MapLeadRadarCardPropsSchema.items` 限 `.max(20)` 且单条话术预览 ≤200 字，完整 50 家由弹窗按需加载 |
| P2-2 | P2 建议 | **待按需安排** | 跨 6 子系统业务验收缺口：不阻塞当前进入实施，建议编排者在实施或提测前按需安排 `my-create-test-plan` |

---

## 1. 本次收敛清单（复评后）

- **进入实施前/实施中必须落实的 2 项通过条件（无需阻断重审）**：
  1. 按 **R2-P1-1** 将 `poi.reviews.scan` 异步回执对齐至 `desktop-wss-handlers.ts → job-worker` 结算链路，复用 `RedisKeys.desktopSlotCooldown`，并在 T8 显式纳入 `slot-manager.ts` 与 `intel-capture-kit.ts`；
  2. 按 **R2-P1-2** 在 T1/T4/T7 中补齐 `packages/shared/src/agent-durable.ts`、`packages/agent-runtime/src/core/session-format.ts` 与 `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts` 三处 `card/state_updated` 落点。
- **可删除/简化**：
  - 删除 `RedisKeys.mapPoiScanCooldown` 新键设计，直接复用已有 `RedisKeys.desktopSlotCooldown`。
- **保持现状（认可设计）**：
  - 不新增一级「地图大屏」菜单、零前端地图瓦片 SDK、纯 SVG 矢量拓扑路线 + 居中大弹窗（零 `Drawer`）；
  - 三段式 `MapProviderPort` 热切开关与 24h 脱敏共享网格缓存；
  - 方案 A+B 两段式 C 端雷达、944 `LeadDedupePort` HMAC 查重、`reserved_count` 原子预占与 U1–U5/U7/U8 UI 门禁策略。

---

## 2. 首轮评审原始记录归档（2026-12-26）

<details>
<summary>展开查看首轮评审完整记录（结论：需要修改，3 P0 + 4 P1 + 2 P2，均已在上方台账逐项复核）</summary>

### 首轮需求—设计—验证映射核查（摘要）

| 需求/AC | 设计对应 | 首轮代码基线核验状态 | 复评后状态 |
| --- | --- | --- | --- |
| FR-01/02, AC-01（B2B 检索与 944 清洗） | `MapLeadProspectService` + `cleanProspectPois` | 首轮失配（P0-2） | 已修复 |
| FR-03, AC-02（SVG 扫街弹窗） | `planMapSweepRoute` + `MapRoutePlannerModal` | 已核验可行（P2-1） | 已优化 |
| FR-04/12, AC-03（入 944 + `/crm` 视角 + 刷新不复活） | `batchImportLeads` + `viewFilter` | 首轮失配（P0-3、P1-1、P1-2） | P0-3/P1-2 已修复；P1-1 按 R2-P1-2 补齐落点 |
| FR-05, AC-04（单店摸底） | `map_prospect_inspect_store` | 首轮待明确（P0-1） | 已明确复用 `ASYNC_HANDS` + `open_web` |
| FR-06/07/10, AC-05/06（C 端 POI 体检与竞品雷达） | `MapPoiRadarService` + 替换 934 | 首轮失配（P0-1、P1-2） | 已改为方案 A+B 两段式；按 R2-P1-1 对齐回执队列 |
| FR-09/13, AC-07（TRIAL 首探、预检、24h 缓存） | `map_quota_ledgers` + `MapProviderRouter` | 首轮风险（P1-3、P1-4） | 已修复 |
| FR-11, AC-08（946 定期商圈巡检） | `MAP_DISTRICT_PATROL` | 首轮遗漏门禁（P1-2） | 已修复 |
| NFR-03, AC-09（双 UI 门禁与离线审计） | T6/T7 门禁与画廊登记 | 已对齐 `12-ui-gate` 与 `a2ui-actions` | 通过 |

### 首轮主要发现摘要

- **P0-1**：原方案假设在同步接口内直调桌面端核验大众点评/抖音门店评价页，但真实代码无大众点评驱动且现有驱动为异步 `ASYNC_HANDS`。
- **P0-2**：原方案假设 `leads` 表可查明文电话集合，但真实 `leads` 表仅存 `phoneCiphertext` 与租户加盐 HMAC `phoneHash`。
- **P0-3**：原方案将地图元数据写入 `metadataJson`，但 `LeadListItemDto` / `LeadDetailDto` 未透出，阻塞 `/crm` 与详情弹窗验收。
- **P1-1**：`map_lead_radar` 缺少 `card/state_updated` 持久化同步，刷新工作台后按钮会复活。
- **P1-2**：T4 目标路径偏差，且遗漏 946 创建期套餐门禁、934 旧版 `TRIAL` 硬拦截移除与 `crm_leads.allowedQueryKeys` 白名单。
- **P1-3**：配额只读预检与末尾扣减间存在并发穿透窗口。
- **P1-4**：`Promise.race` + `setTimeout` 泄漏且未中止底层 `fetch`；缓存键缺 `providerGroup` 且 `<3000m` 折算 `3000m` 会串大半径结果。
- **P2-1**：50 家全量双话术内联 A2UI Props 易膨胀溢出 COS。
- **P2-2**：跨 6 子系统联动的端到端业务验收用例尚未独立规划。

</details>
