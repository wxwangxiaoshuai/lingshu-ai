# 素材索引 — 962

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 承接 Feature 1 的策略强一致契约与模态履行契约（modalityPolicyJson），在 @lingshu/model-runtime 提供 resolveEffectiveCapabilities(profileKey) 能力自省与热缓存引擎，综合主策略契约、链内模型思考模式及所绑桥接策略（speech.asr / doc.ocr）的实时健康态，产出确定性 EffectiveCapabilities。
- 商家端新增 GET /api/v1/merchant/workbench/capabilities?agentCode=... 接口（可随会话初始化下发），驱动前端工作台零硬编码动态渲染：图片/语音/视频/文档上传入口、文件格式与大小/时长限制、以及深度思考三态按钮（隐藏 / 锁定常开 / 可自由切换）。
- POST /messages 入口执行最前置门禁：积分余额只读预检最前置 + 校验所有 fileIds 的 MIME 与时长/大小符合当前数字员工的 EffectiveCapabilities（防绕过前端）。
- agent-worker 新增输入物化阶段（Input Materialization，位于首次调主 LLM 之前）：NATIVE 模态直接组装多模态 Content Part 直通；BRIDGE 模态自动调用绑定的 speech.asr / doc.ocr 策略转写或解析，并按 fileId 缓存解析结果（多轮追问零重复转写/零重复扣费），SSE 步骤轨实时展示转写/解析进度，计费归因到本次 Agent Run，失败明确报错不瞎编。
- Agent 深度赋能：动态读取命中模型的 contextWindowTokens 计算 Compaction 阈值；完整透传 enableThinking 开关；前置对齐 964 中深度思考控制相关体验问题。

## 开放问题

- 依赖前序 Feature（模型底座能力升级、统一厂商多能力接入与策略强一致契约）落地 modalityPolicyJson 与 thinkingMode 协议透传。
- 商家端工作台语音输入是否在本期同步支持浏览器端实时录音直传，还是先支持音频文件上传 + 录音作为可选增强，需在 PRD 阶段与用户体验一起对齐。
- BRIDGE 预处理结果缓存（按 tenantId + fileId + bridgeStrategyVersion）的 TTL 与 COS/PG 存储归属需在技术设计阶段明确。
