import {
  hitlApprovalRepository,
  viralRepository,
  wecomGroupRepository,
  wecomNurtureRepository,
  withTenantTransaction,
  type LingShuDb,
} from '@lingshu/db';

type ViralApprovalRow = Awaited<ReturnType<typeof viralRepository.listApprovals>>[number];
import {
  AppError,
  hasPermission,
  type HitlApprovalId,
  type HitlApprovalStatus,
  type HitlApprovalViewDto,
  type SessionId,
  type StoreId,
  type TenantContext,
  type ViralApprovalId,
} from '@lingshu/shared';
import {
  evaluateCanDecideApproval,
  resolveAgentDisplayNames,
  resolveApprovalWorkbenchSessionIds,
  toHitlApprovalViewDto,
  type AgentDisplayNameLookup,
} from './agent-projection.helpers.js';

/** 统一拼装追爆审批单 ViewDto（消除 listApprovals 与 getApproval 两处重复代码） */
export function toViralHitlApprovalViewDto(
  ctx: TenantContext,
  v: ViralApprovalRow,
  lookup: AgentDisplayNameLookup,
  requireDesktopOperate: boolean,
): HitlApprovalViewDto {
  const mappedStatus: HitlApprovalStatus =
    v.status === 'PENDING' || v.status === 'APPROVED' || v.status === 'REJECTED' ? v.status : 'EXPIRED';
  const canDecide =
    v.status === 'PENDING' &&
    hasPermission(ctx.role, 'content.publish') &&
    (!requireDesktopOperate || hasPermission(ctx.role, 'desktop.operate')) &&
    (ctx.role === 'tenant_owner' || v.storeId === ctx.storeId);
  return {
    id: v.id,
    tenantId: v.tenantId,
    storeId: v.storeId,
    sessionId: v.taskId,
    workbenchSessionId: null,
    runId: v.draftId,
    agentCode: 'orchestrator',
    traceId: v.idempotencyKey,
    level: 'L2_INLINE_CONFIRM',
    actionType: 'viral.publish',
    title: `追爆内容发布审批（${v.platform}）`,
    summary: `草稿版本 v${v.draftVersion} 待确认发布`,
    payloadJson: {
      taskId: v.taskId,
      draftId: v.draftId,
      draftVersion: v.draftVersion,
      platform: v.platform,
      accountSlotId: v.accountSlotId,
      scheduledAt: v.scheduledAt ? v.scheduledAt.toISOString() : null,
    },
    requiredPermission: 'content.publish',
    status: mappedStatus,
    requestedBy: v.requesterUserId,
    decidedBy: v.decidedBy,
    decisionReason: v.decisionNote,
    editedPayloadJson: null,
    editDiff: null,
    expiresAt: new Date(v.createdAt.getTime() + 72 * 3600 * 1000).toISOString(),
    decidedAt: v.decidedAt ? v.decidedAt.toISOString() : null,
    createdAt: v.createdAt.toISOString(),
    updatedAt: v.decidedAt ? v.decidedAt.toISOString() : v.createdAt.toISOString(),
    requestedByName: lookup.users.get(v.requesterUserId) ?? '企业成员',
    decidedByName: v.decidedBy ? (lookup.users.get(v.decidedBy) ?? '企业成员') : null,
    storeName: v.storeId ? (lookup.stores.get(v.storeId) ?? null) : null,
    agentName: '追爆内容工厂',
    actionLabel: '追爆内容发布',
    authScope: 'TENANT',
    estimatedCreditPoints: null,
    editableFields: [],
    canDecide,
    ...(canDecide
      ? {}
      : { cannotDecideReason: v.status === 'PENDING' ? '当前角色无权审批追爆发布' : '审批单已终结' }),
  };
}

/** 查询当前租户可见的 HITL + 追爆审批列表 */
export async function listHitlApprovals(
  db: LingShuDb,
  ctx: TenantContext,
  filter: {
    readonly status?: HitlApprovalStatus;
    readonly sessionId?: SessionId;
    readonly storeId?: StoreId;
    readonly keyword?: string;
    readonly sort?: 'created_desc' | 'expires_asc';
    readonly page?: number;
    readonly pageSize?: number;
    readonly limit?: number;
  },
): Promise<{
  readonly items: HitlApprovalViewDto[];
  readonly total: number;
  readonly page: number;
  readonly pageSize: number;
}> {
  const pageSize = Math.max(1, Math.min(100, filter.pageSize ?? filter.limit ?? 20));
  const page = Math.max(1, filter.page ?? 1);
  const offset = (page - 1) * pageSize;
  const effectiveStoreId = ctx.role === 'tenant_owner' ? filter.storeId : ctx.storeId;
  const requestedBy = ctx.role === 'store_operator' ? ctx.userId : undefined;
  const now = new Date();
  const nowMs = now.getTime();

  const viralStatusFilter =
    filter.status === 'PENDING' || filter.status === 'APPROVED' || filter.status === 'REJECTED'
      ? filter.status
      : filter.status === undefined
        ? undefined
        : null;

  const { rows, total, viralRows, lookup, workbenchSessionMap } = await withTenantTransaction(
    db,
    ctx.tenantId,
    async (tx) => {
      const baseFilter = {
        status: filter.status,
        sessionId: filter.sessionId,
        storeId: effectiveStoreId,
        requestedBy,
        keyword: filter.keyword,
        now,
      };
      const fetchWindow = offset + pageSize;
      const viralFilter =
        !filter.sessionId && viralStatusFilter !== null
          ? {
              storeId: effectiveStoreId,
              status: viralStatusFilter,
              requesterUserId: requestedBy,
              keyword: filter.keyword,
              oldestFirst: filter.sort === 'expires_asc',
            }
          : null;
      const [listRows, totalCount, scopedViralRows, viralTotal] = await Promise.all([
        hitlApprovalRepository.list(tx, ctx.tenantId, {
          ...baseFilter,
          sort: filter.sort ?? 'created_desc',
          offset: 0,
          limit: fetchWindow,
        }),
        hitlApprovalRepository.count(tx, ctx.tenantId, baseFilter),
        viralFilter
          ? viralRepository.listApprovals(tx, ctx.tenantId, { ...viralFilter, limit: fetchWindow })
          : Promise.resolve([]),
        viralFilter ? viralRepository.countApprovals(tx, ctx.tenantId, viralFilter) : Promise.resolve(0),
      ]);
      const overdueIds = listRows
        .filter((r) => r.status === 'PENDING' && r.expiresAt.getTime() <= nowMs)
        .map((r) => r.id as HitlApprovalId);
      if (overdueIds.length > 0) {
        await hitlApprovalRepository.markExpiredBatch(tx, ctx.tenantId, overdueIds, now);
        await wecomNurtureRepository.cancelPendingDraftsByApprovalIdsInTx(tx, ctx.tenantId, overdueIds, now);
        await wecomGroupRepository.cancelPendingBroadcastsByApprovalIdsInTx(tx, ctx.tenantId, overdueIds, now);
      }
      const [displayLookup, wbSessionMap] = await Promise.all([
        resolveAgentDisplayNames(db, tx, ctx.tenantId, {
          userIds: [
            ...listRows.flatMap((r) => [r.requestedBy, r.decidedBy]),
            ...scopedViralRows.flatMap((r) => [r.requesterUserId, r.decidedBy]),
          ],
          storeIds: [...listRows.map((r) => r.storeId), ...scopedViralRows.map((r) => r.storeId)],
          agentCodes: listRows.map((r) => r.agentCode),
        }),
        resolveApprovalWorkbenchSessionIds(
          tx,
          ctx,
          listRows.map((r) => r.sessionId),
        ),
      ]);
      return {
        rows: listRows,
        total: totalCount + viralTotal,
        viralRows: scopedViralRows,
        lookup: displayLookup,
        workbenchSessionMap: wbSessionMap,
      };
    },
  );

  const normalizedHitl = rows.map((r) => {
    const effectiveRow =
      r.status === 'PENDING' && r.expiresAt.getTime() <= nowMs ? { ...r, status: 'EXPIRED' as const } : r;
    return toHitlApprovalViewDto(ctx, effectiveRow, lookup, nowMs, workbenchSessionMap.get(r.sessionId) ?? null);
  });
  const normalizedViral = viralRows.map((v) => toViralHitlApprovalViewDto(ctx, v, lookup, true));
  const sortMode = filter.sort ?? 'created_desc';
  const merged = [...normalizedHitl, ...normalizedViral]
    .sort((a, b) =>
      sortMode === 'expires_asc'
        ? new Date(a.expiresAt).getTime() - new Date(b.expiresAt).getTime()
        : new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
    )
    .slice(offset, offset + pageSize);
  return { items: merged, total, page, pageSize };
}

/** 查询当前角色可审批的待处理角标总数 */
export async function getHitlPendingCount(
  db: LingShuDb,
  ctx: TenantContext,
): Promise<{ readonly pendingCount: number }> {
  if (!hasPermission(ctx.role, 'content.publish') && !hasPermission(ctx.role, 'lead.handoff')) {
    return { pendingCount: 0 };
  }
  const now = new Date();
  const nowMs = now.getTime();
  const { rows, viralPendingCount } = await withTenantTransaction(db, ctx.tenantId, async (tx) => {
    const storeFilter = ctx.role === 'tenant_owner' ? undefined : ctx.storeId;
    const [hitlRows, viralPending] = await Promise.all([
      hitlApprovalRepository.listActivePendingForCount(tx, ctx.tenantId, {
        storeId: storeFilter,
        now,
      }),
      hasPermission(ctx.role, 'content.publish') && hasPermission(ctx.role, 'desktop.operate')
        ? viralRepository.countApprovals(tx, ctx.tenantId, { storeId: storeFilter, status: 'PENDING' })
        : Promise.resolve(0),
    ]);
    return { rows: hitlRows, viralPendingCount: viralPending };
  });
  let pendingCount = viralPendingCount;
  for (const row of rows) {
    if (evaluateCanDecideApproval(ctx, row, nowMs).canDecide) {
      pendingCount += 1;
    }
  }
  return { pendingCount };
}

/** 查询单条 HITL 或追爆审批详情 */
export async function getHitlApprovalDetail(
  db: LingShuDb,
  ctx: TenantContext,
  approvalId: HitlApprovalId | ViralApprovalId,
): Promise<HitlApprovalViewDto> {
  if (String(approvalId).startsWith('vapp_')) {
    const { row, lookup } = await withTenantTransaction(db, ctx.tenantId, async (tx) => {
      const found = await viralRepository.findApprovalById(tx, ctx.tenantId, approvalId as ViralApprovalId);
      if (!found) {
        throw AppError.of({ code: 'HITL_APPROVAL_NOT_FOUND', httpStatus: 404, message: '追爆审批单不存在' });
      }
      if (ctx.role !== 'tenant_owner' && found.storeId !== ctx.storeId) {
        throw AppError.forbidden('您无权查看该门店的审批单');
      }
      if (ctx.role === 'store_operator' && found.requesterUserId !== ctx.userId) {
        throw AppError.forbidden('您无权查看他人发起的审批单');
      }
      const displayLookup = await resolveAgentDisplayNames(db, tx, ctx.tenantId, {
        userIds: [found.requesterUserId, found.decidedBy],
        storeIds: [found.storeId],
        agentCodes: [],
      });
      return { row: found, lookup: displayLookup };
    });
    return toViralHitlApprovalViewDto(ctx, row, lookup, false);
  }

  const { row, lookup, workbenchSessionId } = await withTenantTransaction(db, ctx.tenantId, async (tx) => {
    const found = await hitlApprovalRepository.findById(tx, ctx.tenantId, approvalId as HitlApprovalId);
    if (!found) {
      throw AppError.of({ code: 'HITL_APPROVAL_NOT_FOUND', httpStatus: 404, message: '审批单不存在' });
    }
    if (ctx.role !== 'tenant_owner' && found.storeId && found.storeId !== ctx.storeId) {
      throw AppError.forbidden('您无权查看该门店的审批单');
    }
    if (ctx.role === 'store_operator' && found.requestedBy !== ctx.userId) {
      throw AppError.forbidden('您无权查看他人发起的审批单');
    }
    const [displayLookup, wbSessionMap] = await Promise.all([
      resolveAgentDisplayNames(db, tx, ctx.tenantId, {
        userIds: [found.requestedBy, found.decidedBy],
        storeIds: [found.storeId],
        agentCodes: [found.agentCode],
      }),
      resolveApprovalWorkbenchSessionIds(tx, ctx, [found.sessionId]),
    ]);
    return {
      row: found,
      lookup: displayLookup,
      workbenchSessionId: wbSessionMap.get(found.sessionId) ?? null,
    };
  });
  const nowMs = Date.now();
  const effectiveRow =
    row.status === 'PENDING' && row.expiresAt.getTime() <= nowMs ? { ...row, status: 'EXPIRED' as const } : row;
  return toHitlApprovalViewDto(ctx, effectiveRow, lookup, nowMs, workbenchSessionId);
}
