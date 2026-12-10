# 972（W2-5a）技术方案与代码设计评审报告

> **历史评审（2026-12-09）**。依赖选型与发布步骤已被 2026-12-10 的自研运行时决策取代，现行方案见 [972 加固](../design/HARDENING_PLAN.md) 与 [技术方案](../design/TECH_DESIGN.md)。

> Feature：972（DSH 多租户 Agent Runtime 宿主内核、流式网关与基础持久化）
> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md)、[CODE_DESIGN.md](../design/CODE_DESIGN.md)
> 有效需求来源：[spec/PRD.md](../spec/PRD.md)（`FR-01` ~ `FR-11`、`BR-01` ~ `BR-11`、`NFR-01` ~ `NFR-05`、`AC-01` ~ `AC-11`）
> 代码基线：`main@422fbf5` | 初评日期：2026-12-09 | **复评日期：2026-12-09**

---

## 0. 复评结论（第 2 轮，2026-12-09）

**结论：通过（建议进入实施）**（0 项 P0，0 项 P1，2 项 P2 实施期精确对齐注记）

**复评总体依据**：
- 初评提出的全部 **9 项发现（`F-01` ~ `F-09`，含 3 项 P0、4 项 P1、2 项 P2）均已在修订版 `TECH_DESIGN.md` 与 `CODE_DESIGN.md` 中完整闭环**，且全部经真实源码与上游 `../deepseek-harness` 仓库二次核验无逻辑回归或架构债引入；
- 修订版亦在 `T8` 完整吸纳了初评建议的 4 条关键异常集成测试用例；
- 二次核验额外捕获 2 处 P2 级实施细节偏差（`ai@^4.3.16` v4 字段名与 2 个 DSH 工具包前缀），均可在 `T1` / `T2` 编码阶段直接按注记对齐，无需再次打回改稿。

### F-01 ~ F-09 闭环核验表

| 编号 | 原级别 | 闭环状态 | 复核证据（修订版位置 + 真实源码核验） |
|---|---|---|---|
| **F-01** | P0 | **已闭环**（见注记 R2-01） | `TECH_DESIGN §1.2, §2.3.1, §5 T2` + `CODE_DESIGN §1.2` 已将 `@lingshu/model-runtime` 增量扩展（`ChatMessage.toolCalls/toolName` + 双驱动映射与单测）纳入 `T2`；核验 `packages/model-runtime/src/types.ts:47-64` 契约衔接正确 |
| **F-02** | P0 | **已闭环** | `TECH_DESIGN §2.1.2`（L244-255, L270-273）、`CODE_DESIGN §3`（L485-542）与 `§5.2`（L1005）已固化「先 `INSERT agent_runs(nextRunId)` + `XADD stream:{nextRunId}` 首帧，后发原 Run `done(nextRunId)`」强顺序、补齐 `QueuedMessagePayload` / `coalesceQueuedMessages` 合并规则，以及 `draining === true` 内网转派（`alreadyLocked: true`）与失败 `LPUSH` 回填兜底 |
| **F-03** | P0 | **已闭环** | `TECH_DESIGN §2.3.1`（L397）与 `CODE_DESIGN §4.2`（L693-723）已强校 `if (!rewritten.passed \|\| !rewritten.rewrittenText)` 降级安全兜底文案并记脱敏审计（与 `packages/compliance/src/guard.service.ts:345-353` 返回字段精确匹配），且已将 `suggestedReplacement` 改为 `h.suggestedReplacement ?? undefined` |
| **F-04** | P1 | **已闭环** | `TECH_DESIGN §1.2, §2.1.1, §2.2, §2.3.1, §5 T2/T6/T7/T8` 与 `CODE_DESIGN §1.2`（L213-227）已为 `StorageProviderPort` / `FileQueryPort` 新增服务端直读 `getObjectBuffer`，并明确双进程共用真实腾讯云 COS（`TENCENT_COS_MODE=prod`）及测试 `afterAll` 清理真实 COS 对象（`T2` 同步为 `createMockTencentCosAdapter` 补齐该方法以保持单测编译通过） |
| **F-05** | P1 | **已闭环** | `TECH_DESIGN §1.2, §2.3.3, §5 T7` 与 `CODE_DESIGN §5.2`（L1006）已明确修改 `apps/api/src/plugins/auth-guard.ts`，直接透传已有 `resolveTenantQuota` 返回的 `quota.cloudConcurrencyLimit`（经核验 `packages/billing/src/domain/quota.ts:27,153` 与 `auth-guard.ts:204` 字段真实存在） |
| **F-06** | P1 | **已闭环** | `CODE_DESIGN §3`（L380-416）在 `LUA_ACQUIRE_OR_ENQUEUE` 增加 `KEYS[3]` `SET NX PX 600000` 原子去重（队满回滚）；`CODE_DESIGN §5.1`（L900-923）在 `reply.hijack()` 前校验 PG `runStatus`，首次不带 `Last-Event-ID` 订阅已过期终态 Run 立即返回 `410 AGENT_STREAM_EXPIRED`，且明确运行期 Stream 滑动续期 |
| **F-07** | P1 | **已闭环** | `CODE_DESIGN §4.1`（L574-625）已按工具名 ASCII 字典序稳定排序 `toolDefinitions`、返回 `sortedTools` 并纳入 `stablePrefixHash`（可选增强：实现时可一并纳入参数 schema 摘要） |
| **F-08** | P2 | **已闭环** | `TECH_DESIGN §1.3 D-04, §2.3.1, §5 T5` 与 `CODE_DESIGN §2.2`（L312-370）已全面改为异步 `promisify(zstdCompress)` / `promisify(zstdDecompress)` |
| **F-09** | P2 | **已闭环**（见注记 R2-02） | `D-05` 已确认，且 `TECH_DESIGN §2.2`（L355-361）已列出 29 个白名单包与 11 个 L3 黑名单包 |

### 实施期精确对齐注记（P2，不阻断实施）

1. **R2-01（`T2` / `packages/model-runtime/src/protocols/vercel-driver.ts`）**：
   - **实测证据**：`packages/model-runtime/package.json:26` 锁定 `"ai": "^4.3.16"`（AI SDK v4），且现有 `vercel-driver.ts:81` 已使用 `result: msg.content`。
   - **实施要求**：`CODE_DESIGN §1.2`（L202-204）示意注释中的 `input: tc.args` 与 `output: { type: 'text', value: textContent }` 为 AI SDK v5/v6 字段名；`T2` 编码时须严格按 AI SDK v4 `CoreMessage` 类型使用 `{ type: 'tool-call', toolCallId: tc.toolCallId, toolName: tc.toolName, args: tc.args }` 与 `{ type: 'tool-result', toolCallId: msg.toolCallId ?? '', toolName: msg.toolName ?? 'tool', result: textContent }`。
2. **R2-02（`T1` / `scripts/publish-dsh-headless.mjs`）**：
   - **实测证据**：扫描 `../deepseek-harness/packages/`（397 个包）确认 `TECH_DESIGN §2.2`（L356-360）29 个白名单包中有 27 个完全匹配，仅 2 个纯工具包实际名称带 `util-` 前缀。
   - **实施要求**：`T1` 发布脚本白名单中将 `@deepseek-ai/dsh-time`、 `@deepseek-ai/dsh-values` 更正为实际包名 **`@deepseek-ai/dsh-util-time`**、**`@deepseek-ai/dsh-util-values`**。

---

## 1. 初评记录归档（第 1 轮，2026-12-09，已全部闭环）

**初评结论：需要修改**（3 项 P0 阻断，4 项 P1 重要，2 项 P2 建议 — 均已于第 2 轮复评确认闭环）

**总体评价与依据**：
- 整体架构方向高度合理：无状态独立进程 `apps/agent-worker` + 原生 Cordis 插件集 `packages/dsh-plugins`、三层参数权限边界（D-03）、Node 24 原生 `node:zlib` Zstd 归档（D-04，已实测 `v24.22.3` 可用）、PG 索引 + 993 COS 混合存储、以及 Redis Lua 双脚本并发闭环均紧扣 MVP 与 W2-5b/W2-6 零返工目标，无明显过度设计。
- **阻断原因（均经真实源码核验）**：
  1. **P0-1**：979 `@lingshu/model-runtime` 现有 `ChatMessage` 及 `vercel-driver` / `openai-compat-driver` 尚不支持回传 `assistant.tool_calls` 与 `tool.toolName`，多步 Tool Calling 循环对接真实 LLM 将在 Step 2 直接报错，方案与任务分解完全漏列该前置改动；
  2. **P0-2**：同会话排队合并（`COALESCE_NEXT`）原地拉起 `nextRunId` 存在三处并发时序与停机缺陷（先发 `done { nextRunId }` 再落库 `agent_runs` 致前端 404、`queuedPayloadJson` 合并规则缺失、`draining` 停机期误拉起/崩溃丢队列消息）；
  3. **P0-3**：`BUFFER_BEFORE_SEND` 通道未校验 `ComplianceGuardService.rewriteFields` 的 `passed` 结果，二次 DFA 复检仍为 `BLOCK` 时会直接放行违禁原文（违反 `BR-07`），且 `ComplianceHit.suggestedReplacement` 存在 `string | null` 类型不匹配。
- 另有 4 项 P1（跨进程 Mock COS 归档读取断链、`auth-guard.ts` 漏透传 `cloudConcurrencyLimit`、排队模式 `idempotencyKey` 去重与首次订阅过期流死等、`five-layer-assembler` 未将 `toolDefinitions` 纳入排序与前缀哈希），建议与 P0 一并补齐后再进入实施。

**本次重点与未覆盖范围**：
- **重点核验**：与现有 `packages/model-runtime`、`packages/compliance`、`packages/core-domains/file`、`packages/shared`、`apps/api/src/plugins/auth-guard.ts` 的真实代码契约一致性；Redis Lua 状态机与异常/停机路径；双通道合规与多租户隔离边界。
- **未覆盖**：本需求为纯后端与运行时底座（不涉及 `packages/ui`、`apps/web-*`、`apps/desktop-agent`），UI 门禁不适用；GitHub Packages 实际发布凭证与网络连通性待 `T1` 实测验证。

---

## 2. 关键发现明细

| 编号 | 级别 | 模块 / 位置 | 发现摘要 |
|---|---|---|---|
| **F-01** | **P0** | `@lingshu/model-runtime` 与 `llm-model-runtime` 插件（`TECH_DESIGN §1.2, §2.3.1, §5`） | 现有 `ChatMessage` 与协议驱动缺失 `assistant.toolCalls` / `tool.toolName` 回传支持，多步 Agent Loop 无法跑通真实 LLM |
| **F-02** | **P0** | `COALESCE_NEXT` 状态机（`TECH_DESIGN §2.1.2`、`CODE_DESIGN §3, §5.2`） | `done { nextRunId }` 早于 `INSERT agent_runs` 致前端续订 404；缺 `queuedPayloadJson` 合并契约；`draining` 停机期原地拉起致丢消息 |
| **F-03** | **P0** | 双通道输出管线（`CODE_DESIGN §4.2` L565-590） | `BUFFER_BEFORE_SEND` 未检查 `rewritten.passed`，二次 DFA 仍 `BLOCK` 时直接放行原文（违反 `BR-07`）；`suggestedReplacement` 空值类型冲突 |
| **F-04** | **P1** | `session-pg-cos` 与 993 COS 跨进程读取（`TECH_DESIGN §2.1.1, §2.3.1`） | `StorageProviderPort` / `FileQueryPort` 无服务端直读方法；本地 Mock COS 存进程内存 `Map`，双进程 `api` + `agent-worker` 读写归档断链 |
| **F-05** | **P1** | `apps/api/src/plugins/auth-guard.ts`（`TECH_DESIGN §2.2, §5 T2/T7`） | 入口鉴权尚未从 `entitlementsSnapshot` 提取并透传 `cloudConcurrencyLimit`，所有租户并发上限会静默退化为兜底值 `2` |
| **F-06** | **P1** | `LUA_ACQUIRE_OR_ENQUEUE` & `agent-sse.gateway.ts`（`CODE_DESIGN §3, §5.1`） | `QUEUED` 分支缺少 `idempotencyKey` 去重（弱网重试会重复入队）；首次订阅已过期终态 Run 的 SSE 会陷入无限 `XREAD BLOCK` 死等 |
| **F-07** | **P1** | `five-layer-assembler.ts`（`CODE_DESIGN §4.1` L455-497） | 声明了 `toolDefinitions` 但未执行按名稳定排序、未返回排序后工具且未纳入 `stablePrefixHash` 计算 |
| **F-08** | **P2** | `session-archive-codec.ts`（`CODE_DESIGN §2.2` L263-317） | 使用同步 `zstdCompressSync` / `zstdDecompressSync` 会阻塞 Worker 事件循环，建议改用 Node 24 异步 `zstdCompress` / `zstdDecompress` |
| **F-09** | **P2** | `TECH_DESIGN §1.3 D-05` & `T1` | `D-05` 标为待确认；经实测 `../deepseek-harness/packages/` 结构符合预期，建议确认 `D-05` 并在 `T1` 明确精确白名单包清单 |

---

### 详细分析与可执行动作

#### [P0] F-01：`@lingshu/model-runtime` 缺少多步 `assistant.toolCalls` 与 `tool.toolName` 消息序列化
- **证据（已证实）**：
  - `packages/model-runtime/src/types.ts:47-52`：`ChatMessage` 仅有 `{ role, content, cacheable?, toolCallId? }`，无 `toolCalls` 与 `toolName`。
  - `packages/model-runtime/src/protocols/vercel-driver.ts:78-88`：`role === 'tool'` 硬编码 `toolName: 'tool'`，`role === 'assistant'` 仅传纯字符串 `content`，无法构造 `tool-call` part。
  - `packages/model-runtime/src/protocols/openai-compat-driver.ts:34-58`：`serializeMessages` 同样未序列化 `assistant.tool_calls`。
- **触发条件与影响**：任意包含工具调用（如 `kb_search`）的多步推理在 Step 2 将历史 `assistant` + `tool` 消息送回真实 LLM（DeepSeek / OpenAI / Anthropic / Gemini）时，上游协议将直接返回 400 校验错误。
- **可执行动作**：
  - 在 `TECH_DESIGN §1.2` 与 `§5`（新增或并入 `T2`）明确增量扩展 `@lingshu/model-runtime`：
    1. `ChatMessage` 新增可选 `toolCalls?: readonly ChatToolCall[]` 与 `toolName?: string`；
    2. 在 `vercel-driver.ts`（`toCoreMessages`）与 `openai-compat-driver.ts`（`serializeMessages`）分别正确映射 `assistant` 的 `tool-call` / `tool_calls` 与 `tool` 的 `toolName`，并补充对应协议单元测试。

#### [P0] F-02：`COALESCE_NEXT` 原地拉起 `nextRunId` 存在 404 竞态、合并契约缺失与停机丢消息风险
- **证据（已证实）**：
  - `TECH_DESIGN §2.1.2`（L243-247）：`LUA_FINISH_OR_DEQUEUE` 后立刻 `XADD done(nextRunId)`，之后才在 Worker 原地拉起下一轮，未先 `INSERT agent_runs(nextRunId)`。
  - `CODE_DESIGN §3`（L376-387）与 `§5.2`（L847-858）：`LUA_FINISH_OR_DEQUEUE` 在弹出队列的同时 `DEL sess_queue`，但未定义 `queuedPayloadJson` 字段、多条合并规则，也未考虑 Worker 处于 `draining = true` 时的处理。
- **触发条件与影响**：
  1. 前端收到 `done { nextRunId }` 立即调用 `GET /runs/:nextRunId/stream` 时，PG 尚未写入 `agent_runs(nextRunId)`，触发 `404 AGENT_RUN_NOT_FOUND`；
  2. 多条排队消息携带不同 `idempotencyKey`、`fileIds`、`thinkingMode`、`triggeredBy` 时，落库 `agent_runs`（`idempotency_key NOT NULL`）规则不明；
  3. Worker 在 `draining` 停机期原地拉起新 Run 会拖长停机并触发强杀，且 `sess_queue` 已被 `DEL`，导致已返回 `202 QUEUED` 的用户消息永久丢失。
- **可执行动作**：
  1. 固化 `COALESCE_NEXT` 强顺序不变量：`LUA_FINISH_OR_DEQUEUE` → `LUA_SWAP_CONCURRENCY` → **先 `INSERT agent_runs(nextRunId, status='RUNNING', coalesced_message_count=N)` 并向 `stream:{nextRunId}` 写首帧 `step.update` 占位** → **最后向原 Run `XADD done { nextRunId }`**；
  2. 在 `CODE_DESIGN §3` 明确 `QueuedMessagePayload` 结构与合并规则（文本按序换行拼接、`fileIds` 去重合并、`thinkingMode` 任一为 `DEEP` 则取 `DEEP`、`triggeredBy` 取末条消息发送人、`idempotencyKey = coalesce:{prevRunId}:{nextRunId}`）；
  3. 明确 `draining === true` 时不原地拉起下一轮：将 `COALESCE_NEXT` 合并后的请求通过内网 LB（`/internal/runs/dispatch`）转派给健康 Worker（由目标 Worker 接管 `nextRunId`），或在 `LUA_FINISH_OR_DEQUEUE` 发现 `draining` 时转派失败再回填队列，杜绝停机丢消息。

#### [P0] F-03：`BUFFER_BEFORE_SEND` 改写未通过时放行违禁原文 + `suggestedReplacement` 类型不匹配
- **证据（已证实）**：
  - `CODE_DESIGN §4.2`（L579-590）：仅取 `safeText = rewritten.rewrittenText ?? accumulatedPlainText`，未判断 `rewritten.passed`，随后直接 `emitText(safeText)`。
  - `packages/compliance/src/guard.service.ts:147-158, 345-353`：`rewriteFields` 重试 1 次后若二次 DFA 复检仍命中 `BLOCK`，会返回 `{ passed: false, decision: 'BLOCK', rewrittenText: <仍含违禁词文本> }`。
  - `packages/shared/src/compliance.ts:121`：`ComplianceHit.suggestedReplacement` 为 `string | null`，与 `CODE_DESIGN §1` L164 `suggestedReplacement?: string` 存在类型不匹配。
- **触发条件与影响**：私域/无头通道触发违禁词且自动改写复检仍未通过时，违禁原文会被直接发送给 C 端客户，违反 `BR-07` 合规红线；`ComplianceAnnotationItem` 映射在严格 TS 下编译失败。
- **可执行动作**：
  - `BUFFER_BEFORE_SEND` 中强制校验 `if (!rewritten.passed)`：禁止下发 `rewrittenText`，改为输出安全合规兜底提示（或抛出 `AppError.complianceBlocked()` 终止并落库脱敏审计）；
  - `CODE_DESIGN §4.2` 映射改为 `matchedText: h.matchedText` 与 `suggestedReplacement: h.suggestedReplacement ?? undefined`。

#### [P1] F-04：本地 Mock COS 为进程内内存 `Map`，双进程 `apps/api` + `apps/agent-worker` 读写归档断链
- **证据（已证实）**：
  - `packages/core-domains/src/infra/storage/tencent-cos.adapter.ts:123, 154-187`：`createMockCosAdapter` 仅存进程内 `objects: Map`，`presignDownload` 默认返回相对路径 `/api/v1/public/storage/mock-download/...`。
  - `packages/core-domains/src/file/file-query.port.ts:27-42` 与 `storage-provider.port.ts:56-64`：目前无服务端 `getObjectBuffer` / `getObjectStream` 方法。
  - `TECH_DESIGN §2.1.1`（L211）与 `§2.3.1`（L355）：`agent-worker` 写归档后，由 `apps/api` 的 `GET /sessions/:id` 或另一 Worker 实例读取 `.jsonl.zst`。
- **触发条件与影响**：在本地开发与双进程真机测试（`AC-05`/`AC-06`）使用 mock 存储时，`agent-worker` 写入的归档只在自身进程内存中，`apps/api` 或其他 Worker 无法读到，且 `fetch` 相对 URL 直接报错。
- **可执行动作**：
  - 方案二选一（推荐方案 1）：
    1. 在 `StorageProviderPort` / `FileQueryPort` 新增服务端只读 `getObjectBuffer(tenantId, fileId)`（生产直调 COS GetObject，免去预签名 URL + 二次 HTTP 绕行与 SSRF 风险），同时为本地 mock 适配器提供可选的本地目录持久化模式（如 `STORAGE_MOCK_DIR`），确保 `apps/api` 与 `apps/agent-worker` 跨进程共享对象（测试 `afterAll` 清理测试租户目录）；
    2. 若仅用 `getSignedReadUrl` + `fetch`，则需在 `TECH_DESIGN` 明确 `baseDownloadUrl` 绝对地址配置与跨进程 mock 共享方式。

#### [P1] F-05：`apps/api/src/plugins/auth-guard.ts` 未透传 `cloudConcurrencyLimit`，套餐并发限流将失效
- **证据（已证实）**：
  - `apps/api/src/plugins/auth-guard.ts:204-221`：`req.tenantContext.entitlements` 当前仅注入 `planCode` 和 `kbIngestConcurrency`，未读取 `entitlementsSnapshot.cloudConcurrencyLimit`。
  - `TECH_DESIGN §5`（T2 / T7）未列出修改 `auth-guard.ts`。
- **触发条件与影响**：商家端 HTTP 请求进入时 `ctx.entitlements?.cloudConcurrencyLimit` 恒为 `undefined`，所有套餐租户均回落至兜底值 `2`，`AC-02` 及高档套餐并发权益无法生效。
- **可执行动作**：在 `T7` 明确修改 `apps/api/src/plugins/auth-guard.ts`，从 `identity.tenant.entitlementsSnapshot` 提取 `cloudConcurrencyLimit`（并明确缺失时按 `planCode` 从 `@lingshu/billing` 套餐目录读取默认并发上限，再兜底 `2`）。

#### [P1] F-06：`QUEUED` 入队缺少 `idempotencyKey` 去重 + 首次订阅已过期终态 Stream 陷入无限阻塞
- **证据（已证实）**：
  - `CODE_DESIGN §3`（L351-353）：`LUA_ACQUIRE_OR_ENQUEUE` 直接 `RPUSH`，未校验同 `idempotencyKey` 是否已在队列中或已处理。
  - `CODE_DESIGN §5.1`（L773-785, 807-813）：仅在 `if (deps.lastEventId)` 时校验 Stream 是否存在；当客户端首次订阅（无 `lastEventId`）一个已终态且 Stream 已超过 15m TTL 过期的 `runId` 时，将跳过 410 检查并永久循环 `XREAD BLOCK 15000` 发 keepalive。
- **触发条件与影响**：弱网重试 `POST /sessions/:id/messages` 会把同一消息重复排入队列造成重复扣费；前端打开历史/过期 `runId` 的 SSE 连接会永久占用 `apps/api` 的阻塞 Redis 连接。
- **可执行动作**：
  1. 入队前先通过 `RedisKeys.idempotency(tenantId, 'agent_msg', idempotencyKey)`（TTL 600s）或 Lua 内去重校验，同 `idempotencyKey` 重试直接返回幂等 `QUEUED` 回执；
  2. `GET /runs/:runId/stream` 在 `reply.hijack()` 前，先查 PG `agent_runs` 校验租户与会话可见性；若 `run.status !== 'RUNNING'` 且 `EXISTS streamKey === 0`，无论是否携带 `Last-Event-ID`，一律直接返回 `410 AGENT_STREAM_EXPIRED`。

#### [P1] F-07：`five-layer-assembler` 漏掉 `toolDefinitions` 稳定排序与前缀哈希纳入
- **证据（已证实）**：`CODE_DESIGN §4.1`（L440, L459-496）函数签名接收 `toolDefinitions`，注释承诺“工具按名称字典序稳定拼接”，但函数体未引用 `input.toolDefinitions`，返回值也未包含排序后的 `tools`。
- **触发条件与影响**：工具注册顺序抖动会导致 Prompt Cache 失效，且 `stablePrefixHash` 无法真实反映工具目录变化（影响 `AC-06` 缓存前缀不变式校验）。
- **可执行动作**：在 `assembleFiveLayerMessages` 中按 `name` 字典序稳定排序 `toolDefinitions` 并返回 `sortedTools`，同时将工具名与 schema 摘要纳入 `stablePrefixHash` 计算。

#### [P2] F-08：`session-archive-codec.ts` 使用同步 Zstd 阻塞事件循环
- **证据**：`CODE_DESIGN §2.2`（L263, L300, L308）使用 `zstdCompressSync` / `zstdDecompressSync`，而 `TECH_DESIGN §1.3 D-04` 写的是异步 `zstdCompress` / `zstdDecompress`。
- **影响**：单 Worker 高并发（如 `MAX_INFLIGHT=50`）同时执行步骤检查点归档时，同步压缩可能阻塞事件循环并拖慢 Watchdog 续期。
- **可执行动作**：使用 `promisify(zstdCompress)` / `promisify(zstdDecompress)` 在 libuv 线程池异步执行。

#### [P2] F-09：确认 `D-05` 并在 `T1` 固定 DSH 精准白名单包清单
- **证据**：实测 `../deepseek-harness/packages/guard/` 确实拆分为 `repeat-tool-reminder` 和 `timeout-policy`，`packages/session/` 拆分为多个子包。
- **可执行动作**：建议**同意确认 D-05**（由自研 `harness-guard` 统一整合四重熔断，屏蔽上游包粒度变化），并在 `T1` 实施前把 `scripts/publish-dsh-headless.mjs` 的精确白名单包名列表写入方案或脚本注释。

---

## 3. 范围与取舍建议（必补 / 可延后 / 保持）

- **本次必须补齐（实施前修订方案）**：
  - `F-01`（`@lingshu/model-runtime` 补 `assistant.toolCalls` / `tool.toolName`）、`F-02`（`COALESCE_NEXT` 落库顺序、合并契约与 `draining` 停机处理）、`F-03`（`BUFFER_BEFORE_SEND` 复检失败兜底与类型对齐）、`F-04`（跨进程 Mock COS 读取方案）、`F-05`（`auth-guard.ts` 透传 `cloudConcurrencyLimit`）、`F-06`（排队幂等去重 + 终态过期流 410 检查）、`F-07`（工具稳定排序与前缀哈希）。
- **可延后或保持克制（不扩大 972 范围）**：
  - `DEBOUNCE_COALESCE` 仅保留参数契约与无头入口预留，无需在 972 内引入复杂的分布式防抖定时器集群（待企微私域通道接入时再按真实流量补齐）；
  - `McpToolProvider`、`SandboxExecutorPort`、6 大 W2-5b/W2-6 扩展挂点保持纯接口 + Noop 实现，不提前引入容器或表结构。
- **保持现状（无需改动）**：
  - `agent_sessions` 与 `agent_runs` 数据模型、索引、零物理外键与 FORCE RLS 设计；
  - 三层参数权限边界（D-03）与 GitHub Packages 私有源策略（D-01）；
  - 双通道合规模式划分与 `Abort` / `Disconnect` 正交语义分离。

---

## 4. 待验证事项与业务测试缺口

1. **待验证事项**：
   - `T1`：验证 `scripts/publish-dsh-headless.mjs` 在 `../deepseek-harness` 下的传递依赖闭包，确保无 `fs-local`/`shell`/`terminal`/`sandbox-local`/`llm-deepseek` 隐式带入；
   - `T8`：验证真实 LLM 多步 Tool Calling（`Step 1 tool_call → Step 2 回传 tool result → 最终总结`）经 `979 @lingshu/model-runtime` 两种驱动（`vercel-driver` & `openai-compat-driver`）均能正确序列化；
   - `T8`：验证双进程（独立启动 `apps/api` 与 `apps/agent-worker`）下归档写入与 `GET /sessions/:id` 读取互通。
2. **业务测试缺口（回传供编排者评估）**：
   - 当前 `TECH_DESIGN §5` `T8` 覆盖了 `AC-01` ~ `AC-11`，但针对本次评审发现的高风险边界，建议补充 4 条关键异常用例（可在 `T8` 集成测试中补齐，暂无需单独拉起独立测试计划，若后续需提测验收再按需调用 `my-create-test-plan`）：
     1. `COALESCE_NEXT` 发生时客户端立即携 `nextRunId` 订阅 SSE（验证无 404 竞态）；
     2. `BUFFER_BEFORE_SEND` 模式下模拟二次 DFA 复检仍为 `BLOCK`（验证绝不放行原文）；
     3. 同 `idempotencyKey` 在 `QUEUED` 状态下并发重试 2 次（验证仅入队 1 条）；
     4. 首次不带 `Last-Event-ID` 订阅已终态且 Stream 已过期的 `runId`（验证立即返回 `410 AGENT_STREAM_EXPIRED` 而非挂起）。
