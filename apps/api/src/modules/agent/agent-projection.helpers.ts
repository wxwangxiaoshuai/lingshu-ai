import {
  agentPresetRepository,
  storeRepository,
  userRepository,
  withPlatformAdminTransaction,
  type HitlApprovalRow,
  type LingShuDb,
  type TenantTx,
} from '@lingshu/db';
import {
  formatHitlActionTypeLabel,
  hasPermission,
  HitlEditableFieldSchema,
  OFFICIAL_AI_AGENT_CATALOG,
  type HitlApprovalViewDto,
  type HitlEditDiff,
  type HitlEditableField,
  type StoreId,
  type TenantContext,
  type TenantId,
  type UserId,
} from '@lingshu/shared';

export interface AgentDisplayNameLookup {
  readonly users: ReadonlyMap<string, string>;
  readonly stores: ReadonlyMap<string, string>;
  readonly agents: ReadonlyMap<string, string>;
}

/**
 * 批量解析用户、门店与数字员工可读名称（严禁 N+1，严守 TenantTx / PlatformTx 互斥）：
 * - users / stores 在租户事务 tx 内单次 inArray 查询；
 * - agentCodes 优先查静态 OFFICIAL_AI_AGENT_CATALOG，未命中时再走 withPlatformAdminTransaction 查平台表。
 */
export async function resolveAgentDisplayNames(
  db: LingShuDb,
  tx: TenantTx,
  tenantId: TenantId,
  ids: {
    readonly userIds?: readonly (string | null | undefined)[];
    readonly storeIds?: readonly (string | null | undefined)[];
    readonly agentCodes?: readonly (string | null | undefined)[];
  },
): Promise<AgentDisplayNameLookup> {
  const uniqueUsers = [...new Set((ids.userIds ?? []).filter((v): v is string => Boolean(v)))];
  const uniqueStores = [...new Set((ids.storeIds ?? []).filter((v): v is string => Boolean(v)))];
  const uniqueAgents = [...new Set((ids.agentCodes ?? []).filter((v): v is string => Boolean(v)))];

  const [userRows, storeRows] = await Promise.all([
    uniqueUsers.length > 0 ? userRepository.findByIds(tx, tenantId, uniqueUsers as UserId[]) : [],
    uniqueStores.length > 0 ? storeRepository.findByIds(tx, tenantId, uniqueStores as StoreId[]) : [],
  ]);

  const users = new Map(userRows.map((u) => [u.id, u.displayName || u.mobile]));
  const stores = new Map(storeRows.map((s) => [s.id, s.name]));
  const agents = new Map<string, string>();
  const missingAgentCodes: string[] = [];

  for (const code of uniqueAgents) {
    const official = OFFICIAL_AI_AGENT_CATALOG[code as keyof typeof OFFICIAL_AI_AGENT_CATALOG];
    if (official) {
      agents.set(code, official.name);
    } else {
      missingAgentCodes.push(code);
    }
  }

  if (missingAgentCodes.length > 0) {
    const presets = await withPlatformAdminTransaction(db, (ptx) =>
      agentPresetRepository.listPresetsPlatform(ptx, {}),
    );
    const presetMap = new Map(presets.map((p) => [p.agentCode, p.name]));
    for (const code of missingAgentCodes) {
      agents.set(code, presetMap.get(code) ?? code);
    }
  }

  return { users, stores, agents };
}

/**
 * 单一事实来源：判定当前登录用户是否有权裁决某条 PENDING 审批单。
 * 同时用于 listApprovals / getApproval / pending-count，确保三处口径 100% 一致。
 */
export function evaluateCanDecideApproval(
  ctx: Pick<TenantContext, 'userId' | 'role' | 'storeId'>,
  row: Pick<HitlApprovalRow, 'status' | 'storeId' | 'requestedBy' | 'requiredPermission' | 'checkpointRef' | 'expiresAt'>,
  nowMs: number = Date.now(),
): { readonly canDecide: boolean; readonly authScope: 'TENANT' | 'USER_PERSONAL'; readonly reason?: string } {
  const cpRef = (row.checkpointRef ?? null) as Record<string, unknown> | null;
  const authScope: 'TENANT' | 'USER_PERSONAL' =
    cpRef?.authScope === 'USER_PERSONAL' ? 'USER_PERSONAL' : 'TENANT';

  if (row.status !== 'PENDING' || row.expiresAt.getTime() <= nowMs) {
    return { canDecide: false, authScope, reason: '该审批单已处理或已过期' };
  }
  if (ctx.role !== 'tenant_owner' && row.storeId && row.storeId !== ctx.storeId) {
    return { canDecide: false, authScope, reason: '仅限所属门店负责人审批' };
  }
  if (authScope === 'USER_PERSONAL' && row.requestedBy !== ctx.userId) {
    return {
      canDecide: false,
      authScope,
      reason: '个人授权操作仅限发起人本人确认，不支持他人代批',
    };
  }
  if (!hasPermission(ctx.role, row.requiredPermission)) {
    return { canDecide: false, authScope, reason: '当前账号角色无权审批该操作' };
  }
  return { canDecide: true, authScope };
}

function extractEditableFields(cpRef: Record<string, unknown> | null): readonly HitlEditableField[] {
  const raw = cpRef?.editableFields;
  if (!Array.isArray(raw)) return [];
  const parsed: HitlEditableField[] = [];
  for (const item of raw) {
    const res = HitlEditableFieldSchema.safeParse(item);
    if (res.success) parsed.push(res.data);
  }
  return parsed;
}

/** 将数据库 HitlApprovalRow 投影为前端可直接消费的 HitlApprovalViewDto */
export function toHitlApprovalViewDto(
  ctx: Pick<TenantContext, 'userId' | 'role' | 'storeId'>,
  row: HitlApprovalRow,
  lookup: AgentDisplayNameLookup,
  nowMs: number = Date.now(),
): HitlApprovalViewDto {
  const cpRef = (row.checkpointRef ?? null) as Record<string, unknown> | null;
  const decisionCheck = evaluateCanDecideApproval(ctx, row, nowMs);
  const estimatedCreditPoints =
    typeof cpRef?.estimatedCreditPoints === 'number' && Number.isFinite(cpRef.estimatedCreditPoints)
      ? cpRef.estimatedCreditPoints
      : null;

  return {
    id: row.id,
    tenantId: row.tenantId,
    storeId: row.storeId,
    sessionId: row.sessionId,
    runId: row.runId,
    agentCode: row.agentCode,
    traceId: row.toolCallId,
    level: row.level,
    actionType: row.actionType,
    title: row.title,
    summary: row.summary,
    payloadJson: (row.originalArgs ?? {}) as Record<string, unknown>,
    requiredPermission: row.requiredPermission,
    status: row.status,
    requestedBy: row.requestedBy,
    decidedBy: row.decidedBy,
    decisionReason: row.decisionReason,
    editedPayloadJson: (row.editedArgs ?? null) as Record<string, unknown> | null,
    editDiff: (row.editDiff as HitlEditDiff | null) ?? null,
    expiresAt: row.expiresAt.toISOString(),
    decidedAt: row.decidedAt ? row.decidedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    requestedByName: lookup.users.get(row.requestedBy) ?? '企业成员',
    decidedByName: row.decidedBy ? (lookup.users.get(row.decidedBy) ?? '企业成员') : null,
    storeName: row.storeId ? (lookup.stores.get(row.storeId) ?? null) : null,
    agentName: lookup.agents.get(row.agentCode) ?? row.agentCode,
    actionLabel: formatHitlActionTypeLabel(row.actionType),
    authScope: decisionCheck.authScope,
    estimatedCreditPoints,
    editableFields: extractEditableFields(cpRef),
    canDecide: decisionCheck.canDecide,
    ...(decisionCheck.reason ? { cannotDecideReason: decisionCheck.reason } : {}),
  };
}
