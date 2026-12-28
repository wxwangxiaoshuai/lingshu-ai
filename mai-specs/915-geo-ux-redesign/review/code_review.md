# 代码评审报告：AI 搜店获客（GEO）商家端与工作台卡片 UX 全面重构

> Feature：`915-geo-ux-redesign` | 有效需求真源：[spec/PRD.md](../spec/PRD.md) | 技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md)（[方案复评通过](../review/design_review.md)） | 初评日期：2026-12-28 | **复评日期：2026-12-28** | 评审基线：`main@aecb476771b82edd072a4db3d4a471a2d246a18b` + 工作区未暂存/未跟踪 915 变更

[返回需求简报](../BRIEF.md)

## 1. 总体结论

**复评结论：有条件合并（原 3 项 P1 阻断缺陷 C-01 ~ C-03 及 2 项 P2 改进 C-04 ~ C-05 均已修复并补齐回归单测，当前无 P0/P1 未关闭阻断）**

### 结论依据与成立条件

- **已达标项**：
  1. 方案评审阶段识别的 **F-01 ~ F-05 与 N-01** 全部落地。
  2. 初评阻断项 **C-01 / C-02 / C-03** 与 P2 项 **C-04 / C-05** 均已闭环修复并通过对应定向回归单测验证：
     - **C-01（已关闭）**：`useGeoContentStudio.ts` 在调用 `setSlotsByKey` 前同步遍历 `ordered` 与 `refreshedMap` 计算 `wechatSlotKey`，存在 `WECHAT_MP` `DISPATCHING`/`NEED_HUMAN` + `desktopExecutionId` 时保持弹窗不关并自动定位至该公众号槽位；`GeoContent.test.tsx` 已补齐回归用例。
     - **C-02（已关闭）**：`GeoVariantReviewPane.tsx` 保存按钮改为 `edit && (viewMode === 'edit' || mediaDirty)`，预览态选图/上传/删图后立即可见「保存修改并重检」并提交最新 `mediaFileIds`；新增 `GeoVariantReviewPane.test.tsx` 覆盖回归。
     - **C-03（已关闭）**：`GeoVariantEditor.tsx` 接入 `useMerchantReadOnly()` 与 `hasPermission(user.role, 'content.generate')`，只读态或无权限时隐藏全部写操作按钮；新增 `GeoVariantEditor.test.tsx` 覆盖 3 种权限/只读状态。
     - **C-04（已关闭）**：`GeoContentStudioModal.tsx` 改为仅在刚进入 `compose` 态时初始化勾选并增加组件内 playbook 缓存，`GeoContent.test.tsx` 已验证父级 `terms` 刷新不重置勾选且重复打开不重复请求。
     - **C-05（已关闭）**：`GeoAnchorModal.tsx` 补齐 `aria-expanded={showMore}`、全部表单项补全 `name` 与 `autoComplete="off"`、3 处裸 `.toLocale*String()` 改为 `Intl.DateTimeFormat('zh-CN', ...)`、`GeoMultiSyndicateCard` 失败渠道改走 `GEO_SYNDICATE_CHANNEL_LABELS` 并补充单测断言。
  3. 双 UI 静态门禁与定向单测全绿：`pnpm check:constraints`（SQL: 68 / TS: 2074 / UI: 862，30/30 规则单测与 UI 规范校验通过）、`tsc --noEmit`（`web-merchant` + `ui`）、28 项 GEO 定向单测（`web-merchant` 7 文件 24/24 + `ui` 1 文件 4/4）全部通过。
- **合并前成立条件**：
  1. 提交前仅暂存 915 变更文件（工作区同时混有其他 Feature 未提交改动）。
  2. 上线前按第 5.2 节完成本地真机多角色/窄窗（≤ 768px）浏览器走查（AC-01 ~ AC-08 端到端业务验收）。

---

## 2. 范围与证据

### 2.1 比较基线与 915 变更范围

- **基线提交**：`HEAD = aecb476771b82edd072a4db3d4a471a2d246a18b`（`main`），staged 为空，当前工作区同时混有其他 Feature（如 920/921）的未提交改动；本次评审严格限定于 915 相关文件：
  - **修改（21 文件）**：`apps/web-merchant/src/api/geo-api.ts`、`apps/web-merchant/src/pages/growth/{GrowthGeoPage,GeoKpiStrip,GeoDiagnoseButton,GeoSearch,GeoProofModal,GeoAnchor,GeoAnchorModal,GeoContent,GeoChannelMetrics,GeoPoiPanel}.tsx`、`geo-page-helpers.ts`、`apps/web-merchant/src/pages/workbench/GeoVariantEditor.tsx`、`packages/ui/src/ai/{a2ui-business-cards,geo-diagnosis-card,geo-realtime-probe-card,geo-anchor-sync-card,geo-publish-approval-card,geo-multi-syndicate-card}.tsx`、5 个测试文件（`geo-page-helpers.test.ts`、`GeoKpiStrip.test.tsx`、`GeoProofModal.test.tsx`、`GeoAnchor.test.tsx`、`GeoContent.test.tsx`、`geo-cards.test.tsx`）。
  - **新增（8 文件）**：`apps/web-merchant/src/pages/growth/{GeoOnboardingCanvas,GeoActionGuideBar,GeoProbeModal,GeoContentStudioModal,GeoVariantReviewPane}.tsx`、`useGeoContentStudio.ts`、`GeoVariantReviewPane.test.tsx`、`apps/web-merchant/src/pages/workbench/GeoVariantEditor.test.tsx`。
  - **删除（2 文件）**：`apps/web-merchant/src/pages/growth/GeoContentReviewModal.tsx`、`useGeoContentReview.ts`。

### 2.2 验收标准（AC-01 ~ AC-08）覆盖矩阵

| AC | 核心要求 | 实现证据 | 测试 / 验证证据 | 状态 |
| :--- | :--- | :--- | :--- | :--- |
| AC-01 | 0 数据迎新画布与首诊闭环 | `GrowthGeoPage.tsx:144-150, 249`、`GeoOnboardingCanvas.tsx` | `geo-page-helpers.test.ts` 覆盖 `isFirstTimeEmpty`；缺组件单测与浏览器走查 | 部分覆盖 |
| AC-02 | 全局周期 + 行动指引条 + 地图联动 | `GrowthGeoPage.tsx:194-205, 253`、`GeoActionGuideBar.tsx`、`GeoKpiStrip.tsx` | `geo-page-helpers.test.ts` 覆盖优先级；缺跨 Tab 联动测试 | 部分覆盖 |
| AC-03 | Tab 1 筛选/批量重查/语义胶囊/防误触淘汰/原话跳转 | `GeoSearch.tsx`、`GeoProbeModal.tsx`、`GeoProofModal.tsx` | `GeoProofModal.test.tsx`（2 用例）；缺 `GeoSearch` / `GeoProbeModal` 单测 | 部分覆盖 |
| AC-04 | Tab 2 实时预览与同窗一步公开 | `GeoAnchor.tsx`、`GeoAnchorModal.tsx`、`GrowthGeoPage.tsx:307`（`key={p.id}`） | `GeoAnchor.test.tsx`（3 用例，含同窗保存→发布最新版本与素材库隔离） | 已覆盖（单测） |
| AC-05 | Tab 3 多平台创作/配图/合规重检/扫码恢复/链接回填/TRIAL 限制 | `GeoContent.tsx`、`GeoContentStudioModal.tsx`、`GeoVariantReviewPane.tsx`、`useGeoContentStudio.ts` | `GeoContent.test.tsx`（7 用例，含 C-01 扫码不关窗、TRIAL 核准图文包、C-04 缓存与防重置）+ `GeoVariantReviewPane.test.tsx`（1 用例，含 C-02 预览态改图保存） | 已覆盖（单测） |
| AC-06 | Tab 4 独立地图核查 + 同行雷达带参拍视频 + `?tab=poi` | `GeoPoiPanel.tsx`、`GrowthGeoPage.tsx:66-69, 326-343` | 静态核对逻辑闭环；缺 `GeoPoiPanel` 组件单测 | 待补测 |
| AC-07 | 工作台 5 张 GEO 卡片文案/动作/收敛态统一 | `packages/ui/src/ai/geo-*.tsx`、`a2ui-business-cards.tsx:711`、`GeoVariantEditor.tsx` | `geo-cards.test.tsx`（4 用例，含 C-05 失败渠道中文名）+ `GeoVariantEditor.test.tsx`（3 用例，含 C-03 权限/只读门禁） | 已覆盖（单测） |
| AC-08 | 双 UI 门禁、大白话文案与多权限/只读/窄窗回归 | 全部 915 文件 | `pnpm check:constraints` 全绿 + 黑话扫描 0 命中 + `GeoVariantEditor.test.tsx` 通过；缺浏览器多视口走查 | 部分覆盖（待浏览器走查） |

---

## 3. 关键发现

| 编号 | 级别 | 是否阻断 | 状态 | 位置 | 变更归因 | 复核证据 / 问题摘要 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **C-01** | **P1** | 是 | **已修复关闭** | [useGeoContentStudio.ts:335-363](../../../apps/web-merchant/src/pages/growth/useGeoContentStudio.ts#L335-L363) | 915 新增 | 改为 `setSlotsByKey` 前同步遍历 `ordered` 求 `wechatSlotKey`，有扫码态保持弹窗并切到对应标签；`GeoContent.test.tsx` 回归通过 |
| **C-02** | **P1** | 是 | **已修复关闭** | [GeoVariantReviewPane.tsx:194-200](../../../apps/web-merchant/src/pages/growth/GeoVariantReviewPane.tsx#L194-L200) | 915 新增 | 保存按钮条件改为 `edit && (viewMode === 'edit' || mediaDirty)`；`GeoVariantReviewPane.test.tsx` 预览态选图保存回归通过 |
| **C-03** | **P1** | 是 | **已修复关闭** | [GeoVariantEditor.tsx:17-39](../../../apps/web-merchant/src/pages/workbench/GeoVariantEditor.tsx#L17-L39) | 915 重构引入 | 接入 `useMerchantReadOnly()` 与 `hasPermission(user.role, 'content.generate')`；`GeoVariantEditor.test.tsx` 3 用例通过 |
| **C-04** | **P2** | 否 | **已修复关闭** | [GeoContentStudioModal.tsx:93-155](../../../apps/web-merchant/src/pages/growth/GeoContentStudioModal.tsx#L93-L155) | 915 新增 | 改为仅在刚进入 `compose` 态初始化并增加组件级 `playbookCacheRef`；`GeoContent.test.tsx` 回归通过 |
| **C-05** | **P2** | 否 | **已修复关闭** | 见第 4 节逐行复核清单 | 915 新增/历史混合 | 已补齐 `aria-expanded`、`name`/`autoComplete="off"`、`Intl.DateTimeFormat('zh-CN')` 与 `GEO_SYNDICATE_CHANNEL_LABELS` 映射 |
| **C-06** | **P2** | 否 | 保留建议 | `GrowthGeoPage.tsx`、`GeoSearch.tsx`、`GeoContentStudioModal.tsx`、`useGeoContentStudio.ts`、`GeoVariantReviewPane.tsx`、`GeoAnchor.tsx` | 915 新增/修改 | 6 个文件超过 300 行建议体量上限（U6 不阻断，后续迭代按需拆分） |

### 关键阻断发现详情与最小修复

#### C-01（P1 · 阻断）：公众号群发派发后原位扫码弹窗被提前关闭
- **触发条件**：用户在 `GeoContentStudioModal` 审稿态对 `WECHAT_MP` 选择 `WECHAT_MASS_SEND` 并点「一键全部发布」，且 `res.data.failed.length === 0`。
- **问题机制**：`useGeoContentStudio.ts:327-349` 在 `async` 函数中先声明 `let keepOpenForWechat = false;`，再在 `setSlotsByKey((prev) => { ... keepOpenForWechat = true; ... })` 内部改写该局部变量。React 19 对异步事件中的 `setState` 启用自动批处理，updater 不会同步执行，紧接着第 347 行 `if (!keepOpenForWechat && res.data.failed.length === 0) setOpen(false);` 必然关闭弹窗。
- **最小修复**：在调用 `setSlotsByKey` 前同步遍历 `ordered` 与 `refreshedMap`，直接求出首个满足 `fresh.channel === 'WECHAT_MP' && fresh.desktopExecutionId && (fresh.publishStatus === 'DISPATCHING' || fresh.publishStatus === 'NEED_HUMAN')` 的 `wechatSlotKey`；若存在则不关闭弹窗并 `setActiveKey(wechatSlotKey)` 自动定位到需扫码的公众号标签。
- **复验方式**：新增 `useGeoContentStudio` / `GeoContent` 单测，mock `batchDispatch` 成功且 `listSyndicate` 返回 `WECHAT_MP` `NEED_HUMAN` + `desktopExecutionId`，断言弹窗保持打开并渲染 `GeoPublicationCode`。

#### C-02（P1 · 阻断）：预览态修改配图后缺少保存入口，变更易静默丢失
- **触发条件**：合规已通过（`complianceState === 'PASS'`）的文章打开后默认在 `viewMode === 'preview'`，用户从门店素材库选图、上传新图或删除配图。
- **问题机制**：`GeoVariantReviewPane.tsx:131, 254, 261` 均置 `mediaDirty = true`（且第 133 行 toast 提示「记得点击保存修改」），但第 194 行保存按钮被 `edit && viewMode === 'edit'` 拦截，预览态完全看不到保存按钮。
- **最小修复**：将第 194 行条件改为 `edit && (viewMode === 'edit' || mediaDirty)`；若处于预览态且 `mediaDirty` 为真，直接显示「保存修改并重检」（或在配图标题栏同步提示未保存状态）。
- **复验方式**：新增 `GeoVariantReviewPane` 单测：默认预览态下上传/素材库选图后断言「保存修改并重检」按钮可见，点击后调用 `geoApi.updateVariant` 携带最新 `mediaFileIds` 与 `mediaSource: 'UPLOADED'`。

#### C-03（P1 · 阻断）：工作台 `GeoVariantEditor` 未校验只读态与 `content.generate` 权限
- **触发条件**：订阅冻结只读态或无 `content.generate` 权限的成员在工作台点击 `GeoPublishApprovalCard` 的「打开看全文和配图」或 `GeoMultiSyndicateCard` 的「查看并修改」。
- **问题机制**：`apps/web-merchant/src/pages/workbench/GeoVariantEditor.tsx:31` 直接写死 `edit`，绕过了 `useMerchantReadOnly()` 与 `hasPermission(user.role, 'content.generate')`。
- **最小修复**：在 `GeoVariantEditor` 内引入 `useMerchantReadOnly` 与 `hasPermission`，计算 `const canEdit = !readOnly && Boolean(user && hasPermission(user.role, 'content.generate'))` 并传 `edit={canEdit}`。
- **复验方式**：新增 `GeoVariantEditor` 单测：只读或无 `content.generate` 权限渲染时，不显示「我要改文字」「从门店素材库选图」「重新生成配图卡」按钮。

---

## 4. `web-design-guidelines` 离线逐行审计（双 UI 门禁 · 复评全通）

依据 `.agents/rules/12-ui-gate.md` 与 `.agents/skills/web-design-guidelines/references/command.md` 对 915 全部前端组件复评核验，初评 C-05 清单已全部修复关闭：

```text
## 已修复关闭（C-05 复核）
- apps/web-merchant/src/pages/growth/GeoAnchorModal.tsx: ✓ 补齐 aria-expanded={showMore} 与全部 TextInput name + autoComplete="off"
- apps/web-merchant/src/pages/growth/GrowthGeoPage.tsx: ✓ 改用 Intl.DateTimeFormat('zh-CN')，diagnose 弹窗 TextInput 补齐 name + autoComplete="off"
- apps/web-merchant/src/pages/growth/GeoSearch.tsx: ✓ 弹窗 TextInput 补齐 name + autoComplete="off"
- apps/web-merchant/src/pages/growth/GeoContent.tsx: ✓ 改用 Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short' })
- apps/web-merchant/src/pages/growth/GeoContentStudioModal.tsx: ✓ 进店暗号 TextInput 补齐 name="softAttributionCode" + autoComplete="off"
- apps/web-merchant/src/pages/growth/GeoVariantReviewPane.tsx: ✓ 标题/正文/标签/外链表单项补齐 name + autoComplete="off"/"url"
- apps/web-merchant/src/pages/growth/GeoPublicationCode.tsx: ✓ 改用 Intl.DateTimeFormat('zh-CN', { timeStyle: 'medium' })
- packages/ui/src/ai/geo-multi-syndicate-card.tsx: ✓ failedChannels 改用 GEO_SYNDICATE_CHANNEL_LABELS 映射并补充单测断言

## 其余全部 915 组件
✓ pass (0 P0/P1/P2 a11y/focus/semantic issues)
```

---

## 5. 已执行检查与待验证事项

### 5.1 已执行检查记录（复评）

| 检查项 | 命令 | 退出码 | 结果摘要 |
| :--- | :--- | :--- | :--- |
| L3 静态工程约束与双 UI 门禁 | `pnpm check:constraints` | `0` | SQL(68) / TS(2074) / UI(862) 全通过，30/30 规则单测通过，UI 规范校验通过 |
| TypeScript 类型检查 | `pnpm --filter @lingshu/web-merchant exec tsc --noEmit && pnpm --filter @lingshu/ui exec tsc --noEmit` | `0` | 0 错误 |
| 915 商家端定向单测 | `pnpm --filter @lingshu/web-merchant exec vitest run src/pages/growth/ src/pages/workbench/GeoVariantEditor.test.tsx` | `0` | 7 文件 24/24 通过（含 C-01 ~ C-04 与 TRIAL 回归） |
| 915 UI 卡片定向单测 | `pnpm --filter @lingshu/ui exec vitest run src/ai/geo-cards.test.tsx` | `0` | 1 文件 4/4 通过（含 C-05 失败渠道中文名回归） |

### 5.2 待验证事项与测试缺口（剩余非阻断/合并条件）

1. **可选开发补测（非阻断）**：
   - `GeoSearch` / `GeoProbeModal` / `GeoPoiPanel` / `GeoOnboardingCanvas` 组件级交互单测（当前核心纯函数逻辑已由 `geo-page-helpers.test.ts` 覆盖）。
2. **业务验收与真机浏览器走查缺口（合并/上线前条件）**：
   - 尚未执行本地真机环境（真实 PG/Redis + 启动前后端）的端到端验收与 4 角色/窄窗（≤ 768px）浏览器走查（AC-01 ~ AC-08）；
   - `mai-specs/915-geo-ux-redesign/` 尚未建立独立业务测试计划，可由编排者决定是否调用 `my-create-test-plan` 补齐或直接执行真机浏览器验收。
3. **工作区提交隔离提醒**：
   - 当前工作区混有其他 Feature（920/921 等）未提交变更，915 结项提交时务必仅暂存 915 相关文件。
