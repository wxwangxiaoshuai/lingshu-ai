# 960: Multi-Agent 异步委派、事件 Handoff 与 TaskGraph/OTel 观测飞轮（L5）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/ui,packages/agent-runtime,apps/agent-worker,apps/api,apps/web-merchant,apps/web-admin |

## 一句话描述

交付 Session 内主/子 Thread 异步与同步委派（delegate_to_agent，depth<=2，权限收窄）、跨会话 9 态防环 Handoff 闭环、Turn 级 TaskGraph 双端实时投影、证据固定与确定性 Dry-Run Fork 沙箱、W3C traceparent/OTel GenAI 跨进程追踪及 SessionDatasetExportPort 飞轮只读底座。

## 背景

承接 Feature 963/962/961，落实 Durable Agent Runtime v2 L5 顶层设计，完整释放总管家 + 11 位数字员工并行协同与生产级观测治理能力。

## 关键决策

- **合理复用 JEV（Feature 959）轻量裁决能力，严禁硬套**：`@lingshu/model-runtime` 已具备 `jev.choice` / `jev.noul` / `jev.score` 三原语（专用轻量模型主用 + LLM 自动兜底，默认策略 `jev.default`）。在 960（L5）中限定用于「跨会话 Handoff 触发边界快检」与「子任务交付物轻量质量/跑题快检」；多员工委派选人由总管家 LLM 结合 Preset 直接决策，**严禁**在商家端普通主对话前增加串行意图分类（保护 TTFT）。
- **跨层追踪契约**：与 955 / 956 协同对齐 `agentTrace: { sessionId, threadId, turnId, runId, stepSeq }`，串联 OTel GenAI 追踪与 `model_invocation_logs` 精确对账。
- **双端产品边界与暂缓演进登记（2026-12-13 拍板）**：
  - 商家端保持反 ERP 轻量化：总管家自动决策同步/异步委派（不加手动切换按钮），子员工触发 L2/L3 审批原位浮出主对话流，跨会话 Handoff 以对话流「交接回执卡 + 居中 Modal」承接（严守五类动作与 U7 零抽屉）。
  - 管理端复用并升级既有 `admin-agent.routes.ts` 后端，交付「Agent 观测与回放」双 Tab 页面（Tab 1 运行监控与熔断、Tab 2 会话回放与零副作用 Dry-Run Fork 沙箱 + 单点导出脱敏 JSONL 样本）。
  - 本期暂缓的 4 项能力（DEF-01 商家端独立交接中心列表、DEF-02 管理端独立 Eval/样本集后台、DEF-03 独立全局 OTel 火焰图大盘、DEF-04 商家端手动转后台异步开关）已在 [PRD 第 7.1 节](spec/PRD.md#71-暂缓演进登记表deferred-backlog--避免遗忘) 完整登记底座与启动触发条件。
- **UI 视觉与体验硬基线（2026-12-13 确认）**：960 及后续全部 UI 实现必须严格对齐 **Feature 957（`957-cross-portal-ui-refinement`）已冻结的双端整体风格与六类布局范式**（浅云冷灰底板、深海蓝主标题、28px 紧凑操作按钮、任务画布原生一体与跨 Agent 共享复用、管理端指标概览/状态清单/对照工作区），杜绝风格割裂与二次返工。

## 产物与上下文索引

- [产品规格说明书（PRD · 有效需求与 AC 维护源）](spec/PRD.md)
- [技术设计方案（TECH_DESIGN · 待评审）](design/TECH_DESIGN.md)
- [代码设计附录（CODE_DESIGN · for review check）](design/CODE_DESIGN.md)
- [技术方案图解审阅版（HTML · file:// 可直接预览）](design/TECH_DESIGN.html)
- [业务测试计划（TEST_PLAN · 规划就绪，待 T1~T7 实现后执行）](test/TEST_PLAN.md)
- [双端高保真静态原型（957 风格对齐 · file:// 可直接预览）](spec/prototype/index.html)
- [Feature 957 冻结双端设计地图](../../957-cross-portal-ui-refinement/spec/PAGE_PATTERNS.md)
- [素材索引](context/_INDEX.md)
