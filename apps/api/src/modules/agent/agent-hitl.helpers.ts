import {
  tenantAgentMemoryRepository,
  type HitlApprovalRow,
  type ProgressiveTrustState,
  type TenantTx,
} from '@lingshu/db';
import {
  HITL_PROGRESSIVE_TRUST_THRESHOLD,
  IdFactory,
  type HitlEditDiff,
  type HitlProgressiveTrustSignal,
  type StoreId,
  type TenantAgentMemoryId,
  type TenantAgentMemoryScope,
  type TenantContext,
} from '@lingshu/shared';

export interface HitlArgsDiffResult {
  readonly changes: readonly {
    readonly field: string;
    readonly before: unknown;
    readonly after: unknown;
  }[];
  readonly editDistanceBps: number;
}

/** 计算行内改稿前后字段级结构化 diff 与改稿幅度万分比（0..10000 整数） */
export function computeArgsDiff(
  originalArgs: Record<string, unknown>,
  editedArgs: Record<string, unknown>,
): HitlArgsDiffResult {
  const keys = new Set([...Object.keys(originalArgs), ...Object.keys(editedArgs)]);
  const changes: Array<{ field: string; before: unknown; after: unknown }> = [];
  let totalChars = 0;
  let changedChars = 0;

  for (const key of keys) {
    const before = originalArgs[key];
    const after = editedArgs[key];
    const beforeStr = typeof before === 'string' ? before : JSON.stringify(before ?? '');
    const afterStr = typeof after === 'string' ? after : JSON.stringify(after ?? '');
    totalChars += Math.max(beforeStr.length, afterStr.length, 1);
    if (beforeStr !== afterStr) {
      changes.push({ field: key, before, after });
      changedChars += Math.max(
        Math.abs(beforeStr.length - afterStr.length),
        countCharDiff(beforeStr, afterStr),
      );
    }
  }

  const editDistanceBps =
    changes.length === 0
      ? 0
      : Math.min(10_000, Math.max(1, Math.round((changedChars * 10_000) / Math.max(1, totalChars))));
  return { changes, editDistanceBps };
}

function countCharDiff(a: string, b: string): number {
  const minLen = Math.min(a.length, b.length);
  let diff = Math.abs(a.length - b.length);
  for (let i = 0; i < minLen; i += 1) {
    if (a[i] !== b[i]) diff += 1;
  }
  return diff;
}

/**
 * 事务内更新门店级渐进授权计数（BR-04）：
 * - 仅 L2 审批单参与计数（L3 永禁降级）；
 * - APPROVED 原样批准：consecutiveApprovedCount + 1；
 * - APPROVED_WITH_EDITS 改稿批准：不累加也不归零；
 * - REJECTED 驳回：consecutiveApprovedCount 归零，且自动撤回已降级状态。
 */
export async function updateProgressiveTrustInTx(
  tx: TenantTx,
  ctx: TenantContext,
  approval: HitlApprovalRow,
  decision: 'APPROVED' | 'APPROVED_WITH_EDITS' | 'REJECTED',
): Promise<HitlProgressiveTrustSignal | undefined> {
  if (approval.level !== 'L2_INLINE_CONFIRM' || approval.actionType === 'agent.temp_hire') {
    return undefined;
  }
  const storeId = (approval.storeId ?? ctx.storeId ?? null) as StoreId | null;
  const existing = await tenantAgentMemoryRepository.findProgressiveTrust(tx, ctx.tenantId, {
    storeId,
    agentCode: approval.agentCode,
    actionType: approval.actionType,
  });
  const prevCount = existing?.trustState?.consecutiveApprovedCount ?? 0;
  const prevUpgraded = existing?.trustState?.upgradedToAuto ?? false;
  const nextCount =
    decision === 'APPROVED' ? prevCount + 1 : decision === 'REJECTED' ? 0 : prevCount;
  const nextUpgraded = decision === 'REJECTED' ? false : prevUpgraded;
  const nowIso = new Date().toISOString();

  const nextState: ProgressiveTrustState = {
    consecutiveApprovedCount: nextCount,
    upgradedToAuto: nextUpgraded,
    upgradedBy: nextUpgraded ? (existing?.trustState?.upgradedBy ?? null) : null,
    upgradedAt: nextUpgraded ? (existing?.trustState?.upgradedAt ?? null) : null,
    updatedAt: nowIso,
  };

  if (existing) {
    await tenantAgentMemoryRepository.update(tx, ctx.tenantId, existing.id as TenantAgentMemoryId, {
      trustState: nextState,
      actorUserId: ctx.userId,
    });
  } else {
    await tenantAgentMemoryRepository.create(tx, ctx.tenantId, {
      id: IdFactory.tenantAgentMemory(),
      storeId,
      scope: 'STORE',
      category: 'PROGRESSIVE_TRUST',
      agentCode: approval.agentCode,
      memoryKey: approval.actionType,
      content: `渐进授权:${approval.agentCode}:${approval.actionType}`,
      weight: 0,
      trustState: nextState,
      sourceType: 'PROGRESSIVE_TRUST',
      sourceRefId: approval.id,
      actorUserId: ctx.userId,
    });
  }

  return {
    consecutiveApprovedCount: nextCount,
    eligibleForUpgradeToAuto: !nextUpgraded && nextCount >= HITL_PROGRESSIVE_TRUST_THRESHOLD,
    suggestedScope: storeId ? `store:${storeId}` : 'tenant',
  };
}

/** 审批改稿勾选“记住偏好”时事务内写回 L3 偏好记忆（严守 TENANT/STORE 权限边界，未填摘要时由 editDiff 自动兜底） */
export async function writeHitlPreferenceMemoryInTx(
  tx: TenantTx,
  ctx: TenantContext,
  approval: HitlApprovalRow,
  input: {
    readonly preferenceSummary?: string;
    readonly preferenceScope?: TenantAgentMemoryScope;
  },
  editDiff: HitlEditDiff | null = null,
): Promise<TenantAgentMemoryId | null> {
  const fallbackSummary =
    editDiff?.changes
      .slice(0, 3)
      .map((c) => `将「${c.field}」调整为「${String(c.after ?? '').slice(0, 40)}」`)
      .join('；') ?? '';
  const summary = input.preferenceSummary?.trim() || fallbackSummary;
  if (!summary) return null;
  const requestedScope: TenantAgentMemoryScope =
    input.preferenceScope ?? (ctx.role === 'tenant_owner' ? 'TENANT' : 'STORE');
  const effectiveScope: TenantAgentMemoryScope =
    requestedScope === 'TENANT' && ctx.role !== 'tenant_owner' ? 'STORE' : requestedScope;
  const storeId = effectiveScope === 'STORE' ? ((approval.storeId ?? ctx.storeId ?? null) as StoreId | null) : null;

  const created = await tenantAgentMemoryRepository.create(tx, ctx.tenantId, {
    id: IdFactory.tenantAgentMemory(),
    storeId,
    scope: effectiveScope,
    category: 'HABIT',
    agentCode: approval.agentCode,
    memoryKey: `hitl_${approval.id}`,
    content: summary.slice(0, 500),
    weight: 200,
    sourceType: 'HITL_EDIT',
    sourceRefId: approval.id,
    actorUserId: ctx.userId,
  });
  return created.id as TenantAgentMemoryId;
}
