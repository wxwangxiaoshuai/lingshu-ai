# Feature 938（P05 统一报价与计费快照）L4 代码评审报告

> 基线：`HEAD@643a260` + 当前工作区（24 个已改/删文件，11 个未跟踪新增文件） | 风险级别：**L4**（积分扣费与审批计费契约） | 评审日期：2026-12-20

[返回需求简报](../BRIEF.md) · [PRD](../spec/PRD.md) · [技术方案](../design/TECH_DESIGN.md) · [方案评审](design_review.md)

## 1. 总体结论

**通过（建议合并 / 结项）**（首轮评审为“修改后重新审查”，已于同日完成 P0-1/2/3 与 P1-1/2/3 修复并经独立复评通过，详见文末第 5 节复评记录）

- **核心生产代码整体质量良好**：三路独立只读评审一致确认，Feature 938 的统一报价契约、复用 `calculateUsageMetering`、有效期内限时锁价、清除 `50` 分硬编码兜底、历史快照核验、D2 套餐策略单源化与全量缓存回填、`agent_sessions` `FOR UPDATE` 行锁及多租户隔离防线均符合需求与设计意图；**未发现生产代码层面的 P0 阻断缺陷**。
- **阻断合并与结项的核心原因**：
  1. 用户要求复跑的两份 HITL 回归测试在真实 PG+Redis 上**双双失败**（各 1 项），根因为 938 接入 Redis 缓存与真实 PG 余额预检后，两份回归测试的夹具与缓存失效未同步适配；
  2. 新增真机集成测试 `billing-quote-temp-hire.pg-redis.integration.test.ts` 存在真实 TS 类型/API 签名错误（`requireTestEnv` 传参错误导致环境校验形同虚设、`createCatalogPricingStore` 未导入等）；
  3. 存在 3 项重要 P1 问题（`BLOCK_CREDIT_INSUFFICIENT` 重试幂等缺口、并发 `CANCELLED` 回冲失权无兜底补偿、NFR-02 结构化日志字段缺口）。

## 2. 独立评审阵容与实测证据

### 2.1 L4 三路独立只读评审（均基于 `HEAD@643a260` 工作区）

| 职责 | 执行者 | 结论 | 主要发现 |
|---|---|---|---|
| **业务契约与回归** | `code-review` (`b713a504...`) | 建议合并（0 P0 / 0 P1 / 4 P2） | FR-01~07 / BR-01~09 / AC-01~10 逐条核对通过；提出 4 条 P2 契约边界建议 |
| **多租户隔离、并发与恢复** | `code-review` (`92aea309...`) | 有条件通过（0 P0 / 2 P1 / 3 P2） | 隔离、行锁、缓存防污染、同口径预检均通过；提出 F-01（CANCELLED 回冲）、F-02（`BLOCK_CREDIT_INSUFFICIENT` 重试幂等）两项 P1 |
| **架构复用、性能与测试可信度** | `code-review` (`6ad5a5c8...`) | 修改后重审（3 P0 / 2 P1 / 2 P2） | 生产复用与性能良好；指出 3 个测试 P0 与日志/覆盖率 P1 |

> 评审工具边界：3 位独立子代理仅含只读文件权限，未执行命令；以下测试与静态门禁结果均由主评审在本地真机环境实际执行验证。

### 2.2 主评审已执行的验证命令与结果

| 检查项 | 命令摘要 | 结果 | 关键观察 |
|---|---|---|---|
| **静态门禁** | `pnpm check:constraints` | **通过（exit 0）** | SQL: 49, TS: 1433, UI: 588；`governance.test.mjs` 等 28/28 通过；2 条非阻断提示：`[P2] engine-prepare.ts:169`、`[R1] plan-agent-policy.ts:38` |
| **API 类型检查** | `pnpm --filter @lingshu/api exec tsc --noEmit` | **通过（exit 0）** | `tsconfig.json` 未包含 `test/`，未能拦截新增集成测试中的签名错误 |
| **938 新增真机测试** | `vitest run test/billing-quote-temp-hire.pg-redis.integration.test.ts`（注入真机 PG+Redis） | **通过（8/8，687ms）** | 运行时全绿，但 `requireTestEnv` 传参无效（见 P0-1） |
| **HITL 回归 1** | `vitest run test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts`（真机 PG+Redis） | **失败（7/8 passed, 1 failed）** | `AC-05 & CR-02` 抛 `当前套餐无权调用数字员工 vip_advisor_be3uw（AGENT_NOT_HIREABLE）`（`db-hitl-gate.ts:427`） |
| **HITL 回归 2** | `vitest run test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts`（真机 PG+Redis） | **失败（3/4 passed, 1 failed）** | `AC-04 / AC-05` 断言失败：`expected 'COMPLETED' to be 'HITL_SUSPENDED'`（第 724 行） |

## 3. 关键发现（主评审复核裁决后）

### P0（阻断合并与结项）

| ID | 位置 | 触发条件与机制 | 证据/归因 | 最小修复建议 |
|---|---|---|---|---|
| **P0-1** | [agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts:471-513](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts#L471-L513)、[L914-L980](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts#L914-L980) | **三重必挂**：① 第 914 行触发 `loadPlanAgentAccessPolicy` 写入 Redis `catalogCache`，第 940 行直写 `catalogPricingRepository.updateSku` 未清理缓存，导致第 948 行命中旧缓存报 403；② `tempHireGate` 已接真实 PG `creditQueryPort`（余额 0），而用例仅改内存变量 `creditBalancePoints`；③ `hitlService` 的 `mockPricingService` 缺 `getMeterVersionSnapshot` 且未注入 `creditQueryPort`，第 963/973 行必抛 `503 BILLING_QUOTE_UNAVAILABLE`。 | **已实测复现**（第 1 项失败）；938 新增适配遗漏 | ① 更新与还原 `PLAN_LITE` 后均失效 `catalogCache`；② 给 `tenantAId` 发放真实 PG 积分并在 `afterAll` 清理 `credit_*` 与门禁缓存；③ `hitlService` 注入真实 `pricingService` + `creditQueryPort`（或补齐 mock）。 |
| **P0-2** | [agent-hitl-presets-skills-replay.pg-redis.integration.test.ts:362-375](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts#L362-L375)、[L714-L724](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts#L714-L724) | `tempHireGate` 已接入真实 PG `creditQueryPort`，但 `tenantId` 未在 PG 发放积分。执行 `radar` 临雇时前置预检读到余额 `0 < 20`，返回 `BLOCK_CREDIT_INSUFFICIENT`（`turnEndReason: 'COMPLETED'`），导致第 724 行断言 `HITL_SUSPENDED` 失败。 | **已实测复现**；938 新增适配遗漏 | 在该用例前（或 `ensureSuiteReady`）经 `creditService.grantCredits` 发放 ≥ 临雇单价的积分，并在 `afterAll` 清理对应 `credit_*` 表与 Redis 键。 |
| **P0-3** | [billing-quote-temp-hire.pg-redis.integration.test.ts:51](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/billing-quote-temp-hire.pg-redis.integration.test.ts#L51)、[L174-L175](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/billing-quote-temp-hire.pg-redis.integration.test.ts#L174-L175)、[L235](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/billing-quote-temp-hire.pg-redis.integration.test.ts#L235) | 主审已核对 [test-env.ts:10-60](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/test-env.ts#L10-L60)：`requireTestEnv` 签名为 `{ database?, rls?, redis? }`，第 174 行误传 `{ dbUrl, redisUrl }` 导致环境校验完全失效；第 51 行引用未导入的 `createCatalogPricingStore`（因 Vitest 擦除类型未暴露）；`afterAll` 第 235/300 行未判空 `dbHandle`/`redisHandle`；第 298 行硬编码 Redis Key 前缀。 | **静态核实**（vitest 运行时 8/8 通过但 TS 契约错误）；938 新增 | 改为 `requireTestEnv({ database: true, redis: true })`、`typeof createPgCatalogPricingStore`、`afterAll` 加判空、复用 `RedisKeys` 清理缓存。 |

### P1（重要，建议修复后复评）

| ID | 位置 | 触发条件与机制 | 最小修复建议 |
|---|---|---|---|
| **P1-1** | [engine-prepare.ts:125-189](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-prepare.ts#L125-L189) | `BLOCK_CREDIT_INSUFFICIENT` 分支仅检查 `hasTurnEventType(..., 'user/message')`，未检查 `assistant/message` 或 `turn/end`。若 `commitMilestone` 成功后在 `engine.ts` 收尾抛错触发重试，会重复推流并追加双份 `assistant/message`（双充值卡）与双 `turn/end`。 | 同时检查 `alreadyHasTurnEnd = hasTurnEventType(..., 'turn/end')`，若已存在则直接返回结果，跳过重复 `pushEvent` / `emit*` / `commitMilestone`。 |
| **P1-2** | [agent-hitl.service.ts:789-795](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L789-L795) | `consumeDirect` 成功后若并发 `replacePendingAndCreate` 将审批单置 `CANCELLED`，第 790 行在幂等 `refundConsumption` 前执行了 `lease.checkpoint('remote')`；若此时租约恰好失权或 DB 瞬断，客户端收到报错通常不会重放 `CANCELLED` 单，导致孤儿扣费挂账且无后台对账兜底。 | 移除第 790 行非必要失权中断（`refundConsumption` 已由确定性幂等键 `hitl_temp_hire_cancel_refund:${approval.id}` 与账户行锁保护并发安全），并在失败日志打出告警标签供巡检；或后续补充 `CANCELLED` 孤儿扣费对账任务。 |
| **P1-3** | [billing-quote.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/billing-quote.service.ts#L58-L243)、[plan-agent-policy.ts:40-50](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/plan-agent-policy.ts#L40-L50)、[agent-hitl.service.ts:358-401](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L358-L401) | 多个报价失败、预检拦截、过期/缺快照拒检、策略 503 分支缺少 `traceId`/`tenantId`/`meterKey`/`quotedPoints` 结构化日志，未完整对齐 PRD NFR-02。 | 为报价服务入参增加可选 `logContext?: { traceId?; tenantId? }` 并在关键拦截分支补齐结构化 `warn`/`info` 日志。 |

### P2（非阻断建议）

1. [billing-quote.service.ts:139-144](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/billing-quote.service.ts#L139-L144)：`precheckBalanceForQuote` 中 `quote.quotedPoints ?? 0` 会将未来 `DYNAMIC_USAGE` 的 `null` 静默折算为 `0`，建议入口显式拦截 `quotedPoints === null`。
2. [billing-quote.service.ts:199-210](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/billing-quote.service.ts#L199-L210)：`verifyLockedQuoteForSettlement` 的 `catch` 将 DB 超时与版本不存在均映射为 `422 BILLING_QUOTE_INTEGRITY_FAILED`；建议仅对 `PRICING_VERSION_NOT_FOUND` 置 `null`（422），其余异常返 `503 BILLING_QUOTE_UNAVAILABLE`。
3. [agent-hitl.service.ts:295](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L295)：`isPlatformTest` 建议同步校验 `ctx.tenantId === PLATFORM_TENANT_ID` 作纵深防御；旧终态（非 `PENDING`）无 `billingQuote` 的审批单当前先返回 422 而非 409，可按需调整顺序。
4. [governance.mjs:195-212](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/scripts/constraints/governance.mjs#L195-L212)：B3 门禁可扩展支持块体箭头函数 `.catch(() => { return 50; })`，并将 `billing-quote.service.ts` 纳入 `inQuoteGuardScope`。
5. [app.ts:1302-1313](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/app.ts#L1302-L1313)：组合根未显式注入 `billingQuoteService`，目前靠 `agent-hitl.service.ts:339-347` 按请求隐式构造，建议在 `app.ts` 显式装配。
6. [billing-quote-temp-hire.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/billing-quote-temp-hire.pg-redis.integration.test.ts)：建议补齐 `CANCELLED` 自动回冲、`platformTestMode` 确认免扣、历史版本快照缺失/非 `ACTIVE` 以及 `FROZEN`/退款暂停预检用例（不阻断当前回归）。
7. [worker-app.ts:464-479](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/worker-app.ts#L464-L479)：`leadHandoffBus` 存量 `availablePoints: 0` stub（非 938 范围），留作独立技术债清理。

## 4. 待验证事项（修复后须复验）

1. 修复 P0-1/2/3 与 P1-1/2/3 后，注入真实 `TEST_DATABASE_URL`、`TEST_RLS_DATABASE_URL`、`TEST_REDIS_URL` 复跑：
   - `agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts`
   - `agent-hitl-presets-skills-replay.pg-redis.integration.test.ts`
   - `billing-quote-temp-hire.pg-redis.integration.test.ts`
2. 复跑 `pnpm check:constraints` 与受影响包单测（`billing-quote.test.ts`、`plan-agent-policy.test.ts`），确认零残留后方可结项提交。

## 5. 修复与独立复评记录（2026-12-20）

### 5.1 复评结论

**通过（建议合并 / 结项）**——独立只读复评子代理（`code-review` `7a22636c...`）逐项核实 P0-1/2/3 与 P1-1/2/3 全部闭环，未引入新的 P0/P1 缺陷。

### 5.2 修复项核对与复验结果

| 编号 | 状态 | 修复摘要 |
|---|---|---|
| **P0-1** | **已闭环** | [agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts)：`updateSku` 与 `finally` 还原后均调用 `catalogCache.invalidateSku`；通过 `creditService.grantCredits` 发放真实 PG 积分并在 `afterAll` 清理 `credit_*` 与 `RedisKeys.creditAvail`；`hitlService` 注入真实 `pricingService` + `creditQueryPort`。 |
| **P0-2** | **已闭环** | [agent-hitl-presets-skills-replay.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts)：装配真实 `tempHireCreditService` 发放 100 积分并在 `afterAll` 清理 `credit_*` 与 `RedisKeys.creditAvail`。 |
| **P0-3** | **已闭环** | [billing-quote-temp-hire.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/billing-quote-temp-hire.pg-redis.integration.test.ts)：修复为 `requireTestEnv({ database: true, redis: true })`、`ReturnType<typeof createPgCatalogPricingStore>`、`afterAll` 全面判空，并复用 `RedisKeys.creditAvail(tid)`。 |
| **P1-1** | **已闭环** | [engine-prepare.ts:126-139](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-prepare.ts#L126-L139)：`BLOCK_CREDIT_INSUFFICIENT` 先查 `alreadyHasTurnEnd`，命中即返回，避免重试双份 `assistant/message` 与 `turn/end`。 |
| **P1-2** | **已闭环** | [agent-hitl.service.ts:801-822](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L801-L822)：`cancelledDuringConsume` 分支移除 `lease.checkpoint('remote')`，`refundConsumption` 失败时输出带 `alert: 'TEMP_HIRE_CANCEL_REFUND_FAILED'` 的 `error` 日志并上抛。 |
| **P1-3** | **已闭环** | [billing-quote.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/billing-quote.service.ts)、[plan-agent-policy.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/core-domains/src/catalog-pricing/plan-agent-policy.ts)、[db-hitl-gate.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-hitl-gate.ts)、[agent-hitl.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts)：补齐 `traceId` / `tenantId` / `meterKey` / `rateCardVersion` / `quotedPoints` 结构化日志与 `logContext` 透传。 |

### 5.3 复验命令结果

- **构建**：`pnpm --filter @lingshu/core-domains --filter @lingshu/agent-runtime build` 通过（3.3s / 2.7s）
- **API 类型检查**：`pnpm --filter @lingshu/api exec tsc --noEmit` 通过（exit 0）
- **三份真机 PG+Redis 集成测试（串行 `--fileParallelism=false`）**：**3 passed (3)，20 passed (20)**（6.85s）
- **静态门禁**：`pnpm check:constraints` 通过（exit 0，28/28 门禁单测通过，UI 规范校验通过）
- **受影响单测**：`plan-agent-policy.test.ts`（4/4）、`billing-quote.test.ts`（11/11）通过

### 5.4 复评新增非阻断 P2 观察（已于结项前全部清理）

1. ~~[agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts:488-497](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/test/agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts#L488-L497) 中的 `mockPricingService` 已不再被引用，可后续顺手移除。~~ **已移除**（含未使用的 `type PricingService` 导入）。
2. ~~[agent-hitl.service.ts:413-428](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/agent/agent-hitl.service.ts#L413-L428)（重放已落账但状态为 `CANCELLED` 的审批单分支）仍保留 `lease.checkpoint('remote')` 且未包 `alert` 日志，可后续与 L801-822 对齐。~~ **已对齐**（移除 `lease.checkpoint('remote')` 并补充 `alert: 'TEMP_HIRE_CANCEL_REFUND_FAILED'` 日志与异常上抛）。
3. ~~`engine-prepare.ts` 新增的 `alreadyHasTurnEnd` 幂等重入分支可按需补一条专项单测。~~ **已补测**（[engine-prepare.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-prepare.test.ts)，2/2 通过）。

- 结项前复跑：`engine-prepare.test.ts`（2/2）、`agent-hitl-edge-cases-and-sse.pg-redis.integration.test.ts`（8/8）、`@lingshu/api tsc --noEmit` 与 `pnpm check:constraints`（28/28）全部通过。
