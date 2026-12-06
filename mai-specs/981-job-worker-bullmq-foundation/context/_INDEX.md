# 素材索引 — 981

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 来源规划：docs/planning/phase1-sdd-roadmap.md Wave 2 第一项 W2-1（job-worker-bullmq-foundation），强依赖 packages/redis（已预留 purpose: 'bullmq' 隔离）、995、984、994、993。
- 当前 apps/api 中已有 4 组共 9 个 Wave 1 守护任务：995 积分中心 3 项（holdExpirySweepJob / bucketExpirySweepJob / reconciliationJob，无定时调度，仅同步管理端触发）、984 订阅生命周期 4 项（monthly_grant / credit_carryover / downgrade_switch / lifecycle_expiry，server.ts 仅 setInterval 轮询其中 3 项且默认 0 禁用、漏掉 credit_carryover）、994 超时订单关单 1 项（server.ts setInterval 默认 0 禁用）、993 孤儿/已删对象清扫 1 项（server.ts setInterval 默认 0 禁用且无分布式锁）。
- 用户已确认边界 1（任务范围）：一次性将 Wave 1 全部 9 个周期守护任务迁入 apps/job-worker 统一托管，并彻底清理 apps/api/src/server.ts 中残留的 setInterval 轮询。
- 用户已确认边界 2（架构路线）：采用选项 B（域逻辑下沉至 packages/*），将 9 个守护任务依赖的领域 Store/Service/Jobs 与对应基础设施 Adapter（payment/storage）按清晰边界下沉到共享包，实现 apps/api 与 apps/job-worker 的真正物理进程故障隔离，严禁 apps/* 间直接互引。
- 用户已确认边界 3.1（契约落点）：packages/shared 定义纯契约（JobQueuePort、强制携带 traceId/tenantId/idempotencyKey 的任务元信息、重试与 DLQ 策略类型），packages/redis 实现 BullMQ Producer/Worker/Scheduler/DLQ 基础设施工厂，不额外新增 packages/jobs。
- 用户已确认边界 3.2（管理端控制面）：本 Feature 不开发前端页面（前端 UI 留待 Wave 3 008），但必须完整落位管理端「任务与队列」控制台及运维所需的全部后端控制面 API 端点（队列总览、定时计划查看/立即异步触发、队列暂停/恢复、任务执行记录分页与详情、DLQ 查询/单条与批量重试/清理）以及 apps/job-worker 的 /healthz 与 /readyz 探针。

## 开放问题

- 设计阶段需明确共享域包的粒度与命名（单核心领域包或按域拆包），并核对 984 EntitlementSyncService 对 tenant/store/team 窄 Port 的下沉边界，确保 Wave 1 全部单测与真库集成测试无回归。
- 设计阶段需确定 9 个周期守护任务的默认 Cron 表达式、并发度、锁防重入策略、单次重试与 DLQ 判定规则（retryable: true 指数退避 vs retryable: false 直入 DLQ），以及既有 /api/v1/admin/credits/jobs/* 与 /api/v1/admin/subscriptions/jobs/run 端点的兼容策略。
- 设计阶段需明确管理端「任务与队列」后端控制面 API 的路由前缀、RBAC 权限位与 DTO 契约（与 Wave 3 008 前端控制台对接）。
