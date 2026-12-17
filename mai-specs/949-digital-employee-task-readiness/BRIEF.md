# 949: 数字员工任务准备、技能交付与双端体验升级

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/ui,apps/api,apps/web-admin,apps/web-merchant,apps/agent-worker,packages/agent-runtime |

## 一句话描述

承接 950，交付员工三 Tab 精修与资源双视图、四区档案及工作台技能联动，打通结构化任务准备、真实授权与审批提示、Markdown 样例和手动档案配置。

## 背景

员工版本的三段静态说明无法随技能和商家授权变化。以已确认的 V2 原型为基线，让商家在委派前理解需要提供的内容、可参考的资料和执行边界，避免重复索取或承诺越权能力。

## 关键决策

以 6d6032e 为生产基线。保留 V2 视觉方向，每个技能手填档案三栏，展示与执行分离，权限与资料按商家实际状态校验。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [PRD 与验收标准（唯一维护源）](spec/PRD.md)
- [任务准备配置与商家联动原型](spec/prototype/index.html)
- [技术方案与实施顺序](design/TECH_DESIGN.md) · [图解审阅](design/TECH_DESIGN.html)
- [设计评审](review/design_review.md) · [业务验收计划](test/TEST_PLAN.md)
- [管理端 AI 配置助手讨论纪要（后续独立立项）](design/admin-ai-followup.md)
- [实施记录、界面审计与待验收项](review/implementation.md)
- [代码审查及最新验收状态](review/code_review.md)

按用户要求于 2026-12-17 结项，未覆盖的业务验收场景详见代码审查报告。
