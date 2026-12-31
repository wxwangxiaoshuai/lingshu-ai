# 畅营家（cyjhub.com）工程宪章（AGENTS.md）

> 面向 AI Coding 的精简常驻宪章（严格控制体积以节约 Token）。细则按域拆分在 `.agents/rules/` 与 `.agents/skills/`，**仅在处理对应任务时按需读取**。
> SDD 开发流采用上游 [`shanggqm/my-ai-infra`](https://github.com/shanggqm/my-ai-infra)（规格与交付记录存放于 `mai-specs/`）；工具资产保持上游原样，项目定制仅放在 `.agents/rules/`。

## 1. 项目概览与技术栈

- **品牌与工程代号约定**：对外商业品牌统一为 **畅营家**（主域名 **`cyjhub.com`**，商家端 `merchant.cyjhub.com`，管理端 `admin.cyjhub.com`，GEO 托管页默认域 `geo.cyjhub.com`），所有 UI 文案、页面标题、通知、Prompt 角色自称、对外文档与托管页一律使用「畅营家」；底层工程代号（仓库目录、npm scope `@lingshu/*`、数据库名 `lingshu_ai`、Redis 前缀 `ls:`、内部类型名）保持不变，禁止混用旧品牌名作为对外展示文案。
- **定位**：基于自研多租户 Agent Runtime 的中国中小企业 AI-Native 获客与经营闭环 SaaS。
- **技术栈**：100% TypeScript（Node 24 ESM + pnpm + Turborepo）、Fastify/Hono、Drizzle ORM + PostgreSQL 16/pgvector、Redis/BullMQ、腾讯云 COS、React 19 + Vite + Tailwind、Electron。
- **架构范式**：**战略 DDD（按业务域垂直切分）+ 战术轻量六边形（模块化单体 + 纯函数领域逻辑 + Ports/Adapters + 显式工厂注入）**。禁用重型反射 DI 容器与四层无意义对象拷贝。

## 2. Monorepo 布局与公共资产速查（SSOT 复用优先）

```text
apps/
  api/            # 控制面 + 商家 BFF + 订阅/KYB + WSS 桌面端网关 + SSE
  agent-worker/   # 无状态 Agent 执行进程，装配 @lingshu/agent-runtime 与业务适配器
  job-worker/     # BullMQ 异步队列消费者
  web-merchant/   # 商家端（零紫色极简 + 画布式 AI 工作台 + A2UI 引擎）
  web-admin/      # 管理端 Control Plane
  desktop-agent/  # Electron 托盘 + 指纹浏览器执行端
packages/
  shared/         # SSOT：enums(PlanCodeSchema等)、permissions(ROLE_PERMISSIONS/assertPermission)、Branded ID Schema、ApiResult/PagedResult/CursorResult、AppError、SseEvent/WsMessage、RedisKeys/CosPaths、createLogger
  db/             # Drizzle Schema（绑定 shared 枚举类型）、RLS 策略、createDbPool(含运行时租户SQL守卫)、withTenantTransaction(TenantTx)/withPlatformAdminTransaction(PlatformTx)/AnyDbTx、createTenantScope/tenantWhere、迁移脚本
  redis/          # 统一 Redis 客户端工厂（createRedisClient general/bullmq/pubsub）与分布式锁（createRedisLock / withLock / Watchdog）
  billing/        # 四档套餐目录、Proration/Co-termination 纯函数、状态机、多 Bucket 扣减、Redis Lua 防穿仓预冻结
  compliance/     # 广告法/平台敏感词闸门
  agent-runtime/  # 灵枢自研 Runtime 内核、AgentHarnessPlugin、Redis 协调与 Session Format v4 归档协议
  ui/             # 共享组件库（Button/Card/StatusBadge/MetricCapsule/SelectInput/DropdownMenu/Textarea/TopBanner/AppToaster/toast）与 A2UI 卡片
```

## 3. 全局不可违背铁律（Hard Constraints）

1. **先查复用，禁止造轮子、禁裸用原生 UI 控件、AI 按钮统一纯明亮科技蓝（禁蓝青渐变）、工作台五类动作防漂移与代码去外部品牌化**：新增工具、Schema、业务能力前先检索上方 `packages/*` 公共资产；跨模块共享一律下沉到 `packages/*`，禁止 `apps/*` 间直接互引。**所有前端/桌面端 UI 交互与表单组件必须基于 `Radix UI + shadcn/ui` 范式封装在 `packages/ui`（`@lingshu/ui`）中统一复用；`apps/*` 只写布局类，颜色 / 字阶 / 圆角 / 阴影经 `Text / Heading / Surface` 等语义原语表达（门禁 U4），业务代码（`apps/web-*`、`apps/desktop-agent`）严禁直接使用原生 `<button>`、`<input>`、`<select>`、`<option>`、`<textarea>`**；若缺少某控件或变体，必须先沉淀到 `packages/ui` 再引用。**全系统所有 AI 触发/入口按钮（无论使用 `variant="primary"` 还是 `variant="ai"`）一律统一采用纯明亮科技蓝主按钮风格（`bg-brand`，建议搭配 `Sparkles` 图标），严禁使用蓝青色渐变按钮。** **工作台对话流卡片与交互操作必须严格遵循 [`.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`](.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md) 的五类预置动作契约（`LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE` / `DIRECT_API` / `HITL_DECISION`）与四层防漂移规范（含门禁 U7/U8）；如后续遇到超出这五类的交互场景，必须先与用户讨论确认后再实现，严禁自行发挥或绕过契约私自扩展。**全系统（商家端、管理端、桌面端）非必要不使用抽屉（`Drawer`），复杂配置与详情优先使用居中大弹窗（`Modal`）或行内展开；如确有场景必须使用抽屉，必须先与用户讨论确认后再设计与实现。**** **严禁在代码标识符（组件、函数、类型、变量、文件名、CSS Token）和源码注释中体现任何外部产品/竞品品牌名称（如 `Feishu*`、`Lark*`、`ChatGPT*`、`Notion*` 等）**——我们只借鉴设计理念，代码命名必须保持中立或灵枢自身语义（如 `Button`、`Card`）。
2. **高内聚、低耦合、可替换与目录归属严格**：外部 SDK（LLM/COS/KYB/支付/企微）必须经 `Port/Adapter` 接口隔离；跨业务域只调公开 Service 或发事件，禁止跨域直查表。`apps/api/src/infra/` 下必须按能力建子目录（如 `sms/`、`session/`、`payment/`、`storage/`、`kyb/`），严禁在 `src/` 或 `src/infra/` 根目录散落无归属业务/基础设施/测试文件，严禁以需求编号命名测试（如 `feature-996.test.ts`）。
3. **服务严格无状态、全环境真实中间件、改动后强制真机验证与测试数据零残留**：`api` / `agent-worker` / `job-worker` 进程内存中严禁保存业务会话、鉴权、限流或本地持久化状态，统一外置 PG / Redis / COS。**所有环境（开发、测试、预发、生产）一律使用真实中间件（PostgreSQL / Redis 等），严禁新增任何 `in-memory` 假库、内存版 Store / Lock / Session / Queue 替代实现**（零 I/O 纯函数 `domain/` 单元测试除外；外部付费三方供应商如支付/短信/COS/核验仍保留可插拔 `mock`/`prod` 适配器）。**每次涉及数据库、仓储、缓存、队列、鉴权或后端接口的代码改动后，必须直接传入本地真机连接串（`TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL=redis://localhost:6379/0`）运行受影响模块的真实 PG + Redis 集成测试，严禁因默认环境变量未注入而静默跳过并把“未跑真机测试”留给用户；若探测真机 PG/Redis 未启动或连接失败，必须先明确向用户询问/提示启动，不得直接跳步结项。除用户明确指定造测试数据外，AI Coding 与所有真机集成测试/验证脚本在本地共享 PG / Redis 中产生的临时数据（测试租户、渠道、模型、策略、计费项、异步任务、日志、文件、积分及 Redis 缓存 Key 等），必须在 `afterAll`/`finally` 或执行结束后彻底清理干净并主动失效相关缓存，严禁遗留脏数据污染开发环境。**
4. **逻辑外键，禁止物理外键 DDL**：表间关联由应用层维护，建表与迁移 SQL **严禁出现 `FOREIGN KEY` / `REFERENCES`**；逻辑外键列必须建索引。
5. **强制中文注释**：核心业务流程、状态机、计费/并发逻辑必须写中文注释说明意图（Why）；**每张数据库表和业务字段必须带中文 `COMMENT`**。
6. **结构化日志与脱敏**：统一使用结构化 Logger（禁 `console.log`），关键节点必打日志且带 `traceId` / `tenantId`；严禁打印密钥、Token、手机号/证件原文或聊天原文。
7. **多租户绝对隔离（四重代码级防线，不依赖 PG RLS）**：所有业务表强制 `tenant_id`；**所有商家端/租户侧业务数据的查询、更新与软删除必须在 Repository/Store 方法签名中强制显式传入必填参数 `tenantId: TenantId`，新建/重构单表查询优先使用 `createTenantScope(tx, tenantId)` 或 `tenantWhere(table, tenantId, ...)`，复杂 SQL 必须在 `WHERE` 中显式叠加 `eq(table.tenantId, tenantId)`**（严禁可选 `tenantId?:`、严禁隐式上下文取值、严禁在 `@lingshu/db` 之外直引 `drizzle-orm` 或裸调 `db.transaction()`）；管理端跨租户方法必须以 `*Platform` 命名且事务参数强制为 `PlatformTx`（与 `TenantTx` 品牌类型互斥）。`createDbPool` 默认启用运行时 SQL 只读熔断守卫（`TenantIsolationViolationError`），且由 `pnpm check:constraints`（门禁 T1/T2）静态兜底；PG RLS 仅作底层纵深防线，Redis Key 强制前缀 `ls:{tenantId}:{module}:{key}`，入口必注 `TenantContext`。
8. **资金/积分精确、幂等与逾额预校验最前置**：金额与积分一律使用整数（分/微元 `*_micros`），严禁浮点数；所有计费、回调、交接、异步任务强制 `idempotency_key`。**任何前置检查链中若涉及积分余额、配额或单轮预算等逾额预校验，逾额预校验必须最前置**（只读预检快速拦截，严禁先弹出 HITL 审批、OAuth 授权或耗时外调待用户操作完成后才报余额/配额不足造成二次打断；真实预冻结 `Hold` 仅在全部前置门禁放行后、实际执行前落地）。
9. **契约单一事实来源（SSOT）**：枚举、Zod Schema、权限包、跨端 DTO、A2UI、WSS、错误码统一定义在 `packages/shared`，严禁在 `apps/*` 重复手写。
10. **人类可读与克制依赖**：严禁 `any`；早返回、浅嵌套（≤ 3 层）、单函数 ≤ 50 行、单文件 ≤ 300 行；未经确认禁止随意新增第三方 npm 依赖。
11. **批量 I/O 与并发控制**：处理列表或集合时，数据库读写和远程请求应优先合并或分批执行，避免对每条记录单独发起可合并的 I/O。跨业务域通过公开 Service 或 Port 提供批量能力。确需逐项调用时，明确单次处理规模，并按顺序依赖和下游容量采用串行或有界并发。

## 4. AI Coding 前置门禁：Stage 0 需求质疑与体验发散（强制）

在启动任何新 Feature / 模块的技术方案（`TECH_DESIGN`）或编码前，**严禁直接建表写代码**，必须先向用户输出一页简明 **《模块设计拷问与发散简报》** 并对齐确认：

1. **反 ERP 价值质疑**：审视该功能是否为传统后台惯性伪需求，能否由 AI 总管家自动推断并在对话流 A2UI 卡片内原位完成。
2. **多方案 UX 发散**：至少给出 2 种交互/技术路径对比（如居中大弹窗精修 vs 对话流原位 Inline 编辑），列明操作步数、体验质感与复杂度取舍。
3. **极端边界与优雅降级**：拷问单店 vs 多店（单店默认折叠门店概念）、断网/桌面离线/积分不足/合规拦截时的原位一键修复方案。
4. **权限包与复用核查**：核对 `ROLE_PERMISSIONS`（老板/店长/运营）、`PlanCode` 权益、计费 `MeterKey`、合规闸门影响，以及拟复用的 `packages/*` 导出项。
5. **极简科技感细节**：在零紫色与克制留白基调下，明确微交互质感设计（如竖向步骤轨呼吸感、流式 A2UI 平滑生长、等宽数字与零打断反馈）。

## 5. 按需查阅路由表（节约 Token，按任务读取）

| 当前任务类型 | 必须读取的规则 / Skill |
|---|---|
| 模块划分、接口设计、Service/Adapter 编写 | [`.agents/rules/01-architecture.md`](.agents/rules/01-architecture.md) |
| 建表、Drizzle Schema、迁移 SQL、查询 | [`.agents/rules/02-database-rls.md`](.agents/rules/02-database-rls.md) |
| 日志埋点、链路追踪、错误处理 | [`.agents/rules/03-logging-observability.md`](.agents/rules/03-logging-observability.md) |
| 代码风格、中文注释、测试与 Review | [`.agents/rules/04-code-style-comments.md`](.agents/rules/04-code-style-comments.md) |
| 计费、KYB、多租户、LLM 调用、合规 | [`.agents/rules/05-saas-security-billing.md`](.agents/rules/05-saas-security-billing.md) |
| **PRD / 技术设计 / 方案评审（涉及 UI）** | [`.agents/skills/lingshu-ui-ux/SKILL.md`](.agents/skills/lingshu-ui-ux/SKILL.md) + **公用设计稿真源 [`docs/design/lingshu-design-v4.html`](docs/design/lingshu-design-v4.html)**（字体位于 [`docs/design/fonts/`](docs/design/fonts/)；画廊 `/ui-preview` 为活对照面）。**后续所有 UI 方案与编码必须严格对照该设计稿实现，禁止偏离** |
| **编码实现 / 代码评审（涉及 UI）** | [`.agents/skills/lingshu-ui-ux/SKILL.md`](.agents/skills/lingshu-ui-ux/SKILL.md) + [`docs/design/lingshu-design-v4.html`](docs/design/lingshu-design-v4.html) + [`.agents/skills/web-design-guidelines/SKILL.md`](.agents/skills/web-design-guidelines/SKILL.md)（离线直读 `references/command.md` 逐行审计 a11y/语义/交互并按 `file:line` 报告） |
| **总技术架构 / 基础协议 / 异常处理** | `docs/system-technical-architecture.md`（可视化图：`docs/system-technical-architecture.html`） |
| 产品蓝图 / Phase 1 架构 / 计费细则 | `docs/phase1-engineering-architecture.md`、`docs/subscription-billing-design.md` |

> **SDD 治理**：评审流程完全遵循上游 `my-review-design` / `my-review-code` Skill，项目不额外强制多 Agent 派发。按变更按需加载 [06–11](.agents/rules/)（配套案例 `.agents/engineering-cases/`）；涉及 UI 的任一 SDD 阶段必读 [12-ui-gate](.agents/rules/12-ui-gate.md)。防漂移以 `pnpm check:constraints` 静态门禁兜底（零 token）。
>
> **Feature 结项自动提交约定**：凡将某个 Feature 改为已完成（更新其 `BRIEF.md` 为 `Phase: done` 并移入 `mai-specs/ROADMAP.md` 已完成区）时，自动将当前 Feature 相关全部改动执行本地 `git commit` 提交（不纳入无关未提交文件），**但严禁自动 `git push`**，推送一律由用户手动触发或单独授权。
