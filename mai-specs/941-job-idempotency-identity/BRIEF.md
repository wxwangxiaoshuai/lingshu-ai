# 941: P02 统一幂等键与任务身份

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared、packages/redis、packages/kb、packages/core-domains、packages/model-runtime、apps/job-worker、apps/api、apps/agent-worker、apps/web-merchant |

## 一句话描述

第二阶段第二批。区分业务、投递、执行与追踪身份，统一作用域及长度约束。本次改完全部队列生产者，并一并修复知识库重投丢原文和工作台回包丢失后的重发。

## 背景

队列同键可能误去重，连续延迟追加后缀会超过信封长度，工作台重发可能换新键，知识库重投可能丢掉原文（D11、D12、D14、D17）。前置依赖为 P04。风险为 L4：误去重、重复入库或重复开轮次会影响任务正确性和积分。原建包“只迁移一个试点”已被 2026-12-19 讨论替代。

## 关键决策

- 有效需求来源：[spec/PRD.md](spec/PRD.md)。风险 L4。
- 公共队列本次就改投递去重作用域，全部现有生产者一起改完，不留第三阶段迁移清单。
- 知识库入库业务身份统一为租户、文档、目标版本；失败重跑保持该身份，但使用新的投递身份。
- 发布前排空在途旧任务，之后只认新身份，不做新旧双读。
- D12 纯文本/问答重投丢原文、D14 工作台重发，本次一并修。
- 切换前排空、失败重跑、延迟键不增长、重发保留原请求身份，验收以 PRD 为准。

## 上下文索引

- [原始需求与决策记录](context/REQUIREMENTS.md)
- [素材索引](context/_INDEX.md)
- [PRD](spec/PRD.md)
- [技术方案](design/TECH_DESIGN.md)
- [供评审代码设计](design/CODE_DESIGN.md)
- [方案评审](review/design_review.md)

## 阶段记录

- 2026-12-19：技术方案经 L4 三路独立复评通过，进入实施。
- 2026-12-19：按已通过方案实施身份契约、重放输入、工作台重发与排空切换。
- 2026-12-19：修复首评七项阻断及复评发现的并发覆盖版本竞争，完成 36 项定向测试与 L4 [代码复评](review/code_review.md)。未推进 Phase。
- 切换执行顺序以本次实现为准。先回填、全局排空，待旧 Worker 退出、新进程就绪并注册调度器后，在业务队列仍暂停时执行 `DRAIN_RESCAN=1 node scripts/drain-legacy-jobs.mjs`，成功后单独执行 `DRAIN_RESUME=1 node scripts/drain-legacy-jobs.mjs`。这样补扫不会与新消费竞争。限定租户仅适用于已暂停队列的局部清理，恢复时不得设置 DRAIN_TENANT_ID。
- 2026-12-19：按用户确认结项。真实浏览器端到端验收由负责人后续自行执行，本次未执行。其余验证范围及未覆盖项见代码复评记录。
