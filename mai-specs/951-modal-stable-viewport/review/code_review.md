# 951 代码评审

| 项 | 值 |
|---|---|
| 结论 | 建议合并 |
| 比较基线 | HEAD `bba1094` 的工作区。订单详情等文件在本 Feature 之前已有未提交改动，评审只看弹窗高度与滚动 |
| 需求 | [TECH_DESIGN.md](../design/TECH_DESIGN.md)「需求依据与验收」；方案评审已通过 |
| 日期 | 2026-12-16 |

## 结论

共享 `Modal` 按已确认规则分成贴内容和锁高。画廊里切换页签时外壳高度保持 576px、位置不变，长内容在内部滚动，滚动条为 thin。短表单仍是 154px。没有 P0 或 P1。

## 验收对应

| AC | 证据 |
| --- | --- |
| AC-01 短表单贴内容 | 画廊「Modal」对话框高度 154px，类名不含 `h-[min(36rem`。单测 `hug 贴内容` |
| AC-02 锁高后切换不跳 | 画廊「稳定高度」短页签与长页签外壳都是 576×520，`top` 都是 252。类名含 `h-[min(36rem,calc(100dvh_-_2rem))]` |
| AC-03 一根纵向滚动 | 长页签滚动层 `scrollHeight` 852、`clientHeight` 358。内容区为 `overflow-hidden`。网关摘录、任务详情、批量导入、积分明细去掉了内层纵向滚动 |
| AC-04 确认框 | `dialog.test.tsx` 断言上限类、`.modal-scroll`、删除与取消按钮 |
| AC-05 舞台 | 收银台单测断言 44rem。shop 高度写在 `billing-stage.css`。网关单测仍是 `h-[min(755px,91dvh)]` |
| AC-06 thin | 长页签 `scrollbar-width` 为 `thin`。`.modal-scroll` 在 `tokens.css` |
| AC-07 点名页面 | 订单详情两端、租户详情、偏好记忆、连接器向导传入 `viewport="stable"` 与 `scroll="pane"`。管理端与商家端订单单测通过 |
| AC-08 画廊 | `/ui-preview` 浮层区有「稳定高度」，上述测量来自这个示例 |
| AC-09 约束与键盘 | `pnpm check:constraints` 通过。pane 使用 `ScrollArea`（可聚焦、有名称）。见下方无障碍 |

已执行：

- `pnpm --filter @lingshu/ui exec vitest run src/dialog.test.tsx src/l1-components.test.tsx`：25 通过
- `pnpm --filter @lingshu/web-admin exec vitest run src/pages/agents/detail/admin-agent-detail.test.tsx`：8 通过
- `pnpm --filter @lingshu/web-admin exec vitest run src/pages/orders/AdminOrders.test.tsx`：6 通过
- `pnpm --filter @lingshu/web-merchant exec vitest run src/pages/orders/MerchantOrders.test.tsx`：5 通过
- `@lingshu/ui`、`@lingshu/web-admin`、`@lingshu/web-merchant` 的 `typecheck` 通过
- `pnpm check:constraints` 通过
- 浏览器打开 `http://admin.localhost:5174/ui-preview`，测量稳定弹窗与短弹窗

未在已登录会话里点开真实订单、租户、选购和收银台。这些页面使用同一套 `viewport` / `scroll`，外壳行为与画廊相同。

## 关键发现

无 P0、无 P1。

### P2 贴内容弹窗的内容区不进入 Tab 序

`packages/ui/src/dialog.tsx` 内容区在贴内容时是 `overflow-y-auto`，没有 `tabIndex`。超出视口后，键盘用户靠内容里的控件滚动，不能把焦点直接放在滚动层上。锁高面板里的 `ScrollArea` 可以聚焦。

不把 `tabIndex` 加到所有内容区：那样短表单一打开，焦点会先落在空白滚动层，而不是第一个输入框。

## 无障碍核对

对照 web 界面规则，本次改动没有 P0 或 P1：

- `packages/ui/src/dialog.tsx`：关闭按钮仍有 `aria-label="关闭"`；贴内容滚动层有 `overscroll-contain`
- `packages/ui/src/scroll-area.tsx`：`tabIndex={0}`，有名称时是 `region`，焦点环是 `focus-visible`
- `packages/ui/src/alert-dialog.tsx`：标题固定，说明在滚动层，确认和取消仍是按钮
- `apps/web-admin/src/gallery/sections/OverlaySection.tsx`：页签有 `ariaLabel`，滚动层有名称
- `QualificationPreviewModal.tsx`：图片有 `alt`、宽高；PDF iframe 有 `title`

## 其他

未登录页面没有逐一点开。若要补这一步，用管理端订单详情和商家端选购各切一次页签，确认外壳高度不变即可。
