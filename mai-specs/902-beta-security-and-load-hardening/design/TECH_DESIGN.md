# 发版前多租户安全加固、并发压测防穿仓与首批种子商家内测发版 技术方案

> 返回：[BRIEF.md](../BRIEF.md)
> Feature：902 | 有效需求来源：[BRIEF.md](../BRIEF.md) & 2026-12-30 会话确认（单机 Docker Compose + PG + Redis、独立二级域名托管、企微群机器人告警、单租户 20–50 / 全站 50–100 并发水位） | Profile：standard | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main@e5e65191` | 状态：评审修订版（已闭环 [design_review.md](../review/design_review.md) R-01 ~ R-09）

## 需求依据与验收

本 Feature 为纯工程安全加固、并发压测与内测发版就绪度专项（无 UI 页面变更，跳过独立 PRD，以 [BRIEF.md](../BRIEF.md) 与会话拍板为唯一有效需求来源）：

- **部署形态**：单台本机 Docker Compose 部署完整栈（PostgreSQL 16/pgvector + Redis 7 仅内网监听 + `api` + `agent-worker` + `job-worker` + Nginx 按独立二级域名分别托管 `web-merchant` / `web-admin` 与 GEO SSR，零前端路由改造）。
- **告警通道**：企业微信群机器人 Webhook（`OPS_ALERT_WECOM_WEBHOOK_URL`），带 Redis 静默去重防告警风暴，未配置时静默降级为结构化 `warn` 日志。
- **压测水位**：单租户 20–50 并发抢扣积分/配额/桌面端槽位、全站 50–100 并发请求，基于本地真机 PG 16 + Redis 7 执行。
- **交付定位**：自动化验证 + 发现 P0/P1 安全或并发缺陷就地修复 + 固化回归门禁与发版/回滚 Runbook。

### 可判定验收标准（AC）

| AC 编号 | 维度 | 可判定验收标准 |
|---|---|---|
| **AC-01** | 生产配置强校验 | `NODE_ENV=production` 时，`api` / `agent-worker` / `job-worker` 对 `CORS_ALLOWED_ORIGINS`（禁止缺省、通配 `*` 与 `localhost`）、`WECOM_SIDEBAR_STATE_SECRET`（≥32 位）、`WECOM_PUBLIC_MEDIA_SECRET`（≥32 位）、`MODEL_CREDENTIAL_SECRET`（≥32 位非默认）执行 Fail-Fast 拦截；`API_TRUST_PROXY` 受控传入 Fastify；`OPS_ALERT_WECOM_WEBHOOK_URL` 若配置则强制校验为合法 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send` URL。 |
| **AC-02** | 安全响应头与公开入口限流 | `apps/api` 主实例与 `geoPublicSsrApp`（端口 `3010`）全站响应附带 `X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`X-DNS-Prefetch-Control: off`；主实例默认 `X-Frame-Options: DENY`（显式豁免 `/api/v1/wecom-sidebar/*` 与 `/api/v1/public/wecom-media/*`），`geoPublicSsrApp` 独立注册 `X-Frame-Options: SAMEORIGIN`，Nginx 同步对 `/wecom-sidebar` 与 `/p/wecom-media/` 豁免防白屏；基于 Redis 的固定窗口限流器结合 `trustProxy` 覆盖短信、登录、公开 GEO、企微公开素材代理、支付回调与 Webhook 真实路径，超限返回标准 `429`（`AppError.rateLimited` + `Retry-After`）且不打穿 PG。 |
| **AC-03** | 多租户越权渗透测试 | 固化真机 PG 16 + Redis 7 自动化渗透测试套件，覆盖跨租户 IDOR（核心 10+ 高危域：订单/积分/线索/素材/知识库/法务/企微/会话/审批/连接器）、跨门店与三角色越权（`store_operator` / `store_manager` vs `owner`）、SSE 断线续流越权、WSS 桌面端设备越权、Webhook 伪造签名拦截、COS/企微匿名素材代理租户隔离及 PG `FORCE RLS` 直查防护；**0 跨租户泄漏、0 提权、0 脏数据残留**；若测试暴露真实越权缺陷则在本 Feature 内就地修复并回归通过。 |
| **AC-04** | 并发压测与防穿仓 | 固化真机 PG 16 + Redis 7 并发压测脚本（单租户 20–50 并发、全站 50–100 并发），覆盖：① 积分 `Hold → Commit/Release` + `-50` 应急透支防穿仓；② 支付回调/退款并发幂等防双发积分；③ Agent 租户并发槽与地图/GEO 日配额防超发；④ 桌面端多槽位并发抢占与断连重连；⑤ 全站混合接口并发水位压测。断言 **0 穿仓（`SUM(ledger) == 实际余额` 且不破应急底线）、0 重复履约、0 并发槽/桌面槽超发双分、0 脏数据残留**，并输出 P50/P95/P99 与吞吐基线报告。 |
| **AC-05** | 企业微信运维告警闭环 | 实现轻量级 `WecomOpsAlertClient`（支持 Redis `SET NX EX` 指纹静默去重 + 3s 超时绝不阻塞主链路），接入：`apps/api` `TenantIsolationViolationError` 立即告警（无 Redis 仍告警）与 `onResponse` 5xx 滑窗突增告警（覆盖路由直返 500）；`apps/job-worker` 5 分钟周期健康巡检（PG/Redis、各服务 `/readyz`、BullMQ DLQ 基于 Redis 快照的增量积压、经 `@lingshu/db` `PlatformTx` 统计的超时 `HELD` 异常）。单测与真机 Redis 去重集成测试全绿。 |
| **AC-06** | 单机 Docker Compose 生产编排与回滚演练 | 复用仓库既有 `docker/Dockerfile`（`api` / `agent-worker` / `job-worker` 三 target），交付 `docker/docker-compose.prod.yml`、`docker/Dockerfile.web`、`docker/nginx/default.conf`、`docker/.env.prod.example` 与 `docs/ops/beta-release-runbook.md`；通过 `docker compose -f docker/docker-compose.prod.yml config` 语法校验，并使用本机 hosts 映射二级域名完成一次完整「DB 迁移 → 服务启动 → `/readyz` 探活 → 故障注入告警 → 回滚恢复」实操演练记录。 |

---

## 1. 方案概述

### 1.1 设计目标和设计原则

- **零新表、零 Schema 变更**：902 不新建业务表、不新增 SQL 迁移，全部复用现有 PG 16 表、Redis 7 与 3 进程架构。
- **最小必要复杂度（MVP）**：不引入 Prometheus / Grafana / ELK / K8s 等重型运维栈；单机 Docker Compose + Nginx + 企微群机器人 Webhook + 可一键复跑的 Vitest 真机渗透/压测套件即可完整兜底 10–50 家种子商家内测。
- **不破坏既有功能与零脏数据**：安全头显式豁免企微侧边栏 iframe（API 与 Nginx 双层对齐）；限流在 `NODE_ENV=test` 默认透传（除非用例显式开启）避免干扰既有单测；所有渗透与压测脚本在 `finally` 彻底清理 PG 测试租户与 Redis Key。
- **严格零前端 UI 改造**：采用 Nginx 按二级域名 `server_name` 分别托管 `web-merchant`、`web-admin` 与 GEO 托管页（`app.cyjhub.com` / `admin.cyjhub.com` / `p.cyjhub.com`），无需修改任何前端路由 `base` 或组件代码。

### 1.2 整体架构

```mermaid
flowchart TB
  subgraph Client["外部流量（商家 / 管理员 / GEO 访客 / 桌面端 / 企微回调）"]
    U["app.cyjhub.com · admin.cyjhub.com · p.cyjhub.com"]
  end

  subgraph Edge["单机 Docker Compose 入口层（Nginx 80/443，覆写 X-Forwarded-For=$remote_addr）"]
    NGX_APP["app.cyjhub.com<br/>web-merchant 静态（豁免 /wecom-sidebar · /p/wecom-media/）<br/>反代 /api/ · /ws/ · ^~ /WW_verify_ → api:3000"]
    NGX_ADM["admin.cyjhub.com<br/>web-admin 静态<br/>反代 /api/ → api:3000"]
    NGX_GEO["p.cyjhub.com<br/>全路径反代 → api:3010 (GEO SSR)"]
  end

  subgraph Services["无状态业务进程（复用 docker/Dockerfile 三 target）"]
    API["apps/api (:3000 + :3010)<br/>trustProxy + 安全响应头 + Redis 公开入口限流<br/>生产配置 Fail-Fast + onResponse 5xx / RLS 告警"]
    AW["apps/agent-worker (:4102, HOST=0.0.0.0)<br/>生产配置 Fail-Fast + /readyz"]
    JW["apps/job-worker<br/>5min 健康 / Redis DLQ 快照 / PlatformTx HELD 巡检 + 告警"]
  end

  subgraph Infra["本机内网数据与告警（PG/Redis 仅容器内网监听）"]
    PG["PostgreSQL 16 (pgvector + FORCE RLS)"]
    RD["Redis 7 (AOF + 限流/去重/DLQ快照/锁/Lua)"]
    WC["企业微信群机器人 Webhook<br/>(Redis 指纹静默去重)"]
  end

  U --> NGX_APP --> API
  U --> NGX_ADM --> API
  U --> NGX_GEO --> API
  API --> PG
  API --> RD
  API <--> AW
  JW --> PG
  JW --> RD
  JW -.->|"/readyz 探活"| API
  JW -.->|"/readyz 探活"| AW
  API -.->|"RLS 越权 / 5xx 突增"| WC
  JW -.->|"健康异常 / DLQ 增量 / 超时 HELD"| WC
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D1：限流实现方式与代理信任** | 在 `@lingshu/redis` 新增 Lua 固定窗口限流原语 `createRedisRateLimiter`，由 `apps/api/src/plugins/rate-limit.ts` 按真实公开路由前缀挂接；`apps/api` 增加 `API_TRUST_PROXY` 传入 Fastify，Nginx 覆写 `X-Forwarded-For $remote_addr` 防伪造 | 不引入 `@fastify/rate-limit` 新依赖；未来若前置 CDN/SLB 只需将 `API_TRUST_PROXY` 扩展为可信网段列表 | 评审修订后待复核 | §2.3.1 |
| **D2：企微运维告警位置** | 轻量适配器 `WecomOpsAlertClient` 置于 `packages/shared`（零重依赖，原生 `fetch` + 可注入 Redis 去重器），`api` 与 `job-worker` 共用 | 备选为各自实现一份 Webhook 发送；放 `shared` 保证告警格式、脱敏与去重口径单一事实来源 | 评审修订后待复核 | §2.3.2 |
| **D3：渗透与压测载体** | 全部基于 Vitest 真机集成套件 + 独立可执行压测脚本（`pnpm --filter @lingshu/api test:security` & `scripts/load-test-beta.mjs`） | 不引入 k6/JMeter 外部二进制，开发者本机与 CI 开箱即跑，且可直接调用真实服务与 PG/Redis 做精确账本与桌面槽位核账 | 评审修订后待复核 | §2.3.3–2.3.4 |
| **D4：单机生产容器与域名拓扑** | `docker/docker-compose.prod.yml` 复用既有 `docker/Dockerfile`（`api` / `agent-worker` / `job-worker`）+ 新增 `Dockerfile.web`；Nginx 按二级域名 `app.cyjhub.com` / `admin.cyjhub.com` / `p.cyjhub.com` 分站点托管；PG/Redis 仅容器内网监听 | 已由用户确认二级域名托管方案，彻底避免 `web-admin` 子路径改造与 GEO SSR `/p/` 前缀冲突 | **已确认** | §2.3.5 |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构与 Redis Key 设计

本次 **0 新建数据库表**。仅在 `packages/shared` 新增 4 组平台级 Redis Key 模板（遵循 `ls:platform:*` 命名规范，不混入租户业务空间，确保所有进程严格无状态）：

| Redis Key | 类型 | TTL | 用途 |
|---|---|---|---|
| `ls:platform:ratelimit:{scope}:{subject}:{bucket}` | `STRING` (INCR) | `windowSeconds` | 公开入口按真实客户端 IP / 路由桶限流计数 |
| `ls:platform:ops:alert:dedup:{fingerprint}` | `STRING` (SET NX) | `300`–`600s` | 企业微信运维告警静默去重，防同一故障刷屏 |
| `ls:platform:ops:5xx:{minuteBucket}` | `STRING` (INCR) | `180s` | `apps/api` `onResponse` 1 分钟 5xx 错误滑窗计数，超过阈值触发企微告警 |
| `ls:platform:ops:dlq:snapshot` | `HASH` | `86400s`（每次巡检刷新） | `ops-health-watchdog` 存储各 BullMQ 队列上次巡检 `failed` 计数基线，计算增量积压，消除进程内状态 |

#### 2.1.2 核心接口与脚本入口

| 能力 | 路径 / 导出符号 | 说明 |
|---|---|---|
| 通用限流错误码 | `packages/shared/src/errors.ts` → `'RATE_LIMITED'` & `AppError.rateLimited(...)` | HTTP `429`，与 `ApiResult.fail(err: AppError, traceId)` SSOT 严格对齐 |
| Redis 限流原语 | `packages/redis/src/rate-limit.ts` → `createRedisRateLimiter` | 原子 Lua `INCR + PEXPIRE`（首次设置 TTL，异常无 TTL 兜底补设），返回 `{ allowed, current, limit, remaining, retryAfterSeconds }` |
| 企微运维告警 | `packages/shared/src/ops/wecom-ops-alert.ts` → `createWecomOpsAlertClient` | 支持 `CRITICAL`/`WARN`/`INFO` 三级 Markdown 推送、自动脱敏、可选 Redis 去重、3s 超时 fail-open（永不拖垮主流程） |
| API 安全响应头 | `apps/api/src/plugins/security-headers.ts` → `registerSecurityHeaders` | Fastify `onSend` 注入安全头，支持配置默认 `frameOptions`（主 API 用 `DENY` + 企微豁免，`geoPublicSsrApp` 用 `SAMEORIGIN`） |
| API 公开入口限流 | `apps/api/src/plugins/rate-limit.ts` → `registerPublicRateLimit` | 基于 `req.ip`（受控 `trustProxy`）保护全部真实公开高危路由；超限返回 `ApiResult.fail(AppError.rateLimited(...), req.traceId)`；Redis 异常时 fail-open 并打告警 |
| 平台超时 Hold 统计 | `packages/db/src/repositories/recovery-audit.repository.ts` → `countOverdueCreditHoldsPlatform` | 接受 `PlatformTx`，按 `status = 'HELD'` 与 `expiresAt < cutoff` 只读统计超时未回收冻结数，遵守多租户静态门禁（T1/T2） |
| 巡检守护任务 | `apps/job-worker/src/handlers/ops-health-watchdog.handler.ts` | 每 5 分钟巡检 PG/Redis、`/readyz`、基于 Redis `ls:platform:ops:dlq:snapshot` 的 BullMQ DLQ 增量与超时 `HELD` 异常，异常时推送企微 |
| 渗透测试套件 | `apps/api/src/security/multi-tenant-pentest.pg-redis.integration.test.ts` | 真机 PG 16 + Redis 7 全链路越权渗透验收 |
| 并发防穿仓压测 | `apps/api/src/security/concurrency-load.pg-redis.integration.test.ts` + `scripts/load-test-beta.mjs` | 真机高并发压测（含积分、支付幂等、并发槽/配额、桌面端多槽位抢占与断连重连、全站混合水位）与 P50/P95/P99 报告输出 |

### 2.2 配置变更

| 配置项 | 用途与来源 | 默认值 / 缺失行为 | 生效时机 |
|---|---|---|---|
| `API_TRUST_PROXY` | `apps/api` Fastify `trustProxy` 跳数或受信任代理网段（如 `1` 或 `loopback,172.16.0.0/12`） | `production` 默认 `1`（单机单层 Nginx）；`development`/`test` 默认 `false` | 进程启动 |
| `OPS_ALERT_WECOM_WEBHOOK_URL` | 企业微信运维群机器人 Webhook URL（`api` & `job-worker`） | 可选；未配置时仅输出结构化 `warn` 日志；配置时必须为合法 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send` | 进程启动 |
| `OPS_ALERT_DEDUP_SECONDS` | 同指纹告警静默去重秒数 | 默认 `300`（范围 `30`–`3600`） | 进程启动 |
| `OPS_5XX_ALERT_THRESHOLD` | `api` 每分钟 5xx 触发告警阈值 | 默认 `10`（范围 `1`–`1000`） | 进程启动 |
| `OPS_ALERT_ENV_LABEL` | 告警卡片环境标识（如 `beta-prod`） | 默认 `NODE_ENV` 值 | 进程启动 |
| `RATE_LIMIT_ENABLED` | 是否启用公开入口限流 | `production`/`development` 默认 `true`，`test` 默认 `false`（安全用例可显式 `true`） | 进程启动 |
| `CORS_ALLOWED_ORIGINS`（增强） | 允许的前端来源白名单（逗号分隔，如 `https://app.cyjhub.com,https://admin.cyjhub.com`） | 生产环境**必填**且禁止含 `*` 或 `localhost` | 进程启动 |
| `WECOM_SIDEBAR_STATE_SECRET` / `WECOM_PUBLIC_MEDIA_SECRET`（增强） | 企微侧边栏 OAuth state 与公开素材代理 HMAC 密钥 | 生产环境**必填**且长度 `>= 32` | 进程启动 |
| `AGENT_WORKER_HOST`（Compose 显式注入） | `agent-worker` HTTP 监听网卡地址 | 代码默认 `127.0.0.1`；`docker-compose.prod.yml` 显式注入 `0.0.0.0` 供容器内 `api`/`job-worker` 访问 | 进程启动 |
| `API_INTERNAL_HEALTH_URL` / `AGENT_WORKER_INTERNAL_HEALTH_URL` | `job-worker` 巡检探活目标地址 | 可选（Docker Compose 中注入 `http://api:3000/readyz` 与 `http://agent-worker:4102/readyz`） | 进程启动 |

### 2.3 分模块详细设计

#### 2.3.1 生产配置强校验、代理信任、安全响应头与公开入口限流（AC-01 / AC-02）

1. **三进程 `env.ts` 补齐 Fail-Fast 与 `trustProxy`**：
   - `apps/api/src/config/env.ts`：
     - 生产环境新增 `CORS_ALLOWED_ORIGINS` 非空且不含 `*` / `localhost` / 非法源校验；
     - `WECOM_SIDEBAR_STATE_SECRET` & `WECOM_PUBLIC_MEDIA_SECRET` ≥32 位校验；
     - `OPS_ALERT_WECOM_WEBHOOK_URL` 合法企微 Webhook 域名白名单校验（防 SSRF）；
     - 新增 `API_TRUST_PROXY`（支持 `false` / 正整数跳数 / 逗号分隔 CIDR；生产单机 Nginx 默认 `1`），在 `apps/api/src/app.ts` 构造主 Fastify 实例及 `geoPublicSsrApp` 时显式传入 `Fastify({ loggerInstance, trustProxy })`。
   - `apps/job-worker/src/config/env.ts`：补齐 `MODEL_CREDENTIAL_SECRET` 长度 ≥32 校验，新增 `OPS_ALERT_WECOM_WEBHOOK_URL` 与内部探活 URL 校验。
   - `apps/agent-worker/src/config/env.ts`：核对已有生产密钥校验，确保 `NODE_ENV=production` 下 `SMS_PROVIDER !== 'dev'`（若启用通知）。
2. **安全响应头插件（`apps/api/src/plugins/security-headers.ts`）**：
   - 全响应默认写入：`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`X-DNS-Prefetch-Control: off`、`Permissions-Policy: camera=(), microphone=(), geolocation=()`；
   - `X-Frame-Options` 分层控制（与真实路由 100% 对齐）：
     - **主 API 实例（`:3000`）**：默认 `DENY`，显式豁免 `/api/v1/wecom-sidebar/*`（企微侧边栏 API）与 `/api/v1/public/wecom-media/*`（公开素材代理）；
     - **`geoPublicSsrApp`（独立 Fastify 实例，`:3010`）**：在 `apps/api/src/app.ts` 中独立调用 `registerSecurityHeaders(geoModule.publicSsrApp, { defaultFrameOptions: 'SAMEORIGIN' })`，覆盖 `/directory` 与 `/:tenantSlug`；
     - **Nginx 静态前端层（`app.cyjhub.com`）**：默认下发 `X-Frame-Options: DENY`，但对企微侧边栏前端入口 `location ^~ /wecom-sidebar` 与素材预览页 `location ^~ /p/wecom-media/` 显式豁免，防止企微客户端内嵌侧边栏白屏。
   - `Strict-Transport-Security`：仅在 `NODE_ENV === 'production'` 且 `x-forwarded-proto === 'https'` 时下发 `max-age=31536000; includeSubDomains`。
3. **Redis 公开入口限流插件（`apps/api/src/plugins/rate-limit.ts`）**：
   - 严格按真实代码路由前缀匹配 4 档策略（按 `req.ip` 经受控 `trustProxy` 提取真实客户端 IP）：
     | 档位 | 真实路由前缀（核验自 `apps/api/src`） | 阈值 | 说明 |
     |---|---|---|---|
     | **短信验证码** | `/api/v1/merchant/auth/sms/send` | `10 req / 60s / IP` | 防短信轰炸 |
     | **登录认证** | `/api/v1/merchant/auth/login/`、`/api/v1/admin/auth/login` | `30 req / 60s / IP` | 防密码/验证码爆破 |
     | **公开 GEO 与企微素材代理** | `/api/v1/public/geo/`、`/api/v1/public/wecom-media/` | `60 req / 60s / IP` | 防匿名留资刷单与 COS 流量盗刷 |
     | **支付回调与外部 Webhook** | `/api/v1/public/payments/`、`/api/v1/webhooks/`（含企微回调 `/api/v1/webhooks/wecom/callback/:corpId` 与 Agent Hands Webhook） | `300 req / 60s / IP` | 宽松容忍正常回调洪峰，防恶意洪泛打穿 PG |
   - 超限时统一返回标准 `429` JSON（`ApiResult.fail(AppError.rateLimited('请求过于频繁，请稍后再试', { retryAfterSeconds }), req.traceId)` + `Retry-After` 响应头）；Redis 瞬断或未注入时 fail-open 放行并记录 `warn` 日志，绝不阻塞主业务。

#### 2.3.2 企业微信运维告警底座与健康巡检（AC-05）

1. **`WecomOpsAlertClient`（`packages/shared/src/ops/wecom-ops-alert.ts`）**：
   - 发送企微群机器人 `markdown` 消息，固定格式：`[畅营家运维告警][CRITICAL/WARN] 环境 · 标题 · 模块 · 详情（脱敏） · 排查建议 · 时间`；
   - 内置正则脱敏（抹去 `Authorization`、`token=`、`secret`、11 位手机号中间 4 位），严格遵守日志与通知脱敏铁律；
   - 依赖注入可选 `dedupStore`（`tryAcquire(fingerprint, ttlSeconds): Promise<boolean>`）；当 `dedupStore` 缺失或异常时降级放行（避免无 Redis 导致 `CRITICAL` 告警丢失），调用 `fetch(..., { signal: AbortSignal.timeout(3000) })`，网络失败静默降级打 `warn` 日志，永不抛出未捕获异常。
2. **两大告警接入点**：
   - **`apps/api/src/plugins/error-handler.ts`**（扩展 `RegisterErrorAndTraceHooksOptions` 增加可选 `opsAlertClient` 与 `ops5xxCounter`）：
     - `setErrorHandler` 捕获 `TenantIsolationViolationError`（运行时 SQL 租户越权熔断守卫）时，**无论 Redis 是否可用均立即触发 `CRITICAL` 告警**（有 Redis 时去重 60s）；
     - 5xx 滑窗计数统一放在 **`onResponse` 钩子**按 `reply.statusCode >= 500` 统计（覆盖如 `public-payment.routes.ts` 等路由内 `try/catch` 直返 `reply.status(500).send(...)` 不经 `setErrorHandler` 的场景）；有 Redis 时对 `ls:platform:ops:5xx:{minute}` 执行 `INCR + EXPIRE 180`，达到 `OPS_5XX_ALERT_THRESHOLD` 触发 `WARN` 告警（去重 300s）；无 Redis（如轻量单测）时静默跳过滑窗计数。
   - **`apps/job-worker` 5 分钟周期守护任务（`ops-health-watchdog`）**：
     - 检查 PG `SELECT 1`、Redis `PING`；
     - 探活 `API_INTERNAL_HEALTH_URL` 与 `AGENT_WORKER_INTERNAL_HEALTH_URL`（3s 超时）；
     - 汇总 BullMQ 各队列当前 `failed` 计数，与 Redis `HASH` `ls:platform:ops:dlq:snapshot` 中的上次基线对比，若任一队列增量 `>= 5` 条则触发 `WARN` 告警，并更新 Redis 快照（刷新 TTL `86400s`），进程内零状态；
     - 调用 `withPlatformAdminTransaction(db, (tx) => recoveryAuditRepository.countOverdueCreditHoldsPlatform(tx, tenMinAgo))` 统计超时未回收的积分冻结（严格匹配真实枚举 `status = 'HELD'` 且 `expires_at < NOW() - INTERVAL '10 minutes'`），若 `> 0` 触发 `CRITICAL` 告警；复用 `@lingshu/db` `PlatformTx` 仓储，既不与现有 `recovery-scan.job.ts` 口径漂移，又严格遵守多租户静态门禁（T1/T2）。

#### 2.3.3 全站多租户越权渗透测试套件（AC-03）

新建真机集成套件 `apps/api/src/security/multi-tenant-pentest.pg-redis.integration.test.ts`，在真实 PG 16 + Redis 7 上构造 **Tenant A（多门店：Store A1 / A2，含 `owner` / `store_manager(A1)` / `store_operator(A1)` 三角色）** 与 **Tenant B（独立租户）**，执行以下 6 组渗透攻击断言：

1. **跨租户 IDOR 矩阵**：Tenant B 持合法会话尝试读/改/删 Tenant A 的资产（`orders`、`credit`、`leads`、`assets`、`kb`、`legal`、`wecom`、`sessions`、`approvals`、`connectors`），全部必须返回 `403`/`404` 且 Tenant A 数据原封不动；
2. **跨门店与三角色提权**：
   - `store_operator`（仅归属 Store A1）尝试读取/修改 Store A2 线索与素材、调用 `owner` 独占接口（成员管理、计费下单、企微配置、法务辞退赔偿、驾驶舱利润字段），全部拦截或服务端物理脱敏；
   - `store_manager`（仅归属 Store A1）尝试越权操作 Store A2 业务数据，全部拦截；
3. **SSE 与 WSS 通道隔离**：Tenant B 持 Tenant A 的 `sessionId` 请求 SSE 流 / 历史回放返回 `403`/`404`；未绑定或跨租户设备凭据尝试接入桌面端 WSS/指令接口被拒绝；
4. **Webhook 与公开接口防伪造**：错误签名的微信支付回调（`/api/v1/public/payments/wechat/notify`）、企微回调（`/api/v1/webhooks/wecom/callback/:corpId`）、篡改 HMAC 的企微公开素材代理 URL（`/api/v1/public/wecom-media/*`）全部返回 `401`/`403`；
5. **PG `FORCE RLS` 与运行时 SQL 守卫双防线实测**：使用受限应用角色（`TEST_RLS_DATABASE_URL`）在不设置或误设 `app.current_tenant_id` 时，查询核心租户表返回 0 行；裸调缺少 `tenant_id` 条件的查询被 `TenantIsolationViolationError` 拦截并触发告警回调；
6. **公开入口限流、`trustProxy` 与安全响应头验证**：显式开启限流后，连续突发请求超过阈值准确返回 `429`（`code: 'RATE_LIMITED'` + `Retry-After`）；验证不同 `X-Forwarded-For`（受控 1 跳）独立计数且伪造多跳头不绕过；核验主 API `X-Frame-Options: DENY`、`/api/v1/wecom-sidebar/*` 豁免及 `geoPublicSsrApp` `X-Frame-Options: SAMEORIGIN`。

> **发现即修原则**：若渗透测试中发现任何路由或仓储存在真实越权/脱敏/校验漏洞，直接在本次 902 中修复对应源码并保留回归用例。

#### 2.3.4 并发压测与防穿仓验证（AC-04）

新建真机并发压测集成套件 `apps/api/src/security/concurrency-load.pg-redis.integration.test.ts` 与可独立运行输出压测报告的脚本 `scripts/load-test-beta.mjs`，严格在目标水位（单租户 20–50 并发、全站 50–100 并发）下验证 5 大高危并发场景：

1. **积分双账本防穿仓（单租户 50 并发）**：
   - 初始余额 `100` 积分（及付费档含 `-50` 应急透支底线场景），50 个并发协程同时发起每次 `10` 积分的 `Hold → Commit`（混合部分 `Release`）；
   - 强断言：成功 `Commit` 总积分严格 `<= 100`（应急透支模式下最终余额严格 `>= -50`）；PG `credit_buckets` 余额之和 === `credit_ledger` 复式流水净额 === Redis 可用余额缓存；0 穿仓、0 死锁。
2. **订单支付回调并发幂等（同单 30 并发）**：
   - 30 个并发协程携带同一 `orderId` + `transactionId` 触发履约/发放积分；
   - 强断言：订单仅履约 1 次，积分桶仅入账 1 次，无重复 `credit_ledger` 记录。
3. **Agent 租户并发槽与地图/GEO 配额竞争（单租户 30 并发 + 全站 60 并发）**：
   - 租户 `maxConcurrency = 3` 下 30 个并发抢占 Agent 执行槽，强断言任一时刻活跃槽数 `<= 3`，释放后归 0；
   - 地图/GEO 日配额剩余 `5` 次时 25 个并发同时预占，强断言仅 5 个成功、20 个被拦截。
4. **桌面端多槽位并发抢占与断连重连（单槽位 20 并发 + 多槽位混跑）**：
   - 构造在线桌面设备与 2 个 `READY` 浏览器槽位（Slot 1 / Slot 2），通过 `createPgDesktopHandsGatewayStore(db).prepareDispatchInTx` 发起 **20 并发抢占同一 `Slot 1`**，同时并发派发 `Slot 2`；
   - 强断言：`Slot 1` 严格仅 1 个请求返回 `ok: true` 成功占槽，其余 19 个返回 `DESKTOP_SLOT_BUSY`，`desktop_executions` 中该槽位活跃占槽记录数 `=== 1`（零双分）；`Slot 2` 不受 `Slot 1` 锁争用影响独立占槽成功；
   - 模拟桌面设备断连/执行失败或取消释放槽位后，重连恢复设备与槽位状态，再次发起派发断言可重新占槽成功且无残留死锁记录。
5. **全站混合接口并发水位压测（全站 60–100 并发，持续多批次）**：
   - 通过 `scripts/load-test-beta.mjs` 对本地运行的服务执行混合只读/写请求，统计并输出 `Total / Success / 429 / 5xx / P50 / P95 / P99 / RPS`，验证 `5xx === 0` 且结束时彻底清理测试数据。

#### 2.3.5 单机 Docker Compose 生产编排与内测发版/回滚手册（AC-06）

1. **复用既有后端镜像 + 新增前端 Nginx 镜像**：
   - **后端三服务直接复用仓库现有 `docker/Dockerfile`**（已内置 `api` / `agent-worker` / `job-worker` 三个多阶段 `target`、`ffmpeg` 及健康检查），不重复编写后端 Dockerfile；
   - 新增 **`docker/Dockerfile.web` + `docker/nginx/default.conf`**：多阶段构建 `web-merchant`（输出至 `/usr/share/nginx/html/merchant`）与 `web-admin`（输出至 `/usr/share/nginx/html/admin`），由 `nginx:1.27-alpine` 按 3 个二级域名 `server` 块分别托管（零前端 `base` 或路由改造）：
     - **`app.cyjhub.com`（商家端）**：静态托管 `web-merchant`；`location ^~ /WW_verify_` 反代至 `http://api:3000`（企微可信域名校验）；`location /api/` 反代至 `http://api:3000`（关闭缓冲 `proxy_buffering off` 兼容 SSE）；`location /ws/` 反代至 `http://api:3000`（WebSocket Upgrade）；静态页面默认 `X-Frame-Options: DENY`，但 `location ^~ /wecom-sidebar` 与 `location ^~ /p/wecom-media/` 显式豁免 `X-Frame-Options: DENY`；
     - **`admin.cyjhub.com`（管理端）**：静态托管 `web-admin`；`location /api/` 反代至 `http://api:3000`；默认 `X-Frame-Options: DENY`；
     - **`p.cyjhub.com`（GEO 公开托管名片页）**：全路径 `location /` 反代至 `http://api:3010`（直接匹配 `geoPublicSsrApp` 的 `/directory` 与 `/:tenantSlug` 根路径路由）；
     - **所有反代 `location` 强制写死**：`proxy_set_header X-Forwarded-For $remote_addr;`（单机单层 Nginx 覆写防伪造客户端 IP）与 `proxy_set_header X-Forwarded-Proto $scheme;`。
2. **`docker/docker-compose.prod.yml` + `docker/.env.prod.example`**：
   - 编排 6 个容器：`postgres`（`pgvector/pgvector:pg16`）、`redis`（`redis:7-alpine --appendonly yes --requirepass`）、`api`（target `api`）、`agent-worker`（target `agent-worker`，**显式注入 `AGENT_WORKER_HOST=0.0.0.0`**）、`job-worker`（target `job-worker`）、`web`（`Dockerfile.web`）；
   - `postgres` 与 `redis` **仅监听内部 Docker 网络**，不向宿主机公网暴露端口；
   - 全容器配置 `restart: unless-stopped`、`healthcheck`、`mem_limit`、`logging: json-file`（`max-size: 20m, max-file: 5`）；
   - `api` / `agent-worker` / `job-worker` 支持通过镜像标签 `${APP_VERSION:-latest}` 一键升级与回滚。
3. **`docs/ops/beta-release-runbook.md`**：
   - 首批种子商家内测发版前 Checklist（二级域名 DNS/HTTPS 证书、企业微信告警群验活、生产 `.env` 校验、DB 备份、`pnpm db:migrate`、`admin:seed` & `official:seed`、冒烟测试）；
   - **本机演练域名口径**：通过 `/etc/hosts` 将 `127.0.0.1` 映射到 `app.cyjhub.com` / `admin.cyjhub.com` / `p.cyjhub.com`（或本机演练域名 `beta-app.cyjhub.com` 等）并填入 `CORS_ALLOWED_ORIGINS`，既完整验证二级域名路由，又不触发 `AC-01` 禁止 `localhost` 的 Fail-Fast；
   - DB 迁移「只增不删」约束与应用镜像一键回滚步骤；
   - 紧急故障处置手册（租户熔断、模型路由降级、BullMQ DLQ 重放、桌面端强踢）。

---

### 2.4 供评审的代码设计（for review check）

#### 1) 通用限流错误码（拟修改 `packages/shared/src/errors.ts`）

```ts
// 设计示意（未实现）：在 ErrorCode 联合类型新增 'RATE_LIMITED'，并补充工厂方法
export class AppError extends Error {
  static rateLimited(
    message = '请求过于频繁，请稍后再试',
    detail?: Record<string, unknown>,
  ): AppError {
    return new AppError('RATE_LIMITED', message, 429, detail);
  }
}
```

#### 2) Redis 原子固定窗口限流器（拟新增 `packages/redis/src/rate-limit.ts`）

```ts
// 设计示意（未实现）：单次 Lua 原子递增并在首次计数或异常无 TTL 时补设 PEXPIRE，防僵尸 Key
const FIXED_WINDOW_LUA = `
local current = redis.call('INCR', KEYS[1])
local ttlMs = redis.call('PTTL', KEYS[1])
if current == 1 or ttlMs < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttlMs = tonumber(ARGV[1])
end
return { current, ttlMs }
`;

export interface RateLimitResult {
  readonly allowed: boolean;
  readonly current: number;
  readonly limit: number;
  readonly remaining: number;
  readonly retryAfterSeconds: number;
}

export interface RedisRateLimiter {
  consume(key: string, limit: number, windowSeconds: number): Promise<RateLimitResult>;
}
```

- **审查重点**：① `current == 1 or ttlMs < 0` 双重兜底防僵尸 Key；② 上层 `apps/api/src/plugins/rate-limit.ts` 在 Redis 抛错时必须 fail-open，超限时返回 `ApiResult.fail(AppError.rateLimited('请求过于频繁，请稍后再试', { retryAfterSeconds }), req.traceId)`。

#### 3) 企业微信运维告警客户端与 `error-handler.ts` 接入（拟新增 `packages/shared/src/ops/wecom-ops-alert.ts`、修改 `apps/api/src/plugins/error-handler.ts`）

```ts
// 设计示意（未实现）：error-handler.ts 扩展项（兼容无 Redis 单测与直返 500 路由）
export interface RegisterErrorAndTraceHooksOptions {
  readonly otelTracer?: OtelGenAiTracer;
  readonly opsAlertClient?: OpsAlertClient;
  readonly onServerErrorStatus?: (info: {
    readonly statusCode: number;
    readonly route: string;
    readonly traceId: TraceId;
  }) => Promise<void> | void;
}
// - setErrorHandler：若 err instanceof TenantIsolationViolationError，立即异步调用 opsAlertClient?.notify({ severity: 'CRITICAL', ... })（不依赖 Redis）
// - onResponse：若 reply.statusCode >= 500，调用 onServerErrorStatus 触发 Redis 1 分钟滑窗计数与超阈值 WARN 告警（无 Redis 时不传入或静默跳过）
```

- **审查重点**：① Webhook URL 强校验 `https://qyapi.weixin.qq.com/cgi-bin/webhook/send`，杜绝 SSRF；② 所有 `details` 值统一脱敏后再拼装 Markdown；③ 告警与滑窗统计全链路 `try/catch` fail-open，绝不影响响应状态码或耗时。

#### 4) 平台超时 `HELD` 统计仓储方法（拟修改 `packages/db/src/repositories/recovery-audit.repository.ts`）

```ts
// 设计示意（未实现）：接受 PlatformTx，严格查询 status = 'HELD'，遵守多租户静态门禁 T1/T2
async countOverdueCreditHoldsPlatform(tx: PlatformTx, expiresBefore: Date): Promise<number> {
  const [row] = await tx
    .select({ count: sql<number>`count(*)::int` })
    .from(creditHolds)
    .where(and(eq(creditHolds.status, 'HELD'), lt(creditHolds.expiresAt, expiresBefore)));
  return row?.count ?? 0;
}
```

#### 5) 生产环境配置强校验与 `trustProxy`（拟修改 `apps/api/src/config/env.ts`）

```ts
// 设计示意（未实现）：
// 1. API_TRUST_PROXY：解析 'false'|'0' -> false、纯数字 '1' -> 1、CIDR 列表 -> string[]；production 默认 1，其余默认 false
// 2. NODE_ENV === 'production' 分支：
//    - CORS_ALLOWED_ORIGINS 必填、按逗号拆分逐项校验合法 http(s) origin，严禁 '*' 或 localhost
//    - WECOM_SIDEBAR_STATE_SECRET / WECOM_PUBLIC_MEDIA_SECRET 必填且 length >= 32
//    - OPS_ALERT_WECOM_WEBHOOK_URL 可选；若填写则必须为 https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...
```

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| `X-Frame-Options: DENY` 误杀企微聊天侧边栏 H5 或素材预览页 | 企微侧边栏白屏无法打开 | API 显式豁免 `/api/v1/wecom-sidebar/*` & `/api/v1/public/wecom-media/*`；Nginx 对 `/wecom-sidebar` & `/p/wecom-media/` 同步豁免；GEO 独立实例设 `SAMEORIGIN` | 单元测试 + 渗透套件验证响应头 |
| 单机 Nginx 反代导致全站 IP 折叠或外部伪造 `X-Forwarded-For` | 全站误触发 429 或限流被绕过 | Fastify 启用 `API_TRUST_PROXY=1`，Nginx 强制覆写 `X-Forwarded-For $remote_addr` | 限流单测（模拟代理头与伪造多跳头） |
| 公开入口限流误伤内测期正常商家或 CI 测试 | 登录/拉取素材偶发 429 | 阈值按单 IP 宽松基线配置（短信 10/m、登录 30/m、素材 60/m、Webhook 300/m）；`NODE_ENV=test` 默认关闭 | 限流单测 + 压测验证 |
| 渗透测试与并发压测在本地共享 PG/Redis 遗留脏数据 | 污染开发环境 | 统一生成独立随机租户 ID，全部 `try/finally` 物理清理 PG 租户记录与 Redis Key | 验收后检查 PG/Redis 残留为 0 |
| 生产 `env.ts` 新增必填项影响已有单测 | 已有 `NODE_ENV=production` 单测失败 | 同步核查并更新 `env.test.ts` 测试用例，给出清晰中文错误提示 | `pnpm test` 全量回归 |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| `web-merchant` / `web-admin` / `desktop-agent` | **100% 兼容**；采用二级域名独立托管，零前端构建/路由改造；新增响应头与限流对正常请求透明 | 无 API 协议破坏；超限返回标准 `429` + `ApiResult`（`RATE_LIMITED`）格式 | 无需客户端强制升级 |
| 已有本地开发 `.env` | **100% 兼容**；新增生产强校验与 `API_TRUST_PROXY=1` 仅在 `NODE_ENV=production` 生效 | 开发环境无感知；生产部署需按 `docker/.env.prod.example` 补齐新增密钥项 | 按 Runbook 先核对 `.env.prod` 再启动 Compose |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：Redis 限流原语、通用限流错误码、企微运维告警底座与超时 Hold 仓储方法** | `packages/redis`、`packages/shared`、`packages/db`（D1/D2） | 新增 `packages/redis/src/rate-limit.ts` 及单测；新增 `packages/shared/src/ops/wecom-ops-alert.ts` 及单测；修改 `packages/shared/src/errors.ts`（`RATE_LIMITED`）、`RedisKeys`（含 `ops:dlq:snapshot`）与 `index.ts`；修改 `packages/db/src/repositories/recovery-audit.repository.ts` 新增 `countOverdueCreditHoldsPlatform` | 无 | `packages/redis`、`packages/shared`、`packages/db` 构建、单测、真机 Redis 限流与去重测试通过 |
| **T2：三进程生产配置强校验 + `trustProxy` + 双实例安全响应头 + 真实路由限流 + 告警接入** | `apps/api`、`apps/agent-worker`、`apps/job-worker`（AC-01/02/05） | 修改 `apps/*/src/config/env.ts`、`apps/api/src/plugins/error-handler.ts`（`onResponse` 5xx + RLS 告警）、`apps/api/src/app.ts`（`trustProxy` + `geoPublicSsrApp` 安全头）；新增 `apps/api/src/plugins/security-headers.ts`、`rate-limit.ts`；新增 `apps/job-worker/src/handlers/ops-health-watchdog.handler.ts` 及单测 | T1 | 生产配置 Fail-Fast 单测、`trustProxy` + 安全头/限流单测、5xx/RLS/巡检告警单测全绿 |
| **T3：全站多租户越权渗透测试套件（含发现即修）** | `apps/api`、`packages/db`（AC-03） | 新增 `apps/api/src/security/multi-tenant-pentest.pg-redis.integration.test.ts`（+ 若发现越权漏洞则就地修复对应模块） | T2 | 真机 PG 16 + Redis 7 渗透测试全绿，0 跨租户泄漏、0 提权、0 脏数据残留 |
| **T4：并发压测与防穿仓验证套件（含桌面端多槽位并发抢占）** | `apps/api`、`packages/billing`、`packages/core-domains`、`scripts/`（AC-04） | 新增 `apps/api/src/security/concurrency-load.pg-redis.integration.test.ts`、`scripts/load-test-beta.mjs` | T2 | 单租户 20–50 并发、全站 50–100 并发压测全绿，0 穿仓/0 重复履约/0 并发槽与桌面槽超发/0 残留，产出压测基线数据 |
| **T5：单机 Docker Compose 生产编排（二级域名 Nginx）与内测发版/回滚 Runbook** | `docker/`、`docs/ops/`（AC-06/D4） | 复用既有 `docker/Dockerfile`；新增 `docker/docker-compose.prod.yml`（`agent-worker` 注入 `AGENT_WORKER_HOST=0.0.0.0`）、`docker/Dockerfile.web`、`docker/nginx/default.conf`（`app`/`admin`/`p` 三域名 + `^~ /WW_verify_` + 覆写 `X-Forwarded-For`）、`docker/.env.prod.example`、`docs/ops/beta-release-runbook.md` | T2 | `docker compose -f docker/docker-compose.prod.yml config` 校验通过，通过 hosts 映射二级域名完成本机迁移/探活/告警/回滚实操演练并记录 |
| **T6：全仓门禁、类型检查与最终回归验证** | 全仓 | 运行 `pnpm check:constraints`、受影响包 `build` / `typecheck` / `test` 及真机 PG+Redis 集成测试 | T1–T5 | 所有门禁与真机集成验收 100% 通过，零残留 |
