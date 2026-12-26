# 管理端桌面端与节点运维台 技术方案

> Feature：919 | 有效需求来源：[PRD](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main` | 状态：待评审

[返回需求简报](../BRIEF.md) · [HTML 审阅版](TECH_DESIGN.html) · [代码设计附录](CODE_DESIGN.md)

## 需求依据与验收

以 [PRD](../spec/PRD.md) 为唯一需求与 AC 源：FR-01～FR-07、BR-01～BR-06、NFR-01～NFR-04、AC-01～AC-07。本期交付跨租户只读观测、系统概览指标接通、紧急解绑强踢。不做版本灰度、代商家配对、截图与凭据回看。

## 1. 方案概述

### 1.1 设计目标和设计原则

- 复用 935 已有 `desktop_devices` / `desktop_slots` / `desktop_executions` 与 Redis 心跳键，零新表。
- 管理端与商家端路由物理隔离：新增 `/api/v1/admin/desktop/*`，禁止复用 `/api/v1/merchant/desktop/*`。
- 跨租户读写走 `withPlatformAdminTransaction` + `*Platform` 仓储方法。
- 紧急解绑复用既有强踢语义，但操作者是平台管理员，必须写审计。
- 管理端投影禁止返回 `tokenHash`、任务参数/结果原文、截图与验证介质。
- UI 使用 `@lingshu/ui`，详情与确认为居中 `Modal` / `AlertDialog`，业务层零原生控件。

### 1.2 整体架构

```mermaid
flowchart LR
    AdminUI["web-admin /desktop-nodes"] --> AdminAPI["/api/v1/admin/desktop/*"]
    Overview["/api/v1/admin/overview"] --> Fleet["AdminDesktopService"]
    AdminAPI --> Fleet
    Fleet --> Repo["desktopRepository *Platform"]
    Fleet --> Redis["Redis 心跳 MGET"]
    Fleet --> Names["tenant/store 名称批量查询"]
    Fleet --> Unbind["强踢 + 审计"]
    Unbind --> WSS["既有 KICK / device.revoked"]
```

新增：平台仓储查询、管理端 Service/Routes、共享 DTO、管理端页面。修改：系统概览接口与页面、`revokeDeviceAndCleanup` 提升为可在平台事务中按 `tenantId` 执行。

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
| ---- | ---------- | ---------- | ------------------- | ---- |
| D1 零新表 | 现有三表已覆盖设备、槽位、执行与版本 | 大盘需聚合查询；不为灰度预建发布表 | 已确认 | §2.1.1 |
| D2 在线口径 | 以 Redis `desktopOnline` 键是否存在为准，与商家端 overview 一致 | PG `lastSeenAt` 有 5 分钟节流，不能单独当在线 | 已确认 | BR-01 |
| D3 解绑复用 | 平台事务内按设备所属 `tenantId` 调用同一清理函数，提交后走同一 KICK | 需把现有 `TenantTx` 清理改为 `AnyDbTx` + 显式 `tenantId` | 已确认 | CODE_DESIGN |
| D4 权限 | 查看 `admin.overview.read`，解绑 `admin.tenants.manage`；不新增权限码 | 只读运营无法解绑，符合最小权限 | 已确认 | BR-03 |
| D5 名称回填 | 列表先查设备，再批量查租户名/门店名 | 避免 desktop 仓储跨域 JOIN 租户表 | 已确认 | §2.3.1 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

零 DDL。使用字段：

- `desktop_devices`：`id/tenant_id/store_id/device_name/platform/os_version/app_version/status/paused/last_seen_at/deleted_at`
- `desktop_slots`：`device_id/platform/account_label/purpose/health/store_id/deleted_at`
- `desktop_executions`：`device_id/task_title/action_code/status/error_message/created_at/finished_at`（不读 args/result/evidence/verify media）
- Redis：`ls:{tenantId}:desktop:online:{deviceId}`、`ls:{tenantId}:desktop:revoked:{deviceId}`

#### 2.1.2 数据流设计

1. 大盘：PlatformTx 聚合在役设备、暂停数、任务与槽位计数 → 取出全部在役 `(tenantId, deviceId)` → Redis MGET → 计算在线/离线。
2. 列表：SQL 过滤系统/版本/暂停/关键词（电脑名、设备 ID、租户名）→ 分页 → 批量名称与槽位摘要 → MGET 在线态 → 若筛选在线/离线，在服务层过滤后再分页会不准。因此在线筛选改为：先取候选设备 ID，MGET 后过滤，再切片分页。在役规模按 NFR 上限 2000，可接受。
3. 详情：按 deviceId 查在役或已解绑设备；已解绑仍允许查看只读详情，便于确认切断结果。
4. 紧急解绑：校验原因 → PlatformTx 锁设备行 → 已 REVOKED 则幂等返回 → 清理任务/槽位 → 以**设备所属商家 `tenantId`** 写审计（禁止写成平台租户）→ 提交后写撤销黑名单、GETDEL 在线路由、发布 KICK、唤醒 Turn，并对 GEO 动作入队 `enqueueGeoDesktopSettled`，与商家解绑同一出口。

```mermaid
sequenceDiagram
    participant Ops as 平台运营
    participant API as admin desktop API
    participant PG as PostgreSQL
    participant Redis as Redis
    participant WSS as WSS 网关
    Ops->>API: POST force-unbind + reason
    API->>PG: PlatformTx 清理设备/任务并写审计
    API->>Redis: SET revoked + GETDEL online
    API->>Redis: PUBLISH KICK
    Redis->>WSS: 关闭套接字 4001
    API-->>Ops: 已紧急解绑
```

#### 2.1.3 接口设计

均挂 `/api/v1/admin`，响应 `ApiResult`。

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| GET | `/desktop/fleet-summary` | `admin.overview.read` | 8 项大盘计数 + 版本枚举 |
| GET | `/desktop/devices` | `admin.overview.read` | 分页列表 |
| GET | `/desktop/devices/:deviceId` | `admin.overview.read` | 详情 |
| POST | `/desktop/devices/:deviceId/force-unbind` | `admin.tenants.manage` | body: `{ reason, idempotencyKey }` |

`GET /overview` 变更：`onlineDesktopNodes` 改为真实在线数；新增 `offlineDesktopNodes` 供待办「桌面端离线」使用。失败时这两项回 `null`。

列表查询：`q, status=all|online|offline, paused=all|paused|active, platform, appVersion, attention=queued|running|login_expired|need_human, page, pageSize=20`。点击大盘后四项时带上对应 `attention`，筛出当前含该类任务或槽位的电脑。精确设备编号搜索包含已解绑设备，便于复查。

错误：设备不存在 404；原因不合法 422；无权限 403；已解绑再次提交 200 + `{ alreadyRevoked: true }`。

### 2.3 分模块详细设计

#### 2.3.1 packages/shared

新增 `admin-desktop.ts`：查询 Zod、DTO、任务状态/动作中文标签。动作未知时显示任务标题，不暴露裸码给主文案。

#### 2.3.2 packages/db

- `desktop.repo.ts` 新增 `*Platform` 查询；`revokeDeviceAndCleanup` 改为 `AnyDbTx` 且 WHERE 显式 `tenantId`。
- `store.repository.ts` 新增 `findNamesByIdsPlatform`。
- 列表关键词：设备名 ILIKE、设备 ID 精确、租户名通过先查 `tenants.name ILIKE` 得到 ID 集合再过滤。禁止无 tenant 条件的商家端查询。

#### 2.3.3 apps/api

- 新建 `admin-desktop.service.ts`、`admin-desktop.routes.ts`。
- `desktop.service.ts` 抽出提交后强踢函数供商家解绑与平台解绑共用；商家 `unbindDevice` 改为调用新的 `revokeDeviceAndCleanup(tx, tenantId, ...)` 签名，行为保持不变。
- `admin-overview.routes.ts` 注入 fleet summary。
- `app.ts` 注册管理端路由。
- 集成测试：`admin-desktop.pg-redis.integration.test.ts`，自清理。

#### 2.3.4 apps/web-admin

- `routes.tsx` 标记 `implemented: true`。
- `App.tsx` 注册页面。
- 新建 `pages/desktop-nodes/`：页面、详情弹窗、解绑确认。
- `OverviewPage.tsx`：离线待办可点，跳转 `/desktop-nodes?status=offline`。
- 页面测试覆盖空态、只读隐藏解绑、概览跳转。

### 2.4 供评审的代码设计（for review check）

关键签名、在线筛选分页、平台解绑与脱敏投影见 [CODE_DESIGN.md](CODE_DESIGN.md)。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
| -------------- | ---- | -------- | -------- |
| 在线筛选在服务层分页 | 设备很多时一次拉全量在役 ID | NFR 上限 2000；只取 id/tenantId | 集成测试造多设备 |
| 解绑后 GEO 任务悬挂 | 探测词次不结算 | 与商家解绑相同，提交后 `enqueueGeoDesktopSettled` | 复用 935 解绑断言 |
| 详情误返回 resultJson | 泄露页面内容 | DTO 白名单字段，测试断言无敏感键 | AC-03 |
| Redis 短暂失败 | 在线数不准 | 大盘失败返回错误，不把全部标离线 | 接口失败走「—」/重试 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
| ----------------- | -------------- | -------------------------- | ------------------------ |
| 商家端桌面页 / 935 WSS | 兼容，不改商家协议 | 无 | 先 API 后管理端即可 |
| 系统概览旧前端 | `onlineDesktopNodes` 从 null 变为 number | 旧前端已能显示数字 | 同仓一起发 |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
| ---- | ------------- | -------------------------- | -------- | ---------------- |
| T1 共享契约 | DTO/标签 | 新增 `packages/shared/src/admin-desktop.ts`，修改 `index.ts` | 无 | 类型可被前后端引用 |
| T2 平台仓储 | D1 D3 D5 | 修改 `desktop.repo.ts`、`store.repository.ts`；同步改商家 `unbindDevice` 调用点 | T1 | Platform 查询与解绑清理可用，商家解绑回归通过 |
| T3 管理端 API | FR-01～06 | 新增 admin-desktop service/routes/集成测试；修改 overview 与 `app.ts`、抽出 kick；解绑审计写商家 tenantId 并入队 GEO 结算 | T2 | AC-01～06 接口侧通过 |
| T4 管理端页面 | UI-01～03 | 新增页面与测试；修改 routes/App/Overview | T3 | 占位页替换，只读隐藏解绑 |
| T5 门禁与审计 | NFR-03 | 页面走查 | T4 | `pnpm check:constraints`、web-design-guidelines P0/P1 清零 |

## 6. 方案小结

本期只补平台看得见、切得断的最小运维闭环：复用 935 数据与强踢，新增隔离的管理端读写，不引入发布灰度体系。
