# 代码评审与双 UI 审计报告：素材库全量体验与视觉升级（911）

> 评审范围：后端契约/仓储/领域/路由 + `@lingshu/ui` + `apps/web-merchant` 素材库全模块 | 结论：**通过（P0/P1 清零）**

## 1. 架构与后端契约核查

- **多租户隔离与并发安全**：`packages/db/src/repositories/assets/library.ts`、`manage.ts` 与 `packages/core-domains/src/assets/batch-manage.ts` 全部显式传 `tenantId` 并使用 `tenantWhere`、`lockAssetWriter`、`lockAssets`、`execute(..., idempotencyKey)` 与乐观锁 `revision` 校验，无跨租户泄露与无状态违背。
- **合规闸门不可绕过**：`batchEdit` 追加标签强制执行 `ComplianceGuardService.checkFields`，触发 `BLOCKED` 时自动 `detachAsset` 并调用 `onGeoAnchorsBlocked` 钩子。
- **批量清理边界**：`batchPurge` 与 `emptyTrash` 均校验 `batchAssetRefs` 保护线上引用素材，调用 `releaseAssetFiles` 释放存储引用；`emptyTrash` 单次上限 200 项防长事务锁表。

## 2. 双 UI Skill 离线逐行审计（`lingshu-ui-ux` + `web-design-guidelines`）

| 检查项 | 结果 | 证据 |
| --- | --- | --- |
| 零紫粉、零硬编码 Hex、U1–U5 全绿 | 通过 | `pnpm check:constraints`（30/30 + UI 规范校验通过） |
| `apps/web-merchant` 零原生表单控件、零 Drawer、零竞品词 | 通过 | 全部使用 `@lingshu/ui` 语义原语与组件，样式收口至 `packages/ui/src/tokens.css` |
| Icon-only 按钮 `aria-label` 与装饰图标 `aria-hidden` | 通过 | `AssetFilterBar.tsx`、`AssetGallery.tsx`、`AssetUpload.tsx`、`AssetActions.tsx`、`media-library.tsx`、`media-library-preview.tsx` 全覆盖 |
| 键盘导航与浮层 Escape 关闭 | 通过 | `LibraryPreview` 支持 `ArrowLeft`/`ArrowRight`（输入态自动豁免）；`LibraryCapacity` 与「更多筛选」Popover 支持 `Escape` 与点击外部关闭 |
| 图片防 CLS（显式宽高 + 懒加载）与动效降级 | 通过 | 画廊/锚点/上传队列缩略图均带 `width`/`height` 与 `loading="lazy"`；卡片微抬使用 `motion-safe:` |
| P0 / P1 缺陷数 | **0** | 实施中发现的 2 处 U4 样式类（`AssetAnchorEditor.tsx`、`AssetFilterBar.tsx`）已收口至 `tokens.css` 并复验通过 |
