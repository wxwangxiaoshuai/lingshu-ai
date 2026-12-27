# 管理端审计日志 技术方案

> Feature：918 | 有效需求来源：[PRD](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`288c884` | 状态：待评审

[返回需求简报](../BRIEF.md)

## 需求依据与验收

PRD 是唯一需求源。本方案覆盖 FR-01～FR-07、BR-01～BR-08、NFR-01～NFR-04、AC-01～AC-07。

必做：管理端只读检索与详情；补齐 PRD BR-06 的缺失写入；新写入能拿到 IP 就落库。

不做：商家端查询、导出、清理、改删、查阅留痕、登录失败与退出、队列手动触发与失败重试。

## 1. 方案概述

### 1.1 设计目标和设计原则

运营打开 `/audit-logs`，默认看近 7 天，按商家、操作人、动作、追踪号缩小范围，点开居中弹窗看中文摘要和字段对比。页面复用 `@lingshu/ui` 的 `PageContainer`、`DataTable`、`Pagination`、`SelectInput`、`TextInput`、`DateRange`、`Modal`、`Accordion`、`Button`、`EmptyState`、`OpsEntityCell`。不新增视觉 Token，不用抽屉，不用原生表单控件。

复用 `audit_logs` 与 `auditRepository.append`。跨租户读取只走 `PlatformTx` 的 `*Platform` 方法。名称按本页 ID 批量回填，禁止逐行查库。

### 1.2 整体架构

```mermaid
flowchart LR
    UI["web-admin /audit-logs"] --> API["GET /api/v1/admin/audit-logs"]
    API --> SVC["admin-audit.service"]
    SVC --> REPO["auditRepository.listPlatform"]
    SVC --> NAMES["租户 / 用户 / 门店名批量回填"]
    SVC --> REDACT["脱敏 + 字段对比"]
    WRITE["登录 / 审批 / 计价 / 解绑 / 团队门店 / 队列"] --> APPEND["auditRepository.append"]
    APPEND --> TABLE["audit_logs + client_ip"]
    REPO --> TABLE
```

新增管理端模块 `apps/api/src/modules/audit/`。纯函数放 `packages/shared`：动作中文名、快照脱敏、字段对比、东八区默认时间窗。仓储仍在 `packages/db`。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| 只加 `client_ip`，不拆表 | 现表已承载全量流水，查询与补写都落在同一张表 | 拆「运营审计 / 内部流水」会隐藏密码通知，与 PRD 冲突 | 已按 PRD 确认 | §2.1.1 |
| IP 挂在 `TenantContext.clientIp` | 鉴权入口一次性写入，业务追加审计时显式带上，避免隐式上下文 | 要改两处鉴权装配；无请求的任务保持空 | 已选 | §2.3.2 |
| 名称批量查租户、用户和门店 | 满足 NFR-01 与对象名检索。其他对象优先用快照白名单字段 | 冷门对象主行可能是类型中文名加 ID | 已选 | §2.1.2 |
| 团队/门店按入口各写一条 | 设置页由服务写新动作码。总管家继续由能力包写现有 `sys_store_team.*`，服务在该入口跳过审计 | 服务要区分入口，避免两条 | 已选，满足 BR-08 | §2.3.3 |
| 读出前脱敏 | 历史快照可能已有敏感字段，列表和详情都不能原样返回 | 写入侧新记录也不放密码和令牌 | 已选 | §2.4 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

迁移 `0066_audit_log_client_ip.sql`：

- `audit_logs.client_ip TEXT NULL`。注释：客户端 IP；无请求上下文或历史记录为空。
- 索引 `idx_audit_created_id (created_at DESC, id DESC)`，服务默认近 7 天全平台翻页。
- 索引 `idx_audit_action_created (action, created_at DESC)`，服务动作筛选。
- 已有 `(tenant_id, created_at)`、`trace_id` 继续用于商家和追踪号精确条件。
- 不加物理外键，不回填历史 IP。

`AppendAuditLogInput` 增加可选 `clientIp?: string | null`。

#### 2.1.2 数据流设计

列表：

1. 解析查询。缺时间时默认东八区今天往前 6 个自然日的 00:00 到今天 23:59:59.999。
2. `listPlatform` 只按时间、动作、精确 ID / 追踪号、以及预先解析出的租户 ID、用户 ID 过滤。排序 `created_at DESC, id DESC`，页大小固定 20。
3. 收集本页 `tenantId`、`actorUserId`，以及 `targetType = store` 的对象 ID。各一次 `IN` 查询租户名、用户 `displayName` 和门店名。
4. 投影 DTO 后返回。查询本身不写审计。

关键词在同一时间窗内按「或」组合，不把租户命中和操作人命中做成「且」：

- `aud_` / `trc_` / `tn_` / `usr_` / `sto_` 前缀走精确列。
- 其他文本分别按租户名、用户显示名、门店名各取最多 50 个 ID，再匹配 `tenant_id`、`actor_user_id` 或 `target_id`。
- 对象名同时匹配脱敏快照白名单字段的等值：`name`、`companyName`、`displayName`、`title`、`skuCode`、`meterKey`、`queueName`、`deviceName`。不做 JSON 全文 `ILIKE`。
- 名称与快照都未命中且不是 ID 时，结果为空。

详情：按主键 `findByIdPlatform`。不存在返回 404「审计记录不存在」。

对象主行：

1. `tenant_id = tn_platform` 显示「平台」。
2. 对象 ID 等于租户 ID 时用租户名；等于用户 ID 时用显示名。
3. 否则取脱敏后快照里的白名单字段：`name`、`companyName`、`displayName`、`title`、`skuCode`、`meterKey`、`queueName`、`deviceName`。
4. 对象 ID 属于已批量查询的租户、用户或门店且未命中时，主行用「已删除对象」，次行保留 ID。
5. 其余对象主行用动作对象类型中文名，次行保留 ID。

操作人：`usr_system_credit` 或用户表未命中显示「系统」。

#### 2.1.3 接口设计

仅管理端，权限 `admin.audit.read`。

`GET /api/v1/admin/audit-logs`

查询：`q`、`action`、`from`、`to`、`page`、`pageSize`（固定接受 20）。时间为 ISO-8601。`from` 大于 `to` 返回 400。

列表项：`id`、`createdAt`、`action`、`actionLabel`、`actor`、`tenant`、`target`。名称对象为 `{ name, id }`。

`GET /api/v1/admin/audit-logs/:id`

详情追加：`traceId`、`clientIp`（空为 `null`，前端显示「未记录」）、`summary`、`changes[]`（`label`、`before`、`after`）、`raw`（脱敏后的 before/after，默认由前端折叠）。

错误：无权限 403，未登录 401，记录不存在 404。无导出、无写接口。

### 2.3 分模块详细设计

#### 2.3.1 查询与页面

- `packages/shared/src/audit-log.ts`：查询 Schema、DTO、动作标签、脱敏、对比、默认时间窗。
- `packages/db`：`listPlatform`、`findByIdPlatform`、`findUserNamesByIdsPlatform`、`findTenantNamesByIdsPlatform`、`findStoreNamesByIdsPlatform`。
- `apps/api/src/modules/audit/`：`admin-audit.service.ts`、`admin-audit.routes.ts`，在 `app.ts` 挂到 `/api/v1/admin`。
- `apps/web-admin`：`AuditLogsPage.tsx` 替换占位路由；`routes.tsx` 标记 `implemented: true`。筛选条用 `TextInput`、`SelectInput`、`DateRange`。动作下拉列出已知中文名，选「全部」时不传 `action`。详情 `Modal size="lg"`，原始记录放 `Accordion` 且默认收起。行内「查看详情」用 `Button variant="text"`。筛选空态与全库空态按是否清空时间区分：默认 7 天无数据是「没有符合条件的记录」；清空时间后仍无数据才是「还没有审计记录」。

#### 2.3.2 统一追加

`TenantContext` 增加可选 `clientIp?: string`。商家与管理端鉴权在 `auth-guard.ts` 赋值 `req.ip`。任务和 Worker 不填。

`AppendAuditLogInput` 增加可选 `clientIp`。已持有 `TenantContext` 的现有 `append` 调用补传 `ctx.clientIp ?? null`，满足 FR-06「任意新审计写入」。没有请求上下文的任务、密码通知和恢复通知保持空。`writeAudit` 只用于本期新写入点，避免把全部历史调用改成新助手。

登录成功发生在会话创建之后，此时还没有业务 `TenantContext`。登录服务直接 `append`，IP 由路由传入。快照只记 `{ mode: 'password' | 'sms', result: 'succeeded' }`，不记手机号原文。`AuditEntryRecord` 与 `appendAuditLogPlatform` 同步增加可选 `clientIp`。

#### 2.3.3 补写动作

同一成功只写一条。失败登录、退出不写。

| 动作 | 动作码 | 落点 |
| ---- | ------ | ---- |
| 管理端登录成功 | `auth.admin.login_succeeded` | `admin-auth.service.ts` |
| 商家登录成功 | `auth.merchant.login_succeeded` | `auth.service.ts` 两条登录 |
| L2 审批决定 | `hitl.approval.decided` | `agent-hitl.service.ts` 仅在首次写入决定结果的事务内追加。幂等键命中直接返回，不写审计 |
| 追爆发布审批 | `viral.publish.decided` | `viral-publish.service.ts`，同样只在首次决定成功时写一条 |
| SKU 变更 / 上下架 | `catalog.sku.updated` / `catalog.sku.status_changed` | `catalog.service.ts` |
| 计量规则变更 / 上下架 | `pricing.meter.updated` / `pricing.meter.status_changed` | 计价服务对应更新 |
| 商家解绑电脑 | `desktop.device.unbind` | `desktop.service.ts` 解绑事务内 |
| 成员与邀请 | `team.member.created` / `updated` / `disabled` / `enabled` / `password_reset`；`team.invite.created` / `revoked`；`team.join.approved` / `rejected` | `team.service.ts`、`invite.service.ts` |
| 门店 | `store.created`、`store.updated`、`store.frozen`、`store.restored`、`store.deleted` | `store.service.ts` |
| 暂停 / 恢复队列 | `admin.jobs.queue.paused` / `admin.jobs.queue.resumed` | 队列操作成功后单独事务补写 |
| 死信重放 | `admin.jobs.dlq.replayed` | 单条一条；批量一条，快照只记成功数、失败数和队列名 |

快照约束：重置密码不写新密码；邀请不写令牌；审批只写决定、原因和动作类型，不写改稿正文。

设置页 REST 调用组织服务时，由服务写入上表新动作码。`sys-store-team.pack.ts` 调用同一服务时传入跳过审计，并继续 `appendOrchestratorAudit`，动作码保持 `sys_store_team.*`。历史行不迁移。任一入口一次成功只落一条。

队列操作不在数据库事务里。顺序是先改队列，成功后再写审计。审计写入失败则接口返回 500，并打带 `traceId` 的错误日志；不回滚已经生效的队列状态。集成测试覆盖成功路径。

### 2.4 供评审的代码设计（for review check）

查询、脱敏和追加骨架见 [CODE_DESIGN.md](CODE_DESIGN.md)。片段是设计示意，不是已运行代码。

审查重点：

- 平台查询是否只接受 `PlatformTx`，且不会被商家路由挂载。
- 脱敏是否在写入和读出两侧都执行，关键词是否不扫描 JSON。
- 设置页与总管家是否各自只留一条，且总管家动作码仍是 `sys_store_team.*`。
- 审批幂等重放是否不再追加审计。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| 默认查询不带租户，审计表变大后变慢 | 列表超过 800ms | 时间必带、`(created_at, id)` 索引、名称两次批量查询 | AC-01 集成测试记耗时 |
| 历史快照含手机号或口令 | 详情泄密 | 读出脱敏；新写入禁止这些字段 | AC-03、AC-05 |
| 总管家与 REST 都写审计 | 同一操作两条 | 设置页由服务写；总管家跳过服务审计并保留原动作码 | 设置页重置密码与总管家重置密码各计数为 1 |
| 队列已变更但审计插入失败 | 操作成功却暂时不可查 | 返回 500 并记录 `traceId`，允许运营重试查询后补操作 | 人工核对日志；成功路径由集成测试覆盖 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| 已有 `auditRepository.append` 调用方 | 兼容。`clientIp` 可选，旧调用写空 | 无 | 先迁移再发布 API |
| 历史审计行 | 兼容。`client_ip` 为空，详情显示「未记录」 | 无 | 迁移可在线加列 |
| 商家端 | 无新接口 | 无 | 仅管理端页面 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1 契约与纯函数 | FR-02、FR-03、BR-03、BR-04 | 新增 `packages/shared/src/audit-log.ts` 与单测；导出 | 无 | 标签、脱敏、对比、默认时间窗单测通过 |
| T2 表与仓储 | FR-01、FR-06、NFR-01 | `0066_audit_log_client_ip.sql`、`tenant.ts`、`audit.repository.ts`、用户/租户名称批量方法 | T1 | 平台分页与详情可测；无物理外键 |
| T3 管理端查询 | FR-01～FR-04、FR-07、AC-01～AC-04、AC-06 | `apps/api/src/modules/audit/*`、`app.ts` | T2 | 权限、筛选、空结果、查阅不增行。管理端现网角色只有 `platform_admin`，无权限用例用缺少 `admin.audit.read` 的会话夹具，不新增角色 |
| T4 补写与 IP | FR-05、FR-06、AC-05 | 鉴权上下文、清点并给已有 HTTP `append` 补传 IP、登录、审批（含幂等不重写）、计价、解绑、组织服务、队列路由、能力包保留原审计 | T2 | 六类样例各 1 条；重置密码无明文；登录失败不写；审批重放不增行；总管家动作码不变；有请求上下文的新记录带 IP |
| T5 页面 | UI-01、UI-02、AC-07 | `AuditLogsPage.tsx`、详情弹窗、路由 `implemented` | T3 | 占位消失；弹窗居中；文案与 PRD 一致 |
| T6 门禁与验收 | NFR-02、NFR-03 | 受影响测试与页面 | T3～T5 | `web-design-guidelines` 逐行审计；`pnpm check:constraints`；真机 PG 集成测试零残留 |

测试缺口：现有仓库没有审计查询用例，也没有覆盖本次补写动作的计数断言。实施前需要一份只覆盖 AC-01～AC-07 的测试计划，不重复规划无关模块。
