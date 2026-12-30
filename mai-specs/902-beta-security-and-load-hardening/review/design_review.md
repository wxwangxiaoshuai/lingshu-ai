# 902 技术方案评审报告

> 目标 Feature：[BRIEF.md](../BRIEF.md) | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（基线 `main@e5e65191`） | 初评日期：2026-12-30 | 复评日期：2026-12-30

## 总体结论：**通过**（复评闭环）

**核心依据**：初评指出的 **3 项 P0、4 项 P1、2 项 P2（R-01 ~ R-09）** 在修订版 [TECH_DESIGN.md](../design/TECH_DESIGN.md) 中已全部闭环，并经对照真实代码逐项核验一致（真实路由前缀、企微侧边栏前端路径、`trustProxy` + Nginx 覆写 `X-Forwarded-For`、二级域名 Nginx 拓扑、`AGENT_WORKER_HOST=0.0.0.0`、`credit_holds.status = 'HELD'`、`PlatformTx` 仓储方法、`createPgDesktopHandsGatewayStore.prepareDispatchInTx` 桌面占槽契约及复用既有 `docker/Dockerfile` 三 target）。

复评仅识别 **2 项 P2 实施期细节提示（R-10、R-11）**，均无架构或契约风险，在 T1/T2 编码时顺手对齐即可，**建议直接进入编码实施**。

---

## 复评核验结果（R-01 ~ R-09 闭环追踪）

| 编号 | 原级别 | 原问题摘要 | 复评状态 | 复核依据（方案位置与真实代码核验） |
|---|---|---|---|---|
| **R-01** | **P0** | 安全头豁免与公开入口限流路由前缀不匹配 | **已解决** | 方案 §2.3.1 已全部对齐真实路由（`/api/v1/wecom-sidebar/*`、`/api/v1/public/wecom-media/*`、`/api/v1/merchant/auth/sms/send`、`/api/v1/merchant/auth/login/`、`/api/v1/admin/auth/login`、`/api/v1/public/geo/`、`/api/v1/public/payments/`、`/api/v1/webhooks/`）；`geoPublicSsrApp` 独立挂 `X-Frame-Options: SAMEORIGIN`；Nginx 豁免 `/wecom-sidebar` 与 `/p/wecom-media/`（核对 `apps/web-merchant/src/main.tsx:18-20` 一致）。 |
| **R-02** | **P0** | Fastify 缺 `trustProxy` 导致 Nginx 反代后 IP 折叠 | **已解决** | 方案 §2.2 / §2.3.1 / §2.3.5 新增 `API_TRUST_PROXY`（生产单机默认 `1`）传入主实例与 `geoPublicSsrApp`，Nginx 全反代 `location` 强制写死 `proxy_set_header X-Forwarded-For $remote_addr;`。 |
| **R-03** | **P0** | 单机 Nginx 与 Compose 拓扑 3 处硬断裂 | **已解决** | 采用已确认的二级域名托管（`app.cyjhub.com` / `admin.cyjhub.com` / `p.cyjhub.com`），零前端路由改造；Nginx 商家端补齐 `location ^~ /WW_verify_` 反代（核对 `apps/api/src/modules/wecom/wecom-verify-file.routes.ts:12` 一致）；Compose 显式注入 `AGENT_WORKER_HOST=0.0.0.0`（核对 `apps/agent-worker/src/config/env.ts:11` 一致）。 |
| **R-04** | **P1** | 超时 Hold 巡检状态枚举写错且易违背 T1/T2 门禁 | **已解决** | 方案 §2.1.2 / §2.3.2 / §2.4 已修正为 `status = 'HELD'`（核对 `packages/db/src/repositories/recovery-audit.repository.ts:196` 一致），并在该仓储新增 `PlatformTx` 方法 `countOverdueCreditHoldsPlatform`。 |
| **R-05** | **P1** | `RATE_LIMITED` 错误码与 `ApiResult.fail` 签名不符 SSOT | **已解决** | 方案 §2.1.2 / §2.3.1 / §2.4 明确在 `packages/shared/src/errors.ts` 新增 `'RATE_LIMITED'` 与 `AppError.rateLimited(...)`，限流插件统一返回 `ApiResult.fail(AppError.rateLimited(...), req.traceId)`。 |
| **R-06** | **P1** | `error-handler.ts` 缺无 Redis 降级与直返 500 覆盖 | **已解决** | 方案 §2.3.2 / §2.4 已将 5xx 滑窗计数移至 `onResponse` 钩子按 `reply.statusCode >= 500` 统计，无 Redis 时静默跳过滑窗计数但保留 `TenantIsolationViolationError` 立即告警。 |
| **R-07** | **P1** | AC-04 桌面端多槽位并发抢占与断连重连设计缺失 | **已解决** | 方案 §2.3.4 第 4 项已补齐基于 `createPgDesktopHandsGatewayStore(db).prepareDispatchInTx`（核对 `packages/core-domains/src/agent-ops/desktop-hands-store.adapter.ts:77-148` 一致）的 20 并发单槽占槽（1 成功 + 19 `DESKTOP_SLOT_BUSY`）、多槽互不阻塞及断连释放重连断言。 |
| **R-08** | **P2** | `ops-health-watchdog` DLQ 增量基线未登记 Redis Key | **已解决** | 方案 §2.1.1 已补登记 `ls:platform:ops:dlq:snapshot`（`HASH`，TTL `86400s`），进程内零状态。 |
| **R-09** | **P2** | 复用既有 `docker/Dockerfile` 与本机演练域名口径 | **已解决** | 核对 `docker/Dockerfile` 已含 `api` / `job-worker` / `agent-worker` 三 target，方案 §2.3.5 明确复用并仅新增 `Dockerfile.web`；Runbook 明确以 `/etc/hosts` 映射二级域名避开 `localhost` Fail-Fast。 |

---

## 复评新增提示（不阻断实施）

| 编号 | 级别 | 问题摘要 | 代码/方案证据 | 实施期处理建议 |
|---|---|---|---|---|
| **R-10** | **P2** | `geoPublicSsrApp` 透传 `trustProxy` 与 `traceId` 兜底 | `apps/api/src/modules/geo/public-ssr.routes.ts:50` 独立调用 `Fastify({ logger: false })`，且 `apps/api/src/app.ts:2879` 在该实例上挂载 `registerPublicGeoRoutes`（`/geo/leads` 与 `/geo/events` 内部依赖 `req.ip` 做限流） | 实施 T2 时在 `BuildGeoPublicSsrAppDeps` 增加 `trustProxy` 字段并由 `geo.module.ts` 透传，确保 `p.cyjhub.com` 经 Nginx 反代后 `req.ip` 生效；若也在 `geoPublicSsrApp` 挂接 `registerPublicRateLimit`，`req.traceId` 需做 `req.traceId ?? IdFactory.trace()` 兜底。 |
| **R-11** | **P2** | §2.4 `AppError.rateLimited` 代码示意构造器参数写法偏差 | 方案 §2.4 写 `new AppError('RATE_LIMITED', message, 429, detail)`；真实代码 `packages/shared/src/errors.ts` 构造器接收对象入参 `new AppError({ code, httpStatus, message, detail })`（见 `public-geo.routes.ts:32`） | 实施 T1 时按 `packages/shared/src/errors.ts` 真实对象入参签名编写 `AppError.rateLimited`。 |

---

## 范围取舍与待验证事项

- **本次必须落实**：T1 ~ T6 全部任务（含实施期顺手对齐 R-10、R-11）。
- **保持现状 / 延后事项**：不引入 Prometheus / Grafana / k6 / `@fastify/rate-limit`，保持 MVP 轻量路线；多层代理（CDN + SLB + Nginx）待后续拓扑演进时再将 `API_TRUST_PROXY` 扩展为 CIDR 列表。
- **实施期回归验证点**：修改 `apps/api/src/config/env.ts` 新增 `NODE_ENV=production` 必填项后，同步核查并回归全仓已有 `env.test.ts` 或以 `NODE_ENV=production` 启动的测试用例；AC-03/04/06 本身已覆盖核心真机验证与演练，无需额外起草独立业务测试计划。
