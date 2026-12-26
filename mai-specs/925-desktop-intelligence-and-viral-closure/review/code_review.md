# Feature 925 代码评审报告（Code Review · 第 2 轮复评）

> **评审对象**：Feature 925（桌面执行端智能调度底座与公域内容情报回采闭环）
> **有效需求来源**：[spec/PRD.md](../spec/PRD.md)（FR-01 ~ FR-12、UI-01 ~ UI-05、BR-01 ~ BR-07、AC-01 ~ AC-08）
> **技术方案与设计评审依据**：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)、[review/design_review.md](design_review.md)（含放行条件 R2-P1-1 / R2-P2-1）
> **评审日期**：2026-12-26（第 2 轮复评）
> **总体结论**：**建议合并（第 1 轮全部 1 项 P0、3 项 P1 及 3 项 P2 均已修复关闭并通过单元、真机 PG+Redis 集成、全量类型检查与静态门禁复验）**

---

## 1. 总体结论

**结论：建议合并。**

第 1 轮代码评审识别的 **4 项阻断缺陷（P0-1、P1-1、P1-2、P1-3）** 与 **3 项 P2 建议（P2-1、P2-2、P2-3）** 已全部完成最小有效修复并补齐自动化回归测试：
- **P0-1 已关闭**：`desktop_content_search` 降级 `open_web`（博查）已接入 `ToolBillingGatePort`，经 `worker-app.ts` 注入 `runtimeBridge.toolBillingGate`，严格执行 `tool.web_search.bocha` 预冻结（`holdCredits`）→ 搜索 → 提交（`commitHold`）/ 失败释放（`releaseHold`），余额不足时最前置拦截（符合 BR-03）。
- **P1-1 已关闭**：`job-worker` 结算器已拦截 `riskCircuitOpen: true` 与 `degraded: true`，早退跳过而不向 `viralRoiService.ingestMetricsSnapshot` 写入全 `null` 快照（符合 BR-05、AC-07）。
- **P1-2 已关闭**：`detectContentIntelPlatformFromUrl` 已改为严格域名后缀匹配 `host === domain || host.endsWith('.' + domain)`，拦截伪造子串域名。
- **P1-3 已关闭**：`desktop_content_search` 与 `desktop_geo_probe` 均在 `STORE_FROZEN` 时立即早退（`desktop_geo_probe` 先回补频控），返回 `mode: 'UNAVAILABLE'` 与停用说明且隐藏绑定引导（符合 BR-01）。
- **P2-1 / P2-2 / P2-3 已全部关闭**：修复空 `scopePool` 误报 `ALL_OFFLINE`；补齐四大平台最小化 DOM 兜底及解析缺失 `degraded: true` 标记；补齐 `GeoRealtimeProbeCard` WAI-ARIA `tabpanel`/`aria-controls`/`aria-labelledby` 与键盘方向键切换、外链 `focus-visible` 焦点环、`ViralRoiPanel` 权限文案区分，以及画廊新增 `DesktopIntelCardsSpecimen.tsx` 全态预览样例。

---

## 2. 范围、基线与验证证据

### 2.1 比较基线与范围

- **Git 分支与基线 HEAD**：`main` @ `56663461e392bc1fa2ba0c7dcc86c7163b30f035`
- **工作区变更指纹**（`git diff -- apps/ packages/ | shasum -a 256`）：`2246353e4f0681e7`（第 1 轮为 `77e4eaa4035308ca`）
- **第 2 轮增量修改范围**：
  - 源码：`packages/shared/src/a2ui-catalog.ts`、`apps/agent-worker/src/system-packs/open-desktop-intel.tools.ts`、`apps/agent-worker/src/system-packs/open-desktop.cards.ts`、`apps/agent-worker/src/system-packs/open-desktop.pack.ts`、`apps/agent-worker/src/system-packs/index.ts`、`apps/agent-worker/src/worker-app.ts`、`apps/job-worker/src/viral-desktop-settled.handler.ts`、`packages/core-domains/src/agent-ops/desktop-slot-selector.ts`、`apps/desktop-agent/src/drivers/viral-metrics-collect.driver.ts`、`packages/ui/src/ai/geo-realtime-probe-card.tsx`、`packages/ui/src/ai/public-content-intel-card.tsx`、`packages/ui/src/ai/content-inspect-card.tsx`、`apps/web-merchant/src/pages/viral/ViralRoiPanel.tsx`、`apps/web-admin/src/gallery/sections/AiTeamSection.tsx`
  - 新增：`apps/web-admin/src/gallery/sections/DesktopIntelCardsSpecimen.tsx`
  - 测试补齐：`open-desktop.pack.test.ts`、`viral-desktop-settled.pg-redis.integration.test.ts`、`desktop-slot-selector.pg-redis.integration.test.ts`、`intel-drivers.test.ts`、`desktop-intel-cards.test.tsx`
- **明确排除的无关工作区文件**：`mai-specs/929-*`、`mai-specs/921-*` ~ `924-*`、`mai-specs/ROADMAP.md`。

### 2.2 验收标准（AC）与验证证据矩阵

| 验收项 | 实现位置 | 自动化/静态证据 | 第 2 轮复评结论 |
|---|---|---|---|
| **AC-01** 实时在线感知与自动选槽 | `desktop-slot-selector.ts`、`sys-overview.pack.ts`、`desktop-hands-store.adapter.ts` | 真机 PG+Redis 集成测试通过（含冻结早退与空槽位返回 `NO_PLATFORM_SLOT`） | **通过** |
| **AC-02** 抗脆采集底座与风控熔断 | `intel-capture-kit.ts`、`slot-manager.ts`、`content-search/inspect.driver.ts`、`viral-metrics-collect.driver.ts` | `intel-drivers.test.ts` 通过（6/6，含 DOM 兜底与全空 `degraded: true`） | **通过**（外网真机页面见第 4 节业务验收提示） |
| **AC-03** 彻底消除 `open_web` mock | `apps/agent-worker/src/infra/web-search/index.ts`、`config/env.ts` | `open-web.pack.test.ts` 通过（4/4） | **通过** |
| **AC-04** 对话流搜爆款/深挖/0 额外工具费 | `open-desktop-intel.tools.ts`、`open-desktop.cards.ts`、`desktop-wss-handlers.ts`、`public-content-intel-card.tsx`、`content-inspect-card.tsx` | `open-desktop.pack.test.ts`（8/8，含博查计费 Hold/Commit/Release 与伪造域名拦截）、`desktop-intel-cards.test.tsx`（3/3） | **通过** |
| **AC-05** 未绑端/离线平滑降级与引导 | `open-desktop-intel.tools.ts`、`public-content-intel-card.tsx`、`geo-realtime-probe-card.tsx` | `open-desktop.pack.test.ts`（含 `STORE_FROZEN` 早退与博查余额不足拦截） | **通过** |
| **AC-06** 即兴 AI 搜店实测与 GEO 闭环 | `geo-probe-batch.driver.ts`、`geo-realtime-match.ts`、`desktop-intel-cards.ts`、`geo-realtime-probe-card.tsx` | `geo-realtime-match.test.ts`（2/2）、`intel-drivers.test.ts`、`open-desktop.pack.test.ts`、`desktop-intel-cards.test.tsx`（含 Tab ARIA 与键盘切换） | **通过** |
| **AC-07** 931 对标巡检与四大平台回采 | `viral/adapters.ts`、`viral.repository.ts`、`viral-benchmark-sweep/metrics-collect.driver.ts`、`viral-desktop-settled.handler.ts` | 真机 PG+Redis 集成测试通过（含 7 天 peers 评分、强风控熔断与解析降级跳过） | **通过** |
| **AC-08** `/viral` 方案 A 与双 UI 门禁 | `ViralCenterPage.tsx`、`ViralRoiPanel.tsx`、`WorkbenchPage.tsx`、`DesktopIntelCardsSpecimen.tsx`、`gallery/registry.ts` | `pnpm check:constraints` 全绿（30/30）、8 包 `typecheck` 全绿、双 UI Skill 离线复核通过 | **通过** |

### 2.3 第 2 轮已执行命令与结果

| 检查项 | 命令（工作目录：仓库根） | 退出码 | 观察结果 |
|---|---|---|---|
| 静态工程与 UI 门禁 | `pnpm check:constraints` | `0` | L3 约束（SQL 64 / TS 1902 / UI 782）与 30 项治理/UI/租户隔离测试全绿 |
| 925 单元测试套件 | `pnpm --filter @lingshu/shared exec vitest run src/desktop-intel.test.ts && pnpm --filter @lingshu/core-domains exec vitest run src/geo/domain/geo-realtime-match.test.ts && pnpm --filter @lingshu/agent-worker exec vitest run src/system-packs/open-desktop.pack.test.ts src/system-packs/open-web.pack.test.ts src/system-packs/open-media.pack.test.ts && pnpm --filter @lingshu/desktop-agent exec vitest run src/drivers/intel-drivers.test.ts && pnpm --filter @lingshu/ui exec vitest run src/ai/desktop-intel-cards.test.tsx` | `0` | 7 个测试文件共 29 个用例全部通过（较第 1 轮新增 3 组专项用例与多条断言） |
| 本地真机 PG + Redis 集成测试 | `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/core-domains exec vitest run src/agent-ops/desktop-slot-selector.pg-redis.integration.test.ts && ... pnpm --filter @lingshu/job-worker exec vitest run src/viral-desktop-settled.pg-redis.integration.test.ts` | `0` | 2 套真机 PG + Redis 集成测试全部通过，测试数据零残留 |
| 受影响 8 包全量类型检查与构建 | `pnpm --filter @lingshu/shared build && pnpm --filter @lingshu/core-domains build && pnpm --filter @lingshu/ui build && pnpm --filter @lingshu/shared --filter @lingshu/core-domains --filter @lingshu/ui --filter @lingshu/agent-worker --filter @lingshu/job-worker --filter @lingshu/desktop-agent --filter @lingshu/web-merchant --filter @lingshu/web-admin typecheck` | `0` | 全部 8 个工作区包 `tsc --noEmit` 零错误通过 |

---

## 3. 发现关闭复核清单

| 编号 | 级别 | 复核状态 | 修复位置与关闭依据 |
|---|---|---|---|
| **P0-1** | P0 | **已关闭** | [open-desktop-intel.tools.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/open-desktop-intel.tools.ts#L146-L234)、[worker-app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/worker-app.ts#L1090-L1150)：降级 `open_web` 已接入 `toolBillingGate` 执行 `tool.web_search.bocha` Hold/Commit/Release，并由 `open-desktop.pack.test.ts` 验证成功提交、失败释放与余额不足拦截。 |
| **P1-1** | P1 | **已关闭** | [viral-desktop-settled.handler.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/viral-desktop-settled.handler.ts#L59-L69)、[viral-desktop-settled.handler.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/viral-desktop-settled.handler.ts#L204-L210)：识别 `riskCircuitOpen` 与 `degraded` 早退跳过，已由真机 PG 集成测试复验。 |
| **P1-2** | P1 | **已关闭** | [open-desktop.cards.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/open-desktop.cards.ts#L90-L106)：改为 `matchDomain` 严格后缀匹配，已由 `open-desktop.pack.test.ts` 验证伪造域名被拒、合法子域放行。 |
| **P1-3** | P1 | **已关闭** | [open-desktop-intel.tools.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/open-desktop-intel.tools.ts#L129-L143)、[open-desktop-intel.tools.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/system-packs/open-desktop-intel.tools.ts#L425-L441)、[a2ui-catalog.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/a2ui-catalog.ts#L645)：两处工具均拦截 `STORE_FROZEN` 并返回 `UNAVAILABLE`（`desktop_geo_probe` 先回补频控），已由单测复验。 |
| **P2-1** | P2 | **已关闭** | [desktop-slot-selector.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/agent-ops/desktop-slot-selector.ts#L292-L300)：校验 `scopePool.length > 0` 与 `onlineSlots.length > 0`，已由真机 PG+Redis 集成测试验证返回 `NO_PLATFORM_SLOT`。 |
| **P2-2** | P2 | **已关闭** | [viral-metrics-collect.driver.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/desktop-agent/src/drivers/viral-metrics-collect.driver.ts#L194-L270)：补齐四大平台最小化 DOM 兜底读取与全空 `degraded: true` 标记，已由 `intel-drivers.test.ts` 与 `tsc --noEmit` 复验。 |
| **P2-3** | P2 | **已关闭** | [geo-realtime-probe-card.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/geo-realtime-probe-card.tsx#L32-L163)（补全 `tabpanel`/ARIA/键盘方向键）、[public-content-intel-card.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/public-content-intel-card.tsx#L82) 与 [content-inspect-card.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/ui/src/ai/content-inspect-card.tsx#L54)（外链 `focus-visible`）、[ViralRoiPanel.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/viral/ViralRoiPanel.tsx#L83-L100)（区分“已停采”与“无刷新权限”）、[DesktopIntelCardsSpecimen.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/gallery/sections/DesktopIntelCardsSpecimen.tsx)（画廊全态样例）。 |

第 2 轮复评未发现新增 P0/P1 缺陷。

---

## 4. 待验证事项与业务验收提示

| 类型 | 待验证项 | 影响范围 | 完成条件 |
|---|---|---|---|
| **业务验收提示（非代码合并阻断）** | 外网真实平台页面（抖音/小红书/知乎站内搜索与深挖、视频号创作者后台回采、豆包/DeepSeek/元宝真机实测）的抗脆采集、`NEED_HUMAN` 人工接管、强风控冷却及工作台 390px 窄窗与刷新回放折叠态端到端走查 | AC-02, AC-04, AC-06, AC-07, AC-08 | 由编排者或研发在联调/提测环境按需安排 `my-create-test-plan` 执行真机业务验收 |

---

## 5. 其他建议（非阻断）

- `packages/core-domains/src/agent-ops/desktop-slot-selector.ts` 与 `apps/agent-worker/src/system-packs/open-desktop-intel.tools.ts` 略超宪章单文件 ≤ 300 行建议线，后续演进时可按职责拆出子工具文件。
- `pnpm check:constraints` 提示的非阻断 `[待评审] [R1]` 空 catch（如 `desktop-pack-dispatcher.adapter.ts:271`）可在后续可观测性治理时补充 debug/warn 日志。
