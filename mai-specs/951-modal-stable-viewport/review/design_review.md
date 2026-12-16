# 951 方案评审

| 项 | 值 |
|---|---|
| 结论 | 通过 |
| 方案 | [TECH_DESIGN.md](../design/TECH_DESIGN.md) |
| 需求来源 | 方案「需求依据与验收」（会话 2026-12-16，无 PRD） |
| 代码基线 | `main` `bba1094` |
| 日期 | 2026-12-16 |

## 结论

方案用两个可选属性解决已确认的跳动问题，默认仍贴内容，没有新依赖、新表或新滚动组件。AC-01 至 AC-09 都能落到现有 `Modal`、`AlertDialog`、`ScrollArea` 和 thin 滚动条上。可以按该方案实现。

## 证据

- `packages/ui/src/dialog.tsx` 第 30–34 行只固定宽度；第 66 行外壳仅有 `max-h`；第 114–118 行内容区 `overflow-y-auto`。高度因此跟着子树走，居中平移会把 Tab 切换放大成整窗跳动。
- 第 146–152 行：gateway 已有 `h-[min(755px,91dvh)]`；shop / checkout 只有宽度。与「三套舞台不并入 size 高度档」一致。
- `packages/ui/src/billing-stage.css` 第 515–518 行：套餐网格在宽屏已锁 `min(790px, calc(100dvh - 2rem))`。扩到全部 shop 是同一条规则，不是新舞台。
- `packages/ui/src/alert-dialog.tsx` 第 27 行是贴内容的 420px 面板，没有 Tab。单独加视口上限符合确认框决策。
- `packages/ui/src/tokens.css` 第 1460–1478 行已有全局 6px thin。`.modal-scroll` 是把这条规则钉在弹窗滚动层上，不新做滚动条。
- `packages/ui/src/scroll-area.tsx` 第 33–37 行 `className` 已经加在滚动节点上，pane 可以复用，不必新组件。
- 点名页面与代码一致：商家端订单详情是 `size="md"` 且带 Tab（`MerchantOrderDetailModal.tsx` 约第 123、196 行）；管理端订单详情、租户详情、偏好记忆、连接器向导都会替换主内容。

## 发现

无 P0、无 P1。

### P2 实现时沿用现有任意值写法

现有上限类是 `max-h-[calc(100dvh_-_2rem)]`（`dialog.tsx` 第 66 行）。新增高度类继续用同一种 Tailwind 任意值写法，避免空格被吃掉后高度不生效。不需要改方案。

### P2 不拆已经超长的业务文件

`TenantsPage.tsx` 与连接器向导已经超过单文件行数建议。本次只改弹窗外壳和滚动层，不借机拆文件。

## 减法

删掉 `viewport` / `scroll`、改成所有弹窗同一高度，短表单会出现大块空白，违反已确认决策。删掉 shop / checkout 的稳定高度，档位和支付方式切换仍会跳动。两处都保留。

## 测试缺口

没有独立测试计划。组件单测覆盖高度类和确认框结构；页面切换是否真的不跳，要在浏览器里看订单详情、租户详情、短表单、确认框、选购和收银台。这是实现阶段的验收，不阻断方案。

## 待验证

无。评审不修改方案正文。
