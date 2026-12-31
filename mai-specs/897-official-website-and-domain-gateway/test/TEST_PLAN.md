# 测试计划：畅营家官网独立前端服务与多域名 Docker Nginx 网关

> Feature：897-official-website-and-domain-gateway | 有效需求来源：[PRD.md](../spec/PRD.md) | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md)

[返回需求简报](../BRIEF.md)

## 1. 测试范围与策略

- **单元测试（Vitest + jsdom）**：覆盖 `apps/web-site` 原点规范化与 Fail-Fast 校验、HTML 链接完整度（默认与自定义原点）、无硬编码旧域名、核心交互（行业 Tab、任务步骤切换、AI 搜店对比、数字员工切换、发布确认 3 步）。
- **静态构建与工程门禁**：`pnpm --filter @lingshu/web-site build/typecheck/test`、`pnpm --filter @lingshu/api test`（受影响配置与订单单测）、`pnpm check:constraints` 全量门禁、`web-design-guidelines` 离线逐行审计。
- **真实 Docker 容器与四域名路由验收**：使用 `docker compose -f docker/docker-compose.prod.yml` 构建并拉起 `web-site` 与 `web`（或完整配置校验 + 容器实战），验证 301 重定向、四域名路由、安全响应头、缓存头、静态资产与未知 Host 444，验证完成后彻底清理容器与测试镜像/卷。

## 2. 验收测试用例清单

| 用例 ID | 关联 AC | 测试场景 | 预期结果 | 执行方式 |
|---|---|---|---|---|
| TC-01 | AC-01 | 独立构建 `@lingshu/web-site` | `dist/index.html`、`dist/favicon.svg`、CSS/JS/SVG 及 HarmonyOS Sans SC `.woff2` 字体全部打包输出，零外部 CDN URL | CLI 构建 + 产物断言 |
| TC-02 | AC-02 | 默认与自定义 `VITE_MERCHANT_APP_ORIGIN` 注入（含尾斜杠与非法协议反例） | 默认 11 处外链全部指向 `https://merchant.cyjhub.com/{login,register,geo,settings/desktop}`；带尾斜杠自动去重无 `//login`；`javascript:` 等非法协议 Fail-Fast 抛错 | Vitest 单元测试 + 构建实测 |
| TC-03 | AC-01 | 官网核心交互与无障碍烟测 | 行业 Tab 切换更新门店标题、3 阶段步骤切换、AI 搜店补齐前后切换、8 位数字员工切换、发布确认 3 步流转均正常工作 | Vitest + jsdom |
| TC-04 | AC-03 | `docker compose config` 校验与 `web-site` / `web` 容器构建启动 | Compose 配置零报错，`web-site`（`/healthz`）与 `web`（`/nginx-health`）健康检查通过 | Docker CLI |
| TC-05 | AC-03 | `www.cyjhub.com` 301 重定向与 `X-Forwarded-Proto: https` 保持 | `GET /pricing` 返回 `301`，`Location: https://cyjhub.com/pricing`（带 `X-Forwarded-Proto: https`） | HTTP 实测 |
| TC-06 | AC-03 | `cyjhub.com` 与 `beta.cyjhub.com` 官网路由、安全头与缓存头 | 返回 200 HTML，`Cache-Control: no-cache`，带 `X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、`Referrer-Policy`；`/assets/*` 返回 `200` 且带 `immutable` 与全套安全头（无重复头） | HTTP 实测 |
| TC-07 | AC-03 | `merchant.cyjhub.com`、`admin.cyjhub.com`、企微侧边栏 XFO 豁免与未知 Host 444 | `merchant` 返回商家端 SPA，`/wecom-sidebar` 无 `X-Frame-Options: DENY`；`admin` 返回管理端 SPA；未知 Host 断连 | HTTP 实测 |
| TC-08 | AC-04 | 全站域名收口复核 | `git grep -nE '(app\|p\|beta-app\|beta-p)\.cyjhub\.com' -- apps packages docker .agents/rules/AGENTS.md docs/ops/beta-release-runbook.md` 生产配置零残留，受影响单测全绿 | `git grep` + Vitest |
| TC-09 | AC-05 | 全仓工程约束门禁与 `web-design-guidelines` 离线审计 | `pnpm check:constraints` 全绿，离线逐行审计 0 P0/P1 | CLI + 人工审计 |
