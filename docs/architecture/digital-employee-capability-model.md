# 灵枢 AI · 数字员工、技能、连接器与知识库四元能力模型（定稿 v1）

> **文档定位**：本文件记录 2026-12-16 针对「数字员工（AgentPreset）× 技能（Skill）× 连接器（Connector）× 知识库（KB）」四层关系的架构与产品审查定稿结论。  
> **使用方式**：作为「数字员工职业档案」原型设计的直接对照基线，以及后续能力层与数字员工重构 Feature 的真源输入。

---

## 1. 决策简报（已拍板结论）

| 序号 | 议题 | 已拍板结论 |
|---|---|---|
| **D1** | **技能（Skill）与能力示例的关系** | **单源事实（SSOT）+ 分层投影**：Skill 统一承载「给 AI 看的 SOP 正文」与「给老板看的交付示例 + 一键试用指令」；卡片与 Tab 1 只投影 Top 3~4 个精选招式，Tab 2 展示全量，彻底避免多 Skill 聚合打架。 |
| **D2** | **数字员工与连接器的关系** | **岗位权限上界 + 技能软依赖**：连接器对员工是「工位权限上界（`NONE` / `ALL` / `ALLOWLIST`）」，对技能是「软依赖与自动化解锁（未连接可优雅降级，连接后解锁闭环）」；运行时取交集防越权。 |
| **D3** | **数字员工与知识库（KB）的关系** | **分层精准绑定**：知识库是不同数字员工专业差异的核心体现；平台层定义默认策略与推荐官方库/分类，租户层支持按数字员工精准绑定门店知识库（`boundKbIds`）。 |
| **D4** | **商家端产品心智收口** | **去 ERP 化与零技术负担**：连接器是一次性配置好的后台基础设施，默认静默生效；商家在日常对话与数字员工档案中，优先感知「业务招式、资料就绪度、协作搭档与审批红线」。 |

**一句话定义四元职责**：
- **数字员工（AgentPreset）**：定**岗位角色与安全上界**（负责什么、能碰哪些系统、查哪些知识库、和谁协作、什么动作必须问老板）。
- **技能（Skill）**：既是给 AI 看的**方法论 SOP**，也是给老板看的**招式说明书（含交付示例与试用指令）**。
- **连接器（Connector）**：对员工是**权限边界**，对技能是**软依赖配件**（未接可降级产草稿，接通后自动执行）。
- **知识库（KB）**：按岗位**精准分流与绑定**，体现不同数字员工的专业资料壁垒。

---

## 2. 四元能力关系全景架构

```mermaid
flowchart LR
    DE["数字员工 (AgentPreset)\n岗位定位 · 人设 · 协作白名单"]

    subgraph Authority["岗位安全上界 (硬约束)"]
        CP["连接器权限上界\nNONE / ALL / ALLOWLIST"]
        KB["知识库范围\n平台默认 + 租户精准绑定"]
        HITL["审批红线 (HITL)\n需要老板确认的动作"]
    end

    subgraph Playbook["岗位招式 (Skill)"]
        SK["技能 (SOP + 交付示例 + 试用指令)\n平台 / 行业 / 门店私有"]
    end

    subgraph Infra["外部系统 (Connector)"]
        CN["连接器 (MCP / HTTP / OAuth)\n已连接 / 未连接 / 不可用 + 降级说明"]
    end

    DE -->|"1. 声明安全边界"| Authority
    DE -->|"2. 绑定全量 & 精选 Top 3~4 招式"| SK
    SK -->|"3. 声明软依赖 (requiredConnectors)"| CN
    CP -.->|"4. 运行时强制取交集\n(技能/意图所需 ∩ 员工上界 ∩ 门店已启用)"| CN
```

---

## 3. 核心机制与防冲突规则

### 3.1 多 Skill 挂靠下的聚合与防打架规则（D1）

1. **Skill 自身字段（单源真值）**：
   - `title`：招式中文名（如「活动策划」「文案审校」）；
   - `summary`：触发场景一句话说明（供 Layer 2 目录与无示例时的降级文案）；
   - `content`：给 AI 看的完整 SOP 正文（经 `skill_load` 按需加载）；
   - `sampleOutput`（新增可选）：给老板看的交付物标题 + 示例正文；
   - `starterPrompt`（新增可选）：点「试用此示例」时预填给总管家的任务指令；
   - `requiredConnectors` / `requiredTools`：声明该招式软依赖的外部系统与工具。
2. **员工侧精选与排序（不打架规则）**：
   - **Tab 2「已掌握的技能」**：展示归属该员工的**全量**有效技能（官方绑定技能 + 租户指定给该员工的门店私有技能）。
   - **员工卡片标签 & Tab 1「能帮你做什么」**：**严格只投影 Top 3~4 个精选招式**：
     1. 优先按员工版本显式配置的 `featuredSkillCodes`（或 `boundSkillCodes` 有序数组前 3~4 项）取数；
     2. 优先展示带 `sampleOutput` 的技能，无示例时降级展示 `summary`；
     3. 当 `boundSkillCodes = null`（如总管家自动发现全部技能）时，必须通过 `featuredSkillCodes` 显式指定 3 个招牌示例，禁止把全平台技能平铺涌入 Tab 1；
     4. 商家自建门店私有技能默认进入 Tab 2，支持商家标记「设为常用招式」置顶至 Tab 1（上限 1~2 席，避免撑爆布局）。
3. **运行时铁律**：
   - `skill_load` 必须强校验员工 `boundSkillCodes` 白名单；
   - 当员工为 `boundSkillCodes = null` 且用户在输入框用 `/` 点选 `selectedSkillCodes` 时，**严禁**收窄掉原本的自动发现能力；
   - 用户显式 `/` 点选的技能，首轮直接预加载正文与允许范围内的关联工具，减少 1 轮无效推理。

### 3.2 连接器权限上界与软依赖降级规则（D2）

1. **员工版本连接器策略（硬上界）**：
   - 将 `allowExternalConnectors: boolean` 演进为三态策略 `connectorPolicy`：
     - `NONE`：绝对禁止调用任何外部连接器（例如纯审稿「法务官」）；
     - `ALL`：允许调用门店全部已启用连接器（例如「AI 经营总管家」）；
     - `ALLOWLIST`：仅允许调用指定连接器 slug / 分类（例如「获客官」限社媒与素材类、「外呼专员」限外呼线路类）。
   - **运行时强约束**：无论是模型主动调用 `connector_load`、用户点选预挂载，还是 `skill_load` 自动联动 `requiredConnectors`，最终可执行工具集强制满足：
     `有效外部工具 = 意图/技能所需连接器 ∩ 员工 connectorPolicy 上界 ∩ 门店已启用且已授权连接器`。
2. **档案展示自动聚合**：
   - 员工档案 Tab 2 中的「所需连接器」= `员工 ALLOWLIST 声明的连接器` ∪ `该员工已掌握技能的 requiredConnectors`（去重聚合）。
   - 结合门店实时状态展示三态：`已连接` / `未连接` / `不可用（套餐未包含）`，并附一句人话说明**未连接时的降级边界**（如「可先准备提纲，接通线路前不能呼叫」）。
   - 「未连接」态提供原位轻量操作入口（跳转连接器配置或直接发起 OAuth 弹窗），让档案兼具「就绪检查台」价值。

### 3.3 数字员工 × 知识库精准绑定规则（D3）

1. **平台层（`agent_preset_versions`）**：
   - 定义 `kbPolicy`（`NONE` / `ALL` / `SCOPED`）与推荐关联的平台官方行业库 / 知识库分类标签，保证新租户开箱即用时，员工档案即能呈现差异化的专业知识库。
2. **租户层（租户员工绑定表 `tenant_agent_bindings`）**：
   - 允许商家按数字员工精准勾选/限定门店知识库（`boundKbIds`）；未单独配置时，自动继承平台默认策略。
3. **运行时**：
   - `kb_search` 接收员工解析后的 `allowedKbIds`（或加权提示），确保法务官优先查合规库、客服优先查接待库，消除全库混搜噪音。

### 3.4 总管家委派专项员工的贯通规则

- 954 已将日常对话收口为总管家唯一入口。当总管家调用 `delegate_to_agent` 派活给专项员工时：
  1. 必须透传用户在本轮显式点选的意图上下文（`selectedSkillCodes` / `selectedConnectorIds`）；
  2. 专项员工执行时以**自身版本的工具白名单、技能包、连接器上界和知识库绑定**为准（结合租户套餐与用户 RBAC 权限兜底），不再被总管家的 `parentAllowedTools` 简单取交集误杀专项能力。

---

## 4. 给「数字员工职业档案」原型的直接对照清单

> 以下清单逐块对齐你正在打磨的档案原型，确保原型里的每一项交互和文案，未来都能 **100% 由真实后端数据驱动**，零硬编码假数据。

| 原型位置 | 展示内容 | 真实数据来源 | 状态与边界约定 |
|---|---|---|---|
| **团队页员工卡片** | 头像、姓名、套餐三态点、一句话定位、**3 个代表招式标签**、「查看档案」+「让总管家安排」 | `agent_presets` + 精选 Top 3 `agent_skills.title` + 套餐准入态 | **移除**当前卡片底部硬贴全租户前 3 个连接器的做法；`未包含` 态不显示「让总管家安排」，改为「升级套餐 / 联系管理员」。 |
| **档案弹窗 · Tab 1「能力示例」** | 1. **能帮你做什么**：3~4 个可切换招式按钮 + 交付示例卡片 + 底部「试用『XX』示例」按钮；<br>2. **开始前需要什么**：你需要提供 / 可用资料 / 执行边界 | 1. 精选 `agent_skills`（`title` / `sampleOutput` / `starterPrompt`）；<br>2. 员工版本简要说明 + 关联 KB/连接器摘要 + HITL 红线摘要 | 选某个招式点「试用示例」时，预填该招式的 `starterPrompt`（而非泛化模板）并带上该 `skillCode` 交由总管家执行；`未包含` 态可浏览示例但隐藏试用提交按钮。 |
| **档案弹窗 · Tab 2「技能与资料」** | 分三段：<br>1. **已掌握的技能**（标签列表）；<br>2. **关联知识库**（库名 + 检索范围说明 + 状态点）；<br>3. **所需连接器**（系统名 + 权限/降级边界说明 + 状态点） | 1. 全量绑定/归属 `agent_skills`；<br>2. 员工 KB 策略 + 租户精准绑定 KB 列表；<br>3. `ALLOWLIST ∪ 技能 requiredConnectors` + 租户安装/凭证态 | 1. 知识库状态：`可检索` / `暂未挂载` / `不可用`；<br>2. 连接器状态：`已连接` / `未连接（可一键去连接）` / `无需连接` / `不可用`；<br>3. 若员工 `connectorPolicy = NONE`（如法务官），明确展示「无需连接外部系统」而非空白。 |
| **档案弹窗 · Tab 3「团队协作」** | 协作链路：`总管家拆解 → 当前员工执行 → 下游搭档复核/跟进 → 总管家汇总` | `delegateTargetCodes` / `handoffTargetCodes` + 搭档员工档案 | 由真实协作白名单驱动；无下游搭档的独立岗位展示 `总管家拆解 → 当前员工执行 → 总管家汇总` 两步链路，不强凑第三步。 |
| **档案弹窗 · Tab 4「权限与费用」** | 1. **使用条件**（套餐已含 / 按次雇佣 / 未包含 + 扣分说明）；<br>2. **资料范围**（连接器与知识库只读/读写边界）；<br>3. **需要你决定的事**（HITL 确认红线 + 渐进授权信任态） | 套餐准入计算 + 连接器/KB 范围摘要 + `hitlActionOverrides` + `tenant_agent_memories`（渐进授权状态） | 把技术化的 `L2_INLINE_CONFIRM` / `L3_CONFIRM` 翻译为人话边界（如「对外发布前必须由你确认内容与账号」）；若商家已授予某动作自动信任，可在此展示并支持一键收回。 |

---

## 5. 待收口的 P0 存量代码漏洞清单（后续立项必含）

在本次代码审查中定位到以下 3 项需优先修复的运行时缺陷（供后续立项直接作为 P0 任务项）：

1. **`skill_load` 绕过 `allowExternalConnectors`**：[step-loop-tools.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/step-loop-tools.ts#L116-L137) 动态挂载技能依赖连接器时未检查员工的连接器权限上界。
2. **`selectedSkillCodes` 误收窄 `boundSkillCodes = null` 且 `loadSkillContent` 未验白名单**：[engine-prepare.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/engine-prepare.ts#L318-L320) 与 [db-skill-catalog.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/adapters/db-skill-catalog.ts#L133-L136)。
3. **总管家委派子员工上下文断链与交集误杀**：[collaboration-call.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/collaboration-call.ts#L27-L35) 未透传 `selectedSkillCodes` / `selectedConnectorIds`，且 [pg-delegation-handoff.adapter.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/agent-worker/src/adapters/pg-delegation-handoff.adapter.ts#L192-L196) 的 `intersectTools` 会削弱专项员工自身工具能力；同时 [agent-presets.seed.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/seeds/agent-presets.seed.ts#L14) 官方 11 位员工默认工具、技能与协作白名单尚无岗位差异化。
