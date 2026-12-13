# Feature 963 技术方案评审报告（Design Review）

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md)
> 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-13 初版定稿） | 核验代码基线：`main@c24593e`
> 评审轮次：第 2 轮复评（2026-12-13） | 历史轮次：第 1 轮初评（2026-12-13，结论：需要修改）

---

## 1. 总体结论（第 2 轮复评）

- **评审结论**：**通过**（上一轮 **4 项 P0、3 项 P1、2 项 P2 全部闭环**；无新增 P0/P1 阻断项，附 2 项实现期 P2 细节提醒）
- **复评依据**：
  - 对照修订后的 `TECH_DESIGN.md`、`CODE_DESIGN.md` 以及真实源码（`packages/model-runtime/src/core/{stream-pipeline,runtime-pipeline}.ts`、`packages/agent-runtime/src/core/{tool-plane,step-loop,engine,engine-prepare}.ts`、`apps/web-merchant`），逐项核验了所有修改：
    1. **D7 / P0-1**：`model_invocation_logs` 新增明文 `request_payload_json` / `response_payload_json` 与 `(tenant_id, idempotency_key)` 索引，`stream-pipeline.ts` 实际持有完整 `fullText` / `reasoningText` / `toolCalls` / `parsedObject` 与 `req.idempotencyKey`，改为在 `yield finish` 前 `await` 容错落盘具备完整实现基础，恢复步骤 3 可 100% 精确还原 `assistantResult` 且不重复调模型。
    2. **P0-2**：步骤 4.5 明确同一步 `LLM_STEP` 与派生 `TOOL_CALL` 共享 `step_seq`，补齐纯文本 `ALREADY_COMPLETED` 直接收口与 `RESUME_PENDING_TOOLS` 补齐缺失工具分支，且已落 `tool/result(ok=false)` 的失败工具按 `appliedAtEventSeq !== null` 正确计入已收敛集合，彻底消除 LLM 400 `tool_call_id mismatch` 与多余 LLM 调用。
    3. **D6 / P0-3**：`ToolPlane` 在步骤 ⑧ `holdCredits` 之后、步骤 ⑨ `spec.execute()` 之前精确织入 `onBeforeExecute`（失败/Fencing 失配即释放 fresh Hold），并将 Hold/Commit/Release 幂等键统一升级为 `executionId` 级，同时在注册期 Fail-Fast 拦截写工具误配 `SAFE_RETRY`。
    4. **P0-4**：`intakeMessage` 中 `appendSegmentToQueuedTurnConditional` 与 `sealQueuedTurnConditional` 强制带 `WHERE tenant_id = $1 AND id = $2 AND status = 'QUEUED' AND coalesce_sealed = false RETURNING *`，0 行降级开新 Turn，单向锁序无死锁且彻底消除防抖窗口到期并发丢消息竞态。
    5. **P1-1 ~ P1-3 & P2-1 ~ P2-2**：`apps/web-merchant` 最小编译适配范围与全仓 grep 命中（3 个文件）完全吻合；`agent_runs.idempotency_key` 接管唯一键与 Drizzle `sql` 参数化绑定已明确；冷归档 Spill 指针保留、`event_count = last_event_seq` 同步、`toLingshuSessionEvent()` 收口、`headless-launcher.ts` 改造与 `COALESCE_NEXT` 20 条扫描窗口均已落实。
- **审查范围与未覆盖说明**：
  - 本轮复评覆盖全部 9 项历史发现的闭环核验及新修订引入的边界推演；不涉及前端 UI 视觉/DOM 变更（`apps/web-merchant` 仅做 3 个文件的类型编译对齐，未触碰 UI 组件或样式）。

---

## 2. 历史发现复核台账（第 1 轮 → 第 2 轮）

| 编号 | 原级别 | 涉及位置 | 第 1 轮问题摘要 | 第 2 轮复核状态与证据 |
|---|---|---|---|---|
| **P0-1** | P0 阻断 | `TECH_DESIGN.md` D7 / §2.1.1 / §2.3.4<br>`CODE_DESIGN.md` §1.1 / §5 | `model_invocation_logs` 仅存脱敏纯文本、无 `toolCalls` 且无幂等键索引 | **已解决（按用户决策 D7 闭环）**：`0021` 迁移新增 `request_payload_json`、`response_payload_json` 与 `idx_minv_tenant_idem (tenant_id, idempotency_key)`；`stream-pipeline.ts` 在 `yield finish` 前 `await` 写入完整明文结果（实查 L238-368 字段完备），30 天随正文定期清理。 |
| **P0-2** | P0 阻断 | `TECH_DESIGN.md` §2.1.2 步骤 4<br>`CODE_DESIGN.md` §5（L749-782） | 恢复步骤 5 未处理 pending `toolCalls` 补齐与纯文本终态收口 | **已解决**：新增步骤 4.5 尾部协议收敛，明确同步共享 `step_seq`；空 `toolCalls` 返回 `ALREADY_COMPLETED`，缺失工具返回 `RESUME_PENDING_TOOLS` 先补齐再推进 `stepSeq + 1`。 |
| **P0-3** | P0 阻断 | `TECH_DESIGN.md` D6 / §2.3.4<br>`CODE_DESIGN.md` §5（L884-925） | `ToolPlane` 缺少步骤 ⑧→⑨ 间 `onBeforeExecute` 织入且计费幂等键绑定 `runId` | **已解决**：扩展 `executionId`、`existingBillingHoldId`、`onBeforeExecute`（步骤 ⑧.5 落盘 `TOOL_CALL(DISPATCHED, billingHoldId)`，异常立即释放 fresh Hold），计费幂等键升级为 `tool_hold/commit/release:${executionId}`，写工具注册期 Fail-Fast。 |
| **P0-4** | P0 阻断 | `TECH_DESIGN.md` §2.3.2<br>`CODE_DESIGN.md` §4（L583-615） | `intakeMessage` 与 `claimNextRunnableTurnPlatform` 锁粒度错位存在并发丢消息 | **已解决**：`appendSegmentToQueuedTurnConditional` 与 `sealQueuedTurnConditional` 强制带 `WHERE ... status = 'QUEUED' AND coalesce_sealed = false RETURNING *`，返回 0 行安全降级新建下一个 `QUEUED` Turn。 |
| **P1-1** | P1 重要 | `TECH_DESIGN.md` D8 / §2.3.7 / §4 / §5 T6 | 修改 `SendMessageReceiptDto` 与删除 `archiveVersion` 会破坏 `apps/web-merchant` 编译 | **已解决**：明确纳入 `apps/web-merchant` 3 个文件（`agent-api.ts`、`useWorkbenchController.ts`、`workbench.test.tsx`）的最小类型编译适配，实查 grep 无遗漏引用。 |
| **P1-2** | P1 重要 | `TECH_DESIGN.md` §2.1.1 / §2.3.3<br>`CODE_DESIGN.md` §2（L263-294, L366） | `agent_runs.idempotency_key` 接管唯一键未约定、SQL 示意使用字符串插值 | **已解决**：约定 `idempotency_key = "${turn.id}:fencing:${turn.leaseFencingToken}"`；`claimNextRunnableTurnPlatform` 改用 Drizzle `sql` 参数化模板。 |
| **P1-3** | P1 重要 | `TECH_DESIGN.md` §2.1.1 / §2.3.2 / §2.3.6<br>`CODE_DESIGN.md` §6（L961-962） | 冷归档 Spill 指针生命周期、`event_count` 同步及事件映射未闭合 | **已解决**：明确冷归档保留 Spill 指针且 `agent/payload_spill` 随会话保留；`appendEventsAtomic` 同步更新 `event_count = last_event_seq`；`agent-event.repo.ts` 统一 `toLingshuSessionEvent()`。 |
| **P2-1** | P2 建议 | `TECH_DESIGN.md` §2.3.4 / §5 T5 | `headless-launcher.ts` 去留二义性 | **已解决**：明确同步改造为向 PG 写 `agent_turns` + 发 Wake 信号。 |
| **P2-2** | P2 建议 | `TECH_DESIGN.md` §2.3.2<br>`CODE_DESIGN.md` §4（L565-568） | `COALESCE_NEXT` 次级 JSONB 幂等查询未限定扫描窗口 | **已解决**：限定仅对 `COALESCE_NEXT` 策略扫描同 Thread 最近 20 条 Turn 窗口。 |

---

## 3. 本轮新增实现期提醒（P2，不阻断通过）

| 编号 | 级别 | 涉及位置 | 细节说明与实证依据 | 实施建议 |
|---|---|---|---|---|
| **P2-3** | **P2 提醒** | `packages/agent-runtime/src/core/engine-prepare.ts`（L92, L116）<br>`packages/agent-runtime/src/core/turn-recovery.ts` | **崩溃接管路径严禁重复写入 `user/message`**：现有 `prepareRunContext` 每次启动都会无条件 `pushEvent('turn/start')` 和 `pushEvent('user/message')`。若 Worker A 写入 `user/message` 后在 Step 1 崩溃，Worker B 接管时步骤 1 已从 PG `agent_events` 恢复了该 `user/message`。 | 实施 T4 时，在 Turn 入口按 `agent_events` 中是否已存在 `turn_id = turn.id AND event_type = 'user/message'` 做幂等判定：未落盘才写初始 `turn/start` + `user/message`，已落盘则直接跳过进入恢复续跑。 |
| **P2-4** | **P2 提醒** | `packages/agent-runtime/src/core/tool-plane.ts`（L183）<br>`packages/db/src/repositories/model-runtime.repository.ts` | **1. `executeApprovedTool` 复用尾链**：实查 `tool-plane.ts`（L183）`executeTool` 与 `executeApprovedTool` 共用 `executeWithBillingAndResilience`。<br>**2. `findLatestByIdempotencyKey` 排序**：`idx_minv_tenant_idem` 为非唯一索引。 | 1. 将 `executionId` / `existingBillingHoldId` / `onBeforeExecute` 织入 `executeWithBillingAndResilience`，同步覆盖审批后恢复执行；<br>2. `findLatestByIdempotencyKey` 按 `ORDER BY created_at DESC LIMIT 1`（或优先 `status = 'SUCCEEDED'`）查询，避免同键多次尝试误命中旧失败记录。 |

---

## 4. 业务测试缺口回传状态

- 第 1 轮评审提出的 4 项高危边界用例（① 2 个 `toolCalls` 中途强杀补齐 + 纯文本直接收口；② 付费工具步骤 ⑧ Hold 后步骤 ⑨ 强杀验证 `billing_hold_id` 落盘与零二次预冻结；③ 防抖到期与 `claim` 并发不丢消息；④ 同 Turn 连续崩溃 2 次新建 `agent_runs` 不撞唯一键）已完整合入 `TECH_DESIGN.md` §5 T8 与业务测试缺口说明，后续可随 T8 真机集成测试或 `my-create-test-plan` 一并闭环验收。
