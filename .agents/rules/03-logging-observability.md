# 日志与可观测性规范（03-logging-observability）

> 适用场景：后端路由、Service、Worker、Agent Runtime 生命周期插件与第三方 Adapter 开发。

## 1. 结构化日志标准

- 统一使用 `packages/shared` 导出的结构化 Logger（基于 `pino`），**严禁在业务代码中使用 `console.log` / `console.error`**。
- 日志必须为结构化 JSON，上下文对象在前、简洁中文/语义化消息在后：
  ```ts
  logger.info({ orderId, amountMicros, durationMs }, '订阅支付回调入账成功');
  ```
- 请求/任务入口通过 `logger.child({ traceId, tenantId, storeId, userId, sessionId })` 创建子 Logger 并沿调用链透传，确保同一链路全量日志可一键检索。

## 2. 必须打日志的 5 个关键位置

1. **入口与出口**：HTTP/WSS/BullMQ/Agent Turn 入口与结束（含 `durationMs` 与结果状态）。
2. **外部 I/O 边界**：调用 LLM 网关、腾讯云 COS、阿里云/腾讯 KYB、微信支付、企微、桌面端指令下发的耗时与失败详情。
3. **核心状态机跃迁**：订阅状态变更、KYB 审核流转、HITL L1/L2 审批决策、跨 Agent 线索交接（Handoff）。
4. **资金与计费动作**：所有积分 `Hold / Commit / Release`、通讯余额扣减、幂等命中跳过。
5. **异常捕获边界**：全局错误中间件与异步任务失败重试点（必须附带 `err` 序列化对象）。

## 3. 级别规范与敏感信息脱敏

- **级别分工**：`debug`（开发排障细节）、`info`（关键业务里程碑）、`warn`（可恢复异常/重试/降级/限流）、`error`（需人工介入的系统故障或资金异常）。
- **脱敏红线**：Logger 必须全局启用 `redact`；严禁打印 API Key、Authorization/Cookie、手机号明文、身份证/营业执照号、银行卡号及客户私域聊天原文。
