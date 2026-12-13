# 灵枢 AI（LingShu AI）总技术架构设计方案

> 本文档是灵枢 AI（Phase 1 ~ Phase 3）的**唯一权威总技术架构基准**，用于指导所有 SDD 技术方案设计（`my-create-design`）与编码实现。
> 配套可视化交互架构图：[system-technical-architecture.html](./system-technical-architecture.html)（打开「分层与多进程拓扑」可按 AI 对话、异步任务、线索交接或桌面发布高亮节点，并按顺序查看通信路径）

---

## 一、 总体架构范式与已拍板技术选型

### 1. 核心架构范式
- **代码组织**：**模块化单体 Monorepo（战略 DDD 垂直切分 + 战术轻量六边形 Ports/Adapters + 显式工厂注入）**，共享领域逻辑全部下沉到 `packages/*`，杜绝重型微服务拆库与分布式事务复杂度。
- **部署与扩缩容形态**：**多进程角色部署（Multi-Process Modular Monolith）**——`apps/api`、`apps/agent-worker`、`apps/job-worker` 独立打包、独立进程运行、**各自独立水平扩缩容**，实现 I/O 控制面、长耗时推理面、后台批处理面的彻底故障隔离。

### 2. 已拍板的底层技术选型

| 选型维度 | 最终拍板方案 | 核心理由 |
|---|---|---|
| **Web / API 框架** | **Fastify**（+ `pino` + `@fastify/websocket` + Zod） | Node 生态成熟、原生高性能结构化日志与 WSS/SSE 支持，插件封装天然契合模块化单体 |
| **内部通信（`api` ↔ `agent-worker`）** | **PostgreSQL 租约拉取调度 + Redis 轻量唤醒 & Session 双轨 SSE** | 消除纯 HTTP 推送丢单风险；PG `seq` 事实流永不过期追平 + Redis Pub/Sub 增量预览，支持跨实例崩溃自动接管与多端一致重连 |
| **鉴权体系** | **Web 端：HttpOnly Cookie + Redis Session**<br/>**桌面端：设备绑定凭证（`deviceId` + 签名 Token）** | 严格无状态、可强踢下线、抗 XSS；桌面端长连接独立鉴权与心跳续期 |
| **前端状态与流式层** | **TanStack Query + Zustand + Fetch ReadableStream SSE** | 服务端状态与局部 UI 状态解耦，原生支撑 ChatGPT 风格流式 A2UI 渲染 |
| **数据与存储底座** | **PostgreSQL 16 + pgvector（RLS）+ Redis 7 + 腾讯云 COS** | 逻辑外键 + RLS 多租户强隔离；Redis Lua 并发防穿仓；COS 归档 `SessionEvent` 与大素材 |

---

## 二、 10 大 DDD 业务域边界（Bounded Contexts）

> **跨域铁律**：模块间只能调用对方导出的公开 `Service` / `Port` 接口或通过 Redis 事件总线通信，**严禁跨业务域直接查询对方底层数据库表**。

| 业务域 | 归属位置 | 核心职责 | 对外核心事件 / 契约 | 阶段 |
|---|---|---|---|---|
| **1. Tenant & Auth** | `apps/api` + `packages/db` | 两级租户、多门店、RBAC 子账号、Session 鉴权、`TenantContext` | `tenant/created`、`store/updated` | Phase 1 |
| **2. Payment & Order Center** | `apps/api` + `apps/api/src/infra/payment` + `packages/db` | **业务无关**的独立商业化交易底座：`orders` / `payment_transactions` / `refund_orders` 1:N 三表模型（`FORCE RLS`）、价格三元组与明细快照；向下 `PaymentChannelRegistry` 多渠道可插拔（微信 `mock`/`prod` + `ZERO_AMOUNT`，支付宝/对公零改造扩展）；向上 `OrderFulfillmentRegistry` 按 `(bizDomain, bizType)` 动态注册履约；正交双状态机（`paymentStatus` × `fulfillmentStatus`）、极端双付隔离（`DUPLICATE_PAID`）、主动查单补单、超时自动关单与管理端原路退款闭环 | `OrderService`、`OrderFulfillmentRegistry`、`OrderQueryPort`（只读）、`PaymentChannelPort` | Phase 1 |
| **3. KYB & Onboarding** | `apps/api` | 独立企业实名认证（与商业订阅正交）：阿里云四要素、腾讯慧眼、2 次自动核验 + 人工复审，通过 `OrderQueryPort` 校验已付费防刷门槛；通用腾讯云 COS 租户隔离直传底座 | `kyb/approved`、`requireKyb` 门禁 | Phase 1 |
| **4. Billing & Metering** | `packages/billing` + `apps/api` | 四档套餐（含 `TRIAL_99` 首购体验）、同日对齐 Add-on、双账本、Redis Lua 防穿仓、毛利统计；向 `OrderFulfillmentRegistry` 注册订阅/加油包/通讯充值履约处理器 | `subscription/changed`、`entitlements/updated` | Phase 1 |
| **5. Agent Runtime & Handoff** | `apps/agent-worker` + `@lingshu/agent-runtime` | Durable Runtime 五层执行模型（PG 全量热状态 + 统一 Agent 执行账本 + 崩溃自动接管 + Brain–Hands 异步解耦 + 总管家多 Thread 委派），COS 仅作冷备份（详见 [durable-agent-runtime-architecture.md](./architecture/durable-agent-runtime-architecture.md)） | `lead/captured`、`hitl/requested`、`skill/proposed` | Phase 1 |
| **6. Compliance Guard** | `packages/compliance` | 广告法/平台词库 DFA + 语义复核、合规时段、AI 标识、一键改写 | 同步拦截接口（ToolPlane 执行前检查） | Phase 1 |
| **7. Growth & GEO** | `apps/job-worker` + `apps/api` | 追爆热点拆解、AIGC 素材、无官网 GEO 探针与托管名片页 | `content/ready`、`geo/probe-completed` | Phase 1 |
| **8. Desktop & Social RPA** | `apps/api (WSS)` + `desktop-agent` | 设备注册/心跳、指纹浏览器账号槽位、多平台发布指令与回传 | `desktop/task-dispatched`、`publish/completed` | Phase 1 |
| **9. CRM / CDP & 私域** | `apps/api` + `agent-worker` | 线索归因、企微 SCRM、评论区截流、AI 合同、外部 MCP 连接器 | `lead/qualified`、`customer/replied` | Phase 1~2 |
| **10. 实时语音与直播面** | 独立 `voice-gateway` / `live-worker` | AI 外呼（SIP/LiveKit/ASR/TTS）、AI 数字人直播弹幕互动 | 通过 Capability Seam 与事件总线热插拔 | Phase 2~3 |

---

## 三、 8 大基础工程设施与通信协议（SSOT：`packages/shared`）

### 1. 跨端 DTO 单一事实来源
所有 API 请求/响应、A2UI 卡片、Handoff 载荷、WSS 消息、错误码统一使用 **Zod** 定义在 `packages/shared/contracts`，各端直接复用推导类型与运行时校验器，严禁重复手写类型。

### 2. 前后端统一响应协议（`ApiResult<T>`）与静态构造原则
HTTP 状态码保持语义化（`200/201/400/401/403/404/409/422/429/500`），响应体统一返回 `ApiResult<T>`。
**基础数据结构统一约束**：`packages/shared` 中的所有基础协议结构（`ApiResult`、`PagedResult`、`CursorResult`、`AppError`、`SseEvent`、`WsMessage`）均采用 **「Type + 同名静态工厂方法」** 导出，业务层**禁止手写裸对象字面量拼装协议**，统一调用静态方法构造：

```ts
// 1. 统一响应结果
ApiResult.ok(data, traceId);                 // -> { ok: true, data, traceId, serverTime }
ApiResult.fail(appError, traceId);           // -> { ok: false, error: { ... }, traceId }

// 2. 双模式分页结果
PagedResult.of(items, { page, pageSize, total });
PagedResult.empty(page, pageSize);
CursorResult.of(items, nextCursor);
CursorResult.empty();

// 3. 实时帧与业务异常
SseEvent.textDelta(id, delta); / SseEvent.a2uiBlock(id, block); / SseEvent.error(id, appError);
WsMessage.create(type, payload, reqId); / WsMessage.ack(reqId); / WsMessage.error(reqId, appError);
AppError.validation(fieldErrors); / AppError.unauthorized(); / AppError.insufficientCredits(detail);
```

### 3. 统一分页、排序与筛选协议（双模式）
- **Offset 分页（`PagedResult<T>`，管理端轻表格/低频列表）**：
  - 入参：`page`（默认 1）、`pageSize`（默认 20，最大 100）、`sortBy?`、`sortOrder?: 'asc' | 'desc'`
  - 出参：`{ items: T[], pagination: { page, pageSize, total, totalPages, hasMore } }`
- **Cursor 游标分页（`CursorResult<T>`，对话流 / `SessionEvent` / 线索流 / 通知流）**：
  - 入参：`cursor?`、`limit`（默认 20，最大 100）
  - 出参：`{ items: T[], nextCursor: string | null, hasMore: boolean }`

### 4. 标准请求头与幂等协议
- `X-Trace-Id`：全链路追踪 ID（入口缺省自动生成并透传至 `pino` 日志、下游 HTTP、Redis Stream、BullMQ）。
- `X-Store-Id`：多门店切换上下文标识。
- `Idempotency-Key`：所有写操作（支付、扣费、派发任务、创建订单、交接线索）强制幂等防重放。
- `X-Client-Version`：Web 与桌面端版本号，用于灰度控制与桌面端最低版本拦截。

### 5. 统一文件直传协议（COS Presign Direct Upload）
严禁大文件经 `apps/api` 内存中转。统一 2 步直传：`POST /api/v1/assets/presign`（校验文件类型/大小/租户配额 → 返回 COS 临时签名 URL + `assetId`）→ 客户端直传腾讯云 COS → `POST /api/v1/assets/:id/confirm` 落库。

### 6. 统一实时通信协议（`SseEvent` & `WsMessage`）
- **SSE 事件流（`SseEvent`）**：统一 `id`（Redis Stream ID，支持 `Last-Event-ID` 断线续流）+ `event`（`step.update` | `text.delta` | `a2ui.block` | `done` | `error`）+ `data`（JSON）。
- **WSS 桌面消息（`WsMessage<T>`）**：统一 `{ type, reqId, ts, payload }`，内建心跳 `ping/pong`（30s）、指令 `ack` 确认与 `error` 错误帧。

### 7. 健康探针与环境变量 Fail-Fast 校验
- 所有服务端进程暴露 `GET /healthz`（Liveness，零外部依赖）与 `GET /readyz`（Readiness，探测 PG/Redis/COS 连通性），保障无损滚动发布与自动扩缩容。
- 服务启动时通过 Zod 强校验全部环境变量，缺项或格式非法立即 Fail-Fast 退出。

### 8. 敏感操作审计日志与 API 版本协议
- 登录、订单创建/支付/双付告警/冲突处置/原路退款、KYB 审核、人工调账、计价倍率变更、解绑账号、L2 审批决策统一记录 `audit_logs`（`actor / tenantId / action / before / after / traceId / ip`）。
- 全部 REST API 统一 `/api/v1/...` 版本前缀并强制三域物理隔离（`/api/v1/merchant/*`、`/api/v1/admin/*`、`/api/v1/public/*`），保障安全边界与桌面端多版本平滑演进。

---

## 四、 全局统一异常处理与优雅停机机制

### 1. 分域错误码规范（`packages/shared/errors`）
所有可预期业务异常继承 `AppError`，按域分段：`AUTH_*`、`TENANT_*`、`ORDER_*`、`PAYMENT_*`、`KYB_*`、`BILLING_*`、`COMPLIANCE_*`、`AGENT_*`、`DESKTOP_*`、`VALIDATION_*`、`SYS_*`。

### 2. 严格区分两类异常
- **业务可预期异常（`AppError` / Zod 校验错误）**：记 `info` / `warn` 结构化日志，返回可读中文 `message` 与前端可执行的恢复 `action`。
- **未预期系统异常（DB 断连、第三方 500、未捕获 Bug）**：记 `error` 级日志（含完整堆栈、`traceId`、`tenantId`）并触发告警，**对外严格脱敏统一返回 `SYS_INTERNAL_ERROR`（严禁泄露 SQL、表名、堆栈）**。

### 3. 四大通道统一异常出口

| 通道 | 异常处理机制 | 前端 / 调用方消费行为 |
|---|---|---|
| **HTTP REST** | Fastify 全局 `setErrorHandler` 拦截并序列化 `ApiErrorResult` | 拦截器按 `code`/`action` 自动分流（跳登录 / 弹充值 / Top Banner / Toast） |
| **SSE 流式通道** | 流开启后捕获异常，通过 `event: error` 下发结构化 `ApiErrorResult.error` | 对话流原位渲染 A2UI 错误/引导卡（如余额不足充值卡 / 合规一键改写），不白屏 |
| **WSS 桌面通道** | 返回 `{ type: 'error', reqId, code, message, retryable }` | 指数退避重连，失败任务回滚状态并通知商家端 |
| **BullMQ 队列** | `retryable: true` 指数退避重试；`retryable: false` 直接入死信队列（DLQ） | 立即触发预冻结 Hold 释放并记录失败原因，严禁死循环空耗算力 |

### 4. 进程级兜底与优雅停机（Graceful Shutdown）
所有 Node 进程统一监听 `SIGTERM`、`SIGINT`、`uncaughtException`、`unhandledRejection`：
1. 立即将 `/readyz` 置为不就绪，停止接收新流量；
2. 等待在途 HTTP 请求与计费 `Commit/Release` 完成（宽限超时 15s）；
3. 刷盘 `pino` 异步日志队列，关闭 PG / Redis 连接池后安全退出，杜绝半截扣费与僵尸 Hold。

---

## 五、 扩展性、稳定性与持续迭代保障机制

1. **高扩展性**：租户权益通过 `TenantContext.entitlements` 注入，Preset、Skill 与记忆通过运行时端口装配；外部通道（LLM/KYB/支付/COS/企微/专线）100% 经 Port/Adapter 隔离；Phase 2/3 重能力（外呼/直播）作为独立进程经事件总线热插拔。
2. **高稳定性**：全服务无状态 + 多进程故障域隔离 + Redis Lua 防穿仓 + 单租户日耗 5 倍熔断 + 四层多租户隔离（`TenantContext` / PG RLS / Redis 前缀 / COS 租户路径）。
3. **持续迭代**：`packages/shared` SSOT 契约 + `SessionEvent` COS 全量回放与沙箱 Fork + `Session → Skill` 热加载数据飞轮 + `my-ai-infra` SDD 与 L3 CI 静态门禁。
