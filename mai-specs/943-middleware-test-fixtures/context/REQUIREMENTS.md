# 943: P04 真实中间件测试基础设施 · 原始需求与决策

[简报](../BRIEF.md) · [完整审计报告](../../../docs/technical-debt/2026-12-17-repository-02.md) · [防复发案例](../../../.agents/engineering-cases/index.md)

## 来源与目标

2026-12-17 第二阶段公共能力讨论及建包记录。第二阶段第一批，无前置依赖。风险初判 L3 共享测试环境隔离。943 已有工作区 PRD 草稿，保留其 FR、BR 和 AC，以下记录不覆盖草稿。

第二阶段第一批。统一真机夹具、运行标识、心跳超时自动清扫与执行证据。试点为知识库 HTTP 鉴权与冻结集成测试；锁和积分热闸门的关键断言改接真实 Redis。

## 已确认的交付边界

用户同意八项独立建包、分三批推进，先完成 943。每项允许迁移一个典型场景，其他调用方列入后续清单。当前选定的唯一试点为知识库 HTTP 鉴权与冻结集成测试。具体实现仍须设计评审。

**非目标与保留行为**

保留试点角色、跨店及冻结只读断言，其他内存夹具及同库套件只登记，不改变生产计费。

## 能力范围与不变量

运行标识、租户/用户/门店工厂、PG 数据与 Redis 键登记、队列隔离、并发及故障辅助、清理断言和执行证据。通用能力清单中未进入现有 PRD 的部分仅作后续候选。

资源先登记再使用，结束只回收本次资源。中断后由下次夹具启动清扫超时记录，活跃心跳、无关哨兵键和并发运行必须保留。

## 依赖、复用和候选方向

现有 PRD FR-01 至 FR-04 同时覆盖锁和积分闸门替身迁移、全仓集成缺显式连接即失败。复用 db/testing、redis/lock.ts 与现有积分适配器。15 分钟为拟定阈值。

## 验收基线与异常场景

并发运行及异常退出后检查专属数据归零、哨兵键保留、真实断言未跳过。模拟强制退出、双清扫者、缺连接和过期持有人。真机验证互斥、续期、积分热闸门播种与版本守卫。关掉任务缓存后核对实际执行数，纯函数无连接仍可运行。

交付公共接口及职责说明、正确用例与禁止反例、正常及故障回归证据、按需规则、可自动化门禁和剩余迁移清单。真机验证记录执行及清理结果，不以静态检查替代接入验收。

## 债务证据与持续成本

测试套件共享库号且清理范围过大，重复维护夹具易误删无关数据（D4、D13、D25）。以下为审计快照，对照原报告对应编号复核最新代码，关联问题不自动扩大迁移范围。

- D4 测试替身范围。redis/lock.ts:166、redis/redis.test.ts:15,40,58；billing/adapters/redis-lua-hold.adapter.ts:135；apps/api/test/fixtures/build-test-app.ts:2–29,64–71 还装配内存账户、会话和仓储。历史隔离有注释，仍与现行真机要求有落差。apps/api/test/agent-reconcile-billing-and-hands.pg-redis.integration.test.ts:103 已有真实锁
- D13 测试清库冲突。A/modules/kb/kb-http-auth-and-freeze.pg-redis.integration.test.ts:27–33,84–113 强制选 /5 并 FLUSHDB。J/worker-app.pg-redis.integration.test.ts:30 与 A/modules/model-gateway/model-gateway.pg-redis.integration.test.ts:33 也选 /5
- D25 验证可信度。turbo.json:11–14 声明三项 URL 但 test 未禁缓存。apps/api/vitest.config.ts:6–28 可从根 .env 加载，50 个文件命中条件跳过或跳过文本，例如 A/modules/subscription/subscription.pg-redis.integration.test.ts:107。缓存命中或变量缺失时成功状态不足以证明本次真机执行

## 待讨论

心跳超时是否采用 15 分钟？现有 PRD 标为待确认。
