# 灵枢 AI（LingShu AI）Phase 1 SDD 任务拆解与执行计划（适配 `my-ai-infra`）

> 本计划记录灵枢 AI Phase 1 按波次推进的产品规划项与执行规范，供通过 [`shanggqm/my-ai-infra`](https://github.com/shanggqm/my-ai-infra)（`mai`）按序推进。
> 实际已发号与交付进度以 [mai-specs/ROADMAP.md](../../mai-specs/ROADMAP.md) 为准。

---

## 一、 如何使用本计划配合 `my-ai-infra` 执行

1. **逐个 Feature 自底向上推进**：按依赖顺序每次聚焦 1 个 Feature，**保证每一层开始开发时，其下层能力与接入端口均已真库验收就绪**；
2. **规格包发号**：本表编号用于排序和追溯。开始 SDD 前按 slug 查找规格包；缺少时，先用 `my-create-feature` 初始化规格包，后续阶段使用脚本返回的路径。详见 [Feature 发号与工作流入口](../../mai-specs/README.md#feature-发号与工作流入口)。
3. **启动指令参考**：
   - 涉及交互/产品规则较复杂的 Feature → 使用 `my-auto-feature`（走完整 需求 → PRD → 技术方案 → 评审 → 编码 → 评审 → 验收）；
   - 需求与协议已完全明确的纯工程 Feature → 使用 `my-auto-design`（直接从技术方案开始）；
4. **每个 Feature 交付前强制验收 4 条底线**：
   - `pnpm build && pnpm typecheck && pnpm test && pnpm check:constraints` 全绿；
   - 涉及前端/UI 的 Feature 必须触发 `lingshu-ui-ux` + `web-design-guidelines`，未定义场景先讨论并沉淀回 Skill；
   - 后端与运行时底座 Feature 必须通过真实 PostgreSQL + Redis（及按需 COS）集成测试验收，严禁新增内存假库。
5. **自研 Agent Runtime 联调**。宿主通过 pnpm Workspace 装配 `@lingshu/agent-runtime`。以 [972 加固方案](../../mai-specs/972-agent-runtime-core-and-sse/design/HARDENING_PLAN.md) 和 [971 技术方案](../../mai-specs/971-agent-hitl-presets-skills-and-replay/design/TECH_DESIGN.md) 为准。

---

## 二、 Phase 1 全量 Feature 拆解总览（4 个波次）

### Wave 1：真库商业化闭环 + 视觉规范与双端工作台底座（已完成 / 收尾至 `983`）

> 原规划 `001` / `002` / `003` 在实际落地中按高内聚业务域拆解并全面升级为商业模式 v2 与视觉语言 v4，已沉淀以下完整底座（详见 [mai-specs/ROADMAP.md](../../mai-specs/ROADMAP.md)）：

| 能力域 | 实际规格 Feature | 核心交付沉淀（供 Wave 2+ 直接复用） |
|---|---|---|
| **视觉规范、组件库与双端壳层** | `999` / `998` / `989` / `988` / `986` | `@lingshu/ui`（Radix + shadcn 范式、零紫色 v4 Token、U1–U5 门禁、`/ui-preview` 画廊）、`web-merchant` 与 `web-admin` 完整壳层 |
| **租户、鉴权、门店与团队** | `997` / `996` / `990` | PG16 + Redis Session、`TenantContext`、显式 `tenantId` 过滤 + FORCE RLS、模块化 API 架构、门店与团队管理 |
| **通用 COS 直传与企业 KYB** | `993` / `987` | 业务无关 `storage_files` + `FileScenePolicyRegistry` + Presign→Upload→Confirm 直传底座、阿里云四要素 + 腾讯慧眼与双端 KYB 工作台 |
| **支付订单、积分账本与订阅商业化 v2** | `994` / `992` / `995` / `991` / `985` / `984` / `982` / `983` | 独立订单支付中心、复式积分账本（多优先级桶 + 50% 结转 + Redis Lua 防穿仓 Hold/Commit/Release + 透支缓冲）、商品目录与 `MeteringService` 四方法门面（7 条计量规则）、商业模式 v2 权益快照（`enabledAgents` / `checkAgentAccess` / `allowTempHire` / `maxConcurrency`）与双端商业化前端闭环 |

---

### Wave 2：多租户 AI 大脑运行时底座（M2 后端核心 · 已完成至 `969`）

> **Wave 2 策略与实际落地校准**：
> - 采用**后端底座先行**策略，已按自底向上顺序完成 `W2-1`～`W2-5` 及新增的横向能力中台 `W2-5c`（`969`），全部通过真库 PG + Redis 集成验收；
> - 原规划中的 `W2-6`（跨 Agent 线索交接总线与统一线索池）因已预埋 A2UI `lead_handoff` 契约（`980`）与 `agent_sessions` 谱系字段（`972`），且其核心消费场景位于 Wave 4 获客/私域闭环，**已调整至 Wave 4 前置位（`W4-0`）**，以便立即进入 Wave 3 点亮商家端 AI 多会话工作台与连接器闭环。

| 波次编号与实际规格 | 状态 | 强依赖（已就绪下层） | 向上暴露的核心端口 | 核心交付范围（已验收沉淀） |
|---|---|---|---|---|
| **`W2-1` · [981-job-worker-bullmq-foundation](../../mai-specs/981-job-worker-bullmq-foundation/BRIEF.md)**<br/>异步任务引擎底座 | 已完成 | `packages/redis`、`995`、`984` | `JobQueuePort`、`JobControlPort`、DLQ 与优雅停机 | `apps/job-worker` 独立进程、9 项东八区守护任务托管、DLQ 安全重放与管理端控制面 API（前端台已由 `974` 交付）。 |
| **`W2-2` · [980-compliance-guard-and-a2ui-contracts](../../mai-specs/980-compliance-guard-and-a2ui-contracts/BRIEF.md)**<br/>全域合规闸门与 A2UI/HITL 契约底座 | 已完成 | `packages/shared` | `ComplianceEngine`、`ComplianceRewritePort`、A2UI v1.0 / HITL / Handoff SSOT | `@lingshu/compliance` DFA 与双层进化改写引擎、`A2UIMixedStreamParser` 与 8 张强事务卡契约、双端合规 API（前端台已由 `974` 交付）。 |
| **`W2-3` · [979](../../mai-specs/979-model-runtime-core-and-ops/BRIEF.md) / [978](../../mai-specs/978-model-runtime-retrieval-parse-moderation/BRIEF.md) / [977](../../mai-specs/977-model-runtime-async-media-speech/BRIEF.md)**<br/>全模态 Model Runtime 底座与模型网关运营台 | 已完成 | `985`、`995`、`981`、`980` | `@lingshu/model-runtime`（Chat/Vision/Jev、Embedding/Rerank/OCR/Moderation、Image/Video/ASR/TTS） | 统一全模态模型执行与 985/995 计费防穿仓底座，并**提前交付管理端 `/llm-gateway` 5 Tab 运营台与 720px 沙箱试跑抽屉**。 |
| **`W2-4` · [976-knowledge-base-foundation](../../mai-specs/976-knowledge-base-foundation/BRIEF.md)**<br/>企业级知识库底座与多租户混合检索（`@lingshu/kb`） | 已完成 | `993`、`981`、`978`、`979`、`985` | `KbSearchPort`（多租户+门店优先混合召回与带图 Citation）、双端知识库 API | `@lingshu/kb` 多源入库、Parent-Child 切片、PG16 `pgvector` + `tsvector` 混合召回、平滑 Re-index 与全局冻结算力硬卡点（双端前端已由 `973` 交付）。 |
| **`W2-5` · [972](../../mai-specs/972-agent-runtime-core-and-sse/BRIEF.md) / [971](../../mai-specs/971-agent-hitl-presets-skills-and-replay/BRIEF.md)**<br/>自研 Agent Runtime、SSE 与人工治理 | 已完成 | `982`、`993`、`W2-1`~`W2-4` | `@lingshu/agent-runtime`、`AgentHarnessPlugin`、`AgentSessionLauncherPort`、SSE 网关、`SessionReplayQueryPort` | `apps/agent-worker` 无状态内核、PG+COS v4 归档、跨实例 SSE 续流、分级 HITL 挂起恢复、11 位官方数字员工版本/灰度、三层 Skill、L3 记忆、回放/Dry-Run Fork 与四维观测熔断。 |
| **`W2-5c` · [969-capability-hub-connectors-mcp-oauth](../../mai-specs/969-capability-hub-connectors-mcp-oauth/BRIEF.md)**<br/>横向能力中台：连接器、MCP/HTTP-to-MCP 与 OAuth 2.1 | 已完成 | `972`、`971`、`985`、`981` | `@lingshu/capability-hub`、双端 `/connectors/*` API、`connector_auth` A2UI 挂起续跑 | 三层归属连接器（`PLATFORM`/`TENANT`/`USER`）、四级 AES-256-GCM 凭证保险箱、标准 MCP 与 HTTP-to-MCP 零代码桥接、OAuth 2.1（PKCE + Step-Up）与 10 步 `ToolPlane` 治理管线。 |

---

### Wave 3：商家端 AI-Native 工作台、能力接入与管理端观测回放（M2 前端核心）

> **Wave 3 进度与顺位校准**：
> - 外围运营台已随底座提前闭环：`979/978/977`（管理端 `/llm-gateway`）、`974`（管理端 `/jobs` & `/compliance`、商家端 `/settings/compliance`）、`973`（双端 `/knowledge` & `/kb`）；
> - 剩余 3 个核心前端 Feature 按「**主工作台底座 → 连接器接入 → 管理端观测收尾**」顺序推进，确保 `968` 零返工复用多会话对话流与 A2UI 渲染引擎。

| 顺位与产品规划项 | 推荐 `mai` 工作流 | 状态 / 依赖 | 核心交付范围与生产级验收标准（DoD） |
|---|---|---|---|
| **1 · `007-web-merchant-workspace`**<br/>商家端多会话 AI 工作台与审批中心（承接 `972 + 971`） | `my-auto-feature`（standard） | **下一项待立项**<br/>依赖：`986`, `980`, `972`, `971` | 1. 激活 `apps/web-merchant` `/workbench` 画布式多会话主工作台（100% 消费 `@lingshu/ui` v4 Token，严格对照 `docs/design/lingshu-design-v4.html`），交付会话列表/新建/归档/搜索与 Fetch SSE 4 生命周期态流式渲染；<br/>2. 交付原生 A2UI 渲染底座与标准业务卡：`step_rail`（竖向步骤轨）、`hitl_approval`（L2 行内改稿写回 diff 偏好并支持一键写回知识库）、`compliance_rewrite`（违禁词高亮一键改写）、`credit_insufficient`、`temp_hire_confirm`（LITE 单会话临时雇佣）、`content_preview`，并预留 `connector_auth` 与 `lead_handoff` 卡片注册位及输入框左下角扩展位；<br/>3. 激活 `/approvals` 审批中心（含跨角色代批与双审计视图）及偏好记忆（L3 Memory）/ 渐进授权开关管理。 |
| **2 · [968-capability-connectors-and-skills-ui](../../mai-specs/968-capability-connectors-and-skills-ui/BRIEF.md)**<br/>专家·技能·连接器双端工作台与对话流原位授权 UI（承接 `969`） | `my-auto-feature`（standard） | `draft`（已对齐决策）<br/>依赖：`007`, `969`, `971` | 1. 商家端复用 `/agents` 升级为「专家 · 技能 · 连接器」三 Tab 统一工作台（11 位数字员工卡片与一键开聊、平台/行业与租户自建 Skill 2.0、官方连接器一键启用/OAuth 授权/断开、全档位二级自定义连接器向导）；<br/>2. 在 `007` 多会话工作台输入框左下角挂接连接器快选器（传 `selectedConnectorIds`），并在 A2UI 引擎注册 `connector_auth` 原位授权卡（弹窗 OAuth 2.1 + 2s 轮询兜底 + `resumeRunId` 无感续跑 / Step-Up / `API_KEY` 原位补齐）；<br/>3. 管理端激活 `/connectors`（官方连接器 CRUD、凭证配置、985 `meterKey` 计费绑定、紧急下线、复用 979 范式的 720px 沙箱试跑抽屉）及平台/行业 Skill 2.0 联动管理。 |
| **3 · `008-admin-agent-ops-and-session-replay`**<br/>管理端 Agent 模板库与会话回放观测台（承接 `971 + 972` 剩余） | `my-auto-feature`（standard） | 待立项<br/>依赖：`986`, `972`, `971` | 1. 激活 `apps/web-admin` `/agent-templates`（官方 11 位数字员工 Prompt 版本编辑、发布与灰度发布管理）；<br/>2. 激活 `/sessions` 跨 Agent `SessionEvent` 时间轴回放器（读取 COS 归档 JSONL.zstd，展示合规检查、工具调用、缓存命中与成本毛利，支持一键 Dry-Run Fork 沙箱复现，并预留按 `leadId` 串联上下游会话位）；<br/>3. 交付 4 维观测聚合大盘、单次 Run 强制终止（Kill Switch）与租户/Preset Redis 熔断控制。 |

---

### Wave 4：线索交接总线、业务批处理、桌面执行端与首个增长闭环（M3 交付与内测）

| 产品规划项与 Slug | 推荐 `mai` 工作流 | 依赖 | 核心交付范围与生产级验收标准（DoD） |
|---|---|---|---|
| **`W4-0` · `handoff-bus-and-lead-pool`**（原 `W2-6` 移入）<br/>跨 Agent 线索交接总线与统一线索池 | `my-auto-design`（standard） | `972`, `971`, `packages/redis` | 1. 落库 `leads`（统一线索池与来源归因骨架）与 `session_handoffs`（按 `leadId` 关联 `fromSessionId → toSessionId`，零物理外键 + FORCE RLS）；<br/>2. 实现 `HandoffBusPort` 与 `emit_lead_handoff` 工具，经 `AgentSessionLauncherPort` 唤醒下游私域销售 Agent 注入上下文接力跟进，并点亮 `007`/`008` 的 `lead_handoff` 卡片与按 `leadId` 跨会话串联回放。 |
| **`009-business-batch-jobs-and-briefing`**<br/>AI 经营简报与 Skill 候选提炼任务 | `my-auto-design`（standard） | `981`, `976`, `971` | 1. 复用 `apps/job-worker`，新增每日/每周 AI 经营诊断简报定时生成任务；<br/>2. 新增 `Session → Skill / 知识库` 候选提炼任务（扫描高转化与高频纠偏 `SessionEvent`，产出待确认候选 Skill 与高频话术知识库候选 Q&A）。 |
| **`010-desktop-agent-wss-rpa`**<br/>WSS 信令网关与 Electron 桌面执行端 | `my-auto-feature`（standard） | `986`, `972`, `971` | 1. 在 `apps/api` 补齐加密 WSS 网关（设备签名凭证握手、30s 心跳、Redis `deviceId → apiInstanceId` 跨实例 Pub/Sub 路由）；<br/>2. 新建 `apps/desktop-agent`（400×580 极简托盘窗，消费 `@lingshu/ui` v4 Token），集成独立指纹浏览器账号槽位与小红书/抖音拟人去重发布 + 截图直传 COS。 |
| **`011-growth-viral-and-geo-sandwich`**<br/>追爆内容工厂与无官网 GEO 三明治 | `my-auto-feature`（standard） | `007`, `009`, `010` | 1. 追爆热点拆解 + 多平台差异化文案/素材生成 + 经 HITL 审批后派发桌面端发布；<br/>2. 无官网 GEO 探针（豆包/DeepSeek/元宝/Kimi）定时探测排名 + 平台免费托管 Schema.org/JSON-LD 结构化品牌名片页。 |
| **`012-wecom-scrm-and-beta-hardening`**<br/>企微私域承接与内测稳定性加固 | `my-auto-feature`（standard） | `W4-0`, `007`, `011` | 1. 企微官方合规集成（活码归因 + 接收 `lead/captured` 自动带上下文发券跟进 + `-50` 点私域应急透支验证）；<br/>2. 商家端文档式 AI 经营简报上线；<br/>3. 完成多租户越权渗透测试、并发压测防穿仓验证与首批种子商家内测发版。 |

---

## 三、 波次设计的工程原则沉淀

1. **先立规矩再铺页面（Wave 1）**：将视觉 Token、商业化账本与多租户安全底座收敛为单一事实来源，避免后续三端返工；
2. **自底向上、端口先行（Wave 2）**：按 `job-worker → compliance/contracts → LLM Runtime → brand-kb → agent-worker/SSE → handoff-bus` 逐层筑基，确保每层开工时下层端口均已真库验收；
3. **契约驱动前后端解耦（Wave 2 → Wave 3）**：A2UI / HITL / Handoff 协议与回放接口在 Wave 2 锁定 SSOT，Wave 3 专注打磨 AI-Native 交互体验与可视化观测。

---

## 四、 Phase 2 / 规模化运营期规划登记（防遗忘追踪）

- **企业级知识库（976 后续演进）**：
  1. **多模态与来源扩展**：音视频文件直接入库（复用 977 `speech.transcribe` 按 `timeRangeMs` 时间轴切片）、网页 URL 自动抓取入库（复用 `DocumentSourceAdapter`）；
  2. **离线 RAG 质量评测（Golden Eval）**：待真实客户上线积累足够 QA 样本后，建设自动化黄金评测集与回归评测脚本（Recall@K / MRR / NDCG），量化验证 Embedding/Rerank 升级与切片策略收益；
  3. **高阶企业治理（按大客需求开启）**：跨文档自动语义冲突检测、原生跨模态视觉向量“以图搜图”及大企业多级文档发布审批流。

