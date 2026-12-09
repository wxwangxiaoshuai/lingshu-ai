# Feature 973 代码审查报告（企业级知识库双端前端工作台）

> 初审日期：2026-12-09 | **复评日期：2026-12-09（Round 2）** | Feature：`mai-specs/973-knowledge-base-ui` | 有效需求来源：[PRD.md](../spec/PRD.md) + 会话补充确认（2026-12-09 Q&A JSON 模板下载） | 参考设计：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 个人偏好记忆：已尝试读取（`memory recall --scene code-review`，结果为空）

---

## 1. 总体结论

**结论：建议合并（Approve — 无阻断合并项；上线前按 V-04 完成浏览器实机走查）**

- **复评关闭情况**：Round 1 识别的 **2 项 P0、6 项 P1、1 项 P2（`pg` 单连接并发弃用）及全部双 UI 门禁违规项已 100% 修复并复验通过**，CHG-03 自动化测试（`file-scene-policy.test.ts` + `admin-file.routes.test.ts`）已补齐并通过。
- **核心验证结果**：
  - 全仓工程与 UI 约束门禁 `pnpm check:constraints` 全绿（SQL: 16 / TS: 669 / UI: 314；T1/T2、U1–U5、UI 规范校验全过）。
  - 全仓类型检查 `pnpm typecheck` 全绿（22/22 Turbo 任务成功）。
  - 双端生产构建 `@lingshu/shared` + `web-merchant`（2.32s）+ `web-admin`（2.79s）均退出码 0。
  - 真机 PG16 + Redis 集成测试 `kb-foundation.pg-redis.integration.test.ts` 连续 2 轮全绿，`kb-http-auth-and-freeze.pg-redis.integration.test.ts` 全绿，零脏数据残留。
  - 全部 973 相关单测（共享层 4/4、UI 94/94、CHG-03 6/6、商家端 5/5、管理端 11/11）全绿。

---

## 2. 审查范围、基线与验证证据

### 2.1 比较基线与工作区状态

- **Git 基线**：`HEAD = 879a7a0`（`main`），审查对象为当前工作区全部与 Feature 973 相关的已修改文件与新增未跟踪文件。
- **Round 2 新增/修复文件**：
  - 后端与共享层：[ids.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/ids.ts)、[kb.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/kb.repository.ts)、[kb-foundation.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/kb-foundation.pg-redis.integration.test.ts)、[file-scene-policy.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/file/file-scene-policy.test.ts)（新增）、[admin-file.routes.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/file/admin-file.routes.test.ts)（新增）。
  - 商家端前端：[KbDocumentsPanel.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbDocumentsPanel.tsx)、[KbQaPanel.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbQaPanel.tsx)、[KbPlatformCatalogTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbPlatformCatalogTab.tsx)、[KbFormModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbFormModal.tsx)、[KbChunksDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbChunksDrawer.tsx)、[KbSandboxTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbSandboxTab.tsx)、[KbAnalyticsTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbAnalyticsTab.tsx)、[KbQaBatchDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbQaBatchDrawer.tsx)。
  - 管理端前端：[AdminTenantOpsTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/kb/components/AdminTenantOpsTab.tsx)、[AdminPlatformKbTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/kb/components/AdminPlatformKbTab.tsx)、[AdminReindexDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/kb/components/AdminReindexDrawer.tsx)、[AdminPlatformUploadDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/kb/components/AdminPlatformUploadDrawer.tsx)。
- **工作区无关改动提醒**：暂存区仍存在 2 个与 973 无关的删除文件（`D mai-specs/983-admin-catalog-pricing-ui/BRIEF.md`、`D mai-specs/983-admin-catalog-pricing-ui/context/_INDEX.md`），提交 973 时请勿纳入。

### 2.2 Round 2 复验命令与结果

| 检查项 | 命令 | 退出码 | 结果与观察 |
|---|---|---|---|
| 工程约束与 UI 门禁 | `pnpm check:constraints` | **0** | 通过（L3 SQL:16 / TS:669 / UI:314；T1/T2 & U1–U5 & UI 规范全绿；U6 仅提示） |
| 全仓类型检查 | `pnpm typecheck` | **0** | 通过（22/22 Turbo 任务成功） |
| 双端生产构建（含 shared） | `pnpm --filter @lingshu/shared build && pnpm --filter @lingshu/web-merchant build && pnpm --filter @lingshu/web-admin build` | **0** | 全部通过（`web-merchant` 2.32s，`web-admin` 2.79s） |
| 共享层单测 | `pnpm --filter @lingshu/shared exec vitest run src/kb-labels.test.ts` | **0** | 4/4 通过 |
| CHG-03 文件策略单测 | `pnpm --filter @lingshu/core-domains exec vitest run src/file/file-scene-policy.test.ts` | **0** | 3/3 通过（覆盖 `requiredPermissions` 放行、`store_operator` 403、`SERVER_ONLY` 403） |
| CHG-03 管理端路由测试 | `pnpm --filter @lingshu/api exec vitest run src/modules/file/admin-file.routes.test.ts` | **0** | 3/3 通过（覆盖 `kb/document`、`kb/image` 绑定 `PLATFORM_TENANT_ID`、非白名单 403、confirm 鉴权） |
| UI 组件单测 | `pnpm --filter @lingshu/ui test -- src/file-uploader.test.tsx` | **0** | 全包 14 文件 94/94 通过（含 `file-uploader.test.tsx` 8/8） |
| 商家端单测 | `pnpm --filter @lingshu/web-merchant test --run src/pages/knowledge/kb-permissions.test.ts` | **0** | 5/5 通过 |
| 管理端单测 | `pnpm --filter @lingshu/web-admin test --run src/pages/kb/kb-admin-helpers.test.ts src/App.test.tsx` | **0** | 11/11 通过 |
| 后端 PG+Redis 核心集成测试（连续 2 次） | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/kb exec vitest run src/kb-foundation.pg-redis.integration.test.ts`（×2） | **0** | 连续 2 轮均通过（1367ms / 1542ms），无 `uq_tenants_active_name` 冲突，零残留 |
| 后端 PG+Redis HTTP 权限与冻结集成测试 | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run src/modules/kb/kb-http-auth-and-freeze.pg-redis.integration.test.ts` | **0** | 1/1 通过（860ms） |

### 2.3 验收条件（AC-01 ~ AC-11）覆盖核对

| AC | 复评状态 | 证据说明 |
|---|---|---|
| AC-01（商家端路由/权限/单多店） | **通过（待浏览器实测走查）** | 权限矩阵单测通过；`KbFormModal` 已接入 `isBillingBlockError` 配额超限 `/settings/billing` 引导 |
| AC-02（多源入库与 4s 轮询） | **通过** | `KbUploadDrawer` 与 `useKbSilentPolling` 完整；`KbDocumentsPanel` 陈旧闭包已修复 |
| AC-03（覆盖/重试/拦截/删除） | **通过** | `handleDownload`/`handleRetry` 经 `useCallback` 绑定最新 `kb.id`/`page`/`fetchDocs` |
| AC-04（Q&A 批量/切片微调） | **通过** | `KbQaPanel` 陈旧闭包已修，`KbChunksDrawer` 已补算力降级跳转（P2-2 单条配图为非阻断建议） |
| AC-05（平台行业库挂载/卸载） | **通过** | `KbPlatformCatalogTab` 取消挂载已接入 `AlertDialog` 二次确认 |
| AC-06（带图溯源召回沙箱） | **通过** | 已补齐最低相关度阈值（0–1，默认 0.25）、智能重排开关（默认开启）及 `hit.sectionPath` 展示 |
| AC-07（效果洞察与零命中转 Q&A） | **通过** | 4 项指标（含 P95）、双栏榜单、`sourceChannel: 'zero_hit_convert'`、`variant="text"` 均对齐 |
| AC-08（管理端官方库与 CHG-02/03） | **通过** | 异步 `.catch` 补全、裸枚举已移除、CHG-03 自动化测试 6/6 全绿 |
| AC-09（跨租户脱敏运维与隐私红线） | **通过** | `AdminTenantOpsTab` 翻页/筛选陈旧闭包已修，PG+Redis 集成测试连续 2 轮全绿 |
| AC-10（平滑 Re-index 与任务进度） | **通过** | `AdminPlatformKbTab` 已挂「重建索引」入口与 `AdminReindexDrawer`；历史表已补计费归属列与失败原因 |
| AC-11（UI 门禁与双端构建/a11y） | **通过** | `check:constraints`、`typecheck`、双端 `vite build` 及 `web-design-guidelines` 逐行复审均通过 |

---

## 3. 缺陷关闭台账与剩余 P2 建议

### 3.1 已关闭的 P0 / P1 缺陷（Round 2 复核通过）

| 编号 | 原缺陷 | 修复位置与复核依据 | 状态 |
|---|---|---|---|
| **P0-1** | `kb-foundation.pg-redis.integration.test.ts` 硬编码租户名触发 `uq_tenants_active_name` | [kb-foundation.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/kb/src/kb-foundation.pg-redis.integration.test.ts#L779-L801) 改为唯一后缀 `` `知识库测试租户A_${tenantA}` ``，连续 2 轮真机测试全绿 | **已关闭** |
| **P0-2** | `packages/shared/src/ids.ts` 导入 `node:crypto` 导致双端 `vite build` 失败 | [ids.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/ids.ts#L1-L18) 改为 Web Crypto `globalThis.crypto.getRandomValues`，`@lingshu/shared` + 双端 `vite build` 全绿 | **已关闭** |
| **P1-1** | 3 处 `DataTable` `columns` `useMemo` 漏依赖陈旧闭包 | [KbDocumentsPanel.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbDocumentsPanel.tsx#L113-L138)、[KbQaPanel.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbQaPanel.tsx#L56-L67)、[AdminTenantOpsTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/kb/components/AdminTenantOpsTab.tsx#L108-L119) 均改为 `useCallback` 并正确列入 `useMemo` 依赖 | **已关闭** |
| **P1-2** | `KbPlatformCatalogTab` 取消挂载缺少 `AlertDialog` 二次确认 | [KbPlatformCatalogTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbPlatformCatalogTab.tsx#L29-L150) 已新增 `unmountingKb` 与 `AlertDialog` 二次确认 | **已关闭** |
| **P1-3** | `KbFormModal` 与 `KbChunksDrawer` 缺少算力/配额降级恢复入口 | [KbFormModal.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbFormModal.tsx#L98-L155) 与 [KbChunksDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbChunksDrawer.tsx#L94-L155) 已接入 `isBillingBlockError` 与 `InlineCallout` 跳转 `/settings/billing` | **已关闭** |
| **P1-4** | `KbSandboxTab` 缺少最低相关度阈值、智能重排开关与 `sectionPath` | [KbSandboxTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbSandboxTab.tsx#L60-L62)、[L257-L283](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbSandboxTab.tsx#L257-L283)、[L352-L357](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbSandboxTab.tsx#L352-L357) 已补齐全部控件与章节路径 | **已关闭** |
| **P1-5** | `AdminPlatformKbTab` 缺 Re-index 入口，`AdminReindexDrawer` 历史表缺列 | [AdminPlatformKbTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/kb/components/AdminPlatformKbTab.tsx#L411-L529) 已挂「重建索引」按钮与抽屉；[AdminReindexDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/kb/components/AdminReindexDrawer.tsx#L155-L185) 已补计费归属列与失败原因展示 | **已关闭** |
| **P1-6** | `AdminPlatformKbTab` 行内 Promise 缺 `.catch`；`AdminPlatformUploadDrawer` 暴露 `PLATFORM_SHARED` | [AdminPlatformKbTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/kb/components/AdminPlatformKbTab.tsx#L238-L285) 已补 `.catch`；[AdminPlatformUploadDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/kb/components/AdminPlatformUploadDrawer.tsx#L269) 已移除裸枚举 | **已关闭** |

### 3.2 P2（非阻断建议，保留供后续迭代）

1. ~~同一 `pg` 事务连接上并发 `Promise.all` 触发弃用警告~~ — **已修复**（[kb.repository.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/kb.repository.ts#L282-L306) 已改为顺序 `await`；注：集成测试日志中剩余 1 条 `pg` 弃用警告来自其他存量仓储方法，非 973 变更引入）。
2. **标准 Q&A 单条录入暂缺参考配图上传**：[KbQaBatchDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/components/KbQaBatchDrawer.tsx#L172) 当前硬编码 `attachmentFileIds: []`，后续可按需在单条模式接入 `FileUploader`（`maxCount={10}`）。
3. **空态双行动引导**：[MerchantKnowledgePage.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-merchant/src/pages/knowledge/MerchantKnowledgePage.tsx#L154-L167) 无知识库空态可按需补充次行动按钮跳转「平台行业库」。
4. **Object URL 资源释放**：[use-admin-file-upload.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/hooks/use-admin-file-upload.ts#L80) 创建的 `URL.createObjectURL(file)` 建议后续在移除/卸载时调用 `URL.revokeObjectURL`。
5. **单文件体量拆分（U6 提示）**：若干页面/抽屉文件超过 300 行建议值，后续维护时可按子组件拆分。

---

## 4. 双 UI Skill 专项复审（`lingshu-ui-ux` + `web-design-guidelines`）

### 4.1 `lingshu-ui-ux`（v4）复核
- 零紫色 / 零十六进制 / U1–U4 / 零原生交互控件：`pnpm check:constraints` 全绿通过。
- 裸枚举 `PLATFORM_SHARED` 已从 `AdminPlatformUploadDrawer.tsx:269` 清除；`KbAnalyticsTab.tsx:162` 行内「转为标准 Q&A」已改为 `variant="text"`。
- 无剩余违规项。

### 4.2 `web-design-guidelines` 离线逐行复审（`file:line`）

```text
## apps/web-merchant/src/pages/knowledge/components/KbDocumentsPanel.tsx
✓ pass（Enter 已加 !e.nativeEvent.isComposing 防护）

## apps/web-merchant/src/pages/knowledge/components/KbSandboxTab.tsx
✓ pass（Enter 已加 !e.nativeEvent.isComposing 防护；最低相关度与智能重排控件均带 aria-label）

## apps/web-merchant/src/pages/knowledge/components/KbPlatformCatalogTab.tsx
✓ pass（取消挂载破坏性操作已通过 AlertDialog 二次确认）

## apps/web-merchant/src/pages/knowledge/components/KbQaBatchDrawer.tsx
✓ pass（placeholder 已使用标准省略号 "…"）

## apps/web-merchant/src/pages/knowledge/components/KbAnalyticsTab.tsx
✓ pass（行内操作已统一使用 variant="text"）

## apps/web-admin/src/pages/kb/components/AdminTenantOpsTab.tsx
✓ pass（Enter 已加 !e.nativeEvent.isComposing 防护）

## apps/web-admin/src/pages/kb/components/AdminPlatformUploadDrawer.tsx
✓ pass（已移除裸枚举，placeholder 已使用标准省略号 "…"）

## apps/web-admin/src/pages/kb/components/AdminPlatformKbTab.tsx
✓ pass

## apps/web-admin/src/pages/kb/components/AdminReindexDrawer.tsx
✓ pass
```

---

## 5. 待验证事项与测试缺口

| 编号 | 缺口 / 待验证项 | 状态与说明 | 是否阻断合并 |
|---|---|---|---|
| V-01 | **CHG-03 自动化测试（NFR-04）** | **已关闭**：已新增 `file-scene-policy.test.ts`（3/3）与 `admin-file.routes.test.ts`（3/3）并全绿 | 否 |
| V-02 | **PG+Redis 真机集成测试复验** | **已关闭**：`kb-foundation.pg-redis.integration.test.ts` 连续 2 轮全绿、`kb-http-auth-and-freeze.pg-redis.integration.test.ts` 全绿 | 否 |
| V-03 | **双端生产构建复验（AC-11）** | **已关闭**：`@lingshu/shared`、`web-merchant`、`web-admin` 构建均退出码 0 | 否 |
| V-04 | **端到端浏览器业务验收（AC-01 ~ AC-10）** | 待执行：建议上线前在真实浏览器走查双角色（老板/店长）、单多店自适应、4 秒静默轮询、409 覆盖、图文灯箱与管理端脱敏视图 | 否（上线前补验） |
