# 942: P01 全量批次遍历

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/db、packages/core-domains、apps/job-worker |

## 一句话描述

第二阶段第二批。提供稳定游标、限时续跑、失败隔离与覆盖统计。试点为每日积分账户对账。

## 背景

固定首批可能使尾部账户长期漏检，扩大批次无法保证覆盖（D8、D9、D21）。前置依赖为P04。风险初判为 L4 积分账户对账。本项仅迁移一个试点，其余业务迁移留至第三阶段。

## 关键决策

待补充。

## 上下文索引

- [原始需求与决策记录](context/REQUIREMENTS.md)

- [素材索引](context/_INDEX.md)
