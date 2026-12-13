# 961: Session 级双轨 SSE 实时流网关与商家端工作台升级（L4）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/ui,apps/api,apps/agent-worker,apps/web-merchant |

## 一句话描述

彻底替换旧 /runs/:runId/stream 与 nextRunId 串流逻辑，交付按 sessionId 订阅的 PG seq 事实追平/snapshot.reset + Redis Pub/Sub 增量预览双轨 SSE 网关，并同步升级商家端 /workbench 支持多端一致重连、排队编辑撤回与等待态/异常核实卡原位交互。

## 背景

承接 Feature 963/962，落实 Durable Agent Runtime v2 L4 顶层设计，解决短命 runId 900s 过期与多端不同步问题，零历史兼容债一次性到位。

## 关键决策

- **运行中发送框双模式**：存在活跃 Turn 时默认回车 = **排入下一条队列**（`SEPARATE_QUEUE`），输入框旁提供轻量切换「插入纠偏（Steer）」，提交一次后自动复位。
- **大长会话与 `snapshot.reset` 边界**：`snapshot.reset` 缺口阈值锁定 **200 条**；首次建连或触发 `snapshot.reset` 下发**最近 50 条**投影消息 + 活跃/排队 Turn + 未决等待项 + `hasEarlier`/`oldestSeq`，向上滚顶按 `beforeSeq` 分页加载。
- **非人工等待态与 `CANCELLING` 呈现**：复用竖向步骤轨（`StepRail`）+ 原位轻状态胶囊与输入框上方单行运行态控制条（空闲时完全隐藏），严禁堆砌后台任务栏或工作台抽屉。
- **异常核实卡（`ManualReconcileCard`）误操作防护与防漂移**：归属 `lingshu.business`，走白名单 `DIRECT_API: turn.reconcile_decide`；仅「放弃任务」触发轻量 `AlertDialog` 二次确认，其余两项单步提交并原地收敛；`personalOnly=true` 且非本人只读禁用。
- **多端全量实时同步与零历史兼容债**：同一会话多端通过 Session 级双轨 SSE 实时同步消息、排队增删改、运行态控制与卡片终态；彻底删除 `/runs/:runId/stream`、`/runs/:runId/cancel`、`consumeAgentRunSse`、`nextRunId` 与 `resumeRunId`。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求与 AC 唯一维护源）](spec/PRD.md)
- [商家端工作台交互原型（静态 HTML）](spec/prototype/index.html)
- [技术设计方案（TECH_DESIGN）](design/TECH_DESIGN.md) | [HTML 审阅版](design/TECH_DESIGN.html)
- [供评审代码设计（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案评审（design_review）](review/design_review.md)
- [代码评审与复评报告（code_review）](review/code_review.md)
