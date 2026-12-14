# PRD：全模态能力自省与 Agent 工作台端到端联动

> 状态：已确认（待技术设计） | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：本文档（承接 [BRIEF.md](../BRIEF.md)、[958 PRD](../../958-model-runtime-unified-provider-and-policy-contract/spec/PRD.md) 与 2026-12-14 需求方案对齐结论） | 负责人：汪小帅

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. Feature 958 已在底座与管理端落地统一厂商多能力发现、模型能力 v2（`vision` / `audio_in` / `video_in` / `file_in` 与 `thinkingMode`）以及路由策略强一致契约（`modalityPolicyJson` 四模态 `OFF / NATIVE / BRIDGE` 与三档 `thinkingPolicy`），但下游运行时与商家端尚未联动：
  2. 商家端工作台（`WorkbenchComposer.tsx` / `workbench-rules.ts`）仍硬编码仅允许上传图片和办公文档（20MB），完全不支持音视频输入与浏览器端快捷录音，且「深度思考」按钮始终常驻可点击，与数字员工实际绑定的模型策略脱节。
  3. 后端 `POST /agent/sessions/:sessionId/messages` 尚未按当前数字员工的有效能力契约校验 `fileIds`；`agent-worker` 在调用主 LLM 前缺少输入物化阶段（无法原生直通音视频/图片 Content Part，也无法自动触发 `speech.asr` / `doc.ocr` / `vision` 桥接并缓存结果）。
  4. `agent-runtime` 的 `step-loop.ts` 仍按 `scope.policy.thinkingMode === 'DEEP'` 写死 `enableThinking`（未结合策略 `thinkingPolicy` 归一化），且滚动摘要压缩（`compaction.ts`）仍将上下文阈值写死为 `24_000` Token，无法随命中模型的真实 `contextWindowTokens` 动态适配。
- **目标**：
  1. 在 `@lingshu/model-runtime` 提供确定性有效能力自省引擎 `resolveEffectiveCapabilities(profileKey)`，实时综合主策略契约、链内模型思考能力及所绑桥接策略的可用健康态。
  2. 在商家端新增去工作台化的能力契约下发接口 `GET /api/v1/merchant/agent/capabilities?agentCode=...`（天然支持总管家工作台与未来 [Feature 954](../../954-orchestrator-workbench-and-agent-chat-separation/BRIEF.md) 数字员工独立对话页复用），驱动输入区零硬编码动态渲染「统一附件入口（含支持类型与上限提示）」「浏览器端一键录音直传」「三态深度思考按钮」及熔断/策略热变更防呆提示。
  3. 打通 `POST /messages` 最前置积分+模态契约门禁（含 961 Queue/Steer 模式边界与音视频三层时长校验）与 `agent-worker` 输入物化管线（小文本内联 + 大文档 `read_attachment` 指针 + NATIVE 多轮分级保留 + 桥接缓存 + 961 Session 双轨 SSE 步骤轨进度 + 计费归因）。
  4. 升级 `agent-runtime` 按策略归一化透传 `enableThinking`（同步预留透传 955 `affinityKey = sessionId`），并基于模型真实上下文窗口动态计算 Compaction 阈值。
- **成功指标**：
  - 商家端工作台与 Agent 执行链路中多模态 MIME/大小/思考开关硬编码清零，100% 由策略自省契约驱动。
  - 同一语音或扫描件在多轮追问、失败重试及跨会话复用中零重复转写/OCR 扣费，缓存命中率 100%。
  - 商家发送音视频/扫描件或遭遇桥接降级/策略热变更时，前端草稿态与后端入口校验口径一致，绕过前端的非法附件拦截率 100%。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 门店老板 / 店长 / 运营 | 在工作台与数字员工对话，想口述需求或发送现场语音/短视频/扫描件 | 作为商家，我希望输入框自动告诉我当前数字员工能发图片、语音、视频还是文档，并能直接点麦克风录音或传文件，以便不用翻设置也不用猜格式就能自然交代任务 | FR-02, FR-03, FR-04, FR-09 |
| US-02 | 门店老板 / 店长 / 运营 | 上传了一段客户访谈录音或一张扫描版合同 PDF，在对话中连续追问 3 轮 | 作为商家，我希望系统在对话流步骤轨里直观展示「正在识别语音/文档」进度，并在后续追问时直接复用已识别内容，以便既看得见进展又不会重复扣积分 | FR-05, FR-06, FR-10 |
| US-03 | 门店老板 / 店长 / 运营 | 草稿区已挂接附件时，上游桥接服务临时熔断或运营后台调整了该策略的模态/思考配置 | 作为商家，我希望「深度思考」按钮按策略自动隐藏/锁定常开/开放切换，受影响而不兼容的草稿附件不被静默清空，而是标红高亮并支持一键移除，异常时给出清晰恢复指引，以便不丢草稿也不被报错打断 | FR-02, FR-03, FR-07 |
| US-04 | 平台运营 / 系统 | 运营在管理端调整了某策略的模态桥接或主模型上下文窗口 | 作为平台系统，我希望 `model-runtime` 实时自省生效能力并下发至工作台，`agent-runtime` 自动适配模型上下文窗口与思考开关，以便策略调整分钟级生效且无需发版 | FR-01, FR-08, FR-11, FR-12 |

## 3. 总体业务流程

### BF-01：能力自省与工作台动态渲染流程

**参与者与起止**：商家端工作台、商家 BFF（`apps/api`）、`@lingshu/model-runtime`；从进入工作台/切换数字员工开始，至输入区控件完成自适应渲染结束。

```mermaid
flowchart LR
    A[进入对话/切会话/刷新契约] --> B[请求 agent/capabilities?agentCode=...]
    B --> C[解析目标数字员工绑定的 profileKey]
    C --> D[model-runtime 自省 EffectiveCapabilities]
    D --> E{检查主策略与桥接健康态}
    E -->|全部健康| F[返回启用模态/上限/思考三态]
    E -->|某桥接熔断或停用| G[对应模态降级不可用并附原因]
    F --> H[输入区动态渲染附件入口/录音按钮/思考三态]
    G --> H
    H --> I{草稿区已有附件?}
    I -->|全部兼容| J[可正常发送/排队]
    I -->|存在不兼容附件| K[标红高亮并支持一键移除]
```

**流程说明**：进入对话、切换会话、窗口重新聚焦或收到能力变更信号时按当前 `agentCode` 拉取有效能力契约（FR-01、FR-02），输入区据此动态拼装文件选择器 `accept` 与上限提示、显隐独立录音按钮及渲染深度思考三态按钮（FR-03、FR-04），并对草稿区存量附件执行即时兼容性复检（FR-07）。956 不在工作台新增「切换员工」控件，能力契约接口与前端 Hook 按 `agentCode` 解耦封装以原生支持 [Feature 954](../../954-orchestrator-workbench-and-agent-chat-separation/BRIEF.md)。

### BF-02：消息发送前门禁与多模态输入物化执行流程

**参与者与起止**：商家端、`apps/api`、`apps/agent-worker`、`@lingshu/model-runtime`；从点击发送消息（或 Queue 排队入队）开始，至主 LLM 开始流式回复或明确失败中止本轮 Turn 结束。

```mermaid
flowchart TD
    A[商家发送/Queue 排队 POST /messages] --> B[最前置门禁 1: 积分余额只读预检]
    B -->|不足| B1[立即拦截并返回充值引导]
    B -->|通过| C[最前置门禁 2: 校验 fileIds 归属/模态/MIME/大小/声明时长]
    C -->|违规| C1[立即拦截并返回具体中文原因]
    C -->|通过| D[写入 Turn 队列并由 agent-worker 认领]
    D --> E[输入物化阶段 Input Materialization]
    E --> F{按附件类型与策略分流}
    F -->|纯文本/文字版Office/文字版PDF| G[零成本本地提取: <=8K内联 / >8K转read_attachment指针]
    F -->|NATIVE 模态| H[组装多模态 Content Part 直通 · 历史按模态分级保留]
    F -->|BRIDGE 图片/音频/扫描件PDF| I{查解析缓存?}
    I -->|命中| J[直接复用转写/识别结果 零扣费]
    I -->|未命中| K[真实时长兜底校验 + 双轨 SSE tool.progress 进度并调桥接]
    K -->|成功| L[写入缓存并归因计费至本轮 Turn/Run]
    K -->|失败或超限| M[明确报错中止本轮 Turn 绝不瞎编]
    G --> N[按命中模型上下文窗口动态 Compaction]
    H --> N
    J --> N
    L --> N
    N --> O[归一化 enableThinking + 预留 affinityKey 调用主 LLM]
```

**流程说明**：`POST /messages` 严格执行「积分只读预检最前置 + 附件契约强校验」（FR-10、BR-04）；进入 `agent-worker` 后先完成输入物化（FR-05、FR-06、BR-05~BR-08），再基于真实上下文窗口计算 Compaction 水位并透传归一化 `enableThinking` 与预留 `affinityKey`（FR-11、FR-12）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 后端 BFF、执行器或测试调用 `modelRuntime.resolveEffectiveCapabilities(profileKey)` | `profileKey`（路由策略键） | 1. 综合主策略的 `modalityPolicyJson`、`thinkingPolicy`、链内活跃模型的真实 `capabilities` / `thinkingMode` / `contextWindowTokens`，以及所绑 `BRIDGE` 辅助策略的启用状态与熔断器健康态，计算确定性 `EffectiveCapabilities`。<br>2. 结果写入带版本号的热缓存；运营在管理端变更策略/模型或熔断器状态翻转时自动刷新或短 TTL 失效（BR-01、BR-02）。 | 返回包含四模态有效模式（`OFF / NATIVE / BRIDGE / DEGRADED`）、允许 MIME 列表、单文件大小/时长上限、深度思考三态（`HIDDEN / LOCKED_ON / TOGGLEABLE`）、默认思考状态与有效上下文窗口的确定性契约对象。 | 承接 958 BR-07/BR-08 |
| FR-02 | 商家进入对话、切换会话、窗口重新聚焦或加载指定数字员工对话页 | `GET /api/v1/merchant/agent/capabilities?agentCode=...`（可选，缺省取默认总管家 `orchestrator`），携带租户鉴权态 | 1. 解析目标数字员工绑定的路由策略 `profileKey`，调用 FR-01 获取 `EffectiveCapabilities`。<br>2. 剥离所有内部技术字段（不返回 `profileKey`、底层模型名、厂商名、桥接策略键），仅下发面向前端对话容器的脱敏能力契约（含中文降级提示与策略版本指纹）。<br>3. 接口命名与数据契约去工作台化，天然支持总管家工作台与未来 [Feature 954](../../954-orchestrator-workbench-and-agent-chat-separation/BRIEF.md) 独立数字员工对话页复用；支持在会话初始化/详情接口中附带或独立请求获取。 | 返回标准 `ApiResult<AgentCapabilitiesDto>`，驱动前端输入区零硬编码渲染。 | FR-01, BR-03 |
| FR-03 | 输入区加载或刷新 `AgentCapabilitiesDto`，或运行中切换 Queue / Steer 模式 | 能力契约中的 `modalities`、`limits`、`thinkingControl` 及当前输入模式（`queue` / `steer`） | 1. **统一附件入口**：输入框工具栏保留单一 `iconOnly`「附件」按钮，动态拼装文件选择器 `accept` 与拖拽/粘贴白名单；Hover/Focus 展示轻量提示卡，列出当前支持的类型与上限（触屏/文件被拒时同步经 Toast 提示允许格式与上限）；本地选择音视频时同步通过 `<audio>/<video>` 元数据即时拦截超长文件；若四模态全关则隐藏附件入口。<br>2. **三态深度思考按钮**：`HIDDEN` 时完全不渲染按钮；`LOCKED_ON` 时展示已激活锁定态（小锁图标 +「深度思考」，不可点击关闭，Hover 说明「当前员工默认开启深度思考」，避免过长文案撑宽工具栏）；`TOGGLEABLE` 时可自由切换开/关并同步发送态。<br>3. **加载态与降级态**：首次拉取契约期间保留轻量占位/禁用态防工具栏横跳（CLS）；契约接口失败时绝不阻断纯文本对话，仅置灰附件/录音入口并提供静默重试。<br>4. **Queue / Steer 模式边界（BR-11）**：运行中处于 `Queue`（排队）模式时正常支持附件与录音；切换至 `Steer`（插话纠偏）模式时仅支持纯文本，禁用/隐藏附件与录音按钮（若草稿区已有附件则提示切回排队模式发送）。 | 输入区控件与当前数字员工实时能力及运行模式完全一致，工具栏紧凑无拥挤、无抖动。 | FR-02, UI-01, BR-11 |
| FR-04 | 当前数字员工音频模态有效可用（`NATIVE` 或健康 `BRIDGE`）、处于非 `Steer` 模式且浏览器支持 `MediaRecorder` 安全上下文 | 浏览器麦克风权限、用户口述语音流 | 1. 在「附件」图标旁紧邻放置 `iconOnly` 独立麦克风按钮（`aria-label="语音输入"`，与附件图标成对排列防工具栏拥挤；音频不可用、降级、处于 `Steer` 模式或浏览器不支持录音/非 HTTPS 时隐藏或置灰提示）。<br>2. 点击后请求麦克风权限并开始录音，输入区原地切换为紧凑录音条（`AudioRecorderBar`：脉动语义点 + 等宽计时 `00:12 / 05:00`，最后 10 秒柔切暖橙提醒 + 「取消」次按钮 + 「添加附件」+「完成并发送」主按钮），录制中锁定文本提交防误触 Enter；达到单段时长上限时自动停止并保留已录音频。<br>3. 录音编码按浏览器能力自适应（优先 `audio/mp4` / `audio/webm`，与后端 `chat_attachment` 及 ASR 桥接层兼容矩阵对齐），复用预签名直传；选择「添加附件」后挂入胶囊区（支持本地 `ObjectURL` 一键试听/暂停），选择「完成并发送」则上传完成后直接触发发送（BR-08、BR-12）。 | 支持口述一键直发与附带补充文字两种节奏，生成音频附件与上传音频文件完全复用同一管线。 | FR-03, FR-09, UI-01, BR-12 |
| FR-05 | `agent-worker` 执行携带 `fileIds` 的 Agent Turn，位于首次调用主 LLM 之前 | 租户上下文、Turn/Run 信息、已校验通过的 `fileIds`、主策略 `EffectiveCapabilities`、`AbortSignal` | 新增 **输入物化阶段（Input Materialization）**：<br>1. 批量拉取 `fileIds` 元信息与内容句柄，对音视频先做真实媒体头/时长兜底校验（超限明确报错中止），按策略与文件特征智能分流（BR-05）：<br>   - **零成本本地提取（小文本内联 + 大文档指针化）**：纯文本（`.txt/.md/.csv`）、文字版 Office（`.docx/.xlsx`）及可提取有效文字的文字版 PDF，直接复用本地解析提取文本，**不触发 OCR 桥接也不额外扣费**；提取后字符数 ≤ `8,000` 直接内联注入本轮上下文，超过 `8,000` 字符（或 OCR 识别结果超长）则仅注入前段摘要与元信息指针，由 Agent 复用既有 `read_attachment` 工具按需 `meta/range/search` 翻页查阅。<br>   - **原生直通（`NATIVE`）**：将图片/音频/视频/文档组装为对应多模态 Content Part 直通主 LLM；多轮历史上下文按模态分级保留（BR-06：音频/视频仅当前轮直通、图片滑动窗口保留最近 2 轮且最多 4 张、文档仅当前轮直通并历史转 `read_attachment` 指针）。<br>   - **策略桥接（`BRIDGE`）**：对音频调用所绑 `speech.asr` 策略，对图片调用所绑 `doc.ocr` 或 `vision` 策略，对扫描版 PDF（无有效文本层）调用所绑 `doc.ocr` 策略，多附件按有界并发执行并响应 Turn `AbortSignal` 取消止损，将转写/识别结果按上述 8,000 字符阈值内联或指针化注入本轮消息。<br>2. 任一附件桥接调用失败、超时或真实时长超限时，立即明确报错并中止本轮 Turn，绝不向主 LLM 喂空壳或误导模型瞎编（BR-07）；支持原位重试该失败 Turn（不产生重复用户气泡，已成功附件自动命中物化缓存零重复扣费）。<br>3. 所有桥接调用的真实成本与积分消耗归因至本轮 `turnId`/`runId` 账单，并受单轮积分预算约束。 | 产出物化后的标准消息列表供主 LLM 消费，同时完成计费归因、取消止损与结构化日志留痕。 | FR-01, FR-06, BR-05, BR-06, BR-07, BR-08 |
| FR-06 | 输入物化阶段需要执行 `BRIDGE` 桥接（ASR / OCR / Vision） | `tenantId`、`fileId`、`bridgeStrategyVersion`（或策略指纹） | 1. **解析结果缓存**：先按 `tenantId + fileId + bridgeStrategyVersion` 查询物化缓存；命中时直接复用转写/识别文本，**零重复桥接调用、零重复扣费**；未命中时执行桥接并写回缓存（BR-06）。同会话后续自然追问直接消费持久账本中的历史文本/指针，缓存重点兜底失败重试（含多附件部分失败后的重试）、同文件再次上传与跨会话复用。<br>2. **Session 双轨 SSE 步骤轨进度**：触发桥接或命中缓存时，直接复用 961 既有 Session 双轨 SSE 步骤轨进度事件（`tool.progress`）推送阶段进展（单附件直显文件名，如「正在识别语音内容…」→「已完成语音转写 · 1 分 20 秒」；**多附件聚合为 1 个可展开步骤节点**，如「正在预处理 3 个附件（已完成 1/3）…」防刷屏；缓存命中标明「已复用历史识别结果」），不新增平行事件协议，不暴露底层策略键与技术堆栈。 | 多轮追问、重试及跨会话复用同一附件实现零重复扣费，多附件进度清晰不刷屏。 | FR-05, UI-02, BR-06 |
| FR-07 | 对话草稿区已挂接附件期间，桥接服务临时熔断降级（`DEGRADED`）、运营热变更策略，或恢复暂存草稿 / 从不同 `agentCode` 入口刷新能力契约 | 最新 `AgentCapabilitiesDto`、当前草稿附件列表与思考开关态 | 1. **956 不在工作台新增「切换员工」控件**，草稿防呆聚焦于能力契约刷新与降级场景。<br>2. **思考开关自动对齐**：能力契约更新时按最新 `thinkingControl` 自动同步思考按钮状态（`LOCKED_ON` 强制切开、`HIDDEN` 切关、`TOGGLEABLE` 保持或回落默认值）。<br>3. **草稿附件兼容性防呆**：若草稿区已有附件超出最新允许模态或上限，**不静默清空**，而是在该附件胶囊上以危险态描边/标红高亮并展示行内提示（如「部分已选附件当前暂不可用，请移除后再发送」），提供「一键移除不兼容附件」操作，移除前禁用发送按钮。<br>4. **桥接熔断降级提示**：某模态因桥接熔断处于 `DEGRADED` 时，附件提示面板内展示简洁暖橙状态说明（如「语音识别服务暂时繁忙，请稍后再试」），录音按钮置灰不可点。 | 上游熔断、策略热变更或草稿恢复时零静默丢数据、零盲发报错，恢复路径原位可达。 | FR-02, FR-03, UI-01 |
| FR-08 | `agent-worker` 执行每轮主 LLM 调用前计算历史消息 Compaction 阈值 | 命中策略链模型的最小有效 `contextWindowTokens` | 根据策略链有效 `contextWindowTokens` 动态计算滚动摘要触发水位与历史保留预算（替代原硬编码 `24_000` Token），并设置安全上下界钳制（BR-09）。 | 长上下文模型可充分保留对话上下文，短上下文模型提前平稳压缩防超窗报错。 | FR-01, FR-11, BR-09 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-09 | 商家端上传工作台对话附件（`bizDomain: 'agent'`, `bizScene: 'chat_attachment'`） | 文件预签名请求（`fileName`、`mimeType`、`declaredSizeBytes`） | 原行为：仅允许 jpg/png/webp 图片与常见办公文档，统一上限 20MB。<br>本次行为：扩展 `chat_attachment` 文件场景策略，补齐音频（`audio/mpeg`、`audio/wav`、`audio/mp4`、`audio/x-m4a`、`audio/ogg`、`audio/webm`）与视频（`video/mp4`、`video/quicktime`、`video/webm`）MIME 白名单及对应单文件大小上限（详见第 8 节默认上限表），并与 `EffectiveCapabilities` 保持一致。 | 预签名与确认接口支持全模态附件安全入库与租户隔离校验。 | FR-03, FR-04 |
| FR-10 | 商家提交发送消息或 Queue 排队 `POST /api/v1/merchant/agent/sessions/:sessionId/messages` | `content`（可为空当 `fileIds.length > 0`）、`fileIds`、可选 `attachmentMetas`（声明时长）、`thinkingMode` 等 | 原行为：未按模型能力校验 `fileIds` 模态兼容性，仅做基础格式与数量限制，且未显式放行纯附件无文字消息。<br>本次行为：允许纯附件（`content` 为空且 `fileIds.length > 0`）直接提交（BR-12），并严格执行**两段式最前置门禁**（BR-04）：<br>1. **积分余额只读预检最前置**（余额不足直接拦截，绝不先入队或触发耗时物化）；<br>2. 校验所有 `fileIds` 均属当前租户且已确认，且每个文件的模态、MIME、大小及前端声明时长（如有）全部符合当前数字员工 `EffectiveCapabilities`（运行中 Queue 入队亦在入口即完成本校验；Steer 接口不接受附件）；同时校验/归一化 `thinkingMode`（策略为 `off` 时强制关闭、`always_on` 时强制开启）。 | 支持纯语音/纯附件直接发送，彻底防绕过前端提交非法附件或非法思考开关，报错明确可恢复。 | FR-01, FR-05, BR-04, BR-08, BR-11, BR-12 |
| FR-11 | `agent-runtime` 触发历史滚动压缩（`compactHistoryIfNeeded`） | 会话历史、`EffectiveCapabilities.effectiveContextWindowTokens` | 原行为：`maxHistoryTokens` 硬编码默认 `24_000`。<br>本次行为：改为消费 FR-08 提供的动态预算水位；未传入时才回落保守默认值，并保留既有 `coveredUntilSeq` 与 Compaction 计费归因行为。 | Compaction 行为随不同模型窗口大小自适应，向后兼容既有会话格式 v4。 | FR-08, BR-09 |
| FR-12 | `agent-runtime` 在 `step-loop.ts` 经 `model-runtime.adapter.ts` 调用主 LLM 流式对话 | 会话请求的 `thinkingMode`、策略 `thinkingPolicy`、`sessionId` | 原行为：`model-runtime.adapter.ts` 已透传 `enableThinking` 与 `agentTrace`，但 `step-loop.ts` 仍按 `scope.policy.thinkingMode === 'DEEP'` 写死，未结合策略 `thinkingPolicy` 归一化，且未预留 955 `affinityKey`。<br>本次行为：根据策略 `thinkingPolicy` 与用户选择的 `thinkingMode` 归一化最终 `enableThinking: boolean`（`always_on` → `true`、`off` → `false`、`user_controlled` → 按用户开关），并顺手在调用请求上预留透传 `affinityKey = sessionId`（供 955 粘滞路由直接消费），正确消费流式 `reasoning-delta` 至思考折叠区（对齐 964 体验）。 | 商家端深度思考开关与底层模型思考输出端到端严格一致，同时为 955 做好零侵入接口预留。 | FR-01, FR-03, BR-10 |

## 5. UI 视觉与交互（按需）

### UI-01：商家端工作台输入区（动态附件、一键录音与三态深度思考）

**设计依据与原型**：
- 静态高保真交互原型：[spec/prototype/index.html](prototype/index.html)（直接复用项目原型基线 `mai-specs/_ui/base.css`，支持 `file://` 打开并切换全部状态）
- 视觉与交互规范：`.agents/skills/lingshu-ui-ux/SKILL.md`、`docs/design/lingshu-design-v4.html`、`.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`
- 复用组件约束：全部交互控件经 `@lingshu/ui` 封装复用（`AiChatComposer`、`LocalFilePicker`、`Button`、`Tooltip`、`InlineCallout`、`StatusBadge`，新增轻量音频录制控件沉入 `@lingshu/ui` 并登记画廊 `registry.ts`），业务层严禁使用原生 `<button>` / `<input>` / `<textarea>`，严禁紫粉系色值，工作台严禁唤起 `Drawer`。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 工具栏「附件」按钮与悬浮提示 | 变更 | 单一 `iconOnly` 入口保持简洁；点击拉起按当前契约动态生成的 `accept` 文件选择框（本地选音视频同步读元数据预检时长）；Hover/Focus 展示轻量提示卡，列出当前已启用的模态类型及单文件上限（触屏/拒选时同步经 Toast 说明）；若某模态处于 `DEGRADED`，提示卡内用暖橙胶囊标明「暂时繁忙」；四模态全关或处于 `Steer` 模式时隐藏/禁用按钮。 | FR-03, FR-07 |
| 工具栏独立「语音录制」麦克风按钮与 `AudioRecorderBar` 录音条 | 新增 | 仅当音频模态可用、非 `Steer` 模式且浏览器支持 `MediaRecorder` 时，以 `iconOnly`（`aria-label="语音输入"` + Tooltip）紧邻「附件」图标展示，避免撑宽工具栏；授权后输入区底部原地切换为 `@lingshu/ui` `AudioRecorderBar`（脉动语义点 + 等宽 `tabular-nums` 计时 `00:12 / 05:00` + 最后 10 秒柔切暖橙 + 「取消」`variant="text"` + 「添加附件」`variant="secondary" size="sm"` + 「完成并发送」`variant="primary" size="sm"`），录制中锁定文本区提交防误触 Enter，动效 ≤ 300ms 且尊重 `prefers-reduced-motion`。音频处于 `DEGRADED` 时按钮置灰并附原因。 | FR-04, FR-07 |
| 附件胶囊区（含本地试听与不兼容标红防呆态） | 变更 | 新增音频/视频胶囊图标与时长/大小辅助信息；草稿音频胶囊支持本地 `ObjectURL` 一键播放/暂停试听（卸载自动释放）；桥接熔断降级、后台策略热变更或恢复草稿复检发现不兼容附件时，该胶囊切换为危险态红框 + 警示标记，并在胶囊区上方展示一行紧凑 `InlineCallout`（含「一键移除不兼容附件」动作），移除前禁用发送按钮；切至 `Steer` 模式且存在草稿附件时提示切回排队模式发送；允许无文字纯附件直接发送。 | FR-03, FR-04, FR-07, FR-10 |
| 工具栏「深度思考」三态按钮 | 变更 | 根据 `thinkingControl` 三态渲染：<br>1. `HIDDEN`：完全不渲染；<br>2. `LOCKED_ON`：渲染为品牌浅蓝选中锁定态（小锁图标 + 简短文案「深度思考」防工具栏拥挤，不可点击取消，Hover 提示「当前数字员工默认开启深度思考」）；<br>3. `TOGGLEABLE`：可点击在开启/关闭间切换，保持 `aria-pressed` 无障碍状态。 | FR-03, FR-12 |

**状态与反馈**：
- **默认态**：按当前数字员工能力渲染对应控件，无冗余引导语。
- **契约加载中与拉取失败态**：首次请求能力契约时以极轻占位/禁用态防工具栏横跳（CLS）；接口失败时不阻断纯文本对话，仅置灰附件/录音并提示可重试拉取。
- **录音权限被拒 / 浏览器不支持态**：拒权时不崩页不弹窗，Toast 提示 COPY-07；浏览器不支持 `MediaRecorder` 或非 HTTPS 环境自动隐藏麦克风按钮，保留普通音频上传。
- **单文件超限/格式不支持态**：前端即时拦截不发起预签名请求，Toast 给出具体原因与当前允许范围（如「语音文件「访谈.mp3」超过 25MB 限制」）。
- **桥接降级态**：对应模态在提示卡标为暖橙「暂时繁忙」，后端同步拦截绕过请求。
- **积分不足态**：点击发送后由后端最前置门禁即时拦截，原位展示错误原因与「前往充值」引导（不清空用户已输入文本与已上传附件）。

### UI-02：对话流用户附件气泡与竖向步骤轨（预处理进度与原位重试）

**设计依据与原型**：同 [spec/prototype/index.html](prototype/index.html)（切换「预处理进行中 / 缓存命中 / 桥接失败」状态），严格遵循 `a2ui-patterns.md` 竖向步骤轨与「工作台五类预置动作」契约（无需新增第 6 类动作，重试复走既有宿主/动作机制，零抽屉）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 已发送用户消息气泡 — 多模态附件展示 | 新增 | 用户消息发出与刷新回放后，在右对齐用户气泡内紧凑展示已附带的多模态文件（图片展示轻圆角缩略图；音频/视频/文档展示紧凑附件条，含类型图标、人类可读 `fileName` 与时长/大小辅助信息，绝不裸露 `fileId`），纯附件无文字消息仅展示附件区而不出现空文本占位。 | FR-04, FR-05, BR-03 |
| 对话流竖向步骤轨 — 附件预处理节点 | 新增 | 位于 AI 回复正文之前、与现有步骤轨自然衔接：<br>1. **处理中**：脉动蓝点 + 单附件直显「正在识别语音内容…」+ 副行 `fileName`；**多附件聚合为 1 个可展开节点**（「正在预处理 3 个附件（已完成 1/3）…」），防步骤刷屏；<br>2. **已完成**：绿点 + 「已完成语音转写 · 1 分 20 秒」或「已完成 3 个附件预处理」，命中缓存时标明「已复用历史识别结果」；<br>3. **处理失败**：红点 + 简洁中文失败原因 + 原位恢复按钮（「重试发送」：原地重跑失败 Turn，不重复生成用户消息气泡，已成功附件自动命中缓存零重复扣费）。 | FR-05, FR-06, BR-07 |

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **能力自省确定性口径**：四模态最终态由主策略 `modalityPolicyJson` 与实时健康态共同决定：`OFF` → `OFF`；`NATIVE` 且主链存在活跃可用节点 → `NATIVE`；`BRIDGE` 且所绑辅助策略为 `ACTIVE`、链非空且未全链熔断 → `BRIDGE`；若 `BRIDGE` 所绑辅助策略停用或全链熔断 → `DEGRADED`（并附中文不可用原因）。 | FR-01 |
| BR-02 | **思考控制三态映射规则**：严格沿用 958 `thinkingPolicy`：`off` → `HIDDEN`（默认关）；`always_on` → `LOCKED_ON`（强制开）；`user_controlled` → `TOGGLEABLE`（默认关，用户可手动开启；历史会话若上次开启则可保持）。 | FR-01, FR-03, FR-12 |
| BR-03 | **对外契约去内部信息脱敏**：下发给商家端的 `AgentCapabilitiesDto` 严禁包含 `profileKey`、模型 `modelKey`、厂商名、桥接策略键或内部错误堆栈；文件展示一律以人类可读 `fileName` 为主，不向用户裸露 `fileId`。 | FR-02, UI-02 |
| BR-04 | **逾额预检最前置与后端防绕过**：`POST /messages`（含 Queue 排队）入口检查顺序严格固定为：① 租户与权限校验 → ② **积分余额只读预检（最前置）** → ③ `fileIds` 租户归属/已确认状态/模态/MIME/大小/声明时长契约校验 + `thinkingMode` 合法性归一化 → ④ 写入 Turn 队列。任一步失败立即返回明确业务错误，不进入物化与扣费。 | FR-10 |
| BR-05 | **BRIDGE 文档智能分流与 `read_attachment` 分工**：当 `document` 为 `BRIDGE`（绑定 `doc.ocr`）时，仅对扫描版 PDF（文本提取有效字符密度低于阈值）调用 `doc.ocr` 桥接；纯文本（`.txt/.md/.csv`）、文字版 Office（`.docx/.xlsx`）及文字版 PDF 优先走零成本本地提取，不触发 OCR 计费。所有本地提取或 OCR/Vision 识别后的文本遵循「小文本内联 + 大文档指针化」：≤ `8,000` 字符直接内联注入上下文，> `8,000` 字符仅注入前段摘要与元信息指针，由 Agent 按需调用 `read_attachment`（`meta/range/search`）翻页查阅。 | FR-05 |
| BR-06 | **解析结果缓存、租户隔离与 NATIVE 多轮分级保留**：① BRIDGE 解析缓存键必须强制绑定 `tenantId + fileId + bridgeStrategyVersion`（跨租户绝对隔离），运营升级桥接策略版本时自动失效重算；同会话自然追问直接消费持久账本中的历史文本/指针，缓存兜底失败重试、同文件再传与跨会话复用的零重复扣费。② NATIVE 媒体在多轮历史上下文中按模态分级保留：音频/视频仅当前触发轮携带原始 Part（历史轮次折叠为轻量文本占位）；图片滑动窗口保留最近 2 轮且单次请求最多最近 4 张原图（更早历史折叠为轻量占位）；原生文档（`file_in`）仅当前轮直通，历史轮次折叠为 `read_attachment` 指针。 | FR-05, FR-06 |
| BR-07 | **桥接失败、超限与取消止损规则**：输入物化阶段若任一附件的 `BRIDGE` 调用超时/失败（含重试耗尽）或真实音视频时长超限，必须标记该步骤失败并中止本轮 Turn，返回清晰中文错误与原位重试入口（原地重跑失败 Turn，不重复生成用户气泡），严禁忽略附件继续调用主 LLM 编造回答或静默截断；多附件按有界并发执行并响应 Turn `AbortSignal`，用户取消时立即终止未完成桥接止损。 | FR-05, UI-02 |
| BR-08 | **音视频时长三层校验与浏览器录音安全**：单段录音默认上限 5 分钟（受策略音频时长上限进一步钳制，取较小值），采用三层校验：① 浏览器端录音到限自动停止、本地选音视频通过 `<audio>/<video>` 元数据即时拦截；② `POST /messages` 入口强校验 MIME/大小与可选声明时长；③ `agent-worker` 物化阶段做真实媒体头/ASR 时长兜底拦截。录音编码按浏览器能力自适应（`audio/mp4` / `audio/webm`）并与后端 ASR 兼容矩阵对齐；非安全上下文或不支持 `MediaRecorder` 时隐藏录音按钮；离开页面或取消录音时立即释放麦克风 MediaStream 轨道，避免红点常亮。 | FR-04, FR-05, FR-10 |
| BR-09 | **动态上下文窗口 Compaction 规则**：取当前策略生效链内活跃模型的最小 `contextWindowTokens` 作为安全窗口基线，按比例（如 65%–70% 预留系统提示、工具定义与输出空间）动态计算 Compaction 触发水位，并设安全下限（如 16,000 Token）与上限钳制，确保既有会话平滑演进。 | FR-08, FR-11 |
| BR-10 | **单多店与角色权限一致性**：能力自省与多模态上传沿用 `workspace.chat` 权限，老板/店长/运营体验一致；单店模式下不额外暴露门店维度，多店切换门店时沿用既有会话重置规则并自动对齐当前数字员工能力。 | FR-02, FR-07 |
| BR-11 | **961 Queue / Steer 模式多模态边界**：运行中切换至 `Queue`（排队）模式完整支持多模态附件与录音，入队前即执行 BR-04 门禁，轮到该 Turn 执行时再物化；切换至 `Steer`（插话纠偏）模式仅支持纯文本，禁用附件与录音入口（草稿区已有附件时提示切回排队模式发送）。 | FR-03, FR-04, FR-10 |
| BR-12 | **纯附件直发与录音快捷发送规则**：前后端允许 `content` 为空但 `fileIds.length > 0` 的纯附件消息（如纯口述录音、纯截图或纯合同 PDF）直接发送；录音条提供「添加附件」（支持本地试听与补充文字）与「完成并发送」（一步直发）双路径。 | FR-04, FR-10, UI-01 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 能力自省接口 `GET /api/v1/merchant/agent/capabilities` 命中热缓存时 P95 响应时间 ≤ 50ms，不额外增加主库慢查询。 | 本地真机 PG + Redis 压测或集成验证 |
| NFR-02 | 语音/扫描件物化缓存命中时，输入物化阶段耗时 ≤ 100ms 且计费流水为 0 条新增桥接扣费记录。 | 真机 PG + Redis 集成测试核对账单与耗时 |
| NFR-03 | 全链路严格多租户隔离：附件读取、物化缓存读写、计费归因均强制显式传入必填 `tenantId`，跨租户引用 `fileId` 一律返回 `404`。 | 静态门禁 `pnpm check:constraints` + 真机跨租户隔离单测 |
| NFR-04 | 计费精确与幂等：所有桥接调用均带 `idempotencyKey` 并以整数积分记账，归因至对应 `runId`，重复投递不双扣。 | 真机集成测试验证幂等与账本一致性 |
| NFR-05 | 前端可访问性与设计门禁：零紫色、零原生表单控件、工作台零抽屉、键盘全流程可操作（含录音与思考按钮 `aria-pressed` / `aria-label`），通过 `pnpm check:constraints`（U1–U5、U7/U8）及 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。 | 静态约束门禁 + 逐行审计报告 |

## 7. 范围与边界（Scope）

- **包含**：
  - `@lingshu/model-runtime` 有效能力自省引擎 `resolveEffectiveCapabilities(profileKey)` 与热缓存失效机制（FR-01）。
  - 商家端去工作台化的能力契约接口 `GET /api/v1/merchant/agent/capabilities?agentCode=...` 与脱敏 DTO（FR-02）。
  - 商家端输入区按能力契约动态渲染统一附件入口、浏览器端一键录音直传、三态深度思考按钮、Queue/Steer 模式边界、桥接熔断/策略热变更草稿防呆（FR-03、FR-04、FR-07）。
  - `chat_attachment` 场景白名单扩展支持音视频，及 `POST /messages` 最前置积分预检 + 模态契约强校验（FR-09、FR-10）。
  - `agent-worker` 输入物化管线（小文本内联 + 大文档 `read_attachment` 指针 + NATIVE 多轮分级保留 + 智能分流桥接 + 解析缓存 + Session 双轨 SSE `tool.progress` 进度 + 失败/超限中止 + 计费归因）（FR-05、FR-06）。
  - `agent-runtime` 动态上下文窗口 Compaction 水位计算、`enableThinking` 策略归一化透传与 955 `affinityKey` 字段预留透传（FR-08、FR-11、FR-12）。
- **不包含**：
  - 工作台纯化为总管家专属、数字员工独立聊天页新建、按员工隔离会话列表及 Handoff 跨路由跳转（已单独登记为 [Feature 954](../../954-orchestrator-workbench-and-agent-chat-separation/BRIEF.md)；956 通过 `agentCode` 接口与可复用前端 Hook 原生兼容）。
  - 955 Session Sticky Routing 粘滞路由与观测大盘实现（956 仅预留透传 `affinityKey = sessionId`）。
  - 实时双向语音通话（WebRTC / Realtime Voice 全双工流式对讲，留待后续独立 Feature）。
  - 视频模态的抽帧/转写桥接（958 契约已明确 `video` 仅支持 `OFF` 或 `NATIVE`，禁止 `BRIDGE`）。
  - 桌面端（`apps/desktop-agent`）独立录音采集改造（本期仅覆盖 `apps/web-merchant` 浏览器端）。
  - 管理端策略配置页面二次改造（958 已交付）。
- **依赖**：
  - **已就绪**：Feature 958（`modalityPolicyJson`、`thinkingPolicy`、`thinkingMode: 'none' | 'always_on' | 'toggleable'`、`computeEffectiveProfileCapabilities`）、Feature 961/960（`Turn` 模型、Session 双轨 SSE `tool.progress`、Queue/Steer 输入模式、`agentTrace`）、Feature 964（深度思考展示体验）。
  - **协同解耦**：Feature 954（独立数字员工对话页复用 956 能力契约与输入区能力 Hook）、Feature 955（消费 956 预留透传的 `affinityKey`）。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [spec/prototype/index.html](prototype/index.html) | UI-01、UI-02 交互与状态评审 | 已生成（静态演示） |
| RES-02 | 设计规范真源 | `docs/design/lingshu-design-v4.html`、`.agents/skills/lingshu-ui-ux/SKILL.md` | 视觉 Token、零紫色、步骤轨与文案约束 | 已核验 |
| RES-03 | 原型公共样式 | `mai-specs/_ui/base.css`、`mai-specs/_ui/PROTOTYPE_BASELINE.md` | 复用项目静态原型样式基线 | 已核验 |
| RES-04 | 958 契约源码 | `packages/shared/src/model-policy-contract.ts` | 模态策略与思考策略 SSOT 复用 | 已核验 |

### 最终文案（按需）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 输入框「附件」按钮 Hover 提示标题 | `当前支持的文件类型` | 固定文案；下方逐行展示已启用模态与上限 |
| COPY-02 | 附件提示卡 — 模态支持行 | `图片（jpg/png/webp · ≤ 10MB）` / `音频（mp3/wav/m4a/ogg · ≤ 25MB，≤ 5 分钟）` / `视频（mp4/mov/webm · ≤ 50MB，≤ 2 分钟）` / `文档（pdf/docx/xlsx/csv/md/txt · ≤ 20MB）` | 仅展示当前契约允许的模态，数值取契约下发值（等宽数字） |
| COPY-03 | 附件提示卡 — 桥接临时降级标签 | `{模态名称}识别暂时繁忙，请稍后再试` | `{模态名称}` 为「语音」「图片」「文档」 |
| COPY-04 | 深度思考按钮 — 锁定常开态 | `深度思考`（带小锁图标） | Hover 提示：`当前数字员工默认开启深度思考` |
| COPY-05 | 深度思考按钮 — 可切换态 | `深度思考` | 开启时按钮呈选中态，无额外冗余文案 |
| COPY-06 | 录音按钮 Hover / 录音中状态 | Hover：`语音输入`；录音条计时：`{mm:ss} / {maxMm:ss}`（最后 10 秒切暖橙）；动作：`取消` / `添加附件` / `完成并发送` | 等宽数字；达上限自动停止并提示「已达单段录音时长上限，已自动保存」 |
| COPY-07 | 录音麦克风权限被拒 Toast | `未获取到麦克风权限，请在浏览器地址栏允许访问后重试，或直接上传音频文件` | 固定文案 |
| COPY-08 | 桥接降级/策略变更后草稿附件不兼容提示 | `部分已选附件当前暂不可用，移除后即可发送`；动作按钮：`一键移除不兼容附件` | 不兼容胶囊以红框高亮，Hover 说明具体原因；切至 `Steer` 模式时提示 `插话纠偏仅支持纯文本，请切换至排队模式发送附件` |
| COPY-09 | 步骤轨 — 预处理进行中 | 单附件：`正在识别语音内容…` / `正在识别图片内容…` / `正在识别扫描文档…`；多附件：`正在预处理 {total} 个附件（已完成 {done}/{total}）…` | 单附件副行展示人类可读 `fileName`；多附件聚合为 1 个可展开节点 |
| COPY-10 | 步骤轨 — 预处理完成 | 单附件：`已完成语音转写 · {时长}` / `已完成图片识别` / `已完成文档识别 · {页数} 页`；多附件：`已完成 {total} 个附件预处理` | 缓存命中时末尾附加 `· 已复用历史识别结果` |
| COPY-11 | 步骤轨 — 预处理失败 | `{模态名称}识别失败：{原因}`；动作按钮：`重试发送` | 原因使用可读中文，绝不展示技术堆栈 |

### 业务枚举与预置数据（按需）

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `EffectiveModalityStatus` | `OFF` / `NATIVE` / `BRIDGE` / `DEGRADED` | 关闭 / 原生支持 / 桥接支持 / 暂时不可用 | `DEGRADED` 仅在桥接辅助策略停用或全链熔断时出现 |
| `WorkbenchThinkingControl` | `HIDDEN` / `LOCKED_ON` / `TOGGLEABLE` | 隐藏 / 锁定常开 / 可自由切换 | 严格由 `thinkingPolicy` 映射（BR-02） |
| `chat_attachment` 默认单模态上限（未配置覆写时） | 图片 `10MB`；音频 `25MB / 300s`；视频 `50MB / 120s`；文档 `20MB`；单条消息最多 `10` 个附件 | 默认安全上限 | 与 `file-scene-policy.registry.ts` 及 `AgentCapabilitiesDto` 保持单一真源 |

## 9. 验收标准（Acceptance Criteria）

### AC-01：有效能力自省与熔断实时降级
**关联**：FR-01, BR-01, NFR-01
- **Given**：路由策略配置了 `image=NATIVE`、`audio=BRIDGE(speech.asr)`、`video=OFF`、`document=BRIDGE(doc.ocr)`、`thinkingPolicy=user_controlled`。
- **When**：调用 `resolveEffectiveCapabilities(profileKey)`；随后模拟 `speech.asr` 链路全节点熔断并再次自省。
- **Then**：首次返回 `image=NATIVE`、`audio=BRIDGE`、`video=OFF`、`document=BRIDGE`、`thinkingControl=TOGGLEABLE`；熔断后 `audio` 变为 `DEGRADED` 并附中文降级原因，其余模态不受影响。
- **验证方式**：`@lingshu/model-runtime` 单元测试 + 本地真机 PG/Redis 集成测试。

### AC-02：商家端能力契约下发与零内部信息泄露
**关联**：FR-02, BR-03, NFR-01
- **Given**：已登录商家账号（老板/店长/运营任一角色），目标数字员工绑定了上述策略。
- **When**：请求 `GET /api/v1/merchant/agent/capabilities?agentCode=...`。
- **Then**：返回 `200` 及完整 `AgentCapabilitiesDto`，响应体中不含 `profileKey`、`modelKey`、厂商标识或桥接策略键。
- **验证方式**：`apps/api` 真机集成测试断言响应 Schema 与脱敏字段黑名单。

### AC-03：工作台输入区按能力契约动态渲染、加载/降级态、三态深度思考与 Queue/Steer 边界
**关联**：FR-03, UI-01, BR-02, BR-11
- **Given**：分别将数字员工策略设为 `thinkingPolicy=off`、`always_on`、`user_controlled`，并组合开关四模态；另模拟能力契约接口首次加载与报错降级。
- **When**：商家打开工作台查看输入区与附件提示卡，并在运行中切换 `Queue` / `Steer` 模式。
- **Then**：① `off` 时无深度思考按钮、`always_on` 时展示不可关闭的带锁「深度思考」、`user_controlled` 时可自由切换；② 文件选择 `accept` 与提示卡文案严格匹配启用模态，麦克风按钮为 `iconOnly` 不撑宽工具栏；③ 四模态全关时隐藏附件按钮，契约拉取失败时仍可正常发送纯文本；④ `Queue` 模式支持附件与录音，`Steer` 模式禁用/隐藏附件与录音并在存在草稿附件时提示切回排队模式。
- **验证方式**：前端组件单测 + 静态原型对照验收。

### AC-04：浏览器端一键录音直发/试听、纯附件发送与音视频本地时长预检
**关联**：FR-04, FR-09, FR-10, UI-01, BR-08, BR-12
- **Given**：当前数字员工音频模态可用（`NATIVE` 或 `BRIDGE`）。
- **When**：① 点击麦克风录音 5 秒后点「添加附件」并在草稿胶囊上点击试听，再无文字直接发送；② 录音 5 秒后直接点击「完成并发送」；③ 模拟浏览器拒绝麦克风权限或不支持 `MediaRecorder`；④ 选择超过 5 分钟的本地音频文件。
- **Then**：① 录音条正确显示等宽计时（最后 10 秒切暖橙），录制中锁定 Enter 提交；草稿胶囊支持本地试听，纯附件消息可成功发送且已发送气泡正确渲染紧凑附件条，取消/结束后麦克风流立即释放；②「完成并发送」一步完成上传并发送；③ 拒权提示 COPY-07，不支持录音时自动隐藏麦克风按钮；④ 超长音频在前端本地即被拦截且不发起预签名请求。
- **验证方式**：前端组件交互测试（mock MediaRecorder / HTMLMediaElement）+ 人工浏览器验收。

### AC-05：桥接降级或策略热变更时的草稿附件防呆与一键清理
**关联**：FR-07, UI-01
- **Given**：草稿区已上传 1 个音频附件与 1 张图片附件，当前策略支持图+音。
- **When**：模拟上游 `speech.asr` 熔断降级为 `DEGRADED` 或后台策略热变更关闭音频模态并刷新能力契约。
- **Then**：① 深度思考按钮按最新契约自动同步；② 音频附件不被静默删除，而是标红高亮并弹出不兼容提示条，发送按钮禁用；③ 点击「一键移除不兼容附件」后仅移除音频附件、保留图片附件与草稿文字，发送按钮恢复可用。
- **验证方式**：前端组件单测 + 人工交互验收。

### AC-06：消息入口两段式最前置门禁（防绕过前端与余额优先）
**关联**：FR-10, BR-04, NFR-03
- **Given**：① 租户积分余额为 0；② 租户余额充足但绕过前端直接向仅支持纯文本的数字员工提交含视频 `fileId` 的 `POST /messages`（含 Queue 排队）；③ 提交其他租户的 `fileId`。
- **When**：分别发起 `POST /api/v1/merchant/agent/sessions/:sessionId/messages`。
- **Then**：① 余额为 0 时在模态校验与入队之前即被拦截返回积分不足错误；② 非法视频附件返回明确中文模态不支持错误；③ 跨租户 `fileId` 返回 `404`。
- **验证方式**：`apps/api` 真机 PG + Redis 集成测试。

### AC-07：输入物化智能分流（小文本内联 / 大文档 `read_attachment` / NATIVE 多轮分级保留 / 桥接）
**关联**：FR-05, BR-05, BR-06
- **Given**：策略配置 `image=NATIVE`、`audio=BRIDGE(speech.asr)`、`document=BRIDGE(doc.ocr)`。
- **When**：① 单条消息同时附带 1 张图片、1 段音频、1 份短文字版 `.docx`（≤ 8,000 字）、1 份超长文字版 `.pdf`（> 8,000 字）和 1 份扫描版 `.pdf`；② 在 NATIVE 音视频与图片会话中进行连续 4 轮追问。
- **Then**：① 图片直通为主 LLM 的视觉 Content Part；② 短 `.docx` 零成本内联注入，超长文字版 `.pdf` 零成本提取并转摘要 + `read_attachment` 指针，均不调用 `doc.ocr`；③ 音频调用 `speech.asr`、扫描版 `.pdf` 调用 `doc.ocr`，消耗均归因至本轮 Turn/Run 账单；④ 多轮历史中 NATIVE 音视频仅当前轮直通（次轮折叠占位），NATIVE 图片仅保留最近 2 轮（最多 4 张原图）。
- **验证方式**：`apps/agent-worker` 真机集成测试核对调用链、上下文构造与账单明细。

### AC-08：桥接解析缓存命中实现重试与跨会话复用零重复扣费
**关联**：FR-06, BR-06, NFR-02, NFR-04
- **Given**：第 1 次发送已上传音频 `F1` 并完成 `speech.asr` 转写与计费。
- **When**：同租户在重试或新会话中再次引用 `F1`；随后模拟运营升级桥接策略版本后再次引用 `F1`。
- **Then**：第 2 次直接命中缓存，耗时 ≤ 100ms、无新增 ASR 调用与扣费记录，步骤轨标明复用历史识别结果；策略版本变更后重新转写并更新缓存；跨租户无法命中该缓存。
- **验证方式**：`apps/agent-worker` 真机 PG + Redis 集成测试。

### AC-09：Session 双轨 SSE 步骤轨聚合进度、原位重试与取消止损
**关联**：FR-05, FR-06, UI-02, BR-07, BR-08
- **Given**：提交携带单音频或 3 个多模态附件的消息触发 `BRIDGE` 转写/识别；分别测试正常完成、真实时长超限、部分失败后原位重试，以及物化期间用户点击取消。
- **When**：订阅 Session 双轨 SSE 流。
- **Then**：① 单附件直显文件名，多附件聚合为 1 个可展开步骤节点经 `tool.progress` 推送进度，随后流式输出主回复；② 失败或真实时长超限时步骤轨标红展示中文失败原因与「重试发送」按钮，Turn 明确终止且未调用主 LLM；③ 点击「重试发送」原地重跑失败 Turn 不产生重复用户气泡，前序已成功附件命中缓存零重复扣费；④ 物化期间点击取消立即通过 `AbortSignal` 中止未完成桥接。
- **验证方式**：SSE 集成测试 + 前端步骤轨组件单测。

### AC-10：动态上下文窗口 Compaction、`enableThinking` 归一化与 `affinityKey` 预留透传
**关联**：FR-08, FR-11, FR-12, BR-09
- **Given**：分别绑定 `32K` 与 `200K` 上下文窗口的模型，且策略 `thinkingPolicy=user_controlled`。
- **When**：商家分别在关闭/开启「深度思考」状态下发送长上下文对话。
- **Then**：① Compaction 触发阈值随 `32K` / `200K` 动态调整而非固定 `24_000`；② `modelRuntime.chat.stream` 准确收到归一化后的 `enableThinking: false / true` 与预留 `affinityKey = sessionId`，开启时流式 `reasoning-delta` 正常渲染至工作台思考区。
- **验证方式**：`packages/agent-runtime` 单元测试 + `apps/agent-worker` 集成测试。

### AC-11：UI 工程约束与可访问性逐行审计
**关联**：UI-01, UI-02, NFR-05
- **Given**：完成 `packages/ui` 与 `apps/web-merchant` 全部界面开发。
- **When**：运行 `pnpm check:constraints`（U1–U5、U7/U8）并按 `.agents/skills/web-design-guidelines/references/command.md` 执行离线逐行审计。
- **Then**：所有静态门禁全绿，新增 `@lingshu/ui` 录音控件已登记 `apps/web-admin/src/gallery/registry.ts` 且含状态矩阵与键盘测试，逐行审计 P0/P1 缺陷清零。
- **验证方式**：命令行门禁输出 + 代码评审逐行审计记录。

## 待确认事项

| 问题/假设 | 来源 | 影响的编号/范围 | 是否阻塞 | 决策人/状态 |
|---|---|---|---|---|
| BRIDGE 解析缓存（`tenantId + fileId + bridgeStrategyVersion`）的持久化介质（Redis 热缓存 + PG/COS 归档）与默认 TTL 细则 | `context/_INDEX.md` 开放问题 #3 | FR-06, BR-06 | 否（属技术实现选型，留待 `my-create-design` 阶段敲定） | 研发/架构（待技术设计阶段确定） |

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-13 | 初版 PRD 编写完成，吸收 Stage 0 需求讨论确认的 4 项产品决策（录音直传、统一附件+独立麦克风布局、BRIDGE 智能分流、切员工草稿防呆与熔断降级） | 全文 |
| 2026-12-14 | 按最新基线（958/961/960/964/957）与需求方案讨论结论增量修订：① 接口去工作台化为 `GET /api/v1/merchant/agent/capabilities?agentCode=...`，不新增工作台切员工控件并将总管家工作台纯化与数字员工独立对话页拆出登记为 Feature 954；② 明确文档 ≤8K 内联 / >8K 转 `read_attachment` 指针；③ 确立 NATIVE 多轮历史按模态分级保留（音视频仅当前轮、图片最近 2 轮/4 张）；④ 补齐 961 Queue/Steer 模式边界、音视频三层时长校验、Turn/双轨 SSE `tool.progress` 术语对齐与 955 `affinityKey` 预留透传 | 全文（BF-01/02, FR-02~07/10/12, UI-01, BR-03~08/11, Scope, COPY-08, AC-02~10） |
| 2026-12-14（复评补强） | 采纳产品逻辑、UX 与 UI 三维度 7 项复评建议：① 支持纯附件无文字直发与录音「添加附件 / 完成并发送」双路径，明确浏览器录音编码自适应与不支持录音隐藏降级；② 明确步骤轨「重试发送」为原地重跑失败 Turn（不产生重复气泡）且部分成功附件命中缓存；③ 补齐多附件聚合步骤节点与物化期 `AbortSignal` 取消止损；④ 补齐草稿音频本地试听与已发送用户气泡附件展示规范；⑤ 麦克风改为 `iconOnly`、`LOCKED_ON` 精简为带锁「深度思考」防工具栏拥挤；⑥ 补齐契约加载占位与拉取失败不阻断纯文本降级及 `AudioRecorderBar` 交互细节 | FR-03~06/10, UI-01/02, BR-07/08/12, COPY-04/06/09/10, AC-03/04/09 |
