# 957: 灵枢双端 UI 精装修与交互体验优化

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 待填 |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-merchant、apps/web-admin、packages/ui |

## 一句话描述

围绕商家端、管理端与共享组件，逐页审视视觉层级、操作路径、配色与状态反馈，结合设计讨论确定改进范围。

## 背景

现有双端已形成蓝绿品牌和共享组件体系，实际页面仍存在主次不清、重复信息、未开放入口与可用状态难以区分等问题。本阶段记录现状与待决策项。

## 关键决策

- 2026-12-12 确认先做视觉设计，保留目前的导航、工作台会话结构和业务逻辑。经营事项由经营驾驶舱承载。
- 首个深入设计对象为商家端数字员工。采用浅色机甲搭档、总管家主视觉和可选的团队协作示例。管理端后续减弱装饰，突出数据和异常。
- 2026-12-13 **原型冻结决策**：① 商家端侧栏按 `merchant-shell.js` 将 4 个未上线入口（经营驾驶舱、内容增长、全域获客、私域客户）收敛进「即将上线」弹出菜单；② 全量补齐缺省页/状态、管理端登录 5 态与顶栏交互、管理端 8 大运营页深化及 28 场景画廊；③ 商家端「设置 · 桌面执行端」保持 `desktop.html` 概念稿归档，本轮复刻暂不实现业务页，继续展示统一「即将上线」空态。

## 上下文索引

- **[正式产品规格（PRD.md · 原型已冻结）](spec/PRD.md)**
- **[逐页 1:1 原型复刻执行计划（REPLICATION_PLAN.md · Page 01~12）](spec/REPLICATION_PLAN.md)**
- **[技术方案与分批复刻任务（TECH_DESIGN.md · 待评审）](design/TECH_DESIGN.md)** · [图解审阅版 HTML](design/TECH_DESIGN.html)
- **[双端设计系统总控台（design-system.html）](spec/prototype/design-system.html)** · **[管理端运营页总览画廊（28 场景）](spec/prototype/admin-ops-gallery.html)**
- [双端页面设计地图（已冻结）](spec/PAGE_PATTERNS.md) · [总管家与共享聊天视图](spec/WORKBENCH_UI.md) · [数字员工视觉与交互说明](spec/DIGITAL_TEAM_UI.md) · [知识库设计说明](spec/KNOWLEDGE_UI.md)
- [素材索引](context/_INDEX.md)
