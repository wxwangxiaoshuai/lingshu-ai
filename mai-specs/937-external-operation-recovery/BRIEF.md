# 937: P07 外部调用与异步任务恢复

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/model-runtime、packages/db、apps/job-worker |

## 一句话描述

第二阶段第三批。区分未提交、拒绝、已受理、结果未知和完成，支持对账恢复。试点为异步媒体生成任务提交后落库失败。

## 背景

上游已受理后本地写入失败可能导致重复调用和错误熔断（D10、D12、D18、D23）。前置依赖为P04、P02、P03。风险初判为 L4 外部受理与计费恢复。本项仅迁移一个试点，其余业务迁移留至第三阶段。

## 关键决策

- **风险定级**：L4（外部受理、资金冻结与至多一次结算）；方案与代码评审各需 3 位独立评审者。
- **决策 1（PG 写失败回执自愈）**：采用同 `claimId` 短退避写回重试 + Redis 暂存回执凭据（`ls:{tenantId}:ext_op:receipt:{jobId}:{claimId}`）+ 巡检自动拾取晋升 `QUEUED`。
- **决策 2（真 `UNKNOWN` 转人工）**：接入 952 `recovery_cases`（`MODEL_ASYNC_DISPATCH_UNKNOWN`）+ 平台管理员三态带证据裁决（`ATTACH_RECEIPT` / `CONFIRM_NOT_ACCEPTED` / `MANUAL_CLOSE`）；自动化路径继续严格禁止释放 `UNKNOWN` 冻结。
- **范围收口（2026-12-20 用户确认）**：除异步媒体生成试点（D10）外，本次一并清零 D18（KB `REJECTED_UNSAFE` 驳回结算解耦）与 D23（OAuth/API Key 授权完成条件校验）；D12 已在 941 结清，支付/退款/连接器写/KYB 已在 952 闭环，本批次 4 项关联技术债一次性全部清零。

## 上下文索引

- [产品需求文档（PRD，有效需求源）](spec/PRD.md)
- [技术设计方案](design/TECH_DESIGN.md)
- [方案评审报告](review/design_review.md)
- [代码评审报告](review/code_review.md)
- [原始需求与决策记录](context/REQUIREMENTS.md)
- [素材索引](context/_INDEX.md)
