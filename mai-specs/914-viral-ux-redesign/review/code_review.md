# 代码评审与验收闭环记录：914 追爆中心商家端与工作台卡片 UX 全面重构

> 评审结论：**已修复闭环通过（2 P0 + 5 P1 + 3 P2 + 全部 `web-design-guidelines` 离线审计项全清零）** | 关联 PRD：[PRD.md](../spec/PRD.md) | 关联方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md)

## 1. 问题修复闭环表

| 编号 | 级别 | 问题摘要 | 修复落位 | 状态 |
|---|---|---|---|---|
| P0-1 | P0 | `ViralMetricsSnapshotView` 字段与 `viralMetricsSnapshots` 真实列（`windowType` + 顶层数值列）错配 | 修正 `api/viral-types.ts`、`ViralRoiTrendModal.tsx` 与单测 mock | 已闭环 |
| P0-2 | P0 | 素材选择器 `blob:` URL 卸载即 `revokeObjectURL` 导致图文选图裂图 | 改为在 `useViralStoryboardEditor` 按 `segments` 统一缓存与加载缩略图并在关窗卸载时 revoke | 已闭环 |
| P1-1 | P1 | 行动指引条点击「立即处理 / 去编辑发布」硬编码筛选状态 | 按实际存在的首个待处理状态精确透传 | 已闭环 |
| P1-2 | P1 | `ViralStoryboardModal` 关窗未检查 `dirty` 静默丢稿 | 关窗时若 `dirty && !readOnly` 自动保存草稿 | 已闭环 |
| P1-3 | P1 | 渲染轮询依赖父内联函数频繁重置；`onReload` 报错掩盖保存成功 | 引入 `onReloadRef` 稳定回调；`saveCurrentDraft` 中 `onReload` 异常降级不覆盖保存返回值 | 已闭环 |
| P1-4 | P1 | 短视频非分镜违规命中词未展示 | 在 `ViralVideoPane` 顶部增加未匹配分镜的 `ComplianceHitsBar` 兜底提示 | 已闭环 |
| P1-5 | P1 | 4 个前端重构文件超过 300 行红线 | 拆出 `ViralVideoPane.tsx`、`api/viral-types.ts`，并精简 `ViralMonitorModal.tsx` 与 `ViralStoryboardModal.tsx`，全生产文件 ≤ 279 行 | 已闭环 |
| P2-1 | P2 | 矩阵发布按钮计数未随异步草稿状态派生 | 派生 `validSelectedCount` 驱动文案与禁用态 | 已闭环 |
| P2-2 | P2 | `openEditorForTask` 缺请求序守卫与 `coverUrls` 缺 cleanup | 增加 `openSeqRef` 与 `cancelled` cleanup | 已闭环 |
| P2-3 | P2 | `ViralGeneCard` 按钮残留「复用此基因创作」旧术语 | 统一改为「用此模板创作」并同步更新单测 | 已闭环 |
| A11Y | 审计 | `web-design-guidelines` 离线逐行审计（焦点环、`motion-reduce`、`autoComplete`、语义 `<a>` 外链、缓存 `Intl.DateTimeFormat`） | 全部 8 处清零 | 已闭环 |

## 2. 最终验收证据

- `pnpm check:constraints`：30/30 + 双 UI 门禁（U1–U8）全绿
- 包构建与 TypeScript 类型检查：`@lingshu/db`、`@lingshu/core-domains`、`@lingshu/ui`、`@lingshu/api`（生产配置）、`@lingshu/web-merchant` 零报错
- 自动化单测：`@lingshu/ui`（4/4）、`@lingshu/api`（4/4）、`@lingshu/web-merchant`（4/4）全绿
- 本地真机 PG 16 + Redis 7 集成测试：`packages/core-domains/src/viral/viral.pg-redis.integration.test.ts`（1/1，零脏数据残留）
- 浏览器多角色/窄窗实机走查留作发版前人工验收项。
