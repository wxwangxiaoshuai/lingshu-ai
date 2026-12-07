# 979: 全模态模型执行底座核心、对话/视觉/Jev决策引擎与运营台 v1

| 项 | 值 |
|---|---|
| Phase | done |
| Profile | standard |
| 优先级 | P1 |
| 负责人 | wangxing |
| 目标日期 | 待填 |
| 涉及子系统 | packages/model-runtime,packages/db,packages/shared,packages/redis,packages/compliance,apps/api,apps/web-admin |

## 一句话描述

新建 packages/model-runtime 统一模型执行与治理底座（PG+Redis热缓存、内置计费Hold/Commit、租户限流与资源池隔离、熔断Fallback、主动Abort、输入输出门禁、脱敏观测）；内核复用 Vercel AI SDK 交付 Chat/Reasoning/VLM（invoke/stream/invokeStructured 与 JSON 三级修复、Tool参数归一化）及 Jev 轻量决策引擎（choice/noul/score 校准概率原语与兼容降级）；交付 web-admin 模型运营台 v1，接通 packages/compliance 三个真实 LLM Port，并上线全仓 L3 防直连逃逸门禁。

## 背景

Wave 2 自底向上底座第 3 层（W2-3）：在 Agent Worker 与上层业务全面开工前，建立全平台唯一可控的模型执行与运营治理边界，统一承载计费防穿仓、合规门禁、高可用路由、结构化修复与毛利观测，彻底杜绝业务代码直连外部模型逃逸。

## 关键决策

- **多协议 × 供应商正交解耦与缓存透传**：`packages/model-runtime` 内置 4 大协议驱动（`openai_responses` / `openai_chat` / `anthropic_messages` / `google_gemini`）与 6 类供应商预设（DeepSeek / 阿里云百炼 / 火山方舟 / 月之暗面 Kimi / 智谱 GLM / 自定义），支持各协议标准 `GET /models` 模型发现同步与消息块 `cacheable` 缓存提示透传；在底座层统一归一化输入、输出（含推理块/Tool 参数）、985 计费四维 Token（`inputUncachedTokens`/`inputCachedTokens`/`cacheWriteTokens`/`outputTokens`，附加观测 `reasoningTokens`）与标准错误码，支持跨协议无感切换。
- **路由策略（Routing Profile）+ 双调用模式 + 2 档智能分级**：将原“场景”升级为「路由策略（`profileKey`）」，区分**系统内置策略**（代码常量绑定、不可删）与**自定义策略**（供运营新建并挂载给未来 AI 员工）；调用方通过互斥 `target` 自主选择「按路由策略调用」或「指定具体模型调用」（均强制过同一治理与计费底座）；策略支持**固定主备链**与**2 档智能分级（`fast` 极速省钱档 ↔ `pro` 旗舰强推理档）**，分级由调用方 `complexityHint?: 'fast' | 'pro'` → 毫秒级规则引擎 → 可插拔 `ComplexityRouterPort` 三级判定，先定模型再 Hold 计费。
- **参数三层分工与 6 层可靠性纵深**：治理/安全/成本/协议护栏归 `model-runtime` 独占，任务语义与采样参数（`temperature` / `topP` / `reasoningEffort` 等）归调用方主导，`maxOutputTokens` 与 `timeoutMs` 走“策略默认 → 调用方覆写 → 底座硬顶”三层合并且协议不兼容参数自动静默裁剪；以三池限流隔离、精准错误分类+分布式熔断+跨协议切换、JSON 三级修复+Jev 降级护栏、幂等+实时换 Hold、防递归+异步观测、CI L3 防逃逸构筑 6 层可靠性防线。
- **Chat 正交原语与 Jev 降级契约**：对外统一提供 `chat.invoke` / `chat.stream`（均原生支持可选 `outputSchema`，同步含 JSON 三级修复、流式含 `partialObject` 与流尾轻量修复）；`Jev`（`choice` / `noul` / `score`）优先走 `logprobs` 校准概率（`calibrated: true`），不支持时降级为结构化输出、置信度封顶且显式标记 `calibrated: false`，并扩展 980 `RewriteCandidateScorerPort` 契约承接校准状态。
- **1:1 模型资产与 985 计价契约（原位零跳转配价）**：模型自然键 `modelKey = llm.<providerCode>.<modelSlug>` 直接作为 985 `meterKey` 与 995 积分流水键（零反查、零冗余，创建后只读锁定）；删除旧两段式 Seed `llm.deepseek-chat` 并按新规则重建 Seed；管理端在「模型网关」复用 985 计价抽屉原位配价（零跳转闭环），未配置 `ACTIVE` 计价规则的模型禁止加入租户生产路由。
- **全局统一平台租户常量与分级脱敏观测**：一步到位将全仓平台租户常量统一为 `PLATFORM_TENANT_ID = 'tn_platform'`（移除旧名 `PLATFORM_AUDIT_TENANT_ID`，不留兼容别名），走 `COST_ONLY`（免扣积分、仅记平台真实成本、独立限流池，商家列表与商业报表过滤）；PG 观测表存脱敏后的可读请求/响应正文（强制清洗密钥与高敏 PII 为 `[REDACTED]`，VLM 图像仅存 COS 引用/摘要），仅正文大字段 30 天定时清理（预留加密存储位），结构化指标与成本元数据保留 180 天。

## 上下文索引

- [素材索引](context/_INDEX.md)
- [产品规格 PRD（有效需求来源）](spec/PRD.md)
- [管理端模型网关 v1 高保真静态原型](spec/prototype/index.html)
- [技术方案 TECH_DESIGN](design/TECH_DESIGN.md)（[审阅版 HTML](design/TECH_DESIGN.html) · [供评审代码附录](design/CODE_DESIGN.md)）
- [设计评审 design_review](review/design_review.md)
- [代码评审 code_review](review/code_review.md)（已复评通过 + 真机 PG17/Redis7 实测全绿）
- [业务测试计划 TEST_PLAN](test/TEST_PLAN.md)
