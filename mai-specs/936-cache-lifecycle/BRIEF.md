# 936: P08 缓存生命周期管理

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/redis、packages/compliance、apps/api、apps/agent-worker |

## 一句话描述

第二阶段第三批。定义容量、版本、最大陈旧期、回源和降级边界。试点为合规词库编译快照缓存。

## 背景

高基数规则快照常驻，版本服务失联后旧词库可能无限期复用（D20）。前置依赖为P04。风险初判为 L3 多租户缓存与合规降级。本项仅迁移一个试点，其余业务迁移留至第三阶段。

## 关键决策

待补充。

## 上下文索引

- [原始需求与决策记录](context/REQUIREMENTS.md)

- [素材索引](context/_INDEX.md)
