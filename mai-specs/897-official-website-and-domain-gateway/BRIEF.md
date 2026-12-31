# 897: 畅营家官网独立前端服务与多域名 Docker Nginx 网关

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | apps/web-site,docker,apps/api,packages/core-domains |

## 一句话描述

将 docs/design/website.html 复刻为独立前端服务 apps/web-site，并重构 Docker Compose 独立容器与 Nginx 四域名路由网关（cyjhub.com / merchant / admin / geo）支持一键部署

## 背景

畅营家商业官网已完成高保真静态设计（docs/design/website.html），需落地为独立前端服务托管于一级域名 cyjhub.com（www 301 重定向），同时将商家端、管理端、GEO 托管页统一规范为 merchant/admin/geo 二级域名并在 Docker Compose 中编排独立容器与 Nginx 网关，实现一键部署与按钮真实路由跳转

## 关键决策

1. **独立容器 + 顶层 Nginx 网关**：`apps/web-site` 作为独立前端工程与独立 Docker 容器（`web-site`）构建部署，顶层 `web`（Nginx）统一监听 `80/443` 按域名分发与反代。
2. **四端规范域名**：一级域名 `cyjhub.com`（`www.cyjhub.com` 301 跳转 `cyjhub.com`，内测 `beta.cyjhub.com`）；商家端 `merchant.cyjhub.com`；管理端 `admin.cyjhub.com`；GEO 公开托管名片页 `geo.cyjhub.com`。
3. **真实路径与环境变量注入**：官网通过 `VITE_MERCHANT_APP_ORIGIN`（默认 `https://merchant.cyjhub.com`）拼接 `/login`、`/register`、`/geo`、`/settings/desktop` 四类真实商家端路由，不修改商家端注册/登录逻辑。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求文档（PRD）](spec/PRD.md)（有效需求与 AC 唯一维护源）
- [技术方案](design/TECH_DESIGN.md)
- [架构评审记录](review/design_review.md)
- [验收测试计划](test/TEST_PLAN.md)
- [代码评审与验收记录](review/code_review.md)
