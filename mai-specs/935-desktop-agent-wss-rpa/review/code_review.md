# 935 代码评审报告（L4 独立三方复评 + 双 UI 门禁）

> Feature：935 (`935-desktop-agent-wss-rpa`) | 有效需求来源：[PRD 产品规格](../spec/PRD.md)（2026-12-20 审定版）
> 方案依据：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（v3） | [design_review.md](./design_review.md)
> 风险分级：**L4**（设备签名凭证鉴权、跨实例 WSS 网关、多租户隔离、Brain–Hands 核心执行协议）
> 复评日期：2026-12-20 | 总体结论：**有条件通过（Conditional Pass — 第 1 轮全部 9 P0 / 6 P1 与第 2 轮复评检出 2 P0 / 9 P1 均已修复并实测闭环；剩余项仅 macOS 真机 Electron 实操验收 AC-05 与少量非阻断 P2）**

[返回需求简报](../BRIEF.md)

---

## 1. 总体结论与 L4 复评分工

### 1.1 总体结论
- **结论**：**有条件通过（P0 = 0、P1 = 0，可进入合并/真机验收阶段）**。
- **核心依据**：
  - 第 1 轮评审检出的 **9 项 P0、6 项 P1** 及双 UI 门禁问题全部完成定点修复与真机 PG + Redis 集成测试补齐；
  - 第 2 轮 L4 三方独立复评新检出的 **2 项 P0**（`apps/desktop-agent` 渲染端缺少 `createRoot` 与 Vite 打包产物；`POST /executions/:executionId/cancel` 漏多门店归属校验）及 **9 项 P1**（存证 `fileId` 绑定 `executionId` 前缀、`confirmPairCode` 双击 CAS 防孤儿设备、`hands.result(FAILED)` 不重置故障槽位为 `READY`、门店冻结 `errorCode = 'STORE_FROZEN'`、`socket.on('message')` 顶层异常捕获与 `device.pause_changed` 心跳态检查、`desktop-hands-store` 严格门店隔离、`zhihu.article` 不静默丢配图、`fetchBootstrap` 后补发 `slot.report`、`useWorkbenchController` 改用 `merchantFetch`、`App.tsx` 平台中文标签与 a11y、分布式锁竞争与跨 IP 单码 5 错真机测试）均已即时修复并复验通过；
  - 剩余非阻断项：macOS 真机 Electron + Playwright 交互实操验收（AC-05）及少量 P2 优化项。

### 1.2 第 2 轮 L4 独立复评分工与裁决

| 评审职责 | 实际执行者 | 审查维度 | 第 2 轮初判 | 补修后状态 |
|---|---|---|---|---|
| **独立评审者 #1** | `code-review`（`6ffe6f36`） | 端到端业务接线完整性（P0-1/2/3/7/9、P2-1） | 1 P0 / 3 P1 / 2 P2 | **P0/P1 全部补修闭环** |
| **独立评审者 #2** | `code-review`（`6fd4109d`） | 安全、多租户/多门店隔离、配对与存证、WSS 状态机（P0-4/5/6/8、P1-1/2） | 1 P0 / 6 P1 / 4 P2 | **P0/P1 全部补修闭环** |
| **独立评审者 #3** | `code-review`（`5e152758`） | Sweeper、Drivers、UI 双门禁与测试可信度（P1-3/4/5/6、P2-2~6） | 1 P0 / 4 P1 / 6 P2 | **P0/P1 全部补修闭环** |
| **主审复核 + 真机实测** | 主编排者 | 去重汇总、全量补修、真机 PG + Redis 集成测试、构建与约束复跑 | — | **全部实测通过** |

---

## 2. 实测验证证据（最终复跑结果）

| 检查项 | 命令 | 退出码 | 实际观察 |
|---|---|---|---|
| 依赖锁同步与桌面端构建 | `pnpm install --prefer-offline && pnpm --filter @lingshu/db --filter @lingshu/core-domains --filter @lingshu/desktop-agent build` | `0` | `apps/desktop-agent` 完成 `tsc` + `vite build`（1.83s），产出 `dist/renderer/index.html` 与打包 JS/CSS/字体资产 |
| 工程约束与 UI 门禁 | `pnpm check:constraints` | `0` | L3 约束全绿（SQL: 51, TS: 1477+, UI: 602+）；治理单测 30/30 通过；UI 规范校验通过 |
| 多工作区类型检查 | `pnpm --filter @lingshu/{shared,db,core-domains,ui,desktop-agent,web-merchant,agent-worker,job-worker} typecheck` | `0` | 全部 8 个工作区零错误；`@lingshu/api` 中 `modules/desktop/*` 与 `src/app.ts` 零新增错误 |
| 桌面端 Driver & Runtime 单测 | `pnpm --filter @lingshu/desktop-agent test` | `0` | `src/drivers/drivers.test.ts` **7/7 通过**（含 SSRF 拦截、DOM 选择器验证码 + 轮次上限、配图临时文件清理、窄长图 320px 压缩、`safeStorage` 与 WSS `4001` 撤销） |
| 共享契约 & 计费单测 | `pnpm --filter @lingshu/shared exec vitest run src/a2ui-actions.test.ts`、`pnpm --filter @lingshu/billing exec vitest run src/domain/quota.test.ts` | `0` | 5/5 + 6/6 全部通过 |
| `desktop.repo` 真机 PG 集成测试 | `TEST_DATABASE_URL=... pnpm --filter @lingshu/db exec vitest run src/repositories/desktop.repo.integration.test.ts` | `0` | 1/1 通过（143ms）：多租户隔离、`SAVEPOINT` 防 `25P02`、RETRY `:r1`、迟到回调留痕、`NEED_HUMAN`/恢复/终态释放槽位、真实插满 20 条第 21 条返 `QUEUE_FULL` |
| `desktop-status` 真机 PG+Redis 集成测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/core-domains exec vitest run src/agent-ops/desktop-status.adapter.pg-redis.integration.test.ts` | `0` | 1/1 通过（49ms）：多门店在线/离线准确统计与清理 |
| `desktop` 控制面 + WSS + Redis 网关真机集成测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api exec vitest run src/modules/desktop/desktop.pg-redis.integration.test.ts` | `0` | 1/1 通过（343ms）：跨 IP 单码 5 错作废、单 IP 限流、并发双击 `confirmPairCode` CAS 防孤儿设备、并发 `pollPairTicket` Lua `GETDEL` 单次消费、租户 `FOR UPDATE` 行锁配额、多店 `store_manager` 越权（含 `sendCancel` 返 403）、改名落库、跨实例 `dispatch→ack→NEED_HUMAN→恢复→COMPLETED` 释放槽位、解绑 `<1s` `KICK` 强踢 |
| `desktop-sweeper` 真机 PG+Redis 集成测试 | `TEST_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/job-worker exec vitest run src/handlers/desktop-sweeper.pg-redis.integration.test.ts` | `0` | 1/1 通过（91ms）：分布式锁防重入（持锁跳过返 0）、24h 离线过期 `EXPIRED`、10m 人工超时 `FAILED`、15m 在线超时 `RECONCILE_REQUIRED` |

---

## 3. 原 P0 / P1 与第 2 轮复评 P0 / P1 闭环清单

| 编号 | 问题描述 | 修复落地证据（`file:line`） | 状态 |
|---|---|---|---|
| **P0-1 / R2-P0-1** | `apps/desktop-agent` 缺失主进程/托盘/WSS/渲染打包 | 补齐 `src/main/{index,credential-store,slot-manager,wss-client}.ts`、`src/preload/index.ts`、`src/renderer/{App.tsx,main.tsx,index.css,index.html}`、`vite.config.ts`、`vitest.config.ts`；`vite build` 产出 `dist/renderer/index.html` + bundle | **已闭环** |
| **P0-2** | `app.ts` 漏挂 `@fastify/websocket`/WSS/`cancelExecution`/路由前缀与鉴权 | `apps/api/src/app.ts:4,1135-1172,1454-1462,1658-1661`；`merchant-desktop.routes.ts:47-132` 改相对路径 `/desktop/*` 与 `guards.requireMerchantAuth` | **已闭环** |
| **P0-3** | `agent-worker` 未装配 `desktopDispatcher` | `apps/agent-worker/src/adapters/desktop-pack-dispatcher.adapter.ts` + `worker-app.ts:500-512,541-542,812-813` | **已闭环** |
| **P0-4** | `hands.result` / `NEED_HUMAN` / 离线补跑状态闭环缺失 | `desktop-wss-handlers.ts`、`desktop.repo.ts:468-717`、`desktop-hands-store.adapter.ts` 补齐终态 CAS、迟到回调留痕、证据 `CONFIRMED` + `idempotencyKey` 前缀核验、`NEED_HUMAN`/恢复与 Ledger 截止时间同步、`slot.report` 触发离线队列拉取 | **已闭环** |
| **P0-5 / R2-P1-2** | 配对键失配、非原子消费、单码 5 错未删、并发双击孤儿设备 | `desktop.service.ts:85-160,294-499`：`session.claimTicket` 服务端内聚、`LOCK_CONFIRM_PAIR_LUA` CAS、`CONSUME_PAIR_TICKET_LUA` 原子 `GET+DEL`、单码 5 错删码、`timingSafeUtf8Equal` | **已闭环** |
| **P0-6 / R2-P0-2 / R2-P1-1 / R2-P1-6** | 存证通道缺失、多店越权与 `sendCancel` 漏门店校验 | `file.service.ts` 新增 `presignDeviceUpload`/`confirmDeviceUpload`（校验 `DEVICE_PRESIGN` 与 `expectedIdempotencyPrefix`）；`public-desktop.routes.ts` 补 `/evidence/presign` 与 `executionId` 核验；`desktop.service.ts`、`sys-overview.pack.ts`、`desktop-hands-store.adapter.ts`、`redis-desktop-hands.gateway.ts:sendCancel` 全部补齐严格门店鉴权 | **已闭环** |
| **P0-7** | `PATCH /desktop/devices/:deviceId` 未落库 | `desktop.service.ts:502-529` 新增 `updateDeviceMeta` 并接入 `merchant-desktop.routes.ts:97-107` | **已闭环** |
| **P0-8** | 配额校验缺租户 `FOR UPDATE` 行锁与双连接嵌套 | `desktop.service.ts` `confirmPairCode` 与 `createSlotFromDevice` 在单 `withTenantTransaction` 内先 `tenantRepository.findByIdForUpdate` 再校验配额写入 | **已闭环** |
| **P0-9 / R2-P1-8** | `desktop.repo.integration.test.ts:18` 编译报错；工作台伪造取消成功且裸用 `fetch` | `requireTestEnv({ database: true })`；`useWorkbenchController.ts` 改用 `merchantFetch` 并严格区分 `UNREACHABLE` / `ALREADY_COMPLETED` / 异常分支 | **已闭环** |
| **P1-1 / R2-P1-5** | WSS `pendingAcks` 覆盖、握手码、心跳态、入站校验与顶层异常 | `desktop-wss.gateway.ts` 补 `reqId`/`connectionSeq` 隔离与断连清理、4001/1011 区分、`HEARTBEAT_LUA` 全分支、重连踢旧、Zod 校验、`device.pause_changed` 心跳校验与 `message` 顶层 `try/catch` | **已闭环** |
| **P1-2** | `unbindDevice` 事务前读旧路由漏踢 | `desktop.service.ts` 事务提交写 120s 黑名单后用 `GETDEL_ONLINE_LUA` 原子取最新路由发 `KICK` | **已闭环** |
| **P1-3** | Sweeper 缺锁/游标/租户隔离/软删过滤 | `desktop-sweeper.handler.ts` 补 `DistributedLockPort`、`(cursorTs, id)` 游标、按租户 `try/catch`、`Promise.allSettled`；`desktop.repo.ts` 补 `isNull(deletedAt)` | **已闭环** |
| **P1-4 / R2-P1-7** | `web.probe` SSRF、`zhihu.article` 验证码死循环/静默丢配图 | `web-probe.driver.ts` 拦截非 `http/https`、回环/私网/IPv4-mapped IPv6 并复检重定向落点；`zhihu-article.driver.ts` 改 DOM 选择器 + `MAX_TAKEOVER_ROUNDS=5` + 显式 `fill`/`click` + 无 `downloadTempFile` 显式抛错不静默丢图 + 发布态等待 | **已闭环** |
| **P1-5** | 商家端设置页配对未轮询确认、缺筛选与行内编辑、双 UI 门禁缺陷 | `SettingsDesktopPage.tsx`、`SettingsDesktopDialogs.tsx`、`desktop-execution-card.tsx` 改 `merchantFetch`、补配对轮询与确认、筛选/语义 `<table>`/行内编辑 `PATCH /slots/:slotId`、稳定 `slot.id` key、`<img>` `onError` 降级 | **已闭环** |
| **P1-6 / R2-P1-3 / R2-P1-4** | 缺真机集成测试与 `QUEUE_FULL` 真实断言 | 补齐 4 套真机 PG + Redis 集成测试并全部运行通过，测试数据在 `finally` 彻底清理 | **已闭环** |

---

## 4. 剩余非阻断项（P2 & 后续实操验收）

1. **AC-05 macOS 真机 Electron 实操验收**：`apps/desktop-agent` 已完成 `tsc + vite build` 产物与单测验证；待在有桌面图形环境的 macOS 宿主机启动 `electron .` 完成配对、知乎槽位登录、人工接管弹窗与全页存证端到端实操录屏/验收。
2. **可选 P2 演进建议（不阻断当前交付）**：
   - `desktop-hands-store.adapter.ts` 的 `cancelQueuedOfflineIfStillQueued` 可顺带写入 `card/state_updated` 加速工作台卡片收敛；
   - `desktop-sweeper.handler.ts` 可将单租户计数改为事务提交后再累加，防单租户回滚时日志统计微偏；
   - `apps/desktop-agent/src/main/slot-manager.ts` 的 `openSlotForLogin` 可纳入同槽位锁互斥；如后续需要支持知乎图文云端配图直传，可在 `public-desktop.routes.ts` 新增设备签名下载预签端点并接入 `slot-manager.ts` 的 `downloadTempFile`。
