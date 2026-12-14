# Feature 956 代码评审报告（Code Review）

> 评审对象：Feature 956（全模态能力自省与 Agent 工作台端到端联动）全部代码变更  
> 需求与设计基线：[BRIEF.md](../BRIEF.md) · [spec/PRD.md](../spec/PRD.md) · [design/TECH_DESIGN.md](../design/TECH_DESIGN.md) · [review/design_review.md](design_review.md)  
> 比较基线：`HEAD = 11c33b24b02be5fdc551bd623c8b185703296a27`（工作区未暂存变更 + 新增未跟踪文件，已从混合工作区中按 T1–T7 精确剥离 954/957 无关改动）  
> 评审日期：2026-12-14（初审）；2026-12-14（复审）

---

## 1. 总体结论

**总体结论：有条件合并（Approved with Conditions）**（初审：修改后重新审查 → 复审：全部 P0/P1 阻断项已关闭）

**核心依据**：
1. **全部阻断项已关闭并通过实测复验**：初审识别的 **1 项 P0**（`P0-1` 畸形能力响应白屏）与 **3 项阻断级 P1**（`P1-1` 能力校验 fail-open、`P1-2` NATIVE 视频与异步 ASR 真实时长兜底、`P1-3` 录音计时器 `aria-live` 读屏噪音）以及 **1 项同批修复建议 P1-4**（契约加载/失败态、思考模式同步、麦克风按钮状态反转、Compaction 当轮多模态保留）均已按最小修复闭环，并补齐了 Design Review 指定的 3 条高风险反例单测（原位重试无双 `user`、长音频异步 ASR `AbortSignal` 取消、`step-loop` `always_on` 放行与 `affinityKey` 透传）。
2. **真机 PG + Redis 与全量回归全绿**：Feature 956 全部受影响模块的单测、全量 `@lingshu/web-merchant`（24/24 文件、112/112 用例，含 `src/App.test.tsx`）以及真机 PostgreSQL + Redis 集成测试（`model-runtime`、`db`、`agent-runtime`、`api` 含 `agent-hitl-presets-skills-replay` 存量回归）全部退出码 0；双 UI Skill（`lingshu-ui-ux` + `web-design-guidelines` 逐行审计）P0/P1 清零。
3. **唯一合并前置条件**：Feature 956 自身在 `pnpm check:constraints` 中保持 **0 违例**；但当前混合工作区存在其他 Feature（957 等）未提交文件触发的 6 项约束报错（`gateway-stage.css`、`dialog.tsx`、`AdminKybDetailPage.tsx`、`AdminKybPage.tsx`、`AdminOrdersPage.tsx`），提交/合并时需按 Feature 956 文件边界隔离提交或在合入前使全仓 `pnpm check:constraints` 退出码为 0。

---

## 2. 评审范围、验证证据与 AC 覆盖矩阵

### 2.1 变更范围与比较基线
- **Git HEAD**：`11c33b24b02be5fdc551bd623c8b185703296a27`（staged 为空；以下仅计入 Feature 956 归属文件，排除同工作区中 954/957 未提交文件）。
- **核心修改文件（T1–T7）**：
  - `packages/shared`：`multimodal-capabilities.ts`（新增）、`ids.ts`、`agent.ts`、`errors.ts`、`realtime.ts`、`tenant.ts`、`index.ts`
  - `packages/core-domains`：`file/file-scene-policy.registry.ts`、`file/file.service.ts`、`file/file-query.port.ts`、`file/file.store.ts`
  - `packages/db`：`migrations/0026_storage_file_parse_caches.sql`（新增）、`schema/storage.ts`、`repositories/file-parse-cache.repo.ts`（新增）、`repositories/file.repository.ts`、`repositories/agent-turn-control.repo.ts`、`index.ts`
  - `packages/model-runtime`：`core/capability-introspector.ts`（新增）、`types.ts`、`index.ts`、`capabilities/ocr.ts`、`capabilities/speech.ts`、`core/modality-pipeline.ts`、`core/async-job-engine.ts`、`core/async-job-helpers.ts`
  - `packages/agent-runtime` & `apps/agent-worker`：`adapters/input-materializer.ts`（新增）、`adapters/media-duration-probe.ts`（新增）、`adapters/executor-facade.ts`、`adapters/builtin-tools.ts`、`adapters/read-attachment.tool.ts`、`adapters/model-runtime.adapter.ts`、`core/{types,plugin,session-format,context,compaction,engine-prepare,engine,step-loop}.ts`、`apps/agent-worker/src/worker-app.ts`
  - `apps/api`：`app.ts`、`modules/agent/{merchant-agent.routes,merchant-agent-turn.routes,agent.service,agent-turn-control.service,agent-session-snapshot.service}.ts`
  - `packages/ui`、`apps/web-admin`、`apps/web-merchant`：`packages/ui/src/ai/audio-recorder-bar.tsx`（新增）、`packages/ui/src/{surfaces,index}.tsx`、`packages/ui/src/ai/{ai-chat-composer,workbench-feed-chrome}.tsx`、`apps/web-admin/src/gallery/{registry.ts,sections/AiTeamSection.tsx}`、`apps/web-merchant/src/hooks/{use-agent-capabilities,use-audio-recorder}.ts`（新增）、`apps/web-merchant/src/{api/agent-api.ts,pages/WorkbenchPage.tsx}`、`apps/web-merchant/src/pages/workbench/{WorkbenchComposer,WorkbenchMessageFeed,useWorkbenchController,workbench-rules,workbench-sse-reducer}.ts(x)`

### 2.2 已执行命令与实测结果（2026-12-14 复审更新）

| 验证项 | 执行命令（工作目录：仓库根） | 退出码 | 实际观察 |
|---|---|---|---|
| 工程约束门禁 | `pnpm check:constraints` | 1 | **Feature 956 自身 0 违例**；报错 6 项均属同工作区其他未提交 Feature（`gateway-stage.css`、`dialog.tsx`、`AdminKybDetailPage.tsx`、`AdminKybPage.tsx`、`AdminOrdersPage.tsx`） |
| Shared 单测 | `pnpm --filter @lingshu/shared exec vitest run src/multimodal-capabilities.test.ts` | 0 | 1 file / 4 tests 通过 |
| Model Runtime（真机 Redis） | `TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/model-runtime exec vitest run src/core/capability-introspector.test.ts` | 0 | 3/3 通过（含 Redis 熔断降级与恢复） |
| DB 解析缓存（真机 PG） | `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_RLS_DATABASE_URL=... pnpm --filter @lingshu/db exec vitest run src/repositories/file-parse-cache.pg.integration.test.ts` | 0 | 1/1 通过（同租户幂等 upsert + 跨租户隔离） |
| Agent Runtime（真机 PG+Redis） | `TEST_DATABASE_URL=... TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/agent-runtime exec vitest run src/adapters/input-materializer.test.ts src/core/multimodal-engine.test.ts` | 0 | 2 files / 10/10 通过（含缓存命中零重复调用、WAV/MP4 真实时长拦截、异步 ASR 超限与 `AbortSignal` 取消、原位重试无双 `user`、Compaction 多模态保留、`always_on` 与 `affinityKey` 透传） |
| API 多模态门禁与重试（真机 PG+Redis） | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/api exec vitest run test/agent-multimodal-capabilities.pg-redis.integration.test.ts` | 0 | 1/1 通过（含能力脱敏、余额最前置、跨租户 404、OFF 模态 400、纯附件、PATCH 门禁、原位重试、能力自省异常 fail-closed 503 与纯文本降级放行） |
| API Agent 存量回归（真机 PG+Redis） | `TEST_DATABASE_URL=... TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/api exec vitest run test/agent-hitl-presets-skills-replay.pg-redis.integration.test.ts` | 0 | 4/4 通过（确认无回归） |
| UI 组件单测 | `pnpm --filter @lingshu/ui exec vitest run src/ai/audio-recorder-bar.test.tsx` | 0 | 3/3 通过 |
| 商家端全量单测回归 | `pnpm --filter @lingshu/web-merchant test` | **0（通过）** | **24/24 files、112/112 tests 全部通过**（含 `src/App.test.tsx` 14/14 与 `workbench-capabilities.test.tsx` 6/6） |

### 2.3 AC 覆盖核对

| AC | 状态 | 证据 / 缺口说明 |
|---|---|---|
| AC-01 | 已通过 | `capability-introspector.ts` + 真机 Redis 熔断单测 3/3 通过 |
| AC-02 | 已通过 | `agent.service.ts:getCapabilities` + `agent-multimodal-capabilities.pg-redis.integration.test.ts` 断言黑名单通过 |
| AC-03 | **已通过（复审关闭）** | 三态思考与 Queue/Steer 边界已实现；`useAgentCapabilities` 已加 `isValidAgentCapabilitiesDto` 防白屏，加载/失败态置灰并提供重试且不阻断纯文本（`workbench-capabilities.test.tsx` 6/6 + `App.test.tsx` 14/14 通过） |
| AC-04 | **已通过（复审关闭）** | 录音/试听/纯附件直发主链路已通；`WorkbenchComposer` 已修正 `!recorder.supported` 隐藏、`DEGRADED` 置灰并附原因（`workbench-capabilities.test.tsx` 覆盖；仅缺独立 `useAudioRecorder` 钩子单测，非阻断） |
| AC-05 | **已通过（复审关闭）** | 草稿标红防呆与一键移除已通过单测；`WorkbenchPage.tsx:108-114` 已在契约热变更时同步 `draft.thinkingMode` |
| AC-06 | **已通过（复审关闭）** | `agent.service.ts:202-213` 与 `agent-turn-control.service.ts:119-127` 已改 fail-closed（503 `MODEL_CAPABILITY_UNAVAILABLE`），真机 PG+Redis 集成测试实测通过 |
| AC-07 | **已通过（复审关闭）** | 智能分流与分级保留已实现，`compaction.ts:174` + `engine-prepare.ts:368-406` 已修复 Compaction 当轮 NATIVE 图片保留并由 `multimodal-engine.test.ts:220` 覆盖（扫描件 PDF OCR 完整端到端联调待真实三方供应商环境验收） |
| AC-08 | 已通过 | `file-parse-cache.pg.integration.test.ts` + `input-materializer.test.ts` 真机 PG+Redis 验证缓存命中零扣费与跨租户隔离 |
| AC-09 | **已通过（复审关闭）** | NATIVE 视频与异步 ASR 真实时长兜底已补齐（`input-materializer.ts:738-745, 817-827`），原位重试无双 `user`（`multimodal-engine.test.ts:76`）与异步 ASR `AbortSignal` 取消止损（`input-materializer.test.ts:349`）均已实测通过 |
| AC-10 | **已通过（复审关闭）** | `computeDynamicCompactionBudget`、`step-loop.ts` `always_on` 放行 `reasoning-delta` 与 `affinityKey=sessionId` 已由 `multimodal-engine.test.ts:76` 自动化覆盖通过 |
| AC-11 | **已通过（复审关闭）** | Feature 956 自身 `pnpm check:constraints` 0 违例，`web-design-guidelines` 逐行审计 P0/P1 清零（`P1-3` 已关闭） |

---

## 3. 关键发现（按优先级排序）

### P0（阻断合并）

#### ~~P0-1~~【已关闭 — 2026-12-14 复审通过】：`useAgentCapabilities` 未校验响应结构，导致畸形/旧版响应引发工作台白屏崩溃并击穿存量测试
- **复审关闭依据**：
  - `apps/web-merchant/src/hooks/use-agent-capabilities.ts:13-23, 53-56` 已新增 `isValidAgentCapabilitiesDto(data)` 结构守卫，非法包体按 `status = 'error'` 处理且不污染 `capabilities`；
  - `apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx:107` 已同步防御 `props.capabilities?.modalities ? props.capabilities : null`；
  - 实测 `pnpm --filter @lingshu/web-merchant test` 全量 24/24 文件、112/112 用例全部通过（含 `src/App.test.tsx` 14/14 与 `workbench-capabilities.test.tsx:77`）。

---

### P1（重要问题）

#### ~~P1-1~~【已关闭 — 2026-12-14 复审通过】：`sendMessage` 与 `editQueuedTurn` 在能力自省异常时 fail-open，可绕过 BR-04 附件模态强门禁
- **复审关闭依据**：
  - `apps/api/src/modules/agent/agent.service.ts:202-213` 与 `apps/api/src/modules/agent/agent-turn-control.service.ts:119-127` 已改为 `fileIds.length > 0` 时 fail-closed 抛出 `503 MODEL_CAPABILITY_UNAVAILABLE`（透传已有 `AppError`），仅纯文本允许降级放行；
  - 真机 PG+Redis 集成测试 `apps/api/test/agent-multimodal-capabilities.pg-redis.integration.test.ts:327-352` 已补充验证并实测通过。

#### ~~P1-2~~【已关闭 — 2026-12-14 复审通过】：NATIVE 视频与长音频异步 ASR 缺少真实时长兜底校验（违背 BR-08 三层校验）
- **复审关闭依据**：
  - `packages/agent-runtime/src/adapters/input-materializer.ts:738-745` 已在异步 ASR `SUCCEEDED` 分支补齐 `durationMs / 1000 > maxDurSec` 校验并抛出 `400 MEDIA_DURATION_EXCEEDED`；
  - `packages/agent-runtime/src/adapters/input-materializer.ts:817-827` 已在 NATIVE 视频签发 URL 前读取 buffer 并调 `probeMediaDurationSeconds` 校验上限；
  - 真机 PG+Redis 测试 `packages/agent-runtime/src/adapters/input-materializer.test.ts:349` 已覆盖超 120s MP4 视频拦截与异步 ASR 超限时长拦截并实测通过。

#### ~~P1-3~~【已关闭 — 2026-12-14 复审通过】：`AudioRecorderBar` 将 `aria-live="polite"` 挂在每秒变化的计时器上，造成严重读屏噪音（a11y P1）
- **复审关闭依据**：
  - `packages/ui/src/ai/audio-recorder-bar.tsx:58-70` 已将计时器改为 `role="timer" aria-live="off"`，并将 `aria-live="polite"` 移至状态文本 `<span>`；
  - `packages/ui/src/ai/audio-recorder-bar.test.tsx` 3/3 通过，离线逐行审计确认无剩余 P0/P1 a11y 缺陷。

#### ~~P1-4~~【已关闭 — 2026-12-14 复审通过】：工作台能力契约状态机与多轮 Compaction 边界存在 3 处行为偏差
- **复审关闭依据**：
  1. `apps/web-merchant/src/pages/WorkbenchPage.tsx:100-114` 已透传 `capabilitiesStatus` / `onRefreshCapabilities` 并在 `useEffect` 中随 `thinkingControl` 同步 `draft.thinkingMode`；`WorkbenchComposer.tsx:479-520` 在加载/失败态置灰附件入口并提供「重试能力同步」按钮且不阻断纯文本发送；
  2. `apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx:522-550` 已修正为 `recorder.supported && audioStatus !== 'OFF'` 时渲染麦克风，且 `audioStatus === 'DEGRADED'` 时置灰展示 `audioDegradedReason`；
  3. `packages/agent-runtime/src/core/compaction.ts:174` 返回 `retainedItems`，`packages/agent-runtime/src/core/engine-prepare.ts:368-406` 在 Compaction 当轮继续对尾部未压缩消息执行 `applyMultimodalHistoryRetention`（并已切换 `getConfirmedFilesBatch`）；
  4. `workbench-capabilities.test.tsx:84, 180` 与 `multimodal-engine.test.ts:220` 均已实测通过。

---

### P2（非阻断建议）

1. **权限校验前置**（`apps/api/src/modules/agent/agent-turn-control.service.ts:563-572`）：`editQueuedTurn` 的事务外 `preCheck` 建议先调用 `assertTurnOperatorPermission` 再执行 `assertTurnFilesCompatibleWithPolicy`，避免无权操作者探测目标 Turn 的策略配置。
2. **消除 Worker 侧 N+1 查库（铁律 #11）**（`packages/agent-runtime/src/adapters/input-materializer.ts:351-353`）：`engine-prepare.ts:377` 已改用 `getConfirmedFilesBatch`，`input-materializer.ts:351` 仍为 `Promise.all(getConfirmedFile)`，后续可一并切为批量查询。
3. **草稿音频 Blob URL 释放**（`apps/web-merchant/src/pages/workbench/useWorkbenchController.ts:657`）：点击「挂入草稿」后通过普通发送按钮清空草稿时，未对 `snapshotDraft.attachments` 的 `previewUrl` 调用 `URL.revokeObjectURL`，存在轻微内存泄漏。
4. **自省微缓存旧版本清理**（`packages/model-runtime/src/core/capability-introspector.ts:87, 235`）：`microCache` 按 `${snapshot.version}:${profileKey}` 缓存，版本递增后旧条目未淘汰，建议在 `microCache.size > 200` 时清理已过期条目。
5. **BRIDGE 历史图片防重复占位**（`packages/agent-runtime/src/core/context.ts:204`）：与 `audio`/`document` 一致，追加 `[历史图片：${meta.fileName}]` 前判断 `!baseText.includes(\`[附件内容：\${meta.fileName}]\`)`。
6. **文案对齐 PRD**（`packages/ui/src/ai/audio-recorder-bar.tsx:93, 105`、`apps/web-merchant/src/hooks/use-audio-recorder.ts:195`、`apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx:530`）：按钮/提示文案可与 PRD COPY-04/06/07 保持一致。

---

## 4. 双 UI Skill 门禁逐行审计记录

### 4.1 `lingshu-ui-ux` 核查
- **零紫色 & 三层 Token（U1–U3）**：通过。`audio-recorder-bar.tsx`、`surfaces.tsx`、`ai-chat-composer.tsx`、`workbench-feed-chrome.tsx` 均严格使用 `bg-surface-subtle`、`bg-danger`、`text-warning`、`text-content-muted`、`@utility num` 等语义 Token。
- **零原生控件 & 业务只写布局（U4）**：通过。`apps/web-merchant` 新增/修改代码中无原生 `<button>/<input>/<select>/<textarea>`，无硬编码颜色/圆角/阴影类。
- **画廊登记（U5）**：通过。`AudioRecorderBar` 已登记 `apps/web-admin/src/gallery/registry.ts:108`，并在 `AiTeamSection.tsx:310-350` 补齐正常/警戒/上传三态与 `StepRail` 多附件展开样张。
- **工作台零抽屉与五类动作（U7/U8）**：通过。无新增 `Drawer`，原位重试与录音条均位于工作台 Chrome 层，未私自扩展 A2UI 动作契约。
- **人类可读名称优先**：通过。历史气泡批量回填 `fileName`/`sizeBytes`/`modality`，失效文件降级展示「已失效附件」，不裸露 `fileId`。

### 4.2 `web-design-guidelines` 离线逐行审计（`file:line`，2026-12-14 复审更新）

```text
## packages/ui/src/ai/audio-recorder-bar.tsx
✓ pass (P1-3 closed: role="timer" aria-live="off" on timer L61-63, aria-live="polite" on status span L58, motion-safe:animate-pulse, aria-hidden on icons)

## packages/ui/src/surfaces.tsx
✓ pass (native <button type="button"> with aria-expanded, focus-visible ring, decorative icons aria-hidden="true")

## packages/ui/src/ai/ai-chat-composer.tsx
packages/ui/src/ai/ai-chat-composer.tsx:218 - [P2] native title attribute used for incompatible hint (keyboard/touch users cannot hover; acceptable as secondary since InlineCallout summarizes above)

## packages/ui/src/ai/workbench-feed-chrome.tsx
✓ pass (semantic <button type="button">, disabled state handled, tabular-nums on metadata, no empty <p> when content is blank)

## apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx
✓ pass (P1-4 closed: mic rendered only when recorder.supported && audioStatus !== 'OFF', disabled with reason on DEGRADED; capabilities loading/error fallback with retry button)
apps/web-merchant/src/pages/workbench/WorkbenchComposer.tsx:332 - [P2] ObjectURL previewUrl only revoked on single remove / direct send, leaked when cleared via normal send or unmount

## apps/web-merchant/src/pages/workbench/WorkbenchMessageFeed.tsx
✓ pass
```

---

## 5. 待验证事项与合并前置条件（2026-12-14 复审更新）

1. **已关闭的高风险反例验证**：
   - ~~`POST /turns/:turnId/retry` 原位重试无双 `user` 消息~~：已由 `packages/agent-runtime/src/core/multimodal-engine.test.ts:76` 自动化验证通过；
   - ~~长音频异步 ASR 轮询中 `AbortSignal` 取消止损~~：已由 `packages/agent-runtime/src/adapters/input-materializer.test.ts:349` 自动化验证通过；
   - ~~`step-loop.ts` `thinkingPolicy=always_on` 放行 `reasoning-delta` 与 `affinityKey=sessionId` 透传~~：已由 `packages/agent-runtime/src/core/multimodal-engine.test.ts:76` 自动化验证通过。
2. **非阻断运行期观察项**：
   - `vercel-driver.ts:148` NATIVE 音频 MIME 兼容性（Design Review R6）：后续接入 Anthropic/Gemini 供应商做 NATIVE 音频时，需在真实供应商环境实测 `audio/mp3` vs `audio/mpeg` 兼容性；
   - 扫描件 PDF OCR 完整端到端联调与 `useAudioRecorder` 浏览器真机录音体验：建议在提测/预发环境配合真实 OCR/ASR 供应商做一次人工走查。
3. **合并前置条件（同工作区隔离提醒）**：`packages/ui/src/ai/gateway-stage.css`、`packages/ui/src/dialog.tsx`、`apps/web-admin/src/pages/kyb/AdminKybDetailPage.tsx`、`AdminKybPage.tsx`、`apps/web-admin/src/pages/orders/AdminOrdersPage.tsx` 的 6 项 `pnpm check:constraints` 报错归属同工作区其他 Feature，提交 Feature 956 时应严格隔离提交范围，并在全仓合并前确保 `pnpm check:constraints` 退出码为 0。
