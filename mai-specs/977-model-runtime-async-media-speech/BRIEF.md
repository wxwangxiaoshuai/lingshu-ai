# 977: 异步 AIGC 媒资与语音模型引擎（ImageGen/VideoGen/ASR/TTS）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/model-runtime,packages/db,packages/shared,apps/api,apps/job-worker,apps/web-admin |

## 一句话描述

在 packages/model-runtime 引入范式 B 异步长耗时模型作业骨架（对接 981 BullMQ job-worker 轮询/回调、993 腾讯云 COS 成品租户隔离转存、异步 Hold 续期与超时释放）；交付文生图（media.submitImageJob）、图生视频/混剪（media.submitVideoJob）、离线语音转写（speech.transcribe）与语音合成（speech.synthesize）原语与 Adapter，并预留 REALTIME_VOICE 实时语音注册位；在 web-admin 扩展异步模型任务监控与媒资成本看板。

## 背景

Model Runtime 全模态底座第 3 期（W2-3c）：将长耗时异步 AIGC 媒资与离线语音能力统一纳入平台模型治理与双账本毛利体系，为追爆内容工厂、短视频混剪、音视频知识入库及后续实时语音外呼奠定统一底座。

## 关键决策

- **能力与范式边界**：`video_gen` 严格聚焦 AIGC 视频生成（不含 FFmpeg 剪辑编排）；`image_gen` / `video_gen` 统一走范式 B 异步作业骨架，`asr` / `tts` 采用「短语音同步快捷通路 + 长音视频/长文本异步作业」双入口；`realtime_voice`（`rtv` / `realtime_ws`）仅预留资产与协议注册位。
- **双引擎异步推进**：981 BullMQ 阶梯延迟轮询 100% 兜底 + 统一防伪 Webhook 唤醒端点（`/api/v1/webhooks/model-runtime/:providerCode/:jobId`），回调仅触发主动查单，绝不直接凭回调体入账；Submit 阶段允许 Failover，上游受理返回 `vendorTaskId` 后严禁重提。
- **成品安全托管与复检**：所有上游临时媒资强制经 SSRF 防护流式转存至 993 租户隔离 COS 后再 Commit；路由策略支持按需开启 978 `moderation.check` 成品安全复检。
- **零改表规格倍率与 TTS 计量归一**：通过 `config_json` 规格倍率表（整数万分比 `bps`）换算等效基准单位送入 985 `FLAT_UNIT`；TTS 支持 `unicode` / `cjk_double`（百炼汉字×2）双口径及跨渠道音色保护开关。
- **模型级规格/音色预设与上下文试跑**：调研确认图像分辨率/尺寸、视频时长/首尾帧/音效、TTS 音色均归属具体**模型资产（`model_assets.config_json`）**，系统内置 `MODEL_PRESET_SPECS` 自动预填；管理端不设独立「全模态试跑」入口，严格沿用 979/978 具体模型/策略行内唤起 720px 试跑抽屉并按该模型 `config_json` 动态渲染表单。

## 上下文索引

- [产品需求规格（PRD，有效需求来源）](spec/PRD.md)
- [管理端静态高保真原型](spec/prototype/index.html)
- [技术设计方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [供评审代码设计（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案 HTML 审阅版](design/TECH_DESIGN.html)
- [素材索引](context/_INDEX.md)
