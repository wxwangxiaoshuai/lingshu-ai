# 941: P02 统一幂等键与任务身份

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared、packages/redis、packages/kb、apps/job-worker |

## 一句话描述

第二阶段第二批。区分业务、投递、执行与追踪身份，统一作用域及长度约束。试点为知识库文档入库任务投递与满槽重投。

## 背景

队列同键可能误去重，连续延迟追加后缀会超过信封长度（D11、D14、D17）。前置依赖为P04。风险初判为 L3 租户隔离与异步重投。本项仅迁移一个试点，其余业务迁移留至第三阶段。

## 关键决策

待补充。

## 上下文索引

- [原始需求与决策记录](context/REQUIREMENTS.md)

- [素材索引](context/_INDEX.md)
