# Feature 937 技术方案评审报告

> Feature：937（P07 外部调用与异步任务恢复） | 风险等级：L4（3 位独立评审者） | 代码基线：`main@950650b` | 有效需求源：[PRD](../spec/PRD.md) | 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) | **最终结论：通过（3/3 独立复评通过）**

[返回需求简报](../BRIEF.md)

## 1. 评审元信息与角色分工

| 独立评审者 | 承担职责 | 首轮结论 | 复评结论 |
|---|---|---|---|
| Reviewer 1（`architecture-review` / `9422787e`） | 业务契约与回归 | 需要修改（2 P0 / 3 P1 / 2 P2） | **通过** |
| Reviewer 2（`architecture-review` / `5185eb49`） | 隔离、并发与异常恢复 | 需要修改（3 P0 / 3 P1 / 3 P2） | **通过** |
| Reviewer 3（`architecture-review` / `cae61b0b`） | 架构复用、性能与测试可信度 | 需要修改（1 P0 / 4 P1 / 1 P2） | **通过** |

## 2. 首轮评审发现汇总与复评闭环

| 编号 | 级别 | 来源 | 核心问题与证据 | 修订动作（已落入 `TECH_DESIGN.md`） | 复评状态 |
|---|---|---|---|---|---|
| DR-01 | **P0** | R1-C1 / R2-P1-3 | 全局修改 `error-classifier.ts` 兜底 `retryable: false` 会误杀异步查单并回归同步/流式切备；本地错误若在 `isTimeout` 后判断会被误判为上游超时。 | 按 `phase`（`POST_RECEIPT_PERSIST` / `DISPATCH` / `POLL` / `DEFAULT`）精确分流，本地错误检测前置至 `isTimeout` 前，扩展传输瞬断正则，`DEFAULT` 保持原语义零回归。 | **已闭环通过** |
| DR-02 | **P0** | R1-C2 / R2-P0-1 | 已 `bindModelDispatch` 的 Hold 调裸 `releaseHold` 会被 995 `pendingFee` 24h 静默拦截停在 `HELD`；先终态后释冻若失败会永久卡冻。 | 明确拒绝切备与管理员裁决强制走 `releaseConfirmedFailure`（严格 `actionId = "${jobId}:${attempt}"`），`model-billing.adapter.ts` 兼容 `RELEASED/EXPIRED`，管理员裁决改为锁内先释冻后落终态。 | **已闭环通过** |
| DR-03 | **P0** | R2-P0-2 | `settleCommit` 后写 `settlement` 失败，重跑时 `deferred` 同步协议（`image_openai`/`speech.tts`）重入 `claimDeferred` 陷入死循环至 `TIMEOUT`。 | `transferAssetsAndModerate` 后、`settleCommit` 前原子落库 `outputFilesJson/resultJson/usageJson` 及 `completedSteps: ['TRANSFERRED']`，重跑命中 `TRANSFERRED` 直接跳过外调与转存、幂等重放 `settleCommit`。 | **已闭环通过** |
| DR-04 | **P0** | R2-P0-3 | 巡检分支 2a 无锁无重读；并发恢复后重试误抛 409；误伤 `deferred` 同步协议（未外调不应设 `dispatchUnresolved` 且应保持 `phase: 'READY'`）。 | 巡检分支 2a 强制获取 `model_async_poll:${job.id}` 锁并重读；重试返 `null` 时复查最新行防误抛 409；`deferred === true` 明确分流不进 Redis 暂存箱。 | **已闭环通过** |
| DR-05 | **P0** | R3-P0-1 / R1-C3 | `recovery-scan.job` 仅复核 `status = 'REVIEW'` 案件，管理员裁决未推进 `REQUEST_REVIEW` 导致 AC-07 闭环断裂。 | 管理端裁决服务层落库后自动对关联 `OPEN/ASSIGNED` 案件调用 `recoveryRepository.command(..., REQUEST_REVIEW)`，随后 `recovery-scan.job` 自动核验关闭。 | **已闭环通过** |
| DR-06 | **P1** | R3-P1-1 | `TIMEOUT` 历史表扫 JSONB 无匹配索引将全表扫描。 | 新增极稀疏部分索引迁移 `0049_model_async_recovery_index.sql`（`idx_majob_recovery_pending`，零物理外键，含复评 P2 收紧 `status IN ('PENDING', 'RUNNING', 'TIMEOUT')`）。 | **已闭环通过** |
| DR-07 | **P1** | R3-P1-2 | `@lingshu/shared/src/external-operation.ts` 混入模型私有字段，后续域无法复用。 | 精简 `ExternalOperationSettlement` 为通用字段，改为泛型 `ExternalOperationReceiptEnvelope<TPayload>`，模型特化字段下沉至 `@lingshu/model-runtime`。 | **已闭环通过** |
| DR-08 | **P1** | R1-C4 | 管理员裁决路由、权限点、SSOT Schema 与 952 `evidenceRef` 正则不一致。 | 修正为 `POST /api/v1/admin/model-gateway/async-jobs/:jobId/resolve-unknown`、`admin.model_gateway.manage`、`ResolveUnknownDispatchCommandSchema`（`evidenceRef: /^[\w:.-]{3,160}$/`）与审计动作名。 | **已闭环通过** |
| DR-09 | **P1** | R1-C5 / R2-P1-1 | 迟到成功存在 `recovery_cases` 双写冲突与 `PlatformTx/TenantTx` 混用；Webhook 未短路终态。 | 统一由 `recovery-scan.job` 登记 `MODEL_ASYNC_LATE_SUCCESS`，`processAsyncPollTick` 仅在 `TenantTx` 调 `recordLateOutcome`；Webhook 路由对终态及已有 `lateOutcome` 直接 200 短路。 | **已闭环通过** |
| DR-10 | **P1** | R2-P1-2 | `recovery-audit` 漏扫 `RUNNING/TIMEOUT + SENDING` 崩溃作业。 | 扫描与 `isAnomalyStillPresent`（强制 `tenantWhere`）统一覆盖 `phase IN ('SENDING', 'UNKNOWN')` 及 `dispatch_state IS NULL`。 | **已闭环通过** |
| DR-11 | **P1** | R3-P1-3/P1-4 / R1-C7 | 静态门禁 `E1` 在纯 AST 下存在误报；T6 缺少受控故障注入方式与全量零残留清理清单。 | `E1` 收敛为 3 条纯 AST 0 误报规则；T6 明确 `vi.spyOn` 注入真实 PG SQLSTATE 错误、补齐 3 个 P0 反例及 PG 12 表 + Redis 5 类键零残留清理清单。 | **已闭环通过** |
| DR-12 | **P2** | R1/R2/R3-P2 | 片段缺 `maxLifetimeSec`/`JSON.parse` 防护/全字段回填、`ATTACH_RECEIPT` 顺延 `expiresAt`、`executeSyncImageWithPlanAFailover` 备渠道复用。 | 全部采纳并写入 `TECH_DESIGN.md`。 | **已闭环通过** |

## 3. 实施期注意事项（复评附带提醒，非阻断）

1. `processAsyncPollTick` 查单捕获异常处（`async-job-engine.ts:428`）显式传入第 3 参数 `'POLL'`；
2. 链路 C 短路重放（`TRANSFERRING + TRANSFERRED`）实现时与正常路径共用结算 helper，覆盖 `CREDIT_HOLD_COMMIT` / `AGGREGATED_SUB_CALL` / `COST_ONLY` 三种 `billingMode`；
3. 裁决联动 `recoveryRepository.command` 时，命令对象传入 `tenantId` 以满足 `recovery.repository.ts:124` 的租户一致校验。
