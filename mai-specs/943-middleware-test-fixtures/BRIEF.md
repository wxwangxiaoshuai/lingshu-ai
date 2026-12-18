# 943: P04 真实中间件测试基础设施

| 项 | 值 |
|---|---|
| Phase | done |
| 结项日期 | 2026-12-18 |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/redis、packages/billing、apps/api，以及所有含集成测试的包 |

## 一句话描述

第二阶段第一批。统一真机夹具、运行标识、心跳超时自动清扫与执行证据。试点为知识库 HTTP 鉴权与冻结集成测试；锁和积分热闸门的关键断言改接真实 Redis。

## 背景

测试套件共享库号且清理范围过大，重复维护夹具易误删无关数据（D4、D13、D25）。前置依赖为无。风险为 L3 共享测试环境隔离。本次修复知识库试点、锁与积分闸门替身，以及全仓集成测试的跳过与缓存；其余内存夹具和 5 号库套件只登记。

## 关键决策

- 有效需求来源：[spec/PRD.md](spec/PRD.md)。风险 L3。
- 删除内存锁和内存积分闸门，关键断言与 4 个 HTTP 测试改接真实 Redis。
- 中断残留由下一次夹具启动清扫，心跳超时拟定 15 分钟。
- 全仓集成测试缺显式 `TEST_*` 即失败，根上 Turbo `test` 关闭缓存。
- 5 号库上的 job-worker 与 model-gateway 套件、其余内存夹具本次只登记不改。

## 结项记录

2026-12-18 完成真机运行夹具、知识库试点回收、锁与积分闸门改接真实 Redis，以及全仓集成测试缺连接即失败。L3 两份独立评审无 P0/P1。知识库试点收尾改为必须登记并删除会话键、租户前缀和队列前缀，真机复跑 1/1 通过。详见[代码评审](review/code_review.md)。

## 上下文索引

- [原始需求与决策记录](context/REQUIREMENTS.md)

- [素材索引](context/_INDEX.md)
- [PRD](spec/PRD.md)
- [技术方案](design/TECH_DESIGN.md)
- [方案与 PRD 联合评审](review/design_review.md)
- [代码评审](review/code_review.md)
