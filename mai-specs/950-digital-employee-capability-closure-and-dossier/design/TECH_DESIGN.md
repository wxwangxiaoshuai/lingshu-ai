# 数字员工四元能力闭环与职业档案升级 技术方案

> Feature：950 | 有效需求来源：[PRD.md](../spec/PRD.md) | Profile：`standard` | 模板：`mai-specs/_templates/TECH_DESIGN.tmpl.md` | 代码基线：`main @ 83052a1` | 状态：待评审

[返回需求简报](../BRIEF.md) · [查看代码设计附录](./CODE_DESIGN.md)

---

## 需求依据与验收

- **有效需求来源**：[PRD.md](../spec/PRD.md)（已定稿，含全部需求 `FR-01`~`FR-18`、业务规则 `BR-01`~`BR-10`、非功能要求 `NFR-01`~`NFR-04` 与验收标准 `AC-01`~`AC-08`）。
- **视觉与交互真源**：[spec/prototype/index.html](../spec/prototype/index.html)、[docs/design/lingshu-design-v4.html](../../../docs/design/lingshu-design-v4.html)、[docs/design/dossier/index.html](../../../docs/design/dossier/index.html) 及 [lingshu-ui-ux SKILL.md](../../../.agents/skills/lingshu-ui-ux/SKILL.md)。
- **核心验收映射**：
  - `AC-01` / `AC-02`：商家端 `/agents` 团队页融合、职责筛选、自然眨眼机甲与 4 Tab 固定视口职业档案弹窗 + 一键试用预填（`FR-01`~`FR-04`）。
  - `AC-03` / `AC-04`：Tab 2 知识库精准绑定与连接器原位连接、Tab 4 渐进授权收回、私有技能置顶（上限 2 席）及禁用/删除防脏原子清理（`FR-05`~`FR-10`）。
  - `AC-05` / `AC-08`：四元标准分类字典、管理端先能力后员工配置化装配、11 位官方员工与轻量技能幂等 Seed、官方库按租户行业正交隔离与总管家/`system_ops` 保护（`FR-11`~`FR-14`, `FR-18`）。
  - `AC-06`：3 项 P0 存量运行时越权与委派断链修复回归（`FR-15`~`FR-17`）。
  - `AC-07`：`pnpm check:constraints`（T1/T2 + U1–U5/U7/U8）零违例 + `@lingshu/ui` 画廊登记 + `web-design-guidelines` 离线逐行审计 P0/P1 清零。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 闭环优先、复用现有底座**：
   - 复用既有表 `agent_presets`、`agent_preset_versions`、`agent_skills`、`connectors`、`knowledge_bases`、`kb_tenant_mounts`、`tenant_agent_memories` 及既有服务 `agent-preset.service.ts`、`agent-skill.service.ts`、`kb-management.service.ts`、`connector.service.ts`、`runtime-bridge.service.ts`。
   - 仅新增 **1 张** 租户级轻量绑定表 `tenant_agent_bindings`（单表收口租户按员工的 `bound_kb_ids`、`assigned_skill_codes`、`pinned_skill_codes`），不拆 3 张多对多关联表。
2. **四元能力分层解耦与硬边界前置**：
   - 先在 `@lingshu/shared` 沉淀四组标准中文分类字典（职责 / 技能 / 连接器能力 / 知识库业务）并统一驱动管理端、商家端与运行时，**界面零英文枚举与零裸内部 ID**。
   - 运行时强制落地 3 项 P0 安全与委派修复：连接器三方交集、`skill_load` 白名单 + `system_ops` 隔离、总管家委派上下文透传与专项工具保留 + 分岗 `kb_search`。
   - 禁用/删除/卸载任何被员工引用的技能、知识库或连接器前先预检、确认后同事务原子剔除，杜绝脏引用。
3. **严格遵守项目硬约束**：
   - **数据库**：零物理外键（`FOREIGN KEY` / `REFERENCES`），逻辑外键加索引，中文表/字段 `COMMENT`，强租户表 `FORCE RLS` + `createTenantScope(tx, tenantId)`，跨租户方法 `*Platform(tx: PlatformTx)`（门禁 T1/T2）。
   - **RBAC 零新增权限码**：复用 `agent.config.manage`、`connector.manage`、`kb.manage`、`billing.view`、`workspace.chat` 与 `admin.agent.*` / `admin.kb.*`。
   - **UI 门禁（`lingshu-ui-ux` + `web-design-guidelines`）**：唯一视觉真源 `packages/ui/src/tokens.css`（彻底零紫色、零硬编码 Hex），`apps/*` 零颜色/字阶/圆角/阴影类（U4），零原生表单控件，零抽屉（`Drawer`），新增 `@lingshu/ui` 导出必须登记 `apps/web-admin/src/gallery/registry.ts`（U5），交付前执行 `web-design-guidelines` 离线逐行审计。
4. **明确不做范围**：
   - 不开发新的外部业务连接器（严禁伪造未实现的外部连接器）；不开放商家端自建独立数字员工；不改变 954 工作台单入口收口原则。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Shared["@lingshu/shared (SSOT)"]
        DICT["四元标准分类字典 & 策略 Schema\n(AgentRole / Skill / Connector / KbBizScope)\nAgentConnectorPolicy / AgentKbPolicy / Dossier DTO"]
    end

    subgraph DB["@lingshu/db (Migration 0036 + Repos + Seeds)"]
        T_PRESET["agent_preset_versions\n(+featured_skill_codes / connector_policy / kb_policy / profile_guide)"]
        T_SKILL["agent_skills\n(+category / sample_output_* / starter_prompt)"]
        T_KB["knowledge_bases\n(+industry)"]
        T_BIND["tenant_agent_bindings (新增 FORCE RLS)\n(bound_kb_ids / assigned_skill_codes / pinned_skill_codes)"]
        SEED["11 官方员工差异化 Seed + 轻量真实官方技能 Seed"]
    end

    subgraph Runtime["@lingshu/agent-runtime + @lingshu/capability-hub + agent-worker"]
        P01["P0-1: connectorPolicy 三方交集\n(engine-prepare + step-loop-tools + runtime-bridge)"]
        P02["P0-2: selectedSkillCodes 不收窄\n+ skill_load 白名单 & system_ops 隔离"]
        P03["P0-3: delegate_to_agent 透传上下文\n+ 保留专项 allowedTools + 分岗 kb_search"]
    end

    subgraph API["apps/api (BFF & Control Plane)"]
        DOSSIER_API["商家端名录升级 & 4 Tab 档案聚合 API\n+ 租户绑定写接口 + 防脏预检/原子清理"]
        ADMIN_API["管理端四元能力装配 API\n+ 官方库行业/分类维护 + 总管家硬锁定"]
    end

    subgraph UI["@lingshu/ui + web-merchant + web-admin"]
        UI_LIB["AgentMechaAvatar (自然眨眼/唤醒/抬头)\nAgentDossierModal (4 Tab 固定视口)\nAgentTeamCard / AgentCollabStage"]
        MERCHANT["商家端 /agents 团队页 + 4 Tab 档案\n+ TenantSkillModal + KbFormModal + /workbench 预填"]
        ADMIN["管理端 /agents/:agentCode 装配台\n+ PlatformSkillModal + ConnectorFormModal + AdminPlatformKbFormModal"]
    end

    Shared --> DB
    Shared --> Runtime
    Shared --> API
    Shared --> UI
    DB --> Runtime
    DB --> API
    API --> MERCHANT
    API --> ADMIN
    UI_LIB --> MERCHANT
    UI_LIB --> ADMIN
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D-01：租户员工绑定采用单表 `tenant_agent_bindings` + JSONB 数组 + GIN 索引** | 每租户仅 ~11 位员工、单员工绑定的 KB/私有技能数在个位数级别；单表 JSONB 使团队页/档案读取仅需 1 次索引查询，GIN 索引使反查引用 O(log N)，同时在同事务内原子剔除脏引用最简洁。 | 备选为拆 3 张规范化关联表（`tenant_agent_kbs` / `tenant_agent_skills` / `tenant_agent_pins`），会增加 3 套表/RLS/仓储与多次 JOIN 复杂度；若未来单员工绑定数超百级可再拆分。 | 已确定（符合 MVP 原则） | [§2.1.1](#211-数据结构设计) / [CODE_DESIGN §2](./CODE_DESIGN.md#2-数据库-schema-与租户绑定仓储packagesdb) |
| **D-02：彻底删除旧列 `allow_external_connectors` 与旧分类枚举（零兼容层、零技术债）** | Migration `0036` 先按旧值回填 `connector_policy` 后直接 `DROP COLUMN IF EXISTS allow_external_connectors`，并一次性 SQL 清洗旧 `agent_presets.category` / `connectors.category` / 非标准 `knowledge_bases.biz_scope`；全仓删除 `allowExternalConnectors` 25 处引用及一切旧枚举映射/自由文本兼容分支，前后端与运行时全面唯一使用标准四元模型。 | 需同步配套发版 DB 迁移、API/Worker 与双端前端（无灰度双写期）；备选为保留双写与兼容映射，但会留下死列与长期技术债，违背本需求零兼容硬原则。 | 已确定（零兼容、零技术债） | [§2.1.1](#211-数据结构设计) / [§4](#4-兼容性考量) |
| **D-03：按 Run 作用域动态包装 `skill_load` 与 `kb_search` 工具** | 在 `engine-prepare.ts` 装配本轮上下文时，基于 `pluginCtx.availableTools` 检测静态工具存在性，向 `pluginCtx.runToolSession` 覆写绑定当前员工 `skillResolveOpts` 的 `skill_load` 与绑定 `EffectiveKbSearchScope` 的 `kb_search`（当 `kbScope.mode === 'NONE'` 时直接从 `availableTools` 过滤移除 `kb_search`），模型参数无法覆盖或伪造边界。 | 每次 run 构造至多 2 个轻量工具对象，内存开销可忽略；备选为通过 `TenantContext` 塞入员工字段，但会污染通用 `TenantContext` 语义。 | 已确定 | [§2.3.3](#233-运行时安全与委派闭环packagesagent-runtime--capability-hub--agent-worker) / [CODE_DESIGN §3](./CODE_DESIGN.md#3-三项-p0-运行时修复与-kb-精准分流packagesagent-runtime--capability-hub--agent-worker) |
| **D-04：防脏清理采用「只读预检端点 + 同事务原子剔除」两段式** | 前端点击禁用/删除/卸载前先调轻量 `GET .../references` 获取受影响员工名称并渲染高风险 `AlertDialog`；用户确认后调用原禁用/删除/卸载接口，后端在**同一数据库事务**内先剔除所有关联/置顶记录再变更目标状态。 | 多 1 次轻读预检请求（仅点击敏感操作时触发，不影响主流程性能）；即使绕过预检直接调删除接口，后端事务仍保证数据库零脏引用。 | 已确定 | [§2.1.2](#212-数据流设计) / [§2.1.3](#213-接口设计) |
| **D-05：机甲自然眨眼/唤醒/悬停微动效下沉 `@lingshu/ui`** | 复用 `docs/design/dossier/portrait.js` 与 `motion.js` 算法，增强 `mecha-canvas.ts`（新增 `lift` 参数）和 `AgentMechaAvatar`（错峰随机眨眼 + `wakeToken` + `lifted` + `IntersectionObserver` + `prefers-reduced-motion`），团队页卡片与档案弹窗头部共用同一组件，零调试按钮。 | 需同步更新画廊 `registry.ts` 与单测；备选为仅在 `web-merchant` 写页面级 canvas 逻辑，会违反 `packages/ui` 统一沉淀约束。 | 已确定 | [§2.3.5](#235-ui-组件库与双端页面packagesui--web-merchant--web-admin) / [CODE_DESIGN §5](./CODE_DESIGN.md#5-机甲自然眨眼唤醒悬停微动效与-4-tab-固定视口档案组件packagesui) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

迁移文件：`packages/db/migrations/0036_digital_employee_capability_closure.sql`（严格遵守：零物理外键 `FOREIGN KEY`/`REFERENCES`、逻辑外键建索引、全表全字段中文 `COMMENT`、强租户表 `FORCE RLS` + `GRANT ... TO lingshu_app`）。

1. **新增表：`tenant_agent_bindings`（强租户表，启用 `FORCE RLS`）**

| 字段名 | 类型 | 约束/默认 | 中文含义（COMMENT） |
|---|---|---|---|
| `id` | `TEXT` | `PRIMARY KEY` | 租户员工能力绑定主键（Branded ID 前缀 `abind_`） |
| `tenant_id` | `TEXT` | `NOT NULL` | 所属租户 ID（逻辑外键，RLS 隔离列） |
| `agent_code` | `TEXT` | `NOT NULL` | 数字员工编码（逻辑外键指向 `agent_presets.agent_code`） |
| `bound_kb_ids` | `JSONB` | `NOT NULL DEFAULT '[]'` | 商家为该员工精准绑定的知识库 ID 数组；为空时自动继承平台 `kb_policy` |
| `assigned_skill_codes` | `JSONB` | `NOT NULL DEFAULT '[]'` | 归属给该员工的门店私有技能编码数组 |
| `pinned_skill_codes` | `JSONB` | `NOT NULL DEFAULT '[]'` | 置顶至档案 Tab 1 常用招式的私有技能编码数组（上限 2 席，为 `assigned_skill_codes` 子集） |
| `updated_by` | `TEXT` | `NULL` | 最近修改人用户 ID |
| `created_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 创建时间（UTC） |
| `updated_at` | `TIMESTAMPTZ` | `NOT NULL DEFAULT NOW()` | 更新时间（UTC） |

- **索引**：
  - `ux_tenant_agent_bindings_tenant_agent`：`UNIQUE (tenant_id, agent_code)`
  - `idx_tenant_agent_bindings_tenant`：`(tenant_id)`
  - `idx_tenant_agent_bindings_bound_kbs_gin`：`USING GIN (bound_kb_ids jsonb_path_ops)`（支撑 KB 删除/卸载反查）
  - `idx_tenant_agent_bindings_assigned_skills_gin`：`USING GIN (assigned_skill_codes jsonb_path_ops)`（支撑私有技能禁用/删除反查）

2. **增量变更既有表**

| 表名 | 新增/变更列 | 类型与默认值 | 用途与历史数据回填 |
|---|---|---|---|
| `agent_skills` | `category` | `TEXT NOT NULL DEFAULT 'general'` | 7 类标准技能分类（`system_ops` 仅平台可建、不对租户可见）；建局部索引 `(tenant_id, category) WHERE deleted_at IS NULL` |
| `agent_skills` | `sample_output_title` | `TEXT NULL` | 给老板看的交付示例标题（D1 SSOT） |
| `agent_skills` | `sample_output_content` | `TEXT NULL` | 给老板看的交付示例正文（保留换行，建议 ≤ 2000 字） |
| `agent_skills` | `starter_prompt` | `TEXT NULL` | 点击「试用示例」时预填给总管家的任务指令（≤ 500 字） |
| `agent_preset_versions` | `featured_skill_codes` | `JSONB NULL` | `string[] \| null`，员工卡片与 Tab 1 精选招式有序列表（Top 3~4） |
| `agent_preset_versions` | `connector_policy`（新增）<br>`allow_external_connectors`（**删除**） | `JSONB NOT NULL DEFAULT '{"mode":"ALL","allowedCategories":[],"allowedConnectorIds":[]}'` | 三态连接器权限上界（`NONE` / `ALL` / `ALLOWLIST`）；迁移时先按 `allow_external_connectors = false` 回填 `mode = 'NONE'`，随后直接 `DROP COLUMN IF EXISTS allow_external_connectors` |
| `agent_preset_versions` | `kb_policy` | `JSONB NOT NULL DEFAULT '{"mode":"ALL","recommendedBizScopes":[],"recommendedPlatformKbIds":[]}'` | 三态知识库默认策略（`NONE` / `ALL` / `SCOPED`） |
| `agent_preset_versions` | `profile_guide` | `JSONB NULL` | 档案 Tab 1 下半区「开始前需要什么」三项人话摘要（`userProvides` / `dataScopeSummary` / `boundarySummary`） |
| `knowledge_bases` | `industry` | `TEXT NULL` | 仅 `PLATFORM_SHARED` 官方库生效，复用 `TENANT_INDUSTRIES` 8 大行业或 `NULL`（全行业通用）；建索引 `(scope, industry, status) WHERE deleted_at IS NULL` |

3. **迁移期存量数据一次性清洗与旧列移除（0036 SQL 内执行，代码层零兼容逻辑）**
   - `agent_preset_versions`：先由 `allow_external_connectors = false` 回填 `connector_policy = '{"mode":"NONE","allowedCategories":[],"allowedConnectorIds":[]}'`，随后立即 `ALTER TABLE agent_preset_versions DROP COLUMN IF EXISTS allow_external_connectors`。
   - `agent_presets.category`：`GROWTH → CONTENT_GROWTH`、`SERVICE → CUSTOMER_FOLLOWUP`、`CUSTOM → SALES_CONVERSION`、`ANALYTICS → BUSINESS_ANALYTICS`、`COMPLIANCE → COMPLIANCE_RISK`，其余非 6 标准枚举值统一置为 `CONTENT_GROWTH`（保留 `ORCHESTRATION`）。
   - `connectors.category`：非 7 类标准分类（含旧值 `GENERAL`）统一清洗为 `office_general`。
   - `knowledge_bases.biz_scope`：非 6+1 标准分类的存量自由文本或空值统一重置为 `'general'`，应用层与前端严格只认 `KbBizScopeCategorySchema`。

#### 2.1.2 数据流设计

**主链路 1：职业档案打开 → 一键试用 → 总管家委派专项员工安全执行**

```mermaid
sequenceDiagram
    participant U as 商家用户
    participant FE as web-merchant (/agents & /workbench)
    participant API as apps/api (Dossier Service)
    participant RT as agent-worker (engine-prepare / step-loop)
    participant DB as PostgreSQL (RLS)

    U->>FE: 点击员工卡片 / 查看档案
    FE->>API: GET /merchant/agent/presets/:agentCode/dossier
    API->>DB: 批量查询(≤4次): preset+version / effectiveSkills / binding / KBs+connectors+memories
    API-->>FE: 4 Tab 聚合 DTO（过滤 system_ops & 按行业过滤官方库）
    U->>FE: Tab 1 选第2个招式，点「试用『XX』示例」
    FE->>FE: navigate('/workbench', { state: { prefillPrompt, prefillSkillCodes } })
    FE->>FE: 预填输入框 + 挂载技能胶囊，立即 replace state: null（不自动发送）
    U->>RT: 点击发送消息给总管家
    RT->>RT: P0-2: 总管家首轮直载 selectedSkillCodes 且不收窄自动发现
    RT->>RT: P0-3: delegate_to_agent 透传 selectedSkillCodes / selectedConnectorIds
    RT->>RT: 子员工以自身 allowedTools 为准，绑定自身 skill_load / kb_search / connectorPolicy
    RT->>RT: P0-1: skill_load / connector_load 强制三方交集，越界返回降级提示
```

**主链路 2：技能/知识库禁用、删除或卸载防脏原子清理**

```mermaid
sequenceDiagram
    participant U as 老板/店长 或 平台运营
    participant FE as 前端确认弹窗 (AlertDialog)
    participant API as apps/api Service
    participant DB as PostgreSQL

    U->>FE: 点击禁用/删除技能 或 删除/卸载知识库
    FE->>API: GET .../references (只读预检)
    API->>DB: 命中 GIN 索引反查受影响员工列表
    API-->>FE: { affectedAgents: [{ agentCode, agentName, isPinned? }] }
    FE->>U: 渲染高风险 AlertDialog（列出员工名称与回退说明）
    U->>FE: 点击「解除关联并执行」
    FE->>API: PATCH/DELETE 目标资源
    API->>DB: BEGIN TRANSACTION
    API->>DB: 1. 原子剔除 tenant_agent_bindings (或 agent_preset_versions) 关联与置顶
    API->>DB: 2. 执行目标资源禁用/软删/卸载
    API->>DB: COMMIT
    API-->>FE: 200 OK（前端刷新：招式顺位补齐 / KB 回退默认策略）
```

#### 2.1.3 接口设计

**A. 商家端接口（前缀 `/api/v1/merchant`）**

| 方法与路径 | 权限门禁 | 变更类型 | 请求/响应与关键约束 |
|---|---|---|---|
| `GET /agent/presets` | `workspace.chat` (`allowFrozenReadonly`) | 升级 | 响应每项新增 `roleCategory`、`roleCategoryLabel`、`featuredSkills`（Top 3：`skillCode`/`title`/`isPinned`），移除旧版全租户前 3 连接器拼接；批量查询 ≤ 4 次 DB 往返。 |
| `GET /agent/presets/:agentCode/dossier` | `workspace.chat` (`allowFrozenReadonly`) | 新增 | 返回 4 Tab 完整聚合 DTO：`header`、`tab1_capabilities`（Top 4 精选招式 + `profileGuide`）、`tab2_skillsAndData`（隐藏 `system_ops`、官方库按租户行业过滤、连接器聚合 `ALLOWLIST ∪ 技能 requiredConnectors`）、`tab3_collaboration`（2 步或 3 步真实链路）、`tab4_permissionsAndBilling`（人话 HITL + 渐进授权项与 `canRevoke` 标志）。 |
| `PUT /agent/presets/:agentCode/binding` | `agent.config.manage` (`isWriteAction`) | 新增 | 入参 `{ boundKbIds: string[] }`。校验：① 禁止修改 `orchestrator`（`422 AGENT_ORCHESTRATOR_LOCKED`）；② 校验 `boundKbIds` 均属于本租户可见且有效库（`store_manager` 仅可绑定全租户库、已挂载平台库及本人门店库）；③ 允许传空数组表示清空回退默认 `kbPolicy`。 |
| `GET /agent/skills` | `workspace.chat` (`allowFrozenReadonly`) | 升级 | 过滤掉 `category === 'system_ops'`；行业技能按租户 `industry` 过滤；私有技能附带 `category`、`assignedAgentCodes`、`pinnedAgentCodes`。 |
| `POST /agent/skills` / `PATCH /agent/skills/:skillId` | `agent.config.manage` (`isWriteAction`) | 升级 | 新增 `category`（`MerchantSkillCategorySchema`，禁 `system_ops`）、`assignedAgentCodes?: string[]`、`pinnedAgentCodes?: string[]`。校验：禁止归属/置顶给 `orchestrator`；校验每个目标员工置顶总数 ≤ 2（超限返回 `422 AGENT_PINNED_SKILL_LIMIT_EXCEEDED` 并带员工中文名）；同事务更新 `agent_skills` 与 `tenant_agent_bindings`。当 `PATCH` 将 `enabled` 设为 `false` 时，同事务原子清理该 `skillCode` 在 `tenant_agent_bindings` 的引用。 |
| `GET /agent/skills/:skillId/references` | `agent.config.manage` (`allowFrozenReadonly`) | 新增 | 只读预检：返回 `{ affectedAgents: Array<{ agentCode, agentName, isPinned }> }`。 |
| `DELETE /agent/skills/:skillId` | `agent.config.manage` (`isWriteAction`) | 升级 | 同事务先原子清理 `tenant_agent_bindings` 中该 `skillCode` 的 `assigned_skill_codes` 与 `pinned_skill_codes`，再软删技能。 |
| `GET /kb/platform-catalog` | `requireMerchantAuth()` | 升级 | 强制按租户 `industry` 过滤：`kb.industry === null \|\| kb.industry === tenantIndustry \|\| isMountedByTenant`（BR-09）。 |
| `POST /kb` / `PATCH /kb/:kbId` | `kb.manage` (`isWriteAction`) | 升级 | `bizScope` 严格校验为 6+1 标准分类（`KbBizScopeCategorySchema`，默认 `general`）；`PATCH` 归档（`status: 'ARCHIVED'`）时同事务原子剔除 `tenant_agent_bindings.bound_kb_ids`。 |
| `GET /kb/:kbId/references` | `kb.manage` | 新增 | 只读预检：返回 `{ affectedAgents: Array<{ agentCode, agentName }> }`。 |
| `DELETE /kb/:kbId` & `DELETE /kb/platform-catalog/:kbId/mount` | `kb.manage` (`isWriteAction`) | 升级 | 同事务先原子剔除本租户 `tenant_agent_bindings.bound_kb_ids` 中的 `kbId`，再执行删除或卸载。 |
| `PUT /agent/progressive-trust` | `agent.config.manage` (`isWriteAction`) | 复用 | 供 Tab 4 点击「收回自动信任」传 `{ storeId?, agentCode, actionType, upgradedToAuto: false }`，沿用已有 `assertMemoryWriteScope` 防店长越权。 |

**B. 管理端接口（前缀 `/api/v1/admin`）**

| 方法与路径 | 权限门禁 | 变更类型 | 请求/响应与关键约束 |
|---|---|---|---|
| `POST/PATCH /agent/skills` (`/:skillId`) | `admin.agent.manage` | 升级 | 支持 `category`（全 7 类，含 `system_ops`）、`sampleOutputTitle`、`sampleOutputContent`、`starterPrompt`；停用（`enabled: false`）或 `DELETE` 时同事务清理 `agent_preset_versions` 的 `bound_skill_codes` / `featured_skill_codes`。 |
| `GET /agent/skills/:skillId/references` | `admin.agent.read` | 新增 | 返回引用该平台技能的数字员工列表 `{ affectedPresets: Array<{ agentCode, agentName, inFeatured }> }`。 |
| `POST/PATCH /agent/presets` & `POST/PATCH /agent/presets/:agentCode/versions` | `admin.agent.manage` | 升级 | 支持标准 `category`（6 类）、`featuredSkillCodes`、`connectorPolicy`、`kbPolicy`、`profileGuide`；编辑 `orchestrator`（`isProtected \|\| interactionMode === 'orchestrator_hub'`）时服务端强锁 `connectorPolicy.mode = 'ALL'`、`kbPolicy.mode = 'ALL'`、`boundSkillCodes = null`（违反返回 `422 AGENT_ORCHESTRATOR_LOCKED`）。 |
| `GET /connectors/:id/references` & `PATCH/DELETE /connectors/:id` | `admin.agent.read` / `manage` | 升级 | `category` 升级为 7 类标准连接器分类；提供引用预检；停用/软删时同事务剔除 `agent_preset_versions.connector_policy.allowedConnectorIds` 与 `agent_skills.required_connectors`。 |
| `POST/PATCH /kb/platform` (`/:kbId`) & `GET /kb/platform/:kbId/references` & `DELETE /kb/platform/:kbId` | `admin.kb.read` / `manage` | 升级 | 新增 `industry: TenantIndustry \| null` 与 6+1 标准 `bizScope`；提供引用预检（受影响预设 + 跨租户绑定计数）；归档/删除时同事务清理 `agent_preset_versions.kb_policy.recommendedPlatformKbIds` 与 `tenant_agent_bindings.bound_kb_ids`。 |

---

### 2.3 分模块详细设计

#### 2.3.1 公共契约层（`packages/shared`）
- 新增 `packages/shared/src/agent-capability-catalog.ts`：定义 4 组标准分类字典 + 中文标签映射 + `AgentConnectorPolicySchema` / `AgentKbPolicySchema` / `AgentProfileGuideSchema` + `TENANT_AGENT_PINNED_SKILL_MAX = 2`（只认最新标准枚举，不保留旧分类映射或归一化函数；见 [CODE_DESIGN §1](./CODE_DESIGN.md#1-四元标准分类字典与契约packagesshared)）。
- 扩展 `packages/shared/src/agent-team.ts` 与 `agent-preset.ts`：彻底移除 `allowExternalConnectors` 字段；新增 `AgentDossierDto`、`FeaturedSkillCardDto`、`DossierKbItemDto`、`DossierConnectorItemDto`、`DossierCollabStepDto`、`DossierHitlBoundaryDto`、`AgentReferenceCheckDto`，以及 `HITL_LEVEL_HUMAN_LABELS` 人话翻译映射表。
- 扩展 `packages/shared/src/id.ts`：`IdFactory.tenantAgentBinding()` 生成 `abind_*` Branded ID。
- 扩展 `packages/shared/src/errors.ts`：新增错误码 `AGENT_ORCHESTRATOR_LOCKED`、`AGENT_PINNED_SKILL_LIMIT_EXCEEDED`、`SKILL_CATEGORY_FORBIDDEN`。

#### 2.3.2 数据层与幂等 Seed（`packages/db`）
- **Migration 0036**：建表 `tenant_agent_bindings`、扩展 3 张既有表、直接删除 `agent_preset_versions.allow_external_connectors`、建 GIN 索引与局部索引、写全量中文 `COMMENT`、配置 `FORCE RLS` 与 `GRANT TO lingshu_app`，并一次性清洗旧分类与非标准 `biz_scope`。
- **仓储层**：
  - 新增 `packages/db/src/repositories/tenant-agent-binding.repo.ts`（[CODE_DESIGN §2](./CODE_DESIGN.md#2-数据库-schema-与租户绑定仓储packagesdb)）：所有防脏剔除方法统一采用**单条原子 SQL 更新 JSONB 数组**（基于 `jsonb_array_elements_text` 过滤目标元素），1 次 DB 往返完成批量清理并消除并发读-改-写丢更新窗口。
  - 升级 `agent-preset.repo.ts`：彻底删除 `allowExternalConnectors` 读写，全面切换为 `featuredSkillCodes`、`connectorPolicy`、`kbPolicy`、`profileGuide`；新增平台级单条原子 SQL 清理方法 `removeSkillCodeFromVersionsPlatform` / `removeConnectorFromVersionsPlatform` / `removePlatformKbFromVersionsPlatform`。
  - 升级 `agent-skill.repo.ts`：读写 `category`、`sampleOutputTitle`、`sampleOutputContent`、`starterPrompt`，新增单条原子 SQL 清理方法 `removeConnectorFromSkillsPlatform`。
  - 升级 `kb.repository.ts`：`knowledge_bases` 读写 `industry` 字段；`listPlatformKbsForTenant` 支持按 `industry` 与已挂载集合正交过滤。
- **幂等 Seed 升级（`NFR-04`）**：
  - 新增 `packages/db/src/seeds/agent-skills.seed.ts`：初始化约 30 条轻量真实官方技能（`scope = 'PLATFORM'`，每条含真实中文 SOP、`sampleOutputTitle`/`sampleOutputContent`、`starterPrompt`，`requiredConnectors = []` **绝不伪造外部连接器**），按 `skillCode` 幂等 `upsert` / 插入基准数据。
  - 升级 `packages/db/src/seeds/agent-presets.seed.ts`：11 位官方员工按 PRD §8.2 差异化配置 `category`、`allowedTools`、`featuredSkillCodes`、`boundSkillCodes`、`connectorPolicy`（仅绑定能力分类，无假连接器）、`kbPolicy`、`delegateTargetCodes`/`handoffTargetCodes` 与 `profileGuide`。去掉基于 `changeNote` 字符串的脆弱旧版探测，直接按 `agentCode` 干净幂等初始化或重置官方 v1 基准数据（已有 v2+ 人工发布版本时保持不动）。

#### 2.3.3 运行时安全与委派闭环（`packages/agent-runtime` / `capability-hub` / `agent-worker`）
完整代码骨架见 [CODE_DESIGN §3](./CODE_DESIGN.md#3-三项-p0-运行时修复与-kb-精准分流packagesagent-runtime--capability-hub--agent-worker)，核心变更点：
1. **P0-1 连接器权限上界三方交集（`FR-15`）**：
   - `packages/agent-runtime/src/core/engine.ts`（第 158 行）：删除 `preset.allowExternalConnectors !== false`，改为 `const allowExternal = preset.connectorPolicy.mode !== 'NONE'` 控制 `connector_load` 静态工具注入。
   - `CapabilityProviderPort`（`runtime-bridge.service.ts`）的 `buildCatalogSummary`、`resolveConnectorTools`、`resolveToolsForSkill` 均增加 `connectorPolicy: AgentConnectorPolicy` 参数，内部用 `isConnectorAllowedByPolicy` 过滤，将策略拦截的连接器分离为 `blockedByPolicyConnectors`。
   - `engine-prepare.ts` 将解析后的 `connectorPolicy` 写入 `pluginCtx.state.set('agentConnectorPolicy', connectorPolicy)`，在 Layer 2 目录注入与 `selectedConnectorIds` 首轮预挂载均过该策略。
   - `step-loop-tools.ts` 的 `maybeMountToolsFromMetaOutput` 在 `connector_load` 与 `skill_load`（联动 `requiredConnectors`）路径下强制校验 `connectorPolicy`；被拦截时返回结构化 `degradedMessage`，引导降级产草稿。
2. **P0-2 技能白名单与 `system_ops` 隔离（`FR-16` / `BR-10`）**：
   - `engine-prepare.ts` 彻底移除 `mergedBoundSkills` 错误合并逻辑：`boundSkillCodes = null` 时保持 `null` 不收窄，仅将 `selectedSkillCodes`（经白名单校验后）首轮直载进 `systemPromptExtras`。
   - `db-skill-catalog.ts` 的 `filterSkillsForAgent` 与 `loadSkillContent` 强制执行两道门禁：① 非总管家一律过滤 `category === 'system_ops'`；② `boundSkillCodes` 为数组时仅放行 `boundSkillCodes ∪ tenantAssignedSkillCodes`。
   - `engine-prepare.ts` 检测 `pluginCtx.availableTools.some((t) => t.name === 'skill_load')`（因 `skill_load` 为静态工具，初始 `runToolSession` 为空），命中后向 `pluginCtx.runToolSession.set('skill_load', createScopedSkillLoadTool(...))` 覆写，使模型任何后续 `skill_load` 调用均受白名单与 `system_ops` 约束。
3. **P0-3 总管家委派透传、工具保留与分岗 `kb_search`（`FR-17`）**：
   - `collaboration-call.ts` 将 `input.selectedSkillCodes`、`input.selectedConnectorIds` 透传给 `delegation.dispatchBatch`。
   - `pg-delegation-handoff.adapter.ts` 彻底删除 `narrowedAllowedTools` 与不再使用的 `intersectTools` 死函数，并在 `executionOptions` 中显式写入 `selectedSkillCodes` 与 `selectedConnectorIds`（`turn-poller.ts:418-419` 已现成读取）。
   - `apps/agent-worker/src/turn-poller.ts`（第 400 行）删除 `allowedTools: opts.narrowedAllowedTools` 透传；`packages/agent-runtime/src/core/engine.ts`（第 203–205、216 行）及 `types.ts` 彻底删除 `collab.allowedTools` 剪枝分支，子员工直接以自身版本 `allowedTools` 过套餐、RBAC、自身策略与 HITL 防线。
   - `engine.ts` / `engine-prepare.ts` 显式补齐 `kbSearchPort` 与 `tenantAgentBindingPort` 依赖传递：`engine-prepare.ts` 解析 `EffectiveKbSearchScope`（`orchestrator` → `ALL`；否则优先 `boundKbIds`，为空则继承 `kbPolicy`）。当 `scope.mode === 'NONE'` 时直接从 `pluginCtx.availableTools` 过滤移除 `kb_search` 并清理 `runToolSession`；当 `scope.mode === 'EXPLICIT_IDS' || 'SCOPED'` 时检测 `pluginCtx.availableTools.some((t) => t.name === 'kb_search')` 后向 `pluginCtx.runToolSession` 覆写作用域包装实例。
   - `packages/kb/src/services/kb-search.service.ts` 扩展 `search` 入参支持 `recommendedPlatformKbIds?: readonly string[]`：租户自有库继续按 `bizScopes` 过滤；已挂载平台库先仅按 `kbIds: targetMountedIds` 查出，再在内存中以 `bizScopes.includes(kb.bizScope) || recommendedPlatformKbIds.includes(kb.id)` 取并集，避免 SQL 层 `bizScopes AND kbIds` 误取交集导致漏检。

#### 2.3.4 后端服务层（`apps/api` & `packages/kb` & `packages/capability-hub`）
- **新增 `apps/api/src/modules/agent/agent-dossier.service.ts`**：
  - `listTeamDirectoryForMerchant(ctx)` 与 `getAgentDossierForMerchant(ctx, agentCode)` 均采用 `Promise.all` 批量查询（1 次平台 presets/versions、1 次 effectiveSkills、1 次 `tenant_agent_bindings`、1 次 KBs/connectors/memories），严格满足 `NFR-01`（≤ 4 次 DB 往返，零 N+1）。
  - 精选招式排序复用 `resolveFeaturedSkillsForDossier`（[CODE_DESIGN §4](./CODE_DESIGN.md#4-商家端-4-tab-职业档案聚合投影规则appsapi)），卡片取 3 席，档案 Tab 1 取 4 席。
  - Tab 2 所需连接器自动聚合 `ALLOWLIST ∪ 已掌握技能的 requiredConnectors`（去重）；`ALLOWLIST` 仅配能力分类且当前无真实连接器时，按能力分类中文名展示真实就绪提示，**绝不伪造假连接器**。
  - Tab 4 渐进授权列表从 `tenant_agent_memories`（`category = 'PROGRESSIVE_TRUST'`）读取，按 `store_manager` 角色与 `storeId` 计算每条 `canRevoke: boolean`；同时把 `hitlActionOverrides` 翻译为中文人话红线列表。
- **扩展 `agent-skill.service.ts` / `kb-management.service.ts` / `connector.service.ts` / `agent-preset.service.ts`**：
  - 接入防脏引用预检方法与同事务原子清理调用；
  - 接入总管家硬锁定（`assertOrchestratorNotNarrowed`）与官方库行业过滤（`listPlatformCatalog`）。

#### 2.3.5 UI 组件库与双端页面（`packages/ui` / `web-merchant` / `web-admin`）
- **`@lingshu/ui` 沉淀（登记 `apps/web-admin/src/gallery/registry.ts` 满足门禁 U5）**：
  1. `mecha-canvas.ts` & `agent-mecha-avatar.tsx`：新增 `lift` 参数与自然眨眼/唤醒/悬停抬头状态机（[CODE_DESIGN §5](./CODE_DESIGN.md#5-机甲自然眨眼唤醒悬停微动效与-4-tab-固定视口档案组件packagesui)），零调试按钮。
  2. `agent-collab-stage.tsx`：增加 `secondaryActionLabel` / `onSecondaryAction` 支撑总管家 Hero「查看档案」次按钮。
  3. `agent-team-card.tsx`：卡片中部改为 Top 3 精选招式 `Tag`；支持整卡点击打开档案与 `pointerenter`/`focusin` 联动机甲 `lifted` 态。
  4. `agent-dossier-modal.tsx`（新增）：基于 `@lingshu/ui` `Modal size="lg" viewport="stable" scroll="pane"` + `UnderlineTabs` 实现 4 Tab 固定视口（`min(646px, 94dvh)`）职业档案弹窗，含键盘方向键导航、打开唤醒眨眼、动态 Footer 主按钮。
- **商家端（`apps/web-merchant`）**：
  1. `AgentsPresetsTab.tsx`：接入职责分类筛选（`全部` + 5 专项类）、搜索框（`搜索员工或招式`）、员工计数、空态与「清除筛选」、新版卡片与 `AgentDossierModal`；Tab 2 原位调整 `boundKbIds`（总管家隐藏）与连接器「去连接」（OAuth 复用 `startOAuthPopupSession`，凭证型跳转/打开 `ConnectorDetailModal`）；Tab 4 收回渐进授权复用 `AlertDialog` + `PUT /agent/progressive-trust`。
  2. `WorkbenchPage.tsx` & `useWorkbenchController.ts`：扩展 `location.state` 读取 `{ prefillPrompt?: string; prefillSkillCodes?: readonly string[] }`，一次性注入新会话草稿与技能胶囊后立即 `replace: true, state: null`。
  3. `TenantSkillModal.tsx`：业务分类改为纯中文下拉（6 类，无 `system_ops`），新增「归属数字员工」多选（排除总管家）与「设为常用招式」置顶开关（实时显示 `已占 X/2 席`）。
  4. `SkillsLibraryTab.tsx` & `KnowledgePage`：禁用/删除技能、删除/归档/卸载知识库前先调 `references` 预检，有引用时在 `AlertDialog` 列出受影响员工名称与回退说明。
  5. `KbFormModal.tsx`：业务分类严格使用 6+1 标准中文下拉（默认「通用资料」），无自由文本历史兼容分支。
  6. `CustomConnectorWizardModal.tsx`：自定义连接器能力分类同步切换为 7 类标准纯中文单选下拉（默认「通用办公与效率」）。
- **管理端（`apps/web-admin`）**：
  1. `PlatformSkillModal.tsx`：业务分类改为 7 类纯中文下拉（含「系统操作」），新增交付示例标题、交付示例正文、一键试用指令与实时预览卡。
  2. `ConnectorFormModal.tsx`：能力分类改为 7 类纯中文单选下拉（默认「通用办公与效率」）。
  3. `AgentProfileModal.tsx`、`VersionOrchestrationTab.tsx`、`AdminAgentDetailPage.tsx`、`useDraftAutoSave.ts`、`AgentVersionCompareTab.tsx`、`PublishAndCanaryModals.tsx`、`AgentTestRunTab.tsx`：彻底移除 `allowExternalConnectors` 控件与快照字段；统一使用职责分类下拉（6 类）、精选招式多选/排序（Top 3~4）、`connectorPolicy` 三态分段选框 + 分类/实体多选、`kbPolicy` 三态分段选框 + 推荐分类/官方库多选、`profileGuide` 三项摘要，并在版本对比、发布确认、自动保存与试跑快照中统一展示 `connectorPolicy` 与 `kbPolicy` 中文摘要；总管家锁定三项全局策略并提示原因。
  4. `AdminPlatformKbFormModal.tsx`：拆分为「所属行业（全行业通用 + 8 大行业）」与「业务分类（6+1 标准分类）」双下拉。
  5. 管理端技能/连接器/官方库停用与删除均接入 `references` 预检高风险 `AlertDialog`。

### 2.4 供评审的代码设计（for review check）

由于本次变更跨 8 个子系统且包含 3 项 P0 安全/委派逻辑与多表事务清理，完整代码骨架与审查重点已独立沉淀至同目录附录 **[CODE_DESIGN.md](./CODE_DESIGN.md)**：

| 评审模块 | 对应文件 | 核心审查问题 | 附录位置 |
|---|---|---|---|
| 四元标准分类字典与契约 | `packages/shared/src/agent-capability-catalog.ts` | `MerchantSkillCategorySchema` 是否彻底排除 `system_ops`；是否彻底清除旧分类枚举与 `allowExternalConnectors` | [CODE_DESIGN §1](./CODE_DESIGN.md#1-四元标准分类字典与契约packagesshared) |
| 租户员工绑定表与防脏仓储 | `packages/db/src/schema/agent.ts`、`tenant-agent-binding.repo.ts` | 是否严格使用 `createTenantScope(tx, tenantId)` 与 `*Platform(tx: PlatformTx)`；防脏清理是否为单条原子 SQL 批量更新 | [CODE_DESIGN §2](./CODE_DESIGN.md#2-数据库-schema-与租户绑定仓储packagesdb) |
| P0-1/2/3 运行时修复与 KB 分流 | `runtime-bridge.service.ts`、`step-loop-tools.ts`、`db-skill-catalog.ts`、`engine.ts`、`engine-prepare.ts`、`pg-delegation-handoff.adapter.ts`、`turn-poller.ts`、`kb-search.service.ts` | `skill_load`/`kb_search` 是否基于 `availableTools` 正确重绑定并在 `NONE` 模式移除；`narrowedAllowedTools` 与 `intersectTools` 是否彻底删除；`SCOPED` 检索是否为并集 | [CODE_DESIGN §3](./CODE_DESIGN.md#3-三项-p0-运行时修复与-kb-精准分流packagesagent-runtime--capability-hub--agent-worker) |
| 职业档案精选招式排序投影 | `apps/api/src/modules/agent/agent-dossier.service.ts` | 置顶 2 席 + 官方精选 + 兜底是否防打架；总管家是否绝不平铺全平台技能 | [CODE_DESIGN §4](./CODE_DESIGN.md#4-商家端-4-tab-职业档案聚合投影规则appsapi) |
| 机甲微动效与 4 Tab 档案组件 | `packages/ui/src/ai/mecha-canvas.ts`、`agent-mecha-avatar.tsx`、`agent-dossier-modal.tsx` | 动效是否响应 `prefers-reduced-motion` / 页面隐藏 / 滚出视口；是否零硬编码色值与零原生控件 | [CODE_DESIGN §5](./CODE_DESIGN.md#5-机甲自然眨眼唤醒悬停微动效与-4-tab-固定视口档案组件packagesui) |

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R-01：并发修改私有技能置顶突破 2 席上限**（两个请求同时置顶不同技能到同一员工） | Tab 1 精选招式超过 2 席私有置顶 | 在 `withTenantTransaction` 中对目标 `tenant_agent_bindings` 行使用 `SELECT ... FOR UPDATE`（或先 `INSERT ... ON CONFLICT DO NOTHING` 再行锁校验长度 ≤ 2）后更新 | 真机 PG 并发写入集成测试 |
| **R-02：总管家委派去除 `intersectTools` 后，子员工误获超出套餐或用户 RBAC 的工具** | 权限边界松动 | 子员工运行前依然过 4 重防线：① 套餐权益准入检查；② 工具级 `requiredPermission`（用户 RBAC）；③ 子员工自身 `connectorPolicy` 与 `boundSkillCodes`；④ HITL 审批闸门 | `AC-06` 真机集成测试（含低权限角色与受限套餐负例） |
| **R-03：移除旧列与旧枚举导致旧测试夹具或未同步端报错** | 删除 `allow_external_connectors` 及旧分类枚举后，未同步的测试夹具或旧版前端将直接失效 | 本次遵循零兼容零技术债原则，T1~T7 一次性全仓替换 `allowExternalConnectors`（全部 25 处引用）与旧分类测试夹具，T8 通过全仓 `typecheck` + 真机集成测试兜底 | 全仓 `pnpm typecheck` + 真机集成测试 |
| **R-04：预检 `GET .../references` 与确认删除之间出现并发新绑定** | 弹窗展示时无引用，确认瞬间新增了引用 | 后端删除/禁用/卸载接口**无条件**在同事务内执行一次 `remove*References` 原子剔除，不依赖前端是否走过预检，确保数据库绝对零脏引用 | 真机 PG 集成测试（跳过预检直接删除仍零脏引用） |
| **R-05：机甲 canvas 动效在多卡片列表造成不必要的 CPU 占用** | 商家端 `/agents` 页面掉帧或耗电 | 使用 `IntersectionObserver` + `document.visibilitychange` + 弹窗打开时 `paused=true` 暂停背景卡片，仅在 560ms 眨眼窗口或 180ms 悬停过渡期间运行 `rAF`，其余时间零重绘 | 组件单测 + 本地浏览器 Performance 抽检 |

---

## 4. 兼容性考量（零兼容层、直接清理旧债）

> **明确原则**：本方案不保留任何历史兼容层、双写同步、旧列回退或旧枚举映射。存量数据在 Migration 0036 中一次性清洗/重置，全仓代码只认最新四元标准模型。

| 变更点 | 变更性质（Breaking Change） | 迁移与数据处置 | 配套发版顺序 |
|---|---|---|---|
| **删除 `agent_preset_versions.allow_external_connectors` 旧列** | Breaking Change（直接删除列与全仓 25 处代码引用） | Migration 0036 先按旧列 `false` 回填 `connector_policy.mode = 'NONE'`，随即 `DROP COLUMN IF EXISTS allow_external_connectors` | 需配套发版：执行 Migration 0036 → 执行幂等 Seed → 同步部署 `api` / `agent-worker` → 部署 `web-merchant` / `web-admin` |
| **旧分类枚举与自由文本 `biz_scope` 清理** | Breaking Change（移除旧枚举与自由文本校验） | Migration 0036 一次性清洗 `agent_presets.category`、`connectors.category` 与 `knowledge_bases.biz_scope`（非 6+1 统一置 `'general'`） | 随 Migration 0036 一次性生效，应用层零兼容分支 |
| **租户修改自身行业后的已挂载官方库（BR-09 业务规则）** | 非技术债，属显式业务需求 | `listPlatformCatalog` 合并 `mountedPlatformKbIds`，已挂载历史库保持可读且可卸载，未挂载旧行业库立即隐藏 | 随 `api` 生效 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：四元标准分类字典与共享 DTO 契约** | `packages/shared` / D-01, D-02 | 新增：`agent-capability-catalog.ts`<br>修改：`index.ts`、`agent-preset.ts`（删除 `allowExternalConnectors`）、`agent-team.ts`、`agent.ts`、`kb.ts`、`capability.ts`、`id.ts`、`errors.ts` | 无 | 4 组标准字典、策略 Schema、档案 DTO 与错误码通过 `typecheck` 与单测；全仓零旧分类映射 |
| **T2：Migration 0036、Schema、绑定仓储与幂等 Seed** | `packages/db` / D-01, D-02 | 新增：`migrations/0036_digital_employee_capability_closure.sql`、`repositories/tenant-agent-binding.repo.ts`、`seeds/agent-skills.seed.ts`<br>修改：`schema/agent.ts`（删除 `allowExternalConnectors`）、`schema/kb.ts`、`repositories/agent-preset.repo.ts`、`agent-skill.repo.ts`、`kb.repository.ts`、`seeds/agent-presets.seed.ts`、`index.ts` | T1 | 真机 PG 迁移（含删旧列与数据清洗）+ 幂等 Seed 跑通两次验证；防脏清理单条原子 SQL 验证；`pnpm check:constraints`（T1/T2）全绿（`AC-05`, `NFR-02`, `NFR-04`） |
| **T3：3 项 P0 运行时安全/委派修复与分岗 KB 检索** | `packages/agent-runtime`, `packages/capability-hub`, `packages/kb`, `apps/agent-worker` / D-03 | 修改：`runtime-bridge.service.ts`、`step-loop-tools.ts`、`db-skill-catalog.ts`、`engine.ts`、`engine-prepare.ts`、`types.ts`、`collaboration-call.ts`、`builtin-tools.ts`、`pg-delegation-handoff.adapter.ts`、`turn-poller.ts`、`kb-search.service.ts`、`worker-app.ts` | T2 | `AC-06` 与 `AC-08`（`system_ops` 隔离、`skill_load`/`kb_search` 重绑定、`SCOPED` 并集、删除 `narrowedAllowedTools`/`intersectTools`）真机 PG + Redis 集成测试全绿 |
| **T4：后端档案聚合、绑定写接口、行业库过滤与防脏清理** | `apps/api`, `packages/kb`, `packages/capability-hub` / D-04 | 新增：`apps/api/src/modules/agent/agent-dossier.service.ts`<br>修改：`merchant-agent-governance.routes.ts`、`admin-agent.routes.ts`、`agent-preset.service.ts`、`agent-preset-helpers.ts`、`admin-agent-test.service.ts`、`agent-skill.service.ts`、`merchant-kb.routes.ts`、`admin-kb.routes.ts`、`kb-management.service.ts`、`merchant-capability.routes.ts`、`admin-capability.routes.ts`、`connector.service.ts` | T2, T3 | 真机 PG + Redis 集成测试覆盖 `AC-03`、`AC-04`、`AC-05`、`AC-08` 与 `NFR-01`（≤ 4 次 DB 往返、零脏引用） |
| **T5：`@lingshu/ui` 机甲微动效与 4 Tab 职业档案弹窗** | `packages/ui`, `apps/web-admin/src/gallery` / D-05 | 新增：`packages/ui/src/ai/agent-dossier-modal.tsx`（含单测）<br>修改：`mecha-canvas.ts`、`agent-mecha-avatar.tsx`、`agent-avatar.tsx`、`agent-collab-stage.tsx`、`agent-team-card.tsx`、`index.tsx`、`apps/web-admin/src/gallery/registry.ts` | T1 | 画廊 `/ui-preview` 登记齐备（门禁 U5），含状态矩阵、键盘导航与 `prefers-reduced-motion` 单测 |
| **T6：商家端 `/agents`、4 Tab 档案、技能/知识库与工作台预填** | `apps/web-merchant` | 修改：`AgentsPresetsTab.tsx`、`AgentsWorkspacePage.tsx`、`team-card-rules.ts`、`TenantSkillModal.tsx`、`SkillsLibraryTab.tsx`、`CustomConnectorWizardModal.tsx`、`KbFormModal.tsx`、`WorkbenchPage.tsx`、`useWorkbenchController.ts` 及 API 客户端 | T4, T5 | 完整跑通 `AC-01`、`AC-02`、`AC-03`、`AC-04`、`AC-08`（含三态套餐、老板/店长/专员权限与防脏确认弹窗） |
| **T7：管理端四元能力配置面与防脏清理** | `apps/web-admin` | 修改：`AdminDigitalEmployeesPage.tsx`、`AgentProfileModal.tsx`、`VersionOrchestrationTab.tsx`、`detail/AdminAgentDetailPage.tsx`、`detail/useDraftAutoSave.ts`、`detail/AgentVersionCompareTab.tsx`、`detail/PublishAndCanaryModals.tsx`、`detail/AgentTestRunTab.tsx`、`PlatformSkillModal.tsx`、`ConnectorFormModal.tsx`、`AdminPlatformKbFormModal.tsx` 及 API 客户端 | T4, T5 | 完整跑通 `AC-05`、`AC-08`（先能力后员工热装配、总管家策略锁定、官方库双下拉、版本对比/发布/试跑全面切换 `connectorPolicy`/`kbPolicy` 与防脏弹窗） |
| **T8：全量门禁、真机回归与 `web-design-guidelines` 离线逐行审计** | 全仓 | 无新增业务文件（按审计清单修复发现项） | T6, T7 | `pnpm check:constraints`（T1/T2 + U1–U5/U7/U8）0 违例；`git grep allowExternalConnectors` 为 0 命中；真机 PG+Redis 回归测试零残留；离线读取 `.agents/skills/web-design-guidelines/references/command.md` 输出 `file:line` 审计报告且 P0/P1 清零（`AC-07`） |
