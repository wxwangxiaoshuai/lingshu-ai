# Feature 898 代码审查记录（Code Review）

- **最终合并结论**：`APPROVE`（0 P0 / 0 P1，首轮 3 P1 + 3 P2 已全部闭环并经全量构建、静态门禁与真机 PG 16 + Redis 7 集成回归验证通过）

## 首轮独立代码审查发现与闭环

| 编号 | 级别 | 位置与问题 | 修复与闭环验证 |
|---|---|---|---|
| **CR-01** | **P1** | `runtime-pipeline.ts:310,772` 失败路径与 `stream-pipeline.ts:394` 成功路径观测日志漏调 `redactPayload` | 已将 `runtime-pipeline.ts` 顶部 `redactedReq` 统一过 `redactPayload`（同时覆盖成功与失败路径），`stream-pipeline.ts` 成功路径 `redactedResponseBody` 改调 `redactPayload(fullText)` |
| **CR-02** | **P1** | `engine-prepare.ts:828-843` 将 `mergedPreMountConnectors` 误作 `allowedIds` 传给 `resolveConnectorTools`，致按 `slug` 声明的连接器被滤除且绕过 `selectedConnectorIds: []` 单轮屏蔽 | 已增加 `isConnectorsExplicitlyDisabled` 拦截，并将原始 `input.selectedConnectorIds` 作为 `allowedIds` 透传 |
| **CR-03** | **P1** | `model-runtime/src/domain/ssrf-guard.ts:109-111` `fetchSafeRemoteMediaStream` 自定义 `lookup` 未兼容 Node 24 `options.all === true` | 已按 `options?.all === true` 返回 `LookupAddress[]` 数组签名 |
| **CR-04** | **P2** | `async-job-engine.ts` 遗漏 `PLATFORM_WAIVED` 的 `parentBizKey` 归因；`releaseStuckHoldPlatform` 未结合 `dispatchState.attempt` 构造 `actionId` | 已补齐 `PLATFORM_WAIVED` 写入 `billingContext.reason`，并按 `dispatchState.attempt` 构造精确 `actionId` |
| **CR-05** | **P2** | `ssrf-ip.ts` `parseSegment` 在 `::` 左侧段允许点分 IPv4 致 `'1.2.3.4::1'` 未 Fail-Close | 已限制仅无 `::` 或 `::` 右侧尾段允许点分 IPv4，并新增 `ssrf-ip.test.ts` 断言通过 |
| **CR-06** | **P2** | T-06 超大服务（`runtime-bridge.service.ts` / `model-gateway.service.ts`）剩余拆分与 `PricingService.listActiveMeters()` 缓存接入 | 本期已落地 `connector-sandbox.helpers.ts` 抽离、`catalog-pricing.cache` 双 Key 版本号 Lua 及核心安全/计费/技能闭环；剩余纯内部体量拆分项记为后续演进项，不影响 AC-01 ~ AC-06 正确性与安全承诺 |

## 最终验证证据

- **构建与静态门禁**：`@lingshu/shared`、`@lingshu/billing`、`@lingshu/db`、`@lingshu/core-domains`、`@lingshu/capability-hub`、`@lingshu/model-runtime`、`@lingshu/agent-runtime`、`@lingshu/api`、`@lingshu/agent-worker` 全部构建 0 报错；`pnpm check:constraints` 30/30 + UI 规范校验全部通过（退出码 0）。
- **单测与本地真机 PG 16 + Redis 7 集成测试（退出码 0，零脏数据残留）**：
  - `@lingshu/shared` `ssrf-ip.test.ts`：3/3
  - `@lingshu/capability-hub`（`domain-security` + `hardening-898` + `capability.pg-redis` + `capability-billing-oauth.pg-redis`）：22/22
  - `@lingshu/model-runtime`（`media-metering-ssrf` + `capability-introspector` 真机 Redis + `runtime-pipeline`）：36/36
  - `@lingshu/agent-runtime` `engine-prepare.test.ts`：5/5
  - `@lingshu/agent-worker`（`open-web.pack.test.ts` + `open-media.pack.test.ts`）：7/7
  - `@lingshu/api`（`catalog-pricing.pg-redis` 6/6 + `model-gateway.pg-redis` 5/5 + `official-kb-mount-and-industry-skills.pg-redis` 4/4）：15/15
