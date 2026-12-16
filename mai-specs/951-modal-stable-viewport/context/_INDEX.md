# 素材索引 — 951

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 共享 Modal（packages/ui/src/dialog.tsx）的 md/lg/xl 只固定宽度（520/760/1040px）；默认外观高度随内容撑开，仅用 max-h-[calc(100dvh-2rem)] 封顶，内容区 overflow-y-auto。带 Tab 的详情弹窗切换页签时整窗高度会跳。
- gateway 外观已固定高度 h-[min(755px,91dvh)]；shop、checkout 为专用壳，宽度单独约定。
- packages/ui/src/tokens.css 已有全局 thin 滚动条（scrollbar-width: thin 与 6px WebKit thumb）。ScrollArea 仍基于原生 overflow。
- 商家端与管理端大量业务弹窗复用该 Modal，订单详情等带 Tabs 的弹窗是抖动的典型场景。当前仓库 apps 下未见 desktop-agent。

## 开放问题

已于 2026-12-16 确认，结论见 [BRIEF 关键决策](../BRIEF.md)，验收条目见 [技术设计](../design/TECH_DESIGN.md) 的「需求依据与验收」。
