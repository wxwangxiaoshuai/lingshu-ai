# 畅营家（cyjhub.com）首批种子商家内测发版与回滚 Runbook

> 适用范围：单台宿主机 Docker Compose 完整栈（PostgreSQL 16/pgvector + Redis 7 + `api` + `agent-worker` + `job-worker` + Nginx 二级域名分发）
> 对应 Feature：`902-beta-security-and-load-hardening`

---

## 1. 发版前强制 Checklist

- [ ] **四端域名解析与证书**：确认一级域名 `cyjhub.com`（`www.cyjhub.com` 自动 301 重定向至 `cyjhub.com`）及三级二级域名 `merchant.cyjhub.com`、`admin.cyjhub.com`、`geo.cyjhub.com` 已解析至目标主机（本机演练可通过 `/etc/hosts` 映射 `127.0.0.1` 至 `beta.cyjhub.com`、`beta-merchant.cyjhub.com`、`beta-admin.cyjhub.com`、`beta-geo.cyjhub.com` 并写入 `CORS_ALLOWED_ORIGINS`，避免触发 `AC-01` 禁止 `localhost` 拦截）。容器内置 Nginx 监听 `80`，`443` 端口映射为预留（生产推荐前置云 LB/CDN 终结 TLS 回源 80，或挂载证书与 `ssl.conf` 启用 443）。
- [ ] **生产 `.env.prod` 强校验**：基于 [`docker/.env.prod.example`](../../docker/.env.prod.example) 生成 `docker/.env.prod`，确保 `COOKIE_SECRET`、`MODEL_CREDENTIAL_SECRET`、`AGENT_INTERNAL_TOKEN`、`WECOM_SIDEBAR_STATE_SECRET`、`WECOM_PUBLIC_MEDIA_SECRET` 均使用 `openssl rand -hex 32` 生成且非默认值。
- [ ] **企业微信运维告警群验活**：填入 `OPS_ALERT_WECOM_WEBHOOK_URL=https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=...`，确认运维群可收到测试消息。
- [ ] **发版前门禁全绿**：
  ```bash
  pnpm check:constraints
  TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai \
  TEST_RLS_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai \
  TEST_REDIS_URL=redis://localhost:6379/0 \
  pnpm --filter @lingshu/api test:security
  ```
- [ ] **数据库热备份**：每次发版前对 PG 执行逻辑备份：
  ```bash
  docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod \
    exec -T postgres pg_dump -U lingshu_app -Fc lingshu_ai \
    > "backups/lingshu_ai_$(date +%Y%m%d_%H%M%S).dump"
  ```

---

## 2. 标准发布步骤

1. **校验 Compose 配置语法**：
   ```bash
   docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod config >/dev/null && echo "COMPOSE_CONFIG_OK"
   ```
2. **构建并打版本标签**（设置 `.env.prod` 中 `APP_VERSION=beta-1.0.x`）：
   ```bash
   docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod build
   ```
3. **仅启动基础设施并执行「只增不删」数据库迁移**：
   ```bash
   docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod up -d postgres redis
   # 通过临时容器或宿主机内网执行迁移（确保所有 SQL 迁移只增不删，兼容旧版本回滚）
   docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod run --rm --no-deps api \
     node packages/db/dist/migrate.js
   ```
4. **首次初始化种子数据（仅首发布执行，幂等）**：
   - 管理员初始化：`pnpm --filter @lingshu/api admin:seed`
   - 套餐与定价目录：`pnpm --filter @lingshu/api seed:catalog`
   - 官方内置知识库与 Preset：`pnpm --filter @lingshu/api official:seed`
5. **拉起全部业务服务与 Nginx 入口**：
   ```bash
   docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod up -d
   ```
6. **全栈 `/readyz` 探活与冒烟检查**：
   ```bash
   docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod exec -T api \
     node -e "fetch('http://127.0.0.1:3000/readyz').then(async r => console.log('api:', r.status, await r.text()))"
   docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod exec -T agent-worker \
     node -e "fetch('http://127.0.0.1:4102/readyz').then(async r => console.log('agent-worker:', r.status, await r.text()))"
   docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod exec -T job-worker \
     node -e "fetch('http://127.0.0.1:3100/readyz').then(async r => console.log('job-worker:', r.status, await r.text()))"
   curl -fsSI -H "Host: www.cyjhub.com" -H "X-Forwarded-Proto: https" http://127.0.0.1/ | head -n 10
   curl -fsSI -H "Host: cyjhub.com" http://127.0.0.1/ | head -n 10
   curl -fsSI -H "Host: merchant.cyjhub.com" http://127.0.0.1/ | head -n 10
   curl -fsSI -H "Host: geo.cyjhub.com" http://127.0.0.1/robots.txt | head -n 10
   ```
7. **上线后轻量并发冒烟**：
   ```bash
   node scripts/load-test-beta.mjs --base-url http://127.0.0.1:3000 --concurrency 50 --requests 200
   ```

---

## 3. 一键回滚手册（RTO ≤ 2 分钟）

> **前提约定**：所有数据库迁移遵循「只增不删（Expand-Only）」原则，禁止在单次发版中 DROP 旧版本仍在读取的列或表，确保旧镜像可直接回滚连接当前库。

1. 将 `docker/.env.prod` 中的 `APP_VERSION` 改回上一稳定版本（例如 `beta-1.0.0`）。
2. 无构建极速切换业务容器（不动 `postgres` 与 `redis` 数据卷）：
   ```bash
   docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod \
     up -d --no-build api agent-worker job-worker web-site web
   ```
3. 复核 `api` / `agent-worker` / `job-worker` 的 `/readyz` 返回 `200`，确认企微告警群无新增 5xx 告警。
4. 仅当发生不可逆脏写且已停服时，才使用发版前备份执行 `pg_restore` 恢复。

---

## 4. 紧急故障处置手册

| 告警类型 | 告警级别 | 立即处置动作 |
|---|---|---|
| **多租户 SQL 隔离熔断触发** (`api:rls_violation:*`) | `CRITICAL` | 立即按 `traceId` 检索 `docker compose logs api`，定位缺失 `tenantWhere` 的仓储调用；若为新发版引入，立即按 §3 执行回滚。 |
| **API 1 分钟 5xx 突增** (`api:5xx_spike`) | `WARN` | 检查 `docker compose logs --tail=200 api`，核查 PG 连接池、Redis 内存及外部上游（模型/支付/企微）超时情况；必要时在管理端切模型降级路由。 |
| **服务 `/readyz` 探活异常** (`watchdog:*_readyz_failed`) | `CRITICAL` | 执行 `docker compose ps` 查看容器重启/OOM 状态；检查 `agent-worker` 是否注入 `AGENT_WORKER_HOST=0.0.0.0`。 |
| **BullMQ DLQ 增量积压** (`watchdog:dlq_spike:*`) | `WARN` | 登录 `https://admin.cyjhub.com` 任务中心查看死信堆栈，修复根因后使用 DLQ 批量安全重放。 |
| **存在超期未回收 HELD 积分冻结** (`watchdog:overdue_credit_holds`) | `CRITICAL` | 在管理端任务中心手动触发 `credit.hold-expiry` 与 `recovery.reconcile-scan`，核查 `job-worker` 调度是否被暂停。 |
| **单租户恶意刷量 / 桌面端失控** | 人工处置 | 管理端租户治理执行租户冻结或单租户 Agent 熔断；桌面端设备页执行强制解绑/暂停接单。 |

---

## 5. 本机演练与压测基线记录（2026-12-30）

- **全栈 Docker Compose 实战演练（完整闭环）**：
  - **镜像构建与拓扑**：`docker compose -f docker/docker-compose.prod.yml --env-file ... build` 成功产出 `lingshu/{api,agent-worker,job-worker,web}:beta-drill-1.0.0` 4 镜像；`postgres` 与 `redis` 仅内网监听、零宿主机端口暴露，仅 `web` 映射宿主机 HTTP/HTTPS 端口。
  - **数据库迁移与全栈探活**：通过 `run --rm --no-deps api node packages/db/dist/migrate.js` 在全新空库执行全部 SQL 迁移通过；6 容器全部进入 `healthy`，三后端 `/readyz` 均返回 `200`（`api`、`agent-worker`、`job-worker`）。
  - **三二级域名与安全响应头校验**（`beta-app.cyjhub.com` / `beta-admin.cyjhub.com` / `beta-p.cyjhub.com`）：
    - `beta-app.cyjhub.com/`、`beta-admin.cyjhub.com/` 均返回 `200` 且携带 `X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`；
    - `beta-app.cyjhub.com/wecom-sidebar` 与 `/p/wecom-media/test` 均返回 `200` 且成功豁免 `X-Frame-Options: DENY`（防企微侧边栏 iframe 白屏）；
    - `beta-p.cyjhub.com/robots.txt` 正确反代至 `api:3010` GEO SSR，返回 `200` 及 `Sitemap: https://beta-p.cyjhub.com/sitemap.xml` 与 `X-Frame-Options: SAMEORIGIN`。
  - **故障注入与告警复核**：停止 `agent-worker` 后在 `job-worker` 内执行 `createOpsHealthWatchdogHandler().runOnce()`，实时探得 `agentWorkerReady: false` 并触发 `CRITICAL` 告警（`fingerprint: "watchdog:agent_worker_readyz_failed"`）；重启 `agent-worker` 后 3 秒内 `/readyz` 恢复 `200`。
  - **版本升级与无构建回滚（实测 RTO = 14s）**：镜像打标升级至 `beta-drill-1.0.1` 全栈 Healthy 后，按 §3 切回 `APP_VERSION=beta-drill-1.0.0` 执行 `up -d --no-build`，**14 秒完成全部 4 业务容器回滚并全部 Healthy**，三后端 `/readyz` 均返回 `200`；演练后已 `down -v` 清理零残留。
  - **演练期间就地修复的 4 项实战隐患**：
    1. `docker/Dockerfile` 补齐 `ENV CI="true"`，并将根级 `pnpm prune --prod` 改为 `pnpm install --prod --frozen-lockfile --ignore-scripts --offline`（修复无 TTY 挂起及 monorepo 子包 `node_modules` 被清空导致启动 `ERR_MODULE_NOT_FOUND`）；
    2. `docker/docker-compose.prod.yml` 为 `redis` 注入 `environment.REDIS_PASSWORD` 并使用 `REDISCLI_AUTH` 探活（修复 `redis` healthcheck 鉴权失败）；
    3. `docker/.env.prod.example` 补齐 `CAPABILITY_CREDENTIAL_KEY_RING`、`LEAD_PII_ENCRYPTION_KEY`、`MAP_PROVIDER_PRIMARY`/`AMAP_WEB_API_KEY` 及 `agent-worker` 3 项短信通知模板变量；
    4. `docker/nginx/default.conf` 将 `/wecom-sidebar` 与 `/p/wecom-media/` 的 SPA 兜底改为 `@spa_no_xfo`（`rewrite ^ /index.html break;`），修复 `try_files ... /index.html` 内部重定向回 `location /` 误加 `X-Frame-Options: DENY` 的隐患。
- **多租户越权渗透测试（真机 PG 16 + Redis 7）**：`multi-tenant-pentest.pg-redis.integration.test.ts` 6/6 全绿；渗透期间捕获并就地修复 `packages/db/src/client.ts` 运行时租户表注册表漏挂 6 个新域表（`lead`/`legal`/`viral`/`map-radar`/`proactive-routine`/`agent-durable`）的 P1 安全盲区。
- **高并发防穿仓压测（真机 PG 16 + Redis 7）**：`concurrency-load.pg-redis.integration.test.ts` 5/5 全绿：
  - 50 并发积分 `Hold/Commit/Release` + `-50` 应急透支底线：0 穿仓、0 死锁，三项恒等式精确相等；
  - 30 并发同 `idempotencyKey` 支付履约：严格 1 次入账；
  - 30 并发 Agent 槽位（上限 3）+ 25 并发日配额（上限 5）：0 超发；
  - 20 并发单桌面槽位抢占 + 多槽混跑 + 断连释放重连：严格 1 成功 + 19 `DESKTOP_SLOT_BUSY`，多槽互不阻塞，断连释放后重连恢复成功；
  - 60 并发混合接口水位（120 请求）：`2xx=120`、`5xx=0`、`P50=64.44ms`、`P95=115.92ms`、`P99=118.65ms`、`RPS=864.6`。
