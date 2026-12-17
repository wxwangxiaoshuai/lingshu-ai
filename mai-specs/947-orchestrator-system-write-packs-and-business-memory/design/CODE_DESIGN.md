# 947 供评审的代码设计附录（CODE_DESIGN）

> 关联主方案：[TECH_DESIGN.md](TECH_DESIGN.md) | 状态：设计示意（尚未写入生产源码，未运行编译与测试）

本文按模块展示本次变更的核心类型契约、不变量、状态流转与高风险分支骨架，供方案评审直接核查设计质量。外围样板（如路由参数解析、日志格式化）已省略，关键权限、并发、幂等与失败恢复分支完整展开。

---

## 1. 数据契约与 DB 仓储变更（`@lingshu/shared` & `@lingshu/db`）

### 1.1 6 维经营画像与作用域枚举（拟新增/修改：`packages/shared/src/agent.ts`）

```ts
// [拟修改] 记忆总预算由 1_000 升级至 1_500，新增个人偏好软上限
export const AGENT_MEMORY_TOKEN_BUDGET = 1_500;
export const AGENT_PERSONAL_MEMORY_SOFT_LIMIT = 20;

// [拟修改] 新增 USER 作用域与 CHAT_EXTRACTED 来源
export const TENANT_AGENT_MEMORY_SCOPES = ['TENANT', 'STORE', 'USER'] as const;
export const TENANT_AGENT_MEMORY_SOURCE_TYPES = [
  'MANUAL',
  'HITL_EDIT',
  'PROGRESSIVE_TRUST',
  'CHAT_EXTRACTED',
] as const;

// [拟新增] 6 维结构化经营画像 SSOT 定义（前后端共享顺序、字数上限与 memory_key）
export const BUSINESS_PROFILE_KEYS = [
  'industry',
  'mainProducts',
  'priceBand',
  'targetAudience',
  'brandTone',
  'businessKpi',
] as const;
export type BusinessProfileKey = (typeof BUSINESS_PROFILE_KEYS)[number];

export const BUSINESS_PROFILE_META: Readonly<
  Record<BusinessProfileKey, { readonly memoryKey: string; readonly label: string; readonly maxLength: number }>
> = {
  industry: { memoryKey: 'profile.industry', label: '行业与品类', maxLength: 200 },
  mainProducts: { memoryKey: 'profile.mainProducts', label: '主打产品与核心卖点', maxLength: 400 },
  priceBand: { memoryKey: 'profile.priceBand', label: '客单价区间', maxLength: 100 },
  targetAudience: { memoryKey: 'profile.targetAudience', label: '目标客群画像', maxLength: 300 },
  brandTone: { memoryKey: 'profile.brandTone', label: '品牌调性与表达风格', maxLength: 300 },
  businessKpi: { memoryKey: 'profile.businessKpi', label: '核心经营目标（KPI）', maxLength: 300 },
};
```

### 1.2 记忆仓储查询隔离与原子 Upsert（拟修改：`packages/db/src/repositories/tenant-agent-memory.repo.ts`）

```ts
// [拟修改] Layer 3 注入查询：显式传入 tenantId + 可选 storeId + 可选 userId，物理隔离跨用户 USER 偏好
async listForPromptInjection(
  tx: TenantTx,
  tenantId: TenantId,
  storeId?: StoreId | null,
  ownerUserId?: UserId | null,
): Promise<TenantAgentMemoryRow[]> {
  const scope = createTenantScope(tx, tenantId);
  const branches = [eq(tenantAgentMemories.scope, 'TENANT')];
  if (storeId) {
    branches.push(and(eq(tenantAgentMemories.scope, 'STORE'), eq(tenantAgentMemories.storeId, storeId))!);
  }
  if (ownerUserId) {
    branches.push(and(eq(tenantAgentMemories.scope, 'USER'), eq(tenantAgentMemories.ownerUserId, ownerUserId))!);
  }
  return scope
    .selectFrom(
      tenantAgentMemories,
      isNull(tenantAgentMemories.deletedAt),
      eq(tenantAgentMemories.enabled, true),
      ne(tenantAgentMemories.category, 'PROGRESSIVE_TRUST'),
      or(...branches)!,
    )
    .orderBy(desc(tenantAgentMemories.weight), asc(tenantAgentMemories.id));
}

// [拟新增] 6 维经营画像单维原子 upsert（依赖 0042 重建后含 owner_user_id 的主唯一索引 uq_tenant_agent_memories_key）
// 若 value === null（仅 STORE 作用域恢复继承），软删除该门店覆写行
async upsertBusinessProfileField(
  tx: TenantTx,
  tenantId: TenantId,
  input: {
    readonly scope: 'TENANT' | 'STORE';
    readonly storeId: StoreId | null;
    readonly memoryKey: string;
    readonly content: string | null;
    readonly sourceType: 'MANUAL' | 'CHAT_EXTRACTED';
    readonly actorUserId: UserId;
  },
): Promise<void> {
  // 设计要点：
  // 1) 校验 scope='TENANT' 时 storeId 必须为 null；scope='STORE' 时 storeId 必填；
  // 2) content === null 或 trim() === '' 时执行软删除（STORE 恢复继承 / TENANT 清空）；
  // 3) 否则先查活跃行（同 tenantId + scope + storeId + category='PROFILE' + agentCode IS NULL + ownerUserId IS NULL + memoryKey），
  //    存在则 update，不存在则 insert，由主唯一索引 uq_tenant_agent_memories_key 兜底防并发重复写入。
}
```

**Review 关注点**：
- `list` 接口查询 `USER` 记忆时必须强制附加 `eq(ownerUserId, ctx.userId)`，即使 `ctx.role === 'tenant_owner'` 也绝不能查看其他员工的 `USER` 个人偏好（BR-06）。

---

## 2. HITL 自定义确认卡、裁决人强鉴权与动态 OAuth `SUSPEND_AUTH`（`@lingshu/agent-runtime`）

### 2.1 `HitlCustomCardBuilder` 扩展与 `checkpointRef.cardKind` 透传（拟修改：`packages/agent-runtime/src/adapters/db-hitl-gate.ts`）

```ts
// [拟修改] 向后兼容旧版直接返回 A2UIV1Message 的 builder，支持同时返回可读 title/summary、cardKind 与 checkpointRefExtra
export interface HitlCustomCardResult {
  readonly a2uiCard: A2UIV1Message;
  readonly title?: string;
  readonly summary?: string;
  readonly cardKind?: 'system_op_confirm' | 'business_profile_update' | 'kb_chunk_edit_confirm' | 'temp_hire_confirm';
  /** 追加写入 hitl_approvals.checkpoint_ref 的元数据（如 sys_memory 的 memoryScope / targetStoreId） */
  readonly checkpointRefExtra?: Readonly<Record<string, unknown>>;
}

export type HitlCustomCardBuilder = (
  ctx: TenantContext,
  input: {
    readonly approvalId: string;
    readonly toolName: string;
    readonly args: Record<string, unknown>;
    readonly level: Exclude<HitlLevel, 'L1_AUTO'>;
    readonly estimatedCreditPoints?: number;
  },
) => Promise<A2UIV1Message | HitlCustomCardResult>;

// [拟修改] evaluateBeforeTool 关键顺序（设计示意）：
// 1) 预先生成 approvalId = IdFactory.hitlApproval()；
// 2) 若命中 customCardBuilders.get(input.toolName)，先执行 customBuilder 获取 { a2uiCard, title, summary, cardKind, checkpointRefExtra }；
// 3) 合并 checkpointRef = { ...input.checkpointRef, ...(cardKind ? { cardKind } : {}), ...(checkpointRefExtra ?? {}) }；
// 4) 用 custom.title ?? defaultTitle 和 custom.summary ?? defaultSummary 写入 hitlApprovalRepository.replacePendingAndCreate(...)；
// 5) 返回 { decision: 'SUSPEND_HITL', approvalId, a2uiCard, summary: effectiveSummary }。
```

### 2.2 裁决人作用域强鉴权与 `card/state_updated`（拟修改：`approval-policy.ts` & `agent-hitl.service.ts`）

```ts
// [拟修改] packages/agent-runtime/src/adapters/approval-policy.ts
// 在 evaluateCanDecideApproval 中增加记忆作用域裁决人校验（防跨角色/跨店越权裁决）
const memoryScope = cpRef?.memoryScope === 'TENANT' || cpRef?.memoryScope === 'STORE' ? cpRef.memoryScope : null;
const targetStoreId = typeof cpRef?.targetStoreId === 'string' ? cpRef.targetStoreId : null;
if (memoryScope === 'TENANT' && ctx.role !== 'tenant_owner') {
  return { canDecide: false, authScope, reason: '品牌级经营画像/规范仅限企业老板审批' };
}
if (memoryScope === 'STORE' && ctx.role !== 'tenant_owner' && (!targetStoreId || ctx.storeId !== targetStoreId)) {
  return { canDecide: false, authScope, reason: '门店级经营画像/规范仅限企业老板或本店店长审批' };
}

// [拟修改] apps/api/src/modules/agent/agent-hitl.service.ts#decideApproval
// 1) 调用 evaluateCanDecideApproval(ctx, approval) 强校验原始审批单（含 memoryScope / targetStoreId）；
// 2) 当 decision === 'APPROVED_WITH_EDITS' 且审批单含 memoryScope 时，按裁决人 ctx 再次校验 editedArgs.scope / editedArgs.storeId：
//    - editedArgs.scope === 'TENANT' && ctx.role !== 'tenant_owner' => throw AppError.forbidden(...)；
//    - editedArgs.scope === 'STORE' && ctx.role !== 'tenant_owner' && editedArgs.storeId !== ctx.storeId => throw AppError.forbidden(...)；
// 3) 写 card/state_updated 事件时优先读取 cpRef?.cardKind（缺省回退旧 actionType 映射），零遗漏同步多端收敛。
```

### 2.3 动态官方 OAuth `SUSPEND_AUTH` 自动恢复（拟修改：`packages/agent-runtime/src/core/tool-plane.ts`）

```ts
// [拟修改] ToolSpec 新增可选动态连接器 ID 解析回调（3 行扩展，100% 复用 969 SUSPEND_AUTH 与 SignalKeys.auth）
export interface ToolSpec {
  // ...既有字段保持不变
  readonly resolveDynamicConnectorId?: (args: Record<string, unknown>) => string | undefined;
}

// [拟修改] tool-plane.ts 步骤 ⑤ Auth Pre-Check
const targetConnectorId = spec.connectorId ?? spec.resolveDynamicConnectorId?.(validated.data);
if (targetConnectorId && !input.dryRun && deps.toolAuthGate) {
  const authRes = await deps.toolAuthGate.ensureCredentialReady({
    ctx: input.ctx,
    sessionId: input.sessionId,
    runId: input.runId,
    turnId: input.turnId,
    agentCode: input.agentCode,
    connectorId: targetConnectorId,
    toolCallId: input.toolCallId,
    toolName: spec.name,
    rawToolName: spec.rawToolName ?? spec.name,
    args: validated.data,
    isHeadless: input.isHeadless ?? false,
    checkpointRef: enrichedCheckpointRef,
  });
  if (authRes.decision === 'SUSPEND_AUTH') {
    return buildAuthSuspendedOutcome(startedAt, authRes);
  }
}
```

**Review 关注点**：
- 若 `customBuilder` 内部因并发对象已被删除抛出 `AppError`，审批单尚未写入，不会产生悬挂 `PENDING` 审批单。
- `/approvals` 审批中心列表与详情直接复用 `hitl_approvals.title` 和 `summary`，无需额外表字段。
- `sys_connector_request_oauth` 的 `beforeHitlGuard` 在步骤 ④ 先拦截非官方 `OAUTH_2_1` 连接器与无权 `TENANT_SHARED` 请求，步骤 ⑤ 再走 `toolAuthGate.ensureCredentialReady` 落库 `capability_auth_requests` 并挂起 Turn；用户完成授权回调后 `SignalKeys.auth` 唤醒原 Turn，再次进入步骤 ⑤ 命中已就绪凭证放行至 `execute()` 返回 `{ ok: true, status: 'AUTHORIZED' }`，总管家无缝继续后续任务。

---

## 3. 四大 System Packs 关键预检与执行骨架（`apps/agent-worker/src/system-packs/`）

### 3.1 `sys_store_team`：直建成员（L2 零密码）与冻结门店/重置密码（L3 不可降级）

```ts
// [拟新增] apps/agent-worker/src/system-packs/sys-store-team.pack.ts（关键工具骨架）

// 工具 A：直接创建成员（L2，零明文密码入参，短信失败优雅降级）
const sysTeamCreateMemberDirectTool: ToolSpec = {
  name: 'sys_team_create_member_direct',
  requiredPermission: 'team.manage',
  allowedRoles: ['tenant_owner'],
  hitlLevel: 'L2_INLINE_CONFIRM',
  actionType: 'sys_store_team.create_member_direct',
  async beforeHitlGuard(ctx, rawArgs) {
    const args = SYS_TEAM_CREATE_MEMBER_ARGS_SCHEMA.parse(rawArgs);
    // 1) 校验套餐成员席位配额（最前置拦截）
    await assertTeamSeatQuotaAvailable(deps.teamService, ctx);
    // 2) 校验目标门店存在且未冻结、手机号未重复
    await assertTargetStoreActiveAndMobileUnique(deps.storeService, deps.teamService, ctx, args.storeId, args.mobile);
  },
  async execute(ctx, rawArgs) {
    const args = SYS_TEAM_CREATE_MEMBER_ARGS_SCHEMA.parse(rawArgs);
    // 密码由 teamService 内部生成并哈希 + 发短信，绝不返回明文密码
    const res = await deps.teamService.createMemberDirect(ctx, {
      name: args.name,
      mobile: args.mobile,
      role: args.role,
      storeId: args.storeId as StoreId,
    });
    await appendOrchestratorAudit(deps.db, ctx, {
      action: 'sys_store_team.create_member_direct',
      targetType: 'user',
      targetId: res.member.id,
      afterSnapshot: { name: res.member.name, role: res.member.role, smsSent: res.smsSent },
    });
    const data = {
      ok: true,
      memberId: res.member.id,
      memberName: res.member.name,
      maskedMobile: res.member.mobileMasked,
      smsSent: res.smsSent,
      degradedNotice: res.smsSent ? undefined : '操作已生效，但密码短信发送失败，请前往团队管理页重发',
    };
    // 短信发送失败时经 ToolA2uiResultMarker 输出轻量 RECEIPT 回执卡（持久化在消息流，实时推送与刷新回放均不丢失）
    if (!res.smsSent) {
      return {
        __a2uiSurfaces: [
          buildSystemOpReceiptSurface({
            operationTitle: `已为「${res.member.name}」开通账号`,
            degradedNotice: data.degradedNotice!,
            fallbackRoutePath: '/settings/team',
          }),
        ],
        data,
      } satisfies ToolA2uiResultMarker;
    }
    return data;
  },
};

// 工具 B：冻结门店（L3 强审批，isHardRedline: true，主店保护 + 受影响成员披露）
const sysStoreFreezeTool: ToolSpec = {
  name: 'sys_store_freeze',
  requiredPermission: 'store.manage',
  allowedRoles: ['tenant_owner'],
  hitlLevel: 'L3_STRONG_APPROVAL',
  actionType: 'sys_store_team.freeze_store',
  async beforeHitlGuard(ctx, rawArgs) {
    const args = SYS_STORE_FREEZE_ARGS_SCHEMA.parse(rawArgs);
    const { items } = await deps.storeService.listStores(ctx);
    const target = items.find((s) => s.id === args.storeId);
    if (!target) throw AppError.of({ code: 'STORE_NOT_FOUND', httpStatus: 404, message: '目标门店不存在' });
    if (target.isPrimary) throw AppError.of({ code: 'STORE_PRIMARY_FORBIDDEN', httpStatus: 422, message: '不能冻结企业唯一主门店' });
    if (target.status === 'FROZEN') throw AppError.of({ code: 'STORE_ALREADY_FROZEN', httpStatus: 422, message: '该门店已处于冻结状态' });
  },
  async execute(ctx, rawArgs) {
    const args = SYS_STORE_FREEZE_ARGS_SCHEMA.parse(rawArgs);
    const res = await deps.storeService.freezeStore(ctx, args.storeId as StoreId);
    await appendOrchestratorAudit(deps.db, ctx, {
      action: 'sys_store_team.freeze_store',
      targetType: 'store',
      targetId: res.store.id,
      afterSnapshot: { storeName: res.store.name, kickedSessions: true },
    });
    return { ok: true, storeId: res.store.id, storeName: res.store.name };
  },
};
```

### 3.2 `sys_compliance`：批量黑名单去重配额预检 & 白名单资质受控转存

```ts
// [拟新增] packages/core-domains/src/compliance/compliance-merchant.service.ts（下沉至 core-domains，保持 packages/compliance 零 DB 依赖）
async batchCreateBlacklistEntries(
  ctx: TenantContext,
  input: { readonly words: readonly string[]; readonly severity?: ComplianceSeverity; readonly note?: string },
): Promise<{
  readonly createdCount: number;
  readonly skippedDuplicates: readonly string[];
  readonly createdWords: readonly string[];
}> {
  // 1) 校验输入非空且 <= 50 词，使用统一 normalizeComplianceWord() 归一化并批内去重；
  // 2) 单 TenantTx 内查当前企业黑名单已有词与总数，剔除已存在词得到 netNewWords；
  // 3) 若 netNewWords.length === 0 抛业务提示；若 existingCount + netNewWords.length > MAX_TENANT_BLACKLIST 抛配额不足；
  // 4) 批量 insert netNewWords，递增租户合规快照版本号（Redis INCR），写单条批量审计日志。
}

// [拟新增] packages/core-domains/src/file/file.service.ts（受控转存骨架：免扩 StorageProviderPort）
async promoteChatAttachmentToScene(
  ctx: TenantContext,
  input: {
    readonly sourceFileId: FileId;
    readonly targetBizDomain: 'compliance';
    readonly targetBizScene: 'qualification_doc';
    readonly idempotencyKey: string;
  },
): Promise<{ readonly fileId: FileId; readonly originalName: string }> {
  // 1) 在 TenantTx 内查询 sourceFile（按 ctx.tenantId 隔离），校验存在且 status === 'CONFIRMED'；
  // 2) 校验 sourceFile.bizScene === 'chat_attachment' 且 MIME 在合规图片白名单（image/jpeg, image/png, image/webp）且字节数 <= 策略上限；
  // 3) 事务外调用 storageRegistry.get(sourceFile.storageProvider).getObjectBuffer(sourceFile.objectKey) 读取二进制；
  // 4) 调用既有 this.ingestServerStream(ctx, { bizDomain: 'compliance', bizScene: 'qualification_doc', fileName: sourceFile.originalName,
  //    mimeType: sourceFile.actualMimeType, stream: Readable.from(buf), contentLength: buf.byteLength, idempotencyKey: input.idempotencyKey })
  //    完成落盘与 CONFIRMED 登记（依赖 apps/agent-worker 启动时已注册 registerComplianceFileScenePolicies）。
}
```

### 3.3 `packages/core-domains/src/agent-ops/` 窄端口解耦 & `sys_memory` 权限/覆写骨架

```ts
// [拟新增] packages/core-domains/src/agent-ops/ports.ts（严禁依赖 @lingshu/agent-runtime 与 @lingshu/capability-hub）
export interface AgentOpsConnectorQueryPort {
  listConnectorsSummary(ctx: TenantContext): Promise<readonly { id: string; name: string; authScope: string; authorized: boolean }[]>;
}
export interface AgentOpsGovernancePort {
  readonly isHardRedlineAction?: (actionType: string) => boolean;
}

// [拟新增] apps/agent-worker/src/system-packs/sys-memory.pack.ts（关键逻辑）

// L2 经营画像提炼工具：requiredPermission='agent.config.manage'（专员在剪枝与审批两层均不可见/不可裁决）
// customCardBuilder 将 checkpointRefExtra: { memoryScope: args.scope, targetStoreId: args.storeId ?? null } 写入审批单
export const SYS_MEMORY_PROPOSE_PROFILE_ARGS_SCHEMA = z.object({
  scope: z.enum(['TENANT', 'STORE']),
  storeId: z.string().trim().min(1).optional(),
  updates: z.array(z.object({
    key: z.enum(BUSINESS_PROFILE_KEYS),
    value: z.string().trim().min(1).max(400),
  })).min(1).max(6),
  // 由前端 BusinessProfileUpdateCard 通过 APPROVED_WITH_EDITS 回传的最终勾选键列表
  selectedKeys: z.array(z.enum(BUSINESS_PROFILE_KEYS)).optional(),
});

// L1 个人偏好静默写入工具：同 topicKey 语义原位覆写 + 20 条活跃软上限 + 返回 PersonalMemoryNoticeBar
async function executeSavePersonal(ctx: TenantContext, args: { topicKey: string; content: string }): Promise<ToolA2uiResultMarker> {
  const result = await deps.agentMemoryService.savePersonalPreference(ctx, {
    topicKey: args.topicKey,
    content: args.content,
    sourceType: 'CHAT_EXTRACTED',
  });
  // result.mode === 'UPDATED' | 'CREATED'；若活跃数达 20 条且为新主题，service 抛出 PERSONAL_MEMORY_LIMIT_REACHED
  return {
    __a2uiSurfaces: [buildPersonalMemoryNoticeSurface({
      memoryId: result.memory.id,
      summary: result.memory.content,
      actionMode: result.mode,
    })],
    data: { ok: true, memoryId: result.memory.id, mode: result.mode },
  };
}
```

---

## 4. Layer 3 三段式确定性记忆拼接纯函数（`@lingshu/agent-runtime`）

```ts
// [拟修改] packages/agent-runtime/src/adapters/db-memory-slot.ts
// 不变量：
// 1) 零动态时间戳，同数据输入保证字节级完全一致（保障 Prompt Cache 命中）；
// 2) 严格总预算 <= 1500 Tokens，三段按优先级保底：经营画像 > 团队规范 > 个人偏好；
// 3) 经营画像 6 维按 BUSINESS_PROFILE_KEYS 固定顺序合并，当前门店有值时覆盖品牌值。
export function formatMemorySlotSummary(
  rows: readonly TenantAgentMemoryRow[],
  options?: { readonly currentAgentCode?: string; readonly tokenBudget?: number },
): string | undefined {
  const budget = options?.tokenBudget ?? AGENT_MEMORY_TOKEN_BUDGET; // 1500
  const active = rows.filter(
    (r) =>
      r.enabled &&
      !r.deletedAt &&
      r.category !== 'PROGRESSIVE_TRUST' &&
      (!r.agentCode || !options?.currentAgentCode || r.agentCode === options.currentAgentCode),
  );
  if (active.length === 0) return undefined;

  // 段 1：6 维经营画像合并（STORE 覆写 TENANT）
  const profileKeySet = new Set(Object.values(BUSINESS_PROFILE_META).map((m) => m.memoryKey));
  const brandProfileMap = new Map<string, string>();
  const storeProfileMap = new Map<string, string>();
  const teamRules: TenantAgentMemoryRow[] = [];
  const personalRules: TenantAgentMemoryRow[] = [];

  for (const r of active) {
    if (r.scope === 'USER') {
      personalRules.push(r);
    } else if (r.category === 'PROFILE' && profileKeySet.has(r.memoryKey)) {
      if (r.scope === 'STORE') storeProfileMap.set(r.memoryKey, r.content.trim());
      else brandProfileMap.set(r.memoryKey, r.content.trim());
    } else {
      teamRules.push(r); // 含 TONE/TABOO/HABIT 与历史非标准 PROFILE 扁平记录（BR-07）
    }
  }

  // 确定性排序 teamRules 与 personalRules（STORE > TENANT -> 员工专属 > 全局 -> weight 降序 -> id 升序）
  // 按段依次预算累加，每段仅在至少有 1 条有效内容且不超 budget 时输出对应段标题与条目。
  // （实现时直接复用既有 Math.ceil(line.length / 2) Token 估算口径，确保与弹窗进度条估算完全一致）
}
```

---

## 5. 前端 A2UI 契约与 `DIRECT_API` 撤销分发（`@lingshu/shared` & `apps/web-merchant`）

```ts
// [拟修改] packages/shared/src/a2ui-actions.ts
export const A2UI_DIRECT_API_KEYS = [
  'compliance.rewrite',
  'compliance.check',
  'connector.oauth_start',
  'connector.complete_key',
  'connector.auth_cancel',
  'turn.reconcile_decide',
  'delegation.retry',
  'delegation.cancel',
  'memory.undo_personal', // [拟新增] L1 个人偏好一键撤销（幂等软删）
] as const;

export const LIQUID_INSPECT_MODAL_KINDS = [
  'approval_diff',
  'preference_highlight',
  'image',
  'subagent_result',
  'handoff_detail',
  'async_inbox_preview',
  'memory_manager', // [拟新增] 居中打开「画像与偏好」弹窗并定位指定 Tab（零 Drawer）
] as const;

// [拟修改] packages/shared/src/agent-durable.ts（card/state_updated 实时收敛联合类型）
export type CardStateEventKind =
  | 'hitl_approval'
  | 'temp_hire_confirm'
  | 'connector_auth'
  | 'manual_reconcile'
  | 'delegation_task_graph'
  | 'handoff_receipt'
  | 'kb_chunk_edit_confirm'
  | 'system_op_confirm'       // [拟新增]
  | 'business_profile_update'; // [拟新增]
```

**Review 关注点**：
- `packages/ui/src/ai/a2ui-business-cards.tsx` 注册 `system_op_confirm` 与 `business_profile_update` 时，必须同步透传 `canDecide`、`cannotDecideReason` 与 `readonlyMode`；`agent-session-snapshot.service.ts` 回放态同步为这两类卡调用 `evaluateCanDecideApproval`，确保无权角色或只读视图不渲染可点击按钮。
- `BusinessProfileUpdateCard` 的勾选/微调仅使用卡片本地 React state，点击主按钮时通过 `<LiquidActionButton action={{ kind: 'HITL_DECISION', approvalId, decision: 'APPROVED_WITH_EDITS', editedArgs: { scope, storeId, selectedKeys, updates }, idempotencyKey }} />` 统一提交，严格遵守 U8（`packages/ui/src/ai/**` 零 `fetch`）。
- `PersonalMemoryNoticeBar` 的「撤销」与「管理」分别严格收口在 `DIRECT_API`（`memory.undo_personal`）与 `INSPECT_NAV`（`modalKind: 'memory_manager', refId: 'personal'`），不新增第 6 类动作。
