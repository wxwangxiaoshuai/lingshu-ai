# PRD：畅营家官网独立前端服务与多域名 Docker Nginx 网关

> 状态：已确认 | 负责人：汪小帅 | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md`

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：畅营家（`cyjhub.com`）对外商业官网已完成高保真静态设计（`docs/design/website.html` 及配套 `docs/design/website-assets/`、`docs/design/theme.css`、`docs/design/scenes/team-art.js`），目前仅作为设计稿存放于 `docs/design/`，尚未工程化为可独立开发、构建与容器化部署的前端服务。同时，现有生产 Docker Compose（`docker/docker-compose.prod.yml`）与 Nginx 配置（`docker/nginx/default.conf`）未托管一级域名官网，且二级域名仍沿用 `app.cyjhub.com` 与 `p.cyjhub.com`（对外展示语义不够直观），前端打包耦合于单一容器。
- **目标**：
  1. 将 `docs/design/website.html` 完整复刻为独立前端服务 `apps/web-site`（`@lingshu/web-site`），100% 保留当前视觉、动效、Canvas 星轨/数字员工绘制、互动演示与零外部请求特性，页面所有入口按钮指向商家端真实能力路径。
  2. 将全站域名体系规范统一为四端清晰域名：
     - 官网首页（一级域名）：`cyjhub.com`（`www.cyjhub.com` 301 重定向至 `cyjhub.com`，内测 `beta.cyjhub.com`）
     - 商家端：`merchant.cyjhub.com`（内测 `beta-merchant.cyjhub.com`）
     - 管理端：`admin.cyjhub.com`（内测 `beta-admin.cyjhub.com`）
     - GEO 公开托管名片页：`geo.cyjhub.com`（内测 `beta-geo.cyjhub.com`）
  3. 在 `docker/docker-compose.prod.yml` 中将官网拆分为独立容器服务 `web-site`，由顶层 Nginx 网关服务统一监听 `80/443` 按域名反代与分发，支持后续通过 `docker compose` 一键直接构建与部署。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 潜在门店老板/小企业主 | 访问 `https://cyjhub.com` 或 `https://www.cyjhub.com` 了解产品 | 作为门店老板，我希望快速浏览产品价值、交互体验行业演示与 AI 搜店对比，并点击按钮直接进入登录、注册、免费诊断或电脑助手下载页 | FR-01, FR-02, FR-04 |
| US-02 | 已注册商家 | 从官网顶栏或页脚点击进入商家工作台或诊断页 | 作为已注册商家，我希望点击「登录」「AI 能搜到我的店吗？」「去工作台下载电脑助手」能准确跳转到 `merchant.cyjhub.com` 对应真实路由，未登录时引导登录并自动跳回目标页 | FR-02 |
| US-03 | 平台运维/研发 | 在单机服务器上通过 Docker Compose 一键发版或独立更新官网 | 作为运维人员，我希望通过 `docker compose -f docker/docker-compose.prod.yml up -d --build` 一键拉起全站四域名服务，且官网作为独立容器可单独构建和回滚 | FR-03, FR-04 |
| US-04 | 平台开发与测试 | 在本地或内测环境（`beta-*.cyjhub.com`）预览官网并跳转对应环境商家端 | 作为开发者，我希望通过环境变量配置官网跳转的商家端域名，在本地 `pnpm dev` 或预发环境不写死生产域名 | FR-02, FR-06 |

## 3. 总体业务流程

### BF-01：访客访问官网并跳转真实能力路径

**参与者与起止**：访客在浏览器打开一级域名 `cyjhub.com`（或 `www.cyjhub.com`）→ 浏览与交互 → 点击 CTA 跳转至 `merchant.cyjhub.com` 对应真实路由。

```mermaid
flowchart LR
    A[访客访问 www.cyjhub.com] -->|301 永久重定向| B[访问 cyjhub.com]
    B --> C[顶层 Nginx 网关反代至 web-site 独立容器]
    C --> D[渲染官网首页与全部交互演示]
    D --> E{点击业务入口按钮}
    E -->|登录| F[merchant.cyjhub.com/login]
    E -->|免费注册 / 套餐选购| G[merchant.cyjhub.com/register]
    E -->|AI 搜店诊断| H[merchant.cyjhub.com/geo]
    E -->|下载电脑助手| I[merchant.cyjhub.com/settings/desktop]
```

**流程说明**：官网纯静态零登录态，所有交互演示（渠道能力、经营对比、行业工作台、AI 搜店对比、数字员工、发布确认 3 步、套餐折叠、FAQ）均在浏览器端无后端依赖运行；涉及真实业务能力时跳转至 `merchant.cyjhub.com` 对应真实路由，未登录由 `MerchantRouteGuard` 引导登录后回跳（关联 FR-01, FR-02, BR-01）。

### BF-02：多域名 Nginx 网关流量路由

**参与者与起止**：外部 HTTP/HTTPS 流量进入统一 Nginx 网关 → 按 `Host` 路由到对应独立前端容器或后端 API/GEO SSR 服务。

```mermaid
flowchart LR
    GW[Nginx 网关 :80 / :443] -->|www.cyjhub.com| R301[301 -> cyjhub.com]
    GW -->|cyjhub.com / beta.cyjhub.com| WS[web-site 独立容器 :80]
    GW -->|merchant.cyjhub.com / beta-merchant| WM[web-merchant 静态 + /api /ws /WW_verify_ -> api:3000]
    GW -->|admin.cyjhub.com / beta-admin| WA[web-admin 静态 + /api -> api:3000]
    GW -->|geo.cyjhub.com / beta-geo| GEO[GEO SSR -> api:3010]
```

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 用户访问官网首页 | HTTP GET `/` 及静态资源请求 | 新建独立前端应用 `apps/web-site`（`@lingshu/web-site`），100% 复刻 `docs/design/website.html` 的 DOM 结构、样式、内联 SVG 符号、Canvas 星轨与数字员工肖像、全部交互脚本、HarmonyOS Sans SC 自托管字体与图片/SVG 资产，零外部 CDN 请求 | 视觉、交互、响应式（桌面/平板/手机）与键盘无障碍完全一致；可独立 `pnpm --filter @lingshu/web-site dev/build` | 无 |
| FR-02 | 构建官网或用户点击官网业务按钮 | 构建期环境变量 `VITE_MERCHANT_APP_ORIGIN`（默认 `https://merchant.cyjhub.com`） | 将官网全部 13 处外链统一按 `${VITE_MERCHANT_APP_ORIGIN}` 拼接真实商家端路由：`/login`、`/register`、`/geo`、`/settings/desktop`（去除尾斜杠，确保合法绝对 URL），零死链或占位 `#` 假链接 | 所有按钮点击后准确跳转至目标环境商家端真实能力路径 | FR-01 |
| FR-03 | 执行 Docker Compose 构建与部署 | `docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod up -d --build` | 新增 `docker/Dockerfile.website` 构建独立轻量 `lingshu/web-site:${APP_VERSION:-latest}` Nginx 静态服务容器；在 `docker/docker-compose.prod.yml` 编排 `web-site` 独立服务（仅内网暴露，带健康检查）与顶层 `web`（Nginx 网关，监听 80/443，依赖 `api` 与 `web-site` 健康） | 一键 `docker compose up -d --build` 即可完整拉起官网、商家端、管理端、GEO 与后端全栈 | FR-01 |
| FR-04 | 外部请求按不同域名到达 Nginx 网关 | HTTP 请求头 `Host` | 配置四套独立虚拟主机：① `www.cyjhub.com` 301 重定向至 `$scheme://cyjhub.com$request_uri`（支持代理头 `X-Forwarded-Proto`）；② `cyjhub.com` / `beta.cyjhub.com` 反代至 `http://web-site:80` 并附带安全响应头与静态资源缓存策略；③ `merchant.cyjhub.com` / `beta-merchant.cyjhub.com` 托管 `web-merchant` 并反代 `/api/`、`/ws/`、`^~ /WW_verify_`，保留企微侧边栏与图文预览 XFO 豁免；④ `admin.cyjhub.com` / `beta-admin.cyjhub.com` 托管 `web-admin` 并反代 `/api/`；⑤ `geo.cyjhub.com` / `beta-geo.cyjhub.com` 反代 `http://api:3010` | 四端域名严格隔离、路由准确、安全头与健康检查 `/nginx-health` 正常 | FR-03 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-05 | 生产配置校验、GEO 公开名片 URL 拼接、运维模板 | 后端环境变量与默认配置 | 原 `app.cyjhub.com` / `p.cyjhub.com` → 统一收口为 `merchant.cyjhub.com` / `geo.cyjhub.com`：更新 `docker/.env.prod.example`、`apps/api/src/config/env.ts` 提示与校验示例、`apps/api/src/app.ts` 与 `packages/core-domains` 中 `GEO_PUBLIC_BASE_URL` 默认值、以及受影响单测与运维手册 | 全站代码与部署模板的域名口径 100% 一致，无 `app.cyjhub.com` / `p.cyjhub.com` 混用 | FR-04 |
| FR-06 | Monorepo 研发与 CI 构建 | `pnpm install` / `pnpm build` / `pnpm typecheck` / `pnpm check:constraints` | 将 `apps/web-site` 纳入 pnpm workspace、Turborepo 构建链及 `docker/Dockerfile.web` / `docker/Dockerfile.website` 上下文，提供独立 dev 端口 `5175` 与单元测试 | `pnpm build`、`pnpm typecheck`、`pnpm check:constraints` 全部通过 | FR-01 |

## 5. UI 视觉与交互

### UI-01：畅营家商业官网首页（`apps/web-site`）

**设计依据与原型**：权威设计真源为已定稿的 [`docs/design/website.html`](../../../docs/design/website.html) 及配套资源 [`docs/design/theme.css`](../../../docs/design/theme.css)、[`docs/design/website-assets/`](../../../docs/design/website-assets/)、[`docs/design/scenes/team-art.js`](../../../docs/design/scenes/team-art.js)，遵循 `.agents/skills/lingshu-ui-ux/SKILL.md` 零紫色、明亮科技蓝（`--brand: #0073eb`、`--signal: #0085ff`、`--accent: #00d6b9`）与 HarmonyOS Sans SC 字体体系。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶栏导航（`header`） | 新增（复刻） | 品牌 Logo 回顶、7 个锚点导航与滚动位置指示条、移动端折叠菜单（支持 Escape/点击外部关闭）、右侧「登录」（`/login`）与「免费注册」（`/register`） | FR-01, FR-02 |
| 首屏 Hero（`#hero`） | 新增（复刻） | 主标题、核心主张、主 CTA「AI 能搜到我的店吗？」（`/geo`）、次 CTA「看行业演示」（`#studio`）、Canvas 星轨与暂停/继续动画按钮（尊重 `prefers-reduced-motion`） | FR-01, FR-02 |
| 渠道能力（`#channels`） | 新增（复刻） | 6 类任务筛选 + 16 个平台图标与 SVG 连线脉冲动效 + 能力说明状态区 | FR-01 |
| 日常经营对比（`#compare`） | 新增（复刻） | 09:00 / 14:00 / 21:00 三时段对比卡片，点击直达行业演示对应步骤 | FR-01 |
| 行业工作台演示（`#studio`） | 新增（复刻） | 9 行业 Tablist（键盘方向键切换）+ 3 阶段任务轨 + 改写/对照原稿 + 转化环图 + 跳转 AI 搜店 | FR-01 |
| AI 搜店诊断（`#discover`） | 新增（复刻） | 补齐前/补齐后状态切换、3 个搜店引擎展示、关联 GEO 专员卡片、主 CTA「免费诊断我的店」（`/geo`） | FR-01, FR-02 |
| 数字员工（`#squad`） | 新增（复刻） | 8 位内置数字员工 Tablist、Canvas 肖像、工作示例与常用搭档一键联动切换 | FR-01 |
| 发布确认（`#vision`） | 新增（复刻） | 3 步模拟审核改写确认流 + 3 项安全保障 + 「去工作台下载电脑助手」（`/settings/desktop`） | FR-01, FR-02 |
| 套餐价格（`#pricing`） | 新增（复刻） | 3 档套餐卡片（¥9.9 体验礼包 / ¥199 轻量获客组 / ¥599 全能增长小队），窄屏手风琴折叠，「注册后选购」跳 `/register` | FR-01, FR-02 |
| FAQ 与页尾/页脚（`#faq` / `footer`） | 新增（复刻） | 4 条原生 `<details>` 问答、底部双 CTA（「免费诊断我的店」`/geo`、「注册账号」`/register`）、页脚链接（「商家登录」`/login`、「免费注册」`/register`、「电脑助手」`/settings/desktop`） | FR-01, FR-02 |

**状态与反馈**：严格保持设计稿全部静态与交互状态，所有无障碍属性（`skip` 跳至正文、`role="tablist"`/`tabpanel`/`status`、`aria-live`、`aria-pressed`、`aria-expanded`、`prefers-reduced-motion`）完整保留并通过 `web-design-guidelines` 离线逐行审计。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **真实路径映射唯一真源**：官网所有跳往商家端的链接仅允许指向已验证存在的真实路由（`/login`、`/register`、`/geo`、`/settings/desktop`），由构建期变量 `VITE_MERCHANT_APP_ORIGIN`（默认 `https://merchant.cyjhub.com`）统一替换，禁止残留硬编码 `app.cyjhub.com` 或无效路径 | FR-02 |
| BR-02 | **零外部网络依赖**：官网所有字体（`HarmonyOS Sans SC` woff2）、CSS、JS、图片与 SVG 图标必须打包自托管在 `apps/web-site` 产物中，页面加载零外链请求（不含外站字体/CDN） | FR-01 |
| BR-03 | **独立容器与内网隔离**：`web-site` 作为独立 Docker 服务镜像构建与运行，仅连接 `lingshu_internal` 内网，不直接对外暴露宿主机端口；所有公网流量统一由顶层 `web`（Nginx 网关）80/443 接入 | FR-03, FR-04 |
| BR-04 | **一级域名规范化重定向**：`www.cyjhub.com` 返回 HTTP `301` 重定向至 `cyjhub.com` 并保留原始路径与查询串（`$request_uri`）；未知 Host 请求由 `default_server` 返回 `444` 拒绝 | FR-04 |
| BR-05 | **安全响应头与防伪造 IP**：Nginx 所有反代 `location` 强制覆写 `X-Forwarded-For=$remote_addr`；官网与管理端默认添加 `X-Content-Type-Options: nosniff`、`Referrer-Policy: strict-origin-when-cross-origin`、`X-Frame-Options: DENY`；商家端保留 `/wecom-sidebar` 与 `/p/wecom-media/` 的 XFO 豁免 | FR-04 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **一键容器部署**：`docker compose -f docker/docker-compose.prod.yml --env-file ... config` 校验通过，且构建与启动 `web-site` + `web` 容器健康检查全部 `healthy` | 本机 Docker Desktop / Linux Docker 实测 |
| NFR-02 | **静态资源缓存**：官网带 Hash 静态资产配置长缓存（`immutable`），`index.html` 配置 `no-cache` 确保发版即时生效 | Nginx 响应头校验 |
| NFR-03 | **可访问性与代码门禁**：通过 `pnpm check:constraints` 全量门禁及 `web-design-guidelines` 离线逐行审计（0 P0/P1） | 命令行门禁 + 离线逐行审计 |
| NFR-04 | **镜像轻量化**：`web-site` 生产镜像基于 `nginx:1.27-alpine`，内存限制 `128m`，零 Node 运行时依赖 | Docker 镜像与 Compose 配置校验 |

## 7. 范围与边界（Scope）

- **包含**：
  - `apps/web-site` 独立前端工程（Vite 构建、自托管字体与资产、构建期域名注入、单元测试、独立端口 `5175`）（FR-01, FR-02, FR-06）
  - `docker/Dockerfile.website`、`docker/nginx/website.conf`、`docker/nginx/default.conf`、`docker/docker-compose.prod.yml`、`docker/.env.prod.example`（FR-03, FR-04）
  - 后端/领域代码及运维文档中 `app.cyjhub.com` → `merchant.cyjhub.com`、`p.cyjhub.com` → `geo.cyjhub.com` 口径收口（FR-05）
- **不包含**：
  - 不改写官网的视觉设计、配色、文案结构与动效逻辑（严格复刻 `docs/design/website.html`）
  - 不新增后端数据库表或 API 接口（零 DB 迁移）
  - 不修改商家端注册/登录页的业务逻辑
  - 不内置真实 SSL 证书私钥文件（延续 80/443 端口映射与前置 TLS/证书挂载模式）
- **依赖**：`docs/design/website.html` 及同级设计资源、`packages/ui/src/fonts/harmonyos-sans-sc/`、`apps/web-merchant` 既有路由。

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 视觉与交互真源 | `docs/design/website.html` | 官网页面结构与文案唯一真源（FR-01） | 已核验 |
| RES-02 | 样式与脚本资源 | `docs/design/website-assets/*`、`docs/design/theme.css`、`docs/design/scenes/team-art.js` | 官网样式、图片与交互脚本（FR-01） | 已核验 |
| RES-03 | 自托管字体 | `packages/ui/src/fonts/harmonyos-sans-sc/` | HarmonyOS Sans SC 全套 woff2 字体与 LICENSE（FR-01, BR-02） | 已核验 |
| RES-04 | 商家端路由真源 | `apps/web-merchant/src/App.tsx` | 核实 `/login`、`/register`、`/geo`、`/settings/desktop`（FR-02） | 已核验 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：官网独立前端构建与完整设计复刻
**关联**：FR-01, FR-06, BR-02
- **Given**：在仓库根目录执行 `pnpm --filter @lingshu/web-site build`
- **When**：构建完成并检查 `apps/web-site/dist` 产物
- **Then**：退出码为 0，`dist/index.html` 与所有 CSS/JS/SVG/JPG/HarmonyOS Sans SC woff2 字体均完整输出，零外部 CDN 链接，页面全部 9 大区块与交互脚本完整可用
- **验证方式**：构建命令 + 自动化产物/DOM 单元测试

### AC-02：页面所有按钮指向商家端真实能力路径且支持环境变量注入
**关联**：FR-02, BR-01
- **Given**：默认配置或自定义 `VITE_MERCHANT_APP_ORIGIN=https://beta-merchant.cyjhub.com` 构建 `apps/web-site`
- **When**：检查 `dist/index.html` 中全部业务入口 `href`
- **Then**：默认构建下所有 13 处外链全部指向 `https://merchant.cyjhub.com/{login,register,geo,settings/desktop}`，零残留 `app.cyjhub.com`；自定义变量构建下全部指向自定义域名对应路径
- **验证方式**：单元测试 + 构建产物断言

### AC-03：独立 `web-site` 容器与顶层 Nginx 四域名路由
**关联**：FR-03, FR-04, BR-03, BR-04, BR-05, NFR-01, NFR-02, NFR-04
- **Given**：使用 `docker/docker-compose.prod.yml` 构建并启动 `web-site` 与 `web` 容器
- **When**：分别携带 `Host: www.cyjhub.com`、`Host: cyjhub.com`、`Host: beta.cyjhub.com`、`Host: merchant.cyjhub.com`、`Host: admin.cyjhub.com`、`Host: geo.cyjhub.com` 及未知 Host 请求网关 80 端口
- **Then**：
  - `www.cyjhub.com/pricing` 返回 `301` 且 `Location` 指向 `cyjhub.com/pricing`；
  - `cyjhub.com` 与 `beta.cyjhub.com` 返回 `200` 及官网首页 HTML，含 `X-Frame-Options: DENY` 与 `X-Content-Type-Options: nosniff`；
  - `merchant.cyjhub.com` 返回商家端 SPA，且 `/wecom-sidebar` 无 `X-Frame-Options: DENY`；
  - `admin.cyjhub.com` 返回管理端 SPA；
  - `geo.cyjhub.com` 正确路由至 GEO SSR 上游；
  - 未知 Host 断开连接（444），`/nginx-health` 返回 `200 ok`。
- **验证方式**：`docker compose config` + 真实 Docker 容器构建与 curl/HTTP 实测（测毕清理容器）

### AC-04：全站域名口径统一收口
**关联**：FR-05
- **Given**：全仓搜索 `app.cyjhub.com` 与 `p.cyjhub.com`
- **When**：检查 `apps/`、`packages/`、`docker/` 生产源码与部署模板
- **Then**：生产源码、Nginx 配置与 `docker/.env.prod.example` 已统一更新为 `merchant.cyjhub.com` 与 `geo.cyjhub.com`，相关单测全部通过
- **验证方式**：`git grep` + 受影响包单测

### AC-05：工程门禁与可访问性审计全绿
**关联**：FR-06, NFR-03
- **Given**：全部实现完成
- **When**：运行 `pnpm check:constraints`、`pnpm --filter @lingshu/web-site test`、`pnpm --filter @lingshu/web-site build` 及 `web-design-guidelines` 离线逐行审计
- **Then**：所有自动化门禁与测试 100% 通过，离线逐行审计 0 P0/P1 缺陷
- **验证方式**：命令行输出证据 + 代码评审记录

## 待确认事项

无（所有核心架构与域名命名均已与用户对齐确认）。
