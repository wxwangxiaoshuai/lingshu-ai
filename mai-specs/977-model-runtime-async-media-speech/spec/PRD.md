# PRD：异步 AIGC 媒资与语音模型引擎（ImageGen / VideoGen / ASR / TTS）

> 状态：draft | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：本文档（`spec/PRD.md`）

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. Feature 979 与 Feature 978 已完成 `@lingshu/model-runtime` 底座的核心治理（对话/视觉/Jev 决策、向量/重排/OCR/内容安全审核、v5 四层 1:1 Manifest 架构、985/995 双账本计量与 `renewHold` 续约、`/llm-gateway` 运营台及 L3 防逃逸门禁）。
  2. 为彻底压实 `model-runtime` 这一层并支撑后续追爆内容工厂、商品视觉生成、口播短视频制作、音视频知识入库及实时语音外呼，底座仍缺少 **范式 B 异步长耗时模型作业引擎** 以及 **图像生成（ImageGen）、视频生成（VideoGen）、语音转写（ASR）、语音合成（TTS）** 四大能力族与 **实时语音（Realtime Voice）** 资产注册位。
  3. 结合业内主流厂商（阿里云百炼、火山方舟/豆包语音、智谱、可灵、MiniMax、OpenAI）的真实协议与商业模式调研，该层存在 6 类高发生产深水区，必须在底座一次性压实：
     - **长耗时轮询限流与延迟矛盾**：视频生成/长音频转写耗时 1~30 分钟，纯高频轮询极易触发上游 `429` 限流并空耗 Worker，而低频轮询又导致前端感知迟钝；
     - **临时成品 URL 过期与跨租户裸露风险**：厂商返回的生成图片/视频/音频 URL 通常 1~24 小时失效且无租户鉴权，直接透传给上层将导致死链与数据越权；
     - **规格维度差价引发毛利倒挂**：同一视频模型在 720P 无声 vs 1080P 原生有声、同一生图模型在标清 vs 高清下云成本相差 2~20 倍，单一固定单价会直接算错毛利甚至亏穿；
     - **TTS 字符计量口径碎片化**：阿里云百炼按「1 汉字 = 2 字符、英文 = 1 字符」计费，OpenAI/火山按「1 字符 = 1 字符」计费，口径不对齐会导致平台成本账本失真；
     - **异步作业容灾重复扣费与卡死锁分风险**：若对上游已受理的异步任务误触发主备重提，会造成双倍云账单；若 Worker 崩溃，预冻结积分需在超时后安全释放；
     - **音色/输出契约不完整导致上层返工**：ASR 若不输出句级时间戳与说话人分离（`segments[]`）、视频若不支持首尾帧与原生音效开关，后续业务接入必改契约。
- **目标**：
  1. 在 `packages/model-runtime` 交付**范式 B 异步模型作业骨架**（`model_async_jobs` + 981 BullMQ 阶梯延迟轮询 + 防伪 Webhook 唤醒双引擎 + `renewHold` 心跳续约 + 993 COS 租户隔离转存 + 可选 978 成品安全复检 + 终态领域回调与 Redis PubSub 通知）。
  2. 交付 **4 大强类型多模态原语与首期主流协议驱动**（`media.submitImageJob`、`media.submitVideoJob`、`speech.transcribe` / `submitTranscribeJob`、`speech.synthesize` / `submitSynthesizeJob`），并完成 **`realtime_voice` 实时语音资产注册位预留**。
  3. 确立**零改 985 表结构的规格倍率换算体系**与 **TTS 精确字符计量归一**，同步支持原子直扣与 `AGGREGATED_SUB_CALL` 聚合结算；扩展第 5 个独立资源池 `media_async`（按套餐分档限流）。
  4. 在管理端 `/llm-gateway` 交付 **4+1 渠道与模型配置、系统内置路由策略、「异步任务」一级监控 Tab（含 COS 成品播放与卡死 Hold 人工核销）及 720px 四新形态试跑抽屉**，彻底完成 `model-runtime` 底座收官。
- **成功指标**：
  - 全仓除 `packages/model-runtime` 外，ImageGen / VideoGen / ASR / TTS 外部 SDK 与厂商端点直连数为 `0`（由 L3 门禁保障）；
  - 异步任务开启 Webhook 唤醒后，单任务平均上游查单次数相比纯 5s 轮询下降 ≥ 70%，且未配置公网回调时纯轮询 100% 兜底可用；
  - 所有成功交付的 AIGC 媒资成品 100% 经 993 COS 租户隔离转存，零厂商裸临时 URL 透出；
  - 同一视频/图像模型在不同分辨率、画质、音效组合下，平台毛利均由规格倍率准确锁定正值，无倒挂亏损；
  - 任一已受理上游任务因网络抖动重试时，上游重复提交率为 `0`。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台运营管理员 | 接入文生图、视频生成、语音转写、语音合成及预留实时语音渠道与模型 | 作为平台运营，我希望在「模型网关 → 渠道与模型」沿用四层 1:1 联动流程接入百炼、火山方舟、智谱及 OpenAI 兼容/私有化渠道，配置分辨率/画质/音效计费倍率、音色清单与字符口径，并原位完成 985 计价生效，以便统一纳管全模态算力。 | FR-07, FR-08, FR-09, FR-12 |
| US-02 | 平台运营管理员 | 监控全平台异步长耗时任务与处置异常锁分 | 作为平台运营，我希望在「模型网关 → 异步任务」按状态、能力类型和租户排查排队/运行中/失败/超时的生成任务，直接预览 COS 成品（图/视频/音频），并对异常卡死任务执行重试或人工释放预扣积分，以便第一时间保障商家体验与资金安全。 | FR-01, FR-10 |
| US-03 | 平台运营管理员 | 上线前原位验证生图、生视频、转写与语音合成效果 | 作为平台运营，我希望在模型行或路由策略行点击「试跑 / 测试策略」时，720px 抽屉自动切换为对应测试形态（出图预览、视频提交轮询播放、音频转写分句时间轴、文本试听），以便即配即测、零研发介入。 | FR-11 |
| US-04 | 上层业务模块（内容工厂、知识库、Agent） | 调用生图、生视频、语音转写与语音合成能力 | 作为业务模块开发者，我希望通过强类型的 `media.*` 与 `speech.*` 原语发起请求（短语音同步直出、长媒资统一异步 Job），输入直接传 993 `cosFileId`、产出直接拿到租户隔离的 COS `fileId`，并通过回调钩子/事件接收终态通知，无需关心厂商协议、轮询限流或临时链接过期。 | FR-01 ~ FR-06, FR-08 |
| US-05 | 平台财务与合规风控 | 核算多模态毛利与控制生成内容底线安全 | 作为平台运营/风控，我希望视频分辨率/音效与图片画质差价能自动折算进积分与采购成本账本，且可在路由策略按需开启「生成成品安全复检」拦截涉黄/暴恐等底线风险，以便守住平台利润与合规底线。 | FR-02, FR-08, FR-09 |
| US-06 | 工程架构与 CI 门禁 | 提交代码与合并前检查 | 作为架构负责人，我希望 L3 静态门禁覆盖所有媒资与语音厂商 SDK/域名，且 `realtime_voice` 仅作资产占位不泄露半成品运行时代码，以便确保全仓唯一模型底座纪律。 | FR-07, FR-14 |

## 3. 总体业务流程

### BF-01：范式 B 异步媒资/语音作业全生命周期（含 Webhook 唤醒、COS 转存与防资损结算）

**参与者与起止**：上层业务模块（或管理端试跑）发起异步媒资/语音生成请求，经 `packages/model-runtime` 预冻结与 Submit 提交、981 `apps/job-worker` 轮询/Webhook 唤醒推进、993 COS 隔离转存与可选 978 安全复检，最终完成 985/995 结算并向订阅方发送终态通知。

```mermaid
flowchart TD
    S["业务调用 media.submit* / speech.submit*（带 idempotencyKey）"] --> IDEM{"同租户 idempotencyKey\n是否已有作业？"}
    IDEM -->|是| RET0["幂等返回已有 jobId 与当前状态"]
    IDEM -->|否| POOL["media_async 池按套餐分档并发限流 + 985/995 保守预冻结 Hold（TTL=180s）"]
    POOL -->|额度不足或超并发| E1["抛 BILLING_INSUFFICIENT_CREDITS / RATE_LIMIT"]
    POOL -->|通过| SUB["Submit 阶段：按候选链提交上游（仅此阶段允许主备 Failover）"]
    SUB -->|全链提交失败| REL1["落 FAILED + 全额释放 Hold"]
    SUB -->|上游受理返回 vendorTaskId| ENQ["落 model_async_jobs（QUEUED）+ 入 BullMQ 阶梯延迟轮询队列"]
    ENQ --> WAIT["等待推进：BullMQ 阶梯轮询（兜底）或 Webhook 验签唤醒（加速）"]
    WAIT --> HB["每次轮询执行 renewHold 心跳续约（受模态上限保护）"]
    HB --> POLL["Worker 主动向厂商查单校验真态"]
    POLL -->|仍运行中且未超时| WAIT
    POLL -->|厂商返回失败| REL2["落 FAILED + 释放 Hold + 记日志 + 发终态事件"]
    POLL -->|超模态最大时长| TMO["落 TIMEOUT + 释放 Hold + 告警 + 发终态事件"]
    POLL -->|厂商返回成功| COS["落 TRANSFERRING：流式拉取临时 URL → 校验 MIME/大小 → 转存 993 COS 租户隔离目录"]
    COS -->|转存失败| REL3["重试耗尽落 FAILED + 释放 Hold（绝不返回临时裸链）"]
    COS -->|转存成功| MOD{"策略是否开启\n成品安全复检？"}
    MOD -->|开启且命中 block| BLK["隔离成品 + 落 FAILED（MODEL_OUTPUT_BLOCKED）+ 按策略处置 Hold"]
    MOD -->|关闭或通过| CMT["按规格倍率换算等效单位 → 985/995 Commit（或聚合实算）→ 落 SUCCEEDED"]
    CMT --> NOTIFY["触发 ModelAsyncJobCompletionRegistry 回调 + Redis PubSub 租户事件"]
```

**流程说明**：Submit 阶段前严禁重复计费，进入 `QUEUED/RUNNING` 后严禁向备渠道重提（BR-03）；Webhook 仅唤醒 Worker 立即执行一次主动查单，绝不直接凭回调体入账（BR-04）；成品必须落入 993 租户隔离 COS 后才允许 Commit 与交付（BR-05）；关联 FR-01 ~ FR-06、FR-08。

### BF-02：短语音同步快捷通路与管理端 `/llm-gateway` 全模态闭环

**参与者与起止**：业务调用短文本 TTS / 短音频 ASR 同步原语，或平台运营在管理端 `/llm-gateway` 完成 4+1 新模态的接入、配价、试跑与异步任务运维。

```mermaid
flowchart LR
    A["运营选择新渠道类型（图像/视频/转写/合成/实时语音占位）"] --> B["联动内置预设 → 锁定单行协议与模型类型"]
    B --> C["配置类型专属参数（规格倍率 / 音色清单 / 字符口径）"]
    C --> D["原位点击「配置单价」：自动预选按量单位并立即生效"]
    D --> E["行内点击「试跑」：720px 抽屉四形态验证（出图/视频轮询/转写分句/试听）"]
    E --> F["编排系统路由策略（media_async 通道 + 可选成品复检 + 音色容灾开关）"]
    F --> G["「异步任务」Tab 监控全平台作业、预览 COS 成品与异常核销"]
```

**流程说明**：严格延续 978 v5「渠道类型 → 内置渠道 → 单行接口协议 → 1:1 锁定模型类型与计费形态」架构；短文本 TTS 与 ≤60s 短音频 ASR 在同步原语内直接走 978 同款 `ModalityPipeline`（Hold → Execute → COS 可选转存 → Commit），超长场景无缝转入 BF-01 异步作业骨架。关联 FR-05 ~ FR-11。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 业务提交异步模型作业、查询/取消作业，或外部厂商推送 Webhook 回调 | `TenantContext`、`target`、`idempotencyKey`、业务参数、`bizRefId`（可选）；Webhook 请求（`providerCode`、`jobId`、`callbackToken`、签名头） | ① 落地独立多租户异步作业表 `model_async_jobs`（含 `jobId`、`tenantId`、`capabilityFamily`、`status`、`providerId`、`modelKey`、`vendorTaskId`、`holdId`、`callbackTokenHash`、`inputSummaryJson`、`outputFilesJson`、`resultJson`、`usageJson`、`billingSummaryJson`、`errorCode`、`pollCount`、`nextPollAt`、`expiresAt`）；② **幂等提交**：同 `tenantId + idempotencyKey` 重复提交直接返回已有作业；③ **双引擎推进**：提交成功后入 981 BullMQ `ASYNC_WORKLOAD` 队列执行阶梯延迟轮询（`2s → 5s → 10s → 15s → 30s`，配置公网回调域名时退避拉长至 `30s → 60s` 仅作兜底）；暴露统一 Webhook 唤醒端点 `POST /api/v1/webhooks/model-runtime/:providerCode/:jobId`，校验 `callbackToken`（及厂商签名如有）后**仅立即入队一次高优查单任务**，不信任回调体数据；④ **心跳与取消**：每次轮询调用 978 `renewHold` 续约 Hold；提供 `media.getJob(ctx, jobId)` 与 `media.cancelJob(ctx, jobId)`（严格 `tenantId` 显式隔离）；⑤ **终态通知**：作业进入终态（`SUCCEEDED`/`FAILED`/`TIMEOUT`/`CANCELLED`）时，写入关联 `model_invocation_logs`，调用内部领域回调注册表 `ModelAsyncJobCompletionRegistry`（按 `bizType` 路由），并向 Redis PubSub 发布租户级状态事件 `ls:{tenantId}:model_runtime:async_job_done`。 | 全平台统一、防重提、可观测、低 QPS 轮询且支持毫秒级唤醒的范式 B 异步模型作业引擎。 | FR-02 ~ FR-06, FR-10, FR-13, BR-02 ~ BR-04, BR-08 |
| FR-02 | 异步作业（或同步 TTS）获得上游生成的图片/视频/音频成品 | 上游临时 URL 或二进制流、`TenantContext`、目标 993 文件场景、路由策略 `enableOutputModeration` 开关 | ① **强制租户隔离转存**：严禁将厂商临时 URL 直接返回给调用方；Worker 在 `TRANSFERRING` 阶段执行 SSRF 域名/内网 IP 防护后，以流式下载（强制校验允许 MIME 与单文件大小上限：图片 ≤ 20MB、音频 ≤ 100MB、视频 ≤ 300MB）转存至 993 通用对象存储（新增场景 `model_runtime/generated_media` 与 `model_runtime/generated_audio`），落库 `storage_files` 绑定 `ctx.tenantId`；② **可选成品安全复检（安全增强）**：若路由策略开启 `enableOutputModeration: true`，在转存后自动调用 978 `moderation.check` 审核生成图片（视频取首帧/封面图）；命中 `block` 时标记成品不可对外访问、作业置 `FAILED`（错误码 `MODEL_OUTPUT_BLOCKED`）；③ **先转存后结算**：仅在 COS 转存（及可选复检）全部通过后，才置 `SUCCEEDED` 并执行 985/995 Commit；转存重试耗尽失败则释放 Hold。 | 返回稳定的租户隔离 `cosFileId` 与短时签名访问 URL，彻底消除厂商死链与跨租户泄露风险，并具备可选底线安全闸门。 | FR-01, FR-03, FR-04, FR-06, FR-13, BR-05, BR-06 |
| FR-03 | 业务调用 `media.submitImageJob` 生成或编辑图像 | `TenantContext`、`target`、`idempotencyKey`、`prompt`、可选 `negativePrompt`、`referenceImages[]`（支持 993 `cosFileId` 或校验 URL）、可选 `maskImage`、`aspectRatio`（`1:1`/`16:9`/`9:16`/`4:3`/`3:4`）、`size`/`quality`（`standard`/`hd`/`ultra`）、`n`（1~4，默认 1）、`seed`、`watermark`（默认 `false`）、可选 `billingContext`、`bizRefId` | ① 通过 978 `ModelFileResolverPort` 将所有 `cosFileId` 输入校验租户归属并换取短时签名 URL；② 校验 `n`、分辨率与参考图数量不超过模型 `config_json` 上限；③ 首期交付 2 类协议驱动：(a) **`image_openai`**：OpenAI 兼容 `/images/generations` 与 `/images/edits`（覆盖火山方舟 Seedream、智谱 CogView、硅基流动、OpenAI `gpt-image-1` 及兼容代理，同步返回型接口在 Worker 内一步执行并转存 COS）；(b) **`dashscope_image_async`**：阿里云百炼通义万相异步生图协议（`X-DashScope-Async: enable` + `/v1/tasks/{task_id}`）；④ 按 `n × qualityMultiplier` 估算并预冻结，成功后按实际产出张数 × 画质倍率结算。 | 返回 `AsyncJobHandle`（`jobId`、`status`、`estimatedPoints`）；终态产出 `images: Array<{ fileId, width, height, mimeType, sizeBytes }>`。 | FR-01, FR-02, FR-08, FR-09, BR-01, BR-07 |
| FR-04 | 业务调用 `media.submitVideoJob` 生成 AIGC 视频（严格不含 FFmpeg 混剪） | `TenantContext`、`target`、`idempotencyKey`、`prompt`、可选 `firstFrame`（首帧 `cosFileId`/URL）、可选 `lastFrame`（尾帧 `cosFileId`/URL）、可选 `referenceImages[]`（多图参考）、`durationSeconds`（默认取模型配置如 `5`）、`resolution`（`480p`/`720p`/`1080p`）、`aspectRatio`、`generateAudio`（原生音画同步开关，默认 `false`）、`seed`、`watermark`（默认 `false`）、可选 `billingContext`、`bizRefId` | ① 校验输入模态组合（T2V / 首帧 I2V / 首尾帧 / 多图参考）、`durationSeconds`、`resolution` 及 `generateAudio` 是否在目标模型 `config_json` 支持范围内（不支持时明确抛 `MODEL_CAPABILITY_MISMATCH`）；② 经 `ModelFileResolverPort` 解析输入图片 `cosFileId`；③ 首期交付 3 类协议驱动：(a) **`dashscope_video_async`**（阿里云百炼通义万相视频异步）；(b) **`ark_video_async`**（火山方舟 Seedance 视频异步，支持传入 `callback_url`）；(c) **`zhipu_video_async`**（智谱 CogVideoX 异步，支持首尾帧）；④ 按 `durationSeconds × resolutionMultiplier × (generateAudio ? audioMultiplier : 1)` 估算并预冻结，终态按厂商实际输出时长/规格换算等效秒数结算并转存 COS。 | 返回 `AsyncJobHandle`；终态产出 `video: { fileId, durationSeconds, resolution, width, height, hasAudio, mimeType, sizeBytes }` 及可选 `coverFileId`。 | FR-01, FR-02, FR-08, FR-09, BR-01, BR-07 |
| FR-05 | 业务调用 `speech.transcribe`（短音频同步 ≤60s）或 `speech.submitTranscribeJob`（长音视频异步） | `TenantContext`、`target`、`idempotencyKey`、音频源 `source`（`cosFileId` / 签名 URL / 受控小 `buffer` + `mimeType`）、可选 `languageHint`、`enableDiarization`（说话人分离，默认 `false`）、`hotwords[]`（品牌/行业热词）、`estimatedDurationSeconds`、可选 `billingContext`、`signal` | ① 校验音频格式（`mp3`/`wav`/`m4a`/`ogg`/`flac`/`webm`/`mp4`）与大小/时长上限；短音频同步接口强制限制文件大小 ≤ 25MB 且预估时长 ≤ 60s（超限明确提示改用 `submitTranscribeJob`）；② 首期交付 2 类协议驱动：(a) **`asr_openai`**：OpenAI Whisper 兼容 `/audio/transcriptions`（支持 `verbose_json` 时间戳，同时兼容私有化 Faster-Whisper / FunASR 网关，允许空 API Key）；(b) **`dashscope_asr_async`**：阿里云百炼 Paraformer / SenseVoice 异步录音文件转写（支持说话人分离与分句时间戳）；③ 统一归一化返回 `text`（全文）、`segments[]`（`startMs`、`endMs`、`text`、可选 `speakerId`）、`language` 及 `durationMs`；④ 按音频实际有效秒数（`Math.max(1, Math.ceil(durationMs / 1000))`）在 985 `FLAT_UNIT`（单位「秒」）结算。 | 同步调用直接返回 `AsrTranscribeResult`；异步调用返回 `AsyncJobHandle`，终态在 `resultJson` 返回同构 `AsrTranscribeResult`。 | FR-01, FR-08, FR-09, BR-01, BR-07 |
| FR-06 | 业务调用 `speech.synthesize`（短文本同步）或 `speech.submitSynthesizeJob`（长文本异步） | `TenantContext`、`target`、`idempotencyKey`、`text`、可选 `voiceId`（不传取模型 `config_json.defaultVoice`）、`speed`（`0.5..2.0`，默认 `1.0`）、`format`（`mp3`/`wav`/`pcm`/`opus`，默认 `mp3`）、`sampleRate`、`saveToCos`（同步模式默认 `true`，可选仅返回 `audioBuffer`）、可选 `vendorExtras`（情感/停顿透传）、可选 `billingContext`、`signal` | ① 同步接口限制单次文本 ≤ 模型的 `maxSyncChars`（默认 `2000` 字符，超限提示改用 `submitSynthesizeJob`）；② 首期交付 2 类协议驱动：(a) **`tts_openai`**：OpenAI `/audio/speech` 兼容协议（覆盖 OpenAI 与兼容私有化 TTS）；(b) **`dashscope_tts`**：阿里云百炼 CosyVoice / Qwen-TTS 协议；③ **按模型自定义音色支持**：每个 TTS 模型在 `config_json` 中独立维护 `voiceCatalog`（内置预设 + 运营随时可增删改的自定义音色条目 `{ id, label, gender?, style? }`）及 `allowCustomVoiceId`（默认 `true`，允许调用方与试跑抽屉直接透传复刻/新增音色 ID，运营可按模型开关）；④ **精确字符计量**：优先取上游返回 `usage`（字符数或 Token），上游未返回时按模型 `config_json.charCountMode`（`unicode` 1 字 = 1 字符，或 `cjk_double` 1 汉字 = 2 字符、非汉字 = 1 字符）计算，按 985 规则（`FLAT_UNIT` 按千字符向上取整，或新一代模型的 `LLM_TOKEN`）结算；⑤ 若 `saveToCos: true` 或异步模式，自动转存至 993 `model_runtime/generated_audio` 返回 `fileId`。 | 同步调用返回 `TtsSynthesizeResult`（`fileId?`、`audioBuffer?`、`mimeType`、`durationMs?`、`billedChars`、`billingSummary`）；异步调用返回 `AsyncJobHandle`。 | FR-01, FR-02, FR-08, FR-09, BR-01, BR-07, BR-09 |
| FR-07 | 运营注册/查看 `realtime_voice` 资产，或代码尝试在当前阶段执行实时语音 | `ModelType = 'realtime_voice'`、`ModelWireProtocol = 'realtime_ws'` | ① 在 `packages/shared` 的 `MODEL_TYPES`、`MODEL_TYPE_MANIFEST`、`MODEL_PROTOCOL_MANIFEST` 与 `SERVICE_PROVIDER_PRESETS` 完成 `realtime_voice`（前缀 `rtv`）与 `realtime_ws` 协议的正式注册位预留；② 管理端渠道与模型目录允许登记实时语音渠道与模型资产，并显式展示「由独立语音网关承接运行时，当前仅资产预留」说明，行内禁用「试跑」按钮；③ 运行时层不实现 WebRTC/SIP/双工音频流传输，若误调用执行入口统一抛出 `AppError('MODEL_RUNTIME_CAPABILITY_RESERVED', 501)`。 | 为 Phase 2/3 独立 `voice-gateway` 提前锁死资产目录、计费键前缀与协议位，零半成品技术债。 | FR-09, FR-12, BR-01 |
| FR-08 | 媒资/语音执行计费结算与 `media_async` 资源池并发管控 | `model_assets.config_json` 规格倍率配置、`ModelResourcePool = 'media_async'`、路由策略 `planConcurrencyJson` | ① **零改 985 表的规格倍率换算**：在 `image_gen` 与 `video_gen` 的 `config_json` 内置可选倍率表（`qualityMultipliers` / `resolutionMultipliers` / `audioMultiplier`），运行时将真实消耗换算为整数等效基准单位（`Math.max(1, Math.ceil(rawUnits × multiplier))`，全程用整数万分比 `bps` 计算严禁浮点误差）传入 985 `FLAT_UNIT` 结算，并在 `model_invocation_logs` 记录 `billing_multiplier_bps` 与规格摘要；② 同步支持 `AGGREGATED_SUB_CALL`（为上层「一键生成爆款短视频」「音视频知识入库」聚合扣费留口）；③ 新增第 5 个独立资源池 `media_async`（Redis Key：`ls:{tenantId}:model_runtime:{conc\|rpm\|tpm}:media_async`），按订阅套餐分档限制单租户在途异步任务并发上限（默认 `TRIAL: 1 / LITE: 2 / PRO: 5 / ENTERPRISE: 10`，路由策略可调）。 | 视频/图像规格差价 100% 精准入账不亏穿；重型视频任务绝不挤占在线对话与知识库入库池。 | FR-01, FR-03 ~ FR-06, FR-12, BR-07, BR-10 |
| FR-09 | 平台运营在 `/llm-gateway` 配置 4+1 新模态渠道、模型与路由策略 | 渠道表单、模型表单、内置模型规格预设字典（`MODEL_PRESET_SPECS`）、路由策略 560px 抽屉、4 条新系统策略 Seed | ① 渠道类型与「全部模型」筛选栏扩展 `图像生成 / 视频生成 / 语音转写 / 语音合成 / 实时语音（预留）`；按 978 v5 四层 1:1 联动内置渠道预设与单行协议；② **规格与音色真源归属模型资产（`model_assets.config_json`）+ 内置预设自动填充**：由于同一渠道下不同模型的分辨率、时长、首尾帧/音效支持及音色完全不互通（如阿里云百炼下 CosyVoice 龙系列音色与 Qwen-TTS `Cherry/Serena` 音色互不兼容，同一渠道下不同视频模型支持分辨率与音效不同），所有可选规格均沉淀在模型资产 `config_json` 中；系统在 `packages/model-runtime` 内置 `MODEL_PRESET_SPECS`（按 `protocol + providerModelId` 前缀匹配），运营新增或一键同步模型时自动预填该模型支持的分辨率/尺寸/画幅/画质倍率、视频时长/分辨率/首尾帧/音效开关、ASR 格式/说话人分离/热词支持、TTS 音色清单/默认音色/字符计量口径（未命中时回退协议级安全默认模板），且运营可随时在模型编辑抽屉增删改；③ 原位「配置单价」抽屉自动按 `MODEL_TYPE_MANIFEST` 预选计量方式与单位（图像「张」、视频「秒」、转写「秒」、合成「千字符」），并自动隐藏无关词元缓存项；④ 新增 4 条系统内置路由策略 Seed（`media.image_gen`、`media.video_gen`、`speech.asr`、`speech.tts`，不可删除）；路由策略 560px 抽屉新增「媒资异步专用通道（`media_async`）」、按套餐 4 档并发配置、「生成成品自动安全复检」开关（图像/视频策略可见）及「跨渠道容灾允许回退默认音色」开关（语音合成策略可见）。 | 管理端 100% 沿用 v5 声明式架构，新增模型开箱即带精准规格与音色清单，零手工重复录入。 | FR-03 ~ FR-08, UI-01 |
| FR-10 | 平台运营在 `/llm-gateway` 监控异步作业与核查媒资成本 | `/llm-gateway` 新增「异步任务」一级 Tab、筛选条件、640px 作业详情抽屉、「运行纵览」增量卡片 | ① `/llm-gateway` 顶层 Tab 扩展为 4 项：`运行纵览 / 异步任务 / 路由策略 / 渠道与模型`；② 「异步任务」Tab 展示全平台 `model_async_jobs` 列表，支持按状态（排队中/生成中/转存中/已完成/失败/超时/已取消）、能力类型、租户与作业号筛选；宽表固定右侧「操作」列提供「查看详情」「重新发起」（仅终态 `FAILED`/`TIMEOUT` 可用，遵守 BR-02 终态不可逆原则，基于原参数创建带新 `jobId` 与 `retried_from_job_id` 的新作业重新走预冻结与提交）与「释放预扣」（异常卡死态二次确认）；③ 640px 作业详情抽屉展示：竖向状态时间轨、输入参数脱敏摘要、上游厂商任务号与轮询次数、**COS 成品原位预览（图片高清预览 / HTML5 视频播放器 / 音频播放器 / 转写分句列表）**、规格倍率与积分/采购成本明细；④ 「运行纵览」新增「在途异步任务数」「异步任务成功率」及按能力类型拆分的媒资/语音成本占比。 | 运营与财务具备全平台异步 AIGC 作业的端到端可观测、成品验视与合规止损能力。 | FR-01, FR-02, FR-08, BR-02, UI-01 |
| FR-11 | 平台运营在具体模型行或路由策略行点击「试跑 / 测试策略」 | 720px `ModelPlaygroundDrawer`、锁定单一目标模型（或策略主模型）及其 `modelType` 与 `config_json` | **严格沿用 979/978 上下文试跑范式：不设独立「全模态试跑」顶栏入口，不在抽屉内切换模型类型**。运营在「渠道与模型」具体模型行点击「试跑」或在「路由策略」行点击「测试策略」唤起 720px 抽屉，全走 `tn_platform` `COST_ONLY`（不扣商家积分），抽屉自动按目标模型的 `modelType` 与 `config_json` 动态渲染专属表单与可选项（不支持的能力自动隐藏，严禁出现该模型不支持的分辨率/音色/音效选项）：① **图像生成模型**：提示词 + 该模型 `config_json` 声明的画幅/尺寸/画质档位下拉与张数（支持参考图）→ 提交后轮询进度并网格展示 COS 成品图、耗时与换算成本；② **视频生成模型**：提示词 + 按模型能力条件显示首帧/尾帧上传 + 该模型支持的时长/分辨率下拉 + 按 `supportsAudio` 条件显示原生音效开关 → 提交后展示异步进度轨，完成后原位视频播放；③ **语音转写模型**：示例音频快选或本地上传（≤10MB），按模型能力条件显示说话人分离开关与热词输入 → 展示全文与带时间轴/说话人标签的分句列表；④ **语音合成模型**：试听文本 + 下拉渲染该模型 `config_json.voiceCatalog` 音色清单（支持允许自定义音色 ID 时手工输入）+ 语速 → 原位音频试听、计费字符数（含口径标注）与估算成本。 | 4 类新模态沿用统一上下文试跑范式，表单选项 100% 与具体模型真实能力一致，零错配。 | FR-03 ~ FR-06, FR-09, UI-01 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-12 | 扩展 `packages/shared` 契约、`packages/db` 迁移 `0015` 与错误码 | 978 `packages/shared/src/model-runtime.ts`、`packages/db/src/schema/model-runtime.ts`、`packages/shared/src/errors.ts` | **原行为**：978 仅定义 5 类 `ModelType`（`llm`/`embedding`/`rerank`/`ocr`/`moderation`）、13 类协议、4 个资源池；数据库仅含 4 张 `model_*` 表，无异步作业表与规格倍率记录。<br>**本次行为**：① `MODEL_TYPES` 扩展为 9 类（追加 `image_gen`/`video_gen`/`asr`/`tts`/`realtime_voice`），`modelKey` 前缀正则扩展为 `^(llm\|emb\|rerank\|ocr\|mod\|img\|vid\|asr\|tts\|rtv)\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$`（总长仍 ≤ 64）；`MODEL_CAPABILITIES` 追加 `image_gen`/`image_edit`/`video_gen`/`asr`/`tts`/`realtime_voice`；`MODEL_WIRE_PROTOCOLS` 追加 10 类新协议（共 23 类，均严格 1:1 映射 `ModelType`）；`ModelResourcePoolSchema` 追加 `media_async`；扩展 5 类新 `MODEL_CONFIG_SCHEMAS` 承载模型级可选规格与音色清单；② 迁移 SQL `0015`（零物理外键、全中文 `COMMENT`）：新增 `model_async_jobs` 表（多租户 `tenant_id` + `FORCE RLS` + `(tenant_id, idempotency_key)` 唯一索引 + `(status, next_poll_at)` 轮询巡检索引 + 可空 `retried_from_job_id` 重试溯源列）；`model_routing_profiles` 新增 `enable_output_moderation`（BOOLEAN 默认 `false`）与 `allow_voice_fallback`（BOOLEAN 默认 `false`）；`model_invocation_logs` 新增可空 `async_job_id`（TEXT 建索引）与 `billing_multiplier_bps`（INT，万分比，默认 `10000`）；③ `packages/shared/src/errors.ts` 新增 `MODEL_ASYNC_JOB_NOT_FOUND`、`MODEL_ASYNC_JOB_TIMEOUT`、`MODEL_OUTPUT_BLOCKED`、`MODEL_MEDIA_TRANSFER_FAILED`、`MODEL_RUNTIME_CAPABILITY_RESERVED`。 | 契约与数据模型一次性承接全模态同步 + 异步 + 实时预留，零破坏性变更。 | FR-01 ~ FR-11, BR-01 ~ BR-10 |
| FR-13 | 扩展 981 `apps/job-worker` 处理器与 993 COS 场景注册 | `apps/job-worker`、`packages/shared/src/jobs.ts`、`apps/api/src/modules/file/` | **原行为**：981 `ASYNC_WORKLOAD` 队列尚无模型异步作业轮询处理器，`SYSTEM_MAINTENANCE` 尚无卡死异步模型任务巡检任务；993 `FileScenePolicyRegistry` 尚无模型生成媒资存储场景。<br>**本次行为**：① 在 981 注册 `model-runtime.poll-async-job`（挂入 `ASYNC_WORKLOAD` 队列，负责执行单次上游查单/同步型生图执行、心跳续约、COS 转存、安全复检与结算）及 Cron 守护任务 `model-runtime.reconcile-stale-async-jobs`（挂入 `SYSTEM_MAINTENANCE`，每 5 分钟扫描超时或丢失队列任务的非终态 `model_async_jobs`，重新入队或超时释放 Hold）；② 在 993 注册 `model_runtime/generated_media`（图片/视频，私有租户隔离）与 `model_runtime/generated_audio`（音频，私有租户隔离）两个文件场景策略。 | 异步作业推进、兜底自愈与成品安全托管完全复用 981 + 993 成熟基础设施，零自造轮子。 | FR-01, FR-02, BR-05, BR-08 |
| FR-14 | 开发者运行 `pnpm check:constraints` 或 CI 流水线检查 | 全仓源码与 `package.json` | **原行为**：978 L3 防逃逸门禁覆盖对话、向量、重排、OCR、审核 SDK 与域名。<br>**本次行为**：在 [check-constraints.mjs](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/scripts/check-constraints.mjs) 追加拦截媒资与语音外部直连端点（如 `openspeech.bytedance.com`、`api.klingai.com`、`api.minimax.chat/v1/video_generation`、`dashscope.aliyuncs.com/api/v1/services/aigc/`、`dashscope.aliyuncs.com/api/v1/services/audio/` 等）及专用音频/视频生成 SDK，仅允许 `packages/model-runtime` 内部引用。 | 全仓全模态 L3 防逃逸 100% 闭环。 | NFR-04 |

## 5. UI 视觉与交互（按需）

### UI-01：管理端「模型网关」977 全模态与异步任务扩展（`/llm-gateway`）

**设计依据与原型**：
- 高保真静态 HTML 原型：[prototype/index.html](prototype/index.html)（复用 `mai-specs/_ui/base.css` 与 `mai-specs/_ui/PROTOTYPE_BASELINE.md`，`file://` 可直接打开；重点还原新增「异步任务」Tab、COS 成品预览 640px 详情抽屉、4+1 新渠道类型表单与 720px 四新形态试跑抽屉，底部附深色 `.proto-bar` 状态切换栏）；
- 宿主设计规范：[lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)、[978 静态原型](../../978-model-runtime-retrieval-parse-moderation/spec/prototype/index.html)；
- **核心体验红线**：
  - 严格零紫色（品牌蓝 `#1a66ff` + 青绿点缀 `#00d6b9`），业务源码零十六进制、零颜色/字阶/圆角/阴影裸类（U1–U4 门禁），零原生 `<button>` / `<input>` / `<select>` / `<textarea>`；
  - 100% 去研发化中文业务语言（严禁裸露 `image_gen`、`video_gen`、`asr`、`tts`、`realtime_voice`、`media_async`、`vendorTaskId`、`TRANSFERRING`、`cjk_double`、`billing_multiplier_bps` 等底层标识符，统一展示「图像生成 / 视频生成 / 语音转写 / 语音合成 / 实时语音（预留） / 媒资异步通道 / 上游任务号 / 成品转存中 / 中文按双字符计费 / 规格计费倍率」）；
  - 页面与浮层主操作显式 `variant="primary"`，宽表「操作」列设 `sticky: 'right'` 永久可见，所有金额/积分/耗时/倍率使用等宽数字（`tabular-nums`）；
  - 编码自检与代码评审必须叠加 `.agents/skills/web-design-guidelines/references/command.md` 离线逐行审计并清零 P0/P1 可访问性缺陷。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶层 Tab 栏：新增「异步任务」 | 变更 | `/llm-gateway` 一级 Tab 由 3 项扩展为 4 项：`运行纵览` / `异步任务` / `路由策略` / `渠道与模型`，在途任务数 > 0 时「异步任务」标签旁展示轻数字徽章。 | FR-10 |
| Tab 2「异步任务」：列表、筛选与人工处置 | 新增 | ① 筛选栏：状态（全部 / 排队中 / 生成中 / 转存中 / 已完成 / 失败 / 超时 / 已取消）、能力类型（图像生成 / 视频生成 / 语音转写 / 语音合成）、租户搜索与作业号搜索；② 列表列：作业号（等宽）、能力类型、模型与渠道、所属租户、状态语义徽标、规格与倍率、耗时/轮询次数、预扣/实扣积分与采购成本、固定右侧「操作」列（查看详情 / 重新发起 / 释放预扣）；③ 640px 详情抽屉：顶部状态概览与竖向时间轨（提交 → 轮询/唤醒 → 转存 → 安全复检 → 结算）、脱敏输入参数卡、**COS 成品原位预览区（高清图 / 视频播放器 / 音频播放器 / 转写分句列表）**、规格倍率与成本明细卡。 | FR-01, FR-02, FR-10 |
| Tab 1「运行纵览」：媒资与异步指标增量 | 变更 | ① 顶部指标卡新增「异步任务成功率（近 24h）」与「在途异步任务」快链（点击直达「异步任务」Tab 并过滤在途态）；② 能力分布与成本占比图纳入图像/视频/转写/合成维度；③ 640px 调用详情抽屉若关联异步作业，展示「关联异步作业」跳转链接与「规格计费倍率」说明。 | FR-08, FR-10 |
| Tab 3「路由策略」与 Tab 4「渠道与模型」 | 变更 | ① 渠道类型与模型筛选扩展 4+1 项（实时语音标注「预留」轻标签，行内禁用「试跑」并提示 COPY-05）；② 模型注册/编辑抽屉输入或同步上游模型 ID 时自动匹配 `MODEL_PRESET_SPECS` 预填分辨率、画幅、时长、音效、音色清单与倍率，支持人工增删微调；③ 路由策略抽屉新增「媒资异步专用通道（与对话及知识库隔离）」+ 4 档套餐并发、「生成成品自动安全复检」开关、「跨渠道容灾允许回退默认音色」开关。 | FR-07, FR-09 |
| 上下文唤起：720px 自适应试跑抽屉（4 种新形态） | 变更 | **严格沿用 979/978 范式，无独立全模态试跑入口、无抽屉内模态切换 Tab**。仅从具体模型行点击「试跑」或路由策略行点击「测试策略」唤起，抽屉锁定该模型并直接读取其 `modelType` 与 `config_json` 渲染表单：① **图像生成模型**：提示词 + 该模型支持的画幅/尺寸/画质下拉 + 张数 → 异步进度条 + 成品图网格预览；② **视频生成模型**：提示词 + 按模型能力条件显示首/尾帧 + 支持的时长/分辨率 + 按 `supportsAudio` 条件显示原生音效开关 → 提交后展示轮询进度轨，完成后原位视频播放；③ **语音转写模型**：示例音频快选或本地上传 + 按能力条件显示说话人分离/热词 → 输出全文与带时间轴的分句卡片；④ **语音合成模型**：试听文本 + 下拉渲染该模型 `voiceCatalog` 音色清单（支持自定义音色 ID）+ 语速 → 原位音频播放、计费字符数与估算成本。 | FR-11 |

**状态与反馈**：
- **空态**：异步任务列表为空时展示「暂无异步模型任务」及「前往渠道与模型试跑」主行动按钮；
- **加载/进行中**：试跑提交视频/生图后，抽屉内原位展示竖向步骤轨（已提交 → 上游生成中 → 转存至安全存储 → 完成），支持随时点击「关闭抽屉，后台继续」并在「异步任务」Tab 追踪；
- **错误与恢复**：转存失败或上游超时展示明确中文错误原因与「重新发起」恢复按钮；人工「释放预扣」弹二次确认 Modal（说明影响：`释放后该任务将标记为已取消，冻结积分立即退回租户账户，请确认上游已终止或不会产出计费。`），确认按钮文案为「确认释放预扣」；
- **权限**：仅平台管理员可访问 `/llm-gateway` 及操作重试/释放预扣，所有高风险操作写 `audit_logs`。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **4+1 新模态 1:1 正交映射规则**：承接 978 v5 四层 1:1 架构，新增 5 类 `ModelType` 与 `modelKey` 前缀严格 1:1 锁定：`image_gen → img`、`video_gen → vid`、`asr → asr`、`tts → tts`、`realtime_voice → rtv`；10 类新 `ModelWireProtocol` 每项均严格锁定单一 `serviceType`（`allowedModelTypes` 为单元素元组），创建后不可更改。 | FR-03 ~ FR-07, FR-12 |
| BR-02 | **范式 B 状态机与提交幂等规则**：合法状态集合为 `PENDING → QUEUED → RUNNING → TRANSFERRING → SUCCEEDED`，任意非终态可转入 `FAILED` / `TIMEOUT` / `CANCELLED`；终态（`SUCCEEDED`/`FAILED`/`TIMEOUT`/`CANCELLED`）不可逆转。同一 `(tenantId, idempotencyKey)` 重复提交时，若已有记录直接返回既有 `jobId` 与状态，严禁重复预冻结或重复向上游提交。 | FR-01, FR-12 |
| BR-03 | **防双倍扣费 Failover 红线**：范式 B 异步作业的主备模型切换（Failover）**仅允许发生在 Submit（提交）阶段**（上游返回 429/5xx/连接超时且未产生 `vendorTaskId`）；一旦任一渠道受理并返回 `vendorTaskId` 进入 `QUEUED`/`RUNNING`，**严禁再向备渠道重新提交**，查询阶段遇网络异常仅对该渠道做退避重试。 | FR-01, FR-03 ~ FR-06 |
| BR-04 | **Webhook 回调零信任唤醒规则**：每个异步作业创建时生成 32 字节随机 `callbackToken`（库内仅存 SHA-256 哈希，回调 URL 携带明文 token）；Webhook 端点校验 `jobId` 归属、`callbackToken` 哈希及厂商签名（若支持）通过后，**仅向 BullMQ 投递一次高优查单任务并立即返回 `200 OK`**；严禁直接依据 Webhook 请求体中的 URL 或状态更新 `SUCCEEDED` 或触发资金 Commit。 | FR-01 |
| BR-05 | **COS 成品强制隔离转存与安全红线**：所有上游返回的图片/视频/音频临时 URL 均须在 `job-worker` 经域名/私网 IP SSRF 防护检查后流式拉取，校验实际 `Content-Type` 与文件大小上限（图片 ≤ 20MB、音频 ≤ 100MB、视频 ≤ 300MB），写入 993 `storage_files`（显式绑定 `ctx.tenantId`）；严禁将上游临时 URL 写入对外返回结构或未转存即 Commit。转存最多自动重试 3 次，仍失败则置 `FAILED`（`MODEL_MEDIA_TRANSFER_FAILED`）并全额释放 Hold。 | FR-02, FR-13 |
| BR-06 | **可选成品内容安全复检规则**：路由策略默认 `enable_output_moderation = false`；开启后，图像生成成品（及视频首帧封面）转存 COS 后自动调用系统 `safety.moderation` 策略复检（计为平台内部风控成本 `COST_ONLY` 或归属子调用，不额外向商家单独弹流水）；裁决为 `block` 时，标记该 COS 文件不可访问、作业置 `FAILED`（`MODEL_OUTPUT_BLOCKED`），Hold 按路由计费规则 `freeOnFailure` 决定释放或结算；裁决为 `pass`/`review` 时放行交付并在结果元信息标注审核结论。 | FR-02, FR-09 |
| BR-07 | **规格倍率换算与 TTS 字符精确计量规则**：① 全程使用整数万分比（`bps`，`10000 = 1.0x`）计算，严禁浮点数：`billedUnits = Math.max(1, Math.ceil(rawUnits × multiplierBps / 10000))`（BigInt 精确整除向上取整）。视频 `multiplierBps = Math.round(resolutionBps × (generateAudio ? audioBps : 10000) / 10000)`；图像 `multiplierBps = qualityBps`；② TTS 计量优先采用上游返回 `usage`（字符数或 Token），上游未返回时按 `charCountMode` 计算：`unicode` 按 Unicode 码点数统计，`cjk_double` 按 CJK 统一表意文字（`[\u4e00-\u9fff\u3400-\u4dbf]`）计 2 字符、其余字符计 1 字符（SSML 标签剔除不计），按 985 千字符向上取整（`Math.max(1, Math.ceil(billedChars / 1000))`）结算；③ 聚合子调用模式（`AGGREGATE_TO_PARENT`）复用 978 `calculateSubCallMetering`，不独立扣费。 | FR-03 ~ FR-06, FR-08 |
| BR-08 | **异步 Hold 心跳续约、模态超时上限与取消计费口径**：① 提交时统一发起短初始 TTL（`180s`）预冻结，每次 BullMQ 轮询调用 978 `renewHold(ctx, { holdId, extendSeconds: 180, maxLifetimeSeconds })` 顺延；② 模态默认最大生存上限：图像生成 `600s`（10 分钟）、视频生成 `1800s`（30 分钟）、长语音转写 `1800s`（30 分钟）、长语音合成 `600s`（10 分钟），超限由轮询器或 5 分钟巡检守护任务置 `TIMEOUT` 并全额释放 Hold；③ **取消口径**：作业处于 `PENDING`/`QUEUED` 且未获上游受理时取消 → 立即置 `CANCELLED` 并 100% 释放 Hold；上游已受理运行中且厂商支持取消接口 → 调上游取消成功后释放 Hold；上游已运行且厂商不支持取消 → 停止向下游推送业务完成事件，后台继续追踪至厂商终态（上游失败则释放 Hold，上游成功则照常结算并保留 COS 成品防资损）。 | FR-01, FR-08, FR-13 |
| BR-09 | **TTS 跨渠道容灾音色保护规则**：调用方显式传入 `voiceId` 时，若主渠道失败切至不同厂商的备渠道，默认（`allow_voice_fallback = false`）**禁止将厂商 A 的专属 `voiceId` 透传给厂商 B 或静默切换音色**，直接抛受控错误；仅当路由策略显式开启 `allow_voice_fallback = true` 时，才回退使用备模型配置的 `defaultVoice` 执行容灾并在元信息标记 `voiceFallbackApplied: true`。 | FR-06, FR-09 |
| BR-10 | **`media_async` 独立并发池与同步/异步自动分流规则**：范式 B 异步作业入口（`submitImageJob`、`submitVideoJob`、`submitTranscribeJob`、`submitSynthesizeJob`）强制归入独立资源池 `media_async`，与实时对话（`standard`/`priority`）及知识库入库（`kb_ingest`）彻底隔离；同步快捷语音入口（`speech.transcribe`、`speech.synthesize`）默认走 `standard` 实时池（即使共用 `speech.asr`/`speech.tts` 路由策略也不会被长视频/长转写异步任务排队阻塞）；`media_async` 单租户在途异步作业并发上限按订阅套餐分档默认 `TRIAL: 1`、`LITE: 2`、`PRO: 5`、`ENTERPRISE: 10`（路由策略 `planConcurrencyJson` 可覆写，企业版支持定制权益覆写）；作业进入终态或超时释放时立即归还并发槽位。 | FR-08, FR-09 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **异步作业自愈与零孤儿锁分**：即使 `apps/job-worker` 进程异常重启或 BullMQ 延迟任务丢失，5 分钟内守护任务 `reconcile-stale-async-jobs` 必须自动重新调度未超时的在途作业，并对超时作业释放 995 Hold。 | PG17 + Redis 7 真机集成测试模拟过期/失联作业验证自动恢复与 Hold 释放。 |
| NFR-02 | **多租户绝对隔离与防 IDOR**：`model_async_jobs` 全表启用 `FORCE RLS` 且所有租户侧仓储方法强制显式必填 `tenantId: TenantId`；`getJob`/`cancelJob` 及 COS 成品访问严格校验租户归属，跨租户查询一律返回 `404`。 | PG 非超管账号（`lingshu_app`）真库跨租户读写集成测试 + `pnpm check:constraints` T1/T2 门禁全绿。 |
| NFR-03 | **流式转存内存与防 SSRF 安全**：`job-worker` 转存 300MB 视频时必须使用 Node Stream 流式管道直传 COS（进程堆内存增量 < 32MB）；转存前强制解析并阻断私网/回环/元数据 IP（`127.0.0.0/8`、`10.0.0.0/8`、`169.254.169.254` 等）。 | 单元测试覆盖 SSRF 拦截用例与大文件流式转发断言。 |
| NFR-04 | **全仓 L3 防逃逸与 UI 工程门禁**：除 `packages/model-runtime` 外全仓零媒资/语音 SDK 与端点直连；管理端 UI 通过 `pnpm check:constraints`（L3 + U1–U5）及 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。 | `pnpm check:constraints` 全绿 + 代码评审前离线逐行审计报告。 |
| NFR-05 | **日志与凭证脱敏**：严禁在日志、`model_async_jobs` 或 `model_invocation_logs` 中明文落库 API Key、`callbackToken` 原文、音频/图片 Base64 大文本或完整私密提示词（保留截断脱敏摘要）。 | 单测与真库集成测试校验入库字段与脱敏逻辑。 |

## 7. 范围与边界（Scope）

- **包含**：
  - 范式 B 异步模型作业引擎（`model_async_jobs`、BullMQ 阶梯轮询 + Webhook 唤醒端点、`renewHold` 心跳续约、5 分钟巡检自愈、终态领域回调注册表与 Redis PubSub）（FR-01, FR-13）；
  - 993 COS 成品强制租户隔离转存与可选 978 成品安全复检（FR-02, FR-13）；
  - 4 大能力原语与首期主流协议驱动：ImageGen（`image_openai`/`dashscope_image_async`）、VideoGen（`dashscope_video_async`/`ark_video_async`/`zhipu_video_async`）、ASR（`asr_openai`/`dashscope_asr_async`）、TTS（`tts_openai`/`dashscope_tts`）（FR-03 ~ FR-06）；
  - `realtime_voice` 资产注册位与 `realtime_ws` 协议预留（FR-07）；
  - 规格倍率整数换算、TTS 双模式字符计量、聚合子调用与 `media_async` 独立分档资源池（FR-08）；
  - 管理端 `/llm-gateway` 4+1 渠道模型扩展、「异步任务」一级 Tab、媒资成本概览与 720px 四新形态试跑抽屉（FR-09 ~ FR-11）；
  - `0015` 迁移 SQL、4 条系统路由策略 Seed 与 L3 门禁扩展（FR-12, FR-14）。
- **不包含**：
  - FFmpeg 多轨视频混剪、字幕烧录、BGM 拼接与成片剪辑编排（归后续内容工厂业务域）；
  - 企业定制声音复刻（Voice Cloning）训练与音色库管理 API（977 仅支持 `voiceId` 透传与常用音色配置）；
  - 实时语音（WebRTC / LiveKit / SIP）双向音频流运行时执行（归 Phase 2/3 独立 `voice-gateway`）；
  - 商家端 AIGC 创作画布、素材库前端页面及具体内容工厂工作流编排；
  - 其余非首期厂商专属协议（如可灵 Kling / MiniMax 海螺 / 火山豆包原生语音二进制协议），后续按统一 `AsyncMediaDriver` / `SpeechDriver` 零侵入增量扩展。
- **依赖**：
  - 已完成的 Feature 979（`model-runtime` 核心底座）、Feature 978（v5 四层 1:1 Manifest、`renewHold`、`ModelFileResolverPort`、`moderation.check`）、Feature 981（`apps/job-worker` BullMQ 底座）、Feature 993（通用 COS 直传与 `storage_files`）、Feature 985/995（计量计价与积分中心）。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [prototype/index.html](prototype/index.html) | 管理端 `/llm-gateway` 977 增量 UI 与 4 形态试跑评审（UI-01） | 已生成，待人工确认 |
| RES-02 | 宿主视觉规范 | [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md) / [lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) | 三层 Token、零紫色、去 ERP 化与组件对齐 | 已核验 |
| RES-03 | 原型基线 | [PROTOTYPE_BASELINE.md](../../_ui/PROTOTYPE_BASELINE.md) | 静态原型公共 CSS 与骨架基线 | 已核验 |
| RES-04 | 既有共享契约 | [packages/shared/src/model-runtime.ts](../../../packages/shared/src/model-runtime.ts) | 扩展 `MODEL_TYPES` / `MODEL_TYPE_MANIFEST` / `MODEL_PROTOCOL_MANIFEST`（FR-12） | 已核验 |
| RES-05 | 既有数据库 Schema | [packages/db/src/schema/model-runtime.ts](../../../packages/db/src/schema/model-runtime.ts) | 扩展 `0015` 迁移基线（FR-12） | 已核验 |

### 最终文案（按需）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 异步任务列表空态 | 暂无异步模型任务 | 下方附主按钮「前往渠道与模型试跑」 |
| COPY-02 | 人工释放预扣二次确认弹窗正文 | 释放后该任务将标记为已取消，冻结的 {points} 积分将立即退回租户账户。请确认上游任务已终止或不会产生计费。 | `{points}` 等宽数字；确认按钮「确认释放预扣」 |
| COPY-03 | 成品安全复检拦截错误提示 | 生成内容未通过平台安全复检，已自动拦截并隔离，未向业务侧交付。 | 对应错误码 `MODEL_OUTPUT_BLOCKED` |
| COPY-04 | 同步语音接口超限提示 | 当前音频或文本超出同步快捷处理上限，请改用异步作业接口提交。 | 短音频 > 60s / 25MB，短文本 > `maxSyncChars` |
| COPY-05 | 实时语音预留资产「试跑」禁用提示 | 实时语音由独立语音网关承接运行时，当前仅支持资产与价格预留登记。 | 悬停或点击禁用态提示 |
| COPY-06 | 试跑抽屉异步提交后后台继续提示 | 任务已提交至后台队列处理，可留在当前页等待成品，或关闭抽屉后在「异步任务」中查看进度。 | 视频/图像试跑提交后展示 |
| COPY-07 | 路由策略「生成成品自动安全复检」说明 | 开启后，生成的图片与视频封面在交付前自动经过内容安全复检，命中高风险自动拦截。 | 仅图像/视频路由策略显示 |
| COPY-08 | 路由策略「允许跨渠道回退默认音色」说明 | 关闭时，指定音色在主渠道失败后不会静默切换为其他渠道默认音色，避免声音突变。 | 仅语音合成路由策略显示 |

### 业务枚举与预置数据（按需）

#### 1. 新增 4+1 模型主类型与 10 类单行协议（严格 1:1）

| 模型主类型 (`ModelType`) | 中文名 | `modelKey` 前缀 | 推荐计费形态 / 单位 | 首期接口协议 (`ModelWireProtocol`) | 协议单行中文名 |
|---|---|---|---|---|---|
| `image_gen` | 图像生成 | `img` | `FLAT_UNIT` / 张 | `image_openai`<br>`dashscope_image_async` | OpenAI 兼容<br>百炼万相异步 |
| `video_gen` | 视频生成 | `vid` | `FLAT_UNIT` / 秒 | `dashscope_video_async`<br>`ark_video_async`<br>`zhipu_video_async` | 百炼万相视频<br>火山方舟视频<br>智谱视频异步 |
| `asr` | 语音转写 | `asr` | `FLAT_UNIT` / 秒 | `asr_openai`<br>`dashscope_asr_async` | Whisper 兼容<br>百炼语音异步 |
| `tts` | 语音合成 | `tts` | `FLAT_UNIT` / 千字符 | `tts_openai`<br>`dashscope_tts` | OpenAI 语音<br>百炼语音合成 |
| `realtime_voice` | 实时语音（预留） | `rtv` | `FLAT_UNIT` / 分钟 | `realtime_ws` | 实时语音协议 |

#### 2. 内置常见模型规格与音色预设目录（`MODEL_PRESET_SPECS`，按协议 + 模型 ID 前缀自动预填至 `model_assets.config_json`）

> 调研结论：同一渠道下不同模型的分辨率、时长、音效/首尾帧及音色互不互通（例如阿里云百炼下 CosyVoice 龙系列音色与 Qwen-TTS `Cherry/Serena` 音色完全独立），因此**所有可选规格与音色清单真源归属「模型资产 `config_json`」**。系统内置以下常见主流模型预设实现注册/同步模型时一键预填（未命中前缀时回退协议安全默认模板），**所有模型均支持在编辑抽屉增删改规格与自定义音色条目，且 TTS 模型默认 `allowCustomVoiceId: true` 支持按模型透传自定义音色 ID**。

| 能力类型 | 匹配模型前缀（归属渠道） | 预填核心规格 / 音色清单 | 默认倍率 / 计量口径 |
|---|---|---|---|
| `image_gen` | `wan2.*` / `wanx*`（阿里云百炼） | 尺寸 `1024x1024`、`1280x720`、`720x1280`、`1440x1440`；画幅 `1:1`/`16:9`/`9:16`/`3:4`/`4:3`；单次最多 4 张 | `standard: 10000`, `hd: 15000` |
| `image_gen` | `qwen-image*`（阿里云百炼） | 尺寸 `1024x1024`、`1328x1328`、`1664x928`、`928x1664`；画幅 `1:1`/`16:9`/`9:16`/`4:3`/`3:4`；单次最多 4 张 | `standard: 10000`, `hd: 15000` |
| `image_gen` | `doubao-seedream*`（火山方舟） | 尺寸 `1024x1024`、`2048x2048`、`1920x1080`、`1080x1920`；画幅 `1:1`/`16:9`/`9:16`/`3:4`/`4:3`；单次最多 4 张 | `standard: 10000`, `hd: 15000`, `ultra: 20000` |
| `image_gen` | `cogview-*`（智谱 GLM） | 尺寸 `1024x1024`、`1440x720`、`720x1440`、`1280x1280`；画质 `standard`/`hd`；单次最多 1 张 | `standard: 10000`, `hd: 15000` |
| `image_gen` | `gpt-image-*`（OpenAI 兼容） | 尺寸 `1024x1024`、`1024x1536`、`1536x1024`；画质 `standard`/`hd`/`ultra`；支持参考图与局部编辑 | `standard: 10000`, `hd: 20000`, `ultra: 40000` |
| `image_gen` | `dall-e-3`（OpenAI 兼容） | 尺寸 `1024x1024`、`1792x1024`、`1024x1792`；画质 `standard`/`hd`；单次固定 1 张 | `standard: 10000`, `hd: 20000` |
| `video_gen` | `wan2.6*` / `wan2.7*` / `wan3*`（阿里云百炼） | 分辨率 `480p`/`720p`/`1080p`；时长 `5s`/`10s`；画幅 `16:9`/`9:16`/`1:1`；`supportsLastFrame: true`、`supportsAudio: true` | `480p: 7000`, `720p: 10000`, `1080p: 18000`；`audio: 15000` |
| `video_gen` | `wan2.1*`（阿里云百炼极速版） | 分辨率 `480p`/`720p`；时长 `5s`；画幅 `16:9`/`9:16`/`1:1`；`supportsLastFrame: false`、`supportsAudio: false` | `480p: 7000`, `720p: 10000` |
| `video_gen` | `doubao-seedance*` / `seedance*`（火山方舟） | 分辨率 `480p`/`720p`/`1080p`；时长 `4s`/`5s`/`6s`/`10s`；画幅 `16:9`/`9:16`/`1:1`/`3:4`/`4:3`；`supportsLastFrame: true`、`supportsAudio: true` | `480p: 7000`, `720p: 10000`, `1080p: 18000`；`audio: 15000` |
| `video_gen` | `cogvideox-3*`（智谱 GLM） | 分辨率 `720p`/`1080p`；时长 `5s`/`10s`；画幅 `16:9`/`9:16`/`1:1`；`supportsLastFrame: true`、`supportsAudio: false` | `720p: 10000`, `1080p: 18000` |
| `video_gen` | `cogvideox-2*` / `cogvideox-flash`（智谱 GLM） | 分辨率 `720p`/`1080p`；时长 `5s`；`supportsLastFrame: false`、`supportsAudio: false` | `720p: 10000`, `1080p: 18000` |
| `asr` | `paraformer*` / `sensevoice*`（阿里云百炼） | 格式 `mp3/wav/m4a/ogg/flac/mp4`；`supportsDiarization: true`、`supportsHotwords: true`；最长 `3600s` | 按有效音频秒数 |
| `asr` | `whisper*` / `gpt-transcribe*`（OpenAI 兼容） | 格式 `mp3/wav/m4a/webm/mp4`；`supportsDiarization: false`、`supportsHotwords: true`；同步单次 ≤ `25MB / 60s` | 按有效音频秒数 |
| `asr` | `faster-whisper*` / `funasr*`（私有化开源） | 格式 `mp3/wav/m4a/flac/ogg`；`supportsDiarization: true`、`supportsHotwords: true`；允许空 API Key | 按有效音频秒数 |
| `tts` | `cosyvoice-v2*` / `cosyvoice-v3-flash`（阿里云百炼） | 音色：`longanyang`（龙安洋·阳光男）、`longanhuan`（龙安欢·元气女）、`longxiaochun`（龙小春·自然女）、`longlaotie`（龙老铁·东北男）、`longwan`（龙婉·温婉女）；默认 `longanyang`；`allowCustomVoiceId: true` | `charCountMode: 'cjk_double'`（1 汉字 = 2 字符） |
| `tts` | `cosyvoice-v3.5*`（阿里云百炼） | 无内置系统音色（`voiceCatalog: []`），运营可按模型添加自定义音色条目，默认 `allowCustomVoiceId: true` | `charCountMode: 'cjk_double'` |
| `tts` | `qwen3-tts*` / `qwen-tts*`（阿里云百炼） | 音色：`Cherry`（芊悦·阳光女）、`Serena`（苏瑶·温柔女）、`Ethan`（晨煦·温暖男）、`Chelsie`（千雪·二次元女）、`Momo`（茉兔·活泼女）；默认 `Cherry`；`allowCustomVoiceId: true`（支持自定义音色扩展） | `charCountMode: 'cjk_double'` |
| `tts` | `tts-1*` / `gpt-4o-mini-tts`（OpenAI 兼容） | 音色：`alloy`、`echo`、`fable`、`onyx`、`nova`、`shimmer`、`coral`、`sage`；默认 `alloy`；格式 `mp3/opus/aac/flac/wav/pcm`；`allowCustomVoiceId: true` | `charCountMode: 'unicode'`（1 字符 = 1 字符） |
| `tts` | `fish-speech*` / `gpt-sovits*`（私有化 TTS） | 默认空列表（`voiceCatalog: []`），运营按模型录入自定义音色条目；`allowCustomVoiceId: true`；允许空 API Key | `charCountMode: 'unicode'` |

#### 3. 新增 4 条系统内置路由策略 Seed（`profile_type = 'system'`，不可删除）

| `profile_key` | 中文展示名 | 归属模块 | 必需能力 | 默认资源池 | 默认分档并发（`TRIAL/LITE/PRO/ENT`） |
|---|---|---|---|---|---|
| `media.image_gen` | 图像生成与编辑 | 内容与视觉创作 | `image_gen` | `media_async` | `1 / 2 / 5 / 10` |
| `media.video_gen` | AI 视频生成 | 短视频创作 | `video_gen` | `media_async` | `1 / 2 / 4 / 8` |
| `speech.asr` | 离线语音转写 | 听记与知识入库 | `asr` | `media_async` | `1 / 2 / 5 / 10` |
| `speech.tts` | 语音合成配音 | 口播与语音交互 | `tts` | `standard` | 沿用策略单租户限流 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：范式 B 异步作业全链路闭环与幂等提交
**关联**：FR-01, FR-02, FR-13, BR-02, BR-05
- **Given**：已配置 `image_gen` 或 `video_gen` 活跃模型与 985 有效单价，租户积分充足，本地 PG17 + Redis 7 + 981 `job-worker` 与 993 COS（mock/prod）就绪。
- **When**：业务以同一 `idempotencyKey` 连续调用 `media.submitImageJob` 两次，随后 `job-worker` 轮询直至厂商 Mock 返回成功与临时成品 URL。
- **Then**：两次提交返回相同 `jobId` 且仅产生 1 笔 995 Hold；作业依次流转 `QUEUED → RUNNING → TRANSFERRING → SUCCEEDED`；成品自动流式转存至 993 `storage_files`（归属该 `tenantId`），`outputFilesJson` 仅含 `cosFileId` 无上游临时裸链；995 Hold 按实算积分 Commit，并触发 `ModelAsyncJobCompletionRegistry` 回调与 Redis PubSub 事件。
- **验证方式**：PG + Redis + BullMQ 真机全链路集成测试。

### AC-02：Webhook 零信任唤醒与纯轮询兜底双模式
**关联**：FR-01, BR-04
- **Given**：存在一条处于 `RUNNING` 态的 `model_async_jobs` 记录，已生成 `callbackTokenHash`。
- **When**：① 使用伪造 `callbackToken` 请求 `POST /api/v1/webhooks/model-runtime/:providerCode/:jobId`；② 使用合法 `callbackToken` 但回调体伪造 `status: "SUCCEEDED"` 与假 URL 请求；③ 不配置公网回调基址，等待 BullMQ 阶梯延迟轮询触发。
- **Then**：① 伪造 token 返回 `401`/`403` 且不改任何作业状态；② 合法 token 立即入队一次高优查单任务并返回 `200`，Worker 仅以主动向厂商查单的真实响应为准（拒绝假 URL）；③ 无回调时纯轮询 100% 正常推进至终态。
- **验证方式**：API 路由 + Worker 真机集成测试。

### AC-03：Submit 阶段 Failover 与 Running 阶段严禁重提红线
**关联**：FR-01, BR-03
- **Given**：路由策略配置主模型 A 与备模型 B。
- **When**：① 场景 1：Submit 时模型 A 返回 `503`；② 场景 2：Submit 时模型 A 成功返回 `vendorTaskId`，但后续第 1 次查单时模型 A 返回网络超时。
- **Then**：① 场景 1 自动切换模型 B 成功提交并落库 `modelKey = B`；② 场景 2 绝不向模型 B 重新提交，仅对模型 A 执行退避重试查单，上游提交次数严格为 `1`。
- **验证方式**：单元测试 + 真机集成测试断言上游调用次数。

### AC-04：规格倍率整数换算与 TTS 双模式精确字符计量
**关联**：FR-03 ~ FR-06, FR-08, BR-07
- **Given**：视频模型配置 `resolutionMultipliers: { "720p": 10000, "1080p": 18000 }`、`audioMultiplier: 15000`（1.5x），单价为 `10 点/秒`；百炼 TTS 模型配置 `charCountMode: 'cjk_double'`，OpenAI TTS 配置 `charCountMode: 'unicode'`。
- **When**：① 提交 5 秒 1080P 原生有声视频任务并成功；② 向百炼 TTS 与 OpenAI TTS 分别输入相同文本 `"你好AI"`（2 汉字 + 2 英文，无上游 `usage` 返回）。
- **Then**：① 视频换算倍率 `27000 bps`（2.7x），等效秒数 `Math.ceil(5 × 27000 / 10000) = 14` 秒，精确扣 `140` 积分，`model_invocation_logs.billing_multiplier_bps = 27000`；② 百炼 TTS 统计 `6` 字符（`2×2 + 2`），OpenAI TTS 统计 `4` 字符，零浮点误差。
- **验证方式**：纯函数领域单元测试 + 985 结算集成测试。

### AC-05：短语音同步快捷通路与结构化 ASR 输出
**关联**：FR-05, FR-06
- **Given**：已配置 `asr_openai`、`dashscope_asr_async`、`tts_openai`、`dashscope_tts` 模型。
- **When**：① 调用 `speech.transcribe` 传入 15 秒音频（开启 `enableDiarization` 与 `hotwords`）；② 传入 120 秒音频调用同步 `speech.transcribe`；③ 调用 `speech.synthesize` 合成 50 字中文并 `saveToCos: true`。
- **Then**：① 返回完整 `text`、带 `startMs`/`endMs`/`speakerId` 的 `segments[]` 与 `durationMs`，并按秒结算；② 明确拒绝并提示 COPY-04 改用 `submitTranscribeJob`；③ 同步返回音频并转存 993 COS 返回有效 `fileId`。
- **验证方式**：Protocol Driver 单测 + 真机集成测试。

### AC-06：可选成品内容安全复检与转存 SSRF 防护
**关联**：FR-02, BR-05, BR-06, NFR-03
- **Given**：路由策略开启 `enable_output_moderation = true`。
- **When**：① 上游返回指向 `http://127.0.0.1/evil.png` 的临时 URL；② 上游返回合法外网图片，但 978 `moderation.check` 返回 `block`。
- **Then**：① SSRF 守卫直接拦截，作业落 `FAILED`（`MODEL_MEDIA_TRANSFER_FAILED`）并释放 Hold；② 图片隔离不对外交付，作业落 `FAILED`（`MODEL_OUTPUT_BLOCKED`），Hold 按 `freeOnFailure` 规则处置。
- **验证方式**：安全单元测试 + 真机集成测试。

### AC-07：异步 Hold 心跳续约、超时自愈与取消计费口径
**关联**：FR-01, FR-13, BR-08, NFR-01
- **Given**：存在运行中异步作业与超期失联作业（`expiresAt < now()`）。
- **When**：① 正常轮询推进超过初始 180s TTL；② 运行 `reconcile-stale-async-jobs` 巡检任务；③ 分别在 `QUEUED`（未受理）与 `RUNNING`（厂商不支持取消）态调用 `cancelJob`。
- **Then**：① `renewHold` 成功顺延 Hold 有效期不误释放；② 超期失联作业被置 `TIMEOUT` 且 995 Hold 全额释放；③ `QUEUED` 取消立即释放 Hold，`RUNNING` 不可取消态继续追踪终态确保不产生白嫖资损。
- **验证方式**：PG + Redis 真机集成测试。

### AC-08：TTS 跨渠道音色保护与 `media_async` 独立资源池隔离
**关联**：FR-06, FR-08, BR-09, BR-10
- **Given**：① TTS 路由策略配置主渠道百炼（`longxiaochun`）与备渠道 OpenAI（`alloy`）；② `TRIAL` 租户并发上限为 `1`。
- **When**：① `allow_voice_fallback = false` 时主渠道失败；② `allow_voice_fallback = true` 时主渠道失败；③ `TRIAL` 租户已有 1 条在途视频任务时再提交第 2 条视频任务，同时发起 1 条实时对话。
- **Then**：① 拒绝静默切换音色并抛受控错误；② 回退 `alloy` 成功并标 `voiceFallbackApplied: true`；③ 第 2 条视频任务被 `media_async` 限流拒绝，而同租户实时对话 `standard` 池 100% 正常通过。
- **验证方式**：Redis 真机限流与管线集成测试。

### AC-09：`realtime_voice` 资产注册位预留与多租户隔离
**关联**：FR-07, NFR-02
- **Given**：管理端登记一条 `realtime_ws` 渠道与 `rtv.*` 模型；租户 A 与租户 B 各自存在 `model_async_jobs` 记录。
- **When**：① 尝试通过运行时调用该 `rtv.*` 模型；② 租户 A 使用租户 B 的 `jobId` 调用 `getJob` / `cancelJob` 或直接通过 PG 非超管用户 `lingshu_app` 跨租户查询。
- **Then**：① 返回 `501 MODEL_RUNTIME_CAPABILITY_RESERVED`；② 跨租户访问均返回 `404` / 零行，FORCE RLS 与显式 `tenantId` 过滤双重生效。
- **验证方式**：PG `lingshu_app` 真库集成测试。

### AC-10：内置模型规格预填、按模型自定义音色与上下文试跑自适应
**关联**：FR-06, FR-09, FR-11, UI-01
- **Given**：管理端已配置阿里云百炼、火山方舟、智谱及私有化渠道。
- **When**：① 依次注册 `wan2.7-i2v`、`cogvideox-3`、`cosyvoice-v3-flash`、`qwen3-tts-flash`；② 在 `qwen3-tts-flash` 模型编辑抽屉新增一条自定义音色（如 `my_brand_v1` /「品牌专属女声」）；③ 分别在模型行点击「试跑」唤起 720px 抽屉。
- **Then**：① 4 个模型均自动预填对应分辨率/时长/音效/音色预设；② `cogvideox-3` 试跑抽屉自动隐藏原生音效开关，`wan2.7-i2v` 正常展示音效开关；③ `qwen3-tts-flash` 试跑抽屉下拉列表包含内置音色及刚新增的「品牌专属女声」，且支持直接输入临时自定义音色 ID 发起试听；④ 全页面无独立「全模态试跑」入口，无抽屉内模态切换 Tab。
- **验证方式**：前端单测 + 本地真库浏览器走查。

### AC-11：管理端 `/llm-gateway` 异步任务运维与全仓工程门禁
**关联**：FR-10, FR-14, UI-01, NFR-04
- **Given**：管理端本地连接真库启动，登录平台管理员账号进入 `/llm-gateway`。
- **When**：① 在「异步任务」Tab 按状态/能力/租户筛选作业，打开 640px 抽屉预览 COS 成品，对失败任务点「重新发起」验证生成新作业号且保留原终态记录，对在途任务测试「释放预扣」二次确认；② 运行全仓 `pnpm check:constraints` 与 `web-design-guidelines` 离线逐行审计。
- **Then**：① 全流程无报错、无裸枚举/英文底层词、无紫色、主 CTA 清晰、宽表操作列右固定；② L3（含新媒资/语音拦截）+ U1–U5 + T1/T2 门禁全绿，`web-design-guidelines` P0/P1 缺陷清零。
- **验证方式**：`pnpm check:constraints` + 双端构建 + 本地真库浏览器走查 + 离线逐行审计报告。

## 待确认事项

无（能力边界、首期厂商协议、Webhook 唤醒架构、可选成品安全复检、规格倍率换算、ASR/TTS 契约深度与容灾红线均已与负责人对齐确认）。

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-07（v3） | 补全常见主流模型内置规格预设（19 组，含 `qwen-image`/`dall-e-3`/`wan2.1`/`cogvideox-2`/`faster-whisper`/`funasr`/`fish-speech` 等）；全量 TTS 模型均支持在模型配置中自定义维护音色条目及默认开启 `allowCustomVoiceId: true`；修正 BR-10 同步短语音与异步长任务共用策略时的资源池自动分流规则；拆分 AC-10 / AC-11 锁定预设预填与自定义音色验收。 | FR-06, BR-10, 预设目录表, AC-10, AC-11 |
| 2026-12-07（v2） | 按评审意见修订：① 取消独立「全模态试跑」入口，严格沿用 979/978 具体模型/策略行上下文唤起 720px 试跑抽屉范式，所有表单选项 100% 由目标模型 `config_json` 驱动；② 明确图像尺寸/分辨率、视频时长/分辨率/首尾帧/音效、TTS 音色清单归属「模型资产 `config_json`」，新增 `MODEL_PRESET_SPECS` 内置预设目录（覆盖百炼 Wan/CosyVoice/Qwen-TTS/Paraformer、方舟 Seedream/Seedance、智谱 CogView/CogVideoX、OpenAI 兼容）；③ 明确「异步任务」重试遵循 BR-02 终态不可逆原则（新建关联 `retried_from_job_id` 作业）及同步短语音走 `standard` 池不与长视频互相阻塞；④ 静态原型 100% 对齐 978/979 `base.css` 视觉体系。 | FR-09 ~ FR-12, BR-10, UI-01, 枚举与预设表 |
