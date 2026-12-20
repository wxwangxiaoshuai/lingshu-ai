# PRD：P05 统一报价与计费快照

> 状态：草案（待评审） | 负责人：wangxing | Profile：standard | 风险级别：L4（积分扣费与审批计费契约）

[返回需求简报](../BRIEF.md)

## 1. 背景与目标（Why）

- **背景/痛点**：
  1. **审批报价与实扣割裂，缺乏版本与成本快照（D1）**：当前临时雇佣链路中，Worker 侧 [plan-policy.ts](../../../apps/agent-worker/src/plan-policy.ts) 与 [db-hitl-gate.ts](../../../packages/agent-runtime/src/adapters/db-hitl-gate.ts) 在生成审批卡时读取价格，但仅将数字拼入摘要文案和卡片展示，未将结构化报价版本、成本快照及有效期持久化到审批记录；读价失败或规则停用时静默回退 `50` 积分。用户确认时，API 侧 [agent-hitl.service.ts](../../../apps/api/src/modules/agent/agent-hitl.service.ts) 重新查价，若期间发生调价会造成“展示 20 分、实扣 50 分”的静默多扣；若规则停用或查询失败，更会静默按 `50 分、成本 0` 代扣，无法核对用户授权且污染成本核算。
  2. **审批前缺少只读余额预检（违背逾额预检最前置铁律）**：余额不足时仍先创建审批单并弹出确认卡，待用户点击确认才报 402，造成二次打断并产生无效审批单。
  3. **套餐员工准入规则存在双份拷贝与 fail-open 隐患（D2）**：Worker 侧 `loadWorkerPlanAgentPolicy` 与 API 侧 `loadPlanAgentPolicy` 函数体完全重复，且 `db-hitl-gate.ts` 在读取失败时 `.catch(() => undefined)` 回落默认池，可能放大员工访问权限。
- **目标**：
  1. 在公共层建立统一的**报价与计费快照契约与纯函数核算能力**，明确区分固定价（`FIXED_PRICE`）、预估价（`USAGE_ESTIMATE`）与动态用量（`DYNAMIC_USAGE`），统一报价版本、有效期、预检与结算依据。
  2. 以**临时雇佣审批扣费**为唯一试点落地全链路闭环：采用**有效期内限时锁价**策略、审批前只读余额预检最前置、彻底移除 50 分硬编码兜底、旧缺快照审批单严格拒检，并顺带收口 D2 套餐策略单源化与 fail-closed。
  3. 同步交付公共接口说明、正反例回归证据、自动化静态门禁与第三阶段剩余业务迁移清单。
- **风险定级与不可破坏的业务不变量（L4）**：
  - **风险级别**：L4（涉及积分扣费、计费账本与审批授权依据）。
  - **不可破坏条件**：
    - 金额与积分全链路严格使用非负整数，禁止浮点误差；
    - 禁止透支（`allowOverdraft: false`），余额只读预检必须先于审批建单；
    - 未知价格、规则停用或缺少有效报价快照时，严禁使用默认数（如 50 分）代扣；
    - 固定价有效期内实扣积分与成本快照必须与用户确认的锁定报价 100% 一致；
    - 并发确认同一审批单至多扣费一次、会话放行一次；
    - 保留 `PLATFORM_TENANT_ID` 平台试跑零扣费豁免及原有角色权限边界。

## 2. 用户与场景（Who / When）

| 用户故事 ID | 目标用户 | 触发场景 | 用户故事：作为…我希望…以便… | 关联需求 |
|---|---|---|---|---|
| US-01 | 商家（老板/店长/运营） | LITE 等套餐调用需按次临时雇佣的数字员工 | 作为商家用户，我希望在弹出确认卡前先检查积分余额，并在确认卡有效期内按看到的明确积分扣费，避免中途调价被静默多扣或先点确认再被告知余额不足。 | FR-01, FR-02, FR-03, FR-04 |
| US-02 | 商家（老板/店长/运营） | 报价过期、旧审批单缺少报价依据或定价规则异常 | 作为商家用户，我希望在报价过期、规则缺失或历史审批单无报价快照时系统明确拒绝扣费并提示重新发起，而不是盲扣默认积分。 | FR-02, FR-04 |
| US-03 | 平台运营/财务 | 后台调整 `agent.temp_hire` 价格或核对毛利账本 | 作为平台运营，我希望调价不影响已发出且在有效期内的确认单，且每笔扣费都能按 `rateCardVersion` 精确回溯锁定成本与收费依据。 | FR-01, FR-04 |
| US-04 | 平台研发/测试 | 平台沙箱试跑与后续业务迁移接入 | 作为平台研发，我希望平台试跑继续零扣费豁免，且所有业务有统一报价契约、套餐策略单源入口与静态门禁防止再次出现硬编码回退价。 | FR-05, FR-06, FR-07 |

## 3. 总体业务流程

### BF-01：临时雇佣审批前报价生成与余额最前置预检

**参与者与起止**：商家用户在工作台触发非套餐内置数字员工 → `agent-worker` 执行入口门禁 `evaluateBeforeRun` → 放行、余额不足拦截、报价异常报错或挂起等待审批。

```mermaid
flowchart TD
    A[触发数字员工执行] --> B{是否为平台试跑 PLATFORM_TENANT_ID}
    B -->|是| Z1[直接放行 ALLOW，零扣费]
    B -->|否| C[经公共入口读取套餐员工策略]
    C -->|读取失败| E1[Fail-Closed 抛错拒绝，不回落默认池]
    C -->|读取成功| D{checkAgentAccess 判定}
    D -->|INCLUDED| Z1
    D -->|DENIED| E2[403 拒绝调用]
    D -->|TEMP_HIRE_ALLOWED| F{本会话已临时雇佣该员工?}
    F -->|是| Z1
    F -->|否| G[调用统一报价服务生成 FIXED_PRICE 报价快照]
    G -->|规则停用/缺失/非固定价/读价失败| E3[Fail-Closed 抛错拒绝，禁止 50 分兜底]
    G -->|报价成功| H[只读余额预检：availablePoints >= quotedPoints?]
    H -->|不足| E4[拦截不建审批单，按角色权限返回余额不足引导]
    H -->|充足| I[写入 hitl_approvals 含结构化 billingQuote 快照]
    I --> J[推送 temp_hire_confirm 确认卡并挂起]
```

**流程说明**：严格遵循「平台豁免 → 权益准入（fail-closed）→ 会话复用检查 → 统一报价生成 → 只读余额最前置预检 → 落审批单」顺序（对应 FR-02、FR-03、FR-05、FR-06、BR-01~BR-05）。

### BF-02：临时雇佣审批确认与有效期内锁价结算

**参与者与起止**：商家用户点击审批确认（`APPROVED`）→ `api` `agent-hitl.service.decideApproval` → 锁价扣费并写入会话放行记录，或拦截报错保持不扣费。

```mermaid
flowchart TD
    A[收到审批确认请求 APPROVED] --> B[获取审批级分布式锁 + 租约心跳校验]
    B --> C[校验审批存在/PENDING/未过期/权限]
    C --> D{是否为平台试跑?}
    D -->|是| K[状态流转 APPROVED，跳过扣费]
    D -->|否| E[解析 originalArgs.billingQuote 结构化快照]
    E -->|缺失或结构非法（含上线前旧单）| F1[422 严格拒绝：缺少报价依据，请重新发起]
    E -->|有效| G{报价是否过期 now > expiresAt?}
    G -->|已过期| F2[422 严格拒绝：报价已过期，请重新发起]
    G -->|未过期| H[核验 meterKey + rateCardVersion 历史快照一致且定价完整]
    H -->|版本快照不存在或摘要不一致| F3[422 严格拒绝：报价依据不可核验，禁止默认代扣]
    H -->|核验通过| I[按锁定 quotedPoints + costCnyMicros 幂等直扣]
    I -->|402 余额不足| F4[保持 PENDING，不放行，提示余额不足]
    I -->|扣费成功或幂等重放| J[同事务 transitionFromPending + appendTempHiredAgent]
    J --> L[返回确认结果并唤醒挂起 Turn]
```

**流程说明**：确认阶段不再按最新价覆盖已锁报价，而是按锁定快照与不可变历史版本核验后单次幂等直扣（对应 FR-04、FR-06、BR-06~BR-08）。

## 4. 功能需求（What）

### 4.1 新增需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-01 | 业务层需要为计费操作生成报价、执行预检或验证结算依据 | `meterKey`、定价模式（`FIXED_PRICE` / `USAGE_ESTIMATE` / `DYNAMIC_USAGE`）、用量参数（按需）、`planCode`（按需）、报价有效期 TTL、当前时间 `now` | 在 `@lingshu/shared` 与 `@lingshu/billing` 建立统一报价快照 Schema 与纯函数构建/校验能力；在 `@lingshu/core-domains` 提供 `BillingQuoteService` 读取生效规则与历史版本快照，生成含 `quoteVersion`、`meterKey`、`rateCardVersion`、`pricingMode`、`quotedPoints`、`costCnyMicros`、`quotedAt`、`expiresAt`、`ruleSnapshot` 及校验摘要的不可变报价快照；区分固定价（可锁价直扣）、预估价（用于预检/预冻结）与动态用量（按实算结算）。 | 标准化 `BillingQuoteSnapshot` 对象及对应校验结果（`VALID` / `EXPIRED` / `VERSION_MISMATCH` / `INVALID_SNAPSHOT`）。 | 无 |
| FR-07 | 公共报价能力落地后，防止回归并规划第三阶段迁移 | 全仓代码与历史债务清单 | 1. 交付公共接口职责说明、正确调用示例与禁止反例文档；2. 在 `pnpm check:constraints` 新增静态门禁规则，拦截临时雇佣链路中硬编码回退价格或绕过公共报价服务的写法；3. 形成第三阶段剩余迁移清单（其余审批卡、工具预检、D22 其余余额不足卡等）。 | 门禁检查项、设计/使用文档与剩余迁移清单。 | FR-01, FR-05 |

### 4.2 变更需求

| 需求编号 | 触发条件 | 输入 | 预期行为 | 输出/结果 | 关联需求编号 |
|---|---|---|---|---|---|
| FR-02 | `agent-worker` 执行临时雇佣入口门禁 `createDbTempHireGateAdapter.evaluateBeforeRun` | `TenantContext`、`sessionId`、`runId`、`turnId`、`agentCode` | 原行为：查 `agent.temp_hire` 失败/停用时回落 `50` 积分，仅在摘要与卡片填数字，不落结构化报价。<br>本次行为：改调统一报价服务为 `agent.temp_hire` 生成 `FIXED_PRICE` 报价快照；若规则不存在、已停用、读价失败或配置不支持固定价，**立即 fail-closed 报错拒绝**（彻底移除 `50` 分兜底）；成功时将完整 `billingQuote` 快照写入 `hitl_approvals.originalArgs.billingQuote`，卡片与摘要中的积分数严格取自 `billingQuote.quotedPoints`。 | 审批单 `originalArgs.billingQuote` 持久化完整报价快照；报价异常时不创建审批单。 | FR-01 |
| FR-03 | 临时雇佣入口门禁报价成功后、创建审批单之前 | `TenantContext`、`billingQuote.quotedPoints`、租户实时可用余额 | 原行为：不校验余额直接建审批单并推确认卡，用户确认时才报 402。<br>本次行为：在建审批单前通过 `creditQueryPort` 执行**只读余额预检**；当 `availablePoints < billingQuote.quotedPoints` 时，**直接拦截不创建审批单**，向上游返回带明确 `requiredPoints = billingQuote.quotedPoints`（非 0）与 `availablePoints` 的余额不足结果；若推送 `credit_insufficient` 卡片，严格按角色充值权限决定是否附带充值引导（延续既有权限规则，绝不用 0 表达未知估价）。 | 余额不足时零审批单残留，用户即时获知准确缺口并获得合规恢复引导。 | FR-01, FR-02 |
| FR-04 | 用户在审批中心或工作台对 `agent.temp_hire` 审批单提交 `APPROVED` | `approvalId`、`TenantContext`、`idempotencyKey` | 原行为：重新查 `agent.temp_hire` 最新规则，失败/停用回退 `50 分、成本 0` 并直接扣费。<br>本次行为：1. 严格解析 `approval.originalArgs.billingQuote`，缺失（含 938 上线前旧审批单）或格式非法时直接返回 422 拒绝（「审批单已过期或缺少报价依据，请重新发起」）；2. 校验 `now <= billingQuote.expiresAt`，过期直接返回 422 拒绝；3. 按 `(meterKey, rateCardVersion)` 核验不可变版本快照与 `quotedPoints`/`costCnyMicros` 一致性（不因后台调价或新版本变更而改变已锁价格，若历史版本快照缺失/损坏则 fail-closed 拒绝）；4. 严格按 `billingQuote.quotedPoints` 与 `billingQuote.costCnyMicros` 调用 `creditService.consumeDirect`（`allowOverdraft: false`、`idempotencyKey: hitl_temp_hire:{approval.id}`）。 | 有效期内按锁定报价精确扣费（含真实成本快照与 `rateCardVersion` 溯源）；异常或旧单零扣费、零放行。 | FR-01, FR-02 |
| FR-05 | Worker 或 API 需要解析套餐内置/可临时雇佣数字员工名单（D2 收口） | `db`、`planCode` | 原行为：`apps/agent-worker/src/plan-policy.ts` 与 `apps/api/src/modules/agent/agent-preset.service.ts` 各维护一份完全一致的 `loadPlanAgentPolicy`；且 `db-hitl-gate.ts` 对读取失败 `.catch(() => undefined)` 回落默认池。<br>本次行为：下沉唯一 `loadPlanAgentPolicy` 至 `@lingshu/core-domains`，两端统一复用并删除重复实现；读取数据库策略失败时 **fail-closed 抛出错误**，严禁静默回落 `undefined` 或默认池扩大权限；保留空名单、未配置与 `customEnabledAgentsOverride` 既有语义。 | 单一真源，API 与 Worker 权益判定 100% 一致，读失败不放大权限。 | 无 |
| FR-06 | 平台试跑或并发点击确认临时雇佣审批 | `PLATFORM_TENANT_ID` 上下文 / 同审批单并发 `decideApproval` 请求 | 保留 `PLATFORM_TENANT_ID` 在入口门禁与审批确认双侧的零扣费豁免；保留原有 `workspace.chat` 权限校验、`allowOverdraft: false` 与分布式锁 + 幂等键 + `transitionFromPending` 并发防双扣机制。 | 平台试跑零扣费；并发确认至多扣一次、放行一次。 | FR-02, FR-04 |

## 5. 业务规则与约束（Rules）

| 规则 ID | 业务规则、状态流转、权限或数据约束 | 关联需求 |
|---|---|---|
| BR-01 | **整数精确原则**：报价积分 `quotedPoints` 必须为非负安全整数，成本 `costCnyMicros` 必须为非负安全整数（微元），严禁浮点数运算。 | FR-01 |
| BR-02 | **三类定价模式语义**：`FIXED_PRICE`（固定价，可在有效期内锁价直扣）、`USAGE_ESTIMATE`（预估价，用于审批前预检或 `estimateAndHold` 保守预冻结，终态仍以实耗为准）、`DYNAMIC_USAGE`（动态用量，报价仅作费率版本参考，按实耗多退少补）。本次试点 `agent.temp_hire` 属于 `FIXED_PRICE`。 | FR-01, FR-02 |
| BR-03 | **禁止默认价兜底**：报价生成与确认结算链路中，彻底禁止任何 `?? 50`、`catch(() => 50)`、`let unitPoints = 50` 形式的硬编码回退价。规则停用、不存在、读价失败或非 `FIXED_POINTS` 时一律 fail-closed 报错。 | FR-02, FR-04 |
| BR-04 | **逾额预检最前置**：临时雇佣门禁必须在创建 `hitl_approvals` 之前完成只读余额预检；预检失败时不得落库审批单，也不得预冻结积分。 | FR-03 |
| BR-05 | **限时锁价与有效期边界**：临时雇佣固定价报价有效期默认与审批有效期一致（或不超过审批 `expiresAt`，由统一常量定义，取 `min(quoteExpiresAt, approval.expiresAt)`）；在有效期内且历史版本快照 `pricing_meter_versions(meterKey, rateCardVersion)` 可核验时，按锁定报价结算；即使期间管理员将规则从 20 分调至 50 分或停用后续新单，已生效且未过期的锁定报价仍按 20 分结算；一旦过期，拒绝确认并引导重新发起。 | FR-02, FR-04 |
| BR-06 | **旧审批单严格拒检**：938 上线前已存在的 `PENDING` 临时雇佣审批单因 `originalArgs.billingQuote` 缺失，确认时一律返回 422 拒绝（提示「审批单已过期或缺少报价依据，请重新发起」），严禁兼容盲扣。 | FR-04 |
| BR-07 | **余额变化保护与幂等**：审批单创建后至确认前若租户余额被其他业务消耗至不足，确认时 `consumeDirect(allowOverdraft: false)` 返回 402，审批单保持 `PENDING`，会话不追加 `tempHiredAgents`，待充值后在有效期内可再次确认（同一 `approvalId` 复用幂等键 `hitl_temp_hire:{approval.id}`）。 | FR-04, FR-06 |
| BR-08 | **D2 套餐策略 fail-closed**：套餐员工名单读取异常时必须向上报错阻断执行，不得回退 `undefined` 触发默认池放行；`tempHireableAgents` 显式为空数组 `[]` 时表示不允许临时雇佣任何员工，不得被当成“未配置”而回落默认列表。 | FR-05 |
| BR-09 | **零新增物理表与多租户隔离**：本 Feature 不新增物理表，复用 `pricing_meters` / `pricing_meter_versions` / `hitl_approvals.original_args` / `credit_ledger_entries`；所有租户侧查询与写操作强制显式传 `tenantId: TenantId` 与 `TenantTx`，平台级计价规则/版本快照与套餐目录读取沿用 `catalog-pricing` 平台级只读通道（`withPlatformAdminTransaction` 或 `CatalogPricingStorePort`）。 | FR-01~FR-05 |

| 非功能 ID | 性能、可靠性、安全或可访问性要求 | 适用条件与验证口径 |
|---|---|---|
| NFR-01 | **无状态与真实中间件验证**：报价生成与核验严格无状态，依赖 PG 与 Redis 真机中间件，禁止引入内存版假库；真机集成测试执行后必须彻底清理全部测试数据与缓存（零残留）。 | 本地真机 PG 16 + Redis 7 集成测试验证 |
| NFR-02 | **可观测与脱敏**：报价失败、余额前置拦截、报价过期/缺快照拒检、锁价核验等关键分支必须输出结构化日志（含 `traceId`、`tenantId`、`meterKey`、`rateCardVersion`、`quotedPoints`），严禁打印密钥或敏感原文。 | 代码评审与日志断言检查 |
| NFR-03 | **零 UI 视觉回归**：不修改 `@lingshu/ui` 与 `apps/web-*` 页面布局及组件契约，完全兼容现有 `temp_hire_confirm` 与 `credit_insufficient` A2UI 卡片。 | 契约单测与 `pnpm check:constraints` 验证 |

## 6. 范围与边界（Scope）

- **包含**：
  - 统一报价快照契约与纯函数核算/校验引擎（FR-01）；
  - 临时雇佣审批扣费全链路试点改造：锁价生成、只读余额前置预检、有效期内锁价结算、旧单拒检、并发幂等与平台试跑豁免（FR-02、FR-03、FR-04、FR-06）；
  - D2 套餐员工策略单源收口与 fail-closed（FR-05）；
  - 公共接口文档、正反例回归测试、静态防回归门禁与第三阶段剩余迁移清单（FR-07）。
- **不包含**：
  - 不修改套餐定价策略、套餐目录及原有权限模型；
  - 不批量迁移其他审批卡（如通用工具 HITL、媒资确认卡）及其他非临时雇佣链路的 `credit_insufficient` 卡（均列入剩余迁移清单，留至第三阶段）；
  - 不新增前端页面、不改动前端 UI 组件样式或布局。
- **依赖**：
  - 前置依赖 P04（943 真实中间件测试基建）与 P02（941 统一幂等键与任务身份），均已交付；
  - 依赖 985 计价表 `pricing_meters` 与不可变历史快照表 `pricing_meter_versions`。

## 7. 验收标准（Acceptance Criteria）

### AC-01：固定价有效期内限时锁价与调价不静默多扣（D1 核心反例）

**关联**：FR-01, FR-02, FR-04, BR-01, BR-05

- **Given**：`agent.temp_hire` 当前生效规则 v1 为 20 积分、单位成本 2000 微元；LITE 租户余额 100 积分。
- **When**：用户触发需临时雇佣的数字员工生成审批单（展示 20 积分，落库 `billingQuote` 快照 v1）；随后管理端将 `agent.temp_hire` 调价为 v2（50 积分、成本 5000 微元）；在报价有效期内用户确认审批。
- **Then**：确认成功；账本实扣 **20 积分**（非 50）、记录成本 **2000 微元**、`rateCardVersion = 1`；审批单状态为 `APPROVED`；会话 `tempHiredAgents` 登记该员工一次。
- **验证方式**：本地真机 PG + Redis 集成测试（核查 `hitl_approvals`、`credit_ledger_entries`、`agent_sessions` 与清理结果）。

### AC-02：报价过期后确认拦截

**关联**：FR-01, FR-04, BR-05

- **Given**：已创建包含 `billingQuote` 的临时雇佣审批单，且 `billingQuote.expiresAt` 已过（即使审批单自身尚未被定时扫过期）。
- **When**：用户提交 `APPROVED` 确认。
- **Then**：接口返回 422（明确错误码与提示重新发起）；零扣费；`credit_ledger_entries` 无新增记录；会话 `tempHiredAgents` 未新增。
- **验证方式**：单测 + 真机 PG + Redis 集成测试。

### AC-03：规则停用或读价失败时的 fail-closed 行为（禁止 50 分代扣）

**关联**：FR-02, FR-04, BR-03, BR-05

- **Given**：场景 A：`agent.temp_hire` 规则处于 `INACTIVE` 或读取异常；场景 B：报价在 v1 生效时已生成并落库有效锁价快照，随后规则被停用，但 v1 历史版本快照完好；场景 C：已落库报价引用的历史版本快照被篡改或缺失。
- **When**：场景 A 触发临时雇佣入口门禁；场景 B 在有效期内确认审批；场景 C 在有效期内确认审批。
- **Then**：场景 A 入口门禁直接报错拒绝，不创建审批单、不按 50 分展示；场景 B 在有效期内按已锁定的 v1 快照精确扣费并放行；场景 C 核验失败返回 422，零扣费、零放行。
- **验证方式**：单测 + 真机 PG + Redis 集成测试。

### AC-04：审批前只读余额预检最前置（不建无效审批单、不误报差 0）

**关联**：FR-03, BR-04

- **Given**：`agent.temp_hire` 当前生效价为 20 积分；LITE 租户可用余额为 10 积分。
- **When**：用户触发需临时雇佣的数字员工执行（分别覆盖有充值权限角色与无充值权限角色）。
- **Then**：入口门禁直接拦截，**不创建** `hitl_approvals` 记录、不产生 `credit_holds`；返回的余额不足信息中 `requiredPoints = 20`、`availablePoints = 10`（绝不为 0）；仅对有充值权限角色提供充值卡片/引导。
- **验证方式**：单测 + 真机 PG + Redis 集成测试。

### AC-05：审批建单后余额变化导致确认时不足

**关联**：FR-04, BR-07

- **Given**：建单时租户余额 30 积分（≥ 报价 20 积分），审批单创建成功；确认前余额被其他业务消耗至 10 积分。
- **When**：用户点击确认审批。
- **Then**：接口返回 402 余额不足（禁止透支）；审批单仍保持 `PENDING`；零扣费、会话未放行。租户补充余额后，在有效期内再次确认可成功扣费 20 积分并放行。
- **验证方式**：真机 PG + Redis 集成测试。

### AC-06：938 上线前旧审批单缺少结构化报价快照拦截

**关联**：FR-04, BR-06

- **Given**：数据库中存在一条 `PENDING` 状态的 `agent.temp_hire` 审批单，其 `originalArgs` 不含 `billingQuote` 字段（模拟上线前存量旧单）。
- **When**：用户提交 `APPROVED` 确认。
- **Then**：接口返回 422（提示「审批单已过期或缺少报价依据，请重新发起」）；零扣费、不按 50 分代扣、会话未放行。
- **验证方式**：真机 PG + Redis 集成测试。

### AC-07：并发确认同一审批单只扣一次、只放行一次

**关联**：FR-06, BR-07

- **Given**：有效临时雇佣审批单处于 `PENDING`，租户余额充足。
- **When**：并发发起多次相同或不同 `idempotencyKey` 的 `APPROVED` 确认请求。
- **Then**：最多成功扣费 1 次，`credit_ledger_entries` 中对应 `hitl_temp_hire:{approval.id}` 仅 1 条扣费记录；`agent_sessions.temp_hired_agents` 仅登记该员工 1 次；其余并发请求返回幂等成功或 409 状态已变更。
- **验证方式**：真机 PG + Redis 并发集成测试。

### AC-08：保留平台试跑零扣费豁免

**关联**：FR-06

- **Given**：请求上下文为 `PLATFORM_TENANT_ID`。
- **When**：触发需临时雇佣的数字员工或确认平台试跑审批。
- **Then**：入口直接放行、确认跳过扣费，不产生任何账本扣费记录。
- **验证方式**：单测 + 真机集成测试。

### AC-09：D2 套餐员工策略单源化与 fail-closed

**关联**：FR-05, BR-08

- **Given**：分别构造套餐配置含空 `tempHireableAgents: []`、未配置 `tempHireableAgents`、租户定制覆写 `customEnabledAgentsOverride` 以及底层 DB 查询异常 4 种场景。
- **When**：API 与 Worker 通过共享策略入口判定员工访问权限。
- **Then**：两端结果 100% 一致；空数组不被回落为默认池；底层读失败时抛出错误阻断执行，不回落默认池扩大权限。
- **验证方式**：单测 + 静态检查确认无重复 `loadWorkerPlanAgentPolicy`。

### AC-10：工程交付物、自动化门禁与真机零残留

**关联**：FR-07, NFR-01, NFR-03

- **Given**：全部代码与测试开发完成。
- **When**：运行 `pnpm check:constraints`、受影响包 `typecheck`、单测及真机 PG + Redis 集成测试。
- **Then**：静态门禁通过（含新增防硬编码兜底价规则）；所有单测与真机集成测试全绿；测试结束后 PG 与 Redis 中零测试数据残留；剩余迁移清单已归档。
- **验证方式**：命令执行输出与数据库/缓存清理核验记录。

## 待确认事项

无（核心业务决策已于 2026-12-20 Stage 0 确认：采用有效期内限时锁价、旧审批严格拒检、同步收口 D2 与临雇余额前置预检）。
