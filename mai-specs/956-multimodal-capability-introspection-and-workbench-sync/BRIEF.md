# 956: 全模态能力自省与Agent工作台端到端联动

| 项 | 值 |
|---|---|
| Phase | draft |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | 汪小帅 |
| 目标日期 | 待填 |
| 涉及子系统 | packages/shared,packages/model-runtime,packages/agent-runtime,apps/agent-worker,apps/api,apps/web-merchant |

## 一句话描述

交付model-runtime有效能力自省引擎与商家端能力契约下发接口，打通agent-worker原生直通与ASR/OCR策略桥接输入物化管线（含解析缓存与SSE步骤轨进度）、动态上下文窗口适配及商家端工作台按能力契约动态渲染多模态上传入口与三态深度思考按钮。

## 背景

承接958策略强一致契约与双轨模态配置，消除Agent与商家端工作台对模型能力的静态硬编码，实现纯文本旗舰+ASR/OCR桥接的全模态体验与按数字员工自适应的输入框交互。

## 关键决策

- **语音输入交互形态**：本期同步支持音频文件上传与浏览器端一键录音直传（复用 `chat_attachment` 预签名上传与音频处理管线，单段默认上限 5 分钟）。
- **工作台输入区布局**：采用统一「附件」智能入口（Hover 展示当前数字员工支持的模态类型与上限）+ 音频可用时旁置独立麦克风按钮，保持输入框克制留白。
- **BRIDGE 文档解析智能分流**：纯文本（`.txt/.md/.csv`）、文字版 Office（`.docx/.xlsx`）与文字版 PDF 优先走零成本本地提取，仅图片与扫描版 PDF 触发 `doc.ocr` / `vision` 桥接扣费。
- **切员工与熔断防呆**：切换数字员工时实时同步思考开关并复检草稿区存量附件，不兼容附件不静默丢弃而是标红高亮并支持一键移除；桥接服务临时熔断时自省实时降级并提示原因。
- **跨线协同对齐（承接 958 / 961 / 955）**：进入 `TECH_DESIGN` 阶段时须同步对齐：① 958 实际代码中的 `thinkingMode` 三态枚举为 `'none' | 'always_on' | 'toggleable'`（非 `unsupported`）；② 961 已升级为 `Turn` 模型与 Session 双轨 SSE（输入物化步骤轨进度直接复用 `tool.progress`，不再引用旧 `Run` / `step.update`），且已引入 `agent.utility` 系统轻量策略；③ 预留或协同 955 透传 `affinityKey`（=`sessionId`）与 `agentTrace: { sessionId, threadId, turnId, runId, stepSeq }` 契约。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，唯一需求与 AC 维护源）](spec/PRD.md)
- [商家端工作台高保真交互原型](spec/prototype/index.html)
