# 全仓安全边界、后台状态机、桌面端与架构防漂移全局治理 技术方案

> Feature：896 | 有效需求来源：[PRD](../spec/PRD.md)（AC-01 ~ AC-12） | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`cd8f7164` | 状态：已评审通过（闭环 3 P0 / 2 P1 / 2 P2，见 [DESIGN_REVIEW](../review/DESIGN_REVIEW.md)）

## 需求依据与验收

本方案严格承接 [PRD](../spec/PRD.md) 的 `FR-01 ~ FR-12` 与 `AC-01 ~ AC-12`，并追溯 [2027-01-01 全仓库技术债分析报告](../../../docs/technical-debt/2027-01-01-repository.md) 的 `D-01 ~ D-12`（方案 A：`T1 → T6`）。所有改动严守 `.agents/rules/AGENTS.md`、`02-database-rls.md`、`12-ui-gate.md` 与 `lingshu-ui-ux` 规范。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **安全默认收口（Secure by Default）**：不只修补单个漏口，而是通过 `auth-guard.ts` 默认写拦截、静态门禁检测未鉴权路由、`SessionStorePort.exists` 统一撤销复验、复用 `@lingshu/shared` SSRF 原语，杜绝同类问题复发。
- **单点真源与零破坏兼容**：不修改任何正常业务接口的请求/响应 JSON 结构、权限码或计费规则；所有共享原语下沉至现有公共位置，不引入任何新第三方 npm 依赖。
- **最小增量迁移**：仅新增 1 份只增索引的幂等迁移 `0076_hot_path_logical_fk_indexes.sql`（零物理外键 DDL，全中文注释）。
- **可验证可回滚**：每一任务块（`T1–T6`）均配备定向正反例单测或真机 PG+Redis 集成测试；`packages/ui` 与前端改动遵循 `lingshu-ui-ux` 并在编码/评审阶段执行 `web-design-guidelines` 离线逐行审计。

### 1.2 整体架构与分层改动视图

```mermaid
flowchart TB
    subgraph Edge["入站与安全边界 (T1/T2/T5)"]
        RL["rate-limit.ts (+register/reset/invites)"]
        AG["auth-guard.ts (非GET/HEAD默认isWriteAction + Redis SID复验 + Admin credentialVersion)"]
        WSS["desktop-wss.gateway.ts (maxPayload=512KB + per-socket 令牌桶)"]
        KYB["aliyun-four-factor.adapter.ts (严格 result==='1')"]
    end
    subgraph Domain["业务与后台状态机 (T1/T3)"]
        REG["DesktopActionSettlementRegistry (统一回执/解绑/清扫终态分发)"]
        SWEEP["平台游标分页清扫 (WeCom/Lead/GEO/Comment/Desktop)"]
        PRO["Proactive先入队再推next_run_at / Legal入队失败回滚QUEUED"]
        IDX["0076_hot_path_logical_fk_indexes.sql + geo-scope批量校验"]
    end
    subgraph Client["桌面端与双端前端 (T2/T4/T6)"]
        DA["desktop-agent (sync-engine/folder-watcher/slot-manager/ipc/wss-client)"]
        WA["web-admin (Scoped QueryClient + Logout重试 + adminFetch fieldErrors/AbortError)"]
        WM["web-merchant (SSE绑定storeId + Legal/Dashboard防竞态 + Controller拆解)"]
        UI["packages/ui (4处Popover迁Radix + 方向键无障碍)"]
    end
    subgraph Gate["防漂移门禁与工程基座 (T5/T6)"]
        L3["scripts/constraints (新增路由鉴权规则 + 清零16处生产T3豁免)"]
        ENV["docker-compose.yml pg16 + REQUIRE_INTEGRATION_TESTS=1"]
    end
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 状态 |
|---|---|---|---|
| **D1：`auth-guard.ts` 默认写拦截** | 对 `requireMerchantAuth`：若未显式传 `isWriteAction`，按 `req.method !== 'GET' && req.method !== 'HEAD'` 自动推导为 `true`；同时显式放行续费解冻链路与只读 POST 白名单（`POST /orders/:orderId/sync-status` 补 `allowFrozenReadonly: true`，`POST /subscriptions/quotes/*` 补 `isWriteAction: false`，`geo`/`lead` 写路由显式标注 `isWriteAction: true`）。 | 需核查全仓所有 `merchant-*.routes.ts` 的非 GET/HEAD 路由白名单，避免误拦续费解冻或只读预览。 | 已确认（P0-1 闭环） |
| **D2：桌面端终态分发收口** | 在 `packages/shared/src/desktop.ts` 统一动作域分类函数与终态载荷结构，并覆盖全部 4 条终态入口（`handleHandsResult`、`dispatchNextQueuedForDevice`、`desktop-unbind.ts`、`desktop-sweeper.handler.ts`），补齐 `DesktopUnbindCleanupItem.storeId`，且 `comments.scan`/`poi.reviews.scan` 统一由对应结算队列唤醒 Turn 避免双唤醒。 | `apps/api` 与 `apps/job-worker` 不直接互引，纯判定与载荷构造下沉 `@lingshu/shared`，两端各自注入队列投递。 | 已确认（P1-1 闭环） |
| **D3：泛型 Port 清零 16 处生产 T3 豁免** | 将 `CreditStorePort` / `OrderStorePort` / `StoreDataStorePort` / `TeamMemberStorePort` 泛型化为 `<TTx = TenantTx, TAdminTx = PlatformTx>`，PG 实现直接以 `<TenantTx, PlatformTx>` 零强转实例化；`credit-spend-guard.ts` 的订阅锁/退款查询通过 `CreditStorePort` 可选能力方法下沉，PG 走 `subscriptionRepository`、内存夹具空实现。 | 既 100% 清零全部 16 处 T3 豁免，又零破坏保留 38 处 S2 历史内存测试夹具。 | 已确认（P0-3 闭环） |
| **D4：热点文件增量拆解边界（T6）** | 按“零行为变更、低冲突高内聚”原则拆解：① `apps/api/src/app.ts` 抽离路由/模块装配函数至 `apps/api/src/bootstrap/`；② `apps/job-worker/src/worker-app.ts` 抽离处理器注册组并加固 `close()` 为 `try/catch` 逐项释放；③ `useWorkbenchController.ts` 抽离 SSE 生命周期子 Hook。 | 相比彻底重写，增量抽离可控且易于单测回归。 | 已确认 |

## 2. 详细设计方案

### 2.1 数据结构与迁移设计（`0076_hot_path_logical_fk_indexes.sql`）

严格遵循 `02-database-rls.md`（零 `FOREIGN KEY`/`REFERENCES`，全中文注释），仅增量创建高频逻辑外键索引（`CREATE INDEX IF NOT EXISTS`）：

```sql
-- 0076_hot_path_logical_fk_indexes.sql
-- 补齐审计日志、知识库、团队申请与 KYB 热路径逻辑外键索引（无物理外键 DDL）

CREATE INDEX IF NOT EXISTS idx_audit_logs_tenant_target_created
  ON audit_logs (tenant_id, target_type, target_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_audit_logs_actor_created
  ON audit_logs (actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_kb_documents_tenant_active_hold
  ON kb_documents (tenant_id, active_hold_id)
  WHERE active_hold_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_kb_chunk_assets_tenant_kb
  ON kb_chunk_assets (tenant_id, kb_id);

CREATE INDEX IF NOT EXISTS idx_kb_search_logs_tenant_store_created
  ON kb_search_logs (tenant_id, store_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_team_join_requests_tenant_store
  ON team_join_requests (tenant_id, store_id);

CREATE INDEX IF NOT EXISTS idx_kyb_verifications_tenant_license_file
  ON kyb_verifications (tenant_id, license_file_id);

CREATE INDEX IF NOT EXISTS idx_kyb_attempts_tenant_actor
  ON kyb_verification_attempts (tenant_id, actor_user_id, created_at DESC);
```

并在对应 Drizzle Schema（`packages/db/src/schema/{tenant,kb}.ts`）同步声明索引定义保持真源一致。

### 2.2 分模块详细设计与供评审代码骨架

#### 2.2.1 T1：安全与入站边界（`FR-01 ~ FR-04`）

1. **`map-radar` & `comment-mining` 鉴权补齐（`FR-01`）**：
   - `MerchantMapRoutesDeps` 与 `MerchantCommentMiningRoutesDeps` 增加 `readonly guards: AuthGuards`。
   - `merchant-map.routes.ts` 4 条路由分别挂载 `guards.requireMerchantAuth({ permission: 'lead.view' | 'lead.follow' | 'content.generate', isWriteAction })`。
   - `merchant-comment-mining.routes.ts` 9 条路由按既有 `assertPermission` 权限码挂载 `guards.requireMerchantAuth({ permission, isWriteAction })`（所有 POST/PUT 均设 `isWriteAction: true`）。
   - `apps/api/src/app.ts` 传入 `guards`；核查无其他遗漏路由。

2. **阿里云生产 KYB 严格判定（`FR-02`）**：
   ```ts
   // apps/api/src/infra/kyb/aliyun-four-factor.adapter.ts
   const codeStr = payload.code !== undefined && payload.code !== null ? String(payload.code) : '';
   const resultStr = payload.data?.result !== undefined && payload.data?.result !== null
     ? String(payload.data.result)
     : '';
   // 仅当接口业务码成功（缺省或 '0'/'200'）且 data.result 严格为 '1' 时放行；严禁使用 || 短路
   const apiSuccess = codeStr === '' || codeStr === '0' || codeStr === '200';
   const matched = apiSuccess && resultStr === '1';
   ```

3. **默认写冻结拦截与法务辞退纠纷隔离（`FR-03`）**：
   - `apps/api/src/plugins/auth-guard.ts`：
     ```ts
     const effectiveIsWriteAction =
       opts.isWriteAction ?? (req.method !== 'GET' && req.method !== 'HEAD');
     ```
     同时逐一核查商家端所有 POST 只读检索路由（如 `POST /kb/sandbox/ask`、`POST /dashboard/ask` 等需扣分/调 LLM 属于写行为应拦截；`POST /auth/logout` 独立不走 `requireMerchantAuth`；续费/订单创建已配 `allowFrozenReadonly: true`）。仍显式为 `merchant-geo.routes.ts`、`merchant-geo-syndicate-stream.routes.ts`、`merchant-lead.routes.ts` 全部写路由标注 `isWriteAction: true` 保持清晰自文档化。
   - `packages/core-domains/src/legal/services/contract-ledger.service.ts`：在 `getDisputeDetail` 与 `resolveDispute` 读取 `row` 后立即校验：
     ```ts
     if (row.caseType === 'LABOR_DISMISS' && ctx.role !== 'tenant_owner') {
       throw AppError.forbidden('员工辞退赔偿与解除合同纠纷仅限企业主理人查看与处理');
     }
     ```

4. **KB 拉图 SSRF/OOM、公开限流与 WSS 防护（`FR-04`，P0-2 闭环）**：
   - 将 `packages/capability-hub/src/security/ssrf-fetch.ts` 中的 `createSafeLookup` + `createSsrfSafeFetch` + `readResponseWithByteLimit`（基于 `http`/`https.request` 的建连期 `lookup` IP 校验与流式字节截断）下沉至 `@lingshu/shared/src/ssrf-fetch.ts`（`capability-hub` 改为 re-export 保持兼容），`packages/kb/src/ingest/image-bridge.ts` 直接调用 `createSsrfSafeFetch({ maxRedirects: 0, maxResponseBytes: maxBytes })`，彻底封堵 DNS-Rebinding TOCTOU 与 chunked OOM。
   - `apps/api/src/plugins/rate-limit.ts`：在 `DEFAULT_PUBLIC_RATE_LIMIT_RULES` 新增 `/api/v1/merchant/auth/register`（`auth_register`, 20/60s）、`/api/v1/merchant/auth/password/reset`（`auth_password_reset`, 20/60s）、`/api/v1/public/invites/`（`public_invite`, 60/60s）。
   - `apps/api/src/app.ts:1308`：`await app.register(websocket, { options: { maxPayload: 512 * 1024 } })`；`desktop-wss.gateway.ts` 为每连接维护轻量化内存令牌桶（容量 40、速率 20 帧/秒，仅限单连接生命周期不跨请求持久化，满足无状态约束），超限记录 `warn` 并 `socket.close(1008, 'RATE_LIMIT_EXCEEDED')`。

#### 2.2.2 T2：会话撤销闭合与双端契约/状态对齐（`FR-05, FR-10`）

1. **Redis SID 复验与管理端 `credentialVersion`（`FR-05`）**：
   - `SessionStorePort` 增加 `exists(scope: 'merchant' | 'admin', sid: string): Promise<boolean>`（Redis 实现仅执行 `EXISTS`，不刷新 TTL）。
   - `auth-guard.ts` 的 `req.reverifyAuth` 在 PG 校验前先查 `await deps.sessionStore.exists('merchant', session.sid)`，返回 `false` 立即中断 SSE。
   - `admin-auth.service.ts:31-36` 登录创建会话时写入 `credentialVersion: credentialVersion(found.user.passwordHash)`；`requireAdminAuth` 校验 `credentialVersion` 并挂载 `req.reverifyAuth`（校验 Redis `exists('admin', sid)` + PG 状态与密码版本）；`admin-agent-test.routes.ts:149` 将 `verifyAccess: req.reverifyAuth` 传入 `streamSessionDualTrack`。
2. **管理端前端隔离与契约修复（`FR-05, FR-10`）**：
   - `apps/web-admin/src/main.tsx` 移除模块级全局 `QueryClient`，在 `AdminSessionProvider` 下按 `key={`${status}:${user?.id ?? 'anon'}`}` 挂载独立 `QueryClientProvider` 并在卸载时 `client.clear()`（复用 `web-merchant` `ContextBoundary` 成熟范式）。
   - `apps/web-admin/src/session/admin-session.tsx`：`handleLogout` 仅当 `err instanceof ApiHttpError && err.status === 401` 时视作会话已失效清空本地；网络/5xx 错误保留明确警告提示与重试入口，不伪报“已退出管理控制台”。
   - `apps/web-admin/src/api-client.ts`：`catch (err)` 首行判断 `if (err instanceof DOMException && err.name === 'AbortError') throw err;`；解析错误体优先读取 `payload.error.fieldErrors`（兼容 `detail`）。
3. **商家端切店 SSE 与法务/驾驶舱竞态修复（`FR-10`）**：
   - `apps/web-merchant/src/api/sse-stream.ts`：在 `consumeAgentSessionSse` 入口捕获 `const initialStoreId = readStore()`，重连条件增加 `readStore() !== initialStoreId` 即安静退出，避免携新门店头重连旧会话；`useWorkbenchController.ts` 在 `currentStoreId` 变化时主动 `stopSse()`。
   - `ContractsWorkbenchTab.tsx`：轮询 effect 依赖改为 `[activeReview?.id, activeReview?.status, loadAll]`，深链与轮询均用 `cancelled` + `prev?.id === targetId` 守卫。
   - `useDashboardController.ts`：`submitQuestion` 与 `refreshPin` 引入 `askSeqRef`/`pinSeqRef` 守卫，且 `range`/`selectedStoreParam` 变化时递增 `askSeqRef` 并重置 `askResult`/`askNotice`。

#### 2.2.3 T3：桌面终态分发、后台任务恢复与清扫分页（`FR-06, FR-07, FR-08, FR-11`）

1. **桌面终态回调统一（`FR-06`）**：
   - 在 `packages/shared/src/desktop.ts` 新增纯函数 `classifyDesktopTerminalDomain(actionCode: string)`（识别 `geo` / `viral` / `comments.scan` / `poi.reviews.scan` / `other`）与对应终态信封构造辅助。
   - `desktop-unbind.ts` 扩展返回 `viralSettledItems`、`commentScanSettledItems`、`poiReviewsSettledItems`，在 `desktop.service.ts` 解绑事务提交后统一入队；`desktop-sweeper.handler.ts` 补齐 `comments.scan` 与 `poi.reviews.scan` 的过期/超时终态入队。
2. **先入队再推进 & 入队失败回滚（`FR-07`）**：
   - `apps/job-worker/src/handlers/proactive/sweep.handler.ts`：改为先 `deps.queuePort.enqueue(...)`（带确定性 `idempotencyKey`），成功后再 `advanceNextRunAtOptimisticPlatform`；增加 keyset 游标循环（单次上限 20 页防无限循环）与单条失败跳过。
   - `packages/core-domains/src/legal/services/contract-review.service.ts`：`startDeepReview` 与 `confirmCounterpartyAndResume` 事务内加 `lockByIdForUpdate`，记录前序状态 `prevStatus`（`FAST_SCANNED` 或 `AWAITING_COUNTERPARTY_CONFIRM`）；外部 `enqueueContractReview` 失败时在 `catch` 内开启补偿事务将仍处于 `QUEUED` 的记录回滚至 `prevStatus` 再抛出错误，避免永久卡死。
3. **5 处平台清扫游标化与错误隔离（`FR-08`）**：
   - `packages/db/src/repositories/` 为 `wecomConnectionRepository.listActiveConnectionsPlatform`、`leadRepository.listSlaCandidateTenantsPlatform`、`geoRepository.listDueScheduledSyndicateContentsPlatform`、`commentMiningRepository.listTimedOutRunningBatchesPlatform` 增补可选 keyset `cursor` 参数（向后兼容旧调用）。
   - 对应 `wecom.handlers.ts`、`lead-sla-sweep.service.ts`、`geo-maintenance.handlers.ts`、`comment-scan-settled.handler.ts` 改为分页循环直到尾页（配安全上限防死循环），每租户/每条包 `try/catch` 并输出结构化 `logger.warn` + `failedCount`。
   - `desktop-sweeper.handler.ts`：为当轮事务失败的 `tenantId` 写入短 TTL（5 分钟）Redis 退避集合或在循环内传递 `excludeTenantIds`，避免单租户 500 条坏数据跨 tick 饿死全平台。
4. **GEO 批量校验与管理端队列审计（`FR-11`）**：
   - `apps/api/src/modules/geo/geo-scope.ts` 新增 `assertGeoResources(deps, ctx, kind, ids)`，单次批量读取归属门店并校验全部 `ids`，替换 `merchant-geo.routes.ts` 与 `merchant-geo-syndicate-stream.routes.ts` 循环调用。
   - `apps/api/src/modules/job-control/admin-job.routes.ts` 为 `trigger`、`retry`、`deleteDlqJob` 补齐 `appendJobAudit`。

#### 2.2.4 T4：桌面端本地同步、监听与 IPC 边界（`FR-09`）

1. **`sync-engine.ts`**：将 Step 1–4 包裹在 `try { ... } catch (err) { ... }`，区分 `AbortError`（标记 `CANCELLED`）与网络异常（标记 `FAILED`），始终执行 Step 5（`POST /batches/:id/complete` + `onRemoteResult`）；在 `flushPreparedChunk` 增加 `try { ... } finally { ... }` 清理 `cursor` 与未消费 `chunk` 临时文件。
2. **`folder-watcher.ts` + `desktop-asset-sync.helpers.ts`**：`serializeFolderView` 改为 `entitlements.allowAutoWatch && row.autoWatchEnabled && row.status === 'ACTIVE'`；`NativeFolderWatcherManager` 探测目录缺失触发回调后立即关闭并移除该 `FSWatcher`。
3. **`slot-manager.ts`**：新增 `assertSafeSlotId(slotId)` 校验 `/^(default|dslot_[a-zA-Z0-9_-]{4,64})$/` 并断言 `path.resolve(profilesRootDir, slotId)` 严格位于 `profilesRootDir` 内；`openSlotForLogin` 与 `acceptDispatch` 互斥检查（占用中返回明确错误）；新增 `abortAllAndCloseLoginContexts()` 挂接至 `onRevoked` 与 `before-quit`。
4. **`asset-sync-ipc.ts` & `renderer/index.html`**：`desktop:pick-preview-folder` 发放主进程内存一次性预览令牌（或登记允许路径白名单 Map），`desktop:bind-folder` 仅允许绑定已通过原生弹窗选中的路径；`update-folder`/`remove-folder` 对 `folderId` 校验 `DesktopAssetFolderIdSchema` 并 `encodeURIComponent`；`renderer/index.html` 添加严格 CSP `<meta>`。
5. **`wss-client.ts`**：`connect()` 与 `device.revoked` 均显式关闭旧 `ws` 并用 `if (currentWs !== ws) return;` 守卫事件回调。
6. **服务端 `aggKey` Lua 原子化**：`desktop-asset-sync.service.ts` 写入机会聚合键与 `desktop-asset-opportunity.handler.ts` 消费删除改用两个轻量 Redis Lua 脚本（合并递增 `generation`；按期望 `generation` 或 `isMorningFlush` 原子 `GETDEL`）。

#### 2.2.5 T5：机制防漂移、T3 豁免清零与环境对齐（`FR-12`）

1. **新增路由鉴权静态门禁（`scripts/constraints/governance.mjs`）**：扫描 `apps/api/src/modules/**/*.routes.ts` 中非 `public-*` / 非 `*-webhook*` / 非 `*-auth.routes.ts` 的受保护路由注册，凡未在路由 `options.preHandler`（或同文件统一守卫助手）挂载 `requireMerchantAuth` / `requireAdminAuth` 的直接阻断，并在 `governance.test.mjs` 补充正反例单测。
2. **清零 16 处生产 T3 豁免**：逐一改造 `packages/core-domains/src/{credit/credit-spend-guard.ts,credit/credit.store.ts,order/order.store.ts,org/store.store.ts,org/team-member.store.ts,subscription/plan-refund-hooks.ts,subscription/subscription-fulfillment.service.ts}` 与 `apps/api/src/modules/subscription/subscription-refund.service.ts` 及 `order-center.integration.test.ts`，移除全部 `as unknown as TenantTx/PlatformTx` 强转，同步从 `scripts/constraints/governance-baseline.json` 删除 16 条 T3 条目（仅保留历史 S2 测试夹具）。
3. **CI 集成测试强校验与 PG16 对齐**：在公共测试辅助处支持 `REQUIRE_INTEGRATION_TESTS=1`（设置后缺失 `TEST_DATABASE_URL`/`TEST_REDIS_URL` 直接 `throw` 而非 `skipIf`）；`docker-compose.yml:3` 镜像从 `pgvector/pgvector:pg17` 对齐为 `pgvector/pgvector:pg16`。

#### 2.2.6 T6：热点模块拆解与 UI 无障碍收口（`FR-12`）

1. **`packages/ui` 4 处手写 Popover 迁移 Radix**：将 `workbench-liquid-menus.tsx`（3 处）与 `workbench-skills-pill.tsx`（1 处）的原生 `role="dialog"` + `document` 监听迁移为 `@radix-ui/react-popover`（复用现有依赖），并为 `WorkbenchWebSearchPopover` 的 `radiogroup` 补充 `ArrowUp`/`ArrowDown`/`Home`/`End` 键盘导航与焦点同步，补齐键盘交互单测与 `web-design-guidelines` 离线逐行审计。
2. **热点装配根与控制器增量拆解**：
   - `apps/job-worker/src/worker-app.ts`：`close()` 改为按依赖逆序逐项 `try/catch` 释放防止中途抛错泄漏连接；按域抽离处理器注册块至 `apps/job-worker/src/bootstrap/`。
   - `apps/api/src/app.ts`：抽离桌面端网关/增长域路由注册块至 `apps/api/src/bootstrap/`，降低单文件认知与合并冲突面。
   - `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts`：抽离 `useWorkbenchSseLifecycle.ts` 子 Hook 收口 SSE 与切店生命周期。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| `auth-guard` 默认将非 GET/HEAD 视为写操作，可能误拦截需要冻结态可用的 POST 路由 | 冻结租户无法续费或执行允许的只读操作 | 逐一审计 `apps/api/src/modules/` 全部 `requireMerchantAuth` 路由，保留 `allowFrozenReadonly: true` 续费/订单白名单 | 跑通全量 `apps/api` 鉴权/订阅/订单真机集成测试 |
| 清零 16 处 T3 豁免修改 Port 接口 `tx` 类型签名 | 影响上游调用方编译或测试夹具类型 | 将共享 Port 接口统一为 `TenantTx` / `PlatformTx` / `AnyDbTx`，同步更新对应调用方并跑全仓 `typecheck` | `pnpm typecheck` + `pnpm check:constraints` 零报错 |
| 桌面端 `asset-sync-ipc` 绑定目录令牌化影响现有单测或热重载 | 合法目录绑定失败 | 令牌校验兼容直接单测注入，桌面端绑定流程始终先经 `pick-preview-folder` | 运行 `apps/desktop-agent` 全量单测 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | 是否需配套发版 |
|---|---|---|
| 商家端 / 管理端 / 桌面端 HTTP & WSS 协议 | 完全向后兼容：所有成功响应体字段不变；WSS `maxPayload: 512KB` 远大于 `HandsResultPayloadSchema.output.max(200_000)` 上限 | 服务端可独立先发版，桌面端随下一版平滑升级 |
| 数据库迁移 `0076` | 纯 `CREATE INDEX IF NOT EXISTS`，零表结构变更、零锁表破坏 | 常规 `pnpm db:migrate` 即可，支持单独 `DROP INDEX` 回滚 |

## 5. 任务分解

| 任务 | 关联需求 | 变更范围 | 前置依赖 | 验收条件 |
|---|---|---|---|---|
| **T1** | FR-01 ~ FR-04 | `map-radar`/`comment-mining`/`geo`/`lead`/`legal`/`kyb`/`image-bridge`/`rate-limit`/`desktop-wss`/`auth-guard` | 无 | AC-01 ~ AC-04 全部单测与真机集成测试通过 |
| **T2** | FR-05, FR-10 | `sessionStore`/`auth-guard`/`admin-auth`/`admin-agent-test`/`web-admin`/`web-merchant` | T1 | AC-05、AC-10 通过 |
| **T3** | FR-06 ~ FR-08, FR-11 | `shared/desktop`/`desktop-unbind`/`desktop-sweeper`/`proactive`/`legal`/`wecom`/`lead`/`geo`/`comment`/`admin-job`/`0076` 迁移 | T1 | AC-06 ~ AC-08、AC-11 通过 + `0076` 真机迁移通过 |
| **T4** | FR-09 | `apps/desktop-agent` + `desktop-asset-sync` + `desktop-asset-opportunity` | T3 | AC-09 桌面端单测 + 服务端 Lua 集成测试通过 |
| **T5** | FR-12 | `scripts/constraints` + `governance-baseline.json` + 16 处 T3 生产代码 + `docker-compose.yml` + 测试强校验 | T1 ~ T3 | AC-12 门禁与 T3 归零验证通过 |
| **T6** | FR-12 | `packages/ui` Popover Radix 迁移 + `app.ts`/`worker-app.ts`/`useWorkbenchController.ts` 拆解 + `web-design-guidelines` 离线审计 | T2, T5 | AC-12 全量构建、单测、UI 审计与真机回归通过 |
