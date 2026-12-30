<p align="left">
  <img src="apps/web-merchant/public/icon-512.png" alt="畅营家 Logo" width="72" height="72" />
</p>

# 畅营家 · cyjhub.com

> **连接全域流量，驱动数字员工自主经营**

**畅营家（`cyjhub.com`）** 是面向中国中小企业的 **AI-Native 获客与经营闭环 SaaS 平台**（底层工程代号沿用 `lingshu` / `@lingshu/*`）。平台采用「**云端共享多租户 Agent 大脑 + 轻量桌面执行端**」混合架构，由自研 [`@lingshu/agent-runtime`](packages/agent-runtime) 驱动统一的 **AI 经营总管家** 与 **8 位内置角色化数字员工**，打通 **全域获客 → 内容生产 → 矩阵发布 → 私域承接 → 法务合规 → 经营复盘** 全链路闭环。

---

## 核心业务能力

| 业务域 | 核心能力与实现概览 |
|---|---|
| **AI 经营总管家工作台** | 零紫色 V4 明亮科技蓝画布式工作台、48 场景 A2UI 动态交互卡片（五类标准动作契约 + 分级 HITL 审批）、句内引用泡泡（`[kb:N]`/`[web:N]`）、工作台直选企业素材库（视觉直通）与主动管家早报播报。 |
| **8 位正式内置数字员工** | 经营总管家、全域拓客雷达、AI 销冠教练（多轮新人对练）、企微私域管家、经营分析大脑、法务官等 8 位正式员工，按岗声明式装配 18 个原生能力包与行业专属技能体系。 |
| **液态经营驾驶舱（`/dashboard`）** | 单屏自适应指挥台（救火 / 冷启动 / 常规三态）、4 阶同源经营漏斗、6 类实时异常探针、受控白名单问数生图与 Pin 固定视角。 |
| **AI 搜店获客（GEO，`/growth/geo`）** | 豆包 / DeepSeek / 元宝等云端 + 桌面端双模实测探针、平台统一托管域结构化门店名片页（`p.cyjhub.com`）、多平台合规成稿与矩阵分发、地图 POI 信息核查。 |
| **追爆内容工场（`/viral`）** | 站内搜爆款与单条深挖、对标账号低频巡检、分镜创作与合规词原位高亮、云端视频渲染与多平台错峰矩阵发布、发布后 24h/72h/7 天 ROI 衰减窗回采。 |
| **拓客雷达与线索中心（`/crm`）** | 公域评论区高意向线索挖掘与预填跟进、B2B 官方地图找客与 C 端门店 POI 竞品雷达（2-opt 扫街路线规划）、多门店线索池与 Excel 拖拽导入、7 天软归因合并。 |
| **企微私域中心（`/scrm`）** | 企微实时接待与获客活码、客户群健康巡检、沉默唤醒与合规朋友圈养熟、340px 企微聊天侧边栏 H5（单聊话术/实拍图/客诉一键急救）。 |
| **知识库与素材库（`/knowledge` · `/assets`）** | 混合检索（RRF + Rerank）与真实 AI 试问、11 套平台级官方行业知识库自动挂载；企业实拍素材库与桌面端本机授权目录同步、本机大文件智能压缩与超长视频截取。 |
| **法务合规工作台（`/legal`）** | 合同 3 秒快扫、正文/法源分离零幻觉深度审查、修订留痕/净稿双版 Word 导出、合同履约台账主动预警、15 套高频模板引导起草、企业法务底线记忆（Playbook）与营销图文合规深审。 |
| **桌面执行端（`apps/desktop-agent`）** | 独立 Electron 托盘客户端（macOS / Windows），6 位配对码 + 设备指纹绑定、跨实例 WSS 网关与 24h 离线队列、多账号独立指纹浏览器槽位、本机素材同步与大文件预处理、COS/CDN 安装包分发与商家端原位下载引导。 |
| **商业化多租户与管理端** | 两级租户（平台 → 商家 → 多门店 / 三角色 RBAC）、四档套餐（`TRIAL`/`LITE`/`PRO`/`ENTERPRISE`）与算力积分账本（Redis Lua 并发预冻结防穿仓）、官方轻量连接器模板、管理端 Control Plane 与 Agent 会话观测回放台。 |

---

## 整体技术架构与 Monorepo 布局

- **技术栈**：100% TypeScript（Node 24 ESM + pnpm 10 + Turborepo）、Fastify 5、Drizzle ORM + PostgreSQL 16（pgvector + 四重租户隔离 + FORCE RLS）、Redis 7 + BullMQ、腾讯云 COS/CDN、React 19 + Vite 6 + Tailwind CSS v4 + Radix UI / shadcn 范式、Electron 35 + Playwright。
- **架构范式**：**战略 DDD（按业务域垂直切分）+ 战术轻量六边形（模块化单体 + `domain/` 纯函数 + `ports/adapters` 隔离 + 显式工厂注入）**；所有后端进程严格无状态，业务状态统一外置 PG / Redis / COS。

```text
lingshu-ai/
├── apps/
│   ├── api/                # 控制面 + 商家 BFF + 公开托管页 SSR + 桌面端 WSS 网关 + SSE（默认 :3000）
│   ├── agent-worker/       # 无状态 Agent 执行进程，装配 @lingshu/agent-runtime 与系统能力包
│   ├── job-worker/         # BullMQ 异步队列消费者与定时巡检/播报任务
│   ├── web-merchant/       # 商家端 Web 工作台（默认 :5173）
│   ├── web-admin/          # 管理端 Control Plane 与组件画廊 /ui-preview（默认 :5174）
│   └── desktop-agent/      # Electron 桌面执行端（多账号指纹浏览器 + 本机素材同步与大文件预处理）
├── packages/
│   ├── shared/             # SSOT：枚举、Zod Schema、权限包、Branded ID、A2UI/WSS 契约、RedisKeys/CosPaths、Logger
│   ├── db/                 # Drizzle Schema、SQL 迁移（逻辑外键 + 中文注释 + RLS）、租户事务与作用域守卫
│   ├── redis/              # 统一 Redis 客户端工厂（general/bullmq/pubsub）、分布式锁与限流器
│   ├── billing/            # 四档套餐目录、Proration、多 Bucket 扣减、Redis Lua 防穿仓预冻结
│   ├── compliance/         # 广告法与平台敏感词 DFA 合规闸门
│   ├── model-runtime/      # 统一模型网关与 17 条内置多模态策略路由
│   ├── kb/                 # 混合检索、官方行业知识库种子与挂载管理
│   ├── capability-hub/     # 官方轻量连接器模板、内置付费连接器调用器与弹性执行器
│   ├── core-domains/       # 跨端复用的核心业务领域服务（素材/线索/GEO/追爆/私域/法务/文件等）
│   ├── agent-runtime/      # 自研多租户 Agent Runtime 内核、Harness 插件、Session Format v4 归档协议
│   └── ui/                 # V4 共享组件库（tokens.css、基础原语、表单/弹窗、48 场景 A2UI 卡片）
├── docker/                 # 本地中间件编排（docker-compose.yml）与生产部署编排（docker-compose.prod.yml / Nginx）
├── scripts/                # L3 工程约束门禁、桌面端 COS 发布脚本、并发压测与数据运维脚本
├── docs/                   # 产品蓝图、系统技术架构、V4 设计稿真源（docs/design/lingshu-design-v4.html）与运维手册
├── mai-specs/              # SDD 需求规格与交付档案（ROADMAP.md 与各 Feature 目录）
├── AGENTS.md               # AI Coding 全局常驻工程宪章（L0）
└── .agents/                # 按域微规则（rules/）与阶段 Skill（skills/）
```

---

## 环境要求与快速开始

### 1. 基础环境
- **Node.js**：`>= 24.0.0`
- **pnpm**：`10.5.2`（推荐使用 `corepack enable`）
- **Docker / Docker Compose**：用于启动本地 PostgreSQL 16（pgvector）与 Redis 7

### 2. 安装依赖与准备环境变量

```bash
pnpm install
cp .env.example .env
```

### 3. 启动本地中间件（PostgreSQL 16 + Redis 7）

```bash
docker compose -f docker/docker-compose.yml up -d
```

### 4. 构建共享包、执行数据库迁移与种子初始化

```bash
# 全量构建工作区
pnpm build

# 执行 PostgreSQL 数据库迁移
pnpm db:migrate

# 初始化平台超级管理员、套餐目录与官方行业知识库/技能（按需执行）
pnpm admin:seed
pnpm --filter @lingshu/api seed:catalog
pnpm official:seed
pnpm official:backfill-mounts
```

### 5. 启动本地开发服务

```bash
# 一键并行启动全部可开发服务（Turborepo）
pnpm dev

# 或按需分别启动单个服务
pnpm --filter @lingshu/api dev            # API 控制面与 WSS 网关（http://localhost:3000）
pnpm --filter @lingshu/agent-worker dev   # Agent 执行进程
pnpm --filter @lingshu/job-worker dev     # BullMQ 异步队列进程
pnpm --filter @lingshu/web-merchant dev   # 商家端（http://localhost:5173）
pnpm --filter @lingshu/web-admin dev      # 管理端（http://localhost:5174，画廊 /ui-preview）
```

---

## 构建、测试与工程门禁命令

### 构建与类型检查

```bash
pnpm build       # 全量构建全部 packages 与 apps
pnpm typecheck   # 全量 TypeScript 类型检查
```

### 单元测试与真机集成测试

> 项目要求涉及数据库、仓储、缓存、队列、鉴权或后端接口的改动，必须在本地真实 PG 16 + Redis 7 上执行受影响模块的集成测试，且所有测试须自动清理临时数据（零脏数据残留）。

```bash
# 运行全量单元测试
pnpm test

# 按包运行定向测试
pnpm --filter @lingshu/shared exec vitest run src/desktop-release.test.ts
pnpm --filter @lingshu/web-merchant exec vitest run src/pages/SettingsDesktopPage.test.tsx
pnpm --filter @lingshu/desktop-agent test

# 运行安全加固测试套件
pnpm --filter @lingshu/api test:security

# 运行真实 PostgreSQL + Redis 集成测试（注入本地真机连接串）
TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai \
TEST_RLS_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai \
TEST_REDIS_URL=redis://localhost:6379/0 \
pnpm --filter @lingshu/api exec vitest run src/modules/desktop/desktop-release.redis.integration.test.ts

# 运行桌面端发布脚本单元测试
node --test scripts/publish-desktop-release.test.mjs
```

### L3 工程约束与 UI 规范门禁

```bash
# 执行全量静态门禁（SQL 逻辑外键/中文注释、多租户隔离 T1–T4、UI Token/零紫色/零原生控件 U1–U8、UI 规范）
pnpm check:constraints
```

---

## 桌面执行端打包与 COS/CDN 发布

桌面执行端（`apps/desktop-agent`）通过 `electron-builder`（配置文件 [`apps/desktop-agent/electron-builder.yml`](apps/desktop-agent/electron-builder.yml)）打包，产物上传至腾讯云 COS 公共只读桶并通过 CDN（默认 `https://cdn.cyjhub.com/desktop-releases/`，可通过环境变量 `DESKTOP_RELEASE_BASE_URL` 覆盖）对外分发；后端免登录接口 `GET /api/v1/public/desktop/releases/latest` 结合 Redis 60s 缓存向商家端 `/settings/desktop` 与配对弹窗提供最新版本与一键下载引导。

```bash
# 1. 打包 macOS（Apple Silicon + Intel）或 Windows 安装包（输出到 apps/desktop-agent/release/）
pnpm --filter @lingshu/desktop-agent package:mac
pnpm --filter @lingshu/desktop-agent package:win

# （可选）仅生成未封包目录用于本地快速验证
pnpm --filter @lingshu/desktop-agent package:dir

# 2. 本地预检生成 latest.json 与 SHA-256（不上传）
node scripts/publish-desktop-release.mjs --dir apps/desktop-agent/release --dry-run

# 3. 正式上传安装包与 latest.json 至腾讯云 COS（需配置 TENCENT_COS_SECRET_ID/KEY/BUCKET/REGION）
pnpm --filter @lingshu/desktop-agent release:publish
```

> 可选发布脚本参数：`--version <semver>`、`--base-url <url>`、`--prefix <cos-prefix>`、`--notes "<发版说明>"`。

---

## 生产部署与压测脚本

```bash
# 生产 Docker Compose 编排（PostgreSQL 16 + Redis 7 + api/agent-worker/job-worker + Nginx）
cp docker/.env.prod.example docker/.env.prod
docker compose -f docker/docker-compose.prod.yml --env-file docker/.env.prod up -d --build

# 内测发版前并发压测脚本（积分/配额/接口压测）
node scripts/load-test-beta.mjs
```

---

## 项目文档与 AI Coding 工程体系

- **文档总索引**：[docs/README.md](docs/README.md)（产品蓝图、系统技术架构、计费规范、V4 设计稿真源 [`docs/design/lingshu-design-v4.html`](docs/design/lingshu-design-v4.html)）
- **工程宪章与规则**：
  - **L0 常驻宪章**：[AGENTS.md](AGENTS.md)
  - **L1 按域微规则**：`.agents/rules/`（架构无状态、数据库与 RLS、日志与可观测、代码风格、SaaS 安全计费、UI 门禁等）
  - **L2 阶段 Skill**：`.agents/skills/`（`lingshu-ui-ux`、`web-design-guidelines` 及 SDD 流程 Skill）
  - **L3 自动化门禁**：`pnpm check:constraints`
- **装配 `mai` SDD 能力**（新克隆或新 worktree 中执行）：

```bash
mai sync --project "$PWD" --conflict merge --yes
mai doctor --project "$PWD"
```
