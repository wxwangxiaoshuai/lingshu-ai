# 918: 管理端审计日志

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-admin,apps/api,packages/db,packages/shared,packages/core-domains |

## 一句话描述

为平台运营交付全量审计检索与详情，并补齐登录、审批、计价、解绑、团队门店与队列运维等缺失写入。

## 背景

各业务已向 audit_logs 写入敏感操作，但管理端 /audit-logs 仍为即将上线占位，运营无法按商家、操作人、动作与追踪号检索溯源；登录、L2 审批、计价变更、商家解绑、设置页团队门店写操作和队列运维也尚未落审计。

## 关键决策

- 管理端只读检索 `audit_logs` 全表，含商家操作与内部流水，不隐藏。
- 本期补齐登录成功、L2 审批、计价变更、商家解绑、设置页团队/门店写操作、队列暂停恢复与死信重放；登录失败与退出不记。
- 新写入带客户端 IP，历史记录详情显示「未记录」。
- 不导出，先永久保留；查看审计本身不留痕。
- 交互：检索表 + 居中详情弹窗；中文摘要 + 字段对比；原始快照折叠。
- 权限沿用 `admin.audit.read`。
- 有效需求来源：[PRD](spec/PRD.md)。

## 上下文索引

- [PRD 产品规格](spec/PRD.md)
- [交互原型](spec/prototype/index.html)
- [技术方案](design/TECH_DESIGN.md)
- [方案审阅版](design/TECH_DESIGN.html)
- [代码设计附录](design/CODE_DESIGN.md)
- [方案评审](review/design_review.md)
- [代码评审](review/code_review.md)
- [业务测试计划](test/TEST_PLAN.md)
- [素材索引](context/_INDEX.md)
- [需求确认](context/lingshu-admin-audit-requirements.md)

## 交付结果

管理端 `/audit-logs` 已交付全量审计检索与居中详情；登录、审批、计价、解绑、团队门店与队列运维等缺失写入已补齐，新记录带客户端 IP。真机 PG + Redis 集成测试、前端测试与约束门禁已通过。已完成本地结项提交，未推送。
