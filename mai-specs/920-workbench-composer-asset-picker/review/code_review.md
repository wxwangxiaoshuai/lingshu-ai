# 920 代码评审与验收报告

> Feature：920 | 需求来源：[spec/PRD.md](../spec/PRD.md) | 技术方案：[design/TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[review/design_review.md](design_review.md) | 结论：**通过（可结项）**

[返回需求简报](../BRIEF.md) | [查看技术方案](../design/TECH_DESIGN.md)

## 1. 验收标准核对（AC-01 ~ AC-08）

| AC | 验证内容 | 执行证据 | 结论 |
|---|---|---|---|
| AC-01 | 弹窗对接真实 `GET /api/v1/merchant/assets`（`limit=24&status=ACTIVE`），过滤 `BLOCKED`，多选回显并写入输入坞独立素材胶囊 | `apps/web-merchant/src/pages/workbench/workbench-asset-picker.test.tsx` 通过；`WorkbenchPage.tsx` 已移除旧版纯文本拼接 | 通过 |
| AC-02 | 仅选素材直接发送、附件混用、单轮上限 6 项前后端双重拦截（前端拦截提示 / 后端 422） | `agent-selected-assets.pg-redis.integration.test.ts` + `workbench-asset-picker.test.tsx` 通过 | 通过 |
| AC-03 | 多租户隔离、门店归属（`BRAND_SHARED` / 同店 `STORE_ONLY`）、`TRASHED`/`BLOCKED` 拦截与 `WARNING` 放行 | 真机 PG+Redis 集成测试 5 类素材全覆盖通过；`findAssetsByIds` 强制显式 `tenantId` + `tenantWhere` | 通过 |
| AC-04 | 积分预检最前置（402）与幂等重放一致性（同键同参复用 / 篡改返回 409） | `agent-selected-assets.pg-redis.integration.test.ts` + `agent-turn-resend.pg-redis.integration.test.ts`（3/3）通过 | 通过 |
| AC-05 | Agent 全量元数据注入（含 `WARNING` 合规提醒）+ 支持视觉时按顺序截断至前 4 张 + 纯文本/签名失败/执行前失效平滑降级 | `apps/agent-worker/src/adapters/selected-asset-resolver.adapter.test.ts`（3/3）通过 | 通过 |
| AC-06 | 会话历史回放单次批量查询投影 `selectedAssets`，已删/下线脱敏降级为灰态不可点胶囊 | `agent-selected-assets.pg-redis.integration.test.ts` + `workbench-asset-picker.test.tsx` 通过 | 通过 |
| AC-07 | 执行中排队编辑态禁用 `+` 菜单「从素材库挑选」；含素材排队项禁用「补充到当前任务」并保留草稿素材 | `WorkbenchComposer.tsx`、`workbench-liquid-menus.tsx`、`workbench-queue-strip.tsx` 及 `packages/ui` 回归单测（8/8）+ `web-merchant` 回归单测（29/29）通过 | 通过 |
| AC-08 | UI 门禁、无障碍与窄屏适配 | `pnpm check:constraints` 全绿（30/30 + T1/T2 + U1–U8 + UI 规范）；`web-design-guidelines` 离线逐行审计 0 P0 / 0 P1 | 通过 |

## 2. 双 UI 门禁与 `web-design-guidelines` 离线逐行审计

- **V4 视觉与非 demo 质感核查（`lingshu-ui-ux`）**：
  - 居中 `Modal size="lg" viewport="stable"` 锁外壳防筛选跳动，禁用抽屉（U7 通过）。
  - 16:10 精致画廊卡片网格（3 列，`< 640px` 2 列）、磨砂勾选圆环 + 明亮科技蓝选中态、琥珀磨砂「需留意」角标、视频时长角标、音频科技蓝微光底、3×2 等比骨架屏。
  - 输入坞与对话流气泡统一采用 `.workbench-asset-chip` 32px 缩略图胶囊，失效态虚线灰底禁预览，全站零硬编码色值、零紫色、零业务层原生表单控件、零裸露内部 `ast_*` ID。
- **`web-design-guidelines` 离线逐行审计（`references/command.md`）**：
  - 搜索框已补 `name="assetSearch"`、`autoComplete="off"`、`spellCheck={false}`、`aria-label` 与规范省略号 `…`。
  - 卡片支持 `role="checkbox"`、`tabIndex={0}`、`aria-checked`、`aria-disabled` 与 `Enter`/`Space` 键盘切换，图片带显式 `width`/`height` 与 `loading="lazy"`，动效支持 `motion-reduce:transition-none`，标题容器带 `min-w-0` + `truncate`。
  - 审计结果：**0 P0 / 0 P1**。

## 3. 验证命令与证据汇总

- `pnpm check:constraints`：全绿（SQL: 68, TS: 2128, UI: 908；30/30 约束测试 + UI 规范全绿）。
- 构建与类型检查：`@lingshu/shared`、`@lingshu/db`、`@lingshu/agent-runtime`、`@lingshu/ui` 构建通过；`apps/api`、`apps/agent-worker`、`apps/web-merchant` `typecheck` 零报错。
- 单元测试与回归：`agent-worker` 3/3、`packages/ui` 8/8、`web-merchant` 29/29 全绿。
- 真机 PG + Redis 集成测试（`TEST_DATABASE_URL` + `TEST_REDIS_URL`）：`apps/api` 3/3 全绿，`afterAll` 已彻底清理测试租户全部数据，零脏数据残留。
