# 设计评审报告：素材库全量体验与视觉升级（911）

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 需求来源：[PRD.md](../spec/PRD.md) | 结论：**通过（已闭环 4 项 P1 设计细节）**

| 级别 | 模块 | 发现问题 | 修复措施（已回写技术方案） | 状态 |
| --- | --- | --- | --- | --- |
| P1 | `AssetsPage.tsx` 轮询 | 原代码使用 `<Gallery key={query+version} />`，若轮询递增 `version` 会卸载重建整个画廊导致闪屏并丢失勾选态 | 改为向 `useAssets` 传 `refreshTick` 与 `silent` 标志，仅在 `query` 变化时重置页码，后台静默刷新不卸载组件、不丢已选项 | 已闭环 |
| P1 | `batchEdit` 并发与权限 | 需防 `guard.checkFields` 事务外校验与写事务之间的 TOCTOU 竞争，且明确批量编辑权限口径 | 复用 `edit()` 两阶段锁读+二次 `revision` 复验模式；批量编辑统一校验 `canAccessAsset(ctx, row, 'manage')`，改 `target` 仅限 `tenant_owner` | 已闭环 |
| P1 | `batchPurge` 引用保护 | 若传入仍被线上引用的 `ARCHIVED_REF` 素材，不可静默强制清除 | `batchPurge` 校验 `batchAssetRefs`，若存在活动引用则跳过清除并归入 `protectedIds` 返回，前端清晰提示 | 已闭环 |
| P2 | 视觉与 U4/U5 门禁 | 需确保新增 `.library-*` 样式全部落在 `tokens.css`，`apps/web-merchant` 零色值/圆角/原生控件 | 全部视觉类沉淀至 `packages/ui/src/tokens.css` `@layer components` 与 `@lingshu/ui`，实施后运行 `pnpm check:constraints` 兜底 | 已闭环 |
