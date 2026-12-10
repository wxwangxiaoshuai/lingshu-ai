# PRD：分级 HITL 挂起恢复、可配置数字员工/技能/偏好记忆与回放观测（W2-5b）

> 状态：draft | 负责人：wangxing | Profile：standard | 模板：`mai-specs/_templates/PRD.tmpl.md` | 有效需求来源：`BRIEF.md`、`context/_INDEX.md`、972 基线代码与契约、2026-12-09 需求对齐共识

[返回需求简报](../BRIEF.md)

---

## 1. 背景与目标（Why）

- **背景/痛点**：
  972（W2-5a）已完成灵枢自研独立多租户无状态 Agent Runtime 执行内核（`@lingshu/agent-runtime` + `apps/agent-worker`，兼容 DSH Session Format v4）、PG+COS 会话持久化与 `apps/api` 跨实例 SSE 断线续流网关。但要支撑企业级 SaaS 商用与 Wave 3 双端工作台，仍存在 6 项核心能力缺口：
  1. **审批无法跨无状态实例挂起与行内改稿**：972 仅在 `ToolPlane` 与 `Extension Ports` 预留了 `HitlGatePort` 挂点，尚未实现跨无状态实例的持久化挂起恢复，且无法支持商家最核心的“改两个字直接发布”（行内改稿 + 合规复检 + diff 审计）；
  2. **数字员工与套餐权益硬编码**：现有 11 位官方员工散落在代码常量（`AI_AGENT_CATALOG`、`PLAN_CATALOG`、`TEMP_HIREABLE_AGENT_CODES`）中，运营团队无法在不发版的情况下新建行业数字员工、配置灰度切流、按版本回滚或动态调整套餐包含关系；
  3. **缺少方法论（Skill）与偏好记忆（Memory）分层进化能力**：企业知识库（976 `@lingshu/kb`）承接事实性资料检索，但尚无面向指令/方法论的平台-行业-租户三层按需加载机制，也无沉淀品牌语调、禁区习惯与渐进授权信任计数的可溯源 L3 偏好记忆；
  4. **缺少排障回放、4 维观测聚合与应急熔断能力**：972 已将事件归档至 COS `JSONL.zstd` 并将 4 维指标落库 `agent_runs`，但尚未向上暴露时间轴回放、Dry-Run 沙箱 Fork 复现、聚合指标查询 API 及管理端紧急 Kill Switch。
- **目标**：
  在 972 运行时基座之上，补齐 AI-Native 平台的治理与进化闭环：交付跨实例无状态分级 HITL 挂起/行内改稿/代批/渐进授权与 LITE 按次临时雇佣流；交付 100% 数据驱动的数字员工版本化配置（与 985/982 商业化套餐动态双向联动）与三层 Skill Plane 按需披露；交付可溯源、可编辑、按预算注入的 L3 租户偏好记忆；向上提供 COS 时间轴回放与 Dry-Run Fork 沙箱端口、4 维观测聚合查询 API 与管理端紧急 Kill Switch，全面支撑 W2-6 跨 Agent 线索交接与 Wave 3 双端工作台。
- **成功指标**：
  - **HITL 治理与体验**：L2/L3 工具拦截后 100% 优雅挂起（`HITL_SUSPENDED`）并立即释放会话写锁与租户并发槽；跨任意 `agent-worker` 实例幂等恢复成功率 100%；`APPROVED_WITH_EDITS` 100% 经过原工具 Zod 参数校验 + 980 DFA 二次合规复检并落库 `before/after` diff。
  - **数据驱动与平滑演进**：11 位官方员工幂等 Seed 入库后与管理端新建员工完全平等；老会话 100% 锁定创建时的 `presetVersion` 代际不受新发布影响；套餐勾选变更对在役租户实时生效（单租户企业定制覆写优先）。
  - **多租户与安全隔离**：新增业务表（`hitl_approvals`、`agent_skills`、`tenant_agent_memories`）100% 强制 `tenant_id NOT NULL`（平台/行业共享 Skill 统一归属 `PLATFORM_TENANT_ID`）+ PG `FORCE RLS` + 零物理外键；Fork 沙箱 100% 强制 Dry-Run 禁写外部工具且计费隔离至 `PLATFORM_TENANT_ID`。
  - **应急与可观测**：管理端 Kill Switch 单 Run 强停在 2 秒内中止执行并落库 `turnEndReason=ADMIN_KILLED`；4 维观测聚合 API 在 30 天时间窗内可准确输出中断时机分布、HITL 改稿率、无效消耗占比、工具成功率与 Cache 命中率。

---

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家主理人 / 店长 | AI 拟执行对外发布、外呼、发券等 L2/L3 动作时 | 作为商家主理人或店长，我希望审批卡能挂起等待我确认，且支持我直接在卡内微调文案/参数（自动做合规复检）一键放行，或带修改意见打回让 AI 自动重写，期间也不阻塞我在同会话里继续向 AI 提问。 | FR-01, FR-02, FR-03 |
| US-02 | 门店执行专员 / 店长 / 老板 | 专员触发需要发布权限的 L2 动作，或高频重复审批同一类安全动作 | 作为一线专员，我希望提交高风险动作后能由有权限的店长或老板跨角色代批并续跑；作为店长/老板，我希望某员工同一类 L2 动作连续 5 次原样过审后系统提醒我可一键升级为 L1 自动执行（且随时可撤回），减少重复点确认。 | FR-02, FR-04 |
| US-03 | LITE 套餐商家用户 | 在会话中需要调用套餐外高阶数字员工（如 `radar`、`legal`） | 作为 LITE 套餐商家，我希望调用高阶员工时先收到清晰的按次临时雇佣确认卡，确认扣费后本会话内可持续协同该员工完成任务且不重复扣雇佣费。 | FR-05 |
| US-04 | 平台运营管理员 | 上线新行业数字员工、调整官方员工 Prompt/工具、灰度验证新版本或联动套餐权益 | 作为平台运营，我希望无需发版即可在管理端新建/编辑/灰度/回滚数字员工并勾选其所属套餐（对在役老租户实时生效），同时维护平台与行业方法论 Skill（关键平台规则可锁定防覆写），且升级模板不破坏正在进行的老会话。 | FR-06, FR-07, FR-08 |
| US-05 | 商家主理人 / 店长 | 希望 AI 记住门店品牌语调、禁区习惯或专属业务方法论 | 作为商家主理人或店长，我希望管理本店/本品牌的私有 Skill 与偏好记忆，或在审批改稿时勾选“记住此偏好”，让 AI 在后续对话中按预算自动遵循，且每条记忆都可溯源、编辑、禁用或删除。 | FR-08, FR-09 |
| US-06 | 平台运维与产研团队 | 排查线上客诉/异常对话、监控 4 维运行健康度或遇到异常循环/风控事件 | 作为平台运维/产研，我希望按时间轴回放任意会话的 COS 归档事件并在任意步骤发起 Dry-Run Fork 沙箱安全复现（不触发外部写入、不扣商家积分），实时查看 4 维观测聚合指标，并在紧急情况下一键强停单个活跃 Run 或熔断指定租户/数字员工。 | FR-10, FR-11, FR-12 |

---

## 3. 总体业务流程

### BF-01：跨实例无状态 HITL 挂起、行内改稿复检与幂等恢复

**参与者与起止**：商家用户（发起人或有权限代批上级）→ `apps/api` → PG（`hitl_approvals` / `agent_runs`）→ 980 合规 DFA → Redis（写锁/Stream）→ 任意无状态 `apps/agent-worker` 实例。起于工具前置拦截命中 L2/L3，止于审批裁决落库并按决策自动恢复执行或终止。

```mermaid
flowchart TD
    A[Worker tools/pre-execute 命中 L2/L3 动作] --> B{检查门店/租户渐进授权已降级 L1 且发起人有权限?}
    B -->|是且动作非 L3| Z1[直接放行 L1 执行]
    B -->|否 可代批动作跳过前置403| C[先完成L1并发工具, 作废同会话同 actionType 旧 PENDING 单]
    C --> D[落库 hitl_approvals PENDING 24h TTL]
    D --> E[下发 A2UI hitl_approval 卡并推送 done HITL_SUSPENDED]
    E --> F[释放会话写锁与租户并发槽, 挂起期间允许同会话继续对话]
    F --> G{审批裁决或超时}
    G -->|超时 24h 惰性/定时扫表| H0[置为 EXPIRED 终态]
    G -->|审批人校验权限与门店范围| H1{裁决类型}
    H1 -->|REJECTED 无原因| H2[置为 REJECTED, 静默结束不恢复]
    H1 -->|REJECTED 附原因| H3[置为 REJECTED, 派发新 Resume Run 注入拒绝原因自动重试]
    H1 -->|APPROVED| H4[累加连续原样过审计数, 达5次在回执附带升级建议信号, 派发 Resume Run 执行原工具]
    H1 -->|APPROVED_WITH_EDITS| H5[原工具参数 Zod 校验 + 980 DFA 二次合规复检]
    H5 -->|校验失败或命中 BLOCK| H6[保持 PENDING 返回 422 含命中词与改写建议, 允许原地修改重提]
    H5 -->|复检通过| H7[计算并落库 before/after diff, 计数不累加, 派发 Resume Run 执行改稿后工具; 若勾选记住偏好则写回 L3 记忆]
```

**流程说明**：
1. Worker 在 `tools/pre-execute` 钩子中结合工具风险等级与当前门店/租户渐进授权配置判定是否需人工介入：若已获有效 L1 降级（仅限 L2 动作，L3 永久禁止降级）则需校验发起人权限后直接放行；若工具属于可代批 L2/L3 HITL 动作且发起人（如 `store_operator`）无该工具 `requiredPermission`，**不在 `pre-execute` 直接 403 拦截**，而是放行进入 HITL 挂起等待上级代批（FR-01、FR-04、BR-02、BR-04）；
2. 单步若存在 LLM 并发多工具调用（Parallel Tool Calls），先执行所有非拦截 L1 工具并持久化结果，遇首个 L2/L3 拦截即触发挂起（其余未执行工具待恢复后由模型基于新上下文决定）；需拦截时采用**方案 A+**并发策略：先将同会话同 `actionType` 尚未裁决的旧 `PENDING` 审批单自动置为 `CANCELLED`，再落库新审批单（保存 `toolName`、`originalArgs`、工具调用上下文指针与默认 24h 过期时间），下发 `hitl_approval` A2UI 卡并优雅结束当前 Turn（`turnEndReason=HITL_SUSPENDED`，挂起前推理消耗计为有效消耗），立即释放会话写锁与租户并发槽（FR-01、BR-01）；
3. 挂起期间允许同会话继续发起普通对话，避免僵死；若同一会话再次触发同 `actionType` 的高危工具，旧审批卡自动作废以防重复提交（BR-01）；
4. 审批人提交裁决时支持同租户/同门店有权限上级（老板/店长）跨角色代批，全程受 `idempotencyKey` 与乐观状态机保护；代批通过后由审批人（`decidedBy`）的权限背书执行工具，并同时留存发起人与审批人双审计记录（FR-02、BR-02）；
5. `APPROVED_WITH_EDITS` 必须通过原工具参数 Zod Schema 校验与 980 DFA 二次合规复检（按工具元数据声明的 `complianceChannel` 校验，缺省 `GENERAL`）：命中 `BLOCK` 时**保持审批单 `PENDING`** 并返回 `422` 含命中词及改写建议以便用户原地修改后重新提交；通过后落库结构化 `before/after` diff（FR-03、BR-03）；
6. 恢复执行（Resume）以独立新 `agent_runs` 派发至任意无状态 `agent-worker` 实例，按挂起检查点执行被批准工具（或注入拒绝原因）后并入当前会话时间轴续跑；若批准瞬间该会话正被普通对话占用写锁，则复用 972 `QUEUE_COALESCE` 队列等待写锁释放，避免无谓 409 冲突（FR-02）。

---

### BF-02：LITE 套餐跨档临时雇佣（`agent.temp_hire`）确认流

**参与者与起止**：LITE 套餐商家用户 → `apps/api` → 套餐与员工权益判定（`checkAgentAccess`）→ `hitl_approvals` → 985/982 积分扣费 → `apps/agent-worker`。起于会话选择或唤醒套餐外可临时雇佣员工，止于确认扣费并在本会话内持续放行。

```mermaid
flowchart LR
    A[LITE 租户在会话中调用非自带员工] --> B[动态 checkAgentAccess 读取 DB 员工配置与租户权益]
    B -->|INCLUDED| Z1[直接放行]
    B -->|DENIED| Z2[返回 403 提示升级套餐或无权调用]
    B -->|TEMP_HIRE_ALLOWED| C{本会话是否已存在该员工有效临时雇佣授权?}
    C -->|是| Z1
    C -->|否| D[创建 L2 agent.temp_hire 审批单并下发 temp_hire_confirm A2UI 卡]
    D --> E{用户裁决}
    E -->|REJECTED| Z3[结束本次临时雇佣]
    E -->|APPROVED| F[按 agent.temp_hire 幂等一次性扣除门禁费]
    F -->|余额不足| G[保持 PENDING 返回 402 引导充值]
    F -->|扣费成功| H[写入本会话临时雇佣授权记录并 Resume 执行该员工, 本会话后续多轮不再重复扣门禁费]
```

**流程说明**：
- LITE 套餐调用非自带且允许临时雇佣的员工时，走 L2 `agent.temp_hire` 确认流（FR-05、BR-05）；
- 用户批准时按 `agent.temp_hire` 一次性幂等扣除门禁费，余额不足则保持 `PENDING` 并返回 `402` 提示充值（BR-05）；扣费成功后授权粒度为**单会话有效**，本会话内后续多轮继续与该员工对话仅正常消耗 LLM/工具积分，不再重复收取门禁费。

---

### BF-03：数据驱动数字员工版本发布、灰度切流与代际保留

**参与者与起止**：平台运营管理员 → `apps/api`（管理端）→ PG（`agent_presets` / `agent_preset_versions`）→ `apps/agent-worker`（会话创建与执行）。

```mermaid
flowchart LR
    A[管理员新建或编辑数字员工草稿版本] --> B[配置人设/Prompt/工具白名单/Skill绑定/Harness策略/套餐勾选]
    B --> C{发布动作}
    C -->|正式发布| D[校验必填项与硬天花板, 将版本置为 PUBLISHED, 旧正式版归档]
    C -->|灰度发布| E[激活唯一 CANARY 版本并配置灰度切流比例/租户白名单]
    C -->|一键回滚| F[指定历史版本重新激活为当前 PUBLISHED]
    D --> G[新会话按规则命中最新 PUBLISHED 或 CANARY 并永久锁定 presetVersion]
    E --> G
    G --> H[已创建的老会话继续读取自身锁定的 presetVersion, 零破坏演进]
```

**流程说明**：
- 11 位官方员工通过幂等 Seed 初始化入库，后续与管理端新建员工地位完全平等，均可编辑、发布、灰度、回滚、下线或配置套餐归属（FR-06、BR-06）；
- 单个员工同时最多存在 1 个活跃灰度版（`CANARY`），灰度比例按 `hash(tenantId, agentCode)` 确定性分桶以保证同一租户体验一致；已创建的会话在 `agent_sessions` 中锁定 `presetVersion`（并冗余记录于每轮 `agent_runs.preset_version`），不因模板升级导致多轮上下文人格突变或缓存失效（FR-06、BR-06）；
- 员工配置仅维护纯底层能力资产（人设、Prompt、工具、Skill、Harness、HITL、可选 `icon`），**不反向关联商业套餐**；商业化套餐在 985 `catalog_skus.payload` 中正向配置 `enabledAgents` 与 `tempHireableAgents` 后对对应套餐在役老租户实时生效，仅当企业版单租户显式定制过员工列表（`_customEnabledAgentsOverride=true`）时定制覆写优先，仅定制价格/其他配额的企业租户仍实时享受套餐联动（FR-07、BR-07）。

---

### BF-04：COS 时间轴回放、Dry-Run Fork 沙箱复现与紧急 Kill Switch

**参与者与起止**：平台运维/产研管理员 → `apps/api`（管理端）→ `SessionReplayQueryPort`（PG + 993 COS `JSONL.zstd`） / Redis 熔断开关 → `apps/agent-worker`。

```mermaid
flowchart LR
    A[管理员查询目标会话] --> B[SessionReplayQueryPort 拉取 PG 元信息与 COS JSONL.zstd 解压时间轴]
    B --> C[定位异常步骤 stepIndex]
    C --> D[发起 Fork 沙箱复现 可选覆盖 presetVersion/Prompt/模型参数]
    D --> E[Worker 在 Dry-Run 沙箱模式运行: 禁写外部工具, 计费归属 PLATFORM_TENANT_ID, 不入商家会话列表]
    E --> F[返回沙箱对比结果与事件流]
    G[线上突发异常 Run 或恶意/异常租户] --> H[管理员触发 Kill Switch]
    H -->|单 Run 强停| I[发 Redis 强停信号 -> Worker 2s 内中止并落库 ADMIN_KILLED]
    H -->|租户/Preset 熔断| J[写 Redis 熔断开关 -> 新请求与后续步骤立即拦截返回 503]
```

**流程说明**：
- Fork 沙箱严格与生产商家数据隔离：强制 `dryRun=true` 拦截所有写类/外发外部工具并返回模拟回执，模型推理成本统一记账至 `PLATFORM_TENANT_ID`，沙箱记录独立标记不出现在商家端会话列表（FR-10、BR-10）；
- Kill Switch 提供“单 Run 精确强停”与“单租户 / 单 Preset 实时熔断”两级应急手段，熔断开关支持随时解除（FR-12、BR-12）。

---

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | `agent-worker` 执行工具前钩子（`tools/pre-execute`）命中需人工确认的 L2/L3 动作 | 当前 `TenantContext`、`sessionId`、`runId`、`agentCode`、工具名、参数载荷、风险等级（`L2_INLINE_CONFIRM` / `L3_STRONG_APPROVAL`）、所需权限码、预估积分 | 1. 调整 `ToolPlane` 前置管线：若工具标注为可代批 L2/L3 HITL 工具且发起人（如 `store_operator`）不具备该工具 `requiredPermission`，**不直接抛 403**，放行进入 HITL 门禁挂起等待上级代批；<br>2. 查询当前门店/租户对 `(tenantId, storeId, agentCode, actionType)` 的渐进授权状态：若已显式降级为 L1、动作等级非 `L3_STRONG_APPROVAL` 且发起人具备 `requiredPermission`，直接放行；<br>3. 单步并发多工具调用（Parallel Tool Calls）时，先完成非拦截 L1 工具并持久化结果，遇首个 L2/L3 拦截即挂起（其余未执行工具待恢复后由模型按新上下文决定）；<br>4. 执行**方案 A+**并发去重：将同会话同 `actionType` 仍处于 `PENDING` 的旧审批单自动置为 `CANCELLED`；<br>5. 在 `hitl_approvals` 落库新审批单（记录 `tenantId`、`storeId`、`sessionId`、`runId`、`agentCode`、`actionType`、`toolName`、`level`、`requiredPermission`、`originalArgs`、挂起检查点引用、`expiresAt` 默认当前时间 + 24h）；<br>6. 经 SSE 下发 `hitl_approval`（含可编辑字段摘要与渐进授权提示位）或 `temp_hire_confirm` A2UI 业务卡，随后优雅结束当前 Turn（`turnEndReason=HITL_SUSPENDED`，挂起前推理消耗计为有效消耗），立即释放会话写锁与租户并发槽。 | 审批单持久化落库；无发布权限的一线专员亦可平滑挂起转上级代批；前端收到审批卡；Worker 立即释放并发槽与写锁，挂起期间同会话仍可继续普通对话。 | BR-01, BR-02, BR-04, FR-02 |
| FR-02 | 商家端用户查询审批待办列表、查看详情或提交审批裁决（`APPROVED` / `APPROVED_WITH_EDITS` / `REJECTED`） | `approvalId`、裁决类型、`editedArgs`（改稿时必填）、`reason`（可选）、`rememberPreference`（可选）、`idempotencyKey` | 1. 提供商家端审批查询与裁决 API（按租户/门店与当前角色可见范围筛选 `PENDING` 与历史审批单）；<br>2. 裁决前校验：审批单归属当前租户、当前用户具备该审批单要求的 `requiredPermission` 且门店范围匹配（原生支持老板/店长跨角色代批）、审批单处于 `PENDING` 且未超 `expiresAt`（若已超期则惰性置为 `EXPIRED` 并返回 `409`）；<br>3. `idempotencyKey` 保证重复点击幂等返回同一裁决结果；<br>4. `APPROVED`：更新状态并派发新 Resume Run 至任意无状态 `agent-worker`，以审批人（`decidedBy`）的权限背书执行原工具并同时留存发起人/审批人双审计记录，结果并入当前会话最新时间轴续跑；若批准瞬间该会话写锁被普通对话占用，复用 `QUEUE_COALESCE` 队列等待；<br>5. `REJECTED`：若附带非空 `reason`，更新状态并派发新 Resume Run 将拒绝原因注入上下文让 Agent 自动重试/改写；若无原因则静默结束不派发新 Run；<br>6. 接入 981 `apps/job-worker` 注册定时兜底清扫任务，定期将超期仍为 `PENDING` 的审批单批量置为 `EXPIRED`。 | 审批状态原子跃迁；跨任意 Worker 实例幂等续跑；支持跨角色代批权限背书与双审计、写锁排队与超时双保险清理。 | BR-01, BR-02, FR-01, FR-03 |
| FR-03 | 审批人以 `APPROVED_WITH_EDITS` 提交行内改稿载荷 | `approvalId`、`editedArgs`（修改后的工具参数/文案载荷）、可选 `rememberPreference` 与偏好摘要 | 1. 使用被拦截工具对应的原始 Zod Schema 严格校验 `editedArgs` 结构与字段约束，不合法返回 `422`；<br>2. 按工具元数据声明的待审文本提取规则与合规渠道 `complianceChannel`（缺省 `GENERAL`），调用 980 `@lingshu/compliance` DFA 进行二次合规复检：若命中 `BLOCK` 级禁词，**保持审批单 `PENDING` 不消耗**，返回 `422` 附带命中词与改写建议，允许用户原地修改后重提；若仅命中 `WARN` 或通过则放行；<br>3. 计算并持久化 `originalArgs` 与 `editedArgs` 的结构化 `before/after` diff 及改稿幅度（编辑距离占比 bps，供 4 维观测聚合）；<br>4. 将审批单置为 `APPROVED_WITH_EDITS`，以 `editedArgs` 及审批人权限背书派发 Resume Run 执行工具；若用户勾选 `rememberPreference`，同步写回一条来源溯源为该 `approvalId` 的 L3 偏好记忆（`store_manager` 仅可写 `STORE` 门店级，`tenant_owner` 可选 `TENANT` 品牌级或 `STORE` 门店级，见 FR-09）。 | 行内改稿 100% 经过参数与按渠道合规双重闸门；完整留存改稿审计 diff；按角色作用域安全沉淀偏好记忆。 | BR-03, FR-02, FR-09, FR-11 |
| FR-04 | 审批裁决完成，或老板/店长配置渐进授权规则 | `(tenantId, storeId, agentCode, actionType)`、裁决类型、老板/店长显式确认或撤回请求 | 1. 按门店粒度 `(tenantId, storeId, agentCode, actionType)` 维护连续原样过审计数 `consecutiveApprovedCount`（存储于 `tenant_agent_memories` 渐进授权条目）：仅 `APPROVED` 累加 `+1`；`APPROVED_WITH_EDITS` 不累加（保持不变）；`REJECTED` 归零；<br>2. 当 `consecutiveApprovedCount >= 5` 且该动作等级为 `L2_INLINE_CONFIRM`（非 L3）且尚未降级时，在审批裁决回执中返回 `progressiveTrust` 升级建议信号（`eligibleForUpgradeToAuto: true`）；<br>3. 提供渐进授权显式确认与撤回 API：`store_manager` 仅可启停本门店（`storeId`）规则，`tenant_owner` 可管理全租户或指定门店规则；确认后该动作在对应作用域降级为 L1 自动执行（仅对具备工具执行权限的角色自动放行），撤回后立即恢复为 L2 确认；<br>4. `L3_STRONG_APPROVAL` 动作永久禁止降级为 L1，即使调用确认 API 也强制拒绝返回 `422`。 | 减少高频安全操作打扰，同时守住“门店权限隔离、显式确认、随时可撤、L3 永不降级”安全底线。 | BR-04, FR-01, FR-09 |
| FR-05 | LITE 套餐租户在会话中召唤套餐外但允许临时雇佣的数字员工（无论新建该员工会话或在总管家会话中召唤） | `TenantContext`、`sessionId`、`agentCode` | 1. 入口调用升级后的 `checkAgentAccess`（读取 DB 员工配置与租户权益）：判定为 `TEMP_HIRE_ALLOWED` 时，先检查当前 `sessionId` 是否已存在该 `agentCode` 的有效临时雇佣放行记录，已存在则直接放行；<br>2. 若未授权，创建 L2 级别 `actionType='agent.temp_hire'` 审批单并下发 `temp_hire_confirm` A2UI 业务卡（携带 `approvalId`、员工名称、预估门禁费积分与单会话有效说明）；<br>3. 用户批准时，调用 985/982 计费端口按 `meterKey='agent.temp_hire'` 幂等一次性扣除门禁费；若积分余额不足，**保持审批单 `PENDING`** 并返回 `402` 引导充值；<br>4. 扣费成功后，在本会话记录该 `agentCode` 的临时雇佣授权（**单会话有效**），并派发 Resume Run 唤醒该员工；本会话后续多轮继续使用该员工不再重复扣门禁费（仅正常扣 LLM/工具积分）。 | LITE 套餐可安全按次雇佣高阶员工，费用透明、幂等扣费、单会话免重复打扰。 | BR-05, FR-01, FR-07, FR-13 |
| FR-06 | 平台运营管理员新建、编辑、发布、灰度、回滚或下线数字员工，或商家会话加载数字员工配置 | 员工基础信息（`agentCode`、名称、简介、可选 `icon`（为空时前端按名称首字/首字母兜底）、分类、状态）、版本化配置（系统 Prompt、模型路由档位、允许工具列表、绑定 Skill 列表、Harness 运行策略参数、HITL 动作覆盖策略）、灰度切流规则（比例/租户白名单） | 1. 在 `@lingshu/db` 落地 `agent_presets`（纯底层能力资产主表，含可选 `icon`，严禁反向存储套餐/定价等商业化字段）与 `agent_preset_versions`（不可变版本快照表），零物理外键、全中文 `COMMENT`；<br>2. 提供幂等 Seed 脚本将现有 11 位官方数字员工（`orchestrator`、`growth_trial`、`acquisition`、`geo`、`wecom_basic`、`radar`、`voice_outbound`、`legal`、`live_host`、`multi_store_brain`、`private_skill`）初始化入库，之后与管理端自建员工地位完全平等，均可自由增删改（系统保留 `orchestrator` 禁止物理删除以防兜底缺失）；<br>3. 版本生命周期支持 `DRAFT` → `PUBLISHED` / `CANARY`（单员工同时最多 1 个活跃灰度版，比例切流按 `hash(tenantId, agentCode)` 确定性分桶）→ `ARCHIVED`，支持一键将任意历史版本回滚为当前 `PUBLISHED`；<br>4. Harness 策略参数入库与加载时强制经 972 `resolveHarnessRunPolicy` 硬天花板钳制；<br>5. **代际保留（Generation）**：新会话创建时按灰度/正式规则选定 `presetVersion` 并持久化至 `agent_sessions.preset_version`（同时冗余写入每轮 `agent_runs.preset_version`），该会话后续所有轮次始终锁定此版本，不受后续发布影响。 | 100% 数据驱动的纯粹数字员工资产管理，支持零停机上新、确定性灰度验证、秒级回滚与老会话稳定代际隔离。 | BR-06, FR-07, FR-11, FR-13 |
| FR-07 | 平台运营管理员在 985 商业化套餐目录配置套餐包含员工与临时雇佣策略，或系统运行时判定租户是否有权调用某数字员工 | 985 `catalog_skus.payload` 中的 `enabledAgents`（套餐内置员工编码列表）与 `tempHireableAgents`（套餐允许按次临时雇佣员工编码列表）、租户当前套餐与定制覆写快照 | 1. 严格遵循分层依赖边界：**商业化套餐（985 `catalog_skus.payload`）正向关联底层数字员工（`enabledAgents` / `tempHireableAgents`）**，`agent_presets` 不反向持有任何套餐或售卖策略字段；<br>2. 管理端在 985 套餐 SKU 配置中增删 `enabledAgents` / `tempHireableAgents` 并保存后，通过只读查询端口/缓存版本号失效机制**对对应套餐的在役老租户实时生效**；<br>3. 仅当企业版租户在人工开通/定制中**显式覆写过 `enabledAgents`**（快照携带独立标记 `_customEnabledAgentsOverride=true`）时，单租户定制列表优先级高于套餐默认配置；仅定制合同价格或存储/积分等其他配额（仅有 `_isCustomOverride=true`）的企业租户仍实时享受套餐员工联动；<br>4. 同步升级 `checkAgentAccess`（以及商家端可用员工列表查询 API）以 985 套餐 SKU 权益配置 + 租户权益为商业准入真源、以 `agent_presets.status='ACTIVE'` 为底层资产可用性真源，确保新建员工挂入套餐后商家端立即可见、可调用，且保留对旧静态目录的向后兼容。 | 商业化套餐正向驱动数字员工售卖与临时雇佣，底层 Agent 资产零商业耦合，新建员工无需改代码即可按套餐售卖，且不误伤仅定制价格的企业老客户。 | BR-07, FR-05, FR-06, FR-13 |
| FR-08 | 平台/行业/租户维护方法论 Skill，或 Agent Loop 在对话中按需加载 Skill | Skill 元信息（`skillCode`、`scope`: `PLATFORM`/`INDUSTRY`/`TENANT`、`industryCode`、`tenantId`、`title`、`summary`、`content`、`locked`、`enabled`） | 1. 在 `@lingshu/db` 落地 `agent_skills` 表：沿用 976 KB 隔离范式，**强制 `tenant_id NOT NULL` + PG `FORCE RLS`**（`PLATFORM`/`INDUSTRY` 共享行统一归属 `PLATFORM_TENANT_ID`，严禁放宽 RLS 或置空 `tenant_id`），运行时分别在 `PLATFORM_TENANT_ID` 与租户事务内查询后合并；<br>2. 同 `skillCode` 按**租户 > 行业 > 平台**优先级覆盖生效；若平台级 Skill 标记 `locked=true`，禁止行业或租户层创建/覆写同 `skillCode`（返回 `403/422`）；<br>3. 实现 `@lingshu/agent-runtime` `SkillCatalogPort` 多租户 DB Adapter 与内置 `skill_load` 工具，遵循**渐进式披露**：Context Builder 仅在系统 Prompt（层 2）中注入当前员工可用 Skill 的轻量目录（`skillCode` + `title` + `summary`，按 `skillCode` 字典序稳定排序），模型推理需要时通过内置 `skill_load` 工具按需读取完整 `content`；<br>4. 提供管理端（维护 `PLATFORM`/`INDUSTRY` Skill）与商家端（仅老板/店长可维护本租户 `TENANT` 私有 Skill）CRUD API，对私有 Skill 实施单条长度上限（默认 ≤ 8,000 字符）与单租户数量上限（默认 ≤ 50 条）防 Prompt 膨胀。 | 指令与方法论分层治理、热生效、零放宽 RLS 强隔离、零 Token 浪费按需披露，且租户可沉淀专属经营 SOP。 | BR-08, BR-12, FR-06 |
| FR-09 | 商家维护品牌/门店偏好记忆、HITL 显式“记住偏好”写回，或 Context Builder 装配上下文 | `scope`（`TENANT` 品牌级 / `STORE` 门店级）、`category`（语调/禁区/习惯/画像/渐进授权）、`key`、`content`、`weight`、`sourceType`（`MANUAL`/`HITL_EDIT`/`PROGRESSIVE_TRUST`）、`sourceRefId`、`enabled` | 1. 在 `@lingshu/db` 落地 `tenant_agent_memories` 表（强制 `tenant_id NOT NULL` + `FORCE RLS`、零物理外键、全中文 `COMMENT`），严守与 976 `@lingshu/kb` 边界（不存长文档/向量知识库，仅存结构化偏好与轻量经营习惯）；<br>2. 支持 `TENANT`（全品牌生效，仅 `tenant_owner` 可写）与 `STORE`（指定门店生效，`store_manager` 仅可写本门店；单店租户下前端可折叠门店选择器，默认归属 `TENANT`）双作用域；<br>3. 实现 `MemorySlotPort` 对接 972 `core/context.ts`（`assembleFiveLayerMessages`）的**层 3 `memorySlotSummary` 静态快照槽位**：按“当前门店 > 品牌级”、静态 `weight` 降序及 `id` 升序确定性排序，严格裁剪至 Token 预算上限（默认 `1000` Tokens）后输出稳定文本（**严禁混入当前时间戳或实时衰减分值**），确保同会话多轮间前 3 层 `stablePrefixHash` 字节级稳定以命中 Prompt Cache；<br>4. 提供商家端 CRUD + 启停 API（写权限按上述角色/门店作用域严格隔离，所有成员按可见范围只读查看），每条记忆完整保留来源溯源（如关联 `approvalId`）供透明审计与一键删除。 | AI 持续记住品牌与门店偏好，严格可控、可溯源、门店级权限隔离、不撑爆上下文且完整享受 Prompt Cache 复用。 | BR-09, FR-03, FR-04 |
| FR-10 | 平台运维/产研查询指定会话的时间轴回放，或在任意步骤发起沙箱复现 | `sessionId`、可选分页参数；Fork 请求含 `fromStepIndex`、可选覆盖参数（`presetVersion`、`thinkingMode`、覆盖用户输入） | 1. 交付只读 `SessionReplayQueryPort` 与管理端回放 API：读取 PG 会话/Run 元信息与 993 COS 归档 `JSONL.zstd`，解压并按序还原结构化时间轴（用户输入、思考流、工具入参/出参、HITL 审批与改稿 diff、合规标注、模型耗时与积分明细），输出前自动执行敏感信息脱敏；<br>2. 提供管理端 Fork 沙箱复现 API：从指定 `fromStepIndex` 克隆上下文前缀并触发 `agent-worker` 执行沙箱 Run；<br>3. 沙箱 Run 强制约束：`dryRun=true`（所有写类/外发外部工具由拦截器返回模拟 Dry-Run 结果，严禁真实写入外部系统或扣商家积分）、模型推理成本统一计费归属 `PLATFORM_TENANT_ID`、结果不写入商家 `agent_sessions` 列表。 | 任意线上对话可秒级还原全链路现场并安全复现调优，零副作用、零污染商家账单与数据。 | BR-10, NFR-03 |
| FR-11 | 平台管理端查询 4 维观测聚合大盘指标 | 时间窗（`from` ~ `to`，硬上限 ≤ 30 天）、可选维度筛选（`tenantId`、`agentCode`、`presetVersion`、`storeId`）与聚合粒度（按天/按小时） | 1. 基于 `agent_runs`（含冗余列 `preset_version`）与 `hitl_approvals` 复合索引提供实时聚合查询 API（无需引入额外 OLAP 引擎与大表 JOIN）；<br>2. 输出 4 维核心指标：<br>   - **时延与中断维**：TTFT / 总耗时 P50/P95、完成率、用户主动中止率及 `abortTiming` 三态分布（首字前/输出中/工具中）、意外断连率；<br>   - **质量与 HITL 维**：HITL 触发次数、原样通过率、改稿通过率（`APPROVED_WITH_EDITS` 占比）与平均改稿幅度、拒绝率、超时率、工具调用成功率；<br>   - **效率与缓存维**：平均步数、输入/输出 Token 总量、Prompt Cache 命中率；<br>   - **成本与有效率维**：总消耗积分、无效消耗积分（异常/用户中止/`ADMIN_KILLED`/熔断消耗；`HITL_SUSPENDED` 挂起前推理计为有效消耗）及无效消耗占比。 | 管理端获得开箱即用的 4 维观测聚合数据，精准量化 AI 质量、成本与用户体验。 | BR-11, NFR-02 |
| FR-12 | 平台管理员发现异常运行中的 Run，或需对异常租户/问题数字员工紧急止损 | 单 Run 强停：`runId` + `reason`；实时熔断：`targetType`（`TENANT` / `AGENT_PRESET`）、`targetId`、`enabled`、`reason`、可选 `ttlSeconds` | 1. **单 Run 强停**：管理端调用强停 API 后，向 Redis 发布强停控制信号并打标，目标 `agent-worker` 在 2 秒内触发 `AbortController` 立即终止上游 LLM 与后续工具派发，落库 `status='ABORTED'`、`turnEndReason='ADMIN_KILLED'` 并记录操作审计日志；<br>2. **租户/Preset 实时熔断**：管理端写入 Redis 实时熔断开关（支持一键开启/解除与可选 TTL）；`apps/api` 入口与 `apps/agent-worker` 每步工具/推理前实时校验熔断开关，命中后立即拦截并返回 `503 AGENT_CIRCUIT_OPEN`（附带友好提示），防止损失扩大。 | 平台具备秒级应急止血能力，单点故障可精准隔离而不影响其他租户与员工。 | BR-12, FR-13, NFR-02 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-13 | 扩展 `@lingshu/shared`、`@lingshu/db`、`@lingshu/billing` 及订阅人工定制覆写契约以承接 W2-5b 能力 | 现有 `hitl-handoff.ts`、`agent.ts`、`permissions.ts`、`a2ui-catalog.ts`、`agent_sessions`/`agent_runs`、`quota.ts`、`subscription-manual.service.ts` | 1. **HITL 契约扩展**：`HITL_APPROVAL_STATUSES` 与 `HitlApprovalDecisionSchema` 增量新增 `APPROVED_WITH_EDITS`，裁决载荷可选携带 `editedArgs` 与 `rememberPreference`；<br>2. **A2UI 业务卡契约扩展（`a2ui-catalog.ts`）**：`hitl_approval` 增量支持可选 `editableFields`（供行内改稿）与 `progressiveTrust` 提示位；`temp_hire_confirm` 增量支持 `approvalId`（`hitl_` 前缀）并将 `handoffId` 调整为可选（兼容普通会话临时雇佣与 W2-6 Handoff 双场景）；<br>3. **员工编码去硬编码**：放宽 `AiAgentCodeSchema` 为合规 slug 格式校验（如 `^[a-z][a-z0-9_]{1,63}$`），保留独立类型 `OfficialAiAgentCode` 给静态 Seed 与兜底字典使用，避免破坏下游静态 `Record` 类型约束；`AI_AGENT_CATALOG` 退化为官方初始显示名兜底与 Seed 源；<br>4. **终止原因与权限包扩展**：`AGENT_TURN_END_REASONS` 增量新增第 11 个枚举 `ADMIN_KILLED`；`PERMISSION_CODES` 与 `ROLE_PERMISSIONS` 增量新增管理端 `admin.agent.read`、`admin.agent.manage`（授予 `platform_admin`）及商家端 `agent.config.manage`（授予 `tenant_owner`、`store_manager`）；<br>5. **会话与 Run 表扩展**：`agent_sessions` 新增 `preset_version`（可空兼容历史会话，新会话必填）与单会话临时雇佣授权存储；`agent_runs` 同步冗余 `preset_version` 并纳入复合索引以支撑 4 维观测无 JOIN 实时聚合；<br>6. **商业化套餐正向关联与企业版覆写标记升级**：`CatalogSkuPayloadSchema` 增量支持 `enabledAgents?: string[]` 与 `tempHireableAgents?: string[]`；`subscription-manual.service.ts` 在显式定制 `enabledAgents` 时写入独立标记 `_customEnabledAgentsOverride: true`；`checkAgentAccess` 升级为接收商业化域 `planAgentPolicy`（`enabledAgents` / `tempHireableAgents`），保持纯函数可测性并向后兼容旧调用方式。 | 跨包 SSOT 契约、A2UI 卡片协议与数据库结构平滑演进，100% 兼容 972/980/982 既有测试与数据。 | FR-01, FR-02, FR-05, FR-06, FR-07, FR-11, FR-12 |

---

## 5. UI 视觉与交互（按需）

> **范围说明**：本 Feature（971 / W2-5b）聚焦后端运行时、数据库模型、Agent Runtime 插件/适配器与双端/管理端 API（涉及 `apps/agent-worker`、`packages/agent-runtime`、`apps/api`、`packages/db`、`packages/shared`），**不包含** `apps/web-merchant`、`apps/web-admin` 或 `apps/desktop-agent` 前端页面开发，故省略静态 HTML 原型。
>
> **A2UI 契约与 `lingshu-ui-ux` 对齐约定**（供 Wave 3 前端直接消费）：
> - `hitl_approval` 业务卡载荷严格遵守零紫色与去 ERP 化体验：提供清晰动作标题、摘要、风险等级标识（L2 琥珀提醒 / L3 危险强确认）、预估积分、可编辑字段元信息（供前端原位行内改稿）及渐进授权提示位；
> - `temp_hire_confirm` 业务卡明确展示目标员工名称、按次门禁费积分、单会话有效说明与一键确认/取消动作；
> - 错误码与提示文案保持业务人话（去研发化），不向商家端暴露内部插件名、表名或技术栈术语。

---

## 6. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **HITL 挂起、并发工具与方案 A+ 策略**：命中 L2/L3 拦截时，若单步存在并发多工具调用，先完成非拦截 L1 工具并持久化结果，遇首个 L2/L3 拦截即挂起；同会话内同 `actionType` 仅允许存在 1 条 `PENDING` 审批单（新单自动将旧单置为 `CANCELLED`），不同 `actionType` 允许并存；挂起后当前 Turn 以 `HITL_SUSPENDED` 优雅结束（挂起前推理计为有效消耗）并立即释放写锁与租户并发槽，允许用户继续在同会话对话；批准恢复时若会话写锁被占用则复用 `QUEUE_COALESCE` 队列等待。审批单默认 TTL 为 24 小时，采用“访问/裁决时惰性判定 + 981 Job Worker 定时扫描兜底”双保险置为 `EXPIRED`。 | FR-01, FR-02 |
| BR-02 | **跨角色代批与审批权限隔离**：对于标注为可代批的 L2/L3 HITL 工具，发起人（如 `store_operator`）即使缺少该工具 `requiredPermission` 也允许触发并挂起审批（不在 `pre-execute` 直接 403）。审批人必须与审批单同属一个 `tenantId`；若审批单绑定了 `storeId`，审批人须为全租户角色（`tenant_owner`）或归属该门店的 `store_manager`；且审批人角色必须拥有审批单声明的 `requiredPermission`（如 `content.publish`）。代批通过后 Resume Run 以审批人（`decidedBy`）的权限背书执行工具，并保留发起人与审批人双审计记录。审批裁决强制 `idempotencyKey` 幂等，已进入终态（`APPROVED`/`APPROVED_WITH_EDITS`/`REJECTED`/`EXPIRED`/`CANCELLED`）的审批单不可再次裁决（重复相同 `idempotencyKey` 返回原结果，不同键返回 `409`）。 | FR-01, FR-02 |
| BR-03 | **行内改稿校验与按渠道合规复检铁律**：`APPROVED_WITH_EDITS` 必须依次通过：(1) 目标工具原始参数 Zod Schema 校验；(2) 按工具元数据声明的 `complianceChannel`（缺省 `GENERAL`）与待审文本提取规则，经 980 `@lingshu/compliance` DFA 二次合规复检。任一环节失败（Zod 校验不通过或 DFA 命中 `BLOCK`）时，**必须保持审批单为 `PENDING`** 并返回 `422`（携带字段错误或命中词/改写建议），允许用户原地修改后重新提交；通过后必须将 `before/after` 结构化 diff 落库留存审计。 | FR-03 |
| BR-04 | **渐进授权门店隔离与安全红线**：`consecutiveApprovedCount` 按门店粒度 `(tenantId, storeId, agentCode, actionType)` 独立累计，仅在 `APPROVED`（原样批准）时 `+1`，`APPROVED_WITH_EDITS` 不累加，`REJECTED` 清零；达到 `5` 次后仅发出升级建议信号，**严禁系统静默自动降级**；确认与撤回权限按作用域严格隔离：`store_manager` 仅可操作本门店（`storeId`）规则，`tenant_owner` 可管理全租户或指定门店规则，严禁单店店长跨门店降级。降级为 L1 后仅对具备该工具执行权限的角色自动放行；`L3_STRONG_APPROVAL` 动作永久禁止降级为 L1。 | FR-04 |
| BR-05 | **LITE 临时雇佣扣费与生效粒度**：LITE 套餐调用套餐外可临时雇佣员工走 L2 `agent.temp_hire` 审批（卡片携带 `approvalId`）；用户在确认卡点击批准时，按 `agent.temp_hire` 一次性幂等扣除门禁费；余额不足时保持审批单 `PENDING` 并返回 `402` 提示充值（不消耗审批单，充值后可直接再点确认）；扣费成功后放行粒度为**单会话有效**，本会话内后续继续使用该员工不重复扣门禁费。 | FR-05 |
| BR-06 | **数字员工版本化、确定性灰度与代际保留**：`agent_presets` + `agent_preset_versions` 为唯一真源；11 位官方员工幂等 Seed 入库后与管理端新建员工地位完全平等（仅 `orchestrator` 禁止物理删除以保障系统默认路由兜底）；单个员工同时最多存在 1 个活跃 `CANARY` 灰度版，比例切流按 `hash(tenantId, agentCode)` 确定性分桶；已发布版本快照内容不可变（修改须新建版本）；会话创建时锁定 `presetVersion`（并冗余至 `agent_runs.preset_version`），老会话全程沿用锁定版本不随新发布漂移。 | FR-06 |
| BR-07 | **商业化正向关联、实时生效与精准覆写优先级**：`agent_presets` 保持纯底层资产零商业化字段；套餐内置员工 `enabledAgents` 与临时雇佣白名单 `tempHireableAgents` 统一在 985 `catalog_skus.payload` 中正向配置。管理端修改套餐 SKU 的员工配置后，对对应套餐在役老租户实时生效（失效相关缓存）；仅当某企业版租户在人工定制中显式覆写过员工列表（快照携带 `_customEnabledAgentsOverride=true`）时，单租户定制列表优先于套餐默认配置；仅定制合同金额或存储/积分等其他配额（仅有 `_isCustomOverride=true`）的企业租户仍实时享受套餐员工联动。 | FR-07 |
| BR-08 | **三层 Skill 覆盖顺序、RLS 范式与防覆写锁**：`agent_skills` 强制 `tenant_id NOT NULL` + `FORCE RLS`（`PLATFORM`/`INDUSTRY` 行统一归属 `PLATFORM_TENANT_ID`，运行时双事务查询合并）；同一 `skillCode` 按 `TENANT` > `INDUSTRY` > `PLATFORM` 优先级解析生效；若 `PLATFORM` 层 Skill 设置 `locked=true`，则禁止 `INDUSTRY` 与 `TENANT` 层创建或启用同 `skillCode`；租户私有 Skill 仅允许 `agent.config.manage`（老板/店长）增删改，单条内容上限 8,000 字符、单租户上限 50 条。 | FR-08, BR-12 |
| BR-09 | **L3 偏好记忆权限边界、层 3 缓存稳定注入与预算**：`tenant_agent_memories` 仅承载结构化品牌/门店偏好、经营习惯与渐进授权状态，严禁替代 976 `@lingshu/kb` 承载长文档/向量知识检索；`TENANT` 品牌级仅 `tenant_owner` 可写，`STORE` 门店级仅 `tenant_owner` 与归属门店 `store_manager` 可写（单店自动折叠）；Context Builder 将其注入 972 预留的**层 3 `memorySlotSummary` 静态快照槽位**，按“当前门店 > 品牌级”、静态 `weight` 降序与 `id` 升序确定性排序，总预算硬上限默认 `1000` Tokens，文本内**严禁混入时间戳或实时动态衰减分值**，以保证同会话多轮间前 3 层 `stablePrefixHash` 稳定命中 Prompt Cache。 | FR-09 |
| BR-10 | **回放脱敏与 Fork 沙箱绝对隔离**：COS 时间轴回放返回前须脱敏手机号、证件号、密钥等敏感字段；Fork 沙箱强制 `dryRun=true` 拦截所有写类/外发外部工具并返回模拟回执，严禁真实触达外部渠道；模型调用成本强制归属 `PLATFORM_TENANT_ID`（严禁扣商家积分）；沙箱记录绝不出现在商家端会话列表或商家统计中。 | FR-10 |
| BR-11 | **4 维观测查询窗口与消耗归属约束**：观测聚合查询单次时间窗硬上限为 30 天（超过返回 `422`），基于 `agent_runs`（含 `preset_version` 冗余列）与 `hitl_approvals` 复合索引实时聚合，禁止全表无索引扫描或大表 JOIN 拖垮主库；`HITL_SUSPENDED` 挂起前推理计为有效消耗，`ADMIN_KILLED` 计为无效消耗（`wasted_credits`）。 | FR-11, FR-12 |
| BR-12 | **多租户隔离与 Kill Switch 权限**：所有新增业务表（`hitl_approvals`、`agent_skills`、`tenant_agent_memories`）必须强制 `tenant_id NOT NULL`、显式 `tenantId: TenantId` 入参、PG `FORCE RLS` 与零物理外键（平台/行业共享 Skill 行归属 `PLATFORM_TENANT_ID`）；管理端跨租户读写（Preset、平台/行业 Skill、回放/Fork、4 维观测、Kill Switch）严格要求 `admin.agent.read` / `admin.agent.manage` 权限与 `PlatformTx`，并全量记录审计日志。 | FR-06~12 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **无状态跨实例恢复一致性**：审批挂起与恢复可在不同 `agent-worker` 实例间无缝完成，无进程内存状态依赖；同一 `approvalId` 并发提交裁决仅允许一次生效，杜绝重复执行外部工具或重复扣费。 | 真库（PG + Redis）多实例/并发竞态集成测试验证。 |
| NFR-02 | **应急熔断与观测查询性能**：Kill Switch 单 Run 强停在 ≤ 2 秒内生效；租户/Preset 熔断开关在 Redis 写入后 ≤ 100ms 全节点生效；4 维观测聚合查询在 30 天时间窗、单表 10 万行量级下 P95 响应 ≤ 500ms。 | 集成测试与 SQL `EXPLAIN` 索引覆盖验证。 |
| NFR-03 | **数据安全与脱敏**：全链路日志与 COS 回放严禁泄露密钥、Token、手机号/证件原文；Fork 沙箱 100% 阻断真实写外部工具调用；所有新增表 0 物理外键、100% 中文表与列 `COMMENT`。 | 静态门禁 `pnpm check:constraints` + 沙箱与脱敏单测/集成测试验证。 |

---

## 7. 范围与边界（Scope）

- **包含**：
  - 分级 HITL 跨实例无状态挂起/恢复引擎、方案 A+ 并发去重、跨角色代批、24h 超时双保险清理（FR-01, FR-02）；
  - `APPROVED_WITH_EDITS` 行内改稿参数校验、980 DFA 二次合规复检、`before/after` diff 落库与“记住偏好”写回（FR-03）；
  - 渐进授权（连续 5 次原样批准触发建议、老板/店长显式确认降级 L1、随时撤回、L3 永禁降级）与 LITE 按次临时雇佣单会话授权流（FR-04, FR-05）；
  - 100% 数据驱动 `agent_presets` + `agent_preset_versions`（11 位官方员工幂等 Seed、草稿/发布/单灰度/回滚、代际保留）及与 985/982 商业化套餐实时双向联动（FR-06, FR-07）；
  - 三层 Skill Plane（`agent_skills` 平台/行业/租户、`locked` 防覆写、`SkillCatalogPort` + `skill_load` 渐进披露按需加载）（FR-08）；
  - L3 租户偏好记忆（`tenant_agent_memories`、`TENANT`/`STORE` 双作用域、溯源编辑启停、Token 预算注入）（FR-09）；
  - 只读 `SessionReplayQueryPort`（COS `JSONL.zstd` 时间轴回放 + Dry-Run Fork 沙箱复现）、4 维观测聚合 API 与管理端紧急 Kill Switch（单 Run `ADMIN_KILLED` + 租户/Preset Redis 实时熔断）（FR-10, FR-11, FR-12）；
  - `@lingshu/shared`、`@lingshu/db`、`@lingshu/billing` 增量契约与权限包扩展（FR-13）。
- **不包含**：
  - `apps/web-merchant`、`apps/web-admin` 与 `apps/desktop-agent` 前端页面 UI 实现（留给 Wave 3 双端工作台消费本阶段交付的 API 与 A2UI 契约）；
  - 跨 Agent 线索交接编排与子会话派生（由 W2-6 专项承接，本阶段提供 HITL 与动态 `checkAgentAccess` 支撑）；
  - L3 偏好记忆的离线批量 LLM 自动提炼任务（留给 Wave 4）；
  - 外部第三方 Webhook/审批流（如钉钉/企微审批）集成（非本阶段目标）。
- **依赖**：
  - 972（W2-5a）`@lingshu/agent-runtime` 独立多租户 Runtime 核心、`agent_sessions`/`agent_runs` 表、Redis 写锁/并发槽/Stream 与 COS `JSONL.zstd` 归档已就绪；
  - 980 `@lingshu/compliance` DFA 合规引擎与 A2UI 业务卡契约（`hitl_approval`、`temp_hire_confirm`）已就绪；
  - 981 `apps/job-worker` BullMQ 定时调度框架已就绪（承接审批超时兜底清扫）；
  - 985/982 订阅权益与 `agent.temp_hire` 计费扣分端口已就绪。

---

## 8. 研发资源（按需）

| 资源 ID | 类型 | 实际链接/路径或本文位置 | 用途/关联需求 | 确认与核验状态 |
|---|---|---|---|---|
| RES-01 | 代码契约 | [hitl-handoff.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/hitl-handoff.ts) | 既有 HITL 枚举与 `AiAgentCodeSchema`（FR-13 增量扩展基线） | 已核验 |
| RES-02 | 代码契约 | [agent.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/agent.ts) | 既有 `AGENT_TURN_END_REASONS` 与 `resolveHarnessRunPolicy`（FR-06/FR-13 基线） | 已核验 |
| RES-03 | 代码契约 | [permissions.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/permissions.ts) | 权限包 SSOT（FR-13 新增 `admin.agent.read/manage`、`agent.config.manage`） | 已核验 |
| RES-04 | 代码契约 | [a2ui-catalog.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/shared/src/a2ui-catalog.ts) | `hitl_approval`、`temp_hire_confirm` 业务卡定义（FR-01/FR-05 基线） | 已核验 |
| RES-05 | 业务目录 | [plans.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/billing/src/domain/plans.ts) & [quota.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/billing/src/domain/quota.ts) | 四档套餐初始 `enabledAgents`、`TEMP_HIREABLE_AGENT_CODES` 与 `checkAgentAccess`（FR-06/FR-07 Seed 与升级基线） | 已核验 |
| RES-06 | 数据表基线 | [agent.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/db/src/schema/agent.ts) | 972 已落库 `agent_sessions` 与 `agent_runs`（FR-06/FR-11/FR-13 基线） | 已核验 |
| RES-07 | 运行时基线 | [tool-plane.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/tool-plane.ts) | `ToolPlane` 前置 RBAC、合规检查与 `hitlGate` 挂点（FR-01/FR-02/FR-03 改造基线） | 已核验 |
| RES-08 | 上下文基线 | [context.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/packages/agent-runtime/src/core/context.ts) | 972 五层 Cache-Friendly 装配器（`assembleFiveLayerMessages`）及层 3 `memorySlotSummary` 槽位（FR-08/FR-09 基线） | 已核验 |
| RES-09 | 订阅定制基线 | [subscription-manual.service.ts](file:///Users/wangxing/Documents/yzw/dev/lingshu-ai/apps/api/src/modules/subscription/subscription-manual.service.ts) | 企业版人工定制覆写快照 `_isCustomOverride` 与 `_customEnabledAgentsOverride` 扩展基线（FR-07/FR-13） | 已核验 |

### 业务枚举与预置数据（按需）

#### 1. 新增/扩展枚举

| 枚举/字段 | 值 | 显示名/含义 | 默认、排序、停用或空值规则 |
|---|---|---|---|
| `HitlApprovalStatus`（扩展） | `PENDING` / `APPROVED` / `APPROVED_WITH_EDITS` / `REJECTED` / `EXPIRED` / `CANCELLED` | 待审批 / 已通过 / 已改稿通过 / 已拒绝 / 已过期 / 已作废 | 默认 `PENDING`；除 `PENDING` 外均为终态 |
| `AgentTurnEndReason`（扩展） | 新增 `ADMIN_KILLED`（其余 10 个沿用 972） | 管理员强制中止 | 仅管理端 Kill Switch 强停时写入，对应 `status='ABORTED'` |
| `AgentPresetVersionStatus`（新增） | `DRAFT` / `PUBLISHED` / `CANARY` / `ARCHIVED` | 草稿 / 正式生效 / 灰度切流中 / 已归档 | 单员工最多 1 个 `PUBLISHED` 与 1 个 `CANARY` |
| `AgentSkillScope`（新增） | `PLATFORM` / `INDUSTRY` / `TENANT` | 平台官方 / 行业通用 / 租户私有 | 解析优先级 `TENANT` > `INDUSTRY` > `PLATFORM`（`locked=true` 不可覆写） |
| `TenantMemoryScope`（新增） | `TENANT` / `STORE` | 品牌级（全租户）/ 门店级 | 单店租户默认归属 `TENANT` |
| `TenantMemoryCategory`（新增） | `TONE` / `TABOO` / `HABIT` / `PROFILE` / `PROGRESSIVE_TRUST` | 品牌语调 / 禁区红线 / 业务习惯 / 轻量画像 / 渐进授权 | 供商家端分类展示与 Context Builder 结构化注入 |
| `PermissionCode`（新增） | `admin.agent.read` / `admin.agent.manage` / `agent.config.manage` | 管理端只读观测回放 / 管理端员工技能熔断管理 / 商家端私有技能偏好与渐进授权管理 | 分别授予 `platform_admin`、`platform_admin`、`tenant_owner` + `store_manager` |

#### 2. 11 位官方数字员工初始幂等 Seed 映射（`agent_presets` 纯资产 Seed；套餐归属由 985 `catalog_skus.payload` 正向声明）

| `agentCode` | 初始显示名 | 可选 `icon` | 特殊约束 | 初始 985 套餐正向归属参考（存 `catalog_skus.payload`） |
|---|---|---|---|---|
| `orchestrator` | AI 经营总管家 | `null`（首字兜底） | 系统默认兜底员工，禁止物理删除 | `TRIAL` / `LITE` / `PRO` / `ENTERPRISE` 内置 |
| `growth_trial` | 体验数字员工 | `null` | 体验版专属引导员工 | `TRIAL` 内置 |
| `acquisition` | 获客官 | `null` | — | `LITE` / `PRO` / `ENTERPRISE` 内置 |
| `geo` | GEO 专员 | `null` | — | `LITE` / `PRO` / `ENTERPRISE` 内置 |
| `wecom_basic` | 企微基础客服 | `null` | — | `LITE` / `PRO` / `ENTERPRISE` 内置 |
| `radar` | 评论截流雷达 | `null` | — | `PRO` / `ENTERPRISE` 内置；`LITE` `tempHireableAgents` |
| `voice_outbound` | AI 外呼专员 | `null` | — | `PRO` / `ENTERPRISE` 内置；`LITE` `tempHireableAgents` |
| `legal` | AI 法务官 | `null` | — | `PRO` / `ENTERPRISE` 内置；`LITE` `tempHireableAgents` |
| `live_host` | 数字人直播场控 | `null` | — | `PRO` / `ENTERPRISE` 内置；`LITE` `tempHireableAgents` |
| `multi_store_brain` | 多店经营大脑 | `null` | — | `PRO` / `ENTERPRISE` 内置；`LITE` `tempHireableAgents` |
| `private_skill` | 销冠私有技能 | `null` | — | `PRO` / `ENTERPRISE` 内置；`LITE` `tempHireableAgents` |

---

## 9. 验收标准（Acceptance Criteria）

### AC-01：HITL 跨实例挂起、释放锁与方案 A+ 并发去重

**关联**：FR-01, BR-01, NFR-01

- **Given**：租户会话正在执行一轮 Run，触发了一个标注为 `L2_INLINE_CONFIRM` 的外部工具（如 `content.publish`）。
- **When**：`hitl-guard` 在 `tools/pre-execute` 拦截该工具调用；随后用户在审批单仍为 `PENDING` 时于同会话继续发送普通提问，并再次触发同一 `actionType` 的高危工具。
- **Then**：
  1. 首次拦截落库 `hitl_approvals`（状态 `PENDING`，`expiresAt ≈ now + 24h`），SSE 下发符合扩展契约的 `hitl_approval` A2UI 卡并以 `turnEndReason=HITL_SUSPENDED` 优雅结束（挂起前推理计为有效消耗，不计入 `wasted_credits`）；会话写锁与租户并发槽立即释放；
  2. 挂起期间同会话普通提问可正常执行不报忙碌；若批准恢复瞬间会话写锁正被普通对话占用，Resume Run 自动进入 `QUEUE_COALESCE` 排队等待；
  3. 再次触发同 `actionType` 时，旧 `PENDING` 审批单自动置为 `CANCELLED`，新审批单成为唯一有效 `PENDING` 单。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-02：行内改稿（`APPROVED_WITH_EDITS`）校验、二次合规复检与 diff 落库

**关联**：FR-02, FR-03, BR-02, BR-03

- **Given**：存在一条由门店运营（`store_operator`，无 `content.publish` 权限）触发并成功挂起的 `PENDING` 状态 L2 内容发布审批单（工具声明了对应 `complianceChannel`）。
- **When**：
  1. 同门店店长（`store_manager`）提交 `APPROVED_WITH_EDITS`，改稿文案中包含 980 `BLOCK` 级绝对禁词；
  2. 店长修改文案消除禁词并勾选 `rememberPreference=true`，再次提交 `APPROVED_WITH_EDITS`。
- **Then**：
  1. `store_operator` 触发该可代批工具时未被 `ToolPlane` 前置 RBAC 直接 403 拦截，而是平滑挂起等待代批；
  2. 首次提交因 DFA 按工具声明渠道复检命中 `BLOCK` 返回 `422` 并附带命中词与改写建议，**审批单状态保持 `PENDING`**，未派发 Resume Run；
  3. 第二次提交通过 Zod 校验与 DFA 复检，审批单更新为 `APPROVED_WITH_EDITS`，落库结构化 `before/after` diff，同步写入一条溯源至该 `approvalId` 的 `STORE` 门店级 L3 偏好记忆，并由可用 `agent-worker` 实例以审批人权限背书与改稿后参数恢复执行工具（审计同时留存发起人与审批人）；
  4. 以相同 `idempotencyKey` 重复提交返回同一成功结果，不重复执行工具。
- **验证方式**：真实 PG + Redis + 980 Compliance 集成测试。

### AC-03：拒绝分流（带原因自动重试 vs 无原因静默结束）与超时清理

**关联**：FR-02, BR-01, BR-02

- **Given**：存在三条 `PENDING` 审批单 A、B、C（其中 C 的 `expiresAt` 已过期）。
- **When**：对 A 提交带 `reason="价格写错，改成 99 元"` 的 `REJECTED`；对 B 提交无原因的 `REJECTED`；对 C 提交 `APPROVED`（或触发 981 定时清扫任务）。
- **Then**：
  1. A 置为 `REJECTED` 并自动派发新 Resume Run，上下文注入拒绝原因触发 Agent 重写；
  2. B 置为 `REJECTED` 且不派发新 Run，静默结束；
  3. C 自动流转为 `EXPIRED`，裁决接口返回 `409`。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-04：渐进授权（5 次原样批准升级建议、显式确认与 L3 永禁降级）

**关联**：FR-04, BR-04

- **Given**：多门店租户下门店 S1 对 `(acquisition, content.publish)`（L2）连续执行审批。
- **When**：门店 S1 第 1~4 次原样 `APPROVED`，第 5 次 `APPROVED_WITH_EDITS`，第 6 次原样 `APPROVED`；随后由门店 S1 店长确认升级为 L1；另测试门店 S1 店长尝试修改门店 S2 渐进授权规则，以及对 `L3_STRONG_APPROVAL` 动作请求降级为 L1。
- **Then**：
  1. 第 5 次改稿通过不累加计数（保持 4），第 6 次原样通过达到 5 次并在裁决回执中返回 `eligibleForUpgradeToAuto: true`；
  2. 在店长未显式确认前，后续同动作仍走 L2 拦截；确认后仅门店 S1 降级为 L1 自动放行（且仅对具备 `content.publish` 权限的角色生效），门店 S2 不受影响；撤回后立即恢复 L2；
  3. 门店 S1 店长操作门店 S2 规则返回 `403`；若中途发生 `REJECTED`，连续计数归零；
  4. 对 `L3_STRONG_APPROVAL` 请求降级 L1 强制返回 `422` 拒绝。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-05：LITE 套餐按次临时雇佣单会话授权与余额不足保护

**关联**：FR-05, BR-05

- **Given**：某 LITE 套餐租户在会话 S1 中调用套餐外可临时雇佣员工 `radar`。
- **When**：
  1. 首次召唤 `radar` 触发 `temp_hire_confirm` 审批卡，租户积分不足时点击批准；
  2. 充值后再次点击批准；
  3. 在同一会话 S1 中发起第 2 轮对话继续调用 `radar`。
- **Then**：
  1. 积分不足时返回 `402` 且审批单保持 `PENDING`；
  2. 充值后批准一次性幂等扣除 `agent.temp_hire` 门禁费并恢复执行 `radar`；
  3. S1 第 2 轮调用 `radar` 直接放行，不再下发临时雇佣确认卡且不重复扣除门禁费；开启新会话 S2 时重新触发确认。
- **验证方式**：真实 PG + Redis + 计费扣分集成测试。

### AC-06：100% 数据驱动数字员工、灰度/回滚、代际保留与套餐实时联动

**关联**：FR-06, FR-07, FR-13, BR-06, BR-07

- **Given**：已执行 11 位官方员工幂等 Seed，且存在在役的 LITE 租户 T1、显式定制了 `enabledAgents`（`_customEnabledAgentsOverride=true`）的企业租户 T2，以及仅定制了合同价格（`_isCustomOverride=true` 但未定制员工列表）的企业租户 T3。
- **When**：
  1. 管理员新建自定义员工 `beauty_advisor`（非原 11 枚举，可选 `icon`）并发布 v1；随后在 985 套餐目录中将 `beauty_advisor` 正向加入 `PLAN_LITE` / `PLAN_PRO` / `PLAN_ENTERPRISE` 的 `payload.enabledAgents`；
  2. T1 创建会话 S1（锁定 v1），随后管理员发布 v2 并将 v2 设为 `PUBLISHED`（或激活 `CANARY` 灰度版），之后回滚至 v1；
  3. 管理员尝试删除 `orchestrator`。
- **Then**：
  1. `beauty_advisor` 通过放宽后的 `AiAgentCodeSchema` 校验，保存后 T1 与仅定制价格的 T3 均实时获得调用权限（`INCLUDED`），而显式定制过员工列表的 T2 保持其定制清单不被覆盖；
  2. S1 在 v2 发布后继续对话仍锁定使用 v1 配置（代际保留，且 `agent_runs.preset_version` 准确记录），新会话 S2 使用 v2；回滚后新会话恢复 v1；
  3. 删除 `orchestrator` 被拒绝并返回明确错误；重复执行 Seed 幂等无重复脏数据。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-07：三层 Skill Plane 覆盖优先级、`locked` 防覆写与按需披露

**关联**：FR-08, BR-08

- **Given**：平台存在 `skill_a`（`locked=true`）与 `skill_b`（`locked=false`），行业层存在 `skill_b`。
- **When**：
  1. 租户店长尝试创建租户级 `skill_a` 与 `skill_b`，门店运营尝试创建租户级 `skill_c`；
  2. Agent Loop 装配上下文并执行推理。
- **Then**：
  1. 租户级覆写 `skill_a` 因平台 `locked=true` 被拒绝；租户级 `skill_b` 创建成功并在解析时覆盖行业/平台版；门店运营无 `agent.config.manage` 权限返回 `403`；
  2. 系统 Prompt 仅注入 Skill 目录摘要（不含全文），模型调用内置 `skill_load` 工具时才按需加载对应生效版本全文；超过长度上限的私有 Skill 创建被拒绝。
- **验证方式**：真实 PG + Redis 集成测试。

### AC-08：L3 偏好记忆双作用域权限、Token 预算裁剪与层 3 缓存前缀稳定

**关联**：FR-09, BR-09

- **Given**：租户配置了多条 `TENANT` 品牌级与 `STORE` 门店级偏好记忆（总长度超过 1000 Tokens），并存在已禁用条目。
- **When**：门店店长尝试写 `TENANT` 品牌级记忆；随后该门店连续发起两轮对话，Context Builder 装配 Prompt。
- **Then**：
  1. 店长写 `TENANT` 级记忆被拒绝返回 `403`（仅可写本门店 `STORE` 级，老板可写两级）；
  2. 已禁用记忆不注入；有效记忆按“当前门店 > 品牌级”、静态 `weight` 降序与 `id` 升序确定性排序并严格裁剪在 1000 Tokens 预算内；
  3. 偏好记忆注入 972 层 3 `memorySlotSummary` 静态快照槽位（不含时间戳或动态衰减分值），连续两轮对话的 `stablePrefixHash` 保持 100% 一致；
  4. 跨租户读取/修改记忆被显式 `tenantId` 守卫与 PG `FORCE RLS` 双重阻断。
- **验证方式**：真实 PG + Context Builder 单元测试与集成测试。

### AC-09：COS 时间轴回放脱敏、Fork 沙箱 Dry-Run 隔离、4 维观测与 Kill Switch

**关联**：FR-10, FR-11, FR-12, BR-10, BR-11, BR-12, NFR-02, NFR-03

- **Given**：线上存在已归档 COS `JSONL.zstd` 的商家会话 S1（含敏感手机号与写外部工具调用）以及正在运行的活跃 Run R1。
- **When**：
  1. 管理员调用回放 API 查看 S1 时间轴，并在第 2 步发起 Fork 沙箱复现；
  2. 管理员查询 30 天内与 31 天跨度的 4 维观测聚合 API；
  3. 管理员对 R1 触发单 Run Kill Switch，并对目标租户开启 Redis 实时熔断。
- **Then**：
  1. 回放时间轴完整还原事件且手机号等敏感信息已脱敏；Fork 沙箱强制 `dryRun=true`（写类工具被拦截返回模拟结果，不真实外发）、模型计费归属 `PLATFORM_TENANT_ID`、商家端会话列表不可见沙箱记录；
  2. 30 天内观测聚合准确返回 4 维指标，超过 30 天返回 `422`；
  3. R1 在 ≤ 2 秒内中止并落库 `status='ABORTED'`、`turnEndReason='ADMIN_KILLED'`；租户熔断开启后新请求立即返回 `503 AGENT_CIRCUIT_OPEN`，解除后恢复正常。
- **验证方式**：真实 PG + Redis + COS Mock/真机集成测试与 `pnpm check:constraints`。

---

## 待确认事项

无（所有关键业务规则与边界已在 2026-12-09 需求对齐中确认完毕；技术实现细节如表索引设计、COS 归档结构与 Resume 内部协议留待 `TECH_DESIGN` 阶段细化）。

---

## 变更记录（维护时）

| 日期 | 变更及依据 | 影响的编号/范围 |
|---|---|---|
| 2026-12-09 | 初版创建：基于 `BRIEF.md`、`context/_INDEX.md`、972 基线与 2026-12-09 业务规则对齐编写完整标准版 PRD | 全文（FR-01~FR-13、BR-01~BR-12、NFR-01~NFR-03、AC-01~AC-09） |
| 2026-12-09 | PRD 审查修订：修复 3 项 P0（`ToolPlane` 跨角色代批放行与权限背书、A2UI `hitl_approval`/`temp_hire_confirm` 契约扩展、L3 记忆沿用 972 层 3 静态快照保持缓存稳定）、4 项 P1（渐进授权与记忆门店级权限隔离、企业版 `_customEnabledAgentsOverride` 精准区分、`agent_skills` 统一 `PLATFORM_TENANT_ID` + `FORCE RLS`、并行工具/写锁排队/按渠道合规复检边界）及 4 项 P2（`agent_runs.preset_version` 冗余、消耗归属口径、确定性灰度分桶、`OfficialAiAgentCode` 类型分离） | BF-01/03、FR-01~09/11/13、BR-01~09/11/12、AC-01/02/04/06/08 |
| 2026-12-10 | 第 4 轮基线对齐（DR-15）：同步刷新 `packages/dsh-plugins`、`DSH ctx.skills`、`five-layer-assembler` 等旧术语为 972 独立多租户 `@lingshu/agent-runtime`、`SkillCatalogPort` + `skill_load` 与 `core/context.ts` | §1、FR-08/09、§5、§7、§8 RES-07/08、AC-07 |
