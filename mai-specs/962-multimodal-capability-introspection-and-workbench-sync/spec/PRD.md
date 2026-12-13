# PRD：全模态能力自省与 Agent 工作台端到端联动

> 状态：评审中 | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：本文档（承接 [BRIEF.md](../BRIEF.md)、[963 PRD](../../963-model-runtime-unified-provider-and-policy-contract/spec/PRD.md) 与 Stage 0 需求讨论确认结论） | 负责人：汪小帅

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. Feature 963 已在底座与管理端落地统一厂商多能力发现、模型能力 v2（`vision` / `audio_in` / `video_in` / `file_in` 与 `thinkingMode`）以及路由策略强一致契约（`modalityPolicyJson` 四模态 `OFF / NATIVE / BRIDGE` 与三档 `thinkingPolicy`），但下游运行时与商家端尚未联动：
  2. 商家端工作台（`WorkbenchComposer.tsx` / `workbench-rules.ts`）仍硬编码仅允许上传图片和办公文档（20MB），完全不支持音视频输入与浏览器端快捷录音，且「深度思考」按钮始终常驻可点击，与数字员工实际绑定的模型策略脱节。
  3. 后端 `POST /agent/sessions/:sessionId/messages` 尚未按当前数字员工的有效能力契约校验 `fileIds`；`agent-worker` 在调用主 LLM 前缺少输入物化阶段（无法原生直通音视频/图片 Content Part，也无法自动触发 `speech.asr` / `doc.ocr` / `vision` 桥接并缓存结果）。
  4. `agent-runtime` 尚未透传 `enableThinking` 开关给 `model-runtime`，且滚动摘要压缩（`compaction.ts`）仍将上下文阈值写死为 `24_000` Token，无法随命中模型的真实 `contextWindowTokens` 动态适配。
- **目标**：
  1. 在 `@lingshu/model-runtime` 提供确定性有效能力自省引擎 `resolveEffectiveCapabilities(profileKey)`，实时综合主策略契约、链内模型思考能力及所绑桥接策略的可用健康态。
  2. 在商家端新增能力契约下发接口，驱动工作台零硬编码动态渲染「统一附件入口（含支持类型与上限提示）」「浏览器端一键录音直传」「三态深度思考按钮」及切员工/熔断防呆提示。
  3. 打通 `POST /messages` 最前置积分+模态契约门禁与 `agent-worker` 输入物化管线（原生直通 + 智能分流桥接 + 按文件级缓存防重复转写扣费 + 竖向步骤轨实时进度 + 计费归因）。
  4. 升级 `agent-runtime` 支持 `enableThinking` 完整透传与基于模型真实上下文窗口的动态 Compaction 阈值计算。
- **成功指标**：
  - 商家端工作台与 Agent 执行链路中多模态 MIME/大小/思考开关硬编码清零，100% 由策略自省契约驱动。
  - 同一语音或扫描件在多轮追问中桥接解析缓存命中率 100%，零重复转写/OCR 扣费。
  - 商家发送音频/扫描件或切换数字员工时，前端草稿态与后端入口校验口径一致，绕过前端的非法附件拦截率 100%。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 门店老板 / 店长 / 运营 | 在工作台与数字员工对话，想口述需求或发送现场语音/短视频/扫描件 | 作为商家，我希望输入框自动告诉我当前数字员工能发图片、语音、视频还是文档，并能直接点麦克风录音或传文件，以便不用翻设置也不用猜格式就能自然交代任务 | FR-02, FR-03, FR-04, FR-09 |
| US-02 | 门店老板 / 店长 / 运营 | 上传了一段客户访谈录音或一张扫描版合同 PDF，在对话中连续追问 3 轮 | 作为商家，我希望系统在对话流步骤轨里直观展示「正在识别语音/文档」进度，并在后续追问时直接复用已识别内容，以便既看得见进展又不会重复扣积分 | FR-05, FR-06, FR-10 |
| US-03 | 门店老板 / 店长 / 运营 | 切换不同数字员工（如从「总管家」切到「文案专员」），或某个桥接服务临时异常 | 作为商家，我希望「深度思考」按钮自动隐藏/锁定常开/开放切换，已选但不兼容的草稿附件能标红并一键移除，异常时给出清晰恢复指引，以便不浪费时间也不被报错打断 | FR-02, FR-03, FR-07 |
| US-04 | 平台运营 / 系统 | 运营在管理端调整了某策略的模态桥接或主模型上下文窗口 | 作为平台系统，我希望 `model-runtime` 实时自省生效能力并下发至工作台，`agent-runtime` 自动适配模型上下文窗口与思考开关，以便策略调整分钟级生效且无需发版 | FR-01, FR-08, FR-11, FR-12 |

## 3. 总体业务流程

### BF-01：能力自省与工作台动态渲染流程

**参与者与起止**：商家端工作台、商家 BFF（`apps/api`）、`@lingshu/model-runtime`；从进入工作台/切换数字员工开始，至输入区控件完成自适应渲染结束。

```mermaid
flowchart LR
    A[进入工作台或切换数字员工] --> B[请求 workbench/capabilities]
    B --> C[解析数字员工绑定的 profileKey]
    C --> D[model-runtime 自省 EffectiveCapabilities]
    D --> E{检查主策略与桥接健康态}
    E -->|全部健康| F[返回启用模态/上限/思考三态]
    E -->|某桥接熔断或停用| G[对应模态降级不可用并附原因]
    F --> H[工作台动态渲染附件入口/录音按钮/思考三态]
    G --> H
    H --> I{草稿区已有附件?}
    I -->|全部兼容| J[可正常发送]
    I -->|存在不兼容附件| K[标红高亮并支持一键移除]
```

**流程说明**：工作台初始化或切换数字员工（`agentCode`）时拉取有效能力契约（FR-01、FR-02），输入区据此动态拼装文件选择器 `accept` 与上限提示、显隐独立录音按钮及渲染深度思考三态按钮（FR-03、FR-04），并对草稿区存量附件执行即时兼容性复检（FR-07）。

### BF-02：消息发送前门禁与多模态输入物化执行流程

**参与者与起止**：商家端、`apps/api`、`apps/agent-worker`、`@lingshu/model-runtime`；从点击发送消息开始，至主 LLM 开始流式回复或明确失败中止结束。

```mermaid
flowchart TD
    A[商家点击发送 POST /messages] --> B[最前置门禁 1: 积分余额只读预检]
    B -->|不足| B1[立即拦截并返回充值引导]
    B -->|通过| C[最前置门禁 2: 校验 fileIds 归属/模态/MIME/大小/时长]
    C -->|违规| C1[立即拦截并返回具体中文原因]
    C -->|通过| D[入队并派发至 agent-worker]
    D --> E[输入物化阶段 Input Materialization]
    E --> F{按附件类型与策略分流}
    F -->|纯文本/文字版Office/文字版PDF| G[零成本本地提取文本]
    F -->|NATIVE 模态| H[组装多模态 Content Part 直通]
    F -->|BRIDGE 图片/音频/扫描件PDF| I{查解析缓存?}
    I -->|命中| J[直接复用转写/识别结果 零扣费]
    I -->|未命中| K[推送 SSE 步骤轨进度并调桥接策略]
    K -->|成功| L[写入缓存并归因计费至本次 Run]
    K -->|失败| M[明确报错中止 Run 绝不瞎编]
    G --> N[按命中模型上下文窗口动态 Compaction]
    H --> N
    J --> N
    L --> N
    N --> O[透传 enableThinking 调用主 LLM 流式输出]
```

**流程说明**：`POST /messages` 严格执行「积分只读预检最前置 + 附件契约强校验」（FR-10、BR-04）；进入 `agent-worker` 后先完成输入物化（FR-05、FR-06、BR-05~BR-07），再基于真实上下文窗口计算 Compaction 水位并透传 `enableThinking`（FR-11、FR-12）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 后端 BFF、执行器或测试调用 `modelRuntime.resolveEffectiveCapabilities(profileKey)` | `profileKey`（路由策略键） | 1. 综合主策略的 `modalityPolicyJson`、`thinkingPolicy`、链内活跃模型的真实 `capabilities` / `thinkingMode` / `contextWindowTokens`，以及所绑 `BRIDGE` 辅助策略的启用状态与熔断器健康态，计算确定性 `EffectiveCapabilities`。<br>2. 结果写入带版本号的热缓存；运营在管理端变更策略/模型或熔断器状态翻转时自动刷新或短 TTL 失效（BR-01、BR-02）。 | 返回包含四模态有效模式（`OFF / NATIVE / BRIDGE / DEGRADED`）、允许 MIME 列表、单文件大小/时长上限、深度思考三态（`HIDDEN / LOCKED_ON / TOGGLEABLE`）、默认思考状态与有效上下文窗口的确定性契约对象。 | 承接 963 BR-07/BR-08 |
| FR-02 | 商家进入工作台、新建/切换会话或切换数字员工 | `GET /api/v1/merchant/workbench/capabilities?agentCode=...`（可选，缺省取默认总管家），携带租户鉴权态 | 1. 解析目标数字员工绑定的路由策略 `profileKey`，调用 FR-01 获取 `EffectiveCapabilities`。<br>2. 剥离所有内部技术字段（不返回 `profileKey`、底层模型名、厂商名、桥接策略键），仅下发面向工作台的脱敏能力契约（含中文降级提示）。<br>3. 支持在会话初始化/切换接口中附带或独立请求获取。 | 返回标准 `ApiResult<WorkbenchCapabilitiesDto>`，驱动前端工作台零硬编码渲染。 | FR-01, BR-03 |
| FR-03 | 工作台加载或刷新 `WorkbenchCapabilitiesDto` | 能力契约中的 `modalities`、`limits`、`thinkingControl` | 1. **统一附件入口**：输入框工具栏保留单一「附件」按钮，动态拼装文件选择器 `accept` 与拖拽/粘贴白名单；Hover/Popover 简明展示当前支持的类型与上限（如「支持图片、音频、文档 · 最多 10 个」）；若四模态全关则隐藏附件入口。<br>2. **三态深度思考按钮**：`HIDDEN` 时完全不渲染按钮；`LOCKED_ON` 时展示已激活锁定态（「深度思考已开启」不可点击关闭，Hover 说明「当前员工默认开启深度思考」）；`TOGGLEABLE` 时可自由切换开/关并同步发送态。 | 输入区控件与当前数字员工实时能力完全一致，无多余静态提示或硬编码规则。 | FR-02, UI-01 |
| FR-04 | 当前数字员工音频模态有效可用（`NATIVE` 或健康 `BRIDGE`）且商家点击工具栏独立麦克风按钮 | 浏览器麦克风权限、用户口述语音流 | 1. 在「附件」按钮旁展示独立麦克风图标按钮（音频不可用或降级时隐藏或置灰提示原因）。<br>2. 点击后请求麦克风权限并开始录音，输入区原地切换为紧凑录音条（显示实时等宽计时器 `00:12 / 05:00`、取消按钮、完成按钮），达到单段时长上限时自动停止并保留已录音频。<br>3. 点击「完成」后将录音编码为标准音频文件，复用既有预签名直传流程加入附件胶囊队列，商家可附带补充文字后一并发送（BR-08）。 | 生成音频附件并挂载至输入框胶囊区，后续执行与上传音频文件完全复用同一管线。 | FR-03, FR-09, UI-01 |
| FR-05 | `agent-worker` 执行携带 `fileIds` 的 Agent Run，位于首次调用主 LLM 之前 | 租户上下文、Run 信息、已校验通过的 `fileIds`、主策略 `EffectiveCapabilities` | 新增 **输入物化阶段（Input Materialization）**：<br>1. 批量拉取 `fileIds` 元信息与内容句柄，按策略与文件特征智能分流（BR-05）：<br>   - **零成本本地提取**：纯文本（`.txt/.md/.csv`）、文字版 Office（`.docx/.xlsx`）及可提取有效文字的文字版 PDF，直接复用本地解析提取文本上下文，**不触发 OCR 桥接也不额外扣费**。<br>   - **原生直通（`NATIVE`）**：将图片/音频/视频/文档组装为对应多模态 Content Part 直通主 LLM。<br>   - **策略桥接（`BRIDGE`）**：对音频调用所绑 `speech.asr` 策略，对图片调用所绑 `doc.ocr` 或 `vision` 策略，对扫描版 PDF（无有效文本层）调用所绑 `doc.ocr` 策略，将转写/识别结果作为结构化上下文注入本轮用户消息。<br>2. 任一附件桥接调用失败或超时时，立即明确报错并中止本轮 Run，绝不向主 LLM 喂空壳或误导模型瞎编（BR-07）。<br>3. 所有桥接调用的真实成本与积分消耗归因至本次 `Agent Run` 账单，并受单轮积分预算约束。 | 产出物化后的标准消息列表供主 LLM 消费，同时完成计费归因与结构化日志留痕。 | FR-01, FR-06, BR-05, BR-06, BR-07 |
| FR-06 | 输入物化阶段需要执行 `BRIDGE` 桥接（ASR / OCR / Vision） | `tenantId`、`fileId`、`bridgeStrategyVersion`（或策略指纹） | 1. **解析结果缓存**：先按 `tenantId + fileId + bridgeStrategyVersion` 查询物化缓存；命中时直接复用转写/识别文本，**零重复桥接调用、零重复扣费**；未命中时执行桥接并写回缓存（BR-06）。<br>2. **SSE 步骤轨实时进度**：触发桥接或命中缓存时，通过既有对话流竖向步骤轨推送阶段进度（如「正在识别语音内容…」→「已完成语音转写 · 1 分 20 秒」；缓存命中可秒级完成并标明「已复用历史识别结果」），不暴露底层策略键与技术堆栈。 | 多轮追问同一附件实现秒级响应与零重复扣费，用户可清晰感知预处理进度。 | FR-05, UI-02, BR-06 |
| FR-07 | 商家在草稿区已挂接附件后切换数字员工，或能力自省返回某模态处于 `DEGRADED`（桥接临时熔断） | 新数字员工的 `WorkbenchCapabilitiesDto`、当前草稿附件列表与思考开关态 | 1. **思考开关自动对齐**：切换数字员工时按新契约自动更新思考按钮状态（`LOCKED_ON` 强制切开、`HIDDEN` 切关、`TOGGLEABLE` 保持或回落默认值）。<br>2. **草稿附件兼容性防呆**：若草稿区已有附件超出新员工允许模态或上限，**不静默清空**，而是在该附件胶囊上以危险态描边/标红高亮并展示行内提示（如「当前员工暂不支持音频附件，请移除后再发送」），提供「一键移除不兼容附件」操作，移除前禁用发送按钮。<br>3. **桥接熔断降级提示**：某模态因桥接熔断暂时不可用时，附件提示面板内展示简洁暖橙状态说明（如「语音识别服务暂时繁忙，请稍后再试」），录音按钮置灰不可点。 | 切换员工与上游异常时零静默丢数据、零盲发报错，恢复路径原位可达。 | FR-02, FR-03, UI-01 |
| FR-08 | `agent-worker` 执行每轮主 LLM 调用前计算历史消息 Compaction 阈值 | 命中策略链模型的最小有效 `contextWindowTokens` | 根据策略链有效 `contextWindowTokens` 动态计算滚动摘要触发水位与历史保留预算（替代原硬编码 `24_000` Token），并设置安全上下界钳制（BR-09）。 | 长上下文模型可充分保留对话上下文，短上下文模型提前平稳压缩防超窗报错。 | FR-01, FR-11, BR-09 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-09 | 商家端上传工作台对话附件（`bizDomain: 'agent'`, `bizScene: 'chat_attachment'`） | 文件预签名请求（`fileName`、`mimeType`、`declaredSizeBytes`） | 原行为：仅允许 jpg/png/webp 图片与常见办公文档，统一上限 20MB。<br>本次行为：扩展 `chat_attachment` 文件场景策略，补齐音频（`audio/mpeg`、`audio/wav`、`audio/mp4`、`audio/x-m4a`、`audio/ogg`、`audio/webm`）与视频（`video/mp4`、`video/quicktime`、`video/webm`）MIME 白名单及对应单文件大小上限（详见第 8 节默认上限表），并与 `EffectiveCapabilities` 保持一致。 | 预签名与确认接口支持全模态附件安全入库与租户隔离校验。 | FR-03, FR-04 |
| FR-10 | 商家提交发送消息 `POST /api/v1/merchant/agent/sessions/:sessionId/messages` | `content`、`fileIds`、`thinkingMode` 等 | 原行为：未按模型能力校验 `fileIds` 模态兼容性，仅做基础格式与数量限制。<br>本次行为：严格执行**两段式最前置门禁**（BR-04）：<br>1. **积分余额只读预检最前置**（余额不足直接拦截，绝不先触发耗时物化或扣费）；<br>2. 校验所有 `fileIds` 均属当前租户且已确认，且每个文件的模态、MIME、大小及音频/视频时长（如有元信息）全部符合当前数字员工 `EffectiveCapabilities`；同时校验/归一化 `thinkingMode`（策略为 `off` 时强制关闭、`always_on` 时强制开启）。 | 彻底防绕过前端提交非法附件或非法思考开关，报错明确可恢复。 | FR-01, FR-05, BR-04 |
| FR-11 | `agent-runtime` 触发历史滚动压缩（`compactHistoryIfNeeded`） | 会话历史、`EffectiveCapabilities.effectiveContextWindowTokens` | 原行为：`maxHistoryTokens` 硬编码默认 `24_000`。<br>本次行为：改为消费 FR-08 提供的动态预算水位；未传入时才回落保守默认值，并保留既有 `coveredUntilSeq` 与 Compaction 计费归因行为。 | Compaction 行为随不同模型窗口大小自适应，向后兼容既有会话格式 v4。 | FR-08, BR-09 |
| FR-12 | `agent-runtime` 通过 `model-runtime.adapter.ts` 调用主 LLM 流式对话 | 会话请求的 `thinkingMode` 与策略 `thinkingPolicy` | 原行为：仅透传 `reasoningEffort`，未传递 `enableThinking` 布尔开关，导致 `toggleable` 模型无法按商家开关准确启停深度思考。<br>本次行为：根据策略 `thinkingPolicy` 与用户选择的 `thinkingMode` 计算最终 `enableThinking: boolean`（`always_on` → `true`、`off` → `false`、`user_controlled` → 按用户开关），完整透传给 `modelRuntime.chat.stream`，并正确消费流式 `reasoning-delta` 至工作台思考折叠区（对齐 964 思考体验）。 | 商家端深度思考开关与底层模型思考输出端到端严格一致。 | FR-01, FR-03, BR-10 |

## 5. UI 视觉与交互（按需）

### UI-01：商家端工作台输入区（动态附件、一键录音与三态深度思考）

**设计依据与原型**：
- 静态高保真交互原型：[spec/prototype/index.html](prototype/index.html)（直接复用项目原型基线 `mai-specs/_ui/base.css`，支持 `file://` 打开并切换全部状态）
- 视觉与交互规范：`.agents/skills/lingshu-ui-ux/SKILL.md`、`docs/design/lingshu-design-v4.html`、`.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`
- 复用组件约束：全部交互控件经 `@lingshu/ui` 封装复用（`AiChatComposer`、`LocalFilePicker`、`Button`、`Tooltip`、`InlineCallout`、`StatusBadge`，新增轻量音频录制控件沉入 `@lingshu/ui` 并登记画廊 `registry.ts`），业务层严禁使用原生 `<button>` / `<input>` / `<textarea>`，严禁紫粉系色值，工作台严禁唤起 `Drawer`。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 工具栏「附件」按钮与悬浮提示 | 变更 | 单一入口保持简洁；点击拉起按当前契约动态生成的 `accept` 文件选择框；Hover/聚焦展示轻量提示卡，列出当前已启用的模态类型及单文件上限（不展示任何内部模型名或策略键）；若某模态处于 `DEGRADED`，在提示卡内用暖橙胶囊标明「暂时繁忙」；四模态全关时隐藏按钮。 | FR-03, FR-07 |
| 工具栏独立「语音录制」麦克风按钮与录音条 | 新增 | 仅当音频模态可用时紧邻「附件」按钮展示；点击后若未授权则触发浏览器权限申请；授权后输入区底部原地切换为紧凑录音条（脉动蓝点 + 等宽计时 `00:12 / 05:00` + 「取消」次按钮 + 「完成」主按钮），动效 ≤ 300ms 且尊重 `prefers-reduced-motion`；完成后自动上传并生成音频胶囊。音频处于 `DEGRADED` 时按钮置灰并附 Hover 原因。 | FR-04, FR-07 |
| 附件胶囊区（含不兼容标红防呆态） | 变更 | 新增音频/视频胶囊图标与时长/大小辅助信息；切换数字员工后若存在不兼容附件，该胶囊切换为危险态红框 + 警示标记，并在胶囊区上方展示一行紧凑 `InlineCallout`（含「一键移除不兼容附件」动作），移除前禁用发送按钮。 | FR-03, FR-07 |
| 工具栏「深度思考」三态按钮 | 变更 | 根据 `thinkingControl` 三态渲染：<br>1. `HIDDEN`：完全不渲染；<br>2. `LOCKED_ON`：渲染为品牌浅蓝选中锁定态（带小锁图标，文案「深度思考已开启」，不可点击取消，Hover 提示原因）；<br>3. `TOGGLEABLE`：可点击在开启/关闭间切换，保持 `aria-pressed` 无障碍状态。 | FR-03, FR-12 |

**状态与反馈**：
- **默认态**：按当前数字员工能力渲染对应控件，无冗余引导语。
- **录音权限被拒态**：不崩页、不弹窗打断，Toast 提示「未获取到麦克风权限，请在浏览器地址栏允许访问后重试，或直接上传音频文件」。
- **单文件超限/格式不支持态**：前端即时拦截不发起预签名请求，Toast 给出具体原因与允许范围（如「语音文件「访谈.mp3」超过 25MB 限制」）。
- **桥接降级态**：对应模态在提示卡标为暖橙「暂时繁忙」，后端同步拦截绕过请求。
- **积分不足态**：点击发送后由后端最前置门禁即时拦截，原位展示错误原因与「前往充值」引导（不清空用户已输入文本与已上传附件）。

### UI-02：对话流竖向步骤轨（附件预处理进度与失败恢复）

**设计依据与原型**：同 [spec/prototype/index.html](prototype/index.html)（切换「预处理进行中 / 缓存命中 / 桥接失败」状态），严格遵循 `a2ui-patterns.md` 竖向步骤轨与「工作台五类预置动作」契约（无需新增第 6 类动作，重试/续聊复走既有交互，零抽屉）。

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 对话流竖向步骤轨 — 附件预处理节点 | 新增 | 位于 AI 回复正文之前、与现有步骤轨自然衔接：<br>1. **处理中**：脉动蓝点 + 主标题「正在识别语音内容…」或「正在识别扫描文档…」+ 副说明显示人类可读文件名（绝不展示 `fileId`）；<br>2. **已完成**：绿点 + 「已完成语音转写 · 1 分 20 秒」或「已完成文档识别 · 6 页」，命中缓存时标明「已复用历史识别结果」；<br>3. **处理失败**：红点 + 简洁中文失败原因 + 原位恢复按钮（「重试发送」）。 | FR-05, FR-06 |

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **能力自省确定性口径**：四模态最终态由主策略 `modalityPolicyJson` 与实时健康态共同决定：`OFF` → `OFF`；`NATIVE` 且主链存在活跃可用节点 → `NATIVE`；`BRIDGE` 且所绑辅助策略为 `ACTIVE`、链非空且未全链熔断 → `BRIDGE`；若 `BRIDGE` 所绑辅助策略停用或全链熔断 → `DEGRADED`（并附中文不可用原因）。 | FR-01 |
| BR-02 | **思考控制三态映射规则**：严格沿用 963 `thinkingPolicy`：`off` → `HIDDEN`（默认关）；`always_on` → `LOCKED_ON`（强制开）；`user_controlled` → `TOGGLEABLE`（默认关，用户可手动开启；历史会话若上次开启则可保持）。 | FR-01, FR-03, FR-12 |
| BR-03 | **对外契约去内部信息脱敏**：下发给商家端的 `WorkbenchCapabilitiesDto` 严禁包含 `profileKey`、模型 `modelKey`、厂商名、桥接策略键或内部错误堆栈；文件展示一律以人类可读 `fileName` 为主，不向用户裸露 `fileId`。 | FR-02, UI-02 |
| BR-04 | **逾额预检最前置与后端防绕过**：`POST /messages` 入口检查顺序严格固定为：① 租户与权限校验 → ② **积分余额只读预检（最前置）** → ③ `fileIds` 租户归属/已确认状态/模态/MIME/大小/时长契约校验 + `thinkingMode` 合法性归一化 → ④ 落库与派发 Worker。任一步失败立即返回明确业务错误，不进入物化与扣费。 | FR-10 |
| BR-05 | **BRIDGE 文档智能分流规则**：当 `document` 为 `BRIDGE`（绑定 `doc.ocr`）时，仅对扫描版 PDF（文本提取有效字符密度低于阈值）调用 `doc.ocr` 桥接；纯文本（`.txt/.md/.csv`）、文字版 Office（`.docx/.xlsx`）及文字版 PDF 优先走零成本本地提取，不触发 OCR 计费。当 `image` 为 `BRIDGE` 时，按所绑辅助策略能力调用 `doc.ocr` 或 `vision` 生成结构化图片描述/文字内容。 | FR-05 |
| BR-06 | **解析结果缓存与租户强隔离**：BRIDGE 解析缓存键必须强制绑定 `tenantId + fileId + bridgeStrategyVersion`（跨租户绝对隔离，禁止共享）；当运营变更桥接策略版本时自动失效重算；同一文件在缓存有效期内多轮追问直接复用结果，零重复调用、零重复扣费。 | FR-06 |
| BR-07 | **桥接失败严格中止不瞎编**：输入物化阶段若任一附件的 `BRIDGE` 调用超时或失败（含重试耗尽），必须标记该步骤失败并中止本次 Agent Run，返回清晰中文错误与重试指引，严禁忽略附件继续调用主 LLM 编造回答。 | FR-05, UI-02 |
| BR-08 | **浏览器端录音安全与时长约束**：单段录音默认上限 5 分钟（受当前策略音频时长上限进一步钳制，取较小值），单文件大小不超过音频上限；离开页面或取消录音时必须立即释放浏览器麦克风 MediaStream 轨道，避免红点常亮。 | FR-04 |
| BR-09 | **动态上下文窗口 Compaction 规则**：取当前策略生效链内活跃模型的最小 `contextWindowTokens` 作为安全窗口基线，按比例（如 65%–70% 预留系统提示、工具定义与输出空间）动态计算 Compaction 触发水位，并设安全下限（如 16,000 Token）与上限钳制，确保既有会话平滑演进。 | FR-08, FR-11 |
| BR-10 | **单多店与角色权限一致性**：能力自省与多模态上传沿用 `workspace.chat` 权限，老板/店长/运营体验一致；单店模式下不额外暴露门店维度，多店切换门店时沿用既有会话重置规则并自动对齐当前数字员工能力。 | FR-02, FR-07 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | 能力自省接口 `GET /workbench/capabilities` 命中热缓存时 P95 响应时间 ≤ 50ms，不额外增加主库慢查询。 | 本地真机 PG + Redis 压测或集成验证 |
| NFR-02 | 语音/扫描件物化缓存命中时，输入物化阶段耗时 ≤ 100ms 且计费流水为 0 条新增桥接扣费记录。 | 真机 PG + Redis 集成测试核对账单与耗时 |
| NFR-03 | 全链路严格多租户隔离：附件读取、物化缓存读写、计费归因均强制显式传入必填 `tenantId`，跨租户引用 `fileId` 一律返回 `404`。 | 静态门禁 `pnpm check:constraints` + 真机跨租户隔离单测 |
| NFR-04 | 计费精确与幂等：所有桥接调用均带 `idempotencyKey` 并以整数积分记账，归因至对应 `runId`，重复投递不双扣。 | 真机集成测试验证幂等与账本一致性 |
| NFR-05 | 前端可访问性与设计门禁：零紫色、零原生表单控件、工作台零抽屉、键盘全流程可操作（含录音与思考按钮 `aria-pressed` / `aria-label`），通过 `pnpm check:constraints`（U1–U5、U7/U8）及 `web-design-guidelines` 离线逐行审计（P0/P1 清零）。 | 静态约束门禁 + 逐行审计报告 |

## 7. 范围与边界（Scope）

- **包含**：
  - `@lingshu/model-runtime` 有效能力自省引擎 `resolveEffectiveCapabilities(profileKey)` 与热缓存失效机制（FR-01）。
  - 商家端能力契约接口 `GET /api/v1/merchant/workbench/capabilities` 与脱敏 DTO（FR-02）。
  - 商家端工作台输入框按能力契约动态渲染统一附件入口、浏览器端一键录音直传、三态深度思考按钮、切员工草稿附件防呆与熔断降级提示（FR-03、FR-04、FR-07）。
  - `chat_attachment` 场景白名单扩展支持音视频，及 `POST /messages` 最前置积分预检 + 模态契约强校验（FR-09、FR-10）。
  - `agent-worker` 输入物化管线（原生直通 + 智能分流桥接 + 解析缓存 + SSE 步骤轨进度 + 失败中止 + 计费归因）（FR-05、FR-06）。
  - `agent-runtime` 动态上下文窗口 Compaction 水位计算与 `enableThinking` 全链路透传（FR-08、FR-11、FR-12）。
- **不包含**：
  - 实时双向语音通话（WebRTC / Realtime Voice 全双工流式对讲，留待后续独立 Feature）。
  - 视频模态的抽帧/转写桥接（963 契约已明确 `video` 仅支持 `OFF` 或 `NATIVE`，禁止 `BRIDGE`）。
  - 桌面端（`apps/desktop-agent`）独立录音采集改造（本期仅覆盖 `apps/web-merchant` 浏览器端）。
  - 管理端策略配置页面二次改造（963 已交付）。
- **依赖**：
  - **已就绪**：Feature 963（`Phase: done`）已交付 `modalityPolicyJson`、`thinkingPolicy`、`computeEffectiveProfileCapabilities` 及 `speech.asr` / `doc.ocr` 驱动能力。
  - **协同对齐**：Feature 964（深度思考展示体验）共享 `enableThinking` 与 `reasoning-delta` 消费口径。

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 静态高保真原型 | [spec/prototype/index.html](prototype/index.html) | UI-01、UI-02 交互与状态评审 | 已生成（静态演示） |
| RES-02 | 设计规范真源 | `docs/design/lingshu-design-v4.html`、`.agents/skills/lingshu-ui-ux/SKILL.md` | 视觉 Token、零紫色、步骤轨与文案约束 | 已核验 |
| RES-03 | 原型公共样式 | `mai-specs/_ui/base.css`、`mai-specs/_ui/PROTOTYPE_BASELINE.md` | 复用项目静态原型样式基线 | 已核验 |
| RES-04 | 963 契约源码 | `packages/shared/src/model-policy-contract.ts` | 模态策略与思考策略 SSOT 复用 | 已核验 |

### 最终文案（按需）

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 输入框「附件」按钮 Hover 提示标题 | `当前支持的文件类型` | 固定文案；下方逐行展示已启用模态与上限 |
| COPY-02 | 附件提示卡 — 模态支持行 | `图片（jpg/png/webp · ≤ 10MB）` / `音频（mp3/wav/m4a/ogg · ≤ 25MB，≤ 5 分钟）` / `视频（mp4/mov/webm · ≤ 50MB，≤ 2 分钟）` / `文档（pdf/docx/xlsx/csv/md/txt · ≤ 20MB）` | 仅展示当前契约允许的模态，数值取契约下发值（等宽数字） |
| COPY-03 | 附件提示卡 — 桥接临时降级标签 | `{模态名称}识别暂时繁忙，请稍后再试` | `{模态名称}` 为「语音」「图片」「文档」 |
| COPY-04 | 深度思考按钮 — 锁定常开态 | `深度思考已开启` | Hover 提示：`当前数字员工默认开启深度思考` |
| COPY-05 | 深度思考按钮 — 可切换态 | `深度思考` | 开启时按钮呈选中态，无额外冗余文案 |
| COPY-06 | 录音按钮 Hover / 录音中状态 | Hover：`语音输入`；录音条计时：`{mm:ss} / {maxMm:ss}`；动作：`取消` / `完成` | 等宽数字；达上限自动停止并提示「已达单段录音时长上限，已自动保存」 |
| COPY-07 | 录音麦克风权限被拒 Toast | `未获取到麦克风权限，请在浏览器地址栏允许访问后重试，或直接上传音频文件` | 固定文案 |
| COPY-08 | 切换员工后草稿附件不兼容提示 | `当前数字员工暂不支持部分已选附件，移除后即可发送`；动作按钮：`一键移除不兼容附件` | 不兼容胶囊以红框高亮，Hover 说明具体原因 |
| COPY-09 | 步骤轨 — 预处理进行中 | `正在识别语音内容…` / `正在识别图片内容…` / `正在识别扫描文档…` | 副行展示人类可读 `fileName` |
| COPY-10 | 步骤轨 — 预处理完成 | `已完成语音转写 · {时长}` / `已完成图片识别` / `已完成文档识别 · {页数} 页` | 缓存命中时末尾附加 `· 已复用历史识别结果` |
| COPY-11 | 步骤轨 — 预处理失败 | `{模态名称}识别失败：{原因}`；动作按钮：`重试发送` | 原因使用可读中文，绝不展示技术堆栈 |

### 业务枚举与预置数据（按需）

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `EffectiveModalityStatus` | `OFF` / `NATIVE` / `BRIDGE` / `DEGRADED` | 关闭 / 原生支持 / 桥接支持 / 暂时不可用 | `DEGRADED` 仅在桥接辅助策略停用或全链熔断时出现 |
| `WorkbenchThinkingControl` | `HIDDEN` / `LOCKED_ON` / `TOGGLEABLE` | 隐藏 / 锁定常开 / 可自由切换 | 严格由 `thinkingPolicy` 映射（BR-02） |
| `chat_attachment` 默认单模态上限（未配置覆写时） | 图片 `10MB`；音频 `25MB / 300s`；视频 `50MB / 120s`；文档 `20MB`；单条消息最多 `10` 个附件 | 默认安全上限 | 与 `file-scene-policy.registry.ts` 及 `WorkbenchCapabilitiesDto` 保持单一真源 |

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
- **When**：请求 `GET /api/v1/merchant/workbench/capabilities?agentCode=...`。
- **Then**：返回 `200` 及完整 `WorkbenchCapabilitiesDto`，响应体中不含 `profileKey`、`modelKey`、厂商标识或桥接策略键。
- **验证方式**：`apps/api` 真机集成测试断言响应 Schema 与脱敏字段黑名单。

### AC-03：工作台输入区按能力契约动态渲染与三态深度思考
**关联**：FR-03, UI-01, BR-02
- **Given**：分别将数字员工策略设为 `thinkingPolicy=off`、`always_on`、`user_controlled`，并组合开关四模态。
- **When**：商家打开工作台查看输入区与附件提示卡。
- **Then**：① `off` 时无深度思考按钮、`always_on` 时展示不可关闭的「深度思考已开启」、`user_controlled` 时可自由切换；② 文件选择 `accept` 与提示卡文案严格匹配启用模态；③ 四模态全关时隐藏附件按钮。
- **验证方式**：前端组件单测 + 静态原型对照验收。

### AC-04：浏览器端一键录音直传与权限异常恢复
**关联**：FR-04, FR-09, UI-01, BR-08
- **Given**：当前数字员工音频模态可用（`NATIVE` 或 `BRIDGE`）。
- **When**：① 点击麦克风按钮录音 5 秒后点击「完成」；② 模拟浏览器拒绝麦克风权限。
- **Then**：① 录音条正确显示等宽计时，完成后自动上传并在胶囊区生成音频附件，取消/结束后麦克风流立即释放；② 拒权时给出 COPY-07 提示且不阻塞普通文件上传。
- **验证方式**：前端组件交互测试（mock MediaRecorder）+ 人工浏览器验收。

### AC-05：切换数字员工时的草稿附件防呆与一键清理
**关联**：FR-07, UI-01
- **Given**：草稿区已上传 1 个音频附件与 1 张图片附件，当前数字员工支持图+音。
- **When**：商家切换到仅支持图片的数字员工。
- **Then**：① 深度思考按钮自动按新员工契约同步；② 音频附件不被静默删除，而是标红高亮并弹出不兼容提示条，发送按钮禁用；③ 点击「一键移除不兼容附件」后仅移除音频附件、保留图片附件，发送按钮恢复可用。
- **验证方式**：前端组件单测 + 人工交互验收。

### AC-06：消息入口两段式最前置门禁（防绕过前端与余额优先）
**关联**：FR-10, BR-04, NFR-03
- **Given**：① 租户积分余额为 0；② 租户余额充足但绕过前端直接向仅支持纯文本的数字员工提交含视频 `fileId` 的 `POST /messages`；③ 提交其他租户的 `fileId`。
- **When**：分别发起 `POST /api/v1/merchant/agent/sessions/:sessionId/messages`。
- **Then**：① 余额为 0 时在模态校验与物化之前即被拦截返回积分不足错误；② 非法视频附件返回明确中文模态不支持错误；③ 跨租户 `fileId` 返回 `404`。
- **验证方式**：`apps/api` 真机 PG + Redis 集成测试。

### AC-07：输入物化智能分流（本地零成本提取 vs 原生直通 vs 桥接）
**关联**：FR-05, BR-05
- **Given**：策略配置 `image=NATIVE`、`audio=BRIDGE(speech.asr)`、`document=BRIDGE(doc.ocr)`。
- **When**：单条消息同时附带 1 张图片、1 段音频、1 份文字版 `.docx` 和 1 份扫描版 `.pdf`。
- **Then**：① 图片直通为主 LLM 的视觉 Content Part；② 文字版 `.docx` 走零成本本地提取，不调用 `doc.ocr`、不产生 OCR 扣费；③ 音频调用 `speech.asr`、扫描版 `.pdf` 调用 `doc.ocr`，二者消耗均归因至本次 `runId` 账单。
- **验证方式**：`apps/agent-worker` 真机集成测试核对调用链与账单明细。

### AC-08：桥接解析缓存命中实现多轮追问零重复扣费
**关联**：FR-06, BR-06, NFR-02, NFR-04
- **Given**：第 1 轮对话已上传音频 `F1` 并完成 `speech.asr` 转写与计费。
- **When**：同租户第 2 轮追问继续引用 `F1`；随后模拟运营升级桥接策略版本后第 3 轮再次引用 `F1`。
- **Then**：第 2 轮直接命中缓存，耗时 ≤ 100ms、无新增 ASR 调用与扣费记录，步骤轨标明复用历史识别结果；第 3 轮因策略版本变更重新转写并更新缓存；跨租户无法命中该缓存。
- **验证方式**：`apps/agent-worker` 真机 PG + Redis 集成测试。

### AC-09：SSE 步骤轨实时进度与桥接失败严格中止
**关联**：FR-05, FR-06, UI-02, BR-07
- **Given**：提交携带音频附件的消息触发 `BRIDGE` 转写；分别测试正常完成与模拟 ASR 服务持续报错。
- **When**：订阅会话 SSE 流。
- **Then**：① 正常时步骤轨依次推送「正在识别语音内容…」→「已完成语音转写 · …」，随后流式输出主回复；② 失败时步骤轨标红展示中文失败原因与「重试发送」按钮，Run 明确终止且未调用主 LLM 编造回答。
- **验证方式**：SSE 集成测试 + 前端步骤轨组件单测。

### AC-10：动态上下文窗口 Compaction 与 `enableThinking` 全链路透传
**关联**：FR-08, FR-11, FR-12, BR-09
- **Given**：分别绑定 `32K` 与 `200K` 上下文窗口的模型，且策略 `thinkingPolicy=user_controlled`。
- **When**：商家分别在关闭/开启「深度思考」状态下发送长上下文对话。
- **Then**：① Compaction 触发阈值随 `32K` / `200K` 动态调整而非固定 `24_000`；② `modelRuntime.chat.stream` 准确收到 `enableThinking: false / true`，开启时流式 `reasoning-delta` 正常渲染至工作台思考区。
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
