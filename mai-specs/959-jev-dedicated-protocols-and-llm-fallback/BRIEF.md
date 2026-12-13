# 959: JEV 轻量裁决模型标准协议与 LLM 兜底引擎

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/db,packages/model-runtime,apps/api,apps/web-admin |

## 一句话描述

新增独立模型类型 jev（轻量裁决）及两大业界标准协议驱动（vLLM/SGLang /v1/score 与 Jina /v1/classify），构建专用轻量小模型主用加 LLM logprobs/结构化兜底的双层裁决链路与管理端全链路配置试跑体验。

## 背景

当前 model-runtime 中的 JEV（choice/noul/score）仅复用通用 LLM 的 logprobs 或 JSON 自评实现，缺乏面向专用轻量裁决小模型（Cross-Encoder/NLI/Reward/Zero-Shot Classifier）的标准 HTTP 协议与独立模型类型。实际生产中高频裁决应优先走轻量、低时延、低成本且精确校准的专用小模型，仅在异常或未部署时由通用 LLM 自动兜底。

## 关键决策

- **双层裁决编排**：采用同链主备混排（对齐 OCR / 审核范式），新增 `jev` 能力标签，`jev` 专用模型默认具备，`llm` 可在高级能力中勾选 `jev` 作为兜底，在固定主备链中按序排列「专用小模型 → LLM 兜底」。
- **系统内置策略**：升级 `compliance.candidate_scorer` 为 `jev` 能力契约（兼容迁移存量已绑定 LLM），并新增通用系统策略 `jev.default`（通用轻量裁决）。
- **管理端在线试跑**：覆盖三原语（是非判定 / 多选分类 / 连续打分）与裁决引擎层级溯源（专用模型校准 / 大模型概率校准 / 大模型结构化降级）。
- **渠道接入方式**：复用「自定义接入」与现有厂商能力域覆写接入 `jev_vllm_score`（允许内网免密）和 `jev_jina_classify`，不新增一级厂商预设。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求与 AC 唯一维护源）](spec/PRD.md)
- [管理端静态高保真原型](spec/prototype/index.html)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [供评审代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案图解审阅版（HTML）](design/TECH_DESIGN.html)
- [技术方案评审报告（design_review）](review/design_review.md)
- [代码审查报告（code_review）](review/code_review.md)
