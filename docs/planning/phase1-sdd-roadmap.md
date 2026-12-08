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
5. **私有依赖包（`deepseek-harness`）管理约定**：
   - CI 与发版采用托管私有 npm 源（推荐腾讯云 CODING 制品库 / 阿里云云效 Packages 或 GitHub Packages），在 `.npmrc` 中仅按 scope 定向路由；
   - 本地双仓联调期可通过 `package.json` 的 `pnpm.overrides` 临时指向本地构建产物，验证后发私有版本锁定。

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

### Wave 2：多租户 AI 大脑运行时底座（M2 后端核心 · 6 层自底向上）

> **Wave 2 策略定稿**：
> - 采用**后端底座先行**策略（Wave 2 聚焦引擎、契约与真库闭环验证，Wave 3 全面承接双端 AI-Native 工作台与观测回放 UI）；
> - 严格遵循**自底向上（Bottom-Up）**开发顺序，前置 `apps/job-worker` 骨架并将 LLM 网关升级为独立 **LLM Runtime 层**，确保每一层开工时下层能力与接入端口已全部就绪；
> - `W2-3`（LLM Runtime 层）的具体能力细则待推进至该 Feature 前专项讨论拍板。

| 波次编号与建议 Slug | 推荐 `mai` 工作流 | 强依赖（已就绪下层） | 向上暴露的核心端口 | 核心交付范围与生产级验收标准（DoD） |
|---|---|---|---|---|
| **`W2-1` · `job-worker-bullmq-foundation`**<br/>异步任务引擎底座（前置） | `my-auto-design`（standard） | `packages/redis`、`995`、`984` | `JobQueuePort`（入队/定时/延迟/幂等键）、标准 Worker 注册规范、DLQ 与优雅停机 | 1. 新建 `apps/job-worker` 最小生产骨架（BullMQ 独立进程 + `/healthz` `/readyz` + 优雅停机 + 指数退避重试 + 死信队列 DLQ）；<br/>2. 抽象统一任务入队与注册契约（强制携带 `traceId` / `tenantId` / `idempotencyKey`）；<br/>3. 首批托管 `995`（15 分钟超时僵尸 Hold 回收）与 `984`（`monthly_grant` / `credit_carryover` / `downgrade_switch` / `lifecycle_expiry`）周期守护任务并过真库集成验证。 |
| **`W2-2` · `compliance-guard-and-a2ui-contracts`**<br/>全域合规闸门与 A2UI/HITL 契约底座 | `my-auto-design`（standard） | `packages/shared` | `ComplianceEngine`、`ComplianceRewritePort`、`A2UIBlock` / `HitlDecision` / `HandoffPayload` Zod SSOT | 1. 新建 `packages/compliance`：广告法极限词/行业禁词/平台违禁词高性能 DFA 检测引擎（分级拦截/预警 + 租户词库扩展），输出精确高亮区间 `{ start, end, word, category, reason, severity }`；<br/>2. 实现合规触达时段（8:30–20:00）与 AI 标识强制校验，定义 `ComplianceRewritePort`；<br/>3. 在 `packages/shared` 定稿 `A2UIBlock`（竖向步骤轨、L2 审批卡、违禁词高亮改写卡、余额不足充值引导卡、临时雇佣确认卡、线索交接卡）、`HitlLevel` 与 `HandoffPayload` 契约，100% 单测覆盖。 |
| **`W2-3` · `llm-runtime-layer`**<br/>LLM Runtime 运行时层（开工前专项讨论细化） | `my-auto-feature` 或 `my-auto-design`（待定） | `985`、`995`、`W2-1`、`W2-2` | `LlmRuntimePort`（流式推理/结构化输出/Embedding/多模态扩展位）、`ComplianceRewritePort` 适配器实现 | *（待推进至本项时专项讨论定稿）* 预留核心范围：<br/>1. 多模型供应商统一适配（DeepSeek/Qwen 等，`mock`/`prod` 切换）、场景与档位路由、Prompt Cache 透传、主备 Failover 降级；<br/>2. 与 `985` `MeteringService` + `995` Redis Lua 防穿仓深度闭环（四维 Token + 峰谷时段结算、余额不足结构化信号）；<br/>3. 租户级 RPM/TPM 限流、异常消耗熔断与调用观测（TTFT/耗时/成本毛利归因）；是否含 PG 配置表在开工前讨论拍板。 |
| **`W2-4` · `976-knowledge-base-foundation`**<br/>企业级知识库底座与多租户混合检索（`@lingshu/kb`） | `my-auto-feature`（standard） | `993`、`981`、`978`、`979`、`985` | `KbSearchPort`（多租户+门店优先 Top-K 混合召回、L0 Q&A 信号与带图 Citation）、双端知识库管理与召回测试 API | 1. 新建平台级业务无关包 `@lingshu/kb` 与 PG16 迁移（`pgvector` HNSW + 应用层 `Intl.Segmenter` `tsvector` GIN、零物理外键 + FORCE RLS + 中文 COMMENT），支持三层作用域（品牌通用/门店专属/平台官方只读库）、`contentHash` 去重、有效期过滤与 `kb_search_logs`（30 天清理）；<br/>2. 复用 993 `FileScenePolicyRegistry`（`kb/document`、`kb/image`、`kb/extracted_asset`）+ 981 BullMQ + 978 `ocr.parse`（含 `OcrPageBlock.extractedImages` 扩展）/VLM/`moderation.check`（文本+图片多模态）/`embedding.embedBatch`/`rerank.rerank` 与 `kb.ingest` 聚合结算，落地 Parent-Child/表格原子化/图文锚定/Q&A 四层防碎片化与平滑 Re-index；<br/>3. 借 `CHG-04` 在 `MeteringService` 下沉 `isFrozen`/`FROZEN_READONLY` 全局算力统一硬卡点（同步修复 980 合规路由漏口）并通过跨租户真库集成验收。 |
| **`W2-5` · `agent-worker-dsh-host-and-sse`**<br/>DSH 多租户 Agent Runtime 宿主、流式网关与 HITL | `my-auto-design`（standard） | `982`、`993`、`W2-1`~`W2-4` | `apps/api` SSE 对话网关、`HitlService`、5 大 Cordis 插件、`SessionReplayQueryPort` | 1. 落库 `sessions` 与 `hitl_approvals`（L0/L1/L2 分级审批 + 老板行内改稿 diff 记录，预留渐进式授权与偏好提炼字段）；<br/>2. 新建 `apps/agent-worker` 与 `packages/dsh-plugins`：`tenant-context`（`FROZEN_READONLY` 拦截、`checkAgentAccess`、`LITE` 按次 `agent.temp_hire` 确认流、`maxConcurrency` 并发信号量）、`metering-guard`、`compliance-guard`、`session-pg-cos`（PG 索引 + `993` COS JSONL.zstd 归档）、`lingshu-presets`（总管家 + 获客官/GEO 专员/企微基础客服）；<br/>3. 打通 `apps/api` SSE ↔ 内网 HTTP ↔ `agent-worker` ↔ Redis Stream，支持 `Last-Event-ID` 跨实例断线续流、Abort 中止按实扣费与流内 `event: error` 原位降级。 |
| **`W2-6` · `handoff-bus-and-lead-pool`**<br/>跨 Agent 线索交接总线与统一线索池 | `my-auto-design`（standard） | `W2-5`、`packages/redis` | `emit_lead_handoff` 工具、`LeadQueryPort`、跨会话串联回放契约 | 1. 落库 `leads`（统一线索池与来源归因骨架）与 `session_handoffs`（按 `leadId` 关联 `fromSessionId → toSessionId`，零物理外键 + FORCE RLS）；<br/>2. 实现 `packages/dsh-plugins/handoff-bus`：获客侧幂等产出标准化《线索交接单》→ 发布 Redis `lead/captured` → 自动唤醒下游私域销售 Agent 注入上下文接力跟进，并向商家端推送交接动态；<br/>3. 通过双 Agent 接力与按 `leadId` 串联回放端到端真库验收。 |

---

### Wave 3：商家端 AI-Native 工作台与管理端观测回放（M2 前端核心）

| 产品规划项与 Slug | 推荐 `mai` 工作流 | 依赖 | 核心交付范围与生产级验收标准（DoD） |
|---|---|---|---|
| **`007-web-merchant-workspace`**<br/>商家端画布式 AI 工作台与流式 A2UI | `my-auto-feature`（standard） | `986`, `W2-2`, `W2-4`, `W2-5`, `W2-6` | 1. 激活 `apps/web-merchant` `/workbench` 画布式主工作台（100% 消费 `@lingshu/ui` v4 Token 与组件，严格对照 `docs/design/lingshu-design-v4.html`）；<br/>2. 实现 Fetch SSE 4 生命周期态渲染、无外框对话流 + 原生 A2UI 块 + 竖向步骤轨、L2 HITL 行内改稿（写回 diff 偏好并支持**一键写回知识库**）、违禁词高亮一键合规改写、余额不足/临时雇佣原位确认卡；<br/>3. 交付企业级知识库工作台与 A2UI 入库卡片：文档/表格/独立图片/纯文本/Q&A 上传与有效期设置、异步解析进度、切片原位微调与启停、召回测试沙箱（多路打分+原文/原图溯源）、单店折叠/多店切换，以及消费 976 `kb_search_logs` 的**轻量效果洞察与治理闭环**（收录总量、近 7 天高频引用知识 Top、高频零命中待补问题一键转标准 Q&A、临期/长期 0 命中僵尸知识提醒）。 |
| **`008-admin-llm-runtime-and-session-replay`**<br/>管理端 LLM Runtime 控制台与 Session 回放器 | `my-auto-feature`（standard） | `986`, `W2-3`, `W2-4`, `W2-5`, `W2-6` | 1. 激活 `apps/web-admin`「模型网关 / Agent 模板库 / 任务与队列」运营控制台；<br/>2. 上线跨 Agent `SessionEvent` 时间轴回放器（从腾讯云 COS 读取归档 JSONL.zstd，按 `leadId` 串联上下游会话，展示合规检查、缓存命中与成本毛利，并支持一键 Fork 沙箱复现）；<br/>3. 承接 976 知识库管理端前端补债：平台官方行业只读知识包运营台、跨租户知识库容量/零命中率/延迟观测大盘及入库失败任务重跑入口。 |

---

### Wave 4：业务批处理、桌面执行端与首个增长闭环（M3 交付与内测）

| 产品规划项与 Slug | 推荐 `mai` 工作流 | 依赖 | 核心交付范围与生产级验收标准（DoD） |
|---|---|---|---|
| **`009-business-batch-jobs-and-briefing`**<br/>AI 经营简报与 Skill 候选提炼任务 | `my-auto-design`（standard） | `W2-1`, `W2-4`, `W2-5` | 1. 复用 `W2-1` 已就绪的 `apps/job-worker`，新增每日/每周 AI 经营诊断简报定时生成任务；<br/>2. 新增 `Session → Skill / 知识库` 候选提炼任务（扫描高转化与高频纠偏 `SessionEvent`，产出待确认候选 Skill 与高频话术知识库候选 Q&A）。 |
| **`010-desktop-agent-wss-rpa`**<br/>WSS 信令网关与 Electron 桌面执行端 | `my-auto-feature`（standard） | `986`, `W2-5` | 1. 在 `apps/api` 补齐加密 WSS 网关（设备签名凭证握手、30s 心跳、Redis `deviceId → apiInstanceId` 跨实例 Pub/Sub 路由）；<br/>2. 新建 `apps/desktop-agent`（400×580 极简托盘窗，消费 `@lingshu/ui` v4 Token），集成独立指纹浏览器账号槽位与小红书/抖音拟人去重发布 + 截图直传 COS。 |
| **`011-growth-viral-and-geo-sandwich`**<br/>追爆内容工厂与无官网 GEO 三明治 | `my-auto-feature`（standard） | `007`, `009`, `010` | 1. 追爆热点拆解 + 多平台差异化文案/素材生成 + 经 HITL 审批后派发桌面端发布；<br/>2. 无官网 GEO 探针（豆包/DeepSeek/元宝/Kimi）定时探测排名 + 平台免费托管 Schema.org/JSON-LD 结构化品牌名片页。 |
| **`012-wecom-scrm-and-beta-hardening`**<br/>企微私域承接与内测稳定性加固 | `my-auto-feature`（standard） | `W2-6`, `007`, `011` | 1. 企微官方合规集成（活码归因 + 接收 `lead/captured` 自动带上下文发券跟进 + `-50` 点私域应急透支验证）；<br/>2. 商家端文档式 AI 经营简报上线；<br/>3. 完成多租户越权渗透测试、并发压测防穿仓验证与首批种子商家内测发版。 |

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

