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

### Wave 3：商家端 AI-Native 工作台、Runtime/Model 深化与 AI 总管家底座（已完成至 `945`）

> **Wave 3 交付基线（全部已真库验收闭环，详见 [mai-specs/ROADMAP.md](../../mai-specs/ROADMAP.md)）**：
> - **商家端工作台、审批中心与连接器闭环**：`966`（多会话工作台、A2UI 引擎与审批中心）、`968`（专家·技能·连接器双端工作台与对话流原位授权）、`957`（双端 UI 精装修与 3D 机甲引擎）、`951`（弹窗固定视口）；
> - **Durable Agent Runtime v2（L1–L5）与观测回放**：`963`（持久内核与崩溃接管）、`962`（统一 Wait/Signal 与 Brain-Hands 解耦）、`961`（Session 双轨 SSE 网关）、`960`（Multi-Agent 异步委派、事件 Handoff、TaskGraph 与 OTel 回放）；
> - **Model Runtime 治理与全模态自省**：`958`（统一厂商多能力发现与路由强一致）、`959`（JEV 轻量裁决协议）、`956`（全模态能力自省与工作台联动）、`955`（会话粘滞、灰度与精细观测）、`965`（大基数计价与平台承担策略）；
> - **数字员工治理、一致性加固与 AI 总管家 Phase 1–4A**：`953`（Harness 配置与平台试跑）、`954`（总管家唯一工作台收口）、`950`/`949`（数字员工四元能力闭环与任务准备）、`952`（核心业务一致性与异常恢复治理）、`948`（总管家插件化底座）、`947`（全域系统写操作与多门店经营画像记忆）、`946`（7×24 主动托管与定时例行播报）、`945`（Phase 4A 开放式联网搜索 `open_web` 与异步媒资 `open_media`）。

---

### Wave 4：业务增长闭环（M3 交付与内测 · 2026-12-17 按真实依赖重排）

> **重排原则与决策依据**（详见 [GEO 三明治讨论纪要与重排说明](./geo-sandwich-discussion-and-roadmap-replan.md)）：
> - 先压实「统一线索模块」与「桌面端执行底座」两大公共依赖，再落地 GEO 与追爆，确保上层业务一次跑通真实获客与归因闭环，不做“只测不治”或“手动粘贴”的半成品；
> - 严守跨域隔离红线：GEO、追爆、企微私域均通过统一线索模块暴露的标准端口（`LeadIngestPort`、`LeadAttributionQueryPort`）与 `lead/captured` 事件总线协作，禁止跨域直查表。

| 顺位 | 优先级 | 产品规划项与建议 Slug | 推荐 `mai` 工作流 | 强前置依赖 | 核心交付范围与生产级验收标准（DoD） |
|---|---|---|---|---|---|
| **1** | **P0** | **`lead-pool-and-handoff-bus`**<br/>统一线索模块与跨 Agent 线索交接总线（原 `W4-0`） | `my-auto-feature`（standard） | 已有底座（`960`/`962`/`972`/`971`） | **一切获客渠道的统一收口、归因与 ROI 中枢**：<br/>1. 落库统一线索池 `leads`（统一来源渠道、生命周期状态机、强/软归因字段与暗号/活码归因规则）与 `session_handoffs`（按 `leadId` 关联跨会话接力，零物理外键 + FORCE RLS）；<br/>2. 暴露 `LeadIngestPort`（供 GEO/追爆/评论/私域统一入池）、`LeadAttributionQueryPort`（供上游模块反向查询访问→线索→高意向→成交 ROI）及 `HandoffBusPort` / `emit_lead_handoff`（发 `lead/captured` 事件并携带《线索交接单》意图上下文唤醒下游私域 Agent）；<br/>3. 交付商家端统一线索池视图、工作台 `lead_handoff` 卡片闭环及按 `leadId` 跨会话串联回放。 |
| **2** | **P0** | **`desktop-agent-wss-rpa`**<br/>桌面端 WSS 信令网关与 Electron 指纹浏览器执行端（`945` Phase 4C / 原 `010`） | `my-auto-feature`（standard） | 已有底座（`962`/`986`/`945`） | **GEO 真实端侧探针 + 多平台矩阵发布 + 追爆发布的共同执行底座**：<br/>1. `apps/api` 补齐加密 WSS 网关（设备签名凭证握手、30s 心跳、Redis `deviceId → apiInstanceId` 跨实例 Pub/Sub 路由），完整接入 `962` `HandsDispatchPort`；<br/>2. 新建 `apps/desktop-agent`（400×580 极简托盘窗，消费 `@lingshu/ui` v4 Token），交付独立指纹浏览器账号槽位、持久化登录态与拟人 RPA 执行框架（同时支撑多平台内容去重发布 + 截图直传 COS，以及真实 C 端 AI 引擎网页探测）。 |
| **3** | **P1** | **`geo-sandwich-growth-system`**<br/>无官网 GEO 三明治获客系统（由原 `011` 拆出独立闭环） | `my-auto-feature`（standard） | **顺位 1（线索模块）** + **顺位 2（桌面端）** + `946`/`947`/`976`/`980` | **前置依赖全齐，一次交付端到端真闭环**：<br/>1. **诊**：云端联网 + 桌面端真实 C 端双模 AI 引擎探针（豆包/DeepSeek/元宝/Kimi 等），复用 `946` 定时巡检与播报卡，监测提及率、顺位、情感、引用信源与竞品占位；<br/>2. **建**：平台统一托管域结构化品牌名片页（如 `https://p.lingshu.ai/{tenantSlug}`，Schema.org/JSON-LD + 支持多门店子页 + 与知识库 `976`/经营画像 `947` 活页联动），首期内置**企微活码弹窗 + 轻量留资表单 + 门店地址与一键拨号**；<br/>3. **铺**：针对失分意图词按引擎偏好生成合规寄生稿（公众号/知乎/头条/小红书/百家号），经 HITL 审批通过桌面端矩阵分发，并输出本地 POI 体检清单；<br/>4. **收**：强归因（托管页参数）+ 软归因（专属福利暗号/独立活码）直连顺位 1 `LeadIngestPort` 透传意图上下文，并通过 `LeadAttributionQueryPort` 回显 GEO 真实 ROI。 |
| **4** | **P1** | **`viral-content-factory`**<br/>追爆内容工厂与多平台矩阵发布（由原 `011` 拆出，可与顺位 3 紧邻推进） | `my-auto-feature`（standard） | **顺位 1（线索模块）** + **顺位 2（桌面端）** + `945`/`980` | 全网热点与对标账号爆款拆解 → 结合品牌知识库与 `945` AIGC 媒资生成多平台差异化文案/图文/脚本（过 `980` 合规闸门）→ 经 HITL 审批后派发顺位 2 桌面端去重矩阵发布，并接入顺位 1 线索归因。 |
| **5a** | **P1** | **[`930-wecom-kf-and-channel-capture`](../../mai-specs/930-wecom-kf-and-channel-capture/BRIEF.md)**<br/>企微官方接入、活码归因与微信客服 7×24 AI 自动承接（原 `wecom-scrm-and-lead-followup` 拆分首期 · 已建包） | `my-auto-feature`（standard · L4） | **顺位 1（`944`）** + `976`/`932`/`980`/`946`/`969` | **合拢“公域获客 → 企微私域自动承接 → 线索沉淀”首期核心闭环**：<br/>1. 商家端独立一级「私域中心」（`/scrm`）+ 总管家 `sys_wecom` 能力包；<br/>2. 企微官方连接器（`mock`/`prod` 双适配器）+ 渠道活码/微信客服链接工坊（带 `state` 强归因，供 `934`/`931` 直接挂载）；<br/>3. 微信客服 7×24 带上下文全自动多轮聊天（消费 `944`《线索交接单》，联动 `976` 知识库与 `932` 素材库，过 `980` 合规闸门，付费档支持 `-50` 点应急透支）+ 新好友带记忆定制欢迎语；<br/>4. 对话自动抽取意向/标签/预约时间回写 `944`；三层防线转人工（系统内置安全词包 + 可选自定义词 + 语义兜底），静音后经企微官方 `message/send` 毫秒级直达员工手机原生企微接管；<br/>5. 四档套餐配额（`TRIAL` 沙箱体验转化钩子；`LITE`/`PRO`/`ENTERPRISE` 阶梯配额）。 |
| **5b** | **P1** | **`wecom-followup-wakeup-and-moments`**<br/>企微智能沉默唤醒、合规朋友圈养熟与抗拒点反哺（原 `wecom-scrm-and-lead-followup` 拆分二期 · 待建包） | `my-auto-feature`（standard） | **顺位 5a（`930`）** + `944`/`932`/`931`/`934`/`946` | **放大长期私域粘性与数据反哺飞轮（遗留追踪）**：<br/>1. 基于 `944` 线索静默天数（如 3/7/15 天）的智能沉默唤醒引擎，结合历史顾虑生成定制话术，经 HITL 确认后下发企微官方「企业群发任务」（员工手机端 1 秒确认发出）并追踪回执；<br/>2. 联动 `932` 素材库与 `931` 爆款卖点生成合规朋友圈排期，走官方朋友圈任务一键分发；<br/>3. 定期汇总私域高频未答问题与 `LOST` 真实抗拒点，经 `946` 播报推送一键补充 `976` 知识库 / 优化 `934` GEO FAQ / 生成 `931` 追爆选题。 |
| **5c** | **P2** | **`wecom-sidebar-copilot-and-groups`**<br/>企微聊天侧边栏 AI 销售副驾驶与客户群运营（原 `wecom-scrm-and-lead-followup` 拆分三期 · 待建包） | `my-auto-feature`（standard） | **顺位 5a（`930`）** + `944`/`932`/`976` | **嵌入企微原生工作界面与高复购社群运营（遗留追踪）**：<br/>1. 企微移动端/PC 端聊天侧边栏 H5 轻应用：打开任意好友直接查看 `944` 全域归因画像与历史微信客服对话、一键填入 AI 推荐话术与 `932` 实拍素材、1-Click 推进成交/流失；<br/>2. 企微客户群活码、入群欢迎语、定时群发活动与群内高频问题整理。 |
| **6** | **P0** | **`beta-security-and-load-hardening`**<br/>发版前多租户越权渗透测试、并发压测防穿仓与首批种子商家内测发版（从原 012 独立拆出 · 待建包） | `my-auto-design`（standard） | **Wave 4 主增长闭环就绪** | **全站发版前安全与高并发防线加固（遗留追踪）**：<br/>1. 全站多租户越权渗透测试（跨租户 API/SSE/Webhook/COS/RLS/显式 `tenantId` 边界专项验证）；<br/>2. 积分扣减、`-50` 应急透支、套餐配额与桌面端并发压测防穿仓验证；<br/>3. 首批种子商家内测发版清单、监控告警与回滚演练验收。 |
| **支线** | **P2** | **`open-code-sandbox`（`945` Phase 4B）、`desktop-local-files`（本机授权目录文件读写）& `session-to-skill-flywheel`（原 `009` 剩余）** | `my-auto-design`（standard） | 已有底座（`945`/`946`/`960`/`935`） | 独立增强支线，不阻塞主增长闭环，按运营与客户反馈随时穿插安排：多租户安全代码/报表沙箱；基于 `935` 预留的设备级 `DesktopActionDriver` 增量接入本机授权工作目录文件读写/导出（带目录白名单与删改审批）；`Session → Skill / 知识库` 候选自动提炼与深度经营诊断简报。 |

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

