# 架构与模块边界规范（01-architecture）

> 适用场景：技术方案设计（`my-create-design`）、模块拆分、后端服务与公共包实现。

## 1. 架构范式：战略 DDD + 战术轻量六边形

- **按业务域垂直切分**（`tenant`、`kyb`、`billing`、`session`、`lead`、`geo`、`desktop`），每个域内部高内聚，仅通过 `index.ts` 暴露公开接口。
- **跨域通信铁律**：模块 A 只能调用模块 B 导出的 Service 或订阅 Redis 领域事件，**严禁跨模块直接查询对方的数据库表或导入内部文件**。
- **模块内极简分层**（禁止无意义的四层对象拷贝）：
  - `routes/`（接入层）：仅负责路由、Zod 校验、注入 `TenantContext`、调用 Service、映射响应。禁止写业务逻辑。
  - `domain/`（纯领域层）：计费算价、状态机合法跃迁、合规规则等**纯函数**，零 I/O 依赖，100% 可单元测试。
  - `services/`（用例编排层）：事务协调、幂等控制、调用 Port、写业务日志。
  - `ports/` & `adapters/`（基础设施层）：通过 TS `interface` 抽象 DB/Redis/COS/LLM/KYB/支付/企微等外部能力，具体实现放 `adapters/`。

## 2. 显式工厂注入（拒绝重型 DI 框架）

- 禁止引入反射型 DI 容器（如 NestJS / InversifyJS / `reflect-metadata`）。
- 统一采用**显式工厂函数注入**，并在应用入口 `bootstrap.ts`（Composition Root）集中装配依赖：
  ```ts
  export function createKybService(deps: { repo: KybRepo; provider: KybProviderPort; logger: Logger }) {
    return { async submitVerification(ctx: TenantContext, input: SubmitKybInput) { /* ... */ } };
  }
  ```

## 3. 代码复用与无状态硬约束

- **复用优先**：新增任何通用能力前，先检索 `packages/shared`、`packages/ui` 与同域代码；被 ≥ 2 个 app 复用的逻辑必须下沉到 `packages/*`。
- **绝对无状态**：`apps/api`、`apps/agent-worker`、`apps/job-worker` 严禁在内存变量/单例中缓存跨请求的业务状态、登录态、限流计数或本地文件持久态；WSS 连接路由通过 Redis 广播协同，确保任意实例可随时重启与水平扩缩容。

## 4. 管理端与商家端接口入口完全隔离

- **入口完全隔离**：管理端（平台运营 / `web-admin`）与商家端（租户业务 / `web-merchant`）的接口入口必须完全隔离，使用明确区分的路由前缀/命名空间（如 `/api/v1/admin/*` 与 `/api/v1/merchant/*`）及独立的 `routes/` 注册与请求/响应契约；**严禁两端共用同一接口路径，或在同一接口内仅靠角色/参数分支区分调用方**。
- **底层实现复用**：两端相同的领域逻辑、用例编排与基础设施能力可复用同一 `domain/`、`services/`、`ports/`、`adapters/` 及 `packages/*` 实现，仅在接入层（`routes/`）保持严格分离。
- **独立权限与安全策略**：通过入口隔离，确保管理端与商家端能够独立挂载鉴权、RBAC/权限校验、租户隔离、限流、IP 访问控制、审计日志等安全策略，避免策略耦合与越权风险。
