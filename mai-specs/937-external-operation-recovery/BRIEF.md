# 937: P07 外部调用与异步任务恢复

| 项 | 值 |
|---|---|
| Phase | draft |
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

待补充。

## 上下文索引

- [原始需求与决策记录](context/REQUIREMENTS.md)

- [素材索引](context/_INDEX.md)
