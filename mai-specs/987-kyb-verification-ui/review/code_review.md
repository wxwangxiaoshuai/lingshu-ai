# 987 代码评审

> 结论：**建议合并** | 需求：[PRD.md](../spec/PRD.md) | 方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[design_review.md](design_review.md) | 复评：2026-12-04（重构后终审）

## 总体结论

**建议合并（无未关闭 P0 / P1 缺陷）**。

上一轮指出的 2 项 P0（双端 UI 毛坯裸奔与布局错位）、6 项 P1（门禁抽屉跳转不关闭、刷脸轮询网络异常死锁、上传预览异常与替换丢文件、枚举文案偏离且分裂、管理端切换档案残留草稿、解除弹窗双份报错）及全部 P2 / Web Interface Guidelines 审计项均已完整修复并有自动化验证证据。建议在本地浏览器完成目视与端到端走查后按 Feature 结项约定提交。

## 范围与证据

- **比较基线**：`HEAD 5da511a4165d9b890063d206e8adc3c80b2d35b0`（暂存区为空；评审范围覆盖工作区 987 全部改动，包含 `@lingshu/shared`、`@lingshu/ui`、`@lingshu/web-merchant`、`@lingshu/web-admin` 与 `apps/api/src/modules/kyb/kyb.service.ts`）。
- **已执行验证（工作目录仓库根，全部退出码 0）**：
  - `pnpm check:constraints`：L3 约束门禁（SQL: 8, TS: 340, UI: 184）、UI 规则单测（8/8）、UI 规范校验全通过；987 新增/修改 UI 文件全部 ≤ 300 行（0 新增 U6 提示）。
  - `pnpm --filter @lingshu/ui exec vitest run src/file-uploader.test.tsx`：7/7 通过（含新增预览失败提示与替换取消保留原文件用例）。
  - `pnpm --filter @lingshu/web-merchant exec vitest run src/pages/kyb/ src/App.test.tsx`：7 文件 39/39 通过（含新增刷脸轮询瞬时网络异常不中断用例）。
  - `pnpm --filter @lingshu/web-admin exec vitest run src/pages/kyb/`：3/3 通过（含切换档案清空驳回原因与取消按钮用例）。
  - 生产构建：`@lingshu/shared`、`@lingshu/ui`、`@lingshu/web-merchant`、`@lingshu/web-admin` 均通过 `tsc --noEmit && vite build`（已验证通过 `@lingshu/shared/enums` 子路径导入不引入 `node:crypto`）。

## 已关闭项复核

| 编号 | 缺陷摘要 | 复核位置与结果 |
|---|---|---|
| P0-1 | 商家端全链路裸奔无卡片、无字段标签、扫码无过期遮罩 | `MerchantKybPage.tsx`（`max-w-[600px]` `Card`）、`KybWizard.tsx`（图标+标题+副标题+状态胶囊+`Divider`）、`KybStatusPanels.tsx`（引导卡 `InlineCallout`+解锁清单、`<dl>` 键值表、危险区隔离）、`KybAutoFlow.tsx`（执照置顶+双列+底栏）、`KybFaceStep.tsx`（过期/失败遮罩）、`KybOutcome.tsx`（状态胶囊+底栏）。**已关闭** |
| P0-2 | 管理端筛选栏错位、详情抽屉裸堆、驳回/撤销无取消按钮 | `AdminKybPage.tsx`（`Card`+`flex-wrap items-end`+重置按钮+等宽数字列）、`AdminKybDetailDrawer.tsx` & `AdminKybActionPanels.tsx`（四分区结构化、`PageSkeleton`、驳回/撤销均配「取消」按钮）。**已关闭** |
| P1-1 | 门禁抽屉点引导 CTA 跳转不关闭 | `KybWizard.tsx` + `KybGateDrawer.tsx` 透传 `onNavigateAway={closeKybPrompt}`，跳转前关闭抽屉。**已关闭** |
| P1-2 | 刷脸轮询遇网络抖动静默死锁 | `use-face-poll.ts:34-46` 捕获异常继续 2.5s 重试，连续 3 次失败回调 `onError`；已补单测。**已关闭** |
| P1-3 | `FileUploader` 预览异常未捕获；替换先删旧文件 | `file-uploader.tsx:100-104, 179-187` 预览异常写 `localError`，替换在上传确认后移除旧 `fileId`；已补单测。**已关闭** |
| P1-4 | 状态文案偏离 PRD 且双端分裂 | `packages/shared/src/enums.ts:93-101` 导出 `KYB_STATUS_LABELS` SSOT，双端统一消费。**已关闭** |
| P1-5 | 管理端切换档案残留驳回/撤销草稿 | `AdminKybDetailDrawer.tsx:58-63` 切换 `kybId` 重置 `note/reason/resetAttempts`；已补单测。**已关闭** |
| P1-6 | 解除弹窗报错双份且重开未清草稿 | `KybStatusPanels.tsx:214-272` 拆分 `smsError`/`submitError` 并重开清草稿。**已关闭** |
| P2 & A11y | 外呼错误丢失、`FILE_*` 映射、字数统计、placeholder/loading `…`、`aria-label` | 均已逐项修复。**已关闭** |

## 关键发现

无新的 P0 或 P1。

## 待验证事项

- 在本地运行环境（商家端 `http://localhost:5173`、管理端 `http://localhost:5174`）完成目视与真库业务走查（参考 [TEST_PLAN.md](../test/TEST_PLAN.md) TC-01 ~ TC-08）。
