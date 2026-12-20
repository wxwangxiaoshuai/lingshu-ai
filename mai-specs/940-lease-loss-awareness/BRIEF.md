# 940: P03 分布式锁与租约失效感知

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P0 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/redis、Agent Runtime、API、Workers、业务域、知识库与模型运行时 |

## 一句话描述

第二阶段第二批。在 packages/redis 统一管理锁与并发槽租约，全面核查存量调用，优先透明接入，本期修复确认的同类缺陷。

## 背景

续期失配后旧任务可能继续产生副作用，每个调用方需独立排查（D3）。前置依赖为P04。风险初判为 L4 核心执行协议。原单试点范围已由本轮用户确认扩展，Agent Worker 单轮仍为核心验收场景。

## 关键决策

已确认通信异常暂停新增操作、最多等待 5 秒且受安全期限约束。短锁与托管租约并存，托管优先、分级检查、统一错误与观测。特殊原子准入与持久化执行权保留原职责。验收以 PRD 为准。

## 上下文索引

- [原始需求与决策记录](context/REQUIREMENTS.md)

- [素材索引](context/_INDEX.md)

- [产品需求与验收标准](spec/PRD.md)

- [技术方案](design/TECH_DESIGN.md) · [HTML 审阅版](design/TECH_DESIGN.html) · [独立评审](review/design_review.md)

- [代码评审与结项验收](review/code_review.md)

## 阶段记录

- 2026-12-20：以用户确认的 `spec/PRD.md` AC-01～12 为准，L4 三位独立评审者修订后方案复评通过，进入实施。
- 2026-12-20：在 `packages/redis` 统一互斥锁与并发槽租约生命周期，完成 Agent Worker 双重资格心跳、模型异步派发状态迁移（`0048_model_dispatch_state.sql`）及全量 44 处存量锁与并发槽入口治理。
- 2026-12-20：关闭初评 7 项阻断与复评追加项，通过 L4 三位独立只读评审者复核；补齐并真机跑通全量 44 处入口失权故障审计（`packages/redis/scripts/lease-entry-audit.mjs`）、旧版本隔离与部署回滚演练（`packages/agent-runtime/scripts/lease-cutover.mjs`）、`pnpm check:constraints` 及受影响模块真实 PG + Redis 集成回归，按用户确认结项。
