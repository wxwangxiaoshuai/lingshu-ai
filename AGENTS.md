# 灵枢 AI（LingShu AI）工程宪章（AGENTS.md）

> 面向 AI Coding 的精简常驻宪章（严格控制体积以节约 Token）。细则按域拆分在 `.agents/rules/` 与 `.agents/skills/`，**仅在处理对应任务时按需读取**。
> SDD 开发流采用 [`shanggqm/my-ai-infra`](https://github.com/shanggqm/my-ai-infra)（规格与交付记录存放于 `mai-specs/`）。

## 1. 项目概览与技术栈

- **定位**：基于 `deepseek-harness` 的中国中小企业 AI-Native 获客与经营闭环 SaaS。
- **技术栈**：100% TypeScript（Node 24 ESM + pnpm + Turborepo）、Fastify/Hono、Drizzle ORM + PostgreSQL 16/pgvector、Redis/BullMQ、腾讯云 COS、React 19 + Vite + Tailwind、Electron。
- **架构范式**：**战略 DDD（按业务域垂直切分）+ 战术轻量六边形（模块化单体 + 纯函数领域逻辑 + Ports/Adapters + 显式工厂注入）**。禁用重型反射 DI 容器与四层无意义对象拷贝。

## 2. Monorepo 布局

```text
apps/
  api/            # 控制面 + 商家 BFF + 订阅/KYB + WSS 桌面端网关 + SSE
  agent-worker/   # DSH Cordis 宿主（dsh --profile lingshu-cloud），无状态水平扩展
  job-worker/     # BullMQ 异步队列消费者
  web-merchant/   # 商家端（飞书极简零紫色 + A2UI 引擎）
  web-admin/      # 管理端 Control Plane
  desktop-agent/  # Electron 托盘 + 指纹浏览器执行端
packages/
  shared/         # SSOT：Branded ID、Zod DTO、A2UI Schema、Handoff 协议、错误码
  db/             # Drizzle Schema、RLS 策略、迁移脚本
  billing/        # 四档套餐、双账本、Redis Lua 防穿仓预冻结
  compliance/     # 广告法/平台敏感词闸门
  dsh-plugins/    # DSH 原生 Cordis 插件集
  ui/             # 飞书极简共享组件库与 A2UI 卡片
```

## 3. 全局不可违背铁律（Hard Constraints）

1. **先查复用，禁止造轮子**：新增工具、Schema、业务能力前先检索 `packages/*`；跨模块共享一律下沉到 `packages/*`，禁止 `apps/*` 间直接互引。
2. **高内聚、低耦合、可替换**：外部 SDK（LLM/COS/KYB/支付/企微）必须经 `Port/Adapter` 接口隔离；跨业务域只调公开 Service 或发事件，禁止跨域直查表。
3. **服务严格无状态**：`api` / `agent-worker` / `job-worker` 进程内存中严禁保存业务会话、鉴权、限流或本地持久化状态，统一外置 PG / Redis / COS。
4. **逻辑外键，禁止物理外键 DDL**：表间关联由应用层维护，建表与迁移 SQL **严禁出现 `FOREIGN KEY` / `REFERENCES`**；逻辑外键列必须建索引。
5. **强制中文注释**：核心业务流程、状态机、计费/并发逻辑必须写中文注释说明意图（Why）；**每张数据库表和业务字段必须带中文 `COMMENT`**。
6. **结构化日志与脱敏**：统一使用结构化 Logger（禁 `console.log`），关键节点必打日志且带 `traceId` / `tenantId`；严禁打印密钥、Token、手机号/证件原文或聊天原文。
7. **多租户绝对隔离**：所有业务表强制 `tenant_id` + PG RLS；Redis Key 强制前缀 `ls:{tenantId}:{module}:{key}`；入口必注 `TenantContext`。
8. **资金/积分精确与幂等**：金额与积分一律使用整数（分/微元 `*_micros`），严禁浮点数；所有计费、回调、交接、异步任务强制 `idempotency_key`。
9. **契约单一事实来源（SSOT）**：跨端 DTO、A2UI、WSS、错误码统一用 Zod 定义在 `packages/shared`，严禁各端重复手写类型。
10. **人类可读与克制依赖**：严禁 `any`；早返回、浅嵌套（≤ 3 层）、单函数 ≤ 50 行、单文件 ≤ 300 行；未经确认禁止随意新增第三方 npm 依赖。

## 4. 按需查阅路由表（节约 Token，按任务读取）

| 当前任务类型 | 必须读取的规则 / Skill |
|---|---|
| 模块划分、接口设计、Service/Adapter 编写 | [`.agents/rules/01-architecture.md`](.agents/rules/01-architecture.md) |
| 建表、Drizzle Schema、迁移 SQL、查询 | [`.agents/rules/02-database-rls.md`](.agents/rules/02-database-rls.md) |
| 日志埋点、链路追踪、错误处理 | [`.agents/rules/03-logging-observability.md`](.agents/rules/03-logging-observability.md) |
| 代码风格、中文注释、测试与 Review | [`.agents/rules/04-code-style-comments.md`](.agents/rules/04-code-style-comments.md) |
| 计费、KYB、多租户、LLM 调用、合规 | [`.agents/rules/05-saas-security-billing.md`](.agents/rules/05-saas-security-billing.md) |
| **PRD 交互原型 / 前端页面 / A2UI 组件** | [`.agents/skills/lingshu-ui-ux/SKILL.md`](.agents/skills/lingshu-ui-ux/SKILL.md) + `web-design-guidelines` |
| **总技术架构 / 基础协议 / 异常处理** | `docs/system-technical-architecture.md`（可视化图：`docs/system-technical-architecture.html`） |
| 产品蓝图 / Phase 1 架构 / 计费细则 | `docs/phase1-engineering-architecture.md`、`docs/subscription-billing-design.md` |
