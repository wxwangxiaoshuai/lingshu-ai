# 多租户安全、双账本计费与 AI 韧性规范（05-saas-security-billing）

> 适用场景：租户/鉴权、订阅计费、DSH Agent Worker、异步队列与合规闸门开发。

## 1. 多租户绝对隔离

- 所有请求/Worker/Job 执行前必须构造不可变的 `TenantContext（tenantId, storeId, userId, entitlements）`，严禁业务函数绕过上下文直接透传裸 `tenantId` 字符串做特权查询。
- **管理端与商家端接口入口完全隔离**（详见 `01-architecture.md`）：严禁两端复用同一接口路径；两端必须区分接口入口，以便独立实施认证体系、权限校验、审计日志、限流、访问控制等安全策略，底层业务实现可复用。
- Redis Key 强制统一命名空间：`ls:{tenantId}:{module}:{entity}:{id}`；平台级全局 Key 显式使用 `ls:sys:{module}:{key}`，防止多租户缓存串数。
- 对象存储路径强制按租户物理隔离：`tenants/{tenantId}/{bizDomain}/{bizScene}/{yyyyMM}/{fileId}.{ext}`（经 `CosPaths.tenantObject` 构造），前端访问仅签发短时临时签名 URL（Presigned URL）。

## 2. 双账本计费与幂等防穿仓

- 算力积分（多 Bucket 优先级扣减）与通讯余额（独立实名账户）严格分离，严禁混扣。
- 所有扣费/入账/充值/Hold/Commit/Release/支付回调/线索交接/BullMQ 任务必须携带全局唯一的 `idempotency_key`，重放请求返回原结果，绝不重复扣费或重复发单。
- LLM 与高消耗工具调用必须先经 `metering-guard`（Redis Lua 原子预冻结 `Hold`），结束后按实耗 `Commit` 并退还差额 `Release`；超时未结算的 Hold 由 `job-worker` 定时回收。

## 3. 外部调用韧性与合规前置

- 所有 LLM、第三方 API、探针请求必须显式配置 **Timeout、最大重试次数（含指数退避）与熔断/降级策略**；Agent Loop 必须配置最大步数与单次预算上限，防止死循环刷爆成本。
- 所有对外发布内容、私域外发话术、外呼脚本在执行前必须强制经过 `compliance-guard`（广告法/平台违禁词 + 合规时段 + AI 标识策略），**禁止提供绕过合规闸门的后门开关**。
