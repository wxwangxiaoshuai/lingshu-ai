# 弹窗固定视口与内部细滚动 技术方案

> Feature：[951](../BRIEF.md) | 有效需求来源：本文件「需求依据与验收」（会话 2026-12-16 确认，无 PRD） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main` `bba1094` | 状态：已落地

## 需求依据与验收

来源是 [BRIEF](../BRIEF.md) 与 2026-12-16 会话。用户确认三条决策后，本节省为该 Feature 的验收维护位置。后补 PRD 时应迁入这些 AC ID，并保留本节为历史快照。

**目标。** 切换弹窗内部 Tab 或步骤时，外壳不再因内容变高而上下跳动。放不下的内容在弹窗内部滚动，滚动条为 thin。

**范围。** `packages/ui` 的 `Modal` 与 `AlertDialog`；shop、checkout、gateway 三种外观的外壳高度；商家端与管理端里主内容会替换的现有弹窗。桌面端目录不在当前仓库，不纳入。

**不做。** 不改弹窗宽度档（md 520 / lg 760 / xl 1040，以及三种外观已有宽度）。不把短表单拉成统一高度。不新做脚本滚动条。不把 `AlertDialog` 并入 Modal 高度档。不使用抽屉。

| ID | 可判定行为 |
| --- | --- |
| AC-01 | 默认 `viewport="hug"`：外壳高度随内容，上限 `calc(100dvh - 2rem)`。超出后只在内容区滚动。多一行校验文案时外壳可以变高，直到撞到上限。页脚贴在外壳底部。 |
| AC-02 | `viewport="stable"` 且 `appearance="default"`：打开期间外壳高度不变。md `min(36rem, calc(100dvh - 2rem))`，lg `min(44rem, calc(100dvh - 2rem))`，xl `min(48rem, calc(100dvh - 2rem))`。切换 Tab、步骤或用骨架替换正文时，外壳盒高不变。 |
| AC-03 | 一个弹窗只有一个纵向滚动层。`scroll="body"` 时只有内容区滚动。`scroll="pane"` 时内容区不滚动，由内部唯一一层吃掉剩余高度；摘要、Tab 或步骤条、页脚保持可见。横向宽表滚动可以另外存在。 |
| AC-04 | `AlertDialog` 继续贴内容，不使用 md/lg/xl 高度。外壳上限 `calc(100dvh - 2rem)`。说明或附加内容过长时只滚动中间区域，标题和底部按钮保持可见。遮罩仍不可点关闭。 |
| AC-05 | shop、checkout、gateway 不读取 `viewport` 高度档。shop 外壳高度为 `min(790px, calc(100dvh - 2rem))`（现有套餐网格规则扩到全部 shop）。checkout 外壳高度为 `min(44rem, calc(100dvh - 2rem))`。gateway 保持 `h-[min(755px,91dvh)]`。三者内部切换档位、支付方式或页签时外壳高度不变。 |
| AC-06 | 弹窗滚动层使用现有 thin：`scrollbar-width: thin`，WebKit 滑块宽 6px，颜色 `var(--color-outline)`。不新增假滚动条组件。 |
| AC-07 | 下列弹窗改为 stable，且切换主内容时外壳不跳：管理端订单详情、商家端订单详情、管理端租户详情、AI 偏好记忆、自定义连接器向导。前四个里摘要和 Tab 固定，当前面板滚动；向导的步骤条固定，当前步骤滚动。 |
| AC-08 | 画廊浮层区同时展示 hug 短表单和 stable 双 Tab。两条 Tab 文案高度不同，外壳高度不变。 |
| AC-09 | 焦点陷阱、Esc 关闭、关闭后焦点回位保持现状。滚动层可用键盘滚动。`web-design-guidelines` 对改动文件离线逐行审计，P0/P1 清零。 |

## 1. 方案概述

### 1.1 设计目标和设计原则

用户打开带 Tab 的详情时，要能切换页签而不看到整窗跳动；短表单仍紧贴内容。成功标准是 AC-01 到 AC-09。

复用 `packages/ui` 的 `Modal`、`AlertDialog`、`ScrollArea`、`tokens.css` 全局细滚动条，以及 shop 套餐网格已经写过的固定高度。业务页只传 `viewport` / `scroll`，不在 `apps/*` 写高度、颜色或滚动条样式。色值只出现在 `tokens.css`。对照 `docs/design/lingshu-design-v4.html` 与 `lingshu-ui-ux`：居中 Modal、零抽屉、业务层零原生表单控件。

`viewport` 默认 `hug`，现有短表单不用改调用。三种专用外观已经有自己的宽度和顶底结构，高度规则写在外观上，避免调用方再记一套 size。

### 1.2 整体架构

```mermaid
flowchart LR
  page["业务弹窗"] --> modal["Modal"]
  modal --> hug["hug: 贴内容 + 上限"]
  modal --> stable["stable: 按 size 锁高"]
  modal --> stage["shop / checkout / gateway 舞台高度"]
  hug --> scrollBody["内容区 thin 滚动"]
  stable --> scrollBody
  stable --> scrollPane["pane: 摘要与 Tab 固定"]
  alert["AlertDialog"] --> alertScroll["标题与按钮固定, 说明区 thin 滚动"]
```

无数据库、接口和权限变更。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
| --- | --- | --- | --- | --- |
| 谁锁高 | 默认 hug；主内容会替换的弹窗显式 `viewport="stable"` | 全档位永远同高会让两字段表单出现大块空白。漏标 stable 的 Tab 弹窗仍会跳，所以 AC-07 点名现有替换型弹窗 | 2026-12-16 已确认 | §2.3.1 |
| 高度数字 | md 36rem、lg 44rem、xl 48rem，并与视口上限取 min | 数字是布局常量，放在 `dialog.tsx`，与现有宽度写法一致。过矮会让首屏动作落到滚动区，页脚动作仍可见 | 方案取舍，可在评审时改数字 | §2.3.1 |
| 专用外观 | 不并入 size 高度档；补上各自稳定外壳 | checkout 新增 44rem 锁高，短收银台会出现留白。留白换掉支付方式切换时的跳动 | 2026-12-16 已确认原则；44rem 为方案取值 | §2.3.2 |
| 滚动层 | 内容区或唯一 pane，二选一；thin 用 token 类 | 摘录块和内容区同时可滚时去掉摘录块的 max-height。长 JSON 会拉长单条滚动 | 2026-12-16 已确认 | §2.3.3 |
| 确认框 | AlertDialog 单独上限，不引入 viewport | 长说明才能看见滚动，短确认视觉不变 | 2026-12-16 已确认 | §2.3.2 |

## 2. 详细设计方案

### 2.1 数据流

无请求和状态机变化。打开弹窗时高度类由 props 一次算完，子树替换不改这些类。

失败与边界：

- 视口矮于锁定高度时，`min()` 退到 `calc(100dvh - 2rem)`，内容区继续滚动，页脚仍在壳内。
- `scroll="pane"` 且 `viewport="hug"` 且外观为 default：按 body 滚动。pane 需要有界高度才滚得起来，hug 没有。
- 加载失败的 `InlineCallout` 放在滚动层里，不改变外壳高度类。

### 2.2 组件契约

现有 `Modal` 增加两个可选属性，默认值保持今天的贴内容行为。`appearance` 不为 `default` 时忽略 `viewport`。

```tsx
export type ModalViewport = 'hug' | 'stable';
export type ModalScroll = 'body' | 'pane';

// 设计示意，已按此落入 packages/ui/src/dialog.tsx
viewport?: ModalViewport; // 默认 'hug'；仅 appearance="default" 生效
scroll?: ModalScroll;     // 默认 'body'
```

`scroll="pane"` 时，内容区是 `flex min-h-0 flex-1 flex-col overflow-hidden`。业务把固定条放在普通块里，把唯一滚动层放在带 `modal-scroll`、`min-h-0`、`flex-1`、`overflow-y-auto` 的节点上。优先复用已有 `ScrollArea`，并给它补上 `modal-scroll` 与 `min-h-0 flex-1`。不新增滚动组件，画廊不必登记新导出。

稳定高度只写在 `packages/ui/src/dialog.tsx`：

| size | 外壳高度类 |
| --- | --- |
| md | `h-[min(36rem,calc(100dvh-2rem))]` |
| lg | `h-[min(44rem,calc(100dvh-2rem))]` |
| xl | `h-[min(48rem,calc(100dvh-2rem))]` |

内容区与 AlertDialog 说明区、pane 滚动层共用 `tokens.css` 中的 `.modal-scroll`（6px、`var(--color-outline)`）。全局 `*` 细滚动条保留，这层类保证浮层滚动条不回退成系统粗条。

必须改为 stable 的调用：

| 调用 | 现有 size | scroll | 固定条 |
| --- | --- | --- | --- |
| `AdminOrderDetailModal` | lg | pane | 提示、摘要、Tab |
| `MerchantOrderDetailModal` | md | pane | 抬头、金额、Tab |
| `TenantsPage` 租户详情 | lg | pane | 身份区、Tab |
| `AiPreferenceModal` | lg | pane | 容量、新建表单、Tab；去掉 `max-h-80` |
| `CustomConnectorWizardModal` | lg | pane | 三步按钮条 |

偏好弹窗的新建表单是可选块。它和容量、Tab 同为不滚动的头部。头部过高时，实现把新建表单放进滚动层，只留容量和 Tab，避免头部把列表面积挤没后被 `overflow-hidden` 裁掉。

其余 Modal 保持默认 hug。`AboutDialog`、改价、退款、删除确认都不锁高。

### 2.3 分模块详细设计

#### 2.3.1 默认 Modal

文件：`packages/ui/src/dialog.tsx`。今天外壳只有 `max-h-[calc(100dvh-2rem)]`，内容区 `overflow-y-auto`，所以高度跟着子节点走，居中平移把跳动放大到上下两边。

hug 继续用这个上限。stable 在上限之外加上表中的高度类，使短 Tab 也占满同一盒子。页脚保持 `shrink-0`。骨架和正文都放在同一内容区，不另写高度。

画廊 `apps/web-admin/src/gallery/sections/OverlaySection.tsx` 增加一个 stable 示例：两个高度差很多的 Tab。现有短 Modal 示例留作 hug。

组件规范 `.agents/skills/lingshu-ui-ux/references/components.md` 的 Modal 行补一句：替换主内容时用 `viewport="stable"`，滚动只用一层 thin。

#### 2.3.2 AlertDialog 与三种舞台

`packages/ui/src/alert-dialog.tsx` 现为贴内容的 420px 宽面板。改为纵向 flex，`max-h-[calc(100dvh-2rem)]`。标题固定，说明和 `children` 进入 `.modal-scroll`，取消与确认固定在底部。不增加 `viewport`。

shop：`packages/ui/src/billing-stage.css` 里 `.billing-shop-dialog:has(.billing-plan-grid)` 在宽屏已是 `min(790px, calc(100dvh - 2rem))`。把这条高度接到全部 `.billing-shop-dialog`，窄屏同样生效。套餐周期和积分包档位切换时外壳不再变高。内容区沿用 Modal 的滚动层。

checkout：在 `dialog.tsx` 的 checkout 宽度类上增加 `h-[min(44rem,calc(100dvh-2rem))]`。宽度仍是 `min(736px, 95vw)`。内容超出时只滚 Modal 内容区。`.cashier-checkout` 不再叠加第二根纵向滚动条。

gateway：高度类不动。`gw-inside` 已经是滚动层，内部再写 `max-h-* overflow-y-auto` 的摘录改成正文流。例外是试跑对话 `ModelPlaygroundModal`：对话记录作为 pane，输入区留在滚动层外。

#### 2.3.3 去掉双滚动

规则：Modal 内容区已经能滚时，子块不再设 `max-height` + `overflow-y`。子块只有在自己是唯一滚动层（pane 或整窗很短、外壳不会滚的摘录）时保留上限。

审计并按规则改这些现有上限：

- gateway：`InvocationDetailModal`、`AsyncJobDetailModal` 的摘录上限去掉，并入 `gw-inside`。
- `ModelPlaygroundModal` 的对话记录改为 pane。
- `JobDetailModal`、`HitlRuleBatchModal`、`BatchImportModal`、`QualificationPreviewModal`、`MerchantLedgerDetailModal`：外壳若会滚，去掉内层纵向滚动；图片预览可以保留「适中视口内的单层滚动」，不能再包一层。

宽表的横向滚动和 `sticky` 操作列保持原规范，不算第二根纵向条。

### 2.4 供评审的代码设计

下面是设计示意。生产实现在 `packages/ui` 与各调用点，行为以单测和画廊测量为准。

审查点：hug 是否真的不加高度类；stable 是否按 size 取表；非 default 外观是否忽略 `viewport`；pane 在 hug 上是否回退成 body；页脚是否在滚动层外。

```tsx
const stableHeightClass = {
  md: 'h-[min(36rem,calc(100dvh-2rem))]',
  lg: 'h-[min(44rem,calc(100dvh-2rem))]',
  xl: 'h-[min(48rem,calc(100dvh-2rem))]',
} as const;

function shellHeight(appearance: ModalAppearance, viewport: ModalViewport, size: ModalSize) {
  if (appearance === 'gateway') return 'w-[min(1000px,96vw)] h-[min(755px,91dvh)]';
  if (appearance === 'shop') return 'w-[min(970px,96vw)]';
  if (appearance === 'checkout') return 'w-[min(736px,95vw)] h-[min(44rem,calc(100dvh-2rem))]';
  const lock = viewport === 'stable' ? stableHeightClass[size] : '';
  return `${modalSizeClass[size]} max-h-[calc(100dvh-2rem)] ${lock}`;
}

function bodyLocksScroll(appearance: ModalAppearance, viewport: ModalViewport, scroll: ModalScroll) {
  if (scroll !== 'pane') return false;
  if (appearance !== 'default') return true;
  return viewport === 'stable';
}
```

shop 的稳定高度放在 `.billing-shop-dialog`，不放进上面的宽度字符串，避免和现有 790px 舞台拆成两处。

pane 调用形态：

```tsx
<Modal size="lg" viewport="stable" scroll="pane" title="订单详情" footer={footer}>
  <div className="shrink-0">{summaryAndTabs}</div>
  <ScrollArea ariaLabel="当前页签" className="modal-scroll min-h-0 flex-1">
    {tabPanel}
  </ScrollArea>
</Modal>
```

`ScrollArea` 需要把 `className` 接到滚动节点上（今天已经接到根节点）。实现时确认 `min-h-0 flex-1` 能赢得父级 flex，否则页签面板不会滚。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| --- | --- | --- | --- |
| stable 短页签下方留白 | 短页签看起来空，这是锁高的结果 | 只对会替换主内容的弹窗启用；页脚动作仍贴底 | 订单详情两个页签对比，量外壳高度 |
| 偏好弹窗新建表单太高 | pane 头部把列表挤出可视区 | 表单过高时把表单放进滚动层，容量和 Tab 仍固定 | 打开新建表单后列表仍可滚，外壳高度不变 |
| 漏改的内层 `max-h` | 出现两根纵向滚动条 | §2.3.3 的文件清单逐个看滚轮落点 | 浏览器里分别滚动摘录和外壳 |
| 矮视口 | 锁定高度被上限截断 | `min()` 退到视口内，页脚留在壳内 | 高度约 700px 的窗口打开 lg stable |

## 4. 兼容性考量

| 端 | 是否兼容 | 行为变化 | 发版 |
| --- | --- | --- | --- |
| 未传新 props 的 Modal | 兼容 | 仍贴内容，仅滚动条类名更明确 | 与 UI 包一起 |
| shop / checkout | 调用签名兼容 | 外壳改为稳定高度，短内容下方可能留白 | 与 UI 包一起 |
| gateway | 兼容 | 高度不变；摘录块不再自带滚动 | 与 UI 包一起 |
| AlertDialog | 调用签名兼容 | 超长说明改为内部滚动，短确认不变 | 与 UI 包一起 |

无数据迁移。商家端和管理端同时使用 `@lingshu/ui`，一次发布即可。

## 5. 任务分解

| 任务 | 关联 | 变更文件 | 前置 | 交付与验收 |
| --- | --- | --- | --- | --- |
| T1 Modal 高度与滚动契约 | AC-01 AC-02 AC-03 AC-06 | `packages/ui/src/dialog.tsx`、`packages/ui/src/tokens.css`、`packages/ui/src/scroll-area.tsx`、`components.md` | 无 | hug 无锁定高度类；stable 按 size 锁高；pane 在 hug 上回退；`.modal-scroll` 为 6px thin |
| T2 确认框与舞台外壳 | AC-04 AC-05 | `alert-dialog.tsx`、`billing-stage.css`、`dialog.tsx` checkout 类 | T1 | 长说明滚动且按钮可见；shop 全部锁 `min(790px, calc(100dvh - 2rem))`；checkout 锁 44rem；gateway 高度类不变 |
| T3 替换型弹窗 | AC-07 | 订单详情两端、`TenantsPage` 详情、`AiPreferenceModal`、`CustomConnectorWizardModal` | T1 | 切换 Tab 或步骤时外壳盒高不变；固定条可见；只有一个纵向滚动层 |
| T4 双滚动清理 | AC-03 AC-06 | §2.3.3 列出的 gateway 与摘录弹窗 | T1 | 内容区滚动时子块不再有第二根纵向条；试跑对话由记录区滚动 |
| T5 画廊与单测 | AC-08 AC-09 | `OverlaySection.tsx`、`packages/ui` 新增 `dialog.test.tsx`，扩展现有 AlertDialog 用例 | T1 T2 | 画廊可切换高度不同的 Tab；单测断言高度类和确认框结构 |
| T6 审计与浏览器 | AC-09 | 上述改动文件 | T3 T4 T5 | `web-design-guidelines` 离线逐行审计 P0/P1 清零；浏览器核对订单详情两端、租户详情、短表单、AlertDialog、shop 档位、checkout |
