# 素材索引 — 974

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 981（W2-1 异步任务引擎底座）已在 apps/api/src/modules/job-control/admin-job.routes.ts 就绪 12 个 /api/v1/admin/jobs/* 控制面端点，覆盖队列概览/暂停/恢复、定时调度器列表与手动触发、任务列表/详情/重试、DLQ 列表/单条与批量重放/删除。
- 980（W2-2 全域合规闸门与词库底座）已在 apps/api/src/modules/compliance/ 就绪管理端 12 个 /api/v1/admin/compliance/* 端点与商家端 9 个 /api/v1/merchant/compliance/* 端点。
- 已确认入口落位：管理端激活既有占位路由 /jobs（权限校准为 admin.jobs.read / admin.jobs.manage）与 /compliance（权限校准为 admin.compliance.manage）；商家端在 /settings/compliance（设置 → 合规与词库）落地，并将 compliance.manage 补入 settings 一级菜单权限。
- 商家端 /settings/compliance 覆盖自定义黑/白名单（复用 993 COS 直传 compliance_qualification 资质凭证与有效期）、触达时段（默认 08:30–20:00，不得越过法定 08:00–21:00）与 AI 标识策略，以及页内轻量「合规检测与一键改写试跑」抽屉。
- 严格遵循 lingshu-ui-ux v4 零紫色规范、@lingshu/ui Radix+shadcn 封装约束与 U1–U5 门禁。

## 开放问题

- 管理端 /jobs 队列与 DLQ 页面是否需要定时自动刷新开关（如 10s/30s 手动开启）或以显式刷新为主？
- 管理端 /compliance 进化候选词审批是否需要在列表内直接展示采纳率、命中次数与样本前后对比？
