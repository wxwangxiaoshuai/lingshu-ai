# PRD：DSH 多租户 Agent Runtime 宿主内核、流式网关与基础持久化（W2-5a）

> 状态：draft | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：`BRIEF.md`、`context/_INDEX.md`、`docs/system-technical-architecture.md`、`docs/phase1-engineering-architecture.md`、2026-12-09 需求对齐共识

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  Wave 2 前四层底座——异步任务引擎（981 `apps/job-worker`）、全域合规闸门与 A2UI/HITL/Handoff 契约（980 `@lingshu/compliance` + `@lingshu/shared`）、全模态模型执行与治理底座（979/978/977 `@lingshu/model-runtime`）及企业级知识库（976 `@lingshu/kb`）——均已通过真库验收并就绪。但平台尚缺少将这些底座有机串联的多租户 Agent 运行时内核：
  1. 若将长耗时 Agent 推理循环直接耦合在 `apps/api` 中，会拖垮 I/O 控制面并导致故障域扩散；
  2. 若直接沿用单机 CLI 形态的本地文件/Shell 工具，将破坏 SaaS 无状态水平扩展与多租户安全隔离；
  3. 缺乏跨实例断线续流、同会话排队合并、租户并发隔离、检查点保底与预算/步数/死循环护栏时，用户在网络抖动、连发多条消息或中途中断时会丢失成果，且单租户异常循环可能空耗算力或波及“吵闹邻居”。
- **目标**：
  基于精选 `deepseek-harness`（DSH）Headless Core + Seam 包，交付多租户无状态独立进程 `apps/agent-worker`、原生 Cordis 插件集 `packages/dsh-plugins`、`agent_sessions`/`agent_runs` 持久化模型与 `apps/api` 跨实例 SSE ↔ Redis Stream 流式网关，同时优雅承接商家端 B2B 多模态对话工作台与未来 B2C 私域/企微连发自动客服，并为 W2-5b（971 分级 HITL/数据驱动数字员工/技能/偏好记忆/回放观测）与 W2-6（跨 Agent 线索交接）提供零返工扩展位。
- **成功指标**：
  - **流式体验与断线续流**：SSE 转发额外开销 P95 ≤ 50ms；TTL 窗口内携带 `Last-Event-ID` 跨实例重连 0 丢帧；用户主动中止（Abort）在 2 秒内停止上游生成与工具派发并精确结算已消耗积分。
  - **多租户与安全隔离**：100% 业务表显式 `tenant_id` + PG `FORCE RLS` + 零物理外键；Redis 与 COS 100% 租户前缀隔离；0 本地 fs/shell/terminal/sandbox-local 依赖引入。
  - **成本、合规与上下文治理**：5 层 Cache-Friendly 前缀装配确保前 3 层跨轮次零动态污染；双通道输出合规实现 B2B 零阻塞高亮标注 + B2C 整条缓冲审改；步骤级检查点保底避免中途失败重复扣分；100% Run 受步数、积分预算、重复调用与连续失败四重熔断保护。
  - **观测完整性**：100% 运行记录落库 `agent_runs`，完整采集 4 维指标并精准区分“用户主动中止（首字前/输出中途/工具中）”与“意外断连”。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家主理人 / 店长 / 门店运营 | 在商家端 AI 工作台发文字、菜品图/海报或价目表 PDF，并可能连续追问 | 作为商家用户，我希望发消息（含图片/文档附件）后能实时看到思考过程、步骤进度、流式回复和 A2UI 卡片，连发补充消息能自动排队合并，刷新或切网后自动续流不丢字，以便顺畅完成日常经营任务。 | FR-01, FR-02, FR-05, FR-09 |
| US-02 | 商家主理人 / 店长 / 门店运营 | AI 生成方向偏离、耗时过长，或中途遇到余额不足/模型故障 | 作为商家用户，我希望随时可立即停止生成不再继续扣分，同时前面已完成工具步骤的成果被检查点保留，充值或说“继续”即可无缝衔接不重复花钱。 | FR-03, FR-05, FR-10 |
| US-03 | 商家主理人 / 店长 / 门店运营 | 咨询品牌/商品知识或生成待发布营销文案 | 作为商家用户，我希望 AI 自动检索企业知识库并在流式回复末尾毫秒级高亮标出广告法风险词与替换建议，外发前严格合规拦截，且长篇资料不会撑爆上下文窗口。 | FR-06, FR-07, FR-08, FR-09 |
| US-04 | 平台内部服务（W2-6 Handoff / 未来企微私域 `wecom_basic` / Job Worker） | 线索自动交接、微信私域客户连发多条短消息或后台定时经营任务 | 作为平台编排与私域服务，我希望通过无头端口唤醒数字员工，支持防抖聚合连发消息与整条缓冲审改后再发给 C 端客户，并按门店协同权限共享线索会话。 | FR-02, FR-04, FR-09, FR-11 |
| US-05 | 平台运维与研发团队 | 高并发多租户运行、版本发布与后续 W2-5b/W2-6 演进 | 作为平台运维与研发，我希望 `agent-worker` 与 `api` 无状态独立扩缩容、按套餐并发限流防吵闹邻居、优雅停机不留僵尸锁，并沉淀完整的 4 维运行指标与插件挂点。 | FR-01, FR-02, FR-04, FR-08, FR-11 |

---

## 3. 总体业务流程

### BF-01：商家对话发起、排队合并、多租户执行与跨实例 SSE 断线续流

**参与者与起止**：商家用户（Web 端）→ `apps/api`（控制面与 SSE 网关）→ Redis（写锁/排队队列/并发信号量/Stream）→ `apps/agent-worker`（DSH 宿主）→ PG / 979 Model Runtime / 976 KB / 980 Compliance / 993 COS。起于用户发送消息（含可选附件与 `thinkingMode`）或携带 `Last-Event-ID` 重连，止于 `done`/`error` 帧送达、步骤检查点归档完成、排空待处理队列并释放锁与并发槽。

```mermaid
flowchart LR
    A[商家发消息含可选附件 / 重连] --> B{API 鉴权、可见性与入口预检}
    B -->|无权/冻结/积分余额<=0| E1[返回 401/403/402 AppError]
    B -->|携带 Last-Event-ID 续流| S1[按 Stream ID 补发 Redis Stream 帧]
    S1 -->|ID 已过期| E2[返回 AGENT_STREAM_EXPIRED 引导拉取快照]
    S1 -->|正常| S2[持续推送至 done/error]
    B -->|新消息| C{同会话是否有活跃 Run?}
    C -->|是且策略=QUEUE_COALESCE| Q1[入 Redis 会话队列上限5条, 返回排队回执]
    C -->|是且策略=REJECT| E3[返回 409 AGENT_SESSION_BUSY]
    C -->|否| D[申请租户并发槽与写锁, 落库 agent_runs 派发 Worker]
    D --> F[DSH Scope 执行: 5层装配 -> Model Runtime -> A2UI/思考流 -> Tool治理 -> 步骤检查点]
    F --> G[尾帧合规策略: B2B 零阻塞高亮标注 / B2C 缓冲审改]
    G --> H[写入 Redis Stream -> API XREAD 推送 SSE]
    F --> I[归档 PG+COS JSONL.zstd 与 4维指标; 若队列非空则 Coalesce 合并拉起下一轮, 否则释放锁与并发槽]
```

**流程说明**：
1. `apps/api` 校验登录态、`workspace.chat` 权限、会话 `visibilityScope` 可见性、租户状态与入口积分快速预检（账户非冻结且净可用积分 > 0，不预扣）（BR-02）；若携带 `fileIds`，校验 993 文件租户归属与 `CONFIRMED` 状态（FR-09）；
2. 若同会话已有活跃 Run：按 `SessionQueuePolicy` 处理——默认 `QUEUE_COALESCE` 将新消息入 Redis 队列（单会话最多排队 5 条），待当前 Run 收敛后自动将队列中 1~N 条消息合并（Coalesce）为下一轮统一输入并拉起新 Run；`REJECT` 模式返回 `409 AGENT_SESSION_BUSY`（BR-03）；
3. 申请租户级并发信号量（依据 `cloudConcurrencyLimit`）与同会话分布式写锁，创建 `agent_runs`（`RUNNING`）后经内网 HTTP 派发至任意无状态 `apps/agent-worker` 实例；
4. `agent-worker` 在 `dsh-scope` 内执行 5 层上下文装配（FR-06）、经 979 Model Runtime 流式推理（支持 `thinkingMode` 与 VLM 图片附件，FR-03）、实时输出 `thinking.delta`、`step.update`、`text.delta` 与 `a2ui.surface`（FR-09）、经 Tool Plane 治理管线执行工具（FR-07），并在每完成关键步骤后增量落盘检查点（FR-05）；
5. 输出结束前执行双通道合规策略：B2B 工作台执行毫秒级 980 DFA 扫描并在命中时下发 `compliance.annotate`（含原文精确 `start`/`end` 偏移供前端高亮与一键改写）；B2C/私域通道执行 `BUFFER_BEFORE_SEND` 整条审改（FR-09、BR-07）；
6. 首轮收敛后异步由低成本快模型提炼 8~16 字语义标题（即时标题先由首条消息清洗截断 ≤24 字占位）（FR-04）；收敛完成归档 COS 与 4 维指标，排空队列或释放锁与并发槽。

---

### BF-02：用户主动中止（Abort）与意外断连（Disconnect）分流

**参与者与起止**：商家用户 → `apps/api` → Redis 控制通道 → `apps/agent-worker` → 979 Model Runtime / PG / COS。起于用户点击“停止生成”或网络意外断开，止于 Run 收敛落库并记录准确中断语义。

```mermaid
flowchart TD
    A[运行中的 Agent Run] --> B{连接/控制事件}
    B -->|用户调用取消接口| C[API 校验归属, 发送 Redis Cancel 信号并清空该会话待执行队列]
    C --> D[Worker 触发 AbortController 并打标 abortTiming]
    D --> E[中止上游 LLM 流 / 跳过后续工具, 按实际消耗结算并保留已完成步骤检查点]
    E --> F[落库 TurnEndReason=USER_ABORTED, 推送 done 帧并释放锁]
    B -->|仅 SSE TCP 意外断开| G[API 监听 raw close 标记 clientDisconnected=true, 不发 Cancel 信号]
    G --> H[Worker 继续后台执行至本轮完成, 保留 Redis Stream 与 COS 归档]
    H --> I[用户重连携 Last-Event-ID 续流或刷新拉取完整会话快照]
```

**流程说明**：
- 显式调用取消端点才判定为用户主动中止，同步清空当前会话未执行的排队消息（避免“刚点停止又自动跑下一条”），按中断瞬间精确记录 `abortTiming`（`BEFORE_FIRST_TOKEN` / `DURING_STREAMING` / `DURING_TOOL`），立即止损并保留已完成步骤的检查点成果（FR-10、BR-10）；
- 仅客户端 SSE TCP 断开（未调取消接口）不杀停后台 Run，后台继续跑完本轮（受单轮最大超时兜底）并独立标记 `clientDisconnected=true`，供 W2-5b 观测大盘区分隐性流失/网络抖动与主动中止。

---

### BF-03：无头后台唤醒（Headless Launch，W2-6 与私域/事件驱动基座）

**参与者与起止**：内部调用方（W2-6 Handoff 调度器 / 未来企微私域通道 / Job Worker）→ `AgentSessionLauncherPort` → `apps/agent-worker` → PG / COS。

```mermaid
flowchart LR
    A[内部服务传入 TenantContext + 可选 HandoffPacket/谱系/策略] --> B[按策略执行 DEBOUNCE_COALESCE 或排队与并发槽校验]
    B --> C[创建/复用 agent_sessions 写入谱系字段、visibilityScope 与 seed 上下文]
    C --> D[无 SSE 订阅者模式下执行 DSH Agent Loop]
    D --> E[按 BUFFER_BEFORE_SEND 合规审改输出并归档 COS JSONL.zstd 与 4维指标]
    E --> F[返回 runId / turnEndReason / 最终合规输出与汇总指标]
```

**流程说明**：
- 通过 `AgentSessionLauncherPort` 解耦执行引擎与 HTTP SSE 通道，支持无浏览器连线后台执行，支持 `DEBOUNCE_COALESCE`（预留 `debounceMs` 防抖聚合私域连发短消息）与 `BUFFER_BEFORE_SEND`（整条合规审改后输出），并完整落库 W2-6 谱系字段与 `STORE_SHARED` 门店协同可见性（FR-11）。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 独立进程 `apps/agent-worker` 启动、运行或收到停机信号 | 经 Zod 校验的环境变量、PG/Redis/COS 连接配置与精选 DSH Headless Core + Seam 包 | 1. 仅集成 DSH 纯净 Headless Core + Seam 包（`cordis`、`dsh-scope`、`dsh-session`、`dsh-session-persistence`、`dsh-session-projection`、`dsh-system-prompt`、`dsh-tools`、`dsh-agent`、`dsh-agent-loop`、`dsh-llm`、`dsh-tool-executor-native`、`dsh-guard`、`dsh-compaction`、`dsh-session-checkpoint-policy`、`dsh-token-meter`），严禁引入 `fs-local`/`shell`/`terminal`/`sandbox-local`/`llm-deepseek`；<br>2. 在 `packages/dsh-plugins` 封装多租户原生 Cordis 插件集并装配进无状态 `apps/agent-worker`；<br>3. 暴露 `/healthz`（零外部依赖）与 `/readyz`（探活 PG/Redis），监听 `SIGTERM`/`SIGINT` 执行 15 秒宽限优雅停机（置 `/readyz` 为 503、排空在途 Run、释放写锁与并发槽、刷盘日志）。 | `apps/agent-worker` 可独立启动、水平扩缩容并安全停机；缺关键配置时 Fail-Fast 退出。 | BR-05, NFR-01, NFR-02 |
| FR-02 | 商家发起对话或内部无头唤醒请求进入运行时 | `TenantContext`（含 `tenantId`、`storeId`、`userId`、`role`、`traceId`、`entitlements`）、目标 `sessionId`、`SessionQueuePolicy` | 1. `tenant-context` 插件通过 DSH `dsh-scope`（`agentCtx`）将不可变 `TenantContext` 隔离注入当前 Run 作用域，确保单进程多租户并发执行零串扰；<br>2. 入口执行租户状态校验（非冻结/归档）与快速积分预检（账户非冻结且净可用积分 > 0，不预扣）；<br>3. 申请租户级 Redis 并发信号量，上限取 `entitlements.cloudConcurrencyLimit`（缺省按套餐默认兜底），超限返回 `429 AGENT_CONCURRENCY_LIMITED`；<br>4. 同 `sessionId` 采用 Redis 分布式写锁（Watchdog 续期）保证单写者，并按 `SessionQueuePolicy` 处理并发入参：`QUEUE_COALESCE`（默认，入 Redis 队列上限 5 条，当前 Run 结束前合并 1~N 条待处理消息拉起下一轮；超限返回 `429 AGENT_SESSION_QUEUE_FULL`）、`DEBOUNCE_COALESCE`（预留 `debounceMs` 静默聚合窗口服务未来私域连发）、`REJECT`（返回 `409 AGENT_SESSION_BUSY`）；<br>5. Run 结束、中止或异常时在 `finally` 中保证释放写锁与并发槽。 | 同进程多租户严格隔离；同会话写操作串行一致且优雅支持连续追问与未来私域连发聚合；吵闹邻居被按套餐并发限流。 | BR-01, BR-02, BR-03 |
| FR-03 | Agent Loop 发起每一步 LLM 推理 | 装配后的多轮消息（含多模态图片附件）、工具声明、模型路由目标、可选 `thinkingMode`（`AUTO`/`DEEP`）、`AbortSignal` 与 `maxRunCredits` | 1. `llm-model-runtime` 插件将 DSH `dsh-llm` 桥接至 979 `@lingshu/model-runtime`（严禁直连模型供应商），复用 979 的 2 档智能路由、流式输出（含 `reasoning_content` / `prompt_cache_hit_tokens` / 分片 `tool_calls`）、VLM 视觉输入、容灾切换、脱敏观测及单步 Hold/Commit/Release 精确结算；<br>2. 支持可选 `thinkingMode`（`AUTO` 默认交由 979 智能分级，`DEEP` 显式路由至强推理档位）；<br>3. 维护单次 Run 累计积分预算上限 `maxRunCredits`（全局默认兜底 `500` 积分，支持调用方及后续 971 员工配置覆写），每步调用前校验剩余预算，触顶立即熔断（`TurnEndReason=BUDGET_EXCEEDED`）；<br>4. 透传 `AbortSignal` 以便中止时立即断流并结算实际消耗；汇总本次 Run 的总积分消耗与 Token/Cache 数据。 | 全部 LLM 调用受 979 统一治理与精确计费；支持智能/深度思考切换与 VLM 读图；Run 级积分预算可控、消耗可归因。 | FR-04, FR-08, BR-04 |
| FR-04 | 创建/更新/归档/软删会话或启动/收敛一次 Agent Run | 会话元信息、可见性、谱系字段、运行起止时间戳、模型/工具执行记录、中断信息 | 1. 在 `@lingshu/db` 落地 `agent_sessions` 与 `agent_runs` 两张表（零物理外键、逻辑外键建索引、全中文表/列 `COMMENT`、强制 `tenant_id` + PG `FORCE RLS`）；<br>2. `agent_sessions` 维护租户/门店/创建人归属、`visibilityScope`（`PRIVATE` / `STORE_SHARED` / `TENANT_SHARED`）、标题、状态（`ACTIVE`/`ARCHIVED`）、软删标记（`deletedAt`，COS 归档留存备查）、事件计数、COS 归档指针（`archiveFileId` / `archiveVersion`），并预埋 W2-6 谱系字段（`parentSessionId`、`rootSessionId`、`rootTraceId`、`handoffId`、`leadId`、`spawnSource`、`inheritedEventCount`）；<br>3. **会话标题生命周期**：首条用户消息清洗去换行截断（≤24 字）作为即时标题；首轮收敛后异步调用低成本快模型提炼 8~16 字业务语义标题（失败静默保留截断标题）；支持用户手动重命名；<br>4. `agent_runs` 完整记录 `turnEndReason`、`abortTiming`、`clientDisconnected`、`thinkingMode` 及 4 维运行指标：时延维（`ttftMs`/`firstStepMs`/`totalDurationMs`）、工具维（`toolCallCount`/`toolSuccessCount`/`toolErrorCount`/`toolTotalMs`）、缓存与 Token 维（`inputTokens`/`outputTokens`/`cacheHitTokens`/`cacheHitRateBps`）、成本与有效率维（`consumedCredits`/`wastedCredits`/`wastedCreditRatioBps`）。 | PG 中持久化完整的会话索引、权限可见范围、谱系关系与 4 维运行观测指标，支持归档与软删，供 W2-5b 回放/大盘与 W2-6 交接直接消费。 | FR-05, FR-10, FR-11, BR-01, BR-09 |
| FR-05 | 会话加载历史、关键步骤检查点落盘或 Run 结束归档 | `sessionId`、DSH `SessionEvent` 增量事件列表（含多模态附件指针）、写锁归属令牌 | 1. `session-pg-cos` 插件实现 DSH `SessionPersistence` 契约：会话索引与检查点元数据存 PG，全量 `SessionEvent` 序列化为 JSONL 经 Zstd 压缩（`.jsonl.zst`）写入 993 通用对象存储底座（私有 `SERVER_ONLY` 场景 `agent/session_archive`，路径严格归属 `tenants/{tenantId}/...`）；<br>2. **步骤级检查点保底（Checkpoint Persistence）**：结合 `dsh-session-checkpoint-policy`，每完成关键步骤（工具执行完成/阶段产出）即增量刷盘检查点，确保中途因预算触顶、模型故障或用户主动中止中断时，已完成步骤的事实与半成品全部保留，用户充值或发“继续”即可无缝衔接不重复扣分；<br>3. 写入前校验写锁仍有效，归档成功后原子更新 `agent_sessions` 的 `archiveFileId`、`archiveVersion` 与 `eventCount`；后续轮次在任意 `agent-worker` 实例按 `archiveFileId` 解压还原投影上下文。 | 会话历史全量无损归档至租户隔离 COS；中途中断不丢已完成步骤成果；任意 Worker 实例可无缝接管续聊。 | FR-02, FR-04, BR-01 |
| FR-06 | 每轮推理前构建模型输入上下文，或工具输出/历史长度超限时 | 系统底线、默认总管家基础人设、租户/门店画像、历史事件、本轮用户输入（含附件指针）及工具返回 | 1. **Cache-Friendly 5 层前缀装配**：严格按 ① 平台安全与输出协议底线 → ② 数字员工 Preset 人设、可用 Tool 声明与 Skill 目录摘要（W2-5a 仅内置 1 个默认「AI 经营总管家 `orchestrator`」基础人设，预留 W2-5b 数据驱动 Preset/Skill 注入槽）→ ③ 租户/门店基础画像与偏好记忆插槽（预留 W2-5b L3 记忆槽）→ ④ 历史对话与 Compaction 滚动摘要 → ⑤ 本轮瞬时尾注（东八区当前时间、门店上下文、文档附件摘要指针等动态信息）装配，禁止动态内容污染前 3 层；<br>2. **Token 预算分配器**：按模型上下文窗口动态分配各层预算；<br>3. **微观压缩（Tool Result Spill）**：单次工具返回超过安全阈值时，截断保留结构化摘要进入上下文，完整脱敏内容转存 993 COS 私有场景 `agent/tool_spill` 并附引用说明；<br>4. **宏观压缩（Rolling Summary Compaction）**：历史上下文逼近窗口水位时，调用 `dsh-compaction` 生成滚动摘要替换早期轮次，COS 全量事件保持无损。 | 跨轮次稳定命中 Prompt Cache；长工具输出与超长多轮会话不撑爆上下文窗口。 | FR-05, FR-07, BR-06 |
| FR-07 | Agent 决定调用工具或系统注册扩展能力 | 工具名、JSON 参数、`TenantContext`、工具治理配置（含 `timeoutMs` / `retryable`） | 1. 统一在 Tool Plane（`ctx.tools`）承载所有工具，强制经过 `tools/pre-execute`（RBAC 权限检查、参数 Zod 校验、980 合规前置闸门、W2-5b HITL 挂点预留）与 `tools/post-execute`（敏感信息脱敏、Spill 截断、耗时与成败统计、审计埋点）；<br>2. **工具分级超时与容错**：每个工具声明分级 `timeoutMs`（默认检索/合规类 10s，外部 MCP/慢工具上限 60s）与 `retryable`；单次超时或业务错误包装为结构化工具错误交回模型自主降级，不直接粗暴杀停整轮 Run；连续失败达阈值交由 `harness-guard` 熔断；<br>3. 内置首批生产工具：`kb_search`（对接 976 `KbSearchPort`，强制透传租户/门店上下文与 `callerSource='agent_tool'`，返回带文档/切片/内嵌图溯源结果）、`compliance_check` 与 `compliance_rewrite`（对接 980 `ComplianceGuardService`）；<br>4. 按 DSH Capability Seam 预留标准抽象端口：`McpToolProvider`（外部 MCP 工具挂点）、`SandboxExecutorPort`（代码执行沙箱挂点，W2-5a 不启动容器）及未来桌面 RPA 工具注册协议。 | 工具调用 100% 受权限、分级超时、合规与预算治理；知识库检索与合规改写开箱即用；MCP 与 Sandbox 可平滑热插拔。 | FR-06, FR-08, BR-05 |
| FR-08 | Agent Loop 多步推进与工具连续调用期间 | 当前步数、已消耗积分、历史工具调用签名、连续工具失败次数 | `harness-guard` 插件基于 `dsh-guard` 落地四重实时熔断护栏：<br>1. 步数上限（`maxSteps`，全局默认兜底 `12`，支持调用方/后续 971 覆写）超限触发 `MAX_STEPS_EXCEEDED`；<br>2. 单次 Run 累计积分触及 `maxRunCredits`（全局默认兜底 `500`）触发 `BUDGET_EXCEEDED`；<br>3. 重复调用检测（相同工具与等价参数连续出现达到阈值）拦截并触发纠偏或 `LOOP_DETECTED`；<br>4. 连续工具失败达到阈值（默认 `3` 次）触发 `TOOL_FAILURE_CIRCUIT_OPEN` 熔断降级。<br>所有触发事件写入脱敏结构化日志并沉淀到 `agent_runs.turnEndReason`。 | 杜绝死循环与异常重试空耗算力，保障成本与稳定性红线。 | FR-03, FR-04, FR-07, BR-04 |
| FR-09 | 商家端管理会话、发送多模态消息、订阅 SSE 流或携带 `Last-Event-ID` 重连 | 商家登录 Cookie、`X-Store-Id`、`X-Trace-Id`、消息体（含可选 `fileIds`、`thinkingMode`）或 `Last-Event-ID` | 1. 在 `apps/api` 提供物理隔离的商家端接口（`/api/v1/merchant/agent/*`）：创建会话、游标分页查询会话列表（`CursorResult`）、查询会话详情与历史消息、重命名/手动归档/软删会话、发起对话并订阅 SSE 流、按 `runId` + `Last-Event-ID` 断线续流；<br>2. **多模态附件直通**：支持消息携带 993 已确认 `fileIds`（强制校验租户归属），图片类直通 979 VLM 视觉输入，文档类作为结构化引用进入上下文/工具，严禁大文件经 API 内存中转；<br>3. **扩展 SSE 流式协议**：在 `@lingshu/shared` 增量扩展 `thinking.delta`（脱敏思考流，前端折叠）与 `compliance.annotate`（尾帧命中词原文 `start`/`end` 精确偏移、`matchedText`、`severity`、`suggestedReplacement` 供前端原位高亮与一键改写）；`done` 附带 `runId`、`turnEndReason`、`usagePoints`；模型文本经 980 `A2UIMixedStreamParser` 拆分为 `text.delta` 与 `a2ui.surface`（坏 JSONL 仅单块降级不中断流）；<br>4. **双通道输出合规策略（`outputComplianceMode`）**：`POST_AUDIT_ANNOTATE`（商家端默认）零阻塞流式推送并在 `done` 前毫秒级 980 DFA 扫描下发 `compliance.annotate`；`BUFFER_BEFORE_SEND`（私域/无头通道可选）整条缓冲扫描，命中 `BLOCK` 自动静默改写并二次 DFA 复检后才输出；<br>5. 全部事件经 `SseEvent` 写入 Redis Stream（`ls:{tenantId}:agent:stream:{runId}`），`apps/api` 任意实例 `XREAD` 推送；过期 ID 返回 `410 AGENT_STREAM_EXPIRED`。 | 跨实例无缝 SSE 实时对话与断线续流；支持图/文多模态输入、思考流折叠、A2UI 安全交错渲染与命中词原位高亮。 | FR-02, FR-05, BR-07, NFR-03 |
| FR-10 | 用户点击“停止生成”或客户端 SSE TCP 连接意外断开 | `runId`、`TenantContext`（主动取消接口）或 HTTP `raw close` 事件 | 1. 提供幂等取消接口 `POST /api/v1/merchant/agent/runs/:runId/cancel`，校验租户与会话可见性归属后，清空该会话未执行的排队消息并通过 Redis 控制通道通知目标 `agent-worker`；<br>2. Worker 收到取消信号后立即触发 `AbortController`，按当前执行阶段精确打标 `abortTiming`（`BEFORE_FIRST_TOKEN` / `DURING_STREAMING` / `DURING_TOOL`），中止上游模型流与后续步骤，结算真实已耗积分、保留已完成步骤检查点，推送 `done` 帧并落库 `TurnEndReason=USER_ABORTED`；<br>3. 仅客户端 SSE TCP 断开而未调用取消接口时，不发取消信号，在 `agent_runs` 记录 `clientDisconnected=true`，后台继续执行至本轮结束并保留 Redis Stream 供重连续流。 | 精准区分主动中止与网络断连；主动中止快速止损并清空未执行队列；网络抖动不误杀长任务。 | FR-03, FR-04, FR-05, FR-09, BR-10 |
| FR-11 | 内部服务发起无头会话唤醒，或 W2-5b / W2-6 挂载扩展插件 | `TenantContext`、目标 `agentCode`、初始输入（含可选附件）、可选 980 `HandoffPacket` / 谱系字段 / `seed` 事件 / 策略配置 | 1. 导出 `AgentSessionLauncherPort`，支持无 SSE 客户端场景下创建或唤醒会话并运行至终态，支持注入脱敏 `HandoffPacket` 简报与 `seed`/`inheritedEventCount`，支持指定 `visibilityScope`（交接默认 `STORE_SHARED`）、`SessionQueuePolicy`（含 `DEBOUNCE_COALESCE` 预留参数）与 `outputComplianceMode`（私域默认 `BUFFER_BEFORE_SEND`）；<br>2. 在 `packages/dsh-plugins` 与宿主装配层预留标准扩展挂点：`HitlGatePort`、`PresetResolverPort`、`SkillCatalogPort`、`MemorySlotPort`（供 W2-5b 971 接入）及 `HandoffBusPort`、`SubagentPort`（供 W2-6 接入）。 | 无需前端连线即可后台驱动 Agent 运行并优雅承接私域与跨 Agent 交接；W2-5b 与 W2-6 零改表、零重写主循环即可平滑接入。 | FR-04, FR-06, FR-07, BR-11 |

### 4.2 变更需求

无（本需求为 Wave 2 新增 Agent Runtime 核心底座，复用 976/979/980/982/993/997 既有公开 Port 与契约，不破坏既有模块外部行为；在 `@lingshu/shared` 增量扩展 `AgentRunId`、Agent 枚举、`SseEventType`（`thinking.delta` / `compliance.annotate`）、`AGENT_*` 错误码与 `RedisKeys` 构造器，并在 993 `FileScenePolicyRegistry` 注册两个 `SERVER_ONLY` 私有场景）。

---

## 5. UI 视觉与交互（按需）

本需求（972 / W2-5a）为纯后端与 Agent 运行时底座，不涉及 `packages/ui`、`apps/web-*` 或 `apps/desktop-agent` 的界面改动，故省略高保真静态原型与 UI 交互章节。

- **面向 Wave 3 前端的协议对齐**：
  - SSE 事件严格遵循 `@lingshu/shared` 的 `SseEvent` 协议：`step.update`、`thinking.delta`（折叠思考过程）、`text.delta`、`a2ui.surface`、`compliance.annotate`（精确原文 `start`/`end` 偏移供复用 `@lingshu/ui` `TextMark` 原位高亮命中词与一键改写）、`done`（含 `runId`、`turnEndReason`、`usagePoints`）与 `error`（含 `code`、`message`、`retryable`、`action`、`traceId`）；
  - 972 交付的会话归档/软删、标题重命名、排队回执与多模态附件指针均按统一 `ApiResult` / `CursorResult` 返回，供 Wave 3 商家端工作台直接消费。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **多租户四重强隔离**：所有商家侧 DB 读写签名必须显式传入必填 `tenantId: TenantId`（优先 `createTenantScope`/`tenantWhere`）并启用 PG `FORCE RLS`；Redis Key 强制前缀 `ls:{tenantId}:agent:*`；COS 归档、Spill 与附件访问强制校验租户归属；单进程内通过 DSH `dsh-scope` 隔离每个 Run 的 `TenantContext`，严禁跨租户共享可变状态。 | FR-02, FR-04, FR-05 |
| BR-02 | **权限、可见性与入口准入**：商家端会话接口必须校验 `workspace.chat` 权限（`platform_admin` 严禁越权调用 `/api/v1/merchant/*`）；按 `visibilityScope` 隔离读写：`PRIVATE` 仅创建人可读写（`tenant_owner` 可只读审计），`STORE_SHARED` 同 `storeId` 成员与 `tenant_owner` 可读写，`TENANT_SHARED` 全租户成员可读写；租户处于 `FROZEN_READONLY`/`ARCHIVED` 或会话已 `ARCHIVED` 时禁止发起新 Run（仅只读）；入口执行积分账户快速预检（账户非冻结且净可用积分 > 0，不预扣），不满足即返回 `TOPUP_CREDITS` 或冻结提示。 | FR-02, FR-04, FR-09 |
| BR-03 | **同会话单写者、排队合并与租户并发信号量**：同一 `sessionId` 同一时刻仅允许 1 个活跃 Run 持有 Redis 写锁（Watchdog 续期）；并发消息按 `SessionQueuePolicy` 处理：`QUEUE_COALESCE`（默认，单会话排队上限 5 条，当前 Run 结束前合并 1~N 条排队消息拉起下一轮；主动 Abort 时清空待执行队列）、`DEBOUNCE_COALESCE`（预留私域静默防抖聚合）、`REJECT`（返回 `409 AGENT_SESSION_BUSY`）；同一租户活跃 Run 总数不得超过套餐 `cloudConcurrencyLimit`，超限返回 `429 AGENT_CONCURRENCY_LIMITED`；任何退出路径必须在 `finally` 释放锁与并发槽。 | FR-02, FR-09, FR-10, FR-11 |
| BR-04 | **计费归因与整数精度**：所有 LLM 调用必须经 979 `@lingshu/model-runtime` 完成单步 Hold/Commit/Release 精确扣费，Agent Runtime 严禁绕过 979 自行扣分；Run 级 `maxRunCredits`（默认 `500`）与 `maxSteps`（默认 `12`）作为熔断上限与汇总归因；积分一律整数，命中率/无效消耗占比一律万分比 `bps` 整数（0..10000），严禁浮点数。 | FR-03, FR-04, FR-08 |
| BR-05 | **纯净 Headless 与零本地副作用红线**：`apps/agent-worker` 与 `packages/dsh-plugins` 严禁引入 `fs-local`/`shell`/`terminal`/`sandbox-local`/`llm-deepseek`；严禁在进程内存保存跨请求的会话状态或鉴权状态；W2-5a 严禁启动重型 Sandbox 容器，仅保留 `SandboxExecutorPort` 抽象契约；所有工具声明分级 `timeoutMs`（默认 10s，最高 60s）。 | FR-01, FR-07 |
| BR-06 | **Cache-Friendly 前缀不变式**：5 层上下文装配必须保证第 1~3 层（平台底线、Preset/工具/Skill 目录、租户/门店画像）在单会话多轮次内字节级稳定，禁止将当前时间戳、随机 `traceId` 或瞬时状态拼入前 3 层；动态信息一律放入第 5 层瞬时尾注。 | FR-06 |
| BR-07 | **A2UI 流式降级与双通道合规策略**：模型输出经 980 `A2UIMixedStreamParser` 解析，坏 JSONL 或非法组件仅就地降级为纯文本摘要不中断流；外发写工具 100% 经过 `tools/pre-execute` 强拦截；纯文本输出按 `outputComplianceMode` 执行：`POST_AUDIT_ANNOTATE` 零阻塞流式输出并在 `done` 前执行毫秒级 DFA 扫描下发 `compliance.annotate`（精确 `start`/`end` 区间供前端高亮），`BUFFER_BEFORE_SEND` 整条审改并二次 DFA 复检通过后才投递。 | FR-07, FR-09, FR-11 |
| BR-08 | **脱敏与隐私红线**：结构化日志、`thinking.delta`、`agent_runs`、`agent/tool_spill` 与 COS 归档不得泄露模型 API Key、用户 Cookie/Session Token、内部系统提示词原文或未脱敏敏感凭证；未预期系统异常对外一律脱敏为 `SYS_INTERNAL_ERROR`。 | FR-01, FR-04, FR-05, FR-07, FR-09 |
| BR-09 | **数据建模红线**：`agent_sessions` 与 `agent_runs` 严禁物理外键（`FOREIGN KEY` / `REFERENCES`），所有逻辑外键列建索引，每张表与每个业务字段带中文 `COMMENT`；软删除会话仅置 `deleted_at`（对普通列表不可见），COS 归档按合规策略留存备查；严禁在 `@lingshu/db` 之外直引 `drizzle-orm` 或裸调 `db.transaction()`。 | FR-04 |
| BR-10 | **主动中止与意外断连语义分离 + 步骤检查点保底**：仅显式取消接口将 `turnEndReason` 记为 `USER_ABORTED` 并记录 `abortTiming`、清空该会话待执行队列；单纯 SSE TCP 断开仅记 `clientDisconnected=true`，后台继续执行至本轮结束；任何中途中断（主动中止/预算触顶/模型故障）均保留已完成步骤的检查点成果。 | FR-05, FR-09, FR-10 |
| BR-11 | **W2-5b 与 W2-6 零返工边界**：W2-5a 确定的 `agent_sessions` 谱系与可见性字段、`agent_runs` 4 维指标字段及插件扩展挂点作为稳定契约，W2-5b（971）与 W2-6 通过新增表与注册插件扩展，不破坏既有接口与数据模型。 | FR-04, FR-11 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **无状态水平扩展**：`apps/api` 与 `apps/agent-worker` 支持多实例独立部署与任意节点间断线续流，进程重启不丢失已归档会话与步骤检查点。 | 本地双实例/跨连接模拟测试 + 静态检查无进程内业务状态存储。 |
| NFR-02 | **优雅停机与防僵尸资源**：`SIGTERM`/`SIGINT` 下 15 秒内排空在途 Run、释放 Redis 写锁与并发槽、关闭 PG/Redis 连接池；异常崩溃后 Watchdog 锁 TTL 到期自动释放，避免永久锁死会话。 | 集成测试验证停机信号处理与锁过期自愈。 |
| NFR-03 | **流式与控制面响应延迟**：SSE 网关转发额外延迟 P95 ≤ 50ms；写锁与并发槽申请 P95 ≤ 20ms；尾帧 980 DFA 扫描 P95 ≤ 10ms；用户主动中止从 API 受理到 Worker 触发 `AbortSignal` ≤ 2s。 | 本地真机 PG + Redis 集成测试实测计时断言。 |
| NFR-04 | **真机集成测试与零数据残留**：全链路集成测试直连本地真机 PG + Redis 运行，并在 `afterAll`/`finally` 中彻底清理测试租户、会话、运行记录与 Redis Key/Stream，零脏数据残留。 | 真机 PG + Redis 集成测试套件通过且事后核查零残留。 |
| NFR-05 | **全仓工程门禁**：通过 `pnpm check:constraints`（含 L3 防直连模型逃逸、T1/T2 租户隔离守卫）与全仓 `typecheck`；严格零 `any`、单函数 ≤ 50 行、单文件 ≤ 300 行。 | CI / 本地 `pnpm check:constraints` 与 `pnpm typecheck` 全绿。 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - 独立无状态进程 `apps/agent-worker` 与原生 Cordis 插件集 `packages/dsh-plugins`（`tenant-context`、`llm-model-runtime`、`session-pg-cos`、`harness-guard`）（FR-01 ~ FR-03, FR-05, FR-08）；
  - `agent_sessions`（含 `visibilityScope`、软删/归档、W2-6 谱系字段与异步语义标题）与 `agent_runs`（含 `abortTiming`、`clientDisconnected`、`thinkingMode` 与 4 维指标）Schema、迁移 SQL 与多租户仓储（FR-04）；
  - Cache-Friendly 5 层上下文装配（内置默认 `orchestrator` 总管家基础人设）、Token 预算分配与两级 Compaction（Tool Result Spill + Rolling Summary）（FR-06）；
  - Tool Plane 统一治理管线（分级 `timeoutMs`、容错与熔断）、内置工具（`kb_search`、`compliance_check`、`compliance_rewrite`）及 `McpToolProvider` / `SandboxExecutorPort` Seam 预留（FR-07）；
  - `apps/api` 商家端会话管理、多模态 993 `fileIds` 附件直通、单会话 `SessionQueuePolicy` 排队合并、双通道输出合规策略、扩展 SSE ↔ Redis Stream 断线续流网关（含 `thinking.delta` 与 `compliance.annotate`）及 Abort/Disconnect 区分（FR-02, FR-09, FR-10）；
  - 无头唤醒端口 `AgentSessionLauncherPort`（含 `DEBOUNCE_COALESCE` 预留）及 W2-5b / W2-6 插件扩展挂点（FR-11）。
- **不包含**：
  - 分级 HITL 挂起/恢复与行内改稿（`hitl_approvals`）、数据驱动数字员工表与 11 位官方 Seed（`agent_presets`/`agent_preset_versions`）、三层技能库（`agent_skills`）、L3 偏好记忆（`tenant_agent_memories`）、COS 时间轴回放与 DSH Fork 沙箱、4 维观测聚合 API 与管理端紧急 Kill Switch（归属 **971 / W2-5b**）；
  - 跨 Agent 线索交接完整调度闭环与 `session_handoffs`（归属 **W2-6**）；
  - 企微/微信具体通道适配器、重型 Sandbox 容器集群、外部 MCP 市场管理台、桌面端 RPA 执行器（归属后续阶段）；
  - 商家端与管理端前端 UI 工作台（归属 **Wave 3**）。
- **依赖**：
  - 内部已就绪底座：997/996（鉴权/租户/门店）、993（COS `SERVER_ONLY` 直传与 `fileIds` 校验）、982/984（订阅 `cloudConcurrencyLimit` 与 `entitlements_snapshot`）、995（积分账户状态与可用余额只读查询）、980（`ComplianceGuardService` 与 A2UI v1.0 / `A2UIMixedStreamParser` / `HandoffPacket`）、979（`@lingshu/model-runtime` 与 Metering）、976（`@lingshu/kb` `KbSearchPort`）、981（BullMQ 与无状态 Worker 工程范式）；
  - 外部依赖：`deepseek-harness` Headless Core + Seam 制品包（分发与锁版本策略见待确认事项 Q-01，在技术设计中落地）。

---

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 架构基准 | `docs/system-technical-architecture.md` | 多进程拓扑、SSE/Redis Stream、统一异常与优雅停机基线（FR-01, FR-09） | 已核验 |
| RES-02 | 工程架构 | `docs/phase1-engineering-architecture.md` | Monorepo 目录、DSH 集成模式与 COS 归档约束（FR-01, FR-05） | 已核验 |
| RES-03 | 共享契约 | `packages/shared/src/realtime.ts`、`a2ui-stream-parser.ts`、`hitl-handoff.ts` | `SseEvent`、`A2UIMixedStreamParser`、`HandoffPacket` 既有契约（FR-09, FR-11） | 已核验 |
| RES-04 | 底座端口 | `packages/kb/src/ports/kb-search.port.ts`、`packages/compliance/src/guard.service.ts`、`packages/model-runtime/src/index.ts` | `kb_search`、合规工具、LLM 流式调用与计费集成（FR-03, FR-07） | 已核验 |

### 业务枚举与契约扩展（收口于 `@lingshu/shared`）

| 枚举/契约 | 值 / 前缀 | 含义 | 默认与约束规则 |
|---|---|---|---|
| `AgentRunId`（Branded ID） | `arun_*` | 单次 Agent 执行运行 ID | 通过 `IdFactory.agentRun()` 生成；复用已有 `SessionId`（`ses_*`） |
| `AgentSessionStatus` | `ACTIVE` / `ARCHIVED` | 会话生命周期状态 | 默认 `ACTIVE`；归档后仅只读；软删除独立由 `deletedAt` 控制 |
| `AgentSessionVisibility` | `PRIVATE` / `STORE_SHARED` / `TENANT_SHARED` | 多门店会话可见边界 | 商家日常对话默认 `PRIVATE`（老板可审计）；`HANDOFF`/线索会话默认 `STORE_SHARED` |
| `AgentSpawnSource` | `USER_CHAT` / `HEADLESS_API` / `HANDOFF` / `SCHEDULED_JOB` / `SUBAGENT` | 会话来源（W2-6 谱系预埋） | 商家端对话默认 `USER_CHAT`；无头唤醒按调用方声明写入 |
| `SessionQueuePolicy` | `QUEUE_COALESCE` / `DEBOUNCE_COALESCE` / `REJECT` | 同会话并发控制策略 | 默认 `QUEUE_COALESCE`（排队上限 5 条，自动合并）；`DEBOUNCE_COALESCE` 预留私域静默防抖窗口 |
| `AgentThinkingMode` | `AUTO` / `DEEP` | 推理档位偏好 | 默认 `AUTO`（979 智能分级）；`DEEP` 显式路由至强推理档位 |
| `AgentOutputComplianceMode` | `POST_AUDIT_ANNOTATE` / `BUFFER_BEFORE_SEND` | 双通道纯文本输出合规策略 | 商家端默认 `POST_AUDIT_ANNOTATE`（零阻塞 + 尾帧高亮标注）；私域/无头直发可选 `BUFFER_BEFORE_SEND` |
| `AgentRunStatus` | `RUNNING` / `COMPLETED` / `ABORTED` / `FAILED` | Run 执行状态 | 启动为 `RUNNING`，终态不可逆 |
| `AgentTurnEndReason` | `COMPLETED` / `USER_ABORTED` / `BUDGET_EXCEEDED` / `MAX_STEPS_EXCEEDED` / `LOOP_DETECTED` / `TOOL_FAILURE_CIRCUIT_OPEN` / `MODEL_ERROR` / `TIMEOUT` / `INTERNAL_ERROR`（预留 `HITL_SUSPENDED`） | 轮次结束原因 | 100% 终态 Run 必填；`HITL_SUSPENDED` 供 W2-5b 激活 |
| `AgentAbortTiming` | `BEFORE_FIRST_TOKEN` / `DURING_STREAMING` / `DURING_TOOL` | 用户主动中止时机 | 仅 `turnEndReason=USER_ABORTED` 时必填，其余为 `null` |
| `SseEventType` 增量扩展 | `thinking.delta`、`compliance.annotate` | 脱敏思考过程流、尾帧合规高亮标注（含 `start`/`end`/`matchedText`/`severity`/`suggestedReplacement`） | 与既有 5 类事件并列，`done` 附带 `runId`/`turnEndReason`/`usagePoints` |
| `AGENT_*` 错误码 | `AGENT_SESSION_NOT_FOUND`(404)、`AGENT_SESSION_BUSY`(409)、`AGENT_SESSION_QUEUE_FULL`(429)、`AGENT_SESSION_ARCHIVED`(409)、`AGENT_RUN_NOT_FOUND`(404)、`AGENT_CONCURRENCY_LIMITED`(429)、`AGENT_BUDGET_EXCEEDED`(422)、`AGENT_STREAM_EXPIRED`(410)、`AGENT_WORKER_UNAVAILABLE`(503)、`AGENT_GUARD_TRIPPED`(422) | Agent 领域标准 `AppError` | 统一定义于 `packages/shared/src/errors.ts` |
| 993 COS 私有场景 | `agent/session_archive`（`.jsonl.zst`）、`agent/tool_spill`（`.txt`/`.json`） | 会话事件压缩归档与工具溢出大结果转存 | 均强制 `PRIVATE` + `uploadMode: 'SERVER_ONLY'` |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：独立无状态 Worker 宿主与纯净 DSH 依赖校验
**关联**：FR-01, BR-05, NFR-01, NFR-02, NFR-05
- **Given**：`apps/agent-worker` 与 `packages/dsh-plugins` 已构建并配置有效 PG/Redis 环境
- **When**：检查包依赖清单并启动 `apps/agent-worker`，访问 `/healthz`、`/readyz`，随后发送 `SIGTERM`
- **Then**：依赖清单中不存在 `fs-local`/`shell`/`terminal`/`sandbox-local`/`llm-deepseek`；`/healthz` 与 `/readyz` 均返回 200；收到 `SIGTERM` 后 `/readyz` 立即转为 503，在途 Run 收敛且释放锁/并发槽后进程干净退出（退出码 0）。
- **验证方式**：依赖静态检查 + 真机启停集成测试。

### AC-02：多租户隔离、会话可见性、入口积分预检与套餐并发信号量
**关联**：FR-02, FR-04, BR-01, BR-02, BR-03
- **Given**：租户 A（`cloudConcurrencyLimit=2`，含老板、店长与 2 名运营）与租户 B 处于 `ACTIVE` 状态；另准备一个积分余额为 0 的租户 C
- **When**：① 租户 A 在 3 个不同会话同时发起并发 Run；② 运营 1 创建 `PRIVATE` 会话，运营 2 与老板分别访问；③ 门店 1 创建 `STORE_SHARED` 会话，同店店长与跨店运营分别访问；④ 租户 B 访问租户 A 会话；⑤ 租户 C 发起对话
- **Then**：① 租户 A 第 3 个并发 Run 立即返回 `429 AGENT_CONCURRENCY_LIMITED`，租户 B 不受影响；② `PRIVATE` 会话运营 2 被拒绝（403/404），老板可只读审计；③ `STORE_SHARED` 会话同店成员与老板可访问，跨店运营被拒绝；④ 租户 B 跨租户读写被 PG RLS 与代码层双重拦截；⑤ 租户 C 在入口快速预检即返回积分不足（`action: 'TOPUP_CREDITS'`）且不启动 Worker；Run 结束后并发槽归零释放。
- **验证方式**：真机 PG + Redis 并发集成测试。

### AC-03：同会话排队合并（`QUEUE_COALESCE`）与主动 Abort 清空队列
**关联**：FR-02, FR-10, BR-03, BR-10
- **Given**：同一会话采用默认 `QUEUE_COALESCE` 策略，第 1 轮 Run 正在执行中
- **When**：① 在第 1 轮运行期间连续发送 2 条补充消息；② 再构造另一会话在运行中连续发送 6 条消息（超过上限 5）；③ 再构造另一会话在运行中排队 2 条消息后调用 `/cancel` 主动中止；④ 显式指定 `REJECT` 策略并发发送第 2 条消息
- **Then**：① 第 1 轮结束后，2 条排队消息自动合并为第 2 轮单次 Run 的统一输入并完整回应；② 第 6 条超限返回 `429 AGENT_SESSION_QUEUE_FULL`；③ 主动中止后不仅第 1 轮立即收敛为 `USER_ABORTED`，且 2 条未执行排队消息被清空不再拉起；④ `REJECT` 模式直接返回 `409 AGENT_SESSION_BUSY`。
- **验证方式**：真机 PG + Redis 队列集成测试。

### AC-04：跨实例 SSE 流式下发（含思考流、A2UI、尾帧合规高亮）与 `Last-Event-ID` 断线续流
**关联**：FR-09, BR-07, NFR-01, NFR-03
- **Given**：模型流式输出包含思考过程、自然语言（含 1 个广告法高危词）、合法 `<a2ui>` JSONL 块以及 1 行损坏 JSONL
- **When**：① 商家端发起对话（`POST_AUDIT_ANNOTATE`），收到前 3 帧后断开连接，携第 3 帧 `Last-Event-ID` 向另一消费实例续流；② 构造过期 `Last-Event-ID` 续流；③ 无头通道以 `BUFFER_BEFORE_SEND` 模式执行含高危词回复
- **Then**：① 正常按序收到 `thinking.delta`、`step.update`、`text.delta`、`a2ui.surface`（坏 JSONL 仅单块降级不中断流）、`compliance.annotate`（含精确原文 `start`/`end` 偏移、命中词、等级与替换建议）及 `done`（含 `runId`/`turnEndReason`/`usagePoints`）；有效 `Last-Event-ID` 零丢帧补发剩余帧；② 过期 ID 返回 `410 AGENT_STREAM_EXPIRED`；③ `BUFFER_BEFORE_SEND` 模式在发出前自动改写并通过二次 DFA 复检，不向外部透出原违禁词。
- **验证方式**：真机 Redis Stream + Fastify SSE 集成测试。

### AC-05：用户主动中止（Abort）精准打标与意外断连（Disconnect）区分
**关联**：FR-03, FR-04, FR-10, BR-10, NFR-03
- **Given**：分别构造处于“首字前”、“流式输出中途”、“工具执行中”三个阶段的运行中 Run，以及一个仅断开 SSE TCP 连接的 Run
- **When**：前三个场景调用 `POST /api/v1/merchant/agent/runs/:runId/cancel`，第四个场景仅关闭客户端连接
- **Then**：前三个场景均在 2 秒内中止执行，979 Model Runtime 按实际用量结算，`agent_runs` 记录 `status=ABORTED`、`turnEndReason=USER_ABORTED` 且 `abortTiming` 精确对应 `BEFORE_FIRST_TOKEN` / `DURING_STREAMING` / `DURING_TOOL`；第四个场景 Run 不被杀停而是正常收敛至 `COMPLETED` 并归档，`clientDisconnected=true`，客户端重连可续流或拉取完整结果。
- **验证方式**：真机 PG + Redis + 可控流式桩集成测试。

### AC-06：混合持久化（PG + 993 COS `JSONL.zstd`）、步骤检查点保底与会话生命周期
**关联**：FR-04, FR-05, BR-01, BR-09, BR-10
- **Given**：租户发起多步工具会话
- **When**：① 第 1 步工具成功完成后，在第 2 步人为触发模型故障或预算触顶中断；② 清空进程内存后用户发“继续”；③ 验证首轮即时截断标题与异步语义标题更新、手动重命名、手动归档（归档后尝试发消息）与软删除
- **Then**：① COS 中已通过步骤检查点保留第 1 步工具成果与事件流，`agent_sessions` 指针已更新；② 第 2 轮成功解压恢复第 1 步上下文并衔接完成，不重复执行第 1 步工具；③ 即时标题 ≤24 字且异步提炼更新生效（快模型失败时静默保留截断标题）；归档后发消息返回 `409 AGENT_SESSION_ARCHIVED`；软删后普通列表不可见但 COS 归档留存。
- **验证方式**：真机 PG + Redis + COS（mock/prod 适配器）集成测试。

### AC-07：多模态 993 `fileIds` 附件直通、Cache-Friendly 5 层装配与两级 Compaction
**关联**：FR-03, FR-06, FR-09, BR-06
- **Given**：租户通过 993 确认上传 1 张图片与 1 份文档，并连续进行 2 轮对话，期间某工具返回超大文本，随后多轮累积逼近窗口水位
- **When**：携带本租户与跨租户 `fileIds` 发起对话，检查 Prompt 5 层前缀、Spill 文件与 Compaction 摘要
- **Then**：跨租户 `fileIds` 被立即拒绝；合法图片直通 979 VLM、文档转为结构化引用指针；第 1~3 层前缀在两轮间字节级一致，动态时间仅在第 5 层；超大工具返回截断摘要入上下文、脱敏原文落 COS `agent/tool_spill`；超水位触发 Rolling Summary Compaction 且 COS 全量事件无损。
- **验证方式**：单元测试 + 真机集成测试。

### AC-08：Tool Plane 治理管线、分级超时容错、内置工具与 Seam 预留
**关联**：FR-07, BR-05, BR-08
- **Given**：租户已入库品牌知识库并配置企业合规黑名单；注册 1 个短超时模拟工具
- **When**：① 调用 `kb_search`；② 调用 `compliance_check` / `compliance_rewrite`；③ 构造越权或触发 `pre-execute` 合规拦截的调用；④ 触发单次工具超时；⑤ 核验 `McpToolProvider` 与 `SandboxExecutorPort` 导出
- **Then**：① `kb_search` 仅召回有权限切片并带溯源引用；② 合规工具检出并改写违禁词；③ 越权/违规调用在 `pre-execute` 拦截；④ 单次超时包装为结构化错误交由模型降级而非直接杀停 Run；⑤ `McpToolProvider` 与 `SandboxExecutorPort` 抽象契约就绪且无容器逻辑。
- **验证方式**：真机 PG + Redis 集成测试（串联 976 & 980）+ 类型检查。

### AC-09：Harness Guard 四重熔断与 Run 级预算归因
**关联**：FR-03, FR-04, FR-08, BR-04
- **Given**：分别配置低 `maxSteps`（默认 12 可覆写）、低 `maxRunCredits`（默认 500 可覆写）、诱导重复调用同一工具同参数、以及工具连续失败 3 次的 4 组场景
- **When**：依次执行 Agent Run
- **Then**：4 组场景分别准确收敛为 `MAX_STEPS_EXCEEDED`、`BUDGET_EXCEEDED`、`LOOP_DETECTED`、`TOOL_FAILURE_CIRCUIT_OPEN`，不再空耗算力，`agent_runs` 准确记录 4 维指标、`consumedCredits`、`wastedCredits` 与整数 `wastedCreditRatioBps`。
- **验证方式**：真机集成测试。

### AC-10：无头唤醒端口（`AgentSessionLauncherPort`）与 W2-6 谱系预埋
**关联**：FR-04, FR-11, BR-11
- **Given**：存在父会话 `ses_parent` 与合法 980 `HandoffPacket`（含 `handoffId`、`rootTraceId`、`leadIds`）
- **When**：后台服务通过 `AgentSessionLauncherPort` 无 SSE 连接唤醒子会话并传入 `parentSessionId`、`rootSessionId`、`handoffId`、`leadId`、`spawnSource='HANDOFF'`、`visibilityScope='STORE_SHARED'`、`outputComplianceMode='BUFFER_BEFORE_SEND'` 与 `seed` 上下文
- **Then**：子会话无前端连线顺利执行至 `COMPLETED` 并归档 COS，`agent_sessions` 完整落库全部 W2-6 谱系字段、`visibilityScope` 与 `inheritedEventCount`，返回 `runId`、`turnEndReason`、合规输出与汇总指标。
- **验证方式**：真机 PG + Redis 集成测试。

### AC-11：工程门禁、租户表规范与测试零脏数据
**关联**：BR-01, BR-08, BR-09, NFR-04, NFR-05
- **Given**：全部代码与迁移 SQL 完成
- **When**：检查迁移 SQL，运行 `pnpm check:constraints`、`pnpm typecheck` 与全部真机集成测试
- **Then**：迁移 SQL 无 `FOREIGN KEY`/`REFERENCES`，全表全字段带中文 `COMMENT` 且开启 `FORCE RLS`；`pnpm check:constraints` 与全仓 `typecheck` 零错误；集成测试结束后 PG 与 Redis 零临时测试数据残留。
- **验证方式**：自动化静态门禁 + 真机测试后置核查。

---

## 待确认事项

| 问题/假设 | 来源 | 影响的编号/范围 | 是否阻塞 | 决策人/状态 |
|---|---|---|---|---|
| **Q-01**：本地联调与 CI 引入 `deepseek-harness` Headless 包的制品策略（私有 npm 源 Verdaccio vs 本地打包 `.tgz` 锁定），在技术方案中敲定具体锁版本与 CI 拉取命令。 | `context/_INDEX.md` | FR-01 | 否（技术设计期拍板） | wangxing / 待技术设计确认 |
| **Q-02**：Redis Stream 帧保留时长（TTL，建议默认 15 分钟）、单 Run `MAXLEN` 上限（建议 `~ 2000` 帧）及客户端意外断连后后台 Run 最大续航超时（建议默认 5 分钟），在技术方案中敲定默认参数与环境变量覆盖项。 | `context/_INDEX.md` | FR-09, FR-10 | 否（技术设计期拍板） | wangxing / 待技术设计确认 |

---

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-09 | 初稿创建：依据 `BRIEF.md`、`context/_INDEX.md` 及 Wave 2 既有底座契约（976/979/980/982/993）完成 972（W2-5a）标准 PRD。 | 全文 |
| 2026-12-09 | 需求深度对齐修订：落盘 12 项产品与架构共识——单会话 `SessionQueuePolicy`（`QUEUE_COALESCE` 排队合并 + 私域 `DEBOUNCE_COALESCE` 预留 + Abort 清队列）、多模态 993 `fileIds` 直通、`thinkingMode` 与 `thinking.delta`、多门店 `visibilityScope`、双通道输出合规（B2B 零阻塞尾帧 `compliance.annotate` 精确高亮 + B2C `BUFFER_BEFORE_SEND` 缓冲审改）、步骤检查点保底、默认 `orchestrator` + 入口积分预检、`maxSteps=12`/`maxRunCredits=500`、会话归档/软删与异步语义标题、工具分级超时容错；清空 `Q-03`。 | 第 1~9 节、待确认事项 |
