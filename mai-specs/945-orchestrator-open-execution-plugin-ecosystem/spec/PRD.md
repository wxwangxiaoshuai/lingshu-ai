# PRD：AI 总管家开放式执行插件生态（Phase 4A：联网搜索与 AIGC 异步媒资）

> 状态：待评审 | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：[BRIEF.md](../BRIEF.md) & 2026-12-17 Stage 0 对齐结论

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 经 948（Phase 1 插件底座）、947（Phase 2 全域系统写操作包）与 946（Phase 3 主动托管），AI 总管家已能完整操作灵枢系统内部能力，但面对真实经营场景仍缺少“向外部世界获取实时信息”与“生成可直接落地的图片/视频/语音素材”两类高频开放式动手能力。
  - 代码底座已具备低成本交付条件：`@lingshu/capability-hub`（969）已沉淀防 DNS Rebinding 的 `ssrf-fetch` 与 `ToolPlane` 计费门禁；`@lingshu/agent-runtime`（962/977）已实现 `HandsDispatchPort` 与支持 `image / video / asr / tts` 的 `createModelAsyncHandsAdapter`；而代码/报表沙箱（`SandboxExecutorPort` 仅有空契约）与桌面端 WSS 指纹浏览器（`apps/desktop-agent/src` 尚未初始化）体量显著更大，适合独立分期。
- **目标**：
  1. **沉淀开放式执行插件规范**：复用 948 `SystemCapabilityPack`（同步）与 962 `HandsDispatchPort`（异步）双轨契约，建立统一的权限/套餐裁剪、余额前置预检、合规拦截与 A2UI 成果渲染范式。
  2. **交付 `open_web` 通用联网搜索与网页读取闭环**：让总管家与对话模型路由解耦，开箱即用检索实时商业资讯、读取指定网页正文，并在工作台提供轻量「联网搜索」开关芯片与可折叠「参考来源」溯源条；垂直/行业搜索继续由 969 MCP 连接器生态承接。
  3. **交付 `open_media` AIGC 异步媒资生成闭环**：复用 `createModelAsyncHandsAdapter` 暴露文生图/图生图、视频生成、语音合成能力，采用「生图/语音 L1 自动 + 生视频 L2 原位确认」分级策略，在对话流内原位展示生成进度、支持取消退费与成品预览/下载/续聊。
  4. **明确 Phase 4B（沙箱）与 Phase 4C（桌面端 WSS）边界**：在本 PRD 中划清接口与分期拆分边界，避免范围膨胀。
- **成功指标**：
  - 通用联网搜索与网页读取不绑定任何特定 LLM 厂商，主备模型切换/熔断切备后联网能力 100% 可用。
  - AIGC 异步任务提交后立即释放 `agent-worker` 并发槽（`WAITING(ASYNC_TOOL_HANDS)`），上游失败或用户取消时 100% 释放预冻结积分（零净扣）。
  - 商家端工作台所有新增交互 100% 收口在五类 A2UI 动作契约内，零抽屉、零紫色、零裸露内部 ID/枚举。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 老板 / 店长 / 运营 | 筹备节日营销、调研竞品或查行业政策 | 作为商家，我希望总管家在需要时自动（或由我开启开关后优先）上网搜索最新资讯并附上清晰来源，以便我核实信息真伪并快速做决策。 | FR-01, FR-03, FR-04 |
| US-02 | 老板 / 店长 / 运营 | 发送一篇外部文章/活动链接让总管家提炼要点 | 作为商家，我希望直接发链接让总管家安全读取网页正文并总结成门店可执行方案，而不必手工复制粘贴全文。 | FR-02, FR-04 |
| US-03 | 店长 / 运营 | 需要配图发小红书、朋友圈或门店海报 | 作为商家，我希望在对话里直接让总管家生成宣传图或语音口播，生成期间不卡住我做别的事，完成后直接预览、下载或继续让它配文案。 | FR-05, FR-07, FR-08 |
| US-04 | 老板 / 店长 | 需要生成高消耗的短视频宣传素材 | 作为商家，我希望生成视频前先在对话流里看清画面比例、时长和预计消耗积分，确认后再扣分启动，防止误触造成高额消耗。 | FR-06, FR-07, FR-08 |
| US-05 | 老板 / 店长 / 运营 | 生成中途发现提示词写偏或不想等了 | 作为商家，我希望在媒资生成卡片上直接点「取消生成」，及时止损并退回冻结积分。 | FR-08 |
| US-06 | 老板 / 平台运营 | 租户积分不足、套餐未开放或定时无人值守巡检运行 | 作为商家/系统管理员，我希望余额不足时在派发前就被拦截并给出充值引导，且定时巡检只能只读联网而不会在无人值守时偷偷烧分生成视频。 | FR-09, FR-10 |

## 3. 总体业务流程

### BF-01：通用联网搜索与网页读取闭环（同步 ToolPack）

**参与者与起止**：商家（或 946 无人值守巡检）发起消息 → 总管家判断是否联网 → 执行 `web_search` / `web_fetch` → 输出正文与「参考来源」胶囊结束。

```mermaid
flowchart LR
    A["用户输入消息 + 联网模式(AUTO/ON/OFF)"] --> B{"联网模式与权限/套餐检查"}
    B -->|OFF 或无权限| C["禁用 open_web 工具, 正常推理"]
    B -->|AUTO / ON| D["按需或优先调用 web_search / web_fetch"]
    D --> E{"最前置余额与 SSRF/配额校验"}
    E -->|余额不足| F["原位展示积分不足引导卡, 不调外部"]
    E -->|SSRF 拦截/抓取失败| G["返回结构化可读失败说明, 模型优雅降级"]
    E -->|通过| H["执行搜索/抓取 + 扣减积分 + 注入防注入隔离包裹"]
    H --> I["流式输出正文(内联角标) + 底部折叠参考来源胶囊"]
```

**流程说明**：
- 输入框「联网搜索」芯片默认 `AUTO`（自动按需）；用户切换为 `ON` 时，服务端向本轮上下文注入优先联网提示并放行 `open_web`；切换为 `OFF` 时，本轮从可用工具集中裁剪 `web_search` 与 `web_fetch`（FR-01、FR-03）。
- 每次外部搜索调用前必须先做只读余额预检，通过后预冻结并实扣；外部接口明确失败或超时则释放冻结，零净扣（BR-02、BR-05）。
- `web_fetch` 强制走 `@lingshu/capability-hub` 的 `ssrf-fetch` 防护（封禁内网 IP、防 DNS Rebinding、1MB 响应截断），抽取纯正文 Markdown 并套入 Prompt Injection 隔离边界（FR-02、BR-03）。

### BF-02：AIGC 异步媒资生成闭环（异步 Hands）

**参与者与起止**：商家提出生图/生视频/语音合成需求 → 总管家准备参数 → 余额与合规最前置预检 → L1 直接派发或 L2 原位确认 → 异步生成（释放 Worker）→ 终态唤醒并原位渲染成品卡结束。

```mermaid
flowchart LR
    A["用户发起生图/生视频/语音合成"] --> B["最前置检查: 套餐/权限 + 余额预检 + 提示词合规"]
    B -->|不通过| C["原位阻断提示(充值/合规修改), 不建审批不派发"]
    B -->|通过| D{"媒资类型与 HITL 分级"}
    D -->|生图 / 语音合成 L1| E["直接调用 ModelAsyncHandsAdapter 派发任务"]
    D -->|生视频 L2| F["弹出媒资生成确认卡(比例/时长/预估积分)"]
    F -->|用户驳回| G["原地收敛为已取消, 零扣费"]
    F -->|用户确认| E
    E --> H["Turn 进入 WAITING(ASYNC_TOOL_HANDS), 渲染生成中卡片"]
    H -->|用户点取消| I["调用 cancelExecution 释放 Hold, 卡片切已取消"]
    H -->|上游终态回调| J{"生成结果"}
    J -->|成功| K["自动转存 COS, 卡片原位切换高清成品预览/下载/续聊"]
    J -->|失败/超时| L["释放 Hold 零净扣, 卡片切失败态并提供重试"]
```

**流程说明**：
- 余额预检与提示词合规校验位于最前置（铁律 #8），绝不先弹 L2 确认卡等用户点击后才报余额不足或提示词违规（FR-05、FR-06、BR-02）。
- 任务派发复用 962 `createModelAsyncHandsAdapter` 与 `AGENT_HANDS_EXECUTION` 回调链路，由 `model_async_jobs` 托管计费 Hold（`billingHoldId: null` 防双扣/交叉释放），支持跨 Worker 恢复与刷新回放（FR-07、FR-08、BR-06）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 商家开启联网（`AUTO` 或 `ON`）且总管家判断需获取外部实时信息 | 搜索查询词 `query`、可选时效筛选 `freshness`（如近一天/近一周/近一月/不限）、返回条数 `limit`（1–10，默认 5） | 通过 `open_web` 能力包的 `web_search` 工具调用可插拔 `WebSearchProviderPort`（首期内置博查 Bocha 与 `mock` 适配器），前置完成余额预检与计费 Hold，将结果归一化为标准引用结构返回给模型并同步发射 `web_sources` 溯源卡片数据 | 模型获得结构化搜索结果；对话流底部渲染折叠态「参考来源（N）」胶囊；计费按独立 `MeterKey` 精确入账 | US-01, BR-01, BR-02, BR-04 |
| FR-02 | 商家粘贴网页 URL 或总管家需深读搜索结果中的特定页面 | 目标 `url`（仅允许 `http://` / `https://`）、可选抽取上限 `maxChars`（默认 8000，上限 16000） | 通过 `open_web` 的 `web_fetch` 工具，经 `@lingshu/capability-hub` `ssrf-fetch` 拉取页面（内网 IP 封禁、防 DNS Rebinding、最多 3 跳重定向、1MB 字节硬截断），将 HTML 清洗为精简正文 Markdown 并附加标题/域名元数据，包裹在外部内容隔离边界中返回模型 | 模型读取网页核心正文并回答；若遇反爬/超时/非文本/SSRF 拦截，返回去研发化中文原因供模型优雅告知用户 | US-02, BR-03 |
| FR-03 | 商家在工作台输入框准备发送消息 | 点击「联网搜索」开关芯片（支持 `AUTO` 自动 / `ON` 强制优先联网 / `OFF` 关闭） | 遵循工作台「深度思考」同源设计，输入框左下角新增轻量「联网搜索」开关芯片；消息发送接口（`POST /messages`）接收 `webSearchMode` 参数并透传至本轮执行上下文；无套餐权限或平台未启用搜索渠道时置灰禁用并给出原因提示 | 当前会话草稿记住用户选择；`OFF` 时强制裁剪 `open_web` 工具；`ON` 时提示模型优先检索外部信息 | US-01, UI-01 |
| FR-04 | 本轮对话调用了 `web_search` 或 `web_fetch` 并获得有效外部来源 | 标准化来源列表（`title`, `url`, `siteName`, `snippet`, `publishedAt?`） | 在总管家回复正文下方渲染 `web_sources` A2UI 溯源块（默认折叠为紧凑胶囊「参考来源 · N 篇」）；展开后以清爽白底列表展示站点名、标题、摘要、发布日期与安全外链（仅 `http:`/`https:`，`rel="noopener noreferrer"`），并支持一键复制链接 | 商家可随时核对信息出处，不打断主阅读流；刷新会话后可完整回放溯源列表 | US-01, US-02, UI-02 |
| FR-05 | 商家在对话流提出生图（文生图/图生图）或语音合成需求 | 提示词/播报文本、可选画幅比例（`1:1` / `3:4` / `4:3` / `9:16` / `16:9`）、参考图 `fileId`（复用对话附件）、音色/语速等参数 | `open_media` 能力包暴露 `media_generate_image` 与 `media_generate_speech` 工具；最前置执行权限/套餐、余额预检与广告法/敏感词合规检查；通过后按 **L1 自动执行**直接经 `createModelAsyncHandsAdapter` 派发 `MODEL_ASYNC` 异步作业 | 立即返回异步派发标记，Turn 进入 `WAITING(ASYNC_TOOL_HANDS)`，工作台原位渲染「生成中」状态卡 | US-03, BR-02, BR-06 |
| FR-06 | 商家在对话流提出短视频生成需求 | 提示词、可选首帧/参考图 `fileId`、画面比例、时长（如 5s/10s）、清晰度（`480p`/`720p`/`1080p`）、是否生成配音 | `open_media` 能力包暴露 `media_generate_video` 工具；最前置执行权限/套餐、余额预检与提示词合规检查；通过后按 **L2 需确认**挂起并弹出 `media_confirm` 确认卡，清晰展示参数摘要、预计耗时与预估积分；用户点击「确认并开始生成」后经 `HITL_DECISION` 派发 `MODEL_ASYNC` 异步作业 | 防止高消耗误触；用户确认后同卡原地切换为「生成中」状态，驳回则原地收敛为「已取消」且零扣费 | US-04, UI-03, BR-06, BR-07 |
| FR-07 | 异步媒资作业进入终态（成功/失败/超时） | `model_async_jobs` 终态回调信号（复用 962 `AGENT_HANDS_EXECUTION`） | 唤醒挂起 Turn，将 COS 持久化产物信息（`fileId`、类型、分辨率/时长、实扣积分、受控预览链接）写入卡片模型；成功时卡片原位morph为成品预览卡（支持居中 `Modal` 大图/视频播放、下载、一键「再生成」或「配营销文案」续聊）；失败或超时时自动释放 Hold 并展示可读失败原因与「重试」动作 | 商家无需停留等待，切走回来或刷新页面均可看到最新状态与成品；失败零净扣 | US-03, US-04, UI-03, BR-06 |
| FR-08 | 商家在媒资「生成中」卡片点击「取消生成」，或在成品卡点击「下载」 | `executionId` / `fileId`、幂等键 | 取消动作通过白名单 `DIRECT_API`（`media.cancel_job`）调用 `HandsDispatchPort.cancelExecution`，释放未结算 Hold 并收敛卡片为「已取消 · 积分已退回」；下载动作通过白名单 `DIRECT_API`（`media.download_url`）获取短时效受控签名链接触发下载 | 卡片组件零裸 `fetch`（严守 U8）；取消操作幂等防连点，已完成任务取消时自动刷新为成品态 | US-05, BR-06, BR-08 |
| FR-09 | 租户在 946 无人值守主动托管（`unattendedReadOnlyMode`）下执行例行任务 | 例行任务包含“每日搜集行业热点”或尝试触发媒资生成 | `open_web`（`web_search`、`web_fetch`）标记为只读安全能力，在无人值守模式下**放行**（仍受余额预检与单次调用次数上限约束）；`open_media` 全部生成工具标记为高消耗动作，在无人值守模式下**硬拦截** | 主动托管能自动结合全网最新资讯写经营简报，但绝不会在夜间无人值守时自动生成视频/图片消耗大量积分 | US-06, BR-09 |
| FR-10 | 平台运营/研发配置搜索渠道与后续插件演进 | 环境变量 / 平台搜索配置（供应商类型 `bocha`/`mock`、API Key、超时、单次计费 `MeterKey`）；`open_web`/`open_media` 套餐权益配置 | 严格遵循 Port/Adapter 隔离：新增 `WebSearchProviderPort` 与博查/`mock` 适配器，注册至 `SystemCapabilityPackRegistry`；为 Phase 4B（沙箱）与 Phase 4C（桌面端 WSS）保留清晰的插件命名空间（`open_sandbox` / `open_desktop`）与文档化边界 | 搜索供应商可零业务改动替换；969 垂直搜索 MCP 与 `open_web` 互不冲突、协同工作 | US-06, BR-01, BR-10 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | 商家端工作台加载能力自省（`GET /api/v1/merchant/agent/capabilities`） | 当前租户、门店与 `agentCode` | 原仅返回多模态输入与思考能力 → 本次新增返回 `webSearch`（`enabled`、`defaultMode`、`unavailableReason?`）与 `mediaGeneration`（`image`/`video`/`speech` 可用态）脱敏自省字段，供工作台动态渲染「联网搜索」开关芯片 | 平台未配置搜索渠道或套餐未包含时，开关优雅降级为不可用并展示人话说明，不报错 | FR-03, FR-10 |
| CHG-02 | `packages/shared/src/a2ui-actions.ts` 与 `a2ui-catalog.ts` 注册新业务卡与动作 | 新增卡片名称、检视 Modal 类型与白名单直调键 | 原仅登记 948/947/946 业务卡 → 本次在 SSOT 登记 `web_sources`、`media_generation`（涵盖 L2 确认/生成中/成品/失败 4 态单卡收敛），新增 `LIQUID_INSPECT_MODAL_KINDS` 项 `media_preview`，新增 `A2UI_DIRECT_API_KEYS` 项 `media.cancel_job`、`media.download_url` | 100% 落在既有五类动作契约内，编译期锁定防漂移，画廊同步登记 | FR-04, FR-06, FR-07, FR-08, BR-08 |

## 5. UI 视觉与交互

- **设计依据与原型**：
  - 高保真静态原型：[prototype/index.html](prototype/index.html)（复用项目基线 `mai-specs/_ui/PROTOTYPE_BASELINE.md` 与 `mai-specs/_ui/base.css`，底部提供状态切换栏，静态演示未接真实接口）。
  - 权威视觉真源：`docs/design/lingshu-design-v4.html`（V4 灵动版 + 明亮科技蓝 `#0085FF` / `#0073EB` / `#0065CE`）、`packages/ui/src/tokens.css`、`.agents/skills/lingshu-ui-ux/SKILL.md` 及 `references/a2ui-patterns.md`。
  - 核验范围：已完整覆盖工作台输入框联网开关、参考来源折叠/展开、AIGC 媒资 L2 确认/生成中/成品预览/失败取消四态、余额不足阻断态与居中媒体预览弹窗；未核验项：原型使用系统字体栈替代离线字体文件，左侧会话栏仅作布局示意。

### UI-01：工作台输入框「联网搜索」开关芯片

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 输入框左下角工具栏「联网搜索」切换芯片 | 新增 | 紧邻「深度思考」按钮，采用同规格轻轮廓胶囊按钮（高 28px，圆角 6px）。点击在「联网：自动（默认）」「联网：开启（浅蓝选中底 + 科技蓝字）」「联网：关闭（弱化灰态）」间循环切换（或轻浮层三选一）；无权限/未配置时保留低饱和禁用态并附 Tooltip 说明。 | FR-03, CHG-01 |

**状态与反馈**：默认态「联网搜索 · 自动」（浅灰描边白底）；开启态「已开启联网」（`surface-selected` 浅蓝底 + `brand` 文字与地球图标）；关闭态「已关闭联网」（`content-subtle` 弱化态）；不可用态禁用并提示「当前套餐未包含联网搜索」或「联网服务暂未启用」。

### UI-02：联网搜索「参考来源」溯源块（`web_sources`）

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| 回复底部「参考来源」折叠胶囊 | 新增 | 紧贴总管家回复正文下方，白底 + `1px outline` 细描边 + 圆角 8px，展示站点小标摘要与「参考来源 · 5 篇」及展开箭头（`LOCAL_UI: toggle`）。默认折叠，不挤压正文阅读。 | FR-04 |
| 展开态来源列表 | 新增 | 展开后在同卡内平铺紧凑条目（无套娃卡片）：主行显示中文标题（可点击新标签打开安全外链）+ 站点名 + 发布日期（`.mono`），次行显示 1–2 行截断摘要，右侧提供轻量「复制链接」图标按钮（`LOCAL_UI: copy`，点击切 `✓ 已复制` 1.5s 恢复）。 | FR-04 |

**状态与反馈**：搜索中由现有竖向步骤轨（`StepRail`）展示「正在联网检索相关资料…」；搜索无结果时不渲染空壳来源块，由总管家直接说明未检索到相关公开信息；部分网页抓取失败时仅在步骤轨注明跳过原因，来源块仅列有效条目。

### UI-03：AIGC 异步媒资生成单卡（`media_generation`）与居中预览弹窗

| 页面区域/控件 | 新增/变更 | 对照原型/设计的功能与交互说明 | 关联需求 |
|---|---|---|---|
| L2 视频生成确认态（单卡态 1） | 新增 | 遵循 `LiquidSurfaceFrame` 规范：白底 + `1px outline` + 圆角 10px，顶部展示「视频生成确认」标题与合规绿标（`✓ 提示词合规已通过`）；中间分行展示画面描述、画幅比例、时长、清晰度与预计消耗（`.mono` 等宽数字）；唯一底部操作栏提供次按钮「取消」与主按钮「确认并开始生成」（`HITL_DECISION`）。 | FR-06 |
| 异步生成中态（单卡态 2） | 新增 | 生图/语音 L1 直入此态，生视频 L2 确认后原地平滑切换至此态。展示柔和科技蓝轻呼吸骨架区（按目标画幅比例占位，严禁紫色与厚重阴影）、当前阶段文案（如「正在生成宣传图 · 约需 15–30 秒，可先处理其他事务」）及底部唯一「取消生成」次按钮（`DIRECT_API: media.cancel_job`）。 | FR-05, FR-07, FR-08 |
| 成品预览态（单卡态 3） | 新增 | 终态唤醒后原地切换为高清成品展示：图片显示圆角缩略图（点击经 `INSPECT_NAV: media_preview` 打开居中 `Modal` 大图检视），视频显示带播放控件的轻边框播放器，语音显示精简波形/音频播放条；元信息行用等宽数字展示规格与实扣积分（如 `3:4 · 1080×1440 · 消耗 12 点`）；底部操作栏提供「下载原件」（`DIRECT_API: media.download_url`）、「再生成一张」（`AGENT_CONTINUE`）与「配营销文案」（`AGENT_CONTINUE`）。 | FR-07, FR-08 |
| 失败 / 已取消 / 余额不足态（单卡态 4） | 新增 | 失败态展示暖红/暖橙状态标与去研发化原因（如「图片生成超时，已退回冻结积分」），底部提供「重新生成」（`AGENT_CONTINUE`）；已取消态原地收敛为单行「已取消生成 · 未扣积分」；余额不足在最前置直接复用既有积分不足引导卡（跳转充值/升级）。 | FR-07, FR-08, FR-09 |
| 居中媒体预览弹窗（`media_preview`） | 新增 | 工作台严禁使用抽屉（门禁 U7），点击成品缩略图唤起居中大 `Modal`，支持原比例查看/播放、查看生成提示词与一键下载，按 `Esc` 或点击遮罩关闭。 | FR-07 |

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **联网搜索分层、禁用模型原生并行与路由解耦**：通用联网必须通过 `open_web` 同步能力包 + `WebSearchProviderPort` 实现；主对话模型调用侧默认禁用厂商原生联网开关（严禁与 `open_web` 并行触发造成隐性双扣费与引用分裂）。未来若需复用特定厂商的模型原生搜索生态优势，须收敛为 `WebSearchProviderPort` 下的独立搜索适配器并单独核算 COGS；垂直/行业搜索由 969 MCP 连接器承载。`WebSearchProviderPort` 必须支持 `bocha`（生产）与 `mock`（测试/本地）可插拔切换。 | FR-01, FR-10 |
| BR-02 | **逾额预检最前置与失败零净扣（铁律 #8）**：`web_search` 与 `open_media` 所有工具在弹出任何 L2 确认卡或发起外部调用前，必须先执行只读余额与套餐配额预检；余额不足立即原位拦截并引导充值。外部调用明确失败、超时或用户主动取消时，必须释放预冻结 Hold（零净扣）。 | FR-01, FR-05, FR-06, FR-07 |
| BR-03 | **网页抓取安全与防提示词注入**：`web_fetch` 必须复用 `@lingshu/capability-hub` 的 `ssrf-fetch`（禁止私网/回环/元数据 IP、防 DNS Rebinding、仅允许 `http`/`https`、最多 3 跳重定向、响应体硬截断 ≤ 1MB、单次超时 ≤ 10s）；抽取的正文必须包裹在不可信外部内容隔离标记中，防止网页恶意指令劫持总管家。 | FR-02 |
| BR-04 | **单轮联网频控防刷**：单轮对话中 `web_search` 默认最多调用 3 次、`web_fetch` 最多调用 3 次（防模型死循环检索烧分）；超出上限时返回明确提示要求模型基于已有资料作答。 | FR-01, FR-02 |
| BR-05 | **精确计费与防双扣**：`web_search` 使用独立 `MeterKey`（如 `tool.web_search.bocha`）经 `ToolBillingGatePort` 预冻结与实扣；`open_media` 复用 `model_async_jobs` 托管计费（`billingOwnership='DOWNSTREAM_SERVICE'` 且异步标记 `billingHoldId: null`），严禁 `ToolPlane` 与 `model-runtime` 双重扣费。 | FR-01, FR-05, FR-06 |
| BR-06 | **AIGC 异步媒资分级 HITL 与并发槽释放**：`media_generate_image` 与 `media_generate_speech` 默认 `L1_AUTO`；`media_generate_video` 默认 `L2_INLINE_CONFIRM`（允许在管理端数字员工策略中按动作覆写，但高风险/超额不可绕过余额与合规前置检查）。全部媒资生成必须经 `createModelAsyncHandsAdapter` 派发并释放 Worker 并发槽，产物统一转存租户隔离 COS 路径（`ls/{tenantId}/...`），严禁将第三方供应商临时外链直接持久化给前端。 | FR-05, FR-06, FR-07 |
| BR-07 | **媒资提示词合规前置闸门**：所有生图/生视频/语音合成入参在派发（及弹出 L2 确认卡）前必须经过 `@lingshu/compliance` 违禁/敏感词校验，拦截时返回具体违规提示供用户修改，不消耗生成积分。 | FR-05, FR-06 |
| BR-08 | **工作台 A2UI 五类动作防漂移与 U7/U8 门禁**：所有新增卡片必须基于 `LiquidSurfaceFrame` + `LiquidActionButton` 实现，动作严格收口在 `LOCAL_UI` / `INSPECT_NAV` / `AGENT_CONTINUE` / `DIRECT_API` / `HITL_DECISION`；`web_sources` 外部原文链接仅允许 `http:`/`https:` 协议白名单，禁止 `javascript:`/`data:`；工作台零抽屉，卡片内零裸 `fetch`。 | FR-04, FR-06, FR-07, FR-08, CHG-02 |
| BR-09 | **无人值守模式与角色权限隔离**：`open_web` 与 `open_media` 受 `ROLE_PERMISSIONS ∩ PlanCode ∩ allowedRoles` 剪枝；在 946 `unattendedReadOnlyMode` 下，仅放行 `open_web` 只读工具，硬拦截 `open_media` 全部工具。单店/多店租户与跨用户会话严格遵守 `tenantId` 四重隔离。 | FR-09 |
| BR-10 | **Phase 4B/4C 拆分与扩展边界**：本 Feature 仅交付 `open_web` 与 `open_media`；代码/报表沙箱（`open_sandbox`，承接 `SandboxExecutorPort`）与桌面端 WSS 指纹浏览器（`open_desktop`，承接 `DesktopHandsGatewayPort` 与 `apps/desktop-agent` 初始化）拆分为独立后续 Feature，本需求不提前建空表或半成品 UI。 | FR-10 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **联网响应延迟**：`web_search` 单次请求超时上限 8s、`web_fetch` 单次请求超时上限 10s；外部超时时不拖垮主会话，降级返回可读提示。 | 集成测试模拟超时与慢响应，验证及时熔断与零净扣。 |
| NFR-02 | **异步媒资断线/刷新可恢复**：商家关闭浏览器或刷新页面后，重新进入会话可从 PG 事件/卡片状态完整恢复「生成中」或「成品/失败」终态，无“永远转圈”僵尸卡。 | 本地真机 PG + Redis 集成测试 + 浏览器刷新回放验证。 |
| NFR-03 | **SSRF 零逃逸**：`web_fetch` 对 `127.0.0.1`、`10.0.0.0/8`、`169.254.169.254`、`::1` 及 302 跳转至内网地址必须 100% 拦截。 | 自动化单测与集成测试覆盖直连内网与重定向内网反例。 |
| NFR-04 | **UI 与可访问性零缺陷**：全仓 `pnpm check:constraints`（U1–U5 / U7 / U8 / T1 / T2）0 违例；`web-design-guidelines` 离线逐行审计 P0/P1 清零，键盘可达且表单单层聚焦环。 | 静态门禁命令 + 离线逐行审计报告。 |
| NFR-05 | **测试数据零残留**：所有本地真机 PG + Redis 集成测试产生的临时租户、会话、异步任务、COS 测试对象与 Redis Key 必须在 `afterAll`/`finally` 彻底清理。 | 真机集成测试运行后核查库表与缓存无残留。 |

## 7. 范围与边界（Scope）

- **包含**：
  - 开放式执行能力包基础规范与 `open_web`（`web_search`、`web_fetch`）、`open_media`（`media_generate_image`、`media_generate_video`、`media_generate_speech`）两大能力包（FR-01 ~ FR-10）。
  - `WebSearchProviderPort` 抽象及首期博查 Bocha + `mock` 适配器、HTML→Markdown 正文提取与防注入包裹（FR-01, FR-02, FR-10）。
  - 工作台能力自省扩展与输入框「联网搜索」开关芯片（FR-03, CHG-01）。
  - `@lingshu/ui` 新增 `WebSourcesCard`（`web_sources`）、`MediaGenerationCard`（`media_generation`）及居中媒体预览弹窗，并登记管理端画廊 `/ui-preview`（FR-04 ~ FR-08, CHG-02）。
  - 946 无人值守只读白名单适配（放行 `open_web`，拦截 `open_media`）（FR-09）。
- **不包含（明确拆分为独立后续 Feature）**：
  - **Phase 4B：多租户安全代码与 Excel/CSV 报表计算沙箱（`open_sandbox`）**——涉及云托管沙箱/容器选型、隔离运行环境与输入输出文件流转，单独立项评审与交付。
  - **Phase 4C：桌面端 WSS 设备路由与指纹浏览器执行（`open_desktop`）**——`apps/desktop-agent` 尚为空白仓库，需独立完成 Electron 壳层、WSS 在线设备路由表、指纹浏览器驱动及扫码/验证码人工接管闭环。
  - **模型原生联网开关（如 `enable_search` / Grounding）**：不作为 945 通用联网主干，保持模型路由与工具执行解耦。
  - **独立“AI 生图中心 / 搜索广场”后台菜单页**：坚持反 ERP 化，全部在总管家对话流原位闭环。
- **依赖**：
  - 948 `SystemCapabilityPack` 底座、962 `HandsDispatchPort` & `createModelAsyncHandsAdapter`、969 `ssrf-fetch` & `ToolBillingGatePort`、977/958 `model-runtime` 异步媒资渠道与路由策略配置、980 `@lingshu/compliance` 闸门、985 计费引擎。
  - 生产环境启用真实联网搜索与媒资生成时，需在平台配置有效的搜索 API Key（如博查）及对应的生图/生视频/TTS 模型路由策略；本地开发与自动化测试默认支持 `mock` 适配器无外网跑通。

## 8. 研发资源

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 高保真静态原型 | [prototype/index.html](prototype/index.html) | UI-01 ~ UI-03 视觉与交互评审基准 | 已生成（静态文件已校验，未执行浏览器运行渲染检查） |
| RES-02 | 设计规范与 V4 真源 | `docs/design/lingshu-design-v4.html`、`.agents/skills/lingshu-ui-ux/SKILL.md` | 视觉 Token、零紫色、A2UI 五类动作契约 | 已核验 |
| RES-03 | 现有代码底座 | `packages/agent-runtime/src/adapters/model-async-hands.adapter.ts`、`packages/capability-hub/src/security/ssrf-fetch.ts` | 异步媒资派发与 SSRF 安全抓取复用基准 | 已核验 |

### 最终文案

| 文案 ID | 位置/触发状态 | 最终文字 | 变量与格式规则 |
|---|---|---|---|
| COPY-01 | 输入框联网芯片（自动 / 开启 / 关闭） | `联网搜索` / `已开启联网` / `已关闭联网` | 三态切换；不可用态 Tooltip 写明原因（如 `当前套餐未包含联网搜索`） |
| COPY-02 | 参考来源折叠胶囊 | `参考来源 · {count} 篇` | `{count}` 使用等宽数字 `.mono` |
| COPY-03 | 来源条复制反馈 | `已复制` | 1.5s 后恢复为图标/「复制链接」 |
| COPY-04 | L2 视频生成确认卡标题与主次按钮 | 标题：`视频生成确认`；合规标：`提示词合规已通过`；主按钮：`确认并开始生成`；次按钮：`取消` | 参数区展示画幅、时长、清晰度与 `预计消耗 {points} 点`（`.mono`） |
| COPY-05 | 媒资生成中提示与取消按钮 | `正在生成{mediaLabel} · 约需 {eta}，可先处理其他事务`；按钮：`取消生成` | `{mediaLabel}` 为 `图片`/`视频`/`语音`；`{eta}` 如 `15–30 秒` / `1–3 分钟` |
| COPY-06 | 媒资成品卡元信息与操作 | 元信息：`{spec} · 消耗 {points} 点`；按钮：`下载原件` / `再生成一张` / `配营销文案` | `{points}` 为实扣整数点（`.mono`）；语音成品为「重新合成」 |
| COPY-07 | 媒资失败 / 已取消收敛文案 | 失败：`{mediaLabel}生成失败：{reason}，冻结积分已退回` + `重新生成`；取消：`已取消生成 · 未扣积分` | `{reason}` 必须为去研发化中文说明，禁裸错误码 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `WebSearchMode` | `AUTO` / `ON` / `OFF` | 自动按需 / 优先联网 / 关闭联网 | 默认 `AUTO`；套餐无权限时强制 `OFF` |
| `OpenMediaKind` | `image` / `video` / `speech` | 图片 / 视频 / 语音 | 映射至 `createModelAsyncHandsAdapter` 的 `image` / `video` / `tts` |
| `MediaGenerationCardStatus` | `AWAITING_CONFIRM` / `GENERATING` / `COMPLETED` / `FAILED` / `CANCELLED` | 待确认 / 生成中 / 已完成 / 生成失败 / 已取消 | 单卡单态演进；刷新回放严格以服务端终态为准 |
| `SystemCapabilityPack` 代码 | `open_web` / `open_media` | 联网搜索与网页读取 / AIGC 异步媒资生成 | 承接 948 能力包体系；`open_sandbox` / `open_desktop` 预留给 Phase 4B / 4C |

## 9. 验收标准（Acceptance Criteria）

### AC-01：联网搜索端到端闭环与引用溯源

**关联**：FR-01, FR-03, FR-04, BR-01, BR-04, BR-05

- **Given**：租户套餐包含联网搜索、积分充足，工作台处于 `AUTO` 或 `ON` 模式。
- **When**：商家提问实时外部资讯（如“帮我查一下今年国庆餐饮消费趋势”），总管家触发 `web_search`。
- **Then**：通过 `WebSearchProviderPort` 返回结构化结果并按独立 `MeterKey` 精确扣费；回复正文下方渲染默认折叠的「参考来源 · N 篇」胶囊，展开后可见标题、站点、摘要、日期与安全外链；刷新页面后溯源列表完整回放；若输入框切换为 `OFF`，本轮不再暴露或调用 `web_search`。
- **验证方式**：单测 + 本地真机 PG/Redis 集成测试（`mock` 适配器）+ 浏览器交互与刷新回放核验。

### AC-02：网页正文安全读取与 SSRF / 注入防线

**关联**：FR-02, BR-03, NFR-01, NFR-03

- **Given**：总管家调用 `web_fetch` 读取外部 URL。
- **When**：分别传入合法公网文章链接、内网地址（`127.0.0.1` / `169.254.169.254`）、302 跳转内网地址、超 1MB 大文件或超时链接。
- **Then**：公网文章成功清洗为 Markdown 正文并带外部内容隔离标记返回；所有内网及重定向内网请求 100% 被 `ssrf-fetch` 拦截；超限/超时返回去研发化中文降级提示，不崩溃、不泄漏内部堆栈。
- **验证方式**：自动化安全单测 + 集成测试反例覆盖。

### AC-03：AIGC 生图/语音 L1 自动派发与成品原位预览

**关联**：FR-05, FR-07, BR-02, BR-06, NFR-02

- **Given**：租户套餐支持媒资生成且积分充足，提示词合规。
- **When**：商家要求“帮我生成一张 3:4 咖啡店国庆促销海报图”。
- **Then**：前置余额预检与合规通过后不弹确认卡，直接通过 `createModelAsyncHandsAdapter` 提交异步任务，Turn 进入 `WAITING(ASYNC_TOOL_HANDS)` 释放 Worker 槽位，对话流呈现「生成中」卡片；模拟/真实回调成功后，产物转存租户 COS，同卡原地切换为成品预览卡，支持点击居中 `Modal` 放大预览、下载原件及续聊，且无双扣费。
- **验证方式**：本地真机 PG/Redis 集成测试（含回调唤醒与刷新回放）+ 计费流水核对。

### AC-04：AIGC 生视频 L2 原位确认、取消止损与失败零净扣

**关联**：FR-06, FR-07, FR-08, BR-02, BR-06, BR-07

- **Given**：租户积分充足，商家要求“帮我生成一条 5 秒 9:16 门店探店短视频”。
- **When**：场景 A 点击「取消」；场景 B 点击「确认并开始生成」后在生成中点击「取消生成」；场景 C 确认后模拟上游生成失败/超时。
- **Then**：场景 A 卡片原地收敛为「已取消」，零扣费且不派发异步任务；场景 B 调用 `media.cancel_job` 终止作业并释放 Hold，卡片切「已取消 · 未扣积分」；场景 C 自动释放 Hold，卡片切失败态并给出可读原因与「重新生成」按钮，三次场景均零净扣。
- **验证方式**：本地真机 PG/Redis 集成测试 + 计费账本断言。

### AC-05：余额不足与合规拦截最前置阻断

**关联**：FR-01, FR-05, FR-06, BR-02, BR-07

- **Given**：租户积分余额低于目标操作预估消耗，或生图/生视频提示词包含广告法违禁词。
- **When**：商家触发联网搜索或媒资生成（含 L2 生视频）。
- **Then**：在弹出 L2 确认卡或调用任何外部接口前即被拦截；余额不足原位展示积分不足引导卡，合规拦截提示具体违规原因，不创建审批单、不产生外部调用、不扣费。
- **验证方式**：自动化单测 + 真机集成测试反例。

### AC-06：无人值守只读模式隔离

**关联**：FR-09, BR-09

- **Given**：946 主动托管例行任务在 `unattendedReadOnlyMode=true` 下运行。
- **When**：任务分别尝试调用 `web_search` 与 `media_generate_image`/`media_generate_video`。
- **Then**：`web_search` 正常放行并产出简报；`open_media` 工具被运行时双层只读白名单硬拦截，不会产生任何媒资派发或扣费。
- **验证方式**：单元测试 + 真机集成测试。

### AC-07：UI 规范、A2UI 五类动作防漂移与可访问性审计

**关联**：UI-01 ~ UI-03, CHG-02, BR-08, NFR-04

- **Given**：新增组件 `WebSourcesCard`、`MediaGenerationCard`、居中媒体预览弹窗与输入框「联网搜索」开关开发完成。
- **When**：执行全仓 `pnpm check:constraints`、画廊登记核查与 `web-design-guidelines` 离线逐行审计。
- **Then**：U1–U5、U7（工作台零抽屉）、U8（A2UI 卡零裸 `fetch`）、T1/T2 全部 0 违例；管理端 `/ui-preview` 画廊覆盖全部状态矩阵；`web-design-guidelines` 审计 P0/P1 清零。
- **验证方式**：静态门禁命令 + 离线逐行审计 + 窄窗/键盘路径走查。

## 待确认事项

无（范围切片 Phase 4A、联网搜索分层架构、输入框开关入口及 AIGC L1/L2 分级确认均已在 2026-12-17 Stage 0 讨论中确认）。

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-17 | 首版 PRD：对齐 Stage 0 决策，聚焦 Phase 4A（`open_web` + `open_media`）并明确 Phase 4B/4C 拆分边界 | 全部章节 |
| 2026-12-17 | 补充 BR-01：明确主对话默认禁用模型原生联网防并行双扣，未来若复用须收敛为 `WebSearchProviderPort` 适配器 | BR-01 |
