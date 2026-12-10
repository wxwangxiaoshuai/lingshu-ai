# 971 代码设计附录（for review check）

> 关联主文：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：第 5 轮复评通过（已关闭 DR-01 ~ DR-15，对齐 972 `@lingshu/agent-runtime` 四层架构与 H-01~H-15 加固，尚未写入生产源码）

---

## 1. 共享契约与商业化套餐联动

### 1.1 `@lingshu/shared` 契约增量变更（`hitl-handoff.ts` / `a2ui-catalog.ts` / `agent.ts`）

> 位置：`packages/shared/src/hitl-handoff.ts`、`packages/shared/src/a2ui-catalog.ts`、`packages/shared/src/agent.ts`（修改）

```ts
// [拟议代码] packages/shared/src/hitl-handoff.ts
export const HITL_APPROVAL_STATUSES = [
  'PENDING',
  'APPROVED',
  'APPROVED_WITH_EDITS', // 新增：行内改稿通过
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
] as const;

export const OFFICIAL_AI_AGENT_CODES = Object.keys(AI_AGENT_CATALOG) as [
  keyof typeof AI_AGENT_CATALOG,
  ...(keyof typeof AI_AGENT_CATALOG)[],
];
export type OfficialAiAgentCode = keyof typeof AI_AGENT_CATALOG;

/** 去硬编码：支持管理端新建自定义 slug 员工，同时保留 OfficialAiAgentCode 供 Seed/字典强类型引用 */
export const AI_AGENT_CODE_PATTERN = /^[a-z][a-z0-9_]{1,63}$/;
export const AiAgentCodeSchema = z
  .string()
  .trim()
  .regex(AI_AGENT_CODE_PATTERN, '数字员工编码须为 2~64 位小写字母、数字或下划线且以字母开头');
export type AiAgentCode = string;

export const HitlEditableFieldSchema = z.object({
  key: z.string().min(1).max(64),
  label: z.string().min(1).max(64),
  value: z.string().max(10_000),
  multiline: z.boolean().optional(),
  maxLength: z.number().int().positive().max(10_000).optional(),
});

// [拟议代码] packages/shared/src/a2ui-catalog.ts（增量扩展）
// hitl_approval 新增 editableFields 与 progressiveTrust；temp_hire_confirm 新增 approvalId 并放宽 handoffId 为可选
hitl_approval: z.object({
  approvalId: z.string().startsWith('hitl_'),
  level: z.enum(['L1_AUTO', 'L2_INLINE_CONFIRM', 'L3_STRONG_APPROVAL']),
  title: z.string(),
  summary: z.string(),
  estimatedCreditPoints: A2UIBindableNumberSchema.optional(),
  editableFields: z.array(HitlEditableFieldSchema).max(20).optional(),
  progressiveTrust: HitlProgressiveTrustSignalSchema.optional(),
}).strict(),

temp_hire_confirm: z.object({
  approvalId: z.string().startsWith('hitl_'),
  handoffId: z.string().startsWith('hnd_').optional(),
  agentCode: z.string().min(1),
  agentName: z.string().min(1),
  estimatedCreditPoints: z.number().int().min(0),
  sessionScoped: z.boolean().optional(),
}).strict(),

// [拟议代码] packages/shared/src/agent.ts（DR-11：扩展 972 H-14 已收口的 AgentSessionDto）
export interface AgentSessionDto {
  // ...既有字段保持不变
  /** W2-5b 新增：会话锁定的数字员工模板版本号（历史会话为 null） */
  readonly presetVersion?: number | null;
  /** W2-5b 新增：创建会话时若为 LITE 临时雇佣员工返回 true，提示前端首轮将弹出确认卡 */
  readonly tempHireRequired?: boolean;
}
```

### 1.2 套餐双向联动与全链路透传（DR-03）

> 位置：`packages/core-domains/src/subscription/domain/subscription.types.ts`、`packages/billing/src/domain/quota.ts`、`packages/shared/src/tenant.ts`、`apps/api/src/plugins/auth-guard.ts`、`apps/api/src/modules/subscription/subscription-manual.service.ts`（修改）

```ts
// [拟议代码] 1) packages/core-domains/src/subscription/domain/subscription.types.ts
// extractPlanQuotaOverride 增加 customEnabledAgentsOverride 提取
export function extractPlanQuotaOverride(planSnapshot: Record<string, unknown> | null | undefined) {
  // ...既有字段保持不变
  return {
    // ...
    allowTempHire: readBool('allowTempHire'),
    customEnabledAgentsOverride: readBool('_customEnabledAgentsOverride'),
    ...(enabledAgents && enabledAgents.length > 0 ? { enabledAgents } : {}),
  };
}

// [拟议代码] 2) packages/billing/src/domain/quota.ts
// buildTenantEntitlementsSnapshot 持久化 customEnabledAgentsOverride 至 tenants.entitlements_snapshot
export function buildTenantEntitlementsSnapshot(input: {
  readonly planCode: PlanCode;
  readonly subscriptionStatus: SubscriptionStatus;
  readonly planQuotaOverride?: Partial<{
    // ...既有配额字段
    allowTempHire: boolean;
    enabledAgents: readonly string[];
    customEnabledAgentsOverride: boolean;
  }>;
  readonly now: Date;
}): TenantEntitlementsSnapshot {
  const base = PLAN_CATALOG[input.planCode];
  const o = input.planQuotaOverride;
  return {
    // ...既有快照字段
    allowTempHire: o?.allowTempHire ?? base.allowTempHire,
    enabledAgents: [...(o?.enabledAgents ?? base.enabledAgents)],
    ...(o?.customEnabledAgentsOverride ? { customEnabledAgentsOverride: true } : {}),
    canExecuteActiveAiTasks: canExecuteActiveAiTasks(input.subscriptionStatus),
    updatedAt: input.now.toISOString(),
  };
}

// [拟议代码] 3) packages/shared/src/tenant.ts & apps/api/src/plugins/auth-guard.ts
export interface TenantEntitlements {
  readonly planCode?: PlanCode;
  readonly kbIngestConcurrency?: number;
  readonly mediaAsyncConcurrency?: number;
  readonly kbLimitPerTenant?: number;
  readonly cloudConcurrencyLimit?: number;
  /** W2-5b 新增：从 tenants.entitlements_snapshot 透传，供 Agent 模块零反查订阅表调用 checkAgentAccess */
  readonly canExecuteActiveAiTasks?: boolean;
  readonly allowTempHire?: boolean;
  readonly enabledAgents?: readonly string[];
  readonly customEnabledAgentsOverride?: boolean;
}

// auth-guard.ts 构造 req.tenantContext.entitlements：
const snap = (identity.tenant.entitlementsSnapshot ?? {}) as Record<string, unknown>;
entitlements: {
  planCode: quota.planCode,
  cloudConcurrencyLimit: quota.cloudConcurrencyLimit,
  canExecuteActiveAiTasks: snap.canExecuteActiveAiTasks === true,
  allowTempHire: typeof snap.allowTempHire === 'boolean' ? snap.allowTempHire : quota.allowTempHire,
  enabledAgents: Array.isArray(snap.enabledAgents)
    ? snap.enabledAgents.filter((x): x is string => typeof x === 'string')
    : quota.enabledAgents,
  ...(snap.customEnabledAgentsOverride === true ? { customEnabledAgentsOverride: true } : {}),
  ...(kbIngestConcurrency !== undefined ? { kbIngestConcurrency } : {}),
}

// [拟议代码] 4) packages/shared/src/catalog-pricing.ts & packages/billing/src/domain/quota.ts -> checkAgentAccess
// 架构边界：商业化套餐（985 catalog_skus.payload）正向声明 enabledAgents 与 tempHireableAgents；
// 底层 agent_presets 保持纯资产零商业化字段，仅负责自身 status === 'ACTIVE' 可用性判定。
export interface PlanAgentAccessPolicy {
  /** 当前套餐在 985 catalog_skus.payload 中正向声明的内置数字员工编码列表 */
  readonly enabledAgents: readonly string[];
  /** 当前套餐在 985 catalog_skus.payload 中正向声明的允许按次临时雇佣员工编码列表（缺省回落 TEMP_HIREABLE_AGENT_CODES） */
  readonly tempHireableAgents?: readonly string[];
}

export function checkAgentAccess(
  entitlements: Pick<
    TenantEntitlementsSnapshot,
    'canExecuteActiveAiTasks' | 'enabledAgents' | 'allowTempHire'
  > & {
    readonly planCode?: PlanCode;
    readonly customEnabledAgentsOverride?: boolean;
  },
  agentCode: string,
  planAgentPolicy?: PlanAgentAccessPolicy,
): AgentAccessDecision {
  if (!entitlements.canExecuteActiveAiTasks) {
    return { decision: 'DENIED', reasonCode: 'SUBSCRIPTION_INACTIVE' };
  }

  // 1. 若企业租户显式定制过员工清单，单租户定制列表优先；否则优先读取 985 套餐正向配置（对在役老租户实时生效）
  const effectiveEnabledAgents = entitlements.customEnabledAgentsOverride
    ? entitlements.enabledAgents
    : (planAgentPolicy?.enabledAgents ?? entitlements.enabledAgents);

  if (effectiveEnabledAgents.includes(agentCode)) {
    return { decision: 'INCLUDED' };
  }
  if (!entitlements.allowTempHire) {
    return { decision: 'DENIED', reasonCode: 'TEMP_HIRE_NOT_ALLOWED' };
  }

  const hireablePool = planAgentPolicy?.tempHireableAgents ?? TEMP_HIREABLE_AGENT_CODES;
  return hireablePool.includes(agentCode)
    ? { decision: 'TEMP_HIRE_ALLOWED', meterKey: AGENT_TEMP_HIRE_METER_KEY }
    : { decision: 'DENIED', reasonCode: 'AGENT_NOT_HIREABLE' };
}
```

**Review 关注点**：确认 `subscription-manual.service.ts` 仅在 `override?.enabledAgents !== undefined` 时写 `_customEnabledAgentsOverride: true`，且经 `extractPlanQuotaOverride` → `buildTenantEntitlementsSnapshot` → `auth-guard.ts` 全链路无损透传。

---

## 2. ToolPlane 与 HITL 挂起/恢复引擎

### 2.1 共享声明式工具治理注册表、`ToolPlane` 执行顺序与 `HitlGatePort` 对齐（DR-04 / DR-10 / DR-13）

> 位置：`packages/agent-runtime/src/core/hitl-types.ts`（新增）、`packages/agent-runtime/src/core/tool-governance-registry.ts`（新增）、`packages/agent-runtime/src/core/tool-plane.ts`（修改）、`packages/agent-runtime/src/ports/extension-ports.ts`（修改） & `packages/agent-runtime/src/adapters/db-hitl-gate.ts`（新增）

```ts
// [拟议代码] packages/agent-runtime/src/core/tool-governance-registry.ts
// 零执行/Worker 依赖：apps/api（行内改稿 Zod 校验与合规文本提取）与 apps/agent-worker（挂载 execute）共用同一真源
export interface AgentToolGovernanceSpec<TParams extends z.ZodTypeAny = z.ZodTypeAny> {
  readonly name: string;
  readonly description: string;
  readonly parameters: TParams;
  readonly requiredPermission?: PermissionCode;
  readonly hitlLevel?: HitlLevel;
  readonly actionType?: string;
  readonly delegatable?: boolean;
  readonly complianceChannel?: ComplianceChannel;
  readonly extractComplianceText?: (args: z.infer<TParams>) => string;
  readonly editableFieldDefs?: readonly {
    readonly key: string;
    readonly label: string;
    readonly multiline?: boolean;
    readonly maxLength?: number;
  }[];
  readonly isWriteExternal?: boolean;
  /** 可选关联 985 pricing_meters 计量键（不硬编码积分价格，运行时由定价读端口查询展示） */
  readonly meterKey?: string;
}

export class AgentToolGovernanceRegistry {
  private readonly specs = new Map<string, AgentToolGovernanceSpec>();
  register(spec: AgentToolGovernanceSpec): void {
    this.specs.set(spec.name, spec);
  }
  getSpec(toolName: string): AgentToolGovernanceSpec | undefined {
    return this.specs.get(toolName);
  }
  requireSpec(toolName: string): AgentToolGovernanceSpec {
    const spec = this.specs.get(toolName);
    if (!spec) {
      throw AppError.of({ code: 'AGENT_TOOL_NOT_REGISTERED', httpStatus: 422, message: `未注册工具治理契约：${toolName}` });
    }
    return spec;
  }
}

// [拟议代码] packages/agent-runtime/src/ports/extension-ports.ts（对齐 972 已固化 HitlBeforeToolDecision）
export interface HitlEvaluateInput {
  readonly ctx: TenantContext;
  readonly sessionId: SessionId;
  readonly runId: AgentRunId;
  readonly agentCode: string;
  readonly toolCallId: string;
  readonly toolName: string;
  readonly args: unknown;
  /** DR-10 新增：透传当前 Preset 动作级 HITL 覆写与挂起检查点引用 */
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
  readonly checkpointRef?: {
    readonly archiveVersion: number;
    readonly stepIndex: number;
    readonly toolCallId: string;
    readonly complianceChannel?: ComplianceChannel;
  };
}
// HitlGatePort.evaluateBeforeTool(input) 直接返回 972 HitlBeforeToolDecision：
// { decision: 'ALLOW' } | { decision: 'DENY'; reason?: string } |
// { decision: 'SUSPEND_HITL'; approvalId: string; a2uiCard?: A2UIV1Message; summary?: string }
// 由 DbHitlGateAdapter.evaluateBeforeTool 在门禁内原子完成：渐进授权检查 -> 方案 A+ 去重 -> hitl_approvals 落库 -> A2UI 卡片构建。

// [拟议代码] packages/agent-runtime/src/core/tool-plane.ts
// core/types.ts 的 ToolSpec 扩展零业务依赖治理字段（delegatable? / hitlLevel? / actionType? / isWriteExternal?）
// 关键前置执行顺序（DR-10 修复可代批工具被前置 403 拦截）：
// 1. dryRun && spec.isWriteExternal 拦截 -> 返回模拟回执（BR-10）
// 2. spec.parameters.safeParse(input.rawArgs) Zod 校验
// 3. 非可代批工具（!spec.delegatable）前置 RBAC assertPermission（直接返回 AUTH_FORBIDDEN）
// 4. spec.complianceCheckInput 合规前置检查
// 5. deps.hitlGate.evaluateBeforeTool({ ...input, hitlActionOverrides, checkpointRef })
//    - DENY -> TOOL_DENIED_BY_POLICY
//    - SUSPEND_HITL -> 返回 { ok: false, errorCode: 'HITL_SUSPENDED', suspendedHitl: { approvalId, a2uiCard, summary } }
// 6. ALLOW -> 若 spec.delegatable && spec.requiredPermission，补执行 assertPermission(input.ctx, spec.requiredPermission)（BR-04）
// 7. 执行 spec.execute(input.ctx, parsed.data, combinedSignal) + Spill
```

### 2.2 挂起必闭合 `tool_calls`、审批卡持久化与 `engine-prepare` / `session-format` Resume 投影（DR-01 / DR-10 / DR-14）

> 位置：`packages/agent-runtime/src/core/step-loop-tools.ts`（修改）、`packages/agent-runtime/src/core/resume-handler.ts`（新增）、`packages/agent-runtime/src/core/engine-prepare.ts`（修改）、`packages/agent-runtime/src/core/session-format.ts`（修改） & `apps/agent-worker/src/internal-server.ts`（修改）

```ts
// [拟议代码] apps/agent-worker/src/internal-server.ts -> RunDispatchPayloadSchema 放宽规则
export const HitlResumeContextSchema = z.object({
  approvalId: z.string().startsWith('hitl_'),
  actionType: z.string().min(1),
  decision: z.enum(['APPROVED', 'APPROVED_WITH_EDITS', 'REJECTED']),
  toolName: z.string().min(1).optional(),
  effectiveArgs: z.record(z.unknown()).optional(),
  rejectionReason: z.string().max(2000).optional(),
  requestedBy: z.string().min(1),
  decidedBy: z.string().min(1),
  decidedByRole: z.enum(['tenant_owner', 'store_manager', 'store_operator']),
  /** 仅 agent.temp_hire 批准恢复时携带原始提问，触发首轮推理 */
  originalUserText: z.string().optional(),
  originalFileIds: z.array(z.string()).optional(),
});
// RunDispatchPayloadSchema：userText 放宽为 z.string()，superRefine 仅在 !val.resumeContext 时校验 userText.trim().length >= 1

// [拟议代码] 1) packages/agent-runtime/src/core/step-loop-tools.ts（DR-10：L1 优先 + 剩余闭合 + 审批卡持久化）
const hitlOverrides = pluginCtx.state.get('hitlActionOverrides') as Readonly<Record<string, HitlLevel>> | undefined;
const l1Calls: CoreToolCall[] = [];
const hitlCandidates: CoreToolCall[] = [];
for (const tc of toolCalls) {
  if (deps.toolPlane.isPotentialHitlTool(tc.toolName, hitlOverrides)) hitlCandidates.push(tc);
  else l1Calls.push(tc);
}

// 先执行全部 L1 工具并写 tool/result（保持 972 既有循环检测、插件钩子与计费计数）
for (const tc of l1Calls) { /* executeOneTool(tc) */ }

// 再依次执行候选 HITL 工具；遇首个 SUSPEND_HITL 闭合当前 tc + 同 step 剩余未执行候选 + 持久化审批卡
for (let idx = 0; idx < hitlCandidates.length; idx += 1) {
  const tc = hitlCandidates[idx]!;
  const outcome = await deps.toolPlane.executeTool({
    ctx: scope.tenantContext,
    sessionId: input.sessionId,
    runId: input.runId,
    agentCode: pluginCtx.agentCode,
    toolCallId: tc.toolCallId,
    toolName: tc.toolName,
    rawArgs: tc.args,
    runSignal: scope.signal,
    dryRun: input.dryRun,
    hitlActionOverrides: hitlOverrides,
    checkpointRef: { archiveVersion: counters.archiveVersion, stepIndex: guard.summary().stepCount, toolCallId: tc.toolCallId },
  });
  if (outcome.suspendedHitl) {
    counters.hitlApprovalId = outcome.suspendedHitl.approvalId;
    if (outcome.suspendedHitl.a2uiCard) await sink.emitA2ui(outcome.suspendedHitl.a2uiCard);
    // 闭合 1：当前被拦截工具写入 PENDING_HITL_APPROVAL
    deps.pushEvent('tool/result', {
      toolCallId: tc.toolCallId,
      toolName: tc.toolName,
      ok: true,
      output: JSON.stringify({
        status: 'PENDING_HITL_APPROVAL',
        approvalId: outcome.suspendedHitl.approvalId,
        message: outcome.suspendedHitl.summary ?? '该操作已提交人工审批，等待确认后执行',
      }),
    }, { surfaceOp: 'append' });
    // 闭合 2：同 step 剩余未执行候选工具写入 DEFERRED_BY_HITL，杜绝残留悬空 tool_call_id 报 LLM 400
    for (const deferred of hitlCandidates.slice(idx + 1)) {
      deps.pushEvent('tool/result', {
        toolCallId: deferred.toolCallId,
        toolName: deferred.toolName,
        ok: true,
        output: JSON.stringify({
          status: 'DEFERRED_BY_HITL',
          blockedByApprovalId: outcome.suspendedHitl.approvalId,
          message: '因前序高风险操作待审批，本步剩余写操作已延后',
        }),
      }, { surfaceOp: 'append' });
    }
    // 持久化审批卡（DR-10 与 972 H-06 对齐，确保刷新详情页不丢卡）
    deps.pushEvent('plugin:lingshu/hitl-suspended', {
      approvalId: outcome.suspendedHitl.approvalId,
      toolName: tc.toolName,
      ...(outcome.suspendedHitl.a2uiCard ? { a2uiCard: outcome.suspendedHitl.a2uiCard } : {}),
    }, { ignorable: true });
    await sink.emitStepUpdate({ step: `tool_${tc.toolName}`, status: 'done', summary: '等待人工审批确认' });
    return { circuitBroken: 'HITL_SUSPENDED', abortTiming: null };
  }
  // 降级 L1 放行或普通执行结果：沿用 972 正常写入 tool/result 与 loopMessages
}

// [拟议代码] 2) packages/agent-runtime/src/core/resume-handler.ts & engine-prepare.ts（DR-14）
// engine-prepare.ts 对 input.resumeContext 走独立分支：严禁写空 user/message，由 prepareResumeTurn 返回 effectiveUserText
export async function prepareResumeTurn(deps: {
  readonly input: ExecuteAgentRunInput;
  readonly toolPlane: CoreToolPlane;
  readonly signal: AbortSignal;
  readonly pushEvent: PushSessionEventFn;
}): Promise<{ readonly effectiveUserText: string; readonly effectiveFileIds: readonly FileId[] }> {
  const rc = deps.input.resumeContext!;
  if (rc.actionType === 'agent.temp_hire' && rc.decision === 'APPROVED') {
    deps.pushEvent('plugin:lingshu/hitl-resumed', {
      approvalId: rc.approvalId, actionType: rc.actionType, decision: rc.decision,
      requestedBy: rc.requestedBy, decidedBy: rc.decidedBy, decidedByRole: rc.decidedByRole,
    });
    const promptText = rc.originalUserText?.trim() || '请继续执行刚才的任务';
    deps.pushEvent('user/message', { text: promptText, ...(rc.originalFileIds?.length ? { fileIds: rc.originalFileIds } : {}) }, { surfaceOp: 'append' });
    return { effectiveUserText: promptText, effectiveFileIds: (rc.originalFileIds ?? []) as FileId[] };
  }
  if (rc.decision === 'APPROVED' || rc.decision === 'APPROVED_WITH_EDITS') {
    const endorsedCtx: TenantContext = { ...deps.input.ctx, userId: rc.decidedBy as UserId, role: rc.decidedByRole };
    const execOutcome = await deps.toolPlane.executeApprovedTool({
      ctx: endorsedCtx, requestedBy: rc.requestedBy, toolName: rc.toolName!, args: rc.effectiveArgs ?? {}, signal: deps.signal,
    });
    const resumeSummary = `[系统续跑回执] 审批单 ${rc.approvalId}（${rc.decision}）已由 ${rc.decidedByRole} 批准并执行工具 ${rc.toolName}，执行结果：${execOutcome.output}。请基于该结果向用户汇报或继续后续步骤。`;
    deps.pushEvent('plugin:lingshu/hitl-resumed', {
      approvalId: rc.approvalId, actionType: rc.actionType, decision: rc.decision, toolName: rc.toolName,
      requestedBy: rc.requestedBy, decidedBy: rc.decidedBy, decidedByRole: rc.decidedByRole,
      ok: execOutcome.ok, output: execOutcome.output, summaryText: resumeSummary,
    });
    return { effectiveUserText: resumeSummary, effectiveFileIds: [] };
  }
  const rejectSummary = `[系统审批驳回反馈] 审批单 ${rc.approvalId} 被审批人拒绝，修改意见：「${rc.rejectionReason?.trim() ?? ''}」。请严格按该意见调整方案并重新生成。`;
  deps.pushEvent('plugin:lingshu/hitl-resumed', {
    approvalId: rc.approvalId, actionType: rc.actionType, decision: 'REJECTED',
    requestedBy: rc.requestedBy, decidedBy: rc.decidedBy, decidedByRole: rc.decidedByRole,
    rejectionReason: rc.rejectionReason, summaryText: rejectSummary,
  });
  return { effectiveUserText: rejectSummary, effectiveFileIds: [] };
}
// engine-prepare.ts 将 effectiveUserText 与 effectiveFileIds 传入 assembleFiveLayerMessages，彻底消除空 user 消息

// [拟议代码] 3) packages/agent-runtime/src/core/session-format.ts（DR-10 / DR-14）
// core/types.ts LingshuSessionEvent['type'] 增量新增 'plugin:lingshu/hitl-suspended' | 'plugin:lingshu/hitl-resumed'
// eventToChatMessage 增量投影（保证 Resume 完成后下一轮对话不失忆）：
if (evt.type === 'plugin:lingshu/hitl-resumed' && typeof evt.data['summaryText'] === 'string') {
  return { role: 'user', content: evt.data['summaryText'] };
}
// projectDisplayMessages 增量还原（保证刷新详情页不丢失审批卡）：
if (evt.type === 'plugin:lingshu/hitl-suspended' && evt.data['a2uiCard']) {
  const card = evt.data['a2uiCard'] as A2UIV1Message;
  const lastAssistant = [...result].reverse().find((m) => m.role === 'assistant');
  if (lastAssistant) {
    const idx = result.indexOf(lastAssistant);
    result[idx] = { ...lastAssistant, a2uiSurfaces: [...(lastAssistant.a2uiSurfaces ?? []), card] };
  } else {
    result.push({ seq: evt.seq, role: 'assistant', content: '', a2uiSurfaces: [card], createdAt: new Date(evt.time).toISOString() });
  }
}
```

### 2.3 审批裁决状态机、防竞态扣费与 Resume 派发（DR-04 / DR-05）

> 位置：`apps/api/src/modules/agent/agent-hitl.service.ts`（新增）

```ts
// [拟议代码] decideApproval 关键分支：外层 withLock 串行化单审批单裁决，彻底消除事务外扣费竞态
async function decideApproval(ctx: TenantContext, approvalId: HitlApprovalId, input: DecideHitlInput) {
  // 1. 幂等重放快速返回（锁外快路径）
  const replayed = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
    hitlApprovalRepository.findByDecisionIdempotencyKey(tx, ctx.tenantId, input.idempotencyKey),
  );
  if (replayed) return { approval: replayed, idempotentHit: true, resume: { mode: 'NONE' as const } };

  // 2. 按 approvalId 加分布式锁串行化单审批单裁决（防止并发 REJECTED/EXPIRED/CANCELLED 导致白扣积分）
  const lockKey = RedisKeys.tenant(ctx.tenantId, 'hitl', `decide:${approvalId}`);
  return withLock(deps.redis, lockKey, { ttlMs: 15_000, retryCount: 2 }, async () => {
    // 2.1 锁内二次幂等检查 + 权限/门店归属/状态/惰性超时校验
    // 注：agent.temp_hire 审批单创建时 requiredPermission 固定为 'workspace.chat'
    const approval = await loadAndAuthorizeApproval(ctx, approvalId);
    if (approval.status !== 'PENDING') {
      throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: '该审批单已处理完成' });
    }
    if (approval.expiresAt.getTime() <= Date.now()) {
      await markExpiredLazily(ctx.tenantId, approvalId);
      throw AppError.of({ code: 'HITL_APPROVAL_EXPIRED', httpStatus: 409, message: '审批单已超过 24 小时有效期' });
    }

    // 2.2 agent.temp_hire 禁止 APPROVED_WITH_EDITS，防止绕过一次性扣费（DR-04）
    if (approval.actionType === 'agent.temp_hire' && input.decision === 'APPROVED_WITH_EDITS') {
      throw AppError.of({
        code: 'HITL_EDIT_NOT_SUPPORTED',
        httpStatus: 422,
        message: '临时雇佣确认单不支持行内改稿，请直接批准或拒绝',
      });
    }

    // 2.3 APPROVED_WITH_EDITS：通过共享 AgentToolGovernanceRegistry 做 Zod 校验 + 980 按渠道 DFA 复检
    let editDiff: HitlEditDiff | null = null;
    if (input.decision === 'APPROVED_WITH_EDITS') {
      const toolSpec = deps.toolGovernanceRegistry.requireSpec(approval.toolName);
      const parsed = toolSpec.parameters.safeParse(input.editedArgs);
      if (!parsed.success) throw AppError.validation(formatZodIssues(parsed.error));

      const textToCheck = toolSpec.extractComplianceText
        ? toolSpec.extractComplianceText(parsed.data)
        : JSON.stringify(parsed.data);
      const channel = (approval.checkpointRef?.complianceChannel as ComplianceChannel) ?? toolSpec.complianceChannel ?? 'GENERAL';
      const check = await deps.complianceGuard.checkFields(ctx, { channel, text: textToCheck });
      if (check.decision === 'BLOCK') {
        throw AppError.of({
          code: 'COMPLIANCE_BLOCKED',
          httpStatus: 422,
          message: '改稿内容命中合规红线，请修改后重新提交',
          details: { hits: check.fields.flatMap((f) => f.hits) },
        });
      }
      editDiff = computeArgsDiff(approval.originalArgs, parsed.data);
    }

    // 2.4 LITE 临时雇佣（actionType === 'agent.temp_hire' 且 APPROVED）：
    // 在分布式锁保护下查 985 pricing_meters('agent.temp_hire') 积分单价并调 creditService.consumeDirect（余额不足 402 保持 PENDING）
    if (approval.actionType === 'agent.temp_hire' && input.decision === 'APPROVED') {
      const meter = await deps.pricingMeterReader.requireActiveMeter('agent.temp_hire');
      await deps.creditConsumeService.consumeDirect(ctx, {
        points: meter.unitPoints,
        meterKey: 'agent.temp_hire',
        idempotencyKey: `hitl_temp_hire:${approval.id}`,
        bizRefId: approval.id,
        allowOverdraft: false,
      });
    }

    // 2.5 PG 事务内原子更新审批单 + 渐进授权计数 + 可选写回 L3 记忆 + 临时雇佣会话放行记录
    const txResult = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
      const updated = await hitlApprovalRepository.transitionFromPending(tx, ctx.tenantId, approval.id, {
        status: input.decision,
        decidedBy: ctx.userId,
        decidedByRole: ctx.role,
        decisionReason: input.reason ?? null,
        decisionIdempotencyKey: input.idempotencyKey,
        editedArgs: input.decision === 'APPROVED_WITH_EDITS' ? input.editedArgs : null,
        editDiff,
        editDistanceBps: editDiff?.editDistanceBps ?? null,
      });
      if (!updated) throw AppError.of({ code: 'HITL_APPROVAL_ALREADY_DECIDED', httpStatus: 409, message: '审批状态并发变更，请刷新' });

      const progressiveTrust = await updateProgressiveTrustInTx(tx, ctx, approval, input.decision);
      if (input.decision === 'APPROVED_WITH_EDITS' && input.rememberPreference) {
        await writeHitlPreferenceMemoryInTx(tx, ctx, approval, input); // 校验 store_manager 仅可写 STORE
      }
      if (approval.actionType === 'agent.temp_hire' && input.decision === 'APPROVED') {
        await agentSessionRepository.appendTempHiredAgent(tx, ctx.tenantId, approval.sessionId as SessionId, {
          agentCode: String((approval.originalArgs as Record<string, unknown>).agentCode),
          approvalId: approval.id,
          grantedAt: new Date().toISOString(),
        });
      }
      return { updated, progressiveTrust };
    });

    // 2.6 决定是否派发 Resume Run（无原因 REJECTED 静默结束；其余携带审批人 role 通过分段队列派发或排队）
    if (input.decision === 'REJECTED' && !input.reason?.trim()) {
      return { approval: txResult.updated, progressiveTrust: txResult.progressiveTrust, resume: { mode: 'NONE' as const } };
    }
    const resume = await dispatchOrEnqueueResumeRun(ctx, txResult.updated, input);
    return { approval: txResult.updated, progressiveTrust: txResult.progressiveTrust, resume };
  });
}
```

### 2.4 `QUEUE_COALESCE` 分段出队、`run-scheduler.ts` 接力与 H-12 积分预检（DR-02 / DR-12 / DR-14）

> 位置：`packages/agent-runtime/src/coordination/coalesce.ts`、`packages/agent-runtime/src/coordination/lua-scripts.ts` & `apps/agent-worker/src/run-scheduler.ts`（修改）

```ts
// [拟议代码] packages/agent-runtime/src/coordination/coalesce.ts
export interface QueuedMessagePayload {
  readonly kind?: 'USER_MESSAGE' | 'HITL_RESUME'; // 缺省兼容历史 'USER_MESSAGE'
  readonly idempotencyKey: string;
  readonly triggeredBy: UserId;
  readonly role: UserRole; // 新增：保留入队发起人/审批人角色，杜绝交接继承旧 Run 角色
  readonly traceId: TraceId;
  readonly content: string;
  readonly fileIds: readonly FileId[];
  readonly thinkingMode: AgentThinkingMode;
  readonly enqueuedAtIso: string;
  readonly presetVersion?: number;
  readonly resumeContext?: HitlResumeContext;
}

// [拟议代码] packages/agent-runtime/src/coordination/lua-scripts.ts -> LUA_FINISH_OR_DEQUEUE 分段出队策略
// 若队头为 HITL_RESUME：仅 LPOP 单条交给 nextRunId 独占执行，其余留队；
// 若队头为 USER_MESSAGE：仅连续 LPOP 相邻 USER_MESSAGE 合并，遇首个 HITL_RESUME 即停止。
export const LUA_FINISH_OR_DEQUEUE = `
local active = redis.call('GET', KEYS[1])
if active ~= ARGV[1] then return { 'LOCK_MISMATCH' } end
if ARGV[4] == '1' then
  redis.call('DEL', KEYS[2])
  redis.call('DEL', KEYS[1])
  return { 'RELEASED' }
end

local first = redis.call('LINDEX', KEYS[2], 0)
if not first then
  redis.call('DEL', KEYS[1])
  return { 'RELEASED' }
end

local firstObj = cjson.decode(first)
redis.call('SET', KEYS[1], ARGV[2], 'PX', tonumber(ARGV[3]))

if firstObj.kind == 'HITL_RESUME' then
  local item = redis.call('LPOP', KEYS[2])
  return { 'COALESCE_NEXT', ARGV[2], item }
end

local res = { 'COALESCE_NEXT', ARGV[2] }
while true do
  local head = redis.call('LINDEX', KEYS[2], 0)
  if not head then break end
  local obj = cjson.decode(head)
  if obj.kind == 'HITL_RESUME' then break end
  res[#res + 1] = redis.call('LPOP', KEYS[2])
end
return res
`;

// [拟议代码] apps/agent-worker/src/run-scheduler.ts（DR-12 / DR-14 关键修复）
// 1) 移除 HITL_SUSPENDED 的 skipDequeue，防止挂起收尾瞬间误删方案 A+ 排队中的新消息：
const finishOutcome = await coordinator.finishOrDequeue({
  tenantId: payload.tenantId,
  sessionId: payload.sessionId,
  currentRunId: payload.runId,
  nextRunId: candidateNextRunId,
  skipDequeue: result.turnEndReason === 'USER_ABORTED' || result.turnEndReason === 'ADMIN_KILLED',
});

// 2) COALESCE_NEXT 接力 HITL_RESUME：
//    - 若 972 H-12 续跑积分预检失败（余额耗尽/账户冻结），释放锁/槽并下发 SseEvent.error（明确提示充值），
//      同时保留 hitl_approvals 已批状态与已付临时雇佣授权，不回滚、不重复扣费；
//    - 积分预检通过后，写 agentRunRepository.create 时同步写入 presetVersion 与 resumedFromApprovalId，
//      并在同一事务内回填 hitl_approvals.resume_run_id = finishOutcome.nextRunId；
const isResumeItem = finishOutcome.items.length === 1 && finishOutcome.items[0]?.kind === 'HITL_RESUME';
const resumeItem = isResumeItem ? finishOutcome.items[0]! : undefined;
const nextRole = resumeItem
  ? resumeItem.role
  : (finishOutcome.items[finishOutcome.items.length - 1]?.role ?? payload.role);
const nextPresetVersion = resumeItem?.presetVersion ?? payload.presetVersion;
const nextPayload: RunDispatchPayload = {
  // ...
  role: nextRole,
  presetVersion: nextPresetVersion,
  ...(resumeItem ? { resumeContext: resumeItem.resumeContext, userText: '' } : { userText: coalesced.content }),
  alreadyLocked: true,
};
```

---

## 3. Preset 灰度、三层 Skill 与 L3 记忆

### 3.1 `PresetResolverPort` 版本类型对齐、确定性灰度分桶与执行器装配（DR-07 / DR-11）

> 位置：`packages/agent-runtime/src/ports/extension-ports.ts`、`packages/agent-runtime/src/core/engine.ts`、`packages/agent-runtime/src/adapters/db-preset-resolver.ts` & `apps/api/src/modules/agent/agent-session.service.ts`

```ts
// [拟议代码] packages/agent-runtime/src/ports/extension-ports.ts（DR-11：统一 number 版本号，补齐扩展字段）
export interface ResolvedAgentPreset {
  readonly agentCode: string;
  readonly presetVersion: number; // 统一由 string 改为 number，与 agent_preset_versions.version 一致（默认实现返回 1）
  readonly prompt: string;
  readonly modelProfileKey?: string;
  readonly allowedTools: readonly string[]; // 官方 11 员 Seed 必含 'read_attachment'（972 H-09）与 'skill_load'
  readonly boundSkillCodes?: readonly string[];
  readonly harnessPolicy?: HarnessRunPolicyInput;
  readonly hitlActionOverrides?: Readonly<Record<string, HitlLevel>>;
}

export interface PresetResolverPort {
  resolve(
    ctx: TenantContext,
    agentCode: string,
    opts?: { readonly pinnedVersion?: number },
  ): Promise<ResolvedAgentPreset>;
  exists?(ctx: TenantContext, agentCode: string): Promise<boolean>;
}

export interface SkillCatalogPort {
  buildCatalogSummary(
    ctx: TenantContext,
    agentCode: string,
    opts?: { readonly boundSkillCodes?: readonly string[] },
  ): Promise<string | undefined>;
}

// [拟议代码] packages/agent-runtime/src/core/engine.ts & engine-prepare.ts 装配点（DR-11）
// ExecuteAgentRunInput 增量新增 presetVersion?: number、dryRun?: boolean、resumeContext?: HitlResumeContext
const preset = await presetResolver.resolve(input.ctx, agentCode, { pinnedVersion: input.presetVersion });
const policy = resolveHarnessRunPolicy({ ...preset.harnessPolicy, ...input.policy });
// pluginCtx.modelProfileKey = preset.modelProfileKey ?? 'chat.default'
// pluginCtx.state.set('hitlActionOverrides', preset.hitlActionOverrides)
// engine-prepare.ts 调 skillCatalog.buildCatalogSummary(input.ctx, agentCode, { boundSkillCodes: preset.boundSkillCodes })

// [拟议代码] apps/api/src/modules/agent/agent-session.service.ts -> createSession（DR-11 对齐 H-12/H-15）
// 1. deps.presetResolver.exists(ctx, agentCode) 校验资产存在且 ACTIVE
// 2. checkAgentAccess(ctx.entitlements, agentCode, planAgentPolicy) 校验商业化准入（DENIED -> 403）
// 3. selectPresetVersionForNewSession(preset, ctx.tenantId) 确定性灰度选版写入 agent_sessions.preset_version
// 4. 返回 AgentSessionDto（含 presetVersion 与 tempHireRequired: access.decision === 'TEMP_HIRE_ALLOWED'）

// [拟议代码] 确定性灰度分桶：同一租户对同一员工始终落入固定桶 0..99
export function computeCanaryBucket(tenantId: TenantId, agentCode: string): number {
  const digest = createHash('sha256').update(`${tenantId}:${agentCode}`, 'utf8').digest();
  return digest.readUInt32BE(0) % 100;
}

export function selectPresetVersionForNewSession(
  preset: Pick<AgentPresetRow, 'agentCode' | 'publishedVersion' | 'canaryVersion' | 'canaryPercent' | 'canaryTenantIds'>,
  tenantId: TenantId,
): number {
  if (preset.canaryVersion !== null) {
    const whitelist = Array.isArray(preset.canaryTenantIds) ? preset.canaryTenantIds : [];
    if (whitelist.includes(tenantId) || computeCanaryBucket(tenantId, preset.agentCode) < preset.canaryPercent) {
      return preset.canaryVersion;
    }
  }
  if (preset.publishedVersion === null) {
    throw AppError.of({ code: 'AGENT_PRESET_VERSION_NOT_FOUND', httpStatus: 404, message: `数字员工 ${preset.agentCode} 尚无已发布版本` });
  }
  return preset.publishedVersion;
}
```

### 3.2 三层 Skill 合并与 `locked` 防覆写纯函数（`packages/agent-runtime/src/adapters/db-skill-catalog.ts`）

```ts
// [拟议代码] 优先级：TENANT > INDUSTRY > PLATFORM，受 PLATFORM locked=true 保护
export function resolveEffectiveSkills(input: {
  readonly platformSkills: readonly AgentSkillRow[];
  readonly industrySkills: readonly AgentSkillRow[];
  readonly tenantSkills: readonly AgentSkillRow[];
  readonly boundSkillCodes?: readonly string[];
}): EffectiveAgentSkill[] {
  const lockedCodes = new Set<string>();
  const merged = new Map<string, EffectiveAgentSkill>();

  for (const row of input.platformSkills) {
    if (!row.enabled) continue;
    if (row.locked) lockedCodes.add(row.skillCode);
    merged.set(row.skillCode, toEffectiveSkill(row));
  }
  for (const row of input.industrySkills) {
    if (!row.enabled || lockedCodes.has(row.skillCode)) continue;
    merged.set(row.skillCode, toEffectiveSkill(row));
  }
  for (const row of input.tenantSkills) {
    if (!row.enabled || lockedCodes.has(row.skillCode)) continue;
    merged.set(row.skillCode, toEffectiveSkill(row));
  }

  // DR-08：显式配置空数组 [] 表示不加载任何平台/行业 Skill（仅保留租户私有 Skill），仅 undefined 时不限制
  const boundSet = input.boundSkillCodes !== undefined ? new Set(input.boundSkillCodes) : null;
  return [...merged.values()]
    .filter((s) => !boundSet || boundSet.has(s.skillCode) || s.scope === 'TENANT')
    .sort((a, b) => (a.skillCode < b.skillCode ? -1 : a.skillCode > b.skillCode ? 1 : 0));
}
```

### 3.3 L3 偏好记忆静态快照裁剪（`packages/agent-runtime/src/adapters/db-memory-slot.ts`）

```ts
// [拟议代码] 混合模型（agentCode=NULL 全员工共享 / 非空限定单员工）+ 确定性排序 + Token 预算裁剪
// 严禁包含时间戳或动态衰减分值（保障层 3 Prompt Cache 字节级稳定）
export function formatMemorySlotSummary(
  rows: readonly TenantAgentMemoryRow[],
  options?: { readonly currentAgentCode?: string; readonly tokenBudget?: number },
): string | undefined {
  const tokenBudget = options?.tokenBudget ?? 1000;
  const currentAgentCode = options?.currentAgentCode;
  const eligible = rows
    .filter(
      (r) =>
        r.enabled &&
        !r.deletedAt &&
        r.category !== 'PROGRESSIVE_TRUST' &&
        (!r.agentCode || !currentAgentCode || r.agentCode === currentAgentCode),
    )
    .sort((a, b) => {
      const scopeRankA = a.scope === 'STORE' ? 0 : 1; // 当前门店优先于品牌级
      const scopeRankB = b.scope === 'STORE' ? 0 : 1;
      if (scopeRankA !== scopeRankB) return scopeRankA - scopeRankB;
      const agentRankA = a.agentCode ? 0 : 1; // 同作用域下员工专属优先于全局共享
      const agentRankB = b.agentCode ? 0 : 1;
      if (agentRankA !== agentRankB) return agentRankA - agentRankB;
      if (a.weight !== b.weight) return b.weight - a.weight;
      return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
    });

  if (eligible.length === 0) return undefined;

  const lines: string[] = ['[企业与门店偏好记忆]'];
  let usedTokens = Math.ceil(lines[0]!.length / 2);

  for (const item of eligible) {
    const scopeLabel = item.scope === 'STORE' ? '门店' : '品牌';
    const line = `- [${scopeLabel}/${item.category}] ${item.content.trim()}`;
    const lineTokens = Math.ceil(line.length / 2);
    if (usedTokens + lineTokens > tokenBudget) break;
    lines.push(line);
    usedTokens += lineTokens;
  }

  return lines.length > 1 ? lines.join('\n') : undefined;
}
```

---

## 4. 回放、Fork 沙箱、4 维观测与 Kill Switch

### 4.1 脱敏回放与 Dry-Run Fork 沙箱（隔离 972 H-13 COS 清理，DR-13 / DR-14）

> 位置：`packages/agent-runtime/src/adapters/session-replay.ts`（新增） & `packages/agent-runtime/src/adapters/fork-sandbox.ts`（新增）

```ts
// [拟议代码] 1) adapters/session-replay.ts -> 敏感信息脱敏纯函数
const MOBILE_RE = /\b(1[3-9]\d)\d{4}(\d{4})\b/g;
const ID_CARD_RE = /\b([1-9]\d{5})\d{8}(\d{3}[\dXx])\b/g;
const SECRET_TOKEN_RE = /\b(?:Bearer\s+|sk-|ls_live_|ls_test_)[A-Za-z0-9_\-.]{8,}\b/gi;
const SENSITIVE_KEYS = new Set(['password', 'token', 'secret', 'authorization', 'apikey', 'accesskey', 'mobile', 'phone', 'idcard']);

export function redactSensitiveData(value: unknown, depth = 0): unknown {
  if (depth > 10 || value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return value
      .replace(SECRET_TOKEN_RE, '[REDACTED_SECRET]')
      .replace(MOBILE_RE, '$1****$2')
      .replace(ID_CARD_RE, '$1********$2');
  }
  if (Array.isArray(value)) return value.map((item) => redactSensitiveData(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = SENSITIVE_KEYS.has(k.toLowerCase()) ? '[REDACTED]' : redactSensitiveData(v, depth + 1);
    }
    return out;
  }
  return value;
}

// [拟议代码] 2) adapters/fork-sandbox.ts -> 强制只读 ArchiveStorePort 隔离 972 H-13 COS 旧检查点清理（DR-14）
export function createReadOnlyForkArchiveStore(snapshot: LoadedSessionArchive): ArchiveStorePort {
  return {
    async loadSessionArchive() {
      return { ...snapshot, events: [...snapshot.events] };
    },
    async saveSessionCheckpoint(_ctx, input) {
      // 纯 no-op：严禁写入生产 PG/COS 或触发 972 H-13 异步删除生产旧检查点
      return { saved: false, nextVersion: input.expectedVersion };
    },
  };
}
// Fork 执行装配：createAgentRuntimeEngine({ archiveStore: createReadOnlyForkArchiveStore(sliced),
//   metricsRecorder: createNoopMetricsRecorderPort(), ... }).executeRun({
//   ctx: { ...adminPlatformCtx, tenantId: PLATFORM_TENANT_ID }, dryRun: true, skipLockCheck: true, publishToStream: false, ... })
```

### 4.2 单 Run `ADMIN_KILLED`（5 处断层闭环）与 `AgentHarnessPlugin` 实时熔断（DR-06 / DR-12 / DR-13）

> 位置：`packages/agent-runtime/src/core/types.ts`、`core/run-scope.ts`、`core/engine.ts`、`core/engine-helpers.ts`、`coordination/redis-coordinator.ts`、`coordination/circuit-breaker.ts`、`adapters/circuit-breaker.plugin.ts` & `apps/agent-worker/src/run-scheduler.ts`

```ts
// [拟议代码] 1) core/types.ts & core/run-scope.ts：扩展 ADMIN_KILLED 并透传 parentSignal.reason
// RunScope:
//   isAdminKilled(): boolean;
//   abortWithReason(reason: 'USER_ABORTED' | 'ADMIN_KILLED' | 'RUN_TIMEOUT' | 'LOCK_LOST' | 'PARENT_ABORTED'): void;
// onParentAbort():
//   if (rawReason === 'ADMIN_KILLED') abortWithReason('ADMIN_KILLED');
//   else if (rawReason === 'USER_ABORTED') abortWithReason('USER_ABORTED');
//   else if (rawReason === 'LOCK_LOST') abortWithReason('LOCK_LOST');
//   else abortWithReason('PARENT_ABORTED');

// [拟议代码] 2) core/types.ts (RunCoordinationPort) & coordination/redis-coordinator.ts
// RunCoordinationPort 新增：getCancelReason(tenantId, runId): Promise<'USER_ABORTED' | 'ADMIN_KILLED' | null>
async getCancelReason(tenantId: TenantId, runId: AgentRunId): Promise<'USER_ABORTED' | 'ADMIN_KILLED' | null> {
  const val = await redis.get(RedisKeys.agentRunCancelKey(tenantId, runId));
  if (!val) return null;
  if (val === 'ADMIN_KILLED') return 'ADMIN_KILLED';
  return 'USER_ABORTED'; // 兼容历史写入 '1' 与 'USER_ABORTED'
}
// core/engine.ts 入口 & core/engine-helpers.ts Watchdog 改用：
// const cancelReason = await coordination.getCancelReason(tenantId, runId);
// if (cancelReason) scope.abortWithReason(cancelReason);

// [拟议代码] 3) core/engine-helpers.ts & core/engine.ts：终态、浪费积分与 H-07 SseEvent.error 映射
// resolveScopeAbortReason:
//   if (scope.isAdminKilled()) return { turnEndReason: 'ADMIN_KILLED', abortTiming: guard.currentAbortTiming() };
// finalizeTurnOutput:
//   if (turnEndReason === 'USER_ABORTED' || turnEndReason === 'ADMIN_KILLED' || turnEndReason === 'MODEL_ERROR' || turnEndReason === 'INTERNAL_ERROR') {
//     guard.markRemainingAsWasted(); // ADMIN_KILLED 消耗全额计入 wastedCredits（BR-12）
//   }
// resolveRunTerminalAppError:
//   case 'ADMIN_KILLED': return AppError.of({ code: 'AGENT_ADMIN_KILLED', httpStatus: 503, message: '本次对话已被管理员紧急中止' });
// core/engine.ts finalStatus:
//   turnEndReason === 'USER_ABORTED' || turnEndReason === 'ADMIN_KILLED' ? 'ABORTED' : ...

// [拟议代码] 4) apps/agent-worker/src/run-scheduler.ts：读取 Pub/Sub message 区分 ADMIN_KILLED
const onPubSubMessage = (channel: string, message: string) => {
  if (channel === cancelChannel) {
    abortController.abort(message === 'ADMIN_KILLED' ? 'ADMIN_KILLED' : 'USER_ABORTED');
  }
};

// [拟议代码] 5) coordination/circuit-breaker.ts & adapters/circuit-breaker.plugin.ts（零侵入 AgentHarnessPlugin）
export function createCircuitBreakerPlugin(cb: AgentCircuitBreaker): AgentHarnessPlugin {
  return {
    name: 'lingshu-circuit-breaker',
    async beforeRun(ctx) {
      await cb.assertNotCircuitOpen(ctx.scope.tenantContext.tenantId, ctx.agentCode);
    },
    async beforeStep(ctx) {
      await cb.assertNotCircuitOpen(ctx.scope.tenantContext.tenantId, ctx.agentCode);
    },
  };
}
```

### 4.3 4 维观测无 JOIN 实时聚合 SQL 示意（`packages/db/src/repositories/agent-observability.repo.ts`）

```sql
-- [设计示意] 查询 1：agent_runs 复合索引聚合（时延/中断/工具/缓存/成本维，时间窗 <= 30 天）
SELECT
  COUNT(*)::int AS total_runs,
  COUNT(*) FILTER (WHERE turn_end_reason = 'COMPLETED')::int AS completed_runs,
  COUNT(*) FILTER (WHERE turn_end_reason = 'USER_ABORTED')::int AS user_aborted_runs,
  COUNT(*) FILTER (WHERE turn_end_reason = 'ADMIN_KILLED')::int AS admin_killed_runs,
  COUNT(*) FILTER (WHERE abort_timing = 'BEFORE_FIRST_TOKEN')::int AS abort_before_first_token,
  COUNT(*) FILTER (WHERE abort_timing = 'DURING_STREAMING')::int AS abort_during_streaming,
  COUNT(*) FILTER (WHERE abort_timing = 'DURING_TOOL')::int AS abort_during_tool,
  COUNT(*) FILTER (WHERE client_disconnected = TRUE)::int AS client_disconnected_runs,
  COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY ttft_ms), 0)::int AS ttft_p50_ms,
  COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ttft_ms), 0)::int AS ttft_p95_ms,
  COALESCE(PERCENTILE_CONT(0.5) WITHIN GROUP (ORDER BY total_duration_ms), 0)::int AS duration_p50_ms,
  COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY total_duration_ms), 0)::int AS duration_p95_ms,
  COALESCE(SUM(tool_call_count), 0)::bigint AS total_tool_calls,
  COALESCE(SUM(tool_success_count), 0)::bigint AS total_tool_successes,
  COALESCE(SUM(input_tokens), 0)::bigint AS total_input_tokens,
  COALESCE(SUM(output_tokens), 0)::bigint AS total_output_tokens,
  COALESCE(SUM(cache_hit_tokens), 0)::bigint AS total_cache_hit_tokens,
  COALESCE(SUM(consumed_credits), 0)::bigint AS total_consumed_credits,
  COALESCE(SUM(wasted_credits), 0)::bigint AS total_wasted_credits
FROM agent_runs
WHERE created_at >= $1 AND created_at < $2
  /* 按需追加 tenant_id / agent_code / preset_version / store_id 过滤 */
;

-- [设计示意] 查询 2：hitl_approvals 复合索引聚合（质量与 HITL 维总览）
SELECT
  COUNT(*)::int AS total_approvals,
  COUNT(*) FILTER (WHERE status = 'APPROVED')::int AS approved_count,
  COUNT(*) FILTER (WHERE status = 'APPROVED_WITH_EDITS')::int AS approved_with_edits_count,
  COUNT(*) FILTER (WHERE status = 'REJECTED')::int AS rejected_count,
  COUNT(*) FILTER (WHERE status = 'EXPIRED')::int AS expired_count,
  COALESCE(AVG(edit_distance_bps) FILTER (WHERE status = 'APPROVED_WITH_EDITS'), 0)::int AS avg_edit_distance_bps
FROM hitl_approvals
WHERE created_at >= $1 AND created_at < $2
;

-- [设计示意] 查询 3 & 4（DR-09）：按 Asia/Shanghai 时区 granularity('hour'|'day') 分桶趋势（series）
-- $3 为白名单校验后的 'hour' 或 'day'；agent_runs 与 hitl_approvals 分别分桶后在应用层按 bucket_at 合并
SELECT
  (date_trunc($3, created_at AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai') AS bucket_at,
  COUNT(*)::int AS total_runs,
  COUNT(*) FILTER (WHERE turn_end_reason = 'COMPLETED')::int AS completed_runs,
  COUNT(*) FILTER (WHERE turn_end_reason IN ('USER_ABORTED', 'ADMIN_KILLED'))::int AS aborted_runs,
  COALESCE(PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY ttft_ms), 0)::int AS ttft_p95_ms,
  COALESCE(SUM(consumed_credits), 0)::bigint AS consumed_credits,
  COALESCE(SUM(wasted_credits), 0)::bigint AS wasted_credits
FROM agent_runs
WHERE created_at >= $1 AND created_at < $2
GROUP BY 1
ORDER BY 1 ASC;

SELECT
  (date_trunc($3, created_at AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai') AS bucket_at,
  COUNT(*)::int AS total_approvals,
  COUNT(*) FILTER (WHERE status = 'APPROVED')::int AS approved_count,
  COUNT(*) FILTER (WHERE status = 'APPROVED_WITH_EDITS')::int AS approved_with_edits_count,
  COUNT(*) FILTER (WHERE status = 'REJECTED')::int AS rejected_count,
  COUNT(*) FILTER (WHERE status = 'EXPIRED')::int AS expired_count
FROM hitl_approvals
WHERE created_at >= $1 AND created_at < $2
GROUP BY 1
ORDER BY 1 ASC;
```
