# Feature 937 代码评审报告

> Feature：937（P07 外部调用与异步任务恢复，含 D18/D23 一并清零） | 风险等级：L4（3 位独立评审者） | 代码基线：`main@950650b` | 有效需求源：[PRD](../spec/PRD.md) | **最终结论：通过（3/3 独立复评通过）**

[返回需求简报](../BRIEF.md) · [方案评审报告](design_review.md)

## 1. 评审元信息与角色分工

| 独立评审者 | 承担职责 | 首轮结论 | 复评结论 |
|---|---|---|---|
| Reviewer 1（`code-review` / `52be8201`） | 业务契约与回归 | 需要修改（2 P1 / 3 P2） | **通过** |
| Reviewer 2（`code-review` / `1752e931`） | 隔离、并发与异常恢复 | 需要修改（5 P1 / 4 P2） | **通过** |
| Reviewer 3（`code-review` / `18b38423`） | 架构复用、性能与测试可信度 | 需要修改（5 P1 / 4 P2） | **通过** |

## 2. 首轮发现与复评闭环

| 编号 | 级别 | 来源 | 问题摘要 | 修复动作 | 复评状态 |
|---|---|---|---|---|---|
| CR-01 | **P1** | R1-P1-1 / R2-P1-4 | `listPendingSettlementDocumentsPlatform` 仅扫 `READY`，漏掉 `REJECTED_UNSAFE`（D18 补结断链）。 | `packages/db/src/repositories/kb-document.repository.ts:768` 改为 `inArray(kbDocuments.status, ['READY', 'REJECTED_UNSAFE'])`。 | **已闭环通过** |
| CR-02 | **P1** | R1-P1-2 | `resolveUnknownAsyncJob` 三事务非原子，并发 `ASSIGN` 冲突可能跳过 `writeAudit`。 | `model-gateway-observability.helpers.ts:787-830` 将 `REQUEST_REVIEW` 联动包裹双层 `try/catch` 受控降级并记录 `failedReviewCaseIds`，确保主裁决审计必落盘。 | **已闭环通过** |
| CR-03 | **P1** | R2-P1-1 | `persistedTransfer` / `persistedSettlement` CAS 返回 `null` 后仍伪造内存对象继续结算/落终态。 | `async-job-engine.ts` 在 `saveProgressPatchPlatform` 前补 `lockHandle.checkpoint('remote')`，`if (!persistedTransfer) return;` / `if (!persistedSettlement) return;`。 | **已闭环通过** |
| CR-04 | **P1** | R2-P1-2 | `resolveUnknownDispatchPlatform` 可重复裁决 `TIMEOUT + lateOutcome` 覆写 `manualResolution`。 | 服务层拦截 `ds?.manualResolution` 抛 409 并补 `checkpoint('remote')`；仓储 SQL 追加 `dispatch_state->'manualResolution' IS NULL`。 | **已闭环通过** |
| CR-05 | **P1** | R2-P1-3 | 备渠道 `dashscope_image_async`（`RUNNING`）回执暂存 Redis 后无法被自动恢复。 | 扩展 `recoverUnresolvedDispatch`、`listUnresolvedDispatchJobsPlatform` 与 `processAsyncPollTick` 支持 `RUNNING && !vendorTaskId` 从 Redis 拾取回执，并校验 `parsed.attempt`。 | **已闭环通过** |
| CR-06 | **P1** | R2-P1-5 | `oauth21.service.ts` 拒绝分支与 `cancelAuthRequest` 在 `markTerminalIfPending` 返 `null` 时仍发 `signalTurn`。 | 两处均增加 `if (!denied/updated) return { ..., signal: null }` 早返回。 | **已闭环通过** |
| CR-07 | **P1** | R3-P1-1 / R3-P1-2 | 门禁 `E1` 受同文件 `claimDispatch` 掩盖存在假绿，且漏查 `phase === 'DISPATCH'` 分支。 | `governance.mjs` 改用 AST 精确检查 `transitionStatusPlatform` 方法体、同一对象字面量属性及 `DISPATCH` 分支；`governance.test.mjs` 补充含 `claimDispatch` 干扰项的反例。 | **已闭环通过** |
| CR-08 | **P1** | R3-P1-3/4/5 | 真机集成测试缺 AC-03、AC-05、AC-07 其余两态与清理完整性。 | `external-operation-recovery.pg-redis.integration.test.ts` 补齐 AC-03（无回执转 `UNKNOWN` + `cancelJob` 不释冻）、AC-05（`TRANSFERRED+COMMITTED` 短路不双扣）、AC-07（`ATTACH_RECEIPT` 顺延 `expiresAt`、`MANUAL_CLOSE` 禁重复裁决 409）及 `pricing_meter_versions` 清理与 `finally` 关闭连接。 | **已闭环通过** |

## 3. 实际验证证据

- `pnpm check:constraints`（含新增强化门禁 `E1`，29/29 门禁单测）：**通过**
- 7 包构建（`shared` / `db` / `model-runtime` / `kb` / `capability-hub` / `api` / `job-worker`）：**全部通过**
- DB 迁移 `0049_model_async_recovery_index.sql`：**真机 PG 16 执行通过**
- `@lingshu/model-runtime` 单测（含新增 `error-classifier.test.ts` 7/7）：**18/18 文件、100/100 通过**
- `apps/api` `external-operation-recovery.pg-redis.integration.test.ts`（真机 PG+Redis）：**6/6 通过**
- `apps/api` `model-async-media-speech.pg-redis.integration.test.ts`（真机 PG+Redis）：**16/16 通过**
- `packages/capability-hub` 测试（真机 PG+Redis）：**3/3 文件、19/19 通过**
- `apps/job-worker` `kb-ingest-credit` + `recovery-scan` 测试（真机 PG+Redis）：**2/2 文件、3/3 通过**
- 测试数据残留核验：`remaining_937_tenants: 0`（零脏数据残留）
