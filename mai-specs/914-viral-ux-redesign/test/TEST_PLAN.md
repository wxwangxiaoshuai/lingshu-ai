# 测试与验收计划：914 追爆中心商家端与工作台卡片 UX 全面重构

> Feature：914 | 关联 PRD：[PRD.md](../spec/PRD.md) | 关联设计：[TECH_DESIGN.md](../design/TECH_DESIGN.md)

[返回需求简报](../BRIEF.md)

## 1. 测试策略与范围

- **自动单测与组件测试**：
  - `@lingshu/ui`：`packages/ui/src/viral/viral-components.test.tsx`（覆盖拖拽/粘贴截图、渲染舞台进度与过期提示、雷达 loading/已忽略恢复、Tab 角标、3 张追爆 A2UI 卡大白话文案）。
  - `apps/api`：`apps/api/src/modules/viral/viral-task-list.helpers.test.ts`（覆盖 `draftIds` 归集、`publishItems` 精简明细与异常态映射）。
  - `apps/web-merchant`：`apps/web-merchant/src/pages/viral/ViralCenterPage.test.tsx`（覆盖 0 数据迎新画布、动态行动指引条、可控发起追爆、多平台草稿切换、可视化选素材、原位违规词高亮、自动保存后合成与矩阵批量发布、拆解失败重试、沉淀模板、单作品真实趋势、工作台 `draftId` 零 N+1 直达）。
- **本地真机 PG + Redis 集成测试**：
  - 传入本地真机 `TEST_DATABASE_URL` / `TEST_RLS_DATABASE_URL` / `TEST_REDIS_URL` 运行 `packages/core-domains/src/viral/viral.pg-redis.integration.test.ts` 及新增的 `listRenderJobsByDraftIds` 真机多租户隔离验证，确保零脏数据残留。
- **静态门禁与双 UI 审计**：
  - `pnpm check:constraints`（全量规则 + U1–U8 双 UI 门禁）；
  - `tsc --noEmit`（`@lingshu/db`、`@lingshu/ui`、`@lingshu/api`、`@lingshu/web-merchant`）；
  - 离线直读 `.agents/skills/web-design-guidelines/references/command.md` 逐行审计所有修改的前端与 UI 文件。

## 2. 业务验收用例矩阵

| 用例 ID | 关联 AC | 场景与步骤 | 预期结果 | 验证层级 |
|---|---|---|---|---|
| TC-01 | AC-01 | 0 监控、0 雷达、0 任务首次进入 `/viral` | 展示 3 步迎新画布，不显示假绿点「巡检中」；点击任一步可触发对应弹窗或跳转工作台 | 前端单测 |
| TC-02 | AC-01 | 有待桌面验证/待微调任务时进入 `/viral` | 顶部展示唯一动态行动指引条，按最高优先级引导直达 | 前端单测 |
| TC-03 | AC-02 | 打开发起追爆弹窗，切「图文 / 口播」拖入或粘贴图片，仅勾选「小红书 + 图文笔记」提交 | 触发图片上传与预览；`generateDrafts` 仅传入勾选平台与形式 | 组件 + 页面单测 |
| TC-04 | AC-03 | 打开含抖音短视频 + 小红书图文 + 视频号短视频的创作弹窗 | 顶栏列出全部 3 条「平台 · 形式」草稿可自由切换；短视频/图文均可打开缩略图素材选择器；违规词原位高亮；成片可在 9:16 舞台播放 | 前端单测 + 真机 PG |
| TC-05 | AC-04 | 修改口播词后不手动保存，直接点「合成预览」或「发布到平台」勾选 2 平台提交 | 先自动调用 `updateDraft` 拿到新 `version`，再提交渲染或批量 `publishTask(targets[2])`；专员角色文案与反馈走送审 | 前端单测 |
| TC-06 | AC-05 | 任务列表筛选失败态点「重新拆解」、展开看发布明细单条重试/取消、点「沉淀为模板」；ROI 列表点第 2 条作品「看趋势」 | 均调用对应真实后端接口；趋势弹窗展示 24h/72h/7 天真实快照，不再写死第 1 条 | 前端单测 |
| TC-07 | AC-06 | 通过 `/viral?tab=tasks&draftId=vd_target` 进入 | 直接通过 `draftIds` 1 次定位对应任务（仅 1 次 `getTaskDetail`）并选中目标草稿 | 前端单测 + API 单测 |
| TC-08 | AC-06 | 门禁与可访问性检查 | `pnpm check:constraints` 全绿、`web-design-guidelines` 0 P0/P1、真机 PG+Redis 集成测试全绿零残留 | 自动化 + 审计 |
