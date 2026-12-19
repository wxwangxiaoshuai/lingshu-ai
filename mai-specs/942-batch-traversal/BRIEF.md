# 942: P01 全量批次遍历

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/db、packages/core-domains、apps/job-worker、apps/api |

## 一句话描述

第二阶段第二批。提供分批走完与覆盖统计。本次一并修复每日积分对账、月赠结转和计价目录的首批截断。

## 背景

固定首批可能使尾部账户长期漏检，扩大批次无法保证覆盖（D8、D9、D21）。前置依赖为P04。风险初判为 L4 积分账户对账。

## 关键决策

- 有效需求来源：[spec/PRD.md](spec/PRD.md)。风险 L4。
- 每日对账查开跑时已存在的全部账户；本轮名单开跑时冻结，新开户下一轮再查。
- 一次触发必须走完本轮名单，不做跨天断点；中断后下次从头再扫。
- 单条失败隔离，本轮不立刻重试；结果必须给出扫描、成功、失败、未完成。
- D8、D9、D21 本次一并修。维护队列并发 2 的抢占问题本次不改，登记在 PRD REG-05。
- 2026-12-18 审查已补共享库验收、失锁停止、游标停滞、`batchSize` 语义和 D21 全部读取点。

- 结项已通过 942 真机专项及独立复评。混合工作区六项 Agent API 失败经对照归属 940，详见[结项归因复核](review/code_review.md)。

## 上下文索引

- [原始需求与决策记录](context/REQUIREMENTS.md)

- [素材索引](context/_INDEX.md)
- [PRD](spec/PRD.md)
- [技术方案](design/TECH_DESIGN.md)
- [供评审代码设计](design/CODE_DESIGN.md)
