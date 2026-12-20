# 939 商家会话业务测试计划

[简报](../BRIEF.md) · [PRD](../spec/PRD.md) · [设计修订](../design/TECH_DESIGN.md)

## 范围与依据

商家团队试点，真实 PG + Redis、隔离端口、两租户和独立浏览器上下文。D7 只核查迁移契约。

## 已有测试覆盖

[组织集成](../../../apps/api/src/modules/team/org-unlimited.pg-redis.integration.test.ts) 覆盖成员和申请，[组件](../../../apps/web-merchant/src/App.test.tsx) 覆盖页面逻辑。另补跨标签验收。

## 待验业务用例

|编号及依据|前提及操作|预期与证据|
|---|---|---|
|TC-01 AC-01|甲双标签团队阻塞查询后退出，乙同筛选进入，阻塞乙查询，释放甲结果，后退、重登甲。|逐帧无甲标识，旧弹窗、二维码、401 和错误无副作用，另一标签失效。|
|TC-02 AC-02|甲切分店，另一页保留总店，刷新及重登。|核对页面门店、请求头与默认店。|
|TC-03 AC-03|当前店失效，分别留下多家、一家、零家。|多店重选前刷新仍阻断，一店自动选择，零店给引导。末店保护时由组件验证零店。|
|TC-04 AC-04|同店店长降运营，再禁用或撤销，旧身份向新会话写入。|权限与 UI 同步，降权保留身份，撤销结束会话，核对写入无越权。|
|TC-05 AC-05|断网退出，恢复网络刷新再重试，另测过期、错配、不可写。|立即隐藏，未确认可重试，刷新不恢复，不误退新账号。|
|TC-06 AC-06|已受理任务后换号。|核对取消请求和任务归属，乙不可接手。|
|TC-07 AC-07|检查公共契约、反例、迁移清单及清理。|无共享门店读路径，保留真实回归入口与残留检查。|

finally 关闭浏览器与服务，撤销会话，按随机租户清理数据及缓存。

## 执行结果

执行时间：2026-12-20（真实本地 PostgreSQL + Redis + Chrome 无头浏览器）。

1. **商家端组件与类型检查**：
   - `pnpm --filter @lingshu/web-merchant test --run src/App.test.tsx` → **15 passed / 0 failed**（含公开邀请页免旧上下文拦截、零店语义链接引导、`revokePending()` 区分 `AbortError` / 500 提示 / 401 完成退出）。
   - `pnpm --filter @lingshu/web-merchant exec tsc --noEmit` → 退出码 0。
2. **静态门禁（AC-07 `M1`）**：
   - 在 `scripts/constraints/governance.mjs` 新增 `M1` 规则（禁止 `apps/web-merchant/src` 业务代码直读/直写 `ls.merchant.currentStoreId` / `ls.merchant.context` / `MERCHANT_STORE_STORAGE_KEY` / `CONTEXT_KEY`，禁止在 `session/context-boundary.tsx` 外 `new QueryClient()`）。
   - 正反例单测位于 `scripts/constraints/governance.test.mjs`。
   - `pnpm check:constraints` → **全部通过（SQL: 49, TS: 1428, UI: 588；单测 27/27 通过）**。
3. **后端真机 PG + Redis 集成测试**：
   - `apps/api/src/modules/team/org-unlimited.pg-redis.integration.test.ts` → **1 passed / 0 failed**（218ms）。
   - `apps/api/test/merchant-workbench-approvals.pg-redis.integration.test.ts` → **6 passed / 0 failed**（743ms，含“旧页面不能用新 Cookie 写团队、注销或续期新会话”）。
4. **真机浏览器回归（`mai-specs/939-session-context-lifecycle/test/browser.mts`）**：
   - 命令：`TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... PLAYWRIGHT_MODULE=... ./apps/api/node_modules/.bin/tsx mai-specs/939-session-context-lifecycle/test/browser.mts` → **退出码 0**。
   - 实际输出：
     - `TC-02 双页分店与刷新请求通过`
     - `TC-01 未见甲回显，采样帧数 29`
     - `TC-06 换号未发业务取消，乙不可接手甲已受理任务`
     - `TC-04/05 旧身份写入与退出被拒绝，乙门店和会话仍有效`（同步核验 CORS `access-control-expose-headers` 包含 `x-merchant-context`）
     - `TC-05 离线登出刷新及重试，服务端确认失效`
     - `TC-02 重登恢复默认门店`
     - `TC-03 失效待选、刷新、单店自动选择通过`
     - `已清理甲回归` / `已清理乙回归`（PG 与 Redis `ls:{tenantId}:*` 均核验为 0 残留）。
5. **已补齐的遗留项**：
   - **TC-06**：已在 `browser.mts` 自动化验证换号期间零业务取消请求、乙尝试审批/撤销甲的已受理加入申请与邀请均返回 403/404。
   - **重复副本清理**：已删除 `apps/api/src/modules/team/team-member.store.ts` 并将唯一测试夹具引用切至 `@lingshu/core-domains/org`，同步收紧 `scripts/constraints/governance-baseline.json`。
   - **SSE 与 CORS**：`apps/web-merchant/src/api/sse-stream.ts` 补齐 `|| !current()` 避免退出后多余退避；`apps/api/src/app.ts` CORS 配置显式暴露 `x-merchant-context`。

## AC-07 公共接口职责与剩余迁移清单

| 模块 / 文件 | 公共接口 / 导出 | 职责边界 |
|---|---|---|
| `packages/shared/src/merchant-context.ts` | `MERCHANT_CONTEXT_HEADER` / `MERCHANT_RENEW_HEADER` / `MERCHANT_BOOTSTRAP` | 商家端请求上下文头契约 SSOT |
| `apps/api/src/infra/session/merchant-context.ts` | 上下文生成与校验辅助 | 服务端按会话绑定/比对上下文头 |
| `apps/web-merchant/src/session/browser-context.ts` | `contextCurrent` / `captureContext` / `invalidateScope` / `readStore` / `writeStore` / `bindRequest` / `beginLogout` / `finishLogout` | 标签级身份快照、按会话门店存储、退出墓碑、请求绑定与公开路由豁免（`/public/`） |
| `apps/web-merchant/src/session/context-boundary.tsx` | `ContextBoundary` / `revokePending` / `useContextSync` | 按身份+门店重建 `QueryClient`、多店待选阻断、零店语义引导、退出重试与跨标签同步 |

- **门禁反例与正例**：见 `scripts/constraints/governance.test.mjs` 中 `M1` 用例（拦截页面直读/直写门店/上下文键与边界外 `new QueryClient()`，放行 `browser-context.ts`、`context-boundary.tsx` 及测试文件）。
- **剩余迁移清单**：
  - 商家端已全量收敛（`git grep` 确认无业务组件直读 `localStorage` 门店键）。
  - `apps/web-admin` 管理端与其他非团队试点业务域（如异步任务接受后换号 TC-06 端到端）按后续 Feature 推进。
