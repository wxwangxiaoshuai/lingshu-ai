# PRD：全域合规闸门、词库底座与双轨 A2UI/HITL 契约（980）

> 状态：draft（待人工评审） | Profile：`standard` | 模板：`mai-specs/_templates/PRD.tmpl.md` | 负责人：wangxing
> 有效需求来源：[BRIEF.md](../BRIEF.md)、[context/_INDEX.md](../context/_INDEX.md) 及 2026-12-06 两轮需求对齐确认结论

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  - 灵枢 AI 即将进入 Wave 2 后半段（W2-3 LLM Runtime、W2-5 Agent Worker）与 Wave 3 AI-Native 工作台开发。若在 Agent 与工作台开工前未确立统一的**全域合规硬闸门**、**可进化改写静态库**与**跨端 A2UI v1.0 / HITL / Handoff 契约真源**，将面临三大系统性风险：
    1. **合规失控与高误杀风险**：广告法违禁词、平台敏感词、变体绕过、非合规时段触达与缺失 AI 标识直接流向公域/私域渠道，引发封号或行政处罚；同时纯子串匹配极易误杀正常表达（如“第一时间”或英文子串）；
    2. **改写成本高且不沉淀**：每次违规都调大模型改写成本高、延迟高，且无法把商家验证采纳过的优质替换表达沉淀为静态复用资产；
    3. **交互与多 Agent 协同契约碎片化**：前后端与 Agent 之间缺乏基于 A2UI v1.0 Catalog 与 JSONL 混合流式渲染的液态 UI 协议、统一安全黑名单护栏以及生产级跨 Agent Handoff 状态机与防环机制。
- **目标**：
  1. 落地不可绕过的 `packages/compliance` 全域合规闸门引擎（五层词库叠加抗变体 DFA、防误杀匹配模式、结构化多字段检查、触达时段与 AI 标识校验、分层改写与二次复检闭环、双层可进化改写候选池及兼容 Jev 等决策模型的打分/语义复核 Port）；
  2. 落地 PG 词库与进化候选持久化表（显式 `ownerScope` 区分平台/租户 + 代码硬编码过滤 + `FORCE RLS` 双保险）、预置 Seed、复用 993 `storage_files` 的持证白名单资质附件闭环、Redis 版本号热刷新及物理隔离的双端 API；
  3. 在 `packages/shared` 定稿 **A2UI v1.0** 统一协议（固定 `catalogId` + 向下兼容 `catalogVersion`、`lingshu.basic` 液态组件目录与 `lingshu.business` 服务端强事务目录、ChatGPT 式自然语言与 JSONL 交错流式解析器 `A2UIMixedStreamParser`、统一安全黑名单护栏与防前端篡改 `A2UIUserAction`）、分级 HITL 与生产级跨 Agent Handoff SSOT 契约；
  4. 同步沉淀多字段合规交互与 A2UI v1.0 流式液态渲染规范至 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`，供 Wave 3 前端严格对齐。
- **成功指标**：
  - 单次 2,000 字多字段对象 DFA 检查 P95 耗时 ≤ 15ms（纯内存 DFA 快照）；
  - 词库变更后，多实例 Redis 版本热刷新生效延迟 ≤ 5s，且 Redis 抖动时本地快照 100% 降级可用；
  - 平台不可豁免红线词条拦截率 100%，零白名单绕过通道；
  - 液态 UI 仅基于注册 Catalog 的 JSONL 逐行校验渲染，越界/高危写动作 0 直执漏网，前端零原始 JSON 闪屏。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 平台管理员（`platform_admin`） | 广告法更新或平台规则收紧 | 作为平台管理员，我希望能按基础/行业/渠道分层维护合规词库、配置防误杀规则、批量导入词条并控制哪些行业词允许租户持证加白，以便全平台秒级生效且守住不可突破的法律红线。 | FR-01, FR-02, FR-07, FR-08 |
| US-02 | 平台管理员（`platform_admin`） | 巡检租户持证白名单或审核平台级进化替换词 | 作为平台管理员，我希望能查看租户上传的资质原件、随时撤回违规白名单，并采纳跨租户验证胜出的高优静态替换词，以便守住合规底线并持续提升全平台改写质量。 | FR-01, FR-06, FR-08 |
| US-03 | 企业主理人 / 店长（`tenant_owner` / `store_manager`） | 品牌有专属禁用词或已取得行业特证 | 作为企业主理人或店长，我希望能维护本店自定义黑名单，并在平台允许豁免的行业词范围内上传资质证件、填写有效期自助加白，到期自动失效，以便合规检查既贴合品牌又合法合规。 | FR-01, FR-09 |
| US-04 | 门店运营 / 店长 / 主理人（`store_operator` 等） | 生成小红书笔记、群发话术或外呼脚本后准备发出 | 作为商家内容操作者，我希望系统能一次性对标题、正文、标签、首评等多字段做合规自检，精确标出变体违禁词位置，支持静态优先+LLM 兜底一键改写，且我的采纳反馈能让系统越改越顺手。 | FR-02, FR-03, FR-04, FR-05, FR-06, FR-09 |
| US-05 | 上游系统（W2-3 LLM Runtime / W2-5 Agent Worker） | Agent 流式回复、调用工具或跨数字员工交接 | 作为 Agent 运行时，我希望通过统一 `ComplianceGuard`、A2UI v1.0 JSONL 混合流式解析器、分级 HITL 与带防环/门禁/预算控制的 Handoff 协议运行，以便实现边聊边长出液态界面的体验并保障多 Agent 协同零失控。 | FR-05, FR-06, FR-10, FR-11, FR-12 |
| US-06 | Wave 3 前端研发与 AI 工作台渲染器 | 渲染对话流多字段合规改写与液态 UI | 作为前端渲染引擎，我希望消费单一事实来源的 A2UI v1.0 增量帧与 `a2ui-patterns.md` 交互规范，实现与 ChatGPT 一致的文字与卡片交错流式生长，同时保证历史会话版本向下兼容。 | FR-10, FR-11, FR-13 |

## 3. 总体业务流程

### BF-01：全域多字段合规检查、分层改写与静态库自进化闭环

**参与者与起止**：商家端用户或上游 Agent Worker 发起检查/改写请求开始，至输出合规结论、通过二次 DFA 复检的改写结果及采集采纳反馈触发候选池进化结束。

```mermaid
flowchart TD
    A[输入单文本或多字段对象 + 上下文] --> B[加载五层有效词库 DFA 快照]
    B --> C[抗变体归一化 + 防误杀边界/安全词组过滤]
    C --> D[DFA 匹配 BLOCK / WARN + 有效期内白名单过滤]
    D --> E[触达时段校验 + AI 标识场景校验]
    E --> F{存在违规且请求改写?}
    F -->|仅检查| G[返回全局结论 + 按字段高亮区间与法规依据]
    F -->|触发改写| H{全部命中词均有有效静态替换词且非强制润色?}
    H -->|是 Tier 1| I[执行确定性静态替换 租户进化词优先于平台词]
    H -->|否 Tier 2| J[调用 ComplianceRewritePort 语义改写]
    I --> K[强制二次 DFA 复检]
    J --> K
    K --> L{二次复检通过?}
    L -->|通过| M[返回合规结果 + providerMode + 词级替换候选入租户池]
    L -->|未通过| N{可升级 Tier 2 或未达重试上限?}
    N -->|是| J
    N -->|否| O[返回未完全通过态 + 剩余高亮提示行内手动微调]
    M --> P[商家采纳或覆盖反馈 -> 更新采纳统计 -> 达阈值触发轻量决策打分晋升]
```

**流程说明**：
1. 检查阶段先过抗变体归一化、词边界/安全词组防误杀过滤与白名单有效期过滤（FR-01~FR-04）。
2. 改写阶段遵循 **Tier 1 静态替换优先（租户已晋升进化词 > 平台默认建议词）→ Tier 2 LLM Port 兜底 → 强制二次 DFA 复检**（FR-05）。
3. 静态库进化严格走 **词级准入过滤 → 租户级候选池隔离 → 商家采纳率反馈 → 达阈值后调用 `RewriteCandidateScorerPort`（兼容 TypeSafe AI Jev `Choice/Noul/Score` 决策原语）异步裁决晋升**（FR-06）。

### BF-02：词库治理与 Redis 版本热刷新

**参与者与起止**：平台管理员或租户主理人/店长提交词库变更开始，至全集群运行实例本地 DFA 快照自动更新生效结束。

```mermaid
flowchart LR
    A[管理端/商家端写词库 API] --> B[权限校验 + ownerScope/tenantId 硬校验 + 容量校验]
    B --> C[写入 PG compliance_* 表 + 写入现有 audit_logs]
    C --> D[递增 Redis 对应版本 Key 平台/租户]
    D --> E[各实例检查请求比对本地版本与 Redis 版本]
    E -->|版本一致| F[直接复用内存编译态 DFA]
    E -->|版本落后| G[防击穿重编译最新 DFA 快照]
    E -->|Redis 异常| H[打结构化告警日志并降级沿用本地有效快照]
```

### BF-03：A2UI v1.0 混合流式渲染与高危黑名单护栏

**参与者与起止**：LLM 输出自然语言与 `<a2ui>` JSONL 混合流（或服务端工具生成强事务卡）开始，至前端交错流式渲染并回传防篡改 `A2UIUserAction` 经服务端裁决结束。

```mermaid
flowchart TD
    A[LLM 输出自然语言 + a2ui 围栏内 JSONL 流] --> B[A2UIMixedStreamParser 实时状态机]
    B -->|围栏外文本| C[实时推 SSE text.delta]
    B -->|围栏内单行 JSONL| D[静默吞原始JSON并逐行解析 A2UI v1.0]
    D --> E[Catalog Registry + 版本兼容 + 深度/节点/体积 + 零紫色护栏]
    E -->|失败或超限| F[隔离降级为纯文本摘要 + 内部告警]
    E -->|通过| G[统一安全黑名单扫描 Action]
    G -->|安全液态语义动作| H[逐行推 SSE a2ui.surface 块级生长渲染]
    G -->|命中脚本/外链/直调写API| F
    G -->|命中高危写域黑名单| I[拦截直执并升轨服务端 lingshu.business 强事务卡 + HITL]
    H --> J[前端触发本地 DataModel 响应或回传 A2UIUserAction]
    J --> K[服务端反查审批单/权限并二次校验黑名单后执行]
```

### BF-04：跨 Agent Handoff 全生命周期流转

**参与者与起止**：源 Agent（如 `orchestrator` / `acquisition` / `radar`）发起交接开始，至前置门禁校验、目标 Agent 执行并回传 `HandoffOutcome` 结束。

```mermaid
flowchart LR
    A[源 Agent 构建结构化交接包] --> B[防环校验 maxHops/visitedAgents + 幂等校验]
    B --> C[检查目标 Agent 权益 checkAgentAccess + HITL/KYB 门禁]
    C -->|需临时雇佣或审批| D[PENDING_GATE 推 temp_hire_confirm 或 hitl_approval 卡]
    D -->|审批/雇佣通过| E[DISPATCHED 唤醒目标 Agent]
    D -->|拒绝或超时| F[REJECTED / EXPIRED]
    C -->|已包含且免阻塞| E
    E --> G[ACCEPTED 目标 Agent 在预算封顶内执行]
    G --> H[回传 HandoffOutcome -> COMPLETED / FAILED]
```

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 平台初始化、管理端或商家端维护词库时 | 显式 `ownerScope`（`PLATFORM`/`TENANT`）、五层分类、适用行业（复用 `TENANT_INDUSTRIES`）、适用渠道、词条文本、匹配模式、安全排除词组、严重级别、`allowTenantWhitelist`、法规依据、建议替换词；白名单另含 `qualificationNote`、`qualificationFileId`（可选，引用 `storage_files.id`）、`expiresAt`（可选） | 在 PG 落地五层词库模型与幂等预置基础 Seed；在 993 已有 `FileScenePolicyRegistry` 注册 `compliance_qualification` 文件场景闭环租户资质附件上传与到期自动失效；强制执行 `ownerScope + tenantId` 代码硬校验 + `FORCE RLS` 双保险（BR-01、BR-02）。 | 持久化词库与词条记录；到期白名单自动不再生效。 | BR-01, BR-02, BR-03 |
| FR-02 | 调用合规检查引擎检查文本 | 原始文本、生效 DFA 快照 | 执行抗变体归一化（全半角、英文小写、零宽字符、插空干扰符）并维护原文精确索引映射；支持 `CONTAINS`（默认抗变体子串）与 `WORD_BOUNDARY`（英文/数字词边界）两种 `matchMode`，并剔除命中 `safePhrases`（如“第一时间”）的误杀片段；按 BR-01 执行持证白名单有效期过滤与优先级叠加。 | 返回按原文位置排序的命中列表，含 `matchedText`、`normalizedWord`、`start`、`end`、`severity`、`layer`、`category`、`legalBasis`、`suggestedReplacement`。 | FR-01, BR-01, NFR-01 |
| FR-03 | 调用结构化多字段合规检查 | 多字段键值对象（如 `{ title, body, tags, firstComment }`）及检查上下文 | 逐字段执行 FR-02 词库检查，聚合全局最高严重级别并汇总受影响字段；无问题字段标记为 `PASS` 供前端默认折叠。 | 返回全局摘要（`decision`、`blockCount`、`warnCount`、`affectedFields`）及按 `fieldPath` 分组的字段级结果与原文高亮区间。 | FR-02, FR-13 |
| FR-04 | 检查涉及对外触达或 AIGC 发布的场景 | `scene`、`scheduledAt`、租户时段配置、`aiDisclosureIncluded` / 文本 | 1. 东八区触达时段校验（默认 `08:30–20:00`，租户配置只严不宽且钳制在法定边界 `08:00–21:00` 内），越界返回 `BLOCK` 及下一次允许时间；2. AI 标识分级校验（外呼/公域发布缺标识 `BLOCK`，私域辅助 `WARN`），统一返回标准中文声明文案。 | 输出 `scheduleCheck` 与 `aiDisclosureCheck` 结构化子结果并计入全局 `decision`。 | BR-05, BR-06 |
| FR-05 | 需要语义复核或触发合规改写时 | 原文本/多字段对象、命中结果、改写选项（`mode: 'auto' | 'full_polish'`、目标字段） | 在 `packages/compliance` 定义 `ComplianceSemanticReviewPort` 与 `ComplianceRewritePort`（均支持校准置信度 `confidence` 输出），实现分层改写闭环：<br>1. **Tier 1（静态优先）**：`mode='auto'` 且所有命中词均有静态替换词（优先取本租户已晋升进化词，次取平台默认建议词）时，直接确定性替换；<br>2. **Tier 2（LLM 兜底）**：存在无静态词、静态替换后二次复检未通过、或 `mode='full_polish'` 时，调 `ComplianceRewritePort`；<br>3. **强制二次 DFA 复检**：任何改写产物必过二次 DFA（受控重试 1 次）。W2-3 前内置静态规则替换与 Noop 语义复核默认适配器。 | 返回改写结果、`providerMode`（`rule_static`/`llm`/`hybrid`）、变更摘要、二次复检结果与剩余高亮。 | FR-02, FR-03, FR-06, BR-07 |
| FR-06 | LLM 改写通过二次 DFA，或商家提交采纳/覆盖反馈时 | 词级替换对、租户/行业上下文、商家反馈动作（`ACCEPTED`/`REJECTED`/`MANUAL_EDITED`） | 落地**双层可进化静态改写库**：<br>1. **词级准入过滤**：仅抽取局部词/短语级替换（长度比 ≤ 3 倍、非强门店专有实体）进入本租户 `CANDIDATE` 池，整句改写不污染静态词库；<br>2. **双层隔离**：租户级候选仅服务本租户；仅跨多租户高采纳且无行业专有词依赖的候选汇总至平台级候选池；<br>3. **行为反馈 + 轻量决策打分晋升**：记录商家采纳/拒绝次数并计算置信下界（Wilson Score）；已有静态词遇累计采纳达阈值（默认 ≥ 3 次）的新候选竞争时，异步调用 `RewriteCandidateScorerPort`（面向 System-One 轻量决策模型能力形态，支持 `Choice/Noul/Score` 校准概率原语；980 内置规则+采纳率默认实现，W2-3 `llm-runtime` 将其作为独立决策模型类型统一路由接入）裁决，领先超防抖阈值（+10%）方晋升为现役最优词，旧版归档可回滚。 | 形成“越改越准、越用越省”的静态改写进化飞轮，零跨租户语境污染。 | FR-05, FR-09, BR-07 |
| FR-07 | 词库/已晋升进化词变更，或实例执行检查时 | 平台级或租户级词库写操作 | 写库成功后递增 Redis 对应版本 Key（平台全局版本 / 单租户版本）；运行实例比对本地与 Redis 版本，落后时防击穿重编译 DFA；Redis 异常时打结构化告警并降级沿用本地有效快照。 | 多实例秒级热刷新，租户变更不影响其他租户，缓存故障零放行。 | FR-01, FR-06, BR-04, NFR-02, NFR-03 |
| FR-08 | 平台管理员调用 `/api/v1/admin/compliance/*` | 管理员认证态（`admin.compliance.manage`） | 物理隔离的管理端 API：<br>1. 平台词库与词条（含 `matchMode`、`safePhrases`、`allowTenantWhitelist`）CRUD 与启停；<br>2. JSON 数组批量导入（单批 ≤ 1,000 条，幂等去重）；<br>3. 跨租户巡检与撤回/禁用租户持证白名单（含预览资质文件引用，`*Platform` 显式方法）；<br>4. 查看并一键采纳/驳回平台级进化替换候选词；<br>5. 全部写操作直接复用现有 `audit_logs` 记录审计日志并触发 FR-07 版本递增。 | 返回标准 `ApiResult` / `PagedResult` 响应。 | FR-01, FR-06, FR-07, BR-02, BR-03 |
| FR-09 | 商家端调用 `/api/v1/merchant/compliance/*` | 商家认证态 + 显式 `tenantId` | 物理隔离的商家端 API：<br>1. 自定义黑名单（≤ 500 条）与持证白名单（≤ 200 条，校验平台 `allowTenantWhitelist=true`，必填 `qualificationNote`，可选绑定 `qualificationFileId` 与 `expiresAt`）CRUD（`compliance.manage`，归属 `tenant_owner` + `store_manager`）；<br>2. 租户触达时段收紧配置读写（`compliance.manage`）；<br>3. `/check` 单文本/多字段自检、`/rewrite` 分层改写与 `/rewrite-feedback` 采纳反馈接口（面向 `workspace.chat` 或 `content.generate` 开放），API 层仅依赖领域 Service/Port，并直接复用现有 `audit_logs` 记录脱敏拦截与改写留痕。 | 返回标准 `ApiResult` 响应；980 内完成端到端真库集成闭环。 | FR-01, FR-03, FR-04, FR-05, FR-06, BR-01~03 |
| FR-10 | 服务端输出流式对话与 A2UI v1.0 界面，或接收客户端交互 | LLM 文本+`<a2ui>` JSONL 混合流、服务端工具卡片、客户端 `A2UIUserAction` | 在 `packages/shared` 定稿 **A2UI v1.0** 统一协议与流式解析器：<br>1. 对齐 A2UI v1.0 规范（`"version": "1.0"`、`createSurface`、`updateComponents`、`updateDataModel`、`deleteSurface`、JSON Pointer `{"path": "/..."}` 绑定）；<br>2. 维护系统级组件 Catalog 注册表：**固定 `catalogId` + 独立演进 `catalogVersion`（向下兼容优先）**：`lingshu.basic`（16 个安全声明式液态原语，可导出精简 Prompt Manifest 给 LLM）与 `lingshu.business`（7 张 `server_only` 强事务业务卡：`step_rail`、`hitl_approval`、`compliance_rewrite`、`credit_insufficient`、`temp_hire_confirm`、`lead_handoff`、`content_preview`）；<br>3. 沉淀 **`A2UIMixedStreamParser` 状态机**：实时消费 LLM 混合流，围栏外逐 Token 吐 `text.delta`，`<a2ui>` 围栏内静默吞原始 JSON 并逐行解析 JSONL 推送 `a2ui.surface`，实现与 ChatGPT 一致的文字与液态 UI 块级交错生长；<br>4. 升级 `realtime.ts` 的 `SseEvent` 为 `a2ui.surface` 并清理零引用的旧占位 `a2ui.block`。 | 跨端复用单一 A2UI v1.0 真源与流式混合解析器，前后端零重复手写。 | FR-11, FR-12, BR-08, CHG-01 |
| FR-11 | 校验 LLM 生成的 A2UI JSONL 行或服务端接收 `A2UIUserAction` | 单行 A2UI JSONL、完整 Surface 状态、客户端 `A2UIUserAction` | 在 `packages/shared` 沉淀统一安全护栏校验器（`validateA2UIMessage` / `evaluateA2UIActionGuard`）：<br>1. **Catalog 与结构护栏**：拒绝非 `lingshu.basic` 注册组件（禁止 LLM 伪造 `server_only` 业务卡）、禁止 HTML/JS 注入与紫粉语义值；单 Surface 组件数 ≤ 60、最大嵌套深度 ≤ 6、DataModel ≤ 64KB；版本不兼容或校验失败时隔离降级为纯文本摘要；<br>2. **液态开放 + 统一黑名单护栏**：开放声明任意语义 `actionName`（支持本地 DataModel 响应或回传 Agent 续聊），黑名单严禁脚本/外链自动跳转/直调写 API 及高危写域直执（`billing.*`、`order.*`、`credit.*`、`publish.*`、`outbound.*`、`kyb.*`、`team.*`、`tenant.*`），命中高危域返回 `ESCALATE_TO_TRACK_A` 升轨信号；<br>3. **防前端篡改（Tamper-Proof）**：`A2UIUserAction` 仅承载意图、表单输入、服务端签发引用 ID 与 `idempotencyKey`，服务端严禁信任客户端透传的金额、权限或审批裁决字段。 | 兼顾液态 UI 自由演进与企业级零越权/零资损安全红线。 | FR-10, BR-08, BR-09 |
| FR-12 | 涉及分级人工确认（HITL）或跨 Agent 交接（Handoff） | HITL 审批请求/裁决载荷、Handoff 交接包与回执载荷 | 在 `packages/shared` 定稿分级 HITL 与生产级跨 Agent Handoff SSOT 契约：<br>1. **分级 HITL**：定义 `L1_AUTO` / `L2_INLINE_CONFIRM` / `L3_STRONG_APPROVAL`、生命周期状态、渐进授权信号、权限校验元数据与必填 `idempotencyKey`；<br>2. **生产级 Handoff**：定义 4 类交接类型（`DELEGATION` / `LEAD_TRANSFER` / `ESCALATION` / `RESULT_RETURN`）、8 态状态机（`CREATED` → `PENDING_GATE` → `DISPATCHED` → `ACCEPTED` → `COMPLETED`/`REJECTED`/`FAILED`/`EXPIRED`/`CANCELLED`）、4 道防环防雪崩字段（`rootTraceId`、`parentHandoffId`、`hopCount` 上限 `maxHops=5`、`visitedAgents[]`、`expiresAt`、`idempotencyKey`）、4 段式脱敏交接包（`routing` 对齐 11 位 `AI_AGENT_CATALOG`、`brief` 结构化摘要严禁塞原始长聊天记录、`refs` 轻引用指针、`governance` 对接 `checkAgentAccess` 与 `creditBudgetCap` 预算封顶）及标准 `HandoffOutcome` 回执 Schema。 | 为 W2-5 Agent Worker 与 Wave 3 工作台提供生产级、零歧义的协同协议真源。 | FR-10, BR-09 |
| FR-13 | 完成契约定稿与交互规范对齐 | 本 PRD 与 `lingshu-ui-ux` 既有规范 | 同步更新 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`，补充：多字段合规单卡收敛（顶部总览跳转、合规字段默认折叠、内联高亮解说、三档改写自由度）、A2UI v1.0 文字与 JSONL 交错流式生长体验、`lingshu.basic` 零紫色约束与高危黑名单升轨反馈约定。 | 设计规范与代码契约双向一致，指导 Wave 3 前端实现。 | FR-03, FR-10, FR-11 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| CHG-01 | `packages/shared/src/realtime.ts` SSE 协议升级 | 现有 `SseEventType` 与 `SseEvent.a2uiBlock` | 原行为：占位事件 `'a2ui.block'` 与 `SseEvent.a2uiBlock()` → 本次行为：清理全仓零引用的 `a2ui.block` / `a2uiBlock`，替换为强类型的 `'a2ui.surface'` 与 `SseEvent.a2uiSurface()`（承载 A2UI v1.0 增量消息）。 | SSE 协议直接对齐 A2UI v1.0 流式交错渲染。 | FR-10 |
| CHG-02 | `packages/shared/src/permissions.ts` 权限包扩展 | 现有 `PERMISSION_CODES` 与 `ROLE_PERMISSIONS` | 原行为：无合规词库管理权限 → 本次行为：新增 `admin.compliance.manage`（仅 `platform_admin`）与 `compliance.manage`（`tenant_owner` + `store_manager`）。 | 权限 SSOT 覆盖双端合规词库治理。 | FR-08, FR-09, BR-02 |

## 5. UI 视觉与交互（契约与规范范围）

本 Feature 遵循 Wave 2 后端与契约先行策略，**不包含** `apps/web-merchant` 与 `apps/web-admin` 前端页面实现（因此不产出静态 HTML 原型）。但本 Feature 定义的 A2UI v1.0 Catalog 语义约束与 `FR-13` 更新的 [a2ui-patterns.md](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md) 必须严格对齐 `.agents/skills/lingshu-ui-ux/SKILL.md` 与公用设计稿真源 `docs/design/lingshu-design-v4.html`：

- **流式液态生长体验**：对话流中自然语言段与 A2UI v1.0 Surface 块按 SSE 到达顺序交错排版；`createSurface` 到达即原位呈现轻骨架，`updateComponents` / `updateDataModel` 逐块平滑生长（≤ 300ms 过渡，零原始 JSON 闪屏）。
- **零紫色与极轻容器**：`lingshu.basic` 与 `lingshu.business` 所有语义色值仅允许 `brand / neutral / success / warning / danger`，严禁紫粉系色值；卡片统一 `surface` 白底 + `1px outline` 描边，绝不向商家暴露后端裸枚举、词库 ID 或英文堆栈。
- **多字段合规改写卡片（`compliance_rewrite`）**：单卡收敛多字段、顶部聚合总览与问题字段跳转、合规字段默认折叠、原文内联高亮与法规解说、三档改写自由度（AI 一键改写全篇 / 单字段改写 / 行内手动微调自动重检），全部通过后原地收敛为 `✓ 合规已通过`。
- **Wave 3 前端承接门禁**：Wave 3 实现 A2UI 渲染器与合规页面时，必须全部基于 `@lingshu/ui` 原语封装并通过 `pnpm check:constraints`（U1–U5）与 `web-design-guidelines`（`.agents/skills/web-design-guidelines/references/command.md`）离线逐行审计，P0/P1 可访问性缺陷清零。

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **五层词库叠加、防误杀与防绕过红线**：生效词库由 `平台基础库 + 平台行业库(匹配租户行业) + 平台渠道库(匹配目标渠道) + 租户自定义黑名单 - 租户未过期有效持证白名单` 组成。平台词条默认 `allowTenantWhitelist = false`（绝对红线，不可豁免）；仅 `allowTenantWhitelist = true` 且白名单启用且未超过 `expiresAt` 时允许豁免。匹配支持 `CONTAINS` / `WORD_BOUNDARY` 及 `safePhrases` 安全排除词组防误杀；同词多命中取 `BLOCK` 优先。 | FR-01, FR-02, FR-08, FR-09 |
| BR-02 | **显式 `ownerScope` + 代码硬编码过滤 + `FORCE RLS` 双保险**：词库表显式新增 `ownerScope`（`PLATFORM` | `TENANT`）字段区分归属（严禁仅依赖 `tenantId IS NULL` 表达语义；`PLATFORM` 约束 `tenantId IS NULL`，`TENANT` 约束 `tenantId NOT NULL`）。应用层所有商家侧读写软删方法**强制必填 `tenantId: TenantId` 并在 SQL `WHERE` 硬编码显式过滤 `ownerScope = 'TENANT' AND tenantId = :tenantId`**，严禁商家写操作触碰 `ownerScope = 'PLATFORM'` 记录；PG `FORCE RLS` 仅作第二道底层纵深防线（读放行 `PLATFORM` 及本租户，写仅限本租户）。管理端跨租户方法独立命名为 `*Platform`。 | FR-01, FR-08, FR-09, CHG-02 |
| BR-03 | **批量导入、容量护栏与资质闭环**：管理端仅支持 JSON 数组批量导入，单批上限 `1,000` 条并幂等去重；单租户自定义黑名单上限 `500` 条、持证白名单上限 `200` 条，超限返回 `422`。租户添加白名单必填 `qualificationNote`，可选绑定复用 993 `storage_files`（场景 `compliance_qualification`）的 `qualificationFileId` 及 `expiresAt`；资质过期后 DFA 自动停止豁免。 | FR-01, FR-08, FR-09 |
| BR-04 | **Redis 版本号热刷新与键规范**：Redis Key 严格遵循 `ls:` 规范前缀（平台全局版本 `ls:platform:compliance:dict_ver`，租户版本 `ls:{tenantId}:compliance:dict_ver`）。租户词库或租户进化词变更仅递增该租户版本，不得波及其他租户或平台全局快照。 | FR-07 |
| BR-05 | **触达时段“只严不宽”规则**：默认窗口东八区 `08:30–20:00`，平台法定红线 `08:00–21:00`。租户可自定义更窄窗口，越过 `08:00–21:00` 边界时直接拒绝。 | FR-04, FR-09 |
| BR-06 | **AI 标识分级规则**：`outbound_call` 与 `public_publish` 缺 AI 标识判定 `BLOCK`；`private_assist` 缺标识判定 `WARN`；`internal_draft` 免检。需要标识的场景均返回平台标准中文声明文案。 | FR-04 |
| BR-07 | **分层改写、强制二次复检与双层进化隔离**：`mode = 'auto'` 下，若所有命中词均有静态替换词（租户已晋升进化词 > 平台默认建议词）优先走 Tier 1 静态替换；否则或二次复检未通过时进入 Tier 2 调用 `ComplianceRewritePort`。任何改写输出必经二次 DFA 复检方可标 `PASSED`。进化候选严禁跨租户直接污染：先入租户候选池，仅词级短语准入；涉及已有词竞争时，采纳率达阈值后异步调 `RewriteCandidateScorerPort`（面向 W2-3 `llm-runtime` 统一抽象的 System-One 轻量决策模型类型，支持 `Choice/Noul/Score` 校准概率原语），领先超 +10% 才晋升并归档旧版。 | FR-05, FR-06, FR-09 |
| BR-08 | **A2UI v1.0 Catalog、向下兼容与黑名单护栏**：`catalogId` 固定不变（`lingshu.basic`、`lingshu.business`），`catalogVersion` 独立递增并强制优先向下兼容；无法兼容或组件未注册时隔离降级为纯文本摘要。`lingshu.basic` 单 Surface 组件 ≤ `60`、嵌套深度 ≤ `6`、DataModel ≤ `64KB`，禁 HTML/JS 注入、紫粉语义值与 LLM 伪造 `server_only` 业务卡。动作语义开放，但统一黑名单禁止脚本/外链/直调写 API 及高危写域直执（`billing.*`、`order.*`、`credit.*`、`publish.*`、`outbound.*`、`kyb.*`、`team.*`、`tenant.*`），命中高危域强制升轨至 `lingshu.business` + HITL。 | FR-10, FR-11 |
| BR-09 | **防篡改、防环与审计复用**：`A2UIUserAction` 严禁被服务端信任金额/权限/通过态；HITL 与 Handoff 强制必填 `idempotencyKey`；Handoff 强制 `hopCount <= 5`、`visitedAgents` 环路检测、`expiresAt` TTL 与 `creditBudgetCap`。全部词库变更、拦截与改写留痕**直接复用现有 `audit_logs` 表与 `AuditRepository`**（不新建审计表），仅记录脱敏元数据，严禁落明文敏感正文。 | FR-08, FR-09, FR-11, FR-12 |
| BR-10 | **去外部品牌化与契约 SSOT**：所有代码标识符、Catalog 名称、文件名与注释零外部竞品品牌词；所有跨端 Schema、错误码、枚举、Branded ID 以 `packages/shared` 为唯一事实来源。 | FR-10, FR-11, FR-12, FR-13 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **DFA 引擎性能**：单次 2,000 字多字段文本在 5,000 条词库规模下，归一化 + 防误杀 + DFA 检查 P95 耗时 ≤ 15ms。 | 本地 Node 24 基准测试与单元测试断言。 |
| NFR-02 | **多实例热刷新时效**：词库/进化词更新后，独立实例在下次检查或 5s 内感知新版本并完成 DFA 切换。 | 真库 PG + 真 Redis 双实例集成测试。 |
| NFR-03 | **缓存与模型故障优雅降级**：Redis 断连期间已有本地快照实例可用性 100%，不放行已知红线词；决策打分模型调用超时/不可用时自动回落至本地规则+采纳率默认评估器，不阻塞主链路。 | 故障注入集成测试。 |
| NFR-04 | **日志安全与零内存假库**：统一结构化 Logger（禁 `console.log`），严禁打印完整正文、密钥或证件原文；除纯函数单元测试外严禁 in-memory 假库替代 PG/Redis。 | 静态检查 + 代码评审 + 真库集成验收。 |
| NFR-05 | **代码规范与门禁**：零 `any`、早返回、浅嵌套（≤ 3 层）、单函数 ≤ 50 行、单文件 ≤ 300 行、强制中文注释，全仓 `typecheck / build / test / check:constraints` 全绿。 | CI / 本地全量门禁验证。 |

## 7. 范围与边界（Scope）

- **包含**：
  - 新建 `packages/compliance`（五层词库叠加引擎、抗变体与防误杀 DFA、多字段检查、触达时段与 AI 标识校验、分层改写二次复检闭环、双层可进化改写候选池、兼容 Jev 原语的 `RewriteCandidateScorerPort` / `ComplianceSemanticReviewPort` / `ComplianceRewritePort`、Redis 版本热刷新器）；
  - `packages/db` 新增词库持久化表（`compliance_dictionaries`、`compliance_word_entries`、租户合规配置与进化改写候选表）迁移 SQL 与幂等 Seed，并复用现有 `audit_logs` 与 `storage_files`；
  - `packages/shared` 新增合规契约、A2UI v1.0 协议与固定 `catalogId` Catalog 注册表、`A2UIMixedStreamParser` 混合流式解析器、统一安全黑名单与防篡改护栏、分级 HITL 与生产级跨 Agent Handoff SSOT 契约、权限点与错误码扩展及 `realtime.ts` SSE 升级；
  - `apps/api` 注册 `compliance_qualification` 文件场景、落地管理端 `/api/v1/admin/compliance/*` 与商家端 `/api/v1/merchant/compliance/*`（含 `/check`、`/rewrite`、`/rewrite-feedback`）物理隔离 API 与真库集成测试；
  - 同步更新 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md`。
- **不包含**：
  - `apps/web-merchant` 与 `apps/web-admin` 前端页面与 React A2UI 渲染器组件开发（留待 Wave 3）；
  - 真实 LLM 改写/语义复核适配器与 System-One 轻量决策模型类型（如 Jev 及同类国产决策模型）的统一路由适配器对接（留待 W2-3 `llm-runtime-layer` 按模型类型实现本 Feature 暴露的 Port）；
  - `session_handoffs` / `hitl_approvals` 运行时落库表、DSH Cordis `tools/pre-execute` 插件与 Agent Worker 调度接线（留待 W2-5 `agent-worker`）；
  - CSV 文件上传解析导入（MVP 仅支持 JSON 数组批量导入）。
- **依赖**：
  - 已完成的 `packages/db`（PG16 + FORCE RLS + `audit_logs` + `storage_files`）、`packages/redis`、`packages/shared`（含 `AI_AGENT_CATALOG`）、`apps/api` 认证与 `FileScenePolicyRegistry` 底座（997/996/993/990/982）。

## 8. 研发资源（枚举、Catalog 与预置数据）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 已有枚举与员工目录 | [packages/shared/src/enums.ts](../../../packages/shared/src/enums.ts)、[subscription-views.ts](../../../packages/shared/src/subscription-views.ts) | 复用 `TENANT_INDUSTRIES`（行业词库）与 `AI_AGENT_CATALOG`（Handoff 11 位数字员工编码） | 已核验 |
| RES-02 | 已有审计与文件底座 | [audit.repository.ts](../../../packages/db/src/repositories/audit.repository.ts)、[storage.ts](../../../packages/db/src/schema/storage.ts) | 直接复用 `audit_logs` 与 `storage_files` / `FileScenePolicyRegistry`（FR-01、FR-08、FR-09） | 已核验 |
| RES-03 | 已有错误码源 | [packages/shared/src/errors.ts](../../../packages/shared/src/errors.ts) | 复用 `COMPLIANCE_BLOCKED` / `REWRITE_COMPLIANCE` 并扩展合规/进化/A2UI/Handoff 细分错误码 | 已核验 |
| RES-04 | UI 交互规范与设计稿 | [a2ui-patterns.md](../../../.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md)、[lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html) | 承接 FR-13 规范更新与零紫色语义真源 | 已核验 |

### 业务枚举与预置数据

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `COMPLIANCE_OWNER_SCOPES` | `PLATFORM` / `TENANT` | 平台归属 / 租户归属 | 显式必填；`PLATFORM` 约束 `tenantId=NULL`，`TENANT` 约束 `tenantId` 非空 |
| `COMPLIANCE_DICT_LAYERS` | `PLATFORM_BASE` / `PLATFORM_INDUSTRY` / `PLATFORM_CHANNEL` / `TENANT_BLACKLIST` / `TENANT_WHITELIST` | 五层合规词库 | 前三层 `ownerScope=PLATFORM`，后两层 `ownerScope=TENANT` |
| `COMPLIANCE_MATCH_MODES` | `CONTAINS` / `WORD_BOUNDARY` | 抗变体子串匹配 / 英文数字词边界匹配 | 默认 `CONTAINS`；英文短词推荐 `WORD_BOUNDARY` |
| `COMPLIANCE_SEVERITIES` / `DECISIONS` | `BLOCK`, `WARN` / `PASS`, `WARN`, `BLOCK` | 严重级别 / 聚合裁决 | 聚合取全局最严级别 |
| `COMPLIANCE_CHANNELS` | `GENERAL` / `XIAOHONGSHU` / `DOUYIN` / `WECHAT_MOMENTS` / `WECHAT_PRIVATE` / `OUTBOUND_CALL` | 适用渠道 | 默认 `GENERAL` |
| `COMPLIANCE_AI_SCENES` | `outbound_call` / `public_publish` / `private_assist` / `internal_draft` | AI 标识校验场景 | 前两项缺标识 `BLOCK`，第三项 `WARN`，第四项免检 |
| `REWRITE_CANDIDATE_STATUSES` | `CANDIDATE` / `ACTIVE` / `ARCHIVED` / `REJECTED` | 静态进化替换词状态 | 新准入默认 `CANDIDATE`，晋升为 `ACTIVE`，旧版归档 `ARCHIVED` |
| `A2UI_CATALOG_IDS` | `lingshu.basic` / `lingshu.business` | 固定 Catalog ID（`catalogVersion` 独立演进，初始 `1.0`） | `lingshu.basic` 开放给 LLM JSONL；`lingshu.business` 为 `server_only` |
| `A2UI_BASIC_COMPONENTS` | 布局：`Column`, `Row`, `Card`, `Divider`, `Tabs`；展示：`Text`, `Heading`, `Badge`, `Metric`, `Table`, `List`, `Callout`；轻交互：`Button`, `TextField`, `Select`, `Checkbox` | `lingshu.basic` v1.0 受控安全组件集（16 个） | 未知组件或不可兼容版本触发纯文本摘要降级 |
| `A2UI_BUSINESS_COMPONENTS` | `step_rail`, `hitl_approval`, `compliance_rewrite`, `credit_insufficient`, `temp_hire_confirm`, `lead_handoff`, `content_preview` | `lingshu.business` v1.0 强事务业务卡（7 个） | 仅服务端确定性下发，禁止 LLM 自主生成 |
| `A2UI_FORBIDDEN_ACTION_DOMAINS` | `billing.*`, `order.*`, `credit.*`, `publish.*`, `outbound.*`, `kyb.*`, `team.*`, `tenant.*` | 液态 UI 禁止直执的高危写域黑名单 | 命中后拦截直执并升轨 `lingshu.business` + HITL |
| `HANDOFF_TYPES` / `HANDOFF_STATUSES` | `DELEGATION`, `LEAD_TRANSFER`, `ESCALATION`, `RESULT_RETURN` / `CREATED`, `PENDING_GATE`, `DISPATCHED`, `ACCEPTED`, `COMPLETED`, `REJECTED`, `FAILED`, `EXPIRED`, `CANCELLED` | 跨 Agent 交接类型与 8 态状态机 | `maxHops = 5`，强制 `idempotencyKey` 与 `expiresAt` |
| `HITL_LEVELS` | `L1_AUTO` / `L2_INLINE_CONFIRM` / `L3_STRONG_APPROVAL` | 分级人工确认等级 | 默认业务写动作不低于 `L2_INLINE_CONFIRM` |
| 新增权限码与文件场景 | 权限：`admin.compliance.manage`, `compliance.manage`；文件场景：`compliance_qualification` | 词库管理权限与资质附件私有直传场景 | 分别授予 `platform_admin`、`tenant_owner + store_manager` |

## 9. 验收标准（Acceptance Criteria）

### AC-01：五层词库叠加、显式 `ownerScope` 防护与资质有效期闭环
**关联**：FR-01, FR-02, BR-01, BR-02, BR-03
- **Given**：平台基础库存在红线词“全网第一”（`ownerScope='PLATFORM'`, `allowTenantWhitelist=false`），行业库存在“美白淡斑”（`allowTenantWhitelist=true`）；租户 A 上传资质文件（`compliance_qualification` 场景）并添加“美白淡斑”白名单（含 `expiresAt`）。
- **When**：1）租户 A 尝试加白“全网第一”；2）在有效期内检查“美白淡斑”；3）将 `expiresAt` 置为过期后再检查；4）尝试在租户侧 SQL/API 越权修改 `ownerScope='PLATFORM'` 记录。
- **Then**：1）返回 422 拒绝且引擎 100% 拦截“全网第一”；2）有效期内租户 A 放行、租户 B 仍拦截；3）过期后租户 A 自动恢复拦截；4）应用层硬校验与 RLS 双重阻断越权写平台库。
- **验证方式**：单元测试 + 真库 PG/Redis 集成测试。

### AC-02：抗变体归一化、防误杀边界与原文精确区间映射
**关联**：FR-02, NFR-01
- **Given**：词库包含“最有效”（`CONTAINS`）、“第一”（`CONTAINS`, `safePhrases=['第一时间']`）与“vx”（`WORD_BOUNDARY`）。
- **When**：检查包含变体 `"最 * 有\u200b效"`、正常短语 `"我们将第一时间回复您"` 及英文词 `"avx 指令集 / 加我 vx 123"` 的文本，并压测 2,000 字文本。
- **Then**：变体精确命中且 `original.slice(start, end)` 无偏移；`"第一时间"` 与 `"avx"` 零误杀；独立 `"vx"` 准确命中；2,000 字 P95 ≤ 15ms。
- **验证方式**：自动化单元测试 + 性能基准测试。

### AC-03：结构化多字段对象合规检查
**关联**：FR-03
- **Given**：输入 `{ title: "全网第一护肤品", body: "日常补水保湿分享", tags: ["护肤", "100%见效"], firstComment: "私信 vx" }`。
- **When**：调用 `POST /api/v1/merchant/compliance/check`。
- **Then**：全局 `decision='BLOCK'`，`body` 标记 `PASS`，其余问题字段分别返回精确 `fieldPath`、原文高亮区间、法规依据与建议替换词。
- **验证方式**：单元测试 + API 真库集成测试。

### AC-04：触达时段“只严不宽”与 AI 标识分级校验
**关联**：FR-04, BR-05, BR-06
- **Given**：默认时段东八区 `08:30–20:00`，法定上限 `08:00–21:00`。
- **When**：租户提交 `07:30–22:00`；提交 `09:00–19:00` 并在 `19:30` 检查外呼；检查缺 AI 标识的 `public_publish` 与 `private_assist`。
- **Then**：越界配置返回 422；`19:30` 返回 `BLOCK` 及次日 `09:00` 建议；`public_publish` 返回 `BLOCK`、`private_assist` 返回 `WARN`，且均附带标准中文声明文案。
- **验证方式**：单元测试 + API 集成测试。

### AC-05：分层改写、二次 DFA 复检与双层静态库自进化闭环
**关联**：FR-05, FR-06, FR-09, BR-07
- **Given**：命中词 A 配有静态替换词；命中词 B 无静态替换词，通过 Stub LLM Port 返回局部短语替换并过二次 DFA。
- **When**：1）分别对 A、B 调用 `/rewrite`；2）模拟 LLM 返回仍含违禁词的改写；3）对 B 的合规替换连续提交 3 次商家 `ACCEPTED` 反馈触发 `RewriteCandidateScorerPort`（含 Jev 原语形态 Mock）裁决；4）在租户 B 下检查词 B。
- **Then**：1）A 走 Tier 1 `rule_static` 不调 LLM，B 走 Tier 2 并入租户 A `CANDIDATE` 池；2）二次违规被二次 DFA 拦截绝不返回 `PASSED`；3）达阈值且裁决胜出超 +10% 后晋升为租户 A `ACTIVE` 词（旧版归档），下次租户 A 改写直接命中 Tier 1 静态替换；4）租户 B 不受租户 A 进化词污染。
- **验证方式**：单元测试 + API 真库集成测试。

### AC-06：Redis 版本热刷新与缓存故障降级
**关联**：FR-07, NFR-02, NFR-03
- **Given**：两个独立合规引擎实例共享真库 PG 与真 Redis。
- **When**：管理端新增平台词条后立即在实例 B 检查；随后模拟 Redis 断连并在实例 B 检查。
- **Then**：实例 B 无需重启即刻命中新词；Redis 故障时实例 B 沿用本地快照准确拦截并打脱敏告警日志。
- **验证方式**：PG + Redis 真库双实例集成测试。

### AC-07：双端物理隔离、容量护栏与现有 `audit_logs` 审计复用
**关联**：FR-08, FR-09, BR-02, BR-03, BR-09, CHG-02
- **Given**：准备 `platform_admin`、租户 A（老板/店长/运营）、租户 B 账号。
- **When**：跨端调用、越权写词库、超限导入（1,001 条）或超限自定义词（>500/>200）、正常词库变更与合规拦截。
- **Then**：跨端与运营写词库均返回 403；超限返回 422；词库变更与脱敏合规拦截记录全部写入现有 `audit_logs` 表，无明文正文泄露。
- **验证方式**：API 真库集成测试。

### AC-08：A2UI v1.0 协议、`A2UIMixedStreamParser` 流式交错解析与 SSE 升级
**关联**：FR-10, CHG-01, BR-08, BR-10
- **Given**：输入一段模拟 LLM 分片流：`"先看汇总：\n<a2ui>\n{\"version\":\"1.0\",\"createSurface\":...}\n{\"version\":\"1.0\",\"updateComponents\":...}\n{\"version\":\"1.0\",\"updateDataModel\":...}\n</a2ui>\n需要我继续优化吗？"`。
- **When**：通过 `A2UIMixedStreamParser` 逐 chunk 喂入解析，并检索全仓 `a2ui.block` / `a2uiBlock`。
- **Then**：围栏外文字按 chunk 产出 `text.delta`，围栏内原始 JSON 零泄露到 `text.delta`、逐行产出合法 `a2ui.surface` 事件；`catalogId` 固定且支持向下兼容的 `catalogVersion`；旧 `a2ui.block` 全仓清零。
- **验证方式**：自动化流式分片单元测试 + 全局检索 + `pnpm build`。

### AC-09：Catalog 护栏、液态黑名单升轨与 `A2UIUserAction` 防篡改
**关联**：FR-11, BR-08, BR-09
- **Given**：调用 `validateA2UIMessage` 与 `evaluateA2UIActionGuard`。
- **When**：传入 1）合法 `lingshu.basic` 液态 Surface 与开放语义动作 `compare_stores`；2）LLM 试图生成 `lingshu.business` 强事务卡、未注册组件、紫粉色、超 60 节点/深 7/超 64KB；3）含脚本/外链/直调写 API 或高危域（`billing.charge`、`publish.xiaohongshu`）的 Action；4）携带伪造 `approved`/`amount` 字段的 `A2UIUserAction`。
- **Then**：1）放行；2）全部拦截并降级为纯文本摘要；3）注入/直调阻断，高危域返回 `ESCALATE_TO_TRACK_A`；4）Schema 剥离/拒绝未授权裁决字段，强制要求引用 ID + `idempotencyKey`。
- **验证方式**：自动化单元测试（正反例全覆盖）。

### AC-10：分级 HITL 与生产级跨 Agent Handoff 契约验证
**关联**：FR-12, BR-09
- **Given**：`packages/shared` 导出 HITL 与 Handoff Schema 及纯函数护栏校验器。
- **When**：校验 4 类交接类型、8 态状态机合法/非法跃迁、`hopCount=6` 超限、环路 `acquisition → wecom_basic → acquisition`、缺 `idempotencyKey` / `expiresAt`、`TEMP_HIRE_ALLOWED` 进入 `PENDING_GATE` 及 `HandoffOutcome` 回执。
- **Then**：合法样本全部通过，环路、超跳数、非法状态跃迁与缺幂等键样本 100% 精准拦截。
- **验证方式**：自动化单元测试。

### AC-11：`a2ui-patterns.md` 规范同步与全仓工程门禁
**关联**：FR-13, NFR-04, NFR-05
- **Given**：本 Feature 所有文档与代码变更就绪。
- **When**：核对 `.agents/skills/lingshu-ui-ux/references/a2ui-patterns.md` 并执行 `pnpm typecheck && pnpm test && pnpm build && pnpm check:constraints`。
- **Then**：规范文档已完整覆盖多字段合规单卡交互与 A2UI v1.0 交错流式液态渲染；全仓门禁 100% 通过。
- **验证方式**：文档核对 + 终端全量门禁验证。

## 待确认事项

无（所有需求、协议版本、Jev 决策模型适配边界、双保险隔离、证件闭环与审计复用均已确认并归入正文）。

## 变更记录

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-06 | 初版定稿（Q1–Q6 确认结论） | 全文 |
| 2026-12-06 | v2 修订：升级 A2UI v1.0 + 固定 `catalogId`/向下兼容 `catalogVersion` + `A2UIMixedStreamParser` 交错流式解析；新增双层可进化静态改写库（兼容 TypeSafe AI Jev 决策原语）；补全生产级 Handoff 4 类/8 态/防环契约；纳入显式 `ownerScope` 双保险、`matchMode`/`safePhrases` 防误杀、复用 `storage_files` 证件有效期闭环、`A2UIUserAction` 防篡改及复用现有 `audit_logs` | 全文（FR-01~FR-13, BR-01~BR-10, AC-01~AC-11） |
