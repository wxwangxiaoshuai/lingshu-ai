# 969 能力层底座 — 代码审查与真机验证报告（Code Review · 复评通过）

> **Feature**：969（`969-capability-hub-connectors-mcp-oauth`）
> **有效需求来源**：[PRD.md](../spec/PRD.md)（2026-12-10 评审修订版）
> **技术方案基线**：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)、[design_review.md](design_review.md)
> **初评日期**：2026-12-10｜**复评日期**：2026-12-10
> **比较基线**：`HEAD` = `433b71d`（`main` 分支）+ 当前工作区全部未提交改动（含本次 P0/P1 修复与 3 份新增真机 PG + Redis 集成测试：`packages/capability-hub/src/services/capability-billing-oauth.pg-redis.test.ts`、`apps/job-worker/src/handlers/capability-auth-expire.pg-redis.test.ts`、`apps/api/test/capability-routes-hitl-replay.pg-redis.integration.test.ts`）

---

## 1. 总体结论（复评）

**评审结论：建议合并（全部 3 项 P0 阻断缺陷与 4 项 P1 重要问题均已修复并经本地真机 PG + Redis 复验关闭；8 个受影响包 TypeScript 编译、L3 工程约束门禁及受影响模块测试全部绿灯）**

**复评亮点与额外闭环**：
- **全部 P0 / P1 关闭**：初评列出的 P0-1 ~ P0-3 与 P1-1 ~ P1-4 均已按最小有效修复落地，且具备真机 PG 16 + Redis 回归断言。
- **补测期额外发现并一并修复 2 项真实隐患**：
  1. **OAuth 并发回调落库唯一索引竞态**：在真机并发双发 OAuth 回调测试中实测触发 `uq_connector_cred_active` 冲突，已在 [credential-vault.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/services/credential-vault.service.ts#L207-L295) 为 `upsertStaticCredential` / `upsertOAuthCredential` 增加按 `(credTenantId, connectorId, scopeUserId)` 的 Redis 分布式锁串行化保护，复测并发通过；
  2. **Skill 2.0 `requiredConnectors` / `requiredTools` API 透传遗漏**：在真机联动测试中发现 `agent-skill.service.ts` 及商家/管理端路由 Zod Schema 漏透传这两个字段，已在 [agent-skill.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-skill.service.ts#L31-L220)、[merchant-agent-governance.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/merchant-agent-governance.routes.ts#L55-L71) 与 [admin-agent.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/admin-agent.routes.ts#L76-L95) 补齐，彻底闭合 AC-10。
- **非阻断项**：3 项 P2 优化建议（MCP chunked 流式 1MB 拦截、跨 origin 重定向剥离自定义 API Key 头、商家端状态枚举收紧与 `holdCredits` 错误细分）保持非阻断，可后续迭代处理。

---

## 2. 复评真机验证证据与 AC 覆盖矩阵

### 2.1 复评执行检查与真机验证记录

| 检查项 | 执行命令 / 范围 | 目标环境 | 退出码 | 实际结果与观察 |
|---|---|---|---|---|
| **L3 工程约束门禁** | `pnpm check:constraints` | 本机工作区 | `0` | **通过**：SQL 19 / TS 806 / UI 328 全绿；T1/T2 租户隔离（含新增 `expirePendingByConnectorPlatform`）、零物理外键、UI 规范 14/14 全部通过 |
| **8 个受影响包 TypeScript 类型检查** | `pnpm --filter @lingshu/{shared,db,capability-hub,agent-runtime,model-runtime,api,agent-worker,job-worker} typecheck` | 本机 | `0` | **全绿（8/8 通过）**：P0-3 已彻底关闭 |
| **`@lingshu/capability-hub` 单测 + 真机 PG/Redis 集成测试** | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/capability-hub test` | 本地真机 PG 16 + Redis | `0` | **15/15 通过**：`domain-security.test.ts`（10/10）+ `capability.pg-redis.test.ts`（2/2）+ 新增 `capability-billing-oauth.pg-redis.test.ts`（3/3，覆盖 P0-1/P0-2/P1-1/P1-2/P1-3/AC-06/AC-07/AC-08/AC-11） |
| **`@lingshu/job-worker` 24h 超时清扫真机测试** | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/job-worker exec vitest run src/handlers/capability-auth-expire.pg-redis.test.ts` | 本地真机 PG 16 + Redis | `0` | **1/1 通过**：验证超时 `PENDING` 收敛为 `EXPIRED`、清空 `toolArgs` 并发布 Redis SSE 终态帧 |
| **`@lingshu/api` 969 路由/HITL/Skill 2.0 + 971 回归真机测试** | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run test/capability-routes-hitl-replay.pg-redis.integration.test.ts test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts` | 本地真机 PG 16 + Redis | `0` | **6/6 通过**：`capability-routes-hitl-replay`（2/2，HTTP 路由 403、`USER_PERSONAL` 禁代批、L2 覆写、AC-09/AC-10 展开）+ `agent-hitl-presets-skills-replay`（4/4） |
| **`@lingshu/agent-runtime` 单测 + 真机 Redis 集成测试** | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-runtime test` | 本地真机 PG 16 + Redis | `0` | **22/22 通过**（含 `capability-pipeline.test.ts` 4/4 与 `redis-agent-coordinator.pg-redis.test.ts` 3/3） |
| **`@lingshu/agent-worker` 真机 PG/Redis 集成测试** | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/agent-worker test` | 本地真机 PG 16 + Redis | `0` | **9/9 通过**（含 `worker-app.pg-redis.integration.test.ts` 5/5） |
| **`@lingshu/model-runtime` 单元测试** | `pnpm --filter @lingshu/model-runtime test` | 本机 | `0` | **52/52 通过** |
| **`@lingshu/shared` 存量基线说明** | `pnpm --filter @lingshu/shared test` | 本机 | — | `capability.test.ts` 6/6 通过；`model-runtime.test.ts` 2 处历史 977/978 基线漂移非 969 引入，不阻断 969 |

### 2.2 PRD 验收标准（AC-01 ~ AC-12）核对矩阵

| AC 编号 | 核心要求 | 复评状态 | 闭环证据 |
|---|---|---|---|
| **AC-01** | 三层连接器归属与多租户/跨用户隔离 | ✅ 已通过 | `merchant-capability.routes.ts` 拦截 `PLATFORM_SHARED`（HTTP 403）；`oauth21.service.ts` 纵深校验 `USER` 私有归属（404）与 `PLATFORM_SHARED`（403）；双真机集成测试通过 |
| **AC-02** | 云端禁 `stdio` 与 SSRF 防护 | ✅ 已通过 | `ssrf-policy.ts` + `ssrf-fetch.ts` + `domain-security.test.ts`（10/10） |
| **AC-03** | HTTP-to-MCP 桥接、JSONPath 裁剪、1MB/超时/熔断 | ✅ 已通过 | `http-compiler.ts` + `http-bridge.adapter.ts` + `resilience-executor.ts` + `capability.pg-redis.test.ts` |
| **AC-04** | 三层读/写推断、命名空间消歧与 L2 受控一键覆写 | ✅ 已通过 | `inference.ts` + `namespace.ts` + `agent-hitl.service.ts` + `capability-routes-hitl-replay.pg-redis.integration.test.ts` 实证 `USER_PERSONAL` 禁代批（403）与 `autoApproveFuture` 覆写为 `L1_AUTO` |
| **AC-05** | AES-256-GCM 密钥环加密与零明文泄漏 | ✅ 已通过 | `credential-cipher.ts` + `audit-redactor.ts` + `capability.pg-redis.test.ts` |
| **AC-06** | OAuth 2.1 原位挂起与回调并发幂等续跑 | ✅ 已通过 | `oauth21.service.ts` + `credential-vault.service.ts` 写锁串行化 + `capability-billing-oauth.pg-redis.test.ts` 实证并发双发回调仅唤醒 1 次 Resume Run |
| **AC-07** | Step-Up 增量授权、拒绝收敛与 24h 超时收敛 | ✅ 已通过 | `capability-billing-oauth.pg-redis.test.ts`（Step-Up scope 合并、`DENIED` 清空 `toolArgs`、平台下线跨租户收敛）+ `capability-auth-expire.pg-redis.test.ts`（24h 超时清扫 + SSE 广播） |
| **AC-08** | 官方付费工具最前置预检、985 预冻结/实扣/退费 | ✅ 已通过 | `apps/agent-worker/src/server.ts` 已补传 `pricingService`/`meteringService`；`capability-billing-oauth.pg-redis.test.ts` 联动真实 985 PG+Redis 账本实证 0 积分最前置拦截、Hold→Commit 实扣、Hold→Release 全额退还 |
| **AC-09** | 自定义连接器零 Skill `connector_load` 动态挂载 | ✅ 已通过 | `engine-prepare.ts` + `builtin-tools.ts` + `step-loop-tools.ts` + `capability-routes-hitl-replay.pg-redis.integration.test.ts` 实证目录摘要与零 Skill 按需展开 |
| **AC-10** | Skill 2.0 `requiredConnectors`/`requiredTools` 动态联动 | ✅ 已通过 | `agent-skill.service.ts` 与路由层已补齐字段透传；`capability-routes-hitl-replay.pg-redis.integration.test.ts` 实证落库、读取与工具动态展开联动 |
| **AC-11** | 沙箱试跑隔离性与计费边界 | ✅ 已通过 | `connector.service.ts` `sandboxRunTool` 接入 985 计费；`capability-billing-oauth.pg-redis.test.ts` 实证余额不足 402、dryRun 0 扣费并返估算、真实试跑成功实扣 30、失败全额退还 |
| **AC-12** | 架构解耦与工程约束门禁 | ✅ 已通过 | `pnpm check:constraints` 全绿 + 8 个受影响包 `typecheck` 退出码 `0` |

---

## 3. 初评发现关闭台账

### 3.1 P0（阻断项 — 全部已关闭）

| 编号 | 原问题摘要 | 修复落点与复核依据 | 状态 |
|---|---|---|---|
| **P0-1** | 商家端 `POST /connectors/:id/oauth/authorize` 漏拦截 `PLATFORM_SHARED` 及 `USER` 归属防线缺失 | [merchant-capability.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/capability/merchant-capability.routes.ts#L274-L283) 拦截 `PLATFORM_SHARED`（403）；[oauth21.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/services/oauth21.service.ts#L232-L249)、[L344-L350](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/services/oauth21.service.ts#L344-L350) 补充 `USER` 私有归属 404 与 `merchant` 域禁 `PLATFORM_SHARED` 纵深校验。HTTP 路由级与服务级真机测试均已复验通过。 | ✅ 已关闭 |
| **P0-2** | `apps/agent-worker/src/server.ts` 漏传 `pricingService` 与 `meteringService` | [server.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/server.ts#L79-L89) 已补传 `pricingService` 与 `meteringService`；真实 985 账本真机集成测试已复验最前置预检、Hold/Commit/Release 全链路。 | ✅ 已关闭 |
| **P0-3** | `apps/api` TypeScript 编译检查因 `agent_skills` 必填列报错 | [agent-hitl-presets-skills-replay.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts#L726-L744) 已补齐 `requiredConnectors: []` / `requiredTools: []`；8 包 `typecheck` 退出码 `0`。 | ✅ 已关闭 |

### 3.2 P1（重要项 — 全部已关闭）

| 编号 | 原问题摘要 | 修复落点与复核依据 | 状态 |
|---|---|---|---|
| **P1-1** | 商家端沙箱试跑（`dryRun=false`）未接入 985 官方付费工具计费 | [connector.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/services/connector.service.ts#L690-L890) 接入最前置余额预检（402）、`estimateAndHold`、成功 `settleCommit`、失败 `releaseHold` 与真实 `chargedPoints` 审计；[capability.module.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/capability/capability.module.ts#L34-L72) 与 [app.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1161-L1169)、[L1263-L1271](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1263-L1271) 已注入 `meteringService`/`creditQueryPort`。真机 985 账本测试复验通过。 | ✅ 已关闭 |
| **P1-2** | 平台官方连接器停用/下线/删除未跨租户收敛商家 `PENDING` 挂起请求 | [capability-auth-request.repo.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/repositories/capability-auth-request.repo.ts#L200-L223) 新增 `expirePendingByConnectorPlatform(tx: PlatformTx, ...)`；[connector.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/services/connector.service.ts#L502-L578) 对 `PLATFORM` 连接器改走 `withPlatformAdminTransaction` 跨租户收敛。真机测试与 L3 门禁 T2 复验通过。 | ✅ 已关闭 |
| **P1-3** | `PLATFORM_SHARED` 缺凭证时 `canConfigureInPlace` 误置为 `true` | [runtime-bridge.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/services/runtime-bridge.service.ts#L431-L437)、[L506-L511](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/services/runtime-bridge.service.ts#L506-L511) 收紧为 `USER_PERSONAL \|\| (TENANT_SHARED && connector.manage)`。真机测试断言 `false` 通过。 | ✅ 已关闭 |
| **P1-4** | AC-06/07/08/09/10/11 缺少真机 PG + Redis 集成测试 | 新增 [capability-billing-oauth.pg-redis.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/services/capability-billing-oauth.pg-redis.test.ts)、[capability-auth-expire.pg-redis.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/job-worker/src/handlers/capability-auth-expire.pg-redis.test.ts) 与 [capability-routes-hitl-replay.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/capability-routes-hitl-replay.pg-redis.integration.test.ts)，全部在真机 PG + Redis 运行绿灯且 `afterAll` 零残留清理。 | ✅ 已关闭 |

### 3.3 P2（非阻断建议 — 保留供后续迭代）

1. **[P2-1] MCP Chunked 响应 1MB 流式拦截**（[mcp-client.adapter.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/adapters/mcp-client.adapter.ts#L55-L63)）：建议后续对无 `content-length` 的 chunked 响应流增加字节计数中断。
2. **[P2-2] 跨 origin 重定向剥离自定义 API Key 头**（[ssrf-fetch.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/security/ssrf-fetch.ts#L171-L177)）：建议后续支持透传自定义认证 Header 名并在跨 origin 重定向时一并剥离。
3. **[P2-3] 商家端更新状态枚举收紧与 `holdCredits` 错误细分**（[merchant-capability.routes.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/capability/merchant-capability.routes.ts#L66)、[runtime-bridge.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/capability-hub/src/services/runtime-bridge.service.ts#L614-L624)）：商家端 `PATCH /connectors/:id` 状态建议限定 `ACTIVE | DISABLED`；`holdCredits` 仅在余额不足类错误时返回 `credit_insufficient` 卡片。

---

## 4. 结项就绪说明

- **代码评审流程已闭合**：无未关闭 P0/P1 阻断项，AC-01 ~ AC-12 全部验证通过。
- **未纳入本 Feature 的存量项**：`packages/shared/src/model-runtime.test.ts` 历史 2 处 977/978 基线漂移（非 969 引入），建议单独清理。
