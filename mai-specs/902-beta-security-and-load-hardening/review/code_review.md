# 902 代码评审报告（复评通过）

> 目标 Feature：[BRIEF.md](../BRIEF.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | 方案评审：[design_review.md](design_review.md) | 初评日期：2026-12-30 | 复评日期：2026-12-30

## 1. 总体结论：**建议合并**

**复评核心依据**：
- **全部 P1 阻断项与本次修复项已关闭**：
  - **CR-01（P1）已关闭**：`.gitignore` 已放行 `!docker/.env.prod.example`（`git status` 可见），且 `docker/.env.prod.example` 已补齐 `agent-worker` 3 项短信通知模板及生产实测暴露的 `CAPABILITY_CREDENTIAL_KEY_RING`、`LEAD_PII_ENCRYPTION_KEY`、`MAP_PROVIDER_PRIMARY`/`AMAP_WEB_API_KEY`。
  - **CR-02（P1）已关闭**：`packages/shared/src/errors.ts` 已补齐 `ASSET_NOT_ACCESSIBLE` / `ASSET_UNAVAILABLE` / `ASSET_COMPLIANCE_BLOCKED`，`apps/api`、`apps/job-worker`、`apps/agent-worker` `tsc --noEmit` 全部返回 0，全部 4 个生产 Docker 镜像成功构建。
  - **CR-03（P1）已关闭**：`docs/ops/beta-release-runbook.md` 迁移命令已修正为 `node packages/db/dist/migrate.js`，并在本机完成了完整 Docker Compose 生产栈演练（4 镜像构建 → 全新库 SQL 迁移 → 6 容器 Healthy → 三后端 `/readyz` 200 → 三二级域名与 XFO 豁免校验 → `agent-worker` 停服故障注入触发 `CRITICAL` 告警 → `APP_VERSION` 升级与 14s 无构建回滚 → `down -v` 零残留清理），演练结果已留档至 `docs/ops/beta-release-runbook.md §5`。演练期间额外捕获并就地修复了 4 项实战隐患（`Dockerfile` `CI=true` + monorepo 生产依赖安装、`redis` healthcheck 环境变量、`default.conf` `@spa_no_xfo` 避免企微侧边栏误加 `X-Frame-Options: DENY`、`.env.prod.example` 缺失密钥）。
  - **CR-04（P2）已关闭**：`packages/shared/src/ops/wecom-ops-alert.ts` 已对敏感 `details` 键名直接掩码 `***`，单测补齐断言 5/5 全绿。
- **全量安全/压测/约束门禁与零残留复验通过**：真机 PG 16 + Redis 7 下 `pnpm --filter @lingshu/api test:security` 11/11 全绿、`pnpm check:constraints` 全部通过，本地共享 PG 核查测试租户残留数为 `0`。
- **遗留项**：仅余 1 项非阻断 P2 建议（CR-05），不影响合并与首批种子商家内测发版。

---

## 2. 范围与证据

### 2.1 比较基线与工作区指纹（复评快照）

- **Git 基线**：`HEAD = e5e6519114033f1c7b866ca86324edaed9db3ebf`（分支 `main`）
- **复评未暂存 Diff 指纹**：`unstaged_diff_sha256=3924af66b19bd49d68c81b2425a3a5d2ea7a992f3a3ab2a0f9aaf8d855728e0a`（含工作区既有未提交的 901/桌面端改动；902 涉及文件均已核对且 `docker/.env.prod.example` 已进入可跟踪状态）
- **初评未暂存 Diff 指纹**：`unstaged_diff_sha256=67c42b8c19dd58aa44185b17d7ca65687e202fd1efc89e6fe6f08187292b4ec3`

### 2.2 验收标准（AC）覆盖核对

| AC | 目标 | 实现位置 | 验证证据 | 状态 |
|---|---|---|---|---|
| **AC-01** | 生产配置强校验与 `trustProxy` | `apps/api/src/config/env.ts`、`apps/job-worker/src/config/env.ts`、`apps/agent-worker/src/config/env.ts`、`apps/api/src/modules/geo/{geo.module.ts,public-ssr.routes.ts}` | `security-hardening.test.ts`（4/4）、`ops-health-watchdog.test.ts`（1/1）、`order-center.http.test.ts`（10/10）全绿；生产容器全栈启动通过 | **已通过** |
| **AC-02** | 安全响应头与公开入口限流 | `packages/shared/src/errors.ts`、`packages/redis/src/rate-limit.ts`、`apps/api/src/plugins/{security-headers.ts,rate-limit.ts}`、`apps/api/src/app.ts`、`docker/nginx/default.conf` | `rate-limit.test.ts`（3/3）、`security-hardening.test.ts`（3/3）、`multi-tenant-pentest` 用例 6 通过；Nginx 容器实测 `/` 带 `X-Frame-Options: DENY`、`/wecom-sidebar` 与 `/p/wecom-media/` 成功豁免、`p.cyjhub.com/robots.txt` 带 `SAMEORIGIN` | **已通过** |
| **AC-03** | 多租户越权渗透测试（含发现即修） | `apps/api/src/security/multi-tenant-pentest.pg-redis.integration.test.ts`、`packages/db/src/client.ts`（补齐 6 域表注册） | `pnpm --filter @lingshu/api test:security` 真机 PG 16 + Redis 7 6/6 全绿；静态门禁 `T1/T2` 通过 | **已通过**（保留 1 项非阻断 P2 建议 CR-05） |
| **AC-04** | 并发压测与防穿仓 | `apps/api/src/security/concurrency-load.pg-redis.integration.test.ts`、`scripts/load-test-beta.mjs` | 真机 PG 16 + Redis 7 5/5 全绿（50 并发积分+`-50` 透支 0 穿仓、30 并发支付幂等 1 次入账、30 并发槽+25 日配额 0 超发、20 并发桌面单槽 1 成功/19 BUSY + 断连重连恢复、60 并发混合 120 req `5xx=0`, `P50=64.44ms`, `P95=115.92ms`, `P99=118.65ms`, `RPS=864.6`） | **已通过** |
| **AC-05** | 企业微信运维告警闭环与巡检 | `packages/shared/src/ops/wecom-ops-alert.ts`、`packages/db/src/repositories/recovery-audit.repository.ts`、`apps/api/src/plugins/error-handler.ts`、`apps/job-worker/src/handlers/ops-health-watchdog.handler.ts` | `wecom-ops-alert.test.ts`（5/5，含 CR-04 敏感键脱敏断言）、`security-hardening.test.ts`、`ops-health-watchdog.test.ts` 全绿；容器演练停服 `agent-worker` 实测触发 `CRITICAL` 告警 `watchdog:agent_worker_readyz_failed` | **已通过** |
| **AC-06** | 单机 Docker Compose 生产编排与回滚演练 | `docker/{Dockerfile,Dockerfile.web,docker-compose.prod.yml,nginx/default.conf,.env.prod.example}`、`docs/ops/beta-release-runbook.md` | 本机完整构建 4 镜像、全新空库 `node packages/db/dist/migrate.js` 迁移通过、6 容器 Healthy（PG/Redis 零宿主机端口暴露）、三后端 `/readyz` 200、三二级域名与 XFO 豁免实测通过、故障注入告警通过、`APP_VERSION` 升级与 **14s** 无构建回滚通过、演练留档 §5 且 `down -v` 零残留 | **已通过** |

### 2.3 复评已执行的命令记录

| 命令 | 退出码 | 观察结果 |
|---|---|---|
| `git status -s docker/.env.prod.example` | `0` | 输出 `?? docker/.env.prod.example`，不再被 `.gitignore` 忽略 |
| `pnpm --filter @lingshu/shared build && pnpm --filter @lingshu/shared exec vitest run src/ops/wecom-ops-alert.test.ts` | `0` | 编译通过，5/5 通过（含 `secret` 明文不泄露与 `- **secret**：***` 断言） |
| `pnpm --filter @lingshu/api exec tsc -p tsconfig.json --noEmit`（及 `job-worker` / `agent-worker`） | `0` | 三后端类型检查全部 0 错误 |
| `docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod.example config` | `0` | 输出 `COMPOSE_CONFIG_OK` |
| `docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod.drill build` | `0` | `api`、`agent-worker`、`job-worker`、`web` 全部构建成功 |
| `... run --rm --no-deps api node packages/db/dist/migrate.js` | `0` | 全新空库执行全部 SQL 迁移成功 |
| `... up -d --wait` + 三后端 `/readyz` + Nginx 三二级域名 `curl --resolve` | `0` | 6 容器全部 Healthy；三 `/readyz` 均 200；`/` 带 `X-Frame-Options: DENY`、`/wecom-sidebar` 与 `/p/wecom-media/test` 成功豁免、`beta-p.cyjhub.com/robots.txt` 返回 200 |
| 停服 `agent-worker` + `job-worker` 执行 `createOpsHealthWatchdogHandler().runOnce()` | `0` | `agentWorkerReady: false` 并触发 `CRITICAL` 告警 `watchdog:agent_worker_readyz_failed`；重启 3s 后 `/readyz` 恢复 200 |
| `APP_VERSION` 升至 `beta-drill-1.0.1` 后无构建回滚至 `beta-drill-1.0.0` + `down -v` | `0` | 回滚耗时 **14s**（≤ 2min 目标），三后端 `/readyz` 200；演练环境已彻底清理 |
| `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=... pnpm --filter @lingshu/api test:security` | `0` | 2 文件 11/11 全绿（`P50=64.44ms`, `P95=115.92ms`, `P99=118.65ms`, `RPS=864.6`, `5xx=0`） |
| `pnpm check:constraints` | `0` | L3 工程约束（SQL 73 / TS 2314 / UI 967）、30/30 治理单测、UI 规范校验全通过 |
| 本地共享 PG 测试租户残留核查 | `0` | `RESIDUAL_TEST_TENANTS: 0` |

---

## 3. 关键发现与复评状态

| 编号 | 级别 | 阻断 | 位置 | 状态 | 复核依据 |
|---|---|---|---|---|---|
| **CR-01** | **P1** | 原阻断 | `.gitignore:15`<br>`docker/.env.prod.example`<br>`apps/agent-worker/src/config/env.ts` | **已关闭** | `.gitignore` 已增 `!docker/.env.prod.example`；模板已补齐 3 项 `ALIYUN_SMS_NOTIFY_TEMPLATE_CODE_*` 及实战启动所需的 `CAPABILITY_CREDENTIAL_KEY_RING`、`LEAD_PII_ENCRYPTION_KEY`、`MAP_PROVIDER_PRIMARY`/`AMAP_WEB_API_KEY`，经 3 服务容器生产模式启动实测验证。 |
| **CR-02** | **P1** | 原阻断 | `packages/shared/src/errors.ts:276-278`<br>`apps/api/src/modules/agent/agent.service.ts:440,448,456` | **已关闭** | `ErrorCode` 已补齐 3 项资产错误码；`api`/`job-worker`/`agent-worker` `tsc --noEmit` 与 Docker 镜像构建全部返回 0。 |
| **CR-03** | **P1** | 原阻断 | `docs/ops/beta-release-runbook.md:45,101-125`<br>`docker/{Dockerfile,docker-compose.prod.yml,nginx/default.conf}` | **已关闭** | Runbook 迁移命令已修正为 `node packages/db/dist/migrate.js`；已完成本机 Docker Compose 全流程实战演练（含就地修复 4 项容器/Nginx 实战隐患）并留档至 Runbook §5。 |
| **CR-04** | **P2** | 否 | `packages/shared/src/ops/wecom-ops-alert.ts:41,87-96`<br>`packages/shared/src/ops/wecom-ops-alert.test.ts:97-98` | **已关闭** | `buildMarkdownContent` 已对命中 `SENSITIVE_DETAIL_KEY_RE` 的详情值直接掩码为 `***`，单测补齐断言 5/5 通过。 |
| **CR-05** | **P2** | 否 | `apps/api/src/security/multi-tenant-pentest.pg-redis.integration.test.ts:392-406,515-541` | **保留（非阻断）** | 建议后续迭代为 5b 项补 `rolbypassrls = false` 角色校验断言，并为 `orders`/`legal` 补 Tenant A 真实落库 IDOR 探针。 |

---

## 4. 待验证事项

无阻断合并的待验证事项（初评所列「AC-06 容器构建与全流程演练」与「本地共享 PG 零测试残留核查」均已完成实测并关闭）。

---

## 5. 其他建议

- **关联历史清理（不阻断 902）**：`@lingshu/shared` 全量单测中 `src/invite-redaction.test.ts:142` 存在与 902 无关的存量失败，以及 `apps/api` `tsconfig.test.json` 存在存量测试类型漂移，建议后续另开技术债清理任务处理。
