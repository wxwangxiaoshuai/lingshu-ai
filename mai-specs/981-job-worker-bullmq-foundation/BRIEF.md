# 981: 异步任务引擎底座与守护任务托管（BullMQ Job Worker）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | apps/job-worker, packages/core-domains, packages/shared, packages/redis, apps/api, apps/web-admin |

## 一句话描述

新建 apps/job-worker 独立 BullMQ 异步任务进程骨架（/healthz、/readyz、优雅停机、指数退避重试与 DLQ）；在 packages/shared 与 packages/redis 沉淀统一 JobQueuePort 与 BullMQ 基础设施（强制 traceId/tenantId/idempotencyKey）；将 Wave 1 全部 9 个守护任务所需领域逻辑下沉至共享包并迁入 job-worker 统一周期托管、清理 apps/api 残留 setInterval；完整落位管理端「任务与队列」控制台与运维所需的后端控制面 API 端点并过真库集成验收。

## 背景

依据 docs/planning/phase1-sdd-roadmap.md Wave 2 自底向上路线（W2-1），当前 Wave 1 已沉淀 995 积分、984 订阅、994 订单、993 存储共 9 个后台守护任务，但仍散落在 apps/api 进程内以默认禁用的 setInterval 或同步 HTTP 触发运行，缺乏多进程故障隔离、统一调度、执行可观测、失败重试与 DLQ 治理能力；后续 Wave 2/4 还将承接品牌知识库向量化、AI 经营简报、GEO 探针等长耗时异步任务，需先夯实独立 BullMQ 任务引擎底座与控制面 API。

## 关键决策

- **多进程隔离与共享域包下沉（D1）**：新建 `@lingshu/core-domains`（子路径导出 `/credit`、`/order`、`/file`、`/subscription`、`/infra/payment`、`/infra/storage`），将 Wave 1 全部 9 个守护任务依赖的领域逻辑下沉，实现 `apps/api` 与 `apps/job-worker` 真正物理隔离且零互引。
- **队列拓扑与 DLQ（D2/D5）**：仅在 `@lingshu/redis` 引入 `bullmq`；定义 `system_maintenance` 与 `async_workload` 两条业务队列及对应 `*_dlq` 死信队列（前缀 `ls:bullmq`，禁用冒号）；`AppError(retryable=false)` 直入 DLQ，可重试错误指数退避 3 次后入 DLQ。
- **控制面 API 与零历史兼容（D3/D4）**：`apps/api` 通过 `JobControlPort` 暴露 `/api/v1/admin/jobs/*` 12 个控制面端点（含 `admin.jobs.read/manage` RBAC），彻底删除 `apps/api/src/server.ts` 残留 `setInterval`、废弃轮询环境变量、4 组守护任务装配，以及 Wave 1 两处旧同步触发端点与 `apps/web-admin` 对应旧入口（仅保留单租户 `reconcileAccount`）；`apps/job-worker` 使用原生 `node:http` 提供 `/healthz` 与 `/readyz`。

## 产物与阶段记录

- **需求阶段**：省略独立 PRD（属边界明确的纯后端底座工程），有效需求与 AC 已持久化于 [TECH_DESIGN.md](design/TECH_DESIGN.md)。
- **技术设计**：[TECH_DESIGN.md](design/TECH_DESIGN.md) · [CODE_DESIGN.md](design/CODE_DESIGN.md) · [TECH_DESIGN.html](design/TECH_DESIGN.html)（复评通过）
- **方案评审**：[design_review.md](review/design_review.md)（二轮复评通过，零残余 P0/P1）
- **代码评审**：[code_review.md](review/code_review.md)（二轮复评通过，P0-1/P1-1/P1-2/P2 全部闭环，全仓门禁与 PG17+Redis7 真库验收通过）

## 上下文索引

- [素材索引](context/_INDEX.md)
