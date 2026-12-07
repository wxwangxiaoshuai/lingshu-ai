# 代码风格、中文注释与 Review 规范（04-code-style-comments）

> 适用场景：所有 TypeScript 代码编写（`my-implement-code`）与代码评审（`my-review-code`）。

## 1. 人类可读性红线

- **早返回（Early Return）**：优先卫语句处理异常与边界条件，禁止 `if/else` 嵌套超过 **3 层**。
- **函数与文件粒度**：单函数建议 ≤ 50 行、单文件建议 ≤ 300 行；超过时必须按职责抽离纯函数或子模块。
- **严格类型安全**：严禁使用 `any` 和无理由 `@ts-ignore`；外部输入统一先按 `unknown` 接收并用 Zod 校验收窄。
- **统一错误处理**：使用 `packages/shared` 定义的业务错误类与错误码，禁止静默 `catch {}` 吞错，对外错误响应不得暴露 SQL、表名或内部堆栈。

## 2. 中文注释规范（重“为什么”，不写废话）

- **必须写中文注释**：
  1. 核心业务流程的关键步骤（如多 Bucket 扣分优先级、KYB 试错扣减、Handoff 上下文拼装）；
  2. 复杂状态机流转条件、并发锁/Redis Lua 脚本、重试与补偿逻辑；
  3. 非显而易见的设计取舍、边界假设或历史兼容原因（Why）。
- **禁止无效注释**：不对简单赋值、显而易见的 getter/setter 或重复函数名的代码写流水账注释。

## 3. 契约、依赖与测试纪律

- **SSOT 契约先行与静态工厂构造**：所有领域枚举（`PlanCode`、`BillingCycle`、`SubscriptionStatus` 等）、权限包（`ROLE_PERMISSIONS` / `assertPermission`）、Branded ID Schema、跨端 DTO、A2UI 卡片、WSS 指令、错误码统一维护在 `packages/shared`（Zod）；`ApiResult`、`PagedResult`、`CursorResult`、`AppError`、`SseEvent`、`WsMessage` 等基础结构必须提供**同名静态构造方法**（如 `ApiResult.ok()` / `PagedResult.of()`），业务层禁止手写裸对象拼装协议或重复声明枚举。
- **克制引入依赖**：新增第三方 npm 包前必须先确认 Monorepo 内无现成替代，并在技术方案中说明理由。
- **前端 UI 组件 Radix UI + shadcn 强制封装红线**：所有前端交互与表单组件（按钮、输入框、多行文本、下拉选择、弹窗、抽屉、下拉菜单、选项卡、提示浮层等）必须基于 **Radix UI 原语 + shadcn/ui 范式（`cva` + `cn` + `@radix-ui/react-*`）** 统一封装为 `packages/ui`（`@lingshu/ui`）公用组件。**业务应用（`apps/web-admin`、`apps/web-merchant`、`apps/desktop-agent`）源码严禁直接使用原生 `<button>`、`<input>`、`<select>`、`<option>`、`<textarea>` 标签**；若现有组件缺少变体或能力，必须先在 `packages/ui` 扩展后再使用（由 `scripts/check-constraints.mjs` L3 门禁强制拦截）。
- **代码命名去外部品牌化红线**：UI 与交互方案可借鉴外部优秀产品，但**严禁在代码标识符（组件名、类型名、函数名、变量名、文件名、Token）及源码注释中冠以任何第三方/竞品品牌标识（如 `Feishu*`、`Lark*`、`ChatGPT*`、`Notion*` 等）**，必须采用中立语义命名（如 `Button`、`Card`），由 `scripts/check-constraints.mjs` 门禁强制拦截。
- **核心逻辑必带测试、改动后强制真机验证与测试数据零残留**：`domain/` 纯函数、计费/状态机/权限/RLS 边界改动必须配套测试；**集成测试一律直连真实 PostgreSQL / Redis 中间件，严禁新增 `in-memory` 假库/假 Redis/假锁来替代真实中间件**，禁止为了跑通测试而 mock 掉核心业务不变量或数据库约束（外部付费三方 API 仍使用协议级 `mock` 适配器）。**每次后端/数据库/缓存相关代码改动完成后，AI Coding 必须主动使用本地真机环境（`docker-compose.yml` 默认连接：`TEST_DATABASE_URL="postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai"`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL="redis://localhost:6379/0"`）执行受影响模块的真实 PG + Redis 集成测试，禁止让 `describe.skipIf` 静默跳过；若真机中间件未启动或连不上，必须立刻向用户询问处理，严禁跳过真机验证直接结项。**
- **测试数据自清理红线（禁止污染本地开发库）**：**除用户明确要求造测试数据外，AI Coding 编写的所有真机集成测试与临时验证脚本，必须在 `afterAll` / `finally` 中按本次测试唯一标识（如 `tenantId`、`suffix`、`modelKey`、`profileKey`）彻底删除在本地共享 PostgreSQL 和 Redis 中产生的所有临时数据（含业务表、日志表、文件表、计费/积分表及 Redis 缓存 Key），并失效相关配置缓存，严禁遗留脏数据干扰用户日常开发与联调测试。**

## 4. AI 协作与决策提问规范

- **强制结构化交互提问（`ask_question`）**：在需求讨论、PRD 澄清、架构取舍、范围边界确认或任何需要用户做选择的场景下，**必须调用 `ask_question` 工具**向用户提问（除非是极简的是/否确认），严禁用大段纯文本列出问题让用户手动逐条回复。
- **提问必须自带详细上下文**：`ask_question` 的每个问题文案中，都必须内嵌清晰完整的上下文——包括**当前代码/架构现状、为什么需要做此决策、各选项的业务与技术影响**——并将推荐项置顶标注 `(Recommended)`，确保用户无需翻查代码或文档即可直接点选拍板。
