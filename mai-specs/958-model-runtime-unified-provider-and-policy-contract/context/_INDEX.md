# 素材索引 — 958

| 文件 | 类型 | 来源与原名 | 关键内容摘要 | 收集日期 | 派生自 |
|---|---|---|---|---|---|


## 关键发现

- 一厂商一渠道重构：model_providers 升级为统一厂商账号配置（共享主密钥、公共请求头与连通探活），内置厂商（千问/阿里云百炼、火山方舟、智谱 GLM、DeepSeek、月之暗面）按 ModelType 自动映射协议与默认端点，允许按能力域做异构覆写（如阿里云内容安全 AK/SK），custom 保持单能力极简模式。
- 能力模型 v2：补齐对话模型原生多模态输入标签（audio_in / video_in / file_in）与三态思考模式（thinkingMode: none | always_on | toggleable），协议驱动层补齐多模态报文序列化与 enable_thinking / reasoning_effort / thinking 参数精确透传。
- 四层保鲜自动发现引擎：L1 厂商原生元数据直读（如 DashScope inference_metadata / OpenRouter / Gemini）+ 跨能力域自动分组；L2 可热同步开放模型元数据字典（零强依赖、断网跳过）；L3 按需一键真实能力微探针（tool_use / structured / vision / thinking_toggle / audio_in，COST_ONLY 审计并标记已实测）；L4 极简启发式兜底 + 运营人工覆写锁（manual 永不被覆盖），挂载后自动匹配推荐关联策略。
- 策略强一致性契约：采用 auto_tier 方案 2（fast 与 pro 共享基础 requiredCapabilities 强一致，pro 链额外声明 proRequiredCapabilities 强一致且命中不降级）；引入策略级模态履行契约 modalityPolicyJson（image/audio/video/document 各自配置 OFF | NATIVE | BRIDGE，NATIVE 自动并入模型链强一致契约，BRIDGE 显式强绑定同系统辅助策略如 speech.asr / doc.ocr 并受反向依赖保护）。
- 资产变更反向保护：修改/禁用已入链模型资产或删减能力标签时，强制校验是否破坏关联策略强一致契约并拦截提示。
- 管理端交互一次到位：厂商渠道卡按统一账号收纳多能力模型，发现抽屉支持能力域分组 + 一键实测探针 + 策略推荐；策略抽屉采用顶部有效能力预览条 + 4 行模态矩阵卡 + 深度思考策略分段器 + 契约实时过滤模型选择器 + 同步按有效能力渲染的试跑抽屉。

## 开放问题

- 存量已拆分的同厂商多渠道（如 qianwen / qianwen_emb / qianwen_img）如何零停机平滑迁移或兼容并存（保留旧记录只读兼容 vs 迁移合并脚本），需在技术设计阶段明确。
- 开放元数据字典热同步的默认数据源与国内网络可达镜像策略（及定时同步周期）需在技术设计阶段确定。
- 一键真实能力微探针的并发限流、超时预算与内置最小图片/音频探针夹具规格需在技术设计阶段明确。
