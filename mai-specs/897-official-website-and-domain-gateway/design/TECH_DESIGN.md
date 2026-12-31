# 畅营家官网独立前端服务与多域名 Docker Nginx 网关 技术方案

> Feature：897-official-website-and-domain-gateway | 有效需求来源：[PRD.md](../spec/PRD.md) | Profile：standard | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main@89b3169` | 状态：已确认（架构评审 P0/P1 全闭环）

[返回需求简报](../BRIEF.md)

## 需求依据与验收

本方案唯一有效需求与验收标准来源为 [PRD.md](../spec/PRD.md)（FR-01 ~ FR-06、BR-01 ~ BR-05、NFR-01 ~ NFR-04、AC-01 ~ AC-05），无任何需求裁剪或私自扩展。

## 1. 方案概述

### 1.1 设计目标和设计原则

- **零失真像素级复刻**：以 `docs/design/website.html` 为权威真源，在 `apps/web-site` 打造独立纯静态/Vite 前端工程，100% 保留原有视觉、零紫色明亮科技蓝配色、Canvas 星轨与数字员工肖像、全部交互演示、响应式折叠与无障碍语义。
- **独立服务与一键部署**：官网在 Monorepo 中作为独立应用（`@lingshu/web-site`，开发端口 `5175`），在 Docker 中作为独立容器服务（`web-site`，基于 `nginx:1.27-alpine`，内存上限 `128m`）；顶层 `web`（Nginx 网关）统一监听 `80/443`，按域名分发四端流量，执行 `docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod up -d --build` 即可一键全栈部署。
- **四端域名清晰统一**：
  - 官网首页（一级域名）：`cyjhub.com`（`www.cyjhub.com` → 301 重定向至 `cyjhub.com`，内测 `beta.cyjhub.com`）
  - 商家端：`merchant.cyjhub.com`（内测 `beta-merchant.cyjhub.com`）
  - 管理端：`admin.cyjhub.com`（内测 `beta-admin.cyjhub.com`）
  - GEO 公开托管名片页：`geo.cyjhub.com`（内测 `beta-geo.cyjhub.com`）
- **真实路径静态注入**：通过 Vite 自定义插件 `merchantOriginPlugin` 在 `configResolved` 阶段读取并 Fail-Fast 校验 `VITE_MERCHANT_APP_ORIGIN`（默认 `https://merchant.cyjhub.com`，自动去除尾斜杠，仅允许 `http/https`），并在 `transformIndexHtml` 将 `index.html` 中独立的非 Vite 内置占位符 `__MERCHANT_APP_ORIGIN__` 精确替换为目标原点，彻底避免与 Vite 内置 `%VITE_*%` 替换冲突，确保所有 11 处业务入口（`/login`、`/register`、`/geo`、`/settings/desktop`）在 HTML 源码层面即指向真实路由。
- **零外部请求与资产复用**：在 `@lingshu/ui` 的 `package.json` 暴露 `./fonts/harmonyos-sans-sc.css` 导出入口，由 `apps/web-site` 直接引用并由 Vite 打包进自身 `dist/assets/`，既避免在 Git 仓库中重复拷贝数 MB 字体二进制文件，又保证 `web-site` 镜像 100% 自托管零外链。

### 1.2 整体架构

```mermaid
flowchart TB
    Internet["公网流量 (:80 / :443)"] --> GW["web (顶层 Nginx 网关容器)<br/>docker/Dockerfile.web + docker/nginx/default.conf"]

    GW -->|"Host: www.cyjhub.com"| R301["301 -> $scheme://cyjhub.com$request_uri"]
    GW -->|"Host: cyjhub.com / beta.cyjhub.com"| WS["web-site (独立官网容器 :80)<br/>docker/Dockerfile.website + docker/nginx/website.conf"]
    GW -->|"Host: merchant.cyjhub.com / beta-merchant"| WM["静态文件 /merchant + /api /ws /WW_verify_ -> api:3000"]
    GW -->|"Host: admin.cyjhub.com / beta-admin"| WA["静态文件 /admin + /api -> api:3000"]
    GW -->|"Host: geo.cyjhub.com / beta-geo"| API3010["api:3010 (GEO SSR)"]
    GW -->|"未知 Host"| DROP["444 拒绝连接"]
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 确认状态 | 详情 |
|---|---|---|---|---|
| **D-01**：官网独立容器 + 顶层网关 | `web-site` 独立镜像与容器运行在 `lingshu_internal` 内网，顶层 `web` 网关按 Host 反代；官网可独立构建/回滚且不暴露额外宿主机端口 | 备选：把官网静态文件塞进现有 `web` 容器（省 1 个 128m 容器，但不满足独立服务诉求） | 已与用户确认 | §2.3.2 |
| **D-02**：原生 HTML/CSS/ESM 经 Vite 打包（不重写为 React） | `docs/design/website.html` 是零框架、零运行时开销的高保真原生实现（含 Canvas 动画与原生 DOM 交互），经 Vite 打包即可获得资产 Hash、字体内聚、环境变量替换与极速首屏，且零失真 | 备选：用 React + `@lingshu/ui` 重写（会破坏 100% 视觉像素复刻、引入 React 运行时体积并增加大量非必要改造成本） | 已与用户确认 | §2.3.1 |
| **D-03**：`@lingshu/ui` 导出字体 CSS 复用 | 仅在 `packages/ui/package.json` 增加 `./fonts/harmonyos-sans-sc.css` 导出，不在 `apps/web-site` 重复提交 woff2 二进制 | 备选：复制一份 woff2 到 `apps/web-site`（增加 Git 体积与双份维护成本） | 待评审确认 | §2.3.1 |
| **D-04**：全仓域名口径统一收口 | 将 `app.cyjhub.com` → `merchant.cyjhub.com`、`p.cyjhub.com` → `geo.cyjhub.com` 同步收口到 Nginx、`.env.prod.example`、`apps/api`、`packages/core-domains` 及相关单测 | 备选：仅改 Nginx（会导致 API 报错提示、GEO 默认公开链接与部署域名分裂） | 已与用户确认 | §2.3.3 |

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 目录与文件结构（新增 `apps/web-site`）

```text
apps/web-site/
  package.json                 # @lingshu/web-site，dev: vite --port 5175, build, typecheck, test
  tsconfig.json                # 继承 ../../tsconfig.base.json
  vite.config.ts               # 独立端口 5175 + merchantOriginPlugin（解析与校验 VITE_MERCHANT_APP_ORIGIN，替换 __MERCHANT_APP_ORIGIN__）+ server.fs.allow 放行 packages/ui 字体
  index.html                   # 100% 复刻 docs/design/website.html，11 处外链用 __MERCHANT_APP_ORIGIN__，补充 favicon.svg
  public/
    favicon.svg                # 基于 #cyj-mark 品牌图标，避免 /favicon.ico 误回退 HTML
  src/
    main.ts                    # 按精确顺序加载字体 CSS、主题与页面样式、并初始化交互模块
    merchant-links.ts          # 商家端原点规范化与真实路径校验纯函数（供 Vite 插件与单测共用）
    styles/
      theme.css
      home.css
      sections.css
      decision.css
      hero.css
      channels.css
      motion.css
      viewport.css
      horizon.svg              # CSS url("horizon.svg") 同目录引用，Vite 自动哈希打包
      capacity.svg             # CSS url("capacity.svg") 同目录引用
      district.svg             # CSS url("district.svg") 同目录引用
    scripts/
      team-art.js              # ES Module 导出 teamArt（从 docs/design/scenes/team-art.js 迁入）
      examples.js              # ES Module 导出 shopExamples
      home.js                  # 显式引入 teamArt & shopExamples，提供 initHome()
      decision.js              # 提供 initDecision()
      orbit.js                 # 提供 initOrbit()
      channels.js              # 提供 initChannels()
      motion.js                # 提供 initMotion()
    website.test.ts            # Vitest + jsdom 单元测试：验证路径规范化、HTML 链接完整度、无硬编码 app.cyjhub.com、DOM 交互
```

#### 2.1.2 商家端 11 处链接映射表（BR-01）

| 位置 | 展示文案 | 真实目标 Path | 完整默认 URL |
|---|---|---|---|
| 顶栏右侧 | 登录 | `/login` | `https://merchant.cyjhub.com/login` |
| 顶栏右侧 | 免费注册 | `/register` | `https://merchant.cyjhub.com/register` |
| 首屏 Hero 主 CTA | AI 能搜到我的店吗？ | `/geo` | `https://merchant.cyjhub.com/geo` |
| AI 搜店诊断区 CTA | 免费诊断我的店 | `/geo` | `https://merchant.cyjhub.com/geo` |
| 发布确认区外链 | 去工作台下载电脑助手 | `/settings/desktop` | `https://merchant.cyjhub.com/settings/desktop` |
| 套餐卡 1（体验礼包） | 注册后选购 | `/register` | `https://merchant.cyjhub.com/register` |
| 套餐卡 2（轻量获客组） | 注册后选购 | `/register` | `https://merchant.cyjhub.com/register` |
| 套餐卡 3（全能增长小队） | 注册后选购 | `/register` | `https://merchant.cyjhub.com/register` |
| 页尾主 CTA | 免费诊断我的店 | `/geo` | `https://merchant.cyjhub.com/geo` |
| 页尾次 CTA | 注册账号 | `/register` | `https://merchant.cyjhub.com/register` |
| 页脚「工作台」三链 | 商家登录 / 免费注册 / 电脑助手 | `/login` / `/register` / `/settings/desktop` | `https://merchant.cyjhub.com/...` |

### 2.2 配置变更

| 配置项 | 用途与来源 | 默认值/缺失行为 | 生效时机 |
|---|---|---|---|
| `VITE_MERCHANT_APP_ORIGIN` | 官网构建时注入的商家端基础域名（`apps/web-site`、`docker/Dockerfile.website` ARG） | 默认 `https://merchant.cyjhub.com`；自动去除尾部 `/`；非法协议直接构建期 Fail-Fast 抛错 | Vite 构建期 / 开发启动期 |
| `CORS_ALLOWED_ORIGINS` | 后端 CORS 白名单（`docker/.env.prod.example`） | `https://merchant.cyjhub.com,https://admin.cyjhub.com` | 容器启动期 |
| `GEO_PUBLIC_BASE_URL` | GEO 公开托管页域名（`docker/.env.prod.example`、`apps/api`、`packages/core-domains`） | `https://geo.cyjhub.com` | 后端运行期 |
| `WECOM_PUBLIC_MEDIA_BASE_URL` | 企微公开图文素材基础域名（`docker/.env.prod.example`） | `https://merchant.cyjhub.com` | 后端运行期 |

### 2.3 分模块详细设计

#### 2.3.1 官网独立前端服务（`apps/web-site`）

- **CSS 与资产零失真迁移**：将 `docs/design/theme.css` 与 `docs/design/website-assets/*.css` 及被引用的 `horizon.svg`、`capacity.svg`、`district.svg` 一并放入 `apps/web-site/src/styles/`，保持相对路径 `url("horizon.svg")` 等完全不变；在 `src/main.ts` 按与 `docs/design/website.html` 完全一致的层叠顺序导入：
  1. `@lingshu/ui/fonts/harmonyos-sans-sc.css`
  2. `./styles/theme.css`
  3. `./styles/home.css` → `sections.css` → `decision.css` → `hero.css` → `channels.css` → `motion.css` → `viewport.css`
- **脚本模块化与执行顺序**：将原 7 个 `defer` 脚本转为严格顺序调用的 ES Module，并在 `src/main.ts` 导出 `initWebsite()` 按严格顺序调用 `initHome()` → `initDecision()` → `initOrbit()` → `initChannels()` → `initMotion()`（不变量：`initMotion()` 必须在 `initHome()` 与 `initChannels()` 注入 DOM 后最后执行），避免全局作用域污染与测试导入副作用；对 `getAnimations?.()` 与 `document.fonts?.ready` 补齐最小可选链防御，确保 Vitest + jsdom 稳定执行。
- **构建期环境变量安全校验**：`src/merchant-links.ts` 提供 `resolveMerchantAppOrigin(raw?: string): string`，仅允许 `http://` 或 `https://` 协议并剔除尾斜杠；`merchantOriginPlugin` 在 `configResolved` 立即校验并在 `transformIndexHtml` 替换 `__MERCHANT_APP_ORIGIN__`，彻底规避 `%VITE_*%` 与 Vite 内置替换冲突；`vite.config.ts` 配置 `server.fs.allow` 放行仓库根或 `packages/ui` 字体目录，确保本地 `pnpm dev` 不报 403。

#### 2.3.2 独立容器 `web-site` 与顶层 Nginx 网关（`docker/`）

- **独立官网镜像 `docker/Dockerfile.website`**：
  - `builder` 阶段基于 `node:24-slim` + `pnpm@10.5.2`，先拷贝根配置文件与**全部 workspace 成员的 `package.json`**（含新增 `apps/web-site/package.json`，确保 `pnpm install --frozen-lockfile --ignore-scripts --filter @lingshu/web-site...` 校验完整 workspace lockfile 零报错），随后仅拷贝 `packages/ui/src/fonts/harmonyos-sans-sc/`、`packages/ui/package.json` 与 `apps/web-site/`，接受 `ARG VITE_MERCHANT_APP_ORIGIN=https://merchant.cyjhub.com`，执行 **`pnpm --filter @lingshu/web-site build`**（不带 `...`，仅运行 Vite 静态打包，不触发未拷贝的 `@lingshu/shared` / `@lingshu/ui` TypeScript 编译）。
  - `runtime` 阶段基于 `nginx:1.27-alpine`，拷贝 `apps/web-site/dist` 到 `/usr/share/nginx/html`，使用独立 `docker/nginx/website.conf`（监听 80，启用 `gzip on`；提供 `= /healthz` 健康检查；为避免 Nginx `add_header` 继承覆盖陷阱，在 `= /index.html`、`^~ /assets/`、`/` 三个 `location` 各自显式完整下发安全头 `X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`X-Frame-Options: DENY` 及对应 `Cache-Control`）。
- **顶层网关 `docker/nginx/default.conf`**：
  - 顶部统一定义 `map $http_x_forwarded_proto $redirect_scheme` 兼容前置 HTTPS 负载均衡/CDN 终结 TLS 回源 80 的部署模式（443 端口映射为预留，生产由前置 LB/CDN 终结 TLS 或通过挂载证书 + `ssl.conf` 启用），**四端虚拟主机全部统一透传 `proxy_set_header X-Forwarded-Proto $redirect_scheme;`**。
  - `default_server`（80）：`/nginx-health` 返回 `200 ok`，其余未知 Host 返回 `444`。
  - `www.cyjhub.com`（80）：执行 `return 301 $redirect_scheme://cyjhub.com$request_uri;`。
  - `cyjhub.com beta.cyjhub.com`（80）：使用 Docker 内置 DNS 动态解析（`resolver 127.0.0.11 valid=10s ipv6=off; set $website_upstream http://web-site:80; proxy_pass $website_upstream;`），避免单独重建/回滚 `web-site` 容器后网关缓存旧 IP 报 502，且不重复叠加安全响应头。
  - `merchant.cyjhub.com beta-merchant.cyjhub.com`（80）：托管 `/usr/share/nginx/html/merchant`，保留 `/WW_verify_`、`/api/`、`/ws/` 反代及 `/wecom-sidebar`、`/p/wecom-media/` 的 `@spa_no_xfo` XFO 豁免。
  - `admin.cyjhub.com beta-admin.cyjhub.com`（80）：托管 `/usr/share/nginx/html/admin` 及 `/api/` 反代。
  - `geo.cyjhub.com beta-geo.cyjhub.com`（80）：反代 `http://api:3010`。
- **`docker/docker-compose.prod.yml`**：
  - 新增 `web-site` 服务（`image: lingshu/web-site:${APP_VERSION:-latest}`、`dockerfile: docker/Dockerfile.website`、`args: VITE_MERCHANT_APP_ORIGIN: ${VITE_MERCHANT_APP_ORIGIN:-https://merchant.cyjhub.com}`、`mem_limit: 128m`、仅 `lingshu_internal` 网络、带 `HEALTHCHECK`）。
  - `web` 网关服务 `depends_on` 同时等待 `api` 与 `web-site` `condition: service_healthy`。
  - `docker/Dockerfile` 与 `docker/Dockerfile.web` 同步 `COPY apps/web-site/package.json apps/web-site/package.json` 以保证 `pnpm install --frozen-lockfile` 一致。
  - `docker/.env.prod.example` 同步增加 `VITE_MERCHANT_APP_ORIGIN=https://merchant.cyjhub.com`。

#### 2.3.3 全站域名口径收口

同步更新以下文件的域名默认值与提示文本（`app.cyjhub.com` → `merchant.cyjhub.com`，`p.cyjhub.com` → `geo.cyjhub.com`）：
- `docker/.env.prod.example`
- `apps/api/src/app.ts`（`GEO_PUBLIC_BASE_URL` 默认值）
- `apps/api/src/config/env.ts`（生产配置错误提示文案）
- `packages/core-domains/src/comment-mining/adapters.ts`
- `packages/core-domains/src/geo/services/geo-syndicate.service.ts`
- `packages/core-domains/src/geo/services/geo-syndicate-933.methods.ts`
- `apps/api/src/plugins/security-hardening.test.ts`、`apps/api/test/order-center.http.test.ts`
- `.agents/rules/AGENTS.md`（托管页默认域 `p.cyjhub.com` → `geo.cyjhub.com`）
- `docs/ops/beta-release-runbook.md`（域名 Checklist、冒烟命令、以及一键回滚命令补齐 `web-site` 服务）

### 2.4 供评审的代码设计（for review check）

#### 片段 1：商家端原点规范化与校验（`apps/web-site/src/merchant-links.ts`）

```ts
export const DEFAULT_MERCHANT_APP_ORIGIN = 'https://merchant.cyjhub.com';

export const ALLOWED_MERCHANT_PATHS = [
  '/login',
  '/register',
  '/geo',
  '/settings/desktop',
] as const;

export type MerchantEntryPath = (typeof ALLOWED_MERCHANT_PATHS)[number];

/** 规范化并校验构建期注入的商家端基础域名（仅允许 http/https，移除尾斜杠） */
export function resolveMerchantAppOrigin(raw?: string): string {
  const candidate = (raw ?? '').trim() || DEFAULT_MERCHANT_APP_ORIGIN;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`VITE_MERCHANT_APP_ORIGIN 非法 URL：${candidate}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`VITE_MERCHANT_APP_ORIGIN 仅支持 http/https 协议：${candidate}`);
  }
  return parsed.origin;
}
```

#### 片段 2：顶层 Nginx `www` 301 与官网反代配置（`docker/nginx/default.conf`）

```nginx
map $http_x_forwarded_proto $redirect_scheme {
    default $scheme;
    https   https;
    http    http;
}

# 0a. www 一级域名 301 规范化重定向至主域名 cyjhub.com
server {
    listen 80;
    server_name www.cyjhub.com;
    return 301 $redirect_scheme://cyjhub.com$request_uri;
}

# 0b. 官网首页（cyjhub.com / beta.cyjhub.com -> 独立 web-site 容器，Docker DNS 动态解析防重建 502）
server {
    listen 80;
    server_name cyjhub.com beta.cyjhub.com;

    resolver 127.0.0.11 valid=10s ipv6=off;

    location / {
        set $website_upstream http://web-site:80;
        proxy_pass $website_upstream;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $remote_addr;
        proxy_set_header X-Forwarded-Proto $redirect_scheme;
    }
}
```

> 评审关注点：安全响应头统一由 `web-site` 容器内的 `docker/nginx/website.conf` 下发（含 `X-Content-Type-Options`、`Referrer-Policy`、`X-Frame-Options` 与缓存头），顶层网关反代时不再重复 `add_header`，避免响应头出现重复值。

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R-01**：新增 `apps/web-site` 后导致 `pnpm-lock.yaml` 与 `docker/Dockerfile` / `Dockerfile.web` 不同步，`--frozen-lockfile` 失败 | Docker 镜像构建失败 | 在根目录 `pnpm install` 更新 lockfile，并同步在 `docker/Dockerfile`、`docker/Dockerfile.web`、`docker/Dockerfile.website` 中 `COPY apps/web-site/package.json` | 本机执行 `docker compose build web-site web` 实测 |
| **R-02**：原生脚本迁移为 ES Module 时，`teamArt` / `shopExamples` 作用域或 `DOMContentLoaded` 时机变化导致交互失效 | 页面 Canvas 或 Tab 切换异常 | 模块显式 `export` / `import`，在 `src/main.ts` 按严格顺序执行初始化函数，并用 Vitest + jsdom 验证全部区块 DOM 渲染与交互 | `pnpm --filter @lingshu/web-site test` + 浏览器验证 |
| **R-03**：`www.cyjhub.com` 在前置 HTTPS 负载均衡后被误判为 `http` 重定向导致多一跳 | 略微增加首跳延迟 | 使用 `map $http_x_forwarded_proto $redirect_scheme` 优先保留前置 `https` 协议 | `curl -H "Host: www.cyjhub.com" -H "X-Forwarded-Proto: https"` 实测 |

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 配套上线说明 |
|---|---|---|---|
| 内测生产部署（`docker/.env.prod`） | 需同步更新 `CORS_ALLOWED_ORIGINS`、`GEO_PUBLIC_BASE_URL`、`WECOM_PUBLIC_MEDIA_BASE_URL` 为 `merchant.cyjhub.com` 与 `geo.cyjhub.com` | 旧域名 `app.cyjhub.com` 与 `p.cyjhub.com` 将不再被新 Nginx 匹配（当前处于内测前首次正式域名规范化阶段，用户明确要求直接切换为 `merchant`/`geo`） | DNS 解析同步配置 `cyjhub.com`、`www`、`merchant`、`admin`、`geo` 指向服务器 IP |

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| T-01 | `packages/ui`（D-03） | 修改 `packages/ui/package.json` | 无 | 导出 `./fonts/harmonyos-sans-sc.css` |
| T-02 | `apps/web-site`（D-02, FR-01, FR-02, FR-06） | 新增 `apps/web-site/{package.json,tsconfig.json,vite.config.ts,index.html,src/**}` | T-01 | `pnpm --filter @lingshu/web-site build/typecheck/test` 全绿，11 处链接指向 `merchant.cyjhub.com` 真实路由，支持 `VITE_MERCHANT_APP_ORIGIN` |
| T-03 | `docker/`（D-01, FR-03, FR-04） | 新增 `docker/Dockerfile.website`、`docker/nginx/website.conf`；修改 `docker/nginx/default.conf`、`docker/docker-compose.prod.yml`、`docker/Dockerfile.web`、`docker/Dockerfile`、`docker/.env.prod.example` | T-02 | `docker compose config` 通过，`web-site` 与 `web` 镜像构建与四域名路由实测通过 |
| T-04 | 后端与领域域名收口（D-04, FR-05） | 修改 `apps/api/src/{app.ts,config/env.ts,plugins/security-hardening.test.ts}`、`apps/api/test/order-center.http.test.ts`、`packages/core-domains/src/{comment-mining/adapters.ts,geo/services/geo-syndicate.service.ts,geo/services/geo-syndicate-933.methods.ts}`、`.agents/rules/AGENTS.md`、`docs/ops/beta-release-runbook.md` | 无 | `git grep` 生产源码零 `app.cyjhub.com` / `p.cyjhub.com` 残留，受影响单测全绿 |
| T-05 | 门禁、审计与容器验收（AC-01~AC-05） | 无源码变更（验收报告与评审记录） | T-02~T-04 | `pnpm check:constraints` 全绿、`web-design-guidelines` 离线逐行审计 0 P0/P1、Docker 四域名容器实测全绿并清理容器 |
