import { checkAgentAccess, type PlanAgentAccessPolicy } from '@lingshu/billing';
import type { FileQueryPort } from '@lingshu/core-domains/file';
import {
  agentEventRepository,
  agentRunRepository,
  agentSessionRepository,
  agentThreadRepository,
  agentTurnRepository,
  canReadAgentSession,
  canWriteAgentSession,
  capabilityAuthRequestRepository,
  hitlApprovalRepository,
  toLingshuSessionEvent,
  withTenantTransaction,
  type AgentSessionRow,
  type HitlApprovalRow,
  type LingShuDb,
} from '@lingshu/db';
import {
  buildImmediateSessionTitle,
  isSpilledPayloadRef,
  projectDisplayMessages,
  type LingshuSessionEvent,
  type PresetResolverPort,
} from '@lingshu/agent-runtime';
import type { RedisHandle } from '@lingshu/redis';
import {
  AGENT_KERNEL_INVARIANTS,
  AppError,
  IdFactory,
  type AgentRunId,
  type AgentSessionDetailDto,
  type AgentSessionDto,
  type AgentSessionStatus,
  type AgentSessionVisibility,
  type HitlEditDiff,
  type PlanCode,
  type ProjectedSessionMessage,
  type SessionId,
  type TenantContext,
  type ThreadIntakePolicy,
} from '@lingshu/shared';
import { resolveAgentDisplayNames, type AgentDisplayNameLookup } from './agent-projection.helpers.js';

function toSessionDto(
  row: AgentSessionRow,
  extra?: {
    readonly tempHireRequired?: boolean;
    readonly lookup?: AgentDisplayNameLookup;
    readonly canWrite?: boolean;
    readonly hasActiveRun?: boolean;
    readonly hasPendingApproval?: boolean;
  },
): AgentSessionDto {
  return {
    id: row.id as SessionId,
    storeId: row.storeId,
    createdBy: row.createdBy,
    agentCode: row.agentCode,
    presetVersion: row.presetVersion,
    ...(extra?.tempHireRequired !== undefined ? { tempHireRequired: extra.tempHireRequired } : {}),
    title: row.title,
    titleSource: row.titleSource,
    status: row.status,
    visibilityScope: row.visibilityScope,
    spawnSource: row.spawnSource,
    eventCount: row.eventCount,
    lastEventSeq: row.lastEventSeq,
    lastRunId: row.lastRunId,
    lastActiveAt: row.lastActiveAt.toISOString(),
    archivedAt: row.archivedAt ? row.archivedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    ...(extra?.lookup
      ? {
          agentName: extra.lookup.agents.get(row.agentCode) ?? row.agentCode,
          createdByName: extra.lookup.users.get(row.createdBy) ?? '企业成员',
          storeName: row.storeId ? (extra.lookup.stores.get(row.storeId) ?? null) : null,
        }
      : {}),
    ...(extra?.canWrite !== undefined ? { canWrite: extra.canWrite } : {}),
    ...(extra?.hasActiveRun !== undefined ? { hasActiveRun: extra.hasActiveRun } : {}),
    ...(extra?.hasPendingApproval !== undefined ? { hasPendingApproval: extra.hasPendingApproval } : {}),
  };
}

/** 回放态合并：按 DB hitl_approvals 最新终态覆写历史 hitl_approval / temp_hire_confirm 卡片（零 COS 写锁冲突） */
function mergeReplayCardStates(
  rawMessages: readonly ProjectedSessionMessage[],
  authStatusMap: ReadonlyMap<string, string>,
  approvals: readonly HitlApprovalRow[],
  userNames: ReadonlyMap<string, string>,
): ProjectedSessionMessage[] {
  if (authStatusMap.size === 0 && approvals.length === 0) return [...rawMessages];
  const approvalById = new Map(approvals.map((a) => [a.id, a]));
  const nowMs = Date.now();

  return rawMessages.map((msg) => {
    if (!msg.a2uiSurfaces?.length) return msg;
    const nextSurfaces = msg.a2uiSurfaces.map((surface) => {
      if (!('updateComponents' in surface)) return surface;
      const nextComps = surface.updateComponents.components.map((comp) => {
        if (comp.component === 'connector_auth') {
          const reqId = typeof comp.props.authRequestId === 'string' ? comp.props.authRequestId : '';
          const latestStatus = authStatusMap.get(reqId);
          if (!latestStatus || latestStatus === comp.props.status) return comp;
          return { ...comp, props: { ...comp.props, status: latestStatus } };
        }
        if (comp.component === 'hitl_approval' || comp.component === 'temp_hire_confirm') {
          const approvalId = typeof comp.props.approvalId === 'string' ? comp.props.approvalId : '';
          const approvalRow = approvalById.get(approvalId);
          if (!approvalRow) return comp;
          const effectiveStatus =
            approvalRow.status === 'PENDING' && approvalRow.expiresAt.getTime() <= nowMs
              ? 'EXPIRED'
              : approvalRow.status;
          if (effectiveStatus === 'PENDING') return comp;
          return {
            ...comp,
            props: {
              ...comp.props,
              resolvedState: {
                status: effectiveStatus,
                decidedByName: approvalRow.decidedBy ? (userNames.get(approvalRow.decidedBy) ?? '企业成员') : null,
                decidedAt: approvalRow.decidedAt ? approvalRow.decidedAt.toISOString() : null,
                decisionReason: approvalRow.decisionReason ?? null,
                editDiff: (approvalRow.editDiff as HitlEditDiff | null) ?? null,
              },
            },
          };
        }
        return comp;
      });
      return {
        ...surface,
        updateComponents: { ...surface.updateComponents, components: nextComps },
      };
    });
    return { ...msg, a2uiSurfaces: nextSurfaces };
  });
}

function encodeCursor(row: AgentSessionRow): string {
  return Buffer.from(`${row.lastActiveAt.toISOString()}|${row.id}`, 'utf8').toString('base64url');
}

function decodeCursor(raw?: string): { readonly lastActiveAt: Date; readonly id: SessionId } | undefined {
  if (!raw) return undefined;
  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    const [iso, id] = decoded.split('|');
    if (!iso || !id) return undefined;
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return undefined;
    return { lastActiveAt: d, id: id as SessionId };
  } catch {
    return undefined;
  }
}

export function actorOf(ctx: TenantContext) {
  return { userId: ctx.userId, role: ctx.role, storeId: ctx.storeId };
}

/** 商家端 Agent 会话 CRUD 与可见性治理服务（H-08 / H-12 / H-15） */
export function createMerchantAgentSessionOperations(deps: {
  readonly db: LingShuDb;
  readonly redis: RedisHandle['client'];
  readonly fileQueryPort: FileQueryPort;
  readonly presetResolver?: PresetResolverPort;
  readonly resolvePresetVersion?: (tenantId: TenantContext['tenantId'], agentCode: string) => Promise<number>;
  readonly getPlanAgentPolicy?: (planCode: PlanCode) => Promise<PlanAgentAccessPolicy>;
}) {
  async function requireReadableSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionRow> {
    const row = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
      agentSessionRepository.findById(tx, ctx.tenantId, sessionId),
    );
    if (!row) {
      throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
    }
    if (!canReadAgentSession(row, actorOf(ctx))) {
      throw AppError.forbidden('您无权查看该会话');
    }
    return row;
  }

  async function requireWritableSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionRow> {
    const row = await requireReadableSession(ctx, sessionId);
    if (!canWriteAgentSession(row, actorOf(ctx))) {
      throw AppError.forbidden('您仅对该会话具有只读权限');
    }
    return row;
  }

  return {
    requireReadableSession,
    requireWritableSession,

    async createSession(
      ctx: TenantContext,
      input: {
        readonly title?: string;
        readonly visibilityScope?: AgentSessionVisibility;
        readonly agentCode?: string;
        readonly intakePolicy?: ThreadIntakePolicy;
      },
    ): Promise<AgentSessionDto> {
      const agentCode = input.agentCode ?? AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
      const validAgent = deps.presetResolver?.exists
        ? await deps.presetResolver.exists(ctx, agentCode)
        : agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
      if (!validAgent) {
        throw AppError.of({
          code: 'AGENT_PRESET_INVALID',
          httpStatus: 422,
          message: `数字员工编码无效或未启用：${agentCode}`,
        });
      }

      // 商业化套餐正向准入校验（D3 / D7：INCLUDED 与 TEMP_HIRE_ALLOWED 均允许建会话，DENIED 抛 403）
      let tempHireRequired: boolean | undefined;
      if (ctx.entitlements && ctx.entitlements.canExecuteActiveAiTasks !== undefined) {
        const planPolicy =
          ctx.entitlements.planCode && deps.getPlanAgentPolicy
            ? await deps.getPlanAgentPolicy(ctx.entitlements.planCode).catch(() => undefined)
            : undefined;
        const access = checkAgentAccess(
          {
            canExecuteActiveAiTasks: ctx.entitlements.canExecuteActiveAiTasks,
            allowTempHire: ctx.entitlements.allowTempHire ?? false,
            enabledAgents: ctx.entitlements.enabledAgents ?? [],
            planCode: ctx.entitlements.planCode,
            customEnabledAgentsOverride: ctx.entitlements.customEnabledAgentsOverride,
          },
          agentCode,
          planPolicy,
        );
        if (access.decision === 'DENIED') {
          const isTrialOrchestrator =
            access.reasonCode === 'SUBSCRIPTION_INACTIVE' &&
            ctx.entitlements.planCode === 'TRIAL' &&
            agentCode === AGENT_KERNEL_INVARIANTS.DEFAULT_AGENT_CODE;
          if (!isTrialOrchestrator) {
            throw AppError.of({
              code: 'AUTH_FORBIDDEN',
              httpStatus: 403,
              message: `当前套餐无权使用数字员工 ${agentCode}（${access.reasonCode}）`,
              action: 'UPGRADE_PLAN',
            });
          }
        }
        tempHireRequired = access.decision === 'TEMP_HIRE_ALLOWED';
      }

      if (input.visibilityScope === 'TENANT_SHARED' && ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('仅企业主可创建全企业共享对话');
      }

      const presetVersion = deps.resolvePresetVersion
        ? await deps.resolvePresetVersion(ctx.tenantId, agentCode)
        : null;

      const sessionId = IdFactory.session();
      const row = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) => {
        const created = await agentSessionRepository.create(tx, ctx.tenantId, {
          id: sessionId,
          storeId: ctx.storeId ?? null,
          createdBy: ctx.userId,
          agentCode,
          presetVersion,
          title: input.title ? buildImmediateSessionTitle(input.title) : '新对话',
          titleSource: input.title ? 'USER_RENAMED' : 'TRUNCATED',
          visibilityScope: input.visibilityScope ?? 'PRIVATE',
          spawnSource: 'USER_CHAT',
        });
        // D5：建会话同步创建主 Thread
        await agentThreadRepository.createPrimaryIfAbsent(tx, ctx.tenantId, {
          sessionId,
          agentCode,
          presetVersion,
          intakePolicy: input.intakePolicy,
        });
        return created;
      });
      return toSessionDto(row, { tempHireRequired, canWrite: true });
    },

    async listSessions(
      ctx: TenantContext,
      filter: {
        readonly cursor?: string;
        readonly limit?: number;
        readonly status?: AgentSessionStatus;
        readonly includeStoreShared?: boolean;
        readonly keyword?: string;
      },
    ): Promise<{ readonly items: AgentSessionDto[]; readonly nextCursor: string | null; readonly hasMore: boolean }> {
      const limit = Math.max(1, Math.min(50, filter.limit ?? 20));
      const { sliced, hasMore, nextCursor, lookup, pendingSessionSet } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const rows = await agentSessionRepository.listVisible(tx, ctx.tenantId, {
            ...actorOf(ctx),
            status: filter.status,
            includeStoreShared: filter.includeStoreShared,
            keyword: filter.keyword,
            cursor: decodeCursor(filter.cursor),
            limit: limit + 1,
          });
          const more = rows.length > limit;
          const pageRows = more ? rows.slice(0, limit) : rows;
          const cursor = more && pageRows.length > 0 ? encodeCursor(pageRows[pageRows.length - 1]!) : null;
          const sessionIds = pageRows.map((r) => r.id as SessionId);
          const [displayLookup, pendingIds] = await Promise.all([
            resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, {
              userIds: pageRows.map((r) => r.createdBy),
              storeIds: pageRows.map((r) => r.storeId),
              agentCodes: pageRows.map((r) => r.agentCode),
            }),
            hitlApprovalRepository.listPendingBySessionIds(tx, ctx.tenantId, sessionIds),
          ]);
          return {
            sliced: pageRows,
            hasMore: more,
            nextCursor: cursor,
            lookup: displayLookup,
            pendingSessionSet: new Set<string>(pendingIds),
          };
        },
      );
      const actor = actorOf(ctx);
      const activeFlags = await withTenantTransaction(deps.db, ctx.tenantId, async (tx) =>
        Promise.all(
          sliced.map((r) =>
            agentTurnRepository.findActiveBySession(tx, ctx.tenantId, r.id as SessionId).then(Boolean),
          ),
        ),
      );
      return {
        items: sliced.map((r, idx) =>
          toSessionDto(r, {
            lookup,
            canWrite: canWriteAgentSession(r, actor),
            hasActiveRun: activeFlags[idx] ?? false,
            hasPendingApproval: pendingSessionSet.has(r.id),
          }),
        ),
        nextCursor,
        hasMore,
      };
    },

    async getSessionDetail(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionDetailDto> {
      const row = await requireReadableSession(ctx, sessionId);
      // D5：在线会话详情直读 PG agent_events（零 COS 在线读取依赖），仅遇 __spilled 指针按需从 993 回读
      const { eventRows, activeTurn, latestRuns, authRequests, sessionApprovals } = await withTenantTransaction(
        deps.db,
        ctx.tenantId,
        async (tx) => {
          const [evts, actTurn, runs, auths, approvals] = await Promise.all([
            agentEventRepository.listBySessionAfterSeq(tx, ctx.tenantId, sessionId, 0),
            agentTurnRepository.findActiveBySession(tx, ctx.tenantId, sessionId),
            agentRunRepository.listBySession(tx, ctx.tenantId, sessionId, 1),
            capabilityAuthRequestRepository.listBySession(tx, ctx.tenantId, sessionId).catch(() => []),
            hitlApprovalRepository.listBySession(tx, ctx.tenantId, sessionId).catch(() => []),
          ]);
          return { eventRows: evts, activeTurn: actTurn, latestRuns: runs, authRequests: auths, sessionApprovals: approvals };
        },
      );

      const resolvedEvents: LingshuSessionEvent[] = [];
      for (const evtRow of eventRows) {
        const view = toLingshuSessionEvent(evtRow);
        const data = isSpilledPayloadRef(view.data)
          ? (JSON.parse((await deps.fileQueryPort.getObjectBuffer(ctx.tenantId, view.data.fileId)).buffer.toString('utf8')) as Record<string, unknown>)
          : view.data;
        resolvedEvents.push({ ...view, type: view.type as LingshuSessionEvent['type'], data });
      }
      const rawMessages = projectDisplayMessages(resolvedEvents);
      const runningRun = latestRuns[0]?.status === 'RUNNING' ? (latestRuns[0].id as AgentRunId) : null;
      const activeRunId = activeTurn ? (runningRun ?? (row.lastRunId as AgentRunId | null)) : null;

      const lookup = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        resolveAgentDisplayNames(deps.db, tx, ctx.tenantId, {
          userIds: [row.createdBy, ...sessionApprovals.map((a) => a.decidedBy)],
          storeIds: [row.storeId],
          agentCodes: [row.agentCode],
        }),
      );

      const authStatusMap = new Map(authRequests.map((r) => [r.id, r.status]));
      const messages = mergeReplayCardStates(rawMessages, authStatusMap, sessionApprovals, lookup.users);
      const nowMs = Date.now();
      const hasPendingApproval = sessionApprovals.some(
        (a) => a.status === 'PENDING' && a.expiresAt.getTime() > nowMs,
      );

      return {
        ...toSessionDto(row, {
          lookup,
          canWrite: canWriteAgentSession(row, actorOf(ctx)),
          hasActiveRun: Boolean(activeTurn),
          hasPendingApproval,
        }),
        activeRunId,
        messages,
      };
    },

    async updateSession(
      ctx: TenantContext,
      sessionId: SessionId,
      patch: { readonly title?: string; readonly visibilityScope?: AgentSessionVisibility },
    ): Promise<AgentSessionDto> {
      await requireWritableSession(ctx, sessionId);
      // H-12：切换至 TENANT_SHARED 强制校验 tenant_owner 角色
      if (patch.visibilityScope === 'TENANT_SHARED' && ctx.role !== 'tenant_owner') {
        throw AppError.forbidden('仅企业主可将对话设为全企业共享');
      }
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.updateMetadata(tx, ctx.tenantId, sessionId, patch),
      );
      if (!updated) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
      }
      return toSessionDto(updated);
    },

    async archiveSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionDto> {
      await requireWritableSession(ctx, sessionId);
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.updateArchiveStatus(tx, ctx.tenantId, sessionId),
      );
      if (!updated) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
      }
      return toSessionDto(updated);
    },

    async unarchiveSession(ctx: TenantContext, sessionId: SessionId): Promise<AgentSessionDto> {
      await requireWritableSession(ctx, sessionId);
      const updated = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.unarchive(tx, ctx.tenantId, sessionId),
      );
      if (!updated) {
        throw AppError.of({ code: 'AGENT_SESSION_NOT_FOUND', httpStatus: 404, message: '会话不存在' });
      }
      return toSessionDto(updated);
    },

    async deleteSession(ctx: TenantContext, sessionId: SessionId): Promise<{ readonly deleted: true }> {
      await requireWritableSession(ctx, sessionId);
      const activeTurn = await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentTurnRepository.findActiveBySession(tx, ctx.tenantId, sessionId),
      );
      if (activeTurn) {
        throw AppError.of({
          code: 'AGENT_SESSION_BUSY',
          httpStatus: 409,
          message: '当前会话有运行中的任务，请先中止后再删除',
        });
      }
      await withTenantTransaction(deps.db, ctx.tenantId, (tx) =>
        agentSessionRepository.softDelete(tx, ctx.tenantId, sessionId),
      );
      return { deleted: true };
    },
  };
}
