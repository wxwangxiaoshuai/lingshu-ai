# Feature 956 技术方案评审报告（Design Review）

> 评审对象：[TECH_DESIGN.md](../design/TECH_DESIGN.md) · [CODE_DESIGN.md](../design/CODE_DESIGN.md) · [TECH_DESIGN.html](../design/TECH_DESIGN.html)  
> 需求基线：[spec/PRD.md](../spec/PRD.md)（2026-12-14 复评补强版） · [BRIEF.md](../BRIEF.md)  
> 代码基线：`main@11c33b2`（已逐项核对真实源码）  
> 评审日期：2026-12-14（初评） · 2026-12-14（复评通过）

---

## 1. 总体结论

**复评结论：通过（建议进入编码实施阶段）**

**复评依据**：
1. 初评识别的 **3 项 P0 阻断缺陷（F-01 ~ F-03）**、**4 项 P1 重要缺口（F-04 ~ F-07）** 与 **2 项 P2 优化项（F-08 采纳延后 COS 旁路、F-09 路径与边界校准）** 均已在 `TECH_DESIGN.md`、`CODE_DESIGN.md` 与 `TECH_DESIGN.html` 中逐项闭环，且对照真实源码复核无残留签名/字段冲突。
2. 采纳 F-08 后，解析缓存表 `storage_file_parse_caches` 仅保留 PG TOAST 直存（2MB 安全截断）+ Redis ≤ 64KB 热缓存，省去 Worker 侧 COS 双介质读写与清理复杂度，契合 MVP 原则并完全满足 NFR-02 / AC-08。
3. UI 门禁（U1–U5、U7/U8）全部闭环：`AudioRecorderBar` 与 `StepRail` 多附件展开能力均已纳入 T6 与管理端画廊 `registry.ts` 登记清单。
4. 仅余 1 项实施阶段联调验证项（`vercel-driver.ts:148` 对 NATIVE `audio` 拼接 `audio/${format}` 的非 OpenAI 驱动兼容度，已登记为方案风险 R6），不阻断进入编码实施。

### 复评核销清单（F-01 ~ F-09）

| 编号 | 原优先级 | 复评状态 | 复核依据（修订落点） |
|---|---|---|---|
| **F-01** | P0 | **已解决** | `TECH_DESIGN §1.3 D3 / §2.1.3 #3 / §2.3.4 / T4-T5`、`CODE_DESIGN §4-§5` 已明确：① `alreadyHasUserMessage === true` 时 `engine-prepare.ts` 仅内存排除当轮 `turnId` 已落库 `user/message`；② `resetFailedTurnToQueued` 清空失败态与 `retryCount = 0` 并同步置 `agent_threads.activeTurnId` |
| **F-02** | P0 | **已解决** | `TECH_DESIGN §2.1.2 / §2.3.3 / §2.3.4 / T4-T5`、`CODE_DESIGN §5` 已补齐轻量内部事件 `attachment/materialized`（`ignorable: true`，UI 快照过滤）落账，以及 `session-format.ts` 透出 `turnId`/`fileIds` 并合并物化内容，支撑次轮零扣费追问与 NATIVE 分级保留 |
| **F-03** | P0 | **已解决** | 5 处签名全部对齐真实源码：① `billingSummary.points` 单附件即刻记账；② `turn.inputSegmentsJson` + `lockByIdForUpdate(tx, tenantId, threadId, sessionId)`；③ `scope.insert(storageFileParseCaches, input)`；④ `isAllowingTraffic(k, 60)`；⑤ T3 补齐 `modality-pipeline.ts` / `async-job-engine.ts` / `AsrAsyncSubmitRequest` 透传 `agentTrace` 至 `model_invocation_logs.agent_trace_json` |
| **F-04** | P1 | **已解决** | `TECH_DESIGN §2.1.3 #2 / §2.3.3 / T5`、`CODE_DESIGN §4` 已补齐 `PATCH /agent/turns/:turnId`（`editQueuedTurn`）的文本/附件非空校验、批量归属 + `CONFIRMED` 校验与 `validateAttachmentAgainstCapabilities` 强校验 |
| **F-05** | P1 | **已解决** | `TECH_DESIGN §2.2 / T1` 已补齐 `FileScenePolicy.maxSizeBytesByModality` 在 `presignUpload` / `confirmUpload` 按模态细分单文件上限，并在 `file.service.ts` `MIME_TO_DEFAULT_EXT` 补齐 `audio/mp4` / `audio/x-m4a` / `video/quicktime` |
| **F-06** | P1 | **已解决** | `TECH_DESIGN §2.3.4 / §3 R6 / T4`、`CODE_DESIGN §5` 已补齐 `worker-app.ts` / `executor-facade.ts` 依赖注入、`decodeAttachmentBuffer` 导出与缓存读端口、`engine.ts` 保留物化业务错误透出前端、`CoreChatContentPart` 扩展及 `RunPluginContext.effectiveEnableThinking` |
| **F-07** | P1 | **已解决** | `TECH_DESIGN §2.3.5 / T6-T7`、`CODE_DESIGN §6` 已补齐 `packages/ui/src/surfaces.tsx` `StepRailItem` 多附件可展开子项 + 画廊登记、`UploadedAttachmentItem` 补 `sizeBytes/durationSeconds`、`useWorkbenchController.ts` 放行纯附件直发 + SSE `error` 保留 `turnId` + `QUEUED` 清错误 |
| **F-08** | P2 | **已采纳** | `TECH_DESIGN §1.3 D1 / §2.1.1 / T2`、`CODE_DESIGN §2`、`TECH_DESIGN.html` 已移除 `cos_object_key`，MVP 统一走 PG TOAST（2MB 截断）+ Redis ≤ 64KB 热缓存，并记录后续演进触发条件 |
| **F-09** | P2 | **已解决** | 5 处路径/符号笔误全部校准（`file.repository.ts`、`tenant.ts`、`merchant-agent.routes.ts`、`model_invocation_logs.agent_trace_json`、`ModelConfigJson` 安全收窄），并补齐 `compaction.ts` 多模态文本 part 保留与 `workbench-sse-reducer.ts` 乐观去重比对 `fileIds` |

---

## 2. 初评历史记录（已全部核销，保留备查）

| 编号 | 优先级 | 分类 | 问题摘要 | 核心证据（方案 / 真实源码） |
|---|---|---|---|---|
| **F-01** | **P0** | 正确性 / 状态机 | 失败 Turn 原位重试时，LLM 会收到两条连续 `role: 'user'` 消息，且 `activeTurnId`/`retryCount` 重置细节缺失 | `TECH_DESIGN §1.3 D3`、`CODE_DESIGN §4:470-488`；`packages/agent-runtime/src/core/engine-prepare.ts:173,198-251,296-314`、`packages/db/src/repositories/agent-turn.repo.ts:103-117` |
| **F-02** | **P0** | 核心链路断裂 | 物化文本/指针未进入持久历史投影，且 `session-format.ts` 丢弃 `fileIds`，导致多轮追问丢失转写内容、NATIVE 多轮分级保留无法落地 | `TECH_DESIGN §2.3.4`；`packages/agent-runtime/src/core/engine-prepare.ts:217-221`、`packages/agent-runtime/src/core/session-format.ts:68-71,103-147` |
| **F-03** | **P0** | 契约 / 接口不匹配 | 5 处核心字段与底座方法签名与真实源码冲突（`billingSummary.points`、`inputSegmentsJson`、`createTenantScope.insert`、`isAllowingTraffic(k, cooldown)`、OCR/ASR 缺 `agentTrace` 透传） | `TECH_DESIGN §2.1.3 #5, §2.3.4`、`CODE_DESIGN §1:65, §2:274, §4:464,472`；`model-runtime/src/types.ts:337-341,432-441,728-743`、`modality-pipeline.ts:223-255`、`agent-durable.ts:48,58,62`、`tenant-scope.ts:79-88`、`redis-circuit-breaker.ts:23` |
| **F-04** | **P1** | 安全 / 门禁绕过 | `PATCH /agent/turns/:turnId`（`editQueuedTurn`）可修改排队 Turn 的 `fileIds`，但未纳入租户/模态强校验 | `apps/api/src/modules/agent/agent-turn-control.service.ts:493-520` |
| **F-05** | **P1** | 边界 / 校验 | `chat_attachment` 场景上限统一拉高到 50MB 会放行超大图片/文档直传 COS；`MIME_TO_DEFAULT_EXT` 缺音视频兜底后缀 | `TECH_DESIGN §2.2`；`packages/core-domains/src/file/file.service.ts:23-41,163-177,342-349` |
| **F-06** | **P1** | 依赖装配 / 错误透出 | `createAgentRunExecutor` 未注入 `redis`/`capabilityIntrospector`/`fileParseCacheRepo`，`engine.ts` 捕获 `prepareRunContext` 异常固定记 `INTERNAL_ERROR` 且 `CoreChatContentPart` 缺音视频/文件类型 | `apps/agent-worker/src/worker-app.ts:284-301`、`packages/agent-runtime/src/adapters/executor-facade.ts:98-117,158-175`、`packages/agent-runtime/src/core/engine.ts:458-490`、`core/types.ts:29-31` |
| **F-07** | **P1** | 前端功能断裂 | 4 处前端真实代码缺口：`StepRail` 不支持可展开多附件（未入 T6）、`UploadedAttachmentItem` 缺 `sizeBytes/durationSeconds`、`useWorkbenchController` 阻断纯附件发送且 `error` 时置空 `turnId` 致重试不可用 | `packages/ui/src/surfaces.tsx:22-130`、`WorkbenchComposer.tsx:28-32`、`useWorkbenchController.ts:369-401,515-516` |
| **F-08** | **P2** | 减法优化（MVP） | 解析缓存「>256KB 落 COS」旁路存储对 MVP 属过度设计，增加双介质读写与清理复杂度 | `TECH_DESIGN §1.3 D1, §2.1.1` |
| **F-09** | **P2** | 准确性 / 边界 | 文档中 5 处真实路径/符号笔误、`compaction.ts` 压缩多模态消息丢弃文字 part、纯附件乐观去重碰撞风险 | `file.repository.ts`、`packages/shared/src/tenant.ts`、`merchant-agent.routes.ts:47-59`、`compaction.ts:132-135`、`workbench-sse-reducer.ts:50-52` |

---

## 3. 详细发现与可执行修正建议

### P0 阻断项（必须修正方案后复评）

#### F-01：失败 Turn 原位重试会导致主 LLM 收到两条连续 `user` 消息，且重置字段不完整
- **证据**：
  - 方案 D3、`CODE_DESIGN §4:470-488` 拟通过 `resetFailedTurnToQueued` 原位复用原 `turnId`，依赖 `engine-prepare.ts` 的 `alreadyHasUserMessage` 跳过重复写用户气泡。
  - 真实源码 `packages/agent-runtime/src/core/engine-prepare.ts:198-251` 在 `attachmentResolver.resolve`（L272）之前已把 `user/message` 提交到 PG。重试时 `engine-prepare.ts:173` 通过 `projectHistoryWithSeqs(deps.loadedEvents)` 将该条 `user/message` 放入 `compacted.messages` 末尾，随后 L296-314 又同时把 `historyMessages: compacted.messages` 与 `userText: effectiveUserText` 传入 `assembleFiveLayerMessages`，最终拼出两条连续的 `role: 'user'` 消息。
  - 此外，`agent_turns` 在 `claimNextRunnableTurnPlatform`（`agent-turn.repo.ts:103-117`）会检查 `retry_count >= max_retries`，且 `agent_threads.activeTurnId` 控制单 Thread 并发状态。
- **触发条件与影响**：凡发生桥接失败后点击「重试发送」（AC-09），发给 Anthropic/部分 OpenAI-compat 模型的消息序列出现双 `user` 连续消息，触发 400 协议报错或语义重复；若未清 `errorCode / finishedAt / leaseOwner / leaseExpiresAt` 并更新 `agent_threads.activeTurnId`，可能导致状态不一致或无法被认领。
- **可执行动作**：
  1. 在 `TECH_DESIGN §2.3.4` 与 `CODE_DESIGN §5` 明确：当 `alreadyHasUserMessage === true` 时，`engine-prepare.ts` 在构造 `historyMessages` 前排除当前 `turnId` 对应的已落库 `user/message`（仅内存排除，不删事件），确保发给 LLM 仅保留当前轮唯一一条物化后的 `user` 消息。
  2. 在 `CODE_DESIGN §4` 补全 `resetFailedTurnToQueued` 事务行为：清空 `errorCode / finishedAt / leaseOwner / leaseExpiresAt`、合理重置或允许用户手动重试不受自动接管 `retryCount` 毒丸限制，并按既有 `intakeTurnMessage` 约定同步维护 `agent_threads.activeTurnId`（若无其他排队 Turn）。

#### F-02：物化结果未进入历史投影且 `session-format.ts` 丢弃 `fileIds`，多轮追问与 NATIVE 分级保留断链
- **证据**：
  - `packages/agent-runtime/src/core/engine-prepare.ts:217-221` 写入 `user/message` 的 payload 仅含 `{ text, fileIds?, selectedSkillCodes? }`，落库早于物化。
  - `packages/agent-runtime/src/core/session-format.ts:68-71` 投影历史 `user/message` 时仅返回 `{ role: 'user', content: String(evt.data['text'] ?? '') }`，完全丢弃 `fileIds`，也没有消费任何物化文本或指针。
- **触发条件与影响**：
  1. 用户发送纯语音或扫描件 PDF 后，第 2 轮追问“把第 2 点展开”时，历史账本中第 1 轮 `user` 消息为空字符串，主 LLM 丢失全部转写/识别结果或 `read_attachment` 指针（违背 PRD FR-06、BR-06、AC-07）。
  2. `applyMultimodalHistoryRetention`（方案 §2.3.4）在 `context.ts` 中拿不到历史每条 `user` 消息对应的 `fileIds`，NATIVE 图片滑动窗口（最近 2 轮/4 张）与音视频/文档折叠无法工作。
- **可执行动作**：
  1. 在 `TECH_DESIGN §2.3.4` 补齐物化结果落账机制：物化成功后，在首次调主 LLM 前写入一条轻量的内部历史事件（如 `attachment/materialized`，记录 `turnId` 与各 `fileId` 的内联短文本或摘要+`read_attachment` 指针，UI 快照投影过滤该事件不展示给用户）。
  2. 扩展 `session-format.ts`（`projectHistoryWithSeqs`），在投影历史 `user/message` 时透出关联的 `fileIds` 并合并对应 `attachment/materialized` 内容，供 `context.ts` 的 `applyMultimodalHistoryRetention` 按模态分级保留/折叠，且确保次轮追问零重复查缓存与零扣费。

#### F-03：5 处核心表字段、仓储签名与底座接口与真实源码冲突
- **证据与最小修正**：
  1. **计费字段名错误**：`TECH_DESIGN §2.3.4` 写 `billingSummary.chargedPoints`，真实类型 `ModalityBillingSummary`（`packages/model-runtime/src/types.ts:337-341`）字段为 `billingSummary.points`。**修正**：统一改为 `billingSummary.points`，并在单附件完成时即刻调用 `guard.recordStepCredits(points, false)` 以保证中途取消也能归因部分消耗。
  2. **`agent_turns` / `agent_threads` 真实结构不符**：`CODE_DESIGN §4:464,472` 写 `turn.fileIdsJson`、`agentThreadRepository.lockForUpdate`。真实 Schema（`packages/db/src/schema/agent-durable.ts:48,58,62`）无 `fileIdsJson`/`errorMessage`/`activeRunId` 列，附件存于 `inputSegmentsJson: TurnInputSegment[]`；真实锁方法为 `agentThreadRepository.lockByIdForUpdate(tx, tenantId, threadId, sessionId)`（`agent-thread.repo.ts:127`）。**修正**：从 `turn.inputSegmentsJson.flatMap(s => s.fileIds)` 读取附件，改调 `lockByIdForUpdate`。
  3. **`createTenantScope.insert` 签名错误**：`CODE_DESIGN §2:274-276` 写 `scope.insert(storageFileParseCaches).values({ ...input, tenantId })`，真实签名（`packages/db/src/tenant-scope.ts:79-88`）为 `scope.insert(table, values)`（已自动注入 `tenantId` 并执行 `.values()`）。**修正**：改为 `scope.insert(storageFileParseCaches, input).onConflictDoUpdate(...)`。
  4. **`circuitBreaker.isAllowingTraffic` 缺必填参数**：`CODE_DESIGN §1:65` 写 `isAllowingTraffic(k)`，真实签名（`packages/model-runtime/src/infra/redis-circuit-breaker.ts:23`）为 `isAllowingTraffic(modelKey: string, cooldownSeconds: number)`。**修正**：传入对应冷却秒数（如资产/全局默认 `60`）。
  5. **OCR / ASR 缺少 `agentTrace` 底层透传**：方案 §2.1.3 #5 与 T3 仅改 `types.ts`、`ocr.ts`、`speech.ts`，但真实源码 `packages/model-runtime/src/core/modality-pipeline.ts:223-255` 与 `async-job-engine.ts` 均无 `agentTrace` 字段处理与落库逻辑，且 `AsrAsyncSubmitRequest`（`types.ts:740-743`）也缺少 `agentTrace`。**修正**：T3 显式补充改造 `modality-pipeline.ts` 与 `async-job-engine.ts`，将 `agentTrace` 写入 `model_invocation_logs.agent_trace_json`。

---

### P1 重要项（实施前补齐方案与任务清单）

#### F-04：`PATCH /agent/turns/:turnId`（`editQueuedTurn`）存在模态与附件门禁绕过缺口
- **证据**：`apps/api/src/modules/agent/agent-turn-control.service.ts:493-520` 允许编辑 `QUEUED` Turn 的 `text` 和 `fileIds`，方案未覆盖该端点。
- **影响**：客户端可先发纯文本入队，再通过 `PATCH /turns/:turnId` 注入非法模态或未确认/跨租户 `fileIds`，绕过 BR-04。
- **可执行动作**：在 `TECH_DESIGN §2.1.3` 与 T5 中补齐 `editQueuedTurn` 的批量 `fileIds` 归属校验 + `validateAttachmentAgainstCapabilities` 契约校验 + 纯附件非空校验。

#### F-05：`chat_attachment` 预签名场景上限单一化与扩展名映射缺口
- **证据**：
  - `packages/core-domains/src/file/file.service.ts:163-177, 342-349` 仅按场景级单一 `maxSizeBytes` 校验；若将 `chat_attachment` 上限一刀切改为 50MB，超大图片/文档可在 `presign` 阶段上传 COS 形成孤儿对象。
  - `file.service.ts:23-41` 的 `MIME_TO_DEFAULT_EXT` 缺少 `audio/mp4`、`audio/x-m4a`、`video/quicktime`。
- **可执行动作**：在 `file-scene-policy.registry.ts` / `file.service.ts` 为 `chat_attachment` 增加按模态单文件上限校验（复用 `CHAT_ATTACHMENT_MODALITY_DEFAULTS`），并补齐上述 3 个 MIME 默认扩展名。

#### F-06：Worker 装配依赖、物化错误透出与 `CoreChatContentPart` 扩展缺口
- **证据**：
  - `apps/agent-worker/src/worker-app.ts:284-301` 与 `packages/agent-runtime/src/adapters/executor-facade.ts:98-117` 未将 `redis`、`capabilityIntrospector`、`fileParseCacheRepo` 注入 `createAgentRunExecutor`；`read-attachment.tool.ts:34,103` 的 `decodeAttachmentBuffer` 未导出且未注入缓存读端口。
  - `packages/agent-runtime/src/core/engine.ts:458-490` 捕获 `prepareRunContext` 异常时固定记录 `INTERNAL_ERROR`，未说明如何把 `MEDIA_DURATION_EXCEEDED` 或桥接失败中文文案经 SSE `error` / `tool.progress(failed)` 透出前端。
  - `packages/agent-runtime/src/core/types.ts:29-31` 的 `CoreChatContentPart` 仅含 `text | image`，未对齐 `model-runtime` 的 `ChatContentPart`（`audio / video / file`）；另 `vercel-driver.ts:148` 对 `audio` 拼了 `audio/${format}`（如 `audio/mp3`），NATIVE 音频联调时需核验 Anthropic/Gemini 兼容度。
- **可执行动作**：在 `TECH_DESIGN §2.3.4` 与 T4 补齐上述文件改动清单，明确物化失败通过 `tool.progress` + SSE `error` 透出业务中文原因并终止 Turn，同时在 `core/plugin.ts` 新增 `effectiveEnableThinking` 字段。

#### F-07：前端 4 处真实源码缺口（`StepRail`、附件类型、纯附件发送拦截、重试 `turnId` 丢失）
- **证据**：
  1. `packages/ui/src/surfaces.tsx:22-130`：`StepRailItem` 当前不支持多附件聚合可展开子项，但 T6 未列该文件。
  2. `apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx:28-32`：`UploadedAttachmentItem` 仅有 `{ fileId, fileName, mimeType }`，缺 `sizeBytes` / `durationSeconds`（与 `CODE_DESIGN §6:643-644` 冲突）。
  3. `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:515-516`：`if (!content) return;` 阻断纯附件直发（违背 BR-12）。
  4. `apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:369-401`：SSE `error` 事件处理将 `streaming.turnId` 置为 `''`（重试按钮拿不到 `turnId`），且 `turn/state_changed(QUEUED)` 未清除历史 `errorMessage`。
- **可执行动作**：在 T6 补充 `packages/ui/src/surfaces.tsx` 扩展与画廊状态矩阵；在 T7 补充上述 3 处 `WorkbenchComposer.tsx` / `useWorkbenchController.ts` 改造点。

---

### P2 建议项（减法优化与细节校准）

#### F-08：MVP 减法建议 — 延后解析缓存「> 256KB 落 COS」旁路存储
- **分析**：PG `text` 字段原生自带 TOAST 压缩与行外存储（数百 KB 至 2MB 文本压缩后体积很小，不拖慢主表扫描）。当前为罕见的 >256KB 文本在 `executor-facade` 中额外注入 `storageRegistry`、维护 PG+COS 双介质读写与 COS 缓存清理分支，增加了实现与测试复杂度。
- **建议**：MVP 阶段解析正文统一直存 PG `parsed_text`（配合理上限如 2MB 安全截断 + `char_count` 标记），`cos_object_key` 列可暂不启用或延后；Redis 24h 热缓存继续只缓存 ≤ 64KB 文本，超 64KB 直接走 PG。可省去 Worker 侧 COS 写入装配与清理逻辑，且完全满足 NFR-02 与 AC-08。

#### F-09：文档路径/符号校准与 2 处边界细节
- **路径与符号校准**：
  - `storage-file.repo.ts` → 实际路径 `packages/db/src/repositories/file.repository.ts`；
  - `RedisKeys` → 实际位于 `packages/shared/src/tenant.ts:41-186`（非 `realtime.ts`）；
  - `SendMessageBodySchema` → 实际位于 `apps/api/src/modules/agent/merchant-agent.routes.ts:47-59`（非 `packages/shared/src/agent.ts`）；
  - `CODE_DESIGN §1:96` 访问 `a.configJson?.contextWindowTokens` 需对 `ModelConfigJson` 联合类型做安全收窄。
- **边界细节**：
  - `packages/agent-runtime/src/core/compaction.ts:132-135` 压缩非 `string` 多模态消息时目前整条替换为 `'[多模态消息]'`，建议保留其中 `text` part 再折叠媒体占位，避免丢失用户指令文字。
  - `apps/web-merchant/src/pages/workbench/workbench-sse-reducer.ts:50-52` 乐观消息去重仅比对 `content`，连续发送纯附件消息（`content === ''`）时可能误匹配，建议同步核对 `fileIds`。

---

## 4. UI 门禁与复用专项核查（`lingshu-ui-ux`）

| 检查项 | 核查结果 | 说明 |
|---|---|---|
| 零紫色 / 三层 Token / 无原生表单控件（U1–U4） | 通过 | 方案明确复用 `@lingshu/ui` 与 `tokens.css`，经核实 `WorkbenchComposer.tsx` / `WorkbenchMessageFeed.tsx` 现状无裸原生控件 |
| 新增 `@lingshu/ui` 登记画廊 `registry.ts`（U5） | 通过（复评确认） | `AudioRecorderBar` 与 `StepRail` 多附件可展开能力均已纳入 T6 与管理端画廊 `registry.ts` / `AiTeamSection.tsx` 状态矩阵 |
| 工作台零抽屉与五类动作契约（U7/U8） | 通过 | 无 `Drawer`，录音条与失败重试条均属 Composer / Feed Chrome，未私自扩展 A2UI 动作契约 |
| 人类可读名称优先（防裸露 `fileId`） | 通过 | `ProjectedSessionMessage.attachments` 批量回填 `fileName` / `mimeType` / `sizeBytes`，替换当前 `附件 ${idx + 1}` 硬编码 |

---

## 5. 待验证事项与业务测试缺口回传

- **待验证事项**：
  1. `packages/model-runtime/src/protocols/vercel-driver.ts:148` 对 NATIVE `audio` 拼接 `audio/${format}`（如 `audio/mp3`），需在接入 Anthropic/Gemini 等非 OpenAI 协议驱动时实测 MIME 兼容性。
- **测试重点（供实施与验收阶段覆盖）**：
  - 现有 PRD AC-01 ~ AC-11 覆盖度完整，实施后须在真机 PG + Redis 集成测试中补齐 4 条高风险反例：① `POST /turns/:turnId/retry` 重试后发给 LLM 的消息无双 `user` 重复；② 纯语音/扫描件第 2 轮追问命中历史物化内容且零重复扣费；③ `PATCH /turns/:turnId` 塞入非法模态/跨租户 `fileId` 被拦截；④ 长音频（>60s）异步 ASR 轮询中触发 `AbortSignal` 及时中止。

---

## 6. 范围收敛建议

- **本次必须补齐**：F-01、F-02、F-03（P0），以及 F-04、F-05、F-06、F-07（P1）。
- **可以删除或延后**：F-08（>256KB 解析文本落 COS 旁路存储，建议 MVP 延后，统一走 PG TOAST + Redis ≤64KB 热缓存）。
- **保持现状**：其余架构选型（D2 能力自省 2s 微缓存、D4 纯 TS 媒体头探测、D5 `tool.progress` 向后兼容扩展 `details`）均简洁合理，保持现状即可。
