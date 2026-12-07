# PRD：全模态模型执行底座核心、对话/视觉/Jev 决策引擎与模型网关运营台 v1

> 状态：draft | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：本文档（`spec/PRD.md`）

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. 灵枢 AI 已完成商业化底座（995 独立积分中心、985 商品目录与双轨计量计价中心、982/984 订阅权益）、异步任务底座（981 BullMQ Job Worker）以及全域合规闸门与 A2UI/HITL 契约（980）。当前 `packages/compliance` 已预留 3 个真实 LLM Port（改写、语义复核、词库进化打分），但全平台尚无统一可控的模型执行与治理底座。
  2. 大模型生态已进入多协议并行阶段（OpenAI Responses API、OpenAI Chat Completions、Anthropic Messages API、Google Gemini 等），同一国产厂商往往同时开放多种协议端点；且不同任务复杂度差异巨大（60%~75% 为轻量简单任务），若一刀切全走旗舰模型将造成严重算力浪费，若允许业务直连外部 SDK 则会导致计费穿仓、熔断缺失与凭证散落。
- **目标**：
  1. 新建平台唯一模型执行与治理底座 `packages/model-runtime`，以 **「协议驱动 × 供应商预设」正交解耦** 抹平多协议差异（支持标准 `GET /models` 模型发现与 Prompt 缓存提示透传），向上交付统一强类型的 `chat.invoke` / `chat.stream`（含可选结构化输出）与 `Jev` 轻量决策引擎（`choice / noul / score` 校准概率与兼容降级）。
  2. 确立业内主流的 **「路由策略（Routing Profile）」+「双调用模式（按策略 / 指定具体模型）」+「2 档智能分级（`fast` 极速省钱档 ↔ `pro` 旗舰强推理档）」** 架构，同时满足确定性系统能力（内置不可删策略）与未来可配置 AI 员工（自定义策略或直连模型）的统一挂载需求，并构筑 6 层纵深可靠性防线。
  3. 建立 **模型资产与 985 计价规则 1:1 契约（`modelKey === meterKey`）** 与 **原位零跳转配价体验**，复用既有平台租户 **`tn_platform`**，打通租户计费与平台内部成本核算双轨闭环。
  4. 交付彻底去研发化、业务语言优先的管理端「模型网关」（`/llm-gateway`）3 Tab 运营台 v1（运行纵览与分布图表、路由策略编排、渠道与模型二级视图+一键同步+原位配价+上下文试跑抽屉），接通并扩展 `packages/compliance` 3 个真实 LLM Port，上线全仓 L3 防直连逃逸静态门禁。
- **成功指标**：
  - 全仓除 `packages/model-runtime` 外，外部模型 SDK 直连与厂商端点硬编码数量为 `0`（由 L3 门禁强制保障）；
  - 单次租户模型调用（无论按路由策略还是指定具体模型）100% 经过 985/995 Hold → Commit/Release 闭环，计费四维 Token 严格对齐 985，零穿仓、零漏计费、零重复计费；
  - 主通道故障时，跨供应商/跨协议自动切换对上层调用方零感知，单次推理错误自动触发熔断与半开自愈；
  - `packages/compliance` 3 个 LLM Port 全部接通真实路由并完成真库集成验收。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台运营管理员 | 查看全平台模型运行大盘与用量分布 | 作为平台运营，我希望打开「模型网关」首屏就能直观看到调用总量、成功率、采购成本、各模型使用分布环形图、各策略用量排行与 24 小时趋势，并随时按追踪编号下钻查看脱敏调用详情，以便掌握算力成本构成并快速排障。 | FR-08, FR-15 |
| US-02 | 平台运营管理员 | 维护系统内置与自定义路由策略及智能分级 | 作为平台运营，我希望既能维护系统内置业务（如合规改写）的主备模型，也能新建自定义路由策略供未来 AI 员工挂载，并可选择「固定主备」或「智能分级（极速省钱档 ↔ 旗舰强推理档）」及配置熔断与通道隔离，以便在保障高可用的同时压降算力成本。 | FR-04, FR-05, FR-13 |
| US-03 | 平台运营管理员 | 接入模型渠道、一键同步厂商模型并原位配价 | 作为平台运营，我希望在「渠道与模型」中分开管理渠道与模型列表，点进渠道详情一键从厂商拉取可用模型并批量导入，随后直接在当前页滑出计价抽屉完成单价配置，以便零跳转完成模型上线闭环。 | FR-01, FR-02, FR-03, FR-12, FR-16 |
| US-04 | 平台运营管理员 | 上线前原位验证单个模型或整条路由策略 | 作为平台运营，我希望在模型行或路由策略行直接点击「试跑 / 测试策略」唤起宽抽屉验证对话、图文理解、格式化输出或智能判定效果（自动锁定当前对象、不扣商家积分），以便即配即测、零认知负担。 | FR-06, FR-07, FR-10, FR-14 |
| US-05 | 业务模块（980 合规模块、未来 AI 员工） | 发起同步/流式对话、结构化提取或 Jev 轻量决策 | 作为业务模块开发者，我希望自由选择「按路由策略调用」或「指定具体模型调用」，只传任务语义参数（提示词、温度、思考深度、复杂度提示），无需关心协议差异、计费预冻结、限流熔断与格式修复，即可获得稳定强类型结果。 | FR-06, FR-07, FR-09, FR-10 |
| US-06 | 工程架构与 CI 门禁 | 提交代码与合并前检查 | 作为架构负责人，我希望 CI 静态门禁自动拦截任何绕过 `packages/model-runtime` 直连外部模型 SDK 或硬编码模型厂商域名的代码，以便永久守住平台计费与可靠性边界。 | FR-11 |

## 3. 总体业务流程

### BF-01：渠道接入、一键同步模型、原位配价与路由上线流程

**参与者与起止**：平台运营在管理端 `/llm-gateway` 新增渠道并测试连通，在渠道详情一键拉取厂商模型批量导入，原位滑出 985 计价抽屉配置单价，最终在「路由策略」中编排主备或智能分级链并热生效。

```mermaid
flowchart LR
    A[新增渠道与凭证] --> B[测试连通性]
    B -->|失败| A
    B -->|成功| C[渠道详情：一键同步厂商模型或手动注册]
    C --> D[原位点击试跑验证效果]
    D --> E[原位滑出计价抽屉配置生效单价]
    E --> F{计价规则是否生效}
    F -->|否| G[仅允许平台内部试跑，成本标为未核算]
    F -->|是| H[允许加入生产路由策略或指定模型调用并热生效]
```

**流程说明**：模型资产注册后生成全局唯一且不可修改的自然键 `modelKey = llm.<providerCode>.<modelSlug>`（BR-01）。在模型网关点击「配置单价」直接复用 985 计价抽屉组件原位落库（不跳离页面），未配置 `ACTIVE` 计价规则前禁止加入租户生产路由或直连调用（BR-02），关联 FR-01、FR-03、FR-04、FR-16。

### BF-02：统一模型执行、智能分级、治理、计费与跨协议切换主链路

**参与者与起止**：业务调用方（`apps/api`、`packages/compliance`、未来 Agent Worker）携带 `TenantContext` 与互斥 `target`（按路由策略或指定具体模型）发起调用，经 `packages/model-runtime` 完成 6 层可靠性治理后返回结果。

```mermaid
flowchart TD
    S[业务发起 chat.invoke / chat.stream / jev.*] --> T{target 调用模式}
    T -->|按路由策略| P1[读取策略热缓存：固定主备 或 2档智能分级]
    P1 -->|智能分级| P2[复杂度判定：显式提示 fast/pro → 规则引擎 → 扩展分类器]
    P1 -->|固定主备| P3[获取候选模型有序链]
    P2 --> P3
    T -->|指定具体模型| P3
    P3 --> G1[租户三池隔离与三级限流 + 输入门禁 + 参数三层合并]
    G1 --> B1{是否为平台租户 tn_platform}
    B1 -->|是| B2[COST_ONLY 模式：跳过积分 Hold]
    B1 -->|否| B3[以当前命中模型 modelKey 调 985 estimateAndHold]
    B3 -->|余额不足| ERR1[返回 BILLING_INSUFFICIENT_CREDITS]
    B2 --> EX[协议驱动执行：含缓存提示透传与不兼容参数裁剪]
    B3 -->|Hold 成功| EX
    EX --> C1{执行结果}
    C1 -->|可重试错误/熔断| FB{存在下一可用备模型?}
    FB -->|是| SW[切换备模型：若 modelKey 变化先释放旧 Hold 再按新 modelKey 重 Hold]
    SW -->|新 Hold 余额不足| ERR1
    SW -->|新 Hold 成功| EX
    FB -->|否| REL[释放并发与 Hold + 异步写失败观测 + 返回 MODEL_* 错误]
    C1 -->|主动 Abort| AB[中止上游 + 释放并发 + 按 BR-06 结算或释放 Hold]
    C1 -->|成功| OUT[输出归一化 + JSON三级修复/Tool归一化/Jev校准 + 输出门禁]
    OUT --> CMT[按 985 计费四维 Token 执行 settleCommit 或记平台成本]
    CMT --> LOG[异步脱敏落库观测明细（失败不阻塞主链路）]
    LOG --> END[返回统一强类型结果]
```

**流程说明**：智能分级判定在 `estimateAndHold` 之前完成，确保先确定真实 `modelKey` 再按其费率精准预冻结；跨模型切换时若新模型单价更高导致余额不足，立即终止切换并返回 `BILLING_INSUFFICIENT_CREDITS`（BR-03）；全链路 `try/finally` 兜底清理并发槽位与 Hold（BR-06），关联 FR-05 ~ FR-10。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 平台运营在「渠道与模型 → 模型渠道」新增、编辑、停用渠道或点击「从厂商同步模型」 | 供应商预设（`deepseek` / `aliyun_bailian` / `volcengine_ark` / `moonshot_kimi` / `zhipu_glm` / `custom`）、渠道名称、`providerCode`、通信协议（`openai_responses` / `openai_chat` / `anthropic_messages` / `google_gemini`）、接入地址、API Key、自定义请求头、超时配置 | 加密落库凭证（接口仅返掩码）；支持「测试连通」探活并记录耗时；支持按 4 大协议标准接口（OpenAI/Anthropic `GET /models`、Gemini `GET /v1beta/models`）一键拉取厂商可用模型清单并自动提取名称、上下文窗口与能力标签供运营搜索多选导入（同渠道已存在的 `providerModelId` 标为「已导入」置灰防重，不覆盖人工维护的中文展示名与只读 `modelKey`；不支持该接口的自定义网关优雅提示手动注册）；停用或删除渠道时若旗下仍有模型被生效路由策略引用则阻止并提示先移出策略；变更写审计日志并刷新 Redis 热缓存。 | 渠道持久化落库，支持幂等批量导入厂商模型与引用保护，Redis 配置版本递增。 | BR-01, BR-08 |
| FR-02 | `packages/model-runtime` 发起上游模型请求 | 归一化请求（`messages` 含可选 `cacheable` 缓存断点提示、多模态图像引用、`tools`、`outputSchema`、`temperature`/`topP`/`reasoningEffort`、`AbortSignal`）与目标渠道协议配置 | 通过 Vercel AI SDK 封装的 4 类协议驱动翻译请求并归一化响应：① 透传 Prompt 缓存提示（Anthropic 自动映射 `cache_control`，OpenAI/DeepSeek 走前缀缓存）；② 按「策略默认 → 调用方覆写 → 底座硬顶」合并参数，静默裁剪上游协议/推理模型不支持的参数并记调试元信息；③ 统一输出 `text`、`reasoningText`、`toolCalls`、`object`/`partialObject`、`logprobs`、**985 计费四维 Token**（`inputUncachedTokens`/`inputCachedTokens`/`cacheWriteTokens`/`outputTokens`）及**独立观测字段 `reasoningTokens`**、标准 `MODEL_*` 错误码。 | 上层调用方对协议与厂商差异零感知，支持跨协议无感切换、长 Prompt 降本且计费零误差。 | FR-01, FR-06, FR-07, BR-11, BR-12 |
| FR-03 | 平台运营通过一键同步或手动方式注册、编辑或停用模型资产 | 所属渠道、厂商模型标识 `providerModelId`、`modelSlug`（自动小写清洗生成，可编辑）、中文展示名、能力标签（`chat` / `reasoning` / `vision` / `tool_use` / `structured` / `logprobs`）、上下文窗口、最大输出上限、状态 | 生成唯一自然键 `modelKey = llm.<providerCode>.<modelSlug>`（校验字符集与总长 ≤ 64，**创建后只读锁定不可修改**）；提供模型目录查询接口（含是否已在 985 存在 `ACTIVE` 计价规则的状态标记）；停用被生效路由策略引用的模型时阻止并提示先移出策略。 | 模型资产落库并同步 Redis 热缓存；支持原位配价与 `/billing` 双向联动。 | FR-01, FR-16, BR-01, BR-02 |
| FR-04 | 平台运营在「路由策略」编辑系统内置策略，或新建/编辑/删除自定义路由策略 | 策略中文名、用途说明、`profileKey`、策略类型（`system` 不可删 / `custom` 供 AI 员工挂载）、路由模式（`fixed` 固定主备 / `auto_tier` 2 档智能分级：`fast` 极速省钱档 ↔ `pro` 旗舰强推理档）、各档主备模型链、智能分级触发规则（输入长度阈值/含图片/多工具/深度思考自动走旗舰档）、单次超时与总超时、熔断阈值（连续失败数/冷却秒数）、套餐资源池隔离与单租户并发限流 | ① 校验面向租户计费的策略中，所有模型均已在 985 存在同 `modelKey` 的 `ACTIVE` 计价规则；② 执行模型能力校验：策略声明强依赖能力（如 `vision`、`tool_use`）时禁止绑定不具备该能力的模型，Jev 决策策略若全部模型均无 `logprobs` 则保存时强提示“将全部降级为普通自评（未校准）”；③ 校验通过后落库、写审计日志并主动失效 Redis 路由缓存；④ 删除/停用自定义策略须二次确认并提示已挂载引用风险；⑤ 支持一键恢复熔断主通道。 | 路由策略热生效且具备计价与能力双重护栏，同时支撑系统固定能力与未来可编排 AI 员工。 | FR-03, BR-02, BR-05, BR-13 |
| FR-05 | 业务发起模型调用进入 6 层可靠性治理拦截链 | `TenantContext`、互斥 `target`（`{ mode: 'profile', profileKey, complexityHint?: 'fast' \| 'pro' }` 或 `{ mode: 'model', modelKey, fallbackModelKeys? }`）、`idempotencyKey`、请求负载与 `AbortSignal` | 依次执行：① 从 PG+Redis 热缓存解析目标模型链（若为 `auto_tier` 策略，依次按 `complexityHint` → 毫秒级规则引擎 → 可插拔 `ComplexityRouterPort` 判定 `fast` 或 `pro` 档位；`fast` 档全熔断时允许自动升档至 `pro` 兜底，`pro` 档全熔断不静默降档）；② 执行三池隔离、租户三级限流（RPM/TPM/并发）与 Redis 分布式熔断器状态判定；③ 执行可插拔输入门禁（支持 `guardMode: 'bypass_for_compliance'` 防递归）；④ 租户流量按“输入估算 + `maxOutputTokens` 下限”保守估算并调 985 `estimateAndHold`（防超短输入 0 分报错），`tn_platform` 走 `COST_ONLY`；⑤ 上游可重试错误或熔断时自动切备用模型（无输出释放旧 Hold 显式传 `forceCancel: true`，按尝试序号与新 `modelKey` 派生子幂等键重 Hold，余额不足立即终止）；⑥ `try/finally` 保证超时/Abort/异常必释放并发槽位并按 BR-06 结算或释放 Hold；⑦ 成功后按 985 计费四维 Token 执行 `settleCommit`。 | 6 层纵深可靠性全自动闭环，零穿仓、零悬挂锁、零单点故障。 | FR-02, FR-04, BR-03, BR-04, BR-05, BR-06, BR-13 |
| FR-06 | 业务调用 `chat.invoke` 或 `chat.stream` | 统一对话/图文/思考请求，可选传入 Zod `outputSchema` 与 `tools` | ① 自由文本/多模态/推理模式：`invoke` 返回完整结果，`stream` 增量吐出 `text.delta` / `reasoning.delta` / `tool.call` / `usage` / `done`；② 结构化输出模式（传 `outputSchema`）：`invoke` 内置 **JSON 三级修复**（L1 剥离 Markdown 围栏与前后噪声 → L2 容错 JSON 修复 → L3 带 Zod 错误详情的受控二次纠错）保证返回强类型 `T`；`stream` 增量吐出 `partialObject` 并在流尾执行校验与 L1/L2 轻量修复产出最终 `T`；③ 自动执行 **Tool 参数归一化**（弱类型修正、清洗空键、严格按 Zod Schema 校验）。 | 业务侧稳定获得强类型输出、归一化思考过程与合规工具调用参数。 | FR-02, FR-05 |
| FR-07 | 业务调用 Jev 轻量决策引擎（`jev.choice` / `jev.noul` / `jev.score`） | 待决策上下文与候选集合（`choice` 选项集、`noul` 是非命题、`score` 评分维度与区间） | 优先路由支持 `logprobs` 的模型，读取候选 Token 底层对数概率执行归一化与温度校准，返回 `calibrated: true` 及精确 bps 置信度（`0..10000`）；当命中或切换到不支持 `logprobs` 的模型时，自动降级为 `chat.invoke` + `outputSchema` 结构化输出，置信度封顶（默认 `≤ 8000 bps`）并显式返回 `calibrated: false` 与降级原因。 | 低延迟、可区分可信度的决策结果，高风险自动决策可凭 `calibrated` 安全降级。 | FR-02, FR-06, BR-07 |
| FR-08 | 每次模型调用完成（成功、失败、熔断或取消） | 调用上下文、路由策略与分级命中结果（`fast`/`pro`）、实际执行通道与模型、切换轨迹、脱敏后的输入/输出正文、Tool Calls、JSON 修复记录、计费四维 Token + `reasoningTokens`、首字与总耗时、状态与错误码、`cost_cny_micros` | 落库前强制执行敏感信息脱敏器（清洗 API Key / Bearer Token / Cookie / 密码 / 签名密钥及常见手机号、身份证号等高敏 PII 为 `[REDACTED]`，图像 Base64 替换为 COS 引用/摘要）；**异步非阻塞写入 PG 观测表（落库失败仅打告警日志，绝不反向导致主推理业务失败）**；保留周期严格分离：**仅请求/响应正文大字段保留 30 天**由 981 定时任务置空清理（并预留加密存储位），**结构化调用指标、Token 构成与 `cost_cny_micros` 元数据保留 180 天**保障长期大盘与月度成本对账；列表接口严禁返回正文大字段；`pino` 日志仅记结构化元信息与 `traceId`。 | 全链路可观测排障、长期大盘可视化分析，兼顾性能、安全与弱依赖解耦。 | BR-08, NFR-03 |
| FR-09 | `packages/compliance` 执行 Tier 2 合规改写、深度语义复核或词库进化打分 | 980 定义的 `ComplianceRewritePort`、`ComplianceSemanticReviewPort`、`RewriteCandidateScorerPort` 标准入参 | 提供基于 `packages/model-runtime` 的三个真实 Adapter 实现：改写与语义复核携带业务租户上下文并标记 `guardMode: 'bypass_for_compliance'` 阻断递归；词库进化打分使用 `tn_platform` 调用 `jev.choice` / `jev.noul` / `jev.score`，并回传 `calibrated` 标记交由 980 裁决器执行降级护栏。 | 980 三个预留 LLM Port 全部接通真实模型路由并具备防递归与未校准防误替换保障。 | FR-05, FR-06, FR-07, FR-18, BR-04, BR-07 |
| FR-10 | 平台系统内部发起无商家归属的模型调用（管理端试跑、探活、跨店词库打分） | 统一使用平台租户常量 `PLATFORM_TENANT_ID = 'tn_platform'` 构造 `TenantContext` | 全链路沿用统一多租户模型（严格满足 `TenantIdSchema` 的 `tn_` 前缀约束，不新造第二套平台租户 ID；一步到位全局统一为 `PLATFORM_TENANT_ID`，移除旧名 `PLATFORM_AUDIT_TENANT_ID`）；计费层识别 `tn_platform` 走 `COST_ONLY`（跳过 995 积分扣减；若模型已在 985 配价则核算平台采购成本 `cost_cny_micros`，未配价则置 `0` 并标记未核算）并分配独立平台安全限流池。 | 底层多租户模型与常量语义 100% 统一，且不污染商家列表与商业收入报表。 | FR-05, FR-08, FR-17, BR-04 |
| FR-11 | 开发者运行 `pnpm check:constraints` 或 CI 流水线检查 | 全仓 `apps/*` 与 `packages/*` 源码及依赖声明 | 在 [check-constraints.mjs](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/scripts/check-constraints.mjs) 新增 L3 防直连逃逸规则：禁止 `packages/model-runtime` 以外的任何源码引入 `ai`、`@ai-sdk/*`、`openai`、`@anthropic-ai/sdk`、`@google/genai`、`@google/generative-ai` 等模型 SDK，或硬编码主流模型厂商 API 域名。 | 违规代码在本地与 CI 阶段直接阻断，零逃逸。 | NFR-04 |
| FR-12 | 平台运营访问 `/llm-gateway`「渠道与模型」Tab | 二级切换（模型渠道 / 全部模型）、渠道详情、一键同步厂商模型、原位配置单价 | ① 二级 Tab「模型渠道」：展示接入渠道表，点击渠道进入详情抽屉查看该渠道下所有模型，支持「从厂商同步模型」批量勾选导入；② 二级 Tab「全部模型」：首列主视觉为中文模型名+渠道名，展示能力标签、不折行计价状态（「已配价 / 待配价」），点击「配置单价」**原位右侧滑出复用的 985 计价抽屉**保存生效，点击「试跑」直接唤起 720px 试跑抽屉。 | 渠道与模型清晰分层承载大量模型，实现「接入 → 同步 → 试跑 → 原位配价」零跳转闭环。 | FR-01, FR-03, FR-16, UI-01 |
| FR-13 | 平台运营访问 `/llm-gateway`「路由策略」Tab | 系统内置策略列表 + 自定义策略列表、560px 策略编排抽屉、一键恢复主通道与「测试策略」 | 清晰区分「系统内置」（标明归属模块、触发时机与能力要求，不可删除）与「自定义策略」（运营可新建，供未来 AI 员工挂载）；编排抽屉支持选择「固定主备」或「智能分级（极速省钱档 ↔ 旗舰强推理档）」，可视化增删与上下调整主备优先级（未配价模型置灰拦截并可原位点「去配价」），配置智能分级触发规则、超时/熔断保护与套餐通道隔离；行内点击「测试策略」直接唤起 720px 试跑抽屉验证该策略。 | 运营零代码维护固定主备与智能分级降本策略。 | FR-04, UI-01 |
| FR-14 | 平台运营在模型行、渠道详情或路由策略行点击「试跑 / 测试策略」 | 上下文自动锁定目标（单模型或整条路由策略）、测试类型（对话与思考 / 图文理解 / 格式化输出 / 智能判定）、友好输入表单、折叠高级参数 | 滑出 **720px 全高宽试跑抽屉**，自动锁定当前对象并按能力/策略预选默认测试模式与业务样例；以 `tn_platform` 发起真实调用（不扣商家积分），流式展示思考过程、切换轨迹、分级命中档位（极速档/旗舰档）、格式化修复说明或智能判定概率分布条与「高置信度校准 / 普通自评（未校准）」徽标，底部等宽展示耗时、Token 构成与估算成本；支持一键「停止生成」。 | 即配即测，无需在孤立页面反复筛选对象，全中文零黑话。 | FR-06, FR-07, FR-10, UI-01 |
| FR-15 | 平台运营访问 `/llm-gateway`「运行纵览」Tab（默认首屏） | 时间范围、流量来源（全部 / 仅商家 / 仅平台内部）、路由策略、模型、状态、追踪编号筛选 | ① 顶部 4 格经营指标胶囊（总调用量、整体成功率、平均首字/总耗时、周期采购总成本）；② 中段 3 组零紫色可视化图表：**模型使用分布环形图**（切换「按调用量 / 按采购成本」）、**各路由策略用量与成本排行条形图**、**近 24 小时调用量与切换趋势图**；③ 下方调用明细轻表格（不含正文大字段），点击行打开 640px 详情抽屉，优先呈现中文路由切换步骤轨、分级命中与费用摘要、脱敏对话摘要（原始技术报文默认折叠）。 | 进门即见全盘成本与模型分布，秒级下钻排障。 | FR-08, UI-01 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-16 | 平台运营配置 `LLM_TOKEN` 计价规则（无论在模型网关原位抽屉还是 `/billing`）及重建 Seed | 979 模型目录接口返回的已注册模型资产列表 | **原行为**：运营在 `/billing` 手工输入 `meterKey`；现有 `AdminMeterFormDrawer` 新建规则硬编码 `status: 'DRAFT'` 且未暴露 `LLM_TOKEN` 缓存命中/写入进价字段（写死 `0`）；`catalog-seed-data.ts` 预置旧两段式 `llm.deepseek-chat`。<br>**本次行为**：① 删除旧两段式 Seed `llm.deepseek-chat`，按 `llm.<providerCode>.<modelSlug>` 新规则重建初始 Seed；② 将 `/billing` `AdminMeterFormDrawer` 抽离并升级为管理端共享业务组件：补齐 `LLM_TOKEN` 缓存命中进价（`inputCachedPricePerMillionMicros`）与缓存写入进价（`cacheWritePricePerMillionMicros`）表单项；在「模型网关」原位点击「配置单价」（受 `admin.pricing.manage` 权限控制）时直接滑出并锁定当前模型与 `LLM_TOKEN`，支持**保存并直接生效（`status: 'ACTIVE'`）**（若已存在 `DRAFT`/`DISABLED` 规则则直接回填编辑并一键启用）；在 `/billing` 新建 `LLM_TOKEN` 规则时提供「关联模型资产」下拉选择器（已配价置灰不可重复选，选中自动锁定 `meterKey = modelKey`）；③ 保留既有 `FLAT_UNIT`（通用按量计费）原手工填写行为不变。 | 底层 985 保持唯一计价真源，四维缓存进价完整可配，前端在模型网关原位「保存即生效」零跳转闭环，彻底清除旧命名包袱。 | FR-03, BR-01, BR-02, BR-10, UI-02 |
| FR-17 | 平台运营查看既有 `/tenants` 与 `/overview`，统一平台租户常量，及更新管理端模型网关导航与权限 | 跨租户列表/商业统计查询、全仓平台租户常量、管理端 RBAC 与导航路由 | **原行为**：[ids.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/ids.ts#L44) 导出 `PLATFORM_AUDIT_TENANT_ID`；`permissions.ts` 尚无模型网关专用权限码；[routes.tsx](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/web-admin/src/router/routes.tsx#L112-L118) `/llm-gateway` 绑定 `admin.overview.read`、描述含 `Fallback` 且未置 `implemented: true`。<br>**本次行为**：① 一步到位将 `PLATFORM_AUDIT_TENANT_ID` 全局重命名为 `PLATFORM_TENANT_ID`（不保留兼容别名），全仓引用（含 `packages/shared` 与 `apps/api/src/modules/compliance`）统一迁移；② 核验并确保 `/tenants` 与 `/overview` 所有商家数/商业收入统计均排除 `tn_platform`；③ 在 `packages/shared/src/permissions.ts` 新增 `admin.model_gateway.read` 与 `admin.model_gateway.manage` 并授权给 `platform_admin`；④ 同步更新 `/llm-gateway` 路由权限、将导航描述替换为去研发化中文文案并标记 `implemented: true`。 | 全仓平台租户常量语义唯一，商业报表口径纯净，管理端模型网关导航与读写权限精细对齐。 | FR-10, BR-04, BR-10 |
| FR-18 | `packages/compliance` 执行词库进化候选对比晋升裁决 | 980 `RewriteCandidateScorerPort.compare` 返回值 | **原行为**：[packages/compliance/src/ports/index.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/compliance/src/ports/index.ts#L50-L68) 返回值不含 `calibrated` 字段，[compliance-merchant.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/compliance/compliance-merchant.service.ts#L400-L435) 仅按 `winner` 与 `scoreDeltaBps` 决定是否自动替换租户现役词。<br>**本次行为**：扩展 `RewriteCandidateScorerPort.compare` 返回契约增加可选字段 `calibrated?: boolean`（缺省视为 `true` 兼容现有 Wilson 默认实现）；在 980 裁决逻辑中，当 `calibrated === false` 时禁止自动替换租户现役静态词（仍保留候选记录供后续累积或人工审阅），保持平台候选池既有人审机制不变。 | 980 × 979 在未校准降级场景下形成端到端安全闭环。 | FR-07, FR-09, BR-07 |

## 5. UI 视觉与交互（按需）

### UI-01：管理端「模型网关」运营台 v1（`/llm-gateway`）

**设计依据与原型**：
- 高保真静态 HTML 原型：[prototype/index.html](prototype/index.html)（复用 `mai-specs/_ui/base.css`，`file://` 可直接打开，完整还原 3 个一级 Tab、渠道与模型二级切换、渠道详情+一键同步厂商模型、原位 985 计价抽屉、固定主备与智能分级双模式策略编排抽屉、720px 上下文试跑抽屉及底部状态切换栏）；
- 宿主设计规范：[lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)（含 `data-viz.md`、`components.md`、`scenarios-domain.md`）、[docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)、[AdminAppShell.tsx](../../../apps/web-admin/src/layout/AdminAppShell.tsx)、[routes.tsx](../../../apps/web-admin/src/router/routes.tsx)；
- **核心体验红线**：全页面 100% 业务中文语言，严禁在运营视图裸露 `Fallback`、`Jev`、`VLM`、`logprobs`、`Flash`/`Pro`、`sceneKey`/`profileKey`、`providerCode`、`meterKey`、`LLM_TOKEN`、`tnt_*` 等技术术语；表格行内操作一律采用品牌蓝文字按钮（`variant="text"`）或风险描边（`variant="danger-outline"`），零灰白方框堆砌；宽表首列 `sticky: 'left'`、操作列 `sticky: 'right'`，表头与徽标 `white-space: nowrap` 防折行。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶部页头与 3 个一级 Tab | 新增 | 复用 `AdminAppShell`；主工作区精简为 **3 个一级 Tab**：**运行纵览（默认）/ 路由策略 / 渠道与模型**，右侧展示当前 Tab 唯一主操作按钮（`variant="primary"`）。 | FR-12 ~ FR-15 |
| Tab 1：运行纵览（默认首屏） | 新增 | ① 顶部 4 格经营指标胶囊（今日调用总量、整体成功率、平均首字/总耗时、今日采购总成本）；② 中段 3 组零紫色可视化图表：**模型使用分布环形图**（一键切「按调用量 / 按采购成本」）、**各路由策略用量与成本排行水平条形图**、**近 24 小时调用量与切换趋势图**；③ 下方调用明细轻表格（时间、流量来源、路由策略、状态、追踪编号筛选），点击行打开 640px 详情抽屉，展示中文路由切换步骤轨、分级命中、四维费用与脱敏对话摘要（原始技术报文默认折叠）。 | FR-15 |
| Tab 2：路由策略 | 新增 | 展示「系统内置」策略（标明归属模块与触发时机，不可删除）与「自定义」策略（供运营新建并挂载给未来 AI 员工）；每行呈现路由模式徽标（固定主备 / 智能分级）、中文主备模型链、通道隔离与运行状态，行内操作为「配置策略」「测试策略」「恢复主通道」。点击「配置策略」或「新建策略」打开 560px 编排抽屉：支持切换 **「固定主备」** 或 **「智能分级（极速省钱档 ↔ 旗舰强推理档）」**，每档独立增删与上下排序模型（未配价模型置灰拦截并附「原位配置单价」），配置分级触发规则、超时/熔断保护与套餐独立通道。 | FR-13 |
| Tab 3：渠道与模型（含二级 Tab） | 新增 | 顶部高对比二级切换：**模型渠道** / **全部模型**。<br>• **模型渠道**：渠道表格，点击渠道或「查看模型」打开 **渠道详情抽屉**（展示渠道状态、该渠道下全部模型，以及 **「从厂商同步模型」** 按钮，拉取厂商模型清单支持搜索多选批量导入）；<br>• **全部模型**：以中文模型名+渠道名为首列主视觉，支持按渠道/计价状态筛选；待配价模型行内直接点 **「配置单价」** 原位滑出 985 计价抽屉保存生效；任意模型点 **「试跑」** 唤起 720px 试跑抽屉。 | FR-12, FR-16 |
| 上下文唤起：720px 试跑抽屉 | 新增 | 取消孤立顶级试跑 Tab，改为在模型行、渠道详情或路由策略行点击「试跑 / 测试策略」时从右侧滑出 **720px 全高宽工作台抽屉**，顶部明确展示已锁定的测试对象（如「正在测试策略：合规改写」或「正在试跑模型：豆包视觉 Pro」），自动匹配默认测试类型（对话与思考 / 图文理解 / 格式化输出 / 智能判定）与业务示例输入；结果区实时展示命中模型、分级档位、自动切换轨迹、智能判定概率条与校准徽标、底部等宽耗时与成本条。 | FR-14 |

**状态与反馈**：
- **默认态**：进门即默认展示「运行纵览」指标胶囊、3 组分布/趋势图与调用明细表；
- **加载态**：表格、图表与试跑流式区域使用骨架屏或平滑流式增量呈现，禁用全屏阻塞 Loading；
- **空态**：无渠道时展示 COPY-02 并配唯一主按钮「新增渠道」；无调用记录或筛选无结果时给出清除筛选恢复入口；
- **错误与异常恢复**：渠道连通失败展示顶部告警条与 COPY-04 并附「检查凭证」快捷入口；厂商不支持 `/models` 自动同步展示 COPY-09 引导手动注册；路由主通道熔断展示告警态与「一键恢复主通道」；
- **拦截与权限态**：未配价模型尝试加入租户路由展示 COPY-05 并附原位「立即配置单价」；不具备 `admin.pricing.manage` 时原位配价按钮置灰禁用并提示联系定价管理员；仅具备 `admin.model_gateway.read` 时隐藏或禁用写操作入口；
- **中断与高风险确认**：试跑中点击「停止生成」触发 `AbortSignal` 并展示 COPY-07；停用被引用渠道/模型直接拦截提示，删除自定义路由策略弹出二次确认说明影响范围。

### UI-02：原位计价抽屉与 `/billing` 双向联动（增量变更）

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 共享组件：大模型计价规则抽屉 | 变更 | 抽离并升级 983 `/billing` `AdminMeterFormDrawer` 为共享组件：① 补齐 `LLM_TOKEN` 缓存命中单价与缓存写入单价输入框；② 在「模型网关」原位打开时自动锁定「大模型按量计费」与当前模型资产，支持**保存并直接生效（`ACTIVE`）**（已有 `DRAFT`/`DISABLED` 规则则直接回填编辑并一键启用），保存后实时更新模型列表为「已配价」；③ 在 `/billing` 新建大模型 Token 规则时提供「关联模型资产」下拉选择器（已配价模型置灰不可重复选，选中后只读锁定关联标识），`FLAT_UNIT` 通用按量模式保持原手工行为不变。 | FR-16 |

**状态与反馈**：
- 保存中按钮进入 `loading` 态防重复提交；毛利试算倒挂时保留 985 既有的红线预警提示；无 `admin.pricing.manage` 权限时无法打开或提交原位计价抽屉。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **1:1 自然键与不可变规则**：模型资产自然键 `modelKey = llm.<providerCode>.<modelSlug>`，`providerCode` 与 `modelSlug` 仅限 `[a-z0-9_-]`，自动将上游模型名转小写并清洗非法字符，总长度严格 ≤ 64 字符（对齐 985 `METER_KEY_PATTERN`）。**创建后 `modelKey` 只读锁定不可修改**；同一 `modelKey` 在 985 中至多对应 1 条计价规则。 | FR-03, FR-16 |
| BR-02 | **计价前拦截与能力匹配护栏**：① 未在 985 配置同 `modelKey` 的 `ACTIVE` 计价规则的模型，仅允许 `tn_platform` 探活与内部试跑，**严禁**加入面向租户的路由策略或由租户指定直连调用；若 985 后续停用该计价规则，运行时命中时拒绝执行并切换备用或返回 `MODEL_METER_INACTIVE`；② 路由策略保存时校验模型能力：强依赖能力（如 `vision`、`tool_use`）缺失则拦截保存，Jev 决策策略全部模型均无 `logprobs` 时强提示“将全部降级为未校准自评”；③ 停用/删除仍被生效策略引用的模型或渠道时拦截提示。 | FR-01, FR-03, FR-04, FR-05, FR-16 |
| BR-03 | **跨模型切换计费一致性、防零分预估与余额终止**：① 租户 `estimateAndHold` 保守预估 Token 必须计入 `maxOutputTokens` 下限（防止极短输入如 Jev 判定算出 `0` 积分触发 985 `422` 校验失败）；② 主模型在无有效输出时故障切换至不同 `modelKey` 的备模型，先调用 985 `releaseHold`（**显式传 `forceCancel: true`**，避免 `freeOnFailure: false` 阻塞切换），再以派生的尝试子幂等键（如 `${idempotencyKey}:a${attempt}:${modelKey}`）按新 `modelKey` 发起新 Hold 后执行；③ 若因备模型单价更高导致重新 Hold 余额不足，**立即终止切换并返回 `BILLING_INSUFFICIENT_CREDITS`**。 | FR-05 |
| BR-04 | **全局统一平台租户 `PLATFORM_TENANT_ID` 与双轨归账**：一步到位将全仓平台租户常量统一为 `PLATFORM_TENANT_ID = 'tn_platform'`（**彻底移除旧名 `PLATFORM_AUDIT_TENANT_ID`，不保留兼容别名**，严禁新造第二套平台租户 ID）。其调用强制走 `COST_ONLY`（跳过 995 积分扣减）与独立平台限流池；已配价模型按 985 进价核算 `cost_cny_micros`，**未配价模型记 `0` 并标注「未配置单价，成本暂未核算」**；`/tenants` 与 `/overview` 商业统计均排除 `tn_platform`。 | FR-10, FR-17 |
| BR-05 | **三池隔离与租户限流**：按套餐划分资源池（`standard` 服务 `TRIAL/LITE`、`priority` 服务 `PRO/ENTERPRISE`、`platform` 服务 `tn_platform`）；租户级 Redis 原子控制 RPM、TPM 与最大并发数，超限快速返回 `MODEL_RATE_LIMITED`（`retryable: true`）。 | FR-04, FR-05 |
| BR-06 | **主动取消（Abort）与异常兜底清理**：全链路 `try/finally` 保证任何超时、Abort 或异常立即中止上游 HTTP 并归还并发槽位；① 无有效输出时执行 `releaseHold`（**显式传 `forceCancel: true`**）免扣费；② 有输出且上游返回有效 usage 时按真实四维 Token `settleCommit`；③ 有输出但无 usage 时，若 985 规则 `freeOnFailure === true` 则 `releaseHold` 免扣，否则按已产出文本保守估算 Token `settleCommit`。 | FR-05, FR-06 |
| BR-07 | **Jev 校准概率与降级信任边界**：支持 `logprobs` 时返回校准后 `confidenceBps`（`0..10000`）与 `calibrated: true`；不支持时自动降级结构化输出，置信度封顶（默认 `≤ 8000 bps`）且强制标记 `calibrated: false`。高风险自动决策（如 980 词库进化自动替换租户现役静态词）仅在 `calibrated === true` 且满足领先阈值时自动生效。 | FR-07, FR-09, FR-18 |
| BR-08 | **凭证加密、脱敏、分级保留与异步弱依赖观测**：API Key 加密落库，严禁明文返回；观测正文落库前强制清洗系统密钥与常见手机号/证件号等高敏 PII 为 `[REDACTED]`，VLM 图像仅存 COS 引用/摘要；保留周期分离：**仅请求/响应正文大字段 30 天后由 981 定时任务置空清理**（并预留加密存储位），**结构化调用指标、Token 构成与 `cost_cny_micros` 元数据保留 180 天**；**观测落库异步非阻塞，失败仅打告警日志绝不影响主推理链路**；列表接口不返回正文大字段；`pino` 日志零正文零密钥。 | FR-01, FR-08 |
| BR-09 | **防递归合规门禁**：`packages/model-runtime` 仅暴露可插拔 `ModelGuardPort` 钩子，不反向强依赖 `packages/compliance`；980 三个 Adapter 调用时必须显式传 `guardMode: 'bypass_for_compliance'`。 | FR-05, FR-09 |
| BR-10 | **管理端 RBAC 权限与跨功能联动约束**：新增 `admin.model_gateway.read` 与 `admin.model_gateway.manage`，统一授权给 `platform_admin` 角色；模型网关内原位「配置单价」操作额外受 `admin.pricing.manage` 权限控制（无此权限时按钮置灰并提示，后端计价写接口保持校验 `admin.pricing.manage`）；所有写操作记录 `audit_logs`。 | FR-12 ~ FR-17 |
| BR-11 | **985 计费四维 Token 严格映射规则**：底座归一化层必须将原始用量严格拆分为 `inputUncachedTokens`、`inputCachedTokens`、`cacheWriteTokens`、`outputTokens`（总输入含缓存的协议先扣减 `inputCachedTokens` 防双算）；`reasoningTokens` 仅作独立观测子项，当上游已计入总输出时绝不二次加总。 | FR-02, FR-05 |
| BR-12 | **LLM 调用参数三层职责分工**：① 治理/安全/成本/协议护栏归 `model-runtime` 独占，调用方不可覆写；② 任务语义与采样参数（`messages`/`tools`/`outputSchema`/`temperature`/`topP`/`reasoningEffort`）归调用方主导；③ `maxOutputTokens` 与 `timeoutMs` 走「策略默认 → 调用方覆写 → 底座硬顶」三层合并（`maxOutputTokens` 取最小值，`timeoutMs` 仅允许缩短不可突破硬顶）；上游协议或推理模型不支持的采样参数由协议驱动层静默裁剪并记调试元信息，不报错中断业务。 | FR-02, FR-05 |
| BR-13 | **路由策略双模式、2 档智能分级与跨档兜底规则**：① 调用方通过互斥 `target` 自主选择「按路由策略」或「指定具体模型」，均强制过同一治理底座；② 智能分级全链路严格统一为 **2 档（`fast` 极速省钱档 / `pro` 旗舰强推理档）**——调用方 `complexityHint?: 'fast' \| 'pro'`、策略配置页与观测统计三处 100% 同名对齐；③ 判定优先级：调用方显式 `complexityHint` → 毫秒级确定性规则引擎（图片/多工具/超长输入/深度思考走 `pro`，其余走 `fast`）→ 可插拔 `ComplexityRouterPort` 扩展位；④ 分级判定在 Hold 之前执行，确保计费 100% 精准；⑤ **跨档兜底边界**：`fast` 档全部候选模型熔断或不可用时允许自动升档至 `pro` 档兜底（记录跨档切换轨迹并按 `pro` 档模型重新 Hold）；`pro` 档全部不可用时**默认严禁静默降档至 `fast`**（防止复杂任务质量崩塌，直接返回 `MODEL_CIRCUIT_OPEN` / `MODEL_PROVIDER_UNAVAILABLE`）。 | FR-04, FR-05 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **治理层与智能分级额外开销**：路由解析（命中 Redis 热缓存）、规则分级判定、限流检查与 Hold 拦截的综合额外延迟 P95 ≤ 30ms（不含上游网络与推理耗时）。 | 本地 PG + Redis 7 真库基准测试。 |
| NFR-02 | **无状态与 6 层可靠性**：进程内存零持久化状态（仅允许短 TTL 本地只读 L1 缓存并由 Redis 版本号失效，配置 5 秒内全实例热生效）；Redis 抖动可降级直查 PG；具备精准错误分类、Redis 分布式熔断自愈、双层超时与 `try/finally` 资源清理、观测弱依赖异步解耦。 | 多实例重启、故障注入与并发中断集成测试。 |
| NFR-03 | **数据安全与防泄漏**：API Key 加密存储、日志零密钥/零正文、观测正文落库前 100% 过脱敏器、所有新表零物理外键且强制中文表/列注释与租户隔离约束。 | 安全自动化用例 + `pnpm check:constraints`。 |
| NFR-04 | **全仓防逃逸与 UI 工程门禁**：`pnpm check:constraints`（含新增 L3 防直连模型逃逸规则 + U1–U5）100% 通过；管理端新增页面与组件经 `web-design-guidelines` 离线逐行审计，P0/P1 可访问性缺陷清零。 | CI 自动化门禁 + 离线逐行审计报告。 |

## 7. 范围与边界（Scope）

- **包含**：
  - `packages/model-runtime` 全新包：4 大协议驱动（含 `GET /models` 标准模型发现与 `cacheable` 缓存提示透传）、6 类供应商预设、6 层可靠性治理内核（路由策略系统/自定义、双调用模式、2 档智能分级+`ComplexityRouterPort`、三池限流、分布式熔断与跨协议切换、985 计费 Hold/Commit、参数三层合并、主动 Abort、防递归门禁、异步脱敏观测）、`chat.invoke`/`chat.stream`（含 JSON 三级修复与 Tool 参数归一化）及 `Jev` 轻量决策引擎（FR-01 ~ FR-08）；
  - 复用 `tn_platform` 平台租户 `COST_ONLY` 归账、清理旧两段式 Seed 并按新规则重建 Seed、新增管理端模型网关权限与统计口径核验（FR-10, FR-16, FR-17）；
  - 接通并扩展 `packages/compliance` 3 个真实 LLM Port（含 `calibrated` 降级护栏，FR-09, FR-18）；
  - 全仓 L3 防直连逃逸静态门禁（FR-11）；
  - 管理端「模型网关」（`/llm-gateway`）3 Tab 业务化运营台 v1（运行纵览与分布图表、路由策略固定主备/智能分级编排、渠道与模型二级视图+一键同步+原位配价+720px 上下文试跑抽屉）及 `/billing` 共享计价抽屉联动（FR-12 ~ FR-16）。
- **不包含**：
  - Embedding / Reranker / OCR / Moderation 四类模型引擎与知识库 `kb.ingest` 资源池（归 **978**）；
  - 异步长耗时文生图 / 视频混剪 / ASR / TTS 与 BullMQ 轮询转存、COS 媒资转存及实时语音预留（归 **977**）；
  - `apps/agent-worker` DSH 运行时挂载、Agent 模板库绑定 UI、商家端对话画布与 A2UI 渲染（归后续 Agent 需求）；
  - 基于训练小模型/Embedding 的付费智能路由器实现（979 预留 `ComplexityRouterPort`，v1 先交付零成本毫秒级规则引擎）；
  - 商家自带 API Key（BYOK）、模型微调及观测正文信封加密存储（仅预留字段位）。
- **依赖**：
  - 已完成的 995 独立积分中心、985 商品目录与计量中心、981 BullMQ 异步任务底座、980 合规闸门、998/986 管理端壳层与 `@lingshu/ui` v4 组件库。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [prototype/index.html](prototype/index.html) | 管理端「模型网关」3 Tab 运营台、大盘图表、智能分级策略编排、渠道一键同步、原位配价与 720px 上下文试跑抽屉评审 | 已随本版修订重做（待人工终审） |
| RES-02 | UI 设计规范 | [lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md) | 零紫色、数据可视化 6 色板、`@lingshu/ui` 原语、表格文字操作按钮与文案去研发化约束 | 已核验 |
| RES-03 | 静态原型样式基线 | [mai-specs/_ui/base.css](../../_ui/base.css) | 静态原型公共样式基线 | 已核验 |
| RES-04 | 980 合规 LLM Port 契约 | [packages/compliance/src/ports/index.ts](../../../packages/compliance/src/ports/index.ts) | FR-09 / FR-18 接通与扩展 3 个真实 LLM Port 的精确接口签名 | 已核验 |
| RES-05 | 985 计量门面与四维 Token 契约 | [metering.service.ts](../../../apps/api/src/modules/catalog-pricing/metering.service.ts)、[catalog-pricing.ts](../../../packages/shared/src/catalog-pricing.ts) | FR-02、FR-03、FR-05、FR-16 的 1:1 契约与四维 Token 精确映射 | 已核验 |

### 最终文案（按需）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 管理端侧栏与页头标题 | 模型网关 | 固定，与现有导航定义保持一致 |
| COPY-02 | 模型渠道空态 | 尚未接入模型渠道，新增后即可同步模型并开启路由。 | 配单一主按钮「新增渠道」 |
| COPY-03 | 渠道连通测试成功 Toast | 渠道「{providerName}」连通正常（耗时 {latencyMs} ms） | `{latencyMs}` 等宽整数 |
| COPY-04 | 渠道连通测试失败提示 | 连通测试失败：{reason}，请核对接入地址、通信协议或密钥后重试。 | `{reason}` 为归一化中文错误原因 |
| COPY-05 | 未配价模型尝试加入租户路由拦截提示 | 模型「{modelDisplayName}」尚未配置生效单价，暂不可加入租户生产路由。 | 附「立即配置单价」原位打开计价抽屉 |
| COPY-06 | 智能判定置信度徽标 | 高置信度校准 / 普通自评（未校准） | 分别对应 `calibrated: true` 与 `false` |
| COPY-07 | 试跑主动中断提示 | 已停止本次生成 | 点击「停止生成」触发 `AbortSignal` 后反馈 |
| COPY-08 | 未配价模型平台试跑成本标注 | 未配置单价，成本暂未核算 | 仅在 `tn_platform` 试跑未配价模型时展示 |
| COPY-09 | 厂商不支持自动同步模型列表降级提示 | 该渠道暂不支持自动拉取模型列表，请点击「手动注册模型」添加。 | 适用于未开放 `/models` 的私有网关或接入点 |

### 业务枚举、新增错误码与预置数据（按需）

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `ModelWireProtocol` | `openai_responses` / `openai_chat` / `anthropic_messages` / `google_gemini` | OpenAI Responses / OpenAI Chat / Anthropic 协议 / Google Gemini | 必填，按预设自动推荐，可覆盖 |
| `ModelProviderPreset` | `deepseek` / `aliyun_bailian` / `volcengine_ark` / `moonshot_kimi` / `zhipu_glm` / `custom` | DeepSeek / 阿里云百炼 / 火山方舟 / 月之暗面 Kimi / 智谱 GLM / 自定义渠道 | 新增渠道必选 |
| `ModelCapability` | `chat` / `reasoning` / `vision` / `tool_use` / `structured` / `logprobs` | 对话 / 深度思考 / 图文理解 / 工具调用 / 格式化输出 / 高置信度校准 | 数组，至少包含 1 项 |
| `RoutingProfileType` | `system` / `custom` | 系统内置 / 自定义 | 系统内置不可删除；自定义供 AI 员工挂载 |
| `RoutingMode` | `fixed` / `auto_tier` | 固定主备 / 智能分级 | 默认 `fixed` |
| `ModelComplexityTier` | `fast` / `pro` | 极速省钱档 / 旗舰强推理档 | 全链路（调用方 `complexityHint`、策略、观测）严格统一 2 档 |
| `ModelResourcePool` | `standard` / `priority` / `platform` | 标准通道（体验/轻量版）/ 高优通道（专业/企业版）/ 平台内部通道 | 按租户档位自动路由 |
| `CircuitBreakerState` | `closed` / `open` / `half_open` | 运行正常 / 已熔断暂停 / 自动探测恢复中 | 默认 `closed`，可人工一键恢复 |
| 新增 `MODEL_*` 错误码 | `MODEL_PROFILE_NOT_FOUND` (404, false)<br>`MODEL_NOT_FOUND` (404, false)<br>`MODEL_PROVIDER_UNAVAILABLE` (503, true)<br>`MODEL_RATE_LIMITED` (429, true)<br>`MODEL_CIRCUIT_OPEN` (503, true)<br>`MODEL_METER_INACTIVE` (422, false)<br>`MODEL_STRUCTURED_OUTPUT_FAILED` (502, false)<br>`MODEL_ABORTED` (499, false) | 路由策略不存在 / 模型不存在 / 上游通道不可用 / 租户模型调用超限 / 通道已熔断 / 模型单价规则未生效 / 格式化输出修复失败 / 调用已主动中止 | 统一注册至 `packages/shared/src/errors.ts` |
| 统一平台租户常量 | `PLATFORM_TENANT_ID = 'tn_platform'` | 平台内部调用与平台审计唯一常量 | 全局替换既有 `PLATFORM_AUDIT_TENANT_ID`（不保留兼容别名），商业列表与报表过滤 |
| 系统内置路由策略 | `compliance.rewrite` / `compliance.semantic_review` / `compliance.candidate_scorer` / `chat.general` | 合规改写 / 合规语义复核 / 词库进化打分 / 通用对话与视觉 | 幂等 Seed 初始化，带归属模块与触发时机说明，不可删除 |
| 重建 985 初始 LLM Seed | `llm.deepseek.deepseek-chat` 等（替换旧 `llm.deepseek-chat`） | DeepSeek Chat 等 | 删除旧两段式 Seed，按 `llm.<providerCode>.<modelSlug>` 重建 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：多协议归一化、缓存透传、985 四维 Token 映射与跨协议无感切换

**关联**：FR-01, FR-02, FR-04, FR-05, BR-03, BR-11, BR-12

- **Given**：管理端已配置不同协议的渠道与模型（含至少一个配置了 `freeOnFailure: false` 的主模型），且均已在 985 配置 `ACTIVE` 计价规则并绑定至同一路由策略。
- **When**：① 正常调用含 `cacheable` 标记与推理输出的请求；② 调用方传入上游不支持的采样参数或超限 `maxOutputTokens`；③ 主模型返回 `429` 或超时触发熔断；④ 备模型单价更高且租户余额不足。
- **Then**：① Anthropic 正确透传缓存断点，传给 985 的四维 Token 严格对齐 `inputUncachedTokens / inputCachedTokens / cacheWriteTokens / outputTokens` 无双算；② 不兼容参数被静默裁剪，`maxOutputTokens` 被底座硬顶截断；③ 主模型无输出失败时通过 `forceCancel: true` 成功释放旧 Hold（不受 `freeOnFailure: false` 阻断），并以派生子幂等键按备模型重 Hold 跨协议完成推理；④ 备模型重 Hold 余额不足立即终止并返回 `BILLING_INSUFFICIENT_CREDITS`。
- **验证方式**：PG + Redis 真库集成测试 + Mock 上游协议适配器验证。

### AC-02：双调用模式（按路由策略 / 指定具体模型）与 2 档智能分级（`fast` / `pro`）

**关联**：FR-04, FR-05, BR-13

- **Given**：已配置「通用对话与视觉」策略为 `auto_tier` 智能分级模式（`fast` 极速档绑 `DeepSeek Chat`，`pro` 旗舰档绑 `通义千问 Max`），且两模型均已配价。
- **When**：① 调用方按策略调用，分别传 `complexityHint: 'fast'`、`complexityHint: 'pro'`、以及不传提示但携带图片/超长文本/短文本；② 模拟 `fast` 档全部候选模型熔断，以及 `pro` 档全部候选模型熔断；③ 调用方改为 `target: { mode: 'model', modelKey: 'llm.aliyun_bailian.qwen-max' }` 直连调用。
- **Then**：① 显式提示优先命中对应档位；无提示时图片/超长文本命中 `pro`、短文本命中 `fast`，且均在 Hold 之前确定真实 `modelKey` 精准计费；② `fast` 档全熔断时自动升档至 `pro` 档兜底并记录跨档切换轨迹，`pro` 档全熔断时不静默降档并直接返回 `MODEL_CIRCUIT_OPEN` / `MODEL_PROVIDER_UNAVAILABLE`；③ 指定具体模型同样经过限流、门禁、985 Hold/Commit 与观测闭环，未配价模型直连被拦截返回 `MODEL_METER_INACTIVE`。
- **验证方式**：纯函数分级单测 + PG/Redis 集成测试。

### AC-03：`chat.invoke` / `chat.stream` 结构化输出、JSON 三级修复与 Tool 参数归一化

**关联**：FR-06

- **Given**：业务方传入 Zod `outputSchema` 或 `tools` 定义。
- **When**：① `chat.invoke` 上游返回含 Markdown 围栏/尾逗号/缺字段的非法 JSON；② `chat.stream` 分片输出结构化 JSON；③ Tool 参数含字符串数字或多余空键。
- **Then**：① `invoke` 依次触发 L1/L2/L3 修复并返回强类型 `T`，观测记录修复层级；② `stream` 持续吐出 `partialObject` 并在流尾产出校验通过的 `object: T`；③ Tool 参数自动归一化并通过 Schema 校验。
- **验证方式**：纯函数单测 + 集成测试。

### AC-04：Jev 轻量决策引擎校准概率与无 `logprobs` 降级

**关联**：FR-07, BR-07

- **Given**：分别配置支持 `logprobs` 的模型 A 与不支持 `logprobs` 的模型 B。
- **When**：分别对模型 A 和模型 B 发起 `jev.choice`、`jev.noul`、`jev.score` 调用。
- **Then**：模型 A 基于底层 `logprobs` 返回校准概率与 `calibrated: true`；模型 B 自动降级结构化输出，置信度 `≤ 8000 bps` 且显式返回 `calibrated: false`。
- **验证方式**：单测 + 集成测试。

### AC-05：一键同步厂商模型、1:1 原位配价闭环、Seed 重建与未配价拦截

**关联**：FR-01, FR-03, FR-04, FR-12, FR-16, BR-01, BR-02

- **Given**：旧两段式 Seed `llm.deepseek-chat` 已清除并按新三段式重建；渠道已完成连通测试。
- **When**：① 在渠道详情点击「从厂商同步模型」拉取并导入新模型，随后再次点击同步验证幂等去重；② 尝试将未配价模型或缺失 `vision` 能力的模型加入对应路由策略，以及尝试停用仍被生效策略引用的渠道；③ 在模型目录原位点击「配置单价」滑出共享 985 计价抽屉（填写含缓存命中/写入进价在内的四维单价）并点击「保存并立即生效」；④ 在 `/billing` 新建 `LLM_TOKEN` 与 `FLAT_UNIT` 规则。
- **Then**：① 4 大协议正确拉取模型列表并批量导入，二次同步时已存在模型标为「已导入」置灰不重复导入且不覆盖人工维护名（不支持网关展示 COPY-09 降级提示）；② 未配价模型与强依赖能力不匹配模型均被拦截，被引用渠道停用被拦截；③ 原位配价直接以 `ACTIVE` 状态落库，模型列表即时变绿标「已配价」且 `modelKey` 只读锁定（无 `admin.pricing.manage` 权限时入口置灰）；④ `/billing` 中 `LLM_TOKEN` 走模型下拉锁定且支持四维进价配置，`FLAT_UNIT` 保持原手工行为。
- **验证方式**：API 集成测试 + 管理端浏览器端到端走查。

### AC-06：复用 `tn_platform`、`COST_ONLY`、6 层可靠性与主动 Abort 释放

**关联**：FR-05, FR-08, FR-10, FR-17, BR-04, BR-05, BR-06, NFR-02

- **Given**：系统复用 `tn_platform` 与普通付费租户；模拟观测表写入异常、租户超限与流式 Abort。
- **When**：① `tn_platform` 分别试跑已配价与未配价模型；② 租户并发超限或余额不足；③ 流式推理中途触发 `AbortSignal`（三分支）；④ 观测表写入报错。
- **Then**：① 全仓统一使用 `PLATFORM_TENANT_ID`（已清除 `PLATFORM_AUDIT_TENANT_ID`），`tn_platform` 跳过扣分，已配价记真实成本、未配价记 `0` 并标注未核算，`/tenants` 与 `/overview` 不计入 `tn_platform`；② 极短输入预估计入 `maxOutputTokens` 下限不报 0 分错误，超限返回 `MODEL_RATE_LIMITED`，余额不足返回 `BILLING_INSUFFICIENT_CREDITS`；③ Abort 立刻中止上游、释放并发槽位并严格按 BR-06 结算或释放 Hold（无输出传 `forceCancel: true`）；④ 观测写入异常仅打告警日志，主推理正常返回，且 30 天清理任务仅清空正文大字段、保留 180 天结构化指标与成本元数据。
- **验证方式**：PG + Redis 故障注入与并发中断集成测试。

### AC-07：`packages/compliance` 三个真实 LLM Port 闭环与未校准防误替换验证

**关联**：FR-09, FR-18, BR-07, BR-09

- **Given**：980 合规服务注入基于 979 `model-runtime` 的三个真实 Adapter。
- **When**：触发 Tier 2 合规改写、深度语义复核与词库进化候选对比打分（分别模拟 `calibrated: true` 与 `calibrated: false`）。
- **Then**：改写与语义复核携带 `guardMode: 'bypass_for_compliance'` 无递归执行且经 980 二次 DFA 复检；词库打分使用 `tn_platform` 调用 Jev，当 `calibrated: false` 时 980 拒绝自动替换租户现役静态词。
- **验证方式**：980 × 979 跨模块集成测试。

### AC-08：脱敏观测、全仓 L3 门禁与 3 Tab 管理端可访问性审计

**关联**：FR-08, FR-11, FR-12 ~ FR-16, UI-01, UI-02, BR-08, NFR-03, NFR-04

- **Given**：请求含模拟密钥、手机号 PII 与 Base64 图像；测试分支尝试在 `apps/api` 直连外部模型 SDK。
- **When**：执行调用、运行 `pnpm check:constraints`，并在 `apps/web-admin` 走查 `/llm-gateway` 3 Tab 与 `/billing`。
- **Then**：观测表脱敏保存正文且列表不返回正文大字段，`pino` 零泄漏；L3 门禁准确阻断逃逸代码；管理端界面 100% 遵循 `@lingshu/ui` v4 零紫色规范与全中文业务文案，通过 `web-design-guidelines` 离线逐行审计且 P0/P1 缺陷为 `0`。
- **验证方式**：安全测试 + `pnpm check:constraints` + 浏览器全流程走查 + 离线逐行审计。

## 待确认事项

无（全部架构、路由策略抽象、双调用模式、2 档智能分级、参数三层分工、6 层可靠性防线与 3 Tab 业务化交互方案均已确认）。

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-06 | 初稿创建：对齐多协议归一化、1:1 `modelKey === meterKey`、固定平台租户、Jev `calibrated` 降级与脱敏明文观测等边界决策 | 全文 |
| 2026-12-07（v2） | 依据首次 PRD 审查结论修订：复用 `tn_platform`、对齐 985 四维 Token、扩展 980 `calibrated` 契约、重建 Seed、补全错误码与大盘图表原型 | 全文、BRIEF.md、prototype/index.html |
| 2026-12-07（v3） | 依据架构深审与业内 LLM Runtime 最佳实践升级：①「场景」升级为「路由策略（系统内置 + 自定义供 AI 员工挂载）」；② 支持「按策略 / 指定具体模型」双调用模式；③ 新增全链路对齐的「2 档智能分级（`fast`/`pro`）」；④ 明确参数三层职责分工、Prompt 缓存透传与 6 层可靠性防线；⑤ 精简管理端为 3 Tab，拆渠道/模型二级视图并新增渠道详情一键同步厂商模型、原位 985 计价抽屉与 720px 上下文试跑抽屉，全界面彻底去研发化 | 全文、BRIEF.md、prototype/index.html |
| 2026-12-07（v4） | 依据对照真实代码的二次 PRD 深度复审修订：① 升级共享 `AdminMeterFormDrawer` 支持原位直接生效（`ACTIVE`）与缓存命中/写入进价字段，并补齐 `admin.pricing.manage` 权限联动；② 明确跨模型切换/零输出 Abort 传 `forceCancel: true`、子幂等键派生与 `maxOutputTokens` 预估下限防 0 分报错；③ 明确 `auto_tier` 跨档兜底（`fast` 熔断可升档 `pro`，`pro` 不静默降档）、策略能力校验、渠道停用保护与厂商同步幂等去重；④ 分离观测正文 30 天清理与元数据 180 天保留口径；⑤ 全仓一步到位将 `PLATFORM_AUDIT_TENANT_ID` 统一为 `PLATFORM_TENANT_ID`（不留兼容别名），并补齐 `/llm-gateway` 导航文案去研发化与 UI 状态反馈小节 | FR-01, FR-04, FR-05, FR-08, FR-10, FR-16, FR-17, UI-01, UI-02, BR-02 ~ BR-04, BR-06, BR-08, BR-10, BR-13, AC-01, AC-02, AC-05, AC-06 |
