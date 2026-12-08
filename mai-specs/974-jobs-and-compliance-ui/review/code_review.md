# 代码评审报告：Feature 974（任务队列与全域合规双端前端工作台）

> 评审范围：Feature 974 工作区累计变更 | 基线提交：`main @ 66836c89a703eb2e7a6bc82e6cedd087f293895c` | 有效需求来源：[spec/PRD.md](../spec/PRD.md)（AC-01 ~ AC-12）+ [design/TECH_DESIGN.md](../design/TECH_DESIGN.md) | 复评日期：2026-12-08（第 2 轮复评）

## 1. 总体结论

**结论：建议合并（第 1 轮全部 P0 / P1 缺陷及 4 项 P2 审计建议均已修复并完成复测，零阻断项）**

- **复评关闭摘要**：
  - **CR-01（P0 · 已关闭）**：`packages/shared/src/compliance.ts` 已升级为 `z.string().datetime({ offset: true })`，商家端 `TenantEntryDrawer.tsx` 与 `CompliancePlaygroundTab.tsx` 已统一通过 `datetime-helpers.ts` 按东八区计算并序列化为标准 UTC `Z` 字符串；共享契约单测、前端 helper 单测及后端真机 PG + Redis 集成测试均已补齐并通过。
  - **CR-02（P1 · 已关闭）**：`QueueJobsTab.tsx`、`SchedulersTab.tsx`、`DlqTab.tsx` 均已将加载函数参数化为 `load*(silent = false)`，仅在筛选/翻页或首次加载时展示骨架屏与错误 Toast，`refreshTick` 自动轮询期间静默刷新不闪烁、瞬时失败不弹 Toast 且保留现有行；已补齐 `QueueJobsTab.test.tsx` 单测验证。
  - **4 项 P2（已关闭）**：`TenantWhitelistsTab.tsx` 省略号统一为 `…`、`AdminJobsPage.tsx` 轮询状态徽标补充 `aria-live="polite" aria-atomic="true"`、`CompliancePlaygroundTab.tsx` 表单标签去研发化为纯中文、`LocalFilePicker` 触发区升级为语义化 `<button type="button">`。
- **非阻断注记**：全量自动化门禁（`pnpm check:constraints`、`pnpm typecheck`、9 文件 40 用例定向单测、真机 PG + Redis 合规集成测试 3/3）均全绿通过；尚未在浏览器启动双端 Dev Server 做人工点击走查，详见第 5 节。

## 2. 范围与证据

### 2.1 比较基线与变更范围

- **Git 基线**：`HEAD = 66836c89a703eb2e7a6bc82e6cedd087f293895c`（`main`），staged 为空，评审覆盖全部与 974 相关的 unstaged 修改与 untracked 新增文件：
  - **共享契约与标签（5 文件）**：`packages/shared/src/{compliance.ts,index.ts,jobs-labels.ts,compliance-labels.ts,jobs-compliance-labels.test.ts}`
  - **后端增量 CHG-03 + DR-01 + CR-01 回归（7 文件）**：`packages/core-domains/src/file/file-query.port.ts`、`packages/db/src/repositories/compliance-platform.repository.ts`、`apps/api/src/app.ts`、`apps/api/src/modules/compliance/{admin-compliance.routes.ts,merchant-compliance.routes.ts,compliance-admin.service.ts,compliance.pg-redis.integration.test.ts}`
  - **UI 原语与画廊（7 文件）**：`packages/ui/src/{index.tsx,local-file-picker.tsx,local-file-picker.test.tsx,text-mark.tsx,text-mark.test.tsx}`、`apps/web-admin/src/gallery/{registry.ts,sections/ControlSection.tsx}`
  - **管理端 `/jobs` 与 `/compliance`（24 文件）**：`apps/web-admin/src/{App.tsx,router/routes.tsx,api/jobs-api.ts,api/compliance-api.ts}`、`apps/web-admin/src/pages/jobs/*`（含 `QueueJobsTab.test.tsx`）、`apps/web-admin/src/pages/compliance/*`
  - **商家端 `/settings/compliance`（15 文件）**：`apps/web-merchant/src/{App.tsx,App.test.tsx,router/routes.tsx,pages/SettingsLayout.tsx,pages/kyb/use-file-upload.ts,hooks/use-file-upload.ts,api/compliance-api.ts}`、`apps/web-merchant/src/pages/compliance/*`（含 `datetime-helpers.ts` 与 `datetime-helpers.test.ts`）
- **工作区无关改动（本次不纳入，提交 974 时请勿混入）**：`.agents/rules/AGENTS.md`、`mai-specs/ROADMAP.md`、`.cursor/settings.json`、`mai-specs/973-knowledge-base-ui/`。
- **检查限制**：未在浏览器中启动前端 Dev Server 进行人工点击走查，前端页面行为基于静态代码审查 + 组件/纯函数单元测试 + 后端真机 PG + Redis 集成测试结果判定。

### 2.2 已执行自动化检查与测试（第 2 轮复评实测）

| 检查项 | 命令 | 退出码 | 实测结果 |
|---|---|---|---|
| 工程与 UI 约束门禁（L3 + U1–U5） | `pnpm check:constraints` | `0` | 全绿通过（SQL: 16, TS: 636, UI: 286；14/14 规则单测通过；UI 规范通过） |
| 全仓类型检查 | `pnpm typecheck` | `0` | 22/22 Turbo 任务通过 |
| 974 定向单元测试（4 包） | `vitest run`（`jobs-compliance-labels`, `local-file-picker`, `text-mark`, `use-polling`, `QueueJobsTab`, `csv-word-parser`, `highlight-segments`, `datetime-helpers`, `web-merchant/App`） | `0` | 9 文件 40/40 用例全绿通过 |
| 后端真机 PG + Redis 合规集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run src/modules/compliance/compliance.pg-redis.integration.test.ts` | `0` | 3/3 用例全绿（含 CHG-03 200/403/404 审计、DR-01 `?isActive=false` 与 CR-01 `+08:00`/`Z` 回归） |

### 2.3 验收标准（AC-01 ~ AC-12）覆盖矩阵

| AC | 核心范围 | 实现与验证状态 | 备注 / 缺口 |
|---|---|---|---|
| AC-01 | 管理端 `/jobs` 权限校准、队列观测与暂停恢复 | 单元测试通过 + 静态通过 | 权限/卡片/确认弹窗/轮询 Hook 与 `QueueJobsTab` 静默轮询单测完备（CR-02 已关闭） |
| AC-02 | 管理端 `/jobs` 任务检索、640px 抽屉与失败重试 | 单元测试通过 + 静态通过 | 结构化信封 + Accordion 折叠，无裸 JSON；`QueueJobsTab` 静默轮询已单测覆盖 |
| AC-03 | 管理端 `/jobs` 定时守护任务动态列表与手动触发 | 静态通过 | `batchSize` 1–500 与 `TenantIdSchema` 校验完备；已接入静默轮询 |
| AC-04 | 管理端 `/jobs` DLQ 单队列分段、50 条批量重放与删除 | 静态通过 | 50 条上限、切队列/翻页清空勾选、部分失败明细表与静默轮询均符合 BR-04 / NFR-04 |
| AC-05 | 管理端 `/compliance` 权限校准与平台词库 Master-Detail | 后端真机通过 + 前端静态通过 | 路由校准至 `admin.compliance.manage`，DR-01 后端已真机通过 |
| AC-06 | 管理端 `/compliance` CSV/文本双模式批量导入 | 单元测试通过 | `csv-word-parser.test.ts`（6 用例）覆盖 BOM、未闭合引号、布尔列、中文别名、>1000 行 |
| AC-07 | 管理端 `/compliance` 白名单巡检、CHG-03 预览与撤回 | 后端真机通过 + 前端静态通过 | 后端 200/403/404 与审计落库真机验证通过；前端三态逻辑符合 BR-07 |
| AC-08 | 管理端 `/compliance` 改写进化候选审批 | 静态通过 | 采纳率、Wilson 分、租户数脱敏呈现符合 BR-08 |
| AC-09 | 商家端 `/settings/compliance` 权限与企业黑/白名单 | **单元测试 + 后端真机通过** | CR-01 已修复，`expiresAt` 东八区序列化与后端 `+08:00`/`Z` 兼容已全链路复测通过 |
| AC-10 | 商家端东八区触达时段校验与 AI 标识只读规范 | 静态通过 | 15 分钟步进覆盖 `00:00–23:45`，红线校验与 4 档只读卡片符合 BR-11 |
| AC-11 | 商家端全宽双栏检测高亮与改写反馈 | **单元测试 + 后端真机通过** | CR-01 已修复，`scheduledAt` 按东八区当日计算并序列化为 UTC `Z`，表单文案已去研发化 |
| AC-12 | UI 门禁与 `web-design-guidelines` 离线审计 | **全绿通过** | `check:constraints` 全绿；双 UI Skill 逐行审计 P0/P1/P2 全部清零 |

## 3. 关键发现与关闭记录

> 当前无未关闭的 P0 / P1 阻断项。以下记录第 1 轮发现的关闭证据：

### [P0 · 已关闭] CR-01：商家端白名单 `expiresAt` 与试跑 `scheduledAt` 发送 `+08:00` 偏移量，被 Zod `z.string().datetime()` 拒绝

- **修复位置**：
  - [compliance.ts:170](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/compliance.ts#L170)、[compliance.ts:300](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/compliance.ts#L300)、[compliance.ts:311](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/compliance.ts#L311)：升级为 `z.string().datetime({ offset: true })`
  - [datetime-helpers.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/compliance/datetime-helpers.ts)：新增东八区日期与当日时间 UTC `Z` 序列化纯函数
  - [TenantEntryDrawer.tsx:100](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/compliance/TenantEntryDrawer.tsx#L100)、[TenantEntryDrawer.tsx:148](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/compliance/TenantEntryDrawer.tsx#L148)：使用 `isoToAsiaShanghaiDateOnly` / `dateOnlyToAsiaShanghaiEndOfDayIso`
  - [CompliancePlaygroundTab.tsx:108](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/compliance/CompliancePlaygroundTab.tsx#L108)：使用 `timeToAsiaShanghaiTodayIso`
- **复核证据**：
  - [jobs-compliance-labels.test.ts:100-124](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/jobs-compliance-labels.test.ts#L100-L124)：验证 3 个 Schema 同时接受 `Z` 与 `+08:00` 并拒绝非法格式（通过）
  - [datetime-helpers.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/compliance/datetime-helpers.test.ts)：3 用例覆盖跨 UTC 日界线与 Zod 契约联验（通过）
  - [compliance.pg-redis.integration.test.ts:833-874](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/compliance/compliance.pg-redis.integration.test.ts#L833-L874)：真机 PG + Redis 验证白名单 `PATCH expiresAt` 与试跑 `POST /check scheduledAt` 传入 `+08:00` 与 `Z` 均返回 200 且 `scheduleCheck.allowed` 准确（通过）

### [P1 · 已关闭] CR-02：管理端 `/jobs` 自动轮询触发子 Tab 表格整表闪烁骨架屏与静默报错弹 Toast

- **修复位置**：
  - [QueueJobsTab.tsx:74-105](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/jobs/QueueJobsTab.tsx#L74-L105)
  - [SchedulersTab.tsx:54-81](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/jobs/SchedulersTab.tsx#L54-L81)
  - [DlqTab.tsx:75-106](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/jobs/DlqTab.tsx#L75-L106)
- **复核证据**：
  - [QueueJobsTab.test.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/jobs/QueueJobsTab.test.tsx)：实测 `refreshTick` 递增挂起期间数据行保持可见（无骨架屏替换），静默失败时保留现有行且不调用 `handleAdminApiError` 弹 Toast（通过）

## 4. 双 UI Skill 离线逐行审计（`lingshu-ui-ux` + `web-design-guidelines` · 第 2 轮复核）

- **`lingshu-ui-ux` v4 核查**：零紫粉、零原生表单/按钮控件、零颜色/字阶/圆角/阴影硬编码（U1–U4）、新增 `@lingshu/ui` 原语已登记画廊（U5）、宽表操作列均 `sticky: 'right'`、主操作显式 `variant="primary"`（AI 改写 `variant="ai"`）、详情抽屉无裸 `JSON.stringify`、表单标签已完全去研发化——全部达标。
- **`web-design-guidelines` 离线逐行审计（P0/P1/P2 全部清零）**：

```text
## apps/web-admin/src/pages/compliance/TenantWhitelistsTab.tsx
✓ pass（第 81 行已修正为 "tn_01j…"）

## apps/web-admin/src/pages/jobs/AdminJobsPage.tsx
✓ pass（第 117-123 行轮询状态徽标已包裹 aria-live="polite" aria-atomic="true"）

## apps/web-admin/src/pages/jobs/{QueueJobsTab,SchedulersTab,DlqTab}.tsx
✓ pass（静默轮询不闪烁、不打断用户操作）

## apps/web-merchant/src/pages/compliance/CompliancePlaygroundTab.tsx
✓ pass（第 273/283/294 行已去研发化为纯中文标签「标题」「正文」「话题标签（逗号或换行分隔）」）

## packages/ui/src/local-file-picker.tsx
✓ pass（第 119-145 行已升级为语义化 <button type="button">，保留 focus-visible 焦点环与拖拽支持）
```

## 5. 待验证事项与测试缺口

1. **[建议 · 业务验收缺口]** 3 个新增工作台页面已完成纯函数/组件单测与后端真机 PG + Redis 集成测试，尚未在本地浏览器启动全套进程（`apps/api` + `apps/job-worker` + `web-admin` + `web-merchant`）进行端到端视觉与点击走查；可在合并或上线前按需抽查。
2. **[注记 · 历史存量无关失败]** 全量测试误触发时观察到 3 处与 974 无关的历史测试失败（`packages/shared/src/model-runtime.test.ts`、`apps/api/test/catalog-pricing.routes.integration.test.ts`、`apps/api/src/modules/kyb/kyb.pg-redis.integration.test.ts`），均不属本次变更引入，不阻塞 974。

## 6. 其他非阻断建议（P2）

- **文件体量控制**：`PlatformDictionariesTab.tsx`（478 行）、`PlaygroundResultPanel.tsx`（430 行）、`TenantEntriesTab.tsx`（420 行）、`DlqTab.tsx`（413 行）、`TenantEntryDrawer.tsx`（381 行）等文件超过 300 行建议上限（U6 提示），后续迭代时可将列定义与子弹窗状态继续下沉。
- **提交卫生**：974 结项执行本地 commit 时，请仅暂存 974 相关文件，排除工作区中的 `.agents/rules/AGENTS.md`、`mai-specs/ROADMAP.md`、`.cursor/settings.json` 与 `mai-specs/973-knowledge-base-ui/`。
