# 962: 统一 Wait/Signal 挂起唤醒、Brain-Hands 解耦与运行中控制面（L3）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/agent-runtime,packages/capability-hub,apps/agent-worker,apps/api,apps/job-worker |

## 一句话描述

将 HITL、OAuth、异步长程工具（桌面 RPA/AIGC/Webhook）、子员工委派、人工核实与定时器统一收敛为 WAITING 账本 + signalTurn() 单事务唤醒与 job-worker 统一扫 Deadline；修复原位 toolCallId 恢复；落地 Brain-Hands 异步协议与 Steer/Pause/Resume/CANCELLING/排队编辑撤回及 A2UI 异常核实卡契约。

## 背景

承接 Feature 963（L1+L2 账本与调度底座），落实 Durable Agent Runtime v2 L3 顶层设计，彻底消除分散挂起分支与伪造 user 续跑回执，为桌面端 RPA 与长程异步业务赋能。

## 关键决策

- **A2UI 异常核实卡契约**：`manual_reconcile` 归属 `lingshu.business`，动作归入 `DIRECT_API` 白名单键 `turn.reconcile_decide`（不扩展 `HITL_DECISION`，不污染审批中心与渐进授权）；裁决权限为「发起人本人 + 老板/店长（同门店）」，`USER_PERSONAL` 凭证仅本人可核实。
- **六类 Wait 超时分类收口**：等人工类（`HITL_APPROVAL` 24h、`OAUTH_AUTH` 24h、`MANUAL_RECONCILE` 72h）到期后同步单据 `EXPIRED`、释放未扣 Hold 并直接确定性收口 Turn（不调 LLM）；等系统/异步类（`ASYNC_TOOL_HANDS`、`SUBAGENT`、`TIMER`）触发 `signalTurn()` 原位回填或定时唤醒交 LLM 处理。
- **运行中控制面与私域 `COALESCE_NEXT` 边界**：外部私域消息严禁走 `Steer`（仅合并入队）；`PAUSED` 阻塞队首不抢跑且期间到达的 Signal 仅入账不唤醒；`PATCH` 排队编辑仅限工作台 `SEPARATE_QUEUE` 未认领 `QUEUED` Turn，私域 `COALESCE_NEXT` 禁止编辑但允许 `DELETE` 撤回；`Cancel` 遇在途 Hands 写工具进 `CANCELLING` 限时 30s 核实，失联降级 `NEEDS_RECONCILE`。
- **Brain-Hands 落地边界**：962 真实打通 `model_async_jobs` + `job-worker` 回调闭环，并交付桌面端 WSS 异步协议契约、Brain 侧查证/取消适配与受控 Webhook Signal 底座；不修改 `apps/desktop-agent` 与 `apps/web-merchant`（前端工作台升级归 961）。
- **零过渡期兼容**：直接删除 `resume-handler.ts`、旧 `resumeContext`/`authResumeContext`/`resumeRunId` 及旧 `/runs/:runId/cancel`，直接落目标态契约由 961 紧随承接。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求与 AC 唯一维护源）](spec/PRD.md)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md) · [图解审阅版 HTML](design/TECH_DESIGN.html) · [供评审代码设计附录](design/CODE_DESIGN.md)
- [代码评审报告（复评通过）](review/code_review.md)
