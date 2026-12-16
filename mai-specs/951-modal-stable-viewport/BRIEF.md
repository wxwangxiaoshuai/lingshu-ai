# 951: 弹窗固定视口与内部细滚动

| 项 | 值 |
|---|---|
| Phase | done |
| 完成日期 | 2026-12-16 |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/ui, apps/web-admin, apps/web-merchant |

## 一句话描述

按内容规划并固定 Modal 高度，切换内部 Tab 时不再因高度变化抖动；超出部分在弹窗内用细滚动条滚动。

## 背景

现有共享 Modal 只固定宽度，高度随内容撑开。带 Tab 的弹窗在切换页签时整窗上下跳动。需要在商家端与管理端全局按页面内容规划尺寸并固定，内容放不下时在弹窗内部滚动，滚动条使用 thin。

## 关键决策

- 2026-12-16 确认：短表单继续贴内容，只受视口上限约束；主内容会随 Tab、步骤或加载替换的弹窗用 `viewport="stable"` 按 size 锁外壳高度。
- 2026-12-16 确认：`AlertDialog` 保持紧凑，只加视口上限和内部细滚动。shop / checkout / gateway 保留各自舞台尺寸，不并入 md / lg / xl 高度档；舞台内部切换时外壳高度不变。
- 2026-12-16 确认：一个弹窗只有一个纵向滚动层，滚动条复用现有 thin。表格、日志、长文本和对话记录作为滚动层时，摘要、Tab 和页脚固定。
- 有效需求与验收维护在 [技术设计](design/TECH_DESIGN.md) 的「需求依据与验收」。
- 方案评审通过，见 [design_review.md](review/design_review.md)。代码评审建议合并，见 [code_review.md](review/code_review.md)。

## 验收记录

- 2026-12-16 管理端画廊 `/ui-preview`：锁高详情在短页签与长页签下外壳都是 576×520，位置不变；长内容在内部滚动，`scrollbar-width` 为 `thin`。短表单高度 154px。
- 同日通过 `dialog.test.tsx` 与 `l1-components.test.tsx`（25）、管理端订单与审批批量弹窗单测、商家端订单单测，以及 `@lingshu/ui` / `web-admin` / `web-merchant` 类型检查和 `pnpm check:constraints`。
- 登录后的订单、租户、选购和收银台没有逐页点开。这些页面使用同一套 `viewport` / `scroll`，外壳行为与画廊一致。按结项要求以此证据关闭。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [技术设计](design/TECH_DESIGN.md)（有效需求与 AC）
- [方案评审](review/design_review.md)
- [代码评审](review/code_review.md)
