# 业务测试计划：API 业务域模块化重构与语义统一

[返回需求简报](../BRIEF.md)

## 范围与依据

- **需求来源**：[PRD.md](../spec/PRD.md)（AC-01 ~ AC-06）与 [TECH_DESIGN.md](../design/TECH_DESIGN.md)
- **验证目标**：确认目录与模块单向边界重构、旧 `admin`/`billing` 移除、新接口路径（`/api/v1/admin/auth/*/kick`、`/api/v1/merchant/kyb/verification-check`）与管理端 `/billing` 占位回退均完整落地，且原有 994/996/997 与双端前端回归 100% 保持绿灯。

## 已有测试覆盖

| 需求 / 业务行为 | 已有测试或入口 | 覆盖范围及结果依据 | 仍需补验的部分 |
|---|---|---|---|
| 认证、短信、Session 强踢、KYB 门禁与 RLS | `apps/api/src/api.test.ts` | 覆盖商家注册/登录/找回密码/管理端强踢/`requireKyb` | 需同步新路径 `/admin/auth/tenants/:id/kick` 与 `/merchant/kyb/verification-check`，并补旧路径 404 断言 |
| 租户治理、门店配额与冻结、团队成员与邀请 | `apps/api/src/feature-996.test.ts` | 覆盖门店 CRUD/配额/冻结踢人、团队建号/邀请审批、管理端租户列表/详情/冻结解冻 | 需同步使用 `infra/in-memory-db` 种子工具，并补充租户列表积分余额经 `CreditQueryPort` 聚合验证 |
| 订单与积分中心集成 | `apps/api/src/order-center.test.ts`、`credit.integration.test.ts` | 覆盖订单支付/退款与积分账户/分桶/防穿仓 | 确认 `CreditQueryPort.getBalancesByTenantIds` 行为与密码工具导入路径更新后通过 |
| 管理端前端页面与强踢交互 | `apps/web-admin/src/App.test.tsx` | 覆盖 `/overview`、`/tenants` 详情/冻结/强踢与错误页 | 需移除 `/admin/pricing/rate-cards` 断言，补充 `/billing` 渲染 `ComingSoonState` 与 `/admin/auth/tenants/*/kick` 断言 |
| 商家端前端页面与路由 | `apps/web-merchant/src/App.test.tsx` | 覆盖工作台、门店、团队设置与认证流 | 确认全套测试与类型检查通过 |

## 待验业务用例

### TC-01：目录边界、单向依赖与单文件行数检查
- **关联需求**：AC-01, AC-02
- **前提与数据**：代码重构完成
- **操作步骤**：
  1. 检查 `apps/api/src/modules/` 子目录结构；
  2. 检索 `plugins/auth-guard.ts`、`modules/store/`、`modules/team/`、`packages/db/src/repositories/tenant.repository.ts` 的 `import` 依赖；
  3. 使用 `wc -l` 统计重构模块非测试文件行数。
- **预期结果**：不存在 `modules/admin/`、`modules/billing/`、`modules/common/`；无 `store <-> team`、`plugins -> modules/auth`、`team -> modules/auth`、`tenant.repository -> creditBuckets` 违规依赖；重构非测试源码单文件 ≤ 300 行。
- **验证方式与证据**：静态目录列表 + `grep` 导入检查 + `wc -l` 输出记录。

### TC-02：管理端强踢收敛至 `/api/v1/admin/auth/*` 与旧路径失效
- **关联需求**：AC-03
- **前提与数据**：已登录 `platform_admin` 会话，目标租户存在活跃商家会话
- **操作步骤**：
  1. 调用 `POST /api/v1/admin/auth/tenants/:tenantId/kick` 与 `POST /api/v1/admin/auth/users/:userId/kick`；
  2. 调用旧路径 `POST /api/v1/admin/tenants/:tenantId/kick` 与 `POST /api/v1/admin/users/:userId/kick`。
- **预期结果**：新路径返回 `200`、成功吊销全部关联会话并写入 `audit_logs`；旧路径返回 `404`；`web-admin` 列表强踢确认后请求新路径。
- **验证方式与证据**：`api.test.ts` 与 `apps/web-admin/src/App.test.tsx` 执行结果。

### TC-03：商家端 KYB 准入校验收敛至 `GET /api/v1/merchant/kyb/verification-check`
- **关联需求**：AC-04
- **前提与数据**：分别准备 `UNVERIFIED` 与 `ACTIVE`（或已完成 KYB）的商家会话
- **操作步骤**：
  1. 未认证租户调用 `GET /api/v1/merchant/kyb/verification-check`；
  2. 完成认证后再次调用 `GET /api/v1/merchant/kyb/verification-check`；
  3. 调用旧路径 `POST /api/v1/merchant/reach/access-check`。
- **预期结果**：未认证返回 `403 TENANT_UNVERIFIED`（`action: COMPLETE_KYB`）；已认证返回 `200 { verified: true }`；旧路径返回 `404`。
- **验证方式与证据**：`api.test.ts` 与 `merchant-kyb` 断言。

### TC-04：Billing 半成品清理与管理端 `/billing` 占位回退
- **关联需求**：AC-05
- **前提与数据**：`apps/api` 与 `apps/web-admin` 重构完成
- **操作步骤**：
  1. 请求 `/api/v1/public/billing/plans`、`/api/v1/public/billing/proration-preview`、`/api/v1/admin/pricing/rate-cards`；
  2. 在 `web-admin` 渲染 `/billing` 与 `/overview`。
- **预期结果**：上述旧接口返回 `404`；`web-admin` 访问 `/billing` 渲染 `ComingSoonState`（「订阅与计费即将上线」），`/overview` 正常渲染指标与卡片。
- **验证方式与证据**：`api.test.ts` 与 `apps/web-admin/src/App.test.tsx` 执行结果。

### TC-05：跨模块积分聚合与全仓回归验证
- **关联需求**：AC-06
- **前提与数据**：为指定租户在内存/积分账本中写入可用积分分桶
- **操作步骤**：
  1. 调用 `GET /api/v1/admin/tenants` 与 `GET /api/v1/admin/tenants/:tenantId`；
  2. 执行全仓 `pnpm typecheck`、`pnpm build`、`pnpm test`。
- **预期结果**：管理端租户列表与详情正确展示由 `CreditQueryPort` 聚合的 `creditBalance` / `balances.creditPoints`；全仓静态检查、构建与测试全部通过。
- **验证方式与证据**：全仓命令退出码 0 与各包测试通过汇总。

## 执行结果

> 执行基线：`5655f2f` + Feature 990 最终重构代码（最终编辑完成后重跑）。

| 用例 / 已有测试引用 | 结果 | 实际观察与证据 | 问题或复验事项 |
|---|---|---|---|
| TC-01（目录边界、单向依赖、单文件行数） | **通过** | `ls apps/api/src/modules` 仅含 `auth/credit/kyb/order/platform-overview/store/team/tenant`；`grep` 零反向/跨表依赖；重构文件最大 299 行（`tenant.in-memory.store.ts` 299、`team-invite.in-memory.store.ts` 298）；零 `any` | 无 |
| TC-02（`/api/v1/admin/auth/*/kick` 与旧路径 404） | **通过** | `apps/api/src/api.test.ts` 验证用户/租户强踢新路径 200+审计、旧路径 404；`apps/web-admin/src/App.test.tsx` 验证 `/tenants` 强踢二次确认 Modal 调用 `/api/v1/admin/auth/tenants/tn_kick_01/kick` 通过 | 无 |
| TC-03（`GET /api/v1/merchant/kyb/verification-check`） | **通过** | `apps/api/src/api.test.ts` 验证未认证 403 `TENANT_UNVERIFIED`、已认证 200 `{ verified: true }`、旧 `/reach/access-check` 404；`apps/web-merchant` `typecheck`/`build`/`test`（12/12）全部通过 | 无 |
| TC-04（Billing 半成品清理与 `/billing` 占位） | **通过** | `apps/api/src/api.test.ts` 验证 `/public/billing/plans` 与 `/admin/pricing/rate-cards` 返回 404；`apps/web-admin/src/App.test.tsx` 验证 `/billing` 回归 `ComingSoonState` 占位且 `/overview` 正常渲染 | 无 |
| TC-05（全仓包 `typecheck`/`build`/`test`） | **通过** | `@lingshu/shared` (9/9)、`@lingshu/billing` (12/12)、`@lingshu/redis` (4/4)、`@lingshu/db` (build+2/2，6 个 RLS 集成用例因无 `TEST_RLS_DATABASE_URL` 跳过)、`@lingshu/api` (build+32/32，3 个 PG/Redis 集成用例因无真库环境跳过)、`@lingshu/ui` (build+typecheck)、`@lingshu/web-admin` (typecheck+build+8/8)、`@lingshu/web-merchant` (typecheck+build+12/12) 全部通过 | 无 |
