# 956: 全模态能力自省与Agent工作台端到端联动

| 项 | 值 |
|---|---|
| Phase | done |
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

- **语音输入交互形态**：本期同步支持音频文件上传与浏览器端一键录音直传（复用 `chat_attachment` 预签名上传与音频处理管线，单段默认上限 5 分钟；采用“录音硬停 + 前端音视频元数据预检 + 后端入口 MIME/大小/声明时长校验 + Worker 物化真实时长兜底”三层校验口径）。
- **工作台输入区布局与 Queue/Steer 边界**：采用统一「附件」智能入口（Hover 展示当前数字员工支持的模态类型与上限）+ 音频可用时旁置独立麦克风按钮，保持输入框克制留白；运行中 `Queue` 排队模式支持附件与录音，`Steer` 插话纠偏模式仅支持纯文本。
- **BRIDGE 文档智能分流与 `read_attachment` 分工**：纯文本（`.txt/.md/.csv`）、文字版 Office（`.docx/.xlsx`）与文字版 PDF 优先走零成本本地提取，仅图片与扫描版 PDF 触发 `doc.ocr` / `vision` 桥接扣费；短文本（≤ 8,000 字符）直接内联注入上下文，超长文档/识别结果仅注入前段摘要与指针并复用 `read_attachment` 按需翻页读取。
- **多轮历史多模态分级保留（方案 C）**：BRIDGE 产物作为纯文本/指针自然进入历史账本，并按 `tenantId + fileId + bridgeStrategyVersion` 缓存防重试/跨会话重复扣费；NATIVE 音频/视频仅当前轮直通（历史轮次折叠为轻量占位），NATIVE 图片滑动窗口保留最近 2 轮（最多最近 4 张原图），NATIVE 文档仅当前轮直通、历史折叠为 `read_attachment` 指针。
- **工作台定位与防呆聚焦（协同 954）**：956 不在工作台新增「切换员工」控件；能力契约接口去工作台化命名为 `GET /api/v1/merchant/agent/capabilities?agentCode=...`，前端按 `agentCode` 解耦封装以原生支持 [954](../954-orchestrator-workbench-and-agent-chat-separation/BRIEF.md)（总管家专属工作台与数字员工独立对话空间）；草稿附件标红防呆与一键移除聚焦于**桥接熔断降级（`DEGRADED`）与策略热变更**场景。
- **跨线协同对齐（承接 958 / 961 / 960 / 955）**：① 958 实际 `thinkingMode` 三态枚举为 `'none' | 'always_on' | 'toggleable'`；② 961/960 已升级为 `Turn` 模型与 Session 双轨 SSE（输入物化步骤轨进度直接复用 `tool.progress`），`agentTrace` 已接通；③ 956 仅预留透传 955 的 `affinityKey`（=`sessionId`）字段，不提前揉入粘滞路由实现。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品需求规格（PRD，唯一需求与 AC 维护源）](spec/PRD.md)
- [商家端工作台高保真交互原型](spec/prototype/index.html)
- [技术方案（TECH_DESIGN）](design/TECH_DESIGN.md)
- [供评审的代码设计附录（CODE_DESIGN）](design/CODE_DESIGN.md)
- [技术方案图解审阅版（HTML）](design/TECH_DESIGN.html)
