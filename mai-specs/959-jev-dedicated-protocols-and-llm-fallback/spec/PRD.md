# PRD：JEV 轻量裁决模型标准协议与 LLM 兜底引擎

> 状态：草稿（待评审） | 负责人：汪小帅 | Profile：`standard` | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[BRIEF.md](../BRIEF.md)（含 2026-12-13 已确认的 4 项产品决策）

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：当前 `packages/model-runtime` 中的轻量裁决引擎 JEV（`jev.choice` / `jev.noul` / `jev.score`）仅复用通用大语言模型（LLM）的 `logprobs` 或结构化 JSON 自评实现，存在三大生产痛点：
  1. **时延与成本偏高**：意图分流、合规候选词裁决、线索质量评分等高频判定场景若全量走通用 LLM，单次响应普遍 300–1200 ms 且按对话词元计费，难以支撑高并发低成本经营闭环。
  2. **缺乏专用小模型协议与模型类型**：业界已普及面向 Cross-Encoder / NLI / Reward / Zero-Shot Classifier 的标准 HTTP 协议（vLLM / SGLang `/v1/score` 与 Jina `/v1/classify`），但系统内尚未提供独立的 `jev` 模型主类型与对应协议驱动。
  3. **管理端配置与验证断层**：现有路由策略（如 `compliance.candidate_scorer`）硬绑定 `chat + logprobs` 能力，无法实现「专用小模型主用 + LLM 兜底」同链编排；管理端在线试跑仅支持 `noul` 二元判断，缺乏 `choice` / `score` 试跑与实际命中裁决层级的透明观测。
- **目标**：
  1. 建立独立模型主类型 `jev`（轻量裁决）与两大标准 HTTP 协议驱动（vLLM/SGLang Score、Jina Classify），让高频裁决优先由毫秒级、低成本、概率精确校准的专用小模型承接。
  2. 沿用系统成熟的「专用能力标签 + LLM 可选挂载」同链主备范式，实现「专用轻量模型 → LLM `logprobs` 校准 → LLM 结构化降级」三层无缝自动兜底与熔断切换。
  3. 完善管理端模型网关全链路配置（渠道接入、模型资产、路由策略混排、三原语在线试跑与故障切换观测），降低平台运营接入与验证门槛。
- **成功指标**：
  - 接入专用 JEV 小模型后，单次裁决端到端 P95 时延相比通用 LLM 降低 ≥ 70%（目标内网环境 ≤ 80 ms）。
  - 主用专用模型故障、超时或熔断时，100% 自动沿路由链切换至兜底 LLM，业务零报错中断；全链路可观测命中层级与故障切换轨。
  - 管理端运营可在 3 分钟内完成「自定义渠道接入 → 注册裁决模型 → 编排双层策略 → 三原语试跑验收」闭环。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台运营 / AI 架构师 | 私有化部署了 vLLM/SGLang 裁决小模型或开通了 Jina Classify 服务 | 作为平台运营，我希望在模型网关接入 `vLLM / SGLang Score` 或 `Jina Classify` 协议并注册「轻量裁决」类型模型，以便将低成本专用小模型纳入平台统一管理与计价。 | FR-01, FR-02, FR-05, FR-07 |
| US-02 | 平台运营 / AI 架构师 | 配置合规词库进化或通用意图裁决策略 | 作为平台运营，我希望在同一条路由策略的主备链中将专用裁决小模型设为首节点、将支持裁决的通用大模型设为兜底节点，以便平时享受毫秒级低成本、专用节点异常时自动无缝切大模型。 | FR-04, FR-06, FR-07, FR-09 |
| US-03 | 平台运营 / AI 架构师 | 策略上线前验证裁决准确度与兜底生效情况 | 作为平台运营，我希望在管理端试跑抽屉直接测试「是非判定 / 多选分类 / 连续打分」三种原语，并直观看到概率分布条与实际命中的裁决层级，以便确认配置无误且无隐性降级。 | FR-03, FR-08, FR-10, FR-11 |
| US-04 | 平台内部业务模块（合规词库进化、Agent 路由等） | 业务运行中需要高频分类、是非判断或质量打分 | 作为业务模块调用方，我希望继续通过统一的 `runtime.jev.{choice,noul,score}` 接口按路由策略调用，无需关心底层命中的是专用小模型还是兜底 LLM，并获得一致的万分比概率分布与校准标记。 | FR-02, FR-03, FR-04, FR-05, FR-06 |

## 3. 总体业务流程

### BF-01：双层轻量裁决执行与自动兜底流程

**参与者与起止**：由平台业务模块或管理端试跑接口发起 `jev.choice` / `jev.noul` / `jev.score` 调用开始，经路由解析、逾额预校验、主备双层裁决执行与计费结算后，返回统一裁决结果与观测元数据结束。

```mermaid
flowchart LR
    A[发起 JEV 调用\nchoice / noul / score] --> B[解析目标与候选链\n校验契约与熔断态]
    B --> C[逾额预校验最前置\n通过后锁定预冻结]
    C --> D{当前候选节点类型}
    D -->|jev 专用小模型| E[调用标准协议驱动\nvLLM Score / Jina Classify]
    E --> F{专用调用成功?}
    F -->|是| G[归一化与温度校准\ndedicated_model]
    F -->|否 / 超时 / 熔断| H{候选链还有下一节点?}
    H -->|是| D
    H -->|否| I[释放预冻结\n返回通道不可用]
    D -->|llm 兜底大模型| J{支持 logprobs?}
    J -->|是| K[首词元 logprobs 校准\nllm_logprobs]
    K --> L{返回有效 logprobs?}
    L -->|是| M[输出校准结果]
    L -->|否| N[结构化 JSON 自评\n置信度封顶 <= 8000 bps]
    J -->|否| N
    N --> O[标记未校准\nllm_structured_fallback]
    G --> P[结算计费并记录观测日志\n含裁决层级与故障切换轨]
    M --> P
    O --> P
```

**流程说明**：
1. **契约与候选链解析**：按 `ModelTarget`（路由策略或直连模型）解析有序候选链，自动跳过处于熔断保护期或未完成计价的节点（FR-04、BR-04）。
2. **逾额预校验最前置**：在发起任何外部 HTTP 请求前完成租户积分/配额只读预检，未通过直接拦截；通过后仅对选定节点落地预冻结（BR-06）。
3. **双层自动切换**：若候选为 `jev` 专用模型，调用 `jev_vllm_score` 或 `jev_jina_classify` 驱动并将输出映射为统一万分比分布（FR-02、FR-03）；若发生网络错误、超时、429/5xx 或响应非法，记入故障切换轨并自动切换至链内下一节点（可为备用专用模型或兜底 LLM）。
4. **LLM 两级兜底**：命中 `llm` 节点时，优先尝试首词元 `logprobs` 概率校准（`llm_logprobs`，`calibrated: true`）；不支持或未返回有效 `logprobs` 时降级为结构化 JSON 自评（`llm_structured_fallback`，`calibrated: false`，置信度封顶 `≤ 8000 bps`）（BR-02）。
5. **观测与结算**：无论命中哪一层，统一返回标准结果结构，落盘调用日志（含 `jevCalibrated`、裁决引擎层级、故障切换轨与实际用量成本）（FR-05、FR-10）。

### BF-02：管理端全链路配置与试跑验收流程

**参与者与起止**：平台运营在 `apps/web-admin`「模型网关」页开始，完成渠道接入、模型注册、策略编排与三原语试跑验证后结束。

```mermaid
flowchart LR
    A[接入渠道\n自定义接入或厂商能力域覆写] --> B[注册轻量裁决模型\n选择协议与规格参数]
    B --> C[配置兜底大模型\n在 LLM 高级能力勾选轻量裁决]
    C --> D[编排路由策略主备链\n专用模型置顶 + 大模型置底]
    D --> E[打开在线试跑抽屉\n切换是非 / 多选 / 打分原语]
    E --> F[核验概率分布与裁决层级\n查看故障切换观测详情]
```

**流程说明**：运营无需新建独立一级厂商预设，可直接通过「自定义接入」或现有厂商的「能力域覆写」接入 vLLM/SGLang 或 Jina 端点（FR-02、FR-07），再通过同链编排与三原语试跑完成上线前验证（FR-07、FR-08）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 平台注册或管理轻量裁决模型资产 | `modelType = 'jev'`、协议、厂商模型标识、规格参数（`maxInputTokens`、`maxLabelsPerCall`、`calibrationTemperatureBps`、`scoreNormalization`） | 在共享契约 SSOT 中新增独立模型主类型 `jev`（键前缀 `jev`，展示名「轻量裁决」）与能力标签 `jev`；注册专属 `JevModelConfigSchema` 并在 `MODEL_TYPE_MANIFEST` 登记声明式表单字段、默认能力 `['jev']` 及计费模式推荐；`buildModelKey` 与 `inferModelTypeFromMeterKey` 支持 `jev.<provider>.<slug>` 确定性映射。 | 系统支持独立创建、编辑、校验与计价 `jev` 模型资产，创建后类型与 `modelKey` 只读锁定。 | BR-01, BR-03 |
| FR-02 | 运行时向专用轻量裁决模型发起 HTTP 调用 | 解密后的渠道配置（`protocol`、`baseUrl`、`apiKey`、`customHeaders`）、`providerModelId`、由上层 JEV 原语自动装配的待裁决文本与候选标签/标尺 | 新增零第三方依赖的双协议底层 HTTP 驱动（对上层业务与调用方透明隐藏底层报文字段）：<br>1. **`jev_vllm_score`（vLLM / SGLang Score）**：向 `{baseUrl}/score`（自动规范路径）发送由单 `prompt` 与各选项/标尺自动配对生成的 `text_1` / `text_2` 请求，解析 `data[].score` 与 `usage.prompt_tokens`，支持内网部署免填 API Key（`allowEmptyApiKey: true`），执行 `/models` 自动发现时强制按协议归属锁定主类型为 `jev`；<br>2. **`jev_jina_classify`（Jina Classify）**：向 `{baseUrl}/classify` 发送由单 `prompt` 与各选项/标尺自动生成的 `model`、`input` 与 `labels` 请求，优先解析 `data[0].predictions[]`（`label` / `score`）完整分布；若兼容网关仅返回 Top-1（`data[0].prediction` + `data[0].score`），则按胜出项分值与其余项均分构造总和严格为 `10000` 的万分比分布，并解析 `usage.total_tokens`。 | 专用协议驱动正确返回标准化候选分值数组与输入词元用量；HTTP 429/5xx 标记为可重试错误触发故障切换，4xx 鉴权/参数错误归类为明确异常。 | BR-03, BR-04, NFR-03 |
| FR-03 | 调用 `jev.choice`、`jev.noul` 或 `jev.score` 命中专用小模型 | 严格遵循 JEV 决策模型定义：三原语均只接收单个待裁决状态文本 `prompt`（及可选 `systemPrompt`），`choice` 传入无序候选选项、`score` 使用默认或可选自定义有序标尺 `criteria`、`noul` 无需额外选项 | 在协议适配层内部将单 `prompt` 与原语定义确定性映射至底层专用协议并完成概率校准（业务调用方无需感知底层协议差异）：<br>1. **`choice`（无序离散多选一，2~26 项）**：将 `prompt` 与各候选类别（`label` + `description`）送入专用协议，按 `scoreNormalization` 与 `calibrationTemperatureBps` 执行归一化/Softmax，输出 `probabilities`（整数万分比总和严格等于 `10000`）、`winnerKey`、`confidenceBps` 与 `calibrated: true`；<br>2. **`noul`（二元布尔概率判定）**：自动构造正反二元命题（是/通过 vs 否/不通过）复用 `choice` 校准路径，输出 `passed`、`confidenceBps` 与 `calibrated: true`；<br>3. **`score`（有序多档量表评分）**：基于有序评分标尺（默认 5 档 `S1`~`S5`，支持可选自定义 2~26 档有序 `criteria` 列表），将 `prompt` 与各有序档位送入专用协议获得校准概率分布，统一以各档位概率加权期望计算连续万分比得分 `scoreBps`（`0..10000`）与 `confidenceBps`（`calibrated: true`），与兜底 LLM 路径完全同构；保留既有可选 `minScore`/`maxScore` 入参兼容性且不改变 `scoreBps` 万分比契约。 | 三大原语在专用小模型与兜底 LLM 模式下均以单 `prompt` 调用并输出完全同构的返回契约，调用方零感知切换。 | BR-02, BR-05 |
| FR-04 | 按路由策略或带备选列表直连方式调用 JEV 原语 | `ModelTarget`（策略键或主/备模型键列表）与有序候选链 | 沿同一候选链执行「专用小模型主用 → LLM 兜底」双层调度：<br>1. 候选节点为 `jev` 类型时，走专用协议驱动，成功返回裁决引擎层级 `dedicated_model`；<br>2. 候选节点为 `llm` 类型时，先尝试 `logprobs` 单字符校准（成功返回 `llm_logprobs`，`calibrated: true`），不支持或缺失时降级结构化自评（返回 `llm_structured_fallback`，`calibrated: false`，置信度封顶 `≤ 8000 bps`）；<br>3. 任一节点超时、网络异常、上游 429/5xx 或响应格式不可解析时，自动记录故障原因至 `fallbackTraceJson`，更新熔断计数并顺延尝试下一候选节点。 | 高可用双层裁决链路生效；结果元数据与调用日志均准确标明 `engineTier`（三态枚举）与完整故障切换轨。 | BR-02, BR-04, NFR-01 |
| FR-05 | 对 `jev` 模型配置计价及执行裁决调用 | 模型计价规则（`FLAT_UNIT` 或 `LLM_TOKEN`）与调用实际用量 | 适配专用裁决模型计费模式：<br>1. `jev` 模型在计价配置与运行时支持 `FLAT_UNIT`（按「次」计费，推荐默认）与 `LLM_TOKEN`（按输入词元计费，无输出词元、无 Prompt 缓存）；<br>2. 当同链主节点（如按次计费的专用小模型）失败切换至兜底 LLM（按词元计费）时，按实际成功节点的计费模式与用量结算（平台试跑仍为 `COST_ONLY` 免扣商家积分）；<br>3. 逾额预校验在所有上游调用前最前置执行。 | 计费准确无浮点误差，跨计费模式主备切换不产生漏扣、错扣或残留预冻结。 | BR-06 |
| FR-06 | 系统初始化或升级路由策略种子数据 | 系统内置策略清单与存量数据库记录 | 新增系统内置路由策略 `jev.default`（展示名「通用轻量裁决」，`requiredCapabilities: ['jev']`，`routingMode: 'fixed'`，禁止删除）；将既有系统策略 `compliance.candidate_scorer`（合规改写候选裁决）的 `requiredCapabilities` 升级为 `['jev']`；提供幂等数据兼容迁移：若存量环境中 `compliance.candidate_scorer` 已绑定 LLM 模型，自动为这些已绑定 LLM 补齐 `jev` 能力标签，确保升级后零破坏。 | 系统内置策略扩充至 14 条，合规裁决与通用裁决均支持专用小模型与 LLM 兜底混排。 | BR-01, BR-07 |
| FR-07 | 运营在管理端配置渠道、模型资产与裁决策略 | 表单输入（渠道、协议、模型规格、策略主备链） | 管理端全链路配置支持：<br>1. **渠道接入**：自定义渠道协议下拉及统一厂商「能力域覆写」支持选择 `vLLM / SGLang Score` 与 `Jina Classify`（前者允许不填 API Key）；<br>2. **模型资产抽屉（UI-01）**：主类型支持「轻量裁决」，按 Manifest 自动渲染规格参数表单（最大输入上下文、最大候选数、校准温度、归一化方式）；<br>3. **路由策略编排抽屉（UI-02）**：主能力类型支持「轻量裁决」，候选选择器自动筛选具备 `jev` 能力的专用模型与兜底大模型，节点卡片清晰区分「主用 · 专用模型」与「兜底 · 大模型」角色标识。 | 运营可通过可视化界面完成轻量裁决全链路配置，无需手改配置或数据库。 | UI-01, UI-02, BR-03 |
| FR-08 | 运营在管理端点击轻量裁决模型或策略的「试跑」 | 原语选择（`noul` / `choice` / `score`）、待裁决文本、可选自定义候选选项 | 新增独立 `JevPlayground` 试跑视图（UI-03）及后端 `/model-gateway/playground/jev` 接口增强：<br>1. 顶部提供「是非判定 / 多选分类 / 连续打分」三原语切换及各原语专属快捷样例；<br>2. 「多选分类」支持行内增删 2~26 个候选选项（键、标签、说明）；<br>3. 结果卡展示结论/综合得分、置信度进度条、各选项百分比分布条、耗时与估算成本，以及明确的裁决引擎层级徽章（`专用模型校准` / `大模型概率校准` / `大模型结构化降级`）和自动故障切换提示条。 | 运营可一站式验证三种裁决原语效果、校准状态与双层兜底切换行为。 | UI-03, FR-03, FR-04 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-09 | 运营新增或编辑 `llm` 类型模型资产 | 模型能力多选框 | 原行为：`llm` 高级能力仅包含 `structured`、`logprobs`、`ocr`、`moderation`。<br>本次行为：在 `MODEL_TYPE_MANIFEST.llm.allowedCapabilities` 及模型表单高级能力区新增 `jev`（展示名「轻量裁决」，说明「作为轻量裁决路由的兜底大模型」）。**禁止 `thinkingMode === 'always_on'`（始终开启深度思考）的模型勾选 `jev` 能力**；对 `toggleable` 思考模型在 JEV 兜底执行时强制关闭深度思考。 | 运营可显式控制哪些非始终思考通用大模型允许承担轻量裁决兜底职责，杜绝推理模型破坏单词元校准或引发超时。 | FR-01, FR-07, BR-03, UI-01 |
| FR-10 | 运营查看模型网关「调用观测」详情抽屉 | 调用记录 ID | 原行为：详情抽屉仅展示 `jevCalibrated`（`概率已校准` / `降级自评（未校准）`）与通用路由尝试轨。<br>本次行为：在调用详情抽屉（UI-04）顶部标签区新增「裁决引擎层级」中文徽章（`专用模型校准` / `大模型概率校准` / `大模型结构化降级`），并在路由尝试轨中展示专用模型失败自动切换至兜底大模型的协议名与切换原因。 | 运营排障时可直接区分本次裁决由专用小模型还是兜底大模型完成，精准评估小模型命中率与兜底占比。 | FR-04, UI-04 |
| FR-11 | 运营从不同类型模型/策略打开在线试跑抽屉 | `modelType`（`jev` / `llm` / 其他） | 原行为：仅 `llm` 类型展示「对话 / 判定」双模式，且「判定」仅调用 `noul`。<br>本次行为：`jev` 类型模型及 `jev` 主能力策略打开试跑抽屉时，直接进入 `JevPlayground` 三原语试跑视图（不展示无关对话模式）；`llm` 类型保留「对话 / 判定」切换，切换到「判定」时同样复用升级后的 `JevPlayground` 三原语视图。 | 试跑抽屉严格按能力收敛，同时 `llm` 侧的判定试跑体验一并升级至三原语。 | FR-08, UI-03 |

## 5. UI 视觉与交互

- **设计依据与原型**：
  - 静态高保真原型：[spec/prototype/index.html](prototype/index.html)（已覆盖 UI-01 ~ UI-04 四个核心抽屉及 5 种试跑态切换，底部 `.proto-bar` 为演示控制条）。
  - 权威设计真源与规范：[docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)、[.agents/skills/lingshu-ui-ux/SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)、[mai-specs/_ui/PROTOTYPE_BASELINE.md](../../_ui/PROTOTYPE_BASELINE.md)。
  - **严格约束**：零紫色、零 Emoji；业务源码全部复用 `@lingshu/ui` 组件（严禁原生 `<button>` / `<input>` / `<select>` / `<option>` / `<textarea>`）；列表与详情主行展示可读名称，内部 ID 仅作为次行等宽小字辅助；表格行内操作统一使用 `variant="text"`；编码与评审须叠加 `web-design-guidelines` 离线逐行审计。

### UI-01：轻量裁决模型资产配置抽屉（`ModelAssetFormDrawer`）

**设计依据与原型**：见 [prototype/index.html](prototype/index.html) 底部切换「UI-01 裁决模型配置」（宽 `640px` 右侧 `Drawer`）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 所属渠道与模型主类型 | 变更 | 选择已配置 `jev_vllm_score` 或 `jev_jina_classify` 协议的渠道时，主类型自动联动锁定/推荐为「轻量裁决（前缀 `jev`）」；编辑态主类型与 `modelKey` 只读。 | FR-01, FR-07 |
| 轻量裁决规格参数区 | 新增 | 基于 `MODEL_TYPE_MANIFEST.jev.fields` 动态渲染：基础区展示「最大输入上下文（Token）」「单次最大候选选项数」；高级区（或同组）展示「概率校准温度（万分比）」「分值输出归一化方式」。数字输入框等宽对齐。 | FR-01, FR-07 |
| LLM 高级能力多选区 | 变更 | 编辑 `llm` 模型时，在高级能力折叠区新增「轻量裁决」复选项，附简短说明「作为轻量裁决路由的兜底大模型」。 | FR-09 |
| 底部操作栏 | 保留 | 次按钮「取消」（`secondary`）+ 唯一主按钮「保存模型资产」（`primary`）。 | FR-07 |

**状态与反馈**：校验失败（如上下文超出范围、未填厂商模型标识）在对应字段下方以危险色提示具体修复方式；保存成功弹出顶部轻提示 `toast`「模型资产已保存」并刷新列表。

### UI-02：双层裁决路由策略编排抽屉（`RoutingProfileFormDrawer`）

**设计依据与原型**：见 [prototype/index.html](prototype/index.html) 底部切换「UI-02 双层路由编排」（宽 `720px` 右侧 `Drawer`）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 主能力类型选择 | 变更 | 新建策略时主类型下拉新增「轻量裁决」，选中后 `requiredCapabilities` 默认锁定 `['jev']` 且仅使用 `fixed` 固定主备链（无对话多模态与深度思考区块）。 | FR-06, FR-07 |
| 双层编排提示条 | 新增 | 链路区顶部展示轻量信息提示（`InlineCallout tone="info"`），引导将专用小模型置顶作为主用、支持置信度校准的兜底大模型排在普通大模型之前。 | FR-07, BR-04 |
| 主备链节点卡片与角色标签 | 变更 | 每个节点卡片主行展示模型可读名称 + 角色胶囊（`jev` 类型标 `主用 · 专用模型` 绿/蓝态，`llm` 类型标 `兜底 · 大模型` 浅蓝态，若该 LLM 具备 `logprobs` 附注「支持置信度校准」），次行等宽小字展示 `modelKey` 与协议名；支持上移/下移/移除。 | FR-04, FR-07 |
| 候选模型选择器 | 变更 | 仅列出处于 `ACTIVE` 且包含 `jev` 能力的模型，下拉项前缀区分 `[专用模型]` 与 `[大模型兜底]`，未完成计价的模型沿用现有原位配价提示。 | FR-07 |

**状态与反馈**：当策略为 `ACTIVE` 且主备链为空（非系统冷启动）时，保存前通过 `InlineCallout` 阻止提交并提示至少编排 1 个可用裁决模型；提供「保存策略」（`primary`）与「保存并试跑」（`secondary`）。

### UI-03：轻量裁决三原语在线试跑抽屉（`JevPlayground`）

**设计依据与原型**：见 [prototype/index.html](prototype/index.html) 底部切换「UI-03 三原语试跑」（宽 `720px` 右侧 `Drawer`）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 原语分段切换器 | 新增 | 使用 `SegmentedControl`（品牌蓝高对比选中态）切换「是非判定 / 多选分类 / 连续打分」三态；切换时自动更新对应快捷样例与表单区，保留历史输入清空按钮。 | FR-08, FR-11 |
| 输入与快捷样例区 | 新增 | 多行文本框输入待裁决命题/内容，下方展示 2 个对应原语的快捷样例胶囊，一键填入。 | FR-08 |
| 多选分类选项编辑器 | 新增 | 仅在「多选分类」态展示：支持 2~26 项候选行（选项键、展示标签、补充说明），支持行内「新增选项」与「删」操作；少于 2 项时禁用删除。 | FR-08 |
| 执行摘要条与兜底提示 | 新增 | 复用 `PlaygroundExecutionSummaryBar` 展示命中模型可读名、协议、等宽耗时（ms）与估算成本；若本次发生了专用模型向大模型的故障切换或结构化降级，在结果卡上方以 `InlineCallout tone="warning"` 说明切换/降级原因。 | FR-04, FR-08 |
| 裁决结果卡片 | 新增 | 展示主结论/综合分值、等宽置信度百分比、**裁决引擎层级徽章**（`专用模型校准` 绿色 / `大模型概率校准` 蓝色 / `大模型结构化降级` 橙色）、进度条、中文依据说明以及各候选选项概率分布条。 | FR-03, FR-08 |

**状态与反馈**：
- **默认空态**：展示引导文案「选择上方原语与业务样例后点击『执行裁决试跑』，查看概率分布与实际命中的裁决引擎层级」。
- **加载态**：按钮禁用保持宽度防抖动，结果区展示骨架占位，带 `aria-live="polite"`。
- **成功三态**：分别呈现「专用模型校准」「大模型概率校准」「大模型结构化降级」视觉区分，无紫粉系色彩。
- **失败态**：展示具体失败原因（如全链超时/熔断）并提供「重试试跑」恢复动作。

### UI-04：调用链路观测详情抽屉（`InvocationDetailDrawer`）

**设计依据与原型**：见 [prototype/index.html](prototype/index.html) 底部切换「UI-04 故障切换观测」（宽 `640px` 右侧 `Drawer`）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 顶部状态与层级标签区 | 变更 | 当调用属于 `jev.*` 能力族且存在裁决引擎层级时，在「概率已校准 / 降级自评（未校准）」旁新增裁决引擎层级 `Tag`（`专用模型校准` / `大模型概率校准` / `大模型结构化降级`）。 | FR-10 |
| 路由尝试与故障切换轨 | 变更 | 复用 `StepRail`，各节点展示模型可读名称、通信协议中文名、耗时（ms）及失败切换原因（如超时/HTTP 503/熔断跳过）。 | FR-04, FR-10 |

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **模型类型与键前缀 1:1 锁定**：`modelType = 'jev'` 唯一对应键前缀 `jev`，格式严格匹配 `^jev\.[a-z0-9][a-z0-9_-]*\.[a-z0-9][a-z0-9_-]*$` 且总长 ≤ 64 字符（对齐计价 `meter_key` 规范）；创建后只读不可修改。 | FR-01, FR-06 |
| BR-02 | **三层裁决校准与置信度封顶不变量**：<br>1. `dedicated_model`（专用小模型校准）与 `llm_logprobs`（大模型首词元概率校准）均标记 `calibrated: true`，`confidenceBps` 范围 `0..10000`；<br>2. `llm_structured_fallback`（大模型结构化自评降级）强制标记 `calibrated: false`，且 `confidenceBps` 硬封顶 `≤ 8000`；<br>3. 所有 `choice` 场景返回的 `probabilities` 各项均为非负整数且总和严格等于 `10000`（余数校准至最大项或末项，杜绝浮点精度误差）。 | FR-03, FR-04 |
| BR-03 | **协议与模型类型严格 1:1、自动发现锁定与思考模型拦截**：<br>1. `jev_vllm_score` 与 `jev_jina_classify` 在 `MODEL_PROTOCOL_MANIFEST` 中归属 `serviceType: 'jev'` 且 `allowedModelTypes: ['jev']`，禁止挂载非 `jev` 模型；`jev_vllm_score` 设 `allowEmptyApiKey: true`（支持内网免密），`jev_jina_classify` 设 `allowEmptyApiKey: false`；<br>2. `jev_vllm_score` 渠道执行 `/models` 自动发现时，强制按协议归属 `serviceType = 'jev'` 锁定主类型，不走 `bge-`/`rerank` 名称关键词启发式覆盖；<br>3. 禁止 `thinkingMode === 'always_on'` 的大模型勾选 `jev` 能力或挂入 `jev` 路由策略（控制面与 `evaluateRoutingProfileContract` 双重拦截）；`toggleable` 思考模型在 JEV 兜底执行时强制关闭深度思考。 | FR-01, FR-02, FR-07, FR-09 |
| BR-04 | **双层故障切换、节点内降级边界与熔断隔离规则**：<br>1. 沿路由策略 `fixedChainJson` 顺序执行；当专用小模型返回网络超时、HTTP 429/5xx、空响应或结构非法时，视为可故障切换错误，记入 `fallbackTraceJson` 并触发该模型键的 Redis 熔断计数，自动顺延至下一候选（含兜底 LLM）；<br>2. 命中兜底 LLM 节点后，从 `llm_logprobs` 降级至 `llm_structured_fallback` 属于**节点内降级**，视为该候选执行成功并结束调度（不继续穿透后续节点）；<br>3. 调用方入参非法（如选项数 `< 2` 或 `> 26`）时直接返回 422 校验错误，不触发故障切换。 | FR-02, FR-04 |
| BR-05 | **专用模型候选数量前置校验与归一化规则**：<br>1. 调用方选项/标尺数量超出全局范围（`< 2` 或 `> 26`）时直接返回 422；<br>2. 在合法范围（`2..26`）内但超过当前专用小模型节点的 `maxLabelsPerCall`（默认 26，最大 64）时，**不计入该节点熔断失败**，在尝试轨记录跳过原因并顺延尝试链内下一候选（如兜底 LLM），仅当全链无节点可承接时返回 422；<br>3. `scoreNormalization = 'auto'` 时，若上游返回分值全部位于 `[0, 1]` 区间则视为概率直接用于校准，否则视为原始 Logits 先经 Sigmoid 映射再校准。 | FR-02, FR-03 |
| BR-06 | **逾额预校验最前置与精确整数计费**：任何租户侧 JEV 调用必须先执行余额/配额只读预检，不足立即拦截；通过后落地预冻结 `Hold`，成功按实际命中模型的计费模式（`FLAT_UNIT` 按次或 `LLM_TOKEN` 按词元）整数结算，全链失败按策略释放 `Hold`。平台管理端试跑强制走 `PLATFORM_TENANT_ID` + `COST_ONLY`，免扣商家积分。 | FR-05 |
| BR-07 | **系统内置策略不可删与存量兼容迁移**：`jev.default` 与 `compliance.candidate_scorer` 均为 `profileType = 'system'`，运营台禁止删除；升级迁移脚本必须具备幂等性，对已绑定到 `compliance.candidate_scorer` 的存量 `llm` 模型自动追加 `jev` 能力标签，不中断线上合规词库进化任务。 | FR-06 |
| BR-08 | **管理端操作权限控制**：渠道、模型、路由策略配置与在线试跑统一受现有模型网关管理权限（`platform.model_gateway.manage`）控制，调用观测受只读/管理权限控制，不新增额外权限码。 | FR-07, FR-08, FR-10 |
| BR-09 | **输入合规门禁与防递归契约（`guardMode`）**：JEV 执行管线必须保留 `guardMode: 'enforce' | 'bypass_for_compliance'` 契约行为——普通租户业务调用默认走 `enforce` 触发输入合规检查，平台合规模块调用 `compliance.candidate_scorer` 强制透传 `bypass_for_compliance` 阻断递归死循环。 | FR-04, FR-06 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **低时延协议开销**：协议适配层（请求组装 + 响应解析 + Softmax/Sigmoid 校准）本地 CPU 处理耗时 P99 ≤ 5 ms；支持透传 `AbortSignal` 严格遵守单次尝试超时与整链总超时预算。 | 单测与基准测试（26 个候选选项、8K 文本长度）。 |
| NFR-02 | **服务无状态与真实中间件**：严禁在进程内存保存熔断、限流或配置持久化状态，统一经既有 PostgreSQL + Redis 基础设施治理；全部集成测试须在真实 PG + Redis 环境下执行通过并彻底清理测试数据。 | 真机 PG + Redis 集成测试全绿且零残留。 |
| NFR-03 | **SSRF 与脱敏安全**：自定义渠道的 `baseUrl` 复用现有 SSRF 安全校验策略（受控允许显式配置的内网私有化地址白名单）；所有调用日志与错误消息严禁打印 API Key 原文或未经脱敏的敏感原文。 | 安全单测与日志脱敏检查。 |
| NFR-04 | **零新增第三方依赖**：`jev_vllm_score` 与 `jev_jina_classify` 协议驱动基于 Node 24 原生 `fetch` 实现，不新增第三方 npm 依赖。 | `package.json` 变更审查。 |
| NFR-05 | **UI 规范与可访问性门禁**：`pnpm check:constraints`（U1–U5）全绿，零紫色、零原生表单控件；并执行 `web-design-guidelines`（`.agents/skills/web-design-guidelines/references/command.md`）离线逐行审计，P0/P1 缺陷清零。 | CI 静态约束检查 + 离线逐行审计报告。 |

## 7. 范围与边界（Scope）

- **包含**：
  - `packages/shared`：新增 `jev` 模型主类型、键前缀、能力标签、`jev_vllm_score` / `jev_jina_classify` 协议清单、`JevModelConfigSchema`、裁决引擎层级枚举与中文展示名、`jev.default` 系统策略键（FR-01, FR-02, FR-06, FR-09）。
  - `packages/db`：扩展系统策略种子数据（新增 `jev.default`、升级 `compliance.candidate_scorer`）、补充调用日志裁决引擎层级观测字段及存量数据兼容迁移 SQL（FR-06, FR-10）。
  - `packages/model-runtime`：新增双协议 HTTP 驱动、重构 `jev` 能力实现三原语专用映射与双层自动兜底、接入 `FLAT_UNIT` / `LLM_TOKEN` 双模式计费与观测追踪（FR-02, FR-03, FR-04, FR-05）。
  - `apps/api`：模型网关控制面校验与 `/model-gateway/playground/jev` 三原语试跑接口增强（返回引擎层级与完整概率分布）（FR-07, FR-08, FR-10）。
  - `apps/web-admin`：渠道覆写、模型资产表单、路由策略双层混排、三原语在线试跑抽屉（`JevPlayground`）与调用观测详情抽屉增强（FR-07 ~ FR-11）。
- **不包含**：
  - 不新增 `jina` 或 `vllm` 一级厂商预设（已确认复用「自定义接入」与厂商能力域覆写）。
  - 不包含专用小模型的 GPU 部署、镜像打包、模型微调（Fine-tuning）或离线评测集批量跑分平台。
  - 不修改现有业务模块（如 `apps/api/src/modules/compliance`）对 `runtime.jev.*` 的调用签名（保持完全向后兼容）。
  - 不涉及商家端（`apps/web-merchant`）或桌面端（`apps/desktop-agent`）界面改动。
- **依赖**：
  - 依赖既有模型网关统一厂商架构、策略契约校验引擎（`packages/shared/src/model-policy-contract.ts`）与 Redis 熔断/限流组件。
  - 依赖既有 `packages/ui` 组件库（`Drawer`、`SegmentedControl`、`SelectInput`、`FormField`、`InlineCallout`、`StepRail`、`Tag`、`Progress` 等）。

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [spec/prototype/index.html](prototype/index.html) | UI-01 ~ UI-04 视觉与交互评审基准 | 已生成（未接真实接口） |
| RES-02 | 设计规范与真源 | [docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) | 零紫色、色阶、组件视觉红线 | 已核验 |
| RES-03 | 原型基线样式 | [mai-specs/_ui/base.css](../../_ui/base.css) | 静态原型样式复用 | 已核验 |
| RES-04 | 最终文案表 | 本文「最终文案」小节 | 管理端全链路文案真源（FR-07 ~ FR-11） | 待评审确认 |
| RES-05 | 业务枚举与预置数据 | 本文「业务枚举与预置数据」小节 | `packages/shared` 与 `packages/db` SSOT 定义（FR-01, FR-02, FR-06） | 待评审确认 |

### 最终文案

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 模型类型名称 / 标签 | 轻量裁决 | 固定文案，对应 `modelType = 'jev'` 及 `capability = 'jev'` |
| COPY-02 | 协议下拉项（vLLM/SGLang） | vLLM / SGLang Score | ≤ 20 字符单行短名，描述置于悬浮提示 |
| COPY-03 | 协议下拉项（Jina） | Jina Classify | 单行短名，描述置于悬浮提示 |
| COPY-04 | LLM 高级能力勾选说明 | 作为轻量裁决路由的兜底大模型 | 仅在 `llm` 模型表单高级能力区显示 |
| COPY-05 | 路由策略编排提示条 | 当前契约：主能力「轻量裁决」。建议将专用轻量小模型置顶作为主用，将支持置信度校准的兜底大模型排在普通大模型之前。 | 仅在 `jev` 策略编排抽屉展示 |
| COPY-06 | 路由链节点角色胶囊（专用 / 兜底） | `主用 · 专用模型` / `兜底 · 大模型` | 专用 `jev` 模型用绿色胶囊，兜底 `llm` 模型用浅蓝胶囊 |
| COPY-07 | 试跑三原语分段选项 | `是非判定` / `多选分类` / `连续打分` | 分别对应 `noul` / `choice` / `score` |
| COPY-08 | 裁决引擎层级徽章（三态） | `专用模型校准` / `大模型概率校准` / `大模型结构化降级` | 对应 `dedicated_model`（绿） / `llm_logprobs`（蓝） / `llm_structured_fallback`（橙） |
| COPY-09 | 试跑自动切换至大模型提示条 | 主用专用模型调用异常，已沿路由链自动切换至兜底大模型（{modeLabel}）完成裁决。 | `{modeLabel}` 为「概率校准」或「结构化降级」 |
| COPY-10 | 试跑结构化降级提示条 | 兜底大模型未返回有效概率校准信息，已降级为结构化自评并封顶置信度 ≤ 80%。 | 命中 `llm_structured_fallback` 时展示（去研发化，不裸露英文术语） |
| COPY-11 | 试跑全链路失败错误提示 | 全部候选裁决通道当前不可用（{reason}），请检查渠道状态后重试。 | `{reason}` 为脱敏后的末次错误摘要，右侧配「重试试跑」按钮 |
| COPY-12 | 试跑主按钮 / 清空按钮 | `执行裁决试跑` / `清空结果` | 主按钮 `variant="primary"`，加载态禁用防抖动 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `ModelType` | `jev` | 轻量裁决（键前缀 `jev`） | 新增于 `MODEL_TYPES`；默认能力 `['jev']`，推荐计费 `FLAT_UNIT`（次），同时允许 `LLM_TOKEN`（仅输入词元） |
| `ModelCapability` | `jev` | 轻量裁决 | 新增于 `MODEL_CAPABILITIES`；`jev` 模型必带，`llm` 模型可在高级能力中选配 |
| `ModelWireProtocol` | `jev_vllm_score` | vLLM / SGLang Score | `serviceType: 'jev'`，`allowedModelTypes: ['jev']`，`allowEmptyApiKey: true`，`supportsDiscovery: true`，`baseUrlPlaceholder: 'http://127.0.0.1:8000/v1…'` |
| `ModelWireProtocol` | `jev_jina_classify` | Jina Classify | `serviceType: 'jev'`，`allowedModelTypes: ['jev']`，`allowEmptyApiKey: false`，`supportsDiscovery: false`，`baseUrlPlaceholder: 'https://api.jina.ai/v1…'` |
| `JevEngineTier` | `dedicated_model` | 专用模型校准 | 命中 `jev` 专用小模型并校准成功（`calibrated: true`） |
| `JevEngineTier` | `llm_logprobs` | 大模型概率校准 | 命中 `llm` 兜底模型且 `logprobs` 校准成功（`calibrated: true`） |
| `JevEngineTier` | `llm_structured_fallback` | 大模型结构化降级 | 命中 `llm` 兜底模型但无有效 `logprobs`，降级 JSON 自评（`calibrated: false`，置信度 `≤ 8000`） |
| `JevScoreNormalization` | `auto` / `sigmoid` / `probability` | 自动识别 / 原始 Logits 经 Sigmoid / 上游已归一化概率 | 模型规格字段 `scoreNormalization`，默认 `auto` |
| `SYSTEM_ROUTING_PROFILE_KEYS` | `jev.default` | 通用轻量裁决 | 新增系统策略：`ownerModule: 'general'`，`requiredCapabilities: ['jev']`，`routingMode: 'fixed'`，空链待绑定初始化，`attemptTimeoutMs: 10000`，`totalTimeoutMs: 25000` |
| `SYSTEM_ROUTING_PROFILE_KEYS` | `compliance.candidate_scorer` | 合规改写候选裁决 | 既有系统策略变更：`requiredCapabilities` 由 `['chat', 'logprobs']` 升级为 `['jev']`，其余超时与 `platform` 池配置保持不变 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：独立模型类型 `jev` 与共享契约 SSOT 校验

**关联**：FR-01, BR-01, BR-03

- **Given**：在共享契约与模型网关控制面注册一个新的轻量裁决模型，渠道协议为 `jev_vllm_score` 或 `jev_jina_classify`。
- **When**：提交合法的 `jev` 模型规格参数（如 `maxInputTokens: 8192`、`maxLabelsPerCall: 26`、`calibrationTemperatureBps: 10000`、`scoreNormalization: 'auto'`）。
- **Then**：系统生成前缀为 `jev.<providerCode>.<modelSlug>` 的只读 `modelKey`，默认能力为 `['jev']`；若尝试在 `jev_vllm_score` 渠道下注册 `llm` 类型模型或非法规格参数，接口返回 422 校验错误。
- **验证方式**：`packages/shared` 单元测试 + `apps/api` 真机 PG+Redis 集成测试。

### AC-02：vLLM / SGLang `/v1/score` 协议驱动与三原语精确校准

**关联**：FR-02, FR-03, BR-02, BR-05, NFR-04

- **Given**：配置一个使用 `jev_vllm_score` 协议（允许空 API Key）的轻量裁决模型，上游 Mock 服务按标准 `/v1/score` 格式返回候选对原始分值（涵盖 `[0, 1]` 概率与未归一化 Logits 两种样例）。
- **When**：以单 `prompt` 分别发起 `jev.choice`（3 选项）、`jev.noul`（二元判断）和 `jev.score`（默认 5 档有序标尺及自定义 4 档有序 `criteria`）调用。
- **Then**：适配层自动将单 `prompt` 与各选项/标尺装配为符合 `/v1/score` 规范的请求；响应正确归一化，`choice` 返回的 `probabilities` 各项为非负整数且总和严格等于 `10000`，`calibrated === true`，`engineTier === 'dedicated_model'`；`score` 基于有序标尺概率加权期望返回 `0..10000` 区间内的有效 `scoreBps`。
- **验证方式**：`packages/model-runtime` 单元测试（含本地 HTTP Mock 上游）。

### AC-03：Jina `/v1/classify` 协议驱动与三原语映射

**关联**：FR-02, FR-03, BR-02, BR-05

- **Given**：配置一个使用 `jev_jina_classify` 协议（携带 Bearer Token）的轻量裁决模型，上游 Mock 服务按标准 `/v1/classify` 格式返回 `data[0].predictions`（`label` / `score`）及 `usage.total_tokens`。
- **When**：分别发起 `jev.choice`、`jev.noul` 和 `jev.score` 调用。
- **Then**：请求正确组装 `model`、`input`、`labels` 并解析预测分值，输出一致的万分比概率分布（总和 `10000`）、`calibrated === true`、`engineTier === 'dedicated_model'` 及准确输入词元用量。
- **验证方式**：`packages/model-runtime` 单元测试（含本地 HTTP Mock 上游）。

### AC-04：双层裁决同链自动兜底（专用小模型 → LLM logprobs → LLM 结构化降级）

**关联**：FR-04, BR-02, BR-03, BR-04, BR-05

- **Given**：路由策略 `jev.default` 主备链依次配置 `[jev.vllm.bge, llm.deepseek.chat]`（其中 `llm.deepseek.chat` 已勾选 `jev` 能力）。
- **When**：场景 A：主用 `jev.vllm.bge` 返回 HTTP 503 或超时，兜底 `llm.deepseek.chat` 返回有效 `topLogprobs`；场景 B：主用 `jev.vllm.bge` 触发熔断，兜底 LLM 不支持 `logprobs` 仅返回 JSON 文本；场景 C：主用 `jev.vllm.bge` 配置 `maxLabelsPerCall = 4` 且入参传入 6 个选项；场景 D：尝试为 `thinkingMode === 'always_on'` 的模型勾选 `jev` 能力或挂入 `jev.default`。
- **Then**：场景 A 自动无缝切换至兜底 LLM，返回 `calibrated === true`、`engineTier === 'llm_logprobs'`，且 `fallbackTraceJson` 包含第 1 次失败原因与第 2 次成功记录；场景 B 在节点内降级为结构化自评并返回成功（不继续穿透后续节点），`calibrated === false`、`engineTier === 'llm_structured_fallback'` 且 `confidenceBps <= 8000`；场景 C 不计入小模型熔断失败，跳过小模型顺延由兜底 LLM 承接成功；场景 D 被控制面与策略契约校验明确拒绝（422）。
- **验证方式**：`packages/shared` + `packages/model-runtime` + `apps/api` 真机 PG+Redis 集成测试。

### AC-05：逾额预校验最前置与跨计费模式准确结算

**关联**：FR-05, BR-06

- **Given**：专用小模型配置为 `FLAT_UNIT`（按次计费），兜底 LLM 配置为 `LLM_TOKEN`（按词元计费）。
- **When**：场景 A：租户积分余额不足时发起 `jev.choice`；场景 B：余额充足且专用小模型失败切换至兜底 LLM 成功；场景 C：全链失败。
- **Then**：场景 A 在发起任何上游 HTTP 请求前即返回余额不足错误（0 次外部调用）；场景 B 按实际成功节点结算并记录 `costCnyMicros`；场景 C 按策略释放预冻结 `Hold`，无残留冻结单。
- **验证方式**：`apps/api` 真机 PG+Redis 集成测试（测试结束彻底清理临时数据）。

### AC-06：系统策略 `jev.default` 与 `compliance.candidate_scorer` 平滑兼容迁移

**关联**：FR-06, BR-07, BR-09

- **Given**：数据库中已存在旧版 `compliance.candidate_scorer` 策略且其主链已绑定某个 `llm` 模型（原能力仅含 `chat`、`logprobs`，不含 `jev`）。
- **When**：执行本次数据库迁移与系统策略种子同步脚本（并重复执行一次验证幂等性），并分别以合规模块（`guardMode: 'bypass_for_compliance'`）和普通租户（默认 `guardMode: 'enforce'`）发起 JEV 调用。
- **Then**：新增系统策略 `jev.default`（空链待绑定，不可删除）；`compliance.candidate_scorer` 的 `requiredCapabilities` 更新为 `['jev']`；原已绑定的 `llm` 模型自动补齐 `jev` 能力标签，策略契约校验保持通过且合规词库进化调用零中断；合规调用透传 `bypass_for_compliance` 不触发输入门禁递归，普通租户调用正常执行输入合规门禁。
- **验证方式**：真机 PG 迁移脚本幂等验证 + 集成测试。

### AC-07：管理端全链路配置与三原语在线试跑

**关联**：FR-07, FR-08, FR-09, FR-10, FR-11, UI-01 ~ UI-04

- **Given**：具备 `platform.model_gateway.manage` 权限的管理员登录 `apps/web-admin` 进入「模型网关」。
- **When**：依次完成：① 在模型资产抽屉新建 `jev` 模型并为 `llm` 模型勾选 `jev` 兜底能力；② 在路由策略抽屉为 `jev.default` 编排「专用模型 → 兜底大模型」双层主备链；③ 打开在线试跑抽屉分别运行「是非判定」「多选分类」「连续打分」；④ 打开调用观测详情抽屉查看记录。
- **Then**：表单校验与保存正常；策略节点清晰区分「主用 · 专用模型」与「兜底 · 大模型」；试跑抽屉正确呈现三原语结果、概率分布条、裁决引擎层级徽章与自动切换/降级提示；观测详情抽屉正确展示故障切换轨与裁决引擎层级标签；全部列表/详情主行均显示人类可读名称而非裸 ID。
- **验证方式**：`apps/web-admin` 组件测试 + 人工按界面步骤联调验收。

### AC-08：UI 规范红线与 `web-design-guidelines` 离线逐行审计

**关联**：NFR-05, UI-01 ~ UI-04

- **Given**：完成 `packages/ui`（如有）及 `apps/web-admin` 本次全部前端代码开发。
- **When**：运行 `pnpm check:constraints` 并依据 `.agents/skills/web-design-guidelines/references/command.md` 对所有新增/修改的前端组件执行离线逐行审计。
- **Then**：`pnpm check:constraints`（U1–U5）全绿，零紫粉色值、零原生表单元素；`web-design-guidelines` 离线审计报告中 P0/P1 级可访问性、焦点管理、表单语义与文案缺陷清零。
- **验证方式**：命令行静态检查 + 离线逐行审计报告。

## 待确认事项

无（本次 4 项核心产品决策已于 2026-12-13 与需求负责人对齐确认并归入正文）。

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-13 | 初版 PRD 编写完成，基于 BRIEF.md 及 4 项已确认产品决策沉淀规格与静态高保真原型 | 全文（FR-01 ~ FR-11、UI-01 ~ UI-04、AC-01 ~ AC-08） |
| 2026-12-13 | 按 PRD 审查结论修订：回归 JEV 决策模型单 `prompt` + 有序标尺标准定义、补齐 `always_on` 思考模型拦截、`guardMode` 防递归、`maxLabelsPerCall` 顺延切换、节点内降级边界、自动发现主类型锁定及去研发化文案对齐 | FR-02, FR-03, FR-09, UI-02, BR-03 ~ BR-05, BR-09, COPY-05, COPY-10, AC-02, AC-04 |
| 2026-12-13 | 二次复评收口：补充 Jina `/v1/classify` 仅返回 Top-1 时的平滑兼容解析，补齐 `AC-04` 与 `AC-06` 对 `BR-03`/`BR-05`/`BR-09` 的验收追溯 | FR-02, AC-04, AC-06 |
