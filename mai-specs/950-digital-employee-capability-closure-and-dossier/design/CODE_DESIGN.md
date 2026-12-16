# 950 代码设计附录（for review check）

> 返回主方案：[TECH_DESIGN.md](./TECH_DESIGN.md) | 需求真源：[PRD.md](../spec/PRD.md) | 代码基线：`main @ 83052a1`  
> **说明**：本附录仅用于架构与核心逻辑评审（设计示意，非已实现/可运行源码），聚焦类型契约、数据库 Schema、3 项 P0 运行时修复、防脏原子清理与四元聚合查询的决定性分支。外围 CRUD 样板省略。

---

## 1. 四元标准分类字典与契约（`packages/shared`）

**拟新增文件**：`packages/shared/src/agent-capability-catalog.ts`（由 `packages/shared/src/index.ts` 统一重导出）  
**修改文件**：`packages/shared/src/agent-preset.ts`、`packages/shared/src/agent.ts`、`packages/shared/src/agent-team.ts`、`packages/shared/src/kb.ts`、`packages/shared/src/capability.ts`

```ts
// [设计示意] packages/shared/src/agent-capability-catalog.ts
import { z } from 'zod';

/** 1. 员工职责分类（Hero 专属 ORCHESTRATION + 5 个专项筛选类） */
export const AGENT_ROLE_CATEGORIES = [
  'ORCHESTRATION',
  'CONTENT_GROWTH',
  'CUSTOMER_FOLLOWUP',
  'SALES_CONVERSION',
  'BUSINESS_ANALYTICS',
  'COMPLIANCE_RISK',
] as const;
export type AgentRoleCategory = (typeof AGENT_ROLE_CATEGORIES)[number];
export const AgentRoleCategorySchema = z.enum(AGENT_ROLE_CATEGORIES);

export const AGENT_ROLE_CATEGORY_LABELS: Readonly<Record<AgentRoleCategory, string>> = {
  ORCHESTRATION: '全局统筹',
  CONTENT_GROWTH: '内容获客',
  CUSTOMER_FOLLOWUP: '客户跟进',
  SALES_CONVERSION: '销售转化',
  BUSINESS_ANALYTICS: '经营分析',
  COMPLIANCE_RISK: '合规风控',
};

/** 2. 技能标准分类（7 类；system_ops 仅管理端可见并默认绑定总管家） */
export const SKILL_CATEGORIES = [
  'content_growth',
  'customer_followup',
  'sales_conversion',
  'business_analytics',
  'compliance_risk',
  'system_ops',
  'general',
] as const;
export type SkillCategory = (typeof SKILL_CATEGORIES)[number];
export const SkillCategorySchema = z.enum(SKILL_CATEGORIES);

export const MERCHANT_VISIBLE_SKILL_CATEGORIES = [
  'content_growth',
  'customer_followup',
  'sales_conversion',
  'business_analytics',
  'compliance_risk',
  'general',
] as const;
export const MerchantSkillCategorySchema = z.enum(MERCHANT_VISIBLE_SKILL_CATEGORIES);

export const SKILL_CATEGORY_LABELS: Readonly<Record<SkillCategory, string>> = {
  content_growth: '内容获客',
  customer_followup: '客户跟进',
  sales_conversion: '销售转化',
  business_analytics: '经营分析',
  compliance_risk: '合规风控',
  system_ops: '系统操作',
  general: '通用方法',
};

/** 3. 连接器能力分类（7 类单选主类） */
export const CONNECTOR_CAPABILITY_CATEGORIES = [
  'social_media',
  'local_life',
  'crm_im',
  'voice_comm',
  'ecommerce_live',
  'data_bi',
  'office_general',
] as const;
export type ConnectorCapabilityCategory = (typeof CONNECTOR_CAPABILITY_CATEGORIES)[number];
export const ConnectorCapabilityCategorySchema = z.enum(CONNECTOR_CAPABILITY_CATEGORIES);

export const CONNECTOR_CAPABILITY_CATEGORY_LABELS: Readonly<Record<ConnectorCapabilityCategory, string>> = {
  social_media: '社媒与内容平台',
  local_life: '本地生活与搜索',
  crm_im: '企微与私域客户',
  voice_comm: '语音外呼与通信',
  ecommerce_live: '电商与直播平台',
  data_bi: '经营数据与门店系统',
  office_general: '通用办公与效率',
};

/** 4. 知识库业务分类（6+1 下拉标准分类） */
export const KB_BIZ_SCOPE_CATEGORIES = [
  'brand_product',
  'marketing_campaign',
  'service_faq',
  'sales_script',
  'compliance_legal',
  'store_operations',
  'general',
] as const;
export type KbBizScopeCategory = (typeof KB_BIZ_SCOPE_CATEGORIES)[number];
export const KbBizScopeCategorySchema = z.enum(KB_BIZ_SCOPE_CATEGORIES);

export const KB_BIZ_SCOPE_CATEGORY_LABELS: Readonly<Record<KbBizScopeCategory, string>> = {
  brand_product: '品牌与产品服务',
  marketing_campaign: '活动与营销素材',
  service_faq: '接待规范与常见问答',
  sales_script: '销售与回访话术',
  compliance_legal: '合规与合同条款',
  store_operations: '门店经营与复盘指标',
  general: '通用资料',
};

/** 5. 员工连接器权限上界策略（D2） */
export const AGENT_CONNECTOR_POLICY_MODES = ['NONE', 'ALL', 'ALLOWLIST'] as const;
export type AgentConnectorPolicyMode = (typeof AGENT_CONNECTOR_POLICY_MODES)[number];
export const AgentConnectorPolicySchema = z.object({
  mode: z.enum(AGENT_CONNECTOR_POLICY_MODES).default('ALL'),
  allowedCategories: z.array(ConnectorCapabilityCategorySchema).default([]),
  allowedConnectorIds: z.array(z.string().trim().min(1).max(64)).default([]),
});
export type AgentConnectorPolicy = z.infer<typeof AgentConnectorPolicySchema>;

/** 6. 员工知识库默认检索策略（D3） */
export const AGENT_KB_POLICY_MODES = ['NONE', 'ALL', 'SCOPED'] as const;
export type AgentKbPolicyMode = (typeof AGENT_KB_POLICY_MODES)[number];
export const AgentKbPolicySchema = z.object({
  mode: z.enum(AGENT_KB_POLICY_MODES).default('ALL'),
  recommendedBizScopes: z.array(KbBizScopeCategorySchema).default([]),
  recommendedPlatformKbIds: z.array(z.string().trim().min(1).max(64)).default([]),
});
export type AgentKbPolicy = z.infer<typeof AgentKbPolicySchema>;

/** 7. 档案 Tab 1 下半区「开始前需要什么」摘要 */
export const AgentProfileGuideSchema = z.object({
  userProvides: z.string().trim().max(200).optional(),
  dataScopeSummary: z.string().trim().max(200).optional(),
  boundarySummary: z.string().trim().max(200).optional(),
});
export type AgentProfileGuide = z.infer<typeof AgentProfileGuideSchema>;

/** 商家私有技能置顶上限常量 */
export const TENANT_AGENT_PINNED_SKILL_MAX = 2;
```

**审查要点**：
- `MerchantSkillCategorySchema` 在 Zod 入口层即排除 `system_ops`，避免商家端通过任意 API 构造系统操作技能。
- 零历史兼容映射：不保留任何旧分类枚举转换函数，存量数据在 Migration `0036` 中一次性清洗完成；同时在 `agent-preset.ts` 等共享契约中彻底删除 `allowExternalConnectors`。

---

## 2. 数据库 Schema 与租户绑定仓储（`packages/db`）

**拟新增迁移**：`packages/db/migrations/0036_digital_employee_capability_closure.sql`  
**修改 Schema**：`packages/db/src/schema/agent.ts`、`packages/db/src/schema/kb.ts`  
**拟新增仓储**：`packages/db/src/repositories/tenant-agent-binding.repo.ts`

```ts
// [设计示意] packages/db/src/schema/agent.ts — 新增表 tenant_agent_bindings
export const tenantAgentBindings = pgTable(
  'tenant_agent_bindings',
  {
    id: text('id').primaryKey(), // Branded ID: abind_*
    tenantId: text('tenant_id').notNull(),
    agentCode: text('agent_code').notNull(),
    boundKbIds: jsonb('bound_kb_ids').$type<string[]>().notNull().default([]),
    assignedSkillCodes: jsonb('assigned_skill_codes').$type<string[]>().notNull().default([]),
    pinnedSkillCodes: jsonb('pinned_skill_codes').$type<string[]>().notNull().default([]),
    updatedBy: text('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex('ux_tenant_agent_bindings_tenant_agent').on(table.tenantId, table.agentCode),
    index('idx_tenant_agent_bindings_tenant').on(table.tenantId),
  ],
);
```

```ts
// [设计示意] packages/db/src/repositories/tenant-agent-binding.repo.ts
import { createTenantScope, type PlatformTx, type TenantTx } from '../client.js';
import { tenantAgentBindings } from '../schema/agent.js';
import { eq, sql } from 'drizzle-orm';
import type { TenantId, UserId } from '@lingshu/shared';

/** 构造单条原子 SQL 表达式：从 JSONB 字符串数组中剔除指定元素（消除读-改-写并发竞态） */
function jsonbRemoveTextElement(column: typeof tenantAgentBindings.boundKbIds, target: string) {
  return sql<string[]>`COALESCE(
    (SELECT jsonb_agg(elem) FROM jsonb_array_elements_text(${column}) AS elem WHERE elem <> ${target}),
    '[]'::jsonb
  )`;
}

export const tenantAgentBindingRepository = {
  /** 商家侧批量读取本租户全部员工绑定（1 次 DB 往返，供团队页与档案复用） */
  async listByTenant(tx: TenantTx, tenantId: TenantId) {
    const scope = createTenantScope(tx, tenantId);
    return scope.selectFrom(tenantAgentBindings);
  },

  async findByAgentCode(tx: TenantTx, tenantId: TenantId, agentCode: string) {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(tenantAgentBindings, eq(tenantAgentBindings.agentCode, agentCode));
    return rows[0] ?? null;
  },

  /** 预检：查询本租户中绑定了指定 kbId 的员工列表（命中 GIN 索引） */
  async listAgentCodesReferencingKb(tx: TenantTx, tenantId: TenantId, kbId: string): Promise<string[]> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(
      tenantAgentBindings,
      sql`${tenantAgentBindings.boundKbIds} @> ${JSON.stringify([kbId])}::jsonb`,
    );
    return rows.map((r) => r.agentCode);
  },

  /** 预检：查询本租户中归属或置顶了指定 skillCode 的员工列表 */
  async listAgentRefsBySkillCode(
    tx: TenantTx,
    tenantId: TenantId,
    skillCode: string,
  ): Promise<Array<{ readonly agentCode: string; readonly isPinned: boolean }>> {
    const scope = createTenantScope(tx, tenantId);
    const rows = await scope.selectFrom(
      tenantAgentBindings,
      sql`${tenantAgentBindings.assignedSkillCodes} @> ${JSON.stringify([skillCode])}::jsonb
          OR ${tenantAgentBindings.pinnedSkillCodes} @> ${JSON.stringify([skillCode])}::jsonb`,
    );
    return rows.map((r) => ({
      agentCode: r.agentCode,
      isPinned: r.pinnedSkillCodes.includes(skillCode),
    }));
  },

  /** 单条原子 SQL 批量剔除租户下所有员工对指定 skillCode 的归属与置顶引用（1 次 DB 往返，零并发丢更新） */
  async removeSkillCodeReferences(tx: TenantTx, tenantId: TenantId, skillCode: string, actorUserId: UserId) {
    const scope = createTenantScope(tx, tenantId);
    const updated = await scope.update(
      tenantAgentBindings,
      {
        assignedSkillCodes: jsonbRemoveTextElement(tenantAgentBindings.assignedSkillCodes, skillCode),
        pinnedSkillCodes: jsonbRemoveTextElement(tenantAgentBindings.pinnedSkillCodes, skillCode),
        updatedBy: actorUserId,
        updatedAt: new Date(),
      },
      sql`${tenantAgentBindings.assignedSkillCodes} @> ${JSON.stringify([skillCode])}::jsonb
          OR ${tenantAgentBindings.pinnedSkillCodes} @> ${JSON.stringify([skillCode])}::jsonb`,
    );
    return updated.length;
  },

  /** 单条原子 SQL 批量剔除租户下所有员工对指定 kbId 的精准绑定 */
  async removeKbIdReferences(tx: TenantTx, tenantId: TenantId, kbId: string, actorUserId: UserId) {
    const scope = createTenantScope(tx, tenantId);
    const updated = await scope.update(
      tenantAgentBindings,
      {
        boundKbIds: jsonbRemoveTextElement(tenantAgentBindings.boundKbIds, kbId),
        updatedBy: actorUserId,
        updatedAt: new Date(),
      },
      sql`${tenantAgentBindings.boundKbIds} @> ${JSON.stringify([kbId])}::jsonb`,
    );
    return updated.length;
  },

  /** 平台管理端：统计并单条原子 SQL 批量清理跨租户对某平台官方库的精准绑定引用（仅 PlatformTx） */
  async countTenantsReferencingKbPlatform(tx: PlatformTx, kbId: string): Promise<number> {
    const rows = await tx
      .select({ id: tenantAgentBindings.id })
      .from(tenantAgentBindings)
      .where(sql`${tenantAgentBindings.boundKbIds} @> ${JSON.stringify([kbId])}::jsonb`);
    return rows.length;
  },

  async removeKbIdReferencesPlatform(tx: PlatformTx, kbId: string): Promise<number> {
    const updated = await tx
      .update(tenantAgentBindings)
      .set({
        boundKbIds: jsonbRemoveTextElement(tenantAgentBindings.boundKbIds, kbId),
        updatedAt: new Date(),
      })
      .where(sql`${tenantAgentBindings.boundKbIds} @> ${JSON.stringify([kbId])}::jsonb`)
      .returning({ id: tenantAgentBindings.id });
    return updated.length;
  },
};
```

**审查要点**：
- 所有租户侧方法均声明 `tx: TenantTx, tenantId: TenantId` 并使用 `createTenantScope`，满足门禁 T1/T2 与运行时 SQL 熔断守卫。
- 跨租户清理方法命名以 `*Platform` 结尾且事务类型为互斥的 `PlatformTx`。
- 全部防脏清理（含 `agent-preset.repo.ts` 与 `agent-skill.repo.ts` 中的平台级清理方法）均采用**单条原子 SQL 批量更新 JSONB 数组**，1 次 DB 往返完成批量剔除并消除并发读-改-写丢更新窗口（满足 `AGENTS.md` 硬约束 #11）。

---

## 3. 三项 P0 运行时修复与 KB 精准分流（`packages/agent-runtime` / `packages/capability-hub` / `apps/agent-worker`）

### 3.1 P0-1：连接器权限上界三方交集（FR-15）

**修改文件**：
- `packages/capability-hub/src/services/runtime-bridge.service.ts`
- `packages/agent-runtime/src/core/engine-prepare.ts`
- `packages/agent-runtime/src/core/step-loop-tools.ts`

```ts
// [设计示意] packages/capability-hub/src/services/runtime-bridge.service.ts
export function isConnectorAllowedByPolicy(
  connector: { readonly id: string; readonly slug: string; readonly category: string },
  policy: AgentConnectorPolicy,
): boolean {
  if (policy.mode === 'NONE') return false;
  if (policy.mode === 'ALL') return true;
  // ALLOWLIST：命中连接器 ID / slug 或命中所选能力主分类即放行
  if (policy.allowedConnectorIds.includes(connector.id) || policy.allowedConnectorIds.includes(connector.slug)) {
    return true;
  }
  return policy.allowedCategories.includes(connector.category as ConnectorCapabilityCategory);
}

// resolveConnectorTools / resolveToolsForSkill 统一追加 policy 参数：
// 1. 先按 policy 过滤，被 policy 拦下的归入 blockedByPolicyConnectors（与未启用/缺失的 missingConnectors 区分）
// 2. 再按门店已启用且已授权连接器交集解析工具 Spec
```

```ts
// [设计示意] packages/agent-runtime/src/core/step-loop-tools.ts — maybeMountToolsFromMetaOutput
const connectorPolicy =
  (pluginCtx.state.get('agentConnectorPolicy') as AgentConnectorPolicy | undefined) ?? {
    mode: 'ALL',
    allowedCategories: [],
    allowedConnectorIds: [],
  };

if (toolName === 'skill_load') {
  const reqConns = Array.isArray(parsed.requiredConnectors) ? (parsed.requiredConnectors as string[]) : [];
  const reqTools = Array.isArray(parsed.requiredTools) ? (parsed.requiredTools as string[]) : [];
  if (reqConns.length === 0) return rawOutput;

  // P0-1 核心修复：connectorPolicy.mode === 'NONE' 时直接阻断挂载并引导降级产草稿
  if (connectorPolicy.mode === 'NONE') {
    return JSON.stringify({
      ...parsed,
      mountedTools: [],
      blockedByPolicyConnectors: reqConns,
      degradedMessage: '当前数字员工岗位权限禁止接入外部系统，已跳过外部工具挂载；请基于已有资料直接产出草稿或建议。',
    });
  }

  const resolved = await capabilityProvider.resolveToolsForSkill(
    pluginCtx.scope.tenantContext,
    reqConns,
    reqTools,
    pluginCtx.input.selectedConnectorIds,
    connectorPolicy, // 强制在三方交集层过滤 ALLOWLIST
  );
  const mounted = mountDynamicToolsIntoRun(pluginCtx, resolved.tools);
  return JSON.stringify({
    ...parsed,
    mountedTools: mounted,
    ...(resolved.blockedByPolicyConnectors.length > 0
      ? {
          blockedByPolicyConnectors: resolved.blockedByPolicyConnectors,
          degradedMessage: `受岗位权限边界限制，未挂载外部连接器：${resolved.blockedByPolicyConnectors.join(', ')}；请先基于已有资料降级产出草稿。`,
        }
      : {}),
    ...(resolved.missingConnectors.length > 0
      ? {
          missingConnectors: resolved.missingConnectors,
          degradedMessage: `该技能依赖的连接器当前未启用或不可用：${resolved.missingConnectors.join(', ')}`,
        }
      : {}),
  });
}
```

### 3.2 P0-2：`selectedSkillCodes` 不误收窄自动发现 + `skill_load` 白名单与 `system_ops` 隔离（FR-16 / BR-10）

**修改文件**：
- `packages/agent-runtime/src/adapters/db-skill-catalog.ts`
- `packages/agent-runtime/src/core/engine-prepare.ts`

```ts
// [设计示意] packages/agent-runtime/src/adapters/db-skill-catalog.ts
export interface SkillResolveOptions {
  /** null = 自动发现全部可见技能（如总管家）；string[] = 官方显式白名单 */
  readonly boundSkillCodes?: readonly string[] | null;
  /** 门店在 tenant_agent_bindings 中归属给当前员工的私有技能 code */
  readonly tenantAssignedSkillCodes?: readonly string[];
  /** 是否为 AI 经营总管家（仅总管家可发现/加载 category='system_ops' 技能） */
  readonly isOrchestrator?: boolean;
}

export function filterSkillsForAgent(
  mergedSkills: readonly EffectiveSkill[],
  opts?: SkillResolveOptions,
): EffectiveSkill[] {
  const isOrchestrator = opts?.isOrchestrator === true;
  // BR-10：非总管家绝对不可见/不可加载 system_ops 系统操作技能
  const visibilityFiltered = isOrchestrator
    ? mergedSkills
    : mergedSkills.filter((s) => s.category !== 'system_ops');

  // boundSkillCodes === null：允许自动发现全部可见技能（含全量门店私有技能）
  if (opts?.boundSkillCodes === null || opts?.boundSkillCodes === undefined) {
    return visibilityFiltered;
  }

  // boundSkillCodes 为显式数组：仅放行「官方白名单 ∪ 门店归属给该员工的私有技能」
  const allowedSet = new Set<string>([
    ...opts.boundSkillCodes,
    ...(opts.tenantAssignedSkillCodes ?? []),
  ]);
  return visibilityFiltered.filter((s) => allowedSet.has(s.skillCode));
}
```

```ts
// [设计示意] packages/agent-runtime/src/core/engine-prepare.ts
const isOrchestrator = preset.interactionMode === 'orchestrator_hub';
const tenantBinding = await deps.tenantAgentBindingPort?.findByAgentCode(input.ctx.tenantId, agentCode);
const skillResolveOpts: SkillResolveOptions = {
  // P0-2 核心修复：绝不用 input.selectedSkillCodes 覆盖或收窄 boundSkillCodes=null
  boundSkillCodes: isOrchestrator ? null : preset.boundSkillCodes,
  tenantAssignedSkillCodes: isOrchestrator ? undefined : (tenantBinding?.assignedSkillCodes ?? []),
  isOrchestrator,
};

// 1. 构建 Layer 2 技能目录摘要（保持完整可见范围）
const skillSummary = await deps.skillCatalog.buildCatalogSummary(input.ctx, agentCode, skillResolveOpts);

// 2. 用户 '/' 显式点选的 selectedSkillCodes：在白名单内首轮直载正文，减少 1 轮推理
if (input.selectedSkillCodes?.length) {
  const preloadedContents: string[] = [];
  for (const code of input.selectedSkillCodes) {
    const skill = await deps.skillCatalog.loadSkillContent(input.ctx, code, skillResolveOpts);
    if (skill) {
      preloadedContents.push(`### [已预载技能] ${skill.title} (${skill.skillCode})\n${skill.content}`);
    }
  }
  if (preloadedContents.length > 0) {
    pluginCtx.systemPromptExtras.push(preloadedContents.join('\n\n'));
  }
}

// 3. 按当前 run 作用域重绑定 skill_load 工具（注意：skill_load 为静态工具，初始 runToolSession 为空，必须检测 availableTools）
if (pluginCtx.availableTools.some((t) => t.name === 'skill_load')) {
  pluginCtx.runToolSession.set(
    'skill_load',
    createScopedSkillLoadTool(deps.skillCatalog, skillResolveOpts),
  );
}
```

### 3.3 P0-3：总管家委派透传上下文、保留专项工具集与分岗 `kb_search`（FR-17）

**修改文件**：
- `packages/agent-runtime/src/core/engine.ts`、`packages/agent-runtime/src/core/types.ts`、`packages/agent-runtime/src/core/engine-prepare.ts`
- `packages/agent-runtime/src/core/collaboration-call.ts`
- `apps/agent-worker/src/adapters/pg-delegation-handoff.adapter.ts`、`apps/agent-worker/src/turn-poller.ts`
- `packages/kb/src/services/kb-search.service.ts`

```ts
// [设计示意] packages/agent-runtime/src/core/engine.ts
// 1. 删除 allowExternalConnectors 引用，全面改用 preset.connectorPolicy（F-03）
const allowExternal = preset.connectorPolicy.mode !== 'NONE';

// 2. 彻底删除 collab.allowedTools 剪枝分支（原 L203-205, L216）；子员工直接保留自身 preset.allowedTools
const collab = input.collaboration;
if (collab && !input.dryRun) {
  const tools = [];
  if (preset.allowedTools.includes('handoff_to_agent')) {
    tools.push(createHandoffToAgentTool());
  }
  if (collab.depth < 2 && preset.allowedTools.includes('delegate_to_agent')) {
    tools.push(createDelegateToAgentTool());
  }
  mountDynamicToolsIntoRun(pluginCtx, tools);
}

// 3. prepareRunContext 显式传入 deps.kbSearchPort 与 deps.tenantAgentBindingPort（F-02）
```

```ts
// [设计示意] packages/agent-runtime/src/core/collaboration-call.ts
const result = await collaboration.delegation.dispatchBatch(ctx, {
  sessionId, parentThreadId: threadId, parentTurnId: turnId, parentRunId: runId,
  parentStepSeq: step, toolCallId, parentFencingToken: fencingToken,
  parentDepth: collaboration.depth,
  parentAgentCode: agentCode,
  delegateTargetCodes: collabMeta?.delegateTargetCodes ?? null,
  // P0-3 修复 1：透传本轮用户点选的技能与连接器上下文
  selectedSkillCodes: input.selectedSkillCodes,
  selectedConnectorIds: input.selectedConnectorIds,
  remainingParentCredits: credits, mode, tasks,
});
```

```ts
// [设计示意] apps/agent-worker/src/adapters/pg-delegation-handoff.adapter.ts & turn-poller.ts
// P0-3 修复 2：彻底删除 intersectTools 死函数与 narrowedAllowedTools 计算/写入；
// executionOptions 显式透传 selectedSkillCodes 与 selectedConnectorIds（turn-poller.ts:418-419 已现成读取）：
executionOptions: {
  entitlements: ctx.entitlements,
  maxRunCredits: childBudget,
  delegationId: newDelegationId,
  delegationMode: input.mode,
  ...(input.selectedSkillCodes?.length ? { selectedSkillCodes: input.selectedSkillCodes } : {}),
  ...(input.selectedConnectorIds?.length ? { selectedConnectorIds: input.selectedConnectorIds } : {}),
  ...(ctx.traceparent ? { traceparent: ctx.traceparent } : {}),
},
// turn-poller.ts:400 同步删除 allowedTools: opts.narrowedAllowedTools 透传。
// 子员工执行时由 engine-prepare 按自身版本 allowedTools、connectorPolicy、boundSkillCodes、boundKbIds + 租户套餐 + 用户 RBAC 独立校验。
```

```ts
// [设计示意] packages/agent-runtime/src/core/engine-prepare.ts — 分岗 kb_search 范围注入（F-02）
export type EffectiveKbSearchScope =
  | { readonly mode: 'NONE' }
  | { readonly mode: 'ALL' }
  | { readonly mode: 'EXPLICIT_IDS'; readonly kbIds: readonly string[] }
  | {
      readonly mode: 'SCOPED';
      readonly bizScopes: readonly string[];
      readonly platformKbIds: readonly string[];
    };

export function resolveEffectiveKbSearchScope(
  kbPolicy: AgentKbPolicy,
  boundKbIds: readonly string[],
  isOrchestrator: boolean,
): EffectiveKbSearchScope {
  if (isOrchestrator) return { mode: 'ALL' };
  if (boundKbIds.length > 0) return { mode: 'EXPLICIT_IDS', kbIds: boundKbIds };
  if (kbPolicy.mode === 'NONE') return { mode: 'NONE' };
  if (kbPolicy.mode === 'ALL') return { mode: 'ALL' };
  return {
    mode: 'SCOPED',
    bizScopes: kbPolicy.recommendedBizScopes,
    platformKbIds: kbPolicy.recommendedPlatformKbIds,
  };
}

// 注意：kb_search 为静态工具，初始 runToolSession 为空，必须基于 availableTools 判断与过滤
const kbScope = resolveEffectiveKbSearchScope(preset.kbPolicy, tenantBinding?.boundKbIds ?? [], isOrchestrator);
if (kbScope.mode === 'NONE') {
  pluginCtx.availableTools = pluginCtx.availableTools.filter((t) => t.name !== 'kb_search');
  pluginCtx.runToolSession.delete('kb_search');
} else if (
  (kbScope.mode === 'EXPLICIT_IDS' || kbScope.mode === 'SCOPED') &&
  pluginCtx.availableTools.some((t) => t.name === 'kb_search') &&
  deps.kbSearchPort
) {
  pluginCtx.runToolSession.set('kb_search', createScopedKbSearchTool(deps.kbSearchPort, kbScope));
}
```

```ts
// [设计示意] packages/kb/src/services/kb-search.service.ts — SCOPED 模式并集逻辑（F-05）
// 1) 租户自有库：当显式限制了 recommendedPlatformKbIds 且 bizScopes 为空数组时跳过，否则按 bizScopes / kbIds 过滤
const skipOwnForScopedPlatformOnly =
  !input.kbIds?.length &&
  input.bizScopes !== undefined &&
  input.bizScopes.length === 0 &&
  Boolean(input.recommendedPlatformKbIds?.length);

// 2) 已挂载平台库：SQL 层只传 kbIds: targetMountedIds（不传 bizScopes，避免 SQL AND 变交集），再在内存中取并集
let platformKbs: KnowledgeBaseRow[] = [];
if (mountedPlatformKbIds.length > 0) {
  const targetMountedIds = input.kbIds?.length
    ? mountedPlatformKbIds.filter((id) => input.kbIds!.includes(id))
    : mountedPlatformKbIds;
  if (targetMountedIds.length > 0) {
    const mountedPublished = await withTenantTransaction(deps.db, PLATFORM_TENANT_ID, (tx) =>
      kbRepository.listByTenant(tx, PLATFORM_TENANT_ID, {
        scope: 'PLATFORM_SHARED',
        status: 'PUBLISHED',
        kbIds: targetMountedIds,
      }),
    );
    const hasScopedFilter = input.bizScopes !== undefined || input.recommendedPlatformKbIds !== undefined;
    platformKbs = hasScopedFilter
      ? mountedPublished.filter(
          (kb) =>
            Boolean(input.bizScopes?.includes(kb.bizScope)) ||
            Boolean(input.recommendedPlatformKbIds?.includes(kb.id)),
        )
      : mountedPublished;
  }
}
```

**审查要点**：
- `skill_load` 与 `kb_search` 均为静态工具，均以 `pluginCtx.availableTools.some(...)` 为判定基准，并在 `kbScope.mode === 'NONE'` 时直接从 `availableTools` 移除 `kb_search`，避免静态工具穿透 `runToolSession`。
- `kb-search.service.ts` 在 `SCOPED` 模式下对已挂载平台库先查出再在内存按 `bizScopes OR recommendedPlatformKbIds` 取并集，绝不出现 SQL `AND` 误取交集导致的漏检，且始终受当前租户/门店可见性与已挂载平台库约束。

---

## 4. 商家端 4 Tab 职业档案聚合投影规则（`apps/api`）

**拟新增文件**：`apps/api/src/modules/agent/agent-dossier.service.ts`

```ts
// [设计示意] apps/api/src/modules/agent/agent-dossier.service.ts — 精选招式防打架排序（BR-02）
export function resolveFeaturedSkillsForDossier(input: {
  readonly isOrchestrator: boolean;
  readonly featuredSkillCodes: readonly string[] | null;
  readonly boundSkillCodes: readonly string[] | null;
  readonly pinnedSkillCodes: readonly string[];
  readonly visibleSkillsByCode: ReadonlyMap<string, EffectiveSkillDto>;
  readonly maxCount: 3 | 4;
}): FeaturedSkillCardDto[] {
  const result: FeaturedSkillCardDto[] = [];
  const seen = new Set<string>();

  const pushIfValid = (code: string, isPinned: boolean) => {
    if (result.length >= input.maxCount || seen.has(code)) return;
    const skill = input.visibleSkillsByCode.get(code);
    if (!skill || skill.category === 'system_ops') return;
    seen.add(code);
    result.push({
      skillCode: skill.skillCode,
      title: skill.title,
      summary: skill.summary,
      sampleOutputTitle: skill.sampleOutputTitle ?? null,
      sampleOutputContent: skill.sampleOutputContent ?? null,
      starterPrompt: skill.starterPrompt ?? null,
      isTenantPrivate: skill.scope === 'TENANT',
      isPinned,
    });
  };

  // 1. 优先商家置顶的启用态门店私有技能（上限 2 席，总管家不参与置顶）
  if (!input.isOrchestrator) {
    for (const code of input.pinnedSkillCodes.slice(0, TENANT_AGENT_PINNED_SKILL_MAX)) {
      pushIfValid(code, true);
    }
  }
  // 2. 员工版本显式配置的 featuredSkillCodes 有序补齐
  for (const code of input.featuredSkillCodes ?? []) {
    pushIfValid(code, false);
  }
  // 3. 兜底：仅非 null 的 boundSkillCodes 按「有 sampleOutput 优先」补齐（总管家 boundSkillCodes=null 绝不平铺全平台技能）
  if (result.length < input.maxCount && input.boundSkillCodes) {
    const withSample = input.boundSkillCodes.filter((c) => Boolean(input.visibleSkillsByCode.get(c)?.sampleOutputContent));
    const withoutSample = input.boundSkillCodes.filter((c) => !input.visibleSkillsByCode.get(c)?.sampleOutputContent);
    for (const code of [...withSample, ...withoutSample]) {
      pushIfValid(code, false);
    }
  }
  return result;
}
```

---

## 5. 机甲自然眨眼/唤醒/悬停微动效与 4 Tab 固定视口档案组件（`packages/ui`）

**修改文件**：`packages/ui/src/ai/mecha-canvas.ts`、`packages/ui/src/ai/agent-mecha-avatar.tsx`  
**拟新增文件**：`packages/ui/src/ai/agent-dossier-modal.tsx`

```ts
// [设计示意] packages/ui/src/ai/mecha-canvas.ts — 新增 lift 参数（对齐 docs/design/dossier/portrait.js）
export function paintMechaCanvas(
  canvas: HTMLCanvasElement,
  role: string,
  face: 1 | -1 = 1,
  blink = 0, // 0 = 睁眼, 1 = 闭眼
  lift = 0,  // 0 = 静息, 1 = 轻抬头（悬停/聚焦/唤醒）
): void;

// [设计示意] packages/ui/src/ai/agent-mecha-avatar.tsx — 关键 Props 与生命周期约束
export interface AgentMechaAvatarProps {
  readonly roleCode: string;
  readonly size?: AgentMechaAvatarSize;
  readonly face?: 1 | -1;
  readonly animated?: boolean;
  /** 错峰序号（0..N），避免同屏所有卡片同步眨眼 */
  readonly staggerIndex?: number;
  /** 外部悬停/聚焦触发轻抬头（由 AgentTeamCard pointerenter/focusin 控制） */
  readonly lifted?: boolean;
  /** 数值递增时触发一次「唤醒抬头 + 眨眼」（档案弹窗打开时递增） */
  readonly wakeToken?: number;
  /** 弹窗打开时暂停背景卡片眨眼，避免视觉干扰 */
  readonly paused?: boolean;
  readonly decorative?: boolean;
  readonly className?: string;
}
// 生命周期铁律：
// 1. 监听 prefers-reduced-motion: reduce -> 立即停止 rAF 与 timer 并重置 (blink=0, lift=0)
// 2. 监听 document.visibilitychange + IntersectionObserver -> 不可见时暂停调度
// 3. 眨眼曲线严格对齐 dossier/motion.js（560ms：180ms 闭合 / 100ms 保持 / 280ms 睁开），随机间隔 4800~7700ms
```

**审查要点**：
- 所有新增导出（`AgentDossierModal` 及相关子类型）须登记至 `apps/web-admin/src/gallery/registry.ts`（门禁 U5），并在画廊提供状态矩阵与键盘测试。
- 业务侧（`apps/web-merchant` / `apps/web-admin`）零颜色/字阶/圆角/阴影类（门禁 U4），零原生表单控件，零抽屉（`Drawer`）。
