# 945: AI 总管家开放式执行插件生态（联网搜索、媒资、沙箱与桌面端）

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P2 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared, packages/agent-runtime, packages/capability-hub, apps/api, apps/agent-worker, apps/desktop-agent, apps/web-merchant |

## 一句话描述

【AI总管家 Phase 4 · 承接 948】基于同步 ToolPack 与异步 HandsDispatchPort 双轨插件契约，分批接入联网搜索与网页读取、AIGC 异步媒资生成、多租户安全代码/报表沙箱及桌面端 WSS 指纹浏览器执行等开放式动手能力插件。

## 背景

除操作灵枢自身系统外，AI 总管家最终需具备通用开放式执行能力。本需求承接 948 插件框架与 962 Brain-Hands 异步通道、969 能力中台及 977 异步媒资引擎，以标准插件形态规划并分批演进四类开放式执行能力（按难度与优先级灵活落地）。

## 关键决策

- **范围切片（Phase 4A）**：945 聚焦交付「联网搜索与网页读取（`open_web`）」与「AIGC 异步媒资生成（`open_media`）」两大开放式执行能力包闭环；代码/报表沙箱（Phase 4B）与桌面端 WSS 指纹浏览器（Phase 4C）在本需求 PRD 中明确边界，拆分为独立后续 Feature。
- **联网搜索分层架构**：通用联网采用内置 `open_web` 能力包 + 可插拔 `WebSearchProviderPort`（首期内置博查 Bocha + `mock`）+ `ssrf-fetch` 网页读取，保持与模型路由解耦；主对话默认禁用模型原生联网以防并行双扣与引用分裂（未来若复用须收敛为 `WebSearchProviderPort` 独立适配器）；垂直/行业搜索由 969 MCP 连接器生态承接。
- **联网交互入口**：默认按需自动触发（`AUTO`），商家端工作台输入框新增轻量「联网搜索」三态开关芯片（`AUTO`/`ON`/`OFF`）。
- **AIGC 媒资分级确认**：生图与语音合成默认 L1 自动执行（前置余额预检与合规校验），生视频默认 L2 对话流原位确认卡确认后再派发 `MODEL_ASYNC` 异步任务。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，有效需求与 AC 唯一维护源）](spec/PRD.md)
- [工作台交互高保真静态原型](spec/prototype/index.html)
- [技术设计方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案图解审阅版（HTML）](design/TECH_DESIGN.html)
- [方案评审报告（design_review）](review/design_review.md)
- [代码评审报告（code_review）](review/code_review.md)
