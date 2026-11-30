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
