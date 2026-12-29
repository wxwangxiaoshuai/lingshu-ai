# 内置数字员工精修、原生能力装配与入口收口 技术方案

> Feature：907 | 有效需求来源：[PRD.md](../spec/PRD.md)（2026-12-29 首轮审查定稿版） | Profile：`standard` | 模板：[TECH_DESIGN.tmpl.md](../../_templates/TECH_DESIGN.tmpl.md) | 代码基线：`main@169c1a1a` | 状态：已按首轮评审（P0-1~P0-3 / P1-1~P1-5 / P2-1~P2-3）修订，待复评

[返回需求简报](../BRIEF.md) · [查看首轮评审报告](../review/design_review.md)

## 需求依据与验收

本技术方案严格对齐 [PRD.md](../spec/PRD.md) 的全部功能需求（FR-01~FR-10）、业务规则（BR-01~BR-08）、非功能要求（NFR-01~NFR-04）与验收标准（AC-01~AC-09）：

- **必做范围**：
  1. 7 位核心实战员工（`orchestrator`、`acquisition`、`geo`、`wecom_basic`、`radar`、`private_skill`、`multi_store_brain`）的统一 6 段式生产级提示词重写与岗位命名/定位统一；`legal` 保持基础形态不破坏（FR-01 / AC-01）。
  2. 解除 `engine-prepare.ts` 仅 `orchestrator` 可挂载 `systemPackRegistry` 的硬限制，实现 18 个原生能力包按岗声明式装配与 Runtime 双端（Turn 初始化 + 跨 Worker 恢复）强制只读/子能力剪枝，同步收口 `geo` 历史重复手写工具（FR-02 / AC-02）。
  3. 打造「AI 销冠教练（`private_skill`）」四步赋能闭环（话术萃取、异议攻防、聊单救急、同工作台连续多轮实战对练含多轮续态防漂移）与 L2 确认卡资产反哺（FR-03 / AC-03）。
  4. 「经营分析大脑（`multi_store_brain`）」单店/多店自适应经营分析（FR-04 / AC-04）。
  5. 重写 7 位精修员工对应的 26 个通用生产级官方技能（加 `legal` 保留 3 个共 29 个启用态官方技能），落库 `requiredSystemPacks` 支撑 `skill_load` 联动解锁（FR-05 / AC-05）。
  6. 建立官方员工 Preset（含主表状态/元信息人工改写保护）、官方技能与数据库 `catalog_skus`（含 Redis 缓存主动失效）的 Zero-Overwrite 幂等平滑升级机制（FR-06 / AC-06）。
  7. 全套餐（`TRIAL`/`LITE`/`PRO`/`ENTERPRISE`）放开全部 8 位正式员工、关闭 `allowTempHire` 临时雇佣心智噪音并统一“积分”口径；彻底退役 `growth_trial` 且保障历史会话回放宽容降级（FR-07、FR-08 / AC-07）。
  8. 入口级隐藏 `live_host`、`voice_outbound`（含商家端一级导航「直播与外呼 `/reach`」）与商家端 KYB 企业认证（直访 `/settings/kyb`、`/reach` 显式重定向至 `/workbench`，移除 `settings_kyb` 深链与 `sys-nav` 引导文案），保留底层表、`/kyb/verification-check` 探测接口与管理端历史只读审核能力（FR-09、FR-10 / AC-08）。
  9. 工程门禁（`pnpm check:constraints` 30/30 + T1/T2 + U1–U8）、`web-design-guidelines` 离线逐行审计与真机 PG + Redis 集成测试全绿且零残留（NFR-01~NFR-04 / AC-09）。
- **不做范围**：`legal` 深度法务工作台（905）、11 个官方行业知识库与八大行业技能（906）、连接器模板重设计（904）、新增多员工独立聊天窗口、物理删除 `live_host`/`voice_outbound`/KYB 底层表与后端服务。

---

## 1. 方案概述

### 1.1 设计目标和设计原则

1. **MVP 零建表、零物理迁移**：复用 `agent_preset_versions.harnessPolicy` JSONB 承载岗位能力包装配清单，复用既有 `systemPackRegistry`、`toolGovernanceRegistry`、`sys_agent_ops` / `sys_memory` / `sys_kb` L2 审批卡，不新增任何物理表或数据库列。
2. **安全与剪枝硬强制**：专项员工的“只读”或“子能力白名单”约束由 `SystemCapabilityPackRegistry` 在 **Turn 准备（`pruneForContext`）** 与 **跨 Worker HITL 恢复（`resolveToolForContext` 双桶合并查找 + 版本锁透传）** 双端硬强制过滤，严禁仅靠提示词口头约束（BR-01 / BR-02）。
3. **单一总管家 Hub + 零双倍推理多轮对练**：常规专项任务由总管家 `delegate_to_agent` 派发；「新人实战对练」在单一工作台会话内直接加载 `sales_newbie_roleplay` 技能多轮直驱，并基于 `loadedEvents` 扫描注入轻量续态尾注，兼顾低延迟不翻倍扣分与压缩后不漂移。
4. **Zero-Overwrite 与严格幂等**：官方员工（含版本与主表状态/元信息双层保护）、官方技能与套餐 SKU 的平滑升级严格校验系统种子维护状态与一次性隐藏标记，绝不覆盖管理端人工定制、人工停用/重启或软删记录；连续执行两次种子脚本，第二次变更数为 0，且变更后主动失效 Redis 套餐热缓存（BR-07 / NFR-03）。
5. **UI 视觉与零原生控件合规**：遵循 `lingshu-ui-ux`（V4 明亮科技蓝、零紫色、业务层零原生表单控件、可读名称为主、无新增抽屉），所有前端改动纳入 `web-design-guidelines` 离线逐行审计与 `pnpm check:constraints`（U1–U8）。

### 1.2 整体架构

```mermaid
flowchart TB
    subgraph Shared["packages/shared & packages/billing (SSOT)"]
        S1["agent-preset.ts & agent.ts & system-capability-pack.ts<br/>AgentSystemPackBindingSchema + resolveHarnessRunPolicy 保留透传"]
        S2["ACTIVE_OFFICIAL_AI_AGENT_CODES (8位)<br/>HIDDEN_OFFICIAL_AI_AGENT_CODES (2位)<br/>RETIRED_AGENT_DISPLAY_FALLBACK"]
        S3["PLAN_CATALOG / DEFAULT_CATALOG_SKUS<br/>全套餐8员(enabledAgents+features) + tempHireableAgents=[] + allowTempHire=false"]
        S4["MERCHANT_DEEP_LINK_REGISTRY<br/>移除 settings_kyb"]
    end

    subgraph Seed["packages/db & apps/api (Zero-Overwrite 平滑升级 + 缓存失效)"]
        D1["agent-presets.seed.ts<br/>7核心精修 + 退役growth_trial + 一次性标记停用live/voice + 人工状态保护"]
        D2["agent-skills.seed.ts & agent-skill.repo.ts<br/>26重写技能落库requiredSystemPacks + 软删旧占位 + 停用live/voice技能"]
        D3["catalog-pricing.seed.ts<br/>updateSkuWithSnapshot真实签名刷新enabledAgents/features/tempHireableAgents + Redis invalidateActiveSkus"]
    end

    subgraph Runtime["packages/agent-runtime & apps/agent-worker"]
        R1["SystemCapabilityPackRegistry<br/>pruneForContext(packBindings) + resolveToolForContext(双桶合并查找)"]
        R2["engine-prepare.ts & step-loop-tools.ts<br/>统一能力包挂载路径 + 对练多轮续态尾注 + preloadedPackCodes防误拒"]
        R3["turn-poller.ts & turn-recovery-signals.ts & worker-app.ts<br/>跨Worker恢复全链透传 agentCode + presetVersion 二次复核"]
    end

    subgraph UI["apps/web-merchant & apps/web-admin & packages/ui"]
        U1["/agents 团队页 & 订阅页<br/>全员8位可用、去按次雇佣/能量点文案"]
        U2["routes.tsx & App.tsx & MerchantAppShell<br/>移出reach与kyb菜单、显式重定向/workbench、清kyb.submit与KybGateModal"]
        U3["packages/ui & web-admin<br/>清理growth_trial活跃引用，保留历史回放兜底与KYB只读审核"]
    end

    Shared --> Seed
    Shared --> Runtime
    Shared --> UI
    Seed --> Runtime
```

### 1.3 关键决策与 Review 索引

| 决策 | 推荐及理由 | 代价与备选 | 待判断事项/确认状态 | 详情 |
|---|---|---|---|---|
| **D1：专项员工能力包装配存储与管理端防清空** | 复用 `agent_preset_versions.harnessPolicy.systemPackBindings`（JSONB 扩展可选数组），零建表/零 SQL 迁移；同步扩展 `packages/shared/src/agent-preset.ts` 的 `HarnessRunPolicyInputSchema`、改造 `packages/shared/src/agent.ts` 的 `resolveHarnessRunPolicy()` 保留该字段，并在 `agent-preset.service.ts` 的 `createVersion`/`updateDraftVersion` 中默认继承原版本的 `systemPackBindings`，彻底防止管理端旧表单保存或试跑沙箱静默清空能力包。 | 备选：给 `agent_preset_versions` 新增独立列（需写迁移 SQL + 全套 Admin CRUD 改造）。代价：需同步维护 `isPresetVersionConfigEqual` 对 `systemPackBindings` 的语义深比较。 | 已收敛（解决 P0-2） | [§2.1.1](#211-数据结构设计)、[§2.4.1](#241-harnessrunpolicy-透传保留与管理端防误清空) |
| **D2：只读/子能力裁剪双端兜底与双桶合并恢复** | 在 `prunePacksForContext`（Turn 初始化）与 `resolveToolForContext`（跨 Worker HITL 恢复）均支持 `packBindings` 白名单与 `access: 'READ_ONLY' \| 'TOOL_ALLOWLIST'` 硬过滤；`resolveToolForContext` 统一合并检索 `preloadedTools` 与 `onDemandPacks` 双桶，避免 `pack.preload=false` 被 `binding.preload=true` 覆写后查错桶报 `TOOL_NOT_FOUND`；恢复链路全量透传 `agentCode` 与 `presetVersion`。 | 备选：仅按 `pack.preload` 单桶查找（必现 `TOOL_NOT_FOUND`）；或仅在 Turn 初始化过滤（恢复期越权）。 | 已收敛（解决 P0-3） | [§2.3.1](#231-runtime-按岗能力包声明式装配与强制只读剪枝)、[§2.4.2](#242-runtime-能力包按岗剪枝双桶恢复与多轮对练续态) |
| **D3：AI 销冠教练多轮实战对练直驱 + 续态防漂移** | 单轮萃取/攻防/救急由总管家 `delegate_to_agent(private_skill)` 执行；连续多轮「新人实战对练」在单一工作台会话内直接加载 `sales_newbie_roleplay` 技能直驱（单轮 1 次 LLM 调用）；在 `engine-prepare.ts` 扫描完整 `loadedEvents`（不受 `keepRecentMessages=6` 历史压缩影响），若近期已激活 `sales_newbie_roleplay` 且未出现结束意图，自动向 `dynamicTailHints` 注入对练续态尾注，防止第 2~N 轮退回总管家身份或误委派他岗。 | 备选：每轮派生子 Thread 调 `private_skill`（双倍延迟与双倍积分）；或不加续态尾注（第 2 轮起及压缩后人设漂移）。 | 已收敛（解决 P1-4） | [§2.3.2](#232-ai-销冠教练闭环与经营分析大脑单店多店自适应)、[§2.4.2](#242-runtime-能力包按岗剪枝双桶恢复与多轮对练续态) |
| **D4：Zero-Overwrite 种子平滑升级与主表人工状态保护** | Preset 升级同时校验 `deletedAt === null`、`allVersions.every(v => v.createdBy === SYSTEM_SEED_ACTOR_ID)`、`status !== 'DISABLED'`（防覆盖人工停用）及主表 `updatedAt` 偏移保护（防覆盖不发版改元信息）；`live_host`/`voice_outbound` 使用一次性 `SEED_907_HIDE_NOTE` 审计版本停用，避免管理员后续手工重启后又被压回 `DISABLED`；Skill 扩展 `agentSkillRepository` 支持 `requiredSystemPacks` 落库与比对。 | 备选：仅查版本创建人（管理员停用正式员工或重启隐藏员工会被种子覆写）。 | 已收敛（解决 P1-2、P1-5） | [§2.3.3](#233-zero-overwrite-官方种子与-catalog_skus-平滑升级)、[§2.4.3](#243-zero-overwrite-官方种子平滑升级与主表状态保护) |
| **D5：老库 `catalog_skus` 全字段同步刷新 + Redis 缓存失效** | `DEFAULT_CATALOG_SKUS` 与 `seedCatalogAndPricing` 对 4 个套餐 SKU 同步写入/刷新 `payload.enabledAgents`（运行时读取真源）、`payload.features`、`payload.tempHireableAgents: []`、`payload.allowTempHire: false`；严格按 `CatalogPricingStorePort.updateSkuWithSnapshot` 的 `{ next, changeNote, actorId }` 签名更新，且变更数 > 0 时调用 `cache.invalidateActiveSkus()` 主动失效 Redis 热缓存。 | 备选：只刷 `payload.features` 不刷 `enabledAgents`/`tempHireableAgents` 且不失效缓存（老租户运行态继续命中旧编制与旧缓存）。 | 已收敛（解决 P0-1） | [§2.3.3](#233-zero-overwrite-官方种子与-catalog_skus-平滑升级)、[§2.4.4](#244-catalog_skus-幂等同步刷新与-redis-缓存失效) |
| **D6：`growth_trial` 退役、入口收口与历史回放兼容** | 从 `OFFICIAL_AI_AGENT_CATALOG`、`PLAN_CATALOG`、UI 活跃列表彻底移除 `growth_trial`，保留 `RETIRED_AGENT_DISPLAY_FALLBACK` 兜底回放；商家端同步从 `MERCHANT_PRIMARY_ROUTES` 移除 `reach`、从 `MERCHANT_SETTINGS_ROUTES` 移除 `kyb`，在 `App.tsx` 显式配置 `/reach` 与 `/settings/kyb` 重定向 `/workbench` 并清理 `/settings` 守卫中的 `'kyb.submit'` 与 `KybGateModal`。 | 备选：保留 `reach` 菜单项或依赖 `MERCHANT_PRIMARY_ROUTES.find(id==='reach')`（前者未隐藏入口，后者删除菜单后路由直接失效变 404）。 | 已收敛（解决 P1-3） | [§2.3.4](#234-全套餐放开growth_trial-退役与入口收口) |

---

## 2. 详细设计方案

### 2.1 核心结构设计

#### 2.1.1 数据结构设计

本期**零新建物理表、零 SQL 迁移**，仅在共享 Zod Schema、JSONB 类型与既有仓储入参上做轻量、向后兼容的扩展：

1. **岗位原生能力包绑定契约**（`packages/shared/src/system-capability-pack.ts` + `packages/shared/src/agent-preset.ts` + `packages/shared/src/agent.ts`）：
   - 在 `packages/shared/src/system-capability-pack.ts` 新增 `AgentSystemPackBindingSchema`：
   ```ts
   export const AGENT_SYSTEM_PACK_ACCESS_MODES = ['FULL', 'READ_ONLY', 'TOOL_ALLOWLIST'] as const;
   export type AgentSystemPackAccessMode = (typeof AGENT_SYSTEM_PACK_ACCESS_MODES)[number];

   export const AgentSystemPackBindingSchema = z
     .object({
       packCode: SystemCapabilityPackCodeSchema,
       /** FULL: 挂载该包全部经角色/套餐剪枝后的工具；READ_ONLY: 仅保留 isReadOnly===true 的工具；TOOL_ALLOWLIST: 仅保留 allowedToolNames 内的工具 */
       access: z.enum(AGENT_SYSTEM_PACK_ACCESS_MODES).default('FULL'),
       /** 仅当 access === 'TOOL_ALLOWLIST' 时必填，精确指定允许挂载的工具名白名单 */
       allowedToolNames: z.array(z.string().min(1).max(80)).max(24).optional(),
       /** 是否随本轮启动预载；false 时进入按需池由 system_pack_load 解锁，缺省沿用 Pack 默认 preload */
       preload: z.boolean().optional(),
     })
     .superRefine((val, ctx) => {
       if (val.access === 'TOOL_ALLOWLIST' && (!val.allowedToolNames || val.allowedToolNames.length === 0)) {
         ctx.addIssue({
           code: z.ZodIssueCode.custom,
           path: ['allowedToolNames'],
           message: 'TOOL_ALLOWLIST 模式必须声明至少一个允许的工具名',
         });
       }
     });
   export type AgentSystemPackBinding = z.infer<typeof AgentSystemPackBindingSchema>;
   ```
   - 在 `packages/shared/src/agent-preset.ts`（`.strict()` 写校验真实文件位置）的 `HarnessRunPolicyInputSchema` 中新增可选字段：
     ```ts
     systemPackBindings: z
       .array(AgentSystemPackBindingSchema)
       .max(18)
       .refine(
         (list) => new Set(list.map((b) => b.packCode)).size === list.length,
         'systemPackBindings 中不允许出现重复的 packCode',
       )
       .optional(),
     ```
   - 在 `packages/shared/src/agent.ts` 的 `HarnessRunPolicyInput` 与 `ResolvedHarnessRunPolicy` 同步增加 `readonly systemPackBindings?: readonly AgentSystemPackBinding[]`，并更新 `resolveHarnessRunPolicy()` 归一化保留该字段（`undefined` 时不强塞 `[]`，严格保持总管家与专项员工语义隔离）。
   - **语义约定**：
     - `orchestrator`：`systemPackBindings` 留空（`undefined`），沿用全量 18 包预载 + 按需加载机制。
     - 专项员工：`systemPackBindings` 未配置或为空数组时**零挂载**任何系统能力包（最小权限兜底，向后兼容自定义员工）；配置后严格按数组声明的包与 `access` 模式剪枝挂载。

2. **官方员工活跃 / 隐藏 / 退役三层目录契约**（`packages/shared/src/subscription-views.ts`）：
   - `ACTIVE_OFFICIAL_AI_AGENT_CATALOG`：8 位正式数字员工（`orchestrator`、`acquisition`、`geo`、`wecom_basic`、`radar`、`private_skill`、`multi_store_brain`、`legal`），采用 PRD §8.4 最新名称与简介。
   - `HIDDEN_OFFICIAL_AI_AGENT_CATALOG`：2 位入口级隐藏员工（`live_host`、`voice_outbound`），仅用于管理端展示停用态与 Seed 识别，不进入商家端活跃目录与套餐编制。
   - `OFFICIAL_AI_AGENT_CATALOG`：合并上述 10 位（移除 `growth_trial`）；同时新增 `ACTIVE_OFFICIAL_AI_AGENT_CODES`（8 位）供 `PLAN_CATALOG`、`DEFAULT_CATALOG_SKUS`、管理端过滤及前端默认列表引用。
   - `RETIRED_AGENT_DISPLAY_FALLBACK`：`{ growth_trial: { name: '历史体验员工', summary: '已退役的历史体验数字员工' } }`，供 `getAiAgentDisplay(code)` 历史会话/审计回放兜底。

3. **技能表 `requiredSystemPacks` 仓储入参补齐**（`packages/db/src/repositories/agent-skill.repo.ts`）：
   - 物理列 `agent_skills.required_system_packs` 已存在于 `packages/db/src/schema/agent.ts:225`，本次在 `CreateAgentSkillInput`、`UpdateAgentSkillInput`、`create()`、`update()` 中完整补齐 `requiredSystemPacks?: readonly SystemCapabilityPackCode[]` 的读写支持。

#### 2.1.2 数据流设计

**主链路 1：总管家委派专项员工执行原生能力包 + L2 审批挂起与跨 Worker 版本锁恢复**

```mermaid
sequenceDiagram
    participant U as 商家（工作台 /workbench）
    participant O as 总管家 orchestrator
    participant D as PgDelegationAdapter
    participant S as 专项员工（如 private_skill）
    participant P as SystemPackRegistry
    participant R as TurnRecovery / WorkerApp

    U->>O: 发起需求（如"萃取这段聊天并沉淀为企微技能"）
    O->>D: delegate_to_agent(toAgentCode='private_skill', SYNC_WAIT)
    D->>D: 积分余额预检 → 协同目标校验 → 套餐权益(全员INCLUDED)
    D->>S: 派生子 Thread + 子 Turn（锁定 presetVersion）
    S->>P: pruneForContext(ctx, planCode, { packBindings: preset.harnessPolicy.systemPackBindings })
    P-->>S: 返回授权包（sys_wecom/sys_lead 仅 isReadOnly===true；sys_agent_ops/sys_memory/sys_kb 完整）
    S->>R: 调用 sys_agent_upsert_private_skill（L2 写工具，pack.preload=false 但 binding.preload=true）
    alt 老板/店长（有 agent.config.manage 权限）
        R-->>U: 原位吐出标准 A2UI 确认卡（挂起 WAIT_SIGNAL）
        U->>R: 点击确认批准（任意 Worker 接管恢复）
        R->>R: turn-poller → turn-recovery-signals 透传 (agentCode, presetVersion)
        R->>P: resolveToolForContext(ctx, planCode, packCode, toolName, { packBindings })
        P->>P: 合并检索 preloadedTools ∪ onDemandPacks 双桶 + 二次复核岗位/角色/套餐
        P-->>R: 命中合法工具后执行落库（若越权/只读写工具返回 null 拦截）
        R-->>O: 子任务返回交付摘要，总管家汇总呈现
    else 运营专员（无写权限）
        P-->>S: 写工具已被剪枝不可见
        S-->>U: 返回结构化话术文本 + "可转发店长/老板一键沉淀"温和提示
    end
```

**主链路 2：AI 销冠教练连续多轮「新人实战对练」（含压缩后防漂移）**
1. 第 1 轮：用户在工作台说“开始新人实战对练”或从 `/agents` → AI 销冠教练卡片点击「新人实战模拟对练」（带入 `selectedSkillCodes: ['sales_newbie_roleplay']`）。`engine-prepare.ts` 将 `sales_newbie_roleplay` 正文直载入 `systemPromptExtras`，并将 `selectedSkillCodes` 写入 `user/message` 持久化事件。
2. 第 2~N 轮：前端发送后清空草稿，后续轮次不再传 `selectedSkillCodes`；`engine-prepare.ts` 扫描完整 `deps.loadedEvents`（不受 `keepRecentMessages=6` 压缩截断影响），检测到本会话近期激活过 `sales_newbie_roleplay` 且未收到退出意图时，自动向 `pluginCtx.dynamicTailHints` 注入对练续态指令，锁定「AI 销冠教练」挑剔顾客扮演 + 逐轮 0~10 分纠偏格式，并禁止误委派其他员工。
3. 收尾轮：用户输入“结束对练/退出对练”后，`engine-prepare.ts` 检测到退出意图，注入一次性总评指令输出总评、Top 3 短板与改进话术，下一轮自动恢复常规总管家模式；若老板/店长要求将好话术沉淀入库，直接调用 `sys_agent_ops` / `sys_memory` / `sys_kb` 弹出 L2 确认卡落地。

#### 2.1.3 接口设计

本期**不新增外部 HTTP API 端点**，仅变更以下内部 Port/函数签名与既有接口返回内容：

| 变更点 | 位置 | 签名/契约变化 | 说明 |
|---|---|---|---|
| `PrunePackOptions` & `PrunedPackView` | `packages/agent-runtime/src/core/system-capability-pack.ts` | `PrunePackOptions` 新增 `readonly packBindings?: readonly AgentSystemPackBinding[]`；`PrunedPackView` 新增 `readonly preloadedPackCodes: ReadonlySet<SystemCapabilityPackCode>` | 白名单剪枝；`preloadedPackCodes` 避免 `skill_load` 对已预载包误报无权 |
| `SystemCapabilityPackRegistry.resolveToolForContext` | `packages/agent-runtime/src/core/system-capability-pack.ts` | `(ctx, tenantPlanCode, packCode, toolName, options?: Pick<PrunePackOptions, 'packBindings'>) => ToolSpec \| null` | 合并检索 `preloadedTools` 与 `onDemandPacks` 双桶，彻底消除 `pack.preload` 与 `binding.preload` 桶错配 |
| `TurnRecoveryDeps` & `TurnPollerDeps` | `packages/agent-runtime/src/core/turn-recovery.ts`、`apps/agent-worker/src/turn-poller.ts` | `TurnRecoveryDeps` 新增 `readonly presetVersion?: number \| null`；`resolveSystemPackTool` 扩展为 `(ctx, packCode, toolName, agentCode?, presetVersion?) => Promise<ToolSpec \| null>` | `turn-recovery-signals.ts`（L101 & L170）与 `turn-poller.ts`（L432-445）全链透传 `agentCode` + `presetVersion`，`worker-app.ts`（L1694）按版本锁解析 `packBindings` |
| `resolveHarnessRunPolicy` | `packages/shared/src/agent.ts` | 输入/输出保留可选 `systemPackBindings`（未传保持 `undefined`） | 管理端创建/编辑/试跑全链路不再洗掉能力包配置 |
| `agentSkillRepository.create` / `update` | `packages/db/src/repositories/agent-skill.repo.ts` | `CreateAgentSkillInput` / `UpdateAgentSkillInput` 新增 `requiredSystemPacks?: readonly SystemCapabilityPackCode[]` | 26+3 官方技能可落库并比对更新 `required_system_packs` 列 |
| `seedCatalogAndPricing` | `apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts` | `(db: LingShuDb, logger: Logger, cache?: Pick<CatalogPricingCachePort, 'invalidateActiveSkus'>) => Promise<SeedCatalogPricingResult>`（返回值新增 `upgradedSkus: number`） | 变更 > 0 时主动失效 Redis 活跃 SKU 热缓存；`apps/api/scripts/seed-catalog.ts` 有 `REDIS_URL` 时自动注入缓存端口 |
| `seedOfficialAgentPresets` / `seedOfficialAgentSkills` | `packages/db/src/seeds/agent-presets.seed.ts` & `agent-skills.seed.ts` | 返回值扩展 `upgradedCount`、`retiredCount`、`disabledCount` | 向后兼容已有 `createdCount`、`skippedCount` 字段 |
| `GET /api/v1/merchant/agent/presets` | `apps/api/src/modules/agent/agent-preset.service.ts` | 过滤掉 `status !== 'ACTIVE'`；四档套餐 8 位正式员工均返回 `accessDecision: 'INCLUDED'` | 零 DTO 破坏 |

---

### 2.2 配置变更

无新增必填环境变量；运维脚本 `apps/api/scripts/seed-catalog.ts` 可选读取既有 `REDIS_URL` 环境变量（存在时连接 Redis 并传入 `createRedisCatalogPricingCache`，变更后主动失效 `ls:sys:catalog:active_skus` 缓存，未配置时记录提示日志仅更新 PG）。

---

### 2.3 分模块详细设计

#### 2.3.1 Runtime 按岗能力包声明式装配与强制只读剪枝

- **涉及文件**：
  - `packages/shared/src/system-capability-pack.ts`、`packages/shared/src/agent-preset.ts`、`packages/shared/src/agent.ts`
  - `packages/agent-runtime/src/core/system-capability-pack.ts`、`engine-prepare.ts`、`step-loop-tools.ts`、`turn-recovery.ts`、`turn-recovery-signals.ts`
  - `apps/agent-worker/src/turn-poller.ts`、`worker-app.ts`
  - `apps/agent-worker/src/system-packs/sys-wecom.pack.ts`、`sys-lead.pack.ts`、`sys-assets.pack.ts`、`sys-store-team.pack.ts`、`sys-nav.pack.ts`
  - `apps/api/src/modules/agent/agent-preset.service.ts`、`agent-preset-helpers.ts`

- **工具 `isReadOnly` 与 1:1 真实工具名基线核查（已逐文件核对源码）**：
  - `sys-wecom.pack.ts` + `sys-wecom-nurture.tools.ts` + `sys-wecom-groups.tools.ts`（14 工具）：
    - **只读工具（4 个）**：`sys_wecom_daily_brief`（**`sys-wecom.pack.ts:56` 现状缺失，本次必须补 `isReadOnly: true`**）、`sys_wecom_wakeup_radar`（已有 `isReadOnly: true`）、`sys_wecom_nurture_receipts`（已有 `isReadOnly: true`）、`sys_wecom_feedback_summary`（已有 `isReadOnly: true`）。
    - **非只读工具（10 个，在 `READ_ONLY` 下全部被 `tool.isReadOnly === true` 剪除）**：`sys_wecom_prepare_channel_code`、`sys_wecom_prepare_add_keyword`、`sys_wecom_prepare_handback`、`sys_wecom_prepare_wakeup`、`sys_wecom_prepare_moments`、`sys_wecom_trigger_contact_sync`、`sys_wecom_nudge_unconfirmed_staff`、`sys_wecom_generate_group_broadcast_draft`、`sys_wecom_create_group_join_way`、`sys_wecom_draft_group_broadcast`。
  - `sys-lead.pack.ts`（5 工具）：
    - **只读工具（2 个）**：`sys_lead_list`（`L156`）、`sys_lead_roi_summary`（`L194`）——**现状均缺失，本次必须补 `isReadOnly: true`**；
    - **写工具（3 个）**：`sys_lead_create`、`sys_lead_progress`、`sys_lead_handoff`（显式补 `isReadOnly: false`）。
  - `sys-geo.pack.ts`（7 工具）：
    - **只读工具（2 个）**：`geo_overview_query`、`geo_roi_funnel_query`（均已有 `isReadOnly: true`）；
    - **写/探测工具（5 个）**：`geo_cold_start_diagnose`、`geo_trigger_probe`、`geo_draft_anchor_page`、`geo_draft_syndicate_content`、`geo_run_poi_audit`（非只读）。
  - `sys-viral.pack.ts`（5 工具）：
    - **只读工具（2 个）**：`viral_query_radar`、`viral_query_roi`（均已有 `isReadOnly: true`）；
    - **写工具（3 个）**：`viral_feed_and_deconstruct`、`viral_generate_drafts`、`viral_submit_or_publish`（均已有 `isReadOnly: false`）。
  - `sys-assets.pack.ts`（2 工具）：
    - **只读工具（1 个）**：`sys_assets_search`（已有 `isReadOnly: true`）；
    - **写工具（1 个）**：`sys_assets_sync_desktop`（补显式 `isReadOnly: false`）。
  - `sys-store-team.pack.ts`：
    - `sys_store_list`（`L78`，补显式 `isReadOnly: true`）；`multi_store_brain` 使用 `access: 'TOOL_ALLOWLIST', allowedToolNames: ['sys_store_list']`，严格隔离成员/邀请管理查询与写操作。
  - `open-desktop.pack.ts`（全集 7 工具精确对齐，无模糊括号）：
    - 全集：`desktop_web_probe`、`desktop_zhihu_article`、`desktop_geo_probe`、`desktop_content_search`、`desktop_content_inspect`、`desktop_present_inspect_card`、`desktop_comments_scan`。
    - `acquisition`：`['desktop_content_search', 'desktop_content_inspect', 'desktop_present_inspect_card', 'desktop_web_probe']`（小红书/抖音等社媒爆款跟写与发布统一走 `sys_viral`，知乎图文发布 `desktop_zhihu_article` 专归 `geo`，避免职责重叠）；
    - `geo`：`['desktop_geo_probe', 'desktop_web_probe', 'desktop_zhihu_article']`；
    - `radar`：`['desktop_comments_scan', 'desktop_content_inspect', 'desktop_present_inspect_card']`。
  - `sys-nav.pack.ts`（`L113`）：同步删除 `usageGuide` 中「企业认证」字样，改为“（如删整库、充值、权限设置）”。

- **7 位专项员工精确 `systemPackBindings` 清单**（严格对齐 PRD §8.1）：

| `agentCode` | `systemPackBindings` 声明（精准控制 `preload` 防工具列表膨胀，单岗初始预载工具数 ≤ 22） |
|---|---|
| `orchestrator` | `undefined`（全量 18 包，沿用现行预载 + `system_pack_load` 按需加载） |
| `acquisition` | `sys_viral`(FULL, preload:true), `sys_assets`(FULL, preload:true), `open_media`(FULL, preload:false), `open_desktop`(TOOL_ALLOWLIST: `['desktop_content_search','desktop_content_inspect','desktop_present_inspect_card','desktop_web_probe']`, preload:false), `open_web`(FULL, preload:false), `sys_compliance`(FULL, preload:false), `sys_nav`(FULL, preload:true) |
| `geo` | `sys_geo`(FULL, preload:true), `sys_map`(TOOL_ALLOWLIST: `['map_poi_competitor_radar']`, preload:true), `sys_assets`(READ_ONLY, preload:true), `open_desktop`(TOOL_ALLOWLIST: `['desktop_geo_probe','desktop_web_probe','desktop_zhihu_article']`, preload:false), `open_web`(FULL, preload:false), `sys_compliance`(FULL, preload:false), `sys_nav`(FULL, preload:true) |
| `wecom_basic` | `sys_wecom`(FULL, preload:true), `sys_lead`(FULL, preload:true), `sys_assets`(READ_ONLY, preload:true), `sys_kb`(FULL, preload:false), `sys_compliance`(FULL, preload:false), `sys_nav`(FULL, preload:true) |
| `radar` | `sys_map`(FULL, preload:true), `open_desktop`(TOOL_ALLOWLIST: `['desktop_comments_scan','desktop_content_inspect','desktop_present_inspect_card']`, preload:true), `sys_lead`(FULL, preload:true), `open_web`(FULL, preload:false), `sys_compliance`(FULL, preload:false), `sys_nav`(FULL, preload:true) |
| `private_skill` | `sys_agent_ops`(FULL, preload:true), `sys_memory`(FULL, preload:true), `sys_kb`(FULL, preload:false), `sys_lead`(READ_ONLY, preload:true), `sys_wecom`(READ_ONLY, preload:true), `sys_nav`(FULL, preload:true) |
| `multi_store_brain` | `sys_overview`(FULL, preload:true), `sys_lead`(READ_ONLY, preload:true), `sys_geo`(READ_ONLY, preload:true), `sys_viral`(READ_ONLY, preload:true), `sys_wecom`(READ_ONLY, preload:true), `sys_store_team`(TOOL_ALLOWLIST: `['sys_store_list']`, preload:true), `sys_routine`(FULL, preload:false), `sys_nav`(FULL, preload:true) |
| `legal` | `sys_compliance`(FULL, preload:true), `sys_nav`(FULL, preload:true)（保持基础形态，深度法务留待 905） |

- **统一 `engine-prepare.ts` 能力包挂载与续载路径（P2-1 收敛）**：
  - 将总管家与专项员工合并为同一套挂载逻辑：
    - `const effectiveBindings = isOrchestrator ? undefined : preset.harnessPolicy?.systemPackBindings;`
    - 仅当 `deps.systemPackRegistry && (isOrchestrator || (effectiveBindings && effectiveBindings.length > 0))` 时执行统一的 `pruneForContext`（共同遵循 `unattendedReadOnlyMode` 与 `webSearchMode === 'OFF' ? { excludePackCodes: ['open_web'] } : {}`）、历史按需包 `previouslyMountedPackCodes` 跨轮续载、`createSystemPackLoadTool(prunedView)` 挂载以及 `webSearchMode === 'ON'` 尾注。
    - 仅在 `!isOrchestrator && prunedView.catalogSummaryLines.length > 0` 时，将精简版能力包目录追加至 `pluginCtx.systemPromptExtras`（总管家继续由 `orchestrator-introspection.plugin.ts` 注入全局自省与经营脉搏）。
  - 修正 `step-loop-tools.ts` 的 `maybeMountSystemPacksFromMetaOutput`：
    1. 若 `prunedView?.preloadedPackCodes.has(code)` 为真，说明该包已随本轮预载生效，直接视为已就绪，**严禁**写入 `deniedPacks` 误导模型；
    2. 真实无权时的拒绝文案更新为“当前数字员工或账号角色/套餐无权解锁该系统能力包”。
- **`geo` 历史重复手写工具收口**：
  - 从 `agent-presets.seed.ts` 中 `geo.allowedTools` 删除 9 个重复手写的 `geo_*` 工具名，统一由 `sys_geo` 能力包单一真源注入。

#### 2.3.2 AI 销冠教练闭环与经营分析大脑单店/多店自适应

1. **AI 销冠教练（`private_skill`）**：
   - 提示词按 6 段式明确四大模式（话术萃取沉淀 / 异议攻防手册 / 聊单救急复盘 / 新人实战对练）的工具纪律与 L2 确认卡反哺规则。
   - **权限隔离（BR-05）**：运营专员（`store_operator`）不具备 `agent.config.manage` / `kb.manage` 权限时，`prunePacksForContext` 自动剪枝 `sys_agent_ops`、`sys_memory`（团队规范写工具）与 `sys_kb` 的写工具；`private_skill` 提示词明确“若写工具不可用，只输出整理好的完整话术/手册，并温和提示‘话术已整理好，可转发店长或老板一键沉淀进企业技能与知识库’”。
   - **同工作台连续多轮对练与续态防漂移（P1-4）**：
     - 首轮通过 `selectedSkillCodes: ['sales_newbie_roleplay']` 或模型 `skill_load('sales_newbie_roleplay')` 启动对练；
     - 后续轮次由 `engine-prepare.ts` 扫描完整 `deps.loadedEvents` 自动识别活跃对练态并注入轻量 `dynamicTailHints`（详细算法见 [§2.4.2](#242-runtime-能力包按岗剪枝双桶恢复与多轮对练续态)），即使对话超过 `keepRecentMessages = 6` 触发历史压缩，依然维持挑剔顾客扮演与逐轮打分纠偏，直到用户输入「结束对练/退出对练/停止对练/结束演练/不练了」或切入其他显式技能。
2. **经营分析大脑（`multi_store_brain`）**：
   - 装配 `sys_store_team`（`TOOL_ALLOWLIST: ['sys_store_list']`）及各域只读能力包。
   - 提示词明确【单店/多店自适应纪律】：分析前必先调用 `sys_store_list` 确认有效门店数；有效门店数 ≤ 1 时严格使用单店经营体检口径，**严禁提及“跨店对比/分店排名/标杆门店”**；有效门店数 ≥ 2 时自动开启跨门店横向对比与标杆复制建议；所有指标无真实工具返回时必须诚实说明“数据接入中”或引导先产生业务数据，严禁编造数字。

#### 2.3.3 Zero-Overwrite 官方种子与 `catalog_skus` 平滑升级

- **涉及文件**：
  - `packages/db/src/repositories/agent-skill.repo.ts`（扩展支持 `requiredSystemPacks` 读写）
  - `packages/db/src/seeds/agent-presets.seed.ts`（直接复用已有 `agentPresetRepository.listVersionsPlatform(tx, agentCode)`，无需新增仓储方法）
  - `packages/db/src/seeds/agent-skills.seed.ts`
  - `packages/db/src/seeds/skill-preparation-defaults.ts`（为新增 `skillCode` 补齐默认准备项）
  - `apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts`、`apps/api/scripts/seed-catalog.ts`

- **Preset 升级规则**（严格满足 BR-07、NFR-03 与 P1-5 人工状态保护）：
  1. 维护三张清单：
     - `OFFICIAL_PRESET_SEEDS`：8 位正式员工（7 核心精修 + `legal` 保留基础形态并补齐 `sys_compliance`/`sys_nav` 绑定）。
     - `HIDDEN_OFFICIAL_PRESET_CODES = ['live_host', 'voice_outbound']`：引入一次性升级标记 `SEED_907_HIDE_NOTE = '907 入口级隐藏停用'`。老库已存在且满足“纯系统托管 + 尚未包含 `SEED_907_HIDE_NOTE` 历史版本 + 当前 `status === 'ACTIVE'`”时，将其置为 `DISABLED` 并发布同配置审计版本（`changeNote: SEED_907_HIDE_NOTE`）；若管理员未来在管理端手工重新启用（哪怕不发新版本），因已存在 `SEED_907_HIDE_NOTE` 标记，后续运行种子绝不再将其压回 `DISABLED`。新库初始化直接以 `status: 'DISABLED'` + `changeNote: SEED_907_HIDE_NOTE` 落盘 v1。
     - `RETIRED_OFFICIAL_PRESET_CODES = ['growth_trial']`：若老库存在且满足纯系统托管，调用 `softDeletePresetPlatform` 平滑软删；新库不再创建 `growth_trial`。
  2. **人工改写与主表状态双层检测 `isPureSystemManagedPreset(preset, allVersions)`**：
     - `preset.deletedAt !== null` → `false`（已被人工软删，跳过保护）；
     - `allVersions.some((v) => v.createdBy !== SYSTEM_SEED_ACTOR_ID)` → `false`（曾被管理端人工创建/修改过任何草稿或正式版本，跳过保护）；
     - 针对正式员工升级额外检查：`preset.status === 'DISABLED'` → `false`（管理员曾通过 `updatePreset` 人工停用该正式员工，跳过保护，严禁强行改回 `ACTIVE`）；
     - 针对主表元信息人工编辑保护：取最新系统版本 `latestVer`（按 `version` 降序第 1 条），若 `latestVer && preset.updatedAt.getTime() > latestVer.updatedAt.getTime() + 1_000`（说明上次发版后曾被 `updatePreset` 改过主表字段而未发版），判定为人工改写主表并跳过覆写（记录结构化日志）；系统自身升级时严格先更新主表再调 `publishVersionPlatform`，保证两表 `updatedAt` 同步。
  3. **差异比对防重复发版（幂等核心）**：
     - 对比 `preset` 元信息（`name`、`description`、`delegationPrompt`）与最新 `PUBLISHED` 版本快照（`systemPrompt`、`modelProfileKey`、`allowedTools`、`featuredSkillCodes`、`boundSkillCodes`、`delegateTargetCodes`、`handoffTargetCodes`、`connectorPolicy`、`kbPolicy`、`harnessPolicy`）。
     - 完全一致 → `skippedCount += 1`；有任一差异 → 更新主表元信息 + 分配 `nextVer = Math.max(preset.maxAllocatedVersion, latestVer) + 1` 创建新版本（`createdBy: SYSTEM_SEED_ACTOR_ID`）并调用 `publishVersionPlatform` 发布，`upgradedCount += 1`。

- **Skill 升级规则**（严格满足 BR-07、NFR-03 与 P1-2）：
  1. `OfficialSkillSeedSpec` 扩展 `requiredSystemPacks?: readonly SystemCapabilityPackCode[]` 与 `requiredTools?: readonly string[]`；`agentSkillRepository.create/update` 完整写入 `requiredSystemPacks` 列。
  2. 维护三张清单：
     - `OFFICIAL_AGENT_SKILL_SEEDS`：26 个重写通用生产级技能 + `legal` 保留的 3 个技能（共 29 个启用态官方技能），全部声明真实 `requiredSystemPacks`（零未实现连接器）。
     - `HIDDEN_OFFICIAL_SKILL_CODES`：`live_host` 3 技能 + `voice_outbound` 3 技能（共 6 个）：老库存在且 `deletedAt === null && updatedBy === SYSTEM_SKILL_SEED_ACTOR_ID && enabled === true` 时置 `enabled: false`；新库不再默认启用。
     - `RETIRED_OFFICIAL_SKILL_CODES`：`growth_trial` 3 技能（`trial_lead_diagnosis`、`trial_viral_breakdown`、`trial_growth_preview`）+ 被 907 新命名替换的 9 个旧占位技能（`wecom_issue_triage`、`wecom_followup_summary`、`radar_intent_detect`、`radar_reply_suggest`、`radar_demand_summary`、`sales_deal_review`、`bi_store_benchmark`、`bi_trend_analysis`、`bi_weekly_review`）：老库存在且 `deletedAt === null && updatedBy === SYSTEM_SKILL_SEED_ACTOR_ID` 时执行平滑软删。
  3. 对 `OFFICIAL_AGENT_SKILL_SEEDS` 中已存在的技能：仅当 `existing.deletedAt === null && existing.updatedBy === SYSTEM_SKILL_SEED_ACTOR_ID` 且 `category`/`title`/`summary`/`content`/`sampleOutputTitle`/`sampleOutputContent`/`starterPrompt`/`requiredSystemPacks`/`requiredTools`/`enabled` 有任一差异时原地更新（保持 `updatedBy = SYSTEM_SKILL_SEED_ACTOR_ID`）；无差异直接跳过。

- **`catalog_skus` 同步刷新与 Redis 缓存失效规则**（解决 P0-1，满足 FR-06 & AC-07）：
  - 在 `DEFAULT_CATALOG_SKUS`（`packages/billing/src/domain/catalog-seed-data.ts`）中，为 4 个套餐 SKU（`TRIAL_PACK_990`、`PLAN_LITE`、`PLAN_PRO`、`PLAN_ENTERPRISE`）同时显式声明：
    - `payload.enabledAgents: [...PLAN_CATALOG[plan].enabledAgents]`（即 8 位正式员工，供 `plan-agent-policy.ts` 与 `agent-preset.service.ts` 运行时读取）
    - `payload.features: [...PLAN_CATALOG[plan].enabledAgents]`
    - `payload.tempHireableAgents: []`（显式空数组，覆盖任何老库残留临时雇佣池）
    - `payload.allowTempHire: false`
  - 在 `seedCatalogAndPricing(db, logger, cache?)` 中对 4 个套餐 SKU 幂等检查：
    - 对比 `existing.payload.enabledAgents`、`existing.payload.features`、`existing.payload.tempHireableAgents`、`existing.payload.allowTempHire` 与目标值，以及（若 `existing.updatedBy === SEED_ACTOR_ID`）`description` 文案；
    - 对 3 个积分加油包（`CREDIT_PACK_*`）：若 `existing.updatedBy === SEED_ACTOR_ID` 且 `displayName`/`description` 仍含旧词“能量点”，同步刷新为“积分”；
    - 存在差异时严格按 `CatalogPricingStorePort.updateSkuWithSnapshot` 的 `{ next, changeNote, actorId }` 签名更新并生成不可变快照；若 `existing.updatedBy !== SEED_ACTOR_ID`（管理端改过价），100% 保留其 `basePriceMicros`、`cycleDiscounts`、`displayName`、`description` 与原 `updatedBy`；
    - 全部遍历完成后，若 `insertedSkus + upgradedSkus > 0` 且传入了 `cache`，调用 `await cache.invalidateActiveSkus()` 主动清空 Redis 目录热缓存（缓存操作失败记录 warn 日志不中断 Seed）。

#### 2.3.4 全套餐放开、`growth_trial` 退役与入口收口

1. **商业化与配额收口**（`packages/billing/src/domain/plans.ts`、`catalog-seed-data.ts`、`quota.ts`）：
   - `FULL_SQUAD_AGENTS` 更新为 8 位正式员工（`ACTIVE_OFFICIAL_AI_AGENT_CODES`）。
   - `TRIAL`、`LITE`、`PRO`、`ENTERPRISE` 四档 `enabledAgents` 均设为 `[...FULL_SQUAD_AGENTS]`，`allowTempHire` 均设为 `false`。
   - `TEMP_HIREABLE_AGENT_CODES` 清空为 `[] as const`（保留导出常量、`checkAgentAccess` 与 `tempHireGate` 底层引擎能力及显式 `allowTempHire: true` 单元测试回归边界，仅将默认套餐/11 员工/`growth_trial` 断言用例更新为 907 新基线）。
2. **商家端 UI 收口**（严格对齐 `lingshu-ui-ux` 与 `12-ui-gate.md`，零原生控件、零紫色、不新增抽屉）：
   - `apps/web-merchant/src/router/routes.tsx`：
     - 从 `MERCHANT_PRIMARY_ROUTES` 删除 `{ id: 'reach', label: '直播与外呼', path: '/reach', ... }`；
     - 从 `MERCHANT_SETTINGS_ROUTES` 删除 `kyb` 项；
     - 更新 `settings` 导航项描述去除「企业认证」，从 `requiredPermissions` 移除 `'kyb.submit'`。
   - `apps/web-merchant/src/App.tsx`：
     - 删除 `reachRoute` 动态挂载与 `placeholderPrimaryRoutes` 中的 `'reach'` 过滤；
     - 显式新增重定向路由（与 index 路由 `<Navigate to="/workbench" replace />` 保持单跳一致）：
       - `<Route path="/reach" element={<Navigate to="/workbench" replace />} />`
       - `<Route path="/reach/*" element={<Navigate to="/workbench" replace />} />`
       - `<Route path="/settings/kyb" element={<Navigate to="/workbench" replace />} />`
       - `<Route path="/settings/kyb/*" element={<Navigate to="/workbench" replace />} />`
     - 从 `/settings` 路由守卫的 `requiredPermissions` 列表移除 `'kyb.submit'`，移除设置子路由中的 `sub.id === 'kyb'` 分支。
   - `apps/web-merchant/src/layout/MerchantAppShell.tsx` & `apps/web-merchant/src/session/merchant-session.tsx`：
     - 从 `MerchantAppShell.tsx` 移除 `<KybGateModal />` 渲染挂载；
     - 清理 `merchant-session.tsx` 中无调用方的 `openKybPrompt` 触发入口（同步从 `DEFAULT_ENTITLEMENTS` 移除 `'reach'`），确保前端零 KYB 拦截弹窗触发路径。
   - `apps/web-merchant/src/pages/agents/AgentsPresetsTab.tsx` & `team-card-rules.ts`：团队卡片仅展示 8 位正式员工最新名称与定位，全部处于可用状态，无“按次雇佣”角标。
   - `apps/web-merchant/src/pages/billing/{DowngradeDialog,CreditPackModal,MerchantBillingPage,PricingCatalogModal}.tsx`：移除“按次临时雇佣高阶 AI 员工 / 20 点/次”旧说明，替换为「全员 8 位专业数字员工随时待命」（COPY-06），并将受影响文案中的“能量点”统一为“积分”。
   - `packages/shared/src/system-capability-pack.ts`：从 `MERCHANT_DEEP_LINK_PAGE_KEYS` 与 `MERCHANT_DEEP_LINK_REGISTRY` 移除 `settings_kyb`。
3. **机甲图标、画廊与管理端清理**：
   - `packages/shared/src/asset-icon.ts`、`packages/ui/src/ai/{mecha-canvas.ts,mecha-parts.tsx}`：保留 8 位正式员工 + 2 位隐藏员工（管理端可见）的视觉定义，移除 `growth_trial` 活跃分支（未知编码走默认兜底机甲渲染，保证历史回放不崩）。
   - `apps/web-admin/src/gallery/sections/AiTeamSection.tsx`、`apps/web-admin/src/pages/billing/version-snapshot-helpers.ts`：清理 `growth_trial` 活跃展示并同步 4 位更名员工最新中文名；保留管理端 KYB 历史审核只读菜单与后端 `/kyb/verification-check` 探测接口不动。

---

### 2.4 供评审的代码设计（for review check）

> 以下片段为设计示意骨架（**尚未写入生产源码、未运行测试**），按首轮评审意见展开四段核心高风险代码设计：① `HarnessRunPolicy` 透传保留与管理端防误清空（P0-2）；② Runtime 能力包按岗剪枝、跨 Worker 双桶恢复与多轮对练续态（P0-3 / P1-4 / P2-1）；③ Preset/Skill Zero-Overwrite 升级与主表人工状态保护（P1-2 / P1-5）；④ `catalog_skus` 真实签名刷新与 Redis 缓存失效（P0-1）。

#### 2.4.1 `HarnessRunPolicy` 透传保留与管理端防误清空

**目标文件**：`packages/shared/src/agent.ts`、`packages/shared/src/agent-preset.ts`、`apps/api/src/modules/agent/agent-preset.service.ts`、`apps/api/src/modules/agent/agent-preset-helpers.ts`

```ts
// [设计示意] packages/shared/src/agent.ts
function normalizeSystemPackBindings(
  bindings: readonly AgentSystemPackBinding[] | undefined,
): readonly AgentSystemPackBinding[] | undefined {
  if (bindings === undefined) return undefined;
  return bindings.map((b) => ({
    packCode: b.packCode,
    access: b.access ?? 'FULL',
    ...(b.access === 'TOOL_ALLOWLIST' && b.allowedToolNames?.length
      ? { allowedToolNames: [...new Set(b.allowedToolNames)] }
      : {}),
    ...(b.preload !== undefined ? { preload: b.preload } : {}),
  }));
}

export function resolveHarnessRunPolicy(input: HarnessRunPolicyInput = {}): ResolvedHarnessRunPolicy {
  const normalizedBindings = normalizeSystemPackBindings(input.systemPackBindings);
  return {
    maxSteps: clampInt(input.maxSteps, AGENT_HARNESS_CEILINGS.maxSteps),
    maxRunCredits: clampInt(input.maxRunCredits, AGENT_HARNESS_CEILINGS.maxRunCredits),
    maxRunDurationMs: clampInt(input.maxRunDurationMs, AGENT_HARNESS_CEILINGS.maxRunDurationMs),
    consecutiveToolFailureLimit: clampInt(
      input.consecutiveToolFailureLimit,
      AGENT_HARNESS_CEILINGS.consecutiveToolFailureLimit,
    ),
    repeatToolCallThreshold: clampInt(
      input.repeatToolCallThreshold,
      AGENT_HARNESS_CEILINGS.repeatToolCallThreshold,
    ),
    memoryEnabled: input.memoryEnabled ?? true,
    keepRecentMessages: clampInt(input.keepRecentMessages, AGENT_HARNESS_CEILINGS.keepRecentMessages),
    sessionQueuePolicy: input.sessionQueuePolicy ?? 'QUEUE_COALESCE',
    debounceMs: clampInt(input.debounceMs, AGENT_HARNESS_CEILINGS.debounceMs),
    outputComplianceMode: input.outputComplianceMode ?? 'POST_AUDIT_ANNOTATE',
    thinkingMode: input.thinkingMode ?? 'AUTO',
    // 未传时严格省略键（保持 undefined），不强塞空数组破坏 orchestrator 全量包语义
    ...(normalizedBindings !== undefined ? { systemPackBindings: normalizedBindings } : {}),
  };
}
```

```ts
// [设计示意] apps/api/src/modules/agent/agent-preset.service.ts（createVersion & updateDraftVersion 事务内）
// 1) createVersion：当旧管理端表单未提交 systemPackBindings 时，默认继承 cloneFromVersion 或当前 publishedVersion 的配置
const sourceVerNo = input.cloneFromVersion ?? preset.publishedVersion ?? null;
const sourceVer =
  input.harnessPolicy?.systemPackBindings === undefined && sourceVerNo !== null
    ? await agentPresetRepository.findVersionPlatform(tx, agentCode, sourceVerNo)
    : null;
const inheritedBindings = sourceVer?.harnessPolicy?.systemPackBindings;
const clampedPolicy = resolveHarnessRunPolicy(
  inheritedBindings !== undefined && input.harnessPolicy?.systemPackBindings === undefined
    ? { ...(input.harnessPolicy ?? {}), systemPackBindings: inheritedBindings }
    : input.harnessPolicy,
);

// 2) updateDraftVersion：在加载草稿 row 后，若 patch.harnessPolicy 未显式传 systemPackBindings，继承 row 原配置
if (
  input.harnessPolicy !== undefined &&
  input.harnessPolicy.systemPackBindings === undefined &&
  row.harnessPolicy?.systemPackBindings !== undefined
) {
  normalizedPatch = {
    ...normalizedPatch,
    harnessPolicy: resolveHarnessRunPolicy({
      ...input.harnessPolicy,
      systemPackBindings: row.harnessPolicy.systemPackBindings,
    }),
  };
}

// 3) agent-preset-helpers.ts：isPresetVersionConfigEqual 拆分标量与 systemPackBindings 语义深比较，
// 避免 areRecordsEqual 对数组使用 === 引用比较导致无实质变更也误递增 configRevision 并作废试跑审批
function areSystemPackBindingsEqual(
  a: readonly AgentSystemPackBinding[] | undefined,
  b: readonly AgentSystemPackBinding[] | undefined,
): boolean {
  if (a === undefined && b === undefined) return true;
  if (!a || !b || a.length !== b.length) return false;
  const sortKey = (x: AgentSystemPackBinding) => x.packCode;
  const sa = [...a].sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
  const sb = [...b].sort((x, y) => sortKey(x).localeCompare(sortKey(y)));
  return sa.every(
    (item, idx) =>
      item.packCode === sb[idx]!.packCode &&
      (item.access ?? 'FULL') === (sb[idx]!.access ?? 'FULL') &&
      item.preload === sb[idx]!.preload &&
      areStringSetsEqual(item.allowedToolNames, sb[idx]!.allowedToolNames),
  );
}
```

#### 2.4.2 Runtime 能力包按岗剪枝、双桶恢复与多轮对练续态

**目标文件**：`packages/agent-runtime/src/core/system-capability-pack.ts`、`engine-prepare.ts`、`turn-recovery.ts`、`turn-recovery-signals.ts`、`apps/agent-worker/src/turn-poller.ts`、`apps/agent-worker/src/worker-app.ts`

```ts
// [设计示意] packages/agent-runtime/src/core/system-capability-pack.ts
export interface PrunedPackView {
  readonly preloadedTools: readonly ToolSpec[];
  /** 已随本轮预载生效的能力包编码集合，供 step-loop-tools 避免对 skill_load 误报无权 */
  readonly preloadedPackCodes: ReadonlySet<SystemCapabilityPackCode>;
  readonly onDemandPacks: ReadonlyMap<SystemCapabilityPackCode, SystemCapabilityPack>;
  readonly catalogSummaryLines: readonly string[];
}

export interface PrunePackOptions {
  readonly unattendedReadOnlyMode?: boolean;
  readonly excludePackCodes?: readonly SystemCapabilityPackCode[];
  /** undefined：总管家全量模式；数组：专项员工白名单 + access 强制剪枝模式 */
  readonly packBindings?: readonly AgentSystemPackBinding[];
}

function filterToolsByBindingAccess(
  tools: readonly ToolSpec[],
  binding: AgentSystemPackBinding | undefined,
): readonly ToolSpec[] {
  if (!binding || binding.access === 'FULL') return tools;
  if (binding.access === 'READ_ONLY') {
    return tools.filter((tool) => tool.isReadOnly === true);
  }
  const allowSet = new Set(binding.allowedToolNames ?? []);
  return tools.filter((tool) => allowSet.has(tool.name));
}

export function prunePacksForContext(
  allPacks: readonly SystemCapabilityPack[],
  ctx: TenantContext,
  tenantPlanCode: PlanCode,
  options?: PrunePackOptions,
): PrunedPackView {
  const bindingMap = options?.packBindings
    ? new Map(options.packBindings.map((b) => [b.packCode, b]))
    : null;
  const excludedSet = options?.excludePackCodes?.length ? new Set(options.excludePackCodes) : null;

  const preloadedTools: ToolSpec[] = [];
  const preloadedPackCodes = new Set<SystemCapabilityPackCode>();
  const onDemandPacks = new Map<SystemCapabilityPackCode, SystemCapabilityPack>();
  const catalogSummaryLines: string[] = [];

  for (const pack of allPacks) {
    if (excludedSet?.has(pack.packCode)) continue;
    const binding = bindingMap ? bindingMap.get(pack.packCode) : undefined;
    if (bindingMap && !binding) continue;
    if (PLAN_CODE_RANKS[tenantPlanCode] < PLAN_CODE_RANKS[pack.minPlanCode]) continue;
    if (pack.requiredPermissions.length > 0 && !hasAllPermissions(ctx.role, pack.requiredPermissions)) {
      continue;
    }

    const accessScopedTools = filterToolsByBindingAccess(pack.tools, binding);
    const allowedTools = accessScopedTools
      .filter((tool) => {
        const isAllowedReadOnlySyncHelper = tool.executionMode === 'SYNC' && tool.isReadOnly === true;
        if (
          pack.executionMode === 'async_hands' &&
          tool.executionMode !== 'ASYNC_HANDS' &&
          !isAllowedReadOnlySyncHelper
        ) {
          throw new Error(
            `Async pack ${pack.packCode} tool ${tool.name} must declare executionMode='ASYNC_HANDS'`,
          );
        }
        if (tool.minPlanCode && PLAN_CODE_RANKS[tenantPlanCode] < PLAN_CODE_RANKS[tool.minPlanCode]) {
          return false;
        }
        if (tool.allowedRoles?.length && !tool.allowedRoles.includes(ctx.role)) {
          return false;
        }
        if (options?.unattendedReadOnlyMode) {
          const effectiveLevel = tool.dynamicGovernance?.hitlLevel ?? tool.hitlLevel ?? 'L1_AUTO';
          if (!isAllowedInUnattendedReadOnlyMode(tool, effectiveLevel)) return false;
        }
        return !tool.requiredPermission || hasAllPermissions(ctx.role, [tool.requiredPermission]);
      })
      .map((tool) => ({ ...tool, systemPackCode: pack.packCode }));

    if (allowedTools.length === 0) continue;

    const effectivePreload = binding?.preload ?? pack.preload;
    const prunedPack: SystemCapabilityPack = { ...pack, preload: effectivePreload, tools: allowedTools };
    if (effectivePreload) {
      preloadedTools.push(...allowedTools);
      preloadedPackCodes.add(pack.packCode);
      catalogSummaryLines.push(`- [${pack.packCode}] ${pack.displayName}（已预载）：${pack.description}`);
    } else {
      onDemandPacks.set(pack.packCode, prunedPack);
      catalogSummaryLines.push(
        `- [${pack.packCode}] ${pack.displayName}（按需加载，调 system_pack_load 解锁）：${pack.description}`,
      );
    }
  }

  return { preloadedTools, preloadedPackCodes, onDemandPacks, catalogSummaryLines };
}

// 跨 Worker 恢复双桶合并查找（彻底解决 pack.preload=false + binding.preload=true 查错桶报 TOOL_NOT_FOUND）
resolveToolForContext(ctx, tenantPlanCode, packCode, toolName, options) {
  const pack = packs.get(packCode);
  if (!pack) return null;
  const pruned = prunePacksForContext([pack], ctx, tenantPlanCode, options);
  const candidates = [
    ...pruned.preloadedTools,
    ...(pruned.onDemandPacks.get(packCode)?.tools ?? []),
  ];
  return candidates.find((t) => t.name === toolName) ?? null;
}
```

**跨 Worker 恢复全链路透传（`turn-poller.ts` → `turn-recovery.ts` → `turn-recovery-signals.ts` → `worker-app.ts`）**：
```ts
// [设计示意] apps/agent-worker/src/turn-poller.ts (L432-445)
recoveredOutcome = await runDeterministicTurnRecovery({
  // ...其余字段不变
  agentCode: meta.agentCode,
  presetVersion: meta.presetVersion,
  resolveSystemPackTool: deps.resolveSystemPackTool,
});

// [设计示意] packages/agent-runtime/src/core/turn-recovery-signals.ts (L101 & L170 两处真实调用点)
const spec = await deps.resolveSystemPackTool(
  deps.ctx,
  packCode,
  toolName,
  deps.agentCode,
  deps.presetVersion,
);

// [设计示意] apps/agent-worker/src/worker-app.ts (L1694)
resolveSystemPackTool: async (ctx, packCode, toolName, agentCode, presetVersion) => {
  const planCode = ctx.entitlements?.planCode ?? 'LITE';
  if (!agentCode || agentCode === 'orchestrator') {
    return systemPackRegistry.resolveToolForContext(ctx, planCode, packCode, toolName);
  }
  const preset = await presetResolver
    .resolve(ctx, agentCode, { pinnedVersion: presetVersion ?? undefined })
    .catch(() => null);
  const packBindings = preset?.harnessPolicy?.systemPackBindings ?? [];
  return systemPackRegistry.resolveToolForContext(ctx, planCode, packCode, toolName, { packBindings });
},
```

**AI 销冠教练多轮实战对练续态防漂移（`packages/agent-runtime/src/core/engine-prepare.ts`，P1-4）**：
```ts
// [设计示意] packages/agent-runtime/src/core/engine-prepare.ts
const ROLEPLAY_SKILL_CODE = 'sales_newbie_roleplay';
const ROLEPLAY_EXIT_PATTERN = /结束对练|退出对练|停止对练|结束演练|不练了/;
const ROLEPLAY_MAX_CONTINUATION_TURNS = 12;

function detectSalesRoleplayState(
  loadedEvents: readonly LingshuSessionEvent[],
  currentUserText: string,
  currentSelectedSkillCodes: readonly string[],
): 'NONE' | 'CONTINUE' | 'WRAP_UP' {
  // 若本轮已显式预载该技能则无需重复追加续态提示；若用户显式切入其他技能则自动退出对练
  if (currentSelectedSkillCodes.includes(ROLEPLAY_SKILL_CODE)) return 'NONE';
  if (currentSelectedSkillCodes.length > 0) return 'NONE';

  // 从未压缩的完整 loadedEvents 倒序扫描，确保历史压缩后仍可准确续态
  let turnsSinceActivation = 0;
  let activated = false;
  for (let i = loadedEvents.length - 1; i >= 0; i -= 1) {
    const evt = loadedEvents[i]!;
    if (evt.type === 'user/message') {
      const text = typeof evt.data['text'] === 'string' ? evt.data['text'] : '';
      const codes = Array.isArray(evt.data['selectedSkillCodes'])
        ? evt.data['selectedSkillCodes'].filter((x): x is string => typeof x === 'string')
        : [];
      if (codes.includes(ROLEPLAY_SKILL_CODE)) {
        activated = true;
        break;
      }
      if (codes.length > 0 || ROLEPLAY_EXIT_PATTERN.test(text)) {
        return 'NONE';
      }
      turnsSinceActivation += 1;
      if (turnsSinceActivation > ROLEPLAY_MAX_CONTINUATION_TURNS) return 'NONE';
    } else if (evt.type === 'tool/result' && evt.data['toolName'] === 'skill_load') {
      const output = typeof evt.data['output'] === 'string' ? evt.data['output'] : '';
      if (output.includes(ROLEPLAY_SKILL_CODE)) {
        activated = true;
        break;
      }
    }
  }
  if (!activated) return 'NONE';
  return ROLEPLAY_EXIT_PATTERN.test(currentUserText) ? 'WRAP_UP' : 'CONTINUE';
}
```
- 当 `detectSalesRoleplayState` 返回 `'CONTINUE'` 时，向 `pluginCtx.dynamicTailHints` 注入对练续态尾注（保持「AI 销冠教练」挑剔顾客扮演、按「顾客回应 → 本轮点评与 0~10 分打分 → 更好参考话术」输出、严禁把销售演练话术当作普通业务需求委派他岗）；返回 `'WRAP_UP'` 时注入一次性收官总评尾注（输出总评、Top 3 短板与改进话术，按需提供 L2 确认卡沉淀好话术）。

#### 2.4.3 Zero-Overwrite 官方种子平滑升级与主表状态保护

**目标文件**：`packages/db/src/seeds/agent-presets.seed.ts`、`packages/db/src/seeds/agent-skills.seed.ts`、`packages/db/src/repositories/agent-skill.repo.ts`

```ts
// [设计示意] packages/db/src/seeds/agent-presets.seed.ts
const SEED_907_HIDE_NOTE = '907 入口级隐藏停用';

function isPureSystemManagedPreset(
  preset: Pick<AgentPresetRow, 'deletedAt' | 'status' | 'updatedAt'>,
  allVersions: readonly Pick<AgentPresetVersionRow, 'createdBy' | 'updatedAt'>[],
  opts?: { readonly allowDisabled?: boolean },
): boolean {
  if (preset.deletedAt !== null) return false;
  if (allVersions.some((v) => v.createdBy !== SYSTEM_SEED_ACTOR_ID)) return false;
  // 正式员工若已被管理员调用 updatePreset 手工停用（未发版），绝不强行改回 ACTIVE
  if (!opts?.allowDisabled && preset.status === 'DISABLED') return false;
  // 若管理员通过 updatePreset 修改了主表元信息（updatedAt 显著晚于最新系统版本），跳过保护
  const latestSystemVer = allVersions[0];
  if (latestSystemVer && preset.updatedAt.getTime() > latestSystemVer.updatedAt.getTime() + 1_000) {
    return false;
  }
  return true;
}

// 复用上方 listPresetsPlatform(tx, { includeDeleted: true }) 构造的 existingByCode Map（零 N+1）
const existingByCode = new Map(existingList.map((p) => [p.agentCode, p]));

// 隐藏员工（live_host / voice_outbound）一次性停用：防止管理员未来手工重启后又被种子压回 DISABLED
for (const hiddenCode of HIDDEN_OFFICIAL_PRESET_CODES) {
  const existing = existingByCode.get(hiddenCode);
  if (!existing) {
    // 新库直接以 DISABLED + SEED_907_HIDE_NOTE 初始化 v1
    continue;
  }
  const versions = await agentPresetRepository.listVersionsPlatform(tx, hiddenCode);
  const alreadyMarkedHidden = versions.some((v) => v.changeNote === SEED_907_HIDE_NOTE);
  if (alreadyMarkedHidden || !isPureSystemManagedPreset(existing, versions, { allowDisabled: true })) {
    skippedCount += 1;
    continue;
  }
  if (existing.status === 'ACTIVE') {
    const latestPublished = versions.find((v) => v.status === 'PUBLISHED') ?? versions[0];
    if (latestPublished) {
      await agentPresetRepository.updatePresetPlatform(tx, hiddenCode, { status: 'DISABLED' });
      const nextVer = Math.max(existing.maxAllocatedVersion, latestPublished.version) + 1;
      await agentPresetRepository.createVersionPlatform(tx, {
        id: IdFactory.agentPresetVersion(),
        presetId: existing.id as AgentPresetId,
        agentCode: hiddenCode,
        version: nextVer,
        status: 'DRAFT',
        systemPrompt: latestPublished.systemPrompt,
        modelProfileKey: latestPublished.modelProfileKey,
        allowedTools: latestPublished.allowedTools,
        featuredSkillCodes: latestPublished.featuredSkillCodes,
        connectorPolicy: latestPublished.connectorPolicy,
        kbPolicy: latestPublished.kbPolicy,
        delegateTargetCodes: latestPublished.delegateTargetCodes,
        handoffTargetCodes: latestPublished.handoffTargetCodes,
        boundSkillCodes: latestPublished.boundSkillCodes,
        harnessPolicy: latestPublished.harnessPolicy,
        hitlActionOverrides: latestPublished.hitlActionOverrides,
        changeNote: SEED_907_HIDE_NOTE,
        createdBy: SYSTEM_SEED_ACTOR_ID,
      });
      await agentPresetRepository.publishVersionPlatform(tx, hiddenCode, nextVer);
      disabledCount += 1;
    }
  }
}
```
- **待审焦点**：`agentPresetRepository.listVersionsPlatform(tx, agentCode)` 已存在且按 `version DESC` 排序，直接复用无需新增方法（P2-3）；正式员工升级同样先 `updatePresetPlatform` 再 `createVersionPlatform` + `publishVersionPlatform`，保证两表 `updatedAt` 同事务一致。

#### 2.4.4 `catalog_skus` 幂等同步刷新与 Redis 缓存失效

**目标文件**：`apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts`、`apps/api/scripts/seed-catalog.ts`

```ts
// [设计示意] apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts
const PLAN_SKU_CODES = new Set(['TRIAL_PACK_990', 'PLAN_LITE', 'PLAN_PRO', 'PLAN_ENTERPRISE']);

export async function seedCatalogAndPricing(
  db: LingShuDb,
  logger: Logger,
  cache?: Pick<CatalogPricingCachePort, 'invalidateActiveSkus'>,
): Promise<SeedCatalogPricingResult> {
  // ...遍历 DEFAULT_CATALOG_SKUS
  if (existing && PLAN_SKU_CODES.has(sku.skuCode)) {
    const isPureSeed = existing.updatedBy === SEED_ACTOR_ID;
    const targetEnabledAgents = Array.isArray(sku.payload.enabledAgents) ? sku.payload.enabledAgents : [];
    const targetFeatures = Array.isArray(sku.payload.features) ? sku.payload.features : [];
    const currentEnabledAgents = Array.isArray(existing.payload.enabledAgents)
      ? existing.payload.enabledAgents
      : null;
    const currentFeatures = Array.isArray(existing.payload.features) ? existing.payload.features : [];
    const currentTempHireable = Array.isArray(existing.payload.tempHireableAgents)
      ? existing.payload.tempHireableAgents
      : null;

    const needsPolicySync =
      !deepEqualJson(currentEnabledAgents, targetEnabledAgents) ||
      !deepEqualJson(currentFeatures, targetFeatures) ||
      !deepEqualJson(currentTempHireable, []) ||
      existing.payload.allowTempHire !== false;
    const needsCopySync = isPureSeed && existing.description !== sku.description;

    if (needsPolicySync || needsCopySync) {
      const changeNote = '907 套餐全员放开 8 位正式数字员工与去临时雇佣平滑同步';
      const actorId = isPureSeed ? SEED_ACTOR_ID : existing.updatedBy;
      await store.updateSkuWithSnapshot(sku.skuCode, (prev) => ({
        next: {
          purchaseChannel: prev.purchaseChannel,
          displayName: prev.displayName,
          description: isPureSeed ? sku.description : prev.description,
          badgeText: prev.badgeText,
          highlight: prev.highlight,
          sortOrder: prev.sortOrder,
          status: prev.status,
          basePriceMicros: prev.basePriceMicros,
          cycleDiscounts: prev.cycleDiscounts,
          payload: {
            ...prev.payload,
            enabledAgents: [...targetEnabledAgents],
            features: [...targetFeatures],
            tempHireableAgents: [],
            allowTempHire: false,
          },
          eligibilityRule: prev.eligibilityRule,
          updatedBy: actorId,
          changeNote,
        },
        changeNote,
        actorId,
      }));
      upgradedSkus += 1;
      continue;
    }
  }
  // 加油包（CREDIT_PACK_*）纯系统种子文案"能量点"→"积分"平滑刷新同理调用 updateSkuWithSnapshot

  // 全部变更落库后，若 SKU 有新增或升级且传入了缓存端口，主动失效 Redis 活跃目录缓存
  if (insertedSkus + upgradedSkus > 0 && cache) {
    await cache.invalidateActiveSkus().catch((err) => {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err) },
        'seedCatalogAndPricing 主动失效 Redis 活跃目录缓存失败，将等待 300s TTL 自然过期',
      );
    });
  }
  return { insertedSkus, upgradedSkus, skippedSkus, insertedMeters, skippedMeters };
}
```
- **待审焦点**：严格匹配 `CatalogPricingStorePort.updateSkuWithSnapshot` 真实签名（`{ next, changeNote, actorId }`），人工改过价的 SKU 完整保留原 `basePriceMicros`/`cycleDiscounts`/`displayName`/`description` 及原 `updatedBy`，仅安全合并刷新 4 个员工编制相关字段，并在提交后立即清除 Redis 热缓存。

---

## 3. 风险评估

| 风险与触发条件 | 影响 | 缓解措施 | 验证方式 |
|---|---|---|---|
| **R1：只读能力包内个别工具漏标 `isReadOnly: true` 或误标写工具为 `true`** | 专项员工拿到写工具越权，或只读查询工具被误过滤导致无法工作 | `filterToolsByBindingAccess` 严格要求 `tool.isReadOnly === true`（默认闭锁）；本次精确补齐 `sys_wecom_daily_brief`、`sys_lead_list`、`sys_lead_roi_summary`、`sys_store_list` 的 `isReadOnly: true`，并显式标注写工具 `isReadOnly: false` | 单元测试逐一断言 7 位专项员工 `pruneForContext` 后可见工具白名单与禁止写工具黑名单（AC-02） |
| **R2：移除 `growth_trial` 导致老库历史会话/审计列表反序列化报错或白屏** | 老租户打开历史会话崩溃 | `AiAgentCodeSchema` 已为宽容正则字符串；`getAiAgentDisplay` 保留 `RETIRED_AGENT_DISPLAY_FALLBACK`；前端机甲组件对未知 `roleCode` 走默认兜底造型 | 构造含 `agentCode='growth_trial'` 的历史会话 Fixture 跑回放与前端渲染单测（AC-07） |
| **R3：专项员工工具数过多导致模型选错工具或 Prompt 膨胀** | 推理质量下降、Token 消耗上升 | 通过 `systemPackBindings` 严格限定每岗仅 2~8 个包，非高频辅助包（`sys_compliance`/`open_web`/`open_media`/`sys_routine`/`sys_kb`）设 `preload: false` 走按需加载 | 单测断言各专项员工初始预载工具数均 ≤ 22（NFR-02） |
| **R4：老库既有单测断言旧 11 员工 / `TEMP_HIRE_ALLOWED` / `growth_trial` 失败** | CI 单测挂红 | 明确测试更新边界：**保留** `checkAgentAccess` 与 `tempHireGate` 底层引擎能力回归测试（通过 Fixture 显式注入 `allowTempHire: true`）及 `/kyb/verification-check` 回归；仅将断言默认 `PLAN_LITE`/11 员工/`growth_trial` 的用例更新为 907 新基线 | 全量受影响包单测 + 真机 PG/Redis 集成测试 |
| **R5：种子平滑升级误覆盖管理端手工定制、人工停用/重启或改价** | 线上运营定制丢失 | Preset 采用版本创建人 + `status !== 'DISABLED'` + 主表 `updatedAt` 偏移 + 一次性 `SEED_907_HIDE_NOTE` 四重保护；Skill 校验 `updatedBy === SYSTEM_SKILL_SEED_ACTOR_ID`；`catalog_skus` 保留人工改价字段与原 `updatedBy` | 真机 PG + Redis 集成测试构造全部正反例 + 2 次连续执行幂等性验证（AC-06, AC-07） |
| **R6：管理端旧表单保存草稿清空 `systemPackBindings` 或跨 Worker 恢复查错桶** | 专项员工能力包丢失或审批批准后报 `TOOL_NOT_FOUND` | `resolveHarnessRunPolicy` 透传保留 + `createVersion`/`updateDraftVersion` 默认继承；`resolveToolForContext` 合并双桶查找 + 全链透传 `(agentCode, presetVersion)` | 真机集成测试覆盖管理端改 Prompt/步数不丢能力包、跨 Worker 恢复 `pack.preload=false` + `binding.preload=true` 成功（AC-02） |

---

## 4. 兼容性考量

| 端与版本/协议组合 | 是否兼容及依据 | breaking change / 旧端行为 | 是否需配套发版与上线顺序 |
|---|---|---|---|
| **在役老租户订阅与 DB `catalog_skus` + Redis 热缓存** | 兼容。启动/运维执行 `seedCatalogAndPricing(db, logger, cache)` 同步刷新 4 档套餐 SKU 的 `enabledAgents`、`features`、`tempHireableAgents: []` 与 `allowTempHire: false` 并主动失效 Redis 缓存；`loadPlanAgentAccessPolicy` 即刻生效 | 无破坏性变更；旧 `TEMP_HIRE_ALLOWED` 枚举值在 `packages/shared` 保留以兼容历史账单/审批记录 | 建议 API 与 `agent-worker` 同批发布并执行带 `REDIS_URL` 的 `seed-catalog` |
| **历史含 `growth_trial` 的会话与审计回放** | 兼容。DB 仅软删 Preset，不删除历史会话；`getAiAgentDisplay('growth_trial')` 返回「历史体验员工」 | 无法再新建 `growth_trial` 会话（预期行为）；老会话只读回放正常 | 无顺序依赖 |
| **商家端旧书签直访 `/settings/kyb` 或 `/reach`** | 兼容。`App.tsx` 显式 `<Route>` 守卫自动 `<Navigate to="/workbench" replace />` 单跳重定向至工作台，零 404 / 零空壳页 | 商家端不再展示企业认证与直播/外呼入口 | 前后端可独立发版，建议同步发版使 `sys_nav` 同步移除 `settings_kyb` |
| **管理端历史 KYB 审核与后端 `/kyb/verification-check`** | 100% 兼容。底层表、后端 KYB 路由与管理端只读审核菜单完整保留；管理端旧版编辑表单不传 `systemPackBindings` 时服务端自动继承保留 | 无 | 无 |

---

## 5. 任务分解

| 任务 | 关联模块/决策 | 变更文件（新增/修改/删除） | 前置依赖 | 交付物与验收条件 |
|---|---|---|---|---|
| **T1：共享契约、能力包绑定 Schema、管理端防清空与商业化目录收口** | `packages/shared`, `packages/billing`, `apps/api`（D1、D6） | 修改：`packages/shared/src/system-capability-pack.ts`（新增 `AgentSystemPackBindingSchema`、移除 `settings_kyb`）、`packages/shared/src/agent-preset.ts`（`HarnessRunPolicyInputSchema` 扩展 `systemPackBindings`）、`packages/shared/src/agent.ts`（`HarnessRunPolicyInput`/`ResolvedHarnessRunPolicy`/`resolveHarnessRunPolicy` 保留透传 `systemPackBindings`）、`packages/shared/src/subscription-views.ts`（8 正式+2 隐藏+`growth_trial` 回放兜底+4 员工改名）、`packages/shared/src/agent-team.ts`、`packages/shared/src/asset-icon.ts`、`packages/billing/src/domain/plans.ts`、`catalog-seed-data.ts`（4 套餐同步 `enabledAgents`+`features`+`tempHireableAgents: []`+`allowTempHire: false` 及去“能量点”）、`quota.ts`、`apps/api/src/modules/agent/agent-preset.service.ts`（`createVersion`/`updateDraftVersion` 继承保护 `systemPackBindings`）、`agent-preset-helpers.ts`（`areSystemPackBindingsEqual` 深比较）及对应单测 | 无 | 四档套餐均含 8 位正式员工且 `allowTempHire === false`；`settings_kyb` 已从深链白名单移除；管理端仅修改 Prompt/步数不传 `systemPackBindings` 时完整保留能力包配置；`shared`/`billing` 单测全绿（AC-02, AC-07, AC-08） |
| **T2：Runtime 按岗能力包剪枝、只读标注核查、双桶恢复与多轮对练续态** | `packages/agent-runtime`, `apps/agent-worker`（D1、D2、D3） | 修改：`packages/agent-runtime/src/core/system-capability-pack.ts`（`packBindings` 剪枝、`preloadedPackCodes`、`resolveToolForContext` 双桶合并查找）、`engine-prepare.ts`（统一总管家与专项员工挂载/续载/`webSearchMode` 路径 + 专项目录注入 + `detectSalesRoleplayState` 多轮对练续态尾注）、`step-loop-tools.ts`（`preloadedPackCodes` 防误拒 + 更新拒绝文案）、`turn-recovery.ts`（`TurnRecoveryDeps` 增 `presetVersion` 与扩展 `resolveSystemPackTool`）、`turn-recovery-signals.ts`（L101 & L170 透传 `agentCode` & `presetVersion`）、`apps/agent-worker/src/turn-poller.ts`（`TurnPollerDeps` 与 L432-445 透传 `agentCode` & `presetVersion`）、`worker-app.ts`（L1694 按版本锁解析 `packBindings`）；补标 `isReadOnly`：`apps/agent-worker/src/system-packs/sys-wecom.pack.ts`（`sys_wecom_daily_brief`）、`sys-lead.pack.ts`（`sys_lead_list`/`sys_lead_roi_summary`）、`sys-assets.pack.ts`、`sys-store-team.pack.ts`（`sys_store_list`）；清理 `sys-nav.pack.ts` `usageGuide`「企业认证」文案；新增/更新单测 `system-capability-pack.test.ts`、`engine-prepare.test.ts`、`turn-recovery.test.ts` | T1 | 专项员工严格按 `systemPackBindings` 剪枝挂载且初始预载工具数 ≤ 22；单测覆盖：① `pack.preload=false` + `binding.preload=true` 跨 Worker 恢复成功；② `READ_ONLY` 包写工具在 Turn 准备与跨 Worker 恢复双端被拦截返回 `null`；③ 多轮对练第 2~3 轮及压缩后保持教练续态、输入“结束对练”输出收官指令（AC-02, AC-03, NFR-02） |
| **T3：7 位核心员工 6 段式提示词 + 26 个生产级官方技能重写与仓储补齐** | `packages/db`（FR-01, FR-03, FR-04, FR-05） | 修改：`packages/db/src/repositories/agent-skill.repo.ts`（`CreateAgentSkillInput`/`UpdateAgentSkillInput`/`create`/`update` 支持 `requiredSystemPacks`）、`packages/db/src/seeds/agent-presets.seed.ts`（7 员工 6 段式提示词 + 岗位 `systemPackBindings` + 收口 `geo` 重复工具 + `legal` 保持基础形态）、`packages/db/src/seeds/agent-skills.seed.ts`（`OfficialSkillSeedSpec` 增 `requiredSystemPacks`/`requiredTools`，重写 26 个生产级技能 + 保留 `legal` 3 个）、`packages/db/src/seeds/skill-preparation-defaults.ts` | T1, T2 | 7 位核心员工提示词完整满足 6 段式规范；26+3 官方技能均具备非空示例、起手词与真实 `requiredSystemPacks`（可写入 DB）且零黑话（AC-01, AC-03, AC-04, AC-05） |
| **T4：Zero-Overwrite 种子平滑升级与 `catalog_skus` 全字段刷新 + 缓存失效** | `packages/db`, `apps/api`（D4、D5） | 修改：`packages/db/src/seeds/agent-presets.seed.ts`（复用已有 `listVersionsPlatform`，落地版本+主表状态+`updatedAt`+一次性 `SEED_907_HIDE_NOTE` 四重保护）、`packages/db/src/seeds/agent-skills.seed.ts`（含 `requiredSystemPacks` 差异比对、旧占位/退役技能软删、隐藏技能停用）、`apps/api/src/modules/catalog-pricing/catalog-pricing.seed.ts`（按 `updateSkuWithSnapshot` 真实签名同步 `enabledAgents`+`features`+`tempHireableAgents:[]`+`allowTempHire:false` 并接入可选 `cache.invalidateActiveSkus()`）、`apps/api/scripts/seed-catalog.ts`（有 `REDIS_URL` 时注入 Redis 缓存端口）；新增真机 PG + Redis 集成测试 | T3 | 本地真机 PG + Redis 集成测试验证：① 未改写种子自动升级；② 人工改写版本、人工仅停用正式员工、人工重启 `live_host`、人工改写/软删 Skill、人工改价 SKU 100% 受保护；③ 老库预置旧 `enabledAgents`/`tempHireableAgents` 并灌入 Redis 缓存，执行 `seedCatalogAndPricing` 后调用 `loadPlanAgentAccessPolicy` 实时返回 8 位全员且 `tempHireableAgents` 为空；④ 连续跑 2 次第 2 次变更数为 0、零脏数据残留（AC-06, AC-07） |
| **T5：商家端、管理端与 `@lingshu/ui` 入口收口与文案刷新** | `apps/web-merchant`, `apps/web-admin`, `packages/ui`（D6、UI 门禁） | 修改：`apps/web-merchant/src/router/routes.tsx`（移除一级导航 `reach` 与设置项 `kyb`、清 `'kyb.submit'`）、`apps/web-merchant/src/App.tsx`（显式添加 `/reach`、`/reach/*`、`/settings/kyb`、`/settings/kyb/*` 重定向 `/workbench`、从 `/settings` 守卫移除 `'kyb.submit'`）、`layout/MerchantAppShell.tsx`（移除 `<KybGateModal />`）、`session/merchant-session.tsx`（清理 `openKybPrompt` 触发入口与 `'reach'` 默认权益）、`pages/agents/{AgentsPresetsTab.tsx,team-card-rules.ts}`、`pages/billing/{DowngradeDialog,CreditPackModal,MerchantBillingPage,PricingCatalogModal}.tsx`、`packages/ui/src/ai/{mecha-canvas.ts,mecha-parts.tsx}`、`apps/web-admin/src/gallery/sections/AiTeamSection.tsx`、`pages/billing/version-snapshot-helpers.ts` 及受影响前端单测 | T1 | 商家端侧栏无「直播与外呼」与「企业认证」，仅展 8 位正式员工且全可用；零 `KybGateModal` 触发；直访 `/settings/kyb` 与 `/reach` 单跳重定向 `/workbench`；去“按次雇佣/能量点”旧文案；**对全部改动 UI 文件执行 `web-design-guidelines` 离线逐行审计（P0/P1 清零）**（AC-07, AC-08, AC-09） |
| **T6：全链路真机集成测试、业务场景验证与静态门禁收口** | 全仓（AC-02~AC-09） | 补齐/更新 `apps/agent-worker` 与 `apps/api` 真机 PG+Redis 集成测试（覆盖：① 专项员工跨角色/跨套餐剪枝与 L2 确认卡跨 Worker 恢复；② 管理端 `createVersion`/`updateDraftVersion` 编辑不丢 `systemPackBindings`；③ AI 销冠教练权限正反例、资产反哺与连续 3 轮对练+收官；④ 经营分析大脑单店/多店自适应；⑤ 未 KYB 商家主流程畅通 + `/kyb/verification-check` 与显式 `allowTempHire: true` 引擎能力回归）；运行 `pnpm check:constraints` 与受影响包 `typecheck` | T2, T4, T5 | `pnpm check:constraints`（30/30 + T1/T2 + U1–U8）全绿；本地真机 PG + Redis 集成测试全绿且零脏数据残留（AC-09） |
