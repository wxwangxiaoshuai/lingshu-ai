# Feature 897 架构评审记录

- **评审角色**：独立 `architecture-review` 子 Agent
- **初评结论**：`REQUEST_CHANGES`（2 P0 / 4 P1 / 3 P2）
- **修订后结论**：**全部 2 P0 / 4 P1 / 3 P2 已逐项闭环修订至 [TECH_DESIGN.md](../design/TECH_DESIGN.md)，进入实施阶段**

## 评审发现与闭环追踪

| 编号 | 级别 | 问题摘要 | 修订与闭环措施 | 状态 |
|---|---|---|---|---|
| DR-01 | P0 | `Dockerfile.website` 若只拷贝部分 `package.json` 会导致 `pnpm install --frozen-lockfile` 报错 | 拷贝根配置与全部 workspace `package.json` + `--filter @lingshu/web-site...` 安装，再仅拷贝字体与 `apps/web-site` 执行 `pnpm --filter @lingshu/web-site build`；同步补齐 `Dockerfile` 与 `Dockerfile.web` | 已闭环 |
| DR-02 | P0 | `index.html` 用 `%VITE_MERCHANT_APP_ORIGIN%` 易与 Vite 内置替换冲突绕过校验或产出 `//login` | 占位符改用 `__MERCHANT_APP_ORIGIN__`，在 `configResolved` Fail-Fast 校验并于 `transformIndexHtml` 精确替换 | 已闭环 |
| DR-03 | P1 | 顶层 Nginx 字面量 `proxy_pass http://web-site:80` 在 `web-site` 重建后持续 502 | 改为 `resolver 127.0.0.11 valid=10s ipv6=off; set $website_upstream http://web-site:80; proxy_pass $website_upstream;` | 已闭环 |
| DR-04 | P1 | `website.conf` `add_header` 继承覆盖陷阱会导致安全头丢失 | 在 `= /index.html`、`^~ /assets/`、`/` 各 `location` 显式写全安全头与 `Cache-Control`，并开启 `gzip on` | 已闭环 |
| DR-05 | P1 | `X-Forwarded-Proto` 四端不一致及 443 预留口径需明示 | 四端虚拟主机统一使用 `$redirect_scheme`，注释与运维手册明确 80 监听 + 443 预留 | 已闭环 |
| DR-06 | P1 | `.agents/rules/AGENTS.md` 与 `docs/ops/beta-release-runbook.md`（含回滚命令）存在旧域名或漏 `web-site` | 纳入 T-04 同步更新，收尾全仓 `git grep` 兜底 | 已闭环 |
| DR-07 | P2 | `initMotion()` 顺序不变量、jsdom `getAnimations?.()` 防御、`favicon.svg`、`.env.prod.example` 构建变量与 `server.fs.allow` | 全部写入 §2.1.1 / §2.3.1 / §2.3.2 | 已闭环 |
