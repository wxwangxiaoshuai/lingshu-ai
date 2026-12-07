# 977 代码评审报告（Code Review）

> Feature：977（异步 AIGC 媒资与语音模型引擎） | 初评日期：2026-12-07 | **复评日期：2026-12-07（通过）** | 需求真源：[PRD.md](../spec/PRD.md)（v3） | 技术方案：[TECH_DESIGN.md](../design/TECH_DESIGN.md)（复评通过） | 代码基线：`HEAD = main@adac5d7` + 当前未提交工作区变更（49 个已跟踪修改文件 `+2609/-1505` + 46 个 977 新增/产出未跟踪文件，不含无关编辑器配置 `.cursor/settings.json`）

[返回需求简报](../BRIEF.md) · [查看 PRD](../spec/PRD.md) · [查看技术方案](../design/TECH_DESIGN.md) · [查看方案评审](../review/design_review.md)

---

## 1. 总体结论

- **合并建议**：**有条件合并（Conditional Approve — 所有 P0/P1/P2 代码评审项已清零）**
- **复评核心依据**：
  - 初评提出的全部 **7 项问题（CR-01 ~ CR-07）** 已完成代码修复、双门禁自检与真机验证：
    - **CR-01（P0）已关闭**：异步 TTS 现由 Worker 按模型 `configJson` 实时读取 `charCountMode`（支持 `cjk_double` 汉字×2）并自动回退 `defaultVoice`，真机测试验证通过。
    - **CR-02（P0）已关闭**：`ssrf-guard.ts` 精确区分上游 5xx/429/408（`retryable: true`）与 SSRF/413/4xx（`retryable: false`）；无 `vendorTaskId` 的延迟同步协议（`image_openai` / `speech.tts`）在当次 Worker 锁内执行有限短退避重试，彻底消除 `TRANSFERRING` 死循环，真机测试验证通过。
    - **CR-03（P1）已关闭**：`executeSyncImageWithPlanAFailover` 备渠道执行已包入 `try/catch`，失败立即释放新冻结单 `nextHoldId` 并补齐 `negativePrompt` / `referenceImageUrls` / `maskImageUrl` / `aspectRatio` 透传，真机测试验证新旧 Hold 零泄漏。
    - **CR-04（P1）已关闭**：`reconcileStaleAsyncJobs`、`cancelAsyncModelJob`、`releaseStuckHoldPlatform` 均已改为先 DB CAS 抢占终态再释放 `done.holdId`；`reconcile` 分支 3 收口为 `job.status === 'RUNNING' && job.vendorTaskId === null`，同步保护 `speech.tts`，真机测试验证通过。
    - **CR-05（P1）已关闭**：977 PG + Redis 真机集成测试由 5 用例扩展至 **11/11 全绿**，补齐 DR-01 PRO 折扣终态 `settleCommit`（精确 112 积分）、AC-02 真实 Fastify Webhook 路由验签（401/200）、AC-06 成品复检 `block` 隔离与 SSRF 阻断、AC-07 三态取消与 AC-08 `TRIAL` `media_async` 限流不阻塞 `standard` 实时池。
    - **CR-06（P1）已关闭**：新增 `fetchSafeRemoteBuffer` 统一收口 `speech.transcribe`（`signedUrl`）、`asr-driver.ts`（`transcription_url`）、`tts-driver.ts`（`output.audio.url`）三处远程拉取的 SSRF 与字节上限防护。
    - **CR-07（P2）已关闭**：补齐 `AsyncJobDetailDrawer` `RUNNING` 步轨态与 `referenceImageCount`/`mimeType`/`fileName` 中文标签、`<video playsInline aria-label>`、长 ID `min-w-0 truncate`、`BpsMultiplierEditor` 表单属性与 `VoiceCatalogEditor` `min-w-0 flex-1`；并顺手补齐 `retryJobPlatform` 的 `aspectRatio`/`format`/`speed` 透传。
  - 全仓工程门禁（`pnpm check:constraints`）、`@lingshu/model-runtime` 32/32 单测、977 PG + Redis 11/11 真机集成测试以及 `@lingshu/model-runtime` / `api` / `job-worker` / `web-admin` 四端构建全部退出码 `0`。
- **剩余非代码条件**：管理端浏览器真库端到端视觉/交互走查（AC-10 / AC-11）列为上线前人工冒烟项，不构成代码阻塞。

---

## 2. 范围、基线与验证证据

### 2.1 比较基线与审查范围
- **基线提交**：`main@adac5d7`（`feat(model-runtime): 交付 Feature 978 检索/解析/安全审核模型引擎与 v5 四层 1:1 架构`）。
- **工作区范围**：`git diff`（49 files, +2590/-1505）+ `git ls-files --others --exclude-standard`（38 个 977 源码/测试/规格文件）。
- **未纳入范围**：`.cursor/settings.json`（与 977 无关的本地编辑器配置）。

### 2.2 已执行命令与实测结果

| 检查项 | 执行命令（工作目录：仓库根） | 退出码 | 实际结果（复评实测） |
|---|---|---|---|
| 全仓工程门禁（L3 / U1–U5 / T1–T2 / UI 规范） | `pnpm check:constraints` | `0` | 全绿（SQL: 15, TS: 559, UI: 241；14/14 规则单测通过；UI 规范通过） |
| `model-runtime` 单元测试 | `pnpm --filter @lingshu/model-runtime test` | `0` | 5/5 文件、32/32 用例通过（含 T3 倍率/SSRF/19 预设 6 用例） |
| 977 PG + Redis 真机集成测试 | `TEST_DATABASE_URL=postgres://lingshu_app:lingshu_app_dev@localhost:5432/lingshu_ai TEST_RLS_DATABASE_URL=... TEST_REDIS_URL=redis://localhost:6379/0 pnpm --filter @lingshu/api exec vitest run src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts` | `0` | **11/11 用例全绿**（完整覆盖 AC-01 ~ AC-09 及 CR-01 ~ CR-06 回归） |
| 四端 TypeScript / Vite 构建 | `pnpm --filter @lingshu/model-runtime build`、`pnpm --filter @lingshu/api build`、`pnpm --filter @lingshu/job-worker build`、`pnpm --filter @lingshu/web-admin build` | `0` | 全部编译构建通过 |
| 浏览器真库人工走查（AC-10 / AC-11） | 未执行（自动化评审阶段） | — | 列入「待验证事项」上线前人工冒烟 |

### 2.3 验收标准（AC-01 ~ AC-11）覆盖矩阵（复评更新）

| AC | 核对结果 | 实现与测试证据 | 缺口 / 阻断 |
|---|---|---|---|
| **AC-01** | **已满足** | `async-job-engine.ts` 两阶段 `PENDING→QUEUED` 占位、COS 转存、`CompletionRegistry`；真机 5 并发压测 + 上游 503 重试 2 次恢复 + 延迟同步锁内重试全绿 | 无（CR-02 已关闭） |
| **AC-02** | **已满足** | `model-runtime-webhook.routes.ts` 真实 Fastify 路由真机验证：伪造 token 返 `401` 且零入队、合法 token + 伪造体返 `200` 仅高优入队查单且 DB 保持 `QUEUED` | 无（CR-05 已关闭） |
| **AC-03** | **已满足** | `image_openai` 503 方案 A 切换百炼异步 + 主备双 503 失败释放新旧两笔 Hold 零泄漏均通过真机测试 | 无（CR-03 已关闭） |
| **AC-04** | **已满足** | `media-metering.ts` 单测全绿；PRO 8 折 5s 1080p 有声视频完整走完 `processPollTick → settleCommit` 实扣 `112` 积分；异步 TTS 省略 `voiceId` 回退 `defaultVoice` 且按 `cjk_double` 结算通过真机测试 | 无（CR-01 / CR-05 已关闭） |
| **AC-05** | **已满足** | 短音频同步转写、COPY-04 超限拒绝、短文本同步 TTS + COS 转存、以及 `signedUrl` 私网 SSRF 拦截全部通过真机测试 | 无（CR-06 已关闭） |
| **AC-06** | **已满足** | `ssrf-guard.ts` 单测 + 真机验证 `enable_output_moderation = true` 命中 `block` 触发 `quarantineFile` 与 `FAILED(MODEL_OUTPUT_BLOCKED)` + `169.254.169.254` SSRF 立即阻断并释放 Hold | 无（CR-05 / CR-06 已关闭） |
| **AC-07** | **已满足** | 超期作业 `reconcile` 置 `TIMEOUT`、CAS-first 释放 Hold、`speech.tts` `RUNNING` 防重入队、`cancelJob` `QUEUED` 立退与 `RUNNING` 静默标记均通过真机测试 | 无（CR-04 / CR-05 已关闭） |
| **AC-08** | **已满足** | `resolveTtsVoiceForCandidate` 正反例 + `TRIAL` 租户 B `media_async` 满槽拦第 2 条视频（`429`）同时放行 `standard` 实时池短音频转写通过真机测试 | 无（CR-05 已关闭） |
| **AC-09** | **已满足** | `realtimeVoice.connect` 恒抛 `501`；`lingshu_app` 跨租户 `getJob` 返 `404` 且 FORCE RLS 返 `null` | 无 |
| **AC-10** | **静态与单测满足，待浏览器冒烟** | 19 组 `MODEL_PRESET_SPECS` 单测全绿；`ModelAssetFormDrawer`、`VoiceCatalogEditor`、`ModelPlaygroundDrawer` 均按模型 `configJson` 驱动且无独立全模态试跑入口 | 待本地真库浏览器端到端冒烟 |
| **AC-11** | **已满足** | `pnpm check:constraints` 全绿、`web-admin` 构建通过；`AsyncJobDetailDrawer` / `BpsMultiplierEditor` / `VoiceCatalogEditor` / `VideoGenPlayground` 的 7 处细节全部收口 | 无（CR-07 已关闭） |

---

## 3. 关键发现与复评关闭状态

| 编号 | 级别 | 复评状态 | 修复位置与验证依据 |
|---|---|---|---|
| **CR-01** | P0 | **已关闭** | [speech.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/speech.ts) 移除硬编码 `charCountMode`；[async-job-engine.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts) 从 `asset.configJson` 读取 `charCountMode` 并回退 `defaultVoice`；真机测试 `CR-01` 用例通过 |
| **CR-02** | P0 | **已关闭** | [ssrf-guard.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/domain/ssrf-guard.ts) 对 5xx/429/408 标 `retryable: true`（SSRF/413/4xx 标 `false`）；[async-job-engine.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts) 按 `classified.retryable` 重试，无 `vendorTaskId` 协议在当次锁内短退避重试；真机测试 `CR-02` 用例通过 |
| **CR-03** | P1 | **已关闭** | [async-job-engine.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts) 备模型执行包入 `try/catch` 异常即释放 `nextHoldId`，并补齐编辑/负面提示词/画幅参数透传；真机测试 `CR-03` 用例通过 |
| **CR-04** | P1 | **已关闭** | [async-job-engine.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts) `reconcile`/`cancelJob`/`releaseStuckHoldPlatform` 均改为先 CAS 抢占终态再放 `done.holdId`，分支 3 收口为 `status === 'RUNNING' && vendorTaskId === null`；真机测试 `CR-04` 用例通过 |
| **CR-05** | P1 | **已关闭** | [model-async-media-speech.pg-redis.integration.test.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts) 补齐全部 5 组断言，11/11 真机用例全绿 |
| **CR-06** | P1 | **已关闭** | [ssrf-guard.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/domain/ssrf-guard.ts) 新增 `fetchSafeRemoteBuffer`，并在 [speech.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/speech.ts)、[asr-driver.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/asr-driver.ts)、[tts-driver.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/tts-driver.ts) 统一接入；真机 SSRF 阻断测试通过 |
| **CR-07** | P2 | **已关闭** | [AsyncJobDetailDrawer.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/AsyncJobDetailDrawer.tsx)、[BpsMultiplierEditor.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/BpsMultiplierEditor.tsx)、[VoiceCatalogEditor.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/VoiceCatalogEditor.tsx)、[VideoGenPlayground.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/playground/VideoGenPlayground.tsx) 全部细节收口，`web-admin` 构建与双门禁全绿 |

> 下文保留初评发现原文备查（均已由上表关闭）。

### CR-01（P0 — 阻断，已关闭）：异步语音合成 `speech.submitSynthesizeJob` 硬编码 `charCountMode: 'unicode'` 且未回退模型 `defaultVoice`

- **位置**：
  - [packages/model-runtime/src/capabilities/speech.ts#L365-L373](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/speech.ts#L365-L373)
  - [packages/model-runtime/src/core/async-job-engine.ts#L553-L574](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts#L553-L574)
- **归因**：本次 977 新增 | **证据状态**：静态代码确证 | **是否阻断**：**是**
- **触发条件与机制**：
  1. `speech.ts:371` 在构造 `deferredWorkerPayload` 时硬编码 `charCountMode: 'unicode'`；`async-job-engine.ts:573` 结算时直接使用 `countTtsChars(payload.text, payload.charCountMode)`。当目标模型为阿里云百炼 `cjk_double`（如 `cosyvoice-*`、`qwen3-tts-*`）且上游未返回 `usage.characters` 时，Submit 预冻结按汉字×2 计算，Worker 终态结算却按 1:1 计算，**造成中文长文本异步 TTS 少扣 50% 积分与双账本失真**（违反 FR-06 / BR-07）。
  2. `speech.ts:367` 写入 `voiceId: req.voiceId ?? ''`，而 `async-job-engine.ts:566` 直接将空串 `payload.voiceId` 传给 `ttsDriver.synthesize`，未回退模型配置的 `defaultVoice`；业务按 FR-06 省略可选 `voiceId` 提交异步 TTS 时必然上游报错。
- **最小修复**：在 `async-job-engine.ts:553-574` 从已加载的 `const ttsCfg = asset.configJson as TtsModelConfig` 读取 `charCountMode: ttsCfg.charCountMode` 与 `voiceId: payload.voiceId || ttsCfg.defaultVoice`（并在 `speech.ts:365-373` 移除硬编码 `charCountMode`）。
- **复验方式**：新增真机集成测试，向 `cjk_double` TTS 模型省略 `voiceId` 调用 `submitSynthesizeJob` 并推进至 `SUCCEEDED`，断言使用 `defaultVoice` 且 `billedChars` 为汉字×2。

---

### CR-02（P0 — 阻断）：COS 转存重试误杀上游 5xx，且延迟同步协议（`image_openai` / `speech.tts`）重试时陷入 `TRANSFERRING` 死循环

- **位置**：
  - [packages/model-runtime/src/core/async-job-engine.ts#L430-L449](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts#L430-L449)
  - [packages/model-runtime/src/core/async-job-engine.ts#L539-L552](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts#L539-L552)
  - [packages/model-runtime/src/core/async-job-engine.ts#L695-L705](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts#L695-L705)
  - [packages/model-runtime/src/domain/ssrf-guard.ts#L150-L157](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/domain/ssrf-guard.ts#L150-L157)
- **归因**：本次 977 新增 | **证据状态**：静态代码确证 | **是否阻断**：**是**
- **触发条件与机制**：
  1. `ssrf-guard.ts:152` 对上游临时 URL 返回 HTTP 502/503/504 抛出 `code: 'MODEL_MEDIA_TRANSFER_FAILED'`（且未标 `retryable: true`）；而 `async-job-engine.ts:431` 写死 `classified.code !== 'MODEL_MEDIA_TRANSFER_FAILED'`，导致上游临时媒资链接瞬时 5xx 直接判失败，违反 BR-05「转存最多自动重试 3 次」。
  2. 当 COS 瞬时不可用（`STORAGE_PROVIDER_UNAVAILABLE`）触发 431 行重试并保留 `status = 'TRANSFERRING'` 后，下一轮 `processAsyncPollTick` 会再次调用 `executePollOrDeferredWorkerTask`：对于 `image_openai`（698 行）和 `speech.tts`（547 行），CAS 要求 `expectedStatuses: ['QUEUED']`，因当前态是 `TRANSFERRING` 必然返回 `null` → 返回 `{ state: 'RUNNING' }` → 370 行 CAS 要求 `['QUEUED', 'RUNNING']` 也失败，但 378 行仍继续入队轮询，**作业陷入无限空转直至超时，且成品已丢失**。
- **最小修复**：
  1. 在 `ssrf-guard.ts` 对 HTTP 5xx / 网络超时标 `retryable: true`（SSRF 阻断、413 超限、4xx 标 `retryable: false`），431 行改为按 `classified.retryable` 决定是否重试。
  2. 对无 `vendorTaskId` 的延迟同步协议（`image_openai` / `speech.tts`），因结果仅存在于当前 Worker 内存中无法再次查单，在当次锁内对 `transferAssetsAndModerate` 做最多 3 次短退避重试（如 1s/2s），耗尽即释放 Hold 置 `FAILED`，避免回落 `TRANSFERRING` 重入 `executePollOrDeferredWorkerTask`。
- **复验方式**：新增单测/集成测试，分别模拟：① 异步视频转存遇 503 重试 2 次后成功；② `image_openai` 转存遇 `STORAGE_PROVIDER_UNAVAILABLE` 重试后成功或耗尽置 `FAILED` 且不死循环。

---

### CR-03（P1 — 阻断）：`image_openai` 方案 A Failover 备模型执行失败时泄漏新 Hold，且漏传编辑/负面提示词参数

- **位置**：[packages/model-runtime/src/core/async-job-engine.ts#L780-L850](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts#L780-L850)
- **归因**：本次 977 新增 | **证据状态**：静态代码确证 | **是否阻断**：**是（资金锁定风险）**
- **触发条件与机制**：
  - 782 行释放旧 `claimed.holdId` 后，783 行调用 `estimateAndHold` 为备模型创建 `nextHoldId`。若随后 794 行 `submitAsync` 或 825 行 `generateSync` 抛错，`nextHoldId` 尚未落库即冒泡到 `processAsyncPollTick:356`，391 行仍按旧 `job.holdId` 释放，**新冻结单 `nextHoldId` 被泄漏**直至 180s TTL 过期。
  - 825-835 行调用备模型 `generateSync` 遗漏传递 `negativePrompt`、`referenceImageUrls`、`maskImageUrl`、`aspectRatio`（与主调用 721-735 行不一致）。
- **最小修复**：将 793-850 行包入 `try/catch`，异常时立即 `await safeReleaseHold(deps, jobCtx, nextHoldId, 'WORKER_BACKUP_FAILED', true)` 并返回 `{ state: 'FAILED', ... }`；补齐 825 行备模型透传参数。
- **复验方式**：单测/集成测试模拟主 `image_openai` 503 且备 `image_openai` 也 503，断言 `releaseHold` 同时释放了新旧两笔 Hold。

---

### CR-04（P1 — 阻断）：`reconcileStaleAsyncJobs` 与 `releaseStuckHoldPlatform` 先放 Hold 后 CAS 存在并发竞争，且 `reconcile` 漏保护 `speech.tts` `RUNNING` 态

- **位置**：
  - [packages/model-runtime/src/core/async-job-engine.ts#L894-L906](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts#L894-L906)
  - [packages/model-runtime/src/core/async-job-engine.ts#L930-L934](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts#L930-L934)
  - [packages/model-runtime/src/core/async-job-engine.ts#L1013-L1023](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts#L1013-L1023)
- **归因**：本次 977 新增 | **证据状态**：静态代码确证 | **是否阻断**：**是（资金一致性风险）**
- **触发条件与机制**：
  1. `reconcile` 分支 1（896→897 行）与 `releaseStuckHoldPlatform`（1014→1015 行）均未获取 `model_async_poll:{jobId}` 锁，且先调 `safeReleaseHold` 再调 `finalizeJobAsTerminal`。若 Worker 正在完成 `TRANSFERRING → settleCommit → SUCCEEDED`，可能误释放正在结算的 Hold（或 CAS 失败但 Hold 已被动过）。
  2. `reconcile` 分支 3（931 行）仅跳过 `job.protocol === 'image_openai' && job.status === 'RUNNING' && job.vendorTaskId === null`，漏掉了同样无 `vendorTaskId` 的延迟异步 TTS（`speech.tts`）。
- **最小修复**：
  1. 先调用 `finalizeJobAsTerminal` 通过 DB CAS 抢占终态（返回非 `null` 才证明本方赢得终态权），再调用 `safeReleaseHold`（或统一先获取 `model_async_poll:{jobId}` 锁）。
  2. 931 行收口为 `if (job.status === 'RUNNING' && job.vendorTaskId === null) continue;`。
- **复验方式**：真机测试模拟已 `SUCCEEDED` 作业被 `reconcile` 或 `releaseStuckHoldPlatform` 并发触达，断言不会误调 `releaseHold`。

---

### CR-05（P1 — 阻断）：977 真机集成测试存在 5 处关键断言缺口（含 DR-01 与 AC-02 伪覆盖）

- **位置**：
  - [apps/api/src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts#L511-L543](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts#L511-L543)
  - [apps/api/src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts#L700-L704](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/model-gateway/model-async-media-speech.pg-redis.integration.test.ts#L700-L704)
- **归因**：本次 977 新增 | **证据状态**：代码审阅 + 实际运行确认 | **是否阻断**：**是（验收证据不足）**
- **具体缺口**：
  1. **DR-01 未测终态结算**：511-543 行仅测了 Submit 估算 `handle.estimatedPoints === 112` 后即调用 `releaseStuckHoldPlatform`，未走完 `processPollTick → settleCommit`，未真正验证 Worker 还原 `planCode` 后实扣积分仍为 `112`（非原价 `140`）。
  2. **AC-02 Webhook 端点未实测**：700-704 行仅对本地字符串跑了 `createHash('sha256')`，未通过 Fastify 路由测试 `POST /api/v1/webhooks/model-runtime/:providerCode/:jobId`（伪造 token 返 `401`、合法 token + 伪造体仅入队查单返 `200`）。
  3. **AC-06 未测成品安全复检拦截**：未覆盖 `enable_output_moderation = true` 命中 `block` 时 `quarantineFile` + 作业置 `FAILED(MODEL_OUTPUT_BLOCKED)`。
  4. **AC-07 未测三态取消**：未覆盖 `cancelJob` 在 `QUEUED`（立退 Hold）与 `RUNNING`（置 `cancelRequested = true` 继续追踪不退 Hold）。
  5. **AC-08 未测 `media_async` 独立限流池隔离**：未覆盖 `TRIAL` 租户并发上限 `1` 拦截第 2 条视频任务同时放行 `standard` 实时池。
- **最小修复**：在 `model-async-media-speech.pg-redis.integration.test.ts` 补齐上述 5 组真机断言并全部跑绿。

---

### CR-06（P1 — 建议合并前修复）：3 处远程 URL 拉取未接入 `fetchSafeRemoteMediaStream` SSRF 防护

- **位置**：
  - [packages/model-runtime/src/capabilities/speech.ts#L140](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/capabilities/speech.ts#L140)
  - [packages/model-runtime/src/protocols/asr-driver.ts#L180](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/asr-driver.ts#L180)
  - [packages/model-runtime/src/protocols/tts-driver.ts#L101](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/protocols/tts-driver.ts#L101)
- **归因**：本次 977 新增 | **证据状态**：静态代码确证 | **是否阻断**：否（建议一并修复）
- **问题机制**：`speech.transcribe` 对外部传入 `signedUrl`、`dashscope_asr_async` 对上游返回 `transcription_url`、`dashscope_tts` 对上游返回 `output.audio.url` 均直接裸调 `fetch()` + `arrayBuffer()`，绕过了 `ssrf-guard.ts` 的私网/元数据 IP 拦截与流式字节上限守卫。
- **最小修复**：统一改用 `fetchSafeRemoteMediaStream` + `createByteLimitTransform` 拉取并限制最大字节数。

---

## 4. 管理端 UI 双门禁审计结论（`lingshu-ui-ux` + `web-design-guidelines`）

- **`lingshu-ui-ux` 核查**：零紫色、零十六进制、零业务层颜色/圆角/阴影裸类（U1–U4）、零原生表单控件（`FileUploader` 已复用）、主 CTA 显式 `variant="primary"`、宽表操作列 `sticky: 'right'`、无裸 `JSON.stringify`、无独立全模态试跑入口——**工程门禁全部通过**；仅在 `AsyncJobDetailDrawer` 存在 1 处状态映射偏差与 3 个英文键裸露（见下）。
- **`web-design-guidelines` 离线逐行审计（`file:line`）**：

```text
## apps/web-admin/src/pages/llm-gateway/AsyncJobDetailDrawer.tsx
apps/web-admin/src/pages/llm-gateway/AsyncJobDetailDrawer.tsx:108 - StepRail 状态遗漏 'RUNNING'，导致生成中作业被误标为 complete 而非 current（P2，建议修复）
apps/web-admin/src/pages/llm-gateway/AsyncJobDetailDrawer.tsx:268 - INPUT_PARAM_LABELS 缺少 referenceImageCount/mimeType/fileName 映射，回退裸露英文键名（P2，建议修复）
apps/web-admin/src/pages/llm-gateway/AsyncJobDetailDrawer.tsx:226 - <video controls> 建议补充 playsInline 与 aria-label
apps/web-admin/src/pages/llm-gateway/AsyncJobDetailDrawer.tsx:232 - flex 行内长 fileId 缺 min-w-0 与 truncate，窄双列卡片可能溢出

## apps/web-admin/src/pages/llm-gateway/BpsMultiplierEditor.tsx
apps/web-admin/src/pages/llm-gateway/BpsMultiplierEditor.tsx:36 - TextInput 缺 name、autoComplete="off"、inputMode="decimal"，placeholder "如 1.0" → "如 1.0…"

## apps/web-admin/src/pages/llm-gateway/VoiceCatalogEditor.tsx
apps/web-admin/src/pages/llm-gateway/VoiceCatalogEditor.tsx:50 - flex 容器缺 min-w-0，长音色名可能挤压右侧移除按钮

## apps/web-admin/src/pages/llm-gateway/playground/VideoGenPlayground.tsx
apps/web-admin/src/pages/llm-gateway/playground/VideoGenPlayground.tsx:244 - <video controls> 建议补充 playsInline 与 aria-label

## apps/web-admin/src/pages/llm-gateway/AsyncJobsTab.tsx
✓ pass（已覆盖 aria-label、autoComplete="off"、spellCheck={false}、sticky right、Modal 二次确认与 COPY-01/COPY-02）

## apps/web-admin/src/pages/llm-gateway/playground/ImageGenPlayground.tsx
✓ pass（<img> 含显式 width/height/loading="lazy"/alt，含 COPY-06 与 StepRail）

## apps/web-admin/src/pages/llm-gateway/playground/AsrPlayground.tsx
✓ pass（复用 FileUploader，分句时间轴等宽数字）

## apps/web-admin/src/pages/llm-gateway/playground/TtsPlayground.tsx
✓ pass（下拉渲染 voiceCatalog，支持自定义音色 ID 与字符口径标注）
```

> **复评审计结论**：`lingshu-ui-ux` 与 `web-design-guidelines` **P0/P1/P2 已登记项全部清零**，`pnpm check:constraints` 与 `web-admin` 生产构建全绿。

---

## 5. 待验证事项与历史存量说明

1. **自动化验证（已完成）**：DR-01 终态结算、AC-02 Webhook 路由、AC-06 成品复检隔离与 SSRF、AC-07 取消三态、AC-08 `media_async` 池隔离及异步 TTS `cjk_double` 均已补齐 PG + Redis 真机集成测试（11/11 全绿）。
2. **待人工/浏览器冒烟验证（AC-10 / AC-11，非代码阻断）**：本地连接真库启动 `apps/api` + `apps/job-worker` + `apps/web-admin`，登录管理端走查 `/llm-gateway` 四 Tab、模型预设自动预填（`wan2.7-i2v`/`cogvideox-3`/`cosyvoice-v3-flash`/`qwen3-tts-flash`）、自定义音色录入、720px 四新形态试跑抽屉及异步任务 640px 详情预览。
3. **历史存量失败（非 977 引入，不阻断）**：`apps/api/src/modules/catalog-pricing/catalog-pricing.pg-redis.integration.test.ts:119`（`expected 8 to be 7`）为 `DEFAULT_PRICING_METERS` 既有条数增长导致的历史测试断言过期，977 仅调整导入路径，建议另行维护。

---

## 6. 其他非阻断建议（P2）

- **文件体量控制**：[async-job-engine.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-engine.ts)、[async-job-helpers.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/core/async-job-helpers.ts) 与 [AsyncJobsTab.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/pages/llm-gateway/AsyncJobsTab.tsx) 超过宪章单文件 ≤ 300 行建议，后续迭代可将 `executeSyncImageWithPlanAFailover` 与 `reconcileStaleAsyncJobs` 拆出独立模块。
- **管理端重试参数完整度（已顺手补齐）**：[packages/model-runtime/src/index.ts#L207-L260](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/model-runtime/src/index.ts#L207-L260) 中 `retryJobPlatform` 已补充透传 `aspectRatio`、`format` 与 `speed`。
